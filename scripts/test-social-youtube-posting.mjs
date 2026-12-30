// Apex Post Scheduler: posting to YouTube (Shorts and other videos) through the SAME publish tick as Instagram and Facebook.
// Real worker modules and migrations on an in-memory SQLite database, a FAKE Google (token, upload session, upload, channel
// uploads), a fake R2. No network, no real token, nothing is uploaded anywhere.
//   node scripts/test-social-youtube-posting.mjs
import { DatabaseSync } from "node:sqlite";
import { socialPublishTick } from "../worker/social-publish-tick.mjs";
import { socialYoutubeStart, socialYoutubeCallback } from "../worker/social-stats.mjs";
import { YT_SCOPES, YT_POSTING_SCOPES } from "../worker/social-youtube.mjs";
import { youtubeCanUpload, YT_UPLOAD_SCOPE } from "../worker/social-youtube-scopes.mjs";
import { classifyYoutube } from "../worker/social-youtube-publish.mjs";
import { t, finish, makeEnv, call, upload, mp4Bytes, jpegBytes, rows, one, localOf, enable, read, T0, MIN, HOUR, TOKENS, logged, secretsScan } from "./social-scheduler-test-kit.mjs";

const SLOT = T0 + 2 * HOUR;
const CH = { en: "UCBcPOoqW7t_Rn7skFw0UniQ", pt: "UCaKSUu2Xz_aXDnQ5tRr0jIA" };
const SECRETS = { refresh: "REFRESH-TOKEN-FAKE-9", access: "ACCESS-TOKEN-FAKE-8", session: "SESSION-SECRET-FAKE-7", client: "CLIENT-SECRET-FAKE-6" };
const UPLOAD_SESSION = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status&upload_id=" + SECRETS.session;
const notes = [], pushes = [];

// ---- a fake Google -----------------------------------------------------------------------------------------------
function google() {
    const g = { calls: [], tokenFails: null, initFails: null, putFails: null, putThrows: false, recent: [], videoId: "vidNEW00001" };
    const reply = (body, status, headers) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: (k) => (headers && headers[k.toLowerCase()]) || null } });
    g.deps = {
        fetch: async (url, o) => {
            const u = new URL(url), method = (o && o.method) || "GET";
            const call = { url: String(url), host: u.hostname, path: u.pathname, method, headers: (o && o.headers) || {}, body: o && o.body, query: Object.fromEntries(u.searchParams) };
            g.calls.push(call);
            if (u.href === "https://oauth2.googleapis.com/token") {
                if (g.tokenFails) { return reply(g.tokenFails.body, g.tokenFails.status); }
                return reply({ access_token: SECRETS.access });
            }
            if (u.host === "www.googleapis.com" && u.pathname === "/upload/youtube/v3/videos" && method === "POST") {
                if (g.initFails) { return reply(g.initFails.body, g.initFails.status); }
                return reply({}, 200, { location: UPLOAD_SESSION });
            }
            if (url === UPLOAD_SESSION && method === "PUT") {
                if (g.onPut) { g.onPut(); }
                if (g.putThrows) { throw new Error("connection lost"); }
                if (g.putFails) { return reply(g.putFails.body, g.putFails.status); }
                return reply({ id: g.videoId, kind: "youtube#video" });
            }
            if (u.pathname === "/youtube/v3/playlistItems") { return reply({ items: g.recent }); }
            return reply({ error: { code: 404 } }, 404);
        }
    };
    g.deps.open = async (env, s) => String(s).replace(/^sealed:/, "");
    g.deps.seal = async (env, s) => "sealed:" + s;
    g.puts = () => g.calls.filter((c) => c.method === "PUT");
    g.inits = () => g.calls.filter((c) => c.method === "POST" && c.host === "www.googleapis.com");
    return g;
}
const tickDeps = (g) => Object.assign({}, g.deps, { notify: async (e, m) => { notes.push(m); }, push: async (e, emails, p) => { pushes.push(JSON.stringify(p)); return {}; }, linkSecret: TOKENS.link, mediaOrigin: "https://api.x.test" });
const st = (env, id) => one(env, "SELECT * FROM sched_item WHERE id = ?", id);
const yrow = (env, id) => one(env, "SELECT * FROM sched_youtube_post WHERE item_id = ?", id);

