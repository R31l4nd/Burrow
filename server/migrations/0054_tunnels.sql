-- Saved tunnels (3.2): a port of a host, or of a machine it reaches, on a phone's 127.0.0.1,
-- kept per person and run by the Android app over its own SSH key (the direct route's).
CREATE TABLE tunnels (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  host_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  target_host TEXT NOT NULL,
  target_port INTEGER NOT NULL,
  local_port INTEGER NOT NULL,
  https INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX tunnels_user_port ON tunnels (user_id, local_port);
