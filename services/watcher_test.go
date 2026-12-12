package services

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/fsnotify/fsnotify"
)

// count returns how many events with this name have been recorded.
func (r *recorder) count(name string) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := 0
	for _, e := range r.events {
		if e.name == name {
			n++
		}
	}
	return n
}

// newWatchedRepo opens a workspace on a fresh repo and returns a watcher that
// knows about its .git folder, without starting a real file watch (handle()
// is fed events directly, so the test doesn't depend on OS timing).
func newWatchedRepo(t *testing.T) (*WatcherService, *recorder, string, string) {
	t.Helper()
	dir := newRepo(t)
	ws, state := newServices(t, &recorder{})
	w, err := ws.Create([]string{dir})
	if err != nil {
		t.Fatal(err)
	}
	repo, ok := state.Repo(w.Roots[0].RepoID)
	if !ok {
		t.Fatal("repository not detected")
	}
	rec := &recorder{}
	watcher := NewWatcherService(state, rec.emit)
	watcher.gitDirs = map[string]string{repo.GitDir: repo.ID}
	return watcher, rec, repo.GitDir, dir
}

// settle waits past the debounce so any queued event has been emitted.
func settle() { time.Sleep(debounce + 150*time.Millisecond) }

func TestWatcherIgnoresChmodOnlyEvents(t *testing.T) {
	watcher, rec, gitDir, dir := newWatchedRepo(t)

	// What a read-only `git status` produces on macOS: attribute changes only.
	watcher.handle(fsnotify.Event{Name: filepath.Join(gitDir, "index"), Op: fsnotify.Chmod})
	watcher.handle(fsnotify.Event{Name: filepath.Join(dir, "a.txt"), Op: fsnotify.Chmod})
	settle()

	if n := rec.count(EvGitChanged); n != 0 {
		t.Fatalf("Chmod-only events must not emit %s, got %d", EvGitChanged, n)
	}
	if n := rec.count(EvFsChanged); n != 0 {
		t.Fatalf("Chmod-only events must not emit %s, got %d", EvFsChanged, n)
	}
}

func TestWatcherStillReportsRealGitChanges(t *testing.T) {
	cases := []struct {
		name string
		op   fsnotify.Op
		file string
	}{
		{"staging rewrites the index", fsnotify.Write, "index"},
		{"a commit creates a new ref", fsnotify.Create, filepath.Join("refs", "heads", "topic")},
		{"git renames index.lock into place", fsnotify.Rename, "index.lock"},
		{"attribute change together with a write", fsnotify.Write | fsnotify.Chmod, "index"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			watcher, rec, gitDir, _ := newWatchedRepo(t)
			watcher.handle(fsnotify.Event{Name: filepath.Join(gitDir, c.file), Op: c.op})
			settle()
			if n := rec.count(EvGitChanged); n != 1 {
				t.Fatalf("%v on .git/%s should emit %s once, got %d", c.op, c.file, EvGitChanged, n)
			}
		})
	}
}

func TestWatcherStillReportsFileEdits(t *testing.T) {
	watcher, rec, _, dir := newWatchedRepo(t)
	watcher.handle(fsnotify.Event{Name: filepath.Join(dir, "a.txt"), Op: fsnotify.Write})
	settle()
	if rec.count(EvFsChanged) != 1 || rec.count(EvGitChanged) != 1 {
		t.Fatalf("an edit should emit %s and %s once each, got %d and %d",
			EvFsChanged, EvGitChanged, rec.count(EvFsChanged), rec.count(EvGitChanged))
	}
}
