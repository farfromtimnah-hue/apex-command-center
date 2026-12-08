// Security pass 2026-12-08, battle test: what a CUSTOMER gets back from the change order
// link. The page payload is already limited to what the page prints; the answer to signing
// still carried the project's internal cost changes (material, labor, other).
//   node scripts/test-security-attacks-change-order-costs.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld();
const d = w.d;
const tok = "e".repeat(48);
d.x("INSERT INTO gm_jobs (id, client_id, obra, lead_id) VALUES ('job-co', ?, 'Paver patio', ?)", w.A, w.leadA);
const items = [{ item_name: "Extra pavers", qty: 2, unit: "sq ft", rate_cents: 50000, amount_cents: 100000, kind: "add", material_cost_cents: 31111, labor_cost_cents: 22222, other_cost_cents: 3333, pricing_id: "pr-secret" }];
d.x("INSERT INTO gm_change_orders (id, client_id, job_id, lead_id, number, status, description, items_json, amount_cents, price_before_cents, price_after_cents, public_token, company_signer_name, company_signed_at, company_signature_kind, sent_at) " +
  "VALUES ('co-1', ?, 'job-co', ?, 'CO-0001', 'sent', 'More pavers', ?, 100000, 0, 100000, ?, 'Pat Owner', datetime('now'), 'typed', datetime('now'))", w.A, w.leadA, JSON.stringify(items), tok);
const secret = /31111|22222|3333|pr-secret|material|labor_|other_delta|cost/i;
const view = await w.req("GET", "/api/public/change-orders/" + tok);
attack("the customer opens the change order: internal costs in the page data", view, view.status === 200 && !secret.test(view.text), (view.text.match(secret) || [""])[0]);
const sign = await w.req("POST", "/api/public/change-orders/" + tok + "/sign", { consent: true, signer_name: "Jordan Rivers", signature_kind: "typed" });
check("set up: the customer signs", sign.status === 200 && sign.json.signed === true, sign.status + " " + sign.text.slice(0, 200));
attack("the answer to the customer's signature carries the project's cost changes", sign, !secret.test(sign.text), sign.text.slice(0, 260));
check("the change was still applied to the project", !!d.one("SELECT applied_at FROM gm_change_orders WHERE id = 'co-1'").applied_at);
process.exit(process.exitCode || 0);
