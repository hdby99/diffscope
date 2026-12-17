import { env } from './env'
export const workspace = {
  get current() {
    return { id: 'w', name: '', roots: env.roots.map((r) => ({ ...r, label: r.id, missing: false, repoId: '' })) }
  },
  get rootsById() {
    return new Map(this.current.roots.map((r) => [r.id, r]))
  },
}
