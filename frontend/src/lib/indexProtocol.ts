// Messages between the symbol index (stores/symbols.svelte.ts) and its worker.
import type { Sym } from './symbols'

export type FileJob = {
  /** The project (lib/projects.ts) the file is indexed for. */
  project: string
  rootId: string
  path: string
  /** Part of a full build, so it counts towards the progress shown. */
  build?: boolean
}

/** Main -> worker: add these files to the queue; with `front`, ahead of the
 *  files already waiting (the project you're looking at goes first). */
export type IndexRequest = { files: FileJob[]; front?: boolean }

/**
 * One file's outcome. Every queued job produces exactly one. A file that was
 * deleted, is binary or too large, or failed to parse comes back with no
 * symbols, which removes any it had before.
 */
export type FileSymbols = FileJob & { syms: Sym[] }

/** Worker -> main. */
export type IndexResponse = { files: FileSymbols[] }
