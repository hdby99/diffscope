//go:build darwin

package services

import (
	"log"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/fsnotify/fsevents"

	"diffscope/internal/pathguard"
)

// The FSEvents backend (macOS). See WatcherService for the overview.
//
// FSEvents is macOS's recursive change feed: you give it folders and it
// reports every change below them, however deep, without an open file handle
// per file or folder. (The older kqueue API, which fsnotify uses on macOS,
// needs one handle for every file in every watched folder: thousands for a
// big repository.) So there is no budget here, and ExpandDir does nothing.
type backend struct {
	stream *fsevents.EventStream
	done   chan struct{} // closed when the stream is stopped
}

// streamLatency is how long FSEvents gathers changes before reporting them.
// The shared debounce is added on top.
const streamLatency = 200 * time.Millisecond

// restart is called when the workspace changes: stop the old stream and
// start one covering the new workspace.
func (s *WatcherService) restart(ws *Workspace) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.stopStream()
	s.setGitDirs(nil, nil)
	if ws == nil {
		return
	}

	// FSEvents reports real paths (symlinks resolved). Root paths already are
	// (see WorkspaceService), so resolve the git folders the same way.
	gitDirs, commonDirs := map[string]string{}, map[string][]string{}
	var paths []string
	for _, r := range s.state.Roots() {
		paths = append(paths, r.Path)
	}
	for _, repo := range s.state.Repos() {
		gitDir := realPath(repo.GitDir)
		gitDirs[gitDir] = repo.ID
		// A linked worktree's git folder lives outside its root (under the
		// main repository's .git/worktrees/<name>): watch it as well.
		paths = append(paths, gitDir)
		// So does the common folder, where a worktree's refs live.
		commonDir := realPath(repo.CommonDir)
		commonDirs[commonDir] = append(commonDirs[commonDir], repo.ID)
		paths = append(paths, commonDir)
	}
	s.setGitDirs(gitDirs, commonDirs)

	es := &fsevents.EventStream{
		Paths:   dedupeNested(paths),
		Latency: streamLatency,
		Flags:   fsevents.FileEvents, // one event per file, not just per folder
		Events:  make(chan []fsevents.Event, 64),
	}
	if err := es.Start(); err != nil {
		log.Printf("watcher: could not start FSEvents: %v", err)
		return
	}
	s.stream, s.done = es, make(chan struct{})
	go s.loop(es.Events, s.done)
}

// stopStream stops the current stream, if any. Caller holds s.mu.
func (s *WatcherService) stopStream() {
	if s.stream == nil {
		return
	}
	events := s.stream.Events
	// The loop keeps reading while we stop, so a delivery that is in progress
	// can't block FSEvents' own thread.
	s.stream.Stop()
	close(s.done)
	s.stream, s.done = nil, nil
	go func() { // read anything still in flight, then let it go
		for {
			select {
			case <-events:
			case <-time.After(2 * time.Second):
				return
			}
		}
	}()
}

// ExpandDir is called by the frontend when you open a folder in the tree.
// On macOS there is nothing to do: FSEvents already watches every folder.
func (s *WatcherService) ExpandDir(rootID, rel string) {}

// watchNewDir does nothing on macOS: new folders are covered automatically.
func (s *WatcherService) watchNewDir(root Root, path string) {}

func (s *WatcherService) loop(events <-chan []fsevents.Event, done <-chan struct{}) {
	for {
		select {
		case <-done:
			return
		case batch := <-events:
			select {
			case <-done: // stopped while this batch was waiting
				return
			default:
			}
			s.handleBatch(batch)
		}
	}
}

// Flags that mean the contents or name of an item changed.
const contentFlags = fsevents.ItemCreated | fsevents.ItemRemoved | fsevents.ItemRenamed | fsevents.ItemModified

// Flags that mean the OS lost track of some changes.
const lostFlags = fsevents.MustScanSubDirs | fsevents.KernelDropped | fsevents.UserDropped

func (s *WatcherService) handleBatch(batch []fsevents.Event) {
	for _, ev := range batch {
		path := eventPath(ev.Path)
		if ev.Flags&lostFlags != 0 {
			s.rescan(path)
			continue
		}
		s.changed(fseventsChange(path, ev.Flags))
	}
}

// fseventsChange maps FSEvents flags to the core's view. An event with only
// metadata flags (inode metadata, extended attributes, owner, Finder info)
// and none of create/remove/rename/modify is attribute-only. So is an event
// with no item flags at all (history markers, mount notices): nothing in the
// workspace changed.
func fseventsChange(path string, f fsevents.EventFlags) change {
	return change{
		path:     path,
		attrOnly: f&contentFlags == 0,
		created:  f&fsevents.ItemCreated != 0,
		isDir:    f&fsevents.ItemIsDir != 0,
	}
}

// eventPath makes an FSEvents path absolute and clean.
func eventPath(p string) string {
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return filepath.Clean(p)
}

// realPath returns p with symlinks resolved (p itself if that fails).
func realPath(p string) string {
	if r, err := filepath.EvalSymlinks(p); err == nil {
		return r
	}
	return p
}

// dedupeNested drops paths inside other paths in the list (FSEvents watches
// recursively, so they're already covered) and duplicates.
func dedupeNested(paths []string) []string {
	sort.Slice(paths, func(i, j int) bool { return len(paths[i]) < len(paths[j]) })
	var out []string
	for _, p := range paths {
		covered := false
		for _, q := range out {
			if pathguard.Within(q, p) {
				covered = true
				break
			}
		}
		if !covered {
			out = append(out, p)
		}
	}
	sort.Strings(out)
	return out
}
