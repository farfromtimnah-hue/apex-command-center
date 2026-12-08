// Two views on one passkey (2026-12-07): a business login who is also an
// affiliate, and an affiliate who becomes a client. The REAL Worker on the
// in-memory live schema with a fake Stytch.
//
//   node scripts/test-two-views.mjs
import { readFileSync } from "node:fs";
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const MIG = ["migrations/affiliates_core.sql", "migrations/affiliate_login.sql", "migrations/affiliate_followups.sql", "migrations/2026-12-07_business_deletion.sql"];
const PHONE = "+14075550201", OTHER = "+14075550202";

// The fake Stytch: one user per phone number; a passkey credential carries its
// registration id and user id.
const users = {};
async function world() {
  const w = await newBilling({ migrations: MIG, env: {} });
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
  w.d.x("DELETE FROM login_session_meta");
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

  // A replacement device: the new passkey opens both, the old one neither.
  const t = decodeURIComponent(/t=(.*)$/.exec((await w.W.passkeyCreateInvite(w.env, "lpA", "replace")).invite_url)[1]);
  const rep = await w.bizRegister(t, "reg-new");
  check("new device: both views move to the new passkey", rep.status === 200 && (await w.affSignin("reg-new", user)).status === 200 && (await w.bizSignin("reg-new", user)).status === 200, rep.text);
  check("new device: the old passkey opens neither", (await w.affSignin("reg-biz", user)).status !== 200 && (await w.bizSignin("reg-biz", user)).status !== 200);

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
