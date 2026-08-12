ALTER TABLE settings ADD COLUMN default_incremental_prefix INTEGER NOT NULL DEFAULT 0
  CHECK (default_incremental_prefix IN (0, 1));

CREATE TABLE IF NOT EXISTS alias_generation_counters (
  site_key TEXT PRIMARY KEY,
  next_number INTEGER NOT NULL DEFAULT 1 CHECK (next_number > 0),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
