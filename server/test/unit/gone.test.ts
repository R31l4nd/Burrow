import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { goneLog, parseTarget, targetLabel, validLogSource } from '@burrow/shared';
import { GONE_LIST, GONE_SINCE_MARK, goneCommand, keeping, parseGoneList } from '../../src/docker/gone.js';
import { opScript, rollbackScript } from '../../src/docker/ops.js';

const ID_WEB = 'a'.repeat(64);
const ID_DB = 'b'.repeat(64);

// A stand-in for docker on the PATH: two containers of stack "shop" (web and
// db), each with lines on stdout and stderr; one the step removes (its id in
// $GONE_STATE) is no longer there afterwards.
const FAKE_DOCKER = `#!/bin/sh
case "$1" in
  ps) printf '%s web\\n%s db\\n' ${ID_WEB} ${ID_DB} ;;
  logs)
    for c; do id=$c; done
    if [ "$id" = ${ID_WEB} ]; then
      echo '2026-12-20T10:00:01.000000001Z web started'; echo '2026-12-20T10:00:02.5Z web: database not ready' >&2; echo '2026-12-20T10:00:03Z web serving'
    else echo '2026-12-20T09:00:00Z db up'; fi ;;
  inspect)
    for c; do id=$c; done
    case "$3" in
      x) grep -qx "$id" "$GONE_STATE" 2>/dev/null && exit 1; exit 0 ;;
      '{{.Id}}') [ "$id" = web-1 ] && echo ${ID_WEB} ;;
      *) if [ "$id" = ${ID_WEB} ]; then echo '/shop-web-1|shop|web|registry.local/web:2|2026-12-20T10:00:00.123Z'; else echo '/shop-db-1|shop|db|postgres:17|2026-12-20T08:00:00Z'; fi ;;
    esac ;;
esac
`;

let dir = '';
let env: NodeJS.ProcessEnv = {};

