package services

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"

	"diffscope/internal/gitexec"
)

func TestParseNameStatus(t *testing.T) {
	out := "M\x00a b.txt\x00R087\x00old.txt\x00new.txt\x00A\x00add.go\x00D\x00gone.txt\x00C50\x00src.txt\x00copy.txt\x00"
	got := ParseNameStatus([]byte(out))
	want := []FileChange{
		{Path: "a b.txt", Status: "M"},
		{Path: "add.go", Status: "A"},
		{Path: "copy.txt", Status: "A"},
		{Path: "gone.txt", Status: "D"},
		{Path: "new.txt", OldPath: "old.txt", Status: "R"},
	}
	if len(got) != len(want) {
		t.Fatalf("got %+v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("%d: got %+v want %+v", i, got[i], want[i])
		}
	}
}

func TestGitexecRefusesWritingOptions(t *testing.T) {
	dir := t.TempDir()
	for _, args := range [][]string{
		{"diff", "--output=x.txt"},
		{"diff", "--ext-diff"},
		{"fetch"},
		{"pull"},
	} {
		if _, err := gitexec.Run(context.Background(), dir, args...); err == nil || !strings.Contains(err.Error(), "not allowed") {
			t.Errorf("%v: want refusal, got %v", args, err)
		}
	}
}

// compareRepo: main has a.txt and keep.txt. The feature branch edits a.txt,
// renames keep.txt and adds feature.go; after that, main gets a commit of its
// own (which must not show up). Then an uncommitted edit and a new file.
func compareRepo(t *testing.T) string {
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	git(t, dir, "init", "-q", "-b", "main")
	writeFile(t, filepath.Join(dir, "a.txt"), "one\n")
	writeFile(t, filepath.Join(dir, "keep.txt"), "a file that will be renamed\nwith a few lines\nso git sees the rename\n")
	git(t, dir, "add", ".")
	git(t, dir, "commit", "-q", "-m", "init")

	git(t, dir, "switch", "-q", "-c", "feature")
	writeFile(t, filepath.Join(dir, "a.txt"), "one\ntwo\n")
	writeFile(t, filepath.Join(dir, "feature.go"), "package feature\n")
	git(t, dir, "mv", "keep.txt", "kept.txt")
	git(t, dir, "add", ".")
	git(t, dir, "commit", "-q", "-m", "feature work")

	git(t, dir, "switch", "-q", "main")
	writeFile(t, filepath.Join(dir, "main-only.txt"), "landed on main later\n")
	git(t, dir, "add", ".")
	git(t, dir, "commit", "-q", "-m", "main moves on")
	git(t, dir, "switch", "-q", "feature")

	writeFile(t, filepath.Join(dir, "a.txt"), "one\ntwo\nthree\n") // uncommitted
	writeFile(t, filepath.Join(dir, "scratch.txt"), "untracked\n")
	return dir
}

func TestCompareWithBranch(t *testing.T) {
	dir := compareRepo(t)
	ws, state := newServices(t, &recorder{})
	if _, err := ws.Create([]string{dir}); err != nil {
		t.Fatal(err)
	}
	g := NewGitService(state)
	repoID := g.Status()[0].RepoID

	bl, err := g.Branches(repoID)
	if err != nil {
		t.Fatal(err)
	}
	if bl.Default != "refs/heads/main" {
		t.Fatalf("default base %q", bl.Default)
	}
	names := map[string]string{}
	for _, r := range bl.Refs {
		names[r.Name] = r.Kind
	}
	if names["main"] != "branch" || names["feature"] != "branch" {
		t.Fatalf("refs: %+v", bl.Refs)
	}

	paths := func(c *Comparison) map[string]FileChange {
		m := map[string]FileChange{}
		for _, f := range c.Files {
			m[f.Path] = f
		}
		return m
	}

	// Committed only: the branch's own three changes, nothing from main.
	c, err := g.Compare(repoID, "refs/heads/main", false)
	if err != nil {
		t.Fatal(err)
	}
	got := paths(c)
	if len(got) != 3 || got["a.txt"].Status != "M" || got["feature.go"].Status != "A" || got["kept.txt"].OldPath != "keep.txt" {
		t.Fatalf("committed: %+v", c.Files)
	}
	if _, ok := got["main-only.txt"]; ok {
		t.Fatal("a commit made on main after the split shows up as a change")
	}
	dp, err := g.CompareDiffPair(repoID, "refs/heads/main", got["a.txt"], false)
	if err != nil || dp.Original != "one\n" || dp.Modified != "one\ntwo\n" {
		t.Fatalf("committed a.txt: %+v %v", dp, err)
	}

	// With uncommitted work: the working copy, plus the untracked file.
	c, err = g.Compare(repoID, "refs/heads/main", true)
	if err != nil {
		t.Fatal(err)
	}
	got = paths(c)
	if len(got) != 4 || got["scratch.txt"].Status != "?" || got["scratch.txt"].RootPath != "scratch.txt" {
		t.Fatalf("with uncommitted: %+v", c.Files)
	}
	dp, err = g.CompareDiffPair(repoID, "refs/heads/main", got["a.txt"], true)
	if err != nil || dp.Original != "one\n" || dp.Modified != "one\ntwo\nthree\n" {
		t.Fatalf("working a.txt: %+v %v", dp, err)
	}
	dp, err = g.CompareDiffPair(repoID, "refs/heads/main", got["kept.txt"], true)
	if err != nil || dp.Original == "" || dp.Original != dp.Modified {
		t.Fatalf("renamed file should compare old name with new: %+v %v", dp, err)
	}

	// Anything that isn't a full ref name is refused before git sees it.
	if _, err := g.Compare(repoID, "--output=x", true); err == nil {
		t.Fatal("option-like base accepted")
	}
}

