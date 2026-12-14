# 5. How it was built, step by step

This is the build in the order it actually happened, including the decisions and the bugs caught along the way. Follow it to rebuild the app from scratch, or to understand why the code looks the way it does.

## Step 0: decisions made before writing code

| Question | Decision | Why |
|---|---|---|
| Desktop framework | **Wails v3** (3.1) | Uses the system web view: a ~22 MB universal app (~9 MB download) instead of Electron's ~150 MB. v3 was stable at the time, and v2 is in maintenance mode. |
| Frontend | **Svelte 5 + TypeScript** | Small, fast, little boilerplate, and has an official Wails template. |
| Code viewer | **CodeMirror 6** | Lighter than Monaco (VS Code's editor), only renders visible lines, works well in Safari's engine, and has an official side-by-side diff view (`@codemirror/merge`). |
| Git | **Call the `git` program** | Faster and more complete than a Go re-implementation, and gives exactly what you'd see in a terminal. |
| Search | **ripgrep, with a Go fallback** | ripgrep is the fastest common text-search tool and already understands `.gitignore`. |
| Diffs | **Two full texts, not `git diff` output** | Fetch "before" and "after", let CodeMirror compute the diff. Simpler and gives a better side-by-side view. |
| Workspaces | **Multi-folder, auto-saved to one JSON file** | No "Save workspace" button and no workspace files to manage. |

## Step 1: tools and scaffold

```bash
go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0   # the Wails CLI
wails3 doctor                                               # checks your system
wails3 init -n diffscope -t svelte                           # Svelte + TypeScript template
```

The template gives you `main.go`, a demo `GreetService`, a Svelte app, and `build/` (platform build scripts, icons, Info.plist). Then:

- deleted the demo service and template images,
- renamed the Go module from `changeme` to `diffscope` in `go.mod`,
- added libraries:

```bash
go get github.com/fsnotify/fsnotify github.com/go-git/go-git/v5   # file watching, .gitignore matching
cd frontend && npm install @codemirror/{state,view,language,language-data,search,commands,merge,theme-one-dark} fuzzysort
```

> The template's `go.mod` says `go 1.26.0`. With an older Go installed, Go downloads the right toolchain automatically the first time you build (this is Go's "toolchain" feature).

## Step 2: helper packages first, with tests

Small packages with no Wails dependency, each tested on its own: `pathguard`, `ignore`, `gitexec`, `execpath`, `textutil`, `store`. Building them first meant the services could be written against code that already worked.

### Bug 1: a symlink escape the test caught

