// Terminals store: the open terminals, which one is showing, and the loop that
// brings their output from the backend (see services/terminal.go).
//
// Every terminal belongs to the workspace it was opened in. Switching workspace
// hides its terminals, but they keep running and are there when you come back.
import type { ILink, Terminal as XTerm } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'
import type { SearchAddon } from '@xterm/addon-search'
import { TerminalService, errorText, openExternal, type TerminalOutput } from '../lib/api'
import { findLinks } from '../lib/terminalLinks'
import { terminalTheme } from '../lib/terminalTheme'
import { isMac, mod } from '../lib/keys'
import { workspace } from './workspace.svelte'
import { editor } from './editor.svelte'
import { git } from './git.svelte'
import { nav } from './nav.svelte'

const SCROLLBACK = 5000 // lines kept per terminal

/** A folder to start a terminal in. */
export type Place = { rootId: string; path: string }

export class Term {
  /** Key for lists; the backend's id is known only once the shell runs. */
  readonly key = crypto.randomUUID()
  /** Name the program running in it gave the terminal, if any. */
  title = $state('')
  /** Printed something while another terminal was showing. */
  unread = $state(false)
  ended = $state(false)

  readonly el = document.createElement('div')
  private id = ''
  private startedAt = 0
  private opened = false
  private typed = '' // not sent yet
  private sending = false
  private resizeTimer: ReturnType<typeof setTimeout> | undefined

  constructor(
    readonly workspaceId: string,
    readonly place: Place,
    readonly name: string,
    readonly dir: string,
    readonly xterm: XTerm,
    private readonly fitAddon: FitAddon,
    readonly search: SearchAddon,
  ) {
    this.el.className = 'term'
  }

  /** Show it inside host. The first time, this also starts the shell, which needs to know the size. */
  show(host: HTMLElement) {
    host.replaceChildren(this.el)
    this.unread = false
    if (!this.opened) {
      this.opened = true
      this.xterm.open(this.el)
      this.fit()
      void this.start()
    } else this.fit()
  }

  fit() {
    if (this.el.isConnected && this.el.clientHeight > 0) this.fitAddon.fit()
  }

  private async start() {
    const { xterm } = this
    xterm.onData((data) => this.type(data))
    xterm.onTitleChange((t) => (this.title = t))
    xterm.onResize(() => {
      clearTimeout(this.resizeTimer)
      this.resizeTimer = setTimeout(() => this.id && !this.ended && void TerminalService.Resize(this.id, xterm.cols, xterm.rows).catch(() => {}), 60)
    })
    xterm.registerLinkProvider({ provideLinks: (y, done) => void this.links(y).then(done, () => done(undefined)) })
    const { cols, rows } = xterm
    try {
      const info = await TerminalService.Start(this.place.rootId, this.place.path, cols, rows)
      this.id = info!.id
      this.startedAt = Date.now()
      if (this.ended) return void TerminalService.Close(this.id) // closed meanwhile
      if (cols !== xterm.cols || rows !== xterm.rows) void TerminalService.Resize(this.id, xterm.cols, xterm.rows).catch(() => {})
      terminals.started(this.id, this)
      this.type('')
    } catch (e) {
      this.ended = true
      xterm.write(`Couldn't start a terminal: ${errorText(e)}`)
    }
  }

  /** Send typed text. One call at a time, so that it arrives in order. */
  private async type(data: string) {
    this.typed += data
    if (this.sending || !this.id) return
    this.sending = true
    while (this.typed && !this.ended) {
      const next = this.typed
      this.typed = ''
      await TerminalService.Write(this.id, next).catch(() => {})
    }
    this.sending = false
  }

  /** Handle output; resolves when it has been drawn. */
  async receive(out: TerminalOutput) {
    if (out.data) {
      const bytes = Uint8Array.from(atob(out.data), (c) => c.charCodeAt(0))
      await new Promise<void>((done) => this.xterm.write(bytes, done))
      if (terminals.active !== this || !terminals.visible) this.unread = true
    }
    if (out.exited) {
      this.ended = true
      // A shell that fails right away (a broken .zshrc, say) has something to tell.
      if (out.code !== 0 && Date.now() - this.startedAt < 2000) this.xterm.write(`\r\n[The shell ended with code ${out.code}]`)
      else terminals.remove(this)
    }
  }

  async busy() {
    return !!this.id && !this.ended && (await TerminalService.Busy(this.id).catch(() => false))
  }

  dispose() {
    const running = this.id && !this.ended
    this.ended = true
    clearTimeout(this.resizeTimer)
    if (running) void TerminalService.Close(this.id).catch(() => {})
    this.xterm.dispose()
    this.el.remove()
  }

  // ---- links ----

