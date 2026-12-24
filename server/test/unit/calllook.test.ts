import headlessPkg from '@xterm/headless';
import { describe, expect, it } from 'vitest';
import { lookOf, sameLook, type Look } from '../../src/terminal/calls.js';

// A bell about what someone read before they left is no call (2026-12-24): the screen compared.

const { Terminal } = headlessPkg;
const look = (text: string, cols = 60, rows = 10): Promise<Look> =>
  new Promise((done) => {
    const term = new Terminal({ cols, rows, allowProposedApi: true });
    term.write(text.replace(/\n/g, '\r\n'), () => done(lookOf(term)));
  });

const answer = 'I changed the two files and the tests pass.\n> \n';

describe('nothing new on the screen since it was read', () => {
  it('the same words; other words are new', async () => {
    expect(sameLook(await look(answer), await look(answer))).toBe(true);
    expect(sameLook(await look(answer), await look(answer + 'Do you want to run npm test?\n1. Yes  2. No'))).toBe(false);
  });

  it('a clock and a time taken move by themselves; any other number is news', async () => {
    expect(sameLook(await look('Cooked for 1m 3s | 09:41\n' + answer), await look('Cooked for 2m 10s | 09:42:07\n' + answer))).toBe(true);
    expect(sameLook(await look('50% done'), await look('100% done'))).toBe(false);
    expect(sameLook(await look('Continue with step 2?'), await look('Continue with step 3?'))).toBe(false);
  });

  it('drawn again for another size (the keyboard gone, another device), with a line above it more or less', async () => {
    const box = (n: number) => '\u2500'.repeat(n);
    const read = await look(`${box(60)}\n${answer}${box(60)}`, 60, 6);
    expect(sameLook(read, await look(`earlier output\n${box(40)}\n${answer}${box(40)}`, 40, 12))).toBe(true);
    // At the same size a line more is news, and a prompt alone at the end says too little.
    expect(sameLook(read, await look(`earlier output\n${answer}`, 60, 6))).toBe(false);
    expect(sameLook(await look('$ ', 60, 6), await look('build failed\n$ ', 60, 12))).toBe(false);
  });

  it('never read, or nothing on it: whatever rings now is new', async () => {
    expect(sameLook(null, await look(answer))).toBe(false);
    expect(sameLook(await look(''), await look(''))).toBe(false);
  });
});
