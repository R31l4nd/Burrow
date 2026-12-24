import { describe, expect, it } from 'vitest';
import { HostRetry } from '../../src/terminal/retry.js';

const MIN = 60_000;

describe('a host a sweep could not reach', () => {
  it('is tried again after 5 minutes, then twice as long each time, at most 6 hours', () => {
    const r = new HostRetry();
    let now = 0;
    const waited: number[] = [];
    for (let i = 0; i < 9; i++) {
      r.failed(1, now);
      const from = now;
      while (r.waits(1, now)) now += MIN;
      waited.push((now - from) / MIN);
    }
    expect(waited).toEqual([5, 10, 20, 40, 80, 160, 320, 360, 360]);
  });

  it('holds back no other host, and starts over once reached', () => {
    const r = new HostRetry();
    r.failed(1, 0);
    r.failed(1, 5 * MIN);
    expect(r.waits(2, 5 * MIN)).toBe(false);
    r.reached(1);
    expect(r.waits(1, 5 * MIN)).toBe(false);
    r.failed(1, 5 * MIN);
    expect(r.waits(1, 9 * MIN)).toBe(true);
    expect(r.waits(1, 10 * MIN)).toBe(false);
  });
});
