<!--
  VirtualList: draws only the rows that are visible (plus a few extra).

  A folder with 50,000 files would be 50,000 HTML elements if drawn naively,
  which makes scrolling slow. Instead we make a tall empty container (so the
  scrollbar is the right size) and absolutely-position only the ~40 rows that
  are on screen. All rows have the same height, which makes the maths simple.
-->
<script lang="ts" generics="T">
  import type { Snippet } from 'svelte'

  let {
    items,
    rowHeight = 22,
    overscan = 12,
    row,
    onkeydown,
    label = 'list',
  }: {
    items: T[]
    rowHeight?: number
    overscan?: number
    row: Snippet<[T, number]>
    onkeydown?: (e: KeyboardEvent) => void
    label?: string
  } = $props()

  let viewport: HTMLDivElement
  let scrollTop = $state(0)
  let height = $state(0)

  const start = $derived(Math.max(0, Math.floor(scrollTop / rowHeight) - overscan))
  const end = $derived(Math.min(items.length, Math.ceil((scrollTop + height) / rowHeight) + overscan))
  const visible = $derived(items.slice(start, end))

  /** Scroll just enough to make row i visible. */
  export function scrollToIndex(i: number, center = false) {
    if (!viewport || i < 0) return
    const top = i * rowHeight
    if (center) viewport.scrollTop = top - height / 2 + rowHeight / 2
    else if (top < viewport.scrollTop) viewport.scrollTop = top
    else if (top + rowHeight > viewport.scrollTop + height) viewport.scrollTop = top + rowHeight - height
  }

  export function focus() {
    viewport?.focus()
  }
</script>

<div
  class="viewport"
  bind:this={viewport}
  bind:clientHeight={height}
  onscroll={() => (scrollTop = viewport.scrollTop)}
  tabindex="0"
  role="listbox"
  aria-label={label}
  {onkeydown}
>
  <div class="spacer" style="height: {items.length * rowHeight}px">
    {#each visible as item, k (start + k)}
      <div class="vrow" style="top: {(start + k) * rowHeight}px; height: {rowHeight}px">
        {@render row(item, start + k)}
      </div>
    {/each}
  </div>
</div>

<style>
  .viewport {
    height: 100%;
    overflow: auto;
    outline: none;
  }
  .spacer {
    position: relative;
    min-width: 100%;
  }
  .vrow {
    position: absolute;
    left: 0;
    right: 0;
  }
</style>
