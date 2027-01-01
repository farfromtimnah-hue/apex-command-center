// The CLIENT Meta app settings: SOCIAL_CLIENT_META_APP_ID, SOCIAL_CLIENT_META_APP_SECRET, SOCIAL_CLIENT_META_LOGIN_CONFIG_ID.
// With none of them set the client connect behaves exactly as before; with the id and secret set it uses that app only; the
// admin names are never read for it and never changed. A fake Meta, no network, no real token.
//   node scripts/test-social-client-meta-app.mjs
import { createHmac } from "node:crypto";
import { t, finish, T0, MIN, HOUR, TOKENS, one, rows, scheduled, localOf } from "./social-scheduler-test-kit.mjs";
import { makeClientEnv, connectClient, clientPlatform, portal, portalDeps, CLIENT, CLIENT_PAGE, CLIENT_IG, CLIENT_TOKEN, APP_SECRET } from "./social-client-test-kit.mjs";
import { socialMetaCallback, CONNECT_SCOPES, CONNECT_REDIRECT_URI, CONNECT_APP_ID, readState } from "../worker/social-connect.mjs";
import { clientMetaApp } from "../worker/social-meta.mjs";
import { socialPublishTick } from "../worker/social-publish-tick.mjs";
import { enable } from "./social-scheduler-test-kit.mjs";

const CLIENT_APP_ID = "2636167286809999", CLIENT_SECRET = "CLIENT-APP-SECRET-FAKE-11", CLIENT_CONFIG = "7777777777777777";
const OLD_CONFIG = "5555555555555555", OLD_ID = "1239120982113975";
const FB_USER = "10000000000000001", USER_SHORT = "USER-SHORT-TOKEN-FAKE-5", USER_LONG = "USER-LONG-TOKEN-FAKE-6";
const proofOf = (secret, token) => createHmac("sha256", secret).update(token).digest("hex");
const CLIENT_ENV = { SOCIAL_CLIENT_META_APP_ID: CLIENT_APP_ID, SOCIAL_CLIENT_META_APP_SECRET: CLIENT_SECRET, SOCIAL_CLIENT_META_LOGIN_CONFIG_ID: CLIENT_CONFIG };

// A fake Meta that knows ONE app (its id and secret): a token call for any other app fails, and every Graph call is checked for an
// appsecret_proof made with that app's secret. It keeps the answers so a test can read which app was asked.
function meta(env, app) {
    const p = clientPlatform(env);
    Object.assign(p, { tokenCalls: [], graph: [], badProof: 0, noProof: 0 });
    const inner = p.deps.fetch;
    const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: () => null } });
    p.deps.fetch = async (url, init) => {
        const u = new URL(url);
        const path = u.pathname.replace(/^\/v\d+\.\d+/, "");
        const auth = init && init.headers && init.headers.Authorization;
        const method = (init && init.method) || "GET";
        if (u.hostname === "graph.facebook.com" && path === "/oauth/access_token") {
            const params = Object.fromEntries(new URLSearchParams(init.body));
            p.tokenCalls.push({ client_id: params.client_id, secretOk: params.client_secret === app.secret, inUrl: u.search.length > 1 });
            if (params.client_secret !== app.secret || params.client_id !== app.id) { return reply({ error: { code: 101, message: "bad app" } }, 400); }
            if (params.grant_type === "fb_exchange_token") { return params.fb_exchange_token === USER_SHORT ? reply({ access_token: USER_LONG }) : reply({ error: { code: 190 } }, 400); }
            if (params.code === "GOODCODE" && params.redirect_uri === CONNECT_REDIRECT_URI) { return reply({ access_token: USER_SHORT }); }
            return reply({ error: { code: 100 } }, 400);
        }
        if (u.hostname === "graph.facebook.com" && auth) {
            const token = String(auth).replace(/^Bearer /, "");
            const proof = method === "GET" ? u.searchParams.get("appsecret_proof") : (init.body ? JSON.parse(init.body).appsecret_proof : null);
            const body = method !== "GET" && init.body ? JSON.parse(init.body) : null;
            p.graph.push({ path, method, token, proof, body });
            if (!proof) { p.noProof++; } else if (proof !== proofOf(app.secret, token)) { p.badProof++; }
            if (token === USER_LONG) {
                if (path === "/me") { return reply({ id: FB_USER }); }
                if (path === "/me/permissions") { return reply({ data: CONNECT_SCOPES.map((s) => ({ permission: s, status: "granted" })) }); }
                if (path === "/me/accounts") { return reply({ data: [{ id: CLIENT_PAGE, name: "Client Test Page", access_token: CLIENT_TOKEN, tasks: ["MANAGE"], instagram_business_account: { id: CLIENT_IG, username: "clienttest" } }] }); }
            }
            if (/^\/\d+\/subscribed_apps$/.test(path)) { return reply({ success: true }); }
            if (token === CLIENT_TOKEN && path === "/" + CLIENT_PAGE && /instagram_business_account/.test(u.searchParams.get("fields") || "")) { return reply({ id: CLIENT_PAGE, instagram_business_account: { id: CLIENT_IG, username: "clienttest" } }); }
        }
        return await inner(url, init);
    };
    return p;
}
const cbDeps = (env, p) => portalDeps(env, p);
async function connectWhole(env, p) {
    const s = await portal(env, p, "client:test", "POST", "/api/portal/social/connect/start", { body: {} });
    if (s.status !== 200) { return { start: s }; }
    const state = new URL(s.json.url).searchParams.get("state");
    const res = await socialMetaCallback(new Request("https://apex-api.farfromtimnah.workers.dev/api/social/meta/callback?" + new URLSearchParams({ code: "GOODCODE", state }).toString()), env, cbDeps(env, p));
    const pending = new URL(res.headers.get("Location")).searchParams.get("social_connect");
    const pages = await portal(env, p, "client:test", "GET", "/api/portal/social/connect/pages", { query: { pending } });
    const pick = pages.json && pages.json.pages && pages.json.pages[0] ? await portal(env, p, "client:test", "POST", "/api/portal/social/connect/pick", { body: { pending, page: pages.json.pages[0].id } }) : null;
    return { start: s, url: new URL(s.json.url), state, callback: res, pending, pages, pick };
}

