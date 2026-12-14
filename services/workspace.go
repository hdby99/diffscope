package services

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"diffscope/internal/store"
)

// WorkspaceService opens, switches, renames and deletes workspaces, and saves
// them automatically through the store package.
type WorkspaceService struct {
	state *State
	store *store.Store
	emit  Emitter
	ctx   context.Context

	mu      sync.Mutex      // serialises workspace changes
	watcher *WatcherService // follows the open workspace (may be nil in tests)

	// pickFolder shows the native "choose folder" dialog. It's a field so
	// tests can replace it.
	pickFolder func(title string) (string, error)
}

// WorkspaceSummary is one row in the "Recent workspaces" list.
type WorkspaceSummary struct {
	ID         string       `json:"id"`
	Name       string       `json:"name"`
	Folders    []FolderInfo `json:"folders"`
	LastOpened time.Time    `json:"lastOpened"`
	Current    bool         `json:"current"`
}

type FolderInfo struct {
	Path    string `json:"path"`
	Missing bool   `json:"missing"`
}

func NewWorkspaceService(state *State, st *store.Store, emit Emitter, watcher *WatcherService) *WorkspaceService {
	return &WorkspaceService{state: state, store: st, emit: emit, ctx: context.Background(), pickFolder: nativePicker, watcher: watcher}
}

// ServiceStartup is called by Wails when the app starts. We reopen the
// workspace you had open last time.
func (w *WorkspaceService) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	w.ctx = ctx
	var last string
	w.store.Read(func(f *store.File) { last = f.LastWorkspaceID })
	if last != "" {
		_, _ = w.Open(last) // a failure just means we show the welcome screen
	}
	return nil
}

// ServiceShutdown is called by Wails on quit: write any unsaved changes now.
func (w *WorkspaceService) ServiceShutdown() error { return w.store.Flush() }

// ---- Methods the frontend calls ----

// Current returns the open workspace, or null if none is open.
func (w *WorkspaceService) Current() *Workspace { return w.state.Workspace() }

// List returns all saved workspaces, most recently opened first.
func (w *WorkspaceService) List() []WorkspaceSummary {
	cur := w.state.Workspace()
	var out []WorkspaceSummary
	w.store.Read(func(f *store.File) {
		for _, rec := range f.Workspaces {
			s := WorkspaceSummary{ID: rec.ID, Name: displayName(rec), LastOpened: rec.LastOpened, Current: cur != nil && cur.ID == rec.ID}
			for _, p := range rec.Folders {
				s.Folders = append(s.Folders, FolderInfo{Path: p, Missing: !isDir(p)})
			}
			out = append(out, s)
		}
	})
	sort.Slice(out, func(i, j int) bool { return out[i].LastOpened.After(out[j].LastOpened) })
	return out
}

// Open switches to a saved workspace.
func (w *WorkspaceService) Open(id string) (*Workspace, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.activate(id)
}

// CreateFromPicker asks for a folder and creates a new workspace containing it.
// Returns null if you cancel the dialog.
func (w *WorkspaceService) CreateFromPicker() (*Workspace, error) {
	path, err := w.pickFolder("Open folder")
	if err != nil || path == "" {
		return nil, err
	}
	return w.Create([]string{path})
}

// Create makes a new workspace from folders and opens it.
func (w *WorkspaceService) Create(folders []string) (*Workspace, error) {
	clean, err := normaliseFolders(folders)
	if err != nil {
		return nil, err
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	rec := store.Workspace{ID: newID(), Folders: clean}
	w.store.Update(func(f *store.File) { f.Workspaces = append(f.Workspaces, rec) })
	return w.activate(rec.ID)
}

// Close closes the open workspace and returns to the welcome screen.
func (w *WorkspaceService) Close() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.store.Update(func(f *store.File) { f.LastWorkspaceID = "" })
	w.publish(nil)
}

// Rename sets a workspace's name. An empty name goes back to the automatic
// name (the first folder's name).
func (w *WorkspaceService) Rename(id, name string) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	found := false
	w.store.Update(func(f *store.File) {
		for i := range f.Workspaces {
			if f.Workspaces[i].ID == id {
				f.Workspaces[i].Name = name
				f.Workspaces[i].CustomName = name != ""
				found = true
			}
		}
	})
	if !found {
		return errors.New("workspace not found")
	}
	if cur := w.state.Workspace(); cur != nil && cur.ID == id {
		_, err := w.activate(id)
		return err
	}
	return nil
}

// Delete removes a saved workspace from the list. Folders on disk are never
// touched.
func (w *WorkspaceService) Delete(id string) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.store.Update(func(f *store.File) {
		kept := f.Workspaces[:0]
		for _, rec := range f.Workspaces {
			if rec.ID != id {
				kept = append(kept, rec)
			}
		}
		f.Workspaces = kept
		if f.LastWorkspaceID == id {
			f.LastWorkspaceID = ""
		}
	})
	if cur := w.state.Workspace(); cur != nil && cur.ID == id {
		w.publish(nil)
	}
	return nil
}

