// Business System social numbers, stage 4 (approved 2026-12-28): YouTube.
//
// What the live privacy page promises, kept here:
//   * read only by default: the two read only permissions and no other. Only the separate "Allow posting"
//     connect (posting mode, 2026-12-30) also asks for the upload permission, and only when a person presses it;
//   * Disconnect revokes the sign in and deletes the saved YouTube data at once
//     (the page allows 7 days);
//   * every day (the page says at least every 30) Apex checks it is still
//     allowed; a refused sign in that is not renewed within 7 days, or no
//     successful check for 29 days, deletes the saved data;
//   * titles and pictures are read again each run and dropped after 30 days;
//   * no YouTube data goes to any AI service (nothing here calls one).
//
// Only YouTube's own numbers are saved and shown. Nothing here adds, divides,
// ranks or scores them, and nothing is mixed with another network.
//
// Tokens travel only in a header or a form body to Google, never in a web
// address, a log, an error message or an answer to the browser.

import { YT_UPLOAD_SCOPE, youtubeCanUpload } from "./social-youtube-scopes.mjs";
import { recordStep, runStep, eraseScheduledYoutube, failureText } from "./social-youtube-erase.mjs";

const HOUR = 3600000, DAY = 86400000;
export const YT_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const YT_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const YT_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const YT_DATA = "https://www.googleapis.com/youtube/v3";
export const YT_ANALYTICS = "https://youtubeanalytics.googleapis.com/v2/reports";
export const YT_REPORTING = "https://youtubereporting.googleapis.com/v1";
export const YT_REDIRECT = "https://apex-api.farfromtimnah.workers.dev/api/bs/social/google/callback";
export const YT_SCOPES = ["https://www.googleapis.com/auth/youtube.readonly", "https://www.googleapis.com/auth/yt-analytics.readonly"];
// Posting is a separate, opt in connect (the "Allow posting" button): it asks for the two read permissions above AND the
// upload permission, which is kept in worker/social-youtube-scopes.mjs (see the note there).
export const YT_POSTING_SCOPES = YT_SCOPES.concat([YT_UPLOAD_SCOPE]);
export const YT_LOGIN = "resonatesistemas@gmail.com";
// Apex's own two channels: the channel each row must be connected to, and the fixed label the row shows while nothing is connected.
// The row cannot be deleted (it is set up once by the migration), so Disconnect empties it; the channel id lives here, in code,
// so a new Connect still checks that the right channel was chosen.
export const YT_OWN_CHANNELS = {
    "apex-youtube-en": { channel: "UCBcPOoqW7t_Rn7skFw0UniQ", label: "Apex Business System" },
    "apex-youtube-pt": { channel: "UCaKSUu2Xz_aXDnQ5tRr0jIA", label: "Apex Business System BR" }
};
export const YT_STATE_MINUTES = 10;
export const YT_REFUSED_DAYS = 7;       // refused and not renewed: delete
export const YT_UNCHECKED_DAYS = 29;    // never 30 days without a good check
export const YT_TEXT_DAYS = 30;         // titles and pictures
export const YT_REPORT_TYPE = "channel_reach_basic_a1";   // thumbnail impressions and click rate
const EVERY_MS = 12 * HOUR;
const LEFT_FOR_OTHERS = 3000;           // of the 10,000 rows a day, kept for Instagram and Facebook
const SAME_DAYS = 7;                    // an unchanged video number is saved again only weekly
const CALL_LIMIT = 45;
const TIME_LIMIT_MS = 45000;
const CLAIM_MS = 10 * 60000;
const HISTORY_DAYS = 90;
const AGAIN_DAYS = 10;                  // YouTube reports 2 to 3 days late
const PERIOD_DAYS = 28;
const DAILY_METRICS = ["engagedViews", "views", "estimatedMinutesWatched", "averageViewDuration", "averageViewPercentage",
    "likes", "comments", "shares", "subscribersGained", "subscribersLost"];
const VIDEO_METRICS_FALLBACK = ["views", "estimatedMinutesWatched", "averageViewDuration", "averageViewPercentage", "likes", "comments", "shares"];
// The account wide splits, each exactly as YouTube answers it.
const BREAKDOWNS = [
    { report: "traffic", dimensions: "insightTrafficSourceType", metrics: ["engagedViews", "views", "estimatedMinutesWatched"], video: true },
    { report: "country", dimensions: "country", metrics: ["engagedViews", "views", "estimatedMinutesWatched", "averageViewDuration"], sort: "-views", video: true },
    { report: "device", dimensions: "deviceType", metrics: ["engagedViews", "views", "estimatedMinutesWatched"], video: true },
    { report: "demographics", dimensions: "ageGroup,gender", metrics: ["viewerPercentage"], video: true },
    { report: "subscribed", dimensions: "subscribedStatus", metrics: ["views", "estimatedMinutesWatched"], video: true },
    { report: "content_type", dimensions: "creatorContentType", metrics: ["engagedViews", "views", "estimatedMinutesWatched"], video: false }
];

// ---- small things ------------------------------------------------------------
const iso = (ms) => new Date(ms).toISOString();
const zoneDay = (ms, zone) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const pacificDay = (ms) => zoneDay(ms, "America/Los_Angeles");   // YouTube's report days
const easternDay = (ms) => zoneDay(ms, "America/New_York");
const dayMinus = (day, n) => new Date(Date.parse(day + "T00:00:00Z") - n * DAY).toISOString().slice(0, 10);
const num = (v) => {
    if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v)) { v = Number(v); }
    return typeof v === "number" && Number.isFinite(v) ? v : null;
};
const count = (v) => { const n = num(v); return n !== null && Number.isInteger(n) && n >= 0 ? n : null; };

export function youtubeSetUp(env) { return !!(env && env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET && env.TOKEN_ENC_KEY); }

// ---- talking to Google ---------------------------------------------------------
function signal() { return typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined; }

// An answer is { ok, data } or { ok: false, kind, code }; kind is auth, rate,
// refused (Google will not give this) or error (a passing fault).
export async function ytCall(deps, access, url, init) {
    let res, data = null;
    try {
        const opts = Object.assign({}, init || {});
        opts.headers = Object.assign({ Authorization: "Bearer " + access }, opts.headers || {});
        opts.signal = signal();
        res = await deps.fetch(url, opts);
        data = res.status === 204 ? {} : await res.json();
    } catch (e) {
        return { ok: false, kind: "error", code: res ? "http " + res.status : "network" };
    }
    if (res.ok && data && !data.error) { return { ok: true, data: data }; }
    const reason = String((data && data.error && data.error.errors && data.error.errors[0] && data.error.errors[0].reason) ||
        (data && data.error && data.error.status) || "");
    let kind = "error";
    if (res.status === 401) { kind = "auth"; }
    else if (res.status === 429 || /quota|ratelimit|RESOURCE_EXHAUSTED/i.test(reason)) { kind = "rate"; }
    else if (res.status >= 400 && res.status < 500) { kind = "refused"; }
    return { ok: false, kind: kind, code: ("google " + res.status + " " + reason).trim().slice(0, 80) };
}

// Also used by the client connect (worker/social-youtube-connect.mjs): the client secret, a code and a verifier go in this POST body only.
export async function tokenRequest(env, deps, params) {
    let res, data;
    try {
        res = await deps.fetch(YT_TOKEN_URL, {
            method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: signal(),
            body: new URLSearchParams(Object.assign({ client_id: env.YOUTUBE_CLIENT_ID, client_secret: env.YOUTUBE_CLIENT_SECRET }, params)).toString()
        });
        data = await res.json();
    } catch (e) {
        // which failure: no answer at all (timeout or network), or an answer Google sent that could not be read
        const code = res ? "unreadable answer, http " + res.status : (/abort|timeout/i.test(String(e && (e.name + " " + e.message))) ? "timeout" : "network");
        console.log("youtube token call failed: " + code);
        return { ok: false, kind: "error", code: code };
    }
    if (res.ok && data && data.access_token) { return { ok: true, data: data }; }
    const why = String((data && data.error) || "http " + res.status).slice(0, 60);
    return { ok: false, kind: why === "invalid_grant" ? "auth" : "error", code: "google " + why };
}