// ============ the three names, read by the one helper =================================================================
{
    t("no client name set: mode old", clientMetaApp({}).mode, "old");
    t("a login configuration alone changes nothing (it belongs to one app)", clientMetaApp({ SOCIAL_CLIENT_META_LOGIN_CONFIG_ID: CLIENT_CONFIG }).mode, "old");
    t("the id and the secret both set: mode client", clientMetaApp(CLIENT_ENV), { mode: "client", appId: CLIENT_APP_ID, appSecret: CLIENT_SECRET, configId: CLIENT_CONFIG });
    t("no client login configuration: empty, never the old one", clientMetaApp({ SOCIAL_CLIENT_META_APP_ID: CLIENT_APP_ID, SOCIAL_CLIENT_META_APP_SECRET: CLIENT_SECRET, SOCIAL_META_LOGIN_CONFIG_ID: OLD_CONFIG }).configId, "");
    t("only the id, only the secret, or an id that is not digits: partial (not available)", [clientMetaApp({ SOCIAL_CLIENT_META_APP_ID: CLIENT_APP_ID }).mode, clientMetaApp({ SOCIAL_CLIENT_META_APP_SECRET: CLIENT_SECRET }).mode, clientMetaApp({ SOCIAL_CLIENT_META_APP_ID: "abc", SOCIAL_CLIENT_META_APP_SECRET: CLIENT_SECRET }).mode], ["partial", "partial", "partial"]);
    t("spaces around a value are trimmed", clientMetaApp({ SOCIAL_CLIENT_META_APP_ID: " " + CLIENT_APP_ID + " ", SOCIAL_CLIENT_META_APP_SECRET: " " + CLIENT_SECRET + "\n" }).mode, "client");
}

