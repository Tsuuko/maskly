-- Multi-domain support.
--
-- Adds a `domains` table (the app's source of truth for accepted email domains,
-- read by the email worker at runtime) and a per-alias `domain` column so the
-- same local part can be a different alias on different domains.
--
-- `aliases` uniqueness changes from `local_part` alone to `(local_part, domain)`.
-- SQLite cannot alter a UNIQUE constraint in place, so the table is rebuilt
-- (create-copy-drop-rename). The rebuild is schema-only: existing rows are
-- copied with a placeholder domain (''). The placeholder backfill and initial
-- `domains` seeding were handled by a one-time bootstrap after this migration
-- first shipped (production cutover complete); fresh installs start with empty
-- aliases and add domains via the app.
--
-- DROP TABLE fires ON DELETE CASCADE / SET NULL even when the table is
-- recreated under the same name. Preserve and restore the referencing data
-- within the migration transaction; foreign key enforcement stays enabled.

CREATE TABLE IF NOT EXISTS domains (
  id TEXT PRIMARY KEY,
  domain TEXT NOT NULL UNIQUE COLLATE NOCASE,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE aliases_new (
  id TEXT PRIMARY KEY,
  local_part TEXT NOT NULL COLLATE NOCASE,
  domain TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
  label TEXT,
  site_url TEXT,
  site_key TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'deleted')),
  generation_mode TEXT NOT NULL CHECK (generation_mode IN ('site_random', 'random', 'manual')),
  random_length INTEGER CHECK (random_length IS NULL OR random_length BETWEEN 4 AND 32),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at TEXT,
  last_received_at TEXT,
  receive_count INTEGER NOT NULL DEFAULT 0
);

INSERT INTO aliases_new (
  id, local_part, domain, label, site_url, site_key, note,
  status, generation_mode, random_length, created_at, updated_at,
  deleted_at, last_received_at, receive_count
)
SELECT
  id, local_part, '', label, site_url, site_key, note,
  status, generation_mode, random_length, created_at, updated_at,
  deleted_at, last_received_at, receive_count
FROM aliases;

CREATE TABLE migration_0005_alias_destinations AS SELECT * FROM alias_destinations;
CREATE TABLE migration_0005_log_aliases AS
  SELECT id, alias_id FROM receive_logs WHERE alias_id IS NOT NULL;
CREATE TABLE migration_0005_failed_aliases AS
  SELECT id, alias_id FROM failed_inbox_items WHERE alias_id IS NOT NULL;

DROP TABLE aliases;

ALTER TABLE aliases_new RENAME TO aliases;

INSERT INTO alias_destinations SELECT * FROM migration_0005_alias_destinations;
UPDATE receive_logs SET alias_id = backup.alias_id
  FROM migration_0005_log_aliases AS backup WHERE receive_logs.id = backup.id;
UPDATE failed_inbox_items SET alias_id = backup.alias_id
  FROM migration_0005_failed_aliases AS backup WHERE failed_inbox_items.id = backup.id;

DROP TABLE migration_0005_alias_destinations;
DROP TABLE migration_0005_log_aliases;
DROP TABLE migration_0005_failed_aliases;

CREATE UNIQUE INDEX idx_aliases_local_part_domain ON aliases(local_part, domain);
CREATE INDEX IF NOT EXISTS idx_aliases_status_created_at ON aliases(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_aliases_site_key ON aliases(site_key);

CREATE INDEX IF NOT EXISTS idx_domains_domain ON domains(domain);
CREATE INDEX IF NOT EXISTS idx_domains_is_default ON domains(is_default);
