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
	"encoding/base64"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/updater"
	"github.com/wailsapp/wails/v3/pkg/updater/providers/endpoint"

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

// build/config.yml is where the version is set (build/set-version.sh).
//
//go:embed build/config.yml
var buildConfig string

var version = func() string {
	m := regexp.MustCompile(`(?m)^  version: "([^"]+)"`).FindStringSubmatch(buildConfig)
	if m == nil {
		return "0.0.0"
	}
	return m[1]
}()

// updateURL is the signed description of the latest release. It is a variable
// so a test build can point somewhere else with -ldflags "-X main.updateURL=...".
var updateURL = "https://github.com/hdby99/diffscope/releases/latest/download/latest.json"

// updatePublicKey verifies that an update was signed with our release key
// (see build/signrelease). The private half is never in this repository.
var updatePublicKey = "BincFu/tGUzxoXORkYRGeN4HVxsqSRdPgnyx1gzmeyA="

// newUpdateConfig describes where updates come from. The long timeout is for
// the download itself on a slow connection.
func newUpdateConfig() (updater.Config, error) {
	key, err := base64.StdEncoding.DecodeString(updatePublicKey)
	if err != nil {
		return updater.Config{}, err
	}
	p, err := endpoint.New(endpoint.Config{URL: updateURL, HTTPClient: &http.Client{Timeout: 10 * time.Minute}})
	if err != nil {
		return updater.Config{}, err
	}
	return updater.Config{CurrentVersion: version, PublicKey: key, Providers: []updater.Provider{p}}, nil
}

func main() {
	// When an update is being installed, the new app is first run as a small
	// helper that swaps the files. It must do that and nothing else.
	updater.HandleHelperMode()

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
	updates := services.NewUpdateService(st, version)
	terminals := services.NewTerminalService(state)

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
			application.NewService(updates),
			application.NewService(terminals),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
	})

	// If this fails the app still works; it just can't check for updates.
	if cfg, err := newUpdateConfig(); err != nil {
		log.Printf("updates are unavailable: %v", err)
	} else if err := app.Updater.Init(cfg); err != nil {
		log.Printf("updates are unavailable: %v", err)
	} else {
		services.AttachUpdater(updates, app.Updater)
	}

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
