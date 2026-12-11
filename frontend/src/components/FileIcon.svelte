<!--
  FileIcon: a file-type icon in the style of VS Code's default theme (Seti),
  chosen from the file name by lib/seti.ts. The SVGs are bundled with the app
  (not user content), so rendering them with {@html} is safe.
-->
<script lang="ts">
  import { setiIcon } from '../lib/seti'

  let { name, size = 18 }: { name: string; size?: number } = $props()
  const icon = $derived(setiIcon(name))
</script>

<span class="file-icon" style="color: {icon.color}; width: {size}px; height: {size}px">
  {@html icon.svg}
</span>

<style>
  .file-icon { display: inline-flex; flex-shrink: 0; align-items: center; justify-content: center; }
  .file-icon :global(svg) { width: 100%; height: 100%; fill: currentColor; }
</style>
