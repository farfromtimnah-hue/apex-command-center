// The send sheet keeps typed answers. The real gm.js send sheet functions (cut
// out of gm.js and run in a node vm) against the real Worker send handler on
// the in-memory copy of the live schema. No network.
//
//   node scripts/test-estimate-send-answers.mjs
import vm from "node:vm";
import { newWorld } from "./fixtures/flow-world.mjs";
import { gm } from "./fixtures/gm-extract.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
console.error = () => {};

// A top level function, one line or closed by "}" at column 0. "" when missing.
function fnText(name) {
  const i = gm.indexOf("\nfunction " + name + "(");
  if (i < 0) { return ""; }
  const eol = gm.indexOf("\n", i + 1);
  const first = gm.slice(i + 1, eol);
  if (/\}\s*$/.test(first)) { return first; }
  return gm.slice(i + 1, gm.indexOf("\n}\n", i + 1) + 2);
}
function sheet() {
  const ctx = vm.createContext({
    gmT: (pt, en) => en,
    escHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"),
    gmConFieldType: (k) => (/date/.test(k) ? "date" : "text"),
    gmConFieldLabel: (k) => k,
    gmConUsToIso: (v) => v,
    gmConKindLabel: (k) => k,
    gmConTemplateLabel: (k) => k,
    gmEstFlowConsentText: () => "consent",
    GM_CON_PROPERTY_TYPES: [["single_family", "Casa", "Single family"], ["condo", "Condominio", "Condo"]]
  });
  const names = ["gmEstFlowFresh", "gmEstFlowIsPool", "gmEstFlowQuestions", "gmEstFlowBody", "gmEstFlowCheckLocal", "gmEstFlowChips", "gmEstFlowErr", "gmEstFlowFormHtml"];
  vm.runInContext(names.map(fnText).join("\n") + "\nvar gmEstFlow = gmEstFlowFresh();", ctx);
  return ctx;
}
const run = (ctx, code) => JSON.parse(vm.runInContext("JSON.stringify(" + code + ")", ctx) || "null");
const valueFor = (k) => (/_days$|_hours$|duration/.test(k) ? "5" : (/date/.test(k) ? "11/16/2026" : "typed " + k));

function setup(opts) {
  const w = newWorld(opts);
  w.d.x("UPDATE contract_client_settings SET builds_pools = 1");
  // The two pool documents Apex staff load once (a pool job cannot be sent without them).
  w.d.x("INSERT INTO contract_admin_settings (key, value, set_by) VALUES ('ch515_doc_r2_key', 'k1', 'test'), ('drowning_pub_r2_key', 'k2', 'test')");
  const lead = w.lead();
  w.d.x("UPDATE gm_leads SET property_type = 'single_family', property_county = 'Hillsborough' WHERE id = ?", lead);
  const e = w.estimate(lead);
  const ctx = sheet();
  vm.runInContext("gmEstFlow.mode = 'sign'; gmEstFlow.name = 'Pat Owner'; gmEstFlow.consent = true; gmEstFlow.loaded = true;", ctx);
  // What gmEstFlowRefresh does: post check_only with the typed answers, keep the answer as the plan.
  async function refresh() {
    const body = run(ctx, "gmEstFlowBody({ check_only: true })");
    const r = await w.gm("POST", "estimates/" + e.id + "/send", body);
    if (r.status !== 200) { throw new Error("check answered " + r.status + " " + r.text.slice(0, 200)); }
    ctx.__plan = r.json;
    vm.runInContext("gmEstFlow.plan = __plan;", ctx);
    return r.json;
  }
  const typed = {};
  function fillEmpty() {
    const p = ctx.__plan;
    (p.all_questions || p.questions).forEach((q) => {
      if (typed[q.field] === undefined) { typed[q.field] = valueFor(q.field); }
      vm.runInContext("gmEstFlow.answers[" + JSON.stringify(q.field) + "] = " + JSON.stringify(typed[q.field]) + ";", ctx);
    });
    if (p.need_pool_safety) { vm.runInContext("if (!gmEstFlow.flags.pool_safety_feature) { gmEstFlow.flags.pool_safety_feature = " + JSON.stringify(p.need_pool_safety[0]) + "; }", ctx); }
  }
  const pool = (on) => vm.runInContext("gmEstFlow.flags.is_pool = " + on + "; gmEstFlow.poolTouched = true;", ctx);
  const ptype = (v) => vm.runInContext("gmEstFlow.flags.property_type = " + JSON.stringify(v) + ";", ctx);
  async function sendNow() {
    const body = run(ctx, "gmEstFlowBody({ consent: true, signer_name: 'Pat Owner', consent_text: 'I agree.' })");
    const r = await w.gm("POST", "estimates/" + e.id + "/send", body);
    return { r: r, body: body };
  }
  return { w, e, ctx, refresh, fillEmpty, pool, ptype, sendNow, typed };
}
const missingFrom = (body, plan, typed) => (plan.all_questions || plan.questions).map((q) => q.field).filter((k) => typed[k] !== undefined && body.answers[k] !== typed[k]);

