package services

import (
	"io/fs"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"diffscope/internal/pathguard"
)

// WatcherService notices when files change on disk (for example when you edit
// in another editor or run `git add` in a terminal) and tells the frontend, so
// the tree, open files and Changes panel stay current.
//
// There are two backends, picked at compile time with Go build tags:
//
//   - macOS (watcher_darwin.go) uses FSEvents, the system's recursive change
//     feed. One stream covers every workspace root and every repository's git
//     folder completely, using a handful of file handles however big the
//     folders are. ExpandDir does nothing there.
//
//   - Linux and Windows (watcher_fsnotify.go) use fsnotify, which watches one
//     folder at a time, so we add a watch per folder up to a budget. Past
//     that, a folder is watched once you expand it in the tree (ExpandDir).
//     The repositories' git folders are always watched.
//
// Either way the backend turns what the OS reports into calls to changed()
// (or rescan() when the OS says events were lost). This file holds that
// shared part: working out which root and repository a path belongs to,
// dropping ignored paths, and collecting changes for a short moment
// (debounce) before sending one FsChanged and one GitChanged event. The
// frontend also refreshes git status whenever the window regains focus.
type WatcherService struct {
	state *State
	emit  Emitter

	mu sync.Mutex // guards the backend's fields while starting and stopping
	backend

	gitMu      sync.RWMutex
	gitDirs    map[string]string   // git folder -> repo ID
	commonDirs map[string][]string // common git folder -> IDs of the repos sharing it

	pendingMu sync.Mutex
	pending   map[string]*RootChange // root ID -> changes waiting to be sent
	repos     map[string]bool        // repo IDs whose status may have changed
	timer     *time.Timer
}

// debounce collects bursts of changes (a `git checkout` can touch thousands
// of files) into one event.
const debounce = 250 * time.Millisecond

func NewWatcherService(state *State, emit Emitter) *WatcherService {
	return &WatcherService{state: state, emit: emit}
}

// ServiceShutdown stops watching when the app quits.
func (s *WatcherService) ServiceShutdown() error {
	s.restart(nil)
	return nil
}

// change is one thing a backend saw happen to a path.
type change struct {
	path string // absolute path, using the same spelling as the root's Path

	// attrOnly: only metadata changed (permissions, timestamps, extended
	// attributes, owner), not the contents or the name. These are ignored.
	// On macOS even a read-only `git status` (which we run with
	// GIT_OPTIONAL_LOCKS=0) touches .git/index and some tracked files in a way
	// the OS reports as an attribute change. Reacting to it made every status
	// refresh trigger the next one: a loop running `git status` several times
	// a second while idle. Real changes (staging, commits, checkouts, edits)
	// are reported as writes, creations, renames or removals. A change to
	// only the executable bit is still picked up by the git refresh that runs
	// when the window regains focus.
	attrOnly bool

	created bool // the path was created (the fsnotify backend may need to watch a new folder)
	isDir   bool // the path is known to be a folder (used for ignore rules)
}

// setGitDirs records which git folders belong to which repositories: each
// one's own, and the common folders their worktrees share.
func (s *WatcherService) setGitDirs(own map[string]string, common map[string][]string) {
	s.gitMu.Lock()
	s.gitDirs, s.commonDirs = own, common
	s.gitMu.Unlock()
}

// sharedInGit are the entries of a common git folder that every worktree of
// the repository reads: branches, remote branches and tags, their logs, and
// the settings and exclude rules. Everything else in there (index, HEAD,
// FETCH_HEAD...) belongs to the main checkout alone.
var sharedInGit = []string{"refs", "packed-refs", "logs/refs", "reftable", "config", "info", "shallow"}

// sharersOf returns the repositories affected by a change to a shared entry
// of their common git folder, or nil if path isn't one.
func (s *WatcherService) sharersOf(path string) []string {
	s.gitMu.RLock()
	defer s.gitMu.RUnlock()
	for commonDir, ids := range s.commonDirs {
		if !pathguard.Within(commonDir, path) {
			continue
		}
		for _, name := range sharedInGit {
			if pathguard.Within(filepath.Join(commonDir, filepath.FromSlash(name)), path) {
				return ids
			}
		}
	}
	return nil
}

// gitRepoFor returns the repository (and its git folder) whose git folder
// contains path. Git folders can nest: a linked worktree's lives inside the
// main repository's (.git/worktrees/<name>), so the deepest match wins.
func (s *WatcherService) gitRepoFor(path string) (repoID, gitDir string, ok bool) {
	s.gitMu.RLock()
	defer s.gitMu.RUnlock()
	best, bestID := "", ""
	for gitDir, repoID := range s.gitDirs {
		if pathguard.Within(gitDir, path) && len(gitDir) > len(best) {
			best, bestID = gitDir, repoID
		}
	}
	return bestID, best, best != ""
}

