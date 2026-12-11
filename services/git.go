package services

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"diffscope/internal/gitexec"
	"diffscope/internal/pathguard"
	"diffscope/internal/textutil"
)

// MaxChangesPerGroup caps how many files we list under Staged / Changes.
const MaxChangesPerGroup = 5000

// GitService reports uncommitted and staged changes and builds diffs.
type GitService struct {
	state *State
}

func NewGitService(state *State) *GitService { return &GitService{state: state} }

// FileChange is one changed file.
type FileChange struct {
	Path    string `json:"path"`              // relative to the repository top
	OldPath string `json:"oldPath,omitempty"` // previous name, for renames
	Status  string `json:"status"`            // M modified, A added, D deleted, R renamed, U conflict, ? untracked
	// Where this file lives in the workspace tree (empty if outside every root).
	RootID   string `json:"rootId"`
	RootPath string `json:"rootPath"`
}

// RepoStatus is the Changes panel content for one repository.
type RepoStatus struct {
	RepoID    string       `json:"repoId"`
	Name      string       `json:"name"`
	RootIDs   []string     `json:"rootIds"` // workspace roots this repo's files appear under
	Top       string       `json:"top"`
	Branch    string       `json:"branch"`
	Ahead     int          `json:"ahead"`
	Behind    int          `json:"behind"`
	Staged    []FileChange `json:"staged"`
	Unstaged  []FileChange `json:"unstaged"`
	Truncated bool         `json:"truncated"`
	Error     string       `json:"error,omitempty"`
}

// DiffPair is the two versions of a file that the side-by-side diff compares.
type DiffPair struct {
	RepoID   string `json:"repoId"`
	Path     string `json:"path"`
	OldPath  string `json:"oldPath,omitempty"`
	Mode     string `json:"mode"`     // "staged" or "unstaged"
	Original string `json:"original"` // left side
	Modified string `json:"modified"` // right side
	IsBinary bool   `json:"isBinary"`
	TooLarge bool   `json:"tooLarge"`
}

// Status returns the status of every repository in the workspace.
func (g *GitService) Status() []RepoStatus {
	var out []RepoStatus
	for _, repo := range g.state.Repos() {
		out = append(out, g.repoStatus(repo))
	}
	return out
}

// RepoStatus returns the status of one repository.
func (g *GitService) RepoStatus(repoID string) (RepoStatus, error) {
	repo, ok := g.state.Repo(repoID)
	if !ok {
		return RepoStatus{}, errors.New("unknown repository")
	}
	return g.repoStatus(repo), nil
}

func (g *GitService) repoStatus(repo *Repo) RepoStatus {
	rs := RepoStatus{RepoID: repo.ID, Name: repo.Name, Top: repo.Top, RootIDs: append([]string{}, repo.RootIDs...)}
	// --porcelain=v2 is git's stable, machine-readable format. -z separates
	// entries with NUL bytes so file names with spaces/newlines are safe.
	args := []string{"--literal-pathspecs", "status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"}
	if len(repo.Scope) > 0 {
		args = append(append(args, "--"), repo.Scope...)
	}
	out, err := gitexec.Run(context.Background(), repo.Top, args...)
	if err != nil {
		rs.Error = err.Error()
		return rs
	}
	parsed := ParseStatus(out)
	rs.Branch, rs.Ahead, rs.Behind = parsed.Branch, parsed.Ahead, parsed.Behind
	rs.Staged, rs.Unstaged = parsed.Staged, parsed.Unstaged
	if len(rs.Staged) > MaxChangesPerGroup {
		rs.Staged, rs.Truncated = rs.Staged[:MaxChangesPerGroup], true
	}
	if len(rs.Unstaged) > MaxChangesPerGroup {
		rs.Unstaged, rs.Truncated = rs.Unstaged[:MaxChangesPerGroup], true
	}
	roots := g.rootsIn(repo)
	for _, list := range [][]FileChange{rs.Staged, rs.Unstaged} {
		for i := range list {
			list[i].RootID, list[i].RootPath = locate(repo.Top, roots, list[i].Path)
		}
	}
	return rs
}

// DiffPair returns the "before" and "after" text for one changed file.
//
//	mode "staged":   last commit (HEAD)  vs  staged copy (the index)
//	mode "unstaged": staged copy         vs  the file on disk
//
// We hand both full texts to the frontend and let CodeMirror work out and
// draw the differences, which is simpler than parsing `git diff` output.
func (g *GitService) DiffPair(repoID string, change FileChange, mode string) (*DiffPair, error) {
	repo, ok := g.state.Repo(repoID)
	if !ok {
		return nil, errors.New("unknown repository")
	}
	oldPath := change.Path
	if change.OldPath != "" {
		oldPath = change.OldPath
	}
	dp := &DiffPair{RepoID: repoID, Path: change.Path, OldPath: change.OldPath, Mode: mode}

	var left, right []byte
	var err error
	switch mode {
	case "staged":
		if change.Status != "A" {
			left, err = g.blob(repo, "HEAD:"+oldPath)
		}
		if err == nil && change.Status != "D" {
			right, err = g.blob(repo, ":"+change.Path)
		}
	case "unstaged":
		if change.Status != "?" {
			left, err = g.blob(repo, ":"+change.Path)
		}
		if err == nil && change.Status != "D" {
			right, err = readWorkingFile(repo.Top, change.Path)
		}
	default:
		return nil, errors.New("mode must be staged or unstaged")
	}
	if errors.Is(err, gitexec.ErrTooLarge) {
		dp.TooLarge = true
		return dp, nil
	}
	if err != nil {
		return nil, err
	}
	if len(left) > MaxFileSize || len(right) > MaxFileSize {
		dp.TooLarge = true
		return dp, nil
	}
	if textutil.IsBinary(left) || textutil.IsBinary(right) {
		dp.IsBinary = true
		return dp, nil
	}
	dp.Original, _ = textutil.Decode(left)
	dp.Modified, _ = textutil.Decode(right)
	return dp, nil
}

