// Package ignore decides which files are hidden because a .gitignore says so.
//
// Git reads ignore rules from several places:
//   - a .gitignore file in any folder (its rules apply to that folder and below)
//   - .git/info/exclude in the repository
//
// Reading every .gitignore in a huge repository up front would be slow, so this
// matcher is lazy: it only reads the .gitignore files on the way down to a
// folder when something inside that folder is first asked about, and caches
// them afterwards.
//
// The actual pattern matching (wildcards, "**", "!negation", "dir/") is done
// by the gitignore package from go-git, a widely used Go implementation of git.
package ignore

import (
	"bufio"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/go-git/go-git/v5/plumbing/format/gitignore"
)

// AlwaysHidden are names we never show, whatever .gitignore says.
var AlwaysHidden = map[string]bool{".git": true, ".DS_Store": true}

// Matcher answers "is this path ignored?" for one root folder.
type Matcher struct {
	// base is the folder that patterns are relative to: the repository's top
	// folder when the root is inside a git repo, otherwise the root itself.
	base string
	// rootPrefix is the root's path relative to base, split into parts
	// (empty when the root *is* the repository top).
	rootPrefix []string

	mu    sync.Mutex
	cache map[string][]gitignore.Pattern // folder (relative to base) -> its own patterns
	extra []gitignore.Pattern            // .git/info/exclude
}

// New creates a matcher for a root folder. repoTop may be "" when the root is
// not inside a git repository; gitDir is the repository's .git folder (or "").
func New(root, repoTop, gitDir string) *Matcher {
	base := root
	if repoTop != "" {
		base = repoTop
	}
	m := &Matcher{base: base, cache: map[string][]gitignore.Pattern{}}
	if rel, err := filepath.Rel(base, root); err == nil && rel != "." {
		m.rootPrefix = strings.Split(filepath.ToSlash(rel), "/")
	}
	if gitDir != "" {
		m.extra = readPatterns(filepath.Join(gitDir, "info", "exclude"), nil)
	}
	return m
}

// Ignored reports whether rel (slash-separated, relative to the root folder)
// is ignored. isDir must say whether it is a folder, because rules like
// "build/" only match folders.
func (m *Matcher) Ignored(rel string, isDir bool) bool {
	if rel == "" {
		return false
	}
	parts := strings.Split(rel, "/")
	for _, p := range parts {
		if AlwaysHidden[p] {
			return true
		}
	}
	full := append(append([]string{}, m.rootPrefix...), parts...)

	// Collect patterns from base down to the file's parent folder. Order
	// matters: rules from deeper folders win, and the matcher checks the
	// last pattern first.
	patterns := append([]gitignore.Pattern{}, m.extra...)
	for i := 0; i < len(full); i++ {
		patterns = append(patterns, m.patternsFor(full[:i])...)
	}
	return gitignore.NewMatcher(patterns).Match(full, isDir)
}

// Invalidate forgets cached rules, e.g. after a .gitignore file changed.
func (m *Matcher) Invalidate() {
	m.mu.Lock()
	m.cache = map[string][]gitignore.Pattern{}
	m.mu.Unlock()
}

func (m *Matcher) patternsFor(dir []string) []gitignore.Pattern {
	key := strings.Join(dir, "/")
	m.mu.Lock()
	defer m.mu.Unlock()
	if ps, ok := m.cache[key]; ok {
		return ps
	}
	file := filepath.Join(append([]string{m.base}, dir...)...)
	ps := readPatterns(filepath.Join(file, ".gitignore"), dir)
	m.cache[key] = ps
	return ps
}

// readPatterns parses one ignore file. domain is the folder the file lives in,
// so its rules only apply beneath that folder.
func readPatterns(path string, domain []string) []gitignore.Pattern {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	var ps []gitignore.Pattern
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimRight(sc.Text(), "\r")
		if strings.TrimSpace(line) == "" || strings.HasPrefix(line, "#") {
			continue
		}
		ps = append(ps, gitignore.ParsePattern(line, domain))
	}
	return ps
}
