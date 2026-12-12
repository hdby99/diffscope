package services

import (
	"io/fs"
	"path/filepath"
	"runtime"
	"sort"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"

	"diffscope/internal/pathguard"
)

// WatcherService notices when files change on disk (for example when you edit
// in another editor or run `git add` in a terminal) and tells the frontend, so
// the tree, open files and Changes panel stay current.
//
// It uses fsnotify, which wraps each operating system's file-change API.
// Those APIs watch one folder at a time, so we add a watch per folder.
//
// Big repositories: on macOS fsnotify uses "kqueue", which needs an open file
// handle for every file in every watched folder. To avoid running out of
// handles we watch folders recursively only up to a budget. Past that, a
// folder is watched once you expand it in the tree (ExpandDir). The
// repositories' .git folders are always watched, and the frontend also
// refreshes git status whenever the window regains focus.
type WatcherService struct {
	state *State
	emit  Emitter

	mu      sync.Mutex
	w       *fsnotify.Watcher
	watched map[string]bool // absolute folder paths being watched
	budget  int
	gitDirs map[string]string // .git folder -> repo ID

	pendingMu sync.Mutex
	pending   map[string]*RootChange // root ID -> changes waiting to be sent
	repos     map[string]bool        // repo IDs whose status may have changed
	timer     *time.Timer
}

// debounce collects bursts of changes (a `git checkout` can touch thousands
// of files) into one event.
const debounce = 250 * time.Millisecond

func dirBudget() int {
	if runtime.GOOS == "darwin" {
		return 1500
	}
	return 8000
}

func NewWatcherService(state *State, emit Emitter) *WatcherService {
	return &WatcherService{state: state, emit: emit}
}

// restart is called when the workspace changes: stop watching the old
// folders and start on the new ones.
func (s *WatcherService) restart(ws *Workspace) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.w != nil {
		s.w.Close()
		s.w = nil
	}
	if ws == nil {
		return
	}
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return
	}
	s.w, s.watched, s.budget, s.gitDirs = w, map[string]bool{}, dirBudget(), map[string]string{}

	for _, repo := range s.state.Repos() {
		if w.Add(repo.GitDir) == nil {
			s.gitDirs[repo.GitDir] = repo.ID
		}
	}
	for _, root := range s.state.Roots() {
		s.addTree(root, root.Path)
	}
	go s.loop(w)
}

// ExpandDir is called by the frontend when you open a folder in the tree, so
// it is watched even when the budget ran out.
func (s *WatcherService) ExpandDir(rootID, rel string) {
	root, ok := s.state.Root(rootID)
	if !ok {
		return
	}
	abs, err := pathguard.Resolve(root.Path, rel)
	if err != nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.w != nil && !s.watched[abs] && s.w.Add(abs) == nil {
		s.watched[abs] = true
	}
}

// ServiceShutdown stops watching when the app quits.
func (s *WatcherService) ServiceShutdown() error {
	s.restart(nil)
	return nil
}

// addTree watches dir and its non-ignored sub-folders while budget remains.
// Caller holds s.mu.
func (s *WatcherService) addTree(root Root, dir string) {
	m := s.state.Matcher(root.ID)
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || !d.IsDir() {
			return nil
		}
		rel := pathguard.ToSlashRel(root.Path, p)
		if d.Name() == ".git" || (rel != "" && m != nil && m.Ignored(rel, true)) {
			return filepath.SkipDir
		}
		if s.budget <= 0 {
			return filepath.SkipAll
		}
		if !s.watched[p] {
			if err := s.w.Add(p); err != nil {
				s.budget = 0 // out of handles: stop adding
				return filepath.SkipAll
			}
			s.watched[p] = true
			s.budget--
		}
		return nil
	})
}

func (s *WatcherService) loop(w *fsnotify.Watcher) {
	for {
		select {
		case ev, ok := <-w.Events:
			if !ok {
				return
			}
			s.handle(ev)
		case _, ok := <-w.Errors:
			if !ok {
				return
			}
		}
	}
}

