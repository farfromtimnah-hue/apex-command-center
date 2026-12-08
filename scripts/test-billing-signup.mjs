// Phase S3: public sign up and account creation. The REAL Worker through its
// default export fetch, in memory. Stripe and Stytch are stand ins (shapes
// written from the docs, unproven). Nothing real is called or sent.
//
//   node scripts/test-billing-signup.mjs
import { newBilling, check, sha } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};

const PHONE = "+14075550123";
const ORIGIN = "https://start.example.test";
const GENERIC_EN = "Unable to process your request.";
const GENERIC_PT = "Não foi possível processar sua solicitação.";
const SAVE_EN = "Could not save. Try again.";
const SAVE_PT = "Não foi possível salvar. Tente novamente.";
const bad5xx = [];
let RID = 0;

async function world(o) {
  o = o || {};
  const w = await newBilling({ env: Object.assign({ PASSKEY_WHATSAPP_ENABLED: "1" }, o.env || {}) });
  w.openSandbox(o.phones || [PHONE, "+5511987654321"]);
  w.stripeFake(); await w.staff();
  const base = w.req;
  w.post = async function (path, body, oo) {
    oo = oo || {};
    const r = await base("POST", path, body, Object.assign({ ip: "198.51.100." + (++RID % 250 + 1) }, oo));
    if (r.status >= 500) { bad5xx.push(path + " " + r.status); }
    return r;
  };
  w.start = function (extra, oo) {
    return w.post("/api/signup/start", Object.assign({ business_name: "Sparkle Cleaning", owner_name: "Ana Souza", email: "ana@example.test", country: "1", phone: "(407) 555-0123",
      language: "en", plan_key: "cleaning_month", website: "", elapsed_ms: 9000 }, extra || {}), oo);
  };
  w.verify = (token, code, oo) => w.post("/api/signup/verify", { token: token, code: code || "123456" }, oo);
  w.checkout = (token, oo) => w.post("/api/signup/checkout", { token: token, terms_version: "t-1", renewal_consent: true, adult_business: true }, oo);
  w.finish = (token, session, oo) => w.post("/api/signup/finish", { token: token, session_id: session }, oo);
  w.row = (id) => id ? w.d.one("SELECT * FROM billing_signups WHERE id = ?", id) : w.d.one("SELECT * FROM billing_signups ORDER BY created_at DESC, rowid DESC");
  w.clients = (id) => w.d.q("SELECT * FROM clients WHERE id = ?", id);
  // A fresh token for the same row (the per token allowance is 8 calls in 10 minutes).
  w.rotate = function () { const tok = "R" + sha(String(Math.random())).slice(0, 42); w.d.x("UPDATE billing_signups SET claim_token = ?", sha(tok)); return tok; };
  w.coolOff = () => w.d.x("UPDATE billing_signups SET last_send_at = '2020-01-01T00:00:00.000Z'");
  // A signed up and verified person, ready for checkout.
  w.ready = async function (extra) {
    const s = await w.start(extra); const t = s.json && s.json.token;
    const v = await w.verify(t);
    return { token: t, start: s, verify: v, id: w.row() && w.row().id };
  };
  w.paid = async function (extra) {
    const r = await w.ready(extra);
    const c = await w.checkout(r.token);
    r.session = Object.keys(w.sessions).pop();
    w.pay(r.session);
    r.checkout = c; return r;
  };
  return w;
}
const count = (w, sql, ...a) => w.d.one(sql, ...a).c;

// ============ /start: input, country, phone ============
{
  const w = await world();
  const r0 = await w.start({ country: undefined });
  const r1 = await w.start({ country: "44" });
  const r2 = await w.start({ country: 1 });
  const r3 = await w.start({ phone: "+14075550123" });
  const r4 = await w.start({ phone: "0014075550123" });
  const r5 = await w.start({ phone: "" });
  const r6 = await w.start({ business_name: "" });
  const r7 = await w.start({ email: "not an email" });
  const r8 = await w.start({ language: "es" });
  const r9 = await w.start({ plan_key: "nope_plan" });
  const r10 = await w.start({ owner_name: "x".repeat(300) });
  check("start: a missing country, another country, a number as country are refused with 400", [r0, r1, r2].every((r) => r.status === 400), [r0, r1, r2].map((r) => r.status).join());
  check("start: a phone that begins with + or 00, or is empty, is refused (never repaired)", [r3, r4, r5].every((r) => r.status === 400));
  check("start: a missing business, owner, email, language or an unknown plan is refused", [r6, r7, r8, r9, r10].every((r) => r.status === 400), [r6, r7, r8, r9, r10].map((r) => r.status).join());
  check("start: every refusal happened before anything was saved, sent or asked of Stripe", count(w, "SELECT COUNT(*) AS c FROM billing_signups") === 0 && w.calls.stytch.length === 0 && w.calls.stripe.length === 0);
  check("start: a refused answer is the generic refusal or the existing phone sentence, with no screen text of its own", [r0, r6, r9].every((r) => r.json.error_en === GENERIC_EN && r.json.error_pt === GENERIC_PT && typeof r.json.code === "string"), JSON.stringify(r6.json));
  const ok = await w.start();
  check("start: country 1 and a typed (407) 555-0123 build +14075550123", ok.status === 200 && w.row().phone_e164 === "+14075550123" && /^[A-Za-z0-9_-]{43}$/.test(ok.json.token), ok.text);
  check("start: the code went by text (sms endpoint) to that number", w.calls.stytch.length === 1 && /\/otps\/sms\/login_or_create$/.test(w.calls.stytch[0].path) && w.calls.stytch[0].body.phone_number === "+14075550123");
  check("start: only the SHA-256 of the token is stored, valid for 24 hours", w.row().claim_token === sha(ok.json.token) && Math.abs(Date.parse(w.row().claim_expires_at) - (Date.now() + 86400000)) < 60000 && JSON.stringify(w.row()).indexOf(ok.json.token) === -1);
  check("start: the row starts in 'started' with the chosen plan, fixed client and person ids and an affiliate untouched", w.row().state === "started" && w.row().plan_key === "cleaning_month" && w.row().kind === "signup" && !!w.row().client_id && !!w.row().person_id && w.row().livemode === 0);
  w.coolOff();
  const br = await w.start({ country: "55", phone: "(11) 98765-4321" });
  check("start: country 55 builds +5511987654321 and the code goes by WhatsApp", br.status === 200 && w.row(w.d.q("SELECT id FROM billing_signups ORDER BY rowid DESC")[0].id).phone_e164 === "+5511987654321" && /\/otps\/whatsapp\/login_or_create$/.test(w.calls.stytch[w.calls.stytch.length - 1].path), br.text);
}
{
  const w = await world();
  const a = await w.start({ country: "55", phone: "(11) 8765-4321" });
  const b = await w.start({ country: "55", phone: "(11) 88765-4321" });
  const c = await w.start({ country: "55", phone: "11 7 8765 4321" });
  check("start: a 10 digit Brazil number and an 11 digit one without a 9 after the area code are refused", [a, b, c].every((r) => r.status === 400) && count(w, "SELECT COUNT(*) AS c FROM billing_signups") === 0 && w.calls.stytch.length === 0, [a, b, c].map((r) => r.status).join());
  check("start: and the answer is the existing phone sentence (passkeyPhoneError)", a.json.error_en === "Invalid phone number. Use the country code (+1 or +55) and the full number.", a.text);
}
{
  const w = await world({ env: { PASSKEY_WHATSAPP_ENABLED: "0" } });
  const r = await w.start({ country: "55", phone: "(11) 98765-4321" });
  check("start: +55 with WhatsApp off answers the existing soon message before anything is saved or sent", r.status === 400 && r.json.error_en === "Brazilian numbers will be available soon (WhatsApp)." && count(w, "SELECT COUNT(*) AS c FROM billing_signups") === 0 && w.calls.stytch.length === 0, r.text);
}
{
  const w = await world();
  const h1 = await w.start({ website: "http://spam.test" });
  const h2 = await w.start({ elapsed_ms: 1200 });
  const real = await w.start();
  check("start: the hidden field and a too fast form get a fake success with the same shape, a token that is not stored, no code", h1.status === 200 && h2.status === 200 && Object.keys(h1.json).sort().join() === Object.keys(real.json).sort().join() && /^[A-Za-z0-9_-]{43}$/.test(h1.json.token) && w.d.q("SELECT 1 FROM billing_signups WHERE claim_token IN (?, ?)", sha(h1.json.token), sha(h2.json.token)).length === 0 && w.calls.stytch.length === 1, JSON.stringify([h1.json, real.json]));
}
{
  const w = await world();
  const r = await w.start({ phone: "(407) 555-0188" });
  check("start: a phone that is not on the sandbox list is refused while sign up is in sandbox mode (not_open, 400, nothing sent)", r.status === 400 && r.json.code === "not_open" && w.calls.stytch.length === 0 && count(w, "SELECT COUNT(*) AS c FROM billing_signups") === 0, r.text);
  const w2 = await newBilling(); w2.openSandbox([PHONE]); await w2.staff();
  const s = await w2.req("GET", "/api/signup/status");
  check("status: still open:false to the public while the listed phone can sign up", s.json.open === false);
  const w3 = await world(); w3.d.x("DELETE FROM billing_settings WHERE key = 'terms_version'");
  const c = await w3.start();
  check("start: when any item is missing it is not_open even for a listed phone", c.status === 400 && c.json.code === "not_open" && w3.calls.stytch.length === 0);
}
{
  const w = await world();
  const a = await w.start(); const t1 = a.json.token; const row1 = w.row().id;
  w.coolOff();
  const b = await w.start({ token: t1, business_name: "Sparkle Two", language: "pt" });
  check("start: a valid token for a started row updates that row (one row, same token works)", b.status === 200 && count(w, "SELECT COUNT(*) AS c FROM billing_signups") === 1 && w.row(row1).business_name === "Sparkle Two" && w.row(row1).language === "pt" && b.json.token === t1, b.text);
  await w.verify(t1);
  check("start: verify marks the phone verified", !!w.row(row1).phone_verified_at && w.row(row1).state === "verified");
  w.coolOff();
  const c = await w.start({ token: t1, country: "55", phone: "(11) 98765-4321" });
  check("start: changing the phone on a verified row clears phone_verified_at and goes back to started", c.status === 200 && w.row(row1).phone_verified_at === null && w.row(row1).state === "started" && w.row(row1).phone_e164 === "+5511987654321" && count(w, "SELECT COUNT(*) AS c FROM billing_signups") === 1, c.text);
  const d2 = await w.start({ token: "A".repeat(43) });
  check("start: an unknown token inserts a new row instead", d2.status === 200 && count(w, "SELECT COUNT(*) AS c FROM billing_signups") === 2, d2.text + " " + w.d.q("SELECT phone_hash, channel FROM login_code_sends").length);
}

