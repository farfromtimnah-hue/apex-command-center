// A person who was turned off cannot get back in (run B, phase 16). The whole
// REAL Worker through its real router on an in-memory SQLite with the live
// schema. The passkey service is a stand in; nothing real is sent.
//
//   node scripts/test-turned-off.mjs
import { existsSync, readFileSync } from "node:fs";
import { createHash, pbkdf2Sync, randomBytes } from "node:crypto";
import { newWorld } from "./fixtures/flow-world.mjs";
import { fakeGoogle } from "./fixtures/fake-google.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
const sha = (s) => createHash("sha256").update(s).digest("hex");
const root = new URL("../", import.meta.url);
const realLog = console.log; console.error = () => {};
console.log = (...a) => { const s = a.join(" "); if (/^(PASS|FAIL|---|\n|\d+ passed|   )/.test(s)) { realLog(s); } };
const J = (body, status) => new Response(JSON.stringify(body), { status: status || 200, headers: { "Content-Type": "application/json" } });
const google = await fakeGoogle("test", async (u) => (u.host.indexOf("stytch.com") !== -1 ? J({ user_id: "u", phone_id: "p" }) : null));

const MIG = "migrations/2026-12-05_client_login_off.sql";
const pwHash = (p) => { const salt = randomBytes(16); return "pbkdf2$100000$" + salt.toString("base64") + "$" + pbkdf2Sync(p, salt, 100000, 32, "sha256").toString("base64"); };
const HASH = pwHash("right-pass-9x");

async function world(o) {
  o = o || {};
  const w = newWorld({ migrations: ["migrations/2026-11-05_terms_acceptances.sql"].concat(o.noTable || !existsSync(new URL(MIG, root)) ? [] : [MIG]),
    env: Object.assign({ PASSKEY_LOGIN_ENABLED: "1", STYTCH_PROJECT_ID: "p", STYTCH_SECRET: "s" }, o.env || {}) });
  const d = w.d, CID = w.CID;
  const token = (u, cid, n) => { const t = "capt_" + sha(u + (n || "")).slice(0, 40); d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, ?, ?, ?)", sha(t), cid, u, new Date(Date.now() + 3600000).toISOString()); w.tokens[u + (n || "")] = t; };
  d.x("UPDATE client_logins SET password_hash = ? WHERE client_id = ?", HASH, CID);
  d.x("INSERT INTO clients (id, name) VALUES ('client-2', 'Other Business')");
  [["staff1", CID, "staff", "Stan Staff"], ["partner1", CID, "partner", "Paula"], ["br1", CID, "staff", "Bia"], ["owner2", "client-2", "client", null], ["sel2", "client-2", "seller", "Olga"]].forEach((l) => {
    d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (?, ?, ?, 0, ?, ?)", l[0], l[1], HASH, l[2], l[3]);
    token(l[0], l[1]);
  });
  [["p-owner", "client", "Pat Owner", "+14075550101", "owner1", "active"], ["p-staff", "staff", "Stan Staff", "+14075550102", "staff1", "active"], ["p-partner", "partner", "Paula", "+14075550103", "partner1", "active"], ["p-br", "staff", "Bia", "+5511987654321", "br1", "active"]].forEach((p) => {
    d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status, accepted_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))", p[0], CID, p[1], p[2], p[3], p[4], p[5]);
  });
  d.x("INSERT INTO users (email, role) VALUES ('dev@apex.test', 'developer')");
  d.x("INSERT INTO users (email, role, client_id) VALUES ('boss@gmail.test', 'client', ?)", CID);
  w.tokens.dev = await google.token("dev@apex.test"); w.tokens.google = await google.token("boss@gmail.test");
  w.token = token;
  w.register = () => {
    d.x("DELETE FROM push_subscriptions"); d.x("DELETE FROM apns_device_tokens");
    ["login:owner1", "login:staff1", "login:partner1", "login:br1", "login:seller-sam", "boss@gmail.test", "login:owner2"].forEach((a, i) => {
      d.x("INSERT INTO push_subscriptions (id, user_email, endpoint, p256dh, auth) VALUES (?, ?, ?, 'k', 'a')", "ps" + i, a, "https://push.test/" + i);
      d.x("INSERT INTO apns_device_tokens (token, user_email) VALUES (?, ?)", "apns" + i, a);
    });
  };
  w.register();
  w.registered = (a) => d.one("SELECT (SELECT COUNT(*) FROM push_subscriptions WHERE user_email = ?) + (SELECT COUNT(*) FROM apns_device_tokens WHERE user_email = ?) n", a, a).n;
  w.pushedTo = async (list) => {
    d.x("UPDATE push_subscriptions SET last_error = NULL, last_sent_at = NULL, superseded_at = NULL"); d.x("UPDATE apns_device_tokens SET last_error = NULL, last_sent_at = NULL, superseded_at = NULL");
    await w.W.pushToUsers(w.env, list, { title: "t", body: "b" });
    return [...new Set(d.q("SELECT user_email e FROM push_subscriptions WHERE last_error IS NOT NULL OR last_sent_at IS NOT NULL UNION SELECT user_email e FROM apns_device_tokens WHERE last_error IS NOT NULL OR last_sent_at IS NOT NULL").map((r) => r.e))].sort();
  };
  w.login = (u, p) => w.call("POST", "/api/auth/client-login", { username: u, password: p || "right-pass-9x" });
  w.tokensOf = (u) => d.one("SELECT COUNT(*) n FROM client_auth_tokens WHERE username = ?", u).n;
  w.person = (id, action, who, body) => w.call("POST", "/api/gm/people/" + id + "/" + action, body || {}, who || "owner1");
  w.status = (id) => d.one("SELECT status s FROM login_people WHERE id = ?", id).s;
  return w;
}

