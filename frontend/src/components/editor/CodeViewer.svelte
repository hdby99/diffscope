<!--
  CodeViewer: shows one file, read-only, with syntax highlighting.

  One CodeMirror EditorView is created when this component mounts and reused
  for every file: switching tabs swaps in a new document ("state") instead of
  rebuilding the editor. CodeMirror only renders the lines on screen, so very
  long files scroll smoothly.
-->
<script lang="ts">
  import { onMount, onDestroy, untrack, tick } from 'svelte'
  import { EditorState, EditorSelection, Compartment } from '@codemirror/state'
  import { EditorView } from '@codemirror/view'
  import { viewerExtensions, loadLanguage } from '../../lib/codemirror'
  import { definitionNavigation } from '../../lib/definitions'
  import { FileService, errorText, fileKey, type FileContent } from '../../lib/api'
  import { editor, type FileTab } from '../../stores/editor.svelte'
  import MarkdownPreview from './MarkdownPreview.svelte'

  let { tab }: { tab: FileTab } = $props()

  let host: HTMLDivElement
  let view: EditorView | undefined
  const language = new Compartment()

  let file = $state<FileContent | null>(null)
  let error = $state('')
  let loadedKey = ''
  let token = 0

  // Markdown files can be shown rendered. The source view stays mounted underneath.
  const isMarkdown = $derived(/\.(md|markdown)$/i.test(tab.path))
  const MAX_PREVIEW = 1_000_000 // characters; rendering is not incremental
  const canRender = $derived(isMarkdown && !!file && !file.isBinary && !error && file.content.length <= MAX_PREVIEW)
  const rendering = $derived(canRender && !!editor.rendered[tab.id])
  const setRendered = (on: boolean) => (editor.rendered[tab.id] = on)

  onMount(() => {
    view = new EditorView({ parent: host, state: EditorState.create({ doc: '' }) })
    view.scrollDOM.addEventListener('scroll', () => {
      if (view && loadedKey === tab.id) editor.setScroll(tab.id, view.scrollDOM.scrollTop)
    })
  })
  onDestroy(() => view?.destroy())

  // Reload when the tab changes, or when the file changes on disk.
  $effect(() => {
    const id = tab.id
    const version = editor.versions[fileKey(tab.rootId, tab.path)] ?? 0
    untrack(() => void load(id, version)) // untrack: only id and version should trigger a reload
  })

  async function load(id: string, _version: number) {
    const my = ++token
    const sameFile = loadedKey === id
    const keepScroll = sameFile && view ? view.scrollDOM.scrollTop : tab.scrollTop
    error = ''
    try {
      const fc = await FileService.ReadFile(tab.rootId, tab.path)
      if (my !== token || !view || !fc) return
      file = fc
      const lang = await loadLanguage(tab.path)
      if (my !== token || !view) return
      editor.language = lang.name
      editor.eol = fc.eol
      view.setState(
        EditorState.create({
          doc: fc.isBinary ? '' : fc.content,
          extensions: [
            viewerExtensions({ roomy: true }),
            language.of(lang.ext),
            definitionNavigation(() => ({ rootId: tab.rootId, path: tab.path })),
            EditorView.updateListener.of((u) => {
              if (u.selectionSet) {
                const head = u.state.selection.main.head
                const line = u.state.doc.lineAt(head)
                editor.cursor = { line: line.number, col: head - line.from + 1 }
              }
            }),
          ],
        }),
      )
      loadedKey = id
      editor.cursor = { line: 1, col: 1 }
      // Wait one frame so CodeMirror has measured the document, then scroll.
      requestAnimationFrame(() => {
        if (my !== token || !view) return
        view.scrollDOM.scrollTop = keepScroll
        if (tab.reveal && !sameFile) showSource().then(revealNow)
        else if (tab.cursorAt && !sameFile) placeCursor()
      })
    } catch (e) {
      if (my !== token) return
      file = null
      error = errorText(e)
      loadedKey = ''
      view?.setState(EditorState.create({ doc: '' }))
    }
  }

  // Jump to a line when a search result asks for it.
  // Compared by identity: each request is a new object, while its counter restarts per tab.
  let lastReveal: unknown = undefined
  $effect(() => {
    const r = tab.reveal
    if (r && r !== lastReveal && loadedKey === tab.id) void showSource().then(revealNow)
  })

  /** Search results and go-to-definition point at a line, which only the source view can show. */
  async function showSource() {
    if (!editor.rendered[tab.id]) return
    editor.rendered[tab.id] = false
    await tick()
  }

  // Back/forward: put the cursor where it was, keeping the restored scroll.
  function placeCursor() {
    const c = tab.cursorAt
    if (!view || !c) return
    const doc = view.state.doc
    const line = doc.line(Math.min(Math.max(1, c.line), doc.lines))
    const pos = Math.min(line.from + Math.max(0, c.col - 1), line.to)
    view.dispatch({ selection: EditorSelection.cursor(pos) })
    tab.cursorAt = undefined // once: later visits keep wherever you moved since
  }

  function revealNow() {
    const r = tab.reveal
    if (!view || !r) return
    lastReveal = r
    const doc = view.state.doc
    const line = doc.line(Math.min(Math.max(1, r.line), doc.lines))
    const from = Math.min(line.from + r.col, line.to)
    const to = Math.min(from + r.len, line.to)
    view.dispatch({
      selection: EditorSelection.single(from, to),
      effects: EditorView.scrollIntoView(from, { y: 'center' }),
    })
    view.focus()
  }

  const kb = (n: number) => (n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)
</script>

<div class="viewer">
  {#if canRender}
    <div class="mdbar" role="group" aria-label="Markdown view">
      <button class:on={!rendering} onclick={() => setRendered(false)}>Source</button>
      <button class:on={rendering} onclick={() => setRendered(true)}>Preview</button>
    </div>
  {/if}
  {#if error}
    <div class="banner error">{error.includes('no such file') ? 'This file no longer exists.' : error}</div>
  {:else if file?.isBinary}
    <div class="banner">Binary file ({kb(file.size)}), not shown.</div>
  {:else if file?.truncated}
    <div class="banner">Large file ({kb(file.size)}): showing the first 10 MB.</div>
  {:else if file?.notUtf8}
    <div class="banner">This file isn't valid UTF-8; shown as Latin-1.</div>
  {/if}
  <div class="cm-host" class:hidden={!!error || file?.isBinary || rendering} bind:this={host}></div>
  {#if rendering && file}<MarkdownPreview {tab} text={file.content} />{/if}
</div>

<style>
  .viewer { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  .cm-host { flex: 1; min-height: 0; overflow: hidden; user-select: text; }
  .cm-host.hidden { display: none; }
  .cm-host :global(.cm-editor) { height: 100%; }
  .cm-host :global(.cm-editor.cm-focused) { outline: none; }
  .banner { padding: 6px 14px; background: var(--bg-chrome); box-shadow: inset 0 -0.5px 0 var(--border-strong); color: var(--text-muted); font-size: 12px; }
  .banner.error { color: var(--deleted); }
  .mdbar { display: flex; justify-content: flex-end; gap: 2px; padding: 5px 12px; background: var(--bg-chrome); box-shadow: inset 0 -0.5px 0 var(--border-strong); }
  .mdbar button { padding: 2px 11px; border-radius: 6px; color: var(--text-muted); font-size: 12px; }
  .mdbar button:hover { background: var(--bg-hover); color: var(--text); }
  .mdbar button.on { background: var(--bg-selected); color: var(--text); }
</style>
