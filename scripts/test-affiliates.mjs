// Phase S9: affiliate attribution and an adjustable commission. Record and calculate only.
// The REAL Worker through its default export fetch, in memory, with a fake Stripe and fake push.
// Nothing real is called, nothing real is sent, no rate is written by the code.
//
//   node scripts/test-affiliates.mjs
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};

const NOW = Math.floor(Date.now() / 1000);
const SLUG = "abcdefghijklmn", CONSULT_SLUG = "ccccccccccccccc", SLUG2 = "bbbbbbbbbbbbbb";
const MIG = ["migrations/affiliates_core.sql"];

function sub(o) {
  o = o || {};
  return { id: "sub_1", object: "subscription", livemode: false, customer: "cus_1", status: "active", cancel_at: null, cancel_at_period_end: false,
    metadata: { signup_id: "sg_1" }, cancellation_details: null, payment_settings: { save_default_payment_method: "on_subscription" },
    items: { data: [{ price: { id: "price_clean_m", unit_amount: 9900, recurring: { interval: "month", interval_count: 1 } }, current_period_end: NOW + 86400 * 30 }] } };
}
let en = 0;
function ev(type, obj, o) { o = o || {}; return { id: o.id || ("evt_" + (++en) + "_" + Math.random().toString(36).slice(2, 8)), object: "event", type: type, livemode: false, data: { object: obj } }; }
const paid = (id, amount, o) => ev("invoice.paid", Object.assign({ id: id, customer: "cus_1", subscription: "sub_1", amount_paid: amount, currency: "usd", charge: "ch_" + id }, o && o.obj || {}), o);

async function world(opts) {
  opts = opts || {};
  const w = await newBilling({ migrations: opts.noMig ? [] : MIG }); await w.staff(); w.openSandbox(); w.stripeFake();
  w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", w.CID);
  w.d.x("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, phone_e164, created_at) VALUES ('sg_1', 'signup', ?, 'p1', 0, 'done', 'cleaning_month', '+14075550999', datetime('now'))", w.CID);
  w.d.x("INSERT INTO apex_partners (id, name, referral_slug, plan, contato) VALUES ('ap1', 'Carla Contadora', ?, 'business_system', 'Carla (407) 555-0188')", SLUG);
  w.d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap2', 'Consulting Partner', ?, 'consulting')", CONSULT_SLUG);
  w.d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap3', 'Other BS Partner', ?, 'business_system')", SLUG2);
  w.d.x("UPDATE clients SET referred_by_partner_id = 'ap1', source_type = 'partner' WHERE id = ?", w.CID);
  if (opts.on !== false) { w.setting("affiliates_enabled", "1"); }
  w.subs = {}; w.subs.sub_1 = sub(); w.charges = {};
  w.fake.stripe = async (rec) => {
    let m = rec.path.match(/^\/v1\/subscriptions\/([^/]+)$/);
    if (m && rec.method === "GET") { return w.subs[m[1]] ? { json: w.subs[m[1]] } : { status: 404, json: { error: { message: "No such subscription" } } }; }
    if (m && rec.method === "POST") { return { json: w.subs[m[1]] }; }
    m = rec.path.match(/^\/v1\/charges\/([^/]+)$/);
    if (m) { return w.charges[m[1]] ? { json: w.charges[m[1]] } : { status: 404, json: { error: { message: "No such charge" } } }; }
    return { json: {} };
  };
  await w.hook(ev("customer.subscription.created", w.subs.sub_1));
  w.partner = (id, mode, value, months) => w.d.x("UPDATE apex_partners SET commission_mode = ?, commission_value = ?, commission_months = ? WHERE id = ?", mode, value, months, id);
  w.rows = () => w.d.q("SELECT * FROM affiliate_events ORDER BY rowid");
  w.alerts = () => w.d.q("SELECT kind, ref, subject_id FROM billing_alerts ORDER BY created_at, rowid");
  w.audits = () => w.d.q("SELECT * FROM affiliate_audit ORDER BY rowid");
  return w;
}

// ---- the calculation ----
{
  const w = await world(); const c = w.W.affiliateCalc;
  check("calc: percent 2000 basis points of 9900 cents is 1980", c("percent", 2000, 9900) === 1980);
  check("calc: percent rounds to the nearest cent (2000 of 9999 is 1999.8 so 2000)", c("percent", 2000, 9999) === 2000);
  check("calc: percent rounds down below half (2000 of 10001 is 2000.2 so 2000)", c("percent", 2000, 10001) === 2000);
  check("calc: percent rounds a half cent up (5000 of 3 is 1.5 so 2)", c("percent", 5000, 3) === 2);
  check("calc: percent 0 earns 0, not null", c("percent", 0, 9900) === 0);
  check("calc: flat is the value whatever the invoice", c("flat", 4900, 9900) === 4900 && c("flat", 4900, 100) === 4900);
  check("calc: no mode or no value is null, never 0", c(null, 2000, 9900) === null && c("percent", null, 9900) === null && c("bogus", 5, 9900) === null && c("percent", 2000, null) === null);
}

// ---- the setting is off: nothing is recorded ----
{
  const w = await world({ on: false }); w.partner("ap1", "percent", 2000, null);
  await w.hook(paid("in_off", 9900));
  check("setting off: a paid invoice writes no event", w.rows().length === 0, JSON.stringify(w.rows()));
  w.setting("affiliates_enabled", "0");
  await w.hook(paid("in_off2", 9900));
  check("setting '0': still nothing", w.rows().length === 0);
  w.setting("affiliates_enabled", "yes");
  await w.hook(paid("in_off3", 9900));
  check("setting not exactly '1': still nothing", w.rows().length === 0);
}

