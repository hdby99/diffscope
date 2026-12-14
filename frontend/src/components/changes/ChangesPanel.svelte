<!--
  Changes panel, in two modes:
   - Uncommitted: changes per repository, as "Staged Changes" and "Changes"
     (unstaged).
   - Branch: every file changed since this branch split off from another
     branch (origin/main by default), like a pull request.
  Click a file to open its side-by-side diff. Fetch updates origin/* so a
  comparison with origin/main is current. Folders outside git don't appear.
-->
<script lang="ts">
  import VirtualList from '../VirtualList.svelte'
  import Icon from '../Icon.svelte'
  import FileIcon from '../FileIcon.svelte'
  import { git } from '../../stores/git.svelte'
  import { editor, diffId, type DiffSpec } from '../../stores/editor.svelte'
  import { workspace } from '../../stores/workspace.svelte'
  import { layout } from '../../stores/layout.svelte'
  import { nav } from '../../stores/nav.svelte'
  import { compare, shortRef } from '../../stores/compare.svelte'
  import { basename, dirname } from '../../lib/codemirror'
  import type { FileChange, RepoStatus } from '../../lib/api'

  type Row =
    | { kind: 'repo'; key: string; repo: RepoStatus; collapsed: boolean; count: number | null }
    | { kind: 'group'; key: string; label: string; count: number; collapsed: boolean }
    | { kind: 'base'; key: string; repoId: string; base: string; count: number | null }
    | { kind: 'file'; key: string; repoId: string; change: FileChange; spec: DiffSpec }
    | { kind: 'note'; key: string; text: string; error?: boolean }

  let collapsed = $state<Record<string, boolean>>({})

  const rows = $derived.by(() => {
    const out: Row[] = []
    const many = git.repos.length > 1
    for (const repo of git.repos) {
      // With several repositories, each one can be folded away to its header.
      const folded = many && !!collapsed['repo:' + repo.top]
      if (many) out.push({ kind: 'repo', key: 'r:' + repo.repoId, repo, collapsed: folded, count: changeCount(repo) })
      if (folded) continue
      const fetchError = git.fetchErrors[repo.repoId]
      if (fetchError) out.push({ kind: 'note', key: 'fe:' + repo.repoId, text: 'Fetch failed: ' + fetchError, error: true })
      if (compare.mode === 'branch') branchRows(out, repo)
      else uncommittedRows(out, repo)
    }
    return out
  })

  /** Files listed for a repository in the current mode, or null if not known yet. */
  function changeCount(repo: RepoStatus): number | null {
    if (compare.mode === 'uncommitted') return repo.error ? null : (repo.staged?.length ?? 0) + (repo.unstaged?.length ?? 0)
    const res = compare.results[repo.repoId]
    return res && !res.error ? res.files.length : null
  }

  /** Click folds one repository; ⌥-click folds or opens all of them. */
  function toggleRepo(e: MouseEvent, repo: RepoStatus) {
    const fold = !collapsed['repo:' + repo.top]
    for (const r of e.altKey ? git.repos : [repo]) collapsed['repo:' + r.top] = fold
  }

  function uncommittedRows(out: Row[], repo: RepoStatus) {
    if (repo.error) {
      out.push({ kind: 'note', key: 'e:' + repo.repoId, text: repo.error, error: true })
      return
    }
    const groups: [string, 'staged' | 'unstaged', FileChange[]][] = [
      ['Staged Changes', 'staged', repo.staged ?? []],
      ['Changes', 'unstaged', repo.unstaged ?? []],
    ]
    for (const [label, mode, list] of groups) {
      if (list.length === 0) continue
      const gkey = `g:${repo.repoId}:${mode}`
      out.push({ kind: 'group', key: gkey, label, count: list.length, collapsed: !!collapsed[gkey] })
      if (!collapsed[gkey]) for (const c of list) out.push({ kind: 'file', key: `${gkey}:${c.path}`, repoId: repo.repoId, change: c, spec: { mode } })
    }
    if (!repo.staged?.length && !repo.unstaged?.length) out.push({ kind: 'note', key: 'n:' + repo.repoId, text: 'No changes' })
    if (repo.truncated) out.push({ kind: 'note', key: 't:' + repo.repoId, text: 'Showing the first 5,000 files.' })
  }

  function branchRows(out: Row[], repo: RepoStatus) {
    const id = repo.repoId
    const res = compare.results[id]
    const base = res?.base || compare.baseFor(id)
    out.push({ kind: 'base', key: 'b:' + id, repoId: id, base, count: res && !res.error ? res.files.length : null })
    if (!res) {
      out.push({ kind: 'note', key: 'l:' + id, text: 'Comparing…' })
      return
    }
    if (res.error) {
      out.push({ kind: 'note', key: 'e:' + id, text: res.error, error: true })
      return
    }
    const spec: DiffSpec = { mode: 'compare', base: res.base, uncommitted: res.uncommitted }
    for (const c of res.files) out.push({ kind: 'file', key: `c:${id}:${c.path}`, repoId: id, change: c, spec })
    if (res.files.length === 0) out.push({ kind: 'note', key: 'n:' + id, text: `No differences from ${shortRef(res.base)}` })
    if (res.truncated) out.push({ kind: 'note', key: 't:' + id, text: 'Showing the first 5,000 files.' })
  }

  const nonGitRoots = $derived((workspace.current?.roots ?? []).filter((r) => !r.missing && !r.repoId && !git.repos.some((repo) => repo.rootIds?.includes(r.id))))
  const activeId = $derived(editor.active?.id)
  const anyFetching = $derived(Object.keys(git.fetching).length > 0)
  const busy = $derived(git.loading || Object.keys(compare.loading).length > 0)

  async function fetchRepos(repos: RepoStatus[]) {
    const errors = await Promise.all(repos.map((r) => git.fetch(r.repoId)))
    const failed = errors.filter(Boolean).length
    nav.say(failed ? `Fetch failed${repos.length > 1 ? ` for ${failed} of ${repos.length} repositories` : ''}` : 'Fetched')
    void compare.refresh(repos.map((r) => r.repoId))
  }

  function refresh() {
    void git.refresh().then(() => compare.refresh())
  }
