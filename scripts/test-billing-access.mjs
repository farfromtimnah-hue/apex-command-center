// Phase S5: billing drives the access switch. The REAL Worker through its default export fetch,
// in memory, with a fake Stripe and a fake Stytch. Nothing real is called or sent.
//
//   node scripts/test-billing-access.mjs
import { createHmac } from "node:crypto";
import { newBilling, check, sha } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};

const DAY = 86400000;
const iso = (offsetDays) => new Date(Date.now() + offsetDays * DAY).toISOString();
const KEY = "billing-token-key-for-tests-0123456789";
const INVITE = "I".repeat(43);

async function world(o) {
  o = o || {};
  const w = await newBilling({ noSTwo: o.noSTwo, env: Object.assign({ DOC_PDF_SECRET: "doc-secret-1234567890", BILLING_TOKEN_KEY: KEY }, o.env || {}) });
  await w.staff();
  Object.keys(w.W.PUBLIC_READ_HITS).forEach(function (k) { delete w.W.PUBLIC_READ_HITS[k]; });
  w.openSandbox();
  w.setting("portal_config_cleaning_sandbox", "bpc_test_clean");
  if (o.grace !== null) { w.setting("grace_days", o.grace === undefined ? "7" : o.grace); }
  w.d.x("UPDATE clients SET plan = ? WHERE id = ?", o.plan || "business_system", w.CID);
  w.d.x("INSERT INTO clients (id, name, plan, status) VALUES ('client-2', 'Other Business', 'business_system', 'active')");
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES ('p-owner', ?, 'client', 'Pat Owner', '+14075550101', 'owner1', 'active')", w.CID);
  for (const l of [["partner1", "partner"], ["money1", "staff_finance"], ["staff1", "staff"]]) {
    w.d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (?, ?, 'x', 0, ?, ?)", l[0], w.CID, l[1], l[0]);
    w.tokens[l[0]] = "capt_" + sha("tok-" + l[0]).slice(0, 40);
    w.d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, ?, ?, ?)", sha(w.tokens[l[0]]), w.CID, l[0], iso(1));
  }
  w.d.x("INSERT INTO users (email, role, client_id) VALUES ('boss@gmail.test', 'client', ?)", w.CID);
  w.tokens.google = await w.google.token("boss@gmail.test", Math.floor(Date.now() / 1000) - 600);
  w.acct = function (f) {
    const a = Object.assign({ plan_key: "cleaning_month", source: "stripe", livemode: 0, status: "active", past_due_since: null, cancel_at: null, override: null, override_until: null }, f || {});
    w.d.x("DELETE FROM billing_accounts WHERE client_id = ?", w.CID);
    w.d.x("INSERT INTO billing_accounts (client_id, plan_key, source, livemode, status, past_due_since, cancel_at, current_period_end, override, override_by, override_until, override_note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'rafa@apex.test', ?, 'n', datetime('now'))",
      w.CID, a.plan_key, a.source, a.livemode, a.status, a.past_due_since, a.cancel_at, iso(20), a.override, a.override_until);
    w.d.x("DELETE FROM billing_stripe WHERE client_id = ?", w.CID);
    w.d.x("INSERT INTO billing_stripe (client_id, stripe_customer_id, stripe_subscription_id, price_id, status) VALUES (?, 'cus_1', 'sub_1', 'price_clean_m', ?)", w.CID, a.status);
  };
  w.sw = () => w.d.one("SELECT * FROM client_access_off WHERE client_id = ?", w.CID);
  w.hist = () => w.d.q("SELECT action, source, by FROM client_access_history WHERE client_id = ? ORDER BY at, rowid", w.CID);
  w.apply = () => w.W.billingApplyAccess(w.env, w.CID);
  w.stripeOk = () => {
    w.fake.stripe = async (rec) => {
      if (rec.path === "/v1/billing_portal/sessions") { return { json: { id: "bps_1", url: "https://billing.stripe.test/p/s1", flow: rec.params.get("flow_data[type]") } }; }
      if (rec.path === "/v1/invoices") { return { json: { data: [{ id: "in_1", hosted_invoice_url: "https://invoice.stripe.test/i/in_1" }] } }; }
      return { json: {} };
    };
  };
  w.stripeOk();
  return w;
}
const off = (w) => { const s = w.sw(); return s ? s.source : null; };

