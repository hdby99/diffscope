<!--
  App: the root component. It
   1. loads the current workspace when the app starts,
   2. listens for backend events (files changed, git changed) and passes
      them on to the right stores,
   3. resets the stores when you switch workspace, and
   4. saves open tabs, scroll positions and sidebar state (debounced) so they
      come back next time.
-->
<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import AppShell from './components/shell/AppShell.svelte'
  import Welcome from './components/shell/Welcome.svelte'
  import WorkspaceSwitcher from './components/shell/WorkspaceSwitcher.svelte'
  import { WorkspaceService, Ev, on, fileKey, type FsChangedEvent, type GitChangedEvent } from './lib/api'
  import { workspace } from './stores/workspace.svelte'
  import { symbols } from './stores/symbols.svelte'
  import { tree } from './stores/tree.svelte'
  import { editor } from './stores/editor.svelte'
  import { git } from './stores/git.svelte'
  import { search } from './stores/search.svelte'
  import { layout, type SidebarTab } from './stores/layout.svelte'
  import { compare } from './stores/compare.svelte'
  import { update } from './stores/update.svelte'
  import { terminals } from './stores/terminals.svelte'
  import UpdateDialog from './components/UpdateDialog.svelte'

  let quickOpenFiles = $state<unknown[] | null>(null)

  onMount(() => {
    void workspace.init()
    search.init()
    void update.start()
    void terminals.init()

    const offFs = on<FsChangedEvent>(Ev.FsChanged, (ev) => {
      tree.onFsChanged(ev)
      symbols.onFsChanged(ev)
      const open = new Set(editor.tabs.map((t) => (t.kind === 'file' ? fileKey(t.rootId, t.path) : '')))
      for (const ch of ev.changes ?? []) for (const f of ch.files ?? []) if (open.has(fileKey(ch.rootId, f))) editor.bumpFile(ch.rootId, f)
      // An open unstaged diff shows the file on disk, which may change while
      // its git status stays the same ("M"); reload just those diffs.
      const edited = new Set((ev.changes ?? []).flatMap((ch) => (ch.files ?? []).map((f) => fileKey(ch.rootId, f))))
      for (const t of editor.tabs) {
        const showsDisk = t.kind === 'diff' && (t.mode === 'unstaged' || (t.mode === 'compare' && t.uncommitted))
        if (showsDisk && edited.has(fileKey(t.change.rootId, t.change.rootPath))) editor.bumpRepo(t.repoId)
      }
      quickOpenFiles = null // file list may be out of date
    })
    const offGit = on<GitChangedEvent>(Ev.GitChanged, async (ev) => {
      // Reload open diffs only for repositories whose status actually
      // changed, so they don't refetch both file versions on every event.
      const changed = await git.refresh(ev.repoIds ?? [])
      // A branch comparison can change too: an edit, a commit, or a fetch
      // moving origin/main.
      const compared = await compare.refresh(ev.repoIds ?? [])
      for (const id of new Set([...changed, ...compared])) editor.bumpRepo(id)
    })
    // Big repos aren't watched everywhere (see WatcherService), so also refresh
    // git status whenever you come back to the window.
    const onFocus = () => {
      if (!workspace.current) return
      void git.refresh().then(() => compare.refresh())
      for (const t of editor.tabs) if (t.kind === 'diff') editor.bumpRepo(t.repoId)
    }
    window.addEventListener('focus', onFocus)
    return () => {
      offFs()
      offGit()
      window.removeEventListener('focus', onFocus)
    }
  })

  // React to the workspace being opened, switched, closed, or its folders changing.
  let lastId: string | undefined
  $effect(() => {
    const ws = workspace.current
    untrack(() => {
      const switched = ws?.id !== lastId
      lastId = ws?.id
      tree.setRoots(ws?.roots ?? [], switched)
      if (ws) void symbols.opened() // re-index definitions for the new set of folders
      else symbols.clear()
      if (switched) {
        editor.restore(ws)
        layout.sidebarTab = (ws?.ui?.sidebarTab as SidebarTab) || 'files'
        layout.sidebarWidth = ws?.ui?.sidebarWidth || 280
        terminals.restore(ws?.ui?.terminalHeight)
        search.reset()
        git.clear()
        compare.restore(ws?.ui)
      } else {
        const roots = ws?.roots ?? []
        editor.pruneRoots(new Set(roots.map((r) => r.id)), new Set(roots.map((r) => r.repoId).filter(Boolean)))
      }
      quickOpenFiles = null
      if (ws) void git.refresh().then(() => compare.refresh())
    })
  })

  // Show the file you're looking at in the tree: expand its folders and select it.
  $effect(() => {
    void editor.activeId
    untrack(() => {
      const t = editor.active
      // Index the project this file is in (if it isn't yet) and show its status.
      if (t?.kind === 'file') void symbols.ensure(t.rootId, t.path)
      if (t?.kind === 'file') void tree.reveal(t.rootId, t.path)
      else if (t?.kind === 'diff' && t.change.rootId && t.change.status !== 'D') void tree.reveal(t.change.rootId, t.change.rootPath)
    })
  })

  // Auto-save the UI state ~0.5 s after it changes (the backend adds its own
  // ~1 s delay before writing to disk).
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let lastSaved = ''
  $effect(() => {
    const ws = workspace.current
    if (!ws) return
    const ui = { sidebarTab: layout.sidebarTab, sidebarWidth: Math.round(layout.sidebarWidth), terminalHeight: Math.round(terminals.height), ...editor.snapshot(), ...compare.snapshot() }
    const json = JSON.stringify(ui)
    if (json === lastSaved) return
    clearTimeout(saveTimer)
    const id = ws.id
    saveTimer = setTimeout(() => {
      if (workspace.current?.id !== id) return // switched meanwhile: don't save into the wrong workspace
      lastSaved = json
      void WorkspaceService.SaveUIState(ui)
    }, 500)
  })
</script>

{#if !workspace.ready}
  <div></div>
{:else if workspace.current}
  <AppShell bind:quickOpenFiles />
{:else}
  <Welcome />
  {#if layout.switcher}<WorkspaceSwitcher />{/if}
{/if}
{#if layout.updateDialog}<UpdateDialog />{/if}
