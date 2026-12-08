// No new old style (username and password) logins. Staff actions that used to
// make one now make the passkey invite. Old logins keep working. Same harness
// as test-passkey-login.mjs: the real Worker functions on an in-memory SQLite.
//
//   node scripts/test-no-new-old-logins.mjs
import { createHash } from "node:crypto";
import { makeDb, build, baseStubs, workerSrc, fnSrc, hasFn } from "./fixtures/d1-shim.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };

const FNS = [
  "passkeyEnabled", "passkeyAppReady", "passkeyIso", "passkeyFail", "passkeyConstantEq", "passkeyB64url",
  "passkeyNewToken", "passkeyTokenShapeOk", "passkeyNormalizePhone", "passkeyPhoneError", "passkeyCountryCode",
  "passkeyCountryAllowed", "passkeyMaskPhone", "passkeySmsCap", "passkeyFirstName", "stytchBaseUrl", "stytchCall",
  "passkeyParseOptions", "passkeyCredentialString", "passkeyMintSession", "twoViewsRememberKey", "passkeySigninRateLimited",
  "handleGetPasskeyStatus", "handlePostPasskeyLoginStart", "handlePostPasskeyLoginFinish", "passkeyCreateInvite",
  "passkeyLoadInvite", "passkeyInviteUsable", "passkeyInviteMessage", "passkeyInviteMessageFor",
  "handleGetPasskeyInviteInfo", "passkeyMaybeAlert", "passkeySmsMonthlyCap", "sendCounterMonthlyCap", "sendCounterRead", "sendCounterIncrement", "sendCounterMonthKey", "sendCounterMaybeAlert", "sendCounterMonthlyBlocked", "easternDateStr", "adultConfirmRecord", "handlePostPasskeyInviteSendCode", "twoViewsUsePasskeyMsg", "twoViewsBadFlags", "affiliateBadInput", "twoViewsNoMatch", "twoViewsBusinessUsesPasskey", "twoViewsProve", "twoViewsMirror", "twoViewsCloseDevices", "affiliateMissingTable",
  "handlePostPasskeyInviteVerifyCode", "passkeyEnsureLogin", "handlePostPasskeyInviteRegister",
  "passkeyPeopleActor", "passkeyMayManage", "passkeyMayView", "passkeyPublicPerson", "passkeyInviterName", "passkeyInviteResponse",
  "passkeyForbidden", "handleGetGmPeople", "handlePostGmPeople", "passkeyLoadPersonFor", "handlePostGmPersonInvite",
  "handlePostGmPersonStatus", "handleGmOwnerInvite", "passkeyIsRoutePath", "passkeyRoute",
  "loginRoleRuleHit", "loginRoleDenied", "enforceClientRoleGate", "enforceClientRoleGateChecks",
  "clientRequestAllowed", "sellerRequestAllowed",
  "sessionSellerName", "isAdminRole", "gmStr", "sha256Hex", "generateClientToken", "handlePostClientLogin",
  "verifyPassword", "hashPassword", "pbkdf2Hash", "bytesToB64", "b64ToBytes", "authenticateClientToken", "clientAccessState", "clientAccessIsOff", "passkeyInviteOffBlock", "accessOffRefusal", "billingRefusalKind", "billingIssueToken", "loginPeopleAllDisabled", "loginPersonIsOff", "loginSwitchedOff", "loginTurnedOff", "loginDropRegistrations", "loginEndSessions", "loginStopLostPassword", "loginOldSellerLogins",
  // Login completion build (Changes A-K): device limit / labels, WhatsApp
  // channel, the audit log and its auto-recorders, seats, country anomaly,
  // "my devices", device-event / loss review, legacy cutover, source tag.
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
  "handlePostGmClientSeatPolicy", "handleGetGmClientSeatUsage", "handlePostGmClientSource",
  "handlePostClientLoginCreate", "handleGetClientLoginStatus", "handlePostGmSellerLoginDecision", "generateTempPassword", "passkeyOffForNewAccess"
].concat(["createSellerLogin"].filter(hasFn));
const VARS = [
  "TERMS_VERSION", "ADULT_CONFIRM_KIND", "PASSKEY_RP_ID", "PASSKEY_INVITE_URL", "PASSKEY_APP_STORE_URL", "PASSKEY_INVITE_HOURS", "PASSKEY_CODE_MINUTES",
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

// ── Fake Stytch ───────────────────────────────────────────────────────────
function fakeStytch(state) {
  return async function fetch(url, init) {
    const u = new URL(url);
    const body = JSON.parse(init.body || "{}");
    state.calls.push({ host: u.host, path: u.pathname, body, auth: init.headers.Authorization });
    const reply = (status, data) => ({ ok: status < 300, status, json: async () => data });
    if (state.down) { return reply(500, { error_type: "internal_server_error" }); }
    switch (u.pathname) {
      case "/v1/otps/sms/login_or_create":
        return reply(200, { user_id: state.userFor[body.phone_number] || "user-" + body.phone_number.slice(-4), phone_id: "phone-" + body.phone_number.slice(-4) });
      case "/v1/otps/authenticate":
        return body.code === "123456"
          ? reply(200, { user_id: "user-" + body.method_id.slice(-4), method_id: body.method_id })
          : reply(401, { error_type: "unauthorized_credentials" });
      case "/v1/webauthn/register/start":
        return reply(200, { user_id: body.user_id, public_key_credential_creation_options: JSON.stringify({ challenge: "Y2hhbGxlbmdl", rp: { id: body.domain, name: "Apex" }, user: { id: "dXNlcg", name: "x", displayName: "x" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }] }) });
      case "/v1/webauthn/register": {
        const c = JSON.parse(body.public_key_credential);
        if (c.bad) { return reply(400, { error_type: "invalid_public_key_credential" }); }
        return reply(200, { user_id: body.user_id, webauthn_registration_id: c.reg });
      }
      case "/v1/webauthn/authenticate/start":
        return reply(200, { user_id: "", public_key_credential_request_options: JSON.stringify({ challenge: "c2lnbmlu", rpId: body.domain, allowCredentials: [] }) });
      case "/v1/webauthn/authenticate": {
        const c = JSON.parse(body.public_key_credential);
        if (c.bad) { return reply(401, { error_type: "unauthorized_credentials" }); }
        return reply(200, { user_id: c.user, webauthn_registration_id: c.reg });
      }
    }
    return reply(404, {});
  };
}

