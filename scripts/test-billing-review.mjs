// The review findings of December 7: each check fails on commit 092e19a9 and passes after the fix. Stripe and Apple
// shapes are written from the documentation and UNPROVEN against the services.
//   node scripts/test-billing-review.mjs
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { newBilling, check } from "./fixtures/billing-world.mjs";
import { buildChain, signJws } from "./fixtures/apple-pki.mjs";
import { loadPage } from "./fixtures/mini-dom.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const DAY = 86400000, BUNDLE = "com.test.apex", PRODUCT = "com.test.clean.month";
const chain = buildChain(), PIN = chain.fingerprint;
const STAFF = { by: "rafa@apex.test", role: "rafa" };

async function world(o) {
  o = o || {};
  const w = await newBilling({ env: { BILLING_TOKEN_KEY: "k".repeat(40), BS_LANDING_URL: "https://start.example.test/" }, migrations: ["migrations/billing_apple.sql", "migrations/billing_app.sql"] });
  await w.staff();
  Object.keys(w.W.PUBLIC_READ_HITS).forEach((k) => { delete w.W.PUBLIC_READ_HITS[k]; });
  w.openLive();
  if (o.notLive) { delete w.env.BILLING_OPEN; }
  w.d.x("UPDATE billing_plans SET apple_product_id = ? WHERE plan_key = 'cleaning_month'", PRODUCT);
  w.setting("apple_bundle_id", BUNDLE);
  w.stripeFake();
  const base = w.fake.stripe;
  w.fake.stripe = async (rec) => {
    if (/^\/v1\/prices\//.test(rec.path)) { return { json: { unit_amount: /cons/.test(rec.path) ? 24900 : 9900, currency: "usd" } }; }
    return base(rec);
  };
  w.d.x("UPDATE clients SET plan = 'consulting', monthly_amount_cents = 150000 WHERE id = ?", w.CID);
  w.d.x("INSERT INTO client_notes (id, client_id, content, created_by) VALUES ('n-keep', ?, 'old consulting note', 'Rafa')", w.CID);
  w.off = () => w.W.clientAccessSet(w.env, w.CID, true, STAFF, "staff");
  w.state = () => w.W.clientAccessState(w.env, w.CID);
  w.client = () => w.d.one("SELECT plan, monthly_amount_cents FROM clients WHERE id = ?", w.CID);
  w.refusal = async (role) => { const r = await w.W.accessOffRefusal(w.env, w.CID, { login: "owner1", role: role || "client" }, await w.state()); return r ? { json: await r.json() } : null; };
  w.alerts = (kind) => w.d.q("SELECT * FROM billing_alerts WHERE kind = ?", kind).length;
  return w;
}
// The owner's way to the card: refusal token, ticket, card page, Stripe checkout.
async function toCheckout(w) {
  const ref = await w.refusal();
  const t = await w.req("POST", "/api/billing/app/web-ticket", { token: ref.json.billing_token, language: "en" });
  const red = await w.req("POST", "/api/billing/web/redeem", { ticket: t.json.url.split("#t=")[1] });
  const co = await w.req("POST", "/api/billing/web/checkout", { session: red.json.session, plan_key: "cleaning_month", renewal_consent: true, adult_business: true });
  return { ref, t, red, co, sid: co.json.url && co.json.url.split("/c/")[1] };
}
const live = (w, sid) => { w.sessions[sid].livemode = true; };
const ev = (w, sid, id) => Object.assign(w.completedEvent(sid), { id: id, livemode: true });

const txn = (token, extra) => signJws(Object.assign({ transactionId: "t1", originalTransactionId: "otx-c", bundleId: BUNDLE, productId: PRODUCT, appAccountToken: token,
  purchaseDate: Date.now() + 1000, expiresDate: Date.now() + 30 * DAY, environment: "Production", signedDate: Date.now() }, extra || {}), chain);
const buy = async (w, bil, signed) => {
  const req = new Request("https://apex-api.test/x", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" }, body: JSON.stringify({ token: bil, signed_transaction: signed }) });
  const r = await w.W.handleBillingApp(req, w.env, "transaction", PIN); return { status: r.status, text: await r.text() };
};
async function part(fn) { try { await fn(); } catch (e) { check("this part could not run to the end", false, String(e && e.message)); } }

// ---- an Apple test account in live mode ----
await part(async () => {
  const w = await world();
  w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", w.CID);
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES ('p-own', ?, 'client', 'Pat', '+14075550101', 'owner1', 'active')", w.CID);
  w.d.x("INSERT INTO billing_accounts (client_id, plan_key, source, livemode, status, created_at) VALUES (?, 'cleaning_month', 'apple', 0, 'canceled', datetime('now'))", w.CID);
  w.d.x("INSERT INTO billing_apple (client_id, app_account_token, environment, status, auto_renew, updated_at) VALUES (?, ?, 'Sandbox', 'canceled', 0, datetime('now'))", w.CID, randomUUID());
  await w.W.billingApplyAccess(w.env, w.CID);
  const acct = () => w.d.one("SELECT * FROM billing_accounts WHERE client_id = ?", w.CID);
  check("test account over: locked, never ended, no erase dates", (await w.state()).source === "billing" && !acct().ended_at && !acct().records_erase_after && !acct().pictures_erase_after, JSON.stringify(acct()));
  const bil = await w.W.billingIssueToken(w.env, "owner1", w.CID);
  const s = await w.req("POST", "/api/billing/app/screen", { token: bil });
  check("test account over: the live card and Apple purchase are offered", s.json.kind === "subscribe" && s.json.can_card === true && !!s.json.apple, s.text);
  const real = await buy(w, bil, txn(s.json.apple.app_account_token));
  check("a Production purchase takes the row over and turns it on", acct().livemode === 1 && acct().status === "active" && !(await w.state()).off, real.text + JSON.stringify(acct()));
});
await part(async () => {
  const w = await world();
  w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", w.CID);
  w.d.x("INSERT INTO billing_accounts (client_id, plan_key, source, livemode, status, created_at) VALUES (?, 'cleaning_month', 'apple', 0, 'canceled', datetime('now'))", w.CID);
  await w.W.billingApplyAccess(w.env, w.CID);
  const t = await w.req("POST", "/api/billing/app/web-ticket", { token: await w.W.billingIssueToken(w.env, "owner1", w.CID) });
  const red = await w.req("POST", "/api/billing/web/redeem", { ticket: t.json.url.split("#t=")[1] });
  const co = await w.req("POST", "/api/billing/web/checkout", { session: red.json.session, renewal_consent: true, adult_business: true });
  const sid = co.json.url.split("/c/")[1];
  check("the price agreed to is stored with the agreement", /\nPrice: \$99\.00$|\nPreço: \$99\.00$/.test(w.d.one("SELECT agreed_text FROM billing_signups WHERE client_id = ?", w.CID).agreed_text));
  live(w, sid); const sub = w.pay(sid); w.subs[sub].livemode = true;
  await w.hook(ev(w, sid, "evt_testrow1"));
  const a = w.d.one("SELECT * FROM billing_accounts WHERE client_id = ?", w.CID);
  check("a live card payment takes the test row over and turns it on", a.source === "stripe" && a.livemode === 1 && a.status === "active" && !(await w.state()).off, JSON.stringify(a));
});

// ---- a deleted business is never rebuilt; a test purchase that makes an account tells staff ----
await part(async () => {
  const w = await world();
  const signup = async (env) => {
    const h = { origin: "capacitor://localhost" };
    const s = await w.req("POST", "/api/signup/start", { business_name: "Sparkle " + env, owner_name: "Ana", country: "1", phone: env === "Sandbox" ? "(407) 555-0123" : "(407) 555-0177", language: "en", plan_key: "cleaning_month", website: "", elapsed_ms: 9000 }, h);
    await w.req("POST", "/api/signup/verify", { token: s.json.token, code: "123456" }, h);
    const tk = await w.req("POST", "/api/signup/apple/token", { token: s.json.token, terms_version: "t-1", renewal_consent: true, adult_business: true });
    return { token: tk.json.app_account_token, cid: w.d.one("SELECT client_id FROM billing_signups ORDER BY rowid DESC").client_id };
  };
  const notify = (type, signed, env) => w.W.handlePostAppleNotifications(new Request("https://apex-api.test/api/billing/apple-notifications", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "17.0.0.1" },
    body: JSON.stringify({ signedPayload: signJws({ notificationType: type, notificationUUID: randomUUID(), version: "2.0", signedDate: Date.now() + 10, data: { environment: env, bundleId: BUNDLE, signedTransactionInfo: signed } }, chain) }) }), w.env, PIN);
  w.d.x("UPDATE billing_plans SET apple_product_id = ? WHERE plan_key = 'cleaning_month'", PRODUCT);
  w.d.x("INSERT INTO billing_plans (plan_key, livemode, trade, size, interval, stripe_price_id, apple_product_id, included_seats, active) VALUES ('cleaning_month', 0, 'cleaning', 10, 'month', 'price_sb', ?, 10, 1)", PRODUCT);
  const sb = await signup("Sandbox");
  await notify("SUBSCRIBED", txn(sb.token, { environment: "Sandbox", originalTransactionId: "otx-sb" }), "Sandbox");
  check("a Sandbox purchase that makes an account tells staff", w.d.q("SELECT 1 FROM clients WHERE id = ?", sb.cid).length === 1 && w.d.q("SELECT 1 FROM billing_alerts WHERE kind = 'apple_sandbox' AND ref = ?", "account:" + sb.cid).length === 1);
  const pr = await signup("Production");
  await notify("SUBSCRIBED", txn(pr.token, { originalTransactionId: "otx-pr" }), "Production");
  check("(the paid account exists)", w.d.q("SELECT 1 FROM clients WHERE id = ?", pr.cid).length === 1);
  w.d.x("PRAGMA foreign_keys = OFF");
  w.d.x("DELETE FROM clients WHERE id = ?", pr.cid);
  w.d.x("DELETE FROM billing_accounts WHERE client_id = ?", pr.cid);
  const r = await notify("DID_RENEW", txn(pr.token, { originalTransactionId: "otx-pr", transactionId: "t2" }), "Production");
  check("an Apple renewal does not rebuild a deleted business; staff are told", r.status === 200 && w.d.q("SELECT 1 FROM clients WHERE id = ?", pr.cid).length === 0 && w.d.q("SELECT 1 FROM billing_accounts WHERE client_id = ?", pr.cid).length === 0 && w.d.q("SELECT 1 FROM billing_alerts WHERE ref = ?", "apple-gone:" + pr.cid).length === 1);
});