// ---- the wanted state for every status ----
{
  const cases = [
    ["active", {}, null, "on"], ["trialing", { status: "trialing" }, null, "on"],
    ["past_due inside the grace", { status: "past_due", past_due_since: iso(-3) }, null, "on"],
    ["past_due past the grace", { status: "past_due", past_due_since: iso(-8) }, "billing", "off"],
    ["unpaid", { status: "unpaid", past_due_since: iso(-1) }, "billing", "off"], ["paused", { status: "paused" }, "billing", "off"],
    ["incomplete_expired", { status: "incomplete_expired" }, "billing", "off"], ["canceled", { status: "canceled" }, "billing", "off"]
  ];
  for (const [name, f, want] of cases) {
    const w = await world(); w.acct(f); await w.apply();
    check("state: " + name + " -> " + (want ? "off with source billing" : "stays on"), off(w) === want, String(off(w)));
  }
  const w = await world({ grace: null }); w.acct({ status: "past_due", past_due_since: iso(-400) }); await w.apply();
  check("state: grace_days empty never turns a past_due business off", off(w) === null);
  const w2 = await world({ grace: "" }); w2.acct({ status: "past_due", past_due_since: iso(-400) }); await w2.apply();
  check("state: grace_days blank never turns a past_due business off", off(w2) === null);
  const w3 = await world(); w3.acct({ status: "incomplete" }); await w3.apply();
  check("state: incomplete leaves an on business alone", off(w3) === null);
  await w3.W.clientAccessSet(w3.env, w3.CID, true, { by: "billing", role: "billing" }, "billing");
  await w3.apply();
  check("state: incomplete leaves an off (billing) business alone", off(w3) === "billing");
  const w4 = await world({ plan: "consulting" }); w4.acct({ status: "canceled" }); await w4.apply();
  check("state: a consulting business is never touched", off(w4) === null && w4.hist().length === 0);
  const w5 = await world(); await w5.apply();
  check("state: no billing row, nothing happens", off(w5) === null && w5.hist().length === 0);
  const w6 = await world(); w6.acct({ status: "canceled" }); await w6.apply(); await w6.apply();
  check("state: running twice writes one history row", w6.hist().length === 1 && w6.hist()[0].action === "off" && w6.hist()[0].source === "billing", JSON.stringify(w6.hist()));
}

// ---- recovery turns on, only a billing off ----
{
  const w = await world(); w.acct({ status: "canceled" }); await w.apply();
  w.d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES ('x1', ?, 'owner1', ?)", w.CID, iso(1));
  w.acct({ status: "active" }); await w.apply();
  check("recovery: active again turns a billing off back on", off(w) === null && w.hist().map((h) => h.action).join() === "off,on" && w.hist()[1].source === "billing" && w.hist()[1].by === "billing", JSON.stringify(w.hist()));
  check("recovery: turning on ends old sessions, like the staff turn on", w.d.q("SELECT 1 FROM client_auth_tokens WHERE client_id = ?", w.CID).length === 0);
  const before = w.hist().length;
  await w.apply();
  check("recovery: an already on business writes and skips nothing", w.hist().length === before);
  const o = await world(); o.acct({ status: "active" });
  await o.W.clientAccessSet(o.env, o.CID, true, { by: "dev@apex.test", role: "developer" }, "staff");
  await o.apply();
  check("recovery: a staff off is never turned on by billing", off(o) === "staff");
}

