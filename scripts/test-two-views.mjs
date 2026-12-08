// Two views on one passkey (2026-12-07): a business login who is also an
// affiliate, and an affiliate who becomes a client. The REAL Worker on the
// in-memory live schema with a fake Stytch.
//
//   node scripts/test-two-views.mjs
import { readFileSync } from "node:fs";
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const MIG = ["migrations/affiliates_core.sql", "migrations/affiliate_login.sql", "migrations/affiliate_followups.sql", "migrations/2026-12-07_business_deletion.sql", "migrations/two_views.sql"];
const PHONE = "+14075550201", OTHER = "+14075550202";

// The fake Stytch: one user per phone number; a passkey credential carries its
// registration id and user id.
const users = {};
async function world(noMigration) {
  const w = await newBilling({ migrations: noMigration ? MIG.slice(0, -1) : MIG, env: {} });
  await w.staff();
  w.d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap1', 'Dona Testa', 'abcdefghijklmn', 'business_system')");
  w.d.x("INSERT OR IGNORE INTO clients (id, name, status, plan) VALUES ('tv1', 'Negocio Teste', 'active', 'business_system')");
  const base = w.fake.stytch;
  w.registered = 0;
  w.fake.stytch = async (rec) => {
    if (/\/webauthn\/register\/start$/.test(rec.path)) { return { json: { public_key_credential_creation_options: JSON.stringify({ challenge: "Y2hhbA", user: { id: "dXNlcg", name: "x", displayName: "x" } }) } }; }
    if (/\/webauthn\/register$/.test(rec.path)) { w.registered++; const c = JSON.parse(rec.body.public_key_credential); return { json: { webauthn_registration_id: c.reg, user_id: rec.body.user_id } }; }
    if (/\/webauthn\/authenticate$/.test(rec.path)) { const c = JSON.parse(rec.body.public_key_credential); return { json: { webauthn_registration_id: c.reg, user_id: c.user } }; }
    const r = await base(rec);
    if (/login_or_create$/.test(rec.path) && r.json) { users[rec.body.phone_number] = r.json.user_id; }
    return r;
  };
  w.as = (token) => ({ headers: { Authorization: "Bearer " + token, "CF-IPCountry": "US" } });
  const us = { headers: { "CF-IPCountry": "US" } };
  const tokenOf = (url) => decodeURIComponent((/[?&]t=([^&]+)/.exec(url || "") || [])[1] || "");
  w.cred = (reg, user) => JSON.stringify({ reg: reg, user: user });
  // A business person: a row plus an invite link, as the app makes them.
  w.bizPerson = (id, phone) => w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status, created_by, created_at) VALUES (?, 'tv1', 'client', 'Dona Testa', ?, 'invited', 't', '2026-01-01')", id, phone);
  w.bizInvite = async (id) => tokenOf((await w.W.passkeyCreateInvite(w.env, id, "first")).invite_url);
  w.bizRegister = async (t, reg) => {
    await w.req("POST", "/api/passkey-invite/send-code", { t: t });
    await w.req("POST", "/api/passkey-invite/verify-code", { t: t, code: "123456" });
    return w.req("POST", "/api/passkey-invite/register", { t: t, adult_confirmed: true, credential: w.cred(reg) }, us);
  };
  w.affInvite = async (phone) => { const r = await w.req("POST", "/api/affiliates/partners/ap1/access", { phone: phone }, { who: "dev" }); return { r: r, t: tokenOf((r.json || {}).invite_url) }; };
  w.affUse = (t, cred) => w.req("POST", "/api/affiliate-portal/register", { t: t, existing: true, adult_confirmed: true, credential: cred }, us);
  w.bizSignin = (reg, user) => w.req("POST", "/api/passkey-login/finish", { credential: w.cred(reg, user) }, us);
  w.affSignin = (reg, user) => w.req("POST", "/api/affiliate-portal/signin-finish", { credential: w.cred(reg, user) }, us);
  w.views = (token) => w.req("GET", "/api/two-views", undefined, w.as(token));
  w.switch = (token, to) => w.req("POST", "/api/two-views/switch", { to: to }, w.as(token));
  return w;
}

