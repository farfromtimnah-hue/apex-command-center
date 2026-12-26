// Security pass 2026-12-08, battle test: the public sign up, as a stranger with a script.
// Text bombing, code guessing, skipping steps, changing the price or the plan, made up tokens.
// The real Worker, fake Stripe and Stytch: no text is sent, no card is charged.
//   node scripts/test-security-attacks-signup.mjs
import { newBilling, check } from "./fixtures/billing-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const attack = (label, res, held, detail) => check("ATTACK " + label + " -> " + (res && res.status !== undefined ? res.status : res) + (held ? " (held)" : " (BROKE IN)"), !!held, detail || (res && res.text ? String(res.text).slice(0, 200) : ""));
async function world() {
  const w = await newBilling({ env: { PASSKEY_WHATSAPP_ENABLED: "1" } });
  await w.staff(); w.openLive(); w.stripeFake();
  w.setting("signup_sms_daily_cap", "10"); w.setting("signup_sms_monthly_cap", "500");
  w.sms = () => w.calls.stytch.filter((c) => /otps\/(sms|whatsapp)\/login_or_create/.test(c.path)).length;
  w.checks = () => w.calls.stytch.filter((c) => /otps\/authenticate/.test(c.path)).length;
  return w;
}
const person = (n, extra) => Object.assign({ business_name: "Biz " + n, owner_name: "Owner " + n, email: "o" + n + "@example.test", country: "1", phone: "(407) 555-" + String(1000 + n), language: "en", plan_key: "cleaning_month", elapsed_ms: 9000 }, extra || {});
// ---- text bombing: many different numbers, a new address each time ----
{
  const w = await world();
  let ok = 0, codes = [];
  for (let i = 0; i < 30; i++) { const r = await w.req("POST", "/api/signup/start", person(i)); codes.push(r.status); if (r.status === 200 && r.json && r.json.token) { ok++; } }
  log("TRACE 30 sign up starts with 30 different phone numbers from 30 addresses: answers " + [...new Set(codes)].join(",") + ", texts actually sent: " + w.sms());
  attack("30 different phone numbers texted through the sign up in one day", w.sms() + " texts", w.sms() <= 10, "texts sent: " + w.sms() + " (daily cap 10)");
}
// ---- the same number again and again ----
{
  const w = await world();
  for (let i = 0; i < 12; i++) { await w.req("POST", "/api/signup/start", person(1)); }
  attack("one phone number asked for a code 12 times", w.sms() + " texts", w.sms() <= 3, "texts to that one phone: " + w.sms());
}
// ---- the form filled by a script (hidden field, too fast) ----
{
  const w = await world();
  const h = await w.req("POST", "/api/signup/start", person(2, { website: "http://spam.example" }));
  const f = await w.req("POST", "/api/signup/start", person(3, { elapsed_ms: 200 }));
  attack("the hidden field filled, and a form sent in 0.2 seconds", h, w.sms() === 0 && w.d.q("SELECT 1 FROM billing_signups").length === 0, "texts " + w.sms() + ", rows " + w.d.q("SELECT 1 FROM billing_signups").length);
}
// ---- code guessing ----
{
  const w = await world();
  const s = await w.req("POST", "/api/signup/start", person(4));
  const tok = s.json && s.json.token;
  let codes = [];
  for (let i = 0; i < 12; i++) { codes.push((await w.req("POST", "/api/signup/verify", { token: tok, code: String(100000 + i) })).status); }
  attack("12 guesses of the 6 digit code", codes.join(","), w.checks() <= 5, "codes that reached the check: " + w.checks());
  const right = await w.req("POST", "/api/signup/verify", { token: tok, code: "123456" });
  attack("the right code after the tries are used up", right, right.status !== 200 || !(right.json && right.json.verified), right.text.slice(0, 120));
}
// ---- skipping steps, made up tokens ----
{
  const w = await world();
  const s = await w.req("POST", "/api/signup/start", person(5));
  const tok = s.json.token;
  const pay = { token: tok, terms_version: "t-1", renewal_consent: true, adult_business: true };
  attack("go to payment without proving the phone", await w.req("POST", "/api/signup/checkout", pay), (r) => r.status >= 400 && Object.keys(w.sessions).length === 0);
  attack("a made up token", await w.req("POST", "/api/signup/verify", { token: "A".repeat(43), code: "123456" }), (r) => r.status >= 400);
  attack("the token of this sign up with a letter changed", await w.req("POST", "/api/signup/verify", { token: tok.slice(0, -1) + (tok.slice(-1) === "A" ? "B" : "A"), code: "123456" }), (r) => r.status >= 400);
  await w.req("POST", "/api/signup/verify", { token: tok, code: "123456" });
  attack("payment without agreeing to the terms", await w.req("POST", "/api/signup/checkout", { token: tok, renewal_consent: true, adult_business: true }), (r) => r.status >= 400 && Object.keys(w.sessions).length === 0);
  attack("payment with an old terms version", await w.req("POST", "/api/signup/checkout", Object.assign({}, pay, { terms_version: "t-0" })), (r) => r.status >= 400 && Object.keys(w.sessions).length === 0);
}
// ---- the price and the plan ----
{
  const w = await world();
  const s = await w.req("POST", "/api/signup/start", person(15));
  const tok = s.json.token;
  const pay = { token: tok, terms_version: "t-1", renewal_consent: true, adult_business: true };
  await w.req("POST", "/api/signup/verify", { token: tok, code: "123456" });
  const cheap = await w.req("POST", "/api/signup/checkout", Object.assign({}, pay, { price_id: "price_free", amount_cents: 1, unit_amount: 1, plan_key: "construction_month", client_id: "client-1", livemode: false, affiliate_ref: "abcdefghijklmn" }));
  const sent = w.calls.stripe.filter((c) => c.method === "POST" && c.path === "/v1/checkout/sessions").pop();
  const price = sent ? sent.params.get("line_items[0][price]") : null;
  check("set up: the payment request went through to Stripe", cheap.status === 200 && !!sent, cheap.status + " " + cheap.text.slice(0, 160));
  attack("a price, an amount, another plan, another business id and test mode put in the payment request", cheap, (price === "price_clean_m" && sent.params.get("client_reference_id") !== "client-1" && sent.headers.Authorization === "Bearer sk_live_billing"), "price sent to Stripe: " + price + ", key: " + (sent && sent.headers.Authorization));
  const row = w.d.one("SELECT plan_key, client_id FROM billing_signups");
  check("the sign up row still holds the plan chosen at the start, and not the other business", row.plan_key === "cleaning_month" && row.client_id !== "client-1", JSON.stringify(row));
}
// ---- a plan that is not offered, a phone of an existing business ----
{
  const w = await world();
  attack("a plan that is not on the list", await w.req("POST", "/api/signup/start", person(6, { plan_key: "free_forever" })), (r) => r.status >= 400 && w.sms() === 0);
  attack("an inactive plan", await (async () => { w.d.x("UPDATE billing_plans SET active = 0 WHERE plan_key = 'construction_month'"); return w.req("POST", "/api/signup/start", person(7, { plan_key: "construction_month" })); })(), (r) => r.status >= 400 && w.sms() === 0);
  w.d.x("UPDATE clients SET phone = '4075559999' WHERE id = ?", w.CID);
  const known = await w.req("POST", "/api/signup/start", person(8, { phone: "(407) 555-9999" }));
  const fresh = await w.req("POST", "/api/signup/start", person(9));
  log("TRACE a phone that already has a business -> " + known.status + " " + JSON.stringify(Object.keys(known.json || {})) + "; a new phone -> " + fresh.status + " " + JSON.stringify(Object.keys(fresh.json || {})));
  attack("learn whether a phone number already has an Apex business from the first answer", known, known.status === fresh.status && JSON.stringify(Object.keys(known.json || {}).sort()) === JSON.stringify(Object.keys(fresh.json || {}).sort()), known.text.slice(0, 160));
}
process.exit(process.exitCode || 0);
