// Whether salespeople see costs and margins is each business's own choice
// (run B, phase 12). The whole REAL Worker through its real router on an
// in-memory SQLite with the live schema. Nothing is sent.
//
//   node scripts/test-seller-costs.mjs
import { existsSync, readFileSync } from "node:fs";
import { loadPage } from "./fixtures/mini-dom.mjs";
import { createHash } from "node:crypto";
import { newWorld } from "./fixtures/flow-world.mjs";
import { fakeGoogle } from "./fixtures/fake-google.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
const sha = (s) => createHash("sha256").update(s).digest("hex");
const root = new URL("../", import.meta.url);
const realLog = console.log; console.error = () => {};
console.log = (...a) => { const s = a.join(" "); if (/^(PASS|FAIL|---|\n|\d+ passed|   )/.test(s)) { realLog(s); } };
const google = await fakeGoogle("test");

const MIG = "migrations/2026-12-05_seller_costs_setting.sql";
const COVERED = ["custo_total", "lucro", "margem_pct", "material", "mao_de_obra", "outros", "custo_administrativo", "imposto", "margin_cents", "margin_pct", "below_min_margin",
  "min_margin_pct", "costs", "cost_unknown_lines", "target_margin", "target_margin_set_by", "target_margin_set_at", "alvo_ok", "cost_breakdown", "cost_total", "material_cost", "labor_cost", "other_cost", "margin",
  "material_cost_cents", "labor_cost_cents", "other_cost_cents", "material_cents", "labor_cents", "other_cents"];
const KEEP = ["comissao", "comissao_pct", "comissao_vendedor", "comissao_dividida", "commission_cents", "internal_notes"];
function keysOf(v, out) {
  out = out || [];
  if (Array.isArray(v)) { v.forEach((x) => keysOf(x, out)); }
  else if (v && typeof v === "object") { Object.keys(v).forEach((k) => { out.push(k); keysOf(v[k], out); }); }
  return out;
}
const ACCEPT = { consent: true, signer_name: "Jordan Rivers", signature_kind: "typed", consent_text_version: "2026-10-04.1" };
const SIGN = { consent: true, signer_name: "Jordan Rivers", signature_kind: "typed", initials: "JR", lien_typed: true, marketing_consent: false };

