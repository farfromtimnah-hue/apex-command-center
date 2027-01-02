// Shared fakes for the CLIENT side social tests (not a test itself: the name does not start with test-).
// A real in memory SQLite with EVERY social migration, the real client router (worker/social-portal.mjs) wired the
// way worker/index.js wires it, fake sessions for every kind of caller, a fake Meta. No network, no real token.
import { makeEnv as schedEnv, platform as schedPlatform, routeDeps, read, T0, TOKENS, FB_PAGE, IG_UID, one, rows } from "./social-scheduler-test-kit.mjs";
import { portalSocialRoute } from "../worker/social-portal.mjs";
import { handleBsSocialInbox, handlePortalSocialInbox } from "../worker/social-inbox-routes.mjs";
import { handleBsSocialComments, handlePortalSocialComments } from "../worker/social-inbox-comment-routes.mjs";
import { handleBsSocialPosts, handlePortalSocialPosts } from "../worker/social-posts-routes.mjs";
import { handlePortalSocialConnect, connectReady } from "../worker/social-connect.mjs";
import { socialCards, socialRefresh, socialKitFor } from "../worker/social-stats.mjs";
import { handlePortalSocialYoutube, youtubeReleaseLeftovers } from "../worker/social-youtube-connect.mjs";

export const CLIENT = "test-client-temp-001";
export const CLIENT_B = "client-b-002";            // a second client business, listed only where a test says so
export const CLIENT_PAGE = "3333333333333333", CLIENT_IG = "17841400000000033";
export const CLIENT_TOKEN = "CLIENT-PAGE-TOKEN-FAKE-9";
export const B_PAGE = "4444444444444444", B_IG = "17841400000000044", B_TOKEN = "CLIENTB-PAGE-TOKEN-FAKE-8";
export const APP_SECRET = "APP-SECRET-FAKE-CONNECT-7";

// Every kind of caller. The header X-Test-User picks one; a staff email picks the staff user of the kit.
export const SESSIONS = {
    "client:test": { email: null, role: "client", client_id: CLIENT, username: "tester", login_role: "client", display_name: "Testing Client" },
    "client:b": { email: null, role: "client", client_id: CLIENT_B, username: "bowner", login_role: "client", display_name: "Client B" },
    "client:other": { email: null, role: "client", client_id: "client-other-9", username: "other", login_role: "client" },
    "client:apex": { email: null, role: "client", client_id: "apex", username: "sneaky", login_role: "client" },
    "client:empty": { email: null, role: "client", client_id: "", username: "empty", login_role: "client" },
    "client:seller": { email: null, role: "client", client_id: CLIENT, username: "sam", login_role: "seller", seller_name: "Sam" },
    "client:staffseat": { email: null, role: "client", client_id: CLIENT, username: "seat", login_role: "staff" },
    "client:ended": { email: null, role: "client", client_id: CLIENT, username: "tester", login_role: "client", access_ended: true },
    "client:render": { email: null, role: "client", client_id: CLIENT, username: "tester", login_role: "client", auth_method: "render" },
    "client:google": { email: "owner@gmail.test", role: "client", client_id: CLIENT }
};
export const NOT_ALLOWED = ["client:other", "client:apex", "client:empty", "client:seller", "client:staffseat", "client:ended", "client:render"];
export const STAFF_USERS = ["alice@x.test", "rafa@x.test", "nicole@x.test"];

const SOCIAL_MIGRATIONS = ["social_stats_3", "social_notes", "social_youtube", "social_inbox", "social_inbox_handoff", "social_collab", "social_inbox_comments_mentions", "2027-01-01_social_inbox_ids_per_business", "social_inbox_redesign", "social_client_connect", "social_client_youtube", "social_boost"];

