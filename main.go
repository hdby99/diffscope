// Diffscope: a read-only code and diff viewer for your local folders.
//
// This is the program's entry point. It:
//  1. opens the saved-workspaces store,
//  2. creates the services (the Go code the frontend can call),
//  3. creates the Wails application and its window, and
//  4. runs until you quit.
package main

import (
	"embed"
	"log"
	"os"
	"path/filepath"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"diffscope/internal/store"
	"diffscope/services"
)

// AppName is used for the window title and the settings folder name.
const AppName = "Diffscope"

// The built frontend (HTML, JS, CSS in frontend/dist) is embedded into the
// Go binary at compile time, so the app ships as a single file.
//
//go:embed all:frontend/dist
var assets embed.FS

func main() {
	storePath, err := store.DefaultPath(AppName)
	if err != nil {
		log.Fatal(err)
	}
	// DIFFSCOPE_CONFIG_DIR lets you use a different settings folder, e.g. for
	// testing without touching your real saved workspaces.
	if dir := os.Getenv("DIFFSCOPE_CONFIG_DIR"); dir != "" {
		storePath = filepath.Join(dir, "workspaces.json")
	}
	// The app used to be called CodeView: bring its saved workspaces along.
	if oldPath, err := store.DefaultPath("CodeView"); err == nil && os.Getenv("DIFFSCOPE_CONFIG_DIR") == "" {
		_ = store.CopyIfMissing(oldPath, storePath)
	}
	st := store.Open(storePath, time.Second) // auto-save ~1s after changes

	state := services.NewState()
	emit := services.WailsEmitter

	watcher := services.NewWatcherService(state, emit)
	// The workspace service tells the watcher whenever the open workspace changes.
	workspaces := services.NewWorkspaceService(state, st, emit, watcher)
	files := services.NewFileService(state)
	git := services.NewGitService(state)
	search := services.NewSearchService(state, emit)

	app := application.New(application.Options{
		Name:        AppName,
		Description: "A read-only code viewer",
		// Each service listed here becomes callable from the frontend.
		// Order matters a little: services start in this order and shut
		// down in reverse, so the watcher stops before the store's final save.
		Services: []application.Service{
			application.NewService(workspaces),
			application.NewService(files),
			application.NewService(git),
			application.NewService(search),
			application.NewService(watcher),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
	})

	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:     AppName,
		Width:     1280,
		Height:    800,
		MinWidth:  640,
		MinHeight: 400,
		Mac: application.MacWindow{
			InvisibleTitleBarHeight: 38,
			TitleBar:                application.MacTitleBarHiddenInset,
			// Native look: a frosted ("vibrancy") window background that the
			// sidebar lets show through, always in dark mode.
			Backdrop:   application.MacBackdropTranslucent,
			Appearance: application.NSAppearanceNameDarkAqua,
		},
		// Translucent so the frosted backdrop shows wherever the page is transparent.
		BackgroundType:   application.BackgroundTypeTranslucent,
		BackgroundColour: application.NewRGBA(30, 30, 32, 0),
		URL:              "/",
	})

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
