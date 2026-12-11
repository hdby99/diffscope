<!-- Small inline SVG icons (16x16, drawn with strokes in the current text colour). -->
<script lang="ts">
  const paths: Record<string, string> = {
    files: 'M4 2.5h5l3 3v8H4z M9 2.5v3h3',
    search: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9z M10.3 10.3L14 14',
    git: 'M5 3v10 M5 9c0-2.5 6-1.5 6-4.5 M5 3.2a1.3 1.3 0 1 0 0 .1z M5 13a1.3 1.3 0 1 0 0 .1z M11 4.3a1.3 1.3 0 1 0 0 .1z',
    chevronRight: 'M6 4l4 4-4 4',
    chevronDown: 'M4 6l4 4 4-4',
    plus: 'M8 3v10 M3 8h10',
    x: 'M4 4l8 8 M12 4l-8 8',
    collapse: 'M3 4h10 M3 8h6 M3 12h4 M12 7l-2 2 2 2',
    refresh: 'M13 8a5 5 0 1 1-1.5-3.5 M13 3v3h-3',
    eye: 'M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z M8 9.8a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z',
    up: 'M8 13V3 M4 7l4-4 4 4',
    down: 'M8 3v10 M4 9l4 4 4-4',
    filter: 'M2.5 3.5h11l-4.2 5v4l-2.6 1.5V8.5z',
    layers: 'M8 2l6 3.2-6 3.2-6-3.2z M2 8.4l6 3.2 6-3.2 M2 11.2l6 3.2 6-3.2',
    folder: 'M2 4.5h4l1.5 1.5H14v7H2z',
    more: 'M4 8h.01 M8 8h.01 M12 8h.01',
    pencil: 'M10.5 3l2.5 2.5L6 12.5H3.5V10z',
    trash: 'M3 4.5h10 M6 4.5V3h4v1.5 M4.5 4.5l.7 9h5.6l.7-9',
    alert: 'M8 2.5l6 11H2z M8 6.5v3 M8 11.5h.01',
    doc: 'M4.5 2h4.8L12 4.7V14H4.5z M9.2 2v2.8H12',
  }

  // Solid glyphs, drawn with fill instead of stroke (like SF Symbols' ".fill" variants).
  const filled: Record<string, string> = {
    folderFill: 'M1.5 4.2c0-.7.5-1.2 1.2-1.2h3.4l1.4 1.5h5.8c.7 0 1.2.5 1.2 1.2v6.6c0 .7-.5 1.2-1.2 1.2H2.7c-.7 0-1.2-.5-1.2-1.2z',
  }

  let { name, size = 16 }: { name: string; size?: number } = $props()
</script>

{#if filled[name]}
  <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <path d={filled[name]} />
  </svg>
{:else}
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width={name === 'more' ? 2.4 : 1.25} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d={paths[name] ?? ''} />
  </svg>
{/if}
