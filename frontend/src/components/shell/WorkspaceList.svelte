<!--
  WorkspaceList: the "Recent workspaces" list, used on the welcome screen and
  in the workspace switcher. Each row can be opened, renamed or deleted.
  Deleting only forgets the saved workspace; it never touches your folders.
-->
<script lang="ts">
  import Icon from '../Icon.svelte'
  import { workspace } from '../../stores/workspace.svelte'

  let { onopen }: { onopen?: () => void } = $props()

  let renaming = $state<string | null>(null)
  let renameValue = $state('')
  let confirmDelete = $state<string | null>(null)

  function ago(iso: string | Date) {
    const t = new Date(iso).getTime()
    if (!t || t < 0) return ''
    const s = (Date.now() - t) / 1000
    if (s < 60) return 'just now'
    if (s < 3600) return `${Math.floor(s / 60)} min ago`
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`
    if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`
    return new Date(t).toLocaleDateString()
  }

  async function open(id: string) {
    await workspace.open(id)
    onopen?.()
  }

  function startRename(id: string, name: string) {
    renaming = id
    renameValue = name
    confirmDelete = null
  }

  async function commitRename() {
    if (renaming) await workspace.rename(renaming, renameValue)
    renaming = null
  }

  const focus = (el: HTMLInputElement) => {
    el.focus()
    el.select()
  }
</script>

{#if workspace.recent.length === 0}
  <p class="muted">No saved workspaces yet.</p>
{:else}
  <ul class="list">
    {#each workspace.recent as w (w.id)}
      <li class:current={w.current}>
        {#if renaming === w.id}
          <form class="rename" onsubmit={(e) => { e.preventDefault(); void commitRename() }}>
            <input use:focus bind:value={renameValue} placeholder="Empty = use the first folder's name" onkeydown={(e) => e.key === 'Escape' && (renaming = null)} onblur={commitRename} />
          </form>
        {:else if confirmDelete === w.id}
          <div class="confirm">
            <span>Remove “{w.name}” from this list? Your folders are not touched.</span>
            <button class="btn" onclick={() => (confirmDelete = null)}>Cancel</button>
            <button class="btn danger" onclick={() => { void workspace.remove(w.id); confirmDelete = null }}>Remove</button>
          </div>
        {:else}
          <button class="main" onclick={() => open(w.id)} title="Open workspace">
            <span class="name">{w.name}{#if w.current}<span class="open-dot" title="Open"></span>{/if}</span>
            <span class="folders">
              {#each w.folders ?? [] as f (f.path)}
                <span class="folder ellipsis" class:missing={f.missing} title={f.missing ? 'Folder not found' : f.path}>{f.path}</span>
              {/each}
            </span>
          </button>
          <span class="when faint">{ago(w.lastOpened)}</span>
          <div class="row-actions">
            <button class="icon-btn" title="Rename" onclick={() => startRename(w.id, w.name)}><Icon name="pencil" size={14} /></button>
            <button class="icon-btn" title="Remove from list" onclick={() => { confirmDelete = w.id; renaming = null }}><Icon name="trash" size={14} /></button>
          </div>
        {/if}
      </li>
    {/each}
  </ul>
{/if}

<style>
  .list { list-style: none; margin: 0; padding: 0; }
  li { display: flex; align-items: center; gap: 8px; padding: 6px 10px; border-radius: 7px; min-height: 44px; }
  li:hover { background: var(--bg-hover); }
  .main { flex: 1; min-width: 0; text-align: left; display: flex; flex-direction: column; gap: 1px; }
  .name { font-weight: 600; display: inline-flex; align-items: center; gap: 6px; }
  .open-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--sys-green); }
  .folders { display: flex; flex-direction: column; }
  .folder { font-size: 11px; color: var(--text-muted); }
  .folder.missing { color: var(--text-faint); text-decoration: line-through; }
  .when { font-size: 11px; white-space: nowrap; }
  .row-actions { display: flex; gap: 0; visibility: hidden; }
  li:hover .row-actions { visibility: visible; }
  .rename { flex: 1; }
  .rename input { width: 100%; }
  .confirm { flex: 1; display: flex; align-items: center; gap: 8px; font-size: 12px; }
  .confirm span { flex: 1; }
  .btn.danger { background: var(--sys-red); color: #fff; }
</style>
