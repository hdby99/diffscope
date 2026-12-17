// Go to definition through Python imports: which names a file imports, which
// file a module like `a.b.c` or `..pkg.mod` is, and where a name is defined in
// it, following re-exports (common in __init__.py) on the way.
//
// Module files are looked for inside the project only (lib/projects.ts), so a
// lookup in one worktree never lands in another. Modules that aren't there
// (django, the standard library) resolve to null and the caller falls back
// to the index and text search.
import type { Tree, SyntaxNode } from '@lezer/common'
import type { Text } from '@codemirror/state'
import type { FileContent } from './api'
import { parse, placeOf, read, top, type Place, type Where } from './modules'
import { extractSymbols, kindRank } from './symbols'

export const isPython = (path: string) => /\.pyi?$/i.test(path)

type Span = { text: string; from: number; to: number }

/** One name an import statement binds in a file. */
export type PyImport = {
  /** The name it binds here: `Y` in `from m import X as Y`, `a` in `import a.b`. */
  local: string
  /** The module, with leading dots for relative imports: `a.b`, `..pkg.mod`, `.`. */
  module: string
  /** `from module import name`; undefined for `import module`. `*` for star. */
  name?: string
  /** For `import …`: the module the local name stands for. `a` for
   *  `import a.b`, `a.b` for `import a.b as c`. */
  bound?: string
  /** Where the names are written, for clicks on the import line itself. */
  localAt?: Span
  nameAt?: Span
  /** The module's names as written (dots left out), e.g. pkg, mod. */
  segments: Span[]
  stmt: [number, number]
}

const MAX_HOPS = 6

/** Every name a Python file imports. */
export function readPythonImports(tree: Tree, doc: Text): PyImport[] {
  const out: PyImport[] = []
  tree.iterate({
    enter(ref) {
      if (ref.type.name !== 'ImportStatement') return
      const n = ref.node
      const kids: SyntaxNode[] = []
      for (let c = n.firstChild; c; c = c.nextSibling) kids.push(c)
      const span = (c: SyntaxNode): Span => ({ text: doc.sliceString(c.from, c.to), from: c.from, to: c.to })
      const stmt: [number, number] = [n.from, n.to]
      if (kids[0]?.type.name === 'from') {
        // from <dots><a.b> import X, Y as Z / *
        let i = 1
        let dots = ''
        const segments: Span[] = []
        for (; i < kids.length && kids[i].type.name !== 'import'; i++) {
          const t = doc.sliceString(kids[i].from, kids[i].to)
          if (kids[i].type.name === 'VariableName') segments.push(span(kids[i]))
          else if (/^\.+$/.test(t) && !segments.length) dots += t
        }
        const module = dots + segments.map((s) => s.text).join('.')
        for (i++; i < kids.length; i++) {
          const k = kids[i]
          if (doc.sliceString(k.from, k.to) === '*') {
            out.push({ local: '*', module, name: '*', segments, stmt })
          } else if (k.type.name === 'VariableName') {
            const alias = kids[i + 1]?.type.name === 'as' && kids[i + 2]?.type.name === 'VariableName' ? kids[i + 2] : null
            out.push({ local: span(alias ?? k).text, module, name: span(k).text, localAt: span(alias ?? k), nameAt: span(k), segments, stmt })
            if (alias) i += 2
          }
        }
        return false
      }
      if (kids[0]?.type.name === 'import') {
        // import a.b, c.d as e
        let segments: Span[] = []
        const flush = (alias: SyntaxNode | null) => {
          if (!segments.length) return
          const module = segments.map((s) => s.text).join('.')
          if (alias) out.push({ local: span(alias).text, module, bound: module, localAt: span(alias), segments, stmt })
          else out.push({ local: segments[0].text, module, bound: segments[0].text, localAt: segments[0], segments, stmt })
          segments = []
        }
        for (let i = 1; i < kids.length; i++) {
          const k = kids[i]
          if (k.type.name === 'VariableName') segments.push(span(k))
          else if (k.type.name === 'as') {
            const alias = kids[i + 1]?.type.name === 'VariableName' ? kids[i + 1] : null
            flush(alias)
            if (alias) i++
          } else if (doc.sliceString(k.from, k.to) === ',') flush(null)
        }
        flush(null)
        return false
      }
    },
  })
  return out
}

// --- resolving modules ----------------------------------------------------

const dirname = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')))
const join = (...parts: string[]) => parts.filter(Boolean).join('/')
const within = (projectDir: string, p: string) => !projectDir || p === projectDir || p.startsWith(projectDir + '/')

