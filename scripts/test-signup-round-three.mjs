// Sign up security, round three: a phone change that races, the index file, the exact phone index (triggers, backfill, fallback, ambiguity).
//   node scripts/test-signup-round-three.mjs
import { newBilling, check, sha } from "./fixtures/billing-world.mjs";
import { readFileSync, readdirSync } from "node:fs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const ROOT = new URL("../", import.meta.url);
let RID = 0;

async function world(opts) {
  opts = opts || {};
  const w = await newBilling({ migrations: opts.migrations || [] });
  w.openSandbox(opts.phones || ["+14075550123", "+14075550124", "+14075550125"]);
  w.stripeFake(); await w.staff();
  w.start = (extra, oo) => w.req("POST", "/api/signup/start", Object.assign({ business_name: "Sparkle Cleaning", owner_name: "Ana Souza", country: "1", phone: "(407) 555-0123",
    language: "en", plan_key: "cleaning_month", website: "", elapsed_ms: 9000 }, extra || {}), Object.assign({ ip: "198.51.100." + (++RID % 250 + 1) }, oo || {}));
  w.row = () => w.d.one("SELECT * FROM billing_signups ORDER BY created_at DESC, rowid DESC");
  return w;
}

// ---- 1. two starts with the same token and different phones: no row holds one phone with the other phone's ids ----
{
  const w = await world();
  const a = await w.start(); const tok = a.json.token;
  w.coolOff = () => w.d.x("UPDATE billing_signups SET last_send_at = '2020-01-01T00:00:00.000Z'");
  w.coolOff();
  const [r1, r2] = await Promise.all([
    w.start({ token: tok, phone: "(407) 555-0124" }, { ip: "198.51.100.30" }),
    w.start({ token: tok, phone: "(407) 555-0125" }, { ip: "198.51.100.31" })
  ]);
  const row = w.d.one("SELECT * FROM billing_signups WHERE claim_token = ?", sha(tok));
  const ids = (phone) => "phone-test-" + sha(phone).slice(0, 8);
  check("race: after two concurrent starts with one token the row's Stytch ids belong to the row's own phone (or are empty)",
    row.stytch_method_id === null || row.stytch_method_id === ids(row.phone_e164), JSON.stringify({ phone: row.phone_e164, method: row.stytch_method_id, r1: r1.status, r2: r2.status }));
  check("race: at most one of the two phones won, the other start was refused or came after", [r1.status, r2.status].filter((x) => x === 200).length >= 1 && [r1.status, r2.status].every((x) => x === 200 || x === 400 || x === 429), r1.status + " " + r2.status);
}
{
  // Deterministic: another request changes the phone between the read and the update. The guarded update changes nothing.
  const w = await world();
  const a = await w.start(); const tok = a.json.token;
  w.d.x("UPDATE billing_signups SET last_send_at = '2020-01-01T00:00:00.000Z'");
  const raw = w.env.DB.prepare.bind(w.env.DB); let hit = 0;
  w.env.DB.prepare = function (sql) { if (/^UPDATE billing_signups SET business_name = \?/.test(sql) && !hit++) { w.d.x("UPDATE billing_signups SET phone_e164 = '+14075550199'"); } return raw(sql); };
  const r = await w.start({ token: tok, phone: "(407) 555-0124", business_name: "Changed Name" }, { ip: "198.51.100.40" });
  const row = w.d.one("SELECT * FROM billing_signups WHERE claim_token = ?", sha(tok));
  check("race: if the phone changed after it was read, the update changes nothing and the answer is a refusal", r.status === 400 && row.phone_e164 === "+14075550199" && row.business_name === "Sparkle Cleaning", r.text + " " + JSON.stringify({ p: row.phone_e164, n: row.business_name }));
}

