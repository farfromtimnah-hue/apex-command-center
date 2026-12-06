// Phase S2: the billing webhook, the status sync, the alerts and the team size.
// The REAL Worker through its default export fetch, in memory, with a fake
// Stripe and fake push. Nothing real is called, nothing real is sent.
//
//   node scripts/test-billing-webhook.mjs
import { newBilling, check, sha } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};

const NOW = Math.floor(Date.now() / 1000);
function sub(o) {
  o = o || {};
  return {
    id: o.id || "sub_1", object: "subscription", livemode: !!o.live, customer: o.customer || "cus_1", status: o.status || "active",
    cancel_at: o.cancel_at || null, cancel_at_period_end: !!o.cap, metadata: o.metadata === undefined ? { signup_id: "sg_1" } : o.metadata,
    cancellation_details: o.reason ? { reason: o.reason } : null,
    payment_settings: o.noSave ? {} : { save_default_payment_method: "on_subscription" },
    items: { data: [{ price: { id: o.price || "price_clean_m", unit_amount: 9900, recurring: { interval: "month", interval_count: 1 } }, current_period_end: o.cpe || NOW + 86400 * 30 }] }
  };
}
function ev(type, obj, o) {
  o = o || {};
  return { id: o.id || ("evt_" + Math.random().toString(36).slice(2, 10)), object: "event", type: type, livemode: !!o.live, account: o.account, data: { object: obj } };
}
// A world with a business_system client that has a paid sign up row, a staff set and a fake Stripe holding `subs`.
async function world(o) {
  o = o || {};
  const w = await newBilling(); await w.staff();
  const live = !!o.live; if (live) { w.openLive(); } else { w.openSandbox(); }
  w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", w.CID);
  w.d.x("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, phone_e164, created_at) VALUES ('sg_1', 'signup', ?, 'p1', ?, 'done', 'cleaning_month', '+14075550999', datetime('now'))", w.CID, live ? 1 : 0);
  w.subs = {}; w.charges = {};
  w.fake.stripe = async (rec) => {
    let m = rec.path.match(/^\/v1\/subscriptions\/([^/]+)$/);
    if (m && rec.method === "GET") { return w.subs[m[1]] ? { json: w.subs[m[1]] } : { status: 404, json: { error: { message: "No such subscription" } } }; }
    if (m && rec.method === "POST") { w.subs[m[1]].payment_settings = { save_default_payment_method: "on_subscription" }; return { json: w.subs[m[1]] }; }
    m = rec.path.match(/^\/v1\/charges\/([^/]+)$/);
    if (m) { return w.charges[m[1]] ? { json: w.charges[m[1]] } : { status: 404, json: { error: { message: "No such charge" } } }; }
    m = rec.path.match(/^\/v1\/events\/([^/]+)$/);
    if (m) { return w.events && w.events[m[1]] ? { json: w.events[m[1]] } : { status: 404, json: { error: { message: "No such event" } } }; }
    return { json: {} };
  };
  w.sCalls = () => w.calls.stripe.filter((c) => c.path.indexOf("/v1/subscriptions/") === 0 && c.method === "GET").length;
  w.alerts = () => w.d.q("SELECT kind, ref, subject_id, pushed_at FROM billing_alerts ORDER BY created_at, rowid");
  return w;
}
const subRow = (w) => w.d.one("SELECT * FROM billing_stripe WHERE client_id = ?", w.CID);
const acct = (w) => w.d.one("SELECT * FROM billing_accounts WHERE client_id = ?", w.CID);