function world(envOverrides) {
  const d = makeDb(["migrations/gm_seller_login_requests.sql", "migrations/passkey_login.sql", "migrations/2026-10-19_sms_send_counters.sql", "migrations/2026-11-05_terms_acceptances.sql"]);
  BASE_TABLES.forEach((s) => d.raw.exec(s));
  d.raw.prepare("INSERT INTO clients (id, name, owners, whatsapp, phone, language) VALUES ('c1', 'Acme Pools', 'Maria Silva, Joao', '(407) 555-0101', NULL, 'pt')").run();
  d.raw.prepare("INSERT INTO clients (id, name, owners, whatsapp, phone, language) VALUES ('c2', 'Other Co', 'Ana', NULL, NULL, 'en')").run();
  const state = { calls: [], telegram: [], userFor: {}, down: false, clockMs: Date.now(), user: null };
  const stubs = Object.assign({}, baseStubs, {
    jsonOk: (data) => Object.assign(new Response(JSON.stringify(data), { status: 200 }), { data }),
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
  const env = Object.assign({
    DB: d.DB, PASSKEY_LOGIN_ENABLED: "1", STYTCH_PROJECT_ID: "project-test-x", STYTCH_SECRET: "secret-test-x"
  }, envOverrides || {});
  return { d, F, env, state };
}

function rq(method, path, body, ip, auth) {
  return {
    method, url: "https://apex-api.test" + path,
    headers: { get: (k) => (k === "CF-Connecting-IP" ? (ip === undefined ? "1.1.1.1" : ip) : (k === "Authorization" ? (auth || null) : null)) },
    json: async () => body || {}
  };
}
const OWNER = { role: "client", client_id: "c1", login_role: "client", display_name: "Acme Pools", auth_method: "password" };
const tokenOf = (url) => url.split("?t=")[1];

async function addPerson(w, role, phone, name, user) {
  w.state.user = user || OWNER;
  return w.F.passkeyRoute(rq("POST", "/api/gm/people", { name: name || "Pat Lee", role, phone }), w.env, "/api/gm/people", "POST");
}
async function send(w, t, ip) { return w.F.passkeyRoute(rq("POST", "/api/passkey-invite/send-code", { t }, ip), w.env, "/api/passkey-invite/send-code", "POST"); }
async function verify(w, t, code) { return w.F.passkeyRoute(rq("POST", "/api/passkey-invite/verify-code", { t, code }), w.env, "/api/passkey-invite/verify-code", "POST"); }
async function register(w, t, cred) { return w.F.passkeyRoute(rq("POST", "/api/passkey-invite/register", { t, credential: cred, adult_confirmed: true }), w.env, "/api/passkey-invite/register", "POST"); }
async function info(w, t) { return w.F.passkeyRoute(rq("GET", "/api/passkey-invite/info?t=" + encodeURIComponent(t)), w.env, "/api/passkey-invite/info", "GET"); }
async function finish(w, cred, ip) { return w.F.passkeyRoute(rq("POST", "/api/passkey-login/finish", { credential: cred }, ip), w.env, "/api/passkey-login/finish", "POST"); }
async function completeInvite(w, t, reg) {
  await send(w, t);
  const v = await verify(w, t, "123456");
  if (v.status !== 200) { throw new Error("verify failed " + JSON.stringify(v)); }
  return register(w, t, { id: "cred", reg: reg || "reg-1" });
}


const ADMIN = { role: "developer", display_name: "Alice" };
const usable = (w) => w.d.q("SELECT username FROM client_logins WHERE password_hash LIKE 'pbkdf2$%'").map((r) => r.username);
const invites = (w) => w.d.q("SELECT i.id, p.client_id, p.role, p.display_name FROM login_invites i JOIN login_people p ON p.id = i.person_id");
const create = (w, cid, user) => { w.state.user = user || ADMIN; return w.F.handlePostClientLoginCreate(cid, rq("POST", "/api/clients/" + cid + "/login", {}), w.env); };
const decide = (w, id, body, user, decision) => { w.state.user = user || ADMIN; return w.F.handlePostGmSellerLoginDecision(id, decision || "approve", rq("POST", "/x", body || {}), w.env); };
const ask = (w, id, cid, name) => w.d.raw.prepare("INSERT INTO gm_seller_login_requests (id, client_id, seller_name, status) VALUES (?, ?, ?, 'pending')").run(id, cid, name);
const status = (w, id) => w.d.q("SELECT status FROM gm_seller_login_requests WHERE id = '" + id + "'")[0].status;

// 1. The only INSERT into client_logins is the passkey only row.
{
  const n = workerSrc.split("INSERT INTO client_logins").length - 1;
  ok(n === 1 && fnSrc("passkeyEnsureLogin").includes("INSERT INTO client_logins") && fnSrc("passkeyEnsureLogin").includes("PASSKEY_ONLY_HASH"),
    "the only INSERT into client_logins writes the passkey only row (found " + n + ")");
}
// 2. Consulting and business system owners get an invite.
for (const plan of ["consulting", "business_system"]) {
  const w = world();
  w.d.raw.prepare("UPDATE clients SET plan = ?, email = 'maria@example.com' WHERE id = 'c1'").run(plan);
  const r = await create(w, "c1");
  ok(r.status === 200 && /invite-login\.html\?t=/.test((r.data && r.data.invite_url) || "") && !r.data.temp_password, plan + " owner: the answer is an invite, no password (" + r.status + ")");
  const inv = invites(w);
  ok(inv.length === 1 && inv[0].client_id === "c1" && inv[0].role === "client", plan + " owner: one owner invite for that business");
  ok(usable(w).length === 0 && w.d.q("SELECT username FROM client_logins").length === 0, plan + " owner: no login row yet");
  const done = r.data && r.data.invite_url ? await completeInvite(w, tokenOf(r.data.invite_url), "reg-" + plan) : { status: 0 };
  const rows = w.d.q("SELECT * FROM client_logins");
  ok(done.status === 200 && rows.length === 1 && rows[0].password_hash === "PASSKEY_ONLY" && rows[0].role === "client" && !!rows[0].tracking_start,
    plan + " owner: accepting makes a passkey only login with a tracking start date");
}
// 3. A passkey only owner row never gets a password.
{
  const w = world();
  w.d.raw.prepare("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role) VALUES ('pk-own', 'c1', 'PASSKEY_ONLY', 0, 'client')").run();
  const st = await w.F.handleGetClientLoginStatus("c1", rq("GET", "/x"), Object.assign((w.state.user = ADMIN, {}), w.env));
  ok(st.data.exists === true && st.data.password_login === false, "status says a passkey only login has no password");
  const r = await create(w, "c1");
  ok(r.status === 200 && !!r.data.invite_url && usable(w).length === 0, "reset on a passkey only owner gives an invite, never a password");
}
// 4. Old logins: reset and sign in work as before.
{
  const w = world();
  const hash = await w.F.hashPassword("old-password-123");
  w.d.raw.prepare("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role) VALUES ('acmepools', 'c1', ?, 0, 'client')").run(hash);
  const signin = (pw) => w.F.handlePostClientLogin(rq("POST", "/api/auth/client-login", { username: "acmepools", password: pw }), w.env);
  ok((await signin("old-password-123")).status === 200, "an existing old login still signs in");
  const r = await create(w, "c1");
  ok(r.status === 200 && r.data.reset === true && r.data.username === "acmepools" && !!r.data.temp_password, "password reset of an existing old login still works");
  ok((await signin(r.data.temp_password)).status === 200 && invites(w).length === 0, "the new temporary password signs in; no invite was made");
}
// 5. Salesperson approval gives an invite, once.
{
  const w = world();
  ask(w, "q1", "c1", "Rui Vendas");
  const none = await decide(w, "q1", {});
  ok(none.status === 400 && none.need_phone === true && status(w, "q1") === "pending" && usable(w).length === 0, "no phone: asks for it, request stays pending, nothing created");
  const bad = await decide(w, "q1", { phone: "12" });
  ok(bad.status === 400 && status(w, "q1") === "pending", "bad phone: refused, request stays pending");
  const r = await decide(w, "q1", { phone: "+14075550177" });
  ok(r.status === 200 && /invite-login\.html\?t=/.test((r.data && r.data.invite_url) || "") && !r.data.temp_password && status(w, "q1") === "approved", "approval makes a salesperson invite (" + r.status + ")");
  const again = await decide(w, "q1", { phone: "+14075550177" });
  const inv = invites(w);
  ok(again.status === 200 && again.data.already === true && inv.length === 1 && inv[0].role === "seller" && inv[0].display_name === "Rui Vendas", "approving twice makes one invite");
  ok(usable(w).length === 0, "approval creates no password login");
  const done = inv.length && r.data && r.data.invite_url ? await completeInvite(w, tokenOf(r.data.invite_url), "reg-s") : { status: 0 };
  const row = w.d.q("SELECT * FROM client_logins")[0] || {};
  ok(done.status === 200 && row.role === "seller" && row.seller_name === "Rui Vendas" && row.password_hash === "PASSKEY_ONLY", "accepting makes a salesperson login with no password, scoped to that name");
}
{
  const w = world();
  ask(w, "q2", "c1", "Bia Souza");
  const both = await Promise.all([decide(w, "q2", { phone: "+14075550178" }), decide(w, "q2", { phone: "+14075550178" })]);
  ok(both.every((x) => x.status === 200) && invites(w).length === 1, "two approvals at the same moment make one invite");
}
{
  const w = world();
  w.d.raw.prepare("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES ('old.seller', 'c1', 'pbkdf2$x$y$z', 0, 'seller', 'Olga')").run();
  ask(w, "q3", "c1", "Olga");
  const r = await decide(w, "q3", {});
  ok(r.status === 200 && r.data.already === true && r.data.username === "old.seller" && invites(w).length === 0 && status(w, "q3") === "approved", "a salesperson with an old login keeps it; no invite");
}
{
  const w = world({ PASSKEY_LOGIN_ENABLED: "" });
  ask(w, "q4", "c1", "Rui");
  const a = await decide(w, "q4", { phone: "+14075550179" });
  const b = await create(w, "c1");
  ok(a.status === 503 && b.status === 503 && status(w, "q4") === "pending" && w.d.q("SELECT username FROM client_logins").length === 0, "with passkey login switched off, nothing is created at all");
}
// 6. One business cannot invite for another.
{
  const w = world();
  ask(w, "q5", "c2", "Zed");
  ok((await create(w, "c2", OWNER)).status === 403, "an owner cannot use the staff login route on another business");
  ok((await decide(w, "q5", { phone: "+14075550180" }, OWNER)).status === 403 && status(w, "q5") === "pending", "an owner cannot approve another business's request");
  w.state.user = OWNER;
  const oi = await w.F.passkeyRoute(rq("POST", "/api/gm/clients/c2/owner-invite", { phone: "+14075550181" }), w.env, "/api/gm/clients/c2/owner-invite", "POST");
  ok(oi.status === 403 && invites(w).length === 0, "an owner cannot make an owner invite for another business");
  await w.F.passkeyRoute(rq("POST", "/api/gm/people", { name: "Sly", role: "seller", phone: "+14075550182", client_id: "c2" }), w.env, "/api/gm/people", "POST");
  ok(invites(w).every((i) => i.client_id === "c1"), "an owner naming another business in the body still only invites into their own");
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