// ============ /verify ============
{
  const w = await world();
  const s = await w.start(); const t = s.json.token;
  const v0 = await w.verify("B".repeat(43));
  const v1 = await w.verify(t, "000000");
  const v2 = await w.verify(t, "12ab");
  check("verify: an unknown token is session_unknown, a wrong code is code_wrong, a code of the wrong shape is refused, all 400 with the generic words", v0.status === 400 && v0.json.code === "session_unknown" && v1.status === 400 && v1.json.code === "code_wrong" && v2.status === 400 && v1.json.error_en === GENERIC_EN, [v0.text, v1.text, v2.text].join(" | "));
  check("verify: a wrong code counts one failure in the row", w.row().code_failures === 1);
  for (let i = 0; i < 6; i++) { await w.verify(t, "000000"); }
  const locked = await w.verify(t, "123456");
  check("verify: after 5 failures even the right code is refused (the row is locked)", w.row().code_failures === 5 && locked.status >= 400 && locked.status < 500 && !w.row().phone_verified_at, locked.text);
}
{
  const w = await world();
  const s = await w.start(); const t = s.json.token;
  // The Stytch user for the code is not the user the row holds.
  w.fake.stytch = async (rec) => /authenticate/.test(rec.path) ? { json: { user_id: "user-someone-else" } } : { json: { phone_id: "phone-1", user_id: "user-1" } };
  const v = await w.verify(t);
  check("verify: a returned Stytch user that is not the row's user is refused", v.status === 400 && v.json.code === "code_wrong" && !w.row().phone_verified_at, v.text);
}
{
  const w = await world();
  const s = await w.start(); const t = s.json.token;
  w.d.x("UPDATE billing_signups SET claim_expires_at = '2020-01-01T00:00:00.000Z'");
  const v = await w.verify(t);
  check("verify: an expired token is session_unknown", v.status === 400 && v.json.code === "session_unknown");
}

// ============ the phone ownership check ============
{
  // At /start a match and a non match look the same; only /verify tells the verified holder.
  const a = await world();
  a.d.x("INSERT INTO clients (id, name, plan, status, phone) VALUES ('own1', 'Existing Biz', 'business_system', 'active', '(407) 555-0123')");
  a.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status) VALUES ('own-p', 'own1', 'client', 'Owner', '+14075550123', 'active')");
  const sa = await a.start();
  const aSends = a.calls.stytch.length;
  const va = await a.verify(sa.json.token);
  check("ownership: /verify tells the verified holder (account_exists, 409) and creates nothing", va.status === 409 && va.json.code === "account_exists" && a.clients(a.row().client_id).length === 0, va.text);
  check("ownership: the match alerts duplicate_phone naming the business", a.d.q("SELECT * FROM billing_alerts WHERE kind = 'duplicate_phone'").length === 1 && a.d.one("SELECT client_id FROM billing_alerts").client_id === "own1");
  const co = await a.checkout(sa.json.token);
  check("ownership: and checkout is refused with no Stripe call", co.status >= 400 && co.status < 500 && a.calls.stripe.length === 0, co.text);
  const b = await world();
  const sb = await b.start();
  check("ownership: /start answers and sends the same for a match and a non match", sa.status === sb.status && Object.keys(sa.json).sort().join() === Object.keys(sb.json).sort().join() && aSends === 1 && b.calls.stytch.length === 1);
}
{
  const cases = [
    ["a clients.whatsapp", "INSERT INTO clients (id, name, plan, status, whatsapp) VALUES ('m1', 'WA Biz', 'consulting', 'active', '407.555.0123')"],
    ["a phone inside clients.contacts", "INSERT INTO clients (id, name, plan, status, contacts) VALUES ('m1', 'Contacts Biz', 'consulting', 'active', '[{\"name\":\"Bob\",\"phone\":\"1 (407) 555-0123\"}]')"],
    ["a whatsapp inside clients.contacts", "INSERT INTO clients (id, name, plan, status, contacts) VALUES ('m1', 'Contacts Biz', 'consulting', 'active', '[{\"name\":\"Bob\",\"phone\":\"3055550000\",\"whatsapp\":\"4075550123\"}]')"],
    ["a consulting owner with only a password login", "INSERT INTO clients (id, name, plan, status, phone) VALUES ('m1', 'Pwd Biz', 'consulting', 'active', '4075550123'); INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role) VALUES ('pwd-owner', 'm1', 'x', 0, 'client')"],
    ["a login_people owner who is disabled", "INSERT INTO clients (id, name, plan, status) VALUES ('m1', 'Off Biz', 'business_system', 'active'); INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status) VALUES ('m1p', 'm1', 'client', 'Off', '+14075550123', 'disabled')"],
    ["a lead that already has a login", "INSERT INTO clients (id, name, plan, status, phone) VALUES ('m1', 'Lead With Login', 'consulting', 'lead', '4075550123'); INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role) VALUES ('lead-login', 'm1', 'x', 0, 'client')"],
    ["a dormant business that is not a lead", "INSERT INTO clients (id, name, plan, status, phone) VALUES ('m1', 'Paused Biz', 'consulting', 'paused', '4075550123')"]
  ];
  let all = true, detail = "";
  for (const c of cases) {
    const w = await world();
    c[1].split("; ").forEach((q) => w.d.x(q));
    const s = await w.start(); const v = await w.verify(s.json.token);
    if (!(v.status === 409 && v.json.code === "account_exists" && w.clients(w.row().client_id).length === 0)) { all = false; detail += " [" + c[0] + ": " + v.status + " " + v.text.slice(0, 80) + "]"; }
  }
  check("ownership: a match in clients.phone/whatsapp/contacts, a consulting owner with a password login, a disabled owner, a lead with a login, a paused business all block", all, detail);
}
{
  const w = await world();
  w.d.x("INSERT INTO clients (id, name, plan, status, phone) VALUES ('lead1', 'Just A Lead', 'consulting', 'lead', '4075550123')");
  const s = await w.start(); const v = await w.verify(s.json.token);
  check("ownership: a lead only match does not block sign up", v.status === 200 && v.json.verified === true && !!w.row().phone_verified_at, v.text);
  const al = w.d.one("SELECT * FROM billing_alerts WHERE kind = 'duplicate_phone'");
  check("ownership: and raises duplicate_phone naming the lead", al && al.client_id === "lead1");
}
{
  const w = await world();
  w.d.x("INSERT INTO clients (id, name, plan, status, phone) VALUES ('off1', 'Turned Off Consulting', 'consulting', 'active', '4075550123')");
  w.d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role) VALUES ('off-owner', 'off1', 'x', 0, 'client')");
  w.d.x("INSERT INTO client_access_off (client_id, off_at, off_by, source) VALUES ('off1', datetime('now'), 'dev', 'test')");
  const s = await w.start(); await w.verify(s.json.token);
  check("ownership: a consulting business that is turned off raises wants_convert instead", w.d.q("SELECT kind FROM billing_alerts").map((r) => r.kind).join() === "wants_convert");
}
{
  const w = await world({ phones: ["+5511987654321"] });
  w.d.x("INSERT INTO clients (id, name, plan, status, phone) VALUES ('br1', 'Brasil Co', 'consulting', 'active', '(11) 8765-4321')");
  w.d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role) VALUES ('br-owner', 'br1', 'x', 0, 'client')");
  const s = await w.start({ country: "55", phone: "(11) 98765-4321" }); const v = await w.verify(s.json.token);
  check("ownership: a stored 10 digit Brazil number still matches the typed 11 digit one (a 9 inserted after the area code)", v.status === 409 && v.json.code === "account_exists", v.text);
  const own = await w.W.signupOwnerMatch(w.env, "+5511987654321", { clientId: "none", personId: "none" });
  const own2 = await w.W.signupOwnerMatch(w.env, "+5511987654321", { clientId: "br1", personId: "none" });
  check("ownership: the signup's own client id is left out of the check", own && own.client_id === "br1" && !own2);
}