// ---- the doors: signature, time, mode, connected account ----
{
  const w = await world(); w.subs.sub_1 = sub();
  const e = ev("customer.subscription.updated", w.subs.sub_1);
  const bad = await w.hook(e, { badSig: true });
  check("webhook: a bad signature is 400 and nothing is stored", bad.status === 400 && w.d.q("SELECT * FROM billing_events").length === 0, bad.text);
  const old = await w.hook(e, { t: NOW - 3600 });
  check("webhook: an old timestamp is 400", old.status === 400 && w.d.q("SELECT * FROM billing_events").length === 0, String(old.status));
  const other = await w.hook(e, { secret: "whsec_not_ours" });
  check("webhook: another secret is 400", other.status === 400);
  const liveWithSandboxSecret = await w.hook(ev("customer.subscription.updated", sub({ live: true }), { live: true }), { secret: "whsec_sandbox" });
  check("webhook: a live event signed with the sandbox secret is 400", liveWithSandboxSecret.status === 400 && w.d.q("SELECT * FROM billing_events").length === 0, liveWithSandboxSecret.text);
  const sandboxWithLiveSecret = await w.hook(e, { secret: "whsec_live" });
  check("webhook: a sandbox event signed with the live secret is 400", sandboxWithLiveSecret.status === 400);
  const before = w.calls.stripe.length;
  const conn = await w.hook(ev("customer.subscription.updated", w.subs.sub_1, { account: "acct_connected" }));
  check("webhook: an event for a connected account is 200, ignored, no Stripe call, nothing stored", conn.status === 200 && w.calls.stripe.length === before && w.d.q("SELECT * FROM billing_events").length === 0 && !subRow(w), conn.text);
  const notJson = await w.req("POST", "/api/stripe/billing-webhook", "{not json", { headers: { "Stripe-Signature": "t=1,v1=x" } });
  check("webhook: a body that is not JSON is 400", notJson.status === 400);
  const oldRoute = await w.hook(e, { secret: "whsec_sandbox" });
  check("webhook: a valid sandbox event is accepted", oldRoute.status === 200, oldRoute.text);
  w.env.STRIPE_BILLING_SANDBOX_WEBHOOK_SECRET = "";
  const gone = await w.hook(ev("customer.subscription.updated", w.subs.sub_1), { secret: "" });
  check("webhook: with no secret set every call is 400 (an empty secret never verifies)", gone.status === 400);
}

// ---- the sync: reads Stripe, never trusts the event ----
{
  const w = await world(); w.subs.sub_1 = sub({ status: "active" });
  const r = await w.hook(ev("customer.subscription.created", sub({ status: "canceled" })));
  check("sync: the subscription is read from Stripe, not taken from the event (out of order)", r.status === 200 && subRow(w) && subRow(w).status === "active" && acct(w).status === "active", JSON.stringify(subRow(w)));
  check("sync: billing_stripe holds customer, subscription and price; billing_accounts holds plan, source, mode, period end",
    subRow(w).stripe_customer_id === "cus_1" && subRow(w).stripe_subscription_id === "sub_1" && subRow(w).price_id === "price_clean_m" && acct(w).plan_key === "cleaning_month" && acct(w).source === "stripe" && acct(w).livemode === 0 && acct(w).current_period_end === new Date((NOW + 86400 * 30) * 1000).toISOString());
  const ev1 = w.d.one("SELECT * FROM billing_events");
  check("webhook: the event is stored and marked processed after the work", ev1 && ev1.processed_at && ev1.attempts === 0 && ev1.livemode === 0);
  const n = w.sCalls();
  const same = ev("customer.subscription.updated", w.subs.sub_1, { id: ev1.event_id });
  const rep = await w.hook(same);
  check("webhook: a repeat of a processed event is 200 and does no work", rep.status === 200 && w.sCalls() === n);
}
{
  const w = await world(); w.subs.sub_1 = sub({ metadata: { client_id: w.CID } });
  await w.hook(ev("customer.subscription.created", w.subs.sub_1));
  check("sync: a metadata client id alone never finds a client (nothing written)", !subRow(w) && !acct(w));
  w.subs.sub_9 = sub({ id: "sub_9", metadata: { signup_id: "sg_nope" } });
  await w.hook(ev("customer.subscription.created", w.subs.sub_9));
  check("sync: an unrelated subscription writes nothing", !subRow(w) && w.d.q("SELECT * FROM billing_accounts").length === 0);
  w.subs.sub_8 = sub({ id: "sub_8", price: "price_unlisted" });
  await w.hook(ev("customer.subscription.created", w.subs.sub_8));
  check("sync: a price that is not in billing_plans is not touched", !subRow(w));
  w.subs.sub_7 = sub({ id: "sub_7", live: true });
  await w.hook(ev("customer.subscription.created", w.subs.sub_7));
  check("sync: a subscription whose mode differs from the event mode writes nothing", !subRow(w));
  w.d.x("DELETE FROM clients WHERE id = ?", w.CID);
  w.subs.sub_1 = sub({}); await w.hook(ev("customer.subscription.created", w.subs.sub_1));
  check("sync: never creates a row for a client id with no clients row", !subRow(w) && w.d.q("SELECT * FROM billing_accounts").length === 0);
}
{
  // A sandbox event against a live row.
  const w = await world({ live: true }); w.subs.sub_1 = sub({ live: true });
  await w.hook(ev("customer.subscription.created", w.subs.sub_1, { live: true }));
  check("sync: a live subscription is written with livemode 1", acct(w) && acct(w).livemode === 1);
  w.subs.sub_1 = sub({ live: false, status: "canceled" });
  await w.hook(ev("customer.subscription.updated", w.subs.sub_1, { live: false }), { secret: "whsec_sandbox" });
  check("sync: a sandbox event never changes a live row", acct(w).livemode === 1 && acct(w).status === "active" && subRow(w).status === "active");
}

