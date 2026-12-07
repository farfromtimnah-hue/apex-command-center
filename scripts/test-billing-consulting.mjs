// A consulting business that staff turned off by hand may subscribe once billing is live, and a verified payment (card
// or Apple) makes it a Business System business. Through the REAL router and webhooks. Stripe and Apple shapes are
// written from the documentation and UNPROVEN against the services.
//   node scripts/test-billing-consulting.mjs
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { newBilling, check } from "./fixtures/billing-world.mjs";
import { buildChain, signJws } from "./fixtures/apple-pki.mjs";
import { loadPage } from "./fixtures/mini-dom.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const DAY = 86400000, BUNDLE = "com.test.apex", PRODUCT = "com.test.clean.month";
const chain = buildChain(), PIN = chain.fingerprint;
const STAFF = { by: "rafa@apex.test", role: "rafa" };

async function world(o) {
  o = o || {};
  const w = await newBilling({ env: { BILLING_TOKEN_KEY: "k".repeat(40), BS_LANDING_URL: "https://start.example.test/" }, migrations: ["migrations/billing_apple.sql", "migrations/billing_app.sql"].concat(o.noMoves ? [] : ["migrations/consulting_moves.sql"]) });
  await w.staff();
  Object.keys(w.W.PUBLIC_READ_HITS).forEach((k) => { delete w.W.PUBLIC_READ_HITS[k]; });
  w.openLive();
  if (o.notLive) { delete w.env.BILLING_OPEN; }
  if (!o.noChoices) { w.setting("move_m2", o.m2 || "stop"); w.setting("move_plan_keys", '["cleaning_month","construction_month"]'); }
  w.d.x("UPDATE billing_plans SET apple_product_id = ? WHERE plan_key = 'cleaning_month'", PRODUCT);
  w.setting("apple_bundle_id", BUNDLE);
  w.stripeFake();
  const base = w.fake.stripe;
  w.fake.stripe = async (rec) => {
    if (/^\/v1\/prices\//.test(rec.path)) { return { json: { unit_amount: /cons/.test(rec.path) ? 24900 : 9900, currency: "usd" } }; }
    return base(rec);
  };
  w.d.x("UPDATE clients SET plan = 'consulting', monthly_amount_cents = 150000 WHERE id = ?", w.CID);
  w.d.x("INSERT INTO client_notes (id, client_id, content, created_by) VALUES ('n-keep', ?, 'old consulting note', 'Rafa')", w.CID);
  w.off = () => w.W.clientAccessSet(w.env, w.CID, true, STAFF, "staff");
  w.state = () => w.W.clientAccessState(w.env, w.CID);
  w.client = () => w.d.one("SELECT plan, monthly_amount_cents FROM clients WHERE id = ?", w.CID);
  w.refusal = async (role) => { const r = await w.W.accessOffRefusal(w.env, w.CID, { login: "owner1", role: role || "client" }, await w.state()); return r ? { json: await r.json() } : null; };
  w.alerts = (kind) => w.d.q("SELECT * FROM billing_alerts WHERE kind = ?", kind).length;
  return w;
}
// The owner's way to the card: refusal token, ticket, card page, Stripe checkout.
async function toCheckout(w) {
  const ref = await w.refusal();
  const t = await w.req("POST", "/api/billing/app/web-ticket", { token: ref.json.billing_token, language: "en" });
  const red = await w.req("POST", "/api/billing/web/redeem", { ticket: t.json.url.split("#t=")[1] });
  const co = await w.req("POST", "/api/billing/web/checkout", { session: red.json.session, plan_key: "cleaning_month", renewal_consent: true, adult_business: true });
  return { ref, t, red, co, sid: co.json.url && co.json.url.split("/c/")[1] };
}
const live = (w, sid) => { w.sessions[sid].livemode = true; };
const ev = (w, sid, id) => Object.assign(w.completedEvent(sid), { id: id, livemode: true });

// ---- who is offered ----
{
  const w = await world();
  const before = await w.W.billingAppState(w.env, w.CID);
  check("consulting that is not turned off is sold nothing", before.kind === "none" && before.why === "consulting", JSON.stringify(before));
  await w.off();
  const owner = await w.refusal();
  check("turned off consulting owner: may subscribe, with a billing token", owner.json.can_subscribe === true && /^bil_/.test(owner.json.billing_token) && owner.json.screen === "consulting_off", JSON.stringify(owner.json));
  for (const role of ["sales", "staff"]) {
    const r = await w.refusal(role);
    check("not the owner (" + role + "): no buy fields", !r.json.can_subscribe && !r.json.billing_token, JSON.stringify(r.json));
  }
  const s = await w.req("POST", "/api/billing/app/screen", { token: owner.json.billing_token });
  check("the app screen: both monthly plans with their own prices", s.json.kind === "subscribe" && s.json.consulting_off === true && s.json.plans.map((p) => p.card_price).join() === "$99.00,$249.00", s.text);
  w.d.x("UPDATE clients SET archived = 1 WHERE id = ?", w.CID);
  check("archived: never offered", !(await w.refusal()).json.can_subscribe && (await w.W.billingAppState(w.env, w.CID)).kind === "none");
  const dead = await w.req("POST", "/api/billing/app/web-ticket", { token: owner.json.billing_token });
  check("archived: an earlier token gets no ticket", dead.status === 409, dead.text);
}
{
  const w = await world({ notLive: true }); await w.off();
  check("billing not live: no offer, the old turned off answer", !(await w.refusal()).json.can_subscribe && (await w.W.billingAppState(w.env, w.CID)).why === "consulting_off");
}

// ---- card ----
{
  const w = await world(); await w.off();
  const p = await toCheckout(w);
  check("card page: says it is a turned off consulting business and lists the plans", p.red.json.consulting_off === true && p.red.json.plans.length === 2, p.red.text);
  check("card page: a Stripe checkout", !!p.sid, p.co.text);
  check("before payment nothing changes", w.client().plan === "consulting" && (await w.state()).source === "staff" && w.alerts("consulting_moved") === 0);
  live(w, p.sid); const sub = w.pay(p.sid); w.subs[sub].livemode = true;
  Object.assign(w.subs[sub].items.data[0].price, { unit_amount: 9900, recurring: { interval: "month", interval_count: 1 } });
  const one = ev(w, p.sid, "evt_consult1");
  const [a, b] = await Promise.all([w.hook(one), w.hook(one)]);
  const c = await w.hook(one);
  const d = await w.hook(ev(w, p.sid, "evt_consult2"));
  const e = await w.hook({ id: "evt_consult3", object: "event", type: "customer.subscription.updated", livemode: true, data: { object: w.subs[sub] } });
  check("payment event delivered again and again: all answered", [a, b, c, d, e].every((r) => r.status === 200), [a, b, c, d, e].map((r) => r.status + r.text).join());
  check("verified card payment: Business System, turned on, monthly amount is the subscription's", w.client().plan === "business_system" && !(await w.state()).off && w.client().monthly_amount_cents === 9900, JSON.stringify(w.client()) + JSON.stringify(await w.state()));
  check("records stay", w.d.q("SELECT 1 FROM client_notes WHERE id = 'n-keep'").length === 1);
  check("staff are told once", w.alerts("consulting_moved") === 1 && w.alerts("consulting_paid_not_converted") === 0);
  w.subs[sub].status = "canceled"; w.subs[sub].cancellation_details = { reason: "payment_failed" };
  await w.hook({ id: "evt_consult4", object: "event", type: "customer.subscription.deleted", livemode: true, data: { object: w.subs[sub] } });
  check("a later failed payment turns it off like any subscriber", (await w.state()).off && (await w.state()).source === "billing", JSON.stringify(await w.state()));
}
{
  // Staff turned it back on between the checkout and the payment.
  const w = await world(); await w.off();
  const p = await toCheckout(w);
  await w.W.clientAccessSet(w.env, w.CID, false, STAFF, "staff");
  live(w, p.sid); const sub = w.pay(p.sid); w.subs[sub].livemode = true;
  await w.hook(ev(w, p.sid, "evt_on1"));
  check("not turned off at payment time: never converted, staff are told", w.client().plan === "consulting" && w.client().monthly_amount_cents === 150000 && w.alerts("consulting_paid_not_converted") === 1, JSON.stringify(w.client()));
}

// ---- Apple ----
const txn = (token, extra) => signJws(Object.assign({ transactionId: "t1", originalTransactionId: "otx-c", bundleId: BUNDLE, productId: PRODUCT, appAccountToken: token,
  purchaseDate: Date.now() + 1000, expiresDate: Date.now() + 30 * DAY, environment: "Production", signedDate: Date.now() }, extra || {}), chain);
const buy = async (w, bil, signed) => {
  const req = new Request("https://apex-api.test/x", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" }, body: JSON.stringify({ token: bil, signed_transaction: signed }) });
  const r = await w.W.handleBillingApp(req, w.env, "transaction", PIN); return { status: r.status, text: await r.text() };
};
{
  const w = await world(); await w.off();
  const bil = (await w.refusal()).json.billing_token;
  const s = await w.req("POST", "/api/billing/app/screen", { token: bil });
  const token = s.json.plans[0].apple.app_account_token;
  const forged = await buy(w, bil, "a.b.c");
  check("Apple: an unsigned purchase changes nothing", forged.status === 400 && w.client().plan === "consulting", forged.text);
  const signed = txn(token);
  const one = await buy(w, bil, signed);
  const two = await buy(w, bil, signed);
  const note = signJws({ notificationType: "SUBSCRIBED", notificationUUID: randomUUID(), version: "2.0", signedDate: Date.now() + 5, data: { environment: "Production", bundleId: BUNDLE, signedTransactionInfo: signed } }, chain);
  const send = () => w.W.handlePostAppleNotifications(new Request("https://apex-api.test/api/billing/apple-notifications", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "17.0.0.1" }, body: JSON.stringify({ signedPayload: note }) }), w.env, PIN);
  const n1 = await send(), n2 = await send();
  check("Apple: verified purchase, delivered twice by the app and twice by Apple: all answered", one.status === 200 && two.status === 200 && n1.status === 200 && n2.status === 200, one.text + two.text);
  check("Apple: Business System and turned on, staff told once", w.client().plan === "business_system" && !(await w.state()).off && w.alerts("consulting_moved") === 1 && w.d.one("SELECT source FROM billing_accounts WHERE client_id = ?", w.CID).source === "apple", JSON.stringify(w.client()));
}
{
  // A purchase made before staff turned it off is not a purchase of this offer.
  const w = await world(); await w.off();
  const bil = (await w.refusal()).json.billing_token;
  const s = await w.req("POST", "/api/billing/app/screen", { token: bil });
  await buy(w, bil, txn(s.json.plans[0].apple.app_account_token, { purchaseDate: Date.now() - 40 * DAY }));
  check("Apple: an older purchase converts nothing", w.client().plan === "consulting" && (await w.state()).source === "staff");
}

