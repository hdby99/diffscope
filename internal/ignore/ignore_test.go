package ignore

import (
	"os"
	"path/filepath"
	"testing"
)

func write(t *testing.T, path, body string) {
	t.Helper()
	os.MkdirAll(filepath.Dir(path), 0o755)
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestIgnored(t *testing.T) {
	top := t.TempDir()
	write(t, filepath.Join(top, ".gitignore"), "node_modules/\n*.log\n# comment\n!keep.log\n")
	write(t, filepath.Join(top, "pkg", ".gitignore"), "generated/\n")
	write(t, filepath.Join(top, ".git", "info", "exclude"), "secret.txt\n")

	m := New(top, top, filepath.Join(top, ".git"))
	cases := []struct {
		rel   string
		isDir bool
		want  bool
	}{
		{"node_modules", true, true},
		{"src/node_modules", true, true},
		{"app.log", false, true},
		{"keep.log", false, false},
		{"pkg/generated", true, true},
		{"generated", true, false}, // pkg/.gitignore only applies under pkg/
		{"secret.txt", false, true},
		{".git", true, true},
		{".DS_Store", false, true},
		{"src/main.go", false, false},
	}
	for _, c := range cases {
		if got := m.Ignored(c.rel, c.isDir); got != c.want {
			t.Errorf("Ignored(%q) = %v, want %v", c.rel, got, c.want)
		}
	}
}

func TestRootInsideRepo(t *testing.T) {
	top := t.TempDir()
	write(t, filepath.Join(top, ".gitignore"), "dist/\n")
	root := filepath.Join(top, "services", "api")
	os.MkdirAll(root, 0o755)

	m := New(root, top, "")
	if !m.Ignored("dist", true) {
		t.Fatal("rule from the repository's top .gitignore should apply to a sub-folder root")
	}
}

func TestNoRepo(t *testing.T) {
	root := t.TempDir()
	write(t, filepath.Join(root, ".gitignore"), "tmp/\n")
	m := New(root, "", "")
	if !m.Ignored("tmp", true) || m.Ignored("src", true) {
		t.Fatal(".gitignore should still be honoured outside a git repo")
	}
}