// ---- staff and billing together ----
{
  const w = await world(); w.acct({ status: "canceled" }); await w.apply();
  await w.W.clientAccessSet(w.env, w.CID, true, { by: "rafa@apex.test", role: "rafa" }, "staff");
  check("staff off over a billing off: the row becomes source staff, history written", off(w) === "staff" && w.hist().map((h) => h.action + ":" + h.source).join() === "off:billing,off:staff", JSON.stringify(w.hist()));
  w.acct({ status: "active" }); await w.apply();
  check("staff off during a billing off stays off after the payment", off(w) === "staff");
  const w2 = await world(); w2.acct({ status: "unpaid", past_due_since: iso(-1) }); await w2.apply();
  await w2.W.clientAccessSet(w2.env, w2.CID, true, { by: "billing", role: "billing" }, "billing");
  check("a billing off over a billing off writes nothing more", w2.hist().length === 1);
}
{
  const w = await world(); w.acct({ status: "unpaid", past_due_since: iso(-1) }); await w.apply();
  await w.W.clientAccessSet(w.env, w.CID, false, { by: "rafa@apex.test", role: "rafa" }, "staff");
  const a = w.d.one("SELECT staff_on_at FROM billing_accounts WHERE client_id = ?", w.CID);
  check("staff on: the row is removed and staff_on_at is set in the same batch", off(w) === null && a.staff_on_at, JSON.stringify(a));
  await w.apply();
  check("staff on during a failure is not locked again", off(w) === null);
  w.d.x("UPDATE billing_accounts SET status = 'past_due', past_due_since = ? WHERE client_id = ?", iso(-30), w.CID);
  await w.apply();
  check("staff on: a past_due long past the grace does not shut it off", off(w) === null);
  // Security pass 2026-12-08: the staff turn on covers THIS failure, not every later one.
  {
    const r = await world(); r.acct({ status: "unpaid", past_due_since: iso(-1) }); await r.apply();
    await r.W.clientAccessSet(r.env, r.CID, false, { by: "rafa@apex.test", role: "rafa" }, "staff");
    r.d.x("UPDATE billing_accounts SET status = 'past_due', past_due_since = ? WHERE client_id = ?", iso(-3), r.CID); await r.apply();
    check("staff on: still held while the payment is late (inside the grace)", !!r.d.one("SELECT staff_on_at FROM billing_accounts WHERE client_id = ?", r.CID).staff_on_at && off(r) === null);
    r.d.x("UPDATE billing_accounts SET status = 'active', past_due_since = NULL WHERE client_id = ?", r.CID); await r.apply();
    check("the business pays again: the staff turn on has done its job and is cleared", r.d.one("SELECT staff_on_at FROM billing_accounts WHERE client_id = ?", r.CID).staff_on_at === null && off(r) === null);
    r.d.x("UPDATE billing_accounts SET status = 'unpaid', past_due_since = ? WHERE client_id = ?", iso(-30), r.CID); await r.apply();
    check("ATTACK months later the same business stops paying: it is locked like anyone else" + (off(r) === "billing" ? " (held)" : " (BROKE IN)"), off(r) === "billing", String(off(r)));
  }
  await w.W.clientAccessSet(w.env, w.CID, true, { by: "rafa@apex.test", role: "rafa" }, "staff");
  check("a staff turn off clears staff_on_at", w.d.one("SELECT staff_on_at FROM billing_accounts WHERE client_id = ?", w.CID).staff_on_at === null && off(w) === "staff");
  const none = await world(); none.acct({}); await none.W.clientAccessSet(none.env, none.CID, false, { by: "rafa@apex.test", role: "rafa" }, "staff");
  check("staff on for a business that was already on does not set staff_on_at", none.d.one("SELECT staff_on_at FROM billing_accounts WHERE client_id = ?", none.CID).staff_on_at === null);
}
{
  // An owner requested cancel clears staff_on_at.
  const w = await world(); w.acct({ status: "active" });
  w.d.x("UPDATE billing_accounts SET staff_on_at = ? WHERE client_id = ?", iso(-1), w.CID);
  w.subs = { sub_1: { id: "sub_1", object: "subscription", livemode: false, customer: "cus_1", status: "active", cancel_at: null, cancel_at_period_end: true, metadata: {}, cancellation_details: { reason: "cancellation_requested" }, payment_settings: { save_default_payment_method: "on_subscription" }, items: { data: [{ price: { id: "price_clean_m" }, current_period_end: Math.floor(Date.now() / 1000) + 86400 * 20 }] } } };
  w.fake.stripe = async (rec) => (/^\/v1\/subscriptions\/sub_1$/.test(rec.path) && rec.method === "GET" ? { json: w.subs.sub_1 } : { json: {} });
  await w.W.billingSync(w.env, "sub_1", 0);
  check("an owner requested cancel clears staff_on_at", w.d.one("SELECT staff_on_at FROM billing_accounts WHERE client_id = ?", w.CID).staff_on_at === null);
}

