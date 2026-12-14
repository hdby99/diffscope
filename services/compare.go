package services

import (
	"context"
	"errors"
	"sort"
	"strings"
	"sync"

	"diffscope/internal/gitexec"
	"diffscope/internal/textutil"
)

// Comparing with another branch works like a GitHub pull request: we find the
// commit where your branch split off from the base (the merge base) and show
// everything that changed since then. Commits that landed on the base after
// the split are not your changes, so they don't show up.

// Ref is a branch, remote branch or tag you can compare with.
type Ref struct {
	Ref  string `json:"ref"`  // full name, e.g. refs/remotes/origin/main
	Name string `json:"name"` // short name, e.g. origin/main
	Kind string `json:"kind"` // "branch", "remote" or "tag"
}

// BranchList is everything the "Compare with" picker offers.
type BranchList struct {
	Refs    []Ref  `json:"refs"`
	Default string `json:"default"` // suggested base (full name), or "" if none
}

// Comparison is the list of files changed since the branch split from Base.
type Comparison struct {
	RepoID    string       `json:"repoId"`
	Base      string       `json:"base"`      // full ref name
	MergeBase string       `json:"mergeBase"` // commit hash where the branch split off
	Files     []FileChange `json:"files"`
	Truncated bool         `json:"truncated"`
}

// Branches lists local branches, remote branches and tags.
func (g *GitService) Branches(repoID string) (*BranchList, error) {
	repo, ok := g.state.Repo(repoID)
	if !ok {
		return nil, errors.New("unknown repository")
	}
	out, err := gitexec.Run(context.Background(), repo.Top, "for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes", "refs/tags")
	if err != nil {
		return nil, err
	}
	list := &BranchList{Refs: []Ref{}}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if r, ok := parseRef(line); ok {
			list.Refs = append(list.Refs, r)
		}
	}
	list.Default = defaultBase(repo, list.Refs)
	return list, nil
}

func parseRef(full string) (Ref, bool) {
	switch {
	case strings.HasPrefix(full, "refs/heads/"):
		return Ref{full, strings.TrimPrefix(full, "refs/heads/"), "branch"}, true
	case strings.HasPrefix(full, "refs/remotes/"):
		if strings.HasSuffix(full, "/HEAD") { // origin/HEAD just points at another branch
			return Ref{}, false
		}
		return Ref{full, strings.TrimPrefix(full, "refs/remotes/"), "remote"}, true
	case strings.HasPrefix(full, "refs/tags/"):
		return Ref{full, strings.TrimPrefix(full, "refs/tags/"), "tag"}, true
	}
	return Ref{}, false
}

// defaultBase picks the branch most people compare with: the remote's default
// branch (origin/HEAD), else origin/main, origin/master, main or master.
func defaultBase(repo *Repo, refs []Ref) string {
	have := map[string]bool{}
	for _, r := range refs {
		have[r.Ref] = true
	}
	if out, err := gitexec.Run(context.Background(), repo.Top, "rev-parse", "--symbolic-full-name", "refs/remotes/origin/HEAD"); err == nil {
		if ref := strings.TrimSpace(string(out)); have[ref] {
			return ref
		}
	}
	for _, ref := range []string{"refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master"} {
		if have[ref] {
			return ref
		}
	}
	return ""
}

// validRef accepts only full ref names, so a value from the UI can never be
// read by git as an option.
func validRef(ref string) bool {
	return strings.HasPrefix(ref, "refs/") && !strings.ContainsAny(ref, " \t\n\x00") && !strings.Contains(ref, "..")
}

func (g *GitService) mergeBase(repo *Repo, base string) (string, error) {
	if !validRef(base) {
		return "", errors.New("not a branch or tag: " + base)
	}
	out, err := gitexec.Run(context.Background(), repo.Top, "merge-base", base, "HEAD")
	mb := strings.TrimSpace(string(out))
	if err != nil || mb == "" {
		name := base
		if r, ok := parseRef(base); ok {
			name = r.Name
		}
		var gerr *gitexec.Error
		if errors.As(err, &gerr) && gerr.Message != "" {
			return "", errors.New("can't compare with " + name + ": " + gerr.Message)
		}
		return "", errors.New("this branch and " + name + " have no history in common")
	}
	return mb, nil
}