// ---- the move itself ----
const money = (w) => {
  w.d.x("INSERT INTO invoices (id, client_id, number, amount_cents, issued_at, due_at, status, source) VALUES ('inv-owed', ?, 'INV-9001', 50000, '2026-11-01', '2026-11-15', 'sent', 'manual')", w.CID);
  w.d.x("INSERT INTO invoice_recurrence (id, client_id, amount_cents, interval_n, interval_unit, next_due_at, active) VALUES ('rec-1', ?, 150000, 1, 'month', '2027-01-01', 1)", w.CID);
};
const payByCard = async (w) => {
  const p = await toCheckout(w);
  live(w, p.sid); const sub = w.pay(p.sid); w.subs[sub].livemode = true;
  Object.assign(w.subs[sub].items.data[0].price, { unit_amount: 9900, recurring: { interval: "month", interval_count: 1 } });
  await w.hook(ev(w, p.sid, "evt_" + randomUUID().replace(/-/g, "").slice(0, 12)));
};
for (const [name, opts] of [["no migration", { noMoves: true }], ["move_m2 and move_plan_keys unset", { noChoices: true }]]) {
  const w = await world(opts); await w.off();
  check(name + ": the move is not open, no offer and no token", !(await w.refusal()).json.can_subscribe && !(await w.refusal()).json.billing_token);
}
{
  const w = await world({ m2: "keep" }); w.d.x("UPDATE clients SET status = 'paused' WHERE id = ?", w.CID); await w.off();
  check("keep, and the business is paused: not open", !(await w.refusal()).json.can_subscribe);
}
for (const m2 of ["stop", "keep"]) {
  const w = await world({ m2 }); money(w);
  w.d.x("UPDATE clients SET status = 'active' WHERE id = ?", w.CID);
  await w.off();
  const count = () => ["clients", "invoices", "client_notes", "invoice_recurrence"].map((t) => w.d.q("SELECT 1 FROM " + t).length).join();
  const before = count();
  await payByCard(w);
  const inv = w.d.one("SELECT * FROM invoices WHERE id = 'inv-owed'");
  check(m2 + ": moved, record kept, nothing copied", w.d.one("SELECT state, prior_status FROM consulting_moves").state === "moved" && count() === before, before + " / " + count());
  check(m2 + ": money owed is untouched and stays on the consulting side", inv.status === "sent" && inv.side === "consulting" && inv.amount_cents === 50000);
  check(m2 + ": the scheduled consulting payments follow the choice", w.d.one("SELECT active FROM invoice_recurrence").active === (m2 === "stop" ? 0 : 1));
  const side = async (plan) => (await w.req("GET", "/api/finance-new/invoices?plan=" + plan, undefined, { who: "rafa" })).json.invoices.some((i) => i.id === "inv-owed");
  check(m2 + ": listed on the consulting side, not on the Business System side", (await side("consulting")) === true && (await side("business_system")) === false);
  const c = (await w.req("GET", "/api/clients?plan=consulting", undefined, { who: "rafa" })).json.clients.filter((x) => x.id === w.CID)[0];
  const b = (await w.req("GET", "/api/clients?plan=business_system", undefined, { who: "rafa" })).json.clients.filter((x) => x.id === w.CID)[0];
  check(m2 + ": consulting shows it closed and tagged, Business System shows it active, the stored status is never closed", c && c.consulting_moved && c.status === "closed" && b && b.status === "active" && w.d.one("SELECT status FROM clients WHERE id = ?", w.CID).status === "active", JSON.stringify([c && c.status, b && b.status]));
  check(m2 + ": source reads consulting_move", w.d.one("SELECT source FROM login_business_meta WHERE client_id = ?", w.CID).source === "consulting_move");
  const user = { role: "client", client_id: w.CID };
  const hidden = await w.W.movedPortalAnswer(w.env, user, "/api/clients/" + w.CID + "/invoices", "GET");
  check(m2 + ": the owner portal shows no consulting items", hidden && (await hidden.json()).invoices.length === 0);
  const cut = await w.W.legacyCutoverApply(w.env, w.CID, "x");
  check(m2 + ": old logins stay until the owner has a passkey", cut.ok === false);
  const back = await w.req("POST", "/api/clients/" + w.CID + "/plan", { plan: "consulting" }, { who: "rafa" });
  check(m2 + ": staff cannot move a paying business back", back.status === 409, back.text);
}
{
  const w = await world(); money(w); w.d.x("UPDATE clients SET status = 'active' WHERE id = ?", w.CID);
  const r = await w.req("POST", "/api/clients/" + w.CID + "/plan", { plan: "business_system" }, { who: "rafa" });
  check("staff button, move open: the same record and invoice side, no password cutover", r.json.legacy_cutover === "pending_passkey" && w.d.one("SELECT source, state FROM consulting_moves").source === "staff" && w.d.one("SELECT side FROM invoices WHERE id = 'inv-owed'").side === "consulting", r.text);
}

