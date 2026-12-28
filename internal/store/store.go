// Package store saves your workspaces to disk automatically.
//
// Everything lives in one JSON file, workspaces.json, inside the operating
// system's per-user settings folder:
//
//	macOS:   ~/Library/Application Support/Diffscope/workspaces.json
//	Linux:   ~/.config/Diffscope/workspaces.json
//	Windows: %AppData%\Diffscope\workspaces.json
//
// Saving rules:
//   - Changes are kept in memory and written about one second after the last
//     change ("debounced"), so scrolling or clicking around doesn't hammer the disk.
//   - Writes are atomic: we write a temporary file and then rename it over the
//     old one. A crash mid-write can never leave a half-written file behind.
//   - If the file is unreadable or corrupt it is moved aside to
//     workspaces.json.bak and the app starts with an empty list: it always starts.
package store

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// CurrentVersion is bumped whenever the file format changes, so a future
// version of the app can upgrade old files.
const CurrentVersion = 1

// File is the whole contents of workspaces.json.
type File struct {
	Version         int         `json:"version"`
	LastWorkspaceID string      `json:"lastWorkspaceId"`
	Theme           string      `json:"theme,omitempty"`          // colour theme, for all workspaces; "" = default
	NoUpdateChecks  bool        `json:"noUpdateChecks,omitempty"` // don't look for new versions automatically
	Workspaces      []Workspace `json:"workspaces"`
}

// Workspace is one saved workspace.
type Workspace struct {
	ID         string    `json:"id"`
	Name       string    `json:"name"`
	CustomName bool      `json:"customName"` // false: name follows the first folder
	Folders    []string  `json:"folders"`    // absolute paths, in display order
	LastOpened time.Time `json:"lastOpened"`
	UI         UIState   `json:"ui"`
}

// UIState is what the window looked like, so it can be restored next time.
type UIState struct {
	SidebarTab     string     `json:"sidebarTab"`
	SidebarWidth   int        `json:"sidebarWidth"`
	TerminalHeight int        `json:"terminalHeight,omitempty"`
	OpenFiles      []OpenFile `json:"openFiles"`
	ActiveFile     *FileRef   `json:"activeFile"`
	// Changes panel: "uncommitted" (default) or "branch", the branch each
	// repository is compared with (repository folder -> full ref name), and
	// whether a branch comparison leaves out uncommitted work.
	ChangesMode          string            `json:"changesMode,omitempty"`
	CompareBases         map[string]string `json:"compareBases,omitempty"`
	CompareCommittedOnly bool              `json:"compareCommittedOnly,omitempty"`
}

// FileRef points at a file: which root folder, and the path inside it.
type FileRef struct {
	RootID string `json:"rootId"`
	Path   string `json:"path"`
}

// OpenFile is an open tab and where it was scrolled to.
type OpenFile struct {
	RootID    string  `json:"rootId"`
	Path      string  `json:"path"`
	ScrollTop float64 `json:"scrollTop"`
}

// Store owns the in-memory copy of the file and writes it back to disk.
type Store struct {
	path  string
	delay time.Duration

	mu    sync.Mutex
	data  File
	timer *time.Timer
	dirty bool
}

// DefaultPath returns <user config dir>/<appName>/workspaces.json.
func DefaultPath(appName string) (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, appName, "workspaces.json"), nil
}

// Open loads the store from path. A missing file is fine (first launch).
// A corrupt file is renamed to .bak and replaced with an empty store.
func Open(path string, delay time.Duration) *Store {
	s := &Store{path: path, delay: delay, data: File{Version: CurrentVersion}}
	raw, err := os.ReadFile(path)
	switch {
	case errors.Is(err, os.ErrNotExist):
		// first launch
	case err != nil:
		os.Rename(path, path+".bak")
	default:
		var f File
		if json.Unmarshal(raw, &f) != nil {
			os.Rename(path, path+".bak")
		} else {
			s.data = f
			s.data.Version = CurrentVersion
		}
	}
	return s
}

// Read gives fn a read-only look at the data.
func (s *Store) Read(fn func(f *File)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	fn(&s.data)
}

// Update lets fn change the data and schedules a save.
func (s *Store) Update(fn func(f *File)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	fn(&s.data)
	s.dirty = true
	if s.timer != nil {
		s.timer.Stop() // restart the countdown: this is what "debounce" means
	}
	s.timer = time.AfterFunc(s.delay, func() { _ = s.Flush() })
}

// Flush writes pending changes immediately. Called on quit so the last second
// of changes isn't lost.
func (s *Store) Flush() error {
	s.mu.Lock()
	if !s.dirty {
		s.mu.Unlock()
		return nil
	}
	raw, err := json.MarshalIndent(s.data, "", "  ")
	s.dirty = false
	if s.timer != nil {
		s.timer.Stop()
	}
	s.mu.Unlock()
	if err != nil {
		return err
	}
	return writeAtomic(s.path, raw)
}

func writeAtomic(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".workspaces-*.tmp")
	if err != nil {
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Sync(); err != nil { // make sure bytes reached the disk
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	tmp.Close()
	return os.Rename(tmp.Name(), path) // the atomic step
}

// CopyIfMissing copies an older settings file to path when path doesn't
// exist yet. Used once after the app was renamed (CodeView -> Diffscope), so
// saved workspaces carry over. The old file is left in place as a backup.
func CopyIfMissing(from, path string) error {
	if _, err := os.Stat(path); err == nil || !errors.Is(err, os.ErrNotExist) {
		return nil // already have a file (or can't tell): leave it alone
	}
	raw, err := os.ReadFile(from)
	if err != nil {
		return nil // nothing to carry over
	}
	return writeAtomic(path, raw)
}
