// Package services contains the Go "services" that the frontend talks to.
//
// In Wails, a service is just a Go struct. Every exported (capitalised) method
// on it becomes a function the frontend can call, and Wails generates matching
// TypeScript types for its arguments and return values. Services can also push
// "events" to the frontend at any time (used for streaming search results and
// for "a file changed" notifications).
//
// This file holds the shared State: which workspace is open, its root folders
// and the git repositories they belong to. Every service reads from it.
package services

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"diffscope/internal/gitexec"
	"diffscope/internal/ignore"
	"diffscope/internal/pathguard"
	"diffscope/internal/store"
)

// Root is one top-level folder in the workspace.
type Root struct {
	ID      string `json:"id"`
	Path    string `json:"path"`    // absolute path on disk
	Label   string `json:"label"`   // name shown in the tree, e.g. "api" or "work/api"
	Missing bool   `json:"missing"` // the folder no longer exists on disk
	RepoID  string `json:"repoId"`  // "" when the folder isn't inside a git repo
}

// Workspace is the open workspace as the frontend sees it.
type Workspace struct {
	ID    string        `json:"id"`
	Name  string        `json:"name"`
	Roots []Root        `json:"roots"`
	UI    store.UIState `json:"ui"`
}

// Repo is one git repository that contains at least one root.
type Repo struct {
	ID     string
	Name   string
	Top    string // the repository's top folder
	GitDir string // its .git folder
	// CommonDir is the git folder that holds the refs and objects. It is
	// GitDir, except in a linked worktree, where it is the main repository's
	// .git folder, shared with every other worktree of that repository.
	CommonDir string
	Scope     []string // sub-folders to limit status to; empty = whole repo
	// RootIDs are the workspace roots this repo's files appear under: the
	// root(s) inside the repo, or the root folder that contains the repo.
	RootIDs []string

	wholeRepo bool
}

// State is shared by all services. The mutex protects it because Wails may
// call service methods from several goroutines (Go's lightweight threads) at
// the same time.
type State struct {
	mu       sync.RWMutex
	ws       *Workspace
	repos    map[string]*Repo
	matchers map[string]*ignore.Matcher // root ID -> ignore rules
}

func NewState() *State {
	return &State{repos: map[string]*Repo{}, matchers: map[string]*ignore.Matcher{}}
}

// Workspace returns a copy of the open workspace, or nil.
func (s *State) Workspace() *Workspace {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.ws == nil {
		return nil
	}
	c := *s.ws
	c.Roots = append([]Root(nil), s.ws.Roots...)
	return &c
}

// Roots returns the open workspace's roots that exist on disk.
func (s *State) Roots() []Root {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.ws == nil {
		return nil
	}
	var out []Root
	for _, r := range s.ws.Roots {
		if !r.Missing {
			out = append(out, r)
		}
	}
	return out
}

// Root looks up a root by ID.
func (s *State) Root(id string) (Root, bool) {
	for _, r := range s.Roots() {
		if r.ID == id {
			return r, true
		}
	}
	return Root{}, false
}

