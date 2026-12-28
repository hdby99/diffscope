# Diffscope

A **read-only** desktop code viewer for your local folders. Browse a file tree, read code with syntax highlighting, search across everything, and review your uncommitted changes, or everything your branch changed, side by side. The viewer can't change your files, your branches or what you've staged. The one thing it writes to a repository is **Fetch**, which only downloads new commits and updates `origin/*`. When you do want to run something, there's a **terminal** panel; commands you type there can change files, as in any terminal.

![Diffscope showing a side-by-side diff of an unstaged change, with the Changes panel listing staged and unstaged files](docs/screenshots/02-diff.png)

## Install

```bash
brew install --cask hdby99/tap/diffscope
```

Or **[download the latest release](https://github.com/hdby99/diffscope/releases/latest)**, unzip it and drag Diffscope into Applications. macOS 12 or later, Apple Silicon and Intel (about an 11 MB download, 14 MB installed). It needs `git` (`xcode-select --install`).

> **First launch from the download:** the app isn't notarized by Apple yet, so macOS blocks it once. Right-click **Diffscope** → **Open** → **Open** (or **System Settings → Privacy & Security → Open Anyway**). Installing with Homebrew skips this. After that, the app tells you when a new version is out and can update itself.

## What makes it different

- **Read-only by design.** Browsing, searching and reviewing never change your files, branches or staging area. The one write is **Fetch**. The terminal is separate: nothing runs in it until you open one and type.
- **Go to definition that follows imports and stays in your worktree.** ⌘-click a name and it opens the file the name is imported from, in JavaScript, TypeScript and Python, not just a function with a similar name. In a folder holding several worktrees of one repository, it never jumps into a sibling worktree's copy.
- **Branch diff.** See everything your branch changed since it split off `origin/main`, like a pull request, without leaving the app.

Built with **Go** (backend) + **Svelte** (frontend) using **[Wails v3](https://v3.wails.io)**, which turns the two into one small native app covering both Apple Silicon and Intel. It's designed to feel like a Mac app: a translucent sidebar, your System Settings accent colour, native scrollbars and an Xcode-style dark code theme.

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
| **Code viewer** | CodeMirror 6, read-only: syntax highlighting for 100+ languages, folding, find in file (<kbd>⌘F</kbd>), go to line (<kbd>⌘G</kbd>). Markdown files have a Source / Preview switch. |
| **Search** | Searches every folder in the workspace, with regex / match case / whole word toggles, include and exclude globs, and a per-folder filter. Uses [ripgrep](https://github.com/BurntSushi/ripgrep) when installed, with a built-in fallback. |
| **Changes** | Uncommitted changes per repository, split into **Staged** and **Changes** (unstaged). Click a file for a side-by-side diff. |
| **Branch diff** | Switch the Changes panel to **Branch** to see everything your branch changed since it split off from another branch (`origin/main` by default), like a pull request. Pick any branch or tag to compare with, and choose whether uncommitted work counts. |
| **Fetch** | The ↓ button on a repository's row in the Changes panel (shown when you point at the row) runs `git fetch`, so `origin/main` and the ↑ ↓ ahead/behind counts are current. Your files and local branches aren't touched. |
| **Quick Open** | <kbd>⌘P</kbd> to jump to any file by typing part of its name. |
| **Go to definition** | <kbd>⌘</kbd>-click a name, or press <kbd>F12</kbd>, to jump to where it's defined. Names that the file imports (`import`, `require`, Python `from … import`, including re-exports and relative imports) open the file they come from; anything else is looked up in an index of the project and then by text search, in any highlighted language. Each git checkout (worktree) is indexed on its own, and definitions are never taken from a sibling worktree. Several matches open a picker. |
| **Back / forward** | <kbd>⌘[</kbd> and <kbd>⌘]</kbd> (or the ‹ › buttons) step through the files and diffs you've viewed, restoring the cursor and scroll position. |
| **Terminals** | Open as many as you need in a panel at the bottom (<kbd>Ctrl</kbd>+<kbd>`</kbd>) and switch between their tabs; a dot marks the ones with new output. A new terminal starts in the repository or worktree of the file you're viewing, or use the terminal button on a folder or repository row. They run your own login shell and keep running while the panel is hidden or you're in another workspace, until you quit the app. <kbd>⌘</kbd>-click a path like `src/app.ts:12` in the output to open it in the viewer. |
| **Themes** | Six dark themes: Native Mac (default), Graphite, GitHub Dark, Catppuccin Mocha, Tokyo Night and Rosé Pine. Click the theme name in the status bar. |
| **Updates** | Checks GitHub for a new version on launch and once a day, and installs it when you ask. Only releases signed with Diffscope's key are accepted. That check is the only time the app goes online on its own, and you can turn it off (click the version number at the bottom). |
| **Live refresh** | Edit files elsewhere or run `git add` in a terminal and the tree, open files and Changes panel update by themselves. |

## Keyboard shortcuts

Released builds are macOS only. The code uses <kbd>Ctrl</kbd> where this says <kbd>⌘</kbd> on other platforms, but they aren't built or tested.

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
| <kbd>Ctrl</kbd>+<kbd>`</kbd> / <kbd>Ctrl</kbd>+<kbd>⇧</kbd>+<kbd>`</kbd> | Show or hide the terminals / new terminal |
| Arrow keys, <kbd>Enter</kbd> | Move around the file tree, open |

While the keyboard is in a terminal, <kbd>Ctrl</kbd> combinations go to the shell, except these, and the other <kbd>⌘</kbd> shortcuts still work:

| Shortcut | Action |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>Tab</kbd> / <kbd>Ctrl</kbd>+<kbd>⇧</kbd>+<kbd>Tab</kbd>, or <kbd>⌘⇧]</kbd> / <kbd>⌘⇧[</kbd> | Next / previous terminal |
| <kbd>⌘1</kbd> to <kbd>⌘9</kbd> | Go to that terminal |
| <kbd>⌘T</kbd> / <kbd>⌘W</kbd> | New terminal in the same folder / close this one |
| <kbd>⌘F</kbd> / <kbd>⌘K</kbd> | Find in the output / clear it |

Every file or diff you open gets its own tab and stays open until you close it.

## Build from source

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

## Where your data is stored

Saved workspaces live in one JSON file, written about a second after each change:

- macOS: `~/Library/Application Support/Diffscope/workspaces.json`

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