// A YouTube channel the way the existing connect leaves it, but with the upload permission when asked for.
function envYt(opt) {
    const o = opt || {};
    const env = makeEnv(Object.assign({ YOUTUBE_CLIENT_ID: "client-id-x", YOUTUBE_CLIENT_SECRET: SECRETS.client, TOKEN_ENC_KEY: Buffer.alloc(32, 7).toString("base64") }, o.env));
    env.raw.exec(read("migrations/social_youtube.sql"));
    const scopes = o.scopes === undefined ? YT_POSTING_SCOPES.join(" ") : o.scopes;
    env.raw.prepare("UPDATE social_connection SET sealed_refresh = ?, scopes = ?, state = 'connected' WHERE network = 'youtube'").run("sealed:" + SECRETS.refresh, scopes);
    return env;
}
// A scheduled YouTube video through the real routes. Returns { item, id }.
async function scheduledVideo(env, o) {
    const x = o || {};
    const vid = x.media || (await upload(env, mp4Bytes(x.bytes || 9000))).id;
    const created = await call(env, "create", { body: { title: "yt", scheduled_local: localOf(x.slot || SLOT), items: [], youtube: [{ language: x.lang || "en", title: x.title === undefined ? "How to quote a job" : x.title, description: x.description === undefined ? "Quote it right." : x.description, media_ids: [vid], privacy: x.privacy, synthetic: x.synthetic }] } });
    if (created.status !== 200) { return { error: created }; }
    const id = created.json.youtube[0].id;
    if (x.draftOnly) { return { id, vid }; }
    const sch = await call(env, "schedule", { body: { item_id: id } });
    if (sch.status !== 200) { return { error: sch, id }; }
    return { id, vid, item: st(env, id), warnings: sch.json.warnings };
}
async function setup(opt) {
    const env = envYt(opt), g = google();
    notes.length = 0; pushes.length = 0;
    if (!(opt && opt.postingOff)) { await enable(env, "apex-youtube-en"); }
    const s = await scheduledVideo(env, opt);
    if (s.error) { throw new Error("setup failed: " + JSON.stringify(s.error.json)); }
    return Object.assign({ env, g, deps: tickDeps(g) }, s);
}

// ---- 0. public is the default, unlisted is only ever a deliberate choice ---------------------------------------------
{
    const env = envYt();
    const d = await scheduledVideo(env, { draftOnly: true });
    t("0 no privacy sent means public, and nothing says it was chosen", [yrow(env, d.id).privacy, rows(env, "SELECT event FROM sched_log WHERE item_id = ? ORDER BY rowid", d.id).map((x) => x.event)], ["public", ["create"]]);
    const u = await scheduledVideo(env, { draftOnly: true, privacy: "unlisted" });
    t("0 unlisted chosen on purpose is stored and logged as chosen", [yrow(env, u.id).privacy, rows(env, "SELECT detail FROM sched_log WHERE item_id = ? AND event = 'yt_privacy'", u.id).map((x) => x.detail)], ["unlisted", ["chosen on purpose: unlisted"]]);
    const e = await call(env, "update", { body: { item_id: d.id, yt_privacy: "everyone" } });
    t("0 a bad privacy word on edit is refused and written to the log", [e.status, rows(env, "SELECT event FROM sched_log WHERE item_id = ? AND event = 'error'", d.id).length], [400, 1]);
    const e2 = await call(env, "update", { body: { item_id: d.id, yt_privacy: "private" } });
    t("0 a changed privacy is logged with the old and new word", [e2.status, rows(env, "SELECT detail FROM sched_log WHERE item_id = ? AND event = 'yt_privacy'", d.id).map((x) => x.detail)], [200, ["public to private"]]);
}

