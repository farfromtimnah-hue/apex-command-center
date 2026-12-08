// Affiliate "Partner area" invite: country code beside a number that formats as
// it is typed, and the answer (error or WhatsApp button) right under the button.
// The REAL panel from affiliates.html, the REAL shared formatter from nav.js and
// the REAL Worker on the in-memory schema. Also: every answer in the affiliate
// sheet sits beside its button, and a commission "Saved." survives the redraw.
// Nothing real is called or sent.
//
//   node scripts/test-affiliate-phone.mjs   (PAGE=<file> runs another copy)
import { readFileSync } from "node:fs";
import { loadPage } from "./fixtures/mini-dom.mjs";
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const root = new URL("../", import.meta.url);
const file = (f) => readFileSync(new URL(f, root), "utf8");
const page = process.env.PAGE ? readFileSync(process.env.PAGE, "utf8") : file("affiliates.html");
const nav = file("nav.js");

function cut(src, from, to) {
  const a = src.indexOf(from), b = src.indexOf(to, a);
  if (a < 0 || b < 0) { throw new Error("not found: " + from); }
  return src.slice(a, b);
}
const SRC = cut(nav, "window.apexFormatPhoneInput = function", "// ── Public: apply the server's answer") + "\n" +
  cut(page, "var REF_BASE", "function api(path, method, body)") +
  cut(page, "function fmtDate(iso)", "/* ── The list:") +
  cut(page, "function accessText(a)", "/* ── One affiliate, in a sheet") +
  cut(page, "/* ── One affiliate, in a sheet", "/* ── Proof Vault");

const w = await newBilling({ migrations: ["migrations/affiliates_core.sql", "migrations/affiliate_login.sql"] });
await w.staff();
w.d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap1', 'Carla Contadora', 'abcdefghijklmn', 'business_system')");
w.d.x("INSERT INTO clients (id, name, plan) VALUES ('c1', 'Negocio', 'business_system')");
w.d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap9', 'Outra', 'zzzzzzzzzzzzzz', 'business_system')");
w.d.x("INSERT INTO affiliate_people (id, partner_id, display_name, phone_e164, status, created_at) VALUES ('afp-9', 'ap9', 'Outra', '+14075550199', 'invited', '2026-01-01')");

function panel(lang) {
  const sent = [], scrolled = [];
  const p = loadPage([SRC + "\nwindow.accessPanel = accessPanel; window.state = state;"], {
    t: (pt, en) => (lang === "en" ? en : pt), isEn: () => lang === "en",
    api: async (path, method, body) => {
      if (method !== "POST") { return new Promise(() => {}); }  // the list refresh behind the sheet is not under test
      sent.push(body);
      const r = await w.req(method, path, body, { who: "dev" });
      if (r.status !== 200) { throw new Error(lang === "en" ? r.json.error_en : r.json.error_pt); }
      return r.json;
    },
    renderTiles: () => {}, renderList: () => {}, load: () => {}
  });
  p.win.state.data = { access_ready: true };
  const bottom = p.doc.createElement("div");
  const box = p.win.accessPanel({ id: "ap1", name: "Carla", access: null }, page.indexOf("function accessPanel(a, msg)") > 0 ? bottom : "");
  p.doc.body.appendChild(box); p.doc.body.appendChild(bottom);
  p.all().forEach((n) => { n.scrollIntoView = () => scrolled.push(n); });
  const find = (tag) => p.all().filter((n) => n.tagName === tag);
  const input = find("INPUT")[0], cc = find("SELECT")[0];
  const type = (s) => { input.value = ""; for (const ch of s) { input.value += ch; if (input.oninput) { input.oninput(); } } };
  const go = async () => { p.click(lang === "en" ? "Make the invite" : "Criar convite"); for (let i = 0; i < 200; i++) { await p.settle(); if (!find("BUTTON")[0].disabled) { break; } } };
  // The answer must be the very next line after the row that holds the button.
  const answer = () => { const row = find("BUTTON")[0].parentNode; const n = row.parentNode.children[row.parentNode.children.indexOf(row) + 1]; return n && n.className.indexOf("form-status") === 0 ? n : null; };
  return { p, input, cc, type, go, sent, answer };
}

