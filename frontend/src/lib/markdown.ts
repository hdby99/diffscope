// Markdown -> DOM, for the preview of .md files.
//
// The text is parsed with Lezer's Markdown grammar (the one CodeMirror uses for
// highlighting) plus GitHub's extensions: tables, task lists, strikethrough
// and bare links. We then walk the parse tree and build elements ourselves.
//
// Nothing here ever uses innerHTML. Every piece of the file ends up in a text
// node or a plain attribute, so a hostile README cannot put script, styles or
// remote content into the window. Raw HTML in the file is not rendered: block
// HTML shows its readable text, inline tags are dropped, and images show their
// alt text (the app only reads text files).
import { parser as baseParser, GFM } from '@lezer/markdown'
import type { SyntaxNode } from '@lezer/common'

const parser = baseParser.configure(GFM)

/** Marker tokens that are syntax, not content. */
const MARKS = new Set(['EmphasisMark', 'CodeMark', 'LinkMark', 'StrikethroughMark', 'HeaderMark', 'QuoteMark', 'ListMark', 'TaskMarker'])

function el<K extends keyof HTMLElementTagNameMap>(tag: K, parent?: Node): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  parent?.appendChild(e)
  return e
}

/** The readable text of an HTML snippet. DOMParser builds an inert document: no scripts run, nothing loads. */
function htmlText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('img').forEach((img) => img.replaceWith(doc.createTextNode(`[${img.getAttribute('alt') || 'image'}]`)))
  doc.querySelectorAll('br').forEach((br) => br.replaceWith(doc.createTextNode('\n')))
  return (doc.body.textContent ?? '').trim()
}

const decodeEntity = (s: string) => new DOMParser().parseFromString(s, 'text/html').documentElement.textContent ?? s

/** GitHub-style heading id: lower case, punctuation removed, spaces to hyphens. */
export function slug(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-')
}

const labelKey = (s: string) => s.replace(/^\[|\]$/g, '').trim().replace(/\s+/g, ' ').toLowerCase()

class Renderer {
  private defs = new Map<string, string>()
  private slugs = new Map<string, number>()

  constructor(private src: string, private tree: SyntaxNode) {
    for (let n = tree.firstChild; n; n = n.nextSibling) {
      if (n.name !== 'LinkReference') continue
      const label = n.getChild('LinkLabel')
      const url = n.getChild('URL')
      if (label && url) this.defs.set(labelKey(this.text(label)), this.url(url))
    }
  }

  private text(n: { from: number; to: number }) {
    return this.src.slice(n.from, n.to)
  }

  private url(n: SyntaxNode) {
    return this.text(n).replace(/^<|>$/g, '')
  }

  render(): HTMLElement {
    const root = el('div')
    this.blocks(this.tree, root)
    return root
  }

  // ---- blocks ----

  private blocks(node: SyntaxNode, parent: HTMLElement) {
    for (let c = node.firstChild; c; c = c.nextSibling) this.block(c, parent)
  }

  private block(n: SyntaxNode, parent: HTMLElement) {
    const name = n.name
    const heading = /^(?:ATXHeading|SetextHeading)([1-6])$/.exec(name)
    if (heading) return this.heading(n, parent, Number(heading[1]))
    switch (name) {
      case 'Paragraph':
        return this.inline(n, el('p', parent), n.from, n.to)
      case 'Task': {
        // "- [x] item": the checkbox, then the text.
        const p = el('p', parent)
        const marker = n.getChild('TaskMarker')
        const box = el('input', p)
        box.type = 'checkbox'
        box.disabled = true
        box.checked = !!marker && /[xX]/.test(this.text(marker))
        box.setAttribute('aria-label', box.checked ? 'Done' : 'Not done')
        return this.inline(n, p, marker ? marker.to : n.from, n.to)
      }
      case 'BulletList':
      case 'OrderedList': {
        const list = el(name === 'BulletList' ? 'ul' : 'ol', parent)
        if (list instanceof HTMLOListElement) {
          const first = /^\s*(\d+)/.exec(this.text(n))
          if (first && first[1] !== '1') list.start = Number(first[1])
        }
        for (let c = n.firstChild; c; c = c.nextSibling) if (c.name === 'ListItem') this.blocks(c, el('li', list))
        return
      }
      case 'Blockquote':
        return this.blocks(n, el('blockquote', parent))
      case 'FencedCode':
      case 'CodeBlock': {
        const code = el('code', el('pre', parent))
        code.textContent = this.codeText(n)
        return
      }
      case 'HorizontalRule':
        el('hr', parent)
        return
      case 'Table':
        return this.table(n, parent)
      case 'HTMLBlock': {
        const text = htmlText(this.text(n))
        if (text) el('p', parent).textContent = text
        return
      }
      default:
        // LinkReference, comments, anything we don't know: nothing to show.
        return
    }
  }

