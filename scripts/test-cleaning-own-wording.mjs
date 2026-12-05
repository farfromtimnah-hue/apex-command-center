// A cleaning business's own wording reaches its customer contracts. The real
// Worker (real router) on the copy of the live schema with the cleaning
// library. No network.
//
//   node scripts/test-cleaning-own-wording.mjs
import { newWorld } from "./fixtures/flow-world.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
console.error = () => {};

const AREAS = Array.from({ length: 19 }, (x, i) => "CL" + String(i + 1).padStart(2, "0"));
const text = (a) => "OWN CLEANING WORDING FOR " + a + " ONLY.";
const NOTE = "Some clauses are the business's own wording";

const w = newWorld({ trades: ["cleaning"], migrations: ["migrations/contracts_e_cleaning.sql"] });
const settings = async () => (await w.gm("GET", "contract-settings")).json;
const stored = () => JSON.parse(w.d.one("SELECT defaults_json j FROM contract_client_settings WHERE client_id = ?", w.CID).j || "{}");
async function save(patch) {
  const s = (await settings()).settings;
  return w.gm("PUT", "contract-settings", Object.assign({ trades: s.trades, builds_pools: s.builds_pools, defaults: s.defaults, signers: s.signers, owner_signer_name: s.owner_signer_name, owner_signer_phone: s.owner_signer_phone, source: s.source, values: s.values }, patch || {}));
}
const valueFor = (k) => (/claim_window/.test(k) ? "24" : /_date|ack_deadline/.test(k) ? "11/16/2026" : (/fee|price|amount/.test(k) ? "45.00" : (/percent|rate|days|hours|minutes|months/.test(k) ? "5" : "sample " + k)));
const lead = () => { const id = w.lead(); w.d.x("UPDATE gm_leads SET property_type = 'single_family', property_county = 'Hillsborough' WHERE id = ?", id); return id; };
// One link: the form's questions answered, send, accept; the signed text.
async function newAgreement(tpl) {
  const e = w.estimate(lead(), { price: 18000, jobName: "House cleaning", schedule: [{ label: "On completion", pct: 100 }] });
  const answers = {};
  const base = { full_flow: true, cleaning_template: tpl || "T1", flags: { oral_notice_done: true } };
  let ready = null;
  for (let i = 0; i < 6; i++) {
    ready = (await w.gm("POST", "estimates/" + e.id + "/send", Object.assign({ check_only: true, answers }, base))).json;
    if (ready.ready) { break; }
    (ready.questions || []).forEach((q) => { answers[q.field] = valueFor(q.field); });
  }
  const sent = await w.gm("POST", "estimates/" + e.id + "/send", Object.assign({ answers, consent: true, signer_name: "Pat Owner", consent_text: "I agree." }, base));
  if (sent.status !== 200) { throw new Error("send " + sent.status + " " + sent.text.slice(0, 600) + " " + JSON.stringify(ready.blockers)); }
  const acc = await w.pub("POST", "/estimates/" + e.token + "/accept", { consent: true, signer_name: "Jordan Rivers", signature_kind: "typed", consent_text_version: "2026-10-04.1" });
  if (!acc.json.contract_link) { throw new Error("no contract: " + JSON.stringify(w.d.q("SELECT reason FROM gm_homeowner_responses"))); }
  const con = w.d.q("SELECT * FROM gm_contracts ORDER BY rowid DESC")[0];
  const raw = w.env.ASSETS.m.get(con.snapshot_r2_key);
  const snap = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
  return { con, sel: JSON.parse(con.selections_json), text: snap.sections.map((s) => s.text).join("\n"), whole: JSON.stringify(snap), leadId: e.leadId };
}

// ── upload, confirm, use my own contract ──
w.d.x("INSERT INTO gm_contract_own_templates (id, client_id, r2_key, original_name, page_count, mapping_json, model, status, uploaded_by, lawyer_reviewed) VALUES ('bbbbbbbb-2222', ?, 'k', 'mine.pdf', 3, ?, 'm', 'pending_review', 'owner', 0)",
  w.CID, JSON.stringify({ areas: AREAS.map((k) => ({ key: k, name: k, excerpt: text(k) })), unmatched: [] }));
const rev = await w.gm("POST", "contract-own-templates/bbbbbbbb-2222/reviewed", {});
ok(rev.status === 200 && rev.json.clauses === 19, "the owner confirms an upload with the areas CL01 to CL19 (" + rev.status + ", " + (rev.json && rev.json.clauses) + ")");
const saved = await save({ source: "client" });
const eff = saved.json.settings.defaults;
ok(saved.status === 200 && AREAS.every((a) => /^OWN-/.test(eff[a] || "")), "saving \"my own contract\" selects the own wording in every cleaning area");
ok(Object.keys(stored()).every((a) => !/^OWN-/.test(stored()[a])), "no own id is stored");

const view = await settings();
const slot = (v, id) => v.cleaning_areas.flatMap((a) => a.slots).find((s) => s.id === id);
const ownStd = (v, id) => ((slot(v, id) || { options: [] }).options.filter((o) => /^OWN-/.test(o.id) && o.standard_for.length)[0] || null);
ok(["CL01", "CL15", "CL16", "CL17"].every((id) => !!ownStd(view, id) && ownStd(view, id).private === true), "the settings clause screen marks the own wording as the choice in CL01, CL15, CL16 and CL17");
ok(["CL01", "CL16", "CL17"].every((id) => slot(view, id).options.filter((o) => !/^OWN-/.test(o.id)).every((o) => o.standard_for.length === 0 || !ownStd(view, id))), "and no longer marks the Apex main option there");