{
  const s = panel("en");
  check("country: a separate control, +1 first and chosen, +55 offered", !!s.cc && s.cc.value === "1" && s.cc.children.map((o) => o.value).join() === "1,55");
  if (!s.cc) { s.cc = { value: "1" }; }
  s.type("4015550123");
  check("format: +1 formats as typed", s.input.value === "(401) 555-0123", s.input.value);
  s.cc.value = "55"; s.cc.onchange && s.cc.onchange(); s.type("11987654321");
  check("format: +55 formats as typed", s.input.value === "(11) 98765-4321", s.input.value);
  s.cc.value = "1"; s.cc.onchange && s.cc.onchange(); s.type("40155");
  await s.go();
  const a = s.answer();
  check("short number: says so right under the button, nothing sent", !!a && /not complete/.test(a.textContent) && /is-error/.test(a.className) && s.sent.length === 0, a && a.textContent);
}
for (const lang of ["en", "pt"]) {
  const s = panel(lang);
  s.type("4075550199"); await s.go();
  const a = s.answer();
  check(lang + " refused number (another affiliate): reason right under the button", !!a && /(another affiliate|outro afiliado)/.test(a.textContent) && /is-error/.test(a.className), a && a.textContent);
  check(lang + " refused number: no WhatsApp button", !s.p.visibleButton(lang === "en" ? "Send on WhatsApp" : "Enviar no WhatsApp"));
}
for (const [cc, typed, digits] of [["1", "4075550201", "14075550201"], ["55", "11987654321", "5511987654321"]]) {
  const s = panel("en");
  if (s.cc) { s.cc.value = cc; s.cc.onchange(); }
  s.type(typed); await s.go();
  check("+" + cc + " invite: sent with the country code", s.sent[0] && s.sent[0].phone === "+" + digits, JSON.stringify(s.sent[0]));
  const wa = s.p.buttons().filter((n) => n.textContent === "Send on WhatsApp")[0];
  check("+" + cc + " invite: the WhatsApp button appears with the number", !!wa && wa.href.indexOf("https://wa.me/" + digits + "?text=") === 0, wa && wa.href);
  check("+" + cc + " invite: says Invite made under the button", !!s.answer() && /Invite made/.test(s.answer().textContent));
}
// ---- the whole sheet: Save, Copy link and commission ----
{
  const calls = [], scrolled = [], bodies = [];
  const partner = { id: "ap1", commission_mode: "percent", commission_value: 2000, commission_months: null, by_month: [] };
  let p;
  p = loadPage([SRC + "\nwindow.state = state; window.renderAffiliate = renderAffiliate; window.renderDefaults = renderDefaults;"], {
    t: (pt, en) => en, isEn: () => true, navigator: {}, console: { error: () => {} },
    api: async (path, method, body) => {
      calls.push((method || "GET") + " " + path);
      if (body) { bodies.push(body); }
      return method ? {} : { commission_ready: true, enabled: true, partners: [partner], defaults: { mode: "percent", value: 1000, months: null } };
    },
    load: async () => { p.win.renderAffiliate(); }, openModal: () => {}, closeModal: () => {}, renderTiles: () => {}, renderList: () => {}
  });
  const proto = Object.getPrototypeOf(p.doc.body);
  proto.querySelector = function (tag) { return this.children.filter((c) => c.tagName === tag.toUpperCase())[0] || null; };
  proto.scrollIntoView = function () { scrolled.push(this); };
  for (const id of ["affTitle", "affBody", "defaultsBox", "modalAffiliate"]) { const n = p.doc.createElement("div"); n.id = id; p.doc.body.appendChild(n); }
  const S = p.win.state;
  S.data = { access_ready: true, affiliates: [{ id: "ap1", name: "Carla", referral_slug: "abcdefghijklmn", access: null }] };
  S.comm = { commission_ready: true, partners: [partner], defaults: { mode: "percent", value: 1000, months: null } };
  S.open = "ap1"; p.win.renderAffiliate();
  // The status line that follows a button (or the row holding it).
  const after = (label) => {
    let n = p.all().filter((x) => x.tagName === "BUTTON" && x.textContent === label)[0];
    if (n.parentNode.className === "ap-actions") { n = n.parentNode; }
    const next = n.parentNode.children[n.parentNode.children.indexOf(n) + 1];
    return next && next.className.indexOf("form-status") === 0 ? next.textContent : null;
  };
  p.click("Copy link"); await p.settle();
  check("copy link: the answer is under that button", after("Copy link") === "It could not be copied.", String(after("Copy link")));
  p.click("Save"); await p.settle();
  check("save: Saved. is under Save after the redraw", after("Save") === "Saved.", String(after("Save")));
  check("save: and is brought into view", scrolled.some((n) => n.textContent === "Saved."));
  const typed = p.all().filter((n) => n.tagName === "INPUT")[0]; typed.value = "Not saved yet";
  p.click("Save commission"); await p.settle();
  check("commission: Saved. is still under the button after the numbers are read again", after("Save commission") === "Saved.", String(after("Save commission")));
  check("commission: typing in Details is not thrown away", p.all().indexOf(typed) !== -1 && typed.value === "Not saved yet");
  // ---- how often ----
  const often = () => p.all().filter((n) => n.tagName === "SELECT" && n.children.some((o) => o.value === "once"))[0];
  const labels = () => p.all().filter((n) => n.tagName === "OPTION").map((o) => o.textContent);
  check("how often: the three choices, and no 'per payment' in the type", !!often() && often().children.map((o) => o.textContent).join("|") === "One time|Every payment|A set number of payments" && !labels().some((x) => /per payment|of each payment/.test(x)), labels().join("|"));
  const draw = (months, mode) => { S.comm.partners = [Object.assign({}, partner, { commission_mode: mode, commission_months: months })]; p.win.renderAffiliate(); return often(); };
  const numberShown = () => { const l = p.all().filter((n) => n.tagName === "LABEL" && n.textContent === "Number of payments")[0]; return !!l && p.shown(l); };
  check("how often: One time when nothing is set", draw(null, null).value === "once");
  check("how often: stored empty is Every payment, 1 is One time", draw(null, "flat").value === "every" && draw(1, "flat").value === "once");
  check("how often: a stored 6 shows the number box", draw(6, "flat").value === "number" && numberShown());
  draw(1, "flat");
  for (const [choice, typed, want] of [["once", "", 1], ["every", "", null], ["number", "3", 3]]) {
    const o = draw(1, "flat"); o.value = choice; (o.listeners.change || []).forEach((f) => f());
    check("how often " + choice + ": the number box shows only for a set number", numberShown() === (choice === "number"));
    const boxes = p.all().filter((n) => n.tagName === "INPUT" && n.attributes.inputmode === "numeric");
    boxes[0].value = typed; bodies.length = 0; p.click("Save commission"); await p.settle();
    check("how often " + choice + ": sends months " + want, bodies[0] && bodies[0].months === want, JSON.stringify(bodies[0]));
  }
  p.doc.getElementById("affBody").textContent = "";
  p.win.renderDefaults(); p.click("Save commission"); await p.settle();
  check("default commission: Saved. stays", after("Save commission") === "Saved.", String(after("Save commission")));
}
// ---- add affiliate: with a number the invite is made in the same pop up ----
{
  const ADD = SRC + cut(page, "/* ── Add ─", "/* ── Loading ─");
  for (const [lang, cc, typed] of [["en", "1", ""], ["en", "1", "40155"], ["en", "1", "4075550301"], ["pt", "55", "11987650000"], ["en", "1", "4075550199"], ["pt", "1", "4075550199"]]) {
    const en = lang === "en", calls = [];
    const count = () => w.d.q("SELECT COUNT(*) AS n FROM apex_partners")[0].n;
    const p = loadPage([ADD + "\nwindow.state = state; window.openAddAffiliate = openAddAffiliate; window.addAffiliate = addAffiliate;"], {
      t: (pt, e) => (en ? e : pt), isEn: () => en, Array: Array,
      api: async (path, method, body) => {
        calls.push((method || "GET") + " " + path.replace(/partners\/[^/]+\//, "partners/ID/"));
        const r = await w.req(method, path, body, { who: "dev" });
        if (r.status !== 200 && r.status !== 201) { throw new Error(en ? r.json.error_en : r.json.error_pt); }
        return r.json;
      },
      load: async () => {}, loadCommission: async () => {}, fillStatusSelect: (sel, v) => { sel.value = v; }
    });
    const make = (tag, id, parent) => { const n = p.doc.createElement(tag); n.id = id; (parent || p.doc.body).appendChild(n); return n; };
    for (const id of ["nName", "nContact", "nType", "nStatus", "nPhone", "nComm", "nMsg", "nOut", "modalAddAffiliate"]) { make(/^n(Name|Contact|Type)$/.test(id) ? "input" : "div", id); }
    const btn = make("button", "nSave"); make("span", "", btn); make("span", "", btn);
    p.doc.querySelectorAll = () => [];
    p.win.state.data = { access_ready: true }; p.win.state.comm = { commission_ready: false };
    p.win.openAddAffiliate();
    const pop = p.doc.getElementById("modalAddAffiliate"); pop.hidden = false;
    const input = p.all().filter((n) => n.tagName === "INPUT" && n.type === "tel")[0], sel = p.all().filter((n) => n.tagName === "SELECT")[0];
    sel.value = cc; sel.onchange(); input.value = typed;
    p.doc.getElementById("nName").value = "Novo " + lang + typed;
    const before = count(), msg = p.doc.getElementById("nMsg");
    const press = async () => { p.win.addAffiliate(); for (let i = 0; i < 30; i++) { await p.settle(); } };
    await press();
    const tag = "add " + lang + " +" + cc + " " + (typed || "(no number)") + ": ";
    const wa = p.buttons().filter((n) => n.tagName === "A")[0];
    if (!typed) {
      check(tag + "saves and opens the record as before, no invite asked", count() === before + 1 && !!p.win.state.open && pop.hidden && !calls.some((c) => /access/.test(c)), calls.join());
    } else if (typed === "40155") {
      check(tag + "says the number is not complete and saves nothing", count() === before && calls.length === 0 && /not complete/.test(msg.textContent), msg.textContent);
    } else if (typed === "4075550199") {
      check(tag + "number of another affiliate: saved, said plainly, pop up stays", count() === before + 1 && !pop.hidden && msg.textContent.indexOf(en ? "The affiliate is saved. The invite was not made. This number already belongs" : "O afiliado foi salvo. O convite não foi criado. Este número") === 0 && !wa, msg.textContent);
      check(tag + "the button now only makes the invite", btn.children[en ? 1 : 0].textContent === (en ? "Make the invite" : "Criar convite") && !btn.disabled);
      await press();
      input.value = en ? "4075550302" : "4075550303";
      await press();
      check(tag + "retry never adds a second affiliate, then shows WhatsApp", count() === before + 1 && calls.filter((c) => c === "POST /api/apex-partners").length === 1 && p.buttons().some((n) => n.tagName === "A") && btn.hidden, calls.join());
    } else {
      check(tag + "saved and invited in one press", count() === before + 1 && !pop.hidden && !!wa && wa.href.indexOf("https://wa.me/" + cc + typed + "?text=") === 0 && btn.hidden, msg.textContent);
      check(tag + "Copy invite and the 72 hours line are there", p.visibleButton(en ? "Copy invite" : "Copiar convite") && /72/.test(msg.textContent));
    }
  }
}
check("page: nothing in the affiliate sheet writes its answer to the bottom of the sheet", !/wrap\.appendChild\(msg\)/.test(page));
for (const f of ["www/affiliates.html", "ios/App/App/public/affiliates.html"]) {
  check("copy in step: " + f, file(f) === file("affiliates.html"));
}
