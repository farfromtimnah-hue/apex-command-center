// The phone index strips every non digit like the Worker, the hand check SELECT agrees with the Worker, and a PAID sign up
// that meets too many phone candidates is retried and finished, with staff told.
//   node scripts/test-signup-phone-index.mjs
import { newBilling, check } from "./fixtures/billing-world.mjs";
import { readFileSync } from "node:fs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const ROOT = new URL("../", import.meta.url);
const read = (f) => readFileSync(new URL(f, ROOT), "utf8");

async function paidSignup(w) {
  const s = await w.req("POST", "/api/signup/start", { business_name: "Sparkle Cleaning", owner_name: "Ana Souza", country: "1", phone: "(407) 555-0123", language: "en", plan_key: "cleaning_month", website: "", elapsed_ms: 9000 });
  await w.req("POST", "/api/signup/verify", { token: s.json.token, code: "123456" });
  await w.req("POST", "/api/signup/checkout", { token: s.json.token, terms_version: "t-1", renewal_consent: true, adult_business: true });
  const sessionId = Object.keys(w.sessions).pop();
  w.pay(sessionId);
  return { token: s.json.token, sessionId: sessionId };
}
const ODD = ["407\t555 4242", "407–555–4242", "tel: (407) 555-4242", "407_555_4242", "[407] 555*4242", "＋1 407 555 4242"];
{
  const w = await newBilling({ migrations: ["migrations/clients_phone_index.sql"] });
  ODD.forEach((p, i) => {
    w.d.x("INSERT INTO clients (id, name, status, plan, phone) VALUES (?, 'A', 'active', 'consulting', ?)", "p" + i, p);
    w.d.x("INSERT INTO clients (id, name, status, plan, whatsapp) VALUES (?, 'B', 'active', 'consulting', ?)", "w" + i, p);
    w.d.x("INSERT INTO clients (id, name, status, plan, contacts) VALUES (?, 'C', 'active', 'consulting', ?)", "c" + i, JSON.stringify([{ phone: p }]));
  });
  const ok = (id) => w.d.q("SELECT tail FROM client_phone_index WHERE client_id = ?", id).map((r) => r.tail).join() === "4075554242";
  const bad = ODD.flatMap((p, i) => ["p" + i, "w" + i, "c" + i]).filter((id) => !ok(id));
  check("insert trigger: tabs, non breaking spaces, long dashes, letters and other marks are all dropped (phone, whatsapp, contacts)", bad.length === 0, bad.join());
  w.d.x("UPDATE clients SET phone = 'cell 813.555~0001 x' WHERE id = 'p0'");
  check("update trigger: strips the same way", w.d.q("SELECT 1 FROM client_phone_index WHERE client_id = 'p0' AND tail = '8135550001'").length === 1);
  const before = w.d.q("SELECT tail, client_id FROM client_phone_index ORDER BY client_id, tail");
  w.d.x("DELETE FROM client_phone_index");
  w.d.raw.exec(read("migrations/clients_phone_index_backfill.sql"));
  w.d.raw.exec(read("migrations/clients_phone_index_backfill.sql"));
  const after = w.d.q("SELECT tail, client_id FROM client_phone_index ORDER BY client_id, tail");
  check("backfill: builds exactly what the triggers built, and a second run adds nothing", JSON.stringify(before) === JSON.stringify(after), before.length + " " + after.length);
}
{
  const w = await newBilling({});
  const values = ODD.concat(["4075554242", "14075554242", "+14075554242", "0014075554242", "+1 111 555 4242", "1234567890", "555-4242", "call me", "(407) 555-4242 ext 12",
    "+44 20 7946 0958", "11987654321", "1187654321", "+5511987654321", "5511987654321", "551187654321", "+55 01 98765-4321", "  +1 (813) 555-0001 ", "00 55 11 98765 4321", "", "   "]);
  values.forEach((v, i) => w.d.x("INSERT INTO clients (id, name, status, plan, phone) VALUES (?, ?, 'active', 'consulting', ?)", "v" + String(i).padStart(3, "0"), "N" + i, v));
  // What the Worker can read: a normalized number, or the older Brazil number with no country code.
  const usable = (raw) => {
    const s = String(raw).trim();
    if (!s) { return true; }                                   // empty is not a number to check
    if (w.W.passkeyNormalizePhone(s).e164) { return true; }
    const d = s.replace(/\D/g, "");
    return /^[1-9]\d{9,10}$/.test(d) && !!w.W.passkeyNormalizePhone("+55" + d).e164;
  };
  const sql = read("scripts/clients-phone-unnormalized.sql");
  check("hand check SELECT: one statement that only reads", !/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE INTO|PRAGMA)\b/i.test(sql.replace(/--.*$/gm, "")));
  const listed = new Set(w.d.raw.prepare(sql).all().filter((r) => r.field === "phone").map((r) => r.client_id));
  const wrong = values.map((v, i) => ({ v, id: "v" + String(i).padStart(3, "0") })).filter((x) => listed.has(x.id) === usable(x.v));
  check("hand check SELECT: lists exactly the stored phones the Worker cannot normalize (" + listed.size + " of " + values.length + ")", wrong.length === 0, JSON.stringify(wrong.map((x) => x.v)));
}
{
  // A paid sign up meets more than 200 businesses that end in the same four digits.
  const w = await newBilling({});
  w.openSandbox(["+14075550123"]); w.stripeFake(); await w.staff();
  const a = await paidSignup(w);
  for (let i = 0; i < 210; i++) { w.d.x("INSERT INTO clients (id, name, status, plan, phone) VALUES (?, ?, 'active', 'consulting', '(305) 211-0123')", "m" + i, "M" + i); }
  w.W.billingSettingsReset();
  const first = await w.W.billingFulfill(w.env, a.sessionId);
  let row = w.d.one("SELECT * FROM billing_signups WHERE checkout_session_id = ?", a.sessionId);
  check("paid, too many candidates: not failed and not 'account exists'; the row stays paid to be retried", !first.ok && first.code === "in_progress" && row.state === "paid" && row.last_error === "phone_ambiguous", JSON.stringify({ first, s: row.state, e: row.last_error }));
  check("paid, too many candidates: staff get one billing alert", w.d.q("SELECT 1 FROM billing_alerts WHERE kind = 'paid_no_account' AND ref = ?", a.sessionId + ":phones").length === 1);
  w.d.x("UPDATE billing_signups SET updated_at = '2020-01-01T00:00:00.000Z'");
  await w.W.billingSweep(w.env, {});
  row = w.d.one("SELECT * FROM billing_signups WHERE checkout_session_id = ?", a.sessionId);
  check("paid, too many candidates: the sweep's retry reads every business and finishes the account", row.state === "done" && w.d.q("SELECT 1 FROM clients WHERE id = ?", row.client_id).length === 1, row.state + " " + row.last_error);
}
{
  // The retry still refuses when one of the many really does hold the phone.
  const w = await newBilling({});
  w.openSandbox(["+14075550123"]); w.stripeFake(); await w.staff();
  const a = await paidSignup(w);
  for (let i = 0; i < 210; i++) { w.d.x("INSERT INTO clients (id, name, status, plan, phone) VALUES (?, ?, 'active', 'consulting', '(305) 211-0123')", "m" + i, "M" + i); }
  w.d.x("INSERT INTO clients (id, name, status, plan, phone) VALUES ('real', 'Real Holder', 'active', 'consulting', '(407) 555-0123')");
  w.W.billingSettingsReset();
  await w.W.billingFulfill(w.env, a.sessionId);
  const second = await w.W.billingFulfill(w.env, a.sessionId);
  check("paid, too many candidates, a real holder exists: the retry answers account_exists (as before), never a second account", !second.ok && second.code === "account_exists", JSON.stringify(second));
}

console.log = log;
console.log(process.exitCode ? "\nFAILED" : "\nAll phone index checks passed");
