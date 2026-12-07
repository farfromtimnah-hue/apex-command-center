// The app's subscribe screens (app-subscribe.js) on a stand in page with a pretend App Store: what each store country
// and billing state shows, in both languages, and that a purchase is finished only after the server says yes.
//   node scripts/test-app-subscribe.mjs
import { readFileSync } from "node:fs";
import { loadPage } from "./fixtures/mini-dom.mjs";
import { check } from "./fixtures/billing-world.mjs";

const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const src = read("app-subscribe.js");
const jres = (status, body) => Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) });
const wait = async (p) => { for (let i = 0; i < 6; i++) { await p.settle(); } };

function make(o) {
  const log = { finished: [], opened: [], managed: 0, sent: [] };
  const plugin = {
    storefront: () => o.country === null ? Promise.reject(new Error("no store")) : Promise.resolve({ country: o.country }),
    products: () => Promise.resolve({ products: [{ id: "prod", displayPrice: "US$ 119.99" }] }),
    purchase: () => Promise.resolve({ status: "success", signedTransaction: "signed.jws.x", transactionId: "77" }),
    restore: () => Promise.resolve({ transactions: [] }), unfinished: () => Promise.resolve({ transactions: [{ signedTransaction: "old.jws.x", transactionId: "5" }] }),
    finish: (a) => { log.finished.push(a.transactionId); return Promise.resolve(); },
    openUrl: (a) => { log.opened.push(a.url); return Promise.resolve(); },
    manageSubscriptions: () => { log.managed++; return Promise.resolve(); }
  };
  const p = loadPage([src], { apexIsNative: () => true });
  p.win.Capacitor = { Plugins: { ApexStore: plugin } };
  const data = Object.assign({ kind: "subscribe", billed_by: "stripe", style: "web_first_with_link", interval: "month", card_price: "$99.00", can_card: true, apple: { product_id: "prod", app_account_token: "t" } }, o.data || {});
  const request = (name, body) => {
    log.sent.push([name, body]);
    if (name === "screen") { return jres(200, data); }
    if (name === "web-ticket") { return jres(200, { url: "https://apex.resonateai.online/subscribe.html#t=abc" }); }
    return jres(o.refuse ? 400 : 200, { ok: !o.refuse, result: o.result || (o.refuse ? undefined : "applied") });
  };
  return { p, log, request, show: (extra) => p.win.apexSubscribeShow(Object.assign({ lang: o.lang || "en", request, onSignOut() {}, onSupport() {} }, extra || {})) };
}
const labels = (p) => p.buttons().map((b) => b.textContent);
const has = (p, s) => p.text().indexOf(s) !== -1;

