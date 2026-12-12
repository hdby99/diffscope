package services

import (
	"context"
	"errors"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"diffscope/internal/execpath"
)

// MaxDefinitionResults caps how many candidate definitions one lookup returns.
const MaxDefinitionResults = 50

var identRe = regexp.MustCompile(`^[A-Za-z_$][A-Za-z0-9_$]*$`)

// definitionPattern builds a regular expression that matches lines which
// *define* name in most common languages. It is a heuristic (level 1 of
// go-to-definition): the frontend first tries its parse-tree index and only
// falls back to this when that finds nothing.
//
// The pattern uses syntax shared by ripgrep and Go's regexp package.
func definitionPattern(name string) string {
	n := regexp.QuoteMeta(name)
	kw := `(?:func|function|def|class|struct|interface|type|enum|trait|impl|fn|let|const|var|val|module|protocol|object|record|macro|defn|sub|alias)`
	mods := `(?:(?:public|private|protected|internal|static|async|override|export|default|readonly|abstract|final|virtual|inline|pub(?:\([a-z]+\))?|open)\s+)*`
	parts := []string{
		// func name / class Name / def name / fn name / type Name / const name ...
		// also Go methods: func (r *Repo) name, and dotted: function obj.name
		`\b` + kw + `\s+(?:\([^)]*\)\s*)?(?:[A-Za-z_$][\w$]*\s*\.\s*)?` + n + `\b`,
		// name = function / name = (...) => / name: Type = async x =>
		`\b` + n + `\s*(?::\s*[^=;]+)?\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::\s*[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)`,
		// class members and methods: [modifiers] name(...) {   /   name(...): T {
		`^\s*` + mods + n + `\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?::\s*[^{;]+)?\{`,
	}
	return strings.Join(parts, "|")
}

// FindDefinitions searches every folder in the workspace for places that look
// like the definition of name. It waits for the search to finish (at most a
// few seconds) and returns up to MaxDefinitionResults matches.
func (s *SearchService) FindDefinitions(name string) ([]Match, error) {
	if !identRe.MatchString(name) {
		return nil, errors.New("not an identifier")
	}
	q := Query{Text: definitionPattern(name), Regex: true, CaseSensitive: true}

	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	ctx, stop := context.WithCancel(ctx)
	defer stop()

	var mu sync.Mutex
	var out []Match
	add := func(m Match) bool {
		mu.Lock()
		defer mu.Unlock()
		if len(out) >= MaxDefinitionResults {
			stop()
			return false
		}
		out = append(out, m)
		return true
	}

	rgPath, rgErr := execpath.Find("rg")
	var wg sync.WaitGroup
	for _, root := range s.state.Roots() {
		wg.Add(1)
		go func(root Root) {
			defer wg.Done()
			if rgErr == nil {
				_ = searchRipgrep(ctx, rgPath, root, q, add)
			} else {
				_ = searchNative(ctx, root, s.state.Matcher(root.ID), q, add)
			}
		}(root)
	}
	wg.Wait()

	// One result per line (a line can match more than one alternative), and
	// point the match at the name itself rather than at "func" or "class".
	seen := map[string]bool{}
	var uniq []Match
	for _, m := range out {
		key := m.RootID + ":" + m.Path + ":" + itoa(m.Line)
		if seen[key] {
			continue
		}
		seen[key] = true
		if i := strings.Index(m.Preview, name); i >= 0 {
			delta := utf16Len(m.Preview[:i]) - m.PreviewCol
			m.Col += delta
			m.PreviewCol += delta
			m.Len = utf16Len(name)
		}
		uniq = append(uniq, m)
	}
	sort.SliceStable(uniq, func(i, j int) bool {
		if uniq[i].Path != uniq[j].Path {
			return uniq[i].Path < uniq[j].Path
		}
		return uniq[i].Line < uniq[j].Line
	})
	return uniq, nil
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}
