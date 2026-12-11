// Package pathguard makes sure every file the app touches stays inside one of
// the workspace's root folders.
//
// The frontend only ever sends us a root ID plus a *relative* path such as
// "src/main.go". Before we read anything from disk we join that relative path
// onto the root and check that the result has not escaped the root, either
// with "../" tricks or through a symbolic link that points somewhere else.
package pathguard

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
)

// ErrOutsideRoot is returned when a path would leave its root folder.
var ErrOutsideRoot = errors.New("path is outside the workspace folder")

// Resolve turns a root folder and a slash-separated relative path into an
// absolute path on disk, or returns ErrOutsideRoot.
//
// root must already be an absolute, symlink-resolved path (the workspace
// service guarantees this when it opens a folder).
func Resolve(root, rel string) (string, error) {
	if filepath.IsAbs(rel) || strings.HasPrefix(rel, "/") {
		return "", ErrOutsideRoot
	}
	joined := filepath.Join(root, filepath.FromSlash(rel)) // Join also cleans "a/../b"
	if !Within(root, joined) {
		return "", ErrOutsideRoot
	}

	// Follow any symlinks and check again: a link inside the root could point
	// at /etc or your home folder. If the path doesn't exist (yet), check the
	// closest parent folder that does, since that is where a link could hide.
	probe := joined
	for {
		real, err := filepath.EvalSymlinks(probe)
		if err == nil {
			if !Within(root, real) {
				return "", ErrOutsideRoot
			}
			break
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(probe)
		if parent == probe || !Within(root, parent) {
			break
		}
		probe = parent
	}
	return joined, nil
}

// Within reports whether path is root itself or somewhere beneath it.
func Within(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}

// ToSlashRel returns path relative to root using forward slashes, the format
// the frontend uses everywhere ("" means the root itself).
func ToSlashRel(root, path string) string {
	rel, err := filepath.Rel(root, path)
	if err != nil || rel == "." {
		return ""
	}
	return filepath.ToSlash(rel)
}
