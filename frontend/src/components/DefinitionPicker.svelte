<!-- Shown when a name has several definitions: pick one with ↑/↓ and Enter. -->
<script lang="ts">
  import Modal from './shell/Modal.svelte'
  import { nav } from '../stores/nav.svelte'
  import { pickerFrom } from '../lib/definitions'
  import { workspace } from '../stores/workspace.svelte'

  let index = $state(0)
  const items = $derived(nav.picker?.items ?? [])
  const multiRoot = $derived((workspace.current?.roots?.length ?? 0) > 1)

  function choose(i: number) {
    const c = items[i]
    if (c) nav.jump(c, pickerFrom)
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') index = Math.min(items.length - 1, index + 1)
    else if (e.key === 'ArrowUp') index = Math.max(0, index - 1)
    else if (e.key === 'Enter') choose(index)
    else return
    e.preventDefault()
  }

  const focus = (el: HTMLElement) => el.focus()
</script>

<svelte:window {onkeydown} />

<Modal onclose={() => (nav.picker = null)} width={680}>
  <div class="head">
    <span class="title">{items.length} definitions of <code>{nav.picker?.name}</code></span>
    <span class="faint hint">↑↓ to choose, Enter to open</span>
  </div>
  <div class="list" use:focus tabindex="-1">
    {#each items as c, i (c.rootId + c.path + c.line + c.col)}
      <button class="item" class:active={i === index} onmouseenter={() => (index = i)} onclick={() => choose(i)}>
        <span class="top">
          <span class="path">{#if multiRoot}{workspace.rootsById.get(c.rootId)?.label}/{/if}{c.path}<span class="faint">:{c.line}</span></span>
          <span class="kind">{c.kind === 'match' ? 'text match' : c.kind}</span>
        </span>
        <span class="preview mono ellipsis">{c.preview}</span>
      </button>
    {/each}
  </div>
</Modal>

<style>
  .head { display: flex; align-items: baseline; gap: 10px; padding: 12px 16px 10px; border-bottom: 0.5px solid rgba(255, 255, 255, 0.1); }
  .title { font-weight: 600; }
  code { font-family: var(--font-mono); color: var(--accent); }
  .hint { font-size: 11px; margin-left: auto; }
  .list { overflow: auto; padding: 6px; outline: none; }
  .item { display: flex; flex-direction: column; gap: 2px; width: 100%; padding: 6px 10px; border-radius: 6px; text-align: left; }
  .item.active { background: var(--accent); color: #fff; }
  .top { display: flex; align-items: baseline; gap: 8px; }
  .path { font-weight: 500; }
  .kind { margin-left: auto; font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-muted); }
  .preview { font-size: 12px; color: var(--text-muted); max-width: 100%; }
  .item.active .kind, .item.active .preview, .item.active .faint { color: rgba(255, 255, 255, 0.8); }
</style>
