import type { Activity, ReportProgress } from '@burrow/shared';
import { get } from './api.js';
import { onAccountChange } from './session.svelte.js';

// What runs now on the server: stack operations (from here, another device,
// or the maintenance window) and an image update check with its progress.
// The "busy" pill shows it; asked every few seconds, every second while
// something runs, and not while the page is hidden.

export const activity = $state<Activity & { report: ReportProgress | null }>({ ops: [], check: null, report: null });
// Another account at this page: not the last one's activity (AUDIT2 WEB-01).
onAccountChange(() => (Object.assign(activity, { ops: [], check: null, report: null }), (looked = false), (before = null)));

// A report the server still keeps that had finished before this page first looked: not news here,
// left out of the pill (each load of a page brought it back over what was on it, the 3.0 gate).
let looked = false;
let before: string | null = null;

let timer: ReturnType<typeof setTimeout> | null = null;
const alongside = new Set<() => Promise<unknown>>();

/** Asked with each look (not while the page is hidden). */
export function askAlong(look: () => Promise<unknown>): void {
  alongside.add(look);
}
let fastUntil = 0;
let started = false;

// Each look numbered: after a stop (signed out) or a newer look, an answer still on its way is dropped (AUDIT2 WEB-11).
let looks = 0;

async function poll(): Promise<void> {
  const mine = ++looks;
  if (!document.hidden) {
    // Asked along (the sessions waiting for one, 3.0), whatever the rest says.
    for (const look of alongside) void look().catch(() => {});
    try {
      const [a, report] = await Promise.all([get<Activity>('/api/docker/activity'), get<ReportProgress | null>('/api/reports/progress').catch(() => null)]);
      if (mine !== looks || !started) return;
      activity.ops = a.ops;
      activity.check = a.check;
      if (!looked && report && (report.phase === 'done' || report.phase === 'failed')) before = report.startedAt;
      looked = true;
      activity.report = report && report.startedAt === before ? null : report;
    } catch {
      // Offline, or not an admin: nothing to show.
    }
  }
  schedule();
}

function schedule(): void {
  if (!started) return;
  if (timer) clearTimeout(timer);
  const busy = activity.ops.length > 0 || activity.check !== null || (activity.report !== null && activity.report.phase !== 'done' && activity.report.phase !== 'failed') || Date.now() < fastUntil;
  timer = setTimeout(() => void poll(), busy ? 1000 : 5000);
}

export function startActivity(): void {
  if (started) return;
  started = true;
  void poll();
}

export function stopActivity(): void {
  started = false;
  looks++;
  if (timer) clearTimeout(timer);
}

/** Something was just started here: look sooner, for a while. */
export function nudgeActivity(): void {
  fastUntil = Date.now() + 15_000;
  if (started) void poll();
}
