// Follows an import to where the name is really defined: works out which file
// a module specifier points at, then finds the name in it, going through
// re-exports (`export { x } from`, `export *`, index files) on the way.
//
// Everything stays inside the folder the importing file is in, so two
// worktrees of one repository never mix.
import { Text } from '@codemirror/state'
import { LRLanguage, type LanguageSupport } from '@codemirror/language'
import type { Tree } from '@lezer/common'
import { FileService, type FileContent } from './api'
import { readExports } from './imports'
import { describeLanguage, loadLanguage } from './languages'
import { extractSymbols, kindRank, type Sym } from './symbols'

export type Place = { rootId: string; path: string; line: number; col: number; len: number; kind: string; preview: string }
export type Where = { rootId: string; path: string }
export type Parsed = { tree: Tree; doc: Text }

const EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.svelte', '.vue', '.json']
const MAX_HOPS = 6

const dirname = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')))
const ext = (p: string) => /\.[A-Za-z0-9]+$/.exec(p)?.[0] ?? ''

/** `a/b/../c` -> `a/c`; null if it climbs out of the folder. */
function normalize(p: string): string | null {
  const out: string[] = []
  for (const part of p.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!out.length) return null
      out.pop()
    } else out.push(part)
  }
  return out.join('/')
}

const isRelative = (spec: string) => spec === '.' || spec === '..' || spec.startsWith('./') || spec.startsWith('../')

// --- tsconfig.json / jsconfig.json: baseUrl and paths --------------------

type PathConfig = { dir: string; baseUrl: string; paths: [string, string[]][] }
const configs = new Map<string, { at: number; cfg: PathConfig | null }>()
const CONFIG_TTL = 30_000

/** JSON with comments and trailing commas, which is what tsconfig allows. */
function parseLooseJSON(src: string): any {
  let out = ''
  let inStr = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (inStr) {
      out += c
      if (c === '\\') out += src[++i] ?? ''
      else if (c === '"') inStr = false
    } else if (c === '"') {
      inStr = true
      out += c
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++
    } else if (c === '/' && src[i + 1] === '*') {
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++
      i++
    } else out += c
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
}

/** The nearest tsconfig/jsconfig above a file, if it sets baseUrl or paths. */
async function pathConfig(rootId: string, file: string): Promise<PathConfig | null> {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const key = `${rootId}:${dir}`
    const hit = configs.get(key)
    if (hit && Date.now() - hit.at < CONFIG_TTL) {
      if (hit.cfg) return hit.cfg
    } else {
      let cfg: PathConfig | null = null
      for (const name of ['tsconfig.json', 'jsconfig.json']) {
        const fc = await FileService.ReadFile(rootId, dir ? `${dir}/${name}` : name).catch(() => null)
        if (!fc || fc.isBinary) continue
        try {
          const co = parseLooseJSON(fc.content)?.compilerOptions ?? {}
          if (co.baseUrl || co.paths) {
            cfg = { dir, baseUrl: co.baseUrl ?? '.', paths: Object.entries<string[]>(co.paths ?? {}) }
            break
          }
        } catch {
          /* not valid JSON: ignore this one */
        }
      }
      configs.set(key, { at: Date.now(), cfg })
      if (cfg) return cfg
    }
    if (!dir) return null
  }
}

// --- reading files ------------------------------------------------------

const parsedCache = new Map<string, Parsed | null>()

// Resolving a module tries many paths that don't exist, and following
// re-exports reads the same files again; a lookup reuses what it just read.
const reads = new Map<string, { at: number; file: Promise<FileContent | null> }>()
const READ_TTL = 5_000

/** The file at a path, or null if it isn't a readable file. */
export function read(rootId: string, path: string): Promise<FileContent | null> {
  const key = `${rootId}:${path}`
  const hit = reads.get(key)
  if (hit && Date.now() - hit.at < READ_TTL) return hit.file
  const file = FileService.ReadFile(rootId, path).catch(() => null)
  if (reads.size > 500) reads.clear()
  reads.set(key, { at: Date.now(), file })
  return file
}

export async function parse(fc: FileContent): Promise<Parsed | null> {
  const key = `${fc.rootId}:${fc.path}:${fc.modUnixNano}`
  if (parsedCache.has(key)) return parsedCache.get(key) ?? null
  let out: Parsed | null = null
  if (!fc.isBinary && describeLanguage(fc.path)) {
    try {
      const lang = ((await loadLanguage(fc.path)).ext as LanguageSupport).language
      if (lang instanceof LRLanguage) out = { tree: lang.parser.parse(fc.content), doc: Text.of(fc.content.split(/\r\n?|\n/)) }
    } catch {
      out = null
    }
  }
  if (parsedCache.size > 30) parsedCache.delete(parsedCache.keys().next().value!)
  parsedCache.set(key, out)
  return out
}