async function world(setting, o) {
  o = o || {};
  const w = newWorld({ migrations: ["migrations/2026-11-05_terms_acceptances.sql", "migrations/2026-11-05_job_address.sql", "migrations/2026-11-10_gm_events_customer_language.sql", "migrations/2026-11-13_lead_reason_pause_finance.sql"].concat(o.noColumn || !existsSync(new URL(MIG, root)) ? [] : [MIG]) });
  const d = w.d, CID = w.CID;
  d.x("UPDATE clients SET monthly_amount_cents = 99700 WHERE id = ?", CID);
  if (setting && !o.noColumn) { try { d.x("UPDATE clients SET seller_sees_costs = ? WHERE id = ?", setting, CID); } catch (e) { /* before the build */ } }
  d.x("INSERT INTO gm_config (client_id, target_margin) VALUES (?, 30)", CID);
  d.x("INSERT INTO gm_pricing (id, client_id, item, cost_breakdown, price, unit, category, description) VALUES ('pr1', ?, 'Pavers', ?, 20, 'sqft', 'Work', 'Pavers laid')", CID, JSON.stringify([{ label: "Block", amount: 6, type: "material" }, { label: "Crew", amount: 4, type: "labor" }]));
  const lead = w.lead(); w.lead({ vendedor: "Nina NoSign", cliente: "Nina Customer" });
  d.x("UPDATE gm_leads SET property_type = 'single_family', property_county = 'Hillsborough', valor = 5000, material = 1111, mao_de_obra = 522, outros = 133, custo_administrativo = 54, comissao = 301, imposto = 25 WHERE id = ?", lead);
  const e = w.estimate(lead);
  d.x("UPDATE gm_estimates SET internal_notes = 'gate code in the notes' WHERE id = ?", e.id);
  d.x("UPDATE gm_estimate_items SET material_cost_cents = 111100, labor_cost_cents = 52200, other_cost_cents = 13300 WHERE option_id = ?", e.optionIds[0]);
  const vals = {};
  for (let i = 0; i < 5; i++) {
    const r = await w.gm("POST", "estimates/" + e.id + "/send", { full_flow: true, check_only: true });
    if (r.json && r.json.ready) { break; }
    ((r.json && r.json.questions) || []).forEach((q) => { vals[q.field] = /_days$|_hours$/.test(q.field) ? "5" : (/date/.test(q.field) ? "11/16/2026" : "sample"); });
    d.x("UPDATE contract_client_settings SET values_json = ? WHERE client_id = ?", JSON.stringify(vals), CID);
  }
  await w.gm("POST", "estimates/" + e.id + "/send", { full_flow: true, consent: true, signer_name: "Pat Owner", consent_text: "I agree to sign this contract electronically on behalf of the company." });
  await w.pub("POST", "/estimates/" + e.token + "/accept", ACCEPT);
  const con = d.one("SELECT * FROM gm_contracts");
  await w.pub("POST", "/contracts/" + con.public_token + "/sign", SIGN);
  const job = d.one("SELECT * FROM gm_jobs");
  d.x("UPDATE gm_jobs SET material = 1111, mao_de_obra = 522, outros = 133, custo_administrativo = 54, comissao = 301, imposto = 25 WHERE id = ?", job.id);
  const co = await w.gm("POST", "jobs/" + job.id + "/change-orders", { reason: "customer", description: "More steps", items: [{ item_name: "Step", qty: 1, rate_cents: 10000, material_cost_cents: 3000, labor_cost_cents: 2000 }], schedule_days: 1 });
  const est2 = w.estimate(lead); d.x("UPDATE gm_estimate_items SET material_cost_cents = 700, labor_cost_cents = 300, pricing_id = 'pr1' WHERE option_id = ?", est2.optionIds[0]);
  d.x("INSERT INTO gm_lead_events (id, lead_id, client_id, action, field, old_value, new_value, actor) VALUES ('ev-c', ?, ?, 'update', 'material', '900', '1111', 'owner'), ('ev-k', ?, ?, 'update', 'comissao', '200', '301', 'owner')", lead, CID, lead, CID);
  w.ids = { lead: lead, est: e.id, est2: est2.id, con: con.id, job: job.id, inv: d.one("SELECT id FROM gm_invoices ORDER BY rowid").id, co: co.json && co.json.change_order_id, coStatus: co.status, coText: co.text };
  return w;
}
function sellerRoutes(w) {
  const g = "/api/clients/" + w.CID + "/gm/", i = w.ids;
  const list = ["config", "leads", "pricing", "jobs", "estimates", "estimates/" + i.est, "estimates/" + i.est2, "doc-messages", "invoices", "invoices/" + i.inv, "contracts", "contracts/awaiting", "change-orders",
    "seller-profiles", "contracts/" + i.con, "contracts/" + i.con + "/preview", "jobs/" + i.job + "/contract-status", "jobs/" + i.job + "/accepted-estimates", "jobs/" + i.job + "/review-request",
    "jobs/" + i.job + "/condition-photos", "jobs/" + i.job + "/punch", "subcontractors", "leads/" + i.lead + "/contacts", "leads/" + i.lead + "/events", "leads/" + i.lead + "/booking",
    "leads/" + i.lead + "/notes", "leads/" + i.lead + "/files", "events?month=" + new Date().toISOString().slice(0, 7)].map((r) => g + r);
  if (i.co) { list.push(g + "change-orders/" + i.co); }
  return ["/api/role", "/api/portal/me", "/api/clients/" + w.CID, "/api/clients/" + w.CID + "/documents"].concat(list);
}
async function answers(w, who) {
  const out = {};
  for (const path of sellerRoutes(w)) { const r = await w.call("GET", path, undefined, who); out[path] = { status: r.status, json: r.json, text: r.text }; }
  return out;
}
const found = (a) => { const m = {}; Object.keys(a).forEach((p) => { const k = [...new Set(keysOf(a[p].json).filter((x) => COVERED.indexOf(x) !== -1))]; if (k.length) { m[p] = k; } }); return m; };
const short = (p) => p.replace(/\/api\/clients\/client-1/, "").replace(/[0-9a-f]{8}-[0-9a-f-]{27}|(lead|est)-\d+/g, ":id");