// ============ the code limits ============
{
  const w = await world();
  const s = await w.start();
  const again = await w.start({ token: s.json.token });
  check("limits: a second code within 60 seconds is refused (429) and not sent", again.status === 429 && w.calls.stytch.length === 1, again.text);
  for (let i = 0; i < 2; i++) { w.coolOff(); await w.start({ token: s.json.token }); }
  w.coolOff();
  const fourth = await w.start({ token: s.json.token });
  check("limits: at most 3 codes per sign up", fourth.status === 429 && w.calls.stytch.length === 3, String(w.calls.stytch.length));
}
{
  const w = await world({ phones: [PHONE] });
  const h = sha(PHONE);
  for (let i = 0; i < 3; i++) { w.d.x("INSERT INTO login_code_sends (id, created_at, person_id, ip, channel, phone_hash) VALUES (?, ?, ?, '1.1.1.1', 'signup_sms', ?)", "x" + i, new Date().toISOString(), "other-person-" + i, h); }
  const r = await w.start();
  check("limits: at most 3 codes per phone per 24 hours across all rows", r.status === 429 && w.calls.stytch.length === 0, r.text);
}
{
  const w = await world({ phones: [PHONE, "+14075550199"] });
  w.d.x("UPDATE billing_settings SET value = '2' WHERE key = 'signup_sms_daily_cap'");
  for (let i = 0; i < 2; i++) { w.d.x("INSERT INTO login_code_sends (id, created_at, person_id, ip, channel, phone_hash) VALUES (?, ?, ?, ?, 'signup_sms', ?)", "d" + i, new Date().toISOString(), "p" + i, "9.9.9." + i, "h" + i); }
  const r = await w.start({ phone: "(407) 555-0199" });
  check("limits: signup_sms_daily_cap stops new codes (signup channels only)", r.status === 429 && w.calls.stytch.length === 0, r.text);
  const w2 = await world({ phones: [PHONE] });
  w2.d.x("UPDATE billing_settings SET value = '2' WHERE key = 'signup_sms_daily_cap'");
  for (let i = 0; i < 5; i++) { w2.d.x("INSERT INTO login_code_sends (id, created_at, person_id, ip, channel) VALUES (?, ?, ?, ?, 'sms')", "i" + i, new Date().toISOString(), "p" + i, "8.8.8." + i); }
  const r2 = await w2.start();
  check("limits: invite sends never use up the sign up allowance, and sign up sends are their own channel", r2.status === 200 && w2.d.one("SELECT channel FROM login_code_sends ORDER BY rowid DESC").channel === "signup_sms");
}
{
  const w = await world();
  const s = await w.start();
  const row = w.d.one("SELECT * FROM login_code_sends");
  check("limits: the send row has the person id of the sign up, the channel and a hashed phone, never the number", row.person_id === w.row().person_id && row.channel === "signup_sms" && row.phone_hash === sha(PHONE) && JSON.stringify(row).indexOf("4075550123") === -1);
  check("limits: the sign up has its own monthly text counter and counts the code", w.d.one("SELECT count FROM send_counters WHERE bucket = 'signup_sms'").count === 1);
  check("limits: the sign in text counter is not touched by a sign up", !w.d.one("SELECT count FROM send_counters WHERE bucket = 'passkey_sms'"));
}

// ============ /checkout ============
{
  const w = await world();
  const s = await w.start(); let t = s.json.token;
  const early = await w.checkout(t);
  check("checkout: refused before the phone is verified, with no Stripe call", early.status === 400 && early.json.code === "phone_unverified" && w.calls.stripe.length === 0, early.text);
  await w.verify(t);
  const stale = await w.post("/api/signup/checkout", { token: t, terms_version: "t-0", renewal_consent: true, adult_business: true });
  check("checkout: a terms version that is not the current one is refused with no Stripe call", stale.status === 400 && stale.json.code === "terms_changed" && w.calls.stripe.length === 0, stale.text);
  const none = await w.post("/api/signup/checkout", { token: t, renewal_consent: true, adult_business: true });
  check("checkout: a missing terms version is refused", none.status === 400 && w.calls.stripe.length === 0);
  t = w.rotate();
  const noTick = await w.post("/api/signup/checkout", { token: t, terms_version: "t-1", renewal_consent: true });
  const noTick2 = await w.post("/api/signup/checkout", { token: t, terms_version: "t-1", adult_business: true, renewal_consent: "yes" });
  check("checkout: without the renewal consent AND the 18 or over for a business tick it is refused with no Stripe call", noTick.json.code === "consent_required" && noTick2.json.code === "consent_required" && w.calls.stripe.length === 0, noTick.text + noTick2.text);
  t = w.rotate();
  w.d.x("UPDATE billing_plans SET active = 0 WHERE plan_key = 'cleaning_month'");
  const noplan = await w.checkout(t);
  check("checkout: a plan that is no longer active is refused with no Stripe call", noplan.status === 400 && noplan.json.code === "plan_unknown" && w.calls.stripe.length === 0, noplan.text);
  w.d.x("UPDATE billing_plans SET active = 1");
  t = w.rotate();
  const ok = await w.post("/api/signup/checkout", { token: t, terms_version: "t-1", plan_key: "construction_month", success_url: "https://evil.test/", amount: 1, renewal_consent: true, adult_business: true }, { headers: { Host: "evil.test", Origin: "https://evil.test" } });
  const create = w.calls.stripe.find((c) => c.method === "POST" && c.path === "/v1/checkout/sessions");
  const P = create && create.params;
  check("checkout: creates a subscription Checkout Session and returns its address", ok.status === 200 && /^https:\/\/checkout\.stripe\.test\/c\//.test(ok.json.checkout_url) && P.get("mode") === "subscription", ok.text);
  check("checkout: the price is the stored plan's, never one the page sent", P.get("line_items[0][price]") === "price_clean_m" && P.get("line_items[0][quantity]") === "1");
  const sg = w.row();
  check("checkout: client_reference_id, metadata and subscription metadata carry the signup id, client id, language", P.get("client_reference_id") === sg.id && P.get("metadata[signup_id]") === sg.id && P.get("metadata[client_id]") === sg.client_id && P.get("metadata[language]") === "en" && P.get("subscription_data[metadata][signup_id]") === sg.id && P.get("subscription_data[metadata][client_id]") === sg.client_id);
  check("checkout: payment_method_collection is always and payment_settings is NOT sent", P.get("payment_method_collection") === "always" && create.body.indexOf("payment_settings") === -1);
  check("checkout: success_url and cancel_url come only from signup_page_url", P.get("success_url").indexOf("https://start.example.test/signup.html") === 0 && P.get("cancel_url").indexOf("https://start.example.test/signup.html") === 0 && create.body.indexOf("evil") === -1, P.get("success_url"));
  check("checkout: idempotency key is the signup id plus the attempt", create.headers["Idempotency-Key"] === sg.id + ":1" && sg.checkout_attempt === 1);
  check("checkout: the server stores its own agreement text, version, time, IP and device", sg.terms_version === "t-1" && sg.agreed_text === "I agree (test text).\n\nI agree that the subscription renews automatically every month at the price shown until I cancel. I can cancel at any time in Apex: Settings, Billing, Cancel subscription.\nI confirm that I am 18 or older and that I am signing up for a business." && !!sg.agreed_at && sg.agreed_ip === ok.ip && sg.agreed_device === "TestBrowser/1.0" && sg.state === "checkout" && !!sg.checkout_session_id);
  w.d.x("UPDATE billing_signups SET language = 'pt'");
  const again = await w.checkout(t);
  const first = Object.keys(w.sessions)[0], second = Object.keys(w.sessions)[1];
  const locales = w.calls.stripe.filter((c) => c.method === "POST" && c.path === "/v1/checkout/sessions").map((c) => c.params.get("locale"));
  check("checkout: Stripe's page is asked for in the person's language", locales[0] === "en" && locales[1] === "pt-BR", locales.join());
  check("checkout: a second checkout first expires the open session, then makes a new one (attempt 2)", again.status === 200 && w.sessions[first].status === "expired" && !!second && w.row().checkout_attempt === 2 && w.row().checkout_session_id === second, again.text);
  check("checkout: the Portuguese agreement text is stored for a Portuguese sign up", w.row().agreed_text === "Eu concordo (texto de teste).\n\nConcordo que a assinatura se renova automaticamente todo mês pelo preço mostrado até eu cancelar. Posso cancelar quando quiser no Apex: Ajustes, Faturamento, Cancelar assinatura.\nConfirmo que tenho 18 anos ou mais e que estou assinando para um negócio.");
  t = w.rotate();
  w.stripeFail.expire = true;
  const before = Object.keys(w.sessions).length;
  const stuck = await w.checkout(t);
  check("checkout: if the open session cannot be expired it stops and creates nothing", stuck.status === 400 && Object.keys(w.sessions).length === before && stuck.json.error_en === SAVE_EN && stuck.json.error_pt === SAVE_PT, stuck.text);
  w.stripeFail.expire = false;
  w.pay(second);
  t = w.rotate();
  const done = await w.checkout(t);
  check("checkout: an open session that is already complete creates nothing and runs fulfill", done.status === 200 && done.json.paid === true && Object.keys(w.sessions).length === before && w.clients(w.row().client_id).length === 1, done.text);
}
{
  const w = await world({ phones: [PHONE, "+14075550199"] });
  const a = await w.ready(); await w.checkout(a.token);
  const other = await w.start({ token: a.token, phone: "(407) 555-0199" });
  const rows = w.d.q("SELECT id, phone_e164, state FROM billing_signups ORDER BY rowid");
  check("checkout: the phone cannot change once the state is checkout (a /start with that token makes a new row and leaves the old one alone)",
    other.status === 200 && rows.length === 2 && rows[0].phone_e164 === "+14075550123" && rows[0].state === "checkout" && rows[1].phone_e164 === "+14075550199" && rows[1].state === "started", JSON.stringify(rows) + other.text);
}
{
  const w = await world();
  const a = await w.ready(); await w.checkout(a.token);
  const sessA = Object.keys(w.sessions).pop();
  w.coolOff();
  // The same phone starts again on another device: a second row.
  const b = await w.start(); await w.verify(b.json.token);
  const bRow = w.row();
  const co = await w.checkout(b.json.token);
  check("checkout: another row of the same phone with an open session is expired first, and its row becomes expired", co.status === 200 && w.sessions[sessA].status === "expired" && w.row(a.id).state === "expired" && w.row(bRow.id).state === "checkout", co.text);
}
{
  const w = await world();
  const a = await w.ready(); await w.checkout(a.token);
  const sessA = Object.keys(w.sessions).pop();
  w.pay(sessA);
  w.coolOff();
  const b = await w.start(); await w.verify(b.json.token);
  const co = await w.checkout(b.json.token);
  check("checkout: another row whose session is already paid is fulfilled and this one makes nothing new", co.status >= 400 && co.status < 500 && Object.keys(w.sessions).length === 1 && w.row(a.id).state === "done", co.text);
}
{
  const w = await world();
  const s = await w.start(); await w.verify(s.json.token);
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status) VALUES ('late-p', 'late1', 'client', 'Late Owner', '+14075550123', 'invited')");
  const co = await w.checkout(s.json.token);
  check("checkout: the ownership check runs again; a number that became an owner meanwhile is refused with no Stripe call", co.status === 409 && co.json.code === "account_exists" && w.calls.stripe.length === 0, co.text);
}

