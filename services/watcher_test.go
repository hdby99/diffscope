package services

import (
	"os"
	"path/filepath"
	"sort"
	"testing"
	"time"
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

// fsChanges returns every RootChange from the recorded FsChanged events.
func (r *recorder) fsChanges() []RootChange {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []RootChange
	for _, e := range r.events {
		if ev, ok := e.data.(FsChangedEvent); ok {
			out = append(out, ev.Changes...)
		}
	}
	return out
}

// newWatchedRepo opens a workspace on a fresh repo and returns a watcher that
// knows about its .git folder, without starting a real file watch (the core
// is fed changes directly, so the test doesn't depend on OS timing).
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
	watcher.setGitDirs(map[string]string{repo.GitDir: repo.ID})
	return watcher, rec, repo.GitDir, dir
}

// settle waits past the debounce so any queued event has been emitted.
func settle() { time.Sleep(debounce + 150*time.Millisecond) }

func TestWatcherIgnoresAttributeOnlyChanges(t *testing.T) {
	watcher, rec, gitDir, dir := newWatchedRepo(t)

	// What a read-only `git status` produces on macOS: attribute changes only.
	watcher.changed(change{path: filepath.Join(gitDir, "index"), attrOnly: true})
	watcher.changed(change{path: filepath.Join(dir, "a.txt"), attrOnly: true})
	settle()

	if n := rec.count(EvGitChanged); n != 0 {
		t.Fatalf("attribute-only changes must not emit %s, got %d", EvGitChanged, n)
	}
	if n := rec.count(EvFsChanged); n != 0 {
		t.Fatalf("attribute-only changes must not emit %s, got %d", EvFsChanged, n)
	}
}

func TestWatcherReportsGitFolderChanges(t *testing.T) {
	for _, file := range []string{"index", "HEAD", filepath.Join("refs", "heads", "topic"), "index.lock"} {
		t.Run(file, func(t *testing.T) {
			watcher, rec, gitDir, _ := newWatchedRepo(t)
			watcher.changed(change{path: filepath.Join(gitDir, file)})
			settle()
			if n := rec.count(EvGitChanged); n != 1 {
				t.Fatalf("a change to .git/%s should emit %s once, got %d", file, EvGitChanged, n)
			}
			if n := rec.count(EvFsChanged); n != 0 {
				t.Fatalf("a change inside .git should not emit %s, got %d", EvFsChanged, n)
			}
		})
	}
}

func TestWatcherReportsFileEdits(t *testing.T) {
	watcher, rec, _, dir := newWatchedRepo(t)
	watcher.changed(change{path: filepath.Join(dir, "a.txt")})
	settle()
	if rec.count(EvFsChanged) != 1 || rec.count(EvGitChanged) != 1 {
		t.Fatalf("an edit should emit %s and %s once each, got %d and %d",
			EvFsChanged, EvGitChanged, rec.count(EvFsChanged), rec.count(EvGitChanged))
	}
	ch := rec.fsChanges()
	if len(ch) != 1 || len(ch[0].Files) != 1 || ch[0].Files[0] != "a.txt" || ch[0].Dirs[0] != "" {
		t.Fatalf("unexpected change: %+v", ch)
	}
}

func TestWatcherDropsIgnoredPaths(t *testing.T) {
	watcher, rec, _, dir := newWatchedRepo(t)
	if err := os.WriteFile(filepath.Join(dir, ".gitignore"), []byte(".venv/\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	watcher.state.InvalidateIgnores()
	watcher.changed(change{path: filepath.Join(dir, ".venv", "lib", "site.py")})
	watcher.changed(change{path: filepath.Join(dir, ".venv"), isDir: true, created: true})
	settle()
	if n := rec.count(EvFsChanged) + rec.count(EvGitChanged); n != 0 {
		t.Fatalf("changes inside an ignored folder should emit nothing, got %d events", n)
	}
}

func TestWatcherRescanReloadsWholeRoot(t *testing.T) {
	watcher, rec, _, dir := newWatchedRepo(t)
	for _, d := range []string{"a/b/c", "d"} {
		if err := os.MkdirAll(filepath.Join(dir, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	watcher.rescan(filepath.Join(dir, "a"))
	settle()
	if n := rec.count(EvGitChanged); n != 1 {
		t.Fatalf("lost events should refresh git status once, got %d", n)
	}
	ch := rec.fsChanges()
	if len(ch) != 1 {
		t.Fatalf("want one root change, got %+v", ch)
	}
	dirs := append([]string(nil), ch[0].Dirs...)
	sort.Strings(dirs)
	want := []string{"", "a", "a/b", "a/b/c", "d"}
	if len(dirs) != len(want) {
		t.Fatalf("lost events should reload every folder of the root: got %v, want %v", dirs, want)
	}
	for i := range want {
		if dirs[i] != want[i] {
			t.Fatalf("lost events should reload every folder of the root: got %v, want %v", dirs, want)
		}
	}
}

// A linked worktree's git folder sits inside the main repository's, so a
// change there must refresh the worktree's repository, not the main one.
func TestWatcherPicksDeepestGitFolder(t *testing.T) {
	watcher, rec, gitDir, _ := newWatchedRepo(t)
	wtGitDir := filepath.Join(gitDir, "worktrees", "wt")
	watcher.setGitDirs(map[string]string{gitDir: "g_main", wtGitDir: "g_wt"})
	for i := 0; i < 20; i++ { // map order is random: try it many times
		watcher.changed(change{path: filepath.Join(wtGitDir, "index")})
	}
	settle()
	for _, e := range rec.events {
		if ev, ok := e.data.(GitChangedEvent); ok {
			if len(ev.RepoIDs) != 1 || ev.RepoIDs[0] != "g_wt" {
				t.Fatalf("worktree index change should refresh only g_wt, got %v", ev.RepoIDs)
			}
		}
	}
	if rec.count(EvGitChanged) != 1 {
		t.Fatalf("want one %s, got %d", EvGitChanged, rec.count(EvGitChanged))
	}
}

func TestWatcherIgnoresNewGitObjects(t *testing.T) {
	watcher, rec, gitDir, _ := newWatchedRepo(t)
	watcher.changed(change{path: filepath.Join(gitDir, "objects", "ab", "cdef0123"), created: true})
	watcher.changed(change{path: filepath.Join(gitDir, "objects", "pack", "pack-1.pack"), created: true})
	settle()
	if n := rec.count(EvGitChanged) + rec.count(EvFsChanged); n != 0 {
		t.Fatalf("new git objects alone should emit nothing, got %d events", n)
	}
}