  private heading(n: SyntaxNode, parent: HTMLElement, level: number) {
    const h = el(`h${level}` as 'h1', parent)
    const marks: SyntaxNode[] = []
    for (let c = n.firstChild; c; c = c.nextSibling) if (c.name === 'HeaderMark') marks.push(c)
    let from = n.from
    let to = n.to
    if (n.name.startsWith('ATX')) {
      if (marks[0]) from = marks[0].to
      if (marks.length > 1) to = marks[marks.length - 1].from // closing hashes
    } else if (marks[0]) {
      to = marks[0].from // the === or --- underline
    }
    while (from < to && /\s/.test(this.src[from])) from++
    while (to > from && /\s/.test(this.src[to - 1])) to--
    this.inline(n, h, from, to)
    const base = slug(h.textContent ?? '')
    const seen = this.slugs.get(base) ?? 0
    this.slugs.set(base, seen + 1)
    if (base) h.id = seen ? `${base}-${seen}` : base
  }

  /** The text of a code block: one CodeText per line, with blank lines (and any quote or list prefixes) in between. */
  private codeText(n: SyntaxNode): string {
    let out = ''
    let prev = -1
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.name !== 'CodeText') continue
      if (prev >= 0) out += '\n'.repeat(Math.max(1, (this.src.slice(prev, c.from).match(/\n/g) ?? []).length))
      out += this.text(c)
      prev = c.to
    }
    return out
  }

  private table(n: SyntaxNode, parent: HTMLElement) {
    const table = el('table', parent)
    let align: string[] = []
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.name === 'TableDelimiter' && !c.firstChild) {
        align = this.text(c).split('|').map((s) => s.trim()).filter(Boolean).map((s) => (s.startsWith(':') && s.endsWith(':') ? 'center' : s.endsWith(':') ? 'right' : s.startsWith(':') ? 'left' : ''))
      }
    }
    let head: HTMLElement | undefined
    let body: HTMLElement | undefined
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.name !== 'TableHeader' && c.name !== 'TableRow') continue
      const isHead = c.name === 'TableHeader'
      const tr = el('tr', isHead ? (head ??= el('thead', table)) : (body ??= el('tbody', table)))
      let i = 0
      for (let cell = c.firstChild; cell; cell = cell.nextSibling) {
        if (cell.name !== 'TableCell') continue
        const td = el(isHead ? 'th' : 'td', tr)
        if (align[i]) td.style.textAlign = align[i]
        this.inline(cell, td, cell.from, cell.to)
        i++
      }
    }
  }

  // ---- inline ----

  /** Render node's inline content between from and to: its text, and the elements for its children. */
  private inline(node: SyntaxNode, parent: HTMLElement, from: number, to: number) {
    let pos = from
    const text = (end: number) => {
      if (end > pos) parent.appendChild(document.createTextNode(this.src.slice(pos, end)))
    }
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.from < from || c.to > to) continue
      text(c.from)
      pos = c.to
      if (MARKS.has(c.name)) continue
      this.inlineNode(c, parent)
    }
    text(to)
    // Hard-wrapped lines are one paragraph: leave the newlines for the browser to fold.
  }

  private inlineNode(n: SyntaxNode, parent: HTMLElement) {
    switch (n.name) {
      case 'Emphasis':
        return this.inline(n, el('em', parent), n.from, n.to)
      case 'StrongEmphasis':
        return this.inline(n, el('strong', parent), n.from, n.to)
      case 'Strikethrough':
        return this.inline(n, el('del', parent), n.from, n.to)
      case 'InlineCode': {
        const marks = this.marks(n, 'CodeMark')
        const from = marks[0] ? marks[0].to : n.from
        const to = marks.length > 1 ? marks[marks.length - 1].from : n.to
        el('code', parent).textContent = this.src.slice(from, to).replace(/\n/g, ' ')
        return
      }
      case 'HardBreak':
        el('br', parent)
        return
      case 'Escape':
        parent.appendChild(document.createTextNode(this.src.slice(n.from + 1, n.to)))
        return
      case 'Entity':
        parent.appendChild(document.createTextNode(decodeEntity(this.text(n))))
        return
      case 'Link':
        return this.link(n, parent)
      case 'Image':
        return this.image(n, parent)
      case 'Autolink': {
        const url = n.getChild('URL')
        if (url) this.anchor(parent, this.url(url)).textContent = this.url(url)
        return
      }
      case 'URL': // a bare address (GitHub extension)
        this.anchor(parent, this.text(n)).textContent = this.text(n)
        return
      case 'HTMLTag':
        if (/^<br\s*\/?>$/i.test(this.text(n))) el('br', parent)
        return
      default:
        // Unknown inline node: show its text rather than lose it.
        parent.appendChild(document.createTextNode(this.text(n)))
    }
  }

  private marks(n: SyntaxNode, name: string): SyntaxNode[] {
    const out: SyntaxNode[] = []
    for (let c = n.firstChild; c; c = c.nextSibling) if (c.name === name) out.push(c)
    return out
  }

  /** Where a Link or Image points: inline "(url)", or a reference like [text][label] or [text]. */
  private target(n: SyntaxNode, textFrom: number, textTo: number): string {
    const url = n.getChild('URL')
    if (url) return this.url(url)
    const label = n.getChild('LinkLabel')
    return this.defs.get(labelKey(label ? this.text(label) : this.src.slice(textFrom, textTo))) ?? ''
  }

  private link(n: SyntaxNode, parent: HTMLElement) {
    const marks = this.marks(n, 'LinkMark')
    const from = marks[0] ? marks[0].to : n.from
    const to = marks[1] ? marks[1].from : n.to
    const a = this.anchor(parent, this.target(n, from, to))
    this.inline(n, a, from, to)
  }

  private image(n: SyntaxNode, parent: HTMLElement) {
    const marks = this.marks(n, 'LinkMark')
    const from = marks[0] ? marks[0].to : n.from
    const to = marks[1] ? marks[1].from : n.to
    const span = el('span', parent)
    span.className = 'md-image'
    const alt = el('span')
    this.inline(n, alt, from, to)
    span.textContent = `[${alt.textContent || 'image'}]`
    span.title = this.target(n, from, to)
  }

  /** A link. It has no href: the preview decides what a click does (see MarkdownPreview). */
  private anchor(parent: HTMLElement, url: string): HTMLAnchorElement {
    const a = el('a', parent)
    a.dataset.href = url
    a.tabIndex = 0
    a.setAttribute('role', 'link')
    a.title = url
    return a
  }
}

