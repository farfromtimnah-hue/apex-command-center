// A consulting business that staff turned off by hand may subscribe once billing is live, and a verified payment (card
// or Apple) makes it a Business System business. Through the REAL router and webhooks. Stripe and Apple shapes are
// written from the documentation and UNPROVEN against the services.
//   node scripts/test-billing-consulting.mjs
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

// ---- who is offered ----
{
  const w = await world();
  const before = await w.W.billingAppState(w.env, w.CID);
  check("consulting that is not turned off is sold nothing", before.kind === "none" && before.why === "consulting", JSON.stringify(before));
  await w.off();
  const owner = await w.refusal();
  check("turned off consulting owner: may subscribe, with a billing token", owner.json.can_subscribe === true && /^bil_/.test(owner.json.billing_token) && owner.json.screen === "consulting_off", JSON.stringify(owner.json));
  for (const role of ["sales", "staff"]) {
    const r = await w.refusal(role);
    check("not the owner (" + role + "): no buy fields", !r.json.can_subscribe && !r.json.billing_token, JSON.stringify(r.json));
  }
  const s = await w.req("POST", "/api/billing/app/screen", { token: owner.json.billing_token });
  check("the app screen: both monthly plans with their own prices", s.json.kind === "subscribe" && s.json.consulting_off === true && s.json.plans.map((p) => p.card_price).join() === "$99.00,$249.00", s.text);
  w.d.x("UPDATE clients SET archived = 1 WHERE id = ?", w.CID);
  check("archived: never offered", !(await w.refusal()).json.can_subscribe && (await w.W.billingAppState(w.env, w.CID)).kind === "none");
  const dead = await w.req("POST", "/api/billing/app/web-ticket", { token: owner.json.billing_token });
  check("archived: an earlier token gets no ticket", dead.status === 409, dead.text);
}
{
  const w = await world({ notLive: true }); await w.off();
  check("billing not live: no offer, the old turned off answer", !(await w.refusal()).json.can_subscribe && (await w.W.billingAppState(w.env, w.CID)).why === "consulting_off");
}

// ---- card ----
{
  const w = await world(); await w.off();
  const p = await toCheckout(w);
  check("card page: says it is a turned off consulting business and lists the plans", p.red.json.consulting_off === true && p.red.json.plans.length === 2, p.red.text);
  check("card page: a Stripe checkout", !!p.sid, p.co.text);
  check("before payment nothing changes", w.client().plan === "consulting" && (await w.state()).source === "staff" && w.alerts("consulting_converted") === 0);
  live(w, p.sid); const sub = w.pay(p.sid); w.subs[sub].livemode = true;
  Object.assign(w.subs[sub].items.data[0].price, { unit_amount: 9900, recurring: { interval: "month", interval_count: 1 } });
  const one = ev(w, p.sid, "evt_consult1");
  const [a, b] = await Promise.all([w.hook(one), w.hook(one)]);
  const c = await w.hook(one);
  const d = await w.hook(ev(w, p.sid, "evt_consult2"));
  const e = await w.hook({ id: "evt_consult3", object: "event", type: "customer.subscription.updated", livemode: true, data: { object: w.subs[sub] } });
  check("payment event delivered again and again: all answered", [a, b, c, d, e].every((r) => r.status === 200), [a, b, c, d, e].map((r) => r.status + r.text).join());
  check("verified card payment: Business System, turned on, monthly amount is the subscription's", w.client().plan === "business_system" && !(await w.state()).off && w.client().monthly_amount_cents === 9900, JSON.stringify(w.client()) + JSON.stringify(await w.state()));
  check("records stay", w.d.q("SELECT 1 FROM client_notes WHERE id = 'n-keep'").length === 1);
  check("staff are told once", w.alerts("consulting_converted") === 1 && w.alerts("consulting_paid_not_converted") === 0);
  w.subs[sub].status = "canceled"; w.subs[sub].cancellation_details = { reason: "payment_failed" };
  await w.hook({ id: "evt_consult4", object: "event", type: "customer.subscription.deleted", livemode: true, data: { object: w.subs[sub] } });
  check("a later failed payment turns it off like any subscriber", (await w.state()).off && (await w.state()).source === "billing", JSON.stringify(await w.state()));
}
{
  // Staff turned it back on between the checkout and the payment.
  const w = await world(); await w.off();
  const p = await toCheckout(w);
  await w.W.clientAccessSet(w.env, w.CID, false, STAFF, "staff");
  live(w, p.sid); const sub = w.pay(p.sid); w.subs[sub].livemode = true;
  await w.hook(ev(w, p.sid, "evt_on1"));
  check("not turned off at payment time: never converted, staff are told", w.client().plan === "consulting" && w.client().monthly_amount_cents === 150000 && w.alerts("consulting_paid_not_converted") === 1, JSON.stringify(w.client()));
}

