// Symbols (function, class, type, method, variable definitions) read straight
// out of CodeMirror's parse trees.
//
// Every language CodeMirror supports already labels identifiers for syntax
// highlighting, and definitions get a special "definition(...)" label: in
// `func greet()` the name greet is tagged definition(function(variableName)).
// So instead of writing a parser per language, we run the same highlighting
// machinery with a tiny highlighter that only reacts to definition labels.
// That gives a language-independent symbol extractor for free.
import { tags as t, tagHighlighter, highlightTree } from '@lezer/highlight'
import type { Tree, SyntaxNode } from '@lezer/common'
import type { Text } from '@codemirror/state'

export type SymbolKind = 'function' | 'method' | 'class' | 'type' | 'property' | 'variable' | 'namespace' | 'macro'

export type Sym = {
  name: string
  kind: SymbolKind
  rootId: string
  path: string
  line: number // 1-based
  col: number // 0-based, UTF-16
  preview: string
  /** Defined at the top level of the file: not inside a function, block or
   *  parameter list. */
  top: boolean
  /** Only from extractSymbols(…, { scopes: true }): the range of code that
   *  can see this name (its function, block or the whole file). */
  scope?: [number, number]
}

// The most specific matching rule wins, so functions/methods are listed
// before the plain variable/property rules they also match.
const defHighlighter = tagHighlighter([
  { tag: t.definition(t.function(t.variableName)), class: 'function' },
  { tag: t.definition(t.function(t.propertyName)), class: 'method' },
  { tag: t.definition(t.className), class: 'class' },
  { tag: t.definition(t.typeName), class: 'type' },
  { tag: t.definition(t.namespace), class: 'namespace' },
  { tag: t.definition(t.macroName), class: 'macro' },
  { tag: t.definition(t.propertyName), class: 'property' },
  { tag: t.definition(t.variableName), class: 'variable' },
])

const IDENT = /^[A-Za-z_$][\w$]*$/

// Node names, across the grammars, of things whose contents are local: a name
// defined inside one of them isn't at the top level of the file.
const LOCAL = /^(Block|Body|FunctionBody|ClassBody|ParamList|Parameters|FormalParameters|ParameterList|ArrowFunction|FunctionExpression|LambdaExpression|Lambda)$/
// Parameter lists: a parameter is visible in the whole function around it.
const PARAMS = /Param/
// Values that make a named variable a function: `const f = () => {}`.
const FUNCTION_VALUE = /^(ArrowFunction|FunctionExpression|Lambda|LambdaExpression)$/

/** All definitions in one parsed file. With scopes, each also gets the range
 *  of code that can see it (for go-to-definition within the file). */
