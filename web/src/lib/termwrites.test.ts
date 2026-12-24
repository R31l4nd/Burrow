import { describe, expect, it } from 'vitest';
import { OrderedWrites } from './termwrites.js';

/** A terminal that parses what is written only when told to, as xterm does a moment later. */
function slowTerm() {
  const log: string[] = [];
  const queue: (() => void)[] = [];
  return {
    log,
    write: (data: string, done: () => void) => void queue.push(() => (log.push(data), done())),
    resize: (cols: number) => void log.push(`<${cols}>`),
    parse: (n = Infinity) => {
      while (n-- > 0 && queue.length) queue.shift()!();
    },
  };
}

describe('output, sizes and resets in order (AUDIT2 TERM-14)', () => {
  it('a size waits for the output before it, and the output after it for the size', () => {
    const t = slowTerm();
    const w = new OrderedWrites<typeof t>();
    w.use(t);
    w.put('a');
    w.put('b');
    w.inTurn((x) => x.resize(90));
    w.put('c');
    w.inTurn((x) => x.resize(40));
    w.put('d');
    t.parse(1);
    expect(t.log).toEqual(['a']);
    t.parse();
    expect(t.log).toEqual(['a', 'b', '<90>', 'c', '<40>', 'd']);
  });

  it('takes effect at once with nothing before it; what a reset writes comes before what waited', () => {
    const t = slowTerm();
    const w = new OrderedWrites<typeof t>();
    w.use(t);
    w.inTurn((x) => x.resize(80));
    expect(t.log).toEqual(['<80>']);
    w.put('old');
    w.inTurn((x, now) => (x.resize(70), now('screen')));
    let done = false;
    w.put('new', () => (done = true));
    t.parse();
    expect(t.log).toEqual(['<80>', 'old', '<70>', 'screen', 'new']);
    expect(done).toBe(true);
  });

  it('a terminal that is gone gets nothing more, and does not hold up the next one', () => {
    const old = slowTerm();
    const w = new OrderedWrites<typeof old>();
    w.use(old);
    w.put('a');
    w.inTurn((x) => x.resize(90));
    w.use(null);
    w.put('lost');
    old.parse();
    expect(old.log).toEqual(['a']);
    const next = slowTerm();
    w.use(next);
    w.inTurn((x) => x.resize(50));
    w.put('b');
    next.parse();
    expect(next.log).toEqual(['<50>', 'b']);
  });
});