// Repos returns all repositories, sorted by name.
func (s *State) Repos() []*Repo {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]*Repo, 0, len(s.repos))
	for _, r := range s.repos {
		out = append(out, r)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func (s *State) Repo(id string) (*Repo, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	r, ok := s.repos[id]
	return r, ok
}

// Matcher returns the ignore rules for a root.
func (s *State) Matcher(rootID string) *ignore.Matcher {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.matchers[rootID]
}

// InvalidateIgnores drops cached .gitignore rules (a .gitignore changed).
func (s *State) InvalidateIgnores() {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, m := range s.matchers {
		m.Invalidate()
	}
}

// set replaces the open workspace and works out its repositories.
func (s *State) set(ctx context.Context, ws *Workspace) {
	repos := map[string]*Repo{}
	matchers := map[string]*ignore.Matcher{}
	if ws != nil {
		for i := range ws.Roots {
			r := &ws.Roots[i]
			if r.Missing {
				continue
			}
			top, gitDir, commonDir := discoverRepo(ctx, r.Path)
			if top != "" {
				id := hashID("g_", top)
				repo, ok := repos[id]
				if !ok {
					repo = &Repo{ID: id, Name: filepath.Base(top), Top: top, GitDir: gitDir, CommonDir: commonDir}
					repos[id] = repo
				}
				r.RepoID = id
				repo.addScope(top, r.Path)
				repo.addRoot(r.ID)
			} else {
				// The folder isn't inside a repository, but it may contain
				// some (e.g. ~/code holding several projects).
				for _, nested := range findNestedRepos(ctx, r.Path) {
					id := hashID("g_", nested.top)
					repo, ok := repos[id]
					if !ok {
						repo = &Repo{ID: id, Name: filepath.Base(nested.top), Top: nested.top, GitDir: nested.gitDir, CommonDir: nested.commonDir, wholeRepo: true}
						repos[id] = repo
					}
					repo.addRoot(r.ID)
				}
			}
			matchers[r.ID] = ignore.New(r.Path, top, gitDir)
		}
	}
	s.mu.Lock()
	s.ws, s.repos, s.matchers = ws, repos, matchers
	s.mu.Unlock()
}

func (r *Repo) addRoot(rootID string) {
	for _, id := range r.RootIDs {
		if id == rootID {
			return
		}
	}
	r.RootIDs = append(r.RootIDs, rootID)
}

// Limits for finding repositories inside a folder that isn't one itself.
const (
	nestedMaxDepth = 4
	nestedMaxRepos = 64
	nestedMaxDirs  = 20_000
)

// nestedSkip are folder names never searched for repositories (big, generated or tool folders).
var nestedSkip = map[string]bool{
	"node_modules": true, "vendor": true, "dist": true, "build": true, "target": true,
	"Library": true, "Pods": true, "DerivedData": true, "venv": true, ".venv": true, "__pycache__": true,
}

type nestedRepo struct{ top, gitDir, commonDir string }

// findNestedRepos looks for git repositories inside dir, a few levels deep.
// A folder containing ".git" (a folder, or a file for worktrees/submodules)
// is a repository; we don't look further inside it.
func findNestedRepos(ctx context.Context, dir string) []nestedRepo {
	var out []nestedRepo
	seen := 0
	var walk func(path string, depth int)
	walk = func(path string, depth int) {
		if depth > nestedMaxDepth || len(out) >= nestedMaxRepos || seen >= nestedMaxDirs || ctx.Err() != nil {
			return
		}
		seen++
		entries, err := os.ReadDir(path)
		if err != nil {
			return
		}
		for _, e := range entries {
			if e.Name() == ".git" {
				if top, gitDir, commonDir := discoverRepo(ctx, path); top != "" && pathguard.Within(dir, top) {
					out = append(out, nestedRepo{top, gitDir, commonDir})
				}
				return
			}
		}
		for _, e := range entries {
			name := e.Name()
			if !e.IsDir() || strings.HasPrefix(name, ".") || nestedSkip[name] {
				continue
			}
			walk(filepath.Join(path, name), depth+1)
		}
	}
	walk(dir, 0)
	sort.Slice(out, func(i, j int) bool { return out[i].top < out[j].top })
	return out
}

// addScope records which part of the repo a root covers. If any root is the
// whole repository, status covers everything.
func (r *Repo) addScope(top, root string) {
	rel, _ := filepath.Rel(top, root)
	if rel == "." {
		r.wholeRepo = true
		r.Scope = nil
		return
	}
	if !r.wholeRepo {
		r.Scope = append(r.Scope, filepath.ToSlash(rel))
	}
}

// discoverRepo asks git whether path is inside a repository.
func discoverRepo(ctx context.Context, path string) (top, gitDir, commonDir string) {
	out, err := gitexec.Run(ctx, path, "rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir")
	if err != nil {
		return "", "", ""
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	if len(lines) < 3 {
		return "", "", ""
	}
	top, gitDir = filepath.Clean(lines[0]), filepath.Clean(lines[1])
	// git may print the common folder relative to the folder it ran in.
	commonDir = filepath.FromSlash(lines[2])
	if !filepath.IsAbs(commonDir) {
		commonDir = filepath.Join(path, commonDir)
	}
	commonDir = filepath.Clean(commonDir)
	for _, p := range []*string{&top, &commonDir} {
		if real, err := filepath.EvalSymlinks(*p); err == nil {
			*p = real
		}
	}
	return top, gitDir, commonDir
}

// hashID makes a short stable ID from a path, so the same folder always gets
// the same ID (saved tabs keep working across restarts).
func hashID(prefix, s string) string {
	sum := sha1.Sum([]byte(s))
	return prefix + hex.EncodeToString(sum[:])[:10]
}

// labelRoots gives each root a display label: its folder name, plus parent
// folder names when two roots would otherwise look the same.
func labelRoots(roots []Root) {
	depth := make([]int, len(roots))
	for i := range depth {
		depth[i] = 1
	}
	for round := 0; round < 8; round++ {
		labels := map[string][]int{}
		for i, r := range roots {
			roots[i].Label = lastParts(r.Path, depth[i])
			labels[roots[i].Label] = append(labels[roots[i].Label], i)
		}
		clash := false
		for _, idx := range labels {
			if len(idx) > 1 {
				clash = true
				for _, i := range idx {
					depth[i]++
				}
			}
		}
		if !clash {
			return
		}
	}
}

func lastParts(path string, n int) string {
	parts := strings.Split(filepath.ToSlash(filepath.Clean(path)), "/")
	if n > len(parts) {
		n = len(parts)
	}
	label := strings.Join(parts[len(parts)-n:], "/")
	if label == "" {
		return path
	}
	return label
}