  /** The links on screen line y (1-based), following text that wraps onto more lines. */
  private async links(y: number): Promise<ILink[] | undefined> {
    const buffer = this.xterm.buffer.active
    let first = y - 1
    while (first > 0 && y - first < 20 && buffer.getLine(first)?.isWrapped) first--
    let text = ''
    const at: { x: number; y: number }[] = [] // the cell each character of text is in
    for (let row = first; row < first + 40; row++) {
      const line = buffer.getLine(row)
      if (!line || (row > first && !line.isWrapped)) break
      for (let x = 0; x < line.length; x++) {
        const cell = line.getCell(x)
        if (!cell || cell.getWidth() === 0) continue // second half of a wide character
        const chars = cell.getChars() || ' '
        for (let i = 0; i < chars.length; i++) at.push({ x: x + 1, y: row + 1 })
        text += chars
      }
    }
    const found = findLinks(text).filter((l) => at[l.start].y <= y && at[l.end - 1].y >= y)
    const paths = [...new Set(found.flatMap((l) => (l.path ? [l.path] : [])))]
    const files = paths.length ? ((await TerminalService.FindFiles(this.id, paths)) ?? []) : []
    const links: ILink[] = []
    for (const l of found) {
      const file = l.path ? files[paths.indexOf(l.path)] : null
      if (!l.url && !file) continue
      links.push({
        text: text.slice(l.start, l.end),
        range: { start: at[l.start], end: at[l.end - 1] },
        hover: () => (this.el.title = `${isMac ? '⌘' : 'Ctrl'}-click to open`),
        leave: () => (this.el.title = ''),
        activate: (e) => {
          if (!mod(e)) return
          if (l.url) openExternal(l.url)
          else if (file) editor.openFile(file.rootId, file.path, { line: l.line, col: l.col ? l.col - 1 : 0 })
        },
      })
    }
    return links
  }
}

class TerminalsStore {
  /** False where the backend can't run terminals (server mode, Windows). */
  available = $state(false)
  visible = $state(false)
  height = $state(260)
  finding = $state(false)
  /** Something is still running in it: asking whether to close it anyway. */
  closing = $state.raw<Term | null>(null)
  /** Goes up to move keyboard focus into the terminal. */
  focusRequest = $state(0)

  private all = $state.raw<Term[]>([])
  private activeKeys = $state<Record<string, string>>({}) // workspace id -> terminal key

  /** The open workspace's terminals. */
  list = $derived(this.all.filter((t) => t.workspaceId === workspace.current?.id))
  active = $derived(this.list.find((t) => t.key === this.activeKeys[workspace.current?.id ?? '']) ?? this.list.at(-1) ?? null)

  private session = 0
  private polling = false
  private byId = new Map<string, Term>()
  private early = new Map<string, TerminalOutput[]>() // output that arrived before Start's answer

  async init() {
    try {
      if (!(await TerminalService.Available())) return
      this.session = await TerminalService.Reset()
      this.available = true
    } catch {
      return
    }
    // The theme picker changes this attribute, also while previewing.
    new MutationObserver(() => {
      const theme = terminalTheme()
      for (const t of this.all) t.xterm.options.theme = theme
    }).observe(document.documentElement, { attributeFilter: ['data-theme'] })
  }

