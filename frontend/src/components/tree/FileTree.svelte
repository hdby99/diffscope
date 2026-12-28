<!--
  File tree panel. Each root folder is a top-level row. Rows are drawn by
  VirtualList; the data comes from the tree store.
  Keyboard: ↑/↓ move, → expands, ← collapses or goes to the parent, Enter opens.
-->
<script lang="ts">
  import { untrack } from 'svelte'
  import VirtualList from '../VirtualList.svelte'
  import Icon from '../Icon.svelte'
  import FileIcon from '../FileIcon.svelte'
  import { tree, type TreeRow } from '../../stores/tree.svelte'
  import { editor } from '../../stores/editor.svelte'
  import { git } from '../../stores/git.svelte'
  import { workspace } from '../../stores/workspace.svelte'
  import { dirname } from '../../lib/codemirror'
  import { fileKey } from '../../lib/api'
  import { terminals } from '../../stores/terminals.svelte'

  let list: VirtualList<TreeRow> | undefined = $state()
  const ROW = 28

  // Scroll to a row when something asks the tree to reveal a file. Each request
  // scrolls once (otherwise expanding any folder later would jump back), and
  // only as far as needed, so clicking a visible file doesn't move the list.
  let scrolled: unknown
  $effect(() => {
    const r = tree.revealKey
    if (!r || r === scrolled) return
    const i = tree.rows.findIndex((row) => row.key === r.key)
    if (i < 0 || !list) return
    scrolled = r
    untrack(() => list?.scrollToIndex(i))
  })

  function activate(row: TreeRow, pin = false) {
    tree.selected = row.key
    if (row.kind === 'root') void tree.toggle(row.root.id, '')
    else if (row.kind === 'entry') {
      if (row.entry.isDir) void tree.toggle(row.rootId, row.entry.path)
      else editor.openFile(row.rootId, row.entry.path, { preview: !pin })
    }
  }

  function onkeydown(e: KeyboardEvent) {
    const rows = tree.rows
    let i = rows.findIndex((r) => r.key === tree.selected)
    const row = rows[i]
    const select = (j: number) => {
      j = Math.max(0, Math.min(rows.length - 1, j))
      tree.selected = rows[j]?.key ?? null
      list?.scrollToIndex(j)
    }
    switch (e.key) {
      case 'ArrowDown':
        select(i + 1)
        break
      case 'ArrowUp':
        select(i < 0 ? 0 : i - 1)
        break
      case 'ArrowRight':
        if (row?.kind === 'root' && !row.expanded) void tree.toggle(row.root.id, '', true)
        else if (row?.kind === 'entry' && row.entry.isDir && !row.expanded) void tree.toggle(row.rootId, row.entry.path, true)
        else select(i + 1)
        break
      case 'ArrowLeft':
        if (row?.kind === 'root' && row.expanded) void tree.toggle(row.root.id, '', false)
        else if (row?.kind === 'entry' && row.entry.isDir && row.expanded) void tree.toggle(row.rootId, row.entry.path, false)
        else if (row?.kind === 'entry') {
          const parent = dirname(row.entry.path)
          const key = parent ? fileKey(row.rootId, parent) : fileKey(row.rootId, '')
          select(rows.findIndex((r) => r.key === key))
        }
        break
      case 'Enter':
        if (row) activate(row, true)
        break
      default:
        return
    }
    e.preventDefault()
  }

  function openTerminal(e: MouseEvent, rootId: string, path: string) {
    e.stopPropagation()
    void terminals.open({ rootId, path })
  }

  const multiRoot = $derived(tree.roots.length > 1)
</script>

