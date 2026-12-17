// Builds a test entry (tests.ts by default) with the real frontend sources
// and the stubs in stubs/, then runs it in Node.
//
//   node test/definitions/run.mjs                 # the tests
//   node test/definitions/run.mjs measure.ts ...  # the click measurement
//
// Uses only what the frontend already depends on: rolldown (through vite),
// TypeScript and the Svelte compiler for the .svelte.ts stores.
import { build } from 'rolldown'
import ts from 'typescript'
import { compileModule } from 'svelte/compiler'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const src = resolve(here, '../../src')
const entry = resolve(here, process.argv[2] ?? 'tests.ts')
const stub = (f) => join(here, 'stubs', f)
const replace = new Map([
  [join(src, 'lib/api.ts'), stub('api.ts')],
  [resolve(here, '../../bindings/diffscope/services/index.ts'), stub('api.ts')],
  [join(src, 'stores/workspace.svelte.ts'), stub('workspace.ts')],
  [join(src, 'stores/git.svelte.ts'), stub('git.ts')],
  [join(src, 'stores/nav.svelte.ts'), stub('nav.ts')],
])

const out = mkdtempSync(join(tmpdir(), 'diffscope-defs-'))
try {
  await build({
    input: entry,
    cwd: resolve(here, '../..'),
    platform: 'node',
    logLevel: 'warn',
    output: { dir: out, format: 'esm' },
    plugins: [
      {
        name: 'stubs',
        async resolveId(source, importer, opts) {
          if (!importer) return null
          const r = await this.resolve(source, importer, { ...opts, skipSelf: true })
          return r && replace.has(r.id) ? replace.get(r.id) : null
        },
      },
      {
        // Svelte runes ($state, $derived) in the stores: strip the types, then
        // compile like vite-plugin-svelte does.
        name: 'svelte-modules',
        transform(code, id) {
          if (!/\.svelte\.ts$/.test(id)) return null
          const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: false } }).outputText
          return { code: compileModule(js, { filename: id, generate: 'client' }).js.code, moduleType: 'js' }
        },
      },
    ],
  })
  // lib/keys.ts reads the platform when it loads (Node 20 has no navigator).
  globalThis.navigator ??= { platform: 'MacIntel', userAgent: 'node' }
  const main = await import(pathToFileURL(join(out, entry.split('/').pop().replace(/\.ts$/, '.js'))).href)
  const code = await main.default(process.argv.slice(3))
  process.exitCode = code ?? 0
} finally {
  rmSync(out, { recursive: true, force: true })
}
