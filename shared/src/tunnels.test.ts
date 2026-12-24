import { describe, expect, it } from 'vitest';
import { opensWithHttps, suggestLocalPort, tunnelInput } from './tunnels.js';

describe('saved tunnels (3.2)', () => {
  it("a new tunnel's phone port: the target's own when free and allowed, else the next free one from 8000", () => {
    expect(suggestLocalPort(3000, [])).toBe(3000);
    expect(suggestLocalPort(3000, [3000])).toBe(8000);
    // Below 1024 only the system may open a port on the phone.
    expect(suggestLocalPort(80, [])).toBe(8000);
    expect(suggestLocalPort(443, [8000, 8001])).toBe(8002);
  });

  it('every phone port taken from 8000 up: the lowest allowed one, refused when saved', () => {
    const all = Array.from({ length: 65535 - 8000 + 1 }, (_, i) => 8000 + i);
    expect(suggestLocalPort(80, all)).toBe(1024);
  });

  it('knows the ports that open with https', () => {
    expect([443, 8443, 8006].map(opensWithHttps)).toEqual([true, true, true]);
    expect([80, 3000, 8080, 44].map(opensWithHttps)).toEqual([false, false, false, false]);
  });

  it('takes a host name or address as the host sees it, not a command; 127.0.0.1 when none is given', () => {
    expect(tunnelInput.parse({ hostId: 1, name: ' Web ', targetPort: 80, localPort: 8080 })).toEqual({ hostId: 1, name: 'Web', targetHost: '127.0.0.1', targetPort: 80, localPort: 8080, https: false });
    expect(tunnelInput.safeParse({ hostId: 1, name: 'x', targetHost: '[fd00::1]', targetPort: 80, localPort: 8080 }).success).toBe(true);
    expect(tunnelInput.safeParse({ hostId: 1, name: 'x', targetHost: 'a;b', targetPort: 80, localPort: 8080 }).success).toBe(false);
    expect(tunnelInput.safeParse({ hostId: 1, name: 'x', targetPort: 80, localPort: 80 }).success).toBe(false);
  });
});
