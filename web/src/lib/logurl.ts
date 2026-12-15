// Where a log view reads from: the socket's address for its sources and range, and the point to
// go on from after the connection was lost. Out of components/LogView.svelte (audit 2026-12-15 A10).
import { targetKey, type LogTarget } from '@burrow/shared';

export type LogRange = 'tail' | 'start' | '15m' | '1h' | '24h' | 'at';

const TS = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,9})?)?(Z|[+-]\d\d:\d\d)$/;

/**
 * Connected again after a gap: from where each source's lines stopped, not the last 500 again
 * (more than 500 meanwhile were lost without a word, AUDIT2 UI-09). The earliest of the sources'
 * last times; none when a source has no line yet or a time is not Docker's.
 */
export function resumePoint(lines: readonly { i: number; ts: string }[], sources: number): string | null {
  const last = new Map<number, string>();
  for (const l of lines) last.set(l.i, l.ts);
  if (last.size < sources) return null;
  const all = [...last.values()];
  if (!all.every((ts) => TS.test(ts))) return null;
  return all.sort()[0]!;
}

/** The logs socket's address: `tail` lines of each source are kept, one more says there were more. */
export function logsUrl(o: { sources: readonly LogTarget[]; range: LogRange; at: string | null | undefined; resumeFrom: string | null; tail: string; origin: { protocol: string; host: string } }): string {
  const { range, at, resumeFrom, tail } = o;
  const q = new URLSearchParams({ t: o.sources.map((s) => targetKey(s)).join(',') });
  if (resumeFrom && (range === 'tail' || range === '15m' || range === '1h' || range === '24h')) {
    q.set('since', resumeFrom);
    q.set('tail', tail);
  } else if (range === 'at' && at) {
    const d = Date.parse(at);
    q.set('since', new Date(d - 120_000).toISOString());
    q.set('until', new Date(d + 120_000).toISOString());
    q.set('tail', tail);
    q.set('follow', '0');
  } else if (range === 'start') {
    // Each source since its own last start, looked up on its host: a view of 40 merged
    // containers has no one start time, and the range could not be chosen there (report c8d284).
    q.set('since', 'start');
    q.set('tail', tail);
  } else if (range === '15m' || range === '1h' || range === '24h') {
    q.set('since', range === '24h' ? '24h' : range);
    q.set('tail', tail);
  } else {
    q.set('tail', '500');
  }
  const proto = o.origin.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${o.origin.host}/api/docker/logs/ws?${q.toString()}`;
}
