//go:build darwin

package services

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/fsnotify/fsevents"
)

func TestFSEventsFlagMapping(t *testing.T) {
	cases := []struct {
		name  string
		flags fsevents.EventFlags
		want  change
	}{
		{"git status touching the index", fsevents.ItemInodeMetaMod | fsevents.ItemIsFile, change{attrOnly: true}},
		{"extended attributes", fsevents.ItemXattrMod | fsevents.ItemIsFile, change{attrOnly: true}},
		{"owner and Finder info", fsevents.ItemChangeOwner | fsevents.ItemFinderInfoMod, change{attrOnly: true}},
		{"no item flags", 0, change{attrOnly: true}},
		{"write with metadata", fsevents.ItemModified | fsevents.ItemInodeMetaMod | fsevents.ItemIsFile, change{}},
		{"new folder", fsevents.ItemCreated | fsevents.ItemIsDir, change{created: true, isDir: true}},
		{"removed file", fsevents.ItemRemoved | fsevents.ItemIsFile, change{}},
		{"renamed file", fsevents.ItemRenamed | fsevents.ItemIsFile, change{}},
	}
	for _, c := range cases {
		got := fseventsChange("/x", c.flags)
		c.want.path = "/x"
		if got != c.want {
			t.Errorf("%s: got %+v, want %+v", c.name, got, c.want)
		}
	}
}

// waitForChange waits until an FsChanged event lists file under the root.
func waitForChange(t *testing.T, rec *recorder, file string) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		for _, ch := range rec.fsChanges() {
			for _, f := range ch.Files {
				if f == file {
					return
				}
			}
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("no %s event for %s; got %+v", EvFsChanged, file, rec.fsChanges())
}

func waitForCount(t *testing.T, rec *recorder, name string, n int) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if rec.count(name) >= n {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("want at least %d %s events, got %d", n, name, rec.count(name))
}

