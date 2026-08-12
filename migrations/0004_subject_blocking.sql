ALTER TABLE settings ADD COLUMN blocked_subject_patterns TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(blocked_subject_patterns));
