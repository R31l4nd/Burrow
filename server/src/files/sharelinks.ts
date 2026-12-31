import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import argon2 from 'argon2';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { neverShared, shareLinkInput, type ShareLink } from '@burrow/shared';
import { audit } from '../audit.js';
import * as throttle from '../auth/throttle.js';
import type { Ctx } from '../context.js';
import { randomToken, sha256 } from '../crypto.js';
import { hosts, shareLinks, users } from '../db/schema.js';
import { getHost } from '../hosts/service.js';
import { actor, contentDisposition, HttpError, idParam, parse, requireAuth } from '../http.js';
import type { FileAccessGuard } from './access.js';
import type { SftpPool } from './pool.js';
import * as fs from './service.js';

// A file shared by a link (3.4). Making one is an admin's, after a fresh
// step-up; using one needs no sign-in, so it gives as little as it can:
//
// - One address, /s/<token>: GET shows what it is, POST (its button) sends
//   the file. No second address with a token of its own: that is how a
//   password was got around in File Browser and File Browser Quantum
//   (CVE-2025-52996, CVE-2026-27611).
// - The token is 256 random bits and kept as a hash; no answer of the API
//   carries it, or the password's hash (CVE-2026-62684), again.
// - Only that file, at the real path it had: one that has become a link to
//   another is not sent. Always a download, never shown in Burrow's origin.
// - With a password, nothing about the file is said before it was given;
//   ten wrong ones close the link for a quarter of an hour.
// - It ends with its time, when stopped, and with its maker's or host's end.

type Row = typeof shareLinks.$inferSelect;
type Lang = 'en' | 'nl';

/** Downloads by link at the same moment: each holds a connection to a host. */
const MAX_AT_ONCE = 4;
/** Wrong passwords waiting for their turn, per link. */
const MAX_WAITING = 5;

const TEXT = {
  en: {
    title: 'Shared file',
    download: 'Download',
    until: (d: string) => `This link works until ${d}.`,
    locked: 'This file is protected by a password.',
    password: 'Password',
    wrong: 'That is not the password.',
    blocked: 'Too many wrong passwords. Try again in a quarter of an hour.',
    gone: 'This link does not work',
    goneWhy: 'It has expired or was stopped. Ask whoever sent it for a new one.',
    moved: 'The file is no longer where it was. Ask whoever sent the link for a new one.',
    host: 'The machine that holds the file does not answer. Try again later.',
    busy: 'Several files are being downloaded at the moment. Try again in a few minutes.',
  },
  nl: {
    title: 'Gedeeld bestand',
    download: 'Downloaden',
    until: (d: string) => `Deze link werkt tot ${d}.`,
    locked: 'Dit bestand is beveiligd met een wachtwoord.',
    password: 'Wachtwoord',
    wrong: 'Dat is niet het wachtwoord.',
    blocked: 'Te veel foute wachtwoorden. Probeer het over een kwartier opnieuw.',
    gone: 'Deze link werkt niet',
    goneWhy: 'Hij is verlopen of gestopt. Vraag een nieuwe aan wie hem stuurde.',
    moved: 'Het bestand staat niet meer waar het stond. Vraag een nieuwe link aan wie hem stuurde.',
    host: 'De machine met het bestand antwoordt niet. Probeer het later opnieuw.',
    busy: 'Er worden op dit moment meer bestanden gedownload. Probeer het over een paar minuten opnieuw.',
  },
} as const;

