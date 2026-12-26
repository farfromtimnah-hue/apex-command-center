// The real Worker on the in-memory live schema PLUS migrations/billing_core.sql,
// with a FAKE Stripe and a FAKE Stytch (and a fake push/telegram) behind
// globalThis.fetch. No network, no live database, no secret. Used by the
// billing tests (test-billing-core, test-billing-webhook, test-billing-signup).
//
// Everything the fakes answer is a shape written from the Stripe and Stytch
// documentation, NOT proven against the live services (listed in the report).
import { createHash, createHmac } from "node:crypto";
import { newWorld } from "./flow-world.mjs";
import { fakeGoogle } from "./fake-google.mjs";

export const sha = function (s) { return createHash("sha256").update(s).digest("hex"); };

export async function newBilling(opts) {
  opts = opts || {};
  const w = newWorld({ migrations: ["migrations/2026-11-05_terms_acceptances.sql", "migrations/2026-12-05_client_access_switch.sql", "migrations/2026-12-05_seller_costs_setting.sql", "migrations/billing_core.sql"].concat(opts.noSTwo ? [] : ["migrations/billing_s_two.sql"]).concat(opts.migrations || []), env: Object.assign({
    STRIPE_BILLING_SANDBOX_KEY: "sk_test_billing", STRIPE_BILLING_SANDBOX_WEBHOOK_SECRET: "whsec_sandbox",
    STRIPE_BILLING_KEY: "sk_live_billing", STRIPE_BILLING_WEBHOOK_SECRET: "whsec_live",
    PASSKEY_LOGIN_ENABLED: "1", STYTCH_PROJECT_ID: "project-test-x", STYTCH_SECRET: "secret-x", STYTCH_ENV: "test"
  }, opts.env || {}) });
  const d = w.d;
  // The Worker keeps the billing settings for a minute; a test that changes them by SQL must not wait for that.
  const resetSettings = function () { if (w.W && typeof w.W.billingSettingsReset === "function") { w.W.billingSettingsReset(); } };
  const rawX = d.x;
  d.x = function (sql) { const r = rawX.apply(d, arguments); if (/billing_settings/i.test(String(sql))) { resetSettings(); } return r; };
  const calls = { stripe: [], stytch: [], push: [], other: [], apple: [] };
  const fake = { stripe: null, stytch: null, apple: null };
  w.calls = calls; w.fake = fake;

  // ---- fake outside world (Google certs for staff sign in, Stripe, Stytch, push) ----
  const J = function (o) { return new Response(JSON.stringify(o.json || {}), { status: o.status || 200, headers: { "Content-Type": "application/json" } }); };
  const google = await fakeGoogle("test", async function (url, init) {
    const method = String((init && init.method) || "GET").toUpperCase();
    const headers = Object.assign({}, (init && init.headers) || {});
    const body = init && init.body ? String(init.body) : "";
    if (url.hostname === "api.stripe.com") {
      const rec = { method: method, path: url.pathname, query: url.search, headers: headers, body: body, params: new URLSearchParams(method === "GET" ? url.search : body) };
      calls.stripe.push(rec);
      return J(fake.stripe ? await fake.stripe(rec) : { status: 200, json: {} });
    }
    if (/stytch\.com$/.test(url.hostname)) {
      const rec = { path: url.pathname, body: body ? JSON.parse(body) : {} };
      calls.stytch.push(rec);
      return J(fake.stytch ? await fake.stytch(rec) : { status: 200, json: {} });
    }
    if (/itunes\.apple\.com$/.test(url.hostname)) {
      const rec = { method: method, host: url.hostname, path: url.pathname, headers: headers };
      calls.apple.push(rec);
      return J(fake.apple ? await fake.apple(rec) : { status: 404, json: {} });
    }
    if (url.hostname === "push.test") { calls.push.push(String(url)); return new Response("", { status: 201 }); }
    calls.other.push({ url: String(url), method: method });
    return null;
  });
  w.google = google;
  w.install = function () {}; w.uninstall = function () {};
  // Default Stytch: send works, authenticate works when the code is 123456.
  fake.stytch = async function (rec) {
    if (/\/otps\/(sms|whatsapp)\/login_or_create$/.test(rec.path)) {
      const ph = rec.body.phone_number;
      return { status: 200, json: { phone_id: "phone-test-" + sha(ph).slice(0, 8), user_id: "user-test-" + sha(ph).slice(0, 8) } };
    }
    if (/\/otps\/authenticate$/.test(rec.path)) {
      if (rec.body.code !== "123456") { return { status: 401, json: { error_type: "otp_code_not_found" } }; }
      const m = String(rec.body.method_id).replace("phone-test-", "");
      return { status: 200, json: { user_id: "user-test-" + m } };
    }
    return { status: 200, json: {} };
  };

  // ---- settings, plans ----
  w.setting = function (k, v) {
    d.x("INSERT INTO billing_settings (key, value, updated_by, updated_at) VALUES (?, ?, 'test', datetime('now')) ON CONFLICT (key) DO UPDATE SET value = excluded.value", k, v);
  };
  w.plan = function (key, trade, size, interval, seats, price, live, active) {
    d.x("INSERT INTO billing_plans (plan_key, livemode, trade, size, interval, stripe_price_id, apple_product_id, included_seats, active) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)",
      key, live ? 1 : 0, trade, size, interval, price, seats, active === false ? 0 : 1);
  };
  // Everything sign up needs in sandbox mode, for the listed phone.
  w.openSandbox = function (phones) {
    w.setting("billing_mode", "sandbox");
    w.setting("sandbox_phones", JSON.stringify(phones || ["+14075550123"]));
    w.setting("signup_page_url", "https://start.example.test/signup.html");
    w.setting("terms_version", "t-1");
    w.setting("agreement_text_en", "I agree (test text).");
    w.setting("agreement_text_pt", "Eu concordo (texto de teste).");
    w.setting("terms_url", "https://example.test/terms");
    w.setting("privacy_url", "https://example.test/privacy");
    w.setting("signup_sms_daily_cap", "50");
    w.setting("signup_sms_monthly_cap", "500");
    w.plan("cleaning_month", "cleaning", 10, "month", 10, "price_clean_m", false);
    w.plan("cleaning_year", "cleaning", 10, "year", 10, "price_clean_y", false);
    w.plan("construction_month", "construction", 5, "month", 5, "price_cons_m", false);
  };
  w.openLive = function () {
    w.openSandbox();
    w.d.x("DELETE FROM billing_plans");
    w.setting("billing_mode", "live");
    w.plan("cleaning_month", "cleaning", 10, "month", 10, "price_clean_m", true);
    w.plan("construction_month", "construction", 5, "month", 5, "price_cons_m", true);
    w.setting("grace_days", "7"); w.setting("portal_login_link", "https://portal.example.test");
    w.setting("billing_support_address", "support@example.test");
    w.setting("portal_config_cleaning_live", "bpc_1"); w.setting("portal_config_construction_live", "bpc_2");
    w.env.BILLING_OPEN = "1"; w.env.STYTCH_ENV = "live";
  };

  // ---- requests through the DEFAULT export fetch (CORS and all) ----
  let ipn = 10;
  w.req = async function (method, path, body, o) {
    o = o || {};
    const ip = o.ip || ("198.51.100." + (++ipn % 250 + 1) + "");
    const headers = Object.assign({ "Content-Type": "application/json", "CF-Connecting-IP": ip, "User-Agent": "TestBrowser/1.0" }, o.headers || {});
    if (o.origin) { headers.Origin = o.origin; }
    if (o.who) { headers.Authorization = "Bearer " + w.tokens[o.who]; }
    const req = new Request("https://apex-api.test" + path, { method: method, headers: headers, body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)) });
    const waits = [];
    const res = await w.W.default.fetch(req, w.env, { waitUntil: function (p) { waits.push(p); } });
    await Promise.all(waits);
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch (e) { json = null; }
    return { status: res.status, json: json, text: text, headers: res.headers, ip: ip };
  };

  // ---- a fake Stripe for Checkout, subscriptions and charges (shapes written from the docs, UNPROVEN) ----
  w.sessions = {}; w.subs = {}; w.charges = {}; w.stripeFail = {}; let sn = 0, subn = 0;
  const byIdem = {};
  w.stripeFake = function () {
    fake.stripe = async function (rec) {
      let m;
      if (rec.method === "POST" && rec.path === "/v1/checkout/sessions") {
        const idem = rec.headers["Idempotency-Key"];
        if (w.stripeFail.create) { return { status: 400, json: { error: { message: "fail" } } }; }
        if (idem && byIdem[idem]) { return { json: w.sessions[byIdem[idem]] }; }
        const id = "cs_test_" + (++sn);
        const p = rec.params;
        const sess = { id: id, object: "checkout.session", status: "open", payment_status: "unpaid", mode: p.get("mode"), livemode: false,
          client_reference_id: p.get("client_reference_id"), url: "https://checkout.stripe.test/c/" + id, subscription: null,
          metadata: Object.assign({ signup_id: p.get("metadata[signup_id]"), client_id: p.get("metadata[client_id]") }, p.get("metadata[move_client_id]") ? { move_client_id: p.get("metadata[move_client_id]") } : {}), price: p.get("line_items[0][price]") };
        w.sessions[id] = sess; if (idem) { byIdem[idem] = id; }
        return { json: sess };
      }
      if ((m = rec.path.match(/^\/v1\/checkout\/sessions\/([^/]+)\/expire$/)) && rec.method === "POST") {
        if (w.stripeFail.expire) { return { status: 400, json: { error: { message: "cannot expire" } } }; }
        const sess = w.sessions[m[1]]; if (!sess) { return { status: 404, json: { error: { message: "No such session" } } }; }
        if (sess.status === "complete") { return { status: 400, json: { error: { message: "already complete" } } }; }
        sess.status = "expired"; return { json: sess };
      }
      if ((m = rec.path.match(/^\/v1\/checkout\/sessions\/([^/]+)$/)) && rec.method === "GET") {
        if (w.stripeFail.readSession) { return { status: 500, json: { error: { message: "down" } } }; }
        return w.sessions[m[1]] ? { json: w.sessions[m[1]] } : { status: 404, json: { error: { message: "No such session" } } };
      }
      if ((m = rec.path.match(/^\/v1\/subscriptions\/([^/]+)$/))) {
        if (rec.method === "POST") { if (w.subs[m[1]]) { w.subs[m[1]].payment_settings = { save_default_payment_method: "on_subscription" }; }
          if (w.subs[m[1]] && rec.params.get("cancel_at_period_end") === "true") { w.subs[m[1]].cancel_at_period_end = true; w.subs[m[1]].cancel_at = w.subs[m[1]].items.data[0].current_period_end; } return { json: w.subs[m[1]] || {} }; }
        if (w.stripeFail.subscription) { w.stripeFail.subscription--; return { status: 500, json: { error: { message: "down" } } }; }
        return w.subs[m[1]] ? { json: w.subs[m[1]] } : { status: 404, json: { error: { message: "No such subscription" } } };
      }
      if ((m = rec.path.match(/^\/v1\/charges\/([^/]+)$/))) { return w.charges[m[1]] ? { json: w.charges[m[1]] } : { status: 404, json: { error: { message: "No such charge" } } }; }
      return { json: {} };
    };
  };
  // The person pays: the session completes and its subscription exists (active).
  w.pay = function (sessionId, o) {
    o = o || {};
    const sess = w.sessions[sessionId]; const id = "sub_t" + (++subn);
    sess.status = "complete"; sess.payment_status = o.paymentStatus || "paid"; sess.subscription = id;
    const ref = sess.metadata.signup_id || sess.client_reference_id;
    const sg = d.one("SELECT * FROM billing_signups WHERE id = ?", ref) || {};
    w.subs[id] = { id: id, object: "subscription", livemode: !!sess.livemode, customer: "cus_t" + subn, status: "active", cancel_at: null, cancel_at_period_end: false,
      metadata: Object.assign({ signup_id: ref, client_id: sg.client_id }, sess.metadata.move_client_id ? { move_client_id: sess.metadata.move_client_id } : {}), cancellation_details: null, payment_settings: { save_default_payment_method: "on_subscription" },
      items: { data: [{ price: { id: sess.price }, current_period_end: Math.floor(Date.now() / 1000) + 86400 * 30 }] } };
    return id;
  };
  w.completedEvent = function (sessionId, type) {
    return { id: "evt_" + Math.random().toString(36).slice(2, 12), object: "event", type: type || "checkout.session.completed", livemode: false, data: { object: w.sessions[sessionId] } };
  };

  // Staff users (the push goes to developer and rafa) with a push address each, and their sessions.
  w.staff = async function () {
    const us = [["dev@apex.test", "developer", "dev"], ["rafa@apex.test", "rafa", "rafa"], ["alice@apex.test", "alice", "alice"], ["other@apex.test", "support", "support"]];
    for (const u of us) {
      d.x("INSERT OR IGNORE INTO users (email, role, display_name) VALUES (?, ?, ?)", u[0], u[1], u[2]);
      d.x("INSERT OR IGNORE INTO push_subscriptions (id, user_email, endpoint, p256dh, auth) VALUES (?, ?, ?, 'k', 'a')", "ps-" + u[2], u[0], "https://push.test/" + u[2]);
      w.tokens[u[2]] = await google.token(u[0]);
    }
  };
  w.pushedTo = function () { return d.q("SELECT user_email FROM push_subscriptions WHERE last_error IS NOT NULL OR last_sent_at IS NOT NULL ORDER BY user_email").map(function (r) { return r.user_email; }); };
  w.quietPush = function () { d.x("UPDATE push_subscriptions SET last_error = NULL, last_sent_at = NULL, superseded_at = NULL"); };
  // A signed webhook POST.
  w.hook = async function (event, o) {
    o = o || {};
    const raw = JSON.stringify(event);
    const secret = o.secret || (event.livemode ? "whsec_live" : "whsec_sandbox");
    const t = String(o.t || Math.floor(Date.now() / 1000));
    const sig = createHmac("sha256", secret).update(t + "." + raw).digest("hex");
    return w.req("POST", "/api/stripe/billing-webhook", raw, { headers: { "Stripe-Signature": o.badSig ? "t=" + t + ",v1=deadbeef" : "t=" + t + ",v1=" + sig } });
  };
  return w;
}

export function check(label, cond, detail) {
  console.log((cond ? "PASS  " : "FAIL  ") + label + (cond ? "" : (detail ? "  -> " + detail : "")));
  if (!cond) { process.exitCode = 1; }
  return cond;
}
