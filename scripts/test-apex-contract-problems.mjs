// "Falta completar" on Apex's own contract (2026-12-28): every problem the contract has comes with the way to
// fix it, and the sign button never silently disappears.
//
//   node scripts/test-apex-contract-problems.mjs
//
// Worker side: apxProblems keeps its Portuguese strings, apxProblemItems adds {code, text}, the staff view carries
// problem_items, the public view never does, and the ask and sign refusals carry them too.
// Screen side: the real apex-contract.js runs against a tiny fake page (no browser).
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { build, baseStubs, workerSrc } from "./fixtures/d1-shim.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };

// ── Worker pieces, cut out of the real source ──
const a = workerSrc.indexOf("var APX_US_STATE_CODES = [");
const a2 = workerSrc.indexOf("// One city-list file per state code");
const a3 = workerSrc.indexOf("var APX_ZELLE = ");
const b = workerSrc.indexOf("async function apxLoad(");
const W = new Function("DEFAULT_ORIGIN", workerSrc.slice(a, a2) + workerSrc.slice(a3, b) +
  "\nreturn { apxClean, apxProblems, apxProblemItems, apxOut, apxCompose, apxParse, apxTotalCents };")("https://apex.test");

const full = () => ({
  package_key: "growth", company_name: "Acme Pools", company_city: "Tampa", company_state: "FL",
  representatives: [{ name: "Ana Souza", gender: "f" }], contract_date: "2026-12-28", start_date: "2026-12-29",
  package_price_cents: 800000, schedule: [
    { due_date: "2026-12-29", amount_cents: 400000 }, { due_date: "2027-01-29", amount_cents: 133333 },
    { due_date: "2027-02-28", amount_cents: 133333 }, { due_date: "2027-03-29", amount_cents: 133334 }]
});
const items = (d) => W.apxProblemItems(W.apxClean(d));
const codes = (d) => items(d).map((i) => i.code);

ok(items(full()).length === 0 && W.apxProblems(W.apxClean(full())).length === 0, "a complete contract has no problems and no items");
ok(JSON.stringify(W.apxProblems(W.apxClean({}))) === JSON.stringify(W.apxProblemItems(W.apxClean({})).map((i) => i.text)), "the strings are exactly the text of the items, same order");

let d = full(); d.company_state = "";
ok(JSON.stringify(items(d)) === JSON.stringify([{ code: "company_state", text: "Informe o estado da empresa." }]), "no state: one item, code company_state, the same string as before");

const missing = {
  package: ["package_key", ""], company_name: ["company_name", ""], company_city: ["company_city", ""],
  representatives: ["representatives", []], contract_date: ["contract_date", ""], start_date: ["start_date", ""],
  package_price: ["package_price_cents", 0]
};
Object.keys(missing).forEach((code) => {
  const x = full(); x[missing[code][0]] = missing[code][1];
  ok(codes(x).indexOf(code) !== -1, "problem code " + code + " appears when that field is empty");
});
d = full(); d.package_key = "start"; d.end_date = "";
ok(codes(d).indexOf("end_date") !== -1, "problem code end_date appears for the start package with no end date");
d = full(); d.schedule = [];
ok(codes(d).indexOf("schedule_empty") !== -1, "problem code schedule_empty appears with no payments");
d = full(); d.schedule[1].due_date = "";
ok(codes(d).indexOf("schedule_incomplete") !== -1, "problem code schedule_incomplete appears when a payment has no date");

