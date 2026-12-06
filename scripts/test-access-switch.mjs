// The switch that turns off a business's access (run B, phase 11). The whole
// REAL Worker through its real router on an in-memory SQLite with the live
// schema. Google, the passkey service, the text service and Facebook are
// stand ins; every other outside request is refused. Nothing real is sent.
//
//   node scripts/test-access-switch.mjs
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { newWorld } from "./fixtures/flow-world.mjs";
import { fakeGoogle } from "./fixtures/fake-google.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
const sha = (s) => createHash("sha256").update(s).digest("hex");
const root = new URL("../", import.meta.url);
const realLog = console.log; const logged = [];
console.error = (...a) => { logged.push(a.join(" ")); };
console.log = (...a) => { const s = a.join(" "); if (/^(PASS|FAIL|---|\n|\d+ passed|   )/.test(s)) { realLog(s); } else { logged.push(s); } };

const sent = { stytch: [], twilio: [] };
const J = (body, status) => new Response(JSON.stringify(body), { status: status || 200, headers: { "Content-Type": "application/json" } });
const google = await fakeGoogle("test", async (u, init) => {
  if (u.host.indexOf("stytch.com") !== -1) {
    const b = JSON.parse(init.body || "{}");
    sent.stytch.push(u.pathname);
    if (u.pathname.indexOf("/v1/otps/sms/") === 0) { return J({ user_id: "st-invitee", phone_id: "phone-1" }); }
    if (u.pathname === "/v1/otps/authenticate") { return J({ user_id: "st-invitee" }); }
    if (u.pathname === "/v1/webauthn/register/start") { return J({ user_id: b.user_id, public_key_credential_creation_options: JSON.stringify({ challenge: "x", rp: { id: "a" }, user: { id: "u" }, pubKeyCredParams: [] }) }); }
    if (u.pathname === "/v1/webauthn/register") { return J({ user_id: b.user_id, webauthn_registration_id: "reg-new" }); }
    if (u.pathname === "/v1/webauthn/authenticate") { const c = JSON.parse(b.public_key_credential); return J({ user_id: c.user, webauthn_registration_id: c.reg }); }
    return J({}, 404);
  }
  if (u.host === "api.twilio.com") { sent.twilio.push(String(init.body)); return J({ sid: "SM" + sent.twilio.length }); }
  if (u.host === "graph.facebook.com") {
    return J({ id: "5001", created_time: "2026-10-05T18:14:00+0000", form_id: "1", field_data: [{ name: "full_name", values: ["Face Lead"] }, { name: "phone_number", values: ["+14075550142"] }] });
  }
  return null;
});

const MIGRATIONS = ["migrations/2026-11-05_booking_sms_consent.sql", "migrations/2026-11-05_terms_acceptances.sql", "migrations/2026-11-10_gm_events_customer_language.sql",
  "migrations/2026-11-10_meeting_texts.sql", "migrations/2026-11-10_text_replies_visible.sql", "migrations/2026-11-10_text_queue_phone.sql", "migrations/2026-11-13_lead_reason_pause_finance.sql"];
const SWITCH = "migrations/2026-12-05_client_access_switch.sql";
const LANDING = "https://landing.example.test/start.html";
function pwHash(p) { const salt = randomBytes(16); return "pbkdf2$100000$" + salt.toString("base64") + "$" + pbkdf2Sync(p, salt, 100000, 32, "sha256").toString("base64"); }
const HASH = pwHash("right-pass-9x");
const INVITE = "I".repeat(43);

