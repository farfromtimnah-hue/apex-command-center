// The consulting move page and its link (design S8): token, /api/move/status, checkout and finish, CORS, limits,
// recovery, and the consulting money of a moved business. Through the REAL router and webhooks. Stripe shapes are
// written from the documentation and UNPROVEN against the service.
//   node scripts/test-billing-move.mjs
import { readFileSync } from "node:fs";
import { newBilling, check, sha } from "./fixtures/billing-world.mjs";
import { loadPage } from "./fixtures/mini-dom.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const LANDING = "https://apex.example.test/join/move.html", ORIGIN = "https://apex.example.test";
const STAFF = { by: "rafa@apex.test", role: "rafa" };

async function world(o) {
  o = o || {};
  const w = await newBilling({ env: { BILLING_TOKEN_KEY: "k".repeat(40), BS_LANDING_URL: o.landing || LANDING },
    migrations: ["migrations/billing_apple.sql", "migrations/billing_app.sql"].concat(o.noMoves ? [] : ["migrations/consulting_moves.sql"]) });
  await w.staff();
  Object.keys(w.W.PUBLIC_READ_HITS).forEach((k) => { delete w.W.PUBLIC_READ_HITS[k]; });
  w.openLive();
  if (!o.noChoices) { w.setting("move_m2", o.m2 || "stop"); w.setting("move_plan_keys", '["cleaning_month","construction_month"]'); }
  w.stripeFake();
  const base = w.fake.stripe;
  w.fake.stripe = async (rec) => {
    if (/^\/v1\/prices\//.test(rec.path)) { return { json: { unit_amount: /cons/.test(rec.path) ? 24900 : 9900, currency: "usd" } }; }
    return base(rec);
  };
  w.d.x("UPDATE clients SET plan = 'consulting', status = 'active', language = 'pt', monthly_amount_cents = 150000 WHERE id = ?", w.CID);
  w.off = () => w.W.clientAccessSet(w.env, w.CID, true, STAFF, "staff");
  w.client = () => w.d.one("SELECT plan, status FROM clients WHERE id = ?", w.CID);
  w.refusal = async (role) => { const r = await w.W.accessOffRefusal(w.env, w.CID, { login: "owner1", role: role || "client" }, await w.W.clientAccessState(w.env, w.CID)); return r ? await r.json() : null; };
  w.token = async () => String((await w.refusal()).landing_url || "").split("#m=")[1];
  w.alerts = (kind) => w.d.q("SELECT * FROM billing_alerts WHERE kind = ?", kind).length;
  w.move = (name, body, oo) => w.req("POST", "/api/move/" + name, body, Object.assign({ origin: ORIGIN }, oo || {}));
  w.checkout = (token, extra) => w.move("checkout", Object.assign({ token, plan_key: "cleaning_month", terms_version: "t-1", renewal_consent: true, adult_business: true }, extra || {}));
  w.paid = (sid) => { w.sessions[sid].livemode = true; const sub = w.pay(sid); w.subs[sub].livemode = true;
    Object.assign(w.subs[sub].items.data[0].price, { unit_amount: 9900, recurring: { interval: "month", interval_count: 1 } }); return sub; };
  w.created = () => w.calls.stripe.filter((c) => c.method === "POST" && c.path === "/v1/checkout/sessions");
  return w;
}
const sid = (r) => String((r.json && r.json.url) || "").split("/c/")[1];

// ---- the link ----
{
  const w = await world(); await w.off();
  const a = await w.refusal();
  const t = String(a.landing_url).split("#m=")[1] || "";
  check("owner: the move page link carries a token after the #", String(a.landing_url).indexOf(LANDING + "#m=mov_") === 0, a.landing_url);
  const rows = w.d.q("SELECT * FROM consulting_move_tokens");
  check("only the hash is stored", rows.length === 1 && rows[0].token_hash === sha(t) && JSON.stringify(rows).indexOf(t) === -1);
  const left = Date.parse(rows[0].expires_at) - Date.now();
  check("valid to the end of the next hour", left > 3600000 - 1000 && left <= 7200000, String(left));
  await w.refusal();
  check("asking again in the same hour stores no second row", w.d.q("SELECT 1 FROM consulting_move_tokens").length === 1);
  for (const role of ["sales", "staff", "partner"]) {
    const r = await w.refusal(role);
    check("not the owner (" + role + "): the address unchanged, no token", r.landing_url === LANDING, r.landing_url);
  }
}
for (const [name, o, set] of [["no migration", { noMoves: true }], ["choices unset", { noChoices: true }],
  ["the move page is the public sign up page", {}, ["signup_page_url", LANDING]], ["the address is not the move page", { landing: "https://apex.example.test/start.html" }]]) {
  const w = await world(o); if (set) { w.setting(set[0], set[1]); } await w.off();
  const a = await w.refusal();
  check(name + ": no token", String(a.landing_url).indexOf("#") === -1, a.landing_url);
}

// ---- the routes ----
{
  const w = await world(); await w.off();
  const t = await w.token();
  const none = await w.move("status", {});
  check("no token: nothing", none.status === 400 && !none.json.business_name, none.text);
  const wrong = await w.move("status", { token: "mov_" + "0".repeat(64) });
  check("an unknown token: nothing", wrong.status === 403 && !wrong.json.business_name, wrong.text);
  const s = await w.move("status", { token: t });
  check("status: name, language, the offered plans with prices, terms", s.status === 200 && s.json.language === "pt" && !!s.json.business_name && s.json.plans.map((p) => p.price).join() === "$99.00,$249.00" && s.json.terms_version === "t-1" && !!s.json.agreement_text_pt, s.text);
  const pre = await w.req("OPTIONS", "/api/move/status", undefined, { origin: ORIGIN });
  check("cors: preflight, answers and refusals carry the move page origin", [pre, s, none, wrong].every((r) => r.headers.get("Access-Control-Allow-Origin") === ORIGIN && /Origin/.test(r.headers.get("Vary") || "")), [pre, s, none].map((r) => r.headers.get("Access-Control-Allow-Origin")).join());
  const evil = await w.req("OPTIONS", "/api/move/status", undefined, { origin: "https://evil.test" });
  check("cors: another origin is never echoed", evil.headers.get("Access-Control-Allow-Origin") === ORIGIN);
  const noTick = await w.checkout(t, { renewal_consent: false });
  const old = await w.checkout(t, { terms_version: "t-0" });
  const other = await w.checkout(t, { plan_key: "cleaning_year" });
  check("checkout: no tick, old terms or a plan not offered start nothing", noTick.json.code === "consent_required" && old.json.code === "terms_changed" && other.json.code === "plan_unknown" && w.created().length === 0, [noTick.text, old.text, other.text].join());
  const rested = () => Object.keys(w.W.PUBLIC_READ_HITS).forEach((k) => { delete w.W.PUBLIC_READ_HITS[k]; }); // ten minutes later
  rested();
  const one = await w.checkout(t, { affiliate_ref: "someone", ref: "someone", via: "x", success_url: "https://evil.test/" });
  const p = w.created()[0] && w.created()[0].params;
  check("checkout: a payment page for this business", one.status === 200 && p && p.get("client_reference_id") === w.CID && p.get("metadata[move_client_id]") === w.CID && p.get("subscription_data[metadata][move_client_id]") === w.CID, one.text);
  check("success and cancel come only from the move page", p && p.get("success_url").indexOf(LANDING + "?paid=1") === 0 && p.get("cancel_url") === LANDING + "?canceled=1", p && p.get("success_url"));
  check("affiliate fields are not sent or stored", p && !p.get("metadata[affiliate_ref]") && !w.d.one("SELECT affiliate_ref FROM billing_signups WHERE client_id = ?", w.CID).affiliate_ref);
  const rec = w.d.one("SELECT * FROM consulting_moves");
  check("the move record holds the agreement and the page", rec.state === "checkout" && rec.source === "move_page" && rec.checkout_session_id === sid(one) && rec.terms_version === "t-1" && !!rec.agreed_at && !!rec.agreed_text && !!rec.agreed_ip);
  const two = await w.checkout(t);
  check("a second checkout expires the first page", w.sessions[sid(one)].status === "expired" && sid(two) !== sid(one) && w.d.one("SELECT checkout_session_id FROM consulting_moves").checkout_session_id === sid(two), two.text);

  w.d.x("INSERT INTO invoices (id, client_id, number, amount_cents, issued_at, due_at, status, source) VALUES ('inv-owed', ?, 'INV-9001', 50000, '2026-11-01', '2026-11-15', 'sent', 'manual')", w.CID);
  const count = () => ["clients", "invoices", "client_notes", "login_people"].map((x) => w.d.q("SELECT 1 FROM " + x).length).join();
  const before = count();
  const early = await w.move("finish", { token: t, session_id: sid(two) });
  check("finish before payment changes nothing", early.status !== 200 && w.client().plan === "consulting", early.text);
  w.paid(sid(two));
  rested();
  const foreign = await w.move("finish", { token: t, session_id: "cs_test_999" });
  check("finish with another payment page: refused", foreign.status === 400 && w.client().plan === "consulting", foreign.text);
  const f1 = await w.move("finish", { token: t, session_id: sid(two) });
  const f2 = await w.move("finish", { token: t, session_id: sid(two) });
  await w.hook(Object.assign(w.completedEvent(sid(two)), { livemode: true }));
  check("paying and finishing twice moves once", f1.status === 200 && f1.json.moved === true && f2.json.moved === true && w.alerts("consulting_moved") === 1 && w.client().plan === "business_system", f1.text + f2.text);
  check("no row is copied, the unpaid invoice stays unpaid on the consulting side", count() === before && w.d.one("SELECT status, side FROM invoices WHERE id = 'inv-owed'").side === "consulting" && w.d.one("SELECT status FROM invoices WHERE id = 'inv-owed'").status === "sent", before + " / " + count());
  const after = await w.checkout(t);
  const st = await w.move("status", { token: t });
  check("an already moved business is refused", after.status === 409 && after.json.code === "moved" && st.json.code === "moved", after.text + st.text);
  check("source reads consulting_move", w.d.one("SELECT source FROM login_business_meta WHERE client_id = ?", w.CID).source === "consulting_move");
}

// ---- another business, expiry, limits ----
{
  const w = await world(); await w.off();
  const t = await w.token();
  const co = await w.checkout(t);
  w.d.x("INSERT INTO clients (id, name, status, plan, language) VALUES ('c-other', 'Other', 'active', 'consulting', 'en')");
  const t2 = "mov_" + "a".repeat(64);
  w.d.x("INSERT INTO consulting_move_tokens (token_hash, client_id, login_key, expires_at, created_at) VALUES (?, 'c-other', 'o', ?, ?)", sha(t2), new Date(Date.now() + 60000).toISOString(), new Date().toISOString());
  w.paid(sid(co));
  const x = await w.move("finish", { token: t2, session_id: sid(co) });
  const y = await w.move("status", { token: t2 });
  check("another business's token gets nothing", x.status !== 200 && y.status === 409 && !y.json.business_name && w.client().plan === "consulting", x.text + y.text);
  w.d.x("UPDATE consulting_move_tokens SET expires_at = ?", new Date(Date.now() - 1000).toISOString());
  const dead = await w.move("status", { token: t });
  check("an expired token gets nothing", dead.status === 403 && !dead.json.business_name, dead.text);
}
{
  const w = await world(); await w.off();
  const t = await w.token();
  let r; for (let i = 0; i < 9; i++) { r = await w.move("status", { token: t }); }
  check("8 per token: the ninth is 429, with the move page origin", r.status === 429 && r.headers.get("Access-Control-Allow-Origin") === ORIGIN, r.status + r.text);
  for (let i = 0; i < 16; i++) { r = await w.move("status", {}, { ip: "203.0.113.50" }); }
  check("15 per address: the sixteenth is 429", r.status === 429, r.status + r.text);
}
{
  const w = await world(); await w.off();
  const t = await w.token();
  w.setting("billing_mode", "sandbox");
  const r = await w.move("status", { token: t });
  check("sandbox mode, business not on the test list: not open", r.status === 409 && r.json.code === "not_open", r.text);
}

// ---- recovery: nobody came back and no webhook arrived ----
{
  const w = await world(); await w.off();
  const co = await w.checkout(await w.token());
  w.paid(sid(co));
  w.d.x("UPDATE consulting_moves SET started_at = ?", new Date(Date.now() - 11 * 60000).toISOString());
  await w.W.billingMoveSweep(w.env);
  check("the 5 minute tick finishes a paid page left in checkout", w.client().plan === "business_system" && w.d.one("SELECT state FROM consulting_moves").state === "moved", w.d.one("SELECT state, last_error FROM consulting_moves").state);
}
{
  const w = await world(); await w.off();
  await w.checkout(await w.token());
  w.d.x("UPDATE consulting_moves SET started_at = ?", new Date(Date.now() - 11 * 60000).toISOString());
  await w.W.billingMoveSweep(w.env);
  check("an unpaid page is not fulfilled by the tick", w.client().plan === "consulting");
}

// ---- the public sign up with the owner's phone ----
{
  const w = await world(); await w.off();
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status, created_by, created_at) VALUES ('p-own', ?, 'client', 'Ana', '+14075550123', 'invited', 'test', ?)", w.CID, new Date().toISOString());
  w.setting("billing_mode", "sandbox"); w.setting("sandbox_phones", '["+14075550123"]');
  w.plan("cleaning_month", "cleaning", 10, "month", 10, "price_clean_s", false);
  const n = () => w.d.q("SELECT 1 FROM clients").length;
  const before = n();
  const st = await w.req("POST", "/api/signup/start", { business_name: "New Co", owner_name: "Ana", email: "a@example.test", country: "1", phone: "(407) 555-0123", language: "en", plan_key: "cleaning_month", website: "", elapsed_ms: 9000 });
  const tok = st.json && st.json.token;
  const v = await w.req("POST", "/api/signup/verify", { token: tok, code: "123456" });
  const c = await w.req("POST", "/api/signup/checkout", { token: tok, terms_version: "t-1", renewal_consent: true, adult_business: true });
  check("public sign up with that owner's phone creates nothing", st.status === 200 && c.status !== 200 && n() === before && w.created().length === 0, st.text + v.text + c.text);
}

