// The client Connect, Instagram only path (no Facebook Page): gating, config id only (never with scope), the two buttons, the callback
// with a system user token (fake Meta), the guards (Apex's own accounts, another business), client isolation, the one Apex accounts switch.
//   node scripts/test-social-client-instagram-only.mjs
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { Node } from "./social-page-harness.mjs";
import { t, finish, rows } from "./social-scheduler-test-kit.mjs";
import { makeClientEnv, connectClient, portal, portalDeps, CLIENT, CLIENT_B } from "./social-client-test-kit.mjs";
import { socialMetaCallback, APEX_OWN_ACCOUNT_IDS } from "../worker/social-connect.mjs";
import { clientInstagramConfigId, missingScopes, resolveToken, IG_ONLY_KIND } from "../worker/social-meta.mjs";
import { fakeMeta as meta, connectWhole } from "./social-client-meta-kit.mjs";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const flush = async () => { for (let i = 0; i < 12; i++) { await new Promise((r) => setImmediate(r)); } };
const APP_ID = "2636167286809966", APP_SECRET_C = "CLIENT-APP-SECRET-FAKE-11", FB_CONFIG = "1011142448441380", IG_CONFIG = "2276092846621322";
const ENV = { SOCIAL_CLIENT_META_APP_ID: APP_ID, SOCIAL_CLIENT_META_APP_SECRET: APP_SECRET_C, SOCIAL_CLIENT_META_LOGIN_CONFIG_ID: FB_CONFIG };
const ENV_IG = Object.assign({ SOCIAL_CLIENT_META_INSTAGRAM_LOGIN_CONFIG_ID: IG_CONFIG }, ENV);
const SYS_TOKEN = "SYSTEM-USER-TOKEN-FAKE-77", SYS_USER = "20000000000000002", IG_ID = "17841499999999901", IG_NAME = "lonelyigshop";
const IG_PERMS = ["instagram_basic", "instagram_content_publish", "instagram_manage_comments", "instagram_manage_insights", "instagram_manage_messages"];

// A fake Meta for the Instagram only login: the code gives a system user token (no long lived exchange); it can say who it is,
// its permissions, and the Instagram accounts assigned to it. `ig` is the list it answers with.
function igMeta(env, ig) {
    const p = meta(env, { id: APP_ID, secret: APP_SECRET_C });
    const inner = p.deps.fetch;
    const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: () => null } });
    p.sysPaths = []; p.exchange = 0;
    p.deps.fetch = async (url, init) => {
        const u = new URL(url); const path = u.pathname.replace(/^\/v\d+\.\d+/, "");
        if (path === "/oauth/access_token") {
            const params = Object.fromEntries(new URLSearchParams(init.body));
            if (params.grant_type === "fb_exchange_token") { p.exchange++; }
            if (params.code === "IGCODE" && params.client_secret === APP_SECRET_C) { p.tokenCalls.push({ client_id: params.client_id, secretOk: true, inUrl: u.search.length > 1 }); return reply({ access_token: SYS_TOKEN }); }
        }
        const auth = init && init.headers && init.headers.Authorization;
        if (auth === "Bearer " + SYS_TOKEN) {
            p.sysPaths.push((init.method || "GET") + " " + path);
            if (path === "/me") { return reply({ id: SYS_USER }); }
            if (path === "/me/permissions") { return reply({ data: IG_PERMS.map((x) => ({ permission: x, status: "granted" })) }); }
            if (path === "/me/assigned_instagram_accounts") { return reply({ data: ig }); }
            return reply({ error: { code: 100, message: "not for this token" } }, 400);
        }
        return await inner(url, init);
    };
    return p;
}
async function igConnect(env, p, o) {
    const who = (o && o.who) || "client:test";
    const s = await portal(env, p, who, "POST", "/api/portal/social/connect/start", { body: { kind: "instagram" }, deps: CB });
    if (s.status !== 200) { return { start: s }; }
    const state = new URL(s.json.url).searchParams.get("state");
    const cb = await socialMetaCallback(new Request("https://apex-api.farfromtimnah.workers.dev/api/social/meta/callback?" + new URLSearchParams({ code: "IGCODE", state }).toString()), env, portalDeps(env, p));
    const pending = new URL(cb.headers.get("Location")).searchParams.get("social_connect");
    const pages = await portal(env, p, who, "GET", "/api/portal/social/connect/pages", { query: { pending }, deps: CB });
    const pick = pages.json && pages.json.pages && pages.json.pages[0] ? await portal(env, p, who, "POST", "/api/portal/social/connect/pick", { body: { pending, page: pages.json.pages[0].id }, deps: CB }) : null;
    return { start: s, url: new URL(s.json.url), cb, pending, pages, pick };
}
const CB = { clientBusinesses: [CLIENT, CLIENT_B] };
const IGS = [{ id: IG_ID, username: IG_NAME }];
const mine = (env, biz) => rows(env, "SELECT network, account_id, page_id, token_kind, webhook_subscribed, state, sealed_token, handle FROM social_connection WHERE business_id = '" + biz + "'");