// ---- replacing a subscription ----
{
  const w = await world(); w.subs.sub_1 = sub({ status: "canceled" });
  await w.hook(ev("customer.subscription.created", w.subs.sub_1));
  w.subs.sub_2 = sub({ id: "sub_2", customer: "cus_1", status: "active" });
  await w.hook(ev("customer.subscription.created", w.subs.sub_2));
  check("replace: an active subscription replaces a canceled one", subRow(w).stripe_subscription_id === "sub_2" && subRow(w).status === "active");
  w.subs.sub_3 = sub({ id: "sub_3", status: "canceled" });
  await w.hook(ev("customer.subscription.deleted", w.subs.sub_3));
  check("replace: a dead subscription never overwrites another", subRow(w).stripe_subscription_id === "sub_2" && w.alerts().filter((a) => a.kind === "sync_mismatch").length === 0);
  w.subs.sub_4 = sub({ id: "sub_4", status: "active" });
  await w.hook(ev("customer.subscription.created", w.subs.sub_4));
  check("replace: two live subscriptions alert sync_mismatch and write nothing", subRow(w).stripe_subscription_id === "sub_2" && w.alerts().some((a) => a.kind === "sync_mismatch" && a.ref === "sub_4"), JSON.stringify(w.alerts()));
}

// ---- status rules ----
{
  const w = await world(); w.subs.sub_1 = sub({ status: "past_due" });
  await w.hook(ev("customer.subscription.updated", w.subs.sub_1));
  const first = acct(w).past_due_since;
  check("status: past_due sets past_due_since when empty", !!first && acct(w).status === "past_due");
  w.subs.sub_1 = sub({ status: "unpaid" });
  await w.hook(ev("customer.subscription.updated", w.subs.sub_1));
  check("status: it is not moved while still past due or unpaid", acct(w).past_due_since === first);
  w.subs.sub_1 = sub({ status: "paused" });
  await w.hook(ev("customer.subscription.paused", w.subs.sub_1));
  check("status: another status leaves it alone", acct(w).past_due_since === first);
  w.subs.sub_1 = sub({ status: "active" });
  await w.hook(ev("customer.subscription.resumed", w.subs.sub_1));
  check("status: cleared only on active or trialing, and that raises recovered once", acct(w).past_due_since === null && w.alerts().filter((a) => a.kind === "recovered").length === 1);
  w.subs.sub_1 = sub({ status: "active", cap: true });
  await w.hook(ev("customer.subscription.updated", w.subs.sub_1));
  check("cancel: cancel_at_period_end stores the period end and raises cancel_scheduled", acct(w).cancel_at === acct(w).current_period_end && w.alerts().some((a) => a.kind === "cancel_scheduled"));
  w.subs.sub_1 = sub({ status: "active" });
  await w.hook(ev("customer.subscription.updated", w.subs.sub_1));
  check("cancel: reversed clears it and raises cancel_reversed", acct(w).cancel_at === null && w.alerts().some((a) => a.kind === "cancel_reversed"));
  w.subs.sub_1 = sub({ status: "canceled", reason: "cancellation_requested" });
  await w.hook(ev("customer.subscription.deleted", w.subs.sub_1));
  check("cancel: the reason is stored and canceled raises an alert", subRow(w).cancel_reason === "cancellation_requested" && w.alerts().some((a) => a.kind === "canceled"));
  const trial = await world(); trial.subs.sub_1 = sub({ status: "trialing" });
  await trial.hook(ev("customer.subscription.created", trial.subs.sub_1));
  check("trial: a trialing status is stored as read and writes no seat row", subRow(trial).status === "trialing" && trial.d.q("SELECT * FROM login_seat_policy").length === 0);
}
{
  const w = await world(); w.subs.sub_1 = sub({ noSave: true });
  await w.hook(ev("customer.subscription.created", w.subs.sub_1));
  const upd = w.calls.stripe.filter((c) => c.method === "POST" && c.path === "/v1/subscriptions/sub_1");
  check("sync: a subscription without save_default_payment_method gets one update", upd.length === 1 && /payment_settings%5Bsave_default_payment_method%5D=on_subscription/.test(upd[0].body), upd[0] && upd[0].body);
  await w.hook(ev("customer.subscription.updated", w.subs.sub_1));
  check("sync: and no second update once it is set", w.calls.stripe.filter((c) => c.method === "POST").length === 1);
}