// ── 1. Fill every box, then tap a chip ───────────────────────────────────
{
  const s = setup();
  const p0 = await s.refresh();
  s.fillEmpty();
  const n = Object.keys(s.typed).length;
  ok(n > 3, "the sheet asks several questions (" + n + ")");
  s.ptype("condo");
  const p1 = await s.refresh();
  let body = run(s.ctx, "gmEstFlowBody()");
  ok(Object.keys(body.answers).length >= n && p0.questions.every((q) => body.answers[q.field] === s.typed[q.field]), "after a chip tap every typed value is still sent (" + Object.keys(body.answers).length + " of " + n + ")");
  const html = run(s.ctx, "gmEstFlowFormHtml()");
  ok(p0.questions.every((q) => html.indexOf('id="gmEstFlowIn_' + q.field + '"') !== -1 && html.indexOf(valueFor(q.field)) !== -1), "every box is still drawn with what was typed in it");
  ok(Array.isArray(p1.all_questions) && p1.questions.every((q) => p1.all_questions.some((a) => a.field === q.field)), "all_questions holds every field in questions");
  ok(run(s.ctx, "gmEstFlowCheckLocal()").ok === true, "the local check is satisfied");
  const out = await s.sendNow();
  ok(out.r.status === 200 && out.r.json.sent === true, "and the send succeeds (" + out.r.status + " " + (out.r.json && out.r.json.error_en || "") + ")");
}

// ── 2. The reverse order: the chip first, then the boxes, then back ──────
{
  const s = setup();
  await s.refresh();
  s.ptype("condo");
  await s.refresh();
  s.fillEmpty();
  s.ptype("single_family");
  const p = await s.refresh();
  s.fillEmpty();
  const out = await s.sendNow();
  ok(missingFrom(out.body, p, s.typed).length === 0 && Object.keys(out.body.answers).length > 3, "chip first, boxes second, chip back: every typed value is sent");
  ok(out.r.status === 200 && out.r.json.sent === true, "and the send succeeds (" + out.r.status + " " + (out.r.json && out.r.json.error_en || "") + ")");
}

// ── 3. The pool chip changed twice ───────────────────────────────────────
{
  const s = setup();
  await s.refresh();
  s.fillEmpty();
  s.pool(true);
  await s.refresh();
  s.fillEmpty();
  s.pool(false);
  const off = await s.refresh();
  s.pool(true);
  await s.refresh();
  s.fillEmpty();
  s.pool(false);
  const p = await s.refresh();
  const body = run(s.ctx, "gmEstFlowBody()");
  ok(missingFrom(body, off, s.typed).length === 0 && missingFrom(body, p, s.typed).length === 0 && Object.keys(body.answers).length > 3, "pool chip on, off, on, off: every typed value is still sent");
  const out = await s.sendNow();
  ok(out.r.status === 200 && out.r.json.sent === true, "and the send succeeds (" + out.r.status + " " + (out.r.json && out.r.json.error_en || "") + ")");
}

