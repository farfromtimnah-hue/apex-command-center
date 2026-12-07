-- READ ONLY. Lists every stored phone that the Worker cannot turn into a +1 or +55 number, for a hand check.
-- It changes nothing. (D1 refuses a GLOB pattern over 50 bytes, so the patterns here are short.)
-- The rules mirror passkeyNormalizePhone and signupStoredPhoneMatches in worker/index.js
-- (scripts/test-signup-phone-index.mjs keeps the two in step).
--   npx wrangler d1 execute <database> --remote --file=scripts/clients-phone-unnormalized.sql
WITH RECURSIVE s(id, name, field, v) AS (
  SELECT id, name, 'phone', phone FROM clients
  UNION ALL SELECT id, name, 'whatsapp', whatsapp FROM clients
  UNION ALL SELECT c.id, c.name, 'contacts', j.value FROM clients c, json_tree(CASE WHEN json_valid(c.contacts) THEN c.contacts ELSE '[]' END) AS j
    WHERE j.key IN ('phone', 'whatsapp') AND j.type = 'text'
),
t(id, name, field, raw, v) AS (
  SELECT id, name, field, v, trim(v, ' ' || char(9) || char(10) || char(13) || char(160)) FROM s WHERE v IS NOT NULL
),
w(id, name, field, raw, v, i, d) AS (
  SELECT id, name, field, raw, v, 1, '' FROM t WHERE v != ''
  UNION ALL
  SELECT id, name, field, raw, v, i + 1, d || CASE WHEN substr(v, i, 1) BETWEEN '0' AND '9' THEN substr(v, i, 1) ELSE '' END FROM w WHERE i <= length(v)
),
f AS (
  SELECT id, name, field, raw, d AS alld,
    CASE WHEN substr(v, 1, 1) = '+' OR substr(v, 1, 2) = '00' THEN 1 ELSE 0 END AS plus,
    CASE WHEN substr(v, 1, 1) != '+' AND substr(v, 1, 2) = '00' THEN substr(d, 3) ELSE d END AS d
  FROM w WHERE i > length(v)
),
n AS (
  SELECT id, name, field, raw, alld,
    CASE WHEN plus = 1 THEN d
         WHEN length(d) = 10 THEN '1' || d
         WHEN length(d) = 11 AND substr(d, 1, 1) = '1' THEN d
         WHEN length(d) IN (12, 13) AND substr(d, 1, 2) = '55' THEN d
         ELSE '' END AS full
  FROM f
)
SELECT id AS client_id, name AS business, field, raw AS stored_value FROM n
WHERE NOT (length(full) = 11 AND full GLOB '1[2-9]*' AND substr(full, 5, 1) BETWEEN '2' AND '9')
  AND NOT (length(full) IN (12, 13) AND full GLOB '55[1-9][1-9]*')
  AND NOT (length(alld) IN (10, 11) AND alld GLOB '[1-9][1-9]*')
ORDER BY name, field;
