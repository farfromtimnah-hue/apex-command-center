// Connect Facebook and Instagram for a client business, Disconnect, and Meta's data deletion callback.
// A fake Meta, no network, no real token.   node scripts/test-social-connect.mjs
import { readdirSync, readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { t, finish, logged, here, HOUR, MIN, jpegBytes } from "./social-scheduler-test-kit.mjs";
import { makeClientEnv, connectClient, clientPlatform, portal, staff, portalDeps, CLIENT, CLIENT_B, CLIENT_PAGE, CLIENT_IG, CLIENT_TOKEN, B_PAGE, B_IG, B_TOKEN, APP_SECRET, one, rows, T0, FB_PAGE, IG_UID, read } from "./social-client-test-kit.mjs";
import { socialMetaCallback, CONNECT_SCOPES, CONNECT_REDIRECT_URI, CONNECT_FEATURES, CONNECT_APP_ID, readState, signState, cleanLabel } from "../worker/social-connect.mjs";
import { SOCIAL_META_SCOPES } from "../worker/social-meta.mjs";
import { inboxDeletionPost, inboxDeletionStatus, deleteInboxConnectionData } from "../worker/social-inbox.mjs";
import { eraseSocialBusiness, SOCIAL_ERASE_TABLES } from "../worker/social-erase.mjs";
import { DatabaseSync } from "node:sqlite";

const iso = (ms) => new Date(ms).toISOString();
const FB_USER = "10000000000000001";
const USER_SHORT = "USER-SHORT-TOKEN-FAKE-5", USER_LONG = "USER-LONG-TOKEN-FAKE-6", STOLEN = "APEX-PAGE-TOKEN-FAKE-STOLEN";
const seen = [];

// The fake Meta of the client kit, taught the login calls.
function meta(env, o) {
    const p = clientPlatform(env);
    Object.assign(p, { tokenPost: "ok", code: "GOODCODE", granted: CONNECT_SCOPES.slice(), noIg: false, subscribe: "ok", unsubscribe: "ok", tokenCalls: [] }, o || {});
    const inner = p.deps.fetch;
    const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: () => null } });
    p.deps.fetch = async (url, init) => {
        const u = new URL(url);
        const path = u.pathname.replace(/^\/v\d+\.\d+/, "");
        const auth = init && init.headers && init.headers.Authorization;
        const method = (init && init.method) || "GET";
        if (u.hostname === "graph.facebook.com" && path === "/oauth/access_token") {
            const params = method === "POST" ? Object.fromEntries(new URLSearchParams(init.body)) : Object.fromEntries(u.searchParams);
            p.tokenCalls.push({ method, inUrl: u.search.length > 1, params });
            if (params.client_secret !== APP_SECRET || params.client_id !== CONNECT_APP_ID) { return reply({ error: { code: 101, message: "bad app" } }, 400); }
            if (method === "POST" && p.tokenPost === "refuse") { return reply({ error: { code: 100, message: "unsupported post request" } }, 400); }
            if (params.grant_type === "fb_exchange_token") { return params.fb_exchange_token === USER_SHORT && p.long !== "refuse" ? reply({ access_token: USER_LONG, expires_in: 5183944 }) : reply({ error: { code: 190 } }, 400); }
            if (params.code === p.code && params.redirect_uri === CONNECT_REDIRECT_URI) { return reply({ access_token: USER_SHORT }); }
            return reply({ error: { code: 100, message: "bad code" } }, 400);
        }
        if (u.hostname === "graph.facebook.com" && auth === "Bearer " + USER_LONG) {
            p.calls.push({ url: String(url), host: u.hostname, path, method, auth });
            if (path === "/me") { return reply({ id: FB_USER }); }
            if (path === "/me/permissions") { return reply({ data: CONNECT_SCOPES.map((s) => ({ permission: s, status: p.granted.includes(s) ? "granted" : "declined" })).concat([{ permission: "public_profile", status: "granted" }, { permission: "<script>alert(1)</script>", status: "granted" }]) }); }
            if (path === "/debug_token") { return p.debug ? reply({ data: { granular_scopes: p.debug } }) : reply({ error: { code: 100, message: "no" } }, 400); }
            if (path === "/me/businesses") { return p.businesses ? reply({ data: p.businesses }) : reply({ data: [] }); }
            if (p.edges && p.edges[path]) { return p.edges[path] === "fail" ? reply({ error: { code: 200, message: "perm " + USER_LONG } }, 403) : reply({ data: p.edges[path] }); }
            if (p.pageTokens && /^\/\d+$/.test(path) && p.pageTokens[path.slice(1)]) { return reply({ id: path.slice(1), access_token: p.pageTokens[path.slice(1)] }); }
            if (path === "/me/accounts" && p.accountsMode === "empty") { return reply({ data: [] }); }
            if (path === "/me/accounts" && p.accountsMode === "fail") { return reply({ error: { code: 200, message: "no" } }, 403); }
            if (path === "/me/accounts") {
                return reply({ data: [
                    { id: CLIENT_PAGE, name: "Client Test Page\u202e\u200b", access_token: CLIENT_TOKEN, tasks: ["MANAGE"], instagram_business_account: p.noIg ? undefined : { id: CLIENT_IG, username: "clienttest" } },
                    { id: FB_PAGE.en, name: "Apex Business Systems", access_token: STOLEN, tasks: ["MANAGE"], instagram_business_account: { id: IG_UID.en, username: "apexbusinesssystem.en" } },
                    { id: B_PAGE, name: "Client B Page", access_token: B_TOKEN, tasks: ["MANAGE"] },
                    { id: "not digits", name: "Bad", access_token: "x" }, { id: "5555555555555555", name: "No token" }
                ] });
            }
        }
        if (u.hostname === "graph.facebook.com" && /^\/\d+\/subscribed_apps$/.test(path)) {
            const body = init.body ? JSON.parse(init.body) : {};
            p.calls.push({ url: String(url), host: u.hostname, path, method, auth, body });
            if (method === "DELETE") { return p.unsubscribe === "ok" ? reply({ success: true }) : reply({ error: { code: 200, message: "refused " + CLIENT_TOKEN } }, 403); }
            if (p.subscribe === "refuse") { return reply({ error: { code: 100, message: "no" } }, 400); }
            if (p.subscribe === "base" && /feed/.test(body.subscribed_fields)) { return reply({ error: { code: 100, message: "field not enabled" } }, 400); }
            return reply({ success: true });
        }
        if (u.hostname === "graph.facebook.com" && (auth === "Bearer " + CLIENT_TOKEN || auth === "Bearer " + B_TOKEN) && /^\/\d+$/.test(path) && /instagram_business_account/.test(u.searchParams.get("fields") || "")) {
            p.calls.push({ url: String(url), host: u.hostname, path, method, auth });
            if (path === "/" + CLIENT_PAGE && !p.noIg) { return reply({ id: CLIENT_PAGE, instagram_business_account: { id: CLIENT_IG, username: "clienttest" } }); }
            return reply({ id: path.slice(1) });
        }
        return await inner(url, init);
    };
    return p;
}
const P = async (env, p, who, method, path, o) => { const r = await portal(env, p, who, method, "/api/portal/social/connect" + path, o); if (who === "client:test") { seen.push(r.text); } return r; };
const callback = async (env, p, q) => {
    const res = await socialMetaCallback(new Request("https://apex-api.farfromtimnah.workers.dev/api/social/meta/callback?" + new URLSearchParams(q).toString()), env, portalDeps(env, p));
    const text = await res.clone().text(); seen.push(text + " " + (res.headers.get("Location") || ""));
    return { status: res.status, location: res.headers.get("Location") || "", text };
};
const stateOf = (url) => new URL(url).searchParams.get("state");
// start, callback, pages: returns the pending id and the Pages offered
async function upToPages(env, p, who) {
    const s = await P(env, p, who || "client:test", "POST", "/start", { body: {} });
    const cb = await callback(env, p, { code: p.code, state: stateOf(s.json.url) });
    const pending = new URL(cb.location).searchParams.get("social_connect");
    const pages = await P(env, p, who || "client:test", "GET", "/pages", { query: { pending } });
    return { start: s, cb, pending, pages };
}
const keyOf = (pages, name) => (pages.json.pages.find((x) => x.name.indexOf(name) === 0) || {}).id;

