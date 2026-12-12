// Drives Diffscope (server mode) in headless Chrome and saves README screenshots.
const puppeteer = require('puppeteer-core')
const OUT = process.argv[2]
const URL = 'http://127.0.0.1:8766/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function clickByText(page, selector, text, nth = 0) {
  const ok = await page.evaluate((selector, text, nth) => {
    const els = [...document.querySelectorAll(selector)].filter((e) => e.textContent.trim().startsWith(text))
    const el = els[nth]
    if (!el) return false
    el.scrollIntoView({ block: 'center' })
    el.click()
    return true
  }, selector, text, nth)
  if (!ok) throw new Error(`not found: ${selector} "${text}" #${nth}`)
}

async function scrollEditorTo(page, text) {
  // CodeMirror only renders visible lines, so step down until the text appears near the top.
  await page.evaluate(async (text) => {
    const sc = document.querySelector('.cm-scroller')
    for (let i = 0; i < 400; i++) {
      const line = [...document.querySelectorAll('.cm-line')].find((l) => l.textContent.includes(text))
      if (line) {
        sc.scrollTop += line.getBoundingClientRect().top - sc.getBoundingClientRect().top - 40
        return
      }
      sc.scrollTop += 300
      await new Promise((r) => setTimeout(r, 16))
    }
  }, text)
  await sleep(300)
}

;(async () => {
  const browser = await puppeteer.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    args: ['--hide-scrollbars', '--force-color-profile=srgb'],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 })
  await page.goto(URL, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.row', { timeout: 15000 })
  await sleep(1500)

  // 1. Code view: services/ expanded, git.go open.
  await clickByText(page, '.row', 'services')
  await sleep(500)
  await clickByText(page, '.row', 'git.go')
  await sleep(900)
  await scrollEditorTo(page, 'func ParseStatus(out []byte)')
  await page.mouse.move(1200, 880)
  await page.screenshot({ path: `${OUT}/01-code.png` })

  // 2. Changes + side-by-side diff of the unstaged edit to git.go.
  await clickByText(page, 'button.seg', '', 2) // third segment = Changes
  await sleep(600)
  await clickByText(page, '.row.file', 'git.go')
  // Wait until CodeMirror has syntax-highlighted both sides (headless Chrome
  // delays its background parsing), nudging it with small scrolls.
  for (let i = 0; i < 40; i++) {
    const n = await page.evaluate(() => document.querySelectorAll('.cm-merge-b .cm-content span[class*="\u037c"]').length)
    if (n > 30) break
    await page.evaluate(() => { const m = document.querySelector('.cm-mergeView'); if (m) { m.scrollTop += 1; m.scrollTop -= 1 } })
    await sleep(250)
  }
  await sleep(500)
  await page.screenshot({ path: `${OUT}/02-diff.png` })

  // 3. Search across the workspace, jump to a result.
  await clickByText(page, 'button.seg', '', 1)
  await sleep(300)
  await page.focus('.query input')
  await page.keyboard.type('Emitter', { delay: 20 })
  await sleep(1500)
  // Open the definition itself (match rows read "<line number><line text>").
  await page.evaluate(() => [...document.querySelectorAll('button.row.match')].find((b) => /type Emitter +func/.test(b.textContent)).click())
  await sleep(1000)
  await page.screenshot({ path: `${OUT}/03-search.png` })

  // 4. Quick Open.
  await page.keyboard.down('Meta')
  await page.keyboard.press('KeyP')
  await page.keyboard.up('Meta')
  await sleep(800)
  await page.keyboard.type('watcher', { delay: 30 })
  await sleep(700)
  await page.screenshot({ path: `${OUT}/04-quick-open.png` })
  await page.keyboard.press('Escape')
  await sleep(300)

  // 5. Welcome screen (left half only, so no local folder paths show).
  await page.keyboard.down('Control')
  await page.keyboard.press('KeyR')
  await page.keyboard.up('Control')
  await sleep(700)
  await clickByText(page, 'button.btn', 'Close Workspace')
  await sleep(1200)
  await page.screenshot({ path: `${OUT}/05-welcome.png`, clip: { x: 0, y: 150, width: 600, height: 620 } })

  await browser.close()
  console.log('done')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
