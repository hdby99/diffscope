<!-- Small inline SVG icons (16x16, drawn with strokes in the current text colour). -->
<script lang="ts">
  const paths: Record<string, string> = {
    files: 'M4 2.5h5l3 3v8H4z M9 2.5v3h3',
    search: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9z M10.3 10.3L14 14',
    git: 'M5 3v10 M5 9c0-2.5 6-1.5 6-4.5 M5 3.2a1.3 1.3 0 1 0 0 .1z M5 13a1.3 1.3 0 1 0 0 .1z M11 4.3a1.3 1.3 0 1 0 0 .1z',
    chevronRight: 'M6 4l4 4-4 4',
    chevronLeft: 'M10 4l-4 4 4 4',
    chevronDown: 'M4 6l4 4 4-4',
    plus: 'M8 3v10 M3 8h10',
    x: 'M4 4l8 8 M12 4l-8 8',
    collapse: 'M3 4h10 M3 8h6 M3 12h4 M12 7l-2 2 2 2',
    refresh: 'M13 8a5 5 0 1 1-1.5-3.5 M13 3v3h-3',
    eye: 'M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z M8 9.8a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z',
    up: 'M8 13V3 M4 7l4-4 4 4',
    down: 'M8 3v10 M4 9l4 4 4-4',
    fetch: 'M8 2.5v7.5 M5 7l3 3 3-3 M3 13h10',
    filter: 'M2.5 3.5h11l-4.2 5v4l-2.6 1.5V8.5z',
    layers: 'M8 2l6 3.2-6 3.2-6-3.2z M2 8.4l6 3.2 6-3.2 M2 11.2l6 3.2 6-3.2',
    folder: 'M2 4.5h4l1.5 1.5H14v7H2z',
    more: 'M4 8h.01 M8 8h.01 M12 8h.01',
    pencil: 'M10.5 3l2.5 2.5L6 12.5H3.5V10z',
    trash: 'M3 4.5h10 M6 4.5V3h4v1.5 M4.5 4.5l.7 9h5.6l.7-9',
    terminal: 'M2.8 3h10.4c.4 0 .8.4.8.8v8.4c0 .4-.4.8-.8.8H2.8c-.4 0-.8-.4-.8-.8V3.8c0-.4.4-.8.8-.8z M4.8 6l2 2-2 2 M8.5 10.2h2.7',
    alert: 'M8 2.5l6 11H2z M8 6.5v3 M8 11.5h.01',
    doc: 'M4.5 2h4.8L12 4.7V14H4.5z M9.2 2v2.8H12',
    // Activity-bar icons in the style of VS Code's
    explorer: 'M5.5 4V1.5h4.8l2.7 2.7v7.3h-2.5 M2.5 4.5h5l2.5 2.5v7H2.5z M7.5 4.5V7H10',
    searchVs: 'M9.75 2.25a4 4 0 1 1 0 8 4 4 0 0 1 0-8z M6.9 9.1L2.25 13.75',
    scm: 'M4.5 1.75a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z M4.5 11.25a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z M11.5 3.25a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z M4.5 4.75v6.5 M11.5 6.25c0 2.6-2.2 3.3-4.6 3.7-1.3.2-2.4.6-2.4 1.3',
  }

  // Solid glyphs, drawn with fill instead of stroke (like SF Symbols' ".fill" variants).
  const filled: Record<string, string> = {
    folderFill: 'M1.5 4.2c0-.7.5-1.2 1.2-1.2h3.4l1.4 1.5h5.8c.7 0 1.2.5 1.2 1.2v6.6c0 .7-.5 1.2-1.2 1.2H2.7c-.7 0-1.2-.5-1.2-1.2z',
  }

  let { name, size = 16, stroke }: { name: string; size?: number; stroke?: number } = $props()
</script>

{#if filled[name]}
  <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <path d={filled[name]} />
  </svg>
{:else}
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width={stroke ?? (name === 'more' ? 2.4 : 1.25)} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d={paths[name] ?? ''} />
  </svg>
{/if}
