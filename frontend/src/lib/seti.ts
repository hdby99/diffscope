// File-type icons in the style of VS Code's default icon theme (Seti-UI).
//
// icons.json holds the SVG artwork and definitions.json the rules that map a
// file name to an icon and a colour, both from Seti-UI (MIT, see seti/LICENSE).
// The lookup order is the same as Seti's: exact file name, then extension
// (longest first, so "x.d.ts" can differ from "x.ts"), then partial name
// matches, then a plain default icon.
import icons from './seti/icons.json'
import definitions from './seti/definitions.json'

type Rule = [icon: string, color: string]
const defs = definitions as unknown as {
  files: Record<string, Rule>
  extensions: Record<string, Rule>
  partials: [string, Rule][]
  default: Rule
}
const svgs = icons as Record<string, string>

/** Seti's colour names, mapped to the colours VS Code uses on a dark theme. */
const COLORS: Record<string, string> = {
  blue: '#519aba',
  grey: '#6d7a80',
  'grey-light': '#8a98a4',
  green: '#8dc149',
  orange: '#e37933',
  pink: '#f55385',
  purple: '#a074c4',
  red: '#cc3e44',
  white: '#b8bcbf',
  yellow: '#cbcb41',
  ignore: '#56656b',
}

/** Rules Seti doesn't have (newer languages and common files), checked first. */
const EXTRA_FILES: Record<string, Rule> = {
  'go.mod': ['go2', 'grey-light'],
  'go.sum': ['lock', 'grey-light'],
  'go.work': ['go2', 'grey-light'],
  'taskfile.yml': ['makefile', 'orange'],
  'cargo.lock': ['lock', 'grey-light'],
  'pnpm-lock.yaml': ['lock', 'grey-light'],
}
const EXTRA_EXT: Record<string, Rule> = {
  '.svelte': ['html', 'orange'],
  '.astro': ['html', 'orange'],
  '.lock': ['lock', 'grey-light'],
  '.mts': ['typescript', 'blue'],
  '.cts': ['typescript', 'blue'],
  '.mjs': ['javascript', 'yellow'],
  '.cjs': ['javascript', 'yellow'],
}

function rule(name: string): Rule {
  const lower = name.toLowerCase()
  if (EXTRA_FILES[lower]) return EXTRA_FILES[lower]
  if (defs.files[name]) return defs.files[name]
  let ext = name.slice(name.indexOf('.'))
  while (ext.length > 0 && name.indexOf('.') >= 0) {
    const e = ext.toLowerCase()
    if (EXTRA_EXT[e]) return EXTRA_EXT[e]
    if (defs.extensions[e]) return defs.extensions[e]
    ext = ext.slice(1)
    const next = ext.indexOf('.')
    if (next < 0) break
    ext = ext.slice(next)
  }
  for (const [part, r] of defs.partials) if (name.includes(part)) return r
  return defs.default
}

export type SetiIcon = { svg: string; color: string }

const cache = new Map<string, SetiIcon>()

/** The icon for a file name (or path; only the last part is used). */
export function setiIcon(nameOrPath: string): SetiIcon {
  const name = nameOrPath.slice(nameOrPath.lastIndexOf('/') + 1)
  let hit = cache.get(name)
  if (!hit) {
    const [icon, color] = rule(name)
    hit = { svg: svgs[icon] ?? svgs['default'], color: COLORS[color] ?? COLORS.white }
    cache.set(name, hit)
  }
  return hit
}
