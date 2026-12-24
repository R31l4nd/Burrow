import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// What a finger's scroll becomes, without a browser: the e2e tests do it on a real terminal, here
// each case on its own (audit 2026-12-15 A10, moved out of TermView).

const toast = vi.hoisted(() => vi.fn());
vi.mock('./ui.svelte.js', () => ({ toast }));
vi.mock('./i18n/index.svelte.js', () => ({ t: (k: string) => k }));

const { HistoryLayer } = await import('./termlayer.svelte.js');
const { TermScroll } = await import('./termscroll.js');

/** A terminal of 10 rows of 20 px. */
function made(o: { mouse?: boolean; arrows?: boolean; tmux?: boolean; layer?: boolean } = {}) {
  const did: string[] = [];
  const term = {
    rows: 10,
    options: { fontSize: 14 },
    modes: { mouseTrackingMode: o.mouse ? 'vt200' : 'none', applicationCursorKeysMode: false },
    element: { clientHeight: 200, dispatchEvent: (e: { deltaY: number }) => did.push(`wheel ${e.deltaY}`) },
    scrollLines: (n: number) => did.push(`own ${n}`),
  };
  const layer = new HistoryLayer({ term: () => term as never, fontSize: () => 14, onclosed: () => scroll.stop() });
  const scroll: InstanceType<typeof TermScroll> = new TermScroll(
    {
      term: () => term as never,
      send: (d) => did.push(`sent ${JSON.stringify(d)}`),
      onscrollback: () => (o.tmux ? (n) => did.push(`tmux ${n}`) : null),
      onhistory: () => (o.layer ? (mouse) => did.push(`history${mouse ? ' (mouse)' : ''}`) : null),
      arrowScroll: () => !!o.arrows,
    },
    layer,
  );
  return { did, scroll, layer };
}
/** One finger moved down by `px` slowly, a frame later. */
const drag = (x: ReturnType<typeof made>, px: number) => {
  x.scroll.begin(50, 100);
  x.scroll.follow(100 + px);
  vi.advanceTimersByTime(20);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('requestAnimationFrame', (f: (at: number) => void) => setTimeout(() => f(performance.now()), 16));
  vi.advanceTimersByTime(5000);
  vi.stubGlobal('WheelEvent', class { static DOM_DELTA_LINE = 1; deltaY: number; constructor(_t: string, i: { deltaY: number }) { this.deltaY = i.deltaY; } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a finger moved down three rows', () => {
  it.each([
    ['a plain shell: its own history here', {}, ['own -3']],
    ['a program that took the mouse: its wheel, a notch every two lines', { mouse: true }, ['wheel -1']],
    ['a full-screen program without the mouse: arrow keys', { arrows: true }, ['sent "\\u001b[A\\u001b[A\\u001b[A"']],
    ["Burrow's tmux: the session asked for its history", { tmux: true, layer: true }, ['history']],
    ["a program with the mouse, perhaps the person's own tmux: asked for too", { mouse: true, layer: true }, ['history (mouse)']],
  ])('%s', (_name, o, expected) => {
    const x = made(o);
    drag(x, 60);
    expect(x.did).toEqual(expected);
  });

  it("tmux without the layer: gathered for a moment, one message", () => {
    const x = made({ tmux: true });
    x.scroll.back(2);
    x.scroll.back(3);
    expect(x.did).toEqual([]);
    vi.advanceTimersByTime(50);
    expect(x.did).toEqual(['tmux 5']);
  });
});

describe('the session says a program is on the whole screen (alt)', () => {
  it('what the finger moved goes to the program, and the next scroll straight away', () => {
    const x = made({ arrows: true, layer: true });
    drag(x, 60);
    expect(x.did).toEqual(['history']);
    // Moved on while it was on its way.
    x.scroll.back(1);
    x.scroll.showHistory({ data: '', alt: true });
    expect(x.did.at(-1)).toBe('sent "\\u001b[A\\u001b[A\\u001b[A\\u001b[A"');
    expect(x.layer.now).toBeNull();
    drag(x, 20);
    expect(x.did.at(-1)).toBe('sent "\\u001b[A"');
    // Later it is asked again.
    vi.advanceTimersByTime(2000);
    drag(x, 20);
    expect(x.did.at(-1)).toBe('history');
  });
});

describe('typing', () => {
  it('stops a scroll still to come and one not yet sent (audit BR-01, AUDIT2 TERM-15)', () => {
    const x = made({ tmux: true });
    x.scroll.back(4);
    x.scroll.begin(50, 100);
    x.scroll.follow(160);
    x.scroll.typed();
    vi.advanceTimersByTime(100);
    expect(x.did).toEqual([]);
  });

  it('an answer for a history no longer asked for shows nothing', () => {
    const x = made({ tmux: true, layer: true });
    drag(x, 60);
    x.layer.close();
    x.scroll.showHistory({ data: 'old' });
    expect(x.layer.now).toBeNull();
  });
});

describe('the history layer', () => {
  /** Its box on the page: 1000 px of history in 200 px of room. */
  const box = () => ({ scrollHeight: 1000, clientHeight: 200, scrollTop: 0 });
  /** Asked for by a finger moved down three rows, answered, and placed. */
  function open(b = box()) {
    const x = made({ tmux: true, layer: true });
    drag(x, 60);
    x.layer.box = b as never;
    x.scroll.showHistory({ data: 'one\r\ntwo\r\n\r\n' });
    vi.advanceTimersByTime(40);
    return { ...x, b };
  }

  it('opens where the finger is, without the empty rows at the end, and follows it by the pixel', () => {
    const { layer, scroll, b } = open();
    expect(layer.now?.lines).toEqual(['one', 'two']);
    expect(b.scrollTop).toBe(800 - 60);
    scroll.begin(50, 100);
    scroll.follow(107);
    vi.advanceTimersByTime(20);
    expect(b.scrollTop).toBe(800 - 67);
  });

  it('moved on while it was on its way: opens that much further back', () => {
    const x = made({ tmux: true, layer: true });
    const b = box();
    drag(x, 60);
    x.scroll.follow(200);
    vi.advanceTimersByTime(20);
    x.layer.box = b as never;
    x.scroll.showHistory({ data: 'one' });
    vi.advanceTimersByTime(40);
    expect(b.scrollTop).toBe(800 - 100);
  });

  it('scrolled to the bottom closes it; nothing above the screen: not shown', () => {
    const { layer } = open();
    layer.move(-500);
    // The browser keeps scrollTop at most at the end; here it went past it.
    expect(layer.now).toBeNull();
    expect(open({ scrollHeight: 200, clientHeight: 200, scrollTop: 0 }).layer.now).toBeNull();
  });

  it('says so when output came since', () => {
    const { layer } = open();
    expect(layer.now?.newer).toBe(false);
    layer.output();
    expect(layer.now?.newer).toBe(true);
  });

  it('that failed, or never came, closes it and says so', () => {
    for (const fail of [(x: ReturnType<typeof made>) => x.scroll.showHistory({ data: '', failed: true }), () => vi.advanceTimersByTime(8000)]) {
      toast.mockClear();
      const x = made({ tmux: true, layer: true });
      drag(x, 60);
      fail(x);
      expect(x.layer.now).toBeNull();
      expect(toast).toHaveBeenCalledWith('term.historyFailed', 'error');
    }
  });
});

describe('after a flick', () => {
  it('it glides on, slowing down; a key stops it', () => {
    const lines = (typed: boolean) => {
      const x = made();
      x.scroll.begin(50, 100);
      for (const y of [120, 140, 160]) {
        x.scroll.follow(y);
        vi.advanceTimersByTime(16);
      }
      x.scroll.startGlide();
      const before = x.did.length;
      if (typed) x.scroll.typed();
      vi.advanceTimersByTime(3000);
      return x.did.length - before;
    };
    expect(lines(false)).toBeGreaterThan(3);
    expect(lines(true)).toBe(0);
  });
});

describe('a mouse wheel', () => {
  const turned = (deltaY: number, more = {}) => ({ deltaY, deltaX: 0, deltaMode: 1, shiftKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...more }) as unknown as WheelEvent;

  it("goes through tmux's history, or as arrow keys; Shift scrolls Burrow's own under a program with the mouse", () => {
    const tmux = made({ tmux: true });
    tmux.scroll.wheel(turned(-3));
    vi.advanceTimersByTime(50);
    expect(tmux.did).toEqual(['tmux 3']);
    const less = made({ arrows: true });
    less.scroll.wheel(turned(2));
    expect(less.did).toEqual(['sent "\\u001b[B\\u001b[B"']);
    const mouse = made({ mouse: true });
    mouse.scroll.wheel(turned(-1, { shiftKey: true }));
    expect(mouse.did).toEqual(['own -3']);
  });

  it("in a plain shell, or a program with the mouse, is xterm's own", () => {
    for (const x of [made(), made({ mouse: true })]) {
      const e = turned(-3);
      x.scroll.wheel(e);
      expect(x.did).toEqual([]);
      expect(e.preventDefault).not.toHaveBeenCalled();
    }
  });

  it('reports of one moment go out as one message', async () => {
    const x = made({ mouse: true });
    x.scroll.mouseReport('\x1b[<64;1;1M');
    x.scroll.mouseReport('\x1b[<64;1;1M');
    await Promise.resolve();
    expect(x.did).toEqual(['sent "\\u001b[<64;1;1M\\u001b[<64;1;1M"']);
  });
});
