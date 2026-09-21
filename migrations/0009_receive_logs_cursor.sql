CREATE INDEX IF NOT EXISTS idx_receive_logs_cursor
ON receive_logs (received_at DESC, id DESC);