// ============ gating =============================================================================================
{
    t("no setting: no Instagram config id", clientInstagramConfigId(ENV), "");
    t("the setting set: its digits", clientInstagramConfigId(ENV_IG), IG_CONFIG);
    t("the setting without the client app (old mode): ignored", clientInstagramConfigId({ SOCIAL_CLIENT_META_INSTAGRAM_LOGIN_CONFIG_ID: IG_CONFIG }), "");
    t("not digits: ignored", clientInstagramConfigId(Object.assign({ SOCIAL_CLIENT_META_INSTAGRAM_LOGIN_CONFIG_ID: "12ab" }, ENV)), "");
    const env = makeClientEnv(ENV); const p = igMeta(env, IGS);
    const st = await portal(env, p, "client:test", "GET", "/api/portal/social/connect/state");
    const s = await portal(env, p, "client:test", "POST", "/api/portal/social/connect/start", { body: { kind: "instagram" } });
    t("setting unset: the state does not offer the Instagram login, start instagram answers Not available yet, nothing went to Meta", [st.json.instagram_login_available, s.status, s.json.available, p.calls.length + p.tokenCalls.length], [false, 503, false, 0]);
    const f = await portal(env, p, "client:test", "POST", "/api/portal/social/connect/start", { body: {} });
    const u = new URL(f.json.url);
    t("setting unset: the Facebook start is exactly as today (its config id, no scope, no override)", [f.status, u.searchParams.get("config_id"), u.searchParams.get("scope"), u.searchParams.get("override_default_response_type")], [200, FB_CONFIG, null, null]);
    const bad = await portal(env, p, "client:test", "POST", "/api/portal/social/connect/start", { body: { kind: "other" } });
    t("an unknown kind is refused", bad.status, 400);
}

