// Phase S6: after the owner cancels. The ended state, who gets in, what an ended session may do,
// restart, and the proof that nothing is erased. The REAL Worker through its default export fetch,
// in memory, with a fake Stripe. Nothing real is called or sent.
//
//   node scripts/test-billing-ended.mjs
import { newBilling, check, sha } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};

const DAY = 86400000;
const iso = (d) => new Date(Date.now() + d * DAY).toISOString();
const KEY = "billing-token-key-for-tests-0123456789";

async function world(o) {
  o = o || {};
  const w = await newBilling({ env: Object.assign({ DOC_PDF_SECRET: "doc-secret-1234567890", BILLING_TOKEN_KEY: KEY }, o.env || {}) });
  await w.staff();
  Object.keys(w.W.PUBLIC_READ_HITS).forEach(function (k) { delete w.W.PUBLIC_READ_HITS[k]; });
  w.openSandbox();
  w.setting("portal_config_cleaning_sandbox", "bpc_test_clean");
  w.setting("grace_days", "7");
  w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", w.CID);
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES ('p-owner', ?, 'client', 'Pat Owner', '+14075550101', 'owner1', 'active')", w.CID);
  for (const l of [["partner1", "partner"], ["money1", "staff_finance"], ["staff1", "staff"]]) {
    w.d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (?, ?, 'x', 0, ?, ?)", l[0], w.CID, l[1], l[0]);
    w.tokens[l[0]] = "capt_" + sha("tok-" + l[0]).slice(0, 40);
    w.d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, ?, ?, ?)", sha(w.tokens[l[0]]), w.CID, l[0], iso(1));
  }
  w.d.x("INSERT INTO users (email, role, client_id) VALUES ('boss@gmail.test', 'client', ?)", w.CID);
  w.tokens.google = await w.google.token("boss@gmail.test", Math.floor(Date.now() / 1000) + 3600);
  w.acct = function (f) {
    const a = Object.assign({ status: "canceled", reason: "cancellation_requested", periodEnd: iso(-1) }, f || {});
    w.d.x("DELETE FROM billing_accounts WHERE client_id = ?", w.CID);
    w.d.x("INSERT INTO billing_accounts (client_id, plan_key, source, livemode, status, past_due_since, current_period_end, created_at) VALUES (?, 'cleaning_month', 'stripe', 0, ?, ?, ?, datetime('now'))", w.CID, a.status, a.pastDue || null, a.periodEnd);
    w.d.x("DELETE FROM billing_stripe WHERE client_id = ?", w.CID);
    w.d.x("INSERT INTO billing_stripe (client_id, stripe_customer_id, stripe_subscription_id, price_id, status, cancel_reason) VALUES (?, 'cus_1', 'sub_1', 'price_clean_m', ?, ?)", w.CID, a.status, a.reason);
  };
  w.sw = () => w.d.one("SELECT * FROM client_access_off WHERE client_id = ?", w.CID);
  w.row = () => w.d.one("SELECT * FROM billing_accounts WHERE client_id = ?", w.CID);
  w.hist = () => w.d.q("SELECT action, source, by FROM client_access_history WHERE client_id = ? ORDER BY at, rowid", w.CID);
  w.apply = () => w.W.billingApplyAccess(w.env, w.CID);
  w.go = (m, p, b, who) => w.req(m, p, b, { who: who });
  return w;
}
const src = (w) => { const s = w.sw(); return s ? s.source : null; };

