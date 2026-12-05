// The spreadsheet watcher: a customer who exists only as a project is known.
// The real Worker functions on an in-memory SQLite; the sheet is a stub.
//
//   node scripts/test-sheet-drift-projects.mjs
import { DatabaseSync } from "node:sqlite";
import { build } from "./fixtures/d1-shim.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };

const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE gm_leads (client_id TEXT, cliente TEXT, telefone TEXT)");
db.exec("CREATE TABLE gm_jobs (client_id TEXT, obra TEXT)");
const DB = { prepare: (sql) => { const p = (args) => ({ bind: (...a) => p(a), all: async () => ({ results: db.prepare(sql).all(...args).map((r) => Object.assign({}, r)) }) }); return p([]); } };
const lead = db.prepare("INSERT INTO gm_leads VALUES (?, ?, ?)");
const job = db.prepare("INSERT INTO gm_jobs VALUES (?, ?)");
lead.run("c1", "BRUNO E ANA", "8135550001");
job.run("c1", "Maria Silva");
job.run("c1", "Carlos Souza - Pool deck");
job.run("c1", "Rita Gomes — Patio - phase 2");
job.run("c1", "Pedro e Julia – Kitchen");
job.run("c1", "Ana-Maria Costa");
job.run("c1", "Smith-Jones Residence - Fence");
job.run("c2", "Other Business Customer - Roof");

let sheet = [];
const F = build(["computeSheetDrift", "driftNorm", "driftNameTokens", "driftPhone10", "driftIsRealRow"], [], {
  fetchSheetTab: async () => sheet
});
async function missing(rows) {
  sheet = rows;
  const r = await F.computeSheetDrift({ DB }, "tok", { client_id: "c1", file_id: "f", sheet_config: JSON.stringify({ tabs: [{ name: "T", nameCol: 0, phoneCol: 1 }] }) });
  return r.missing.map((m) => m.name || m.phone);
}

ok((await missing([["Maria Silva", ""]])).length === 0, "a customer who is only a project is not reported");
ok((await missing([["Carlos Souza", "8135550002"]])).length === 0, "the name before a spaced hyphen counts");
ok((await missing([["Rita Gomes", ""]])).length === 0, "the name before a spaced long dash counts, cut at the first one");
ok((await missing([["Julia e Pedro", ""]])).length === 0, "a couple written the other way round matches the project");
ok((await missing([["Smith-Jones Residence", ""]])).length === 0, "a hyphen inside a name is not a cut");
ok((await missing([["Ana e Bruno", ""]])).length === 0, "Ana e Bruno still matches the lead BRUNO E ANA");
ok((await missing([["Zed Unknown", "8135559999"]])).join() === "Zed Unknown", "a row with a different phone and an unknown name is still reported");
ok((await missing([["Ana", "8135558888"]])).join() === "Ana", "the project Ana-Maria Costa does not make Ana known");
ok((await missing([["Smith", "8135557777"]])).join() === "Smith", "and Smith-Jones does not make Smith known");
ok((await missing([["Other Business Customer", ""]])).length === 1, "another business's project never counts");
ok((await missing([["Maria Sliva", ""]])).length === 1, "a misspelled name is still reported (no spelling tolerant matching)");

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
