# Diffscope

A **read-only** desktop code viewer for your local folders. Browse a file tree, read code with syntax highlighting, search across everything, and review your uncommitted changes, or everything your branch changed, side by side. Nothing in the app can change your files, your branches or what you've staged. The one thing it writes to a repository is **Fetch**, which only downloads new commits and updates `origin/*`.

![Diffscope showing a side-by-side diff of an unstaged change, with the Changes panel listing staged and unstaged files](docs/screenshots/02-diff.png)

**[Download the latest release](https://github.com/hdby99/diffscope/releases/latest)** (macOS 12+, Apple Silicon and Intel)

Or install with Homebrew:

```bash
brew install --cask hdby99/tap/diffscope
```

Built with **Go** (backend) + **Svelte** (frontend) using **[Wails v3](https://v3.wails.io)**, which turns the two into one small native app (about a 9 MB download on macOS, 22 MB installed, covering both Apple Silicon and Intel). It's designed to feel like a Mac app: a translucent sidebar, your System Settings accent colour, native scrollbars and an Xcode-style dark code theme.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/01-code.png" alt="Code view with the file tree; changed files are marked in orange"><br><sub><b>Read code</b>: file tree with git status, Xcode-style highlighting</sub></td>
    <td width="50%"><img src="docs/screenshots/03-search.png" alt="Search results grouped by file, with the match highlighted in the editor"><br><sub><b>Search everything</b>: results stream in, grouped by file</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/04-quick-open.png" alt="Quick Open panel fuzzy-matching file names"><br><sub><b>Quick Open</b> (⌘P): jump to any file by typing part of its name</sub></td>
    <td width="50%" align="center"><img src="docs/screenshots/05-welcome.png" alt="Welcome screen with the Diffscope icon, tagline and Open Folder button" width="80%"><br><sub><b>Welcome screen</b>: open a folder or a recent workspace</sub></td>
  </tr>
</table>

## Features

| | |
|---|---|
| **Workspaces** | A workspace holds one or more folders. It saves itself automatically (open tabs, scroll positions, sidebar) and reopens on launch. Switch with <kbd>Ctrl</kbd>+<kbd>R</kbd>. |
| **File tree** | Folders load when you expand them, and only visible rows are drawn, so huge repos stay fast. Respects `.gitignore` (the eye button shows ignored files). Changed files are coloured. |
| **Code viewer** | CodeMirror 6, read-only: syntax highlighting for 100+ languages, folding, find in file (<kbd>⌘F</kbd>), go to line (<kbd>⌘G</kbd>). |
| **Search** | Searches every folder in the workspace, with regex / match case / whole word toggles, include and exclude globs, and a per-folder filter. Uses [ripgrep](https://github.com/BurntSushi/ripgrep) when installed, with a built-in fallback. |
| **Changes** | Uncommitted changes per repository, split into **Staged** and **Changes** (unstaged). Click a file for a side-by-side diff. |
| **Branch diff** | Switch the Changes panel to **Branch** to see everything your branch changed since it split off from another branch (`origin/main` by default), like a pull request. Pick any branch or tag to compare with, and choose whether uncommitted work counts. |
| **Fetch** | The ↓ button on a repository's row in the Changes panel (shown when you point at the row) runs `git fetch`, so `origin/main` and the ↑ ↓ ahead/behind counts are current. Your files and local branches aren't touched. |
| **Quick Open** | <kbd>⌘P</kbd> to jump to any file by typing part of its name. |
| **Go to definition** | <kbd>⌘</kbd>-click a name, or press <kbd>F12</kbd>, to jump to where it's defined, in any highlighted language. Several matches open a picker. |
| **Back / forward** | <kbd>⌘[</kbd> and <kbd>⌘]</kbd> (or the ‹ › buttons) step through the files and diffs you've viewed, restoring the cursor and scroll position. |
| **Themes** | Six dark themes: Native Mac (default), Graphite, GitHub Dark, Catppuccin Mocha, Tokyo Night and Rosé Pine. Click the theme name in the status bar. |
| **Updates** | Checks GitHub for a new version on launch and once a day, and installs it when you ask. Only releases signed with Diffscope's key are accepted. That check is the only time the app goes online on its own, and you can turn it off (click the version number at the bottom). |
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
| <kbd>⌘[</kbd> / <kbd>⌘]</kbd> | Go back / forward (also the mouse's back and forward buttons) |
| <kbd>⌘</kbd>-click or <kbd>F12</kbd> | Go to definition |
| <kbd>Ctrl</kbd>+<kbd>-</kbd> | Return from the last go-to-definition jump |
| Arrow keys, <kbd>Enter</kbd> | Move around the file tree, open |

Every file or diff you open gets its own tab and stays open until you close it.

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

File-type icons are from [Seti-UI](https://github.com/jesseweed/seti-ui) (MIT, © Jesse Weed), the default icon theme of VS Code; see [their licence](frontend/src/lib/seti/LICENSE).
