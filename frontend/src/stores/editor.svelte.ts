// Editor store: the open tabs (files and diffs) and which one is active.
//
// "Preview" tabs work like in VS Code: single-clicking a file opens it in a
// temporary tab (shown in italics) that the next single-click replaces.
// Double-clicking, or scrolling in it, keeps it open for good.
import { FileService, fileKey, type FileChange, type Workspace, type OpenFile } from '../lib/api'
import { git } from './git.svelte'
import { compare } from './compare.svelte'

export type Reveal = { line: number; col: number; len: number; n: number }

export type FileTab = {
  kind: 'file'
  id: string
  rootId: string
  path: string
  preview: boolean
  scrollTop: number
  reveal?: Reveal
  /** Set by back/forward: put the cursor here (without scrolling) once loaded. */
  cursorAt?: { line: number; col: number; n: number }
}

/**
 * staged:   last commit ↔ staged copy
 * unstaged: staged copy ↔ working copy
 * compare:  where this branch split off from `base` ↔ working copy (or the
 *           last commit, when `uncommitted` is false)
 */
export type DiffMode = 'staged' | 'unstaged' | 'compare'

/** Which comparison a diff shows: its mode, plus the base branch for "compare". */
export type DiffSpec = { mode: DiffMode; base?: string; uncommitted?: boolean }

export type DiffTab = DiffSpec & {
  kind: 'diff'
  id: string
  repoId: string
  change: FileChange
  preview: boolean
  scrollTop?: number
}

/** The tab id of a diff. The same file in different comparisons gets separate tabs. */
export function diffId(repoId: string, path: string, spec: DiffSpec) {
  const how = spec.mode === 'compare' ? `compare:${spec.base}:${spec.uncommitted ? 'w' : 'h'}` : spec.mode
  return `d:${how}:${repoId}:${path}`
}

export type Tab = FileTab | DiffTab

/**
 * One step of back/forward history: just a location (which tab, plus cursor
 * line and scroll position). Never file contents or editor state, so 100
 * entries take a few kilobytes.
 */
export type NavEntry =
  | { kind: 'file'; rootId: string; path: string; line: number; col: number; scrollTop: number }
  | ({ kind: 'diff'; repoId: string; change: FileChange; scrollTop: number } & DiffSpec)

const MAX_HISTORY = 100

class EditorStore {
  tabs = $state<Tab[]>([])
  /** Tabs of Markdown files that show the rendered preview instead of the source (by tab id). */
  rendered = $state<Record<string, boolean>>({})
  private _activeId = $state<string | null>(null)

  /**
   * The active tab. Assigning it (clicking a tab, opening a file or diff,
   * Quick Open, a search result, ⌃Tab) is a user navigation and is recorded
   * in back/forward history. Internal changes (closing a tab, restoring a
   * workspace, back/forward itself) write _activeId directly instead.
   */
  get activeId() {
    return this._activeId
  }
  set activeId(id: string | null) {
    if (id && id !== this._activeId) this.record(id)
    this._activeId = id
  }

  // ---- back/forward history ----
  history = $state.raw<NavEntry[]>([])
  historyIndex = $state(-1)
  private navigating = false
  canGoBack = $derived(this.historyIndex > 0)
  canGoForward = $derived(this.historyIndex >= 0 && this.historyIndex < this.history.length - 1)
  /** Cursor position in the active file, for the status bar. */
  cursor = $state({ line: 1, col: 1 })
  /** Bumped per file when it changes on disk, so viewers reload it. */
  versions = $state<Record<string, number>>({})
  /** Bumped per repo when git status changes, so diff tabs reload. */
  repoVersions = $state<Record<string, number>>({})
  /** Language name of the active file (status bar). */
  language = $state('')
  eol = $state('')

  active = $derived(this.tabs.find((t) => t.id === this.activeId) ?? null)

