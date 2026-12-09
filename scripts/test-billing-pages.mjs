// Billing screens, phase S4: the owner billing card (account-access.js), the staff Needs contact
// list and billing panel (access-switch.js), and the wiring in the pages. The REAL page scripts
// run on a small stand in page. Nothing is sent.
//   node scripts/test-billing-pages.mjs
import { readFileSync } from "node:fs";
import { loadPage } from "./fixtures/mini-dom.mjs";

let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) { fail++; process.exitCode = 1; } };
const root = new URL("../", import.meta.url);
const read = (f) => readFileSync(new URL(f, root), "utf8");
const shared = read("account-access.js"), staff = read("access-switch.js");
const NAMES = /Nicole|Rafa|Alice/;
const DASH = /[–—]/;

const jres = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
const STATUS = { has_billing: true, source: "stripe", plan_key: "cleaning_month", trade: "cleaning", interval: "month", status: "active", period_end: "2026-12-30T17:00:00.000Z", cancel_at: null, can_manage: true };

function card(status, lang, native, answers) {
  const calls = [];
  const p = loadPage([shared], { apexIsNative: () => native });
  const box = p.doc.createElement("div"); box.hidden = true; p.doc.body.appendChild(box);
  const api = (path, o) => { calls.push([path, o && o.method]); return answers && answers[path] ? answers[path]() : jres(200, status); };
  const done = p.win.apexBillingCard(box, { lang, native, api });
  return { p, box, calls, done };
}

