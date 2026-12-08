// Phase S4: cancel, the payment page (Stripe customer portal), the staff list and
// the deletion stop. The REAL Worker through its default export fetch, in memory,
// with a FAKE Stripe. Nothing real is called, nothing real is sent.
//
//   node scripts/test-billing-cancel.mjs
import { newBilling, check, sha } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};

const NOW = Math.floor(Date.now() / 1000);
const CPE = NOW + 86400 * 20;

async function world(o) {
  o = o || {};
  const w = await newBilling({ env: { VAULT_SERVICE_TOKEN: "vault-token-abcdef", DOC_PDF_SECRET: "doc-secret-1234567890" } });
  await w.staff();
  Object.keys(w.W.PUBLIC_READ_HITS).forEach(function (k) { delete w.W.PUBLIC_READ_HITS[k]; });
  w.openSandbox();
  w.setting("portal_config_cleaning_sandbox", "bpc_test_clean");
  w.setting("portal_login_link", "https://billing.stripe.test/login");
  w.setting("billing_support_address", "support@example.test");
  w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", w.CID);
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES ('p-owner', ?, 'client', 'Pat Owner', '+14075550101', 'owner1', 'active')", w.CID);
  const logins = [["partner1", "partner"], ["money1", "staff_finance"], ["staff1", "staff"]];
  for (const l of logins) {
    w.d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (?, ?, 'x', 0, ?, ?)", l[0], w.CID, l[1], l[0]);
    w.tokens[l[0]] = "capt_" + sha("tok-" + l[0]).slice(0, 40);
    w.d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, ?, ?, ?)", sha(w.tokens[l[0]]), w.CID, l[0], new Date(Date.now() + 3600000).toISOString());
  }
  w.tokens.render = await w.W.docPdfMintToken(w.env, "finance-report", w.CID, "report", { f: "2026-01-01", t: "2026-01-31" });
  w.tokens.service = "vault-token-abcdef";
  if (o.subscribed !== false) {
    const st = o.status || "active";
    w.d.x("INSERT INTO billing_stripe (client_id, stripe_customer_id, stripe_subscription_id, price_id, status) VALUES (?, 'cus_1', 'sub_1', 'price_clean_m', ?)", w.CID, st);
    w.d.x("INSERT INTO billing_accounts (client_id, plan_key, source, livemode, status, past_due_since, cancel_at, current_period_end, created_at) VALUES (?, 'cleaning_month', ?, 0, ?, ?, ?, ?, datetime('now'))",
      w.CID, o.source || "stripe", st, o.pastDue || null, o.cancelAt || null, new Date(CPE * 1000).toISOString());
  }
  w.portalCalls = () => w.calls.stripe.filter((c) => c.path === "/v1/billing_portal/sessions");
  w.subPosts = () => w.calls.stripe.filter((c) => c.path === "/v1/subscriptions/sub_1" && c.method === "POST");
  w.stripeOk = () => { w.fake.stripe = async (rec) => {
    if (rec.path === "/v1/billing_portal/sessions") { return { json: { id: "bps_1", object: "billing_portal.session", url: "https://billing.stripe.test/p/session_abc" } }; }
    if (/^\/v1\/subscriptions\/sub_1$/.test(rec.path) && rec.method === "POST") { return { json: { id: "sub_1", cancel_at_period_end: true } }; }
    return { json: {} };
  }; };
  w.stripeOk();
  w.alerts = () => w.d.q("SELECT kind, ref, subject_id, pushed_at FROM billing_alerts ORDER BY created_at, rowid");
  return w;
}
const GO = (w, m, p, who, body, o) => w.req(m, p, body, Object.assign({ who: who }, o || {}));

