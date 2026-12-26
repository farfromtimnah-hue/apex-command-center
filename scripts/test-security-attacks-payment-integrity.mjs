// Security pass 2026-12-08, battle test: money on a business's own invoices.
// (1) A salesperson reports a payment, the invoice is voided, the report is then verified:
//     a receipt and an income row for a void invoice.
// (2) Two refunds of the same payment sent at the same moment: together more than was paid.
//   node scripts/test-security-attacks-payment-integrity.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld();
const d = w.d;
const G = "/api/clients/" + w.A + "/gm/";
d.x("INSERT INTO gm_jobs (id, client_id, obra, lead_id) VALUES ('job-p', ?, 'Patio', ?)", w.A, w.leadA);
const inv = (id) => d.x("INSERT INTO gm_invoices (id, client_id, job_id, lead_id, number, status, amount_cents, public_token) VALUES (?, ?, 'job-p', ?, ?, 'sent', 50000, ?)", id, w.A, w.leadA, "INV-" + id, (id + "f".repeat(48)).replace(/[^a-f0-9]/g, "f").slice(0, 48));
// ---- (1) verify after void ----
inv("pi1");
const rep = await w.as("POST", G + "invoices/pi1/payments", { amount_cents: 50000, method: "cash", paid_date: "2026-12-01" }, "seller-sam");
check("set up: the salesperson reports a cash payment (waits for the owner)", rep.status === 200 && rep.json.state === "pending_verification", rep.status + " " + rep.text.slice(0, 160));
const vd = await w.as("POST", G + "invoices/pi1/void", { reason: "wrong customer" }, "owner1");
check("set up: the owner voids the invoice", d.one("SELECT status FROM gm_invoices WHERE id = 'pi1'").status === "void", vd.status + " " + vd.text.slice(0, 160));
const ver = await w.as("POST", G + "payments/" + rep.json.payment_id + "/verify", {}, "owner1");
const p1 = d.one("SELECT state, receipt_number FROM gm_invoice_payments WHERE id = ?", rep.json.payment_id);
attack("verify the reported payment of an invoice that is now void (a receipt and income for a void invoice)", ver, ver.status === 409 && p1.state === "pending_verification" && !p1.receipt_number, JSON.stringify(p1));
// ---- (2) two refunds at once ----
inv("pi2");
const pay = await w.as("POST", G + "invoices/pi2/payments", { amount_cents: 50000, method: "cash", paid_date: "2026-12-01" }, "owner1");
check("set up: the owner records a verified payment of $500.00", pay.status === 200 && pay.json.state === "verified", pay.status + " " + pay.text.slice(0, 160));
const refund = () => w.as("POST", G + "invoices/pi2/credits", { kind: "refund", amount_cents: 40000, reason: "customer asked", payment_id: pay.json.payment_id }, "owner1");
const both = await Promise.all([refund(), refund()]);
const total = d.one("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM gm_invoice_credits WHERE payment_id = ? AND kind = 'refund'", pay.json.payment_id).s;
attack("two $400.00 refunds of one $500.00 payment at the same moment", both[1], total <= 50000, "refunded in total: " + (total / 100).toFixed(2) + " (answers " + both[0].status + ", " + both[1].status + ")");
const third = await w.as("POST", G + "invoices/pi2/credits", { kind: "refund", amount_cents: 10000, reason: "rest", payment_id: pay.json.payment_id }, "owner1");
check("a refund that still fits is accepted", third.status === 200 && d.one("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM gm_invoice_credits WHERE payment_id = ? AND kind = 'refund'", pay.json.payment_id).s === 50000, third.status + " " + third.text.slice(0, 120));
process.exit(process.exitCode || 0);
