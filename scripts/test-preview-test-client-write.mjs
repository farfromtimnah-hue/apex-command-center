// The developer's preview of the TEST CLIENT: what only touches test data or a sandbox works, what reaches a
// real person or account does not, and nobody else gains anything. The REAL Worker router and handlers, on an
// in-memory copy of the schema, with a fake Stripe. No network.
//
//   node scripts/test-preview-test-client-write.mjs
import { readFileSync } from "node:fs";
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const TC = "test-client-temp-001", REAL = "c-real", NAME = "TESTING CLIENT PORTAL - DO NOT CLOSE";
const LIVE = { STRIPE_SECRET_KEY: "sk_live_cards", STRIPE_SANDBOX_SECRET_KEY: "" };

async function world(env) {
  const w = await newBilling({ env: Object.assign({
    BILLING_TOKEN_KEY: "k".repeat(40), TOKEN_ENC_KEY: Buffer.alloc(32, 7).toString("base64"),
    STRIPE_SECRET_KEY: "sk_live_cards", STRIPE_SANDBOX_SECRET_KEY: "sk_test_cards", ABC_CLIENT_ID: "abc-sb", ABC_CLIENT_SECRET: "abc-sb-secret",
    THUMBTACK_STAGING_CLIENT_ID: "tt", THUMBTACK_STAGING_CLIENT_SECRET: "tts"
  }, env || {}), migrations: ["migrations/billing_apple.sql", "migrations/billing_app.sql", "migrations/gm_booking.sql", "migrations/2026-11-05_booking_sms_consent.sql",
    "migrations/2026-11-13_lead_reason_pause_finance.sql", "migrations/passkey_login.sql", "migrations/abc_connect.sql", "migrations/measured_materials.sql", "migrations/abc_order_drafts.sql"] });
  await w.staff();
  w.openLive();
  w.plan("cleaning_month", "cleaning", 10, "month", 10, "price_test_clean", false);
  w.setting("portal_config_cleaning_sandbox", "bpc_sb");
  w.stripeFake();
  // The same name on another business must not matter.
  for (const [id, n] of [[TC, 1], [REAL, 2]]) {
    w.d.x("INSERT OR IGNORE INTO clients (id, name, status, plan, language) VALUES (?, ?, 'active', 'business_system', 'en')", id, NAME);
    w.d.x("UPDATE clients SET plan = 'business_system', name = ? WHERE id = ?", NAME, id);
    w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES (?, ?, 'client', 'Owner', ?, ?, 'active')", "p-" + n, id, "+1407555010" + n, "own" + n);
  }
  // A preview request, as portal.html makes it.
  w.pv = (method, rest, body, o) => {
    o = o || {};
    const path = rest.charAt(0) === "/" ? rest : "/api/clients/" + (o.path || TC) + "/" + rest;
    return w.req(method, path + (path.includes("?") ? "&" : "?") + (o.q || "previewAs=" + TC), body, { who: o.who || "dev" });
  };
  return w;
}
const why = (r) => r.status + " " + String(r.text).slice(0, 160);
// The gate's own refusals; anything else means the request reached its handler.
const gated = (r) => r.status === 403 && /read-only|Blocked in preview|Only the client can do this/.test(r.text);
const opens = async (w, method, rest, body, o) => { const r = await w.pv(method, rest, body, o); check("open: " + method + " " + rest, !gated(r), why(r)); return r; };
const closed = async (w, label, method, rest, body, o) => { const r = await w.pv(method, rest, body, o); check("closed: " + label, r.status === 403 || r.status === 401 || r.status === 404, why(r)); return r; };