// ---- consulting money of a moved business ----
{
  const w = await world({ m2: "keep" }); await w.off();
  const co = await w.checkout(await w.token());
  w.paid(sid(co));
  await w.move("finish", { token: await w.W.billingMoveToken(w.env, "owner1", w.CID), session_id: sid(co) });
  const month = new Date(Date.now() + 40 * 86400000).toISOString().slice(0, 10);
  w.d.x("INSERT INTO client_package_terms (client_id, installment_count, installment_amount, recurrence_unit, recurrence_interval, split_mode) VALUES (?, 6, 150000, 'month', 1, 'equal')", w.CID);
  const inv = (id, num, status, side) => w.d.x("INSERT INTO invoices (id, client_id, number, amount_cents, issued_at, due_at, status, source, is_installment, side) VALUES (?, ?, ?, 9900, ?, ?, ?, 'manual', 1, ?)", id, w.CID, num, month, month, status, side);
  inv("c-paid", "INV-1", "paid", "consulting"); inv("bs-paid", "INV-2", "paid", null); inv("bs-sent", "INV-3", "sent", null);
  const terms = await w.req("GET", "/api/clients/" + w.CID + "/package-terms", undefined, { who: "rafa" });
  check("package progress counts only consulting side payments", terms.json.terms.progress.made_in_apex === 1, terms.text);
  const rows = await w.W.clientTermsContractProgressRows(w.env, w.CID);
  check("contract progress: a Business System payment is not consulting money", rows.length === 1 && rows[0].paid_by_invoice_cents === 9900, JSON.stringify(rows));
  const fwd = await w.req("GET", "/api/finance-new/forward", undefined, { who: "rafa" });
  check("forecast: a Business System invoice does not hide the consulting installment", fwd.status === 200 && /"source":"terms"/.test(fwd.text), fwd.text.slice(0, 600));
  w.d.x("DELETE FROM invoices"); w.d.x("UPDATE invoice_recurrence SET active = 0");
  const due = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  w.d.x("INSERT INTO invoice_recurrence (id, client_id, amount_cents, interval_n, interval_unit, next_due_at, active) VALUES ('rec-9', ?, 150000, 1, 'month', ?, 1)", w.CID, due);
  w.d.x("INSERT INTO invoices (id, client_id, number, amount_cents, issued_at, due_at, status, source) VALUES ('bs-now', ?, 'INV-4', 9900, ?, ?, 'draft', 'manual')", w.CID, due, due);
  const bills = await w.req("GET", "/api/finance-new/bills/overdue", undefined, { who: "rafa" });
  check("bills coverage: the scheduled consulting payment is still counted", bills.status === 200 && bills.json.upcoming_income.some((i) => i.is_scheduled && i.amount_cents === 150000), bills.text.slice(0, 600));
  w.d.x("INSERT INTO resources (id, category, resource_type, title) VALUES ('res-1', 'x', 'link', 'T')");
  w.d.x("INSERT INTO client_resources (id, client_id, resource_id, assigned_at) VALUES ('cr-1', ?, 'res-1', ?)", w.CID, due);
  const has = async (plan) => (await w.req("GET", "/api/client-resources/pending?plan=" + plan, undefined, { who: "rafa" })).json.pending.some((r) => r.id === "cr-1");
  check("a consulting resource still to send stays on the consulting side", (await has("consulting")) === true && (await has("business_system")) === false);
}

