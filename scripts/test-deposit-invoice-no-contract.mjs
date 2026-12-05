// A kind of work with no Apex contract still gets the deposit invoice when the
// customer accepts (switch on at sending). The real Worker (real router) on the
// copy of the live schema, and the real gm.js send sheet functions in a node vm.
//
//   node scripts/test-deposit-invoice-no-contract.mjs
import vm from "node:vm";
import { newWorld } from "./fixtures/flow-world.mjs";
import { gm } from "./fixtures/gm-extract.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
console.error = () => {};
const ACCEPT = () => ({ consent: true, signer_name: "Jordan Rivers", signature_kind: "typed", consent_text_version: "2026-10-04.1" });
const n = (w, t) => w.d.one("SELECT COUNT(*) n FROM " + t).n;

function world(cat) {
  const w = newWorld({ migrations: ["migrations/2026-11-02_setup_wizard.sql"] });
  if (cat) {
    w.d.x("UPDATE contract_client_settings SET trades_json = '[]', signers_json = ? WHERE client_id = ?", JSON.stringify([{ name: "Sam Seller", username: "seller-sam", phone: "8135550123" }]), w.CID);
    w.d.x("INSERT INTO gm_wizard_state (client_id, stage, answers_json, started_at, updated_at) VALUES (?, 1, ?, datetime('now'), datetime('now'))", w.CID, JSON.stringify({ cat: cat, contract_mode: "none" }));
  }
  return w;
}
async function run(w, body, who, schedule) {
  const lead = w.lead();
  const e = w.estimate(lead, schedule ? { schedule: schedule } : {});
  const sent = await w.gm("POST", "estimates/" + e.id + "/send", body, who);
  const pre = JSON.parse(w.d.one("SELECT company_presign_json p FROM gm_estimates WHERE id = ?", e.id).p || "null");
  const acc = await w.pub("POST", "/estimates/" + e.token + "/accept", ACCEPT());
  return { e, sent, pre, acc };
}

