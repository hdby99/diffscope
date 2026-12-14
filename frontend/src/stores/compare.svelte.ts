// Compare store: the Changes panel's "Branch" mode. For each repository it
// holds the branch you compare with and the files changed since your branch
// split off from it (see GitService.Compare in services/compare.go).
import { GitService, errorText, type BranchList, type FileChange, type UIState } from '../lib/api'
import { git } from './git.svelte'

export type ChangesMode = 'uncommitted' | 'branch'

export type CompareResult = {
  base: string // full ref name
  uncommitted: boolean
  mergeBase: string
  files: FileChange[]
  truncated: boolean
  error: string
}

/** "refs/remotes/origin/main" -> "origin/main". */
export function shortRef(ref: string | undefined) {
  return (ref ?? '').replace(/^refs\/(heads|remotes|tags)\//, '')
}

class CompareStore {
  mode = $state<ChangesMode>('uncommitted')
  /** Include uncommitted edits and new files (compare with the working copy, not HEAD). */
  uncommitted = $state(true)
  /** Chosen base per repository, keyed by the repository's folder so it survives restarts. */
  bases = $state<Record<string, string>>({})
  branches = $state.raw<Record<string, BranchList>>({})
  results = $state.raw<Record<string, CompareResult>>({})
  loading = $state<Record<string, boolean>>({})

  private generation = 0
  private running = new Map<string, Promise<boolean>>()
  private again = new Set<string>()

  /** The base a repository is compared with: your choice, else the suggested default. */
  baseFor(repoId: string) {
    const top = git.repoById(repoId)?.top
    return (top && this.bases[top]) || this.branches[repoId]?.default || ''
  }

  async loadBranches(repoId: string) {
    const gen = this.generation
    const bl = await GitService.Branches(repoId)
    if (bl && gen === this.generation) this.branches = { ...this.branches, [repoId]: bl }
  }

  /**
   * Recompute the comparison for the given repositories (all if none given),
   * only while Branch mode is on. Resolves with the IDs whose result changed.
   */
  async refresh(repoIds?: string[]): Promise<string[]> {
    if (this.mode !== 'branch') return []
    const ids = repoIds?.length ? repoIds : git.repos.map((r) => r.repoId)
    const changed = await Promise.all(ids.map((id) => this.loadOne(id)))
    return ids.filter((_, i) => changed[i])
  }

  // One run per repository at a time; requests that arrive meanwhile are
  // merged into a single re-run at the end.
  private loadOne(id: string): Promise<boolean> {
    const cur = this.running.get(id)
    if (cur) {
      this.again.add(id)
      return cur
    }
    const run = (async () => {
      let changed = false
      do {
        this.again.delete(id)
        changed = (await this.compute(id)) || changed
      } while (this.again.has(id))
      return changed
    })().finally(() => this.running.delete(id))
    this.running.set(id, run)
    return run
  }

  private async compute(id: string): Promise<boolean> {
    const gen = this.generation
    this.loading = { ...this.loading, [id]: true }
    try {
      // Branches can appear or move (a fetch, a new branch): list them each time.
      await this.loadBranches(id).catch(() => {})
      const base = this.baseFor(id)
      const uncommitted = this.uncommitted
      let next: CompareResult
      if (!base) {
        next = { base: '', uncommitted, mergeBase: '', files: [], truncated: false, error: 'No main branch found. Pick a branch to compare with.' }
      } else {
        try {
          const c = await GitService.Compare(id, base, uncommitted)
          next = { base, uncommitted, mergeBase: c?.mergeBase ?? '', files: c?.files ?? [], truncated: !!c?.truncated, error: '' }
        } catch (e) {
          next = { base, uncommitted, mergeBase: '', files: [], truncated: false, error: errorText(e) }
        }
      }
      if (gen !== this.generation) return false
      if (JSON.stringify(this.results[id]) === JSON.stringify(next)) return false
      this.results = { ...this.results, [id]: next }
      return true
    } finally {
      if (gen === this.generation) {
        const { [id]: _, ...rest } = this.loading
        this.loading = rest
      }
    }
  }

  setMode(mode: ChangesMode) {
    this.mode = mode
    if (mode === 'branch') void this.refresh()
  }

  setUncommitted(v: boolean) {
    this.uncommitted = v
    void this.refresh()
  }

  setBase(repoId: string, ref: string) {
    const top = git.repoById(repoId)?.top
    if (!top) return
    this.bases = { ...this.bases, [top]: ref }
    void this.refresh([repoId])
  }

  /** Load the saved settings of a workspace that was just opened. */
  restore(ui: UIState | null | undefined) {
    this.generation++
    this.mode = ui?.changesMode === 'branch' ? 'branch' : 'uncommitted'
    this.uncommitted = !ui?.compareCommittedOnly
    this.bases = Object.fromEntries(Object.entries(ui?.compareBases ?? {}).filter((e): e is [string, string] => !!e[1]))
    this.branches = {}
    this.results = {}
    this.loading = {}
  }

  /** What gets saved with the workspace. */
  snapshot() {
    return {
      changesMode: this.mode === 'branch' ? 'branch' : '',
      compareBases: this.bases,
      compareCommittedOnly: !this.uncommitted,
    }
  }
}

export const compare = new CompareStore()