export function makeClientEnv(extra, opts) {
    const o = opts || {};
    const env = schedEnv(Object.assign({
        SOCIAL_META_APP_SECRET: APP_SECRET, SOCIAL_META_WEBHOOK_VERIFY_TOKEN: "VERIFY-TOKEN-FAKE-2", SOCIAL_META_INBOX_TOKEN: "INBOX-TOKEN-FAKE-3",
        SOCIAL_INBOX_ENABLED: "1", SOCIAL_SYNC_ENABLED: "1"
    }, extra || {}));
    for (const m of SOCIAL_MIGRATIONS) { if (m === "social_client_connect" && o.noConnect) { continue; } if (m === "social_client_youtube" && (o.noConnect || o.noYoutube)) { continue; } if (m === "social_boost" && o.noBoost) { continue; } env.raw.exec(read("migrations/" + m + ".sql")); }
    // Who connected: only the social_connection columns of migrations/meta_connected_email.sql (the kit has no Lead Sync table). o.noEmailColumns leaves them out.
    if (!o.noEmailColumns) { env.raw.exec(read("migrations/meta_connected_email.sql").split("\n").filter((l) => /^ALTER TABLE social_connection /.test(l)).join("\n")); }
    env.raw.exec("CREATE TABLE client_logins (username TEXT PRIMARY KEY, client_id TEXT NOT NULL, role TEXT)");
    env.raw.exec("INSERT INTO client_logins VALUES ('tester', '" + CLIENT + "', 'client'), ('bowner', '" + CLIENT_B + "', 'client'), ('sam', '" + CLIENT + "', 'seller')");
    env.ASSETS.list = async (q) => ({ objects: Array.from(env.files.keys()).filter((k) => k.indexOf(q.prefix) === 0).map((key) => ({ key })), truncated: false });
    return env;
}

// A connected client business, the way worker/social-connect.mjs leaves it (the Page's own sealed token on both rows).
export function connectClient(env, business, o) {
    const x = Object.assign({ page: CLIENT_PAGE, ig: CLIENT_IG, token: CLIENT_TOKEN, sealed: true, name: "Client Test Page", handle: "clienttest" }, o || {});
    const scopes = JSON.stringify(x.scopes || ["pages_show_list", "pages_read_engagement", "pages_manage_metadata", "pages_messaging", "pages_manage_posts", "pages_read_user_content", "pages_manage_engagement", "read_insights", "instagram_basic", "instagram_manage_messages", "instagram_manage_comments", "instagram_manage_insights", "instagram_content_publish"]);
    const ins = env.raw.prepare("INSERT INTO social_connection (id, business_id, network, account_key, language, name, handle, account_id, sealed_token, scopes, state, page_id, token_kind, webhook_subscribed, connected_by, connected_at) VALUES (?, ?, ?, 'main', 'en', ?, ?, ?, ?, ?, 'connected', ?, 'page', 1, ?, ?)");
    ins.run(business + "-facebook", business, "facebook", x.name, null, x.page, x.sealed ? "sealed:" + x.token : null, scopes, x.page, "client:tester", new Date(T0).toISOString());
    ins.run(business + "-instagram", business, "instagram", x.handle, x.handle, x.ig, x.sealed ? "sealed:" + x.token : null, scopes, x.page, "client:tester", new Date(T0).toISOString());
    return { facebook: business + "-facebook", instagram: business + "-instagram" };
}

// The fake Meta of the scheduler kit, taught the two things a Page's own token is asked: "who are you" and the Page's Instagram account.
export function clientPlatform(env) {
    const p = schedPlatform();
    const inner = p.deps.fetch;
    const pages = { ["Bearer " + CLIENT_TOKEN]: { page: CLIENT_PAGE, ig: CLIENT_IG, handle: "clienttest" }, ["Bearer " + B_TOKEN]: { page: B_PAGE, ig: B_IG, handle: "clientb" } };
    const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: () => null } });
    p.sent = [];
    p.deps.fetch = async (url, o) => {
        const u = new URL(url);
        const auth = o && o.headers && o.headers.Authorization;
        const path = u.pathname.replace(/^\/v\d+\.\d+/, "");
        const mine = pages[auth];
        if (u.hostname === "graph.facebook.com" && mine) {
            if (path === "/me") { p.calls.push({ url: String(url), host: u.hostname, path, method: "GET", auth }); return reply({ id: mine.page }); }
            if (path === "/me/accounts") { p.calls.push({ url: String(url), host: u.hostname, path, method: "GET", auth }); return reply({ error: { code: 100, message: "a Page token cannot list Pages" } }, 400); }
            if (path === "/" + mine.ig && (o.method || "GET") === "GET") { p.calls.push({ url: String(url), host: u.hostname, path, method: "GET", auth }); return reply({ id: mine.ig, username: mine.handle, followers_count: 12, media_count: 3 }); }
            if (/\/messages$/.test(path)) { const body = JSON.parse(o.body); p.calls.push({ url: String(url), host: u.hostname, path, method: "POST", auth, body }); p.sent.push(body); return reply({ recipient_id: body.recipient.id, message_id: "m_client_" + p.sent.length }); }
        }
        return await inner(url, o);
    };
    p.alerts = []; p.pushes = [];
    p.deps.notify = async (e, msg) => { p.alerts.push(msg); };
    p.deps.push = async (e, emails, payload) => { p.pushes.push({ emails: emails.slice(), payload }); return { sent: emails.length }; };
    p.deps.now = () => p.clock || T0;
    return p;
}

