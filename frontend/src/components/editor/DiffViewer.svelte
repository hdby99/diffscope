<!--
  DiffViewer: side-by-side diff of one changed file, using @codemirror/merge.

  The backend sends the two full versions of the file (before and after).
  MergeView computes the differences itself and draws them, with unchanged
  stretches folded away. Both sides are read-only.
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte'
  import { EditorView } from '@codemirror/view'
  import { MergeView, goToNextChunk, goToPreviousChunk } from '@codemirror/merge'
  import { viewerExtensions, loadLanguage } from '../../lib/codemirror'
  import { GitService, errorText, type DiffPair } from '../../lib/api'
  import { editor, type DiffTab } from '../../stores/editor.svelte'
  import Icon from '../Icon.svelte'

  let { tab }: { tab: DiffTab } = $props()

  let host: HTMLDivElement
  let merge: MergeView | undefined
  let pair = $state<DiffPair | null>(null)
  let error = $state('')
  let token = 0

  onDestroy(() => merge?.destroy())

  $effect(() => {
    const id = tab.id
    const version = editor.repoVersions[tab.repoId] ?? 0
    tab.change // also reload when the change object is replaced
    untrack(() => void load(id, version))
  })

  async function load(_id: string, _version: number) {
    const my = ++token
    error = ''
    try {
      const dp = await GitService.DiffPair(tab.repoId, tab.change, tab.mode)
      const lang = await loadLanguage(tab.change.path)
      if (my !== token || !dp) return
      pair = dp
      editor.language = lang.name
      editor.eol = ''
      const keepScroll = merge?.dom.scrollTop ?? 0
      merge?.destroy()
      merge = undefined
      if (dp.isBinary || dp.tooLarge) return
      const ext = [viewerExtensions(), lang.ext]
      merge = new MergeView({
        a: { doc: dp.original, extensions: ext },
        b: { doc: dp.modified, extensions: ext },
        parent: host,
        highlightChanges: true,
        gutter: true,
        collapseUnchanged: { margin: 3, minSize: 6 },
      })
      merge.dom.scrollTop = keepScroll
      // Start at the first change.
      if (keepScroll === 0) requestAnimationFrame(() => merge && goToNextChunk(merge.b))
    } catch (e) {
      if (my === token) error = errorText(e)
    }
  }

  const go = (dir: 1 | -1) => {
    if (!merge) return
    ;(dir === 1 ? goToNextChunk : goToPreviousChunk)(merge.b)
    merge.b.focus()
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      go(e.key === 'ArrowDown' ? 1 : -1)
    }
  }

  const label: Record<string, string> = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', U: 'Conflict', '?': 'Untracked' }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="diff" role="region" aria-label="Diff" {onkeydown}>
  <header>
    <span class="mode" class:staged={tab.mode === 'staged'}>{tab.mode === 'staged' ? 'Staged' : 'Unstaged'}</span>
    <span class="st-{tab.change.status} status">{label[tab.change.status] ?? tab.change.status}</span>
    <span class="path ellipsis mono">
      {#if tab.change.oldPath}<span class="faint">{tab.change.oldPath} → </span>{/if}{tab.change.path}
    </span>
    <span class="sides faint">{tab.mode === 'staged' ? 'last commit ↔ staged' : 'staged ↔ working copy'}</span>
    <button class="icon-btn" title="Previous change (⌥↑)" onclick={() => go(-1)}><Icon name="up" size={14} /></button>
    <button class="icon-btn" title="Next change (⌥↓)" onclick={() => go(1)}><Icon name="down" size={14} /></button>
    {#if tab.change.rootId && tab.change.status !== 'D'}
      <button class="btn small" onclick={() => editor.openFile(tab.change.rootId, tab.change.rootPath, { preview: false })}>Open File</button>
    {/if}
  </header>
  {#if error}
    <div class="banner error">{error}</div>
  {:else if pair?.isBinary}
    <div class="banner">Binary file changed.</div>
  {:else if pair?.tooLarge}
    <div class="banner">File is too large to diff (over 10 MB).</div>
  {:else if pair && pair.original === pair.modified}
    <div class="banner">{tab.change.oldPath ? 'Renamed only; the contents are unchanged.' : 'No differences (the change may have been committed or reverted).'}</div>
  {/if}
  <div class="host" bind:this={host}></div>
</div>

<style>
  .diff { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  header {
    display: flex; align-items: center; gap: 8px; height: 30px; flex-shrink: 0;
    padding: 0 8px 0 14px; background: var(--bg-chrome); box-shadow: inset 0 -0.5px 0 var(--border-strong);
  }
  .mode { font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 4px; background: rgba(255, 159, 10, 0.18); color: var(--sys-orange); }
  .mode.staged { background: rgba(48, 209, 88, 0.16); color: var(--sys-green); }
  .status { font-size: 11px; }
  .path { flex: 1; min-width: 0; font-size: 12px; }
  .sides { font-size: 11px; }
  .btn.small { padding: 1px 9px; font-size: 12px; }
  .host { flex: 1; min-height: 0; overflow: hidden; user-select: text; }
  .host :global(.cm-mergeView) { height: 100%; overflow: auto; }
  .host :global(.cm-mergeViewEditors) { min-height: 100%; }
  .host :global(.cm-editor) { height: auto; }
  .host :global(.cm-editor.cm-focused) { outline: none; }
  .host :global(.cm-merge-a) { border-right: 0.5px solid var(--border-strong); }
  .host :global(.cm-merge-a .cm-changedLine), .host :global(.cm-deletedChunk) { background-color: rgba(255, 69, 58, 0.11); }
  .host :global(.cm-merge-b .cm-changedLine) { background-color: rgba(48, 209, 88, 0.1); }
  .host :global(.cm-merge-a .cm-changedText) { background: rgba(255, 69, 58, 0.32); border-radius: 2px; }
  .host :global(.cm-merge-b .cm-changedText) { background: rgba(48, 209, 88, 0.3); border-radius: 2px; }
  .host :global(.cm-merge-a .cm-changedLineGutter) { background: var(--sys-red); }
  .host :global(.cm-merge-b .cm-changedLineGutter) { background: var(--sys-green); }
  .host :global(.cm-collapsedLines) { background: var(--bg-chrome); color: var(--text-muted); font-family: var(--font-ui); font-size: 11px; }
  .host :global(.cm-mergeSpacer) { background: repeating-linear-gradient(-45deg, transparent, transparent 4px, rgba(255,255,255,0.025) 4px, rgba(255,255,255,0.025) 8px); }
  .banner { padding: 6px 14px; background: var(--bg-chrome); color: var(--text-muted); font-size: 12px; }
  .banner.error { color: var(--deleted); }
</style>
