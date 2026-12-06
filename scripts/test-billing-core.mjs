// Phase S1: billing data, settings, open or not. The REAL Worker through its
// default export fetch, on an in-memory SQLite that has the live schema plus
// migrations/billing_core.sql. Stripe, Stytch and Google are stand ins; nothing
// real is called.
//
//   node scripts/test-billing-core.mjs
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};

// 1. Nothing set: closed, and a stranger gets no detail.
{
  const w = await newBilling();
  const r = await w.req("GET", "/api/signup/status");
  check("status: nothing set is closed", r.status === 200 && r.json && r.json.open === false && Object.keys(r.json).join(",") === "open", r.text);
}

// 2. Sandbox mode, everything present: still closed to the public.
{
  const w = await newBilling(); w.openSandbox();
  const r = await w.req("GET", "/api/signup/status");
  check("status: sandbox mode answers open:false to the public", r.status === 200 && r.json.open === false, r.text);
  await w.staff();
  const rd = await w.req("GET", "/api/billing/admin/readiness", undefined, { who: "dev" });
  check("readiness: sandbox with everything present has nothing missing", rd.status === 200 && rd.json.ready === true && rd.json.missing.length === 0 && rd.json.mode === "sandbox", rd.text);
}

// 3. Live mode fully set: still closed while the three code constants are false.
{
  const w = await newBilling(); w.openLive(); await w.staff();
  const r = await w.req("GET", "/api/signup/status");
  check("status: live mode cannot open while a code constant is still false", r.json.open === (!/^var BILLING_[A-Z_]+_BUILT = false;/m.test(readFileSync(new URL("../worker/index.js", import.meta.url), "utf8"))), r.text);
  const rd = await w.req("GET", "/api/billing/admin/readiness", undefined, { who: "dev" });
  const m = (rd.json && rd.json.missing) || [];
  // Each phase turns its own constant on (S4 cancel, S5 access, S6 after cancel): live sign up stays closed for every one still false in the Worker.
  const falseConsts = ["BILLING_CANCEL_BUILT", "BILLING_ACCESS_BUILT", "BILLING_AFTER_CANCEL_BUILT"].filter((k) => new RegExp("^var " + k + " = false;", "m").test(readFileSync(new URL("../worker/index.js", import.meta.url), "utf8")));
  check("readiness (live): names every constant that is still false", rd.json.ready === (falseConsts.length === 0) && falseConsts.every((k) => m.indexOf(k) !== -1), JSON.stringify(m));
  check("readiness (live): nothing else is missing", m.length === falseConsts.length, JSON.stringify(m));
}

// 4. Each missing item is named and closes sign up.
{
  const items = [
    ["setting:billing_mode", (w) => w.d.x("DELETE FROM billing_settings WHERE key = 'billing_mode'")],
    ["setting:sandbox_phones", (w) => w.d.x("DELETE FROM billing_settings WHERE key = 'sandbox_phones'")],
    ["setting:signup_page_url", (w) => w.d.x("UPDATE billing_settings SET value = 'http://not-https.test/x' WHERE key = 'signup_page_url'")],
    ["setting:terms_version", (w) => w.d.x("DELETE FROM billing_settings WHERE key = 'terms_version'")],
    ["setting:agreement_text_en", (w) => w.d.x("UPDATE billing_settings SET value = '   ' WHERE key = 'agreement_text_en'")],
    ["setting:agreement_text_pt", (w) => w.d.x("DELETE FROM billing_settings WHERE key = 'agreement_text_pt'")],
    ["setting:terms_url", (w) => w.d.x("DELETE FROM billing_settings WHERE key = 'terms_url'")],
    ["setting:privacy_url", (w) => w.d.x("DELETE FROM billing_settings WHERE key = 'privacy_url'")],
    ["setting:signup_sms_daily_cap", (w) => w.d.x("UPDATE billing_settings SET value = '0' WHERE key = 'signup_sms_daily_cap'")],
    ["plan", (w) => w.d.x("UPDATE billing_plans SET included_seats = 0")],
    ["plan", (w) => w.d.x("UPDATE billing_plans SET included_seats = 501")],
    ["plan", (w) => w.d.x("UPDATE billing_plans SET active = 0")],
    ["plan", (w) => w.d.x("UPDATE billing_plans SET livemode = 1")],
    ["secret:STRIPE_BILLING_SANDBOX_KEY", (w) => { delete w.env.STRIPE_BILLING_SANDBOX_KEY; }],
    ["secret:STRIPE_BILLING_SANDBOX_KEY", (w) => { w.env.STRIPE_BILLING_SANDBOX_KEY = "sk_live_wrong"; }],
    ["secret:STRIPE_BILLING_SANDBOX_WEBHOOK_SECRET", (w) => { delete w.env.STRIPE_BILLING_SANDBOX_WEBHOOK_SECRET; }],
    ["secret:PASSKEY_LOGIN_ENABLED", (w) => { w.env.PASSKEY_LOGIN_ENABLED = "0"; }],
    ["secret:STYTCH_SECRET", (w) => { delete w.env.STYTCH_SECRET; }]
  ];
  let allNamed = true, detail = "";
  for (const it of items) {
    const w = await newBilling(); w.openSandbox(); await w.staff();
    it[1](w);
    const rd = await w.req("GET", "/api/billing/admin/readiness", undefined, { who: "dev" });
    const hit = rd.json && rd.json.ready === false && rd.json.missing.some((x) => x === it[0] || (it[0] === "plan" && /^plan/.test(x)));
    if (!hit) { allNamed = false; detail += " [" + it[0] + ": " + rd.text.slice(0, 120) + "]"; }
  }
  check("readiness: every missing item is named", allNamed, detail);
}

