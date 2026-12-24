<script lang="ts">
  import { onDestroy } from 'svelte';
  import { t } from '../lib/i18n/index.svelte.js';
  import { scrollCue } from '../lib/scrollcue.js';
  import type { BarKey } from '../lib/terminal.js';
  import Icon from './Icon.svelte';

  // The bar of keys a phone's keyboard lacks, under a terminal.
  let {
    bar,
    ctrl = $bindable(),
    alt = $bindable(),
    fn = $bindable(),
    typedKey,
    onsend,
    onpressed,
    onfocus,
    onunfold,
  }: {
    bar: BarKey[];
    /** Held for the next key: Ctrl, Alt, and volume up (in the app). */
    ctrl: boolean;
    alt: boolean;
    fn: boolean;
    /** What a key becomes with those held, which then let go. */
    typedKey: (d: string) => string;
    onsend: (d: string) => void;
    /** A key was pressed: the keyboard goes back to where it was. */
    onpressed: () => void;
    onfocus: () => void;
    /** Brings the text box back; null: it is not folded away. */
    onunfold: (() => void) | null;
  } = $props();

  // A cursor or delete key of the bar held down goes again and again, as a keyboard's own does:
  // a whole line took a tap per letter (report 0bc1fe; Termux's extra keys repeat the arrows too).
  // The key then went while held: the click of letting go sends nothing more.
  const REPEAT_AFTER_MS = 400;
  const REPEAT_EVERY_MS = 60;
  type Hold = { wait: ReturnType<typeof setTimeout> | null; every: ReturnType<typeof setInterval> | null; went: boolean };
  let hold: Hold | null = null;
  function holdKey(k: BarKey) {
    letGo();
    hold = null;
    if (!k.repeat || k.send === undefined) return;
    const send = k.send;
    const h: Hold = { wait: null, every: null, went: false };
    h.wait = setTimeout(() => {
      h.wait = null;
      // With a sticky Ctrl or Alt: each repeat the same key (Ctrl+Left word after word).
      const d = typedKey(send);
      h.went = true;
      onsend(d);
      h.every = setInterval(() => onsend(d), REPEAT_EVERY_MS);
    }, REPEAT_AFTER_MS);
    hold = h;
  }
  function letGo() {
    if (hold?.wait) clearTimeout(hold.wait);
    if (hold?.every) clearInterval(hold.every);
    if (hold) hold.wait = hold.every = null;
  }
  onDestroy(letGo);
  function pressBar(k: BarKey) {
    const went = hold?.went;
    hold = null;
    if (went) return;
    press(k);
  }
  function press(k: BarKey) {
    if (k.mod === 'ctrl') ctrl = !ctrl;
    else if (k.mod === 'alt') alt = !alt;
    else if (k.send !== undefined) onsend(typedKey(k.send));
    onpressed();
  }
</script>

<!-- Volume up pressed: what the next key does, in a line above the bar (the
     key itself said only "Vol+"). -->
{#if fn}<p class="fnhint" data-testid="volume-up-hint">{#each t('term.volumeUpShort').split(' | ') as part (part)}<span>{part}</span> {/each}</p>{/if}
<div use:scrollCue class="keybar" role="toolbar" aria-label={t('term.keys')}>
  <!-- Volume up was pressed: says so until the next key (or a tap here). -->
  {#if onunfold}<button class="key" title={t('term.composeShow')} aria-label={t('term.composeShow')} onpointerdown={(e) => e.preventDefault()} onclick={onunfold} data-testid="compose-unfold"><Icon name="edit" size={16} /></button>{/if}
  {#if fn}<button class="key on" aria-pressed="true" title={t('term.volumeUpHint')} onpointerdown={(e) => e.preventDefault()} onclick={() => ((fn = false), onfocus())} data-testid="volume-up-key">{t('term.volumeUp')}</button>{/if}
  {#each bar as k, i (i)}
    <button
      class="key"
      class:on={(k.mod === 'ctrl' && ctrl) || (k.mod === 'alt' && alt)}
      onpointerdown={(e) => {
        // Keep the focus (and the soft keyboard) on the terminal. The key
        // itself acts on click: a swipe to scroll the bar is no click.
        e.preventDefault();
        holdKey(k);
      }}
      onpointerup={letGo}
      onpointercancel={() => (letGo(), (hold = null))}
      onpointerleave={letGo}
      oncontextmenu={(e) => k.repeat && e.preventDefault()}
      aria-label={k.icon ? k.label : undefined}
      title={k.icon ? k.label : undefined}
      onclick={() => pressBar(k)}>{#if k.icon}{k.prefix ?? ''}<Icon name={k.icon} size={16} />{:else}{k.label}{/if}</button
    >
  {/each}
</div>

<style>
  /* Wraps between its parts, never past the screen's edge (UIA-12: one
     line ran off the right side, its last parts unreadable). */
  .fnhint {
    margin: 0;
    padding: 3px 8px;
    display: flex;
    flex-wrap: wrap;
    column-gap: 0.5em;
    background: var(--bg-raised);
    border-top: 1px solid var(--border);
    color: var(--text-dim);
    font: 0.75rem var(--mono);
  }
  /* A pair ("1-9: F1-F9") is not broken over two lines. */
  .fnhint span {
    white-space: nowrap;
  }
  /* The separator ends a line, never starts the next one. */
  .fnhint span:not(:last-child)::after {
    content: ' |';
  }
  .keybar {
    display: flex;
    gap: 4px;
    padding: 4px;
    overflow-x: auto;
    scrollbar-width: none;
    border-top: 1px solid var(--border);
    background: var(--bg-raised);
  }
  /* As high as the text box (28 px) and only as wide as their label: the
     row took a lot of room on a narrow screen (asked 2026-10-07). */
  .key {
    flex: 0 0 auto;
    min-width: 32px;
    height: 28px;
    padding: 0 6px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--bg-sunken);
    color: var(--text);
    font: 600 0.8rem var(--mono);
    cursor: pointer;
    touch-action: manipulation;
  }
  .key.on {
    background: var(--accent);
    color: var(--accent-text);
    border-color: var(--accent);
  }
</style>