const sh = (script: string) => spawnSync('sh', ['-c', script], { env, encoding: 'utf8' });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'burrow-gone-'));
  writeFileSync(join(dir, 'docker'), FAKE_DOCKER);
  chmodSync(join(dir, 'docker'), 0o755);
  env = { PATH: `${dir}:${process.env.PATH}`, HOME: dir, XDG_CACHE_HOME: join(dir, 'cache'), GONE_STATE: join(dir, 'removed') };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('logs of containers that are gone (3.2)', () => {
  it('a step that takes a container away keeps its last lines on the host; one still there keeps nothing; the step\'s own exit status stays', () => {
    const r = sh(keeping({ project: 'shop', services: [] }, 'update', `echo ${ID_WEB} > "$GONE_STATE"; echo replaced; exit 3`));
    expect(r.status).toBe(3);
    expect(r.stdout).toBe('replaced\n');
    const kept = join(dir, 'cache/burrow/gone');
    expect(readdirSync(kept).sort()).toEqual([`${ID_WEB}.log`, `${ID_WEB}.meta`]);
    // stdout and stderr apart, merged by time.
    expect(readFileSync(join(kept, `${ID_WEB}.log`), 'utf8')).toBe('o 2026-12-20T10:00:01.000000001Z web started\ne 2026-12-20T10:00:02.5Z web: database not ready\no 2026-12-20T10:00:03Z web serving\n');
    expect(readFileSync(join(kept, `${ID_WEB}.meta`), 'utf8')).toMatch(/^shop-web-1\|shop\|web\|registry\.local\/web:2\|2026-12-20T10:00:00\.123Z\|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\|update\n$/);

    // Listed as the host says it, and read back as a log source.
    const list = parseGoneList(4, sh(GONE_LIST).stdout);
    expect(list).toEqual([expect.objectContaining({ hostId: 4, id: ID_WEB, name: 'shop-web-1', project: 'shop', service: 'web', image: 'registry.local/web:2', startedAt: '2026-12-20T10:00:00.123Z', how: 'update', source: `gone:${ID_WEB}:shop-web-1` })]);
    expect(list[0]!.bytes).toBeGreaterThan(100);
    const read = sh(goneCommand(ID_WEB, { tail: 500, sinceStart: true }));
    expect(read.stdout).toBe(`${GONE_SINCE_MARK} 2026-12-20T10:00:00.123Z\n2026-12-20T10:00:01.000000001Z web started\n2026-12-20T10:00:03Z web serving\n`);
    expect(read.stderr).toBe('2026-12-20T10:00:02.5Z web: database not ready\n');
    expect(sh(goneCommand(ID_WEB, { tail: 1, sinceStart: false })).stdout).toBe('2026-12-20T10:00:03Z web serving\n');
  });

  it('only the services the step names are copied; a removed container by its name', () => {
    sh(keeping({ project: 'shop', services: ['db'] }, 'deploy', `printf '%s\\n%s\\n' ${ID_WEB} ${ID_DB} > "$GONE_STATE"`));
    expect(readdirSync(join(dir, 'cache/burrow/gone')).sort()).toEqual([`${ID_DB}.log`, `${ID_DB}.meta`]);
    rmSync(join(dir, 'cache'), { recursive: true });
    sh(keeping({ container: 'web-1' }, 'remove', `echo ${ID_WEB} > "$GONE_STATE"`));
    expect(parseGoneList(1, sh(GONE_LIST).stdout).map((g) => [g.name, g.how])).toEqual([['shop-web-1', 'remove']]);
  });

  it('a kept log no longer there is said, not read as empty', () => {
    const r = sh(goneCommand(ID_WEB, { tail: 10, sinceStart: false }));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^burrow-gone: this kept log is no longer on the host/);
  });

  it('a deploy, an update, a stack brought down and a rollback keep what they take away; a pull or a restart takes nothing', () => {
    const t = { hostId: 1, project: 'shop', workingDir: '/srv/shop', configFiles: [] };
    for (const op of ['up', 'update', 'down'] as const) expect(opScript(t, op, ['web'])).toContain('burrow/gone');
    for (const op of ['pull', 'restart'] as const) expect(opScript(t, op, ['web'])).not.toContain('burrow/gone');
    // The copy is made after the pull, right before the containers are made anew: none of their lines lost while it pulled.
    const update = opScript(t, 'update', ['web']);
    expect(update.indexOf('pull web')).toBeLessThan(update.indexOf('burrow/gone'));
    expect(rollbackScript(t, [{ ref: 'web:2', imageId: 'sha256:1', service: 'web' }])).toContain('burrow/gone');
    // The script still parses as shell.
    for (const s of [update, opScript(t, 'up'), opScript(t, 'down'), opScript(t, 'up', [], { reviewed: 'abc' })]) expect(spawnSync('sh', ['-n', '-c', s]).status).toBe(0);
  });

  it('a kept log is a source to read and ask about, never one to keep, watch or alert on', () => {
    const source = `gone:${ID_WEB}:shop-web-1`;
    expect(goneLog(source)).toEqual({ id: ID_WEB, name: 'shop-web-1' });
    expect(parseTarget(`3::${encodeURIComponent(source)}`)).toBeNull();
    expect(parseTarget(`3::${encodeURIComponent(source)}`, { gone: true })).toEqual({ hostId: 3, container: '', file: source });
    expect(parseTarget(`3:web:${encodeURIComponent(source)}`, { gone: true })).toBeNull();
    expect(validLogSource('', source)).toBe(false);
    expect(validLogSource('', `gone:xyz:web`, { gone: true })).toBe(false);
    expect(targetLabel({ hostId: 3, container: '', file: source })).toBe('shop-web-1 (removed)');
  });

  it('lines of the list that do not read as one are left out', () => {
    expect(parseGoneList(1, `nonsense\n${ID_WEB}|10|bad name|p|s|i|x|2026-12-20T10:00:00Z|update\n${ID_WEB}|10|web|p|s|i|x|2026-12-20T10:00:00Z|exploded\n`)).toEqual([]);
    expect(execFileSync('sh', ['-n', '-c', GONE_LIST]).toString()).toBe('');
  });
});
