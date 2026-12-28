# 3. The backend, file by file

All Go code lives in three places:

```
main.go          entry point: wires everything together and starts Wails
services/        the five services the frontend can call, plus shared state and events
internal/        small helper packages the services use (not visible to the frontend)
```

## `main.go`: the entry point

[main.go](../main.go) does four things, in order:

1. **Opens the store** (`store.Open`) at `<settings folder>/Diffscope/workspaces.json`, or in `$DIFFSCOPE_CONFIG_DIR` if that's set.
2. **Creates the shared `State`** and the five services, handing each one what it needs. This is "dependency injection" done by hand: no framework, just function arguments.
3. **Creates the Wails app** with `application.New`, listing the services. Wails inspects them, exposes their exported methods to the frontend, and calls their optional `ServiceStartup` / `ServiceShutdown` hooks.
4. **Opens a window** and calls `app.Run()`, which blocks until you quit.

The built frontend is embedded into the binary with `//go:embed all:frontend/dist`.

---

## `services/`: what the frontend can call

### `state.go`: shared state

`State` holds the open workspace, its repositories and each root's ignore rules. Every service gets a pointer to the same `State`. A `sync.RWMutex` protects it, because Wails may run several frontend calls at the same time on different goroutines.

Important pieces:

- **`State.set(ctx, ws)`** is called when a workspace opens. For each root it runs `git rev-parse --show-toplevel --absolute-git-dir` to find the repository (if any). Roots in the same repository are grouped into one `Repo`. If a root is a *sub-folder* of a repository, that sub-folder is recorded in `Repo.Scope`, so `git status` only reports changes inside your workspace.
- **`hashID(prefix, path)`** makes stable IDs: `r_…` for roots, `g_…` for repositories.
- **`labelRoots`** names roots after their folder. If two roots share a name (`work/api` and `personal/api`), it keeps adding parent folder names until every label is unique.

### `events.go`: event names and payloads

Declares the event names (`fs:changed`, …) and their payload structs, and registers them with `application.RegisterEvent` in `init()`. Registering lets `wails3 generate bindings` produce typed event payloads for TypeScript.

`Emitter` is just `func(name string, data any)`. In the real app it's `WailsEmitter`; in tests it's a recorder that stores events in a slice, so tests can check what was sent.

### `workspace.go`: WorkspaceService

Opens, switches, renames and deletes workspaces. Methods the frontend calls:

| Method | What it does |
|---|---|
| `Current()` | the open workspace, or null |
| `List()` | saved workspaces for "Recent workspaces", newest first, with missing folders flagged |
| `Open(id)` | switch to a saved workspace |
| `CreateFromPicker()` | native "choose folder" dialog → new workspace with that folder |
| `Create(folders)` | new workspace from a list of paths |
| `Close()` | back to the welcome screen |
| `Rename(id, name)` | empty name = go back to the automatic name (first folder's name) |
| `Delete(id)` | forget a saved workspace; **never touches folders** |
| `AddFolderFromPicker()`, `AddFolder(path)`, `RemoveFolder(rootId)` | change the open workspace's folders |
| `SaveUIState(ui)` | remember open tabs, scroll positions, sidebar tab and width |

Every change goes through the private `activate` function, which:

1. updates `lastOpened` and `lastWorkspaceId` in the store,
2. builds the `Workspace` (marking folders that no longer exist as `missing`, instead of failing),
3. calls `State.set` (git discovery),
4. tells the watcher to follow the new folders, and
5. emits `workspace:changed`.

`ServiceStartup` reopens the last workspace on launch. `ServiceShutdown` calls `store.Flush()`, so changes from the last second before quitting are saved.

### `files.go`: FileService

| Method | What it does |
|---|---|
| `ListDir(rootId, path, includeIgnored)` | one folder's contents: folders first, then files, A→Z, ignored entries hidden unless asked |
| `ReadFile(rootId, path)` | file content for the viewer |
| `ListAllFiles()` | every non-ignored file in every root, for Quick Open |

`ReadFile` reads **at most 10 MB + 1 byte**. If it got more, the file is cut at the last full line and marked `truncated`. If the first 8 KB contain a zero byte, it's marked `isBinary` and no content is sent. Text that isn't valid UTF-8 is decoded as Latin-1 (every byte becomes one character), so odd files still open.

`ListAllFiles` uses `git ls-files -c -o --exclude-standard` when the root is in a repository: git keeps an index of tracked files, so this takes milliseconds even for 100,000 files. Otherwise it walks the folder, skipping ignored ones.

### `git.go`: GitService

| Method | What it does |
|---|---|
| `Status()` | status of every repository in the workspace |
| `RepoStatus(repoId)` | status of one repository (used after a `git:changed` event) |
| `DiffPair(repoId, change, mode)` | the "before" and "after" text for the diff view |
| `Branches(repoId)` | branches, remote branches and tags, plus a suggested base (`origin/HEAD`, else `origin/main`, `origin/master`, `main`, `master`) |
| `Compare(repoId, base, includeUncommitted)` | files changed since this branch split off from `base` (`compare.go`) |
| `CompareDiffPair(repoId, base, change, includeUncommitted)` | the two versions of one file for a branch comparison |
| `Fetch(repoId)` | `git fetch` from the current branch's remote; the only write the app does |

**Status** runs:

```
git --literal-pathspecs status --porcelain=v2 -z --branch --untracked-files=all [-- <scope>...]
```

- `--porcelain=v2` is git's stable, machine-readable format.
- `-z` separates entries with zero bytes, so file names with spaces or even newlines are safe.

`ParseStatus` reads it line by line. Each changed file has a two-letter `XY` code: **X is the staged status, Y the unstaged status**, and `.` means unchanged. So `MM` appears in both lists, `M.` only under Staged and `.M` only under Changes. Each change is then matched to the root it lives in (`locate`), so clicking it can open the right file.

**Diffs** never parse `git diff` output. Instead we fetch the two complete versions of the file and let CodeMirror compute the differences:

| Mode | Left side | Right side |
|---|---|---|
| staged | `git cat-file --filters HEAD:<path>` (last commit) | `git cat-file --filters :<path>` (staged copy) |
| unstaged | `git cat-file --filters :<path>` (staged copy) | the file on disk |

**Branch comparisons** work like a GitHub pull request. `git merge-base <base> HEAD` finds the commit where the branch split off, and `git diff --name-status -z -M <merge-base> [HEAD]` lists what changed since (without `HEAD`, git compares with the working copy, so uncommitted edits count; `ls-files --others --exclude-standard` adds new untracked files). Commits that landed on the base after the split aren't your changes, so they don't appear. The base must be a full ref name (`refs/…`), so nothing from the UI can be read as a git option. For one file, the left side is `<merge-base>:<old path>` and the right side is the file on disk or `HEAD:<path>`.

**Fetch** runs `git fetch --quiet --no-recurse-submodules` with a 2-minute limit. Git can't ask for a password from inside the app, so a remote that needs one fails with git's own message. Linked worktrees of one repository share `origin/*`, so fetches are serialised per common git folder (`rev-parse --git-common-dir`); a second one waits, then runs. The watcher sees the updated refs in that folder and refreshes git status for every repository sharing it, so ahead/behind and any branch comparison update by themselves.

`--filters` applies the same conversions git uses when checking files out (such as line endings), so comparing with the file on disk is fair. Added files have an empty left side and deleted files an empty right side. A renamed file reads its left side from the old name. If git can't find a version (for example, a brand-new repository with no commits), that side is empty.

### `search.go` and `search_engines.go`: SearchService

| Method | What it does |
|---|---|
| `Start(query)` | starts a search and returns its ID immediately |
| `Cancel(id)` | stops it |
| `Engine()` | `"ripgrep"` or `"built-in"` |
| `FindDefinitions(name)` | go-to-definition fallback (`definitions.go`): searches for definition-like lines such as `func name`, `class Name`, `const name =`, at most 50 results |

How a search runs (`run` in `search.go`):

```
Start ─► cancel previous search ─► go run(...)
                                       │
          one goroutine per root ──────┤  each calls searchRipgrep or searchNative
                                       │  and pushes every match into a channel
                                       ▼
          collector loop: gather matches, send "search:results" every 50 ms
          or every 200 matches, then "search:done"
```

- **ripgrep** (`searchRipgrep`) runs `rg --json …` in the root and reads its output line by line. ripgrep already skips `.gitignore`d and binary files and is extremely fast.
- **Built-in fallback** (`searchNative`) walks the folder with our ignore matcher and checks files on 8 worker goroutines using Go's `regexp` package.
- A **cap of 20,000 matches** stops runaway searches (e.g. searching for `e`).
- Match columns are converted from **bytes** (Go's view of strings) to **UTF-16 code units** (JavaScript's view), so highlighting is correct even after emoji or accented letters. Very long lines are trimmed to about 300 characters around the match for the preview.

### `watcher.go`: WatcherService

Watches the workspace's folders and emits `fs:changed` / `git:changed`. It has a shared core and two backends, picked at compile time by **build tags** (a `//go:build darwin` line at the top of a file means "only compile this on macOS"):

| File | Used on | How it watches |
|---|---|---|
| `watcher.go` | everywhere | The shared core: works out which root and repository a changed path belongs to, drops ignored paths, and debounces. |
| `watcher_darwin.go` | macOS | [FSEvents](https://developer.apple.com/documentation/coreservices/file_system_events) via [`fsnotify/fsevents`](https://github.com/fsnotify/fsevents). One recursive stream covers every root and every repository's git folder, using a handful of file handles however big the folders are. |
| `watcher_fsnotify.go` | Linux, Windows | [fsnotify](https://github.com/fsnotify/fsnotify), which watches **one folder at a time**, so `addTree` adds a watch for every non-ignored folder, up to a budget of 8,000. Past that, a folder is watched once you expand it in the tree (`ExpandDir`; on macOS it does nothing). |

- Anything happening inside a repository's git folder (`git add`, commit, checkout) becomes `git:changed` for that repository. A linked worktree's git folder lives inside the main repository's (`.git/worktrees/<name>`), so the deepest match wins. New files in `.git/objects` alone are ignored: they never change status by themselves.
- **Attribute-only changes are ignored** (permissions, timestamps, extended attributes). On macOS even a read-only `git status` touches `.git/index` this way, and reacting to it once caused an endless `git status` loop (see [Bug 10](05-how-it-was-built.md#bug-10-git-status-several-times-a-second-while-idle)).
- FSEvents reports changes inside ignored folders too (`node_modules`, `.venv`), so those are dropped with the same `.gitignore` matcher before anything is queued.
- If macOS says it **lost events** (its queue overflowed), every folder of that root is reloaded and its repositories' status refreshed.
- The frontend also refreshes git status whenever the window regains focus.
- Changes are **debounced**: collected for 250 ms after the last one, then sent as one event. A `git checkout` touching 5,000 files produces one event, not 5,000.
- A changed `.gitignore` clears the cached ignore rules.

---

### `terminal.go`: TerminalService

Runs login shells for the terminal panel, each on its own pseudo-terminal (`terminal_unix.go`, using [creack/pty](https://github.com/creack/pty)).

- `Start(rootID, rel, cols, rows)` checks the folder with `pathguard`, like every other path. `Write`, `Resize`, `Busy` and `Close` do what they say; `Close` hangs up as closing a terminal window does, and forces it after a second.
- **Output is pulled.** The frontend keeps one `Poll` call open, which returns as soon as any terminal has printed something. That keeps the output in order and at the pace the page can draw it.
- **Unread output is capped** at 2 MB per terminal by dropping the oldest. The program isn't made to wait, because macOS suspends the page while the window is hidden and a long build has to carry on.
- `Reset` is called when the page loads: it ends terminals left over from before a reload.
- `FindFiles` turns paths printed by a program into files in the workspace, for clickable paths.
- **Not available** in server mode (it would be a remote shell) or on Windows: `terminal_off.go` is compiled instead. To try the panel in a browser on your own machine, build with `-tags server,terminal_in_server` and set `WAILS_SERVER_HOST=127.0.0.1`. Never ship such a build.

## `internal/`: helpers

| Package | Purpose |
|---|---|
| [`pathguard`](../internal/pathguard/pathguard.go) | `Resolve(root, rel)` joins a relative path onto a root and refuses anything that escapes it, including through symlinks. Every disk access goes through it. |
| [`ignore`](../internal/ignore/ignore.go) | `.gitignore` matching. Lazy: a folder's `.gitignore` is read the first time something inside it is checked, then cached. Pattern matching is done by go-git's `gitignore` package. |
| [`gitexec`](../internal/gitexec/gitexec.go) | Runs `git -C <dir> …` with a 30 s timeout, a 32 MB output cap, `GIT_OPTIONAL_LOCKS=0` (never take git's lock file, since we only read) and `LC_ALL=C` (untranslated output we can parse). **Refuses any sub-command not on the read-only allowlist**, plus `diff --output` and `--ext-diff`. `Fetch` is a separate function with fixed arguments and a 2-minute limit. |
| [`execpath`](../internal/execpath/execpath.go) | Finds `git` and `rg`. Apps launched from the Finder get a tiny `PATH` without Homebrew, so it also checks `/opt/homebrew/bin` and `/usr/local/bin`. |
| [`textutil`](../internal/textutil/textutil.go) | Binary detection, UTF-8 / Latin-1 decoding, line-ending detection, cutting text at a line boundary. |
| [`store`](../internal/store/store.go) | `workspaces.json`: load, debounced save (about 1 s after the last change), atomic write (write a temp file, then rename it over the old one), and a `.bak` backup if the file is corrupt, so the app always starts. |

## Tests

```bash
go test ./...
```

| File | What it checks |
|---|---|
| `internal/pathguard/pathguard_test.go` | `../` escapes, absolute paths, symlinks pointing outside, symlinks pointing inside |
| `internal/ignore/ignore_test.go` | nested `.gitignore`, negation (`!keep.log`), `.git/info/exclude`, roots inside a repository, folders outside git |
| `internal/store/store_test.go` | save and reload, debouncing, corrupt-file backup |
| `internal/textutil/textutil_test.go` | binary detection, decoding, line endings, truncation |
| `services/services_test.go` | status parsing from recorded git output; **a real temporary git repo** with staged, unstaged, renamed, deleted and untracked files, checking every diff side; ignore rules in the tree and Quick Open; two roots in one repo; labels, rename, missing folders, delete (and that folders survive); both search engines; UTF-16 columns; globs |
| `services/watcher_test.go` | the watcher's shared core, fed changes directly: attribute-only changes ignored, git-folder and file changes reported, new git objects and ignored folders dropped, the deepest git folder wins, lost events reload the whole root |
| `services/watcher_darwin_test.go` (macOS) | FSEvents flag mapping; a real stream seeing a file 11 folders deep behind 1,600 others; a commit visible only through a linked worktree's git folder |
| `services/watcher_fsnotify_test.go` (Linux, Windows) | `Chmod`-only events ignored; real git and file changes reported |
