// Security pass 2026-12-07, battle test: the card payment webhook of a business
// (Stripe Connect). Forged, stale, another account's, replayed, and a database
// failure in the middle followed by Stripe's retry.
//   node scripts/test-security-attacks-card-webhook.mjs
import { createHmac } from "node:crypto";
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};

const w = await newAttackWorld({ env: { STRIPE_WEBHOOK_SECRET: "whsec_test" } });
const d = w.d;
d.x("INSERT INTO gm_stripe_accounts (client_id, stripe_account_id, charges_enabled, details_submitted, livemode, created_at, updated_at) VALUES (?, 'acct_A', 1, 1, 0, datetime('now'), datetime('now'))", w.A);
d.x("INSERT INTO gm_stripe_accounts (client_id, stripe_account_id, charges_enabled, details_submitted, livemode, created_at, updated_at) VALUES (?, 'acct_B', 1, 1, 0, datetime('now'), datetime('now'))", w.B);
function invoice(id) {
  d.x("INSERT INTO gm_invoices (id, client_id, job_id, number, status, amount_cents, public_token) VALUES (?, ?, 'job-1', ?, 'sent', 50000, ?)", id, w.A, "INV-" + id, (id + "a".repeat(48)).replace(/[^a-f0-9]/g, "a").slice(0, 48));
  return id;
}
function event(id, invId, o) {
  o = o || {};
  return JSON.stringify({ id: id, type: "checkout.session.completed", account: o.account || "acct_A", livemode: false,
    data: { object: { id: "cs_" + id, payment_status: "paid", payment_intent: o.pi || ("pi_" + id), amount_total: 50000, metadata: { apex_invoice_id: invId, apex_client_id: o.client || w.A } } } });
}
async function hook(raw, o) {
  o = o || {};
  const ts = o.ts || Math.floor(Date.now() / 1000);
  const sig = o.sig || createHmac("sha256", o.secret || "whsec_test").update(ts + "." + raw).digest("hex");
  return w.req("POST", "/api/stripe/webhook", raw, { headers: { "Stripe-Signature": "t=" + ts + ",v1=" + sig } });
}
const pays = function (inv) { return d.q("SELECT id FROM gm_invoice_payments WHERE invoice_id = ?", inv).length; };

const i1 = invoice("inv1");
attack("payment event with no valid signature", await hook(event("evt_f1", i1), { sig: "deadbeef" }), function (r) { return r.status >= 400 && pays(i1) === 0; });
attack("payment event signed with the wrong secret", await hook(event("evt_f2", i1), { secret: "whsec_guess" }), function (r) { return r.status >= 400 && pays(i1) === 0; });
attack("a correctly signed event that is one hour old (replay of a captured request)", await hook(event("evt_f3", i1), { ts: Math.floor(Date.now() / 1000) - 3600 }), function (r) { return r.status >= 400 && pays(i1) === 0; });
attack("business B's Stripe account pays off business A's invoice", await hook(event("evt_f4", i1, { account: "acct_B" })), function () { return pays(i1) === 0; });
attack("business B's account, naming itself, on A's invoice id", await hook(event("evt_f5", i1, { account: "acct_B", client: w.B })), function () { return pays(i1) === 0; });

const ok1 = await hook(event("evt_ok", i1));
check("a real payment is recorded once", ok1.status === 200 && pays(i1) === 1, ok1.status + " " + ok1.text.slice(0, 200));
attack("the same event delivered again", await hook(event("evt_ok", i1)), function () { return pays(i1) === 1; });
attack("a second event id for the same payment", await hook(event("evt_ok_2", i1, { pi: "pi_evt_ok" })), function () { return pays(i1) === 1; });
const both = await Promise.all([hook(event("evt_c1", invoice("inv2"))), hook(event("evt_c1", "inv2"))]);
attack("the same event twice at the same moment", both[0], function () { return pays("inv2") === 1; }, "payments: " + pays("inv2"));

// The database fails while the payment is being written; Stripe sends the event again.
const i3 = invoice("inv3");
const realPrepare = w.env.DB.prepare;
let failOnce = true;
w.env.DB.prepare = function (sql) {
  if (failOnce && /INSERT INTO gm_invoice_payments/.test(sql)) { failOnce = false; throw new Error("D1_ERROR: simulated outage"); }
  return realPrepare.apply(w.env.DB, arguments);
};
const down = await hook(event("evt_down", i3));
w.env.DB.prepare = realPrepare;
check("the failed write answers an error, so Stripe sends it again", down.status >= 500 && pays(i3) === 0, down.status + " " + down.text.slice(0, 120));
const retry = await hook(event("evt_down", i3));
attack("Stripe's retry after the failed write: the paid invoice must show the payment", retry, function () { return pays(i3) === 1; }, "payments on the invoice: " + pays(i3) + ", answer: " + retry.text.slice(0, 120));
process.exit(process.exitCode || 0);