// ============ fulfill ============
{
  const w = await world();
  const r = await w.paid();
  const ev = w.completedEvent(r.session);
  const wh = await w.hook(ev);
  const sg = w.row(r.id);
  check("fulfill: the paid webhook creates the business and marks the sign up done", wh.status === 200 && sg.state === "done" && w.clients(sg.client_id).length === 1, wh.text + JSON.stringify(sg));
  const c = w.clients(sg.client_id)[0];
  check("fulfill: the business is a Business System business, active, with the name, owner, phone, email and language of the sign up", c.plan === "business_system" && c.status === "active" && c.name === "Sparkle Cleaning" && c.owners === "Ana Souza" && c.email === "ana@example.test" && c.language === "en" && c.phone === "+14075550123", JSON.stringify(c));
  check("fulfill: both switches are off and the seller costs start hidden", c.daily_log_enabled === 0 && c.goals_enabled === 0 && c.seller_sees_costs === "no", JSON.stringify([c.daily_log_enabled, c.goals_enabled, c.seller_sees_costs]));
  check("fulfill: the source is public_signup and the team size comes from the plan (10, notice, by billing)", w.d.one("SELECT source FROM login_business_meta WHERE client_id = ?", sg.client_id).source === "public_signup" && w.d.one("SELECT included_seats, mode, set_by FROM login_seat_policy WHERE client_id = ?", sg.client_id).included_seats === 10);
  const p = w.d.one("SELECT * FROM login_people WHERE id = ?", sg.person_id);
  check("fulfill: the owner is a login_people row, role client, status invited, created by signup, fixed id", p && p.client_id === sg.client_id && p.role === "client" && p.status === "invited" && p.created_by === "signup" && p.phone_e164 === "+14075550123" && p.display_name === "Ana Souza");
  check("fulfill: billing rows exist (stripe, account) from the sync", !!w.d.one("SELECT * FROM billing_stripe WHERE client_id = ?", sg.client_id) && w.d.one("SELECT status FROM billing_accounts WHERE client_id = ?", sg.client_id).status === "active");
  check("fulfill: never creates an invite, a terms acceptance or an outside contact", count(w, "SELECT COUNT(*) AS c FROM login_invites") === 0 && count(w, "SELECT COUNT(*) AS c FROM terms_acceptances") === 0 && w.calls.other.length === 0);
  check("fulfill: the old password login is retired for the new business (passkey only rule)", !!w.d.one("SELECT 1 AS x FROM login_legacy_cutover WHERE client_id = ?", sg.client_id));
  check("fulfill: the sector is set from the plan's trade (cleaning gives Cleaning) and no trade column is written", c.industry === "Cleaning");
  const rep = await w.hook(Object.assign({}, ev));
  check("fulfill: the same event again is a no-op", rep.status === 200 && count(w, "SELECT COUNT(*) AS c FROM clients WHERE id = ?", sg.client_id) === 1);
}
{
  // The webhook and finish at the same moment make exactly one business.
  const w = await world();
  const r = await w.paid();
  const out = await Promise.all([w.hook(w.completedEvent(r.session)), w.finish(r.token, r.session), w.W.billingFulfill(w.env, r.session)]);
  check("fulfill: webhook, finish and sweep together make exactly one business and one owner", count(w, "SELECT COUNT(*) AS c FROM clients WHERE name = 'Sparkle Cleaning'") === 1 && count(w, "SELECT COUNT(*) AS c FROM login_people WHERE client_id = ?", w.row(r.id).client_id) === 1 && w.row(r.id).state === "done" && out.slice(0, 2).every((x) => x.status < 500), out.map((x) => x.status).join());
}
{
  // A forced failure after the business row, then the sweep finishes it.
  const w = await world();
  const r = await w.paid();
  w.stripeFail.subscription = 1;
  const wh = await w.hook(w.completedEvent(r.session));
  const mid = w.row(r.id);
  check("fulfill: a failure after the business row leaves the sign up paid with the error, never half done", mid.state === "paid" && !!mid.last_error && w.clients(mid.client_id).length === 1 && mid.fulfill_attempts === 1, JSON.stringify(mid));
  await w.W.billingSweep(w.env, {});
  const end = w.row(r.id);
  check("fulfill: the sweep finishes it with no second business and no second owner", end.state === "done" && count(w, "SELECT COUNT(*) AS c FROM clients WHERE id = ?", end.client_id) === 1 && count(w, "SELECT COUNT(*) AS c FROM login_people WHERE client_id = ?", end.client_id) === 1 && end.fulfill_attempts === 2, JSON.stringify(end));
}
{
  const w = await world();
  const r = await w.paid();
  w.stripeFail.subscription = 99;
  for (let i = 0; i < 12; i++) { await w.W.billingFulfill(w.env, r.session); w.d.x("UPDATE billing_signups SET claimed_at = '2020-01-01T00:00:00.000Z' WHERE state = 'fulfilling'"); }
  check("fulfill: after 10 attempts the sign up is failed and paid_no_account is raised once", w.row(r.id).state === "failed" && w.row(r.id).fulfill_attempts === 10 && w.d.q("SELECT * FROM billing_alerts WHERE kind = 'paid_no_account'").length === 1, JSON.stringify(w.row(r.id)));
}
{
  // A lost webhook: only the sweep sees the paid session.
  const w = await world();
  const r = await w.paid();
  w.d.x("UPDATE billing_signups SET updated_at = ? WHERE id = ?", new Date(Date.now() - 20 * 60000).toISOString(), r.id);
  await w.W.billingSweep(w.env, {});
  check("sweep: a lost webhook is finished: a row in checkout whose session is paid is fulfilled", w.row(r.id).state === "done" && w.clients(w.row(r.id).client_id).length === 1);
  const w2 = await world();
  const r2 = await w2.ready(); await w2.checkout(r2.token);
  w2.d.x("UPDATE billing_signups SET updated_at = ?", new Date(Date.now() - 20 * 60000).toISOString());
  await w2.W.billingSweep(w2.env, {});
  check("sweep: a row in checkout whose session is not paid is left alone (and not read again at once)", w2.row().state === "checkout" && count(w2, "SELECT COUNT(*) AS c FROM clients WHERE name = 'Sparkle Cleaning'") === 0 && Date.now() - Date.parse(w2.row().updated_at) < 60000);
  const w3 = await world();
  const r3 = await w3.paid();
  await w3.hook(Object.assign(w3.completedEvent(r3.session), { type: "checkout.session.expired" }));
  check("expired event: changes a row only when its session id equals the row's", w3.row(r3.id).state === "expired");
  const w4 = await world();
  const r4 = await w4.paid();
  const evx = w4.completedEvent(r4.session, "checkout.session.expired");
  evx.data.object = Object.assign({}, evx.data.object, { id: "cs_test_other" });
  await w4.hook(evx);
  check("expired event: another session id changes nothing", w4.row(r4.id).state === "checkout");
}
{
  // A phone that became an owner between checkout and payment.
  const w = await world();
  const r = await w.paid();
  w.d.x("INSERT INTO clients (id, name, plan, status) VALUES ('rival', 'Rival Biz', 'business_system', 'active')");
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status) VALUES ('rival-p', 'rival', 'client', 'Rival', '+14075550123', 'active')");
  await w.hook(w.completedEvent(r.session));
  const sg = w.row(r.id);
  check("fulfill: a phone that became an owner after payment creates nothing and raises paid_no_account", sg.state === "failed" && w.clients(sg.client_id).length === 0 && w.d.q("SELECT 1 FROM login_people WHERE id = ?", sg.person_id).length === 0 && w.d.q("SELECT * FROM billing_alerts WHERE kind = 'paid_no_account'").length === 1, JSON.stringify(sg));
}
{
  // Confirmation with Stripe: complete, paid, mode, livemode, client_reference_id.
  const w = await world();
  const r = await w.paid();
  w.sessions[r.session].payment_status = "unpaid";
  let out = await w.W.billingFulfill(w.env, r.session);
  check("fulfill: a session that is not paid creates nothing", out.ok === false && w.clients(w.row(r.id).client_id).length === 0 && w.row(r.id).state === "checkout", JSON.stringify(out));
  w.sessions[r.session].payment_status = "paid"; w.sessions[r.session].client_reference_id = "someone-else";
  out = await w.W.billingFulfill(w.env, r.session);
  check("fulfill: a client_reference_id that is not the sign up's creates nothing", out.ok === false && w.clients(w.row(r.id).client_id).length === 0);
  w.sessions[r.session].client_reference_id = r.id; w.sessions[r.session].livemode = true;
  out = await w.W.billingFulfill(w.env, r.session);
  check("fulfill: a session of the other mode creates nothing", out.ok === false && w.clients(w.row(r.id).client_id).length === 0);
  w.sessions[r.session].livemode = false; w.sessions[r.session].mode = "payment";
  out = await w.W.billingFulfill(w.env, r.session);
  check("fulfill: a session that is not a subscription creates nothing", out.ok === false && w.clients(w.row(r.id).client_id).length === 0);
  const unknown = await w.W.billingFulfill(w.env, "cs_test_unknown");
  check("fulfill: a session no sign up holds creates nothing", unknown.ok === false);
}
{
  const w = await world();
  const r = await w.paid();
  w.d.x("UPDATE billing_signups SET state = 'fulfilling', claimed_at = ? WHERE id = ?", new Date().toISOString(), r.id);
  const out = await w.W.billingFulfill(w.env, r.session);
  check("fulfill: a claim another worker holds answers in_progress and changes nothing", out.ok === false && out.code === "in_progress" && w.clients(w.row(r.id).client_id).length === 0);
  w.d.x("UPDATE billing_signups SET claimed_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", r.id);
  const out2 = await w.W.billingFulfill(w.env, r.session);
  check("fulfill: a claim older than 2 minutes is taken over", out2.ok === true && w.row(r.id).state === "done");
}

