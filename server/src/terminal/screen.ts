import type { ServerMessage } from '@burrow/shared';
import { exec } from '../ssh/connect.js';
import { HISTORY_ALT, HISTORY_BYTES, HISTORY_LINES, historyCommand, OWN_NONE, ownTmuxHistoryCommand } from './history.js';
import { mouseEncoding, screenModes, type LiveSession } from './live.js';
import { TMUX } from './tmux.js';

// The screen of one live session: drawn again, scrolled, its history read, and what is typed sent to
// its shell (out of tmux's history first). All of it is of that session alone; which session, and who
// may, is the manager's (audit 2026-12-15 A10).

// Lines of scrollback sent to a viewer that attaches.
const SNAPSHOT_SCROLLBACK = 2000;
/** The screen as the server's copy has it, with its scrollback: what a viewer starts from (attach, redraw). */
export function snapshotOf(live: LiveSession): Extract<ServerMessage, { t: 'snapshot' }> {
  return {
    t: 'snapshot',
    data: live.serializer.serialize({ scrollback: SNAPSHOT_SCROLLBACK }) + screenModes(live.term) + mouseEncoding(live.term),
    cols: live.cols,
    rows: live.rows,
    mode: live.row.mode,
    shell: live.shell,
    ...(live.alt?.on ? { alt: true } : {}),
  };
}

/**
 * Burrow's tmux draws the session's screen again whole (reports d1113b, 92eaa5). tmux sends only what
 * changed since what it last sent; a tab come back shows what was kept, replayed into a new
 * terminal, and where that differs from tmux's own picture the rest stayed: two frames of a program
 * through each other. A redraw of tmux's client only: the programs in it get no resize. Without
 * Burrow's tmux (a shell, a tmux of the person's own, an assistant run straight in it), this viewer
 * gets the screen again from the server's own copy, which is what those programs drew on.
 * `again`: asked for once more meanwhile, by then perhaps of the session attached anew.
 */
export function redrawScreen(live: LiveSession, viewerId: string, again: () => void): void {
  const name = live.row.tmuxName;
  if (!name) {
    const v = live.viewers.get(viewerId);
    if (!v || v.redrawing) return;
    v.redrawing = true;
    // After what the headless terminal still parses, as on attach: no output lost or sent twice.
    live.term.write('', () => {
      v.redrawing = false;
      if (live.viewers.get(viewerId) === v) live.send(v, { ...snapshotOf(live), redraw: true });
    });
    return;
  }
  if (!live.client) return;
  // One at a time; one asked for meanwhile (the terminal fitted after the first, a moment later) runs after it.
  if (live.redrawing) return void (live.redrawAgain = true);
  live.redrawing = true;
  const cmd = `${TMUX} list-clients -t ${name} -F '#{client_tty}' | while read -r c; do ${TMUX} refresh-client -t "$c"; done`;
  void exec(live.client, cmd, 5_000)
    .catch(() => {})
    .finally(() => {
      live.redrawing = false;
      if (!live.redrawAgain) return;
      live.redrawAgain = false;
      again();
    });
}

/**
 * A finger's scroll in Burrow's tmux: its copy mode, so the whole history
 * is there (tmux redraws fast output instead of scrolling it, and the
 * viewer's own scrollback stayed nearly empty). Scrolled back to the
 * bottom, copy mode ends by itself (-e).
 */
export function scrollHistory(live: LiveSession, viewerId: string, lines: number): void {
  // Someone watching scrolls their own view only; tmux's history is the session's.
  if (live.viewers.get(viewerId)?.watching) return;
  const name = live.row.tmuxName;
  // Typed meanwhile: the keys win, the rest of the swipe is dropped.
  if (!name || !live.client || !lines || live.held !== null) return;
  live.copyMode = true;
  // One tmux command at a time: each is a round trip and a process on the
  // host; what the finger adds meanwhile goes with the next one.
  live.scrollPending += lines;
  if (live.scrolling) return;
  live.scrolling = true;
  const step = async (): Promise<void> => {
    const n = live.scrollPending;
    live.scrollPending = 0;
    const dir = n > 0 ? 'scroll-up' : 'scroll-down';
    // A full-screen program on its alternate screen (less, man, vim without the mouse): arrow keys,
    // as xterm's alternate scroll does; tmux's history only had what came before it. Not a tmux of
    // the person's own: its shell would take them for its history.
    const keys = `send-keys -t ${name} -N ${Math.abs(n)} ${n > 0 ? 'Up' : 'Down'}`;
    const back = `copy-mode -e -t ${name} ; send-keys -t ${name} -X -N ${Math.abs(n)} ${dir}`;
    const cmd = `${TMUX} if-shell -F -t ${name} '#{&&:#{alternate_on},#{!=:#{pane_current_command},tmux}}' '${keys}' '${back}'`;
    if (n && live.client) await exec(live.client, cmd, 5_000).catch(() => {});
    if (live.scrollPending) return step();
    live.scrolling = false;
  };
  live.tmuxQueue = live.tmuxQueue.then(step);
}

