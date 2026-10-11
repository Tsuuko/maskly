-- Keep original subjects intact; only future mail gets normalized search text.
ALTER TABLE receive_logs ADD COLUMN subject_search TEXT;
ALTER TABLE failed_inbox_items ADD COLUMN subject_search TEXT;