{
  const w = await world();
  const made = await w.pv("POST", "gm/leads", { cliente: "Test Person", telefone: "(407) 555-0199" });
  check("developer, test client: a lead is saved", made.status < 300, why(made));
  const act = w.d.q("SELECT * FROM login_activity WHERE username = 'developer-preview'");
  check("recorded as the developer in preview", act.length === 1 && act[0].role === "developer" && act[0].client_id === TC && /developer_preview/.test(act[0].detail), JSON.stringify(act));

  for (const who of ["rafa", "alice", "support", "own2"]) {
    const r = await w.pv("POST", "gm/leads", { cliente: "x" }, { who });
    check(who + " in a test client preview: refused", r.status === 403 || r.status === 401, why(r));
  }
  await closed(w, "another business with the same name", "POST", "gm/leads", { cliente: "x" }, { path: REAL, q: "previewAs=" + REAL });
  await closed(w, "previewAs test client, path another business", "POST", "gm/leads", { cliente: "x" }, { path: REAL });
  await closed(w, "previewAs another business, path test client", "POST", "gm/leads", { cliente: "x" }, { q: "previewAs=" + REAL });
  await closed(w, "two previewAs", "POST", "gm/leads", { cliente: "x" }, { q: "previewAs=" + TC + "&previewAs=" + REAL });
  await closed(w, "previewSeller added", "POST", "gm/leads", { cliente: "x" }, { q: "previewAs=" + TC + "&previewSeller=Ana" });

  // Logins, people, deletion, the developer's own account, real people and accounts.
  for (const p of ["/api/me/passkeys/start-add", "/api/me/language", "/api/push/subscribe", "/api/me/delete-business", "/api/me/delete", "/api/me/deletion-request", "/api/gm/people", "/api/billing/apple/transaction", "/api/billing/apple/token", "/api/billing/app/web-ticket", "/api/auth/client-change-password"]) {
    await closed(w, p, p === "/api/me/language" ? "PUT" : "POST", p, {});
  }
  for (const rest of ["login", "seller-logins", "access-switch", "help-request", "gm/meta/connect", "gm/meta/pages", "gm/meta/disconnect"]) {
    await closed(w, rest, "POST", rest, {});
  }

  // Signing for the company, on test documents.
  await opens(w, "POST", "gm/contracts/c-1/company-sign", {});
  await opens(w, "POST", "gm/change-orders/c-1/company-sign", {});
  await opens(w, "POST", "gm/estimates/e-1/sign-approve", { consent: true });
  await opens(w, "POST", "gm/estimates/e-1/sign-request", {});
  await opens(w, "POST", "gm/estimates/e-1/send", { full_flow: true, consent: true });
  await opens(w, "POST", "gm/contracts/c-1/route", {});
  await opens(w, "PUT", "gm/custom-clauses/c-1/attorney-review", {});
  await opens(w, "POST", "gm/contract-own-templates/t-1/reviewed", {});

  // Sandbox suppliers and card payments.
  for (const rest of ["gm/stripe/connect", "gm/stripe/reaccept", "gm/stripe/disconnect", "gm/stripe/tap/enable", "gm/stripe/tap/payment-intent",
    "gm/abc/order", "gm/abc/drafts/d-1/send", "gm/abc/disconnect", "gm/thumbtack/connect", "gm/thumbtack/phones", "gm/thumbtack/test-lead"]) {
    await opens(w, "POST", rest, {});
  }
  // The two handlers that accept only the business's own session now answer the preview, and nobody else.
  for (const rest of ["gm/abc/status", "gm/material-settings"]) {
    const r = await w.pv("GET", rest);
    check("preview reads " + rest, r.status !== 403 && r.status !== 401, why(r));
    const a = await w.pv("GET", rest, undefined, { who: "rafa" });
    check("rafa still cannot read " + rest, a.status === 403, why(a));
    const s = await w.req("GET", "/api/clients/" + TC + "/" + rest, undefined, { who: "dev" });
    check("developer outside preview still cannot read " + rest, s.status === 403, why(s));
  }

  // Meetings: only one booked with the customer's "agreed" can text.
  w.d.x("INSERT INTO gm_booking_requests (id, client_id, event_id, sms_consent_status, token, lead_id, status) VALUES ('br-1', ?, 'ev-agreed', 'agreed', 'tok', 'l-1', 'booked')", TC);
  await opens(w, "POST", "gm/events", { lead_id: "l-1" });
  await opens(w, "PUT", "gm/events/ev-plain", { title: "y" });
  await closed(w, "change a meeting that would text", "PUT", "gm/events/ev-agreed", { start_time: "10:00" });
  await closed(w, "delete a meeting that would text", "DELETE", "gm/events/ev-agreed");
  await opens(w, "DELETE", "gm/leads/l-none");
}

{ // No sandbox proof: closed.
  const w = await world(Object.assign({ ABC_SANDBOX_CLIENT_IDS: "", THUMBTACK_ENV: "production", THUMBTACK_STAGING_CLIENTS: "" }, LIVE));
  for (const rest of ["gm/stripe/connect", "gm/stripe/tap/payment-intent", "gm/abc/order", "gm/abc/drafts/d-1/send", "gm/thumbtack/connect", "gm/thumbtack/test-lead"]) {
    await closed(w, "no sandbox: " + rest, "POST", rest, {});
  }
  const r = await w.pv("GET", "gm/abc/status");
  check("no ABC sandbox: the preview cannot read ABC", r.status === 403, why(r));
}