export function extractSymbols(tree: Tree, doc: Text, rootId: string, path: string, opts?: { scopes?: boolean }): Sym[] {
  const out: Sym[] = []
  const add = (from: number, to: number, node: SyntaxNode, kind: SymbolKind) => {
    const name = doc.sliceString(from, to)
    if (!IDENT.test(name)) return
    let top = true
    for (let n = node.parent; n; n = n.parent) {
      // `import { x } from 'y'` "defines" x as far as the grammar is
      // concerned, but for go-to-definition we want the real thing.
      if (/Import/i.test(n.type.name)) return
      if (isLocal(n)) top = false
    }
    const line = doc.lineAt(from)
    const sym: Sym = {
      name, kind, rootId, path,
      line: line.number,
      col: from - line.from,
      preview: line.text.trim().slice(0, 160),
      top,
    }
    if (opts?.scopes) sym.scope = scopeOf(node, doc.length)
    out.push(sym)
  }

  highlightTree(tree, defHighlighter, (from, to, cls) => {
    const node = tree.resolveInner(from, 1)
    const exact = node.from === from && node.to === to
    // `{ load }` is short for `{ load: load }`: it uses load, it doesn't
    // define it.
    if (exact && node.parent?.type.name === 'Property' && !node.prevSibling && !node.nextSibling) return
    const kind = cls.split(' ')[0] as SymbolKind
    add(from, to, node, exact ? refine(node, kind) : kind)
  })

  // Definitions the grammars don't label as such:
  //  - JavaScript functions assigned to objects: `exports.render = function…`,
  //    `Foo.prototype.save = () => …`;
  //  - Go methods: `func (r *Repo) Save()`;
  //  - Python assignments (`NAME = …`, `NAME: T = …`, `A, B = …`) and
  //    function parameters. The Python grammar only labels def and class.
  tree.iterate({
    enter(n) {
      if (n.type.name === 'AssignStatement') {
        // The targets are the names before the last `=`: in `a = b = 1` both
        // a and b, in `x = y` only x. `obj.attr = …` has no plain name.
        const kids: SyntaxNode[] = []
        for (let c = n.node.firstChild; c; c = c.nextSibling) kids.push(c)
        let last = -1
        kids.forEach((c, i) => { if (c.type.name === 'AssignOp' && doc.sliceString(c.from, c.to) === '=') last = i })
        for (let i = 0; i < last; i++) {
          if (kids[i].type.name === 'VariableName') add(kids[i].from, kids[i].to, kids[i], 'variable')
        }
        return
      }
      if (n.type.name === 'ParamList' && n.node.parent?.type.name === 'FunctionDefinition') {
        // Python parameters: names not followed by `=` default values' insides.
        for (let c = n.node.firstChild; c; c = c.nextSibling) {
          if (c.type.name === 'VariableName' && c.prevSibling?.type.name !== 'AssignOp') add(c.from, c.to, c, 'variable')
        }
        return false
      }
      if (n.type.name === 'MethodDecl') {
        const name = n.node.getChild('FieldName')
        if (name) add(name.from, name.to, name, 'method')
        return
      }
      if (n.type.name !== 'AssignmentExpression') return
      const target = n.node.firstChild
      const value = n.node.lastChild
      const prop = target?.type.name === 'MemberExpression' ? target.lastChild : null
      if (prop?.type.name === 'PropertyName' && value && FUNCTION_VALUE.test(value.type.name)) {
        add(prop.from, prop.to, prop, 'function')
      }
    },
  })
  out.sort((a, b) => a.line - b.line || a.col - b.col)
  return out
}

/** A more exact kind than the grammar's label, where the syntax says more. */
function refine(node: SyntaxNode, kind: SymbolKind): SymbolKind {
  // A property followed by a parameter list is a method: `load() {}`.
  if (kind === 'property' && node.nextSibling?.type.name === 'ParamList') return 'method'
  // const f = () => {} / const C = class {}
  if (kind === 'variable' && node.nextSibling?.type.name === 'Equals') {
    const value = node.nextSibling.nextSibling?.type.name ?? ''
    if (FUNCTION_VALUE.test(value)) return 'function'
    if (value === 'ClassExpression') return 'class'
  }
  return kind
}

/** The code that can see a definition: for a parameter, its function; else
 *  the innermost block or function around its declaration, or the file. */
/** Does a node hold local definitions? Python calls every indented block
 *  Body, but only a function's or class's body is a scope of its own: names
 *  assigned under a module-level `if` or `try` are still module-level. */
function isLocal(n: SyntaxNode): boolean {
  if (!LOCAL.test(n.type.name)) return false
  return n.type.name !== 'Body' || /^(Function|Class)Definition$/.test(n.parent?.type.name ?? '')
}

function scopeOf(node: SyntaxNode, end: number): [number, number] {
  const decl = node.parent
  if (decl && PARAMS.test(decl.type.name)) {
    let fn: SyntaxNode | null = decl
    while (fn && PARAMS.test(fn.type.name)) fn = fn.parent
    return fn ? [fn.from, fn.to] : [0, end]
  }
  // Start above the declaration, so `function f() {}` isn't scoped to itself.
  for (let n = decl?.parent ?? null; n; n = n.parent) {
    if (isLocal(n) && !PARAMS.test(n.type.name)) return [n.from, n.to]
  }
  return [0, end]
}

/** How likely a kind is to be what someone means by "go to definition". */
export const kindRank: Record<SymbolKind, number> = {
  function: 0, method: 0, class: 1, type: 1, namespace: 2, macro: 2, property: 3, variable: 4,
}

/** Is this symbol worth putting in the workspace-wide index? Local variables
 *  and parameters are left out to keep the index small, and so are plain
 *  properties (object keys, struct fields), which are reached through a value
 *  rather than by name. */
export function indexable(s: Sym): boolean {
  if (s.kind === 'property') return false
  return s.kind !== 'variable' || s.top
}