// ---- invoices, charges, disputes ----
{
  const w = await world(); w.subs.sub_1 = sub();
  await w.hook(ev("customer.subscription.created", w.subs.sub_1));
  const nsubs = w.sCalls();
  await w.hook(ev("invoice.payment_failed", { id: "in_1", customer: "cus_1", parent: { subscription_details: { subscription: "sub_1" } } }));
  check("invoice: the subscription is read from parent.subscription_details.subscription", w.sCalls() === nsubs + 1 && w.alerts().some((a) => a.kind === "payment_failed" && a.ref === "in_1"));
  await w.hook(ev("invoice.payment_failed", { id: "in_2", customer: "cus_1", subscription: "sub_1" }));
  check("invoice: the old field subscription is used when there is no parent", w.alerts().some((a) => a.kind === "payment_failed" && a.ref === "in_2"));
  await w.hook(ev("invoice.payment_action_required", { id: "in_3", customer: "cus_1", subscription: "sub_1" }));
  check("invoice: payment_action_required raises bank_confirm_needed", w.alerts().some((a) => a.kind === "bank_confirm_needed" && a.ref === "in_3"));
  await w.hook(ev("invoice.upcoming", { customer: "cus_1", subscription: "sub_1", period_end: NOW + 5000 }));
  check("invoice: upcoming for a monthly plan raises nothing", !w.alerts().some((a) => a.kind === "renewal_coming"));
  w.d.x("UPDATE billing_stripe SET price_id = 'price_clean_y'");
  await w.hook(ev("invoice.upcoming", { customer: "cus_1", subscription: "sub_1", period_end: NOW + 5000 }));
  check("invoice: upcoming for a yearly plan raises renewal_coming", w.alerts().some((a) => a.kind === "renewal_coming"), JSON.stringify(w.alerts()));
  await w.hook(ev("invoice.paid", { id: "in_9", customer: "cus_x", subscription: "sub_unrelated" }));
  check("invoice: an invoice for a subscription that is not ours does nothing", !w.alerts().some((a) => a.ref === "in_9"));
  w.charges.ch_1 = { id: "ch_1", customer: "cus_1" };
  await w.hook(ev("charge.refunded", { id: "ch_1", customer: "cus_1" }));
  await w.hook(ev("charge.dispute.created", { id: "dp_1", charge: "ch_1" }));
  await w.hook(ev("radar.early_fraud_warning.created", { id: "issfr_1", charge: "ch_1" }));
  const kinds = w.alerts().map((a) => a.kind);
  check("charges: refund, dispute (charge read to find the customer) and fraud warning each raise one alert", ["refund", "dispute", "fraud_warning"].every((k) => kinds.indexOf(k) !== -1), kinds.join(","));
  w.charges.ch_2 = { id: "ch_2", customer: "cus_card_invoice" };
  const nAl = w.alerts().length;
  await w.hook(ev("charge.dispute.created", { id: "dp_2", charge: "ch_2" }));
  await w.hook(ev("charge.refunded", { id: "ch_2", customer: "cus_card_invoice" }));
  check("charges: a charge of a customer that is not a billing customer is ignored", w.alerts().length === nAl);
}

