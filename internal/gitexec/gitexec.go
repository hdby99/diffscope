// Package gitexec runs the real `git` program and returns its output.
//
// Why call the git program instead of using a Go library? The git you already
// have installed is fast on huge repositories, understands every repository
// feature (worktrees, submodules, line-ending settings, filters) and produces
// exactly the results you'd see in a terminal.
//
// Run refuses any git sub-command that is not on the read-only allowlist
// below. The one thing the app writes is `git fetch`, which has its own
// function (Fetch) with fixed arguments: it updates the remote-tracking
// branches (origin/*) and never touches your files, your own branches or the
// staging area.
package gitexec

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	"diffscope/internal/execpath"
)

// readOnly lists the only git sub-commands the app may run.
var readOnly = map[string]bool{
	"status":    true,
	"cat-file":  true,
	"ls-files":  true,
	"rev-parse": true,
	// For comparing with another branch.
	"for-each-ref": true,
	"merge-base":   true,
	"diff":         true,
}

// MaxOutput caps how much output we accept from one command (32 MB).
const MaxOutput = 32 << 20

// ErrTooLarge is returned when a command prints more than MaxOutput bytes.
var ErrTooLarge = errors.New("git output too large")

// Run executes `git -C dir <args...>` and returns what it printed.
func Run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	sub := ""
	for _, a := range args {
		if !strings.HasPrefix(a, "-") {
			sub = a
			break
		}
	}
	if !readOnly[sub] {
		return nil, fmt.Errorf("git %q is not allowed in a read-only viewer", sub)
	}
	for _, a := range args {
		// `git diff --output=<file>` would write a file, and an external diff
		// tool could do anything: never allow either.
		if strings.HasPrefix(a, "--output") || a == "--ext-diff" {
			return nil, fmt.Errorf("git option %q is not allowed in a read-only viewer", a)
		}
	}
	return run(ctx, dir, 30*time.Second, args)
}

// FetchTimeout is how long a fetch may take before it is stopped.
const FetchTimeout = 2 * time.Minute

// Fetch runs `git fetch` for the current branch's remote (origin by default).
// It downloads new commits and moves the remote-tracking branches; it never
// changes the working files, local branches or the index. Git can't ask for
// a password here, so a remote that needs one fails with git's message.
func Fetch(ctx context.Context, dir string) error {
	_, err := run(ctx, dir, FetchTimeout, []string{"fetch", "--quiet", "--no-recurse-submodules"})
	return err
}

func run(ctx context.Context, dir string, timeout time.Duration, args []string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	gitPath, err := execpath.Find("git")
	if err != nil {
		return nil, errors.New("git is not installed or not on PATH")
	}
	cmd := exec.CommandContext(ctx, gitPath, append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(),
		"GIT_OPTIONAL_LOCKS=0", // never take index.lock: we only read
		"GIT_TERMINAL_PROMPT=0",
		"LC_ALL=C", // stable, untranslated output that we can parse
	)
	var out limitedBuffer
	var stderr bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &stderr
	err = cmd.Run()
	if out.overflow {
		return nil, ErrTooLarge
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return nil, ctx.Err()
	}
	if err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return out.Bytes(), &Error{Args: args, Message: msg}
	}
	return out.Bytes(), nil
}

// Error is a git command that exited with an error.
type Error struct {
	Args    []string
	Message string
}

func (e *Error) Error() string { return "git " + strings.Join(e.Args, " ") + ": " + e.Message }

// limitedBuffer is a bytes.Buffer that stops growing after MaxOutput bytes.
type limitedBuffer struct {
	bytes.Buffer
	overflow bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if b.Len()+len(p) > MaxOutput {
		b.overflow = true
		return 0, ErrTooLarge
	}
	return b.Buffer.Write(p)
}
