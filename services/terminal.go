package services

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"diffscope/internal/pathguard"
)

const (
	maxTerminals = 30
	// termBuffer is how much unread output one terminal may hold. Beyond that
	// the oldest half is dropped; it would have scrolled out of view anyway.
	// We don't make the program wait instead, because macOS suspends the web
	// view while the window is hidden, and a long build has to carry on.
	termBuffer = 2 << 20
	// termPollWait is how long Poll waits for output. It has to stay below the
	// web view's own request timeout.
	termPollWait = 20 * time.Second
)

// TerminalService runs shells for the terminal panel.
//
// The rest of the app is read-only; what you type into a terminal is not, just
// like in any other terminal. Nothing runs until you open one, and the app
// never types into it.
//
// Output is pulled rather than pushed as events: the frontend keeps one Poll
// call open, which answers as soon as any terminal has output. That keeps the
// output in order, and the frontend only asks for more once it has drawn what
// it got, so a command that prints endlessly can't swamp it.
//
// Terminals don't exist in server mode, where they would give a shell to
// anyone who can reach the port, nor on Windows (see terminal_off.go).
type TerminalService struct {
	state *State

	mu      sync.Mutex
	changed *sync.Cond // output arrived, or a terminal ended
	session int        // goes up when the page (re)loads
	counter int
	terms   map[string]*terminal
}

type terminal struct {
	id       string
	dir      string // where it was started
	tty      *os.File
	cmd      *exec.Cmd
	done     chan struct{} // closed when the shell has ended
	buf      []byte
	lastRead time.Time
	closed   bool // closed by the user; nobody wants its output any more
	exited   bool
	code     int
}

func NewTerminalService(state *State) *TerminalService {
	s := &TerminalService{state: state, terms: map[string]*terminal{}}
	s.changed = sync.NewCond(&s.mu)
	return s
}

// TerminalInfo describes a terminal that was just started.
type TerminalInfo struct {
	ID  string `json:"id"`
	Dir string `json:"dir"` // absolute path
}

// TerminalOutput is what one terminal printed since the last Poll.
type TerminalOutput struct {
	ID     string `json:"id"`
	Data   []byte `json:"data"` // base64 in JSON; may end in the middle of a character
	Exited bool   `json:"exited"`
	Code   int    `json:"code"`
}

// Available reports whether this build can run terminals.
func (s *TerminalService) Available() bool { return terminalsAvailable }

// Reset ends all terminals and returns the session number to pass to Poll. The
// frontend calls it once when the page loads, since a reloaded page has lost
// the terminals it was showing.
func (s *TerminalService) Reset() int {
	s.closeAll()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.session++
	s.changed.Broadcast()
	return s.session
}

// Start runs the user's login shell in a folder of the workspace.
func (s *TerminalService) Start(rootID, rel string, cols, rows int) (*TerminalInfo, error) {
	if !terminalsAvailable {
		return nil, errors.New("terminals aren't available here")
	}
	root, ok := s.state.Root(rootID)
	if !ok {
		return nil, errors.New("unknown folder")
	}
	dir, err := pathguard.Resolve(root.Path, rel)
	if err != nil {
		return nil, err
	}
	if st, err := os.Stat(dir); err != nil {
		return nil, err
	} else if !st.IsDir() {
		return nil, errors.New("that's not a folder")
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.terms) >= maxTerminals {
		return nil, fmt.Errorf("%d terminals are already open", maxTerminals)
	}
	tty, cmd, err := startShell(dir, clampSize(cols), clampSize(rows))
	if err != nil {
		return nil, err
	}
	s.counter++
	t := &terminal{id: fmt.Sprintf("t%d", s.counter), dir: dir, tty: tty, cmd: cmd, done: make(chan struct{}), lastRead: time.Now()}
	s.terms[t.id] = t
	readDone := make(chan struct{})
	go s.read(t, readDone)
	go s.wait(t, readDone)
	return &TerminalInfo{ID: t.id, Dir: dir}, nil
}

func clampSize(n int) uint16 { return uint16(min(max(n, 2), 1000)) }

// read copies the shell's output into the buffer.
func (s *TerminalService) read(t *terminal, done chan struct{}) {
	defer close(done)
	chunk := make([]byte, 32*1024)
	for {
		n, err := t.tty.Read(chunk)
		s.mu.Lock()
		t.lastRead = time.Now()
		closed := t.closed
		if n > 0 && !closed {
			t.buf = append(t.buf, chunk[:n]...)
			if len(t.buf) > termBuffer {
				t.buf = dropOldest(t.buf, termBuffer/2)
			}
			s.changed.Broadcast()
		}
		s.mu.Unlock()
		if err != nil || closed {
			return
		}
	}
}

// dropOldest keeps about the last n bytes, from the start of a line if there
// is one, so that what's left doesn't begin inside a character or colour code.
func dropOldest(buf []byte, n int) []byte {
	rest := buf[len(buf)-n:]
	if i := bytes.IndexByte(rest, '\n'); i >= 0 {
		rest = rest[i+1:]
	}
	return append(make([]byte, 0, termBuffer+32*1024), rest...)
}

// wait notices the shell ending. Its last output may still be on the way, and
// a background program can keep the terminal open for good, so we read on only
// until it goes quiet.
func (s *TerminalService) wait(t *terminal, readDone chan struct{}) {
	_ = t.cmd.Wait()
	close(t.done)
	for quiet := false; !quiet; {
		select {
		case <-readDone:
			quiet = true
		case <-time.After(100 * time.Millisecond):
			s.mu.Lock()
			quiet = t.closed || time.Since(t.lastRead) > 200*time.Millisecond
			s.mu.Unlock()
		}
	}
	_ = t.tty.Close()
	s.mu.Lock()
	t.exited, t.code = true, t.cmd.ProcessState.ExitCode()
	s.changed.Broadcast()
	s.mu.Unlock()
}

