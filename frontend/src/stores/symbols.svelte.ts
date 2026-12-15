// Workspace symbol index (go-to-definition, level 2).
//
// After a workspace opens, files are read in the background and parsed with
// the same CodeMirror parsers used for syntax highlighting. Every definition
// found (see lib/symbols.ts) goes into a name -> locations table, so a
// Cmd-click can jump straight to it. Files that change on disk are re-indexed.
//
// Reading and parsing happen in a web worker (workers/indexer.ts) that is shut
// down when it has nothing left to do, so the memory it used is given back.
// Only the table lives here.
import { FileService, fileKey, type FsChangedEvent } from '../lib/api'
import type { FileJob, FileSymbols, IndexRequest, IndexResponse } from '../lib/indexProtocol'
import { describeLanguage } from '../lib/languages'
import type { Sym } from '../lib/symbols'

const MAX_FILES = 5000
/** More changed files than this at once and it's simpler to start over. */
const MAX_CHANGED = 500
/** How long a worker that re-indexed changes waits for more of them. */
const IDLE_MS = 5000

class SymbolIndex {
  status = $state<'idle' | 'indexing' | 'ready'>('idle')
  done = $state(0)
  total = $state(0)
  count = $state(0)

  private byName = new Map<string, Sym[]>()
  private byFile = new Map<string, Sym[]>()
  private gen = 0
  private pending = new Map<string, FileJob>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private worker: Worker | undefined
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  /** Files sent to the worker that it hasn't answered yet. */
  private outstanding = 0
  /** A rebuild is waiting for the file list, so changes still matter. */
  private listing = false

  /** Definitions of name anywhere in the workspace. */
  lookup(name: string): Sym[] {
    return this.byName.get(name) ?? []
  }

  clear() {
    this.gen++
    this.stopWorker()
    clearTimeout(this.timer)
    this.pending.clear()
    this.listing = false
    this.byName.clear()
    this.byFile.clear()
    this.status = 'idle'
    this.done = this.total = this.count = 0
  }

  /** (Re)build the whole index in the background. */
  async rebuild() {
    this.clear()
    const my = this.gen
    this.listing = true
    let refs = (await FileService.ListAllFiles().catch(() => [])) ?? []
    if (my !== this.gen) return
    this.listing = false
    refs = refs.filter((r) => describeLanguage(r.path)).slice(0, MAX_FILES)
    this.total = refs.length
    this.status = 'indexing'
    if (!refs.length) this.status = 'ready'
    else this.send(refs.map((r) => ({ rootId: r.rootId, path: r.path, build: true })))
  }

  /** Files changed on disk: re-index them a moment later. */
  onFsChanged(ev: FsChangedEvent) {
    if (this.status === 'idle' && !this.listing) return
    for (const ch of ev.changes ?? []) {
      for (const f of ch.files ?? []) {
        if (describeLanguage(f)) this.pending.set(fileKey(ch.rootId, f), { rootId: ch.rootId, path: f })
      }
    }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      const files = [...this.pending.values()]
      this.pending.clear()
      if (files.length > MAX_CHANGED) void this.rebuild()
      else if (files.length) this.send(files)
    }, 400)
  }

  /** Queue files on the worker, starting one if none is running. */
  private send(files: FileJob[]) {
    clearTimeout(this.idleTimer)
    if (!this.worker) {
      const my = this.gen
      const worker = new Worker(new URL('../workers/index.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (e: MessageEvent<IndexResponse>) => {
        if (my === this.gen) this.receive(e.data.files)
      }
      worker.onerror = (e) => {
        // Keep what was indexed; go-to-definition falls back to text search.
        console.error('indexing worker failed:', e.message)
        if (my !== this.gen) return
        this.stopWorker()
        this.status = 'ready'
      }
      this.worker = worker
    }
    this.outstanding += files.length
    this.worker.postMessage({ files } satisfies IndexRequest)
  }

  private receive(files: FileSymbols[]) {
    for (const f of files) {
      this.add(f)
      if (f.build) this.done++
    }
    this.outstanding -= files.length
    const built = this.status === 'indexing' && this.done >= this.total
    if (built) this.status = 'ready'
    if (this.outstanding > 0) return
    // Nothing left. After a full build, drop the worker (and its heap) at
    // once; after changes, wait a little in case more follow.
    if (built) this.stopWorker()
    else this.idleTimer = setTimeout(() => this.stopWorker(), IDLE_MS)
  }

  private stopWorker() {
    clearTimeout(this.idleTimer)
    this.worker?.terminate()
    this.worker = undefined
    this.outstanding = 0
  }

  /** Replace a file's symbols. */
  private add({ rootId, path, syms }: FileSymbols) {
    this.remove(rootId, path)
    if (!syms.length) return
    this.byFile.set(fileKey(rootId, path), syms)
    for (const s of syms) {
      const list = this.byName.get(s.name)
      if (list) list.push(s)
      else this.byName.set(s.name, [s])
    }
    this.count += syms.length
  }

  private remove(rootId: string, path: string) {
    const key = fileKey(rootId, path)
    const old = this.byFile.get(key)
    if (!old) return
    this.byFile.delete(key)
    this.count -= old.length
    for (const s of old) {
      const list = this.byName.get(s.name)
      if (!list) continue
      const kept = list.filter((x) => !(x.rootId === rootId && x.path === path))
      if (kept.length) this.byName.set(s.name, kept)
      else this.byName.delete(s.name)
    }
  }
}

export const symbols = new SymbolIndex()
