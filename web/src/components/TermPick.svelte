<script lang="ts">
  // A finger's selection in a terminal, over it: the magnifier and the two grips (lib/termpick.svelte.ts).
  import type { TermPick } from '../lib/termpick.svelte.js';
  import { touch } from '../lib/touch.js';

  let { pick }: { pick: TermPick } = $props();
</script>

{#if pick.loupe}
  {@const loupe = pick.loupe}
  <!-- What the finger covers, above it; for the eye only (the selection itself is read out by the bar). -->
  <div class="loupe" style:left="{loupe.x}px" style:top="{loupe.y}px" style:font-size={loupe.font} style:line-height="{loupe.ch}px" aria-hidden="true" data-testid="term-loupe">
    {#each loupe.runs as r, i (i)}<span class:sel={r.sel}>{#each r.chars as c, j (j)}<b style:width="{c.cells * loupe.cw}px">{c.ch}</b>{/each}</span>{/each}
    <i class="mark" style:left="{8 + loupe.mark * loupe.cw}px"></i>
  </div>
{/if}
{#if pick.picked && !pick.selecting && pick.handles}
  {#each [['from', pick.handles.from], ['to', pick.handles.to]] as const as [end, p] (end)}
    {#if p}
      <!-- A finger's grip only; a mouse selects the usual way. -->
      <span
        class="grip {end}"
        style:left="{p.x}px"
        style:top="{p.y}px"
        aria-hidden="true"
        data-testid="term-grip"
        use:touch={{ start: (e) => pick.grab(e, end), move: (e) => pick.dragGrip(e), end: (e) => pick.dropGrip(e), cancel: (e) => pick.dropGrip(e) }}
      ></span>
    {/if}
  {/each}
{/if}

<style>
  .loupe {
    position: fixed;
    z-index: 30;
    padding: 6px 8px;
    white-space: pre;
    font-family: var(--mono);
    color: var(--text);
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: 10px;
    box-shadow: 0 4px 16px rgb(0 0 0 / 0.25);
    pointer-events: none;
  }
  .loupe b {
    display: inline-block;
    overflow: hidden;
    font-weight: inherit;
    text-align: center;
  }
  .loupe .sel {
    background: color-mix(in srgb, var(--accent) 35%, transparent);
  }
  .loupe .mark {
    position: absolute;
    top: 4px;
    bottom: 4px;
    width: 2px;
    margin-left: -1px;
    background: var(--accent);
  }
  /* A drop under each end of the selection; the box around it is what the
     finger takes (bigger than what shows). */
  .grip {
    position: absolute;
    z-index: 4;
    width: 36px;
    height: 36px;
    margin-left: -18px;
    touch-action: none;
  }
  .grip::after {
    content: '';
    position: absolute;
    top: 0;
    width: 18px;
    height: 18px;
    background: var(--accent);
    border-radius: 0 50% 50% 50%;
  }
  .grip.from::after {
    right: 18px;
    border-radius: 50% 0 50% 50%;
  }
  .grip.to::after {
    left: 18px;
  }
</style>
