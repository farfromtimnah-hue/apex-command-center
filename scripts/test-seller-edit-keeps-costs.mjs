// A salesperson who edits an estimate must not zero the costs of a custom line
// (they used to be saved as 0, on the line and on the lead). The real Worker
// router on the in-memory schema; nothing is sent.
//   node scripts/test-seller-edit-keeps-costs.mjs
import { newWorld } from "./fixtures/flow-world.mjs";
import { gmFn } from "./fixtures/gm-extract.mjs";

let fail = 0, pass = 0;
const realLog = console.log; console.log = () => {}; console.error = () => {};
const ok = (c, m, d) => { realLog((c ? "PASS  " : "FAIL  ") + m + (c || d === undefined ? "" : "  -> " + d)); if (c) { pass++; } else { fail++; } };

const MIG = ["2026-11-05_terms_acceptances", "2026-11-05_job_address", "2026-11-10_gm_events_customer_language", "2026-11-13_lead_reason_pause_finance",
  "2026-11-13_estimate_extra", "2026-12-05_seller_costs_setting"].map((m) => "migrations/" + m + ".sql");
import { existsSync } from "node:fs";
const migrations = MIG.filter((m) => existsSync(new URL("../" + m, import.meta.url)));

const WALL = [111100, 52200, 13300], FENCE = [7000, 3000, 1000];
const custom = (name, c, extra) => Object.assign({ item_name: name, qty: 1, rate_cents: 500000 },
  c ? { material_cost_cents: c[0], labor_cost_cents: c[1], other_cost_cents: c[2] } : {}, extra || {});
const request = (items) => ({ mode: "single", job_name: "Patio", customer_name: "Jordan Rivers", schedule: [{ label: "All", pct: 100 }], options: [{ tier: "single", items: items }] });
// The "was a cost typed" yes/no flags (material_cost_known) are not figures and were always sent.
const COST_TEXT = /material_cost(?!_known)|labor_cost(?!_known)|other_cost|custo_total|mao_de_obra|margem|margin|111100|52200|13300|"costs"|1111\b|\b522\b|\b133\b/;