  openFile(rootId: string, path: string, opts: { preview?: boolean; line?: number; col?: number; len?: number } = {}) {
    const id = 'f:' + fileKey(rootId, path)
    // Every opened file keeps its own tab (no replace-on-click "preview" tabs).
    const preview = false
    let tab = this.tabs.find((t) => t.id === id) as FileTab | undefined
    if (!tab) {
      tab = { kind: 'file', id, rootId, path, preview, scrollTop: 0 }
      this.insert(tab)
      tab = this.tabs.find((t) => t.id === id) as FileTab
    } else if (!preview) {
      tab.preview = false
    }
    if (opts.line) tab.reveal = { line: opts.line, col: opts.col ?? 0, len: opts.len ?? 0, n: (tab.reveal?.n ?? 0) + 1 }
    this.activeId = id
  }

  openDiff(repoId: string, change: FileChange, spec: DiffSpec) {
    const preview = false
    const id = diffId(repoId, change.path, spec)
    const existing = this.tabs.find((t) => t.id === id) as DiffTab | undefined
    if (existing) {
      existing.change = change
      if (!preview) existing.preview = false
    } else {
      const { mode, base, uncommitted } = spec
      this.insert({ kind: 'diff', id, repoId, change, mode, base, uncommitted, preview })
    }
    this.activeId = id
  }

  /** Adds a tab, replacing the current preview tab if the new one is a preview. */
  private insert(tab: Tab) {
    const at = this.tabs.findIndex((t) => t.id === this.activeId)
    if (tab.preview) {
      const p = this.tabs.findIndex((t) => t.preview)
      if (p >= 0) {
        this.tabs[p] = tab
        return
      }
    }
    this.tabs.splice(at + 1, 0, tab)
  }

  pin(id: string) {
    const t = this.tabs.find((t) => t.id === id)
    if (t) t.preview = false
  }

  close(id: string) {
    const i = this.tabs.findIndex((t) => t.id === id)
    if (i < 0) return
    this.tabs.splice(i, 1)
    if (this._activeId === id) this._activeId = this.tabs[Math.min(i, this.tabs.length - 1)]?.id ?? null
  }

  closeOthers(id: string) {
    this.tabs = this.tabs.filter((t) => t.id === id)
    this.activeId = id
  }

  closeAll() {
    this.tabs = []
    this._activeId = null
  }

  cycle(dir: 1 | -1) {
    if (this.tabs.length < 2) return
    const i = this.tabs.findIndex((t) => t.id === this.activeId)
    this.activeId = this.tabs[(i + dir + this.tabs.length) % this.tabs.length].id
  }

  setScroll(id: string, top: number) {
    const t = this.tabs.find((t) => t.id === id)
    if (t && Math.abs((t.scrollTop ?? 0) - top) > 1) t.scrollTop = top
  }

  /** Drop tabs whose root folder was removed from the workspace. */
  pruneRoots(rootIds: Set<string>, repoIds: Set<string>) {
    const keep = this.tabs.filter((t) => (t.kind === 'file' ? rootIds.has(t.rootId) : repoIds.has(t.repoId)))
    if (keep.length !== this.tabs.length) {
      this.tabs = keep
      if (!keep.some((t) => t.id === this._activeId)) this._activeId = keep[0]?.id ?? null
    }
    // Forget history entries in folders or repositories that are gone.
    const cur = this.history[this.historyIndex]
    const live = this.history.filter((e) => (e.kind === 'file' ? rootIds.has(e.rootId) : repoIds.has(e.repoId)))
    if (live.length !== this.history.length) {
      this.history = live
      const at = cur ? live.indexOf(cur) : -1
      this.historyIndex = at >= 0 ? at : live.length - 1
    }
  }

  /** Reopen the tabs saved with a workspace. */
  restore(ws: Workspace | null) {
    const files: OpenFile[] = ws?.ui?.openFiles ?? []
    this.tabs = files.map((f) => ({ kind: 'file', id: 'f:' + fileKey(f.rootId, f.path), rootId: f.rootId, path: f.path, preview: false, scrollTop: f.scrollTop ?? 0 }))
    const a = ws?.ui?.activeFile
    this._activeId = a ? 'f:' + fileKey(a.rootId, a.path) : (this.tabs[0]?.id ?? null)
    if (!this.tabs.some((t) => t.id === this._activeId)) this._activeId = this.tabs[0]?.id ?? null
    // History is per session and per workspace: start fresh.
    this.history = []
    this.historyIndex = -1
  }

