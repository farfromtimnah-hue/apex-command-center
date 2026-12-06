// The screens of the access switch (run B, phase 11): the locked screen on the
// sign in page and the portal, the staff control, and the booking page. The
// REAL page scripts run on a small stand in page. Nothing is sent.
//
//   node scripts/test-access-switch-pages.mjs
import { readFileSync, existsSync } from "node:fs";
import { loadPage } from "./fixtures/mini-dom.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
const root = new URL("../", import.meta.url);
const read = (f) => existsSync(new URL(f, root)) ? readFileSync(new URL(f, root), "utf8") : "";
const shared = read("account-access.js");
const LANDING = "https://landing.example.test/start.html";
const NAMES = /Nicole|Rafa|Alice/;

console.log("--- locked screen");
const data = (screen, extra) => Object.assign({ code: "account_off", screen: screen, source: "staff", business_name: "Sunrise Builders" }, extra || {});
function show(d, lang, native, calls) {
  const sent = [];
  const p = loadPage([shared], { apexIsNative: () => native, fetch: (u, i) => { sent.push([u, JSON.parse(i.body), i.headers]); return Promise.resolve({ ok: true, json: () => Promise.resolve({ received_date: "2026-12-05", deletion_date: "2027-01-04" }) }); } });
  p.sent = sent;
  if (p.win.apexAccountOffShow) { p.handled = p.win.apexAccountOffShow(d, { lang: lang, apiBase: "https://api.test", onSignOut: () => { calls.out++; }, onLeave: () => { calls.left++; } }); }
  return p;
}
for (const lang of ["en", "pt"]) {
  const T = lang === "en"
    ? { bs: "This account is turned off. To turn it back on, contact support.", c1: "This account is turned off.", c2: "For help, contact support.", help: "Contact support", out: "Sign out", del: "Delete my account", send: "Send deletion request" }
    : { bs: "Esta conta está desativada. Para reativar, fale com o suporte.", c1: "Esta conta está desativada.", c2: "Para obter ajuda, fale com o suporte.", help: "Falar com o suporte", out: "Sair", del: "Excluir minha conta", send: "Enviar pedido de exclusão" };
  for (const native of [false, true]) {
    const where = lang + (native ? ", iPhone app" : ", web");
    const calls = { out: 0, left: 0 };
    const p = show(data("bs_off", { deletion_owner: false, delete_token: "adt_x" }), lang, native, calls);
    ok(p.handled === true && p.text().indexOf(T.bs) !== -1 && !NAMES.test(p.text()) && p.navigated.length === 0, "Business System, " + where + ": the support screen with its exact words and no name");
    ok(p.buttons().map((b) => b.textContent).join("|") === [T.help, T.out, T.del].join("|"), "Business System, " + where + ": Contact support, Sign out and the deletion request");
    if (p.handled) {
      p.click(T.help);
      ok(p.opened.length === 1 && p.opened[0].indexOf("https://wa.me/14016514117?text=") === 0 && decodeURIComponent(p.opened[0].split("text=")[1]).indexOf("Sunrise Builders") !== -1, "Business System, " + where + ": WhatsApp to technical support with the business name");
      p.click(T.del); p.click(T.send); await p.settle();
      ok(p.sent.length === 1 && p.sent[0][0] === "https://api.test/api/me/deletion-request" && p.sent[0][1].token === "adt_x" && p.sent[0][1].scope === "me" && !p.sent[0][2].Authorization && p.opened.length === 1, "Business System, " + where + ": deletion goes in the app with the token and no session, no chat");
      p.click(T.out);
      ok(calls.out === 1, "Business System, " + where + ": Sign out signs out");
    }
  }
  {
    const calls = { out: 0, left: 0 };
    const p = show(data("consulting_off", { landing_url: LANDING }), lang, false, calls);
    ok(p.navigated.join() === LANDING && calls.left === 1, "consulting, " + lang + ", web: sent to the landing address from the answer");
  }
  {
    const calls = { out: 0, left: 0 };
    const p = show(data("consulting_off", { landing_url: LANDING }), lang, true, calls);
    const words = p.text();
    ok(words.indexOf(T.c1) !== -1 && words.indexOf(T.c2) !== -1 && p.navigated.length === 0 && calls.left === 0, "consulting, " + lang + ", iPhone app: the locked screen, no navigation");
    ok(p.buttons().map((b) => b.textContent).join("|") === [T.help, T.out, T.del].join("|"), "consulting, " + lang + ", iPhone app: Contact support, Sign out and the existing delete request");
    const banned = /\b(pay|subscribe|buy|update|upgrade|website|pagar|pague|assine|assinar|assinatura|comprar|atualizar|atualize|site)\b/i;
    const hrefs = () => p.all().map((n) => (n.href || "") + " " + Object.values(n.attributes).join(" ")).join(" ");
    if (p.handled) {
      p.click(T.help);
      ok(p.opened[0].indexOf("https://wa.me/12144487559?text=") === 0, "consulting, " + lang + ", iPhone app: Contact support opens WhatsApp to the business support number");
      p.click(T.del);
      const all = p.text();
      ok(!banned.test(all) && all.indexOf("http") === -1, "consulting, " + lang + ", iPhone app: none of the barred words, also in the delete dialog");
      p.click(T.send);
      ok(p.opened.length === 2 && p.opened[1].indexOf("https://wa.me/14016514117?text=") === 0, "consulting, " + lang + ": the delete request is the existing WhatsApp one");
      const everything = p.opened.concat(p.navigated).map(decodeURIComponent).join(" ") + hrefs() + p.text();
      ok(everything.indexOf("landing.example") === -1 && everything.indexOf("start.html") === -1 && p.navigated.length === 0, "consulting, " + lang + ", iPhone app: nothing links or goes to the landing address");
    }
  }
}
{
  const p = loadPage([shared]);
  ok(!!p.win.apexAccountOffShow && p.win.apexAccountOffShow({ error: "x" }, {}) === false && p.text() === "", "any other refusal is left alone");
  ok(shared.indexOf("resonateai.online/start") === -1, "the shared script never spells the landing address");
}

