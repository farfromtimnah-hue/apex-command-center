// Extra material on estimates, the tile sentence and the Brazil estimate
// (decided 2026-12-05). The real Worker on an in-memory copy of the schema.
//
//   node scripts/test-extra-material-estimate.mjs
import { newWorld, ymd } from "./fixtures/flow-world.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
console.error = () => {};
const BASE_MIG = ["migrations/measured_materials.sql"];
const MIG = BASE_MIG.concat(["migrations/extra_material.sql", "migrations/extra_material_tile_clause.sql"]);
const SCHEDULE = [{ label: "Deposit", pct: 30 }, { label: "Completion", pct: 70 }];
const SMALL = "Prices may include extra material for cuts, fitting, breakage and waste, so the material ordered may be more than the measured area.";

function world(opts) {
  const w = newWorld(Object.assign({ migrations: MIG }, opts || {}));
  w.item = (id, o) => {
    o = Object.assign({ unit: "sq ft", price: 18.5, pct: 10, costs: [{ label: "Pavers", amount: 7, type: "material" }, { label: "Install", amount: 5, type: "labor" }] }, o || {});
    w.d.x("INSERT INTO gm_pricing (id, client_id, item, unit, cost_breakdown, price, order_extra_percent) VALUES (?, ?, ?, ?, ?, ?, ?)", id, w.CID, id, o.unit, JSON.stringify(o.costs), o.price, o.pct);
    return id;
  };
  w.on = (id) => w.gm("PUT", "pricing/" + id, { extra_on: true, price: 18.5 });
  return w;
}
const line = (pid, o) => Object.assign({ pricing_id: pid, item_name: pid, qty: 72, rate_cents: 1850 }, o || {});
const body = (lead, items, o) => Object.assign({ lead_id: lead, job_name: "Patio", mode: "single", schedule: SCHEDULE, options: [{ items }] }, o || {});
async function make(w, items, o, who) {
  const r = await w.gm("POST", "estimates", body(w.lead(), items, o), who);
  if (r.status !== 200) { throw new Error(r.text); }
  return r.json.estimate;
}
const get = async (w, id, who) => (await w.gm("GET", "estimates/" + id, undefined, who)).json.estimate;
const total = (e) => e.options[0].total_cents;
const lines = (e) => e.options[0].sections.flatMap((s) => s.lines);

