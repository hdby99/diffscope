// Imports and exports of JavaScript / TypeScript files, read from CodeMirror's
// parse trees, so go-to-definition can follow a name to the file it comes from
// instead of guessing from names alone.
import type { Tree, SyntaxNode } from '@lezer/common'
import type { Text } from '@codemirror/state'

/** One name an import brings into a file. */
export type ImportBinding = {
  local: string
  /** The name in the other file: `default`, a name, or `*` (the whole module). */
  imported: string
  /** The module specifier, e.g. `./util` or `@/lib/api`. */
  from: string
}

export type Exports = {
  /** `export { a as b } from './m'` */
  reexports: { imported: string; exported: string; from: string }[]
  /** `export * from './m'` */
  stars: string[]
  /** `export { local as exported }`, no `from` */
  aliases: { local: string; exported: string }[]
  /** The default export: a name defined or referred to in this file, or just
   *  the place where it's written. */
  def?: { name?: string; pos: number }
}

const NAMES = new Set(['VariableName', 'VariableDefinition', 'PropertyName', 'default'])
const text = (doc: Text, n: SyntaxNode) => doc.sliceString(n.from, n.to)
const unquote = (doc: Text, n: SyntaxNode) => doc.sliceString(n.from + 1, n.to - 1)

function children(n: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = []
  for (let c = n.firstChild; c; c = c.nextSibling) out.push(c)
  return out
}

/** The `a`, `b as c` entries of an `{ … }` group, as [name, alias] pairs. */
function groupNames(doc: Text, group: SyntaxNode): [string, string][] {
  const kids = children(group).filter((c) => NAMES.has(c.type.name) || c.type.name === 'as')
  const out: [string, string][] = []
  for (let i = 0; i < kids.length; i++) {
    if (kids[i].type.name === 'as') continue
    const name = text(doc, kids[i])
    if (kids[i + 1]?.type.name === 'as' && kids[i + 2]) {
      out.push([name, text(doc, kids[i + 2])])
      i += 2
    } else out.push([name, name])
  }
  return out
}

/** Every name this file imports: `import` statements and CommonJS `require`. */
export function readImports(tree: Tree, doc: Text): ImportBinding[] {
  const out: ImportBinding[] = []
  tree.iterate({
    enter(ref) {
      const n = ref.node
      if (n.type.name === 'ImportDeclaration') {
        const kids = children(n)
        const spec = kids.find((c) => c.type.name === 'String')
        if (!spec) return false
        const from = unquote(doc, spec)
        for (let i = 0; i < kids.length; i++) {
          const k = kids[i]
          if (k.type.name === 'VariableDefinition') {
            const star = kids[i - 1]?.type.name === 'as' // import * as ns
            out.push({ local: text(doc, k), imported: star ? '*' : 'default', from })
          } else if (k.type.name === 'ImportGroup') {
            for (const [imported, local] of groupNames(doc, k)) out.push({ local, imported, from })
          }
        }
        return false
      }
      if (n.type.name === 'VariableDeclaration') {
        const kids = children(n)
        const eq = kids.findIndex((c) => c.type.name === 'Equals')
        const call = kids[eq + 1]
        const lhs = kids[eq - 1]
        if (eq < 1 || call?.type.name !== 'CallExpression' || !lhs) return
        const fn = call.firstChild
        const arg = call.getChild('ArgList')?.getChild('String')
        if (!fn || text(doc, fn) !== 'require' || !arg) return
        const from = unquote(doc, arg)
        if (lhs.type.name === 'VariableDefinition') out.push({ local: text(doc, lhs), imported: '*', from })
        else if (lhs.type.name === 'ObjectPattern') {
          for (const p of children(lhs).filter((c) => c.type.name === 'PatternProperty')) {
            const prop = p.getChild('PropertyName')
            const def = p.getChild('VariableDefinition')
            if (def) out.push({ local: text(doc, def), imported: prop ? text(doc, prop) : text(doc, def), from })
          }
        }
      }
    },
  })
  return out
}

/** What a file exports onward: re-exports, `export *`, renames and its default. */
export function readExports(tree: Tree, doc: Text): Exports {
  const out: Exports = { reexports: [], stars: [], aliases: [] }
  tree.iterate({
    enter(ref) {
      const n = ref.node
      if (n.type.name === 'AssignmentExpression') {
        // module.exports = name
        const [target, , value] = children(n)
        if (target && value && text(doc, target) === 'module.exports' && value.type.name === 'VariableName') {
          out.def = { name: text(doc, value), pos: value.from }
        }
        return false
      }
      if (n.type.name !== 'ExportDeclaration') return
      const kids = children(n)
      const spec = kids.find((c) => c.type.name === 'String')
      const from = spec ? unquote(doc, spec) : ''
      const group = kids.find((c) => c.type.name === 'ExportGroup')
      const isDefault = kids.some((c) => c.type.name === 'default')
      if (group) {
        for (const [name, exported] of groupNames(doc, group)) {
          if (from) out.reexports.push({ imported: name, exported, from })
          else out.aliases.push({ local: name, exported })
        }
      } else if (kids.some((c) => c.type.name === 'Star') && from) {
        out.stars.push(from)
      } else if (isDefault) {
        const at = kids.find((c) => c.type.name === 'default')!
        const decl = kids.find((c) => /^(Function|Class)Declaration$/.test(c.type.name))
        const named = decl?.getChild('VariableDefinition')
        const ident = kids.find((c) => c.type.name === 'VariableName')
        out.def = named
          ? { name: text(doc, named), pos: named.from }
          : ident
            ? { name: text(doc, ident), pos: ident.from }
            : { pos: at.from }
      }
      return false
    },
  })
  // `export { x as default }`
  const d = out.aliases.find((a) => a.exported === 'default')
  if (d && !out.def) out.def = { name: d.local, pos: 0 }
  return out
}
