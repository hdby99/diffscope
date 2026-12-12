// Shared CodeMirror 6 setup for the code viewer and the diff viewer.
//
// CodeMirror is built from small "extensions" you combine. This file picks
// the ones a read-only viewer needs: line numbers, folding, bracket matching,
// find-in-file (Cmd/Ctrl+F), go-to-line (Cmd/Ctrl+G), syntax highlighting and
// the Xcode-style dark theme. EditorState.readOnly blocks typing but still lets you place
// the cursor, select and copy text.
import { EditorState, Prec, RangeSetBuilder, type Extension } from '@codemirror/state'
import {
  EditorView,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  drawSelection,
  rectangularSelection,
  crosshairCursor,
  keymap,
  Decoration,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'
import { getChunks } from '@codemirror/merge'
import { foldGutter, foldKeymap, bracketMatching, LanguageDescription, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { search, searchKeymap, highlightSelectionMatches, gotoLine } from '@codemirror/search'
import { defaultKeymap } from '@codemirror/commands'
import { tags as t } from '@lezer/highlight'

/**
 * Syntax colours, in the spirit of Xcode's default dark theme: pink keywords,
 * coral strings, gold numbers, cyan type declarations, violet calls.
 *
 * CodeMirror's parsers label every piece of code with a "tag" (keyword,
 * string, comment, ...). A HighlightStyle maps tags to styles.
 */
const syntax = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.definitionKeyword, t.operatorKeyword, t.modifier, t.self, t.bool, t.null, t.atom], color: '#fc5fa3', fontWeight: '600' },
  { tag: [t.string, t.special(t.string), t.docString], color: '#fc6a5d' },
  { tag: [t.regexp, t.escape], color: '#fd8f3f' },
  { tag: [t.number, t.integer, t.float, t.character], color: '#d0bf69' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: '#7f8c98' },
  { tag: [t.definition(t.typeName), t.definition(t.className)], color: '#5dd8ff' },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], color: '#d0a8ff' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.standard(t.variableName)], color: '#a167e6' },
  { tag: [t.definition(t.variableName), t.definition(t.function(t.variableName)), t.definition(t.propertyName)], color: '#41a1c0' },
  { tag: [t.propertyName], color: '#67b7a4' },
  { tag: [t.constant(t.variableName), t.labelName], color: '#d0a8ff' },
  { tag: [t.meta, t.annotation, t.attributeName, t.processingInstruction], color: '#fd8f3f' },
  { tag: [t.tagName], color: '#fc5fa3' },
  { tag: [t.url, t.link], color: '#5482ff', textDecoration: 'underline' },
  { tag: t.heading, color: '#ffffff', fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.invalid, color: '#ff453a' },
  { tag: [t.inserted], color: '#30d158' },
  { tag: [t.deleted], color: '#ff453a' },
  { tag: [t.changed], color: '#ff9f0a' },
])