  /** What gets saved: open file tabs (diffs aren't saved, they go stale). */
  snapshot() {
    const openFiles = this.tabs.filter((t): t is FileTab => t.kind === 'file').map((t) => ({ rootId: t.rootId, path: t.path, scrollTop: Math.round(t.scrollTop) }))
    const act = this.active
    const activeFile = act?.kind === 'file' ? { rootId: act.rootId, path: act.path } : null
    return { openFiles, activeFile }
  }

  /** The history location of an open tab. */
  private locationOf(id: string | null): NavEntry | null {
    const t = this.tabs.find((t) => t.id === id)
    if (!t) return null
    if (t.kind === 'file') {
      const here = id === this._activeId
      return { kind: 'file', rootId: t.rootId, path: t.path, line: here ? this.cursor.line : 1, col: here ? this.cursor.col : 1, scrollTop: t.scrollTop }
    }
    return { kind: 'diff', repoId: t.repoId, change: t.change, mode: t.mode, base: t.base, uncommitted: t.uncommitted, scrollTop: t.scrollTop ?? 0 }
  }

  private static same(a: NavEntry | undefined, b: NavEntry | undefined) {
    if (!a || !b || a.kind !== b.kind) return false
    if (a.kind === 'file' && b.kind === 'file') return a.rootId === b.rootId && a.path === b.path
    if (a.kind === 'diff' && b.kind === 'diff') return diffId(a.repoId, a.change.path, a) === diffId(b.repoId, b.change.path, b)
    return false
  }

  /** Save the latest cursor and scroll of the active tab into the current entry. */
  private captureCurrent() {
    const here = this.locationOf(this._activeId)
    const cur = this.history[this.historyIndex]
    if (here && EditorStore.same(cur, here)) {
      const copy = this.history.slice()
      copy[this.historyIndex] = here
      this.history = copy
    }
  }

  /** Called when the user activates another tab: add it to the history. */
  private record(nextId: string) {
    if (this.navigating) return
    const next = this.locationOf(nextId)
    if (!next) return
    this.captureCurrent()
    // Going somewhere new after going back drops the forward entries.
    let list = this.history.slice(0, this.historyIndex + 1)
    // Make sure the tab we're leaving is the current entry (it may not be,
    // e.g. after a tab was closed or right after a workspace opened).
    const here = this.locationOf(this._activeId)
    if (here && !EditorStore.same(list.at(-1), here)) list.push(here)
    if (!EditorStore.same(list.at(-1), next)) list.push(next)
    if (list.length > MAX_HISTORY) list = list.slice(list.length - MAX_HISTORY)
    this.history = list
    this.historyIndex = list.length - 1
  }

  private goBusy = false

  /** Go back (-1) or forward (+1). Entries that can't be opened any more are dropped. */
  async go(dir: -1 | 1) {
    if (this.goBusy) return
    this.goBusy = true
    try {
      this.captureCurrent()
      let i = this.historyIndex + dir
      while (i >= 0 && i < this.history.length) {
        const entry = this.history[i]
        if (await this.openEntry(entry)) {
          this.historyIndex = this.history.indexOf(entry)
          return
        }
        // Gone (file deleted, folder removed, change no longer in git status):
        // drop it and keep going in the same direction.
        const list = this.history.slice()
        list.splice(i, 1)
        this.history = list
        if (i < this.historyIndex) this.historyIndex--
        if (dir < 0) i--
      }
    } finally {
      this.goBusy = false
    }
  }

  back = () => this.go(-1)
  forward = () => this.go(1)

