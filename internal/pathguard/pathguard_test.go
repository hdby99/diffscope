package pathguard

import (
	"os"
	"path/filepath"
	"testing"
)

func TestResolve(t *testing.T) {
	root, _ := filepath.EvalSymlinks(t.TempDir())
	outside, _ := filepath.EvalSymlinks(t.TempDir())
	os.MkdirAll(filepath.Join(root, "src"), 0o755)
	os.WriteFile(filepath.Join(root, "src", "a.go"), []byte("x"), 0o644)
	os.Symlink(outside, filepath.Join(root, "escape"))
	os.Symlink(filepath.Join(root, "src"), filepath.Join(root, "inside-link"))

	cases := []struct {
		rel     string
		wantErr bool
	}{
		{"", false},
		{"src/a.go", false},
		{"src/../src/a.go", false},
		{"not-there-yet.txt", false},
		{"inside-link/a.go", false},
		{"../secret", true},
		{"src/../../secret", true},
		{"/etc/passwd", true},
		{"escape", true},
		{"escape/file", true},
	}
	for _, c := range cases {
		_, err := Resolve(root, c.rel)
		if (err != nil) != c.wantErr {
			t.Errorf("Resolve(%q): err=%v, wantErr=%v", c.rel, err, c.wantErr)
		}
	}
}

func TestToSlashRel(t *testing.T) {
	root := filepath.FromSlash("/a/b")
	if got := ToSlashRel(root, filepath.FromSlash("/a/b/c/d.go")); got != "c/d.go" {
		t.Fatalf("got %q", got)
	}
	if got := ToSlashRel(root, root); got != "" {
		t.Fatalf("got %q", got)
	}
}
