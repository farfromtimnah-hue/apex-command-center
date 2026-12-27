// A lead with no source counts the person who typed it in as the source.
//
//   node scripts/test-lead-source-person.mjs
//
// The real add and list handlers run against an in-memory SQLite; the screen helper is read out of gm.js.
import { readFileSync } from "node:fs";
import { makeDb, loadWorker, makeStubs, mkReq, USERS } from "./fixtures/lead-reason-harness.mjs";

let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + " got " + JSON.stringify(actual)));
};
const state = { user: USERS.owner };
const database = makeDb();
database.raw.exec(`CREATE TABLE gm_partners (id TEXT PRIMARY KEY, client_id TEXT, name TEXT, lead_id TEXT);
CREATE TABLE gm_estimate_options (id TEXT PRIMARY KEY, total_cents INTEGER);
CREATE TABLE gm_estimates (id TEXT PRIMARY KEY, client_id TEXT, lead_id TEXT, status TEXT, created_at TEXT, number TEXT, revision INTEGER, sent_at TEXT,
  first_viewed_at TEXT, responded_at TEXT, valid_until TEXT, accepted_at TEXT, accepted_option_id TEXT);
ALTER TABLE client_logins ADD COLUMN username TEXT;`);
const W = loadWorker(makeStubs(state));
const env = { DB: database.DB };
const req = (body) => mkReq(body, {}, "https://w.example/api/clients/c1/gm/leads");

const add = async (user, body) => {
  state.user = user;
  const res = await W.handlePostGmLead("c1", req(body), env);
  return { status: res.status, body: await res.json() };
};
let rows;
const list = async (user) => {
  state.user = user;
  const res = await W.handleGetGmLeads("c1", req({}), env);
  rows = (await res.json()).leads;
};
const by = (name) => rows.find((l) => l.cliente === name) || {};

const plain = await add(USERS.seller, { cliente: "No Source", estagio: "novo_lead" });
t("a lead added with no source saves", plain.status, 200);
t("nothing is put into origem", plain.body.lead.origem, null);
await add(USERS.owner, { cliente: "With Source", estagio: "novo_lead", origem: "Indicação" });
await list(USERS.owner);
t("no source: the list names who typed it in", by("No Source").added_by, "Ana Lima");
t("a chosen source wins: no name", [by("With Source").origem, by("With Source").added_by], ["Indicação", null]);

const put = (id, cliente, createdBy) => database.raw.prepare("INSERT INTO gm_leads (id, client_id, cliente, estagio, created_by, vendedor) VALUES (?, 'c1', ?, 'novo_lead', ?, 'Bruno')").run(id, cliente, createdBy);
put("old", "Old Row", null);
put("ad", "Ad Row", "Facebook lead ad");
database.raw.prepare("INSERT INTO users (email, role, display_name) VALUES ('pat@sol.test', 'client', 'Pat Owner')").run();
put("mail", "Email Row", "pat@sol.test");
await list(USERS.owner);
t("no creator (old or imported row): left as before", by("Old Row").added_by, null);
t("an automatic writer is not a person", by("Ad Row").added_by, null);
t("an email creator reads as the display name", by("Email Row").added_by, "Pat Owner");
// Owner password logins are stamped with the business name.
database.raw.exec(`ALTER TABLE clients ADD COLUMN owners_json TEXT;
CREATE TABLE login_people (id TEXT, client_id TEXT, role TEXT, display_name TEXT, status TEXT);`);
database.raw.prepare("INSERT INTO clients (id, name) VALUES ('c1', 'Piscinas Sol')").run();
put("biz", "Business Row", "Piscinas Sol");
await list(USERS.owner);
t("business name with no owner name on file reads as the owner", by("Business Row").added_by, "@owner");
database.raw.prepare("UPDATE clients SET owners_json = ?").run('[{"first":"Carla","last":"Souza"}]');
await list(USERS.owner);
t("one owner on the business: the real name", by("Business Row").added_by, "Carla Souza");
database.raw.prepare("INSERT INTO login_people VALUES ('p1','c1','client','Carla M. Souza','accepted')").run();
await list(USERS.owner);
t("the owner's own person row comes first", by("Business Row").added_by, "Carla M. Souza");

put("nomail", "No Name Email", "someone@sol.test");
database.raw.prepare("INSERT INTO client_logins (client_id, role, seller_name, username) VALUES ('c1', 'staff', NULL, 'help@sol.test')").run();
put("staffmail", "Staff Email Login", "help@sol.test");
put("rolerow", "Role Row", "staff");
put("alicerow", "Alice Row", "alice");
await list(USERS.owner);
t("an email with no display name is never shown", [by("No Name Email").added_by, by("Staff Email Login").added_by], ["@team", "@team"]);
t("an unnamed staff role is not a name", [by("Role Row").added_by, by("Alice Row").added_by], ["@team", "@team"]);
t("no list value is an email or the business name", rows.filter((l) => /@[a-z]+\.|Piscinas Sol/.test(String(l.added_by))).length, 0);

await list(USERS.seller);
t("a salesperson still sees only their own leads", rows.map((l) => l.cliente), ["No Source"]);

const g = readFileSync(new URL("../gm.js", import.meta.url), "utf8");
const cut = (src, name) => { const at = src.indexOf("function " + name + "("); return src.slice(at, src.indexOf("\n}\n", at) + 3); };
const card = readFileSync(new URL("../lead-card.js", import.meta.url), "utf8");
const header = card.split("\n").find((l) => l.startsWith("    src: escHtml("));
for (const [en, name, owner, team] of [[true, "Added by Pat", "Added by the owner", "Added by your team"], [false, "Adicionado por Pat", "Adicionado pelo dono", "Adicionado pela sua equipe"]]) {
  const tag = en ? " (en)" : " (pt)";
  const gmT = (pt, e) => (en ? e : pt);
  const fn = new Function("gmT", cut(g, "gmLeadSourceFallback") + cut(g, "gmAddedByText") + "return gmLeadSourceFallback;")(gmT);
  t("screen wording" + tag, [fn({ added_by: "Pat" }), fn({ added_by: "@owner" }), fn({ added_by: "@team" })], [name, owner, team]);
  t("a chosen or merged source hides the name" + tag, [fn({ added_by: "Pat", origem: "Google" }), fn({ added_by: "Pat", sources_json: '["Google"]' }), fn({})], ["", "", ""]);
  // The closed "Where it came from" header on the lead card.
  const head = new Function("gmT", "gmLeadSourceFallback", "lead", "escHtml", "gmLcSourcesList", "gmStatusLabel", "return ({" + header + "}).src;");
  const run = (lead) => head(gmT, fn, lead, (x) => x, (l) => (l.origem ? [l.origem] : []), (x) => x);
  t("closed card header" + tag, [run({ added_by: "Pat" }), run({ origem: "Google" }), run({})], [name, "Google", en ? "Source not set" : "Origem não definida"]);
}

console.log(fails ? "FAILED " + fails : "ALL PASS");
process.exit(fails ? 1 : 0);
