// Promo codes: Stripe's own box on every subscription checkout, and what a discounted or free first invoice does to
// fulfilment, the stored monthly amount, affiliate commission and refunds. The Stripe shapes are written from the docs.
//   node scripts/test-billing-promo.mjs
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
let en = 0;
const ev = (type, obj) => ({ id: "evt_p" + (++en) + Math.random().toString(36).slice(2, 8), object: "event", type: type, livemode: false, data: { object: obj } });

async function world() {
  const w = await newBilling({ migrations: ["migrations/affiliates_core.sql"] });
  w.openSandbox(); w.stripeFake(); await w.staff();
  w.d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap1', 'Carla', 'abcdefghijklmn', 'business_system')");
  w.setting("affiliates_enabled", "1"); w.setting("affiliate_default_mode", "percent"); w.setting("affiliate_default_value", "2000");
  const base = w.fake.stripe;
  w.invoiceOfPi = {};
  w.fake.stripe = async (rec) => rec.path === "/v1/invoice_payments"
    ? { json: { data: [{ invoice: w.invoiceOfPi[rec.params.get("payment[payment_intent]")] }] } } : base(rec);
  const s = await w.req("POST", "/api/signup/start", { business_name: "Sparkle Cleaning", owner_name: "Ana", country: "1", phone: "(407) 555-0123", language: "en", plan_key: "cleaning_month", website: "", elapsed_ms: 9000, affiliate_ref: "abcdefghijklmn", affiliate_via: "link" });
  await w.req("POST", "/api/signup/verify", { token: s.json.token, code: "123456" });
  await w.req("POST", "/api/signup/checkout", { token: s.json.token, terms_version: "t-1", renewal_consent: true, adult_business: true });
  w.token = s.json.token; w.session = Object.keys(w.sessions).pop();
  w.create = w.calls.stripe.find((c) => c.method === "POST" && c.path === "/v1/checkout/sessions");
  w.row = () => w.d.one("SELECT * FROM billing_signups ORDER BY rowid DESC");
  w.pay2 = (status) => {
    const id = w.pay(w.session, { paymentStatus: status });
    w.subs[id].items.data[0].price = { id: "price_clean_m", unit_amount: 9900, recurring: { interval: "month", interval_count: 1 } };
    return id;
  };
  // The newer invoice and charge shapes: no charge on the invoice, no invoice on the charge.
  w.invoice = (subId, id, amount) => ({ id: id, customer: w.subs[subId].customer, parent: { subscription_details: { subscription: subId } }, amount_paid: amount, currency: "usd" });
  w.events = () => w.d.q("SELECT kind, amount_cents, commission_cents, stripe_invoice_id FROM affiliate_events ORDER BY rowid");
  w.monthly = () => w.d.one("SELECT monthly_amount_cents AS m FROM clients WHERE id = ?", w.row().client_id).m;
  return w;
}

{
  const w = await world();
  check("sign up checkout: asks Stripe for its own promo code box", w.create.params.get("allow_promotion_codes") === "true", w.create.body);
}
{
  // A discounted first invoice: $99.00 plan, $49.50 collected.
  const w = await world();
  const sub = w.pay2("paid");
  await w.hook(w.completedEvent(w.session));
  check("discount: the sign up is fulfilled", w.row().state === "done", w.row().state);
  check("discount: the stored monthly amount is the real recurring price, not what the first invoice collected", w.monthly() === 9900, String(w.monthly()));
  await w.hook(ev("invoice.paid", w.invoice(sub, "in_1", 4950)));
  check("discount: commission is on the money received (20 percent of $49.50)", w.events().length === 1 && w.events()[0].commission_cents === 990, JSON.stringify(w.events()));
  w.invoiceOfPi.pi_1 = "in_1";
  await w.hook(ev("charge.refunded", { id: "ch_1", customer: w.subs[sub].customer, payment_intent: "pi_1", amount_refunded: 4950, currency: "usd" }));
  const rows = w.events();
  check("discount: a full refund takes back exactly the commission that was earned (charge with no invoice on it)", rows.length === 2 && rows[1].commission_cents === -990 && rows[1].stripe_invoice_id === "in_1", JSON.stringify(rows));
}
{
  const w = await world();
  const sub = w.pay2("paid");
  await w.hook(w.completedEvent(w.session));
  await w.hook(ev("invoice.paid", w.invoice(sub, "in_1", 4950)));
  w.invoiceOfPi.pi_1 = "in_1";
  await w.hook(ev("charge.refunded", { id: "ch_1", customer: w.subs[sub].customer, payment_intent: "pi_1", amount_refunded: 2475, currency: "usd" }));
  check("discount: a half refund takes back half the commission", w.events()[1].commission_cents === -495, JSON.stringify(w.events()));
}
{
  // A 100 percent code: nothing collected today.
  const w = await world();
  const sub = w.pay2("no_payment_required");
  const r = await w.hook(w.completedEvent(w.session));
  check("100 percent: the sign up is fulfilled (webhook)", r.status === 200 && w.row().state === "done", r.text + " " + w.row().state);
  check("100 percent: the business has access and the stored amount is the real recurring price", w.monthly() === 9900 && w.d.one("SELECT status FROM billing_accounts WHERE client_id = ?", w.row().client_id).status === "active", String(w.monthly()));
  await w.hook(ev("invoice.paid", w.invoice(sub, "in_free", 0)));
  check("100 percent: a zero invoice earns no commission row", w.events().length === 0, JSON.stringify(w.events()));
  await w.hook(ev("invoice.paid", w.invoice(sub, "in_2", 9900)));
  check("100 percent: the first real payment later earns commission", w.events().length === 1 && w.events()[0].commission_cents === 1980, JSON.stringify(w.events()));
  const f = await w.req("POST", "/api/signup/finish", { token: w.token, session_id: w.session });
  check("100 percent: the person's finish page gets the sign in invite", f.status === 200 && !!f.json.invite_url, f.text);
}
{
  const w = await world();
  w.pay2("no_payment_required");
  w.d.x("UPDATE billing_signups SET updated_at = '2020-01-01T00:00:00.000Z'");
  await w.W.billingSweep(w.env, {});
  check("100 percent: a lost webhook is finished by the sweep", w.row().state === "done", w.row().state);
}
{
  const w = await world();
  w.pay2("unpaid");
  await w.hook(w.completedEvent(w.session));
  check("unpaid is still never enough", w.row().state === "checkout" && w.d.q("SELECT 1 FROM clients WHERE id = ?", w.row().client_id).length === 0, w.row().state);
}
{
  // The paid invoice arrives BEFORE the account exists.
  const w = await world();
  const sub = w.pay2("paid");
  const e = ev("invoice.paid", w.invoice(sub, "in_early", 9900));
  const early = await w.hook(e);
  check("invoice first: not marked processed, Stripe is asked to send it again", early.status === 409 && !w.d.one("SELECT processed_at FROM billing_events WHERE event_id = ?", e.id).processed_at, early.text);
  await w.hook(w.completedEvent(w.session));
  const again = await w.hook(e);
  check("invoice first: the second delivery records the commission once", again.status === 200 && w.events().length === 1 && w.events()[0].commission_cents === 1980, again.text + JSON.stringify(w.events()));
}

console.log = log;
console.log(process.exitCode ? "\nFAILED" : "\nAll promo code checks passed");
