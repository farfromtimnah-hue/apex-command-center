// Affiliate (partner) login and partner area (2026-12-07). Security first: the
// REAL Worker through its default export fetch, on the in-memory live schema,
// with a fake Stytch. Proves through the real gates that an affiliate sees only
// its own people (follow up details only) and that its token opens nothing else.
// The Wallet signature is checked with the openssl command line (cms -verify)
// against a throwaway certificate made here; no real key is used or read.
//
//   node scripts/test-affiliate-portal.mjs
import { inflateSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const root = new URL("../", import.meta.url);
const MIG = ["migrations/affiliates_core.sql", "migrations/2026-12-08_affiliate_payouts.sql", "migrations/affiliate_login.sql", "migrations/bs_promo_multi.sql", "migrations/affiliate_followups.sql"];
const PHONE_A = "+14075550201", PHONE_B = "+14075550202";

async function world(opts) {
  opts = opts || {};
  const w = await newBilling({ migrations: opts.noMig ? [] : (opts.mig || MIG), env: opts.env || {} });
  await w.staff();
  const d = w.d;
  d.x("INSERT INTO apex_partners (id, name, referral_slug, plan, status) VALUES ('ap1', 'Carla Contadora', 'abcdefghijklmn', 'business_system', 'Ativo')");
  d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap2', 'Bruno Indica', 'bbbbbbbbbbbbbb', 'business_system')");
  d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap3', 'Consulting Partner', 'cccccccccccccc', 'consulting')");
  const c = (id, name, status, partner, plan, archived, phone, email) => d.x(
    "INSERT INTO clients (id, name, status, plan, referred_by_partner_id, archived, phone, email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '2026-11-03 10:00:00')",
    id, name, status, plan || "business_system", partner, archived ? 1 : 0, phone || "8135559999", email || "secret@example.test");
  c("b1", "Limpeza Carla Um", "active", "ap1");
  c("b2", "Limpeza Carla Dois", "inactive", "ap1");
  c("l1", "Espera Carla", "lead", "ap1");
  c("l2", "Desistiu Carla", "lead", "ap1", "business_system", true);
  c("b9", "Negocio Do Bruno", "active", "ap2");
  c("x1", "Consultoria Da Carla", "active", "ap1", "consulting");
  // Stytch: codes from the billing world (123456 works); WebAuthn here.
  const base = w.fake.stytch;
  w.fake.stytch = async (rec) => {
    if (/\/webauthn\/register\/start$/.test(rec.path)) {
      return { json: { public_key_credential_creation_options: JSON.stringify({ challenge: "Y2hhbA", user: { id: "dXNlcg", name: rec.body.override_name, displayName: rec.body.override_display_name }, rp: { id: "apex.resonateai.online" } }) } };
    }
    if (/\/webauthn\/register$/.test(rec.path)) {
      const cr = JSON.parse(rec.body.public_key_credential);
      return { json: { webauthn_registration_id: cr.reg, user_id: rec.body.user_id } };
    }
    if (/\/webauthn\/authenticate\/start$/.test(rec.path)) {
      return { json: { public_key_credential_request_options: JSON.stringify({ challenge: "Y2hhbA", rpId: "apex.resonateai.online" }) } };
    }
    if (/\/webauthn\/authenticate$/.test(rec.path)) {
      const cr = JSON.parse(rec.body.public_key_credential);
      return { json: { webauthn_registration_id: cr.reg, user_id: cr.user } };
    }
    return base(rec);
  };
  w.as = (token) => ({ headers: { Authorization: "Bearer " + token } });
  // Staff invites a partner; the person goes through every step; answers the session token.
  w.onboard = async (pid, phone, reg) => {
    const inv = await w.req("POST", "/api/affiliates/partners/" + pid + "/access", { phone: phone }, { who: "dev" });
    const t = decodeURIComponent((/[?&]t=([^&]+)/.exec((inv.json || {}).invite_url || "") || [])[1] || "");
    await w.req("POST", "/api/affiliate-portal/send-code", { t: t });
    await w.req("POST", "/api/affiliate-portal/verify-code", { t: t, code: "123456" });
    const r = await w.req("POST", "/api/affiliate-portal/register", { t: t, adult_confirmed: true, credential: JSON.stringify({ reg: reg }) });
    return { inv: inv, t: t, token: (r.json || {}).token, reg: r };
  };
  return w;
}

// ---- staff: who may make an invite ----
{
  const w = await world();
  const path = "/api/affiliates/partners/ap1/access";
  check("invite: not signed in is 401", (await w.req("POST", path, { phone: PHONE_A })).status === 401);
  check("invite: a staff role outside the access roles is 403", (await w.req("POST", path, { phone: PHONE_A }, { who: "support" })).status === 403);
  const own = await w.req("POST", path, { phone: PHONE_A }, { who: "owner1" });
  check("invite: a business owner session is refused", own.status === 401 || own.status === 403, String(own.status));
  check("invite: a consulting partner is not an affiliate (404)", (await w.req("POST", "/api/affiliates/partners/ap3/access", { phone: PHONE_A }, { who: "dev" })).status === 404);
  check("invite: a bad number is refused", (await w.req("POST", path, { phone: "12" }, { who: "dev" })).status === 400);
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status) VALUES ('lp1', 'client-1', 'client', 'Pat Owner', ?, 'active')", PHONE_B);
  const used = await w.req("POST", "/api/affiliates/partners/ap2/access", { phone: PHONE_B }, { who: "dev" });
  check("invite: a number that already signs in to a business can be invited", used.status === 200 && /invite_url/.test(used.text), used.text);
  const ok = await w.req("POST", path, { phone: "(407) 555-0201" }, { who: "rafa" });
  const j = ok.json || {};
  check("invite: staff gets the link, both messages and a WhatsApp address (nothing is sent by the server)",
    ok.status === 200 && /^https:\/\/apex\.resonateai\.online\/partner\.html\?t=[A-Za-z0-9_-]{43}$/.test(j.invite_url) && /^https:\/\/wa\.me\/14075550201\?text=/.test(j.whatsapp_url) && /Olá Carla/.test(j.message_pt) && /Hi Carla/.test(j.message_en), ok.text);
  check("invite: no code was sent by making the invite", w.calls.stytch.length === 0);
  check("invite: the text has no long dashes", !/[—–]/.test(j.message_pt + j.message_en));
  const other = await w.req("POST", "/api/affiliates/partners/ap2/access", { phone: PHONE_A }, { who: "dev" });
  check("invite: one number cannot belong to two affiliates", other.status === 409, other.text);
  const again = await w.req("POST", path, { phone: PHONE_A }, { who: "dev" });
  const old = await w.req("GET", "/api/affiliate-portal/invite-info?t=" + encodeURIComponent(/t=(.*)$/.exec(j.invite_url)[1]));
  check("invite: a new invite makes the older link stop working", again.status === 200 && old.status === 404, old.text);
}

