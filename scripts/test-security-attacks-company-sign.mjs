// Security pass 2026-12-08, battle test: who may put the COMPANY's signature on a document.
// The app's own permission is the signer list in the contract settings (plus the owner).
// A staff, staff with finance or partner login that is not on that list signed anyway, in
// the owner's name, and could add a salesperson to the signer list.
//   node scripts/test-security-attacks-company-sign.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld();
const d = w.d;
const G = "/api/clients/" + w.A + "/gm/";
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
const SIGN = { consent: true, signer_name: "Pat Owner", consent_text: "I agree to sign this contract electronically on behalf of the company." };
const signersBefore = d.one("SELECT signers_json AS j FROM contract_client_settings WHERE client_id = ?", w.A).j;
let first = true;
for (const who of ["staff1", "fin1", "partner1"]) {
  const e = w.estimate(w.leadA2);
  if (first) { check("set up: the contract settings are complete", await readyUp(e.id)); first = false; }
  await w.as("POST", G + "estimates/" + e.id + "/sign-request", { full_flow: true }, "seller-nina");
  const r = await w.as("POST", G + "estimates/" + e.id + "/sign-approve", Object.assign({ grant_seller: true }, SIGN), who);
  const pre = JSON.parse(d.one("SELECT company_presign_json AS j FROM gm_estimates WHERE id = ?", e.id).j);
  attack(who + " (not on the signer list) approves the company signature in the owner's name", r, r.status === 403 && pre.pending === true, "approval on file: " + JSON.stringify({ approved: pre.approved, signer: pre.signer_name }));
  const e2 = w.estimate(w.leadA2);
  const s = await w.as("POST", G + "estimates/" + e2.id + "/send", Object.assign({ full_flow: true }, SIGN), who);
  attack(who + " sends an estimate with one link, signing for the company", s, s.status === 403 && d.one("SELECT status FROM gm_estimates WHERE id = ?", e2.id).status === "draft", s.status + " " + s.text.slice(0, 120));
}
attack("after those attempts the signer list is unchanged (no salesperson was added to it)", "list", d.one("SELECT signers_json AS j FROM contract_client_settings WHERE client_id = ?", w.A).j === signersBefore);
// The permission the app has: the owner, and a login on the signer list.
{
  const e = w.estimate(w.leadA2);
  await w.as("POST", G + "estimates/" + e.id + "/sign-request", { full_flow: true }, "seller-nina");
  const r = await w.as("POST", G + "estimates/" + e.id + "/sign-approve", SIGN, "owner1");
  check("the owner still approves", r.status === 200, r.status + " " + r.text.slice(0, 120));
  const e3 = w.estimate(w.leadA);
  d.x("UPDATE gm_leads SET property_type = 'single_family', property_county = 'Hillsborough' WHERE id = ?", w.leadA);
  const s = await w.as("POST", G + "estimates/" + e3.id + "/send", Object.assign({ full_flow: true }, SIGN, { signer_name: "Sam Seller" }), "seller-sam");
  check("a salesperson on the signer list still signs", s.status === 200, s.status + " " + s.text.slice(0, 160));
  // The owner adds a staff person to the signer list through the settings, as the picker does.
  const got = await w.as("GET", G + "contract-settings", undefined, "owner1");
  const people = (got.json && got.json.salespeople) || [];
  check("the picker's list offers the partner and staff logins with their role", people.some((p) => p.username === "staff1" && p.role === "staff") && people.some((p) => p.username === "partner1" && p.role === "partner"), JSON.stringify(people));
  const list = JSON.parse(signersBefore); list.push({ name: "Stu Staff", username: "staff1", phone: "8135550144" }, { name: "Mallory", username: "owner2", phone: "8135550145" });
  const saved = await w.as("PUT", G + "contract-settings", { signers: list }, "owner1");
  const now = JSON.parse(d.one("SELECT signers_json AS j FROM contract_client_settings WHERE client_id = ?", w.A).j);
  check("the owner saves the staff person as a signer; the link to the login is kept", saved.status === 200 && now.some((x) => x.username === "staff1"), saved.status + " " + saved.text.slice(0, 160));
  attack("a signer linked to a login of ANOTHER business", saved, !now.some((x) => x.username === "owner2"), JSON.stringify(now));
  attack("a staff login adds itself to the signer list", await w.as("PUT", G + "contract-settings", { signers: list }, "fin1"), (r) => r.status === 403);
  const e4 = w.estimate(w.leadA2);
  const s4 = await w.as("POST", G + "estimates/" + e4.id + "/send", Object.assign({ full_flow: true }, SIGN, { signer_name: "Stu Staff" }), "staff1");
  const pre4 = JSON.parse(d.one("SELECT company_presign_json AS j FROM gm_estimates WHERE id = ?", e4.id).j || "{}");
  check("a staff login that IS on the signer list signs, under their own name", s4.status === 200 && pre4.signer_name === "Stu Staff", s4.status + " " + JSON.stringify(pre4).slice(0, 160));
}
process.exit(process.exitCode || 0);