// ---- alerts: who gets the push, never twice ----
{
  const w = await world(); w.subs.sub_1 = sub();
  await w.hook(ev("customer.subscription.created", w.subs.sub_1));
  w.quietPush();
  const e = ev("invoice.payment_failed", { id: "in_5", customer: "cus_1", subscription: "sub_1" });
  await w.hook(e);
  check("alert: pushed only to the developer and rafa users, nobody else", JSON.stringify(w.pushedTo()) === JSON.stringify(["dev@apex.test", "rafa@apex.test"]), JSON.stringify(w.pushedTo()));
  const pushes = w.d.q("SELECT 1 FROM billing_alerts WHERE kind = 'payment_failed' AND ref = 'in_5'").length;
  w.quietPush();
  await w.hook(ev("invoice.payment_failed", { id: "in_5", customer: "cus_1", subscription: "sub_1" }));
  check("alert: the same alert never repeats (one row, no second push)", pushes === 1 && w.d.q("SELECT 1 FROM billing_alerts WHERE kind = 'payment_failed' AND ref = 'in_5'").length === 1 && w.pushedTo().length === 0);
}
{
  const w = await world(); w.subs.sub_1 = sub();
  w.d.x("DELETE FROM users WHERE role IN ('developer','rafa')");
  w.quietPush();
  await w.hook(ev("customer.subscription.created", w.subs.sub_1));
  await w.hook(ev("invoice.payment_failed", { id: "in_6", customer: "cus_1", subscription: "sub_1" }));
  check("alert: with no developer or rafa user an empty list pushes NOBODY (never everyone)", w.pushedTo().length === 0 && w.alerts().some((a) => a.ref === "in_6" && !a.pushed_at));
}
{
  const w = await world(); w.subs.sub_1 = sub();
  await w.hook(ev("customer.subscription.created", w.subs.sub_1));
  const a = await w.W.billingAlert(w.env, "bogus_kind", { subject_id: "x", ref: "r" });
  const b = await w.W.billingAlert(w.env, "refund", { subject_id: "x", ref: "" });
  check("alert: an unknown kind or an empty ref is refused (never empty or NULL)", a === false && b === false && w.d.q("SELECT * FROM billing_alerts WHERE subject_id = 'x'").length === 0);
}

// ---- alerts route ----
{
  const w = await world(); w.subs.sub_1 = sub();
  await w.hook(ev("customer.subscription.created", w.subs.sub_1));
  await w.hook(ev("invoice.payment_failed", { id: "in_7", customer: "cus_1", subscription: "sub_1" }));
  const none = await w.req("GET", "/api/billing/admin/alerts");
  const sup = await w.req("GET", "/api/billing/admin/alerts", undefined, { who: "support" });
  const ok = await w.req("GET", "/api/billing/admin/alerts", undefined, { who: "alice" });
  check("alerts route: not signed in 401, support 403, alice 200 with the list", none.status === 401 && sup.status === 403 && ok.status === 200 && ok.json.alerts.some((x) => x.kind === "payment_failed"), ok.text.slice(0, 200));
}

