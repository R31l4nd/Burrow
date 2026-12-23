import { expect, test, type Page } from './fixtures.js';
import { lookAt } from './checks.js';
import { signIn } from './passkey.js';

// Phase 6: containers and logs like Dozzle. The criterion: a whole stack of
// two hosts in one timeline, and sparklines that move. Hosts: the real
// docker CLI on this machine's Docker (burrowtest-web and -worker, from
// server/test/sshd/testcontainers.sh) and the two stand-in hosts, whose
// fake docker has burrowtest-db and -cache in the same stack.

const DOCKER_HOST = process.env.DOCKER_HOST_SSHD ?? 'burrow-e2e-docker';

async function api<T>(page: Page, method: string, url: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ([m, u, b]) => {
      const r = await fetch(u as string, { method: m as string, headers: { 'content-type': 'application/json' }, body: b === undefined ? (m === 'GET' ? undefined : '{}') : JSON.stringify(b) });
      if (!r.ok) throw new Error(`${m} ${u}: ${r.status} ${await r.text()}`);
      return r.status === 204 ? null : r.json();
    },
    [method, url, body] as const,
  ) as Promise<T>;
}

/** A screenshot for review, with every check of checks.ts on what is shown. */
async function shoot(page: Page, name: string) {
  await lookAt(page, name);
}