console.log("--- not chosen: today's answers, except the monthly amount");
const plain = await world(null, { noColumn: true });
const today = await answers(plain, "seller-sam");
{
  ok(plain.ids.coStatus === 200 && !!plain.ids.co, "set up: a change order exists (" + plain.ids.coStatus + " " + String(plain.ids.coText).slice(0, 160) + ")");
  const bad = Object.keys(today).filter((p) => today[p].status >= 500);
  ok(bad.length === 0, "set up: no seller route fails (" + bad.map(short).join() + ")");
  const f = found(today);
  Object.keys(f).forEach((p) => console.log("   today " + short(p) + ": " + f[p].join(", ")));
  ok(Object.keys(today).every((p) => keysOf(today[p].json).indexOf("monthly_amount_cents") === -1), "not chosen: no seller answer carries the monthly amount");
  const rec = today["/api/clients/client-1"];
  ok(rec.status === 200 && rec.json.client && rec.json.client.name === "Sunrise Builders", "the business record still boots the portal");
  const leads = today["/api/clients/client-1/gm/leads"].text;
  ok(leads.indexOf("custo_total") !== -1 && leads.indexOf("margem_pct") !== -1, "not chosen: leads carry their costs as today");
  ok(today["/api/clients/client-1/gm/pricing"].text.indexOf("cost_breakdown") === -1, "not chosen: the price list has no costs, as today");
  ok(today["/api/portal/me"].json.seller_costs === null, "not chosen: the page is told nothing was chosen");
  const owner = await answers(plain, "owner1");
  ok(keysOf(owner["/api/clients/client-1"].json).indexOf("monthly_amount_cents") !== -1, "the owner still sees the monthly amount");
}

