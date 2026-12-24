import { expect, test, type Page } from './fixtures.js';
import { lookAt } from './checks.js';
import { signIn } from './passkey.js';

// Saved tunnels (3.2): a port of a host, or of a machine it reaches, on the
// phone's 127.0.0.1. Kept in Burrow per person, run by the Android app (a
// stand-in for its bridge here); on a computer, the ssh -L line to copy.

const SSHD_HOST = process.env.SSHD_HOST ?? 'burrow-e2e-sshd';
const MENU = 'Menu for test-sshd';

async function api<T>(page: Page, method: string, url: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ([m, u, b]) => {
      const r = await fetch(u as string, { method: m as string, headers: b === undefined ? {} : { 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) });
      if (!r.ok) throw new Error(`${m} ${u}: ${r.status} ${await r.text()}`);
      return r.json();
    },
    [method, url, body] as const,
  ) as Promise<T>;
}

async function testHost(page: Page) {
  const hosts = await api<{ id: number; name: string; address: string }[]>(page, 'GET', '/api/hosts');
  return hosts.find((h) => h.name === 'test-sshd' && h.address === SSHD_HOST)!;
}

/** This spec's tunnels gone again (a run that failed half-way left some). */
async function clean(page: Page) {
  for (const x of await api<{ id: number; name: string }[]>(page, 'GET', '/api/tunnels')) if (x.name.startsWith('e2e ')) await api(page, 'DELETE', `/api/tunnels/${x.id}`);
}

test('tunnels on a computer: saved, a phone port taken said by name, changed, the ssh line copied, removed', async ({ page, context }) => {
  await signIn(page);
  const host = await testHost(page);
  await clean(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);

  // From the host's sheet.
  await page.goto('/#/hosts');
  await page.getByRole('button', { name: MENU, exact: true }).first().click();
  await page.locator('dialog[data-tour=host-sheet]').getByTestId('host-tunnels').click();
  await expect(page).toHaveURL(new RegExp(`#/hosts/${host.id}/tunnels$`));
  await expect(page.getByTestId('tunnels-computer')).toBeVisible();
  await expect(page.getByTestId('tunnels-none')).toBeVisible();

  // A new one: the phone port follows the target's.
  await page.getByTestId('tunnel-add').click();
  const dlg = page.locator('dialog[data-tour=tunnel-edit]');
  await dlg.getByTestId('tunnel-name').fill('e2e Grafana');
  await dlg.getByTestId('tunnel-target-port').fill('3000');
  await expect(dlg.getByTestId('tunnel-local-port')).toHaveValue('3000');
  await lookAt(page, 'desktop-tunnel-edit');
  await dlg.getByTestId('tunnel-save').click();
  await expect(dlg).toBeHidden();
  const row = page.getByTestId('tunnel').filter({ hasText: 'e2e Grafana' });
  await expect(row).toContainText('127.0.0.1:3000 -> 127.0.0.1:3000');

  // A second on the same phone port: refused, with the other's name.
  await page.getByTestId('tunnel-add').click();
  await dlg.getByTestId('tunnel-name').fill('e2e Router');
  await dlg.getByTestId('tunnel-target-host').fill('192.168.1.1');
  // On 443 it opens with https, unless changed by hand (2026-12-24: a router's page on port 80 jumped to https without the phone's port).
  await expect(dlg.getByTestId('tunnel-https')).not.toBeChecked();
  await dlg.getByTestId('tunnel-target-port').fill('443');
  await expect(dlg.getByTestId('tunnel-https')).toBeChecked();
  await dlg.getByTestId('tunnel-target-port').fill('80');
  await expect(dlg.getByTestId('tunnel-https')).not.toBeChecked();
  await dlg.getByTestId('tunnel-https').check();
  await dlg.getByTestId('tunnel-target-port').fill('8080');
  await expect(dlg.getByTestId('tunnel-https')).toBeChecked();
  await dlg.getByTestId('tunnel-target-port').fill('443');
  await dlg.getByTestId('tunnel-local-port').fill('3000');
  await dlg.getByTestId('tunnel-save').click();
  await expect(page.getByTestId('toasts')).toContainText('Port 3000 on the phone is taken by e2e Grafana.');
  await dlg.getByTestId('tunnel-local-port').fill('8443');
  await dlg.getByTestId('tunnel-save').click();
  await expect(dlg).toBeHidden();
  await expect(page.getByTestId('tunnel').filter({ hasText: 'e2e Router' })).toContainText('192.168.1.1:443 -> 127.0.0.1:8443 (https)');

  // Changed.
  await row.getByTestId('tunnel-edit').click();
  await expect(dlg.getByTestId('tunnel-name')).toHaveValue('e2e Grafana');
  await dlg.getByTestId('tunnel-target-host').fill('localhost');
  await dlg.getByTestId('tunnel-save').click();
  await expect(row).toContainText('localhost:3000 -> 127.0.0.1:3000');
  expect((await api<{ name: string; targetHost: string }[]>(page, 'GET', '/api/tunnels')).find((x) => x.name === 'e2e Grafana')?.targetHost).toBe('localhost');

  // The line for this computer.
  await row.getByTestId('tunnel-copy').click();
  await expect(page.getByTestId('toasts')).toContainText('ssh line copied.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`^ssh -N -L 3000:localhost:3000 \\S+@${SSHD_HOST}( -p \\d+)?$`));
  await lookAt(page, 'desktop-tunnels');

  // Removed, after the question.
  await row.getByTestId('tunnel-remove').click();
  await page.getByTestId('confirm-ok').click();
  await expect(row).toHaveCount(0);
  await page.getByTestId('tunnel').filter({ hasText: 'e2e Router' }).getByTestId('tunnel-remove').click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('tunnels-none')).toBeVisible();
  expect((await api<{ name: string }[]>(page, 'GET', '/api/tunnels')).filter((x) => x.name.startsWith('e2e '))).toEqual([]);
});

