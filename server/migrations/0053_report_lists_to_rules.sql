-- 3.0: an older report schedule's host and container lists become rules of
-- its log selection (shared/src/logselect.ts), as the Reports page made them
-- when such a schedule was saved: the first rule (or the default) skipped,
-- the hosts or names taken in with its window and levels. Names on the
-- lists' hosts; when that needs more rules than a selection may have (100),
-- the names on any host; more still, everything. Then the lists go.

CREATE TEMP TABLE lists AS
SELECT
  id,
  COALESCE(
    CASE WHEN json_valid(selection) THEN json_extract(selection, '$.rules[0]') END,
    '{"target":null,"window":{"kind":"since_last","n":500},"levels":["fatal","error","warn"],"skip":false}'
  ) AS base,
  CASE WHEN json_valid(host_ids) AND json_type(host_ids) = 'array' THEN host_ids ELSE '[]' END AS hosts,
  CASE WHEN json_valid(containers) AND json_type(containers) = 'array' THEN containers ELSE '[]' END AS names
FROM report_schedules;

DELETE FROM lists WHERE json_array_length(hosts) = 0 AND json_array_length(names) = 0;

ALTER TABLE lists ADD COLUMN mode TEXT;
UPDATE lists SET mode = CASE
  WHEN json_array_length(names) = 0 THEN CASE WHEN json_array_length(hosts) <= 99 THEN 'hosts' ELSE 'all' END
  WHEN json_array_length(hosts) > 0 AND json_array_length(hosts) * json_array_length(names) * 2 <= 99 THEN 'both'
  WHEN json_array_length(names) * 2 <= 99 THEN 'names'
  ELSE 'all'
END;

CREATE TEMP TABLE made (id INTEGER, h INTEGER, n INTEGER, k INTEGER, rule TEXT);

INSERT INTO made
SELECT l.id, h.key, 0, 0, json_set(l.base, '$.target', json_object('hostId', h.value, 'project', NULL, 'container', NULL), '$.skip', json('false'))
FROM lists l, json_each(l.hosts) h WHERE l.mode = 'hosts';

INSERT INTO made
SELECT l.id, h.key, n.key, k.k, json_set(l.base, '$.target',
  json_object('hostId', h.value, 'project', CASE k.k WHEN 0 THEN n.value END, 'container', CASE k.k WHEN 1 THEN n.value END), '$.skip', json('false'))
FROM lists l, json_each(l.hosts) h, json_each(l.names) n, (SELECT 0 AS k UNION ALL SELECT 1) k WHERE l.mode = 'both';

INSERT INTO made
SELECT l.id, 0, n.key, k.k, json_set(l.base, '$.target',
  json_object('hostId', NULL, 'project', CASE k.k WHEN 0 THEN n.value END, 'container', CASE k.k WHEN 1 THEN n.value END), '$.skip', json('false'))
FROM lists l, json_each(l.names) n, (SELECT 0 AS k UNION ALL SELECT 1) k WHERE l.mode = 'names';

UPDATE report_schedules SET selection = (
  SELECT CASE l.mode
    WHEN 'all' THEN json_object('rules', json_array(json_set(l.base, '$.target', json('null'), '$.skip', json('false'))))
    ELSE json_object('rules', json_array(json_set(l.base, '$.target', json('null'), '$.skip', json('true'))))
  END
  FROM lists l WHERE l.id = report_schedules.id
)
WHERE id IN (SELECT id FROM lists);

UPDATE report_schedules SET selection = json_set(selection, '$.rules', (
  SELECT json_group_array(json(rule)) FROM (
    SELECT rule FROM (SELECT json(json_extract(report_schedules.selection, '$.rules[0]')) AS rule, -1 AS h, -1 AS n, -1 AS k)
    UNION ALL
    SELECT rule FROM (SELECT rule, h, n, k FROM made WHERE made.id = report_schedules.id ORDER BY h, n, k)
  )
))
WHERE id IN (SELECT id FROM lists WHERE mode != 'all');

DROP TABLE made;
DROP TABLE lists;

ALTER TABLE report_schedules DROP COLUMN host_ids;
ALTER TABLE report_schedules DROP COLUMN containers;
