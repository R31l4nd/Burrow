import { createDecipheriv, createECDH, hkdfSync } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConnectResult, Host, TerminalSessionInfo, WidgetSummary } from '@burrow/shared';
import { makeApp, openTerminal, setupAdmin, type TestApp } from '../helpers.js';

// Sessions that call you (3.0): a program's bell or notification in a session no one looks at
// marks it "waiting for you" and tells its owner's devices; looking or typing answers it.
// Against the throwaway sshd from test/sshd.

const SSHD_HOST = process.env.SSHD_HOST ?? '127.0.0.1';
const SSHD_PORT = Number(process.env.SSHD_PORT ?? 2299);

const device = createECDH('prime256v1');
device.generateKeys();
const auth = Buffer.alloc(16, 7);

/** What a push said, opened with the device's keys (as in push.test.ts). */
function open(body: Buffer): { title: string; body: string; page: string; topic: string; close?: { topic: string; page: string } } {
  const salt = body.subarray(0, 16);
  const asPublic = body.subarray(21, 21 + body[20]!);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), device.getPublicKey(), asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', device.computeSecret(asPublic), auth, info, 32));
  const key = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const rec = body.subarray(21 + body[20]!);
  const d = createDecipheriv('aes-128-gcm', key, nonce);
  d.setAuthTag(rec.subarray(rec.length - 16));
  return JSON.parse(Buffer.concat([d.update(rec.subarray(0, rec.length - 16)), d.final()]).subarray(0, -1).toString());
}

const sent: Buffer[] = [];
let t: TestApp;
let host: Host;
const dbFile = join(mkdtempSync(join(tmpdir(), 'burrow-calls-')), 'burrow.db');
const app = () =>
  makeApp({
    dbFile,
    send: {
      fetch: async (_url, init) => {
        sent.push(Buffer.from(init!.body as Uint8Array));
        return new Response(null, { status: 201 });
      },
    },
  });

beforeAll(async () => {
  t = await app();
  await setupAdmin(t);
  host = await t.json<Host>('POST', '/api/hosts', { name: 'calling', address: SSHD_HOST, port: SSHD_PORT, username: 'tester', authMethod: 'password', password: 'burrow-test-password', tmux: 'never' });
  const r = await t.json<ConnectResult>('POST', `/api/hosts/${host.id}/test`);
  if (r.status === 'unknown_host_key') await t.json('POST', `/api/hosts/${host.id}/trust`, { fingerprint: r.fingerprint });
  await t.json('POST', '/api/push/devices', { kind: 'unifiedpush', label: 'Phone', endpoint: 'https://push.example.net/up/calls', p256dh: device.getPublicKey().toString('base64url'), auth: auth.toString('base64url'), lang: 'en' });
});
afterAll(async () => {
  await t.close();
});

const info = (id: string) => t.json<TerminalSessionInfo>('GET', `/api/terminal/sessions/${id}`);

