// Git store: staged and unstaged changes for every repository in the workspace.
import { GitService, errorText, fileKey, type RepoStatus } from '../lib/api'

class GitStore {
  repos = $state.raw<RepoStatus[]>([])
  loading = $state(false)
  error = $state('')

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

  repoById(id: string) {
    return this.repos.find((r) => r.repoId === id)
  }

  /** Reload all repositories, or only the given ones. */
  async refresh(repoIds?: string[]) {
    this.loading = true
    try {
      if (!repoIds || repoIds.length === 0 || this.repos.length === 0) {
        this.repos = (await GitService.Status()) ?? []
      } else {
        const fresh = await Promise.all(repoIds.map((id) => GitService.RepoStatus(id).catch(() => null)))
        const byId = new Map(fresh.filter((r): r is RepoStatus => !!r).map((r) => [r.repoId, r]))
        this.repos = this.repos.map((r) => byId.get(r.repoId) ?? r)
      }
      this.error = ''
    } catch (e) {
      this.error = errorText(e)
    } finally {
      this.loading = false
    }
  }

  clear() {
    this.repos = []
  }
}

export const git = new GitStore()