// ---- who becomes ended, and the dates ----
{
  const w = await world(); w.acct(); await w.apply();
  const r = w.row();
  check("owner requested cancel: the switch row is source ended, with a history row", src(w) === "ended" && w.hist().length === 1 && w.hist()[0].action === "off" && w.hist()[0].source === "ended", JSON.stringify(w.hist()));
  const end = Date.parse(r.ended_at);
  check("dates: ended_at is the end of the paid month; records kept 1 year, pictures 90 days after it",
    r.ended_at === w.d.one("SELECT current_period_end c FROM billing_accounts").c && Math.round((Date.parse(r.pictures_erase_after) - end) / DAY) === 90 &&
    new Date(r.records_erase_after).getUTCFullYear() === new Date(r.ended_at).getUTCFullYear() + 1 && new Date(r.records_erase_after).getUTCMonth() === new Date(r.ended_at).getUTCMonth(), JSON.stringify(r));
  const first = r.records_erase_after;
  await w.apply(); await w.apply();
  check("running again writes one history row and keeps the dates", w.hist().length === 1 && w.row().records_erase_after === first);
}
{
  const w = await world(); w.acct({ reason: "payment_failed" }); await w.apply();
  const r = w.row();
  check("a nonpayment cancel stays a billing lock with no erase dates", src(w) === "billing" && r.ended_at === null && r.records_erase_after === null && r.pictures_erase_after === null, JSON.stringify(r));
  const n = await world(); n.acct({ reason: null }); await n.apply();
  check("a cancel with no stated reason is not an owner cancel", src(n) === "billing" && n.row().ended_at === null);
}
{
  const w = await world(); w.acct({ status: "past_due", pastDue: iso(-10), reason: null }); await w.apply();
  check("(setup) a past due business is a billing off first", src(w) === "billing");
  w.acct({ status: "canceled", reason: "cancellation_requested" }); await w.apply();
  check("a billing row is converted to ended when the owner's cancel finishes, with history", src(w) === "ended" && w.hist().map((h) => h.action + ":" + h.source).join() === "off:billing,off:ended", JSON.stringify(w.hist()));
  const s = await world(); s.acct();
  await s.W.clientAccessSet(s.env, s.CID, true, { by: "rafa@apex.test", role: "rafa" }, "staff");
  await s.apply();
  check("a staff row is never converted to ended", src(s) === "staff");
  const e = await world(); e.acct(); await e.apply();
  await e.W.clientAccessSet(e.env, e.CID, true, { by: "rafa@apex.test", role: "rafa" }, "staff");
  check("a staff turn off over ended converts the row to staff, with history", src(e) === "staff" && e.hist().map((h) => h.action + ":" + h.source).join() === "off:ended,off:staff", JSON.stringify(e.hist()));
  const c = await world(); c.acct(); await c.apply();
  c.acct({ status: "active", reason: null }); await c.apply();
  check("a billing turn on works for an ended row (active again), and the dates are cleared", src(c) === null && c.row().ended_at === null && c.row().records_erase_after === null && c.row().pictures_erase_after === null && c.hist().map((h) => h.action).join() === "off,on", JSON.stringify(c.hist()) + JSON.stringify(c.row()));
}

// ---- staff: no turn on for ended ----
{
  const w = await world(); w.acct(); await w.apply();
  const v = await w.go("GET", "/api/clients/" + w.CID + "/access-switch", undefined, "rafa");
  check("staff control: an ended business shows its source and is not offered turn on (it can be kept off)", v.status === 200 && v.json.source === "ended" && v.json.offer_turn_on === false && v.json.offer_keep_off === true, v.text);
  const on = await w.go("POST", "/api/clients/" + w.CID + "/access-switch", { off: false, confirm: true }, "rafa");
  check("staff turn on of an ended business is refused with 409, nothing changes", on.status === 409 && src(w) === "ended", on.status + " " + on.text);
  const off = await w.go("POST", "/api/clients/" + w.CID + "/access-switch", { off: true, confirm: true }, "rafa");
  check("staff off wins over ended", off.status === 200 && src(w) === "staff");
}

