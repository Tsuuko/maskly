PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS destinations (
  id TEXT PRIMARY KEY,
  cloudflare_address_id TEXT UNIQUE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  status TEXT NOT NULL CHECK (status IN ('verified', 'pending', 'unavailable')),
  last_synced_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  default_destination_id TEXT,
  catch_all_destination_ids TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(catch_all_destination_ids)),
  default_generation_mode TEXT NOT NULL DEFAULT 'site_random'
    CHECK (default_generation_mode IN ('site_random', 'random', 'manual')),
  default_site_random_length INTEGER NOT NULL DEFAULT 6
    CHECK (default_site_random_length BETWEEN 4 AND 32),
  default_random_length INTEGER NOT NULL DEFAULT 12
    CHECK (default_random_length BETWEEN 4 AND 32),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  blocked_sender_addresses TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(blocked_sender_addresses)),
  blocked_sender_domains TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(blocked_sender_domains)),
  default_incremental_prefix INTEGER NOT NULL DEFAULT 0
    CHECK (default_incremental_prefix IN (0, 1)),
  blocked_subject_patterns TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(blocked_subject_patterns)),
  all_blocked_subject_patterns TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(all_blocked_subject_patterns)),
  FOREIGN KEY (default_destination_id) REFERENCES destinations(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS domains (
  id TEXT PRIMARY KEY,
  domain TEXT NOT NULL UNIQUE COLLATE NOCASE,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  verified INTEGER NOT NULL DEFAULT 1 CHECK (verified IN (0, 1))
);

CREATE TABLE IF NOT EXISTS aliases (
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
  receive_count INTEGER NOT NULL DEFAULT 0,
  blocked_subject_patterns TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(blocked_subject_patterns))
);

CREATE TABLE IF NOT EXISTS alias_destinations (
  alias_id TEXT NOT NULL,
  destination_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (alias_id, destination_id),
  FOREIGN KEY (alias_id) REFERENCES aliases(id) ON DELETE CASCADE,
  FOREIGN KEY (destination_id) REFERENCES destinations(id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS alias_generation_counters (
  site_key TEXT PRIMARY KEY,
  next_number INTEGER NOT NULL DEFAULT 1 CHECK (next_number > 0),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS receive_logs (
  id TEXT PRIMARY KEY,
  received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  alias_id TEXT,
  rcpt_to TEXT NOT NULL,
  alias_status TEXT NOT NULL CHECK (alias_status IN ('registered', 'unregistered', 'disabled', 'deleted')),
  route_type TEXT NOT NULL CHECK (route_type IN ('alias', 'catch_all', 'reject')),
  result TEXT NOT NULL CHECK (result IN ('forwarded', 'catch_all_forwarded', 'partial_failed', 'failed', 'rejected')),
  mail_from TEXT,
  header_from TEXT,
  subject TEXT,
  message_id TEXT,
  raw_size INTEGER,
  delivery_results TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(delivery_results)),
  error_reason TEXT,
  FOREIGN KEY (alias_id) REFERENCES aliases(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS failed_inbox_items (
  id TEXT PRIMARY KEY,
  receive_log_id TEXT,
  alias_id TEXT,
  received_at TEXT NOT NULL,
  rcpt_to TEXT NOT NULL,
  alias_status TEXT NOT NULL CHECK (alias_status IN ('registered', 'unregistered', 'disabled', 'deleted')),
  route_type TEXT NOT NULL CHECK (route_type IN ('alias', 'catch_all')),
  mail_from TEXT,
  header_from TEXT,
  subject TEXT,
  message_id TEXT,
  raw_size INTEGER,
  failed_destinations TEXT NOT NULL CHECK (json_valid(failed_destinations)),
  error_summary TEXT,
  r2_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'read', 'archived')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (receive_log_id) REFERENCES receive_logs(id) ON DELETE SET NULL,
  FOREIGN KEY (alias_id) REFERENCES aliases(id) ON DELETE SET NULL
);

INSERT OR IGNORE INTO settings (id) VALUES (1);

CREATE INDEX IF NOT EXISTS idx_destinations_status ON destinations(status);
CREATE INDEX IF NOT EXISTS idx_domains_domain ON domains(domain);
CREATE INDEX IF NOT EXISTS idx_domains_is_default ON domains(is_default);
CREATE UNIQUE INDEX IF NOT EXISTS idx_aliases_local_part_domain ON aliases(local_part, domain);
CREATE INDEX IF NOT EXISTS idx_aliases_status_created_at ON aliases(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_aliases_site_key ON aliases(site_key);
CREATE INDEX IF NOT EXISTS idx_receive_logs_received_at ON receive_logs(received_at DESC);
CREATE INDEX IF NOT EXISTS idx_receive_logs_result_received_at ON receive_logs(result, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_receive_logs_cursor ON receive_logs(received_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_failed_inbox_status_received_at ON failed_inbox_items(status, received_at DESC);