// ---- Apple ----
const txn = (token, extra) => signJws(Object.assign({ transactionId: "t1", originalTransactionId: "otx-c", bundleId: BUNDLE, productId: PRODUCT, appAccountToken: token,
  purchaseDate: Date.now() + 1000, expiresDate: Date.now() + 30 * DAY, environment: "Production", signedDate: Date.now() }, extra || {}), chain);
const buy = async (w, bil, signed) => {
  const req = new Request("https://apex-api.test/x", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" }, body: JSON.stringify({ token: bil, signed_transaction: signed }) });
  const r = await w.W.handleBillingApp(req, w.env, "transaction", PIN); return { status: r.status, text: await r.text() };
};
{
  const w = await world(); await w.off();
  const bil = (await w.refusal()).json.billing_token;
  const s = await w.req("POST", "/api/billing/app/screen", { token: bil });
  const token = s.json.plans[0].apple.app_account_token;
  const forged = await buy(w, bil, "a.b.c");
  check("Apple: an unsigned purchase changes nothing", forged.status === 400 && w.client().plan === "consulting", forged.text);
  const signed = txn(token);
  const one = await buy(w, bil, signed);
  const two = await buy(w, bil, signed);
  const note = signJws({ notificationType: "SUBSCRIBED", notificationUUID: randomUUID(), version: "2.0", signedDate: Date.now() + 5, data: { environment: "Production", bundleId: BUNDLE, signedTransactionInfo: signed } }, chain);
  const send = () => w.W.handlePostAppleNotifications(new Request("https://apex-api.test/api/billing/apple-notifications", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "17.0.0.1" }, body: JSON.stringify({ signedPayload: note }) }), w.env, PIN);
  const n1 = await send(), n2 = await send();
  check("Apple: verified purchase, delivered twice by the app and twice by Apple: all answered", one.status === 200 && two.status === 200 && n1.status === 200 && n2.status === 200, one.text + two.text);
  check("Apple: Business System and turned on, staff told once", w.client().plan === "business_system" && !(await w.state()).off && w.alerts("consulting_converted") === 1 && w.d.one("SELECT source FROM billing_accounts WHERE client_id = ?", w.CID).source === "apple", JSON.stringify(w.client()));
}
{
  // A purchase made before staff turned it off is not a purchase of this offer.
  const w = await world(); await w.off();
  const bil = (await w.refusal()).json.billing_token;
  const s = await w.req("POST", "/api/billing/app/screen", { token: bil });
  await buy(w, bil, txn(s.json.plans[0].apple.app_account_token, { purchaseDate: Date.now() - 40 * DAY }));
  check("Apple: an older purchase converts nothing", w.client().plan === "consulting" && (await w.state()).source === "staff");
}

// ---- an Apple test account in live mode ----
{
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
}
{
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
}

// ---- a deleted business is never rebuilt; a test purchase that makes an account tells staff ----
{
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
}

// ---- failed paid sign ups ----
{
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
}

// ---- the web screen ----
{
  const src = readFileSync(new URL("../account-access.js", import.meta.url), "utf8");
  for (const [lang, line, go] of [["en", "Your consulting access is turned off. Your records stay with you.", "Subscribe"], ["pt", "O seu acesso de consultoria está desativado. Os seus registros continuam com você.", "Assinar"]]) {
    const p = loadPage([src], { apexIsNative: () => false });
    p.win.apexAccountOffShow({ code: "account_off", screen: "consulting_off", can_subscribe: true, billing_owner: true, billing_token: "bil_x", landing_url: "https://start.example.test/" }, { lang: lang });
    check("web screen " + lang + ": the line and the subscribe button", p.text().indexOf(line) !== -1 && p.buttons().some((b) => b.textContent === go), p.text());
  }
}
console.log = log;
console.log(process.exitCode ? "\nFAILED" : "\nAll turned off consulting checks passed");
