-- D1 schema for the Packing List widget.
--
-- There is no migration framework: this file is the single source of truth for the schema and is
-- applied once, by hand, against the production D1 database (see README "One-time Cloudflare
-- setup"). It is also applied to the local D1 used by the offline Worker tests.
--
-- One row per list; the whole list (title, template flag, groups, items, states) is a single JSON
-- document validated and normalised by the Worker. Lists are small (capped at 64 KiB), so a single
-- column keeps every edit one bound parameter and one conditional UPDATE.

CREATE TABLE IF NOT EXISTS lists (
  id               TEXT PRIMARY KEY,            -- random 128-bit, base64url
  doc              TEXT NOT NULL,               -- normalised ListDoc JSON
  edit_secret_hash TEXT NOT NULL,               -- SHA-256 hex of the edit secret (never the secret)
  rev              INTEGER NOT NULL DEFAULT 1,  -- bumped on every successful edit (optimistic concurrency)
  created_at       TEXT NOT NULL,               -- ISO-8601 UTC
  updated_at       TEXT NOT NULL                -- ISO-8601 UTC
);
