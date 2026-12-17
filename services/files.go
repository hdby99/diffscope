package services

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"diffscope/internal/gitexec"
	"diffscope/internal/pathguard"
	"diffscope/internal/textutil"
)

// MaxFileSize is the most of one file we send to the viewer (10 MB). Bigger
// files open truncated, with a notice.
const MaxFileSize = 10 << 20

// MaxQuickOpenFiles caps the Quick Open (Ctrl+P) file list.
const MaxQuickOpenFiles = 300_000

// FileService lists folders and reads files. It never writes anything.
type FileService struct {
	state *State
}

func NewFileService(state *State) *FileService { return &FileService{state: state} }

// Entry is one row in the file tree.
type Entry struct {
	Name    string `json:"name"`
	Path    string `json:"path"` // relative to its root, forward slashes
	IsDir   bool   `json:"isDir"`
	Size    int64  `json:"size"`
	Ignored bool   `json:"ignored"`
}

// FileContent is what the code viewer shows.
type FileContent struct {
	RootID      string `json:"rootId"`
	Path        string `json:"path"`
	Content     string `json:"content"`
	IsBinary    bool   `json:"isBinary"`
	Truncated   bool   `json:"truncated"`
	NotUTF8     bool   `json:"notUtf8"`
	Size        int64  `json:"size"`
	EOL         string `json:"eol"`
	ModUnixNano int64  `json:"modUnixNano"`
}

// FileRef identifies a file: root ID + path inside that root.
type FileRef struct {
	RootID string `json:"rootId"`
	Path   string `json:"path"`
}

// ListDir lists one folder: sub-folders first, then files, alphabetically.
// Ignored entries are left out unless includeIgnored is true.
func (f *FileService) ListDir(rootID, rel string, includeIgnored bool) ([]Entry, error) {
	root, ok := f.state.Root(rootID)
	if !ok {
		return nil, errors.New("unknown folder")
	}
	abs, err := pathguard.Resolve(root.Path, rel)
	if err != nil {
		return nil, err
	}
	items, err := os.ReadDir(abs)
	if err != nil {
		return nil, err
	}
	m := f.state.Matcher(rootID)
	out := make([]Entry, 0, len(items))
	for _, it := range items {
		childRel := it.Name()
		if rel != "" {
			childRel = rel + "/" + it.Name()
		}
		isDir := it.IsDir()
		if it.Type()&fs.ModeSymlink != 0 { // a link: show it as what it points to
			if st, err := os.Stat(filepath.Join(abs, it.Name())); err == nil {
				isDir = st.IsDir()
			}
		}
		ignored := m != nil && m.Ignored(childRel, isDir)
		if it.Name() == ".git" || (ignored && !includeIgnored) {
			continue
		}
		e := Entry{Name: it.Name(), Path: childRel, IsDir: isDir, Ignored: ignored}
		if !isDir {
			if info, err := it.Info(); err == nil {
				e.Size = info.Size()
			}
		}
		out = append(out, e)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].IsDir != out[j].IsDir {
			return out[i].IsDir
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out, nil
}

// ReadFile reads a file for the viewer.
func (f *FileService) ReadFile(rootID, rel string) (*FileContent, error) {
	root, ok := f.state.Root(rootID)
	if !ok {
		return nil, errors.New("unknown folder")
	}
	abs, err := pathguard.Resolve(root.Path, rel)
	if err != nil {
		return nil, err
	}
	fh, err := os.Open(abs)
	if err != nil {
		return nil, err
	}
	defer fh.Close()
	info, err := fh.Stat()
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, errors.New("that's a folder")
	}
	data, err := io.ReadAll(io.LimitReader(fh, MaxFileSize+1))
	if err != nil {
		return nil, err
	}
	out := &FileContent{RootID: rootID, Path: rel, Size: info.Size(), ModUnixNano: info.ModTime().UnixNano()}
	if textutil.IsBinary(data) {
		out.IsBinary = true
		return out, nil
	}
	if len(data) > MaxFileSize {
		data = textutil.TruncateAtLine(data, MaxFileSize)
		out.Truncated = true
	}
	text, ok := textutil.Decode(data)
	out.Content, out.NotUTF8, out.EOL = text, !ok, textutil.EOL(text)
	return out, nil
}

// ListAllFiles returns every non-ignored file in every root, for Quick Open.
// Inside a git repo we ask git (very fast); otherwise we walk the folders.
func (f *FileService) ListAllFiles() ([]FileRef, error) {
	var out []FileRef
	for _, root := range f.state.Roots() {
		if len(out) >= MaxQuickOpenFiles {
			break
		}
		paths, err := f.listRoot(root)
		if err != nil {
			continue
		}
		for _, p := range paths {
			out = append(out, FileRef{RootID: root.ID, Path: p})
			if len(out) >= MaxQuickOpenFiles {
				break
			}
		}
	}
	return out, nil
}

// ListProjectFiles returns the non-ignored files in one folder of a root (""
// for the whole root), as paths relative to the root. The symbol index uses
// it to index one project, such as one worktree, at a time. Inside a git
// checkout git lists them (fast); otherwise the folder is walked.
func (f *FileService) ListProjectFiles(rootID, dir string) ([]string, error) {
	root, ok := f.state.Root(rootID)
	if !ok {
		return nil, errors.New("unknown folder")
	}
	dir = strings.Trim(dir, "/")
	abs, err := pathguard.Resolve(root.Path, dir)
	if err != nil {
		return nil, err
	}
	prefix := ""
	if dir != "" {
		prefix = dir + "/"
	}
	out, err := gitexec.Run(context.Background(), abs,
		"ls-files", "-z", "-c", "-o", "--exclude-standard", "--deduplicate")
	if err == nil {
		var paths []string
		for _, p := range strings.Split(string(out), "\x00") {
			if p != "" {
				paths = append(paths, prefix+p)
				if len(paths) >= MaxQuickOpenFiles {
					break
				}
			}
		}
		return paths, nil
	}
	return f.walk(root, abs), nil
}

func (f *FileService) listRoot(root Root) ([]string, error) {
	if root.RepoID != "" {
		// -c: tracked files, -o: untracked files, --exclude-standard: honour
		// .gitignore. Run from the root, paths come back relative to it.
		out, err := gitexec.Run(context.Background(), root.Path,
			"ls-files", "-z", "-c", "-o", "--exclude-standard", "--deduplicate")
		if err == nil {
			var paths []string
			for _, p := range strings.Split(string(out), "\x00") {
				if p != "" {
					paths = append(paths, p)
				}
			}
			return paths, nil
		}
	}
	return f.walk(root, root.Path), nil
}

// walk lists the non-ignored files under abs (a folder inside root), as paths
// relative to the root.
func (f *FileService) walk(root Root, abs string) []string {
	m := f.state.Matcher(root.ID)
	var paths []string
	_ = filepath.WalkDir(abs, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil // unreadable folder: skip it, keep going
		}
		rel := pathguard.ToSlashRel(root.Path, p)
		if rel == "" {
			return nil
		}
		if m != nil && m.Ignored(rel, d.IsDir()) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if !d.IsDir() {
			paths = append(paths, rel)
			if len(paths) >= MaxQuickOpenFiles {
				return filepath.SkipAll
			}
		}
		return nil
	})
	return paths
}
