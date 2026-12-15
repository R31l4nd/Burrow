-- A terminal session calling its owner (3.0): told on the owner's devices unless turned off per session.
ALTER TABLE terminal_sessions ADD COLUMN notify INTEGER NOT NULL DEFAULT 1;
