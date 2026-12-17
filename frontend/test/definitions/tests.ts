// Go-to-definition tests (Python imports, projects/worktrees, a JavaScript
// check). Run: npm run test:definitions
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { click, env, indexed, symbols, workspaceOf, type Outcome } from './harness'

const files: Record<string, string> = {
  'app/__init__.py': 'from .core.models import Account\n',
  'app/settings.py': 'MAX_RETRIES = 3\nTIMEOUT: int = 30\nA, B = 1, 2\nif True:\n    FLAG = 1\n\ndef configure():\n    INNER = 2\n    return INNER\n',
  'app/core/__init__.py': '',
  'app/core/models.py': 'class Account:\n    pass\n\n\ndef make_account():\n    return Account()\n\n\nLIMIT = 10\n',
  'app/core/helpers.py': 'def helper():\n    pass\n\n\ndef make_account():\n    return None\n',
  'app/core/other.py': 'def orphan():\n    pass\n',
  'app/core/views.py': [
    'from .models import Account, make_account', //  1
    'from ..settings import MAX_RETRIES, TIMEOUT, A', //  2
    'from app.core.models import LIMIT as CAP', //  3
    'from app import Account as ReAccount', //  4
    'import app.core.helpers as h', //  5
    'import app.core.models', //  6
    'from app.core import helpers', //  7
    'from django.db import models as djm', //  8
    'from . import (', //  9
    '    models,', // 10
    '    helpers as hp,', // 11
    ')', // 12
    '', // 13
    '', // 14
    'def view(request, limit=CAP):', // 15
    '    count = 1', // 16
    '    for i in range(3):', // 17
    '        count = count + i', // 18
    '    Account()', // 19
    '    make_account()', // 20
    '    print(MAX_RETRIES, TIMEOUT, A, CAP, ReAccount)', // 21
    '    h.helper()', // 22
    '    app.core.models.LIMIT', // 23
    '    helpers.make_account()', // 24
    '    djm.Model', // 25
    '    models.Account', // 26
    '    hp.helper()', // 27
    '    orphan()', // 28
    '    return request, count, limit', // 29
    '',
  ].join('\n'),
  'src/pkgx/__init__.py': '',
  'src/pkgx/util.py': 'def tool():\n    pass\n',
  'src/pkgx/run.py': 'from pkgx.util import tool\n\ntool()\n',
  'web/util.js': 'export function format(x) {\n  return x\n}\n',
  'web/app.js': "import { format } from './util'\n\nformat(1)\n",
}

let failures = 0
let passed = 0
function check(label: string, got: Outcome | null, want: (o: Outcome | null) => boolean) {
  if (want(got)) {
    passed++
    console.log(`  ok    ${label}`)
  } else {
    failures++
    console.log(`  FAIL  ${label}\n        got ${JSON.stringify(got)}`)
  }
}
const jumpTo = (rootId: string, path: string, line: number) => (o: Outcome | null) =>
  o?.kind === 'jump' && o.rootId === rootId && o.path === path && o.line === line

