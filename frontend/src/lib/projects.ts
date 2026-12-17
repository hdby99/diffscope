// Projects: the unit go-to-definition works in. A project is the git checkout
// a file is in (each worktree is a checkout of its own), else the workspace
// folder it's in. One workspace folder can hold several projects, e.g. a
// folder with seven worktrees of one repository.
import { workspace } from '../stores/workspace.svelte'
import { git } from '../stores/git.svelte'
import type { RepoStatus } from './api'

export type Project = {
  /** Absolute folder path; also the project's identity. */
  key: string
  rootId: string
  /** The folder relative to its workspace folder ("" for all of it). */
  dir: string
  /** The repository's shared git folder, if it's a git checkout. Worktrees of
   *  one repository share it. */
  commonDir: string
}

/** The checkout around an absolute file path: the deepest repository top. */
function repoAround(file: string): RepoStatus | undefined {
  let best: RepoStatus | undefined
  for (const r of git.repos) {
    if (r.top && file.startsWith(r.top + '/') && r.top.length > (best?.top.length ?? 0)) best = r
  }
  return best
}

/** The project a file belongs to. */
export function projectOf(rootId: string, path: string): Project {
  const root = workspace.rootsById.get(rootId)
  if (!root) return { key: rootId, rootId, dir: '', commonDir: '' }
  const repo = repoAround(`${root.path}/${path}`)
  // A repository around the workspace folder still counts as that folder.
  if (repo && repo.top.length > root.path.length) {
    return { key: repo.top, rootId, dir: repo.top.slice(root.path.length + 1), commonDir: repo.commonDir ?? '' }
  }
  return { key: root.path, rootId, dir: '', commonDir: repo?.commonDir ?? '' }
}

/** Two different checkouts of the same repository (worktrees). Definitions
 *  are never taken from a sibling worktree: it holds a copy of the same code. */
export function siblingWorktrees(a: Project, b: Project): boolean {
  return a.key !== b.key && !!a.commonDir && a.commonDir === b.commonDir
}
