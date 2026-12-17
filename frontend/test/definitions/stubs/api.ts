// Stand-in for lib/api.ts and the generated bindings: FileService and
// SearchService over folders on disk, as the Go services would answer.
import { readFileSync, statSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { env } from './env'

export const fileKey = (rootId: string, path: string) => `${rootId}:${path}`
export const errorText = (e: unknown) => String(e)

function rootPath(rootId: string): string {
  const r = env.roots.find((x) => x.id === rootId)
  if (!r) throw new Error('unknown folder')
  return r.path
}

function walk(abs: string, rel: string, out: string[]) {
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules' || e.name === '__pycache__') continue
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) walk(join(abs, e.name), r, out)
    else if (e.isFile()) out.push(r)
  }
}

export const FileService = {
  async ReadFile(rootId: string, path: string) {
    env.reads.push(`${rootId}:${path}`)
    const abs = join(rootPath(rootId), path)
    const st = statSync(abs)
    if (st.isDirectory()) throw new Error("that's a folder")
    const content = readFileSync(abs, 'utf8')
    return { rootId, path, content, isBinary: content.includes('\0'), truncated: false, notUtf8: false, size: st.size, eol: '\n', modUnixNano: Math.round(st.mtimeMs * 1e6) }
  },
  async ListProjectFiles(rootId: string, dir: string) {
    const out: string[] = []
    walk(join(rootPath(rootId), dir), dir, out)
    return out
  },
  async ListAllFiles() {
    const out: { rootId: string; path: string }[] = []
    for (const r of env.roots) {
      const files: string[] = []
      walk(r.path, '', files)
      for (const f of files) out.push({ rootId: r.id, path: f })
    }
    return out
  },
}

// The same patterns as services/definitions.go.
function definitionPattern(n: string): RegExp {
  const kw = '(?:func|function|def|class|struct|interface|type|enum|trait|impl|fn|let|const|var|val|module|protocol|object|record|macro|defn|sub|alias)'
  const mods = '(?:(?:public|private|protected|internal|static|async|override|export|default|readonly|abstract|final|virtual|inline|pub(?:\\([a-z]+\\))?|open)\\s+)*'
  return new RegExp([
    `\\b${kw}\\s+(?:\\([^)]*\\)\\s*)?(?:[A-Za-z_$][\\w$]*\\s*\\.\\s*)?${n}\\b`,
    `\\b${n}\\s*(?::\\s*[^=;]+)?\\s*=\\s*(?:async\\s+)?(?:function\\b|\\([^)]*\\)\\s*(?::\\s*[^=]+)?=>|[A-Za-z_$][\\w$]*\\s*=>)`,
    `^\\s*${mods}${n}\\s*(?:<[^>]*>)?\\s*\\([^)]*\\)\\s*(?::\\s*[^{;]+)?\\{`,
    `\\b${n}\\s*:\\s*(?:async\\s+)?(?:function\\b|\\([^)]*\\)\\s*=>)`,
  ].join('|'))
}
const pythonAssignment = (n: string) => new RegExp(`^${n}\\s*(?::[^=\\n]*)?=(?:[^=]|$)`)

function search(name: string, roots: string[], dir: string) {
  const out: any[] = []
  const general = definitionPattern(name)
  const py = pythonAssignment(name)
  for (const r of env.roots.filter((x) => !roots.length || roots.includes(x.id))) {
    const files: string[] = []
    walk(join(r.path, dir), dir, files)
    for (const f of files) {
      if (!/\.(py|pyi|js|jsx|ts|tsx|mjs|cjs|go)$/.test(f)) continue
      const lines = readFileSync(join(r.path, f), 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (general.test(line) || (/\.pyi?$/.test(f) && py.test(line))) {
          const col = Math.max(0, line.indexOf(name))
          out.push({ rootId: r.id, path: f, line: i + 1, col, len: name.length, preview: line, previewCol: col })
        }
      })
      if (out.length >= 50) return out.slice(0, 50)
    }
  }
  return out
}

export const SearchService = {
  async FindDefinitions(name: string, rootId: string, dir: string) {
    if (rootId) {
      const near = search(name, [rootId], dir)
      if (near.length) return near
    }
    return search(name, [], '')
  },
}