const FOOT = { en: ["Restore purchases", "Terms of Use", "Privacy Policy", "Sign out"], pt: ["Restaurar compras", "Termos de uso", "Política de privacidade", "Sair"] };
for (const lang of ["en", "pt"]) {
  const w = make({ country: "USA", lang }); await w.show(); await wait(w.p);
  const want = lang === "en"
    ? ["Business system", "$99.00 a month by card. Renews every month until you cancel.", "Pay by card on our website", "Or subscribe with Apple, US$ 119.99 a month"]
    : ["Sistema para empresas", "$99.00 por mês no cartão. Renova todo mês até você cancelar.", "Pagar com cartão no nosso site", "Ou assine pela Apple, US$ 119.99 por mês"];
  check("US store, " + lang + ": title, card price line, card button and the Apple link with Apple's price", want.every((s) => has(w.p, s)), w.p.text());
  check("US store, " + lang + ": the four footer links", FOOT[lang].every((s) => has(w.p, s)));
  for (const country of ["BRA", "", null]) {
    const b = make({ country, lang }); await b.show(); await wait(b.p);
    check("store " + JSON.stringify(country) + ", " + lang + ": Apple only. No card price, no website, no web link", has(b.p, lang === "en" ? "Subscribe with Apple" : "Assinar pela Apple") && has(b.p, "US$ 119.99") && !has(b.p, "$99.00") && !/website|nosso site|cartão|by card/i.test(b.p.text()), b.p.text());
  }
}
{
  const w = make({ country: "USA", data: { style: "two_equal_buttons" } }); await w.show(); await wait(w.p);
  const l = labels(w.p).slice(0, 2);
  const cls = w.p.buttons().slice(0, 2).map((b) => b.className);
  check("two equal buttons: card first, then Apple, same look", /by card, \$99\.00/.test(l[0]) && /with Apple, US\$ 119\.99/.test(l[1]) && cls[0] === cls[1], l.join(" | ") + cls.join());
}
{
  const a = make({ country: "USA" }); await a.show({ consultingOff: true }); await wait(a.p);
  const b = make({ country: "BRA", lang: "pt" }); await b.show({ consultingOff: true }); await wait(b.p);
  check("consulting turned off: the added sentence for each kind of store", has(a.p, "Your consulting access is turned off. Your records stay with you.") && has(b.p, "Esta conta está desativada. Assine para continuar usando."));
}
{
  const us = make({ country: "USA", data: { kind: "payment_problem" } }); await us.show(); await wait(us.p);
  check("payment problem, card, US: Pay now and switch to Apple", ["Payment problem.", "Pay now", "Or switch to Apple, US$ 119.99 a month"].every((s) => has(us.p, s)), us.p.text());
  us.p.click("Pay now"); await wait(us.p);
  check("Pay now opens Safari with the ticket address", us.log.opened[0] === "https://apex.resonateai.online/subscribe.html#t=abc", us.log.opened.join());
  const br = make({ country: "BRA", lang: "pt", data: { kind: "payment_problem" } }); await br.show(); await wait(br.p);
  check("payment problem, card, Brazil: billing problem, Apple, support", ["Há um problema de cobrança nesta conta.", "Assinar pela Apple", "Falar com o suporte"].every((s) => has(br.p, s)) && !has(br.p, "Pagar agora"), br.p.text());
  const ap = make({ country: "BRA", data: { kind: "payment_problem", billed_by: "apple", apple: null, can_card: false } }); await ap.show(); await wait(ap.p);
  check("payment problem, Apple: update with Apple only", has(ap.p, "Update payment with Apple") && !has(ap.p, "Pay now") && !has(ap.p, "Subscribe"), ap.p.text());
}
{
  const w = make({ country: "USA" }); await w.show({ notOwner: true }); await wait(w.p);
  check("staff and salespeople: locked, no buy button, nothing asked", has(w.p, "This account is locked. Please talk to the account owner.") && labels(w.p).join() === "Sign out" && w.log.sent.length === 0, w.p.text());
}
{
  const w = make({ country: "BRA" }); await w.show(); await wait(w.p);
  w.p.click("Subscribe with Apple"); await wait(w.p);
  check("purchase: sent to the server, then finished", w.log.sent.some((x) => x[0] === "transaction" && x[1].signed_transaction === "signed.jws.x") && w.log.finished.join() === "77", JSON.stringify(w.log));
  const no = make({ country: "BRA", refuse: true }); await no.show(); await wait(no.p);
  no.p.click("Subscribe with Apple"); await wait(no.p);
  check("purchase the server does not accept: never finished, never shown as active", no.log.finished.length === 0 && !has(no.p, "Your subscription is active") && has(no.p, "not confirmed yet"), no.p.text());
  const sb = make({ country: "BRA", result: "sandbox_ignored" }); await sb.show(); await wait(sb.p);
  sb.p.click("Subscribe with Apple"); await wait(sb.p);
  check("a purchase the server ignored (200) is not finished and not shown as active", sb.log.finished.length === 0 && !has(sb.p, "Your subscription is active"), sb.p.text());
  const r = make({ country: "BRA" }); const n = await r.p.win.apexSubscribeRetry({ request: r.request });
  check("at start: an unfinished purchase is sent again and finished", n === 1 && r.log.finished.join() === "5", String(n));
}
{
  const w = make({ country: "USA", data: { kind: "none" } }); const drawn = await w.show(); await wait(w.p);
  check("nothing to sell: nothing is drawn", drawn === false && w.p.buttons().length === 0);
  check("the iPhone copies are the same file", src === read("www/app-subscribe.js") && src === read("ios/App/App/public/app-subscribe.js"));
}