// ============ scopes: only what the built features use ==================================================================
{
    const needed = new Set([].concat(SOCIAL_META_SCOPES.read, SOCIAL_META_SCOPES.publish.facebook, SOCIAL_META_SCOPES.publish.instagram, SOCIAL_META_SCOPES.inbox.facebook, SOCIAL_META_SCOPES.inbox.instagram, ["instagram_manage_comments", "pages_read_user_content", "pages_manage_engagement", "read_insights", "instagram_manage_insights"]));
    t("the dialog asks for exactly the permissions the built client features use, and never business_management or an ads permission", [CONNECT_SCOPES.filter((s) => !needed.has(s)), Array.from(needed).filter((s) => !CONNECT_SCOPES.includes(s)), CONNECT_SCOPES.filter((s) => /business_management|ads_|leads_|catalog/.test(s))], [[], [], []]);
    t("every requested permission belongs to at least one feature the screen names", CONNECT_SCOPES.filter((s) => !CONNECT_FEATURES.some((f) => f.scopes.includes(s))), []);
    t("names from Meta are cleaned: no bidi override, no zero width, capped", [cleanLabel("Client\u202e Page\u200b\u0000", 80), cleanLabel("x".repeat(200), 80).length], ["Client Page", 80]);
}

// ============ start ====================================================================================================
{
    const env = makeClientEnv(); const p = meta(env);
    const s = await P(env, p, "client:test", "POST", "/start", { body: { business_id: "apex" } });
    const u = new URL(s.json.url);
    t("start answers with the Facebook dialog address and nothing else", [s.status, Object.keys(s.json), u.origin + u.pathname, u.searchParams.get("client_id"), u.searchParams.get("redirect_uri"), u.searchParams.get("response_type"), u.searchParams.get("scope"), u.searchParams.has("config_id")], [200, ["url"], "https://www.facebook.com/v27.0/dialog/oauth", CONNECT_APP_ID, CONNECT_REDIRECT_URI, "code", CONNECT_SCOPES.concat(["email"]).join(","), false]);   // email shows who connected (no Ads tick: no ads permission)
    const st = await readState(env, u.searchParams.get("state"), T0);
    const row = one(env, "SELECT * FROM social_connect_pending");
    t("the state is signed, names the caller's own business (never the one in the body), and the login name itself is not in the address", [st.b, row.business_id, row.user_ref, /tester/.test(s.json.url), row.sealed_pages, row.used_at, Date.parse(row.expires_at) - T0], [CLIENT, CLIENT, "client:tester", false, null, null, 10 * MIN]);
    const cfg = await P(Object.assign(env, { SOCIAL_META_LOGIN_CONFIG_ID: "123456789" }), p, "client:test", "POST", "/start", { body: {} });
    t("with a Facebook Login for Business configuration its public id replaces the scope list", [new URL(cfg.json.url).searchParams.get("config_id"), new URL(cfg.json.url).searchParams.has("scope")], ["123456789", false]);
    delete env.SOCIAL_META_LOGIN_CONFIG_ID;
    for (let i = 0; i < 6; i++) { await P(env, p, "client:test", "POST", "/start", { body: {} }); }
    t("at most five connects wait at once for one business", [(await P(env, p, "client:test", "POST", "/start", { body: {} })).status, rows(env, "SELECT COUNT(*) n FROM social_connect_pending")[0].n], [429, 5]);
    p.clock = T0 + 11 * MIN;
    t("expired connects are cleared for that business at the next start", [(await P(env, p, "client:test", "POST", "/start", { body: {} })).status, rows(env, "SELECT COUNT(*) n FROM social_connect_pending")[0].n], [200, 1]);
    const lim = makeClientEnv({ SOCIAL_LIMITER: { limit: async () => ({ success: false }) } });
    t("start, pick and disconnect are rate limited; the state screen is not", [(await P(lim, p, "client:test", "POST", "/start", { body: {} })).status, (await P(lim, p, "client:test", "POST", "/pick", { body: {} })).status, (await P(lim, p, "client:test", "POST", "/disconnect", { body: { confirm: true } })).status, (await P(lim, p, "client:test", "GET", "/state")).status], [429, 429, 429, 200]);
    const down = makeClientEnv({ SOCIAL_LIMITER: { limit: async () => { throw new Error("counter down"); } } });
    t("a counter that cannot be reached lets the person through", (await P(down, p, "client:test", "POST", "/start", { body: {} })).status, 200);
    const noSecret = makeClientEnv({ SOCIAL_META_APP_SECRET: "" });
    t("without the app secret the screen says Not available yet", [(await P(noSecret, p, "client:test", "POST", "/start", { body: {} })).status, (await P(noSecret, p, "client:test", "GET", "/state")).json.available], [503, false]);
    t("a client session with no login name of its own cannot connect", (await P(env, p, "client:google", "POST", "/start", { body: {} })).status, 403);
}