for (const lang of ["en", "pt"]) {
  const T = lang === "en"
    ? { manage: "Manage billing", cancel: "Cancel subscription", plan: "Plan: Cleaning, monthly", status: "Status: Active", renews: "Renews on 12/30/2026" }
    : { manage: "Gerenciar faturamento", cancel: "Cancelar assinatura", plan: "Plano: Limpeza, mensal", status: "Situação: Ativa", renews: "Renova em 12/30/2026" };
  const c = card(STATUS, lang, false);
  await c.done; await c.p.settle();
  const text = c.p.text();
  ok(text.indexOf(T.plan) !== -1 && text.indexOf(T.status) !== -1 && text.indexOf(T.renews) !== -1, "web, " + lang + ": plan, status and the renewal date (MM/DD/YYYY): " + text);
  ok(c.p.buttons().map((b) => b.textContent).join("|") === [T.manage, T.cancel].join("|"), "web, " + lang + ": Manage billing and Cancel subscription, in that order");
  ok(!NAMES.test(text) && !DASH.test(text), "web, " + lang + ": no staff name, no long dash");
  c.p.click(T.manage); await c.p.settle();
  ok(c.calls.some((x) => x[0] === "/api/billing/portal" && x[1] === "POST"), "web, " + lang + ": Manage billing asks the portal route");
}
{
  const c = card(STATUS, "en", true);
  const r = await c.done;
  ok(r === false && c.calls.length === 0 && c.p.buttons().length === 0 && c.box.hidden === true, "iPhone app: nothing is asked and no billing button or address is drawn");
  const pt = card(STATUS, "pt", true); await pt.done;
  ok(pt.calls.length === 0 && pt.p.buttons().length === 0, "iPhone app, Portuguese: the same");
}
{
  const c = card({ has_billing: false }, "en", false); await c.done;
  ok(c.box.hidden === true && c.p.buttons().length === 0, "a business with no billing row sees no card");
  const a = card(Object.assign({}, STATUS, { source: "apple", can_manage: false }), "en", false); await a.done;
  ok(a.box.hidden === true && a.p.buttons().length === 0, "an Apple source is not managed on the web, no card");
  const h = card(STATUS, "en", false, { "/api/billing/status": () => jres(403, { error: "Forbidden" }) }); await h.done;
  ok(h.box.hidden === true && h.p.buttons().length === 0, "a refusal draws nothing");
}
{
  const sched = Object.assign({}, STATUS, { cancel_at: "2026-12-30T17:00:00.000Z" });
  const c = card(sched, "en", false); await c.done;
  ok(c.p.text().indexOf("Your subscription ends on 12/30/2026. You keep access until then.") !== -1 && c.p.text().indexOf("Renews on") === -1, "a scheduled cancel is stated with its date");
  const pt = card(sched, "pt", false); await pt.done;
  ok(pt.p.text().indexOf("Sua assinatura termina em 12/30/2026. Você mantém o acesso até lá.") !== -1, "a scheduled cancel, Portuguese");
}
{
  const c = card(STATUS, "en", false, { "/api/billing/cancel": () => jres(200, { ok: true, url: "https://billing.stripe.test/p/s1" }) });
  await c.done; c.p.click("Cancel subscription"); await c.p.settle();
  ok(c.calls.some((x) => x[0] === "/api/billing/cancel" && x[1] === "POST") && c.p.navigated.join() === "https://billing.stripe.test/p/s1", "Cancel subscription goes to the address the server returned");
  const bad = card(STATUS, "en", false, { "/api/billing/cancel": () => jres(200, { ok: true, url: "http://evil.test/x" }) });
  await bad.done; bad.p.click("Cancel subscription"); await bad.p.settle();
  ok(bad.p.navigated.length === 0 && bad.p.text().indexOf("Could not open the page. Try again.") !== -1, "an address that is not https is never opened");
  const al = card(STATUS, "pt", false, { "/api/billing/cancel": () => jres(200, { ok: true, already_scheduled: true, cancel_at: "2026-12-30T17:00:00.000Z" }) });
  await al.done; al.p.click("Cancelar assinatura"); await al.p.settle();
  ok(al.p.text().indexOf("Seu cancelamento já está agendado. Seu acesso continua até 12/30/2026.") !== -1 && al.p.navigated.length === 0, "an already scheduled cancel says so");
  const fb = card(STATUS, "en", false, { "/api/billing/cancel": () => jres(200, { ok: false, fallback: true, login_link: "https://billing.stripe.test/login", support: "support@example.test" }) });
  await fb.done; fb.p.click("Cancel subscription"); await fb.p.settle();
  const t = fb.p.text();
  ok(t.indexOf("We could not open the page. Use this link:") !== -1 && t.indexOf("Or write to support@example.test.") !== -1 && fb.p.buttons().some((b) => b.getAttribute("href") === "https://billing.stripe.test/login"), "the fallback shows the login link and the support address");
  const net = card(STATUS, "pt", false, { "/api/billing/portal": () => Promise.reject(new Error("net")) });
  await net.done; net.p.click("Gerenciar faturamento"); await net.p.settle();
  ok(net.p.text().indexOf("Não foi possível abrir a página. Tente novamente.") !== -1, "a network failure shows a plain sentence");
}