// ---- overrides ----
{
  const w = await world(); w.acct({ status: "active", override: "lock", override_until: iso(5) }); await w.apply();
  check("override lock: off with source billing even when active", off(w) === "billing");
  w.acct({ status: "active", override: "lock", override_until: iso(-1) }); await w.apply();
  check("override lock, expired: recomputed, back on", off(w) === null);
  const c = await world(); c.acct({ status: "canceled" }); await c.apply();
  c.acct({ status: "canceled", override: "comp", override_until: iso(5) }); await c.apply();
  check("override comp turns a billing off back on", off(c) === null);
  c.acct({ status: "canceled", override: "comp", override_until: iso(-1) }); await c.apply();
  check("override comp, expired: recomputed, off again", off(c) === "billing");
  const s = await world(); s.acct({ status: "canceled" });
  await s.W.clientAccessSet(s.env, s.CID, true, { by: "rafa@apex.test", role: "rafa" }, "staff");
  s.acct({ status: "canceled", override: "comp" }); await s.apply();
  check("override comp never turns a staff off back on", off(s) === "staff");
  const e = await world(); e.acct({ status: "canceled" }); await e.apply();
  e.d.x("UPDATE client_access_off SET source = 'ended' WHERE client_id = ?", e.CID);
  e.acct({ status: "canceled", override: "comp" }); await e.apply();
  check("override comp never turns an ended off back on (S6 state)", off(e) === "ended");
  const n = await world({ plan: "business_system" });
  const r = await n.req("POST", "/api/billing/admin/override", { client_id: n.CID, override: "lock", note: "x" }, { who: "rafa" });
  check("override change by staff applies at once (no subscription: a row is made, source none)", r.status === 200 && off(n) === "billing" && n.d.one("SELECT source, livemode FROM billing_accounts WHERE client_id = ?", n.CID).source === "none", r.text);
  const r2 = await n.req("POST", "/api/billing/admin/override", { client_id: n.CID, override: null }, { who: "rafa" });
  check("clearing the override turns a billing off back on", r2.status === 200 && off(n) === null);
  const nn = await world(); nn.acct({ source: "none", status: null });
  await nn.W.clientAccessSet(nn.env, nn.CID, true, { by: "billing", role: "billing" }, "billing");
  await nn.apply();
  check("source none with no override: a billing off is turned on", off(nn) === null);
  const ns = await world(); ns.acct({ source: "none", status: null });
  await ns.W.clientAccessSet(ns.env, ns.CID, true, { by: "dev@apex.test", role: "developer" }, "staff"); await ns.apply();
  check("source none with no override: a staff off is left alone", off(ns) === "staff");
}

