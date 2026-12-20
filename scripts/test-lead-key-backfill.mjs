// Lead card redesign, phase 1: the one-time backfill of phone_key and email_key (scripts/backfill-lead-keys.mjs).
//
//   node scripts/test-lead-key-backfill.mjs
//
// The plan uses the Worker's own normalizer, never prints a full phone number, only fills keys that are empty,
// and the SQL it writes is safe for any value a lead can hold. Proved here on a throwaway in-memory database.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + " got " + JSON.stringify(actual)));
};
let M = null;
try { M = await import("./backfill-lead-keys.mjs"); } catch (e) { console.log("        could not load the script: " + e.message); }
const has = (n) => M && typeof M[n] === "function";

const rows = [
  { id: "a1", client_id: "c1", telefone: "(407) 555-0142", email: "Maria@Example.com", phone_key: null, email_key: null },
  { id: "a2", client_id: "c1", telefone: "555-01", email: "", phone_key: null, email_key: null },
  { id: "a3", client_id: "c1", telefone: null, email: null, phone_key: null, email_key: null },
  { id: "a4", client_id: "c2", telefone: "+55 11 91234-5678", email: "not an email", phone_key: null, email_key: null },
  { id: "a5", client_id: "c1", telefone: "321-555-0111", email: "x@y.co", phone_key: "3215550111", email_key: null },
  { id: "a6", client_id: "c1", telefone: "O'Brien 407 555 0199", email: "o'brien@example.com", phone_key: null, email_key: null }
];
const plan = has("planBackfill") ? M.planBackfill(rows) : { updates: [], scanned: 0 };
t("plan: scanned every row it was given", plan.scanned, 6);
t("plan: only rows with something to fill are updated", plan.updates.map((u) => u.id), ["a1", "a4", "a5", "a6"]);
t("plan: keys come from the Worker's normalizer", plan.updates.map((u) => [u.phone_key, u.email_key]), [["4075550142", "maria@example.com"], ["1912345678", null], [null, "x@y.co"], ["4075550199", "o'brien@example.com"]]);
t("plan: a key that is already there is left alone", plan.updates.find((u) => u.id === "a5").phone_key, null);
t("plan: counts by kind", [plan.phones, plan.emails], [3, 3]);

// masking: never a full number
const samples = has("maskedSamples") ? M.maskedSamples(plan.updates, rows, 10) : ["no function"];
t("samples: at most ten, each masked", [samples.length <= 10, samples.length > 0], [true, true]);
const all = samples.join("\n");
t("samples: no full phone number, no full email, no digits run longer than 2", [/\d{3,}/.test(all), /@example\.com|@y\.co/.test(all)], [false, false]);

// the SQL: one UPDATE per row, only fills empty keys, safe for quotes
const sql = has("buildSql") ? M.buildSql(plan.updates) : "";
t("sql: one statement per updated row", (sql.match(/^UPDATE gm_leads/gm) || []).length, 4);
t("sql: fills only empty keys and is scoped by id and client", /SET phone_key = COALESCE\(phone_key, '4075550142'\), email_key = COALESCE\(email_key, 'maria@example\.com'\) WHERE id = 'a1' AND client_id = 'c1';/.test(sql), true);
t("sql: a quote inside a value is doubled", sql.includes("'o''brien@example.com'"), true);
t("sql: nothing but UPDATE statements", sql.split("\n").filter((l) => l.trim() && !/^UPDATE gm_leads SET /.test(l)), []);
t("sql: an id that is not a plain id is refused", (() => { try { M.buildSql([{ id: "x'; DROP TABLE gm_leads;--", client_id: "c1", phone_key: "1234567", email_key: null }]); return "accepted"; } catch (e) { return "refused"; } })(), "refused");
t("sql: a key that is not digits or an address is refused", (() => { try { M.buildSql([{ id: "z1", client_id: "c1", phone_key: "12;DROP", email_key: null }]); return "accepted"; } catch (e) { return "refused"; } })(), "refused");

// batches
const many = Array.from({ length: 650 }, (_, i) => ({ id: "r" + i, client_id: "c1", phone_key: String(1000000 + i), email_key: null }));
const files = has("batches") ? M.batches(many, 200) : [];
t("batches: 650 rows in chunks of 200 (4 chunks, nothing lost, none over 200)", [files.length, files.reduce((n, f) => n + f.length, 0), Math.max(...files.map((f) => f.length))], [4, 650, 200]);

// applied to a real (throwaway) table
const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE gm_leads (id TEXT PRIMARY KEY, client_id TEXT, telefone TEXT, email TEXT, phone_key TEXT, email_key TEXT)");
for (const r of rows) { db.prepare("INSERT INTO gm_leads VALUES (?, ?, ?, ?, ?, ?)").run(r.id, r.client_id, r.telefone, r.email, r.phone_key, r.email_key); }
db.exec(sql);
const out = db.prepare("SELECT id, phone_key, email_key FROM gm_leads ORDER BY id").all().map((r) => [r.id, r.phone_key, r.email_key]);
t("applied: the keys are written, untouched rows stay empty, a filled key is kept", out,
  [["a1", "4075550142", "maria@example.com"], ["a2", null, null], ["a3", null, null], ["a4", "1912345678", null], ["a5", "3215550111", "x@y.co"], ["a6", "4075550199", "o'brien@example.com"]]);
db.exec(sql);
t("applied twice: nothing changes (it only fills empty keys)", db.prepare("SELECT COUNT(*) AS n FROM gm_leads WHERE phone_key IS NOT NULL").get().n, 4);
t("the script's select reads only rows that need a key", M && typeof M.selectSql === "string" ? /phone_key IS NULL/.test(M.selectSql) && /email_key IS NULL/.test(M.selectSql) : false, true);
t("the script prints nothing about a phone beyond the mask (no console.log of a row)", /console\.log\([^)]*(telefone|\.email)\b/.test(readFileSync(new URL("./backfill-lead-keys.mjs", import.meta.url), "utf8")), false);

console.log(fails ? "\n" + fails + " FAILED" : "\nALL PASSED");
process.exit(fails ? 1 : 0);
