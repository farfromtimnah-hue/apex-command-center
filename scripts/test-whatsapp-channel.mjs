// The WhatsApp channel (Change E): the REAL Worker functions on an
// in-memory SQLite, with fake Stytch and Telegram.
//
//   node scripts/test-whatsapp-channel.mjs
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { makeDb, build, baseStubs } from "./fixtures/d1-shim.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };

const FNS = [
  "passkeyEnabled", "passkeyAppReady", "passkeyIso", "passkeyFail", "passkeyConstantEq", "passkeyB64url",
  "passkeyNewToken", "passkeyTokenShapeOk", "passkeyNormalizePhone", "passkeyPhoneError", "passkeyCountryCode",
  "passkeyCountryAllowed", "passkeyMaskPhone", "passkeySmsCap", "passkeyFirstName", "stytchBaseUrl", "stytchCall",
  "passkeyParseOptions", "passkeyCredentialString", "passkeyMintSession", "twoViewsRememberKey", "passkeySigninRateLimited",
  "handleGetPasskeyStatus", "handlePostPasskeyLoginStart", "handlePostPasskeyLoginFinish", "passkeyCreateInvite",
  "passkeyLoadInvite", "passkeyInviteUsable", "passkeyInviteMessage", "passkeyInviteMessageFor",
  "handleGetPasskeyInviteInfo", "passkeyMaybeAlert", "passkeySmsMonthlyCap", "sendCounterMonthlyCap", "sendCounterRead", "sendCounterIncrement", "sendCounterMonthKey", "sendCounterMaybeAlert", "sendCounterMonthlyBlocked", "easternDateStr", "handlePostPasskeyInviteSendCode", "twoViewsUsePasskeyMsg", "twoViewsBadFlags", "affiliateBadInput", "twoViewsNoMatch", "twoViewsBusinessUsesPasskey", "twoViewsProve", "twoViewsMirror", "twoViewsCloseDevices", "affiliateMissingTable",
  "handlePostPasskeyInviteVerifyCode", "passkeyEnsureLogin", "handlePostPasskeyInviteRegister",
  "passkeyPeopleActor", "passkeyMayManage", "passkeyMayView", "passkeyPublicPerson", "passkeyInviterName", "passkeyInviteResponse",
  "passkeyForbidden", "handleGetGmPeople", "handlePostGmPeople", "passkeyLoadPersonFor", "handlePostGmPersonInvite",
  "handlePostGmPersonStatus", "handleGmOwnerInvite", "passkeyIsRoutePath", "passkeyRoute",
  "loginRoleRuleHit", "loginRoleDenied", "enforceClientRoleGate", "enforceClientRoleGateChecks",
  "clientRequestAllowed", "sellerRequestAllowed",
  "sessionSellerName", "isAdminRole", "gmStr", "sha256Hex", "generateClientToken", "handlePostClientLogin",
  "verifyPassword", "hashPassword", "pbkdf2Hash", "bytesToB64", "b64ToBytes", "authenticateClientToken", "clientAccessState", "clientAccessIsOff", "passkeyInviteOffBlock", "accessOffRefusal", "billingRefusalKind", "billingIssueToken", "loginPeopleAllDisabled", "loginPersonIsOff", "loginSwitchedOff", "loginTurnedOff", "loginDropRegistrations", "loginEndSessions", "loginStopLostPassword", "loginOldSellerLogins",
  "passkeyDeviceLimitMsg", "passkeyKeepOneMsg", "passkeySignInAgainMsg", "passkeyWhatsappSoonMsg",
  "passkeyDeviceLabel", "passkeyDeviceLabelOrDefault", "passkeyChannelFor", "passkeyWhatsappEnabled",
  "passkeyWhatsappCap", "passkeyPhoneSendable", "passkeyMaybeWhatsappAlert",
  "loginActivityIpPrefix", "loginActivityCountry", "loginActivityInsert", "loginActivityRecord",
  "loginActivityPathGroup", "loginActivityHourKey", "loginActivityMinuteKey", "loginActivityMaybeAuto",
  "loginActivityPurgeDaily",
  "passkeySeatsUsed", "passkeySeatPolicy", "passkeySeatBlocked", "passkeySeatUsageBump", "passkeySeatBlockedMsgDirect",
  "passkeyTrustedCountries", "passkeyNewCountryCheck", "notifyNicoleTelegramOncePerPersonCountry",
  "notifyNicoleTelegramOncePerPersonHour", "passkeySessionCountryCheck",
  "handlePostGmPersonPasskeyRevoke", "passkeyMeLoadPerson", "passkeyMeForbidden", "handleGetMePasskeys",
  "handlePostMePasskeysStartAdd", "handlePostMePasskeysFinishAdd", "handlePostMePasskeyRemove",
  "passkeyMeRateLimited", "handlePostGmPersonRole",
  "passkeyDeviceEventDupMsg", "passkeyEasternMidnight", "passkeyEasternDateTime", "passkeyEasternTodayStr",
  "passkeyMostRecentFridayStr", "passkeyComputeReportedLossAt", "passkeyDeviceLossWhenError",
  "handlePostGmPersonDeviceEvent", "passkeyLossReviewPeriodSummary", "passkeyRunLossReview",
  "handleGetGmLossReviews", "handlePostGmLossReviewMark", "handlePostGmLossReviewRecheck",
  "handleGetGmPersonLossReview", "handlePostGmClientLegacyLogin", "passkeyLegacyCutoverActive",
  "handleGetGmActivity", "handleGetDiagnosticsLoginActivity", "handleGetDiagnosticsDeviceEvents",
  "handlePostGmClientSeatPolicy", "handleGetGmClientSeatUsage", "handlePostGmClientSource"
];
const VARS = [
  "PASSKEY_RP_ID", "PASSKEY_INVITE_URL", "PASSKEY_APP_STORE_URL", "PASSKEY_INVITE_HOURS", "PASSKEY_CODE_MINUTES",
  "PASSKEY_REGISTER_MINUTES", "PASSKEY_SENDS_PER_INVITE", "PASSKEY_SEND_COOLDOWN_S", "PASSKEY_SENDS_PER_IP",
  "PASSKEY_VERIFY_FAILURES_MAX", "PASSKEY_SIGNIN_PER_IP_HOUR", "PASSKEY_ONLY_HASH", "PASSKEY_NEW_LOGIN_ROLES",
  "PASSKEY_PERSON_ROLES", "PASSKEY_ROLE_LABELS", "LOGIN_ROLE_DENY_OWNER_ONLY", "LOGIN_ROLE_DENY_SETTINGS",
  "LOGIN_ROLE_DENY_MONEY", "PBKDF2_ITERATIONS",
  "PASSKEY_MAX_DEVICES", "PASSKEY_RECENT_SIGNIN_MINUTES", "PASSKEY_DEVICE_LOSS_REASONS", "PASSKEY_INVITE_PURPOSES",
  "PASSKEY_TRUSTED_COUNTRIES_DEFAULT", "LOGIN_FINANCE_VIEW_RE", "LOGIN_CLIENT_ROUTE_RE", "PASSKEY_SENSITIVE_KINDS",
  "REQUEST_CTX"
];