// commonSharers returns the repositories sharing a common git folder that
// contains path, unless a deeper git folder (a linked worktree's own, given as
// gitDir) contains it too.
func (s *WatcherService) commonSharers(path, gitDir string) []string {
	s.gitMu.RLock()
	defer s.gitMu.RUnlock()
	var out []string
	for commonDir, ids := range s.commonDirs {
		if pathguard.Within(commonDir, path) && len(gitDir) <= len(commonDir) {
			out = append(out, ids...)
		}
	}
	return out
}

// changed turns one reported change into pending root changes and repo IDs.
func (s *WatcherService) changed(c change) {
	if c.attrOnly {
		return
	}

	// A ref or setting shared by several worktrees: refresh all of them.
	if ids := s.sharersOf(c.path); ids != nil {
		for _, id := range ids {
			s.queue("", "", false, id)
		}
		return
	}

	// Inside a git folder? Then only git status may have changed.
	if repoID, gitDir, ok := s.gitRepoFor(c.path); ok {
		// New objects alone (written by `git add`, fetch or gc) don't change
		// status; the index, HEAD and ref updates that matter come separately.
		if !pathguard.Within(filepath.Join(gitDir, "objects"), c.path) {
			s.queue("", "", false, repoID)
		}
		return
	}

	if filepath.Base(c.path) == ".gitignore" {
		s.state.InvalidateIgnores()
	}
	for _, root := range s.state.Roots() {
		if !pathguard.Within(root.Path, c.path) {
			continue
		}
		rel := pathguard.ToSlashRel(root.Path, c.path)
		if m := s.state.Matcher(root.ID); m != nil && m.Ignored(rel, c.isDir) {
			continue
		}
		if c.created {
			s.watchNewDir(root, c.path)
		}
		s.queue(root.ID, rel, true, root.RepoID)
		// The file may also belong to a repository nested inside this root.
		if root.RepoID == "" {
			for _, repo := range s.state.Repos() {
				if pathguard.Within(repo.Top, c.path) {
					s.queue("", "", false, repo.ID)
				}
			}
		}
	}
}

// rescan is called when the OS says some events were lost under path: reload
// every folder of each root that path touches and refresh their repositories'
// status, since we can't know what changed.
func (s *WatcherService) rescan(path string) {
	// Inside a git folder: refresh its repository, and if the folder is a
	// common one (not a single worktree's), every repository sharing it.
	repoID, gitDir, ok := s.gitRepoFor(path)
	ids := s.commonSharers(path, gitDir)
	if ok || len(ids) > 0 {
		if ok {
			ids = append(ids, repoID)
		}
		for _, id := range ids {
			s.queue("", "", false, id)
		}
		return
	}
	for _, root := range s.state.Roots() {
		if !pathguard.Within(root.Path, path) && !pathguard.Within(path, root.Path) {
			continue
		}
		m := s.state.Matcher(root.ID)
		var dirs []string
		_ = filepath.WalkDir(root.Path, func(p string, d fs.DirEntry, err error) error {
			if err != nil || !d.IsDir() {
				return nil
			}
			rel := pathguard.ToSlashRel(root.Path, p)
			if d.Name() == ".git" || (rel != "" && m != nil && m.Ignored(rel, true)) {
				return filepath.SkipDir
			}
			dirs = append(dirs, rel)
			return nil
		})
		s.queueDirs(root.ID, dirs)
		// Its repository, or the repositories nested inside it.
		for _, repo := range s.state.Repos() {
			for _, id := range repo.RootIDs {
				if id == root.ID {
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
	s.ensurePending()
	if isFS {
		rc := s.rootChange(rootID)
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
	s.restartTimer()
}

// queueDirs records folders to reload in full (after lost events). Unlike
// queue it has no cap: every loaded folder in the list gets reloaded.
func (s *WatcherService) queueDirs(rootID string, dirs []string) {
	s.pendingMu.Lock()
	defer s.pendingMu.Unlock()
	s.ensurePending()
	rc := s.rootChange(rootID)
	seen := make(map[string]bool, len(rc.Dirs)+len(dirs))
	for _, d := range rc.Dirs {
		seen[d] = true
	}
	for _, d := range dirs {
		if !seen[d] {
			seen[d] = true
			rc.Dirs = append(rc.Dirs, d)
		}
	}
	s.restartTimer()
}

// Callers of the helpers below hold s.pendingMu.

func (s *WatcherService) ensurePending() {
	if s.pending == nil {
		s.pending, s.repos = map[string]*RootChange{}, map[string]bool{}
	}
}

func (s *WatcherService) rootChange(rootID string) *RootChange {
	rc := s.pending[rootID]
	if rc == nil {
		rc = &RootChange{RootID: rootID}
		s.pending[rootID] = rc
	}
	return rc
}

func (s *WatcherService) restartTimer() {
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