// ---- the tick: grace expiry and override expiry with no Stripe event ----
{
  const w = await world(); w.acct({ status: "past_due", past_due_since: iso(-8) });
  w.d.x("INSERT INTO client_access_off (client_id, off_at, off_by, off_by_role, source) SELECT 'client-2', datetime('now'), 'x', 'x', 'staff' WHERE 0");
  w.d.x("INSERT INTO billing_accounts (client_id, plan_key, source, livemode, status, past_due_since, created_at) VALUES ('client-2', 'cleaning_month', 'stripe', 0, 'past_due', ?, datetime('now'))", iso(-2));
  await w.W.billingTick(w.env, new Date());
  check("tick: a past_due business past the grace is turned off with no Stripe event", off(w) === "billing" && w.d.q("SELECT * FROM billing_events").length === 0, String(off(w)));
  check("tick: another business inside its grace is untouched", w.d.one("SELECT 1 x FROM client_access_off WHERE client_id = 'client-2'") === null);
  const o = await world(); o.acct({ status: "active", override: "lock", override_until: iso(5) }); await o.apply();
  o.d.x("UPDATE billing_accounts SET override_until = ? WHERE client_id = ?", iso(-1), o.CID);
  await o.W.billingTick(o.env, new Date());
  check("tick: an override past its date is recomputed (a lock ends, access returns)", off(o) === null);
  const g = await world({ grace: null }); g.acct({ status: "past_due", past_due_since: iso(-400) });
  await g.W.billingTick(g.env, new Date());
  check("tick: with no grace_days nobody is shut off for past_due", off(g) === null);
}
{
  // The sync (not only the tick) drives it.
  const w = await world();
  w.d.x("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, phone_e164, created_at) VALUES ('sg_1', 'signup', ?, 'p1', 0, 'done', 'cleaning_month', '+14075550999', datetime('now'))", w.CID);
  w.subs = { sub_1: { id: "sub_1", object: "subscription", livemode: false, customer: "cus_1", status: "canceled", cancel_at: null, cancel_at_period_end: false, metadata: { signup_id: "sg_1" }, cancellation_details: null, payment_settings: { save_default_payment_method: "on_subscription" }, items: { data: [{ price: { id: "price_clean_m" }, current_period_end: Math.floor(Date.now() / 1000) + 86400 * 20 }] } } };
  w.fake.stripe = async (rec) => (/^\/v1\/subscriptions\/sub_1$/.test(rec.path) && rec.method === "GET" ? { json: w.subs.sub_1 } : { json: {} });
  await w.W.billingSync(w.env, "sub_1", 0);
  check("sync: a canceled subscription turns access off with source billing", off(w) === "billing");
  w.subs.sub_1.status = "active"; w.subs.sub_1.items.data[0].price.id = "price_clean_m";
  w.d.x("DELETE FROM billing_stripe WHERE client_id = ?", w.CID);
  w.d.x("INSERT INTO billing_stripe (client_id, stripe_customer_id, stripe_subscription_id, price_id, status) VALUES (?, 'cus_1', 'sub_1', 'price_clean_m', 'canceled')", w.CID);
  await w.W.billingSync(w.env, "sub_1", 0);
  check("sync: a payment (active again) turns access back on", off(w) === null && w.hist().map((h) => h.action).join() === "off,on");
}

// ---- the refusal, every login type ----
{
  const w = await world(); w.acct({ status: "unpaid", past_due_since: iso(-1) }); await w.apply();
  const owner = await w.req("GET", "/api/role", undefined, { who: "owner1" });
  const j = owner.json || {};
  check("refusal: the owner gets screen billing, code account_off, status 403, kind payment", owner.status === 403 && j.code === "account_off" && j.screen === "billing" && j.source === "billing" && j.billing_kind === "payment" && j.billing_owner === true, owner.text);
  check("refusal: the owner carries a billing token (bil_ plus 64 hex)", /^bil_[a-f0-9]{64}$/.test(j.billing_token || ""), j.billing_token);
  const again = await w.req("GET", "/api/role", undefined, { who: "owner1" });
  check("refusal: a burst of refused requests gets the same token", again.json.billing_token === j.billing_token);
  const slot = Math.floor(Date.now() / 900000);
  const expect = "bil_" + createHmac("sha256", KEY).update("owner1|" + w.CID + "|" + slot).digest("hex");
  check("refusal: the token is the HMAC of login key, client id and the 15 minute slot", j.billing_token === expect || j.billing_token === "bil_" + createHmac("sha256", KEY).update("owner1|" + w.CID + "|" + (slot - 1)).digest("hex"), j.billing_token);
  const row = w.d.one("SELECT * FROM billing_tokens WHERE token_hash = ?", sha(j.billing_token));
  check("refusal: only the hash is stored, with the client, the login key and an end of the following slot",
    row && row.client_id === w.CID && row.login_key === "owner1" && w.d.q("SELECT * FROM billing_tokens").length === 1 && !JSON.stringify(w.d.q("SELECT * FROM billing_tokens")).includes(j.billing_token) &&
    Date.parse(row.expires_at) > Date.now() + 15 * 60000 - 1000 && Date.parse(row.expires_at) <= Date.now() + 30 * 60000 + 1000, JSON.stringify(row));
  const g = await w.req("GET", "/api/role", undefined, { who: "google" });
  check("refusal: a Google owner gets the billing screen and a token", g.status === 403 && g.json.screen === "billing" && g.json.billing_owner === true && /^bil_/.test(g.json.billing_token || ""), g.text);
  for (const who of ["partner1", "money1", "staff1", "seller-sam"]) {
    const r = await w.req("GET", "/api/role", undefined, { who: who });
    check("refusal: " + who + " gets the billing screen with no token and not the owner flag", r.status === 403 && r.json.screen === "billing" && r.json.billing_owner === false && !r.json.billing_token, r.text);
  }
  const other = await w.req("GET", "/api/role", undefined, { who: "owner1" });
  check("refusal: a deletion token is still given to the owner", /^adt_/.test(other.json.delete_token || "") && other.json.deletion_owner === true);
  const nk = await world({ env: { BILLING_TOKEN_KEY: "" } }); nk.acct({ status: "unpaid", past_due_since: iso(-1) }); await nk.apply();
  const nr = await nk.req("GET", "/api/role", undefined, { who: "owner1" });
  check("refusal: with BILLING_TOKEN_KEY missing the owner gets the screen and no token", nr.status === 403 && nr.json.screen === "billing" && !nr.json.billing_token && nk.d.q("SELECT * FROM billing_tokens").length === 0, nr.text);
  const ca = await world(); ca.acct({ status: "canceled" }); await ca.apply();
  const cr = await ca.req("GET", "/api/role", undefined, { who: "owner1" });
  check("refusal: a canceled business is kind ended", cr.json.billing_kind === "ended", cr.text);
  const st = await world(); st.acct({ status: "unpaid", past_due_since: iso(-1) }); await st.apply();
  await st.W.clientAccessSet(st.env, st.CID, true, { by: "rafa@apex.test", role: "rafa" }, "staff");
  const sr = await st.req("GET", "/api/role", undefined, { who: "owner1" });
  check("refusal: a staff off still gets the old screen, not the billing one", sr.status === 403 && sr.json.screen === "bs_off" && !sr.json.billing_token, sr.text);
  const oth = await world(); oth.acct({ status: "unpaid", past_due_since: iso(-1) }); await oth.apply();
  oth.d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role) VALUES ('owner2', 'client-2', 'x', 0, 'client')");
  oth.tokens.owner2 = "capt_" + sha("tok-owner2").slice(0, 40);
  oth.d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, 'client-2', 'owner2', ?)", sha(oth.tokens.owner2), iso(1));
  const o2 = await oth.req("GET", "/api/role", undefined, { who: "owner2" });
  check("other businesses are unaffected", o2.status === 200);
}

