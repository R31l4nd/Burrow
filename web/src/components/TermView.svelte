<script lang="ts" module>
  // Terminals on screen with the app's keyboard, volume keys and screen on: split panes are several,
  // and closing one turned these off for the others (review 2026-10-24).
  let devicePanes = 0;
  // What is typed in the text box and not sent yet, per session: kept while another tab is in front,
  // each tab its own view made anew (report e55d04: switching tabs and back, it was gone).
  const drafts = new Map<string, string>();
</script>

<script lang="ts">
  import { composePlan, oneLine, pasteSafely } from '../lib/pastesafe.js';
  import { TermPick as Pick } from '../lib/termpick.svelte.js';
  import { ask } from '../lib/confirm.svelte.js';
  import { keyBars, softKeyboard } from '../lib/keyboard.svelte.js';
  import Icon from './Icon.svelte';
  import TermCompose from './TermCompose.svelte';
  import TermHistory from './TermHistory.svelte';
  import TermKeys from './TermKeys.svelte';
  import TermPick from './TermPick.svelte';
  import TermSearch from './TermSearch.svelte';
  import TermSuggest from './TermSuggest.svelte';
  import { Terminal as XTerm } from '@xterm/xterm';
  import { FitAddon } from '@xterm/addon-fit';
  import { WebLinksAddon } from '@xterm/addon-web-links';
  import { Unicode11Addon } from '@xterm/addon-unicode11';
  import { SearchAddon } from '@xterm/addon-search';
  import '@xterm/xterm/css/xterm.css';
  import { isTermReply, type PathEntry, type ShellState, type Snippet } from '@burrow/shared';
  import { suggest, type HistoryItem, type Suggestion } from '../lib/complete/engine.js';
  import { attachTextInput } from '../lib/textinput.js';
  import { noteKey, termDebug } from '../lib/termdebug.js';
  import { note, noteEvent, noteTouch, terminalState } from '../lib/inputlog.js';
  import { cursorLine, inputAtCursor, type BufferView } from '../lib/complete/line.js';
  import { t } from '../lib/i18n/index.svelte.js';
  import { copyText, toast } from '../lib/ui.svelte.js';
  import { onDestroy, untrack } from 'svelte';
  import { sendQueue } from '../lib/sendqueue.js';
  import { HistoryLayer, type HistoryAnswer } from '../lib/termlayer.svelte.js';
  import { TermScroll } from '../lib/termscroll.js';
  import { TermTouch } from '../lib/termtouch.js';
  import { OrderedWrites } from '../lib/termwrites.js';
  import { cssVar, termTheme } from '../lib/termtheme.js';
  import { touch } from '../lib/touch.js';
  import { prefs, savePrefs } from '../lib/sessions.svelte.js';
  import { applyModifiers, DEFAULT_BAR, parseBar, volumeUpKey, type DeviceTerminal } from '../lib/terminal.js';

  // The terminal itself, without knowing where its bytes go: xterm, the
  // suggestion chips, the compose box and the key bar. Used for sessions on
  // the server (pages/Terminal.svelte) and for the Android app's direct route
  // (direct/). The parent feeds output in (write, reset, applySize) and gets
  // keystrokes and sizes out (oninput, onresize).

  let {
    owner = true,
    shell = null,
    history = [],
    snippets = [],
    run = null,
    ls = null,
    onai = null,
    oninput: toSession,
    onresize,
    onreflow = null,
    onready = null,
    onswipe = null,
    onforget = null,
    device = null,
    onscrollback = null,
    onhistory = null,
    arrowScroll = false,
    canSend = true,
    draftKey = null,
    // Written below and read by the parent through bind:limited.
    // eslint-disable-next-line no-useless-assignment
    limited = $bindable(false),
  }: {
    /** This device sets the size (else the terminal shows another device's size). */
    owner?: boolean;
    shell?: ShellState | null;
    history?: HistoryItem[];
    snippets?: Snippet[];
    /** Run a completion generator script on the host. */
    run?: ((script: string[] | string, cwd: string | null) => Promise<string>) | null;
    ls?: ((path: string) => Promise<{ dir: string; entries: PathEntry[] }>) | null;
    /** A line starting with # becomes an "ask the AI" chip; null hides it. */
    onai?: ((question: string) => void) | null;
    oninput: (data: string) => void;
    onresize: (cols: number, rows: number, active: boolean) => void;
    /** Fitted here to another size than the terminal had: what it shows moved (xterm reflows), not what the session has. */
    onreflow?: (() => void) | null;
    onready?: ((term: XTerm) => void) | null;
    onswipe?: ((step: number) => void) | null;
    /** A history suggestion held down (or right-clicked): forget that command. */
    onforget?: ((command: string) => void) | null;
    /** The Android app, when in it: plain keyboard input, volume keys, screen on. */
    device?: DeviceTerminal | null;
    /** Scrolling back is done elsewhere (Burrow's tmux keeps the history): lines back, negative forward. */
    onscrollback?: ((lines: number) => void) | null;
    /** Ask the session for its whole history (answered through showHistory): scrolled back, it is shown in the history layer. */
    onhistory?: ((mouse: boolean) => void) | null;
    /** A program on its alternate screen without the mouse (less, vim; told by the session): a scroll is arrow keys, as xterm's alternate scroll. */
    arrowScroll?: boolean;
    /** Out: the input line is a guess (no shell integration). */
    limited?: boolean;
    /** The session is connected: what the text box sends arrives. */
    canSend?: boolean;
    /** The session this is: what is typed in the text box is kept under it while the view is gone. */
    draftKey?: string | null;
  } = $props();

  let el: HTMLDivElement | undefined = $state();
  let ctrl = $state(false);
  let alt = $state(false);
  // Volume up was pressed (in the app): the next key is a special one (lib/terminal.ts volumeUpKey).
  let fn = $state(false);
  /** What a key typed becomes with the modifiers held (Ctrl, Alt, volume up), which then let go. */
  function typedKey(d: string): string {
    const out = fn && [...d].length === 1 ? volumeUpKey(d) : applyModifiers(d, ctrl, alt);
    ctrl = false;
    alt = false;
    fn = false;
    return out;
  }
  // Everything for the session goes through here, in order (lib/sendqueue.ts):
  // a part sent a moment later holds back what comes after it.
  const out = sendQueue(sendNow);
  const oninput = (d: string): void => out.now(d);
  onDestroy(() => out.flush());
  // Noted for a problem report's input recording (lib/inputlog.ts; its text only when allowed).
  function sendNow(d: string): void {
    note({ e: 'sent', text: d });
    // Typing stops a glide and a scroll still to go: they went on after the
    // first key, and the typed text ended in tmux's copy mode (audit BR-01).
    // Not the wheel's own reports, which are how a glide scrolls a program.
    if (!d.startsWith('\x1b[<') && !d.startsWith('\x1b[M')) {
      scroll.typed();
      // Typed: back to the live screen (not the terminal's own answers, a focus report).
      if (!isTermReply(d)) layer.close();
    }
    toSession(d);
  }
  let suggestions = $state<Suggestion[]>([]);
  // Where the suggestions were read from, and so where a picked one goes:
  // the text box, or the terminal's own line (typed straight in, box open or not).
  let fromBox = false;
  $effect(() => note({ e: 'suggestions', n: suggestions.length }));
  // The line they were worked out for: typed on since, a pick adds only what is still missing.
  let suggestedFor = '';
  // For a problem report: what is shown now (lib/termdebug.ts).
  $effect(() => {
    termDebug.suggestions = suggestions.length;
  });
  let aiLine = $state<string | null>(null);
  const bar = $derived(parseBar(prefs.keyBar ?? DEFAULT_BAR));

  let term: XTerm | null = null;
  let fit: FitAddon | null = null;

  // ---- output side, driven by the parent

  // A size or a reset waits for the writes before it (lib/termwrites.ts).
  const writes = new OrderedWrites<XTerm>();

  export function write(data: string): void {
    writes.put(data);
    layer.output();
  }

  // Output played again (a kept tab back in front, lib/termpool.ts): the
  // terminal's answers to the queries in it (a tmux asks what terminal this
  // is) went out the first time, and would land in the shell as text.
  let replaying = 0;
  export function replay(data: string): void {
    if (!term) return;
    replaying++;
    writes.put(data, () => replaying--);
  }

  /** A full screen (snapshot) at a given size. */
  export function reset(data: string, cols: number, rows: number): void {
    layer.close();
    writes.inTurn((t, now) => {
      t.reset();
      t.resize(cols, rows);
      now(data);
    });
  }

  /** The size the session runs at; ours when we own it, else shown as is. */
  export function applySize(cols: number, rows: number, isOwner: boolean): void {
    if (!isOwner) return writes.inTurn((t) => t.resize(cols, rows));
    const moved = fitHere();
    // Ours, but the session runs at another size (reported while the
    // keyboard or the text box took room): tell it this one, or the program
    // draws for fewer rows than shown and leaves empty rows below it.
    if (term && (term.cols !== cols || term.rows !== rows)) onresize(term.cols, term.rows, false);
    if (moved) onreflow?.();
  }

  // ---- search in what the terminal shows (its scrollback)

  let searchAddon: SearchAddon | null = null;
  let searching = $state(false);
  let matchCase = $state(false);
  let found = $state<{ at: number; of: number } | null>(null);
  let searchBar: TermSearch | undefined = $state();
  const DECORATIONS = { matchOverviewRuler: '#888', activeMatchColorOverviewRuler: '#888', matchBackground: '#d9a40066', activeMatchBackground: '#d9a400' };

  export function openSearch(): void {
    searching = true;
    queueMicrotask(() => searchBar?.focus());
  }
  function find(query: string, dir: 1 | -1) {
    if (!searchAddon || !query) return void (found = null);
    const opts = { caseSensitive: matchCase, decorations: DECORATIONS };
    if (dir === 1) searchAddon.findNext(query, opts);
    else searchAddon.findPrevious(query, opts);
  }
  function closeSearch() {
    searching = false;
    found = null;
    searchAddon?.clearDecorations();
    term?.focus();
  }

  export function focus(): void {
    term?.focus();
  }

  // The keyboard up on a phone: the terminal keeps the rows it had, and the
  // part around the cursor shows (the box scrolls). Fewer rows would make the
  // programs redraw for each keyboard, and some do that badly: an assistant
  // in a tmux attach lost its input line (report f18108; anthropics/claude-
  // code #52660, #74122). The height those rows take, while kept.
  let keptHeight = $state<number | null>(null);
  let rowsDown = 0;

  // A fit to other rows moves what xterm shows (lines go into or come out of its scrollback); when
  // the session keeps its size, nothing draws it again. A tab back in front fitted after the screen
  // was drawn again whole, on a busy phone: two frames through each other (reports d1113b, 92eaa5).
  // Said after the size went out: the screen drawn again is the one at that size (said before it, the
  // server's copy came at the old size, and the fit after it moved the lines once more: the 2.24.0 gate).
  function fitHere(): boolean {
    if (!term || !fit) return false;
    const [cols, rows] = [term.cols, term.rows];
    fit.fit();
    return term.cols !== cols || term.rows !== rows;
  }

  /** Our own fitted size; applied locally only while this device is the active one. */
  export function refit(active = false): void {
    if (!term || !fit) return;
    const keep = softKeyboard.open && keyBars.show;
    if (keep !== (keptHeight !== null)) {
      const screen = term.element?.querySelector<HTMLElement>('.xterm-screen');
      keptHeight = keep && rowsDown && screen ? (screen.offsetHeight / term.rows) * rowsDown + 8 : null;
      if (keptHeight === null && wrapEl) wrapEl.scrollTop = 0;
      // The kept height first on the page, then the fit measures it.
      if (keep === (keptHeight !== null)) return void requestAnimationFrame(() => (refit(active), followCursor()));
    }
    const dims = fit.proposeDimensions();
    if (!dims || !dims.cols || !dims.rows) return;
    const moved = (owner || active) && fitHere();
    onresize(dims.cols, dims.rows, active);
    if (moved) onreflow?.();
    if (!softKeyboard.open) rowsDown = dims.rows;
    Object.assign(terminalState, { cols: dims.cols, rows: dims.rows });
  }

  // A phone's keyboard slides in and out in steps (Android animates it): fitted
  // once it has settled, not at every step. The steps before it counted as a
  // keyboard went out as fewer rows (the program in the terminal redrew for
  // each) and were taken for the rows without it (report b00aad).
  const SETTLE_MS = 200;
  let settling: ReturnType<typeof setTimeout> | undefined;
  function refitSettled(): void {
    clearTimeout(settling);
    if (!keyBars.show) return refit(false);
    settling = setTimeout(() => refit(false), SETTLE_MS);
  }
  $effect(() => () => clearTimeout(settling));

  // The keyboard's coming and going is measured on its own (keyboard.svelte.ts),
  // not always before the terminal's box resizes: fit again when it changes.
  $effect(() => {
    void softKeyboard.open;
    queueMicrotask(refitSettled);
  });

  /**
   * While the rows are kept: the bottom of the terminal in sight, where a
   * program keeps its input line and what goes under it (an assistant's box
   * edge and status lines fell off when the view followed the cursor,
   * report c7f699). Only a cursor above that part is followed, with a line
   * of room below it.
   */
  function followCursor(): void {
    if (keptHeight === null || !term || !wrapEl) return;
    const line = (keptHeight - 8) / term.rows;
    const y = 4 + term.buffer.active.cursorY * line;
    const view = wrapEl.clientHeight;
    // The terminal's own bottom edge (the box can hold more under it).
    const bottom = el ? Math.max(0, Math.ceil(el.getBoundingClientRect().bottom - wrapEl.getBoundingClientRect().top + wrapEl.scrollTop - view)) : 0;
    if (y >= bottom) wrapEl.scrollTop = bottom;
    else if (y + 2 * line > wrapEl.scrollTop + view) wrapEl.scrollTop = Math.ceil(y + 2 * line - view);
    else if (y < wrapEl.scrollTop) wrapEl.scrollTop = Math.max(0, Math.floor(y - line));
  }
  // The box smaller while the rows are kept (a row of suggestions came under it): the terminal keeps
  // its size, so nothing else scrolls; the line typed on went under that row (report c2f122).
  $effect(() => {
    if (!wrapEl) return;
    const ro = new ResizeObserver(() => {
      followCursor();
      // The terminal's room with the row's (shown or not), less the row: the same either way, so
      // keeping the row or not does not change it.
      const next = wrapEl!.nextElementSibling;
      const row = next instanceof HTMLElement && next.classList.contains('suggest') ? next.offsetHeight : 0;
      roomy = wrapEl!.offsetHeight + row - (composeOne + 9) >= 160;
    });
    ro.observe(wrapEl);
    return () => ro.disconnect();
  });
  // For the input recording: how the terminal was set when a report is made.
  $effect(() => void (terminalState.compose = prefs.compose));

  export function zoom(step: number): void {
    if (!term) return;
    const size = Math.max(8, Math.min(32, (term.options.fontSize ?? 14) + step));
    term.options.fontSize = size;
    prefs.fontSize = size;
    savePrefs();
    refit(true);
  }

  /**
   * Put a command on the input line without running it (AI answer): into
   * the compose box, or typed after clearing the line (Ctrl-E, Ctrl-U).
   */
  export function insertCommand(command: string): void {
    // One line, nothing in it that acts as Enter (a CR in an AI answer ran it).
    const line = oneLine(command);
    if (prefs.compose) {
      composeText = line;
      composeBox?.focus();
      return;
    }
    oninput(`\x05\x15${line}`);
    term?.focus();
  }

  /** A snippet: typed, and run when asked. Pasted only: never run by a line break in it. */
  export function typeLine(command: string, runIt: boolean): void {
    if (runIt) {
      typed(`${command}\r`);
      term?.focus();
      return;
    }
    const how = pasteSafely(command);
    if ('send' in how) {
      oninput(how.send);
      term?.focus();
      return;
    }
    // Several lines: into the text box, to be looked at and sent by hand.
    if (!prefs.compose) toggleCompose();
    composeText = how.stage;
    queueMicrotask(() => composeBox?.focus());
  }

  // Text and its Enter go out as separate writes, a moment apart. Arriving
  // together ("ls\r" in one read), programs that watch for pastes (an
  // assistant in the person's own tmux) took the Enter for part of a paste
  // and did not run the line.
  const ENTER_PAUSE_MS = 100;
  function typed(data: string): void {
    data
      .split(/(\r)/)
      .filter(Boolean)
      .forEach((part, i) => (i === 0 ? out.now(part) : out.after(part, ENTER_PAUSE_MS)));
  }

  export function toggleCompose(): void {
    prefs.compose = !prefs.compose;
    savePrefs();
    suggestions = [];
    setTimeout(() => (prefs.compose ? composeBox?.focus() : term?.focus()), 50);
  }

  // ---- auto-complete

  const noRun = async () => '';
  let completeSeq = 0;
  let completeTimer: ReturnType<typeof setTimeout> | null = null;
  function scheduleComplete() {
    if (completeTimer) clearTimeout(completeTimer);
    completeTimer = setTimeout(() => void runComplete(), 60);
  }
  // Again when the shell's state changes, and when the history arrives (it
  // comes a moment after a command ran: the list stayed without it until
  // the next key).
  $effect(() => {
    void shell;
    void history;
    scheduleComplete();
  });

  async function runComplete() {
    if (!term) return;
    const buf = term.buffer.active;
    // With the compose box, the input is exactly what is in the box.
    const line = cursorLine(buf as unknown as BufferView);
    // The text box when something is in it; else the terminal's own line
    // (typed straight in with the box open: that got no suggestions).
    const boxed = prefs.compose && !!composeText;
    const input = currentInput(boxed);
    const seq = ++completeSeq;
    // For a problem report: how this went, without the text (lib/termdebug.ts).
    Object.assign(termDebug, {
      compose: prefs.compose,
      buffer: buf.type,
      integration: !!shell?.integration,
      atPrompt: !!shell?.atPrompt,
      promptKnown: !!shell?.prompt,
      cursorLineLength: line.length,
      inputFound: input !== null,
      inputLength: input?.text.length ?? 0,
      completeRuns: termDebug.completeRuns + 1,
    });
    // Nothing typed yet, right after a command: what usually comes next here.
    // Not inside another program's screen (a tmux of your own): the last
    // command there is not this shell's.
    const emptyPrompt = input !== null && !input.text.trim();
    if (emptyPrompt && shell?.lastCommand && buf.type !== 'alternate' && (shell.atPrompt || !shell.integration)) {
      aiLine = null;
      const next = history.find((h) => h.command === shell!.lastCommand)?.next ?? [];
      suggestions = next.map((c) => ({ label: c, insert: c, kind: 'history' as const, description: t('term.nextHint') }));
      fromBox = boxed;
      suggestedFor = input.text;
      return;
    }
    if (!input || !input.text.trim()) {
      suggestions = [];
      aiLine = null;
      return;
    }
    limited = input.limited;
    if (onai && input.text.trimStart().startsWith('#')) {
      aiLine = input.text.trimStart().replace(/^#+\s*/, '');
      suggestions = [];
      return;
    }
    aiLine = null;
    // The session's own run function, the same each time: the generator
    // answers are kept per run function (complete/engine.ts).
    const result = await suggest({
      line: input.text,
      history,
      snippets,
      cwd: shell?.cwd ?? null,
      run: run ?? noRun,
      ls: (path) => (ls ? ls(path) : Promise.resolve({ dir: path, entries: [] })),
    }).catch(() => []);
    // A slower, older request must not overwrite a newer answer.
    if (seq === completeSeq) {
      suggestions = result;
      fromBox = boxed;
      suggestedFor = input.text;
    }
  }

  /** What is typed now: the text box's text, or the terminal's own line. */
  function currentInput(boxed: boolean): { text: string; limited: boolean } | null {
    if (boxed) return { text: composeText, limited: false };
    if (!term) return null;
    const buf = term.buffer.active;
    return inputAtCursor(buf as unknown as BufferView, term.cols, shell, buf.type === 'alternate');
  }

  // Held down (a phone) or right-clicked: a history chip asks to be forgotten.
  async function forget(s: Suggestion) {
    if (!onforget || s.kind !== 'history') return;
    if (!(await ask({ text: t('term.forgetConfirm', { command: s.label }), confirm: t('term.forget'), danger: true }))) return;
    onforget(s.label);
    suggestions = suggestions.filter((x) => !(x.kind === 'history' && x.label === s.label));
  }
  function pick(s: Suggestion) {
    suggestions = [];
    // Typed on after the list was made: only the rest (typed past it: nothing).
    const now = currentInput(prefs.compose && fromBox)?.text ?? suggestedFor;
    const ahead = now.startsWith(suggestedFor) ? now.slice(suggestedFor.length) : null;
    if (ahead === null || !s.insert.startsWith(ahead)) return;
    const insert = oneLine(s.insert.slice(ahead.length));
    if (prefs.compose && fromBox) {
      composeText += insert;
      composeBox?.focus();
      scheduleComplete();
      return;
    }
    oninput(insert);
    term?.focus();
  }

  // ---- compose box: a plain text field, sent as a whole

  let composeText = $state(untrack(() => (draftKey ? (drafts.get(draftKey) ?? '') : '')));
  $effect(() => {
    if (!draftKey) return;
    if (composeText) drafts.set(draftKey, composeText);
    else drafts.delete(draftKey);
  });
  let composeBox: TermCompose | undefined = $state();
  // Typing straight into the terminal with the keyboard up: the box folds
  // to a key in the bar, so the terminal gets its rows (on a foldable's
  // inner screen an assistant's input line fell off: report e03c6e). A tap
  // on that key, or the keyboard going down, brings it back.
  let termFocused = $state(false);
  let unfolded = $state(false);
  const composeFolded = $derived(prefs.compose && softKeyboard.open && termFocused && !unfolded && !composeText);
  function unfoldCompose() {
    unfolded = true;
    setTimeout(() => composeBox?.focus(), 0);
  }

  function sendCompose(enter = true) {
    // Not connected: the text stays, it would be dropped on the way and
    // the box emptied as if sent (AUDIT2 TERM-06).
    if (!canSend) {
      toast(t('term.notSent'));
      composeBox?.focus();
      return;
    }
    const plan = composePlan(composeText, enter, !!term?.modes.bracketedPasteMode);
    if ('keep' in plan) {
      // Held with several lines: nothing goes out (a line break could run a
      // line); they stay here to be sent with Send.
      toast(t('term.keepLines'));
      composeBox?.focus();
      return;
    }
    if ('paste' in plan) {
      // A program that asks for pastes to be marked (tmux, an assistant, a
      // shell's line editor): the lines as one paste, then Enter apart.
      // One by one they were a message each (reported with a log pasted).
      term?.paste(plan.paste);
      out.after('\r', ENTER_PAUSE_MS);
    } else typed(plan.type);
    composeText = '';
    suggestions = [];
    aiLine = null;
    composeBox?.focus();
  }

  // The text box in the terminal's own font size, one line of it high (and
  // never below 28 px, the key bar's height): at 36 px at least, a small font sat in a
  // box that looked empty (reports efc5af, 03f3f5).
  const composeLine = $derived(Math.round(prefs.fontSize * 1.4));
  const composeOne = $derived(Math.max(28, composeLine + 10));
  function enterPressed() {
    if (composeText.trim()) sendCompose(true);
    else oninput('\r');
  }
  // The text size is set on the terminal there is (below), not by making a new
  // one: a zoom or a pinch built it afresh, and the screen and its history were
  // gone while the session went on (AUDIT2 TERM-04).
  $effect(() => {
    const size = prefs.fontSize;
    if (term && term.options.fontSize !== size) {
      term.options.fontSize = size;
      refit(true);
    }
  });

  $effect(() => {
    if (!el) return;
    const xterm = new XTerm({
      fontFamily: cssVar('--mono'),
      fontSize: untrack(() => prefs.fontSize),
      scrollback: 5000,
      cursorBlink: true,
      allowProposedApi: true,
      // A program's own colours can be unreadable on ours (tmux's black on
      // green bar was 2:1): xterm lightens or darkens the text to 4.5:1.
      minimumContrastRatio: 4.5,
      theme: termTheme(),
    });
    const fitAddon = new FitAddon();
    xterm.loadAddon(fitAddon);
    xterm.loadAddon(new WebLinksAddon());
    searchAddon = new SearchAddon();
    xterm.loadAddon(searchAddon);
    searchAddon.onDidChangeResults((r) => (found = r.resultCount > 0 ? { at: r.resultIndex + 1, of: r.resultCount } : { at: 0, of: 0 }));
    // Ctrl+Shift+F searches what the terminal shows (Ctrl+F stays the
    // shell's: one character forward).
    xterm.attachCustomKeyEventHandler((e) => {
      if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'f') {
        // The terminal's own: not also the workspace's search around it.
        e.preventDefault();
        openSearch();
        return false;
      }
      return true;
    });
    xterm.loadAddon(new Unicode11Addon());
    xterm.unicode.activeVersion = '11';
    xterm.open(el);
    term = xterm;
    // The letters' own font can come after the terminal measured them (a first visit, an update):
    // measured with the stand-in (Consolas on Windows, narrower), each line ran past the right edge
    // until the font size was changed (2026-12-10). Measured again, and fitted, once it is there.
    const family = cssVar('--mono');
    const font = `${xterm.options.fontSize}px ${family}`;
    if (document.fonts && !document.fonts.check(font))
      void document.fonts.load(font).then(() => {
        if (term !== xterm) return;
        xterm.options.fontFamily = 'monospace';
        xterm.options.fontFamily = family;
        refit(true);
      });
    writes.use(xterm);
    fit = fitAddon;
    untrack(() => onready?.(xterm));

    // Light/dark or the accent changed (Settings, or the system): new colours.
    const retheme = () => (xterm.options.theme = termTheme());
    const themeWatch = new MutationObserver(retheme);
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent'] });
    const scheme = matchMedia('(prefers-color-scheme: dark)');
    scheme.addEventListener('change', retheme);

    const onParsed = xterm.onWriteParsed(() => (scheduleComplete(), followCursor()));
    // The grips go along when the lines scroll.
    const onScrolled = xterm.onScroll(() => selection.picked && selection.placeHandles());
    const onData = xterm.onData((d) => {
      // Its answers to the questions in output played again went out the first time; keys typed meanwhile go (review 2026-10-24: every Esc-led key was dropped).
      if (replaying && isTermReply(d)) return;
      if (d.startsWith('\x1b[<') || d.startsWith('\x1b[M')) return scroll.mouseReport(d);
      oninput(typedKey(d));
    });
    // Focusing the terminal on this device takes over the size, like tmux's
    // window-size "latest".
    const ta = xterm.textarea;
    const onFocus = () => ((termFocused = true), (unfolded = false), refit(true));
    // Not in the blur itself: leaving the page takes the field away mid-teardown.
    const onBlur = () => queueMicrotask(() => (termFocused = false));
    ta?.addEventListener('focus', onFocus);
    ta?.addEventListener('blur', onBlur);
    // Soft keyboards: no autocorrect, capitals or suggestions in a shell.
    for (const [k, v] of Object.entries({ autocorrect: 'off', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' })) {
      ta?.setAttribute(k, v);
    }
    // The keyboard's events, by kind, for a problem report. On the
    // terminal's element and before the soft keyboard's handling below: that
    // stops the keyboard's own events (229, input, composition) before they
    // reach the field, and a report then held only the real keys (report
    // 117251: its replay typed "00" and two backspaces, not "/logout").
    const keyKinds = ['keydown', 'keypress', 'beforeinput', 'input', 'compositionstart', 'compositionend'];
    const recordKinds = [...keyKinds, 'compositionupdate'];
    const fromField = (e: Event) => !!ta && e.target === ta;
    const keyNoted = (e: Event) => fromField(e) && noteKey(e);
    const record = (e: Event) => fromField(e) && noteEvent(e, ta ?? null);
    for (const k of keyKinds) xterm.element?.addEventListener(k, keyNoted, { capture: true });
    for (const k of recordKinds) xterm.element?.addEventListener(k, record, { capture: true });
    // A soft keyboard's typing: sent once and exactly (lib/textinput.ts),
    // not through xterm's guesses, which sent corrected text twice. Only on
    // a touch screen; a computer's keyboard stays xterm's.
    const stopText =
      ta && xterm.element && navigator.maxTouchPoints > 0
        ? attachTextInput(
            xterm.element,
            ta,
            (d) => {
              // Ctrl, Alt or Vol+ held from the bar: a control key went, not the letter (lib/textinput.ts starts over).
              const held = ctrl || alt || fn;
              oninput(typedKey(d));
              return held;
            },
            (text) => xterm.paste(text),
          )
        : () => {};
    // In the app: while the terminal has the keyboard, plain characters (no
    // suggestions or corrections, as Termux and Termius type).
    // After the event, not in it: leaving the page takes the field away while
    // it has the focus, and its blur comes while Svelte tears the page down
    // (where changing state is refused: state_unsafe_mutation).
    const onTextFocus = () => queueMicrotask(() => (typing = true));
    const onTextBlur = () => queueMicrotask(() => (typing = false));
    ta?.addEventListener('focus', onTextFocus);
    ta?.addEventListener('blur', onTextBlur);
    // A terminal bell: a short buzz, as a phone does for a message.
    const onBell = xterm.onBell(() => navigator.vibrate?.(60));
    const onWheel = (e: WheelEvent) => scroll.wheel(e);
    xterm.element?.addEventListener('wheel', onWheel, { capture: true, passive: false });

    const ro = new ResizeObserver(refitSettled);
    ro.observe(el);

    return () => {
      ro.disconnect();
      ta?.removeEventListener('focus', onFocus);
      ta?.removeEventListener('blur', onBlur);
      ta?.removeEventListener('focus', onTextFocus);
      ta?.removeEventListener('blur', onTextBlur);
      onBell.dispose();
      for (const k of keyKinds) xterm.element?.removeEventListener(k, keyNoted, { capture: true });
      for (const k of recordKinds) xterm.element?.removeEventListener(k, record, { capture: true });
      xterm.element?.removeEventListener('wheel', onWheel, { capture: true });
      stopText();
      onData.dispose();
      onParsed.dispose();
      onScrolled.dispose();
      themeWatch.disconnect();
      scheme.removeEventListener('change', retheme);
      if (completeTimer) clearTimeout(completeTimer);
      xterm.dispose();
      term = null;
      writes.use(null);
      fit = null;
    };
  });

  // ---- the Android app: keyboard, volume keys, screen

  let typing = $state(false);
  $effect(() => {
    if (!device) return;
    void device.terminal({ input: typing, keys: true, screen: true }).catch(() => {});
  });
  $effect(() => {
    const d = device;
    if (!d) return;
    // Volume down is Ctrl, volume up the next key's special meaning; each for one key.
    const off = d.on('volumeKey', (k) => {
      if (k === 'down') ctrl = !ctrl;
      else if (k === 'up') fn = !fn;
    });
    devicePanes++;
    return () => {
      off();
      if (--devicePanes === 0) void d.terminal({ input: false, keys: false, screen: false }).catch(() => {});
    };
  });

  // Not in the app: a phone's own browser keeps the screen on while here.
  $effect(() => {
    if (device || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let done = false;
    const take = () => {
      if (document.visibilityState !== 'visible' || done) return;
      navigator.wakeLock.request('screen').then(
        (l) => (done ? void l.release() : (lock = l)),
        () => {},
      );
    };
    take();
    document.addEventListener('visibilitychange', take);
    return () => {
      done = true;
      document.removeEventListener('visibilitychange', take);
      void lock?.release();
    };
  });

  // Typing in the text box: it keeps the focus (and its keyboard); the bar's key went to the shell all the same.
  function keyPressed() {
    if (!composeBox?.focused()) term?.focus();
  }

  // ---- select and copy with a finger: hold on a word, drag to take more

  const selection = new Pick(() => term ?? undefined, () => wrapEl);
  let wrapEl: HTMLDivElement | undefined = $state();
  // An empty row keeps its room while typing (report 19a340): on a phone only while the keyboard is
  // up. With it down nothing is typed or suggested, and the empty row took the terminal's room
  // (report 58d667; a low panel's terminal squeezed under 140 px too). A computer's keyboard is
  // always there, also in a window narrow enough for the key bar (report 60b0b5: it jumped), so
  // there the row stays where the terminal keeps room beside it: in a low panel of a narrow
  // window it took the terminal under 140 px (the 2.30.5 gate), and there it comes and goes.
  let roomy = $state(true);
  const keepRow = $derived((!keyBars.touch && roomy) || softKeyboard.open);
  // A finger held on the text: Burrow's selection, not the phone's menu nor
  // xterm's own word pick (which took the line below). A mouse's right
  // click keeps the browser's menu (copy, paste).
  function holdMenu(e: MouseEvent) {
    if ((e as PointerEvent).pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();
  }
  async function copyPick() {
    const text = selection.text();
    if (text && (await copyText(text))) toast(t('common.copied'));
    selection.clear();
  }
  // In the app: Android's own floating menu over the selection (Copy,
  // Paste, Select all), as anywhere else on the phone, in place of the
  // page's bar. An older app has no such menu: the bar stays.
  let nativeMenu = $state(false);
  $effect(() => {
    const d = device;
    nativeMenu = false;
    void d?.info().then((i) => (nativeMenu = !!i?.selectionMenu && !!d.selectionMenu), () => {});
  });
  $effect(() => {
    if (!nativeMenu || !device?.selectionMenu) return;
    const at = selection.picked && !selection.selecting ? selection.box() : null;
    void device.selectionMenu(at).catch(() => {});
  });
  $effect(() => {
    const d = device;
    if (!nativeMenu || !d?.selectionMenu) return;
    const off = d.on('selectionAction', (a) => {
      if (a === 'copy') void copyPick();
      else if (a === 'paste') void pasteHere();
      else if (a === 'all') selection.selectAll();
      else selection.clear();
    });
    return () => {
      off();
      void d.selectionMenu?.(null).catch(() => {});
    };
  });
  async function pasteHere() {
    selection.clear();
    try {
      const text = await navigator.clipboard.readText();
      if (text) term?.paste(text);
    } catch {
      toast(t('term.pasteDenied'), 'error');
    }
    term?.focus();
  }

  // ---- scrolling, the history layer and the fingers (lib/termscroll.ts, termlayer.svelte.ts, termtouch.ts)

  const layer: HistoryLayer = new HistoryLayer({ term: () => term, fontSize: () => prefs.fontSize, onclosed: () => scroll.stop() });
  const scroll: TermScroll = new TermScroll({ term: () => term, send: oninput, onscrollback: () => onscrollback, onhistory: () => onhistory, arrowScroll: () => arrowScroll }, layer);
  export const closeLayer = () => layer.close();
  export const showHistory = (answer: HistoryAnswer) => scroll.showHistory(answer);
  const fingers = new TermTouch({
    term: () => term,
    scroll,
    selection,
    fontSize: () => prefs.fontSize,
    sized: () => refit(true),
    keepSize: (size) => {
      prefs.fontSize = size;
      savePrefs();
    },
    swiped: (step) => onswipe?.(step),
  });
  /** Noted for a problem report's input recording, then done. */
  const noted = (then: (e: TouchEvent) => void) => (e: TouchEvent) => {
    noteTouch(e, el ?? null);
    then(e);
  };
  const touches = { start: noted((e) => fingers.start(e)), move: noted((e) => fingers.move(e)), end: noted((e) => fingers.end(e)) };
</script>

{#if searching}
  <TermSearch bind:this={searchBar} bind:matchCase {found} onfind={find} onclose={closeSearch} />
{/if}

<div class="term-wrap" class:other={!owner} class:kept={keptHeight !== null} data-main bind:this={wrapEl} use:touch={touches} oncontextmenucapture={holdMenu}>
  {#if selection.picked && !nativeMenu}
    <!-- Held on the text: what to do with the selection (in the app, Android's own menu). -->
    <div class="pickbar" role="toolbar" aria-label={t('term.selection')} data-testid="term-pickbar">
      <button class="btn small" onclick={copyPick} data-testid="term-copy"><Icon name="copy" size={16} /> {t('common.copy')}</button>
      <button class="btn small" onclick={() => selection.selectAll()}><Icon name="check" size={16} /> {t('term.selectAll')}</button>
      <button class="btn small" onclick={pasteHere}><Icon name="clipboard" size={16} /> {t('term.paste')}</button>
      <button class="icon-btn" aria-label={t('common.close')} title={t('common.close')} onclick={() => selection.clear()}><Icon name="close" size={16} /></button>
    </div>
  {/if}
  <TermPick pick={selection} />
  <div class="term" class:own-history={!!onscrollback} bind:this={el} style:min-height={keptHeight !== null ? `${keptHeight - 8}px` : null} data-testid="terminal" data-private></div>
  {#if layer.now?.lines}
    <TermHistory {layer} wrap={wrapEl} kept={keptHeight !== null} typing={() => !!term?.element?.contains(document.activeElement)} onlive={() => (layer.close(), term?.focus())} />
  {/if}
</div>

<!-- The row stays, empty or not: coming and going it made the terminal jump up and down while
     typing, on a computer (report 854cb3) and on a phone too (report 19a340, the user chose the
     room kept), there while the keyboard is up; with it down, only when there is something in it (keepRow). -->
{#if suggestions.length || aiLine !== null || keepRow}
  <TermSuggest {suggestions} {aiLine} font={prefs.fontSize} height={composeOne} onpick={pick} onforget={onforget ? forget : null} onai={() => onai?.(aiLine ?? '')} />
{/if}

{#if prefs.compose && !composeFolded}
  <TermCompose bind:this={composeBox} bind:text={composeText} font={prefs.fontSize} line={composeLine} one={composeOne} onenter={enterPressed} onsend={sendCompose} oninput={scheduleComplete} />
{/if}

<!-- For a finger: not on a computer with its own keyboard. -->
{#if keyBars.show}
<TermKeys {bar} bind:ctrl bind:alt bind:fn {typedKey} onsend={oninput} onpressed={keyPressed} onfocus={() => term?.focus()} onunfold={composeFolded ? unfoldCompose : null} />
{/if}

<style>
  /* Scrolls only when another device's larger size is shown; at this
     device's own size there is nothing beyond the terminal to scroll to. */
  .term-wrap {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden;
    background: var(--bg-sunken);
    touch-action: pan-y;
    /* A finger's scroll stays in the terminal: never the browser's pull to reload. */
    overscroll-behavior: none;
  }
  .term-wrap.other {
    overflow: auto;
  }
  /* Rows kept while the keyboard is up: the box scrolls to the cursor (from script). */
  .term-wrap.kept {
    overflow-y: auto;
    scrollbar-width: none;
  }
  /* Inside the terminal's width on any phone: the buttons wrap rather than
     run off the screen (four in a row did at 343 px). */
  .pickbar {
    position: absolute;
    top: 6px;
    left: 8px;
    right: 8px;
    z-index: 5;
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 6px;
    padding: 6px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg-raised);
    box-shadow: var(--shadow);
  }
  .pickbar :global(.btn) {
    width: auto;
  }
  /* Its padding outside the height the fit measures: the fit addon takes the
     parent's height and width for the room, and with the padding inside them
     a row (or a column) too many went under the box's edge at some sizes
     (report de3278: the prompt half under the text box). */
  .term {
    box-sizing: content-box;
    height: calc(100% - 8px);
    padding: 4px;
  }
  /* In Burrow's tmux the history is tmux's, shown in the history layer with its own scroll bar:
     xterm's scroll bar (what came before tmux) stood beside it, a second one (report 9360fc). */
  .term.own-history :global(.xterm-viewport) {
    scrollbar-width: none;
  }
  .term.own-history :global(.xterm-viewport::-webkit-scrollbar) {
    display: none;
  }
</style>
