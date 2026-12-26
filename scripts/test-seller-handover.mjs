// Salesperson handover: the REAL Worker functions on an in-memory SQLite
// (scripts/fixtures/d1-shim.mjs). No network, no production database.
//
//   node scripts/test-seller-handover.mjs
import { makeDb, build, baseStubs } from "./fixtures/d1-shim.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };

const F_NAMES = ["gmHandoverTarget", "gmHandoverWork", "gmHandoverSellers", "handleGmSellerHandover",
  "gmHandoverStageOpen", "gmSellerRunsLead", "gmSellerLeadGuard", "gmInvSellerGuardJob", "sellerCanActOnLead", "sessionSellerName", "passkeyPeopleActor", "passkeyMayManage", "passkeyForbidden", "isAdminRole",
  "loginSwitchedOff", "loginOldSellerLogins", "easternDateStr", "gmLogLeadEvents"];
const VARS = ["PASSKEY_ONLY_HASH"];

const d = makeDb([]);
[
  "DROP TABLE IF EXISTS gm_leads", "DROP TABLE IF EXISTS gm_jobs", "DROP TABLE IF EXISTS gm_events", "DROP TABLE IF EXISTS gm_config",
  "DROP TABLE IF EXISTS gm_lead_events", "DROP TABLE IF EXISTS login_people", "DROP TABLE IF EXISTS client_logins",
  "CREATE TABLE gm_leads (id TEXT, client_id TEXT, cliente TEXT, estagio TEXT, vendedor TEXT, vendedor_secundario TEXT, comissao REAL, updated_by TEXT, updated_at TEXT, merged_into_lead_id TEXT)",
  "CREATE TABLE gm_jobs (id TEXT, client_id TEXT, obra TEXT, job_name TEXT, vendedor TEXT, lead_id TEXT, status TEXT, updated_at TEXT, run_by TEXT)",
  "CREATE TABLE gm_events (id TEXT, client_id TEXT, title TEXT, event_date TEXT, start_time TEXT, assigned_to TEXT, updated_by TEXT, updated_at TEXT)",
  "CREATE TABLE gm_config (client_id TEXT, vendedores_json TEXT)",
  "CREATE TABLE gm_lead_events (id TEXT, lead_id TEXT, client_id TEXT, action TEXT, field TEXT, old_value TEXT, new_value TEXT, actor TEXT, reason TEXT)",
  "CREATE TABLE login_people (id TEXT, client_id TEXT, role TEXT, display_name TEXT, username TEXT, status TEXT)",
  "CREATE TABLE client_logins (username TEXT, client_id TEXT, password_hash TEXT, role TEXT, seller_name TEXT)",
  "CREATE TABLE IF NOT EXISTS client_login_off (username TEXT, client_id TEXT, off_at TEXT, off_by TEXT)",
  "INSERT INTO gm_config VALUES ('c1', '[\"Sam\",\"Bia\",\"Leo\"]')",
  "INSERT INTO login_people VALUES ('p1','c1','seller','Sam','sam','disabled')",
  "INSERT INTO login_people VALUES ('p3','c1','seller','Leo','leo','disabled')",
  "INSERT INTO client_logins VALUES ('sam','c1','x','seller','Sam')",
  "INSERT INTO gm_leads (id, client_id, cliente, estagio, vendedor, vendedor_secundario, comissao, updated_by, updated_at) VALUES ('open','c1','Open Lead','follow_up','Sam',NULL,150,NULL,NULL)",
  "INSERT INTO gm_leads (id, client_id, cliente, estagio, vendedor, vendedor_secundario, comissao, updated_by, updated_at) VALUES ('shared','c1','Shared Lead','negociacao','Bia','Sam',100,NULL,NULL)",
  "INSERT INTO gm_leads (id, client_id, cliente, estagio, vendedor, vendedor_secundario, comissao, updated_by, updated_at) VALUES ('won','c1','Won Done','fechado','Sam',NULL,200,NULL,NULL)",
  "INSERT INTO gm_leads (id, client_id, cliente, estagio, vendedor, vendedor_secundario, comissao, updated_by, updated_at) VALUES ('wonjob','c1','Won Building','fechado','Sam',NULL,300,NULL,NULL)",
  "INSERT INTO gm_leads (id, client_id, cliente, estagio, vendedor, vendedor_secundario, comissao, updated_by, updated_at) VALUES ('lost','c1','Lost Lead','perdido','Sam',NULL,NULL,NULL,NULL)",
  "INSERT INTO gm_leads (id, client_id, cliente, estagio, vendedor, vendedor_secundario, comissao, updated_by, updated_at) VALUES ('other','c2','Other Business','follow_up','Sam',NULL,NULL,NULL,NULL)",
  "INSERT INTO gm_jobs VALUES ('j1','c1','Building Job',NULL,'Sam','wonjob','Em andamento',NULL,NULL)",
  "INSERT INTO gm_jobs VALUES ('j2','c1','Done Job',NULL,'Sam','won','Concluída',NULL,NULL)",
  "INSERT INTO gm_jobs VALUES ('j3','c1','Hand Made Job',NULL,'Sam',NULL,'Em andamento',NULL,NULL)",
  "INSERT INTO gm_events VALUES ('e1','c1','Visit','2999-01-01',NULL,'Sam',NULL,NULL)",
  "INSERT INTO gm_events VALUES ('e2','c1','Old visit','2000-01-01',NULL,'Sam',NULL,NULL)"
].forEach((s) => d.raw.exec(s));