// A fresh access token for one channel, or an error carrying its kind.
export async function youtubeAccess(env, deps, conn) {
    const refresh = await deps.open(env, conn.sealed_refresh);
    const r = await tokenRequest(env, deps, { grant_type: "refresh_token", refresh_token: refresh });
    if (!r.ok) { const e = new Error("youtube sign in"); e.social = { kind: r.kind, code: r.code }; throw e; }
    return r.data.access_token;
}

// One revoke call at Google, with what came back: { ok, status, reason }. status is the HTTP status (0: no answer), reason is a short
// plain word ("invalid_token", "timeout", "network", "no readable reason"), never a token.
export async function revokeDetailed(deps, token) {
    try {
        const res = await deps.fetch(YT_REVOKE_URL, {
            method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: signal(),
            body: new URLSearchParams({ token: token }).toString()
        });
        if (res.ok) { return { ok: true, status: res.status, reason: "" }; }
        // 400 invalid_token: already not allowed.
        if (res.status === 400) {
            const d = await res.json().catch(() => null);
            const why = String((d && d.error) || "no readable reason").replace(/[^A-Za-z0-9_ ]/g, "").slice(0, 40);
            if (!(!!d && d.error === "invalid_token")) { console.log("youtube revoke: Google answered 400 with " + why); }
            return { ok: !!d && d.error === "invalid_token", status: 400, reason: why };
        }
        console.log("youtube revoke: Google answered HTTP " + res.status);
        return { ok: false, status: res.status, reason: "HTTP " + res.status };
    } catch (e) {
        const why = /abort|timeout/i.test(String(e && (e.name + " " + e.message))) ? "timeout" : "network";
        console.log("youtube revoke: no answer from Google (" + why + ")");
        return { ok: false, status: 0, reason: why };
    }
}
export async function revoke(deps, token) { return (await revokeDetailed(deps, token)).ok; }

// ---- the daily counts (the card's three numbers) -------------------------------
export async function youtubePull(deps, access, conn) {
    const r = await ytCall(deps, access, YT_DATA + "/channels?part=statistics&mine=true");
    if (!r.ok) { return { error: { kind: r.kind === "refused" ? "error" : r.kind, code: r.code } }; }
    const item = (r.data.items || []).filter((c) => c && c.id === conn.account_id)[0];
    if (!item) { return { absent: true }; }
    const s = item.statistics || {};
    const fields = ["subscriberCount", "viewCount", "videoCount"];
    const numbers = {};
    for (const f of fields) {
        if (f === "subscriberCount" && s.hiddenSubscriberCount) { continue; }
        const n = count(s[f]);
        if (n !== null) { numbers[f] = n; }
    }
    if (!Object.keys(numbers).length) { return { error: { kind: "error", code: "no numbers" } }; }
    return { id: item.id, numbers: numbers, unavailable: fields.filter((f) => !(f in numbers)) };
}