// ============ affiliates and the daily sync ============
{
  const w = await world();
  const r = await w.ready({ affiliate_ref: "partner-42", affiliate_via: "link" });
  check("affiliate: the ref and via are stored as text only", w.row().affiliate_ref === "partner-42" && w.row().affiliate_via === "link", JSON.stringify(w.row()));
  await w.checkout(r.token);
  const create = w.calls.stripe.find((c) => c.path === "/v1/checkout/sessions" && c.method === "POST");
  check("affiliate: the ref rides along in the session metadata, nothing else is done with it", create.params.get("metadata[affiliate_ref]") === "partner-42" && create.params.get("subscription_data[metadata][affiliate_ref]") === "partner-42");
  const w2 = await world();
  const bad = await w2.start({ affiliate_ref: "x".repeat(200) });
  const bad2 = await w2.start({ affiliate_via: { a: 1 } });
  check("affiliate: a value that is too long or not text is refused", bad.status === 400 && bad2.status === 400);
}
{
  const w = await world();
  const r = await w.paid();
  w.d.x("UPDATE billing_signups SET state = 'paid' WHERE id = ?", r.id);
  await w.W.billingDailySync(w.env, new Date(Date.UTC(2026, 11, 7, 8, 5, 0)));
  check("daily: the daily sync also fulfills a paid session whose sign up is not done", w.row(r.id).state === "done" && w.clients(w.row(r.id).client_id).length === 1, JSON.stringify(w.row(r.id)));
}

{
  // Two stuck rows must not starve a good one behind them (the sweep takes 2 per tick).
  const w = await world();
  const r = await w.paid();
  w.d.x("UPDATE billing_signups SET state = 'paid', updated_at = '2026-01-03T00:00:00.000Z' WHERE id = ?", r.id);
  for (let i = 1; i <= 2; i++) {
    w.d.x("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, phone_e164, checkout_session_id, updated_at, created_at) VALUES (?, 'signup', ?, ?, 0, 'paid', 'cleaning_month', ?, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
      "stuck" + i, "su-stuck" + i, "pp-stuck" + i, "+1407555090" + i, "cs_test_gone" + i);
  }
  await w.W.billingSweep(w.env, {});
  const mid = w.row(r.id).state;
  await w.W.billingSweep(w.env, {});
  check("sweep: rows that cannot be read are not picked first forever (a good paid row behind two stuck ones is done within two ticks)", mid !== "done" && w.row(r.id).state === "done", mid + " then " + w.row(r.id).state);
}

// ============ /finish ============
{
  const w = await world();
  const a = await w.paid(); const bTokenSession = a.session;
  w.coolOff();
  const before = w.calls.stripe.length;
  const wrong = await w.finish(a.token, "cs_test_other_one");
  const none = await w.finish("C".repeat(43), a.session);
  const missing = await w.post("/api/signup/finish", { token: a.token });
  check("finish: own token with another session id gets a generic refusal and no Stripe call", wrong.status === 400 && wrong.json.error_en === GENERIC_EN && wrong.json.code === "session_unknown" && w.calls.stripe.length === before, wrong.text);
  check("finish: an unknown token and a missing session id are refused too, with no Stripe call", none.status === 400 && missing.status === 400 && w.calls.stripe.length === before);
  const ok = await w.finish(a.token, a.session);
  const person = w.d.one("SELECT * FROM login_people WHERE id = ?", w.row(a.id).person_id);
  check("finish: the right session runs fulfill and returns the owner invite link", ok.status === 200 && /^https:\/\/apex\.resonateai\.online\/invite-login\.html\?t=/.test(ok.json.invite_url) && person.status === "invited" && count(w, "SELECT COUNT(*) AS c FROM login_invites WHERE person_id = ?", person.id) === 1, ok.text);
  const ok2 = await w.finish(a.token, a.session); const ok3 = await w.finish(a.token, a.session);
  const ok4 = await w.finish(a.token, a.session);
  check("finish: at most 3 invites per sign up in 24 hours", ok2.status === 200 && ok3.status === 200 && ok4.status === 429 && count(w, "SELECT COUNT(*) AS c FROM login_invites WHERE person_id = ?", person.id) === 3 && ok4.json.code === "invite_limit", ok4.text);
  a.token = w.rotate();
  w.d.x("DELETE FROM login_invites"); w.d.x("INSERT INTO login_passkeys (id, person_id, webauthn_registration_id, revoked_at) VALUES ('k1', ?, 'reg-1', datetime('now'))", person.id);
  const withPk = await w.finish(a.token, a.session);
  check("finish: a person who ever had a passkey (even a revoked one) gets no invite", withPk.status === 409 && withPk.json.code === "account_exists" && count(w, "SELECT COUNT(*) AS c FROM login_invites") === 0, withPk.text);
  w.d.x("DELETE FROM login_passkeys"); w.d.x("UPDATE login_people SET status = 'active' WHERE id = ?", person.id);
  const active = await w.finish(a.token, a.session);
  check("finish: a person who is no longer invited gets no invite", active.status === 409 && count(w, "SELECT COUNT(*) AS c FROM login_invites") === 0);
  w.d.x("UPDATE login_people SET status = 'invited' WHERE id = ?", person.id);
  a.token = w.rotate();
  w.d.x("UPDATE billing_signups SET claim_expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", a.id);
  const late = await w.finish(a.token, a.session);
  check("finish: the token stops working when claim_expires_at has passed", late.status === 400 && late.json.code === "session_unknown");
}
{
  const w = await world();
  const r = await w.paid();
  const e = Date.now();
  await w.hook(w.completedEvent(r.session));
  check("finish: becoming paid resets the token window to payment time plus 24 hours", Math.abs(Date.parse(w.row(r.id).claim_expires_at) - (e + 86400000)) < 120000);
  const w2 = await world();
  const r2 = await w2.paid();
  w2.stripeFail.subscription = 99;
  const f = await w2.finish(r2.token, r2.session);
  check("finish: when fulfill is not finished it answers in_progress (409) and issues no invite", f.status === 409 && f.json.code === "in_progress" && count(w2, "SELECT COUNT(*) AS c FROM login_invites") === 0, f.text);
  const w3 = await world();
  const r3 = await w3.ready(); await w3.checkout(r3.token);
  const notPaid = await w3.finish(r3.token, Object.keys(w3.sessions)[0]);
  check("finish: a session that is not paid yet gets not_paid and no business", notPaid.status === 400 && notPaid.json.code === "not_paid" && w3.clients(w3.row().client_id).length === 0, notPaid.text);
}
{
  // finish keeps working when sign up is closed, for a paid row.
  const w = await world();
  const r = await w.paid();
  w.d.x("DELETE FROM billing_settings WHERE key = 'terms_version'");
  const f = await w.finish(r.token, r.session);
  check("finish: keeps working for a paid row even when sign up is closed", f.status === 200 && !!f.json.invite_url, f.text);
}