The first version of `pathguard.Resolve` resolved symlinks only when the path existed. The test case `escape/file` (where `escape` is a symlink to a folder *outside* the root, and `file` doesn't exist) passed the check, because "doesn't exist" skipped the symlink resolution.

**Fix:** if the path doesn't exist, walk up to the nearest parent that does and check *that* one. A test written before the bug had any consequences found it.

## Step 3: the services

Written in this order, each building on the previous: `state.go` → `events.go` → `workspace.go` → `files.go` → `git.go` → `search.go` / `search_engines.go` → `watcher.go` → `main.go`.

Then `services_test.go`, which builds a **real git repository in a temporary folder** containing one of each kind of change (staged, unstaged on top of staged, staged rename, deletion, untracked, ignored folder) and checks every status letter and both sides of every diff against real git. It passed first time, which was a good sign that the porcelain-v2 parsing was right.

## Step 4: generating the TypeScript bindings

```bash
wails3 generate bindings -clean=true -ts
```

This reads the Go services and writes `frontend/bindings/`: one `.ts` file per service, `models.ts` with a class per Go struct, and `events/` with typed event names. **Never edit these by hand.** Change the Go code and regenerate.

### Bug 2: a binding that shouldn't exist

The generator printed a warning: `function types are not supported by encoding/json`. The workspace service had an exported method `OnChange(fn func(*Workspace))` (used in `main.go` to connect the watcher), and the watcher had an exported `Restart`. Because they were exported, **Wails exposed them to the frontend**, where they make no sense and could be misused.

**Fix:** made them unexported (`restart`) and passed the watcher into `NewWorkspaceService` instead. Lesson: **on a Wails service, "exported" means "callable from the UI"**, so keep internal plumbing lowercase.

## Step 5: frontend stores, then components

Stores first (`workspace`, `layout`, `tree`, `git`, `editor`, `search`), then `VirtualList`, then the panels and viewers, and finally `App.svelte` to connect events and auto-save.

### Bug 3: search results arriving before the search ID

`SearchService.Start` returns the search ID, but the first `search:results` events can arrive *before* that return value reaches the frontend: fast searches finish in a few milliseconds. The store ignored results whose ID it didn't know yet, so fast searches could show nothing.

**Fix:** while waiting for `Start` to return, results for unknown IDs are held in a small map. Once the ID is known, held results for it are applied and the rest are dropped.

### Bug 4: an effect that would reload on every scroll

`CodeViewer`'s `$effect` called `load()`, and `load()` read `tab.scrollTop` before its first `await`. In Svelte 5, an effect depends on *every reactive value read while it runs*, so scrolling (which updates `tab.scrollTop`) would have reloaded the file on every scroll event.

**Fix:** the effect reads only what should trigger a reload (`tab.id` and the file's version counter) and runs `load()` inside `untrack(...)`. Same fix in `DiffViewer`.

### Bug 5: Quick Open's highlighted path

fuzzysort returns the match with `<b>…</b>` around matched letters. The first version split that HTML at the last `/` to show only the folder part, but `</b>` contains a `/`. **Fix:** show the whole highlighted path.

`svelte-check` (TypeScript + Svelte checks) was run until it reported 0 errors and 0 warnings.

### Bug 6: an empty list arrives as `null`

In Go, an empty slice that was never filled is `nil`, and Go's JSON encoder turns `nil` into `null`, not `[]`. A workspace whose folders had all been removed would have sent `roots: null`, and Quick Open (`workspace.current?.roots.length`) would have crashed. This showed up when packaging regenerated the bindings with the accurate type `Root[] | null` and `svelte-check` flagged two places.

**Fix:** the backend always starts `Roots` as an empty slice (`[]Root{}`), and the frontend reads nullable lists defensively (`roots?.length`, `?? []`).

## Step 6: big repositories and the macOS file watcher

fsnotify on macOS uses *kqueue*, which opens a file handle for **every file** in every watched folder. Watching a large repo recursively would run out of handles. The design that came out of this:

- watch folders recursively only up to a budget (1,500 on macOS),
- beyond that, watch folders as you expand them (`WatcherService.ExpandDir`),
- always watch each repository's `.git` folder,
- refresh git status when the window regains focus.

This was replaced in v0.3.2 by FSEvents (see [Step 14](#step-14-fsevents-instead-of-kqueue-on-macos-v032)).

## Step 7: testing the real UI

To test the actual UI against the real Go backend without clicking through a native window, the app was built in Wails **server mode**, where the same app runs as a local web server:

```bash
wails3 task build:server DEV=true
DIFFSCOPE_CONFIG_DIR=/tmp/cv-test WAILS_SERVER_PORT=8765 WAILS_SERVER_HOST=127.0.0.1 ./bin/diffscope-server
# open http://127.0.0.1:8765
```

`DIFFSCOPE_CONFIG_DIR` was added for this, so testing never touches your real saved workspaces. A test workspace held a demo repository with every kind of change, the Diffscope source folder (not a git repo) and a folder that doesn't exist. Checked by hand in the browser:

- the tree shows two roots, hides `.gitignore`d folders, colours changed files, and shows the missing folder struck through with **Remove**,
- typing into the viewer does nothing (read-only),
- the Changes panel matches `git status` exactly, and both staged and unstaged diffs of the same file show the right halves,
- search results jump to the exact line and column,
- appending to a file and running `git add` in a terminal updated the open file, the tree and the Changes panel within a second, with no clicks,
- Quick Open fuzzy-matching, switching workspaces and back (tabs, active file and sidebar tab restored), scroll position kept across tab switches and saved to disk, and removing the missing folder,
- no errors in the browser console.

The machine used had no system ripgrep, so the UI test exercised the built-in search. The ripgrep path was tested separately by running `go test` with a ripgrep binary on `PATH`.

## Step 8: packaging

```bash
wails3 task package     # builds the frontend, compiles Go, makes bin/diffscope.app and code-signs it ad hoc
```

The result is a ~12 MB `diffscope.app`.

## Step 9: the "Native Mac" redesign

The first version looked like a generic dark web app (One Dark colours, a stock blue accent, uppercase section labels). The redesign aimed at "feels like Finder/Xcode":

- **Window:** real macOS vibrancy and forced dark appearance (`main.go`); the sidebar is transparent inside the app so the frosted glass shows through.
- **Tokens:** everything rebuilt on macOS system colours, with the accent following System Settings (`-apple-system-control-accent`).
- **Controls:** a segmented control instead of icon tabs, inset rounded rows with focus-aware accent selection, Safari-style tabs living in the title-bar row, title-case labels, arrow cursor everywhere, native overlay scrollbars.
- **Code:** an Xcode-inspired syntax theme replacing One Dark (the `@codemirror/theme-one-dark` package was removed).
- **Overlays:** Spotlight-style frosted panels; a Welcome screen laid out like Xcode's welcome window.

### Bug 7: a class-name collision

Adding a global `.row` style (for sidebar rows) silently broke every list: `VirtualList` used `class="row"` for its own absolutely-positioned wrappers, and Svelte's scoped styles don't stop a *global* class from applying too. Each wrapper became a flex box that shrank to its contents, so names were truncated with space to spare. **Fix:** renamed the internal class to `vrow`. Lesson: give global utility classes and component-internal classes distinct names.

### Bug 8: the whole gutter coloured red/green

`@codemirror/merge` puts the class `cm-changeGutter` on the *gutter column* and `cm-changedLineGutter` on each *changed line's marker*. Styling the first coloured the entire gutter. Fixed by styling the second.

## Step 10: renaming to Diffscope

The app started as "CodeView" and was renamed to **Diffscope** (a scope for reading code and diffs):

- `build/config.yml` got the real product name, identifier (`app.diffscope.Diffscope`) and description, and `wails3 task common:update:build-assets` regenerated the macOS/Windows/Linux metadata from it. `APP_NAME` in `Taskfile.yml` sets the binary name.
- The Go module became `diffscope` (every `import "codeview/..."` changed), so the generated bindings moved to `frontend/bindings/diffscope/`.
- The settings folder name comes from the app name, so it changed too. To keep your saved workspaces, `main.go` calls `store.CopyIfMissing`: on first launch it copies `CodeView/workspaces.json` to `Diffscope/workspaces.json`, never overwrites an existing file, and leaves the old one as a backup.
- The home screen got a tagline ("Read your code. Review your changes."), three feature highlights and a read-only note.

## Step 11: the app icon

The icon shows the app's core idea: a side-by-side diff (removed rows in red on the left, added rows in green on the right) with a metal magnifying lens over the changes. The lens really magnifies: the same drawing is reused inside it at 1.5× scale.

- It's drawn as SVG on Apple's 1024 px icon grid: an 824 px body with a soft shadow. The body is a true superellipse ("squircle") computed in code, not a rounded rectangle, which is what makes macOS icons look the way they do.
- Source: [`build/appicon-src/make.js`](../build/appicon-src/make.js) generates [`appicon.svg`](../build/appicon-src/appicon.svg) and renders `build/appicon.png` with [sharp](https://sharp.pixelplumbing.com/).
- `wails3 task common:generate:icons` turns `appicon.png` into `darwin/icons.icns` (macOS) and `windows/icon.ico`.
- The template's Wails logo (`build/appicon.icon` and `build/darwin/Assets.car`, which macOS prefers over the `.icns`) was deleted, and `CFBundleIconName` was removed from `Info.plist`, so the new `.icns` is used.
- The same image, at 256 px, is used on the Welcome screen and as the favicon (`frontend/public/appicon.png`).

Checked at 1024, 128, 64 and 32 px: the lens and the red/green rows still read at Finder-list size. (A film-grain filter to hide gradient banding was tried and dropped: the renderer drew it as a solid black canvas.)

## Step 12: diff scrolling, new files, icons (v0.2.0)

### Bug 9: the diff jumped up and down while scrolling

Reported from real use. Diagnosed with a script that scrolls a diff with the mouse wheel in headless Chrome and records the scroll position after every step:

1. The jumps happened **without** any git activity, so background reloads weren't the main cause.
2. The scroll position fell back exactly when the page height changed: one side of the diff kept switching between its real height and a much smaller one (about 14 px per line instead of 20, which is CodeMirror's built-in default).
3. `@codemirror/merge` keeps the two sides aligned with spacer blocks sized from each side's *estimated* line heights. Bisecting the editor theme showed the trigger: any line height taller than CodeMirror's default (we used 1.6) made those estimates drift, so the spacers, and the page height, kept changing as you scrolled.

**Fix:** diffs use CodeMirror's default line spacing; the single-file viewer keeps the roomier 1.6 (`viewerExtensions({ roomy: true })`). Measured on the same long diff: 14 backward jumps before, 0 after. Also, a reload caused by git activity now leaves the diff alone when the file's two versions didn't change, and restores the scroll position when they did.

### New and deleted files were unreadable

A new file has nothing to compare against, so the side-by-side view painted every line green with green text highlights on top. Those files (and deleted ones) now open in a single plain editor with normal syntax colours, a green (or red) edge and a "New file · N lines" label. The merge view also scrolled badly with one empty side, so this fixed that case too.

### Added lines were still hard to read

In a modified file, a block of newly added lines got a green line tint *and* a stronger green box behind every piece of text, which fought the syntax colours. The word-level highlight is only useful on lines that were partly edited. `markFullyChangedLines` (in `lib/codemirror.ts`) reads the changed ranges from `@codemirror/merge` and marks a line as fully changed when every non-whitespace character in it is new (or removed); those lines keep only the soft tint, while partly edited lines keep the word highlight. A CSS-only rule was tried first but couldn't tell "whole new line" from "text added to an existing line", so it hid real edits.

### Icons

- **Sidebar:** VS Code-style activity icons (two documents, a magnifier with the handle on the left, a three-node branch), drawn as SVG paths in `Icon.svelte`, larger than before.
- **File types:** the icons of VS Code's default theme, Seti-UI (MIT). Only their data is vendored, in `frontend/src/lib/seti/` (`icons.json`, `definitions.json` and the licence), rather than installing the `seti-icons` package, which would have pulled an SVG optimiser and ~130 packages into the build. `lib/seti.ts` reimplements the small lookup (exact name, then extension, then partial match) and adds rules Seti lacks (`.svelte`, `go.mod`, `go.sum`, lock files). An earlier attempt with home-made coloured letter badges was rejected as looking childish; the Seti glyphs are single-colour and restrained.
- `.svelte`, `.vue` and `.astro` files now get syntax highlighting through the HTML grammar, since CodeMirror ships no grammar for them.

## Step 13: an idle CPU loop, back/forward, go-to-definition (v0.3.0)

### Bug 10: `git status` several times a second while idle

Diffscope kept running `git status` forever with nothing changing on disk. On macOS even a read-only `git status` (run with `GIT_OPTIONAL_LOCKS=0`) causes an attribute-change event on `.git/index`, which fsnotify reports as `Chmod`. The watcher treated any event inside `.git` as a git change, so every refresh triggered the next one.

Measured with git's own trace (`GIT_TRACE2_EVENT`), on an idle workspace with a repo and a second worktree:

| | before | after |
|---|---|---|
| `git status` runs in 30 s | 210 (7/s) | 0 |
| time spent in git | ≈ 18% of a core | 0 |
| app / web page CPU | 4.8% / 2.4% | 0% / 0.1% |

**Fix:** `handle()` in `services/watcher.go` ignores events that are only `Chmod`; real changes arrive as Write, Create, Rename or Remove. `services/watcher_test.go` feeds `handle()` events directly and fails without the fix. Edits, staging and commits still update the Changes panel in about 0.3 s. Two hardening changes went with it: the git store merges overlapping refreshes and skips no-op updates, and open diffs reload only when their repository's status changed (or, for unstaged diffs, when the file itself changed on disk).

### Back / forward

The editor store records each place you go (the file or diff, plus cursor and scroll) whenever you activate a tab yourself. ⌘[ and ⌘] are handled in the window's capture phase so they work inside a code view too, and CodeMirror's indent bindings on those keys were removed. Going back reopens closed tabs and skips files that were deleted. Verified with a browser script covering 18 cases.

### Go to definition

Built in a parallel session. It looks in the current file's parse tree, then a workspace symbol index built from the same CodeMirror parsers used for highlighting (any name tagged as a definition is indexed, so it works for every highlighted language), then a text search for definition-like lines. Every jump is recorded in the back/forward history (`editor.jumpTo`), including jumps within one file, so ⌘[ and ⌘] step through definition jumps too.

## Step 14: FSEvents instead of kqueue on macOS (v0.3.2)

The budget from Step 6 had two problems on a workspace with two ~10,000-file worktrees: the app held thousands of open file handles, and the budget was spent in walk order, so the first worktree took nearly all of it. Edits deep in the second worktree weren't noticed until you expanded the folder or switched back to the window.

**Fix:** on macOS the watcher now uses FSEvents, the system's recursive change feed. The watcher was split into a shared core (`watcher.go`) and two backends chosen by build tags: `watcher_darwin.go` (FSEvents) and `watcher_fsnotify.go` (unchanged fsnotify code for Linux and Windows). FSEvents uses cgo, which the Wails macOS build already needs. One stream covers every root plus any git folder outside them (linked worktrees keep theirs under the main repository's `.git/worktrees/`). Metadata-only events count as attribute changes and are ignored, just as `Chmod` was, so the `git status` loop from Bug 10 can't come back.

Measured on two ~10,000-file worktrees (2,400 folders each):

| | before (kqueue) | after (FSEvents) |
|---|---|---|
| open file handles | 7,805 (all in the first worktree) | 49 |
| deep edit in the second worktree | not noticed | shown in ≈ 0.5 s |
| memory footprint | 46 MB | 35 MB |
| idle CPU, idle `git` runs | 0 | 0 |

Two smaller bugs turned up while testing. A `git add` inside a worktree could refresh the main repository instead, because the worktree's git folder sits inside the main one and the first match won. And new files in `.git/objects` triggered refreshes that couldn't change anything.

## What's not built yet

- **Export workspace to a file** (planned as optional).
- **Remembering which folders were expanded** in the tree between sessions.
- Diffs between two arbitrary commits. Branch diff always compares your current branch (or working copy) with a base you pick.
