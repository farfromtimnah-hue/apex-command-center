// A CLIENT business connects its OWN YouTube channel: the wall, the Google connect with PKCE, the channel confirmation,
// Disconnect and deletion, the isolation from the Facebook and Instagram side, the numbers tick and the scheduled upload.
// Real worker modules and migrations on an in memory SQLite database, a FAKE Google, a fake R2. No network, no real token.
//   node scripts/test-social-youtube-client.mjs
import vm from "node:vm";
import { createHash } from "node:crypto";
import { t, finish, logged, MIN, HOUR, DAY, mp4Bytes, jpegBytes, localOf, call, upload, enable } from "./social-scheduler-test-kit.mjs";
import { makeClientEnv, connectClient, clientPlatform, portal, portalDeps, CLIENT, CLIENT_B, CLIENT_TOKEN, NOT_ALLOWED, STAFF_USERS, one, rows, T0, read } from "./social-client-test-kit.mjs";
import * as yc from "../worker/social-youtube-connect.mjs";
import { youtubeSignState, youtubeReadState, youtubeKeep, YT_REDIRECT, YT_AUTH_URL, YT_REFUSED_DAYS } from "../worker/social-youtube.mjs";
import { socialTick, socialCards, socialYoutubeStart, socialYoutubeCallback, socialKitFor } from "../worker/social-stats.mjs";
import { socialPublishTick, approverOk } from "../worker/social-publish-tick.mjs";
import { eraseSocialBusiness, SOCIAL_ERASE_TABLES, YOUTUBE_KEEP, socialTablesOf } from "../worker/social-erase.mjs";
import { deleteInboxConnectionData } from "../worker/social-inbox.mjs";
import { CLIENT_UPLOAD_BYTES_CAP, CLIENT_STATS_WRITE_CAP, SOCIAL_CLIENT_BUSINESSES } from "../worker/social-business.mjs";
import { MEDIA_LIMITS } from "../worker/social-media.mjs";
import { PORTAL_SOCIAL_ROUTES, portalSocialKnown } from "../worker/social-portal.mjs";
import { REASONS } from "../worker/social-publish.mjs";

const { youtubeClientCallback, youtubeClientReadState, youtubeClientSignState, youtubePendingCleanup, eraseYoutubeBusiness, YT_CLIENT_SCOPES, APEX_OWN_CHANNEL_IDS, cleanChannelText } = yc;
const iso = (ms) => new Date(ms).toISOString();
const APEX_CH = { en: "UCBcPOoqW7t_Rn7skFw0UniQ", pt: "UCaKSUu2Xz_aXDnQ5tRr0jIA" };
const CLIENT_CH = "UC" + "c".repeat(22), B_CH = "UC" + "b".repeat(22), OTHER_CH = "UC" + "o".repeat(22);
const S = {
    secret: "GOOGLE-SECRET-FAKE-15", code: "GOODCODE-FAKE-16", apexRefresh: "REFRESH-APEX-FAKE-11", apexAccess: "ACCESS-APEX-FAKE-12",
    refresh: "REFRESH-CLIENT-FAKE-13", access: "ACCESS-CLIENT-FAKE-14", bRefresh: "REFRESH-B-FAKE-17", bAccess: "ACCESS-B-FAKE-18", session: "SESSION-FAKE-19"
};
const SESSION_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status&upload_id=" + S.session;
const SECRET_WORDS = Object.values(S).concat([CLIENT_TOKEN]);
const seen = [];          // every answer a client got, every redirect address
const YT_TABLES = ["social_youtube_auth", "social_youtube_report", "social_youtube_revoke", "social_youtube_pending", "sched_youtube_post"];

// ---- the environment: the client kit, the Google client, Apex's own two channels connected -------------------------------
function makeEnv(extra, opts) {
    const env = makeClientEnv(Object.assign({ YOUTUBE_CLIENT_ID: "client-id-x.apps.googleusercontent.com", YOUTUBE_CLIENT_SECRET: S.secret, TOKEN_ENC_KEY: Buffer.alloc(32, 7).toString("base64") }, extra || {}), opts);
    env.raw.prepare("UPDATE social_connection SET sealed_refresh = ?, scopes = ?, state = 'connected' WHERE business_id = 'apex' AND network = 'youtube'").run("sealed:" + S.apexRefresh, YT_CLIENT_SCOPES.join(" "));
    return env;
}
// ---- a fake Google, on top of the client kit's fake Meta -----------------------------------------------------------------
function google(env, o) {
    const g = clientPlatform(env);
    Object.assign(g, {
        gcalls: [], tokenCalls: [], revoked: [], revokeMode: "ok", exchange: "ok", noRefresh: false, challenge: null, code: S.code,
        grant: YT_CLIENT_SCOPES.slice(), issue: { refresh: S.refresh, access: S.access },
        tokens: { [S.apexRefresh]: S.apexAccess, [S.refresh]: S.access, [S.bRefresh]: S.bAccess }, dead: [],
        owns: { [S.apexAccess]: [{ id: APEX_CH.en, title: "Apex Business System", handle: "@apexbusinesssystem" }, { id: APEX_CH.pt, title: "Apex Business System BR", handle: "@apexbr" }], [S.access]: [{ id: CLIENT_CH, title: "Client Channel\u202e\u200b", handle: "@client.chan" }], [S.bAccess]: [{ id: B_CH, title: "B Channel", handle: "@bchan" }] },
        videoIds: { [S.access]: ["vidCLIENT01"], [S.apexAccess]: ["vidAPEX0001"], [S.bAccess]: [] }, uploads: [], putFails: null
    }, o || {});
    const inner = g.deps.fetch;
    const reply = (body, status, headers) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, text: async () => (typeof body === "string" ? body : JSON.stringify(body)), headers: { get: (k) => (headers && headers[String(k).toLowerCase()]) || null } });
    g.deps.fetch = async (url, init) => {
        const u = new URL(url), method = (init && init.method) || "GET";
        const googleHost = /(^|\.)googleapis\.com$|^accounts\.google\.com$/.test(u.hostname);
        if (!googleHost) { return await inner(url, init); }
        const auth = (init && init.headers && init.headers.Authorization) || "";
        const access = auth.replace(/^Bearer /, "");
        g.gcalls.push({ url: String(url), host: u.hostname, path: u.pathname, method, auth, body: init && typeof init.body === "string" ? init.body : null, query: u.search });
        if (u.href.split("?")[0] === "https://oauth2.googleapis.com/token") {
            const params = Object.fromEntries(new URLSearchParams((init && init.body) || ""));
            g.tokenCalls.push({ method, inUrl: u.search.length > 1, params });
            if (params.client_secret !== S.secret || params.client_id !== env.YOUTUBE_CLIENT_ID) { return reply({ error: "invalid_client" }, 401); }
            if (params.grant_type === "authorization_code") {
                const sum = createHash("sha256").update(String(params.code_verifier || "")).digest("base64url");
                if (g.exchange !== "ok" || params.code !== g.code || params.redirect_uri !== YT_REDIRECT || sum !== g.challenge) { return reply({ error: "invalid_grant" }, 400); }
                const out = { access_token: g.issue.access, expires_in: 3599, scope: g.grant.join(" "), token_type: "Bearer" };
                if (!g.noRefresh) { out.refresh_token = g.issue.refresh; }
                return reply(out);
            }
            if (params.grant_type === "refresh_token") {
                if (g.dead.includes(params.refresh_token) || !g.tokens[params.refresh_token]) { return reply({ error: "invalid_grant" }, 400); }
                return reply({ access_token: g.tokens[params.refresh_token] });
            }
            return reply({ error: "unsupported_grant_type" }, 400);
        }
        if (u.href.split("?")[0] === "https://oauth2.googleapis.com/revoke") {
            const token = new URLSearchParams((init && init.body) || "").get("token");
            if (g.revokeMode === "down") { throw new Error("network down"); }
            if (g.revokeMode === "refuse") { return reply({ error: "server_error" }, 503); }
            g.revoked.push(token); g.dead.push(token);
            return reply({});
        }
        const mine = g.owns[access];
        if (!mine) { return reply({ error: { code: 401, status: "UNAUTHENTICATED" } }, 401); }
        if (u.hostname === "www.googleapis.com" && u.pathname === "/youtube/v3/channels") {
            if (g.channelsFail) { return reply({ error: { code: 500 } }, 500); }
            return reply({ items: mine.map((c) => ({ id: c.id, snippet: { title: c.title, customUrl: c.handle }, statistics: { subscriberCount: "41", viewCount: "717", videoCount: "2" }, contentDetails: { relatedPlaylists: { uploads: "UU-" + c.id } } })) });
        }
        if (u.hostname === "www.googleapis.com" && u.pathname === "/youtube/v3/playlistItems") { return reply({ items: (g.videoIds[access] || []).map((id) => ({ contentDetails: { videoId: id }, snippet: { title: "x", resourceId: { videoId: id } } })) }); }
        if (u.hostname === "www.googleapis.com" && u.pathname === "/youtube/v3/videos") {
            return reply({ items: u.searchParams.get("id").split(",").map((id) => ({ id, snippet: { title: "Video " + id, publishedAt: "2026-12-21T12:00:00Z", thumbnails: { medium: { url: "https://i.ytimg.com/vi/" + id + "/m.jpg" } } }, statistics: { viewCount: "9", likeCount: "1", commentCount: "0" } })) });
        }
        if (u.hostname === "youtubeanalytics.googleapis.com") {
            const dims = u.searchParams.get("dimensions") || "", metrics = u.searchParams.get("metrics").split(",");
            const head = (dims ? dims.split(",") : []).concat(metrics);
            const first = { day: "2026-12-24", video: (g.videoIds[access] || [])[0], elapsedVideoTimeRatio: 0.01 };
            return reply({ columnHeaders: head.map((name) => ({ name })), rows: [head.map((h) => (h in first ? first[h] : metrics.includes(h) ? 5 : "X"))] });
        }
        if (u.hostname === "youtubereporting.googleapis.com") {
            if (u.pathname === "/v1/jobs" && method === "GET") { return reply({ jobs: [] }); }
            if (u.pathname === "/v1/jobs" && method === "POST") { return reply({ id: "job-1", reportTypeId: "channel_reach_basic_a1" }); }
            return reply({ reports: [] });
        }
        if (u.hostname === "www.googleapis.com" && u.pathname === "/upload/youtube/v3/videos" && method === "POST") { return reply({}, 200, { location: SESSION_URL }); }
        if (String(url) === SESSION_URL && method === "PUT") {
            if (g.putFails) { return reply(g.putFails.body, g.putFails.status); }
            g.uploads.push({ auth, channel: mine[0].id });
            return reply({ id: "vidNEW00001", kind: "youtube#video" });
        }
        return reply({ error: { code: 404 } }, 404);
    };
    return g;
}
const Y = async (env, g, who, method, path, o) => { const r = await portal(env, g, who, method, "/api/portal/social/youtube" + path, o); if (who && /^client:/.test(who)) { seen.push(r.text); } return r; };
const callback = async (env, g, q) => {
    const res = await youtubeClientCallback(new Request(YT_REDIRECT + "?" + new URLSearchParams(q).toString()), env, portalDeps(env, g));
    if (!res) { return { staff: true }; }
    const text = await res.clone().text(); const location = res.headers.get("Location") || "";
    seen.push(text + " " + location);
    return { status: res.status, location, text, word: location ? new URL(location).searchParams.get("social_youtube") : null };
};
const stateOf = (url) => new URL(url).searchParams.get("state");
async function upToChannels(env, g, who) {
    const s = await Y(env, g, who || "client:test", "POST", "/start", { body: {} });
    g.challenge = new URL(s.json.url).searchParams.get("code_challenge");
    const cb = await callback(env, g, { code: g.code, state: stateOf(s.json.url) });
    const channels = cb.word && /^[0-9a-f-]{36}$/.test(cb.word) ? await Y(env, g, who || "client:test", "GET", "/channels", { query: { pending: cb.word } }) : null;
    return { start: s, cb, pending: cb.word, channels };
}
async function connectYoutube(env, g, who, o) {
    const u = await upToChannels(env, g, who);
    const pick = await Y(env, g, who || "client:test", "POST", "/pick", { body: Object.assign({ pending: u.pending, channel: u.channels.json.channels[0].key }, o || {}) });
    return Object.assign(u, { pick });
}
// The pending row a return code opens (the code itself is stored nowhere: only its hash).
const rowOf = (env, code) => one(env, "SELECT * FROM social_youtube_pending WHERE state_hash = ?", createHash("sha256").update("back:" + code).digest("hex"));
const ytConn = (env, business) => one(env, "SELECT * FROM social_connection WHERE business_id = ? AND network = 'youtube'", business);
const tablesWithBusiness = (env) => rows(env, "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'social_%' OR name LIKE 'sched_%')").map((r) => r.name).filter((n) => rows(env, "PRAGMA table_info(" + n + ")").some((c) => c.name === "business_id"));
const countsOf = (env, business) => JSON.stringify(Object.fromEntries(tablesWithBusiness(env).map((n) => [n, env.raw.prepare("SELECT COUNT(*) n FROM " + n + " WHERE business_id = ?").get(business).n])));
const withList = async (list, fn) => { const keep = SOCIAL_CLIENT_BUSINESSES.slice(); SOCIAL_CLIENT_BUSINESSES.length = 0; list.forEach((x) => SOCIAL_CLIENT_BUSINESSES.push(x)); try { return await fn(); } finally { SOCIAL_CLIENT_BUSINESSES.length = 0; keep.forEach((x) => SOCIAL_CLIENT_BUSINESSES.push(x)); } };
const tickDeps = (g) => Object.assign({}, g.deps, { linkSecret: "LINK", mediaOrigin: "https://api.x.test" });
// One file through the client's own upload routes. Returns the media id.
async function clientUpload(env, g, bytes, who) {
    const s = await portal(env, g, who || "client:test", "POST", "/api/portal/social/media/start", { body: { bytes: bytes.length, parts: 1 } });
    if (s.status !== 200) { return { error: s }; }
    const id = s.json.media_id;
    const p = await portal(env, g, who || "client:test", "POST", "/api/portal/social/media/part", { query: { id, n: "1" }, raw: bytes });
    const f = await portal(env, g, who || "client:test", "POST", "/api/portal/social/media/finish", { body: { media_id: id, parts: [p.json.part] } });
    return f.status === 200 ? { id } : { error: f };
}
const SLOT = T0 + 2 * HOUR;
async function clientVideo(env, g, who, o) {
    const x = o || {};
    const vid = x.media || (await clientUpload(env, g, mp4Bytes(9000), who)).id;
    const created = await portal(env, g, who || "client:test", "POST", "/api/portal/social/posts", { body: { title: "yt", scheduled_local: localOf(SLOT), items: [], youtube: [{ made_for_kids: false, language: x.language || "en", title: "How we work", description: "Our first video.", media_ids: [vid] }] } });
    if (created.status !== 200) { return { error: created }; }
    seen.push(created.text);
    const id = created.json.youtube[0].id;
    if (x.draft) { return { id, vid }; }
    const sch = await portal(env, g, who || "client:test", "POST", "/api/portal/social/posts/schedule", { body: { item_id: id } });
    seen.push(sch.text);
    return { id, vid, schedule: sch };
}
const item = (env, id) => one(env, "SELECT * FROM sched_item WHERE id = ?", id);

