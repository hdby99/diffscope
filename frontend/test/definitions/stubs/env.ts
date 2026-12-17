// What the stubs serve: workspace folders on disk and the repositories in
// them. Tests set it up through harness.ts.
export type StubRoot = { id: string; path: string }
export type StubRepo = { top: string; commonDir: string }

export const env = {
  roots: [] as StubRoot[],
  repos: [] as StubRepo[],
  /** ReadFile calls made, to check lookups stay inside a project. */
  reads: [] as string[],
}
