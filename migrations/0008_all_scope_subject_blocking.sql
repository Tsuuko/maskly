ALTER TABLE settings ADD COLUMN all_blocked_subject_patterns TEXT NOT NULL DEFAULT '[]'
CHECK (json_valid(all_blocked_subject_patterns));
