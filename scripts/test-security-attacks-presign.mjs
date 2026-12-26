// Security pass 2026-12-08, battle test: a salesperson asks the signer for the company
// signature on a draft estimate, the signer approves, and the salesperson then changes the
// estimate WITHOUT changing its total (other lines, other payment schedule, other terms)
// and sends it with one link. The approval must not carry over to content the signer never saw.
//   node scripts/test-security-attacks-presign.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld();
const d = w.d;
// The contract settings a business fills in once, as scripts/test-estimate-contract-flow.mjs does.
async function readyUp(estId) {
  const vals = {};
  for (let i = 0; i < 5; i++) {
    const r = await w.gm("POST", "estimates/" + estId + "/send", { full_flow: true, check_only: true });
    if (r.status === 200 && r.json.ready) { return true; }
    ((r.json && r.json.questions) || []).forEach((q) => { const k = q.field; vals[k] = /_days$|_hours$/.test(k) ? "5" : (/date/.test(k) ? "11/16/2026" : "sample " + k); });
    d.x("UPDATE contract_client_settings SET values_json = ? WHERE client_id = ?", JSON.stringify(vals), w.CID);
  }
  return false;
}
d.x("UPDATE gm_leads SET property_type = 'single_family', property_county = 'Hillsborough' WHERE id = ?", w.leadA2);
const e = w.estimate(w.leadA2);     // Nina NoSign's lead: she may not sign for the company
check("set up: the contract settings are complete", await readyUp(e.id));
const P = "estimates/" + e.id;
const nina = (m, rest, body) => w.as(m, "/api/clients/" + w.A + "/gm/" + rest, body, "seller-nina");
const req = await nina("POST", P + "/sign-request", { full_flow: true });
log("TRACE the salesperson asks for the signature -> " + req.status + " " + req.text.slice(0, 140));
const ap = await w.as("POST", "/api/clients/" + w.A + "/gm/" + P + "/sign-approve", { consent: true, signer_name: "Pat Owner", consent_text: "I agree to sign this contract electronically on behalf of the company." }, "owner1");
check("set up: the owner approves the signature on the draft", ap.status === 200, ap.status + " " + ap.text.slice(0, 200));
const stands = async () => { const c = await nina("POST", P + "/send", { full_flow: true, check_only: true }); return c; };
const pre0 = JSON.parse(d.one("SELECT company_presign_json AS j FROM gm_estimates WHERE id = ?", e.id).j);
check("set up: the approval is on file", pre0.approved === true, JSON.stringify(pre0).slice(0, 160));
// Same total, different work and different payment terms.
const cur = await nina("GET", P);
const est = cur.json && (cur.json.estimate || cur.json);
const opt = est.options[0];
const body = { mode: est.mode, job_name: est.job_name, customer_name: est.customer_name, customer_email: est.customer_email, customer_phone: est.customer_phone, customer_address: est.customer_address, valid_until: est.valid_until,
  schedule: [{ label: "Deposit", pct: 90 }, { label: "Completion", pct: 10 }], terms_excluded: "Everything is excluded.",
  options: [{ tier: opt.tier, label: opt.label, items: [{ item_name: "Something else entirely", qty: 1, rate_cents: opt.total_cents, category: "Work" }] }] };
const put = await nina("PUT", P, body);
check("the salesperson changes the lines, the schedule and the exclusions, same total", put.status === 200 && d.one("SELECT total_cents AS t FROM gm_estimate_options WHERE estimate_id = ? AND tier NOT LIKE 'replaced:%'", e.id).t === opt.total_cents, put.status + " " + put.text.slice(0, 200));
const send = await nina("POST", P + "/send", { full_flow: true });
const row = d.one("SELECT status, company_presign_json AS j FROM gm_estimates WHERE id = ?", e.id);
attack("send with one link on the owner's earlier approval after changing the content", send, send.status >= 400 && row.status === "draft", "estimate is now " + row.status + "; answer " + send.text.slice(0, 160));
// Untouched content keeps the approval.
{
  const e2 = w.estimate(w.leadA2);
  await nina("POST", "estimates/" + e2.id + "/sign-request", { full_flow: true });
  await w.as("POST", "/api/clients/" + w.A + "/gm/estimates/" + e2.id + "/sign-approve", { consent: true, signer_name: "Pat Owner", consent_text: "x" }, "owner1");
  const s2 = await nina("POST", "estimates/" + e2.id + "/send", { full_flow: true });
  check("an approved estimate that was NOT changed is still sent by the salesperson", s2.status === 200 && d.one("SELECT status FROM gm_estimates WHERE id = ?", e2.id).status === "sent", s2.status + " " + s2.text.slice(0, 200));
}
process.exit(process.exitCode || 0);
