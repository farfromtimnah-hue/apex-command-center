-- Customer card ad fields: where a Facebook or Instagram lead came from.
--
-- After a NEW lead from a lead ad is created, the Worker reads the ad's own
-- names (ad, ad set, campaign, campaign objective) and the lead form's name
-- from Meta, read only, and saves them on that gm_leads row together with the
-- instant Meta created the lead. The customer card shows them in the section
-- "Where this customer came from".
--
-- ADD ONLY. Five new nullable columns on gm_leads. No index, no default, no
-- other table. Nothing existing is changed or deleted. All five stay NULL on
-- every lead that did not come from a lead ad, and on old leads.
--
-- ORDER: deploy the Worker BEFORE or AFTER this file, either is safe. Before
-- it, leads arrive exactly as they do today and the Worker log shows
-- "meta_ad_save_failed" for each new lead. After it, new leads get the fields.
--
-- Run each statement once. An ALTER fails with "duplicate column name" if it
-- is run a second time; that error is harmless.
--
-- Apply (coordinator only, after review):
--   npx wrangler d1 execute apex-command-center --remote --file=migrations/meta_lead_ad_fields.sql

ALTER TABLE gm_leads ADD COLUMN meta_ad_id TEXT;
ALTER TABLE gm_leads ADD COLUMN meta_adset_name TEXT;
ALTER TABLE gm_leads ADD COLUMN meta_campaign_objective TEXT;
ALTER TABLE gm_leads ADD COLUMN meta_form_name TEXT;
ALTER TABLE gm_leads ADD COLUMN meta_lead_created_at TEXT;
