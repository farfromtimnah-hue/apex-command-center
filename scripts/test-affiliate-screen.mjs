// Phase S9: the one small staff screen, the commission block inside the Apex Partner area
// (clients.html). The REAL block text runs on a small stand in page. Nothing is sent.
//   node scripts/test-affiliate-screen.mjs
import { readFileSync } from "node:fs";
import { loadPage } from "./fixtures/mini-dom.mjs";

let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) { fail++; process.exitCode = 1; } };
const page = readFileSync(new URL("../clients.html", import.meta.url), "utf8");
const a = page.indexOf("// ---- AFFILIATE COMMISSION (S9) START ----"), b = page.indexOf("// ---- AFFILIATE COMMISSION (S9) END ----");
ok(a > 0 && b > a, "the commission block is in clients.html between its two marker lines");
const block = page.slice(a, b);
const src = block + "\nwindow.apexCommissionDraw = apexCommissionDraw; window.apexCommissionPaint = apexCommissionPaint; window.apexMoney = apexMoney; window.apexAmountParse = apexAmountParse; window.apexAmountText = apexAmountText;";

const calls = [];
function setup(lang, answer) {
  const p = loadPage([src], { onBusinessSide: () => true, apexApi: () => Promise.resolve({}) });
  const box = p.doc.createElement("div"); p.doc.body.appendChild(box);
  const ctx = {
    t: (pt, en) => (lang === "en" ? en : pt),
    api: (path, method, body) => { calls.push({ path, method, body }); return answer ? answer(path, body) : Promise.resolve({ ok: true }); }
  };
  return { p, box, ctx };
}
const find = (p, tag, cls) => p.all().filter((n) => n.tagName === tag && (n.className || "").indexOf(cls) !== -1);
const fire = (n, type) => (n.listeners[type] || []).forEach((f) => f({ target: n }));

// ---- the words, both languages ----
const EN = { title: "Default for everyone", type: "Commission type: percent or fixed amount per payment", amount: "Amount", months: "Number of payments, empty means all", save: "Save", notSet: "Not set", so: "Commission so far", biz: "Businesses of this partner" };
const PT = { title: "Padrão para todos", type: "Tipo de comissão: porcentagem ou valor fixo por pagamento", amount: "Valor", months: "Número de pagamentos, vazio significa todos", save: "Salvar", notSet: "Não definido", so: "Comissão até agora", biz: "Negócios deste parceiro" };
for (const lang of ["en", "pt"]) {
  const T = lang === "en" ? EN : PT;
  { // nothing set
    const s = setup(lang);
    s.p.win.apexCommissionDraw(s.box, "defaults", { mode: null, value: null, months: null, enabled: false }, s.ctx);
    const text = s.p.text();
    ok(text.indexOf(T.title) !== -1 && text.indexOf(T.type) !== -1, lang + ": the block shows its title and the type label: " + text);
    const shownLabels = find(s.p, "SPAN", "ap-comm-label").filter((n) => s.p.shown(n)).map((n) => n.textContent);
    ok(shownLabels.indexOf(T.amount) === -1 && shownLabels.indexOf(T.months) === -1 && shownLabels.indexOf(T.type) !== -1, lang + ": with no type set the amount and payments boxes are hidden (fewest fields): " + shownLabels.join("|"));
    ok(s.p.visibleButton(T.save), lang + ": a Save button");
    const opts = find(s.p, "OPTION", "").map((o) => o.textContent);
    ok(opts[0] === T.notSet && opts.length === 3, lang + ": the type choice starts at '" + T.notSet + "': " + opts.join("|"));
    ok(text.indexOf(lang === "en" ? "Recording is off." : "O registro está desligado.") !== -1, lang + ": says plainly that recording is off");
  }
  { // percent set
    const s = setup(lang);
    s.p.win.apexCommissionDraw(s.box, "partner", { id: "ap1", mode: "percent", value: 2000, months: 12, total_cents: null, by_month: [], businesses: [] }, s.ctx);
    const text = s.p.text();
    const shownLabels2 = find(s.p, "SPAN", "ap-comm-label").filter((n) => s.p.shown(n)).map((n) => n.textContent);
    ok(shownLabels2.indexOf(T.amount) !== -1 && shownLabels2.indexOf(T.months) !== -1 && text.indexOf("(%)") !== -1, lang + ": a set type shows the amount with its unit and the number of payments");
    const inputs = find(s.p, "INPUT", "ap-comm-input");
    ok(inputs[0].value === "20" && inputs[1].value === "12", lang + ": 2000 basis points is shown as 20 and 12 payments as 12: " + inputs.map((i) => i.value).join(","));
    ok(inputs[0].attributes.inputmode === "decimal" && inputs[1].attributes.inputmode === "numeric", lang + ": the right keypads (decimal, numeric)");
    ok(!/\d/.test(inputs[1].attributes.placeholder || ""), lang + ": no number is used as a hint");
    ok(text.indexOf(T.so) !== -1 && text.indexOf(T.notSet) !== -1, lang + ": a partner with nothing earned says 'not set' for the total");
    ok(text.indexOf(T.biz) !== -1 && text.indexOf(lang === "en" ? "No businesses yet." : "Nenhum negócio ainda.") !== -1, lang + ": the businesses list and its empty line");
  }
}