// ---- team size ----
{
  const w = await world(); w.subs.sub_1 = sub({ price: "price_clean_m" });
  await w.hook(ev("customer.subscription.created", w.subs.sub_1));
  let pol = w.d.one("SELECT * FROM login_seat_policy WHERE client_id = ?", w.CID);
  check("seats: a cleaning subscription gives 10, notice mode, set by billing", pol && pol.included_seats === 10 && pol.mode === "notice" && pol.set_by === "billing" && pol.hard_limit === null, JSON.stringify(pol));
  const c = await world(); c.subs.sub_1 = sub({ price: "price_cons_m" });
  await c.hook(ev("customer.subscription.created", c.subs.sub_1));
  pol = c.d.one("SELECT * FROM login_seat_policy WHERE client_id = ?", c.CID);
  check("seats: a construction subscription gives 5", pol && pol.included_seats === 5 && pol.set_by === "billing");
  const a = await world();
  a.d.x("INSERT INTO login_seat_policy (client_id, included_seats, mode, hard_limit, set_by, set_at) VALUES (?, 25, 'block', 30, 'Nicole', datetime('now'))", a.CID);
  a.subs.sub_1 = sub({ price: "price_clean_m" });
  await a.hook(ev("customer.subscription.created", a.subs.sub_1));
  pol = a.d.one("SELECT * FROM login_seat_policy WHERE client_id = ?", a.CID);
  check("seats: a row set by an admin is never changed", pol.included_seats === 25 && pol.mode === "block" && pol.set_by === "Nicole" && a.alerts().length === 0);
  const u = await world(); u.d.x("UPDATE billing_plans SET included_seats = 0 WHERE plan_key = 'cleaning_month'");
  u.subs.sub_1 = sub({ price: "price_clean_m" });
  await u.hook(ev("customer.subscription.created", u.subs.sub_1));
  check("seats: a plan row without a number from 1 to 500 writes nothing", u.d.q("SELECT * FROM login_seat_policy").length === 0 && !!subRow(u));
  const cons = await world(); cons.d.x("UPDATE clients SET plan = 'consulting' WHERE id = ?", cons.CID);
  cons.subs.sub_1 = sub({ price: "price_clean_m" });
  await cons.hook(ev("customer.subscription.created", cons.subs.sub_1));
  check("seats: a consulting business gets no seat row", cons.d.q("SELECT * FROM login_seat_policy").length === 0);
  // The upgrade path: a billing row follows the plan, and the people answer says by_billing.
  const p = await world(); p.subs.sub_1 = sub({ price: "price_clean_m" });
  await p.hook(ev("customer.subscription.created", p.subs.sub_1));
  p.subs.sub_1 = sub({ price: "price_cons_m" });
  await p.hook(ev("customer.subscription.updated", p.subs.sub_1));
  check("seats: a plan change moves a billing row to the new number; plan_key follows", p.d.one("SELECT included_seats FROM login_seat_policy").included_seats === 5 && acct(p).plan_key === "construction_month");
}
{
  const w = await world(); w.subs.sub_1 = sub();
  await w.hook(ev("customer.subscription.created", w.subs.sub_1));
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status) VALUES ('p-o', ?, 'client', 'Pat', '+14075550101', 'active')", w.CID);
  const r = await w.req("GET", "/api/gm/people", undefined, { who: "owner1" });
  check("seats: the people answer says by_billing true for a billing row", r.status === 200 && r.json.seats && r.json.seats.by_billing === true && r.json.seats.included === 10, r.text.slice(0, 300));
  w.d.x("UPDATE login_seat_policy SET set_by = 'Nicole'");
  const r2 = await w.req("GET", "/api/gm/people", undefined, { who: "owner1" });
  check("seats: and not for an admin row", r2.json.seats && !r2.json.seats.by_billing);
}

