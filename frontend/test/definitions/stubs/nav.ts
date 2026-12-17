// Records what go-to-definition decided instead of opening anything.
export type Outcome =
  | { kind: 'jump'; rootId: string; path: string; line: number }
  | { kind: 'picker'; items: { rootId: string; path: string; line: number }[] }
  | { kind: 'say'; msg: string }

export const nav = {
  last: null as Outcome | null,
  notice: '',
  jump(to: any) {
    this.last = { kind: 'jump', rootId: to.rootId, path: to.path, line: to.line }
  },
  set picker(p: any) {
    if (p) this.last = { kind: 'picker', items: p.items.map((c: any) => ({ rootId: c.rootId, path: c.path, line: c.line })) }
  },
  get picker() {
    return null
  },
  say(msg: string) {
    this.notice = msg
    if (!msg.startsWith('Searching')) this.last = { kind: 'say', msg }
  },
}