// ============ PHASE 1: the migration, the registry, the erase list ====================================================
{
    const text = read("migrations/social_client_youtube.sql"), body = text.replace(/--.*$/gm, "");
    const env = makeEnv();
    env.raw.exec(text);
    t("the migration runs twice", true, true);
    t("it only adds: no DROP, ALTER, DELETE, UPDATE, INSERT or REPLACE; every create is IF NOT EXISTS", [/\b(DROP|ALTER|DELETE|UPDATE|INSERT|REPLACE)\b/i.test(body), (body.match(/CREATE (TABLE|INDEX)/gi) || []).length, (body.match(/CREATE (TABLE|INDEX) IF NOT EXISTS/gi) || []).length], [false, 3, 3]);
    t("the header carries the apply command for the real database", text.includes("CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_client_youtube.sql"), true);
    t("the pending table has exactly the columns of the plan", rows(env, "PRAGMA table_info(social_youtube_pending)").map((c) => c.name + (c.notnull ? "!" : "") + (c.pk ? "*" : "")), ["id*", "business_id!", "user_ref!", "state_hash!", "verifier_sealed!", "sealed_channels", "expires_at!", "created_at!", "used_at"]);
    t("the byte counter is one row per business per day", rows(env, "PRAGMA table_info(social_usage_bytes)").map((c) => c.name + (c.pk ? "*" + c.pk : "")), ["business_id*1", "day*2", "bytes"]);
    t("the pending table has its index on business and expiry", rows(env, "PRAGMA index_list(social_youtube_pending)").some((i) => i.name === "idx_social_youtube_pending_business"), true);
    const reg = JSON.parse(read("data/deletion-registry-v1.json")).tables;
    t("both new tables are in the deletion registry, exactly like the tables before them", ["social_youtube_pending", "social_usage_bytes"].map((n) => reg[n]), [1, 2].map(() => ({ action: "delete", where: "business_id = ?1", order: 50 })));
    t("both new tables are on the erase list, and the list still follows the registry", [["social_youtube_pending", "social_usage_bytes"].every((n) => SOCIAL_ERASE_TABLES.includes(n)), SOCIAL_ERASE_TABLES.filter((n) => !socialTablesOf(reg).includes(n)), socialTablesOf(reg).filter((n) => !SOCIAL_ERASE_TABLES.includes(n))], [true, [], []]);
    t("every social table with a business_id is on the erase list (a table walk)", tablesWithBusiness(env).filter((n) => !SOCIAL_ERASE_TABLES.includes(n) && n !== "social_inbox_deletion"), []);
    t("every table the Meta erase treats specially for YouTube is a real table on the erase list", Object.keys(YOUTUBE_KEEP).filter((n) => !SOCIAL_ERASE_TABLES.includes(n)), []);
    t("the upload byte share is two files of the largest size Apex stores (600 MB a day)", [CLIENT_UPLOAD_BYTES_CAP, CLIENT_UPLOAD_BYTES_CAP === 2 * MEDIA_LIMITS.videoMaxBytes], [629145600, true]);
    t("wrangler.toml gained no switch for this build", /YOUTUBE_CLIENT|CLIENT_YOUTUBE|SOCIAL_YOUTUBE/i.test(read("wrangler.toml").replace(/^#.*$/gm, "")), false);
}
// before the migration: "Not available yet", never a 500
{
    const env = makeEnv({}, { noYoutube: true }), g = google(env);
    const st = await Y(env, g, "client:test", "GET", "/state");
    const others = [await Y(env, g, "client:test", "POST", "/start", { body: {} }), await Y(env, g, "client:test", "GET", "/channels", { query: { pending: "x" } }), await Y(env, g, "client:test", "POST", "/pick", { body: {} }), await Y(env, g, "client:test", "POST", "/disconnect", { body: { confirm: true } })];
    t("before the migration: the state says not available and every other YouTube route answers Not available yet (503)", [st.status, st.json.available, st.json.connected, others.map((r) => r.status), others.every((r) => r.json.error_en === "Not available yet.")], [200, false, false, [503, 503, 503, 503], true]);
    const up = await portal(env, g, "client:test", "POST", "/api/portal/social/media/start", { body: { bytes: 4096, parts: 1 } });
    t("before the migration a client's upload says Not available yet, and Apex's own upload works as always", [up.status, (await upload(env, jpegBytes(4096))).media.kind], [503, "image"]);
    const cb = await callback(env, g, { code: "x", state: await youtubeClientSignState(env, { k: "c", p: "11111111-1111-4111-8111-111111111111", b: CLIENT, u: "a".repeat(32), n: "b".repeat(64), t: T0 }) });
    t("before the migration the callback shows the plain page (503) and the timer does nothing", [cb.status, (await youtubePendingCleanup(env, g.deps, T0)).removed], [503, 0]);
}

// ============ PHASE 1: the route matrix ================================================================================
const NEW_ROUTES = [["POST", "/start"], ["GET", "/channels"], ["POST", "/pick"], ["POST", "/disconnect"], ["GET", "/state"]];
{
    const env = makeEnv(), g = google(env);
    t("the five client YouTube routes are on the ONE route list, and the client allowlist knows them", [NEW_ROUTES.every(([m, p]) => PORTAL_SOCIAL_ROUTES.some((r) => r[0] === m && r[1] === "/youtube" + p && r[2] === "youtube")), NEW_ROUTES.every(([m, p]) => portalSocialKnown("/api/portal/social/youtube" + p, m)), PORTAL_SOCIAL_ROUTES.filter((r) => r[2] === "youtube").length], [true, true, 5]);
    const matrix = {};
    const callers = [null].concat(STAFF_USERS, NOT_ALLOWED, ["client:b"]);
    const bad = [];
    for (const [method, path] of NEW_ROUTES) {
        for (const who of callers) {
            const r = await Y(env, g, who, method, path, { body: { confirm: true, business_id: CLIENT }, query: { pending: "x", business_id: CLIENT } });
            const want = who === null ? 401 : 403;
            if (r.status !== want) { bad.push(method + " " + path + " " + who + " " + r.status); }
        }
        const ok = await Y(env, g, "client:test", method, path, { body: {}, query: { pending: "x" } });
        matrix[path] = ok.status;
    }
    t("every new client route: signed out 401; staff (alice, rafa, developer) 403; a client not on the list, a client whose id is apex, an empty id, a salesperson, a staff seat, an ended account and a print token 403", bad, []);
    t("the owner login of the listed test client gets in (the answers are the route's own, never 401, 403 or 404)", matrix, { "/start": 200, "/channels": 410, "/pick": 400, "/disconnect": 400, "/state": 200 });
    t("a wrong method is refused, and an unknown YouTube route is 404 for a client and 401 signed out", [(await Y(env, g, "client:test", "GET", "/start")).status, (await Y(env, g, "client:test", "POST", "/erase", { body: {} })).status, (await Y(env, g, null, "POST", "/erase", { body: {} })).status, (await Y(env, g, "client:test", "POST", "/refresh", { body: {} })).status], [404, 404, 401, 404]);
    // a forged business in the body, the query and the headers is ignored
    const s = await Y(env, g, "client:test", "POST", "/start", { body: { business_id: "apex", business: "apex", client_id: CLIENT_B }, query: { business_id: "apex" }, headers: { "X-Business-Id": "apex", "X-Client-Id": CLIENT_B } });
    const st = await youtubeClientReadState(env, stateOf(s.json.url), T0);
    t("a forged business in the body, the query and the headers is ignored: the state and the pending row name the caller's own business", [st.b, rows(env, "SELECT DISTINCT business_id FROM social_youtube_pending").map((r) => r.business_id)], [CLIENT, [CLIENT]]);
    const lim = makeEnv({ SOCIAL_LIMITER: { limit: async () => ({ success: false }) } });
    t("start, pick and disconnect are rate limited per business; the state and the channel list are not", [(await Y(lim, g, "client:test", "POST", "/start", { body: {} })).status, (await Y(lim, g, "client:test", "POST", "/pick", { body: {} })).status, (await Y(lim, g, "client:test", "POST", "/disconnect", { body: { confirm: true } })).status, (await Y(lim, g, "client:test", "GET", "/state")).status, (await Y(lim, g, "client:test", "GET", "/channels", { query: { pending: "x" } })).status], [429, 429, 429, 200, 410]);
    const down = makeEnv({ SOCIAL_LIMITER: { limit: async () => { throw new Error("counter unreachable"); } } });
    t("a counter that cannot be reached lets the call through (fail open), and nothing is counted in D1 per attempt", [(await Y(down, g, "client:test", "POST", "/start", { body: {} })).status, rows(down, "SELECT name FROM sqlite_master WHERE name LIKE '%attempt%' OR name LIKE '%rate%'").length], [200, 0]);
}

// ============ PHASE 2: start ============================================================================================
{
    const env = makeEnv(), g = google(env);
    const s = await Y(env, g, "client:test", "POST", "/start", { body: {} });
    const u = new URL(s.json.url);
    const q = Object.fromEntries(u.searchParams);
    t("start answers with ONLY the Google address", [s.status, Object.keys(s.json), u.origin + u.pathname === YT_AUTH_URL], [200, ["url"], true]);
    t("the address holds exactly the pinned parameters", [Object.keys(q).sort(), q.client_id, q.redirect_uri, q.response_type, q.scope, q.access_type, q.prompt, q.include_granted_scopes, q.code_challenge_method, "login_hint" in q],
        [["access_type", "client_id", "code_challenge", "code_challenge_method", "include_granted_scopes", "prompt", "redirect_uri", "response_type", "scope", "state"], env.YOUTUBE_CLIENT_ID, YT_REDIRECT, "code", YT_CLIENT_SCOPES.join(" "), "offline", "consent select_account", "false", "S256", false]);
    const row = one(env, "SELECT * FROM social_youtube_pending");
    const verifier = String(row.verifier_sealed).replace(/^sealed:/, "");
    t("PKCE: the verifier is 64 random bytes in base64url (86 characters), kept sealed, and the challenge is its S256", [/^[A-Za-z0-9_-]{86}$/.test(verifier), row.verifier_sealed.indexOf("sealed:") === 0, q.code_challenge === createHash("sha256").update(verifier).digest("base64url")], [true, true, true]);
    t("the address holds no secret, no verifier, no token and not the login name", [s.json.url.includes(S.secret), s.json.url.includes(verifier), /tester/.test(s.json.url), /refresh|access_token/i.test(s.json.url)], [false, false, false, false]);
    const st = await youtubeClientReadState(env, q.state, T0);
    t("the state is signed and binds k = c, the pending id, the business, a hash of the user, the nonce and the time", [st.k, st.p === row.id, st.b, /^[0-9a-f]{32}$/.test(st.u), /^[0-9a-f]{64}$/.test(st.n), st.t, row.state_hash === createHash("sha256").update(st.n).digest("hex"), row.user_ref, Date.parse(row.expires_at) - T0, row.sealed_channels, row.used_at], ["c", true, CLIENT, true, true, T0, true, "client:tester", 10 * MIN, null, null]);
    for (let i = 0; i < 6; i++) { await Y(env, g, "client:test", "POST", "/start", { body: {} }); }
    t("at most five connects wait at once for one business", [(await Y(env, g, "client:test", "POST", "/start", { body: {} })).status, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n], [429, 5]);
    g.clock = T0 + 11 * MIN;
    t("expired connects are cleared for that business at the next start", [(await Y(env, g, "client:test", "POST", "/start", { body: {} })).status, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n], [200, 1]);
    const bare = makeEnv({ YOUTUBE_CLIENT_SECRET: "" });
    const no = await Y(bare, g, "client:test", "POST", "/start", { body: {} });
    t("without the Google client the screen says not set up, in both languages", [no.status, no.json.error_en, no.json.error_pt, (await Y(bare, g, "client:test", "GET", "/state")).json.available], [409, "YouTube is not set up in Apex yet.", "O YouTube ainda não está configurado no Apex.", false]);
}

// ============ PHASE 2: the scope list (static) ===========================================================================
{
    const src = read("worker/social-youtube-connect.mjs");
    t("the new file names exactly the three permissions, and no other (no wider YouTube permission anywhere in it)", [Array.from(new Set(src.match(/auth\/[a-z.\-]+/g) || [])).sort(), YT_CLIENT_SCOPES, /force-ssl|youtubepartner|auth\/youtube["']|yt-analytics-monetary/.test(src)],
        [["auth/youtube.readonly", "auth/youtube.upload", "auth/yt-analytics.readonly"], ["https://www.googleapis.com/auth/youtube.readonly", "https://www.googleapis.com/auth/yt-analytics.readonly", "https://www.googleapis.com/auth/youtube.upload"], false]);
    t("the existing staff file still names only the two read permissions", (read("worker/social-youtube.mjs").match(/auth\/[a-z.\-]+/g) || []).sort(), ["auth/youtube.readonly", "auth/yt-analytics.readonly"]);
    t("the redirect address is ONE constant, used by both connects", [(src.match(/https:\/\/apex-api\.farfromtimnah\.workers\.dev/g) || []).length, (read("worker/social-youtube.mjs").match(/api\/bs\/social\/google\/callback/g) || []).length, /redirect_uri: YT_REDIRECT/.test(src)], [0, 1, true]);
    t("no AI service is reachable from the YouTube code", /env\.AI\b|anthropic|claude|gemini|openai|x\.ai/i.test(src + read("worker/social-youtube.mjs") + read("worker/social-youtube-publish.mjs")), false);
    t("nothing is stored in the browser's storage by this module, and its ONE log line prints a short cleaned code word only", [/localStorage|sessionStorage/.test(src), (src.match(/console\./g) || []).length, /const log = \(what, code\) => console\.log\("youtube client connect " \+ what \+ ": " \+ String\(code === undefined \|\| code === null \? "" : code\)\.replace\(\/\[\^A-Za-z0-9 _\.:-\]\/g, ""\)\.slice\(0, 60\)\);/.test(src)], [false, 1, true]);
    t("Apex's own two channel ids are refused by value", APEX_OWN_CHANNEL_IDS, [APEX_CH.en, APEX_CH.pt]);
    t("channel text is cleaned: no bidi override, no zero width, no control character, capped", [cleanChannelText("Client\u202e Chan\u200b\u0000nel", 80), cleanChannelText("x".repeat(200), 80).length], ["Client Channel", 80]);
}

// ============ PHASE 2: the state ========================================================================================
{
    const env = makeEnv(), g = google(env);
    const s = await Y(env, g, "client:test", "POST", "/start", { body: {} });
    g.challenge = new URL(s.json.url).searchParams.get("code_challenge");
    const state = stateOf(s.json.url);
    const flip = state.slice(0, -2) + (state.slice(-2) === "AA" ? "BB" : "AA");
    const parts = state.split(".");
    const other = Buffer.from(JSON.stringify(Object.assign(JSON.parse(Buffer.from(parts[0], "base64url").toString()), { b: "apex" }))).toString("base64url") + "." + parts[1];
    const before = g.gcalls.length;
    t("a forged state, a changed payload, no state and junk get the plain not valid page and reach neither Google nor a pending row", [(await callback(env, g, { code: g.code, state: flip })).status, (await callback(env, g, { code: g.code, state: other })).status, (await callback(env, g, { code: g.code })).status, (await callback(env, g, { code: g.code, state: "" })).status, g.gcalls.length - before, one(env, "SELECT state_hash FROM social_youtube_pending").state_hash === "spent"], [400, 400, 400, 400, 0, false]);
    const page = await callback(env, g, { code: g.code, state: flip });
    t("the plain page says so in both languages, carries no script and nothing of the request", [/not valid or has expired/.test(page.text), /n&atilde;o &eacute; v&aacute;lido ou expirou/.test(page.text), /<script|GOODCODE|state=/.test(page.text), page.location], [true, true, false, ""]);
    // a state of another business for this business's pending row
    const mineRow = one(env, "SELECT * FROM social_youtube_pending");
    const stolen = await youtubeClientSignState(env, { k: "c", p: mineRow.id, b: CLIENT_B, u: "a".repeat(32), n: "b".repeat(64), t: T0 });
    t("a state that names another business finds no pending row (plain page, nothing asked of Google)", [(await callback(env, g, { code: g.code, state: stolen })).status, g.gcalls.length - before], [400, 0]);
    // expired
    g.clock = T0 + 11 * MIN;
    t("a state older than 10 minutes is refused", (await callback(env, g, { code: g.code, state })).status, 400);
    g.clock = T0;
    // single use
    const first = await callback(env, g, { code: g.code, state });
    const again = await callback(env, g, { code: g.code, state });
    t("the state works once: the second visit gets the plain page and makes no second exchange", [first.status, /^[0-9a-f-]{36}$/.test(first.word), again.status, g.tokenCalls.filter((c) => c.params.grant_type === "authorization_code").length], [302, true, 400, 1]);
    // a staff state on the client path, and a client state on the staff path
    const staffStart = await socialYoutubeStart(env, "apex", "apex-youtube-en", "Alice", T0);
    const staffState = stateOf(staffStart.auth_url);
    t("a staff state is not the client callback's: it hands the visit on (null), and the client reader refuses it", [(await callback(env, g, { code: "x", state: staffState })).staff, await youtubeClientReadState(env, staffState, T0), (await callback(env, g, { code: "x", state: "nope" })).staff], [true, null, true]);
    const s2 = await Y(env, g, "client:test", "POST", "/start", { body: {} });
    const clientState = stateOf(s2.json.url);
    const apexBefore = JSON.stringify(ytConn(env, "apex"));
    const onStaff = await socialYoutubeCallback(env, g.deps, { code: g.code, state: clientState }, T0);
    t("a client state is refused by the staff callback and by the staff reader; nothing of Apex changes", [onStaff.result, await youtubeReadState(env, clientState, T0), JSON.stringify(ytConn(env, "apex")) === apexBefore], ["expired", null, true]);
    t("a state signed with the staff key but saying k = c is refused by the client reader (its own key label)", await youtubeClientReadState(env, await youtubeSignState(env, { k: "c", p: mineRow.id, b: CLIENT, u: "a".repeat(32), n: "b".repeat(64), t: T0, e: T0 + MIN }), T0), null);
}

// ============ PHASE 2: the exchange =====================================================================================
{
    const env = makeEnv(), g = google(env);
    const u = await upToChannels(env, g);
    const ex = g.tokenCalls.filter((c) => c.params.grant_type === "authorization_code")[0];
    const row = rowOf(env, u.pending);
    t("the code, the verifier and the client secret go in the POST body only, never in an address", [ex.method, ex.inUrl, Object.keys(ex.params).sort(), g.gcalls.filter((c) => c.query.includes(S.secret) || c.query.includes(g.code) || c.query.includes(ex.params.code_verifier)).length], ["POST", false, ["client_id", "client_secret", "code", "code_verifier", "grant_type", "redirect_uri"], 0]);
    t("the access token goes to Google in the Authorization header only, to read which channel this is", g.gcalls.filter((c) => c.path === "/youtube/v3/channels").map((c) => [c.auth, c.query.includes(S.access), /part=id(%2C|,)snippet/.test(c.query), /mine=true/.test(c.query)]), [["Bearer " + S.access, false, true, true]]);
    t("back in the portal with one word: a fresh one time return code (NOT the pending id, which the state shows), never Google's code or a token; only the hash of the return code is stored", [u.cb.status, u.cb.location.split("?")[0], /^[0-9a-f-]{36}$/.test(u.cb.word) && u.cb.word !== row.id, JSON.stringify(rows(env, "SELECT * FROM social_youtube_pending")).includes(u.cb.word), SECRET_WORDS.concat([g.code]).some((w) => u.cb.location.includes(w))], [302, "https://apex.resonateai.online/portal.html", true, false, false]);
    const sealed = JSON.parse(String(row.sealed_channels).replace(/^sealed:/, ""));
    t("the refresh token waits sealed with the channel; the access token is stored nowhere", [row.sealed_channels.indexOf("sealed:") === 0, sealed.refresh, sealed.channels, JSON.stringify(rows(env, "SELECT * FROM social_youtube_pending")).includes(S.access), JSON.stringify(rows(env, "SELECT * FROM social_connection")).includes(S.access)], [true, S.refresh, [{ id: CLIENT_CH, title: "Client Channel", handle: "client.chan" }], false, false]);
    t("the channel list shows a cleaned title and an opaque key only: no channel id, no token", [u.channels.status, u.channels.json.channels.map((c) => [c.title, c.handle, /^[0-9a-f]{24}$/.test(c.key)]), u.channels.text.includes(CLIENT_CH), u.channels.text.includes(S.refresh)], [200, [["Client Channel", "client.chan", true]], false, false]);
    t("another login of the same business, another business and a stranger cannot read or use this pending record", [(await Y(env, g, "client:google", "GET", "/channels", { query: { pending: u.pending } })).status, await withList([CLIENT, CLIENT_B], async () => (await Y(env, g, "client:b", "GET", "/channels", { query: { pending: u.pending } })).status), await withList([CLIENT, CLIENT_B], async () => (await Y(env, g, "client:b", "POST", "/pick", { body: { pending: u.pending, channel: u.channels.json.channels[0].key } })).status), ytConn(env, CLIENT_B)], [403, 410, 410, undefined]);
}
{   // code exchange failure, denied, no code
    const env = makeEnv(), g = google(env, { exchange: "refuse" });
    const u = await upToChannels(env, g);
    t("a refused code exchange: the word failed, nothing kept, no token in the log", [u.cb.word, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n, ytConn(env, CLIENT)], ["failed-token-invalidgrant", 0, undefined]);
    const s = await Y(env, g, "client:test", "POST", "/start", { body: {} });
    t("the person pressed Cancel on Google's screen: the word denied, nothing kept, nothing asked of Google", [(await callback(env, g, { error: "access_denied", state: stateOf(s.json.url) })).word, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n], ["denied", 0]);
    const s2 = await Y(env, g, "client:test", "POST", "/start", { body: {} });
    t("no code at all: failed", (await callback(env, g, { state: stateOf(s2.json.url) })).word, "failed-nocode");
    const s3 = await Y(env, g, "client:test", "POST", "/start", { body: {} });
    g.exchange = "ok"; g.challenge = "not-the-challenge";
    t("a wrong verifier (PKCE) is refused by Google and nothing is kept", [(await callback(env, g, { code: g.code, state: stateOf(s3.json.url) })).word, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n], ["failed-token-invalidgrant", 0]);
}
{   // missing refresh token
    const env = makeEnv(), g = google(env, { noRefresh: true });
    const u = await upToChannels(env, g);
    t("no refresh token from Google: refused, nothing kept, and the grant is taken back with the access token (body only)", [u.cb.word, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n, g.revoked, g.gcalls.filter((c) => /revoke/.test(c.path)).map((c) => [c.method, c.query])], ["failed-norefresh", 0, [S.access], [["POST", ""]]]);
}
{   // one permission unticked on Google's screen
    for (const missing of YT_CLIENT_SCOPES.slice(1)) {
        const env = makeEnv(), g = google(env, { grant: YT_CLIENT_SCOPES.filter((s) => s !== missing) });
        const u = await upToChannels(env, g);
        t("a permission unticked (" + missing.split("/").pop() + "): the word scopes, the grant revoked at Google, nothing kept", [u.cb.word, g.revoked, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n, ytConn(env, CLIENT)], ["scopes", [S.refresh], 0, undefined]);
    }
    const env = makeEnv(), g = google(env, { grant: YT_CLIENT_SCOPES.slice(1) });
    const u = await upToChannels(env, g);
    t("the read permission unticked: Apex cannot learn which channel it is, so nothing is kept and nothing is revoked blindly (that could cut off a connected channel)", [u.cb.word, g.revoked, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n, g.gcalls.filter((c) => c.path === "/youtube/v3/channels").length], ["scopes", [], 0, 0]);
    const env2 = makeEnv(), g2 = google(env2); g2.owns[S.access] = [];
    t("a Google account with no channel: the word nochannel, nothing kept, and NOT revoked (Apex cannot tell whose grant it is: the login may manage a connected channel)", [(await upToChannels(env2, g2)).cb.word, g2.revoked, rows(env2, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n], ["nochannel", [], 0]);
    const env3 = makeEnv(), g3 = google(env3, { channelsFail: true });
    t("Google would not say which channel: failed, nothing kept", [(await upToChannels(env3, g3)).cb.word, rows(env3, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n], ["failed-channel-500", 0]);
}

// ============ PHASE 2: pick ==============================================================================================
{
    const env = makeEnv(), g = google(env);
    const u = await upToChannels(env, g);
    const key = u.channels.json.channels[0].key;
    t("pick checks its input: a wrong key shape, an unknown key, a wrong language, a pending id of the wrong shape", [(await Y(env, g, "client:test", "POST", "/pick", { body: { pending: u.pending, channel: "x" } })).status, (await Y(env, g, "client:test", "POST", "/pick", { body: { pending: u.pending, channel: "a".repeat(24) } })).status, (await Y(env, g, "client:test", "POST", "/pick", { body: { pending: u.pending, channel: key, language: "fr" } })).status, (await Y(env, g, "client:test", "POST", "/pick", { body: { pending: "../x", channel: key } })).status], [400, 404, 400, 410]);
    const ok = await Y(env, g, "client:test", "POST", "/pick", { body: { pending: u.pending, channel: key, business_id: "apex" } });
    const c = ytConn(env, CLIENT);
    t("pick connects the ONE channel: its own row, the channel id, the exact granted permissions, the refresh token sealed", [ok.status, ok.json.connected, ok.json.channel, c.id, c.network, c.account_key, c.language, c.name, c.handle, c.account_id, c.scopes, c.sealed_refresh, c.sealed_token, c.state, c.connected_by, c.connected_at], [200, true, "Client Channel", CLIENT + "-youtube", "youtube", "main", "en", "Client Channel", "client.chan", CLIENT_CH, YT_CLIENT_SCOPES.join(" "), "sealed:" + S.refresh, null, "connected", "client:tester", iso(T0)]);
    const acct = one(env, "SELECT * FROM sched_account WHERE business_id = ?", CLIENT);
    t("the same step turns Posting is on ON for that channel (the person just granted the upload permission), with the default daily cap", [acct.connection_id, acct.posting_enabled, acct.daily_cap, acct.updated_by, ok.json.posting_enabled], [CLIENT + "-youtube", 1, 10, "client:tester", true]);
    t("the sign in check row is written as the staff connect writes it, and the pending row is gone", [one(env, "SELECT connection_id, business_id, connected_by, refused_since FROM social_youtube_auth WHERE business_id = ?", CLIENT), rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n], [{ connection_id: CLIENT + "-youtube", business_id: CLIENT, connected_by: "client:tester", refused_since: null }, 0]);
    t("the answer names the channel and what is on, and holds no token, no channel id and no Apex word", [ok.json.features.map((f) => f.key + ":" + f.on), SECRET_WORDS.some((w) => ok.text.includes(w)), ok.text.includes(CLIENT_CH), /apex/i.test(ok.text)], [["numbers:true", "analytics:true", "scheduling:true"], false, false, false]);
    t("the first numbers are read at once with the client's own sign in", rows(env, "SELECT metric, value FROM social_metric_daily WHERE business_id = ? AND connection_id = ? ORDER BY metric", CLIENT, c.id), [{ metric: "subscriberCount", value: 41 }, { metric: "videoCount", value: 2 }, { metric: "viewCount", value: 717 }]);
    t("a replay of the same pick finds nothing", (await Y(env, g, "client:test", "POST", "/pick", { body: { pending: u.pending, channel: key } })).status, 410);
    const st = await Y(env, g, "client:test", "GET", "/state");
    t("the state screen: connected, the channel name, what is on; no id of Google's, no token", [st.json.connected, st.json.available, st.json.channel.name, st.json.channel.health, st.json.posting_enabled, st.json.features.every((f) => f.on), st.text.includes(CLIENT_CH), st.text.includes(S.refresh)], [true, true, "Client Channel", "ok", true, true, false, false]);
    // a second channel while connected
    g.issue = { refresh: "REFRESH-SECOND-FAKE-21", access: "ACCESS-SECOND-FAKE-22" }; g.tokens[g.issue.refresh] = g.issue.access; g.owns[g.issue.access] = [{ id: OTHER_CH, title: "Second", handle: "@second" }];
    const u2 = await upToChannels(env, g);
    const two = await Y(env, g, "client:test", "POST", "/pick", { body: { pending: u2.pending, channel: u2.channels.json.channels[0].key } });
    t("a second channel while one is connected: disconnect first; the connected channel is untouched and its grant is NOT revoked", [two.status, two.json.error_en, ytConn(env, CLIENT).account_id, ytConn(env, CLIENT).sealed_refresh, g.revoked, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n], [409, "Another channel is already connected. Disconnect first.", CLIENT_CH, "sealed:" + S.refresh, [], 0]);
    // the same channel again (reconnect): allowed, the new sign in replaces the old one
    g.issue = { refresh: "REFRESH-AGAIN-FAKE-23", access: "ACCESS-AGAIN-FAKE-24" }; g.tokens[g.issue.refresh] = g.issue.access; g.owns[g.issue.access] = g.owns[S.access];
    const again = await connectYoutube(env, g, "client:test", { language: "pt" });
    t("the same channel connected again (Reconnect) replaces the stored sign in, keeps one row, and nothing is revoked", [again.pick.status, rows(env, "SELECT COUNT(*) n FROM social_connection WHERE business_id = ? AND network = 'youtube'", CLIENT)[0].n, ytConn(env, CLIENT).sealed_refresh, ytConn(env, CLIENT).language, g.revoked], [200, 1, "sealed:REFRESH-AGAIN-FAKE-23", "pt", []]);
}
{   // a channel of Apex, a channel of another business
    const env = makeEnv(), g = google(env);
    g.owns[S.access] = [{ id: APEX_CH.en, title: "Some Channel", handle: "@some" }];
    const apexBefore = countsOf(env, "apex"), connBefore = JSON.stringify(rows(env, "SELECT * FROM social_connection WHERE business_id = 'apex'"));
    const u = await upToChannels(env, g);
    const r = await Y(env, g, "client:test", "POST", "/pick", { body: { pending: u.pending, channel: u.channels.json.channels[0].key } });
    t("an Apex channel can never be connected by a client: refused, nothing kept, Apex's rows identical, and Apex's grant is NOT revoked", [r.status, r.json.error_en, ytConn(env, CLIENT), countsOf(env, "apex") === apexBefore, JSON.stringify(rows(env, "SELECT * FROM social_connection WHERE business_id = 'apex'")) === connBefore, g.revoked, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n], [409, "This channel is already connected to another Apex account.", undefined, true, true, [], 0]);
    // Apex's channel refused by VALUE even if the table no longer held it
    const env2 = makeEnv(), g2 = google(env2);
    env2.raw.exec("UPDATE social_connection SET account_id = NULL, sealed_refresh = NULL WHERE business_id = 'apex' AND network = 'youtube'");
    g2.owns[S.access] = [{ id: APEX_CH.pt, title: "Some Channel BR", handle: "@somebr" }];
    const v = await upToChannels(env2, g2);
    t("Apex's two channel ids are refused by value too (whatever the table holds), and never revoked", [(await Y(env2, g2, "client:test", "POST", "/pick", { body: { pending: v.pending, channel: v.channels.json.channels[0].key } })).status, ytConn(env2, CLIENT), g2.revoked], [409, undefined, []]);
    // a channel another client business holds
    const env3 = makeEnv(), g3 = google(env3);
    await withList([CLIENT, CLIENT_B], async () => {
        g3.issue = { refresh: S.bRefresh, access: S.bAccess };
        const b = await connectYoutube(env3, g3, "client:b");
        g3.issue = { refresh: S.refresh, access: S.access }; g3.owns[S.access] = g3.owns[S.bAccess];
        const mine = await upToChannels(env3, g3);
        const r3 = await Y(env3, g3, "client:test", "POST", "/pick", { body: { pending: mine.pending, channel: mine.channels.json.channels[0].key } });
        t("a channel another business holds is refused; that business keeps its connection and its grant is not revoked", [b.pick.status, r3.status, r3.json.error_en, ytConn(env3, CLIENT), ytConn(env3, CLIENT_B).sealed_refresh, g3.revoked, r3.text.includes(CLIENT_B)], [200, 409, "This channel is already connected to another Apex account.", undefined, "sealed:" + S.bRefresh, [], false]);
    });
}
{   // cancel on the confirmation step
    const env = makeEnv(), g = google(env);
    const u = await upToChannels(env, g);
    const c = await Y(env, g, "client:test", "POST", "/pick", { body: { pending: u.pending, cancel: true } });
    t("Cancel on the confirmation step takes the permission back at Google and keeps nothing", [c.status, c.json, g.revoked, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n, ytConn(env, CLIENT)], [200, { canceled: true, revoked: true, google_access_url: "https://security.google.com/settings/security/permissions" }, [S.refresh], 0, undefined]);
}

// ============ PHASE 2: a connect nobody finished ==========================================================================
{
    const env = makeEnv(), g = google(env);
    const u = await upToChannels(env, g);
    const early = await youtubePendingCleanup(env, g.deps, T0 + 5 * MIN);
    t("the timer leaves a connect alone inside its 10 minutes", [early, g.revoked, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n], [{ removed: 0, revoked: 0 }, [], 1]);
    g.revokeMode = "down";
    const down = await youtubePendingCleanup(env, g.deps, T0 + 11 * MIN);
    t("Google cannot be reached: the abandoned row stays (still sealed) and is tried again", [down, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n], [{ removed: 0, revoked: 0 }, 1]);
    g.revokeMode = "ok";
    const late = await youtubePendingCleanup(env, g.deps, T0 + 16 * MIN);
    t("the timer REVOKES an abandoned grant at Google and then deletes its row (the token is not just dropped)", [late, g.revoked, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n], [{ removed: 1, revoked: 1 }, [S.refresh], 0]);
    // never a blind retry forever
    const u2 = await upToChannels(env, g); g.revokeMode = "refuse";
    t("after a day of refusals the row is deleted anyway (nothing sealed is kept forever)", [(await youtubePendingCleanup(env, g.deps, T0 + 11 * MIN + 25 * HOUR)).removed, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n, !!rowOf(env, u2.pending)], [1, 0, false]);
    // an abandoned second connect of an already connected channel must not cut the connection off
    const env2 = makeEnv(), g2 = google(env2);
    await connectYoutube(env2, g2);
    await upToChannels(env2, g2);
    const safe = await youtubePendingCleanup(env2, g2.deps, T0 + 11 * MIN);
    t("an abandoned connect of a channel that IS connected is deleted without a revoke (a revoke would cut the connection off)", [safe, g2.revoked, ytConn(env2, CLIENT).sealed_refresh], [{ removed: 1, revoked: 0 }, [], "sealed:" + S.refresh]);
    env2.raw.prepare("INSERT INTO social_youtube_pending (id, business_id, user_ref, state_hash, verifier_sealed, sealed_channels, expires_at, created_at) VALUES ('not-listed-row', 'not-listed', 'client:x', 'h', 'sealed:v', NULL, ?, ?)").run(iso(T0 - HOUR), iso(T0 - HOUR));
    t("the timer works one listed business at a time: a row of a business not on the list is not touched", [(await youtubePendingCleanup(env2, g2.deps, T0 + 11 * MIN)).removed, rows(env2, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n], [0, 1]);
    const idx = read("worker/index.js");
    t("index.js runs the cleanup on the five minute timer with its own catch, after the other social steps", /ctx\.waitUntil\(socialConnectCleanup\(env, tickAt\.getTime\(\)\)\.catch\([\s\S]{0,200}?\}\)\);\n[^\n]*\n\s*ctx\.waitUntil\(socialYoutubePendingCleanup\(env, socialDeps\(\), tickAt\.getTime\(\)\)\.catch\(/.test(idx), true);
}

// ============ a business with everything: Meta, YouTube, numbers, a scheduled video, files ==================================
async function fullBusiness(env, g, who, business, tokens) {
    if (tokens) { g.issue = tokens; }
    connectClient(env, business, business === CLIENT ? undefined : { page: "4444444444444444", ig: "17841400000000044", token: "CLIENTB-PAGE-TOKEN-FAKE-8", name: "Client B Page", handle: "clientb" });
    const y = await connectYoutube(env, g, who);
    const conn = ytConn(env, business);
    // YouTube's reports and the video list, through the real collection step
    for (let i = 1; i <= 8 && !rows(env, "SELECT 1 x FROM social_youtube_report WHERE business_id = ? LIMIT 1", business).length; i++) { await socialTick(env, T0 + i * 5 * MIN, g.deps); }
    const video = await clientVideo(env, g, who);
    // a Meta draft that uses its own picture, and one that shares the video file
    const pic = await clientUpload(env, g, jpegBytes(4096), who);
    const meta = await portal(env, g, who, "POST", "/api/portal/social/posts", { body: { title: "meta", scheduled_local: localOf(SLOT), items: [{ connection_id: business + "-instagram", format: "ig_image", caption: "Hello", media_ids: [pic.id], alt_texts: [""] }] } });
    return { y, conn, video, pic, meta: meta.json.items[0].id };
}

// ============ PHASE 2: Disconnect ========================================================================================
{
    const env = makeEnv(), g = google(env);
    await withList([CLIENT, CLIENT_B], async () => {
        const a = await fullBusiness(env, g, "client:test", CLIENT, { refresh: S.refresh, access: S.access });
        await fullBusiness(env, g, "client:b", CLIENT_B, { refresh: S.bRefresh, access: S.bAccess });
        const lonely = await clientUpload(env, g, mp4Bytes(9000));                      // a file only a YouTube draft uses
        const shared = await clientVideo(env, g, "client:test", { media: a.pic.id, draft: true }).catch(() => null);
        const draft = await clientVideo(env, g, "client:test", { media: lonely.id, draft: true });
        t("the business holds YouTube numbers, reports, a video list, scheduled videos and files before Disconnect", [rows(env, "SELECT COUNT(*) n FROM social_youtube_report WHERE business_id = ?", CLIENT)[0].n > 0, rows(env, "SELECT COUNT(*) n FROM social_post WHERE business_id = ? AND connection_id = ?", CLIENT, a.conn.id)[0].n, rows(env, "SELECT COUNT(*) n FROM sched_item WHERE business_id = ? AND connection_id = ?", CLIENT, a.conn.id)[0].n >= 2, !!draft.id], [true, 1, true, true]);
        t("Disconnect needs the in page confirmation, and only the owner login of that business may press it", [(await Y(env, g, "client:test", "POST", "/disconnect", { body: {} })).status, (await Y(env, g, "client:test", "POST", "/disconnect", { body: { confirm: "yes" } })).status, (await Y(env, g, "client:seller", "POST", "/disconnect", { body: { confirm: true } })).status, (await Y(env, g, "rafa@x.test", "POST", "/disconnect", { body: { confirm: true } })).status, !!ytConn(env, CLIENT)], [400, 400, 403, 403, true]);
        const apexBefore = countsOf(env, "apex"), bBefore = countsOf(env, CLIENT_B), bFiles = Array.from(env.files.keys()).filter((k) => k.includes("/" + CLIENT_B + "/")).length;
        const metaBefore = JSON.stringify(rows(env, "SELECT * FROM social_connection WHERE business_id = ? AND network <> 'youtube' ORDER BY id", CLIENT));
        const metaItemBefore = JSON.stringify(item(env, a.meta));
        const picKey = one(env, "SELECT r2_key FROM social_media WHERE id = ?", a.pic.id).r2_key, lonelyKey = one(env, "SELECT r2_key FROM social_media WHERE id = ?", lonely.id).r2_key;
        const d = await Y(env, g, "client:test", "POST", "/disconnect", { body: { confirm: true, business_id: CLIENT_B } });
        const rv = g.gcalls.filter((c) => /\/revoke$/.test(c.path));
        t("Disconnect takes the permission back at Google: the refresh token in a POST body, never in an address", [d.status, d.json.disconnected, d.json.revoked, g.revoked, rv.map((c) => [c.method, c.query, new URLSearchParams(c.body).get("token")])], [200, true, true, [S.refresh], [["POST", "", S.refresh]]]);
        t("the answer gives counts and says, in both languages, that published videos stay and where Google lets the person remove Apex", [d.json.counts.channels, d.json.counts.videos, d.json.counts.numbers > 0, d.json.counts.reports > 0, d.json.counts.scheduled >= 2, d.json.counts.files >= 1, /Videos already published stay on your channel/.test(d.json.note_en), /continuam no seu canal/.test(d.json.note_pt), d.json.note_en.includes("https://security.google.com/settings/security/permissions"), d.json.note_pt.includes("https://security.google.com/settings/security/permissions")], [1, 1, true, true, true, true, true, true, true, true]);
        t("after Disconnect nothing of YouTube is left for that business: no connection row, no sign in, no numbers, no reports, no jobs, no scheduled video, no posting switch", [ytConn(env, CLIENT), YT_TABLES.map((n) => env.raw.prepare("SELECT COUNT(*) n FROM " + n + " WHERE business_id = ?").get(CLIENT).n), ["social_metric_daily", "social_post", "social_job", "sched_account", "sched_item"].map((n) => env.raw.prepare("SELECT COUNT(*) n FROM " + n + " WHERE business_id = ? AND connection_id = ?").get(CLIENT, a.conn.id).n), rows(env, "SELECT COUNT(*) n FROM social_post_metric WHERE business_id = ? AND post_id LIKE ?", CLIENT, a.conn.id + ":%")[0].n], [undefined, [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], 0]);
        t("the uploaded video files no remaining post uses are deleted from storage; a file a Facebook or Instagram post still uses stays", [env.files.has(lonelyKey), rows(env, "SELECT COUNT(*) n FROM social_media WHERE id = ?", lonely.id)[0].n, env.files.has(picKey), rows(env, "SELECT COUNT(*) n FROM social_media WHERE id = ?", a.pic.id)[0].n, !!shared], [false, 0, true, 1, true]);
        t("the Facebook and Instagram side of the SAME business is untouched: its connections, its sealed tokens, its post", [JSON.stringify(rows(env, "SELECT * FROM social_connection WHERE business_id = ? AND network <> 'youtube' ORDER BY id", CLIENT)) === metaBefore, JSON.stringify(item(env, a.meta)) === metaItemBefore, rows(env, "SELECT sealed_token FROM social_connection WHERE business_id = ?", CLIENT).every((r) => r.sealed_token === "sealed:" + CLIENT_TOKEN), rows(env, "SELECT COUNT(*) n FROM sched_account WHERE business_id = ? ", CLIENT)[0].n >= 0], [true, true, true, true]);
        t("Apex and the other business are untouched: the same counts in every table before and after, the same files, their sign ins in place", [countsOf(env, "apex") === apexBefore, countsOf(env, CLIENT_B) === bBefore, Array.from(env.files.keys()).filter((k) => k.includes("/" + CLIENT_B + "/")).length === bFiles, ytConn(env, CLIENT_B).sealed_refresh, rows(env, "SELECT sealed_refresh FROM social_connection WHERE business_id = 'apex' AND network = 'youtube'").every((r) => r.sealed_refresh === "sealed:" + S.apexRefresh), g.revoked.includes(S.bRefresh) || g.revoked.includes(S.apexRefresh)], [true, true, true, "sealed:" + S.bRefresh, true, false]);
        const st = await Y(env, g, "client:test", "GET", "/state");
        t("after Disconnect the state says not connected, and a second Disconnect deletes nothing more", [st.json.connected, st.json.channel, (await Y(env, g, "client:test", "POST", "/disconnect", { body: { confirm: true } })).json.counts], [false, null, { channels: 0, videos: 0, numbers: 0, reports: 0, scheduled: 0, files: 0 }]);
    });
}
{   // a step fails at Disconnect: the answer names the call and the reason, the channel stays (so it can be pressed again), the next press finishes
    const env = makeEnv(), g = google(env);
    await withList([CLIENT, CLIENT_B], async () => {
        await fullBusiness(env, g, "client:test", CLIENT, { refresh: S.refresh, access: S.access });
        const lonely = await clientUpload(env, g, mp4Bytes(9000));
        await clientVideo(env, g, "client:test", { media: lonely.id, draft: true });
        const realDelete = env.ASSETS.delete;
        env.ASSETS.delete = async () => { throw new Error("R2 said no"); };
        const logs = []; const realLog = console.log; console.log = (...a) => { logs.push(a.join(" ")); };
        let d; try { d = await Y(env, g, "client:test", "POST", "/disconnect", { body: { confirm: true } }); } finally { console.log = realLog; }
        t("a file that cannot be deleted from storage: the answer is a 500 that names the step, the call and the reason, with every step; it is logged", [d.status, d.json.failed, /R2 delete of the uploaded video files/.test(d.json.error_en), /R2 said no/.test(d.json.error_en), Array.isArray(d.json.steps) && d.json.steps.some((x) => x.step === "delete_files" && x.ok === false), logs.some((l) => l.includes("delete_files"))], [500, "delete_files", true, true, true, true]);
        t("after that failure the channel and its sign in are still there (the Disconnect button stays), and Google was already told", [!!ytConn(env, CLIENT), ytConn(env, CLIENT) && !!ytConn(env, CLIENT).sealed_refresh, g.revoked], [true, true, [S.refresh]]);
        env.ASSETS.delete = realDelete;
        const again = await Y(env, g, "client:test", "POST", "/disconnect", { body: { confirm: true } });
        t("pressing Disconnect again finishes it: the files and the channel are gone and the answer lists the steps", [again.status, again.json.disconnected, ytConn(env, CLIENT), again.json.steps.map((x) => x.step).includes("delete_connection_row"), rows(env, "SELECT COUNT(*) n FROM social_media WHERE id = ?", lonely.id)[0].n ], [200, true, undefined, true, 0]);
    });
}
{   // Google cannot be reached at Disconnect: the data still goes, the revoke is retried
    const env = makeEnv(), g = google(env);
    await connectYoutube(env, g);
    g.revokeMode = "down";
    const d = await Y(env, g, "client:test", "POST", "/disconnect", { body: { confirm: true } });
    const retry = rows(env, "SELECT business_id, connection_id, sealed_token FROM social_youtube_revoke");
    t("when Google cannot be reached the data is still deleted, the answer says the permission is not yet taken back, and the revoke is kept for the retry", [d.status, d.json.revoked, ytConn(env, CLIENT), retry, SECRET_WORDS.some((w) => d.text.includes(w))], [200, false, undefined, [{ business_id: CLIENT, connection_id: CLIENT + "-youtube", sealed_token: "sealed:" + S.refresh }], false]);
    g.revokeMode = "ok";
    await youtubeKeep(env, g.deps, socialKitFor("apex"), Date.parse("2026-12-29T16:01:00Z"), socialKitFor);
    t("the existing timer retries the revoke until Google confirms the token is dead", [g.revoked, rows(env, "SELECT COUNT(*) n FROM social_youtube_revoke")[0].n], [[S.refresh], 0]);
    // a new connect of the same business drops a revoke that is still waiting (it would cut the new sign in off)
    const env2 = makeEnv(), g2 = google(env2);
    await connectYoutube(env2, g2); g2.revokeMode = "down";
    await Y(env2, g2, "client:test", "POST", "/disconnect", { body: { confirm: true } });
    g2.revokeMode = "ok"; await connectYoutube(env2, g2);
    t("connecting again drops a revoke that was still waiting, so the new sign in is not cut off", [rows(env2, "SELECT COUNT(*) n FROM social_youtube_revoke")[0].n, ytConn(env2, CLIENT).sealed_refresh, g2.revoked], [0, "sealed:" + S.refresh, []]);
}

// ============ PHASE 2: the isolation from the Facebook and Instagram side ===================================================
{
    const env = makeEnv(), g = google(env);
    const a = await fullBusiness(env, g, "client:test", CLIENT);
    const ytBefore = JSON.stringify([ytConn(env, CLIENT), YT_TABLES.map((n) => rows(env, "SELECT * FROM " + n + " WHERE business_id = ?", CLIENT)), rows(env, "SELECT * FROM social_metric_daily WHERE business_id = ? AND connection_id = ? ORDER BY metric, day", CLIENT, a.conn.id), rows(env, "SELECT * FROM social_post WHERE business_id = ? AND connection_id = ?", CLIENT, a.conn.id), rows(env, "SELECT * FROM social_post_metric WHERE business_id = ? ORDER BY post_id, metric, day", CLIENT), rows(env, "SELECT * FROM social_job WHERE business_id = ? AND connection_id = ? ORDER BY job", CLIENT, a.conn.id), rows(env, "SELECT * FROM sched_account WHERE business_id = ? AND connection_id = ?", CLIENT, a.conn.id), item(env, a.video.id), rows(env, "SELECT * FROM sched_log WHERE business_id = ? AND item_id = ? ORDER BY at, event", CLIENT, a.video.id)]);
    const videoKey = one(env, "SELECT r2_key FROM social_media WHERE id = ?", a.video.vid).r2_key, picKey = one(env, "SELECT r2_key FROM social_media WHERE id = ?", a.pic.id).r2_key;
    const d = await portal(env, g, "client:test", "POST", "/api/portal/social/connect/disconnect", { body: { confirm: true } });
    const ytAfter = JSON.stringify([ytConn(env, CLIENT), YT_TABLES.map((n) => rows(env, "SELECT * FROM " + n + " WHERE business_id = ?", CLIENT)), rows(env, "SELECT * FROM social_metric_daily WHERE business_id = ? AND connection_id = ? ORDER BY metric, day", CLIENT, a.conn.id), rows(env, "SELECT * FROM social_post WHERE business_id = ? AND connection_id = ?", CLIENT, a.conn.id), rows(env, "SELECT * FROM social_post_metric WHERE business_id = ? ORDER BY post_id, metric, day", CLIENT), rows(env, "SELECT * FROM social_job WHERE business_id = ? AND connection_id = ? ORDER BY job", CLIENT, a.conn.id), rows(env, "SELECT * FROM sched_account WHERE business_id = ? AND connection_id = ?", CLIENT, a.conn.id), item(env, a.video.id), rows(env, "SELECT * FROM sched_log WHERE business_id = ? AND item_id = ? ORDER BY at, event", CLIENT, a.video.id)]);
    t("Meta Disconnect with YouTube connected: every YouTube row is byte for byte the same (the channel, its sealed sign in, numbers, reports, jobs, the scheduled video, its log, the posting switch)", [d.status, d.json.disconnected, ytAfter === ytBefore, ytConn(env, CLIENT).sealed_refresh], [200, true, true, "sealed:" + S.refresh]);
    t("Meta Disconnect with YouTube connected: no Google call is made (no silent revoke) and the video file of the scheduled video stays", [g.revoked, g.gcalls.filter((c) => /revoke/.test(c.path)).length, env.files.has(videoKey)], [[], 0, true]);
    t("Meta Disconnect still erases the whole Facebook and Instagram side: the connections, the Meta post and its picture", [rows(env, "SELECT COUNT(*) n FROM social_connection WHERE business_id = ? AND network <> 'youtube'", CLIENT)[0].n, item(env, a.meta), env.files.has(picKey), rows(env, "SELECT COUNT(*) n FROM social_media WHERE business_id = ?", CLIENT)[0].n, rows(env, "SELECT COUNT(*) n FROM sched_item WHERE business_id = ?", CLIENT)[0].n, rows(env, "SELECT COUNT(*) n FROM sched_log WHERE business_id = ? AND (item_id IS NULL OR item_id <> ?)", CLIENT, a.video.id)[0].n, JSON.stringify(rows(env, "SELECT * FROM social_connection WHERE business_id = ?", CLIENT)).includes(CLIENT_TOKEN)], [0, undefined, false, 1, 1, 0, false]);
    t("the YouTube channel still works after the Meta Disconnect: the state says connected and the video can still go out", [(await Y(env, g, "client:test", "GET", "/state")).json.connected, (await portal(env, g, "client:test", "GET", "/api/portal/social/posts")).json.youtube_accounts.map((x) => [x.health, x.posting_enabled])], [true, [["ok", true]]]);
    // Meta's deletion callback path: the same function, with the option it uses for a connection not made on the Connect screen
    const env2 = makeEnv(), g2 = google(env2);
    const b = await fullBusiness(env2, g2, "client:test", CLIENT);
    await eraseSocialBusiness(env2, { deleteInboxConnectionData }, CLIENT, T0, { keepConnectionRows: true });
    t("the Meta deletion callback's erase (both of its forms) leaves a connected YouTube channel and its sealed sign in in place, and deletes nothing of YouTube", [ytConn(env2, CLIENT).sealed_refresh, ytConn(env2, CLIENT).state, rows(env2, "SELECT COUNT(*) n FROM social_youtube_report WHERE business_id = ?", CLIENT)[0].n > 0, !!item(env2, b.video.id), rows(env2, "SELECT sealed_token FROM social_connection WHERE business_id = ? AND network <> 'youtube'", CLIENT).map((r) => r.sealed_token), g2.revoked], ["sealed:" + S.refresh, "connected", true, true, [null, null], []]);
    const r3 = await eraseSocialBusiness(env2, { deleteInboxConnectionData }, CLIENT, T0);
    t("and the full Meta erase reports that YouTube was kept", [r3.ok, r3.youtube_kept, !!ytConn(env2, CLIENT)], [true, true, true]);
    // no connected channel: what an unfinished YouTube connect left behind is revoked before the Meta erase deletes it
    const env3 = makeEnv(), g3 = google(env3);
    connectClient(env3, CLIENT);
    await upToChannels(env3, g3);
    const d3 = await portal(env3, g3, "client:test", "POST", "/api/portal/social/connect/disconnect", { body: { confirm: true } });
    t("Meta Disconnect with NO connected channel but an unfinished YouTube connect: the grant is revoked at Google first, then everything goes as before", [d3.status, g3.revoked, rows(env3, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n, rows(env3, "SELECT COUNT(*) n FROM social_connection WHERE business_id = ?", CLIENT)[0].n], [200, [S.refresh], 0, 0]);
}
{   // the other direction is in the Disconnect block above; here: YouTube Disconnect never calls the Meta erase
    const src = read("worker/social-youtube-connect.mjs");
    t("YouTube Disconnect and the on request route use ONE function, which never calls the whole business erase", [(src.match(/eraseYoutubeBusiness\(/g) || []).length, /eraseSocialBusiness/.test(src), (read("worker/index.js").match(/socialYoutubeErase\(/g) || []).length], [2, false, 1]);
}

// ============ PHASE 2: deletion on request (developer only) =================================================================
{
    const env = makeEnv(), g = google(env);
    const worker = read("worker/index.js");
    const slice = (a, b) => worker.slice(worker.indexOf(a), worker.indexOf(b));
    const pd = () => portalDeps(env, g);
    const ctx = {
        console: { log() {}, error() {} }, Date, URL, crypto, Response, String, Array,
        authenticate: (req) => pd().authenticate(req), bsIsStaff: (u) => pd().bsIsStaff(u), jsonOk: (d) => pd().jsonOk(d), jsonErr: (m, s) => pd().jsonErr(m, s), jsonErr2: (a, b, s, x) => pd().jsonErr2(a, b, s, x),
        actorName: (u) => u.email, socialPortalDeps: pd, socialYoutubeErase: eraseYoutubeBusiness, socialYoutubeClientReady: yc.youtubeClientReady,
        socialYoutubeClientCallback: youtubeClientCallback, handleSocialGoogleCallback: async () => new Response(null, { status: 302, headers: { Location: "https://apex.resonateai.online/social.html?youtube=expired" } })
    };
    vm.createContext(ctx);
    vm.runInContext(slice("async function handleBsSocialYoutubeErase", "// Router for the Business System routes"), ctx);
    const erase = async (who, body) => { const h = { "Content-Type": "application/json" }; if (who) { h["X-Test-User"] = who; } const res = await ctx.handleBsSocialYoutubeErase(new Request("https://api.x.test/api/bs/social/youtube/erase", { method: "POST", headers: h, body: JSON.stringify(body) }), env); return { status: res.status, json: await res.json() }; };
    await withList([CLIENT, CLIENT_B], async () => {
        await fullBusiness(env, g, "client:test", CLIENT, { refresh: S.refresh, access: S.access });
        await fullBusiness(env, g, "client:b", CLIENT_B, { refresh: S.bRefresh, access: S.bAccess });
        const before = [countsOf(env, CLIENT), countsOf(env, CLIENT_B), countsOf(env, "apex")];
        t("the on request route: signed out 401; alice, rafa, a client and a salesperson 403; nothing changes", [(await erase(null, { business_id: CLIENT })).status, (await erase("alice@x.test", { business_id: CLIENT })).status, (await erase("rafa@x.test", { business_id: CLIENT })).status, (await erase("client:test", { business_id: CLIENT })).status, (await erase("seller@x.test", { business_id: CLIENT })).status, [countsOf(env, CLIENT), countsOf(env, CLIENT_B), countsOf(env, "apex")].join() === before.join()], [401, 403, 403, 403, 403, true]);
        t("the developer cannot erase Apex's own business, and a broken id is refused; nothing changes", [(await erase("nicole@x.test", { business_id: "apex" })).status, (await erase("nicole@x.test", { business_id: "a/b" })).status, (await erase("nicole@x.test", {})).status, (await erase("nicole@x.test", [CLIENT])).status, [countsOf(env, CLIENT), countsOf(env, CLIENT_B), countsOf(env, "apex")].join() === before.join()], [400, 400, 400, 400, true]);
        const metaBefore = JSON.stringify(rows(env, "SELECT * FROM social_connection WHERE business_id = ? AND network <> 'youtube' ORDER BY id", CLIENT));
        const ok = await erase("nicole@x.test", { business_id: CLIENT });
        const audit = rows(env, "SELECT actor, event, detail, item_id FROM sched_log WHERE business_id = ? AND event = 'youtube_erase'", CLIENT);
        t("the developer erases one business's YouTube through the SAME function: revoked at Google, counts in the answer, an audit row with counts only", [ok.status, ok.json.erased, ok.json.revoked, ok.json.counts.channels, g.revoked, ytConn(env, CLIENT), audit.length, audit[0].actor, audit[0].item_id, /^on request: channels 1, videos \d+, numbers \d+, reports \d+, scheduled \d+, files \d+, revoked yes$/.test(audit[0].detail), /Client Channel|How we work/.test(JSON.stringify(audit) + JSON.stringify(ok.json))], [200, true, true, 1, [S.refresh], undefined, 1, "nicole@x.test", null, true, false]);
        t("nothing of the other business, of Apex, or of the same business's Facebook and Instagram changed", [countsOf(env, CLIENT_B) === before[1], countsOf(env, "apex") === before[2], JSON.stringify(rows(env, "SELECT * FROM social_connection WHERE business_id = ? AND network <> 'youtube' ORDER BY id", CLIENT)) === metaBefore, ytConn(env, CLIENT_B).sealed_refresh], [true, true, true, "sealed:" + S.bRefresh]);
    });
    t("the function itself refuses Apex's own business and a broken id, whoever calls it", [(await eraseYoutubeBusiness(env, pd(), "apex", T0)).refused, (await eraseYoutubeBusiness(env, pd(), "", T0)).refused, (await eraseYoutubeBusiness(env, pd(), "a b", T0)).refused, rows(env, "SELECT COUNT(*) n FROM social_connection WHERE business_id = 'apex' AND network = 'youtube' AND sealed_refresh IS NOT NULL")[0].n], [true, true, true, 2]);
    t("the route is registered once, for POST, and is not a client route", [(worker.match(/path === "\/api\/bs\/social\/youtube\/erase"/g) || []).length, portalSocialKnown("/api/portal/social/youtube/erase", "POST"), /user\.role !== "developer"/.test(slice("async function handleBsSocialYoutubeErase", "// The ONE Google redirect address"))], [1, false, true]);
    // the one Google redirect address serves both connects
    const s = await Y(env, g, "client:test", "POST", "/start", { body: {} });
    const any = async (q) => { const res = await ctx.handleSocialGoogleCallbackAny(new Request(YT_REDIRECT + "?" + new URLSearchParams(q).toString()), env); return [res.status, res.headers.get("Location") || ""]; };
    const staffState = stateOf((await socialYoutubeStart(env, "apex", "apex-youtube-en", "Alice", T0)).auth_url);
    t("the one redirect address: a client state goes to the client callback, a staff state and junk to the staff callback unchanged, no state and a forged client state to the plain page", [(await any({ error: "access_denied", state: stateOf(s.json.url) })), await any({ code: "x", state: staffState }), await any({ code: "x", state: "nope" }), (await any({ code: "x" }))[0], (await any({ code: "x", state: stateOf(s.json.url).slice(0, -3) + "AAA" }))[0]],
        [[302, "https://apex.resonateai.online/portal.html?social_youtube=denied"], [302, "https://apex.resonateai.online/social.html?youtube=expired"], [302, "https://apex.resonateai.online/social.html?youtube=expired"], 400, 400]);
    t("the public callback route is still registered once", (worker.match(/path === "\/api\/bs\/social\/google\/callback"/g) || []).length, 1);
}

// ============ PHASE 1: no alert to Apex staff for a client business =========================================================
{
    const env = makeEnv(), g = google(env);
    await connectYoutube(env, g);
    g.dead.push(S.refresh);                                   // the client's sign in is refused from now on
    let ms = T0 + DAY + HOUR;
    for (let i = 0; i < YT_REFUSED_DAYS + 2; i++, ms += DAY + HOUR) { await youtubeKeep(env, g.deps, socialKitFor("apex"), ms, socialKitFor); }
    const c = ytConn(env, CLIENT);
    t("a client channel whose sign in stays refused: after 7 days its saved data is deleted (the privacy promise) and Apex staff get NO alert and NO push", [c.sealed_refresh, c.state, rows(env, "SELECT COUNT(*) n FROM social_youtube_auth WHERE business_id = ?", CLIENT)[0].n, g.alerts, g.pushes], [null, "not_connected", 0, [], []]);
    t("the client's own screen shows it: not connected", (await Y(env, g, "client:test", "GET", "/state")).json.connected, false);
    t("the deletion was counted on the client's own budget, never on Apex's", [rows(env, "SELECT COUNT(*) n FROM social_usage")[0].n, rows(env, "SELECT COUNT(*) n FROM social_usage_business WHERE business_id = ?", CLIENT)[0].n > 0], [0, true]);
    // Apex's own channel still alerts, exactly as before
    const env2 = makeEnv(), g2 = google(env2);
    env2.raw.prepare("INSERT INTO social_youtube_auth (connection_id, business_id, connected_at, connected_by, auth_checked_at, tried_at) VALUES ('apex-youtube-en', 'apex', ?, 'Alice', ?, ?)").run(iso(T0), iso(T0), iso(T0));
    g2.dead.push(S.apexRefresh);
    ms = T0 + DAY + HOUR;
    for (let i = 0; i < YT_REFUSED_DAYS + 2; i++, ms += DAY + HOUR) { await youtubeKeep(env2, g2.deps, socialKitFor("apex"), ms, socialKitFor); }
    t("Apex's own channel in the same situation still alerts Apex staff, as before", [g2.alerts.length, /apex-youtube-en/.test(g2.alerts[0] || "")], [1, true]);
    const src = read("worker/social-youtube.mjs");
    t("the only notify in the YouTube module is inside the Apex only branch", [(src.match(/deps\.notify\(/g) || []).length, /if \(conn\.business_id === "apex"\) \{\s*await deps\.notify\(/.test(src)], [1, true]);
}

// ============ PHASE 1: the upload byte share ================================================================================
{
    const env = makeEnv(), g = google(env);
    const day = iso(T0).slice(0, 10);
    const first = await clientUpload(env, g, jpegBytes(4096));
    t("a client upload is counted on the client's own daily byte share (every network's uploads use this one entry)", [!!first.id, rows(env, "SELECT business_id, day, bytes FROM social_usage_bytes")], [true, [{ business_id: CLIENT, day, bytes: 4096 }]]);
    env.raw.prepare("UPDATE social_usage_bytes SET bytes = ? WHERE business_id = ?").run(CLIENT_UPLOAD_BYTES_CAP - 5000, CLIENT);
    const fits = await portal(env, g, "client:test", "POST", "/api/portal/social/media/start", { body: { bytes: 5000, parts: 1 } });
    const over = await portal(env, g, "client:test", "POST", "/api/portal/social/media/start", { body: { bytes: 4096, parts: 1 } });
    t("a client at its cap is refused in plain words (both languages), and the count never passes the cap", [fits.status, over.status, over.json.error_en, over.json.error_pt, rows(env, "SELECT bytes FROM social_usage_bytes WHERE business_id = ?", CLIENT)[0].bytes === CLIENT_UPLOAD_BYTES_CAP], [200, 429, "Today's upload limit is reached. Try again tomorrow.", "O limite de envios de hoje foi atingido. Tente amanhã.", true]);
    const apex = await upload(env, mp4Bytes(9000));
    t("a client at its cap leaves Apex's own uploads working, and Apex's uploads are not counted there", [!!apex.id, apex.media.kind, rows(env, "SELECT business_id FROM social_usage_bytes").map((r) => r.business_id)], [true, "video", [CLIENT]]);
    g.clock = T0 + DAY;
    t("the next day the client can upload again", (await portal(env, g, "client:test", "POST", "/api/portal/social/media/start", { body: { bytes: 4096, parts: 1 } })).status, 200);
    await withList([CLIENT, CLIENT_B], async () => {
        g.clock = T0;
        t("one client at its cap does not stop another client", (await portal(env, g, "client:b", "POST", "/api/portal/social/media/start", { body: { bytes: 4096, parts: 1 } })).status, 200);
    });
}

// ============ PHASE 3: the numbers tick, per business ========================================================================
{
    const env = makeEnv(), g = google(env);
    await withList([CLIENT, CLIENT_B], async () => {
        g.issue = { refresh: S.refresh, access: S.access }; await connectYoutube(env, g, "client:test");
        g.issue = { refresh: S.bRefresh, access: S.bAccess }; await connectYoutube(env, g, "client:b");
        env.raw.exec("DELETE FROM social_metric_daily; DELETE FROM social_job; DELETE FROM social_usage; DELETE FROM social_usage_business; UPDATE social_connection SET last_manual_at = NULL");
        g.gcalls.length = 0;
        const tick = await socialTick(env, T0 + 5 * MIN, g.deps);
        const order = g.gcalls.filter((c) => c.path === "/youtube/v3/channels" && /statistics/.test(c.query)).map((c) => c.auth.replace("Bearer ", ""));
        t("Apex's own channels are read first, then each client business's channel, each with its OWN sign in", [order.slice(0, 2).every((a) => a === S.apexAccess), order.slice(2).sort(), tick.clients.map((c) => c.ran)], [true, [S.access, S.bAccess].sort(), [1, 1]]);
        t("each business's numbers are saved under its own business and connection; a client row never holds an Apex connection", [rows(env, "SELECT DISTINCT business_id, connection_id FROM social_metric_daily WHERE metric = 'subscriberCount' ORDER BY business_id"), rows(env, "SELECT COUNT(*) n FROM social_metric_daily WHERE business_id <> 'apex' AND connection_id LIKE 'apex-%'")[0].n], [[{ business_id: "apex", connection_id: "apex-youtube-en" }, { business_id: "apex", connection_id: "apex-youtube-pt" }, { business_id: CLIENT_B, connection_id: CLIENT_B + "-youtube" }, { business_id: CLIENT, connection_id: CLIENT + "-youtube" }], 0]);
        t("a client's rows are counted on its own budget", [rows(env, "SELECT business_id FROM social_usage_business ORDER BY business_id").map((r) => r.business_id), rows(env, "SELECT rows_written FROM social_usage")[0].rows_written > 0], [[CLIENT_B, CLIENT].sort(), true]);
        // the reports step (YouTube Analytics and the video list) runs on the next tick, with the client's own shares
        g.gcalls.length = 0;
        const t2 = await socialTick(env, T0 + 10 * MIN, g.deps);
        const mine = g.gcalls.filter((c) => c.auth === "Bearer " + S.access);
        t("the client's channel then gets YouTube's reports and its video list (Analytics API and Data API), with its own sign in and fewer requests than Apex's 45", [t2.clients.map((c) => ["more", "done"].includes(c.youtube)), mine.some((c) => c.host === "youtubeanalytics.googleapis.com"), mine.some((c) => c.path === "/youtube/v3/videos"), mine.length <= 20 + 2, rows(env, "SELECT COUNT(*) n FROM social_youtube_report WHERE business_id = ?", CLIENT)[0].n > 0, rows(env, "SELECT first_words FROM social_post WHERE business_id = ?", CLIENT).map((r) => r.first_words)], [[true, true], true, true, true, true, ["Video vidCLIENT01"]]);
        // the client's numbers screen
        const cards = await portal(env, g, "client:test", "GET", "/api/portal/social");
        seen.push(cards.text);
        const card = cards.json.channels.find((c) => c.network === "youtube");
        t("the client's numbers screen shows its OWN YouTube card: channel counts (youtube.readonly), the video list, and no notes or hand numbers", [cards.status, cards.json.channels.map((c) => c.id), card.name, card.numbers.map((n) => n.metric + "=" + n.value), card.youtube.linked, card.youtube.can_post, card.youtube.videos.map((v) => v.words), card.notes, card.hand_metrics, cards.json.visits], [200, [CLIENT + "-youtube"], "Client Channel", ["subscriberCount=41", "viewCount=717"], true, true, ["Video vidCLIENT01"], [], [], null]);
        t("nothing of Apex's or of the other business's YouTube is in the client's numbers answer", [APEX_CH.en, APEX_CH.pt, "apex-youtube", B_CH, CLIENT_B, "vidAPEX0001", "Apex Business System"].filter((w) => cards.text.includes(w)), []);
        const refresh = await portal(env, g, "client:test", "POST", "/api/portal/social/refresh", { body: { connection_id: CLIENT + "-youtube" } });
        const foreign = [await portal(env, g, "client:test", "POST", "/api/portal/social/refresh", { body: { connection_id: "apex-youtube-en" } }), await portal(env, g, "client:test", "POST", "/api/portal/social/refresh", { body: { connection_id: CLIENT_B + "-youtube" } })];
        t("Refresh now works for the client's own channel; an Apex channel id or another business's is 404, never data", [refresh.status, ["updated", "too_soon"].includes(refresh.json.results[0].result), foreign.map((r) => r.status), foreign.map((r) => r.text.length < 40)], [200, true, [404, 404], [true, true]]);
        // a client at its cap leaves Apex's budget available
        env.raw.exec("DELETE FROM social_job; DELETE FROM social_usage");
        env.raw.exec("DELETE FROM social_usage_business");
        env.raw.prepare("INSERT INTO social_usage_business (business_id, day, rows_written) VALUES (?, ?, ?)").run(CLIENT, iso(T0 + DAY).slice(0, 10), CLIENT_STATS_WRITE_CAP);
        g.gcalls.length = 0;
        await socialTick(env, T0 + DAY, g.deps);
        const who = g.gcalls.filter((c) => c.path === "/youtube/v3/channels" && /statistics/.test(c.query)).map((c) => c.auth.replace("Bearer ", ""));
        t("a client at its cap is skipped; Apex's channels and the other client still run, and Apex's own count is its own", [who.includes(S.access), who.filter((a) => a === S.apexAccess).length, who.includes(S.bAccess), rows(env, "SELECT rows_written FROM social_usage_business WHERE business_id = ? AND day = ?", CLIENT, iso(T0 + DAY).slice(0, 10))[0].rows_written], [false, 2, true, CLIENT_STATS_WRITE_CAP]);
        // a failing client channel never blocks the next, never alerts, and is not retried in a loop
        env.raw.exec("DELETE FROM social_job; DELETE FROM social_usage_business");
        g.dead.push(S.refresh); g.gcalls.length = 0; g.alerts.length = 0;
        const t3 = await socialTick(env, T0 + 2 * DAY, g.deps);
        const after = g.gcalls.filter((c) => c.path === "/youtube/v3/channels" && /statistics/.test(c.query)).map((c) => c.auth.replace("Bearer ", ""));
        t("a client channel whose sign in is refused (invalid_grant) becomes Reconnect; Apex and the other client still run; Apex staff get no alert", [ytConn(env, CLIENT).state, after.filter((a) => a === S.apexAccess).length, after.includes(S.bAccess), g.alerts, g.pushes, t3.clients.length], ["needs_reconnect", 2, true, [], [], 2]);
        const tries = g.tokenCalls.length;
        await socialTick(env, T0 + 2 * DAY + 5 * MIN, g.deps); await socialTick(env, T0 + 2 * DAY + 10 * MIN, g.deps);
        t("a channel that needs Reconnect is not asked again tick after tick (no loop), and its state route says so", [g.tokenCalls.slice(tries).filter((c) => c.params.refresh_token === S.refresh).length, (await Y(env, g, "client:test", "GET", "/state")).json.channel.health, (await portal(env, g, "client:test", "GET", "/api/portal/social/posts")).json.youtube_accounts[0].health], [0, "needs_reconnect", "needs_reconnect"]);
    });
}
// ============ the name and handle are read again every day, per business (Google: refreshed within 30 days) ==================
{
    const env = makeEnv(), g = google(env);
    await withList([CLIENT, CLIENT_B], async () => {
        g.issue = { refresh: S.refresh, access: S.access }; await connectYoutube(env, g, "client:test");
        g.issue = { refresh: S.bRefresh, access: S.bAccess }; await connectYoutube(env, g, "client:b");
        const names = () => ({ a: [ytConn(env, CLIENT).name, ytConn(env, CLIENT).handle], b: [ytConn(env, CLIENT_B).name, ytConn(env, CLIENT_B).handle], apex: rows(env, "SELECT id, name, handle FROM social_connection WHERE business_id = 'apex' AND network = 'youtube' ORDER BY id") });
        const before = names();
        // a row of another business that holds the SAME Google channel id: a refresh for this client must not touch it
        env.raw.prepare("INSERT INTO social_connection (id, business_id, network, account_key, language, name, handle, account_id, sealed_refresh, scopes, state) VALUES ('twin-row', ?, 'youtube', 'twin', 'en', 'Twin Name', 'twin', ?, 'sealed:twin', ?, 'connected')").run(CLIENT_B, CLIENT_CH, YT_CLIENT_SCOPES.join(" "));
        // only the first client's channel is renamed at Google
        g.owns[S.access] = [{ id: CLIENT_CH, title: "Renamed Client\u202e\u200b", handle: "@renamed.client" }];
        env.raw.exec("DELETE FROM social_metric_daily; DELETE FROM social_job; DELETE FROM social_usage; DELETE FROM social_usage_business; UPDATE social_connection SET last_manual_at = NULL");
        for (let i = 1; i <= 6; i++) { await socialTick(env, T0 + i * 5 * MIN, g.deps); }
        const after = names();
        t("client refresh 1: a client's renamed channel is saved (cleaned) on that client's own row", after.a, ["Renamed Client", "renamed.client"]);
        t("client refresh 2: another business's channel row, Apex's two channels take only their OWN Google answer (same names, their own handles), and a row of another business holding the same Google channel id is not touched", [after.b, after.apex, rows(env, "SELECT name, handle FROM social_connection WHERE id = 'twin-row'")], [before.b, [{ id: "apex-youtube-en", name: "Apex Business System", handle: "apexbusinesssystem" }, { id: "apex-youtube-pt", name: "Apex Business System BR", handle: "apexbr" }], [{ name: "Twin Name", handle: "twin" }]]);
        t("client refresh 3: the rename arrives in the existing channels call (contentDetails and snippet together), with the client's own sign in", [g.gcalls.some((c) => c.auth === "Bearer " + S.access && c.path === "/youtube/v3/channels" && /snippet/.test(c.query) && /contentDetails/.test(c.query))], [true]);
        // the client's own screen shows the new name, and a later rename at the other business only changes that business
        g.owns[S.bAccess] = [{ id: B_CH, title: "B Renamed", handle: "@brenamed" }];
        env.raw.exec("DELETE FROM social_job");
        for (let i = 7; i <= 12; i++) { await socialTick(env, T0 + i * 5 * MIN, g.deps); }
        t("client refresh 4: the other business is refreshed on its own row, and the first client's row is unchanged by it", [ytConn(env, CLIENT_B).name, ytConn(env, CLIENT_B).handle, ytConn(env, CLIENT).name, rows(env, "SELECT name FROM social_connection WHERE id = 'twin-row'")[0].name], ["B Renamed", "brenamed", "Renamed Client", "Twin Name"]);
    });
}
{   // while an Apex post is about to go out, no client work runs
    const env = makeEnv(), g = google(env);
    await connectYoutube(env, g);
    env.raw.exec("DELETE FROM social_job");
    env.raw.prepare("INSERT INTO sched_group (id, business_id, title, notes, source, created_by, created_at) VALUES ('g1', 'apex', 't', '', 'person', 'x', 'x')").run();
    env.raw.prepare("INSERT INTO sched_item (id, business_id, group_id, connection_id, format, caption, media_ids, alt_texts, scheduled_for_ms, scheduled_local, tz, status, source, created_by, created_at, updated_at) VALUES ('apx-due', 'apex', 'g1', 'apex-instagram-en', 'ig_image', 'x', '[]', '[]', ?, '2026-12-29 10:05', 'America/New_York', 'scheduled', 'person', 'x', 'x', 'x')").run(T0 + 5 * MIN);
    g.gcalls.length = 0;
    const tick = await socialTick(env, T0, g.deps);
    t("while an Apex post is about to go out, no client YouTube work runs in the numbers tick", [tick.clients, g.gcalls.filter((c) => c.auth === "Bearer " + S.access).length], [[], 0]);
}

// ============ PHASE 3: the scheduled upload ==================================================================================
{
    const env = makeEnv(), g = google(env);
    await withList([CLIENT, CLIENT_B], async () => {
        g.issue = { refresh: S.refresh, access: S.access }; await connectYoutube(env, g, "client:test");
        g.issue = { refresh: S.bRefresh, access: S.bAccess }; await connectYoutube(env, g, "client:b");
        const list = await portal(env, g, "client:test", "GET", "/api/portal/social/posts");
        seen.push(list.text);
        t("the client's calendar lists its own YouTube channel as a posting account: connected, can post, posting on", [list.json.youtube_accounts.map((a) => [a.id, a.name, a.language, a.health, a.can_post, a.posting_enabled]), list.json.youtube_ready], [[[CLIENT + "-youtube", "Client Channel", "en", "ok", true, true]], true]);
        const v = await clientVideo(env, g, "client:test");
        const row = item(env, v.id);
        t("the client schedules a video to its own channel through the existing routes: its own business, its own connection, approved by its own login", [v.schedule.status, row.business_id, row.connection_id, row.format, row.status, row.approved_by, v.schedule.json.warnings], [200, CLIENT, CLIENT + "-youtube", "yt_short", "scheduled", "client:tester", []]);
        // an Apex video at the same time
        await enable(env, "apex-youtube-en");
        const apexVid = (await upload(env, mp4Bytes(9000))).id;
        const apexMade = await call(env, "create", { body: { title: "yt", scheduled_local: localOf(SLOT), items: [], youtube: [{ made_for_kids: false, language: "en", title: "Apex video", description: "x", media_ids: [apexVid] }] } });
        const apexId = apexMade.json.youtube[0].id;
        await call(env, "schedule", { body: { item_id: apexId } });
        g.alerts.length = 0; g.pushes.length = 0;
        await socialPublishTick(env, SLOT + MIN, tickDeps(g));
        t("the tick publishes the client's video ONLY with that business's own sealed sign in, to its own channel; Apex's video goes with Apex's sign in to Apex's channel", [item(env, v.id).status, item(env, v.id).post_url, item(env, apexId).status, g.uploads.map((u) => [u.auth.replace("Bearer ", ""), u.channel]).sort()], ["published", "https://www.youtube.com/watch?v=vidNEW00001", "published", [[S.apexAccess, APEX_CH.en], [S.access, CLIENT_CH]].sort()]);
        t("a client's published video sends no alert and no push to Apex staff", [g.alerts, g.pushes], [[], []]);
        // approved by a staff person, or by another business's login: held
        const forge = async (approver) => {
            const x = await clientVideo(env, g, "client:test");
            env.raw.prepare("UPDATE sched_item SET approved_by = ? WHERE id = ?").run(approver, x.id);
            await socialPublishTick(env, SLOT + 2 * MIN, tickDeps(g));
            return [item(env, x.id).status, item(env, x.id).error_code];
        };
        const n = g.uploads.length;
        t("a client video approved by a staff person, by another business's login, by a salesperson or by nobody is held (approver) and nothing is uploaded", [await forge("alice@x.test"), await forge("client:bowner"), await forge("client:sam"), await forge(""), g.uploads.length - n, g.alerts, g.pushes], [["held", "approver"], ["held", "approver"], ["held", "approver"], ["held", "approver"], 0, [], []]);
        t("the approver rule is ONE function (the tick's), handed to the YouTube publisher: no second copy of the role list there", [typeof approverOk, /STAFF_ROLES|isHumanApprover/.test(read("worker/social-youtube-publish.mjs")), /approverOk \}\)/.test(read("worker/social-publish-tick.mjs")), await approverOk(env, { business_id: CLIENT, approved_by: "client:tester" }), await approverOk(env, { business_id: CLIENT, approved_by: "client:bowner" }), await approverOk(env, { business_id: "apex", approved_by: "client:tester" }), await approverOk(env, { business_id: "apex", approved_by: "nicole@x.test" })], ["function", false, true, true, false, false, true]);
        // an Apex item approved by a client login is held too (the reverse)
        const apexVid2 = (await upload(env, mp4Bytes(9000))).id;
        const made2 = await call(env, "create", { body: { title: "yt", scheduled_local: localOf(SLOT), items: [], youtube: [{ made_for_kids: false, language: "en", title: "Apex two", description: "x", media_ids: [apexVid2] }] } });
        await call(env, "schedule", { body: { item_id: made2.json.youtube[0].id } });
        env.raw.prepare("UPDATE sched_item SET approved_by = 'client:tester' WHERE id = ?").run(made2.json.youtube[0].id);
        await socialPublishTick(env, SLOT + 3 * MIN, tickDeps(g));
        t("an Apex video 'approved' by a client login is held: a client can never approve Apex's posts (and THAT, an Apex item, alerts Apex staff as always)", [item(env, made2.json.youtube[0].id).status, item(env, made2.json.youtube[0].id).error_code, g.alerts.length], ["held", "approver", 1]);
        g.alerts.length = 0; g.pushes.length = 0;
        // put_started: never retried
        const p = await clientVideo(env, g, "client:test");
        env.raw.prepare("UPDATE sched_youtube_post SET put_started = 1 WHERE item_id = ?").run(p.id);
        const before = g.uploads.length;
        await socialPublishTick(env, SLOT + 4 * MIN, tickDeps(g)); await socialPublishTick(env, SLOT + 9 * MIN, tickDeps(g));
        t("a client video whose sending mark is set is never uploaded again by itself (unknown outcome, for the person to check)", [item(env, p.id).status, item(env, p.id).error_code, g.uploads.length - before, g.alerts, g.pushes], ["unknown", "unknown_outcome", 0, [], []]);
        // Google refuses: the classified word, in plain words on the client's calendar, never Google's text
        const f = await clientVideo(env, g, "client:test");
        g.putFails = { status: 403, body: { error: { code: 403, message: "SECRET GOOGLE TEXT quota", errors: [{ reason: "quotaExceeded" }] } } };
        await socialPublishTick(env, SLOT + 5 * MIN, tickDeps(g));
        g.putFails = null;
        const cal = await portal(env, g, "client:test", "GET", "/api/portal/social/posts");
        seen.push(cal.text);
        const shown = cal.json.needs_you.items.find((x) => x.id === f.id);
        t("a refusal from Google shows its classified reason in plain words in both languages on the client's calendar; Google's own text is nowhere", [item(env, f.id).status, shown.reason.code, shown.reason.en, shown.reason.pt, /SECRET GOOGLE TEXT/.test(cal.text + JSON.stringify(rows(env, "SELECT * FROM sched_log")) + logged.join("\n")), g.alerts], ["held", "quota_used", REASONS.quota_used[1], REASONS.quota_used[0], false, []]);
        t("every code the YouTube publisher can show has plain words in both languages", ["approver", "not_connected", "needs_reconnect", "needs_upload_permission", "youtube_not_set_up", "invalid", "title_missing", "approval_mismatch", "video_too_large", "posting_off", "daily_cap", "unknown_outcome", "quota_used", "youtube_rejected", "media_missing", "transient"].filter((c) => c !== "transient" && !(REASONS[c] && REASONS[c][0] && REASONS[c][1])), []);
        // the wall of the calendar routes
        const mineVid = (await clientUpload(env, g, mp4Bytes(9000))).id;
        const count = rows(env, "SELECT COUNT(*) n FROM sched_item")[0].n;
        const tries = [
            await portal(env, g, "client:test", "POST", "/api/portal/social/posts", { body: { title: "x", scheduled_local: localOf(SLOT), items: [{ connection_id: "apex-youtube-en", format: "yt_short", caption: "x", media_ids: [mineVid] }] } }),
            await portal(env, g, "client:test", "POST", "/api/portal/social/posts", { body: { title: "x", scheduled_local: localOf(SLOT), items: [{ connection_id: "apex-instagram-en", format: "ig_reel", caption: "x", media_ids: [mineVid] }] } }),
            await portal(env, g, "client:test", "POST", "/api/portal/social/posts", { body: { title: "x", scheduled_local: localOf(SLOT), items: [{ connection_id: CLIENT_B + "-youtube", format: "yt_short", caption: "x", media_ids: [mineVid] }] } }),
            await portal(env, g, "client:test", "POST", "/api/portal/social/posts", { body: { title: "x", scheduled_local: localOf(SLOT), items: [], youtube: [{ language: "en", title: "x", media_ids: [apexVid] }] } }),
            await portal(env, g, "client:test", "POST", "/api/portal/social/posts/account", { body: { connection_id: "apex-youtube-en", posting_enabled: false } }),
            await portal(env, g, "client:test", "POST", "/api/portal/social/posts/account", { body: { connection_id: CLIENT_B + "-youtube", posting_enabled: false } }),
            await portal(env, g, "client:test", "POST", "/api/portal/social/posts/update", { body: { item_id: apexId, yt_title: "hacked" } }),
            await portal(env, g, "client:test", "POST", "/api/portal/social/posts/cancel", { body: { item_id: apexId } })
        ];
        tries.forEach((r) => seen.push(r.text));
        t("a client cannot name an Apex connection, another business's connection, an Apex file or an Apex item: refused, nothing made, nothing changed", [tries.map((r) => r.status), rows(env, "SELECT COUNT(*) n FROM sched_item")[0].n === count, one(env, "SELECT posting_enabled FROM sched_account WHERE connection_id = 'apex-youtube-en'").posting_enabled, one(env, "SELECT posting_enabled FROM sched_account WHERE connection_id = ?", CLIENT_B + "-youtube").posting_enabled, one(env, "SELECT title FROM sched_youtube_post WHERE item_id = ?", apexId).title, item(env, apexId).status], [[400, 400, 400, 400, 404, 404, 404, 404], true, 1, 1, "Apex video", "published"]);
        const off = await portal(env, g, "client:test", "POST", "/api/portal/social/posts/account", { body: { connection_id: CLIENT + "-youtube", posting_enabled: false } });
        const held = await clientVideo(env, g, "client:test");
        await socialPublishTick(env, SLOT + 6 * MIN, tickDeps(g));
        t("the person can switch Posting is on off for their channel; a video is then held (posting off), not uploaded", [off.status, off.json.account.posting_enabled, held.schedule.json.warnings.map((w) => w.code), item(env, held.id).status, item(env, held.id).error_code], [200, false, ["posting_off"], "held", "posting_off"]);
    });
}

// ============ the fresh diff review of 12/31/2026: S1 to S6, each with its own test ============================================
{   // S2: a forwarded Google address cannot attach someone else's channel
    const env = makeEnv(), g = google(env);
    const s1 = await Y(env, g, "client:test", "POST", "/start", { body: {} });
    g.challenge = new URL(s1.json.url).searchParams.get("code_challenge");
    const st = await youtubeClientReadState(env, stateOf(s1.json.url), T0);
    // "someone else" opens the forwarded address, accepts on Google's real screen, and THEIR browser gets the return code
    const cb = await callback(env, g, { code: g.code, state: stateOf(s1.json.url) });
    const code = cb.word;
    const byId = [await Y(env, g, "client:test", "GET", "/channels", { query: { pending: st.p } }), await Y(env, g, "client:test", "POST", "/pick", { body: { pending: st.p, channel: "a".repeat(24) } }), await Y(env, g, "client:test", "POST", "/pick", { body: { pending: st.p, cancel: true } })];
    t("S2 the pending id (which the starter can read in the signed state) opens nothing: no channel list, no confirmation, no cancel", [byId.map((r) => r.status), ytConn(env, CLIENT), code === st.p], [[410, 410, 410], undefined, false]);
    t("S2 the return code alone is not enough either: another login of the same business, another business and a signed out caller get nothing", [(await Y(env, g, "client:google", "GET", "/channels", { query: { pending: code } })).status, await withList([CLIENT, CLIENT_B], async () => (await Y(env, g, "client:b", "GET", "/channels", { query: { pending: code } })).status), (await Y(env, g, null, "GET", "/channels", { query: { pending: code } })).status], [403, 410, 401]);
    const mine = await Y(env, g, "client:test", "GET", "/channels", { query: { pending: code } });
    t("S2 the same business and login that pressed Connect, holding the code its own returning browser got, sees the channel", [mine.status, mine.json.channels.length], [200, 1]);
    t("S2 the code is a random value with no link to the pending id, and a guessed code opens nothing", [/^[0-9a-f-]{36}$/.test(code), (await Y(env, g, "client:test", "GET", "/channels", { query: { pending: "11111111-1111-4111-8111-111111111111" } })).status], [true, 410]);
}
{   // S3a and S3b: the Meta erase never deletes a sealed Google sign in that still waits for its revoke
    const env = makeEnv(), g = google(env);
    connectClient(env, CLIENT);
    await connectYoutube(env, g);
    g.revokeMode = "down";
    await Y(env, g, "client:test", "POST", "/disconnect", { body: { confirm: true } });           // the revoke waits for a retry
    const u = await upToChannels(env, g);                                                          // and a new connect is unfinished
    const before = [rows(env, "SELECT COUNT(*) n FROM social_youtube_revoke WHERE business_id = ?", CLIENT)[0].n, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending WHERE business_id = ?", CLIENT)[0].n];
    // Meta's deletion callback calls the erase with no YouTube hook at all
    const r = await eraseSocialBusiness(env, { deleteInboxConnectionData }, CLIENT, T0);
    t("S3 the Meta deletion callback's erase (no hook) leaves the waiting revoke and the unfinished connect in place; everything of Meta is gone", [before, r.ok, rows(env, "SELECT COUNT(*) n FROM social_youtube_revoke WHERE business_id = ?", CLIENT)[0].n, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending WHERE business_id = ?", CLIENT)[0].n, rows(env, "SELECT COUNT(*) n FROM social_connection WHERE business_id = ?", CLIENT)[0].n, !!rowOf(env, u.pending)], [[1, 1], true, 1, 1, 0, true]);
    g.revokeMode = "ok";
    await youtubeKeep(env, g.deps, socialKitFor("apex"), Date.parse("2026-12-29T16:01:00Z"), socialKitFor);
    const late = await youtubePendingCleanup(env, g.deps, T0 + 11 * MIN);
    t("S3 their own timers then take both permissions back at Google and only then delete the rows: no live grant is left with nothing to revoke it with", [g.revoked.sort(), late, rows(env, "SELECT COUNT(*) n FROM social_youtube_revoke")[0].n, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n], [[S.refresh, S.refresh], { removed: 1, revoked: 1 }, 0, 0]);
    // the Meta Disconnect BUTTON with a waiting revoke and no connected channel
    const env2 = makeEnv(), g2 = google(env2);
    connectClient(env2, CLIENT); await connectYoutube(env2, g2); g2.revokeMode = "down";
    await Y(env2, g2, "client:test", "POST", "/disconnect", { body: { confirm: true } });
    await portal(env2, g2, "client:test", "POST", "/api/portal/social/connect/disconnect", { body: { confirm: true } });
    t("S3 the Meta Disconnect button keeps a revoke that still waits for Google (it is not deleted with the rest)", [rows(env2, "SELECT COUNT(*) n FROM social_youtube_revoke WHERE business_id = ?", CLIENT)[0].n, rows(env2, "SELECT COUNT(*) n FROM social_connection WHERE business_id = ?", CLIENT)[0].n], [1, 0]);
}
{   // S3c: a failed save never drops a live token silently
    const env = makeEnv(), g = google(env);
    const u = await upToChannels(env, g);
    const realBatch = env.DB.batch;
    env.DB.batch = async () => { throw new Error("database down"); };
    const r = await Y(env, g, "client:test", "POST", "/pick", { body: { pending: u.pending, channel: u.channels.json.channels[0].key } });
    env.DB.batch = realBatch;
    t("S3 a save that fails at the confirmation keeps the sealed row (it is not dropped), answers plainly with revoked false and where to remove Apex at Google", [r.status, r.json.revoked, r.json.google_access_url, rows(env, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n, ytConn(env, CLIENT), g.revoked], [500, false, "https://security.google.com/settings/security/permissions", 1, undefined, []]);
    t("S3 that row cannot be used again, and the timer revokes it at Google before deleting it", [(await Y(env, g, "client:test", "POST", "/pick", { body: { pending: u.pending, channel: u.channels.json.channels[0].key } })).status, await youtubePendingCleanup(env, g.deps, T0 + 11 * MIN), g.revoked], [410, { removed: 1, revoked: 1 }, [S.refresh]]);
    // the callback cannot keep the sign in (the seal fails after the exchange): revoked at once, nothing kept
    const env2 = makeEnv(), g2 = google(env2);
    const s2 = await Y(env2, g2, "client:test", "POST", "/start", { body: {} });
    g2.challenge = new URL(s2.json.url).searchParams.get("code_challenge");
    const realSeal = g2.deps.seal;
    g2.deps.seal = async () => { throw new Error("seal failed"); };
    const cb = await callback(env2, g2, { code: g2.code, state: stateOf(s2.json.url) });
    g2.deps.seal = realSeal;
    t("S3 when the callback cannot keep the sign in after the exchange, the grant is taken back at Google and nothing is kept", [cb.word, g2.revoked, rows(env2, "SELECT COUNT(*) n FROM social_youtube_pending")[0].n], ["failed-keep", [S.refresh], 0]);
}
{   // S4: the answers say "taken back at Google" only when it was
    const env = makeEnv(), g = google(env);
    await connectYoutube(env, g);
    // Cancel of a second connect while a channel is connected: nothing may be revoked, and the answer says so
    const u = await upToChannels(env, g);
    const c = await Y(env, g, "client:test", "POST", "/pick", { body: { pending: u.pending, cancel: true } });
    t("S4 a Cancel that must not revoke (a channel is connected) answers revoked false with the Google page to remove Apex on", [c.json.canceled, c.json.revoked, c.json.google_access_url, g.revoked], [true, false, "https://security.google.com/settings/security/permissions", []]);
    g.issue = { refresh: "REFRESH-X-FAKE-31", access: "ACCESS-X-FAKE-32" }; g.tokens[g.issue.refresh] = g.issue.access; g.owns[g.issue.access] = [{ id: OTHER_CH, title: "Other", handle: "@o" }];
    const u2 = await upToChannels(env, g);
    const two = await Y(env, g, "client:test", "POST", "/pick", { body: { pending: u2.pending, channel: u2.channels.json.channels[0].key } });
    t("S4 a refusal (another channel is connected) carries revoked false and the Google page", [two.status, two.json.revoked, two.json.google_access_url], [409, false, "https://security.google.com/settings/security/permissions"]);
    g.revokeMode = "down";
    const d = await Y(env, g, "client:test", "POST", "/disconnect", { body: { confirm: true } });
    t("S4 Disconnect while Google cannot be reached: the note does NOT say the permission was taken back; it says Apex keeps trying and where to remove it now", [d.json.revoked, /took back/.test(d.json.note_en), /has not confirmed yet/.test(d.json.note_en), /keep trying for 7 days/.test(d.json.note_en), /ainda não confirmou/.test(d.json.note_pt), /retirou a permissão/.test(d.json.note_pt), d.json.note_en.includes("https://security.google.com/settings/security/permissions")], [false, false, true, true, true, false, true]);
    const env2 = makeEnv(), g2 = google(env2); await connectYoutube(env2, g2);
    const d2 = await Y(env2, g2, "client:test", "POST", "/disconnect", { body: { confirm: true } });
    t("S4 Disconnect that Google confirmed says it took the permission back", [d2.json.revoked, /Apex took back its permission at Google/.test(d2.json.note_en), /O Apex retirou a permissão no Google/.test(d2.json.note_pt)], [true, true, true]);
}
{   // S5: a lapsed permission erases EVERYTHING of a client's YouTube
    const env = makeEnv(), g = google(env);
    const a = await fullBusiness(env, g, "client:test", CLIENT);
    const lonely = await clientUpload(env, g, mp4Bytes(9000));
    const metaBefore = JSON.stringify(rows(env, "SELECT * FROM social_connection WHERE business_id = ? AND network <> 'youtube' ORDER BY id", CLIENT));
    const apexBefore = countsOf(env, "apex");
    g.dead.push(S.refresh); g.alerts.length = 0; g.pushes.length = 0;
    const deps = Object.assign({}, g.deps, { youtubeErase: eraseYoutubeBusiness, social: { kitFor: socialKitFor } });
    let ms = T0 + DAY + HOUR;
    for (let i = 0; i < YT_REFUSED_DAYS + 2; i++, ms += DAY + HOUR) { await youtubeKeep(env, deps, socialKitFor("apex"), ms, socialKitFor); }
    t("S5 after 7 days refused, nothing of the client's YouTube is left: no connection row (so no channel name, handle or id), no numbers, no scheduled video, no uploaded video file", [ytConn(env, CLIENT), YT_TABLES.filter((n) => n !== "social_youtube_revoke").map((n) => env.raw.prepare("SELECT COUNT(*) n FROM " + n + " WHERE business_id = ?").get(CLIENT).n), item(env, a.video.id), rows(env, "SELECT COUNT(*) n FROM social_media WHERE business_id = ? AND kind = 'video'", CLIENT)[0].n, rows(env, "SELECT COUNT(*) n FROM sched_account WHERE business_id = ? AND connection_id = ?", CLIENT, a.conn.id)[0].n, rows(env, "SELECT COUNT(*) n FROM social_media WHERE id = ?", lonely.id)[0].n], [undefined, [0, 0, 0, 0], undefined, 0, 0, 0]);
    t("S5 the client's Facebook and Instagram, and Apex, are untouched, and Apex staff get no alert", [JSON.stringify(rows(env, "SELECT * FROM social_connection WHERE business_id = ? AND network <> 'youtube' ORDER BY id", CLIENT)) === metaBefore, !!item(env, a.meta), countsOf(env, "apex") === apexBefore, g.alerts, g.pushes], [true, true, true, [], []]);
    t("S5 index.js hands the Disconnect function to the tick that runs the daily permission check", [/youtubeErase: typeof socialYoutubeErase === "function" \? socialYoutubeErase : undefined,/.test(read("worker/index.js")), /socialTick\(env, tickAt\.getTime\(\), socialDeps\(\)\)/.test(read("worker/index.js"))], [true, true]);
}
{   // S6: Disconnect also deletes an uploaded video that was never put in a post
    const env = makeEnv(), g = google(env);
    connectClient(env, CLIENT);
    await connectYoutube(env, g);
    const lonely = await clientUpload(env, g, mp4Bytes(9000));
    const picture = await clientUpload(env, g, jpegBytes(4096));
    const inMeta = await clientUpload(env, g, mp4Bytes(9100));
    await portal(env, g, "client:test", "POST", "/api/portal/social/posts", { body: { title: "reel", scheduled_local: localOf(SLOT), items: [{ connection_id: CLIENT + "-instagram", format: "ig_reel", caption: "x", media_ids: [inMeta.id], alt_texts: [""] }] } });
    const started = await portal(env, g, "client:test", "POST", "/api/portal/social/media/start", { body: { bytes: 4096, parts: 1 } });
    const key = one(env, "SELECT r2_key FROM social_media WHERE id = ?", lonely.id).r2_key;
    const d = await Y(env, g, "client:test", "POST", "/disconnect", { body: { confirm: true } });
    t("S6 Disconnect deletes an uploaded video no post uses (also one never put in a post), from the table and from storage, and counts it", [rows(env, "SELECT COUNT(*) n FROM social_media WHERE id = ?", lonely.id)[0].n, env.files.has(key), d.json.counts.files], [0, false, 1]);
    t("S6 a picture, a video a Facebook or Instagram post uses, and an upload still in progress stay", [rows(env, "SELECT COUNT(*) n FROM social_media WHERE id = ?", picture.id)[0].n, rows(env, "SELECT COUNT(*) n FROM social_media WHERE id = ?", inMeta.id)[0].n, rows(env, "SELECT COUNT(*) n FROM social_media WHERE id = ?", started.json.media_id)[0].n], [1, 1, 1]);
}
{   // N1: the cleanup timer waits while an Apex post is due; N4: many kept files
    const env = makeEnv(), g = google(env);
    await upToChannels(env, g);
    env.raw.prepare("INSERT INTO sched_group (id, business_id, title, notes, source, created_by, created_at) VALUES ('g1', 'apex', 't', '', 'person', 'x', 'x')").run();
    env.raw.prepare("INSERT INTO sched_item (id, business_id, group_id, connection_id, format, caption, media_ids, alt_texts, scheduled_for_ms, scheduled_local, tz, status, source, created_by, created_at, updated_at) VALUES ('apx-due', 'apex', 'g1', 'apex-instagram-en', 'ig_image', 'x', '[]', '[]', ?, '2026-12-29 10:20', 'America/New_York', 'scheduled', 'person', 'x', 'x', 'x')").run(T0 + 20 * MIN);
    const waited = await youtubePendingCleanup(env, g.deps, T0 + 11 * MIN);
    env.raw.exec("UPDATE sched_item SET status = 'published' WHERE id = 'apx-due'");
    const ran = await youtubePendingCleanup(env, g.deps, T0 + 16 * MIN);
    t("N1 while an Apex post is due the cleanup makes no Google call and waits; afterwards it revokes and deletes", [waited, ran, g.revoked], [{ removed: 0, revoked: 0, waited: true }, { removed: 1, revoked: 1 }, [S.refresh]]);
    const env2 = makeEnv(), g2 = google(env2);
    connectClient(env2, CLIENT); await connectYoutube(env2, g2);
    const ins = env2.raw.prepare("INSERT INTO social_media (id, business_id, r2_key, bytes, created_by, created_at, check_state, kind, mime, part_hashes) VALUES (?, ?, ?, 10, 'x', 'x', 'ok', 'video', 'video/mp4', '{}')");
    const ids = []; for (let i = 0; i < 230; i++) { ids.push("keep-" + i); ins.run("keep-" + i, CLIENT, "social-media/" + CLIENT + "/keep-" + i + ".mp4"); }
    for (let i = 0; i < 130; i++) { ins.run("gone-" + i, CLIENT, "social-media/" + CLIENT + "/gone-" + i + ".mp4"); }
    const it = env2.raw.prepare("INSERT INTO sched_item (id, business_id, group_id, connection_id, format, caption, media_ids, alt_texts, tz, status, source, created_by, created_at, updated_at) VALUES (?, ?, 'gk', ?, 'yt_short', 'x', ?, '[]', 'America/New_York', 'draft', 'person', 'x', 'x', 'x')");
    for (let i = 0; i < 230; i += 10) { it.run("yt-" + i, CLIENT, CLIENT + "-youtube", JSON.stringify(ids.slice(i, i + 10))); }
    let longest = 0; const realPrepare = env2.DB.prepare;
    env2.DB.prepare = (sql) => { const st = realPrepare(sql); const bind = st.bind; st.bind = (...b) => { longest = Math.max(longest, b.length); return bind(...b); }; return st; };
    const r = await eraseSocialBusiness(env2, { deleteInboxConnectionData }, CLIENT, T0);
    env2.DB.prepare = realPrepare;
    t("N4 the Meta erase with 230 kept YouTube files never binds more than 100 values in one statement, keeps exactly those files and deletes the others", [r.ok, longest <= 100, rows(env2, "SELECT COUNT(*) n FROM social_media WHERE business_id = ? AND id LIKE 'keep-%'", CLIENT)[0].n, rows(env2, "SELECT COUNT(*) n FROM social_media WHERE business_id = ? AND id LIKE 'gone-%'", CLIENT)[0].n], [true, true, 230, 0]);
}

// ============ the static check: every statement of the new file is walled ===================================================
{
    const src = read("worker/social-youtube-connect.mjs");
    // The text of every statement: all the string pieces between "prepare(" and the call that runs it (a piece joined by a variable reads "?").
    const sqlOf = (text) => text.split("prepare(").slice(1).map((chunk) => {
        let depth = 1, i = 0, inside = false;
        for (; i < chunk.length && depth > 0; i++) {
            const ch = chunk[i];
            if (inside) { if (ch === "\\") { i++; } else if (ch === '"') { inside = false; } }
            else if (ch === '"') { inside = true; } else if (ch === "(") { depth++; } else if (ch === ")") { depth--; }
        }
        return Array.from(chunk.slice(0, i).matchAll(/"((?:[^"\\]|\\.)*)"/g)).map((x) => x[1]).join("?");
    });
    const sqls = sqlOf(src);
    const CROSS = ["SELECT business_id FROM social_connection WHERE network = 'youtube' AND sealed_refresh IS NOT NULL AND account_id IN ("];   // is this channel connected to ANY business? reads business ids only
    const bare = sqls.filter((s) => !/business_id (= |<> )\?/.test(s) && !/INSERT INTO \w+ \([^)]*business_id/.test(s) && !/sqlite_master/.test(s) && !CROSS.some((c) => s.indexOf(c) === 0));
    t("every statement of the new file filters by business_id (" + sqls.length + " statements; two reads look across businesses on purpose and read business ids only: 'is this channel connected to ANY business' before a revoke, listed here, and 'does ANOTHER business hold this channel' at the confirmation, which names business_id <> ?)", [bare, sqls.length > 30, sqls.filter((s) => CROSS.some((c) => s.indexOf(c) === 0)).length], [[], true, 1]);
    const yt = read("worker/social-youtube.mjs");
    const ytSql = sqlOf(yt);
    t("every statement of the changed staff YouTube file names business_id (" + ytSql.length + " statements)", ytSql.filter((s) => !/business_id/.test(s)), []);
    t("the collection step reads only the job rows of the business it works on", /FROM social_job WHERE job = 'youtube' AND business_id = \?/.test(yt), true);
    t("the business of a client route comes from the session gate only", [/socialGate\(user, deps, "client"\)/.test(src), /(body|query|q|params|searchParams|headers)\s*(\.get\(\s*["']|[.\[]\s*["']?)(business|client_id)/i.test(src)], [true, false]);
}

// ============ nothing of Apex, and no token, ever reached a client, an address or a log =======================================
{
    const all = seen.join("\n");
    t("no client answer or redirect holds a token, the client secret, a code, a verifier or a sealed value (" + seen.length + " answers scanned)", SECRET_WORDS.concat([S.code, "sealed:"]).filter((s) => all.includes(s)), []);
    t("no client answer holds an Apex channel id, name, video or connection id", [APEX_CH.en, APEX_CH.pt, "apex-youtube", "apex-instagram", "apex-facebook", "Apex Business System", "vidAPEX0001", "Apex video", "nicole@x.test", "social-media/apex"].filter((s) => all.includes(s)), []);
    const logs = logged.join("\n");
    t("no log line holds a token, the client secret, a code, a channel title or a video title (" + logged.length + " lines scanned)", SECRET_WORDS.concat([S.code, "Client Channel", "How we work", "Our first video"]).filter((s) => logs.includes(s)), []);
}
finish();