// ---- a moved business is closed on the consulting side; only money still owed stays ----
for (const m2 of ["stop", "keep"]) {
  const w = await world({ m2 }); await w.off();
  const due = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  w.d.x("INSERT INTO invoice_recurrence (id, client_id, amount_cents, interval_n, interval_unit, next_due_at, active) VALUES ('rec-m', ?, 150000, 1, 'month', ?, 1)", w.CID, due);
  w.d.x("INSERT INTO client_package_terms (client_id, base_total, installment_count, installment_amount, recurrence_unit, recurrence_interval, split_mode) VALUES (?, 9000, 6, 1500, 'month', 1, 'equal')", w.CID);
  w.d.x("INSERT INTO client_terms (client_id, answers_json, completed) VALUES (?, ?, 1)", w.CID, JSON.stringify({ amount: { amount_cents: 150000 }, frequency: { frequency: "monthly" }, setup_fee: { has_fee: true, fee_cents: 5000 } }));
  const co = await w.checkout(await w.token());
  w.paid(sid(co));
  await w.move("finish", { token: await w.W.billingMoveToken(w.env, "owner1", w.CID), session_id: sid(co) });
  const forecast = async () => (await w.req("GET", "/api/client-terms/forecast", undefined, { who: "alice" })).json;
  const f = await forecast(), list = await w.W.clientTermsContractProgressRows(w.env, null);
  if (m2 === "stop") {
    check("stop: the moved business is not in the consulting forecast", w.client().plan === "business_system" && f.monthly_total_cents === 0 && f.clients.length === 0 && f.one_time.length === 0, JSON.stringify(f));
    check("stop: nothing owed, not in the contract progress list", list.length === 0, JSON.stringify(list));
    w.d.x("INSERT INTO invoices (id, client_id, number, amount_cents, issued_at, due_at, status, source, side) VALUES ('owed', ?, 'INV-O', 150000, ?, ?, 'sent', 'manual', 'consulting')", w.CID, due, due);
    const owed = await w.W.clientTermsContractProgressRows(w.env, null);
    check("stop: money already owed stays, as a closed contract owing only that", owed.length === 1 && owed[0].status === "closed" && owed[0].remaining_cents === 150000 && owed[0].installments_left === null, JSON.stringify(owed));
  } else {
    check("keep: the kept payments are still forecast, shown closed", f.monthly_total_cents === 150000 && f.clients.length === 1 && f.clients[0].status === "closed", JSON.stringify(f));
    check("keep: the kept contract still owes its balance, shown closed", list.length === 1 && list[0].status === "closed" && list[0].remaining_cents === 900000, JSON.stringify(list));
    // ---- a hand made installment invoice covers its period ----
    const col = (await w.req("GET", "/api/finance-new/invoices/recurrence-check?client_id=" + w.CID, undefined, { who: "rafa" })).json;
    check("keep: picking the moved business warns of the scheduled payment", col.collision === true && col.recurrence.id === "rec-m", JSON.stringify(col));
    const made = (await w.req("POST", "/api/finance-new/invoices", { client_id: w.CID, amount_cents: 150000, issued_at: due, due_at: due, is_installment: true, satisfy_recurrence_id: "rec-m" }, { who: "rafa" })).json;
    const rec = w.d.one("SELECT last_satisfied_period, next_due_at FROM invoice_recurrence WHERE id = 'rec-m'");
    check("keep: the hand made installment covers the period, on the consulting side", rec.last_satisfied_period === due.slice(0, 7) && rec.next_due_at > due && w.d.one("SELECT side FROM invoices WHERE id = ?", made.id).side === "consulting", JSON.stringify(rec));
    const plain = (await w.req("POST", "/api/finance-new/invoices", { client_id: w.CID, amount_cents: 9900 }, { who: "rafa" })).json;
    check("keep: an invoice that covers no installment stays Business System", w.d.one("SELECT side FROM invoices WHERE id = ?", plain.id).side === null);
  }
}