const pdf = await w.W.wizLawyerHtml(w.env, w.CID);
ok(["CL01", "CL15", "CL16", "CL17"].every((a) => pdf.html.indexOf(text(a)) !== -1) && /Your own wording, from your uploaded contract\./.test(pdf.html), "the lawyer PDF prints the own wording and says it is the business's own");

// An agreement built from the project (the one link form cannot answer the office tax questions).
async function handAgreement(tpl) {
  const e = w.estimate(lead(), { price: 18000, jobName: "Cleaning", schedule: [{ label: "On completion", pct: 100 }] });
  await w.gm("POST", "estimates/" + e.id + "/send");
  await w.pub("POST", "/estimates/" + e.token + "/accept", { consent: true, signer_name: "Jordan Rivers", signature_kind: "typed", consent_text_version: "2026-10-04.1" });
  const job = w.d.one("SELECT id FROM gm_jobs WHERE lead_id = ?", e.leadId);
  const made = await w.gm("POST", "jobs/" + job.id + "/contracts", { cleaning_template: tpl });
  if (!made.json || !made.json.contract_id) { throw new Error("create " + made.status + " " + made.text.slice(0, 600)); }
  const sel = JSON.parse(w.d.one("SELECT selections_json j FROM gm_contracts WHERE id = ?", made.json.contract_id).j);
  const view = await w.gm("GET", "contracts/" + made.json.contract_id + "/preview");
  return { sel, text: view.text, whole: view.text, jobId: job.id, id: made.json.contract_id };
}
const a = await newAgreement("T1");
// CL16 (turnovers) and CL17 (offices) are topics of their own templates.
const t3 = await handAgreement("T3"), t4 = await handAgreement("T4");
for (const [id, doc] of [["CL01", a], ["CL15", a], ["CL16", t3], ["CL17", t4]]) {
  ok(/^OWN-/.test(doc.sel[id] || "") && doc.text.indexOf(text(id)) !== -1, id + ": a new agreement starts with the own wording, and its text holds it (" + doc.sel[id] + ")");
}
ok(a.sel["CL04-D"] === "CL04-D" && t3.sel["CL16-B"] === "CL16-B" && t4.sel["CL17-B"] === "CL17-B", "Apex's smaller add-on paragraphs of the same topics stay");
const count = AREAS.filter((id) => a.text.indexOf(text(id)) !== -1).length;
ok(count >= 15, "the signed residential agreement holds the own wording of " + count + " topics");
ok([a, t3, t4].every((d) => d.whole.replace(/&#39;/g, "'").indexOf(NOTE) !== -1 && /not reviewed by a lawyer/.test(d.whole)), "each carries the own-wording notice");

// A later agreement on the same project copies the earlier one: still the own wording.
w.d.x("UPDATE gm_contracts SET status = 'void', selections_json = json_set(selections_json, '$.CL01', 'CL01-A') WHERE id = ?", t3.id);
const second = await w.gm("POST", "jobs/" + t3.jobId + "/contracts", { cleaning_template: "T3" });
if (second.status !== 200) { console.log(second.text.slice(0, 500)); }
const secondSel = second.json && second.json.contract_id ? JSON.parse(w.d.one("SELECT selections_json j FROM gm_contracts WHERE id = ?", second.json.contract_id).j) : {};
ok(second.status === 200 && /^OWN-/.test(secondSel.CL01 || "") && /^OWN-/.test(secondSel.CL16 || ""), "an agreement copied from an earlier one while on \"my own contract\" also starts with it (" + second.status + ", " + secondSel.CL01 + ")");

// ── back to the standard source ──
const back = await save({ source: "apex" });
ok(AREAS.every((x) => !/^OWN-/.test(back.json.settings.defaults[x] || "")), "switching back: the settings show no own ids");
const view2 = await settings();
ok(view2.cleaning_areas.flatMap((x) => x.slots).every((s) => s.options.every((o) => !/^OWN-/.test(o.id))), "the clause screen offers no own option");
const pdf2 = await w.W.wizLawyerHtml(w.env, w.CID);
ok(pdf2.html.indexOf("OWN CLEANING WORDING") === -1, "the lawyer PDF holds no own wording");
const kept = await w.gm("GET", "contracts/" + second.json.contract_id);
ok(kept.status === 200 && /^OWN-/.test(kept.json.contract.selections.CL01 || ""), "a contract already created keeps its own saved selection");
const keptText = await w.gm("GET", "contracts/" + second.json.contract_id + "/preview");
ok(keptText.status === 200 && keptText.text.indexOf(text("CL01")) !== -1, "and its preview still prints that wording (never silently dropped) (" + keptText.status + ")");
const edit = await w.gm("PUT", "contracts/" + second.json.contract_id, { answers: {} });
ok(edit.status === 200 && /^OWN-/.test(JSON.parse(w.d.one("SELECT selections_json j FROM gm_contracts WHERE id = ?", second.json.contract_id).j).CL01 || ""), "saving that contract again keeps it (" + edit.status + ")");
const b = await newAgreement();
ok(b.text.indexOf("OWN CLEANING WORDING") === -1 && Object.values(b.sel).every((v) => !/^OWN-/.test(v)) && b.whole.indexOf(NOTE) === -1, "a new agreement on the standard source holds no own wording and no notice");

// ── a withdrawn upload never drops a clause quietly ──
w.d.x("UPDATE contract_clause_options SET status = 'withdrawn' WHERE scope = ?", w.CID);
const gone = await w.gm("GET", "contracts/" + second.json.contract_id);
ok(gone.status === 200 && (gone.json.contract.blockers || []).some((x) => x.code === "cleaning_own_gone"), "a draft that still points at withdrawn wording is blocked until a clause is chosen again");

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