<div class="panel">
  <header class="panel-head">
    <span class="section-title">{multiRoot ? 'Folders' : (tree.roots[0]?.label ?? 'Files')}</span>
    <div class="actions">
      {#if terminals.available && tree.roots.length === 1 && !tree.roots[0].missing}<button class="icon-btn" title="Open terminal in {tree.roots[0].label}" onclick={(e) => openTerminal(e, tree.roots[0].id, '')}><Icon name="terminal" size={15} /></button>{/if}
      <button class="icon-btn" class:on={tree.showIgnored} title="Show ignored files" onclick={() => tree.setShowIgnored(!tree.showIgnored)}><Icon name="eye" size={15} /></button>
      <button class="icon-btn" title="Collapse all" onclick={() => tree.collapseAll()}><Icon name="collapse" size={15} /></button>
      <button class="icon-btn" title="Add folder to workspace" onclick={() => workspace.addFolder()}><Icon name="plus" size={15} /></button>
    </div>
  </header>

  {#if tree.roots.length === 0}
    <div class="empty-note">
      This workspace has no folders.
      <p><button class="btn primary" onclick={() => workspace.addFolder()}>Add Folder…</button></p>
    </div>
  {:else}
    <div class="body list-focus">
      <VirtualList bind:this={list} items={tree.rows} rowHeight={ROW} {onkeydown} label="Files">
        {#snippet row(r: TreeRow)}
          {#if r.kind === 'root'}
            <div
              class="row root"
              class:selected={tree.selected === r.key}
              class:missing={r.root.missing}
              title={r.root.path}
              onclick={() => !r.root.missing && activate(r)}
              role="treeitem"
              aria-selected={tree.selected === r.key}
              aria-expanded={r.expanded}
              tabindex="-1"
              onkeydown={() => {}}
            >
              <span class="chev"><Icon name={r.expanded ? 'chevronDown' : 'chevronRight'} size={12} /></span>
              <span class="name ellipsis">{r.root.label}</span>
              {#if r.root.missing}
                <span class="faint small">Not found</span>
                <button class="link" onclick={(e) => { e.stopPropagation(); workspace.removeFolder(r.root.id) }}>Remove</button>
              {:else}
                {#if terminals.available}<button class="icon-btn row-action" title="Open terminal in {r.root.label}" onclick={(e) => openTerminal(e, r.root.id, '')}><Icon name="terminal" size={13} /></button>{/if}
                {#if multiRoot}<button class="icon-btn row-action" title="Remove folder from workspace" onclick={(e) => { e.stopPropagation(); workspace.removeFolder(r.root.id) }}><Icon name="x" size={12} /></button>{/if}
              {/if}
            </div>
          {:else if r.kind === 'entry'}
            {@const status = r.entry.isDir ? undefined : git.fileStatus.get(r.key)}
            {@const dirty = r.entry.isDir && git.dirsWithChanges.has(r.key)}
            <div
              class="row"
              class:selected={tree.selected === r.key}
              class:ignored={r.entry.ignored}
              style="padding-left: {(multiRoot ? r.depth : r.depth - 1) * 14 + 4}px"
              title={r.entry.path}
              onclick={() => activate(r)}
              ondblclick={() => activate(r, true)}
              role="treeitem"
              aria-selected={tree.selected === r.key}
              tabindex="-1"
              onkeydown={() => {}}
            >
              <span class="chev">{#if r.entry.isDir}<Icon name={r.expanded ? 'chevronDown' : 'chevronRight'} size={12} />{/if}</span>
              {#if r.entry.isDir}<span class="kind folder"><Icon name="folderFill" size={15} /></span>{:else}<FileIcon name={r.entry.name} />{/if}
              <span class="name ellipsis {status ? 'st-' + status : ''}">{r.entry.name}</span>
              {#if status}<span class="badge st-{status}">{status === '?' ? 'U' : status}</span>{/if}
              {#if r.entry.isDir && terminals.available}<button class="icon-btn row-action" title="Open terminal in {r.entry.name}" onclick={(e) => openTerminal(e, r.rootId, r.entry.path)} ondblclick={(e) => e.stopPropagation()}><Icon name="terminal" size={13} /></button>{/if}
              {#if dirty}<span class="dot"></span>{/if}
            </div>
          {:else}
            <div class="row note" style="padding-left: {(multiRoot ? r.depth : r.depth - 1) * 14 + 40}px">{r.text}</div>
          {/if}
        {/snippet}
      </VirtualList>
    </div>
  {/if}
</div>

<style>
  .panel { display: flex; flex-direction: column; height: 100%; }
  .panel-head {
    display: flex; align-items: center; justify-content: space-between;
    padding: 0 10px 0 18px; height: 30px; flex-shrink: 0;
  }
  .actions { display: flex; gap: 0; }
  .body { flex: 1; min-height: 0; }
  .row.ignored .name { color: var(--text-faint); }
  .row.note { color: var(--text-faint); font-style: italic; }
  .row.note:hover { background: none; }
  .root .name { font-weight: 600; font-size: 12px; color: var(--text-muted); }
  .root.missing .name { color: var(--text-faint); text-decoration: line-through; }
  .chev { width: 12px; flex-shrink: 0; display: inline-flex; color: var(--text-faint); }
  .kind { display: inline-flex; flex-shrink: 0; color: var(--text-muted); }
  .kind.folder { color: var(--folder); }
  .name { flex: 1; min-width: 0; }
  .badge { font-size: 10px; font-weight: 700; width: 14px; text-align: center; }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--modified); margin-right: 3px; flex-shrink: 0; }
  .small { font-size: 11px; }
  .link { color: var(--accent); font-size: 11px; }
  .row-action { visibility: hidden; width: 18px; height: 18px; }
  .row:hover .row-action { visibility: visible; }
  :global(.list-focus:focus-within) .row.selected .kind,
  :global(.list-focus:focus-within) .row.selected .chev { color: var(--on-accent); }
</style>
