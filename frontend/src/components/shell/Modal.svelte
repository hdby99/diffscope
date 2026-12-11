<!-- A simple overlay dialog anchored near the top of the window. Esc or clicking outside closes it. -->
<script lang="ts">
  import type { Snippet } from 'svelte'
  let { onclose, width = 560, children }: { onclose: () => void; width?: number; children: Snippet } = $props()
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && onclose()} />

<div class="backdrop" role="presentation" onmousedown={(e) => e.target === e.currentTarget && onclose()}>
  <div class="dialog" style="width: min({width}px, 92vw)" role="dialog" aria-modal="true">
    {@render children()}
  </div>
</div>

<style>
  /* Like Spotlight: no dimming, a frosted rounded panel floating near the top. */
  .backdrop { position: fixed; inset: 0; z-index: 50; display: flex; justify-content: center; align-items: flex-start; padding-top: 14vh; }
  .dialog {
    background: rgba(40, 40, 44, 0.78);
    -webkit-backdrop-filter: blur(40px) saturate(180%);
    backdrop-filter: blur(40px) saturate(180%);
    border-radius: 12px;
    box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.8), inset 0 0 0 0.5px rgba(255, 255, 255, 0.14), 0 24px 70px rgba(0, 0, 0, 0.55);
    max-height: 66vh; display: flex; flex-direction: column; overflow: hidden;
  }
</style>
