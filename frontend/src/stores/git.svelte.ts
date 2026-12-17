// Git store: staged and unstaged changes for every repository in the workspace.
import { GitService, errorText, fileKey, type RepoStatus } from '../lib/api'

class GitStore {
  repos = $state.raw<RepoStatus[]>([])
  loading = $state(false)
  error = $state('')
  /** The repositories have been listed at least once for this workspace. */
  loaded = false

  /** "rootId:path" -> status letter, used to colour files in the tree and tabs. */
  fileStatus = $derived.by(() => {
    const m = new Map<string, string>()
    for (const r of this.repos) {
      for (const c of r.staged ?? []) if (c.rootId) m.set(fileKey(c.rootId, c.rootPath), c.status)
      // Unstaged wins: it's the newest state of the file on disk.
      for (const c of r.unstaged ?? []) if (c.rootId) m.set(fileKey(c.rootId, c.rootPath), c.status)
    }
    return m
  })

  /** Folders that contain changes, so the tree can mark them with a dot. */
  dirsWithChanges = $derived.by(() => {
    const s = new Set<string>()
    for (const key of this.fileStatus.keys()) {
      const i = key.indexOf(':')
      const rootId = key.slice(0, i)
      const parts = key.slice(i + 1).split('/')
      for (let n = 1; n < parts.length; n++) s.add(fileKey(rootId, parts.slice(0, n).join('/')))
    }
    return s
  })

  total = $derived(this.repos.reduce((n, r) => n + (r.staged?.length ?? 0) + (r.unstaged?.length ?? 0), 0))

  /** Repositories with a fetch running, and the last fetch error per repository. */
  fetching = $state<Record<string, boolean>>({})
  fetchErrors = $state<Record<string, string>>({})

  /**
   * Fetch from the repository's remote. The only write the app does: it
   * updates origin/* and never touches files, local branches or the index.
   * Resolves with git's error message, or '' on success.
   */
  async fetch(repoId: string): Promise<string> {
    if (this.fetching[repoId]) return ''
    this.fetching = { ...this.fetching, [repoId]: true }
    const { [repoId]: _, ...others } = this.fetchErrors
    try {
      await GitService.Fetch(repoId)
      this.fetchErrors = others
      await this.refresh([repoId]) // ahead/behind changed
      return ''
    } catch (e) {
      const msg = errorText(e)
      this.fetchErrors = { ...others, [repoId]: msg }
      return msg
    } finally {
      const { [repoId]: _, ...rest } = this.fetching
      this.fetching = rest
    }
  }

  repoById(id: string) {
    return this.repos.find((r) => r.repoId === id)
  }

  // A refresh runs `git status` once per repository. Calls that arrive while
  // one is running are merged into a single follow-up run instead of
  // starting overlapping git processes.
  private running: Promise<string[]> | null = null
  private queued: { want: Set<string> | 'all'; done: Promise<string[]> } | null = null
  // Bumped by clear(), so a refresh that finishes after a workspace switch
  // can't put the old workspace's repositories back.
  private generation = 0

  /**
   * Reload all repositories, or only the given ones. Resolves with the IDs of
   * the repositories whose status actually changed (empty if nothing did).
   */
  refresh(repoIds?: string[]): Promise<string[]> {
    const want: Set<string> | 'all' = !repoIds || repoIds.length === 0 ? 'all' : new Set(repoIds)
    if (!this.running) return this.start(want)
    if (this.queued) {
      const q = this.queued
      if (q.want !== 'all') q.want = want === 'all' ? 'all' : new Set([...q.want, ...want])
      return q.done
    }
    const done = this.running.then(() => {
      const q = this.queued!
      this.queued = null
      return this.start(q.want)
    })
    this.queued = { want, done }
    return done
  }

  private start(want: Set<string> | 'all'): Promise<string[]> {
    const run = this.load(want).finally(() => {
      if (this.running === run) this.running = null
    })
    this.running = run
    return run
  }

  private async load(want: Set<string> | 'all'): Promise<string[]> {
    const gen = this.generation
    this.loading = true
    try {
      let next: RepoStatus[]
      if (want === 'all' || this.repos.length === 0) {
        next = (await GitService.Status()) ?? []
      } else {
        const fresh = await Promise.all([...want].map((id) => GitService.RepoStatus(id).catch(() => null)))
        const byId = new Map(fresh.filter((r): r is RepoStatus => !!r).map((r) => [r.repoId, r]))
        next = this.repos.map((r) => byId.get(r.repoId) ?? r)
      }
      if (gen !== this.generation) return [] // workspace switched meanwhile
      this.error = ''
      this.loaded = true

      // Compare with what we have; keep unchanged objects so nothing that
      // depends on them re-renders, and skip the update entirely if nothing changed.
      const before = new Map(this.repos.map((r) => [r.repoId, r]))
      const changed: string[] = []
      const merged = next.map((r) => {
        const old = before.get(r.repoId)
        if (old && JSON.stringify(old) === JSON.stringify(r)) return old
        changed.push(r.repoId)
        return r
      })
      const removed = this.repos.some((r) => !next.some((n) => n.repoId === r.repoId))
      if (changed.length > 0 || removed || merged.length !== this.repos.length) this.repos = merged
      return changed
    } catch (e) {
      if (gen === this.generation) this.error = errorText(e)
      return []
    } finally {
      this.loading = false
    }
  }

  clear() {
    this.generation++
    this.loaded = false
    this.repos = []
    this.fetchErrors = {}
  }
}

export const git = new GitStore()
