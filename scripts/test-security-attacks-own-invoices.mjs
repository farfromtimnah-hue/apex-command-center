// Security pass 2026-12-08, battle test: Apex's own invoices and repeating invoices (staff
// routes). Values that make the books or the repeating job misbehave: a negative repeat
// interval (the job then makes a new draft on every run), negative amounts, made up dates,
// a business that does not exist, and one business's new invoice moving ANOTHER business's
// repeating invoice forward.
//   node scripts/test-security-attacks-own-invoices.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld();
const d = w.d;
const rec = (b, who) => w.as("POST", "/api/finance-new/recurrences", b, who || "alice");
const inv = (b, who) => w.as("POST", "/api/finance-new/invoices", b, who || "alice");
const nRec = () => d.q("SELECT 1 FROM invoice_recurrence").length, nInv = () => d.q("SELECT 1 FROM invoices").length;
const refused = (before, count) => (r) => r.status === 400 && count() === before;
attack("a business owner calls the staff route", await rec({ client_id: w.A, next_due_at: "2027-01-01", amount_cents: 99700 }, "owner1"), (r) => r.status === 403 || r.status === 404);
let b = nRec();
attack("repeating invoice with interval -1 (the job would never move forward)", await rec({ client_id: w.A, next_due_at: "2027-01-01", amount_cents: 99700, interval_n: -1 }), refused(b, nRec));
attack("repeating invoice with a negative amount", await rec({ client_id: w.A, next_due_at: "2027-01-01", amount_cents: -99700 }), refused(b, nRec));
attack("repeating invoice with a date that is not a date", await rec({ client_id: w.A, next_due_at: "soon", amount_cents: 99700 }), refused(b, nRec));
attack("repeating invoice for a business that does not exist", await rec({ client_id: "no-such-business", next_due_at: "2027-01-01", amount_cents: 99700 }), refused(b, nRec));
attack("repeating invoice ending after -3 times", await rec({ client_id: w.A, next_due_at: "2027-01-01", amount_cents: 99700, end_after_n: -3 }), refused(b, nRec));
const good = await rec({ client_id: w.A, next_due_at: "2027-01-01", amount_cents: 99700, interval_n: 1, interval_unit: "month" });
check("a normal repeating invoice is still made", good.status === 200 && nRec() === b + 1, good.status + " " + good.text.slice(0, 120));
b = nInv();
attack("invoice with a negative amount", await inv({ client_id: w.A, amount_cents: -5000 }), refused(b, nInv));
attack("invoice for a business that does not exist", await inv({ client_id: "no-such-business", amount_cents: 5000 }), refused(b, nInv));
attack("invoice with a due date that is not a date", await inv({ client_id: w.A, amount_cents: 5000, due_at: "tomorrow" }), refused(b, nInv));
const before = d.one("SELECT next_due_at, generated_count FROM invoice_recurrence WHERE id = ?", good.json.id);
const cross = await inv({ client_id: w.B, amount_cents: 5000, satisfy_recurrence_id: good.json.id });
const after = d.one("SELECT next_due_at, generated_count FROM invoice_recurrence WHERE id = ?", good.json.id);
attack("a new invoice for business B moves business A's repeating invoice forward", cross, JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after));
const same = await inv({ client_id: w.A, amount_cents: 99700, satisfy_recurrence_id: good.json.id });
check("the same business's invoice still covers its own repeating invoice", same.status === 200 && d.one("SELECT generated_count AS g FROM invoice_recurrence WHERE id = ?", good.json.id).g === 1, same.status + " " + same.text.slice(0, 120));
process.exit(process.exitCode || 0);
