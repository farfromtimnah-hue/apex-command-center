// Lead card redesign, phase 1: the new lead fields on PUT lead and GET leads.
//
//   node scripts/test-lead-card-fields.mjs
//
// PUT whitelist and validation: is_couple 0 or 1; spouse_name 120; spouse_phone 40; has_kids 0 or 1;
// kids_names 300; decision_maker, default_contact, pref_method_*, lang_* only from their lists;
// sources_json an array of up to 8 strings of up to 60 characters. Over long or unlisted is 400, never cut.
// History: one event per changed new field. GET leads: the new columns, ultimo_contato, and a merged
// copy is never listed (not even in the summary tiles).
import { makeDb, loadWorker, makeStubs, mkReq, USERS, workerSrc } from "./fixtures/lead-reason-harness.mjs";

let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + " got " + JSON.stringify(actual)));
};
const state = { user: USERS.owner };
const database = makeDb();
const W = loadWorker(makeStubs(state));
const env = { DB: database.DB };
// The list route also reads partners and estimates.
const PARTNER_AND_ESTIMATE_TABLES = `CREATE TABLE gm_partners (id TEXT PRIMARY KEY, client_id TEXT, name TEXT, lead_id TEXT);
CREATE TABLE gm_estimate_options (id TEXT PRIMARY KEY, total_cents INTEGER);
CREATE TABLE gm_estimates (id TEXT PRIMARY KEY, client_id TEXT, lead_id TEXT, status TEXT, created_at TEXT, number TEXT, revision INTEGER, sent_at TEXT,
  first_viewed_at TEXT, responded_at TEXT, valid_until TEXT, accepted_at TEXT, accepted_option_id TEXT);`;
database.raw.exec(PARTNER_AND_ESTIMATE_TABLES);
const seed = (id, over) => {
  const row = Object.assign({ id, client_id: "c1", cliente: "Maria", estagio: "novo_lead", vendedor: "Ana Lima" }, over || {});
  const k = Object.keys(row);
  database.raw.prepare("INSERT INTO gm_leads (" + k.join(",") + ") VALUES (" + k.map(() => "?").join(",") + ")").run(...k.map((x) => row[x]));
};
const lead = (id) => database.q("SELECT * FROM gm_leads WHERE id = ?", id)[0];
const evs = (id) => database.q("SELECT field, action, old_value, new_value FROM gm_lead_events WHERE lead_id = ? ORDER BY rowid", id);
const put = async (id, body, user) => {
  state.user = user || USERS.owner;
  const res = await W.handlePutGmLead("c1", id, mkReq(body, {}, "https://w.example/api/clients/c1/gm/leads/" + id), env);
  return { status: res.status, body: await res.json() };
};

seed("L1");
let r = await put("L1", { is_couple: 1, spouse_name: "Carlos", spouse_phone: "(321) 555-0188", has_kids: 1, kids_names: "Ana, Leo",
  decision_maker: "spouse", default_contact: "spouse", pref_method_primary: "whatsapp", pref_method_spouse: "call", lang_primary: "pt", lang_spouse: "en" });
let row = lead("L1");
t("all the new fields save (200)", r.status, 200);
t("the new fields are stored as sent", [row.is_couple, row.spouse_name, row.spouse_phone, row.has_kids, row.kids_names, row.decision_maker, row.default_contact],
  [1, "Carlos", "(321) 555-0188", 1, "Ana, Leo", "spouse", "spouse"]);
t("preferences and languages are stored", [row.pref_method_primary, row.pref_method_spouse, row.lang_primary, row.lang_spouse], ["whatsapp", "call", "pt", "en"]);
t("the spouse phone key follows the spouse phone", row.spouse_phone_key, "3215550188");
t("the PUT answer carries the new fields on the lead", [r.body.lead && r.body.lead.is_couple, r.body.lead && r.body.lead.spouse_name], [1, "Carlos"]);

// true / false are accepted for the two switches
r = await put("L1", { is_couple: false, has_kids: true });
t("true and false are accepted for the switches", [r.status, lead("L1").is_couple, lead("L1").has_kids], [200, 0, 1]);

// validation: 400, and nothing written
const BAD = [
  ["is_couple 2", { is_couple: 2 }], ["is_couple text", { is_couple: "yes" }], ["has_kids 5", { has_kids: 5 }],
  ["spouse_name 121 chars", { spouse_name: "x".repeat(121) }], ["spouse_name a number", { spouse_name: 7 }],
  ["spouse_phone 41 chars", { spouse_phone: "1".repeat(41) }], ["kids_names 301 chars", { kids_names: "k".repeat(301) }],
  ["decision_maker other", { decision_maker: "both" }], ["default_contact none", { default_contact: "nobody" }],
  ["pref_method_primary email", { pref_method_primary: "email" }], ["pref_method_spouse sms", { pref_method_spouse: "sms" }],
  ["lang_primary fr", { lang_primary: "fr" }], ["lang_spouse EN uppercase", { lang_spouse: "EN" }],
  ["sources_json not an array", { sources_json: "Thumbtack" }], ["sources_json 9 entries", { sources_json: ["a", "b", "c", "d", "e", "f", "g", "h", "i"] }],
  ["sources_json a 61 char entry", { sources_json: ["s".repeat(61)] }], ["sources_json a number inside", { sources_json: ["ok", 3] }]
];
const before = JSON.stringify(lead("L1"));
for (const [label, body] of BAD) {
  r = await put("L1", body);
  t("400 for " + label, r.status, 400);
}
t("nothing was written by the refused saves", JSON.stringify(lead("L1")), before);
// the edge values that ARE allowed
r = await put("L1", { spouse_name: "n".repeat(120), spouse_phone: "1".repeat(40), kids_names: "k".repeat(300) });
t("the longest allowed values save", r.status, 200);
// clearing
r = await put("L1", { spouse_name: null, spouse_phone: "", kids_names: null, decision_maker: null, pref_method_primary: null, lang_spouse: null });
row = lead("L1");
t("empty and null clear the optional fields", [r.status, row.spouse_name, row.spouse_phone, row.spouse_phone_key, row.kids_names, row.decision_maker, row.pref_method_primary, row.lang_spouse],
  [200, null, null, null, null, null, null, null]);

