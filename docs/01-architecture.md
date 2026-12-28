# 1. Architecture

## The one-paragraph version

Diffscope is **two programs in one app**. A **Go program** (the backend) does everything that touches your disk: listing folders, reading files, running `git` and searching. A **web page** (the frontend, written in Svelte) draws the window. **Wails** glues them together: it opens a native window containing your operating system's built-in web view (Safari's engine on macOS, Edge's on Windows), shows the web page in it, and lets the page call Go functions as if they were JavaScript functions.

```
┌──────────────────────── the app window (system web view) ────────────────────────┐
│                                                                                   │
│   Svelte frontend (TypeScript)                                                    │
│   ┌──────────┐  ┌──────────────────────────────────────────┐                      │
│   │ Sidebar  │  │ Tabs                                      │                      │
│   │  Files   │  │ CodeViewer (CodeMirror)                   │                      │
│   │  Search  │  │   or DiffViewer (CodeMirror merge view)   │                      │
│   │  Changes │  │                                           │                      │
│   └──────────┘  └──────────────────────────────────────────┘                      │
│         │  stores (app state)                                                      │
│         │  src/lib/api.ts  ← the only file that talks to Go                        │
└─────────┼─────────────────────────────────────────────────────────────────────────┘
          │ ① calls:  await FileService.ReadFile(rootId, "src/main.go")
          │ ② events: "search:results", "fs:changed", "git:changed", ...
┌─────────┼──────────────────────────── Go backend ─────────────────────────────────┐
│  services/ (exposed to the frontend)                                               │
│    WorkspaceService   FileService   GitService   SearchService   WatcherService    │
│  internal/ (helpers, not exposed)                                                  │
│    pathguard  ignore  gitexec  execpath  textutil  store                           │
│         │             │              │                │                            │
│     your files      git CLI      ripgrep (rg)    FSEvents/fsnotify (files)         │
└────────────────────────────────────────────────────────────────────────────────────┘
```

## Why this split?

- **Browsers can't read your disk freely**, and shouldn't. Go can, and it's fast at it.
- **Web tech is great at drawing UIs.** CodeMirror alone gives us an excellent code viewer and diff view for free.
- **Wails instead of Electron:** Electron bundles a whole copy of Chromium (about 150 MB). Wails uses the web view your operating system already has, so the app is small (about a 9 MB download, 22 MB installed for both Apple Silicon and Intel) and starts fast.

## How the two sides talk

### ① Calls: the frontend asks, Go answers

Every **exported** method (name starts with a capital letter) on a registered Go service becomes a TypeScript function. Wails generates these, with types, into `frontend/bindings/` when you run `wails3 generate bindings` (it also runs during `wails3 dev` and builds).

```go
// Go: services/files.go
func (f *FileService) ReadFile(rootID, rel string) (*FileContent, error) { ... }
```

```ts
// TypeScript, generated: frontend/bindings/diffscope/services/fileservice.ts
export function ReadFile(rootID: string, rel: string): CancellablePromise<FileContent | null>
```

```ts
// How the frontend uses it
const file = await FileService.ReadFile(rootId, 'src/main.go')
```

Behind the scenes, Wails turns the arguments into JSON, sends them to Go, runs the method and sends the result back as JSON. If the Go method returns an `error`, the Promise rejects.

### ② Events: Go tells the frontend something happened

Some things don't fit request/response:

- **Search** can take a while and find thousands of results. Go sends them in batches as they're found.
- **File changes** happen whenever you edit something elsewhere. Nobody asked, but the UI should update.

For these, Go *emits events* and the frontend *listens*:

| Event | Sent when | Payload |
|---|---|---|
| `workspace:changed` | a workspace opens, closes, or its folders change | the workspace (or null) |
| `fs:changed` | files or folders changed on disk | which folders/files, per root |
| `git:changed` | a repository's status may have changed | repository IDs |
| `search:results` | a batch of matches was found | search ID + matches |
| `search:done` | a search finished | totals, time taken, engine used |
| `search:error` | a search failed (e.g. invalid regex) | message |

## Key ideas you'll meet in the code

**Roots.** A workspace contains one or more *root* folders. Every file is identified by **root ID + path inside that root**, for example `{ rootId: "r_03c93c8644", path: "src/main.go" }`. The root ID is a short hash of the folder's absolute path, so it stays the same across restarts (saved tabs keep working).

**Repos.** On opening a workspace, the backend asks git which repository each root belongs to. Two roots inside the same repository share one repo, which is why the Changes panel lists it only once.

**Read-only by design.** No backend method writes to your folders. The git runner refuses any git command that isn't on a short read-only allowlist (`status`, `cat-file`, `ls-files`, `rev-parse`, `for-each-ref`, `merge-base`, `diff`), and refuses `diff --output` and external diff tools. The one exception is **Fetch**: `gitexec.Fetch` runs `git fetch` with fixed arguments, which downloads commits and updates the remote-tracking branches (`origin/*`) but never your files, your own branches or the index. Apart from that, the only file the app writes is its own `workspaces.json`. The **terminal** is outside this rule: it runs your shell, which can do whatever you type. The app itself never types into it, and server mode has no terminals, because there they would give a shell to anyone who can reach the port.

**Safety.** The frontend only ever sends *relative* paths. Before touching the disk, `internal/pathguard` checks the resolved path is still inside its root, so `../../etc/passwd` or a symlink pointing outside the folder is refused.

## A request, end to end: clicking a file

1. You click `main.go` in the tree. `FileTree.svelte` calls `editor.openFile(rootId, "src/main.go")`.
2. The **editor store** adds a tab and makes it active.
3. `EditorArea.svelte` sees the active tab is a file and renders `CodeViewer.svelte` for it.
4. `CodeViewer` calls `FileService.ReadFile(rootId, "src/main.go")`.
5. In Go, `ReadFile` looks up the root, checks the path with `pathguard.Resolve`, reads at most 10 MB, detects binary files, decodes the text and returns a `FileContent`.
6. Back in the frontend, `CodeViewer` loads the Go grammar (fetched only the first time a `.go` file opens) and puts the text into CodeMirror.

## A change, end to end: you run `git add` in a terminal

1. git rewrites `.git/index`. The operating system notices and tells `WatcherService` (through **FSEvents** on macOS, **fsnotify** elsewhere).
2. The watcher sees the path is inside a `.git` folder, so it queues a "git changed" for that repo. It waits 250 ms (so a burst of changes becomes one event), then emits `git:changed`.
3. `App.svelte` hears it and asks the **git store** to refresh that repo, and bumps a counter so any open diff of that repo reloads.
4. The Changes panel and the tree's colours update automatically, because Svelte re-renders whatever reads the store.