// ============ nothing set: exactly today's behavior ===================================================================
{
    const env = makeClientEnv(); const p = meta(env, { id: CONNECT_APP_ID, secret: APP_SECRET });
    const r = await connectWhole(env, p);
    t("old: the dialog uses the built in Apex Social id and the scope list (no config_id)", [r.url.searchParams.get("client_id"), r.url.searchParams.get("config_id"), r.url.searchParams.get("scope") === CONNECT_SCOPES.join(",")], [CONNECT_APP_ID, null, true]);
    t("old: the code and long lived exchanges use the old id and the old secret, in the body only", [p.tokenCalls.length, p.tokenCalls.every((c) => c.client_id === CONNECT_APP_ID && c.secretOk && !c.inUrl)], [2, true]);
    t("old: every Graph call carries a proof made with the OLD secret and none is wrong", [p.graph.length > 3, p.badProof, p.noProof], [true, 0, 0]);
    t("old: the connect completed and the Page is subscribed", [r.pick && r.pick.status, r.pick && r.pick.json.connected, r.pick && r.pick.json.webhook_subscribed], [200, true, true]);
}
{   // the old login configuration is still used when nothing client is set, and SOCIAL_META_APP_ID still picks the app
    const env = makeClientEnv({ SOCIAL_META_LOGIN_CONFIG_ID: OLD_CONFIG, SOCIAL_META_APP_ID: "8888888888888888", SOCIAL_CLIENT_META_LOGIN_CONFIG_ID: CLIENT_CONFIG }); const p = meta(env, { id: "8888888888888888", secret: APP_SECRET });
    const r = await connectWhole(env, p);
    t("old: SOCIAL_META_LOGIN_CONFIG_ID and SOCIAL_META_APP_ID are used as before; the client config name alone is ignored", [r.url.searchParams.get("client_id"), r.url.searchParams.get("config_id"), r.url.searchParams.get("scope")], ["8888888888888888", OLD_CONFIG, null]);
    t("old: that connect still completes", r.pick && r.pick.json.connected, true);
}

// ============ the client names set: the client app only ===============================================================
{
    const env = makeClientEnv(CLIENT_ENV); const p = meta(env, { id: CLIENT_APP_ID, secret: CLIENT_SECRET });
    const r = await connectWhole(env, p);
    t("client: the dialog uses the client app id and the client login configuration (no scope list)", [r.url.searchParams.get("client_id"), r.url.searchParams.get("config_id"), r.url.searchParams.get("scope")], [CLIENT_APP_ID, CLIENT_CONFIG, null]);
    t("client: both token exchanges use the client id and the client secret, in the body only", [p.tokenCalls.length, p.tokenCalls.every((c) => c.client_id === CLIENT_APP_ID && c.secretOk && !c.inUrl)], [2, true]);
    t("client: every Graph call carries a proof made with the CLIENT secret and none is wrong", [p.graph.length > 3, p.badProof, p.noProof], [true, 0, 0]);
    t("client: the connect completed with the client app", [r.pick && r.pick.status, r.pick && r.pick.json.connected, r.pick && r.pick.json.webhook_subscribed], [200, true, true]);
    t("client: the connect state is still signed with the old secret (a switch never kills a connect in progress)", (await readState({ SOCIAL_META_APP_SECRET: APP_SECRET }, r.state, T0)) !== null, true);
}
{   // client app set, its config name unset: the scope list, never the old configuration
    const env = makeClientEnv({ SOCIAL_CLIENT_META_APP_ID: CLIENT_APP_ID, SOCIAL_CLIENT_META_APP_SECRET: CLIENT_SECRET, SOCIAL_META_LOGIN_CONFIG_ID: OLD_CONFIG }); const p = meta(env, { id: CLIENT_APP_ID, secret: CLIENT_SECRET });
    const r = await connectWhole(env, p);
    t("client app without its own configuration: scope list, the old configuration is not borrowed", [r.url.searchParams.get("client_id"), r.url.searchParams.get("config_id"), r.url.searchParams.get("scope") === CONNECT_SCOPES.join(",")], [CLIENT_APP_ID, null, true]);
}
{   // a client connect with no old secret at all still works (the old names are not needed for it)
    const env = makeClientEnv(Object.assign({ SOCIAL_META_APP_SECRET: "" }, CLIENT_ENV)); const p = meta(env, { id: CLIENT_APP_ID, secret: CLIENT_SECRET });
    const r = await connectWhole(env, p);
    t("client: works when the old secret is empty (state then signed with the client secret)", [r.pick && r.pick.json.connected, p.badProof, p.tokenCalls.every((c) => c.secretOk)], [true, 0, true]);
}
{   // a typo or a half set pair is refused plainly, never silently sent to the old app
    for (const [label, extra] of [["only the id", { SOCIAL_CLIENT_META_APP_ID: CLIENT_APP_ID }], ["only the secret", { SOCIAL_CLIENT_META_APP_SECRET: CLIENT_SECRET }], ["an id that is not digits", { SOCIAL_CLIENT_META_APP_ID: "12ab", SOCIAL_CLIENT_META_APP_SECRET: CLIENT_SECRET }]]) {
        const env = makeClientEnv(extra); const p = meta(env, { id: CONNECT_APP_ID, secret: APP_SECRET });
        const s = await portal(env, p, "client:test", "POST", "/api/portal/social/connect/start", { body: {} });
        const st = await portal(env, p, "client:test", "GET", "/api/portal/social/connect/state");
        t("partial (" + label + "): start answers Not available yet, the state says unavailable, nothing went to Meta", [s.status, s.json.available, st.json.available, p.calls.length + p.tokenCalls.length], [503, false, false, 0]);
    }
}

