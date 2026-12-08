-- Extra material on estimates and the Brazil estimate (decided 2026-12-05).
-- Additive only. Apply BEFORE deploying the Worker that uses it (the Worker
-- behaves as before while any of these columns is missing).
-- An item stays off (NULL) until the owner opens it and saves it.
ALTER TABLE gm_pricing ADD COLUMN extra_priced INTEGER;
-- 1 = created under the extra material rule. Estimates that exist today stay NULL.
ALTER TABLE gm_estimates ADD COLUMN extra_rule INTEGER;
ALTER TABLE gm_estimates ADD COLUMN start_date TEXT;
ALTER TABLE gm_estimates ADD COLUMN end_date TEXT;
ALTER TABLE gm_estimate_items ADD COLUMN extra_percent REAL;
ALTER TABLE gm_estimate_items ADD COLUMN extra_amount_cents INTEGER;
ALTER TABLE gm_estimate_items ADD COLUMN extra_cost_cents INTEGER;
ALTER TABLE gm_estimate_items ADD COLUMN material_cost_known INTEGER;
ALTER TABLE gm_estimate_items ADD COLUMN labor_cost_known INTEGER;
-- Set only when the owner edits "estimate valid days".
ALTER TABLE gm_doc_settings ADD COLUMN valid_days_owner_set INTEGER;