{
  const w = world(); w.item("paver");
  let e = await make(w, [line("paver")]);
  ok(total(await get(w, e.id)) === 133200, "an item that existed before and was never opened adds nothing ($1,332.00)");
  await w.gm("PUT", "pricing/paver", { price: 18.5, order_extra_percent: 10 });
  ok(total(await get(w, e.id)) === 133200, "a save in the old shape turns nothing on");
  await w.on("paver");
  ok(total(await get(w, e.id)) === 140970, "once opened and saved, the draft carries the extra ($1,409.70)");
  e = await make(w, [line("paver", { extra_amount_cents: 999999 })]);
  ok(total(await get(w, e.id)) === 140970, "a new estimate carries the extra and a browser supplied amount is ignored");
  ok(w.d.one("SELECT price FROM gm_pricing WHERE id = 'paver'").price === 18.5, "the stored price never changes");
  w.d.x("UPDATE gm_pricing SET order_extra_percent = 3 WHERE id = 'paver'");
  ok(total(await get(w, e.id)) === 135531, "3 percent recalculates the draft by itself ($23.31)");
  w.d.x("UPDATE gm_pricing SET order_extra_percent = 6 WHERE id = 'paver'");
  ok(total(await get(w, e.id)) === 137862, "6 percent recalculates the draft by itself ($46.62)");
  let r = await w.gm("POST", "estimates/" + e.id + "/send");
  ok(r.status === 200, "send works");
  w.d.x("UPDATE gm_pricing SET order_extra_percent = 10 WHERE id = 'paver'");
  const sent = await get(w, e.id);
  ok(total(sent) === 137862 && sent.schedule === undefined, "a sent estimate never changes");
  const tok = w.d.one("SELECT public_token t FROM gm_estimates WHERE id = ?", e.id).t;
  const pub = await w.pub("GET", "/estimates/" + tok);
  const p = pub.json.estimate || pub.json;
  const l = lines(p)[0];
  ok(l.qty === 72 && l.amount_cents === 137862 && l.rate_cents === undefined && !/extra_percent|extra_amount|pieces/.test(pub.text), "the customer gets the measured size and total only: no unit price, percent or amount");
  ok(p.extra_small_print === SMALL, "the small print is on an estimate sent with no contract");
  ok(p.options[0].schedule[0].amount_cents + p.options[0].schedule[1].amount_cents === 137862, "the payment schedule uses the new total");
  const sam = await w.gm("GET", "estimates/" + e.id, undefined, "seller-sam");
  ok(sam.status === 200 && !/extra_percent|extra_amount_cents|extra_cost|extra_missing/.test(sam.text) && total(sam.json.estimate) === 137862, "a salesperson sees the right total and no extra field");
  const pv = await w.gm("POST", "estimates/preview", { options: [{ items: [line("paver")] }] }, "seller-sam");
  ok(pv.status === 200 && pv.json.options[0].total_cents === 140970 && !/extra|cost/.test(pv.text), "the salesperson preview returns totals only");
  ok((await w.call("POST", "/api/clients/" + w.CID + "/gm/estimates/preview", { options: [] })).status === 401, "preview: not signed in is 401");
  ok((await w.call("POST", "/api/clients/other/gm/estimates/preview", { options: [] }, "owner1")).status === 403, "preview: another business is 403");
  ok((await w.gm("POST", "estimates/preview", { options: "x" })).status === 400, "preview: bad input is 400");
}
{
  const w = world();
  w.item("paver"); w.item("door", { unit: "each" }); w.item("nolabor", { costs: [{ label: "m", amount: 7, type: "material" }] }); w.item("zerolabor", { costs: [{ label: "m", amount: 7, type: "material" }, { label: "l", amount: 0, type: "labor" }] });
  for (const id of ["paver", "door", "nolabor", "zerolabor"]) { await w.on(id); }
  const one = async (it) => total(await get(w, (await make(w, [it])).id));
  ok(await one(line("door")) === 133200, "a counted item gets nothing");
  ok(await one({ item_name: "custom", qty: 72, rate_cents: 1850 }) === 133200, "a custom line gets nothing");
  ok(await one(line("paver", { line_type: "allowance" })) === 133200, "an allowance line gets nothing");
  ok(await one(line("paver", { line_type: "included" })) === 0, "an included line gets nothing");
  const miss = await get(w, (await make(w, [line("nolabor")])).id);
  ok(total(miss) === 133200 && lines(miss)[0].extra_missing === true, "a missing labor cost adds nothing and is flagged");
  ok(await one(line("zerolabor")) === 146520, "labor 0 works: material only price gives the normal rate");
}
{
  const w = world(); w.item("paver"); await w.on("paver");
  const old = w.estimate(w.lead(), { price: 133200 });
  w.d.x("UPDATE gm_estimate_items SET pricing_id = 'paver', qty = 72, rate_cents = 1850 WHERE estimate_id = ?", old.id);
  ok(total(await get(w, old.id)) === 133200, "an estimate made before ship day gets no extra");
  await w.gm("PUT", "estimates/" + old.id, body(old.leadId, [line("paver")]));
  ok(total(await get(w, old.id)) === 133200, "also when saved again");
}
{
  // Brazil
  const w = world(); w.item("paver"); await w.on("paver");
  w.d.x("UPDATE clients SET location_state = 'BR-SP' WHERE id = ?", w.CID);
  const e = await make(w, [line("paver")], { valid_until: ymd(30) });
  let v = await get(w, e.id);
  const days = Math.round((Date.parse(v.valid_until) - Date.now()) / 86400000);
  ok(days >= 8 && days <= 10, "Brazil: an unpicked validity becomes 10 days");
  ok(v.options[0].brazil_split.materials_cents === 85470 && v.options[0].brazil_split.labor_cents === 55500, "Brazil worked check: $854.70 and $555.00");
  let r = await w.gm("POST", "estimates/" + e.id + "/send");
  ok(r.status === 400 && /Enter the start date and the end date\./.test(r.text), "Brazil: no dates refuses the send");
  await w.gm("PUT", "estimates/" + e.id, body(v.lead_id, [line("paver")], { start_date: ymd(10), end_date: ymd(5) }));
  r = await w.gm("POST", "estimates/" + e.id + "/send");
  ok(r.status === 400 && /cannot be before/.test(r.text), "Brazil: end before start refuses");
  await w.gm("PUT", "estimates/" + e.id, body(v.lead_id, [line("paver"), { item_name: "Sand", qty: 1, rate_cents: 5000 }], { start_date: ymd(5), end_date: ymd(10) }));
  r = await w.gm("POST", "estimates/" + e.id + "/send");
  ok(r.status === 400 && /material cost and labor cost \(0 if there is none\) for these lines: Sand\./.test(r.text), "Brazil: unknown costs refuse and name the line");
  await w.gm("PUT", "estimates/" + e.id, body(v.lead_id, [line("paver")], { start_date: ymd(5), end_date: ymd(10), discount_type: "pct", discount_value: 7, options: [{ items: [line("paver")], discount_type: "pct", discount_value: 7 }] }));
  v = await get(w, e.id);
  const o = v.options[0];
  ok(o.discount_cents > 0 && o.brazil_split.materials_cents + o.brazil_split.labor_cents === o.total_cents, "Brazil: with a discount the two amounts add to the total");
  ok((await w.gm("POST", "estimates/" + e.id + "/send")).status === 200, "Brazil: complete estimate sends");
}
{
  const w = world(); w.item("paver"); await w.on("paver");
  const v = await get(w, (await make(w, [line("paver")])).id);
  const days = Math.round((Date.parse(v.valid_until) - Date.now()) / 86400000);
  ok(days >= 28 && v.options[0].brazil_split === undefined, "a United States business is unchanged (30 days, one total)");
}
{
  // Change order removal credits what was charged
  const w = world(); w.item("paver"); await w.on("paver");
  const e = await make(w, [line("paver")]);
  await w.gm("POST", "estimates/" + e.id + "/mark-accepted", {});
  const lead = w.d.one("SELECT lead_id l FROM gm_estimates WHERE id = ?", e.id).l;
  const itemId = w.d.one("SELECT id FROM gm_estimate_items WHERE estimate_id = ? AND option_id NOT LIKE 'replaced:%'", e.id).id;
  let job = w.d.one("SELECT id FROM gm_jobs WHERE lead_id = ?", lead);
  if (!job) { w.d.x("INSERT INTO gm_jobs (id, client_id, lead_id, obra) VALUES ('job-1', ?, ?, 'Patio')", w.CID, lead); job = { id: "job-1" }; }
  const r = await w.gm("POST", "jobs/" + job.id + "/change-orders", { items: [{ item_name: "paver", kind: "remove", estimate_item_id: itemId, qty: 72 }] });
  const co = w.d.one("SELECT * FROM gm_change_orders");
  ok(r.status === 200 && co && co.amount_cents === -140970, "removing the line credits $1,409.70");
  const g = await w.gm("GET", "change-orders/" + co.id);
  ok(g.status === 200 && g.json.change_order.items[0].rate_cents === 1850, "the owner still sees the unit price on the change order");
  w.d.x("UPDATE gm_change_orders SET status = 'sent'");
  const pub = await w.pub("GET", "/change-orders/" + co.public_token);
  ok(pub.status === 200 && pub.json.change_order.items[0].rate_cents === undefined && !/cost_cents|extra_/.test(pub.text), "the customer's change order has no unit price, cost or extra field");
}
{
  // Missing columns: everything as today
  const w = newWorld({ migrations: BASE_MIG });
  w.d.x("INSERT INTO gm_pricing (id, client_id, item, unit, cost_breakdown, price, order_extra_percent) VALUES ('paver', ?, 'paver', 'sq ft', '[]', 18.5, 10)", w.CID);
  const e = await make(w, [line("paver")]);
  ok((await w.gm("PUT", "pricing/paver", { extra_on: true, price: 18.5 })).status === 200 && total(await get(w, e.id)) === 133200, "before the migration nothing changes and nothing breaks");
}
{
  // Settings marker and the tile choice
  const w = world();
  await w.call("PUT", "/api/clients/" + w.CID + "/gm/doc-settings", { estimate_valid_days: 30 }, "owner1");
  ok(w.d.one("SELECT valid_days_owner_set v FROM gm_doc_settings").v === null, "the full settings save does not mark the validity as the owner's");
  await w.call("PUT", "/api/clients/" + w.CID + "/gm/doc-settings", { estimate_valid_days: 15, estimate_valid_days_edited: true }, "owner1");
  ok(w.d.one("SELECT valid_days_owner_set v FROM gm_doc_settings").v === 1, "an edit by the owner marks it");
  const row = w.d.one("SELECT clause_text t, placeholders p FROM contract_clause_options WHERE id = 'C10-B'");
  ok(row.t.indexOf(SMALL + " {unused_tile_sentence}") !== -1 && !/overage_percent|attic_stock/.test(row.t + row.p), "C10-B carries the small print and the chosen sentence, no percent");
}
{
  // Contract: small print under the price part; tile choice required and printed
  const compose = async (choice) => {
    const w = world({ trades: ["tile"], settingsValues: choice ? { unused_tile_choice: choice } : {} });
    w.item("paver"); await w.on("paver");
    const lead = w.lead();
    w.d.x("UPDATE gm_leads SET property_type = 'single_family', property_county = 'Hillsborough' WHERE id = ?", lead);
    const r = await w.gm("POST", "estimates", body(lead, [line("paver", { qty: 720 })]));
    w.d.x("UPDATE contract_client_settings SET defaults_json = ? WHERE client_id = ?", JSON.stringify({ C04: "C04-A", C10: "C10-B" }), w.CID);
    return w.gm("POST", "estimates/" + r.json.estimate.id + "/send", { full_flow: true, check_only: true });
  };
  const none = await compose(null);
  ok(/Choose what happens to unused tile\./.test(none.text), "no tile choice blocks the send as the send sheet opens");
  const chosen = await compose("contractor_keeps");
  ok(!/Choose what happens to unused tile|overage_percent|attic_stock/.test(chosen.text), "with a choice, neither percent nor quantity is asked");
}
{
  // A signature approved on a draft does not survive a changed total
  const w = world(); w.item("paver"); await w.on("paver");
  const lead = w.lead();
  w.d.x("UPDATE gm_leads SET property_type = 'single_family', property_county = 'Hillsborough' WHERE id = ?", lead);
  const id = (await w.gm("POST", "estimates", body(lead, [line("paver")]))).json.estimate.id;
  const pre = () => JSON.parse(w.d.one("SELECT company_presign_json p FROM gm_estimates WHERE id = ?", id).p);
  w.d.x("UPDATE gm_estimates SET company_presign_json = ? WHERE id = ?", JSON.stringify({ v: 1, pending: true, revision: 1, answers: {}, flags: {} }), id);
  const ap = await w.gm("POST", "estimates/" + id + "/sign-approve", { consent: true, signer_name: "Pat Owner" });
  ok(ap.status === 200 && pre().totals === "140970", "the approval records the total the signer saw");
  const sig = async () => (await w.gm("POST", "estimates/" + id + "/send", { full_flow: true, check_only: true })).json.signature;
  ok(await sig() === "approved", "same total: the approval stands");
  w.d.x("UPDATE gm_pricing SET order_extra_percent = 6 WHERE id = 'paver'");
  ok(await sig() === null, "the percent changed the total: the approval is no longer valid");
  const r = await w.gm("POST", "estimates/" + id + "/send", { full_flow: true }, "seller-nina");
  ok(r.status === 403 && w.d.one("SELECT status s FROM gm_estimates WHERE id = ?", id).s === "draft", "a non signer cannot send on the stale approval");
}
{
  // The screens and PDF templates
  const { readFileSync } = await import("node:fs");
  const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
  for (const p of ["client.html", "portal.html", "ios/App/App/public/client.html", "ios/App/App/public/portal.html"]) {
    const h = read(p);
    ok(h.indexOf("gm-measure.js") !== -1 && h.indexOf("gm-measure.js") < h.indexOf('src="gm.js'), p + " loads gm-measure.js before gm.js");
  }
  const et = read("templates/client-estimate-template.html");
  ok(/l\.rate_cents === undefined \? ""/.test(et) && /o\.brazil_split/.test(et) && /est\.start_date/.test(et) && /est\.end_date/.test(et) && /est\.extra_small_print/.test(et), "the estimate PDF: no $0.00 unit price; two totals, dates and small print");
  ok(/it\.rate_cents === undefined \? ""/.test(read("templates/client-change-order-template.html")), "the change order PDF prints no $0.00 unit price");
  const src = read("gm.js");
  const fn = (n) => { const i = src.indexOf("\nfunction " + n + "("); return src.slice(i + 1, src.indexOf("\n}\n", i) + 3); };
  let renders = 0;
  const wiz = { extraRule: true, estLines: [], items: [{ pricing_id: "p", kind: "add", qty: "72", rate_cents: 1850 }] };
  const F = new Function("gmCOWiz", "gmApi", "gmCOWizardRender", "var gmIsSeller = function() { return true; };\n" + fn("gmCOLineCents") + fn("gmCOPreview") + "return { cents: gmCOLineCents, ask: gmCOPreview };")(
    wiz, async () => ({ options: [{ line_totals: [140970] }] }), () => { renders++; });
  F.ask(); await new Promise((r) => setTimeout(r, 10));
  ok(F.cents(wiz.items[0]) === 140970 && renders === 1, "a salesperson's change order shows the Worker's figure while typing");
  F.ask(); await new Promise((r) => setTimeout(r, 10));
  ok(renders === 1, "and does not ask again for the same quantity");
  ok(!/onkeyup="gmDocDraft/.test(src) && /key === "estimate_valid_days"\) \{ gmDocDraft\.valid_edited = true/.test(src), "the validity edit is marked from oninput");
}
{
  // Server side permission on every new field and route
  const w = world(); w.item("paver"); w.d.x("UPDATE gm_leads SET vendedor = vendedor");
  ok((await w.gm("PUT", "pricing/paver", { extra_on: true, price: 18.5 }, "seller-sam")).status === 403 && w.d.one("SELECT extra_priced p FROM gm_pricing").p === null, "a salesperson cannot switch an item on");
  ok((await w.gm("PUT", "doc-settings", { estimate_valid_days: 5, estimate_valid_days_edited: true }, "seller-sam")).status === 403, "a salesperson cannot mark the validity");
  ok((await w.gm("PUT", "contract-settings", { values: { unused_tile_choice: "contractor_keeps" } }, "seller-sam")).status === 403, "a salesperson cannot choose the tile sentence");
  await w.gm("PUT", "contract-settings", { values: { unused_tile_choice: "anything else" } });
  ok(!/anything else/.test(w.d.one("SELECT values_json v FROM contract_client_settings").v), "only the two tile choices are stored");
  await w.on("paver");
  const other = w.estimate(w.lead({ vendedor: "Nina NoSign" }));
  ok((await w.gm("POST", "estimates/preview", { estimate_id: other.id, options: [] }, "seller-sam")).status === 403, "preview: a salesperson cannot name another salesperson's estimate");
  const id = (await w.gm("POST", "estimates", body(w.lead(), [line("paver")], { extra_rule: 0 }), "seller-sam")).json.estimate.id;
  ok(w.d.one("SELECT extra_rule r FROM gm_estimates WHERE id = ?", id).r === 1, "the rule flag is the server's, not the browser's");
  const lead = w.d.one("SELECT lead_id l FROM gm_estimates WHERE id = ?", id).l;
  w.d.x("INSERT INTO gm_jobs (id, client_id, lead_id, obra) VALUES ('job-s', ?, ?, 'Patio')", w.CID, lead);
  const c = await w.gm("POST", "jobs/job-s/change-orders", { items: [{ pricing_id: "paver", item_name: "paver", qty: 72, rate_cents: 1850, kind: "add", extra_amount_cents: 1 }] }, "seller-sam");
  const list = await w.gm("GET", "change-orders?job_id=job-s", undefined, "seller-sam");
  ok(c.status === 200 && list.status === 200 && list.json.change_orders.length === 1 && !/extra_/.test(list.text), "a salesperson's change order list carries no extra field (costs follow the business's own setting)");
}
{
  // Staff logins build estimates in the same screen: they need the on/off flag to show the true total
  const { createHash } = await import("node:crypto");
  const sha = (x) => createHash("sha256").update(x).digest("hex");
  const w = world(); w.item("paver"); await w.on("paver");
  for (const role of ["staff", "staff_finance"]) {
    const name = "u-" + role, t = "capt_" + sha(name).slice(0, 40);
    w.d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role) VALUES (?, ?, 'x', 0, ?)", name, w.CID, role);
    w.d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, ?, ?, ?)", sha(t), w.CID, name, new Date(Date.now() + 3600000).toISOString());
    w.tokens[name] = t;
    const r = await w.gm("GET", "pricing", undefined, name);
    ok(r.status === 200 && r.json.items[0].extra_priced === 1, role + ": the price list keeps the on/off flag");
  }
}
console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
