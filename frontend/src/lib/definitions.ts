// Go to definition: ⌘-click (Ctrl-click elsewhere) a name, or press F12.
//
// Where we look, in order:
//   1. the same file, using its parse tree (catches local functions,
//      parameters and variables),
//   2. if the name is imported there, the file it's imported from (lib/modules.ts),
//   3. the workspace symbol index (stores/symbols.svelte.ts),
//   4. a text search for definition-like lines (SearchService.FindDefinitions)
//      as a fallback for languages or files the index doesn't cover.
// Steps 3 and 4 work in the project the file is in (its checkout, see
// lib/projects.ts) and never take a definition from a sibling worktree, so a
// workspace holding several worktrees of one repository doesn't offer every
// copy. Step 2 covers JavaScript/TypeScript (lib/modules.ts) and Python
// (lib/python.ts).
// One result jumps straight there; several open a picker.
import { EditorView, keymap } from '@codemirror/view'
import { Prec, type Extension } from '@codemirror/state'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { SearchService } from './api'
import { extractSymbols, kindRank, type Sym } from './symbols'
import { readImports } from './imports'
import { followImport } from './modules'
import { mod } from './keys'
import { symbols } from '../stores/symbols.svelte'
import { nav, type Candidate, type Location } from '../stores/nav.svelte'
import { projectOf, siblingWorktrees } from './projects'
import { followPython, isPython, readPythonImports } from './python'

type Here = { rootId: string; path: string }

const dirOf = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')))

const isMember = (s: Sym) => s.kind === 'method' || s.kind === 'property'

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
  const py = isPython(here.path)
  const imports = py ? [] : readImports(tree, state.doc)
  const pyImports = py ? readPythonImports(tree, state.doc) : []
  const imported = imports.some((b) => b.local === name) || pyImports.some((b) => b.local === name)
  const local = extractSymbols(tree, state.doc, here.rootId, here.path, { scopes: true })
    // `const { format: fmt } = require(…)` defines fmt as far as the grammar
    // goes, but it's an import: step 2 follows it.
    .filter((s) => s.name === name && !isHere(s) && !(imported && s.kind === 'variable' && s.top))
  // `obj.load` means a method or property called load; a plain `load` means
  // a function, class or variable that's in scope where you clicked.
  const member = /\??\.\s*$/.test(state.sliceDoc(Math.max(0, word.from - 3), word.from))
  const inFile = member
    ? local.filter((s) => s.kind !== 'variable').sort((a, b) => Number(!isMember(a)) - Number(!isMember(b)) || kindRank[a.kind] - kindRank[b.kind] || a.line - b.line)
    : local
        .filter((s) => s.kind !== 'property' && s.kind !== 'method' && (!s.scope || (s.scope[0] <= word.from && word.from <= s.scope[1])))
        // Innermost scope first, then the closest definition above the click.
        // In Python every assignment "defines" the name; the first one in the
        // scope is where it's introduced.
        .sort((a, b) => b.scope![0] - a.scope![0] || Number(b.line <= from.line) - Number(a.line <= from.line) ||
          (py ? a.line - b.line : Math.abs(a.line - from.line) - Math.abs(b.line - from.line)))
  if (inFile.length) return show(name, [toCandidate(inFile[0])], from)

  // 2. Imported: follow the import to the file it comes from, rather than
  //    guessing from the name (other files may define one with the same name).
  let binding = member ? undefined : imports.find((b) => b.local === name)
  if (member) {
    // `ns.name` where ns is `import * as ns` / `const ns = require(…)`
    const obj = /([A-Za-z_$][\w$]*)\s*\??\.\s*$/.exec(state.sliceDoc(Math.max(0, word.from - 80), word.from))
    const ns = obj && imports.find((b) => b.local === obj[1] && b.imported === '*')
    if (ns) binding = { local: name, imported: name, from: ns.from }
  }
  if (binding) {
    const place = await followImport(binding.from, binding.imported, here)
    if (place && !isHere(place)) return show(name, [place], from)
    if (!place) return nav.say(`“${name}” comes from “${binding.from}”, which isn't in this workspace`)
  }
  const project = projectOf(here.rootId, here.path)
  // Python: `from m import X`, `import a.b as c` then `c.X`, relative imports.
  // A module outside the project (django, the standard library) falls through
  // to the index and text search, and is only mentioned if they find nothing.
  let external = ''
  if (py) {
    const before = state.sliceDoc(Math.max(0, word.from - 200), word.from)
    const chain = member ? (/((?:[A-Za-z_]\w*\s*\.\s*)+)$/.exec(before)?.[1] ?? '').split('.').map((s) => s.trim()).filter(Boolean) : []
    const found = await followPython(pyImports, name, chain, word.from, here, project.dir)
    if (found && 'place' in found && !isHere(found.place)) return show(name, [found.place], from)
    if (found && 'external' in found) external = found.external
  }

  // 3. The index of this project. Other indexed projects only count when
  //    they're unrelated repositories and this one is fully indexed: a sibling
  //    worktree holds a copy of the same code, and a project still indexing
  //    may simply not have reached the file yet.
  const index = await symbols.ensure(here.rootId, here.path)
  let hits = index ? index.lookup(name) : []
  if (!hits.length && index?.status === 'ready') {
    hits = symbols.others(project.key).filter((o) => !siblingWorktrees(project, o.project)).flatMap((o) => o.lookup(name))
  }
  const indexed = hits
    .filter((s) => !isHere(s))
    .sort((a, b) =>
      (member ? Number(!isMember(a)) - Number(!isMember(b)) : 0) ||
      kindRank[a.kind] - kindRank[b.kind] ||
      Number(dirOf(b.path) === dirOf(here.path)) - Number(dirOf(a.path) === dirOf(here.path)) ||
      a.path.localeCompare(b.path) || a.line - b.line)
  if (indexed.length) {
    // Show only the best kind of match: after `obj.`, methods over plain
    // functions; and real functions/types over variables.
    const first = indexed[0]
    const best = indexed.filter((s) => kindRank[s.kind] === kindRank[first.kind] && (!member || isMember(s) === isMember(first)))
    return show(name, best.map(toCandidate), from)
  }

  // 4. Text search fallback: the server looks in this project first. Matches
  //    in a sibling worktree are dropped, as in step 3.
  nav.say(`Searching for ${name}…`)
  const found = ((await SearchService.FindDefinitions(name, here.rootId, project.dir).catch(() => [])) ?? [])
    .map((m) => ({ rootId: m.rootId, path: m.path, line: m.line, col: m.col, len: m.len, kind: 'match', preview: m.preview.trim() }))
    .filter((c) => !isHere(c) && !siblingWorktrees(project, projectOf(c.rootId, c.path)))
  nav.notice = ''
  if (found.length) return show(name, found, from)
  if (external) return nav.say(`“${name}” comes from “${external}”, which isn't in this workspace`)
  if (index?.status === 'indexing') return nav.say(`Indexing… no definition of “${name}” found yet`)
  show(name, found, from)
}

function show(name: string, items: Candidate[], from: Location) {
  if (items.length === 0) return nav.say(`No definition found for “${name}”`)
  if (items.length === 1) return nav.jump(items[0], from)
  nav.picker = { name, items, from }
}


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
