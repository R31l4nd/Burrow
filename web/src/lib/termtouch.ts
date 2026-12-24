import type { Terminal as XTerm } from '@xterm/xterm';
import type { TermPick } from './termpick.svelte.js';
import type { TermScroll } from './termscroll.js';

// Fingers on a terminal: one scrolls (lib/termscroll.ts), held it selects (lib/termpick.svelte.ts), a
// quick one sideways goes to the next session, two zoom or scroll Burrow's own history.

export interface TouchHost {
  term: () => XTerm | null;
  scroll: TermScroll;
  selection: TermPick;
  fontSize: () => number;
  /** The text at another size, while the fingers move. */
  sized: () => void;
  /** The fingers up: that size kept. */
  keepSize: (size: number) => void;
  swiped: (step: number) => void;
}

const dist = (e: TouchEvent) => Math.hypot(e.touches[0]!.clientX - e.touches[1]!.clientX, e.touches[0]!.clientY - e.touches[1]!.clientY);
const midY = (e: TouchEvent) => (e.touches[0]!.clientY + e.touches[1]!.clientY) / 2;
const on = (e: Event, selector: string) => !!(e.target as Element | null)?.closest?.(selector);
/** The history layer scrolls itself (the device's own scrolling and selection). */
const inLayer = (e: Event) => on(e, '.backlog');

export class TermTouch {
  // Two fingers: apart or together is zoom, side by side up or down scrolls
  // Burrow's own history (also under a program that takes the mouse, where
  // one finger scrolls that program's history: a tmux of your own).
  #pinch: { dist: number; size: number; y: number; mode: 'zoom' | 'scroll' | null; lines: number } | null = null;
  #swipe: { x: number; y: number; at: number } | null = null;

  constructor(private readonly host: TouchHost) {}

  start(e: TouchEvent): void {
    const { selection, scroll } = this.host;
    if (inLayer(e)) return;
    // The selection's own buttons: theirs, not a tap on the terminal (which clears it).
    if (on(e, '.pickbar, .grip')) return;
    selection.cancelHold();
    if (e.touches.length === 1 && selection.picked) selection.clear();
    if (e.touches.length === 1) selection.hold(e.touches[0]!.clientX, e.touches[0]!.clientY, () => scroll.stop());
    if (e.touches.length === 2) {
      this.#pinch = { dist: dist(e), size: this.host.fontSize(), y: midY(e), mode: null, lines: 0 };
      this.#swipe = null;
    } else if (e.touches.length === 1) {
      this.#swipe = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY, at: performance.now() };
      scroll.begin(e.touches[0]!.clientX, e.touches[0]!.clientY);
    }
  }

  move(e: TouchEvent): void {
    const { selection, scroll } = this.host;
    const term = this.host.term();
    if (inLayer(e)) return;
    // Held: the finger drags the selection's other end.
    if (e.touches.length === 1 && selection.dragTo(e.touches[0]!.clientX, e.touches[0]!.clientY)) {
      e.preventDefault();
      return;
    }
    const swipe = this.#swipe;
    if (selection.holding && e.touches.length === 1 && swipe && Math.hypot(e.touches[0]!.clientX - swipe.x, e.touches[0]!.clientY - swipe.y) > 8) selection.cancelHold();
    if (term?.element && e.touches.length === 1) {
      scroll.follow(e.touches[0]!.clientY);
      e.preventDefault();
      return;
    }
    const pinch = this.#pinch;
    if (!pinch || e.touches.length !== 2 || !term) return;
    e.preventDefault();
    if (!pinch.mode) {
      if (Math.abs(dist(e) - pinch.dist) > 24) pinch.mode = 'zoom';
      else if (Math.abs(midY(e) - pinch.y) > 12) pinch.mode = 'scroll';
      else return;
    }
    if (pinch.mode === 'scroll') {
      const cell = term.element ? term.element.clientHeight / term.rows : 16;
      const lines = Math.trunc((midY(e) - pinch.y) / cell);
      // Fingers down: back in history.
      if (lines !== pinch.lines) scroll.back(lines - pinch.lines);
      pinch.lines = lines;
      return;
    }
    const size = Math.round(Math.max(8, Math.min(32, (pinch.size * dist(e)) / pinch.dist)));
    if (size !== term.options.fontSize) {
      term.options.fontSize = size;
      this.host.sized();
    }
  }

  end(e: TouchEvent): void {
    const { selection, scroll } = this.host;
    const term = this.host.term();
    if (inLayer(e)) return;
    selection.cancelHold();
    if (selection.selecting) {
      // The selection stays, with its buttons, until one is used or the
      // terminal is tapped. No click after it (xterm would clear it).
      e.preventDefault();
      this.#swipe = null;
      selection.release();
      return;
    }
    if (this.#pinch && term) {
      this.host.keepSize(term.options.fontSize ?? this.host.fontSize());
      this.#pinch = null;
      return;
    }
    if (term && e.changedTouches.length === 1) scroll.startGlide();
    const swipe = this.#swipe;
    if (!swipe || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0]!.clientX - swipe.x;
    const dy = e.changedTouches[0]!.clientY - swipe.y;
    const fast = performance.now() - swipe.at < 500;
    this.#swipe = null;
    if (fast && Math.abs(dx) > 90 && Math.abs(dy) < 40) this.host.swiped(dx < 0 ? 1 : -1);
  }
}
