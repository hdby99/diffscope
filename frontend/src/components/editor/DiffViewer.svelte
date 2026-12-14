<!--
  DiffViewer: side-by-side diff of one changed file, using @codemirror/merge.

  The backend sends the two full versions of the file (before and after).
  MergeView computes the differences itself and draws them, with unchanged
  stretches folded away. Both sides are read-only.
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte'
  import { EditorView } from '@codemirror/view'
  import { EditorState } from '@codemirror/state'
  import { MergeView, goToNextChunk, goToPreviousChunk } from '@codemirror/merge'
  import { viewerExtensions, loadLanguage, markFullyChangedLines } from '../../lib/codemirror'
  import { GitService, errorText, type DiffPair } from '../../lib/api'
  import { editor, type DiffTab } from '../../stores/editor.svelte'
  import { shortRef } from '../../stores/compare.svelte'
  import Icon from '../Icon.svelte'

  let { tab }: { tab: DiffTab } = $props()

  let host: HTMLDivElement
  // Two-sided diffs use a MergeView. A file that was added or deleted has
  // nothing to compare against, so it gets a single plain editor instead:
  // painting every line green (or red) makes the code unreadable.
  let merge: MergeView | undefined
  let single: EditorView | undefined
  let kind = $state<'both' | 'added' | 'deleted'>('both')
  let pair = $state<DiffPair | null>(null)
  let error = $state('')
  let token = 0
  let shownFor = '' // tab id the current view belongs to

  const scroller = () => merge?.dom ?? single?.scrollDOM
  const teardown = () => {
    merge?.destroy()
    single?.destroy()
    merge = single = undefined
  }
  onDestroy(teardown)

  $effect(() => {
    const id = tab.id
    const version = editor.repoVersions[tab.repoId] ?? 0
    tab.change // also reload when the change object is replaced
    untrack(() => void load(id, version))
  })

  async function load(id: string, _version: number) {
    const my = ++token
    error = ''
    try {
      const dp =
        tab.mode === 'compare'
          ? await GitService.CompareDiffPair(tab.repoId, tab.base ?? '', tab.change, !!tab.uncommitted)
          : await GitService.DiffPair(tab.repoId, tab.change, tab.mode)
      const lang = await loadLanguage(tab.change.path)
      if (my !== token || !dp) return
      editor.language = lang.name
      editor.eol = ''

      // Git activity elsewhere (an IDE refreshing its status, a commit in
      // another repo) triggers reloads. If this file's two versions didn't
      // change, keep the current view untouched so scrolling isn't disturbed.
      const sameTab = shownFor === id
      if (sameTab && pair && (merge || single) && pair.original === dp.original && pair.modified === dp.modified) {
        pair = dp
        return
      }

      // Same diff reloading: keep the current position. Another diff: go back
      // to where it was last scrolled (tracked on the tab, used by back/forward).
      const keepScroll = sameTab ? (scroller()?.scrollTop ?? 0) : (tab.scrollTop ?? 0)
      pair = dp
      teardown()
      shownFor = id
      if (dp.isBinary || dp.tooLarge) return

      const ext = [viewerExtensions(), lang.ext]
      if (dp.original === '' && dp.modified !== '') kind = 'added'
      else if (dp.modified === '' && dp.original !== '') kind = 'deleted'
      else kind = 'both'

      if (kind === 'both') {
        merge = new MergeView({
          a: { doc: dp.original, extensions: [ext, markFullyChangedLines] },
          b: { doc: dp.modified, extensions: [ext, markFullyChangedLines] },
          parent: host,
          highlightChanges: true,
          gutter: true,
          collapseUnchanged: { margin: 3, minSize: 6 },
        })
      } else {
        single = new EditorView({
          parent: host,
          state: EditorState.create({ doc: kind === 'added' ? dp.modified : dp.original, extensions: ext }),
        })
      }

      // Restore the scroll position after a real reload (wait a frame so the
      // editor has measured itself); otherwise start at the first change.
      requestAnimationFrame(() => {
        if (my !== token) return
        const el = scroller()
        if (keepScroll && el) el.scrollTop = keepScroll
        else if (merge) goToNextChunk(merge.b)
        // Remember the scroll position on the tab, for back/forward.
        el?.addEventListener('scroll', () => {
          if (shownFor === id && scroller() === el) editor.setScroll(id, el.scrollTop)
        })
      })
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
  const lineCount = (text: string) => (text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0)
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="diff" role="region" aria-label="Diff" {onkeydown}>
  <header>
    <span class="mode" class:staged={tab.mode === 'staged'} class:branch={tab.mode === 'compare'}>{tab.mode === 'staged' ? 'Staged' : tab.mode === 'compare' ? 'Branch' : 'Unstaged'}</span>
    <span class="st-{tab.change.status} status">{label[tab.change.status] ?? tab.change.status}</span>
    <span class="path ellipsis mono">
      {#if tab.change.oldPath}<span class="faint">{tab.change.oldPath} → </span>{/if}{tab.change.path}
    </span>
    {#if tab.mode === 'compare'}
      <span class="sides faint" title="Left: the file where this branch split off from {shortRef(tab.base)}. Right: {tab.uncommitted ? 'the file on disk, including uncommitted edits' : 'the last commit'}.">{shortRef(tab.base)} (split point) ↔ {tab.uncommitted ? 'working copy' : 'last commit'}</span>
    {:else}
      <span class="sides faint">{tab.mode === 'staged' ? 'last commit ↔ staged' : 'staged ↔ working copy'}</span>
    {/if}
    {#if kind === 'both'}
      <button class="icon-btn" title="Previous change (⌥↑)" onclick={() => go(-1)}><Icon name="up" size={14} /></button>
      <button class="icon-btn" title="Next change (⌥↓)" onclick={() => go(1)}><Icon name="down" size={14} /></button>
    {/if}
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
  {:else if pair && kind === 'added'}
    <div class="banner added">New file · {lineCount(pair.modified).toLocaleString()} lines, all added</div>
  {:else if pair && kind === 'deleted'}
    <div class="banner deleted">Deleted file · {lineCount(pair.original).toLocaleString()} lines, all removed</div>
  {:else if pair && pair.original === pair.modified}
    <div class="banner">{tab.change.oldPath ? 'Renamed only; the contents are unchanged.' : tab.mode === 'compare' ? 'No differences from the split point.' : 'No differences (the change may have been committed or reverted).'}</div>
  {/if}
  <div class="host" class:added={kind === 'added'} class:deleted={kind === 'deleted'} bind:this={host}></div>
</div>

<style>
  .diff { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  header {
    display: flex; align-items: center; gap: 8px; height: 30px; flex-shrink: 0;
    padding: 0 8px 0 14px; background: var(--bg-chrome); box-shadow: inset 0 -0.5px 0 var(--border-strong);
  }
  .mode { font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 4px; background: color-mix(in srgb, var(--sys-orange) 18%, transparent); color: var(--sys-orange); }
  .mode.staged { background: color-mix(in srgb, var(--sys-green) 16%, transparent); color: var(--sys-green); }
  .mode.branch { background: color-mix(in srgb, var(--sys-purple) 18%, transparent); color: var(--sys-purple); }
  .status { font-size: 11px; }
  .path { flex: 1; min-width: 0; font-size: 12px; }
  .sides { font-size: 11px; }
  .btn.small { padding: 1px 9px; font-size: 12px; }
  .host { flex: 1; min-height: 0; overflow: hidden; user-select: text; }
  .host :global(.cm-mergeView) { height: 100%; overflow: auto; }
  .host :global(.cm-mergeViewEditors) { min-height: 100%; }
  .host :global(.cm-mergeView .cm-editor) { height: auto; }
  /* Added / deleted file: one plain editor with a coloured edge, code stays readable */
  .host.added, .host.deleted { display: flex; flex-direction: column; }
  .host.added :global(.cm-editor), .host.deleted :global(.cm-editor) { flex: 1; min-height: 0; }
  .host.added :global(.cm-gutters) { box-shadow: inset 3px 0 0 var(--sys-green); }
  .host.deleted :global(.cm-gutters) { box-shadow: inset 3px 0 0 var(--sys-red); }
  .host.deleted :global(.cm-content) { opacity: 0.75; }
  .host :global(.cm-editor.cm-focused) { outline: none; }
  .host :global(.cm-merge-a) { border-right: 0.5px solid var(--border-strong); }
  .host :global(.cm-merge-a .cm-changedLine), .host :global(.cm-deletedChunk) { background-color: color-mix(in srgb, var(--sys-red) 11%, transparent); }
  .host :global(.cm-merge-b .cm-changedLine) { background-color: color-mix(in srgb, var(--sys-green) 10%, transparent); }
  /* Word-level highlight: only useful on lines that were partly edited. */
  .host :global(.cm-merge-a .cm-changedText) { background: color-mix(in srgb, var(--sys-red) 30%, transparent); border-radius: 2px; }
  .host :global(.cm-merge-b .cm-changedText) { background: color-mix(in srgb, var(--sys-green) 28%, transparent); border-radius: 2px; }
  /* Lines that are entirely new or entirely removed (marked by
     markFullyChangedLines) get only the soft line tint, so their code keeps
     its normal syntax colours. */
  .host :global(.cm-fullyChanged .cm-changedText) { background: none; }
  .host :global(.cm-merge-a .cm-changedLineGutter) { background: var(--sys-red); }
  .host :global(.cm-merge-b .cm-changedLineGutter) { background: var(--sys-green); }
  .host :global(.cm-collapsedLines) { background: var(--bg-chrome); color: var(--text-muted); font-family: var(--font-ui); font-size: 11px; }
  .host :global(.cm-mergeSpacer) { background: repeating-linear-gradient(-45deg, transparent, transparent 4px, rgba(255,255,255,0.025) 4px, rgba(255,255,255,0.025) 8px); }
  .banner { padding: 6px 14px; background: var(--bg-chrome); color: var(--text-muted); font-size: 12px; }
  .banner.error { color: var(--deleted); }
  .banner.added { color: var(--sys-green); }
  .banner.deleted { color: var(--sys-red); }
</style>
