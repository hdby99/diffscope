// Keyboard helpers. On macOS shortcuts use Cmd (⌘); elsewhere Ctrl.
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

/** True if the platform's main modifier (Cmd on Mac, Ctrl elsewhere) is held. */
export const mod = (e: KeyboardEvent | MouseEvent) => (isMac ? e.metaKey : e.ctrlKey)

/** Shortcut label for display, e.g. key('⇧F') -> "⌘⇧F" or "Ctrl+Shift+F". */
export function key(k: string): string {
  if (isMac) return '⌘' + k
  return 'Ctrl+' + k.replace('⇧', 'Shift+')
}
