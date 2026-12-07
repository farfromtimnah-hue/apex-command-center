-- An exact, indexed phone lookup for the public sign up ownership check (2026-12-06). NOT applied by any script: apply once, by hand,
-- after a dry run, then run migrations/clients_phone_index_backfill.sql ONCE, then set billing_settings.client_phone_index_ready = '1'.
-- Until that setting is '1' the Worker keeps using its bounded look at the clients table and never trusts this table.
--
-- tail = the last 10 digits of a stored number (every character that is not a digit is dropped first), one row per business and number.
-- It is kept current by three triggers on clients. The JSON in clients.contacts is read with json_valid first, so a business with
-- contacts that are not JSON still saves normally (it just adds no rows from contacts).
CREATE TABLE IF NOT EXISTS client_phone_index (
  tail      TEXT NOT NULL,
  client_id TEXT NOT NULL,
  PRIMARY KEY (tail, client_id)
);
CREATE INDEX IF NOT EXISTS idx_client_phone_index_client ON client_phone_index (client_id);

CREATE TRIGGER IF NOT EXISTS trg_client_phone_index_insert AFTER INSERT ON clients
BEGIN
  INSERT OR IGNORE INTO client_phone_index (tail, client_id)
    SELECT substr(replace(replace(replace(replace(replace(replace(replace(coalesce(NEW.phone,''),'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/',''), -10), NEW.id WHERE length(replace(replace(replace(replace(replace(replace(replace(coalesce(NEW.phone,''),'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/','')) >= 7;
  INSERT OR IGNORE INTO client_phone_index (tail, client_id)
    SELECT substr(replace(replace(replace(replace(replace(replace(replace(coalesce(NEW.whatsapp,''),'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/',''), -10), NEW.id WHERE length(replace(replace(replace(replace(replace(replace(replace(coalesce(NEW.whatsapp,''),'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/','')) >= 7;
  INSERT OR IGNORE INTO client_phone_index (tail, client_id)
    SELECT substr(replace(replace(replace(replace(replace(replace(replace(j.value,'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/',''), -10), NEW.id
    FROM json_tree(CASE WHEN json_valid(NEW.contacts) THEN NEW.contacts ELSE '[]' END) AS j
    WHERE j.key IN ('phone', 'whatsapp') AND j.type = 'text' AND length(replace(replace(replace(replace(replace(replace(replace(j.value,'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/','')) >= 7;
END;

CREATE TRIGGER IF NOT EXISTS trg_client_phone_index_update AFTER UPDATE OF phone, whatsapp, contacts ON clients
BEGIN
  DELETE FROM client_phone_index WHERE client_id = NEW.id;
  INSERT OR IGNORE INTO client_phone_index (tail, client_id)
    SELECT substr(replace(replace(replace(replace(replace(replace(replace(coalesce(NEW.phone,''),'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/',''), -10), NEW.id WHERE length(replace(replace(replace(replace(replace(replace(replace(coalesce(NEW.phone,''),'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/','')) >= 7;
  INSERT OR IGNORE INTO client_phone_index (tail, client_id)
    SELECT substr(replace(replace(replace(replace(replace(replace(replace(coalesce(NEW.whatsapp,''),'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/',''), -10), NEW.id WHERE length(replace(replace(replace(replace(replace(replace(replace(coalesce(NEW.whatsapp,''),'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/','')) >= 7;
  INSERT OR IGNORE INTO client_phone_index (tail, client_id)
    SELECT substr(replace(replace(replace(replace(replace(replace(replace(j.value,'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/',''), -10), NEW.id
    FROM json_tree(CASE WHEN json_valid(NEW.contacts) THEN NEW.contacts ELSE '[]' END) AS j
    WHERE j.key IN ('phone', 'whatsapp') AND j.type = 'text' AND length(replace(replace(replace(replace(replace(replace(replace(j.value,'+',''),'-',''),' ',''),'(',''),')',''),'.',''),'/','')) >= 7;
END;

CREATE TRIGGER IF NOT EXISTS trg_client_phone_index_delete AFTER DELETE ON clients
BEGIN
  DELETE FROM client_phone_index WHERE client_id = OLD.id;
END;