// ---- only a new purchase of an offered plan converts (raised by the second opinion) ----
const appleOffer = async (w) => {
  const bil = (await w.refusal()).json.billing_token;
  const s = await w.req("POST", "/api/billing/app/screen", { token: bil });
  return { bil, token: s.json.plans[0].apple.app_account_token };
};
{
  const w = await world(); await w.off();
  const o = await appleOffer(w);
  w.setting("move_plan_keys", '["construction_month"]');
  await buy(w, o.bil, txn(o.token));
  check("Apple: a plan the move does not offer converts nothing", w.client().plan === "consulting" && (await w.state()).source === "staff", JSON.stringify(w.client()));
}
{
  const w = await world(); await w.off();
  const o = await appleOffer(w);
  const note = signJws({ notificationType: "DID_RENEW", notificationUUID: randomUUID(), version: "2.0", signedDate: Date.now() + 5, data: { environment: "Production", bundleId: BUNDLE, signedTransactionInfo: txn(o.token) } }, chain);
  await w.W.handlePostAppleNotifications(new Request("https://apex-api.test/api/billing/apple-notifications", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "17.0.0.1" }, body: JSON.stringify({ signedPayload: note }) }), w.env, PIN);
  check("Apple: a renewal of an older subscription converts nothing, staff are told", w.client().plan === "consulting" && w.alerts("consulting_paid_not_converted") === 1, JSON.stringify(w.client()));
}

// ---- the web screen ----
{
  const src = readFileSync(new URL("../account-access.js", import.meta.url), "utf8");
  for (const [lang, line, go] of [["en", "Your consulting access is turned off. Your records stay with you.", "Subscribe"], ["pt", "O seu acesso de consultoria está desativado. Os seus registros continuam com você.", "Assinar"]]) {
    const p = loadPage([src], { apexIsNative: () => false });
    p.win.apexAccountOffShow({ code: "account_off", screen: "consulting_off", can_subscribe: true, billing_owner: true, billing_token: "bil_x", landing_url: "https://start.example.test/" }, { lang: lang });
    check("web screen " + lang + ": the line and the subscribe button", p.text().indexOf(line) !== -1 && p.buttons().some((b) => b.textContent === go), p.text());
  }
}
console.log = log;
console.log(process.exitCode ? "\nFAILED" : "\nAll turned off consulting checks passed");