// ---- who gets in ----
{
  const w = await world(); w.acct(); await w.apply();
  const o = await w.go("GET", "/api/role", undefined, "owner1");
  check("ended: the owner session is let in and flagged ended", o.status === 200 && o.json.ended === true && o.json.role === "client", o.status + " " + o.text);
  const g = await w.go("GET", "/api/role", undefined, "google");
  check("ended: a Google owner is let in, flagged ended", g.status === 200 && g.json.ended === true, g.status + " " + g.text);
  for (const who of ["partner1", "money1", "staff1", "seller-sam"]) {
    const r = await w.go("GET", "/api/role", undefined, who);
    check("ended: " + who + " gets the talk to the account owner screen", r.status === 403 && r.json.code === "account_off" && r.json.screen === "billing" && r.json.billing_owner === false && r.json.billing_kind === "ended" && !r.json.billing_token, r.status + " " + r.text);
  }
  const x = await world(); x.acct(); await x.apply();
  const none = await x.go("GET", "/api/role", undefined, "owner1");
  check("a billing lock (not ended) still refuses the owner", (await (async () => { const b = await world(); b.acct({ reason: "payment_failed" }); await b.apply(); return b.go("GET", "/api/role", undefined, "owner1"); })()).status === 403 && none.status === 200);
}

// ---- the gate: reads, writes, and the few exceptions ----
{
  const w = await world(); w.acct(); await w.apply();
  const B = "/api/clients/" + w.CID;
  const leads0 = w.d.one("SELECT COUNT(*) n FROM gm_leads").n;
  const reads = [["GET", "/api/portal/me"], ["GET", B], ["GET", B + "/gm/leads"], ["GET", B + "/gm/jobs"], ["GET", B + "/gm/finance"], ["GET", B + "/invoices"], ["GET", B + "/documents"], ["GET", B + "/documents/doc1/file"], ["GET", "/api/billing/status"], ["GET", "/api/me/passkeys"]];
  const readOut = [];
  for (const [m, p] of reads) { const r = await w.go(m, p, undefined, "owner1"); readOut.push([p, r.status]); }
  check("ended: reads of the business's own records, the download and the billing status pass the gate", readOut.every(([p, s]) => s !== 403), JSON.stringify(readOut.filter(([p, s]) => s === 403)));
  const paid = ["gm/stripe/status", "gm/stripe/tap", "gm/meta/status", "gm/thumbtack/status", "gm/thumbtack/phones", "gm/abc/status", "gm/abc/orders", "gm/abc/diagnose", "gm/abc/drafts", "gm/abc/item", "gm/wizard", "gm/wizard/license", "gm/wizard/logo-proxy"];
  const paidOut = [];
  for (const p of paid) { const r = await w.go("GET", B + "/" + p, undefined, "owner1"); paidOut.push([p, r.status]); }
  check("ended: reads that write or call a paid service are refused (403)", paidOut.every(([p, s]) => s === 403), JSON.stringify(paidOut));
  const writes = [["POST", B + "/gm/leads", { cliente: "X" }], ["PUT", B + "/work-settings", {}], ["POST", B + "/logo", {}], ["POST", B + "/help-request", {}], ["POST", "/api/push/subscribe", { subscription: {} }],
    ["POST", "/api/auth/client-change-password", { new_password: "another-Pass-77" }], ["POST", "/api/auth/client-link-google", {}], ["POST", "/api/gm/people", {}], ["POST", "/api/billing/cancel", {}], ["POST", "/api/billing/portal", {}],
    ["POST", B + "/gm/stripe/connect", {}], ["DELETE", B + "/blocked-ranges/x", undefined], ["PUT", B + "/goals", {}], ["POST", "/api/gm/seller-login-requests", {}]];
  const writeOut = [];
  for (const [m, p, b] of writes) { const r = await w.go(m, p, b, "owner1"); writeOut.push([m + " " + p, r.status]); }
  check("ended: no write succeeds (every route that is not an exception is 403)", writeOut.every(([p, s]) => s === 403), JSON.stringify(writeOut.filter(([p, s]) => s !== 403)));
  check("ended: nothing was written by any of it", w.d.one("SELECT COUNT(*) n FROM gm_leads").n === leads0);
  const ac = await w.go("POST", "/api/me/adult-confirm", { confirmed: true }, "owner1");
  check("ended: adult confirm works", ac.status === 200, ac.status + " " + ac.text);
  // Security pass 2026-12-08 changed this rule: asking to delete the business needs a sign in of the last minutes (or the password). The owner here has just signed in.
  w.d.x("UPDATE client_auth_tokens SET expires_at = ? WHERE username = 'owner1'", new Date(Date.now() + 30 * 24 * 3600 * 1000 - 60000).toISOString());
  const del = await w.go("POST", "/api/me/deletion-request", { scope: "business" }, "owner1");
  check("ended: the deletion request works", del.status === 200, del.status + " " + del.text);
  const out = await w.go("POST", "/api/auth/client-logout", {}, "owner1");
  check("ended: logout works", out.status === 200, out.status + " " + out.text);
}