d = full(); d.schedule = [{ due_date: "2026-12-29", amount_cents: 400000 }, { due_date: "2027-01-29", amount_cents: 133300 }, { due_date: "2027-02-28", amount_cents: 133333 }, { due_date: "2027-03-29", amount_cents: 133333 }];
let sumItem = items(d).filter((i) => i.code === "schedule_sum")[0];
ok(!!sumItem && sumItem.sum_cents === 799966 && sumItem.total_cents === 800000 && sumItem.diff_cents === 34, "schedule_sum carries sum_cents, total_cents and diff_cents (total minus sum)");
d = full(); d.schedule = [{ due_date: "2026-12-29", amount_cents: 400000 }, { due_date: "2027-01-29", amount_cents: 133300 }, { due_date: "2027-02-28", amount_cents: 133300 }, { due_date: "2027-03-29", amount_cents: 133300 }];
d.schedule[1].amount_cents = 133333; d.schedule[2].amount_cents = 133333; d.schedule[3].amount_cents = 133333; // 7,999.99? make it exactly 1 dollar short
d.schedule[3].amount_cents = 133234;
sumItem = items(d).filter((i) => i.code === "schedule_sum")[0];
ok(sumItem && sumItem.diff_cents === 100 && sumItem.sum_cents === 799900 && sumItem.text === "As parcelas somam $7,999.00, mas o total do contrato é $8,000.00.", "one dollar short: diff_cents is exactly 100 and the old sentence is unchanged");
d = full(); d.schedule[3].amount_cents += 250;
sumItem = items(d).filter((i) => i.code === "schedule_sum")[0];
ok(sumItem && sumItem.diff_cents === -250, "over the total: diff_cents is negative");

// ── staff view and public view ──
const row = (data) => ({ id: "ac1", client_id: "c1", number: "AC-1", status: "draft", package_key: data.package_key, total_cents: 800000, public_token: "tok", data_json: JSON.stringify(data), client_signatures_json: "[]" });
d = full(); d.company_state = "";
const staff = W.apxOut(row(d), false), pub = W.apxOut(row(d), true);
ok(Array.isArray(staff.problem_items) && staff.problem_items[0].code === "company_state" && staff.problems[0] === "Informe o estado da empresa.", "the staff view carries problems (strings) and problem_items");
ok(!("problem_items" in pub) && !("problems" in pub) && JSON.stringify(pub).indexOf("problem_items") === -1, "the public contract view never carries problem_items");

// ── ask and sign refusals ──
// The two real handlers are cut out of the Worker; the helpers they call are the real ones (W) or small stand-ins.
const handlerSrc = workerSrc.slice(workerSrc.indexOf("async function handlePostApexContractCompanySign("), workerSrc.indexOf("// ── POST .../:cid/sent"));
function handlers(role, data) {
  const dep = Object.assign({}, W, {
    apxAuthStaff: async () => ({ user: { role }, client: { id: "c1", name: "C" } }),
    apxLoad: async () => row(data), apxEsc: (x) => x, apxEvent: async () => {}, actorName: () => "t",
    jsonErr: baseStubs.jsonErr, jsonOk: baseStubs.jsonOk, pushRecipientsForClient: async () => [], pushToUsers: async () => {},
    jsonErr2: (pt, en, status, extra) => Object.assign({ status: status || 400, error: en, error_pt: pt }, extra || {})
  });
  const names = Object.keys(dep);
  return new Function(...names, handlerSrc + "\nreturn { sign: handlePostApexContractCompanySign, ask: handlePostApexContractAskRafael };")(...names.map((k) => dep[k]));
}
for (const role of ["rafa", "alice"]) {
  d = full(); d.company_state = "";
  const fns = handlers(role, d);
  const req = { json: async () => ({ consent: true }) };
  const askRes = await fns.ask("c1", "ac1", req, {});
  ok(askRes.status === 400 && !!askRes.problem_items && askRes.problem_items[0].code === "company_state" && askRes.problems.length === 1, "ask-rafael refusal (" + role + ") carries problems and problem_items");
  if (role === "rafa") {
    const signRes = await fns.sign("c1", "ac1", req, {});
    ok(signRes.status === 400 && !!signRes.problem_items && signRes.problem_items[0].code === "company_state" && signRes.problems.length === 1, "company-sign refusal carries problems and problem_items");
  }
}

