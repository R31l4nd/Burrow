import xtermHeadless from '@xterm/headless';
import { describe, expect, it } from 'vitest';
import { callNotice, KeptCalls, watchCalls, type CallState } from '../../src/terminal/calls.js';

const { Terminal } = xtermHeadless;

// A program in a session calling for the person (3.0): the bell, or a notification it sends.
describe('calls from a session', () => {
  function setup() {
    const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
    const calls: (string | null)[] = [];
    watchCalls(term, (text) => calls.push(text));
    const write = (d: string) => new Promise<void>((r) => term.write(d, r));
    return { calls, write };
  }

  it('the bell is a call without words', async () => {
    const t = setup();
    await t.write('done\x07');
    expect(t.calls).toEqual([null]);
  });

  it("a bell that ends an escape sequence is not one (a title, the shell integration's reports)", async () => {
    const t = setup();
    await t.write('\x1b]0;my title\x07\x1b]633;P;Cwd=/tmp\x07');
    expect(t.calls).toEqual([]);
  });

  it("OSC 9 (iTerm2's notification): its words, also split over two reads", async () => {
    const t = setup();
    await t.write('\x1b]9;Claude needs ');
    await t.write('your permission\x1b\\');
    expect(t.calls).toEqual(['Claude needs your permission']);
  });

  it("OSC 9 with a number first is ConEmu's and Windows Terminal's (progress, a folder): no call", async () => {
    const t = setup();
    await t.write('\x1b]9;4;1;50\x07\x1b]9;9;C:\\Users\x07');
    expect(t.calls).toEqual([]);
  });

  it("OSC 777 notify (rxvt, WezTerm, Ghostty): title and body; its other uses are not calls", async () => {
    const t = setup();
    await t.write('\x1b]777;notify;Claude Code;Waiting for your input\x07');
    await t.write('\x1b]777;notify;Build done;\x07');
    await t.write('\x1b]777;precmd\x07');
    expect(t.calls).toEqual(['Claude Code: Waiting for your input', 'Build done']);
  });

  it("OSC 99 (kitty): title and body, also in parts that wait for the last; base64 when it says so", async () => {
    const t = setup();
    await t.write('\x1b]99;i=1:d=0;Hello\x1b\\');
    expect(t.calls).toEqual([]);
    await t.write('\x1b]99;i=1:p=body;Ready to go\x1b\\');
    await t.write(`\x1b]99;e=1;${Buffer.from('in base64').toString('base64')}\x1b\\`);
    expect(t.calls).toEqual(['Hello: Ready to go', 'in base64']);
  });

  it('what is shown is plain and short: control characters out, at most 200 characters', async () => {
    const t = setup();
    await t.write(`\x1b]9;a\x01b\tc ${'x'.repeat(300)}\x07`);
    // eslint-disable-next-line no-control-regex -- no control character may be left
    expect(t.calls[0]).not.toMatch(/[\x00-\x1f\x7f]/);
    expect([...t.calls[0]!].length).toBeLessThanOrEqual(200);
  });
});

describe('what a call tells and keeps (audit 2026-12-15 A2, A3)', () => {
  it("the program's words in quotes, as the program's; a bell as a bell", () => {
    expect(callNotice('nas', 'abc', 'Allow? [y/n]')).toMatchObject({ topic: 'sessions', title: 'nas: waiting for you', body: 'The program says: "Allow? [y/n]"', page: '/term/abc', nl: { body: 'Het programma zegt: "Allow? [y/n]"' } });
    expect(callNotice('nas', 'abc', null)).toMatchObject({ body: 'The terminal rang its bell.', nl: { title: 'nas: wacht op jou', body: 'De terminal liet zijn bel gaan.' } });
  });

  it('a lost connection keeps what waits and when it was told; attached again it carries over, a newer call kept', () => {
    const kept = new KeptCalls();
    const looked = { text: 'read', cols: 80, rows: 24 };
    kept.keep('a', { attention: { at: 5, text: 'x' }, toldAt: 5, told: true, looked });
    kept.keep('quiet', { attention: null, toldAt: 0, told: false, looked: null });
    expect([...kept.waiting()]).toEqual([['a', { at: 5, text: 'x' }]]);
    expect(kept.attention('quiet')).toBeNull();
    const fresh: CallState = { attention: null, toldAt: 0, told: false, looked: null };
    kept.carry('a', fresh);
    expect(fresh).toEqual({ attention: { at: 5, text: 'x' }, toldAt: 5, told: true, looked });
    expect(kept.attention('a')).toBeNull();
    kept.keep('b', { attention: { at: 1, text: null }, toldAt: 1, told: false, looked: null });
    const newer: CallState = { attention: { at: 9, text: 'y' }, toldAt: 0, told: false, looked: null };
    kept.carry('b', newer);
    expect(newer).toEqual({ attention: { at: 9, text: 'y' }, toldAt: 1, told: false, looked: null });
    kept.keep('c', { attention: { at: 2, text: null }, toldAt: 2, told: true, looked: null });
    // Ended with its notification still on the phone: said, so it is taken away.
    expect(kept.drop('c')).toBe(true);
    expect(kept.drop('c')).toBe(false);
    expect(kept.attention('c')).toBeNull();
  });
});