console.log("--- the answer is no");
{
  const w = await world("no");
  const a = await answers(w, "seller-sam");
  const f = found(a);
  Object.keys(f).forEach((p) => console.log("   still there " + short(p) + ": " + f[p].join(", ")));
  ok(Object.keys(f).length === 0, "no: not one covered key in any seller answer (" + Object.keys(a).length + " routes)");
  ok(Object.keys(a).every((p) => keysOf(a[p].json).indexOf("monthly_amount_cents") === -1), "no: no monthly amount");
  const all = Object.keys(a).map((p) => a[p].text).join("\n");
  ok(KEEP.every((k) => all.indexOf('"' + k + '"') !== -1), "no: their own commission and the internal notes are still sent");
  const ev = a["/api/clients/client-1/gm/leads/" + w.ids.lead + "/events"].json.events.map((x) => x.field);
  ok(ev.indexOf("material") === -1 && ev.indexOf("comissao") !== -1, "no: the lead's history does not show a cost change, and still shows a commission change");
  ok(all.indexOf("111100") === -1 && all.indexOf("1111,") === -1, "no: the stored cost figures appear nowhere");
  const pricing = a["/api/clients/client-1/gm/pricing"].json.items[0];
  ok(pricing.price === 20 && pricing.item === "Pavers", "no: the price list still has prices");
  ok(a["/api/portal/me"].json.seller_costs === "no", "no: the page is told");
  const owner = await answers(w, "owner1"), ownerToday = await answers(plain, "owner1");
  const kinds = (x) => JSON.stringify(Object.keys(found(x)).map(short).sort().map((s) => s));
  ok(kinds(owner) === kinds(ownerToday) && Object.keys(found(owner)).length > 5, "no: the owner's answers keep every cost, as before");
  // Another business, not chosen.
  w.d.x("INSERT INTO clients (id, name) VALUES ('client-2', 'Other Business')");
  w.d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES ('s2', 'client-2', 'x', 0, 'seller', 'Olga')");
  w.tokens.s2 = "capt_" + sha("s2").slice(0, 40);
  w.d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, 'client-2', 's2', ?)", sha(w.tokens.s2), new Date(Date.now() + 3600000).toISOString());
  w.d.x("INSERT INTO gm_leads (id, client_id, cliente, vendedor, estagio, valor, material) VALUES ('l2', 'client-2', 'C', 'Olga', 'Estimate', 100, 40)");
  const other = await w.call("GET", "/api/clients/client-2/gm/leads", undefined, "s2");
  ok(other.text.indexOf('"material":40') !== -1 && other.text.indexOf("custo_total") !== -1, "no: another business is unchanged");

  console.log("--- no: a salesperson cannot type or erase a cost");
  const L = "/api/clients/" + w.CID + "/gm/leads/" + w.ids.lead;
  const row = () => w.d.one("SELECT cliente, material, mao_de_obra, outros, custo_administrativo, imposto, comissao, observacao FROM gm_leads WHERE id = ?", w.ids.lead);
  const before = row();
  const blank = await w.call("PUT", L, { observacao: "called", material: "", mao_de_obra: null, outros: "  ", custo_administrativo: null, imposto: "" }, "seller-sam");
  const after = row();
  ok(blank.status === 200 && after.observacao === "called" && after.material === before.material && after.mao_de_obra === before.mao_de_obra && after.outros === before.outros && after.imposto === before.imposto && after.custo_administrativo === before.custo_administrativo,
    "blank cost fields are dropped and the rest saves; no stored cost is erased (" + blank.status + " " + blank.text.slice(0, 100) + ")");
  ok(found({ x: blank }) && keysOf(blank.json).every((k) => COVERED.indexOf(k) === -1), "the save answer carries no cost either");
  for (const bad of [{ observacao: "second", material: 0 }, { observacao: "second", custo_administrativo: "10" }, { observacao: "second", imposto: 5 }]) {
    const r = await w.call("PUT", L, bad, "seller-sam");
    ok(r.status === 403 && JSON.stringify(row()) === JSON.stringify(after), "a cost with a value: 403 and nothing saves " + JSON.stringify(bad) + " (" + r.status + ")");
  }
  const com = await w.call("PUT", L, { comissao: 350 }, "seller-sam");
  ok(com.status === 200 && row().comissao === 350, "typing a commission works as today (" + com.status + ")");
  const created = await w.call("POST", "/api/clients/" + w.CID + "/gm/leads", { cliente: "New One", material: 5 }, "seller-sam");
  ok(created.status === 403 && !w.d.one("SELECT 1 x FROM gm_leads WHERE cliente = 'New One'"), "creating a lead with a cost: 403 (" + created.status + ")");
  const nested = await w.call("POST", "/api/clients/" + w.CID + "/gm/estimates", { lead_id: w.ids.lead, mode: "single", job_name: "Patio", schedule: [{ label: "Deposit", pct: 100 }], options: [{ tier: "single", label: "One", items: [{ item_name: "X", qty: 1, rate_cents: 100, material_cost_cents: 5 }] }] }, "seller-sam");
  ok(nested.status === 403, "a cost inside an estimate line: 403 (" + nested.status + ")");
  const built = await w.call("POST", "/api/clients/" + w.CID + "/gm/estimates", { lead_id: w.ids.lead, mode: "single", job_name: "Patio", schedule: [{ label: "Deposit", pct: 100 }], options: [{ tier: "single", label: "One", items: [{ pricing_id: "pr1", item_name: "Pavers", category: "Work", line_type: "standard", qty: 10, unit: "sqft", rate_cents: 2000 }] }] }, "seller-sam");
  const it = w.d.one("SELECT material_cost_cents m, labor_cost_cents l FROM gm_estimate_items WHERE item_name = 'Pavers' AND qty = 10");
  ok(built.status === 200 && it && it.m === 600 && it.l === 400, "an estimate a salesperson builds still saves the true costs from the price list (" + built.status + " " + JSON.stringify(it) + " " + built.text.slice(0, 120) + ")");
  ok(keysOf(built.json).every((k) => COVERED.indexOf(k) === -1), "and its answer carries no cost");
  // The same write without saying it is JSON: the handlers read it anyway.
  const kept = row();
  const sneaky = await w.W.handleFetch(new Request("https://apex-api.test" + L, { method: "PUT", headers: { Authorization: "Bearer " + w.tokens["seller-sam"], "Content-Type": "text/plain" }, body: JSON.stringify({ material: 9 }) }), w.env, { waitUntil: () => {} });
  ok(sneaky.status === 403 && JSON.stringify(row()) === JSON.stringify(kept), "a cost sent as plain text is refused too (" + sneaky.status + ")");
  for (const type of ["multipart/form-data; boundary=x", "text/plain; x=multipart/"]) {
    const r = await w.W.handleFetch(new Request("https://apex-api.test" + L, { method: "PUT", headers: { Authorization: "Bearer " + w.tokens["seller-sam"], "Content-Type": type }, body: JSON.stringify({ material: 9, mao_de_obra: "" }) }), w.env, { waitUntil: () => {} });
    ok(r.status === 403 && JSON.stringify(row()) === JSON.stringify(kept), "a cost behind a " + type + " header is refused too (" + r.status + ")");
  }
  // A read of the setting that fails for another reason must not open the costs.
  const prepare = w.env.DB.prepare.bind(w.env.DB);
  w.env.DB.prepare = (sql) => { if (sql.indexOf("SELECT seller_sees_costs AS v") === 0) { throw new Error("D1_ERROR: busy"); } return prepare(sql); };
  const shaky = await w.call("GET", "/api/clients/" + w.CID + "/gm/leads", undefined, "seller-sam");
  const shakyPut = await w.call("PUT", L, { material: 9 }, "seller-sam");
  w.env.DB.prepare = prepare;
  ok(shaky.status === 200 && keysOf(shaky.json).every((k) => COVERED.indexOf(k) === -1), "a failed read of the setting shows no cost (" + shaky.status + ")");
  ok(shakyPut.status === 403 && JSON.stringify(row()) === JSON.stringify(kept), "a failed read of the setting saves no typed cost (" + shakyPut.status + ")");
  // A PDF link carries a render token. It must not be a way back to the costs.
  w.env.DOC_PDF_SECRET = "doc-secret-1234567890";
  const link = await w.call("POST", "/api/clients/" + w.CID + "/gm/pdf-link", { kind: "change-order", id: w.ids.co }, "seller-sam");
  w.tokens.render = String((link.json && link.json.url) || "").split("/api/pdf/r/")[1] || "none";
  w.tokens.render = w.tokens.render.split("?")[0];
  const doc = await w.call("GET", "/api/clients/" + w.CID + "/gm/change-orders/" + w.ids.co, undefined, "render");
  ok(link.status === 200 && doc.status === 200 && keysOf(doc.json).every((k) => COVERED.indexOf(k) === -1), "the PDF link's token reads the document without any cost (" + link.status + ", " + doc.status + " " + [...new Set(keysOf(doc.json).filter((k) => COVERED.indexOf(k) !== -1))].join() + ")");
  const owner2 = await w.call("PUT", L, { material: 2222 }, "owner1");
  ok(owner2.status === 200 && row().material === 2222, "the owner still types costs");
}

