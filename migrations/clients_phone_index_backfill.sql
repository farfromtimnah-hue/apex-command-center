-- One time backfill of client_phone_index for the businesses that already exist (2026-12-06). NOT run by any script: run once, by hand,
-- after migrations/clients_phone_index.sql, then check the two counts at the bottom, then set billing_settings.client_phone_index_ready = '1'.
-- It reads the clients table once and writes one row per business and stored number.
INSERT OR IGNORE INTO client_phone_index (tail, client_id)
  SELECT substr(replace(replace(replace(replace(replace(replace(replace(coalesce(phone,''),'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/',''), -10), id FROM clients WHERE length(replace(replace(replace(replace(replace(replace(replace(coalesce(phone,''),'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/','')) >= 7;
INSERT OR IGNORE INTO client_phone_index (tail, client_id)
  SELECT substr(replace(replace(replace(replace(replace(replace(replace(coalesce(whatsapp,''),'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/',''), -10), id FROM clients WHERE length(replace(replace(replace(replace(replace(replace(replace(coalesce(whatsapp,''),'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/','')) >= 7;
INSERT OR IGNORE INTO client_phone_index (tail, client_id)
  SELECT substr(replace(replace(replace(replace(replace(replace(replace(j.value,'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/',''), -10), c.id
  FROM clients c, json_tree(CASE WHEN json_valid(c.contacts) THEN c.contacts ELSE '[]' END) AS j
  WHERE j.key IN ('phone', 'whatsapp') AND j.type = 'text' AND length(replace(replace(replace(replace(replace(replace(replace(j.value,'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/','')) >= 7;
-- Check by hand: businesses with a stored number that produced no row (an odd spelling, or letters inside the number) need a look.
-- SELECT c.id, c.name, c.phone FROM clients c WHERE coalesce(c.phone, '') != '' AND c.id NOT IN (SELECT client_id FROM client_phone_index);
