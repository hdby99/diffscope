// The click measurement: ⌘-click names imported with `from x.y import Name`
// in one worktree of a multi-worktree Python workspace, and compare where
// go-to-definition lands with the file the import line names.
//
//   node test/definitions/run.mjs measure.ts <workspace folder> <worktree> [clicks] [files]
//
// The workspace folder holds the worktrees as subfolders. Only imports whose
// module is a file in the worktree are used, so the right answer is known.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { click, indexed, workspaceOf } from './harness'

type Pick = { file: string; line: number; word: string; occ: number; name: string; expected: string; isModule: boolean }

function pyFiles(abs: string, rel = '', out: string[] = []): string[] {
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === '__pycache__' || e.name === 'node_modules') continue
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) pyFiles(join(abs, e.name), r, out)
    else if (e.name.endsWith('.py')) out.push(r)
  }
  return out
}

/** Does a path exist with exactly this case? (macOS file systems ignore case.) */
function exactly(wt: string, rel: string): boolean {
  let dir = wt
  for (const part of rel.split('/')) {
    if (!existsSync(dir) || !statSync(dir).isDirectory() || !readdirSync(dir).includes(part)) return false
    dir = join(dir, part)
  }
  return true
}

/** The file Python would load for module `a.b` (a package wins), relative to the worktree. */
function moduleFile(wt: string, module: string): string | null {
  const base = module.split('.').join('/')
  for (const p of [`${base}/__init__.py`, `${base}.py`]) if (exactly(wt, p) && statSync(join(wt, p)).isFile()) return p
  return null
}

/** Is this line a definition of name: def, class, or an assignment to it
 *  (also indented, under a module-level if/try, chained or in a tuple)? */
function defines(text: string, line: number, name: string): boolean {
  const l = text.split('\n')[line - 1] ?? ''
  return new RegExp(`^\\s*(async\\s+def|def|class)\\s+${name}\\b`).test(l) ||
    new RegExp(`^\\s*([\\w, ]+=\\s*)*([\\w ]*,\\s*)*${name}\\s*(,[\\w, ]*)?(:[^=]*)?=[^=]`).test(l)
}

// A fixed pseudo-random order, so runs pick the same clicks.
function shuffled<T>(xs: T[], seed = 7): T[] {
  const a = xs.slice()
  for (let i = a.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    const j = seed % (i + 1)
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

export default async function main(args: string[]): Promise<number> {
  const [wsArg, wtName, clicksArg = '300', filesArg = '60'] = args
  const ws = resolve(wsArg)
  const nClicks = Number(clicksArg)
  const nFiles = Number(filesArg)
  const perFile = Math.ceil(nClicks / nFiles)
  const wt = join(ws, wtName)
  const repos = readdirSync(ws)
    .filter((d) => existsSync(join(ws, d, '.git')))
    .map((d) => {
      const top = join(ws, d)
      const common = execFileSync('git', ['-C', top, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim()
      return { top, commonDir: common }
    })
  workspaceOf([{ id: 'r', path: ws }], repos)

  // Pick the clicks.
  const picks: Pick[] = []
  let filesUsed = 0
  for (const f of shuffled(pyFiles(wt).sort())) {
    if (filesUsed >= nFiles) break
    const text = readFileSync(join(wt, f), 'utf8')
    const lines = text.split('\n')
    const here: Pick[] = []
    lines.forEach((l, i) => {
      const m = /^from ([A-Za-z_][\w.]*) import ([A-Za-z_][\w, ]*)$/.exec(l.trim())
      if (!m || l !== l.trimStart()) return
      const mod = moduleFile(wt, m[1])
      if (!mod) return
      for (const part of m[2].split(',')) {
        const [name, alias] = part.trim().split(/\s+as\s+/)
        const word = alias ?? name
        if (!name || !/^[A-Za-z_]\w*$/.test(word)) continue
        // Expected: the module the line names, or the submodule it imports.
        const sub = moduleFile(wt, `${m[1]}.${name}`)
        // Click the first use after the imports, else the name in the import line.
        const re = new RegExp(`(?<![\\w.])${word}(?!\\w)`)
        let at = -1
        for (let j = i + 1; j < lines.length; j++) {
          if (/^\s*(from|import)\s/.test(lines[j]) || /^\s*#/.test(lines[j])) continue
          if (re.test(lines[j].replace(/(["']).*?\1/g, (s) => ' '.repeat(s.length)))) { at = j; break }
        }
        here.push(at >= 0
          ? { file: f, line: at + 1, word, occ: 0, name, expected: sub ?? mod, isModule: !!sub }
          : { file: f, line: i + 1, word, occ: 0, name, expected: sub ?? mod, isModule: !!sub })
      }
    })
    if (here.length < perFile) continue
    filesUsed++
    picks.push(...here.slice(0, perFile))
  }
  const sample = picks.slice(0, nClicks)
  console.log(`${sample.length} clicks in ${new Set(sample.map((p) => p.file)).size} files of ${wtName}`)

  const t0 = Date.now()
  await indexed('r', `${wtName}/${sample[0].file}`)
  console.log(`indexed ${wtName} in ${((Date.now() - t0) / 1000).toFixed(1)} s`)

  const rows: Record<string, number> = {
    'exact definition': 0,
    'right file, but in ANOTHER worktree': 0,
    'picker including the right one': 0,
    'picker without the right one': 0,
    'right file, not on the definition': 0,
    'wrong file': 0,
    'nothing found': 0,
  }
  const odd: string[] = []
  for (const p of sample) {
    const o = await click('r', `${wtName}/${p.file}`, { line: p.line, word: p.word, occ: p.occ })
    const exp = `${wtName}/${p.expected}`
    let row: string
    if (!o || o.kind === 'say') row = 'nothing found'
    else if (o.kind === 'picker') row = o.items.some((c) => c.path === exp) ? 'picker including the right one' : 'picker without the right one'
    else if (!o.path.startsWith(wtName + '/')) row = o.path.slice(o.path.indexOf('/') + 1) === p.expected ? 'right file, but in ANOTHER worktree' : 'wrong file'
    else {
      const text = readFileSync(join(ws, o.path), 'utf8')
      const onDef = p.isModule ? o.path === exp && o.line === 1 : defines(text, o.line, p.name)
      // A re-export: the module named in the import mentions the name (an
      // import of it) or star-imports, and we landed on a definition elsewhere.
      const named = readFileSync(join(ws, exp), 'utf8')
      const reexported = o.path !== exp && (new RegExp(`\\b${p.name}\\b`).test(named) || /import \*/.test(named))
      row = onDef && (o.path === exp || reexported) ? 'exact definition' : o.path === exp ? 'right file, not on the definition' : 'wrong file'
    }
    rows[row]++
    if (row !== 'exact definition' && odd.length < 40) odd.push(`${row}: ${p.file}:${p.line} ${p.word} (from ${p.expected}) -> ${JSON.stringify(o)}`)
  }
  console.log('\n  Result                                   count')
  for (const [k, v] of Object.entries(rows)) console.log(`  ${k.padEnd(40)} ${String(v).padStart(5)}`)
  console.log('\nNot exact:')
  for (const l of odd) console.log('  ' + l)
  return 0
}
