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
// and its watch address are kept after a success. A FAILED answer leaves one scrubbed proof line (status, a few headers, 200 characters: worker/social-youtube-proof.mjs); a good answer's body is never logged.
// The scheduling is Apex's own tick: status.publishAt is NOT used.

import { youtubeAccess, youtubeSetUp, YT_DATA } from "./social-youtube.mjs";
import { youtubeCanUpload } from "./social-youtube-scopes.mjs";
import { closeBody, copyOfFailure, writeProof, writeSizeNote } from "./social-youtube-proof.mjs";
import { approvalHash, cleanCaption, cleanTitle, kidsAnswerOf, orderMedia, parseIdList, validateItem, DAILY_CAP_DEFAULT, LIMITS, YT_LOCK_MS } from "./social-publish.mjs";

export const YT_UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
const SESSION_PREFIX = "https://www.googleapis.com/upload/youtube/";
const CATEGORY_ID = "22";                 // "People & Blogs": the default category of a channel upload (UNPROVEN that insert needs one)
const REQUESTS_NEEDED = 6;                // token, session, upload, and room to look for the video after a lost answer
const PUT_TIMEOUT_MS = 20 * 60000;
// ---- the chunked resumable upload, for files ABOVE CHUNK_BYTES only ------------------------------------------------------
// WHY (UNPROVEN): on 12/31/2026 two files of 106,899,163 and 106,925,366 bytes were answered "http 413" on the ONE big PUT,
// while 49,375,835 and 63,147,105 byte files worked. WHO sent the 413 and whether 100 MiB is the threshold is UNPROVEN
// (Cloudflare documents a 100 MiB outgoing body limit only for Durable Objects and Containers, not for a plain Worker). This
// chunked path is a HYPOTHESIS that the real posts test; Google calls chunking discouraged. If it fails too, the proof line
// (worker/social-youtube-proof.mjs) holds the headers that say who refused. Files up to CHUNK_BYTES keep the old single PUT.
export const CHUNK_BYTES = 64 * 1024 * 1024;       // 67,108,864, a multiple of 262,144
export const CHUNK_QUANTUM = 262144;               // Google: every chunk but the last is a multiple of 256 KiB
export const MAX_STATUS_QUERIES = 3;               // per item per tick
const CHUNK_TIMEOUT_MS = 5 * 60000;
const CRON_WALL_MS = 15 * 60000;                   // Cloudflare: a scheduled Worker may run 15 minutes of wall time (read 01/01/2027)
const CHUNK_SAFETY_MS = 2 * 60000;
const STATUS_WAIT_MS = 2000;
// The whole request need of one item, checked BEFORE the claim: token 1 + session 1 + one PUT per chunk + status queries 3 + 1 look at the channel.
export function requestsNeeded(bytes, chunkBytes) {
    const cb = chunkBytes || CHUNK_BYTES;
    return Number(bytes) > cb ? Math.ceil(Number(bytes) / cb) + 2 + MAX_STATUS_QUERIES + 1 : REQUESTS_NEEDED;
}
const chunkSizeOf = (ctx) => { const c = ctx.deps && ctx.deps.ytChunkBytes; return Number.isInteger(c) && c > 0 && c % CHUNK_QUANTUM === 0 ? c : CHUNK_BYTES; };
const iso = (ms) => new Date(ms).toISOString();
const SAFE_ID = /^[A-Za-z0-9_-]{5,20}$/;

