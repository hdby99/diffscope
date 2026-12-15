// Which CodeMirror language a file is, and loading its grammar. Kept apart
// from codemirror.ts so the indexing worker doesn't pull in the editor.
import type { Extension } from '@codemirror/state'
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'

/** Finds the language for a file name, e.g. "main.go" -> Go. */
export function describeLanguage(filename: string): LanguageDescription | null {
  const found = LanguageDescription.matchFilename(languages, filename)
  if (found) return found
  // No grammar ships for these component formats; they are HTML with
  // embedded <script> and <style>, so the HTML grammar colours them well.
  if (/\.(svelte|vue|astro)$/i.test(filename)) return LanguageDescription.matchFilename(languages, 'x.html')
  return null
}

/**
 * Loads syntax highlighting for a file. Each language's grammar is a separate
 * download that is only fetched the first time a file of that type is opened.
 */
export async function loadLanguage(filename: string): Promise<{ name: string; ext: Extension }> {
  const desc = describeLanguage(filename)
  if (!desc) return { name: 'Plain Text', ext: [] }
  try {
    return { name: desc.name, ext: await desc.load() }
  } catch {
    return { name: desc.name, ext: [] }
  }
}