// ---- staff: Needs contact and the panel ----
function staffPage(lang, answers) {
  const calls = [];
  const p = loadPage([staff], { MutationObserver: undefined });
  const card = p.doc.createElement("div"); card.hidden = true; p.doc.body.appendChild(card);
  const body = p.doc.createElement("div"); card.appendChild(body);
  const api = (path, o) => { calls.push([path, o && o.method, o && o.body]); const a = answers[path]; return a ? a(o) : jres(200, {}); };
  return { p, card, body, calls, api, isEn: () => lang === "en" };
}
for (const lang of ["en", "pt"]) {
  const items = [
    { id: "a1", kind: "payment_failed", business: "Sunrise Builders", phone: "+14075550101", created_at: "2026-12-05T18:30:00.000Z", contacted_at: null, contacted_by_role: null },
    { id: "a2", kind: "canceled", business: "Beta Co", phone: "+5511987654321", created_at: "2026-12-04T15:00:00.000Z", contacted_at: "2026-12-05T13:00:00.000Z", contacted_by_role: "rafa" }
  ];
  const s = staffPage(lang, { "/api/billing/admin/needs-contact": () => jres(200, { items }), "/api/billing/admin/contacted": () => jres(200, { ok: true }) });
  await s.p.win.apexNeedsContactMount({ card: s.card, body: s.body, api: s.api, isEn: s.isEn }); await s.p.settle();
  const text = s.p.text();
  const want = lang === "en"
    ? ["Payment failed", "Sunrise Builders", "+1 (407) 555-0101", "12/05/2026 1:30 PM", "Canceled", "+55 (11) 98765-4321", "12/05/2026 8:00 AM (rafa)"]
    : ["Pagamento falhou", "Sunrise Builders", "+1 (407) 555-0101", "12/05/2026 1:30 PM", "Cancelada", "+55 (11) 98765-4321", "12/05/2026 8:00 AM (rafa)"];
  ok(s.card.hidden === false && want.every((w) => text.indexOf(w) !== -1), "Needs contact, " + lang + ": kind, business, phone, since (12 hour) and who contacted: " + text);
  ok(!DASH.test(text), "Needs contact, " + lang + ": no long dash");
  const label = lang === "en" ? "Contacted" : "Contatado";
  ok(s.p.buttons().filter((b) => b.textContent === label).length === 1, "Needs contact, " + lang + ": one Contacted button, only for the one not yet contacted");
  s.p.click(label); await s.p.settle();
  ok(s.calls.some((c) => c[0] === "/api/billing/admin/contacted" && c[1] === "POST" && c[2].id === "a1"), "Needs contact, " + lang + ": the button posts only the row id");
}
{
  const s = staffPage("en", { "/api/billing/admin/needs-contact": () => jres(403, { error: "Forbidden" }) });
  await s.p.win.apexNeedsContactMount({ card: s.card, body: s.body, api: s.api, isEn: s.isEn }); await s.p.settle();
  ok(s.card.hidden === true, "Needs contact: a refusal hides the card");
  const e = staffPage("en", { "/api/billing/admin/needs-contact": () => jres(200, { items: [] }) });
  await e.p.win.apexNeedsContactMount({ card: e.card, body: e.body, api: e.api, isEn: e.isEn }); await e.p.settle();
  ok(e.p.text().indexOf("Nobody needs contact.") !== -1, "Needs contact: an empty list says so");
}
{
  const PANEL = { has_billing: true, client_plan: "business_system", access_off: false, plans: [{ plan_key: "cleaning_month", trade: "cleaning", size: 10, interval: "month" }],
    source: "stripe", status: "past_due", plan_key: "cleaning_month", trade: "cleaning", interval: "month", current_period_end: "2026-12-30T17:00:00.000Z", cancel_at: null,
    past_due_since: "2026-12-05T05:00:00.000Z", ended_at: null, override: "comp", override_until: "2026-12-31T23:59:59.000Z", override_note: "Friend", override_by_role: "rafa" };
  const s = staffPage("en", { "/api/billing/admin/client/c1": () => jres(200, PANEL), "/api/billing/admin/override": () => jres(200, { ok: true }), "/api/billing/admin/payment-link": () => jres(200, { url: "https://checkout.stripe.test/c/x" }) });
  await s.p.win.apexBillingPanelMount({ card: s.card, body: s.body, clientId: "c1", api: s.api, isEn: s.isEn }); await s.p.settle();
  const t = s.p.text();
  ok(["Stripe", "Payment problem", "Cleaning, monthly", "12/30/2026", "12/05/2026"].every((w) => t.indexOf(w) !== -1), "billing panel: source, status, plan and the dates (MM/DD/YYYY): " + t);
  ok(t.indexOf("Access override") !== -1 && t.indexOf("Set by") !== -1, "billing panel: the override with who set it");
  s.p.click("Save"); await s.p.settle();
  const post = s.calls.filter((c) => c[0] === "/api/billing/admin/override")[0];
  ok(post && post[2].client_id === "c1" && post[2].override === "comp" && post[2].until === "2026-12-31" && post[2].note === "Friend", "billing panel: Save sends the client, the override, the date and the note");
  ok(t.indexOf("Payment link") === -1, "billing panel: no payment link action while a live subscription exists");
  const none = Object.assign({}, PANEL, { has_billing: false, override: null, override_until: null, override_note: null, override_by_role: null });
  const n = staffPage("pt", { "/api/billing/admin/client/c1": () => jres(200, none), "/api/billing/admin/payment-link": () => jres(200, { url: "https://checkout.stripe.test/c/x" }) });
  await n.p.win.apexBillingPanelMount({ card: n.card, body: n.body, clientId: "c1", api: n.api, isEn: n.isEn }); await n.p.settle();
  ok(n.p.text().indexOf("Esta empresa não tem registro de faturamento.") !== -1 && n.p.text().indexOf("Link de pagamento") !== -1, "billing panel, Portuguese: no billing record, and the payment link action");
}