const BASE_TABLES = [
  "CREATE TABLE client_logins (username TEXT PRIMARY KEY, client_id TEXT NOT NULL, password_hash TEXT NOT NULL, must_change_password INTEGER NOT NULL DEFAULT 1, tracking_start TEXT, password_changed_at TEXT, last_login_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), work_schedule TEXT, created_by TEXT, role TEXT NOT NULL DEFAULT 'client', seller_name TEXT, UNIQUE (client_id, seller_name))",
  "CREATE TABLE client_auth_tokens (token_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, username TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))",
  "CREATE TABLE client_login_attempts (id TEXT PRIMARY KEY, username TEXT, ip TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))"
];

function fakeStytch(state) {
  return async function fetch(url, init) {
    const u = new URL(url);
    const body = JSON.parse(init.body || "{}");
    state.calls.push({ host: u.host, path: u.pathname, body });
    const reply = (status, data) => ({ ok: status < 300, status, json: async () => data });
    switch (u.pathname) {
      case "/v1/otps/sms/login_or_create":
      case "/v1/otps/whatsapp/login_or_create":
        return reply(200, { user_id: state.userFor[body.phone_number] || "user-" + body.phone_number.slice(-4), phone_id: "phone-" + body.phone_number.slice(-4) });
      case "/v1/otps/authenticate":
        return body.code === "123456" ? reply(200, { user_id: "user-" + body.method_id.slice(-4), method_id: body.method_id }) : reply(401, {});
    }
    return reply(404, {});
  };
}

