// Source of the Diffscope app icon. Builds the SVG (Apple's 1024 px icon grid)
// and renders it to PNG with sharp.
//
//   npm install sharp
//   node make.js appicon.svg ../appicon.png
//   wails3 task common:generate:icons      # -> darwin/icons.icns, windows/icon.ico
const fs = require('fs')
const sharp = require('sharp')

// --- macOS "squircle": a superellipse inside the 824x824 body at (100,100) ---
function squircle(x, y, size, n = 5) {
  const cx = x + size / 2, cy = y + size / 2, r = size / 2
  const pts = []
  for (let i = 0; i < 360; i++) {
    const t = (i / 360) * 2 * Math.PI
    const c = Math.cos(t), s = Math.sin(t)
    pts.push([cx + r * Math.sign(c) * Math.pow(Math.abs(c), 2 / n), cy + r * Math.sign(s) * Math.pow(Math.abs(s), 2 / n)])
  }
  return 'M' + pts.map(p => p.map(v => v.toFixed(2)).join(' ')).join(' L') + ' Z'
}
const body = squircle(100, 100, 824, 4.4)

// --- the diff content: two columns of "code" lines ---
const ROW0 = 262, STEP = 58, H = 20
const left = [[0.55, 0.2], [0.8, 0.15], [0.42, 0.25], [0.7, 0.2], [0.62, 0.3], [0.35, 0.2], [0.76, 0.18], [0.5, 0.22], [0.66, 0.16], [0.4, 0.2]]
const right = [[0.55, 0.2], [0.8, 0.15], [0.42, 0.25], [0.78, 0.2], [0.66, 0.3], [0.35, 0.2], [0.58, 0.18], [0.5, 0.22], [0.66, 0.16], [0.4, 0.2]]
// row index -> kind on each side
const removed = new Set([3, 4]) // left
const added = new Set([3, 4, 6]) // right
const LX = 196, RX = 540, COLW = 288

function line(x, y, w, kw, colorKw, colorRest) {
  const k = Math.max(26, w * kw)
  return `<rect x="${x}" y="${y}" width="${k.toFixed(1)}" height="${H}" rx="${H / 2}" fill="${colorKw}"/>` +
    `<rect x="${(x + k + 12).toFixed(1)}" y="${y}" width="${Math.max(10, w - k - 12).toFixed(1)}" height="${H}" rx="${H / 2}" fill="${colorRest}"/>`
}

let content = ''
for (let i = 0; i < 10; i++) {
  const y = ROW0 + i * STEP
  // left column
  if (removed.has(i)) {
    content += `<rect x="${LX - 22}" y="${y - 15}" width="${COLW + 30}" height="${H + 30}" fill="#ff453a" fill-opacity="0.26"/>`
    content += line(LX, y, COLW * left[i][0], left[i][1], '#ff8a80', 'rgba(255,138,128,0.82)')
  } else if (added.has(i)) {
    // the other side added a line: show a hatched gap here
    content += `<rect x="${LX - 22}" y="${y - 15}" width="${COLW + 30}" height="${H + 30}" fill="url(#hatch)"/>`
  } else {
    content += line(LX, y, COLW * left[i][0], left[i][1], 'rgba(255,255,255,0.30)', 'rgba(255,255,255,0.14)')
  }
  // right column
  if (added.has(i)) {
    content += `<rect x="${RX - 14}" y="${y - 15}" width="${COLW + 36}" height="${H + 30}" fill="#30d158" fill-opacity="0.22"/>`
    content += line(RX, y, COLW * right[i][0], right[i][1], '#5fe08a', 'rgba(95,224,138,0.75)')
  } else {
    content += line(RX, y, COLW * right[i][0], right[i][1], 'rgba(255,255,255,0.30)', 'rgba(255,255,255,0.14)')
  }
}
// the divider between the two sides
content = `<rect x="511" y="222" width="2" height="590" fill="rgba(255,255,255,0.08)"/>` + content

// --- the lens ---
const LCX = 590, LCY = 520, LR = 178, MAG = 1.5
const hx1 = LCX + (LR + 6) * Math.SQRT1_2, hy1 = LCY + (LR + 6) * Math.SQRT1_2
const hx2 = 812, hy2 = 742

