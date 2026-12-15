<script lang="ts">
  // A terminal session shared to watch, read-only, with Burrow users picked here (F3). Out of
  // pages/Terminal.svelte (audit 2026-12-15 A10); opened by show(), once the users are read.
  import type { UserSummary } from '@burrow/shared';
  import Dialog from './Dialog.svelte';
  import { errorMessage, get } from '../lib/api.js';
  import { t } from '../lib/i18n/index.svelte.js';
  import { session } from '../lib/session.svelte.js';
  import { shareSession } from '../lib/sessions.svelte.js';
  import { toast } from '../lib/ui.svelte.js';

  let { sessionId, sharedWith }: { sessionId: string; sharedWith: number[] } = $props();

  let open = $state(false);
  let users = $state<UserSummary[]>([]);
  let picked = $state<Set<number>>(new Set());
  export async function show() {
    try {
      const me = session.state?.user?.id;
      users = (await get<UserSummary[]>('/api/users')).filter((u) => u.id !== me && !u.incomplete);
      picked = new Set(sharedWith);
      open = true;
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  }
  async function save() {
    try {
      await shareSession(sessionId, [...picked]);
      open = false;
      toast(picked.size ? t('term.shared', { n: picked.size }) : t('term.unshared'));
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  }
</script>

<Dialog tour="terminal-share" bind:open title={t('term.shareTitle')}>
  <p class="dim small">{t('term.shareHint')}</p>
  {#if users.length}
    <div class="stack" data-testid="share-users">
      {#each users as u (u.id)}
        <label class="check">
          <input type="checkbox" checked={picked.has(u.id)} onchange={(e) => { const next = new Set(picked); if (e.currentTarget.checked) next.add(u.id); else next.delete(u.id); picked = next; }} data-testid="share-user" />
          {u.username} <span class="dim small">{t(`users.role.${u.role}`)}</span>
        </label>
      {/each}
    </div>
  {:else}
    <p class="small" data-testid="share-none">{t('term.shareNone')}</p>
  {/if}
  {#snippet actions()}
    <button class="btn" onclick={() => (open = false)}>{t('common.cancel')}</button>
    <button class="btn primary" disabled={!users.length} onclick={save} data-testid="share-save">{t('common.save')}</button>
  {/snippet}
</Dialog>