// ---- a paid invoice: percent, terms copied, history never rewritten ----
{
  const w = await world(); w.partner("ap1", "percent", 2000, null);
  const r = await w.hook(paid("in_1", 9900));
  const rows = w.rows();
  check("paid: the webhook answers 200 and one event is written", r.status === 200 && rows.length === 1, r.text + JSON.stringify(rows));
  const x = rows[0] || {};
  check("paid: kind, invoice, charge, amount, currency, client, partner and mode are stored", x.kind === "paid" && x.stripe_invoice_id === "in_1" && x.stripe_charge_id === "ch_in_1" && x.amount_cents === 9900 && x.currency === "usd" && x.client_id === w.CID && x.partner_id === "ap1" && x.livemode === 0, JSON.stringify(x));
  check("paid: 20 percent of 9900 is 1980 cents and the terms used are copied onto the row", x.commission_cents === 1980 && x.rate_mode === "percent" && x.rate_value === 2000 && x.rate_months === null, JSON.stringify(x));
  check("paid: the time is an ISO time", /^\d{4}-\d\d-\d\dT/.test(x.occurred_at || ""));
  w.partner("ap1", "flat", 500, null);
  await w.hook(paid("in_2", 9900));
  const rows2 = w.rows();
  check("history: a later change of terms gives the next row the new terms", rows2[1].commission_cents === 500 && rows2[1].rate_mode === "flat" && rows2[1].rate_value === 500);
  check("history: the earlier row is not rewritten", rows2[0].commission_cents === 1980 && rows2[0].rate_mode === "percent" && rows2[0].rate_value === 2000);
}

// ---- months limit ----
{
  const w = await world(); w.partner("ap1", "flat", 700, 2);
  await w.hook(paid("in_a", 9900)); await w.hook(paid("in_b", 9900)); await w.hook(paid("in_c", 9900));
  const c = w.rows().map((r) => r.commission_cents);
  check("months: only the first 2 paid invoices earn; the third earns 0", c.join(",") === "700,700,0", c.join(","));
  check("months: the limit used is copied onto each row", w.rows().every((r) => r.rate_months === 2));
}

// ---- one time: one commission per business, over its whole life ----
{
  const w = await world(); w.partner("ap1", "flat", 700, 1);
  await w.hook(paid("in_o1", 99900));   // a yearly payment is one payment
  await w.hook(paid("in_o2", 9900));
  w.d.x("UPDATE affiliate_events SET occurred_at = '2025-01-01T00:00:00.000Z'");
  await w.hook(paid("in_o3", 9900));    // much later
  const c = w.rows().map((r) => r.commission_cents);
  check("once: only the first payment earns, however much later the others come", c.join(",") === "700,0,0", c.join(","));
}
{
  const w = await world(); w.partner("ap1", "percent", 2000, 1);
  await w.hook(paid("in_r1", 9900));
  w.charges.ch_in_r1 = { id: "ch_in_r1", object: "charge", customer: "cus_1", invoice: "in_r1", currency: "usd", amount: 9900, amount_refunded: 9900 };
  await w.hook(ev("charge.refunded", w.charges.ch_in_r1));
  await w.hook(paid("in_r2", 9900)); await w.hook(paid("in_r3", 9900));
  const c = w.rows().map((r) => r.kind + ":" + r.commission_cents);
  check("once: a first payment given back in full does not use it up; the next one earns, once", c.join(",") === "paid:1980,refunded:-1980,paid:1980,paid:0", c.join(","));
}
{
  const w = await world(); w.partner("ap1", "percent", 2000, 1);
  await w.hook(paid("in_p1", 9900));
  w.charges.ch_in_p1 = { id: "ch_in_p1", object: "charge", customer: "cus_1", invoice: "in_p1", currency: "usd", amount: 9900, amount_refunded: 4950 };
  await w.hook(ev("charge.refunded", w.charges.ch_in_p1));
  await w.hook(paid("in_p2", 9900));
  const c = w.rows().map((r) => r.kind + ":" + r.commission_cents);
  check("once: a part refund keeps it used", c.join(",") === "paid:1980,refunded:-990,paid:0", c.join(","));
}
{
  const w = await world(); w.setting("affiliate_default_mode", "flat"); w.setting("affiliate_default_value", "700"); w.setting("affiliate_default_months", "1");
  await w.hook(paid("in_v1", 9900)); await w.hook(paid("in_v2", 9900));
  w.partner("ap1", "flat", 100, null);
  await w.hook(paid("in_v3", 9900));
  const c = w.rows().map((r) => r.commission_cents);
  check("once: the default carries it, and an affiliate's own 'every payment' wins over it", c.join(",") === "700,0,100", c.join(","));
}