async function world(setting) {
  const w = newWorld({ migrations: migrations }), d = w.d;
  if (setting) { d.x("UPDATE clients SET seller_sees_costs = ? WHERE id = ?", setting, w.CID); }
  w.leadId = w.lead();
  const made = await w.gm("POST", "estimates", Object.assign({ lead_id: w.leadId }, request([custom("Custom wall", WALL), custom("Fence", FENCE)])));
  w.estId = made.json && made.json.estimate && made.json.estimate.id;
  if (!w.estId) { throw new Error("set up failed: " + made.status + " " + made.text); }
  w.costs = (estId) => d.q("SELECT i.item_name n, i.material_cost_cents m, i.labor_cost_cents l, i.other_cost_cents o FROM gm_estimate_items i JOIN gm_estimate_options p ON p.id = i.option_id WHERE i.estimate_id = ? ORDER BY i.sort_order", estId || w.estId).map((r) => [r.n, r.m, r.l, r.o]);
  w.leadCosts = () => { const r = d.one("SELECT material, mao_de_obra, outros FROM gm_leads WHERE id = ?", w.leadId); return [r.material, r.mao_de_obra, r.outros]; };
  w.ids = async () => (await w.gm("GET", "estimates/" + w.estId)).json.estimate.options[0].sections.flatMap((s) => s.lines.map((l) => l.id));
  return w;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const KEPT = [["Custom wall", ...WALL], ["Fence", ...FENCE]];
const LEAD = [1181, 552, 143];

for (const setting of ["yes", "no", null]) {
  const label = "setting " + (setting || "not chosen");
  for (const withIds of [true, false]) {
    const how = label + (withIds ? ", with line ids" : ", no ids (old app)");
    const w = await world(setting);
    ok(same(w.costs(), KEPT) && same(w.leadCosts(), LEAD), how + ": set up", JSON.stringify([w.costs(), w.leadCosts()]));
    const ids = await w.ids();
    const items = [custom("Custom wall", null, withIds ? { source_line_id: ids[0] } : {}), custom("Fence", null, withIds ? { source_line_id: ids[1] } : {})];
    const put = await w.gm("PUT", "estimates/" + w.estId, request(items), "seller-sam");
    ok(put.status === 200 && same(w.costs(), KEPT), how + ": the salesperson's save keeps the line costs", put.status + " " + JSON.stringify(w.costs()));
    ok(same(w.leadCosts(), LEAD), how + ": the lead's costs are unchanged", JSON.stringify(w.leadCosts()));
    if (setting === "no") {
      ok(!COST_TEXT.test(put.text), how + ": the save answer carries no cost", put.text.slice(0, 300));
      const read = await w.gm("GET", "estimates/" + w.estId, undefined, "seller-sam");
      ok(read.status === 200 && !COST_TEXT.test(read.text), how + ": the next read carries no cost", (read.text.match(COST_TEXT) || [""])[0]);
      for (const rest of ["estimates", "leads"]) {
        const r = await w.gm("GET", rest, undefined, "seller-sam");
        ok(r.status === 200 && !COST_TEXT.test(r.text), how + ": " + rest + " carries no cost", (r.text.match(COST_TEXT) || [""])[0]);
      }
    }
  }
}

{
  const w = await world("yes"), ids = await w.ids();
  const put = await w.gm("PUT", "estimates/" + w.estId, request([custom("Fence", null, { source_line_id: ids[1] }), custom("Wall renamed", null, { source_line_id: ids[0] }), custom("New step", null)]), "seller-sam");
  ok(put.status === 200 && same(w.costs(), [["Fence", ...FENCE], ["Wall renamed", ...WALL], ["New step", 0, 0, 0]]), "rename, reorder and a new line: costs follow the id, the new line has none", JSON.stringify(w.costs()));
}
{
  const w = await world("yes"), ids = await w.ids();
  await w.gm("PUT", "estimates/" + w.estId, request([custom("Custom wall", [1, 2, 3], { source_line_id: ids[0] })]), "seller-sam");
  ok(same(w.costs(), [["Custom wall", ...WALL]]), "a cost typed by a salesperson is ignored", JSON.stringify(w.costs()));
}
{
  const w = await world("no"), ids = await w.ids();
  const put = await w.gm("PUT", "estimates/" + w.estId, request([custom("Custom wall", [1, 2, 3], { source_line_id: ids[0] })]), "seller-sam");
  ok(put.status === 403 && same(w.costs(), KEPT), "with costs hidden a typed cost is still refused", String(put.status));
}
{
  const w = await world("yes");
  for (const n of [0, 1]) {
    await w.gm("PUT", "estimates/" + w.estId, request([custom("Custom wall", null), custom("Fence", null)]), "seller-sam");
    ok(same(w.costs(), KEPT), "no ids, save number " + (n + 1) + ": costs stay", JSON.stringify(w.costs()));
  }
  const twins = await world("yes");
  await twins.gm("PUT", "estimates/" + twins.estId, request([custom("Step", [100, 200, 300]), custom("Step", [400, 500, 600])]));
  await twins.gm("PUT", "estimates/" + twins.estId, request([custom("Step", null), custom("Step", null), custom("Step", null)]), "seller-sam");
  ok(same(twins.costs(), [["Step", 100, 200, 300], ["Step", 400, 500, 600], ["Step", 0, 0, 0]]), "no ids, same name twice: each used once, in order", JSON.stringify(twins.costs()));
}
{
  const w = await world("yes");
  const other = w.lead({ cliente: "Nina Customer", vendedor: "Nina NoSign" });
  const made = await w.gm("POST", "estimates", Object.assign({ lead_id: other }, request([custom("Secret", [999900, 888800, 777700])])));
  const foreign = w.d.one("SELECT id FROM gm_estimate_items WHERE estimate_id = ?", made.json.estimate.id).id;
  await w.gm("PUT", "estimates/" + w.estId, request([custom("Mine", null, { source_line_id: foreign })]), "seller-sam");
  ok(same(w.costs(), [["Mine", 0, 0, 0]]), "an id from another estimate gives nothing", JSON.stringify(w.costs()));
}
{
  const w = await world("yes"), ids = await w.ids();
  w.d.x("UPDATE gm_estimates SET status = 'sent' WHERE id = ?", w.estId);
  const put = await w.gm("PUT", "estimates/" + w.estId, request([custom("Custom wall", null, { source_line_id: ids[0] }), custom("Fence", null, { source_line_id: ids[1] })]), "seller-sam");
  const rev = put.json && put.json.estimate && put.json.estimate.id;
  ok(put.status === 200 && rev !== w.estId && same(w.costs(rev), KEPT) && same(w.costs(), KEPT), "sent estimate: the new revision keeps the costs", JSON.stringify(rev && w.costs(rev)));
  ok(same(w.leadCosts(), LEAD), "sent estimate: the lead's costs are unchanged", JSON.stringify(w.leadCosts()));
}
{
  // Ids swapped between two lines of different categories: neither line takes the other's cost.
  const w = await world("yes");
  await w.gm("PUT", "estimates/" + w.estId, request([custom("Custom wall", WALL, { category: "Masonry" }), custom("Fence", FENCE, { category: "Carpentry" })]));
  const ids = await w.ids();
  const put = await w.gm("PUT", "estimates/" + w.estId, request([custom("Custom wall", null, { category: "Masonry", source_line_id: ids[1] }), custom("Fence", null, { category: "Carpentry", source_line_id: ids[0] })]), "seller-sam");
  ok(put.status === 200 && same(w.costs(), KEPT), "swapped ids across categories: each line keeps its own cost", put.status + " " + JSON.stringify(w.costs()));
  const again = await w.ids();
  await w.gm("PUT", "estimates/" + w.estId, request([custom("One", null, { category: "Masonry", source_line_id: again[0] }), custom("Two", null, { category: "Masonry", source_line_id: again[0] })]), "seller-sam");
  ok(same(w.costs(), [["One", ...WALL], ["Two", 0, 0, 0]]), "the same id twice: the stored cost is used once", JSON.stringify(w.costs()));
}
{
  const w = await world("no");
  await w.gm("PUT", "estimates/" + w.estId, request([custom("Custom wall", [5, 6, 7]), custom("Fence", [0, 0, 0])]));
  ok(same(w.costs(), [["Custom wall", 5, 6, 7], ["Fence", 0, 0, 0]]), "the owner's edit saves what the owner typed", JSON.stringify(w.costs()));
}
// The shipped gm.js editor: open the server's answer, rename a custom line, save.
for (const setting of ["yes", "no"]) {
  const w = await world(setting);
  const detail = (await w.gm("GET", "estimates/" + w.estId, undefined, "seller-sam")).json.estimate;
  const editor = new Function("detail", "hidden", [
    "var gmEstWiz;",
    "function gmEstWizNewState(l) { return { leadId: l.id, customer_name: l.cliente || '', customer_phone: l.telefone || '', customer_email: l.email || '', customer_address: l.address || '', valid_until: '' }; }",
    "function gmEstHeadlineOption(e) { return e.options[0]; }",
    "function gmEstCalcFromServer() { return null; } function gmEstCalcPayload() { return {}; }",
    "function gmCostsHidden() { return hidden; }",
    gmFn("gmCostBody"), gmFn("gmEstWizFromDetail"), gmFn("gmEstWizPayload"),
    "gmEstWiz = gmEstWizFromDetail(detail); gmEstWiz.options[0].items[0].item_name = 'Wall renamed'; return gmEstWizPayload();"
  ].join("\n"));
  const payload = editor(detail, setting === "no");
  const sent = payload.options[0].items.map((it) => it.source_line_id);
  ok(same(sent, detail.options[0].sections.flatMap((s) => s.lines.map((l) => l.id))) && sent.every(Boolean), "gm.js, setting " + setting + ": the editor sends each line's id back", JSON.stringify(sent));
  const put = await w.gm("PUT", "estimates/" + w.estId, payload, "seller-sam");
  ok(put.status === 200 && same(w.costs(), [["Wall renamed", ...WALL], ["Fence", ...FENCE]]), "gm.js, setting " + setting + ": a renamed custom line keeps its costs", put.status + " " + put.text.slice(0, 200) + " " + JSON.stringify(w.costs()));
}
realLog(pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