describe('a session that calls', () => {
  it("out of sight: waiting for you with the program's words, its owner told once a minute; looking answers it", async () => {
    const s = await t.json<TerminalSessionInfo>('POST', '/api/terminal/sessions', { hostId: host.id });
    expect(s).toMatchObject({ attention: null, notify: true });
    const a = await openTerminal(t, s.id);
    await a.waitFor((m) => m.t === 'snapshot');
    // Kept connected, out of sight (another tab): not seen.
    a.send({ t: 'seen', on: false });
    const before = sent.length;
    a.send({ t: 'input', d: "sleep 1; printf '\\033]9;Claude needs your permission\\007'\r" });
    await expect.poll(async () => (await info(s.id)).attention?.text, { timeout: 10_000 }).toBe('Claude needs your permission');
    await expect.poll(() => sent.length).toBe(before + 1);
    // In the owner's list of sessions waiting for them (the badges).
    expect(await t.json('GET', '/api/terminal/calls')).toEqual([{ id: s.id, name: 'calling', at: expect.any(String), text: 'Claude needs your permission' }]);
    // In what the app reads when it checks now and then instead of push (3.0).
    expect((await t.json<WidgetSummary>('GET', '/api/widget')).calls).toEqual([{ id: s.id, name: 'calling', at: expect.any(String), text: 'Claude needs your permission' }]);
    expect(open(sent.at(-1)!)).toMatchObject({ title: 'calling: waiting for you', body: 'The program says: "Claude needs your permission"', page: `/term/${s.id}`, topic: 'sessions' });

    // Again within the minute: still waiting, not told twice.
    a.send({ t: 'input', d: "sleep 1; printf '\\a'\r" });
    await expect.poll(async () => (await info(s.id)).attention?.text, { timeout: 10_000 }).toBe(null);
    expect((await info(s.id)).attention).not.toBeNull();
    expect(sent.length).toBe(before + 1);

    // Looked at: answered.
    a.send({ t: 'seen', on: true });
    await expect.poll(async () => (await info(s.id)).attention).toBeNull();
    a.close();
    await a.closed;
    await t.request('DELETE', `/api/terminal/sessions/${s.id}`);
  });

  it('on a screen someone looks at: nothing to call for; typing answers a call', async () => {
    const s = await t.json<TerminalSessionInfo>('POST', '/api/terminal/sessions', { hostId: host.id });
    const a = await openTerminal(t, s.id);
    await a.waitFor((m) => m.t === 'snapshot');
    a.send({ t: 'seen', on: true });
    const before = sent.length;
    a.send({ t: 'input', d: "printf 'rang\\a'; echo done-$((6*7))\r" });
    await a.waitFor((m) => m.t === 'output' && m.d.includes('done-42'));
    expect((await info(s.id)).attention).toBeNull();
    // Out of sight, it calls; typed into, it is answered.
    a.send({ t: 'seen', on: false });
    t.advance(61_000);
    a.send({ t: 'input', d: "sleep 1; printf '\\a'\r" });
    await expect.poll(async () => (await info(s.id)).attention, { timeout: 10_000 }).not.toBeNull();
    a.send({ t: 'input', d: 'true\r' });
    await expect.poll(async () => (await info(s.id)).attention).toBeNull();
    expect(sent.length).toBe(before + 1);
    a.close();
    await a.closed;
    await t.request('DELETE', `/api/terminal/sessions/${s.id}`);
  });

  it("inside Burrow's tmux too: its bell, and a notification a program wraps for tmux's passthrough", async () => {
    const s = await t.json<TerminalSessionInfo>('POST', '/api/terminal/sessions', { hostId: host.id, tmux: 'always' });
    expect(s.mode).toBe('tmux');
    const a = await openTerminal(t, s.id);
    await a.waitFor((m) => m.t === 'snapshot');
    a.send({ t: 'input', d: "sleep 1; printf '\\a'\r" });
    await expect.poll(async () => (await info(s.id)).attention, { timeout: 10_000 }).not.toBeNull();
    a.send({ t: 'input', d: "clear; sleep 1; printf '\\033Ptmux;\\033\\033]9;Through tmux\\007\\033\\\\'\r" });
    await expect.poll(async () => (await info(s.id)).attention?.text, { timeout: 10_000 }).toBe('Through tmux');
    a.close();
    await a.closed;
    await t.request('DELETE', `/api/terminal/sessions/${s.id}`);
  });

  it('after a restart of Burrow, a session in its tmux is attached again by itself and still calls; one turned off is left alone', async () => {
    const s = await t.json<TerminalSessionInfo>('POST', '/api/terminal/sessions', { hostId: host.id, tmux: 'always' });
    const quiet = await t.json<TerminalSessionInfo>('POST', '/api/terminal/sessions', { hostId: host.id, tmux: 'always' });
    await t.json('PUT', `/api/terminal/sessions/${quiet.id}/notify`, { on: false });
    const a = await openTerminal(t, s.id);
    await a.waitFor((m) => m.t === 'snapshot');
    a.send({ t: 'input', d: "sleep 6; printf '\\a'\r" });
    await new Promise((r) => setTimeout(r, 300));
    // Restarted: no one opens it again.
    const cookie = t.cookie;
    await t.close();
    t = await app();
    t.cookie = cookie;
    expect((await info(s.id)).attached).toBe(false);
    const before = sent.length;
    await t.terminals.keepCalling();
    expect((await info(s.id)).attached).toBe(true);
    expect((await info(quiet.id)).attached).toBe(false);
    await expect.poll(async () => (await info(s.id)).attention, { timeout: 15_000 }).not.toBeNull();
    await expect.poll(() => sent.length).toBe(before + 1);
    expect(open(sent.at(-1)!)).toMatchObject({ body: 'The terminal rang its bell.', page: `/term/${s.id}` });
    await t.request('DELETE', `/api/terminal/sessions/${s.id}`);
    await t.request('DELETE', `/api/terminal/sessions/${quiet.id}`);
  });

  it('attached again after its connection was lost: still waiting for you, and not told twice within the minute (audit 2026-12-15 A3)', async () => {
    const s = await t.json<TerminalSessionInfo>('POST', '/api/terminal/sessions', { hostId: host.id, tmux: 'always' });
    const a = await openTerminal(t, s.id);
    await a.waitFor((m) => m.t === 'snapshot');
    const before = sent.length;
    // Out of sight it rings, its connection is lost (tmux detached on the host), and a bit later it rings again.
    a.send({ t: 'input', d: "(sleep 5; printf '\\033Ptmux;\\033\\033]9;Again\\007\\033\\\\') & sleep 1; printf '\\a'; sleep 1; tmux -L burrow detach-client\r" });
    // The viewer never said it looks (no seen): out of sight. The host detaching ends its connection.
    expect(await a.waitFor((m) => m.t === 'exit', 15_000)).toMatchObject({ reason: 'lost' });
    await expect.poll(() => sent.length, { timeout: 10_000 }).toBe(before + 1);
    await expect.poll(async () => (await info(s.id)).attached, { timeout: 10_000 }).toBe(false);
    const first = (await info(s.id)).attention;
    expect(first).not.toBeNull();
    expect((await t.json<{ id: string }[]>('GET', '/api/terminal/calls')).map((c) => c.id)).toContain(s.id);
    await t.terminals.keepCalling();
    expect((await info(s.id)).attached).toBe(true);
    expect((await info(s.id)).attention).toEqual(first);
    await expect.poll(async () => (await info(s.id)).attention?.text, { timeout: 15_000 }).toBe('Again');
    await new Promise((r) => setTimeout(r, 500));
    expect(sent.length).toBe(before + 1);
    await t.request('DELETE', `/api/terminal/sessions/${s.id}`);
  });

  it('turned off for one session: it still waits for you, its owner is not told', async () => {
    const s = await t.json<TerminalSessionInfo>('POST', '/api/terminal/sessions', { hostId: host.id });
    expect((await t.json<TerminalSessionInfo>('PUT', `/api/terminal/sessions/${s.id}/notify`, { on: false })).notify).toBe(false);
    const a = await openTerminal(t, s.id);
    await a.waitFor((m) => m.t === 'snapshot');
    const before = sent.length;
    t.advance(61_000);
    a.send({ t: 'input', d: "sleep 1; printf '\\033]777;notify;Build;done\\007'\r" });
    await expect.poll(async () => (await info(s.id)).attention?.text, { timeout: 10_000 }).toBe('Build: done');
    expect(sent.length).toBe(before);
    a.close();
    await a.closed;
    await t.request('DELETE', `/api/terminal/sessions/${s.id}`);
  });
});