// ---- the retry and the daily sync ----
{
  const w = await world(); w.subs.sub_1 = sub();
  const e = ev("customer.subscription.created", w.subs.sub_1, { id: "evt_old" });
  w.events = { evt_old: e };
  const old = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  w.d.x("INSERT INTO billing_events (event_id, source, type, object_id, livemode, received_at, attempts) VALUES ('evt_old', 'stripe', 'customer.subscription.created', 'sub_1', 0, ?, 1)", old);
  w.d.x("INSERT INTO billing_events (event_id, source, type, object_id, livemode, received_at, attempts) VALUES ('evt_new', 'stripe', 'customer.subscription.created', 'sub_1', 0, datetime('now'), 0)");
  await w.W.billingEventRetry(w.env);
  const r1 = w.d.one("SELECT * FROM billing_events WHERE event_id = 'evt_old'");
  const r2 = w.d.one("SELECT * FROM billing_events WHERE event_id = 'evt_new'");
  check("retry: an unprocessed event older than 10 minutes is re-read and processed; a newer one is left", r1.processed_at && subRow(w) && !r2.processed_at && w.calls.stripe.some((c) => c.path === "/v1/events/evt_old"));
}
{
  const w = await world(); w.events = {};
  w.d.x("INSERT INTO billing_events (event_id, source, type, object_id, livemode, received_at, attempts) VALUES ('evt_bad', 'stripe', 'customer.subscription.created', 'sub_1', 0, ?, 8)", new Date(Date.now() - 3600000).toISOString());
  await w.W.billingEventRetry(w.env); await w.W.billingEventRetry(w.env); await w.W.billingEventRetry(w.env);
  const row = w.d.one("SELECT * FROM billing_events WHERE event_id = 'evt_bad'");
  check("retry: after 10 attempts it stops and alerts once", row.attempts === 10 && !row.processed_at && w.alerts().filter((a) => a.ref === "evt_bad").length === 1 && w.calls.stripe.filter((c) => c.path === "/v1/events/evt_bad").length === 2, JSON.stringify([row, w.calls.stripe.length]));
}
{
  const w = await world();
  for (let i = 1; i <= 7; i++) {
    w.d.x("INSERT INTO clients (id, name, plan, status) VALUES (?, ?, 'business_system', 'active')", "cx" + i, "Biz " + i);
    w.d.x("INSERT INTO billing_stripe (client_id, stripe_customer_id, stripe_subscription_id, price_id, status) VALUES (?, ?, ?, 'price_clean_m', 'active')", "cx" + i, "cus_x" + i, "sub_x" + i);
    w.d.x("INSERT INTO billing_accounts (client_id, source, livemode, status) VALUES (?, 'stripe', 0, 'active')", "cx" + i);
    w.subs["sub_x" + i] = sub({ id: "sub_x" + i, customer: "cus_x" + i, metadata: {} });
  }
  const fourHour = new Date(Date.UTC(2026, 11, 7, 8, 0, 0));
  const other = new Date(Date.UTC(2026, 11, 7, 8, 5, 0));
  await w.W.billingDailySync(w.env, fourHour);
  check("daily: nothing runs on the 4 hour tick", w.sCalls() === 0);
  await w.W.billingDailySync(w.env, other);
  check("daily: at most 5 subscriptions on one tick", w.sCalls() === 5, String(w.sCalls()));
  await w.W.billingDailySync(w.env, new Date(Date.UTC(2026, 11, 7, 8, 10, 0)));
  check("daily: the next tick resumes from the cursor and does the rest", w.sCalls() === 7, String(w.sCalls()));
  await w.W.billingDailySync(w.env, new Date(Date.UTC(2026, 11, 7, 8, 15, 0)));
  check("daily: once it is done it does nothing more that day", w.sCalls() === 7);
  await w.W.billingDailySync(w.env, new Date(Date.UTC(2026, 11, 8, 8, 5, 0)));
  check("daily: it starts again the next day", w.sCalls() === 12, String(w.sCalls()));
}