// ---- a business owner becomes an affiliate ----
{
  const w = await world();
  w.bizPerson("lpA", PHONE);
  const first = await w.bizRegister(await w.bizInvite("lpA"), "reg-biz");
  check("setup: the owner has a passkey and a business session", first.status === 200 && !!first.json.token, first.text);
  const user = users[PHONE];
  let owner = first.json.token;
  check("one role: no switcher before the invite", (await w.views(owner)).json.partner === false);
  const inv = await w.affInvite(PHONE);
  check("invite: the owner's number is accepted", inv.r.status === 200, inv.r.text);
  check("invite: the message asks for the passkey they already use", /same passkey/.test(inv.r.json.message_en) && /mesma passkey/.test(inv.r.json.message_pt));
  const info = await w.req("GET", "/api/affiliate-portal/invite-info?t=" + inv.t);
  check("invite page: told to use the existing passkey", info.json.use_passkey === true, info.text);
  const sends = w.calls.stytch.filter((c) => /login_or_create$/.test(c.path)).length;
  const sc = await w.req("POST", "/api/affiliate-portal/send-code", { t: inv.t });
  const vc = await w.req("POST", "/api/affiliate-portal/verify-code", { t: inv.t, code: "123456" });
  const rg = await w.req("POST", "/api/affiliate-portal/register", { t: inv.t, adult_confirmed: true, credential: w.cred("reg-second") });
  check("link alone: no code, no new passkey, nothing opened", [sc, vc, rg].every((r) => r.status === 409 && r.json.code === "use_passkey") && w.calls.stytch.filter((c) => /login_or_create$/.test(c.path)).length === sends && w.registered === 1);
  check("link alone: a made up passkey is refused", (await w.affUse(inv.t, w.cred("reg-nobody", user))).status === 401);
  check("link alone: the right registration with another Stytch user is refused", (await w.affUse(inv.t, w.cred("reg-biz", "user-someone-else"))).status === 401);
  check("link alone: still not active", w.d.q("SELECT status FROM affiliate_people")[0].status === "invited");
  const acc = await w.affUse(inv.t, w.cred("reg-biz", user));
  check("accept: the existing passkey opens the partner area", acc.status === 200 && /^afp_/.test(acc.json.token), acc.text);
  check("accept: no second passkey and no second Stytch user", w.registered === 1 && w.d.q("SELECT stytch_user_id FROM affiliate_people")[0].stytch_user_id === user);
  check("accept: the used link is dead", (await w.affUse(inv.t, w.cred("reg-biz", user))).status !== 200);
  check("sign in: the same passkey still lands in the business", (await w.bizSignin("reg-biz", user)).status === 200);
  check("sign in: and works on the partner page", (await w.affSignin("reg-biz", user)).status === 200);
  check("switcher: the business session offers the partner area", (await w.views(owner)).json.partner === true);
  const toP = await w.switch(owner, "partner");
  check("switch: business to partner gives an affiliate session", toP.status === 200 && /^afp_/.test(toP.json.token), toP.text);
  const list = await w.views(toP.json.token);
  check("switch: the partner session lists the business", list.json.businesses.length === 1 && list.json.businesses[0].name === "Negocio Teste", list.text);
  const back = await w.switch(toP.json.token, "lpA");
  check("switch: and back to the business", back.status === 200 && !!back.json.token && back.json.client_id === "tv1", back.text);
  check("switch: a person that is not theirs is refused", (await w.switch(toP.json.token, "lp-other")).status === 404);
  check("scope: the affiliate token opens no business route", (await w.req("GET", "/api/portal/me", undefined, w.as(toP.json.token))).status === 401);
  check("scope: the business token opens no partner route", (await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(owner))).status === 401);
  w.d.x("DELETE FROM login_session_passkeys");
  check("scope: a session no passkey made cannot switch", (await w.views(owner)).json.partner === false && (await w.switch(owner, "partner")).status === 404);
  owner = back.json.token;

  // Turning one role off never removes the other.
  await w.req("POST", "/api/affiliates/partners/ap1/access-off", {}, { who: "dev" });
  check("affiliate off: the business sign in still works", (await w.bizSignin("reg-biz", user)).status === 200);
  check("affiliate off: no switcher", (await w.views((await w.bizSignin("reg-biz", user)).json.token)).json.partner === false);
  const again = await w.affInvite(PHONE);
  check("invited again: the same passkey brings the partner area back", (await w.affUse(again.t, w.cred("reg-biz", user))).status === 200 && (await w.affSignin("reg-biz", user)).status === 200);
  const del = await w.req("DELETE", "/api/apex-partners/ap1", undefined, { who: "dev" });
  check("affiliate removed: its sign in rows go, the business passkey stays", del.status === 200 && w.d.q("SELECT 1 AS x FROM affiliate_passkeys").length === 0 && w.d.q("SELECT 1 AS x FROM login_passkeys WHERE revoked_at IS NULL").length === 1 && (await w.bizSignin("reg-biz", user)).status === 200, del.text);
}

