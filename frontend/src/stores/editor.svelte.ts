// Editor store: the open tabs (files and diffs) and which one is active.
//
// "Preview" tabs work like in VS Code: single-clicking a file opens it in a
// temporary tab (shown in italics) that the next single-click replaces.
// Double-clicking, or scrolling in it, keeps it open for good.
import { fileKey, type FileChange, type Workspace, type OpenFile } from '../lib/api'

export type Reveal = { line: number; col: number; len: number; n: number }

export type FileTab = {
  kind: 'file'
  id: string
  rootId: string
  path: string
  preview: boolean
  scrollTop: number
  reveal?: Reveal
}

export type DiffTab = {
  kind: 'diff'
  id: string
  repoId: string
  change: FileChange
  mode: 'staged' | 'unstaged'
  preview: boolean
}

export type Tab = FileTab | DiffTab

class EditorStore {
  tabs = $state<Tab[]>([])
  activeId = $state<string | null>(null)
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

  openDiff(repoId: string, change: FileChange, mode: 'staged' | 'unstaged', _preview = false) {
    const preview = false
    const id = `d:${mode}:${repoId}:${change.path}`
    const existing = this.tabs.find((t) => t.id === id) as DiffTab | undefined
    if (existing) {
      existing.change = change
      if (!preview) existing.preview = false
    } else {
      this.insert({ kind: 'diff', id, repoId, change, mode, preview })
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
    if (this.activeId === id) this.activeId = this.tabs[Math.min(i, this.tabs.length - 1)]?.id ?? null
  }

  closeOthers(id: string) {
    this.tabs = this.tabs.filter((t) => t.id === id)
    this.activeId = id
  }

  closeAll() {
    this.tabs = []
    this.activeId = null
  }

  cycle(dir: 1 | -1) {
    if (this.tabs.length < 2) return
    const i = this.tabs.findIndex((t) => t.id === this.activeId)
    this.activeId = this.tabs[(i + dir + this.tabs.length) % this.tabs.length].id
  }

  setScroll(id: string, top: number) {
    const t = this.tabs.find((t) => t.id === id)
    if (t?.kind === 'file' && Math.abs(t.scrollTop - top) > 1) t.scrollTop = top
  }

  /** Drop tabs whose root folder was removed from the workspace. */
  pruneRoots(rootIds: Set<string>, repoIds: Set<string>) {
    const keep = this.tabs.filter((t) => (t.kind === 'file' ? rootIds.has(t.rootId) : repoIds.has(t.repoId)))
    if (keep.length !== this.tabs.length) {
      this.tabs = keep
      if (!keep.some((t) => t.id === this.activeId)) this.activeId = keep[0]?.id ?? null
    }
  }

  /** Reopen the tabs saved with a workspace. */
  restore(ws: Workspace | null) {
    const files: OpenFile[] = ws?.ui?.openFiles ?? []
    this.tabs = files.map((f) => ({ kind: 'file', id: 'f:' + fileKey(f.rootId, f.path), rootId: f.rootId, path: f.path, preview: false, scrollTop: f.scrollTop ?? 0 }))
    const a = ws?.ui?.activeFile
    this.activeId = a ? 'f:' + fileKey(a.rootId, a.path) : (this.tabs[0]?.id ?? null)
    if (!this.tabs.some((t) => t.id === this.activeId)) this.activeId = this.tabs[0]?.id ?? null
  }

  /** What gets saved: open file tabs (diffs aren't saved, they go stale). */
  snapshot() {
    const openFiles = this.tabs.filter((t): t is FileTab => t.kind === 'file').map((t) => ({ rootId: t.rootId, path: t.path, scrollTop: Math.round(t.scrollTop) }))
    const act = this.active
    const activeFile = act?.kind === 'file' ? { rootId: act.rootId, path: act.path } : null
    return { openFiles, activeFile }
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
