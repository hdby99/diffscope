// Workspace symbol index (go-to-definition, level 2).
//
// After a workspace opens, files are read in the background and parsed with
// the same CodeMirror parsers used for syntax highlighting. Every definition
// found (see lib/symbols.ts) goes into a name -> locations table, so a
// Cmd-click can jump straight to it. Files that change on disk are re-indexed.
import { Text } from '@codemirror/state'
import { LRLanguage, type LanguageSupport } from '@codemirror/language'
import type { Parser } from '@lezer/common'
import { FileService, fileKey, type FsChangedEvent } from '../lib/api'
import { describeLanguage, loadLanguage } from '../lib/codemirror'
import { extractSymbols, indexable, type Sym } from '../lib/symbols'

const MAX_FILES = 5000
const MAX_FILE_BYTES = 1 << 20 // 1 MB
const CONCURRENCY = 6

class SymbolIndex {
  status = $state<'idle' | 'indexing' | 'ready'>('idle')
  done = $state(0)
  total = $state(0)
  count = $state(0)

  private byName = new Map<string, Sym[]>()
  private byFile = new Map<string, Sym[]>()
  private parsers = new Map<string, Promise<Parser | null>>()
  private gen = 0
  private pending = new Map<string, { rootId: string; path: string }>()
  private timer: ReturnType<typeof setTimeout> | undefined

  /** Definitions of name anywhere in the workspace. */
  lookup(name: string): Sym[] {
    return this.byName.get(name) ?? []
  }

  clear() {
    this.gen++
    this.byName.clear()
    this.byFile.clear()
    this.status = 'idle'
    this.done = this.total = this.count = 0
  }

  /** (Re)build the whole index in the background. */
  async rebuild() {
    this.clear()
    const my = this.gen
    let refs = (await FileService.ListAllFiles().catch(() => [])) ?? []
    if (my !== this.gen) return
    refs = refs.filter((r) => describeLanguage(r.path)).slice(0, MAX_FILES)
    this.total = refs.length
    this.status = 'indexing'

    let next = 0
    const worker = async () => {
      while (next < refs.length && my === this.gen) {
        const r = refs[next++]
        await this.indexFile(r.rootId, r.path, my)
        this.done++
        if (this.done % 20 === 0) await new Promise((res) => setTimeout(res, 0)) // let the UI breathe
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker))
    if (my === this.gen) this.status = 'ready'
  }

  /** Files changed on disk: re-index them a moment later. */
  onFsChanged(ev: FsChangedEvent) {
    if (this.status === 'idle') return
    for (const ch of ev.changes ?? []) {
      for (const f of ch.files ?? []) {
        if (describeLanguage(f)) this.pending.set(fileKey(ch.rootId, f), { rootId: ch.rootId, path: f })
      }
    }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      const items = [...this.pending.values()]
      this.pending.clear()
      for (const it of items) void this.indexFile(it.rootId, it.path, this.gen)
    }, 400)
  }

  private async indexFile(rootId: string, path: string, my: number) {
    try {
      const parser = await this.parserFor(path)
      const fc = await FileService.ReadFile(rootId, path).catch(() => null)
      if (my !== this.gen) return
      this.remove(rootId, path)
      if (!parser || !fc || fc.isBinary || fc.truncated || fc.size > MAX_FILE_BYTES) return
      const doc = Text.of(fc.content.split(/\r\n?|\n/))
      const syms = extractSymbols(parser.parse(fc.content), doc, rootId, path).filter(indexable)
      this.byFile.set(fileKey(rootId, path), syms)
      for (const s of syms) {
        const list = this.byName.get(s.name)
        if (list) list.push(s)
        else this.byName.set(s.name, [s])
      }
      this.count += syms.length
    } catch {
      // a file that fails to parse just isn't indexed
    }
  }

  private remove(rootId: string, path: string) {
    const key = fileKey(rootId, path)
    const old = this.byFile.get(key)
    if (!old) return
    this.byFile.delete(key)
    this.count -= old.length
    for (const s of old) {
      const list = this.byName.get(s.name)
      if (!list) continue
      const kept = list.filter((x) => !(x.rootId === rootId && x.path === path))
      if (kept.length) this.byName.set(s.name, kept)
      else this.byName.delete(s.name)
    }
  }

  /** The parser for a file's language, if it has a full grammar (not a simple
   *  stream highlighter, which doesn't mark definitions). Cached per language. */
  private parserFor(path: string): Promise<Parser | null> {
    const desc = describeLanguage(path)
    if (!desc) return Promise.resolve(null)
    let p = this.parsers.get(desc.name)
    if (!p) {
      p = loadLanguage(path).then(({ ext }) => {
        const lang = (ext as LanguageSupport).language
        return lang instanceof LRLanguage ? lang.parser : null
      })
      this.parsers.set(desc.name, p)
    }
    return p
  }
}

export const symbols = new SymbolIndex()
