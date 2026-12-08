// The fixes from the standards audit of 12/07/2026: the real page scripts on a small stand in page, and the
// parts of plain pages read from their source. Nothing is sent.
//   node scripts/test-standards-fixes.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { loadPage } from "./fixtures/mini-dom.mjs";

let fail = 0;
const ok = (c, m, x) => { console.log((c ? "PASS  " : "FAIL  ") + m + (c || x === undefined ? "" : "  :: " + String(x).slice(0, 300))); if (!c) { fail++; process.exitCode = 1; } };
const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const cut = (s, a, b) => s.slice(s.indexOf(a), s.indexOf(b, s.indexOf(a)));
const jres = (status, body) => Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) });
const field = (p, tag) => p.all().filter((n) => n.tagName === tag && p.shown(n));
const input = (n, v) => { n.value = v; (n.listeners.input || []).forEach((f) => f()); };

// ---- the phone formatter copies behave as nav.js ----
const formatters = (src, a, b, names) => { const c = { window: {}, console }; vm.createContext(c); vm.runInContext(cut(src, a, b), c); return names === "window" ? c.window.apexFormatPhoneByCountry : c.formatPhoneByCountry; };
const nav = formatters(read("nav.js"), "window.apexFormatPhoneInput = function", "// ── Public: apply the server", "window");
const appCopy = formatters(read("app-subscribe.js"), "function formatUsPhone", "// ---- a new account");
const webCopy = formatters(read("join/signup.js"), "function formatUsPhone", "/* ---- what the visit carries");
for (const [country, value] of [["1", "4075550123"], ["1", "+1 407 555 0123"], ["1", "407"], ["55", "11987654321"], ["55", "+55 11 3333 4444"], ["55", "+5"], ["55", "1"]]) {
  const out = [nav, appCopy, webCopy].map((f) => { const el = { value }; return f(el, country) + "|" + el.value; });
  ok(out[0] === out[1] && out[0] === out[2], "phone " + country + " " + value + ": the copies match nav.js", out.join("  "));
}

// ---- the app sign up: phone box and code step ----
for (const lang of ["en", "pt"]) {
  const W = lang === "en"
    ? { phone: "Your mobile phone number", send: "Send me a code", sent: "We sent a 6 digit code by text message to ***0123. It can take a minute.", confirm: "Confirm", six: "Type the 6 numbers from the message.", in: "Send a new code in 2s", again: "Send a new code", change: "Change my number" }
    : { phone: "Seu número de celular", send: "Enviar o código", sent: "Enviamos um código de 6 dígitos por mensagem de texto para ***0123. Pode levar um minuto.", confirm: "Confirmar", six: "Digite os 6 números da mensagem.", in: "Enviar um novo código em 2s", again: "Enviar um novo código", change: "Trocar o meu número" };
  const sent = [];
  const p = loadPage([read("app-subscribe.js")], { apexIsNative: () => true });
  p.win.Capacitor = { Plugins: { ApexStore: {} } };
  p.win.fetch = (u, o) => {
    if (!o) { return jres(200, { open: true, plans: [{ trade: "cleaning", interval: "month", plan_key: "c_m" }] }); }
    sent.push([u.split("/api/signup/")[1], JSON.parse(o.body)]);
    return jres(200, { token: "tok1", channel: "sms", masked_phone: "***0123", resend_in: 2 });
  };
  await p.win.apexSubscribeSignUp({ lang }); await p.settle();
  const label = p.all().find((n) => n.tagName === "LABEL" && n.textContent === W.phone);
  const inputs = field(p, "INPUT"), tel = inputs.find((n) => n.type === "tel");
  ok(label && label.getAttribute("for") === tel.id && tel.getAttribute("placeholder") === "(407) 555-0123", lang + ": the label is on the number, with an example");
  inputs[0].value = "Pat"; input(tel, "4075550123"); inputs[2].value = "Sunrise";
  ok(tel.value === "(407) 555-0123", lang + ": the number is shaped as typed", tel.value);
  p.click(W.send); await p.settle();
  const code = field(p, "INPUT")[0];
  ok(p.text().indexOf(W.sent) !== -1 && code.getAttribute("autocomplete") === "one-time-code", lang + ": the code step says where it went and takes autofill", p.text());
  code.value = "123"; p.click(W.confirm); await p.settle();
  ok(p.text().indexOf(W.six) !== -1 && sent.length === 1, lang + ": a short code is not sent");
  ok(p.buttons().some((b) => b.textContent === W.in && b.disabled), lang + ": the new code button counts down", p.text());
  p.tick(1000); p.tick(1000);
  p.click(W.again); await p.settle();
  ok(sent.length === 2 && sent[1][0] === "start" && sent[1][1].token === "tok1", lang + ": a new code is asked with the same sign up");
  p.click(W.change); await p.settle();
  ok(field(p, "INPUT").find((n) => n.type === "tel").value === "(407) 555-0123", lang + ": changing the number keeps what was typed");
}