// ---- the public locked routes ----
async function locked() {
  const w = await world(); w.acct({ status: "unpaid", past_due_since: iso(-1) }); await w.apply();
  const r = await w.req("GET", "/api/role", undefined, { who: "owner1" });
  w.tok = r.json.billing_token;
  w.post = (route, body, o) => w.req("POST", "/api/billing/locked/" + route, body === undefined ? { token: w.tok } : body, o);
  return w;
}
{
  const w = await locked();
  const s = await w.post("status");
  check("locked status: still locked says so, no sign in needed", s.status === 200 && s.json.on === false && s.json.kind === "payment", s.text);
  const inv = await w.post("invoice");
  const rec = w.calls.stripe.filter((c) => c.path === "/v1/invoices")[0];
  check("locked invoice: a fresh hosted invoice address is fetched at the click, for the token's client only", inv.status === 200 && inv.json.url === "https://invoice.stripe.test/i/in_1" && rec && rec.params.get("subscription") === "sub_1" && rec.params.get("status") === "open", inv.text);
  const card = await w.post("card");
  const crec = w.calls.stripe.filter((c) => c.path === "/v1/billing_portal/sessions").pop();
  check("locked card: a payment method update session with the trade's configuration", card.status === 200 && card.json.url === "https://billing.stripe.test/p/s1" && crec.params.get("flow_data[type]") === "payment_method_update" && crec.params.get("configuration") === "bpc_test_clean" && crec.params.get("customer") === "cus_1", card.text);
  const can = await w.post("cancel");
  const nrec = w.calls.stripe.filter((c) => c.path === "/v1/billing_portal/sessions").pop();
  check("locked cancel: the cancel flow, recorded as a click", can.status === 200 && can.json.url && nrec.params.get("flow_data[type]") === "subscription_cancel" && w.d.q("SELECT * FROM billing_cancel_intents WHERE client_id = ?", w.CID).length === 1, can.text);
  const withBearer = await w.post("status", undefined, { who: "owner1" });
  check("locked routes ignore an Authorization header (the token is the key)", withBearer.status === 200);
  Object.keys(w.W.PUBLIC_READ_HITS).forEach(function (k) { delete w.W.PUBLIC_READ_HITS[k]; });
  w.acct({ status: "active" }); await w.apply();
  const on = await w.post("status");
  check("locked status: after payment it says on (sign in again)", on.status === 200 && on.json.on === true, on.text);
  const stripeCalls = w.calls.stripe.length;
  const noInv = await w.post("invoice"), noCard = await w.post("card"), noCancel = await w.post("cancel");
  check("locked invoice, card and cancel: nothing to do once access is on (409)", [noInv, noCard, noCancel].every((r) => r.status === 409 && r.json.code === "not_locked") && w.calls.stripe.length === stripeCalls, [noInv, noCard, noCancel].map((r) => r.status).join());
}
{
  const w = await locked();
  const checks = [];
  for (const route of ["status", "invoice", "card", "cancel"]) {
    const none = await w.post(route, { token: "bil_" + "0".repeat(64) });
    const bad = [await w.post(route, {}), await w.post(route, { token: 5 }), await w.post(route, { token: "nope" }), await w.post(route, { token: w.tok, client_id: "client-2" }), await w.post(route, "{not json")];
    const expired = (() => { w.d.x("UPDATE billing_tokens SET expires_at = ?", iso(-1)); return null; })();
    const ex = await w.post(route);
    w.d.x("UPDATE billing_tokens SET expires_at = ?", iso(1));
    check("locked " + route + ": unknown token 401, expired token 401, bad input 400", none.status === 401 && ex.status === 401 && bad.every((b) => b.status === 400), none.status + " " + ex.status + " " + bad.map((b) => b.status).join());
  }
  let limited = null;
  for (let i = 0; i < 12 && !limited; i++) { const r = await w.post("status"); if (r.status === 429) { limited = r; } }
  check("locked routes: too many calls with one token is 429", !!limited);
  const ipw = await locked();
  let ipl = null;
  for (let i = 0; i < 20 && !ipl; i++) { const r = await ipw.post("status", { token: "bil_" + String(i).padStart(64, "0") }, { ip: "203.0.113.77" }); if (r.status === 429) { ipl = r; } }
  check("locked routes: too many calls from one address is 429", !!ipl);
  const nk = await world({ env: { BILLING_TOKEN_KEY: "" } }); nk.acct({ status: "unpaid", past_due_since: iso(-1) }); await nk.apply();
  nk.post = (route, body) => nk.req("POST", "/api/billing/locked/" + route, body);
  const fake = await nk.post("status", { token: "bil_" + createHmac("sha256", "").update("owner1|" + nk.CID + "|" + Math.floor(Date.now() / 900000)).digest("hex") });
  check("locked routes: with no secret set a computed token is not accepted", fake.status === 401);
}

