-- Child-side indexes for the ON DELETE SET NULL foreign keys, so deleting
-- aliases or pruning old receive_logs does not scan the child tables.
CREATE INDEX IF NOT EXISTS idx_receive_logs_alias_id ON receive_logs(alias_id);
CREATE INDEX IF NOT EXISTS idx_failed_inbox_receive_log_id ON failed_inbox_items(receive_log_id);
CREATE INDEX IF NOT EXISTS idx_failed_inbox_alias_id ON failed_inbox_items(alias_id);