function world(envOverrides) {
  const d = makeDb(["migrations/passkey_login.sql", "migrations/2026-10-19_sms_send_counters.sql"]);
  BASE_TABLES.forEach((s) => d.raw.exec(s));
  d.raw.prepare("INSERT INTO clients (id, name, owners, whatsapp, phone, language) VALUES ('c1', 'Acme Pools', 'Maria Silva', '(407) 555-0101', NULL, 'pt')").run();
  d.raw.prepare("INSERT INTO clients (id, name, owners, whatsapp, phone, language) VALUES ('c2', 'Brasil Co', 'Ana', '+55 11 98765 4321', NULL, 'pt')").run();
  const state = { calls: [], telegram: [], userFor: {}, clockMs: Date.now(), user: null };
  const stubs = Object.assign({}, baseStubs, {
    jsonErr2: (pt, en, status, extra) => Object.assign({ status: status || 400, error: en, error_pt: pt, error_en: en }, extra || {}),
    fetch: fakeStytch(state),
    notifyNicoleTelegram: async (env, msg) => { state.telegram.push(msg); },
    publicReadRateLimited: () => false,
    passkeyNow: () => new Date(state.clockMs),
    authenticate: async () => state.user,
    actorName: (u) => (u && (u.display_name || u.role)) || null,
    docPdfRenderSession: async () => null
  });
  const F = build(FNS, VARS, stubs);
  const env = Object.assign({ DB: d.DB, PASSKEY_LOGIN_ENABLED: "1", STYTCH_PROJECT_ID: "x", STYTCH_SECRET: "y" }, envOverrides || {});
  return { d, F, env, state };
}
function rq(method, path, body, ip) {
  return { method, url: "https://apex-api.test" + path, headers: { get: (k) => (k === "CF-Connecting-IP" ? (ip || "1.1.1.1") : null) }, json: async () => body || {} };
}
const OWNER = { role: "client", client_id: "c1", login_role: "client", display_name: "Acme Pools", auth_method: "password" };
const tokenOf = (url) => url.split("?t=")[1];
async function addPerson(w, phone, name, clientId) {
  w.state.user = clientId === "c2" ? { role: "client", client_id: "c2", login_role: "client", display_name: "Brasil Co", auth_method: "password" } : OWNER;
  return w.F.passkeyRoute(rq("POST", "/api/gm/people", { name, role: "staff", phone }), w.env, "/api/gm/people", "POST");
}
async function send(w, t, ip) { return w.F.passkeyRoute(rq("POST", "/api/passkey-invite/send-code", { t }, ip), w.env, "/api/passkey-invite/send-code", "POST"); }

// ── 1. +1 uses SMS, +55 uses WhatsApp, with no choice ───────────────────────
{
  const w = world();
  ok(await w.F.passkeyChannelFor("+14075550001") === "sms", "channel: +1 always resolves to SMS");
  ok(await w.F.passkeyChannelFor("+5511987654321") === "whatsapp", "channel: +55 always resolves to WhatsApp, no choice");
}

// ── 2. WhatsApp off: a +55 number is refused at person creation, owner invite and send-code ──
{
  const w = world({ PASSKEY_WHATSAPP_ENABLED: "" });
  const created = await addPerson(w, "+5511987654321", "Bia Souza");
  ok(created.status === 400 && /WhatsApp/.test(created.error_en) && /WhatsApp/.test(created.error_pt), "person creation: a +55 number is refused with the clear bilingual message while WhatsApp is off");

  w.state.user = { role: "developer", display_name: "Nicole" };
  const ownerInvite = await w.F.passkeyRoute(rq("POST", "/api/gm/clients/c2/owner-invite", {}), w.env, "/api/gm/clients/c2/owner-invite", "POST");
  ok(ownerInvite.status === 400 && /WhatsApp/.test(ownerInvite.error_en), "owner invite: a business whose only number is +55 is refused with the same message while WhatsApp is off");

  // Build an invite directly against the DB to test the send-code path (a
  // +55 number that somehow already has an invite, e.g. created before the
  // flag was turned off) -- it must answer the generic "try again later",
  // never a hint.
  w.d.raw.prepare("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status, created_at) VALUES ('pbr', 'c1', 'staff', 'Later BR', '+5511999998888', 'invited', datetime('now'))").run();
  const invite = await w.F.passkeyCreateInvite(w.env, "pbr", "first");
  const sendRes = await send(w, invite.invite_url.split("?t=")[1]);
  ok(sendRes.status === 429 && /later|mais tarde/i.test(sendRes.error_en + sendRes.error_pt), "send-code: a +55 number is refused with the generic try-again-later while WhatsApp is off");
  ok(w.state.calls.length === 0, "send-code: no Stytch call made for a +55 number while WhatsApp is off");
}

