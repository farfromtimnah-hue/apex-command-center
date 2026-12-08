// Security pass 2026-12-08, battle test: Apex's own books. One bank deposit used to pay
// two invoices, or the same invoice twice (a double click), and a money OUT row used as a payment.
//   node scripts/test-security-attacks-deposit-match.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld();
const d = w.d;
const inv = (id, cents) => d.x("INSERT INTO invoices (id, client_id, number, status, amount_cents) VALUES (?, ?, ?, 'sent', ?)", id, w.A, "APX-" + id, cents);
const txn = (id, cents) => d.x("INSERT INTO transactions (id, account_id, amount_cents, date, merchant_normalized) VALUES (?, 'acc1', ?, '2026-12-01', 'ZELLE SUNRISE')", id, cents);
const approve = (list, who) => w.as("POST", "/api/finance-new/matches/approve", { matches: list }, who || "alice");
const pays = (i) => d.q("SELECT amount_cents FROM invoice_payments WHERE invoice_id = ? AND undone_at IS NULL", i);
const st = (i) => d.one("SELECT status FROM invoices WHERE id = ?", i).status;
inv("i1", 99700); inv("i2", 99700); txn("t1", 99700);
attack("a business owner calls the staff match route", await approve([{ invoice_id: "i1", transaction_id: "t1" }], "owner1"), (r) => r.status === 403 || r.status === 404);
const a1 = await approve([{ invoice_id: "i1", transaction_id: "t1" }]);
check("set up: staff approve one deposit against one invoice", a1.status === 200 && pays("i1").length === 1 && st("i1") === "paid", a1.status + " " + a1.text.slice(0, 160));
const a2 = await approve([{ invoice_id: "i2", transaction_id: "t1" }]);
attack("the SAME deposit approved against a second invoice", a2, pays("i2").length === 0 && st("i2") === "sent", "second invoice is now " + st("i2") + " with " + pays("i2").length + " payment(s)");
inv("i3", 50000); txn("t3", 50000);
const dbl = await Promise.all([approve([{ invoice_id: "i3", transaction_id: "t3" }]), approve([{ invoice_id: "i3", transaction_id: "t3" }])]);
attack("a double click: the same match approved twice", dbl[1], pays("i3").length === 1, "payments on the invoice: " + pays("i3").length);
inv("i4", 30000); inv("i5", 30000); txn("t4", 30000);
const bulk = await approve([{ invoice_id: "i4", transaction_id: "t4" }, { invoice_id: "i5", transaction_id: "t4" }]);
attack("one deposit named twice inside one batch", bulk, pays("i4").length + pays("i5").length === 1, "payments made: " + (pays("i4").length + pays("i5").length));
inv("i6", 20000); txn("t6", -20000);
const neg = await approve([{ invoice_id: "i6", transaction_id: "t6" }]);
attack("a money OUT row (negative amount) approved as a payment", neg, pays("i6").length === 0, "payments: " + JSON.stringify(pays("i6")));
// An undone match frees the deposit again.
d.x("UPDATE invoice_payments SET undone_at = datetime('now'), undone_by = 'test' WHERE invoice_id = 'i3'"); d.x("UPDATE invoices SET status = 'sent' WHERE id = 'i3'");
const re = await approve([{ invoice_id: "i3", transaction_id: "t3" }]);
check("after an undo the same deposit can be matched again", re.status === 200 && pays("i3").length === 1, re.status + " " + re.text.slice(0, 160));
process.exit(process.exitCode || 0);
