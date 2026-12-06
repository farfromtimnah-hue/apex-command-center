// Public sign up: the source on the client, and the monthly amount from the
// Stripe subscription. The REAL Worker in memory, a fake Stripe. Offline, no
// live database.
//
//   node scripts/test-signup-source-and-amount.mjs
import { readFileSync } from "node:fs";
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};

const NOW = Math.floor(Date.now() / 1000);
const SLUG = "abcdefghijklmn";            // 14 chars of a-z2-7, a valid referral slug
const CONSULT_SLUG = "ccccccccccccccc";

async function world() {
  const w = await newBilling();
  await w.staff(); w.openSandbox(); w.stripeFake();
  w.d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap1', 'Carla Contadora', ?, 'business_system')", SLUG);
  w.d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap2', 'Consulting Partner', ?, 'consulting')", CONSULT_SLUG);
  w.sign = function (id, o) {
    o = o || {};
    w.d.x("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, business_name, owner_name, phone_e164, email, language, affiliate_ref, affiliate_via, created_at, updated_at) " +
      "VALUES (?, 'signup', ?, ?, 0, 'fulfilling', 'cleaning_month', 'Sparkle', 'Ana', ?, 'a@x.test', 'en', ?, ?, datetime('now'), datetime('now'))",
      id, "c-" + id, "p-" + id, "+1407555" + String(1000 + Math.floor(Math.random() * 8999)), o.ref === undefined ? null : o.ref, o.via === undefined ? null : o.via);
    return w.d.one("SELECT * FROM billing_signups WHERE id = ?", id);
  };
  w.create = async function (id, o) { const row = w.sign(id, o); await createAccount(w, row); return row.client_id; };
  w.client = (cid) => w.d.one("SELECT source_type, source_detail, referred_by_partner_id, monthly_amount_cents, split_mode FROM clients WHERE id = ?", cid);
  w.alerts = () => w.d.q("SELECT kind, ref, subject_id FROM billing_alerts ORDER BY created_at, rowid");
  return w;
}
// billingCreateAccount is not exported by name; the sign up flow reaches it through billingFulfill. Here the
// pieces are driven directly: the client row is made the way billingCreateAccount makes it, then the source step runs.
async function createAccount(w, row) {
  w.d.x("INSERT OR IGNORE INTO clients (id, name, owners, phone, email, status, lead_stage, language, plan) VALUES (?, ?, ?, ?, ?, 'lead', 'Lead', ?, 'business_system')",
    row.client_id, row.business_name, row.owner_name, row.phone_e164, row.email, row.language);
  await w.W.billingStampSource(w.env, row);
}

// ---- Change 1: source ----
{
  const w = await world();
  let cid = await w.create("s1", { ref: SLUG, via: "app sign in page" });
  let c = w.client(cid);
  check("a ref that matches a Business System partner: source partner, the partner id, no detail", c.source_type === "partner" && c.referred_by_partner_id === "ap1" && c.source_detail === null, JSON.stringify(c));

  cid = await w.create("s2");
  c = w.client(cid);
  check("no ref: source website, detail 'public sign up', no partner", c.source_type === "website" && c.source_detail === "public sign up" && c.referred_by_partner_id === null, JSON.stringify(c));

  cid = await w.create("s3", { ref: "not a slug!" });
  c = w.client(cid);
  check("an invalid ref: source website, no partner", c.source_type === "website" && c.referred_by_partner_id === null, JSON.stringify(c));

  cid = await w.create("s4", { ref: "zzzzzzzzzzzzzz" });
  c = w.client(cid);
  check("a well formed ref no partner owns: website", c.source_type === "website" && c.referred_by_partner_id === null, JSON.stringify(c));

  cid = await w.create("s5", { ref: CONSULT_SLUG });
  c = w.client(cid);
  check("a partner of the other side (consulting) is not linked, as the client edit rule says: website", c.source_type === "website" && c.referred_by_partner_id === null, JSON.stringify(c));

  cid = await w.create("s6", { via: "  app\u0000 sign   in\npage " });
  c = w.client(cid);
  check("a place is cleaned and added to the detail", c.source_type === "website" && c.source_detail === "public sign up (app sign in page)", JSON.stringify(c));

  cid = await w.create("s7", { via: "x".repeat(60) });
  w.d.x("UPDATE billing_signups SET affiliate_via = ? WHERE id = 's7'", "y".repeat(300));
  w.d.x("UPDATE clients SET source_type = NULL, source_detail = NULL WHERE id = ?", cid);
  await w.W.billingStampSource(w.env, w.d.one("SELECT * FROM billing_signups WHERE id = 's7'"));
  check("the detail is cut to 100 characters", w.client(cid).source_detail.length === 100, String(w.client(cid).source_detail.length));

  cid = await w.create("s8", { ref: SLUG });
  w.d.x("UPDATE clients SET source_type = 'social', source_detail = 'Instagram DM', referred_by_partner_id = NULL WHERE id = ?", cid);
  await w.W.billingStampSource(w.env, w.d.one("SELECT * FROM billing_signups WHERE id = 's8'"));
  c = w.client(cid);
  check("an existing source is not overwritten", c.source_type === "social" && c.source_detail === "Instagram DM" && c.referred_by_partner_id === null, JSON.stringify(c));

  cid = await w.create("s9");
  const before = w.client(cid);
  await w.W.billingStampSource(w.env, w.sign("s9b", { ref: SLUG }));
  check("running it twice on the same client changes nothing", JSON.stringify(w.client(cid)) === JSON.stringify(before));
}

