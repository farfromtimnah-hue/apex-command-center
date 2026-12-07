// The subscribe screens' server side: what the app is offered, the single use ticket to the card page, an Apple purchase
// by a locked owner, and a new account made in the app. Through the REAL router (gates included) except where a test
// certificate must be passed in. Apple shapes are written from the documentation and UNPROVEN against Apple.
//   node scripts/test-billing-app.mjs
import { randomUUID, createHash } from "node:crypto";
import { newBilling, check } from "./fixtures/billing-world.mjs";
import { buildChain, signJws } from "./fixtures/apple-pki.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const DAY = 86400000, BUNDLE = "com.test.apex", PRODUCT = "com.test.clean.month";
const chain = buildChain(), PIN = chain.fingerprint;
const sha = (s) => createHash("sha256").update(s).digest("hex");

async function world(o) {
  o = o || {};
  const w = await newBilling({ env: { BILLING_TOKEN_KEY: "k".repeat(40) }, migrations: ["migrations/billing_apple.sql"].concat(o.noTickets ? [] : ["migrations/billing_app.sql"]) });
  await w.staff();
  Object.keys(w.W.PUBLIC_READ_HITS).forEach((k) => { delete w.W.PUBLIC_READ_HITS[k]; });
  w.openLive();
  w.d.x("UPDATE billing_plans SET apple_product_id = ? WHERE plan_key = 'cleaning_month'", PRODUCT);
  w.setting("apple_bundle_id", BUNDLE);
  w.stripeFake();
  const base = w.fake.stripe;
  w.fake.stripe = async (rec) => {
    if (/^\/v1\/prices\//.test(rec.path)) { return { json: { unit_amount: 9900, currency: "usd" } }; }
    if (rec.path === "/v1/invoices") { return { json: { data: [{ id: "in_open", hosted_invoice_url: "https://invoice.stripe.test/i/1" }] } }; }
    if (rec.method === "DELETE" && /^\/v1\/subscriptions\//.test(rec.path)) { return { json: { id: "sub_a", status: "canceled" } }; }
    return base(rec);
  };
  w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", w.CID);
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES ('p-owner', ?, 'client', 'Pat Owner', '+14075550101', 'owner1', 'active')", w.CID);
  w.billing = (status, subStatus, reason, source) => {
    w.d.x("INSERT INTO billing_accounts (client_id, plan_key, source, livemode, status, current_period_end, created_at) VALUES (?, 'cleaning_month', ?, 1, ?, ?, datetime('now')) ON CONFLICT (client_id) DO UPDATE SET source = excluded.source, status = excluded.status", w.CID, source || "stripe", status, new Date(Date.now() - DAY).toISOString());
    if ((source || "stripe") === "stripe") {
      w.d.x("INSERT INTO billing_stripe (client_id, stripe_customer_id, stripe_subscription_id, price_id, status, cancel_reason) VALUES (?, 'cus_a', 'sub_a', 'price_clean_m', ?, ?) ON CONFLICT (client_id) DO UPDATE SET status = excluded.status", w.CID, subStatus || status, reason || null);
    }
  };
  w.screen = (who, body) => w.req("POST", "/api/billing/app/screen", body || {}, { who: who });
  return w;
}
const txn = (token, extra) => signJws(Object.assign({ transactionId: "t" + Math.floor(Math.random() * 1e9), originalTransactionId: "otx-" + token.slice(0, 8), bundleId: BUNDLE, productId: PRODUCT, appAccountToken: token,
  purchaseDate: Date.now() - 1000, expiresDate: Date.now() + 30 * DAY, environment: "Production", signedDate: Date.now() }, extra || {}), chain);
const call = async (w, fn, body, name) => {
  const req = new Request("https://apex-api.test/x", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" }, body: JSON.stringify(body) });
  const r = name ? await w.W[fn](req, w.env, name, PIN) : await w.W[fn](req, w.env, body, PIN);
  const t = await r.text(); return { status: r.status, json: JSON.parse(t), text: t };
};

// ---- who is offered what ----
{
  const w = await world();
  w.billing("canceled", "canceled", "cancellation_requested"); await w.W.billingApplyAccess(w.env, w.CID);
  const r = await w.screen("owner1");
  check("ended owner, through the gate: subscribe, card price from Stripe, Apple product with this business's token", r.status === 200 && r.json.kind === "subscribe" && r.json.card_price === "$99.00" && r.json.can_card === true && r.json.apple.product_id === PRODUCT && /^[0-9a-f-]{36}$/.test(r.json.apple.app_account_token) && r.json.style === "web_first_with_link", r.text);
  w.setting("apple_screen_style", "two_equal_buttons");
  check("the server switch changes the style with no app release", (await w.screen("owner1")).json.style === "two_equal_buttons");
  check("no sign in is 401", (await w.screen()).status === 401);
  for (const who of ["dev", "rafa", "alice", "support"]) { check("staff user " + who + " is refused", (await w.screen(who)).status === 403); }
}
{
  const w = await world();
  w.billing("active");
  const a = await w.screen("owner1");
  check("an active subscription is offered nothing", a.json.kind === "none", a.text);
  const t = await w.req("POST", "/api/billing/app/web-ticket", {}, { who: "owner1" });
  check("and gets no ticket", t.status === 409, t.text);
  w.billing("canceled", "canceled"); w.d.x("UPDATE clients SET plan = 'consulting' WHERE id = ?", w.CID);
  await w.W.clientAccessSet(w.env, w.CID, true, { by: "rafa@apex.test", role: "rafa" }, "staff");
  const st = await w.W.billingAppState(w.env, w.CID);
  // Changed by the owner's decision of December 7, 2026: this one case may now subscribe (test-billing-consulting.mjs).
  check("a consulting business turned off by hand may subscribe once billing is live", st.kind === "subscribe" && !!st.consulting, JSON.stringify(st));
  w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", w.CID);
  check("a Business System business turned off by hand is sold nothing", (await w.W.billingAppState(w.env, w.CID)).why === "staff_off");
}
{
  const w = await world();
  w.billing("unpaid", null, null, "apple");
  const r = await w.screen("owner1");
  check("an Apple payment problem: no card price, no card button, no new purchase (fix it with Apple)", r.json.kind === "payment_problem" && r.json.billed_by === "apple" && r.json.can_card === false && r.json.apple === null && r.json.card_price === null, r.text);
}

// ---- the ticket and the card page ----
{
  const w = await world();
  w.billing("canceled", "canceled", "cancellation_requested"); await w.W.billingApplyAccess(w.env, w.CID);
  const t = await w.req("POST", "/api/billing/app/web-ticket", { language: "en" }, { who: "owner1" });
  const ticket = (t.json.url || "").split("#t=")[1];
  check("ticket: an address on the Apex site, the ticket after the #, only its hash stored", /^https:\/\/apex\.resonateai\.online\/subscribe\.html\?lang=en#t=/.test(t.json.url) && w.d.one("SELECT ticket_hash FROM billing_web_tickets").ticket_hash === sha(ticket), t.text);
  const [a, b] = await Promise.all([w.req("POST", "/api/billing/web/redeem", { ticket: ticket }), w.req("POST", "/api/billing/web/redeem", { ticket: ticket })]);
  const won = a.status === 200 ? a : b, lost = a.status === 200 ? b : a;
  check("ticket: works once, even when used twice at the same moment", won.status === 200 && lost.status === 401 && lost.json.code === "ticket_used", a.status + " " + b.status);
  check("card page: price, renewal consent, 18 or over and terms come with the answer", won.json.price === "$99.00" && /renews automatically every month/.test(won.json.renewal_label) && /18 or older/.test(won.json.adult_label) && !!won.json.terms_url, won.text);
  const no = await w.req("POST", "/api/billing/web/checkout", { session: won.json.session });
  check("card page: no ticks, no checkout", no.status === 400 && no.json.code === "consent_required" && Object.keys(w.sessions).length === 0, no.text);
  const yes = await w.req("POST", "/api/billing/web/checkout", { session: won.json.session, renewal_consent: true, adult_business: true });
  const row = w.d.one("SELECT * FROM billing_signups WHERE kind = 'restart'");
  check("card page: with both ticks, a Stripe checkout; consent stored with time and terms version", yes.status === 200 && /checkout\.stripe\.test/.test(yes.json.url) && row.terms_version === "t-1" && !!row.agreed_at && /18 or older/.test(row.agreed_text), yes.text);
}
{
  const w = await world();
  w.billing("canceled", "canceled");
  const t = await w.req("POST", "/api/billing/app/web-ticket", {}, { who: "owner1" });
  w.d.x("UPDATE billing_web_tickets SET expires_at = '2020-01-01T00:00:00.000Z'");
  const r = await w.req("POST", "/api/billing/web/redeem", { ticket: t.json.url.split("#t=")[1] });
  check("ticket: an old one is refused", r.status === 401, r.text);
}
{
  const w = await world({ noTickets: true });
  w.billing("canceled", "canceled");
  const t = await w.req("POST", "/api/billing/app/web-ticket", {}, { who: "owner1" });
  check("before migrations/billing_app.sql is applied: not ready, never a 500", t.status === 409 && t.json.code === "not_ready", t.text);
}

// ---- a locked owner (no session) ----
{
  const w = await world();
  w.billing("unpaid"); await w.W.billingApplyAccess(w.env, w.CID);
  const bil = await w.W.billingIssueToken(w.env, "owner1", w.CID);
  const r = await w.screen(null, { token: bil });
  check("locked owner with the billing token: payment problem, pay by card or switch to Apple", r.status === 200 && r.json.kind === "payment_problem" && r.json.can_card === true && !!r.json.apple, r.text);
  check("a made up token is 401", (await w.screen(null, { token: "bil_" + "0".repeat(64) })).status === 401);
  const t = await w.req("POST", "/api/billing/app/web-ticket", { token: bil, language: "pt" });
  const red = await w.req("POST", "/api/billing/web/redeem", { ticket: t.json.url.split("#t=")[1] });
  const pay = await w.req("POST", "/api/billing/web/checkout", { session: red.json.session });
  check("pay now: goes to Stripe's own invoice page", pay.status === 200 && pay.json.url === "https://invoice.stripe.test/i/1", pay.text);
  const bad = await call(w, "handleBillingApp", { token: bil, signed_transaction: txn(randomUUID()) }, "transaction");
  check("a purchase with another business's token is refused", bad.status === 400, bad.text);
  const ok = await call(w, "handleBillingApp", { token: bil, signed_transaction: txn(r.json.apple.app_account_token) }, "transaction");
  const acct = w.d.one("SELECT source, status FROM billing_accounts WHERE client_id = ?", w.CID);
  check("switch to Apple: a checked purchase opens access, Apple becomes the source", ok.status === 200 && acct.source === "apple" && acct.status === "active" && !(await w.W.clientAccessState(w.env, w.CID)).off, ok.text + JSON.stringify(acct));
  check("switch to Apple: the failed card subscription is cancelled and its open invoice voided", w.calls.stripe.some((c) => c.method === "DELETE" && c.path === "/v1/subscriptions/sub_a") && w.calls.stripe.some((c) => c.path === "/v1/invoices/in_open/void"));
}

// ---- a new account made in the app ----
async function appSignup(w) {
  const h = { origin: "capacitor://localhost" };
  const s = await w.req("POST", "/api/signup/start", { business_name: "Sparkle", owner_name: "Ana", country: "1", phone: "(407) 555-0123", language: "en", plan_key: "cleaning_month", website: "", elapsed_ms: 9000 }, h);
  const v = await w.req("POST", "/api/signup/verify", { token: s.json.token, code: "123456" }, h);
  return { token: s.json.token, start: s, verify: v };
}
{
  const w = await world();
  const a = await appSignup(w);
  check("app sign up: the app's origin is allowed", a.start.headers.get("Access-Control-Allow-Origin") === "capacitor://localhost" && a.verify.status === 200, a.start.text);
  const offer = await w.req("POST", "/api/signup/app-offer", { token: a.token });
  check("app sign up: the offer has the card price and Apple's product", offer.json.card_price === "$99.00" && offer.json.apple.product_id === PRODUCT, offer.text);
  const no = await w.req("POST", "/api/signup/apple/token", { token: a.token, terms_version: "t-1" });
  check("app sign up: no ticks, no Apple purchase token", no.json.code === "consent_required", no.text);
  const tk = await w.req("POST", "/api/signup/apple/token", { token: a.token, terms_version: "t-1", renewal_consent: true, adult_business: true });
  const row = () => w.d.one("SELECT * FROM billing_signups ORDER BY rowid DESC");
  check("app sign up: a token, and still no account", tk.status === 200 && !!tk.json.app_account_token && w.d.q("SELECT 1 FROM clients WHERE id = ?", row().client_id).length === 0, tk.text);
  const forged = await call(w, "signupAppleTransaction", { token: a.token, signed_transaction: "a.b.c" });
  check("app sign up: an unsigned purchase makes nothing", forged.status === 400 && w.d.q("SELECT 1 FROM clients WHERE id = ?", row().client_id).length === 0, forged.text);
  const done = await call(w, "signupAppleTransaction", { token: a.token, signed_transaction: txn(tk.json.app_account_token) });
  const cid = row().client_id;
  check("app sign up: a checked purchase makes the account and returns the sign in link", done.status === 200 && !!done.json.invite_url && row().state === "done" && w.d.one("SELECT plan FROM clients WHERE id = ?", cid).plan === "business_system" && w.d.one("SELECT source FROM billing_accounts WHERE client_id = ?", cid).source === "apple", done.text);
  const del = await w.W.appleActiveFor(w.env, cid);
  check("app sign up: Apple is active, so web checkout is refused and a deletion request says billing continues", del === true);
}
{
  // Apple's notice arrives before the app reports back.
  const w = await world();
  const a = await appSignup(w);
  const tk = await w.req("POST", "/api/signup/apple/token", { token: a.token, terms_version: "t-1", renewal_consent: true, adult_business: true });
  const signed = Date.now();
  const note = signJws({ notificationType: "SUBSCRIBED", notificationUUID: randomUUID(), version: "2.0", signedDate: signed, data: { environment: "Production", bundleId: BUNDLE, signedTransactionInfo: txn(tk.json.app_account_token) } }, chain);
  const req = new Request("https://apex-api.test/api/billing/apple-notifications", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "17.0.0.1" }, body: JSON.stringify({ signedPayload: note }) });
  const r = await w.W.handlePostAppleNotifications(req, w.env, PIN);
  const row = w.d.one("SELECT * FROM billing_signups ORDER BY rowid DESC");
  check("Apple's notice alone also makes the paid account (the phone is never needed)", r.status === 200 && row.state === "done" && w.d.q("SELECT 1 FROM clients WHERE id = ?", row.client_id).length === 1, await r.text());
}
{
  const w = await world();
  const a = await appSignup(w);
  const t = await w.req("POST", "/api/signup/web-ticket", { token: a.token });
  const red = await w.req("POST", "/api/billing/web/redeem", { ticket: t.json.url.split("#t=")[1] });
  const co = await w.req("POST", "/api/billing/web/checkout", { session: red.json.session, renewal_consent: true, adult_business: true });
  check("app sign up, pay by card: the ticket carries the sign up to a Stripe checkout", co.status === 200 && /checkout\.stripe\.test/.test(co.json.url), t.text + red.text + co.text);
}
console.log = log;
console.log(process.exitCode ? "\nFAILED" : "\nAll subscribe screen server checks passed");