// ---- defaults versus the partner's own terms ----
{
  const w = await world();
  w.setting("affiliate_default_mode", "flat"); w.setting("affiliate_default_value", "700");
  await w.hook(paid("in_d1", 9900));
  let x = w.rows()[0];
  check("defaults: a partner with no terms uses the default for everyone", x.commission_cents === 700 && x.rate_mode === "flat" && x.rate_value === 700 && x.rate_months === null, JSON.stringify(x));
  w.setting("affiliate_default_months", "1");
  await w.hook(paid("in_d2", 9900));
  check("defaults: the default months limit counts too", w.rows()[1].commission_cents === 0 && w.rows()[1].rate_months === 1, JSON.stringify(w.rows()[1]));
  w.partner("ap1", "percent", 1000, null);
  await w.hook(paid("in_d3", 9900));
  x = w.rows()[2];
  check("defaults: the partner's own terms win, including no months limit", x.commission_cents === 990 && x.rate_mode === "percent" && x.rate_months === null, JSON.stringify(x));
}
{
  const w = await world();
  await w.hook(paid("in_n1", 9900));
  let x = w.rows()[0];
  check("empty terms: commission_cents stays NULL, not 0, and the row still exists", w.rows().length === 1 && x.commission_cents === null && x.rate_mode === null && x.amount_cents === 9900, JSON.stringify(x));
  w.setting("affiliate_default_mode", "percent");
  await w.hook(paid("in_n2", 9900));
  check("empty terms: a default with a mode and no value is not a rate", w.rows()[1].commission_cents === null);
  w.setting("affiliate_default_value", "20000");
  await w.hook(paid("in_n3", 9900));
  check("empty terms: a default outside the allowed range is not a rate", w.rows()[2].commission_cents === null);
}

// ---- repeats ----
{
  const w = await world(); w.partner("ap1", "percent", 2000, null);
  const e = paid("in_r", 9900, { id: "evt_same" });
  await w.hook(e); await w.hook(e);
  check("repeat: the same event sent twice writes one row", w.rows().length === 1);
  await w.W.billingProcessEvent(w.env, e, 0);
  check("repeat: the event run again directly (retry path) still writes one row", w.rows().length === 1, JSON.stringify(w.rows()));
  await w.hook(paid("in_r", 9900, { id: "evt_other_id" }));
  // Security pass 2026-12-07 changed this rule: one commission per Stripe invoice, whatever the event id.
  check("repeat: a different event for the same invoice earns nothing more (one commission per invoice)", w.rows().length === 1);
}