console.log("--- the staff control");
const control = read("access-switch.js");
const tick = async (p) => { await p.settle(); };
const pressIn = (p, label) => { const b = inWindow(p).filter((x) => x.textContent === label)[0]; if (!b) { throw new Error("no button in the window: " + label); } b.click(); };
// The confirm button now carries the same words as the card's own button, so
// the window's buttons are looked up inside the window only.
const inWindow = (p) => p.buttons().filter((b) => { for (let n = b; n; n = n.parentNode) { if (n.id === "apxSwitch") { return true; } } return false; });
function mount(lang, state, saveFails) {
  const posts = [];
  const history = { pushed: 0, pushState: () => { history.pushed++; }, back: () => {} };
  const listeners = {};
  const p = loadPage(control ? [control] : [], { history: history, addEventListener: (t, f) => { listeners[t] = f; }, removeEventListener: () => {} });
  const card = p.doc.createElement("div"); card.hidden = true; const body = p.doc.createElement("div"); card.appendChild(body); p.doc.body.appendChild(card);
  const api = (path, opts) => {
    if (opts && opts.method === "POST") {
      posts.push(opts.body);
      if (saveFails) { return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) }); }
      state.off = opts.body.off; state.off_date = "2026-12-05"; state.off_by_role = "rafa";
    }
    if (state.forbidden) { return Promise.resolve({ ok: false, status: 403, json: () => Promise.resolve({}) }); }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(Object.assign({}, state)) });
  };
  if (p.win.apexAccessSwitchMount) { p.win.apexAccessSwitchMount({ card: card, body: body, path: "/api/clients/c1/access-switch", api: api, isEn: () => lang === "en" }); }
  Object.assign(p, { posts: posts, card: card, listeners: listeners });
  return p;
}
const base = () => ({ name: "Sunrise Builders", users_affected: 6, off: false });
for (const lang of ["en", "pt"]) {
  const T = lang === "en"
    ? { state: "Access is on.", turnOff: "Turn off access", title: "Turn off access for this account?", all: "All users on this account will no longer be able to access it: owner, partners, staff and salespeople. Users affected: 6.", cancel: "Cancel", go: "Continue", again: "Confirm once more: turn off access for Sunrise Builders now.", yes: "Turn off access", offState: "Access off since 12/05/2026, by Apex staff.", turnOn: "Turn on access", sure: "Are you sure you want to turn access back on for Sunrise Builders?", yesOn: "Turn on access", failed: "Could not save. Nothing changed." }
    : { state: "Acesso ativado.", turnOff: "Desativar o acesso", title: "Desativar o acesso desta conta?", all: "Todos os usuários desta conta não vão mais conseguir entrar: dono, sócios, equipe e vendedores. Usuários afetados: 6.", cancel: "Cancelar", go: "Continuar", again: "Confirme mais uma vez: desativar o acesso de Sunrise Builders agora.", yes: "Desativar o acesso", offState: "Acesso desativado desde 12/05/2026, pela equipe Apex.", turnOn: "Reativar o acesso", sure: "Tem certeza de que quer reativar o acesso de Sunrise Builders?", yesOn: "Reativar o acesso", failed: "Não foi possível salvar. Nada mudou." };
  const state = base();
  const p = mount(lang, state);
  await tick(p);
  ok(!p.card.hidden && p.text().indexOf(T.state) !== -1, lang + ": the card shows that access is on");
  if (!p.win.apexAccessSwitchMount) { continue; }
  p.click(T.turnOff); 
  ok(p.text().indexOf("Sunrise Builders") !== -1 && p.text().indexOf(T.title) !== -1 && p.text().indexOf(T.all) !== -1 && p.posts.length === 0, lang + ": window one names the business and says All users, with the count");
  const goAt = p.buttons().filter((b) => b.textContent === T.cancel || b.textContent === T.go).map((b) => b.textContent);
  p.click(T.go);
  const second = inWindow(p).filter((b) => b.textContent === T.cancel || b.textContent === T.yes);
  ok(p.text().indexOf(T.again) !== -1 && goAt.join("|") === T.cancel + "|" + T.go && second.map((b) => b.textContent).join("|") === T.yes + "|" + T.cancel, lang + ": window two: Cancel now sits where Continue was");
  ok(p.doc.activeElement && p.doc.activeElement.textContent === T.cancel, lang + ": Cancel is focused");
  const yes = second.filter((b) => b.textContent === T.yes)[0];
  yes.click(); p.tick(999); yes.click();
  ok(yes.disabled && p.posts.length === 0, lang + ": the confirm button stays off for one second");
  p.tick(1);
  ok(!yes.disabled, lang + ": then it works");
  p.click(T.cancel);
  ok(inWindow(p).length === 0 && p.posts.length === 0, lang + ": Cancel closes");
  p.click(T.turnOff);
  const overlay = p.doc.getElementById("apxSwitch");
  overlay.click();
  ok(!p.doc.getElementById("apxSwitch"), lang + ": tapping outside cancels");
  p.click(T.turnOff); p.click(T.go);
  if (p.listeners.popstate) { p.listeners.popstate({}); }
  ok(!p.doc.getElementById("apxSwitch") && p.posts.length === 0, lang + ": going back cancels");
  // One click or a fast double click on any single button never turns access off.
  let safe = true;
  const openers = [() => null, () => p.click(T.turnOff), () => { p.click(T.turnOff); p.click(T.go); }];
  for (const open of openers) {
    const n = (() => { open(); const k = p.buttons().length; const o = p.doc.getElementById("apxSwitch"); if (o) { o.click(); } return k; })();
    for (let i = 0; i < n; i++) {
      open(); const b = p.buttons()[i]; if (b) { b.click(); const again = p.buttons()[Math.min(i, p.buttons().length - 1)]; b.click(); if (again) { again.click(); } }
      await tick(p); if (p.posts.length) { safe = false; console.log("   posted after button " + i); }
      const o = p.doc.getElementById("apxSwitch"); if (o) { o.click(); }
    }
  }
  ok(safe && state.off === false, lang + ": one click or a fast double click on any button never turns access off");
  p.click(T.turnOff); p.click(T.go); p.tick(1000); pressIn(p, T.yes); await tick(p);
  ok(p.posts.length === 1 && p.posts[0].off === true && p.posts[0].confirm === true && !p.doc.getElementById("apxSwitch") && p.text().indexOf(T.offState) !== -1 && !NAMES.test(p.text()), lang + ": confirmed: saved with the confirm value, state shows since when, no staff name");
  p.click(T.turnOn);
  ok(p.text().indexOf(T.sure) !== -1 && p.posts.length === 1, lang + ": turning on asks once");
  pressIn(p, T.yesOn); await tick(p);
  ok(p.posts.length === 2 && p.posts[1].off === false && p.posts[1].confirm === true && p.text().indexOf(T.state) !== -1, lang + ": then turns on");
  const f = mount(lang, base(), true); await tick(f);
  f.click(T.turnOff); f.click(T.go); f.tick(1000); pressIn(f, T.yes); await tick(f);
  ok(f.text().indexOf(T.failed) !== -1 && f.text().indexOf(T.state) !== -1 && !!f.doc.getElementById("apxSwitch"), lang + ": a failed save says so in the window and leaves the switch as it was");
}
{
  const p = mount("en", Object.assign(base(), { forbidden: true })); await p.settle();
  ok(!!p.win.apexAccessSwitchMount && p.card.hidden, "anyone the server refuses sees no control");
}

