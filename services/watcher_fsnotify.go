//go:build !darwin

package services

import (
	"io/fs"
	"path/filepath"

	"github.com/fsnotify/fsnotify"

	"diffscope/internal/pathguard"
)

// The fsnotify backend (Linux and Windows). See WatcherService for the
// overview.
//
// fsnotify wraps each operating system's file-change API (inotify on Linux,
// ReadDirectoryChangesW on Windows). Those APIs watch one folder at a time,
// so we add a watch per folder. To stay within the OS's limits we watch
// folders recursively only up to a budget; past that, a folder is watched
// once you expand it in the tree (ExpandDir).
type backend struct {
	w       *fsnotify.Watcher
	watched map[string]bool // absolute folder paths being watched
	budget  int
}

func dirBudget() int { return 8000 }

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
	s.w, s.watched, s.budget = w, map[string]bool{}, dirBudget()

	gitDirs, commonDirs := map[string]string{}, map[string][]string{}
	for _, repo := range s.state.Repos() {
		if w.Add(repo.GitDir) == nil {
			gitDirs[repo.GitDir] = repo.ID
		}
		commonDirs[repo.CommonDir] = append(commonDirs[repo.CommonDir], repo.ID)
	}
	s.setGitDirs(gitDirs, commonDirs)
	for commonDir := range commonDirs {
		// fsnotify isn't recursive: watch the folder itself (packed-refs,
		// config) and every folder of refs.
		_ = w.Add(commonDir)
		addRefTree(w, filepath.Join(commonDir, "refs"))
		addRefTree(w, filepath.Join(commonDir, "logs", "refs"))
	}
	for _, root := range s.state.Roots() {
		s.addTree(root, root.Path)
	}
	go s.loop(w)
}

// addRefTree watches dir and every folder below it. It is only used inside
// git folders, where there are few, so it doesn't count against the budget.
func addRefTree(w *fsnotify.Watcher, dir string) {
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err == nil && d.IsDir() {
			_ = w.Add(p)
		}
		return nil
	})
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

// watchNewDir watches a folder that just appeared (and its sub-folders).
func (s *WatcherService) watchNewDir(root Root, path string) {
	if !isDir(path) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.w != nil {
		if s.budget <= 0 {
			s.budget = 1 // always watch new folders directly under watched ones
		}
		s.addTree(root, path)
	}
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

// handle translates an fsnotify event for the shared core. A Chmod-only
// event is an attribute change (see change.attrOnly).
func (s *WatcherService) handle(ev fsnotify.Event) {
	// A new folder of refs (the first "feature/..." branch, a new remote).
	if ev.Has(fsnotify.Create) && s.sharersOf(ev.Name) != nil && isDir(ev.Name) {
		s.mu.Lock()
		if s.w != nil {
			addRefTree(s.w, ev.Name)
		}
		s.mu.Unlock()
	}
	s.changed(fsnotifyChange(ev))
}

func fsnotifyChange(ev fsnotify.Event) change {
	return change{
		path:     ev.Name,
		attrOnly: ev.Op == fsnotify.Chmod,
		created:  ev.Has(fsnotify.Create),
	}
}