// ── switch on ──
{
  const w = world("landscaping");
  const lite = await w.gm("GET", "doc-messages");
  ok(lite.json.settings_lite.contract_none === true, "a landscaping business is marked as having no contract");
  const r = await run(w, { deposit_invoice: true });
  ok(r.sent.status === 200 && r.sent.json.sent === true, "the send with the switch on succeeds (" + r.sent.status + ")");
  ok(r.pre && r.pre.no_contract === true && r.pre.consent !== true && r.pre.signer_name && r.pre.estimate_number === r.e.number && r.pre.revision === 1 && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(r.pre.at), "the authorization is stored: no contract, the sender, the estimate number and revision, the time, no contract consent");
  const invs = w.d.q("SELECT status, amount_cents FROM gm_invoices ORDER BY rowid");
  ok(r.acc.status === 200 && invs.length === 3, "the customer accepts and the scheduled invoices exist (" + invs.length + ")");
  ok(invs.length === 3 && invs[0].status === "sent" && invs[1].status === "draft" && invs[2].status === "draft" && invs[0].amount_cents === 375000, "only the first, the $3,750.00 deposit, is sent");
  ok(/^https:\/\//.test(r.acc.json.invoice_link || "") && !r.acc.json.contract_link, "the answer carries the invoice link");
  ok(n(w, "gm_contracts") === 0, "there is no contract");
}
// ── switch off, and an older app without the field ──
for (const [label, body] of [["switch off", { deposit_invoice: false }], ["no field (older app)", undefined]]) {
  const w = world("cakes");
  const r = await run(w, body);
  ok(r.sent.status === 200 && r.pre === null && r.acc.status === 200 && n(w, "gm_invoices") === 0 && !r.acc.json.invoice_link && n(w, "gm_jobs") === 1, label + ": a plain send, the project is made, no invoice");
}
{
  const w = world("water");
  const lead = w.lead(), e = w.estimate(lead);
  await w.gm("POST", "estimates/" + e.id + "/send", { deposit_invoice: true });
  await w.gm("POST", "estimates/" + e.id + "/send");
  ok(w.d.one("SELECT company_presign_json p FROM gm_estimates WHERE id = ?", e.id).p === null, "a normal resend withdraws the earlier authorization");
  await w.pub("POST", "/estimates/" + e.token + "/accept", ACCEPT());
  ok(n(w, "gm_invoices") === 0, "and nothing is chained");
}
// ── a one step schedule ──
{
  const w = world("boutique");
  const r = await run(w, { deposit_invoice: true }, "owner1", [{ label: "On completion", pct: 100 }]);
  ok(r.sent.status === 200 && r.pre === null && r.acc.status === 200 && n(w, "gm_invoices") === 0 && !r.acc.json.invoice_link, "one payment step with deposit_invoice true: a plain send, no invoice on acceptance");
}
// ── a salesperson ──
{
  const w = world("home_services");
  const r = await run(w, { deposit_invoice: true }, "seller-sam");
  const invs = w.d.q("SELECT status FROM gm_invoices ORDER BY rowid");
  ok(r.sent.status === 200 && invs.length === 3 && invs[0].status === "sent" && /^https:\/\//.test(r.acc.json.invoice_link || ""), "a salesperson's send behaves the same as the owner's");
}
// ── who may, and bad input ──
{
  const w = world("landscaping");
  const e = w.estimate(w.lead());
  const anon = await w.call("POST", "/api/clients/" + w.CID + "/gm/estimates/" + e.id + "/send", { deposit_invoice: true });
  const other = await w.gm("POST", "estimates/" + e.id + "/send", { deposit_invoice: true }, "seller-nina");
  const bad = await w.gm("POST", "estimates/" + e.id + "/send", { deposit_invoice: "yes" });
  const row = w.d.one("SELECT status, company_presign_json p FROM gm_estimates WHERE id = ?", e.id);
  ok(anon.status === 401 && other.status === 403, "not signed in is 401, another salesperson's lead is 403 (" + anon.status + ", " + other.status + ")");
  ok(bad.status === 400 && row.status === "draft" && row.p === null, "a value that is not true or false is refused (400) and nothing changes (" + bad.status + ")");
}
// ── the chain cannot finish ──
{
  const w = world("landscaping");
  const e = w.estimate(w.lead());
  await w.gm("POST", "estimates/" + e.id + "/send", { deposit_invoice: true });
  w.d.x("UPDATE gm_estimates SET schedule_json = '[]' WHERE id = ?", e.id);
  const acc = await w.pub("POST", "/estimates/" + e.token + "/accept", ACCEPT());
  const resp = w.d.q("SELECT response FROM gm_homeowner_responses");
  ok(acc.status === 200 && acc.json.accepted === true && acc.json.flow_stopped === true && w.d.one("SELECT status FROM gm_estimates WHERE id = ?", e.id).status === "accepted" && resp.length === 1, "if the invoices cannot be made the acceptance stands and the stopped notice is recorded");
}
// ── a business with contracts is unchanged ──
for (const [label, body] of [["with the field", { deposit_invoice: true }], ["without the field", undefined]]) {
  const w = world(null);
  const r = await run(w, body);
  ok(r.sent.status === 200 && r.pre === null && n(w, "gm_invoices") === 0 && n(w, "gm_contracts") === 0 && Object.keys(r.acc.json).sort().join() === "accepted,content_hash", "a pools business " + label + ": exactly the plain send, as before");
}

// ── the send sheet ──
function fnText(name) {
  const i = gm.indexOf("\nfunction " + name + "(");
  if (i < 0) { return ""; }
  const eol = gm.indexOf("\n", i + 1), first = gm.slice(i + 1, eol);
  if (/\}\s*$/.test(first)) { return first; }
  return gm.slice(i + 1, gm.indexOf("\n}\n", i + 1) + 2);
}
// The estimate exactly as the real Worker gives it to the screen.
async function detail(schedule) {
  const w = world("landscaping");
  const e = w.estimate(w.lead(), { schedule: schedule });
  const r = await w.gm("GET", "estimates/" + e.id);
  return r.json.estimate;
}
function sheet(none, est) {
  const state = { body: "", sent: [] };
  const ctx = vm.createContext({
    console, gmT: (pt, en) => en, escHtml: (s) => String(s), encodeURIComponent,
    gmDocMessages: { settings_lite: { contract_none: none } }, gmEstDetail: JSON.parse(JSON.stringify(est)),
    gmEstFlowFresh: () => ({ mode: "", plan: null, estimateOnly: false }), gmEstFlowMode: () => "",
    gmEstSendChannelsHtml: () => '<a onclick="gmEstSendMark()">sms</a>', gmEstSendMessageHtml: () => "",
    gmSheetOpen: (t, b) => { state.body = b; }, gmDocMsgLoad: () => Promise.resolve(), gmToast: () => {},
    document: { getElementById: () => null, querySelector: () => null },
    gmApi: (path, o) => { if (/\/send$/.test(path)) { state.sent.push(o.body); } return Promise.resolve({}); },
    gmLoadEstimatesList: () => Promise.resolve(), gmLoadCrmSilent: () => {}, gmOpenEstimate: () => {}, gmRenderEstimatesTab: () => {}, gmCurrentTab: ""
  });
  const decl = (/\nvar gmEstDepositOn = true;/.exec(gm) || [""])[0];
  vm.runInContext("var gmEstFlow = gmEstFlowFresh(); var gmEstSendInFlight = false;" + decl + "\n" + ["gmEstDepositApplies", "gmEstDepositSwitchHtml", "gmEstSendOpen", "gmEstRenderSendSheet", "gmEstSendMark"].map(fnText).join("\n"), ctx);
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return { ctx, state, open: async () => { vm.runInContext("gmEstSendOpen()", ctx); for (let i = 0; i < 6; i++) { await tick(); } }, mark: async (silent) => { vm.runInContext("gmEstSendMark(" + (silent ? "true" : "") + ")", ctx); for (let i = 0; i < 6; i++) { await tick(); } } };
}
const THREE = await detail([{ label: "Deposit", pct: 30 }, { label: "Mid-project", pct: 40 }, { label: "Completion", pct: 30 }]);
const ONE = await detail([{ label: "On completion", pct: 100 }]);
{
  const s = sheet(true, THREE);
  await s.open();
  ok(/id="gmEstDeposit"[^>]* checked/.test(s.state.body) && s.state.body.indexOf("Send the deposit invoice when the customer accepts") !== -1, "no contract business: the switch is drawn, on");
  await s.mark();
  await s.mark(true);
  ok(s.state.sent.length === 2 && s.state.sent.every((b) => b && b.deposit_invoice === true), "a message button and mark as sent both carry true");
  vm.runInContext("gmEstDepositOn = false; gmEstRenderSendSheet();", s.ctx);
  ok(/id="gmEstDeposit"/.test(s.state.body) && !/id="gmEstDeposit"[^>]* checked/.test(s.state.body), "turned off, it stays off when the sheet redraws");
  await s.mark(); await s.mark(true);
  ok(s.state.sent.slice(2).every((b) => b && b.deposit_invoice === false), "and both ways carry false");
  await s.open();
  ok(/id="gmEstDeposit"[^>]* checked/.test(s.state.body), "it is on again every time the sheet opens");
}
for (const [label, none, sched] of [["one payment step", true, ONE], ["a business with contracts", false, THREE]]) {
  const s = sheet(none, sched);
  await s.open(); await s.mark(true);
  ok(s.state.body.indexOf("gmEstDeposit") === -1 && s.state.sent.length === 1 && s.state.sent[0] === undefined, label + ": no switch and nothing new is sent");
}
ok(gm.indexOf("Enviar a fatura de entrada quando o cliente aceitar") !== -1, "the Portuguese label is the one asked for");

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