// ---- business turned off, device lost, business data removed ----
{
  const w = await world();
  w.bizPerson("lpA", PHONE);
  await w.bizRegister(await w.bizInvite("lpA"), "reg-biz");
  const user = users[PHONE];
  const inv = await w.affInvite(PHONE);
  const aff = (await w.affUse(inv.t, w.cred("reg-biz", user))).json.token;
  w.d.x("UPDATE login_people SET status = 'disabled' WHERE id = 'lpA'");
  check("business login off: the partner area still opens", (await w.affSignin("reg-biz", user)).status === 200);
  check("business login off: the partner side cannot switch into it", (await w.views(aff)).json.businesses.length === 0 && (await w.switch(aff, "lpA")).status === 404);
  w.d.x("UPDATE login_people SET status = 'active' WHERE id = 'lpA'");

  // A replacement device by link and code: only the business gets the new passkey.
  const t = decodeURIComponent(/t=(.*)$/.exec((await w.W.passkeyCreateInvite(w.env, "lpA", "replace")).invite_url)[1]);
  const rep = await w.bizRegister(t, "reg-new");
  check("new device by code: the business moves to the new passkey", rep.status === 200 && (await w.bizSignin("reg-new", user)).status === 200, rep.text);
  check("new device by code: the code alone does not open the partner area", (await w.affSignin("reg-new", user)).status !== 200 && (await w.views(rep.json.token)).json.partner === false);
  check("new device by code: the old passkey opens neither", (await w.affSignin("reg-biz", user)).status !== 200 && (await w.bizSignin("reg-biz", user)).status !== 200);
  const again = await w.affInvite(PHONE);
  check("new device: a new partner invite links the new passkey", (await w.affUse(again.t, w.cred("reg-new", user))).status === 200 && (await w.views(rep.json.token)).json.partner === true);

  // Removing the business person never deletes the shared Stytch user.
  w.d.x("UPDATE login_people SET removed_at = '2026-12-07', phone_e164 = 'removed:lpA', stytch_user_id = NULL WHERE id = 'lpA'");
  const before = w.calls.stytch.length;
  await w.W.deletionStytchRemove(w.env, "tv1", user, PHONE);
  check("business removal: the Stytch user an affiliate uses is kept", !w.calls.stytch.slice(before).some((c) => /\/users\//.test(c.path)));
}

// ---- an affiliate becomes a client ----
{
  const w = await world();
  const inv = await w.affInvite(PHONE);
  await w.req("POST", "/api/affiliate-portal/send-code", { t: inv.t });
  await w.req("POST", "/api/affiliate-portal/verify-code", { t: inv.t, code: "123456" });
  const reg = await w.req("POST", "/api/affiliate-portal/register", { t: inv.t, adult_confirmed: true, credential: w.cred("reg-aff") });
  const user = users[PHONE];
  check("setup: an affiliate with its own passkey", reg.status === 200, reg.text);
  w.bizPerson("lpB", PHONE);
  const t = await w.bizInvite("lpB");
  const info = await w.req("GET", "/api/passkey-invite/info?t=" + t);
  check("client invite: told to use the existing passkey", info.json.use_passkey === true, info.text);
  const sc = await w.req("POST", "/api/passkey-invite/send-code", { t: t });
  check("client invite: no code for a number with a passkey", sc.status === 409 && sc.json.code === "use_passkey", sc.text);
  const sessions = () => w.d.q("SELECT COUNT(*) AS c FROM client_auth_tokens")[0].c;
  const had = sessions();
  const bad = await w.req("POST", "/api/passkey-invite/register", { t: t, existing: true, adult_confirmed: true, credential: w.cred("reg-aff", "user-else") });
  check("client invite: the link with someone else's passkey opens nothing", bad.status === 401 && sessions() === had && w.d.q("SELECT 1 AS x FROM login_passkeys").length === 0, bad.text);
  const ok = await w.req("POST", "/api/passkey-invite/register", { t: t, existing: true, adult_confirmed: true, credential: w.cred("reg-aff", user) }, { headers: { "CF-IPCountry": "US" } });
  check("client invite: the affiliate passkey opens the business", ok.status === 200 && ok.json.client_id === "tv1" && w.registered === 1, ok.text);
  check("client invite: it signs in to both", (await w.bizSignin("reg-aff", user)).status === 200 && (await w.affSignin("reg-aff", user)).status === 200);
  check("client invite: the switcher is there", (await w.views(ok.json.token)).json.partner === true);
}

// ---- one passkey, a second business; a device removed by the business ----
{
  const w = await world();
  w.d.x("INSERT INTO clients (id, name, status, plan) VALUES ('tv2', 'Segundo Teste', 'active', 'business_system')");
  w.bizPerson("lpA", PHONE);
  const one = (await w.bizRegister(await w.bizInvite("lpA"), "reg-biz")).json.token;
  const user = users[PHONE];
  const inv = await w.affInvite(PHONE);
  const aff = (await w.affUse(inv.t, w.cred("reg-biz", user))).json.token;
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status, created_by, created_at) VALUES ('lp2', 'tv2', 'client', 'Dona Testa', ?, 'invited', 't', '2026-01-01')", PHONE);
  const t = await w.bizInvite("lp2");
  const two = await w.req("POST", "/api/passkey-invite/register", { t: t, existing: true, adult_confirmed: true, credential: w.cred("reg-biz", user) }, { headers: { "CF-IPCountry": "US" } });
  check("second business: the same passkey joins it", two.status === 200 && two.json.client_id === "tv2" && w.registered === 1, two.text);
  const land = await w.bizSignin("reg-biz", user);
  check("second business: sign in still lands in the first", land.json.client_id === "tv1", land.text);
  const v = await w.views(land.json.token);
  check("second business: the switcher lists it and the partner area", v.json.partner === true && v.json.businesses.length === 1 && v.json.businesses[0].id === "lp2", v.text);
  check("second business: switching to it works", (await w.switch(land.json.token, "lp2")).json.client_id === "tv2");

  // The business removes that device (the real route).
  const key = w.d.q("SELECT id FROM login_passkeys WHERE person_id = 'lpA'")[0].id;
  const rv = await w.req("POST", "/api/gm/people/lpA/passkeys/" + key + "/revoke?client_id=tv1", { client_id: "tv1" }, { who: "dev" });
  check("device removed: the partner area closes with it", rv.status === 200 && (await w.affSignin("reg-biz", user)).status !== 200 && (await w.views(aff)).status === 401, rv.text);
  check("device removed: the other business keeps its own listing", (await w.bizSignin("reg-biz", user)).json.client_id === "tv2");
}

// ---- switching needs the key that made the session ----
{
  const w = await world();
  w.bizPerson("lpA", PHONE);
  await w.bizRegister(await w.bizInvite("lpA"), "reg-biz");
  const user = users[PHONE];
  const inv = await w.affInvite(PHONE);
  const aff = (await w.affUse(inv.t, w.cred("reg-biz", user))).json.token;
  // A second shared key stays live; the one that made the sessions is revoked.
  w.d.x("INSERT INTO login_passkeys (id, person_id, webauthn_registration_id, created_at) VALUES ('k2', 'lpA', 'reg-two', '2026-12-07')");
  w.d.x("INSERT INTO affiliate_passkeys (id, person_id, webauthn_registration_id, created_at) SELECT 'a2', id, 'reg-two', '2026-12-07' FROM affiliate_people");
  const other = (await w.affSignin("reg-two", user)).json.token;
  w.d.x("UPDATE login_passkeys SET revoked_at = 'x' WHERE webauthn_registration_id = 'reg-biz'");
  check("session key revoked: that session cannot reopen the business", (await w.views(aff)).json.businesses.length === 0 && (await w.switch(aff, "lpA")).status === 404);
  check("session key live: another session still can", (await w.switch(other, "lpA")).status === 200);
}

// ---- the other side must be an active person; a gone passkey has a way out ----
{
  const w = await world();
  w.bizPerson("lpA", PHONE);
  await w.bizRegister(await w.bizInvite("lpA"), "reg-biz");
  const user = users[PHONE];
  w.d.x("UPDATE login_people SET status = 'disabled' WHERE id = 'lpA'");
  const inv = await w.affInvite(PHONE);
  check("turned off login: the affiliate invite uses the code steps", (await w.req("GET", "/api/affiliate-portal/invite-info?t=" + inv.t)).json.use_passkey === false);
  check("turned off login: its passkey accepts nothing", (await w.affUse(inv.t, w.cred("reg-biz", user))).status === 401);
  w.d.x("UPDATE login_people SET status = 'active' WHERE id = 'lpA'");
  const t = inv.t;
  const sc = await w.req("POST", "/api/affiliate-portal/send-code", { t: t, lost_passkey: true });
  await w.req("POST", "/api/affiliate-portal/verify-code", { t: t, code: "123456", lost_passkey: true });
  const rg = await w.req("POST", "/api/affiliate-portal/register", { t: t, adult_confirmed: true, lost_passkey: true, credential: w.cred("reg-fresh") });
  check("lost passkey: the code steps open the partner area", sc.status === 200 && rg.status === 200, rg.text);
  check("lost passkey: a code never opens the business of that number", (await w.bizSignin("reg-fresh", user)).status !== 200 && (await w.views(rg.json.token)).json.businesses.length === 0);
}
{
  const w = await world();
  const inv = await w.affInvite(PHONE);
  await w.req("POST", "/api/affiliate-portal/send-code", { t: inv.t });
  await w.req("POST", "/api/affiliate-portal/verify-code", { t: inv.t, code: "123456" });
  await w.req("POST", "/api/affiliate-portal/register", { t: inv.t, adult_confirmed: true, credential: w.cred("reg-old") });
  const user = users[PHONE];
  w.bizPerson("lpB", PHONE);
  const t = await w.bizInvite("lpB");
  const sc = await w.req("POST", "/api/passkey-invite/send-code", { t: t, lost_passkey: true });
  await w.req("POST", "/api/passkey-invite/verify-code", { t: t, code: "123456", lost_passkey: true });
  const rg = await w.req("POST", "/api/passkey-invite/register", { t: t, adult_confirmed: true, lost_passkey: true, credential: w.cred("reg-newholder") });
  check("lost passkey, client invite: the code steps open the business", sc.status === 200 && rg.status === 200, rg.text);
  check("lost passkey, client invite: the older partner area stays closed to it", (await w.affSignin("reg-newholder", user)).status !== 200 && (await w.views(rg.json.token)).json.partner === false);
}

// ---- before the migration a refused join writes nothing ----
{
  const w = await world(true);
  w.d.x("INSERT INTO clients (id, name, status, plan) VALUES ('tv2', 'Segundo Teste', 'active', 'business_system')");
  w.bizPerson("lpA", PHONE);
  await w.bizRegister(await w.bizInvite("lpA"), "reg-biz");
  const user = users[PHONE];
  await w.affUse((await w.affInvite(PHONE)).t, w.cred("reg-biz", user));
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status, created_by, created_at) VALUES ('lp2', 'tv2', 'client', 'Dona Testa', ?, 'invited', 't', '2026-01-01')", PHONE);
  const r = await w.req("POST", "/api/passkey-invite/register", { t: await w.bizInvite("lp2"), existing: true, adult_confirmed: true, credential: w.cred("reg-biz", user) });
  const p = w.d.q("SELECT status, stytch_user_id, username FROM login_people WHERE id = 'lp2'")[0];
  check("refused join: nothing half written", r.status !== 200 && p.status === "invited" && !p.stytch_user_id && !p.username && w.d.q("SELECT 1 AS x FROM client_logins WHERE client_id = 'tv2'").length === 0, r.text);
}

