import { describe, expect, it } from 'vitest';
import { AWAY_MS, hereLately, seenHere } from './presence.js';

// Sessions that call you (3.0, audit 2026-12-15 A1): a session on a computer's screen counts as seen
// only while someone is at that computer; its tab left open while they are away lets the call go out.
describe('someone looks at a session here', () => {
  const now = 1_000_000_000;
  const at = (o: Partial<Parameters<typeof seenHere>[0]>) => seenHere({ visible: true, paused: false, touch: false, lastInput: now, now, ...o });

  it('on a computer: while a key or the mouse was used lately, not once the person is away', () => {
    expect(at({ lastInput: now - 10_000 })).toBe(true);
    expect(at({ lastInput: now - AWAY_MS - 1 })).toBe(false);
  });

  it('on a phone the screen goes dark by itself: being on it is enough', () => {
    expect(at({ touch: true, lastInput: now - AWAY_MS * 10 })).toBe(true);
  });

  it('left on by itself (no touch, key or mouse for minutes) is not read; left by someone who was at it is (2026-12-24)', () => {
    expect(hereLately(now, now - 60_000)).toBe(true);
    expect(hereLately(now, now - AWAY_MS)).toBe(false);
  });

  it('a hidden page or an app in the background is never looked at', () => {
    expect(at({ visible: false })).toBe(false);
    expect(at({ touch: true, paused: true })).toBe(false);
  });
});
