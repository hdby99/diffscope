// Go to definition: ⌘-click (Ctrl-click elsewhere) a name, or press F12.
//
// Where we look, in order:
//   1. the same file, using its parse tree (catches local functions,
//      parameters and variables),
//   2. if the name is imported there, the file it's imported from (lib/modules.ts),
//   3. the workspace symbol index (stores/symbols.svelte.ts),
//   4. a text search for definition-like lines (SearchService.FindDefinitions)
//      as a fallback for languages or files the index doesn't cover.
// Steps 3 and 4 prefer the checkout the file is in, so a workspace holding
// several worktrees of one repository doesn't offer every copy.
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
import { workspace } from '../stores/workspace.svelte'
import { git } from '../stores/git.svelte'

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
  const imports = readImports(tree, state.doc)
  const imported = imports.some((b) => b.local === name)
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
        .sort((a, b) => b.scope![0] - a.scope![0] || Number(b.line <= from.line) - Number(a.line <= from.line) || Math.abs(a.line - from.line) - Math.abs(b.line - from.line))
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

  // 3. Workspace index, preferring the project (checkout) you're in.
  const indexed = sameProject(symbols.lookup(name).filter((s) => !isHere(s)), here)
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

  // 4. Text search fallback: the server looks in this project first.
  nav.say(`Searching for ${name}…`)
  const found = ((await SearchService.FindDefinitions(name, here.rootId, projectDir(here)).catch(() => [])) ?? [])
    .map((m) => ({ rootId: m.rootId, path: m.path, line: m.line, col: m.col, len: m.len, kind: 'match', preview: m.preview.trim() }))
    .filter((c) => !isHere(c))
  nav.notice = ''
  show(name, found, from)
}

/**
 * The project a file belongs to: the git checkout it's in (each worktree is a
 * checkout of its own), else its workspace folder. Returned as an absolute
 * folder path.
 */
function projectOf(rootId: string, path: string): string {
  const root = workspace.rootsById.get(rootId)
  if (!root) return rootId
  const file = `${root.path}/${path}`
  let best = ''
  for (const r of git.repos) {
    if (r.top && r.top.length > best.length && file.startsWith(r.top + '/')) best = r.top
  }
  // A repository around the workspace folder still counts as that folder.
  return best.length > root.path.length ? best : root.path
}

/** The project's folder relative to its workspace folder ("" for all of it). */
function projectDir(here: Here): string {
  const root = workspace.rootsById.get(here.rootId)
  const project = projectOf(here.rootId, here.path)
  return root && project.startsWith(root.path + '/') ? project.slice(root.path.length + 1) : ''
}

/** The matches in the same project as here, or all of them if it has none.
 *  Two worktrees of a repository hold the same code, so without this every
 *  lookup would offer both. */
function sameProject<T extends { rootId: string; path: string }>(items: T[], here: Here): T[] {
  if (items.length < 2) return items
  const mine = projectOf(here.rootId, here.path)
  const same = items.filter((s) => projectOf(s.rootId, s.path) === mine)
  return same.length ? same : items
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
