// Switching the contract source back to the Apex template really switches back.
// The real Worker (real router) on a copy of the live D1 schema. No network,
// nothing touches the production database.
//
//   node scripts/test-contract-own-switch.mjs
import { readFileSync } from "node:fs";
import { newWorld } from "./fixtures/flow-world.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
console.error = () => {};

const OWN_TEXT = "OUR OWN WORDING FOR THIS TOPIC, KEPT BY THE BUSINESS.";
const AREAS = ["C01", "C04"];

async function readyUp(w, estId) {
  const vals = {};
  for (let i = 0; i < 5; i++) {
    const r = await w.gm("POST", "estimates/" + estId + "/send", { full_flow: true, check_only: true });
    if (r.status === 200 && r.json.ready) { return true; }
    ((r.json && r.json.questions) || []).forEach((q) => { const k = q.field; vals[k] = /_days$|_hours$/.test(k) ? "5" : (/date/.test(k) ? "11/16/2026" : "sample " + k); });
    w.d.x("UPDATE contract_client_settings SET values_json = ? WHERE client_id = ?", JSON.stringify(vals), w.CID);
  }
  return false;
}
const settings = async (w) => (await w.gm("GET", "contract-settings")).json.settings;
const stored = (w) => JSON.parse(w.d.one("SELECT defaults_json j FROM contract_client_settings WHERE client_id = ?", w.CID).j || "{}");
const ownIds = (obj) => Object.keys(obj).filter((a) => /^OWN-/.test(obj[a]));
async function save(w, patch) {
  const s = await settings(w);
  return w.gm("PUT", "contract-settings", Object.assign({ trades: s.trades, builds_pools: s.builds_pools, defaults: s.defaults, signers: s.signers, owner_signer_name: s.owner_signer_name, owner_signer_phone: s.owner_signer_phone, source: s.source, values: s.values }, patch || {}));
}
// A new customer contract through the one link: send, accept, read the text.
async function newContract(w) {
  const lead = w.lead();
  w.d.x("UPDATE gm_leads SET property_type = 'single_family', property_county = 'Hillsborough' WHERE id = ?", lead);
  const e = w.estimate(lead);
  if (!(await readyUp(w, e.id))) { throw new Error("settings not ready"); }
  await w.gm("POST", "estimates/" + e.id + "/send", { full_flow: true, consent: true, signer_name: "Pat Owner", consent_text: "I agree to sign this contract electronically on behalf of the company." });
  await w.pub("POST", "/estimates/" + e.token + "/accept", { consent: true, signer_name: "Jordan Rivers", signature_kind: "typed", consent_text_version: "2026-10-04.1" });
  const con = w.d.q("SELECT * FROM gm_contracts ORDER BY rowid DESC")[0];
  const raw = w.env.ASSETS.m.get(con.snapshot_r2_key);
  const snap = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
  return { con: con, selections: JSON.parse(con.selections_json), text: snap.sections.map((s) => s.text).join("\n") };
}

const w = newWorld();
// The Apex choices the business made before it ever used its own contract.
const first = await save(w, { defaults: { C01: "C01-B", C05: "C05-B" } });
ok(first.status === 200 && stored(w).C01 === "C01-B", "the business saves its Apex choices");

w.d.x("INSERT INTO gm_contract_own_templates (id, client_id, r2_key, original_name, page_count, mapping_json, model, status, uploaded_by, lawyer_reviewed) VALUES ('aaaaaaaa-1111', ?, 'k', 'mine.pdf', 2, ?, 'm', 'pending_review', 'owner', 1)",
  w.CID, JSON.stringify({ areas: AREAS.map((k) => ({ key: k, name: k, excerpt: OWN_TEXT + " " + k })), unmatched: [] }));
const rev = await w.gm("POST", "contract-own-templates/aaaaaaaa-1111/reviewed", {});
ok(rev.status === 200 && rev.json.clauses === 2, "the owner confirms the own upload (" + rev.status + ")");