console.log("--- the answer is yes");
{
  const w = await world("yes");
  const a = await answers(w, "seller-sam");
  const pricing = a["/api/clients/client-1/gm/pricing"].json;
  ok(pricing.items[0].cost_total === 10 && pricing.items[0].margin_pct === 50 && pricing.read_only === true, "yes: the whole price list with costs, still read only");
  const est = a["/api/clients/client-1/gm/estimates/" + w.ids.est].json;
  ok(keysOf(est).indexOf("margin_cents") !== -1 && keysOf(a["/api/clients/client-1/gm/jobs"].json).indexOf("lucro") !== -1, "yes: costs on their own estimates and projects");
  ok(keysOf(a["/api/clients/client-1/gm/jobs"].json).indexOf("monthly_amount_cents") === -1 && keysOf(a["/api/clients/client-1"].json).indexOf("monthly_amount_cents") === -1, "yes: still no monthly amount");
  ok(a["/api/portal/me"].json.seller_costs === "yes", "yes: the page is told");
  const nina = await w.call("GET", "/api/clients/client-1/gm/estimates/" + w.ids.est, undefined, "seller-nina");
  ok(nina.status === 403 || nina.status === 404, "yes: another salesperson's work stays refused (" + nina.status + ")");
  const jobs = await w.call("GET", "/api/clients/client-1/gm/jobs", undefined, "seller-nina");
  ok(jobs.status === 200 && jobs.text.indexOf(w.ids.job) === -1, "yes: and their projects are not listed");
}

