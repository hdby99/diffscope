//go:build !darwin

package services

import (
	"path/filepath"
	"testing"

	"github.com/fsnotify/fsnotify"
)

func TestFsnotifyChmodOnlyIsIgnored(t *testing.T) {
	watcher, rec, gitDir, dir := newWatchedRepo(t)
	watcher.handle(fsnotify.Event{Name: filepath.Join(gitDir, "index"), Op: fsnotify.Chmod})
	watcher.handle(fsnotify.Event{Name: filepath.Join(dir, "a.txt"), Op: fsnotify.Chmod})
	settle()
	if n := rec.count(EvGitChanged) + rec.count(EvFsChanged); n != 0 {
		t.Fatalf("Chmod-only events must emit nothing, got %d events", n)
	}
}

func TestFsnotifyRealGitChanges(t *testing.T) {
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

func TestFsnotifyFileEdit(t *testing.T) {
	watcher, rec, _, dir := newWatchedRepo(t)
	watcher.handle(fsnotify.Event{Name: filepath.Join(dir, "a.txt"), Op: fsnotify.Write})
	settle()
	if rec.count(EvFsChanged) != 1 || rec.count(EvGitChanged) != 1 {
		t.Fatalf("an edit should emit %s and %s once each, got %d and %d",
			EvFsChanged, EvGitChanged, rec.count(EvFsChanged), rec.count(EvGitChanged))
	}
}