// ---- the signed, one time state ------------------------------------------------
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function stateKey(env) {
    const seed = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("apex-youtube-state:" + String(env.TOKEN_ENC_KEY || "")));
    return crypto.subtle.importKey("raw", seed, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
export async function youtubeSignState(env, payload) {
    const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
    const mac = await crypto.subtle.sign("HMAC", await stateKey(env), new TextEncoder().encode(body));
    return body + "." + b64url(mac);
}
// The payload, or null when the signature is wrong or it has expired.
export async function youtubeReadState(env, state, ms) {
    try {
        const parts = String(state || "").split(".");
        if (parts.length !== 2 || parts[0].length > 600) { return null; }
        const good = await crypto.subtle.verify("HMAC", await stateKey(env), unb64url(parts[1]), new TextEncoder().encode(parts[0]));
        if (!good) { return null; }
        const p = JSON.parse(new TextDecoder().decode(unb64url(parts[0])));
        return p && typeof p.e === "number" && p.e > ms ? p : null;
    } catch (e) { return null; }
}

// ---- connect -------------------------------------------------------------------
async function channelRow(env, businessId, connectionId) {
    return env.DB.prepare("SELECT * FROM social_connection WHERE id = ? AND business_id = ? AND network = 'youtube'")
        .bind(String(connectionId || ""), businessId).first();
}

export async function youtubeStart(env, businessId, connectionId, who, ms, posting) {
    const conn = await channelRow(env, businessId, connectionId);
    if (!conn) { return { status: 404 }; }
    if (!youtubeSetUp(env)) {
        return { status: 409, pt: "O YouTube ainda não está configurado. Falta criar o projeto no Google.", en: "YouTube is not set up yet. The Google project still has to be made." };
    }
    const nonce = b64url(crypto.getRandomValues(new Uint8Array(24)));
    const expires = ms + YT_STATE_MINUTES * 60000;
    await env.DB.prepare("DELETE FROM social_oauth_state WHERE business_id = ? AND expires_at < ?").bind(businessId, ms).run();
    await env.DB.prepare("INSERT INTO social_oauth_state (nonce, business_id, connection_id, started_by, expires_at) VALUES (?, ?, ?, ?, ?)")
        .bind(nonce, businessId, conn.id, who, expires).run();
    const want = posting === true;
    const state = await youtubeSignState(env, { b: businessId, c: conn.id, n: nonce, e: expires, p: want ? 1 : 0 });
    const params = new URLSearchParams({
        client_id: env.YOUTUBE_CLIENT_ID, redirect_uri: YT_REDIRECT, response_type: "code",
        scope: (want ? YT_POSTING_SCOPES : YT_SCOPES).join(" "), access_type: "offline", prompt: "consent select_account",
        login_hint: YT_LOGIN, state: state
    });
    return { status: 200, auth_url: YT_AUTH_URL + "?" + params.toString() };
}

// Google sends the browser here with no Apex sign in, so only the signed, one
// time state says who asked and for which channel. Returns a result word and
// the channel; never a message from Google.
export async function youtubeCallback(env, deps, kit, query, ms) {
    if (!youtubeSetUp(env)) { return { result: "not_set_up" }; }
    const state = await youtubeReadState(env, query.state, ms);
    if (!state) { console.log("youtube connect: the return link's state was refused (signature or time)"); return { result: "expired" }; }
    const used = await env.DB.prepare("DELETE FROM social_oauth_state WHERE nonce = ? AND business_id = ? AND connection_id = ? AND expires_at > ? RETURNING started_by")
        .bind(state.n, state.b, state.c, ms).all();
    const mine = (used.results || [])[0];
    if (!mine) { console.log("youtube connect: no unused sign in request matched this return (count 0)"); return { result: "expired" }; }
    const conn = await channelRow(env, state.b, state.c);
    if (!conn) { console.log("youtube connect: the channel row for this request was not found (count 0)"); return { result: "failed" }; }
    const out = (result) => ({ result: result, connection: conn.id });
    if (query.error) { console.log("youtube connect: Google returned error " + String(query.error).replace(/[^A-Za-z0-9_ ]/g, "").slice(0, 40)); return out(query.error === "access_denied" ? "denied" : "failed"); }
    if (!query.code || String(query.code).length > 2000) { console.log("youtube connect: Google returned no usable code"); return out("failed"); }

    const t = await tokenRequest(env, deps, { grant_type: "authorization_code", code: String(query.code), redirect_uri: YT_REDIRECT });
    if (!t.ok) { console.log("youtube connect: " + t.code); return out("failed"); }
    const access = t.data.access_token, refresh = t.data.refresh_token || "";
    // Which channel did she pick? Asked before anything is kept.
    const r = await ytCall(deps, access, YT_DATA + "/channels?part=id&mine=true");
    const ids = r.ok ? (r.data.items || []).map((c) => String(c.id)) : [];
    const granted = String(t.data.scope || "").split(/\s+/);
    const expected = String(conn.account_id || (YT_OWN_CHANNELS[conn.id] || {}).channel || "");
    const right = !!expected && ids.indexOf(expected) !== -1;
    // The permissions asked for must all be there: Google lets a person untick one on the consent screen.
    const asked = state.p === 1 ? YT_POSTING_SCOPES : YT_SCOPES;
    const complete = asked.every((s) => granted.indexOf(s) !== -1);
    if (!r.ok || !right || !complete || !refresh) {
        // Nothing is kept. The permission is also taken back, but only when
        // Google said which channel this is and no channel of this business is
        // connected: otherwise taking it back could cut off a connected one.
        const linked = await env.DB.prepare("SELECT 1 AS x FROM social_connection WHERE business_id = ? AND network = 'youtube' AND sealed_refresh IS NOT NULL").bind(conn.business_id).first();
        if (r.ok && !linked) { await revoke(deps, refresh || access); }
        if (!r.ok) { console.log("youtube connect: reading the channel failed: " + r.code); return out("failed"); }
        console.log("youtube connect: nothing kept, channels returned " + ids.length + ", right channel " + right + ", all permissions " + complete + ", refresh token " + (refresh ? "present" : "missing"));
        return out(!complete ? "scopes" : !right ? "wrong" : "failed");
    }

    const at = iso(ms);
    const sealed = await deps.seal(env, refresh);
    const done = await env.DB.batch([
        env.DB.prepare("UPDATE social_connection SET sealed_refresh = ?, scopes = ?, account_id = ?, state = 'connected', fail_since = NULL, alerted_at = NULL, " +
            "last_error = NULL, last_manual_at = NULL, last_success_at = ?, last_attempt_at = ? WHERE id = ? AND business_id = ?")
            .bind(sealed, asked.join(" "), expected, at, at, conn.id, conn.business_id),
        env.DB.prepare("INSERT INTO social_youtube_auth (connection_id, business_id, connected_at, connected_by, auth_checked_at, tried_at, refused_since) " +
            "VALUES (?, ?, ?, ?, ?, ?, NULL) ON CONFLICT(connection_id) DO UPDATE SET connected_at = excluded.connected_at, connected_by = excluded.connected_by, " +
            "auth_checked_at = excluded.auth_checked_at, tried_at = excluded.tried_at, refused_since = NULL")
            .bind(conn.id, conn.business_id, at, mine.started_by, at, at),
        env.DB.prepare("DELETE FROM social_job WHERE business_id = ? AND connection_id = ?").bind(conn.business_id, conn.id),
        // A revoke still waiting from an earlier Disconnect would now cut off this new sign in.
        env.DB.prepare("DELETE FROM social_youtube_revoke WHERE business_id = ? AND connection_id = ?").bind(conn.business_id, conn.id)
    ]);
    await kit.addUsage(env, ms, done.reduce((n, x) => n + kit.written(x), 0));
    // The thumbnail report only reaches back 30 days, so it is started at once.
    // If Google refuses now, the next run asks again.
    try { await reportingJob(deps, access); } catch (e) { console.log("youtube reporting job: " + (e && e.name)); }
    return out("ok");
}

// ---- disconnect and deletion ----------------------------------------------------
// Every saved thing that came from, or was copied from, this YouTube channel.
// "Our notes" are the admins' own words and stay.
export async function youtubeDeleteData(env, kit, conn, ms) {
    const b = conn.business_id, c = conn.id, from = c + ":", to = c + ";";
    const byConn = (table) => env.DB.prepare("DELETE FROM " + table + " WHERE business_id = ? AND connection_id = ?").bind(b, c);
    const byPost = (table) => env.DB.prepare("DELETE FROM " + table + " WHERE business_id = ? AND post_id >= ? AND post_id < ?").bind(b, from, to);
    // The row of one of Apex's own channels cannot be deleted (it is set up once by the migration), so it is emptied: the channel's
    // name goes back to the fixed label, the handle and the channel id are cleared (the id is kept in code: YT_OWN_CHANNELS).
    const label = (YT_OWN_CHANNELS[c] || {}).label || "YouTube";
    const done = await env.DB.batch([
        byConn("social_metric_daily"), byPost("social_post_metric"), byPost("social_post_state"), byPost("social_post_sample"),
        byConn("social_post"), byConn("social_youtube_report"), byConn("social_metric_status"), byConn("social_job"),
        byConn("social_youtube_auth"), byConn("social_oauth_state"),
        env.DB.prepare("UPDATE social_connection SET sealed_token = NULL, sealed_refresh = NULL, token_expires_at = NULL, scopes = NULL, " +
            "name = ?, handle = NULL, account_id = NULL, " +
            "state = 'not_connected', unavailable = '', last_success_at = NULL, last_attempt_at = NULL, fail_since = NULL, alerted_at = NULL, " +
            "last_manual_at = NULL, last_error = NULL WHERE id = ? AND business_id = ?").bind(label, c, b)
    ]);
    const n = done.reduce((a, x) => a + kit.written(x), 0);
    await kit.addUsage(env, ms, n);
    return n;
}

// What a collection run can write, deleted only while the channel is not linked.
// A new Connect in progress and numbers added by hand are left alone.
async function youtubeDeleteLeftovers(env, kit, conn, ms) {
    const b = conn.business_id, c = conn.id, from = c + ":", to = c + ";";
    const unlinked = " AND NOT EXISTS (SELECT 1 FROM social_connection WHERE id = ? AND business_id = ? AND sealed_refresh IS NOT NULL)";
    const byConn = (table, extra) => env.DB.prepare("DELETE FROM " + table + " WHERE business_id = ? AND connection_id = ?" + (extra || "") + unlinked).bind(b, c, c, b);
    const byPost = (table) => env.DB.prepare("DELETE FROM " + table + " WHERE business_id = ? AND post_id >= ? AND post_id < ?" + unlinked).bind(b, from, to, c, b);
    const done = await env.DB.batch([
        byConn("social_metric_daily", " AND source = 'api'"), byPost("social_post_metric"), byPost("social_post_state"), byPost("social_post_sample"),
        byConn("social_post"), byConn("social_youtube_report"), byConn("social_metric_status"), byConn("social_job")
    ]);
    await kit.addUsage(env, ms, done.reduce((n, x) => n + kit.written(x), 0));
}

// Disconnect, step by step; every step says which call ran and what came back (see social-youtube-erase.mjs).
// Order: the permission is taken back at Google (kept for a retry when Google cannot be reached), then, when opts.scheduled is set (the
// staff button; the client function deletes its own), the scheduled videos and their files, then the saved numbers, name, handle and id.
// The sign in is removed LAST, so a failed step leaves the Disconnect button on the screen and pressing it again continues.
export async function youtubeDisconnect(env, deps, kit, businessId, connectionId, ms, opts) {
    const conn = await channelRow(env, businessId, connectionId);
    if (!conn) { return { status: 404 }; }
    const steps = [];
    let revoked = true, revoke_status = null;
    const stop = (pt, en) => ({ status: 500, pt: pt, en: en, failed: (steps.filter((x) => !x.ok).pop() || {}).step || "", revoked: revoked, revoke_status: revoke_status, steps: steps });
    const stopped = () => { const f = failureText(steps, revoked); return stop(f.pt, f.en); };
    if (conn.sealed_refresh) {
        let refresh = "";
        const opened = await runStep(steps, "open_sign_in", "open the stored sign in key (decrypt)", async () => { refresh = await deps.open(env, conn.sealed_refresh); if (!refresh) { throw new Error("the key is empty"); } return { count: 1 }; });
        if (opened.ok) {
            // Best effort, and recorded: the report job is not part of what the privacy page lists, so its failure does not stop Disconnect.
            let access = "";
            const asked = await runStep(steps, "google_token_refresh", "POST oauth2.googleapis.com/token (refresh, to remove the report job)", async () => { access = await youtubeAccess(env, deps, conn); return { count: 1 }; });
            if (asked.ok) {
                await runStep(steps, "google_report_job_delete", "Google Reporting API list and delete of the channel's report job", async () => {
                    const r = await dropReportingJob(deps, access);
                    if (r.failed) { throw new Error("Google refused " + r.failed + " of " + r.listed + " (" + r.code + ")"); }
                    return { count: r.deleted };
                });
            }
        }
        const r = opened.ok ? await revokeDetailed(deps, refresh) : { ok: false, status: 0, reason: "the stored key could not be opened" };
        revoked = r.ok; revoke_status = r.status;
        recordStep(steps, "google_revoke", "POST oauth2.googleapis.com/revoke", r.ok, { status: r.status, reason: r.ok ? "" : r.reason });
        if (!revoked) {
            // Kept sealed only to try the revoke again; dropped after 7 days.
            const kept = await runStep(steps, "keep_revoke_for_retry", "D1 insert of the revoke to try again", async () => {
                const have = await env.DB.prepare("SELECT id FROM social_youtube_revoke WHERE business_id = ? AND connection_id = ? AND sealed_token = ? LIMIT 1").bind(businessId, conn.id, conn.sealed_refresh).first();
                if (have) { return { count: 0, note: "a retry for this sign in was already waiting" }; }
                const res = await env.DB.prepare("INSERT INTO social_youtube_revoke (id, business_id, connection_id, sealed_token, created_at) VALUES (?, ?, ?, ?, ?)")
                    .bind(crypto.randomUUID(), businessId, conn.id, conn.sealed_refresh, iso(ms)).run();
                return { count: kit.written(res) };
            });
            // The retry could not be kept: the sign in must not be deleted, or the permission could never be taken back.
            if (!kept.ok) { return stopped(); }
        }
    } else {
        recordStep(steps, "google_revoke", "POST oauth2.googleapis.com/revoke", true, { note: "no sign in key stored, nothing to take back" });
    }
    const counts = { scheduled: 0, files: 0, rows: 0 };
    if (opts && opts.scheduled) {
        const sch = await eraseScheduledYoutube(env, businessId, conn.id, steps);
        counts.scheduled = sch.scheduled; counts.files = sch.files;
        if (!sch.ok) { return stopped(); }
    }
    const data = await runStep(steps, "delete_saved_youtube_data", "D1 delete of the numbers, reports, video list and sign in, and the channel's name, handle and id", async () => {
        counts.rows = await youtubeDeleteData(env, kit, conn, ms);
        return { count: counts.rows };
    });
    if (!data.ok) { return stopped(); }
    console.log("youtube disconnect " + conn.id + ": revoked " + revoked + (revoke_status !== null ? " (HTTP " + revoke_status + ")" : "") + ", rows " + counts.rows + ", scheduled " + counts.scheduled + ", files " + counts.files);
    return { status: 200, disconnected: true, revoked: revoked, revoke_status: revoke_status, counts: counts, steps: steps };
}

// Runs on the five minute tick, even with automatic saving switched off: the
// promises on the privacy page do not depend on that switch.
// kitOf(business): the write budget of that business (a client business counts on its own, never on Apex's). Without it: kit.
export async function youtubeKeep(env, deps, kit, ms, kitOf) {
    const old = (await env.DB.prepare("SELECT id, business_id, sealed_token, created_at FROM social_youtube_revoke LIMIT 5").all()).results || [];
    for (const row of old) {
        let done = ms - Date.parse(row.created_at) > YT_REFUSED_DAYS * DAY;
        if (!done && new Date(ms).getUTCMinutes() < 5) {
            try { done = await revoke(deps, await deps.open(env, row.sealed_token)); } catch (e) { done = false; }
        }
        if (done) { await env.DB.prepare("DELETE FROM social_youtube_revoke WHERE id = ? AND business_id = ?").bind(row.id, row.business_id).run(); }
    }
    const rows = (await env.DB.prepare(
        "SELECT c.id, c.business_id, c.sealed_refresh, c.state, a.auth_checked_at, a.tried_at, a.refused_since FROM social_youtube_auth a " +
        "JOIN social_connection c ON c.id = a.connection_id AND c.business_id = a.business_id"
    ).all()).results || [];
    const out = [];
    for (const conn of rows) {
        let refusedSince = conn.refused_since;
        const due = ms - Date.parse(conn.auth_checked_at) >= DAY && ms - Date.parse(conn.tried_at) >= HOUR;
        let checkedAt = Date.parse(conn.auth_checked_at);
        if (due && youtubeSetUp(env) && conn.sealed_refresh) {
            let answer = "ok";
            try { await youtubeAccess(env, deps, conn); } catch (e) { answer = e.social ? e.social.kind : "error"; }
            if (answer === "ok") { checkedAt = ms; refusedSince = null; }
            if (answer === "auth") { refusedSince = refusedSince || iso(ms); }
            await env.DB.prepare("UPDATE social_youtube_auth SET auth_checked_at = ?, tried_at = ?, refused_since = ? WHERE connection_id = ? AND business_id = ?")
                .bind(iso(checkedAt), iso(ms), refusedSince, conn.id, conn.business_id).run();
            if (answer === "auth") {
                await env.DB.prepare("UPDATE social_connection SET state = 'needs_reconnect', fail_since = COALESCE(fail_since, ?), last_error = 'google invalid_grant' WHERE id = ? AND business_id = ?")
                    .bind(iso(ms), conn.id, conn.business_id).run();
            }
            // Titles and pictures not read again for 30 days are dropped.
            await env.DB.prepare("UPDATE social_post SET first_words = NULL, thumbnail_url = NULL WHERE business_id = ? AND connection_id = ? AND text_refreshed_at <= ? AND (first_words IS NOT NULL OR thumbnail_url IS NOT NULL)")
                .bind(conn.business_id, conn.id, iso(ms - YT_TEXT_DAYS * DAY)).run();
            out.push({ id: conn.id, check: answer });
        }
        const lapsed = refusedSince && ms - Date.parse(refusedSince) >= YT_REFUSED_DAYS * DAY;
        if (lapsed || ms - checkedAt >= YT_UNCHECKED_DAYS * DAY) {
            // A client business: EVERYTHING of its YouTube goes (deps.youtubeErase is the Disconnect function: it revokes at Google,
            // then deletes the numbers, the channel's name, handle and id, the scheduled videos and the uploaded video files), so
            // nothing is left behind a screen that says "not connected". Apex's own channel keeps its empty row, as always.
            let stoppedAt = "";
            if (conn.business_id !== "apex" && typeof deps.youtubeErase === "function") {
                const e = await deps.youtubeErase(env, deps, conn.business_id, ms);
                if (e && e.failed) { stoppedAt = e.failed; }
            } else {
                // Apex's own channel: the same function as the Disconnect button (revoke, scheduled videos and their files, numbers, name, handle, id).
                const d = await youtubeDisconnect(env, deps, typeof kitOf === "function" ? kitOf(conn.business_id) : kit, conn.business_id, conn.id, ms, { scheduled: true });
                if (d.status !== 200) { stoppedAt = d.failed || "unknown"; }
            }
            if (stoppedAt) { console.log("youtube permission check: the deletion of " + conn.id + " stopped at step " + stoppedAt + "; it is tried again on the next check"); }
            // A stopped deletion is tried on every tick but staff are told only once an hour.
            if (stoppedAt && new Date(ms).getUTCMinutes() >= 5) { out.push({ id: conn.id, check: "delete_failed" }); continue; }
            // Apex's own channels alert Apex staff, as always. A client business's channel never does: its own screen shows "not connected".
            if (conn.business_id === "apex") {
                await deps.notify(env, stoppedAt
                    ? "Apex social: the deletion of the saved YouTube data of " + conn.id + " STOPPED at step " + stoppedAt + ". It is tried again on the next check."
                    : "Apex social: the saved YouTube data of " + conn.id + " was deleted (" +
                    (lapsed ? "access refused for " + YT_REFUSED_DAYS + " days" : "access not confirmed for " + YT_UNCHECKED_DAYS + " days") + "). Connect it again to start over.");
            }
            if (stoppedAt) { out.push({ id: conn.id, check: "delete_failed" }); continue; }
            out.push({ id: conn.id, check: "deleted" });
        }
    }
    return out;
}

// ---- the thumbnail report (Reporting API) -----------------------------------------
async function reportingJobs(deps, access) {
    const r = await ytCall(deps, access, YT_REPORTING + "/jobs");
    if (!r.ok) { return { error: r }; }
    return { jobs: (r.data.jobs || []).filter((j) => j && j.reportTypeId === YT_REPORT_TYPE && /^[A-Za-z0-9_-]+$/.test(String(j.id || ""))) };
}
// The id of the channel's report job, made if there is none.
async function reportingJob(deps, access) {
    const have = await reportingJobs(deps, access);
    if (have.error) { return have; }
    if (have.jobs.length) { return { id: have.jobs[0].id }; }
    const r = await ytCall(deps, access, YT_REPORTING + "/jobs", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reportTypeId: YT_REPORT_TYPE, name: "Apex thumbnail reach" })
    });
    return r.ok && r.data.id ? { id: String(r.data.id) } : { error: r };
}
// Returns what happened: { listed, deleted, failed, code }. A list that cannot be read counts as failed 1 of 0.
async function dropReportingJob(deps, access) {
    const have = await reportingJobs(deps, access);
    if (have.error) { return { listed: 0, deleted: 0, failed: 1, code: String(have.error.code || "no answer") }; }
    let deleted = 0, failed = 0, code = "";
    for (const job of have.jobs || []) {
        const r = await ytCall(deps, access, YT_REPORTING + "/jobs/" + job.id, { method: "DELETE" });
        if (r.ok) { deleted++; } else { failed++; code = String(r.code || ""); }
    }
    return { listed: (have.jobs || []).length, deleted: deleted, failed: failed, code: code };
}

