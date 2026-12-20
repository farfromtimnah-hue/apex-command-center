// Lead card redesign, phase 1: MERGED COPIES. A merge hides the other lead (merged_into_lead_id) instead of deleting it, so
// every query that lists, counts or reports leads has to leave the hidden copy out.
//
//   node scripts/test-merged-copies-guard.mjs
//
// This reads worker/index.js, finds EVERY "FROM gm_leads" and "JOIN gm_leads", and requires each one to either name
// "merged_into_lead_id IS NULL" in its own statement or match one of the KEEP rules below, each with the reason it is
// kept on purpose. A new list or count query on gm_leads that does neither fails here: decide it, then guard it or add
// a KEEP rule with its reason.
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) { fails++; } };

const KEEP = [
  [/recipient IN \(SELECT 'lead:'/, "message log scope of a business: every lead row, hidden or not"],
  [/SELECT \(SELECT COUNT\(\*\) FROM gm_leads WHERE client_id = \?\) AS leads/, "archive warning: counts every row the business still holds"],
  [/id IN \(SELECT value FROM json_each|AND id IN \(/, "ownership check of ids the caller named"],
  [/JOIN gm_leads \w+ ON \w+\.id = \w+\.lead_id/, "a project, estimate, invoice or contract joined to ITS OWN lead by id (the rows moved with the merge)"],
  [/FROM gm_leads WHERE id = \?/, "lookup of one lead by id"],
  [/SELECT DISTINCT vendedor/, "roster of seller names, not a count of leads"],
  [/SELECT id, vendedor, vendedor_secundario FROM gm_leads WHERE client_id = \?/, "id to owner map used to look rows up by id (redaction of a seller's events)"],
  [/SELECT id, cliente, address, city, vendedor, vendedor_secundario FROM gm_leads WHERE client_id = \?"/, "id to name map for client files context, looked up by id"],
  [/FROM gm_leads LIMIT 1/, "does the column exist yet (probe)"],
  [/meta_leadgen_id = \?|thumbtack_negotiation_id = \?/, "webhook idempotency: a re-sent event must find the copy that carries its id, and the code answers with the survivor (merged_into_lead_id)"],
  [/origem = \? AND observacao LIKE/, "public referral form dedupe: the same submission must not create a second lead"],
  [/SELECT cliente, telefone FROM gm_leads WHERE client_id = \?/, "numbers Apex already knows for a watched caller: a hidden copy is still the same customer"],
  [/COUNT\(\*\) AS c FROM gm_leads WHERE parceiro_id = \?/, "a partner linked to any lead, hidden or not, cannot be deleted"],
  [/merged_into_lead_id = \?/, "the merge routes reading the copies of one survivor on purpose"]
];

const hits = [...src.matchAll(/\b(FROM|JOIN) gm_leads\b/g)];
ok(hits.length >= 60, "found " + hits.length + " FROM/JOIN gm_leads in the Worker");
const bad = [];
let guarded = 0, kept = 0;
for (const m of hits) {
  const lineStart = src.lastIndexOf("\n", m.index) + 1;
  const lineEnd = src.indexOf("\n", m.index);
  const line = src.slice(lineStart, lineEnd);
  // the statement: from the match to the first .bind( or .first( / .all( , at most 900 characters
  let end = src.length;
  for (const tok of [".bind(", ").first(", ").all(", ".bind.apply"]) { const k = src.indexOf(tok, m.index); if (k >= 0 && k < end) { end = k; } }
  const stmt = src.slice(m.index, Math.min(end, m.index + 900));
  if (/merged_into_lead_id IS NULL/.test(stmt)) { guarded++; continue; }
  // a statement that runs on to the next one in the same string (a line-wrapped statement) is judged on its own line too
  const rule = KEEP.find(([rx]) => rx.test(line) || rx.test(stmt));
  if (rule) { kept++; continue; }
  bad.push(src.slice(0, m.index).split("\n").length + ": " + line.trim().slice(0, 150));
}
ok(!bad.length, "every FROM/JOIN gm_leads is guarded or kept on purpose (" + guarded + " guarded, " + kept + " kept)" + bad.map((b) => "\n      " + b).join(""));

// The guards that matter most, by name.
const slice = (name) => { const i = src.indexOf("async function " + name + "("); return src.slice(i, src.indexOf("\n}\n", i)); };
const list = slice("handleGetGmLeads");
ok((list.match(/FROM gm_leads/g) || []).length === (list.match(/merged_into_lead_id IS NULL/g) || []).length, "the pipeline list route guards its list, and both referral subqueries");
ok(/FROM gm_leads WHERE client_id = \? AND merged_into_lead_id IS NULL/.test(slice("gmLeadsSummaryRow")), "the lead summary query (tiles, KPI and conversion counts, seller scoped counts) is guarded");
ok(/merged_into_lead_id/.test(slice("gmLeadRelatedRows")), "the related leads query is guarded");

// Every INSERT of a lead leaves the mark empty (a new lead is never born hidden): none names merged_into_lead_id.
ok(![...src.matchAll(/INSERT INTO gm_leads \(([^)]*)\)/g)].some((x) => /merged_into_lead_id/.test(x[1])), "no lead is inserted already hidden");

console.log(fails ? "\n" + fails + " FAILED" : "\nALL PASSED");
process.exit(fails ? 1 : 0);
