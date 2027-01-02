// Apex connector for Claude: create_draft_invoices, THE SUCCESS PATH end to end (2027-01-02).
// The scenario Nicole will run live on the test client: "In Apex, make the draft invoices for Grace Holloway's Patio steps
// project." Claude looks up the project by name (get_project_status), then calls create_draft_invoices with its id.
// Here: the real router and the app's own handlers on the repo's database in memory. A made up customer, no network.
// This proves the code path. It does NOT prove the live call: that is one click of Nicole's (UNPROVEN until she does it).
//
//   node scripts/test-connector-invoices-success.mjs
import { credential, makeWorld, plant, makeChecker } from "./fixtures/connector-world.mjs";
import { lead, job, price } from "./fixtures/connector-records.mjs";

const T = makeChecker();
const ok = T.ok;
const AI = "Claude (AI)";
const tok = await credential();
const w = makeWorld();
plant(w.d, { leads_on: 1, leads_draft: 1, projects_on: 1, estimates_on: 1, estimates_draft: 1, prices_on: 1, invoices_on: 1, invoices_draft: 1, finances_on: 0 });
await w.ns.direct("mcpb:biz_1").mcpSetGen(0);
const call = async (name, args) => {
  w.ns.state("mcpb:biz_1").db.exec("DELETE FROM mcp_counts WHERE kind LIKE 'mcp_min:%' OR kind LIKE 'mcp_calls:%' OR kind LIKE 'mcp_rows_%'");
  const r = await w.rpc("tools/call", { name: name, arguments: args || {} }, tok);
  const res = r.json && r.json.result ? r.json.result : null;
  return { out: res ? res.structuredContent : null, code: res ? (res.isError === true ? res.structuredContent.error : "ok") : "(" + r.status + " " + r.text.slice(0, 200) + ")" };
};
w.d.raw.prepare("INSERT OR REPLACE INTO gm_doc_settings (client_id, setup_completed_at, license_numbers) VALUES ('biz_1', '2026-12-01 10:00:00', ?)").run('["CGC123"]');

// The customer, the project and an estimate made through the real tools, then accepted the way the app's accept does it.
const L = lead(w.d, "biz_1", { cliente: "Grace Holloway" });
const J = job(w.d, "biz_1", { lead_id: L.id, obra: "Patio steps" });
const P = price(w.d, "biz_1", { item: "Paver steps", price: 25, unit: "step" });
let c = await call("save_estimate_draft", { lead_id: L.id, job_name: "Patio steps", customer_address: "12 Palm St, Tampa FL", options: [{ items: [{ item_name: "Paver steps", pricing_id: P.id, qty: 8 }, { item_name: "Haul away", rate_cents: 15000 }] }], schedule: [{ label: "At signing", pct: 50 }, { label: "Done", pct: 50 }] });
ok(c.code === "ok" && c.out.ready === true, "the estimate draft is complete", c);
c = await call("place_estimate_draft", { draft_id: c.out.draft_id });
ok(c.code === "ok" && c.out.status === "draft", "the draft becomes a draft estimate", c);
const est = w.d.all("SELECT * FROM gm_estimates WHERE id = ?", c.out.estimate_id)[0];
const opt = w.d.all("SELECT id FROM gm_estimate_options WHERE estimate_id = ? AND tier NOT LIKE 'replaced:%'", est.id)[0];
w.d.raw.prepare("UPDATE gm_estimates SET status = 'accepted', accepted_option_id = ?, accepted_at = '2026-12-07 15:00:00' WHERE id = ?").run(opt.id, est.id);

// Claude finds the project by its name, like a person would ask.
c = await call("get_project_status", {});
const mine = JSON.stringify(c.out).indexOf(J.id) !== -1;
ok(c.code === "ok" && mine, "get_project_status lists the Patio steps project with its id", c.code);

// The success path.
c = await call("create_draft_invoices", { project_id: J.id });
ok(c.code === "ok" && Array.isArray(c.out.invoices) && c.out.invoices.length === 2 && c.out.invoices.every((i) => i.status === "draft" && typeof i.invoice_id === "string"), "create_draft_invoices answers ok with two draft invoices, one per payment step", c);
const inv = w.d.all("SELECT * FROM gm_invoices WHERE job_id = ? ORDER BY rowid", J.id);
ok(inv.length === 2 && inv.every((i) => i.client_id === "biz_1" && i.status === "draft" && i.created_by === AI && !i.sent_at), "the rows are the business's own, drafts, made by Claude (AI), never sent", inv);
const sum = inv.reduce((a, i) => a + (i.amount_cents || i.total_cents || 0), 0);
ok(sum === 35000, "the two invoices add up to the accepted estimate: 8 steps at $25.00 plus $150.00 is $350.00 (35000 cents)", { sum: sum, columns: Object.keys(inv[0] || {}) });
ok(c.out.invoices.every((i) => i.amount_cents === undefined) && JSON.stringify(c.out).indexOf("17500") === -1, "finances off: no invoice amount in the answer", c.out);
ok(!w.d.statements.some((x) => /INSERT INTO gm_payments|UPDATE gm_invoices SET status = 'sent'/i.test(x)), "no payment recorded, no invoice marked sent");
ok(w.outbound === 0, "no outbound call (nothing sent, nothing charged)");
const log = w.d.all("SELECT * FROM ai_action_log WHERE client_id = 'biz_1' ORDER BY seq").pop();
ok(log && log.tool === "create_draft_invoices" && log.result === "ok" && String(log.record_ids || "").indexOf(J.id) !== -1 && JSON.stringify(log).indexOf("Grace") === -1, "one log row: the tool, ok, the project number, and no customer text", log);
// Asking again: the app's own refusal, with words.
c = await call("create_draft_invoices", { project_id: J.id });
ok(c.code === "rejected" && w.d.all("SELECT COUNT(*) AS n FROM gm_invoices WHERE job_id = ?", J.id)[0].n === 2, "asking again is refused and makes no third invoice", c);
T.done();