// A simple CSV (no field in these reports holds a comma).
export function readReachCsv(text) {
    const lines = String(text || "").split(/\r?\n/).filter(Boolean);
    if (!lines.length) { return []; }
    const head = lines[0].split(",");
    const at = (name) => head.indexOf(name);
    const d = at("date"), v = at("video_id"), i = at("video_thumbnail_impressions"), c = at("video_thumbnail_impressions_ctr");
    if (d < 0 || v < 0 || i < 0 || c < 0) { return []; }
    const out = [];
    for (const line of lines.slice(1, 3001)) {
        const f = line.split(",");
        const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(f[d] || "");
        if (!m || !/^[A-Za-z0-9_-]{5,20}$/.test(f[v] || "")) { continue; }
        out.push({ day: m[1] + "-" + m[2] + "-" + m[3], video: f[v], impressions: num(f[i]), ctr: num(f[c]) });
    }
    return out;
}

// Titles and handles are shown as plain text only: control, bidi override and zero width characters are removed, length capped.
// (Moved here from social-youtube-connect.mjs, which re-exports it, so the daily name refresh and the connect clean text the same way.)
export function cleanChannelText(v, max) {
    return Array.from(String(v === null || v === undefined ? "" : v).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim()).slice(0, max || 80).join("");
}
export const cleanChannelHandle = (v) => cleanChannelText(v, 40).replace(/^@/, "").replace(/[^A-Za-z0-9._-]/g, "");

