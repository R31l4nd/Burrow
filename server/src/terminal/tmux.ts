import { shellQuote } from '../ssh/quote.js';

// Burrow's own tmux on a host (terminal/manager.ts): a server of its own
// (`tmux -L burrow`) and no config file, so it never touches the person's
// own tmux sessions or ~/.tmux.conf.

export const TMUX = 'tmux -L burrow -f /dev/null';
// Exit code of the attach script when the tmux session no longer exists.
export const GONE = 44;
// Exit code when the attach ended but the session lives on (detached on the host): kept, not ended.
export const DETACHED = 46;

/**
 * Attach; its end is the session's only when the session is gone too (its
 * shell exited). Detached on the host (`tmux -L burrow detach`), it lives on:
 * kept for the next viewer, never left running unknown to Burrow.
 */
const attached = (name: string, command: string, after = '') => `${command}; R=$?; ${after}[ $R -ne 0 ] && exit $R; ${TMUX} has-session -t ${name} 2>/dev/null && exit ${DETACHED}; exit 0`;
const attach = (name: string) => attached(name, `${TMUX} attach-session -t ${name}`);

/** The throwaway session a create starts with (below): there until the real one is. */
const initOf = (name: string) => name.replace(/^burrow-/, 'burrow-init-');

/**
 * Script that ends the session and says `@@alive` when it is still there. One
 * still being created is waited for first (3 s at most): ended before it was
 * there, it came after all, and ran on in the host unknown to Burrow or was
 * said not to have ended (gate 2026-12-23).
 */
export const tmuxEndScript = (name: string) =>
  `N=0; while [ $N -lt 30 ] && ${TMUX} has-session -t ${initOf(name)} 2>/dev/null; do sleep 0.1; N=$((N+1)); done; ${TMUX} kill-session -t ${name} 2>/dev/null; ${TMUX} has-session -t ${name} 2>/dev/null && echo @@alive; true`;

/** Script that creates the tmux session, configures it and attaches. */
export function tmuxCreateScript(name: string, startup: string | null, command?: string, cwd?: string): string {
  // A throwaway session of its own starts the server so options can be set,
  // ended once the real one exists (the server ends with its last session).
  // One per create: a shared one, ended by a create beside this one, would
  // make this create's `kill-session` fail, and with it what comes after it.
  // Its name holds not the session's: tmux takes a name that starts a
  // session's name for that session, so closing the session
  // (`kill-session -t name`, then `has-session`) found this one, and a
  // look for the session in `tmux ls` found it before the session was there.
  // It ends by itself (a `sleep`, no shell), also when this script is cut
  // off before it ends it.
  const init = initOf(name);
  const lines = [
    // Server options first, before the real session exists: its shell prints
    // the first prompt (with the integration's escape sequences) straight
    // away.
    `${TMUX} new-session -d -s ${init} 'sleep 60' || exit 45`,
    // No status bar (Burrow has its own tabs), a short escape delay for vim,
    // and no alternate screen so output scrolls into the viewer's
    // scrollback, which is how scrolling on a phone works.
    `${TMUX} set-option -s escape-time 10 \\; set-option -g status off \\; set-option -g history-limit 10000 \\; set-option -sa terminal-overrides ',*:smcup@:rmcup@' >/dev/null`,
    // Lets the shell integration's escape sequences through (tmux 3.3+;
    // older versions pass them anyway and reject the option, hence apart).
    `${TMUX} set-option -g allow-passthrough on >/dev/null 2>&1`,
    // No prefix key: Burrow's tmux is invisible, so Ctrl+B belongs to the
    // shell and to a tmux of the person's own inside it (it went to this one:
    // Ctrl+B d detached the whole session). $TMUX stays: the integration
    // needs it, and so do .bashrc lines that start tmux when it is empty.
    `${TMUX} set-option -g prefix None \\; set-option -g prefix2 None >/dev/null`,
    // $TMUX names tmux's default server, the person's own, not Burrow's: a plain `tmux ls`,
    // `tmux attach -t main` (typed, or the host's start command) and `tmux kill-server` reach
    // their sessions, not Burrow's (kill-server ended every Burrow session). Still set, so a
    // .bashrc that starts tmux when it is empty starts none, and tmux sees no nesting: the
    // shell's terminal is a pane of Burrow's server, not of the one $TMUX names.
    `D="\${TMUX_TMPDIR:-/tmp}/tmux-$(id -u)/default"; ${TMUX} set-option -g default-command "exec env TMUX='$D,0,0' '\${SHELL:-/bin/sh}' -l" >/dev/null`,
  ];
  // Created attached, not created and then attached: what the shell prints
  // before a client is attached is drawn once one is, but tmux passes the
  // integration's escape sequences on only to the clients attached then, so
  // the first prompt's were lost (no integration until the next prompt).
  // Its size is the attached client's, the size of the pty the host gave.
  // A command of its own (a container's shell) instead of the login shell.
  // In the folder asked for (a workspace's) from its start, not a `cd` typed: typed before the shell's prompt
  // it showed twice, echoed and then drawn again (report 597e6b).
  // The startup command typed, then the throwaway session ended: last, as
  // nothing after a command that fails runs (ended after it then).
  const create = [
    `${TMUX} new-session -s ${name}${cwd ? ` -c ${shellQuote(cwd)}` : ''}${command ? ` ${shellQuote(command)}` : ''}`,
    ...(startup ? [`send-keys -t ${name} -l -- ${shellQuote(startup)}`, `send-keys -t ${name} Enter`] : []),
    `kill-session -t ${init}`,
  ].join(' \\; ');
  lines.push(attached(name, create, `${TMUX} kill-session -t ${init} 2>/dev/null; `));
  return lines.join('\n');
}

export const tmuxAttachScript = (name: string) =>
  `${TMUX} has-session -t ${name} 2>/dev/null || exit ${GONE}\n${attach(name)}`;