// ---- a partial refund takes back the same share, not the whole commission ----
{
  const w = await world(); w.partner("ap1", "percent", 2000, null);
  await w.hook(paid("in_p", 10000));
  w.charges.ch_in_p = { id: "ch_in_p", customer: "cus_1" };
  await w.hook(ev("charge.refunded", { id: "ch_in_p", customer: "cus_1", invoice: "in_p", amount_refunded: 2500, currency: "usd" }));
  let rows = w.rows();
  check("partial refund: a quarter refunded takes back a quarter of the 2000 earned (-500)", rows.length === 2 && rows[1].commission_cents === -500, JSON.stringify(rows[1]));
  await w.hook(ev("charge.refunded", { id: "ch_in_p", customer: "cus_1", invoice: "in_p", amount_refunded: 2500 }));
  check("partial refund: the same total again takes back nothing more", w.rows().length === 2);
  await w.hook(ev("charge.refunded", { id: "ch_in_p", customer: "cus_1", invoice: "in_p", amount_refunded: 10000 }));
  rows = w.rows();
  const net = rows.reduce((a, r) => a + (r.commission_cents || 0), 0);
  check("partial refund: a later full refund takes back only what is left, so the invoice nets to 0", net === 0 && rows.length === 3, JSON.stringify(rows.map((r) => r.commission_cents)));
}
// ---- refund and disputes ----
{
  const w = await world(); w.partner("ap1", "percent", 2000, null);
  await w.hook(paid("in_f", 9900));
  w.charges.ch_in_f = { id: "ch_in_f", customer: "cus_1" };
  await w.hook(ev("charge.refunded", { id: "ch_in_f", customer: "cus_1", invoice: "in_f", amount_refunded: 9900, currency: "usd" }));
  let rows = w.rows();
  check("refund: writes a negative row equal to what that invoice earned", rows.length === 2 && rows[1].kind === "refunded" && rows[1].commission_cents === -1980 && rows[1].stripe_invoice_id === "in_f", JSON.stringify(rows[1]));
  check("refund: the terms of the paid row are on the refund row", rows[1].rate_mode === "percent" && rows[1].rate_value === 2000);
  await w.hook(ev("charge.refunded", { id: "ch_in_f", customer: "cus_1", invoice: "in_f", amount_refunded: 9900 }));
  check("refund: a second refund event for the same invoice does not subtract twice", w.rows().length === 2);
  const total = w.rows().reduce((a, r) => a + (r.commission_cents || 0), 0);
  check("refund: the invoice nets to 0", total === 0, String(total));
}
{
  const w = await world(); w.partner("ap1", "percent", 2000, null);
  await w.hook(paid("in_g", 9900));
  await w.hook(ev("charge.refunded", { id: "ch_in_g", customer: "cus_1", invoice: null, amount_refunded: 9900 }));
  const r = w.rows()[1];
  check("refund: found by the charge id when the charge shows no invoice", r && r.commission_cents === -1980 && r.stripe_invoice_id === "in_g", JSON.stringify(w.rows()));
}
{
  const w = await world(); w.partner("ap1", "percent", 2000, null);
  await w.hook(ev("charge.refunded", { id: "ch_nothing", customer: "cus_1", invoice: "in_nothing", amount_refunded: 500 }));
  const r = w.rows()[0];
  check("refund: a refund with no earlier paid row records the event with no commission", w.rows().length === 1 && r.kind === "refunded" && r.commission_cents === null && r.amount_cents === 500, JSON.stringify(w.rows()));
}
{
  const w = await world(); w.partner("ap1", "percent", 2000, null);
  await w.hook(paid("in_h", 9900));
  w.charges.ch_in_h = { id: "ch_in_h", customer: "cus_1" };
  await w.hook(ev("charge.dispute.created", { id: "dp_1", charge: "ch_in_h", amount: 9900, currency: "usd" }));
  await w.hook(ev("charge.dispute.closed", { id: "dp_1", charge: "ch_in_h", amount: 9900, currency: "usd", status: "lost" }));
  const k = w.rows().map((r) => r.kind);
  check("dispute: a dispute created and a dispute closed each write an event", k.join(",") === "paid,disputed,dispute_closed", k.join(","));
  // Security pass 2026-12-07 changed this rule: a LOST dispute takes the commission back, like a refund.
  check("dispute: opening one records the charge and the amount and changes no commission", w.rows()[1].stripe_charge_id === "ch_in_h" && w.rows()[1].amount_cents === 9900 && w.rows()[1].commission_cents === null, JSON.stringify(w.rows()[1]));
  check("dispute lost: the commission of that invoice is taken back", w.rows()[2].commission_cents === -1980 && w.rows()[2].stripe_invoice_id === "in_h", JSON.stringify(w.rows()[2]));
  check("dispute lost: the invoice nets to 0", w.rows().reduce((a, r) => a + (r.commission_cents || 0), 0) === 0);
  check("dispute: the staff alerts still happen", w.alerts().some((a) => a.kind === "dispute"));
  await w.hook(ev("charge.dispute.closed", { id: "dp_1", charge: "ch_in_h", amount: 9900, currency: "usd", status: "lost" }));
  check("dispute lost: a second closed event does not take it back twice", w.rows().reduce((a, r) => a + (r.commission_cents || 0), 0) === 0, JSON.stringify(w.rows().map((r) => r.commission_cents)));
  await w.hook(ev("charge.refunded", { id: "ch_in_h", customer: "cus_1", invoice: "in_h", amount_refunded: 9900, currency: "usd" }));
  check("dispute lost then refunded: nothing more is taken back", w.rows().reduce((a, r) => a + (r.commission_cents || 0), 0) === 0, JSON.stringify(w.rows().map((r) => r.kind + ":" + r.commission_cents)));
}
{
  const w = await world(); w.partner("ap1", "percent", 2000, null);
  await w.hook(paid("in_w", 9900));
  w.charges.ch_in_w = { id: "ch_in_w", customer: "cus_1" };
  await w.hook(ev("charge.dispute.closed", { id: "dp_2", charge: "ch_in_w", amount: 9900, currency: "usd", status: "won" }));
  check("dispute won: the commission stays", w.rows()[1].kind === "dispute_closed" && w.rows()[1].commission_cents === null && w.rows().reduce((a, r) => a + (r.commission_cents || 0), 0) === 1980, JSON.stringify(w.rows()[1]));
}
{
  const w = await world(); w.partner("ap1", "percent", 2000, null);
  await w.hook(paid("in_p", 9900));
  w.charges.ch_in_p = { id: "ch_in_p", customer: "cus_1" };
  await w.hook(ev("charge.refunded", { id: "ch_in_p", customer: "cus_1", invoice: "in_p", amount_refunded: 4950, currency: "usd" }));
  await w.hook(ev("charge.dispute.closed", { id: "dp_3", charge: "ch_in_p", amount: 4950, currency: "usd", status: "lost" }));
  const c = w.rows().map((r) => r.commission_cents);
  check("half refunded, then the dispute is lost: only the rest is taken back", c.join(",") === "1980,-990,-990", c.join(","));
}
// ---- one commission per Stripe invoice ----
for (const withIndex of [false, true]) {
  const w = await world(); w.partner("ap1", "percent", 2000, null);
  if (withIndex) { w.d.raw.exec((await import("node:fs")).readFileSync(new URL("../migrations/2026-12-07_affiliate_one_commission_per_invoice.sql", import.meta.url), "utf8")); }
  await w.hook(paid("in_dup", 9900));
  const second = await w.hook(paid("in_dup", 9900));
  const both = await Promise.all([w.hook(paid("in_dup2", 9900)), w.hook(paid("in_dup2", 9900))]);
  const n = w.rows().filter((r) => r.kind === "paid");
  check("one commission per invoice" + (withIndex ? " (with the unique index)" : " (code alone)") + ": two different events for one invoice earn once", n.length === 2 && second.status === 200 && both[0].status === 200 && both[1].status === 200, n.length + " paid rows, " + second.status);
  w.charges.ch_in_dup = { id: "ch_in_dup", customer: "cus_1" };
  await Promise.all([w.hook(ev("charge.refunded", { id: "ch_in_dup", customer: "cus_1", invoice: "in_dup", amount_refunded: 9900 })), w.hook(ev("charge.refunded", { id: "ch_in_dup", customer: "cus_1", invoice: "in_dup", amount_refunded: 9900 }))]);
  const net = w.rows().filter((r) => r.stripe_invoice_id === "in_dup").reduce((a, r) => a + (r.commission_cents || 0), 0);
  check("one refund per charge and amount" + (withIndex ? " (with the unique index)" : " (code alone)") + ": two refund events at once take back once", net === 0, String(net));
}

