// Pay first sign up: only the kind of work, then Stripe; the account is set up after payment.
// The REAL Worker through its default export fetch, in memory. Stripe and Stytch are stand ins.
//
//   node scripts/test-signup-pay-first.mjs
import { newBilling, check, sha } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const WORD = "preview-word-123456";

async function world(env) {
  const w = await newBilling({ env: Object.assign({ SIGNUP_PREVIEW_WORD: WORD }, env || {}) });
  w.openSandbox(["+14075550123"]); w.stripeFake(); await w.staff();
  let n = 0;
  w.post = (path, body, o) => w.req("POST", path, body, Object.assign({ ip: "203.0.113." + (++n % 250 + 1) }, o || {}));
  w.go = (extra) => w.post("/api/signup/go", Object.assign({ plan_key: "cleaning_month", language: "en", work: "Cleaning", website: "", preview: WORD }, extra || {}));
  w.row = () => w.d.one("SELECT * FROM billing_signups ORDER BY rowid DESC");
  w.paid = (session, o) => {
    o = o || {};
    w.pay(session);
    w.sessions[session].customer_details = { name: o.name || "Ana Souza", email: o.email || "ana@example.test", phone: o.phone === undefined ? "+14075550123" : o.phone };
    w.sessions[session].custom_fields = [{ key: "business", text: { value: o.business || "Sparkle Cleaning" } }];
  };
  w.buy = async (extra, payer) => { const g = await w.go(extra); const session = Object.keys(w.sessions).pop(); w.paid(session, payer); return { g, session }; };
  w.setup = (body) => w.post("/api/signup/setup", body);
  return w;
}

{
  const w = await world();
  const g = await w.go({ affiliate_via: "website" });
  const sent = w.calls.stripe.filter((c) => c.method === "POST" && c.path === "/v1/checkout/sessions")[0];
  const P = sent.params;
  check("go: one tap answers with the Stripe page, no text code and no account", g.status === 200 && /^https:/.test(g.json.checkout_url) && w.calls.stytch.length === 0 && !w.d.one("SELECT 1 AS x FROM clients WHERE id = ?", w.row().client_id), g.text);
  check("go: Stripe collects the number, the business name, the terms box, and keeps the promo code box",
    P.get("phone_number_collection[enabled]") === "true" && P.get("custom_fields[0][key]") === "business" && P.get("custom_fields[0][optional]") === "true" &&
    P.get("consent_collection[terms_of_service]") === "required" && P.get("allow_promotion_codes") === "true");
  check("go: the terms box names both pages, the renewal, and 18 or older", /example\.test\/terms/.test(P.get("custom_text[terms_of_service_acceptance][message]")) && /example\.test\/privacy/.test(P.get("custom_text[terms_of_service_acceptance][message]")) && /renews automatically every month/.test(P.get("custom_text[terms_of_service_acceptance][message]")) && /18 or older/.test(P.get("custom_text[terms_of_service_acceptance][message]")));
  check("go: with texting off, no promise of a text is shown", !/text a setup link/.test(P.toString()) && !/setup link/.test(decodeURIComponent(sent.body)));
  check("go: success and cancel pages come from the sign up page address", P.get("success_url") === "https://start.example.test/pay.html?paid=1&session_id={CHECKOUT_SESSION_ID}" && P.get("cancel_url") === "https://start.example.test/pay.html?canceled=1");
  const pt = await w.go({ language: "pt" });
  check("go: Portuguese returns to the Portuguese page", w.calls.stripe.filter((c) => c.path === "/v1/checkout/sessions").pop().params.get("success_url").indexOf("https://start.example.test/pt/pay.html") === 0 && pt.status === 200);
  check("go: a second visitor is not blocked by the first open payment page", pt.status === 200 && w.d.one("SELECT COUNT(*) AS c FROM billing_signups WHERE state = 'checkout'").c === 2);
  check("go: an unknown plan and a filled trap field are refused", (await w.go({ plan_key: "nope" })).status === 400 && (await w.go({ website: "x" })).status === 400);
  // Forty pages from one address today already; the short ten minute limit is a separate one, so they are placed directly.
  for (let i = 0; i < 40; i++) {
    w.d.x("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, phone_e164, agreed_ip, created_at) VALUES (?, 'signup', ?, ?, 0, 'expired', 'cleaning_month', ?, '203.0.113.77', ?)",
      "seed-" + i, "su-seed-" + i, "p-seed-" + i, "none:seed-" + i, new Date().toISOString());
  }
  const last = await w.post("/api/signup/go", { plan_key: "cleaning_month", language: "en", website: "", preview: WORD }, { ip: "203.0.113.77" });
  check("go: one address cannot open more than forty payment pages a day", last.status === 429, last.text);
  const other = await w.post("/api/signup/go", { plan_key: "cleaning_month", language: "en", website: "", preview: WORD }, { ip: "203.0.113.78" });
  check("go: another address is not held back", other.status === 200, other.text);
  const closed = await w.go({ preview: "" });
  check("go: closed when sign up is closed", closed.status === 400 && closed.json.code === "not_open");
}