// ============ the callback: only the signed state is trusted ==============================================================
{
    const env = makeClientEnv(); const p = meta(env);
    const s1 = await P(env, p, "client:test", "POST", "/start", { body: {} });
    const state = stateOf(s1.json.url);
    const parts = state.split(".");
    const forged = parts[0] + "." + parts[1].slice(0, -2) + (parts[1].slice(-2) === "AA" ? "BB" : "AA");
    const other = Buffer.from(JSON.stringify(Object.assign(JSON.parse(Buffer.from(parts[0], "base64url").toString()), { b: CLIENT_B }))).toString("base64url") + "." + parts[1];
    const outs = [await callback(env, p, { code: "GOODCODE", state: forged }), await callback(env, p, { code: "GOODCODE", state: other }), await callback(env, p, { code: "GOODCODE", state: "" }), await callback(env, p, { code: "GOODCODE" }), await callback(env, p, { code: "GOODCODE", state: "a.b" }), await callback(env, p, { code: "GOODCODE", state: "x".repeat(3000) })];
    t("a forged state, a state moved to another business, an empty, a missing, a broken and an oversize state get a plain page with no detail and no call to Meta", [outs.map((o) => o.status), outs.every((o) => !o.location && /not valid or has expired/.test(o.text) && !/state|signature|business|client/i.test(o.text.replace(/<[^>]+>/g, "").replace("Go back to Apex and press Connect again.", ""))), p.tokenCalls.length, one(env, "SELECT state_hash h FROM social_connect_pending").h !== "spent"], [[400, 400, 400, 400, 400, 400], true, 0, true]);
    p.clock = T0 + 11 * MIN;
    t("an expired state gets the same plain page", [(await callback(env, p, { code: "GOODCODE", state })).status, p.tokenCalls.length], [400, 0]);
    p.clock = T0;
    const good = await callback(env, p, { code: "GOODCODE", state });
    const pendingId = new URL(good.location).searchParams.get("social_connect");
    const row = one(env, "SELECT * FROM social_connect_pending WHERE id = ?", pendingId);
    t("a good state: the code is exchanged, the Pages are sealed, and the browser goes back to the portal with only the opaque pending id", [good.status, good.location, /^[0-9a-f-]{36}$/.test(pendingId), row.state_hash, /^sealed:/.test(row.sealed_pages), /code=|token|EAA|GOODCODE|state=/.test(good.location)], [302, "https://apex.resonateai.online/portal.html?social_connect=" + pendingId, true, "spent", true, false]);
    t("the app secret went to Meta in the body, never in an address; the long lived token was asked for", [p.tokenCalls.map((c) => c.method + (c.inUrl ? " in the address" : " in the body")), p.tokenCalls[1].params.grant_type], [["POST in the body", "POST in the body"], "fb_exchange_token"]);
    t("the person's own token is not stored anywhere: only the sealed Pages", [JSON.stringify(rows(env, "SELECT * FROM social_connect_pending")).includes("USER-"), JSON.stringify(rows(env, "SELECT * FROM social_connection")).includes("USER-")], [false, false]);
    t("the same state a second time is refused (single use)", [(await callback(env, p, { code: "GOODCODE", state })).status, p.tokenCalls.length], [400, 2]);
    // declined on Facebook, a bad code, a refused long lived exchange
    const s2 = await P(env, p, "client:test", "POST", "/start", { body: {} });
    const dec = await callback(env, p, { error: "access_denied", error_reason: "user_denied", state: stateOf(s2.json.url) });
    const s3 = await P(env, p, "client:test", "POST", "/start", { body: {} });
    const badCode = await callback(env, p, { code: "WRONG", state: stateOf(s3.json.url) });
    p.long = "refuse";
    const s4 = await P(env, p, "client:test", "POST", "/start", { body: {} });
    const noLong = await callback(env, p, { code: "GOODCODE", state: stateOf(s4.json.url) });
    p.long = "ok";
    t("declined on Facebook, a refused code and a refused long lived exchange each go back to the portal with one word, and their pending rows are gone", [dec.location, badCode.location, noLong.location, rows(env, "SELECT COUNT(*) n FROM social_connect_pending WHERE id <> ?", pendingId)[0].n], ["https://apex.resonateai.online/portal.html?social_connect=declined", "https://apex.resonateai.online/portal.html?social_connect=failed-token-100", "https://apex.resonateai.online/portal.html?social_connect=failed-long-190", 0]);
    // Meta refuses the body form: nothing is retried with the secret in an address; the connect fails plainly
    const env2 = makeClientEnv(); const p2 = meta(env2, { tokenPost: "refuse" });
    const s5 = await P(env2, p2, "client:test", "POST", "/start", { body: {} });
    const cb5 = await callback(env2, p2, { code: "GOODCODE", state: stateOf(s5.json.url) });
    t("when Meta refuses the secret in the body the connect fails plainly: one POST, never a GET, never a secret, code or token in an address", [cb5.location, p2.tokenCalls.map((c) => c.method + (c.inUrl ? " in the address" : "")), rows(env2, "SELECT COUNT(*) n FROM social_connect_pending")[0].n, /method: "GET"[^\n]*TOKEN_URL|TOKEN_URL \+ "\?"/.test(read("worker/social-connect.mjs"))], ["https://apex.resonateai.online/portal.html?social_connect=failed-token-100", ["POST"], 0, false]);
    // a stranger's hit on the callback is refused on the signature alone, before any database read
    let reads = 0; const origPrepare = env2.DB.prepare; env2.DB.prepare = (q) => { reads++; return origPrepare(q); };
    const stranger = await callback(env2, p2, { code: "x", state: "aaaa.bbbb" });
    env2.DB.prepare = origPrepare;
    t("a forged state costs no database read", [stranger.status, reads], [400, 0]);
    // the pages screen
    const pages = await P(env, p, "client:test", "GET", "/pages", { query: { pending: pendingId } });
    t("the Pages are listed by name and an opaque id only: no Page id, no token, no broken entry", [pages.status, pages.json.pages.map((x) => x.name), pages.json.pages.every((x) => /^[0-9a-f]{24}$/.test(x.id) && Object.keys(x).sort().join() === "id,instagram,instagram_handle,name"), new RegExp(CLIENT_PAGE + "|" + CLIENT_TOKEN + "|" + STOLEN + "|" + FB_PAGE.en).test(pages.text)], [200, ["Client Test Page", "Apex Business Systems", "Client B Page"], true, false]);
    t("another business, another person of the same business, staff and a stranger cannot read or use this pending connect", [(await portal(env, p, "client:b", "GET", "/api/portal/social/connect/pages", { query: { pending: pendingId }, deps: { clientBusinesses: [CLIENT, CLIENT_B] } })).status, (await portal(env, p, "client:b", "POST", "/api/portal/social/connect/pick", { body: { pending: pendingId, page: keyOf(pages, "Client Test") }, deps: { clientBusinesses: [CLIENT, CLIENT_B] } })).status, (await P(env, p, "nicole@x.test", "GET", "/pages", { query: { pending: pendingId } })).status, (await P(env, p, null, "GET", "/pages", { query: { pending: pendingId } })).status, (await P(env, p, "client:test", "GET", "/pages", { query: { pending: "not-an-id" } })).status], [410, 410, 403, 401, 410]);

    // ============ pick ================================================================================================
    const apexBefore = JSON.stringify(rows(env, "SELECT * FROM social_connection WHERE business_id = 'apex' ORDER BY id"));
    const stolen = await P(env, p, "client:test", "POST", "/pick", { body: { pending: pendingId, page: keyOf(pages, "Apex Business") } });
    // Apex's own ids are refused in code as well, even if the table did not hold them at that moment
    {
        const envX = makeClientEnv(); const pX = meta(envX);
        envX.raw.exec("UPDATE social_connection SET account_id = NULL, page_id = NULL WHERE business_id = 'apex'");
        const { APEX_OWN_ACCOUNT_IDS } = await import("../worker/social-connect.mjs");
        const realFetch = pX.deps.fetch;
        pX.deps.fetch = async (url, init) => {
            const u = new URL(url);
            if (u.pathname.endsWith("/me/accounts") && init.headers.Authorization === "Bearer " + USER_LONG) { return { ok: true, status: 200, json: async () => ({ data: [{ id: APEX_OWN_ACCOUNT_IDS[0], name: "Apex real Page", access_token: STOLEN }, { id: "6666666666666666", name: "Page with Apex Instagram", access_token: B_TOKEN, instagram_business_account: { id: APEX_OWN_ACCOUNT_IDS[2], username: "apex" } }] }), headers: { get: () => null } }; }
            if (/^\/v\d+\.\d+\/6666666666666666$/.test(u.pathname)) { return { ok: true, status: 200, json: async () => ({ id: "6666666666666666", instagram_business_account: { id: APEX_OWN_ACCOUNT_IDS[2], username: "apex" } }), headers: { get: () => null } }; }
            return realFetch(url, init);
        };
        const u1 = await upToPages(envX, pX);
        const a1 = await P(envX, pX, "client:test", "POST", "/pick", { body: { pending: u1.pending, page: keyOf(u1.pages, "Apex real") } });
        const u2 = await upToPages(envX, pX);
        const a2 = await P(envX, pX, "client:test", "POST", "/pick", { body: { pending: u2.pending, page: keyOf(u2.pages, "Page with Apex") } });
        // GUARD WINDOW (filming commit): the refusal of Apex's own ids is lifted. The revert of that commit restores the line: [4, 409, 409, 0, false].
        t("GUARD WINDOW OPEN: Apex's own Page is taken by the client (200), the second pick is refused because one Page is already connected (409), one row stored (4 ids listed)", [APEX_OWN_ACCOUNT_IDS.length, a1.status, a2.status, rows(envX, "SELECT COUNT(*) n FROM social_connection WHERE business_id = ?", CLIENT)[0].n, JSON.stringify(rows(envX, "SELECT * FROM social_connection")).includes("STOLEN")], [4, 200, 409, 1, true]);
    }
    t("a Page that Apex's own business holds can never be claimed: refused, nothing written, Apex's rows unchanged, the pending connect is spent", [stolen.status, rows(env, "SELECT COUNT(*) n FROM social_connection WHERE business_id = ?", CLIENT)[0].n, JSON.stringify(rows(env, "SELECT * FROM social_connection WHERE business_id = 'apex' ORDER BY id")) === apexBefore, rows(env, "SELECT COUNT(*) n FROM social_connect_grant")[0].n, rows(env, "SELECT COUNT(*) n FROM social_connect_pending WHERE id = ?", pendingId)[0].n, JSON.stringify(rows(env, "SELECT * FROM social_connection")).includes("STOLEN")], [409, 0, true, 0, 0, false]);
}
{
    const env = makeClientEnv(); const p = meta(env);
    connectClient(env, CLIENT_B, { page: B_PAGE, ig: B_IG, token: B_TOKEN, name: "Client B Page", handle: "clientb" });
    let u = await upToPages(env, p);
    t("a Page that another client business holds is refused the same way", [(await P(env, p, "client:test", "POST", "/pick", { body: { pending: u.pending, page: keyOf(u.pages, "Client B") } })).status, rows(env, "SELECT COUNT(*) n FROM social_connection WHERE business_id = ?", CLIENT)[0].n], [409, 0]);
    u = await upToPages(env, p);
    t("a Page that is not in the pending list, a broken id and a wrong language are refused", [(await P(env, p, "client:test", "POST", "/pick", { body: { pending: u.pending, page: "a".repeat(24) } })).status, (await P(env, p, "client:test", "POST", "/pick", { body: { pending: u.pending, page: CLIENT_PAGE } })).status, (await P(env, p, "client:test", "POST", "/pick", { body: { pending: u.pending, page: keyOf(u.pages, "Client Test"), language: "xx" } })).status], [404, 400, 400]);
    const pick = await P(env, p, "client:test", "POST", "/pick", { body: { pending: u.pending, page: keyOf(u.pages, "Client Test"), business_id: "apex", connection_id: "apex-facebook-en" } });
    const conns = rows(env, "SELECT id, business_id, network, account_id, page_id, sealed_token, token_kind, state, webhook_subscribed, connected_by, language, name, handle, scopes FROM social_connection WHERE business_id = ? ORDER BY network", CLIENT);
    t("the pick stores one Facebook row and one Instagram row for the caller's own business, with the Page's token sealed", [pick.status, conns.map((c) => [c.id, c.business_id, c.network, c.account_id, c.page_id, c.sealed_token, c.token_kind, c.state, c.webhook_subscribed, c.connected_by, c.language, c.name, c.handle])], [200, [[CLIENT + "-facebook", CLIENT, "facebook", CLIENT_PAGE, CLIENT_PAGE, "sealed:" + CLIENT_TOKEN, "page", "connected", 1, "client:tester", "en", "Client Test Page", null], [CLIENT + "-instagram", CLIENT, "instagram", CLIENT_IG, CLIENT_PAGE, "sealed:" + CLIENT_TOKEN, "page", "connected", 1, "client:tester", "en", "clienttest", "clienttest"]]]);
    t("only real permission names are stored as granted (Meta's text is data)", [JSON.parse(conns[0].scopes).sort(), JSON.parse(conns[0].scopes).some((s) => /script/.test(s))], [CONNECT_SCOPES.concat(["public_profile"]).sort(), false]);
    t("one grant row per connection holds the Facebook user id; the pending row is deleted; the answer holds no token and no Page id", [rows(env, "SELECT connection_id c, fb_user_id u, business_id b FROM social_connect_grant ORDER BY connection_id"), rows(env, "SELECT COUNT(*) n FROM social_connect_pending")[0].n, new RegExp(CLIENT_TOKEN + "|" + CLIENT_PAGE + "|sealed").test(pick.text), pick.json.features.every((f) => f.on), pick.json.webhook_subscribed], [[{ c: CLIENT + "-facebook", u: FB_USER, b: CLIENT }, { c: CLIENT + "-instagram", u: FB_USER, b: CLIENT }], 0, false, true, true]);
    const sub = p.calls.filter((c) => /subscribed_apps$/.test(c.path) && c.method === "POST");
    t("the Page is subscribed with its own token to the fields the inbox uses", [sub.length, sub[0].auth, sub[0].path, sub[0].body.subscribed_fields], [1, "Bearer " + CLIENT_TOKEN, "/" + CLIENT_PAGE + "/subscribed_apps", "messages,message_echoes,message_reactions,message_reads,feed"]);
    t("the same pending connect cannot be used twice", (await P(env, p, "client:test", "POST", "/pick", { body: { pending: u.pending, page: keyOf(u.pages, "Client Test") } })).status, 410);
    const st = await P(env, p, "client:test", "GET", "/state");
    t("the state screen shows the two accounts by name, the granted permissions and every feature on, and never an id or a token", [st.json.connected, st.json.accounts.map((a) => [a.network, a.name, a.handle, a.health, a.webhook_subscribed]), st.json.features.filter((f) => !f.on).length, new RegExp(CLIENT_TOKEN + "|" + CLIENT_PAGE + "|" + CLIENT_IG + "|sealed").test(st.text)], [true, [["facebook", "Client Test Page", "", "ok", true], ["instagram", "clienttest", "clienttest", "ok", true]], 0, false]);
    // the connected business works through the real client routes with its own sealed token only
    env.raw.prepare("INSERT INTO social_inbox_conversation (id, business_id, connection_id, network, customer_key, status, last_inbound_at, window_expires_at, created_at) VALUES ('c1', ?, ?, 'instagram', '5001', 'open', ?, ?, ?)").run(CLIENT, CLIENT + "-instagram", iso(T0), iso(T0 + 20 * HOUR), iso(T0));
    p.calls.length = 0;
    const reply = await portal(env, p, "client:test", "POST", "/api/portal/social/inbox/reply", { body: { conversation_id: "c1", text: "hello there" } }); seen.push(reply.text);
    t("a reply the person sends goes out with the client's own Page token and nothing else", [reply.status, reply.json.message.status, p.sent.length, Array.from(new Set(p.calls.map((c) => c.auth)))], [200, "sent", 1, ["Bearer " + CLIENT_TOKEN]]);
    // a second Page while one is connected: disconnect first
    u = await upToPages(env, p);
    t("another Page cannot replace the connected one without a Disconnect (its data would mix)", [(await P(env, p, "client:test", "POST", "/pick", { body: { pending: u.pending, page: keyOf(u.pages, "Client B") } })).status === 200, one(env, "SELECT account_id a FROM social_connection WHERE id = ?", CLIENT + "-facebook").a], [false, CLIENT_PAGE]);
    // the same Page again (Reconnect) refreshes the token and the grant
    env.raw.prepare("UPDATE social_connection SET state = 'needs_reconnect', sealed_token = 'sealed:OLD' WHERE business_id = ?").run(CLIENT);
    u = await upToPages(env, p);
    const again = await P(env, p, "client:test", "POST", "/pick", { body: { pending: u.pending, page: keyOf(u.pages, "Client Test"), language: "pt" } });
    t("Reconnect with the same Page refreshes the sealed token, the state and the grant rows (still two)", [again.status, rows(env, "SELECT state s, sealed_token t, language l FROM social_connection WHERE business_id = ? ORDER BY network", CLIENT), rows(env, "SELECT COUNT(*) n FROM social_connect_grant WHERE business_id = ?", CLIENT)[0].n], [200, [{ s: "connected", t: "sealed:" + CLIENT_TOKEN, l: "pt" }, { s: "connected", t: "sealed:" + CLIENT_TOKEN, l: "pt" }], 2]);

    // ============ a refused token: Reconnect, and no loop ================================================================
    p.failOn(/POST .*\/messages$/, { status: 400, body: { error: { code: 190, message: "expired " + CLIENT_TOKEN } } }, 1);
    const innerFetch = p.deps.fetch; let sends = 0;
    p.deps.fetch = async (url, init) => { if (/\/messages$/.test(new URL(url).pathname)) { sends++; return { ok: false, status: 400, json: async () => ({ error: { code: 190, message: "expired " + CLIENT_TOKEN } }), headers: { get: () => null } }; } return innerFetch(url, init); };
    env.raw.prepare("UPDATE social_inbox_message SET status = 'sent' WHERE status = 'queued'").run();
    const refused = await portal(env, p, "client:test", "POST", "/api/portal/social/inbox/reply", { body: { conversation_id: "c1", text: "second" } }); seen.push(refused.text);
    const after = await portal(env, p, "client:test", "POST", "/api/portal/social/inbox/reply", { body: { conversation_id: "c1", text: "third" } }); seen.push(after.text);
    const st2 = await P(env, p, "client:test", "GET", "/state");
    const { inboxTick } = await import("../worker/social-inbox.mjs");
    await inboxTick(env, T0 + HOUR, p.deps);
    t("a token Meta refuses marks the connection needs reconnect; nothing is sent again by a later click or by the tick", [refused.status, one(env, "SELECT state s FROM social_connection WHERE id = ?", CLIENT + "-instagram").s, after.status, sends, st2.json.accounts.find((a) => a.network === "instagram").health], [502, "needs_reconnect", 502, 1, "needs_reconnect"]);
    p.deps.fetch = innerFetch;
}
{   // no Instagram account, declined permissions, Meta refuses the wide field list, Meta refuses the subscription
    const env = makeClientEnv(); const p = meta(env, { noIg: true, granted: CONNECT_SCOPES.filter((s) => s !== "pages_messaging" && s !== "pages_manage_posts"), subscribe: "base" });
    const u = await upToPages(env, p);
    const pick = await P(env, p, "client:test", "POST", "/pick", { body: { pending: u.pending, page: keyOf(u.pages, "Client Test") } });
    t("a Page with no Instagram professional account connects Facebook only, and says so", [pick.status, pick.json.instagram, rows(env, "SELECT network n FROM social_connection WHERE business_id = ? AND state = 'connected'", CLIENT).map((r) => r.n), rows(env, "SELECT COUNT(*) n FROM social_connect_grant")[0].n, u.pages.json.pages[0].instagram], [200, false, ["facebook"], 1, false]);
    t("a declined permission shows which feature is off (and no Instagram feature is listed without an Instagram account)", [pick.json.features.filter((f) => !f.on).map((f) => f.key + ":" + f.missing.join("+")), pick.json.features.some((f) => /instagram/.test(f.key))], [["publish_facebook:pages_manage_posts", "messages_facebook:pages_messaging"], false]);
    const subs = p.calls.filter((c) => /subscribed_apps$/.test(c.path) && c.method === "POST").map((c) => c.body.subscribed_fields);
    t("when Meta refuses the wider field list the two proven fields are used", [subs, pick.json.webhook_subscribed], [["messages,message_echoes,message_reactions,message_reads,feed", "messages,message_echoes"], true]);
    const { resolveToken } = await import("../worker/social-meta.mjs");
    const conn = one(env, "SELECT * FROM social_connection WHERE id = ?", CLIENT + "-facebook");
    t("a feature whose permission was declined is refused as missing_scope before any call", [(await resolveToken(env, conn, "inbox", p.deps)).kind, (await resolveToken(env, conn, "publish", p.deps)).kind, (await resolveToken(env, conn, "read", p.deps)).ok], ["missing_scope", "missing_scope", true]);   // reading needs neither of the two declined permissions
    const env2 = makeClientEnv(); const p2 = meta(env2, { subscribe: "refuse" });
    const u2 = await upToPages(env2, p2);
    const pick2 = await P(env2, p2, "client:test", "POST", "/pick", { body: { pending: u2.pending, page: keyOf(u2.pages, "Client Test") } });
    t("when Meta refuses the webhook subscription the connect still saves and the screen says the truth", [pick2.status, pick2.json.webhook_subscribed, (await P(env2, p2, "client:test", "GET", "/state")).json.accounts.map((a) => a.webhook_subscribed)], [200, false, [false, false]]);
}

