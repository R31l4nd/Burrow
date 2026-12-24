import type { SFTPWrapper } from 'ssh2';
import type { PathEntry } from '@burrow/shared';
import { HttpError } from '../http.js';
import { exec } from '../ssh/connect.js';
import { shellQuote } from '../ssh/quote.js';
import type { LiveSession } from './live.js';

// The completion helpers' work on a session's own SSH connection. Who may ask is the manager's
// (#viewedOrThrow); out of manager.ts (audit 2026-12-15 A10).

/** A completion generator's output, run in `cwd` or the session's folder. Short timeout: a slow suggestion is no suggestion. */
export async function runIn(live: LiveSession, script: string[] | string, cwd: string | null): Promise<string> {
  const cmd = Array.isArray(script) ? script.map(shellQuote).join(' ') : script;
  const dir = cwd ?? live.shell.cwd;
  const full = dir ? `cd ${shellQuote(dir)} 2>/dev/null; ${cmd}` : cmd;
  const r = await exec(live.client!, full, 5000, 512 * 1024);
  return r.stdout;
}

/** A folder's entries over SFTP, folders first; one that cannot be read is empty. */
export async function listIn(live: LiveSession, path: string, cwd: string | null): Promise<{ dir: string; entries: PathEntry[] }> {
  live.sftp ??= new Promise<SFTPWrapper>((resolve, reject) => live.client!.sftp((err, s) => (err ? reject(err) : resolve(s))));
  let sftp: SFTPWrapper;
  try {
    sftp = await live.sftp;
  } catch (err) {
    live.sftp = null;
    throw new HttpError(502, 'sftp_unavailable', (err as Error).message);
  }
  const home = await new Promise<string>((resolve) => sftp.realpath('.', (err, p) => resolve(err ? '/' : p)));
  const base = cwd ?? live.shell.cwd ?? home;
  // "~" and "~/..." are the home; "~name" (another user's) is left as typed.
  let dir = path === '~' || path.startsWith('~/') ? home + path.slice(1) : path.startsWith('/') ? path : `${base.replace(/\/$/, '')}/${path}`;
  if (!dir) dir = base;
  const list = await new Promise<{ filename: string; longname: string; attrs: { mode: number } }[]>((resolve, reject) =>
    sftp.readdir(dir, (err, l) => (err ? reject(err) : resolve(l))),
  ).catch(() => []);
  const entries = list
    .slice(0, 1000)
    .map((e) => ({
      name: e.filename,
      dir: (e.attrs.mode & 0o170000) === 0o040000,
      link: (e.attrs.mode & 0o170000) === 0o120000,
    }))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  return { dir, entries };
}
