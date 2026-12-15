// The history layer's lines on the host: Burrow's tmux, or a tmux of the person's own attached in a
// session (TerminalManager.history). Out of manager.ts (audit 2026-12-15 A10).
import { TMUX } from './tmux.js';

// The history layer (history()): tmux's history-limit, at most this much of it, and the exit code for "a program on the alternate screen".
export const HISTORY_LINES = 10_000;
export const HISTORY_BYTES = 3 << 20;
export const HISTORY_ALT = 47;
// No tmux of the person's own attached in a session without Burrow's tmux (ownTmuxHistoryCommand).
export const OWN_NONE = 48;

/**
 * The history layer's lines on the host. Burrow's tmux: its pane's history. A tmux of the person's own
 * attached in it (Claude Code in it, the person's own setup): that tmux's pane on the screen, found by
 * its client's terminal, which is Burrow's pane's; Burrow's pane holds only its screen then. A program
 * on the alternate screen (less, vim; in either tmux) has no history: HISTORY_ALT, scrolled as before.
 * So does one that took the mouse (`mouse`) in Burrow's own pane: its wheel is its own.
 */
export function historyCommand(name: string, mouse: boolean): string {
  const capture = (target: string, tmux: string) => `H=$(${tmux} capture-pane -p -e -J -S -${HISTORY_LINES} -t ${target}) || exit 1; printf '%s\\n' "$H" | tail -c ${HISTORY_BYTES}`;
  return [
    `I=$(${TMUX} display-message -p -t ${name} '#{alternate_on}:#{pane_current_command}:#{pane_tty}') || exit 1`,
    'case "$I" in',
    // Its own tmux: the person's default server (no TMUX here: an SSH command's own environment).
    `  1:tmux:*) T=\${I#1:tmux:}; P=$(tmux list-clients -F '#{client_tty} #{pane_id} #{alternate_on}' 2>/dev/null | awk -v t="$T" '$1 == t { print $2, $3; exit }')`,
    `    [ -n "$P" ] || exit ${HISTORY_ALT}; set -- $P; [ "$2" = 1 ] && exit ${HISTORY_ALT}; ${capture('"$1"', 'tmux')} ;;`,
    `  1:*) exit ${HISTORY_ALT} ;;`,
    `  *) ${mouse ? `exit ${HISTORY_ALT}` : capture(name, TMUX)} ;;`,
    'esac',
  ].join('\n');
}

/**
 * The history layer's lines in a session without Burrow's tmux: a tmux of the person's own attached
 * in it (`tmux attach`, the person's own setup; 2.20.0 found one only inside Burrow's tmux). Its client
 * is on the session's terminal, which is the one of the shell beside this command: Burrow opens an SSH
 * connection per session, so the shell and this command are both children of its sshd ($PPID). Read
 * from /proc (no ps on a slim host). No such tmux: OWN_NONE, and the session's own copy is used.
 */
export function ownTmuxHistoryCommand(): string {
  const capture = `H=$(tmux capture-pane -p -e -J -S -${HISTORY_LINES} -t "$1") || exit 1; printf '%s\\n' "$H" | tail -c ${HISTORY_BYTES}`;
  return [
    'T=',
    // Its parent's id: the fields after the name, which can hold spaces and ends at the last ")".
    'for d in /proc/[0-9]*; do { read -r s < "$d/stat"; } 2>/dev/null || continue; s=${s##*) }; set -- $s; [ "$2" = "$PPID" ] || continue',
    '  t=$(readlink "$d/fd/0" 2>/dev/null); case "$t" in /dev/pts/*|/dev/tty*) T=$t; break ;; esac; done',
    `[ -n "$T" ] || exit ${OWN_NONE}`,
    `P=$(tmux list-clients -F '#{client_tty} #{pane_id} #{alternate_on}' 2>/dev/null | awk -v t="$T" '$1 == t { print $2, $3; exit }')`,
    `[ -n "$P" ] || exit ${OWN_NONE}; set -- $P; [ "$2" = 1 ] && exit ${HISTORY_ALT}`,
    capture,
  ].join('\n');
}
