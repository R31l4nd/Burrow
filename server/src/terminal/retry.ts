const FIRST_MS = 5 * 60_000;
const MAX_MS = 6 * 60 * 60_000;

/**
 * Hosts a sweep could not reach, tried again later: after 5 minutes, then twice as long each time, up
 * to 6 hours. Not every minute: the host's fail2ban counted each attempt (audit 2026-11-09).
 */
export class HostRetry {
  readonly #held = new Map<number, { at: number; wait: number }>();

  /** Not yet to be tried again. */
  waits(hostId: number, now: number): boolean {
    const held = this.#held.get(hostId);
    return held !== undefined && now < held.at;
  }

  failed(hostId: number, now: number): void {
    const held = this.#held.get(hostId);
    const wait = held ? Math.min(held.wait * 2, MAX_MS) : FIRST_MS;
    this.#held.set(hostId, { at: now + wait, wait });
  }

  reached(hostId: number): void {
    this.#held.delete(hostId);
  }
}