// ---- failed paid sign ups ----
await part(async () => {
  const w = await world();
  const row = (id, err, phone) => w.d.x("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, business_name, phone_e164, checkout_session_id, fulfill_attempts, last_error, created_at, updated_at) VALUES (?, 'signup', ?, ?, 1, 'failed', 'cleaning_month', 'B', ?, ?, 10, ?, datetime('now'), datetime('now'))", id, "c-" + id, "p-" + id, phone, "cs_test_" + id, err);
  row("temp", "sync did not finish", "+14075550161"); row("taken", "phone_in_use", "+14075550162");
  check("a paid invoice waits for a sign up that can still finish, not for one refused for good",
    (await w.W.billingSignupUnfinished(w.env, "sub_x", { skipped: "no_client_row", missing_client_id: "c-temp" }, 1)) === true &&
    (await w.W.billingSignupUnfinished(w.env, "sub_x", { skipped: "no_client_row", missing_client_id: "c-taken" }, 1)) === false);
  await w.W.billingSweep(w.env, { daily: true });
  const st = (id) => w.d.one("SELECT state, fulfill_attempts FROM billing_signups WHERE id = ?", id);
  check("the daily sweep tries a failed paid sign up again, not a refused phone", st("temp").fulfill_attempts === 11 || st("temp").state === "paid", JSON.stringify([st("temp"), st("taken")]));
  check("a refused phone stays failed", st("taken").state === "failed" && st("taken").fulfill_attempts === 10);
});

