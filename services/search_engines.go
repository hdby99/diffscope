package services

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"sync"

	"diffscope/internal/ignore"
	"diffscope/internal/pathguard"
	"diffscope/internal/textutil"
)

// ---------- ripgrep ----------

// searchRipgrep runs `rg --json` in one root and turns its output into Matches.
// ripgrep already skips .gitignored files and binary files, and it is one of
// the fastest text-search tools available.
func searchRipgrep(ctx context.Context, rgPath string, root Root, q Query, add func(Match) bool) error {
	args := []string{
		"--json", "--no-config", "--hidden", "--glob", "!.git",
		"--max-filesize", "10M", "--max-columns", "2000",
	}
	if !q.Regex {
		args = append(args, "--fixed-strings")
	}
	if q.CaseSensitive {
		args = append(args, "--case-sensitive")
	} else {
		args = append(args, "--ignore-case")
	}
	if q.WholeWord {
		args = append(args, "--word-regexp")
	}
	for _, g := range q.Include {
		if g = strings.TrimSpace(g); g != "" {
			args = append(args, "--glob", g)
		}
	}
	for _, g := range q.Exclude {
		if g = strings.TrimSpace(g); g != "" {
			args = append(args, "--glob", "!"+g)
		}
	}
	args = append(args, "--regexp", q.Text, ".")

	cmd := exec.CommandContext(ctx, rgPath, args...)
	cmd.Dir = root.Path
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	var stderr strings.Builder
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return err
	}

	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 1<<20), 16<<20) // allow long JSON lines
	stopped := false
	for sc.Scan() {
		var msg rgMessage
		if json.Unmarshal(sc.Bytes(), &msg) != nil || msg.Type != "match" {
			continue
		}
		d := msg.Data
		if d.Path.Text == "" || d.Lines.Text == "" { // non-UTF-8 content: skip
			continue
		}
		p := strings.TrimPrefix(filepath.ToSlash(d.Path.Text), "./")
		line := strings.TrimRight(d.Lines.Text, "\r\n")
		for _, sm := range d.Submatches {
			if !add(makeMatch(root.ID, p, d.LineNumber, line, sm.Start, sm.End)) {
				stopped = true
				break
			}
		}
		if stopped {
			break
		}
	}
	if stopped {
		_ = cmd.Process.Kill()
		_, _ = io.Copy(io.Discard, stdout)
	}
	err = cmd.Wait()
	// rg exits with 1 when nothing matched; that's not an error for us.
	if exitErr, ok := err.(*exec.ExitError); ok && exitErr.ExitCode() == 1 {
		return nil
	}
	if err != nil && (ctx.Err() != nil || stopped) {
		return nil
	}
	if err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return &searchErr{msg}
		}
	}
	return err
}

type searchErr struct{ msg string }

func (e *searchErr) Error() string { return e.msg }

// rgMessage is the subset of ripgrep's JSON output we use.
type rgMessage struct {
	Type string `json:"type"`
	Data struct {
		Path       struct{ Text string } `json:"path"`
		Lines      struct{ Text string } `json:"lines"`
		LineNumber int                   `json:"line_number"`
		Submatches []struct {
			Start int `json:"start"`
			End   int `json:"end"`
		} `json:"submatches"`
	} `json:"data"`
}

// ---------- built-in fallback ----------

// searchNative is used when ripgrep isn't installed. It walks the folder,
// skips ignored and binary files, and checks files with several goroutines
// (parallel workers) at once.
func searchNative(ctx context.Context, root Root, m *ignore.Matcher, q Query, add func(Match) bool) error {
	re, err := buildRegexp(q)
	if err != nil {
		return err
	}
	files := make(chan string, 256)
	var wg sync.WaitGroup
	for w := 0; w < 8; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for rel := range files {
				if ctx.Err() != nil {
					continue // drain the channel
				}
				searchFile(ctx, root, rel, re, add)
			}
		}()
	}

	walkErr := filepath.WalkDir(root.Path, func(p string, d fs.DirEntry, err error) error {
		if ctx.Err() != nil {
			return filepath.SkipAll
		}
		if err != nil {
			return nil
		}
		rel := pathguard.ToSlashRel(root.Path, p)
		if rel == "" {
			return nil
		}
		if (m != nil && m.Ignored(rel, d.IsDir())) || d.Name() == ".git" {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if d.IsDir() || !d.Type().IsRegular() || !globsAllow(rel, q.Include, q.Exclude) {
			return nil
		}
		files <- rel
		return nil
	})
	close(files)
	wg.Wait()
	return walkErr
}

func searchFile(ctx context.Context, root Root, rel string, re *regexp.Regexp, add func(Match) bool) {
	f, err := os.Open(filepath.Join(root.Path, filepath.FromSlash(rel)))
	if err != nil {
		return
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, MaxFileSize))
	if err != nil || textutil.IsBinary(data) {
		return
	}
	lineNo := 0
	for len(data) > 0 && ctx.Err() == nil {
		lineNo++
		i := bytes.IndexByte(data, '\n')
		var line string
		if i < 0 {
			line, data = string(data), nil
		} else {
			line, data = string(data[:i]), data[i+1:]
		}
		line = strings.TrimRight(line, "\r")
		for _, loc := range re.FindAllStringIndex(line, -1) {
			if loc[0] == loc[1] {
				continue
			}
			if !add(makeMatch(root.ID, rel, lineNo, line, loc[0], loc[1])) {
				return
			}
		}
	}
}

func buildRegexp(q Query) (*regexp.Regexp, error) {
	pat := q.Text
	if !q.Regex {
		pat = regexp.QuoteMeta(pat)
	}
	if q.WholeWord {
		pat = `\b(?:` + pat + `)\b`
	}
	if !q.CaseSensitive {
		pat = `(?i)` + pat
	}
	return regexp.Compile(pat)
}

// globsAllow applies include/exclude globs the simple way: a glob without "/"
// matches the file name, one with "/" matches the path ("**" = any folders).
func globsAllow(rel string, include, exclude []string) bool {
	for _, g := range exclude {
		if g = strings.TrimSpace(g); g != "" && globMatch(g, rel) {
			return false
		}
	}
	any := false
	for _, g := range include {
		if g = strings.TrimSpace(g); g != "" {
			any = true
			if globMatch(g, rel) {
				return true
			}
		}
	}
	return !any
}

func globMatch(glob, rel string) bool {
	if !strings.Contains(glob, "/") {
		ok, _ := path.Match(glob, path.Base(rel))
		if ok {
			return true
		}
		// a bare folder name like "vendor" also excludes everything inside it
		for _, part := range strings.Split(path.Dir(rel), "/") {
			if ok, _ := path.Match(glob, part); ok {
				return true
			}
		}
		return false
	}
	re := "^" + strings.NewReplacer(`\*\*/`, `(?:.*/)?`, `\*\*`, `.*`, `\*`, `[^/]*`, `\?`, `[^/]`).Replace(regexp.QuoteMeta(strings.TrimPrefix(glob, "/"))) + `(?:/.*)?$`
	ok, _ := regexp.MatchString(re, rel)
	return ok
}