// ---- staff screens ----
const staff = read("access-switch.js");
function staffPage(answers, extra) {
  const calls = [];
  const p = loadPage([staff], Object.assign({ MutationObserver: undefined }, extra || {}));
  const card = p.doc.createElement("div"); p.doc.body.appendChild(card);
  const body = p.doc.createElement("div"); card.appendChild(body);
  const api = (path, o) => { calls.push([path, o && o.method]); return answers[path] ? answers[path]() : jres(200, {}); };
  return { p, calls, cfg: { card, body, clientId: "c1", path: "/sw", api, isEn: () => true } };
}
{
  const s = staffPage({ "/sw": () => jres(200, { name: "S", off: true, off_date: "2026-12-05", source: "billing", offer_comp: true }), "/api/billing/admin/override": () => jres(500, {}) });
  await s.p.win.apexAccessSwitchMount(s.cfg); await s.p.settle();
  s.p.click("Give free access (comp)"); await s.p.settle();
  ok(s.p.text().indexOf("Could not save. Nothing changed.") !== -1, "Give free access: a failure is said");
}
{
  const s = staffPage({ "/api/billing/admin/needs-contact": () => jres(200, { items: [{ id: "a1", kind: "canceled", business: "B", phone: "+14075550101", created_at: "2026-12-05T18:30:00.000Z" }] }), "/api/billing/admin/contacted": () => Promise.reject(new Error("net")) });
  await s.p.win.apexNeedsContactMount(s.cfg); await s.p.settle();
  const hrefs = s.p.buttons().map((b) => b.getAttribute("href")).filter(Boolean);
  ok(hrefs.join() === "tel:+14075550101,https://wa.me/14075550101", "Needs contact: the number can be called or messaged", hrefs.join());
  ok(["Kind", "Business", "Phone", "Since"].every((w) => s.p.text().indexOf(w) !== -1), "Needs contact: every value has its label");
  s.p.click("Contacted"); await s.p.settle();
  ok(s.p.text().indexOf("Could not save. Nothing changed.") !== -1, "Contacted: a failure is said");
}
for (const works of [true, false]) {
  const PANEL = { has_billing: false, client_plan: "business_system", plans: [{ plan_key: "k", trade: "cleaning", interval: "month" }] };
  const s = staffPage({ "/api/billing/admin/client/c1": () => jres(200, PANEL), "/api/billing/admin/payment-link": () => jres(200, { url: "https://x.test/p" }) },
    { navigator: { clipboard: { writeText: () => works ? Promise.resolve() : Promise.reject(new Error("no")) } } });
  await s.p.win.apexBillingPanelMount(s.cfg); await s.p.settle();
  ok(s.p.all().some((n) => n.tagName === "LABEL" && n.textContent === "Until" && n.getAttribute("for") === "apxbUntil"), "billing override: the date has a visible label");
  field(s.p, "SELECT")[1].value = "k"; s.p.click("Create payment link"); await s.p.settle();
  s.p.click("Copy link"); await s.p.settle();
  ok(s.p.visibleButton("Copied") === works && (s.p.text().indexOf("It could not be copied.") !== -1) === !works, "copy " + (works ? "works: Copied" : "fails: it says so"), s.p.text());
}
{
  const data = { available: true, enabled: true, items: [{ client_id: "c1", closure_id: "cl", business: "Sunrise", kind: "delete", owner: { devices: 0 }, stages: [{ stage: "all", date: "2027-01-06", blocks: ["waiting_approval"], warnings: [] }] }] };
  let status = 500, release = null;
  const s = staffPage({ "/api/admin/deletions": () => jres(200, data), "/api/admin/deletions/approve": () => jres(status, {}), "/api/admin/deletions/hold": () => new Promise((r) => { release = r; }) });
  await s.p.win.apexDeletionsPanelMount(s.cfg); await s.p.settle();
  const approvals = () => s.calls.filter((c) => c[0] === "/api/admin/deletions/approve").length;
  s.p.click("Approve this deletion"); await s.p.settle();
  ok(approvals() === 0 && s.p.visibleButton("Continue"), "deletion: one tap approves nothing");
  s.p.click("Continue"); await s.p.settle();
  const yes = () => s.p.buttons().find((b) => b.className === "apxs-btn apxs-danger");
  yes().click(); await s.p.settle();
  ok(approvals() === 0 && yes().disabled, "deletion: the last button waits one second");
  s.p.tick(1000); yes().click(); yes().click(); await s.p.settle();
  ok(approvals() === 1 && s.p.text().indexOf("Could not save. Try again.") !== -1, "deletion: a double press sends once, a failure is said");
  status = 200; yes().click(); await s.p.settle();
  ok(approvals() === 2 && !s.p.doc.getElementById("apxSwitch"), "deletion: saved closes the window");
  s.p.click("Set legal hold"); const hold = s.p.buttons().find((b) => b.textContent === "Set legal hold"); hold.click(); await s.p.settle();
  ok(s.calls.filter((c) => c[0] === "/api/admin/deletions/hold").length === 1, "deletion: the links send once");
  release({ ok: true, status: 200 });
}