// The video settings of one item live in sched_youtube_post. A missing row means the migration or the item is wrong.
export async function youtubeRowOf(env, row) {
    try { return await env.DB.prepare("SELECT * FROM sched_youtube_post WHERE item_id = ? AND business_id = ?").bind(row.id, row.business_id).first(); }
    catch (e) { return null; }
}
// The item with its video settings on it, the shape approvalHash and validateItem read.
export function withYoutube(row, yt) {
    return Object.assign({}, row, { yt_title: yt ? yt.title : "", yt_privacy: yt ? yt.privacy : "", yt_synthetic: yt ? (yt.synthetic ? 1 : 0) : 0, yt_made_for_kids: yt ? kidsAnswerOf(yt.made_for_kids) : null });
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
    // "Made for kids" is the owner's own legal answer for THIS video. No answer, no upload, and nothing is guessed: no call to Google is made
    // before this line. The held text names the post, the field and what to do (the card shows the same in plain words).
    if (kidsAnswerOf(item.yt_made_for_kids) === null) {
        await h.hold(env, deps, row, conn, "made_for_kids_missing", "post \"" + Array.from(cleanTitle(item.yt_title)).slice(0, 50).join("") + "\" (item " + row.id + "): the Made for kids answer is empty (" + (yt.made_for_kids === undefined ? "the column is missing: migration 2027-01-02_youtube_made_for_kids.sql not applied" : "never answered") + "). Open the post, choose Yes or No, approve again.", ms);
        return null;
    }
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
    const total = Number(pre.media.bytes), chunkBytes = chunkSizeOf(ctx), chunked = total > chunkBytes;
    if (ctx.left < requestsNeeded(total, chunkBytes)) { return; }   // not enough budget: left for the next tick, nothing written
    // Up to CHUNK_BYTES: the old path opens the whole file once. Above it: only the size is read here, the bytes come chunk by chunk.
    let file = null, r2Size;
    if (chunked) {
        const head = await env.ASSETS.head(pre.media.r2_key);
        if (!head) { await h.hold(env, deps, row, conn, "media_missing", "", ms); return; }
        r2Size = head.size;
    } else {
        file = await env.ASSETS.get(pre.media.r2_key);
        if (!file) { await h.hold(env, deps, row, conn, "media_missing", "", ms); return; }
        r2Size = file.size;
    }
    // The file in R2 must be the file that was approved. No outside request has been made; only the hold is written.
    if (typeof r2Size === "number" && Number.isFinite(r2Size) && r2Size !== total) {
        await writeSizeNote(h, env, row, ms, r2Size, total);
        await closeBody(file);
        await h.hold(env, deps, row, conn, "media_size_mismatch", "", ms);
        return;
    }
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
            selfDeclaredMadeForKids: kidsAnswerOf(pre.item.yt_made_for_kids) === 1,   // the owner's answer for this video; preflight held every unanswered one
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
    const startedAt = ctx.deps.nowMs ? ctx.deps.nowMs() : Date.now();
    if (chunked) { return await uploadChunked(ctx, deps, row, conn, h, { access, session, pre, total, chunkBytes, r2Size, startedAt }); }
    let res = null, data = null, thrown = false, copy = null, err = null;
    try {
        res = await ctx.deps.fetch(session, {
            method: "PUT",
            headers: { Authorization: "Bearer " + access, "Content-Type": pre.media.mime || "video/mp4", "Content-Length": String(pre.media.bytes) },
            body: file.body,
            signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(PUT_TIMEOUT_MS) : undefined
        });
        copy = copyOfFailure(res);   // a failed answer is copied BEFORE readJson reads it; a good answer is never copied
        data = await readJson(res);
    } catch (e) { thrown = true; err = e; }
    const id = data && data.id;
    if (!thrown && res.ok && typeof id === "string" && SAFE_ID.test(id)) {
        await h.publishedNow(env, row, id, watchUrl(id), "published", ms, ["publishing"]);
        return;
    }
    // The proof: who answered and with what (status, a few headers, 200 characters of the body). It never changes the outcome below.
    await writeProof(h, env, row, ms, { where: "single put", res, copy, thrown, error: err, noBody: !thrown && res && res.ok, sentLength: pre.media.bytes, bodyKind: "stream", r2Size, rowBytes: total });
    const f = classifyYoutube(thrown ? 0 : res.status, data);
    f.access = access;
    // Google answered with a refusal (4xx): no video was made, so a later try is allowed again.
    // Anything else (no answer, 5xx, a good status with no video id) may have made the video: it stays marked.
    const refused = !thrown && res.status >= 400 && res.status < 500 && res.status !== 408;
    if (refused) { await env.DB.prepare("UPDATE sched_youtube_post SET put_started = 0, updated_at = ? WHERE item_id = ? AND business_id = ?").bind(iso(ms), row.id, row.business_id).run(); }
    if (!refused) { f.kind = "transient"; }
    return await afterFailure(ctx, deps, row, conn, f, !refused, h);
}

