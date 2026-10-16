-- Deploy the pre-subject-search Workers before removing their derived columns.
-- Keep the original subjects, receive logs, failed-inbox metadata and R2 bodies.
ALTER TABLE receive_logs DROP COLUMN subject_search;
ALTER TABLE failed_inbox_items DROP COLUMN subject_search;
