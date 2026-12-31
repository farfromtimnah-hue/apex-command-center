// Apex Post Scheduler: the YouTube publisher (Shorts and any other video), called by the SAME publish tick as the
// Meta publisher (worker/social-publish-tick.mjs) with the same rules:
//   * nothing runs unless SOCIAL_PUBLISH_ENABLED is "1" (the tick checks it) and the account's "Posting is on" box is ticked;
//   * only a post a person approved and scheduled is ever picked up (the approval hash is checked again here);
//   * it never uploads twice: a "sending" mark is written BEFORE the bytes leave, and an answer that is lost after
//     that point is "Unknown outcome" for a person to check, never a blind retry.
// Google's resumable upload (YouTube Data API v3 videos.insert):
//   1. POST the title, words and settings to the upload address; Google answers with a session address (Location).
//   2. PUT the file bytes to that address. The answer holds the new video.
// The session address and the sign in token are never written to a log, a table or an error text. Only the video id
// and its watch address are kept after a success. The answer body is never logged.
// The scheduling is Apex's own tick: status.publishAt is NOT used.

import { youtubeAccess, youtubeSetUp, YT_DATA } from "./social-youtube.mjs";
import { youtubeCanUpload } from "./social-youtube-scopes.mjs";
import { approvalHash, cleanCaption, cleanTitle, orderMedia, parseIdList, validateItem, DAILY_CAP_DEFAULT, LIMITS, YT_LOCK_MS } from "./social-publish.mjs";

export const YT_UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
const SESSION_PREFIX = "https://www.googleapis.com/upload/youtube/";
const CATEGORY_ID = "22";                 // "People & Blogs": the default category of a channel upload (UNPROVEN that insert needs one)
const REQUESTS_NEEDED = 6;                // token, session, upload, and room to look for the video after a lost answer
const PUT_TIMEOUT_MS = 20 * 60000;
const iso = (ms) => new Date(ms).toISOString();
const SAFE_ID = /^[A-Za-z0-9_-]{5,20}$/;

// The video settings of one item live in sched_youtube_post. A missing row means the migration or the item is wrong.
export async function youtubeRowOf(env, row) {
    try { return await env.DB.prepare("SELECT * FROM sched_youtube_post WHERE item_id = ? AND business_id = ?").bind(row.id, row.business_id).first(); }
    catch (e) { return null; }
}
// The item with its video settings on it, the shape approvalHash and validateItem read.
export function withYoutube(row, yt) {
    return Object.assign({}, row, { yt_title: yt ? yt.title : "", yt_privacy: yt ? yt.privacy : "", yt_synthetic: yt ? (yt.synthetic ? 1 : 0) : 0 });
}

// What Google's answer means. status is the HTTP status (0 when nothing came back), data the parsed body or null.
// Returns { kind, code }: auth, scope, quota, too_large, rejected, transient. code is a short safe word, never Google's text.
export function classifyYoutube(status, data) {
    const err = data && data.error;
    const reasons = [];
    if (err && Array.isArray(err.errors)) { err.errors.forEach((e) => { if (e && typeof e.reason === "string") { reasons.push(e.reason); } }); }
    if (err && typeof err.status === "string") { reasons.push(err.status); }
    const has = (re) => reasons.some((r) => re.test(r));
    const word = (reasons[0] || "").replace(/[^A-Za-z0-9_]/g, "").slice(0, 40);
    if (status === 401) { return { kind: "auth", code: "http 401" }; }
    if (has(/insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|forbiddenInsufficient/i)) { return { kind: "scope", code: word || "scope" }; }
    if (status === 429 || has(/quota|rateLimit|dailyLimit|uploadLimit|RESOURCE_EXHAUSTED/i)) { return { kind: "quota", code: word || "http " + status }; }
    if (status === 413 || has(/mediaBodyRequired|uploadTooLarge|fileTooLarge/i)) { return { kind: "too_large", code: word || "http " + status }; }
    if (status === 0 || status === 408 || status >= 500) { return { kind: "transient", code: status ? "http " + status : "network" }; }
    if (status >= 400) { return { kind: "rejected", code: ("http " + status + " " + word).trim() }; }
    return { kind: "transient", code: "http " + status };
}

