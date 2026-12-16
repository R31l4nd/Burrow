// What the phone's settings for keeping up with Burrow come to, in words (Settings -> Android,
// 3.1): at home, away from home, and for the notifications. The widget and the notifications
// without ntfy follow the same settings; push through ntfy comes on its own.
import type { MessageKey } from './i18n/en.js';
import type { WidgetState } from './android.js';

/** A line's text, and the interval it names (minutes) when it names one. */
export type KeepUpLine = [MessageKey, number?];

export function keepUp(w: WidgetState): KeepUpLine[] {
  // No widget, and the notifications come by ntfy or are off: the app asks nothing and holds nothing open.
  if (!w.placed && (w.push || !w.notify)) return [['android.sumNothing']];
  const every = w.every ?? 15;
  const lines: KeepUpLine[] = [];
  lines.push(w.home === 'live' ? ['android.sumHomeLive'] : ['android.sumHomeAsk', every]);
  if (w.away === 'tunnel') lines.push(w.tunnel === false ? ['android.sumAwayNoTunnel'] : ['android.sumAwayTunnel', every]);
  else if (w.away === 'push') lines.push(['android.sumAwayPush']);
  else lines.push(['android.sumAwayLast']);
  lines.push(w.push ? ['android.sumNotifyPush'] : w.notify ? ['android.sumNotifyChecks'] : ['android.sumNotifyOff']);
  return lines;
}
