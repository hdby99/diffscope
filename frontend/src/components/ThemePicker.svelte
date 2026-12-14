<!-- Theme picker: ↑/↓ previews a theme on the whole app, Enter keeps it, Esc goes back. -->
<script lang="ts">
  import Modal from './shell/Modal.svelte'
  import { theme, themes } from '../stores/theme.svelte'
  import { layout } from '../stores/layout.svelte'

  let index = $state(Math.max(0, themes.findIndex((t) => t.id === theme.id)))

  // Closing without choosing (Esc, click outside) puts the saved theme back.
  // Done here rather than in onDestroy, which would see the value from before
  // the choice and undo it.
  function cancel() {
    theme.preview(theme.id)
    layout.themePicker = false
  }

  function show(i: number) {
    index = i
    theme.preview(themes[i].id)
  }

  function choose(i: number) {
    theme.set(themes[i].id)
    layout.themePicker = false
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') show(Math.min(themes.length - 1, index + 1))
    else if (e.key === 'ArrowUp') show(Math.max(0, index - 1))
    else if (e.key === 'Enter') choose(index)
    else return
    e.preventDefault()
  }

  const focus = (el: HTMLElement) => el.focus()
</script>

<Modal onclose={cancel} width={440}>
  <div class="list" role="listbox" aria-label="Theme" tabindex="0" use:focus {onkeydown}>
    {#each themes as t, i (t.id)}
      <button class="item" role="option" aria-selected={i === index} class:active={i === index} onmouseenter={() => show(i)} onclick={() => choose(i)}>
        <span class="name">{t.name}</span>
        <span class="note faint ellipsis">{t.note}</span>
        {#if t.id === theme.id}<span class="tick">✓</span>{/if}
      </button>
    {/each}
  </div>
</Modal>

<style>
  .list { padding: 6px; outline: none; overflow: auto; }
  .item { display: flex; align-items: center; gap: 10px; width: 100%; padding: 7px 10px; border-radius: 6px; text-align: left; white-space: nowrap; }
  .item.active { background: var(--accent); color: var(--on-accent); }
  .item.active .note { color: color-mix(in srgb, var(--on-accent) 75%, transparent); }
  .name { font-weight: 500; }
  .note { font-size: 12px; min-width: 0; }
  .tick { margin-left: auto; }
</style>