const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#3a4250"/>
      <stop offset="1" stop-color="#14171d"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.3" cy="0.12" r="0.75">
      <stop offset="0" stop-color="#6f8bb0" stop-opacity="0.28"/>
      <stop offset="1" stop-color="#6f8bb0" stop-opacity="0"/>
    </radialGradient>
    <pattern id="hatch" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="14" height="14" fill="rgba(255,255,255,0.025)"/>
      <rect width="5" height="14" fill="rgba(255,255,255,0.06)"/>
    </pattern>
    <linearGradient id="metal" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#f6f8fa"/>
      <stop offset="0.45" stop-color="#b9c1cb"/>
      <stop offset="0.7" stop-color="#8a939f"/>
      <stop offset="1" stop-color="#d6dce3"/>
    </linearGradient>
    <linearGradient id="handle" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#c8cfd7"/>
      <stop offset="1" stop-color="#6b7480"/>
    </linearGradient>
    <radialGradient id="glass" cx="0.35" cy="0.3" r="0.8">
      <stop offset="0" stop-color="#9fc2ff" stop-opacity="0.16"/>
      <stop offset="1" stop-color="#0b1220" stop-opacity="0.35"/>
    </radialGradient>
    <clipPath id="bodyClip"><path d="${body}"/></clipPath>
    <clipPath id="lensClip"><circle cx="${LCX}" cy="${LCY}" r="${LR}"/></clipPath>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="125%">
      <feDropShadow dx="0" dy="12" stdDeviation="14" flood-color="#000" flood-opacity="0.38"/>
    </filter>
    <filter id="lensShadow" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="14" stdDeviation="16" flood-color="#000" flood-opacity="0.5"/>
    </filter>
    <g id="content">${content}</g>
  </defs>

  <!-- body -->
  <path d="${body}" fill="url(#bg)" filter="url(#shadow)"/>
  <g clip-path="url(#bodyClip)">
    <rect width="1024" height="1024" fill="url(#glow)"/>
    <use xlink:href="#content" href="#content"/>
  </g>
  <path d="${body}" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="3"/>

  <!-- lens: handle, magnified content, glass, rim -->
  <g filter="url(#lensShadow)">
    <line x1="${hx1.toFixed(1)}" y1="${hy1.toFixed(1)}" x2="${hx2}" y2="${hy2}" stroke="url(#handle)" stroke-width="62" stroke-linecap="round"/>
    <line x1="${(hx1 + 22).toFixed(1)}" y1="${(hy1 + 22).toFixed(1)}" x2="${hx2 - 8}" y2="${hy2 - 8}" stroke="rgba(255,255,255,0.35)" stroke-width="6" stroke-linecap="round" transform="translate(-14 10)"/>
    <circle cx="${LCX}" cy="${LCY}" r="${LR}" fill="#161a21"/>
  </g>
  <g clip-path="url(#lensClip)">
    <rect x="0" y="0" width="1024" height="1024" fill="#1b2029"/>
    <g transform="translate(${LCX} ${LCY}) scale(${MAG}) translate(${-LCX} ${-LCY})">
      <use xlink:href="#content" href="#content"/>
    </g>
    <circle cx="${LCX}" cy="${LCY}" r="${LR}" fill="url(#glass)"/>
    <path d="M ${LCX - 128} ${LCY - 70} A ${LR - 36} ${LR - 36} 0 0 1 ${LCX - 40} ${LCY - 136}" fill="none" stroke="rgba(255,255,255,0.35)" stroke-width="14" stroke-linecap="round"/>
  </g>
  <circle cx="${LCX}" cy="${LCY}" r="${LR + 14}" fill="none" stroke="url(#metal)" stroke-width="30"/>
  <circle cx="${LCX}" cy="${LCY}" r="${LR - 1}" fill="none" stroke="rgba(0,0,0,0.45)" stroke-width="3"/>
  <circle cx="${LCX}" cy="${LCY}" r="${LR + 29}" fill="none" stroke="rgba(0,0,0,0.25)" stroke-width="2"/>
</svg>
`

const [outSvg, outPng] = process.argv.slice(2)
fs.writeFileSync(outSvg, svg)
sharp(Buffer.from(svg), { density: 72 }).resize(1024, 1024).png().toFile(outPng).then(() => console.log('wrote', outPng))
