<script lang="ts">
  import { t } from '../lib/i18n/index.svelte.js';
  import Icon from './Icon.svelte';

  // The text box under a terminal: a plain text field, sent as a whole. What is sent, and how, is TermView's.
  let {
    text = $bindable(),
    font,
    line,
    one,
    onenter,
    onsend,
    oninput,
  }: {
    text: string;
    /** The terminal's font size, a line of it, and the box one line high (px). */
    font: number;
    line: number;
    one: number;
    /** Enter, also with nothing in the box. */
    onenter: () => void;
    /** The send button; `enter` false when it was held: onto the line, not run. */
    onsend: (enter: boolean) => void;
    /** Something typed in the box. */
    oninput: () => void;
  } = $props();

  let box: HTMLTextAreaElement | undefined = $state();

  export function focus(): void {
    box?.focus();
  }
  export function focused(): boolean {
    return !!box && document.activeElement === box;
  }

  function autoGrow() {
    if (!box) return;
    box.style.height = `${one}px`;
    // Empty: one line, whatever the placeholder (which can wrap) measures.
    if (!box.value) return;
    if (box.scrollHeight > box.clientHeight) {
      box.style.height = `${Math.min(box.scrollHeight + 2, window.innerHeight * 0.3)}px`;
      box.style.overflowY = box.scrollHeight + 2 > window.innerHeight * 0.3 ? 'auto' : 'hidden';
    }
  }
  // Also after sending (the box empties) or a suggestion is added.
  $effect(() => {
    void text;
    queueMicrotask(autoGrow);
  });

  let shiftHeld = false;
  function composeKey(e: KeyboardEvent) {
    shiftHeld = e.shiftKey;
    // Enter sends; Shift+Enter makes a new line.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      onenter();
    }
  }
  // A phone's keyboard often sends its Enter as "a new line" (no Enter
  // key event, or one marked as composing): that sends too.
  function composeBeforeInput(e: InputEvent) {
    if (e.inputType !== 'insertLineBreak' || shiftHeld) return;
    e.preventDefault();
    onenter();
  }

  // The send button sends and runs. Held down: onto the line without Enter, to edit there.
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let held = false;
  function sendDown() {
    held = false;
    holdTimer = setTimeout(() => {
      held = true;
      if (text) onsend(false);
    }, 500);
  }
  function sendUp() {
    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = null;
  }
</script>

<form
  class="compose"
  style:--compose-font="{font}px"
  style:--compose-line="{line}px"
  style:--compose-one="{one}px"
  onsubmit={(e) => {
    e.preventDefault();
    // The click after a hold: already on the line.
    if (held) return void (held = false);
    onsend(true);
  }}
>
  <textarea
    bind:this={box}
    bind:value={text}
    rows="1"
    enterkeyhint="send"
    autocapitalize="off"
    placeholder={t('term.composePlaceholder')}
    aria-label={t('term.composePlaceholder')}
    data-testid="compose"
    oninput={() => (autoGrow(), oninput())}
    onkeydown={composeKey}
    onbeforeinput={composeBeforeInput}
  ></textarea>
  <button
    class="send"
    title={t('term.composeSendHold')}
    aria-label={t('term.composeSend')}
    data-testid="compose-send"
    onpointerdown={sendDown}
    onpointerup={sendUp}
    onpointerleave={sendUp}
    oncontextmenu={(e) => e.preventDefault()}><Icon name="send" size={18} /></button
  >
</form>

<style>
  /* The send button grows with the box beside it: one line, both as tall
     as a key (36 px at least); more lines, both taller. */
  .compose {
    display: flex;
    align-items: stretch;
    gap: 4px;
    padding: 4px;
    border-top: 1px solid var(--border);
    background: var(--bg-raised);
  }
  /* One line in the terminal's font size, as tall as the button beside it
     (line + 2x6 + 2x1, 36 px at least); more lines grow the box from script
     (autoGrow), because field-sizing is not supported everywhere (Firefox
     on Android). */
  .compose textarea::placeholder {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .compose textarea {
    flex: 1;
    box-sizing: border-box;
    height: var(--compose-one, 30px);
    min-height: var(--compose-one, 30px);
    max-height: 30dvh;
    resize: none;
    overflow-y: hidden;
    font: var(--compose-font, 14px) / var(--compose-line, 20px) var(--mono);
    padding: 4px 8px;
  }
  .send {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    min-height: var(--compose-one, 30px);
    border-radius: 8px;
    border: 1px solid var(--accent);
    background: var(--accent);
    color: var(--accent-text);
    font-size: 1.1rem;
    cursor: pointer;
  }
</style>