// ---- the real fulfill path writes the source too ----
{
  const w = await world();
  const row = w.sign("e1", { ref: SLUG });
  w.d.x("UPDATE billing_signups SET checkout_session_id = 'cs_test_e1', state = 'paid' WHERE id = 'e1'");
  w.sessions.cs_test_e1 = { id: "cs_test_e1", object: "checkout.session", status: "complete", payment_status: "paid", mode: "subscription", livemode: false,
    client_reference_id: "e1", subscription: "sub_e1", metadata: { signup_id: "e1", client_id: row.client_id } };
  w.subs.sub_e1 = { id: "sub_e1", object: "subscription", livemode: false, customer: "cus_e1", status: "active", cancel_at: null, cancel_at_period_end: false,
    metadata: { signup_id: "e1", client_id: row.client_id }, cancellation_details: null, payment_settings: { save_default_payment_method: "on_subscription" },
    items: { data: [{ price: { id: "price_clean_y", unit_amount: 99900, recurring: { interval: "year", interval_count: 1 } }, current_period_end: NOW + 86400 * 30 }] } };
  const f = await w.W.billingFulfill(w.env, "cs_test_e1");
  const c = w.client(row.client_id);
  check("end to end: fulfill creates the business, credits the partner and stores the yearly price divided by 12",
    f.ok === true && c.source_type === "partner" && c.referred_by_partner_id === "ap1" && c.monthly_amount_cents === 8325 && c.split_mode === "split_50_50", JSON.stringify([f, c]));
}

