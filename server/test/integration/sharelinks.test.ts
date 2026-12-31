import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectResult, Host, ShareLink } from '@burrow/shared';
import * as throttle from '../../src/auth/throttle.js';
import { auditLog, shareLinks, users } from '../../src/db/schema.js';
import { pruneShareLinks } from '../../src/files/sharelinks.js';
import { makeApp, setupAdmin, totpNow, type TestApp } from '../helpers.js';

// A file shared by a link (3.4), against the test sshd: what someone without an account gets with
// the link, and everything they do not get.
const SSHD_HOST = process.env.SSHD_HOST ?? '127.0.0.1';
const SSHD_PORT = Number(process.env.SSHD_PORT ?? 2299);
const D = '/home/tester/shared-by-link';

let t: TestApp;
let h: Host;
let admin: string | null;
let secret = '';

const run = (command: string) => t.json<{ stdout: string; exitCode: number }[]>('POST', '/api/snippets/run', { hostIds: [h.id], command });
const share = (file: string, more: object = {}) => t.request('POST', `/api/files/${h.id}/share-link`, { path: `${D}/${file}`, hours: 24, ...more });
const make = async (file: string, more: object = {}) => {
  const r = await share(file, more);
  expect(r.statusCode, r.body).toBe(200);
  const b = r.json() as { link: ShareLink; url: string };
  return { ...b, at: new URL(b.url).pathname };
};
/** Someone with the link and nothing else: no cookie, no Origin. */
const visit = (at: string, lang = 'en') => t.app.inject({ method: 'GET', url: at, headers: { 'accept-language': lang } });
const fetchIt = (at: string, password?: string) =>
  t.app.inject({ method: 'POST', url: at, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: password === undefined ? '' : `password=${encodeURIComponent(password)}` });
const list = () => t.json<ShareLink[]>('GET', '/api/share-links');

beforeAll(async () => {
  t = await makeApp();
  ({ secret } = await setupAdmin(t));
  admin = t.cookie;
  h = await t.json<Host>('POST', '/api/hosts', { name: 'share-host', address: SSHD_HOST, port: SSHD_PORT, username: 'tester', authMethod: 'password', password: 'burrow-test-password' });
  const r = await t.json<ConnectResult>('POST', `/api/hosts/${h.id}/test`);
  if (r.status === 'unknown_host_key') await t.json('POST', `/api/hosts/${h.id}/trust`, { fingerprint: r.fingerprint });
  await run(
    [
      `rm -rf ${D}`,
      `mkdir -p ${D}/data ${D}/.ssh ${D}/dir`,
      `printf 'hello by link' > ${D}/note.txt`,
      `printf '<script>alert(1)</script>' > '${D}/a <b>&.html'`,
      `printf 'swap me' > ${D}/swap.txt`,
      `: > ${D}/empty.txt`,
      `head -c 30000000 /dev/zero > ${D}/big.bin`,
      `echo SECRET=1 > ${D}/.env && echo SECRET=1 > ${D}/prod.env && ln -s .env ${D}/innocent.txt`,
      `echo key > ${D}/.ssh/config && echo key > ${D}/server.key`,
      `echo db > ${D}/data/burrow.db && echo x > ${D}/data/other.txt`,
    ].join(' && '),
  );
});
beforeEach(async () => {
  t.advance(30_000);
  await t.json('POST', '/api/auth/step-up/totp', { code: await totpNow(secret, t) });
});
afterAll(async () => {
  t.cookie = admin;
  await run(`rm -rf ${D}`).catch(() => {});
  await t.close();
});