// ── 3. WhatsApp on: the WhatsApp endpoint is called with the right payload, same caps/alerts/cooldown/failures apply ──
{
  const w = world({ PASSKEY_WHATSAPP_ENABLED: "1" });
  const created = await addPerson(w, "+5511987654321", "Bia Souza");
  ok(created.status === 200, "WhatsApp on: a +55 person can be created");
  const t = tokenOf(created.data.invite_url);
  const sendRes = await send(w, t);
  ok(sendRes.status === 200, "WhatsApp on: send-code succeeds for a +55 number");
  const waCall = w.state.calls.find((c) => c.path === "/v1/otps/whatsapp/login_or_create");
  ok(!!waCall, "the WhatsApp one-time-code endpoint is called");
  ok(waCall.body.phone_number === "+5511987654321" && waCall.body.locale === "pt-br" && waCall.body.expiration_minutes === 5, "the WhatsApp call carries the stored number, pt-br locale and the usual code expiry");

  // Same cooldown applies.
  const cooldownRes = await send(w, t);
  ok(cooldownRes.status === 429, "WhatsApp on: the same 60-second cooldown applies");

  // Same 5-failure verify limit applies.
  w.state.clockMs += 61000;
  let last;
  for (let i = 0; i < 5; i++) { last = await w.F.passkeyRoute(rq("POST", "/api/passkey-invite/verify-code", { t, code: "000000" }), w.env, "/api/passkey-invite/verify-code", "POST"); }
  ok(last.status === 404 && last.restart === true, "WhatsApp on: the same 5-failure verify limit kills the link");
}

// ── 4. The separate WhatsApp daily cap and its own alert text ───────────────
{
  const w = world({ PASSKEY_WHATSAPP_ENABLED: "1", PASSKEY_WHATSAPP_DAILY_CAP: "4" });
  const toks = [];
  for (let i = 0; i < 5; i++) {
    const r = await addPerson(w, "+551198765432" + i, "Person " + i);
    toks.push(tokenOf(r.data.invite_url));
  }
  const results = [];
  for (let i = 0; i < 5; i++) { results.push((await send(w, toks[i], "8.8.8." + i)).status); }
  ok(results.slice(0, 4).every((s) => s === 200) && results[4] === 429, "WhatsApp daily cap: the 5th send app-wide is refused when PASSKEY_WHATSAPP_DAILY_CAP=4");
  ok(w.state.telegram.some((m) => /WhatsApp/.test(m) && /half/.test(m)) && w.state.telegram.some((m) => /WhatsApp/.test(m) && /daily cap/.test(m)), "WhatsApp cap: the alert text names WhatsApp specifically (own message text)");

  // An SMS (+1) daily cap is tracked completely separately.
  const w2 = world({ PASSKEY_SMS_DAILY_CAP: "100", PASSKEY_WHATSAPP_ENABLED: "1", PASSKEY_WHATSAPP_DAILY_CAP: "2" });
  const r1 = await addPerson(w2, "+5511999990001", "BR A");
  const r2 = await addPerson(w2, "4075550099", "US A");
  await send(w2, tokenOf(r1.data.invite_url), "9.1.1.1");
  const usSend = await send(w2, tokenOf(r2.data.invite_url), "9.1.1.2");
  ok(usSend.status === 200, "an SMS (+1) send is unaffected by a near-exhausted WhatsApp cap (separate counters)");
}

// ── 5. The info route returns the channel ───────────────────────────────────
{
  const w = world({ PASSKEY_WHATSAPP_ENABLED: "1" });
  const r1 = await addPerson(w, "4075550088", "US Info");
  const info1 = await w.F.passkeyRoute(rq("GET", "/api/passkey-invite/info?t=" + encodeURIComponent(tokenOf(r1.data.invite_url))), w.env, "/api/passkey-invite/info", "GET");
  ok(info1.data.channel === "sms", "info route: a +1 invite reports channel 'sms'");
  const r2 = await addPerson(w, "+5511988887777", "BR Info");
  const info2 = await w.F.passkeyRoute(rq("GET", "/api/passkey-invite/info?t=" + encodeURIComponent(tokenOf(r2.data.invite_url))), w.env, "/api/passkey-invite/info", "GET");
  ok(info2.data.channel === "whatsapp", "info route: a +55 invite reports channel 'whatsapp'");
}

