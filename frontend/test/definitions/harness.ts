// Runs the real go-to-definition code (lib/definitions.ts and everything it
// uses, the symbol index store included) in Node, against folders on disk.
// The Go services, the workspace/git/nav stores and the web worker are
// replaced: see stubs/ and run.mjs.
import { EditorState } from '@codemirror/state'
import { ensureSyntaxTree } from '@codemirror/language'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { env, type StubRepo, type StubRoot } from './stubs/env'
import { nav, type Outcome } from './stubs/nav'
import { goToDefinitionAt } from '../../src/lib/definitions'
import { symbols } from '../../src/stores/symbols.svelte'
import { loadLanguage } from '../../src/lib/languages'
import * as indexer from '../../src/workers/indexer'

// The indexing "worker" runs in this process: same code, same messages.
let worker: FakeWorker | null = null
class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  constructor() {
    worker = this
  }
  postMessage(msg: { files: any[]; front?: boolean }) {
    indexer.enqueue(msg.files, msg.front)
  }
  terminate() {
    if (worker === this) worker = null
  }
}
Object.assign(globalThis, {
  Worker: FakeWorker,
  self: globalThis,
  postMessage: (data: unknown) => {
    const w = worker
    setTimeout(() => w?.onmessage?.({ data }))
  },
})

export { env, symbols }
export type { Outcome }

/** Open a workspace: its folders and the git checkouts in them. */
export function workspaceOf(roots: StubRoot[], repos: StubRepo[]) {
  env.roots = roots
  env.repos = repos
  symbols.clear()
}

/** Index the project a file is in and wait until it's done. */
export async function indexed(rootId: string, path: string, timeoutMs = 600_000) {
  const s = symbols as any
  // Before per-project indexing (0.6.6 and earlier) the whole workspace was
  // indexed at once; measure.ts runs against both.
  const pi = s.ensure ? await s.ensure(rootId, path) : (await s.rebuild(), s)
  const start = Date.now()
  while (pi && pi.status !== 'ready') {
    if (Date.now() - start > timeoutMs) throw new Error('indexing timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
  return pi
}

/** ⌘-click: the `occ`-th whole-word `word` on 1-based `line` (or at `pos`). */
export async function click(rootId: string, path: string, where: { line: number; word: string; occ?: number } | { pos: number }): Promise<Outcome | null> {
  const root = env.roots.find((r) => r.id === rootId)!
  const text = readFileSync(join(root.path, path), 'utf8')
  const { ext } = await loadLanguage(path)
  const state = EditorState.create({ doc: text, extensions: [ext] })
  ensureSyntaxTree(state, state.doc.length, 60_000)
  let pos: number
  if ('pos' in where) pos = where.pos
  else {
    const l = state.doc.line(where.line)
    const re = new RegExp(`(?<![\\w$])${where.word.replace(/\$/g, '\\$')}(?![\\w$])`, 'g')
    let m: RegExpExecArray | null
    let k = 0
    pos = -1
    while ((m = re.exec(l.text))) if (k++ === (where.occ ?? 0)) { pos = l.from + m.index; break }
    if (pos < 0) throw new Error(`${where.word} not on line ${where.line} of ${path}`)
  }
  nav.last = null
  await goToDefinitionAt({ state } as any, pos, { rootId, path })
  return nav.last
}