async function world(plan, o) {
  o = o || {};
  const migrations = MIGRATIONS.concat(o.noTable || !existsSync(new URL(SWITCH, root)) ? [] : [SWITCH]);
  const w = newWorld({ migrations: migrations, env: Object.assign({
    PASSKEY_LOGIN_ENABLED: "1", STYTCH_PROJECT_ID: "p", STYTCH_SECRET: "s", BS_LANDING_URL: LANDING, DOC_PDF_SECRET: "doc-secret-1234567890",
    VAULT_SERVICE_TOKEN: "vault-token-abcdef", REMINDER_TEXTS_ENABLED: "1", REMINDER_TEXTS_BOOKING_LINK: "1", REMINDER_TEXTS_ADMIN_MEETINGS: "1",
    TWILIO_ACCOUNT_SID: "AC1", TWILIO_API_KEY_SID: "SK1", TWILIO_API_KEY_SECRET: "x", TWILIO_MESSAGING_SERVICE_SID: "MG1",
    META_APP_ID: "1", META_APP_SECRET: "meta-secret", META_LOGIN_CONFIG_ID: "c", META_WEBHOOK_VERIFY_TOKEN: "v" }, o.env || {}) });
  const d = w.d, CID = w.CID;
  d.x("UPDATE clients SET plan = ?, link_slug = 'abcdefghij2345' WHERE id = ?", plan, CID);
  d.x("INSERT INTO clients (id, name, plan, status) VALUES ('client-2', 'Other Business', ?, 'active')", plan);
  d.x("UPDATE client_logins SET password_hash = ? WHERE username = 'owner1'", HASH);
  const add = (u, cid, role, name) => {
    d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (?, ?, ?, 0, ?, ?)", u, cid, HASH, role, name);
    w.tokens[u] = "capt_" + sha("tok-" + u).slice(0, 40);
    d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, ?, ?, ?)", sha(w.tokens[u]), cid, u, new Date(Date.now() + 3600000).toISOString());
  };
  add("partner1", CID, "partner", "Paula Partner"); add("money1", CID, "staff_finance", "Mona Money"); add("staff1", CID, "staff", "Stan Staff"); add("owner2", "client-2", "client", null);
  [["dev@apex.test", "developer"], ["rafa@apex.test", "rafa"], ["alice@apex.test", "alice"], ["new@apex.test", "support"]].forEach((u) => d.x("INSERT INTO users (email, role) VALUES (?, ?)", u[0], u[1]));
  d.x("INSERT INTO users (email, role, client_id) VALUES ('boss@gmail.test', 'client', ?)", CID);
  for (const [k, e] of [["dev", "dev@apex.test"], ["rafa", "rafa@apex.test"], ["alice", "alice@apex.test"], ["support", "new@apex.test"]]) { w.tokens[k] = await google.token(e); }
  w.tokens.google = await google.token("boss@gmail.test", Math.floor(Date.now() / 1000) - 600);
  w.tokens.vault = "vault-token-abcdef";
  // Passkey people: the owner with a passkey, and a person with an open invite.
  d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, stytch_user_id, status) VALUES ('p-owner', ?, 'client', 'Pat Owner', '+14075550101', 'owner1', 'st-owner', 'active')", CID);
  d.x("INSERT INTO login_passkeys (id, person_id, webauthn_registration_id) VALUES ('k1', 'p-owner', 'reg-1')");
  d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status) VALUES ('p-new', ?, 'staff', 'Nia New', '+14075550102', 'invited')", CID);
  d.x("INSERT INTO login_invites (id, person_id, token_hash, expires_at, created_at, purpose) VALUES ('inv1', 'p-new', ?, ?, ?, 'first')", sha(INVITE), new Date(Date.now() + 86400000).toISOString(), new Date(Date.now() - 1000).toISOString());
  const PUSH = ["login:owner1", "login:seller-sam", "login:partner1", "boss@gmail.test", "login:owner2", "dev@apex.test"];
  PUSH.forEach((a, i) => d.x("INSERT INTO push_subscriptions (id, user_email, endpoint, p256dh, auth) VALUES (?, ?, ?, 'k', 'a')", "ps" + i, a, "https://push.test/" + i));
  w.quiet = () => d.x("UPDATE push_subscriptions SET last_error = NULL, last_sent_at = NULL, superseded_at = NULL");
  w.pushed = () => d.q("SELECT user_email FROM push_subscriptions WHERE last_error IS NOT NULL OR last_sent_at IS NOT NULL ORDER BY user_email").map((r) => r.user_email);
  w.pushedMine = () => w.pushed().filter((a) => ["login:owner1", "login:seller-sam", "login:partner1", "boss@gmail.test"].indexOf(a) !== -1);
  w.set = (off, who, extra) => w.call("POST", "/api/clients/" + CID + "/access-switch", Object.assign({ off: off, confirm: true }, extra || {}), who || "rafa");
  w.login = (password, user) => w.call("POST", "/api/auth/client-login", { username: user || "owner1", password: password });
  w.sessions = () => d.one("SELECT COUNT(*) n FROM client_auth_tokens WHERE client_id = ?", CID).n;
  w.finish = () => w.call("POST", "/api/passkey-login/finish", { credential: JSON.stringify({ user: "st-owner", reg: "reg-1" }) });
  w.inv = {
    info: () => w.call("GET", "/api/passkey-invite/info?t=" + INVITE),
    send: () => w.call("POST", "/api/passkey-invite/send-code", { t: INVITE }),
    verify: () => w.call("POST", "/api/passkey-invite/verify-code", { t: INVITE, code: "123456" }),
    register: () => w.call("POST", "/api/passkey-invite/register", { t: INVITE, credential: { id: "c" }, adult_confirmed: true })
  };
  w.link = async () => { w.tokens.newgoogle = await google.token("second@gmail.test"); return w.call("POST", "/api/auth/client-link-google", { google_id_token: w.tokens.newgoogle }, "owner1"); };
  return w;
}
const CLIENT_ROLES = ["owner1", "partner1", "money1", "staff1", "seller-sam", "google"];