/** The page's language: the first the browser names that Burrow has. */
export function pageLang(header: string | undefined): Lang {
  for (const l of (header ?? '').toLowerCase().split(',')) {
    const two = l.trim().slice(0, 2);
    if (two === 'nl' || two === 'en') return two;
  }
  return 'en';
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function bytes(n: number): string {
  const units = ['B', 'kB', 'MB', 'GB', 'TB'];
  let i = 0;
  for (; n >= 1000 && i < units.length - 1; i++) n /= 1000;
  return `${i && n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

const STYLE = `:root{color-scheme:light dark;--bg:#f3f5f4;--card:#fff;--text:#18201d;--dim:#58625e;--line:#dfe3e1;--accent:#2c694d;--on:#fff;--bad:#b3261e}
@media (prefers-color-scheme:dark){:root{--bg:#111613;--card:#1b211e;--text:#e8ecea;--dim:#a3ada8;--line:#2d3531;--accent:#62b48a;--on:#0c1a13;--bad:#ff9d94}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif}
main{width:100%;max-width:420px;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:24px;display:grid;gap:12px}
h1{margin:0;font-size:1.25rem;overflow-wrap:anywhere}p{margin:0;color:var(--dim)}form{display:grid;gap:12px;margin:4px 0 0}label{display:grid;gap:4px;font-size:.9rem}
input{font:inherit;padding:10px 12px;min-height:44px;border:1px solid var(--dim);border-radius:6px;background:var(--bg);color:var(--text)}
button{font:inherit;font-weight:600;min-height:44px;border:0;border-radius:6px;background:var(--accent);color:var(--on);cursor:pointer}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.bad{color:var(--bad)}`;
const PAGE_CSP = `default-src 'none'; style-src 'sha256-${createHash('sha256').update(STYLE).digest('base64')}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;

/** A page of its own, without a script and without anything of the web app. */
function page(reply: FastifyReply, code: number, lang: Lang, heading: string, body: string): FastifyReply {
  return reply
    .code(code)
    .header('Content-Type', 'text/html; charset=utf-8')
    .send(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(TEXT[lang].title)}</title><style>${STYLE}</style></head><body><main><h1>${esc(heading)}</h1>${body}</main></body></html>`);
}

const toLink = (r: Row, by: string): ShareLink => ({
  id: r.id,
  hostId: r.hostId,
  path: r.path,
  name: r.name,
  password: r.passwordHash !== null,
  by,
  createdAt: new Date(r.createdAt).toISOString(),
  expiresAt: new Date(r.expiresAt).toISOString(),
  downloads: r.downloads,
  lastAt: r.lastAt ? new Date(r.lastAt).toISOString() : null,
});

/** Links whose time is over: nothing opens them, and they are gone from the list at once. */
export const pruneShareLinks = (ctx: Ctx): number => ctx.db.delete(shareLinks).where(lte(shareLinks.expiresAt, ctx.now())).run().changes;

export async function registerShareLinkRoutes(app: FastifyInstance, ctx: Ctx, pool: SftpPool, access: FileAccessGuard): Promise<void> {
  // ------------------------------------------------------------ an admin's

  /** Every link that works now, whoever made it: any admin can stop one. */
  app.get('/api/share-links', async (): Promise<ShareLink[]> =>
    ctx.db
      .select({ r: shareLinks, by: users.username })
      .from(shareLinks)
      .innerJoin(users, eq(users.id, shareLinks.userId))
      .innerJoin(hosts, eq(hosts.id, shareLinks.hostId))
      .where(and(gt(shareLinks.expiresAt, ctx.now()), eq(users.role, 'admin')))
      .all()
      .sort((a, b) => b.r.createdAt - a.r.createdAt || b.r.id - a.r.id)
      .map((x) => toLink(x.r, x.by)),
  );

  // The file leaves Burrow's sign-in: a fresh step-up, as for whatever else gives access.
  app.post('/api/files/:hostId/share-link', { config: { stepUp: true } }, async (req): Promise<{ link: ShareLink; url: string }> => {
    const me = requireAuth(req).user;
    const hostId = idParam(req, 'hostId');
    getHost(ctx, hostId);
    const b = parse(shareLinkInput, req.body);
    const name = posix.basename(b.path);
    const { real, size } = await pool.with(hostId, async (conn) => {
      const real = await fs.realTarget(conn.sftp, b.path);
      const st = await fs.stat(conn.sftp, real);
      if (!st || (st.mode & 0o170000) !== 0o100000) throw new HttpError(404, 'not_found', `${b.path} is not a file.`);
      if (neverShared(b.path) || neverShared(real) || (await access.secret(hostId, conn, real))) {
        throw new HttpError(403, 'not_shareable', `${name} can hold keys or passwords: Burrow makes no link for it.`);
      }
      return { real, size: st.size };
    });
    const token = randomToken();
    const r = ctx.db
      .insert(shareLinks)
      .values({
        tokenHash: sha256(token),
        userId: me.id,
        hostId,
        path: real,
        name,
        size,
        passwordHash: b.password ? await argon2.hash(b.password, { type: argon2.argon2id }) : null,
        createdAt: ctx.now(),
        expiresAt: ctx.now() + b.hours * 3_600_000,
      })
      .returning()
      .get();
    audit(ctx, actor(req), 'share.create', b.path, { hostId, hours: b.hours, password: !!b.password });
    return { link: toLink(r, me.username), url: `${ctx.config.origin}/s/${token}` };
  });

  app.delete('/api/share-links/:id', async (req) => {
    const id = idParam(req);
    const r = ctx.db.select().from(shareLinks).where(eq(shareLinks.id, id)).get();
    if (!r) throw new HttpError(404, 'not_found', 'No such link.');
    ctx.db.delete(shareLinks).where(eq(shareLinks.id, id)).run();
    audit(ctx, actor(req), 'share.stop', r.path, { hostId: r.hostId });
    return { ok: true };
  });

  // ------------------------------------------------- whoever has the link

  /** The link as it is now, or undefined: unknown, over, or its maker no longer an admin. */
  const find = (req: FastifyRequest): Row | undefined => {
    const token = (req.params as { token: string }).token;
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
    return ctx.db
      .select({ r: shareLinks })
      .from(shareLinks)
      .innerJoin(users, eq(users.id, shareLinks.userId))
      .innerJoin(hosts, eq(hosts.id, shareLinks.hostId))
      .where(and(eq(shareLinks.tokenHash, sha256(token)), gt(shareLinks.expiresAt, ctx.now()), eq(users.role, 'admin')))
      .get()?.r;
  };

  const show = (reply: FastifyReply, lang: Lang, r: Row, code = 200, trouble = '') => {
    const T = TEXT[lang];
    const until = new Intl.DateTimeFormat(lang === 'nl' ? 'nl' : 'en-GB', { dateStyle: 'long', timeStyle: 'short' }).format(r.expiresAt);
    const bad = trouble ? `<p class="bad" role="alert">${esc(trouble)}</p>` : '';
    const form = (inner: string) => `<form method="post">${inner}<button>${T.download}</button></form>`;
    if (r.passwordHash) return page(reply, code, lang, T.title, `<p>${T.locked}</p>${bad}${form(`<label>${T.password}<input type="password" name="password" required autocomplete="off"></label>`)}`);
    return page(reply, code, lang, r.name, `<p>${bytes(r.size)}</p><p>${esc(T.until(until))}</p>${bad}${form('')}`);
  };
  const gone = (reply: FastifyReply, lang: Lang) => page(reply, 404, lang, TEXT[lang].gone, `<p>${TEXT[lang].goneWhy}</p>`);

  // One password at a time per link: sent together they all passed before the first had counted.
  const turn = new Map<string, { last: Promise<unknown>; waiting: number }>();
  async function judged(r: Row, given: string): Promise<'ok' | 'wrong' | 'blocked'> {
    const key = `share:${r.tokenHash.slice(0, 32)}`;
    const q = turn.get(key) ?? { last: Promise.resolve(), waiting: 0 };
    if (q.waiting >= MAX_WAITING) return 'blocked';
    q.waiting++;
    turn.set(key, q);
    const mine = q.last.then(async () => {
      const s = throttle.check(ctx, [key]);
      if (s.blockedUntil) return 'blocked' as const;
      if (s.delayMs) await throttle.timing.sleep(s.delayMs);
      if (await argon2.verify(r.passwordHash!, given)) {
        throttle.succeed(ctx, [key]);
        return 'ok' as const;
      }
      throttle.fail(ctx, [key]);
      return 'wrong' as const;
    });
    q.last = mine.catch(() => {});
    try {
      return await mine;
    } finally {
      if (!--q.waiting) turn.delete(key);
    }
  }

  let sending = 0;

  await app.register(async (s) => {
    s.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 4096 }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));
    s.addHook('onRequest', async (_req, reply) => {
      reply.header('Content-Security-Policy', PAGE_CSP);
      reply.header('Cache-Control', 'no-store');
      // The link itself is the key: never handed on as a referrer.
      reply.header('Referrer-Policy', 'no-referrer');
      reply.header('X-Robots-Tag', 'noindex, nofollow');
    });

    // Only shows: a messenger that looks the link up for a preview downloads nothing.
    s.get('/s/:token', { config: { auth: 'public' } }, async (req, reply) => {
      const lang = pageLang(req.headers['accept-language']);
      const r = find(req);
      return r ? show(reply, lang, r) : gone(reply, lang);
    });

    s.post('/s/:token', { config: { auth: 'public' } }, async (req, reply) => {
      const lang = pageLang(req.headers['accept-language']);
      const T = TEXT[lang];
      const r = find(req);
      if (!r) return gone(reply, lang);
      if (r.passwordHash) {
        const given = (req.body as { password?: unknown } | null | undefined)?.password;
        const answer = await judged(r, typeof given === 'string' ? given : '');
        if (answer !== 'ok') return show(reply, lang, r, answer === 'blocked' ? 429 : 403, answer === 'blocked' ? T.blocked : T.wrong);
      }
      if (sending >= MAX_AT_ONCE) return show(reply, lang, r, 503, T.busy);
      sending++;
      try {
        return await pool.with(r.hostId, async ({ sftp }) => {
          const st = (await fs.realTarget(sftp, r.path)) === r.path ? await fs.stat(sftp, r.path) : null;
          if (!st || (st.mode & 0o170000) !== 0o100000) return show(reply, lang, r, 404, T.moved);
          reply.header('Content-Type', 'application/octet-stream');
          reply.header('Content-Disposition', contentDisposition('attachment', r.name));
          reply.header('Content-Length', st.size);
          const done = new Promise<void>((resolve) => reply.raw.on('close', resolve));
          reply.send(st.size ? sftp.createReadStream(r.path, { start: 0, end: st.size - 1 }) : '');
          // The connection stays in use until the file is over, or the visitor gone.
          await done;
          if (reply.raw.writableFinished) {
            ctx.db.update(shareLinks).set({ downloads: sql`${shareLinks.downloads} + 1`, lastAt: ctx.now() }).where(eq(shareLinks.id, r.id)).run();
            audit(ctx, { userId: null, username: null, ip: req.ip }, 'share.download', r.path, { hostId: r.hostId });
          }
          return reply;
        });
      } catch (err) {
        if (reply.sent) throw err;
        ctx.log.warn(`share link ${r.id}: ${(err as Error).message}`);
        return show(reply, lang, r, 502, T.host);
      } finally {
        sending--;
      }
    });
  });
}