/** Build the preview of a Markdown file. */
export function renderMarkdown(src: string): HTMLElement {
  const text = src.replace(/\r\n?/g, '\n')
  return new Renderer(text, parser.parse(text).topNode).render()
}

/**
 * What a link in a preview means, given the file it is in.
 *   external: open in the system browser
 *   anchor:   scroll to a heading in this file
 *   file:     open another file of the workspace (path relative to the root)
 *   null:     do nothing (empty, a scheme we don't follow, or outside the folder)
 */
export type LinkTarget = { kind: 'external'; url: string } | { kind: 'anchor'; id: string } | { kind: 'file'; path: string; id?: string } | null

export function resolveLink(href: string, filePath: string): LinkTarget {
  const url = href.trim()
  if (!url) return null
  if (/^(https?:|mailto:)/i.test(url)) return { kind: 'external', url }
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')) return null // javascript:, data:, file:, ...
  if (url.startsWith('#')) return { kind: 'anchor', id: decodeSafe(url.slice(1)) }
  const [pathPart, id] = splitOnce(url.replace(/\?[^#]*/, ''), '#')
  const base = pathPart.startsWith('/') ? [] : filePath.split('/').slice(0, -1)
  const parts = [...base]
  for (const seg of decodeSafe(pathPart).split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (!parts.length) return null // would leave the folder
      parts.pop()
    } else parts.push(seg)
  }
  if (!parts.length) return null
  return { kind: 'file', path: parts.join('/'), id: id ? decodeSafe(id) : undefined }
}

function splitOnce(s: string, sep: string): [string, string] {
  const i = s.indexOf(sep)
  return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]
}

function decodeSafe(s: string) {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
