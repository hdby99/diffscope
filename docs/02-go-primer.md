# 2. Go for JavaScript/TypeScript developers

This is just enough Go to read every backend file in this project. Each idea is compared with its TypeScript equivalent and shown with a real example from the code.

## Files, packages and modules

| Go | TypeScript equivalent |
|---|---|
| **module** (`go.mod`) | the project's `package.json` |
| **package** = a folder of `.go` files | roughly a folder you import from |
| `import "diffscope/internal/store"` | `import * as store from './internal/store'` |
| `go.sum` | `package-lock.json` |

`go.mod` starts with `module diffscope`, so this project's folders are imported as `diffscope/<folder>`. Every file in a folder starts with the same `package` line, and all files in a package can see each other's code without importing anything. That's why `services/git.go` can call `hashID()`, which is defined in `services/state.go`.

A folder named **`internal/`** is special: only code inside this module may import it. We use it for helpers the outside world shouldn't depend on.

## Capital letter = exported

Go has no `export` keyword. **A name starting with a capital letter is public; lowercase is private to its package.**

```go
func Resolve(root, rel string) (string, error)  // exported: other packages can call pathguard.Resolve
func readPatterns(path string, ...) ...         // private to package ignore
```

This matters a lot with Wails: **every exported method on a service becomes callable from the frontend.** In `services/watcher.go`, `ExpandDir` is exported (the frontend calls it) but `restart` is lowercase, so it's only for Go code (see [how it was built](05-how-it-was-built.md#bug-2-a-binding-that-shouldnt-exist)).

## Types and variables

```go
var name string = "api"   // let name: string = "api"
name := "api"             // same, type inferred; := declares AND assigns
count := 0                // number types are explicit: int, int64, float64...
```

Types come **after** names: `func ListDir(rootID, rel string, includeIgnored bool)` is like `function ListDir(rootID: string, rel: string, includeIgnored: boolean)`.

## Structs (like TypeScript interfaces/objects)

```go
type Root struct {
    ID      string `json:"id"`
    Path    string `json:"path"`
    Missing bool   `json:"missing"`
}
```

The backtick parts are **struct tags**. `json:"id"` means "call this field `id` when converting to JSON". That's how Go's `ID` becomes `root.id` in TypeScript. `omitempty` (e.g. `json:"oldPath,omitempty"`) leaves the field out when it's empty.

Create one with `Root{ID: "r_1", Path: "/x"}`. Fields you don't set get their **zero value**: `""` for strings, `0` for numbers, `false` for bools, `nil` for pointers, maps and slices. Go has no `undefined`.

## Methods

A method is a function with a **receiver** written before its name:

```go
func (f *FileService) ReadFile(rootID, rel string) (*FileContent, error) {
    root, ok := f.state.Root(rootID)
    ...
}
```

`(f *FileService)` is like `this` in a class method, but you name it yourself (`f`). So this is roughly:

```ts
class FileService { ReadFile(rootID: string, rel: string): FileContent { const root = this.state.Root(rootID) ... } }
```

## Pointers, briefly

`*FileService` means "a pointer to a FileService", a reference to one shared value rather than a copy. Rules of thumb for reading this code:

- `&Thing{...}` creates a Thing and gives you a pointer to it (like `new Thing()` in JS, where objects are always references).
- Services and state are always passed as pointers, so everyone shares the same one.
- A pointer can be `nil` (like `null`). `*Workspace` as a return type means "a workspace, or nil if none". Wails turns `nil` into `null` in TypeScript.

## Multiple return values and errors

Go functions can return several values. By convention, **the last one is an `error`**. There are no exceptions and no `try/catch`:

```go
entries, err := os.ReadDir(abs)
if err != nil {
    return nil, err     // pass the error up to whoever called us
}
// ...use entries
```

You'll see `if err != nil { return ..., err }` everywhere. It's the Go equivalent of letting an exception bubble up. When a Wails service method returns a non-nil error, the frontend's Promise rejects with that message.