console.log("--- who may change the setting");
{
  const w = await world(null);
  const path = "/api/clients/" + w.CID + "/seller-costs";
  [["partner1", "partner", "Paula"], ["money1", "staff_finance", "Mona"], ["staff1", "staff", "Stan"]].forEach((l) => {
    w.d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (?, ?, 'x', 0, ?, ?)", l[0], w.CID, l[1], l[2]);
    w.tokens[l[0]] = "capt_" + sha(l[0]).slice(0, 40);
    w.d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, ?, ?, ?)", sha(w.tokens[l[0]]), w.CID, l[0], new Date(Date.now() + 3600000).toISOString());
  });
  w.d.x("INSERT INTO users (email, role) VALUES ('dev@apex.test', 'developer')"); w.tokens.dev = await google.token("dev@apex.test");
  w.d.x("INSERT INTO users (email, role, client_id) VALUES ('boss@gmail.test', 'client', ?)", w.CID); w.tokens.google = await google.token("boss@gmail.test");
  const val = () => w.d.one("SELECT seller_sees_costs v FROM clients WHERE id = ?", w.CID).v;
  ok((await w.call("GET", path)).status === 401 && (await w.call("PUT", path, { value: "no" })).status === 401, "not signed in: 401");
  for (const who of ["seller-sam", "staff1", "money1", "dev"]) {
    const r = await w.call("PUT", path, { value: "no" }, who);
    ok(r.status === 403 && val() === null, who + " may not change it: 403 (" + r.status + ")");
  }
  ok((await w.call("GET", path, undefined, "seller-sam")).status === 403, "a seller may not read the setting route");
  const g0 = await w.call("GET", path, undefined, "owner1");
  ok(g0.status === 200 && g0.json.value === null, "the owner reads it: not chosen (" + g0.status + ")");
  for (const who of ["owner1", "partner1", "google"]) {
    const a = await w.call("PUT", path, { value: "yes" }, who), v1 = val(), b = await w.call("PUT", path, { value: "no" }, who);
    ok(a.status === 200 && v1 === "yes" && b.status === 200 && val() === "no", who + " may change it (" + a.status + ", " + b.status + ")");
  }
  for (const bad of [{}, { value: null }, { value: "maybe" }, { value: true }, { value: "yes", client_id: "client-2" }]) {
    const r = await w.call("PUT", path, bad, "owner1");
    ok(r.status === 400 && val() === "no", "bad input " + JSON.stringify(bad) + ": 400 (" + r.status + ")");
  }
  w.d.x("INSERT INTO clients (id, name) VALUES ('client-2', 'Other Business')");
  const cross = await w.call("PUT", "/api/clients/client-2/seller-costs", { value: "yes" }, "owner1");
  ok(cross.status === 403 && w.d.one("SELECT seller_sees_costs v FROM clients WHERE id = 'client-2'").v === null, "another business: 403");
}

console.log("--- new businesses start with no; the others stay not chosen");
for (const noColumn of [false, true]) {
  const w = await world(null, { noColumn: noColumn });
  w.d.x("INSERT INTO users (email, role) VALUES ('dev@apex.test', 'developer')"); w.tokens.dev = await google.token("dev@apex.test");
  const made = await w.call("POST", "/api/clients", { name: "Brand New Co" }, "dev");
  w.d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap1', 'Partner Pat', 'abcdefghij6666', 'business_system')");
  const via = await w.call("POST", "/api/apex-referral/abcdefghij6666", { nome: "Lead Person", empresa: "Linked Co", telefone: "4075550188", setor: "Roofing", elapsed_ms: 9000 });
  const names = w.d.q("SELECT name FROM clients").map((r) => r.name);
  if (noColumn) { ok(made.status === 200 && names.indexOf("Brand New Co") !== -1 && via.status === 200 && names.length >= 3, "missing column: creating a business still succeeds (" + made.status + ", " + via.status + " " + via.text.slice(0, 100) + ")"); continue; }
  const v = (n) => { const r = w.d.one("SELECT seller_sees_costs v FROM clients WHERE name = ?", n); return r ? r.v : "missing"; };
  ok(made.status === 200 && v("Brand New Co") === "no", "a business created by staff starts with no (" + made.status + " " + v("Brand New Co") + ")");
  const linked = w.d.one("SELECT seller_sees_costs v FROM clients WHERE referred_by_partner_id = 'ap1'");
  ok(via.status === 200 && linked && linked.v === "no", "a business created from a partner link starts with no (" + via.status + " " + via.text.slice(0, 120) + ")");
  ok(v("Sunrise Builders") === null, "one that already exists stays not chosen");
  await w.call("PUT", "/api/clients/" + w.CID + "/plan", { plan: "business_system" }, "dev");
  ok(v("Sunrise Builders") === null, "also after its plan changes");
}

