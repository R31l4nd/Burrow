import type { Terminal as XTerm } from '@xterm/xterm';
import { cellPx, type HistoryAnswer, type HistoryLayer, type Over } from './termlayer.svelte.js';
import { fingerSpeed, speedUp } from './wheel.js';

// Scrolling in a terminal, by a finger or the wheel: Burrow's own history (a plain shell), the history
// layer (lib/termlayer.svelte.ts), tmux's history on the host, or the program that took the mouse.
// Which fingers do what is lib/termtouch.ts.

export interface ScrollHost {
  term: () => XTerm | null;
  /** To the session, in order with what is typed. */
  send: (data: string) => void;
  /** Scrolling back is done elsewhere (Burrow's tmux keeps the history). */
  onscrollback: () => ((lines: number) => void) | null;
  /** Ask the session for its whole history. */
  onhistory: () => ((mouse: boolean) => void) | null;
  /** A program on its alternate screen without the mouse: a scroll is arrow keys. */
  arrowScroll: () => boolean;
}

// The server said a program is on tmux's alternate screen (less, man): scrolled as before until the scrolling stops.
const ALT_KEEP_MS = 1000;
// A notch for every this many lines the finger moved: a notch a line ran Claude Code's view (and a
// tmux's copy mode, five lines a notch) far ahead of the finger (the user, 2026-11-07).
const LINES_PER_NOTCH = 2;

export class TermScroll {
  #wheelY = 0;
  // Where the swipe began: the wheel turns there. Where the finger is now
  // could be over tmux's status line, where the wheel scrolls nothing.
  #wheelAt = { x: 0, y: 0 };
  #wheelCarry = 0;
  #track: { y: number; t: number }[] = [];
  #glide = 0;
  #frameY: number | null = null;
  #notchCarry = 0;
  #pending = 0;
  #altUntil = 0;
  #mouseBuf = '';
  #wheelPx = 0;

  constructor(
    private readonly host: ScrollHost,
    private readonly layer: HistoryLayer,
  ) {}

  /** A glide and a step still to come stop. */
  stop(): void {
    this.#glide++;
  }

  /** Something was typed: a glide and a scroll still to go stop. */
  typed(): void {
    this.#glide++;
    this.#pending = 0;
  }

  // ---- one finger. A program that takes the mouse (tmux with "mouse on", vim, htop) has
  // no scrollback here: a finger's scroll becomes its mouse wheel, so tmux
  // scrolls its own history. xterm turns the wheel into the program's codes.
  // Like a phone's own scrolling (and Termius): the wheel turns once a frame
  // with what the finger moved, and after a flick it glides on and slows.

  /** A finger down at x, y: a new touch stops a glide. */
  begin(x: number, y: number): void {
    this.#wheelY = y;
    this.#wheelAt = { x, y };
    this.#glide++;
    this.#track = [];
    this.#wheelCarry = 0;
  }