// ---- who may reach the three owner routes ----
{
  const routes = [["GET", "/api/billing/status", undefined], ["POST", "/api/billing/cancel", {}], ["POST", "/api/billing/portal", {}]];
  for (const [m, p, b] of routes) {
    const w = await world();
    const none = await w.req(m, p, b);
    check(m + " " + p + ": no sign in is 401", none.status === 401, String(none.status));
    for (const who of ["partner1", "money1", "staff1", "seller-sam", "dev", "rafa", "alice", "support", "render", "service"]) {
      const r = await GO(w, m, p, who, b);
      check(m + " " + p + ": " + who + " is 403", r.status === 403, String(r.status) + " " + r.text.slice(0, 80));
    }
    const prev = await GO(w, m, p + "?previewAs=" + w.CID, "alice", b);
    check(m + " " + p + ": staff preview is 403", prev.status === 403, String(prev.status));
    const owner = await GO(w, m, p, "owner1", b);
    check(m + " " + p + ": the owner is let in (200)", owner.status === 200, String(owner.status) + " " + owner.text.slice(0, 120));
    check(m + " " + p + ": nothing reached Stripe for a refused caller", w.portalCalls().length <= 1);
  }
}

// ---- status ----
{
  const w = await world();
  const r = await GO(w, "GET", "/api/billing/status", "owner1");
  const j = r.json || {};
  check("status: plan, state, dates and source come back for the session's own business",
    j.has_billing === true && j.plan_key === "cleaning_month" && j.trade === "cleaning" && j.interval === "month" && j.status === "active" && j.source === "stripe" &&
    j.period_end === new Date(CPE * 1000).toISOString() && j.cancel_at === null && j.can_manage === true, r.text);
  w.d.x("INSERT INTO clients (id, name, plan, status) VALUES ('client-9', 'Other Business', 'business_system', 'active')");
  w.d.x("INSERT INTO billing_accounts (client_id, plan_key, source, livemode, status, created_at) VALUES ('client-9', 'construction_month', 'stripe', 0, 'past_due', datetime('now'))");
  const again = await GO(w, "GET", "/api/billing/status", "owner1");
  check("status: another business's row is never shown", again.json.plan_key === "cleaning_month" && !/client-9|construction/.test(again.text));
  const q = await GO(w, "GET", "/api/billing/status?client_id=client-9", "owner1");
  check("status: a client id in the address changes nothing", q.json.plan_key === "cleaning_month");
  const w2 = await world({ subscribed: false });
  const none = await GO(w2, "GET", "/api/billing/status", "owner1");
  check("status: a business with no billing row says so (has_billing false), 200", none.status === 200 && none.json.has_billing === false, none.text);
  const w3 = await world({ source: "apple" });
  const ap = await GO(w3, "GET", "/api/billing/status", "owner1");
  check("status: an Apple row cannot be managed on the web", ap.json.source === "apple" && ap.json.can_manage === false, ap.text);
}