The "comma ok" form gives a success flag instead of an error:

```go
root, ok := f.state.Root(rootID)   // ok is false if not found
if !ok { return nil, errors.New("unknown folder") }
```

`_` throws a value away: `_, _ = w.Open(last)` means "call it, ignore both results".

## Slices and maps (arrays and objects)

```go
var out []Entry                  // let out: Entry[] = []   (starts as nil, which acts like empty)
out = append(out, e)             // out.push(e)  -- append returns the new slice
len(out)                         // out.length
out[:10]                         // out.slice(0, 10)
for i, e := range out { }        // out.forEach((e, i) => ...)
for _, e := range out { }        // ignore the index

seen := map[string]bool{}        // const seen: Record<string, boolean> = {}
seen["x"] = true
if seen["x"] { }                 // missing keys give the zero value (false)
```

## `defer`: run this when the function ends

```go
f, err := os.Open(abs)
if err != nil { return nil, err }
defer f.Close()                  // runs when the function returns, however it returns
```

Like a `finally` block placed right next to the thing it cleans up. Used for closing files and unlocking mutexes.

## Goroutines and channels: concurrency

**A goroutine** is a very lightweight thread. Put `go` in front of a function call and it runs in the background:

```go
go s.run(ctx, id, q)    // start the search in the background, return immediately
```

There's no `async/await`. Instead, goroutines run truly in parallel and pass data through **channels**, which are typed pipes:

```go
results := make(chan Match, 512)   // a pipe that carries Match values (buffer of 512)
results <- m                       // send (waits if the buffer is full)
m, ok := <-results                 // receive (ok is false once the channel is closed)
close(results)                     // no more values
```

`select` waits on several channels at once and runs whichever is ready first. The search service uses it to either receive a match or flush a batch on a timer tick:

```go
select {
case m, ok := <-results:   // a match arrived
    ...
case <-ticker.C:           // 50 ms passed
    flush()
}
```

**`sync.WaitGroup`** waits for a group of goroutines to finish (like `Promise.all`). **`sync.Mutex`** is a lock. Because goroutines really run at the same time, shared data must be protected:

```go
s.mu.Lock()
defer s.mu.Unlock()
// only one goroutine at a time can be here
```

`sync.RWMutex` allows many readers *or* one writer. `atomic.Int64` is a counter that's safe to update from many goroutines without a lock.

## `context`: cancelling work

A `context.Context` carries a "please stop" signal through function calls, much like an `AbortSignal` in JS:

```go
ctx, cancel := context.WithCancel(context.Background())
go doWork(ctx)
cancel()          // doWork sees ctx.Done() close / ctx.Err() != nil and stops
```

Starting a new search cancels the previous one this way. `exec.CommandContext(ctx, ...)` kills the `rg` process when the context is cancelled.

## Running other programs

```go
cmd := exec.CommandContext(ctx, gitPath, "-C", dir, "status", "--porcelain=v2")
cmd.Stdout = &out
err := cmd.Run()
```

Like Node's `child_process.spawn`. Arguments are passed as a list, never through a shell, so file names with spaces or quotes are safe.

## `embed`: bundling files into the program

```go
//go:embed all:frontend/dist
var assets embed.FS
```

This special comment tells the compiler to put the built frontend *inside* the Go binary. That's how the app ships as one file.

## `init()`

A function named `init` runs automatically when the package loads, before `main`. We use it to register event types with Wails (`services/events.go`).

## Tests

Test files end in `_test.go`, and test functions look like `func TestSomething(t *testing.T)`. Run them with `go test ./...`. `t.Fatal`/`t.Errorf` mark failures. `t.TempDir()` gives a fresh temporary folder that is deleted afterwards. Our tests create real git repositories in temp folders to check the git code against real git.

## Formatting and tools

- `gofmt` formats Go code; there's one official style and nobody argues about it.
- `go vet ./...` catches common mistakes.
- `go build`, `go test ./...`, `go mod tidy` (adds missing / removes unused dependencies).
