import type { ClientChannel } from 'ssh2';
import { AltScreenFilter } from '@burrow/shared';
import type { Ctx } from '../context.js';
import { screenModes, type LiveSession } from './live.js';
import { Recorder } from './recorder.js';

// What the shell prints: to the server's copy of the screen, from there to the viewers and the
// recording, in that order (out of manager.ts, audit 2026-12-15 A10).

// Output not yet parsed by the server's copy of the screen at which the channel pauses, and resumes.
const PENDING_HIGH = 4 << 20;
const PENDING_LOW = 1 << 20;

/** Everything `channel` prints goes to the session, as long as the channel is there. */
export function pumpOutput(live: LiveSession, channel: ClientChannel): void {
  // Broadcast from the write callback: the headless terminal parses in
  // order, so a snapshot taken in a later callback plus every broadcast
  // after it is exactly the stream, with nothing lost or doubled.
  // Without tmux: no alternate screen, so what came before stays in the scrollback (altscreen.ts).
  const alt = live.row.mode === 'memory' ? new AltScreenFilter() : null;
  live.alt = alt;
  // Flow control, as xterm advises: the headless terminal parses at its own pace and throws once
  // 50 MB wait unparsed ("write data discarded"), out of the SSH event, which ended the process (a
  // shell printing faster than it parses: `yes`, a big cat). The channel pauses meanwhile, and
  // SSH's window holds the program on the host back.
  let pending = 0;
  let paused = false;
  const onData = (d: Buffer) => {
    const decoded = live.decoder.decode(d, { stream: true });
    const was = alt?.on;
    const text = alt ? alt.write(decoded) : decoded;
    const now = alt?.on;
    pending += text.length;
    if (pending > PENDING_HIGH && !paused) {
      paused = true;
      channel.pause();
      channel.stderr.pause();
    }
    if (text)
      live.term.write(text, () => {
        pending -= text.length;
        if (paused && pending < PENDING_LOW) {
          paused = false;
          channel.resume();
          channel.stderr.resume();
        }
        live.broadcast({ t: 'output', d: text });
        live.recorder?.output(text);
        if (now !== was) live.broadcast({ t: 'alt', on: !!now });
      });
    else if (now !== was) live.term.write('', () => live.broadcast({ t: 'alt', on: !!now }));
  };
  channel.on('data', onData);
  channel.stderr.on('data', onData);
}

/** Record the session's output from the screen it shows now; `ended`: the recorder stopped by itself. */
export function startRecording(ctx: Ctx, live: LiveSession, ended: (rec: Recorder) => void): void {
  const rec = new Recorder(ctx, { id: live.row.id, hostName: live.hostName, title: live.row.title, userId: live.row.userId }, live.cols, live.rows);
  // What is on the screen now first, so the recording does not start on a
  // blank one; taken in the write queue's order, and the recorder takes
  // output only after it (what was queued before is in that screen already).
  live.recorder = null;
  live.recorderStarting = rec;
  rec.onEnd = () => ended(rec);
  live.term.write('', () => {
    if (live.recorderStarting !== rec || !live.row.recording || live.closing) return rec.stop();
    live.recorderStarting = null;
    rec.output(live.serializer.serialize({ scrollback: 0 }) + screenModes(live.term));
    live.recorder = rec;
  });
}