/** A resolved module: its file, and whether it's a package (__init__.py). */
type Module = { file: FileContent; dir: string; pkg: boolean }

async function moduleAt(rootId: string, base: string, projectDir: string): Promise<Module | null> {
  if (!within(projectDir, base)) return null
  // A package wins over a module of the same name, as in Python itself.
  for (const [p, pkg] of [[`${base}/__init__.py`, true], [`${base}.py`, false], [`${base}/__init__.pyi`, true], [`${base}.pyi`, false]] as const) {
    const file = await read(rootId, p)
    if (file && !file.isBinary) return { file, dir: pkg ? base : dirname(base), pkg }
  }
  return null
}

/**
 * The file of a module, as imported from the file `from`. Relative modules
 * are found next to it; absolute ones relative to the project's top folder,
 * then to each folder above the importing file (for `src/` layouts).
 */
async function resolveModule(module: string, from: Where, projectDir: string): Promise<Module | null> {
  const level = /^\.*/.exec(module)![0].length
  const parts = module.slice(level).split('.').filter(Boolean)
  if (level > 0) {
    let dir = dirname(from.path)
    for (let i = 1; i < level; i++) {
      if (!dir || dir === projectDir) return null
      dir = dirname(dir)
    }
    return moduleAt(from.rootId, join(dir, ...parts), projectDir)
  }
  if (!parts.length) return null
  const bases = [projectDir]
  for (let d = dirname(from.path); within(projectDir, d) && d !== projectDir; d = dirname(d)) bases.push(d)
  for (const b of bases) {
    const m = await moduleAt(from.rootId, join(b, ...parts), projectDir)
    if (m) return m
  }
  return null
}

/** A submodule of a package, e.g. `models` in `from django.db import models`. */
async function submodule(pkg: Module, name: string, projectDir: string): Promise<Module | null> {
  if (!pkg.pkg) return null
  return moduleAt(pkg.file.rootId, join(pkg.dir, name), projectDir)
}

// --- finding a name in a module -------------------------------------------

type Ctx = { projectDir: string; hops: number; seen: Set<string> }

/** The top-level def, class or assignment of name in a module, or null. */
async function definedIn(m: Module, name: string): Promise<Place | null> {
  const parsed = await parse(m.file)
  if (!parsed) return null
  const found = extractSymbols(parsed.tree, parsed.doc, m.file.rootId, m.file.path)
    .filter((s) => s.name === name && s.top && (s.kind === 'function' || s.kind === 'class' || s.kind === 'variable'))
    .sort((a, b) => kindRank[a.kind] - kindRank[b.kind] || a.line - b.line)
  return found[0] ? placeOf(found[0]) : null
}

/**
 * Where `name` comes from in module m: its own definition, a name it imports
 * itself (a re-export), a submodule, or a `from x import *`. Null if none of
 * these, so the caller can decide what "not found" means.
 */
async function nameIn(m: Module, name: string, ctx: Ctx): Promise<Place | null> {
  const id = `${m.file.rootId}:${m.file.path}:${name}`
  if (ctx.hops > MAX_HOPS || ctx.seen.has(id)) return null
  ctx.seen.add(id)
  const own = await definedIn(m, name)
  if (own) return own
  const parsed = await parse(m.file)
  const imports = parsed ? readPythonImports(parsed.tree, parsed.doc) : []
  const from: Where = { rootId: m.file.rootId, path: m.file.path }
  const next = { ...ctx, hops: ctx.hops + 1 }
  const imp = imports.find((b) => b.local === name && b.name !== '*')
  if (imp) {
    const target = await importTarget(imp, from, next, true)
    if (target) return target
  }
  // A package's submodule; also when its __init__.py imports the submodule
  // from itself (`from pkg import sub` inside pkg), which leads in a circle.
  const sub = await submodule(m, name, ctx.projectDir)
  if (sub) return top(sub.file)
  if (imp && parsed && imp.localAt) {
    // Imported from outside the project (`import urllib.parse as urlparse`):
    // the import line is as close as we can get.
    const line = parsed.doc.lineAt(imp.localAt.from)
    return { rootId: from.rootId, path: from.path, line: line.number, col: imp.localAt.from - line.from, len: name.length, kind: 'import', preview: line.text.trim() }
  }
  for (const star of imports.filter((b) => b.name === '*')) {
    const sm = await resolveModule(star.module, from, ctx.projectDir)
    const found = sm ? await nameIn(sm, name, next) : null
    if (found) return found
  }
  return null
}