// ---- the invite steps and the session ----
{
  const w = await world();
  const inv = await w.req("POST", "/api/affiliates/partners/ap1/access", { phone: PHONE_A }, { who: "dev" });
  const t = /t=(.*)$/.exec(inv.json.invite_url)[1];
  const info = await w.req("GET", "/api/affiliate-portal/invite-info?t=" + t);
  check("steps: the invite info shows a first name and a masked number only", info.status === 200 && info.json.name === "Carla" && /0201$/.test(info.json.masked_phone) && info.text.indexOf("4075550201") === -1, info.text);
  check("steps: a made up token is 404", (await w.req("GET", "/api/affiliate-portal/invite-info?t=" + "A".repeat(43))).status === 404);
  const sent = await w.req("POST", "/api/affiliate-portal/send-code", { t: t });
  check("steps: the code goes to the stored number by text (+1)", sent.status === 200 && w.calls.stytch.some((c) => /otps\/sms/.test(c.path) && c.body.phone_number === PHONE_A), sent.text);
  const bad = await w.req("POST", "/api/affiliate-portal/verify-code", { t: t, code: "000000" });
  check("steps: a wrong code is refused", bad.status === 400);
  const good = await w.req("POST", "/api/affiliate-portal/verify-code", { t: t, code: "123456" });
  check("steps: the right code opens the passkey step with an Apex Partner label", good.status === 200 && /Apex Partner/.test(JSON.stringify(good.json.options)), good.text);
  const noAdult = await w.req("POST", "/api/affiliate-portal/register", { t: t, credential: JSON.stringify({ reg: "reg-a" }) });
  check("steps: no passkey without the adults only confirmation", noAdult.status === 400);
  const reg = await w.req("POST", "/api/affiliate-portal/register", { t: t, adult_confirmed: true, credential: JSON.stringify({ reg: "reg-a" }) });
  const tok = (reg.json || {}).token || "";
  check("steps: the passkey is saved and an affiliate session starts (afp_ token)", reg.status === 200 && /^afp_[A-Za-z0-9_-]{43}$/.test(tok), reg.text);
  check("steps: no client login and no client session were made", w.d.q("SELECT username FROM client_logins WHERE username LIKE 'pk-%'").length === 0 && w.d.q("SELECT 1 FROM client_auth_tokens WHERE client_id IS NULL").length === 0);
  check("steps: the used link cannot be used again", (await w.req("GET", "/api/affiliate-portal/invite-info?t=" + t)).status === 404);

  // ---- what the affiliate sees ----
  const me = await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(tok));
  const m = me.json || {};
  const names = (m.people || []).map((p) => p.name).sort();
  check("me: only this affiliate's own Business System people", JSON.stringify(names) === JSON.stringify(["Desistiu Carla", "Espera Carla", "Limpeza Carla Dois", "Limpeza Carla Um"]), JSON.stringify(names));
  check("me: another affiliate's people never appear", me.text.indexOf("Bruno") === -1);
  check("me: a consulting client of the same partner never appears", me.text.indexOf("Consultoria") === -1);
  check("me: each person carries only what is needed to follow up", (m.people || []).every((p) => JSON.stringify(Object.keys(p).sort()) === '["business","contacted_at","name","notes","phone","ref","since","state","whatsapp"]'), JSON.stringify(m.people));
  check("me: the phone and WhatsApp number are there", (m.people || []).every((p) => p.phone === "8135559999" && p.whatsapp === "8135559999"));
  check("me: no email or business id leaves the server", !/secret@example|"b1"|"l1"|client-1/.test(me.text));
  const st = {}; (m.people || []).forEach((p) => { st[p.name] = p.state; });
  check("me: states are active, not active, waitlist and did not join", st["Limpeza Carla Um"] === "active" && st["Limpeza Carla Dois"] === "not_active" && st["Espera Carla"] === "waitlist" && st["Desistiu Carla"] === "not_joined", JSON.stringify(st));
  check("me: tiles are enrolled to date 2, active 1, waitlist 1", m.tiles && m.tiles.enrolled === 2 && m.tiles.active === 1 && m.tiles.waitlist === 1, JSON.stringify(m.tiles));
  check("me: the link is the partner link with this affiliate's code", m.link === "https://apex.resonateai.online/apex-referral.html?p=abcdefghijklmn" && m.link_en === "https://apex.resonateai.online/join/?ref=abcdefghijklmn");
  check("me: the share text carries the link", m.share_pt.indexOf(m.link) !== -1 && m.share_en.indexOf(m.link_en) !== -1);
  check("me: without the Wallet secrets the card is not available yet", m.wallet && m.wallet.ready === false);
  check("me: dates are kept as the stored day (the page shows MM/DD/YYYY)", (m.people || []).every((p) => p.since === "2026-11-03"));
  w.d.x("INSERT INTO affiliate_events (id, client_id, partner_id, kind, commission_cents, livemode, occurred_at, stripe_event_id) VALUES ('m1', 'b1', 'ap1', 'paid', 1234, 1, '2026-01-02T12:00:00Z', 'm1'), ('m2', 'b9', 'ap2', 'paid', 9876, 1, '2026-01-02T12:00:00Z', 'm2')");
  const mm = await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(tok));
  check("me: money is this affiliate's own totals only", mm.json.money.ready === true && mm.json.money.earned_cents === 1234 && mm.json.money.ready_cents === null && mm.text.indexOf("9876") === -1, mm.text);
  check("me: money carries totals and the date only", JSON.stringify(Object.keys(mm.json.money).sort()) === '["earned_cents","in_delay_cents","next_payout_date","paid_cents","ready","ready_cents","to_deduct_cents"]', JSON.stringify(mm.json.money));
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  const dow = ((new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7) + 1;
  await w.req("PUT", "/api/affiliates/payout-defaults", { schedule: "weekly", day: ((dow - 1 + 3) % 7) + 1, delay_days: 10 }, { who: "rafa" });
  w.d.x("INSERT INTO affiliate_events (id, client_id, partner_id, kind, commission_cents, livemode, occurred_at, stripe_event_id) VALUES ('m3', 'b1', 'ap1', 'paid', 700, 1, ?, 'm3'), ('m4', 'b1', 'ap1', 'paid', 900, 1, ?, 'm4')", new Date(Date.now() - 8 * 86400000).toISOString(), new Date(Date.now() - 2 * 86400000).toISOString());
  const nx = (await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(tok))).json.money;
  check("me: the next payout counts what is past its delay on that date", nx.ready_cents === 1934 && nx.in_delay_cents === 900, JSON.stringify(nx));
  const dm = (await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(tok))).json;
  const um = dm.people.find((p) => p.name === "Limpeza Carla Um");
  const refs = dm.people.map((p) => p.ref);
  check("me: detail is this affiliate's own commission, by person ref only", dm.detail && dm.detail.people[um.ref].earned_cents === 2834 && dm.detail.people[um.ref].payments === 3 && Object.keys(dm.detail.people).every((r) => refs.indexOf(r) !== -1) && JSON.stringify(dm.detail).indexOf("9876") === -1, JSON.stringify(dm.detail));
  check("me: detail has six months and the payout rule", dm.detail.months.length === 6 && dm.detail.payout.delay_days === 10 && dm.detail.months.reduce((a, x) => a + x.cents, 0) >= 1600, JSON.stringify(dm.detail.months));
  const q = await w.req("GET", "/api/affiliate-portal/me?partner=ap2&partner_id=ap2", undefined, w.as(tok));
  check("me: a partner id in the request is ignored", q.text.indexOf("Bruno") === -1 && q.status === 200);

  // ---- the affiliate token opens nothing else ----
  const paths = ["/api/clients", "/api/clients/client-1", "/api/clients/client-1/gm/leads", "/api/affiliates/dashboard", "/api/affiliates/partners",
    "/api/apex-partners?plan=business_system", "/api/role", "/api/bs/promos", "/api/billing/admin/alerts", "/api/me/passkeys"];
  for (const p of paths) {
    const r = await w.req("GET", p, undefined, w.as(tok));
    check("wall: the affiliate token is refused by " + p, r.status === 401 || r.status === 403 || r.status === 404, r.status + " " + r.text.slice(0, 120));
    check("wall: and nothing of a business comes back from " + p, !/Limpeza|Sunrise|Negocio/.test(r.text));
  }
  const put = await w.req("PUT", "/api/affiliates/partners/ap1/commission", { mode: "flat", value: 100 }, w.as(tok));
  check("wall: the affiliate cannot change its own commission", put.status === 401 || put.status === 403, String(put.status));
  const own = await w.req("POST", "/api/affiliates/partners/ap1/access", { phone: PHONE_B }, w.as(tok));
  check("wall: the affiliate cannot make invites", own.status === 401 || own.status === 403, String(own.status));
  // and the other way: no other session opens the partner area
  check("wall: a business owner session cannot read the partner area", (await w.req("GET", "/api/affiliate-portal/me", undefined, { who: "owner1" })).status === 401);
  check("wall: a staff session cannot read the partner area", (await w.req("GET", "/api/affiliate-portal/me", undefined, { who: "dev" })).status === 401);
  check("wall: no session is 401", (await w.req("GET", "/api/affiliate-portal/me")).status === 401);
  check("wall: a made up afp_ token is 401", (await w.req("GET", "/api/affiliate-portal/me", undefined, w.as("afp_" + "B".repeat(43)))).status === 401);
  check("wall: the same token with capt_ in front is not a client session", (await w.req("GET", "/api/clients", undefined, w.as("capt_" + tok.slice(4)))).status === 401);

  // ---- sign in again with the passkey ----
  const s1 = await w.req("POST", "/api/affiliate-portal/signin-start", {});
  check("signin: start answers the passkey options", s1.status === 200 && s1.json.options && s1.json.options.challenge, s1.text);
  const s2 = await w.req("POST", "/api/affiliate-portal/signin-finish", { credential: JSON.stringify({ reg: "reg-a", user: w.d.one("SELECT stytch_user_id AS u FROM affiliate_people WHERE partner_id = 'ap1'").u }) });
  check("signin: the affiliate's passkey signs in", s2.status === 200 && /^afp_/.test(s2.json.token), s2.text);
  w.d.x("INSERT INTO login_passkeys (id, person_id, webauthn_registration_id, created_at) VALUES ('k1', 'lp9', 'reg-owner', datetime('now'))");
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status, stytch_user_id, username) VALUES ('lp9', 'client-1', 'client', 'Pat', '+14075550299', 'active', 'user-owner', 'owner1')");
  const s3 = await w.req("POST", "/api/affiliate-portal/signin-finish", { credential: JSON.stringify({ reg: "reg-owner", user: "user-owner" }) });
  check("signin: an owner's passkey never opens the partner area", s3.status === 401, s3.text);
  const s4 = await w.req("POST", "/api/affiliate-portal/signin-finish", { credential: JSON.stringify({ reg: "reg-a", user: "user-someone-else" }) });
  check("signin: a passkey with another Stytch user is refused", s4.status === 401);
  const s5 = await w.req("POST", "/api/passkey-login/finish", { credential: JSON.stringify({ reg: "reg-a", user: w.d.one("SELECT stytch_user_id AS u FROM affiliate_people WHERE partner_id = 'ap1'").u }) });
  check("signin: the affiliate's passkey never opens a business (owner sign in refuses it)", s5.status === 401 && !s5.json.token, s5.text);

  // ---- sign out, expiry, access off, side change ----
  const out = await w.req("POST", "/api/affiliate-portal/logout", {}, w.as(s2.json.token));
  check("logout: the session ends", out.status === 200 && (await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(s2.json.token))).status === 401);
  w.d.x("UPDATE affiliate_sessions SET expires_at = '2000-01-01T00:00:00.000Z'");
  check("expiry: an expired session is refused", (await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(tok))).status === 401);
}
{
  const w = await world();
  const a = await w.onboard("ap1", PHONE_A, "reg-a");
  check("onboard helper: signed in", !!a.token, JSON.stringify(a.reg && a.reg.json));
  const off = await w.req("POST", "/api/affiliates/partners/ap1/access-off", {}, { who: "alice" });
  check("access off: staff turns it off", off.status === 200);
  check("access off: the session stops at once", (await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(a.token))).status === 401);
  const uid = w.d.one("SELECT stytch_user_id AS u FROM affiliate_people WHERE partner_id = 'ap1'").u;
  check("access off: the passkey no longer signs in", (await w.req("POST", "/api/affiliate-portal/signin-finish", { credential: JSON.stringify({ reg: "reg-a", user: uid }) })).status === 401);
  const dash = await w.req("GET", "/api/affiliates/dashboard", undefined, { who: "dev" });
  const ap1 = (dash.json.affiliates || []).filter((x) => x.id === "ap1")[0];
  check("access off: the staff tab shows it turned off, with a masked number only", dash.json.access_ready === true && ap1.access.status === "disabled" && /0201$/.test(ap1.access.masked_phone) && dash.text.indexOf("4075550201") === -1, JSON.stringify(ap1 && ap1.access));
  const b = await w.onboard("ap1", PHONE_A, "reg-b");
  check("access back on: a new invite works and the old passkey stays revoked", !!b.token && w.d.one("SELECT revoked_at FROM affiliate_passkeys WHERE webauthn_registration_id = 'reg-a'").revoked_at !== null);
  w.d.x("UPDATE apex_partners SET plan = 'consulting' WHERE id = 'ap1'");
  check("side change: a partner moved to Consulting loses the partner area", (await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(b.token))).status === 401);
}

