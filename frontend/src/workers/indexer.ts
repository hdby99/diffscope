// Reads and parses files for the symbol index, off the UI thread. File texts,
// parse trees and parsers live on this worker's heap and go away with it.
import { Text } from '@codemirror/state'
import { LRLanguage, type LanguageSupport } from '@codemirror/language'
import type { Parser } from '@lezer/common'
import { FileService } from '../../bindings/diffscope/services'
import type { FileJob, FileSymbols, IndexResponse } from '../lib/indexProtocol'
import { describeLanguage, loadLanguage } from '../lib/languages'
import { extractSymbols, indexable, type Sym } from '../lib/symbols'

const MAX_FILE_BYTES = 1 << 20 // 1 MB
const CONCURRENCY = 6
const BATCH = 50

// The Wails runtime builds its request URL from window.location, and workers
// have no `window`. Nothing else the bindings use here is missing.
Object.assign(globalThis, { window: globalThis })

const parsers = new Map<string, Promise<Parser | null>>()
const queue: FileJob[] = []
let next = 0
let active = 0
let results: FileSymbols[] = []

export function enqueue(files: FileJob[], front = false) {
  if (front) queue.splice(next, 0, ...files)
  else for (const f of files) queue.push(f)
  // run() claims its first job before it first awaits, so this stops in time.
  while (active < CONCURRENCY && next < queue.length) void run()
}

async function run() {
  active++
  while (next < queue.length) {
    const job = queue[next++]
    // Await first: `results.push(await …)` would hold on to the array that
    // was current before the wait, which another runner may have posted by then.
    const syms = await indexFile(job.rootId, job.path)
    results.push({ ...job, syms })
    if (results.length >= BATCH) flush()
  }
  active--
  if (active === 0) {
    queue.length = next = 0
    flush()
  }
}

function flush() {
  if (!results.length) return
  self.postMessage({ files: results } satisfies IndexResponse)
  results = []
}

async function indexFile(rootId: string, path: string): Promise<Sym[]> {
  try {
    const parser = await parserFor(path)
    const fc = await FileService.ReadFile(rootId, path).catch(() => null)
    if (!parser || !fc || fc.isBinary || fc.truncated || fc.size > MAX_FILE_BYTES) return []
    const doc = Text.of(fc.content.split(/\r\n?|\n/))
    return extractSymbols(parser.parse(fc.content), doc, rootId, path).filter(indexable)
  } catch {
    return [] // a file that fails to parse just isn't indexed
  }
}

/** The parser for a file's language, if it has a full grammar (not a simple
 *  stream highlighter, which doesn't mark definitions). Cached per language. */
function parserFor(path: string): Promise<Parser | null> {
  const desc = describeLanguage(path)
  if (!desc) return Promise.resolve(null)
  let p = parsers.get(desc.name)
  if (!p) {
    p = loadLanguage(path).then(({ ext }) => {
      const lang = (ext as LanguageSupport).language
      return lang instanceof LRLanguage ? lang.parser : null
    })
    parsers.set(desc.name, p)
  }
  return p
}