const toClient = await save(w, { source: "client" });
ok(toClient.status === 200 && ownIds(toClient.json.settings.defaults).sort().join() === "C01,C04", "while source is client the settings show the own wording in its areas");
ok(ownIds(stored(w)).length === 0, "no own option id is stored in defaults_json");
ok(stored(w).C01 === "C01-B" && stored(w).C05 === "C05-B", "the earlier Apex choices stay stored");
const a = await newContract(w);
ok(a.text.indexOf(OWN_TEXT) !== -1 && ownIds(a.selections).length === 2, "a contract made on source client carries the own wording");

// Before saving: tapping Apex standard template shows the earlier Apex choices
// at once (the REAL screen function from gm.js, both copies).
{
  const st = toClient.json.settings;
  for (const file of ["gm.js", "ios/App/App/public/gm.js"]) {
    const gm = readFileSync(new URL("../" + file, import.meta.url), "utf8");
    const i = gm.indexOf("function gmConPickSource(");
    ok(i > 0 && gm.indexOf("onclick=\"gmConPickSource(\\'apex\\')\"") !== -1 && gm.indexOf("onclick=\"gmConPickSource(\\'client\\')\"") !== -1, file + ": both source buttons use one function");
    if (i < 0) { continue; }
    const code = gm.slice(i, gm.indexOf("\n}", i) + 2);
    const draft = { source: "client", defaults: JSON.parse(JSON.stringify(st.defaults)) };
    draft.defaults.C05 = "C05-A";   // an edit not yet saved, on another topic
    let drawn = 0;
    const pick = new Function("gmConDraft", "gmConSettings", "gmRenderEstimatesTab", code + "\nreturn gmConPickSource;")(draft, { settings: st }, () => { drawn++; });
    pick("apex");
    ok(draft.source === "apex" && ownIds(draft.defaults).length === 0 && draft.defaults.C01 === "C01-B" && drawn === 1, file + ": the clause boxes show the earlier Apex choices right away (" + JSON.stringify(draft.defaults) + ")");
    ok(draft.defaults.C05 === "C05-A" && !draft.defaults.C04, file + ": an unsaved edit elsewhere is kept, and a topic with no earlier choice shows Apex's standard one");
    pick("client");
    ok(draft.source === "client" && ownIds(draft.defaults).sort().join() === "C01,C04" && draft.defaults.C05 === "C05-A", file + ": going back to My own contract shows the own wording again");
  }
}

// A second save while still on client keeps the stored Apex choice.
await save(w, {});
ok(stored(w).C01 === "C01-B" && ownIds(stored(w)).length === 0, "saving again while on client keeps the earlier Apex choice");

// The screen sends what it shows (own ids) together with the new source.
const toApex = await save(w, { source: "apex" });
const sApex = toApex.json.settings;
ok(toApex.status === 200 && ownIds(sApex.defaults).length === 0, "after switching back the settings show no own ids");
ok(sApex.defaults.C01 === "C01-B" && sApex.defaults.C05 === "C05-B", "the earlier Apex choices are back");
const b = await newContract(w);
ok(b.text.indexOf(OWN_TEXT) === -1 && ownIds(b.selections).length === 0, "a new contract after switching back has no own wording");
ok(b.selections.C01 === "C01-B", "and it uses the earlier Apex choice");
ok(JSON.parse(w.d.one("SELECT selections_json j FROM gm_contracts WHERE id = ?", a.con.id).j).C01 === a.selections.C01, "the contract already created keeps its own saved selections");

const again = await save(w, { source: "client" });
ok(ownIds(again.json.settings.defaults).length === 2, "switching to client again brings the own wording back");
const c = await newContract(w);
ok(c.text.indexOf(OWN_TEXT) !== -1, "and a new contract carries it");

// Data already stored the old way (own ids inside defaults_json).
const own01 = w.d.one("SELECT id FROM contract_clause_options WHERE scope = ? AND area_id = 'C01'", w.CID).id;
w.d.x("UPDATE contract_client_settings SET source = 'apex', defaults_json = ? WHERE client_id = ?", JSON.stringify({ C01: own01, C05: "C05-B" }), w.CID);
const old = await settings(w);
ok(old.defaults.C01 === undefined && old.defaults.C05 === "C05-B", "an own id already stored is ignored while source is apex");
const d = await newContract(w);
ok(d.text.indexOf(OWN_TEXT) === -1, "and such a contract has no own wording");

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
