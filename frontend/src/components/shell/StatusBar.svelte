<!-- Status bar: branch of the active file's repo, its location, cursor, line endings and language. -->
<script lang="ts">
  import Icon from '../Icon.svelte'
  import { editor } from '../../stores/editor.svelte'
  import { git } from '../../stores/git.svelte'
  import { workspace } from '../../stores/workspace.svelte'
  import { layout } from '../../stores/layout.svelte'
  import { symbols } from '../../stores/symbols.svelte'
  import { nav } from '../../stores/nav.svelte'
  import { theme } from '../../stores/theme.svelte'
  import { update } from '../../stores/update.svelte'
  import { terminals } from '../../stores/terminals.svelte'
  import { Clipboard } from '@wailsio/runtime'

  const active = $derived(editor.active)
  const root = $derived(active?.kind === 'file' ? workspace.rootsById.get(active.rootId) : undefined)
  const repoId = $derived(active?.kind === 'diff' ? active.repoId : root?.repoId)
  const repo = $derived(repoId ? git.repoById(repoId) : git.repos.length === 1 ? git.repos[0] : undefined)

  // The path shown at the bottom, plus its full path on disk.
  const file = $derived.by(() => {
    if (active?.kind === 'file') {
      const multi = (workspace.current?.roots?.length ?? 0) > 1
      return { shown: (multi ? `${root?.label}/` : '') + active.path, relative: active.path, full: `${root?.path}/${active.path}` }
    }
    if (active?.kind === 'diff') {
      const top = git.repoById(active.repoId)?.top
      return { shown: active.change.path, relative: active.change.path, full: `${top}/${active.change.path}` }
    }
  })

  async function copyPath(e: MouseEvent) {
    if (!file) return
    const text = e.altKey ? file.relative : file.full
    try {
      await Clipboard.SetText(text)
      nav.say(e.altKey ? 'Copied relative path' : 'Copied full path')
    } catch {
      nav.say('Could not copy the path')
    }
  }
</script>

<footer class="status">
  {#if repo}
    <button class="item" title="Show changes in {repo.name}" onclick={() => layout.showTab('changes')}>
      <Icon name="git" size={13} />
      {repo.branch || '—'}{#if repo.ahead} ↑{repo.ahead}{/if}{#if repo.behind} ↓{repo.behind}{/if}
    </button>
  {/if}
  {#if file}
    <button class="item path ellipsis" title="Click to copy the full path (⌥-click for the relative path)" onclick={copyPath}>{file.shown}</button>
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
  <button class="item" title="Choose a colour theme" onclick={() => (layout.themePicker = true)}>{theme.name}</button>
  {#if terminals.available}
    <button class="item" title="Show or hide the terminal (⌃`)" onclick={() => (terminals.visible ? terminals.hide() : terminals.toggle(false))}>
      <Icon name="terminal" size={13} />{terminals.list.length ? `Terminal ${terminals.list.length}` : 'Terminal'}
    </button>
  {/if}
  <span class="item faint" title="Files open in the viewer can't be edited">Read Only</span>
  {#if update.available}
    <button class="item new" title="A new version of Diffscope is ready" onclick={() => (layout.updateDialog = true)}>Update to {update.available}</button>
  {:else if update.current}
    <button class="item faint" title="Version and updates" onclick={() => (layout.updateDialog = true)}>v{update.current}</button>
  {/if}
</footer>

<style>
  .status {
    display: flex; align-items: center; height: 26px; padding: 0 10px; gap: 2px; flex-shrink: 0;
    background: var(--bg-chrome); box-shadow: inset 0 0.5px 0 var(--border-strong);
    font-size: 11px; color: var(--text-muted);
  }
  .item { display: inline-flex; align-items: center; gap: 4px; padding: 0 6px; height: 18px; border-radius: 4px; white-space: nowrap; }
  button.item:hover { background: var(--bg-hover); color: var(--text); }
  .path { max-width: 50vw; display: block; line-height: 18px; }
  .spacer { flex: 1; }
  button.item.new, button.item.new:hover { background: var(--accent); color: var(--on-accent); }
  .notice { color: var(--text); }
</style>