// ── 3b. A chip that changes the questions: construction, cleaning, back ──
{
  const s = setup({ trades: ["general", "cleaning"], migrations: ["migrations/contracts_e_cleaning.sql"] });
  const kind = (k, t) => vm.runInContext("gmEstFlow.kind = " + JSON.stringify(k) + "; gmEstFlow.tpl = " + JSON.stringify(t) + ";", s.ctx);
  await s.refresh();
  kind("construction", null);
  const con = await s.refresh();
  s.fillEmpty();
  kind("cleaning", "T1");
  const cle = await s.refresh();
  const cleanFields = (cle.all_questions || []).map((q) => q.field);
  const conOnly = (con.all_questions || con.questions).map((q) => q.field).filter((k) => cleanFields.indexOf(k) === -1);
  let body = run(s.ctx, "gmEstFlowBody()");
  const html = run(s.ctx, "gmEstFlowFormHtml()");
  ok(cleanFields.length > 3 && conOnly.length > 3, "a cleaning agreement asks different questions (" + conOnly.length + " construction only)");
  ok(conOnly.every((k) => body.answers[k] === undefined && html.indexOf('id="gmEstFlowIn_' + k + '"') === -1), "a question that no longer applies is neither shown nor sent");
  ok(conOnly.every((k) => run(s.ctx, "gmEstFlow.answers[" + JSON.stringify(k) + "]") === s.typed[k]), "its value stays in memory");
  s.fillEmpty();
  kind("construction", null);
  const back = await s.refresh();
  body = run(s.ctx, "gmEstFlowBody()");
  ok(conOnly.every((k) => body.answers[k] === s.typed[k]) && missingFrom(body, back, s.typed).length === 0, "changing the chip back brings every value back");
  const html2 = run(s.ctx, "gmEstFlowFormHtml()");
  ok(conOnly.every((k) => html2.indexOf('id="gmEstFlowIn_' + k + '"') !== -1), "and every box is drawn again");
  const out = await s.sendNow();
  ok(out.r.status === 200 && out.r.json.sent === true, "and the send succeeds (" + out.r.status + " " + (out.r.json && out.r.json.error_en || "") + ")");
}

// ── 3c. An installed app from before all_questions: it reads "questions" only ──
for (const poolOn of [true, false]) {
  const s = setup();
  // The old sheet: the plan has no all_questions, so it draws and sends from "questions".
  const oldRefresh = async () => { await s.refresh(); vm.runInContext("delete gmEstFlow.plan.all_questions;", s.ctx); delete s.ctx.__plan.all_questions; };
  await oldRefresh();
  s.pool(poolOn);
  await oldRefresh();
  s.fillEmpty();
  s.ptype("condo");
  await oldRefresh();
  const label = "old app, pool " + (poolOn ? "yes" : "no") + ": ";
  const html = run(s.ctx, "gmEstFlowFormHtml()");
  ok(Object.keys(s.typed).every((k) => html.indexOf('id="gmEstFlowIn_' + k + '"') !== -1), label + "every typed box is still drawn after a chip tap");
  const out = await s.sendNow();
  ok(out.r.status === 200 && out.r.json.sent === true, label + "the send succeeds (" + out.r.status + " " + (out.r.json && out.r.json.error_en || "").slice(0, 80) + ")");
}

// ── 4. An older Worker without all_questions ─────────────────────────────
{
  const ctx = sheet();
  vm.runInContext("gmEstFlow.plan = { questions: [{ field: 'a_field' }] }; gmEstFlow.answers.a_field = 'x';", ctx);
  ok(run(ctx, "gmEstFlowBody().answers.a_field") === "x", "without all_questions the sheet uses questions, as before");
}

// ── 5. Database calls for a three option estimate ────────────────────────
{
  const w = newWorld();
  const lead = w.lead();
  w.d.x("UPDATE gm_leads SET property_type = 'single_family', property_county = 'Hillsborough' WHERE id = ?", lead);
  const e = w.estimate(lead, { mode: "tiered" });
  w.d.x("INSERT INTO gm_estimate_options (id, estimate_id, tier, label, sort_order, subtotal_cents, total_cents) VALUES ('opt-third', ?, 'better', 'better', 2, 1100000, 1100000)", e.id);
  w.d.x("INSERT INTO gm_estimate_items (id, estimate_id, option_id, category, item_name, line_type, qty, unit, rate_cents, amount_cents, sort_order) VALUES ('it-third', ?, 'opt-third', 'Work', 'Paver patio', 'standard', 1, NULL, 1100000, 1100000, 0)", e.id);
  const first = await w.gm("POST", "estimates/" + e.id + "/send", { full_flow: true, check_only: true });
  const answers = {};
  first.json.questions.forEach((q) => { answers[q.field] = valueFor(q.field); });
  let calls = 0;
  const real = w.env.DB.prepare;
  w.env.DB.prepare = function (sql) { calls++; return real(sql); };
  await w.gm("POST", "estimates/" + e.id + "/send", { full_flow: true, check_only: true });
  const empty = calls; calls = 0;
  await w.gm("POST", "estimates/" + e.id + "/send", { full_flow: true, check_only: true, answers });
  console.log("      database calls, three options: first look " + empty + ", with every box filled " + calls);
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
