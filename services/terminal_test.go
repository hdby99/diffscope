//go:build !windows && !ios && !android && (!server || terminal_in_server)

package services

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func newTerminals(t *testing.T) (s *TerminalService, session int, root Root) {
	t.Helper()
	t.Setenv("SHELL", "/bin/sh")
	t.Setenv("ENV", "")
	ws, state := newServices(t, &recorder{})
	w, err := ws.Create([]string{newRepo(t)})
	if err != nil {
		t.Fatal(err)
	}
	s = NewTerminalService(state)
	t.Cleanup(func() { _ = s.ServiceShutdown() })
	return s, s.Reset(), w.Roots[0]
}

func start(t *testing.T, s *TerminalService, root Root, rel string) *TerminalInfo {
	t.Helper()
	info, err := s.Start(root.ID, rel, 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	return info
}

// until polls until every terminal's output satisfies ok.
func until(t *testing.T, s *TerminalService, session int, ok func(out map[string]string, exits map[string]int) bool) {
	t.Helper()
	out, exits := map[string]string{}, map[string]int{}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for !ok(out, exits) {
		got, err := s.Poll(ctx, session)
		if err != nil {
			t.Fatal(err)
		}
		if ctx.Err() != nil {
			t.Fatalf("timed out; output %.2000q, exits %v", out, exits)
		}
		for _, o := range got {
			out[o.ID] += string(o.Data)
			if o.Exited {
				exits[o.ID] = o.Code
			}
		}
	}
}

func TestTerminalsRunSideBySide(t *testing.T) {
	s, session, root := newTerminals(t)
	a, b := start(t, s, root, ""), start(t, s, root, "build")
	if a.ID == b.ID || b.Dir != filepath.Join(root.Path, "build") {
		t.Fatalf("got %+v and %+v", a, b)
	}
	// The quotes keep the echoed command from matching.
	_ = s.Write(a.ID, "echo A''A; pwd\n")
	_ = s.Write(b.ID, "echo B''B; pwd\n")
	until(t, s, session, func(out map[string]string, _ map[string]int) bool {
		return strings.Contains(out[a.ID], "AA") && strings.Contains(out[b.ID], "BB") && strings.Contains(out[b.ID], "/build")
	})
	_ = s.Write(a.ID, "exit 3\n")
	until(t, s, session, func(_ map[string]string, exits map[string]int) bool {
		return exits[a.ID] == 3
	})
	if s.Write(a.ID, "x") == nil {
		t.Error("writing to an ended terminal should fail")
	}
	if err := s.Resize(b.ID, 100, 30); err != nil {
		t.Error(err)
	}
	_ = s.Write(b.ID, "stty size\n")
	until(t, s, session, func(out map[string]string, _ map[string]int) bool { return strings.Contains(out[b.ID], "30 100") })
}

func TestTerminalStaysInWorkspace(t *testing.T) {
	s, _, root := newTerminals(t)
	for _, rel := range []string{"../", "/tmp", "a.txt", "nope"} {
		if _, err := s.Start(root.ID, rel, 80, 24); err == nil {
			t.Errorf("Start in %q should fail", rel)
		}
	}
	if _, err := s.Start("r_unknown", "", 80, 24); err == nil {
		t.Error("Start in an unknown root should fail")
	}
}

// Nobody reads while the window is hidden: a program that prints a lot must
// still finish, without its output piling up.
func TestTerminalUnreadOutputIsBounded(t *testing.T) {
	s, session, root := newTerminals(t)
	a := start(t, s, root, "")
	mark := filepath.Join(root.Path, "finished")
	_ = s.Write(a.ID, "seq 100001 900000; touch finished; echo E''ND\n")
	deadline := time.Now().Add(20 * time.Second)
	for {
		if _, err := os.Stat(mark); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the program was held up")
		}
		time.Sleep(20 * time.Millisecond)
	}
	until(t, s, session, func(out map[string]string, _ map[string]int) bool {
		if len(out[a.ID]) > termBuffer+64*1024 {
			t.Fatalf("held %d bytes", len(out[a.ID]))
		}
		return strings.Contains(out[a.ID], "899999\r\n900000\r\n") && strings.Contains(out[a.ID], "END")
	})
}

func TestTerminalCloseEndsPrograms(t *testing.T) {
	s, session, root := newTerminals(t)
	a := start(t, s, root, "")
	_ = s.Write(a.ID, "echo rea''dy\n")
	until(t, s, session, func(out map[string]string, _ map[string]int) bool { return strings.Contains(out[a.ID], "ready") })
	if s.Busy(a.ID) {
		t.Error("an idle shell isn't busy")
	}
	_ = s.Write(a.ID, "sleep 300\n")
	deadline := time.Now().Add(5 * time.Second)
	for !s.Busy(a.ID) {
		if time.Now().After(deadline) {
			t.Fatal("a running program should make it busy")
		}
		time.Sleep(20 * time.Millisecond)
	}
	s.mu.Lock()
	term := s.terms[a.ID]
	s.mu.Unlock()
	program := foregroundGroup(term.tty)
	s.Close(a.ID)
	select {
	case <-term.done:
	case <-time.After(5 * time.Second):
		t.Fatal("the shell is still running")
	}
	for syscall.Kill(program, 0) == nil {
		if time.Now().After(deadline.Add(5 * time.Second)) {
			t.Fatal("the program is still running")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestTerminalReloadEndsOldSession(t *testing.T) {
	s, session, root := newTerminals(t)
	start(t, s, root, "")
	fresh := s.Reset()
	if _, err := s.Poll(context.Background(), session); err == nil {
		t.Error("the old page's Poll should fail")
	}
	s.mu.Lock()
	n := len(s.terms)
	s.mu.Unlock()
	if fresh == session || n != 0 {
		t.Errorf("session %d -> %d, %d terminals left", session, fresh, n)
	}
}

func TestTerminalFindFiles(t *testing.T) {
	s, session, root := newTerminals(t)
	outside := filepath.Join(t.TempDir(), "secret.txt")
	if err := os.WriteFile(outside, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	a := start(t, s, root, "")
	_ = s.Write(a.ID, "cd build && echo mo''ved\n")
	until(t, s, session, func(out map[string]string, _ map[string]int) bool { return strings.Contains(out[a.ID], "moved") })
	got := s.FindFiles(a.ID, []string{"out.txt", "a.txt", "b/b.txt", filepath.Join(root.Path, "b.txt"), outside, "../../x", "build"})
	want := []string{"build/out.txt", "a.txt", "b.txt", "b.txt", "", "", ""}
	for i, w := range want {
		path := ""
		if got[i] != nil {
			path = got[i].Path
		}
		if path != w {
			t.Errorf("%d: got %q, want %q", i, path, w)
		}
	}
}
