/** What of xterm this needs. */
interface Writable {
  write(data: string, done: () => void): void;
}

/**
 * Output and what must not overtake it, in order. xterm parses what is written later (write is
 * queued), a size or a reset took effect at once: output from before a size change was then read at
 * the new size. A size or a reset waits for the writes before it, and the writes after it wait for it
 * (AUDIT2 TERM-14).
 */
export class OrderedWrites<T extends Writable> {
  #term: T | null = null;
  #inflight = 0;
  #waiting: (() => void)[] = [];

  /** The terminal from now on (null: gone); what waited for the one before is dropped. */
  use(term: T | null): void {
    this.#term = term;
    this.#inflight = 0;
    this.#waiting = [];
  }

  put(data: string, done?: () => void): void {
    const t = this.#term;
    if (!t) return;
    if (this.#waiting.length) return void this.#waiting.push(() => this.#term === t && this.#write(t, data, done));
    this.#write(t, data, done);
  }

  /** Once all written before is on the screen; `now` writes there and then, before what waits. */
  inTurn(fn: (term: T, now: (data: string) => void) => void): void {
    const t = this.#term;
    if (!t) return;
    const run = () => fn(t, (data) => this.#write(t, data));
    if (!this.#inflight && !this.#waiting.length) run();
    else this.#waiting.push(() => this.#term === t && run());
  }

  #write(t: T, data: string, done?: () => void): void {
    this.#inflight++;
    t.write(data, () => {
      if (this.#term !== t) return;
      this.#inflight--;
      done?.();
      while (!this.#inflight && this.#waiting.length) this.#waiting.shift()!();
    });
  }
}
