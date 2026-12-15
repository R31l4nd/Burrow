import { describe, expect, it } from 'vitest';
import { logsUrl, resumePoint } from './logurl.js';

const sources = [{ hostId: 1, container: 'web' }, { hostId: 2, container: '', file: '/var/log/syslog' }];
const origin = { protocol: 'https:', host: 'burrow.example' };
const query = (u: string) => Object.fromEntries(new URL(u.replace(/^ws/, 'http')).searchParams);

describe('where a log view reads from (lib/logurl.ts, out of LogView: audit 2026-12-15 A10)', () => {
  it('the last 500 lines of each source over wss, the sources by key', () => {
    const u = logsUrl({ sources, range: 'tail', at: null, resumeFrom: null, tail: '5001', origin });
    expect(u.startsWith('wss://burrow.example/api/docker/logs/ws?')).toBe(true);
    expect(query(u)).toEqual({ t: '1:web,2::%2Fvar%2Flog%2Fsyslog', tail: '500' });
    expect(logsUrl({ sources, range: 'tail', at: null, resumeFrom: null, tail: '5001', origin: { protocol: 'http:', host: 'h:5173' } }).startsWith('ws://h:5173/')).toBe(true);
  });

  it('a time range: since then, as many as are kept; since start: each from its own', () => {
    expect(query(logsUrl({ sources, range: '1h', at: null, resumeFrom: null, tail: '5001', origin }))).toMatchObject({ since: '1h', tail: '5001' });
    expect(query(logsUrl({ sources, range: '24h', at: null, resumeFrom: null, tail: '5001', origin }))).toMatchObject({ since: '24h', tail: '5001' });
    expect(query(logsUrl({ sources, range: 'start', at: null, resumeFrom: null, tail: '5001', origin }))).toMatchObject({ since: 'start', tail: '5001' });
  });

  it('a moment (a permalink): two minutes either side, not followed', () => {
    const q = query(logsUrl({ sources, range: 'at', at: '2026-12-15T10:00:00.000Z', resumeFrom: null, tail: '5001', origin }));
    expect(q).toMatchObject({ since: '2026-12-15T09:58:00.000Z', until: '2026-12-15T10:02:00.000Z', tail: '5001', follow: '0' });
  });

  it('connected again: from where the lines stopped, except for a moment or since start', () => {
    const resumeFrom = '2026-12-15T10:00:00.5Z';
    expect(query(logsUrl({ sources, range: 'tail', at: null, resumeFrom, tail: '5001', origin }))).toMatchObject({ since: resumeFrom, tail: '5001' });
    expect(query(logsUrl({ sources, range: '15m', at: null, resumeFrom, tail: '5001', origin }))).toMatchObject({ since: resumeFrom });
    expect(query(logsUrl({ sources, range: 'start', at: null, resumeFrom, tail: '5001', origin }))).toMatchObject({ since: 'start' });
  });

  it('the point to go on from: the earliest of the sources\' last lines, only when each has one in Docker\'s time', () => {
    const a = { i: 0, ts: '2026-12-15T10:00:03Z' };
    const b = { i: 1, ts: '2026-12-15T10:00:01.123456789Z' };
    expect(resumePoint([a, { i: 0, ts: '2026-12-15T10:00:05Z' }, b], 2)).toBe(b.ts);
    expect(resumePoint([a], 2)).toBeNull();
    expect(resumePoint([a, { i: 1, ts: 'yesterday' }], 2)).toBeNull();
  });
});
