// Turns the app's CSS colours into a colour theme for the terminal.
import type { ITheme } from '@xterm/xterm'

/** The terminal's colours in the current app theme. xterm needs plain hex colours. */
export function terminalTheme(): ITheme {
  const probe = document.body.appendChild(document.createElement('i'))
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  // Draw the colour over the background and read it back: that resolves
  // variables, system colours, color-mix() and transparency alike.
  const hex = (name: string, over = true) => {
    for (const v of over ? ['--bg', name] : [name]) {
      probe.style.color = `var(${v})`
      ctx.fillStyle = getComputedStyle(probe).color
      ctx.fillRect(0, 0, 1, 1)
    }
    return '#' + [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((n) => n.toString(16).padStart(2, '0')).join('')
  }
  const text = hex('--text')
  const muted = hex('--text-muted')
  const theme: ITheme = {
    background: hex('--bg', false),
    foreground: text,
    cursor: text,
    cursorAccent: hex('--bg', false),
    selectionBackground: hex('--selection'),
    black: hex('--bg-elevated'),
    red: hex('--sys-red'),
    green: hex('--sys-green'),
    yellow: hex('--sys-yellow'),
    blue: hex('--syn-link'),
    magenta: hex('--sys-purple'),
    cyan: hex('--sys-cyan'),
    white: text,
  }
  probe.remove()
  return {
    ...theme,
    brightBlack: muted,
    brightRed: theme.red,
    brightGreen: theme.green,
    brightYellow: theme.yellow,
    brightBlue: theme.blue,
    brightMagenta: theme.magenta,
    brightCyan: theme.cyan,
    brightWhite: '#ffffff',
  }
}