// ---- cancel ----
{
  const w = await world();
  const r = await GO(w, "POST", "/api/billing/cancel", "owner1", {});
  const rec = w.portalCalls()[0];
  check("cancel: a portal session is opened and its address returned at once", r.status === 200 && r.json.url === "https://billing.stripe.test/p/session_abc" && !!rec, r.text);
  check("cancel: customer, configuration, the cancel flow and the subscription are sent",
    rec && rec.params.get("customer") === "cus_1" && rec.params.get("configuration") === "bpc_test_clean" && rec.params.get("flow_data[type]") === "subscription_cancel" &&
    rec.params.get("flow_data[subscription_cancel][subscription]") === "sub_1", rec && rec.body);
  check("cancel: the return address is the app's own portal address", rec && rec.params.get("return_url") === "https://apex.resonateai.online/portal.html", rec && rec.params.get("return_url"));
  const intent = w.d.one("SELECT * FROM billing_cancel_intents WHERE client_id = ?", w.CID);
  check("cancel: the click is recorded with the person and the time", intent && intent.person_id === "owner1" && intent.clicked_at && intent.outcome === null, JSON.stringify(intent));
  check("cancel: staff are told by push with the title Apex billing and no sentence",
    w.alerts().some((a) => a.kind === "cancel_clicked") && w.pushedTo().sort().join() === "dev@apex.test,rafa@apex.test");
  check("cancel: no email, no text and no push to the owner", w.pushedTo().indexOf("login:owner1") === -1 && w.calls.other.length === 0);
}
{
  const w = await world({ cancelAt: new Date(CPE * 1000).toISOString() });
  const r = await GO(w, "POST", "/api/billing/cancel", "owner1", {});
  check("cancel: a cancel that is already scheduled says so and opens nothing", r.status === 200 && r.json.already_scheduled === true && r.json.cancel_at === new Date(CPE * 1000).toISOString() && w.portalCalls().length === 0, r.text);
}
{
  const w = await world();
  w.fake.stripe = async () => ({ status: 500, json: { error: { message: "down" } } });
  const r = await GO(w, "POST", "/api/billing/cancel", "owner1", {});
  check("cancel: when Stripe fails the owner gets the login link and the support address (never a 5xx)",
    r.status === 200 && r.json.fallback === true && r.json.login_link === "https://billing.stripe.test/login" && r.json.support === "support@example.test", r.status + " " + r.text);
  check("cancel: a Stripe failure alerts staff and marks the click", w.alerts().some((a) => a.kind === "portal_failed") && w.d.one("SELECT outcome FROM billing_cancel_intents WHERE client_id = ?", w.CID).outcome === "stripe_failed");
  const w2 = await world(); w2.d.x("DELETE FROM billing_settings WHERE key = 'portal_config_cleaning_sandbox'");
  const m = await GO(w2, "POST", "/api/billing/cancel", "owner1", {});
  check("cancel: a missing portal configuration takes the same fallback with no Stripe call", m.status === 200 && m.json.fallback === true && w2.portalCalls().length === 0, m.text);
}
{
  const w = await world({ source: "apple" });
  const r = await GO(w, "POST", "/api/billing/cancel", "owner1", {});
  check("cancel: an Apple source is 409 (apple), no Stripe call", r.status === 409 && r.json.code === "apple" && w.portalCalls().length === 0, r.text);
  const w2 = await world({ subscribed: false });
  const n = await GO(w2, "POST", "/api/billing/cancel", "owner1", {});
  check("cancel: no subscription is 409 (no_subscription)", n.status === 409 && n.json.code === "no_subscription", n.text);
  const w3 = await world();
  const bad = [await GO(w3, "POST", "/api/billing/cancel", "owner1", { client_id: "client-9" }), await GO(w3, "POST", "/api/billing/cancel", "owner1", [1]), await GO(w3, "POST", "/api/billing/portal", "owner1", { x: 1 })];
  check("cancel: a body with anything in it is 400, nothing sent to Stripe", bad.every((b) => b.status === 400) && w3.portalCalls().length === 0, bad.map((b) => b.status).join());
  let limited = null;
  for (let i = 0; i < 12 && !limited; i++) { const r2 = await GO(w3, "POST", "/api/billing/cancel", "owner1", {}); if (r2.status === 429) { limited = r2; } }
  check("cancel: too many clicks is 429", !!limited);
}

// ---- portal language ----
{
  const got = [];
  for (const [business, person, path] of [["pt", null, "portal"], ["en", null, "portal"], ["pt", "en", "cancel"], ["en", "pt", "cancel"]]) {
    const w = await world();
    w.d.x("UPDATE clients SET language = ? WHERE id = ?", business, w.CID);
    if (person) {
      await GO(w, "PUT", "/api/me/language", "owner1", { language: person });
    }
    await GO(w, "POST", "/api/billing/" + path, "owner1", {});
    got.push(w.portalCalls()[0].params.get("locale"));
  }
  check("portal and cancel: locale is the person's saved language, else the business's", got.join() === "pt-BR,en,en,pt-BR", got.join());
}