{
  const w = await world();
  const orig = w.fake.stripe;
  w.fake.stripe = async (rec) => rec.method === "POST" && rec.path === "/v1/checkout/sessions" && rec.params.get("consent_collection[terms_of_service]")
    ? { status: 400, json: { error: { message: "You cannot collect consent to your terms of service unless a URL is set" } } } : orig(rec);
  const g = await w.go();
  const last = w.calls.stripe.filter((c) => c.path === "/v1/checkout/sessions").pop().params;
  check("go: if Stripe refuses the terms box the payment page still opens and states the agreement", g.status === 200 && !last.get("consent_collection[terms_of_service]") && /By subscribing you agree to/.test(last.get("custom_text[submit][message]")), g.text);
}

{
  const w = await world();
  const { session } = await w.buy();
  w.sessions[session].payment_status = "unpaid";
  const no = await w.setup({ session_id: session });
  check("setup: an unpaid session makes nothing", no.json.code === "not_paid" && !w.d.one("SELECT 1 AS x FROM clients WHERE id = ?", w.row().client_id), no.text);
  w.sessions[session].payment_status = "paid";
  check("setup: a made up session id is refused", (await w.setup({ session_id: "cs_test_999" })).json.code === "session_unknown");
  const s = await w.setup({ session_id: session });
  const row = w.row();
  const person = w.d.one("SELECT * FROM login_people WHERE id = ?", row.person_id);
  const client = w.d.one("SELECT * FROM clients WHERE id = ?", row.client_id);
  check("setup: paid, so the business and owner are made from what Stripe collected", s.status === 200 && s.json.ready && client.name === "Sparkle Cleaning" && person.phone_e164 === "+14075550123" && person.display_name === "Ana Souza" && row.state === "done", s.text);
  check("setup: a passkey link is handed to the page, and the payer's email is kept off the business", /^[A-Za-z0-9_\-]{20,}$/.test(s.json.invite) && s.json.can_text === true && row.email === "ana@example.test" && !client.email);
  const again = await w.setup({ session_id: session, have_invite: true });
  check("setup: coming back before finishing leads to setup again, with no new charge", again.json.ready === true && !again.json.invite && w.calls.stripe.filter((c) => c.path === "/v1/checkout/sessions" && c.method === "POST").length === 1);

  const send = await w.post("/api/passkey-invite/send-code", { t: s.json.invite });
  check("setup: the code goes to the number from Stripe", send.status === 200 && w.calls.stytch.some((c) => /sms\/login_or_create/.test(c.path) && c.body.phone_number === "+14075550123"), send.text);

  const fix = await w.post("/api/signup/setup-phone", { session_id: session, country: "1", phone: "407 555 0199" });
  check("setup: a number typed wrong can be changed", fix.status === 200 && w.d.one("SELECT phone_e164 FROM login_people WHERE id = ?", row.person_id).phone_e164 === "+14075550199" && !!fix.json.invite, fix.text);

  const reg = await w.post("/api/signup/setup-password", { session_id: session, username: "4075550123", password: "Quiet-Harbor-Lamp-42" });
  check("setup: there is no password way in, and no password login is made", reg.status === 404 && w.d.one("SELECT COUNT(*) AS c FROM client_logins WHERE client_id = ?", row.client_id).c === 0, reg.text);
  w.d.x("UPDATE login_people SET status = 'active' WHERE id = ?", row.person_id);
  check("setup: once finished, the same link only says it is done", (await w.setup({ session_id: session })).json.done === true);
}