</script>

<div class="panel">
  <header class="panel-head">
    <span class="section-title">Changes</span>
    <div class="actions">
      {#if git.repos.length > 0}
        <button class="icon-btn" class:spin={anyFetching} disabled={anyFetching} title="Fetch: download new commits from the remote. Updates origin/* only; your files and branches aren't touched." onclick={() => fetchRepos(git.repos)}><Icon name="fetch" size={15} /></button>
      {/if}
      <button class="icon-btn" class:spin={busy && !anyFetching} title="Refresh" onclick={refresh}><Icon name="refresh" size={15} /></button>
    </div>
  </header>

  {#if git.repos.length > 0}
    <div class="modes">
      <div class="segmented" role="tablist" aria-label="What to show">
        <button class="seg" role="tab" aria-selected={compare.mode === 'uncommitted'} class:on={compare.mode === 'uncommitted'} onclick={() => compare.setMode('uncommitted')} title="Staged and unstaged changes">Uncommitted</button>
        <button class="seg" role="tab" aria-selected={compare.mode === 'branch'} class:on={compare.mode === 'branch'} onclick={() => compare.setMode('branch')} title="Everything this branch changed since it split off from another branch">Branch</button>
      </div>
      {#if compare.mode === 'branch'}
        <label class="check" title="Off: compare only what's committed on this branch">
          <input type="checkbox" checked={compare.uncommitted} onchange={(e) => compare.setUncommitted(e.currentTarget.checked)} />
          Include uncommitted changes
        </label>
      {/if}
    </div>
  {/if}

  {#if git.repos.length === 0}
    <div class="empty-note">
      {#if git.loading}Loading…{:else}None of this workspace's folders are in a git repository.{/if}
    </div>
  {:else}
    <div class="body list-focus">
      <VirtualList items={rows} rowHeight={28} label="Changes">
        {#snippet row(r: Row)}
          {#if r.kind === 'repo'}
            <div class="repo" title={r.repo.top}>
              <button class="fold" aria-expanded={!r.collapsed} title="{r.collapsed ? 'Expand' : 'Collapse'} {r.repo.name} (⌥-click for all)" onclick={(e) => toggleRepo(e, r.repo)}>
                <span class="chev"><Icon name={r.collapsed ? 'chevronRight' : 'chevronDown'} size={11} /></span>
                <Icon name="git" size={14} />
                <span class="ellipsis">{r.repo.name}</span>
                <span class="branch faint ellipsis">{r.repo.branch}{#if r.repo.ahead} ↑{r.repo.ahead}{/if}{#if r.repo.behind} ↓{r.repo.behind}{/if}</span>
              </button>
              <button class="icon-btn row-fetch" class:spin={git.fetching[r.repo.repoId]} disabled={git.fetching[r.repo.repoId]} title="Fetch {r.repo.name}" onclick={() => fetchRepos([r.repo])}><Icon name="fetch" size={13} /></button>
              {#if r.collapsed && r.count !== null}<span class="count">{r.count}</span>{/if}
            </div>
          {:else if r.kind === 'group'}
            <button class="group" onclick={() => (collapsed[r.key] = !collapsed[r.key])}>
              <Icon name={r.collapsed ? 'chevronRight' : 'chevronDown'} size={11} />
              <span>{r.label}</span>
              <span class="count">{r.count}</span>
            </button>
          {:else if r.kind === 'base'}
            <div class="base">
              <span class="faint">Compared with</span>
              <button class="pick" title="Choose the branch to compare with" onclick={() => (layout.basePicker = r.repoId)}>
                <span class="ellipsis">{shortRef(r.base) || 'choose a branch'}</span>
                <Icon name="chevronDown" size={10} />
              </button>
              {#if r.count !== null}<span class="count">{r.count}</span>{/if}
            </div>
          {:else if r.kind === 'file'}
            {@const id = diffId(r.repoId, r.change.path, r.spec)}
            <div
              class="row file"
              class:selected={activeId === id}
              title={r.change.oldPath ? `${r.change.oldPath} → ${r.change.path}` : r.change.path}
              onclick={() => editor.openDiff(r.repoId, r.change, r.spec)}
              role="button"
              tabindex="-1"
              onkeydown={() => {}}
            >
              <FileIcon name={r.change.path} size={16} />
              <span class="name ellipsis st-{r.change.status}" class:deleted={r.change.status === 'D'}>{basename(r.change.path)}</span>
              <span class="dir faint ellipsis">{dirname(r.change.path)}</span>
              <span class="letter st-{r.change.status}">{r.change.status === '?' ? 'U' : r.change.status}</span>
            </div>
          {:else}
            <div class="note faint ellipsis" class:error={r.error} title={r.text}>{r.text}</div>
          {/if}
        {/snippet}
      </VirtualList>
    </div>
    {#if nonGitRoots.length > 0}
      <div class="footer faint">Not in git: {nonGitRoots.map((r) => r.label).join(', ')}</div>
    {/if}
  {/if}
</div>

<style>
  .panel { display: flex; flex-direction: column; height: 100%; }
  .panel-head { display: flex; align-items: center; justify-content: space-between; padding: 0 10px 0 18px; height: 30px; flex-shrink: 0; }
  .actions { display: flex; }
  .body { flex: 1; min-height: 0; }
  .modes { display: flex; flex-direction: column; gap: 8px; padding: 2px 10px 8px; flex-shrink: 0; }
  .segmented { display: flex; padding: 2px; gap: 2px; background: rgba(0, 0, 0, 0.22); border-radius: 6px; box-shadow: inset 0 0 0 0.5px rgba(255, 255, 255, 0.06); }
  .seg { flex: 1; height: 24px; border-radius: 4px; font-size: 11px; color: var(--text-muted); }
  .seg.on { color: var(--text); background: rgba(255, 255, 255, 0.16); box-shadow: 0 0.5px 1px rgba(0, 0, 0, 0.35); }
  .check { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--text-muted); padding-left: 2px; }
  .check input { accent-color: var(--accent); margin: 0; }
  .repo { display: flex; align-items: center; gap: 4px; height: 28px; padding: 0 10px 0 10px; font-weight: 600; color: var(--text); }
  .repo :global(svg) { color: var(--text-muted); }
  .repo .count { margin-left: 4px; }
  .fold { display: flex; align-items: center; gap: 6px; flex: 1; min-width: 0; height: 24px; padding: 0 4px; border-radius: 5px; font-weight: 600; text-align: left; white-space: nowrap; }
  .fold:hover { background: var(--bg-hover); }
  .chev { display: inline-flex; width: 11px; flex-shrink: 0; }
  .branch { font-weight: 400; font-size: 11px; margin-left: auto; }
  .row-fetch { width: 20px; height: 20px; visibility: hidden; }
  .repo:hover .row-fetch, .row-fetch.spin { visibility: visible; }
  .group { display: flex; align-items: center; gap: 6px; width: calc(100% - 16px); height: 28px; margin: 0 8px; padding: 0 6px; font-size: 11px; font-weight: 600; color: var(--text-muted); }
  .group :global(svg) { color: var(--text-faint); }
  .count { margin-left: auto; font-size: 11px; color: var(--text-faint); font-weight: 400; }
  .base { display: flex; align-items: center; gap: 4px; height: 28px; padding: 0 16px; font-size: 11px; }
  .pick { display: inline-flex; align-items: center; gap: 3px; min-width: 0; padding: 1px 6px; border-radius: 4px; font-weight: 600; color: var(--text); }
  .pick:hover { background: var(--bg-hover); }
  .pick :global(svg) { color: var(--text-faint); flex-shrink: 0; }
  .file { padding-left: 20px; }
  .name { flex-shrink: 1; max-width: 60%; }
  .name.deleted { text-decoration: line-through; }
  .dir { flex: 1; font-size: 11px; min-width: 0; }
  .letter { font-weight: 700; font-size: 10px; width: 14px; text-align: center; }
  .note { height: 28px; line-height: 28px; padding: 0 30px; font-style: italic; }
  .note.error { color: var(--deleted); font-style: normal; }
  .footer { padding: 6px 16px; font-size: 11px; }
  .spin :global(svg) { animation: spin 0.8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
