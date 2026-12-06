-- Run B phase 12: whether salespeople see costs and margins, per business.
-- NULL = not chosen (exactly the behaviour before this build), 'yes' or 'no'.
-- Add only. NOT applied to the live database by the build: apply by hand.
-- Until it is applied every business reads as not chosen.
--   npx wrangler d1 execute apex-command-center --remote --file migrations/2026-12-05_seller_costs_setting.sql
ALTER TABLE clients ADD COLUMN seller_sees_costs TEXT CHECK (seller_sees_costs IN ('yes', 'no'));