// ---- one collection run for one channel --------------------------------------------
class Stop extends Error { constructor(why, code) { super(why); this.why = why; this.code = code; } }

// A kit may carry its own, smaller shares (a client business): youtubeLeft (rows kept back of its cap) and youtubeCalls
// (requests a run). Apex's kit carries neither, so Apex keeps LEFT_FOR_OTHERS and CALL_LIMIT exactly as before.
const leftOf = (kit) => (kit && Number.isInteger(kit.youtubeLeft) ? kit.youtubeLeft : LEFT_FOR_OTHERS);
const callsOf = (kit) => (kit && Number.isInteger(kit.youtubeCalls) ? kit.youtubeCalls : CALL_LIMIT);
const room = (run, calls) => run.calls + (calls || 1) <= callsOf(run.kit) && Date.now() - run.started < TIME_LIMIT_MS;
async function call(run, url, init) {
    if (!room(run)) { throw new Stop("more"); }
    run.calls++;
    const r = await ytCall(run.deps, run.access, url, init);
    if (!r.ok && (r.kind === "auth" || r.kind === "rate")) { throw new Stop(r.kind, r.code); }
    if (!r.ok && r.kind === "error") { run.faults++; }
    return r;
}

async function flush(run) {
    if (!run.statements.length) { return; }
    // Disconnected while this run was working: nothing more is written.
    const now = await run.env.DB.prepare("SELECT sealed_refresh FROM social_connection WHERE id = ? AND business_id = ?")
        .bind(run.conn.id, run.conn.business_id).first();
    if (!now || now.sealed_refresh !== run.conn.sealed_refresh) { run.statements.length = 0; throw new Stop("gone"); }
    const list = run.statements.splice(0, run.statements.length);
    let n = 0;
    for (let i = 0; i < list.length; i += 80) {
        const done = await run.env.DB.batch(list.slice(i, i + 80));
        n += done.reduce((a, r) => a + run.kit.written(r), 0);
    }
    await run.kit.addUsage(run.env, run.ms, n);
    run.used += n;
    if (run.used >= run.kit.cap - leftOf(run.kit)) { throw new Stop("cap"); }
}

// What Google would not give is noted by name, never turned into a zero.
function note(run, scope, metric, status, code) {
    run.statements.push(run.env.DB.prepare(
        "INSERT INTO social_metric_status (business_id, connection_id, scope, metric, status, code, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(business_id, connection_id, scope, metric) DO UPDATE SET status = excluded.status, code = excluded.code, checked_at = excluded.checked_at " +
        "WHERE social_metric_status.status <> excluded.status OR social_metric_status.checked_at <= ?"
    ).bind(run.conn.business_id, run.conn.id, scope, metric, status, code || null, iso(run.ms), iso(run.ms - DAY)));
}

// One Analytics answer as { columns, rows }, or null when refused or failed.
async function report(run, scope, name, params) {
    const r = await call(run, YT_ANALYTICS + "?" + new URLSearchParams(Object.assign({ ids: "channel==MINE" }, params)).toString());
    if (!r.ok) { if (r.kind === "refused") { note(run, scope, name, "refused", r.code); } return null; }
    const columns = (r.data.columnHeaders || []).map((h) => String(h.name));
    const rows = Array.isArray(r.data.rows) ? r.data.rows : [];
    note(run, scope, name, rows.length ? "ok" : "empty");
    return { columns: columns, rows: rows };
}
// Rows as objects keyed by column name.
const objects = (got) => got.rows.map((row) => Object.fromEntries(got.columns.map((c, i) => [c, row[i]])));