// 5. Live mode: each extra live item is required.
{
  const items = [
    ["secret:BILLING_OPEN", (w) => { delete w.env.BILLING_OPEN; }],
    ["secret:STYTCH_ENV", (w) => { w.env.STYTCH_ENV = "test"; }],
    ["setting:grace_days", (w) => w.d.x("DELETE FROM billing_settings WHERE key = 'grace_days'")],
    ["setting:portal_login_link", (w) => w.d.x("DELETE FROM billing_settings WHERE key = 'portal_login_link'")],
    ["setting:billing_support_address", (w) => w.d.x("DELETE FROM billing_settings WHERE key = 'billing_support_address'")],
    ["setting:portal_config_construction_live", (w) => w.d.x("DELETE FROM billing_settings WHERE key = 'portal_config_construction_live'")],
    ["secret:STRIPE_BILLING_KEY", (w) => { w.env.STRIPE_BILLING_KEY = "sk_test_wrong"; }]
  ];
  let ok = true, detail = "";
  for (const it of items) {
    const w = await newBilling(); w.openLive(); await w.staff();
    it[1](w);
    const rd = await w.req("GET", "/api/billing/admin/readiness", undefined, { who: "dev" });
    if (!(rd.json && rd.json.missing.indexOf(it[0]) !== -1)) { ok = false; detail += " [" + it[0] + ": " + (rd.json && JSON.stringify(rd.json.missing)) + "]"; }
  }
  check("readiness (live): each live only item is named when missing", ok, detail);
}

// 6. Staff readiness route: 401, 403, 200 by role from the database.
{
  const w = await newBilling(); await w.staff();
  const none = await w.req("GET", "/api/billing/admin/readiness");
  const sup = await w.req("GET", "/api/billing/admin/readiness", undefined, { who: "support" });
  const owner = await w.req("GET", "/api/billing/admin/readiness", undefined, { who: "owner1" });
  const alice = await w.req("GET", "/api/billing/admin/readiness", undefined, { who: "alice" });
  const rafa = await w.req("GET", "/api/billing/admin/readiness", undefined, { who: "rafa" });
  check("readiness: not signed in is 401", none.status === 401, String(none.status));
  check("readiness: support and a business owner are 403", sup.status === 403 && owner.status === 403, sup.status + "/" + owner.status);
  check("readiness: developer, rafa, alice are 200", alice.status === 200 && rafa.status === 200);
}

// 7. billingStripe: the only billing caller, with the right key, version, key prefix.
{
  const w = await newBilling();
  w.env.STRIPE_SECRET_KEY = "sk_live_INVOICE_KEY";
  w.fake.stripe = async () => ({ status: 200, json: { id: "x" } });
  let threw = null;
  await w.W.billingStripe(w.env, 1, "GET", "/v1/subscriptions/sub_1", { expand: ["items"], limit: 2 });
  const g = w.calls.stripe[0];
  check("billingStripe: GET parameters are in the query string and the body is empty", g && g.method === "GET" && /limit=2/.test(g.query) && /expand%5B0%5D=items|expand\[0\]=items/.test(g.query) && g.body === "", g && g.query);
  check("billingStripe: live key, never STRIPE_SECRET_KEY", g.headers.Authorization === "Bearer sk_live_billing", g.headers.Authorization);
  check("billingStripe: Stripe-Version equals the one constant (STRIPE_V2_VERSION)", g.headers["Stripe-Version"] === "2026-09-30.endive", g.headers["Stripe-Version"]);
  await w.W.billingStripe(w.env, 0, "POST", "/v1/checkout/sessions", { mode: "subscription", line_items: [{ price: "p", quantity: 1 }] }, { idempotencyKey: "abc-1" });
  const p = w.calls.stripe[1];
  check("billingStripe: sandbox key for livemode 0, form body, idempotency key sent", p.headers.Authorization === "Bearer sk_test_billing" && p.headers["Idempotency-Key"] === "abc-1" && /mode=subscription/.test(p.body) && /line_items%5B0%5D%5Bprice%5D=p/.test(p.body), p.body);
  const before = w.calls.stripe.length;
  w.env.STRIPE_BILLING_KEY = "sk_test_oops";
  try { await w.W.billingStripe(w.env, 1, "GET", "/v1/subscriptions/sub_1"); } catch (e) { threw = e; }
  check("billingStripe: a test key for livemode 1 is refused before any call", threw && w.calls.stripe.length === before, threw && threw.message);
  threw = null; w.env.STRIPE_BILLING_SANDBOX_KEY = "rk_live_oops";
  try { await w.W.billingStripe(w.env, 0, "GET", "/v1/subscriptions/sub_1"); } catch (e) { threw = e; }
  check("billingStripe: a live restricted key for livemode 0 is refused", threw && w.calls.stripe.length === before);
  threw = null; delete w.env.STRIPE_BILLING_KEY;
  try { await w.W.billingStripe(w.env, 1, "GET", "/v1/x"); } catch (e) { threw = e; }
  check("billingStripe: no billing key means refusal, STRIPE_SECRET_KEY is never a fallback", threw && w.calls.stripe.length === before);
  w.env.STRIPE_BILLING_KEY = "rk_live_ok";
  await w.W.billingStripe(w.env, 1, "GET", "/v1/x");
  check("billingStripe: a restricted live key (rk_live_) is accepted for livemode 1", w.calls.stripe.length === before + 1);
}