// ---- restart ----
function stripeFor(w) {
  w.stripeFake();
  w.sessionsMade = () => Object.keys(w.sessions).length;
}
{
  const w = await world(); w.acct(); await w.apply(); stripeFor(w);
  check("restart: no sign in is 401", (await w.req("POST", "/api/billing/restart", {})).status === 401);
  for (const who of ["partner1", "money1", "staff1", "seller-sam", "dev", "rafa", "alice", "support"]) { check("restart: " + who + " is 403", (await w.go("POST", "/api/billing/restart", {}, who)).status === 403); }
  check("restart: a body with anything in it is 400", (await w.go("POST", "/api/billing/restart", { plan_key: "x" }, "owner1")).status === 400 && w.sessionsMade() === 0);
  const unticked = await w.go("POST", "/api/billing/restart", {}, "owner1");
  check("restart: without the renewal consent and the 18 or over tick it is refused with no checkout", unticked.status === 400 && unticked.json.code === "consent_required" && w.sessionsMade() === 0, unticked.text);
  const r = await w.go("POST", "/api/billing/restart", { renewal_consent: true, adult_business: true }, "owner1");
  const s = Object.values(w.sessions)[0];
  check("restart: a Checkout session is made for the plan on the billing account", r.status === 200 && /^https:\/\//.test(r.json.url || "") && s && s.price === "price_clean_m", r.text);
  const row = w.d.one("SELECT * FROM billing_signups WHERE kind = 'restart'");
  check("restart: a billing_signups row of kind restart is bound to the same client id and the owner person", row && row.client_id === w.CID && row.person_id === "p-owner" && row.plan_key === "cleaning_month" && s.client_reference_id === row.id, JSON.stringify(row));
  let limited = null;
  for (let i = 0; i < 12 && !limited; i++) { const x = await w.go("POST", "/api/billing/restart", { renewal_consent: true, adult_business: true }, "owner1"); if (x.status === 429) { limited = x; } }
  check("restart: too many presses is 429", !!limited);
}
{
  const n = await world(); n.acct({ status: "active", reason: null }); await n.apply(); stripeFor(n);
  const r = await n.go("POST", "/api/billing/restart", { renewal_consent: true, adult_business: true }, "owner1");
  check("restart: a business that is not ended is 409 (not_ended)", r.status === 409 && r.json.code === "not_ended" && n.sessionsMade() === 0, r.text);
  const p = await world(); p.acct({ reason: "payment_failed" }); await p.apply(); stripeFor(p);
  const pr = await p.go("POST", "/api/billing/restart", {}, "owner1");
  check("restart: a nonpayment lock is not restarted here (409)", pr.status === 403 || pr.status === 409, String(pr.status));
  const a = await world(); a.acct(); await a.apply(); stripeFor(a); a.d.x("DELETE FROM billing_plans");
  const ar = await a.go("POST", "/api/billing/restart", {}, "owner1");
  check("restart: a plan that is not on sale is 409 (plan_unavailable)", ar.status === 409 && ar.json.code === "plan_unavailable", ar.text);
  const f = await world(); f.acct(); await f.apply(); stripeFor(f); f.stripeFail.create = true;
  const fr = await f.go("POST", "/api/billing/restart", { renewal_consent: true, adult_business: true }, "owner1");
  check("restart: a Stripe failure is a plain refusal, never a 5xx", fr.status === 400 && fr.status < 500 && fr.json.code === "checkout_failed", fr.status + " " + fr.text);
}
{
  // The whole walk: ended, restart, pay, fulfil by the webhook, back on, dates cleared, nothing created.
  const w = await world(); w.acct(); await w.apply(); stripeFor(w);
  const clientsBefore = w.d.one("SELECT COUNT(*) n FROM clients").n, peopleBefore = w.d.one("SELECT COUNT(*) n FROM login_people").n, metaBefore = w.d.one("SELECT COUNT(*) n FROM login_business_meta").n;
  const r = await w.go("POST", "/api/billing/restart", { renewal_consent: true, adult_business: true }, "owner1");
  const sid = Object.keys(w.sessions)[0];
  const subId = w.pay(sid);
  w.subs[subId].metadata = { signup_id: w.sessions[sid].client_reference_id, client_id: w.CID };
  const h = await w.hook(w.completedEvent(sid));
  check("restart: the paid event is accepted", h.status === 200, h.text);
  const st = w.d.one("SELECT state FROM billing_signups WHERE kind = 'restart'");
  check("restart: fulfil ends the row done and the subscription is the new one", st.state === "done" && w.d.one("SELECT stripe_subscription_id s, status FROM billing_stripe WHERE client_id = ?", w.CID).s === subId, JSON.stringify(st));
  check("restart: access is back on and the dates are cleared, history intact", src(w) === null && w.row().ended_at === null && w.row().records_erase_after === null && w.row().pictures_erase_after === null && w.hist().map((x) => x.action + ":" + x.source).join() === "off:ended,on:billing", JSON.stringify(w.hist()) + JSON.stringify(w.row()));
  check("restart: fulfil runs only billing steps (no business, no person, no cutover rows created)",
    w.d.one("SELECT COUNT(*) n FROM clients").n === clientsBefore && w.d.one("SELECT COUNT(*) n FROM login_people").n === peopleBefore && w.d.one("SELECT COUNT(*) n FROM login_business_meta").n === metaBefore);
}

// ---- nothing is erased ----
{
  const w = await world(); w.acct({ periodEnd: iso(-800) }); await w.apply();
  w.d.x("UPDATE billing_accounts SET records_erase_after = ?, pictures_erase_after = ? WHERE client_id = ?", iso(-400), iso(-700), w.CID);
  w.d.x("INSERT INTO gm_leads (id, client_id, cliente, telefone, estagio) VALUES ('l1', ?, 'Jordan', '8135550111', 'Estimate')", w.CID);
  const counts = () => [w.d.one("SELECT COUNT(*) n FROM gm_leads").n, w.d.one("SELECT COUNT(*) n FROM clients").n, w.d.one("SELECT COUNT(*) n FROM login_people").n, w.d.one("SELECT COUNT(*) n FROM billing_accounts").n].join();
  const before = counts();
  await w.W.billingTick(w.env, new Date()); await w.W.billingTick(w.env, new Date());
  check("nothing is erased when the dates have passed, and no warning goes out", counts() === before, counts() + " vs " + before);
  check("no alert is raised about erasing", !w.d.q("SELECT kind FROM billing_alerts").some((a) => /erase|delet/.test(a.kind)));
}
// ---- the same person, other businesses, other states ----
{
  const w = await world(); w.acct(); await w.apply();
  w.d.x("INSERT INTO clients (id, name, plan, status) VALUES ('client-2', 'Other Business', 'business_system', 'active')");
  w.d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role) VALUES ('owner2', 'client-2', 'x', 0, 'client')");
  w.tokens.owner2 = "capt_" + sha("tok-owner2").slice(0, 40);
  w.d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, 'client-2', 'owner2', ?)", sha(w.tokens.owner2), iso(1));
  const r = await w.go("GET", "/api/role", undefined, "owner2");
  check("another business is unaffected, and not flagged ended", r.status === 200 && !r.json.ended, r.text);
}