/** Where an import binding leads: a definition, or a module's file. With
 *  `exact`, null unless the name itself was found (used while following
 *  re-exports, so a dead end doesn't stop the search there). */
async function importTarget(b: PyImport, from: Where, ctx: Ctx, exact = false): Promise<Place | null> {
  const m = await moduleFor(b, from, ctx.projectDir)
  if (!m) return null
  if (b.name === undefined) return top(m.file)
  // `from pkg import sub` may name a submodule rather than something in pkg.
  const found = await nameIn(m, b.name, ctx)
  return found ?? (exact ? null : top(m.file))
}

/** The module an import names: `from M import …` gives M; `import a.b` gives
 *  the module the local name stands for (`a`, or `a.b` with `as`). */
async function moduleFor(b: PyImport, from: Where, projectDir: string): Promise<Module | null> {
  const module = b.name === undefined ? b.bound! : b.module
  const level = /^\.*/.exec(module)![0].length
  if (level > 0 && module.length === level) {
    // `from . import x` / `from .. import x`: the package around the file.
    let dir = dirname(from.path)
    for (let i = 1; i < level; i++) dir = dirname(dir)
    return within(projectDir, dir) ? moduleAt(from.rootId, dir, projectDir) : null
  }
  return resolveModule(module, from, projectDir)
}

// --- a click ----------------------------------------------------------------

export type PyLookup =
  /** Found it (a definition, or at least the right file). */
  | { place: Place }
  /** The name is imported, but from a module outside the project. */
  | { external: string }
  /** Not an imported name: carry on with the other steps. */
  | null

/**
 * Go to definition through imports for a click on `name` in a Python file.
 * `chain` is the dotted prefix written before it: `['c']` for `c.f`,
 * `['a', 'b']` for `a.b.f`, `[]` for a plain name. `pos` is where the name
 * starts, to recognise clicks on the import line itself.
 */
export async function followPython(
  imports: PyImport[], name: string, chain: string[], pos: number, from: Where, projectDir: string,
): Promise<PyLookup> {
  const ctx: Ctx = { projectDir, hops: 0, seen: new Set() }

  // A click on the import line itself.
  const stmt = imports.find((b) => b.stmt[0] <= pos && pos <= b.stmt[1])
  if (stmt) {
    const seg = stmt.segments.findIndex((s) => s.from === pos)
    if (seg >= 0) {
      // On the module path: open that module (`a` or `a.b` in `from a.b …`).
      const dots = /^\.*/.exec(stmt.module)![0]
      const m = await resolveModule(dots + stmt.segments.slice(0, seg + 1).map((s) => s.text).join('.'), from, projectDir)
      return m ? { place: top(m.file) } : { external: stmt.module }
    }
    const b = imports.find((x) => x.stmt === stmt.stmt && (x.nameAt?.from === pos || x.localAt?.from === pos))
    if (b) {
      const place = await importTarget(b, from, ctx)
      return place ? { place } : { external: b.module }
    }
  }

  if (!chain.length) {
    const b = imports.find((x) => x.local === name && x.name !== '*')
    if (b) {
      const place = await importTarget(b, from, ctx)
      return place ? { place } : { external: b.module }
    }
    // `from m import *`: only a real definition counts.
    for (const star of imports.filter((x) => x.name === '*')) {
      const m = await resolveModule(star.module, from, projectDir)
      const found = m ? await nameIn(m, name, ctx) : null
      if (found) return { place: found }
    }
    return null
  }

  // `c.f`, `a.b.f`, `sub.f`: start from what the first name is bound to, then
  // walk down submodules; the last step may be a name in a module.
  const head = imports.find((x) => x.local === chain[0] && x.name !== '*')
  if (!head) return null
  let m: Module | null
  if (head.name === undefined) m = await moduleFor(head, from, projectDir)
  else {
    // `from pkg import sub`: sub must be a module for `sub.f` to mean f in it.
    const pkg = await moduleFor(head, from, projectDir)
    if (!pkg) return { external: head.module }
    m = await submodule(pkg, head.name, projectDir)
    if (!m) return null // sub is a class or object: not ours to follow
  }
  if (!m) return { external: head.bound ?? head.module }
  for (const part of chain.slice(1)) {
    const sub = await submodule(m, part, projectDir)
    if (!sub) return null // an attribute of something in the module
    m = sub
  }
  return { place: (await nameIn(m, name, ctx)) ?? top(m.file) }
}
