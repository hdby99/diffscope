# Diffscope

A **read-only** desktop code viewer for your local folders. Browse a file tree, read code with syntax highlighting, search across everything, and review your uncommitted git changes side by side. Nothing in the app can modify your files or your repositories.

Built with **Go** (backend) + **Svelte** (frontend) using **[Wails v3](https://v3.wails.io)**, which turns the two into one small native app (about 12 MB on macOS). It's designed to feel like a Mac app: a translucent sidebar, your System Settings accent colour, native scrollbars and an Xcode-style dark code theme.

## Features

| | |
|---|---|
| **Workspaces** | A workspace holds one or more folders. It saves itself automatically (open tabs, scroll positions, sidebar) and reopens on launch. Switch with <kbd>Ctrl</kbd>+<kbd>R</kbd>. |
| **File tree** | Folders load when you expand them, and only visible rows are drawn, so huge repos stay fast. Respects `.gitignore` (the eye button shows ignored files). Changed files are coloured. |
| **Code viewer** | CodeMirror 6, read-only: syntax highlighting for 100+ languages, folding, find in file (<kbd>⌘F</kbd>), go to line (<kbd>⌘G</kbd>). |
| **Search** | Searches every folder in the workspace, with regex / match case / whole word toggles, include and exclude globs, and a per-folder filter. Uses [ripgrep](https://github.com/BurntSushi/ripgrep) when installed, with a built-in fallback. |
| **Changes** | Uncommitted changes per repository, split into **Staged** and **Changes** (unstaged). Click a file for a side-by-side diff. |
| **Quick Open** | <kbd>⌘P</kbd> to jump to any file by typing part of its name. |
| **Live refresh** | Edit files elsewhere or run `git add` in a terminal and the tree, open files and Changes panel update by themselves. |

## Quick start

**You need:** Go 1.23+, Node.js 20+, git. Optional but recommended for faster search: `brew install ripgrep`.

```bash
# 1. Install the Wails command-line tool (once)
go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0

# 2. Run in development mode (hot-reloads the frontend when you edit it)
wails3 dev

# 3. Build a real app
wails3 task package        # -> bin/diffscope.app on macOS
```

If `wails3` isn't found, add Go's bin folder to your PATH: `export PATH="$HOME/go/bin:$PATH"`.

## Keyboard shortcuts

On Windows and Linux use <kbd>Ctrl</kbd> where this says <kbd>⌘</kbd>.

| Shortcut | Action |
|---|---|
| <kbd>⌘P</kbd> | Go to file |
| <kbd>⌘⇧F</kbd> / <kbd>⌘⇧E</kbd> / <kbd>⌘⇧G</kbd> | Search / Explorer / Changes |
| <kbd>Ctrl</kbd>+<kbd>R</kbd> | Switch workspace |
| <kbd>⌘F</kbd>, <kbd>⌘G</kbd> | Find in file, go to line |
| <kbd>⌘W</kbd>, <kbd>Ctrl</kbd>+<kbd>Tab</kbd> | Close tab, next tab |
| <kbd>Alt</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> | Previous / next change in a diff |
| Arrow keys, <kbd>Enter</kbd> | Move around the file tree, open |

Single-clicking a file opens a *preview* tab (in italics) that the next single-click replaces. Double-click to keep it open.

## Where your data is stored

Saved workspaces live in one JSON file, written about a second after each change:

- macOS: `~/Library/Application Support/Diffscope/workspaces.json`
- Linux: `~/.config/Diffscope/workspaces.json`
- Windows: `%AppData%\Diffscope\workspaces.json`

Set `DIFFSCOPE_CONFIG_DIR=/some/folder` to use a different folder (handy for testing).

## Documentation

The `docs/` folder explains how the app works and how it was built. **No Go experience is assumed.**

1. [Architecture](docs/01-architecture.md): the big picture and how the pieces talk to each other
2. [Go for JavaScript/TypeScript developers](docs/02-go-primer.md): just enough Go to read this code
3. [The backend, file by file](docs/03-backend.md)
4. [The frontend, file by file](docs/04-frontend.md)
5. [How it was built, step by step](docs/05-how-it-was-built.md): decisions, and bugs found along the way
6. [Development guide](docs/06-development.md): running, testing, and a walkthrough of adding a feature

## License

[MIT](LICENSE): free to use, modify and share, including commercially, as long as the copyright notice is kept.