// ---- two affiliates side by side ----
{
  const w = await world();
  const a = await w.onboard("ap1", PHONE_A, "reg-a");
  const b = await w.onboard("ap2", PHONE_B, "reg-b");
  const ma = await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(a.token));
  const mb = await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(b.token));
  check("two affiliates: each sees only its own people", ma.text.indexOf("Bruno") === -1 && mb.text.indexOf("Carla") === -1 && mb.json.people.length === 1 && mb.json.people[0].name === "Negocio Do Bruno", mb.text);
  w.d.x("UPDATE affiliate_sessions SET partner_id = 'ap2' WHERE person_id = (SELECT id FROM affiliate_people WHERE partner_id = 'ap1')");
  check("two affiliates: a session row pointing at another partner is refused", (await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(a.token))).status === 401);
}

// ---- follow up: contact details, the affiliate's own mark and notes ----
{
  const w = await world();
  w.d.x("UPDATE clients SET contacts = ?, lead_stage = 'STAGE-SECRET', industry = 'x' WHERE id = 'l1'", JSON.stringify([{ name: "Maria Pessoa", phone: "(407) 555-0111", whatsapp: null, email: "maria@example.test" }, { name: "Second Person", phone: "4075550222" }]));
  w.d.x("INSERT INTO client_notes (id, client_id, content, created_by) VALUES ('sn1', 'l1', 'STAFF NOTE', 'x')");
  const a = await w.onboard("ap1", PHONE_A, "reg-a");
  const b = await w.onboard("ap2", PHONE_B, "reg-b");
  const me = (tok) => w.req("GET", "/api/affiliate-portal/me", undefined, w.as(tok));
  const post = (tok, path, body) => w.req("POST", "/api/affiliate-portal/" + path, body, tok ? w.as(tok) : undefined);
  const before = await me(a.token);
  const maria = (before.json.people || []).filter((p) => p.name === "Maria Pessoa")[0] || {};
  check("follow: the person, the business and the phone of the first contact", maria.business === "Espera Carla" && maria.phone === "(407) 555-0111" && maria.whatsapp === "(407) 555-0111", JSON.stringify(maria));
  check("follow: no staff note, stage, email or other contact leaves", !/STAFF NOTE|STAGE-SECRET|maria@example|Second Person|4075550222/.test(before.text));
  const staffBefore = JSON.stringify([w.d.q("SELECT * FROM clients WHERE id = 'l1'"), w.d.q("SELECT * FROM client_notes WHERE client_id = 'l1'")]);
  const c1 = await post(a.token, "follow-contacted", { ref: maria.ref });
  const n1 = await post(a.token, "follow-note", { ref: maria.ref, body: "Liguei, volta na sexta" });
  const c2 = await post(a.token, "follow-contacted", { ref: maria.ref });
  check("follow: the mark and a note are saved", c1.status === 200 && n1.status === 200 && c2.json.contacted_at === c1.json.contacted_at, c1.text + n1.text);
  const after = ((await me(a.token)).json.people || []).filter((p) => p.ref === maria.ref)[0] || {};
  check("follow: the affiliate reads them back", after.contacted_at === c1.json.contacted_at && after.notes.length === 1 && after.notes[0].body === "Liguei, volta na sexta", JSON.stringify(after));
  check("follow: nothing staff holds changed", JSON.stringify([w.d.q("SELECT * FROM clients WHERE id = 'l1'"), w.d.q("SELECT * FROM client_notes WHERE client_id = 'l1'")]) === staffBefore);
  const bruno = await me(b.token);
  check("follow: B reads none of A's people, phones or notes", !/Maria|555-0111|Liguei|Carla/.test(bruno.text), bruno.text);
  const x1 = await post(b.token, "follow-note", { ref: maria.ref, body: "intruso" });
  const x2 = await post(b.token, "follow-contacted", { ref: maria.ref });
  const x3 = await post(b.token, "follow-note", { ref: "l1", client_id: "l1", partner_id: "ap1", body: "intruso" });
  check("follow: B cannot write on A's person, by ref or by id", x1.status === 404 && x2.status === 404 && x3.status === 404, [x1.status, x2.status, x3.status].join(" "));
  check("follow: and nothing was written for B", w.d.q("SELECT 1 FROM affiliate_notes WHERE partner_id = 'ap2'").length === 0 && w.d.q("SELECT 1 FROM affiliate_contacted WHERE partner_id = 'ap2'").length === 0);
  w.d.x("UPDATE clients SET referred_by_partner_id = 'ap2' WHERE id = 'l1'");
  check("follow: a person moved to B arrives without A's notes", !/Liguei/.test((await me(b.token)).text));
  check("follow: an empty note is refused", (await post(a.token, "follow-note", { ref: (before.json.people || []).filter((p) => p.name === "Desistiu Carla")[0].ref, body: "  " })).status === 400);
  check("follow: no session cannot write", (await post("", "follow-note", { ref: maria.ref, body: "x" })).status === 401);
  const prev = await w.req("GET", "/api/affiliate-portal/me?previewAs=ap1", undefined, { who: "dev" });
  check("preview: the developer sees the same people with phones", prev.status === 200 && prev.json.people.length === 3 && prev.json.people.every((p) => p.phone), prev.text);
  const pw = await w.req("POST", "/api/affiliate-portal/follow-note?previewAs=ap1", { ref: prev.json.people[0].ref, body: "x" }, { who: "dev" });
  check("preview: read only", pw.status === 403, pw.text);
}
{
  const w = await world({ mig: MIG.slice(0, 3) });
  const a = await w.onboard("ap1", PHONE_A, "reg-a");
  const me = await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(a.token));
  check("follow not set up: the people and phones still show", me.status === 200 && me.json.follow_ready === false && me.json.people[0].phone === "8135559999", me.text);
  const r = await w.req("POST", "/api/affiliate-portal/follow-contacted", { ref: me.json.people[0].ref }, w.as(a.token));
  check("follow not set up: saving says not available yet", r.status === 409 && r.json.code === "not_ready", r.text);
}

