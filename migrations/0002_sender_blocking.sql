ALTER TABLE settings ADD COLUMN blocked_sender_addresses TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(blocked_sender_addresses));

ALTER TABLE settings ADD COLUMN blocked_sender_domains TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(blocked_sender_domains));