// ---- the new route: 401, 403, 400, 429; strict flags ----
{
  const w = await world();
  w.bizPerson("lpA", PHONE);
  const tok = (await w.bizRegister(await w.bizInvite("lpA"), "reg-biz")).json.token;
  const sw = (body, opt) => w.req("POST", "/api/two-views/switch", body, opt || w.as(tok));
  check("route: not signed in is 401", (await w.req("GET", "/api/two-views")).status === 401 && (await w.req("POST", "/api/two-views/switch", { to: "partner" })).status === 401);
  check("route: a made up affiliate token is 401", (await w.views("afp_" + "A".repeat(43))).status === 401);
  check("route: a staff session is 403", (await w.req("GET", "/api/two-views", undefined, { who: "dev" })).status === 403);
  const bad = [await sw({}), await sw({ to: 5 }), await sw({ to: "partner", role: "client" }), await sw({ to: "x".repeat(200) }), await sw(["partner"])];
  check("route: bad input is 400", bad.every((r) => r.status === 400), bad.map((r) => r.status).join());
  check("invite steps: a flag that is not a boolean is 400", (await w.req("POST", "/api/passkey-invite/send-code", { t: "x", lost_passkey: "yes" })).status === 400 && (await w.req("POST", "/api/affiliate-portal/register", { t: "x", existing: 1 })).status === 400);
  let last = 200;
  for (let i = 0; i < 70 && last !== 429; i++) { last = (await w.req("GET", "/api/two-views", undefined, { headers: { Authorization: "Bearer " + tok, "CF-Connecting-IP": "203.0.113.9" } })).status; }
  check("route: too many requests is 429", last === 429, String(last));
}

// ---- another number is untouched ----
{
  const w = await world();
  w.bizPerson("lpA", OTHER);
  await w.bizRegister(await w.bizInvite("lpA"), "reg-other");
  const inv = await w.affInvite(PHONE);
  const info = await w.req("GET", "/api/affiliate-portal/invite-info?t=" + inv.t);
  check("another number: the normal code steps", info.json.use_passkey === false);
  check("another number: someone else's business passkey cannot accept it", (await w.affUse(inv.t, w.cred("reg-other", users[OTHER]))).status === 401);
}

// ---- the pages ----
{
  const file = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
  const sw = file("view-switch.js");
  check("switcher: no browser pop ups and no long dashes", !/\b(alert|confirm|prompt)\(/.test(sw) && !/[—–]/.test(sw));
  for (const f of ["portal.html", "partner.html"]) { check(f + " loads the switcher", file(f).indexOf("view-switch.js?v=") !== -1 && file(f).indexOf("apexViewSwitch(") !== -1); }
  for (const f of ["partner.html", "invite-login.html"]) { check(f + " has the existing passkey step", /id="stepUse"/.test(file(f))); }
  new Function(sw);
}
