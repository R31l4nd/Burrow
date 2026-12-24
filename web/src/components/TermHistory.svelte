<script lang="ts">
  import { t } from '../lib/i18n/index.svelte.js';
  import type { HistoryLayer } from '../lib/termlayer.svelte.js';
  import Icon from './Icon.svelte';

  // The history layer on the screen (lib/termlayer.svelte.ts): the session's lines over the terminal,
  // scrolled by the device itself. There while the layer has its lines.
  let {
    layer,
    wrap,
    kept,
    typing,
    onlive,
  }: {
    layer: HistoryLayer;
    /** The box the terminal is in. */
    wrap: HTMLElement | undefined;
    /** The terminal's rows are kept while the keyboard is up: that box scrolls. */
    kept: boolean;
    /** The keyboard is the terminal's: its keys go to the session, which closes the layer. */
    typing: () => boolean;
    /** Back to the live screen, where typing goes. */
    onlive: () => void;
  } = $props();

  const CHUNK = 200;
  const now = $derived(layer.now);
  const chunks = $derived(now?.lines ? Array.from({ length: Math.ceil(now.lines.length / CHUNK) }, (_, i) => now.lines!.slice(i * CHUNK, (i + 1) * CHUNK)) : []);

  // The part of the box in sight while the rows are kept (the keyboard up): the
  // box scrolls, and a layer at its top lay above the screen with the live
  // terminal in sight under it (seen on the Android emulator, 2.19.0).
  let view = $state<{ top: number; height: number } | null>(null);
  $effect(() => {
    const w = wrap;
    if (!kept || !w) return void (view = null);
    const place = () => (view = { top: w.scrollTop, height: w.clientHeight });
    place();
    const ro = new ResizeObserver(place);
    ro.observe(w);
    w.addEventListener('scroll', place, { passive: true });
    return () => {
      ro.disconnect();
      w.removeEventListener('scroll', place);
    };
  });

  // A key while the history is open (on a computer, after selecting in it): back to the live screen, where typing goes.
  function key(e: KeyboardEvent) {
    if (typing() || e.ctrlKey || e.metaKey || ['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
    onlive();
  }
</script>

<svelte:window onkeydown={key} />

{#if now?.lines}
  <!-- Over the part of the terminal in sight: with the keyboard up the box holds more rows and is scrolled to the cursor. -->
  <div class="layer" style:top={view ? `${view.top}px` : null} style:height={view ? `${view.height}px` : null} style:bottom={view ? 'auto' : null}>
    <!-- The session's lines (ansiLines escapes the text first).
         Focusable: a box that scrolls must be reachable by the keyboard too (axe scrollable-region-focusable). -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div
      class="backlog"
      bind:this={layer.box}
      onscroll={() => layer.atBottom()}
      role="log"
      aria-label={t('term.history')}
      tabindex="0"
      style:font-size="{now.size}px"
      style:line-height="{now.cell}px"
      data-testid="term-history"
      data-private
    >
      {#each chunks as chunk, i (i)}
        <div class="chunk" style:contain-intrinsic-size="auto {chunk.length * now.cell}px">
          {#each chunk as line, j (j)}
            <!-- eslint-disable-next-line svelte/no-at-html-tags -- ansiLines escapes the text first -->
            <div class="line">{@html line || ' '}</div>
          {/each}
        </div>
      {/each}
    </div>
    <button class="btn small live" class:newer={now.newer} onclick={onlive} data-testid="term-history-live"><Icon name="arrow-down" size={16} /> {t('term.backToLive')}</button>
  </div>
{/if}

<style>
  /* The history layer: over the terminal, the same letters and rows, scrolled by the device. */
  .layer {
    position: absolute;
    inset: 0;
    z-index: 4;
  }
  .backlog {
    position: absolute;
    inset: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    touch-action: pan-y;
    padding: 4px;
    background: var(--bg-sunken);
    color: var(--text);
    font-family: var(--mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
    -webkit-user-select: text;
  }
  .backlog .chunk {
    content-visibility: auto;
  }
  .backlog .line {
    min-height: 1lh;
  }
  .live {
    position: absolute;
    right: 12px;
    bottom: 12px;
    /* Its own width, not a phone's full-width button. */
    width: auto;
    max-width: calc(100% - 24px);
    z-index: 5;
    box-shadow: var(--shadow);
  }
  /* Output came since the history was fetched. */
  .live.newer {
    border-color: var(--accent);
  }
</style>
