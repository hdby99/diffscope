<!--
  "Compare with" picker: type part of a branch or tag name, ↑/↓ and Enter.
  Remote branches come first, since origin/main is the usual base.
-->
<script lang="ts">
  import fuzzysort from 'fuzzysort'
  import Modal from '../shell/Modal.svelte'
  import Icon from '../Icon.svelte'
  import { compare } from '../../stores/compare.svelte'
  import { layout } from '../../stores/layout.svelte'
  import { git } from '../../stores/git.svelte'
  import type { Ref } from '../../lib/api'

  let { repoId }: { repoId: string } = $props()

  let query = $state('')
  let index = $state(0)
  let input: HTMLInputElement

  const order: Record<string, number> = { remote: 0, branch: 1, tag: 2 }
  const kindLabel: Record<string, string> = { remote: 'remote branch', branch: 'branch', tag: 'tag' }

  const refs = $derived(
    [...(compare.branches[repoId]?.refs ?? [])].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name)),
  )
  const current = $derived(compare.baseFor(repoId))
  const results = $derived(
    query ? fuzzysort.go(query, refs, { key: 'name', limit: 200, threshold: 0.2 }).map((r) => r.obj) : refs.slice(0, 500),
  )

  $effect(() => {
    input?.focus()
    void compare.loadBranches(repoId)
  })
  $effect(() => {
    query
    index = 0
  })

  const close = () => (layout.basePicker = null)

  function choose(r: Ref | undefined) {
    if (!r) return
    compare.setBase(repoId, r.ref)
    close()
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') index = Math.min(results.length - 1, index + 1)
    else if (e.key === 'ArrowUp') index = Math.max(0, index - 1)
    else if (e.key === 'Enter') choose(results[index])
    else return
    e.preventDefault()
    document.querySelector('.bp-list .active')?.scrollIntoView({ block: 'nearest' })
  }
</script>

<Modal onclose={close} width={520}>
  <div class="bp">
    <div class="field">
      <Icon name="git" size={18} />
      <input bind:this={input} bind:value={query} placeholder="Compare {git.repoById(repoId)?.name ?? ''} with…" spellcheck="false" {onkeydown} />
    </div>
    <div class="bp-list">
      {#if !compare.branches[repoId]}
        <div class="note faint">Listing branches…</div>
      {:else if results.length === 0}
        <div class="note faint">No matching branches or tags</div>
      {/if}
      {#each results as r, i (r.ref)}
        <button class="item" class:active={i === index} onmouseenter={() => (index = i)} onclick={() => choose(r)}>
          <span class="name ellipsis">{r.name}</span>
          {#if r.ref === current}<span class="tag">current base</span>{/if}
          <span class="kind faint">{kindLabel[r.kind]}</span>
        </button>
      {/each}
    </div>
  </div>
</Modal>

<style>
  .bp { display: flex; flex-direction: column; min-height: 0; }
  .field { display: flex; align-items: center; gap: 10px; padding: 12px 16px; color: var(--text-muted); }
  .field input { flex: 1; font-size: 18px; font-weight: 300; padding: 0; background: none; border: none; box-shadow: none; }
  .bp-list { overflow: auto; max-height: 50vh; padding: 0 6px 6px; }
  .bp-list:not(:empty) { border-top: 0.5px solid rgba(255, 255, 255, 0.1); padding-top: 6px; }
  .item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 5px 10px; border-radius: 6px; text-align: left; white-space: nowrap; }
  .item.active { background: var(--accent); color: var(--on-accent); }
  .item.active .kind, .item.active .tag { color: color-mix(in srgb, var(--on-accent) 80%, transparent); }
  .name { font-weight: 500; min-width: 0; }
  .tag { font-size: 11px; color: var(--accent); }
  .kind { margin-left: auto; font-size: 11px; }
  .note { padding: 8px 10px; }
</style>