func TestFetchUpdatesOnlyRemoteBranches(t *testing.T) {
	remote, _ := filepath.EvalSymlinks(t.TempDir())
	git(t, remote, "init", "-q", "-b", "main")
	writeFile(t, filepath.Join(remote, "a.txt"), "one\n")
	git(t, remote, "add", ".")
	git(t, remote, "commit", "-q", "-m", "init")

	parent, _ := filepath.EvalSymlinks(t.TempDir())
	clone := filepath.Join(parent, "clone")
	if out, err := exec.Command("git", "clone", "-q", remote, clone).CombinedOutput(); err != nil {
		t.Fatalf("clone: %v %s", err, out)
	}
	writeFile(t, filepath.Join(clone, "a.txt"), "local edit\n") // must survive the fetch

	writeFile(t, filepath.Join(remote, "b.txt"), "new upstream\n")
	git(t, remote, "add", ".")
	git(t, remote, "commit", "-q", "-m", "upstream work")

	ws, state := newServices(t, &recorder{})
	if _, err := ws.Create([]string{clone}); err != nil {
		t.Fatal(err)
	}
	g := NewGitService(state)
	repoID := g.Status()[0].RepoID
	if err := g.Fetch(repoID); err != nil {
		t.Fatal(err)
	}
	st := g.Status()[0]
	if st.Behind != 1 {
		t.Fatalf("after fetch want 1 commit behind, got %+v", st)
	}
	if b, _ := os.ReadFile(filepath.Join(clone, "a.txt")); string(b) != "local edit\n" {
		t.Fatalf("fetch changed a working file: %q", b)
	}
	if _, err := os.Stat(filepath.Join(clone, "b.txt")); err == nil {
		t.Fatal("fetch should not bring new files into the working copy")
	}

	// The default base is now origin's main branch.
	bl, _ := g.Branches(repoID)
	if bl.Default != "refs/remotes/origin/main" {
		t.Fatalf("default base %q", bl.Default)
	}

	// A remote that doesn't exist gives git's message, not a hang.
	git(t, clone, "remote", "set-url", "origin", filepath.Join(parent, "missing"))
	if err := g.Fetch(repoID); err == nil || strings.HasPrefix(err.Error(), "git fetch") {
		t.Fatalf("want git's error message, got %v", err)
	}
}

// Worktrees of one repository share origin/*: fetching several at once used to
// fail with "cannot lock ref".
func TestConcurrentFetchOnWorktrees(t *testing.T) {
	remote, _ := filepath.EvalSymlinks(t.TempDir())
	git(t, remote, "init", "-q", "--bare", "-b", "main")
	upstream := filepath.Join(t.TempDir(), "upstream")
	git(t, remote, "clone", "-q", remote, upstream)
	branches := []string{"main"}
	for i := 1; i < 12; i++ {
		branches = append(branches, "feature-"+strconv.Itoa(i))
	}
	push := func(round int) {
		git(t, upstream, "commit", "-q", "--allow-empty", "-m", "round "+strconv.Itoa(round))
		args := []string{"push", "-q", "origin"}
		for _, b := range branches {
			args = append(args, "HEAD:refs/heads/"+b)
		}
		git(t, upstream, args...)
	}
	push(0)

	parent, _ := filepath.EvalSymlinks(t.TempDir())
	clone := filepath.Join(parent, "clone")
	git(t, parent, "clone", "-q", remote, clone)
	folders := []string{clone}
	for _, name := range []string{"one", "two", "three", "four", "five"} {
		wt := filepath.Join(parent, name)
		git(t, clone, "worktree", "add", "-q", wt, "-b", name, "origin/main")
		folders = append(folders, wt)
	}

	ws, state := newServices(t, &recorder{})
	if _, err := ws.Create(folders); err != nil {
		t.Fatal(err)
	}
	g := NewGitService(state)
	repos := state.Repos()
	if len(repos) != len(folders) {
		t.Fatalf("want %d repositories, got %d", len(folders), len(repos))
	}
	for round := 1; round <= 5; round++ {
		push(round)
		var wg sync.WaitGroup
		for _, repo := range repos {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if err := g.Fetch(repo.ID); err != nil {
					t.Errorf("round %d, %s: %v", round, repo.Name, err)
				}
			}()
		}
		wg.Wait()
		for _, st := range g.Status() {
			if st.Name != "clone" && st.Behind != round {
				t.Fatalf("round %d: %s is %d behind", round, st.Name, st.Behind)
			}
		}
	}
}