console.log("--- screens");
{
  const gm = readFileSync(new URL("gm.js", root), "utf8"), portal = readFileSync(new URL("portal.html", root), "utf8");
  const cut = (name) => { const i = gm.indexOf("function " + name + "("); const j = gm.indexOf("\n}", i); if (i < 0) { return "function " + name + "() {}"; } const line = gm.slice(i, gm.indexOf("\n", i)); return /\}\s*$/.test(line) ? line : gm.slice(i, j + 2); };
  const src = ["gmIsSeller", "gmCostsHidden", "gmSellerSeesCosts", "gmNoMoneyRows", "gmCostBody", "gmLeadComputed"].map(cut).join("\n");
  const run = (seller, setting) => new Function("window", "gmLeadsData", src + "\nreturn { hidden: gmCostsHidden(), noRows: gmNoMoneyRows(), body: gmCostBody({ a: 1, material_cost_cents: 0, labor_cost_cents: 0, other_cost_cents: 0 }), lead: gmLeadComputed({ valor: 1000, comissao: 100 }) };")({ PORTAL_IS_SELLER: seller, PORTAL_SELLER_COSTS: setting }, { target_margin: 30 });
  const no = run(true, "no"), yes = run(true, "yes"), none = run(true, null), owner = run(false, "no");
  ok(no.hidden === true && Object.keys(no.body).join() === "a", "no: the salesperson screens send no cost key");
  ok(!("lucro" in no.lead) && !("margem_pct" in no.lead) && !("custo_total" in no.lead) && no.lead.comissao_pct === 10, "no: nothing is recalculated into a false 100% margin; the commission rate stays");
  ok(none.hidden === false && none.noRows === true && Object.keys(none.body).length === 4 && none.lead.lucro === 900, "not chosen: screens behave as before");
  ok(yes.noRows === false && yes.hidden === false, "yes: the money rows are drawn for the salesperson");
  ok(owner.hidden === false && owner.noRows === false, "the owner is never affected");
  ok((gm.match(/if \(gmNoMoneyRows\(\)\) \{ return h; \}/g) || []).length === 2, "both estimate internal panels follow the answer");
  const card = portal.slice(portal.indexOf("// BEGIN SELLER COSTS CARD"), portal.indexOf("// END SELLER COSTS CARD"));
  for (const lang of ["en", "pt"]) {
    for (const [role, preview, drawn] of [["client", "", true], ["partner", "", true], ["staff_finance", "", false], ["staff", "", false], ["seller", "", false], ["client", "x", false]]) {
      const calls = [];
      const p = loadPage([], {});
      const wrap = p.doc.createElement("div"); wrap.id = "sellerCostsWrap"; p.doc.body.appendChild(wrap);
      let value = null, broken = false;
      const api = (path, o) => { calls.push([path, o]); if (o && o.method === "PUT") { if (broken) { return Promise.resolve({ ok: false, status: 500 }); } value = o.body.value; } return Promise.resolve({ ok: true, json: () => Promise.resolve({ value: value }) }); };
      new Function("document", "apiFetch", "isEn", "clientId", "portalLoginRole", "PREVIEW_AS", card + "\nsellerCostsMount();")(p.doc, api, () => lang === "en", "c1", role, preview);
      await p.settle();
      if (!drawn) { ok(p.text() === "" && calls.length === 0, lang + " " + role + (preview ? " preview" : "") + ": no control"); continue; }
      const T = lang === "en" ? ["Salespeople can see costs and margins", "Yes", "No", "Not chosen yet.", "Could not save. Try again."] : ["Vendedores podem ver custos e margens", "Sim", "N\u00e3o", "Ainda n\u00e3o escolhido.", "N\u00e3o foi poss\u00edvel salvar. Tente novamente."];
      ok(p.text().indexOf(T[0]) !== -1 && p.text().indexOf(T[3]) !== -1, lang + " " + role + ": the control, not chosen yet");
      p.click(T[2]); await p.settle();
      ok(value === "no" && p.text().indexOf(T[3]) === -1, lang + " " + role + ": one tap saves No");
      broken = true; p.click(T[1]); await p.settle();
      ok(value === "no" && p.text().indexOf(T[4]) !== -1, lang + " " + role + ": a failed save says so");
    }
  }
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