// ============ the admin side never reads the client names ==============================================================
{
    const env = makeClientEnv(CLIENT_ENV);
    const { inboxWebhookPost, inboxWebhookGet } = await import("../worker/social-inbox.mjs");
    const body = JSON.stringify({ object: "page", entry: [] });
    const sign = (secret) => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
    const post = (secret) => inboxWebhookPost(new Request("https://api.x.test/api/social/meta/webhook", { method: "POST", headers: { "X-Hub-Signature-256": sign(secret) }, body }), env, null, portalDeps(env, clientPlatform(env)));
    t("the admin webhook accepts the OLD secret and refuses the client secret", [(await post(APP_SECRET)).status, (await post(CLIENT_SECRET)).status], [200, 401]);
    const get = await inboxWebhookGet(new Request("https://api.x.test/api/social/meta/webhook?hub.mode=subscribe&hub.verify_token=" + encodeURIComponent(CLIENT_SECRET) + "&hub.challenge=1"), env);
    t("the admin webhook check is not fooled by a client value", get.status, 403);
}

// ============ the publish tick: the proof uses the secret of the app that issued the token ==============================
async function tickWorld(extra) {
    const env = makeClientEnv(Object.assign({ SOCIAL_PUBLISH_ENABLED: "1" }, extra || {}));
    const p = clientPlatform(env);
    p.deps.appSecret = undefined;
    const own = connectClient(env, CLIENT);
    await enable(env, "apex-facebook-pt");
    const slot = T0 + 2 * HOUR;
    const apex = await scheduled(env, { connection: "apex-facebook-pt", format: "fb_post", caption: "hello apex", slot });
    const C = (method, path, o) => portal(env, p, "client:test", method, "/api/portal/social" + path, o);
    await C("POST", "/posts/account", { body: { connection_id: own.facebook, posting_enabled: true } });
    const made = await C("POST", "/posts", { body: { title: "client post", scheduled_local: localOf(slot), items: [{ connection_id: own.facebook, format: "fb_post", caption: "hello client", media_ids: [], alt_texts: [] }] } });
    const cid = made.json && made.json.items && made.json.items[0].id;
    const sch = await C("POST", "/posts/schedule", { body: { item_id: cid } });
    if (!apex.item || !cid || sch.status !== 200) { throw new Error("tick setup failed " + JSON.stringify([apex.error && apex.error.json, made.status, sch.status])); }
    for (let i = 0; i < 4; i++) { p.clock = slot - MIN + i * 5 * MIN; await socialPublishTick(env, p.clock, p.deps); }
    const feed = (auth) => p.calls.filter((c) => c.method === "POST" && /\/feed$/.test(c.path) && c.auth === "Bearer " + auth);
    return { env, p, feed, ids: [apex.item.id, cid] };
}
{
    const w = await tickWorld();
    const a = w.feed(TOKENS.page)[0], c = w.feed(CLIENT_TOKEN)[0];
    t("old names only: both items published", rows(w.env, "SELECT status FROM sched_item ORDER BY business_id").map((r) => r.status), ["published", "published"]);
    t("old names only: Apex's post and the client's post both carry the proof of the OLD secret, as before", [a && a.body.appsecret_proof, c && c.body.appsecret_proof], [proofOf(APP_SECRET, TOKENS.page), proofOf(APP_SECRET, CLIENT_TOKEN)]);
}
{
    const w = await tickWorld(CLIENT_ENV);
    const a = w.feed(TOKENS.page)[0], c = w.feed(CLIENT_TOKEN)[0];
    t("client names set: both items published", rows(w.env, "SELECT status FROM sched_item ORDER BY business_id").map((r) => r.status), ["published", "published"]);
    t("client names set: Apex's post keeps the OLD secret's proof, the client's post gets the CLIENT secret's proof", [a && a.body.appsecret_proof, c && c.body.appsecret_proof], [proofOf(APP_SECRET, TOKENS.page), proofOf(CLIENT_SECRET, CLIENT_TOKEN)]);
    t("no secret or token is in any logged line of the tick", w.p.calls.filter((x) => JSON.stringify([x.url, x.body]).includes(CLIENT_SECRET)).length, 0);
}

finish();