// ---- before the migration ----
{
  const w = await world({ noMig: true });
  const r = await w.req("POST", "/api/affiliates/partners/ap1/access", { phone: PHONE_A }, { who: "dev" });
  check("not set up: the staff invite says not available yet", r.status === 409 && r.json.code === "not_ready", r.text);
  const i = await w.req("GET", "/api/affiliate-portal/invite-info?t=" + "A".repeat(43));
  check("not set up: the partner area answers not available yet", i.status === 409, i.text);
  const me = await w.req("GET", "/api/affiliate-portal/me", undefined, w.as("afp_" + "A".repeat(43)));
  check("not set up: a session read answers not available yet, never a crash", me.status === 409, me.text);
}
{
  const w = await world({ env: { PASSKEY_LOGIN_ENABLED: "0" } });
  check("switch off: the partner area is dark (404) while the passkey login is off", (await w.req("POST", "/api/affiliate-portal/signin-start", {})).status === 404);
}

// ---- promo materials and Instagram ----
{
  const w = await world();
  const a = await w.onboard("ap1", PHONE_A, "reg-a");
  w.d.x("INSERT INTO bs_promos (id, slug, name_pt, name_en) VALUES ('pr1', 'abertura', 'Abertura', 'Opening')");
  w.d.x("INSERT INTO bs_promo_entries (id, promo_id, lang, video_url, poster_url, post_text) VALUES ('e1', 'pr1', 'pt', '', '', 'Texto do post')");
  const p = await w.req("GET", "/api/affiliate-portal/promos", undefined, w.as(a.token));
  check("promos: the affiliate reads the promo list (read only)", p.status === 200 && p.json.promos.filter((x) => x.slug === "abertura")[0].entries.pt.post_text === "Texto do post", p.text);
  check("promos: no staff name in the answer", !/updated_by|@apex/.test(p.text));
  check("promos: the affiliate cannot change a promo", [401, 403].indexOf((await w.req("PUT", "/api/bs/promos/abertura/pt", { post_text: "x" }, w.as(a.token))).status) !== -1);
  const ig = await w.req("GET", "/api/affiliate-portal/instagram", undefined, w.as(a.token));
  check("instagram: without the token it is not available yet", ig.status === 200 && ig.json.ready === false);
  w.env.INSTAGRAM_ACCESS_TOKEN = "ig-secret-test";
  const prev = globalThis.fetch;
  const prevLog = console.log;
  const media = { data: [
    { id: "1", media_type: "IMAGE", permalink: "https://www.instagram.com/p/AAA/", media_url: "https://cdn.test/a.jpg", caption: "Nova função", timestamp: "2026-12-01T10:00:00+0000" },
    { id: "2", media_type: "VIDEO", permalink: "javascript:alert(1)", thumbnail_url: "https://cdn.test/b.jpg" }
  ] };
  // One run of the feed against a pretend Graph API: routes are path -> [status, body].
  const feed = async (routes) => {
    const calls = [], logs = [];
    console.log = (...x) => { logs.push(x.join(" ")); };
    globalThis.fetch = async (url, init) => {
      const u = new URL(String(url));
      if (!/(^|\.)(facebook|instagram)\.com$/.test(u.hostname)) { return prev(url, init); }
      calls.push(u);
      const r = u.hostname === "graph.facebook.com" ? routes[u.pathname] : null;
      return new Response(JSON.stringify(r ? r[1] : { error: { message: "bad ig-secret-test" } }), { status: r ? r[0] : 400 });
    };
    const res = await w.req("GET", "/api/affiliate-portal/instagram", undefined, w.as(a.token));
    globalThis.fetch = prev;
    console.log = prevLog;
    return { res, calls, paths: calls.map((c) => c.pathname), safe: (res.text + logs.join(" ")).indexOf("ig-secret-test") === -1 };
  };

  const one = await feed({
    "/v27.0/me/assigned_instagram_accounts": [200, { data: [{ id: "111", username: "other.shop" }, { id: "222", username: "apexbusinesssystem" }] }],
    "/v27.0/222/media": [200, media]
  });
  const j = one.res.json;
  check("instagram: with the token the newest posts come back with a repost link", j.ready === true && j.posts.length === 1 && j.posts[0].permalink === "https://www.instagram.com/p/AAA/" && j.posts[0].image === "https://cdn.test/a.jpg" && j.posts[0].date === "2026-12-01", one.res.text);
  check("instagram: Apex's own account is chosen over any other", j.username === "apexbusinesssystem" && j.profile_url === "https://www.instagram.com/apexbusinesssystem/" && one.paths.join(" ") === "/v27.0/me/assigned_instagram_accounts /v27.0/me/accounts /v27.0/222/media", one.paths.join(" "));
  check("instagram: the same post fields are asked for", one.calls.length === 3 && one.calls[2].searchParams.get("fields") === "id,caption,media_type,permalink,thumbnail_url,media_url,timestamp");
  check("instagram: a post whose link is not an Instagram address is dropped", one.res.text.indexOf("javascript") === -1);

  const two = await feed({
    "/v27.0/me/accounts": [200, { data: [{ id: "900" }] }],
    "/v27.0/900": [200, { instagram_business_account: { id: "333", username: "apexbusinesssystem" } }],
    "/v27.0/333/media": [200, media]
  });
  check("instagram: the account is found through the Page when none is assigned", two.res.json.ready === true && two.res.json.username === "apexbusinesssystem" && two.res.json.posts.length === 1, two.res.text);

  check("instagram: with no access to the English account only English is not available", j.feeds.pt.ready === true && j.feeds.en.ready === false && j.feeds.en.posts.length === 0, one.res.text);

  const enMedia = { data: [{ id: "9", media_type: "IMAGE", permalink: "https://www.instagram.com/p/EN1/", media_url: "https://cdn.test/e.jpg", caption: "New", timestamp: "2026-12-28T10:00:00+0000" }] };
  const both = await feed({
    "/v27.0/me/assigned_instagram_accounts": [200, { data: [{ id: "444", username: "ApexBusinessSystem.en" }, { id: "222", username: "apexbusinesssystem" }] }],
    "/v27.0/222/media": [200, media],
    "/v27.0/444/media": [200, enMedia]
  });
  const b = both.res.json;
  check("instagram: both languages come back, each with its own posts and profile", b.feeds.pt.posts[0].permalink === "https://www.instagram.com/p/AAA/" && b.feeds.en.ready === true && b.feeds.en.posts[0].permalink === "https://www.instagram.com/p/EN1/" && b.feeds.en.profile_url === "https://www.instagram.com/ApexBusinessSystem.en/" && both.safe, both.res.text);
  check("instagram: the top of the answer stays the Portuguese feed", b.ready === true && b.username === "apexbusinesssystem" && b.posts.length === 1 && b.posts[0].id === "1");
  const enDown = await feed({
    "/v27.0/me/assigned_instagram_accounts": [200, { data: [{ id: "444", username: "apexbusinesssystem.en" }, { id: "222", username: "apexbusinesssystem" }] }],
    "/v27.0/222/media": [200, media]
  });
  check("instagram: a refused English posts call leaves Portuguese working", enDown.res.json.ready === true && enDown.res.json.feeds.en.ready === false, enDown.res.text);

  const other = await feed({
    "/v27.0/me/assigned_instagram_accounts": [200, { data: [{ id: "111", username: "other.shop" }] }],
    "/v27.0/111/media": [200, media]
  });
  check("instagram: another account is never used", other.res.json.ready === false && other.res.json.posts.length === 0 && other.paths.indexOf("/v27.0/111/media") === -1, other.res.text);
  const none = await feed({});
  check("instagram: a refused token answers not available yet", none.res.status === 200 && none.res.json.ready === false && none.res.json.posts.length === 0, none.res.text);
  const noMedia = await feed({ "/v27.0/me/assigned_instagram_accounts": [200, { data: [{ id: "222", username: "apexbusinesssystem" }] }] });
  check("instagram: a refused posts call answers not available yet", noMedia.res.status === 200 && noMedia.res.json.ready === false, noMedia.res.text);
  check("instagram: the token is never returned or logged", one.safe && two.safe && other.safe && none.safe && noMedia.safe);
}