func (s *WatcherService) handle(ev fsnotify.Event) {
	// Ignore attribute-only changes. On macOS even a read-only `git status`
	// (which we run with GIT_OPTIONAL_LOCKS=0) touches .git/index and some
	// tracked files in a way kqueue reports as NOTE_ATTRIB, which fsnotify
	// passes on as Chmod. Reacting to it made every status refresh trigger the
	// next one: a loop running `git status` several times a second while idle.
	// Real changes (staging, commits, checkouts, edits) arrive as Write,
	// Create, Rename or Remove. A change to only the executable bit is still
	// picked up by the git refresh that runs when the window regains focus.
	if ev.Op == fsnotify.Chmod {
		return
	}

	// Inside a .git folder? Then only git status may have changed.
	s.mu.Lock()
	for gitDir, repoID := range s.gitDirs {
		if pathguard.Within(gitDir, ev.Name) {
			s.mu.Unlock()
			s.queue("", "", false, repoID)
			return
		}
	}
	s.mu.Unlock()

	if filepath.Base(ev.Name) == ".gitignore" {
		s.state.InvalidateIgnores()
	}
	for _, root := range s.state.Roots() {
		if !pathguard.Within(root.Path, ev.Name) {
			continue
		}
		rel := pathguard.ToSlashRel(root.Path, ev.Name)
		if m := s.state.Matcher(root.ID); m != nil && m.Ignored(rel, false) {
			continue
		}
		// A new folder appeared: watch it too.
		if ev.Has(fsnotify.Create) && isDir(ev.Name) {
			s.mu.Lock()
			if s.w != nil {
				if s.budget <= 0 {
					s.budget = 1 // always watch new folders directly under watched ones
				}
				s.addTree(root, ev.Name)
			}
			s.mu.Unlock()
		}
		s.queue(root.ID, rel, true, root.RepoID)
		// The file may also belong to a repository nested inside this root.
		if root.RepoID == "" {
			for _, repo := range s.state.Repos() {
				if pathguard.Within(repo.Top, ev.Name) {
					s.queue("", "", false, repo.ID)
				}
			}
		}
	}
}

// queue records a change and (re)starts the debounce timer.
func (s *WatcherService) queue(rootID, rel string, isFS bool, repoID string) {
	s.pendingMu.Lock()
	defer s.pendingMu.Unlock()
	if s.pending == nil {
		s.pending, s.repos = map[string]*RootChange{}, map[string]bool{}
	}
	if isFS {
		rc := s.pending[rootID]
		if rc == nil {
			rc = &RootChange{RootID: rootID}
			s.pending[rootID] = rc
		}
		rc.Files = appendUnique(rc.Files, rel)
		parent := filepath.ToSlash(filepath.Dir(filepath.FromSlash(rel)))
		if parent == "." {
			parent = ""
		}
		rc.Dirs = appendUnique(rc.Dirs, parent)
	}
	if repoID != "" {
		s.repos[repoID] = true
	}
	if s.timer != nil {
		s.timer.Stop()
	}
	s.timer = time.AfterFunc(debounce, s.flush)
}

func (s *WatcherService) flush() {
	s.pendingMu.Lock()
	pending, repos := s.pending, s.repos
	s.pending, s.repos = nil, nil
	s.pendingMu.Unlock()

	if len(pending) > 0 {
		ev := FsChangedEvent{}
		for _, rc := range pending {
			ev.Changes = append(ev.Changes, *rc)
		}
		sort.Slice(ev.Changes, func(i, j int) bool { return ev.Changes[i].RootID < ev.Changes[j].RootID })
		s.emit(EvFsChanged, ev)
	}
	if len(repos) > 0 {
		ev := GitChangedEvent{}
		for id := range repos {
			ev.RepoIDs = append(ev.RepoIDs, id)
		}
		sort.Strings(ev.RepoIDs)
		s.emit(EvGitChanged, ev)
	}
}

func appendUnique(list []string, v string) []string {
	if len(list) > 2000 { // a huge burst: the frontend will just reload everything
		return list
	}
	for _, x := range list {
		if x == v {
			return list
		}
	}
	return append(list, v)
}