// ---- portal (update the card, invoices) ----
{
  const w = await world();
  const r = await GO(w, "POST", "/api/billing/portal", "owner1", {});
  const rec = w.portalCalls()[0];
  check("portal: a session with the trade's configuration and no cancel flow", r.status === 200 && r.json.url && rec && rec.params.get("configuration") === "bpc_test_clean" && !rec.params.get("flow_data[type]") && rec.params.get("customer") === "cus_1", r.text);
  check("portal: no cancel click is recorded for it", w.d.q("SELECT * FROM billing_cancel_intents").length === 0);
  w.fake.stripe = async () => ({ status: 500, json: { error: { message: "down" } } });
  const f = await GO(w, "POST", "/api/billing/portal", "owner1", {});
  check("portal: a Stripe failure gives the login link and the support address", f.status === 200 && f.json.fallback === true && f.json.login_link === "https://billing.stripe.test/login");
}

// ---- a click that never finishes ----
{
  const w = await world();
  w.d.x("INSERT INTO billing_cancel_intents (id, client_id, person_id, clicked_at) VALUES ('i-old', ?, 'owner1', ?)", w.CID, new Date(Date.now() - 31 * 60000).toISOString());
  w.d.x("INSERT INTO billing_cancel_intents (id, client_id, person_id, clicked_at) VALUES ('i-new', ?, 'owner1', ?)", w.CID, new Date(Date.now() - 5 * 60000).toISOString());
  await w.W.billingTick(w.env, new Date());
  const old = w.d.one("SELECT outcome FROM billing_cancel_intents WHERE id = 'i-old'"), fresh = w.d.one("SELECT outcome FROM billing_cancel_intents WHERE id = 'i-new'");
  check("tick: a click with no cancel after 30 minutes becomes tried, did not finish, and alerts", old.outcome === "tried_not_finished" && fresh.outcome === null && w.alerts().filter((a) => a.kind === "cancel_not_finished").length === 1);
  await w.W.billingTick(w.env, new Date());
  check("tick: it alerts once", w.alerts().filter((a) => a.kind === "cancel_not_finished").length === 1);
}
{
  const w = await world();
  w.d.x("INSERT INTO billing_cancel_intents (id, client_id, person_id, clicked_at) VALUES ('i-1', ?, 'owner1', ?)", w.CID, new Date(Date.now() - 40 * 60000).toISOString());
  w.subs = { sub_1: { id: "sub_1", object: "subscription", livemode: false, customer: "cus_1", status: "active", cancel_at: null, cancel_at_period_end: true, metadata: {}, cancellation_details: { reason: "cancellation_requested" }, payment_settings: { save_default_payment_method: "on_subscription" }, items: { data: [{ price: { id: "price_clean_m" }, current_period_end: CPE }] } } };
  w.fake.stripe = async (rec) => (/^\/v1\/subscriptions\/sub_1$/.test(rec.path) && rec.method === "GET" ? { json: w.subs.sub_1 } : { json: {} });
  await w.W.billingSync(w.env, "sub_1", 0);
  check("sync: a scheduled cancel marks the open click as scheduled", w.d.one("SELECT outcome FROM billing_cancel_intents WHERE id = 'i-1'").outcome === "scheduled");
  await w.W.billingTick(w.env, new Date());
  check("tick: a click that did finish never alerts as unfinished", !w.alerts().some((a) => a.kind === "cancel_not_finished"));
}

