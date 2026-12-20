// Lead card redesign, phase 1: the ONE key normalizer and the keys on every lead insert and save.
//
//   node scripts/test-lead-keys.mjs
//
// gmPhoneKey: digits only, last 10 digits, nothing when fewer than 7 digits.
// gmEmailKey: lowercased and trimmed, nothing for anything that is not an address.
// The three places gm_leads rows are inserted all write phone_key, spouse_phone_key and
// email_key; a save of a phone or an email recomputes them; a lead with empty columns still works.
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

// ---- the normalizer (pure) ----
const P = (v) => (typeof W.gmPhoneKey === "function" ? W.gmPhoneKey(v) : "no function");
const E = (v) => (typeof W.gmEmailKey === "function" ? W.gmEmailKey(v) : "no function");
t("phone key: a plain US number", P("(407) 555-0142"), "4075550142");
t("phone key: country code is cut to the last 10 digits", P("+1 407-555-0142"), "4075550142");
t("phone key: a Brazilian number keeps its last 10 digits", P("+55 11 91234-5678"), "1912345678");
t("phone key: dots and spaces", P("407.555.0142 ext"), "4075550142");
t("phone key: exactly 7 digits is kept", P("555-0142"), "5550142");
t("phone key: 6 digits is ignored", P("55-0142"), null);
t("phone key: empty, null, undefined and a number", [P(""), P(null), P(undefined), P(4075550142)], [null, null, null, "4075550142"]);
t("phone key: two formats of one number match", P("407 555 0142") === P("(407)555-0142"), true);
t("email key: lowercased and trimmed", E("  Maria.Silva@Example.COM "), "maria.silva@example.com");
t("email key: not an address is nothing", [E(""), E(null), E("maria"), E("a b@c.d"), E(42)], [null, null, null, null, null]);
const KF = (f) => (typeof W.gmLeadKeyFields === "function" ? W.gmLeadKeyFields(f) : "no function");
t("key fields: all three from a lead's values", KF({ telefone: "(407) 555-0142", spouse_phone: "407-555-0199", email: "A@B.co" }),
  { phone_key: "4075550142", spouse_phone_key: "4075550199", email_key: "a@b.co" });
t("key fields: empty lead", KF({}), { phone_key: null, spouse_phone_key: null, email_key: null });

// ---- insert 1: gmInsertLead (POST route, Meta and Thumbtack use it) ----
const lead = (id) => database.q("SELECT * FROM gm_leads WHERE id = ?", id)[0];
let id1 = null;
try {
  id1 = await W.gmInsertLead(env, "c1", { cliente: "Maria", estagio: "novo_lead", telefone: "(407) 555-0142", email: "Maria@Example.com" }, "Tester", "America/New_York", []);
} catch (e) { console.log("        gmInsertLead threw: " + e.message); }
const r1 = id1 ? lead(id1) : {};
t("insert 1 (gmInsertLead) writes phone_key and email_key", [r1.phone_key, r1.email_key, r1.spouse_phone_key], ["4075550142", "maria@example.com", null]);
let id2 = null;
try { id2 = await W.gmInsertLead(env, "c1", { cliente: "Sem contato", estagio: "novo_lead" }, "Tester", "America/New_York", []); } catch (e) { console.log("        threw: " + e.message); }
const r2 = id2 ? lead(id2) : {};
t("insert 1 with no phone and no email still works, keys empty", [!!id2, r2.phone_key, r2.email_key], [true, null, null]);

// ---- insert 2: Base de Ouro reactivation (inline INSERT) ----
database.raw.exec("CREATE TABLE gm_base_ouro (id TEXT PRIMARY KEY, client_id TEXT, cliente TEXT, telefone TEXT, status TEXT, reactivated_lead_id TEXT, updated_at TEXT)");
database.raw.prepare("INSERT INTO gm_base_ouro (id, client_id, cliente, telefone) VALUES ('B1','c1','Joana','+1 (321) 555-0111')").run();
const W2 = loadWorker(makeStubs(state), { fns: ["handlePostGmBaseOuroReactivate"] });
state.user = USERS.owner;
const res2 = await W2.handlePostGmBaseOuroReactivate("c1", "B1", mkReq({}, {}, "https://w.example/api/clients/c1/gm/base-ouro/B1/reactivate"), env);
const body2 = await res2.json();
const r3 = body2.lead_id ? lead(body2.lead_id) : {};
t("insert 2 (Base de Ouro reactivation) writes phone_key", [res2.status, r3.phone_key, r3.email_key], [200, "3215550111", null]);

// ---- insert 3: make a lead from a project (INSERT ... SELECT, no phone or email on a project) ----
const mk = workerSrc.slice(workerSrc.indexOf("async function handlePostGmJobMakeLead("));
const mkInsert = mk.slice(0, 3500);
t("insert 3 (make lead from a project) names the three key columns", /INSERT INTO gm_leads \([^)]*phone_key, spouse_phone_key, email_key/.test(mkInsert), true);

// Every INSERT INTO gm_leads in the Worker names the three key columns (a fourth insert would fail this).
const inserts = [...workerSrc.matchAll(/INSERT INTO gm_leads \(([^)]*)\)/g)].map((m) => m[1]);
t("the Worker has exactly three INSERT INTO gm_leads statements", inserts.length, 3);
t("each of the three names phone_key, spouse_phone_key and email_key", inserts.map((c) => /phone_key/.test(c) && /spouse_phone_key/.test(c) && /email_key/.test(c)), [true, true, true]);

// ---- save: PUT recomputes the keys ----
const put = async (leadId, body, user) => {
  state.user = user || USERS.owner;
  const res = await W.handlePutGmLead("c1", leadId, mkReq(body, {}, "https://w.example/api/clients/c1/gm/leads/" + leadId), env);
  return { status: res.status, body: await res.json() };
};
let r = id1 ? await put(id1, { telefone: "407-555-0199" }) : { status: 0 };
t("a saved phone recomputes phone_key", [r.status, lead(id1).phone_key, lead(id1).email_key], [200, "4075550199", "maria@example.com"]);
r = await put(id1, { email: "NEW@Example.com" });
t("a saved email recomputes email_key", [r.status, lead(id1).email_key, lead(id1).phone_key], [200, "new@example.com", "4075550199"]);
r = await put(id1, { spouse_phone: "(321) 555-0188" });
t("a saved spouse phone writes spouse_phone_key", [r.status, lead(id1).spouse_phone_key], [200, "3215550188"]);
r = await put(id1, { telefone: "" });
t("clearing the phone clears the key", [r.status, lead(id1).telefone, lead(id1).phone_key], [200, null, null]);
r = await put(id1, { servico: "Roof" });
t("an unrelated save leaves the keys alone", [r.status, lead(id1).email_key, lead(id1).spouse_phone_key], [200, "new@example.com", "3215550188"]);
r = await put(id1, { phone_key: "9999999999", email_key: "x@y.zz" });
t("keys are never taken from the body", [lead(id1).phone_key, lead(id1).email_key], [null, "new@example.com"]);

console.log(fails ? "\n" + fails + " FAILED" : "\nALL PASSED");
process.exit(fails ? 1 : 0);
