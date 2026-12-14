<!--
  Sidebar: workspace name (click to switch), a segmented control for the three
  panels (Files, Search, Changes) and the active panel.

  In the native app the sidebar is transparent, so the window's frosted
  "vibrancy" backdrop shows through, like Finder's and Xcode's sidebars. The
  top strip is the window's drag area, because the title bar is hidden.
-->
<script lang="ts">
  import Icon from '../Icon.svelte'
  import FileTree from '../tree/FileTree.svelte'
  import SearchPanel from '../search/SearchPanel.svelte'
  import ChangesPanel from '../changes/ChangesPanel.svelte'
  import { layout, type SidebarTab } from '../../stores/layout.svelte'
  import { workspace } from '../../stores/workspace.svelte'
  import { git } from '../../stores/git.svelte'
  import { isMac, key } from '../../lib/keys'

  const tabs: { id: SidebarTab; icon: string; label: string; k: string }[] = [
    { id: 'files', icon: 'explorer', label: 'Explorer', k: '⇧E' },
    { id: 'search', icon: 'searchVs', label: 'Search', k: '⇧F' },
    { id: 'changes', icon: 'scm', label: 'Source Control', k: '⇧G' },
  ]
</script>

<aside class="sidebar">
  <div class="titlebar" class:mac={isMac} style="--wails-draggable: drag">
    <button class="ws" style="--wails-draggable: no-drag" title="Switch workspace (Ctrl+R)" onclick={() => (layout.switcher = true)}>
      <span class="ellipsis">{workspace.current?.name}</span>
      <Icon name="chevronDown" size={11} />
    </button>
  </div>

  <div class="segmented" role="tablist">
    {#each tabs as t (t.id)}
      <button
        class="seg"
        class:on={layout.sidebarTab === t.id}
        role="tab"
        aria-selected={layout.sidebarTab === t.id}
        title="{t.label} ({key(t.k)})"
        onclick={() => layout.showTab(t.id)}
      >
        <Icon name={t.icon} size={19} stroke={1.35} />
        {#if t.id === 'changes' && git.total > 0}<span class="badge">{git.total > 999 ? '999+' : git.total}</span>{/if}
      </button>
    {/each}
  </div>

  {#if workspace.error}<div class="error" role="alert">{workspace.error}</div>{/if}
  <div class="panel">
    <!-- Panels stay mounted (just hidden) so they keep scroll position and state. -->
    <div class="pane" class:hidden={layout.sidebarTab !== 'files'}><FileTree /></div>
    <div class="pane" class:hidden={layout.sidebarTab !== 'search'}><SearchPanel /></div>
    <div class="pane" class:hidden={layout.sidebarTab !== 'changes'}><ChangesPanel /></div>
  </div>
</aside>

<style>
  .sidebar { display: flex; flex-direction: column; height: 100%; background: var(--bg-sidebar); min-width: 0; }
  :global(html.native:not([data-theme])) .sidebar { background: rgba(30, 30, 34, 0.25); } /* let the vibrancy through */
  .titlebar { height: var(--titlebar-h); flex-shrink: 0; display: flex; align-items: center; padding: 0 10px; }
  .titlebar.mac { padding-left: 80px; } /* room for the red/yellow/green buttons */
  .ws { display: flex; align-items: center; gap: 4px; padding: 2px 6px; border-radius: 5px; min-width: 0; font-weight: 600; color: var(--text); }
  .ws:hover { background: var(--bg-hover); }
  .ws :global(svg) { color: var(--text-muted); flex-shrink: 0; }

  /* macOS segmented control */
  .segmented {
    display: flex; margin: 2px 10px 8px; padding: 2px; gap: 2px; flex-shrink: 0;
    background: rgba(0, 0, 0, 0.22); border-radius: 7px;
    box-shadow: inset 0 0 0 0.5px rgba(255, 255, 255, 0.06);
  }
  .seg { position: relative; flex: 1; height: 28px; display: flex; align-items: center; justify-content: center; border-radius: 5px; color: var(--text-muted); }
  .seg.on {
    color: var(--text);
    background: rgba(255, 255, 255, 0.16);
    box-shadow: 0 0.5px 1px rgba(0, 0, 0, 0.35), inset 0 0.5px 0 rgba(255, 255, 255, 0.08);
  }
  .badge {
    position: absolute; top: 2px; left: calc(50% + 7px);
    background: var(--accent); color: var(--on-accent); border-radius: 7px; font-size: 9px; font-weight: 600; padding: 0 4px; line-height: 13px;
  }

  .panel { flex: 1; min-height: 0; position: relative; }
  .pane { position: absolute; inset: 0; }
  .pane.hidden { visibility: hidden; pointer-events: none; }
  .error { padding: 6px 14px; color: var(--deleted); font-size: 12px; }
</style>