console.log("--- pages");
const client = read("client.html"), portal = read("portal.html"), index = read("index.html"), book = read("book.html");
ok(/<script src="access-switch\.js\?v=\d+"><\/script>/.test(client) && client.indexOf('id="sec-accessSwitch" hidden') !== -1 && client.indexOf("apexAccessSwitchMount(") !== -1, "the staff client page carries the control, hidden until the server allows it");
ok(/"developer", "rafa", "alice"/.test(client.slice(client.indexOf("function initAccessSwitch"), client.indexOf("function initAccessSwitch") + 600)), "and draws it only for those three roles");
ok(/<script src="account-access\.js\?v=\d+"><\/script>/.test(index) && (index.match(/indexAccountOffGate/g) || []).length >= 4 && (index.match(/code === "account_off"/g) || []).length >= 2, "the sign in page shows the screen for password, passkey, Google and a stored session");
ok(portal.indexOf(".then(portalAccountOffGate)") !== -1 && portal.indexOf("return APEX_SUPPORT_PHONES.technical;") !== -1 && (portal.match(/14016514117/g) || []).length === 0, "the open portal shows it, and the support number is kept in one place");
// Billing S5: the owner of a business that billing turned off sees the billing screen. A staff off still gives no reason (the server answers as a link that cannot be used).
{
  const inv = read("invite-login.html");
  ok((inv.match(/account_off/g) || []).length === 1 && /code === "account_off" && r\.data\.screen === "billing"/.test(inv), "the invite page gives no reason, except the billing screen for the owner");
}
{
  const src = book.slice(book.indexOf("function renderUnavailable"), book.indexOf("// ---- inactive ----", book.indexOf("function renderUnavailable") + 1));
  ok(book.indexOf("if (D.unavailable) { renderUnavailable(); return; }") !== -1 && src.indexOf('T("Indispon\\u00edvel no momento.", "Not available right now.")') !== -1, "the booking page says not available");
  ok(src.indexOf('byId("hero")') !== -1 && src.indexOf('style.display = "none"') !== -1, "with no empty photo box above it (seen in a browser)");
  ok(book.indexOf("!d.active && !d.unavailable") !== -1, "and does not forget a saved booking while the business is off");
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