// ---- the pages ----
for (const dir of ["", "ios/App/App/public/"]) {
  const portal = read(dir + "portal.html"), client = read(dir + "client.html"), clients = read(dir + "clients.html");
  ok(/billingCardStart\(\);/.test(portal) && /portalLoginRole !== "client"/.test(portal) && /!box \|\| !asOwner \|\|/.test(portal) && /var asOwner = !PREVIEW_AS \|\| window\.PORTAL_PREVIEW_BILLING === true;/.test(portal) && /apexIsNative/.test(portal.slice(portal.indexOf("function billingCardStart"), portal.indexOf("function billingCardStart") + 1400)), (dir || "root") + ": portal draws the card only for the owner, in a preview only for the sandbox test client, with the iPhone flag passed");
  ok(client.indexOf('id="billingPanelWrap"') !== -1 && client.indexOf("initBillingPanel();") !== -1 && client.indexOf("access-switch.js") !== -1, (dir || "root") + ": client.html has the billing panel");
  ok(clients.indexOf('id="needsContactCard"') !== -1 && clients.indexOf("loadNeedsContact();") !== -1 && clients.indexOf("access-switch.js") !== -1 && /onBusinessSide\(\)\) \{ return; \}/.test(clients), (dir || "root") + ": clients.html has the Needs contact list, Business System side only");
}
for (const f of ["account-access.js", "access-switch.js", "portal.html", "client.html", "clients.html"]) {
  ok(read(f) === read("ios/App/App/public/" + f), "iOS copy of " + f + " matches root");
}

