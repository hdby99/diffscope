<!--
  Changes panel: uncommitted changes grouped by repository, then
  "Staged Changes" and "Changes" (unstaged). Click a file to open its
  side-by-side diff. Folders outside git don't appear here.
-->
<script lang="ts">
  import VirtualList from '../VirtualList.svelte'
  import Icon from '../Icon.svelte'
  import FileIcon from '../FileIcon.svelte'
  import { git } from '../../stores/git.svelte'
  import { editor } from '../../stores/editor.svelte'
  import { workspace } from '../../stores/workspace.svelte'
  import { basename, dirname } from '../../lib/codemirror'
  import type { FileChange, RepoStatus } from '../../lib/api'

  type Row =
    | { kind: 'repo'; key: string; repo: RepoStatus }
    | { kind: 'group'; key: string; label: string; count: number; collapsed: boolean }
    | { kind: 'file'; key: string; repoId: string; change: FileChange; mode: 'staged' | 'unstaged' }
    | { kind: 'note'; key: string; text: string }

  let collapsed = $state<Record<string, boolean>>({})

  const rows = $derived.by(() => {
    const out: Row[] = []
    const many = git.repos.length > 1
    for (const repo of git.repos) {
      if (many) out.push({ kind: 'repo', key: 'r:' + repo.repoId, repo })
      if (repo.error) {
        out.push({ kind: 'note', key: 'e:' + repo.repoId, text: repo.error })
        continue
      }
      const groups: [string, 'staged' | 'unstaged', FileChange[]][] = [
        ['Staged Changes', 'staged', repo.staged ?? []],
        ['Changes', 'unstaged', repo.unstaged ?? []],
      ]
      for (const [label, mode, list] of groups) {
        if (list.length === 0) continue
        const gkey = `g:${repo.repoId}:${mode}`
        out.push({ kind: 'group', key: gkey, label, count: list.length, collapsed: !!collapsed[gkey] })
        if (!collapsed[gkey]) for (const c of list) out.push({ kind: 'file', key: `${gkey}:${c.path}`, repoId: repo.repoId, change: c, mode })
      }
      if (!repo.staged?.length && !repo.unstaged?.length) out.push({ kind: 'note', key: 'n:' + repo.repoId, text: 'No changes' })
      if (repo.truncated) out.push({ kind: 'note', key: 't:' + repo.repoId, text: 'Showing the first 5,000 files.' })
    }
    return out
  })

  const nonGitRoots = $derived((workspace.current?.roots ?? []).filter((r) => !r.missing && !r.repoId && !git.repos.some((repo) => repo.rootIds?.includes(r.id))))
  const activeId = $derived(editor.active?.id)
</script>

<div class="panel">
  <header class="panel-head">
    <span class="section-title">Changes</span>
    <div class="actions">
      <button class="icon-btn" class:spin={git.loading} title="Refresh" onclick={() => git.refresh()}><Icon name="refresh" size={15} /></button>
    </div>
  </header>

  {#if git.repos.length === 0}
    <div class="empty-note">
      {#if git.loading}Loading…{:else}None of this workspace's folders are in a git repository.{/if}
    </div>
  {:else}
    <div class="body list-focus">
      <VirtualList items={rows} rowHeight={24} label="Changes">
        {#snippet row(r: Row)}
          {#if r.kind === 'repo'}
            <div class="repo" title={r.repo.top}>
              <Icon name="git" size={14} />
              <span class="ellipsis">{r.repo.name}</span>
              <span class="branch faint ellipsis">{r.repo.branch}{#if r.repo.ahead} ↑{r.repo.ahead}{/if}{#if r.repo.behind} ↓{r.repo.behind}{/if}</span>
            </div>
          {:else if r.kind === 'group'}
            <button class="group" onclick={() => (collapsed[r.key] = !collapsed[r.key])}>
              <Icon name={r.collapsed ? 'chevronRight' : 'chevronDown'} size={11} />
              <span>{r.label}</span>
              <span class="count">{r.count}</span>
            </button>
          {:else if r.kind === 'file'}
            {@const id = `d:${r.mode}:${r.repoId}:${r.change.path}`}
            <div
              class="row file"
              class:selected={activeId === id}
              title={r.change.oldPath ? `${r.change.oldPath} → ${r.change.path}` : r.change.path}
              onclick={() => editor.openDiff(r.repoId, r.change, r.mode)}
              ondblclick={() => editor.openDiff(r.repoId, r.change, r.mode, false)}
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
            <div class="note faint">{r.text}</div>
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
  .panel-head { display: flex; align-items: center; justify-content: space-between; padding: 0 8px 0 16px; height: 26px; flex-shrink: 0; }
  .body { flex: 1; min-height: 0; }
  .repo { display: flex; align-items: center; gap: 6px; height: 24px; padding: 0 16px; font-weight: 600; color: var(--text); }
  .repo :global(svg) { color: var(--text-muted); }
  .branch { font-weight: 400; font-size: 11px; margin-left: auto; }
  .group { display: flex; align-items: center; gap: 4px; width: calc(100% - 16px); height: 24px; margin: 0 8px; padding: 0 6px; font-size: 11px; font-weight: 600; color: var(--text-muted); }
  .group :global(svg) { color: var(--text-faint); }
  .file { padding-left: 18px; }
  .name { flex-shrink: 1; max-width: 60%; }
  .name.deleted { text-decoration: line-through; }
  .dir { flex: 1; font-size: 11px; min-width: 0; }
  .letter { font-weight: 700; font-size: 10px; width: 14px; text-align: center; }
  .note { height: 24px; line-height: 24px; padding: 0 30px; font-style: italic; }
  .footer { padding: 6px 16px; font-size: 11px; }
  .spin :global(svg) { animation: spin 0.8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
