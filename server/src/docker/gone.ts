import { CONTAINER_NAME, goneSource, type GoneContainer } from '@burrow/shared';
import { shellQuote } from '../ssh/quote.js';

// The logs of containers that are gone. Docker throws a container's log away
// with the container: `docker rm`, and compose making it anew for a deploy,
// an update or a rollback. Burrow's own steps that do that first copy each
// container's last lines into a folder on the host; after the step the
// copies of the containers still there are dropped, the others kept a week
// (like the steps' own logs, ops.ts). Nothing of it is kept in Burrow: the
// host has the lines, Burrow reads them as a log source ("gone:<id>:<name>",
// shared/src/logfiles.ts). A container removed outside Burrow keeps nothing:
// Burrow has no Docker socket to hear it go, and by then its log is gone.

/** The folder on the host. */
const DIR = '"${XDG_CACHE_HOME:-$HOME/.cache}/burrow/gone"';

/** How many lines of each container are copied, and the most bytes kept of them. */
export const GONE_LINES = 5000;
export const GONE_BYTES = 2_000_000;

/** What took a container away, as its kept log says. */
export type GoneHow = GoneContainer['how'];

/** Which containers a step may take away: a stack's (some of its services, or all), or one by name. */
export type GoneSelect = { project: string; services: string[] } | { container: string };

const q = (s: string) => (/^[\w.:/@+-]+$/.test(s) ? s : shellQuote(s));

/** The ids of the containers the step may take away, one per line. */
function listIds(sel: GoneSelect): string {
  if ('container' in sel) {
    if (!CONTAINER_NAME.test(sel.container)) throw new Error('invalid container name');
    return `docker inspect --format '{{.Id}}' -- ${q(sel.container)} 2>/dev/null`;
  }
  const all = `docker ps -a --no-trunc --filter ${q(`label=com.docker.compose.project=${sel.project}`)} --format '{{.ID}} {{.Label "com.docker.compose.service"}}' 2>/dev/null`;
  if (!sel.services.length) return `${all} | cut -d' ' -f1`;
  // docker ps takes several label filters as all of them, not any: the services are picked here.
  return `${all} | awk -v s=${shellQuote(` ${sel.services.join(' ')} `)} 'index(s, " " $2 " ") { print $1 }'`;
}

/**
 * Before the step: each container's last lines (stdout and stderr apart, each
 * line marked "o " or "e "), and what it was, into the folder. Old copies
 * (a week) go first. Never stops the step: a copy that fails is no copy.
 */
function keepBefore(sel: GoneSelect): string {
  const meta = `'{{.Name}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{.Config.Image}}|{{.State.StartedAt}}'`;
  return [
    `BG=${DIR}; BK=`,
    'if mkdir -p "$BG" 2>/dev/null; then',
    '  find "$BG" -type f -mtime +7 -exec rm -f {} + 2>/dev/null',
    `  for c in $(${listIds(sel)}); do`,
    `    { docker logs -t --tail ${GONE_LINES} "$c" 2>&1 1>&3 | sed 's/^/e /' > "$BG/$c.e"; } 3>&1 | sed 's/^/o /' > "$BG/$c.o"`,
    `    docker inspect --format ${meta} "$c" > "$BG/$c.m" 2>/dev/null && BK="$BK $c"`,
    '  done',
    'fi',
  ].join('\n');
}

/**
 * After the step: a container still there keeps nothing; one that is gone
 * keeps its lines merged by time (at most GONE_BYTES, the newest) and a line
 * of what it was, when and how it went.
 */
function keepAfter(how: GoneHow): string {
  return [
    'for c in $BK; do',
    '  if docker inspect --format x "$c" >/dev/null 2>&1; then rm -f "$BG/$c.o" "$BG/$c.e" "$BG/$c.m"; continue; fi',
    `  LC_ALL=C sort -s -m -k2,2 "$BG/$c.o" "$BG/$c.e" | tail -c ${GONE_BYTES} > "$BG/$c.log"`,
    `  printf '%s|%s|%s\\n' "$(sed 's#^/##' "$BG/$c.m")" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" ${how} > "$BG/$c.meta"`,
    '  rm -f "$BG/$c.o" "$BG/$c.e" "$BG/$c.m"',
    'done',
  ].join('\n');
}

/** `command` with the logs of the containers it takes away kept; its own exit status stays the step's. */
export function keeping(sel: GoneSelect, how: GoneHow, command: string): string {
  // The step in a subshell: one that exits (a check that fails) still has its copies sorted afterwards.
  return `{ ${keepBefore(sel)}\n(\n${command}\n)\nBR=$?\n${keepAfter(how)}\n(exit $BR); }`;
}

/** The kept logs on a host: "<id>|<bytes>|<name>|<project>|<service>|<image>|<started>|<removed>|<how>" per line. */
export const GONE_LIST = [
  `BG=${DIR}`,
  'for m in "$BG"/*.meta; do',
  '  [ -f "$m" ] || continue',
  '  c=${m##*/}; c=${c%.meta}',
  '  [ -f "$BG/$c.log" ] || continue',
  `  printf '%s|%s|%s\\n' "$c" "$(wc -c < "$BG/$c.log" | tr -d ' ')" "$(head -n 1 "$m")"`,
  'done',
].join('\n');

const HOWS: GoneHow[] = ['deploy', 'update', 'rollback', 'down', 'remove'];

/** The list as the host said it, newest first; lines that do not read as one are left out. */
export function parseGoneList(hostId: number, text: string): GoneContainer[] {
  const out: GoneContainer[] = [];
  for (const line of text.split('\n')) {
    const f = line.trim().split('|');
    if (f.length !== 9) continue;
    const [id, bytes, name, project, service, image, started, removed, how] = f as [string, string, string, string, string, string, string, string, string];
    if (!/^[0-9a-f]{12,64}$/.test(id) || !CONTAINER_NAME.test(name) || !HOWS.includes(how as GoneHow) || Number.isNaN(Date.parse(removed))) continue;
    out.push({
      hostId,
      id,
      name,
      project: project || null,
      service: service || null,
      image,
      startedAt: started.startsWith('0001-') || Number.isNaN(Date.parse(started)) ? null : started,
      removedAt: removed,
      how: how as GoneHow,
      bytes: Number(bytes) || 0,
      source: goneSource(id, name),
    });
  }
  return out.sort((a, b) => b.removedAt.localeCompare(a.removedAt));
}

/** Said as the read's first line "since start": when the container last started, from its kept line. */
export const GONE_SINCE_MARK = '@@burrow-since';

/**
 * The command that reads a kept log: its last `tail` lines, stdout to stdout
 * and stderr to stderr, each "<time> <text>" as docker wrote it. "Since
 * start": first when the container last started.
 */
export function goneCommand(id: string, o: { tail: number; sinceStart: boolean }): string {
  if (!/^[0-9a-f]{12,64}$/.test(id)) throw new Error('invalid container id');
  const since = o.sinceStart ? `echo "${GONE_SINCE_MARK} $(cut -d'|' -f5 "$BG/${id}.meta" 2>/dev/null)"; ` : '';
  return (
    `( BG=${DIR}; [ -r "$BG/${id}.log" ] || { echo 'burrow-gone: this kept log is no longer on the host (kept for a week)' >&2; exit 1; }; ` +
    `${since}tail -n ${o.tail} "$BG/${id}.log" | awk '{ s = substr($0, 1, 2); t = substr($0, 3); if (s == "e ") print t > "/dev/stderr"; else print t }' )`
  );
}