// ---- Apple Wallet card ----
let ssl = true;
try { execFileSync("openssl", ["version"], { stdio: "ignore" }); } catch (e) { ssl = false; }
if (!ssl) {
  check("wallet: openssl is needed for the signature test", false, "openssl not found");
} else {
  const dir = mkdtempSync(join(tmpdir(), "apex-wallet-test-"));
  const sh = (args) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  sh(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "2", "-subj", "/CN=Test WWDR"]);
  sh(["req", "-newkey", "rsa:2048", "-nodes", "-keyout", "pass.key", "-out", "pass.csr", "-subj", "/CN=Test Pass/UID=pass.test"]);
  sh(["x509", "-req", "-in", "pass.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "pass.pem", "-days", "2"]);
  const env = { WALLET_PASS_CERT: readFileSync(join(dir, "pass.pem"), "utf8"), WALLET_PASS_KEY: readFileSync(join(dir, "pass.key"), "utf8"), WALLET_WWDR_CERT: readFileSync(join(dir, "ca.pem"), "utf8") };
  const w = await world();
  const a = await w.onboard("ap1", PHONE_A, "reg-a");
  const pid = "afp-x";
  check("wallet: no secrets means not available yet", (await w.req("POST", "/api/affiliate-portal/wallet-link", {}, w.as(a.token))).status === 409);
  Object.assign(w.env, env);
  const me = await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(a.token));
  check("wallet: with the secrets a new affiliate's card is ready, with no picture made or uploaded", me.json.wallet.ready === true && ![...w.env.ASSETS.m.keys()].some((k) => k.startsWith("wallet/")));
  const l = await w.req("POST", "/api/affiliate-portal/wallet-link", {}, w.as(a.token));
  check("wallet: a short signed link is given", l.status === 200 && /\/api\/affiliate-portal\/wallet-pass\?k=/.test(l.json.url), l.text);
  const k = decodeURIComponent(/k=(.*)$/.exec(l.json.url)[1]);
  const res = await w.W.default.fetch(new Request("https://apex-api.test/api/affiliate-portal/wallet-pass?k=" + encodeURIComponent(k)), w.env, { waitUntil() {} });
  const bytes = new Uint8Array(await res.arrayBuffer());
  check("wallet: the pass is served as a .pkpass", res.status === 200 && res.headers.get("Content-Type") === "application/vnd.apple.pkpass" && bytes[0] === 0x50 && bytes[1] === 0x4b);
  writeFileSync(join(dir, "card.pkpass"), bytes);
  let listing = "";
  try { listing = execFileSync("unzip", ["-l", "card.pkpass"], { cwd: dir }).toString(); execFileSync("unzip", ["-o", "-q", "card.pkpass", "-d", "x"], { cwd: dir }); } catch (e) { listing = "unzip failed " + e.message; }
  check("wallet: the zip holds pass.json, icon, background, manifest and signature", ["pass.json", "icon.png", "background@3x.png", "manifest.json", "signature"].every((f) => listing.indexOf(f) !== -1), listing);
  let verified = false, why = "";
  try {
    execFileSync("openssl", ["cms", "-verify", "-inform", "DER", "-in", "x/signature", "-content", "x/manifest.json", "-binary", "-CAfile", "ca.pem", "-purpose", "any", "-out", "/dev/null"], { cwd: dir, stdio: "pipe" });
    verified = true;
  } catch (e) { why = String(e.stderr || e.message); }
  check("wallet: openssl verifies the detached signature over manifest.json with the signer and intermediate certificates", verified, why);
  const manifest = JSON.parse(readFileSync(join(dir, "x/manifest.json"), "utf8"));
  const passJson = readFileSync(join(dir, "x/pass.json"));
  const sha1 = execFileSync("openssl", ["dgst", "-sha1", "-r", "x/pass.json"], { cwd: dir }).toString().split(" ")[0];
  check("wallet: the manifest holds the SHA-1 of each file", manifest["pass.json"] === sha1 && manifest["icon.png"] && manifest["background@3x.png"]);
  const pj = JSON.parse(passJson.toString());
  check("wallet: the card carries the approved identifiers, this affiliate's link in the QR and the name only",
    pj.passTypeIdentifier === "pass.online.resonateai.apex" && pj.teamIdentifier === "9W5WP66A7Z" && pj.barcodes[0].message === "https://apex.resonateai.online/apex-referral.html?p=abcdefghijklmn" &&
    pj.storeCard.secondaryFields[0].value === "Carla Contadora" && !/Affiliate/.test(JSON.stringify(pj.storeCard.secondaryFields)) && pj.posterGeneric && pj.labelColor === "rgb(10,10,12)", JSON.stringify(pj).slice(0, 300));
  // The card face is a real PNG at the approved sizes, with the name on it.
  const decode = (png) => {
    const v = new DataView(png.buffer, png.byteOffset), idat = [];
    let width = 0, height = 0, crcOk = true;
    for (let o = 8; o < png.length;) {
      const len = v.getUint32(o), type = String.fromCharCode(...png.subarray(o + 4, o + 8));
      crcOk = crcOk && w.W.walletCrc32(png.subarray(o + 4, o + 8 + len)) === v.getUint32(o + 8 + len);
      if (type === "IHDR") { width = v.getUint32(o + 8); height = v.getUint32(o + 12); }
      if (type === "IDAT") { idat.push(png.subarray(o + 8, o + 8 + len)); }
      o += 12 + len;
    }
    const raw = inflateSync(Buffer.concat(idat)), stride = width * 3 + 1, px = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let i = 0; i < width * 3; i++) { px[y * width * 3 + i] = (raw[y * stride + 1 + i] + (i >= 3 ? px[y * width * 3 + i - 3] : 0)) & 255; }
    }
    return { width, height, px, ok: crcOk && raw.length === height * stride };
  };
  const sizes = [["background.png", 375, 580], ["background@2x.png", 750, 1160], ["background@3x.png", 1125, 1740]];
  const faces = sizes.map((s) => decode(new Uint8Array(readFileSync(join(dir, "x", s[0])))));
  check("wallet: the card face is a valid PNG at 1x, 2x and 3x", faces.every((f, i) => f.ok && f.width === sizes[i][1] && f.height === sizes[i][2]));
  const other3x = decode((await w.W.walletCardFaces("João Conceição da Silva Albuquerque Neto"))[2][1]);
  const rows = (f, y0, y1) => f.px.subarray(y0 * f.width * 3, y1 * f.width * 3);
  check("wallet: only the name rows differ between two people", other3x.ok && rows(faces[2], 0, 471).equals(rows(other3x, 0, 471)) && rows(faces[2], 636, 1740).equals(rows(other3x, 636, 1740)) && !rows(faces[2], 471, 636).equals(rows(other3x, 471, 636)));
  const bad = await w.req("GET", "/api/affiliate-portal/wallet-pass?k=" + encodeURIComponent(k.replace(/.$/, k.slice(-1) === "0" ? "1" : "0")));
  check("wallet: a changed link is 404", bad.status === 404);
  const other = await w.req("GET", "/api/affiliate-portal/wallet-pass?k=" + encodeURIComponent(k.replace(/^[^.]+/, pid)));
  check("wallet: the link cannot be pointed at another person", other.status === 404);
  const oldK = k.split("."); oldK[1] = String(Math.floor(Date.now() / 1000) - 10);
  check("wallet: an expired link is 404", (await w.req("GET", "/api/affiliate-portal/wallet-pass?k=" + encodeURIComponent(oldK.join(".")))).status === 404);
  // A PKCS#1 key (BEGIN RSA PRIVATE KEY) signs too.
  sh(["rsa", "-in", "pass.key", "-traditional", "-out", "pass1.key"]);
  const pkcs1 = readFileSync(join(dir, "pass1.key"), "utf8");
  if (/BEGIN RSA PRIVATE KEY/.test(pkcs1)) {
    const z = await w.W.walletBuildPkpass([["pass.json", new TextEncoder().encode("{}")]], env.WALLET_PASS_CERT, pkcs1, env.WALLET_WWDR_CERT);
    writeFileSync(join(dir, "p1.pkpass"), z);
    execFileSync("unzip", ["-o", "-q", "p1.pkpass", "-d", "y"], { cwd: dir });
    let ok1 = false;
    try { execFileSync("openssl", ["cms", "-verify", "-inform", "DER", "-in", "y/signature", "-content", "y/manifest.json", "-binary", "-CAfile", "ca.pem", "-purpose", "any", "-out", "/dev/null"], { cwd: dir, stdio: "pipe" }); ok1 = true; } catch (e) { ok1 = false; }
    check("wallet: a PKCS#1 RSA key signs a valid pass too", ok1);
  }
  check("wallet: crc32 of 'hello' is 3610a686", w.W.walletCrc32(new TextEncoder().encode("hello")).toString(16) === "3610a686");
}

