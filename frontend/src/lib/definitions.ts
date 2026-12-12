// Go to definition: ⌘-click (Ctrl-click elsewhere) a name, or press F12.
//
// Where we look, in order:
//   1. the same file, using its parse tree (catches local functions,
//      parameters and variables),
//   2. the workspace symbol index (stores/symbols.svelte.ts),
//   3. a text search for definition-like lines (SearchService.FindDefinitions)
//      as a fallback for languages or files the index doesn't cover.
// One result jumps straight there; several open a picker.
import { EditorView, keymap } from '@codemirror/view'
import { Prec, type Extension } from '@codemirror/state'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { SearchService } from './api'
import { extractSymbols, kindRank, type Sym } from './symbols'
import { mod } from './keys'
import { symbols } from '../stores/symbols.svelte'
import { nav, type Candidate, type Location } from '../stores/nav.svelte'

type Here = { rootId: string; path: string }

const dirOf = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')))

const toCandidate = (s: Sym): Candidate => ({
  rootId: s.rootId, path: s.path, line: s.line, col: s.col, len: s.name.length, kind: s.kind, preview: s.preview,
})

export async function goToDefinitionAt(view: EditorView, pos: number, here: Here) {
  const state = view.state
  const word = state.wordAt(pos)
  if (!word) return nav.say('Place the cursor on a name to go to its definition')
  const name = state.sliceDoc(word.from, word.to)
  const line = state.doc.lineAt(word.from)
  const from: Location = { ...here, line: line.number, col: word.from - line.from }
  const isHere = (c: { rootId: string; path: string; line: number; col: number }) =>
    c.rootId === here.rootId && c.path === here.path && c.line === from.line && c.col === from.col

  // 1. Same file.
  const tree = ensureSyntaxTree(state, state.doc.length, 300) ?? syntaxTree(state)
  const local = extractSymbols(tree, state.doc, here.rootId, here.path).filter((s) => s.name === name && !isHere(s))
  if (local.length) {
    // Prefer the closest definition at or above the click (inner scopes win).
    const above = local.filter((s) => s.line <= from.line).sort((a, b) => b.line - a.line)
    const pick = above.length ? [above[0]] : local
    return show(name, pick.map(toCandidate), from)
  }

  // 2. Workspace index.
  const indexed = symbols
    .lookup(name)
    .filter((s) => !isHere(s))
    .sort((a, b) =>
      kindRank[a.kind] - kindRank[b.kind] ||
      Number(dirOf(b.path) === dirOf(here.path)) - Number(dirOf(a.path) === dirOf(here.path)) ||
      a.path.localeCompare(b.path) || a.line - b.line)
  if (indexed.length) {
    // If there are real functions/types, hide weaker matches (variables, properties).
    const best = kindRank[indexed[0].kind]
    return show(name, indexed.filter((s) => kindRank[s.kind] === best).map(toCandidate), from)
  }

  // 3. Text search fallback.
  nav.say(`Searching for ${name}…`)
  const found = ((await SearchService.FindDefinitions(name).catch(() => [])) ?? [])
    .map((m) => ({ rootId: m.rootId, path: m.path, line: m.line, col: m.col, len: m.len, kind: 'match', preview: m.preview.trim() }))
    .filter((c) => !isHere(c))
  nav.notice = ''
  show(name, found, from)
}

function show(name: string, items: Candidate[], from: Location) {
  if (items.length === 0) return nav.say(`No definition found for “${name}”`)
  if (items.length === 1) return nav.jump(items[0], from)
  pickerFrom = from
  nav.picker = { name, items }
}

/** Where the picker was opened from, so picking a result can be undone with ⌃-. */
export let pickerFrom: Location | null = null

/** CodeMirror extension: ⌘/Ctrl-click and F12 go to definition. */
export function definitionNavigation(here: () => Here): Extension {
  return [
    Prec.high(
      EditorView.domEventHandlers({
        mousedown(e, view) {
          if (!mod(e) || e.button !== 0) return false
          const pos = view.posAtCoords({ x: e.clientX, y: e.clientY })
          if (pos == null) return false
          e.preventDefault()
          void goToDefinitionAt(view, pos, here())
          return true
        },
        // Show a pointing hand while ⌘ is held, like a link.
        mousemove(e, view) {
          view.contentDOM.style.cursor = mod(e) ? 'pointer' : ''
          return false
        },
      }),
    ),
    keymap.of([{ key: 'F12', run: (view) => (void goToDefinitionAt(view, view.state.selection.main.head, here()), true) }]),
  ]
}