// The user, 2026-12-24: Claude Code rings a minute after its answer; read and left within that minute, the
// phone still said a terminal waited, for what had been read.
describe('what someone read before they left', () => {
  const running = async (d: string) => {
    const s = await t.json<TerminalSessionInfo>('POST', '/api/terminal/sessions', { hostId: host.id });
    const a = await openTerminal(t, s.id);
    await a.waitFor((m) => m.t === 'snapshot');
    a.send({ t: 'seen', on: true });
    a.send({ t: 'input', d: `echo answer-$((6*7)); ${d}\r` });
    await a.waitFor((m) => m.t === 'output' && m.d.includes('answer-42'));
    t.advance(61_000);
    return { s, a, before: sent.length };
  };
  const end = async (x: Awaited<ReturnType<typeof running>>) => {
    x.a.close();
    await x.a.closed;
    await t.request('DELETE', `/api/terminal/sessions/${x.s.id}`);
  };

  it('a bell about it is no call; left without reading it (the person away) it is', async () => {
    const [read, away] = await Promise.all([running("sleep 3; printf '\\a'; sleep 60"), running("sleep 3; printf '\\a'; sleep 60")]);
    const before = sent.length;
    read.a.send({ t: 'seen', on: false, read: true });
    away.a.send({ t: 'seen', on: false, read: false });
    await expect.poll(async () => (await info(away.s.id)).attention, { timeout: 10_000 }).not.toBeNull();
    // The one read rang at about the same time, and is looked at again 1.5 s later.
    await new Promise((r) => setTimeout(r, 3500));
    expect((await info(read.s.id)).attention).toBeNull();
    expect(sent.slice(before).map((b) => open(b).page)).toEqual([`/term/${away.s.id}`]);
    await Promise.all([end(read), end(away)]);
  });

  it('something new on the screen is a call, also when it is drawn just after the bell', async () => {
    const x = await running("sleep 3; printf '\\a'; sleep 0.7; echo May I run the tests?; sleep 60");
    x.a.send({ t: 'seen', on: false, read: true });
    await expect.poll(async () => (await info(x.s.id)).attention, { timeout: 10_000 }).not.toBeNull();
    await expect.poll(() => sent.length).toBe(x.before + 1);
    await end(x);
  });

  it('looked at anywhere, its notification goes from the phone that can take it away', async () => {
    const d = await t.json<{ id: number }>('POST', '/api/push/devices', { kind: 'unifiedpush', label: 'New app', endpoint: 'https://push.example.net/up/closes', p256dh: device.getPublicKey().toString('base64url'), auth: auth.toString('base64url'), lang: 'en', closes: true });
    const x = await running("sleep 1; printf '\\a'; sleep 60");
    x.a.send({ t: 'seen', on: false });
    // Both phones told; only the one whose app knows how is told to take it away.
    await expect.poll(() => sent.length, { timeout: 10_000 }).toBe(x.before + 2);
    x.a.send({ t: 'seen', on: true });
    await expect.poll(() => sent.length).toBe(x.before + 3);
    expect(open(sent.at(-1)!)).toEqual({ close: { topic: 'sessions', page: `/term/${x.s.id}` } });
    // Looked at again: nothing more to take away.
    x.a.send({ t: 'seen', on: false });
    x.a.send({ t: 'seen', on: true });
    await new Promise((r) => setTimeout(r, 500));
    expect(sent.length).toBe(x.before + 3);
    await end(x);
    await t.request('DELETE', `/api/push/devices/${d.id}`);
  });
});
