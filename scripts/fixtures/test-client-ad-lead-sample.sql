-- TEST ONLY. NOT A MIGRATION. No script runs this file.
--
-- Made up data for Marlow Pool and Patio, the test client
-- (test-client-temp-001). It gives ONE lead that already exists on the test
-- client the ad fields, so the new section "Where this customer came from"
-- can be shown in a screen recording.
--
-- The coordinator runs statement 1 once, by hand, after review, against ONE
-- lead that already exists on the test client. Replace LEAD_ID_HERE with that
-- lead's id first. The WHERE clause is bound to the test client id, so a lead
-- of any other client changes zero rows.
--
-- Statement 2 is the UNDO. It is a comment so it cannot run by accident. Remove
-- the two leading dashes and run it when the recording is done.

-- Statement 1: SET
UPDATE gm_leads SET meta_leadgen_id = 'test-recording-0001', meta_platform = 'fb', meta_campaign_name = 'Marlow Spring Pool Openings', meta_adset_name = 'Homeowners near Tampa', meta_ad_name = 'Free patio design visit', meta_form_name = 'Pool and patio quote form', meta_campaign_objective = 'OUTCOME_LEADS', meta_ad_id = '120000000000000001', meta_lead_created_at = '2026-12-05T19:42:00.000Z' WHERE id = 'LEAD_ID_HERE' AND client_id = 'test-client-temp-001';

-- Statement 2: UNDO (comment)
-- UPDATE gm_leads SET meta_leadgen_id = NULL, meta_platform = NULL, meta_campaign_name = NULL, meta_adset_name = NULL, meta_ad_name = NULL, meta_form_name = NULL, meta_campaign_objective = NULL, meta_ad_id = NULL, meta_lead_created_at = NULL WHERE id = 'LEAD_ID_HERE' AND client_id = 'test-client-temp-001';
