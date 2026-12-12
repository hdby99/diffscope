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
  top: boolean // starts at the beginning of its line (not indented)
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

/** All definitions in one parsed file. */
export function extractSymbols(tree: Tree, doc: Text, rootId: string, path: string): Sym[] {
  const out: Sym[] = []
  highlightTree(tree, defHighlighter, (from, to, cls) => {
    const name = doc.sliceString(from, to)
    if (!IDENT.test(name) || insideImport(tree, from)) return
    const line = doc.lineAt(from)
    out.push({
      name,
      kind: cls.split(' ')[0] as SymbolKind,
      rootId,
      path,
      line: line.number,
      col: from - line.from,
      preview: line.text.trim().slice(0, 160),
      top: !/^\s/.test(line.text),
    })
  })
  return out
}

/** `import { x } from 'y'` "defines" x as far as the grammar is concerned,
 *  but for go-to-definition we want to follow it to the real thing. */
function insideImport(tree: Tree, pos: number): boolean {
  for (let n: SyntaxNode | null = tree.resolveInner(pos, 1); n; n = n.parent) {
    if (/Import/i.test(n.type.name)) return true
  }
  return false
}

/** How likely a kind is to be what someone means by "go to definition". */
export const kindRank: Record<SymbolKind, number> = {
  function: 0, method: 0, class: 1, type: 1, namespace: 2, macro: 2, property: 3, variable: 4,
}

/** Is this symbol worth putting in the workspace-wide index? Local variables
 *  (indented, kind "variable") are left out to keep the index small. */
export function indexable(s: Sym): boolean {
  return (s.kind !== 'variable' && s.kind !== 'property') || s.top
}