// A card payment over a dead Apple row (found while checking the findings).
await part(async () => {
  const w = await world();
  w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", w.CID);
  w.d.x("INSERT INTO billing_accounts (client_id, plan_key, source, livemode, status, created_at) VALUES (?, 'cleaning_month', 'apple', 1, 'canceled', datetime('now'))", w.CID);
  await w.W.billingApplyAccess(w.env, w.CID);
  const t = await w.req("POST", "/api/billing/app/web-ticket", { token: await w.W.billingIssueToken(w.env, "owner1", w.CID) });
  const red = await w.req("POST", "/api/billing/web/redeem", { ticket: t.json.url.split("#t=")[1] });
  const co = await w.req("POST", "/api/billing/web/checkout", { session: red.json.session, renewal_consent: true, adult_business: true });
  const sid = co.json.url.split("/c/")[1];
  live(w, sid); const sub = w.pay(sid); w.subs[sub].livemode = true;
  await w.hook(ev(w, sid, "evt_deadapple1"));
  const a = w.d.one("SELECT * FROM billing_accounts WHERE client_id = ?", w.CID);
  check("the price agreed to is stored (ordinary card checkout)", /Pre(\u00e7o|ice): \$99\.00$/.test(w.d.one("SELECT agreed_text FROM billing_signups WHERE client_id = ?", w.CID).agreed_text));
  check("a paid card subscription after an Apple one ended takes the row and turns it on", a.source === "stripe" && a.status === "active" && !(await w.state()).off, JSON.stringify(a));
});

console.log = log;
console.log(process.exitCode ? "\nFAILED" : "\nAll review finding checks passed");