// The newest answer to one report, kept as YouTube sent it (one row, replaced).
function saveReport(run, scope, name, from, to, got) {
    run.statements.push(run.env.DB.prepare(
        "INSERT INTO social_youtube_report (business_id, connection_id, scope, report, from_day, to_day, data, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(business_id, connection_id, scope, report) DO UPDATE SET from_day = excluded.from_day, to_day = excluded.to_day, data = excluded.data, fetched_at = excluded.fetched_at " +
        "WHERE social_youtube_report.data <> excluded.data OR social_youtube_report.to_day <> excluded.to_day"
    ).bind(run.conn.business_id, run.conn.id, scope, name, from, to, JSON.stringify({ columns: got.columns, rows: got.rows.slice(0, 250) }), iso(run.ms)));
}
// A video's running numbers: a new row only when it changed, or weekly.
function saveVideoNumber(run, postId, metric, day, value) {
    const b = run.conn.business_id;
    run.statements.push(run.env.DB.prepare(
        "INSERT INTO social_post_metric (business_id, post_id, metric, part, day, value, source, fetched_at) " +
        "SELECT ?, ?, ?, '', ?, ?, 'api', ? WHERE NOT EXISTS (SELECT 1 FROM (SELECT value, day FROM social_post_metric " +
        "WHERE business_id = ? AND post_id = ? AND metric = ? AND part = '' AND source = 'api' ORDER BY day DESC LIMIT 1) WHERE value = ? AND day > ?) " +
        "ON CONFLICT(business_id, post_id, metric, part, day, source) " +
        "DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at WHERE social_post_metric.value <> excluded.value"
    ).bind(b, postId, metric, day, value, iso(run.ms), b, postId, metric, value, dayMinus(day, SAME_DAYS)));
}
// A number that belongs to its own day (the thumbnail report).
function savePostMetric(run, postId, metric, day, value) {
    run.statements.push(run.env.DB.prepare(
        "INSERT INTO social_post_metric (business_id, post_id, metric, part, day, value, source, fetched_at) VALUES (?, ?, ?, '', ?, ?, 'api', ?) " +
        "ON CONFLICT(business_id, post_id, metric, part, day, source) " +
        "DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at WHERE social_post_metric.value <> excluded.value"
    ).bind(run.conn.business_id, postId, metric, day, value, iso(run.ms)));
}

// The channel's name and handle, read again. Only this channel's own row is touched (id, business and Google channel id all match),
// only while the sign in still exists, and nothing is written when the text is the same (no wasted database write).
// A missing or empty snippet changes nothing; an empty title keeps the saved name; no customUrl clears the handle (Google's current answer).
function refreshName(run, item) {
    try {
        const s = item && item.snippet;
        if (!s || typeof s !== "object") { return; }
        const name = cleanChannelText(s.title, 80);
        if (!name) { return; }
        const handle = cleanChannelHandle(s.customUrl);
        run.statements.push(run.env.DB.prepare(
            "UPDATE social_connection SET name = ?, handle = ? WHERE id = ? AND business_id = ? AND account_id = ? AND sealed_refresh IS NOT NULL " +
            "AND (name IS NOT ? OR handle IS NOT ?)"
        ).bind(name, handle || null, run.conn.id, run.conn.business_id, run.conn.account_id, name, handle || null));
    } catch (e) { /* the numbers job goes on */ }
}

// Every upload of the channel: titles, pictures, dates and the public counts.
async function videos(run) {
    // The channel's snippet rides on the same call (no extra request, no new permission): Google's rule is that the saved name and handle are
    // refreshed within 30 days, so they are read again every run.
    const c = await call(run, YT_DATA + "/channels?part=contentDetails,snippet&mine=true");
    if (!c.ok) { return null; }
    const item = (c.data.items || []).filter((x) => x && x.id === run.conn.account_id)[0];
    if (!item) { throw new Stop("absent"); }
    refreshName(run, item);
    const uploads = item.contentDetails && item.contentDetails.relatedPlaylists && item.contentDetails.relatedPlaylists.uploads;
    if (!uploads) { return null; }
    const ids = [];
    let page = "", complete = false;
    for (let i = 0; i < 10; i++) {
        const r = await call(run, YT_DATA + "/playlistItems?part=contentDetails&maxResults=50&playlistId=" + encodeURIComponent(uploads) + (page ? "&pageToken=" + encodeURIComponent(page) : ""));
        if (!r.ok) {
            // A channel with no uploads yet has no uploads list.
            if (i === 0 && /playlistNotFound/.test(r.code)) { complete = true; } else { run.listFault = true; }
            break;
        }
        for (const x of r.data.items || []) {
            const id = x && x.contentDetails && x.contentDetails.videoId;
            if (/^[A-Za-z0-9_-]{5,20}$/.test(String(id || ""))) { ids.push(String(id)); }
        }
        page = r.data.nextPageToken || "";
        if (!page) { complete = true; break; }
    }
    const list = [];
    for (let i = 0; i < ids.length; i += 50) {
        const r = await call(run, YT_DATA + "/videos?part=snippet,statistics&id=" + ids.slice(i, i + 50).join(","));
        if (!r.ok) { complete = false; run.listFault = true; continue; }
        list.push(...(r.data.items || []));
    }
    const today = easternDay(run.ms), out = [];
    for (const v of list) {
        if (!v || ids.indexOf(String(v.id)) === -1) { continue; }
        const s = v.snippet || {}, stats = v.statistics || {};
        const published = Number.isFinite(Date.parse(s.publishedAt)) ? iso(Date.parse(s.publishedAt)) : null;
        const postId = run.conn.id + ":" + v.id;
        const thumb = s.thumbnails && (s.thumbnails.medium || s.thumbnails.default);
        // Rewritten at least daily, so a title or picture is never older than a day.
        run.statements.push(run.env.DB.prepare(
            "INSERT INTO social_post (id, business_id, connection_id, platform_post_id, type, published_at, first_words, thumbnail_url, post_url, text_refreshed_at) " +
            "VALUES (?, ?, ?, ?, 'video', ?, ?, ?, ?, ?) " +
            "ON CONFLICT(business_id, connection_id, platform_post_id) DO UPDATE SET first_words = excluded.first_words, " +
            "thumbnail_url = excluded.thumbnail_url, text_refreshed_at = excluded.text_refreshed_at " +
            "WHERE social_post.text_refreshed_at IS NULL OR social_post.text_refreshed_at <= ? OR social_post.first_words IS NOT excluded.first_words"
        ).bind(postId, run.conn.business_id, run.conn.id, String(v.id), published, String(s.title || "").slice(0, 200), (thumb && thumb.url) || null,
            "https://www.youtube.com/watch?v=" + v.id, iso(run.ms), iso(run.ms - 20 * HOUR)));
        for (const f of ["viewCount", "likeCount", "commentCount"]) {
            const n = count(stats[f]);
            if (n !== null) { saveVideoNumber(run, postId, f, today, n); }
        }
        out.push({ id: String(v.id), postId: postId, published: published });
    }
    // A video removed on YouTube is removed here too (only after a complete list).
    if (complete) {
        const have = (await run.env.DB.prepare("SELECT id, platform_post_id AS pid FROM social_post WHERE business_id = ? AND connection_id = ?")
            .bind(run.conn.business_id, run.conn.id).all()).results || [];
        for (const row of have.filter((h) => ids.indexOf(h.pid) === -1)) {
            for (const table of ["social_post_metric", "social_post_state"]) {
                run.statements.push(run.env.DB.prepare("DELETE FROM " + table + " WHERE business_id = ? AND post_id = ?").bind(run.conn.business_id, row.id));
            }
            run.statements.push(run.env.DB.prepare("DELETE FROM social_youtube_report WHERE business_id = ? AND connection_id = ? AND scope = ?")
                .bind(run.conn.business_id, run.conn.id, "video:" + row.pid));
            run.statements.push(run.env.DB.prepare("DELETE FROM social_post WHERE business_id = ? AND id = ?").bind(run.conn.business_id, row.id));
        }
    }
    await flush(run);
    return out;
}

