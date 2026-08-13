-- Tracks whether each domain's Cloudflare Email Routing catch-all currently
-- points at this worker. Refreshed by POST /domains/sync; defaults to 1
-- (verified) so manually added and seeded domains are not flagged before the
-- first sync.
ALTER TABLE domains ADD COLUMN verified INTEGER NOT NULL DEFAULT 1 CHECK (verified IN (0, 1));