test('a stack across hosts, live stats, one merged log timeline with filters', async ({ page, context }) => {
  test.setTimeout(120_000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signIn(page);
  // One host for this Docker (the alerts test may have added it already).
  const known = await api<{ id: number; address: string }[]>(page, 'GET', '/api/hosts');
  const h =
    known.find((x) => x.address === DOCKER_HOST) ??
    (await api<{ id: number }>(page, 'POST', '/api/hosts', { name: 'docker-real', address: DOCKER_HOST, username: 'tester', authMethod: 'password', password: 'burrow-test-password' }));
  let r = await api<{ status: string; fingerprint?: string }>(page, 'POST', `/api/hosts/${h.id}/test`);
  if (r.status === 'unknown_host_key') {
    await api(page, 'POST', `/api/hosts/${h.id}/trust`, { fingerprint: r.fingerprint });
    r = await api(page, 'POST', `/api/hosts/${h.id}/test`);
  }
  expect(r.status).toBe('ok');

  await page.goto('/#/hosts');
  await page.getByRole('link', { name: 'Containers' }).click();
  await expect(page.getByRole('heading', { name: 'Containers' })).toBeVisible();

  // One stack, three hosts.
  const stack = page.getByTestId('stack').filter({ has: page.getByRole('heading', { name: 'burrowtest' }) });
  await expect(stack).toBeVisible({ timeout: 30_000 });
  await expect(stack).toContainText('docker-real');
  await expect(stack).toContainText('test-sshd');
  const web = stack.getByTestId('container-row').filter({ hasText: 'burrowtest-web' });
  await expect(web).toContainText('up');
  await expect(stack.getByTestId('container-row').filter({ hasText: 'burrowtest-worker' })).toContainText('exited (3)');
  const db = stack.getByTestId('container-row').filter({ hasText: 'burrowtest-db' }).first();
  await expect(db).toContainText('up 2h | healthy | 1 restart');
  // Its recent CPU says its numbers (report 4af4ec: a line without values); before two samples, that it is collecting.
  await expect.poll(() => web.locator('svg.spark').first().getAttribute('aria-label'), { timeout: 40_000 }).toMatch(/: (now \d+\.\d%, highest \d+\.\d%|collecting)/);
  await expect.poll(() => web.locator('svg.spark').first().getAttribute('aria-label'), { timeout: 40_000 }).toMatch(/now \d+\.\d%, highest \d+\.\d%/);
  // Memory beside it, with its values too (report 428102: only CPU had a line).
  await expect.poll(() => web.getByTestId('mem-spark').locator('svg').getAttribute('aria-label'), { timeout: 40_000 }).toMatch(/^Memory of burrowtest-web: now [\d.]+ \w+, highest [\d.]+ \w+$/);

  // A stack folded away (reported: a long page on a phone), what needs a
  // look still said; kept after a reload; a search opens it again.
  await stack.getByTestId('stack-fold').click();
  await expect(stack.getByTestId('stack-fold')).toHaveAttribute('aria-expanded', 'false');
  await expect(web).toBeHidden();
  await expect(stack.getByTestId('stack-troubled')).toHaveText(/\| \d+ needs? a look/);
  await shoot(page, 'phone-containers-folded');
  await page.reload();
  await expect(stack).toBeVisible({ timeout: 30_000 });
  await expect(stack.getByTestId('stack-fold')).toHaveAttribute('aria-expanded', 'false');
  await expect(web).toBeHidden();
  await page.getByTestId('containers-search').fill('burrowtest-web');
  await expect(web.first()).toBeVisible();
  await expect(stack.getByTestId('stack-fold')).toHaveCount(0);
  await page.getByTestId('containers-search').fill('');
  await expect(web).toBeHidden();
  await stack.getByTestId('stack-fold').click();
  await expect(stack.getByTestId('stack-fold')).toHaveAttribute('aria-expanded', 'true');
  await expect(stack.getByTestId('stack-troubled')).toHaveCount(0);
  // All stacks at once, folded and opened again (report 44c246).
  const folds = page.getByTestId('stack-fold');
  await page.getByTestId('stacks-fold-all').click();
  await expect.poll(async () => (await folds.evaluateAll((els) => els.map((e) => e.getAttribute('aria-expanded')))).every((v) => v === 'false')).toBe(true);
  await page.getByTestId('stacks-fold-all').click();
  await expect.poll(async () => (await folds.evaluateAll((els) => els.map((e) => e.getAttribute('aria-expanded')))).every((v) => v === 'true')).toBe(true);

  // Sparklines fill and move (a sample every few seconds): CPU and memory.
  await expect(web.locator('svg polyline')).toHaveCount(2, { timeout: 30_000 });
  const line = web.locator('svg polyline').first();
  const first = await line.getAttribute('points');
  await expect.poll(async () => line.getAttribute('points'), { timeout: 30_000 }).not.toBe(first);
  await shoot(page, 'phone-less-containers');

  // The whole stack in one timeline.
  await stack.getByTestId('stack-logs').click();
  // The heading names them all.
  await expect(page.getByRole('heading', { name: /burrowtest-web.*burrowtest-worker|burrowtest-worker.*burrowtest-web/ })).toBeVisible();
  const lines = page.getByTestId('log-line');
  await expect.poll(async () => new Set(await lines.evaluateAll((els) => els.map((e) => e.getAttribute('data-src')))).size, { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  const keys = await lines.evaluateAll((els) => els.map((e) => e.getAttribute('data-ts')!));
  expect(keys, 'one timeline, oldest first').toEqual([...keys].sort());
  // Live: more lines keep coming.
  const count = await lines.count();
  await expect.poll(async () => lines.count(), { timeout: 15_000 }).toBeGreaterThan(count);
  await shoot(page, 'logs-merged');

  // Filters, like Dozzle: level, stream, search.
  await page.getByRole('button', { name: 'error', exact: true }).click();
  await expect(page.locator('[data-testid=log-line].lvl-error')).toHaveCount(0);
  await page.getByRole('button', { name: 'error', exact: true }).click();
  await page.getByRole('button', { name: 'stderr', exact: true }).click();
  await expect.poll(async () => page.locator('[data-testid=log-line]:not(.err)').count()).toBe(0);
  await expect(page.locator('[data-testid=log-line].err').first()).toBeVisible();
  await page.getByRole('button', { name: 'all', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search' }).fill('timeout \\d+');
  await page.getByRole('button', { name: 'Regular expression' }).click();
  await expect.poll(async () => (await lines.allTextContents()).every((x) => /timeout \d+/.test(x))).toBe(true);
  await expect(lines.first()).toBeVisible();

  // A permalink to a line opens around it with the line marked.
  await lines.first().click();
  await page.getByRole('button', { name: 'Copy link' }).click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toContain('#/logs?');
  await page.goto(link.replace(/^https?:\/\/[^/]+/, ''));
  await expect(page.locator('.line.marked')).toBeVisible({ timeout: 20_000 });

  // A line chosen on a narrow phone in Dutch with the phone's text a size up (Android's font size):
  // its three actions on one row inside the log, each one line high (report 41947e: Kopieren cut
  // off at the right, Link kopieren over two lines; then not on a second row either: the user).
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 343, height: 711 });
  await page.evaluate(() => localStorage.setItem('burrow.locale', 'nl'));
  await page.reload();
  await page.addStyleTag({ content: 'html { font-size: 125% }' });
  await page.locator('.line.marked').click();
  const acts = page.locator('.line.marked .actions .btn');
  await expect(acts).toHaveCount(3);
  const edge = (await page.locator('.line.marked').boundingBox())!;
  const tops = new Set<number>();
  for (const b of await acts.all()) {
    const r = (await b.boundingBox())!;
    const name = (await b.getAttribute('aria-label'))!;
    expect(r.x + r.width, name).toBeLessThanOrEqual(edge.x + edge.width + 1);
    expect(r.height, `${name} one line high`).toBeLessThan(52);
    tops.add(Math.round(r.y));
  }
  expect(tops.size, 'the three on one row').toBe(1);
  await lookAt(page, 'phone-nl-log-line-chosen', { passes: [] });
  await expect(page.locator('.line.marked .actions .btn').first()).toHaveAttribute('aria-label', 'Vastpinnen');
  await page.evaluate(() => localStorage.setItem('burrow.locale', 'en'));
  await page.setViewportSize(size);
  await page.reload();

  // One container: what it is, and its logs since it started.
  await page.goto('/#/containers');
  await stack.getByTestId('container-row').filter({ hasText: 'burrowtest-worker' }).click();
  await expect(page.getByRole('heading', { name: 'burrowtest-worker' })).toBeVisible();
  await expect(page.getByText('exited', { exact: true })).toBeVisible();
  await expect(page.getByTestId('log-line').filter({ hasText: 'WARN worker starting' })).toBeVisible({ timeout: 20_000 });
  // Since its last start: the same two lines (it started once).
  await page.getByRole('combobox', { name: 'Time range' }).selectOption({ label: 'Since start' });
  await expect(page.getByTestId('log-line').filter({ hasText: 'INFO job done' })).toBeVisible({ timeout: 20_000 });
  // Nothing hidden by a filter: no count, just the two lines.
  await expect(page.getByTestId('log-line')).toHaveCount(2);
  await expect(page.getByTestId('log-count')).toHaveCount(0);
  await shoot(page, 'container-detail');
});

test('many logs at once: their source chips behind one, side by side beside the search (report eeff05)', async ({ page }) => {
  // Live logs and the layout checks over them in every pass (more checks since 2.1.0) take longer than a usual test.
  test.setTimeout(300_000);
  await signIn(page);
  const [hostId, names] = await page.evaluate(async () => {
    const hosts = (await (await fetch('/api/hosts')).json()) as { id: number; name: string }[];
    const id = hosts.find((h) => h.name === 'docker-real')!.id;
    const { containers } = (await (await fetch(`/api/docker/${id}/containers`)).json()) as { containers: { name: string }[] };
    return [id, containers.map((c) => c.name).slice(0, 11)] as const;
  });
  // As many as the test host shows (its own containers only, at least eight), up to eleven.
  expect(names.length).toBeGreaterThanOrEqual(8);
  await page.goto(`/#/logs?t=${names.map((n) => `${hostId}:${n}`).join(',')}`);
  await expect(page.getByTestId('log-sources-toggle')).toHaveText(`${names.length} of ${names.length} sources`);
  await expect(page.getByTestId('log-source')).toHaveCount(0);
  await page.getByTestId('log-sources-toggle').click();
  await expect(page.getByTestId('log-source')).toHaveCount(names.length);
  // Side by side is a button beside the search: no line of its own below the filters.
  await expect(page.getByTestId('log-side-by-side')).toBeVisible();
  await expect(page.locator('.logview .bar')).toHaveCount(0);
  await lookAt(page, 'desktop-logs-many');
});

test('Containers while one host has not answered yet: that host named, the counts said to be so far (UIB-04)', async ({ page }) => {
  await signIn(page);
  const hosts = await api<{ id: number; name: string }[]>(page, 'GET', '/api/hosts');
  const real = hosts.find((h) => h.name === 'docker-real')!;
  // docker-real's snapshots held back, as from a slow host; the others pass.
  await page.routeWebSocket(/\/api\/docker\/ws/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((m) => {
      const j = JSON.parse(String(m)) as { host?: { hostId?: number }; hostId?: number };
      if ((j.host?.hostId ?? j.hostId) === real.id) return;
      ws.send(m);
    });
  });
  await page.goto('/#/containers');
  await page.reload();
  await expect(page.getByTestId('host-pending')).toContainText('docker-real');
  await expect(page.getByTestId('stack').filter({ hasText: 'burrowtest' }).getByTestId('stack-partial')).toBeVisible();
  // Where it answers (a page without the hold-back): neither is said.
  const other = await page.context().newPage();
  await other.goto('/#/containers');
  await expect(other.getByTestId('stack').filter({ hasText: 'burrowtest' }).first()).toBeVisible({ timeout: 20_000 });
  await expect(other.getByTestId('host-pending')).toHaveCount(0, { timeout: 20_000 });
  await expect(other.getByTestId('stack-partial')).toHaveCount(0);
  await other.close();
});

test('a big stack takes one of the two columns like the others, not both (report 2018c4); a state with its health on one line (report 6fa349)', async ({ page }) => {
  await signIn(page);
  // In Dutch, its longest words: "draait 14 dagen | gezond" broke over two lines beside room enough (6fa349).
  await page.evaluate(() => localStorage.setItem('burrow.locale', 'nl'));
  // The first host's snapshot with a stack of 20 beside its own: what a homelab's "data" stack is.
  let into: number | null = null;
  await page.routeWebSocket(/\/api\/docker\/ws/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((m) => {
      const j = JSON.parse(String(m)) as { t: string; host?: { hostId: number; containers: unknown[] }; d?: { hostId: number } };
      if (j.t === 'host' && j.host && (into === null || into === j.host.hostId)) {
        into = j.host.hostId;
        const at = new Date(Date.now() - 14 * 86_400_000).toISOString();
        j.host.containers.push(...Array.from({ length: 20 }, (_, i) => ({ id: `big${i}`, name: `bigstack-svc-${i}`, image: 'nginx:1', imageId: 'sha256:big', state: 'running', health: 'healthy', restarts: 0, startedAt: at, finishedAt: null, exitCode: 0, oomKilled: false, createdAt: at, project: 'bigstack', service: `svc-${i}`, configFiles: null, workingDir: null })));
        return ws.send(JSON.stringify(j));
      }
      // That host's later changes would take the stand-ins away again: left out.
      if (j.t === 'delta' && j.d?.hostId === into) return;
      ws.send(m);
    });
  });
  await page.setViewportSize({ width: 1912, height: 914 });
  await page.goto('/#/containers');
  await page.reload();
  const big = page.getByTestId('stack').filter({ hasText: 'bigstack' });
  await expect(big.getByTestId('container-row')).toHaveCount(20);
  const others = page.getByTestId('stack').filter({ hasNotText: 'bigstack' });
  expect(await others.count()).toBeGreaterThan(0);
  // As wide as each of the others, and one of them beside it.
  const width = (await big.boundingBox())!.width;
  const boxes = await Promise.all((await others.all()).map((s) => s.boundingBox()));
  for (const b of boxes) expect(Math.abs(b!.width - width)).toBeLessThan(3);
  const bx = (await big.boundingBox())!.x;
  expect(boxes.some((b) => Math.abs(b!.x - bx) > width / 2)).toBe(true);
  // Each state on one line: the column as wide as its words, the update column only as wide as a flag in it.
  await expect(big.locator('.c-state').first()).toContainText('gezond');
  const states = await big.locator('.c-state').evaluateAll((els) =>
    els.map((e) => {
      const r = document.createRange();
      r.selectNodeContents(e);
      return { text: e.textContent!.trim(), lines: new Set([...r.getClientRects()].filter((x) => x.width > 1).map((x) => Math.round(x.top))).size };
    }),
  );
  expect(states.filter((s) => s.lines > 1)).toEqual([]);
  // A restart said too, in the other stack: still one line.
  const all = await page.locator('.c-state').evaluateAll((els) =>
    els.map((e) => {
      const r = document.createRange();
      r.selectNodeContents(e);
      return { text: e.textContent!.trim(), lines: new Set([...r.getClientRects()].filter((x) => x.width > 1).map((x) => Math.round(x.top))).size };
    }),
  );
  expect(all.filter((s) => s.lines > 1)).toEqual([]);
  await lookAt(page, 'containers-big-stack');
  await page.evaluate(() => localStorage.setItem('burrow.locale', 'en'));
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("a container's details open on a phone held sideways: they scroll in their own part, the log stays in reach (report 5d0b33)", async ({ page }) => {
  // The phone of the report, sideways: set on the empty page, before the app runs in it (resized
  // signed in, under the gate's load, it hung there twice, 2026-12-23).
  await page.setViewportSize({ width: 698, height: 434 });
  await signIn(page);
  const hosts = await api<{ id: number; address: string }[]>(page, 'GET', '/api/hosts');
  const id = hosts.find((h) => h.address === DOCKER_HOST)!.id;
  await page.goto(`/#/containers/${id}/burrowtest-web`);
  await expect(page.getByTestId('log-line').first()).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('container-info').click();
  await expect(page.getByTestId('container-history')).toBeVisible();
  // The log below the details: on screen, with room for its lines.
  const log = page.locator('[data-main]').first();
  const box = (await log.boundingBox())!;
  // As lookAt's check has it (mainReachable): 140 px, or 30% of a low screen.
  expect(Math.min(box.y + box.height, 434) - Math.max(box.y, 0)).toBeGreaterThanOrEqual(Math.min(140, 434 * 0.3));
  await expect(page.getByTestId('log-line').last()).toBeInViewport();
  // The details' last line reached by scrolling them, the log staying where it is.
  const more = page.getByTestId('container-more');
  await more.evaluate((e) => (e.scrollTop = e.scrollHeight));
  await expect(more.getByText('Started', { exact: true })).toBeInViewport();
  expect((await log.boundingBox())!.y).toBeCloseTo(box.y, 0);
  // The line that closes them still at their top.
  await expect(page.getByTestId('container-info')).toBeInViewport();
  await lookAt(page, 'phone-sideways-container-info');
  // The history as wide as the details around it, its range filling the line it is on (report a6548d:
  // 640 px of the 674 there, the search under it the whole width).
  const room = await more.evaluate((e) => e.clientWidth - parseFloat(getComputedStyle(e).paddingLeft) - parseFloat(getComputedStyle(e).paddingRight));
  expect((await page.getByTestId('container-history').boundingBox())!.width).toBeCloseTo(room, 0);
  const range = (await page.getByTestId('container-history-range').boundingBox())!;
  const kept = (await page.getByTestId('container-history').boundingBox())!;
  expect(range.x + range.width).toBeCloseTo(kept.x + kept.width, 0);
  await page.getByTestId('container-info').click();
  await expect(page.getByTestId('container-history')).toHaveCount(0);
});

test("containers in the order chosen: by name, the busiest, the most memory or problems first, kept on this device; also by a column's name, pressed again the other way round (reports d36ec8, faf150)", async ({ page }) => {
  await signIn(page);
  // A stack of four on the first host's snapshot, with stats that stay put (that host's later changes left out).
  const MB = 1048576;
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const c = (name: string, state: string, exitCode: number) => ({ id: name, name, image: 'nginx:1', imageId: 'sha256:sort', state, health: null, restarts: 0, startedAt: at, finishedAt: state === 'running' ? null : at, exitCode, oomKilled: false, createdAt: at, project: 'sortstack', service: name, configFiles: null, workingDir: null });
  const stats = { 'sort-a': { cpu: 2, memBytes: 50 * MB, memLimitBytes: 0 }, 'sort-b': { cpu: 30, memBytes: 10 * MB, memLimitBytes: 0 }, 'sort-d': { cpu: 7, memBytes: 400 * MB, memLimitBytes: 0 } };
  let into: number | null = null;
  // The page's socket and the snapshot it got: new numbers sent later, as the monitor does.
  let sock: { send: (m: string) => void } | null = null;
  let snap: { t: string; host: { stats: Record<string, unknown> } } | null = null;
  await page.routeWebSocket(/\/api\/docker\/ws/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((m) => {
      const j = JSON.parse(String(m)) as { t: string; host?: { hostId: number; containers: unknown[]; stats: Record<string, unknown> }; d?: { hostId: number } };
      if (j.t === 'host' && j.host && (into === null || into === j.host.hostId)) {
        into = j.host.hostId;
        j.host.containers.push(c('sort-d', 'running', 0), c('sort-c', 'exited', 1), c('sort-b', 'running', 0), c('sort-a', 'running', 0));
        Object.assign(j.host.stats, stats);
        sock = ws;
        snap = j as typeof snap;
        return ws.send(JSON.stringify(j));
      }
      if (j.t === 'delta' && j.d?.hostId === into) return;
      ws.send(m);
    });
  });
  await page.goto('/#/containers');
  await page.reload();
  const stack = page.getByTestId('stack').filter({ hasText: 'sortstack' });
  const order = () => stack.locator('.c-name .nowrap').allTextContents();
  // By name to begin with.
  await expect.poll(order).toEqual(['sort-a', 'sort-b', 'sort-c', 'sort-d']);
  await expect(page.getByTestId('containers-sort')).toHaveAttribute('aria-label', 'Order: By name');
  const choose = async (name: string) => {
    await page.getByTestId('containers-sort').click();
    await page.getByTestId('containers-sort-by').filter({ hasText: name }).click();
    await expect(page.getByTestId('containers-sort-items')).toBeHidden();
  };
  await page.getByTestId('containers-sort').click();
  await expect(page.getByTestId('containers-sort-by').filter({ hasText: 'By name' })).toHaveAttribute('aria-pressed', 'true');
  await lookAt(page, 'containers-sort');
  await page.keyboard.press('Escape');
  // The busiest first; one not running (no stats) last.
  await choose('Busiest first');
  await expect.poll(order).toEqual(['sort-b', 'sort-d', 'sort-a', 'sort-c']);
  // The numbers move (sort-a now the busiest): the rows stay where they are, not moving under a
  // finger with every update (audit 2026-11-09); chosen again, the order is new.
  snap!.host.stats['sort-a'] = { cpu: 90, memBytes: 50 * MB, memLimitBytes: 0 };
  sock!.send(JSON.stringify(snap));
  await expect(stack.locator('.c-cpu').first()).toHaveText('30.0%');
  await expect.poll(async () => (await stack.locator('.crow').filter({ hasText: 'sort-a' }).locator('.c-cpu').textContent())?.trim()).toBe('90.0%');
  expect(await order()).toEqual(['sort-b', 'sort-d', 'sort-a', 'sort-c']);
  await choose('Busiest first');
  await expect.poll(order).toEqual(['sort-a', 'sort-b', 'sort-d', 'sort-c']);
  snap!.host.stats['sort-a'] = { cpu: 2, memBytes: 50 * MB, memLimitBytes: 0 };
  sock!.send(JSON.stringify(snap));
  await choose('Busiest first');
  await expect.poll(order).toEqual(['sort-b', 'sort-d', 'sort-a', 'sort-c']);
  await choose('Most memory first');
  await expect.poll(order).toEqual(['sort-d', 'sort-a', 'sort-b', 'sort-c']);
  // Problems first: the one that failed, then the rest by name.
  await choose('Problems first');
  await expect.poll(order).toEqual(['sort-c', 'sort-a', 'sort-b', 'sort-d']);
  // Kept on this device.
  await page.reload();
  await expect.poll(order).toEqual(['sort-c', 'sort-a', 'sort-b', 'sort-d']);
  await expect(page.getByTestId('containers-sort')).toHaveAttribute('aria-label', 'Order: Problems first');
  await choose('By name');
  await expect.poll(order).toEqual(['sort-a', 'sort-b', 'sort-c', 'sort-d']);
  // A column's name pressed (report faf150): the same order as the menu's, for every stack;
  // pressed again, the other way round (those not measured still last).
  const col = (name: string) => stack.getByTestId('containers-col-sort').filter({ hasText: name });
  await col('CPU').click();
  await expect.poll(order).toEqual(['sort-b', 'sort-d', 'sort-a', 'sort-c']);
  await expect(col('CPU')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('containers-sort')).toHaveAttribute('aria-label', 'Order: Busiest first (CPU)');
  await col('CPU').click();
  await expect.poll(order).toEqual(['sort-a', 'sort-d', 'sort-b', 'sort-c']);
  await expect(page.getByTestId('containers-sort')).toHaveAttribute('aria-label', 'Order: Busiest first (CPU), the other way round');
  await lookAt(page, 'containers-col-sort');
  await col('Name').click();
  await expect.poll(order).toEqual(['sort-a', 'sort-b', 'sort-c', 'sort-d']);
  await col('Name').click();
  await expect.poll(order).toEqual(['sort-d', 'sort-c', 'sort-b', 'sort-a']);
  await col('Status').click();
  await expect.poll(order).toEqual(['sort-c', 'sort-a', 'sort-b', 'sort-d']);
  await col('Memory').click();
  await col('Memory').click();
  await expect.poll(order).toEqual(['sort-b', 'sort-a', 'sort-d', 'sort-c']);
  // Kept on this device, the way round too.
  await page.reload();
  await expect.poll(order).toEqual(['sort-b', 'sort-a', 'sort-d', 'sort-c']);
  // The menu's choice starts the usual way round.
  await choose('By name');
  await expect.poll(order).toEqual(['sort-a', 'sort-b', 'sort-c', 'sort-d']);
});

test("a container's details on a computer: CPU and memory said once, the history's range clear of the details' scrollbar (report 73982d)", async ({ page }) => {
  await signIn(page);
  const hosts = await api<{ id: number; address: string }[]>(page, 'GET', '/api/hosts');
  const id = hosts.find((h) => h.address === DOCKER_HOST)!.id;
  // The computer of the report.
  await page.setViewportSize({ width: 1528, height: 794 });
  await page.goto(`/#/containers/${id}/burrowtest-web`);
  await expect(page.getByTestId('log-line').first()).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('container-info').click();
  await expect(page.getByTestId('container-history')).toBeVisible();
  // CPU and memory now are in the state line on a computer: not again in the last hour's lines
  // under it, the history below already draws them (reported: "cpu en geheugen staan nu dubbel").
  await expect(page.getByTestId('container-info')).toContainText('CPU');
  await expect(page.getByTestId('container-meters')).toBeHidden();
  // The range kept off the details' right edge, where their scrollbar runs (it touched it).
  const more = page.getByTestId('container-more');
  const edge = await more.evaluate((e) => e.getBoundingClientRect().left + e.clientLeft + e.clientWidth);
  const range = (await page.getByTestId('container-history-range').boundingBox())!;
  expect(edge - (range.x + range.width), 'room between the range and the scrollbar').toBeGreaterThanOrEqual(6);
  await lookAt(page, 'container-info-wide');
  // A phone has no numbers in its state line: there the last hour's lines say them.
  await page.setViewportSize({ width: 698, height: 434 });
  await expect(page.getByTestId('container-meters')).toBeVisible();
});

test("a container's details on a phone: CPU and memory now in words, drawn once, in the history (report fd6d27)", async ({ page }) => {
  await signIn(page);
  const hosts = await api<{ id: number; address: string }[]>(page, 'GET', '/api/hosts');
  const id = hosts.find((h) => h.address === DOCKER_HOST)!.id;
  // The phone of the report, folded (its picture; 396 px high said with the keyboard up for the report's words).
  await page.setViewportSize({ width: 343, height: 706 });
  await page.goto(`/#/containers/${id}/burrowtest-web`);
  await expect(page.getByTestId('log-line').first()).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('container-info').click();
  await expect(page.getByTestId('container-history')).toBeVisible();
  // The numbers now, which the phone's state line has no room for...
  const meters = page.getByTestId('container-meters');
  await expect(meters).toContainText('CPU');
  await expect(meters).toContainText('Memory');
  // ...but no last hour's lines beside them: the history under them draws the same hour again
  // (reported: "Wat is het nut van de dubbele CPU/geheugen grafieken?").
  await expect(meters.locator('svg')).toHaveCount(0);
  await lookAt(page, 'container-info-phone');
});

/** Two stacks on the first host's snapshot: one with short states, one with a long one and an image with an update (report 94465b). */
async function alignStacks(page: Page) {
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const c = (name: string, project: string, image: string, restarts: number, health: string | null) => ({ id: name, name, image, imageId: `sha256:${name}`, state: 'running', health, restarts, startedAt: at, finishedAt: null, exitCode: 0, oomKilled: false, createdAt: at, project, service: name, configFiles: null, workingDir: null });
  let into: number | null = null;
  await page.routeWebSocket(/\/api\/docker\/ws/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((m) => {
      const j = JSON.parse(String(m)) as { t: string; host?: { hostId: number; containers: unknown[]; stats: Record<string, unknown> }; d?: { hostId: number } };
      if (j.t === 'host' && j.host && (into === null || into === j.host.hostId)) {
        into = j.host.hostId;
        j.host.containers.push(c('align-short', 'alignshort', 'nginx:1-align', 0, null), c('align-long', 'alignlong', 'nginx:2-align', 12, 'healthy'));
        Object.assign(j.host.stats, { 'align-short': { cpu: 1, memBytes: 1048576, memLimitBytes: 0 }, 'align-long': { cpu: 1, memBytes: 1048576, memLimitBytes: 0 } });
        return ws.send(JSON.stringify(j));
      }
      if (j.t === 'delta' && j.d?.hostId === into) return;
      ws.send(m);
    });
  });
  // The update said for that image on every host (the snapshot's host is not known before the page asks).
  const hostIds = await page.evaluate(async () => ((await (await fetch('/api/hosts')).json()) as { id: number }[]).map((h) => h.id));
  await page.route(/\/api\/docker\/updates(\?|$)/, async (r) => {
    if (r.request().method() !== 'GET') return r.fallback();
    const o = (await (await r.fetch()).json()) as { checks: Record<string, unknown>[] };
    for (const hostId of hostIds) o.checks.push({ hostId, image: 'nginx:2-align', status: 'update', localDigest: null, remoteDigest: null, error: null, source: null, version: null, newerTag: null, checkedAt: at });
    await r.fulfill({ json: o });
  });
}

test("the columns of every stack's table in one line: a long state or an update flag in one stack moves no other's (report 94465b)", async ({ page }) => {
  await signIn(page);
  await alignStacks(page);
  await page.goto('/#/containers');
  await page.reload();
  const long = page.getByTestId('stack').filter({ hasText: 'alignlong' });
  await expect(long.getByTestId('row-update')).toBeVisible();
  await expect(page.getByTestId('stack').filter({ hasText: 'alignshort' }).locator('.crow')).toHaveCount(1);
  // Each column name's left edge, per stack: the same in every one.
  const edges = await page.getByTestId('stack').evaluateAll((ss) => ss.map((s) => [...s.querySelectorAll('.chead > *')].map((e) => Math.round(e.getBoundingClientRect().left))));
  expect(edges.length).toBeGreaterThan(1);
  for (const e of edges) expect(e, 'the columns as in the first stack').toEqual(edges[0]);
  await lookAt(page, 'containers-aligned');
});

test("on a screen just wide enough for two columns, each stack's table fits its column: an update flag in sight, not cut off at its edge (report 5a729b)", async ({ page }) => {
  await signIn(page);
  // The report's words, in Dutch, on the narrowest screen with the stacks in two columns (reported at 1710 px).
  await page.evaluate(() => localStorage.setItem('burrow.locale', 'nl'));
  await alignStacks(page);
  await page.setViewportSize({ width: 1700, height: 1000 });
  await page.goto('/#/containers');
  await page.reload();
  const long = page.getByTestId('stack').filter({ hasText: 'alignlong' });
  await expect(long.getByTestId('row-update')).toBeVisible();
  // Two columns: some stack beside another.
  const xs = new Set(await page.getByTestId('stack').evaluateAll((ss) => ss.map((s) => Math.round(s.getBoundingClientRect().left))));
  expect(xs.size).toBeGreaterThan(1);
  // Every column of every row, the flag's too, inside its stack's border.
  const out = await page.getByTestId('stack').evaluateAll((ss) =>
    ss.flatMap((s) => {
      const box = s.getBoundingClientRect();
      const right = box.right - parseFloat(getComputedStyle(s).borderRightWidth);
      return [...s.querySelectorAll('.chead > *, .crow > *')].filter((c) => c.getBoundingClientRect().width > 0 && c.getBoundingClientRect().right > right + 0.5).map((c) => `${c.className.split(' ')[0]} "${c.textContent!.trim().slice(0, 20)}": ${Math.round(c.getBoundingClientRect().right - right)} px past the edge`);
    }),
  );
  expect(out).toEqual([]);
  await lookAt(page, 'containers-two-columns-narrow');
  await page.evaluate(() => localStorage.setItem('burrow.locale', 'en'));
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("a part that could not be read says so with Try again: the stacks brought down, a host's alert limits (audit 2026-11-09)", async ({ page }) => {
  await signIn(page);
  // The stacks brought down from Burrow vanished without a word, with no way left to bring them up.
  await page.route('**/api/docker/stacks/down', (r) => r.fulfill({ status: 500, json: { error: 'internal', message: 'The list could not be read.' } }));
  await page.goto('/#/containers');
  await expect(page.getByTestId('load-failed').filter({ hasText: 'The list could not be read.' })).toBeVisible();
  await page.unroute('**/api/docker/stacks/down');
  await page.getByTestId('load-failed').filter({ hasText: 'The list could not be read.' }).getByTestId('load-retry').click();
  await expect(page.getByTestId('load-failed')).toHaveCount(0);
  // A host's limits: the card went, and the colours fell back to Burrow's defaults.
  const host = (await page.evaluate(async () => ((await (await fetch('/api/hosts')).json()) as { id: number; name: string }[]).find((h) => h.name === 'test-sshd')!.id));
  await page.route('**/api/hosts/*/limits', (r) => r.fulfill({ status: 500, json: { error: 'internal', message: 'The limits could not be read.' } }));
  await page.goto(`/#/hosts/${host}/stats`);
  await expect(page.getByTestId('load-failed').filter({ hasText: 'The limits could not be read.' })).toBeVisible();
  await page.unroute('**/api/hosts/*/limits');
  await page.getByTestId('load-failed').filter({ hasText: 'The limits could not be read.' }).getByTestId('load-retry').click();
  await expect(page.getByTestId('limits')).toBeVisible();
});