// ============ recover ============
{
  const w = await world();
  const r = await w.paid(); await w.hook(w.completedEvent(r.session));
  w.coolOff();
  const known = await w.post("/api/signup/recover/start", { country: "1", phone: "(407) 555-0123" });
  const unknown = await w.post("/api/signup/recover/start", { country: "1", phone: "(407) 555-0999" });
  const sendsAfterKnown = w.calls.stytch.filter((c) => /login_or_create/.test(c.path)).length;
  check("recover: a code goes only to a phone with a paid sign up whose owner is still invited", sendsAfterKnown === 2 && w.calls.stytch[w.calls.stytch.length - 1].body.phone_number === "+14075550123", String(sendsAfterKnown));
  check("recover: the answer is identical for a known and an unknown phone", known.status === unknown.status && JSON.stringify(Object.keys(known.json).sort()) === JSON.stringify(Object.keys(unknown.json).sort()) && known.json.sent === unknown.json.sent, JSON.stringify([known.json, unknown.json]));
  w.d.x("INSERT INTO login_passkeys (id, person_id, webauthn_registration_id, revoked_at) VALUES ('kk', ?, 'reg-r', datetime('now'))", w.row(r.id).person_id);
  w.coolOff();
  const sent = w.calls.stytch.length;
  const withPk = await w.post("/api/signup/recover/start", { country: "1", phone: "(407) 555-0123" });
  check("recover: a person who ever had a passkey gets no code, and the answer is the same", withPk.status === known.status && Object.keys(withPk.json).sort().join() === Object.keys(known.json).sort().join() && w.calls.stytch.length === sent);
  const badIn = await w.post("/api/signup/recover/start", { country: "1", phone: "+14075550123" });
  check("recover: a bad country or a phone starting with + is refused like /start", badIn.status === 400);
}
{
  const w = await world();
  const r = await w.paid(); await w.hook(w.completedEvent(r.session));
  w.coolOff();
  await w.post("/api/signup/recover/start", { country: "1", phone: "(407) 555-0123" });
  const wrong = await w.post("/api/signup/recover/verify", { country: "1", phone: "(407) 555-0123", code: "000000" });
  const unk = await w.post("/api/signup/recover/verify", { country: "1", phone: "(407) 555-0777", code: "123456" });
  check("recover: a wrong code and an unknown phone answer the same way (code_wrong)", wrong.status === 400 && unk.status === 400 && wrong.json.code === "code_wrong" && unk.json.code === "code_wrong");
  const ok = await w.post("/api/signup/recover/verify", { country: "1", phone: "(407) 555-0123", code: "123456" });
  check("recover: the right code issues the owner invite", ok.status === 200 && /invite-login\.html\?t=/.test(ok.json.invite_url) && count(w, "SELECT COUNT(*) AS c FROM login_invites") === 1, ok.text);
}
{
  // recover/verify runs fulfill when the webhook was lost.
  const w = await world();
  const r = await w.paid();
  w.d.x("UPDATE billing_signups SET state = 'paid' WHERE id = ?", r.id);
  w.coolOff();
  const s = await w.post("/api/signup/recover/start", { country: "1", phone: "(407) 555-0123" });
  const ok = await w.post("/api/signup/recover/verify", { country: "1", phone: "(407) 555-0123", code: "123456" });
  check("recover: verify runs fulfill when it is still needed, then issues the invite", ok.status === 200 && w.row(r.id).state === "done" && !!ok.json.invite_url, ok.text + JSON.stringify(w.row(r.id)));
}

// ============ rate limits ============
{
  const w = await world();
  let last = null, firstLimited = 0;
  for (let i = 1; i <= 17; i++) { last = await w.post("/api/signup/start", { business_name: "" }, { ip: "203.0.113.200" }); if (last.status === 429 && !firstLimited) { firstLimited = i; } }
  check("rate limit: the 16th call to /api/signup/* from one IP in 10 minutes is 429 with the existing sentence", firstLimited === 16 && last.json.error_en === "Too many attempts. Try again later." && last.json.error_pt === "Muitas tentativas. Tente novamente mais tarde.", String(firstLimited));
  const t = "D".repeat(43);
  let hit = 0;
  for (let i = 1; i <= 10; i++) { const r = await w.post("/api/signup/verify", { token: t, code: "123456" }); if (r.status === 429 && !hit) { hit = i; } }
  check("rate limit: the 9th call with the same token is 429 even from new IPs (8 per token)", hit === 9, String(hit));
  const phoneHits = [];
  for (let i = 1; i <= 10; i++) { const r = await w.post("/api/signup/recover/verify", { country: "1", phone: "(407) 555-0555", code: "123456" }); if (r.status === 429) { phoneHits.push(i); } }
  check("rate limit: recover is limited per phone (8) as well", phoneHits[0] === 9, phoneHits.join());
}

// ============ CORS through the default export ============
{
  const w = await world();
  const pre = await w.req("OPTIONS", "/api/signup/start", undefined, { origin: ORIGIN });
  check("cors: the preflight for /api/signup/ allows the origin of signup_page_url", pre.status === 204 && pre.headers.get("Access-Control-Allow-Origin") === ORIGIN && /Origin/.test(pre.headers.get("Vary")), pre.headers.get("Access-Control-Allow-Origin"));
  const ok = await w.post("/api/signup/start", { business_name: "" }, { origin: ORIGIN });
  const st = await w.req("GET", "/api/signup/status", undefined, { origin: ORIGIN });
  const nf = await w.req("POST", "/api/signup/nothing", {}, { origin: ORIGIN });
  check("cors: every /api/signup/ answer (200, 400, 404) carries the same origin and Vary", [ok, st, nf].every((r) => r.headers.get("Access-Control-Allow-Origin") === ORIGIN && /Origin/.test(r.headers.get("Vary"))), [ok, st, nf].map((r) => r.status + ":" + r.headers.get("Access-Control-Allow-Origin")).join());
  const limited = await (async () => { let r; for (let i = 0; i < 17; i++) { r = await w.post("/api/signup/start", {}, { origin: ORIGIN, ip: "203.0.113.250" }); } return r; })();
  check("cors: a 429 carries it too", limited.status === 429 && limited.headers.get("Access-Control-Allow-Origin") === ORIGIN);
  const other = await w.req("OPTIONS", "/api/clients", undefined, { origin: ORIGIN });
  check("cors: another path is not opened to the sign up page", other.headers.get("Access-Control-Allow-Origin") !== ORIGIN);
  w.d.x("DELETE FROM billing_settings WHERE key = 'signup_page_url'");
  const noSet = await w.req("GET", "/api/signup/status", undefined, { origin: ORIGIN });
  check("cors: with signup_page_url missing the default origin is used", noSet.headers.get("Access-Control-Allow-Origin") === "https://apex.resonateai.online");
}

