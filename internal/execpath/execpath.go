// Package execpath finds command-line programs such as git and rg.
//
// When you start a Mac app by double-clicking it (instead of from a terminal),
// it gets a very short PATH that does not include Homebrew's folders. So we
// look in the usual install locations as well as PATH.
package execpath

import (
	"os"
	"os/exec"
	"path/filepath"
	"sync"
)

var extraDirs = []string{"/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"}

var (
	mu    sync.Mutex
	cache = map[string]string{}
)

// Find returns the full path of a program, or an error if it isn't installed.
func Find(name string) (string, error) {
	mu.Lock()
	defer mu.Unlock()
	if p, ok := cache[name]; ok {
		return p, nil
	}
	p, err := exec.LookPath(name)
	if err != nil {
		for _, dir := range extraDirs {
			candidate := filepath.Join(dir, name)
			if st, statErr := os.Stat(candidate); statErr == nil && !st.IsDir() && st.Mode()&0o111 != 0 {
				p, err = candidate, nil
				break
			}
		}
	}
	if err != nil {
		return "", err
	}
	cache[name] = p
	return p, nil
}
