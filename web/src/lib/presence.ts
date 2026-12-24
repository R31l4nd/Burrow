// Whether someone looks at a session here (3.0, sessions that call you; audit 2026-12-15 A1). A
// computer's screen keeps showing a terminal while its person is away: there a key, the mouse or the
// wheel within the last minutes counts. A phone darkens its screen by itself, and the page is then
// hidden, so being on screen is enough there.

export const AWAY_MS = 3 * 60_000;

let lastInput = Date.now();
if (typeof window !== 'undefined') {
  const mark = () => (lastInput = Date.now());
  for (const e of ['pointerdown', 'pointermove', 'keydown', 'wheel']) window.addEventListener(e, mark, { capture: true, passive: true });
  // The page brought in front is someone's doing too.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && mark());
}

/** The app brought in front (Android): someone is here. */
export const hereNow = (): void => void (lastInput = Date.now());

/** Someone was here until now, not only a screen left on: what it showed has been read. */
export const hereLately = (now = Date.now(), last = lastInput): boolean => now - last < AWAY_MS;

export function seenHere(o: { visible: boolean; paused: boolean; touch: boolean; lastInput: number; now: number }): boolean {
  if (!o.visible || o.paused) return false;
  return o.touch || o.now - o.lastInput < AWAY_MS;
}

/** As things are now in this page. */
export const seenNow = (paused: boolean): boolean =>
  seenHere({ visible: document.visibilityState === 'visible', paused, touch: navigator.maxTouchPoints > 0, lastInput, now: Date.now() });