{ // Apex subscription billing, sandbox only, for the test client only.
  const w = await world();
  w.d.x("INSERT INTO billing_accounts (client_id, plan_key, source, livemode, status, created_at) VALUES (?, 'cleaning_month', 'stripe', 0, 'active', datetime('now'))", TC);
  w.d.x("INSERT INTO billing_stripe (client_id, stripe_customer_id, stripe_subscription_id, price_id, status) VALUES (?, 'cus_a', 'sub_a', 'price_test_clean', 'active')", TC);
  w.subs.sub_a = { id: "sub_a", livemode: false, customer: "cus_a", status: "active", cancel_at: null, metadata: { client_id: TC }, items: { data: [{ price: { id: "price_test_clean" }, current_period_end: 1900000000 }] } };
  const st = await w.pv("GET", "/api/billing/status");
  check("billing status answers for the test client", st.status === 200 && st.json?.has_billing === true && st.json?.can_manage === true, why(st));
  const me = await w.pv("GET", "/api/portal/me");
  check("portal/me: writable preview with billing", me.json?.preview_write === true && me.json?.preview_billing === true && me.json?.preview_ended === false, why(me));
  const am = await w.pv("GET", "/api/portal/me", undefined, { who: "alice" });
  check("portal/me: nothing for alice", am.json?.preview_write === false && am.json?.preview_billing === false, why(am));
  w.quietPush();
  const c = await w.pv("POST", "/api/billing/cancel-in-app", {});
  check("cancel in the sandbox works", c.status === 200 && c.json?.ok === true, why(c));
  check("only the sandbox key was used", w.calls.stripe.length > 0 && w.calls.stripe.every((x) => x.headers.Authorization === "Bearer sk_test_billing"));
  check("no staff push and no cancel intent from a preview", w.pushedTo().length === 0 && !w.d.one("SELECT 1 AS x FROM billing_cancel_intents"), JSON.stringify(w.pushedTo()));
  const rec = w.d.one("SELECT pushed_at FROM billing_alerts WHERE client_id = ? AND kind = 'cancel_scheduled'", TC);
  check("the sandbox cancel is recorded, and marked so it is never pushed later", !!rec && !!rec.pushed_at, JSON.stringify(rec));
  const hk = await w.hook({ id: "evt_pv_cancel", object: "event", type: "customer.subscription.updated", livemode: false, data: { object: w.subs.sub_a } });
  await w.W.billingAlertRetry(w.env);
  check("the sandbox webhook and the retry push nobody either", hk.status === 200 && w.pushedTo().length === 0, why(hk) + JSON.stringify(w.pushedTo()));
  await opens(w, "POST", "/api/billing/portal", {});
  await opens(w, "POST", "/api/billing/cancel", {});
  await opens(w, "POST", "/api/billing/restart", { renewal_consent: true, adult_business: true });
  for (const who of ["rafa", "alice"]) {
    const r = await w.pv("GET", "/api/billing/status", undefined, { who });
    check(who + " gets no billing answer", r.status === 403, why(r));
    await closed(w, who + " cancel", "POST", "/api/billing/cancel-in-app", {}, { who });
  }
  const o = await w.pv("GET", "/api/billing/status", undefined, { q: "previewAs=" + REAL });
  check("developer previewing another business gets no billing", o.status === 403, why(o));
  await closed(w, "billing for another business", "POST", "/api/billing/cancel-in-app", {}, { q: "previewAs=" + REAL });
  const plain = await w.req("GET", "/api/billing/status", undefined, { who: "dev" });
  check("developer without preview: unchanged, refused", plain.status === 403, why(plain));

  // A live row on the test client closes it all.
  w.d.x("UPDATE billing_accounts SET livemode = 1 WHERE client_id = ?", TC);
  const l = await w.pv("GET", "/api/billing/status");
  check("a live billing row: no billing in preview", l.status === 403, why(l));
  await closed(w, "live billing row: cancel", "POST", "/api/billing/cancel-in-app", {});
}

const page = readFileSync(new URL("../portal.html", import.meta.url), "utf8");
check("banner says changes are saved, PT and EN", page.includes("as alterações são salvas") && page.includes("changes are saved") && page.includes("me.preview_write === true"));
check("billing screen opens in preview only on the Worker's word", page.includes("!PREVIEW_AS || window.PORTAL_PREVIEW_BILLING === true") && page.includes("me.preview_billing === true"));