// ---- existing behavior ----
{
  const w = await world(); w.subs.sub_1 = sub();
  const e = ev("checkout.session.completed", { id: "cs_x", object: "checkout.session", mode: "payment", metadata: {} });
  const r = await w.hook(e);
  check("existing: a billing checkout event only marks the event processed until fulfillment is wired", r.status === 200 && w.d.one("SELECT processed_at FROM billing_events").processed_at);
  const legacy = await w.req("POST", "/api/stripe/webhook", JSON.stringify(e), { headers: { "Stripe-Signature": "t=" + NOW + ",v1=abc" } });
  check("existing: the invoice card webhook still refuses a billing signature (unchanged route)", legacy.status === 400, String(legacy.status));
}

// ---- the existing card money screens ----
{
  const w = await world();
  w.d.x("INSERT INTO clients (id, name, plan, status) VALUES ('cons1', 'Consulting Co', 'consulting', 'active')");
  w.d.x("INSERT INTO client_package_terms (client_id, adjusted_total, base_total, installment_count, installment_amount) VALUES ('cons1', 3000, 3000, 3, 1000)");
  w.d.x("INSERT INTO stripe_customer_clients (stripe_customer_id, client_id) VALUES ('cus_card', 'cons1'), ('cus_both', 'cons1')");
  const ch = (id, cust, cents) => w.d.x("INSERT INTO stripe_charges (id, customer_id, amount_cents, amount_refunded_cents, status, created_at) VALUES (?, ?, ?, 0, 'succeeded', datetime('now'))", id, cust, cents);
  ch("ch_a", "cus_card", 100000); ch("ch_b", "cus_both", 50000); ch("ch_c", "cus_billing", 99900);
  w.d.x("INSERT INTO stripe_customer_clients (stripe_customer_id, client_id) VALUES ('cus_billing', 'cons1')");
  w.d.x("INSERT INTO billing_stripe (client_id, stripe_customer_id, stripe_subscription_id, status) VALUES (?, 'cus_billing', 'sub_z', 'active')", w.CID);
  const rows = await w.W.clientTermsContractProgressRows(w.env, "cons1");
  check("charges: a card charge of a billing customer is left out of what a consulting client paid", rows[0].paid_by_stripe_cents === 150000, JSON.stringify(rows[0]));
  const list = await w.req("GET", "/api/finance-new/stripe/charges", undefined, { who: "alice" });
  const lab = list.json.charges.find((c) => c.id === "ch_c"), plain = list.json.charges.find((c) => c.id === "ch_a");
  check("charges: the list labels a billing customer's charge and does not call it unmapped", lab.apex_billing === 1 && !plain.apex_billing && list.json.unmapped_customers.length === 0, list.text.slice(0, 200));
  w.d.x("DROP TABLE billing_stripe");
  const rows2 = await w.W.clientTermsContractProgressRows(w.env, "cons1");
  const list2 = await w.req("GET", "/api/finance-new/stripe/charges", undefined, { who: "alice" });
  check("charges: with no billing table both behave exactly as before", rows2[0].paid_by_stripe_cents === 249900 && list2.status === 200 && list2.json.charges.length === 3, JSON.stringify([rows2[0].paid_by_stripe_cents, list2.status]));
}

// ---- the portal sentence (both copies) ----
{
  const { readFileSync } = await import("node:fs");
  const root = readFileSync(new URL("../portal.html", import.meta.url), "utf8");
  const ios = readFileSync(new URL("../ios/App/App/public/portal.html", import.meta.url), "utf8");
  const needle = 'peopleState.seats.over > 0 && !peopleState.seats.by_billing';
  check("portal: the extra charge sentence is left out when the team size comes from billing (root and iOS copy)", root.indexOf(needle) !== -1 && ios.indexOf(needle) !== -1 && root.indexOf('"People with access: "') !== -1 && ios.indexOf('"People with access: "') !== -1);
}

console.log = log;
console.log(process.exitCode ? "\nFAILED" : "\nAll billing webhook checks passed");