for (const plan of ["business_system", "consulting"]) {
  console.log("--- every way in, " + plan);
  const w = await world(plan);
  for (const who of CLIENT_ROLES) { const r = await w.call("GET", "/api/role", undefined, who); ok(r.status === 200, "no row: " + who + " is in (" + r.status + ")"); }
  ok((await w.login("right-pass-9x")).status === 200, "no row: password sign in works");
  ok((await w.link()).status === 200, "no row: linking Google works");
  ok((await w.finish()).status === 200, "no row: passkey sign in works");
  ok((await w.inv.info()).status === 200 && (await w.inv.send()).status === 200 && sent.stytch.some((p) => p.indexOf("/v1/otps/sms/") === 0), "no row: the invite page works and a code is sent");

  const off = await w.set(true, "rafa");
  ok(off.status === 200 && off.json.off === true, "turned off (" + off.status + " " + off.text.slice(0, 80) + ")");
  const before = w.sessions();
  const good = await w.login("right-pass-9x");
  ok(good.status === 403 && good.json.code === "account_off" && !good.json.token, "off: the right password is refused with the reason (" + good.status + ")");
  const bad = await w.login("wrong-pass");
  const none = await w.login("wrong-pass", "nobody");
  ok(bad.status === 401 && bad.text === none.text && !bad.json.code, "off: a wrong password answers exactly as today");
  const fin = await w.finish();
  ok(fin.status === 403 && fin.json.code === "account_off" && !fin.json.token, "off: passkey sign in is refused (" + fin.status + ")");
  for (const who of CLIENT_ROLES) {
    const r = await w.call("GET", "/api/role", undefined, who);
    ok(r.status === 403 && r.json.code === "account_off" && !r.json.role, "off: " + who + " session is refused (" + r.status + ")");
  }
  const leads = w.d.one("SELECT COUNT(*) n FROM gm_leads").n;
  const routes = [["GET", "/api/portal/me"], ["GET", "/api/clients/" + w.CID + "/gm/leads"], ["POST", "/api/clients/" + w.CID + "/gm/leads", { cliente: "X" }],
    ["POST", "/api/push/subscribe", { subscription: { endpoint: "https://push.test/new", keys: { p256dh: "a", auth: "b" } } }], ["POST", "/api/auth/client-change-password", { new_password: "another-Pass-77" }],
    ["POST", "/api/auth/client-logout", {}], ["POST", "/api/me/deletion-request", { scope: "business" }], ["GET", "/api/clients/" + w.CID + "/access-switch"], ["GET", "/api/gm/people"],
    ["POST", "/api/auth/client-link-google", { google_id_token: await google.token("third@gmail.test") }]];
  let all = true;
  for (const [m, path, body] of routes) { const r = await w.call(m, path, body, "owner1"); if (r.status !== 403 || r.json.code !== "account_off") { all = false; console.log("   not refused: " + m + " " + path + " " + r.status); } }
  ok(all, "off: every route refuses the old session");
  ok(w.d.one("SELECT COUNT(*) n FROM gm_leads").n === leads && w.sessions() === before && !w.d.one("SELECT 1 x FROM users WHERE email = 'third@gmail.test'") && !w.d.one("SELECT 1 x FROM push_subscriptions WHERE endpoint = 'https://push.test/new'"),
    "off: nothing was written or deleted by any of it, and no session was made");
  const calls = sent.stytch.length;
  const iInfo = await w.inv.info(), iSend = await w.inv.send(), iVer = await w.inv.verify(), iReg = await w.inv.register();
  const w0 = await world(plan); w0.d.x("UPDATE login_invites SET used_at = datetime('now')");
  const uInfo = await w0.inv.info(), uSend = await w0.inv.send(), uVer = await w0.inv.verify(), uReg = await w0.inv.register();
  ok([[iInfo, uInfo], [iSend, uSend], [iVer, uVer], [iReg, uReg]].every(([a, b]) => a.status === b.status && a.text === b.text), "off: the invite page answers exactly as for a link that cannot be used");
  ok(sent.stytch.length === calls, "off: no code is sent and the passkey service is not asked");
  ok((await w.call("GET", "/api/role", undefined, "owner2")).status === 200 && (await w.login("right-pass-9x", "owner2")).status === 200, "another business is unaffected");
  ok((await w.call("GET", "/api/clients/" + w.CID + "/gm/leads", undefined, "dev")).status === 200 && (await w.call("GET", "/api/portal/me?previewAs=" + w.CID, undefined, "alice")).status === 200, "Apex staff still see the business, preview included");

  const pdfTok = await w.W.docPdfMintToken(w.env, "finance-report", w.CID, "report", { f: "2026-01-01", t: "2026-01-31" });
  w.tokens.render = pdfTok;
  const pdf = await w.call("GET", "/api/clients/" + w.CID + "/gm/finance/report?from=2026-01-01&to=2026-01-31", undefined, "render");
  ok(pdf.status === 200, "off: a document being printed to PDF still reads its data (" + pdf.status + " " + pdf.text.slice(0, 80) + ")");
  ok((await w.set(false, "render")).status === 403, "a render token cannot use the switch");

  const on = await w.set(false, "alice");
  ok(on.status === 200 && on.json.off === false, "turned on again (" + on.status + ")");
  const old = await w.call("GET", "/api/portal/me", undefined, "owner1");
  ok(old.status === 401, "after turn on the old session is dead (" + old.status + ")");
  ok((await w.call("GET", "/api/role", undefined, "google")).status === 401, "after turn on a Google sign in made before the turn off is dead too");
  w.tokens.google2 = await google.token("boss@gmail.test", Math.floor(Date.now() / 1000) + 2);
  ok((await w.call("GET", "/api/role", undefined, "google2")).status === 200, "a new Google sign in works");
  ok((await w.login("right-pass-9x")).status === 200 && (await w.finish()).status === 200 && (await w.inv.info()).status === 200, "password, passkey and invite work again");
  const h = w.d.q("SELECT action, by, at, source FROM client_access_history WHERE client_id = ? ORDER BY rowid", w.CID);
  ok(h.length === 2 && h[0].action === "off" && h[0].by === "rafa@apex.test" && h[1].action === "on" && h[1].by === "alice@apex.test" && h.every((x) => x.at && x.source === "staff"), "a history row with who and when for each change");
}

console.log("--- only the switch");
for (const [sql, label] of [["UPDATE clients SET status = 'paused'", "paused"], ["UPDATE clients SET status = 'closed'", "closed"], ["UPDATE clients SET archived = 1", "archived"]]) {
  const w = await world("consulting"); w.d.x(sql + " WHERE id = ?", w.CID);
  ok((await w.login("right-pass-9x")).status === 200 && (await w.call("GET", "/api/role", undefined, "owner1")).status === 200, "a consulting client " + label + " with no switch row still signs in");
}
{
  const w = await world("business_system", { noTable: true });
  ok((await w.login("right-pass-9x")).status === 200 && (await w.call("GET", "/api/role", undefined, "owner1")).status === 200 && (await w.finish()).status === 200, "missing table: access stays on");
  await w.call("GET", "/api/role", undefined, "google");
  ok((await w.call("GET", "/api/role", undefined, "google")).status === 200, "missing table: Google stays on");
  w.quiet(); await w.W.pushToUsers(w.env, ["login:owner1"], { title: "t", body: "b" });
  ok(w.pushed().join() === "login:owner1", "missing table: notifications still go");
  const r = await w.set(true, "rafa");
  ok(r.status === 500 && !/no such table|SQL/i.test(r.text), "missing table: turning off fails with a plain message (" + r.status + ")");
}