// ---- the voice roster: a moved business keeps its consulting meetings ----
{
  const w = await world(); await w.off();
  const co = await w.checkout(await w.token());
  w.paid(sid(co));
  await w.hook(Object.assign(w.completedEvent(sid(co)), { livemode: true }));
  w.env.AI = { run: async () => ({ results: { channels: [{ alternatives: [{ transcript: "meeting with Sunrise tomorrow" }] }] } }) };
  w.env.ANTHROPIC_API_KEY = "test";
  let asked = "";
  const real = globalThis.fetch;
  globalThis.fetch = async (u, i) => { if (String(u.url || u).indexOf("anthropic") !== -1) { asked = String(i && i.body); return new Response("{}", { status: 500 }); } return real(u, i); };
  const form = new FormData(); form.append("audio", new Blob(["abc"], { type: "audio/webm" }), "a.webm");
  await w.W.default.fetch(new Request("https://apex-api.test/api/sessions/voice", { method: "POST", headers: { Authorization: "Bearer " + w.tokens.rafa }, body: form }), w.env, { waitUntil() {} });
  globalThis.fetch = real;
  check("voice: the moved business is still on the consulting roster", w.client().plan === "business_system" && asked.indexOf("Sunrise Builders") !== -1, asked.slice(0, 200));
  const dates = await w.req("GET", "/api/clients/engagement-dates?plan=consulting", undefined, { who: "rafa" });
  check("engagement dates: still on the consulting side", dates.json.clients.some((c) => c.id === w.CID), dates.text.slice(0, 200));
}

