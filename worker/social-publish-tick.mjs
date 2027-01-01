// Apex Post Scheduler: the publish tick. A state machine across ticks: it never waits in a loop.
// Called from the scheduled handler right after the inbox tick, with its own .catch.
//   deps = { fetch, open, seal?, notify, push, linkSecret?, mediaOrigin?, appSecret? }
// Every Meta call goes through worker/social-meta.mjs (Phase 0, imported, never edited). The ONE
// exception is the Facebook reel file hand over to rupload.facebook.com, which the shared module
// has no export for (reported, not added); it uses the same fetch, counts toward the same budget
// and sends the Page token in the Authorization header only.
// A post goes out only when a person scheduled it: this tick moves scheduled to publishing and nothing
// else moves an item to "scheduled". It reads nothing unless SOCIAL_PUBLISH_ENABLED is exactly "1".

import { metaGraph, metaPageToken, resolveToken, stateForKind, missingPageTasks, scrub, clientMetaApp } from "./social-meta.mjs";
import {
    MAX_ITEMS_PER_TICK, MAX_OUTSIDE_REQUESTS_PER_TICK, CONTAINER_LEAD_MS, LOCK_MS, STALL_ALERT_MS, DAILY_CAP_DEFAULT, LIMITS,
    approvalHash, cleanCaption, failurePlan, isHumanApprover, nextStep, orderMedia, parseIdList, reasonOf, validateItem
} from "./social-publish.mjs";
import { mediaLink } from "./social-media.mjs";
import { SOCIAL_CLIENT_BUSINESSES } from "./social-business.mjs";
import { processYoutube } from "./social-youtube-publish.mjs";

const STAFF_ROLES = ["alice", "rafa", "developer"];
const APEX_BUSINESS = "apex";
const CLIENT_ITEMS_PER_TICK = 1;   // after Apex's own items, so a client's posts can never take Apex's turn
const DEFAULT_ORIGIN = "https://apex-api.farfromtimnah.workers.dev";   // UNVERIFIED: that Meta can open a signed link with a query string here
const CAROUSEL_PIECES_PER_TICK = 8;
const iso = (ms) => new Date(ms).toISOString();
const changed = (r) => !!(r && r.meta && r.meta.changes === 1);
const SPOT = ["scheduled", "preparing", "retry", "publishing"];

async function logRow(env, row, event, detail, hash, ms, max) {
    await env.DB.prepare("INSERT INTO sched_log (id, business_id, item_id, at, actor, event, detail, caption_hash) VALUES (?, ?, ?, ?, 'apex-scheduler', ?, ?, ?)")
        .bind(crypto.randomUUID(), row.business_id, row.id, iso(ms), event, detail ? String(detail).slice(0, max || 200) : null, hash || row.approved_hash || null).run();
}