console.log("--- the route");
{
  const w = await world("business_system");
  const path = "/api/clients/" + w.CID + "/access-switch";
  const before = w.d.one("SELECT status, archived, monthly_amount_cents m FROM clients WHERE id = ?", w.CID);
  ok((await w.call("GET", path)).status === 401 && (await w.call("POST", path, { off: true, confirm: true })).status === 401, "not signed in: 401");
  for (const who of ["owner1", "partner1", "money1", "staff1", "seller-sam", "google", "vault", "support", "owner2"]) {
    const g = await w.call("GET", path, undefined, who), p = await w.set(true, who);
    ok(g.status === 403 && p.status === 403, who + ": 403 (" + g.status + ", " + p.status + ")");
  }
  ok(w.d.one("SELECT COUNT(*) n FROM client_access_off").n === 0, "none of them turned anything off");
  const view = await w.call("GET", path, undefined, "dev");
  ok(view.status === 200 && view.json.off === false && view.json.users_affected === 6 && view.json.name === "Sunrise Builders", "developer reads the switch: on, 6 users, the name (" + view.text + ")");
  for (const bad of [{ off: true }, { off: true, confirm: "yes" }, { confirm: true }, { off: "true", confirm: true }, { off: true, confirm: true, client_id: "client-2" }]) {
    const r = await w.call("POST", path, bad, "dev");
    ok(r.status === 400 && w.d.one("SELECT COUNT(*) n FROM client_access_off").n === 0, "refused without a clear value and confirm: " + JSON.stringify(bad) + " (" + r.status + ")");
  }
  const turnOnNoConfirm = await w.call("POST", path, { off: false }, "dev");
  ok(turnOnNoConfirm.status === 400, "turning on needs the confirm value too");
  for (const who of ["dev", "rafa", "alice"]) {
    const a = await w.set(true, who), again = await w.set(true, who), b = await w.set(false, who);
    ok(a.status === 200 && again.status === 200 && b.status === 200, who + " can turn off and on");
  }
  ok(w.d.one("SELECT COUNT(*) n FROM client_access_history").n === 6, "pressing off twice writes one history row");
  await w.set(true, "dev");
  const offView = await w.call("GET", path, undefined, "rafa");
  ok(offView.json.off === true && /^\d{4}-\d\d-\d\d$/.test(offView.json.off_date) && offView.json.off_by_role === "developer" && offView.text.indexOf("@") === -1, "the state says off, since when and by which role, with no person named");
  ok(JSON.stringify(w.d.one("SELECT status, archived, monthly_amount_cents m FROM clients WHERE id = ?", w.CID)) === JSON.stringify(before), "status, archived and the amount are untouched");
}

