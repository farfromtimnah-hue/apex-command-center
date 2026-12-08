-- One time backfill of client_phone_index for the businesses that already exist (2026-12-06, every non digit stripped 2026-12-07).
-- NOT run by any script: run once, by hand, after migrations/clients_phone_index.sql, then run the read only check in
-- scripts/clients-phone-unnormalized.sql and look at what it lists, then set billing_settings.client_phone_index_ready = '1'.
-- It reads the clients table once and writes one row per business and stored number. Running it again adds nothing twice.
INSERT OR IGNORE INTO client_phone_index (tail, client_id)
  WITH RECURSIVE s(id, v) AS (
    SELECT id, phone FROM clients
    UNION ALL SELECT id, whatsapp FROM clients
    UNION ALL SELECT c.id, j.value FROM clients c, json_tree(CASE WHEN json_valid(c.contacts) THEN c.contacts ELSE '[]' END) AS j
      WHERE j.key IN ('phone', 'whatsapp') AND j.type = 'text'
  ),
  w(id, v, i, d) AS (
    SELECT id, v, 1, '' FROM s WHERE v IS NOT NULL
    UNION ALL
    SELECT id, v, i + 1, d || CASE WHEN substr(v, i, 1) BETWEEN '0' AND '9' THEN substr(v, i, 1) ELSE '' END FROM w WHERE i <= length(v)
  )
  SELECT substr(d, -10), id FROM w WHERE i > length(v) AND length(d) >= 7;
