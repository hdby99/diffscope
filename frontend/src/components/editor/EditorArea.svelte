<!--
  EditorArea: the tab bar plus whichever viewer the active tab needs.
  Tabs: click to switch, double-click to keep a preview tab, middle-click or ×
  to close. Italic tabs are previews that the next single-click replaces.
-->
<script lang="ts">
  import CodeViewer from './CodeViewer.svelte'
  import DiffViewer from './DiffViewer.svelte'
  import Icon from '../Icon.svelte'
  import FileIcon from '../FileIcon.svelte'
  import { editor, type Tab } from '../../stores/editor.svelte'
  import { git } from '../../stores/git.svelte'
  import { workspace } from '../../stores/workspace.svelte'
  import { basename, dirname } from '../../lib/codemirror'
  import { fileKey } from '../../lib/api'
  import { key, isMac } from '../../lib/keys'
  import { shortRef } from '../../stores/compare.svelte'

  const pathOf = (t: Tab) => (t.kind === 'file' ? t.path : t.change.path)

  // When two tabs have the same file name, show a hint of where each lives.
  const hints = $derived.by(() => {
    const byName = new Map<string, Tab[]>()
    for (const t of editor.tabs) {
      const n = basename(pathOf(t))
      byName.set(n, [...(byName.get(n) ?? []), t])
    }
    const out = new Map<string, string>()
    for (const group of byName.values()) {
      if (group.length < 2) continue
      for (const t of group) {
        const root = t.kind === 'file' ? workspace.rootsById.get(t.rootId)?.label : git.repoById(t.repoId)?.name
        const dir = dirname(pathOf(t))
        out.set(t.id, [workspace.rootsById.size > 1 ? root : '', dir].filter(Boolean).join(' · '))
      }
    }
    return out
  })

  function status(t: Tab) {
    return t.kind === 'file' ? git.fileStatus.get(fileKey(t.rootId, t.path)) : t.change.status
  }

  let bar: HTMLDivElement | undefined = $state()
  $effect(() => {
    const id = editor.activeId
    if (!id || !bar) return
    bar.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
</script>

<div class="area">
  <!-- The tab bar sits in the title-bar row; its empty space drags the window. -->
  <div class="tabs" bind:this={bar} role="tablist" style="--wails-draggable: drag">
    <div class="nav" style="--wails-draggable: no-drag">
      <button class="icon-btn" title="Go Back ({key('[')})" aria-label="Go back" disabled={!editor.canGoBack} onclick={() => editor.back()}><Icon name="chevronLeft" size={15} /></button>
      <button class="icon-btn" title="Go Forward ({key(']')})" aria-label="Go forward" disabled={!editor.canGoForward} onclick={() => editor.forward()}><Icon name="chevronRight" size={15} /></button>
    </div>
    {#each editor.tabs as t (t.id)}
      {@const st = status(t)}
      <div
        class="tab"
        class:active={t.id === editor.activeId}
        class:preview={t.preview}
        data-id={t.id}
        role="tab"
        tabindex="0"
        style="--wails-draggable: no-drag"
        aria-selected={t.id === editor.activeId}
        title={t.kind === 'file' ? `${workspace.rootsById.get(t.rootId)?.path ?? ''}/${t.path}` : `${t.change.path} (${t.mode === 'compare' ? 'compared with ' + shortRef(t.base) : t.mode})`}
        onclick={() => (editor.activeId = t.id)}
        ondblclick={() => editor.pin(t.id)}
        onauxclick={(e) => e.button === 1 && editor.close(t.id)}
        onkeydown={(e) => e.key === 'Enter' && (editor.activeId = t.id)}
      >
        <FileIcon name={pathOf(t)} size={16} />
        <span class="name ellipsis {st ? 'st-' + st : ''}">{basename(pathOf(t))}</span>
        {#if t.kind === 'diff'}<span class="faint small">{t.mode === 'staged' ? 'Staged' : t.mode === 'compare' ? shortRef(t.base) : 'Changes'}</span>{/if}
        {#if hints.get(t.id)}<span class="faint small ellipsis">{hints.get(t.id)}</span>{/if}
        <button class="close" title="Close ({key('W')})" aria-label="Close tab" onclick={(e) => { e.stopPropagation(); editor.close(t.id) }}><Icon name="x" size={10} /></button>
      </div>
    {/each}
  </div>

  <div class="content">
    {#if editor.active?.kind === 'file'}
      <CodeViewer tab={editor.active} />
    {:else if editor.active?.kind === 'diff'}
      <DiffViewer tab={editor.active} />
    {:else}
      <div class="placeholder">
        <div class="logo">Diffscope</div>
        <dl class="keys">
          <dt>Go to File</dt><dd><kbd>{key('P')}</kbd></dd>
          <dt>Search Workspace</dt><dd><kbd>{key('⇧F')}</kbd></dd>
          <dt>Show Changes</dt><dd><kbd>{key('⇧G')}</kbd></dd>
          <dt>Switch Workspace</dt><dd><kbd>{isMac ? '⌃R' : 'Ctrl+R'}</kbd></dd>
          <dt>Find in File</dt><dd><kbd>{key('F')}</kbd></dd>
        </dl>
      </div>
    {/if}
  </div>
</div>

<style>
  .area { display: flex; flex-direction: column; flex: 1; min-height: 0; min-width: 0; background: var(--bg); }
  /* Tabs sit on the bar's bottom edge, and the active one joins the editor. */
  .tabs {
    display: flex; align-items: flex-end; gap: 2px; height: var(--titlebar-h); flex-shrink: 0;
    padding: 0 8px; overflow-x: auto; overflow-y: hidden;
    background: var(--bg-chrome); box-shadow: inset 0 -1px 0 var(--border);
  }
  .tabs::-webkit-scrollbar { display: none; }
  /* Back / forward: pinned at the start of the tab bar while tabs scroll. */
  .nav {
    position: sticky; left: -8px; z-index: 1; display: flex; gap: 2px; flex-shrink: 0; align-self: stretch; align-items: center;
    margin: 0 6px 0 -8px; padding: 0 8px; background: var(--bg-chrome); box-shadow: inset -1px 0 0 var(--border), inset 0 -1px 0 var(--border);
  }
  .nav .icon-btn:disabled { opacity: 0.3; background: none; }
  .tab {
    display: flex; align-items: center; gap: 7px; height: 32px; padding: 0 6px 0 12px;
    min-width: 0; max-width: 260px; flex-shrink: 0; border-radius: 8px 8px 0 0; color: var(--text-muted);
  }
  .tab:hover { background: var(--bg-hover); color: var(--text); }
  .tab.active {
    background: var(--bg); color: var(--text);
    box-shadow: inset 0 2px 0 var(--accent), inset 1px 0 0 var(--border), inset -1px 0 0 var(--border);
  }
  .tab.preview .name { font-style: italic; }
  .name { flex-shrink: 0; max-width: 170px; }  /* the file name wins; hints shrink first */
  .kind { display: inline-flex; color: var(--text-muted); }
  .small { font-size: 11px; max-width: 140px; min-width: 0; flex-shrink: 1; }
  .close {
    width: 18px; height: 18px; border-radius: 5px; flex-shrink: 0;
    display: inline-flex; align-items: center; justify-content: center; visibility: hidden; color: var(--text-muted);
  }
  .tab:hover .close, .tab.active .close { visibility: visible; }
  .close:hover { background: rgba(255, 255, 255, 0.14); color: var(--text); }
  .content { flex: 1; min-height: 0; }
  .placeholder { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 22px; }
  .logo { font-size: 26px; font-weight: 600; color: var(--text-faint); }
  .keys { display: grid; grid-template-columns: auto auto; gap: 8px 28px; margin: 0; color: var(--text-muted); }
  .keys dd { margin: 0; text-align: right; }
  kbd { font-family: var(--font-ui); color: var(--text-muted); font-size: 12px; letter-spacing: 0.04em; }
</style>