console.log("--- disable and left");
for (const way of ["disable", "left"]) {
  const w = await world();
  ok((await w.login("staff1")).status === 200, way + ": before, the password works");
  const r = way === "disable" ? await w.person("p-staff", "disable") : await w.person("p-staff", "device-event", "owner1", { reason: "left" });
  ok(r.status === 200 && w.status("p-staff") === "disabled", way + ": done (" + r.status + " " + r.text.slice(0, 80) + ")");
  const n = w.tokensOf("staff1"), hits = w.d.one("SELECT COUNT(*) n FROM client_login_attempts").n;
  const off = await w.login("staff1"), wrong = await w.login("staff1", "nope-wrong");
  ok(off.status === 401 && off.text === wrong.text, way + ": the right password is answered exactly like a wrong one (" + off.status + ")");
  ok(w.tokensOf("staff1") === n && n === 0, way + ": no session is made");
  ok(w.d.one("SELECT COUNT(*) n FROM client_login_attempts").n === hits + 2, way + ": the attempt still counts in the limit");
  ok(w.registered("login:staff1") === 0 && w.registered("login:partner1") === 2 && w.registered("login:owner2") === 2, way + ": that person's browser and iPhone registrations are gone, no one else's");
  w.d.x("INSERT INTO push_subscriptions (id, user_email, endpoint, p256dh, auth) VALUES ('again', 'login:staff1', 'https://push.test/again', 'k', 'a')");
  const got = await w.pushedTo(["login:staff1", "login:partner1", "login:owner2"]);
  ok(got.join() === "login:owner2,login:partner1", way + ": a turned off person gets no notification; others still do (" + got.join() + ")");
  ok((await w.pushedTo(["login:staff1"])).length === 0, way + ": a list holding only turned off people sends nothing to anyone");
  const all = await w.pushedTo([]);
  ok(all.indexOf("login:staff1") === -1 && all.indexOf("login:owner2") !== -1, way + ": a broadcast skips them");
  const before = JSON.stringify([w.d.q("SELECT username, password_hash FROM client_logins ORDER BY username"), w.d.one("SELECT COUNT(*) n FROM login_people").n]);
  const en = await w.person("p-staff", "enable");
  ok(en.status === 200 && (await w.login("staff1")).status === 200, way + ": after Enable the password works again (" + en.status + ")");
  ok(JSON.stringify([w.d.q("SELECT username, password_hash FROM client_logins ORDER BY username"), w.d.one("SELECT COUNT(*) n FROM login_people").n]) === before, way + ": no password or row was changed");
}
{
  const w = await world();
  ok((await w.call("GET", "/api/role", undefined, "google")).status === 200, "Google: before, it works");
  for (const way of ["disable", "left"]) {
    const r = way === "disable" ? await w.person("p-owner", "disable", "dev") : await w.person("p-owner", "device-event", "dev", { reason: "left" });
    ok(r.status === 200, way + " owner: done by Apex (" + r.status + " " + r.text.slice(0, 80) + ")");
    ok((await w.call("GET", "/api/role", undefined, "google")).status === 401, way + " owner: the linked Google sign in is refused");
    ok((await w.login("owner1")).status === 401 && w.tokensOf("owner1") === 0, way + " owner: and the password, with no session");
    ok(w.registered("boss@gmail.test") === 0 && w.registered("login:owner1") === 0, way + " owner: the Google email's registrations are gone too");
    w.register();
    const got = await w.pushedTo(["boss@gmail.test", "login:owner1", "login:partner1"]);
    ok(got.join() === "login:partner1", way + " owner: neither address is notified (" + got.join() + ")");
    ok((await w.login("staff1")).status === 200, way + " owner: staff of the business still sign in");
    await w.person("p-owner", "enable", "dev");
    ok((await w.call("GET", "/api/role", undefined, "google")).status === 200 && (await w.login("owner1")).status === 200, way + " owner: after Enable both work");
  }
  const staffGoogle = await w.call("GET", "/api/role", undefined, "dev");
  ok(staffGoogle.status === 200, "an Apex staff Google sign in is never touched");
}
{
  // A session opened before this fix, by a person who was already turned off.
  const w = await world();
  w.d.x("UPDATE login_people SET status = 'disabled' WHERE id = 'p-staff'");
  const r = await w.call("GET", "/api/role", undefined, "staff1");
  ok(r.status === 401, "a session left over from before is refused (" + r.status + ")");
  ok((await w.call("GET", "/api/role", undefined, "partner1")).status === 200, "other sessions keep working");
}
console.log("--- who is not turned off");
{
  const w = await world();
  w.d.x("DELETE FROM login_people WHERE id = 'p-staff'");
  ok((await w.login("staff1")).status === 200, "no person row: the password works");
  w.d.x("UPDATE login_people SET status = 'invited' WHERE id = 'p-owner'");
  ok((await w.login("owner1")).status === 200 && (await w.call("GET", "/api/role", undefined, "google")).status === 200, "an invited owner still uses the password and Google");
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES ('p-two', ?, 'staff', 'Bia 2', '+14075550999', 'br1', 'disabled')", w.CID);
  ok((await w.login("br1")).status === 200, "off only when every matching row is disabled");
  w.d.x("UPDATE login_people SET status = 'disabled'");
  const off = await world({ env: { PASSKEY_LOGIN_ENABLED: "" } });
  off.d.x("UPDATE login_people SET status = 'disabled'");
  ok((await off.login("staff1")).status === 200 && (await off.pushedTo(["login:staff1"])).length === 1, "passkey switch off: as today");
  const gone = await world();
  gone.d.x("DROP TABLE login_people");
  ok((await gone.login("staff1")).status === 200 && (await gone.login("owner1")).status === 200, "person table missing: as today");
  ok((await gone.pushedTo(["login:staff1"])).length === 1, "person table missing: notifications still go");
}
console.log("--- removing a passkey device");
{
  const w = await world();
  w.d.x("INSERT INTO login_passkeys (id, person_id, webauthn_registration_id) VALUES ('k1', 'p-staff', 'r1'), ('k2', 'p-staff', 'r2'), ('k3', 'p-staff', 'r3'), ('o1', 'p-owner', 'ro1'), ('o2', 'p-owner', 'ro2')");
  w.token("staff1", w.CID, "-b");
  const self = await w.call("POST", "/api/me/passkeys/k1/remove", {}, "staff1");
  ok(self.status === 200 && w.tokensOf("staff1") === 1 && (await w.call("GET", "/api/role", undefined, "staff1")).status === 200 && (await w.call("GET", "/api/role", undefined, "staff1-b")).status === 401,
    "removing your own device ends your other sessions and keeps this one (" + self.status + " " + self.text.slice(0, 80) + ")");
  w.token("staff1", w.CID, "-c");
  const other = await w.call("POST", "/api/gm/people/p-staff/passkeys/k2/revoke", {}, "owner1");
  ok(other.status === 200 && w.tokensOf("staff1") === 0 && w.tokensOf("owner1") === 1 && w.tokensOf("partner1") === 1, "someone else removing it ends all of that person's sessions only (" + other.status + ")");
  w.token("owner1", w.CID, "-b");
  const mine = await w.call("POST", "/api/gm/people/p-owner/passkeys/o1/revoke", {}, "dev");
  ok(mine.status === 200 && w.tokensOf("owner1") === 0, "Apex removing the owner's device ends the owner's sessions");
}
console.log("--- device lost and new phone");
{
  const w = await world();
  const r = await w.person("p-staff", "device-event", "owner1", { reason: "lost", when: "now" });
  const h = () => w.d.one("SELECT password_hash h FROM client_logins WHERE username = 'staff1'").h;
  ok(r.status === 200 && !!r.json.invite_url, "device lost: a new invite link is made (" + r.status + " " + r.text.slice(0, 100) + ")");
  ok(h() === "PASSKEY_ONLY" && r.json.password_stopped === true, "device lost, +1 number: the password stops working (" + h().slice(0, 12) + ")");
  ok((await w.login("staff1")).status === 401 && w.tokensOf("staff1") === 0 && w.registered("login:staff1") === 0, "device lost: password refused, sessions and registrations gone");
  ok(w.d.one("SELECT COUNT(*) n FROM client_logins WHERE username = 'staff1'").n === 1 && w.status("p-staff") === "active", "device lost: no row is removed and the person is not disabled");
  const br = await w.person("p-br", "device-event", "owner1", { reason: "lost", when: "now" });
  const hb = w.d.one("SELECT password_hash h FROM client_logins WHERE username = 'br1'").h;
  ok(br.status === 200 && hb === HASH && br.json.password_stopped === false, "device lost, +55 with WhatsApp off: the password is left as it is and the answer says so (" + br.status + " " + br.json.password_stopped + ")");
  ok(w.tokensOf("br1") === 0 && w.registered("login:br1") === 0, "+55: the rest of the lost flow still runs");
  const wa = await world({ env: { PASSKEY_WHATSAPP_ENABLED: "1" } });
  const br2 = await wa.person("p-br", "device-event", "owner1", { reason: "lost", when: "now" });
  ok(br2.status === 200 && wa.d.one("SELECT password_hash h FROM client_logins WHERE username = 'br1'").h === "PASSKEY_ONLY", "+55 with WhatsApp on: the password stops");
  const np = await world();
  const n = await np.person("p-staff", "device-event", "owner1", { reason: "new_phone" });
  ok(n.status === 200 && np.registered("login:staff1") === 0 && np.d.one("SELECT password_hash h FROM client_logins WHERE username = 'staff1'").h === HASH, "new phone: registrations gone, the password is kept (" + n.status + ")");
  const broken = await world();
  broken.d.x("DROP TABLE apns_device_tokens");
  const br3 = await broken.person("p-staff", "disable");
  ok(br3.status === 200 && broken.status("p-staff") === "disabled" && broken.d.one("SELECT COUNT(*) n FROM push_subscriptions WHERE user_email = 'login:staff1'").n === 0, "a failure removing a registration never stops the turn off (" + br3.status + ")");
}
console.log("--- old salesperson logins with no person row");
{
  const w = await world();
  const list = await w.call("GET", "/api/gm/people", undefined, "owner1");
  const names = (list.json.old_logins || []).map((x) => x.username + ":" + x.off).join();
  ok(list.status === 200 && names === "seller-nina:false,seller-sam:false", "they show in People and access (" + names + ")");
  ok(list.text.indexOf("password_hash") === -1 && list.text.indexOf("sel2") === -1, "own business only, and nothing secret");
  const path = (u, a) => "/api/gm/people/old-logins/" + u + "/" + a;
  ok((await w.call("POST", path("seller-sam", "disable"), {})).status === 401, "not signed in: 401");
  for (const who of ["seller-sam", "seller-nina", "staff1"]) { const r = await w.call("POST", path("seller-sam", "disable"), {}, who); ok(r.status === 403, who + ": 403 (" + r.status + ")"); }
  const cross = await w.call("POST", path("sel2", "disable"), {}, "owner1");
  ok(cross.status === 403 && (await w.login("sel2")).status === 200, "another business: 403 (" + cross.status + ")");
  ok((await w.call("POST", path("staff1", "disable"), {}, "owner1")).status === 404 && (await w.call("POST", path("nobody", "disable"), {}, "owner1")).status === 404, "only an old salesperson login with no person row: 404 otherwise");
  for (const who of ["owner1", "partner1", "dev"]) {
    w.register();
    const rows = () => JSON.stringify([w.d.q("SELECT username, password_hash FROM client_logins ORDER BY username"), w.d.one("SELECT COUNT(*) n FROM gm_leads").n]);
    const lead = w.lead(); const before = rows();
    const r = await w.call("POST", path("seller-sam", "disable"), {}, who);
    const wrong = await w.login("seller-sam", "nope-wrong"), off = await w.login("seller-sam");
    ok(r.status === 200 && off.status === 401 && off.text === wrong.text, who + " turns one off: its password is refused like a wrong one (" + r.status + ", " + off.status + ")");
    ok(w.tokensOf("seller-sam") === 0 && w.registered("login:seller-sam") === 0 && rows() === before, who + ": sessions and registrations gone, no row or lead deleted");
    w.d.x("INSERT INTO push_subscriptions (id, user_email, endpoint, p256dh, auth) VALUES ('again', 'login:seller-sam', 'https://push.test/again', 'k', 'a')");
    ok((await w.pushedTo(["login:seller-sam", "login:owner1"])).join() === "login:owner1", who + ": it gets no notification");
    const l2 = await w.call("GET", "/api/gm/people" + (who === "dev" ? "?client_id=" + w.CID : ""), undefined, who);
    ok(l2.json.old_logins.filter((x) => x.username === "seller-sam")[0].off === true, who + ": listed as turned off");
    const on = await w.call("POST", path("seller-sam", "enable"), {}, who);
    ok(on.status === 200 && (await w.login("seller-sam")).status === 200 && w.d.one("SELECT COUNT(*) n FROM client_login_off").n === 0, who + ": turned back on, the password works");
  }
  // It does not hold back the passkey only cutover.
  const c = await world();
  c.d.x("INSERT INTO login_passkeys (id, person_id, webauthn_registration_id) VALUES ('a', 'p-owner', 'r-a'), ('b', 'p-staff', 'r-b'), ('c', 'p-partner', 'r-c'), ('d', 'p-br', 'r-d')");
  const cut = () => c.call("POST", "/api/gm/clients/" + c.CID + "/legacy-login", { disabled: true }, "dev");
  const first = await cut();
  await c.call("POST", "/api/gm/people/old-logins/seller-sam/disable", {}, "owner1"); await c.call("POST", "/api/gm/people/old-logins/seller-nina/disable", {}, "owner1");
  const second = await cut();
  ok(first.status !== 200 && /Sam Seller/.test(first.text) && second.status === 200 && !!c.d.one("SELECT 1 x FROM login_legacy_cutover"), "a turned off old login does not count as missing (" + first.status + ", " + second.status + " " + second.text.slice(0, 100) + ")");
  const m = await world({ noTable: true });
  const r = await m.call("POST", "/api/gm/people/old-logins/seller-sam/disable", {}, "owner1");
  ok(r.status === 500 && !/no such table/i.test(r.text) && (await m.login("seller-sam")).status === 200 && (await m.pushedTo(["login:seller-sam"])).length === 1, "missing table: the button says it failed and the login stays on (" + r.status + ")");
  const ml = await m.call("GET", "/api/gm/people", undefined, "owner1");
  ok(ml.status === 200 && ml.json.old_logins.length === 2, "missing table: the list still loads");
}
console.log("--- the People card");
{
  const portal = readFileSync(new URL("portal.html", root), "utf8");
  const i = portal.indexOf("// BEGIN OLD LOGINS"), j = portal.indexOf("// END OLD LOGINS");
  ok(i > 0 && j > i && portal.indexOf("html += peopleOldLoginsHtml();") !== -1, "People and access draws the old logins");
  if (i > 0) {
    const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    for (const lang of ["en", "pt"]) {
      const html = new Function("peopleState", "isEn", "escHtml", "peopleStatusChip", "handoverButtonHtml", portal.slice(i, j) + "\nreturn peopleOldLoginsHtml();")(
        { oldLogins: [{ username: "ze.joao", name: "Ze <b>", off: false }, { username: "ana", name: "Ana", off: true }], err: "" }, () => lang === "en", esc, (s) => "[" + s + "]", () => "");
      const T = lang === "en" ? ["Salesperson password logins", "Turn off", "Turn on"] : ["Logins de vendedor com senha", "Desativar", "Ativar"];
      ok(T.every((x) => html.indexOf(x) !== -1) && html.indexOf("[disabled]") !== -1 && html.indexOf("[active]") !== -1 && html.indexOf("<b>") === -1, lang + ": each login with its state and button, names escaped");
    }
  }
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