// ---- the invite routes, for a billing locked owner only ----
async function inviteWorld(source, role) {
  const w = await world();
  w.fake.stytch = async (rec) => {
    if (/\/otps\/(sms|whatsapp)\/(login_or_create|send)$/.test(rec.path)) { return { json: { phone_id: "phone-1", user_id: "st-invitee" } }; }
    if (/\/otps\/authenticate$/.test(rec.path)) { return { json: { user_id: "st-invitee" } }; }
    if (/\/webauthn\/register\/start$/.test(rec.path)) { return { json: { user_id: "st-invitee", public_key_credential_creation_options: JSON.stringify({ challenge: "x", rp: { id: "a" }, user: { id: "u" }, pubKeyCredParams: [] }) } }; }
    return { json: {} };
  };
  w.acct({ status: "unpaid", past_due_since: iso(-1) });
  if (source === "billing") { await w.apply(); } else { await w.W.clientAccessSet(w.env, w.CID, true, { by: "rafa@apex.test", role: "rafa" }, "staff"); }
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status) VALUES ('p-new', ?, ?, 'Nia New', '+14075550102', 'invited')", w.CID, role);
  w.d.x("INSERT INTO login_invites (id, person_id, token_hash, expires_at, created_at, purpose) VALUES ('inv1', 'p-new', ?, ?, ?, 'first')", sha(INVITE), iso(1), iso(-0.001));
  w.inv = {
    info: () => w.req("GET", "/api/passkey-invite/info?t=" + INVITE),
    send: () => w.req("POST", "/api/passkey-invite/send-code", { t: INVITE }),
    verify: () => w.req("POST", "/api/passkey-invite/verify-code", { t: INVITE, code: "123456" }),
    register: () => w.req("POST", "/api/passkey-invite/register", { t: INVITE, credential: { id: "c" }, adult_confirmed: true })
  };
  return w;
}
{
  const w = await inviteWorld("billing", "client");
  const i = await w.inv.info(), s = await w.inv.send(), v = await w.inv.verify(), r = await w.inv.register();
  check("invite, billing off, owner: info, send code and verify work", i.status === 200 && s.status === 200 && v.status === 200, [i.status, s.status, v.status].join() + " " + s.text + " " + v.text);
  check("invite, billing off, owner: register answers the billing screen with a token", r.status === 403 && r.json.code === "account_off" && r.json.screen === "billing" && r.json.billing_owner === true && /^bil_/.test(r.json.billing_token || ""), r.status + " " + r.text);
  const nr = await world(); const s2 = await inviteWorld("billing", "staff");
  const outs = [await s2.inv.info(), await s2.inv.send(), await s2.inv.verify(), await s2.inv.register()];
  check("invite, billing off, a person who is not the owner: the page answers as a link that cannot be used", outs.every((o) => (o.status === 404 || o.status === 429 || o.status === 400) && !(o.json && o.json.screen)), outs.map((o) => o.status).join());
  check("invite, billing off, not the owner: no screen and no token", outs.every((o) => !(o.json && o.json.billing_token)));
  const st = await inviteWorld("staff", "client");
  const so = [await st.inv.info(), await st.inv.send(), await st.inv.verify(), await st.inv.register()];
  check("invite, STAFF off, owner: still answers as a link that cannot be used", so.every((o) => !(o.json && o.json.screen) && o.status !== 200), so.map((o) => o.status).join());
}