// ---- developer preview (the DEV switcher's Affiliate view): read only ----
{
  const w = await world();
  const a = await w.onboard("ap1", PHONE_A, "reg-p");
  const real = await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(a.token));
  const snap = () => JSON.stringify(["affiliate_people", "affiliate_invites", "affiliate_sessions", "affiliate_passkeys"].map((t) => w.d.q("SELECT * FROM " + t)));
  const before = snap(), stytch = w.calls.stytch.length;
  const url = (sub, id) => "/api/affiliate-portal/" + sub + "?previewAs=" + (id === undefined ? "ap1" : id);
  const me = await w.req("GET", url("me"), undefined, { who: "dev" });
  check("preview: the developer sees exactly what the real affiliate session sees", me.status === 200 && me.text === real.text, me.status + " " + me.text.slice(0, 200));
  check("preview: same redaction, nobody else's people", !/Bruno|Consultoria|secret@example/.test(me.text) && /Limpeza Carla Um/.test(me.text));
  for (const sub of ["promos", "proof", "instagram"]) {
    check("preview: the developer can read " + sub, (await w.req("GET", url(sub), undefined, { who: "dev" })).status === 200);
  }
  const never = await w.req("GET", url("me", "ap2"), undefined, { who: "dev" });
  check("preview: an affiliate who was never invited can be previewed", never.status === 200 && /Negocio Do Bruno/.test(never.text) && !/Limpeza/.test(never.text), never.text);
  check("preview: a consulting partner is not an affiliate (404)", (await w.req("GET", url("me", "ap3"), undefined, { who: "dev" })).status === 404);
  for (const who of ["rafa", "alice", "support", "owner1"]) {
    const r = await w.req("GET", url("me"), undefined, { who: who });
    check("preview: " + who + " is refused (403)", r.status === 403 && !/Limpeza/.test(r.text), r.status + " " + r.text.slice(0, 120));
  }
  check("preview: nobody signed in is refused", (await w.req("GET", url("me"))).status === 403);
  const aff = await w.req("GET", url("me", "ap2"), undefined, w.as(a.token));
  check("preview: an affiliate token cannot preview another affiliate", aff.status === 403 && !/Bruno/.test(aff.text), aff.text);
  for (const sub of ["logout", "wallet-link", "send-code", "verify-code", "register", "signin-start", "signin-finish", "me"]) {
    const r = await w.req("POST", url(sub), {}, { who: "dev" });
    check("preview: POST " + sub + " is refused as read only", r.status === 403 && /read-only/.test(r.text), r.status + " " + r.text.slice(0, 120));
  }
  check("preview: a PUT is refused too", (await w.req("PUT", url("me"), {}, { who: "dev" })).status === 403);
  check("preview: an empty previewAs does not fall through to a write", (await w.req("POST", url("logout", ""), {}, w.as(a.token))).status === 403);
  check("preview: no login, invite, session, passkey or text was made or changed", snap() === before && w.calls.stytch.length === stytch);
  check("preview: the affiliate's own session still works", (await w.req("GET", "/api/affiliate-portal/me", undefined, w.as(a.token))).status === 200);

  const nav = readFileSync(new URL("nav.js", root), "utf8");
  check("preview: the DEV switcher lists Affiliate after Seller", /v: "seller", label: "Seller" \},\s*\{ v: "affiliate", label: "Affiliate" \}/.test(nav));
  check("preview: picking one opens the partner area as a preview", nav.indexOf('"partner.html?previewAs="') !== -1);
  const page = readFileSync(new URL("partner.html", root), "utf8");
  check("preview: the page has the banner, read only, switch and way back", /id="previewBanner" hidden/.test(page) && /somente leitura/.test(page) && /read-only/.test(page) && /Switch affiliate/.test(page) && /Exit preview/.test(page));
}