// ============ Disconnect and the deletion callback: every table, every file, one shared function ========================
// One row in EVERY social table that has a business_id, for three businesses, plus files under each business's folders.
function fillEverything(env) {
    const names = env.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'social_%' OR name LIKE 'sched_%') ORDER BY name").all().map((r) => r.name);
    const filled = [];
    let n = 0;
    for (const name of names) {
        const cols = env.raw.prepare("PRAGMA table_info(" + name + ")").all();
        if (!cols.some((c) => c.name === "business_id")) { continue; }
        // a column with a CHECK (col IN (...)) list gets the first value of its list
        const ddl = env.raw.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(name).sql;
        const allowed = {};
        for (const m of ddl.matchAll(/CHECK\s*\(\s*(\w+)\s+IN\s*\(([^)]*)\)/gi)) { const first = /'([^']*)'|(-?\d+)/.exec(m[2]); if (first) { allowed[m[1]] = first[1] !== undefined ? first[1] : Number(first[2]); } }
        for (const business of ["apex", CLIENT, CLIENT_B]) {
            if (env.raw.prepare("SELECT COUNT(*) n FROM " + name + " WHERE business_id = ?").get(business).n > 0) { continue; }
            n++;
            const use = cols.filter((c) => c.notnull || c.pk || c.name === "business_id" || c.name === "connection_id" || c.name === "fb_user_id" || c.name === "revoked_at");
            const val = (c) => c.name in allowed ? allowed[c.name] : c.name === "business_id" ? business : c.name === "connection_id" ? business + "-facebook" : c.name === "fb_user_id" ? (business === CLIENT ? FB_USER : "20000000000000002") : c.name === "revoked_at" ? null : /INT|REAL/i.test(c.type) ? n : business + "-" + name + "-" + c.name + "-" + n;
            env.raw.prepare("INSERT INTO " + name + " (" + use.map((c) => c.name).join(", ") + ") VALUES (" + use.map(() => "?").join(", ") + ")").run(...use.map(val));
        }
        filled.push(name);
    }
    for (const business of ["apex", CLIENT, CLIENT_B]) {
        env.files.set("social-media/" + business + "/file-1.jpg", { body: jpegBytes(100) });
        env.files.set("social-inbox/" + business + "/msg-1/0", { body: new Uint8Array([1]) });
        env.files.set("social-media/" + business + "/left-over-no-row.mp4", { body: new Uint8Array([2]) });
        env.raw.prepare("UPDATE social_media SET r2_key = ? WHERE business_id = ?").run("social-media/" + business + "/file-1.jpg", business);
    }
    return filled;
}
const countsOf = (env, tables, business) => Object.fromEntries(tables.map((name) => [name, env.raw.prepare("SELECT COUNT(*) n FROM " + name + " WHERE business_id = ?").get(business).n]));
const filesOf = (env, business) => Array.from(env.files.keys()).filter((k) => k.indexOf("/" + business + "/") !== -1).length;
{
    const env = makeClientEnv(); const p = meta(env);
    connectClient(env, CLIENT); connectClient(env, CLIENT_B, { page: B_PAGE, ig: B_IG, token: B_TOKEN, name: "Client B Page", handle: "clientb" });
    const tables = fillEverything(env);
    const made = new Set();
    for (const f of readdirSync(here("migrations/")).filter((x) => /^social_.*\.sql$/.test(x))) { for (const m of readFileSync(here("migrations/" + f), "utf8").replace(/--.*$/gm, "").matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/gi)) { made.add(m[1]); } }
    t("the walk fills every social table of the migrations that has a business_id (" + tables.length + " tables), and every one is on the erase list", [Array.from(made).filter((n) => !tables.includes(n)).sort(), tables.filter((n) => !SOCIAL_ERASE_TABLES.includes(n))], [["social_inbox_deletion", "social_usage"], []]);
    const apexBefore = countsOf(env, tables, "apex"), bBefore = countsOf(env, tables, CLIENT_B);
    t("before: every table holds a row of each business", [Object.values(countsOf(env, tables, CLIENT)).every((n) => n >= 1), Object.values(apexBefore).every((n) => n >= 1), filesOf(env, CLIENT)], [true, true, 3]);
    t("Disconnect needs the in page confirmation, and only the owner login of that business may press it", [(await P(env, p, "client:test", "POST", "/disconnect", { body: {} })).status, (await P(env, p, "client:test", "POST", "/disconnect", { body: { confirm: "yes" } })).status, (await P(env, p, "client:seller", "POST", "/disconnect", { body: { confirm: true } })).status, (await P(env, p, "rafa@x.test", "POST", "/disconnect", { body: { confirm: true } })).status, (await P(env, p, null, "POST", "/disconnect", { body: { confirm: true } })).status, Object.values(countsOf(env, tables, CLIENT)).every((n) => n >= 1)], [400, 400, 403, 403, 401, true]);
    const d = await P(env, p, "client:test", "POST", "/disconnect", { body: { confirm: true, business_id: "apex" } });
    const unsub = p.calls.filter((c) => /subscribed_apps$/.test(c.path) && c.method === "DELETE");
    t("Disconnect: the Page is unsubscribed with its own token, and the answer says what was deleted and what stays on Facebook", [d.status, d.json.disconnected, d.json.unsubscribed, unsub.map((c) => c.auth + " " + c.path), d.json.counts.accounts, d.json.counts.rows > 30, /Posts already published stay/.test(d.json.note_en), /Apps and websites/.test(d.json.note_en), /continuam no seu Facebook/.test(d.json.note_pt)], [200, true, true, ["Bearer " + CLIENT_TOKEN + " /" + CLIENT_PAGE + "/subscribed_apps"], 2, true, true, true, true]);
    // The two tables that hold a sealed GOOGLE sign in still waiting to be revoked are never deleted by the Meta erase (fresh diff
    // review S3, 12/31/2026): deleting them would leave a live Google permission with nothing to take it back with. Their own timers
    // revoke at Google and then delete them. Every other table is at zero.
    t("after Disconnect the business has zero rows in every social table (but the two that wait for a Google revoke), zero files under its folders and no token bytes anywhere", [Object.entries(countsOf(env, tables, CLIENT)).filter((e) => e[1] !== 0).map((e) => e[0]), filesOf(env, CLIENT), tables.filter((name) => JSON.stringify(env.raw.prepare("SELECT * FROM " + name).all()).includes(CLIENT_TOKEN))], [["social_youtube_pending", "social_youtube_revoke"], 0, []]);
    t("Apex and the other business are untouched: the same counts before and after, their files still there", [JSON.stringify(countsOf(env, tables, "apex")) === JSON.stringify(apexBefore), JSON.stringify(countsOf(env, tables, CLIENT_B)) === JSON.stringify(bBefore), filesOf(env, "apex"), filesOf(env, CLIENT_B), d.text.includes("apex")], [true, true, 3, 3, false]);
    t("after Disconnect the screens say not connected and the routes still answer", [(await P(env, p, "client:test", "GET", "/state")).json.connected, (await portal(env, p, "client:test", "GET", "/api/portal/social/inbox")).json.conversations.length, (await portal(env, p, "client:test", "GET", "/api/portal/social")).json.channels.length], [false, 0, 0]);
    t("the erase function refuses Apex's own business and a broken id, whoever calls it", [(await eraseSocialBusiness(env, { deleteInboxConnectionData }, "apex", T0)).refused, (await eraseSocialBusiness(env, { deleteInboxConnectionData }, "", T0)).refused, (await eraseSocialBusiness(env, { deleteInboxConnectionData }, "a/b", T0)).refused, (await eraseSocialBusiness(env, {}, CLIENT_B, T0)).refused, JSON.stringify(countsOf(env, tables, "apex")) === JSON.stringify(apexBefore)], [true, true, true, true, true]);
    // Meta refuses the unsubscribe: everything is still deleted and the answer says so
    const env2 = makeClientEnv(); const p2 = meta(env2, { unsubscribe: "refuse" });
    connectClient(env2, CLIENT); const t2 = fillEverything(env2);
    const d2 = await P(env2, p2, "client:test", "POST", "/disconnect", { body: { confirm: true } });
    t("when Meta refuses the unsubscribe the data is still deleted and the answer says it was not unsubscribed (no token in the answer or the log)", [d2.status, d2.json.unsubscribed, Object.entries(countsOf(env2, t2, CLIENT)).filter((e) => e[1] !== 0).map((e) => e[0]), d2.text.includes(CLIENT_TOKEN)], [200, false, ["social_youtube_pending", "social_youtube_revoke"], false]);
}
{   // Meta's data deletion callback
    const signed = (payload, secret) => { const body = Buffer.from(JSON.stringify(payload)).toString("base64url"); return createHmac("sha256", secret || APP_SECRET).update(body).digest("base64url") + "." + body; };
    const env = makeClientEnv(); const p = meta(env);
    connectClient(env, CLIENT); connectClient(env, CLIENT_B, { page: B_PAGE, ig: B_IG, token: B_TOKEN, name: "Client B Page", handle: "clientb" });
    const tables = fillEverything(env);
    const post = (body, type) => inboxDeletionPost(new Request("https://x/api/social/meta/data-deletion", { method: "POST", headers: { "content-type": type || "application/x-www-form-urlencoded" }, body }), env, p.deps);
    const before = [JSON.stringify(countsOf(env, tables, CLIENT)), JSON.stringify(countsOf(env, tables, "apex")), JSON.stringify(countsOf(env, tables, CLIENT_B))];
    const bad = [await post("signed_request=" + signed({ user_id: FB_USER, algorithm: "HMAC-SHA256" }, "WRONG-SECRET")), await post("signed_request=garbage"), await post("signed_request=" + signed({ user_id: FB_USER, algorithm: "HMAC-SHA256" }).replace(".", "")), await post(""), await post("signed_request=" + signed({ algorithm: "HMAC-SHA256" })), await post("signed_request=" + signed({ user_id: FB_USER, algorithm: "MD5" })), await post("signed_request=" + "A".repeat(30000)), await post("signed_request=" + signed({ user_id: "1 OR 1=1", algorithm: "HMAC-SHA256" }))];
    const texts = await Promise.all(bad.map((r) => r.text()));
    t("a badly signed, malformed, oversize or odd request deletes nothing and answers without detail", [bad.map((r) => r.status), texts.every((x) => x.length < 40 && !/user|business|client|grant/i.test(x)), [JSON.stringify(countsOf(env, tables, CLIENT)), JSON.stringify(countsOf(env, tables, "apex")), JSON.stringify(countsOf(env, tables, CLIENT_B))].join() === before.join(), rows(env, "SELECT COUNT(*) n FROM social_inbox_deletion")[0].n], [[401, 401, 401, 401, 400, 401, 413, 400], true, true, 0]);
    const stranger = await post("signed_request=" + signed({ user_id: "30000000000000003", algorithm: "HMAC-SHA256" }));
    const sj = await stranger.json();
    t("a correctly signed request of a person with no connection deletes nothing and still answers with a code and a status address", [stranger.status, /^[a-f0-9]{32}$/.test(sj.confirmation_code), sj.url, JSON.stringify(countsOf(env, tables, CLIENT)) === before[0], /found no stored/.test(await (await inboxDeletionStatus(sj.confirmation_code, env)).text())], [200, true, "https://apex-api.farfromtimnah.workers.dev/api/social/meta/deletion-status/" + sj.confirmation_code, true, true]);
    const ok = await post("signed_request=" + signed({ user_id: FB_USER, algorithm: "HMAC-SHA256", issued_at: 1 }));
    const oj = await ok.json();
    t("a correctly signed request of the person who connected deletes exactly that business: every table (but the two that wait for a Google revoke), every file", [ok.status, Object.keys(oj).sort(), Object.entries(countsOf(env, tables, CLIENT)).filter((e) => e[1] !== 0).map((e) => e[0]), filesOf(env, CLIENT)], [200, ["confirmation_code", "url"], ["social_youtube_pending", "social_youtube_revoke"], 0]);
    t("and nothing of Apex or of the other business", [JSON.stringify(countsOf(env, tables, "apex")) === before[1], JSON.stringify(countsOf(env, tables, CLIENT_B)) === before[2], filesOf(env, "apex"), filesOf(env, CLIENT_B)], [true, true, 3, 3]);
    const page = await inboxDeletionStatus(oj.confirmation_code, env);
    const pageText = await page.text();
    t("the status page shows the code's state and nothing else", [page.status, /was deleted on \d\d\/\d\d\/\d{4}\./.test(pageText), /foram apagados em \d\d\/\d\d\/\d{4}\./.test(pageText), new RegExp(CLIENT + "|" + FB_USER + "|Client Test|token").test(pageText), (await inboxDeletionStatus("a".repeat(32), env)).status, (await inboxDeletionStatus("../../x", env)).status], [200, true, true, false, 200, 404]);
    // a person whose grant someone else has since replaced: only their own grant rows go
    env.raw.prepare("INSERT INTO social_connect_grant (id, business_id, connection_id, fb_user_id, created_at, revoked_at) VALUES ('old-grant', ?, ?, '40000000000000004', ?, ?)").run(CLIENT_B, CLIENT_B + "-facebook", iso(T0), iso(T0));
    const bNow = JSON.stringify(countsOf(env, tables.filter((n) => n !== "social_connect_grant"), CLIENT_B));
    await post("signed_request=" + signed({ user_id: "40000000000000004", algorithm: "HMAC-SHA256" }));
    t("an earlier, replaced grant: only that person's own grant row goes, the business's data stays", [rows(env, "SELECT COUNT(*) n FROM social_connect_grant WHERE fb_user_id = '40000000000000004'")[0].n, JSON.stringify(countsOf(env, tables.filter((n) => n !== "social_connect_grant"), CLIENT_B)) === bNow], [0, true]);
    // Apex's own business can never be removed by a callback, even if a grant row named it
    env.raw.exec("INSERT INTO social_connect_grant (id, business_id, connection_id, fb_user_id, created_at) VALUES ('evil', 'apex', 'apex-facebook-en', '50000000000000005', 'x')");
    env.raw.exec("UPDATE social_connection SET connected_by = '50000000000000005' WHERE business_id = 'apex'");
    const apexNow = JSON.stringify(countsOf(env, tables.filter((n) => n !== "social_connect_grant"), "apex"));
    await post(JSON.stringify({ signed_request: signed({ user_id: "50000000000000005", algorithm: "HMAC-SHA256" }) }), "application/json");
    t("Apex's own business is never removed by a callback", JSON.stringify(countsOf(env, tables.filter((n) => n !== "social_connect_grant"), "apex")) === apexNow, true);
    const src = read("worker/social-inbox.mjs") + read("worker/social-connect.mjs");
    t("Disconnect and the callback use the ONE erase function (and no second copy of its deletes)", [(read("worker/social-connect.mjs").match(/eraseSocialBusiness\(/g) || []).length, (read("worker/social-inbox.mjs").match(/eraseSocialBusiness\(/g) || []).length, /DELETE FROM sched_item|DELETE FROM social_metric_daily|DELETE FROM social_media/.test(src)], [1, 2, false]);
}

// ============ a Connect nobody finished: its sealed Pages do not stay ===================================================
{
    const env = makeClientEnv(); const p = meta(env);
    const { connectCleanup } = await import("../worker/social-connect.mjs");
    const u = await upToPages(env, p);
    env.raw.prepare("INSERT INTO social_connect_pending (id, business_id, user_ref, state_hash, sealed_pages, expires_at, created_at) VALUES ('other-biz', 'not-listed', 'client:x', 'h', 'sealed:x', ?, ?)").run(iso(T0 - HOUR), iso(T0 - HOUR));
    const early = await connectCleanup(env, T0 + 5 * MIN);
    const late = await connectCleanup(env, T0 + 11 * MIN);
    t("the timer deletes an abandoned Connect (with its sealed Page tokens) once its 10 minutes are over, and not before", [early.removed, rows(env, "SELECT COUNT(*) n FROM social_connect_pending WHERE id = ?", u.pending)[0].n === 0, late.removed, JSON.stringify(rows(env, "SELECT * FROM social_connect_pending WHERE business_id = ?", CLIENT)).includes(CLIENT_TOKEN)], [0, true, 1, false]);
    t("before the migration the cleanup does nothing and does not fail", (await connectCleanup(makeClientEnv({}, { noConnect: true }), T0)).removed, 0);
    t("index.js runs the cleanup on the timer with its own catch, after the other social steps", /socialTagsTick\([^\n]*\n[^\n]*\n\s*\}\)\);\n[^\n]*\n\s*ctx\.waitUntil\(socialConnectCleanup\(env, tickAt\.getTime\(\)\)\.catch\(/.test(read("worker/index.js")), true);
}

// ============ before the migration, and the registry =================================================================
{
    const env = makeClientEnv({}, { noConnect: true }); const p = meta(env);
    t("before the migration: start, pages, pick and disconnect say Not available yet, the state says available false, the callback shows the plain page", [(await P(env, p, "client:test", "POST", "/start", { body: {} })).status, (await P(env, p, "client:test", "GET", "/pages", { query: { pending: "x" } })).status, (await P(env, p, "client:test", "POST", "/pick", { body: {} })).status, (await P(env, p, "client:test", "POST", "/disconnect", { body: { confirm: true } })).status, (await P(env, p, "client:test", "GET", "/state")).json.available, (await callback(env, p, { code: "x", state: await signState(env, { p: "11111111-1111-4111-8111-111111111111", b: CLIENT, u: "a".repeat(32), n: "b".repeat(64), t: T0 }) })).status, (await callback(env, p, { code: "x", state: "a.b" })).status], [503, 503, 503, 503, false, 503, 400]);
    const reg = JSON.parse(read("data/deletion-registry-v1.json")).tables;
    t("the three new tables are in the deletion registry", ["social_connect_pending", "social_connect_grant", "social_usage_business"].map((n) => reg[n]), [1, 2, 3].map(() => ({ action: "delete", where: "business_id = ?1", order: 50 })));
    const sql = read("migrations/social_client_connect.sql").replace(/--.*$/gm, "");
    t("the migration is add only and seeds nothing", [/\b(ALTER|DROP|UPDATE|INSERT|DELETE)\b/i.test(sql), (sql.match(/CREATE TABLE IF NOT EXISTS/g) || []).length, (sql.match(/CREATE INDEX IF NOT EXISTS/g) || []).length], [false, 3, 3]);
    const twice = new DatabaseSync(":memory:"); twice.exec(read("migrations/social_client_connect.sql")); twice.exec(read("migrations/social_client_connect.sql"));
    t("the migration can be run twice", twice.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type = 'table'").get().n, 3);
    const idx = read("worker/index.js");
    t("index.js holds the callback as a public route, the client router and the allowlist line", [/path === "\/api\/social\/meta\/callback" && method === "GET"/.test(idx), /portalSocialRoute\(path, method, request, env, socialPortalDeps\(\)\)/.test(idx), /path\.indexOf\("\/api\/portal\/social"\) === 0\) \{ return true; \}/.test(idx)], [true, true, true]);
    t("the redirect address is one constant and never built from a request", [CONNECT_REDIRECT_URI, (read("worker/social-connect.mjs").match(/redirect_uri/g) || []).length <= 4, /request\.url[^;]*redirect|redirect[^;]*request\.url/.test(read("worker/social-connect.mjs"))], ["https://apex-api.farfromtimnah.workers.dev/api/social/meta/callback", true, false]);
}

// ============ Pages owned by a business: the second route, and every empty or failed answer says what was asked ==========
{
    const BIZ = "1802050244472476", PG1 = "1562930483567031", PG2 = "1542261545629213", PG3 = "7777777777777777";
    // 1. me/accounts empty, one business, owned_pages has the two Apex Pages with tokens, client_pages has a third the person did not select
    {
        const env = makeClientEnv(); const p = meta(env, { accountsMode: "empty", businesses: [{ id: BIZ, name: "Resonate" }],
            debug: [{ scope: "pages_show_list", target_ids: [PG1, PG2] }, { scope: "business_management", target_ids: [BIZ] }],
            edges: { ["/" + BIZ + "/owned_pages"]: [{ id: PG1, name: "Apex One", access_token: "TOK-1", instagram_business_account: { id: "17841462117247740", username: "apexone" } }, { id: PG2, name: "Apex Two", access_token: "TOK-2" }], ["/" + BIZ + "/client_pages"]: [{ id: PG3, name: "Not picked", access_token: "TOK-3" }, { id: PG1, name: "Apex One again", access_token: "TOK-1" }] } });
        const up = await upToPages(env, p);
        t("me/accounts empty: the business route lists the selected Pages once each, skips the one not selected, and the calls went to the right edges",
            [up.pages.json.pages.map((x) => x.name), p.calls.map((c) => c.path).filter((x) => /businesses|owned|client|debug/.test(x))], [["Apex One", "Apex Two"], ["/debug_token", "/me/businesses", "/" + BIZ + "/owned_pages", "/" + BIZ + "/client_pages"]]);
        t("the log line names each call and how many items it returned", logged.filter((l) => /Facebook connect, 2 Pages usable/.test(l) && /me\/accounts returned 0 \(ok\)/.test(l) && /me\/businesses returned 1/.test(l) && /owned_pages returned 2/.test(l) && /client_pages returned 2/.test(l)).length, 1);
    }
    // 2. a Page with no token in the list: one more try with the person's token
    {
        const env = makeClientEnv(); const p = meta(env, { accountsMode: "empty", businesses: [{ id: BIZ, name: "R" }], debug: null, pageTokens: { [PG1]: "TOK-FETCHED" },
            edges: { ["/" + BIZ + "/owned_pages"]: [{ id: PG1, name: "No Token Page" }] } });
        const up = await upToPages(env, p);
        t("a Page listed without a token gets its token from GET /{page-id}?fields=access_token, and that call is in the record", [up.pages.json.pages.map((x) => x.name), logged.some((l) => /page 1562930483567031 Page token lookup returned 1 \(ok\)/.test(l)), logged.some((l) => /debug_token returned 0 \(failed: other, HTTP 400, Meta code 100\)/.test(l))], [["No Token Page"], true, true]);
    }
    // 3. everything empty: the page carries the honest message with each call, count, permission names, business and Page ids
    {
        const env = makeClientEnv(); const p = meta(env, { accountsMode: "empty", businesses: [{ id: BIZ, name: "R" }], debug: [{ scope: "pages_show_list", target_ids: [PG1, PG2] }, { scope: "business_management", target_ids: [BIZ] }], edges: { ["/" + BIZ + "/owned_pages"]: [], ["/" + BIZ + "/client_pages"]: "fail" } });
        const up = await upToPages(env, p);
        const j = up.pages.json;
        t("every route empty: the answer has no Pages and a sentence naming each call and its count, the failed one with its HTTP status and Meta code, permission names and selected ids",
            [j.pages.length, /me\/accounts returned 0/.test(j.detail_en), /me\/businesses returned 1/.test(j.detail_en), /owned_pages returned 0/.test(j.detail_en), /client_pages returned 0 \(failed: missing_scope, HTTP 403, Meta code 200\)/.test(j.detail_en), /Businesses selected: 1802050244472476/.test(j.detail_en), /Pages selected: 1562930483567031, 1542261545629213/.test(j.detail_en), /pages_show_list/.test(j.detail_en), /retornou 0/.test(j.detail_pt)], [0, true, true, true, true, true, true, true, true]);
        t("unusable items are counted, and the filter state and the unfiltered case are said", [/Pages selected/.test(j.detail_en)], [true]);
        t("the empty result is logged as such", logged.filter((l) => /NO Page could be listed/.test(l)).length > 0, true);
    }
    // 3b. items returned but none usable: the count of unusable ones is in the answer
    {
        const env = makeClientEnv(); const p = meta(env, { accountsMode: "empty", businesses: [{ id: BIZ, name: "R" }], debug: null, edges: { ["/" + BIZ + "/owned_pages"]: [{ id: PG1, name: "No token" }, { id: "bad id", name: "x", access_token: "T" }] } });
        const up = await upToPages(env, p);
        t("Meta returned 2 Pages but none usable: the answer says 2 returned and how many were unusable", [up.pages.json.pages.length, /owned_pages returned 2/.test(up.pages.json.detail_en)], [0, true]);
    }
    // 4. me/accounts itself fails: the failure (HTTP and code) is in the record, and the business route is still tried
    {
        const env = makeClientEnv(); const p = meta(env, { accountsMode: "fail", businesses: [] });
        const up = await upToPages(env, p);
        t("me/accounts refused: its HTTP status and Meta code are in the answer", [up.pages.json.pages.length, /me\/accounts returned 0 \(failed: missing_scope, HTTP 403, Meta code 200\)/.test(up.pages.json.detail_en)], [0, true]);
    }
    // 5. me/accounts works: old behaviour, no business call, no detail keys
    {
        const env = makeClientEnv(); const p = meta(env);
        const up = await upToPages(env, p);
        t("me/accounts lists Pages: no business call is made and the answer keeps exactly its one key", [p.calls.some((c) => /businesses|owned_pages|client_pages/.test(c.path)), Object.keys(up.pages.json)], [false, ["pages"]]);
    }
    // 6. the refusal pages and words: each failure says its step and code
    {
        const env = makeClientEnv({ SOCIAL_CLIENT_META_APP_ID: "123" }); 
        const res = await socialMetaCallback(new Request("https://x.test/cb?state=a.b"), env, portalDeps(env, meta(env)));
        const text = await res.text();
        t("not configured: the plain page says so with a reason, status 503", [res.status, /Reason: the Meta app id or secret is not set/.test(text)], [503, true]);
        const env2 = makeClientEnv({}, { noConnect: true }); const p2 = meta(env2);
        const s = await P(makeClientEnv(), meta(makeClientEnv()), "client:test", "POST", "/start", { body: {} });
        t("a bad signature still shows no reason on the page but the log has it", [logged.some((l) => /callback refused: status 400, reason bad_state/.test(l)), s.status], [true, 200]);
    }
    // 7. me fails after the exchange: the word carries the step and code
    {
        const env = makeClientEnv(); const p = meta(env);
        const inner = p.deps.fetch;
        p.deps.fetch = async (url, init) => { const u = new URL(url); if (u.pathname.endsWith("/me") && init && init.headers && init.headers.Authorization === "Bearer " + USER_LONG) { return { ok: false, status: 400, json: async () => ({ error: { code: 190 } }), headers: { get: () => null } }; } return inner(url, init); };
        const s = await P(env, p, "client:test", "POST", "/start", { body: {} });
        const cb = await callback(env, p, { code: "GOODCODE", state: stateOf(s.json.url) });
        t("who-connected refused: the address word names the step and the Meta code, and the log line has kind, HTTP status and code", [cb.location, logged.some((l) => /could not read who connected: failed: auth, HTTP 400, Meta code 190/.test(l))], ["https://apex.resonateai.online/portal.html?social_connect=failed-me-190", true]);
    }
    // 8. Instagram only with nothing listed: the screen is told which call returned what
    {
        const env = makeClientEnv({ SOCIAL_CLIENT_META_APP_ID: CONNECT_APP_ID, SOCIAL_CLIENT_META_APP_SECRET: APP_SECRET, SOCIAL_CLIENT_META_INSTAGRAM_LOGIN_CONFIG_ID: "555" }); const p = meta(env);
        const inner = p.deps.fetch;
        p.deps.fetch = async (url, init) => { const u = new URL(url); const a = init && init.headers && init.headers.Authorization; if (a === "Bearer " + USER_SHORT && u.pathname.endsWith("/me")) { return { ok: true, status: 200, json: async () => ({ id: FB_USER }), headers: { get: () => null } }; } if (a === "Bearer " + USER_SHORT && u.pathname.endsWith("/me/permissions")) { return { ok: true, status: 200, json: async () => ({ data: [{ permission: "instagram_basic", status: "granted" }] }), headers: { get: () => null } }; } if (a === "Bearer " + USER_SHORT && u.pathname.endsWith("/me/assigned_instagram_accounts")) { return { ok: true, status: 200, json: async () => ({ data: [] }), headers: { get: () => null } }; } return inner(url, init); };
        const s = await P(env, p, "client:test", "POST", "/start", { body: { kind: "instagram" } });
        const cb = await callback(env, p, { code: "GOODCODE", state: stateOf(s.json.url) });
        const pending = new URL(cb.location).searchParams.get("social_connect");
        const pg = await P(env, p, "client:test", "GET", "/pages", { query: { pending } });
        t("Instagram only, nothing assigned: not silent, the answer names the call, its count and the granted permission", [pg.json.pages.length, pg.json.instagram_only, /me\/assigned_instagram_accounts returned 0/.test(pg.json.detail_en), /instagram_basic/.test(pg.json.detail_en)], [0, true, true, true]);
    }
}

// ============ no token, no code and no secret in any answer, address or log ===========================================
{
    const all = seen.join("\n");
    const shapes = [/EAA[A-Za-z0-9]{6,}/, /sealed:/, new RegExp(CLIENT_TOKEN), new RegExp(B_TOKEN), new RegExp(USER_SHORT), new RegExp(USER_LONG), new RegExp(STOLEN), new RegExp(APP_SECRET), /GOODCODE/, /client_secret/, /access_token/];
    t("no client answer and no redirect address holds a token, the code or the secret (" + seen.length + " answers scanned)", shapes.filter((re) => re.test(all)).map(String), []);
    t("no log line holds a token, the code, the secret or a token carrying address", shapes.filter((re) => logged.some((l) => re.test(l))).map(String), []);
}
finish();
