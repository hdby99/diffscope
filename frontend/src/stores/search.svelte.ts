// Search store: the query, and results as they stream in from the backend.
import { SearchService, Ev, on, errorText, fileKey, type Match, type SearchBatch, type SearchDone, type SearchError } from '../lib/api'

export type SearchRow =
  | { kind: 'root'; key: string; rootId: string; count: number }
  | { kind: 'file'; key: string; rootId: string; path: string; count: number; collapsed: boolean }
  | { kind: 'match'; key: string; match: Match }

class SearchStore {
  text = $state('')
  regex = $state(false)
  caseSensitive = $state(false)
  wholeWord = $state(false)
  include = $state('')
  exclude = $state('')
  showFilters = $state(false)
  /** Root IDs to search; empty = all roots. */
  roots = $state<string[]>([])

  matches = $state.raw<Match[]>([])
  running = $state(false)
  done = $state<SearchDone | null>(null)
  error = $state('')
  collapsed = $state.raw<Set<string>>(new Set())

  private id = ''
  // Events can arrive before Start() has returned the search ID; hold them here.
  private early = new Map<string, { matches: Match[]; done?: SearchDone; error?: string }>()
  private awaiting = false
  private timer: ReturnType<typeof setTimeout> | undefined

  /** Results grouped root -> file -> match, flattened for the virtual list. */
  rows = $derived.by(() => {
    const byRoot = new Map<string, Map<string, Match[]>>()
    for (const m of this.matches) {
      let files = byRoot.get(m.rootId)
      if (!files) byRoot.set(m.rootId, (files = new Map()))
      let list = files.get(m.path)
      if (!list) files.set(m.path, (list = []))
      list.push(m)
    }
    const out: SearchRow[] = []
    const multiRoot = byRoot.size > 1
    for (const [rootId, files] of byRoot) {
      if (multiRoot) {
        let count = 0
        for (const l of files.values()) count += l.length
        out.push({ kind: 'root', key: 'r:' + rootId, rootId, count })
      }
      for (const [path, list] of files) {
        const key = fileKey(rootId, path)
        const collapsed = this.collapsed.has(key)
        out.push({ kind: 'file', key: 'f:' + key, rootId, path, count: list.length, collapsed })
        if (!collapsed) for (const m of list) out.push({ kind: 'match', key: `m:${key}:${m.line}:${m.col}`, match: m })
      }
    }
    return out
  })

  fileCount = $derived(new Set(this.matches.map((m) => fileKey(m.rootId, m.path))).size)

  init() {
    on<SearchBatch>(Ev.SearchResults, (b) => {
      if (b.id === this.id) this.matches = this.matches.concat(b.matches ?? [])
      else if (this.awaiting) this.stash(b.id).matches.push(...(b.matches ?? []))
    })
    on<SearchDone>(Ev.SearchDone, (d) => {
      if (this.awaiting && d.id !== this.id) this.stash(d.id).done = d
      if (d.id === this.id) {
        this.done = d
        this.running = false
      }
    })
    on<SearchError>(Ev.SearchError, (e) => {
      if (this.awaiting && e.id !== this.id) this.stash(e.id).error = e.message
      if (e.id === this.id) {
        this.error = e.message
        this.running = false
      }
    })
  }

  /** Run the search 250 ms after the last keystroke. */
  schedule() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.run(), 250)
  }

  async run() {
    clearTimeout(this.timer)
    this.matches = []
    this.done = null
    this.error = ''
    this.collapsed = new Set()
    if (!this.text) {
      this.running = false
      if (this.id) void SearchService.Cancel(this.id)
      this.id = ''
      return
    }
    const split = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean)
    this.running = true
    this.awaiting = true
    this.early.clear()
    try {
      const id = await SearchService.Start({
        text: this.text,
        regex: this.regex,
        caseSensitive: this.caseSensitive,
        wholeWord: this.wholeWord,
        include: split(this.include),
        exclude: split(this.exclude),
        roots: this.roots,
      })
      this.id = id
      const held = this.early.get(id)
      if (held) {
        this.matches = held.matches
        if (held.done) {
          this.done = held.done
          this.running = false
        }
        if (held.error) {
          this.error = held.error
          this.running = false
        }
      }
    } catch (e) {
      this.error = errorText(e)
      this.running = false
    } finally {
      this.awaiting = false
      this.early.clear()
    }
  }

  private stash(id: string) {
    let s = this.early.get(id)
    if (!s) this.early.set(id, (s = { matches: [] }))
    return s
  }

  toggleCollapsed(key: string) {
    const s = new Set(this.collapsed)
    if (s.has(key)) s.delete(key)
    else s.add(key)
    this.collapsed = s
  }

  toggleRoot(rootId: string, allIds: string[]) {
    const current = this.roots.length ? new Set(this.roots) : new Set(allIds)
    if (current.has(rootId)) current.delete(rootId)
    else current.add(rootId)
    // "everything selected" and "nothing selected" both mean: search all roots
    this.roots = current.size === allIds.length || current.size === 0 ? [] : [...current]
    void this.run()
  }

  reset() {
    this.roots = []
    this.text = ''
    void this.run()
  }
}

export const search = new SearchStore()
