# 6. Development guide

## Everyday commands

Run these from the project folder. If `wails3` isn't found: `export PATH="$HOME/go/bin:$PATH"`.

| Command | What it does |
|---|---|
| `wails3 dev` | Runs the app. Frontend edits hot-reload instantly; Go edits rebuild and restart the app. |
| `wails3 generate bindings -clean=true -ts` | Regenerates `frontend/bindings/` after changing Go service methods or structs (`wails3 dev` does this too). |
| `go test ./...` | All Go tests. |
| `go vet ./...` | Go's built-in mistake checker. |
| `cd frontend && npx svelte-check` | TypeScript and Svelte checks. |
| `wails3 task package` | Production build → `bin/diffscope.app` (macOS). |
| `wails3 task build:server DEV=true` | The app as a local web server, for testing in a browser (see below). |

## Testing in a browser (server mode)

```bash
wails3 task build:server DEV=true
DIFFSCOPE_CONFIG_DIR=/tmp/cv-test WAILS_SERVER_PORT=8765 WAILS_SERVER_HOST=127.0.0.1 ./bin/diffscope-server
```

Then open <http://127.0.0.1:8765>. Everything works except the native "choose folder" dialog. To get a workspace, write `/tmp/cv-test/workspaces.json` yourself:

```json
{
  "version": 1,
  "lastWorkspaceId": "w_test",
  "workspaces": [
    { "id": "w_test", "name": "", "customName": false,
      "folders": ["/path/to/some/repo"], "lastOpened": "2026-01-01T00:00:00Z", "ui": {} }
  ]
}
```

## Walkthrough: adding a feature end to end

Say you want a **"Copy path"** action that returns a file's absolute path. This touches every layer once.

**1. Add a Go method** in `services/files.go`. It's exported (capital `A`), so it becomes callable from the frontend:

```go
// AbsolutePath returns the full path of a file on disk.
func (f *FileService) AbsolutePath(rootID, rel string) (string, error) {
	root, ok := f.state.Root(rootID)
	if !ok {
		return "", errors.New("unknown folder")
	}
	return pathguard.Resolve(root.Path, rel) // always go through pathguard
}
```

**2. Test it** in `services/services_test.go`:

```go
func TestAbsolutePath(t *testing.T) {
	dir := newRepo(t)
	ws, state := newServices(t, &recorder{})
	w, _ := ws.Create([]string{dir})
	got, err := NewFileService(state).AbsolutePath(w.Roots[0].ID, "a.txt")
	if err != nil || got != filepath.Join(dir, "a.txt") {
		t.Fatalf("got %q, %v", got, err)
	}
}
```

```bash
go test ./services -run TestAbsolutePath
```

**3. Regenerate bindings:** `wails3 generate bindings -clean=true -ts`. `FileService.AbsolutePath(rootId, path)` now exists in TypeScript.

**4. Call it from the frontend.** For example, in `StatusBar.svelte`:

```svelte
<button onclick={async () => navigator.clipboard.writeText(await FileService.AbsolutePath(active.rootId, active.path))}>
  Copy path
</button>
```

(import `FileService` from `../../lib/api`.)

**5. Check:** `npx svelte-check`, then `wails3 dev` and try it.

### Adding an event instead

If Go needs to *push* something to the frontend:

1. In `services/events.go`: add a name constant and a payload struct, and register it in `init()` with `application.RegisterEvent[YourPayload]("your:event")`.
2. Emit it from a service: `s.emit(EvYourEvent, YourPayload{...})`.
3. Regenerate bindings, then listen in the frontend: `on<YourPayload>(Ev.YourEvent, (data) => { ... })` (usually in `App.svelte` or a store's `init`).

### Changing the app icon

Edit `build/appicon-src/make.js` (colours, rows, lens position), then:

```bash
cd build/appicon-src && npm install sharp && node make.js appicon.svg ../appicon.png && cd ../..
wails3 task common:generate:icons
cp build/appicon.png frontend/public/appicon.png   # optional: smaller is fine for the Welcome screen
wails3 task package
```

macOS caches app icons. If the Dock still shows the old one, run `touch bin/diffscope.app`.

### Updating the README screenshots

The images in `docs/screenshots/` are captured from the real UI (server mode) with headless Chrome, then framed as macOS windows:

```bash
cd docs/screenshots/tools && npm install puppeteer-core sharp
# start a demo workspace on port 8766 (see "Testing in a browser" above), then:
node capture.js ./raw && node frame.js ./raw ..
```

`capture.js` clicks through the app (tree, diff, search, Quick Open, welcome) and waits for syntax highlighting before each shot. `frame.js` adds rounded corners, the window buttons and a shadow. Use a demo folder whose path you don't mind showing.

## Releasing

CI (`.github/workflows/ci.yml`) type-checks the frontend and runs the Go tests on every push to `main` and every pull request. It also makes releases:

1. `build/set-version.sh 0.5.0` sets the version in all nine build files (`build/config.yml` is the one CI reads).
2. Write `docs/releases/0.5.0.md`, the "What's new" part of the release notes. Without it the notes just list the commits.
3. Commit and push to `main`.
4. On GitHub: **Actions → CI → Run workflow**, tick **release** (and **draft** if you want to check it before it's public).

To release from your Mac instead:

```bash
build/package-release.sh out
gh release create v0.5.0 out/Diffscope-0.5.0-macOS-universal.zip out/latest.json --title "Diffscope 0.5.0" --notes-file out/NOTES.md
```

### The update signing key

Installed copies only accept updates signed with one key. The private half is in `~/.config/diffscope/update-signing.key` on the machine that created it; the public half is `updatePublicKey` in `main.go`. **Back the file up.** If it is lost, everyone has to reinstall by hand once.

CI needs it as a repository secret:

```bash
gh secret set DIFFSCOPE_UPDATE_KEY < ~/.config/diffscope/update-signing.key
```

Every release must include `latest.json`: the app reads it from the latest release to learn there's a new version.

The release job runs `build/package-release.sh`: it builds the universal app (Apple Silicon and Intel), zips it as `Diffscope-<version>-macOS-universal.zip`, checks the zip unpacks to a correctly signed app, signs `latest.json` for the in-app updater, and creates the release `v<version>` with install steps and the SHA-256 checksum. It refuses to run from another branch or to overwrite an existing release. The app is signed ad hoc, not notarized, as before.

## Rules this codebase follows

- **Read-only.** Never add a backend method that writes to a workspace folder. If you need a new git command, add it to the allowlist in `internal/gitexec` *only* if it can't modify the repository. The single exception is `gitexec.Fetch`, which updates `origin/*` and nothing else; don't widen it to `pull`, `merge` or anything that touches files or local branches. `TerminalService` runs the user's shell, but only what they type: never have the app write a command into a terminal, and never enable it in server mode.
- **Every disk path goes through `pathguard.Resolve`.**
- **Exported = public API.** Anything exported on a service is callable from the UI. Keep helpers lowercase.
- **Big lists use `$state.raw`** and are replaced, not mutated, in the frontend.
- **Components don't import bindings directly.** Go through `src/lib/api.ts`.
- **Generated code (`frontend/bindings/`) is never edited by hand.**
- **Go slices can be `nil`, which arrives as `null`.** Initialise lists the frontend relies on (`[]Root{}`), and read lists defensively in TypeScript (`?? []`).

## Troubleshooting

| Problem | Fix |
|---|---|
| `wails3: command not found` | `export PATH="$HOME/go/bin:$PATH"` (add it to your `~/.zshrc`) |
| Search says "built-in" | Install ripgrep: `brew install ripgrep`. The app finds it in `/opt/homebrew/bin` even when started from the Finder. |
| Changes panel empty for a folder | That folder isn't in a git repository (listed under "Not in git" at the bottom of the panel). |
| Changes in a huge repo not showing until you click the window | Expected: large repos aren't watched everywhere. Status refreshes when the window gets focus, or with the refresh button. |
| Saved workspaces gone after an update | If `workspaces.json` was unreadable it was moved to `workspaces.json.bak` in the same folder. |
| macOS: "diffscope can't be opened" | The build is signed ad hoc, not by a registered developer. Right-click the app, choose Open, then confirm. |
