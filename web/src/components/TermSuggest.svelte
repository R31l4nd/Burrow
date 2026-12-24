<script lang="ts">
  import type { Suggestion } from '../lib/complete/engine.js';
  import { t } from '../lib/i18n/index.svelte.js';
  import { scrollCue } from '../lib/scrollcue.js';
  import Icon from './Icon.svelte';

  // The row of suggestions under a terminal, and "ask the AI" for a line that starts with #. What they
  // are and where a picked one goes is TermView's.
  let {
    suggestions,
    aiLine,
    font,
    height,
    onpick,
    onforget,
    onai,
  }: {
    suggestions: Suggestion[];
    aiLine: string | null;
    /** The terminal's font size, and the height of the text box's one line. */
    font: number;
    height: number;
    onpick: (s: Suggestion) => void;
    /** A history suggestion held down (or right-clicked); null: they cannot be forgotten. */
    onforget: ((s: Suggestion) => void) | null;
    onai: () => void;
  } = $props();

  let chipTimer: ReturnType<typeof setTimeout> | null = null;
  let chipHeld = false;
  function chipDown(s: Suggestion) {
    chipHeld = false;
    if (!onforget || s.kind !== 'history') return;
    chipTimer = setTimeout(() => {
      chipHeld = true;
      onforget(s);
    }, 600);
  }
  function chipUp() {
    if (chipTimer) clearTimeout(chipTimer);
    chipTimer = null;
  }

  function pick(s: Suggestion) {
    // The click that ends a hold picks nothing.
    if (chipHeld) return void (chipHeld = false);
    onpick(s);
  }
</script>

<!-- In the terminal's own font size, as tall as the text box: larger and brighter than the
     terminal, the row took much of its room (report c02b7a). -->
<div use:scrollCue class="suggest" class:idle={!suggestions.length && aiLine === null} role="listbox" aria-label={t('term.suggestions')} data-testid="suggestions" style:--chip-font="{font}px" style:--chip-h="{height}px">
  {#if aiLine !== null}
    <button class="chip-btn ai" role="option" aria-selected="false" onpointerdown={(e) => e.preventDefault()} onclick={onai}
      ><Icon name="sparkle" size={14} /> {t('ai.askChip')}</button
    >
  {/if}
  {#each suggestions as s (s.kind + s.label + s.insert)}
    <button
      class="chip-btn {s.kind}"
      role="option"
      aria-selected="false"
      title={s.kind === 'history' && onforget ? t('term.historyChip', { command: s.label }) : (s.description ?? s.label)}
      data-testid={s.kind === 'history' ? 'history-chip' : undefined}
      onpointerdown={(e) => (e.preventDefault(), chipDown(s))}
      onpointerup={chipUp}
      onpointerleave={chipUp}
      oncontextmenu={(e) => {
        if (s.kind !== 'history' || !onforget) return;
        e.preventDefault();
        chipUp();
        onforget(s);
      }}
      onclick={() => pick(s)}>{s.label}</button
    >
  {/each}
</div>

<style>
  .suggest {
    display: flex;
    gap: 6px;
    padding: 4px;
    overflow-x: auto;
    scrollbar-width: none;
    background: var(--bg-raised);
    border-top: 1px solid var(--border);
  }
  /* Nothing to offer: the same height, so the terminal keeps its rows. */
  .suggest.idle {
    min-height: calc(var(--chip-h, 36px) + 8px + 1px);
    /* Empty: part of the terminal, not a white band under it. */
    background: var(--bg-sunken);
    border-top-color: transparent;
  }
  .chip-btn {
    flex: none;
    max-width: 70vw;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    box-sizing: border-box;
    padding: 0 10px;
    height: var(--chip-h, 36px);
    border-radius: 5px;
    border: 1px solid var(--border);
    background: var(--bg-sunken);
    color: var(--text-dim);
    font: var(--chip-font, 0.85rem) var(--mono);
    cursor: pointer;
    touch-action: manipulation;
  }
  @media (hover: hover) {
    .chip-btn:hover {
      color: var(--text);
    }
  }
  .chip-btn.history,
  .chip-btn.snippet {
    border-color: color-mix(in srgb, var(--accent) 25%, var(--border));
  }
  .chip-btn.option {
    color: var(--text-dim);
  }
  .chip-btn.ai {
    background: var(--accent);
    color: var(--accent-text);
    border-color: var(--accent);
    font-family: var(--font);
    font-weight: 600;
  }
</style>
