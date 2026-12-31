-- Files shared by a link (3.4): whoever has the link downloads that one file without signing in, until
-- it expires or is stopped. The link's token is kept as a hash only, a password as argon2id. `path` is
-- the file's real path (links resolved): another file put behind a link there is never sent.
CREATE TABLE share_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL,
  host_id INTEGER NOT NULL,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  password_hash TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  downloads INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER
);