/** The file a specifier names, trying the usual extensions and index files. */
async function resolveFile(spec: string, from: Where): Promise<FileContent | null> {
  const bases: string[] = []
  if (isRelative(spec)) {
    const b = normalize(`${dirname(from.path)}/${spec}`)
    if (b !== null) bases.push(b)
  } else {
    const cfg = await pathConfig(from.rootId, from.path)
    if (cfg) {
      for (const [pattern, targets] of cfg.paths) {
        const star = pattern.indexOf('*')
        const hit = star < 0 ? spec === pattern : spec.startsWith(pattern.slice(0, star)) && spec.endsWith(pattern.slice(star + 1))
        if (!hit) continue
        const mid = star < 0 ? '' : spec.slice(star, spec.length - (pattern.length - star - 1))
        for (const t of targets) {
          const b = normalize(`${cfg.dir}/${cfg.baseUrl}/${t.replace('*', mid)}`)
          if (b !== null) bases.push(b)
        }
      }
      const b = normalize(`${cfg.dir}/${cfg.baseUrl}/${spec}`)
      if (cfg.baseUrl && b !== null) bases.push(b)
    }
    // Common aliases when there's no config for them: `@/x`, `~/x` mean `src/x`.
    const m = /^[@~]\/(.*)$/.exec(spec)
    if (m && !bases.length) bases.push(`src/${m[1]}`)
  }
  // Prefer the importing file's own flavour: .ts next to .ts, .js next to .js.
  const own = ext(from.path)
  const exts = EXTS.includes(own) ? [own, ...EXTS.filter((e) => e !== own)] : EXTS
  for (const base of bases) {
    const names = [base]
    // TypeScript writes `./x.js` for `./x.ts`.
    const swap = /\.(m|c)?js$/.exec(base)
    if (swap) for (const e of ['.ts', '.tsx', '.mts', '.cts']) names.push(base.slice(0, swap.index) + e)
    for (const n of names) {
      const fc = await read(from.rootId, n)
      if (fc) return fc
    }
    for (const e of exts) {
      const fc = await read(from.rootId, base + e)
      if (fc) return fc
    }
    for (const e of exts) {
      const fc = await read(from.rootId, `${base}/index${e}`)
      if (fc) return fc
    }
  }
  return null
}

// --- finding the name in a file -----------------------------------------

export function placeOf(s: Sym): Place {
  return { rootId: s.rootId, path: s.path, line: s.line, col: s.col, len: s.name.length, kind: s.kind, preview: s.preview }
}

function placeAt(parsed: Parsed, fc: FileContent, pos: number, len: number, kind: string): Place {
  const line = parsed.doc.lineAt(pos)
  return { rootId: fc.rootId, path: fc.path, line: line.number, col: pos - line.from, len, kind, preview: line.text.trim().slice(0, 160) }
}

export const top = (fc: FileContent, kind = 'module'): Place => ({ rootId: fc.rootId, path: fc.path, line: 1, col: 0, len: 0, kind, preview: fc.path })

/** The best top-level definition of name in a parsed file. */
function definitionIn(parsed: Parsed, fc: FileContent, name: string): Place | null {
  const found = extractSymbols(parsed.tree, parsed.doc, fc.rootId, fc.path)
    .filter((s) => s.name === name && s.top && s.kind !== 'property')
    .sort((a, b) => kindRank[a.kind] - kindRank[b.kind] || a.line - b.line)
  return found[0] ? placeOf(found[0]) : null
}

/**
 * Where `name` (an export name, `default`, or `*` for the whole module) is
 * defined in the file `fc`. Falls back to the top of the file when the name
 * can't be pinned down, which is still the right file.
 */
export async function findExport(fc: FileContent, name: string, hops = 0, seen = new Set<string>()): Promise<Place | null> {
  const id = `${fc.rootId}:${fc.path}:${name}`
  if (hops > MAX_HOPS || seen.has(id)) return null
  seen.add(id)
  if (name === '*') return top(fc)
  const parsed = await parse(fc)
  if (!parsed) return top(fc)
  const ex = readExports(parsed.tree, parsed.doc)
  const at = { rootId: fc.rootId, path: fc.path }

  if (name === 'default') {
    if (ex.def?.name) return definitionIn(parsed, fc, ex.def.name) ?? placeAt(parsed, fc, ex.def.pos, ex.def.name.length, 'default')
    if (ex.def) return placeAt(parsed, fc, ex.def.pos, 7, 'default')
    const re = ex.reexports.find((r) => r.exported === 'default')
    if (re) return followReexport(re.from, re.imported, at, hops, seen)
    return top(fc)
  }

  const alias = ex.aliases.find((a) => a.exported === name)
  if (alias) return definitionIn(parsed, fc, alias.local) ?? top(fc)
  const re = ex.reexports.find((r) => r.exported === name)
  if (re) return followReexport(re.from, re.imported, at, hops, seen)
  const own = definitionIn(parsed, fc, name)
  if (own) return own
  for (const star of ex.stars) {
    const found = await followReexport(star, name, at, hops, seen, true)
    if (found) return found
  }
  return top(fc)
}

async function followReexport(spec: string, name: string, from: Where, hops: number, seen: Set<string>, quiet = false): Promise<Place | null> {
  const fc = await resolveFile(spec, from)
  if (!fc) return null
  const found = await findExport(fc, name, hops + 1, seen)
  // Through `export *`, landing on the top of a file means "not in there".
  return quiet && found && found.line === 1 && found.len === 0 && name !== '*' ? null : found
}

/** Where an imported name is defined. `null` means the module isn't in the
 *  workspace (a package from node_modules, say). */
export async function followImport(spec: string, imported: string, from: Where): Promise<Place | null> {
  const fc = await resolveFile(spec, from)
  return fc ? findExport(fc, imported) : null
}
