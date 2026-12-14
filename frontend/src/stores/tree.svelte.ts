// File tree store.
//
// The tree is never loaded all at once: a folder's contents are fetched from
// the backend the first time you expand it. `rows` flattens the expanded part
// of the tree into a simple list, which the virtual list draws (only the rows
// currently on screen are turned into HTML, so huge folders stay fast).
import { FileService, WatcherService, errorText, fileKey, type Entry, type Root, type FsChangedEvent } from '../lib/api'

export type TreeRow =
  | { kind: 'root'; key: string; root: Root; expanded: boolean }
  | { kind: 'entry'; key: string; rootId: string; entry: Entry; depth: number; expanded: boolean }
  | { kind: 'note'; key: string; depth: number; text: string }

class TreeStore {
  roots = $state.raw<Root[]>([])
  /** Loaded folder contents, keyed by "rootId:folderPath" ("" = the root). */
  children = $state.raw<Record<string, Entry[]>>({})
  expanded = $state.raw<Record<string, boolean>>({})
  errors = $state.raw<Record<string, string>>({})
  selected = $state<string | null>(null)
  showIgnored = $state(false)
  /** Set to ask the tree component to scroll a row into view. */
  revealKey = $state<{ key: string; n: number } | null>(null)

  rows = $derived.by(() => {
    const out: TreeRow[] = []
    const walk = (rootId: string, dir: string, depth: number) => {
      const key = fileKey(rootId, dir)
      const err = this.errors[key]
      if (err) return void out.push({ kind: 'note', key: key + '#err', depth, text: err })
      const kids = this.children[key]
      if (!kids) return void out.push({ kind: 'note', key: key + '#loading', depth, text: 'Loading…' })
      if (kids.length === 0 && depth > 0) return void out.push({ kind: 'note', key: key + '#empty', depth, text: 'Empty folder' })
      for (const e of kids) {
        const k = fileKey(rootId, e.path)
        const open = e.isDir && !!this.expanded[k]
        out.push({ kind: 'entry', key: k, rootId, entry: e, depth, expanded: open })
        if (open) walk(rootId, e.path, depth + 1)
      }
    }
    // With a single folder there is no root header row (like VS Code).
    const single = this.roots.length === 1 && !this.roots[0].missing
    for (const root of this.roots) {
      const key = fileKey(root.id, '')
      const open = single || (!root.missing && this.expanded[key] !== false) // roots start expanded
      if (!single) out.push({ kind: 'root', key, root, expanded: open })
      if (open) walk(root.id, '', 1)
    }
    return out
  })

  /** Called when the workspace's folders change. Keeps state for roots that stay. */
  setRoots(roots: Root[], resetAll: boolean) {
    const keep = new Set(resetAll ? [] : roots.map((r) => r.id))
    const filter = <T>(rec: Record<string, T>) =>
      Object.fromEntries(Object.entries(rec).filter(([k]) => keep.has(k.slice(0, k.indexOf(':')))))
    this.children = filter(this.children)
    this.expanded = filter(this.expanded)
    this.errors = {}
    this.roots = roots
    for (const r of roots) if (!r.missing && this.expanded[fileKey(r.id, '')] !== false) void this.load(r.id, '')
  }

  async load(rootId: string, dir: string) {
    const key = fileKey(rootId, dir)
    try {
      const entries = (await FileService.ListDir(rootId, dir, this.showIgnored)) ?? []
      this.children = { ...this.children, [key]: entries }
      if (this.errors[key]) {
        const { [key]: _, ...rest } = this.errors
        this.errors = rest
      }
    } catch (e) {
      this.errors = { ...this.errors, [key]: errorText(e) }
    }
  }

  async toggle(rootId: string, dir: string, force?: boolean) {
    const key = fileKey(rootId, dir)
    const isRoot = dir === ''
    const open = isRoot ? this.expanded[key] !== false : !!this.expanded[key]
    const next = force ?? !open
    this.expanded = { ...this.expanded, [key]: next }
    if (next) {
      void WatcherService.ExpandDir(rootId, dir)
      if (!this.children[key]) await this.load(rootId, dir)
    }
  }

  /** Expand every parent folder of a file, select it and scroll to it. */
  private revealSeq = 0

  async reveal(rootId: string, path: string) {
    const seq = ++this.revealSeq
    const parts = path.split('/')
    await this.toggle(rootId, '', true)
    for (let i = 1; i < parts.length; i++) await this.toggle(rootId, parts.slice(0, i).join('/'), true)
    if (seq !== this.revealSeq) return // another file was opened meanwhile
    const key = fileKey(rootId, path)
    this.selected = key
    this.revealKey = { key, n: (this.revealKey?.n ?? 0) + 1 }
  }

  collapseAll() {
    this.expanded = Object.fromEntries(this.roots.map((r) => [fileKey(r.id, ''), true]))
  }

  async setShowIgnored(v: boolean) {
    this.showIgnored = v
    await Promise.all(Object.keys(this.children).map((k) => {
      const i = k.indexOf(':')
      return this.load(k.slice(0, i), k.slice(i + 1))
    }))
  }

  /** Files changed on disk: reload the folders we have loaded that changed. */
  onFsChanged(ev: FsChangedEvent) {
    for (const ch of ev.changes ?? []) {
      for (const dir of ch.dirs ?? []) {
        if (this.children[fileKey(ch.rootId, dir)]) void this.load(ch.rootId, dir)
      }
      // A deleted folder that was loaded: drop it (it'll show as gone after the parent reloads).
      for (const f of ch.files ?? []) {
        const key = fileKey(ch.rootId, f)
        if (this.children[key]) void this.load(ch.rootId, f)
      }
    }
  }
}

export const tree = new TreeStore()
