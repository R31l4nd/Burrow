import { beforeEach, describe, expect, it, vi } from 'vitest';

// A waiting session looked at: this browser's notification of it goes (3.3), and one that no longer
// waits (answered on another device) too, but not one that came while Burrow was being asked.

interface N {
  tag: string;
  timestamp: number;
  close: () => void;
}
const page = vi.hoisted(() => {
  const shown: N[] = [];
  const window = { addEventListener() {}, PushManager: class {}, Notification: { permission: 'granted' } };
  Object.assign(globalThis, {
    window,
    Notification: window.Notification,
    document: { documentElement: { lang: 'en' }, hidden: false },
    location: { hash: '', href: '', protocol: 'http:', host: 'burrow.test' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  const serviceWorker = { getRegistration: async () => ({ getNotifications: async () => [...shown] }) };
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0', language: 'en', serviceWorker }, configurable: true });
  return { shown };
});

const { closeAnswered, closeCallNotice } = await import('./push.svelte.js');

const add = (tag: string, timestamp: number) => {
  const n: N = { tag, timestamp, close: () => void page.shown.splice(page.shown.indexOf(n), 1) };
  page.shown.push(n);
};
const tags = () => page.shown.map((n) => n.tag);

beforeEach(() => {
  page.shown.length = 0;
  add('sessions:/term/a', 100);
  add('sessions:/term/b', 100);
  add('alerts:/alerts', 100);
});

describe("this browser's notifications of sessions that called", () => {
  it('the one looked at goes, the others and an alert stay', async () => {
    closeCallNotice('a');
    await vi.waitFor(() => expect(tags()).toEqual(['sessions:/term/b', 'alerts:/alerts']));
  });

  it('answered elsewhere: gone at the next look; one that came after the question stays', async () => {
    add('sessions:/term/new', 300);
    closeAnswered(['b'], 200);
    await vi.waitFor(() => expect(tags()).toEqual(['sessions:/term/b', 'alerts:/alerts', 'sessions:/term/new']));
  });
});
