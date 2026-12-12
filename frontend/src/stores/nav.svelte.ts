// Navigation state for go-to-definition: where you came from (so ⌃- can take
// you back), the "several definitions" picker, and short status messages.
import { editor } from './editor.svelte'

export type Location = { rootId: string; path: string; line: number; col: number }

export type Candidate = Location & {
  len: number
  kind: string // function, class, type, ..., or "match" for search results
  preview: string
}

class NavStore {
  history = $state<Location[]>([])
  picker = $state<{ name: string; items: Candidate[] } | null>(null)
  notice = $state('')
  private noticeTimer: ReturnType<typeof setTimeout> | undefined

  /** Jump to a definition, remembering where we were. */
  jump(to: Candidate, from: Location | null) {
    if (from) this.history = [...this.history.slice(-49), from]
    this.picker = null
    editor.openFile(to.rootId, to.path, { preview: false, line: to.line, col: to.col, len: to.len })
  }

  /** Go back to where the last jump started (⌃-). */
  back() {
    const last = this.history.at(-1)
    if (!last) return this.say('Nothing to go back to')
    this.history = this.history.slice(0, -1)
    editor.openFile(last.rootId, last.path, { preview: false, line: last.line, col: last.col, len: 0 })
  }

  say(msg: string) {
    this.notice = msg
    clearTimeout(this.noticeTimer)
    this.noticeTimer = setTimeout(() => (this.notice = ''), 3000)
  }
}

export const nav = new NavStore()