// Diagnostics only (no behaviour change): one scrubbed line about what Meta said. Signed addresses are cut to their host, then scrub() removes tokens.
const diag = (v) => scrub(String(v === undefined || v === null ? "" : (typeof v === "object" ? JSON.stringify(v) : v)).replace(/https?:\/\/([^\/\s"']+)[^\s"']*/gi, "https://$1/[path removed]"));
async function logDiag(env, row, event, text, ms) {
    try { await logRow(env, row, event, text, null, ms, 450); } catch (e) { console.error("diagnostic log failed"); }
}

// ---- alerts: item id and account only, never the caption ----------------------------------------------------------
async function alertPerson(env, deps, row, conn, status, code, ms) {
    if (row.business_id !== APEX_BUSINESS) { return; }   // a client's post never alerts Apex staff: its own screen shows what happened
    const label = conn ? conn.name : row.connection_id;
    try { if (deps.notify) { await deps.notify(env, "Apex post scheduler: item " + row.id + " on " + row.connection_id + " is now " + status + " (" + code + ")."); } } catch (e) { console.error("scheduler alert failed"); }
    try {
        if (!deps.push) { return; }
        const mark = STAFF_ROLES.map(() => "?").join(",");
        let res;
        try { res = await env.DB.prepare("SELECT email, language FROM users WHERE role IN (" + mark + ")").bind(...STAFF_ROLES).all(); }
        catch (e) { res = await env.DB.prepare("SELECT email FROM users WHERE role IN (" + mark + ")").bind(...STAFF_ROLES).all(); }
        const people = ((res && res.results) || []).filter((r) => r && r.email);
        const g = { pt: [], en: [], both: [] };
        for (const p of people) { (p.language === "pt" ? g.pt : p.language === "en" ? g.en : g.both).push(p.email); }
        const why = reasonOf(code);
        for (const lang of ["pt", "en", "both"]) {
            if (!g[lang].length) { continue; }
            const pt = "Post precisa de você: " + label + ". " + why.pt, en = "A post needs you: " + label + ". " + why.en;
            await deps.push(env, g[lang], { title: "Apex", body: lang === "pt" ? pt : lang === "en" ? en : pt + " / " + en, url: "/social-calendar.html", tag: "apex-post-" + row.id });
        }
    } catch (e) { console.error("scheduler push failed"); }
}

// ---- state changes (each one conditional, so two ticks cannot both win) ----------------------------------------------
async function moveTo(env, row, status, fields, ms, allowed) {
    const f = Object.assign({ lock_until: null }, fields);
    const keys = Object.keys(f);
    const r = await env.DB.prepare("UPDATE sched_item SET status = ?, " + keys.map((k) => k + " = ?").join(", ") + ", updated_at = ? WHERE id = ? AND business_id = ? AND status IN (" + allowed.map(() => "?").join(",") + ")")
        .bind(status, ...keys.map((k) => f[k]), iso(ms), row.id, row.business_id, ...allowed).run();
    return changed(r);
}
async function setConnectionState(env, row, state, code, ms) {
    if (!state) { return; }
    await env.DB.prepare("UPDATE social_connection SET state = ?, last_error = ?, last_attempt_at = ? WHERE id = ? AND business_id = ?").bind(state, String(code).slice(0, 60), iso(ms), row.connection_id, row.business_id).run();
}
async function hold(env, deps, row, conn, code, text, ms, state) {
    const ok = await moveTo(env, row, "held", { error_code: code, error_text: scrub(text || "").slice(0, 200) }, ms, SPOT);
    if (!ok) { return; }
    await setConnectionState(env, row, state, code, ms);
    await logRow(env, row, "held", code, null, ms);
    await alertPerson(env, deps, row, conn, "held", code, ms);
}
async function fail(env, deps, row, conn, code, text, ms, state) {
    const ok = await moveTo(env, row, "failed", { error_code: code, error_text: scrub(text || "").slice(0, 200) }, ms, SPOT);
    if (!ok) { return; }
    await setConnectionState(env, row, state, code, ms);
    await logRow(env, row, "failed", code, null, ms);
    await alertPerson(env, deps, row, conn, "failed", code, ms);
}
// row.attempts is the number of tries made so far including this one.
async function retryOrFail(env, deps, row, conn, code, text, ms, extra) {
    const plan = failurePlan({ attempts: row.attempts, scheduled_for_ms: row.scheduled_for_ms }, ms);
    if (plan.status === "failed") { return await fail(env, deps, row, conn, code, text, ms); }
    const ok = await moveTo(env, row, "retry", Object.assign({ next_attempt_at: plan.next_attempt_at, error_code: code, error_text: scrub(text || "").slice(0, 200) }, extra || {}), ms, SPOT);
    if (ok) { await logRow(env, row, "retry", code + " in " + Math.round((plan.next_attempt_at - ms) / 60000) + " min", null, ms); }
}
async function publishedNow(env, row, id, url, detail, ms, fromStatus) {
    const ok = await moveTo(env, row, "published", { platform_post_id: id || null, post_url: url || null, published_at: iso(ms), attempts: 0, next_attempt_at: null, unknown_outcome: 0, error_code: null, error_text: null }, ms, fromStatus);
    if (ok) { await logRow(env, row, "publish", detail || "published", null, ms); }
    return ok;
}

// An item that may already be out: never retried on its own, a person checks the account.
async function unknownNow(env, deps, row, conn, code, text, ms, allowed) {
    const ok = await moveTo(env, row, "unknown", { unknown_outcome: 1, error_code: code, error_text: scrub(text || "").slice(0, 200) }, ms, allowed);
    if (!ok) { return; }
    await logRow(env, row, "unknown", code, null, ms);
    await alertPerson(env, deps, row, conn, "unknown", code, ms);
}

// ---- the budget: outside requests per tick ---------------------------------------------------------------------------------
function makeCtx(env, deps, ms) {
    const ctx = { left: MAX_OUTSIDE_REQUESTS_PER_TICK, env, ms };
    // The appsecret_proof of a Graph call is made with the secret of the app that issued the token. Apex's own rows (system user
    // tokens of the Apex Social app) always use the old secret. A client row uses the client app's secret when the client names are
    // set, else the old one (exactly as before). run() below picks one per item; the items are worked one after the other.
    ctx.secretApex = env.SOCIAL_META_APP_SECRET || deps.appSecret;
    const client = clientMetaApp(env);
    ctx.secretClient = client.mode === "client" ? client.appSecret : ctx.secretApex;
    ctx.deps = Object.assign({}, deps, {
        appSecret: ctx.secretApex,
        fetch: async (u, o) => { ctx.left--; return await deps.fetch(u, o); }
    });
    ctx.linkSecret = deps.linkSecret || env.HELP_LINK_SECRET;
    ctx.origin = (deps.mediaOrigin || env.SOCIAL_MEDIA_ORIGIN || DEFAULT_ORIGIN).replace(/\/+$/, "");
    return ctx;
}
const BUDGET = { ok: false, kind: "budget", retryable: false, needsReconnect: false, message: "request budget used" };
// Every Meta call: checks the budget FIRST, so running out of budget can never look like a lost answer.
async function graph(ctx, token, method, path, params) {
    if (ctx.left < 1) { return BUDGET; }
    return await metaGraph(ctx.deps, token, method, path, params);
}
async function pageTokenOf(ctx, conn) {
    if (ctx.left < 3) { return BUDGET; }
    return await metaPageToken(ctx.deps, ctx.env, conn, "publish");
}
const costOf = { instagram: { prepare: 4, poll: 1, publish: 5 }, facebook: { prepare: 4, poll: 4, publish: 5 } };

// ---- Facebook and Instagram steps -----------------------------------------------------------------------------------------------
async function linkFor(ctx, row, mediaRow) { return await mediaLink(ctx.linkSecret, ctx.origin, row.business_id, mediaRow.id, ctx.ms); }

async function prepareInstagram(ctx, row, conn, media) {
    const token = (await resolveToken(ctx.env, conn, "publish", ctx.deps));
    if (!token.ok) { return { ok: false, kind: token.kind }; }
    const uid = conn.account_id, path = "/" + uid + "/media";
    const caption = cleanCaption(row.caption);
    const alts = (() => { try { return JSON.parse(row.alt_texts || "[]"); } catch (e) { return []; } })();
    const tryMake = async (params) => { const r = await graph(ctx, token.token, "POST", path, params); return r.ok && r.data && r.data.id ? { ok: true, id: String(r.data.id) } : (r.ok ? { ok: false, kind: "other", code: null, message: "no id in the answer" } : r); };
    if (row.format === "ig_image") {
        const p = { image_url: await linkFor(ctx, row, media[0]), caption }; if (alts[0]) { p.alt_text = alts[0]; }   // alt_text on Instagram containers: UNVERIFIED
        return await tryMake(p);
    }
    if (row.format === "ig_reel") {
        const p = { media_type: "REELS", video_url: await linkFor(ctx, row, media[0]), caption };
        if (Number(row.cover_ms) > 0) { p.thumb_offset = Number(row.cover_ms); }   // milliseconds into the video (Instagram User Media reference)
        return await tryMake(p);
    }
    if (row.format === "ig_story") {
        const p = media[0].kind === "video" ? { media_type: "STORIES", video_url: await linkFor(ctx, row, media[0]) } : { media_type: "STORIES", image_url: await linkFor(ctx, row, media[0]) };
        return await tryMake(p);
    }
    // carousel: one child container for each file (across ticks if needed), then one parent
    const kids = row.container_id && row.container_id.startsWith("kids:") ? row.container_id.slice(5).split(",").filter(Boolean) : [];
    let made = 0;
    while (kids.length < media.length && made < CAROUSEL_PIECES_PER_TICK && ctx.left > 2) {
        const m = media[kids.length];
        const r = await tryMake(m.kind === "video" ? { is_carousel_item: true, media_type: "VIDEO", video_url: await linkFor(ctx, row, m) } : { is_carousel_item: true, image_url: await linkFor(ctx, row, m) });
        if (!r.ok) { return r; }
        kids.push(r.id); made++;
    }
    if (kids.length < media.length) { return { ok: true, partial: "kids:" + kids.join(",") }; }
    if (ctx.left < 1) { return { ok: true, partial: "kids:" + kids.join(",") }; }
    return await tryMake({ media_type: "CAROUSEL", children: kids, caption });
}

async function prepareFacebookReel(ctx, row, conn, media, page) {
    const start = await graph(ctx, page.pageToken, "POST", "/" + page.pageId + "/video_reels", { upload_phase: "start" });
    if (!start.ok) { return start; }
    const videoId = start.data && start.data.video_id, url = start.data && start.data.upload_url;
    if (!videoId || typeof url !== "string" || !/^https:\/\/rupload\.facebook\.com\//.test(url)) { return { ok: false, kind: "other", code: null, message: "no upload address in the answer" }; }
    if (ctx.left < 1) { return BUDGET; }
    // The file is handed over by link: Meta fetches it. UNVERIFIED: the exact rupload header names.
    let res;
    try { res = await ctx.deps.fetch(url, { method: "POST", headers: { Authorization: "OAuth " + page.pageToken, file_url: await linkFor(ctx, row, media[0]) } }); }
    catch (e) { console.log("social publish: the Facebook reel upload hand over to rupload.facebook.com got no answer (" + (/abort|timeout/i.test(String(e && (e.name + " " + e.message))) ? "timeout" : "network") + ")"); return { ok: false, kind: "transient", code: null, message: "upload hand over failed (no answer from the upload host)", retryable: true }; }
    let body = null; try { body = await res.json(); } catch (e) { body = null; }
    await logDiag(ctx.env, row, "fb_reel_upload", "http=" + res.status + " body=" + (body && typeof body === "object" ? Object.keys(body).map((k) => k + ":" + diag(body[k])).join(",") : "none"), ctx.ms);
    if (!res.ok || (body && body.success === false)) { console.log("social publish: the Facebook reel upload hand over was refused, HTTP " + res.status); return { ok: false, kind: res.status >= 500 ? "transient" : "other", code: null, message: "upload hand over refused, HTTP " + res.status, retryable: res.status >= 500 }; }
    return { ok: true, id: String(videoId) };
}

// Looks once at the account's recent posts for the same words. Returns {id, url} or null.
async function lookForPost(ctx, row, conn, page) {
    const want = cleanCaption(row.caption); if (!want) { return null; }
    const since = Number(row.scheduled_for_ms) - 5 * 60000;
    let r;
    if (conn.network === "instagram") {
        const t = await resolveToken(ctx.env, conn, "publish", ctx.deps); if (!t.ok) { return null; }
        r = await graph(ctx, t.token, "GET", "/" + conn.account_id + "/media", { fields: "id,caption,permalink,timestamp", limit: 10 });
    } else {
        if (!page) { return null; }
        r = await graph(ctx, page.pageToken, "GET", "/" + page.pageId + "/published_posts", { fields: "id,message,permalink_url,created_time", limit: 10 });
    }
    if (!r.ok || !r.data || !Array.isArray(r.data.data)) { return null; }
    for (const p of r.data.data) {
        const text = cleanCaption(p.caption !== undefined ? p.caption : p.message);
        const when = Date.parse(p.timestamp || p.created_time || "");
        if (text === want && (Number.isNaN(when) || when >= since)) { return { id: String(p.id), url: p.permalink || p.permalink_url || null }; }
    }
    return null;
}

// What to do with an error from Meta. publishPost: this call may have created the post.
async function afterError(ctx, deps, row, conn, res, publishPost, page) {
    const env = ctx.env, ms = ctx.ms;
    if (res.kind === "budget") { await moveTo(env, row, row.container_id ? "preparing" : "scheduled", { attempts: Math.max(0, row.attempts - 1) }, ms, ["publishing"]); return; }
    if (res.kind === "not_connected" || res.kind === "needs_reconnect" || res.kind === "bad_purpose") { return await hold(env, deps, row, conn, res.kind === "bad_purpose" ? "other" : res.kind, "", ms, res.kind === "needs_reconnect" ? "needs_reconnect" : null); }
    if (res.kind === "auth") { return await hold(env, deps, row, conn, "needs_reconnect", res.message, ms, stateForKind("auth")); }
    if (res.kind === "missing_scope") { return await hold(env, deps, row, conn, "missing_scope", res.message, ms, stateForKind("missing_scope")); }
    if (res.kind === "blocked") { return await fail(env, deps, row, conn, "blocked_by_meta", res.message, ms, stateForKind("blocked")); }
    if (res.kind === "rate") { return await retryOrFail(env, deps, row, conn, "rate_limited", res.message, ms); }
    if (res.kind === "transient") {
        if (!publishPost) { return await retryOrFail(env, deps, row, conn, "transient", res.message, ms); }
        // The answer to the call that makes the post is lost: it may be out. Never retried on its own.
        const ok = await moveTo(env, row, "unknown", { unknown_outcome: 1, error_code: "unknown_outcome", error_text: scrub(res.message || "").slice(0, 200) }, ms, ["publishing"]);
        if (!ok) { return; }
        await logRow(env, row, "unknown", "answer lost", null, ms);
        const found = await lookForPost(ctx, row, conn, page);
        if (found) { await publishedNow(env, row, found.id, found.url, "found on the account", ms, ["unknown"]); return; }
        await alertPerson(env, deps, row, conn, "unknown", "unknown_outcome", ms);
        return;
    }
    if (res.code === 9007) { return await retryOrFail(env, deps, row, conn, "media_not_ready", res.message, ms); }   // 9007: media not ready (UNVERIFIED)
    return await fail(env, deps, row, conn, res.code ? "meta_" + res.code : "other", res.message, ms);
}

// Has finish been sent for this reel? A "sending" row counts as sent unless a later row says "not sent". Read only.
async function finishRecord(env, row) {
    const rs = ((await env.DB.prepare("SELECT detail FROM sched_log WHERE item_id = ? AND business_id = ? AND event = 'fb_reel_finish' ORDER BY at, rowid").bind(row.id, row.business_id).all()).results || []);
    let sent = false;
    for (const r of rs) {
        const d = String((r && r.detail) || "");
        if (d.startsWith("sending")) { sent = true; } else if (d.startsWith("not sent")) { sent = false; }
    }
    return { sent };
}

// ---- one item ---------------------------------------------------------------------------------------------------------------------------
async function claim(env, row, ms) {
    const r = await env.DB.prepare("UPDATE sched_item SET status = 'publishing', lock_until = ?, attempts = attempts + 1, updated_at = ? WHERE id = ? AND business_id = ? AND status IN ('scheduled', 'preparing', 'retry') AND (lock_until IS NULL OR lock_until < ?) AND approved_hash = ?")
        .bind(ms + LOCK_MS, iso(ms), row.id, row.business_id, ms, row.approved_hash).run();
    if (!changed(r)) { return false; }
    await logRow(env, row, "claim", null, null, ms);
    return true;
}

// A post goes out only when a real person of the SAME business approved it: a staff person for Apex, and for a client
// business the owner login of that very business ("client:<username>", written by the schedule route).
export async function approverOk(env, row) {
    if (row.business_id === APEX_BUSINESS) {
        const approver = isHumanApprover(row.approved_by) ? await env.DB.prepare("SELECT role FROM users WHERE email = ?").bind(row.approved_by).first() : null;
        return !!approver && STAFF_ROLES.includes(approver.role);
    }
    const m = /^client:([A-Za-z0-9._@+-]{1,80})$/.exec(String(row.approved_by || ""));
    if (!m || !SOCIAL_CLIENT_BUSINESSES.includes(row.business_id)) { return false; }
    let login = null;
    try { login = await env.DB.prepare("SELECT client_id, role FROM client_logins WHERE username = ?").bind(m[1]).first(); }
    catch (e) { console.error("scheduler approver check: client logins not readable"); return false; }
    return !!login && login.client_id === row.business_id && (!login.role || login.role === "client");
}
async function preflight(ctx, deps, row, conn) {
    const env = ctx.env, ms = ctx.ms;
    // Apex: the approver first, as before. Another business: its own connection and its own sealed token first (it can never
    // reach a Worker secret), then its own approver. Nothing is sent before both hold.
    const apex = row.business_id === APEX_BUSINESS;
    if (apex && !(await approverOk(env, row))) { await hold(env, deps, row, conn, "approver", "", ms); return null; }
    if (!conn) { await hold(env, deps, row, conn, "not_connected", "", ms); return null; }
    if (conn.state === "needs_reconnect") { await hold(env, deps, row, conn, "needs_reconnect", "", ms); return null; }
    const token = await resolveToken(env, conn, "publish", ctx.deps);
    if (!token.ok) { await hold(env, deps, row, conn, token.kind === "bad_purpose" ? "other" : token.kind, "", ms); return null; }
    if (!apex && !(await approverOk(env, row))) { await hold(env, deps, row, conn, "approver", "", ms); return null; }
    const media = orderMedia(row, await (async () => {
        const ids = parseIdList(row.media_ids);
        if (!ids.length) { return []; }
        return (await env.DB.prepare("SELECT id, business_id, kind, mime, sha256, check_state FROM social_media WHERE business_id = ? AND id IN (" + ids.map(() => "?").join(",") + ")").bind(row.business_id, ...ids).all()).results || [];
    })());
    if (!row.approved_hash || (await approvalHash(row, media)) !== row.approved_hash) { await hold(env, deps, row, conn, "approval_mismatch", "", ms); return null; }
    const v = validateItem(row, media, conn);
    if (!v.ok) { await hold(env, deps, row, conn, "invalid", v.errors[0].en, ms); return null; }
    const acct = await env.DB.prepare("SELECT posting_enabled, daily_cap FROM sched_account WHERE connection_id = ? AND business_id = ?").bind(row.connection_id, row.business_id).first();
    if (!acct || !acct.posting_enabled) { await hold(env, deps, row, conn, "posting_off", "", ms); return null; }
    const cap = Math.min(Number(acct.daily_cap) || DAILY_CAP_DEFAULT, conn.network === "instagram" ? LIMITS.igDailyApiPosts : LIMITS.fbDailyApiPosts);
    const used = await env.DB.prepare("SELECT COUNT(*) n FROM sched_item WHERE business_id = ? AND connection_id = ? AND status IN ('published', 'unknown') AND COALESCE(published_at, updated_at) >= ?").bind(row.business_id, row.connection_id, iso(ms - 24 * 3600000)).first();
    if (Number(used.n) >= cap) { await hold(env, deps, row, conn, "daily_cap", "", ms); return null; }
    return { media, token };
}

async function processItem(ctx, deps, row, step) {
    const env = ctx.env, ms = ctx.ms;
    if (step === "unknown_lock") {
        const ok = await moveTo(env, row, "unknown", { unknown_outcome: 1, error_code: "lock_expired" }, ms, ["publishing"]);
        if (ok) { await logRow(env, row, "unknown", "lock expired", null, ms); await alertPerson(env, deps, row, await connOf(env, row), "unknown", "lock_expired", ms); }
        return;
    }
    if (step === "give_up") {
        const ok = await moveTo(env, row, "failed", { error_code: "too_late" }, ms, ["scheduled", "preparing", "retry"]);
        if (ok) { await logRow(env, row, "failed", "too late", null, ms); await alertPerson(env, deps, row, await connOf(env, row), "failed", "too_late", ms); }
        return;
    }
    const conn = await connOf(env, row);
    if (conn && conn.network === "youtube") {
        // YouTube has its own publisher (worker/social-youtube-publish.mjs); it is handed this tick's state changers.
        return await processYoutube(ctx, deps, row, conn, { hold, fail, retryOrFail, publishedNow, moveTo, logRow, alertPerson, claim, unknown: unknownNow, approverOk });
    }
    const pre = await preflight(ctx, deps, row, conn);
    if (!pre) { return; }
    const net = conn.network;
    if (ctx.left < (costOf[net][step] || 1)) { return; }   // not enough budget: leave it for the next tick, nothing written
    let page = null;
    const needPage = async () => {
        if (page) { return page; }
        const p = await pageTokenOf(ctx, conn);
        if (p.ok && Array.isArray(p.tasks) && missingPageTasks(p.tasks, "publish").length) { return { ok: false, kind: "missing_scope", message: "the Page lacks a posting task" }; }
        if (p.ok) { page = p; }
        return p;
    };

    // ---- poll: read only until the file is ready and the time has come
    let polled = null;
    if (step === "poll") {
        let status;
        if (net === "instagram") {
            const r = await graph(ctx, pre.token.token, "GET", "/" + row.container_id, { fields: "status_code" });
            if (!r.ok) { if (r.kind === "auth" || r.kind === "missing_scope") { if (await claim(env, row, ms)) { row.attempts += 1; await afterError(ctx, deps, row, conn, r, false, null); } } return; }
            status = r.data.status_code;
        } else {
            const p = await needPage();
            if (!p.ok) {
                await logDiag(env, row, "fb_reel_poll", "no page token kind=" + diag(p.kind) + " msg=" + diag(p.message), ms);
                if (p.kind === "missing_scope" && await claim(env, row, ms)) { row.attempts += 1; await afterError(ctx, deps, row, conn, p, false, null); }
                return;
            }
            const r = await graph(ctx, p.pageToken, "GET", "/" + row.container_id, { fields: "status" });
            const st = r.ok ? (r.data && r.data.status) : null, o = st && typeof st === "object" ? st : {};
            {   // one scrubbed row per poll
                const ph = ["processing_phase", "uploading_phase", "upload_phase", "publishing_phase"].filter((k) => o[k] !== undefined).map((k) => k + "=" + diag(o[k])).join(" ");
                await logDiag(env, row, "fb_reel_poll", "http=" + (r.ok ? (r.status || 200) : r.status) + " video_status=" + diag(o.video_status) + (ph ? " " + ph : "") + (r.ok ? "" : " err=" + diag(r.code) + (r.subcode ? "/" + diag(r.subcode) : "") + " msg=" + diag(r.message)), ms);
            }
            if (!r.ok) { return; }
            // Meta's Reels doc: video_status uploading, upload_complete, processing, ready, error, expired, upload_failed;
            // publishing_phase.publish_status draft, scheduled, published, error. After the file is handed over Facebook
            // waits at upload_complete for the "finish" call; it is sent once (the sched_log row is the record).
            const vs = o.video_status, ppub = o.publishing_phase && typeof o.publishing_phase === "object" ? o.publishing_phase.publish_status : undefined;
            const sent = await finishRecord(env, row);
            if (ppub === "published" && sent.sent) {
                if (!(await claim(env, row, ms))) { return; }
                row.attempts += 1;
                await logDiag(env, row, "fb_reel_finish", "confirmed: publish_status=published", ms);
                await publishedNow(env, row, String(row.container_id), "https://www.facebook.com/reel/" + row.container_id, "published", ms, ["publishing"]);
                return;
            }
            if (vs === "error" || vs === "expired" || vs === "upload_failed") {
                if (!(await claim(env, row, ms))) { return; }
                row.attempts += 1;
                // The video id exists on Facebook: never a second upload for this item.
                await logDiag(env, row, "fb_reel_finish", "facebook refused the video: video_status=" + diag(vs) + " finish_sent=" + (sent.sent ? "yes" : "no") + ". No second upload.", ms);
                await fail(env, deps, row, conn, vs === "expired" ? "container_expired" : "container_error", "video_status=" + diag(vs), ms);
                return;
            }
            if (vs === "ready" || vs === "upload_complete") {
                if (sent.sent) { return; }   // finish already sent: keep polling until publish_status is published (the poll row above is the record)
                status = "FINISHED";
            } else { status = "IN_PROGRESS"; }
        }
        if (status === "IN_PROGRESS" || (status === "FINISHED" && ms < Number(row.scheduled_for_ms))) { return; }
        if (!(await claim(env, row, ms))) { return; }
        row.attempts += 1;
        if (status === "ERROR" || status === "EXPIRED") {
            await retryOrFail(env, deps, row, conn, status === "ERROR" ? "container_error" : "container_expired", "", ms, { container_id: null });
            return;
        }
        if (status !== "FINISHED") { await retryOrFail(env, deps, row, conn, "transient", "", ms); return; }
        polled = true;
    } else if (!(await claim(env, row, ms))) { return; }
    else { row.attempts += 1; }

    // ---- prepare (a container, or the first part of a reel)
    if (step === "prepare") {
        let r, containerId;
        if (net === "instagram") { r = await prepareInstagram(ctx, row, conn, pre.media); }
        else {
            const p = await needPage();
            if (!p.ok) { return await afterError(ctx, deps, row, conn, p, false, null); }
            r = await prepareFacebookReel(ctx, row, conn, pre.media, p);
        }
        if (!r.ok) { return await afterError(ctx, deps, row, conn, r, false, page); }
        containerId = r.partial || r.id;
        const ok = await moveTo(env, row, "preparing", { container_id: containerId, attempts: 0, next_attempt_at: null, error_code: null, error_text: null }, ms, ["publishing"]);
        if (ok) { await logRow(env, row, "container", r.partial ? "partial" : "ready to make", null, ms); }
        return;
    }

    // ---- publish: the call that makes the post
    if (net === "instagram") {
        const lim = await graph(ctx, pre.token.token, "GET", "/" + conn.account_id + "/content_publishing_limit", { fields: "quota_usage,config" });
        if (!lim.ok) { return await afterError(ctx, deps, row, conn, lim, false, null); }
        const e = lim.data && Array.isArray(lim.data.data) ? lim.data.data[0] : null;
        const total = e && e.config && Number(e.config.quota_total), usage = e && Number(e.quota_usage);
        if (Number.isFinite(total) && Number.isFinite(usage) && usage >= Math.min(total, LIMITS.igDailyApiPosts)) { return await hold(env, deps, row, conn, "daily_limit", "", ms); }
        const pub = await graph(ctx, pre.token.token, "POST", "/" + conn.account_id + "/media_publish", { creation_id: row.container_id });
        if (!pub.ok) { return await afterError(ctx, deps, row, conn, pub, true, null); }
        const id = pub.data && pub.data.id;
        let url = null;
        if (id) { const pl = await graph(ctx, pre.token.token, "GET", "/" + id, { fields: "permalink" }); if (pl.ok && typeof pl.data.permalink === "string") { url = pl.data.permalink; } }
        await publishedNow(env, row, id ? String(id) : null, url, "published", ms, ["publishing"]);
        return;
    }
    const p = await needPage();
    if (!p.ok) { return await afterError(ctx, deps, row, conn, p, false, null); }
    let res, id, url;
    if (row.format === "fb_post") {
        res = await graph(ctx, p.pageToken, "POST", "/" + p.pageId + "/feed", { message: cleanCaption(row.caption) });
        id = res.ok && res.data && res.data.id; url = id ? "https://www.facebook.com/" + id : null;
    } else if (row.format === "fb_photo") {
        res = await graph(ctx, p.pageToken, "POST", "/" + p.pageId + "/photos", { url: await linkFor(ctx, row, pre.media[0]), caption: cleanCaption(row.caption), published: true });
        id = res.ok && res.data && (res.data.post_id || res.data.id); url = id ? "https://www.facebook.com/" + id : null;
    } else {
        // The finish call: sent at most once per item. The row is written BEFORE the call, so a crash can never lead to a second send.
        const before = await finishRecord(env, row);
        if (before.sent) { await logDiag(env, row, "fb_reel_finish", "finish already sent, not sending again", ms); await moveTo(env, row, "preparing", { attempts: 0, next_attempt_at: null }, ms, ["publishing"]); return; }
        if (ctx.left < 1) { await logDiag(env, row, "fb_reel_finish", "not sent: request budget used, next tick", ms); await moveTo(env, row, "preparing", { attempts: 0, next_attempt_at: null }, ms, ["publishing"]); return; }
        await logRow(env, row, "fb_reel_finish", "sending finish video_state=PUBLISHED", null, ms, 450);
        res = await graph(ctx, p.pageToken, "POST", "/" + p.pageId + "/video_reels", { upload_phase: "finish", video_id: row.container_id, video_state: "PUBLISHED", description: cleanCaption(row.caption) });
        if (!res.ok) {
            await logDiag(env, row, "fb_reel_finish", (res.kind === "rate" ? "not sent (rate limited): " : "error: ") + "kind=" + diag(res.kind) + " code=" + diag(res.code) + " status=" + diag(res.status) + " msg=" + diag(res.message), ms);
            return await afterError(ctx, deps, row, conn, res, true, p);
        }
        await logDiag(env, row, "fb_reel_finish", "ok: finish accepted, waiting for publish_status=published", ms);
        await moveTo(env, row, "preparing", { attempts: 0, next_attempt_at: null, error_code: null, error_text: null }, ms, ["publishing"]);
        return;
    }
    if (!res.ok) { return await afterError(ctx, deps, row, conn, res, true, p); }
    await publishedNow(env, row, id ? String(id) : null, url, "published", ms, ["publishing"]);
}
const connOf = (env, row) => env.DB.prepare("SELECT * FROM social_connection WHERE id = ? AND business_id = ?").bind(row.connection_id, row.business_id).first();

// ---- the tick ------------------------------------------------------------------------------------------------------------------------------
export async function socialPublishTick(env, nowMs, deps) {
    if (!env || env.SOCIAL_PUBLISH_ENABLED !== "1") { return { skipped: true }; }
    // ONE read. Apex's own due items come first and are worked exactly as before, with the whole request budget. Then each other
    // business gets at most CLIENT_ITEMS_PER_TICK of its own items from what is left. Every item uses only its own business's
    // connection and sealed token (connOf and resolveToken carry business_id); one item failing never stops the next.
    let all;
    try {
        all = (await env.DB.prepare("SELECT * FROM sched_item WHERE (status IN ('scheduled', 'preparing', 'retry') AND scheduled_for_ms <= ? AND (next_attempt_at IS NULL OR next_attempt_at <= ?)) OR (status = 'publishing' AND lock_until < ?) ORDER BY CASE WHEN business_id = 'apex' THEN 0 ELSE 1 END, scheduled_for_ms, id LIMIT 20")
            .bind(nowMs + CONTAINER_LEAD_MS, nowMs, nowMs).all()).results || [];
    } catch (e) { console.log("social publish tick: the due items could not be read, so nothing was published this run (" + String((e && e.name) || "error").slice(0, 40) + ": " + String((e && e.message) || "").replace(/[A-Za-z0-9_-]{30,}/g, "[removed]").slice(0, 100) + ")"); return { skipped: true, notReady: true }; }   // the tables are not there yet, or the read failed
    if (!all.length) { return { processed: 0 }; }
    const ctx = makeCtx(env, deps, nowMs);
    let processed = 0;
    const run = async (list, max) => {
        let n = 0;
        for (const row of list) {
            const step = nextStep(row, nowMs);
            if (step === "wait" || step === "none") { await maybeStall(env, deps, row, nowMs); continue; }
            if (n >= max) { await maybeStall(env, deps, row, nowMs); continue; }
            n++; processed++;
            ctx.deps.appSecret = row.business_id === APEX_BUSINESS ? ctx.secretApex : ctx.secretClient;
            try { await processItem(ctx, deps, row, step); }
            catch (e) { console.error("social publish item " + String(row.id).slice(0, 40) + " (" + step + ") failed with " + String((e && e.name) || "error").slice(0, 40) + ": " + String((e && e.message) || "").replace(/[A-Za-z0-9_-]{30,}/g, "[removed]").slice(0, 100)); }
        }
    };
    await run(all.filter((r) => r.business_id === APEX_BUSINESS).slice(0, 10), MAX_ITEMS_PER_TICK);
    const others = all.filter((r) => r.business_id !== APEX_BUSINESS);
    for (const business of Array.from(new Set(others.map((r) => r.business_id)))) {
        try { await run(others.filter((r) => r.business_id === business), CLIENT_ITEMS_PER_TICK); }
        catch (e) { console.error("social publish client step failed", e && e.name); }
    }
    return { processed };
}

// A scheduled item still not started 15 minutes after its time raises one alert.
async function maybeStall(env, deps, row, nowMs) {
    if (row.status !== "scheduled" || nowMs - Number(row.scheduled_for_ms) < STALL_ALERT_MS) { return; }
    const seen = await env.DB.prepare("SELECT id FROM sched_log WHERE item_id = ? AND business_id = ? AND event = 'stall_alert' LIMIT 1").bind(row.id, row.business_id).first();
    if (seen) { return; }
    await logRow(env, row, "stall_alert", "late", null, nowMs);
    await alertPerson(env, deps, row, await connOf(env, row), "scheduled", "stalled", nowMs);
}