// ---- 2. one address may ask for 3 sign up codes a day, counting only the sign up channels ----
{
  const w = await world({ phones: ["+14075550123", "+14075550124", "+14075550125", "+14075550126", "+14075550127"] });
  w.setting("signup_sms_daily_cap", "10"); w.setting("signup_sms_monthly_cap", "500");
  const now = new Date().toISOString();
  for (let i = 0; i < 6; i++) { w.d.x("INSERT INTO login_code_sends (id, created_at, person_id, ip, channel) VALUES (?, ?, ?, ?, 'sms')", "pk" + i, now, "someone" + i, "203.0.113.50"); }
  const out = [];
  for (let i = 0; i < 5; i++) { out.push((await w.start({ phone: "(407) 555-012" + (3 + i) }, { ip: "203.0.113.50" })).status); }
  check("per address: sign in texts from the same address do not count; the sign up codes stop at 3 a day (200,200,200,429,429)", out.join() === "200,200,200,429,429", out.join());
  const other = await w.start({ phone: "(407) 555-0127" }, { ip: "203.0.113.51" });
  check("per address: another address still gets its code (the daily cap of 10 is not used up by one address)", other.status === 200, other.text);
}

// ---- 3. the index file: every index is created, none already exists under that name anywhere ----
{
  const w = await world({ migrations: ["migrations/affiliates_core.sql"] });
  const sql = readFileSync(new URL("migrations/billing_signups_indexes.sql", ROOT), "utf8").replace(/--.*$/gm, "");
  const names = [...sql.matchAll(/CREATE INDEX IF NOT EXISTS (\w+)/g)].map((m) => m[1]);
  const before = new Set(w.d.q("SELECT name FROM sqlite_master WHERE type = 'index'").map((r) => r.name));
  const already = names.filter((n) => before.has(n));
  check("index file: none of its index names exists yet in the live shape (a name that exists would be silently skipped)", already.length === 0, already.join());
  let elsewhere = [];
  for (const f of readdirSync(new URL("migrations/", ROOT))) {
    if (f === "billing_signups_indexes.sql" || !f.endsWith(".sql")) { continue; }
    const t = readFileSync(new URL("migrations/" + f, ROOT), "utf8");
    names.forEach((n) => { if (new RegExp("CREATE (UNIQUE )?INDEX (IF NOT EXISTS )?" + n + "\\b").test(t)) { elsewhere.push(n + " in " + f); } });
  }
  check("index file: no other migration file creates an index with one of these names", elsewhere.length === 0, elsewhere.join());
  w.d.raw.exec(sql);
  const after = new Set(w.d.q("SELECT name FROM sqlite_master WHERE type = 'index'").map((r) => r.name));
  const missing = names.filter((n) => !after.has(n));
  check("index file: after applying it, every one of its " + names.length + " indexes exists", names.length >= 3 && missing.length === 0, missing.join());
}