describe('a file shared by a link', () => {
  it('is shown and downloaded without signing in', async () => {
    const s = await make('note.txt');
    expect(s.url).toMatch(/\/s\/[A-Za-z0-9_-]{43}$/);
    const p = await visit(s.at);
    expect(p.statusCode).toBe(200);
    expect(p.body).toContain('note.txt');
    expect(p.body).toContain('13 B');
    expect((await visit(s.at, 'nl-NL,nl;q=0.9')).body).toContain('Downloaden');
    // Looked at only (a messenger's preview): not a download.
    expect((await list()).find((x) => x.id === s.link.id)).toMatchObject({ name: 'note.txt', downloads: 0, lastAt: null, password: false });
    const f = await fetchIt(s.at);
    expect(f.statusCode).toBe(200);
    expect(f.body).toBe('hello by link');
    expect(f.headers['content-disposition']).toBe('attachment; filename="note.txt"');
    expect(f.headers['content-type']).toBe('application/octet-stream');
    expect((await fetchIt((await make('empty.txt')).at)).statusCode).toBe(200);
  });

  // Over a real connection: whether a download came to its end is only known there.
  it('is counted once it came whole, not when it was broken off, and the connections come free', async () => {
    const base = await t.app.listen({ host: '127.0.0.1', port: 0 });
    const s = await make('big.bin');
    const now = async () => (await list()).find((x) => x.id === s.link.id)!;
    // Broken off, more often than may run at once: each gives its place back.
    for (let i = 0; i < 6; i++) {
      const stop = new AbortController();
      const r = await fetch(base + s.at, { method: 'POST', signal: stop.signal });
      expect(r.status).toBe(200);
      await r.body!.getReader().read();
      stop.abort();
      await new Promise((ok) => setTimeout(ok, 100));
    }
    expect(await now()).toMatchObject({ downloads: 0, lastAt: null });
    const whole = await fetch(base + s.at, { method: 'POST' });
    expect((await whole.arrayBuffer()).byteLength).toBe(30_000_000);
    await vi.waitFor(async () => expect(await now()).toMatchObject({ downloads: 1, lastAt: expect.any(String) as string }), { timeout: 5000 });
    const rows = t.ctx.db.select().from(auditLog).where(eq(auditLog.action, 'share.download')).all();
    expect(rows.map((r) => [r.username, r.target])).toEqual([[null, `${D}/big.bin`]]);
  });

  it('nothing of a file runs as a page, and the link is not handed on', async () => {
    const s = await make('a <b>&.html');
    const p = await visit(s.at);
    expect(p.body).not.toContain('<b>');
    expect(p.headers['content-security-policy']).toContain("default-src 'none'");
    expect(p.headers['content-security-policy']).not.toContain('script-src');
    expect(p.headers['referrer-policy']).toBe('no-referrer');
    expect(p.headers['cache-control']).toBe('no-store');
    const f = await fetchIt(s.at);
    expect(f.headers['content-type']).toBe('application/octet-stream');
    expect(String(f.headers['content-disposition'])).toMatch(/^attachment/);
  });

  it('no answer after the first gives the link or the password again, and the database has neither', async () => {
    const s = await make('note.txt', { password: 'open sesame' });
    const token = s.at.slice(3);
    const seen = JSON.stringify([await list(), s.link, t.ctx.db.select().from(shareLinks).all(), t.ctx.db.select().from(auditLog).all()]);
    expect(seen).not.toContain(token);
    expect(seen).not.toContain('open sesame');
    expect(JSON.stringify(await list())).not.toMatch(/argon2|hash/i);
  });

  it('with a password: nothing about the file before it, ten wrong ones close it for a while', async () => {
    const sleep = vi.spyOn(throttle.timing, 'sleep').mockResolvedValue(undefined);
    try {
      const s = await make('note.txt', { password: 'open sesame' });
      for (const r of [await visit(s.at), await fetchIt(s.at), await fetchIt(s.at, 'wrong')]) {
        expect(r.body).not.toContain('note.txt');
        expect(r.body).not.toContain('hello by link');
        expect(r.headers['content-disposition']).toBeUndefined();
      }
      expect((await fetchIt(s.at, 'wrong')).statusCode).toBe(403);
      expect((await fetchIt(s.at, 'open sesame')).body).toBe('hello by link');
      // Sent together, no more than ten are judged.
      const many = (await Promise.all(Array.from({ length: 30 }, () => fetchIt(s.at, 'guess')))).map((r) => r.statusCode);
      expect(many.filter((c) => c === 403).length).toBeLessThanOrEqual(10);
      for (let i = 0; i < 10; i++) await fetchIt(s.at, 'guess');
      const right = await fetchIt(s.at, 'open sesame');
      expect(right.statusCode).toBe(429);
      expect(right.body).not.toContain('hello by link');
      t.advance(throttle.BLOCK_MS + 1000);
      expect((await fetchIt(s.at, 'open sesame')).body).toBe('hello by link');
    } finally {
      sleep.mockRestore();
    }
  });

  it('is refused for keys, .env files, folders and what holds Burrow\'s own data, also behind a symlink', async () => {
    for (const f of ['.env', 'prod.env', 'innocent.txt', '.ssh/config', 'server.key', 'data/burrow.db', 'data/other.txt']) {
      const r = await share(f);
      expect([f, r.statusCode, (r.json() as { error: string }).error]).toEqual([f, 403, 'not_shareable']);
    }
    expect((await share('dir')).statusCode).toBe(404);
    expect((await share('not-there')).statusCode).toBe(404);
    expect((await share('note.txt', { hours: 5000 })).statusCode).toBe(400);
  });

  it('a file replaced by a link to another one is not sent', async () => {
    const s = await make('swap.txt');
    await run(`ln -sf ${D}/.env ${D}/swap.txt`);
    const r = await fetchIt(s.at);
    expect(r.statusCode).toBe(404);
    expect(r.body).not.toContain('SECRET');
    expect(r.body).toContain('no longer where it was');
  });

  it('stopped, over or made up: the same answer, and no file', async () => {
    const s = await make('note.txt');
    await t.json('DELETE', `/api/share-links/${s.link.id}`);
    const late = await make('note.txt', { hours: 1 });
    t.advance(3600_001);
    const bodies = new Set<string>();
    for (const at of [s.at, late.at, `/s/${'A'.repeat(43)}`, '/s/short']) {
      const [g, p] = [await visit(at), await fetchIt(at)];
      expect([g.statusCode, p.statusCode]).toEqual([404, 404]);
      bodies.add(g.body).add(p.body);
    }
    expect(bodies.size).toBe(1);
    expect((await list()).map((x) => x.id)).not.toContain(late.link.id);
    pruneShareLinks({ db: t.ctx.db, now: () => Date.now() + 40 * 86_400_000 } as never);
    expect(t.ctx.db.select().from(shareLinks).all()).toEqual([]);
  });

  it('ends when its maker is no longer an admin, and with its host', async () => {
    const s = await make('note.txt');
    const me = t.ctx.db.select().from(users).all()[0]!;
    t.ctx.db.update(users).set({ role: 'operator' }).where(eq(users.id, me.id)).run();
    expect((await fetchIt(s.at)).statusCode).toBe(404);
    t.ctx.db.update(users).set({ role: 'admin' }).where(eq(users.id, me.id)).run();
    expect((await fetchIt(s.at)).body).toBe('hello by link');
    await run(`rm -rf ${D}`);
    await t.json('DELETE', `/api/hosts/${h.id}`);
    expect((await visit(s.at)).statusCode).toBe(404);
    expect(t.ctx.db.select().from(shareLinks).all()).toEqual([]);
  });
});