/**
 * The session's history at once, for the viewer's own history layer: a
 * finger then scrolls it on the phone at the screen's rate, not a tmux
 * command over SSH per step (report: scrolling felt like a slow screen).
 * Burrow's tmux: its history and screen (capture-pane, colours, wrapped
 * lines joined); without tmux: the server's copy of the screen. A program
 * on tmux's alternate screen (less, man) has no history there: `alt`, and
 * the viewer scrolls it as before (arrow keys).
 */
export async function sendHistory(live: LiveSession, viewerId: string, mouse: boolean): Promise<void> {
  const v = live.viewers.get(viewerId);
  if (!v) return;
  const name = live.row.tmuxName;
  if (!name) {
    // A full screen (a tmux attach puts the terminal on one) or a program with the mouse: a tmux of the person's own?
    if ((mouse || live.alt?.on) && live.client) {
      const r = await exec(live.client, ownTmuxHistoryCommand(), 10_000, HISTORY_BYTES + 1024).catch(() => null);
      if (r?.code === 0) return live.send(v, { t: 'history', data: Buffer.byteLength(r.stdout) >= HISTORY_BYTES ? r.stdout.slice(r.stdout.indexOf('\n') + 1) : r.stdout });
      if (r?.code === HISTORY_ALT) return live.send(v, { t: 'history', data: '', alt: true });
      if (r && r.code !== OWN_NONE) return live.send(v, { t: 'history', data: '', failed: true });
      // None (or the host could not be asked): as before. A program that took the mouse or holds the screen keeps its wheel or keys.
      return live.send(v, { t: 'history', data: '', alt: true });
    }
    return live.send(v, { t: 'history', data: live.serializer.serialize({ scrollback: HISTORY_LINES, excludeModes: true, excludeAltBuffer: true }) });
  }
  if (!live.client) return live.send(v, { t: 'history', data: '', failed: true });
  const r = await exec(live.client, historyCommand(name, mouse), 10_000, HISTORY_BYTES + 1024).catch(() => null);
  if (r?.code === HISTORY_ALT) return live.send(v, { t: 'history', data: '', alt: true });
  // Failed is not empty: the viewer says so instead of showing no history.
  if (!r || r.code !== 0) return live.send(v, { t: 'history', data: '', failed: true });
  // Cut at the size limit on the host (tail): the oldest lines go, not the screen's, and the first one cut is dropped whole.
  const data = Buffer.byteLength(r.stdout) >= HISTORY_BYTES ? r.stdout.slice(r.stdout.indexOf('\n') + 1) : r.stdout;
  live.send(v, { t: 'history', data });
}

/**
 * To the shell, out of tmux's history first if a finger scrolled into it.
 * `typed`: what someone typed, for the history; tracked when it really
 * goes to the shell (held while tmux leaves its history, the line's echo
 * was looked for before it could be there).
 */
export function writeToShell(live: LiveSession, data: string, typed = false): void {
  if (!live.channel) return;
  // Leaving tmux's history: what is typed meanwhile waits, in order (a
  // keyboard sends a key at a time; the later keys overtook the first).
  if (live.held !== null) {
    live.held += data;
    if (typed) live.heldTyped += data;
    return;
  }
  // Scrolled back into tmux's history: out of it first, so what is typed
  // reaches the shell and not tmux's copy mode. After the scroll steps
  // still queued (the rest of the swipe is dropped), and only when the
  // pane is in a mode at all.
  const name = live.row.tmuxName;
  if ((live.copyMode || live.scrolling) && name && live.client) {
    const client = live.client;
    live.copyMode = false;
    live.scrollPending = 0;
    live.held = data;
    live.heldTyped = typed ? data : '';
    // Then its cursor row and screen: the server's copy still shows the history until tmux's redraw
    // comes, and what is on the screen before the held keys is not their echo (trackTyped).
    const leave = `${TMUX} if-shell -F -t ${name} '#{pane_in_mode}' 'send-keys -t ${name} -X cancel' 2>/dev/null; ${TMUX} display-message -p -t ${name} '#{cursor_y}' && ${TMUX} capture-pane -p -J -t ${name}`;
    live.tmuxQueue = live.tmuxQueue
      .then(() => exec(client, leave, 5_000))
      .then(
        (r) => {
          const [cursor, ...screen] = r.stdout.split('\n');
          return r.code === 0 && /^\d+$/.test(cursor ?? '') ? { cursorY: Number(cursor), screen } : null;
        },
        () => null,
      )
      .then((seen) => {
        const d = live.held ?? '';
        const t = live.heldTyped;
        live.held = null;
        live.heldTyped = '';
        if (t) live.trackTyped(t, seen);
        if (d) live.channel?.write(d);
      });
    return;
  }
  if (typed) live.trackTyped(data);
  live.startupNow?.();
  live.channel.write(data);
}