// blob reads a file's content from git. "HEAD:path" is the last commit,
// ":path" is the staged copy. --filters applies the same conversions git uses
// when checking files out (e.g. line endings), so comparing with the file on
// disk is fair. A file that doesn't exist there (e.g. a repo with no commits
// yet) counts as empty.
func (g *GitService) blob(repo *Repo, spec string) ([]byte, error) {
	out, err := gitexec.Run(context.Background(), repo.Top, "cat-file", "--filters", spec)
	var gerr *gitexec.Error
	if errors.As(err, &gerr) {
		return nil, nil
	}
	return out, err
}

func readWorkingFile(top, rel string) ([]byte, error) {
	abs, err := pathguard.Resolve(top, rel)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(abs)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, MaxFileSize+1))
}

func (g *GitService) rootsIn(repo *Repo) []Root {
	var out []Root
	for _, r := range g.state.Roots() {
		for _, id := range repo.RootIDs {
			if r.ID == id {
				out = append(out, r)
			}
		}
	}
	// Longest path first, so the most specific root wins for nested roots.
	sort.Slice(out, func(i, j int) bool { return len(out[i].Path) > len(out[j].Path) })
	return out
}

// locate finds which root a repo-relative path belongs to.
func locate(top string, roots []Root, repoRel string) (rootID, rootRel string) {
	abs := filepath.Join(top, filepath.FromSlash(repoRel))
	for _, r := range roots {
		if pathguard.Within(r.Path, abs) {
			return r.ID, pathguard.ToSlashRel(r.Path, abs)
		}
	}
	return "", ""
}

// ParsedStatus is the result of parsing `git status --porcelain=v2 -z --branch`.
type ParsedStatus struct {
	Branch   string
	Ahead    int
	Behind   int
	Staged   []FileChange
	Unstaged []FileChange
}

// ParseStatus parses git's porcelain v2 output. Each entry looks like:
//
//	# branch.head main                      branch name
//	# branch.ab +1 -2                       commits ahead / behind upstream
//	1 XY ... <path>                         changed file
//	2 XY ... <path>\0<oldPath>              renamed or copied file
//	u XY ... <path>                         merge conflict
//	? <path>                                untracked file
//
// X is the staged status and Y the unstaged status; "." means unchanged.
func ParseStatus(out []byte) ParsedStatus {
	var ps ParsedStatus
	fields := strings.Split(string(out), "\x00")
	for i := 0; i < len(fields); i++ {
		line := fields[i]
		if line == "" {
			continue
		}
		switch line[0] {
		case '#':
			parts := strings.Fields(line)
			if len(parts) >= 3 && parts[1] == "branch.head" {
				ps.Branch = parts[2]
				if ps.Branch == "(detached)" {
					ps.Branch = "detached HEAD"
				}
			}
			if len(parts) >= 4 && parts[1] == "branch.ab" {
				ps.Ahead, _ = strconv.Atoi(strings.TrimPrefix(parts[2], "+"))
				ps.Behind, _ = strconv.Atoi(strings.TrimPrefix(parts[3], "-"))
			}
		case '?':
			ps.Unstaged = append(ps.Unstaged, FileChange{Path: line[2:], Status: "?"})
		case '1':
			// 1 XY sub mH mI mW hH hI path  (8 space-separated fields, then path)
			parts := strings.SplitN(line, " ", 9)
			if len(parts) < 9 {
				continue
			}
			addXY(&ps, parts[1], parts[8], "")
		case '2':
			// 2 XY sub mH mI mW hH hI Xscore path, then NUL, then oldPath
			parts := strings.SplitN(line, " ", 10)
			if len(parts) < 10 {
				continue
			}
			old := ""
			if i+1 < len(fields) {
				old = fields[i+1]
				i++
			}
			addXY(&ps, parts[1], parts[9], old)
		case 'u':
			// u XY sub m1 m2 m3 mW h1 h2 h3 path
			parts := strings.SplitN(line, " ", 11)
			if len(parts) < 11 {
				continue
			}
			ps.Unstaged = append(ps.Unstaged, FileChange{Path: parts[10], Status: "U"})
		}
	}
	byPath := func(l []FileChange) {
		sort.Slice(l, func(i, j int) bool { return l[i].Path < l[j].Path })
	}
	byPath(ps.Staged)
	byPath(ps.Unstaged)
	return ps
}

func addXY(ps *ParsedStatus, xy, path, oldPath string) {
	if len(xy) != 2 {
		return
	}
	if x := xy[0]; x != '.' {
		ps.Staged = append(ps.Staged, FileChange{Path: path, OldPath: oldPath, Status: letter(x)})
	}
	if y := xy[1]; y != '.' {
		ps.Unstaged = append(ps.Unstaged, FileChange{Path: path, Status: letter(y)})
	}
}

// letter simplifies git's status codes to the ones we show.
func letter(c byte) string {
	switch c {
	case 'A', 'D', 'R':
		return string(c)
	case 'C':
		return "A" // a copy is a new file
	default:
		return "M" // M modified, T type changed
	}
}