// ---- amounts ----
{
  const s = setup("en"); const w = s.p.win;
  ok(w.apexAmountText("percent", 2000) === "20" && w.apexAmountText("percent", 1250) === "12.5" && w.apexAmountText("percent", 1205) === "12.05" && w.apexAmountText("flat", 4900) === "49.00" && w.apexAmountText("flat", 5) === "0.05", "amounts: basis points and cents are shown the way a person writes them");
  ok(w.apexAmountParse("percent", "20") === 2000 && w.apexAmountParse("percent", "12,5") === 1250 && w.apexAmountParse("percent", "12.05") === 1205 && w.apexAmountParse("percent", "100") === 10000, "amounts: 20 percent is 2000, a comma works, 100 percent is the top");
  ok(w.apexAmountParse("percent", "100.01") === null && w.apexAmountParse("percent", "abc") === null && w.apexAmountParse("percent", "") === null && w.apexAmountParse("percent", "-5") === null && w.apexAmountParse("percent", "1.234") === null, "amounts: too big, words, empty, negative and three decimals are refused");
  ok(w.apexAmountParse("flat", "49") === 4900 && w.apexAmountParse("flat", "49.5") === 4950 && w.apexAmountParse("flat", "10000") === 1000000 && w.apexAmountParse("flat", "10000.01") === null, "amounts: dollars become cents, 10,000.00 is the top");
  ok(w.apexMoney(838200) === "$8,382.00" && w.apexMoney(5) === "$0.05" && w.apexMoney(-1980) === "-$19.80" && w.apexMoney(0) === "$0.00", "money: $8,382.00 with a comma and two decimals");
}

// ---- saving ----
async function saveFlow(setupFn, kind, data, edit, lang) {
  calls.length = 0;
  const s = setup(lang || "en", setupFn);
  s.p.win.apexCommissionDraw(s.box, kind, data, s.ctx);
  const sel = find(s.p, "SELECT", "ap-comm-input")[0];
  const inputs = find(s.p, "INPUT", "ap-comm-input");
  edit({ sel, amt: inputs[0], mon: inputs[1] });
  s.p.click(lang === "pt" ? PT.save : EN.save);
  await s.p.settle();
  return { s, call: calls[0], msg: find(s.p, "DIV", "ap-comm-msg")[0].textContent };
}
{
  const r = await saveFlow(null, "partner", { id: "ap1", mode: null, value: null, months: null }, (e) => { e.sel.value = "percent"; fire(e.sel, "change"); e.amt.value = "20"; });
  ok(r.call && r.call.path === "/api/affiliates/partners/ap1/commission" && r.call.method === "PUT" && JSON.stringify(r.call.body) === '{"mode":"percent","value":2000,"months":null}', "save: a partner, percent 20, all payments: " + JSON.stringify(r.call));
  ok(r.msg === "Saved.", "save: says Saved.: " + r.msg);
}
{
  const r = await saveFlow(null, "partner", { id: "ap1", mode: null }, (e) => { e.sel.value = "flat"; fire(e.sel, "change"); e.amt.value = "49"; e.mon.value = "6"; });
  ok(JSON.stringify(r.call.body) === '{"mode":"flat","value":4900,"months":6}', "save: fixed amount 49 for 6 payments is 4900 cents and 6: " + JSON.stringify(r.call.body));
}
{
  const r = await saveFlow(null, "defaults", { mode: "percent", value: 1000, months: null, enabled: true }, (e) => { e.amt.value = "12,5"; });
  ok(r.call.path === "/api/affiliates/defaults" && JSON.stringify(r.call.body) === '{"mode":"percent","value":1250,"months":null}', "save: the default for everyone goes to the defaults route: " + JSON.stringify(r.call));
}
{
  const r = await saveFlow(null, "partner", { id: "ap1", mode: "percent", value: 2000, months: 3 }, (e) => { e.sel.value = ""; fire(e.sel, "change"); });
  ok(JSON.stringify(r.call.body) === '{"mode":null}', "save: choosing 'not set' clears the commission: " + JSON.stringify(r.call.body));
}
for (const bad of [["abc", ""], ["", ""], ["101", ""], ["20", "0"], ["20", "121"], ["20", "x"], ["20", "1.5"]]) {
  const r = await saveFlow(null, "partner", { id: "ap1", mode: "percent", value: 2000 }, (e) => { e.amt.value = bad[0]; e.mon.value = bad[1]; });
  ok(!r.call && r.msg === "Check the amount.", "save: amount '" + bad[0] + "' and payments '" + bad[1] + "' send nothing and say 'Check the amount.'");
}
{
  const r = await saveFlow(null, "partner", { id: "ap1", mode: "percent", value: 2000 }, (e) => { e.amt.value = "x"; }, "pt");
  ok(r.msg === "Confira o valor.", "save, Portuguese: 'Confira o valor.'");
}
{
  const r = await saveFlow(() => Promise.reject(new Error("HTTP 500 secret stack text")), "partner", { id: "ap1", mode: "percent", value: 2000 }, () => {});
  ok(r.msg === "It could not be saved." && r.msg.indexOf("secret") === -1, "save: a failure shows one plain line, never the server text: " + r.msg);
  const rp = await saveFlow(() => Promise.reject(new Error("x")), "partner", { id: "ap1", mode: "percent", value: 2000 }, () => {}, "pt");
  ok(rp.msg === "Não foi possível salvar.", "save, Portuguese: the failure line");
}