  /**
   * Go to definition: record exactly where we are and where we're going (even
   * within the same file, e.g. a local variable), then open the target. ⌘[
   * and ⌘] then step through definition jumps like any other navigation.
   */
  jumpTo(
    to: { rootId: string; path: string; line: number; col: number; len: number },
    from?: { rootId: string; path: string; line: number; col: number },
  ) {
    this.captureCurrent()
    let list = this.history.slice(0, this.historyIndex + 1)
    let here = this.locationOf(this._activeId)
    // A ⌘-click doesn't move the cursor, so use the clicked spot as "where we were".
    if (from && here?.kind === 'file') here = { ...here, line: from.line, col: from.col + 1 }
    const last = list.at(-1)
    const sameSpot = (a: NavEntry | undefined, b: NavEntry) =>
      !!a && EditorStore.same(a, b) && (a.kind !== 'file' || b.kind !== 'file' || a.line === b.line)
    if (here && !sameSpot(last, here)) list.push(here)
    list.push({ kind: 'file', rootId: to.rootId, path: to.path, line: to.line, col: to.col + 1, scrollTop: 0 })
    if (list.length > MAX_HISTORY) list = list.slice(list.length - MAX_HISTORY)
    this.history = list
    this.historyIndex = list.length - 1
    this.navigating = true
    try {
      this.openFile(to.rootId, to.path, { line: to.line, col: to.col, len: to.len })
    } finally {
      this.navigating = false
    }
  }

  /** Reopen a history entry and restore its position. False if it's gone. */
  private async openEntry(e: NavEntry): Promise<boolean> {
    if (e.kind === 'file') {
      // Cheap existence check: list the parent folder (no file contents read).
      const slash = e.path.lastIndexOf('/')
      const dir = slash < 0 ? '' : e.path.slice(0, slash)
      const name = e.path.slice(slash + 1)
      try {
        const entries = (await FileService.ListDir(e.rootId, dir, true)) ?? []
        if (!entries.some((x) => x.name === name && !x.isDir)) return false
      } catch {
        return false
      }
      const id = 'f:' + fileKey(e.rootId, e.path)
      const alreadyShowing = this._activeId === id
      this.navigating = true
      try {
        this.openFile(e.rootId, e.path)
      } finally {
        this.navigating = false
      }
      const tab = this.tabs.find((t) => t.id === id) as FileTab | undefined
      if (tab && alreadyShowing) {
        // Same file is already on screen (a jump within one file): it won't
        // reload, so scroll to the saved spot directly.
        tab.reveal = { line: e.line, col: Math.max(0, e.col - 1), len: 0, n: (tab.reveal?.n ?? 0) + 1 }
      } else if (tab) {
        tab.reveal = undefined // restore the exact spot, not an old search hit
        tab.scrollTop = e.scrollTop
        tab.cursorAt = { line: e.line, col: e.col, n: (tab.cursorAt?.n ?? 0) + 1 }
      }
      return true
    }
    // A diff: the change must still be in git status (or, for a branch
    // comparison, in the comparison's file list if it's loaded).
    let change: FileChange | undefined
    if (e.mode === 'compare') {
      const c = compare.results[e.repoId]
      change = c && c.base === e.base && c.uncommitted === !!e.uncommitted ? c.files.find((f) => f.path === e.change.path) : e.change
    } else {
      const repo = git.repoById(e.repoId)
      const list = e.mode === 'staged' ? repo?.staged : repo?.unstaged
      change = list?.find((c) => c.path === e.change.path)
    }
    if (!change) return false
    this.navigating = true
    try {
      this.openDiff(e.repoId, change, e)
    } finally {
      this.navigating = false
    }
    const tab = this.tabs.find((t) => t.id === diffId(e.repoId, change.path, e))
    if (tab) tab.scrollTop = e.scrollTop
    return true
  }

  bumpFile(rootId: string, path: string) {
    const k = fileKey(rootId, path)
    this.versions[k] = (this.versions[k] ?? 0) + 1
  }

  bumpRepo(repoId: string) {
    this.repoVersions[repoId] = (this.repoVersions[repoId] ?? 0) + 1
  }
}

export const editor = new EditorStore()
