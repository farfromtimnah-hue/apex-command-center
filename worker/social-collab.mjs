// Apex Social Inbox: Instagram collab requests (an invitation, from another account, to be a collaborator
// on its post). Staff see each request as a card in the inbox and a person presses Accept or Decline.
//
// Imports the shared Meta layer (social-meta.mjs) and the inbox (social-inbox.mjs); neither imports this file
// (the circle could crash the Worker when it loads). Pure functions with injected dependencies:
//   deps = { fetch, open, notify, push, now?, timeoutMs? } plus, for the routes,
//   { authenticate, bsIsStaff, jsonOk, jsonErr, jsonErr2, actorName }.
// Walls: every query carries business_id, and the business is the constant "apex".
// A caption and a username come from strangers: they are stored and shown as plain text only.
// Nothing in this file answers a request by itself. A request is answered only because a person pressed
// Accept or Decline, and the answer is sent to Meta once; no code here sends it a second time.
// Tokens go to Meta in a header only (social-meta.mjs). Nothing here logs a token, a caption or message text.
//
// What Meta's page says (read 2026-12-30, developers.facebook.com, "Instagram User Collaboration Endpoints"):
//   GET  /{ig id}/collaboration_invites   lists waiting requests (media_id, media_owner_username, caption, media_url),
//                                         limit/after/before, permission instagram_basic, 300 reads per account per 24 hours.
//   POST /{ig id}/collaboration_invites   media_id + accept (true or false) answers one, answer {success}, 50 per account per 24 hours.
//   GET  /{ig id}?fields=collaborative_media_search.media_id(ID){id,permalink,username} finds a post where the account is an accepted collaborator.
//   Not for "Instagram API with Instagram Login". Feed image, Reels and carousel only, no Stories.
//   media_url is left out for some videos (licensed audio, reel downloads off).
// UNPROVEN until seen live (Meta's page names a USER access token only): that Apex's system user token may call these;
// that a JSON body is accepted on the POST (Meta's example puts media_id and accept in the address); the exact answer
// shape of collaborative_media_search; what Meta answers for a request that was already answered.

import { resolveToken, metaGraph, metaPageToken, scrub } from "./social-meta.mjs";
import { INBOX_BUSINESS, STAFF_ROLES, attachmentHostOk, accountLabel, staffRows, sendGrouped, inboxReady } from "./social-inbox.mjs";

const CB_BIZ = INBOX_BUSINESS;
export const COLLAB_READ_CAP = 150;       // half of Meta's 300 in 24 hours, because Meta counts any 24 hours and not a UTC day
export const COLLAB_ANSWER_CAP = 25;      // half of Meta's 50
const PAGE_LIMIT = 50;
const MAX_PAGES = 3;
const CHECK_GAP_MS = 5 * 60000;           // a page open does not read again within this
const TIMER_GAP_MS = 30 * 60000;
const SETTLE_AFTER_MS = 5 * 60000;        // a row left "answering" this long is settled
const REOPEN_AFTER_MS = 5 * 60000;
const RECENT_MS = 24 * 3600000;
const HOOK_TIMEOUT_MS = 4000;
const HEAD_TIMEOUT_MS = 5000;
const MAX_CLOSE_LOOKUPS = 5;
const MAX_CAPTION = 2200;
const CB_ID_RE = /^[A-Za-z0-9_:.\-]{1,80}$/;
const MEDIA_RE = /^\d{1,40}$/;
const SETTLED = ["accepted", "declined", "closed"];
const CB_TABLES = ["social_collab_invite", "social_collab_check", "social_collab_log"];

const cbIso = (ms) => new Date(ms).toISOString();
const cbNow = (deps) => (deps && typeof deps.now === "function" ? deps.now() : Date.now());
const cbDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const cbChanges = (res) => Number(res && res.meta && res.meta.changes) || 0;
function cbLogFail(what, e) { console.log("social collab " + what + ": " + scrub(e && (e.message || e.name))); }

// ---- ready check: the Worker works before the migration is applied --------------------------------
const cbReadyCache = new WeakMap();
export async function collabReady(env) {
    try {
        const hit = cbReadyCache.get(env.DB);
        if (hit && Date.now() - hit < 60000) { return true; }
        const res = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'social_collab_%'").all();
        const have = new Set(((res && res.results) || []).map((r) => r.name));
        if (!CB_TABLES.every((x) => have.has(x))) { return false; }
        cbReadyCache.set(env.DB, Date.now());
        return true;
    } catch (e) { return false; }
}