// ---- the staff control view ----
{
  const w = await world(); w.acct({ status: "canceled" }); await w.apply();
  const v = await w.req("GET", "/api/clients/" + w.CID + "/access-switch", undefined, { who: "rafa" });
  check("staff control: it shows the source and a billing off offers Keep access off and a comp override", v.status === 200 && v.json.off === true && v.json.source === "billing" && v.json.billing_status === "canceled" && v.json.offer_keep_off === true && v.json.offer_comp === true, v.text);
  const k = await w.req("POST", "/api/clients/" + w.CID + "/access-switch", { off: true, confirm: true }, { who: "rafa" });
  check("staff control: Keep access off turns the billing off into a staff off", k.status === 200 && off(w) === "staff" && k.json.source === "staff", k.text);
  const u = await world(); u.acct({ status: "unpaid", past_due_since: iso(-1) }); await u.apply();
  const uv = await u.req("GET", "/api/clients/" + u.CID + "/access-switch", undefined, { who: "rafa" });
  check("staff control: a payment problem offers turn on (no comp offer)", uv.json.offer_comp === false && uv.json.offer_keep_off === true, uv.text);
}

// ---- the new column is not applied yet: everything behaves as today ----
{
  const w = await world({ noSTwo: true }); w.acct({ status: "unpaid", past_due_since: iso(-1) }); await w.apply();
  check("no staff_on_at column: billing still turns access off", off(w) === "billing");
  let threw = null;
  try { await w.W.clientAccessSet(w.env, w.CID, false, { by: "rafa@apex.test", role: "rafa" }, "staff"); } catch (e) { threw = e; }
  check("no staff_on_at column: a staff turn on works exactly as before", !threw && off(w) === null && w.hist().map((h) => h.action).join() === "off,on", threw && threw.message);
  let t2 = null;
  try { await w.W.clientAccessSet(w.env, w.CID, true, { by: "rafa@apex.test", role: "rafa" }, "staff"); } catch (e) { t2 = e; }
  check("no staff_on_at column: a staff turn off works exactly as before", !t2 && off(w) === "staff", t2 && t2.message);
}