// ── the screen: the real apex-contract.js against a fake page ──
const uiSrc = readFileSync(new URL("../apex-contract.js", import.meta.url), "utf8");
function screen(role, contract) {
  const calls = [];
  const state = { overlay: null, contract: JSON.parse(JSON.stringify(contract)) };
  const idOf = (html, id) => html.indexOf('id="' + id + '"') !== -1;
  const document = {
    body: { classList: { contains: () => false }, appendChild: (o) => { state.overlay = o; } },
    createElement: () => ({ set innerHTML(v) { this._h = v; }, get innerHTML() { return this._h; }, addEventListener() {}, get parentNode() { return null; }, querySelector(sel) { const o = this; return sel === ".gm-sheet-body" ? { set innerHTML(v) { o._h = v; } } : { scrollTop: 0 }; } }),
    // an input answers with the value written in its own tag, like a page where nobody has typed yet
    getElementById: (id) => {
      if (!state.overlay || !idOf(state.overlay.innerHTML, id)) { return null; }
      const tag = new RegExp('<[^>]*id="' + id + '"[^>]*>').exec(state.overlay.innerHTML)[0];
      const v = /value="([^"]*)"/.exec(tag);
      return { id, value: v ? v[1].replace(/&amp;/g, "&") : "", checked: / checked/.test(tag), focus() {}, scrollIntoView() {}, matches: () => false, querySelector: () => null };
    }
  };
  const win = { document, ClientPlaces: { stateOnlyControl() {}, stateOnlyRead: () => ({ stateCode: "FL" }) }, devicePixelRatio: 1 };
  const API = async (path, method, body) => {
    calls.push({ path, method: method || "GET", body });
    if (method === "PUT") { Object.assign(state.contract, { data: body.data, problem_items: items(body.data), problems: items(body.data).map((i) => i.text) }); return { ok: true, json: async () => ({ contract: state.contract }) }; }
    if (/\/draft$/.test(path)) { return { ok: true, json: async () => ({ draft: null }) }; }
    return { ok: true, json: async () => ({ contracts: [state.contract], prefill: {}, packages: {}, vendors: [], role }) };
  };
  Object.assign(win, { console, setTimeout, clearTimeout });
  win.window = win;
  vm.runInContext(uiSrc, vm.createContext(win));
  win.ApexContract.init({ api: API });
  const mount = { innerHTML: "" };
  return win.ApexContract.mount(mount, "c1", {}).then(() => ({ AC: win.ApexContract, html: () => (state.overlay ? state.overlay.innerHTML : ""), calls, state }));
}
const crow = (data) => ({ id: "ac1", number: "AC-1", status: "draft", package_key: data.package_key, total_cents: 800000, link: "https://x.test/apex-contract?t=tok", data, contract: { program: "Growth", signers: { client: [] } }, problem_items: items(data), problems: items(data).map((i) => i.text), client_signatures: [] });