  // Also in a plain shell: xterm scrolls its own history on a wheel, but not
  // on a finger (one finger did nothing there; only two did, since 1.5.1).
  follow(y: number): void {
    const now = performance.now();
    this.#track = [...this.#track.filter((p) => now - p.t < 100), { y, t: now }];
    // Once a frame, with where the finger is by then; not after a key typed meanwhile (glide counts
    // those): a frame still to come scrolled after the text, back into tmux's copy mode (AUDIT2 TERM-15).
    if (this.#frameY === null) {
      const id = this.#glide;
      requestAnimationFrame(() => {
        if (id === this.#glide) this.#turnWheel(this.#frameY!, fingerSpeed(this.#track));
        this.#frameY = null;
      });
    }
    this.#frameY = y;
  }

  /** After a flick: on at the finger's speed, slowing down, until it stops. */
  startGlide(): void {
    const first = this.#track[0];
    const last = this.#track[this.#track.length - 1];
    this.#track = [];
    if (!first || !last || last.t - first.t < 10) return;
    let v = (last.y - first.y) / (last.t - first.t);
    if (Math.abs(v) < 0.3) return;
    let y = this.#wheelY;
    let at = performance.now();
    const id = ++this.#glide;
    const step = (now: number) => {
      if (id !== this.#glide) return;
      y += v * (now - at);
      at = now;
      v *= 0.94;
      this.#turnWheel(y, v);
      if (Math.abs(v) > 0.05) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  #turnWheel(y: number, speed: number): void {
    const term = this.host.term();
    if (!term?.element) return;
    // The history layer, open or on its way: by the pixel, as the finger went (lines are for the session).
    // Not sped up as tmux's own history is: opened that much further back, it lay well above where the
    // finger began (report 622704).
    if (this.layer.now) {
      this.layer.move(y - this.#wheelY);
      this.#wheelY = y;
      return;
    }
    const cell = term.element.clientHeight / term.rows;
    const moved = Math.trunc((y - this.#wheelY) / cell);
    if (!moved) return;
    this.#wheelY += moved * cell;
    let steps = moved;
    // Scrolled on the host (a tmux, a program with the mouse): faster with
    // a faster finger (lib/wheel.ts). Burrow's own history stays one to one.
    if (term.modes.mouseTrackingMode !== 'none' || this.host.onscrollback()) {
      this.#wheelCarry += moved * speedUp(speed);
      steps = Math.trunc(this.#wheelCarry);
      this.#wheelCarry -= steps;
      if (!steps) return;
    }
    const alt = performance.now() < this.#altUntil;
    // A full-screen program without the mouse: arrow keys (review 2026-10-24: its screen was not scrolled at all).
    // Unless it is a tmux of the person's own (a `tmux attach` without Burrow's tmux, its mouse off): that
    // tmux's history in the layer. The session says which (alt: the keys, for a while after).
    if (term.modes.mouseTrackingMode === 'none' && this.host.arrowScroll()) {
      if (this.host.onhistory() && !alt && steps > 0) return this.back(steps, 'keys', moved);
      if (alt) this.#keepAlt();
      return this.#arrows(steps);
    }
    // A plain shell: Burrow's own history, line by line (xterm reads a wheel
    // there only on an inner element, which an event sent here never reaches).
    if (term.modes.mouseTrackingMode === 'none') return this.back(steps, null, moved);
    // A program that took the mouse: its wheel, unless it is a tmux of the person's own (Claude
    // Code in it): that tmux's history in the layer. The session says which (alt: the wheel, for
    // a while after; asked again on the next swipe).
    if (this.host.onhistory()) {
      if (alt) this.#keepAlt();
      else if (steps > 0) return this.back(steps, 'mouse', moved);
    }
    this.#turnProgramWheel(steps);
  }

  #keepAlt(): void {
    this.#altUntil = performance.now() + ALT_KEEP_MS;
  }

  /** The wheel of a program that took the mouse, for `steps` lines the finger moved (finger down, positive: back). */
  #turnProgramWheel(steps: number): void {
    const term = this.host.term();
    if (!term?.element) return;
    this.#notchCarry += steps / LINES_PER_NOTCH;
    let notches = Math.trunc(this.#notchCarry);
    this.#notchCarry -= notches;
    // In lines, one notch each: in pixels xterm took a row's height for a trackpad's small step and
    // sent a notch for every third, Claude Code's own scroll slow and jerky (2026-11-06).
    const at = { clientX: this.#wheelAt.x, clientY: this.#wheelAt.y, bubbles: true, cancelable: true, deltaMode: WheelEvent.DOM_DELTA_LINE };
    // Finger down: back in history (the wheel turned up).
    for (; notches !== 0; notches -= Math.sign(notches)) term.element.dispatchEvent(new WheelEvent('wheel', { ...at, deltaY: -Math.sign(notches) }));
  }

  /** Up (back) or down by arrow keys, in the cursor mode the program asked for. */
  #arrows(lines: number): void {
    const term = this.host.term();
    if (!term || !lines) return;
    const app = term.modes.applicationCursorKeysMode;
    this.host.send((lines > 0 ? (app ? '\x1bOA' : '\x1b[A') : app ? '\x1bOB' : '\x1b[B').repeat(Math.min(Math.abs(lines), 50)));
  }

  /**
   * Back through the history: Burrow's own, or (a session in Burrow's tmux) tmux's, gathered for a
   * moment so a flick is one message, not dozens. `over`: what the finger is over when it is not the
   * session's own history: a program with the mouse, or one taking keys. `layerLines`: how far back the
   * history layer opens, the finger's own lines when `lines` were sped up for the host.
   */
  back(lines: number, over: Over = null, layerLines = lines): void {
    const term = this.host.term();
    // The history layer: asked for, or open (moved by the finger itself, in #turnWheel).
    if (this.layer.now) return this.layer.move(lines * cellPx(term));
    // A program on tmux's alternate screen (less, man): as before, a while after the server said so.
    const legacy = performance.now() < this.#altUntil;
    if (legacy) this.#keepAlt();
    const onhistory = this.host.onhistory();
    if (onhistory && !legacy) {
      if (layerLines > 0) this.layer.open(layerLines, over, () => onhistory(over === 'mouse'));
      // Forward from the live screen: nothing is below it.
      return;
    }
    if (!this.host.onscrollback()) return void term?.scrollLines(-lines);
    if (!this.#pending)
      setTimeout(() => {
        const n = this.#pending;
        this.#pending = 0;
        if (n) this.host.onscrollback()?.(n);
      }, 40);
    this.#pending += lines;
  }

  /** The session's answer to onhistory(). */
  showHistory(answer: HistoryAnswer): void {
    const now = this.layer.now;
    // Asked for no longer (typed meanwhile, or closed).
    if (!now || now.lines) return;
    if (!answer.alt) return this.layer.show(answer);
    const over = now.over;
    const n = Math.round(this.layer.asked / cellPx(this.host.term()));
    this.layer.close();
    this.#keepAlt();
    // What the finger moved meanwhile: the program's wheel or keys, or tmux's history as before.
    if (n) void (over === 'mouse' ? this.#turnProgramWheel(n) : over === 'keys' ? this.#arrows(n) : this.host.onscrollback()?.(n));
  }

  // ---- a mouse's wheel. Shift + the wheel scrolls Burrow's own history, also under a program
  // that takes the mouse (the wheel alone scrolls that program's).
  // In Burrow's tmux the wheel goes back through tmux's history, as a finger
  // does: output that came too fast was redrawn by tmux, not scrolled, and is
  // only there (review 2026-10-24: the wheel found nothing above the screen).
  wheel(e: WheelEvent): void {
    const term = this.host.term();
    if (!term) return;
    if (e.shiftKey && term.modes.mouseTrackingMode !== 'none') {
      e.preventDefault();
      e.stopPropagation();
      // Shift turns the wheel sideways in some browsers.
      term.scrollLines(Math.sign(e.deltaY || e.deltaX) * 3);
    } else if (!e.shiftKey && (this.host.onscrollback() || this.host.arrowScroll()) && term.modes.mouseTrackingMode === 'none') {
      e.preventDefault();
      e.stopPropagation();
      const cell = (term.element?.clientHeight ?? 0) / term.rows || 16;
      this.#wheelPx += e.deltaMode === 1 ? e.deltaY * cell : e.deltaMode === 2 ? e.deltaY * cell * term.rows : e.deltaY;
      const lines = Math.trunc(this.#wheelPx / cell);
      if (!lines) return;
      this.#wheelPx -= lines * cell;
      if (this.host.arrowScroll()) this.#arrows(-lines);
      else this.back(-lines);
    }
  }

  /** Mouse reports (a finger's scroll as the wheel) of one moment go out
   *  as one message: a flick made dozens, each its own round trip. */
  mouseReport(d: string): void {
    this.#mouseBuf += d;
    if (this.#mouseBuf !== d) return;
    queueMicrotask(() => {
      const all = this.#mouseBuf;
      this.#mouseBuf = '';
      if (all) this.host.send(all);
    });
  }
}