export default async function main(): Promise<number> {
  const tmp = mkdtempSync(join(tmpdir(), 'diffscope-fixture-'))
  try {
    // One workspace folder with two worktrees of one repository (a, b) and an
    // unrelated repository (other).
    for (const [p, text] of Object.entries(files)) {
      const abs = join(tmp, 'a', p)
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, text)
    }
    cpSync(join(tmp, 'a'), join(tmp, 'b'), { recursive: true })
    mkdirSync(join(tmp, 'other'))
    writeFileSync(join(tmp, 'other', 'lib.py'), 'def orphan():\n    pass\n\ndef only_in_other():\n    pass\n')
    writeFileSync(join(tmp, 'b', 'app', 'uses_other.py'), 'only_in_other()\n')
    workspaceOf([{ id: 'r', path: tmp }], [
      { top: join(tmp, 'a'), commonDir: join(tmp, 'a', '.git') },
      { top: join(tmp, 'b'), commonDir: join(tmp, 'a', '.git') },
      { top: join(tmp, 'other'), commonDir: join(tmp, 'other', '.git') },
    ])

    console.log('a click in a project that is not indexed yet')
    // Worktree a is indexed; b is not. orphan() is used in b without an import.
    await indexed('r', 'a/app/core/views.py')
    const early = await click('r', 'b/app/core/views.py', { line: 28, word: 'orphan' })
    check('orphan() in b (b not indexed) never lands in a', early, (o) => !JSON.stringify(o).includes('"a/'))
    check('… and finds b’s own copy by text search', early, jumpTo('r', 'b/app/core/other.py', 1))

    await indexed('r', 'b/app/core/views.py')
    const V = 'b/app/core/views.py'
    const M = 'b/app/core/models.py'
    console.log('Python imports (clicks in worktree b, a also indexed)')
    check('imported class Account', await click('r', V, { line: 19, word: 'Account' }), jumpTo('r', M, 1))
    check('imported function make_account (also defined in helpers.py)', await click('r', V, { line: 20, word: 'make_account' }), jumpTo('r', M, 5))
    check('imported constant from parent package (..settings)', await click('r', V, { line: 21, word: 'MAX_RETRIES' }), jumpTo('r', 'b/app/settings.py', 1))
    check('annotated assignment TIMEOUT: int = 30', await click('r', V, { line: 21, word: 'TIMEOUT' }), jumpTo('r', 'b/app/settings.py', 2))
    check('tuple assignment A, B = …', await click('r', V, { line: 21, word: 'A' }), jumpTo('r', 'b/app/settings.py', 3))
    check('from a.b import f as g, click a use of g', await click('r', V, { line: 21, word: 'CAP' }), jumpTo('r', M, 9))
    check('re-export through __init__.py', await click('r', V, { line: 21, word: 'ReAccount' }), jumpTo('r', M, 1))
    check('import a.b as c, then c.f', await click('r', V, { line: 22, word: 'helper' }), jumpTo('r', 'b/app/core/helpers.py', 1))
    check('import a.b, then a.b.X', await click('r', V, { line: 23, word: 'LIMIT' }), jumpTo('r', M, 9))
    check('from pkg import submodule, then submodule.f', await click('r', V, { line: 24, word: 'make_account' }), jumpTo('r', 'b/app/core/helpers.py', 5))
    check('from . import (models, …) over several lines, then models.X', await click('r', V, { line: 26, word: 'Account' }), jumpTo('r', M, 1))
    check('from . import helpers as hp, then hp.f', await click('r', V, { line: 27, word: 'helper' }), jumpTo('r', 'b/app/core/helpers.py', 1))
    check('click on the name in the import line', await click('r', V, { line: 1, word: 'make_account' }), jumpTo('r', M, 5))
    check('click on the alias in the import line', await click('r', V, { line: 3, word: 'CAP' }), jumpTo('r', M, 9))
    check('click on the module path in the import line', await click('r', V, { line: 3, word: 'models' }), jumpTo('r', M, 1))
    check('package outside the project: no jump', await click('r', V, { line: 25, word: 'Model' }), (o) => o?.kind === 'say' && o.msg.includes('django.db'))
    check('src/ layout: from pkgx.util import tool', await click('r', 'b/src/pkgx/run.py', { line: 3, word: 'tool' }), jumpTo('r', 'b/src/pkgx/util.py', 1))

    console.log('Python in the same file')
    check('local assignment in a function', await click('r', V, { line: 29, word: 'count' }), jumpTo('r', V, 16))
    check('parameter', await click('r', V, { line: 29, word: 'request' }), jumpTo('r', V, 15))
    check('parameter with a default', await click('r', V, { line: 29, word: 'limit' }), jumpTo('r', V, 15))
    check('assignment inside a function', await click('r', 'b/app/settings.py', { line: 9, word: 'INNER' }), jumpTo('r', 'b/app/settings.py', 8))

    console.log('projects')
    check('name only in an unrelated repository: found there', await click('r', 'b/app/uses_other.py', { line: 1, word: 'only_in_other' }), jumpTo('r', 'other/lib.py', 4))
    const key = (p: string) => join(tmp, p)
    check('index: module-level FLAG under if is kept', null, () => symbols.get(key('b'))!.lookup('FLAG').length === 1)
    check('index: INNER inside a function is left out', null, () => symbols.get(key('b'))!.lookup('INNER').length === 0)
    check('index: b holds only b files', null, () => symbols.get(key('b'))!.lookup('Account').every((s) => s.path.startsWith('b/')))
    check('status describes the current project', null, () => symbols.current?.project.key === key('b'))
    await indexed('r', 'other/lib.py')
    writeFileSync(join(tmp, 'c.py'), '')
    mkdirSync(join(tmp, 'c'))
    env.repos.push({ top: join(tmp, 'c'), commonDir: join(tmp, 'c', '.git') })
    writeFileSync(join(tmp, 'c', 'x.py'), 'X = 1\n')
    await indexed('r', 'c/x.py')
    check('at most 3 projects: the oldest (a) is dropped', null, () => !symbols.get(key('a')) && !!symbols.get(key('b')) && !!symbols.get(key('c')))

    console.log('JavaScript (unchanged)')
    check('relative import', await click('r', 'b/web/app.js', { line: 3, word: 'format' }), jumpTo('r', 'b/web/util.js', 1))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  console.log(`\n${passed} passed, ${failures} failed`)
  return failures ? 1 : 0
}
