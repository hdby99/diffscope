<!-- Status bar: branch of the active file's repo, its location, cursor, line endings and language. -->
<script lang="ts">
  import Icon from '../Icon.svelte'
  import { editor } from '../../stores/editor.svelte'
  import { git } from '../../stores/git.svelte'
  import { workspace } from '../../stores/workspace.svelte'
  import { tree } from '../../stores/tree.svelte'
  import { layout } from '../../stores/layout.svelte'
  import { symbols } from '../../stores/symbols.svelte'
  import { nav } from '../../stores/nav.svelte'

  const active = $derived(editor.active)
  const root = $derived(active?.kind === 'file' ? workspace.rootsById.get(active.rootId) : undefined)
  const repoId = $derived(active?.kind === 'diff' ? active.repoId : root?.repoId)
  const repo = $derived(repoId ? git.repoById(repoId) : git.repos.length === 1 ? git.repos[0] : undefined)
</script>

<footer class="status">
  {#if repo}
    <button class="item" title="Show changes in {repo.name}" onclick={() => layout.showTab('changes')}>
      <Icon name="git" size={13} />
      {repo.branch || '—'}{#if repo.ahead} ↑{repo.ahead}{/if}{#if repo.behind} ↓{repo.behind}{/if}
    </button>
  {/if}
  {#if active?.kind === 'file'}
    <button class="item path ellipsis" title="Reveal in Explorer" onclick={() => { layout.showTab('files'); void tree.reveal(active.rootId, active.path) }}>
      {#if (workspace.current?.roots?.length ?? 0) > 1}{root?.label}/{/if}{active.path}
    </button>
  {/if}
  <div class="spacer"></div>
  {#if nav.notice}<span class="item notice">{nav.notice}</span>{/if}
  {#if symbols.status === 'indexing'}
    <span class="item faint" title="Indexing definitions for go-to-definition">Indexing {symbols.done.toLocaleString()} / {symbols.total.toLocaleString()}</span>
  {:else if symbols.status === 'ready'}
    <span class="item faint" title="⌘-click or F12 on a name to go to its definition; ⌘[ to go back">{symbols.count.toLocaleString()} symbols</span>
  {/if}
  {#if active?.kind === 'file'}
    <span class="item">Ln {editor.cursor.line}, Col {editor.cursor.col}</span>
    {#if editor.eol}<span class="item">{editor.eol}</span>{/if}
  {/if}
  {#if active}<span class="item">{editor.language}</span>{/if}
  <span class="item faint">Read Only</span>
</footer>

<style>
  .status {
    display: flex; align-items: center; height: 22px; padding: 0 8px; gap: 2px; flex-shrink: 0;
    background: var(--bg-chrome); box-shadow: inset 0 0.5px 0 var(--border-strong);
    font-size: 11px; color: var(--text-muted);
  }
  .item { display: inline-flex; align-items: center; gap: 4px; padding: 0 6px; height: 18px; border-radius: 4px; white-space: nowrap; }
  button.item:hover { background: var(--bg-hover); color: var(--text); }
  .path { max-width: 50vw; display: block; line-height: 18px; }
  .spacer { flex: 1; }
  .notice { color: var(--text); }
</style>