// ============ the whole Instagram only connect ======================================================================
{
    const env = makeClientEnv(ENV_IG); const p = igMeta(env, IGS);
    const st = await portal(env, p, "client:test", "GET", "/api/portal/social/connect/state");
    t("setting set: the state offers the Instagram login", st.json.instagram_login_available, true);
    const r = await igConnect(env, p);
    const q = r.url.searchParams;
    t("Instagram start: the client app id and the Instagram config id, NEVER a scope, code response type override on", [q.get("client_id"), q.get("config_id"), q.get("scope"), q.get("override_default_response_type"), q.get("response_type")], [APP_ID, IG_CONFIG, null, "true", "code"]);
    const f = await portal(env, p, "client:test", "POST", "/api/portal/social/connect/start", { body: {} });
    const fq = new URL(f.json.url).searchParams;
    t("Facebook start with both set: the Facebook config id, no scope, no override, never the Instagram id", [fq.get("config_id"), fq.get("scope"), fq.get("override_default_response_type"), f.json.url.includes(IG_CONFIG)], [FB_CONFIG, null, null, false]);
    const pg = r.pages.json.pages;
    t("the picker lists the granted Instagram account, marked Instagram only, no token", [pg.length, pg[0].instagram, pg[0].instagram_only, pg[0].instagram_handle, JSON.stringify(r.pages.json).includes(SYS_TOKEN)], [1, true, true, IG_NAME, false]);
    t("no long lived exchange for a system user token", p.exchange, 0);
    t("the code exchange used the client app, secret in the body only", [p.tokenCalls.length > 0, p.tokenCalls.every((c) => c.client_id === APP_ID && c.secretOk && !c.inUrl)], [true, true]);
    t("the pick connected it; no Page was subscribed or listed", [r.pick.status, r.pick.json.connected, r.pick.json.instagram_only, r.pick.json.webhook_subscribed, p.graph.filter((g) => /subscribed_apps/.test(g.path)).length, p.sysPaths.filter((x) => /subscribed_apps|\/accounts$/.test(x)).length], [200, true, true, false, 0, 0]);
    t("only the features that work with no Page (numbers, posting) are listed, both on", [r.pick.json.features.map((x) => x.key), r.pick.json.features.every((x) => x.on)], [["numbers", "publish_instagram"], true]);
    const row = mine(env, CLIENT);
    t("stored: one Instagram row, no Page id, token kind system user, not subscribed, connected", [row.length, row[0].network, row[0].account_id, row[0].page_id, row[0].token_kind, row[0].webhook_subscribed, row[0].state, !!row[0].sealed_token], [1, "instagram", IG_ID, null, IG_ONLY_KIND, 0, "connected", true]);
    t("the stored token is sealed, never the plain token", row[0].sealed_token === SYS_TOKEN, false);
    const state = await portal(env, p, "client:test", "GET", "/api/portal/social/connect/state");
    t("state: connected, Instagram only, the account named, no token anywhere", [state.json.connected, state.json.instagram_only, state.json.accounts.map((a) => a.network + ":" + a.handle), JSON.stringify(state.json).includes(SYS_TOKEN)], [true, true, ["instagram:" + IG_NAME], false]);
    const conn = rows(env, "SELECT * FROM social_connection WHERE business_id = '" + CLIENT + "'")[0];
    t("scope check: an Instagram only row misses nothing for publish, inbox, read", ["publish", "inbox", "read"].map((x) => missingScopes(conn, x)), [[], [], []]);
    t("scope check: the same row as a Page row would miss pages_ permissions", missingScopes(Object.assign({}, conn, { token_kind: "page" }), "inbox").length > 0, true);
    const rt = await resolveToken(env, conn, "publish", portalDeps(env, p));
    t("publish can open its token with no Page", rt.ok, true);
    // isolation
    const b = await portal(env, p, "client:b", "GET", "/api/portal/social/connect/state", { deps: CB });
    t("another client business sees nothing of it", [b.json.connected, b.json.accounts.length], [false, 0]);
    const bp = await portal(env, p, "client:b", "GET", "/api/portal/social/connect/pages", { query: { pending: r.pending }, deps: CB });
    t("another business cannot read this connect", bp.status, 410);
    const wrong = await portal(env, p, "client:b", "POST", "/api/portal/social/connect/pick", { body: { pending: r.pending, page: pg[0].id }, deps: CB });
    t("another business cannot pick it", wrong.status, 410);
    const r2 = await igConnect(env, p, { who: "client:b" });
    t("the same Instagram account cannot be taken by a second business", r2.pick.status, 409);
    t("the second business holds nothing", mine(env, CLIENT_B).length, 0);
    const d = await portal(env, p, "client:test", "POST", "/api/portal/social/connect/disconnect", { body: { confirm: true } });
    t("Disconnect erases the Instagram only row", [d.status, mine(env, CLIENT).length], [200, 0]);
}
{   // a Facebook Page already connected: Disconnect first
    const env = makeClientEnv(ENV_IG); const p = igMeta(env, IGS);
    connectClient(env, CLIENT);
    const r = await igConnect(env, p);
    t("a business with a connected Facebook Page cannot add an Instagram only account on top", r.pick && r.pick.status, 409);
}

