// Security pass 2026-12-08, battle test: a customer's page still shows an OLD text of a
// contract or change order (the company changed and re-signed it meanwhile) and the customer
// signs. The signature landed on the new text they never saw. The pages now send the hash of
// the text they show; a signature for another text is refused and the customer is asked to reload.
//   node scripts/test-security-attacks-sign-stale-text.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld();
const d = w.d;
// ---- change order ----
function changeOrder(id, tok, hash) {
  d.x("INSERT OR IGNORE INTO gm_jobs (id, client_id, obra, lead_id) VALUES ('job-co', ?, 'Paver patio', ?)", w.A, w.leadA);
  d.x("INSERT OR IGNORE INTO gm_jobs (id, client_id, obra, lead_id) VALUES (?, ?, 'Paver patio', ?)", "job-" + id, w.A, w.leadA);
  d.x("INSERT INTO gm_change_orders (id, client_id, job_id, lead_id, number, status, description, items_json, amount_cents, price_before_cents, price_after_cents, public_token, company_signer_name, company_signed_at, company_signature_kind, sent_at, content_hash) " +
    "VALUES (?, ?, ?, ?, ?, 'sent', 'More pavers', '[]', 100000, 0, 100000, ?, 'Pat Owner', datetime('now'), 'typed', datetime('now'), ?)", id, w.A, "job-" + id, w.leadA, "CO-" + id, tok, hash);
}
const SIGN = { consent: true, signer_name: "Jordan Rivers", signature_kind: "typed" };
changeOrder("co-a", "a".repeat(48), "hash-of-the-NEW-text");
const stale = await w.req("POST", "/api/public/change-orders/" + "a".repeat(48) + "/sign", Object.assign({ content_hash: "hash-of-the-OLD-text" }, SIGN));
attack("change order: sign from a page that shows an older text", stale, stale.status === 409 && d.one("SELECT status FROM gm_change_orders WHERE id = 'co-a'").status !== "completed", stale.status + " " + stale.text.slice(0, 140));
const good = await w.req("POST", "/api/public/change-orders/" + "a".repeat(48) + "/sign", Object.assign({ content_hash: "hash-of-the-NEW-text" }, SIGN));
check("change order: the page showing the current text signs", good.status === 200, good.status + " " + good.text.slice(0, 140));
changeOrder("co-b", "b".repeat(48), "hash-b");
const old = await w.req("POST", "/api/public/change-orders/" + "b".repeat(48) + "/sign", SIGN);
check("change order: a page from before this build (sends no hash) still signs", old.status === 200, old.status + " " + old.text.slice(0, 140));
// ---- contract ----
function contract(id, tok, hash) {
  d.x("INSERT INTO gm_contracts (id, client_id, job_id, number, public_token, status, company_signed_at, content_hash) VALUES (?, ?, 'job-co', ?, ?, 'sent', datetime('now'), ?)", id, w.A, "C-" + id, tok, hash);
}
contract("con-a", "c".repeat(48), "contract-hash-NEW");
const cs = await w.req("POST", "/api/public/contracts/" + "c".repeat(48) + "/sign", Object.assign({ content_hash: "contract-hash-OLD" }, SIGN));
attack("contract: sign from a page that shows an older text", cs, cs.status === 409 && d.one("SELECT status FROM gm_contracts WHERE id = 'con-a'").status !== "completed", cs.status + " " + cs.text.slice(0, 140));
// The pages send the hash they show.
import { readFileSync } from "node:fs";
for (const f of ["contract-view.html", "change-order-view.html"]) {
  check(f + " sends the hash of the text it shows with the signature", /body\.content_hash = con\.content_hash/.test(readFileSync(new URL("../" + f, import.meta.url), "utf8")));
}
process.exit(process.exitCode || 0);