{
  const w = await world();
  const { session } = await w.buy();
  const hook = await w.hook(w.completedEvent(session));
  const row = w.row();
  check("webhook: the account is made even if the browser never comes back", hook.status === 200 && row.state === "done" && !!w.d.one("SELECT 1 AS x FROM clients WHERE id = ?", row.client_id), hook.text);
  // Lost the return page: the phone number on the payment gets them back (the existing recover routes).
  const rs = await w.post("/api/signup/recover/start", { country: "1", phone: "407 555 0123" });
  const rv = await w.post("/api/signup/recover/verify", { country: "1", phone: "407 555 0123", code: "123456" });
  check("lost page: the phone number from the payment leads back to setup", rs.status === 200 && /invite-login\.html\?t=/.test((rv.json && rv.json.invite_url) || ""), rs.text + " " + rv.text);
  w.d.x("UPDATE billing_signups SET livemode = 1, created_at = ?", new Date(Date.now() - 40 * 60000).toISOString());
  await w.W.signupUnfinishedPaid(w.env); await w.W.signupUnfinishedPaid(w.env);
  check("paid and unfinished: the admins are told once", w.d.q("SELECT 1 FROM billing_alerts WHERE ref = 'paid' AND kind = 'signup_unfinished'").length === 1);
  w.d.x("UPDATE billing_signups SET livemode = 0, created_at = ?", new Date().toISOString());
  const list = await w.req("GET", "/api/billing/admin/setup-pending", undefined, { who: "dev" });
  // sandbox rows are left out of the staff list; make it a live one to read it
  w.d.x("UPDATE billing_signups SET livemode = 1");
  const live = await w.req("GET", "/api/billing/admin/setup-pending", undefined, { who: "dev" });
  const it = live.json.items[0];
  check("staff: the live list shows who paid and has not finished", list.status === 200 && list.json.items.length === 0 && live.json.items.length === 1 && it.email === "ana@example.test" && it.phone === "+14075550123" && it.business === "Sparkle Cleaning", live.text);
  check("staff: nobody else reads it", (await w.req("GET", "/api/billing/admin/setup-pending")).status === 401 && [401, 403].includes((await w.req("GET", "/api/billing/admin/setup-pending", undefined, { who: "other" })).status), String((await w.req("GET", "/api/billing/admin/setup-pending", undefined, { who: "other" })).status) + "," + String((await w.req("GET", "/api/billing/admin/setup-pending")).status));
  const link = await w.post("/api/billing/admin/setup-link", { signup_id: it.signup_id }, { who: "dev" });
  const key = String(link.json.url).split("#k=")[1];
  check("staff: a setup link works without the session id", !!key && (await w.setup({ key: key })).json.ready === true, link.text);
  w.d.x("UPDATE billing_signups SET claim_expires_at = '2020-01-01T00:00:00.000Z'");
  check("staff: an old link says it expired", (await w.setup({ key: key })).json.code === "link_expired");
}

{
  // A number that is already on another business never blocks a payer and never joins that business.
  const w = await world();
  w.d.x("INSERT INTO clients (id, name, phone, status, plan) VALUES ('old-1', 'Old Business', '+14075550123', 'active', 'consulting')");
  const { session } = await w.buy();
  const s = await w.setup({ session_id: session });
  const row = w.row();
  check("existing number: the payer gets their own new business and staff are told", s.json.ready === true && row.client_id !== "old-1" && !!w.d.one("SELECT 1 AS x FROM billing_alerts WHERE kind IN ('duplicate_phone', 'wants_convert')"), s.text);
  const two = await w.buy();
  const s2 = await w.setup({ session_id: two.session });
  check("existing number: a second purchase with the same number also finishes", s2.json.ready === true, s2.text);
}

{
  // A Brazil number cannot get a code yet: the page is told, and another number can be given.
  const w = await world();
  const { session } = await w.buy({}, { phone: "+5511987654321" });
  const s = await w.setup({ session_id: session });
  check("Brazil number: no code is offered", s.json.ready === true && s.json.can_text === false && !s.json.invite, s.text);
  check("Brazil number: the admins are told", w.d.q("SELECT kind FROM billing_alerts WHERE kind = 'brazil_signup'").length === 1, JSON.stringify(w.d.q("SELECT kind FROM billing_alerts")));
  await w.go({}); await w.req("POST", "/api/signup/go", { plan_key: "cleaning_month", language: "pt", website: "", preview: WORD }, { ip: "203.0.113.200", headers: { "CF-IPCountry": "BR" } });
  check("Brazil visitor reaching payment: the admins are told", w.d.q("SELECT 1 FROM billing_alerts WHERE subject_id = 'brazil-visit'").length === 1);
  const fix = await w.post("/api/signup/setup-phone", { session_id: session, country: "1", phone: "407 555 0188" });
  check("Brazil number: a US number finishes it", fix.json.can_text === true && !!fix.json.invite, fix.text);
}

