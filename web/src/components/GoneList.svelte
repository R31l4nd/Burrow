<script lang="ts">
  // Containers gone from these hosts in the last week whose last lines Burrow
  // kept there when it removed or replaced them (server/src/docker/gone.ts):
  // each opens its kept log, read-only. A host that could not be asked is
  // said with Try again, never read as "none removed".
  import { targetKey, type GoneContainer } from '@burrow/shared';
  import Icon from './Icon.svelte';
  import LoadFailed from './LoadFailed.svelte';
  import { errorMessage, get } from '../lib/api.js';
  import { since } from '../lib/docker.svelte.js';
  import { t } from '../lib/i18n/index.svelte.js';
  import { go, to } from '../lib/router.svelte.js';

  let {
    hosts,
    project = null,
    query = '',
    oncount,
  }: {
    hosts: { id: number; name: string }[];
    /** Only this stack's (on its own page): the service names it by, no host. */
    project?: string | null;
    query?: string;
    /** How many are shown (and hosts not read), for the page to hide its section when none. */
    oncount?: (n: number) => void;
  } = $props();

  let gone = $state<GoneContainer[]>([]);
  let failed = $state<{ host: string; why: string; id: number }[]>([]);
  const ids = $derived(hosts.map((h) => h.id).join(','));

  async function readOne(h: { id: number; name: string }): Promise<void> {
    try {
      const list = await get<GoneContainer[]>(`/api/docker/${h.id}/gone`);
      gone = [...gone.filter((g) => g.hostId !== h.id), ...list].sort((a, b) => b.removedAt.localeCompare(a.removedAt));
      failed = failed.filter((f) => f.id !== h.id);
    } catch (err) {
      failed = [...failed.filter((f) => f.id !== h.id), { id: h.id, host: h.name, why: errorMessage(err) }];
    }
  }
  $effect(() => {
    void ids;
    gone = [];
    failed = [];
    for (const h of hosts) void readOne(h);
  });

  const hostName = (id: number) => hosts.find((h) => h.id === id)?.name ?? String(id);
  const shown = $derived(
    gone.filter((g) => (project === null || g.project === project) && (!query.trim() || `${g.name} ${g.service ?? ''} ${g.project ?? ''} ${hostName(g.hostId)}`.toLowerCase().includes(query.trim().toLowerCase()))),
  );
  $effect(() => oncount?.(shown.length + failed.length));
  const now = Date.now();
  const open = (g: GoneContainer) => go(to('/logs', { t: targetKey({ hostId: g.hostId, container: '', file: g.source }) }));
</script>

{#each failed as f (f.id)}
  <LoadFailed inline message={t('gone.unreadable', { host: f.host, why: f.why })} onretry={() => void readOne({ id: f.id, name: f.host })} />
{/each}
{#if shown.length}
  <div class="list" data-testid="gone-list">
    {#each shown as g (`${g.hostId}/${g.id}`)}
      <button class="list-item" onclick={() => open(g)} data-testid="gone-row">
        <span class="dot" aria-hidden="true"></span>
        <span class="main">
          <span class="title">{project !== null && g.service ? g.service : g.name}</span>
          <span class="sub dim" title={g.removedAt}>
            {t('gone.when', { how: t(`gone.how.${g.how}`), ago: since(g.removedAt, now) })}{#if project === null && hosts.length > 1}{` | ${t('gone.on', { host: hostName(g.hostId) })}`}{/if}
          </span>
        </span>
        <Icon name="file" size={16} />
      </button>
    {/each}
  </div>
{/if}