// ---- 1. a good upload ------------------------------------------------------------------------------------------------
{
    const r = await setup({ privacy: "unlisted" });
    t("1 an approved video is scheduled for its time (nothing goes out when it is created)", [r.item.status, r.item.format, r.g.calls.length], ["scheduled", "yt_short", 0]);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    t("1 before its time nothing is sent to Google", r.g.calls.length, 0);
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    const a = st(r.env, r.id);
    t("1 at its time the video is published; the video id and the watch address are kept", [a.status, a.platform_post_id, a.post_url, a.error_code], ["published", "vidNEW00001", "https://www.youtube.com/watch?v=vidNEW00001", null]);
    const init = r.g.inits()[0], meta = JSON.parse(init.body);
    t("1 the session call asks for a resumable upload of snippet and status", [init.query.uploadType, init.query.part], ["resumable", "snippet,status"]);
    t("1 the title and the words are the ones the person approved", [meta.snippet.title, meta.snippet.description], ["How to quote a job", "Quote it right."]);
    t("1 an unlisted video sent on purpose stays unlisted, made for kids is false, AI mark is off, paid placement is false", [meta.status.privacyStatus, meta.status.selfDeclaredMadeForKids, meta.status.containsSyntheticMedia, meta.status.paidProductPlacementDetails], ["unlisted", false, false, { hasPaidProductPlacement: false }]);
    t("1 Apex's own tick is the scheduler: publishAt is never sent", JSON.stringify(meta).includes("publishAt"), false);
    t("1 no hashtag and no Shorts flag is added (the words are exactly the person's)", /#/.test(meta.snippet.title + meta.snippet.description), false);
    const put = r.g.puts()[0];
    t("1 the bytes go to the session address with their length and type", [put.url === UPLOAD_SESSION, put.headers["Content-Length"], put.headers["Content-Type"], put.body.length], [true, "9000", "video/mp4", 9000]);
    t("1 exactly one upload", [r.g.puts().length, r.g.inits().length], [1, 1]);
    t("1 the token goes in the Authorization header only, never in an address", [init.headers.Authorization, r.g.calls.some((c) => c.url.includes(SECRETS.access))], ["Bearer " + SECRETS.access, false]);
    t("1 the upload address and the token were never stored", [JSON.stringify(rows(r.env, "SELECT * FROM sched_item")), JSON.stringify(rows(r.env, "SELECT * FROM sched_youtube_post")), JSON.stringify(rows(r.env, "SELECT * FROM sched_log"))].some((x) => x.includes(SECRETS.session) || x.includes(SECRETS.access)), false);
    t("1 the log has the claim, the sending mark and the publish", rows(r.env, "SELECT event FROM sched_log WHERE item_id = ? ORDER BY rowid", r.id).map((x) => x.event), ["create", "yt_privacy", "approve", "claim", "sending", "publish"]);
    await socialPublishTick(r.env, SLOT + 10 * MIN, r.deps);
    t("1 a later tick does nothing more (published is final)", [r.g.puts().length, r.g.inits().length], [1, 1]);
    const l = (await call(r.env, "list", { query: { month: "2026-12" } })).json;
    t("1 the list shows the watch address on the published video and its title and privacy", l.items.filter((x) => x.format === "yt_short").map((x) => [x.status, x.post_url, x.yt.title, x.yt.privacy, x.yt.synthetic]), [["published", "https://www.youtube.com/watch?v=vidNEW00001", "How to quote a job", "unlisted", false]]);
}
{ // public and the AI mark come from the person's choice
    const r = await setup({ privacy: "public", synthetic: true });
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    const meta = JSON.parse(r.g.inits()[0].body);
    t("1b a public video with the AI box ticked sends public and containsSyntheticMedia true", [meta.status.privacyStatus, meta.status.containsSyntheticMedia, st(r.env, r.id).status], ["public", true, "published"]);
}

// ---- 2. what the stored sign in can do -------------------------------------------------------------------------------------
{
    const r = await setup({ scopes: YT_SCOPES.join(" ") });   // the two read permissions only: how it is connected today
    t("2 a channel with read permissions only can still have a video scheduled, and is told to reconnect", r.warnings.map((w) => w.code), ["needs_upload_permission"]);
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    const a = st(r.env, r.id);
    t("2 the video is held with the words 'needs upload permission' and not one request reaches Google", [a.status, a.error_code, r.g.calls.length], ["held", "needs_upload_permission", 0]);
    t("2 the reason is shown in both languages", (await call(r.env, "list", { query: { month: "2026-12" } })).json.needs_you.items.map((x) => [x.reason.en, x.reason.pt]), [["The permission to upload videos to YouTube is missing. Reconnect YouTube to allow posting.", "Falta a permissão para enviar vídeos ao YouTube. Reconecte o YouTube para permitir a postagem."]]);
    const l = (await call(r.env, "list", { query: { month: "2026-12" } })).json;
    const yt = l.youtube_accounts.find((x) => x.id === "apex-youtube-en");
    t("2 the list marks the account: reconnect needed, cannot post, and the Needs you bar names it", [yt.health, yt.can_post, l.needs_you.accounts.map((x) => [x.id, x.health])], ["needs_upload_permission", false, [["apex-youtube-en", "needs_upload_permission"], ["apex-youtube-pt", "needs_upload_permission"]]]);
    t("2 youtubeCanUpload reads the stored permission list", [youtubeCanUpload({ scopes: YT_SCOPES.join(" ") }), youtubeCanUpload({ scopes: YT_POSTING_SCOPES.join(" ") }), youtubeCanUpload({ scopes: null }), youtubeCanUpload(null)], [false, true, false, false]);
}
{ // the connect for posting
    const env = envYt({ scopes: null }), g = google();
    env.raw.prepare("UPDATE social_connection SET sealed_refresh = NULL, state = 'not_connected' WHERE network = 'youtube'").run();
    const plain = await socialYoutubeStart(env, "apex", "apex-youtube-en", "Alice", T0);
    const scopesOf = (u) => new URL(u).searchParams.get("scope").split(" ");
    t("3 the ordinary connect still asks for the two read permissions only", scopesOf(plain.auth_url), YT_SCOPES);
    const post = await socialYoutubeStart(env, "apex", "apex-youtube-en", "Alice", T0, true);
    const u = new URL(post.auth_url);
    t("3 the posting connect asks for the two read permissions and the upload permission, nothing wider", scopesOf(post.auth_url), YT_POSTING_SCOPES);
    t("3 it asks for a refresh token (offline) with the consent screen, to Google's own sign in", [u.origin + u.pathname, u.searchParams.get("access_type"), u.searchParams.get("prompt").includes("consent"), u.searchParams.get("redirect_uri")], ["https://accounts.google.com/o/oauth2/v2/auth", "offline", true, "https://apex-api.farfromtimnah.workers.dev/api/bs/social/google/callback"]);
    t("3 the sign in address holds no secret (only the public client id and the signed state)", u.search.includes(SECRETS.client), false);
    // Google's answer with the upload box unticked on the consent screen: nothing is kept
    const state = u.searchParams.get("state");
    g.deps.fetch = ((inner) => async (url, o) => {
        const x = new URL(url);
        if (x.href === "https://oauth2.googleapis.com/token") { const f = new URLSearchParams(String(o.body)); if (f.get("grant_type") === "authorization_code") { return { ok: true, status: 200, json: async () => ({ access_token: SECRETS.access, refresh_token: SECRETS.refresh, scope: g.grant }), headers: { get: () => null } }; } }
        if (x.pathname === "/youtube/v3/channels") { return { ok: true, status: 200, json: async () => ({ items: [{ id: CH.en }] }), headers: { get: () => null } }; }
        if (x.href === "https://oauth2.googleapis.com/revoke") { return { ok: true, status: 200, json: async () => ({}), headers: { get: () => null } }; }
        return await inner(url, o);
    })(g.deps.fetch);
    g.grant = YT_SCOPES.join(" ");
    const denied = await socialYoutubeCallback(env, g.deps, { code: "c", state }, T0);
    t("3 the upload box unticked at Google: result is 'scopes' and nothing is kept", [denied.result, one(env, "SELECT sealed_refresh r FROM social_connection WHERE id = 'apex-youtube-en'").r], ["scopes", null]);
    const again = await socialYoutubeStart(env, "apex", "apex-youtube-en", "Alice", T0, true);
    g.grant = YT_POSTING_SCOPES.join(" ");
    const good = await socialYoutubeCallback(env, g.deps, { code: "c", state: new URL(again.auth_url).searchParams.get("state") }, T0);
    const c = one(env, "SELECT sealed_refresh r, scopes s, state st FROM social_connection WHERE id = 'apex-youtube-en'");
    t("3 with every box ticked the channel is connected for posting, the refresh token is sealed and the permissions are stored", [good.result, c.r === "sealed:" + SECRETS.refresh, c.s.split(" ").includes(YT_UPLOAD_SCOPE), c.st], ["ok", true, true, "connected"]);
}

// ---- 4. Google refuses ------------------------------------------------------------------------------------------------------
{
    const r = await setup(); r.g.initFails = { status: 403, body: { error: { code: 403, errors: [{ reason: "quotaExceeded", message: "PRIVATE TEXT FROM GOOGLE" }] } } };
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    const a = st(r.env, r.id);
    t("4 quota used up: held as 'quota used', no upload, no retry loop, the sending mark is not set", [a.status, a.error_code, r.g.puts().length, r.g.inits().length, yrow(r.env, r.id).put_started], ["held", "quota_used", 0, 1, 0]);
    t("4 the words for the screen are Apex's own, never Google's", [JSON.stringify(a).includes("PRIVATE TEXT"), (await call(r.env, "list", { query: { month: "2026-12" } })).json.needs_you.items[0].reason.en], [false, "YouTube's upload limit for today is used. Schedule it again tomorrow."]);
    await socialPublishTick(r.env, SLOT + 30 * MIN, r.deps);
    t("4 a held video is not tried again by itself", [r.g.inits().length, st(r.env, r.id).status], [1, "held"]);
    t("4 a person is told (once)", notes.length, 1);
}
{
    const r = await setup(); r.g.tokenFails = { status: 400, body: { error: "invalid_grant" } };
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    const a = st(r.env, r.id);
    t("5 an expired or revoked sign in: held as 'needs reconnect', the channel is marked, no upload", [a.status, a.error_code, one(r.env, "SELECT state FROM social_connection WHERE id = 'apex-youtube-en'").state, r.g.inits().length, r.g.puts().length], ["held", "needs_reconnect", "needs_reconnect", 0, 0]);
}
{
    const r = await setup(); r.g.tokenFails = { status: 500, body: { error: "backend" } };
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("5b a passing Google fault on the token step is retried later (after 5 minutes), nothing was sent", [st(r.env, r.id).status, st(r.env, r.id).error_code, r.g.puts().length], ["retry", "transient", 0]);
    r.g.tokenFails = null;
    await socialPublishTick(r.env, SLOT + 2 * MIN, r.deps);
    t("5b it does not retry before its time", r.g.puts().length, 0);
    await socialPublishTick(r.env, SLOT + 7 * MIN, r.deps);
    t("5b then it goes out once", [st(r.env, r.id).status, r.g.puts().length], ["published", 1]);
}
{
    const r = await setup(); r.g.putFails = { status: 400, body: { error: { code: 400, errors: [{ reason: "invalidMetadata" }] } } };
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    const a = st(r.env, r.id);
    t("6 Google refuses the video (4xx): failed with its own words, and a later try is allowed again (no video was made)", [a.status, a.error_code, yrow(r.env, r.id).put_started], ["failed", "youtube_rejected", 0]);
}
{
    const r = await setup(); r.g.putFails = { status: 403, body: { error: { code: 403, errors: [{ reason: "uploadLimitExceeded" }] } } };
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("6b a quota answer to the upload itself is held as 'quota used'", [st(r.env, r.id).status, st(r.env, r.id).error_code], ["held", "quota_used"]);
}
{
    const r = await setup(); r.g.initFails = { status: 403, body: { error: { code: 403, errors: [{ reason: "insufficientPermissions" }] } } };
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("6c Google says the permission is not enough: held as 'needs upload permission' and the channel says so", [st(r.env, r.id).error_code, one(r.env, "SELECT state FROM social_connection WHERE id = 'apex-youtube-en'").state], ["needs_upload_permission", "missing_scope"]);
}
t("6d the answers are told apart", [classifyYoutube(401, null).kind, classifyYoutube(429, null).kind, classifyYoutube(403, { error: { errors: [{ reason: "quotaExceeded" }] } }).kind, classifyYoutube(403, { error: { errors: [{ reason: "insufficientPermissions" }] } }).kind, classifyYoutube(413, null).kind, classifyYoutube(400, null).kind, classifyYoutube(503, null).kind, classifyYoutube(0, null).kind], ["auth", "quota", "quota", "scope", "too_large", "rejected", "transient", "transient"]);

// ---- 7. an answer that is lost ------------------------------------------------------------------------------------------------
{
    const r = await setup(); r.g.putThrows = true;
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    const a = st(r.env, r.id);
    t("7 the connection drops during the upload: Unknown outcome for a person, never a blind retry", [a.status, a.unknown_outcome, a.error_code, yrow(r.env, r.id).put_started], ["unknown", 1, "unknown_outcome", 1]);
    t("7 a person is told, and Apex looked once at the channel's newest uploads", [notes.length, r.g.calls.filter((c) => c.path === "/youtube/v3/playlistItems").length], [1, 1]);
    t("7 the look used the channel's uploads list, not a search", r.g.calls.find((c) => c.path === "/youtube/v3/playlistItems").query.playlistId, "UU" + CH.en.slice(2));
    r.g.putThrows = false;
    for (const when of [10 * MIN, 30 * MIN, 90 * MIN]) { await socialPublishTick(r.env, SLOT + when, r.deps); }
    t("7 many ticks later the video was still sent only once", [r.g.puts().length, st(r.env, r.id).status], [1, "unknown"]);
    const noConfirm = await call(r.env, "retry-now", { body: { item_id: r.id } });
    t("7 Retry now needs the person to confirm after checking the channel", [noConfirm.status, st(r.env, r.id).status], [409, "unknown"]);
    const yes = await call(r.env, "retry-now", { body: { item_id: r.id, confirm_repost: true } });
    t("7 with the confirmation it is allowed again and the sending mark is cleared", [yes.status, st(r.env, r.id).status, yrow(r.env, r.id).put_started], [200, "retry", 0]);
    await socialPublishTick(r.env, SLOT + 100 * MIN, r.deps);
    t("7 then it uploads once more and is published", [r.g.puts().length, st(r.env, r.id).status], [2, "published"]);
}
{ // found on the channel
    const r = await setup(); r.g.putThrows = true;
    r.g.recent = [{ snippet: { title: "How to quote a job", publishedAt: new Date(SLOT + MIN).toISOString(), resourceId: { videoId: "vidFOUND0001" } } }];
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    const a = st(r.env, r.id);
    t("7b the video is found on the channel with the same title: published, no alert, no second upload", [a.status, a.platform_post_id, a.post_url, a.unknown_outcome, notes.length, r.g.puts().length], ["published", "vidFOUND0001", "https://www.youtube.com/watch?v=vidFOUND0001", 0, 0, 1]);
}
{ // an upload that answers with no video id
    const r = await setup(); r.g.putFails = { status: 200, body: {} };
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("7c a good status but no video id is also an unknown outcome (the video may exist)", [st(r.env, r.id).status, yrow(r.env, r.id).put_started], ["unknown", 1]);
}
{ // a server error on the upload: the answer may have been lost
    const r = await setup(); r.g.putFails = { status: 503, body: {} };
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("7d a 5xx on the upload is an unknown outcome, never a retry", [st(r.env, r.id).status, r.g.puts().length], ["unknown", 1]);
}

// ---- 8. never twice ------------------------------------------------------------------------------------------------------------------
{
    const r = await setup();
    await Promise.all([socialPublishTick(r.env, SLOT + MIN, r.deps), socialPublishTick(r.env, SLOT + MIN, r.deps)]);
    t("8 two ticks at the same moment upload once", [r.g.puts().length, st(r.env, r.id).status], [1, "published"]);
}
{
    const r = await setup();
    r.env.raw.prepare("UPDATE sched_youtube_post SET put_started = 1 WHERE item_id = ?").run(r.id);   // an earlier try that may have gone out
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("8b a sending mark left by an earlier try stops the upload: unknown outcome, nothing sent to Google", [st(r.env, r.id).status, st(r.env, r.id).error_code, r.g.calls.length], ["unknown", "unknown_outcome", 0]);
}
{
    const r = await setup();
    r.env.raw.prepare("UPDATE sched_item SET status = 'publishing', lock_until = ? WHERE id = ?").run(SLOT + 2 * MIN, r.id);   // a tick that died in the middle
    await socialPublishTick(r.env, SLOT + 30 * MIN, r.deps);
    t("8c a send that stopped in the middle (lock ran out) is an unknown outcome, never sent again", [st(r.env, r.id).status, st(r.env, r.id).error_code, r.g.puts().length], ["unknown", "lock_expired", 0]);
}
{
    const r = await setup({ bytes: 20000 });
    let during = null;
    r.g.onPut = () => { during = one(r.env, "SELECT status, lock_until FROM sched_item WHERE id = ?", r.id); };
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("8d during the upload the item is 'publishing' and its lock lasts 25 minutes, longer than the 5 of a picture (a long upload is not called lost by the next tick)", [during.status, during.lock_until - (SLOT + MIN)], ["publishing", 25 * MIN]);
    t("8e after the upload the lock is gone", st(r.env, r.id).lock_until, null);
}

// ---- 9. the rules a post must pass before it goes ---------------------------------------------------------------------------
{
    const r = await setup({ env: { SOCIAL_PUBLISH_ENABLED: "0" } });
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("9 with the master switch off (SOCIAL_PUBLISH_ENABLED not 1) nothing is sent and the post stays scheduled", [st(r.env, r.id).status, r.g.calls.length], ["scheduled", 0]);
}
{
    const r = await setup({ postingOff: true });
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("10 with the account's 'Posting is on' box not ticked the video is held and nothing is sent", [st(r.env, r.id).status, st(r.env, r.id).error_code, r.g.calls.length], ["held", "posting_off", 0]);
    t("10 scheduling it warns the person in both languages", r.warnings.map((w) => [w.code, w.en.length > 0, w.pt.length > 0]), [["posting_off", true, true]]);
}
{
    const env = envYt(), g = google(); await enable(env, "apex-youtube-en");
    const d = await scheduledVideo(env, { draftOnly: true });
    await socialPublishTick(env, SLOT + MIN, tickDeps(g));
    t("11 a draft (not approved, not scheduled) is never picked up", [st(env, d.id).status, g.calls.length], ["draft", 0]);
}
{
    const r = await setup();
    r.env.raw.prepare("UPDATE sched_item SET approved_by = 'owner@x.test' WHERE id = ?").run(r.id);
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("11b an approval by someone who is not staff does not count: held, nothing sent", [st(r.env, r.id).error_code, r.g.calls.length], ["approver", 0]);
}
{
    const r = await setup();
    r.env.raw.prepare("UPDATE sched_item SET approved_by = 'claude@x.test' WHERE id = ?").run(r.id);
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("11c an approval by a name that is not a person (claude, bot, api) does not count", [st(r.env, r.id).error_code, r.g.calls.length], ["approver", 0]);
}
{
    const r = await setup({ privacy: "unlisted" });
    r.env.raw.prepare("UPDATE sched_youtube_post SET privacy = 'public' WHERE item_id = ?").run(r.id);
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("11d changing who can see the video after approval needs a new approval: held, nothing sent", [st(r.env, r.id).error_code, r.g.calls.length], ["approval_mismatch", 0]);
}
{
    const r = await setup();
    r.env.raw.prepare("UPDATE sched_item SET caption = 'changed after approval' WHERE id = ?").run(r.id);
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("11e changing the words after approval needs a new approval", [st(r.env, r.id).error_code, r.g.calls.length], ["approval_mismatch", 0]);
}
{
    const r = await setup(); r.env.raw.prepare("UPDATE sched_youtube_post SET title = '   ' WHERE item_id = ?").run(r.id);
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("12 a missing title is held as 'title missing' (no upload)", [st(r.env, r.id).status, st(r.env, r.id).error_code, r.g.calls.length], ["held", "title_missing", 0]);
}
{
    const r = await setup(); r.env.raw.prepare("UPDATE social_media SET bytes = ? WHERE id = ?").run(400 * 1024 * 1024, r.vid);
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("13 a video that is too large is held as 'video too large' (no upload)", [st(r.env, r.id).status, st(r.env, r.id).error_code, r.g.calls.length], ["held", "video_too_large", 0]);
}
{
    const r = await setup({ env: {} }); r.env.YOUTUBE_CLIENT_ID = undefined;
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("14 without the Google client secrets in the Worker the video is held as 'not set up' and nothing is sent", [st(r.env, r.id).error_code, r.g.calls.length], ["youtube_not_set_up", 0]);
}
{
    const env = envYt(), g = google();
    await enable(env, "apex-youtube-en");
    const day = [];
    for (let i = 0; i < 2; i++) { day.push(await scheduledVideo(env, { slot: SLOT + i * 11 * MIN })); }
    await call(env, "account", { body: { connection_id: "apex-youtube-en", posting_enabled: true, daily_cap: 1 } });
    await socialPublishTick(env, SLOT + 12 * MIN, tickDeps(g));
    await socialPublishTick(env, SLOT + 14 * MIN, tickDeps(g));
    t("15 the account's daily cap holds the second video of the day", [g.puts().length, day.map((d) => st(env, d.id).status).sort()], [1, ["held", "published"]]);
}

// ---- 16. what the person can type ----------------------------------------------------------------------------------------------
{
    const env = envYt(), vid = (await upload(env, mp4Bytes(9000))).id, pic = (await upload(env, jpegBytes(4000))).id;
    const bad = async (y, label) => { const c = await call(env, "create", { body: { title: "x", scheduled_local: localOf(SLOT), items: [], youtube: [Object.assign({ language: "en", title: "ok", description: "d", media_ids: [vid] }, y)] } }); t("16 refused: " + label, [c.status, rows(env, "SELECT COUNT(*) n FROM sched_group")[0].n], [400, 0]); };
    await bad({ title: "a < b" }, "a title with an angle bracket (YouTube refuses it)");
    await bad({ description: "<b>x</b>" }, "a description with angle brackets");
    await bad({ description: "é".repeat(2600) }, "a description over 5,000 bytes (2,600 letters of 2 bytes)");
    await bad({ privacy: "everyone" }, "a privacy word that is not unlisted, private or public");
    await bad({ synthetic: "yes" }, "an AI mark that is not true or false");
    await bad({ media_ids: [] }, "no file");
    await bad({ media_ids: [vid, vid] }, "two files");
    const asItem = await call(env, "create", { body: { title: "x", items: [{ connection_id: "apex-youtube-en", format: "yt_short", caption: "x", media_ids: [vid], alt_texts: [""] }] } });
    t("16 a YouTube video cannot be made through the plain items list (only through the youtube list)", asItem.status, 400);
    const picture = await call(env, "create", { body: { title: "x", scheduled_local: localOf(SLOT), items: [], youtube: [{ language: "en", title: "A picture", description: "", media_ids: [pic] }] } });
    const s = await call(env, "schedule", { body: { item_id: picture.json.youtube[0].id } });
    t("16 a picture is saved as a draft but cannot be scheduled on YouTube: it needs a video", [picture.status, s.status, s.json.errors[0].code], [200, 400, "media_count"]);
    const cap = await call(env, "create", { body: { title: "x", scheduled_local: localOf(SLOT), items: [], youtube: [{ language: "en", title: "ok", description: "é".repeat(2500), media_ids: [vid] }] } });
    t("16 a description of exactly 5,000 bytes is accepted", cap.status, 200);
}
{
    const env = envYt(), vid = (await upload(env, mp4Bytes(9000))).id;
    const c = await call(env, "create", { body: { title: "x", scheduled_local: localOf(SLOT), items: [], youtube: [{ language: "en", title: "Title one", description: "d", media_ids: [vid], privacy: "unlisted" }] } });
    const id = c.json.youtube[0].id;
    await enable(env, "apex-youtube-en");
    await call(env, "schedule", { body: { item_id: id } });
    const e1 = await call(env, "update", { body: { item_id: id, yt_privacy: "public" } });
    t("17 changing who can see an approved video sends it back to a draft that needs approving again", [e1.status, e1.json.approval_reset, st(env, id).status, yrow(env, id).privacy], [200, true, "draft", "public"]);
    const e2 = await call(env, "update", { body: { item_id: id, yt_title: "Title <two>" } });
    t("17 an edit with angle brackets in the title is refused", e2.status, 400);
    const dup = await call(env, "duplicate", { body: { item_id: id } });
    t("17 a duplicate keeps the title, privacy and AI mark", [dup.status, yrow(env, dup.json.item.id).title, yrow(env, dup.json.item.id).privacy], [200, "Title one", "public"]);
    const a = await call(env, "account", { body: { connection_id: "apex-youtube-pt", posting_enabled: true } });
    t("17 the posting switch works for a YouTube channel", [a.status, a.json.account.posting_enabled], [200, true]);
    const other = await call(env, "account", { body: { connection_id: "apex-youtube-en", posting_enabled: true }, deps: { businessOf: () => "bizB" } });
    t("17 another business cannot touch Apex's YouTube channel", other.status, 404);
    const mp = await call(env, "mark-posted", { body: { item_id: id, post_url: "https://www.youtube.com/watch?v=abc" } });
    t("17 mark as posted is only for an unknown outcome (this draft is not)", mp.status, 409);
}
{
    const r = await setup(); r.g.putThrows = true;
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    const bad = await call(r.env, "mark-posted", { body: { item_id: r.id, post_url: "https://evil.example/watch?v=abc" } });
    const ok = await call(r.env, "mark-posted", { body: { item_id: r.id, post_url: "https://www.youtube.com/watch?v=abcdefghijk" } });
    t("17b after a lost answer a person who found the video can mark it posted with its YouTube address; another site's address is refused", [bad.status, ok.status, st(r.env, r.id).status, st(r.env, r.id).post_url], [400, 200, "published", "https://www.youtube.com/watch?v=abcdefghijk"]);
}

// ---- 18. the code itself -----------------------------------------------------------------------------------------------------------
{
    const pub = read("worker/social-youtube-publish.mjs"), tick = read("worker/social-publish-tick.mjs"), routes = read("worker/social-posts-routes.mjs");
    const code = (x) => x.replace(/\/\/.*$/gm, "");
    t("18 the publisher never logs", /console\.(log|error|warn|info)/.test(code(pub)), false);
    t("18 the publisher never writes the session address or a token to the database", /(INSERT|UPDATE)[^;]*\b(session|access|token)\b/i.test(code(pub).replace(/Authorization/g, "")), false);
    t("18 the tick hands YouTube items to the publisher, and the publisher is only reached by the tick", [/processYoutube/.test(tick), /processYoutube/.test(routes)], [true, false]);
    t("18 the publisher never schedules by Google's publishAt", /publishAt/.test(code(pub)), false);
    t("18 the publisher asks for the narrowest permission (upload) and no wider one", [/youtube\.upload/.test(read("worker/social-youtube-scopes.mjs")), (pub.match(/auth\/[a-z.\-]+/g) || []).length], [true, 0]);
    t("18 no route approves or publishes a YouTube video by another name", /case "(approve|publish|post-now|youtube-publish)"/.test(routes), false);
    t("18 the migration is additive only and says it is not applied", [/CREATE TABLE IF NOT EXISTS sched_youtube_post/.test(read("migrations/social_youtube_posting.sql")), /\b(ALTER|DROP|DELETE|UPDATE|INSERT)\b/i.test(read("migrations/social_youtube_posting.sql").replace(/--.*$/gm, "")), /NOT applied/.test(read("migrations/social_youtube_posting.sql"))], [true, false, true]);
    t("18 the new table is in the deletion registry", JSON.parse(read("data/deletion-registry-v1.json")).tables.sched_youtube_post, { action: "delete", where: "business_id = ?1", order: 50 });
    t("18 the existing connect still names only read permissions in its own file", (read("worker/social-youtube.mjs").match(/auth\/[a-z.\-]+/g) || []).sort(), ["auth/youtube.readonly", "auth/yt-analytics.readonly"]);
}

// ---- 19. nothing secret anywhere ----------------------------------------------------------------------------------------------------
t("19 no token, client secret or upload address reached any console line", secretsScan(logged, Object.values(SECRETS)), []);
finish();
