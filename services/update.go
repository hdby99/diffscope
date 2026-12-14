package services

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/updater"

	"diffscope/internal/store"
)

// UpdateService looks for new versions of the app and installs them.
//
// The app asks GitHub for latest.json, a small file published with each
// release. A download is only installed if its signature matches the public
// key built into the app, so nobody without the release key can ship an
// update. Updating replaces the app itself and never touches your files.
type UpdateService struct {
	store   *store.Store
	version string
	up      *updater.Updater // nil if updates are unavailable
}

func NewUpdateService(st *store.Store, version string) *UpdateService {
	return &UpdateService{store: st, version: version}
}

// AttachUpdater gives the service the app's updater. It is a function, not a
// method, so the UI can't call it.
func AttachUpdater(s *UpdateService, up *updater.Updater) { s.up = up }

// UpdateStatus is what the UI shows about versions.
type UpdateStatus struct {
	Current   string `json:"current"`
	Available string `json:"available"` // newer version, or "" if none
	Notes     string `json:"notes"`     // what's new in it (Markdown)
	Automatic bool   `json:"automatic"` // check on launch and once a day
}

// Status returns the running version and the setting, without going online.
func (s *UpdateService) Status() UpdateStatus {
	st := UpdateStatus{Current: s.version}
	s.store.Read(func(f *store.File) { st.Automatic = !f.NoUpdateChecks })
	return st
}

// SetAutomatic turns automatic checks on or off.
func (s *UpdateService) SetAutomatic(on bool) {
	s.store.Update(func(f *store.File) { f.NoUpdateChecks = !on })
}

// Check asks whether a newer version has been released.
func (s *UpdateService) Check() (UpdateStatus, error) {
	st := s.Status()
	if s.up == nil {
		return st, errors.New("updates are not available in this build")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	rel, err := s.up.Check(ctx)
	if err != nil {
		return st, errors.New("couldn't check for updates: " + err.Error())
	}
	if rel != nil {
		st.Available, st.Notes = rel.Version, rel.Notes
	}
	return st, nil
}

// Install downloads the version found by Check, verifies it, replaces the app
// and restarts it. On success the app quits shortly after this returns.
func (s *UpdateService) Install() error {
	if s.up == nil {
		return errors.New("updates are not available in this build")
	}
	ctx := context.Background()
	err := s.up.DownloadAndInstall(ctx)
	if err == nil {
		err = s.up.Restart(ctx)
	}
	return installError(err)
}

func installError(err error) error {
	if err == nil {
		return nil
	}
	msg := err.Error()
	if strings.Contains(msg, "read-only file system") || strings.Contains(msg, "permission denied") || strings.Contains(msg, "not permitted") {
		return errors.New("Diffscope can't replace itself where it is now. Move it to the Applications folder, open it from there and try again.")
	}
	return errors.New("the update was not installed: " + strings.TrimPrefix(msg, "updater: "))
}
