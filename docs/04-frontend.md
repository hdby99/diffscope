# 4. The frontend, file by file

The frontend is a normal [Vite](https://vite.dev) + [Svelte 5](https://svelte.dev) + TypeScript app in `frontend/`. The only unusual part is that instead of calling an HTTP API, it calls Go through the generated `frontend/bindings/`.

```
frontend/src/
├── main.ts                 mounts <App/>, loads global CSS
├── App.svelte              startup, backend events → stores, workspace switching, auto-save
├── styles/app.css          dark theme colours (CSS variables) and shared classes
├── lib/
│   ├── api.ts              the ONLY place that imports the generated bindings
│   ├── codemirror.ts       shared CodeMirror setup + language loading
│   ├── markdown.ts         Markdown text → DOM for the .md preview, and what its links mean
│   ├── languages.ts        which language a file is, and loading its grammar
│   ├── terminalLinks.ts    finds paths and web addresses in terminal output
│   ├── terminalTheme.ts    the app's colours as an xterm.js theme
│   ├── xterm.ts            xterm.js, loaded when the first terminal opens
│   └── keys.ts             ⌘ vs Ctrl helpers
├── workers/                indexer.ts reads and parses files for the symbol index, off the UI thread
├── stores/                 app state (see below)
└── components/
    ├── VirtualList.svelte  draws only visible rows
    ├── Icon.svelte         inline SVG icons
    ├── QuickOpen.svelte    ⌘P
    ├── shell/              AppShell, Sidebar, StatusBar, Welcome, WorkspaceSwitcher, WorkspaceList, Modal
    ├── tree/FileTree.svelte
    ├── editor/             EditorArea (tabs), CodeViewer, MarkdownPreview, DiffViewer
    ├── search/SearchPanel.svelte
    ├── terminal/TerminalPanel.svelte
    └── changes/ChangesPanel.svelte
```

## Svelte 5 in two minutes

A `.svelte` file is a component: a `<script>`, some HTML-like markup, and a `<style>` that only applies to that component.

Svelte 5 uses **runes**, special functions starting with `$`:

| Rune | Meaning | React equivalent (roughly) |
|---|---|---|
| `let x = $state(0)` | reactive variable: changing it re-renders whatever uses it | `useState` |
| `const y = $derived(x * 2)` | value recomputed when its inputs change | `useMemo` |
| `$effect(() => { ... })` | runs after render, and again whenever the reactive values it *read* change | `useEffect` with automatic dependencies |
| `let { tab } = $props()` | component inputs | props |

Markup uses `{#if}`, `{#each items as item (item.id)}` and `{expression}`. Snippets (`{#snippet row(item)}…{/snippet}`) are reusable chunks of markup you can pass to another component. `VirtualList` uses one to draw each row.

**Runes work in `.svelte.ts` files too**, which is how the stores are written: plain classes whose fields are `$state`. Any component that reads `editor.tabs` re-renders when the tabs change, with no subscription code needed.

`$state.raw(...)` is a variant that doesn't deeply track changes inside the value. We use it for big lists (search results, folder contents), which are always replaced as a whole, because it's much cheaper.

## Stores (`src/stores/`)

| Store | Holds | Talks to |
|---|---|---|
| `workspace.svelte.ts` | open workspace, recent list, errors | `WorkspaceService` + `workspace:changed` event |
| `layout.svelte.ts` | sidebar tab and width, which overlays are open | nothing (UI only) |
| `tree.svelte.ts` | loaded folders, expanded folders, selection, `rows` (flattened visible tree) | `FileService.ListDir`, `WatcherService.ExpandDir` |
| `editor.svelte.ts` | tabs (file or diff), active tab, cursor, reload counters, and back/forward history (up to 100 location-only entries) | `FileService.ListDir` (to skip deleted files when going back) and the git store |
| `symbols.svelte.ts` | symbol index for go-to-definition, one per project (a git checkout, else a workspace folder; see `lib/projects.ts`). A project is indexed when you first open a file in it, up to 15,000 files, and at most 3 projects are kept (the least recently used is dropped). Files are read and parsed in a web worker that shuts down when idle | `FileService.ListProjectFiles`; the worker calls `ReadFile` |
| `nav.svelte.ts` | go-to-definition picker and status-bar notices (jumps are recorded in the editor's ⌘[ / ⌘] history via `editor.jumpTo`) | the editor store |
| `git.svelte.ts` | status per repository; derived maps of file → status letter and folders with changes | `GitService` |
| `terminals.svelte.ts` | open terminals, the active one per workspace, panel height; sends typing and brings output | `TerminalService` |
| `search.svelte.ts` | query and toggles, streamed matches, grouped `rows` | `SearchService` + `search:*` events |

### The terminals store

Each open terminal is a `Term` object that owns its xterm.js instance and its page element, so it keeps running, and keeps its output, while another tab is showing or the panel is hidden. `TerminalPanel` only puts the active one's element on the page. Terminals belong to the workspace they were opened in.

### The tree store, in more detail

Folder contents are stored flat, keyed by `"rootId:folderPath"`:

```ts
children = { "r_abc:": [...entries], "r_abc:src": [...entries] }
expanded = { "r_abc:src": true }
```

`rows` is a `$derived` value that walks from each root through expanded folders and produces a flat array, the exact list of rows to draw. Expanding a folder sets `expanded[key] = true`; if its contents aren't loaded yet, it calls `ListDir`. When an `fs:changed` event arrives, only folders that are loaded *and* changed are re-fetched.

### The editor store, in more detail

A tab is either `{ kind: 'file', rootId, path, scrollTop, reveal? }` or `{ kind: 'diff', repoId, change, mode }`.

- **Tabs:** every file or diff you open gets its own tab; opening one that's already open just switches to it.
- **`versions` / `repoVersions`** are counters. When a file changes on disk, `App.svelte` bumps that file's counter, and `CodeViewer` (which reads the counter in an `$effect`) reloads it. The same goes for diffs and repositories.
- **`snapshot()`** returns what gets saved: file tabs with their scroll positions, plus the active file. Diff tabs aren't saved because they'd be stale next time.

## `App.svelte`: the coordinator

1. **On mount:** loads the workspace (`workspace.init()`), starts listening for search events, and subscribes to `fs:changed` and `git:changed`, forwarding them to the tree, editor and git stores. It also refreshes git status when the window regains focus.
2. **When the workspace changes** (an `$effect` on `workspace.current`): if it's a *different* workspace, it restores that workspace's tabs and sidebar and clears search; if only the folders changed, it keeps state for roots that remain.
3. **Auto-save:** another `$effect` builds `{ sidebarTab, sidebarWidth, openFiles, activeFile }`. Because it reads those values, it re-runs whenever any of them changes. It waits 500 ms, then calls `WorkspaceService.SaveUIState`, and the Go store adds its own ~1 s delay before writing to disk. It checks the workspace ID before saving, so a save can never land in the wrong workspace after a switch.

## Components worth reading

### `VirtualList.svelte`

The trick that makes huge lists fast. It renders a tall empty `div` (row count × row height) so the scrollbar is right, then absolutely positions only the rows between `scrollTop` and `scrollTop + height`, plus a few extra. Opening a folder with 50,000 files draws about 60 elements. Used by the file tree, search results and Changes panel.

### `CodeViewer.svelte`

- Creates **one** CodeMirror `EditorView` and swaps in a new `EditorState` (document + settings) for each file, instead of rebuilding the editor.
- The reload `$effect` reads only `tab.id` and that file's version counter. The actual loading runs inside `untrack(...)`, so reading other values (like `tab.scrollTop`) doesn't make every scroll trigger a reload. (This was a real bug; see [how it was built](05-how-it-was-built.md).)
- A `token` counter discards results from an older load that finishes after a newer one.
- `reveal` (from search results) selects the match and scrolls it to the centre.

### `DiffViewer.svelte`

Uses `MergeView` from `@codemirror/merge` with the two texts from `GitService.DiffPair`. Options: `highlightChanges` marks the exact changed characters, and `collapseUnchanged` folds long unchanged stretches into "N unchanged lines" bars. `goToNextChunk` / `goToPreviousChunk` move between changes.

### `MarkdownPreview.svelte` and `lib/markdown.ts`

For `.md` and `.markdown` files, `CodeViewer` shows a Source / Preview switch (the choice is kept per tab in `editor.rendered`). The source view stays mounted underneath, so scroll position and selection survive the switch. Jumps that point at a line (search results, go to definition) switch back to Source first.

`lib/markdown.ts` parses the text with Lezer's Markdown grammar (the GitHub extensions: tables, task lists, strikethrough, bare links) and builds elements from the parse tree. It never uses `innerHTML`: everything from the file goes into text nodes or plain attributes, so a hostile file can't put script into the window. Raw HTML is not rendered (block HTML shows its text, inline tags are dropped) and images show their alt text, because the app only reads text files. Links carry no `href`; `MarkdownPreview` decides what a click does: web addresses open in the system browser, `#heading` scrolls, relative paths open that file in a tab, and other schemes (`javascript:`, `data:`) do nothing. Files over 1 million characters get no preview.

### `lib/codemirror.ts`

`viewerExtensions()` is the list of CodeMirror features every viewer gets. `EditorState.readOnly.of(true)` is what makes it read-only: you can still click, select, copy and use Find, but typing does nothing. `loadLanguage(filename)` uses `@codemirror/language-data`, which knows 100+ languages and downloads each grammar only the first time it's needed.

## Styling: the "Native Mac" theme

The goal is an app that looks like it belongs on macOS (Finder, Xcode), not like a web page.

| Piece | How |
|---|---|
| **Colours** | `styles/app.css` defines everything as CSS variables. Text and separators are white at different opacities (how AppKit draws them), and git/status colours are Apple's dark-mode system colours (`--sys-green`, `--sys-orange`, …). |
| **Your accent colour** | In the macOS web view, `--accent` is set to `-apple-system-control-accent`, a WebKit colour that follows the accent you chose in System Settings. Browsers don't support it and fall back to system blue. |
| **Vibrancy** | `main.go` gives the window a translucent, frosted backdrop (`MacBackdropTranslucent`, `BackgroundTypeTranslucent`) and forces dark appearance. `main.ts` adds the class `native` to `<html>` when running in the app's web view, and the CSS then makes the page and sidebar transparent so the frosted glass shows through, like Finder's sidebar. In a browser the sidebar stays a solid grey. |
| **Native scrollbars** | Custom scrollbar styles only apply outside the app (`html:not(.native)`), so inside it macOS draws its own overlay scrollbars. |
| **Controls** | `.row` (inset, rounded sidebar rows; selection turns accent-coloured while the list has keyboard focus, like Finder), `.btn` (push button), `.icon-btn` (borderless toolbar button), a segmented control for the sidebar panels, and Safari-like tabs in the title-bar row. Controls use the arrow cursor, not a pointing hand, as Mac apps do. |
| **Icons** | `Icon.svelte`: thin stroke icons, plus filled glyphs (`folderFill`) in the spirit of SF Symbols' `.fill` variants. Folders are Finder blue. |
| **File-type icons** | `FileIcon.svelte` + `lib/seti.ts`: the icons of VS Code's default theme (Seti-UI, MIT; data vendored in `lib/seti/`), shown in the tree, tabs, Quick Open, search and Changes. |
| **Syntax colours** | `lib/codemirror.ts` defines a `HighlightStyle` inspired by Xcode's default dark theme (bold pink keywords, coral strings, gold numbers, cyan type declarations), mapped onto CodeMirror's language tags from `@lezer/highlight`. |
| **Overlays** | Quick Open and the workspace switcher are frosted panels (`backdrop-filter: blur`) with large search text, like Spotlight and Xcode's "Open Quickly". |
| **Find bar** | CodeMirror's search panel is restyled like Xcode's find bar, and its "replace" controls are hidden (it's a viewer). |

The window's title bar is hidden (`MacTitleBarHiddenInset`). The sidebar's top strip and the empty part of the tab bar carry `--wails-draggable: drag`, so you can drag the window by them. The sidebar leaves 80 px on the left for the red/yellow/green buttons.
