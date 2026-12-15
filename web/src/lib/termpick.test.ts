import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import { LONG_PRESS_MS, TermPick } from './termpick.svelte.js';

// A terminal of 20 columns and 5 rows, each cell 10 by 20 px, at the page's top left.
const TEXT = ['$ git status', 'On branch main', '', 'nothing to commit', ''];
const rect = { left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100 };
function fake() {
  const selected: unknown[] = [];
  let cleared = 0;
  const term = {
    cols: 20,
    rows: 5,
    options: { fontSize: 14 },
    buffer: { active: { viewportY: 0, length: TEXT.length, getLine: (row: number) => TEXT[row] === undefined ? undefined : { isWrapped: false, length: 20, getCell: (x: number) => ({ getChars: () => TEXT[row]![x] ?? '', getWidth: () => 1 }), translateToString: (_t?: boolean, s = 0, e = TEXT[row]!.length) => TEXT[row]!.padEnd(20).slice(s, e) } } },
    element: { querySelector: (q: string) => (q === '.xterm-rows' ? { children: [], getBoundingClientRect: () => rect } : { getBoundingClientRect: () => rect }) },
    select: (...a: unknown[]) => selected.push(a),
    clearSelection: () => cleared++,
  };
  const wrap = { getBoundingClientRect: () => ({ left: 0, top: 0 }) };
  const pick = new TermPick(() => term as unknown as Terminal, () => wrap as unknown as HTMLElement);
  return { pick, selected, cleared: () => cleared };
}
const touch = (x: number, y: number) => ({ touches: [{ clientX: x, clientY: y }], stopPropagation: vi.fn(), preventDefault: vi.fn() }) as unknown as TouchEvent;

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(globalThis, { document: { elementsFromPoint: () => [] }, window: { innerWidth: 400 } });
  vi.stubGlobal('navigator', { vibrate: vi.fn() });
});
afterEach(() => (vi.useRealTimers(), vi.unstubAllGlobals()));

describe("a finger's selection in a terminal (TermPick, out of TermView: audit 2026-12-15 A10)", () => {
  it('held on a word: that word selected, with a magnifier, once held long enough', () => {
    const { pick, selected } = fake();
    const started = vi.fn();
    pick.hold(65, 10, started);
    expect(pick.holding).toBe(true);
    vi.advanceTimersByTime(LONG_PRESS_MS - 1);
    expect(pick.selecting).toBe(false);
    vi.advanceTimersByTime(1);
    expect(started).toHaveBeenCalledOnce();
    expect(pick.selecting).toBe(true);
    expect(pick.text()).toBe('status');
    expect(selected.at(-1)).toEqual([6, 0, 6]);
    expect(pick.loupe?.runs.some((r) => r.sel)).toBe(true);
  });

  it('moved before then: no selection', () => {
    const { pick } = fake();
    pick.hold(65, 10, () => {});
    pick.cancelHold();
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(pick.selecting).toBe(false);
    expect(pick.dragTo(10, 30)).toBe(false);
  });

  it('dragged on to the next line, let go: the selection kept with two grips, the magnifier gone', () => {
    const { pick } = fake();
    pick.hold(65, 10, () => {});
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(pick.dragTo(105, 30)).toBe(true);
    expect(pick.text()).toBe('status\nOn branch m');
    pick.release();
    expect(pick.selecting).toBe(false);
    expect(pick.loupe).toBeNull();
    vi.advanceTimersByTime(60);
    expect(pick.picked).toBe(true);
    expect(pick.handles).toEqual({ from: { x: 60, y: 20 }, to: { x: 110, y: 40 } });
    expect(pick.box()).toEqual({ x: 0, y: 0, w: 200, h: 40 });
  });

  it("a grip dragged moves that end; the other stays", () => {
    const { pick } = fake();
    pick.select({ col: 6, row: 0 }, { col: 11, row: 0 });
    expect(pick.box()).toEqual({ x: 60, y: 0, w: 60, h: 20 });
    // The end's grip, taken a little under it: the finger's distance kept.
    pick.grab(touch(115, 25), 'to');
    pick.dragGrip(touch(115, 45));
    expect(pick.text()).toBe('status\nOn branch ma');
    pick.dropGrip(touch(115, 45));
    expect(pick.loupe).toBeNull();
    // The start's grip.
    pick.grab(touch(65, 25), 'from');
    pick.dragGrip(touch(25, 25));
    expect(pick.text()).toBe('git status\nOn branch ma');
  });

  it('select all, and cleared', () => {
    const { pick, cleared } = fake();
    pick.selectAll();
    expect(pick.text()).toBe(TEXT.join('\n'));
    pick.clear();
    expect(pick.picked).toBe(false);
    expect(pick.handles).toBeNull();
    expect(pick.text()).toBe('');
    expect(cleared()).toBe(1);
  });
});
