package services

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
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
	watcher.setGitDirs(map[string]string{repo.GitDir: repo.ID}, map[string][]string{repo.CommonDir: {repo.ID}})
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
	watcher.setGitDirs(map[string]string{gitDir: "g_main", wtGitDir: "g_wt"}, map[string][]string{gitDir: {"g_main", "g_wt"}})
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

// newWorktrees makes a repository with two linked worktrees, all on branches
// that exist, and returns the main checkout and the worktree folders.
func newWorktrees(t *testing.T) (main, one, two string) {
	t.Helper()
	main = newRepo(t)
	parent, _ := filepath.EvalSymlinks(t.TempDir())
	one, two = filepath.Join(parent, "one"), filepath.Join(parent, "two")
	git(t, main, "worktree", "add", "-q", one, "-b", "one")
	git(t, main, "worktree", "add", "-q", two, "-b", "two")
	return main, one, two
}

// openWorktrees opens folders as a workspace and returns a watcher that knows
// their git folders, plus each folder's repository.
func openWorktrees(t *testing.T, folders ...string) (*WatcherService, *recorder, []*Repo) {
	t.Helper()
	ws, state := newServices(t, &recorder{})
	w, err := ws.Create(folders)
	if err != nil {
		t.Fatal(err)
	}
	var repos []*Repo
	gitDirs, commonDirs := map[string]string{}, map[string][]string{}
	for _, root := range w.Roots {
		repo, ok := state.Repo(root.RepoID)
		if !ok {
			t.Fatal("repository not detected")
		}
		repos = append(repos, repo)
		gitDirs[repo.GitDir] = repo.ID
		commonDirs[repo.CommonDir] = append(commonDirs[repo.CommonDir], repo.ID)
	}
	rec := &recorder{}
	watcher := NewWatcherService(state, rec.emit)
	watcher.setGitDirs(gitDirs, commonDirs)
	return watcher, rec, repos
}

// refreshed feeds one change to the watcher and returns the repository IDs
// its GitChanged event named (nil if there was none).
func refreshed(watcher *WatcherService, rec *recorder, path string) []string {
	rec.mu.Lock()
	rec.events = nil
	rec.mu.Unlock()
	watcher.changed(change{path: path})
	settle()
	rec.mu.Lock()
	defer rec.mu.Unlock()
	for _, e := range rec.events {
		if ev, ok := e.data.(GitChangedEvent); ok {
			return ev.RepoIDs
		}
	}
	return nil
}

func sortedIDs(repos ...*Repo) []string {
	var ids []string
	for _, r := range repos {
		ids = append(ids, r.ID)
	}
	sort.Strings(ids)
	return ids
}

func TestWatcherRefreshesAllWorktreesForSharedRefs(t *testing.T) {
	main, one, two := newWorktrees(t)
	watcher, rec, repos := openWorktrees(t, main, one, two)
	common := filepath.Join(main, ".git")
	for _, r := range repos {
		if r.CommonDir != common {
			t.Fatalf("%s: common git folder %q, want %q", r.Name, r.CommonDir, common)
		}
	}
	all := sortedIDs(repos...)
	cases := []struct {
		path string
		want []string
	}{
		{filepath.Join("refs", "remotes", "origin", "topic"), all},
		{"packed-refs", all},
		{filepath.Join("logs", "refs", "remotes", "origin", "topic"), all},
		{"index", sortedIDs(repos[0])},
		{"HEAD", sortedIDs(repos[0])},
		{filepath.Join("worktrees", "one", "index"), sortedIDs(repos[1])},
		{filepath.Join("worktrees", "two", "FETCH_HEAD"), sortedIDs(repos[2])},
		{filepath.Join("worktrees", "one", "refs", "bisect", "bad"), sortedIDs(repos[1])},
		{filepath.Join("objects", "ab", "cdef0123"), nil},
	}
	for _, c := range cases {
		got := refreshed(watcher, rec, filepath.Join(common, c.path))
		if strings.Join(got, ",") != strings.Join(c.want, ",") {
			t.Errorf(".git/%s: refreshed %v, want %v", c.path, got, c.want)
		}
	}
	if n := rec.count(EvFsChanged); n != 0 {
		t.Errorf("git folder changes are not file changes, got %d", n)
	}
}

// With only linked worktrees open, the common git folder belongs to none of
// them, but its refs still affect all of them.
func TestWatcherSharedRefsWithoutMainCheckout(t *testing.T) {
	main, one, two := newWorktrees(t)
	watcher, rec, repos := openWorktrees(t, one, two)
	common := filepath.Join(main, ".git")
	got := refreshed(watcher, rec, filepath.Join(common, "refs", "remotes", "origin", "topic"))
	if want := sortedIDs(repos...); strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("remote ref: refreshed %v, want %v", got, want)
	}
	for _, p := range []string{"index", filepath.Join("objects", "ab", "cd")} {
		if got := refreshed(watcher, rec, filepath.Join(common, p)); got != nil {
			t.Errorf(".git/%s belongs to no open repository, refreshed %v", p, got)
		}
	}
}
