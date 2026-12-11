package store

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSaveAndReload(t *testing.T) {
	path := filepath.Join(t.TempDir(), "app", "workspaces.json")
	s := Open(path, 20*time.Millisecond)
	s.Update(func(f *File) {
		f.Workspaces = append(f.Workspaces, Workspace{ID: "w1", Name: "api", Folders: []string{"/x"}})
		f.LastWorkspaceID = "w1"
	})
	if _, err := os.Stat(path); err == nil {
		t.Fatal("should not write before the debounce delay")
	}
	time.Sleep(100 * time.Millisecond)

	again := Open(path, time.Second)
	again.Read(func(f *File) {
		if f.LastWorkspaceID != "w1" || len(f.Workspaces) != 1 || f.Workspaces[0].Name != "api" {
			t.Fatalf("reloaded data wrong: %+v", f)
		}
	})
}

func TestDebounceCoalesces(t *testing.T) {
	path := filepath.Join(t.TempDir(), "workspaces.json")
	s := Open(path, 50*time.Millisecond)
	for i := 0; i < 10; i++ {
		s.Update(func(f *File) { f.LastWorkspaceID = "x" })
		time.Sleep(10 * time.Millisecond) // keep changing faster than the delay
	}
	if _, err := os.Stat(path); err == nil {
		t.Fatal("rapid changes should keep postponing the write")
	}
	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal("Flush should write immediately")
	}
}

func TestCorruptFileIsBackedUp(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "workspaces.json")
	os.WriteFile(path, []byte("{not json"), 0o644)

	s := Open(path, time.Second)
	s.Read(func(f *File) {
		if len(f.Workspaces) != 0 {
			t.Fatal("corrupt file should give an empty store")
		}
	})
	if _, err := os.Stat(path + ".bak"); err != nil {
		t.Fatal("corrupt file should be kept as .bak")
	}
}

func TestCopyIfMissing(t *testing.T) {
	dir := t.TempDir()
	old := filepath.Join(dir, "CodeView", "workspaces.json")
	cur := filepath.Join(dir, "Diffscope", "workspaces.json")
	os.MkdirAll(filepath.Dir(old), 0o755)
	os.WriteFile(old, []byte(`{"version":1,"lastWorkspaceId":"w1"}`), 0o644)

	if err := CopyIfMissing(old, cur); err != nil {
		t.Fatal(err)
	}
	Open(cur, time.Second).Read(func(f *File) {
		if f.LastWorkspaceID != "w1" {
			t.Fatal("old workspaces should be carried over")
		}
	})
	os.WriteFile(old, []byte(`{"version":1,"lastWorkspaceId":"changed"}`), 0o644)
	CopyIfMissing(old, cur)
	Open(cur, time.Second).Read(func(f *File) {
		if f.LastWorkspaceID != "w1" {
			t.Fatal("an existing file must never be overwritten")
		}
	})
	if _, err := os.Stat(old); err != nil {
		t.Fatal("the old file should be kept as a backup")
	}
}
