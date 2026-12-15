// Select and copy with a finger in a terminal: hold on a word, drag to take more, two grips under
// the selection's ends and a magnifier above the finger. Out of TermView.svelte (audit 2026-12-15
// A10); its overlay is components/TermPick.svelte.
import type { Terminal } from '@xterm/xterm';
import { cellCount, loupeView, ordered, rangeText, wordAt, type Cell, type CellRange, type LoupeView } from './termselect.js';

export const LONG_PRESS_MS = 450;
// A magnifier above the finger while it selects, as a phone's own text selection has: the finger
// hid what it selected (2026-12-08). The line under the moving end, bigger, the selected part
// marked and a mark at that end. Fixed on the page, kept inside the screen; under the finger
// when there is no room above it.
const LOUPE_CELLS = 14;
const LOUPE_SCALE = 1.6;

export type Grip = { x: number; y: number };
export type Loupe = LoupeView & { x: number; y: number; cw: number; ch: number; font: string };

export class TermPick {
  selecting = $state(false);
  picked = $state(false);
  // Two grips under the selection's ends, as on any phone: dragged, that end
  // moves and the other stays. Where they sit, in the terminal's box.
  handles = $state<{ from: Grip | null; to: Grip | null } | null>(null);
  loupe = $state<Loupe | null>(null);
  // What Burrow selected, kept: xterm's own touch handling can move its
  // selection after the finger lets go, so the copy is made from this.
  range: CellRange | null = null;
  /** The end that stays while the other is dragged. */
  anchor: Cell | null = null;
  #dragEnd: 'from' | 'to' | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  // How far the finger is from the character it moves: kept while dragging,
  // so the end goes where the finger goes, not where it covers the grip.
  #aim = { x: 0, y: 0 };

  constructor(
    private readonly term: () => Terminal | undefined,
    private readonly wrap: () => HTMLElement | undefined,
  ) {}