/** Editor chrome: background, gutter, selection, cursor. Uses the app's CSS variables. */
const appTheme = EditorView.theme(
  {
    '&': { height: '100%', backgroundColor: 'var(--bg)', color: 'rgba(255,255,255,0.86)', fontSize: '12.5px' },
    '.cm-scroller': { fontFamily: 'var(--font-mono)' },
    '.cm-content': { caretColor: '#ffffff', padding: '6px 0' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#ffffff', borderLeftWidth: '1.5px' },
    '.cm-gutters': { backgroundColor: 'var(--bg)', border: 'none', color: 'rgba(255,255,255,0.25)', paddingLeft: '6px' },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 10px 0 6px', minWidth: '34px' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'rgba(255,255,255,0.75)' },
    '.cm-activeLine': { backgroundColor: 'rgba(255,255,255,0.035)' },
    '.cm-foldGutter .cm-gutterElement': { color: 'rgba(255,255,255,0.3)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: '#3f638b !important' },
    '.cm-selectionMatch': { backgroundColor: 'rgba(255,255,255,0.1)' },
    '&.cm-focused .cm-matchingBracket': { backgroundColor: 'rgba(255,255,255,0.14)', outline: 'none' },
    '.cm-panels': { backgroundColor: 'var(--bg-chrome)', color: 'var(--text)' },
    '.cm-searchMatch': { backgroundColor: 'var(--match-bg)', outline: 'none', borderRadius: '2px' },
    '.cm-searchMatch-selected': { backgroundColor: 'rgba(255,214,10,0.75)', color: '#000' },
    '.cm-foldPlaceholder': { backgroundColor: 'rgba(255,255,255,0.1)', border: 'none', color: 'var(--text-muted)', borderRadius: '4px', padding: '0 5px' },
    '.cm-tooltip': { backgroundColor: 'var(--bg-elevated)', border: '0.5px solid var(--border)', borderRadius: '6px' },
    '.cm-specialChar': { color: '#ff453a' },
  },
  { dark: true },
)

/**
 * Roomier line spacing for the single-file code viewer.
 *
 * Not used in the side-by-side diff: @codemirror/merge aligns the two sides
 * with spacer blocks sized from each editor's *estimated* line heights, and
 * with a taller-than-default line height those estimates drift, so the
 * content height kept changing while scrolling and the view jumped up and
 * down. With the default line height the diff scrolls smoothly.
 */
const roomyLines = EditorView.theme({ '.cm-scroller': { lineHeight: '1.6' } })

/** Extensions every read-only editor gets. Pass { roomy: true } for the code viewer. */
export function viewerExtensions(opts: { roomy?: boolean } = {}): Extension[] {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    foldGutter(),
    drawSelection(),
    rectangularSelection(),
    crosshairCursor(),
    bracketMatching(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    EditorState.readOnly.of(true),
    // Mod-[ / Mod-] are the app's back/forward; in CodeMirror they would indent,
    // which a read-only viewer doesn't need.
    keymap.of([...searchKeymap, ...foldKeymap, ...defaultKeymap.filter((b) => b.key !== 'Mod-[' && b.key !== 'Mod-]'), { key: 'Mod-g', run: gotoLine }]),
    syntaxHighlighting(syntax),
    Prec.highest(appTheme),
    opts.roomy ? Prec.highest(roomyLines) : [],
  ]
}

/** Finds the language for a file name, e.g. "main.go" -> Go. */
export function describeLanguage(filename: string): LanguageDescription | null {
  const found = LanguageDescription.matchFilename(languages, filename)
  if (found) return found
  // No grammar ships for these component formats; they are HTML with
  // embedded <script> and <style>, so the HTML grammar colours them well.
  if (/\.(svelte|vue|astro)$/i.test(filename)) return LanguageDescription.matchFilename(languages, 'x.html')
  return null
}

/**
 * Loads syntax highlighting for a file. Each language's grammar is a separate
 * download that is only fetched the first time a file of that type is opened.
 */
export async function loadLanguage(filename: string): Promise<{ name: string; ext: Extension }> {
  const desc = describeLanguage(filename)
  if (!desc) return { name: 'Plain Text', ext: [] }
  try {
    return { name: desc.name, ext: await desc.load() }
  } catch {
    return { name: desc.name, ext: [] }
  }
}

export const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1)
export const dirname = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

/**
 * Marks diff lines that are entirely new (or entirely removed) with the class
 * "cm-fullyChanged", so the diff view can show them with just a soft line
 * tint instead of a highlight behind every piece of text. Lines that were
 * only partly edited keep the word-level highlight, which is what shows
 * exactly what changed.
 *
 * @codemirror/merge reports, per chunk, the changed ranges on each side. A
 * line counts as fully changed when every non-whitespace character in it lies
 * inside one of those ranges.
 */
const fullyChangedLine = Decoration.line({ class: 'cm-fullyChanged' })

function buildFullyChanged(view: EditorView): DecorationSet {
  const info = getChunks(view.state)
  const builder = new RangeSetBuilder<Decoration>()
  if (!info) return builder.finish()
  const onB = info.side === 'b'
  const doc = view.state.doc
  for (const chunk of info.chunks) {
    const base = onB ? chunk.fromB : chunk.fromA
    const end = Math.min(onB ? chunk.toB : chunk.toA, doc.length)
    const ranges = chunk.changes.map((c) => (onB ? [base + c.fromB, base + c.toB] : [base + c.fromA, base + c.toA]))
    if (end <= base) continue
    for (let pos = base; pos <= end; ) {
      const line = doc.lineAt(pos)
      const text = line.text
      const start = line.from + (text.length - text.trimStart().length)
      const stop = line.from + text.trimEnd().length
      // Blank lines are left alone; everything else must be fully covered.
      if (stop > start) {
        let covered = start
        for (const [from, to] of ranges) if (from <= covered && to > covered) covered = Math.max(covered, to)
        if (covered >= stop) builder.add(line.from, line.from, fullyChangedLine)
      }
      if (line.to + 1 > end || line.number === doc.lines) break
      pos = line.to + 1
    }
  }
  return builder.finish()
}

/** Add to both editors of a MergeView (see DiffViewer). */
export const markFullyChangedLines = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = buildFullyChanged(view)
    }
    update(u: ViewUpdate) {
      // Chunks are computed by the merge view and may arrive after creation.
      if (u.docChanged || getChunks(u.startState)?.chunks !== getChunks(u.state)?.chunks) {
        this.decorations = buildFullyChanged(u.view)
      }
    }
  },
  { decorations: (v) => v.decorations },
)
