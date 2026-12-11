// Wraps raw 2x screenshots in a macOS-style window frame for the README.
// usage: node frame.js <rawDir> <outDir>
const sharp = require('sharp')
const fs = require('fs')
const [RAW, OUT] = process.argv.slice(2)
fs.mkdirSync(OUT, { recursive: true })

const S = 2 // screenshots are 2x
async function frame(name, { lights = true, padLeft = 0 } = {}) {
  let img = sharp(`${RAW}/${name}.png`)
  if (padLeft) img = img.extend({ left: padLeft * S, background: '#1f1f24' })
  const buf = await img.png().toBuffer()
  const { width: w, height: h } = await sharp(buf).metadata()
  const r = 11 * S, pad = 48 * S

  const mask = Buffer.from(`<svg width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${r}" fill="#fff"/></svg>`)
  const rounded = await sharp(buf).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer()

  const lightsSvg = lights
    ? [['#ff5f57', '#e0443e'], ['#febc2e', '#dea123'], ['#28c840', '#1aab29']]
        .map(([f, s], i) => `<circle cx="${(20 + i * 20) * S}" cy="${19 * S}" r="${6 * S}" fill="${f}" stroke="${s}" stroke-width="${0.5 * S}"/>`)
        .join('')
    : ''
  const overlay = Buffer.from(`<svg width="${w}" height="${h}">
    ${lightsSvg}
    <rect x="${0.5 * S}" y="${0.5 * S}" width="${w - S}" height="${h - S}" rx="${r}" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="${S}"/>
  </svg>`)
  const win = await sharp(rounded).composite([{ input: overlay }]).png().toBuffer()

  const W = w + pad * 2, H = h + pad * 2
  const shadow = Buffer.from(`<svg width="${W}" height="${H}">
    <defs><filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${18 * S}"/></filter></defs>
    <rect x="${pad}" y="${pad + 14 * S}" width="${w}" height="${h}" rx="${r}" fill="rgba(0,0,0,0.42)" filter="url(#s)"/>
  </svg>`)
  const composed = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: shadow }, { input: win, left: pad, top: pad }])
    .png()
    .toBuffer()
  await sharp(composed).resize(lights ? 1600 : 900).png({ compressionLevel: 9 }).toFile(`${OUT}/${name}.png`)
  console.log('framed', name)
}

;(async () => {
  for (const n of ['01-code', '02-diff', '03-search', '04-quick-open']) await frame(n)
  await frame('05-welcome', { lights: false, padLeft: 60 })
})()