// ============ staff payment link ============
{
  const w = await world();
  w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", w.CID);
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status) VALUES ('own-link', ?, 'client', 'Pat Owner', '+14075550100', 'active')", w.CID);
  w.setting("sandbox_clients", JSON.stringify([w.CID]));
  const none = await w.req("POST", "/api/billing/admin/payment-link", { client_id: w.CID, plan_key: "cleaning_month" });
  const sup = await w.req("POST", "/api/billing/admin/payment-link", { client_id: w.CID, plan_key: "cleaning_month" }, { who: "support" });
  const bad = await w.req("POST", "/api/billing/admin/payment-link", { client_id: w.CID, plan_key: "nope" }, { who: "alice" });
  const bad2 = await w.req("POST", "/api/billing/admin/payment-link", { client_id: 5 }, { who: "alice" });
  check("payment link: not signed in 401, support 403, a bad plan or bad input 400", none.status === 401 && sup.status === 403 && bad.status === 400 && bad2.status === 400, [none.status, sup.status, bad.status, bad2.status].join());
  const ok = await w.req("POST", "/api/billing/admin/payment-link", { client_id: w.CID, plan_key: "cleaning_month" }, { who: "alice" });
  const row = w.d.one("SELECT * FROM billing_signups WHERE kind = 'link'");
  check("payment link: returns the Checkout address, makes a link row for the owner, sends nothing", ok.status === 200 && /checkout\.stripe\.test/.test(ok.json.url) && row.person_id === "own-link" && row.client_id === w.CID && row.state === "checkout" && w.calls.stytch.length === 0, ok.text);
  const again = await w.req("POST", "/api/billing/admin/payment-link", { client_id: w.CID, plan_key: "cleaning_month" }, { who: "alice" });
  check("payment link: a second link reuses the row, expires the first session, attempt 2", again.status === 200 && count(w, "SELECT COUNT(*) AS c FROM billing_signups WHERE kind = 'link'") === 1 && w.row().checkout_attempt === 2 && w.sessions[Object.keys(w.sessions)[0]].status === "expired");
  const sess = Object.keys(w.sessions).pop();
  w.pay(sess);
  const bs = await w.hook(w.completedEvent(sess));
  check("payment link: a paid link runs the sync only: no new business, no new owner, seats set, done", bs.status === 200 && w.row().state === "done" && count(w, "SELECT COUNT(*) AS c FROM clients") === 1 && count(w, "SELECT COUNT(*) AS c FROM login_people") === 1 && w.d.one("SELECT included_seats FROM login_seat_policy WHERE client_id = ?", w.CID).included_seats === 10, bs.text + JSON.stringify(w.row()));
  const refused = await w.req("POST", "/api/billing/admin/payment-link", { client_id: w.CID, plan_key: "cleaning_month" }, { who: "alice" });
  check("payment link: refused while billing_stripe holds a live subscription", refused.status === 400 || refused.status === 409);
}
{
  const w = await world();
  w.d.x("UPDATE clients SET plan = 'consulting' WHERE id = ?", w.CID);
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status) VALUES ('own-l', ?, 'client', 'Pat', '+14075550100', 'active')", w.CID);
  w.setting("sandbox_clients", JSON.stringify([w.CID]));
  const c = await w.req("POST", "/api/billing/admin/payment-link", { client_id: w.CID, plan_key: "cleaning_month" }, { who: "alice" });
  w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", w.CID);
  w.d.x("DELETE FROM login_people");
  const noOwner = await w.req("POST", "/api/billing/admin/payment-link", { client_id: w.CID, plan_key: "cleaning_month" }, { who: "alice" });
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status) VALUES ('own-l', ?, 'client', 'Pat', '+14075550100', 'active')", w.CID);
  w.setting("sandbox_clients", JSON.stringify(["someone-else"]));
  const notListed = await w.req("POST", "/api/billing/admin/payment-link", { client_id: w.CID, plan_key: "cleaning_month" }, { who: "alice" });
  w.setting("sandbox_clients", JSON.stringify([w.CID]));
  w.d.x("INSERT INTO billing_accounts (client_id, source, status) VALUES (?, 'apple', 'active')", w.CID);
  const apple = await w.req("POST", "/api/billing/admin/payment-link", { client_id: w.CID, plan_key: "cleaning_month" }, { who: "alice" });
  check("payment link: consulting, no owner row, a client not in sandbox_clients, and an Apple account are all refused (400 or 403) with no Stripe call", [c, noOwner, notListed, apple].every((r) => r.status === 400 || r.status === 403 || r.status === 409) && w.calls.stripe.length === 0, [c, noOwner, notListed, apple].map((r) => r.status).join());
}

// ============ stranger proofing: rows, limits, counters ============
{
  const w = await world();
  check("ipRateKey: an IPv4 address is itself, IPv6 is keyed by its first 64 bits in every spelling",
    w.W.ipRateKey("198.51.100.7") === "198.51.100.7" && w.W.ipRateKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd") === "2001:db8:1:2::/64" &&
    w.W.ipRateKey("2001:0DB8:0001:0002::5") === "2001:db8:1:2::/64" && w.W.ipRateKey("2001:db8::1") === "2001:db8:0:0::/64" && w.W.ipRateKey("::ffff:198.51.100.7") === "198.51.100.7");
  let over = null;
  for (let i = 0; i < 16; i++) { over = await base0(w, "2001:db8:5:6:" + (1000 + i) + "::1"); }
  check("ipRateKey: sixteen addresses of one /64 share one allowance (the 16th is 429)", over.status === 429, String(over.status));
}
async function base0(w, ip) { return w.req("POST", "/api/signup/start", { business_name: "X", owner_name: "Y", country: "1", phone: "(407) 555-0123", language: "en", plan_key: "cleaning_month", website: "", elapsed_ms: 9000 }, { ip: ip }); }
{
  const w = await world();
  const a = await w.start(); w.coolOff(); const before = w.row();
  const b = await w.start({ business_name: "Stranger Name", owner_name: "Stranger" }, { ip: "198.51.100.200" });
  const rowA = w.d.one("SELECT * FROM billing_signups WHERE claim_token = ?", sha(a.json.token));
  check("own row: a start without the token makes its own row and never touches the existing one (same token hash, same names)",
    a.status === 200 && b.status === 200 && count(w, "SELECT COUNT(*) AS c FROM billing_signups") === 2 && rowA && rowA.business_name === "Sparkle Cleaning" && rowA.owner_name === "Ana Souza" && rowA.claim_token === before.claim_token, a.status + " " + b.status);
  w.coolOff();
  const c3 = await w.start({}, { ip: "198.51.100.201" });
  check("own row: at most two open rows per phone in a day, so a third start is refused (429) and leaves no row", c3.status === 429 && count(w, "SELECT COUNT(*) AS c FROM billing_signups") === 2, c3.text);
  const okA = await w.verify(a.json.token);
  check("own row: the honest person's token still works", okA.status === 200, okA.text);
}
{
  const w = await world();
  const d1 = new Date(Date.now() - 3600 * 1000).toISOString();
  for (let i = 0; i < 300; i++) {
    w.d.x("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, phone_e164, created_at, updated_at) VALUES (?, 'signup', ?, ?, 0, 'expired', 'cleaning_month', ?, ?, ?)", "fill" + i, "c" + i, "p" + i, "+1999000" + String(1000 + i), d1, d1);
  }
  const r = await w.start();
  check("start: with 300 rows made in the last 24 hours a new one is refused (429), nothing is saved or sent", r.status === 429 && count(w, "SELECT COUNT(*) AS c FROM billing_signups") === 300 && w.calls.stytch.length === 0, r.text);
}
{
  const w = await world();
  const old = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString(), fresh = new Date().toISOString();
  w.d.x("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, phone_e164, created_at, updated_at) VALUES ('s-old', 'signup', 'c1', 'p1', 0, 'started', 'cleaning_month', '+19990001', ?, ?)", old, old);
  w.d.x("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, phone_e164, created_at, updated_at) VALUES ('s-new', 'signup', 'c2', 'p2', 0, 'started', 'cleaning_month', '+19990002', ?, ?)", fresh, fresh);
  w.d.x("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, phone_e164, created_at, updated_at) VALUES ('s-done', 'signup', 'c3', 'p3', 0, 'done', 'cleaning_month', '+19990003', ?, ?)", old, old);
  await w.W.signupStartedCleanup(w.env);
  const left = w.d.q("SELECT id FROM billing_signups ORDER BY id").map((r) => r.id).join();
  check("tick: a 'started' row older than 2 days is deleted; a fresh one and an old finished one stay", left === "s-done,s-new", left);
}
{
  const w = await world();
  w.setting("signup_sms_monthly_cap", "1");
  w.d.x("UPDATE billing_settings SET value = ? WHERE key = 'sandbox_phones'", JSON.stringify(["+14075550123", "+14075550124"]));
  const a = await w.start();
  const b = await w.start({ phone: "(407) 555-0124" });
  check("monthly: sign up texts have their own counter and cap (signup_sms_monthly_cap); the second text of the month is refused (429)", a.status === 200 && b.status === 429, a.status + " " + b.status);
  check("monthly: the counter named signup_sms counts, the sign in counter passkey_sms is untouched",
    w.d.one("SELECT count FROM send_counters WHERE bucket = 'signup_sms'").count === 2 && !w.d.one("SELECT count FROM send_counters WHERE bucket = 'passkey_sms'"));
  check("monthly: with no setting, or a bad value, there is no cap number at all (null), a good value is used", w.W.signupSmsMonthlyCap({}) === null && w.W.signupSmsMonthlyCap({ signup_sms_monthly_cap: "abc" }) === null && w.W.signupSmsMonthlyCap({ signup_sms_monthly_cap: "5" }) === 5);
  w.d.x("DELETE FROM billing_settings WHERE key = 'signup_sms_monthly_cap'"); w.d.x("DELETE FROM login_code_sends"); w.d.x("DELETE FROM billing_signups");
  const calls0 = w.calls.stytch.length;
  const noCap = await w.start({}, { ip: "198.51.100.150" });
  check("monthly: with no monthly cap set sign up is not open (400 not_open, caught at the first step like the daily cap): nothing sent, no ledger row, no sign up row",
    noCap.status === 400 && noCap.json.code === "not_open" && w.calls.stytch.length === calls0 && count(w, "SELECT COUNT(*) AS c FROM login_code_sends") === 0 && count(w, "SELECT COUNT(*) AS c FROM billing_signups") === 0, noCap.text);
  const rd = await w.W.billingReadiness(w.env);
  check("monthly: readiness lists setting:signup_sms_monthly_cap as missing", rd.missing.indexOf("setting:signup_sms_monthly_cap") !== -1, rd.missing.join());
}
{
  const w = await world();
  const s = await w.start(); const t = s.json.token;
  // The phone method changes while Stytch is being asked: the verify must not mark the row verified.
  w.fake.stytch = async function (rec) {
    if (/\/otps\/authenticate$/.test(rec.path)) { w.d.x("UPDATE billing_signups SET stytch_method_id = 'swapped'"); return { status: 200, json: { user_id: "user-test-" + sha("+14075550123").slice(0, 8) } }; }
    return { status: 200, json: { phone_id: "phone-test-" + sha("+14075550123").slice(0, 8), user_id: "user-test-" + sha("+14075550123").slice(0, 8) } };
  };
  const v = await w.verify(t);
  check("verify: if the row changed meanwhile the final update changes nothing and the answer is a refusal, never 'verified'", v.status === 400 && w.row().state === "started" && !w.row().phone_verified_at, v.text);
}
{
  const w = await world();
  const s = await w.start(); const t = s.json.token;
  await w.verify(t, "000000"); await w.verify(t, "000001");
  check("verify: two wrong codes are counted", w.row().code_failures === 2);
  w.coolOff();
  await w.start({}, { ip: "198.51.100.77" });
  check("start: a new code resets the failure count, so a stranger's wrong guesses cannot lock the owner out", w.row().code_failures === 0, String(w.row().code_failures));
}

