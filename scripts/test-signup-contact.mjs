// Public sign up: the owner as the business's contact, the sector, and the website's guided answers
// as a note. The REAL Worker in memory. Offline, no live database.
//
//   node scripts/test-signup-contact.mjs
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};

let RID = 0;
async function world(withColumn) {
  const w = await newBilling({ migrations: withColumn ? ["migrations/billing_s_answers.sql"] : [] });
  w.openSandbox(["+14075550123"]); w.stripeFake(); await w.staff();
  w.start = function (extra) {
    return w.req("POST", "/api/signup/start", Object.assign({ business_name: "Sparkle Cleaning", owner_name: "Ana Souza", email: "ana@example.test", country: "1", phone: "(407) 555-0123",
      language: "en", plan_key: "cleaning_month", website: "", elapsed_ms: 9000 }, extra || {}), { ip: "198.51.100." + (++RID % 250 + 1) });
  };
  w.row = () => w.d.one("SELECT * FROM billing_signups ORDER BY created_at DESC, rowid DESC");
  w.client = (id) => w.d.one("SELECT contacts, industry, owners, phone, email FROM clients WHERE id = ?", id);
  w.notes = (id) => w.d.q("SELECT content, created_by FROM client_notes WHERE client_id = ?", id);
  w.make = async function (extra) { w.d.x("DELETE FROM login_code_sends"); const s = await w.start(extra); const row = w.row(); await w.W.billingCreateAccount(w.env, row); w.d.x("UPDATE billing_signups SET state = 'done' WHERE id = ?", row.id); return { s, row }; };
  return w;
}
const parse = (c) => { try { return JSON.parse(c.contacts); } catch (e) { return null; } };

// ---- the answers object ----
{
  const w = await world(true);
  const long = "x".repeat(300);
  const s = await w.start({ answers: { work: "  Pools\u0007 and pavers ", team: "3 to 5 people", focus: long, evil: "drop me" } });
  const a = JSON.parse(w.row().answers);
  check("the answers are cleaned, cut to 100 characters, unknown keys dropped", s.status === 200 && a.work === "Pools  and pavers", JSON.stringify(a));
  check("a long answer is cut to 100 characters", a.focus.length === 100 && a.team === "3 to 5 people" && !("evil" in a), JSON.stringify(a));
  const w2 = await world(true);
  await w2.start({ answers: "not an object" });
  check("an answers value that is not an object is ignored", w2.row().answers === null);
  const w3 = await world(true);
  await w3.start({ answers: ["a", "b"] });
  check("an array is ignored", w3.row().answers === null);
}

// ---- a missing answers column never breaks the sign up ----
{
  const w = await world(false);
  const s = await w.start({ answers: { work: "Pools", team: "2", focus: "Quotes" } });
  check("no answers column: the sign up start still works", s.status === 200 && s.json && s.json.token && w.row() && w.row().owner_name === "Ana Souza", s.text);
  const { row } = await w.make({ answers: { work: "Pools" } }).catch((e) => ({ row: null, err: e }));
  check("no answers column: the account is still created", row && w.client(row.client_id) !== null);
}

// ---- contact, role, no email ----
{
  const w = await world(true);
  const { row } = await w.make({ answers: { work: "Pools", team: "3 to 5", focus: "Quotes" } });
  const c = w.client(row.client_id), list = parse(c);
  check("the contact has the owner's name, phone and role", list && list.length === 1 && list[0].name === "Ana Souza" && list[0].role === "Owner" && list[0].phone === row.phone_e164 && list[0].whatsapp === null, c.contacts);
  check("no email is stored in the contact", list[0].email === null && !/@/.test(c.contacts));
  check("clients.phone and clients.owners stay as they were", c.phone === row.phone_e164 && c.owners === "Ana Souza");
  check("industry comes from the work answer", c.industry === "Pools", c.industry);
  const n = w.notes(row.client_id);
  check("the note is written in English, signed Sign up", n.length === 1 && n[0].created_by === "Sign up" && n[0].content === "Came from the Apex website sign up.\nKind of work: Pools\nTeam size: 3 to 5\nWhat takes most of their time: Quotes", JSON.stringify(n));
  await w.W.billingCreateAccount(w.env, row);
  check("a repeat of the fulfill step does not duplicate the contact or the note", parse(w.client(row.client_id)).length === 1 && w.notes(row.client_id).length === 1);
}

// ---- Portuguese ----
{
  const w = await world(true);
  const { row } = await w.make({ language: "pt", answers: { work: "Piscinas", team: "2 a 3", focus: "Orçamentos" } });
  const c = w.client(row.client_id);
  check("a pt sign up: role Proprietário", parse(c)[0].role === "Proprietário", c.contacts);
  const n = w.notes(row.client_id);
  check("a pt sign up: the note is in Portuguese", n.length === 1 && n[0].content === "Veio do cadastro do site Apex.\nTipo de serviço: Piscinas\nTamanho da equipe: 2 a 3\nO que mais toma o tempo: Orçamentos", JSON.stringify(n));
}

// ---- sector from the trade, never overwritten ----
{
  const w = await world(true);
  let { row } = await w.make();
  check("cleaning plan, no answers: Cleaning, and no note", w.client(row.client_id).industry === "Cleaning" && w.notes(row.client_id).length === 0);
  ({ row } = await w.make({ language: "pt" }));
  check("cleaning plan, pt: Limpeza", w.client(row.client_id).industry === "Limpeza");
  ({ row } = await w.make({ plan_key: "construction_month" }));
  check("construction plan: Construction", w.client(row.client_id).industry === "Construction");
  ({ row } = await w.make({ plan_key: "construction_month", language: "pt" }));
  check("construction plan, pt: Construção", w.client(row.client_id).industry === "Construção");
}
{
  const w = await world(true);
  await w.start({ answers: { work: "Pavers" } });
  const row = w.row();
  w.d.x("INSERT INTO clients (id, name, status, lead_stage, plan, industry, contacts) VALUES (?, 'Pre', 'lead', 'Lead', 'business_system', 'Roofing', ?)", row.client_id, JSON.stringify([{ name: "Existing Person", role: "Boss", phone: "1", whatsapp: null, email: null }]));
  await w.W.billingCreateAccount(w.env, row);
  const c = w.client(row.client_id);
  check("an existing contact is never overwritten", parse(c).length === 1 && parse(c)[0].name === "Existing Person", c.contacts);
  check("an existing sector is never overwritten", c.industry === "Roofing", c.industry);
}

console.log = log;
console.log(process.exitCode ? "\nFAILED" : "\nAll sign up contact checks passed");