// ---- a deleted business, and a removed affiliate ----
{
  const w = await world({ mig: MIG.concat(["migrations/2026-12-07_business_deletion.sql"]) });
  const a = await w.onboard("ap1", PHONE_A, "reg-a");
  const me = () => w.req("GET", "/api/affiliate-portal/me", undefined, w.as(a.token));
  const before = (await me()).json;
  const two = before.people.find((p) => p.name === "Limpeza Carla Dois");
  w.d.x("INSERT INTO deletion_jobs (id, client_id, closure_id, stage, erase_date, requested_at, state, destructive_at) VALUES ('j1', 'b2', 'c1', 'all', '2026-12-01', '2026-12-01', 'done', '2026-12-01')");
  const after = (await me()).json;
  check("deleted business: not listed, still counted as enrolled to date", after.people.length === before.people.length - 1 && !after.people.some((p) => p.ref === two.ref) && after.tiles.enrolled === before.tiles.enrolled, JSON.stringify(after.tiles));
  const note = await w.req("POST", "/api/affiliate-portal/follow-note", { ref: two.ref, body: "x" }, w.as(a.token));
  check("deleted business: takes no new note", note.status === 404 && w.d.one("SELECT COUNT(*) AS n FROM affiliate_notes").n === 0, String(note.status));
  w.d.x("INSERT INTO affiliate_notes (id, partner_id, client_id, content, created_at) VALUES ('n1', 'ap1', 'b1', 'x', '2026-12-07'), ('n2', 'ap2', 'b9', 'y', '2026-12-07')");
  w.d.x("INSERT INTO affiliate_contacted (partner_id, client_id, contacted_at) VALUES ('ap1', 'b1', '2026-12-07')");
  const one = before.people.find((p) => p.name === "Limpeza Carla Um");
  let limited = 0;
  for (let i = 0; i < 61; i++) { limited = (await w.req("POST", "/api/affiliate-portal/follow-contacted", { ref: one.ref }, w.as(a.token))).status; }
  check("follow: too many writes are refused", limited === 429, String(limited));
  const del = await w.req("DELETE", "/api/apex-partners/ap1", undefined, { who: "dev" });
  check("removed affiliate: only its notes and contacted marks go", w.d.one("SELECT COUNT(*) AS n FROM affiliate_notes").n === 1 && w.d.one("SELECT COUNT(*) AS n FROM affiliate_contacted").n === 0);
  check("removed affiliate: its session ends and its login rows go", del.status === 200 && (await me()).status === 401 && w.d.one("SELECT COUNT(*) AS n FROM affiliate_people").n === 0, del.text);
  const again = await w.req("POST", "/api/affiliates/partners/ap2/access", { phone: PHONE_A }, { who: "dev" });
  check("removed affiliate: the number can be invited again", again.status === 200, again.text);
}

