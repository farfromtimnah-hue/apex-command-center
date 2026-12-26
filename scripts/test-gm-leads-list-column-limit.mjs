// D1 refuses any result set of more than 100 columns ("too many columns in result set").
// gm_leads is 95 columns wide, so the lead list may not add its derived columns to "l.*".
// This runs the real list handler against a gm_leads table that has EVERY column and fails if
// any SELECT in the request returns more than 100 columns.
//
//   node scripts/test-gm-leads-list-column-limit.mjs
import { makeDb, loadWorker, makeStubs, mkReq, USERS } from "./fixtures/lead-reason-harness.mjs";
import { readFileSync } from "node:fs";

let fails = 0;
const t = (label, ok, extra) => { if (!ok) { fails++; } console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "  " + (extra || ""))); };

const state = { user: USERS.owner };
const database = makeDb();
const W = loadWorker(makeStubs(state));
database.raw.exec(`CREATE TABLE gm_partners (id TEXT PRIMARY KEY, client_id TEXT, name TEXT, lead_id TEXT);
CREATE TABLE gm_estimate_options (id TEXT PRIMARY KEY, total_cents INTEGER);
CREATE TABLE gm_estimates (id TEXT PRIMARY KEY, client_id TEXT, lead_id TEXT, status TEXT, created_at TEXT, number TEXT, revision INTEGER, sent_at TEXT,
  first_viewed_at TEXT, responded_at TEXT, valid_until TEXT, accepted_at TEXT, accepted_option_id TEXT);`);

// The harness gm_leads is a reduced copy. Pad it to the live width (95) so the test is honest.
const live = 95;
let have = database.raw.prepare("PRAGMA table_info(gm_leads)").all().length;
for (let i = 0; have < live; i++, have++) { database.raw.exec("ALTER TABLE gm_leads ADD COLUMN pad_" + i + " TEXT"); }
const colCount = database.raw.prepare("PRAGMA table_info(gm_leads)").all().length;
t("the test table has all 95 gm_leads columns (harness schema is current)", colCount >= 95, "has " + colCount);

database.raw.prepare("INSERT INTO gm_leads (id, client_id, cliente, estagio, vendedor) VALUES ('L1','c1','Maria','novo_lead','Ana Lima')").run();

let widest = 0;
const wrap = (inner) => ({
  prepare(sql) {
    const st = inner.prepare(sql);
    const orig = st.bind.bind(st);
    st.bind = (...a) => {
      const b = orig(...a);
      const all = b.all.bind(b);
      b.all = async () => { const r = await all(); const first = r && r.results && r.results[0]; if (first) { widest = Math.max(widest, Object.keys(first).length); } return r; };
      return b;
    };
    return st;
  },
  batch: (x) => inner.batch(x),
});
const env = { DB: wrap(database.DB) };
const res = await W.handleGetGmLeads("c1", mkReq(null, {}, "https://w.example/api/clients/c1/gm/leads"), env);
const body = await res.json();
t("the lead list answers 200", res.status === 200, "status " + res.status);
t("it still returns the lead with its derived columns", !!(body.leads && body.leads[0] && "contatos_count" in body.leads[0] && "est_status" in body.leads[0] && "estimate_price_cents" in body.leads[0] && "ultimo_contato" in body.leads[0] && "my_partner_id" in body.leads[0]));
t("no single SELECT returns more than 100 columns (widest was " + widest + ")", widest > 0 && widest <= 100);

// Guard against the same trap elsewhere: a SELECT l.* from gm_leads may add at most 4 more columns.
const src = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
const bad = [];
for (const m of src.matchAll(/"SELECT l\.\*,([^"]*)"/g)) { const extra = m[1].split(",").length; if (extra > 4) { bad.push(extra); } }
t("no SELECT l.* adds many more columns", bad.length === 0, JSON.stringify(bad));

console.log(fails ? "\n" + fails + " FAILED" : "\nALL PASSED");
process.exit(fails ? 1 : 0);