// ---- the web turned off screen ----
{
  const src = readFileSync(new URL("../account-access.js", import.meta.url), "utf8");
  for (const [lang, go] of [["en", "Subscribe"], ["pt", "Assinar"]]) {
    const p = loadPage([src], { apexIsNative: () => false });
    p.win.apexAccountOffShow({ code: "account_off", screen: "consulting_off", can_subscribe: true, billing_owner: true, billing_token: "bil_x", landing_url: LANDING + "#m=mov_abc" }, { lang });
    const b = p.buttons().filter((x) => x.textContent === go)[0];
    if (b) { b.click(); }
    check("web " + lang + ": Subscribe opens the move page", p.navigated.join() === LANDING + "#m=mov_abc", p.navigated.join() + p.text());
  }
}
// ---- the move page itself, against the real Worker ----
{
  const src = readFileSync(new URL("../join/move.js", import.meta.url), "utf8");
  for (const f of ["../join/move.html", "../join/pt/move.html"]) {
    check(f + " loads the move script", /<script src="(\.\.\/)?move\.js\?v=\d+"><\/script>/.test(readFileSync(new URL(f, import.meta.url), "utf8")));
  }
  const w = await world(); await w.off();
  const t = await w.token();
  const saved = {};
  const open = async (hash, search) => {
    const went = [];
    const p = loadPage([], {
      URLSearchParams, console, location: { hash, search: search || "", pathname: "/join/move.html", assign: (u) => went.push(u) },
      sessionStorage: { getItem: (k) => saved[k] || null, setItem: (k, v) => { saved[k] = v; } }, history: { replaceState() {} },
      fetch: async (url, init) => { const r = await w.move(String(url).split("/api/move/")[1], init.body); return { ok: r.status === 200, json: async () => r.json }; }
    });
    const main = p.doc.createElement("main"); main.id = "main"; p.doc.body.appendChild(main);
    new Function("window", "document", "URLSearchParams", "console", src)(p.win, p.doc, URLSearchParams, console);
    for (let i = 0; i < 10; i++) { await p.settle(); }
    return Object.assign(p, { went });
  };
  const p = await open("#m=" + t);
  check("page: the business's language, name and the plans", p.text().indexOf("Mude a sua conta") !== -1 && p.text().indexOf("Sunrise Builders") !== -1 && p.text().indexOf("Limpeza") !== -1, p.text());
  const inputs = p.all().filter((n) => n.tagName === "INPUT");
  inputs[0].listeners.change[0]();
  p.click("Ir para o pagamento");
  check("page: without the ticks nothing is sent", p.went.length === 0 && w.created().length === 0 && p.text().indexOf("Marque as três caixas") !== -1);
  inputs.filter((n) => n.type === "checkbox").forEach((n) => { n.checked = true; });
  p.click("Ir para o pagamento");
  for (let i = 0; i < 10; i++) { await p.settle(); }
  check("page: Go to payment opens the payment page", p.went.length === 1 && p.went[0].indexOf("https://checkout.stripe.test/") === 0, p.went.join() + p.text());
  const id = p.went[0].split("/c/")[1];
  w.paid(id);
  const back = await open("", "?paid=1&session_id=" + id);
  check("page: back from payment, the account is moved", back.text().indexOf("A sua conta foi mudada.") !== -1 && w.client().plan === "business_system", back.text());
}
console.log = log;
console.log(process.exitCode ? "\nFAILED" : "\nAll move page checks passed");