// ---- the partner page ----
{
  const copies = ["partner.html", "www/partner.html", "ios/App/App/public/partner.html"];
  copies.forEach((f) => check("page: " + f + " exists", existsSync(new URL(f, root))));
  const page = readFileSync(new URL("partner.html", root), "utf8");
  check("page: talks only to the partner area routes", !/\/api\/(clients|affiliates\/|apex-partners|passkey-login|passkey-invite)/.test(page));
  check("page: keeps its own token, never the client or staff one", page.indexOf("apex_partner_token") !== -1 && page.indexOf('setItem("apex_client_token"') === -1);
  check("page: no browser pop ups", !/(^|[^A-Za-z0-9_.$])(window\.)?(confirm|alert|prompt)\(/m.test(page.replace(/^\s*\/\/.*$/gm, "")));
  check("page: names are drawn as text", page.indexOf("textContent") !== -1 && !/innerHTML\s*=\s*[^"']*\b(p|person|post)\.(name|caption)/.test(page));
  check("page: has Share on WhatsApp, Add to Apple Wallet and promo materials", /wa\.me/.test(page) && /Apple Wallet/.test(page) && /promos/.test(page));
  check("page: dates as MM/DD/YYYY", /slice\(5, 7\) \+ "\/" \+ .*slice\(8, 10\) \+ "\/" \+ .*slice\(0, 4\)/.test(page));
  check("page: no long dashes and never the word cost in what people read", !/[—–]/.test(page) && !/\bcost\b|\bcusto\b/i.test(page.replace(/<script[\s\S]*?<\/script>/g, "")));
  const blocks = page.match(/<script>([\s\S]*?)<\/script>/g) || [];
  let parsed = true;
  blocks.forEach((b) => { try { new Function(b.replace(/^<script>|<\/script>$/g, "")); } catch (e) { parsed = false; } });
  check("page: its script parses", blocks.length > 0 && parsed);
  // Runs the page's own lines that build a person's WhatsApp link.
  const line = (page.match(/var waBtn = pContactButton\("pri".*\);/) || [""])[0];
  const msg = page.slice(page.indexOf("function pMessage(p)"), page.indexOf("function pWhen(p)"));
  const href = (wa, en, p = { name: "Marcos Lima", business: "Lima Limpeza" }) => new Function("pContactButton", "ICON_WA", "wa", "p", "pIsEn", "pMe", msg + line + " return waBtn;")(
    (c, i, l, h) => h, "", wa, p, () => en, { share_pt: "Oi! Tudo bem? https://x/pt", share_en: "Hi! How are you? https://x/en" });
  const url = (text) => "https://wa.me/18135550100?text=" + encodeURIComponent(text);
  check("person: WhatsApp greets by first name with the link, in Portuguese", href("18135550100", false) === url("Oi, Marcos! Tudo bem? https://x/pt"));
  check("person: and in English", href("18135550100", true) === url("Hi Marcos! How are you? https://x/en"));
  check("person: a business with no contact name is not greeted by it", href("18135550100", true, { name: "Lima Limpeza", business: "" }) === url("Hi! How are you? https://x/en"));
  check("person: no number, no link", href("", true) === "");
}