// Compare lists the files changed since this branch split off from base (a
// full ref name). With includeUncommitted, the "after" side is the working
// copy, so uncommitted edits and new untracked files count too; otherwise it
// is the last commit (HEAD).
func (g *GitService) Compare(repoID, base string, includeUncommitted bool) (*Comparison, error) {
	repo, ok := g.state.Repo(repoID)
	if !ok {
		return nil, errors.New("unknown repository")
	}
	mb, err := g.mergeBase(repo, base)
	if err != nil {
		return nil, err
	}
	args := []string{"--literal-pathspecs", "diff", "--name-status", "-z", "-M", "--no-ext-diff", "--no-textconv", "--no-color", mb}
	if !includeUncommitted {
		args = append(args, "HEAD")
	}
	if len(repo.Scope) > 0 {
		args = append(append(args, "--"), repo.Scope...)
	}
	out, err := gitexec.Run(context.Background(), repo.Top, args...)
	if err != nil {
		return nil, err
	}
	files := ParseNameStatus(out)

	if includeUncommitted {
		args := []string{"--literal-pathspecs", "ls-files", "-z", "--others", "--exclude-standard"}
		if len(repo.Scope) > 0 {
			args = append(append(args, "--"), repo.Scope...)
		}
		out, err := gitexec.Run(context.Background(), repo.Top, args...)
		if err != nil {
			return nil, err
		}
		for _, p := range strings.Split(string(out), "\x00") {
			if p != "" {
				files = append(files, FileChange{Path: p, Status: "?"})
			}
		}
		sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	}

	c := &Comparison{RepoID: repoID, Base: base, MergeBase: mb, Files: files}
	if len(c.Files) > MaxChangesPerGroup {
		c.Files, c.Truncated = c.Files[:MaxChangesPerGroup], true
	}
	roots := g.rootsIn(repo)
	for i := range c.Files {
		c.Files[i].RootID, c.Files[i].RootPath = locate(repo.Top, roots, c.Files[i].Path)
	}
	return c, nil
}

// ParseNameStatus parses `git diff --name-status -z` output:
//
//	M\0path\0   A\0path\0   D\0path\0   R100\0old\0new\0   C75\0old\0new\0
func ParseNameStatus(out []byte) []FileChange {
	fields := strings.Split(string(out), "\x00")
	files := []FileChange{}
	for i := 0; i < len(fields); i++ {
		st := fields[i]
		if st == "" || i+1 >= len(fields) {
			continue
		}
		switch st[0] {
		case 'R', 'C':
			if i+2 >= len(fields) {
				return files
			}
			old, path := fields[i+1], fields[i+2]
			i += 2
			if st[0] == 'R' {
				files = append(files, FileChange{Path: path, OldPath: old, Status: "R"})
			} else {
				files = append(files, FileChange{Path: path, Status: "A"})
			}
		case 'U':
			files = append(files, FileChange{Path: fields[i+1], Status: "U"})
			i++
		default:
			files = append(files, FileChange{Path: fields[i+1], Status: letter(st[0])})
			i++
		}
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	return files
}

// CompareDiffPair returns the two versions of one file for a branch
// comparison: as it was where the branch split off from base, and as it is
// now (the working copy, or the last commit if includeUncommitted is false).
func (g *GitService) CompareDiffPair(repoID, base string, change FileChange, includeUncommitted bool) (*DiffPair, error) {
	repo, ok := g.state.Repo(repoID)
	if !ok {
		return nil, errors.New("unknown repository")
	}
	mb, err := g.mergeBase(repo, base)
	if err != nil {
		return nil, err
	}
	oldPath := change.Path
	if change.OldPath != "" {
		oldPath = change.OldPath
	}
	dp := &DiffPair{RepoID: repoID, Path: change.Path, OldPath: change.OldPath, Mode: "compare"}
	var left, right []byte
	if change.Status != "A" && change.Status != "?" {
		left, err = g.blob(repo, mb+":"+oldPath)
	}
	if err == nil && change.Status != "D" {
		if includeUncommitted {
			right, err = readWorkingFile(repo.Top, change.Path)
		} else {
			right, err = g.blob(repo, "HEAD:"+change.Path)
		}
	}
	return finishPair(dp, left, right, err)
}

// finishPair fills in a DiffPair from the two raw versions of a file.
func finishPair(dp *DiffPair, left, right []byte, err error) (*DiffPair, error) {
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

// Fetch downloads new commits from the current branch's remote (origin by
// default) and updates the remote-tracking branches, such as origin/main.
// It's the one thing in the app that writes to a repository, and it never
// changes your files, your own branches or what's staged.
func (g *GitService) Fetch(repoID string) error {
	repo, ok := g.state.Repo(repoID)
	if !ok {
		return errors.New("unknown repository")
	}
	// Worktrees of one repository share origin/*, and two fetches writing
	// them at once fail with "cannot lock ref". Wait for the other fetch,
	// then still run this one: worktrees can track different remotes.
	lock, _ := g.fetchLocks.LoadOrStore(repo.CommonDir, &sync.Mutex{})
	lock.(*sync.Mutex).Lock()
	defer lock.(*sync.Mutex).Unlock()
	err := gitexec.Fetch(context.Background(), repo.Top)
	var gerr *gitexec.Error
	if errors.As(err, &gerr) {
		return errors.New(gerr.Message) // git's own message, without our command line
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return errors.New("fetch took longer than 2 minutes and was stopped")
	}
	return err
}