// ---- no attribution, other side, table not applied ----
{
  const w = await world(); w.partner("ap1", "percent", 2000, null);
  w.d.x("UPDATE clients SET referred_by_partner_id = NULL WHERE id = ?", w.CID);
  await w.hook(paid("in_x", 9900));
  check("no attribution: a business nobody referred writes nothing", w.rows().length === 0);
  w.d.x("UPDATE clients SET referred_by_partner_id = 'ap2' WHERE id = ?", w.CID);
  w.partner("ap2", "percent", 2000, null);
  await w.hook(paid("in_y", 9900));
  check("no attribution: a referring partner of the consulting side writes nothing", w.rows().length === 0);
  w.d.x("UPDATE clients SET referred_by_partner_id = 'gone' WHERE id = ?", w.CID);
  const r = await w.hook(paid("in_z", 9900));
  check("no attribution: a partner row that no longer exists writes nothing and the webhook still answers 200", r.status === 200 && w.rows().length === 0);
}
{
  const w = await world({ noMig: true });
  const r = await w.hook(paid("in_m", 9900));
  const ev1 = w.d.one("SELECT processed_at FROM billing_events WHERE type = 'invoice.paid'");
  check("not applied: with the migration missing the webhook still answers 200 and marks the event processed", r.status === 200 && ev1 && ev1.processed_at, r.text);
  const acc = w.d.one("SELECT status FROM billing_accounts WHERE client_id = ?", w.CID);
  check("not applied: the billing status still syncs", acc && acc.status === "active");
}

// ---- attribution at sign up ----
function sign(w, id, o) {
  o = o || {};
  w.d.x("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, business_name, owner_name, phone_e164, email, language, affiliate_ref, affiliate_via, created_at, updated_at) " +
    "VALUES (?, 'signup', ?, ?, 0, 'fulfilling', 'cleaning_month', 'Sparkle', 'Ana', ?, 'a@x.test', 'en', ?, NULL, datetime('now'), datetime('now'))",
    id, "c-" + id, "p-" + id, o.phone || ("+1407555" + String(1000 + Math.floor(Math.random() * 8999))), o.ref === undefined ? null : o.ref);
  w.d.x("INSERT OR IGNORE INTO clients (id, name, owners, phone, email, status, lead_stage, language, plan) VALUES (?, 'Sparkle', 'Ana', ?, 'a@x.test', 'lead', 'Lead', 'en', 'business_system')", "c-" + id, o.phone || "+14075559999");
  return w.d.one("SELECT * FROM billing_signups WHERE id = ?", id);
}
const cli = (w, id) => w.d.one("SELECT source_type, source_detail, referred_by_partner_id FROM clients WHERE id = ?", "c-" + id);
{
  const w = await world();
  await w.W.billingStampSource(w.env, sign(w, "a1", { ref: SLUG }));
  check("sign up: a real Business System slug credits that partner", cli(w, "a1").referred_by_partner_id === "ap1" && cli(w, "a1").source_type === "partner");
  await w.W.billingStampSource(w.env, sign(w, "a2", { ref: "zzzzzzzzzzzzzz" }));
  check("sign up: an unknown slug records nothing and does not fail", cli(w, "a2").referred_by_partner_id === null && cli(w, "a2").source_type === "website");
  await w.W.billingStampSource(w.env, sign(w, "a3", { ref: CONSULT_SLUG }));
  check("sign up: a consulting slug records nothing", cli(w, "a3").referred_by_partner_id === null && cli(w, "a3").source_type === "website");
  await w.W.billingStampSource(w.env, sign(w, "a4", { ref: SLUG.toUpperCase() }));
  check("sign up: a slug in capital letters is not the slug and records nothing", cli(w, "a4").referred_by_partner_id === null);
  await w.W.billingStampSource(w.env, sign(w, "a5", { ref: " " + SLUG + " " }));
  check("sign up: a slug with spaces around it is trimmed and credits the partner", cli(w, "a5").referred_by_partner_id === "ap1");
  const row = sign(w, "a6", { ref: SLUG });
  w.d.x("UPDATE clients SET source_type = 'social', source_detail = 'Instagram DM' WHERE id = 'c-a6'");
  await w.W.billingStampSource(w.env, row);
  check("sign up: a source already set is never overwritten", cli(w, "a6").source_type === "social" && cli(w, "a6").referred_by_partner_id === null);
  const row7 = sign(w, "a7", { ref: SLUG });
  await w.W.billingStampSource(w.env, row7);
  await w.W.billingStampSource(w.env, Object.assign({}, row7, { affiliate_ref: SLUG2 }));
  check("sign up: one attribution per business, a second slug changes nothing", cli(w, "a7").referred_by_partner_id === "ap1");
  check("sign up: none of those raised a review alert", !w.alerts().some((a) => a.kind === "affiliate_review"));
}
{
  const w = await world();
  const row = sign(w, "p1x", { ref: SLUG, phone: "+14075550188" });
  await w.W.billingStampSource(w.env, row);
  const al = w.alerts().filter((a) => a.kind === "affiliate_review");
  check("same phone: the partner is credited AND one affiliate_review alert is raised", cli(w, "p1x").referred_by_partner_id === "ap1" && al.length === 1 && al[0].subject_id === "c-p1x" && al[0].ref === "ap1", JSON.stringify(w.alerts()));
  await w.W.billingStampSource(w.env, row);
  check("same phone: running it again does not raise a second alert", w.alerts().filter((a) => a.kind === "affiliate_review").length === 1);
  const w3 = await world(); w3.quietPush();
  await w3.W.billingStampSource(w3.env, sign(w3, "p2x", { ref: SLUG, phone: "+14075550188" }));
  const pushed = w3.pushedTo();
  check("same phone: only the developer and rafa users were pushed", pushed.join(",") === "dev@apex.test,rafa@apex.test", pushed.join(","));
  const w2 = await world({ on: false });
  await w2.W.billingStampSource(w2.env, sign(w2, "p3x", { ref: SLUG, phone: "+14075550188" }));
  check("same phone with the setting off: no alert is written", !w2.alerts().some((a) => a.kind === "affiliate_review"));
}
{
  const w = await world();
  w.d.x("INSERT INTO clients (id, name, phone, status, plan) VALUES ('cons1', 'Old Consulting Client', '(407) 555-0177', 'active', 'consulting')");
  await w.W.billingStampSource(w.env, sign(w, "k1", { ref: SLUG, phone: "+14075550177" }));
  check("consulting phone: a phone that already belongs to a consulting business writes no attribution", cli(w, "k1").referred_by_partner_id === null && cli(w, "k1").source_type === "website", JSON.stringify(cli(w, "k1")));
  w.d.x("INSERT INTO clients (id, name, status, plan) VALUES ('cons2', 'Other Consulting', 'active', 'consulting')");
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status, created_by, created_at) VALUES ('lp9', 'cons2', 'client', 'Bob', '+14075550166', 'active', 'test', datetime('now'))");
  await w.W.billingStampSource(w.env, sign(w, "k2", { ref: SLUG, phone: "+14075550166" }));
  check("consulting phone: a phone that belongs to a consulting person writes no attribution", cli(w, "k2").referred_by_partner_id === null);
  await w.W.billingStampSource(w.env, sign(w, "k3", { ref: SLUG, phone: "+14075550155" }));
  check("consulting phone: a phone nobody owns is credited as normal", cli(w, "k3").referred_by_partner_id === "ap1");
}

