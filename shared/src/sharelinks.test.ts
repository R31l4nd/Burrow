import { describe, expect, it } from 'vitest';
import { neverShared, SHARE_DEFAULT_HOURS, SHARE_HOURS, shareLinkInput } from './sharelinks.js';

describe('a file shared by a link', () => {
  it('no link for keys and files with passwords, by their name', () => {
    for (const p of ['/srv/app/.env', '/srv/app/.env.production', '/srv/app/prod.env', '/home/x/id_ed25519', '/home/x/id_ecdsa_sk', '/etc/ssl/site.key', '/home/x/Passwords.KDBX', '/home/x/.netrc', '/home/x/.pgpass', '/home/x/.git-credentials', '/srv/www/.htpasswd']) {
      expect([p, neverShared(p)]).toEqual([p, true]);
    }
  });

  it('other files get one, also when a folder or a part of the name looks like those', () => {
    for (const p of ['/home/x/notes.txt', '/srv/.env.d/readme.md', '/home/x/environment.txt', '/home/x/id_ed25519.pub', '/home/x/keyboard.png', '/srv/site.key/index.html', '/']) {
      expect([p, neverShared(p)]).toEqual([p, false]);
    }
  });

  it('works for one of the offered times, with a password of four characters or none', () => {
    expect(SHARE_HOURS).toContain(SHARE_DEFAULT_HOURS);
    const ok = (more: object) => shareLinkInput.safeParse({ path: '/a.txt', hours: 24, ...more }).success;
    expect(ok({})).toBe(true);
    expect(ok({ password: 'four' })).toBe(true);
    expect(ok({ password: 'abc' })).toBe(false);
    expect(ok({ hours: 25 })).toBe(false);
    expect(ok({ hours: 1e9 })).toBe(false);
    expect(ok({ path: 'a.txt' })).toBe(false);
  });
});
