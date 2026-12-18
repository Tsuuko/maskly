-- idx_receive_logs_received_at is a left-prefix duplicate of idx_receive_logs_cursor (received_at DESC, id DESC).
-- idx_domains_domain duplicates the UNIQUE COLLATE NOCASE autoindex on domains.domain.
DROP INDEX IF EXISTS idx_receive_logs_received_at;
DROP INDEX IF EXISTS idx_domains_domain;
