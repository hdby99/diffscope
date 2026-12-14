<!--
  Sidebar: workspace name (click to switch), a segmented control for the three
  panels (Files, Search, Changes) and the active panel.

  In the native app the sidebar is transparent, so the window's frosted
  "vibrancy" backdrop shows through, like Finder's and Xcode's sidebars. The
  top strip is the window's drag area, because the title bar is hidden.
-->
<script lang="ts">
  import { onMount } from 'svelte'
  import { Window } from '@wailsio/runtime'
  import Icon from '../Icon.svelte'
  import FileTree from '../tree/FileTree.svelte'
  import SearchPanel from '../search/SearchPanel.svelte'
  import ChangesPanel from '../changes/ChangesPanel.svelte'
  import { layout, type SidebarTab } from '../../stores/layout.svelte'
  import { workspace } from '../../stores/workspace.svelte'
  import { git } from '../../stores/git.svelte'
  import { isMac, key } from '../../lib/keys'

  const tabs: { id: SidebarTab; icon: string; label: string; short: string; k: string }[] = [
    { id: 'files', icon: 'explorer', label: 'Explorer', short: 'Files', k: '⇧E' },
    { id: 'search', icon: 'searchVs', label: 'Search', short: 'Search', k: '⇧F' },
    { id: 'changes', icon: 'scm', label: 'Source Control', short: 'Changes', k: '⇧G' },
  ]

  // In full screen the window buttons are gone (they only slide down with the
  // menu bar), so the header uses the whole row. Entering or leaving full
  // screen resizes the window; macOS animates it, so look again afterwards.
  let fullscreen = $state(false)
  let again: ReturnType<typeof setTimeout> | undefined
  const checkFullscreen = () => void Window.IsFullscreen().then((f) => (fullscreen = f)).catch(() => {})
  function onresize() {
    checkFullscreen()
    clearTimeout(again)
    again = setTimeout(checkFullscreen, 800)
  }
  onMount(() => {
    onresize()
    return () => clearTimeout(again)
  })
</script>

<svelte:window {onresize} />

<aside class="sidebar">
  <!-- The top row sits beside the window buttons (none in full screen) and drags the window. -->
  <div class="titlebar" class:mac={isMac && !fullscreen} style="--wails-draggable: drag">
    <button class="ws" style="--wails-draggable: no-drag" title="Switch workspace (Ctrl+R)" onclick={() => (layout.switcher = true)}>
      <span class="avatar" aria-hidden="true">{(workspace.current?.name ?? '?').slice(0, 1).toUpperCase()}</span>
      <span class="wsname ellipsis">{workspace.current?.name}</span>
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
        aria-label={t.label}
        title="{t.label} ({key(t.k)})"
        onclick={() => layout.showTab(t.id)}
      >
        <Icon name={t.icon} size={15} stroke={1.35} />
        <span class="label">{t.short}</span>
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
  .titlebar { height: var(--titlebar-h); flex-shrink: 0; display: flex; align-items: center; padding: 0 8px; margin-bottom: 4px; }
  .titlebar.mac { padding-left: 80px; } /* room for the red/yellow/green buttons */
  .ws { display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 6px; border-radius: 7px; text-align: left; min-width: 0; flex: 1; }
  .ws:hover { background: var(--bg-hover); }
  .ws :global(svg) { color: var(--text-muted); flex-shrink: 0; }
  .avatar {
    width: 24px; height: 24px; flex-shrink: 0; border-radius: 6px; display: grid; place-items: center;
    background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--text); font-weight: 600; font-size: 12px;
  }
  .wsname { flex: 1; min-width: 0; font-weight: 600; font-size: 13px; } /* pushes the chevron to the far end */

  /* Panel switcher: icon and name; icons only when the sidebar is narrow. */
  .sidebar { container-type: inline-size; }
  .segmented {
    display: flex; margin: 0 10px 10px; padding: 3px; gap: 2px; flex-shrink: 0;
    background: rgba(0, 0, 0, 0.22); border-radius: 9px;
    box-shadow: inset 0 0 0 0.5px rgba(255, 255, 255, 0.06);
  }
  .seg { flex: 1 1 auto; height: 28px; display: flex; align-items: center; justify-content: center; gap: 6px; border-radius: 6px; color: var(--text-muted); font-size: 12px; }
  .seg:hover { color: var(--text); }
  .seg.on {
    color: var(--text);
    background: rgba(255, 255, 255, 0.14);
    box-shadow: 0 0.5px 1px rgba(0, 0, 0, 0.35), inset 0 0.5px 0 rgba(255, 255, 255, 0.08);
  }
  .badge { background: var(--accent); color: var(--on-accent); border-radius: 7px; font-size: 10px; font-weight: 600; padding: 0 5px; line-height: 14px; }
  @container (max-width: 259px) {
    .label { display: none; }
    .avatar { display: none; }
  }

  .panel { flex: 1; min-height: 0; position: relative; }
  .pane { position: absolute; inset: 0; }
  .pane.hidden { visibility: hidden; pointer-events: none; }
  .error { padding: 6px 14px; color: var(--deleted); font-size: 12px; }
</style>
