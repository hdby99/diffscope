<!--
  Terminal panel: a tab per open terminal, and the one that's showing. The
  terminals themselves live in the terminals store and keep running while the
  panel is hidden.
-->
<script lang="ts">
  import { untrack } from 'svelte'
  import Icon from '../Icon.svelte'
  import { terminals, type Term } from '../../stores/terminals.svelte'
  import { isMac, key } from '../../lib/keys'

  let host: HTMLElement | undefined = $state()
  let query = $state('')
  let missing = $state(false) // nothing matches the search
  const active = $derived(terminals.active)
  // Cmd on a Mac; elsewhere Ctrl+Shift, as Ctrl alone belongs to the shell.
  const k = (c: string) => (isMac ? key(c) : key('⇧' + c))

  // Put the active terminal on the page.
  $effect(() => {
    const t = active
    const h = host
    if (t && h) untrack(() => t.show(h))
  })

  $effect(() => {
    void terminals.focusRequest
    // Not while asking about closing: the next key press would go to the program.
    if (host && active) untrack(() => !terminals.closing && active.xterm.focus())
  })

  // Fit the number of columns and rows to the panel.
  $effect(() => {
    if (!host) return
    let frame = 0
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => terminals.active?.fit())
    })
    ro.observe(host)
    return () => {
      cancelAnimationFrame(frame)
      ro.disconnect()
    }
  })

  // Dragging the top edge resizes the panel.
  function startResize(e: PointerEvent) {
    const startY = e.clientY
    const startH = terminals.height
    const max = Math.max(120, window.innerHeight - 200)
    const move = (ev: PointerEvent) => (terminals.height = Math.max(90, Math.min(max, startH + startY - ev.clientY)))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.style.cursor = ''
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    document.body.style.cursor = 'row-resize'
  }

  function find(back = false, incremental = false) {
    const found = back ? active?.search.findPrevious(query) : active?.search.findNext(query, { incremental })
    missing = !!query && !found
  }
  function stopFinding() {
    terminals.finding = false
    active?.search.clearDecorations()
    active?.xterm.focus()
  }
  function onFindKey(e: KeyboardEvent) {
    if (e.key === 'Enter') find(!e.shiftKey) // the newest output is at the bottom, so go up
    else if (e.key === 'Escape') stopFinding()
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  function keep() {
    terminals.closing = null
    active?.xterm.focus()
  }

  const reveal = (el: HTMLElement, on: boolean) => {
    const show = (yes: boolean) => yes && el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    show(on)
    return { update: show }
  }
  const focus = (el: HTMLElement) => {
    el.focus()
    if (el instanceof HTMLInputElement) el.select()
  }
  const tip = (t: Term, i: number) => [t.dir, t.title, i < 9 && isMac ? `⌘${i + 1} while in the terminal` : ''].filter(Boolean).join('\n')
</script>

<section class="terminal-panel" aria-label="Terminal" style="height: {terminals.height}px">
  <div class="resizer" role="separator" aria-orientation="horizontal" onpointerdown={startResize}></div>
  <header>
    <div class="tabs" role="tablist">
      {#each terminals.list as t, i (t.key)}
        <div class="tab" class:active={t === active} use:reveal={t === active}>
          <button
            class="label"
            role="tab"
            aria-selected={t === active}
            title={tip(t, i)}
            onclick={() => terminals.activate(t)}
            onauxclick={(e) => e.button === 1 && terminals.close(t)}
          >
            <Icon name="terminal" size={13} />
            <span class="ellipsis">{t.name}</span>
            {#if t.unread}<span class="unread" title="New output"></span>{/if}
          </button>
          <button class="icon-btn close" title="Close terminal ({k('W')})" onclick={() => terminals.close(t)}><Icon name="x" size={11} /></button>
        </div>
      {/each}
    </div>
    <button class="icon-btn" title="New terminal ({k('T')})" onclick={() => terminals.open()}><Icon name="plus" size={14} /></button>
    <div class="spacer"></div>
    {#if terminals.finding}
      <input class="find" class:missing bind:value={query} use:focus placeholder="Find" spellcheck="false" oninput={() => find(false, true)} onkeydown={onFindKey} />
      <button class="icon-btn" title="Previous match (Enter)" onclick={() => find(true)}><Icon name="up" size={13} /></button>
      <button class="icon-btn" title="Next match (⇧Enter)" onclick={() => find()}><Icon name="down" size={13} /></button>
      <button class="icon-btn" title="Close find (Esc)" onclick={stopFinding}><Icon name="x" size={12} /></button>
    {:else}
      <button class="icon-btn" title="Find in terminal ({k('F')})" onclick={() => (terminals.finding = true)}><Icon name="search" size={13} /></button>
    {/if}
    <button class="icon-btn" title="Hide the panel; terminals keep running (⌃`)" onclick={() => terminals.hide()}><Icon name="chevronDown" size={14} /></button>
  </header>
  {#if terminals.closing}
    {@const t = terminals.closing}
    <div class="confirm" role="alertdialog" aria-label="Close terminal">
      <span>Something is still running in <b>{t.name}</b>. Closing the terminal ends it.</span>
      <button class="btn" onclick={() => terminals.remove(t)}>Close Anyway</button>
      <button class="btn primary" use:focus onclick={keep} onkeydown={(e) => e.key === 'Escape' && keep()}>Keep</button>
    </div>
  {/if}
  <div class="host" bind:this={host}></div>
</section>

<style>
  .terminal-panel { position: relative; flex-shrink: 0; max-height: calc(100% - 100px); display: flex; flex-direction: column; background: var(--bg); box-shadow: inset 0 0.5px 0 var(--border-strong); }
  .resizer { position: absolute; z-index: 6; inset: -4px 0 auto; height: 8px; cursor: row-resize; }
  header { display: flex; align-items: center; gap: 2px; height: 30px; flex-shrink: 0; padding: 0 8px; background: var(--bg-chrome); }
  .tabs { display: flex; gap: 2px; min-width: 0; overflow-x: auto; scrollbar-width: none; }
  .tabs::-webkit-scrollbar { display: none; }
  .tab { display: flex; align-items: center; flex-shrink: 0; height: 22px; padding-right: 2px; border-radius: 5px; color: var(--text-muted); font-size: 12px; }
  .tab:hover { background: var(--bg-hover); }
  .tab.active { background: var(--bg-selected); color: var(--text); }
  .label { display: flex; align-items: center; gap: 5px; height: 100%; padding: 0 2px 0 7px; max-width: 200px; }
  .close { width: 17px; height: 17px; visibility: hidden; }
  .tab:hover .close, .tab.active .close { visibility: visible; }
  .unread { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); flex-shrink: 0; }
  .spacer { flex: 1; }
  .find { width: 180px; height: 22px; font-size: 12px; }
  .find.missing { color: var(--sys-red); }
  .confirm { display: flex; align-items: center; gap: 8px; padding: 6px 12px; flex-shrink: 0; background: var(--bg-elevated); font-size: 12px; }
  .confirm span { flex: 1; min-width: 0; }
  .confirm .btn { font-size: 12px; }
  .host { flex: 1; min-height: 0; padding: 6px 4px 4px 12px; overflow: hidden; }
  .host :global(.term) { height: 100%; }
</style>
