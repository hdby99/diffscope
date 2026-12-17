// Symbol index (go-to-definition, step 3), kept per project.
//
// A project is a git checkout, or a workspace folder that isn't one (see
// lib/projects.ts). Its files are read in the background and parsed with the
// same CodeMirror parsers used for syntax highlighting. Every definition found
// (see lib/symbols.ts) goes into a name -> locations table for that project.
//
// Projects are indexed when you first open a file in one (a workspace with a
// single project is indexed as soon as it opens), the one you're looking at
// first. At most MAX_PROJECTS stay indexed; the one used longest ago is
// dropped. So a folder holding seven worktrees of one repository indexes the
// worktree you're reading, not the first 5,000 files of the first worktree.
//
// Reading and parsing happen in a web worker (workers/indexer.ts) that is shut
// down when it has nothing left to do, so the memory it used is given back.
// Only the tables live here.
import { FileService, fileKey, type FsChangedEvent } from '../lib/api'
import type { FileJob, FileSymbols, IndexRequest, IndexResponse } from '../lib/indexProtocol'
import { describeLanguage } from '../lib/languages'
import { projectOf, type Project } from '../lib/projects'
import type { Sym } from '../lib/symbols'
import { git } from './git.svelte'
import { workspace } from './workspace.svelte'

/**
 * Language files indexed per project. The largest real projects this was
 * measured on (worktrees of a Django repository) hold about 10,000 each, so
 * 15,000 indexes those completely with room to spare. Memory is bounded by
 * MAX_PROJECTS rather than by this number.
 */
const MAX_FILES = 15_000
/** Projects kept indexed at once. One large worktree is ~90,000 symbols. */
const MAX_PROJECTS = 3
/** More changed files than this in one project and it's simpler to start over. */
const MAX_CHANGED = 500
/** How long a worker that re-indexed changes waits for more of them. */
const IDLE_MS = 5000

/** One project's index. */
export class ProjectIndex {
  status = $state<'indexing' | 'ready'>('indexing')
  done = $state(0)
  total = $state(0)
  count = $state(0)
  /** When this project was last looked at, for dropping the oldest. */
  used = 0

  private byName = new Map<string, Sym[]>()
  private byFile = new Map<string, Sym[]>()

  constructor(readonly project: Project) {}

  lookup(name: string): Sym[] {
    return this.byName.get(name) ?? []
  }

