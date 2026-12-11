<!-- Workspace switcher (Ctrl+R or click the workspace name). -->
<script lang="ts">
  import Modal from './Modal.svelte'
  import WorkspaceList from './WorkspaceList.svelte'
  import { workspace } from '../../stores/workspace.svelte'
  import { layout } from '../../stores/layout.svelte'

  const close = () => (layout.switcher = false)
  $effect(() => void workspace.refreshRecent())
</script>

<Modal onclose={close}>
  <header>
    <span class="title">Workspaces</span>
    <div class="spacer"></div>
    <button class="btn" onclick={async () => { await workspace.createFromPicker(); close() }}>New from Folder…</button>
    {#if workspace.current}<button class="btn" onclick={async () => { await workspace.close(); close() }}>Close Workspace</button>{/if}
  </header>
  <div class="body">
    <WorkspaceList onopen={close} />
  </div>
</Modal>

<style>
  header { display: flex; align-items: center; gap: 8px; padding: 12px 14px 10px 18px; border-bottom: 0.5px solid rgba(255, 255, 255, 0.1); }
  .title { font-weight: 600; font-size: 14px; }
  .spacer { flex: 1; }
  .body { overflow: auto; padding: 6px; }
</style>
