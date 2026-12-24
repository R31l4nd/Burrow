<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { opensWithHttps, suggestLocalPort, type Tunnel } from '@burrow/shared';
  import { effectiveConnection } from '@burrow/shared/effective';
  import Dialog from '../components/Dialog.svelte';
  import Icon from '../components/Icon.svelte';
  import LoadFailed from '../components/LoadFailed.svelte';
  import PageTitle from '../components/PageTitle.svelte';
  import { android, type TunnelState } from '../lib/android.js';
  import { del, errorMessage, get, post, put } from '../lib/api.js';
  import { ask } from '../lib/confirm.svelte.js';
  import { data, loadAll } from '../lib/data.svelte.js';
  import { t } from '../lib/i18n/index.svelte.js';
  import { go, up } from '../lib/router.svelte.js';
  import { session } from '../lib/session.svelte.js';
  import { copyText, inBackground, toast } from '../lib/ui.svelte.js';

  // Saved tunnels to one host (3.2, shared/src/tunnels.ts): a port of the host, or of a
  // machine it reaches, on the phone's 127.0.0.1. Kept here, run by the Android app with the
  // phone's own key (the direct route's), so only for hosts that phone may reach directly.
  // On a computer: the ssh -L line to copy.

  let { hostId: hostProp }: { hostId: number } = $props();
  const hostId = untrack(() => hostProp);
  if (!data.loaded) inBackground(loadAll());
  const host = $derived(data.hosts.find((h) => h.id === hostId));
  const eff = $derived(host ? effectiveConnection(host, new Map(data.groups.map((g) => [g.id, g])), data.hostDefaults) : null);

  let all = $state<Tunnel[] | null>(null);
  let error = $state('');
  const mine = $derived((all ?? []).filter((x) => x.hostId === hostId));
  async function load() {
    error = '';
    try {
      all = await get<Tunnel[]>('/api/tunnels');
    } catch (err) {
      error = errorMessage(err);
    }
  }
  void load();

  // In the app: what runs on this phone, and whether this phone may reach the host by itself.
  let states = $state<TunnelState[]>([]);
  let direct = $state<boolean | null>(null);
  if (android) {
    void android.tunnels().then((s) => (states = s), () => {});
    const off = android.on('tunnels', (s) => (states = s as TunnelState[]));
    onDestroy(off);
    const dev = session.state?.deviceId;
    if (dev) void get<{ hostIds: number[] }>(`/api/account/devices/${dev}/hosts`).then((r) => (direct = r.hostIds.includes(hostId)), () => (direct = false));
    else direct = false;
  }
  const stateOf = (id: number) => states.find((s) => s.id === id) ?? null;

  let busy = $state<number | null>(null);
  async function start(x: Tunnel) {
    if (!android) return;
    busy = x.id;
    try {
      const r = await android.tunnelStart(x.id);
      if (r.state === 'up') await android.tunnelOpen(x.id);
      else if (r.state === 'failed') toast(t('tunnels.failed', { name: x.name, why: r.message ?? '' }), 'error');
    } catch (err) {
      toast(t('tunnels.failed', { name: x.name, why: errorMessage(err) }), 'error');
    } finally {
      busy = null;
    }
  }

  /** The line for a computer: the same port there, through the host. */
  const sshLine = (x: Tunnel) =>
    host ? `ssh -N -L ${x.localPort}:${x.targetHost}:${x.targetPort} ${eff?.username ? `${eff.username}@` : ''}${host.address}${eff && eff.port !== 22 ? ` -p ${eff.port}` : ''}` : '';
  async function copyLine(x: Tunnel) {
    const line = sshLine(x);
    // No clipboard (a page not on https): the line shown, to copy by hand.
    toast((await copyText(line)) ? t('tunnels.copied') : line);
  }

  // ---- one tunnel, new or changed
  let editing = $state<Tunnel | null>(null);
  let form = $state({ name: '', targetHost: '127.0.0.1', targetPort: 80, localPort: 8080, https: false });
  let saved = '';
  let saving = $state(false);
  function edit(x: Tunnel | null) {
    const taken = (all ?? []).filter((y) => y.id !== x?.id).map((y) => y.localPort);
    form = x
      ? { name: x.name, targetHost: x.targetHost, targetPort: x.targetPort, localPort: x.localPort, https: x.https }
      : { name: '', targetHost: '127.0.0.1', targetPort: 80, localPort: suggestLocalPort(80, taken), https: false };
    // One saved otherwise than its port says was set so by hand.
    httpsByHand = !!x && x.https !== opensWithHttps(x.targetPort);
    saved = JSON.stringify(form);
    editing = x ?? { id: 0, hostId, ...form };
  }
  // A new tunnel's phone port follows its target's, until changed by hand.
  let portByHand = false;
  // So does https (443): opened as http, such a page did not load, and a router's page on port 80 sent
  // the browser on to its own https port, which is not the phone's (the user, 2026-12-24).
  let httpsByHand = false;
  function targetPortChanged() {
    if (!httpsByHand) form.https = opensWithHttps(form.targetPort);
    if (editing?.id || portByHand) return;
    form.localPort = suggestLocalPort(form.targetPort, (all ?? []).map((y) => y.localPort));
  }
  const valid = $derived(form.name.trim() !== '' && form.targetHost.trim() !== '' && form.targetPort >= 1 && form.targetPort <= 65535 && form.localPort >= 1024 && form.localPort <= 65535);
  async function save() {
    if (!editing) return;
    saving = true;
    try {
      const body = { hostId, ...form, name: form.name.trim(), targetHost: form.targetHost.trim() };
      if (editing.id) await put(`/api/tunnels/${editing.id}`, body);
      else await post('/api/tunnels', body);
      toast(t('tunnels.saved', { name: body.name }));
      editing = null;
      portByHand = false;
      await load();
      // The app has it at once, also for when Burrow is out of reach.
      void android?.syncDirect().catch(() => {});
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      saving = false;
    }
  }
  async function remove(x: Tunnel) {
    if (!(await ask({ text: t('tunnels.removeAsk', { name: x.name }), confirm: t('tunnels.remove'), danger: true }))) return;
    try {
      if (stateOf(x.id)) await android?.tunnelStop(x.id);
      await del(`/api/tunnels/${x.id}`);
      toast(t('tunnels.removed', { name: x.name }));
      await load();
      void android?.syncDirect().catch(() => {});
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  }
</script>

<div class="page">
  <header class="topbar">
    <button class="icon-btn" aria-label={t('common.back')} onclick={() => up('/hosts')}><Icon name="back" /></button>
    <PageTitle title={t('tunnels.title')} sub={host?.name ?? ''} tip={t('help.tunnels')} />
    <!-- In the bar, as on Hosts (decision 25): a round one floating over the list sat on a row's buttons. -->
    <button class="btn primary add-top" disabled={!all} aria-label={t('tunnels.add')} title={t('tunnels.add')} onclick={() => edit(null)} data-testid="tunnel-add"><Icon name="plus" size={18} /><span class="wide-only" aria-hidden="true">{t('tunnels.add')}</span></button>
  </header>

  {#if error}
    <LoadFailed message={error} onretry={load} />
  {:else if !all}
    <p class="empty">{t('common.loading')}</p>
  {:else}
    <section class="stack" data-content>
      {#if !android}
        <p class="dim small" data-testid="tunnels-computer">{t('tunnels.onComputer')}</p>
      {:else if direct === false}
        <div class="alert stack" data-testid="tunnels-no-direct">
          <p>{t('tunnels.noDirect', { host: host?.name ?? '' })}</p>
          <button class="btn small" onclick={() => go('/settings/android')} data-testid="tunnels-direct-settings">{t('tunnels.directSettings')}</button>
        </div>
      {/if}
      {#if !mine.length}
        <p class="empty" data-testid="tunnels-none">{t('tunnels.none')}</p>
      {/if}
      <div class="list" data-testid="tunnels">
        {#each mine as x (x.id)}
          {@const s = stateOf(x.id)}
          <div class="list-item" data-testid="tunnel">
            <span class="main">
              <span class="title">
                <span class="name">{x.name}</span>
                {#if s?.state === 'up'}<span class="badge ok" data-testid="tunnel-up">{s.viaWireGuard ? t('tunnels.upWg') : t('tunnels.up')}</span>
                {:else if s?.state === 'starting' || busy === x.id}<span class="badge">{t('tunnels.starting')}</span>
                {:else if s?.state === 'failed'}<span class="badge bad">{t('tunnels.closed')}</span>
                {:else if s?.state === 'idle'}<span class="badge">{t('tunnels.closed')}</span>{/if}
              </span>
              <span class="sub mono">{x.targetHost}:{x.targetPort} -> 127.0.0.1:{x.localPort}{x.https ? ' (https)' : ''}</span>
              {#if s?.state === 'failed' && s.message}<span class="sub bad-text" data-testid="tunnel-why">{s.message}</span>
              {:else if s?.state === 'idle' && s.message}<span class="sub" data-testid="tunnel-idle">{s.message}</span>{/if}
            </span>
            <div class="acts">
              {#if android && direct}
                {#if s?.state === 'up'}
                  <button class="btn small primary" onclick={() => android?.tunnelOpen(x.id)} data-testid="tunnel-open">{t('tunnels.open')}</button>
                  <button class="icon-btn" aria-label={t('tunnels.stopOne', { name: x.name })} title={t('tunnels.stop')} onclick={() => android?.tunnelStop(x.id)} data-testid="tunnel-stop"><Icon name="stop" size={18} /></button>
                {:else}
                  <button class="btn small primary" disabled={busy !== null} onclick={() => start(x)} data-testid="tunnel-start">{t('tunnels.start')}</button>
                {/if}
              {:else if !android}
                <button class="icon-btn" disabled={!host} aria-label={t('tunnels.copyOne', { name: x.name })} title={t('tunnels.copy')} onclick={() => copyLine(x)} data-testid="tunnel-copy"><Icon name="copy" size={18} /></button>
              {/if}
              <button class="icon-btn" aria-label={t('tunnels.editOne', { name: x.name })} title={t('common.edit')} onclick={() => edit(x)} data-testid="tunnel-edit"><Icon name="edit" size={18} /></button>
              <button class="icon-btn" aria-label={t('tunnels.removeOne', { name: x.name })} title={t('tunnels.remove')} onclick={() => remove(x)} data-testid="tunnel-remove"><Icon name="trash" size={18} /></button>
            </div>
          </div>
        {/each}
      </div>
    </section>
  {/if}
</div>

<Dialog tour="tunnel-edit" open={editing !== null} title={editing?.id ? t('tunnels.editTitle') : t('tunnels.addTitle', { host: host?.name ?? '' })} onclose={() => ((editing = null), (portByHand = false))} dirty={() => JSON.stringify(form) !== saved}>
  <form class="stack" data-unsaved onsubmit={(e) => (e.preventDefault(), valid && void save())}>
    <label class="field"><span>{t('tunnels.name')}</span><input bind:value={form.name} maxlength="80" placeholder={t('tunnels.namePlaceholder')} data-testid="tunnel-name" /></label>
    <div class="grid2">
      <label class="field"><span>{t('tunnels.targetHost')}</span><input bind:value={form.targetHost} autocapitalize="none" spellcheck="false" data-testid="tunnel-target-host" /></label>
      <label class="field"><span>{t('tunnels.targetPort')}</span><input type="number" min="1" max="65535" bind:value={form.targetPort} oninput={targetPortChanged} data-testid="tunnel-target-port" /></label>
    </div>
    <p class="dim small">{t('tunnels.targetHelp', { host: host?.name ?? '' })}</p>
    <label class="field"><span>{t('tunnels.localPort')}</span><input type="number" min="1024" max="65535" bind:value={form.localPort} oninput={() => (portByHand = true)} data-testid="tunnel-local-port" /></label>
    <label class="check"><input type="checkbox" bind:checked={form.https} onchange={() => (httpsByHand = true)} data-testid="tunnel-https" /> {t('tunnels.https')}</label>
    <p class="dim small">{t('tunnels.httpsHelp')}</p>
  </form>
  {#snippet actions()}
    <button class="btn" onclick={() => ((editing = null), (portByHand = false))}>{t('common.cancel')}</button>
    <button class="btn primary" disabled={!valid || saving} onclick={save} data-testid="tunnel-save">{t('common.save')}</button>
  {/snippet}
</Dialog>

<style>
  /* The name beside the buttons; where it goes and why it closed over the row's whole width under
     them: beside them a phone left those a narrow strip, cut off after two lines. */
  .list-item {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 2px 8px;
  }
  .main {
    display: contents;
  }
  /* Name and state wrap beside the buttons on a small phone, not cut off by them. */
  .title {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 6px;
    white-space: normal;
    overflow: visible;
    font-weight: 600;
  }
  .name,
  .sub {
    overflow-wrap: anywhere;
  }
  .main .sub {
    grid-column: 1 / -1;
    display: block;
    overflow: visible;
  }
  .bad-text {
    color: var(--danger);
  }
  .acts {
    grid-area: 1 / 2;
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .acts :global(.btn) {
    width: auto;
    flex: none;
  }
  .add-top {
    gap: 6px;
  }
  @media (max-width: 899px) {
    .add-top {
      width: 44px;
      min-height: 40px;
      padding: 0;
      justify-content: center;
    }
  }
</style>
