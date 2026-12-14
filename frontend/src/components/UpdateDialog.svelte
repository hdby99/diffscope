<!-- Version and updates: what's new, "Update and restart", and the automatic-check setting. -->
<script lang="ts">
  import Modal from './shell/Modal.svelte'
  import { update } from '../stores/update.svelte'
  import { layout } from '../stores/layout.svelte'

  const close = () => (layout.updateDialog = false)

  // Release notes are Markdown; show them as readable plain text.
  const notes = $derived(
    update.notes
      .replace(/^##.*\n/gm, '')
      .replace(/^- /gm, '• ')
      .replace(/\*\*|`/g, '')
      .trim(),
  )
</script>

<Modal onclose={close} width={480}>
  <div class="box">
    <header>
      <h2>{update.available ? `Diffscope ${update.available} is available` : 'Diffscope'}</h2>
      <p class="faint">You have {update.current}.</p>
    </header>

    {#if update.available && notes}
      <div class="notes">{notes}</div>
    {:else if !update.available && update.checked && !update.error}
      <p class="muted">You're up to date.</p>
    {/if}
    {#if update.error}<p class="error" role="alert">{update.error}</p>{/if}

    <label class="check">
      <input type="checkbox" checked={update.automatic} onchange={(e) => update.setAutomatic(e.currentTarget.checked)} />
      Check for updates automatically
    </label>

    <footer>
      <button class="btn" onclick={close}>{update.available ? 'Later' : 'Close'}</button>
      {#if update.available}
        <button class="btn primary" disabled={update.installing} onclick={() => update.install()}>
          {update.installing ? 'Downloading…' : 'Update and restart'}
        </button>
      {:else}
        <button class="btn primary" disabled={update.checking} onclick={() => update.check()}>
          {update.checking ? 'Checking…' : 'Check for updates'}
        </button>
      {/if}
    </footer>
  </div>
</Modal>

<style>
  .box { display: flex; flex-direction: column; gap: 12px; padding: 18px 20px 16px; min-height: 0; }
  h2 { margin: 0; font-size: 15px; }
  p { margin: 2px 0 0; }
  .notes { white-space: pre-wrap; overflow: auto; max-height: 34vh; line-height: 1.5; user-select: text; color: var(--text-muted); }
  .error { color: var(--deleted); user-select: text; }
  .check { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-muted); }
  .check input { accent-color: var(--accent); margin: 0; }
  footer { display: flex; justify-content: flex-end; gap: 8px; }
  .btn:disabled { opacity: 0.6; }
</style>
