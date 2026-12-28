//go:build windows || ios || android || (server && !terminal_in_server)

package services

import (
	"errors"
	"os"
	"os/exec"
)

const terminalsAvailable = false

func startShell(string, uint16, uint16) (*os.File, *exec.Cmd, error) {
	return nil, nil, errors.New("terminals aren't available here")
}
func resizeTTY(*os.File, uint16, uint16) error { return nil }
func foregroundGroup(*os.File) int             { return 0 }
func signalTerminal(_ *os.File, _ int, _ bool) {}
func currentDir(int) string                    { return "" }
