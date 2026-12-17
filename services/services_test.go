package services

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"diffscope/internal/store"
)

// ---- helpers ----

type recorder struct {
	mu     sync.Mutex
	events []recorded
}
type recorded struct {
	name string
	data any
}

func (r *recorder) emit(name string, data any) {
	r.mu.Lock()
	r.events = append(r.events, recorded{name, data})
	r.mu.Unlock()
}

func (r *recorder) waitFor(t *testing.T, name string) any {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		r.mu.Lock()
		for _, e := range r.events {
			if e.name == name {
				r.mu.Unlock()
				return e.data
			}
		}
		r.mu.Unlock()
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("event %s never arrived", name)
	return nil
}

func (r *recorder) matches() []Match {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []Match
	for _, e := range r.events {
		if b, ok := e.data.(SearchBatch); ok {
			out = append(out, b.Matches...)
		}
	}
	return out
}

func git(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

func writeFile(t *testing.T, path, body string) {
	t.Helper()
	os.MkdirAll(filepath.Dir(path), 0o755)
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

// newRepo makes a repo with one commit, then a staged change, an unstaged
// change, a staged rename, a deletion and an untracked file.
func newRepo(t *testing.T) string {
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	git(t, dir, "init", "-q", "-b", "main")
	writeFile(t, filepath.Join(dir, "a.txt"), "one\ntwo\n")
	writeFile(t, filepath.Join(dir, "b.txt"), "bee\n")
	writeFile(t, filepath.Join(dir, "old.txt"), "rename me\n")
	writeFile(t, filepath.Join(dir, "gone.txt"), "bye\n")
	writeFile(t, filepath.Join(dir, ".gitignore"), "build/\n")
	git(t, dir, "add", ".")
	git(t, dir, "commit", "-q", "-m", "init")

	writeFile(t, filepath.Join(dir, "a.txt"), "one\nTWO\n")
	git(t, dir, "add", "a.txt")                                    // staged
	writeFile(t, filepath.Join(dir, "a.txt"), "one\nTWO\nthree\n") // + unstaged on top
	git(t, dir, "mv", "old.txt", "new.txt")                        // staged rename
	os.Remove(filepath.Join(dir, "gone.txt"))                      // unstaged delete
	writeFile(t, filepath.Join(dir, "fresh.go"), "package fresh // needle\n")
	writeFile(t, filepath.Join(dir, "build", "out.txt"), "needle in ignored\n")
	return dir
}

func newServices(t *testing.T, rec *recorder) (*WorkspaceService, *State) {
	state := NewState()
	st := store.Open(filepath.Join(t.TempDir(), "workspaces.json"), time.Hour)
	return NewWorkspaceService(state, st, rec.emit, nil), state
}

// ---- tests ----

func TestParseStatus(t *testing.T) {
	out := "# branch.oid abc\x00# branch.head main\x00# branch.ab +2 -1\x00" +
		"1 MM N... 100644 100644 100644 h1 h2 a b.txt\x00" +
		"2 R. N... 100644 100644 100644 h1 h2 R100 new name.txt\x00old.txt\x00" +
		"1 .D N... 100644 100644 000000 h1 h2 gone.txt\x00" +
		"u UU N... 100644 100644 100644 100644 h1 h2 h3 conflict.txt\x00" +
		"? untracked.txt\x00"
	ps := ParseStatus([]byte(out))
	if ps.Branch != "main" || ps.Ahead != 2 || ps.Behind != 1 {
		t.Fatalf("branch: %+v", ps)
	}
	if len(ps.Staged) != 2 || ps.Staged[0].Path != "a b.txt" || ps.Staged[1].Status != "R" || ps.Staged[1].OldPath != "old.txt" {
		t.Fatalf("staged: %+v", ps.Staged)
	}
	want := map[string]string{"a b.txt": "M", "gone.txt": "D", "conflict.txt": "U", "untracked.txt": "?"}
	if len(ps.Unstaged) != len(want) {
		t.Fatalf("unstaged: %+v", ps.Unstaged)
	}
	for _, c := range ps.Unstaged {
		if want[c.Path] != c.Status {
			t.Errorf("unstaged %s: got %s want %s", c.Path, c.Status, want[c.Path])
		}
	}
}

func TestWorkspaceGitAndDiffs(t *testing.T) {
	dir := newRepo(t)
	rec := &recorder{}
	ws, state := newServices(t, rec)

	w, err := ws.Create([]string{dir})
	if err != nil {
		t.Fatal(err)
	}
	if len(w.Roots) != 1 || w.Roots[0].RepoID == "" {
		t.Fatalf("root should be detected as a git repo: %+v", w.Roots)
	}

	g := NewGitService(state)
	st := g.Status()
	if len(st) != 1 {
		t.Fatalf("want 1 repo, got %d", len(st))
	}
	r := st[0]
	if r.Branch != "main" {
		t.Fatalf("branch %q", r.Branch)
	}
	find := func(list []FileChange, path string) FileChange {
		for _, c := range list {
			if c.Path == path {
				return c
			}
		}
		t.Fatalf("%s not in %+v", path, list)
		return FileChange{}
	}
	stagedA := find(r.Staged, "a.txt")
	unstagedA := find(r.Unstaged, "a.txt")
	renamed := find(r.Staged, "new.txt")
	gone := find(r.Unstaged, "gone.txt")
	fresh := find(r.Unstaged, "fresh.go")
	if renamed.Status != "R" || renamed.OldPath != "old.txt" || gone.Status != "D" || fresh.Status != "?" {
		t.Fatalf("statuses wrong: %+v %+v %+v", renamed, gone, fresh)
	}
	if fresh.RootID != w.Roots[0].ID || fresh.RootPath != "fresh.go" {
		t.Fatalf("change should be located in the root: %+v", fresh)
	}

	check := func(c FileChange, mode, left, right string) {
		t.Helper()
		dp, err := g.DiffPair(r.RepoID, c, mode)
		if err != nil {
			t.Fatal(err)
		}
		if dp.Original != left || dp.Modified != right {
			t.Errorf("%s %s: got (%q, %q) want (%q, %q)", mode, c.Path, dp.Original, dp.Modified, left, right)
		}
	}
	check(stagedA, "staged", "one\ntwo\n", "one\nTWO\n")
	check(unstagedA, "unstaged", "one\nTWO\n", "one\nTWO\nthree\n")
	check(renamed, "staged", "rename me\n", "rename me\n")
	check(gone, "unstaged", "bye\n", "")
	check(fresh, "unstaged", "", "package fresh // needle\n")
}

func TestFilesRespectIgnoreAndGuard(t *testing.T) {
	dir := newRepo(t)
	rec := &recorder{}
	ws, state := newServices(t, rec)
	w, _ := ws.Create([]string{dir})
	f := NewFileService(state)
	rootID := w.Roots[0].ID

	entries, err := f.ListDir(rootID, "", false)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e.Name == "build" || e.Name == ".git" {
			t.Fatalf("%s should be hidden", e.Name)
		}
	}
	all, _ := f.ListDir(rootID, "", true)
	if len(all) != len(entries)+1 {
		t.Fatalf("includeIgnored should add build/: %d vs %d", len(all), len(entries))
	}
	if _, err := f.ReadFile(rootID, "../../etc/passwd"); err == nil {
		t.Fatal("escaping the root must fail")
	}
	fc, err := f.ReadFile(rootID, "a.txt")
	if err != nil || fc.Content != "one\nTWO\nthree\n" || fc.EOL != "LF" {
		t.Fatalf("read: %+v %v", fc, err)
	}
	refs, _ := f.ListAllFiles()
	for _, r := range refs {
		if r.Path == "build/out.txt" {
			t.Fatal("quick open must skip ignored files")
		}
	}
}

func TestMultiRootSameRepo(t *testing.T) {
	dir := newRepo(t)
	os.MkdirAll(filepath.Join(dir, "pkg", "x"), 0o755)
	writeFile(t, filepath.Join(dir, "pkg", "x", "x.go"), "package x\n")
	writeFile(t, filepath.Join(dir, "lib", "y.go"), "package y\n")
	rec := &recorder{}
	ws, state := newServices(t, rec)
	w, err := ws.Create([]string{filepath.Join(dir, "pkg"), filepath.Join(dir, "lib")})
	if err != nil {
		t.Fatal(err)
	}
	if w.Roots[0].RepoID == "" || w.Roots[0].RepoID != w.Roots[1].RepoID {
		t.Fatal("two roots in one repo should share the repo")
	}
	st := NewGitService(state).Status()
	if len(st) != 1 {
		t.Fatalf("repo should be listed once, got %d", len(st))
	}
	for _, c := range append(st[0].Staged, st[0].Unstaged...) {
		if c.RootID == "" {
			t.Fatalf("status should be limited to the roots, got %s", c.Path)
		}
	}
}

func TestLabelsAndPersistence(t *testing.T) {
	base, _ := filepath.EvalSymlinks(t.TempDir())
	a := filepath.Join(base, "work", "api")
	b := filepath.Join(base, "personal", "api")
	os.MkdirAll(a, 0o755)
	os.MkdirAll(b, 0o755)

	rec := &recorder{}
	ws, _ := newServices(t, rec)
	w, err := ws.Create([]string{a, b})
	if err != nil {
		t.Fatal(err)
	}
	if w.Roots[0].Label != "work/api" || w.Roots[1].Label != "personal/api" {
		t.Fatalf("labels: %q %q", w.Roots[0].Label, w.Roots[1].Label)
	}
	if w.Name != "api" {
		t.Fatalf("default name should be the first folder's: %q", w.Name)
	}
	ws.Rename(w.ID, "Both APIs")
	if ws.Current().Name != "Both APIs" {
		t.Fatal("rename")
	}

	os.RemoveAll(b)
	w2, err := ws.Open(w.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !w2.Roots[1].Missing {
		t.Fatal("deleted folder should be marked missing, not crash")
	}
	w3, _ := ws.RemoveFolder(w2.Roots[1].ID)
	if len(w3.Roots) != 1 {
		t.Fatal("remove folder")
	}

	ws.Delete(w.ID)
	if ws.Current() != nil || len(ws.List()) != 0 {
		t.Fatal("delete should close and forget the workspace")
	}
	if _, err := os.Stat(a); err != nil {
		t.Fatal("delete must never touch folders on disk")
	}
}

func TestSearchBothEngines(t *testing.T) {
	dir := newRepo(t)
	rec := &recorder{}
	ws, state := newServices(t, rec)
	w, _ := ws.Create([]string{dir})
	root := w.Roots[0]

	var mu sync.Mutex
	var native []Match
	err := searchNative(context.Background(), root, state.Matcher(root.ID), Query{Text: "NEEDLE"}, func(m Match) bool {
		mu.Lock()
		native = append(native, m)
		mu.Unlock()
		return true
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(native) != 1 || native[0].Path != "fresh.go" || native[0].Col != 17 || native[0].Len != 6 {
		t.Fatalf("native: %+v", native)
	}

	s := NewSearchService(state, rec.emit)
	if s.Engine() != "ripgrep" {
		t.Skip("ripgrep not installed")
	}
	s.Start(Query{Text: "needle"})
	done := rec.waitFor(t, EvSearchDone).(SearchDone)
	got := rec.matches()
	if done.Total != 1 || len(got) != 1 || got[0].Path != "fresh.go" || got[0].Col != 17 {
		t.Fatalf("ripgrep: done=%+v matches=%+v", done, got)
	}
}

func TestMakeMatchUTF16AndPreview(t *testing.T) {
	line := "é😀 x"
	m := makeMatch("r", "p", 1, line, len("é😀 "), len(line))
	if m.Col != 4 || m.Len != 1 { // é=1, 😀=2 UTF-16 units, space=1
		t.Fatalf("utf16 col: %+v", m)
	}
	long := make([]byte, 1000)
	for i := range long {
		long[i] = 'a'
	}
	s := string(long) + "HIT"
	m = makeMatch("r", "p", 1, s, 1000, 1003)
	if len([]rune(m.Preview)) > previewWidth+1 || m.Preview[len("…")+m.PreviewCol-1:][:3] != "HIT" {
		t.Fatalf("preview should centre on the match: col=%d %q", m.PreviewCol, m.Preview)
	}
}

func TestGlobs(t *testing.T) {
	cases := []struct {
		glob, path string
		want       bool
	}{
		{"*.go", "a/b/c.go", true},
		{"*.go", "a/b/c.ts", false},
		{"vendor", "vendor/x/y.go", true},
		{"src/**", "src/a/b.ts", true},
		{"src/**/*.ts", "src/a/b.ts", true},
		{"src/*.ts", "src/a/b.ts", false},
	}
	for _, c := range cases {
		if got := globMatch(c.glob, c.path); got != c.want {
			t.Errorf("globMatch(%q, %q) = %v", c.glob, c.path, got)
		}
	}
}

func TestNestedReposInPlainFolder(t *testing.T) {
	parent, _ := filepath.EvalSymlinks(t.TempDir())
	mk := func(rel, file, body string) string {
		dir := filepath.Join(parent, rel)
		os.MkdirAll(dir, 0o755)
		git(t, dir, "init", "-q", "-b", "main")
		writeFile(t, filepath.Join(dir, file), "v1\n")
		git(t, dir, "add", ".")
		git(t, dir, "commit", "-q", "-m", "init")
		writeFile(t, filepath.Join(dir, file), body)
		return dir
	}
	mk("api", "server.go", "v2\n")
	mk("clients/web", "app.ts", "v2\n")
	mk("tools/node_modules/dep", "index.js", "v2\n") // must be skipped
	writeFile(t, filepath.Join(parent, "notes.txt"), "not in any repo\n")

	ws, state := newServices(t, &recorder{})
	w, err := ws.Create([]string{parent})
	if err != nil {
		t.Fatal(err)
	}
	if w.Roots[0].RepoID != "" {
		t.Fatal("the parent folder itself is not a repository")
	}
	st := NewGitService(state).Status()
	if len(st) != 2 {
		t.Fatalf("want 2 nested repos (node_modules skipped), got %d: %+v", len(st), st)
	}
	want := map[string]string{"api": "api/server.go", "web": "clients/web/app.ts"}
	for _, r := range st {
		if len(r.RootIDs) != 1 || r.RootIDs[0] != w.Roots[0].ID {
			t.Fatalf("%s should belong to the parent root: %+v", r.Name, r.RootIDs)
		}
		if len(r.Unstaged) != 1 || r.Unstaged[0].RootPath != want[r.Name] {
			t.Fatalf("%s: change should map into the tree as %s, got %+v", r.Name, want[r.Name], r.Unstaged)
		}
		dp, err := NewGitService(state).DiffPair(r.RepoID, r.Unstaged[0], "unstaged")
		if err != nil || dp.Original != "v1\n" || dp.Modified != "v2\n" {
			t.Fatalf("%s diff: %+v %v", r.Name, dp, err)
		}
	}
}

func TestFindDefinitions(t *testing.T) {
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	writeFile(t, filepath.Join(dir, "a.go"), "package a\n\nfunc greet(n string) string { return n }\n\nfunc (r *Repo) Save() error { return nil }\n\nvar x = greet(\"hi\")\n")
	writeFile(t, filepath.Join(dir, "b.ts"), "export const render = (p: Props) => {}\nclass Widget {\n  private async load(id: string): Promise<void> {\n  }\n}\nrender(props)\n")
	writeFile(t, filepath.Join(dir, "c.py"), "def greet(name):\n    pass\n\ngreet('x')\n")
	writeFile(t, filepath.Join(dir, "d.js"), "module.exports = {\n  close: function (h) {},\n  open: async (p) => p,\n}\nexports.flush = function () {}\n")
	ws, state := newServices(t, &recorder{})
	if _, err := ws.Create([]string{dir}); err != nil {
		t.Fatal(err)
	}
	s := NewSearchService(state, (&recorder{}).emit)
	check := func(name string, want ...string) {
		t.Helper()
		got, err := s.FindDefinitions(name, "", "")
		if err != nil {
			t.Fatal(err)
		}
		var locs []string
		for _, m := range got {
			locs = append(locs, m.Path+":"+itoa(m.Line))
			if m.Preview[m.PreviewCol:m.PreviewCol+m.Len] != name {
				t.Errorf("%s: match should point at the name, got %q", name, m.Preview[m.PreviewCol:m.PreviewCol+m.Len])
			}
		}
		if strings.Join(locs, ",") != strings.Join(want, ",") {
			t.Errorf("FindDefinitions(%q) = %v, want %v", name, locs, want)
		}
	}
	check("greet", "a.go:3", "c.py:1") // calls on a.go:7 and c.py:4 are not definitions
	check("Save", "a.go:5")            // Go method with a receiver
	check("render", "b.ts:1")          // arrow function
	check("load", "b.ts:3")            // class method with modifiers
	check("close", "d.js:2")           // object member functions
	check("open", "d.js:3")
	check("flush", "d.js:5") // CommonJS export
	if _, err := s.FindDefinitions("not a name", "", ""); err == nil {
		t.Error("non-identifiers must be rejected")
	}
}

// Two checkouts of the same code in one workspace: a lookup finds the
// definition in the checkout it started from, and only looks elsewhere when
// that checkout has none.
func TestFindDefinitionsPrefersOwnCheckout(t *testing.T) {
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	for _, wt := range []string{"main", "feature"} {
		writeFile(t, filepath.Join(dir, wt, "src", "util.js"), "export function helper() {}\n")
	}
	writeFile(t, filepath.Join(dir, "main", "only.js"), "export function onlyInMain() {}\n")
	ws, state := newServices(t, &recorder{})
	w, err := ws.Create([]string{dir})
	if err != nil {
		t.Fatal(err)
	}
	root := w.Roots[0].ID
	s := NewSearchService(state, (&recorder{}).emit)
	paths := func(name, dir string) string {
		t.Helper()
		got, err := s.FindDefinitions(name, root, dir)
		if err != nil {
			t.Fatal(err)
		}
		var ps []string
		for _, m := range got {
			ps = append(ps, m.Path)
		}
		sort.Strings(ps)
		return strings.Join(ps, ",")
	}
	if got := paths("helper", "feature"); got != "feature/src/util.js" {
		t.Errorf("from feature: %s", got)
	}
	if got := paths("helper", ""); got != "feature/src/util.js,main/src/util.js" {
		t.Errorf("whole root: %s", got)
	}
	if got := paths("onlyInMain", "feature"); got != "main/only.js" {
		t.Errorf("should fall back to the rest of the workspace: %s", got)
	}
}

// Python module-level assignments are found by the text search, but not
// indented ones, keyword arguments or comparisons, and not in other languages.
func TestFindDefinitionsPythonAssignments(t *testing.T) {
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	writeFile(t, filepath.Join(dir, "settings.py"), "MAX_RETRIES = 3\nTIMEOUT: int = 30\nif MAX_RETRIES == 3:\n    MAX_RETRIES = 4\nconnect(MAX_RETRIES=5)\nPLATFORM = {\n}\n")
	writeFile(t, filepath.Join(dir, "app.js"), "MAX_RETRIES = 3\n")
	ws, state := newServices(t, &recorder{})
	if _, err := ws.Create([]string{dir}); err != nil {
		t.Fatal(err)
	}
	s := NewSearchService(state, (&recorder{}).emit)
	for name, want := range map[string]string{"MAX_RETRIES": "settings.py:1", "TIMEOUT": "settings.py:2", "PLATFORM": "settings.py:6"} {
		got, err := s.FindDefinitions(name, "", "")
		if err != nil {
			t.Fatal(err)
		}
		var locs []string
		for _, m := range got {
			locs = append(locs, m.Path+":"+itoa(m.Line))
		}
		if strings.Join(locs, ",") != want {
			t.Errorf("FindDefinitions(%q) = %v, want %v", name, locs, want)
		}
	}
}

// ListProjectFiles lists one folder of a root: a git checkout through git,
// a plain folder by walking it.
func TestListProjectFiles(t *testing.T) {
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	writeFile(t, filepath.Join(dir, "plain", "a.py"), "")
	writeFile(t, filepath.Join(dir, "plain", "sub", "b.py"), "")
	repo := filepath.Join(dir, "wt")
	writeFile(t, filepath.Join(repo, "c.py"), "")
	writeFile(t, filepath.Join(repo, "ignored.log"), "")
	writeFile(t, filepath.Join(repo, ".gitignore"), "*.log\n")
	git(t, repo, "init", "-q", "-b", "main")
	ws, state := newServices(t, &recorder{})
	w, err := ws.Create([]string{dir})
	if err != nil {
		t.Fatal(err)
	}
	f := NewFileService(state)
	root := w.Roots[0].ID
	for in, want := range map[string]string{"plain": "plain/a.py,plain/sub/b.py", "wt": "wt/.gitignore,wt/c.py"} {
		got, err := f.ListProjectFiles(root, in)
		if err != nil {
			t.Fatal(err)
		}
		sort.Strings(got)
		if strings.Join(got, ",") != want {
			t.Errorf("ListProjectFiles(%q) = %v, want %v", in, got, want)
		}
	}
	if _, err := f.ListProjectFiles(root, "../outside"); err == nil {
		t.Error("a folder outside the root must be refused")
	}
}
