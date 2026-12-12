// Go-to-definition UI state: the "several definitions" picker and short
// status messages. Jumps go through editor.jumpTo, so ⌘[ / ⌘] (the editor's
// back/forward history) take you back and forth across them.
import { editor } from './editor.svelte'

export type Location = { rootId: string; path: string; line: number; col: number }

export type Candidate = Location & {
  len: number
  kind: string // function, class, type, ..., or "match" for search results
  preview: string
}

class NavStore {
  picker = $state<{ name: string; items: Candidate[]; from?: Location } | null>(null)
  notice = $state('')
  private noticeTimer: ReturnType<typeof setTimeout> | undefined

  /** Jump to a definition (recorded in back/forward history). */
  jump(to: Candidate, from?: Location) {
    this.picker = null
    editor.jumpTo(to, from)
  }

  say(msg: string) {
    this.notice = msg
    clearTimeout(this.noticeTimer)
    this.noticeTimer = setTimeout(() => (this.notice = ''), 3000)
  }
}

export const nav = new NavStore()