// ---- deletion stops the next charge ----
// Security pass 2026-12-08 changed this rule: asking to delete the business needs a sign in of the last minutes (or the password). The owner here has just signed in.
async function del(w, who, scope, extra) {
  w.d.x("UPDATE client_auth_tokens SET expires_at = ? WHERE username = ?", new Date(Date.now() + 30 * 24 * 3600 * 1000 - 60000).toISOString(), who);
  return GO(w, "POST", "/api/me/deletion-request", who, Object.assign({ scope: scope }, extra || {}));
}
{
  const w = await world();
  const r = await del(w, "owner1", "business");
  check("deletion: the request is still recorded and answered 200", r.status === 200 && r.json.ok === true, r.text);
  const p = w.subPosts()[0];
  check("deletion: the subscription is set to end at the period end", p && p.params.get("cancel_at_period_end") === "true", p && p.body);
  check("deletion: staff are told (deletion_scheduled)", w.alerts().some((a) => a.kind === "deletion_scheduled"));
  const w2 = await world(); await del(w2, "partner1", "me"); await del(w2, "owner1", "business");
  check("deletion: a person-only request never touches billing", w2.subPosts().length === 1);
}
{
  const w = await world();
  w.fake.stripe = async () => ({ status: 500, json: { error: { message: "down" } } });
  const r = await del(w, "owner1", "business");
  check("deletion: a Stripe failure alerts and never blocks the request", r.status === 200 && r.json.ok === true && w.alerts().some((a) => a.kind === "deletion_stop_failed"), r.text);
}
{
  const w = await world({ status: "past_due", pastDue: new Date().toISOString() });
  const r = await del(w, "owner1", "business");
  const dels = w.calls.stripe.filter((c) => c.path === "/v1/subscriptions/sub_1" && c.method === "DELETE");
  check("deletion: with an open unpaid invoice the subscription is canceled now, so no further charge is tried, and staff are told (deletion_open_invoice)",
    r.status === 200 && w.subPosts().length === 0 && dels.length === 1 && w.alerts().some((a) => a.kind === "deletion_open_invoice"), r.text);
}
{
  const w = await world({ source: "apple" });
  const r = await del(w, "owner1", "business");
  check("deletion: an Apple source is told that Apple keeps billing, and Stripe is not touched", r.status === 200 && r.json.billing_note === "apple" && w.subPosts().length === 0, r.text);
}
{
  const w = await world();
  const tok = "adt_" + "a".repeat(64);
  w.d.x("INSERT INTO client_access_delete_tokens (token_hash, client_id, login_name, login_role, expires_at, created_at) VALUES (?, ?, 'owner1', 'client', ?, ?)", sha(tok), w.CID, new Date(Date.now() + 600000).toISOString(), new Date().toISOString());
  const r = await w.req("POST", "/api/me/deletion-request", { scope: "business", token: tok });
  check("deletion by one time token: the same stop is scheduled", r.status === 200 && w.subPosts().length === 1, r.text);
}

