import { env } from './env'
export const git = {
  loaded: true,
  get repos() {
    return env.repos.map((r, i) => ({ repoId: `g${i}`, name: r.top, top: r.top, commonDir: r.commonDir, rootIds: [] }))
  },
  async refresh() {
    return []
  },
}
