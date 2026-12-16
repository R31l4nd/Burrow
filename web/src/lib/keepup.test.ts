import { describe, expect, it } from 'vitest';
import { keepUp } from './keepup.js';
import type { WidgetState } from './android.js';

const w = (o: Partial<WidgetState> = {}): WidgetState => ({ away: 'tunnel', placed: true, every: 15, notify: true, home: 'ask', push: false, tunnel: true, ...o });

describe('what the settings for keeping up come to (Settings -> Android, 3.1)', () => {
  it('at home, away and for the notifications: a line each, the interval where it is asked', () => {
    expect(keepUp(w())).toEqual([['android.sumHomeAsk', 15], ['android.sumAwayTunnel', 15], ['android.sumNotifyChecks']]);
    expect(keepUp(w({ home: 'live', every: 60, away: 'last' }))).toEqual([['android.sumHomeLive'], ['android.sumAwayLast'], ['android.sumNotifyChecks']]);
  });

  it('away through the tunnel without a tunnel set up: said so', () => {
    expect(keepUp(w({ tunnel: false }))[1]).toEqual(['android.sumAwayNoTunnel']);
  });

  it('with ntfy the notifications come that way; the widget by push away', () => {
    expect(keepUp(w({ push: true, away: 'push' }))).toEqual([['android.sumHomeAsk', 15], ['android.sumAwayPush'], ['android.sumNotifyPush']]);
    expect(keepUp(w({ notify: false })).at(-1)).toEqual(['android.sumNotifyOff']);
  });

  it('no widget and nothing to notify: nothing to keep up, whatever is chosen', () => {
    expect(keepUp(w({ placed: false, notify: false, home: 'live' }))).toEqual([['android.sumNothing']]);
    expect(keepUp(w({ placed: false, push: true }))).toEqual([['android.sumNothing']]);
    // An older app (no home, push, tunnel): asked, as before.
    expect(keepUp({ away: 'tunnel', placed: true })).toEqual([['android.sumHomeAsk', 15], ['android.sumAwayTunnel', 15], ['android.sumNotifyOff']]);
  });
});