// ---- the log: every failure and every change of state, never a token, a caption or message text ------
async function cbLog(env, ms, o) {
    try {
        await env.DB.prepare("INSERT INTO social_collab_log (id, business_id, connection_id, invite_id, at, actor, event, code, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(crypto.randomUUID(), CB_BIZ, o.connection_id || null, o.invite_id || null, cbIso(ms), o.actor || null, String(o.event).slice(0, 60),
                o.code === undefined || o.code === null ? null : String(o.code).slice(0, 40), o.detail ? scrub(o.detail).slice(0, 300) : null).run();
    } catch (e) { cbLogFail("log row not written", e); }
}
// The inbox's own who-did-what table also records a person's answer.
async function auditAnswer(env, ms, actor, action, conversationId) {
    try {
        if (!(await inboxReady(env))) { return; }
        await env.DB.prepare("INSERT INTO social_inbox_audit (id, business_id, actor, action, conversation_id, at) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(crypto.randomUUID(), CB_BIZ, actor, action, conversationId || null, cbIso(ms)).run();
    } catch (e) { cbLogFail("audit row not written", e); }
}

// ---- per account check row, and the daily caps --------------------------------------------------------
async function ensureCheck(env, conn, ms) {
    await env.DB.prepare("INSERT OR IGNORE INTO social_collab_check (business_id, connection_id) VALUES (?, ?)").bind(CB_BIZ, conn.id).run();
    await env.DB.prepare("UPDATE social_collab_check SET day = ?, reads = 0, answers = 0 WHERE business_id = ? AND connection_id = ? AND (day IS NULL OR day <> ?)").bind(cbDay(ms), CB_BIZ, conn.id, cbDay(ms)).run();
    return await env.DB.prepare("SELECT * FROM social_collab_check WHERE business_id = ? AND connection_id = ?").bind(CB_BIZ, conn.id).first();
}
// One atomic statement: the read is counted only while the day's count is under the cap.
async function takeRead(env, conn, ms) {
    return cbChanges(await env.DB.prepare("UPDATE social_collab_check SET reads = reads + 1, last_read_at = ? WHERE business_id = ? AND connection_id = ? AND reads < ?").bind(cbIso(ms), CB_BIZ, conn.id, COLLAB_READ_CAP).run()) === 1;
}
async function recordError(env, conn, ms, kind, code, text) {
    try {
        await env.DB.prepare("UPDATE social_collab_check SET last_error_code = ?, last_error_text = ?, last_error_at = ?, last_read_at = ? WHERE business_id = ? AND connection_id = ?")
            .bind(String(code === null || code === undefined ? kind : code).slice(0, 40), scrub(text || kind).slice(0, 200), cbIso(ms), cbIso(ms), CB_BIZ, conn.id).run();
    } catch (e) { cbLogFail("error not saved", e); }
    await cbLog(env, ms, { connection_id: conn.id, event: "read_failed", code: code === null || code === undefined ? kind : code, detail: text || kind });
}

async function igConnections(env) {
    return (await env.DB.prepare("SELECT * FROM social_connection WHERE business_id = ? AND network = 'instagram' ORDER BY language DESC, id").bind(CB_BIZ).all()).results || [];
}
async function cbConn(env, id) {
    return await env.DB.prepare("SELECT * FROM social_connection WHERE id = ? AND business_id = ? AND network = 'instagram'").bind(id, CB_BIZ).first();
}
const validAccount = (conn) => !!conn && /^\d{1,40}$/.test(String(conn.account_id || ""));

// ---- reading Meta's list ---------------------------------------------------------------------------------
function cleanInvite(x) {
    if (!x || typeof x !== "object") { return null; }
    const media = typeof x.media_id === "string" ? x.media_id : (typeof x.media_id === "number" ? String(x.media_id) : "");
    if (!MEDIA_RE.test(media)) { return null; }
    const owner = typeof x.media_owner_username === "string" && /^[A-Za-z0-9._]{1,60}$/.test(x.media_owner_username) ? x.media_owner_username : null;
    const caption = typeof x.caption === "string" ? x.caption.slice(0, MAX_CAPTION) : null;
    const url = typeof x.media_url === "string" && x.media_url.length <= 2000 && /^https:\/\//i.test(x.media_url) ? x.media_url : null;
    return { media_id: media, owner, caption, url };
}

// Reads the waiting list (up to maxPages pages). Counts each page. Never changes social_connection.
// Returns { ok, complete, items, capped?, kind?, code? }.
export async function readList(env, deps, conn, ms, o) {
    const opts = o || {};
    if (!validAccount(conn)) { return { ok: false, kind: "not_found", complete: false, items: [] }; }
    const tok = await resolveToken(env, conn, "inbox", deps);
    if (!tok.ok) { await recordError(env, conn, ms, tok.kind, tok.kind, "no token: " + tok.kind); return { ok: false, kind: tok.kind, complete: false, items: [] }; }
    const d = opts.timeoutMs ? Object.assign({}, deps, { timeoutMs: opts.timeoutMs }) : deps;
    const items = [];
    let after = null, complete = false;
    for (let page = 0; page < (opts.maxPages || MAX_PAGES); page++) {
        if (!(await takeRead(env, conn, ms))) {
            await cbLog(env, ms, { connection_id: conn.id, event: "read_cap", code: COLLAB_READ_CAP, detail: "daily read cap reached" });
            return { ok: false, kind: "cap", capped: true, complete: false, items };
        }
        const params = { limit: PAGE_LIMIT };
        if (after) { params.after = after; }
        const res = await metaGraph(d, tok.token, "GET", "/" + conn.account_id + "/collaboration_invites", params);
        if (!res.ok) { await recordError(env, conn, ms, res.kind, res.code, res.message); return { ok: false, kind: res.kind, code: res.code, complete: false, items }; }
        const list = res.data && Array.isArray(res.data.data) ? res.data.data : null;
        if (!list) { await recordError(env, conn, ms, "shape", "shape", "the answer had no data list"); return { ok: false, kind: "shape", complete: false, items }; }
        let cbBad = 0;
        for (const x of list) { const c = cleanInvite(x); if (c) { items.push(c); } else { cbBad++; } }
        if (cbBad) { await cbLog(env, ms, { connection_id: conn.id, event: "read_skipped_items", code: cbBad, detail: cbBad + " items had no usable media id" }); }
        const paging = res.data.paging;
        after = paging && paging.next && paging.cursors && paging.cursors.after ? String(paging.cursors.after) : null;
        if (!after) { complete = true; break; }
    }
    await env.DB.prepare("UPDATE social_collab_check SET last_ok_at = ?, last_error_code = NULL, last_error_text = NULL, last_error_at = NULL WHERE business_id = ? AND connection_id = ?").bind(cbIso(ms), CB_BIZ, conn.id).run();
    return { ok: true, complete, items };
}

// Saves what a good read found. Returns the ids of requests that are new (or came back).
async function saveList(env, conn, items, ms) {
    const have = new Map(((await env.DB.prepare("SELECT id, media_id, state, answered_at FROM social_collab_invite WHERE business_id = ? AND connection_id = ?").bind(CB_BIZ, conn.id).all()).results || []).map((r) => [r.media_id, r]));
    const fresh = [], now = cbIso(ms);
    for (const it of items) {
        const row = have.get(it.media_id);
        if (!row) {
            const id = crypto.randomUUID();
            const ins = await env.DB.prepare("INSERT OR IGNORE INTO social_collab_invite (id, business_id, connection_id, media_id, owner_username, caption, media_url, state, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)")
                .bind(id, CB_BIZ, conn.id, it.media_id, it.owner, it.caption, it.url, now, now).run();
            if (cbChanges(ins) === 1) { fresh.push(id); await cbLog(env, ms, { connection_id: conn.id, invite_id: id, event: "seen_new" }); }
            continue;
        }
        await env.DB.prepare("UPDATE social_collab_invite SET owner_username = COALESCE(?, owner_username), caption = ?, media_url = ?, media_kind = CASE WHEN ? IS NULL THEN NULL ELSE media_kind END, last_seen_at = ? WHERE id = ? AND business_id = ?")
            .bind(it.owner, it.caption, it.url, it.url, now, row.id, CB_BIZ).run();
        // A settled request that is listed again more than 5 minutes after it was settled is waiting again (sent again after a decline).
        if (SETTLED.includes(row.state) && row.answered_at && Date.parse(row.answered_at) < ms - REOPEN_AFTER_MS) {
            const up = await env.DB.prepare("UPDATE social_collab_invite SET state = 'waiting', answer = NULL, answered_by = NULL, answered_at = NULL, claimed_at = NULL, alerted_at = NULL, error_code = NULL, permalink = NULL WHERE id = ? AND business_id = ? AND state = ?")
                .bind(row.id, CB_BIZ, row.state).run();
            if (cbChanges(up) === 1) { fresh.push(row.id); await cbLog(env, ms, { connection_id: conn.id, invite_id: row.id, event: "reopened", detail: "listed again after " + row.state }); }
        }
    }
    return fresh;
}

// ---- looking one post up ------------------------------------------------------------------------------------
// True when Apex's account is an accepted collaborator on that post. Counts as a read.
async function searchPost(env, deps, conn, mediaId, ms, timeoutMs) {
    const tok = await resolveToken(env, conn, "inbox", deps);
    if (!tok.ok) { return { ok: false, kind: tok.kind }; }
    if (!MEDIA_RE.test(String(mediaId))) { return { ok: false, kind: "other" }; }
    if (!(await takeRead(env, conn, ms))) { return { ok: false, kind: "cap" }; }
    const d = timeoutMs ? Object.assign({}, deps, { timeoutMs }) : deps;
    const res = await metaGraph(d, tok.token, "GET", "/" + conn.account_id, { fields: "collaborative_media_search.media_id(" + mediaId + "){id,permalink,username}" });
    if (!res.ok) { return { ok: false, kind: res.kind, code: res.code, message: res.message }; }
    const cms = res.data && res.data.collaborative_media_search;
    const arr = Array.isArray(cms) ? cms : (cms && Array.isArray(cms.data) ? cms.data : []);
    const hit = arr.find((x) => x && String(x.id) === String(mediaId)) || arr[0] || null;
    return { ok: true, found: !!hit, permalink: hit && typeof hit.permalink === "string" ? hit.permalink : null };
}
function permalinkOk(text) {
    try { const u = new URL(String(text)); return u.protocol === "https:" && !u.username && !u.password && (u.hostname === "www.instagram.com" || u.hostname === "instagram.com") && String(text).length <= 500; } catch (e) { return false; }
}

// ---- settling a request that is no longer in the list -----------------------------------------------------------
// state must still be 'waiting' or 'answering'. who = the person who pressed Accept (their name is kept when the lookup confirms it).
async function settleGone(env, deps, conn, row, ms, from) {
    let found = false, permalink = null, lookupFailed = false;
    const s = await searchPost(env, deps, conn, row.media_id, ms);
    if (s.ok) { found = s.found; permalink = s.permalink; } else { lookupFailed = true; await cbLog(env, ms, { connection_id: conn.id, invite_id: row.id, event: "lookup_failed", code: s.code || s.kind, detail: s.message || s.kind }); }
    const mine = from === "answering" && row.answer === "accept" && !!row.answered_by;
    const link = permalink && permalinkOk(permalink) ? permalink : null;
    if (found) {
        const up = await env.DB.prepare("UPDATE social_collab_invite SET state = 'accepted', answer = ?, answered_by = ?, answered_at = ?, permalink = COALESCE(?, permalink), error_code = NULL WHERE id = ? AND business_id = ? AND state = ?")
            .bind(mine ? "accept" : null, mine ? row.answered_by : null, cbIso(ms), link, row.id, CB_BIZ, from).run();
        if (cbChanges(up) === 1) { await cbLog(env, ms, { connection_id: conn.id, invite_id: row.id, actor: mine ? row.answered_by : null, event: mine ? "accepted_confirmed_by_lookup" : "accepted_in_instagram" }); }
        return "accepted";
    }
    const up = await env.DB.prepare("UPDATE social_collab_invite SET state = 'closed', answer = NULL, answered_by = NULL, answered_at = ?, error_code = ? WHERE id = ? AND business_id = ? AND state = ?")
        .bind(cbIso(ms), lookupFailed ? "lookup" : null, row.id, CB_BIZ, from).run();
    if (cbChanges(up) === 1) { await cbLog(env, ms, { connection_id: conn.id, invite_id: row.id, event: "closed", detail: lookupFailed ? "lookup failed, shown as no longer waiting" : "no longer listed and not found as accepted" }); }
    return "closed";
}

// After a complete good read: waiting requests that were not in it close or turn accepted; stuck answers are settled.
async function closeMissing(env, deps, conn, ms) {
    const gone = (await env.DB.prepare("SELECT * FROM social_collab_invite WHERE business_id = ? AND connection_id = ? AND state = 'waiting' AND last_seen_at < ? ORDER BY last_seen_at LIMIT ?").bind(CB_BIZ, conn.id, cbIso(ms), MAX_CLOSE_LOOKUPS).all()).results || [];
    for (const row of gone) { await settleGone(env, deps, conn, row, ms, "waiting"); }
    return gone.length;
}
async function settleStuck(env, deps, conn, ms, list) {
    const stuck = (await env.DB.prepare("SELECT * FROM social_collab_invite WHERE business_id = ? AND connection_id = ? AND state = 'answering' AND claimed_at < ? LIMIT ?").bind(CB_BIZ, conn.id, cbIso(ms - SETTLE_AFTER_MS), MAX_CLOSE_LOOKUPS).all()).results || [];
    if (!stuck.length) { return 0; }
    const r = list || await readList(env, deps, conn, ms, {});
    if (!r.ok || !r.complete) { return 0; }
    const listed = new Set(r.items.map((i) => i.media_id));
    for (const row of stuck) {
        if (listed.has(row.media_id)) {
            await env.DB.prepare("UPDATE social_collab_invite SET state = 'waiting', claimed_at = NULL, error_code = 'not_done' WHERE id = ? AND business_id = ? AND state = 'answering'").bind(row.id, CB_BIZ).run();
            await cbLog(env, ms, { connection_id: conn.id, invite_id: row.id, event: "answer_not_done", detail: "still listed after the answer was left unconfirmed" });
        } else { await settleGone(env, deps, conn, row, ms, "answering"); }
    }
    return stuck.length;
}

// ---- the picture or video: one HEAD request, only to a host the inbox already allows -------------------------------------
async function fillKinds(env, deps, conn, ms, ids) {
    for (const id of ids.slice(0, 5)) {
        try {
            const row = await env.DB.prepare("SELECT id, media_url FROM social_collab_invite WHERE id = ? AND business_id = ? AND media_kind IS NULL").bind(id, CB_BIZ).first();
            if (!row || !row.media_url || !attachmentHostOk(row.media_url)) { continue; }
            const ctl = new AbortController();
            const timer = setTimeout(() => ctl.abort(), HEAD_TIMEOUT_MS);
            let type = "";
            try {
                const res = await deps.fetch(row.media_url, { method: "HEAD", headers: {}, redirect: "manual", signal: ctl.signal });
                if (res && res.ok) { type = String((res.headers && res.headers.get && res.headers.get("content-type")) || "").split(";")[0].trim().toLowerCase(); }
            } catch (e) { type = ""; } finally { clearTimeout(timer); }
            const kind = type.startsWith("video/") ? "video" : type.startsWith("image/") ? "image" : null;
            if (kind) { await env.DB.prepare("UPDATE social_collab_invite SET media_kind = ? WHERE id = ? AND business_id = ?").bind(kind, id, CB_BIZ).run(); }
        } catch (e) { cbLogFail("media kind", e); }
    }
}

// ---- the phone alert ------------------------------------------------------------------------------------------------------
// Goes out at once, at any hour, to alice, rafa and developer, each in their own language (both for a person with none saved).
// No name, no caption.
export async function alertInvite(env, deps, conn, inviteId, ms) {
    if (!deps || !deps.push) { return false; }
    const claim = await env.DB.prepare("UPDATE social_collab_invite SET alerted_at = ? WHERE id = ? AND business_id = ? AND alerted_at IS NULL AND state = 'waiting'").bind(cbIso(ms), inviteId, CB_BIZ).run();
    if (cbChanges(claim) !== 1) { return false; }
    try {
        const staff = await staffRows(env);
        if (!staff.length) { await cbLog(env, ms, { connection_id: conn.id, invite_id: inviteId, event: "alert_nobody" }); return false; }
        const label = accountLabel(conn);
        await sendGrouped(env, deps, staff, (lang) => ({
            title: "Apex",
            body: lang === "pt" ? "Convite de colaboração: " + label : lang === "en" ? "Collab request: " + label : "Convite de colaboração / Collab request: " + label,
            url: "/social-inbox.html?collab=" + inviteId,
            tag: "apex-collab-" + inviteId
        }));
        await cbLog(env, ms, { connection_id: conn.id, invite_id: inviteId, event: "alert_sent" });
        return true;
    } catch (e) {
        await env.DB.prepare("UPDATE social_collab_invite SET alerted_at = NULL WHERE id = ? AND business_id = ? AND alerted_at = ?").bind(inviteId, CB_BIZ, cbIso(ms)).run();
        await cbLog(env, ms, { connection_id: conn.id, invite_id: inviteId, event: "alert_failed", detail: e && e.message });
        return false;
    }
}

// ---- one account: read, save, alert, settle ---------------------------------------------------------------------------------------
// o = { maxPages, timeoutMs, alert: bool }. The first good read of an account saves what is waiting and sends no alert.
async function checkOne(env, deps, conn, ms, o) {
    const opts = o || {};
    const before = await ensureCheck(env, conn, ms);
    const first = !before || Number(before.first_read_done) !== 1;
    const r = await readList(env, deps, conn, ms, { maxPages: opts.maxPages, timeoutMs: opts.timeoutMs });
    if (!r.ok) { return { read: r, fresh: [], first }; }
    const fresh = await saveList(env, conn, r.items, ms);
    if (first) {
        await env.DB.prepare("UPDATE social_collab_check SET first_read_done = 1 WHERE business_id = ? AND connection_id = ?").bind(CB_BIZ, conn.id).run();
        await cbLog(env, ms, { connection_id: conn.id, event: "first_read", code: r.items.length, detail: "saved with no alert" });
    }
    const alerted = [];
    if (!first && opts.alert !== false) { for (const id of fresh) { if (await alertInvite(env, deps, conn, id, ms)) { alerted.push(id); } } }
    if (r.complete) { await closeMissing(env, deps, conn, ms); }
    await settleStuck(env, deps, conn, ms, r);
    if (!opts.skipKinds) { await fillKinds(env, deps, conn, ms, fresh); }
    return { read: r, fresh, alerted, first };
}

// Every Instagram account of Apex. minGapMs: skip an account read more recently than that (a page open, the timer).
export async function checkAll(env, deps, ms, o) {
    const opts = o || {};
    const out = [];
    for (const conn of await igConnections(env)) {
        try {
            const row = await ensureCheck(env, conn, ms);
            if (opts.minGapMs && row && row.last_read_at && Date.parse(row.last_read_at) > ms - opts.minGapMs) { out.push({ id: conn.id, skipped: true }); continue; }
            const r = await checkOne(env, deps, conn, ms, { alert: true });
            out.push({ id: conn.id, ok: r.read.ok, kind: r.read.kind || null });
        } catch (e) { cbLogFail("check failed", e); out.push({ id: conn.id, ok: false, kind: "error" }); }
    }
    return out;
}

// The timer. Off with the inbox switch: it never runs unless SOCIAL_INBOX_ENABLED is "1". Own function, never inside inboxTick.
export async function collabTick(env, ms, deps) {
    if (!env || env.SOCIAL_INBOX_ENABLED !== "1") { return { off: true }; }
    if (!(await collabReady(env))) { return { not_ready: true }; }
    return { checked: await checkAll(env, deps, ms, { minGapMs: TIMER_GAP_MS }) };
}

// ---- the hook the inbox calls for an inbound Instagram message that holds only an "unsupported" attachment ----------------------------------
// Only Meta's list decides whether it is a collab request. One page, short timeout, so the alert is never late.
// Returns { handled: true } when the collab alert went out (the ordinary alert must then not be sent).
export async function onUnsupportedMessage(env, deps, ctx) {
    const conn = ctx && ctx.conn;
    if (!conn || conn.network !== "instagram" || conn.business_id !== CB_BIZ) { return { handled: false }; }
    if (!(await collabReady(env))) { return { handled: false }; }
    let r;
    try { r = await checkOne(env, deps, conn, ctx.ms, { maxPages: 1, timeoutMs: deps.collabHookTimeoutMs || HOOK_TIMEOUT_MS, skipKinds: true }); }
    catch (e) { cbLogFail("hook read failed", e); return { handled: false }; }
    if (!r.alerted || !r.alerted.length) { return { handled: false }; }
    // the alert has gone out; what follows changes nothing if it fails
    try { await tieAndFill(env, deps, conn, ctx, r.fresh); } catch (e) { cbLogFail("tie after alert", e); }
    return { handled: true };
}

// Ties a request to the conversation only when it is certain: the sender's username equals the post owner's.
async function tieAndFill(env, deps, conn, ctx, ids) {
    const rows = [];
    for (const id of ids) { const r = await env.DB.prepare("SELECT id, owner_username FROM social_collab_invite WHERE id = ? AND business_id = ?").bind(id, CB_BIZ).first(); if (r) { rows.push(r); } }
    if (rows.length === 1 && rows[0].owner_username && /^\d{1,40}$/.test(String(ctx.customer || ""))) {
        const pt = await metaPageToken(deps, env, conn, "inbox");
        if (pt.ok) {
            const prof = await metaGraph(deps, pt.pageToken, "GET", "/" + ctx.customer, { fields: "name,username" });
            const uname = prof.ok && prof.data && typeof prof.data.username === "string" ? prof.data.username : "";
            if (uname && uname.toLowerCase() === String(rows[0].owner_username).toLowerCase()) {
                const name = typeof prof.data.name === "string" ? prof.data.name.slice(0, 100) : null;
                await env.DB.prepare("UPDATE social_collab_invite SET conversation_id = ?, message_id = ? WHERE id = ? AND business_id = ? AND conversation_id IS NULL").bind(ctx.conversationId, ctx.messageId, rows[0].id, CB_BIZ).run();
                await env.DB.prepare("UPDATE social_inbox_conversation SET customer_name = COALESCE(customer_name, ?), customer_handle = COALESCE(customer_handle, ?) WHERE id = ? AND business_id = ?").bind(name, uname, ctx.conversationId, CB_BIZ).run();
                await cbLog(env, ctx.ms, { connection_id: conn.id, invite_id: rows[0].id, event: "tied" });
            } else { await cbLog(env, ctx.ms, { connection_id: conn.id, invite_id: rows[0].id, event: "not_tied", detail: prof.ok ? "username differs" : "profile lookup failed" }); }
        } else { await cbLog(env, ctx.ms, { connection_id: conn.id, event: "not_tied", detail: "no page token: " + pt.kind }); }
    }
    await fillKinds(env, deps, conn, ctx.ms, ids);
}

// ---- answering ----------------------------------------------------------------------------------------------------------------------------
const cbRefusal = (pt, en, status) => ({ pt, en, status });
const R_BUSY = cbRefusal("Este convite já está sendo respondido.", "This request is already being answered.", 409);
const R_CAP = cbRefusal("Limite de respostas de hoje atingido. Tente amanhã.", "Today's answer limit was reached. Try tomorrow.", 429);
const R_NOT_DONE = cbRefusal("O Instagram não confirmou. O convite continua esperando.", "Instagram did not confirm. The request is still waiting.", 502);
const R_UNCONFIRMED = cbRefusal("Não foi possível confirmar. Vamos conferir de novo em alguns minutos. Não aperte de novo.", "We could not confirm it. We will check again in a few minutes. Do not press again.", 502);
const R_NOCONN = cbRefusal("A conta não está disponível agora.", "The account is not available right now.", 409);

// Presses of one person on one request. accept is a real boolean. Idempotent: an answered request is returned as it is.
export async function answerInvite(env, deps, inviteId, accept, actor, ms) {
    const row = await env.DB.prepare("SELECT * FROM social_collab_invite WHERE id = ? AND business_id = ?").bind(inviteId, CB_BIZ).first();
    if (!row) { return { status: 404 }; }
    if (SETTLED.includes(row.state)) { return { status: 200, row, already: true }; }
    if (row.state === "answering") { return { refused: R_BUSY, row }; }
    const conn = await cbConn(env, row.connection_id);
    if (!validAccount(conn)) { return { refused: R_NOCONN, row }; }
    // one statement claims it: two people pressing at once can answer only once
    const claim = await env.DB.prepare("UPDATE social_collab_invite SET state = 'answering', answer = ?, answered_by = ?, claimed_at = ?, error_code = NULL WHERE id = ? AND business_id = ? AND state = 'waiting'")
        .bind(accept ? "accept" : "decline", actor, cbIso(ms), row.id, CB_BIZ).run();
    if (cbChanges(claim) !== 1) {
        const now = await env.DB.prepare("SELECT * FROM social_collab_invite WHERE id = ? AND business_id = ?").bind(row.id, CB_BIZ).first();
        return SETTLED.includes(now.state) ? { status: 200, row: now, already: true } : { refused: R_BUSY, row: now };
    }
    await cbLog(env, ms, { connection_id: conn.id, invite_id: row.id, actor, event: accept ? "claimed_accept" : "claimed_decline" });
    const release = async (code) => { await env.DB.prepare("UPDATE social_collab_invite SET state = 'waiting', answer = NULL, answered_by = NULL, claimed_at = NULL, error_code = ? WHERE id = ? AND business_id = ? AND state = 'answering'").bind(code, row.id, CB_BIZ).run(); };
    await ensureCheck(env, conn, ms);
    const cap = await env.DB.prepare("UPDATE social_collab_check SET answers = answers + 1 WHERE business_id = ? AND connection_id = ? AND answers < ?").bind(CB_BIZ, conn.id, COLLAB_ANSWER_CAP).run();
    if (cbChanges(cap) !== 1) { await release("cap"); await cbLog(env, ms, { connection_id: conn.id, invite_id: row.id, actor, event: "answer_cap", code: COLLAB_ANSWER_CAP }); return { refused: R_CAP, row: await cbReload(env, row.id) }; }
    const tok = await resolveToken(env, conn, "inbox", deps);
    if (!tok.ok) { await release(tok.kind); await cbLog(env, ms, { connection_id: conn.id, invite_id: row.id, actor, event: "answer_no_token", code: tok.kind }); return { refused: R_NOT_DONE, row: await cbReload(env, row.id) }; }
    // the one and only POST for this press
    const res = await metaGraph(deps, tok.token, "POST", "/" + conn.account_id + "/collaboration_invites", { media_id: row.media_id, accept: accept === true });
    if (res.ok && res.data && res.data.success === true) {
        let permalink = null;
        if (accept) {
            const s = await searchPost(env, deps, conn, row.media_id, ms).catch(() => ({ ok: false }));
            if (s.ok && s.permalink && permalinkOk(s.permalink)) { permalink = s.permalink; } else { await cbLog(env, ms, { connection_id: conn.id, invite_id: row.id, event: "permalink_not_found" }); }
        }
        await env.DB.prepare("UPDATE social_collab_invite SET state = ?, answered_at = ?, permalink = COALESCE(?, permalink), error_code = NULL WHERE id = ? AND business_id = ? AND state = 'answering'")
            .bind(accept ? "accepted" : "declined", cbIso(ms), permalink, row.id, CB_BIZ).run();
        await cbLog(env, ms, { connection_id: conn.id, invite_id: row.id, actor, event: accept ? "accepted" : "declined" });
        await auditAnswer(env, ms, actor, accept ? "collab_accept" : "collab_decline", row.conversation_id);
        return { status: 200, row: await cbReload(env, row.id) };
    }
    // Refused, a timeout, or no clear answer: never shown as done. Read the list again and settle from what Meta says.
    await cbLog(env, ms, { connection_id: conn.id, invite_id: row.id, actor, event: res.ok ? "answer_unclear" : "answer_refused", code: res.ok ? "no_success" : (res.code === null || res.code === undefined ? res.kind : res.code), detail: res.ok ? "answer had no success true" : res.message });
    const list = await readList(env, deps, conn, ms, { timeoutMs: HOOK_TIMEOUT_MS });
    if (list.ok && list.complete) {
        const listed = list.items.some((i) => i.media_id === row.media_id);
        if (listed) { await release("not_done"); return { refused: R_NOT_DONE, row: await cbReload(env, row.id) }; }
        await settleGone(env, deps, conn, Object.assign({}, row, { answer: accept ? "accept" : "decline", answered_by: actor }), ms, "answering");
        const after = await cbReload(env, row.id);
        if (after && SETTLED.includes(after.state)) { await auditAnswer(env, ms, actor, accept ? "collab_accept" : "collab_decline", row.conversation_id); }
        return { status: 200, row: after, confirmed_by_lookup: after && after.state === "accepted" };
    }
    // the list could not be read either: left in the middle, and settled the next time a read works
    return { refused: R_UNCONFIRMED, row: await cbReload(env, row.id) };
}
const cbReload = (env, id) => env.DB.prepare("SELECT * FROM social_collab_invite WHERE id = ? AND business_id = ?").bind(id, CB_BIZ).first();

// ---- what the browser may see ---------------------------------------------------------------------------------------------------------------------
const cbPerson = (email) => { const s = String(email || ""); const i = s.indexOf("@"); return i > 0 ? s.slice(0, i) : s; };
export function publicInvite(r, conn) {
    return {
        id: r.id, connection_id: r.connection_id, language: conn ? conn.language || null : null, handle: conn ? conn.handle || null : null,
        owner_username: r.owner_username || null, caption: r.caption || "",
        media_url: r.media_url && attachmentHostOk(r.media_url) ? r.media_url : null, media_kind: r.media_kind === "video" || r.media_kind === "image" ? r.media_kind : null,
        permalink: r.permalink && permalinkOk(r.permalink) ? r.permalink : null,
        state: r.state, answer: r.answer || null, answered_by: r.answered_by ? cbPerson(r.answered_by) : null, answered_at: r.answered_at || null,
        not_done: r.error_code === "not_done" || r.error_code === "cap", first_seen_at: r.first_seen_at, conversation_id: r.conversation_id || null, message_id: r.message_id || null
    };
}

async function listPayload(env, ms) {
    const conns = await igConnections(env);
    const byId = new Map(conns.map((c) => [c.id, c]));
    const rows = (await env.DB.prepare("SELECT * FROM social_collab_invite WHERE business_id = ? AND (state IN ('waiting', 'answering') OR answered_at >= ?) ORDER BY first_seen_at DESC LIMIT 100").bind(CB_BIZ, cbIso(ms - RECENT_MS)).all()).results || [];
    const checks = new Map(((await env.DB.prepare("SELECT * FROM social_collab_check WHERE business_id = ?").bind(CB_BIZ).all()).results || []).map((c) => [c.connection_id, c]));
    return {
        invites: rows.map((r) => publicInvite(r, byId.get(r.connection_id))),
        accounts: conns.map((c) => {
            const k = checks.get(c.id) || {};
            const today = k.day === cbDay(ms);
            return { id: c.id, language: c.language || null, handle: c.handle || null, last_ok_at: k.last_ok_at || null, last_read_at: k.last_read_at || null, last_error_code: k.last_error_code || null,
                failing: !!k.last_error_code, reads_capped: today && Number(k.reads) >= COLLAB_READ_CAP, answers_capped: today && Number(k.answers) >= COLLAB_ANSWER_CAP };
        })
    };
}

// What the conversation shows for a message that a request is tied to.
export async function collabForConversation(env, conversationId) {
    try {
        if (!(await collabReady(env))) { return []; }
        const rows = (await env.DB.prepare("SELECT * FROM social_collab_invite WHERE business_id = ? AND conversation_id = ? AND message_id IS NOT NULL").bind(CB_BIZ, conversationId).all()).results || [];
        const conns = new Map((await igConnections(env)).map((c) => [c.id, c]));
        return rows.map((r) => publicInvite(r, conns.get(r.connection_id)));
    } catch (e) { return []; }
}

// ---- the routes (staff only; the business is always apex) ---------------------------------------------------------------------------------------------
const cbBad = (deps) => deps.jsonErr2("Dados inválidos.", "Invalid data.", 400);
const cbNotReady = (deps) => deps.jsonErr2("Ainda não disponível.", "Not available yet.", 503, { available: false });

export async function handleBsSocialCollab(request, env, action, deps) {
    const user = await deps.authenticate(request, env);
    if (!user) { return deps.jsonErr("Unauthorized", 401); }
    if (!deps.bsIsStaff(user) || !STAFF_ROLES.includes(user.role)) { return deps.jsonErr("Forbidden", 403); }
    try {
        const actor = String(user.email || "").toLowerCase() || deps.actorName(user);
        if (action !== "list" && env.SOCIAL_LIMITER) {
            const r = await env.SOCIAL_LIMITER.limit({ key: CB_BIZ + ":collab:" + actor });
            if (!r.success) { return deps.jsonErr2("Muitas tentativas. Espere um pouco.", "Too many tries. Wait a moment.", 429); }
        }
        if (!(await inboxReady(env)) || !(await collabReady(env))) { return cbNotReady(deps); }
        const ms = cbNow(deps);
        if (action === "list") {
            // a request left in the middle is settled here too, because the timer is not always on
            try { for (const conn of await igConnections(env)) { await settleStuck(env, deps, conn, ms, null); } } catch (e) { cbLogFail("settle on list", e); }
            return deps.jsonOk(await listPayload(env, ms));
        }
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) { return cbBad(deps); }
        if (action === "check") {
            if (body.force !== undefined && typeof body.force !== "boolean") { return cbBad(deps); }
            await checkAll(env, deps, ms, body.force === true ? {} : { minGapMs: CHECK_GAP_MS });
            return deps.jsonOk(await listPayload(env, ms));
        }
        if (action === "answer") {
            if (typeof body.invite_id !== "string" || !CB_ID_RE.test(body.invite_id) || typeof body.accept !== "boolean") { return cbBad(deps); }
            const r = await answerInvite(env, deps, body.invite_id, body.accept, actor, ms);
            if (r.status === 404) { return deps.jsonErr("Not found", 404); }
            const conn = r.row ? await cbConn(env, r.row.connection_id) : null;
            if (r.refused) { return deps.jsonErr2(r.refused.pt, r.refused.en, r.refused.status, { invite: r.row ? publicInvite(r.row, conn) : null }); }
            return deps.jsonOk({ invite: publicInvite(r.row, conn), already: r.already === true, confirmed_by_lookup: r.confirmed_by_lookup === true });
        }
        return deps.jsonErr("Not found", 404);
    } catch (e) {
        console.error("handleBsSocialCollab " + action, scrub(e && e.message));
        return deps.jsonErr2("Não foi possível agora. Tente novamente.", "That did not work. Please try again.", 500);
    }
}
