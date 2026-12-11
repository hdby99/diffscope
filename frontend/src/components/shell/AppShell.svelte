<!--
  AppShell: the main window layout (resizable sidebar | editor area, status
  bar at the bottom) and the global keyboard shortcuts.
-->
<script lang="ts">
  import Sidebar from './Sidebar.svelte'
  import StatusBar from './StatusBar.svelte'
  import WorkspaceSwitcher from './WorkspaceSwitcher.svelte'
  import EditorArea from '../editor/EditorArea.svelte'
  import QuickOpen from '../QuickOpen.svelte'
  import { layout } from '../../stores/layout.svelte'
  import { editor } from '../../stores/editor.svelte'
  import { mod } from '../../lib/keys'

  let { quickOpenFiles = $bindable(null) }: { quickOpenFiles?: any } = $props()

  function onkeydown(e: KeyboardEvent) {
    const k = e.key.toLowerCase()
    if (mod(e) && !e.shiftKey && k === 'p') layout.quickOpen = true
    else if (mod(e) && e.shiftKey && k === 'f') layout.showTab('search')
    else if (mod(e) && e.shiftKey && k === 'e') layout.showTab('files')
    else if (mod(e) && e.shiftKey && k === 'g') layout.showTab('changes')
    else if (e.ctrlKey && !e.metaKey && k === 'r') layout.switcher = true
    else if (mod(e) && k === 'w') editor.activeId && editor.close(editor.activeId)
    else if (e.ctrlKey && e.key === 'Tab') editor.cycle(e.shiftKey ? -1 : 1)
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  // Dragging the divider resizes the sidebar.
  function startResize(e: PointerEvent) {
    const startX = e.clientX
    const startW = layout.sidebarWidth
    const move = (ev: PointerEvent) => (layout.sidebarWidth = Math.max(180, Math.min(700, startW + ev.clientX - startX)))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.style.cursor = ''
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    document.body.style.cursor = 'col-resize'
  }
</script>

<svelte:window onkeydowncapture={onkeydown} />

<div class="shell">
  <div class="main" style="grid-template-columns: {layout.sidebarWidth}px 1px 1fr">
    <Sidebar />
    <div class="resizer" role="separator" aria-orientation="vertical" onpointerdown={startResize}></div>
    <section class="editor">
      <EditorArea />
      <StatusBar />
    </section>
  </div>
</div>

{#if layout.quickOpen}<QuickOpen bind:files={quickOpenFiles} />{/if}
{#if layout.switcher}<WorkspaceSwitcher />{/if}

<style>
  .shell { display: flex; flex-direction: column; height: 100%; }
  .main { flex: 1; min-height: 0; display: grid; }
  /* Hairline divider like AppKit's split views, with a wider invisible grab area. */
  .resizer { cursor: col-resize; background: var(--border-strong); position: relative; z-index: 6; }
  .resizer::after { content: ''; position: absolute; inset: 0 -4px; }
  .editor { min-width: 0; min-height: 0; display: flex; flex-direction: column; }
</style>