// ---- 4. the exact phone index ----
const MIGS = ["migrations/clients_phone_index.sql"];
{
  const w = await world({ migrations: MIGS });
  w.d.x("INSERT INTO clients (id, name, status, plan, phone, whatsapp, contacts) VALUES ('c1', 'One', 'active', 'consulting', '+1 (407) 555-4242', NULL, NULL)");
  w.d.x("INSERT INTO clients (id, name, status, plan, phone, whatsapp, contacts) VALUES ('c2', 'Two', 'active', 'consulting', NULL, '(813) 555-0001', '[{\"name\":\"A\",\"phone\":\"407.555.7777\"},{\"name\":\"B\",\"deep\":{\"whatsapp\":\"+55 11 98765-4321\"}}]')");
  w.d.x("INSERT INTO clients (id, name, status, plan, phone, contacts) VALUES ('c3', 'Three', 'active', 'consulting', '4075550001', 'this is not json {')");
  const has = (tail, id) => w.d.q("SELECT 1 FROM client_phone_index WHERE tail = ? AND client_id = ?", tail, id).length === 1;
  check("phone index: the insert trigger stores the last ten digits of the phone, the whatsapp and every phone inside contacts", has("4075554242", "c1") && has("8135550001", "c2") && has("4075557777", "c2") && has("1987654321", "c2"), JSON.stringify(w.d.q("SELECT * FROM client_phone_index")));
  check("phone index: contacts that are not JSON do not break the save, and the phone still counts", has("4075550001", "c3"));
  w.d.x("UPDATE clients SET phone = '(407) 555-9999' WHERE id = 'c1'");
  check("phone index: the update trigger replaces the rows of that business", !has("4075554242", "c1") && has("4075559999", "c1"));
  w.d.x("DELETE FROM clients WHERE id = 'c3'");
  check("phone index: the delete trigger removes the rows", !has("4075550001", "c3"));
}
{
  // The code uses the index only when it is switched on; until then the bounded look answers, and both find the same business.
  const w = await world({ migrations: MIGS });
  w.d.x("DELETE FROM client_phone_index");
  w.d.x("INSERT INTO clients (id, name, status, plan, phone) VALUES ('old1', 'Old Business', 'active', 'consulting', '(407) 555-4242')");
  w.d.x("DELETE FROM client_phone_index");              // an index that has not been backfilled
  const log = []; const raw = w.env.DB.prepare.bind(w.env.DB);
  w.env.DB.prepare = function (sql) { log.push(sql); return raw(sql); };
  const off = await w.W.signupOwnerMatch(w.env, "+14075554242", { clientId: "x", noCache: true });
  check("phone index: not switched on, the bounded look finds the business (an empty, unfilled index is never trusted)", off && off.client_id === "old1" && !log.some((q) => /client_phone_index/.test(q)), JSON.stringify(off));
  w.d.raw.exec(readFileSync(new URL("migrations/clients_phone_index_backfill.sql", ROOT), "utf8"));
  check("backfill: the backfill file fills the index for the businesses that already exist", w.d.q("SELECT 1 FROM client_phone_index WHERE tail = '4075554242' AND client_id = 'old1'").length === 1);
  w.setting("client_phone_index_ready", "1"); w.W.billingSettingsReset();
  log.length = 0;
  const on = await w.W.signupOwnerMatch(w.env, "+14075554242", { clientId: "x", noCache: true });
  check("phone index: switched on, the exact index finds the same business and the clients table is read by id only (no LIKE)", on && on.client_id === "old1" && log.some((q) => /FROM client_phone_index WHERE tail IN/.test(q)) && !log.some((q) => /clients WHERE phone LIKE/.test(q)), JSON.stringify(on));
  const none = await w.W.signupOwnerMatch(w.env, "+14075550000", { clientId: "x", noCache: true });
  check("phone index: a number nobody has is no match", none === null);
  // Too many candidates never means 'no match'. 210 businesses hold a number that only ends the same way (another area code); none holds this one.
  for (let i = 0; i < 210; i++) { w.d.x("INSERT INTO clients (id, name, status, plan, phone) VALUES (?, ?, 'active', 'consulting', '(305) 111-3333')", "m" + i, "M" + i); }
  w.setting("client_phone_index_ready", "0"); w.W.billingSettingsReset();
  const none2 = await w.W.signupOwnerMatch(w.env, "+14075553333", { clientId: "x", noCache: true });
  check("bounded look: more than 200 rows that end the same way is 'too many to tell': the answer is a refusal (an account match), never 'none'", none2 && none2.kind === "account" && none2.ambiguous === true, JSON.stringify(none2));
  // The same through the exact index: 60 businesses whose number has the same last ten digits (another country code), none exactly this number.
  for (let i = 0; i < 60; i++) { w.d.x("INSERT INTO clients (id, name, status, plan, phone) VALUES (?, ?, 'active', 'consulting', '+44 407 555 7878')", "u" + i, "U" + i); }
  w.setting("client_phone_index_ready", "1"); w.W.billingSettingsReset();
  const amb2 = await w.W.signupOwnerMatch(w.env, "+14075557878", { clientId: "x", noCache: true });
  check("exact index: more than 50 candidates is the same refusal (ambiguous), never 'none'", amb2 && amb2.kind === "account" && amb2.ambiguous === true, JSON.stringify(amb2));
  const fine = await w.W.signupOwnerMatch(w.env, "+14075550000", { clientId: "x", noCache: true });
  check("exact index: a number with few candidates and no exact holder is still 'none'", fine === null, JSON.stringify(fine));
}
{
  // If the table is missing while the switch says 'on', the bounded look answers instead of failing open.
  const w = await world();
  w.d.x("INSERT INTO clients (id, name, status, plan, phone) VALUES ('old2', 'Old Two', 'active', 'consulting', '(407) 555-6161')");
  w.setting("client_phone_index_ready", "1"); w.W.billingSettingsReset();
  const m = await w.W.signupOwnerMatch(w.env, "+14075556161", { clientId: "x", noCache: true });
  check("phone index: switched on but the table is missing, the bounded look still finds the business", m && m.client_id === "old2", JSON.stringify(m));
}

console.log = log;
console.log(process.exitCode ? "\nFAILED" : "\nAll sign up round three checks passed");