test('tunnels in the app: started after the fingerprint and opened, stopped; a host without the direct route says where to give it', async ({ page }) => {
  await signIn(page);
  const host = await testHost(page);
  await clean(page);
  const saved = await api<{ id: number }>(page, 'POST', '/api/tunnels', { hostId: host.id, name: 'e2e Web', targetPort: 80, localPort: 8080 });

  // The app's bridge: a tunnel runs once started, its state pushed as "tunnels".
  await page.addInitScript(() => {
    type S = { id: number; state: string; message: string | null; viaWireGuard: boolean; localPort: number };
    const w = window as unknown as { BurrowAndroid: unknown; __calls: string[] };
    w.__calls = [];
    let states: S[] = [];
    const port = {
      onmessage: null as ((e: { data: string }) => void) | null,
      postMessage(raw: string) {
        const { id, method, params } = JSON.parse(raw) as { id: number; method: string; params: { id?: number } };
        let result: unknown = null;
        const push = () => setTimeout(() => port.onmessage?.({ data: JSON.stringify({ event: 'tunnels', data: states }) }), 10);
        if (method === 'info') result = { version: '3.2.0', versionCode: 30200, deviceId: 4242, deviceName: 'Pixel', profiles: true, screenshots: false, screenshotsFixed: false, shake: false };
        else if (method === 'tunnels') result = states;
        else if (method.startsWith('tunnel')) {
          w.__calls.push(`${method} ${params.id}`);
          if (method === 'tunnelStart') {
            states = [{ id: params.id!, state: 'up', message: null, viaWireGuard: false, localPort: 8080 }];
            result = { state: 'up', message: null, localPort: 8080 };
            push();
          } else if (method === 'tunnelStop') {
            states = [];
            push();
          } else if (method === 'tunnelTestIdle') {
            states = [{ id: params.id!, state: 'idle', message: 'Nothing used it for half an hour. Start it again when you need it.', viaWireGuard: false, localPort: 8080 }];
            push();
          }
          dispatchEvent(new Event('burrow-test-effect'));
        }
        setTimeout(() => port.onmessage?.({ data: JSON.stringify({ id, result }) }), 5);
      },
    };
    w.BurrowAndroid = port;
  });
  // This phone paired, the host given the direct route on it.
  let direct = [host.id];
  await page.route('**/api/auth/state', async (r) => {
    const res = await r.fetch();
    const s = (await res.json()) as { deviceId?: unknown };
    s.deviceId = 4242;
    await r.fulfill({ response: res, json: s });
  });
  await page.route('**/api/account/devices/4242/hosts', (r) => r.fulfill({ json: { hostIds: direct } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/#/hosts/${host.id}/tunnels`);
  await page.reload();
  const row = page.getByTestId('tunnel').filter({ hasText: 'e2e Web' });
  await row.getByTestId('tunnel-start').click();
  await expect(row.getByTestId('tunnel-up')).toHaveText('Open');
  const calls = () => page.evaluate(() => (window as unknown as { __calls: string[] }).__calls);
  // Up: opened in the phone's browser at once.
  await expect.poll(calls).toEqual([`tunnelStart ${saved.id}`, `tunnelOpen ${saved.id}`]);
  await lookAt(page, 'phone-tunnels-up');
  await row.getByTestId('tunnel-open').click();
  await expect.poll(calls).toContain(`tunnelOpen ${saved.id}`);
  await row.getByTestId('tunnel-stop').click();
  await expect(row.getByTestId('tunnel-start')).toBeVisible();
  expect(await calls()).toContain(`tunnelStop ${saved.id}`);
  // Nobody used it: ended by the app itself, said why (2026-12-24, the battery), not as a failure.
  await row.getByTestId('tunnel-start').click();
  await expect(row.getByTestId('tunnel-up')).toBeVisible();
  await page.evaluate((id) => (window as unknown as { BurrowAndroid: { postMessage: (s: string) => void } }).BurrowAndroid.postMessage(JSON.stringify({ id: 9999, method: 'tunnelTestIdle', params: { id } })), saved.id);
  await expect(row.getByTestId('tunnel-idle')).toContainText('Nothing used it for half an hour.');
  await expect(row.getByTestId('tunnel-start')).toBeVisible();
  // Whole, not cut at two lines beside the buttons.
  expect(await row.locator('.sub').evaluateAll((all) => all.every((x) => x.scrollHeight <= x.clientHeight + 1 && getComputedStyle(x).display === 'block'))).toBe(true);
  await lookAt(page, 'phone-tunnels-idle');

  // No direct route to this host on this phone: no Start, but where to give it.
  direct = [];
  await page.reload();
  await expect(page.getByTestId('tunnels-no-direct')).toContainText('give it the direct route first');
  await expect(row.getByTestId('tunnel-start')).toHaveCount(0);
  await lookAt(page, 'phone-tunnels-no-direct');
  await page.getByTestId('tunnels-direct-settings').click();
  await expect(page).toHaveURL(/#\/settings\/android$/);
  await api(page, 'DELETE', `/api/tunnels/${saved.id}`);
});