async function readJson(res) { try { return await res.json(); } catch (e) { return null; } }

// ---- the checks before any outside call ---------------------------------------------------------------------------------
async function preflight(ctx, deps, row, conn, h) {
    const env = ctx.env, ms = ctx.ms;
    // WHO approved: the ONE rule of the publish tick (approverOk, handed in with the tick's helpers). An Apex item needs a
    // staff person; a client business's item needs the owner login of that very business. With no rule handed in, nothing goes out.
    if (typeof h.approverOk !== "function" || !(await h.approverOk(env, row))) { await h.hold(env, deps, row, conn, "approver", "", ms); return null; }
    if (!conn || !conn.sealed_refresh || conn.state === "not_connected") { await h.hold(env, deps, row, conn, "not_connected", "", ms); return null; }
    if (conn.state === "needs_reconnect") { await h.hold(env, deps, row, conn, "needs_reconnect", "", ms); return null; }
    if (!youtubeCanUpload(conn)) { await h.hold(env, deps, row, conn, "needs_upload_permission", "", ms); return null; }
    if (!youtubeSetUp(env)) { await h.hold(env, deps, row, conn, "youtube_not_set_up", "", ms); return null; }
    const yt = await youtubeRowOf(env, row);
    if (!yt) { await h.hold(env, deps, row, conn, "invalid", "the video settings are missing", ms); return null; }
    const item = withYoutube(row, yt);
    if (!cleanTitle(item.yt_title)) { await h.hold(env, deps, row, conn, "title_missing", "", ms); return null; }
    const ids = parseIdList(row.media_ids);
    const media = orderMedia(row, ids.length ? ((await env.DB.prepare("SELECT id, business_id, kind, mime, bytes, r2_key, sha256, check_state FROM social_media WHERE business_id = ? AND id IN (" + ids.map(() => "?").join(",") + ")").bind(row.business_id, ...ids).all()).results || []) : []);
    if (!row.approved_hash || (await approvalHash(item, media)) !== row.approved_hash) { await h.hold(env, deps, row, conn, "approval_mismatch", "", ms); return null; }
    const v = validateItem(item, media, conn);
    if (!v.ok) { await h.hold(env, deps, row, conn, v.errors[0].code === "title_missing" ? "title_missing" : "invalid", v.errors[0].en, ms); return null; }
    if (Number(media[0].bytes) > LIMITS.ytMaxBytes) { await h.hold(env, deps, row, conn, "video_too_large", "", ms); return null; }
    const acct = await env.DB.prepare("SELECT posting_enabled, daily_cap FROM sched_account WHERE connection_id = ? AND business_id = ?").bind(row.connection_id, row.business_id).first();
    if (!acct || !acct.posting_enabled) { await h.hold(env, deps, row, conn, "posting_off", "", ms); return null; }
    const cap = Math.min(Number(acct.daily_cap) || DAILY_CAP_DEFAULT, LIMITS.ytDailyUploads);
    const used = await env.DB.prepare("SELECT COUNT(*) n FROM sched_item WHERE business_id = ? AND connection_id = ? AND status IN ('published', 'unknown') AND COALESCE(published_at, updated_at) >= ?").bind(row.business_id, row.connection_id, iso(ms - 24 * 3600000)).first();
    if (Number(used.n) >= cap) { await h.hold(env, deps, row, conn, "daily_cap", "", ms); return null; }
    // A sending mark from an earlier attempt means a video may already be on the channel. Nothing is sent: a person checks.
    if (yt.put_started) { await h.unknown(env, deps, row, conn, "unknown_outcome", "an earlier upload may have gone out", ms, ["scheduled", "retry"]); return null; }
    return { item, yt, media: media[0] };
}