// Thumbnail impressions and click rate, day by day, as YouTube reports them.
async function thumbnails(run, cursor, videoList) {
    // Only videos that are on the channel now get rows.
    const have = new Set(videoList.map((v) => v.id));
    if (!room(run, 3)) { throw new Stop("more"); }
    run.calls += 2;
    const job = await reportingJob(run.deps, run.access);
    if (job.error) {
        const e = job.error;
        if (e.kind === "auth" || e.kind === "rate") { throw new Stop(e.kind, e.code); }
        if (e.kind === "refused") { note(run, "youtube", "thumbnail_report", "refused", e.code); } else { run.faults++; }
        return;
    }
    let list = [], page = "";
    for (let i = 0; i < 4; i++) {
        const r = await call(run, YT_REPORTING + "/jobs/" + job.id + "/reports?pageSize=100" +
            (cursor.reportsAfter ? "&createdAfter=" + encodeURIComponent(cursor.reportsAfter) : "") + (page ? "&pageToken=" + encodeURIComponent(page) : ""));
        if (!r.ok) { return; }
        list = list.concat(r.data.reports || []);
        page = r.data.nextPageToken || "";
        if (!page) { break; }
    }
    // Oldest first, so a report Google made again replaces the earlier one.
    list.sort((a, b) => String(a.createTime).localeCompare(String(b.createTime)));
    for (const item of list) {
        // The sign in is only ever sent to Google's own reporting address.
        if (!String(item.downloadUrl || "").startsWith("https://youtubereporting.googleapis.com/")) { continue; }
        if (!room(run, 1)) { throw new Stop("more"); }
        run.calls++;
        let text = null;
        try {
            const res = await run.deps.fetch(item.downloadUrl, { headers: { Authorization: "Bearer " + run.access }, signal: signal() });
            if (res.ok) { text = await res.text(); }
        } catch (e) { text = null; }
        if (text === null) { run.faults++; return; }
        for (const row of readReachCsv(text).filter((x) => have.has(x.video))) {
            const postId = run.conn.id + ":" + row.video;
            if (row.impressions !== null) { savePostMetric(run, postId, "video_thumbnail_impressions", row.day, row.impressions); }
            if (row.ctr !== null) { savePostMetric(run, postId, "video_thumbnail_impressions_ctr", row.day, row.ctr); }
        }
        await flush(run);
        cursor.reportsAfter = item.createTime;
    }
    note(run, "youtube", "thumbnail_report", "ok");
}

async function account(run, cursor) {
    const today = pacificDay(run.ms), end = dayMinus(today, 1);
    const from = dayMinus(today, cursor.history ? AGAIN_DAYS : HISTORY_DAYS);
    const before = run.faults;
    const daily = await report(run, "youtube", "daily", { startDate: from, endDate: end, dimensions: "day", metrics: DAILY_METRICS.join(","), sort: "day" });
    if (daily) {
        for (const row of objects(daily)) {
            for (const metric of DAILY_METRICS) {
                const value = num(row[metric]);
                if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(String(row.day))) { continue; }
                run.statements.push(run.env.DB.prepare(
                    "INSERT INTO social_metric_daily (business_id, connection_id, metric, breakdown, part, day, value, kind, source, fetched_at) " +
                    "VALUES (?, ?, ?, '', '', ?, ?, 'daily', 'api', ?) " +
                    "ON CONFLICT(business_id, connection_id, metric, breakdown, part, day, source) " +
                    "DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at WHERE social_metric_daily.value <> excluded.value"
                ).bind(run.conn.business_id, run.conn.id, metric, String(row.day), value, iso(run.ms)));
            }
        }
    }
    // YouTube's own totals for the period; Apex never adds days up itself.
    const start = dayMinus(today, PERIOD_DAYS);
    const totals = await report(run, "youtube", "totals", { startDate: start, endDate: end, metrics: DAILY_METRICS.join(",") });
    if (totals) { saveReport(run, "account", "totals", start, end, totals); }
    for (const b of BREAKDOWNS) {
        const params = { startDate: start, endDate: end, dimensions: b.dimensions, metrics: b.metrics.join(",") };
        if (b.sort) { params.sort = b.sort; }
        const got = await report(run, "youtube", b.report, params);
        if (got) { saveReport(run, "account", b.report, start, end, got); }
    }
    await flush(run);
    if (daily && run.faults === before) { cursor.history = true; }
}

// Each video's numbers since it was published: one report for all of them.
async function videoTotals(run, list) {
    const today = pacificDay(run.ms), end = dayMinus(today, 1), day = easternDay(run.ms);
    const base = { startDate: "2005-02-14", endDate: end, dimensions: "video", sort: "-views", maxResults: "200" };
    let got = await report(run, "youtube", "videos", Object.assign({ metrics: DAILY_METRICS.join(",") }, base));
    if (!got) { got = await report(run, "youtube", "videos_core", Object.assign({ metrics: VIDEO_METRICS_FALLBACK.join(",") }, base)); }
    if (got) {
        const known = new Map(list.map((v) => [v.id, v]));
        for (const row of objects(got)) {
            const v = known.get(String(row.video));
            if (!v) { continue; }
            for (const metric of DAILY_METRICS) {
                const value = num(row[metric]);
                if (value !== null) { saveVideoNumber(run, v.postId, metric, day, value); }
            }
        }
    }
    await flush(run);
}

// One video's splits and retention curve. Young videos daily, older weekly.
async function videoDetail(run, list, cursor) {
    const day = easternDay(run.ms), end = dayMinus(pacificDay(run.ms), 1);
    const seen = cursor.videos || {};
    const keep = {};
    for (const v of list) { if (seen[v.id]) { keep[v.id] = seen[v.id]; } }
    cursor.videos = keep;
    const due = list.filter((v) => {
        const last = keep[v.id];
        if (!last) { return true; }
        const young = v.published && run.ms - Date.parse(v.published) < 30 * DAY;
        return young ? last !== day : (Date.parse(day + "T00:00:00Z") - Date.parse(last + "T00:00:00Z")) >= 7 * DAY;
    }).sort((a, b) => String(keep[a.id] || "").localeCompare(String(keep[b.id] || "")) || String(b.published).localeCompare(String(a.published)));
    for (const v of due) {
        if (!room(run, BREAKDOWNS.length + 1)) { throw new Stop("more"); }
        const scope = "video:" + v.id, start = v.published ? v.published.slice(0, 10) : "2005-02-14";
        const before = run.faults;
        for (const b of BREAKDOWNS.filter((x) => x.video)) {
            const params = { startDate: start > end ? end : start, endDate: end, dimensions: b.dimensions, metrics: b.metrics.join(","), filters: "video==" + v.id };
            if (b.sort) { params.sort = b.sort; }
            const got = await report(run, "youtube_video", b.report, params);
            if (got && got.rows.length) { saveReport(run, scope, b.report, params.startDate, end, got); }
        }
        const curve = await report(run, "youtube_video", "retention", {
            startDate: start > end ? end : start, endDate: end, dimensions: "elapsedVideoTimeRatio",
            metrics: "audienceWatchRatio,relativeRetentionPerformance", filters: "video==" + v.id
        });
        if (curve && curve.rows.length) { saveReport(run, scope, "retention", start, end, curve); }
        await flush(run);
        if (run.faults === before) { keep[v.id] = day; }
    }
}

async function collect(run, cursor) {
    const list = await videos(run);
    // Not on a cut short list: a report passed over is never offered again.
    if (list && !run.listFault) { await thumbnails(run, cursor, list); }
    await flush(run);
    if (cursor.account !== easternDay(run.ms)) {
        const before = run.faults;
        await account(run, cursor);
        if (run.faults === before) { cursor.account = easternDay(run.ms); }
    }
    if (!list) { return; }
    if (list.length) { await videoTotals(run, list); await videoDetail(run, list, cursor); }
}

