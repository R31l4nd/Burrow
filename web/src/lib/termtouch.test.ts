import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TermTouch } from './termtouch.js';

// Which fingers do what on a terminal, without a browser; on a real one in e2e (mobile.spec, terminal-touch).

type Point = [number, number];
const touch = ([clientX, clientY]: Point) => ({ clientX, clientY });
let prevented = 0;
/** Fingers down at `down`; `up`: the ones just lifted; `on`: the selector of what they are on. */
const event = (down: Point[], up: Point[] = [], on = '') =>
  ({ touches: down.map(touch), changedTouches: up.map(touch), target: { closest: (s: string) => (on && s.includes(on) ? {} : null) }, preventDefault: () => prevented++ }) as unknown as TouchEvent;

function made(selecting = false) {
  const did: string[] = [];
  const term = { rows: 10, options: { fontSize: 14 }, element: { clientHeight: 200 } };
  const selection = {
    picked: false,
    selecting,
    holding: true,
    cancelHold: () => did.push('let go'),
    clear: () => did.push('cleared'),
    hold: (x: number, y: number) => did.push(`hold ${x},${y}`),
    dragTo: () => selection.selecting,
    release: () => did.push('released'),
  };
  const scroll = {
    stop: () => {},
    begin: (x: number, y: number) => did.push(`begin ${x},${y}`),
    follow: (y: number) => did.push(`follow ${y}`),
    startGlide: () => did.push('glide'),
    back: (n: number) => did.push(`back ${n}`),
  };
  const fingers = new TermTouch({
    term: () => term as never,
    scroll: scroll as never,
    selection: selection as never,
    fontSize: () => 14,
    sized: () => did.push(`size ${term.options.fontSize}`),
    keepSize: (n) => did.push(`kept ${n}`),
    swiped: (n) => did.push(`session ${n}`),
  });
  return { did, fingers, selection };
}

beforeEach(() => {
  prevented = 0;
  vi.useFakeTimers({ toFake: ['performance'] });
});
afterEach(() => void vi.useRealTimers());

describe('one finger', () => {
  it('scrolls, glides on when lifted, and a held word is let go once it moves', () => {
    const { did, fingers } = made();
    fingers.start(event([[50, 100]]));
    fingers.move(event([[50, 130]]));
    fingers.end(event([], [[50, 130]]));
    expect(did).toEqual(['let go', 'hold 50,100', 'begin 50,100', 'let go', 'follow 130', 'let go', 'glide']);
    expect(prevented).toBe(1);
  });

  it('quick and sideways goes to the next session, or the one before; slow or slanting does not', () => {
    const swipe = (to: Point, ms: number) => {
      const { did, fingers } = made();
      fingers.start(event([[200, 100]]));
      vi.advanceTimersByTime(ms);
      fingers.end(event([], [to]));
      return did.filter((d) => d.startsWith('session'));
    };
    expect(swipe([90, 110], 200)).toEqual(['session 1']);
    expect(swipe([310, 110], 200)).toEqual(['session -1']);
    expect(swipe([90, 110], 800)).toEqual([]);
    expect(swipe([90, 160], 200)).toEqual([]);
  });

  it('while selecting drags the selection, which stays when the finger is lifted', () => {
    const { did, fingers } = made(true);
    fingers.start(event([[50, 100]]));
    did.length = 0;
    fingers.move(event([[50, 130]]));
    fingers.end(event([], [[50, 130]]));
    expect(did).toEqual(['let go', 'released']);
    expect(prevented).toBe(2);
  });

  it('elsewhere on the terminal clears a selection; on its own buttons it does not', () => {
    const { did, fingers, selection } = made();
    selection.picked = true;
    fingers.start(event([[50, 100]], [], '.pickbar'));
    expect(did).toEqual([]);
    fingers.start(event([[50, 100]]));
    expect(did).toContain('cleared');
  });

  it('in the history layer is the device\'s own', () => {
    const { did, fingers } = made();
    fingers.start(event([[50, 100]], [], '.backlog'));
    fingers.move(event([[50, 130]], [], '.backlog'));
    fingers.end(event([], [[50, 130]], '.backlog'));
    expect(did).toEqual([]);
    expect(prevented).toBe(0);
  });
});

describe('two fingers', () => {
  it('apart: larger text, at most 32 px, kept once they are lifted', () => {
    const { did, fingers } = made();
    fingers.start(event([[100, 100], [200, 100]]));
    did.length = 0;
    // A little: neither zoom nor scroll yet.
    fingers.move(event([[95, 100], [205, 100]]));
    expect(did).toEqual([]);
    fingers.move(event([[75, 100], [225, 100]]));
    fingers.move(event([[0, 100], [400, 100]]));
    fingers.end(event([], [[0, 100]]));
    expect(did).toEqual(['size 21', 'size 32', 'let go', 'kept 32']);
  });

  it('side by side down: back through the history, a line per row, and forward again', () => {
    const { did, fingers } = made();
    fingers.start(event([[100, 100], [200, 100]]));
    did.length = 0;
    fingers.move(event([[100, 160], [200, 160]]));
    fingers.move(event([[100, 165], [200, 165]]));
    fingers.move(event([[100, 120], [200, 120]]));
    expect(did).toEqual(['back 3', 'back -2']);
  });
});