// ── A Brazil sign in number is the area code plus nine digits, for everyone ──
{
  const w = world({ PASSKEY_WHATSAPP_ENABLED: "1" });
  for (const bad of ["+551133334444", "+551198765432", "+5511887654321"]) {
    const r = await addPerson(w, bad, "Short BR");
    ok(r.status === 400 && /phone number/i.test(r.error_en), "add person: " + bad + " is refused (" + r.status + ")");
  }
  ok((await addPerson(w, "+5511977776666", "Full BR")).status === 200, "add person: area code plus nine digits is accepted");
  ok((await addPerson(w, "4075550144", "Full US")).status === 200, "add person: a United States number is unchanged");
  w.state.user = { role: "developer", display_name: "Nicole" };
  const typed = await w.F.passkeyRoute(rq("POST", "/api/gm/clients/c2/owner-invite", { phone: "+551133334444" }), w.env, "/api/gm/clients/c2/owner-invite", "POST");
  ok(typed.status === 400 && /phone number/i.test(typed.error_en), "owner invite: a short Brazil number is refused (" + typed.status + ")");
  w.d.raw.prepare("UPDATE clients SET whatsapp = '+551133334444', phone = NULL WHERE id = 'c2'").run();
  w.d.raw.prepare("DELETE FROM login_people WHERE client_id = 'c2' AND role = 'client'").run();
  const stored = await w.F.passkeyRoute(rq("POST", "/api/gm/clients/c2/owner-invite", {}), w.env, "/api/gm/clients/c2/owner-invite", "POST");
  ok(stored.status === 400 && stored.need_phone === true, "owner invite: a short stored Brazil number asks for the number (" + stored.status + ")");
}

// ── 6. The two phone boxes: Brazil and United States, typed and pasted ──────
// The real formatters from nav.js and the real submit functions from
// portal.html (Add person) and client.html (owner invite).
{
  const file = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
  const cut = (src, start, end) => { const i = src.indexOf(start); if (i < 0) { return ""; } const j = src.indexOf(end, i); return src.slice(i, j + end.length); };
  const nav = file("nav.js"), portal = file("portal.html"), client = file("client.html");
  const navCode = cut(nav, "  window.apexFormatPhoneInput = function (el) {", "\n  };") + "\n" + cut(nav, "  window.apexFormatPhoneByCountry = function (el, countryCode) {", "\n  };");
  async function sentBy(screen, cc, input, how) {
    const els = { peopleName: { value: "Ana" }, peoplePhone: { value: "" }, peopleCountry: { value: cc }, ownerInvitePhone: { value: "" }, ownerInviteCountry: { value: cc } };
    let sent = null;
    const ctx = vm.createContext({
      window: {}, document: { getElementById: (id) => els[id] || null },
      isEn: () => true, t: (pt, en) => en, renderPeopleCard: () => {}, renderOwnerInvite: () => {}, portalPeopleLoad: () => {}, peopleApiErr: () => "",
      CLIENT_ID: "c1", peopleState: { role: "staff" }, ownerInvite: {}, encodeURIComponent,
      apiFetch: (u, o) => { sent = o.body.phone; return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }); }
    });
    vm.runInContext(navCode, ctx);
    const box = screen === "portal" ? els.peoplePhone : els.ownerInvitePhone;
    const fmt = (el) => { ctx.__el = el; ctx.__cc = cc; vm.runInContext("window.apexFormatPhoneByCountry && window.apexFormatPhoneByCountry(__el, __cc)", ctx); };
    if (how === "typed") { for (const ch of input) { box.value += ch; fmt(box); } } else { box.value = input; fmt(box); }
    const shown = box.value;
    vm.runInContext(screen === "portal" ? cut(portal, "    function peopleAdd() {", "\n    }\n") + "\npeopleAdd();" : cut(client, "    function ownerInviteCreate() {", "\n    }\n") + "\nownerInviteCreate();", ctx);
    await new Promise((r) => setImmediate(r));
    return { sent: sent, shown: shown };
  }
  const CASES = [
    ["55", "11987654321", "+5511987654321"], ["55", "21987654321", "+5521987654321"], ["55", "55987654321", "+5555987654321"],
    ["55", "1133334444", "+551133334444"], ["55", "+5511987654321", "+5511987654321"],
    ["1", "8135550100", "+18135550100"], ["1", "18135550100", "+18135550100"], ["1", "+18135550100", "+18135550100"]
  ];
  const F = world({}).F;
  for (const [cc, input, want] of CASES) {
    for (const how of ["typed", "pasted"]) {
      for (const screen of ["portal", "client"]) {
        const r = await sentBy(screen, cc, input, how);
        const n = r.sent ? F.passkeyNormalizePhone(r.sent) : {};
        ok(r.sent === want && n.e164 === want, (screen === "portal" ? "Add person" : "owner invite") + ", " + (cc === "55" ? "Brazil" : "United States") + " " + input + " " + how + ": sends " + want + " (shown " + r.shown + ", sent " + r.sent + ")");
      }
    }
  }
  const mob = await sentBy("portal", "55", "21987654321", "typed"), land = await sentBy("portal", "55", "1133334444", "typed");
  ok(mob.shown === "(21) 98765-4321" && land.shown === "(11) 3333-4444", "Brazil is shown as (21) 98765-4321 and (11) 3333-4444 (" + mob.shown + ", " + land.shown + ")");
  ok(/onchange="peopleCountryChanged\(\)"/.test(portal) && /\(11\) 98765-4321/.test(portal), "Add person reformats and changes the placeholder when the country changes");
  ok(/id="ownerInviteCountry"/.test(client) && /Select the country, enter the owner&#39;s mobile number and confirm\./.test(client) && /Escolha o pa&iacute;s, digite o celular do dono e confirme\./.test(client), "the owner invite box has the country select and the new hint line");
  for (const f of ["nav.js", "portal.html", "client.html"]) { ok(file(f) === file("ios/App/App/public/" + f), "the iOS copy of " + f + " carries the same code"); }
}