// ---- the chunked upload (see the note at the top: a hypothesis, not a proven cure) --------------------------------------------
// put_started is already 1 when this runs (written before any byte left). It goes back to 0 ONLY when Google's answer proves no
// video can exist: a refusal (4xx) while the last chunk has NOT been sent (a resumable upload that is not complete makes no video).
async function uploadChunked(ctx, deps, row, conn, h, a) {
    const env = ctx.env, ms = ctx.ms, total = a.total, cb = a.chunkBytes, access = a.access, session = a.session;
    const nowMs = () => (ctx.deps.nowMs ? ctx.deps.nowMs() : Date.now());
    const sleep = ctx.deps.sleep || ((n) => new Promise((r) => setTimeout(r, n)));
    const mime = a.pre.media.mime || "video/mp4";
    const deadline = Math.min(YT_LOCK_MS, CRON_WALL_MS) - CHUNK_SAFETY_MS;   // the lock (25 min) and the cron wall time (15 min): the shorter wins
    const signal = () => (typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(CHUNK_TIMEOUT_MS) : undefined);
    const auth = { Authorization: "Bearer " + access };
    let start = 0, queries = 0, finalSent = false, loops = 0;
    const maxLoops = Math.ceil(total / cb) + MAX_STATUS_QUERIES * 2 + 2;

    // Path c: the answer is not known. put_started stays 1, the existing lost answer path looks once and asks a person. Nothing is sent again.
    const unknownNow = async () => await afterFailure(ctx, deps, row, conn, { kind: "transient", code: "network", access }, true, h);
    // A refusal while the last chunk is not sent: no video exists, a later try starts a new session at byte 0.
    const resetAndClassify = async (status, data) => {
        await env.DB.prepare("UPDATE sched_youtube_post SET put_started = 0, updated_at = ? WHERE item_id = ? AND business_id = ?").bind(iso(ms), row.id, row.business_id).run();
        const f = classifyYoutube(status, data); f.access = access;
        return await afterFailure(ctx, deps, row, conn, f, false, h);
    };
    const proofOf = async (where, extra) => await writeProof(h, env, row, ms, Object.assign({ where, bodyKind: "stream", r2Size: a.r2Size, rowBytes: total }, extra));
    const heldFrom = (res) => {   // the bytes Google holds, from a 308's Range header; null when the header is not understood
        const r = res.headers && res.headers.get ? res.headers.get("range") : null;
        if (r === null || r === undefined || r === "") { return 0; }
        const m = /^bytes=0-(\d{1,15})$/.exec(String(r).trim());
        return m ? Number(m[1]) + 1 : null;
    };
    // Ask where the upload stands: an empty PUT with Content-Range bytes */TOTAL.
    const askStatus = async () => {
        while (queries < MAX_STATUS_QUERIES && ctx.left >= 1) {
            queries++;
            await sleep(STATUS_WAIT_MS);
            let res, data = null, copy = null;
            try {
                res = await ctx.deps.fetch(session, { method: "PUT", redirect: "manual", headers: Object.assign({ "Content-Length": "0", "Content-Range": "bytes */" + total }, auth), signal: signal() });
                if (res.status !== 308) { copy = copyOfFailure(res); data = await readJson(res); }
            } catch (e) { continue; }   // no answer: ask again (the tries are counted)
            if ((res.status === 200 || res.status === 201) && data && typeof data.id === "string" && SAFE_ID.test(data.id)) { return { kind: "done", id: data.id }; }
            if (res.status === 308) {
                const held = heldFrom(res);
                return held === null || held >= total ? { kind: "unknown" } : { kind: "incomplete", held };
            }
            await proofOf("status query", { res, copy, sentLength: "0", noBody: res.ok });
            if (res.status >= 400 && res.status < 500 && res.status !== 408) { return { kind: "refused", status: res.status, data }; }
            // 408, 5xx or a good status without a video: ask again while tries remain
        }
        return { kind: "unknown" };
    };

    while (true) {
        if (++loops > maxLoops) { return await unknownNow(); }
        const end = Math.min(start + cb, total) - 1, isFinal = end === total - 1, len = end - start + 1;
        // Timing: YT_LOCK_MS and the cron wall time win. No chunk starts if it could run past the shorter of them.
        if (nowMs() - a.startedAt + CHUNK_TIMEOUT_MS > deadline) {
            if (!finalSent && start === 0) { return await resetAndClassify(0, null); }
            return await unknownNow();
        }
        // One chunk plus one status query must still fit: running out of budget must never start a chunk it cannot follow up.
        if (ctx.left < 2) { return finalSent || start > 0 ? await unknownNow() : await resetAndClassify(0, null); }
        let body;
        try {
            const part = await env.ASSETS.get(a.pre.media.r2_key, { range: { offset: start, length: len } });
            if (!part || !part.body) { throw new Error("no bytes"); }
            body = part.body;
        } catch (e) {
            // Nothing of this chunk left. The last chunk is not sent, so no video can exist: a later try starts again.
            if (!finalSent) { return await resetAndClassify(0, null); }
            return await unknownNow();
        }
        if (isFinal) { finalSent = true; }   // set immediately BEFORE the last chunk's PUT starts
        const where = "chunk bytes " + start + "-" + end + "/" + total;
        let res = null, data = null, thrown = false, copy = null, err = null;
        try {
            res = await ctx.deps.fetch(session, {
                method: "PUT", redirect: "manual",
                headers: Object.assign({ "Content-Type": mime, "Content-Length": String(len), "Content-Range": "bytes " + start + "-" + end + "/" + total }, auth),
                body, signal: signal()
            });
            if (res.status !== 308) { copy = copyOfFailure(res); data = await readJson(res); }
        } catch (e) { thrown = true; err = e; }

        if (!thrown && (res.status === 200 || res.status === 201) && data && typeof data.id === "string" && SAFE_ID.test(data.id)) {
            await h.publishedNow(env, row, data.id, watchUrl(data.id), "published", ms, ["publishing"]);
            return;
        }
        if (!thrown && res.status === 308) {
            const held = heldFrom(res);
            if (held !== null && held >= start && held <= end + 1 && held < total) { start = held; continue; }   // Google holds up to `held`; send the rest
        } else if (!thrown && res.status >= 400 && res.status < 500 && res.status !== 408) {
            await proofOf(where, { res, copy, sentLength: len });
            if (!finalSent) { return await resetAndClassify(res.status, data); }
            return await unknownNow();   // the last chunk was sent: any doubt keeps put_started at 1
        }
        // A lost answer, 408, 5xx, a good status without a video id, or a 308 that does not make sense: ask Google where it stands.
        await proofOf(where, { res, copy, thrown, error: err, sentLength: len, noBody: !thrown && res && res.ok });
        const s = await askStatus();
        if (s.kind === "done") { await h.publishedNow(env, row, s.id, watchUrl(s.id), "found after lost answer", ms, ["publishing"]); return; }
        if (s.kind === "incomplete") { start = s.held; continue; }
        if (s.kind === "refused" && !finalSent) { return await resetAndClassify(s.status, s.data); }
        return await unknownNow();
    }
}