console.log("--- what a locked out person gets");
{
  const w = await world("business_system");
  await w.set(true);
  const r = await w.login("right-pass-9x");
  ok(r.json.screen === "bs_off" && r.json.source === "staff" && r.json.business_name === "Sunrise Builders" && r.json.deletion_owner === true && /^adt_[a-f0-9]{64}$/.test(r.json.delete_token || ""), "Business System: the support screen, the business name and a deletion token");
  ok(!r.json.landing_url && r.text.indexOf("http") === -1, "Business System: no web address in the answer");
  const wrong = await w.login("wrong-pass");
  ok(!wrong.json.delete_token, "a wrong password gets no token");
  const stored = w.d.q("SELECT * FROM client_access_delete_tokens");
  ok(stored.length === 1 && stored[0].token_hash === sha(r.json.delete_token) && JSON.stringify(stored).indexOf(r.json.delete_token) === -1, "only the hash of the token is stored");
  w.tokens.adt = r.json.delete_token;
  ok((await w.call("GET", "/api/portal/me", undefined, "adt")).status === 401 && (await w.call("GET", "/api/role", undefined, "adt")).status === 401, "the token reads nothing as a sign in");
  const del = (scope, token) => w.call("POST", "/api/me/deletion-request", { scope: scope, token: token });
  const first = await del("business", r.json.delete_token);
  ok(first.status === 200 && w.d.one("SELECT COUNT(*) n FROM support_tickets WHERE kind = 'deletion'").n === 1, "the token records the owner's request (" + first.status + " " + first.text.slice(0, 80) + ")");
  ok((await del("business", r.json.delete_token)).status === 401, "it cannot be used twice");
  const s = await w.call("GET", "/api/role", undefined, "seller-sam");
  ok(!!s.json.delete_token && s.json.deletion_owner === false, "a still valid session refused only by the switch gets a token too");
  ok((await del("business", s.json.delete_token)).status === 403, "a seller's token cannot ask for the business");
  const s2 = await w.call("GET", "/api/role", undefined, "seller-sam");
  ok((await del("me", s2.json.delete_token)).status === 200, "and can still ask for their own sign in");
  const g = await w.call("GET", "/api/role", undefined, "google");
  ok((await del("business", g.json.delete_token)).status === 200 && w.d.q("SELECT summary_en s FROM support_tickets").some((x) => x.s.indexOf("boss@gmail.test") !== -1), "Google: recorded under the email");
  const t = (await w.call("GET", "/api/role", undefined, "partner1")).json.delete_token;
  w.d.x("UPDATE client_access_delete_tokens SET expires_at = ? WHERE token_hash = ?", new Date(Date.now() - 1000).toISOString(), sha(t));
  ok((await del("me", t)).status === 401, "after its time it is refused");
  const row = w.d.one("SELECT expires_at e, created_at c FROM client_access_delete_tokens WHERE token_hash = ?", sha(g.json.delete_token));
  ok(Math.abs((Date.parse(row.e) - Date.parse(row.c)) / 60000 - 15) < 0.1, "it lasts 15 minutes");
  ok((await del("me", "adt_" + "0".repeat(64))).status === 401 && (await del("me", 12)).status === 401, "a made up token is refused");
  let n = 0;
  for (let i = 0; i < 8; i++) { if ((await w.call("GET", "/api/role", undefined, "staff1")).json.delete_token) { n++; } }
  ok(n === 5, "tokens are limited: 5 per person per hour (" + n + ")");
  const dump = () => w.d.q("SELECT name FROM sqlite_master WHERE type = 'table'").map((t2) => t2.name + ":" + JSON.stringify(w.d.q("SELECT * FROM \"" + t2.name + "\""))).filter((x) => x.indexOf("client_access_delete_tokens:") !== 0).join("\n");
  const a = dump(); await w.call("GET", "/api/role", undefined, "money1"); await w.call("GET", "/api/portal/me", undefined, "money1");
  ok(a === dump(), "issuing the token is the only write a refused session causes");
}
{
  const w = await world("consulting");
  await w.set(true);
  for (const [label, r] of [["password", await w.login("right-pass-9x")], ["passkey", await w.finish()], ["session", await w.call("GET", "/api/role", undefined, "seller-sam")], ["Google", await w.call("GET", "/api/role", undefined, "google")]]) {
    ok(r.status === 403 && r.json.screen === "consulting_off" && r.json.landing_url === LANDING && !r.json.delete_token, "consulting, " + label + ": sent to the configured landing address");
    ok([r.json.error, r.json.error_pt, r.json.error_en].join(" ").indexOf("http") === -1 && r.text.indexOf("Rafa") === -1, "consulting, " + label + ": the address is only in its own field and no staff name");
  }
  const w2 = await world("consulting", { env: { BS_LANDING_URL: "" } });
  await w2.set(true);
  const failed = await w2.login("right-pass-9x"), wrong = await w2.login("wrong-pass");
  ok(failed.status === 401 && failed.text === wrong.text, "no landing address configured: refused exactly as a failed sign in");
  ok((await w2.call("GET", "/api/role", undefined, "owner1")).status === 401 && (await w2.finish()).status === 401, "and so is a session and a passkey");
  ok(logged.some((x) => x.indexOf("BS_LANDING_URL") !== -1), "and it is written in the server log");
}

console.log("--- the landing page and its one address");
{
  const startUrl = new URL("start.html", root);
  const html = existsSync(startUrl) ? readFileSync(startUrl, "utf8") : "";
  ok(/^<!DOCTYPE html>/i.test(html) && /charset="utf-8"/i.test(html) && /name="viewport"/.test(html) && /name="robots" content="noindex/.test(html) && /<title><\/title>/.test(html) && /<body>\s*<\/body>/.test(html) && html.indexOf("<script") === -1,
    "start.html is a valid empty page");
  const files = readdirSync(root).filter((f) => /\.(html|js|toml|css|json)$/.test(f)).concat(["worker/index.js"]);
  const hits = [];
  files.forEach((f) => { const m = readFileSync(new URL(f, root), "utf8").match(/resonateai\.online\/start\.html/g); if (m) { hits.push(f + " x" + m.length); } });
  ok(hits.join() === "wrangler.toml x1", "the address appears in exactly one place (" + hits.join() + ")");
  ok(/\nBS_LANDING_URL\s*=\s*"https:\/\/apex\.resonateai\.online\/start\.html"/.test(readFileSync(new URL("wrangler.toml", root), "utf8")), "it is BS_LANDING_URL in the Worker settings");
  ok(readFileSync(new URL("sw.js", root), "utf8").indexOf("start.html") === -1, "the page is not in the service worker's list");
}