const state = { user: null };
const F = build(F_NAMES, VARS, Object.assign({}, baseStubs, {
  jsonErr2: (pt, en, status) => ({ status: status || 400, error: en, error_pt: pt }),
  authenticate: async () => state.user,
  actorName: () => "Owner",
  // The rows below store stage keys.
  gmStageKey: (v) => v
}));
const env = { DB: d.DB };
const OWNER = { role: "client", client_id: "c1", login_role: "client" };
const run = (method, body, user, kind, key) => {
  state.user = user || OWNER;
  return F.handleGmSellerHandover(kind || "person", key || "p1", { method, json: async () => body || {} }, env);
};
const lead = (id) => d.q("SELECT vendedor AS v, vendedor_secundario AS s, comissao AS c FROM gm_leads WHERE id = ?", id)[0];

const got = await run("GET");
ok(got.status === 200, "owner reads the open work " + (got.error || ""));
ok(JSON.stringify(got.data.leads) === '["Open Lead","Shared Lead"]', "open leads only (won and lost left out)");
ok(JSON.stringify(got.data.projects) === '["Building Job","Hand Made Job"]', "unfinished projects only");
ok(got.data.events.length === 1 && got.data.events[0].title === "Visit", "upcoming appointments only");
ok(JSON.stringify(got.data.sellers) === '["Bia"]', "choices leave out the removed and turned off people");

ok((await run("GET", null, { role: "client", client_id: "c2", login_role: "client" })).status === 403, "another business is refused");
ok((await run("GET", null, { role: "client", client_id: "c1", login_role: "seller" })).status === 403, "a salesperson is refused");
ok((await run("POST", { to: "Leo" })).status === 400, "a turned off person cannot be picked");
ok(lead("open").v === "Sam", "nothing moved by a refused request");

const done = await run("POST", { to: "Bia" });
ok(done.status === 200, "handover saves " + (done.error || ""));
ok(lead("open").v === "Bia" && lead("open").c === 150, "open lead moved, commission amount untouched");
ok(lead("shared").v === "Bia" && lead("shared").s === null, "the same person is never listed twice");
ok(lead("wonjob").v === "Sam" && lead("wonjob").c === 300, "won deal with an unfinished project keeps its sales credit and commission");
ok(lead("won").v === "Sam" && lead("lost").v === "Sam", "finished work keeps the old name");
const job = (id) => d.q("SELECT vendedor AS v, run_by AS r FROM gm_jobs WHERE id = ?", id)[0];
ok(job("j1").v === "Sam" && job("j1").r === "Bia", "unfinished project: Bia runs it, the sale stays Sam's");
ok(job("j3").v === "Sam" && job("j3").r === "Bia", "project with no lead: the same");
const BIA = { role: "client", client_id: "c1", login_role: "seller", seller_name: "Bia" };
ok((await F.gmSellerLeadGuard(env, BIA, "c1", "wonjob")) === null, "the new person may open the project's documents");
ok((await F.gmInvSellerGuardJob(env, BIA, "c1", "j3")) === null, "and a project with no lead");
ok((await F.gmSellerLeadGuard(env, BIA, "c1", "won")).status === 403, "but not a finished deal");
ok(d.q("SELECT vendedor AS v FROM gm_jobs WHERE id='j2'")[0].v === "Sam", "finished project kept");
ok(d.q("SELECT assigned_to AS v FROM gm_events WHERE id='e1'")[0].v === "Bia", "upcoming appointment moved");
ok(d.q("SELECT assigned_to AS v FROM gm_events WHERE id='e2'")[0].v === "Sam", "past appointment kept");
ok(d.q("SELECT COUNT(*) AS n FROM gm_lead_events")[0].n === 2, "each lead change is in the lead history");
ok(d.q("SELECT vendedor AS v FROM gm_leads WHERE id='other'")[0].v === "Sam", "other business untouched");

const after = await run("GET");
ok(after.data.leads.length + after.data.projects.length + after.data.events.length === 0, "nothing is left to hand over");

d.raw.exec("UPDATE login_people SET status='active' WHERE id='p1'");
ok((await run("GET")).status === 409, "a person who still has access cannot be handed over");

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