{
  // The building package's first year price: a Stripe discount, stated with the price that follows it.
  const w = await world({ COUPON_CONSTRUCTION_MONTH: "apex247-y1-month" });
  w.plan("construction_247_month", "construction", 5, "month", 5, "price_full_m", false, false);
  check("year one: a page still open on the $249 plan is refused", (await w.go({ plan_key: "construction_month" })).json.code === "plan_unknown");
  await w.go({ plan_key: "construction_247_month" });
  const P = w.calls.stripe.filter((c) => c.path === "/v1/checkout/sessions").pop().params;
  check("year one: the discount is applied, without the promo code box", P.get("discounts[0][coupon]") === "apex247-y1-month" && P.get("line_items[0][price]") === "price_full_m" && !P.has("allow_promotion_codes"), P.toString().slice(0, 300));
  check("year one: both the box and the pay button text state the year two price", /\$197 a month for the first 12 months, then \$247 a month/.test(P.get("custom_text[terms_of_service_acceptance][message]")) && /then \$247 a month/.test(P.get("custom_text[submit][message]")));
  await w.go({ plan_key: "cleaning_month" });
  const C = w.calls.stripe.filter((c) => c.path === "/v1/checkout/sessions").pop().params;
  check("year one: cleaning is unchanged", !C.has("discounts[0][coupon]") && C.get("allow_promotion_codes") === "true" && !/\$197/.test(C.toString()));
}

{
  // The bottom package: sold only here, at its own price with its own discount, and recorded on the buyer.
  const w = await world({ COUPON_STARTER_MONTH: "apex-starter147-y1-month" });
  w.plan("starter_147_month", "construction", 5, "month", 5, "price_start_m", false, false);
  w.plan("starter_147_year", "construction", 5, "year", 5, "price_start_y", false, false);
  const st = await w.req("GET", "/api/signup/status?preview=" + WORD);
  check("starter: the old sign up and the app never list it", !/starter/.test(st.text), st.text.slice(0, 300));
  const g = await w.go({ plan_key: "starter_147_month" });
  const P = w.calls.stripe.filter((c) => c.path === "/v1/checkout/sessions").pop().params;
  check("starter: its price and discount, with the year two price stated", g.status === 200 && P.get("line_items[0][price]") === "price_start_m" && P.get("discounts[0][coupon]") === "apex-starter147-y1-month" && /then \$147 a month/.test(P.get("custom_text[submit][message]")), g.text);
  check("starter: never sold without its discount", (await w.go({ plan_key: "starter_147_year" })).json.code === "plan_unknown");
  const session = Object.keys(w.sessions).pop(); w.paid(session);
  const s = await w.setup({ session_id: session });
  const acct = w.d.one("SELECT plan_key FROM billing_accounts WHERE client_id = ?", w.row().client_id);
  check("starter: the buyer is recorded as this package", s.json.ready === true && w.row().plan_key === "starter_147_month" && !!acct && acct.plan_key === "starter_147_month", s.text + " " + JSON.stringify(acct));
}

{
  // A partner's link: the ref sent from the page is the credit on the finished business.
  const w = await world();
  w.d.x("INSERT INTO apex_partners (id, name, plan, referral_slug) VALUES ('p-1', 'Partner One', 'business_system', 'yeraxfdddxpz5b')");
  const { session } = await w.buy({ affiliate_ref: "yeraxfdddxpz5b" });
  await w.setup({ session_id: session });
  const c = w.d.one("SELECT source_type, referred_by_partner_id FROM clients WHERE id = ?", w.row().client_id);
  check("partner: the business is credited to the link's owner", !!c && c.source_type === "partner" && c.referred_by_partner_id === "p-1", JSON.stringify(c));
}

{
  // The backup text stays off unless switched on; switched on, it goes once, with the approved words.
  for (const on of [false, true]) {
    const sends = [];
    const w = await world(Object.assign({ TWILIO_ACCOUNT_SID: "AC1", TWILIO_API_KEY_SID: "SK1", TWILIO_API_KEY_SECRET: "s", TWILIO_MESSAGING_SERVICE_SID: "MG1" }, on ? { SETUP_TEXT_ENABLED: "1" } : {}));
    const { session } = await w.buy();
    await w.setup({ session_id: session });
    w.d.x("UPDATE billing_signups SET livemode = 1, created_at = ?", new Date(Date.now() - 30 * 60000).toISOString());
    const real = globalThis.fetch;
    globalThis.fetch = async (u, init) => String(u).indexOf("api.twilio.com") !== -1 ? (sends.push(new URLSearchParams(String(init.body))), new Response('{"sid":"SM1"}', { status: 201 })) : real(u, init);
    await w.W.signupSetupTexts(w.env); await w.W.signupSetupTexts(w.env);
    globalThis.fetch = real;
    if (!on) { check("text: off, nothing is sent", sends.length === 0); continue; }
    check("text: on, sent once to the payer, with the approved words and a link", sends.length === 1 && sends[0].get("To") === "+14075550123" &&
      /^Apex: your payment went through\. Finish setting up your sign in here: https:\/\/start\.example\.test\/pay\.html#k=\S+ Reply STOP to opt out\.$/.test(sends[0].get("Body")), sends.map((x) => x.get("Body")).join(" | "));
  }
}