console.log("--- automatic messages while off");
{
  const w = await world("business_system");
  await w.set(true);
  w.quiet();
  await w.W.pushToUsers(w.env, ["login:owner1", "login:seller-sam", "boss@gmail.test", "login:partner1"], { title: "t", body: "b" });
  ok(w.pushed().length === 0, "a list holding only users of an off business sends nothing to anyone (" + w.pushed().join() + ")");
  for (const list of [[], undefined, null]) {
    w.quiet(); await w.W.pushToUsers(w.env, list, { title: "t", body: "b" });
    ok(w.pushed().join() === "dev@apex.test,login:owner2", "a broadcast (" + JSON.stringify(list) + ") reaches the others and not the off business (" + w.pushed().join() + ")");
  }
  w.quiet(); await w.W.pushToUsers(w.env, ["dev@apex.test", "login:owner2", "login:owner1"], { title: "t", body: "b" });
  ok(w.pushed().join() === "dev@apex.test,login:owner2", "staff alerts and another business still arrive");
  w.d.x("INSERT INTO apns_device_tokens (token, user_email) VALUES ('tok-off', 'login:owner1')");
  const r = await w.W.pushToUsers(w.env, ["login:owner1"], { title: "t", body: "b" });
  ok(r.sent === 0 && r.total === 0 && w.d.one("SELECT last_error e FROM apns_device_tokens WHERE token = 'tok-off'").e === null, "iPhone registrations are dropped too, and none is deleted");
  ok(w.d.one("SELECT COUNT(*) n FROM push_subscriptions").n === 6, "no registration was deleted");
}
function meeting(w, cid, id, hoursAhead) {
  const t = new Date(Date.now() + hoursAhead * 3600000);
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
  w.d.x("UPDATE clients SET phone = '8135550100', timezone = 'America/New_York', owners = 'Pat Owner' WHERE id = ?", cid);
  w.d.x("INSERT INTO gm_leads (id, client_id, cliente, telefone, estagio) VALUES (?, ?, 'Jordan Rivers', '8135550111', 'Estimate')", "l-" + id, cid);
  w.d.x("INSERT INTO gm_events (id, client_id, lead_id, event_date, start_time, event_type, title) VALUES (?, ?, ?, ?, '23:00', 'visita_tecnica', 'Visit')", id, cid, "l-" + id, date);
  w.d.x("INSERT INTO gm_booking_requests (id, token, client_id, lead_id, status, event_id, sms_consent_status, customer_phone) VALUES (?, ?, ?, ?, 'booked', ?, 'agreed', '8135550111')", "br-" + id, "tk-" + id, cid, "l-" + id, id);
}
function hold(w, id, lead, whenMs) {
  const m = w.d.one("SELECT event_date d, start_time t FROM gm_events WHERE id = ?", id);
  w.d.x("INSERT INTO reminder_text_queue (id, kind, meeting_ref, recipient, created_at, send_after, status, payload) VALUES (?, 'reminder', ?, ?, ?, ?, 'pending', ?)",
    "q-" + id, "ge:" + id, "lead:" + lead, new Date().toISOString(), new Date(whenMs).toISOString(), m.d + " " + m.t);
}
{
  const w = await world("business_system");
  meeting(w, w.CID, "ev1", 72); meeting(w, w.CID, "ev2", 96); meeting(w, "client-2", "ev3", 72);
  hold(w, "ev1", "l-ev1", Date.now() + 3600000);
  await w.set(true);
  ok(w.d.one("SELECT status s FROM reminder_text_queue WHERE id = 'q-ev1'").s === "dropped", "turning off marks a held text as skipped");
  const before = sent.twilio.length;
  const a = await w.W.reminderTextDispatch(w.env, "confirmation", "ge:ev1", {});
  const b = await w.W.reminderTextDispatch(w.env, "reminder", "ge:ev2", { nowMs: Date.now() });
  ok(!a.sent && !b.sent && !b.held && sent.twilio.length === before, "off: no text is sent and none is held (" + a.reason + ", " + b.reason + ")");
  hold(w, "ev2", "l-ev2", Date.now() - 1000);
  await w.W.reminderTextQueueTick(w.env, Date.now());
  ok(w.d.one("SELECT status s FROM reminder_text_queue WHERE id = 'q-ev2'").s === "dropped" && sent.twilio.length === before, "off: a queued or retried text is marked skipped by the tick");
  const c = await w.W.reminderTextDispatch(w.env, "confirmation", "ge:ev3", {});
  ok(c.sent === true && sent.twilio.length === before + 1, "another business still texts its customer (" + c.reason + ")");
  w.d.x("INSERT INTO reminder_text_replies (id, phone_e164, session_ref, kind, body, received_at, forwarded, client_id) VALUES ('rp1', '+18135550111', 'ge:ev1', 'reply', 'ok', ?, 0, ?)", new Date(Date.now() - 600000).toISOString(), w.CID);
  w.d.x("UPDATE push_subscriptions SET user_email = 'nobody@apex.test' WHERE user_email = 'dev@apex.test'");
  w.quiet(); await w.W.reminderTextRepliesRetry(w.env, Date.now());
  ok(w.d.one("SELECT COUNT(*) n FROM reminder_text_replies WHERE id = 'rp1'").n === 1 && w.pushedMine().length === 0, "off: the customer's reply stays saved and the business hears nothing");
  await w.set(false);
  w.quiet(); const n0 = sent.twilio.length;
  await w.W.reminderTextQueueTick(w.env, Date.now() + 7200000);
  await w.W.reminderTextRepliesRetry(w.env, Date.now());
  ok(sent.twilio.length === n0 && w.pushedMine().length === 0, "after turn on nothing held or missed is sent");
  const d = await w.W.reminderTextDispatch(w.env, "change", "ge:ev1", {});
  ok(d.sent === true && sent.twilio.length === n0 + 1, "after turn on a new event sends normally (" + d.reason + ")");
}

