import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from './fixtures.js';
import { lookAt } from './checks.js';
import { signIn } from './passkey.js';

// A file shared by a link (3.4): made from its menu, used by someone who is
// not signed in, seen and stopped on Files.

const SSHD_HOST = process.env.SSHD_HOST ?? 'burrow-e2e-sshd';
const DIR = '/home/tester/e2e-share';
const FILE = 'shared by link.txt';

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

/** Signed in, with a file of this spec's own and none of its links left. */
async function ready(page: Page): Promise<number> {
  await signIn(page);
  const hosts = await api<{ id: number; name: string; address: string }[]>(page, 'GET', '/api/hosts');
  const host = hosts.find((h) => h.name === 'test-sshd' && h.address === SSHD_HOST)!.id;
  await api(page, 'POST', '/api/snippets/run', { hostIds: [host], command: `mkdir -p ${DIR} && printf 'hello by link' > '${DIR}/${FILE}' && echo S=1 > ${DIR}/.env` });
  for (const l of await api<{ id: number; path: string }[]>(page, 'GET', '/api/share-links')) if (l.path.startsWith(DIR)) await api(page, 'DELETE', `/api/share-links/${l.id}`);
  return host;
}

const sheet = (page: Page) => page.locator('dialog[data-tour=file-sheet]');
async function openForm(page: Page, host: number, name: string) {
  await page.goto(`/#/files/${host}?p=${encodeURIComponent(DIR)}`);
  await page.getByRole('button', { name: `Menu for ${name}`, exact: true }).click();
  await sheet(page).getByTestId('share-link').click();
}

test('a file shared with a link: made with a password, downloaded by someone not signed in, seen on Files and stopped there', async ({ page, context, browser }) => {
  const host = await ready(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openForm(page, host, FILE);
  await expect(sheet(page).getByTestId('share-hours')).toHaveValue('168');
  await sheet(page).getByTestId('share-hours').selectOption('24');
  await sheet(page).getByTestId('share-password').fill('open sesame');
  await lookAt(page, 'share-link-form');
  await sheet(page).getByTestId('share-go').click();
  await expect(sheet(page).getByTestId('share-made')).toContainText('Tell the password separately');
  await lookAt(page, 'share-link-made');
  const url = await sheet(page).getByTestId('share-url').inputValue();
  expect(url).toMatch(/^https?:\/\/[^/]+\/s\/[A-Za-z0-9_-]{43}$/);
  await sheet(page).getByTestId('share-go').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(url);

  // Someone else: a browser that never signed in here, on a phone, in Dutch.
  const other = await browser.newContext({ locale: 'nl-NL', viewport: { width: 343, height: 640 } });
  try {
    const p = await other.newPage();
    await p.goto(url);
    await expect(p.getByText('Dit bestand is beveiligd met een wachtwoord.')).toBeVisible();
    await expect(p.getByText(FILE)).toHaveCount(0);
    await p.getByLabel('Wachtwoord').fill('guess');
    await p.getByRole('button', { name: 'Downloaden' }).click();
    await expect(p.getByRole('alert')).toHaveText('Dat is niet het wachtwoord.');
    await p.screenshot({ path: 'test-results/screens/share-page-password.png' });
    await p.getByLabel('Wachtwoord').fill('open sesame');
    const [got] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Downloaden' }).click()]);
    expect(got.suggestedFilename()).toBe(FILE);
    expect(await readFile((await got.path())!, 'utf8')).toBe('hello by link');

    // Counted on Files, and stopped there: the link is dead at once.
    await page.goto('/#/files');
    const row = page.getByTestId('share-links').locator('.list-item').filter({ hasText: `${DIR}/${FILE}` });
    await expect(row).toContainText('1 download');
    await expect(row).toContainText('password');
    await row.getByTestId('share-stop').click();
    await page.locator('dialog[data-tour=confirm]').getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(page.getByText(`The link to ${FILE} no longer works.`)).toBeVisible();
    await expect(row).toHaveCount(0);
    await p.goto(url);
    await expect(p.getByRole('heading', { name: 'Deze link werkt niet' })).toBeVisible();
    await p.screenshot({ path: 'test-results/screens/share-page-gone.png' });
  } finally {
    await other.close();
  }
});

test('a file that can hold passwords gets no link, and says so', async ({ page }) => {
  const host = await ready(page);
  await page.goto(`/#/files/${host}?p=${encodeURIComponent(DIR)}`);
  await page.getByRole('button', { name: 'Folder menu', exact: true }).click();
  await sheet(page).getByText('Show hidden files').click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Menu for .env', exact: true }).click();
  await sheet(page).getByTestId('share-link').click();
  await sheet(page).getByTestId('share-go').click();
  await expect(page.getByText('.env can hold keys or passwords: Burrow makes no link for it.')).toBeVisible();
  await expect(sheet(page).getByTestId('share-made')).toHaveCount(0);
  expect((await api<{ path: string }[]>(page, 'GET', '/api/share-links')).filter((l) => l.path.startsWith(DIR))).toEqual([]);
});

test('in the app the link goes on to another app; an open link says name and size, in the dark too', async ({ page, browser }) => {
  const host = await ready(page);
  await page.addInitScript(() => {
    const w = window as unknown as { BurrowAndroid: unknown; __sent: unknown[] };
    w.__sent = [];
    const port = {
      onmessage: null as ((e: { data: string }) => void) | null,
      postMessage(raw: string) {
        const { id, method, params } = JSON.parse(raw) as { id: number; method: string; params: unknown };
        if (method === 'shareText') {
          w.__sent.push(params);
          dispatchEvent(new Event('burrow-test-effect'));
        }
        const result = method === 'info' ? { version: '3.4.0', versionCode: 30400, deviceId: null, deviceName: 'Pixel', profiles: true, screenshots: false, screenshotsFixed: false, shake: true, shareText: true } : null;
        setTimeout(() => port.onmessage?.({ data: JSON.stringify({ id, result }) }), 5);
      },
    };
    w.BurrowAndroid = port;
  });
  await page.reload();
  await openForm(page, host, FILE);
  await sheet(page).getByTestId('share-go').click();
  const url = await sheet(page).getByTestId('share-url').inputValue();
  await sheet(page).getByTestId('share-send').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __sent: unknown[] }).__sent)).toEqual([{ text: url }]);

  const other = await browser.newContext({ locale: 'en-GB', colorScheme: 'dark', viewport: { width: 1280, height: 800 } });
  try {
    const p = await other.newPage();
    await p.goto(url);
    await expect(p.getByRole('heading', { name: FILE })).toBeVisible();
    await expect(p.getByText('13 B')).toBeVisible();
    await expect(p.getByText(/^This link works until /)).toBeVisible();
    // Its style is let through by its own policy: a card, not bare text.
    expect(await p.locator('main').evaluate((e) => getComputedStyle(e).borderTopWidth)).toBe('1px');
    await p.screenshot({ path: 'test-results/screens/share-page-open.png' });
  } finally {
    await other.close();
  }
});