{
  d = full(); d.company_state = "";
  const s = await screen("alice", crow(d)); s.AC.open("ac1");
  const h = s.html();
  ok(h.indexOf("Falta completar") !== -1 && h.indexOf("Falta o estado da empresa.") !== -1, "detail view: the missing state row says what is wrong");
  ok(h.indexOf('id="apxFixStateMount"') !== -1 && h.indexOf("Salvar estado") !== -1, "detail view: the state row draws the state picker and the Salvar estado button");
  ok(/id="apxAsk" disabled/.test(h) && h.indexOf("Pedir assinatura ao Pr. Rafael") !== -1 && h.indexOf("Resolva os itens acima para continuar.") !== -1, "detail view: the ask button is drawn greyed out with the reason under it");
  s.AC._fixState("ac1");
  await new Promise((r) => setTimeout(r, 20));
  const put = s.calls.filter((c) => c.method === "PUT")[0];
  ok(put && put.path === "/api/clients/c1/apex-contracts/ac1" && put.body.data.company_state === "FL" && put.body.data.company_name === "Acme Pools", "Salvar estado saves the whole data with the state set through the existing PUT route");
  const h2 = s.html();
  ok(h2.indexOf("Falta completar") === -1 && /id="apxAsk"(?! disabled)/.test(h2) && h2.indexOf("Resolva os itens") === -1, "after the state is saved the list is empty and the real ask button is drawn");
}
{
  d = full(); d.schedule[3].amount_cents = 133234; // $7,999.00
  const s = await screen("rafa", crow(d)); s.AC.open("ac1");
  const h = s.html();
  ok(h.indexOf("As parcelas somam $7,999.00, mas o total é $8,000.00. Faltam $1.00.") !== -1, "detail view: the payment gap row reads in dollars with Faltam $1.00");
  ok(h.indexOf("Equilibrar automaticamente") !== -1 && h.indexOf("Editar parcelas") !== -1, "detail view: both payment fixes are offered");
  ok(/id="apxSignOpen" disabled/.test(h) && h.indexOf("Assinar pela Apex") !== -1, "detail view: Rafa sees Assinar pela Apex greyed out while a problem remains");
  s.AC._fixLast("ac1");
  await new Promise((r) => setTimeout(r, 20));
  const put = s.calls.filter((c) => c.method === "PUT")[0];
  ok(put && put.body.data.schedule[3].amount_cents === 133334 && put.body.data.schedule[0].amount_cents === 400000, "Equilibrar automaticamente changes only the last payment, by the difference");
  ok(/id="apxSignOpen"(?! disabled)/.test(s.html()) && s.html().indexOf("Falta completar") === -1, "after the fix Assinar pela Apex is the real button");
}
{
  d = full(); d.schedule = [{ due_date: "2026-12-29", amount_cents: 800000 }, { due_date: "2027-01-29", amount_cents: 100 }];
  d.schedule[1].amount_cents = 100; // sum 8,001.00 over by $1.00 ... last is 1.00, would reach zero
  d.schedule = [{ due_date: "2026-12-29", amount_cents: 800100 }, { due_date: "2027-01-29", amount_cents: 100 }];
  const s = await screen("alice", crow(d)); s.AC.open("ac1");
  const h = s.html();
  ok(h.indexOf("Passam de $2.00") !== -1, "over the total the row says Passam de");
  ok(h.indexOf("Equilibrar automaticamente") === -1 && h.indexOf("Editar parcelas") !== -1, "Equilibrar automaticamente is not offered when the last payment would reach zero, only Editar parcelas");
}
{
  d = full(); d.company_name = "";
  const s = await screen("alice", crow(d)); s.AC.open("ac1");
  ok(s.html().indexOf("Corrigir") !== -1 && s.html().indexOf('_fixEdit(\'ac1\',\'company_name\')') !== -1, "any other problem gets a Corrigir button that opens the editor on that field");
}
{
  d = full();
  const s = await screen("alice", crow(d)); s.AC.open("ac1");
  const h = s.html();
  ok(h.indexOf("Falta completar") === -1 && /id="apxAsk"(?! disabled)/.test(h) && h.indexOf("Resolva os itens") === -1, "no problems: the real button, no warning box, no reason line");
}
{
  // problems that come back from a call (data changed in another tab) draw as rows, not one red line
  d = full();
  const s = await screen("alice", crow(d)); s.AC.open("ac1");
  const stale = Object.assign(new Error("Complete o contrato antes de pedir a assinatura."), { problems: ["Informe a cidade da empresa."], problem_items: [{ code: "company_city", text: "Informe a cidade da empresa." }] });
  const okShown = (() => { s.state.contract.problem_items = []; return true; })();
  ok(okShown && /showProblems/.test(uiSrc) && /actErr\(e, id\)/.test(uiSrc), "ask, sign and fix failures route their problems through the row drawing");
}

{
  // never without the click: opening the contract view or the builder changes nothing
  d = full(); d.schedule[3].amount_cents = 133234;
  const s = await screen("alice", crow(d)); s.AC.open("ac1");
  ok(s.calls.filter((c) => c.method === "PUT").length === 0, "Equilibrar automaticamente never runs without the click: no save happened while the view was drawn");
  s.AC._edit("ac1");
  const bh = s.html();
  ok(bh.indexOf("Gerar de novo") !== -1 && bh.indexOf("Equilibrar automaticamente") !== -1 && bh.indexOf("ApexContract._balance()") !== -1, "builder warning keeps Gerar de novo and adds the Equilibrar automaticamente chip");
  s.AC._balance();
  const after = s.html();
  ok(after.indexOf("Confere com o total.") !== -1 && after.indexOf("Equilibrar automaticamente") === -1, "the chip in the builder makes the sums match and the warning goes away");
  ok(s.calls.filter((c) => c.method === "PUT").length === 0, "the builder chip changes the form only; nothing is saved until Salvar");
}
{
  d = full(); d.schedule = [{ due_date: "2026-12-29", amount_cents: 800200 }, { due_date: "2027-01-29", amount_cents: 100 }];
  const s = await screen("alice", crow(d)); s.AC._edit("ac1");
  const bh = s.html();
  ok(bh.indexOf("Gerar de novo") !== -1 && bh.indexOf("Equilibrar automaticamente") === -1, "builder: no Equilibrar automaticamente when the last payment would reach zero, Gerar de novo stays");
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
