<script lang="ts">
  import { t } from '../lib/i18n/index.svelte.js';
  import Icon from './Icon.svelte';

  // The bar that searches what a terminal shows; the search itself is TermView's (xterm's addon).
  let {
    matchCase = $bindable(false),
    found,
    onfind,
    onclose,
  }: {
    matchCase?: boolean;
    /** The match shown and how many there are; null: not searched. */
    found: { at: number; of: number } | null;
    onfind: (query: string, dir: 1 | -1) => void;
    onclose: () => void;
  } = $props();

  let query = $state('');
  let field: HTMLInputElement | undefined = $state();

  export function focus(): void {
    field?.focus();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions (Esc closes the search from any of its controls, its buttons too) -->
<form class="tsearch" role="search" onsubmit={(e) => (e.preventDefault(), onfind(query, 1))} onkeydown={(e) => e.key === 'Escape' && onclose()} data-testid="term-search">
  <input
    bind:this={field}
    bind:value={query}
    oninput={() => onfind(query, 1)}
    onkeydown={(e) => {
      // Shift+Enter goes to the previous match (Enter: the next).
      if (e.key === 'Enter' && e.shiftKey) {
        e.preventDefault();
        onfind(query, -1);
      }
    }}
    placeholder={t('term.searchHint')}
    aria-label={t('term.search')}
    autocapitalize="none"
    spellcheck="false"
    data-testid="term-search-input"
  />
  <span class="dim small count" aria-live="polite">{found ? (found.of ? t('term.searchCount', { at: found.at, of: found.of }) : t('term.searchNone')) : ''}</span>
  <button type="button" class="icon-btn" class:on={matchCase} aria-pressed={matchCase} aria-label={t('ws.caseSensitive')} title={t('ws.caseSensitive')} onclick={() => ((matchCase = !matchCase), onfind(query, 1))}>Aa</button>
  <button type="button" class="icon-btn" aria-label={t('term.searchPrev')} title={t('term.searchPrev')} onclick={() => onfind(query, -1)}><Icon name="arrow-up" size={16} /></button>
  <button type="button" class="icon-btn" aria-label={t('term.searchNext')} title={t('term.searchNext')} onclick={() => onfind(query, 1)} data-testid="term-search-next"><Icon name="arrow-down" size={16} /></button>
  <button type="button" class="icon-btn" aria-label={t('common.close')} title={t('common.close')} onclick={onclose}><Icon name="close" size={16} /></button>
</form>

<style>
  .tsearch {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px 6px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-raised);
  }
  .tsearch input {
    flex: 1;
    min-width: 0;
    height: 32px;
  }
  .tsearch .count {
    white-space: nowrap;
  }
  .tsearch .on {
    color: var(--accent);
  }
</style>
