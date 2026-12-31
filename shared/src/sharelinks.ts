import { z } from 'zod';
import { absPath } from './files.js';

// A file shared by a link (3.4): one file of a host, downloaded without
// signing in by whoever has the link, where Burrow itself can be reached (at
// home, or through WireGuard), until it expires or is stopped.

/** How long a link can work, in hours. */
export const SHARE_HOURS = [1, 24, 168, 720] as const;
export const SHARE_DEFAULT_HOURS = 168;

export const shareLinkInput = z.object({
  path: absPath,
  hours: z.number().int().refine((h) => (SHARE_HOURS as readonly number[]).includes(h)),
  password: z.string().min(4).max(200).optional(),
});
export type ShareLinkInput = z.input<typeof shareLinkInput>;

export interface ShareLink {
  id: number;
  hostId: number;
  path: string;
  name: string;
  password: boolean;
  /** Who made it. */
  by: string;
  createdAt: string;
  expiresAt: string;
  downloads: number;
  lastAt: string | null;
}

/**
 * Files no link is made for, by name: keys and what holds passwords. What is closed to operators
 * whatever they were granted (server/src/files/access.ts) and Burrow's own folders come on top.
 */
export function neverShared(path: string): boolean {
  const base = path.split('/').at(-1) ?? '';
  return /^\.env(\..+)?$|\.env$/i.test(base) || /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/.test(base) || /\.(key|ppk|p12|pfx|jks|keystore|kdbx?)$/i.test(base) || /^\.(netrc|pgpass|git-credentials|htpasswd)$/.test(base);
}