// ---- what to do with a failure ----------------------------------------------------------------------------------------------
// sent: the bytes may have reached Google. A transient failure then is never retried on its own.
async function afterFailure(ctx, deps, row, conn, f, sent, h) {
    const env = ctx.env, ms = ctx.ms;
    if (f.kind === "auth") { return await h.hold(env, deps, row, conn, "needs_reconnect", f.code, ms, "needs_reconnect"); }
    if (f.kind === "scope") { return await h.hold(env, deps, row, conn, "needs_upload_permission", f.code, ms, "missing_scope"); }
    if (f.kind === "quota") { return await h.hold(env, deps, row, conn, "quota_used", f.code, ms); }
    if (f.kind === "too_large") { return await h.hold(env, deps, row, conn, "video_too_large", f.code, ms); }
    if (f.kind === "rejected") { return await h.fail(env, deps, row, conn, "youtube_rejected", f.code, ms); }
    if (f.kind === "budget") { await h.moveTo(env, row, "scheduled", { attempts: Math.max(0, row.attempts - 1) }, ms, ["publishing"]); return; }
    if (!sent) { return await h.retryOrFail(env, deps, row, conn, "transient", f.code, ms); }
    return await lostAnswer(ctx, deps, row, conn, f.access, h);
}

// The answer to the upload was lost: the video may be on the channel. Mark it unknown, look once, then ask a person.
async function lostAnswer(ctx, deps, row, conn, access, h) {
    const env = ctx.env, ms = ctx.ms;
    const ok = await h.moveTo(env, row, "unknown", { unknown_outcome: 1, error_code: "unknown_outcome", error_text: "the answer to the upload was lost" }, ms, ["publishing"]);
    if (!ok) { return; }
    await h.logRow(env, row, "unknown", "answer lost", null, ms);
    const found = access && ctx.left > 0 ? await lookForVideo(ctx, row, conn, access) : null;
    if (found) { await h.publishedNow(env, row, found.id, watchUrl(found.id), "found on the channel", ms, ["unknown"]); return; }
    await h.alertPerson(env, deps, row, conn, "unknown", "unknown_outcome", ms);
}

const watchUrl = (id) => "https://www.youtube.com/watch?v=" + id;

// Looks once at the channel's newest uploads for the same title, made since the attempt began.
async function lookForVideo(ctx, row, conn, access) {
    try {
        const yt = await youtubeRowOf(ctx.env, row);
        if (!yt || !/^UC[A-Za-z0-9_-]{10,}$/.test(String(conn.account_id || ""))) { return null; }
        const since = (yt.attempt_at ? Date.parse(yt.attempt_at) : ctx.ms) - 5 * 60000;
        const url = YT_DATA + "/playlistItems?part=snippet&maxResults=10&playlistId=UU" + encodeURIComponent(conn.account_id.slice(2));
        const res = await ctx.deps.fetch(url, { headers: { Authorization: "Bearer " + access } });
        const data = res.ok ? await readJson(res) : null;
        const list = data && Array.isArray(data.items) ? data.items : [];
        for (const it of list) {
            const s = it && it.snippet;
            const id = s && s.resourceId && s.resourceId.videoId;
            const when = s ? Date.parse(s.publishedAt || "") : NaN;
            if (s && s.title === cleanTitle(yt.title) && SAFE_ID.test(String(id || "")) && (Number.isNaN(when) || when >= since)) { return { id: String(id) }; }
        }
    } catch (e) { /* nothing found: the person is asked */ }
    return null;
}