// A file written deep inside a big root is seen without expanding anything.
// The root is opened through its symlinked temp path (/var/... is really
// /private/var/...), as a user might, and must still match what FSEvents reports.
func TestFSEventsSeesDeepChanges(t *testing.T) {
	dir := t.TempDir() // not resolved on purpose
	git(t, dir, "init", "-q", "-b", "main")
	writeFile(t, filepath.Join(dir, "a.txt"), "a\n")
	git(t, dir, "add", ".")
	git(t, dir, "commit", "-q", "-m", "init")
	// More folders than the old 1,500-folder kqueue budget, walked before the
	// deep folder, so the old backend would never have watched it.
	for i := 0; i < 1600; i++ {
		if err := os.MkdirAll(filepath.Join(dir, "aaa", fmt.Sprintf("d%04d", i)), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	deep := filepath.Join("zzz", "l1", "l2", "l3", "l4", "l5", "l6", "l7", "l8", "l9", "l10")
	if err := os.MkdirAll(filepath.Join(dir, deep), 0o755); err != nil {
		t.Fatal(err)
	}

	ws, state := newServices(t, &recorder{})
	w, err := ws.Create([]string{dir})
	if err != nil {
		t.Fatal(err)
	}
	rec := &recorder{}
	watcher := NewWatcherService(state, rec.emit)
	watcher.restart(w)
	defer watcher.restart(nil)
	time.Sleep(500 * time.Millisecond) // let the stream start

	file := filepath.ToSlash(filepath.Join(deep, "new.go"))
	writeFile(t, filepath.Join(dir, deep, "new.go"), "package deep\n")
	waitForChange(t, rec, file)
	waitForCount(t, rec, EvGitChanged, 1)

	// Ignored folders emit nothing.
	settle()
	before := rec.count(EvFsChanged) + rec.count(EvGitChanged)
	writeFile(t, filepath.Join(dir, ".gitignore"), ".venv/\n")
	waitForChange(t, rec, ".gitignore")
	settle()
	before = rec.count(EvFsChanged) + rec.count(EvGitChanged)
	writeFile(t, filepath.Join(dir, ".venv", "lib", "site.py"), "x = 1\n")
	time.Sleep(streamLatency + debounce + 500*time.Millisecond)
	if after := rec.count(EvFsChanged) + rec.count(EvGitChanged); after != before {
		t.Fatalf("writing inside an ignored folder should emit nothing, got %d new events", after-before)
	}

	// git commands update the Changes panel.
	git(t, dir, "add", "-A")
	waitForCount(t, rec, EvGitChanged, 3)

	// After stopping, nothing more arrives.
	watcher.restart(nil)
	settle()
	before = rec.count(EvFsChanged) + rec.count(EvGitChanged)
	writeFile(t, filepath.Join(dir, "after.txt"), "late\n")
	time.Sleep(streamLatency + debounce + 500*time.Millisecond)
	if after := rec.count(EvFsChanged) + rec.count(EvGitChanged); after != before {
		t.Fatalf("a stopped watcher should emit nothing, got %d new events", after-before)
	}
}

// A linked worktree's git folder lives outside its root; a commit there must
// still refresh git status.
func TestFSEventsWatchesWorktreeGitDir(t *testing.T) {
	main := newRepo(t)
	git(t, main, "commit", "-q", "-m", "staged")
	wt := filepath.Join(t.TempDir(), "wt")
	git(t, main, "worktree", "add", "-q", wt, "-b", "topic")
	wt, _ = filepath.EvalSymlinks(wt)

	ws, state := newServices(t, &recorder{})
	w, err := ws.Create([]string{wt})
	if err != nil {
		t.Fatal(err)
	}
	repo, ok := state.Repo(w.Roots[0].RepoID)
	if !ok || !strings.Contains(filepath.ToSlash(repo.GitDir), ".git/worktrees/") {
		t.Fatalf("expected a linked worktree git folder, got %+v", repo)
	}
	rec := &recorder{}
	watcher := NewWatcherService(state, rec.emit)
	watcher.restart(w)
	defer watcher.restart(nil)
	time.Sleep(500 * time.Millisecond)

	// An empty commit only writes git folders: the worktree's own (under the
	// main repository's .git/worktrees/) and the shared refs. Nothing in the
	// worktree's files changes, so only the git-folder watch can see it.
	settle()
	n0, f0 := rec.count(EvGitChanged), rec.count(EvFsChanged)
	git(t, wt, "commit", "-q", "--allow-empty", "-m", "in worktree")
	waitForCount(t, rec, EvGitChanged, n0+1)
	settle()
	if f := rec.count(EvFsChanged); f != f0 {
		t.Fatalf("git folder writes should not show up as file changes, got %+v", rec.fsChanges())
	}
}

// With only linked worktrees open, a ref update in the shared git folder (a
// fetch from a terminal) must be noticed and refresh each of them.
func TestFSEventsSharedRefsRefreshAllWorktrees(t *testing.T) {
	main, one, two := newWorktrees(t)
	ws, state := newServices(t, &recorder{})
	w, err := ws.Create([]string{one, two})
	if err != nil {
		t.Fatal(err)
	}
	rec := &recorder{}
	watcher := NewWatcherService(state, rec.emit)
	watcher.restart(w)
	defer watcher.restart(nil)
	time.Sleep(500 * time.Millisecond)
	settle()
	rec.mu.Lock()
	rec.events = nil
	rec.mu.Unlock()

	// Only .git/refs/remotes and .git/logs change: neither worktree's own folder.
	git(t, main, "update-ref", "refs/remotes/origin/topic", "HEAD")
	waitForCount(t, rec, EvGitChanged, 1)
	rec.mu.Lock()
	defer rec.mu.Unlock()
	for _, e := range rec.events {
		if ev, ok := e.data.(GitChangedEvent); ok && len(ev.RepoIDs) != 2 {
			t.Fatalf("want both worktrees refreshed, got %v", ev.RepoIDs)
		}
	}
}
