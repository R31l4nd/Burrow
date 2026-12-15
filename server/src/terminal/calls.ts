import type headlessPkg from '@xterm/headless';

// A program in a session calling for the person (3.0, "sessions that call you"): the bell (BEL),
// or a notification it sends the terminal: iTerm2's OSC 9, rxvt's OSC 777 notify (WezTerm,
// Ghostty), kitty's OSC 99. Claude Code sends one of them when it waits for an answer. Read by
// the server's own copy of the screen, so a sequence split over two reads is one, and a BEL that
// ends an escape sequence (a title, the shell integration's reports) is no bell.

type Term = InstanceType<typeof headlessPkg.Terminal>;

const MAX_TEXT = 200;

/** What a notification says, as plain text on one line: no control characters, not too long. */
export function plainCall(text: string): string | null {
  const clean = text
    // eslint-disable-next-line no-control-regex -- control characters are what it takes out
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean ? [...clean].slice(0, MAX_TEXT).join('') : null;
}

/** Calls the terminal `term` receives, as they come: the text a program sent, or null for its bell. */
export function watchCalls(term: Term, onCall: (text: string | null) => void): void {
  term.onBell(() => onCall(null));
  // OSC 9: the message. A number first is another meaning of OSC 9 (ConEmu's and Windows
  // Terminal's progress, sleep, folder: "9;4;1;50", "9;9;C:\..."), not a notification.
  term.parser.registerOscHandler(9, (data) => {
    if (!/^\d+(;|$)/.test(data)) {
      const text = plainCall(data);
      if (text) onCall(text);
    }
    return true;
  });
  // OSC 777: only its notify form ("notify;title;body"); shells use 777 for other things too.
  term.parser.registerOscHandler(777, (data) => {
    const m = /^notify;([^;]*);?(.*)$/s.exec(data);
    if (!m) return false;
    const text = plainCall([m[1], m[2]].filter((x) => x && x.trim()).join(': '));
    if (text) onCall(text);
    return true;
  });
  // OSC 99 (kitty): "metadata;payload", metadata as key=value pairs joined by ":". i: the
  // notification's id; d=0: more parts follow; p: what this part is (title, the default, or
  // body); e=1: the payload in base64. Shown once its last part came.
  const parts = new Map<string, { title: string; body: string }>();
  term.parser.registerOscHandler(99, (data) => {
    const at = data.indexOf(';');
    if (at < 0) return true;
    const meta = new Map(
      data
        .slice(0, at)
        .split(':')
        .filter(Boolean)
        .map((kv) => {
          const eq = kv.indexOf('=');
          return eq < 0 ? [kv, ''] : [kv.slice(0, eq), kv.slice(eq + 1)];
        }),
    );
    let payload = data.slice(at + 1);
    if (meta.get('e') === '1') {
      try {
        payload = Buffer.from(payload, 'base64').toString('utf8');
      } catch {
        return true;
      }
    }
    const id = meta.get('i') ?? '';
    const p = meta.get('p') ?? 'title';
    if (p !== 'title' && p !== 'body') return true;
    const n = parts.get(id) ?? { title: '', body: '' };
    n[p] += payload;
    if (meta.get('d') === '0') {
      // Kept for the parts to come, but not without end.
      if (parts.size >= 16 && !parts.has(id)) parts.delete(parts.keys().next().value!);
      parts.set(id, n);
      return true;
    }
    parts.delete(id);
    const text = plainCall([n.title, n.body].filter((x) => x.trim()).join(': '));
    if (text) onCall(text);
    return true;
  });
}

/** At most one push a minute per session (its other calls only wait for the person). */
export const CALL_TOLD_MS = 60_000;

/** A call as its owner's devices are told: the program's words in quotes, never as Burrow's own (A2). */
export function callNotice(name: string, sessionId: string, text: string | null) {
  return {
    topic: 'sessions' as const,
    title: `${name}: waiting for you`,
    // The words come from whatever ran on the host (a log being shown can hold them too).
    body: text !== null ? `The program says: "${text}"` : 'The terminal rang its bell.',
    page: `/term/${sessionId}`,
    priority: 4,
    nl: { title: `${name}: wacht op jou`, body: text !== null ? `Het programma zegt: "${text}"` : 'De terminal liet zijn bel gaan.' },
  };
}

export interface CallState {
  attention: { at: number; text: string | null } | null;
  toldAt: number;
}

/**
 * The calls of sessions whose connection was lost, until they are attached again or end (audit
 * 2026-12-15 A3): what waits for the person still waits, and the minute between pushes holds.
 */
export class KeptCalls {
  readonly #kept = new Map<string, CallState>();

  /** A session's connection lost: what it had, kept. */
  keep(id: string, s: CallState): void {
    if (s.attention || s.toldAt) this.#kept.set(id, { attention: s.attention, toldAt: s.toldAt });
  }

  /** Attached again: what was kept goes back into it (a newer call it already has stays). */
  carry(id: string, s: CallState): void {
    const k = this.#kept.get(id);
    if (!k) return;
    this.#kept.delete(id);
    s.attention ??= k.attention;
    s.toldAt = Math.max(s.toldAt, k.toldAt);
  }

  drop(id: string): void {
    this.#kept.delete(id);
  }

  attention(id: string): CallState['attention'] {
    return this.#kept.get(id)?.attention ?? null;
  }

  /** The sessions kept with something waiting. */
  *waiting(): Generator<[string, NonNullable<CallState['attention']>]> {
    for (const [id, k] of this.#kept) if (k.attention) yield [id, k.attention];
  }
}
