<!--
  Welcome screen: shown when no workspace is open. Laid out like Xcode's
  welcome window: the app and its main action on the left, recent
  workspaces on the right.
-->
<script lang="ts">
  import { update } from '../../stores/update.svelte'
  import { layout } from '../../stores/layout.svelte'
  import WorkspaceList from './WorkspaceList.svelte'
  import Icon from '../Icon.svelte'
  import { workspace } from '../../stores/workspace.svelte'
</script>

<div class="welcome">
  <div class="drag" style="--wails-draggable: drag"></div>
  <section class="intro">
    <img class="app-icon" src="/appicon.png" alt="" width="104" height="104" draggable="false" />
    <h1>Diffscope</h1>
    <p class="tagline">Read your code. Review your changes.</p>

    <ul class="features">
      <li>
        <span class="f-icon"><Icon name="files" size={18} /></span>
        <span><b>Browse any folder</b><span class="f-sub">Fast file tree and syntax highlighting, even in huge repositories.</span></span>
      </li>
      <li>
        <span class="f-icon"><Icon name="search" size={18} /></span>
        <span><b>Search everything</b><span class="f-sub">Find text across every folder in a workspace, with regex and filters.</span></span>
      </li>
      <li>
        <span class="f-icon"><Icon name="git" size={18} /></span>
        <span><b>Review changes</b><span class="f-sub">See staged and unstaged edits side by side before you commit.</span></span>
      </li>
    </ul>

    <button class="action" onclick={() => workspace.createFromPicker()}>
      <span class="action-icon"><Icon name="folderFill" size={18} /></span>
      <span>
        <span class="action-title">Open Folder…</span>
        <span class="action-sub">Start a workspace from any folder</span>
      </span>
    </button>
    {#if workspace.error}<p class="error">{workspace.error}</p>{/if}
    <p class="note faint">Read-only viewer: browsing and reviewing never change your files, branches or staged changes. Fetch only updates origin/*. The terminal runs what you type.</p>
    {#if update.available}
      <button class="btn primary newver" onclick={() => (layout.updateDialog = true)}>Update to {update.available}</button>
    {/if}
  </section>
  <section class="recent">
    <h2 class="section-title">Recent Workspaces</h2>
    <WorkspaceList />
  </section>
</div>

<style>
  .welcome { height: 100%; display: grid; grid-template-columns: minmax(300px, 1fr) minmax(300px, 1fr); }
  .drag { position: fixed; top: 0; left: 0; right: 0; height: var(--titlebar-h); z-index: 1; }
  .intro {
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
    padding: 40px; background: var(--bg); text-align: center;
  }
  .app-icon { width: 104px; height: 104px; margin-bottom: 2px; }
  h1 { font-size: 28px; font-weight: 700; margin: 0; }
  .tagline { margin: 0 0 26px; color: var(--text-muted); font-size: 15px; }
  .features { list-style: none; margin: 0 0 28px; padding: 0; display: flex; flex-direction: column; gap: 14px; width: 300px; text-align: left; }
  .features li { display: flex; gap: 12px; align-items: flex-start; }
  .f-icon { display: inline-flex; color: var(--accent); margin-top: 1px; flex-shrink: 0; }
  .features b { display: block; font-weight: 600; }
  .f-sub { display: block; font-size: 12px; color: var(--text-muted); line-height: 1.4; margin-top: 1px; }
  .note { margin: 14px 0 0; font-size: 11px; max-width: 300px; text-align: center; line-height: 1.5; }
  .newver { margin-top: 10px; }
  .action {
    display: flex; align-items: center; gap: 12px; width: 300px; padding: 10px 12px; border-radius: 9px; text-align: left;
    background: rgba(255, 255, 255, 0.07); box-shadow: inset 0 0 0 0.5px rgba(255, 255, 255, 0.08);
  }
  .action:hover { background: rgba(255, 255, 255, 0.11); }
  .action:active { background: rgba(255, 255, 255, 0.15); }
  .action-icon { display: inline-flex; color: var(--folder); }
  .action-title { display: block; font-weight: 600; }
  .action-sub { display: block; font-size: 11px; color: var(--text-muted); }
  .error { color: var(--deleted); margin: 12px 0 0; }
  .recent { padding: 50px 14px 20px; overflow: auto; background: var(--bg-sidebar); box-shadow: inset 0.5px 0 0 var(--border-strong); }
  :global(html.native:not([data-theme])) .recent { background: rgba(30, 30, 34, 0.25); }
  h2 { margin: 0 10px 8px; }
</style>
