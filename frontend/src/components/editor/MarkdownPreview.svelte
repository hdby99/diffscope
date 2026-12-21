<!--
  MarkdownPreview: a rendered view of a Markdown file (see lib/markdown.ts).

  Links have no href. A click is routed here: web addresses open in the system
  browser, "#heading" scrolls within the preview, and relative paths open the
  file in a tab.
-->
<script lang="ts">
  import { renderMarkdown, resolveLink } from '../../lib/markdown'
  import { openExternal } from '../../lib/api'
  import { editor, type FileTab } from '../../stores/editor.svelte'

  let { tab, text }: { tab: FileTab; text: string } = $props()

  let box: HTMLDivElement
  let content: HTMLElement | undefined

  // Render again whenever the text changes (the file was edited on disk).
  $effect(() => {
    const el = renderMarkdown(text)
    const keep = box.scrollTop
    content?.remove()
    content = el
    box.appendChild(el)
    box.scrollTop = keep
  })

  function scrollTo(id: string) {
    const target = id ? content?.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`) : null
    target?.scrollIntoView({ block: 'start' })
  }

  function follow(a: HTMLElement) {
    const t = resolveLink(a.dataset.href ?? '', tab.path)
    if (!t) return
    if (t.kind === 'external') openExternal(t.url)
    else if (t.kind === 'anchor') scrollTo(t.id)
    else editor.openFile(tab.rootId, t.path)
  }

  function onclick(e: MouseEvent) {
    const a = (e.target as HTMLElement).closest<HTMLElement>('a[data-href]')
    if (!a) return
    e.preventDefault()
    follow(a)
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'Enter') return
    const a = (e.target as HTMLElement).closest<HTMLElement>('a[data-href]')
    if (a) follow(a)
  }
</script>

<!-- Clicks are delegated: the links inside carry no href of their own. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="md" bind:this={box} {onclick} {onkeydown} role="document"></div>

<style>
  .md { flex: 1; min-height: 0; overflow: auto; padding: 22px 32px 60px; user-select: text; font-family: var(--font-ui); font-size: 14px; line-height: 1.6; color: var(--text); }
  .md > :global(div) { max-width: 860px; margin: 0 auto; }
  .md :global(h1), .md :global(h2), .md :global(h3), .md :global(h4), .md :global(h5), .md :global(h6) { color: var(--syn-heading); font-weight: 650; line-height: 1.25; margin: 1.5em 0 0.6em; }
  .md > :global(div > :first-child) { margin-top: 0; }
  .md :global(h1) { font-size: 1.9em; padding-bottom: 0.3em; border-bottom: 1px solid var(--border); }
  .md :global(h2) { font-size: 1.45em; padding-bottom: 0.25em; border-bottom: 1px solid var(--border); }
  .md :global(h3) { font-size: 1.2em; }
  .md :global(h4), .md :global(h5), .md :global(h6) { font-size: 1em; }
  .md :global(h6) { color: var(--text-muted); }
  .md :global(p), .md :global(ul), .md :global(ol), .md :global(blockquote), .md :global(pre), .md :global(table) { margin: 0 0 1em; }
  .md :global(ul), .md :global(ol) { padding-left: 1.6em; }
  .md :global(li > p) { margin: 0; }
  .md :global(li > ul), .md :global(li > ol) { margin: 0.2em 0 0; }
  .md :global(li + li) { margin-top: 0.25em; }
  .md :global(li > p > input[type='checkbox']) { margin: 0 0.5em 0 -1.3em; vertical-align: middle; }
  .md :global(a) { color: var(--syn-link); cursor: pointer; text-decoration: none; }
  .md :global(a:hover) { text-decoration: underline; }
  .md :global(a:focus-visible) { outline: none; box-shadow: var(--focus-ring); border-radius: 3px; }
  .md :global(code) { font-family: var(--font-mono); font-size: 0.9em; padding: 0.15em 0.4em; background: var(--bg-input); border-radius: 5px; }
  .md :global(pre) { padding: 12px 14px; background: var(--bg-chrome); border: 1px solid var(--border); border-radius: 8px; overflow-x: auto; line-height: 1.45; }
  .md :global(pre code) { padding: 0; background: none; font-size: 12.5px; }
  .md :global(blockquote) { padding: 0 1em; color: var(--text-muted); border-left: 3px solid var(--border); }
  .md :global(blockquote > :last-child) { margin-bottom: 0; }
  .md :global(hr) { border: none; border-top: 1px solid var(--border); margin: 1.6em 0; }
  .md :global(table) { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; }
  .md :global(th), .md :global(td) { padding: 6px 13px; border: 1px solid var(--border); }
  .md :global(th) { font-weight: 600; background: var(--bg-chrome); }
  .md :global(tbody tr:nth-child(even)) { background: var(--bg-hover); }
  .md :global(del) { color: var(--text-muted); }
  .md :global(.md-image) { color: var(--text-muted); font-style: italic; }
</style>
