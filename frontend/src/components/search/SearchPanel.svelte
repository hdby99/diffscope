<!--
  Search panel: search across every folder in the workspace.
  Toggles: .* = regular expression, Aa = match case, ab = whole word.
  Results stream in while the search runs, grouped by folder and file.
-->
<script lang="ts">
  import VirtualList from '../VirtualList.svelte'
  import Icon from '../Icon.svelte'
  import { search, type SearchRow } from '../../stores/search.svelte'
  import { editor } from '../../stores/editor.svelte'
  import { workspace } from '../../stores/workspace.svelte'
  import { layout } from '../../stores/layout.svelte'
  import { basename, dirname } from '../../lib/codemirror'

  let input: HTMLInputElement
  $effect(() => {
    if (layout.focusSearch) {
      input?.focus()
      input?.select()
    }
  })

  const roots = $derived((workspace.current?.roots ?? []).filter((r) => !r.missing))
  const rootIds = $derived(roots.map((r) => r.id))
  const selected = (id: string) => search.roots.length === 0 || search.roots.includes(id)

  function open(r: SearchRow, pin = false) {
    if (r.kind === 'file') search.toggleCollapsed(r.key.slice(2))
    else if (r.kind === 'match') {
      const m = r.match
      editor.openFile(m.rootId, m.path, { preview: !pin, line: m.line, col: m.col, len: m.len })
    }
  }

  const toggle = (k: 'regex' | 'caseSensitive' | 'wholeWord') => {
    search[k] = !search[k]
    void search.run()
  }
</script>

<div class="panel">
  <header class="panel-head">
    <span class="section-title">Search</span>
    <div class="actions">
      <button class="icon-btn" class:on={search.showFilters} title="Files to include / exclude" onclick={() => (search.showFilters = !search.showFilters)}><Icon name="filter" size={15} /></button>
    </div>
  </header>

  <div class="form">
    <div class="query">
      <span class="glass"><Icon name="search" size={13} /></span>
      <input
        bind:this={input}
        bind:value={search.text}
        placeholder="Search"
        spellcheck="false"
        oninput={() => search.schedule()}
        onkeydown={(e) => e.key === 'Enter' && search.run()}
      />
      <div class="toggles">
        <button class="icon-btn tog" class:on={search.caseSensitive} title="Match case" onclick={() => toggle('caseSensitive')}>Aa</button>
        <button class="icon-btn tog" class:on={search.wholeWord} title="Whole word" onclick={() => toggle('wholeWord')}><u>ab</u></button>
        <button class="icon-btn tog" class:on={search.regex} title="Regular expression" onclick={() => toggle('regex')}>.*</button>
      </div>
    </div>
    {#if search.showFilters}
      <label class="faint small" for="inc">Files to include</label>
      <input id="inc" bind:value={search.include} placeholder="e.g. *.go, src/**" oninput={() => search.schedule()} spellcheck="false" />
      <label class="faint small" for="exc">Files to exclude</label>
      <input id="exc" bind:value={search.exclude} placeholder="e.g. *_test.go, vendor" oninput={() => search.schedule()} spellcheck="false" />
    {/if}
    {#if roots.length > 1}
      <div class="chips" aria-label="Folders to search">
        {#each roots as r (r.id)}
          <button class="chip" class:on={selected(r.id)} title={r.path} onclick={() => search.toggleRoot(r.id, rootIds)}>{r.label}</button>
        {/each}
      </div>
    {/if}
  </div>

  <div class="summary faint">
    {#if search.error}
      <span class="error">{search.error}</span>
    {:else if search.running}
      Searching… {search.matches.length.toLocaleString()} so far
    {:else if search.done && search.text}
      {#if search.done.total === 0}No results{:else}{search.done.total.toLocaleString()} results in {search.fileCount.toLocaleString()} files{/if}
      <span class="time">({(search.done.elapsedMs / 1000).toFixed(2)} s, {search.done.engine})</span>
      {#if search.done.truncated}<div>Stopped at 20,000 results. Narrow the search.</div>{/if}
    {/if}
  </div>

  <div class="body list-focus">
    <VirtualList items={search.rows} rowHeight={24} label="Search results">
      {#snippet row(r: SearchRow)}
        {#if r.kind === 'root'}
          <div class="root">{workspace.rootsById.get(r.rootId)?.label ?? 'Folder'} <span class="count">{r.count}</span></div>
        {:else if r.kind === 'file'}
          <button class="row file" onclick={() => open(r)} title={r.path}>
            <span class="chev"><Icon name={r.collapsed ? 'chevronRight' : 'chevronDown'} size={11} /></span>
            <span class="kind"><Icon name="doc" size={14} /></span>
            <span class="ellipsis">{basename(r.path)}</span>
            <span class="dir faint ellipsis">{dirname(r.path)}</span>
            <span class="count">{r.count}</span>
          </button>
        {:else}
          {@const m = r.match}
          <button class="row match" onclick={() => open(r)} ondblclick={() => open(r, true)} title="Line {m.line}">
            <span class="ln faint">{m.line}</span>
            <span class="ellipsis mono">{m.preview.slice(0, m.previewCol).trimStart()}<mark>{m.preview.slice(m.previewCol, m.previewCol + m.len)}</mark>{m.preview.slice(m.previewCol + m.len)}</span>
          </button>
        {/if}
      {/snippet}
    </VirtualList>
  </div>
</div>

<style>
  .panel { display: flex; flex-direction: column; height: 100%; }
  .panel-head { display: flex; align-items: center; justify-content: space-between; padding: 0 8px 0 16px; height: 26px; flex-shrink: 0; }
  .form { display: flex; flex-direction: column; gap: 4px; padding: 0 10px 6px 10px; }
  .query { position: relative; }
  .glass { position: absolute; left: 7px; top: 50%; transform: translateY(-50%); display: inline-flex; color: var(--text-faint); pointer-events: none; }
  .query input { width: 100%; padding-left: 25px; padding-right: 74px; border-radius: 7px; }
  .toggles { position: absolute; right: 3px; top: 50%; transform: translateY(-50%); display: flex; gap: 1px; }
  .tog { font-size: 11px; font-family: var(--font-mono); width: 22px; height: 18px; border-radius: 4px; }
  .tog.on { color: #fff; background: var(--accent); }
  .small { font-size: 11px; margin: 4px 0 0 2px; }
  .chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
  .chip { font-size: 11px; padding: 1px 8px; border-radius: 5px; color: var(--text-muted); background: rgba(255, 255, 255, 0.05); box-shadow: inset 0 0 0 0.5px rgba(255, 255, 255, 0.1); }
  .chip.on { color: var(--text); background: rgba(255, 255, 255, 0.16); }
  .summary { padding: 2px 16px 6px; font-size: 11px; min-height: 20px; }
  .time { font-size: 11px; }
  .error { color: var(--deleted); }
  .body { flex: 1; min-height: 0; }
  .root { height: 24px; line-height: 24px; padding: 0 16px; font-size: 11px; font-weight: 600; color: var(--text-muted); display: flex; gap: 6px; }
  .row { width: calc(100% - 16px); text-align: left; }
  .chev { display: inline-flex; color: var(--text-faint); width: 11px; }
  .kind { display: inline-flex; color: var(--text-muted); }
  .dir { font-size: 11px; flex: 1; min-width: 0; }
  .match { padding-left: 26px; font-size: 12px; }
  .ln { width: 28px; text-align: right; flex-shrink: 0; font-size: 11px; font-variant-numeric: tabular-nums; }
  mark { background: var(--match-bg); color: var(--text); border-radius: 2px; }
</style>