// ============ round two: indexes, who may create rows, order of writes ============
{
  const w = await world();
  const fs = await import("node:fs");
  const mig = fs.readFileSync(new URL("../migrations/billing_signups_indexes.sql", import.meta.url), "utf8").split(";").map((x) => x.replace(/--.*$/gm, "").trim()).filter(Boolean);
  for (const st of mig) { try { w.d.x(st); } catch (e) { /* the affiliate index needs a table this world does not have */ } }
  const plan = (sql, ...a) => w.d.q("EXPLAIN QUERY PLAN " + sql, ...a).map((r) => r.detail).join(" | ");
  const p1 = plan("SELECT COUNT(*) AS c FROM (SELECT 1 FROM billing_signups WHERE created_at > ? LIMIT 300)", "2026-01-01");
  const p2 = plan("SELECT * FROM billing_signups WHERE phone_e164 = ? AND state = 'started' AND kind = 'signup' AND livemode = ? AND claim_expires_at > ? ORDER BY created_at DESC LIMIT 1", "+1", 0, "2026-01-01");
  const p3 = plan("DELETE FROM billing_signups WHERE kind = 'signup' AND state = 'started' AND created_at < ?", "2026-01-01");
  check("indexes: the 24 hour row count is served by an index (no table scan)", /USING (COVERING )?INDEX/.test(p1) && !/SCAN billing_signups(?! USING)/.test(p1.replace(/USING[^|]*/g, "USING")), p1);
  check("indexes: the open row of a phone is served by an index", /USING INDEX idx_billing_signups_phone_state|USING INDEX idx_billing_signups_phone_live/.test(p2), p2);
  check("indexes: the old started row cleanup is served by an index", /USING (COVERING )?INDEX/.test(p3), p3);
}
{
  // One address cannot fill the table or use the daily cap: a row exists only for a code that was allowed, and one address gets 3 sign up codes a day.
  const w = await world();
  const phones = []; for (let i = 0; i < 14; i++) { phones.push("+1407555" + String(1000 + i)); }
  w.d.x("UPDATE billing_settings SET value = ? WHERE key = 'sandbox_phones'", JSON.stringify(phones));
  w.d.x("UPDATE billing_settings SET value = '100' WHERE key = 'signup_sms_daily_cap'"); w.W.billingSettingsReset();
  let refused = 0;
  for (let i = 0; i < 14; i++) {
    const r = await w.post("/api/signup/start", { business_name: "B" + i, owner_name: "O", country: "1", phone: String(4075551000 + i), language: "en", plan_key: "cleaning_month", website: "", elapsed_ms: 9000 }, { ip: "203.0.113.9" });
    if (r.status === 429) { refused++; }
  }
  check("rows: one address makes at most 3 sign up rows a day (the 4th to 14th are refused and leave no row behind), well under the daily cap", count(w, "SELECT COUNT(*) AS c FROM billing_signups") === 3 && refused === 11, count(w, "SELECT COUNT(*) AS c FROM billing_signups") + " rows, " + refused + " refused");
}
{
  // A stranger's start for a known phone must not take a token away or change a name.
  const w = await world();
  const a = await w.start(); const tokenA = a.json.token;
  const before = w.row();
  w.coolOff();
  const b = await w.start({ business_name: "Stranger Name" }, { ip: "198.51.100.222" });
  const rowA2 = w.d.one("SELECT * FROM billing_signups WHERE claim_token = ?", sha(tokenA));
  check("stranger: a second start writes nothing to the first row: same token hash, same business name",
    b.status === 200 && rowA2 && rowA2.claim_token === before.claim_token && rowA2.business_name === before.business_name, b.text);
  const v = await w.verify(tokenA);
  check("reuse: the honest person's token still works after the refused start", v.status === 200, v.text);
}
{
  // The same race through the send step: the phone changes while the code is being sent.
  const w = await world();
  w.fake.stytch = async function (rec) {
    if (/login_or_create$/.test(rec.path)) { w.d.x("UPDATE billing_signups SET phone_e164 = '+14075550199'"); return { status: 200, json: { phone_id: "phone-race", user_id: "user-race" } }; }
    return { status: 200, json: {} };
  };
  const r = await w.start();
  check("send: if the phone changed while the code was sent, the method ids are not written and the answer is a refusal",
    r.status === 400 && w.row().stytch_method_id === null && w.row().stytch_user_id === null, r.text + " " + JSON.stringify(w.row()));
}
{
  // The per token checkout limit, and the owner match cache, for real.
  const w = await world();
  const s = await w.start(); const t = s.json.token; await w.verify(t);
  const r1 = await w.checkout(t), r2 = await w.checkout(t), r3 = await w.checkout(t), r4 = await w.checkout(t);
  check("checkout: the fourth checkout with one token inside 10 minutes is 429 (three are allowed)", r1.status !== 429 && r2.status !== 429 && r3.status !== 429 && r4.status === 429, [r1, r2, r3, r4].map((x) => x.status).join());
  const log = []; const orig = w.env.DB.prepare.bind(w.env.DB);
  w.env.DB.prepare = function (sql) { log.push(sql); return orig(sql); };
  const scans = () => log.filter((q) => /FROM clients WHERE phone LIKE/.test(q)).length;
  await w.W.signupOwnerMatch(w.env, "+14075559999", { clientId: "x1" });
  await w.W.signupOwnerMatch(w.env, "+14075559999", { clientId: "x1" });
  check("match cache: a second 'no match' answer inside 20 seconds does no new scan", scans() === 1, String(scans()));
  await w.W.signupOwnerMatch(w.env, "+14075559999", { clientId: "x1", noCache: true });
  check("match cache: checkout and fulfill (noCache) always look again", scans() === 2, String(scans()));
  const q = log.find((x) => /FROM clients WHERE phone LIKE/.test(x));
  check("match scan: the clients query is bounded (LIKE on the last four digits, LIMIT 201), never the whole table", /LIKE/.test(q) && /LIMIT 201/.test(q) && !/LIMIT 5000/.test(q), q);
  w.d.x("INSERT INTO clients (id, name, status, plan, phone) VALUES ('fmt1', 'Formatted', 'active', 'consulting', '+1 (407) 555-4242')");
  w.d.x("INSERT INTO clients (id, name, status, plan, phone) VALUES ('fmt2', 'Same tail only', 'active', 'consulting', '(407) 555-0000 / 4242')");
  const m = await w.W.signupOwnerMatch(w.env, "+14075554242", { clientId: "x2", noCache: true });
  check("match scan: a number stored with spaces, brackets and dashes is still found, and it is the right business", m && m.kind === "account" && m.client_id === "fmt1", JSON.stringify(m));
}

// ============ the email is optional end to end ============
{
  // Apex sends no email: a sign up with no email (missing or empty) must pass start, verify, checkout and finish, and the business has no email.
  for (const [label, extra] of [["missing", { email: undefined }], ["empty", { email: "" }], ["blank", { email: "   " }]]) {
    const w = await world();
    const r = await w.paid(extra);
    check("no email (" + label + "): start, verify and checkout all pass", r.start.status === 200 && r.verify.status === 200 && r.checkout.status === 200, r.start.text + " " + r.verify.text + " " + r.checkout.text);
    check("no email (" + label + "): the sign up row keeps no email and still created its code send", w.row(r.id).email === null && w.calls.stytch.filter((c) => /\/otps\/sms\/login_or_create$/.test(c.path)).length === 1);
    const f = await w.finish(r.token, r.session);
    const row = w.row(r.id);
    check("no email (" + label + "): finish succeeds and the business row exists with no email", f.status === 200 && row.state === "done" && w.clients(row.client_id).length === 1 && w.clients(row.client_id)[0].email === null, f.text);
  }
  const w2 = await world();
  const withEmail = await w2.paid();
  const f2 = await w2.finish(withEmail.token, withEmail.session);
  const row2 = w2.row(withEmail.id);
  check("with an email: the whole sign up still works and the email is stored as given", f2.status === 200 && row2.email === "ana@example.test" && w2.clients(row2.client_id)[0].email === "ana@example.test", f2.text);
  const w3 = await world();
  const badFormat = await w3.start({ email: "not an email" });
  const badType = await w3.start({ email: 12345 });
  check("an email that is given but is not an email is still refused (400), and nothing is saved or sent", badFormat.status === 400 && badType.status === 400 && count(w3, "SELECT COUNT(*) AS c FROM billing_signups") === 0 && w3.calls.stytch.length === 0, badFormat.text + " " + badType.text);
}

// ============ never a 5xx for an expected case ============
check("no expected refusal on /api/signup/* answered 5xx", bad5xx.length === 0, bad5xx.join(", "));

console.log = log;
console.log(process.exitCode ? "\nFAILED" : "\nAll billing sign up checks passed");