// ---- Change 2: monthly amount ----
function sub(o) {
  o = o || {};
  const price = { id: o.price || "price_clean_m" };
  if (o.unit !== undefined) { price.unit_amount = o.unit; }
  if (o.interval) { price.recurring = { interval: o.interval, interval_count: o.count === undefined ? 1 : o.count }; }
  return { id: o.id || "sub_1", object: "subscription", livemode: false, customer: "cus_1", status: o.status || "active", cancel_at: null, cancel_at_period_end: false,
    metadata: { signup_id: "sg_1" }, cancellation_details: null, payment_settings: { save_default_payment_method: "on_subscription" },
    items: { data: [{ price: price, current_period_end: NOW + 86400 * 30 }] } };
}
async function amountWorld() {
  const w = await newBilling(); await w.staff(); w.openSandbox();
  w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", w.CID);
  w.d.x("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, phone_e164, created_at) VALUES ('sg_1', 'signup', ?, 'p1', 0, 'done', 'cleaning_month', '+14075550999', datetime('now'))", w.CID);
  w.plan("cleaning_plus", "cleaning", 10, "month", 10, "price_clean_plus", false);
  w.subs = {};
  w.fake.stripe = async (rec) => {
    const m = rec.path.match(/^\/v1\/subscriptions\/([^/]+)$/);
    if (m && rec.method === "GET") { return w.subs[m[1]] ? { json: w.subs[m[1]] } : { status: 404, json: { error: { message: "No such subscription" } } }; }
    if (m && rec.method === "POST") { return { json: w.subs[m[1]] || {} }; }
    return { json: {} };
  };
  w.cents = () => w.d.one("SELECT monthly_amount_cents AS m FROM clients WHERE id = ?", w.CID).m;
  w.alerts = () => w.d.q("SELECT kind, ref FROM billing_alerts WHERE kind = 'amount_unreadable'");
  w.sync = (s) => { w.subs[s.id] = s; return w.W.billingSync(w.env, s.id, 0); };
  return w;
}
{
  const w = await amountWorld();
  await w.sync(sub({ unit: 9900, interval: "month" }));
  check("monthly price 9900 cents stores 9900", w.cents() === 9900, String(w.cents()));
}
{
  const w = await amountWorld();
  await w.sync(sub({ unit: 99900, interval: "year" }));
  check("yearly price 99900 stores 8325", w.cents() === 8325, String(w.cents()));
}
{
  const w = await amountWorld();
  await w.sync(sub({ unit: 239900, interval: "year" }));
  check("yearly price 239900 stores 19992 (rounded to the nearest cent)", w.cents() === 19992, String(w.cents()));
}
{
  const w = await amountWorld();
  await w.sync(sub({}));
  check("an event with no readable amount leaves it empty and raises an alert", w.cents() === null && w.alerts().length === 1, JSON.stringify([w.cents(), w.alerts()]));
  await w.sync(sub({}));
  check("the same unreadable event again does not raise a second alert", w.alerts().length === 1);
}
{
  const w = await amountWorld();
  for (const bad of [{ unit: 9900 }, { unit: 9900, interval: "week" }, { unit: 9900, interval: "month", count: 3 }, { unit: 0, interval: "month" }, { unit: 99.5, interval: "month" }, { unit: "9900", interval: "month" }]) {
    check("not readable, so never guessed: " + JSON.stringify(bad), w.W.billingMonthlyCents(sub(bad)) === null);
  }
  check("no subscription items is not readable", w.W.billingMonthlyCents({ items: { data: [] } }) === null && w.W.billingMonthlyCents(null) === null);
}
{
  const w = await amountWorld();
  await w.sync(sub({ unit: 9900, interval: "month" }));
  w.d.x("UPDATE clients SET monthly_amount_cents = 7777 WHERE id = ?", w.CID);
  await w.sync(sub({ unit: 9900, interval: "month" }));
  check("a value staff already set is not touched when the price is the same", w.cents() === 7777, String(w.cents()));
  await w.sync(sub({ unit: 12900, interval: "month", price: "price_clean_plus" }));
  check("a plan change (a different price) updates it", w.cents() === 12900, String(w.cents()));
  await w.sync(sub({ unit: 120000, interval: "year", price: "price_clean_y" }));
  check("a plan change to a yearly price stores the yearly price divided by 12", w.cents() === 10000, String(w.cents()));
  w.d.x("UPDATE clients SET split_mode = 'rafa_100' WHERE id = ?", w.CID);
  await w.sync(sub({ unit: 9900, interval: "month" }));
  check("the split mode is never touched", w.d.one("SELECT split_mode FROM clients WHERE id = ?", w.CID).split_mode === "rafa_100");
}
{
  const w = await amountWorld();
  await w.sync(sub({ unit: 9900, interval: "month" }));
  await w.sync(sub({ unit: 5000, interval: "month", price: "price_clean_plus" }));
  await w.sync(sub({ unit: undefined, interval: "month", price: "price_clean_y" }));
  check("a plan change whose amount cannot be read keeps the old value and raises an alert", w.cents() === 5000 && w.alerts().length === 1, JSON.stringify([w.cents(), w.alerts()]));
}
{
  const w = await amountWorld();
  await w.sync(sub({ unit: 9900, interval: "month", status: "canceled" }));
  check("a dead subscription writes no amount", w.cents() === null && w.alerts().length === 0);
}

// ---- Change 3: the client page dropdown ----
{
  const html = readFileSync(new URL("../client.html", import.meta.url), "utf8");
  const a = html.indexOf("'<select id=\"sourceSel\"");
  const b = html.indexOf("</select></div>';", a);
  check("the dropdown source is found on the client page", a > 0 && b > a);
  const snippet = html.slice(a, b + "</select></div>'".length);
  const build = (source) => new Function("loginSecurity", "t", "return " + snippet + ";")({ source: source }, (pt, en) => en);
  const pick = (out) => { const m = out.match(/<option value="([a-z_]+)" selected>/g) || []; return m.map((x) => x.match(/value="([a-z_]+)"/)[1]); };
  check("public_signup is selected when that is the stored value", pick(build("public_signup")).join() === "public_signup");
  check("apex_direct keeps the first option", pick(build("apex_direct")).join() === "apex_direct");
  check("an empty value keeps the first option", pick(build(null)).join() === "apex_direct");
  check("opening the page saves nothing: the save runs only on a change", /<select id="sourceSel" onchange="saveSource\(\)">/.test(html) && html.split("saveSource()").length === 3);
  check("the page reads the stored value from the server answer", /loginSecurity\.source = results\[1\] && results\[1\]\.source/.test(html));
}
{
  const w = await amountWorld();
  w.d.x("INSERT INTO login_business_meta (client_id, source, updated_at) VALUES (?, 'public_signup', datetime('now'))", w.CID);
  const r = await w.req("GET", "/api/gm/clients/" + w.CID + "/seat-usage", undefined, { who: "dev" });
  check("the seat usage answer carries the stored source", r.status === 200 && r.json && r.json.source === "public_signup", r.text);
}
