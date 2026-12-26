// A rate put in later (Nicole, 2026-12-07): always tracked, nothing earned until a rate; then
// "from today" or "include everyone to date", never twice. REAL Worker, in memory, fake Stripe.
//
//   node scripts/test-affiliate-rate-later.mjs
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const NOW = Math.floor(Date.now() / 1000);
let en = 0;
const ev = (type, obj) => ({ id: "evt_" + (++en), object: "event", type, livemode: false, data: { object: obj } });
const paid = (id, amount, noCharge) => ev("invoice.paid", { id, customer: "cus_1", subscription: "sub_1", amount_paid: amount, currency: "usd", charge: noCharge ? undefined : "ch_" + id });

async function world() {
  const w = await newBilling({ migrations: ["migrations/affiliates_core.sql", "migrations/2026-12-07_affiliate_one_commission_per_invoice.sql"] });
  await w.staff(); w.openSandbox(); w.stripeFake();
  w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", w.CID);
  w.d.x("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, phone_e164, created_at) VALUES ('sg_1', 'signup', ?, 'p1', 0, 'done', 'cleaning_month', '+14075550999', datetime('now'))", w.CID);
  w.d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap1', 'Carla', 'abcdefghijklmn', 'business_system')");
  w.d.x("UPDATE clients SET referred_by_partner_id = 'ap1' WHERE id = ?", w.CID);
  const sub = { id: "sub_1", object: "subscription", livemode: false, customer: "cus_1", status: "active", metadata: { signup_id: "sg_1" }, payment_settings: { save_default_payment_method: "on_subscription" },
    items: { data: [{ price: { id: "price_clean_m", unit_amount: 9900, recurring: { interval: "month", interval_count: 1 } }, current_period_end: NOW + 86400 * 30 }] } };
  w.charges = {};
  w.fake.stripe = async (rec) => {
    if (/^\/v1\/subscriptions\//.test(rec.path)) { return { json: sub }; }
    const m = rec.path.match(/^\/v1\/charges\/([^/]+)$/);
    if (m) { return { json: w.charges[m[1]] }; }
    if (/^\/v1\/invoice_payments/.test(rec.path)) { return { json: { data: w.invoiceOfPi ? [{ invoice: w.invoiceOfPi }] : [] } }; }
    return { json: {} };
  };
  await w.hook(ev("customer.subscription.created", sub));
  w.charge = (inv, refunded) => (w.charges["ch_" + inv] = { id: "ch_" + inv, object: "charge", customer: "cus_1", invoice: inv, currency: "usd", amount: 10000, amount_refunded: refunded || 0 });
  w.rows = () => w.d.q("SELECT kind, stripe_invoice_id AS inv, commission_cents AS c FROM affiliate_events ORDER BY rowid");
  w.sum = () => w.d.one("SELECT COALESCE(SUM(commission_cents), 0) AS s FROM affiliate_events").s;
  w.put = (b, path) => w.req("PUT", path || "/api/affiliates/partners/ap1/commission", b, { who: "rafa" });
  return w;
}
const ONCE = { mode: "percent", value: 2000, months: 1 }, EVERY = { mode: "percent", value: 2000, months: null };
async function history(w) {
  await w.hook(paid("in_1", 10000)); await w.hook(paid("in_2", 10000)); await w.hook(paid("in_3", 10000)); await w.hook(paid("in_4", 10000));
  await w.hook(ev("charge.refunded", w.charge("in_2", 2500)));
  await w.hook(ev("charge.refunded", w.charge("in_2", 5000)));
  await w.hook(ev("charge.refunded", w.charge("in_3", 10000)));
  w.charge("in_4");
  await w.hook(ev("charge.dispute.closed", { id: "dp_4", charge: "ch_in_4", amount: 10000, status: "lost", currency: "usd" }));
}

{
  const w = await world(); await history(w);
  check("no rate: everything is recorded, nobody earns", w.rows().length === 8 && w.rows().every((r) => r.c === null), JSON.stringify(w.rows()));
  const ask = await w.put(EVERY);
  check("first rate with history: asked, nothing saved", ask.status === 409 && ask.json.code === "ask_past" && ask.json.businesses === 1 && ask.json.payments === 4 && ask.json.past_cents === 3000 &&
    w.d.one("SELECT commission_mode AS m FROM apex_partners WHERE id = 'ap1'").m === null && w.sum() === 0, ask.text);
  check("include_past that is not true or false is refused", (await w.put(Object.assign({ include_past: "yes" }, EVERY))).status === 400);
  const ok = await w.put(Object.assign({ include_past: true }, EVERY));
  check("include: 2000 + (2000 - 1000 refunded) + 0 + 0 = 3000", ok.status === 200 && w.sum() === 3000 && ok.json.included.cents === 3000, ok.text + JSON.stringify(w.rows()));
  await w.put({ mode: null }); const again = await w.put(Object.assign({ include_past: true }, { mode: "percent", value: 5000, months: null }));
  check("cleared and set again: nothing is calculated twice", again.status === 200 && w.sum() === 3000, JSON.stringify(w.rows()));
  await w.hook(paid("in_1", 10000));
  check("the same invoice sent again earns nothing more", w.sum() === 3000);
  await w.hook(ev("charge.refunded", w.charge("in_1", 10000)));
  check("a refund after including takes it back", w.sum() === 1000, JSON.stringify(w.rows()));
}
{
  const w = await world(); await history(w);
  const ok = await w.put(Object.assign({ include_past: false }, ONCE));
  await w.hook(paid("in_5", 10000));
  check("from today, one time: the past stays empty and a business that paid before earns nothing", ok.status === 200 && w.sum() === 0 && w.rows().filter((r) => r.inv === "in_5")[0].c === 0, JSON.stringify(w.rows()));
  const change = await w.put(EVERY);
  check("changing an existing rate does not ask", change.status === 200, change.text);
}
{
  const w = await world(); await history(w);
  await w.put(Object.assign({ include_past: true }, ONCE));
  check("include, one time: only the first payment earns", w.sum() === 2000, JSON.stringify(w.rows()));
}
{
  const w = await world();
  await w.hook(paid("in_n", 10000, true));
  await w.put(Object.assign({ include_past: true }, ONCE));
  const ch = w.charge("in_n"); delete ch.invoice; ch.payment_intent = "pi_n"; w.invoiceOfPi = "in_n";
  await w.hook(ev("charge.dispute.closed", { id: "dp_n", charge: "ch_in_n", amount: 10000, status: "lost", currency: "usd" }));
  check("chargeback on a payment recorded without a charge id still takes it back", w.sum() === 0 && w.rows().length === 2, JSON.stringify(w.rows()));
}
{
  const w = await world(); await w.hook(paid("in_d", 10000));
  const ask = await w.put(ONCE, "/api/affiliates/defaults");
  check("a first default asks too", ask.status === 409 && ask.json.code === "ask_past" && w.sum() === 0, ask.text);
  await w.put(Object.assign({ include_past: true }, ONCE), "/api/affiliates/defaults");
  check("a first default with include calculates", w.sum() === 2000, JSON.stringify(w.rows()));
  const own = await w.put(EVERY);
  check("an own rate over a default does not ask", own.status === 200, own.text);
}
{
  const w = await world();
  const r = await w.req("POST", "/api/apex-partners", { plan: "business_system", name: "Nova", commission: ONCE }, { who: "rafa" });
  const row = r.json && r.json.partner;
  check("adding an affiliate saves its rate", r.status === 200 && row.commission_mode === "percent" && row.commission_value === 2000 && row.commission_months === 1, r.text);
  const bad = await w.req("POST", "/api/apex-partners", { plan: "business_system", name: "Ruim", commission: { mode: null } }, { who: "rafa" });
  check("adding with an unusable rate is refused and nothing is added", bad.status === 400 && !w.d.one("SELECT 1 AS x FROM apex_partners WHERE name = 'Ruim'"), bad.text);
}