// Poll waits for output from any terminal and returns it. An empty answer
// means nothing happened for a while: call again.
func (s *TerminalService) Poll(ctx context.Context, session int) ([]TerminalOutput, error) {
	ctx, cancel := context.WithTimeout(ctx, termPollWait)
	defer cancel()
	stop := context.AfterFunc(ctx, func() {
		s.mu.Lock()
		s.changed.Broadcast()
		s.mu.Unlock()
	})
	defer stop()

	s.mu.Lock()
	defer s.mu.Unlock()
	for {
		if session != s.session {
			return nil, errors.New("this page was reloaded")
		}
		out := []TerminalOutput{}
		for id, t := range s.terms {
			if len(t.buf) == 0 && !t.exited {
				continue
			}
			out = append(out, TerminalOutput{ID: id, Data: t.buf, Exited: t.exited, Code: t.code})
			t.buf = nil
			if t.exited {
				delete(s.terms, id)
			}
		}
		if len(out) > 0 || ctx.Err() != nil {
			return out, nil
		}
		s.changed.Wait()
	}
}

func (s *TerminalService) get(id string) (*terminal, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if t, ok := s.terms[id]; ok && !t.exited {
		return t, nil
	}
	return nil, errors.New("this terminal has ended")
}

// Write sends what the user typed.
func (s *TerminalService) Write(id, data string) error {
	t, err := s.get(id)
	if err != nil {
		return err
	}
	_, err = t.tty.WriteString(data)
	return err
}

// Resize tells the shell how many characters fit.
func (s *TerminalService) Resize(id string, cols, rows int) error {
	t, err := s.get(id)
	if err != nil {
		return err
	}
	return resizeTTY(t.tty, clampSize(cols), clampSize(rows))
}

// Busy reports whether something other than the shell itself is running in the
// foreground, so the frontend can ask before closing.
func (s *TerminalService) Busy(id string) bool {
	t, err := s.get(id)
	if err != nil {
		return false
	}
	group := foregroundGroup(t.tty)
	return group > 0 && group != t.cmd.Process.Pid
}

// Close ends a terminal and what runs in it.
func (s *TerminalService) Close(id string) {
	if t := s.remove(id); t != nil {
		go t.end()
	}
}

func (s *TerminalService) remove(id string) *terminal {
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.terms[id]
	if t != nil {
		delete(s.terms, id)
		t.closed = true
		s.changed.Broadcast()
	}
	return t
}

// end hangs up, as closing a terminal window does, and forces it if the shell
// doesn't leave.
func (t *terminal) end() {
	select {
	case <-t.done:
		return
	default:
	}
	signalTerminal(t.tty, t.cmd.Process.Pid, false)
	select {
	case <-t.done:
	case <-time.After(time.Second):
		signalTerminal(t.tty, t.cmd.Process.Pid, true)
	}
}

func (s *TerminalService) closeAll() {
	s.mu.Lock()
	ids := make([]string, 0, len(s.terms))
	for id := range s.terms {
		ids = append(ids, id)
	}
	s.mu.Unlock()
	var wg sync.WaitGroup
	for _, id := range ids {
		if t := s.remove(id); t != nil {
			wg.Add(1)
			go func() { defer wg.Done(); t.end() }()
		}
	}
	wg.Wait()
}

// ServiceShutdown runs when the app quits.
func (s *TerminalService) ServiceShutdown() error {
	s.closeAll()
	return nil
}

// FindFiles works out which files the paths printed in a terminal refer to, so
// they can be clicked. The answer has one entry per path, nil where there is
// no such file in the workspace.
func (s *TerminalService) FindFiles(id string, paths []string) []*FileRef {
	out := make([]*FileRef, len(paths))
	t, err := s.get(id)
	if err != nil {
		return out
	}
	// Relative to where the shell is now, where it started, or the top of
	// that repository (test runners often print paths from there).
	bases := []string{}
	if dir := currentDir(t.cmd.Process.Pid); dir != "" {
		bases = append(bases, dir)
	}
	bases = append(bases, t.dir)
	for _, r := range s.state.Repos() {
		if pathguard.Within(r.Top, t.dir) {
			bases = append(bases, r.Top)
		}
	}
	for i, p := range paths {
		if i >= 100 {
			break
		}
		out[i] = s.findFile(bases, p)
	}
	return out
}

func (s *TerminalService) findFile(bases []string, p string) *FileRef {
	if filepath.IsAbs(p) {
		return s.fileRef(p)
	}
	// git diff prints a/src/x.go and b/src/x.go.
	names := []string{p}
	if rest, ok := strings.CutPrefix(p, "a/"); ok {
		names = append(names, rest)
	} else if rest, ok := strings.CutPrefix(p, "b/"); ok {
		names = append(names, rest)
	}
	for _, name := range names {
		for _, base := range bases {
			if ref := s.fileRef(filepath.Join(base, name)); ref != nil {
				return ref
			}
		}
	}
	return nil
}

// fileRef finds the workspace folder that contains an absolute path.
func (s *TerminalService) fileRef(abs string) *FileRef {
	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return nil
	}
	if st, err := os.Stat(real); err != nil || !st.Mode().IsRegular() {
		return nil
	}
	var best *Root
	for _, r := range s.state.Roots() {
		if pathguard.Within(r.Path, real) && (best == nil || len(r.Path) > len(best.Path)) {
			best = &r
		}
	}
	if best == nil {
		return nil
	}
	return &FileRef{RootID: best.ID, Path: pathguard.ToSlashRel(best.Path, real)}
}