// deps exactly as worker/index.js builds them for the client router (socialPortalDeps), with the fake sessions.
export function portalDeps(env, p, extra) {
    const base = routeDeps(env, Object.assign({}, p ? p.deps : {}, {
        authenticate: async (req) => {
            const who = req.headers.get("X-Test-User");
            if (!who) { return null; }
            if (SESSIONS[who]) { return Object.assign({}, SESSIONS[who]); }
            const r = env.raw.prepare("SELECT email, role FROM users WHERE email = ?").get(who);
            return r ? { email: r.email, role: r.role } : null;
        }
    }, extra || {}));
    base.social = { inbox: handlePortalSocialInbox, comments: handlePortalSocialComments, posts: handlePortalSocialPosts, connect: handlePortalSocialConnect, connectReady, cards: socialCards, refresh: socialRefresh,
        youtube: handlePortalSocialYoutube, kitFor: socialKitFor, youtubeRelease: youtubeReleaseLeftovers };
    return base;
}

// One call through the real client router. who: a SESSIONS key, a staff email, or null for signed out.
export async function portal(env, p, who, method, path, o) {
    const x = o || {};
    const headers = Object.assign({}, x.headers || {});
    if (who) { headers["X-Test-User"] = who; }
    let body;
    if (x.raw) { body = x.raw; headers["Content-Type"] = "application/octet-stream"; }
    else if (x.body !== undefined && method !== "GET") { body = JSON.stringify(x.body); headers["Content-Type"] = "application/json"; }
    const url = "https://api.x.test" + path + (x.query ? "?" + new URLSearchParams(x.query).toString() : "");
    const res = await portalSocialRoute(path, method, new Request(url, { method, headers, body }), env, portalDeps(env, p, x.deps));
    let json = null, text = "";
    try { text = await res.clone().text(); json = JSON.parse(text); } catch (e) { json = null; }
    return { status: res.status, json, text, res };
}

// The staff entries, called the way the staff routes call them, for any caller.
export async function staff(env, p, who, kind, action, o) {
    const x = o || {};
    const headers = {}; if (who) { headers["X-Test-User"] = who; }
    const method = x.method || (["list", "comments-list", "mentions-list", "media-file", "templates"].includes(action) ? "GET" : "POST");
    let body; if (x.body !== undefined && method !== "GET") { body = JSON.stringify(x.body); headers["Content-Type"] = "application/json"; }
    const req = new Request("https://api.x.test/api/bs/social/x" + (x.query ? "?" + new URLSearchParams(x.query).toString() : ""), { method, headers, body });
    const deps = portalDeps(env, p, x.deps);
    const res = kind === "inbox" ? await handleBsSocialInbox(req, env, action, deps, x.extra) : kind === "comments" ? await handleBsSocialComments(req, env, action, deps) : await handleBsSocialPosts(req, env, action, deps, x.extra);
    let json = null, text = "";
    try { text = await res.clone().text(); json = JSON.parse(text); } catch (e) { json = null; }
    return { status: res.status, json, text };
}

export { one, rows, T0, TOKENS, FB_PAGE, IG_UID, read };