// ---- S5: the billing screen of the access switch ----
const BANNED = /\b(pay|subscribe|buy|update|upgrade|website|pagar|pague|assine|assinar|assinatura|comprar|atualizar|atualize|site)\b/i;
function lockedScreen(data, lang, native, answers) {
  const sent = [];
  const calls = { out: 0 };
  const p = loadPage([shared], { apexIsNative: () => native, fetch: (u, i) => { const route = u.split("/api/billing/locked/")[1]; sent.push([u, i && i.body ? JSON.parse(i.body) : null, i && i.headers]); const a = answers && answers[route]; return a ? a() : jres(200, {}); } });
  const handled = p.win.apexAccountOffShow(Object.assign({ code: "account_off", screen: "billing", source: "billing", business_name: "Sunrise Builders", billing_kind: "payment", billing_owner: true, billing_token: "bil_" + "a".repeat(64), delete_token: "adt_x", deletion_owner: true }, data || {}), { lang, apiBase: "https://api.test", onSignOut: () => { calls.out++; } });
  return { p, sent, calls, handled };
}
for (const lang of ["en", "pt"]) {
  const T = lang === "en"
    ? { title: "Couldn't process your last payment", sentence: "Your account is on hold because of a problem with your last payment.", pay: "Pay now", update: "Update payment method", help: "Contact support", out: "Sign out", del: "Delete my account", received: "Payment received. Please sign in again.", check: "Check again", ended: "Your subscription ended.", locked: "This account is locked. Contact the account owner.", native: "There is a billing problem on this account. For help, contact support." }
    : { title: "Não foi possível processar seu último pagamento", sentence: "Sua conta está suspensa por causa de um problema de pagamento.", pay: "Pagar agora", update: "Atualizar forma de pagamento", help: "Falar com o suporte", out: "Sair", del: "Excluir minha conta", received: "Pagamento recebido. Entre novamente.", check: "Verificar novamente", ended: "A sua assinatura terminou.", locked: "Esta conta está bloqueada. Fale com o dono da conta.", native: "Há um problema de cobrança nesta conta. Para obter ajuda, fale com o suporte." };
  // The web owner.
  const o = lockedScreen({}, lang, false, { invoice: () => jres(200, { url: "https://invoice.stripe.test/i/1" }), card: () => jres(200, { url: "https://billing.stripe.test/p/1" }), status: () => jres(200, { on: false, kind: "payment" }) });
  ok(o.handled === true && o.p.text().indexOf(T.title) !== -1 && o.p.text().indexOf(T.sentence) !== -1, "billing screen, web owner, " + lang + ": the exact title and sentence");
  ok(o.p.buttons().map((b) => b.textContent).join("|") === [T.pay, T.update, T.help, T.out, T.del].join("|"), "billing screen, web owner, " + lang + ": Pay now, Update payment method, Contact support, Sign out, Delete my account (Check again not yet): " + o.p.buttons().map((b) => b.textContent).join("|"));
  ok(!NAMES.test(o.p.text()) && !DASH.test(o.p.text()), "billing screen, " + lang + ": no staff name, no long dash");
  o.p.click(T.pay); await o.p.settle();
  ok(o.sent.length === 1 && o.sent[0][0] === "https://api.test/api/billing/locked/invoice" && o.sent[0][1].token === "bil_" + "a".repeat(64) && !o.sent[0][2].Authorization && o.p.navigated.join() === "https://invoice.stripe.test/i/1", "billing screen, " + lang + ": Pay now fetches the invoice address at the click, sends the token and no Authorization header, then opens it");
  ok(o.p.visibleButton(T.check), "billing screen, " + lang + ": Check again appears after Pay now");
  o.p.click(T.update); await o.p.settle();
  ok(o.sent[1][0].endsWith("/card") && o.p.navigated[1] === "https://billing.stripe.test/p/1", "billing screen, " + lang + ": Update payment method opens the card page");
  o.p.click(T.check); await o.p.settle();
  ok(o.p.text().indexOf(T.received) === -1 && o.sent[2][0].endsWith("/status"), "billing screen, " + lang + ": Check again asks the status, and says nothing is confirmed while still locked");
  const paid = lockedScreen({}, lang, false, { invoice: () => jres(200, { url: "https://invoice.stripe.test/i/1" }), status: () => jres(200, { on: true }) });
  paid.p.click(T.pay); await paid.p.settle(); paid.p.click(T.check); await paid.p.settle();
  ok(paid.p.text().indexOf(T.received) !== -1 && paid.p.visibleButton(T.out) && !paid.p.visibleButton(T.pay), "billing screen, " + lang + ": once paid it says " + T.received);
  paid.p.click(T.out); ok(paid.calls.out === 1, "billing screen, " + lang + ": Sign out signs out");
  const bad = lockedScreen({}, lang, false, { invoice: () => jres(200, { url: "http://not-https.test/x" }) });
  bad.p.click(T.pay); await bad.p.settle();
  ok(bad.p.navigated.length === 0, "billing screen, " + lang + ": an address that is not https is never opened");
  const none = lockedScreen({ billing_token: undefined }, lang, false);
  ok(none.p.buttons().map((b) => b.textContent).join("|") === [T.help, T.out, T.del].join("|") && none.p.text().indexOf(T.title) !== -1, "billing screen, " + lang + ": with no token the owner has no Pay now and no Update payment method");
  const ended = lockedScreen({ billing_kind: "ended" }, lang, false);
  ok(ended.p.text().indexOf(T.ended) !== -1 && ended.p.text().indexOf(T.sentence) === -1 && ended.p.buttons().map((b) => b.textContent).join("|") === [T.help, T.out, T.del].join("|"), "billing screen, " + lang + ": a canceled subscription says it ended, with Contact support, Sign out, Delete my account");
  const other = lockedScreen({ billing_owner: false, billing_token: undefined }, lang, false);
  ok(other.p.text().indexOf(T.locked) !== -1 && other.p.buttons().map((b) => b.textContent).join("|") === T.out, "billing screen, " + lang + ": not the owner: locked, ask the owner, Sign out only");
  const nat = lockedScreen({}, lang, true);
  ok(nat.p.text().indexOf(T.native) !== -1 && nat.p.buttons().map((b) => b.textContent).join("|") === [T.help, T.out, T.del].join("|"), "billing screen, iPhone app, " + lang + ": one sentence, Contact support, Sign out, Delete my account");
  const hrefs = nat.p.all().map((n) => (n.href || "") + " " + Object.values(n.attributes).join(" ")).join(" ");
  ok(!BANNED.test(nat.p.text()) && !/https?:/.test(hrefs) && !/https?:/.test(nat.p.text()), "billing screen, iPhone app, " + lang + ": no link, no web address, no pay or subscribe words");
  const natO = lockedScreen({ billing_owner: false }, lang, true);
  ok(natO.p.text().indexOf(T.native) !== -1, "billing screen, iPhone app, " + lang + ": the same for every role");
  nat.p.click(T.help);
  ok(nat.p.opened.length === 1 && nat.p.opened[0].indexOf("https://wa.me/14016514117?text=") === 0 && decodeURIComponent(nat.p.opened[0].split("text=")[1]).indexOf("Sunrise Builders") !== -1, "billing screen, " + lang + ": Contact support uses the same number as the shut off screen");
}
for (const dir of ["", "ios/App/App/public/"]) {
  const inv = read(dir + "invite-login.html");
  ok(inv.indexOf('<script src="account-access.js') !== -1 && /code === "account_off" && r\.data\.screen === "billing" && window\.apexAccountOffShow/.test(inv), (dir || "root") + ": invite-login.html loads account-access.js and shows the billing screen");
}
// The staff control: the source, Keep access off, and the comp offer.
{
  const view = (o) => Object.assign({ name: "Sunrise Builders", side: "business_system", users_affected: 4, off: true, off_date: "2026-12-05", source: "billing", billing_status: "unpaid", offer_keep_off: true, offer_comp: false }, o || {});
  for (const lang of ["en", "pt"]) {
    const L = lang === "en"
      ? { src: "Source: billing", off: "Access off since 12/05/2026, by billing.", on: "Turn on access", keep: "Keep access off", comp: "Give free access (comp)" }
      : { src: "Origem: faturamento", off: "Acesso desativado desde 12/05/2026, pelo faturamento.", on: "Reativar o acesso", keep: "Manter o acesso desativado", comp: "Dar acesso grátis (cortesia)" };
    const run = async (v) => {
      const calls = [];
      const p = loadPage([staff], {});
      const card = p.doc.createElement("div"); card.hidden = true; p.doc.body.appendChild(card);
      const body = p.doc.createElement("div"); card.appendChild(body);
      const api = (path, o) => { calls.push([path, o && o.method, o && o.body]); return jres(200, path.indexOf("access-switch") !== -1 && o && o.body && o.body.off === true ? Object.assign({}, v, { source: "staff" }) : v); };
      await p.win.apexAccessSwitchMount({ card, body, path: "/api/clients/c1/access-switch", clientId: "c1", api, isEn: () => lang === "en" });
      await p.settle();
      return { p, calls };
    };
    const a = await run(view());
    ok(a.p.text().indexOf(L.off) !== -1 && a.p.text().indexOf(L.src) !== -1 && a.p.visibleButton(L.on) && a.p.visibleButton(L.keep) && !a.p.visibleButton(L.comp), "staff control, " + lang + ": a payment problem shows the source, Turn on access and Keep access off");
    a.p.click(L.keep); a.p.click(L.keep);
    ok(a.p.buttons().some((b) => b.textContent === L.keep), "staff control, " + lang + ": Keep access off opens one window");
    const yes = a.p.buttons().filter((b) => b.textContent === L.keep).pop(); yes.click(); await a.p.settle();
    ok(a.calls.some((c) => c[1] === "POST" && c[2] && c[2].off === true && c[2].confirm === true), "staff control, " + lang + ": confirming posts off for the business, which the server turns into a staff off");
    const c = await run(view({ billing_status: "canceled", offer_comp: true }));
    ok(c.p.visibleButton(L.comp) && !c.p.visibleButton(L.on) && c.p.visibleButton(L.keep), "staff control, " + lang + ": a canceled business offers the comp override instead of turn on");
    c.p.click(L.comp); await c.p.settle();
    ok(c.calls.some((x) => x[0] === "/api/billing/admin/override" && x[2].client_id === "c1" && x[2].override === "comp"), "staff control, " + lang + ": the comp button posts the override");
    const s = await run(view({ source: "staff", offer_keep_off: false, offer_comp: false }));
    ok(s.p.text().indexOf(lang === "en" ? "Source: Apex staff" : "Origem: equipe Apex") !== -1 && !s.p.visibleButton(L.keep), "staff control, " + lang + ": a staff off shows its source and no Keep access off");
  }
}