// ── 7. Words by channel: the owner invite answers, the invite page, the card ──
for (const on of ["1", ""]) {
  const w = world({ PASSKEY_WHATSAPP_ENABLED: on });
  w.state.user = { role: "developer", display_name: "Admin" };
  const br = await w.F.passkeyRoute(rq("GET", "/api/gm/clients/c2/owner-invite"), w.env, "/api/gm/clients/c2/owner-invite", "GET");
  const us = await w.F.passkeyRoute(rq("GET", "/api/gm/clients/c1/owner-invite"), w.env, "/api/gm/clients/c1/owner-invite", "GET");
  const label = on ? "WhatsApp on" : "WhatsApp off";
  ok(br.data.channel === "whatsapp" && us.data.channel === "sms", label + ": the preview names the channel (" + br.data.channel + ", " + us.data.channel + ")");
  if (on) {
    ok(!br.data.whatsapp_soon, label + ": no coming soon notice");
    const made = await w.F.passkeyRoute(rq("POST", "/api/gm/clients/c2/owner-invite", {}), w.env, "/api/gm/clients/c2/owner-invite", "POST");
    ok(made.status === 200 && made.data.channel === "whatsapp", label + ": the POST answer names the channel");
    const madeUs = await w.F.passkeyRoute(rq("POST", "/api/gm/clients/c1/owner-invite", {}), w.env, "/api/gm/clients/c1/owner-invite", "POST");
    ok(madeUs.status === 200 && madeUs.data.channel === "sms", label + ": and sms for a +1 owner");
  } else {
    ok(br.data.whatsapp_soon === true && br.data.soon_pt === "Números do Brasil estarão disponíveis em breve (WhatsApp)." && br.data.soon_en === "Brazilian numbers will be available soon (WhatsApp).", label + ": the preview carries the same coming soon text, in both languages");
    ok(!us.data.whatsapp_soon, label + ": a +1 owner has no notice");
  }
  const none = await w.F.passkeyRoute(rq("GET", "/api/gm/clients/nobody/owner-invite"), w.env, "/api/gm/clients/nobody/owner-invite", "GET");
  ok(none.status === 404, label + ": an unknown client is still 404");
}
{
  const file = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
  const cut = (src, start, end) => { const i = src.indexOf(start); if (i < 0) { return ""; } const j = src.indexOf(end, i); return src.slice(i, j + end.length); };
  const page = file("invite-login.html"), client = file("client.html"), worker = file("worker/index.js");
  const label = (channel) => {
    const els = {};
    const ctx = vm.createContext({ document: { getElementById: (id) => (els[id] = els[id] || { innerHTML: "", hidden: false }) } });
    vm.runInContext(cut(page, "    function inviteEsc(s) {", "\n    }\n") + cut(page, "    function inviteBi(pt, en) {", "\n    }\n") + cut(page, "    function inviteRenderInfo(info) {", "\n    }\n"), ctx);
    ctx.__i = { name: "Ana", business_name: "Acme", masked_phone: "***4321", channel: channel };
    vm.runInContext("inviteRenderInfo(__i)", ctx);
    return (els.sendStepLabel || {}).innerHTML || "";
  };
  ok(/id="sendStepLabel"/.test(page) && label("whatsapp").indexOf("1 · Código no WhatsApp") !== -1 && label("whatsapp").indexOf("1 · Code on WhatsApp") !== -1, "invite page, WhatsApp: the step reads \"1 · Código no WhatsApp\" / \"1 · Code on WhatsApp\"");
  ok(label("sms").indexOf("1 · Código por SMS") !== -1 && label("sms").indexOf("1 · Code by text") !== -1, "invite page, text message: the step is unchanged");
  const card = (state) => {
    const box = { innerHTML: "" };
    const ctx = vm.createContext({ document: { getElementById: (id) => (id === "ownerInviteBody" ? box : null) }, escHtml: (s) => String(s), t: (pt, en) => en });
    ctx.ownerInvite = Object.assign({ preview: null, result: null, editing: false, err: "", busy: false, copied: false, cc: "1", typed: "" }, state);
    vm.runInContext(cut(client, "    function renderOwnerInvite() {", "\n    }\n") + "\nrenderOwnerInvite();", ctx);
    return box.innerHTML;
  };
  const wa = card({ preview: { has_phone: true, masked_phone: "***4321", channel: "whatsapp" } });
  ok(wa.indexOf("O c&oacute;digo de acesso vai pelo WhatsApp para <strong>***4321</strong>.") !== -1 && wa.indexOf("The access code will be sent on WhatsApp to <strong>***4321</strong>.") !== -1, "owner card, WhatsApp: the code is sent on WhatsApp");
  const sms = card({ preview: { has_phone: true, masked_phone: "***0101", channel: "sms" } });
  ok(sms.indexOf("vai por SMS para <strong>***0101") !== -1 && sms.indexOf("will be texted to <strong>***0101") !== -1, "owner card, text message: unchanged");
  const soon = card({ preview: { has_phone: true, masked_phone: "***4321", channel: "whatsapp", whatsapp_soon: true, soon_pt: "SOON-PT", soon_en: "SOON-EN" } });
  ok(soon.indexOf("SOON-PT") !== -1 && soon.indexOf("SOON-EN") !== -1 && soon.indexOf("sent on WhatsApp to") === -1, "owner card, WhatsApp off: the coming soon text replaces the code line");
  const made = card({ result: { masked_phone: "***4321", channel: "whatsapp", invite_url: "u" } });
  ok(made.indexOf("Link criado. O c&oacute;digo vai pelo WhatsApp para ***4321. Vale por 72 horas.") !== -1 && made.indexOf("Link created. The code is sent on WhatsApp to ***4321. Valid for 72 hours.") !== -1, "owner card, link created on WhatsApp");
  const madeSms = card({ result: { masked_phone: "***0101", channel: "sms", invite_url: "u" } });
  ok(madeSms.indexOf("The code is texted to ***0101") !== -1, "owner card, link created by text: unchanged");
  ok(client.indexOf("recebe um c&oacute;digo por SMS") === -1 && client.indexOf("gets a code by text") === -1 && (client.match(/recebe um c&oacute;digo no celular/g) || []).length === 3 && (client.match(/gets a code on their phone/g) || []).length === 3, "the three intro lines say a code on their phone");
  ok(client.indexOf("c&oacute;digo no celular e passkey.") !== -1 && client.indexOf("a code on their phone and a passkey.") !== -1 && worker.indexOf("(text code and passkey)") === -1, "the Business System note says a code on their phone, and the Worker has no older wording");
  for (const f of ["invite-login.html", "client.html"]) { ok(file(f) === file("ios/App/App/public/" + f), "the iOS copy of " + f + " carries the same code"); }
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