// ---- the owner screens ----
{
  const p = loadPage([read("account-access.js")], { apexIsNative: () => false });
  const api = (path) => path === "/api/me/closure" ? jres(200, { show: true, role: "owner", closure: { id: "x", kind: "delete", all_date: "2027-01-06", stages: [] } }) : jres(500, {});
  await p.win.apexClosureStart({ lang: "en", api }); await p.settle();
  p.click("Keep my business"); await p.settle();
  ok(p.text().indexOf("Could not save. Try again.") !== -1, "Keep my business: a failure is said");
}
{
  const p = loadPage([read("account-access.js")], { apexIsNative: () => false });
  const box = p.doc.createElement("div"); p.doc.body.appendChild(box);
  await p.win.apexEndedCard(box, { lang: "en", api: () => jres(200, { terms_url: "https://x.test/t", privacy_url: "https://x.test/p" }) }); await p.settle();
  ok(p.buttons().filter((b) => b.getAttribute("target") === "_blank").length === 2, "ended card: terms and privacy open in a new tab");
  ok(p.all().filter((n) => n.className === "apx-consent").length === 2, "ended card: the two ticks use the large box style");
}

// ---- plain pages ----
{
  const partner = read("partner.html");
  ok(partner.indexOf("pRenderProof(); pRenderInstagram(); pRenderPromos();") !== -1, "partner: the language button redraws Instagram and promo materials");
  ok(/if \(pCooldownLeft > 0 \|\| pSending\) \{ return; \}/.test(partner), "partner: Send code cannot be pressed twice");
  const box = { textContent: "", kids: [], appendChild(c) { this.kids.push(c.textContent); } };
  const c = { document: { getElementById: () => box }, el: (a, b, text) => ({ textContent: text }), t: (pt, en) => en, pCall: () => Promise.reject(new Error("net")), pNotReady: () => box.kids.push("Not available yet.") };
  vm.createContext(c);
  vm.runInContext("var pIg = null, pPromo = null;\n" + cut(partner, "function pNoConnection", "/* Proof Vault"), c);
  c.pLoadInstagram(); c.pLoadPromos();
  await new Promise((r) => setTimeout(r, 20));
  ok(box.kids.join("|") === "No connection. Try again.|No connection. Try again.", "partner: no connection is not called Not available yet", box.kids.join("|"));
  const w = { Intl }; vm.createContext(w);
  vm.runInContext(cut(read("worker/index.js"), "function affEasternDay", "async function affPeople"), w);
  ok(w.affEasternDay("2026-11-04 01:30:00") === "2026-11-03" && w.affEasternDay("2026-11-03") === "2026-11-03" && w.affEasternDay(null) === null, "partner Since: the Eastern day of a stored UTC time");
  ok(read("subscribe.html").indexOf("pay.textContent = T.opening;") !== -1 && read("join/move.js").indexOf("pay.textContent = T.opening;") !== -1, "the pay buttons say they are opening");
  ok((read("join/move.js").match(/'label', '', 'su-check'/g) || []).length === 2, "move page: ticks and radios use the sign up style");
}
for (const f of ["partner.html", "app-subscribe.js", "access-switch.js", "account-access.js", "subscribe.html"]) {
  ok(read(f) === read("www/" + f) && read(f) === read("ios/App/App/public/" + f), f + ": the www and iPhone copies match");
}
console.log(fail ? fail + " FAILED" : "All standards fix checks passed");
