// JavaScript/TypeScript check: ⌘-click every name imported with a relative
// `import { X } from './y'` in the .ts files under a folder, and record where
// each lands. Used to compare builds: the output should not change.
//
//   node test/definitions/run.mjs measure-ts.ts <repository> <folder inside it>
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { click, indexed, workspaceOf } from './harness'

function tsFiles(abs: string, rel: string, out: string[] = []): string[] {
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue
    const r = `${rel}/${e.name}`
    if (e.isDirectory()) tsFiles(join(abs, e.name), r, out)
    else if (/\.ts$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(r)
  }
  return out
}

export default async function main([repoArg, folder]: string[]): Promise<number> {
  const repo = resolve(repoArg)
  workspaceOf([{ id: 'r', path: repo }], [{ top: repo, commonDir: join(repo, '.git') }])
  const files = tsFiles(join(repo, folder), folder).sort()
  await indexed('r', files[0])
  let n = 0
  const lines: string[] = []
  for (const f of files) {
    const text = readFileSync(join(repo, f), 'utf8').split('\n')
    for (let i = 0; i < text.length; i++) {
      const m = /^import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+'(\.[^']*)'/.exec(text[i])
      if (!m) continue
      for (const part of m[1].split(',')) {
        const word = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop()!
        if (!/^[A-Za-z_$][\w$]*$/.test(word)) continue
        let at = i
        for (let j = i + 1; j < text.length; j++) if (new RegExp(`(?<![\\w$.])${word.replace(/\$/g, '\\$')}(?![\\w$])`).test(text[j]) && !/^import/.test(text[j])) { at = j; break }
        const o = await click('r', f, { line: at + 1, word })
        n++
        lines.push(`${f}:${at + 1} ${word} -> ${o?.kind === 'jump' ? `${o.path}:${o.line}` : JSON.stringify(o)}`)
      }
    }
  }
  console.log(lines.join('\n'))
  console.log(`${n} clicks`)
  return 0
}