// sources
r = await put("L1", { sources_json: ["Thumbtack", " Meta ", ""] });
t("sources_json is stored as a trimmed JSON list without blanks", [r.status, lead("L1").sources_json], [200, JSON.stringify(["Thumbtack", "Meta"])]);
r = await put("L1", { sources_json: [] });
t("an empty list clears sources_json", [r.status, lead("L1").sources_json], [200, null]);

// seller: may edit the people of their own lead, not of someone else's
seed("L2", { vendedor: "Bruno" });
r = await put("L2", { spouse_name: "X" }, USERS.seller);
t("a seller cannot edit a lead that is not theirs (403)", [r.status, lead("L2").spouse_name], [403, null]);
seed("L3");
r = await put("L3", { is_couple: 1, spouse_name: "Rita", decision_maker: "primary" }, USERS.seller);
t("a seller edits the people of their own lead", [r.status, lead("L3").spouse_name, lead("L3").decision_maker], [200, "Rita", "primary"]);
r = await put("L3", { is_couple: 1 }, USERS.otherOwner);
t("an owner of another business is 403", r.status, 403);

// History: one event per genuinely changed new field, none for an unchanged value
seed("L4");
await put("L4", { is_couple: 1, spouse_name: "Rita", kids_names: "Leo" });
await put("L4", { spouse_name: "Rita", kids_names: "Leo, Ana" });
t("history: one event per changed new field", evs("L4").map((e) => e.field + ":" + (e.old_value ?? "") + ">" + e.new_value),
  ["is_couple:0>1", "spouse_name:>Rita", "kids_names:>Leo", "kids_names:Leo>Leo, Ana"]);

// ---- GET leads (a fresh database, so the tiles count only these leads) ----
const db2 = makeDb();
const env2 = { DB: db2.DB };
db2.raw.exec(PARTNER_AND_ESTIMATE_TABLES);
const seed2 = (id, over) => {
  const row = Object.assign({ id, client_id: "c1", cliente: "Maria", estagio: "novo_lead", vendedor: "Ana Lima" }, over || {});
  const k = Object.keys(row);
  db2.raw.prepare("INSERT INTO gm_leads (" + k.join(",") + ") VALUES (" + k.map(() => "?").join(",") + ")").run(...k.map((x) => row[x]));
};
seed2("G1", { cliente: "Visible", vendedor: "Ana Lima", valor: 1000, estagio: "estimate_enviado" });
seed2("G2", { cliente: "Merged away", vendedor: "Ana Lima", valor: 5000, estagio: "estimate_enviado", merged_into_lead_id: "G1", merged_at: "2026-12-01" });
seed2("G3", { cliente: "Other business", client_id: "c2", vendedor: "Ana Lima", estagio: "fechado", valor: 9000 });
db2.raw.prepare("INSERT INTO gm_lead_contacts (id, client_id, lead_id, method, logged_at) VALUES ('K1','c1','G1','Phone call','2026-12-01 10:00:00'),('K2','c1','G1','Text message','2026-12-05 09:30:00')").run();
const list = async (user) => {
  state.user = user;
  const res = await W.handleGetGmLeads("c1", mkReq({}, {}, "https://w.example/api/clients/c1/gm/leads"), env2);
  return { status: res.status, body: await res.json() };
};
let g = await list(USERS.owner);
const names = (g.body.leads || []).map((l) => l.cliente);
t("GET leads: a merged copy is not listed", names.includes("Merged away"), false);
const gl = (g.body.leads || []).find((l) => l.id === "G1") || {};
t("GET leads: contatos_count, primeiro_contato and ultimo_contato", [gl.contatos_count, gl.primeiro_contato, gl.ultimo_contato], [2, "2026-12-01 10:00:00", "2026-12-05 09:30:00"]);
t("GET leads: the new columns come back", ["is_couple", "spouse_name", "spouse_phone", "has_kids", "kids_names", "decision_maker", "default_contact", "pref_method_primary", "pref_method_spouse",
  "lang_primary", "lang_spouse", "phone_key", "spouse_phone_key", "email_key", "sources_json", "merged_into_lead_id", "merged_at", "thumbtack_review_link"].filter((k) => !(k in gl)), []);
t("GET leads: the summary leaves a merged copy out (count and value)", [g.body.summary.leads_totais, g.body.summary.pipeline_ativo], [1, 1000]);
g = await list(USERS.seller);
t("GET leads: a seller's summary leaves it out too", [g.body.summary.leads_totais, g.body.summary.pipeline_ativo], [1, 1000]);

// A new unguarded list query on the main list route fails here: the route's list query and its summary must name the guard.
const listFn = workerSrc.slice(workerSrc.indexOf("async function handleGetGmLeads("), workerSrc.indexOf("async function handleGetGmLeads(") + 9000);
const listEnd = listFn.slice(0, listFn.indexOf("\n}\n"));
t("the main list route has a guard on every FROM gm_leads it reads", listEnd.split("FROM gm_leads").length - 1 >= 3 &&
  (listEnd.match(/merged_into_lead_id IS NULL/g) || []).length >= listEnd.split("FROM gm_leads").length - 1, true);

console.log(fails ? "\n" + fails + " FAILED" : "\nALL PASSED");
process.exit(fails ? 1 : 0);