// ---- earned so far ----
for (const lang of ["en", "pt"]) {
  const s = setup(lang);
  s.p.win.apexCommissionDraw(s.box, "partner", {
    id: "ap1", mode: "percent", value: 2000, months: null, total_cents: 838200, by_month: [{ month: "12/2026", cents: 838200 }],
    businesses: [{ id: "c1", name: "Sparkle <b>Clean</b>", commission_cents: 838200 }, { id: "c2", name: "Second", commission_cents: null }]
  }, s.ctx);
  const text = s.p.text();
  ok(text.indexOf("$8,382.00") !== -1 && text.indexOf("12/2026: $8,382.00") !== -1, lang + ": the total and the month are shown as $8,382.00 and MM/YYYY");
  ok(text.indexOf("Sparkle <b>Clean</b>: $8,382.00") !== -1 && text.indexOf("Second: " + (lang === "en" ? "Not set" : "Não definido")) !== -1, lang + ": each business with its commission or 'not set', the name as plain text");
  ok(!/Nicole|Rafa|Alice/.test(text), lang + ": no staff name on the screen");
}

// ---- painting the slots ----
{
  const s = setup("en");
  const mk = (attr, val) => { const d = s.p.doc.createElement("div"); d.attributes[attr] = val; d.getAttribute = (k) => d.attributes[k] === undefined ? null : d.attributes[k]; s.p.doc.body.appendChild(d); return d; };
  const defSlot = mk("data-ap-comm-defaults", "1"), slot1 = mk("data-ap-comm", "ap1"), slot9 = mk("data-ap-comm", "ap9");
  const container = { querySelectorAll: (sel) => sel === "[data-ap-comm-defaults]" ? [defSlot] : [slot1, slot9] };
  const state = { commission_ready: true, enabled: true, defaults: { mode: null, value: null, months: null }, partners: [{ id: "ap1", name: "X", mode: null, businesses: [], by_month: [], total_cents: null }] };
  s.p.win.apexCommissionPaint(container, state, s.ctx);
  ok(defSlot.children.length === 1 && slot1.children.length === 1 && slot9.children.length === 0, "paint: the defaults block and the matching partner are drawn, an unknown slot stays empty");
  const s2 = setup("en");
  const d2 = s2.p.doc.createElement("div");
  s2.p.win.apexCommissionPaint({ querySelectorAll: () => [d2] }, { commission_ready: false, partners: [], defaults: {} }, s2.ctx);
  s2.p.win.apexCommissionPaint({ querySelectorAll: () => [d2] }, null, s2.ctx);
  ok(d2.children.length === 0, "paint: nothing is drawn when the columns are not there yet, or the server said no");
}

// ---- the page wiring and the rules ----
ok(/data-ap-comm-defaults/.test(page) && /data-ap-comm="/.test(page), "page: a slot for the default block and one per partner card");
ok((page.match(/apexCommissionMount\(container\);/g) || []).length === 2, "page: the block is filled after the list is drawn, with or without partners");
ok(/onBusinessSide\(\) \? apexCommissionMount|if \(!onBusinessSide\(\)\) \{ return Promise\.resolve\(\); \}/.test(block), "page: only on the Business System side");
ok(!/\b(alert|confirm|prompt)\s*\(/.test(block), "rules: no browser pop-ups in the block");
ok(!/[–—]/.test(block), "rules: no long dash in the block");
ok(!/=>|\blet\b|\bconst\b/.test(block.replace(/\/\/.*$/gm, "")), "rules: var and regular functions only");
ok(!/innerHTML/.test(block), "rules: no innerHTML in the block");
ok(!/Nicole|Rafa|Alice|Pr\. Rafa/.test(block), "rules: no staff name in the block");
ok(!/placeholder[^;]*\d/.test(block.replace(/\/\/.*$/gm, "")), "rules: no number as a hint");
console.log(fail ? "\n" + fail + " check(s) failed" : "\nall checks passed");