// ---- one item ----------------------------------------------------------------------------------------------------------------------
// h = the tick's own state changers, passed in so this file never imports the tick.
export async function processYoutube(ctx, deps, row, conn, h) {
    const env = ctx.env, ms = ctx.ms;
    const pre = await preflight(ctx, deps, row, conn, h);
    if (!pre) { return; }
    if (ctx.left < REQUESTS_NEEDED) { return; }   // not enough budget: left for the next tick, nothing written
    const file = await env.ASSETS.get(pre.media.r2_key);
    if (!file) { await h.hold(env, deps, row, conn, "media_missing", "", ms); return; }
    if (!(await h.claim(env, row, ms))) { return; }
    row.attempts += 1;
    // A video can take longer to upload than the normal lock: the lock must outlive it, or another tick would call it lost.
    await env.DB.prepare("UPDATE sched_item SET lock_until = ? WHERE id = ? AND business_id = ? AND status = 'publishing'").bind(ms + YT_LOCK_MS, row.id, row.business_id).run();

    let access;
    try { access = await youtubeAccess(env, ctx.deps, conn); }
    catch (e) {
        const k = e && e.social && e.social.kind === "auth" ? "auth" : "transient";
        return await afterFailure(ctx, deps, row, conn, { kind: k, code: (e && e.social && e.social.code) || "network" }, false, h);
    }

    // 1. the session: nothing is on YouTube yet, so any failure here is safe to retry or hold.
    const meta = {
        snippet: { title: cleanTitle(pre.item.yt_title), description: cleanCaption(row.caption), categoryId: CATEGORY_ID },
        status: {
            privacyStatus: pre.item.yt_privacy,
            selfDeclaredMadeForKids: false,
            containsSyntheticMedia: !!pre.item.yt_synthetic,
            paidProductPlacementDetails: { hasPaidProductPlacement: false }
        }
    };
    let session = null;
    try {
        const res = await ctx.deps.fetch(YT_UPLOAD_URL, {
            method: "POST",
            headers: { Authorization: "Bearer " + access, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Length": String(pre.media.bytes), "X-Upload-Content-Type": pre.media.mime || "video/mp4" },
            body: JSON.stringify(meta)
        });
        if (!res.ok) { return await afterFailure(ctx, deps, row, conn, classifyYoutube(res.status, await readJson(res)), false, h); }
        session = res.headers && res.headers.get ? res.headers.get("location") : null;
    } catch (e) { return await afterFailure(ctx, deps, row, conn, { kind: "transient", code: "network" }, false, h); }
    // The token is only ever sent to Google's own upload address.
    if (typeof session !== "string" || !session.startsWith(SESSION_PREFIX)) { return await afterFailure(ctx, deps, row, conn, { kind: "transient", code: "no session" }, false, h); }

    // 2. the sending mark, written BEFORE the bytes leave. Two ticks cannot both pass this line.
    const attempt = crypto.randomUUID();
    const mark = await env.DB.prepare("UPDATE sched_youtube_post SET put_started = 1, attempt_id = ?, attempt_at = ?, updated_at = ? WHERE item_id = ? AND business_id = ? AND put_started = 0")
        .bind(attempt, iso(ms), iso(ms), row.id, row.business_id).run();
    if (!mark.meta || mark.meta.changes !== 1) { return; }
    await h.logRow(env, row, "sending", "upload started", null, ms);

    // 3. the bytes
    let res = null, data = null, thrown = false;
    try {
        res = await ctx.deps.fetch(session, {
            method: "PUT",
            headers: { Authorization: "Bearer " + access, "Content-Type": pre.media.mime || "video/mp4", "Content-Length": String(pre.media.bytes) },
            body: file.body,
            signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(PUT_TIMEOUT_MS) : undefined
        });
        data = await readJson(res);
    } catch (e) { thrown = true; }
    const id = data && data.id;
    if (!thrown && res.ok && typeof id === "string" && SAFE_ID.test(id)) {
        await h.publishedNow(env, row, id, watchUrl(id), "published", ms, ["publishing"]);
        return;
    }
    const f = classifyYoutube(thrown ? 0 : res.status, data);
    f.access = access;
    // Google answered with a refusal (4xx): no video was made, so a later try is allowed again.
    // Anything else (no answer, 5xx, a good status with no video id) may have made the video: it stays marked.
    const refused = !thrown && res.status >= 400 && res.status < 500 && res.status !== 408;
    if (refused) { await env.DB.prepare("UPDATE sched_youtube_post SET put_started = 0, updated_at = ? WHERE item_id = ? AND business_id = ?").bind(iso(ms), row.id, row.business_id).run(); }
    if (!refused) { f.kind = "transient"; }
    return await afterFailure(ctx, deps, row, conn, f, !refused, h);
}
