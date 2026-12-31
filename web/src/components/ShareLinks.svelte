<script lang="ts">
  import type { ShareLink } from '@burrow/shared';
  import { del, errorMessage, get } from '../lib/api.js';
  import { ask } from '../lib/confirm.svelte.js';
  import { data } from '../lib/data.svelte.js';
  import { dateTime, t } from '../lib/i18n/index.svelte.js';
  import { session } from '../lib/session.svelte.js';
  import { toast } from '../lib/ui.svelte.js';
  import HelpTip from './HelpTip.svelte';
  import Icon from './Icon.svelte';
  import LoadFailed from './LoadFailed.svelte';

  // The files that a link gives to whoever has it (3.4), every admin's: what is open to others is in
  // sight on the Files start page, with Stop beside it. Without one there is nothing to say.
  let list = $state<ShareLink[]>([]);
  let loadError = $state('');
  let stopping = $state(0);
  const load = () =>
    get<ShareLink[]>('/api/share-links').then(
      (l) => ((list = l), (loadError = '')),
      (err: unknown) => (loadError = errorMessage(err)),
    );
  if (session.state?.user?.role === 'admin') void load();

  const hostName = (id: number) => data.hosts.find((h) => h.id === id)?.name ?? '';

  async function stop(l: ShareLink) {
    if (!(await ask({ text: t('sharelink.stopAsk', { name: l.name }), confirm: t('sharelink.stop'), danger: true }))) return;
    stopping = l.id;
    try {
      await del(`/api/share-links/${l.id}`);
      toast(t('sharelink.stopped', { name: l.name }));
      await load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      stopping = 0;
    }
  }
</script>

{#if loadError || list.length}
  <h2 class="group">{t('sharelink.list')} <HelpTip text={t('help.shareLinks')} /></h2>
  {#if loadError}
    <LoadFailed inline message={loadError} onretry={load} />
  {:else}
    <div class="list" data-testid="share-links">
      {#each list as l (l.id)}
        <div class="list-item">
          <Icon name="link" />
          <span class="main">
            <span class="title">{l.name}</span>
            <span class="sub path">{hostName(l.hostId)}:{l.path}</span>
            <span class="sub">{t('sharelink.until', { date: dateTime(l.expiresAt) })}</span>
            <span class="sub">{t('sharelink.downloads', { n: l.downloads })}{l.password ? ` | ${t('sharelink.withPassword')}` : ''}</span>
          </span>
          <button class="btn small" disabled={stopping === l.id} aria-label={t('sharelink.stopOne', { name: l.name })} onclick={() => stop(l)} data-testid="share-stop">{t('sharelink.stop')}</button>
        </div>
      {/each}
    </div>
  {/if}
{/if}

<style>
  /* One line, cut with "...": the file's name is above it, and two lines ended in the middle of a letter. */
  .list-item .path {
    display: block;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
</style>