// ---- S6: the ended card ----
// Ticks every checkbox of a drawn card.
function tick(node) {
  if (node.type === "checkbox") { node.checked = true; }
  Array.from(node.children || []).forEach(tick);
}
function endedCardPage(lang, native, data, answers) {
  const calls = [];
  const p = loadPage([shared], { apexIsNative: () => native });
  const box = p.doc.createElement("div"); box.hidden = true; p.doc.body.appendChild(box);
  const api = (path, o) => { calls.push([path, o && o.method]); return answers && answers[path] ? answers[path]() : jres(200, data); };
  const done = p.win.apexEndedCard(box, { lang, native, api });
  return { p, box, calls, done };
}
const ENDED = { ended: true, ended_at: "2026-12-01T05:00:00.000Z", records_erase_after: "2027-12-01T05:00:00.000Z", pictures_erase_after: "2027-03-01T05:00:00.000Z" };
for (const lang of ["en", "pt"]) {
  const T = lang === "en"
    ? { title: "Your subscription ended.", line: "You can still view and download your records.", kept: "Your records are kept until 12/01/2027. Your pictures are kept until 03/01/2027.", restart: "Restart subscription", failed: "Could not open the page. Try again.", native: "There is a billing problem on this account. For help, contact support." }
    : { title: "A sua assinatura terminou.", line: "Você ainda pode ver e baixar os seus registros.", kept: "Seus registros ficam guardados até 12/01/2027. Suas fotos ficam guardadas até 03/01/2027.", restart: "Reiniciar assinatura", failed: "Não foi possível abrir a página. Tente novamente.", native: "Há um problema de cobrança nesta conta. Para obter ajuda, fale com o suporte." };
  const c = endedCardPage(lang, false, ENDED, { "/api/billing/restart": () => jres(200, { url: "https://checkout.stripe.test/c/r1" }) });
  await c.done; await c.p.settle();
  ok(c.box.hidden === false && [T.title, T.line, T.kept].every((x) => c.p.text().indexOf(x) !== -1), "ended card, web, " + lang + ": the sentences and both dates (MM/DD/YYYY): " + c.p.text());
  ok(c.p.buttons().map((b) => b.textContent).join("|") === T.restart && !NAMES.test(c.p.text()) && !DASH.test(c.p.text()), "ended card, web, " + lang + ": one button, " + T.restart + ", no staff name, no long dash");
  c.p.click(T.restart); await c.p.settle();
  ok(!c.calls.some((x) => x[0] === "/api/billing/restart"), "ended card, " + lang + ": without the two ticks nothing is asked of the server");
  tick(c.box);
  c.p.click(T.restart); await c.p.settle();
  ok(c.calls.some((x) => x[0] === "/api/billing/restart" && x[1] === "POST") && c.p.navigated.join() === "https://checkout.stripe.test/c/r1", "ended card, " + lang + ": Restart goes to the checkout address the server returned");
  const bad = endedCardPage(lang, false, ENDED, { "/api/billing/restart": () => jres(409, { code: "not_ended" }) });
  await bad.done; tick(bad.box); bad.p.click(T.restart); await bad.p.settle();
  ok(bad.p.text().indexOf(T.failed) !== -1 && bad.p.navigated.length === 0, "ended card, " + lang + ": a refusal shows one plain sentence");
  const http = endedCardPage(lang, false, ENDED, { "/api/billing/restart": () => jres(200, { url: "http://evil.test" }) });
  await http.done; tick(http.box); http.p.click(T.restart); await http.p.settle();
  ok(http.p.navigated.length === 0, "ended card, " + lang + ": an address that is not https is never opened");
  const n = endedCardPage(lang, true, ENDED);
  await n.done;
  ok(n.calls.length === 0 && n.p.buttons().length === 0 && n.p.text().indexOf(T.native) !== -1 && !/https?:/.test(n.p.text()) && !BANNED.test(n.p.text()), "ended card, iPhone app, " + lang + ": one plain sentence, nothing asked, no button, no web address, no pay words");
}
for (const dir of ["", "ios/App/App/public/"]) {
  const portal = read(dir + "portal.html");
  ok(portal.indexOf('id="endedCard"') !== -1 && /window\.PORTAL_ENDED = role\.ended === true;/.test(portal) && /window\.PORTAL_ENDED && ended && window\.apexEndedCard && asOwner &&/.test(portal), (dir || "root") + ": portal draws the ended card for an ended owner, in a preview only for the sandbox test client");
}
{
  const view = (o) => Object.assign({ name: "Sunrise Builders", side: "business_system", users_affected: 4, off: true, off_date: "2026-12-05", source: "ended", billing_status: "canceled", offer_keep_off: true, offer_comp: false, offer_turn_on: false }, o || {});
  for (const lang of ["en", "pt"]) {
    const L = lang === "en"
      ? { off: "Access off since 12/05/2026: the owner cancelled. It turns on again only if the owner restarts.", src: "Source: subscription ended", on: "Turn on access", keep: "Keep access off" }
      : { off: "Acesso desativado desde 12/05/2026: o dono cancelou. Só volta se o dono reiniciar a assinatura.", src: "Origem: assinatura encerrada", on: "Reativar o acesso", keep: "Manter o acesso desativado" };
    const calls = [];
    const p = loadPage([staff], {});
    const card = p.doc.createElement("div"); card.hidden = true; p.doc.body.appendChild(card);
    const body = p.doc.createElement("div"); card.appendChild(body);
    await p.win.apexAccessSwitchMount({ card, body, path: "/api/clients/c1/access-switch", clientId: "c1", api: (path) => { calls.push(path); return jres(200, view()); }, isEn: () => lang === "en" });
    await p.settle();
    ok(p.text().indexOf(L.off) !== -1 && p.text().indexOf(L.src) !== -1 && !p.visibleButton(L.on) && p.visibleButton(L.keep), "staff control, " + lang + ": an ended business shows its source, no Turn on access, and Keep access off");
  }
}