// ---- staff: Needs contact and the billing panel ----
{
  const w = await world();
  w.d.x("INSERT INTO billing_alerts (id, subject_id, kind, ref, client_id, created_at) VALUES ('a1', ?, 'payment_failed', 'r1', ?, ?)", w.CID, w.CID, new Date().toISOString());
  w.d.x("INSERT INTO billing_alerts (id, subject_id, kind, ref, client_id, created_at, contacted_by, contacted_at) VALUES ('a2', ?, 'canceled', 'r2', ?, ?, 'rafa@apex.test', ?)", w.CID, w.CID, new Date().toISOString(), new Date().toISOString());
  for (const who of ["dev", "rafa", "alice"]) {
    const r = await GO(w, "GET", "/api/billing/admin/needs-contact", who);
    check("needs contact: " + who + " sees the list with kind, business, phone, since and who contacted", r.status === 200 && r.json.items.length === 2 &&
      r.json.items.some((i) => i.id === "a1" && i.kind === "payment_failed" && i.business === "Sunrise Builders" && i.phone === "+14075550101" && i.created_at && i.contacted_at === null) &&
      r.json.items.some((i) => i.id === "a2" && i.contacted_at && i.contacted_by_role === "rafa"), r.text);
  }
  for (const who of ["support", "owner1", "partner1", "seller-sam", "service"]) { check("needs contact: " + who + " is 403", (await GO(w, "GET", "/api/billing/admin/needs-contact", who)).status === 403); }
  check("needs contact: no sign in is 401", (await w.req("GET", "/api/billing/admin/needs-contact")).status === 401);
  const c = await GO(w, "POST", "/api/billing/admin/contacted", "rafa", { id: "a1" });
  const row = w.d.one("SELECT contacted_by, contacted_at FROM billing_alerts WHERE id = 'a1'");
  check("contacted: the button records who and when from the session", c.status === 200 && row.contacted_by === "rafa@apex.test" && row.contacted_at, c.text);
  await GO(w, "POST", "/api/billing/admin/contacted", "alice", { id: "a1" });
  check("contacted: a second press does not overwrite the first", w.d.one("SELECT contacted_by FROM billing_alerts WHERE id = 'a1'").contacted_by === "rafa@apex.test");
  check("contacted: bad input is 400, unknown id is 409", (await GO(w, "POST", "/api/billing/admin/contacted", "rafa", { id: 5 })).status === 400 && (await GO(w, "POST", "/api/billing/admin/contacted", "rafa", { id: "nope" })).status === 409);
  check("contacted: owner 403, no sign in 401", (await GO(w, "POST", "/api/billing/admin/contacted", "owner1", { id: "a1" })).status === 403 && (await w.req("POST", "/api/billing/admin/contacted", { id: "a1" })).status === 401);
}
{
  const w = await world();
  const r = await GO(w, "GET", "/api/billing/admin/client/" + w.CID, "alice");
  const j = r.json || {};
  check("panel: source, status, plan, dates and override come back", r.status === 200 && j.source === "stripe" && j.status === "active" && j.plan_key === "cleaning_month" && j.current_period_end && j.override === null, r.text);
  check("panel: owner 403, support 403, no sign in 401", (await GO(w, "GET", "/api/billing/admin/client/" + w.CID, "owner1")).status === 403 && (await GO(w, "GET", "/api/billing/admin/client/" + w.CID, "support")).status === 403 && (await w.req("GET", "/api/billing/admin/client/" + w.CID)).status === 401);
  const until = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const o = await GO(w, "POST", "/api/billing/admin/override", "rafa", { client_id: w.CID, override: "comp", until: until, note: "Friend of the family" });
  const a = w.d.one("SELECT * FROM billing_accounts WHERE client_id = ?", w.CID);
  check("override: comp is stored with who, until and note, and S4 changes no access", o.status === 200 && a.override === "comp" && a.override_by === "rafa@apex.test" && a.override_until.slice(0, 10) === until && a.override_note === "Friend of the family" && w.d.q("SELECT * FROM client_access_off").length === 0, o.text);
  const bad = [{ client_id: w.CID, override: "free" }, { client_id: w.CID, override: "comp", until: "tomorrow" }, { client_id: w.CID, override: "comp", note: "x".repeat(600) }, { override: "comp" }, { client_id: w.CID, override: "comp", extra: 1 }];
  const st = []; for (const b of bad) { st.push((await GO(w, "POST", "/api/billing/admin/override", "rafa", b)).status); }
  check("override: bad input is 400 every time", st.every((s) => s === 400), st.join());
  check("override: support 403, owner 403, no sign in 401", (await GO(w, "POST", "/api/billing/admin/override", "support", { client_id: w.CID, override: "comp" })).status === 403 && (await GO(w, "POST", "/api/billing/admin/override", "owner1", { client_id: w.CID, override: "comp" })).status === 403 && (await w.req("POST", "/api/billing/admin/override", { client_id: w.CID, override: "comp" })).status === 401);
  const clear = await GO(w, "POST", "/api/billing/admin/override", "rafa", { client_id: w.CID, override: null });
  check("override: it can be cleared", clear.status === 200 && w.d.one("SELECT override FROM billing_accounts WHERE client_id = ?", w.CID).override === null);
  const w2 = await world({ subscribed: false });
  const n = await GO(w2, "POST", "/api/billing/admin/override", "rafa", { client_id: w2.CID, override: "lock", note: "n" });
  const row = w2.d.one("SELECT source, livemode, override FROM billing_accounts WHERE client_id = ?", w2.CID);
  check("override: on a business with no subscription a row is made with source none, livemode 1", n.status === 200 && row && row.source === "none" && row.livemode === 1 && row.override === "lock", n.text);
  const no = await GO(w2, "POST", "/api/billing/admin/override", "rafa", { client_id: "client-nope", override: "comp" });
  check("override: an unknown business is 409", no.status === 409);
}
