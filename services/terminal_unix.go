//go:build !windows && !ios && !android && (!server || terminal_in_server)

// The terminal_in_server tag exists only to test the terminal panel in a
// browser on your own machine. Never ship a build with it.

package services

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"

	"github.com/creack/pty"
	"golang.org/x/sys/unix"
)

const terminalsAvailable = true

func startShell(dir string, cols, rows uint16) (*os.File, *exec.Cmd, error) {
	shell := os.Getenv("SHELL")
	if !filepath.IsAbs(shell) {
		shell = "/bin/sh"
		if runtime.GOOS == "darwin" {
			shell = "/bin/zsh"
		}
	}
	cmd := exec.Command(shell)
	// A leading dash makes it a login shell, so PATH and aliases are set up
	// even when the app was started from the Finder.
	cmd.Args = []string{"-" + filepath.Base(shell)}
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "TERM=xterm-256color", "COLORTERM=truecolor", "TERM_PROGRAM=Diffscope", "PWD="+dir)
	if os.Getenv("LANG") == "" && os.Getenv("LC_ALL") == "" { // also missing when started from the Finder
		cmd.Env = append(cmd.Env, "LANG=en_US.UTF-8")
	}
	tty, err := pty.StartWithSize(cmd, &pty.Winsize{Cols: cols, Rows: rows})
	if err != nil {
		return nil, nil, err
	}
	return tty, cmd, nil
}

func resizeTTY(tty *os.File, cols, rows uint16) error {
	return pty.Setsize(tty, &pty.Winsize{Cols: cols, Rows: rows})
}

// foregroundGroup is the process group that has the keyboard, or 0.
func foregroundGroup(tty *os.File) int {
	group := 0
	conn, err := tty.SyscallConn()
	if err != nil {
		return 0
	}
	_ = conn.Control(func(fd uintptr) {
		if g, err := unix.IoctlGetInt(int(fd), unix.TIOCGPGRP); err == nil {
			group = g
		}
	})
	return group
}

// signalTerminal hangs up (or kills) the shell and whatever is in front of it.
func signalTerminal(tty *os.File, shell int, force bool) {
	sig := syscall.SIGHUP
	if force {
		sig = syscall.SIGKILL
	}
	if g := foregroundGroup(tty); g > 1 && g != shell {
		_ = syscall.Kill(-g, sig)
	}
	_ = syscall.Kill(-shell, sig)
}

// currentDir is the folder a process is in, or "".
func currentDir(pid int) string {
	if runtime.GOOS == "linux" {
		dir, _ := os.Readlink("/proc/" + strconv.Itoa(pid) + "/cwd")
		return dir
	}
	out, err := exec.Command("/usr/sbin/lsof", "-a", "-p", strconv.Itoa(pid), "-d", "cwd", "-Fn").Output()
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(out), "\n") {
		if dir, ok := strings.CutPrefix(line, "n/"); ok {
			return "/" + dir
		}
	}
	return ""
}