// ============ the guards (unchanged rules, Instagram only path included) ===========================================
const OWN_IG = APEX_OWN_ACCOUNT_IDS[2];
{
    const env = makeClientEnv(ENV_IG); const p = igMeta(env, [{ id: OWN_IG, username: "apexbusinesssystem" }]);
    const r = await igConnect(env, p);
    // GUARD WINDOW (filming commit): the revert of that commit restores: refused on the Instagram only path, nothing stored, [409, 0].
    t("GUARD WINDOW OPEN: Apex's own Instagram account is taken on the Instagram only path, one row stored", [r.pick.status, mine(env, CLIENT).length], [200, 1]);
    const env2 = makeClientEnv(ENV_IG);
    env2.raw.prepare("INSERT INTO social_connection (id, business_id, network, account_key, language, name, handle, account_id, state) VALUES ('other-ig', ?, 'instagram', 'main', 'en', 'Other', 'x', '17841422222222222', 'connected')").run(CLIENT_B);
    t("an account held by another business is refused on the Instagram only path", (await igConnect(env2, igMeta(env2, [{ id: "17841422222222222", username: "x" }]))).pick.status, 409);
}

// ============ the page: the two buttons, both languages ============================================================
function page(lang, server, o) {
    const x = o || {};
    const doc = { listeners: {} };
    class N extends Node { replaceChildren() { this.textContent = ""; } }
    doc.body = new N("body", doc); doc.body.classList.add(lang === "pt" ? "lang-pt" : "lang-en");
    doc.documentElement = new N("html", doc);
    doc.createElement = (tag) => new N(tag, doc);
    doc.createTextNode = (text) => { const n = new N("#text", doc); n._text = String(text); return n; };
    const box = new N("div", doc); box.id = "socialConnect"; box.hidden = true; doc.body.appendChild(box);
    const grid = new N("div", doc); grid.id = "socialGrid"; doc.body.appendChild(grid);
    const loading = new N("div", doc); loading.classList.add("empty-state"); const ltxt = new N("span", doc); ltxt.textContent = "Loading..."; loading.appendChild(ltxt); grid.appendChild(loading);
    doc.getElementById = (id) => (id === "socialConnect" ? box : id === "socialGrid" ? grid : null);
    doc.addEventListener = (k, f) => { (doc.listeners[k] = doc.listeners[k] || []).push(f); };
    doc.dispatchEvent = (ev) => { (doc.listeners[ev.type] || []).forEach((f) => f(ev)); };
    const calls = [], top = { location: { href: "" } };
    const win = { sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { search: "?portal=1&lang=" + lang, origin: "https://apex.resonateai.online" }, localStorage: { getItem: (k) => (k === "apex_client_token" ? "portal-session" : k === "apex_client_id" ? "biz-1" : k === "apex_social_which_biz-1" && x.which ? JSON.stringify(x.which) : null), setItem() {} }, addEventListener() {}, top, apexIsNative: x.native ? () => true : undefined };
    const fetch = async (url, init) => {
        const u = new URL(url); const call = { path: u.pathname.replace("/api/portal/social", ""), method: (init && init.method) || "GET", body: init && init.body }; calls.push(call);
        const r = server(call) || { status: 404, body: {} };
        return { ok: r.status < 400, status: r.status, json: async () => r.body };
    };
    class CustomEvent { constructor(type) { this.type = type; } }
    const ctx = vm.createContext({ window: win, document: doc, fetch, CustomEvent, Promise, JSON, String, Number, encodeURIComponent, RegExp, Error, Object, Array, Date, console: { log() {}, error() {} } });
    vm.runInContext(read("social-client-mode.js"), ctx);
    const buttons = () => grid.all().filter((n) => n.tagName === "BUTTON").map((n) => n.textContent);
    return { mode: win.SocialMode, grid, box, calls, top, buttons, boot: async () => { win.SocialMode.boot(); await flush(); }, click: async (label) => { const b = grid.all().find((n) => n.tagName === "BUTTON" && n.textContent === label); (b.listeners.click || []).forEach((f) => f({})); await flush(); } };
}
const META = (o) => ({ status: 200, body: Object.assign({ available: true, connected: false, accounts: [], features: [] }, o || {}) });
const YT = (o) => ({ status: 200, body: Object.assign({ available: true, connected: false, channel: null, features: [] }, o || {}) });
const serverOf = (meta_, yt, more) => (c) => (more && more(c)) || (c.path === "/connect/state" ? meta_ : c.path === "/youtube/state" ? yt : null);
const START = (c) => (c.path === "/connect/start" ? { status: 200, body: { url: "https://www.facebook.com/dialog/oauth?x=1" } } : null);
// The screen asks "Which social media do you have?" first; the answers here are saved ones (every combination by hand is in test-social-which-do-you-have.mjs).
for (const [lang, w] of [["en", { one: "Connect Facebook", both: "Connect Facebook and Instagram", ig: "Connect Instagram only", igNote: "You sign in with your Meta business account.", calm: "This route is for posting and social numbers. It does not bring messages or comments.", old: "How do you want to connect?", no: "Not available yet." }], ["pt", { one: "Conectar o Facebook", both: "Conectar Facebook e Instagram", ig: "Conectar só o Instagram", igNote: "Você entra com a sua conta empresarial da Meta.", calm: "Este caminho serve para publicar e para os números das redes sociais. Ele não traz as mensagens nem os comentários.", old: "Como você quer conectar?", no: "Ainda não disponível." }]]) {
    const FB = { fb: true }, IG = { ig: true }, BOTH = { fb: true, ig: true };
    const fbOnly = page(lang, serverOf(META(), YT(), START), { which: FB }); await fbOnly.boot();
    t(lang + ": Facebook checked: the Connect Facebook button, no Instagram only button, no old question", [fbOnly.buttons().includes(w.one), fbOnly.buttons().includes(w.ig), fbOnly.grid.textContent.includes(w.old)], [true, false, false]);
    const both = page(lang, serverOf(META({ instagram_login_available: true }), YT(), START), { which: BOTH }); await both.boot();
    t(lang + ": Facebook and Instagram checked: one combined button (the Instagram account linked to the Page comes with it), not the Instagram only button", [both.buttons().includes(w.both), both.buttons().includes(w.ig), both.grid.textContent.includes(w.igNote)], [true, false, false]);
    const ig = page(lang, serverOf(META({ instagram_login_available: true }), YT(), START), { which: IG }); await ig.boot();
    t(lang + ": Instagram only checked with its setting: the button, the honest sign in line and the calm note", [ig.buttons().includes(w.ig), ig.grid.textContent.includes(w.igNote), ig.grid.textContent.includes(w.calm)], [true, true, true]);
    await ig.click(w.ig);
    const st = ig.calls.filter((c) => c.path === "/connect/start");
    t(lang + ": Instagram only button starts with kind instagram and sends the window to Meta", [st.length, JSON.parse(st[0].body).kind, ig.top.location.href], [1, "instagram", "https://www.facebook.com/dialog/oauth?x=1"]);
    const igOff = page(lang, serverOf(META(), YT(), START), { which: IG }); await igOff.boot();
    t(lang + ": Instagram only checked WITHOUT its setting: no Instagram only button ever, and it says Not available yet", [igOff.buttons().filter((b) => /^(Connect|Conectar) /.test(b)), igOff.grid.textContent.includes(w.no)], [[], true]);
    const f2 = page(lang, serverOf(META({ instagram_login_available: true }), YT(), START), { which: FB }); await f2.boot();
    await f2.click(w.one);
    t(lang + ": the Facebook button starts with no kind", JSON.parse(f2.calls.filter((c) => c.path === "/connect/start")[0].body), {});
}

finish();
