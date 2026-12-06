-- Run B phase 16: an old salesperson password login with no person row, turned
-- off in People and access. A row means off; turning on removes the row.
-- Add only. NOT applied to the live database by the build: apply by hand.
-- Until it is applied every such login stays on and the turn off button says
-- it failed.
--   npx wrangler d1 execute apex-command-center --remote --file migrations/2026-12-05_client_login_off.sql
CREATE TABLE IF NOT EXISTS client_login_off (
  username  TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  off_at    TEXT NOT NULL,
  off_by    TEXT NOT NULL
);