async function setJob(env, kit, conn, ms, fields) {
    const res = await env.DB.prepare(
        "INSERT INTO social_job (id, business_id, connection_id, job, cursor, tries, next_run_at, last_error) VALUES (?, ?, ?, 'youtube', ?, ?, ?, ?) " +
        "ON CONFLICT(business_id, connection_id, job) DO UPDATE SET cursor = excluded.cursor, tries = excluded.tries, " +
        "next_run_at = excluded.next_run_at, last_error = excluded.last_error"
    ).bind(conn.id + ":youtube", conn.business_id, conn.id, fields.cursor, fields.tries, iso(fields.next), fields.error).run();
    await kit.addUsage(env, ms, kit.written(res));
}

// One channel's collection step, at most one a tick (the one waiting longest).
export async function youtubeTick(env, deps, kit, conns, ms) {
    if (!youtubeSetUp(env)) { return null; }
    const able = conns.filter((c) => c.network === "youtube" && c.sealed_refresh && c.state !== "needs_reconnect");
    if (!able.length) { return null; }
    // One call works on the channels of ONE business (Apex's own, or one client business): only that business's job rows are read.
    const jobs = (await env.DB.prepare("SELECT business_id, connection_id, cursor, tries, next_run_at FROM social_job WHERE job = 'youtube' AND business_id = ?").bind(able[0].business_id).all()).results || [];
    const find = (c) => jobs.filter((j) => j.business_id === c.business_id && j.connection_id === c.id)[0];
    const at = (c) => { const j = find(c); return j ? Date.parse(j.next_run_at) : 0; };
    const conn = able.filter((c) => at(c) <= ms).sort((a, b) => at(a) - at(b))[0];
    if (!conn || await kit.usedToday(env, ms) >= kit.cap - leftOf(kit)) { return null; }
    const job = find(conn);
    // Taken before the work starts, so an overlapping tick leaves it alone.
    const claim = await env.DB.prepare(
        "INSERT INTO social_job (id, business_id, connection_id, job, tries, next_run_at) VALUES (?, ?, ?, 'youtube', 0, ?) " +
        "ON CONFLICT(business_id, connection_id, job) DO UPDATE SET next_run_at = excluded.next_run_at WHERE social_job.next_run_at <= ?"
    ).bind(conn.id + ":youtube", conn.business_id, conn.id, iso(ms + CLAIM_MS), iso(ms)).run();
    if (!claim.meta || !claim.meta.changes) { return { id: conn.id, result: "busy" }; }
    await kit.addUsage(env, ms, kit.written(claim));
    let cursor = {};
    try { cursor = JSON.parse((job && job.cursor) || "{}") || {}; } catch (e) { cursor = {}; }
    const run = { env, deps, kit, conn, ms, access: null, statements: [], calls: 0, faults: 0, started: Date.now(), used: await kit.usedToday(env, ms) };
    let result = "done", error = null, tries = 0, next = ms + EVERY_MS;
    const failed = () => { tries = ((job && job.tries) || 0) + 1; next = ms + Math.min(tries, 4) * HOUR; };
    try {
        run.access = await youtubeAccess(env, deps, conn);
        await collect(run, cursor);
        if (run.faults) { result = "error"; error = "passing fault"; failed(); }
    } catch (e) {
        if (e instanceof Stop) {
            result = e.why;
            if (e.why === "more") { next = ms; }
            else if (e.why === "rate") { error = e.code; failed(); }
            else { error = e.code || e.why; }
        } else {
            result = "error"; error = e && e.social ? e.social.code : "internal"; failed();
            console.log("social youtube " + conn.id + " failed: " + (e && e.name));
        }
    }
    if (run.statements.length && result !== "cap") { try { await flush(run); } catch (e) { if (!(e instanceof Stop)) { throw e; } result = e.why; } }
    // Disconnected (or reconnected) while this ran: no job row, and nothing left behind.
    const now = await env.DB.prepare("SELECT sealed_refresh FROM social_connection WHERE id = ? AND business_id = ?").bind(conn.id, conn.business_id).first();
    if (!now || !now.sealed_refresh) { await youtubeDeleteLeftovers(env, kit, conn, ms); result = "gone"; }
    else if (now.sealed_refresh === conn.sealed_refresh) { await setJob(env, kit, conn, ms, { cursor: JSON.stringify(cursor), tries, next, error }); }
    return { id: conn.id, result: result, calls: run.calls };
}

// "Refresh now": the channel's video numbers are read again on the next tick.
export async function youtubeAskAgain(env, kit, conn, ms) {
    const res = await env.DB.prepare("UPDATE social_job SET next_run_at = ? WHERE business_id = ? AND connection_id = ? AND job = 'youtube'")
        .bind(iso(ms), conn.business_id, conn.id).run();
    await kit.addUsage(env, ms, kit.written(res));
}

// ---- the screen ----------------------------------------------------------------------
const VIDEOS_SHOWN = 12;
const SHOWN = ["views", "engagedViews", "estimatedMinutesWatched", "averageViewDuration", "averageViewPercentage", "likes", "comments", "shares",
    "subscribersGained", "subscribersLost", "viewCount", "likeCount", "commentCount"];
const THUMB = ["video_thumbnail_impressions", "video_thumbnail_impressions_ctr"];

export async function youtubeView(env, businessId, conn, ms) {
    const linked = !!conn.sealed_refresh;
    // can_post: the stored sign in holds the upload permission (only the "Allow posting" connect gives it).
    const view = { ready: youtubeSetUp(env), linked: linked, can_post: linked && youtubeCanUpload(conn), period: null, videos: [] };
    if (!linked) { return view; }
    const totals = await env.DB.prepare("SELECT from_day, to_day, data FROM social_youtube_report WHERE business_id = ? AND connection_id = ? AND scope = 'account' AND report = 'totals'")
        .bind(businessId, conn.id).first();
    if (totals) {
        const got = JSON.parse(totals.data);
        const row = got.rows[0];
        if (row) { view.period = { from: totals.from_day, to: totals.to_day, numbers: Object.fromEntries(got.columns.map((c, i) => [c, num(row[i])])) }; }
    }
    const posts = (await env.DB.prepare(
        "SELECT id, published_at, first_words, thumbnail_url, post_url FROM social_post WHERE business_id = ? AND connection_id = ? ORDER BY published_at DESC LIMIT " + VIDEOS_SHOWN
    ).bind(businessId, conn.id).all()).results || [];
    if (!posts.length) { return view; }
    const rows = (await env.DB.prepare(
        "SELECT post_id, metric, day, value FROM social_post_metric WHERE business_id = ? AND post_id IN (" + posts.map(() => "?").join(",") +
        ") AND metric IN (" + SHOWN.concat(THUMB).map(() => "?").join(",") + ") AND day >= ? ORDER BY day"
    ).bind(businessId, ...posts.map((p) => p.id), ...SHOWN, ...THUMB, dayMinus(easternDay(ms), 40)).all()).results || [];
    view.videos = posts.map((p) => {
        const newest = {};
        for (const r of rows) { if (r.post_id === p.id) { newest[r.metric] = r; } }
        const numbers = {};
        for (const m of SHOWN) { if (newest[m]) { numbers[m] = newest[m].value; } }
        // Impressions and click rate belong to one day; the day is shown with them.
        const imp = newest.video_thumbnail_impressions, ctr = newest.video_thumbnail_impressions_ctr;
        const thumb = imp ? { day: imp.day, impressions: imp.value, ctr: ctr && ctr.day === imp.day ? ctr.value : null } : null;
        return { published_at: p.published_at, words: p.first_words, thumbnail: p.thumbnail_url, url: p.post_url, numbers: numbers, thumb: thumb };
    });
    return view;
}