// AddFolderFromPicker asks for a folder and adds it to the open workspace.
func (w *WorkspaceService) AddFolderFromPicker() (*Workspace, error) {
	path, err := w.pickFolder("Add folder to workspace")
	if err != nil || path == "" {
		return w.state.Workspace(), err
	}
	return w.AddFolder(path)
}

// AddFolder adds a folder to the open workspace.
func (w *WorkspaceService) AddFolder(path string) (*Workspace, error) {
	clean, err := normaliseFolders([]string{path})
	if err != nil {
		return nil, err
	}
	return w.editFolders(func(folders []string) []string {
		for _, f := range folders {
			if f == clean[0] {
				return folders // already there
			}
		}
		return append(folders, clean[0])
	})
}

// RemoveFolder removes a root from the open workspace (not from disk).
func (w *WorkspaceService) RemoveFolder(rootID string) (*Workspace, error) {
	return w.editFolders(func(folders []string) []string {
		kept := folders[:0]
		for _, f := range folders {
			if hashID("r_", f) != rootID {
				kept = append(kept, f)
			}
		}
		return kept
	})
}

// Theme returns the saved colour theme, or "" for the default.
func (w *WorkspaceService) Theme() string {
	var theme string
	w.store.Read(func(f *store.File) { theme = f.Theme })
	return theme
}

// SetTheme saves the colour theme. It applies to every workspace.
func (w *WorkspaceService) SetTheme(theme string) {
	w.store.Update(func(f *store.File) { f.Theme = theme })
}

// SaveUIState records open tabs, scroll positions, sidebar tab and width.
// Called often by the frontend; the store batches the writes.
func (w *WorkspaceService) SaveUIState(ui store.UIState) {
	cur := w.state.Workspace()
	if cur == nil {
		return
	}
	w.store.Update(func(f *store.File) {
		for i := range f.Workspaces {
			if f.Workspaces[i].ID == cur.ID {
				f.Workspaces[i].UI = ui
			}
		}
	})
	w.state.mu.Lock()
	if w.state.ws != nil && w.state.ws.ID == cur.ID {
		w.state.ws.UI = ui
	}
	w.state.mu.Unlock()
}

// ---- internals ----

func (w *WorkspaceService) editFolders(change func([]string) []string) (*Workspace, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	cur := w.state.Workspace()
	if cur == nil {
		return nil, errors.New("no workspace is open")
	}
	w.store.Update(func(f *store.File) {
		for i := range f.Workspaces {
			if f.Workspaces[i].ID == cur.ID {
				f.Workspaces[i].Folders = change(append([]string(nil), f.Workspaces[i].Folders...))
			}
		}
	})
	return w.activate(cur.ID)
}

// activate builds the Workspace for a saved record, makes it current and
// tells everyone. Caller holds w.mu.
func (w *WorkspaceService) activate(id string) (*Workspace, error) {
	var rec *store.Workspace
	w.store.Update(func(f *store.File) {
		for i := range f.Workspaces {
			if f.Workspaces[i].ID == id {
				f.Workspaces[i].LastOpened = time.Now()
				f.LastWorkspaceID = id
				r := f.Workspaces[i]
				rec = &r
			}
		}
	})
	if rec == nil {
		return nil, errors.New("workspace not found")
	}
	ws := &Workspace{ID: rec.ID, Name: displayName(*rec), UI: rec.UI, Roots: []Root{}} // never nil: JSON would send null
	for _, p := range rec.Folders {
		ws.Roots = append(ws.Roots, Root{ID: hashID("r_", p), Path: p, Missing: !isDir(p)})
	}
	labelRoots(ws.Roots)
	w.state.set(w.ctx, ws) // also discovers git repositories
	cur := w.state.Workspace()
	w.publish(cur)
	return cur, nil
}

func (w *WorkspaceService) publish(ws *Workspace) {
	if ws == nil {
		w.state.set(w.ctx, nil)
	}
	if w.watcher != nil {
		w.watcher.restart(ws)
	}
	w.emit(EvWorkspaceChanged, WorkspaceChangedEvent{Workspace: ws})
}

func displayName(rec store.Workspace) string {
	if rec.CustomName && rec.Name != "" {
		return rec.Name
	}
	if len(rec.Folders) > 0 {
		return filepath.Base(rec.Folders[0])
	}
	return "Untitled workspace"
}

func normaliseFolders(folders []string) ([]string, error) {
	var out []string
	seen := map[string]bool{}
	for _, f := range folders {
		abs, err := filepath.Abs(f)
		if err != nil {
			return nil, err
		}
		if real, err := filepath.EvalSymlinks(abs); err == nil {
			abs = real
		}
		if !isDir(abs) {
			return nil, errors.New(abs + " is not a folder")
		}
		if !seen[abs] {
			seen[abs] = true
			out = append(out, abs)
		}
	}
	if len(out) == 0 {
		return nil, errors.New("no folder given")
	}
	return out, nil
}

func isDir(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

func newID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return "w_" + hex.EncodeToString(b)
}

func nativePicker(title string) (string, error) {
	app := application.Get()
	if app == nil {
		return "", errors.New("app not running")
	}
	return app.Dialog.OpenFile().
		SetTitle(title).
		CanChooseDirectories(true).
		CanChooseFiles(false).
		PromptForSingleSelection()
}
