-- The last package check that read the list, kept while a failed one is the stored one: in
-- memory only, a restart after a failed check told the same security updates again (audit 2026-11-23 F9).
ALTER TABLE host_packages ADD COLUMN last_ok TEXT;
