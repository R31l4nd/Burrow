import type { Terminal as XTerm } from '@xterm/xterm';
import { ansiLines } from './ansi.js';
import { t } from './i18n/index.svelte.js';
import { toast } from './ui.svelte.js';

// The history layer (2.19.0): scrolled back, the session's whole history is fetched once and shown
// over the terminal in a box the device scrolls itself, at the screen's rate, with its own fling and
// selection. Before, each step of a finger was a tmux command over SSH and a redraw back (Burrow's
// tmux): a few frames a second. Typing, scrolling to the bottom, Escape or "Back to live" closes it;
// the session never noticed. Prior art: iTerm2's tmux integration keeps the history in the app.
// Shown by components/TermHistory.svelte; what scrolls it is lib/termscroll.ts.

/** Asked over a program that took the mouse, or one on a full screen without it (a tmux of the
 *  person's own, either way); not there, its wheel turns or it gets arrow keys. */
export type Over = 'mouse' | 'keys' | null;

/** The session's answer when asked for its history. */
export interface HistoryAnswer {
  data: string;
  alt?: boolean;
  failed?: boolean;
}

const WAIT_MS = 8000;

/** The height of one row on the screen, in pixels. */
export const cellPx = (term: XTerm | null): number => (term?.element ? term.element.clientHeight / term.rows : 16);

export class HistoryLayer {
  /** Asked for (lines null: on its way) or shown; `newer`: output came since. */
  now = $state<{ lines: string[] | null; newer: boolean; size: number; cell: number; over: Over } | null>(null);
  /** The box that scrolls, while shown. */
  box: HTMLDivElement | undefined = $state();
  // Scrolled while the history was on its way, or arrived and not yet placed: where to open it.
  #px = 0;
  // Placed at #px: from then on the finger moves the box itself.
  #placed = false;
  // Positioned and shown: from then on the bottom closes it.
  #settled = false;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly host: {
      term: () => XTerm | null;
      fontSize: () => number;
      /** Closed: what still scrolled it stops. */
      onclosed: () => void;
    },
  ) {}

  /** How far back it was scrolled while on its way, in pixels. */
  get asked(): number {
    return this.#px;
  }

  /** On its way, `lines` back; `ask` asks the session. */
  open(lines: number, over: Over, ask: () => void): void {
    const term = this.host.term();
    this.now = { lines: null, newer: false, size: term?.options.fontSize ?? this.host.fontSize(), cell: cellPx(term), over };
    this.#px = lines * cellPx(term);
    this.#settled = false;
    this.#placed = false;
    ask();
    this.#timer = setTimeout(() => {
      if (this.now && !this.now.lines) this.#failed();
    }, WAIT_MS);
  }

  close(): void {
    this.#stopWaiting();
    if (!this.now) return;
    this.now = null;
    this.#px = 0;
    this.#settled = false;
    this.#placed = false;
    this.host.onclosed();
  }

  #stopWaiting(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #failed(): void {
    this.close();
    toast(t('term.historyFailed'), 'error');
  }

  /** The session's history came. */
  show(answer: HistoryAnswer): void {
    if (!this.now) return;
    if (answer.failed) return this.#failed();
    this.#stopWaiting();
    const lines = ansiLines(answer.data.replace(/\r/g, ''));
    // The empty rows under the last line (a screen not yet full) are not history.
    while (lines.length && !lines.at(-1)) lines.pop();
    this.now = { ...this.now, lines, newer: false };
    requestAnimationFrame(() => {
      const box = this.box;
      if (!box || !this.now) return;
      const max = box.scrollHeight - box.clientHeight;
      // Nothing above the screen: nothing to scroll.
      if (max <= 1) return this.close();
      // Where the finger is by now: it may have moved on since the history came (lost, it lay lower).
      box.scrollTop = Math.max(0, max - this.#px);
      this.#placed = true;
      requestAnimationFrame(() => (this.#settled = true));
    });
  }

  /** Back `px` pixels in the history (forward when negative); kept for later while it is on its way. */
  move(px: number): void {
    if (!this.#placed) return void (this.#px += px);
    if (!this.box) return;
    this.box.scrollTop -= px;
    this.atBottom();
  }

  /** Scrolled to the live screen: closed. */
  atBottom(): void {
    const box = this.box;
    if (this.#settled && box && box.scrollTop + box.clientHeight >= box.scrollHeight - 1) this.close();
  }

  /** Output came since the history was fetched. */
  output(): void {
    if (this.now?.lines) this.now.newer = true;
  }
}