// ---- the staff routes ----
const BODY = { mode: "percent", value: 2000, months: null };
async function routeDoors(w, method, path, body) {
  const none = await w.req(method, path, body);
  const bad = await w.req(method, path, body, { who: "support" });
  check(method + " " + path.replace(/ap\d/, ":id") + ": not signed in is 401", none.status === 401, String(none.status));
  check(method + " " + path.replace(/ap\d/, ":id") + ": a role outside the access roles is 403", bad.status === 403, String(bad.status));
}
{
  const w = await world();
  await routeDoors(w, "GET", "/api/affiliates/partners");
  await routeDoors(w, "PUT", "/api/affiliates/partners/ap1/commission", BODY);
  await routeDoors(w, "PUT", "/api/affiliates/defaults", BODY);
  await routeDoors(w, "GET", "/api/affiliates/ap1/events");
  // The partners page reads a page of businesses and sums made by the database, never every event.
  for (let i = 0; i < 130; i++) { w.d.x("INSERT INTO clients (id, name, status, plan, referred_by_partner_id) VALUES (?, ?, 'active', 'business_system', 'ap1')", "pg" + i, "Biz " + String(1000 + i)); }
  const pg1 = await w.req("GET", "/api/affiliates/partners", undefined, { who: "dev" });
  const ap1 = pg1.json.partners.find((p) => p.id === "ap1");
  check("partners: the first page holds 100 businesses and gives a cursor", pg1.status === 200 && ap1.businesses.length === 100 && pg1.json.next_cursor === "100", String(ap1 && ap1.businesses.length) + " " + pg1.json.next_cursor);
  const pg2 = await w.req("GET", "/api/affiliates/partners?cursor=100", undefined, { who: "dev" });
  check("partners: the next page holds the rest and no cursor", pg2.json.partners.find((p) => p.id === "ap1").businesses.length >= 30 && pg2.json.next_cursor === null);
  const pg150 = await w.req("GET", "/api/affiliates/partners?limit=150", undefined, { who: "dev" });
  const pg30 = await w.req("GET", "/api/affiliates/partners?limit=30", undefined, { who: "dev" });
  check("partners: the page size is at most 100 (D1 allows 100 bound values), 150 asked gives 100", pg150.json.partners.find((p) => p.id === "ap1").businesses.length === 100);
  check("partners: a smaller limit is respected and the cursor moves by it", pg30.json.partners.find((p) => p.id === "ap1").businesses.length === 30 && pg30.json.next_cursor === "30");
  const seen = []; const rawPrep = w.env.DB.prepare.bind(w.env.DB);
  w.env.DB.prepare = function (sql) { seen.push(sql); return rawPrep(sql); };
  await w.req("GET", "/api/affiliates/partners", undefined, { who: "dev" });
  w.env.DB.prepare = rawPrep;
  const hourly = seen.find((q) => /FROM affiliate_events GROUP BY partner_id/.test(q));
  check("partners: the hourly sums are newest first and bounded to 5000 rows", hourly && /ORDER BY MIN\(occurred_at\) DESC LIMIT 5000/.test(hourly), hourly);
  const pgBad = await w.req("GET", "/api/affiliates/partners?limit=999999&cursor=-5", undefined, { who: "dev" });
  check("partners: a limit or cursor out of range falls back to the defaults", pgBad.status === 200 && pgBad.json.partners.find((p) => p.id === "ap1").businesses.length === 100);
  // The staff screen asks for every page: both copies of clients.html read next_cursor and offer the button.
  const fsm = await import("node:fs");
  for (const f of ["clients.html", "ios/App/App/public/clients.html", "www/clients.html"]) {
    const src = fsm.readFileSync(new URL("../" + f, import.meta.url), "utf8");
    check("pager: " + f + " reads next_cursor and has the 'Load more businesses' button in both languages", /next_cursor/.test(src) && /Load more businesses/.test(src) && /Carregar mais empresas/.test(src) && /cursor=/.test(src));
  }
  const odd = await w.req("GET", "/api/affiliates/partners", undefined, { headers: { "X-Service-Key": "x" }, who: "support" });
  check("staff routes: a header cannot make a caller staff", odd.status === 403);
  for (const who of ["developer", "rafa", "alice"]) {
    const k = who === "developer" ? "dev" : who;
    const r = await w.req("GET", "/api/affiliates/partners", undefined, { who: k });
    check("GET partners: role " + who + " is allowed", r.status === 200, String(r.status));
  }
}
{
  const w = await world(); w.partner("ap1", "percent", 2000, 12);
  await w.hook(paid("in_s1", 10000)); await w.hook(paid("in_s2", 10000));
  w.d.x("INSERT INTO clients (id, name, status, plan, referred_by_partner_id) VALUES ('c-two', 'Second Business', 'active', 'business_system', 'ap1')");
  const r = await w.req("GET", "/api/affiliates/partners", undefined, { who: "dev" });
  const p = r.json && r.json.partners && r.json.partners.find((x) => x.id === "ap1");
  check("GET partners: lists only Business System partners with a slug", r.json && r.json.partners.map((x) => x.id).sort().join(",") === "ap1,ap3", JSON.stringify(r.json && r.json.partners && r.json.partners.map((x) => x.id)));
  check("GET partners: the terms, the number of businesses and the sum by month", p && p.commission_mode === "percent" && p.commission_value === 2000 && p.commission_months === 12 && p.businesses.length === 2 && p.by_month.length === 1 && p.by_month[0].cents === 4000, JSON.stringify(p));
  check("GET partners: month is shown as MM/YYYY", p && /^\d\d\/\d{4}$/.test(p.by_month[0].month), JSON.stringify(p && p.by_month));
  check("GET partners: each business shows its commission so far and the total of the partner", p && p.businesses.filter((b) => b.id === w.CID)[0].commission_cents === 4000 && p.businesses.filter((b) => b.id === "c-two")[0].commission_cents === null && p.total_cents === 4000, JSON.stringify(p.businesses));
  check("GET partners: reports the setting and that the columns exist", r.json.enabled === true && r.json.commission_ready === true && r.json.defaults.mode === null, JSON.stringify([r.json.enabled, r.json.commission_ready, r.json.defaults]));
  check("GET partners: shows no staff name or email", !/dev@apex|rafa@apex|alice@apex/.test(r.text));
  const w2 = await world({ on: false });
  const r2 = await w2.req("GET", "/api/affiliates/partners", undefined, { who: "dev" });
  check("GET partners: with the setting off it says so", r2.json.enabled === false);
  const w3 = await world({ noMig: true });
  const r3 = await w3.req("GET", "/api/affiliates/partners", undefined, { who: "dev" });
  check("GET partners: with the migration missing it answers 200 with commission_ready false", r3.status === 200 && r3.json.commission_ready === false && r3.json.partners.length === 2, r3.text);
  const e3 = await w3.req("PUT", "/api/affiliates/partners/ap1/commission", BODY, { who: "dev" });
  check("PUT commission: with the migration missing it is 409, never 5xx", e3.status === 409, e3.status + " " + e3.text);
}
{
  const w = await world();
  const put = (id, b, who) => w.req("PUT", "/api/affiliates/partners/" + id + "/commission", b, { who: who || "dev" });
  const bads = [
    ["mode not allowed", { mode: "bogus", value: 5, months: null }], ["percent over 10000", { mode: "percent", value: 10001, months: null }],
    ["percent negative", { mode: "percent", value: -1, months: null }], ["flat over 1000000", { mode: "flat", value: 1000001, months: null }],
    ["value a string", { mode: "percent", value: "20", months: null }], ["value a fraction", { mode: "percent", value: 20.5, months: null }],
    ["value missing", { mode: "percent", months: null }], ["months 0", { mode: "flat", value: 100, months: 0 }],
    ["months 121", { mode: "flat", value: 100, months: 121 }], ["months a fraction", { mode: "flat", value: 100, months: 1.5 }],
    ["months a string", { mode: "flat", value: 100, months: "3" }], ["mode missing", { value: 100, months: null }],
    ["an array", [1]], ["a number", 5]
  ];
  for (const b of bads) { const r = await put("ap1", b[1]); check("PUT commission: " + b[0] + " is 400", r.status === 400, r.status + " " + r.text); }
  const nj = await w.req("PUT", "/api/affiliates/partners/ap1/commission", "{not json", { who: "dev" });
  check("PUT commission: a body that is not JSON is 400", nj.status === 400);
  check("PUT commission: nothing was written by the refused calls", w.audits().length === 0 && w.d.one("SELECT commission_mode AS m FROM apex_partners WHERE id = 'ap1'").m === null);
  const unk = await put("nope", BODY);
  check("PUT commission: an unknown partner is 404", unk.status === 404, String(unk.status));
  const cons = await put("ap2", BODY);
  check("PUT commission: a consulting partner is 404 (it is not an affiliate)", cons.status === 404, String(cons.status));
  const ok = await put("ap1", { mode: "percent", value: 2500, months: 6 });
  const row = w.d.one("SELECT commission_mode, commission_value, commission_months FROM apex_partners WHERE id = 'ap1'");
  check("PUT commission: valid terms are saved", ok.status === 200 && row.commission_mode === "percent" && row.commission_value === 2500 && row.commission_months === 6, ok.text + JSON.stringify(row));
  check("PUT commission: an audit row names who, the role and the old and new terms", w.audits().length === 1 && w.audits()[0].scope === "ap1" && w.audits()[0].changed_by === "dev@apex.test" && w.audits()[0].role === "developer" && JSON.parse(w.audits()[0].old_terms).mode === null && JSON.parse(w.audits()[0].new_terms).value === 2500, JSON.stringify(w.audits()));
  const flat = await put("ap1", { mode: "flat", value: 1000000, months: null }, "alice");
  check("PUT commission: the top of the flat range is allowed (alice)", flat.status === 200);
  const pct = await put("ap1", { mode: "percent", value: 0, months: 120 }, "rafa");
  check("PUT commission: the bottom and top limits are allowed (rafa)", pct.status === 200 && w.d.one("SELECT commission_months AS m FROM apex_partners WHERE id = 'ap1'").m === 120);
  check("PUT commission: every change adds an audit row", w.audits().length === 3 && w.audits().map((a) => a.role).join(",") === "developer,alice,rafa", JSON.stringify(w.audits().map((a) => a.role)));
  const clr = await put("ap1", { mode: null });
  const row2 = w.d.one("SELECT commission_mode, commission_value, commission_months FROM apex_partners WHERE id = 'ap1'");
  check("PUT commission: mode null clears all three", clr.status === 200 && row2.commission_mode === null && row2.commission_value === null && row2.commission_months === null, JSON.stringify(row2));
  check("PUT commission: clearing is audited with the new terms empty", w.audits().length === 4 && JSON.parse(w.audits()[3].new_terms).mode === null && JSON.parse(w.audits()[3].old_terms).value === 0);
  check("PUT commission: the answer shows no staff email", !/@apex\.test/.test(clr.text));
}
{
  const w = await world();
  const put = (b, who) => w.req("PUT", "/api/affiliates/defaults", b, { who: who || "dev" });
  const bad = await put({ mode: "percent", value: 10001, months: null });
  const bad2 = await put({ mode: "flat", value: 5, months: 0 });
  check("PUT defaults: the same validation (400)", bad.status === 400 && bad2.status === 400);
  const ok = await put({ mode: "flat", value: 700, months: 3 });
  const st = (k) => { const r = w.d.one("SELECT value FROM billing_settings WHERE key = ?", k); return r ? r.value : null; };
  check("PUT defaults: writes the three setting rows", ok.status === 200 && st("affiliate_default_mode") === "flat" && st("affiliate_default_value") === "700" && st("affiliate_default_months") === "3", ok.text);
  check("PUT defaults: does not touch affiliates_enabled", st("affiliates_enabled") === "1");
  check("PUT defaults: an audit row with scope 'defaults'", w.audits().length === 1 && w.audits()[0].scope === "defaults" && w.audits()[0].changed_by === "dev@apex.test" && JSON.parse(w.audits()[0].new_terms).value === 700);
  const nm = await put({ mode: "percent", value: 1500, months: null });
  check("PUT defaults: months null removes the months row", nm.status === 200 && st("affiliate_default_months") === null && st("affiliate_default_mode") === "percent");
  const clr = await put({ mode: null });
  check("PUT defaults: mode null removes all three rows", clr.status === 200 && st("affiliate_default_mode") === null && st("affiliate_default_value") === null && st("affiliate_default_months") === null);
  const g = await w.req("GET", "/api/affiliates/partners", undefined, { who: "dev" });
  check("PUT defaults: the list shows the defaults as 'not set' again (nulls)", g.json.defaults.mode === null && g.json.defaults.value === null && g.json.defaults.months === null);
}
{
  const w = await world(); w.partner("ap1", "percent", 2000, null);
  await w.hook(paid("in_e1", 9900));
  w.d.x("INSERT INTO clients (id, name, status, plan, referred_by_partner_id) VALUES ('c-two', 'Second Business', 'active', 'business_system', 'ap1')");
  const r = await w.req("GET", "/api/affiliates/ap1/events", undefined, { who: "dev" });
  const e = r.json && r.json.events && r.json.events[0];
  check("GET events: lists the event rows with the business name and the terms used", r.status === 200 && r.json.events.length === 1 && e.kind === "paid" && e.commission_cents === 1980 && e.client_name && e.rate_mode === "percent" && e.stripe_invoice_id === "in_e1", r.text);
  check("GET events: also lists who signed up under the partner", r.json.businesses.map((b) => b.id).sort().join(",") === ["c-two", w.CID].sort().join(","));
  const none = await w.req("GET", "/api/affiliates/ap3/events", undefined, { who: "dev" });
  check("GET events: a partner with nobody under it gets empty lists", none.status === 200 && none.json.events.length === 0 && none.json.businesses.length === 0);
  const unk = await w.req("GET", "/api/affiliates/nope/events", undefined, { who: "dev" });
  const cons = await w.req("GET", "/api/affiliates/ap2/events", undefined, { who: "dev" });
  check("GET events: an unknown partner and a consulting partner are 404", unk.status === 404 && cons.status === 404);
  const bad = await w.req("GET", "/api/affiliates/" + "x".repeat(200) + "/events", undefined, { who: "dev" });
  check("GET events: a very long id is 400 or 404, never 5xx", bad.status === 400 || bad.status === 404, String(bad.status));
  check("GET events: no staff email in the answer", !/@apex\.test/.test(r.text));
}