  /** Open a new terminal, by default where the file you're looking at lives. */
  async open(place: Place | null = this.defaultPlace()) {
    const ws = workspace.current
    const root = place && workspace.rootsById.get(place.rootId)
    if (!this.available || !ws || !place || !root) return
    this.visible = true
    const { Terminal, FitAddon, SearchAddon } = await import('../lib/xterm')
    const xterm = new Terminal({
      scrollback: SCROLLBACK,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono'),
      fontSize: 12,
      lineHeight: 1.15,
      cursorBlink: true,
      theme: terminalTheme(),
      // Links that programs mark up themselves. Only web addresses.
      linkHandler: { activate: (e, url) => mod(e) && /^https?:\/\//i.test(url) && openExternal(url) },
    })
    const fit = new FitAddon()
    const search = new SearchAddon()
    xterm.loadAddon(fit)
    xterm.loadAddon(search)
    const base = place.path.split('/').at(-1) || root.label
    const names = new Set(this.all.filter((t) => t.workspaceId === ws.id).map((t) => t.name))
    let name = base
    for (let n = 2; names.has(name); n++) name = `${base} ${n}`
    const term = new Term(ws.id, place, name, root.path + (place.path && '/' + place.path), xterm, fit, search)
    this.all = [...this.all, term]
    this.activate(term)
  }

  activate(t: Term) {
    this.activeKeys[t.workspaceId] = t.key
    t.unread = false
    this.closing = null
    this.visible = true
    this.focusRequest++
  }

  /** Switch to the next (1) or previous (-1) terminal. */
  cycle(by: number) {
    const i = this.list.indexOf(this.active!)
    if (i >= 0) this.activate(this.list[(i + by + this.list.length) % this.list.length])
  }

  /** Show the panel, move into it, or hide it, depending on where you are. */
  toggle(inPanel: boolean) {
    if (!this.available) return
    if (this.visible && (inPanel || !this.active)) this.hide()
    else if (this.active) this.activate(this.active)
    else void this.open()
  }

  hide() {
    this.visible = this.finding = false
    this.closing = null
  }

  /** Close a terminal, asking first if something is running in it. */
  async close(t: Term) {
    if (!(await t.busy())) return this.remove(t)
    this.activeKeys[t.workspaceId] = t.key
    this.closing = t
  }

  remove(t: Term) {
    if (!this.all.includes(t)) return
    const i = this.list.indexOf(t)
    const wasActive = this.active === t
    if (this.closing === t) this.closing = null
    this.all = this.all.filter((x) => x !== t)
    for (const [id, x] of this.byId) if (x === t) this.byId.delete(id)
    t.dispose()
    if (i < 0) return
    if (this.list.length === 0) this.hide()
    else if (wasActive) {
      const next = this.list[Math.min(i, this.list.length - 1)]
      if (this.visible) this.activate(next)
      else this.activeKeys[next.workspaceId] = next.key
    }
  }

  /** Shortcuts that apply while the keyboard is in the panel. Returns true if it was one. */
  onKey(e: KeyboardEvent): boolean {
    const k = e.key.toLowerCase()
    // Elsewhere than on a Mac, Ctrl+letter belongs to the shell: add Shift.
    const cmd = isMac ? e.metaKey && !e.ctrlKey && !e.altKey : e.ctrlKey && e.shiftKey && !e.altKey
    const plain = cmd && (!isMac || !e.shiftKey)
    if (e.ctrlKey && e.key === 'Tab') this.cycle(e.shiftKey ? -1 : 1)
    else if (cmd && e.shiftKey && e.code === 'BracketLeft') this.cycle(-1)
    else if (cmd && e.shiftKey && e.code === 'BracketRight') this.cycle(1)
    else if (plain && k === 't') void this.open(this.active?.place)
    else if (plain && k === 'w') this.active && void this.close(this.active)
    else if (plain && k === 'k') this.active?.xterm.clear()
    else if (plain && k === 'f') this.finding = true
    else if (plain && /^Digit[1-9]$/.test(e.code)) {
      const t = this.list[Number(e.code[5]) - 1]
      if (t) this.activate(t)
    } else return false
    return true
  }

  /** The workspace was switched. */
  restore(height: number | undefined) {
    this.height = height || 260
    this.finding = false
    this.closing = null
    if (this.list.length === 0) this.visible = false
  }

  // ---- places ----

  /** The place in the workspace for a folder on disk: itself, or the workspace folder inside it. */
  placeOf(dir: string): Place | null {
    const roots = (workspace.current?.roots ?? []).filter((r) => !r.missing)
    let best: Place | null = null
    let length = -1
    for (const r of roots) {
      if (r.path.length <= length || (dir !== r.path && !dir.startsWith(r.path + '/'))) continue
      best = { rootId: r.id, path: dir.slice(r.path.length + 1) }
      length = r.path.length
    }
    const inside = roots.find((r) => r.path.startsWith(dir + '/'))
    return best ?? (inside ? { rootId: inside.id, path: '' } : null)
  }

  /** The repository (or worktree) of the active file or diff, else the first folder. */
  private defaultPlace(): Place | null {
    const t = editor.active
    if (t?.kind === 'diff') {
      const top = git.repoById(t.repoId)?.top
      const place = top && this.placeOf(top)
      if (place) return place
    } else if (t?.kind === 'file') {
      const root = workspace.rootsById.get(t.rootId)
      if (root) {
        const file = `${root.path}/${t.path}`
        const tops = git.repos.map((r) => r.top).filter((top) => top.startsWith(root.path + '/') && file.startsWith(top + '/'))
        const top = tops.sort((a, b) => b.length - a.length)[0]
        return { rootId: root.id, path: top ? top.slice(root.path.length + 1) : '' }
      }
    }
    const first = workspace.current?.roots?.find((r) => !r.missing)
    if (!first) nav.say('Add a folder to open a terminal in')
    return first ? { rootId: first.id, path: '' } : null
  }

  // ---- output ----

  started(id: string, t: Term) {
    this.byId.set(id, t)
    const early = this.early.get(id)
    this.early.delete(id)
    void (async () => {
      for (const out of early ?? []) await t.receive(out)
      void this.poll()
    })()
  }

  /** Keep asking for output while any terminal is running. */
  private async poll() {
    if (this.polling) return
    this.polling = true
    while (this.byId.size > 0) {
      try {
        const outs = (await TerminalService.Poll(this.session)) ?? []
        await Promise.all(
          outs.map((out) => {
            const t = this.byId.get(out.id)
            if (out.exited) this.byId.delete(out.id)
            if (t) return t.receive(out)
            this.early.set(out.id, [...(this.early.get(out.id) ?? []), out])
          }),
        )
      } catch {
        await new Promise((r) => setTimeout(r, 1000))
      }
    }
    this.early.clear()
    this.polling = false
  }
}

export const terminals = new TerminalsStore()