  #screen(): DOMRect | undefined {
    return this.term()?.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
  }

  cellAt(x: number, y: number): Cell | null {
    const term = this.term();
    // The drawn line under the finger, asked of the page itself: working it
    // out from heights put the finger on the line below now and then.
    const lines = term?.element?.querySelector('.xterm-rows');
    if (!term || !lines) return null;
    const hit = document.elementsFromPoint(x, y).find((e) => e.parentElement === lines) ?? document.elementsFromPoint(x, y).map((e) => e.closest('.xterm-rows > div')).find(Boolean);
    const rowEls = [...lines.children];
    let row = hit ? rowEls.indexOf(hit) : -1;
    if (row < 0) {
      const r = lines.getBoundingClientRect();
      row = Math.floor(((y - r.top) / r.height) * term.rows);
    }
    const screen = this.#screen() ?? lines.getBoundingClientRect();
    const col = Math.max(0, Math.min(term.cols - 1, Math.floor(((x - screen.left) / screen.width) * term.cols)));
    return { col, row: Math.max(0, Math.min(term.rows - 1, row)) + term.buffer.active.viewportY };
  }

  select(a: Cell, b: Cell) {
    if (!this.term()) return;
    this.range = ordered(a, b);
    this.show();
  }
  selectAll() {
    const term = this.term();
    if (term) this.select({ col: 0, row: 0 }, { col: term.cols - 1, row: term.buffer.active.length - 1 });
  }
  selectWord(at: Cell) {
    const line = this.term()?.buffer.active.getLine(at.row);
    const w = line ? wordAt(line, at.col) : { from: at.col, to: at.col };
    this.select({ col: w.from, row: at.row }, { col: w.to, row: at.row });
  }
  /** The selection on the terminal again, with its grips. */
  show() {
    const term = this.term();
    if (!term || !this.range) return;
    term.select(this.range.from.col, this.range.from.row, cellCount(this.range, term.cols));
    this.picked = true;
    this.placeHandles();
  }
  placeHandles() {
    const term = this.term();
    const wrap = this.wrap();
    const screen = this.#screen();
    const range = this.range;
    if (!term || !range || !wrap || !screen) return void (this.handles = null);
    const box = wrap.getBoundingClientRect();
    const cw = screen.width / term.cols;
    const ch = screen.height / term.rows;
    const top = term.buffer.active.viewportY;
    // Under the row: the start's grip at its left edge, the end's at its right.
    const at = (c: Cell, end: boolean) =>
      c.row < top || c.row >= top + term.rows ? null : { x: screen.left - box.left + (c.col + (end ? 1 : 0)) * cw, y: screen.top - box.top + (c.row - top + 1) * ch };
    this.handles = { from: at(range.from, false), to: at(range.to, true) };
  }
  showLoupe(fingerX: number, fingerY: number, at: Cell) {
    const term = this.term();
    const screen = this.#screen();
    const line = term?.buffer.active.getLine(at.row);
    if (!term || !line || !this.range || !screen) return void (this.loupe = null);
    const span = Math.min(LOUPE_CELLS, term.cols);
    const cw = (screen.width / term.cols) * LOUPE_SCALE;
    const ch = (screen.height / term.rows) * LOUPE_SCALE;
    const w = cw * span + 18;
    const h = ch + 12;
    const x = Math.max(4, Math.min(window.innerWidth - w - 4, fingerX - w / 2));
    const above = fingerY - 56 - h;
    const y = above >= 4 ? above : fingerY + 56;
    this.loupe = { ...loupeView(line, this.range, at, term.cols, span), x, y, cw, ch, font: `${(term.options.fontSize ?? 14) * LOUPE_SCALE}px` };
  }

  /** A finger went down at (x, y): held long enough, the word under it is selected (then `started`). */
  hold(x: number, y: number, started: () => void) {
    this.cancelHold();
    // Where the finger went down: the screen can shift under it while it
    // is held (the suggestions come and go), which took the line below.
    const at = this.cellAt(x, y);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      if (!at) return;
      this.anchor = at;
      this.selecting = true;
      started();
      this.selectWord(at);
      this.showLoupe(x, y, at);
      navigator.vibrate?.(10);
    }, LONG_PRESS_MS);
  }
  get holding(): boolean {
    return this.#timer !== null;
  }
  cancelHold() {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }
  /** Held: the finger drags the selection's other end. True when it did. */
  dragTo(x: number, y: number): boolean {
    if (!this.selecting || !this.anchor) return false;
    const at = this.cellAt(x, y);
    if (at) {
      this.select(this.anchor, at);
      this.showLoupe(x, y, at);
    }
    return true;
  }
  /** The finger let go after selecting: the selection stays, with its buttons. */
  release() {
    this.selecting = false;
    this.loupe = null;
    // Shown again once the touch is over, whatever xterm did with it.
    setTimeout(() => this.show(), 60);
  }

  grab(e: TouchEvent, end: 'from' | 'to') {
    e.stopPropagation();
    e.preventDefault();
    const term = this.term();
    const wrap = this.wrap();
    const p = this.handles?.[end];
    const screen = this.#screen();
    if (!this.range || !p || !wrap || !term || !screen) return;
    this.#dragEnd = end;
    // The end that stays.
    this.anchor = end === 'from' ? this.range.to : this.range.from;
    const box = wrap.getBoundingClientRect();
    const cw = screen.width / term.cols;
    const ch = screen.height / term.rows;
    // The middle of the end's character: right of the start's edge, left of the end's.
    this.#aim = { x: e.touches[0]!.clientX - (box.left + p.x + (end === 'from' ? cw / 2 : -cw / 2)), y: e.touches[0]!.clientY - (box.top + p.y - ch / 2) };
  }
  dragGrip(e: TouchEvent) {
    if (!this.#dragEnd || !this.anchor || !this.term()?.element || e.touches.length !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    const at = this.cellAt(e.touches[0]!.clientX - this.#aim.x, e.touches[0]!.clientY - this.#aim.y);
    if (!at) return;
    this.select(this.anchor, at);
    this.showLoupe(e.touches[0]!.clientX, e.touches[0]!.clientY, at);
  }
  dropGrip(e: TouchEvent) {
    if (!this.#dragEnd) return;
    e.stopPropagation();
    this.#dragEnd = null;
    this.loupe = null;
    // Shown again once the touch is over, whatever xterm did with it.
    setTimeout(() => this.show(), 60);
  }

  /** The selected text, from the terminal's own lines (wrapped lines joined). */
  text(): string {
    const term = this.term();
    return term && this.range ? rangeText(term.buffer.active, this.range, term.cols) : '';
  }
  /** The selection's box on the page: its rows, from the start's edge to the end's on one row. */
  box(): { x: number; y: number; w: number; h: number } | null {
    const term = this.term();
    const wrap = this.wrap();
    const screen = this.#screen();
    const handles = this.handles;
    if (!term || !wrap || !screen || !handles || (!handles.from && !handles.to)) return null;
    const box = wrap.getBoundingClientRect();
    const ch = screen.height / term.rows;
    const top = handles.from ? box.top + handles.from.y - ch : screen.top;
    const bottom = handles.to ? box.top + handles.to.y : screen.bottom;
    const oneRow = handles.from && handles.to && Math.abs(handles.from.y - handles.to.y) < 1;
    const left = oneRow ? box.left + handles.from!.x : screen.left;
    const right = oneRow ? box.left + handles.to!.x : screen.right;
    return { x: left, y: top, w: Math.max(1, right - left), h: Math.max(1, bottom - top) };
  }
  clear() {
    this.range = null;
    this.handles = null;
    this.#dragEnd = null;
    this.loupe = null;
    this.term()?.clearSelection();
    this.picked = false;
    this.selecting = false;
  }
}
