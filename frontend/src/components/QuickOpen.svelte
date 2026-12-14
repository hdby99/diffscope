<!--
  Quick Open (Cmd/Ctrl+P): type part of a file name to jump to it.
  The file list comes from the backend once (git ls-files when possible) and
  fuzzysort ranks matches, so "edcv" finds "editor/CodeViewer.svelte".
-->
<script lang="ts">
  import fuzzysort from 'fuzzysort'
  import Modal from './shell/Modal.svelte'
  import Icon from './Icon.svelte'
  import FileIcon from './FileIcon.svelte'
  import { FileService, type FileRef } from '../lib/api'
  import { editor } from '../stores/editor.svelte'
  import { layout } from '../stores/layout.svelte'
  import { workspace } from '../stores/workspace.svelte'
  import { basename } from '../lib/codemirror'

  type Target = { ref: FileRef; label: string; prepared: ReturnType<typeof fuzzysort.prepare> }

  // The list is cached between openings and dropped when files change.
  let { files = $bindable(null) }: { files?: Target[] | null } = $props()

  let query = $state('')
  let index = $state(0)
  let loading = $state(false)
  let input: HTMLInputElement

  const multiRoot = $derived((workspace.current?.roots?.length ?? 0) > 1)

  $effect(() => {
    input?.focus()
    if (files) return
    loading = true
    FileService.ListAllFiles().then((refs) => {
      files = (refs ?? []).map((ref) => {
        const label = multiRoot ? `${workspace.rootsById.get(ref.rootId)?.label}/${ref.path}` : ref.path
        return { ref, label, prepared: fuzzysort.prepare(label) }
      })
      loading = false
    })
  })

  const results = $derived.by(() => {
    if (!files) return []
    if (!query) {
      // Show open tabs first when nothing is typed.
      const open = editor.tabs.filter((t) => t.kind === 'file').map((t) => (t.kind === 'file' ? `${t.rootId}:${t.path}` : ''))
      return files.filter((f) => open.includes(`${f.ref.rootId}:${f.ref.path}`)).slice(0, 50).map((t) => ({ t, html: t.label }))
    }
    return fuzzysort.go(query, files, { key: 'prepared', limit: 100, threshold: 0.2 }).map((r) => ({
      t: r.obj,
      html: r.highlight('<b>', '</b>'),
    }))
  })

  $effect(() => {
    query
    index = 0
  })

  function choose(i: number) {
    const r = results[i]
    if (!r) return
    editor.openFile(r.t.ref.rootId, r.t.ref.path, { preview: false })
    layout.quickOpen = false
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') index = Math.min(results.length - 1, index + 1)
    else if (e.key === 'ArrowUp') index = Math.max(0, index - 1)
    else if (e.key === 'Enter') choose(index)
    else return
    e.preventDefault()
    document.querySelector('.qo-list .active')?.scrollIntoView({ block: 'nearest' })
  }

  const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
  // fuzzysort's highlight wraps matches in <b>; escape everything else.
  const safe = (html: string) => escapeHtml(html).replaceAll('&lt;b&gt;', '<b>').replaceAll('&lt;/b&gt;', '</b>')
</script>

<Modal onclose={() => (layout.quickOpen = false)} width={620}>
  <div class="qo">
    <div class="field">
      <Icon name="search" size={18} />
      <input bind:this={input} bind:value={query} placeholder="Open Quickly" spellcheck="false" {onkeydown} />
    </div>
    <div class="qo-list">
      {#if loading}
        <div class="note faint">Listing files…</div>
      {:else if query && results.length === 0}
        <div class="note faint">No matching files</div>
      {/if}
      {#each results as r, i (r.t.label)}
        <button class="item" class:active={i === index} onmouseenter={() => (index = i)} onclick={() => choose(i)}>
          <span class="kind"><FileIcon name={r.t.ref.path} /></span>
          <span class="name">{basename(r.t.ref.path)}</span>
          <!-- eslint-disable-next-line svelte/no-at-html-tags -->
          <span class="path faint ellipsis">{@html safe(r.html)}</span>
        </button>
      {/each}
    </div>
  </div>
</Modal>

<style>
  .qo { display: flex; flex-direction: column; min-height: 0; }
  .field { display: flex; align-items: center; gap: 10px; padding: 12px 16px; color: var(--text-muted); }
  .field input { flex: 1; font-size: 20px; font-weight: 300; padding: 0; background: none; border: none; box-shadow: none; }
  .qo-list { overflow: auto; max-height: 50vh; padding: 0 6px 6px; }
  .qo-list:not(:empty) { border-top: 0.5px solid rgba(255, 255, 255, 0.1); padding-top: 6px; }
  .item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 5px 10px; border-radius: 6px; text-align: left; white-space: nowrap; }
  .item.active { background: var(--accent); color: var(--on-accent); }
  .item.active .path, .item.active .kind { color: color-mix(in srgb, var(--on-accent) 80%, transparent); }
  .kind { display: inline-flex; color: var(--text-muted); }
  .name { font-weight: 500; }
  .path { font-size: 12px; min-width: 0; }
  .path :global(b) { color: var(--text); font-weight: 600; }
  .item.active .path :global(b) { color: var(--on-accent); }
  .note { padding: 8px 10px; }
</style>