  /** Replace a file's symbols. */
  add({ rootId, path, syms }: FileSymbols) {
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

class SymbolIndex {
  /** The project of the file you're looking at; the status bar describes it. */
  current = $state.raw<ProjectIndex | null>(null)

  get status(): 'idle' | 'indexing' | 'ready' {
    return this.current?.status ?? 'idle'
  }
  get done() {
    return this.current?.done ?? 0
  }
  get total() {
    return this.current?.total ?? 0
  }
  get count() {
    return this.current?.count ?? 0
  }

  private projects = new Map<string, ProjectIndex>()
  private clock = 0
  private gen = 0
  private pending = new Map<string, FileJob>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private worker: Worker | undefined
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  /** Files sent to the worker that it hasn't answered yet. */
  private outstanding = 0

  /** The index of a project, if it has one (building or built). */
  get(key: string): ProjectIndex | undefined {
    return this.projects.get(key)
  }

  /** Indexed projects other than this one. */
  others(key: string): ProjectIndex[] {
    return [...this.projects.values()].filter((p) => p.project.key !== key)
  }

  clear() {
    this.gen++
    this.stopWorker()
    clearTimeout(this.timer)
    this.pending.clear()
    this.projects.clear()
    this.current = null
  }

  /** A workspace was opened or its folders changed. With a single project,
   *  index it now; otherwise wait until a file is opened in one. */
  async opened() {
    this.clear()
    const my = this.gen
    if (!git.loaded) await git.refresh()
    if (my !== this.gen) return
    const roots = (workspace.current?.roots ?? []).filter((r) => !r.missing)
    if (roots.length !== 1) return
    const root = roots[0]
    const nested = git.repos.some((r) => r.top.startsWith(root.path + '/'))
    if (!nested) void this.ensure(root.id, '')
  }

  /**
   * The index of the project a file is in, starting it if there is none.
   * It also becomes the current project. Resolves once the project's files
   * are listed and queued, not when they're all indexed.
   */
  async ensure(rootId: string, path: string): Promise<ProjectIndex | null> {
    const my = this.gen
    if (!git.loaded) {
      await git.refresh()
      if (my !== this.gen) return null
    }
    const project = projectOf(rootId, path)
    const have = this.projects.get(project.key)
    if (have) {
      have.used = ++this.clock
      this.current = have
      return have
    }
    return this.build(project)
  }

  private async build(project: Project): Promise<ProjectIndex | null> {
    const my = this.gen
    const pi = new ProjectIndex(project)
    pi.used = ++this.clock
    this.projects.set(project.key, pi)
    this.current = pi
    this.evict()
    const listed = (await FileService.ListProjectFiles(project.rootId, project.dir).catch(() => [])) ?? []
    if (my !== this.gen || this.projects.get(project.key) !== pi) return pi
    // A folder that isn't a checkout can still hold checkouts; their files
    // belong to them, not to it.
    const files = listed
      .filter((f) => describeLanguage(f) && projectOf(project.rootId, f).key === project.key)
      .slice(0, MAX_FILES)
    pi.total = files.length
    if (!files.length) pi.status = 'ready'
    else this.send(files.map((path) => ({ project: project.key, rootId: project.rootId, path, build: true })), true)
    return pi
  }

  /** Keep at most MAX_PROJECTS: drop the ones used longest ago. */
  private evict() {
    while (this.projects.size > MAX_PROJECTS) {
      let oldest: ProjectIndex | undefined
      for (const p of this.projects.values()) {
        if (p !== this.current && (!oldest || p.used < oldest.used)) oldest = p
      }
      if (!oldest) return
      // Anything still queued for it is dropped when it comes back.
      this.projects.delete(oldest.project.key)
    }
  }

  /** Files changed on disk: re-index those in indexed projects a moment later. */
  onFsChanged(ev: FsChangedEvent) {
    if (!this.projects.size) return
    for (const ch of ev.changes ?? []) {
      for (const f of ch.files ?? []) {
        if (!describeLanguage(f)) continue
        const key = projectOf(ch.rootId, f).key
        if (this.projects.has(key)) this.pending.set(fileKey(ch.rootId, f), { project: key, rootId: ch.rootId, path: f })
      }
    }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      const byProject = new Map<string, FileJob[]>()
      for (const job of this.pending.values()) {
        const list = byProject.get(job.project)
        if (list) list.push(job)
        else byProject.set(job.project, [job])
      }
      this.pending.clear()
      for (const [key, files] of byProject) {
        const pi = this.projects.get(key)
        if (!pi) continue
        if (files.length > MAX_CHANGED) {
          // Branch switch or build: start this project over.
          const current = this.current
          this.projects.delete(key)
          void this.build(pi.project) // makes it current before it awaits anything
          if (current !== pi) this.current = current
        } else this.send(files)
      }
    }, 400)
  }

  /** Queue files on the worker, starting one if none is running. */
  private send(files: FileJob[], front = false) {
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
        for (const p of this.projects.values()) p.status = 'ready'
      }
      this.worker = worker
    }
    this.outstanding += files.length
    this.worker.postMessage({ files, front } satisfies IndexRequest)
  }

  private receive(files: FileSymbols[]) {
    for (const f of files) {
      const pi = this.projects.get(f.project)
      if (!pi) continue // dropped meanwhile
      pi.add(f)
      if (f.build) {
        pi.done++
        if (pi.status === 'indexing' && pi.done >= pi.total) pi.status = 'ready'
      }
    }
    this.outstanding -= files.length
    if (this.outstanding > 0) return
    // Nothing left. After full builds, drop the worker (and its heap) at
    // once; after changes, wait a little in case more follow.
    const built = [...this.projects.values()].every((p) => p.status === 'ready')
    if (built) this.stopWorker()
    else this.idleTimer = setTimeout(() => this.stopWorker(), IDLE_MS)
  }

  private stopWorker() {
    clearTimeout(this.idleTimer)
    this.worker?.terminate()
    this.worker = undefined
    this.outstanding = 0
  }
}

export const symbols = new SymbolIndex()