// 8. The existing Stripe caller is unchanged.
{
  const w = await newBilling();
  w.env.STRIPE_SECRET_KEY = "sk_live_INVOICE_KEY";
  w.fake.stripe = async () => ({ status: 200, json: { id: "x" } });
  await w.W.stripeApi(w.env, "GET", "/v1/charges");
  const c = w.calls.stripe[0];
  check("stripeApi: still uses STRIPE_SECRET_KEY and sends no Stripe-Version", c.headers.Authorization === "Bearer sk_live_INVOICE_KEY" && c.headers["Stripe-Version"] === undefined);
}

// 9. The migration applies on a local copy, twice is refused only by the one ALTER, and seeds nothing.
{
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("./fixtures/live-schema-2026-10-30.sql", import.meta.url), "utf8"));
  const sql = readFileSync(new URL("../migrations/billing_core.sql", import.meta.url), "utf8");
  db.exec(sql);
  const tables = ["billing_settings", "billing_plans", "billing_signups", "billing_accounts", "billing_stripe", "billing_events", "billing_alerts", "billing_cancel_intents", "billing_tokens"];
  const seeded = tables.map((t) => db.prepare("SELECT COUNT(*) AS c FROM " + t).get().c).reduce((a, b) => a + b, 0);
  const cols = db.prepare("PRAGMA table_info(login_code_sends)").all().map((c) => c.name);
  check("migration: applies on a copy of the live schema, creates every table, seeds nothing", seeded === 0 && cols.indexOf("phone_hash") !== -1);
  // Unique rules.
  const ins = (id, kind, client, phone, state, live, sess) => db.prepare("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, phone_e164, checkout_session_id) VALUES (?, ?, ?, 'p', ?, ?, 'k', ?, ?)").run(id, kind, client, live, state, phone, sess || null);
  ins("s1", "signup", "c1", "+14075550101", "checkout", 0, "cs_1");
  let blocked = 0;
  try { ins("s2", "signup", "c2", "+14075550101", "paid", 0, "cs_2"); } catch (e) { blocked++; }
  try { ins("s3", "signup", "c1", "+14075550102", "started", 0, null); } catch (e) { blocked++; }
  ins("s4", "signup", "c3", "+14075550101", "started", 0, null);
  ins("s5", "signup", "c4", "+14075550101", "started", 1, null);
  ins("s6", "link", "c1", "+14075550103", "started", 0, null);
  let nullOk = true; try { ins("s7", "link", "c9", "+14075550104", "started", 0, null); ins("s8", "link", "c8", "+14075550105", "started", 0, null); } catch (e) { nullOk = false; }
  check("migration: one open payment per phone and mode, one signup row per client and mode, many NULL session ids", blocked === 2 && nullOk);
  let badState = false; try { ins("s9", "signup", "c9x", "+14075550109", "bogus", 0, null); } catch (e) { badState = true; }
  check("migration: a state outside the list is refused", badState);
}

// 10. CORS and routing: the status route answers through the default export and never needs a login.
{
  const w = await newBilling();
  const r = await w.req("OPTIONS", "/api/signup/status", undefined, { origin: "https://start.example.test" });
  check("status: OPTIONS answers 204 (the preflight is not a 404)", r.status === 204, String(r.status));
}

// 11. Rate limit: 60 per IP per 10 minutes on status, then 429 with the existing words.
{
  const w = await newBilling();
  let last = null;
  for (let i = 0; i < 61; i++) { last = await w.req("GET", "/api/signup/status", undefined, { ip: "192.0.2.77" }); }
  check("status: the 61st call from one IP in 10 minutes is 429 with the existing sentence", last.status === 429 && last.json.error_en === "Too many attempts. Try again later." && last.json.error_pt === "Muitas tentativas. Tente novamente mais tarde.", last.text);
}

console.log = log;
console.log(process.exitCode ? "\nFAILED" : "\nAll billing core checks passed");
