package services

import "github.com/wailsapp/wails/v3/pkg/application"

// Event names. The backend "emits" these and the frontend listens for them.
const (
	EvWorkspaceChanged = "workspace:changed"
	EvFsChanged        = "fs:changed"
	EvGitChanged       = "git:changed"
	EvSearchResults    = "search:results"
	EvSearchDone       = "search:done"
	EvSearchError      = "search:error"
)

// WorkspaceChangedEvent: a workspace was opened, closed, or its folders changed.
type WorkspaceChangedEvent struct {
	Workspace *Workspace `json:"workspace"` // nil when no workspace is open
}

// FsChangedEvent: files or folders changed on disk.
type FsChangedEvent struct {
	Changes []RootChange `json:"changes"`
}

// RootChange lists what changed inside one root folder.
type RootChange struct {
	RootID string   `json:"rootId"`
	Dirs   []string `json:"dirs"`  // folders whose contents changed
	Files  []string `json:"files"` // files that were modified, created or deleted
}

// GitChangedEvent: the git status of these repositories may have changed.
type GitChangedEvent struct {
	RepoIDs []string `json:"repoIds"`
}

// Registering events tells the Wails binding generator their data types, so
// the frontend gets typed event payloads.
func init() {
	application.RegisterEvent[WorkspaceChangedEvent](EvWorkspaceChanged)
	application.RegisterEvent[FsChangedEvent](EvFsChanged)
	application.RegisterEvent[GitChangedEvent](EvGitChanged)
	application.RegisterEvent[SearchBatch](EvSearchResults)
	application.RegisterEvent[SearchDone](EvSearchDone)
	application.RegisterEvent[SearchError](EvSearchError)
}

// Emitter sends an event to the frontend. It's a plain function so tests can
// swap in a fake one that just records events.
type Emitter func(name string, data any)

// WailsEmitter sends events through the running Wails app.
func WailsEmitter(name string, data any) {
	if app := application.Get(); app != nil {
		app.Event.Emit(name, data)
	}
}