console.log("--- booking page and outside leads while off");
{
  const w = await world("business_system");
  w.d.x("INSERT INTO gm_booking_settings (client_id, enabled, public_slug, event_type) VALUES (?, 1, 'abcdefghij5555', 'visita_tecnica')", w.CID);
  meeting(w, w.CID, "bk1", 72);
  const tokenL = "b".repeat(48);
  w.d.x("UPDATE gm_booking_requests SET token = ? WHERE id = 'br-bk1'", tokenL);
  const open = await w.pub("GET", "/booking/site/abcdefghij5555");
  ok(open.status === 200 && open.json.active === true && !open.json.unavailable, "no row: the booking page is open (" + open.status + ")");
  await w.set(true);
  const g1 = await w.pub("GET", "/booking/site/abcdefghij5555"), g2 = await w.pub("GET", "/booking/lead/" + tokenL);
  ok([g1, g2].every((g) => g.status === 200 && g.json.unavailable === true && g.json.active === false && !g.json.slots && !g.json.customer), "off: the page says not available and gives no times or details");
  const snap = () => JSON.stringify([w.d.q("SELECT * FROM gm_booking_requests"), w.d.q("SELECT * FROM gm_events"), w.d.q("SELECT * FROM gm_leads"), w.d.q("SELECT * FROM gm_referral_hits")]);
  const s0 = snap();
  const p = [await w.pub("POST", "/booking/site/abcdefghij5555/book", { customer: { name: "A", phone: "8135550199", address: "1 St" }, slot_date: "2027-01-04", slot_time: "10:00", elapsed_ms: 9000 }),
    await w.pub("POST", "/booking/lead/" + tokenL + "/change", { slot_date: "2027-01-04", slot_time: "10:00" }), await w.pub("POST", "/booking/lead/" + tokenL + "/cancel", {})];
  ok(p.every((r) => r.status === 403 && r.json.unavailable === true && r.json.error_pt === "Indisponível no momento." && r.json.error_en === "Not available right now."), "off: book, change and cancel are refused (" + p.map((r) => r.status).join() + ")");
  ok(snap() === s0, "off: nothing from those tries is saved");

  w.d.x("INSERT INTO gm_partners (id, client_id, name, referral_slug) VALUES ('par1', ?, 'Pete', 'abcdefghij7777')", w.CID);
  w.d.x("INSERT INTO gm_meta_pages (id, client_id, page_id, token_sealed, subscribed) VALUES ('mp1', ?, '111', 'plain-token', 1)", w.CID);
  w.d.x("INSERT INTO gm_thumbtack_events (id, negotiation_id, business_id, client_id, raw_event) VALUES ('t1', 'neg-1', 'b1', ?, ?)", w.CID, JSON.stringify({ customer: { firstName: "Tom", lastName: "Tack", phone: "4075550177" } }));
  const count = () => w.d.one("SELECT COUNT(*) n FROM gm_leads WHERE client_id = ?", w.CID).n;
  const texts = sent.twilio.length;
  const one = async (label, run, good) => { const n = count(); w.quiet(); const r = await run(); ok(good(r) && count() === n + 1 && w.pushedMine().length === 0, "off: a " + label + " lead is saved quietly (" + (r && r.status) + ", " + (count() - n) + " lead, " + w.pushedMine().join() + ")"); };
  await one("website form", () => w.call("POST", "/api/website-lead/abcdefghij2345", { name: "Web Lead", phone: "4075550111" }), (r) => r.status === 200 && r.json.created === true);
  await one("Angi", () => w.call("POST", "/api/lead-in/angi/abcdefghij2345", { name: "Angi Lead", phone: "4075550112" }), (r) => r.status === 200);
  await one("Roofle", () => w.call("POST", "/api/lead-in/roofle/abcdefghij2345", { name: "Roof Lead", phone: "4075550113" }), (r) => r.status === 200);
  ok((await w.call("GET", "/api/referral/abcdefghij7777")).status === 200 && (await w.call("GET", "/api/link/abcdefghij2345")).status === 200, "off: the referral page and the link page still open");
  await one("referral page", () => w.call("POST", "/api/referral/abcdefghij7777", { nome: "Ref Lead", telefone: "4075550114" }), (r) => r.status === 200);
  await one("link page", () => w.call("POST", "/api/link/abcdefghij2345", { nome: "Link Lead", telefone: "4075550115" }), (r) => r.status === 200);
  await one("Thumbtack", async () => { await w.W.thumbtackProcessEvent(w.env, "neg-1"); return { status: 200 }; }, () => true);
  await one("Facebook", async () => {
    const body = JSON.stringify({ object: "page", entry: [{ id: "111", time: 1, changes: [{ field: "leadgen", value: { leadgen_id: "5001", page_id: "111", form_id: 1, created_time: 1 } }] }] });
    const req = new Request("https://apex-api.test/api/meta/webhook", { method: "POST", headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=" + createHmac("sha256", "meta-secret").update(body).digest("hex") }, body: body });
    const waits = []; const res = await w.W.handleFetch(req, w.env, { waitUntil: (x) => waits.push(x) }); await Promise.all(waits); return { status: res.status };
  }, (r) => r.status === 200);
  ok(sent.twilio.length === texts, "no text went with any of them");
  w.quiet(); await w.set(false);
  ok(w.pushedMine().length === 0, "turning on releases nothing");
  w.quiet(); await w.call("POST", "/api/referral/abcdefghij7777", { nome: "Ref Two", telefone: "4075550116" });
  ok(w.pushedMine().length > 0, "after turn on a new lead notifies again");
}

console.log("--- customers can still read, answer, sign and pay while off");
const ACCEPT = { consent: true, signer_name: "Jordan Rivers", signature_kind: "typed", consent_text_version: "2026-10-04.1" };
const SIGN = { consent: true, signer_name: "Jordan Rivers", signature_kind: "typed", initials: "JR", lien_typed: true, marketing_consent: false };
{
  const w = await world("business_system", { env: { STRIPE_WEBHOOK_SECRET: "whsec_test" } });
  const lead = w.lead(); w.d.x("UPDATE gm_leads SET property_type = 'single_family', property_county = 'Hillsborough' WHERE id = ?", lead);
  const e = w.estimate(lead);
  const vals = {};
  for (let i = 0; i < 5; i++) {
    const r = await w.gm("POST", "estimates/" + e.id + "/send", { full_flow: true, check_only: true });
    if (r.json && r.json.ready) { break; }
    ((r.json && r.json.questions) || []).forEach((q) => { vals[q.field] = /_days$|_hours$/.test(q.field) ? "5" : (/date/.test(q.field) ? "11/16/2026" : "sample"); });
    w.d.x("UPDATE contract_client_settings SET values_json = ? WHERE client_id = ?", JSON.stringify(vals), w.CID);
  }
  const s = await w.gm("POST", "estimates/" + e.id + "/send", { full_flow: true, consent: true, signer_name: "Pat Owner", consent_text: "I agree to sign this contract electronically on behalf of the company." });
  ok(s.status === 200, "set up: the owner sent a one link estimate while on (" + s.status + ")");
  const declined = w.estimate(w.lead()), changes = w.estimate(w.lead()), renew = w.estimate(w.lead());
  [declined, changes].forEach((x) => w.d.x("UPDATE gm_estimates SET status = 'sent' WHERE id = ?", x.id));
  w.d.x("UPDATE gm_estimates SET status = 'sent', valid_until = ? WHERE id = ?", new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10), renew.id);
  await w.set(true);
  w.quiet(); const texts = sent.twilio.length, outside = google.refused.length;
  ok((await w.pub("GET", "/estimates/" + e.token)).status === 200, "off: the customer opens the estimate");
  const acc = await w.pub("POST", "/estimates/" + e.token + "/accept", ACCEPT);
  const con = w.d.one("SELECT * FROM gm_contracts");
  ok(acc.status === 200 && con && con.status === "sent", "off: accepting makes the contract, already signed by the company (" + acc.status + ")");
  const signed = await w.pub("POST", "/contracts/" + (con && con.public_token) + "/sign", SIGN);
  const inv = w.d.q("SELECT * FROM gm_invoices ORDER BY rowid");
  ok(signed.status === 200 && inv.length === 3 && inv[0].status === "sent", "off: the customer signs and the deposit invoice is made (" + signed.status + ")");
  const view = await w.pub("GET", "/contracts/" + (con && con.public_token));
  ok(view.status === 200 && /^https:/.test(view.json.contract.pay_link || ""), "off: the signed contract page carries the pay link");
  ok(inv[0] && (await w.pub("GET", "/invoices/" + inv[0].public_token)).status === 200, "off: the invoice opens");
  w.d.x("INSERT INTO gm_stripe_accounts (client_id, stripe_account_id, charges_enabled, details_submitted, livemode, created_at, updated_at) VALUES (?, 'acct_1', 1, 1, 0, datetime('now'), datetime('now'))", w.CID);
  const ev = JSON.stringify({ id: "evt_1", type: "checkout.session.completed", account: "acct_1", livemode: false, data: { object: { id: "cs_1", payment_status: "paid", payment_intent: "pi_1", amount_total: inv[0] ? inv[0].amount_cents : 1, metadata: { apex_invoice_id: inv[0] && inv[0].id, apex_client_id: w.CID } } } });
  const ts = Math.floor(Date.now() / 1000);
  const hookRes = await w.W.handleFetch(new Request("https://apex-api.test/api/stripe/webhook", { method: "POST", headers: { "Stripe-Signature": "t=" + ts + ",v1=" + createHmac("sha256", "whsec_test").update(ts + "." + ev).digest("hex") }, body: ev }), w.env, { waitUntil: () => {} });
  const pay = w.d.one("SELECT * FROM gm_invoice_payments");
  ok(hookRes.status === 200 && pay && pay.method === "card" && !!pay.receipt_number, "off: a card payment is recorded with its receipt (" + hookRes.status + ")");
  ok(pay && (await w.pub("GET", "/receipts/" + pay.receipt_token)).status === 200, "off: the receipt opens");
  const rd = await w.pub("POST", "/estimates/" + declined.token + "/decline", { text: "no" });
  const rc = await w.pub("POST", "/estimates/" + changes.token + "/changes", { text: "please change" });
  const rn = await w.pub("POST", "/estimates/" + renew.token + "/renew", {});
  ok(rd.status === 200 && rc.status === 200 && rn.status === 200, "off: decline, ask for changes and ask for a new one are accepted (" + [rd.status, rc.status, rn.status].join() + ")");
  ok(w.pushedMine().length === 0 && sent.twilio.length === texts, "off: none of it sent a text or a notification to the business");
  ok(google.refused.slice(outside).every((u) => u.indexOf("push.test") !== -1 || u.indexOf("telegram") !== -1), "off: nothing depended on an outside send (" + google.refused.slice(outside).join(" ") + ")");
  w.quiet(); await w.set(false);
  ok(w.pushedMine().length === 0 && sent.twilio.length === texts, "turning on sends nothing that was missed");
  const t = "capt_" + sha("again").slice(0, 40); w.tokens.again = t;
  w.d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, ?, 'owner1', ?)", sha(t), w.CID, new Date(Date.now() + 3600000).toISOString());
  const home = await w.gm("GET", "homeowner-responses", undefined, "again");
  ok(home.status === 200 && home.text.indexOf("please change") !== -1, "after turn on the owner sees the customers' answers (" + home.status + ")");
  ok((await w.gm("GET", "contracts", undefined, "again")).text.indexOf(con.id) !== -1 && (await w.gm("GET", "invoices", undefined, "again")).status === 200, "and the signed contract and invoices are waiting");
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
