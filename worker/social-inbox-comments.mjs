// Apex Social Inbox: comments, mentions and tags (Instagram and Facebook), the intake side.
// The staff routes are in social-inbox-comment-routes.mjs.
//
// Everything Meta sends here is untrusted text: ids are checked against strict patterns, text is capped, and
// nothing in a comment, caption or name is ever acted on. A person presses every button; no code here replies,
// hides, deletes or tags by itself. Comment text never goes into a phone alert, a log or an audit row.
// The comment tables are checked (commentsReady): before the migration is applied everything here is skipped and
// the direct message inbox keeps working as before.

import { metaGraph, metaPageToken, resolveToken, scrub } from "./social-meta.mjs";
import { cleanName, cleanHandle, personLabel } from "./social-inbox-people.mjs";
import { titleStart } from "./social-inbox-kinds.mjs";
import { SOCIAL_CLIENT_BUSINESSES } from "./social-business.mjs";
import { redesignReady, eraseRedesignForComments } from "./social-inbox-redesign-lib.mjs";

export const COMMENT_WRITE_CAP = 2000;          // rows a day for comments, mentions and tags (a default for Nicole to change)
export const COMMENT_MAX_TEXT = 4000;
export const CAPTION_START = 300;
export const POST_CAPTION_START = 80;
export const TAGS_POLL_GAP_MS = 3600000;        // at most once an hour per Instagram account
export const TAGS_MAX_REQUESTS = 2;             // outside requests per run
const CM_BIZ = "apex";
const CM_ID = /^\d{1,40}(?:_\d{1,40})?$/;
const CM_DIGITS = /^\d{1,40}$/;
const cmIso = (ms) => new Date(ms).toISOString();
const cmDay = (ms) => new Date(ms).toISOString().slice(0, 10);
function cmWritten(res) { const m = (res && res.meta) || {}; return Number(m.rows_written != null ? m.rows_written : m.changes) || 0; }
function cmChanges(res) { return Number(res && res.meta && res.meta.changes) || 0; }
function cmLogFail(what, e) { console.log("social inbox comments " + what + ": " + scrub(e && (e.message || e.name))); }
const cmIdText = (v) => (v === undefined || v === null ? "" : String(v));

// ---- ready check -----------------------------------------------------------------------------
const cmReadyCache = new WeakMap();
export async function commentsReady(env) {
    try {
        const hit = cmReadyCache.get(env.DB);
        if (hit && Date.now() - hit < 60000) { return true; }
        const res = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('social_inbox_comment', 'social_inbox_mention')").all();
        if (((res && res.results) || []).length < 2) { console.log("social inbox comments not ready: " + (((res && res.results) || []).length) + " of the 2 comment tables exist"); return false; }
        const cols = await env.DB.prepare("PRAGMA table_info(social_inbox_usage)").all();
        const have = new Set(((cols && cols.results) || []).map((r) => r.name));
        if (!have.has("comment_rows") || !have.has("comment_alerted")) { console.log("social inbox comments not ready: social_inbox_usage lacks comment_rows or comment_alerted"); return false; }
        cmReadyCache.set(env.DB, Date.now());
        return true;
    } catch (e) { cmLogFail("readiness check threw", e); return false; }
}

// ---- reading a webhook body (the changes part) ------------------------------------------------
// Returns items shaped like the direct message items: { object, entry_id, mid, item } where mid is a synthetic key:
//   c:<comment_id>              a comment (Instagram, or a Facebook Page post comment)
//   m:<media_id>:<comment_id>   an Instagram mention (comment_id is 0 for a caption mention)
//   x:<post_id>:<from_id>       a Facebook reaction on a Page post (the payload shape is UNVERIFIED: missing fields are tolerated)
export function collectChanges(body) {
    const items = [];
    if (!body || typeof body !== "object" || !["page", "instagram"].includes(body.object) || !Array.isArray(body.entry)) { return items; }
    for (const en of body.entry) {
        if (!en || !Array.isArray(en.changes)) { continue; }
        const entryId = cmIdText(en.id);
        if (!CM_DIGITS.test(entryId)) { continue; }
        for (const ch of en.changes) {
            const v = ch && ch.value;
            if (!v || typeof v !== "object" || typeof ch.field !== "string") { continue; }
            if (body.object === "instagram" && ch.field === "comments") {
                const cid = cmIdText(v.id), media = cmIdText(v.media && v.media.id), from = cmIdText(v.from && v.from.id);
                if (!CM_DIGITS.test(cid) || !CM_DIGITS.test(media) || !CM_DIGITS.test(from)) { continue; }
                const parent = cmIdText(v.parent_id);
                items.push({ object: body.object, entry_id: entryId, mid: "c:" + cid, item: { field: "comments", value: {
                    id: cid, media: { id: media }, from: { id: from, username: typeof v.from.username === "string" ? v.from.username.slice(0, 80) : "" },
                    text: typeof v.text === "string" ? v.text.slice(0, COMMENT_MAX_TEXT) : "", parent_id: CM_DIGITS.test(parent) ? parent : "" } } });
            } else if (body.object === "instagram" && ch.field === "mentions") {
                const media = cmIdText(v.media_id), cid = cmIdText(v.comment_id);
                if (!CM_DIGITS.test(media) || (cid && !CM_DIGITS.test(cid))) { continue; }
                items.push({ object: body.object, entry_id: entryId, mid: "m:" + media + ":" + (cid || "0"), item: { field: "mentions", value: { media_id: media, comment_id: cid } } });
            } else if (body.object === "page" && ch.field === "feed" && v.item === "comment" && (v.verb === undefined || v.verb === "add")) {
                const cid = cmIdText(v.comment_id), post = cmIdText(v.post_id), from = cmIdText(v.from && v.from.id);
                if (!CM_ID.test(cid) || !CM_ID.test(post) || !CM_DIGITS.test(from)) { continue; }
                const parent = cmIdText(v.parent_id);
                const when = Number(v.created_time);
                items.push({ object: body.object, entry_id: entryId, mid: "c:" + cid, item: { field: "feed", value: {
                    item: "comment", comment_id: cid, post_id: post, parent_id: CM_ID.test(parent) && parent !== post ? parent : "",
                    from: { id: from, name: typeof v.from.name === "string" ? v.from.name.slice(0, 120) : "" },
                    message: typeof v.message === "string" ? v.message.slice(0, COMMENT_MAX_TEXT) : "", created_time: Number.isFinite(when) ? when : 0 } } });
            } else if (body.object === "page" && ch.field === "feed" && v.item === "reaction" && (v.verb === undefined || v.verb === "add")) {
                const post = cmIdText(v.post_id), from = cmIdText(v.from && v.from.id);
                if (!CM_ID.test(post) || !CM_DIGITS.test(from)) { continue; }
                items.push({ object: body.object, entry_id: entryId, mid: "x:" + post + ":" + from, item: { field: "feed", value: {
                    item: "reaction", post_id: post, from: { id: from, name: typeof v.from.name === "string" ? v.from.name.slice(0, 120) : "" },
                    reaction_type: typeof v.reaction_type === "string" && /^[a-z_]{1,20}$/.test(v.reaction_type) ? v.reaction_type : "" } } });
            }
        }
    }
    return items;
}
export const isChangeMid = (mid) => /^[cmx]:/.test(String(mid || ""));

// ---- their own cap -----------------------------------------------------------------------------
export async function commentsUsedToday(env, ms, business) {
    const row = await env.DB.prepare("SELECT COALESCE(SUM(comment_rows), 0) n FROM social_inbox_usage WHERE day = ? AND business_id = ?").bind(cmDay(ms), business || CM_BIZ).first();
    return row ? Number(row.n) : 0;
}
export async function addCommentUsage(env, business, ms, n) {
    if (!n) { return; }
    await env.DB.prepare("INSERT INTO social_inbox_usage (business_id, day, rows_written, comment_rows) VALUES (?, ?, 0, ?) ON CONFLICT (business_id, day) DO UPDATE SET comment_rows = comment_rows + excluded.comment_rows")
        .bind(business, cmDay(ms), n).run();
}
export async function alertCommentCapOnce(env, deps, ms) {
    const day = cmDay(ms);
    await env.DB.prepare("INSERT OR IGNORE INTO social_inbox_usage (business_id, day, rows_written) VALUES (?, ?, 0)").bind(CM_BIZ, day).run();
    const seen = await env.DB.prepare("SELECT COALESCE(MAX(comment_alerted), 0) a FROM social_inbox_usage WHERE day = ? AND business_id = ?").bind(day, CM_BIZ).first();
    if (seen && Number(seen.a) === 1) { return; }
    await env.DB.prepare("UPDATE social_inbox_usage SET comment_alerted = 1 WHERE business_id = ? AND day = ?").bind(CM_BIZ, day).run();
    if (deps && deps.notify) { await deps.notify(env, "Apex social inbox: the daily comment cap (" + COMMENT_WRITE_CAP + " rows) was reached. New comments and mentions are NOT being saved until tomorrow. Direct messages are not affected."); }
}

// ---- the post a comment is on ---------------------------------------------------------------------
// An Apex made post is found first in sched_item by platform_post_id: its caption start is the title.
// Otherwise one fetch with the Page token, and only the caption start (80 characters) and the permalink are kept.
// A media already looked at is never fetched again. Never invents a post: unknown stays empty.
async function findPost(env, deps, conn, mediaId, tok) {
    if (!mediaId) { return { title: "", link: "", checked: false }; }
    try {
        const mine = await env.DB.prepare("SELECT caption, post_url FROM sched_item WHERE business_id = ? AND platform_post_id = ? LIMIT 1").bind(conn.business_id, mediaId).first();
        if (mine) { return { title: titleStart(mine.caption, 60), link: typeof mine.post_url === "string" && /^https:\/\//.test(mine.post_url) ? mine.post_url.slice(0, 500) : "", checked: true }; }
    } catch (e) { /* the scheduler tables may not exist: fall through to the one fetch */ }
    const known = await env.DB.prepare("SELECT post_title, post_link FROM social_inbox_comment WHERE business_id = ? AND media_id = ? AND post_checked_at IS NOT NULL LIMIT 1").bind(conn.business_id, mediaId).first();
    if (known) { return { title: known.post_title || "", link: known.post_link || "", checked: true }; }
    if (!tok || !tok.ok) { return { title: "", link: "", checked: false }; }
    const fields = conn.network === "instagram" ? "caption,permalink,media_type" : "message,permalink_url";
    const r = await metaGraph(deps, tok.pageToken, "GET", "/" + mediaId, { fields });
    if (!r.ok) { console.log("social comments: looking up the post a comment is on failed (" + scrub(r.kind) + ", HTTP " + r.status + ", Meta code " + r.code + "); the post title stays empty"); return { title: "", link: "", checked: false }; }
    const caption = conn.network === "instagram" ? r.data.caption : r.data.message;
    const link = conn.network === "instagram" ? r.data.permalink : r.data.permalink_url;
    return { title: titleStart(typeof caption === "string" ? caption : "", POST_CAPTION_START), link: typeof link === "string" && /^https:\/\//.test(link) ? link.slice(0, 500) : "", checked: true };
}

// ---- words for the phone alert -----------------------------------------------------------------------
// No comment, caption or message text: the post is named by its own caption start only when it is Apex's own post.
function quoteTitle(t) { return String(t || "").replace(/["\u201c\u201d]/g, "").trim(); }
export function commentPhrase(kind, title, lang) {
    const pt = lang === "pt", q = quoteTitle(title);
    if (kind === "comment") { return q ? (pt ? "comentou em \"" + q + "\"" : "commented on \"" + q + "\"") : (pt ? "comentou em uma publicação" : "commented on a post"); }
    if (kind === "reaction") { return pt ? "reagiu à sua publicação" : "reacted to your post"; }
    if (kind === "mention_caption") { return pt ? "mencionou você em uma publicação" : "mentioned you in a post"; }
    if (kind === "mention_comment") { return pt ? "mencionou você em um comentário" : "mentioned you in a comment"; }
    if (kind === "tag") { return pt ? "marcou você em uma publicação" : "tagged you in a post"; }
    return pt ? "interagiu com a sua conta" : "interacted with your account";
}
export function commentAlertBody(lang, who, kind, title, label) {
    const one = (l) => who + " " + commentPhrase(kind, title, l) + (l === "pt" ? " no " : " on ") + label + ".";
    if (lang === "pt") { return one("pt"); }
    if (lang === "en") { return one("en"); }
    return one("pt") + " / " + one("en");
}
async function sendCommentAlert(env, deps, lib, conn, who, kind, title, tabId) {
    if (!deps || !deps.push || !lib) { return; }
    if (!conn || conn.business_id !== CM_BIZ) { return; }   // a client's comments and mentions never ring an Apex phone
    const staff = await lib.staffRows(env);
    if (!staff.length) { return; }
    const label = lib.accountLabel(conn);
    await lib.sendGrouped(env, deps, staff, (lang) => ({ title: "Apex", body: commentAlertBody(lang, who, kind, title, label), url: "/social-inbox.html?tab=" + (kind.indexOf("mention") === 0 || kind === "tag" ? "mentions" : "comments") + "&k=" + tabId, tag: "apex-inbox-" + kind + "-" + tabId }));
}

// ---- who the author is ------------------------------------------------------------------------------
// The handle comes from the comment. The name is not on a comment: it is the name of a person who already messaged the
// account (same connection, same id), else (Facebook) the name Meta put on the comment, else only the handle is shown.
// UNVERIFIED: Meta's Business Asset User Profile Access lookup for people who comment was not read on its live page, so it is not used.
async function authorOf(env, conn, authorKey, handle, fbName) {
    let name = cleanName(fbName || ""), h = cleanHandle(handle || "");
    if (CM_DIGITS.test(String(authorKey || ""))) {
        const c = await env.DB.prepare("SELECT customer_name, customer_handle FROM social_inbox_conversation WHERE business_id = ? AND connection_id = ? AND customer_key = ?").bind(conn.business_id, conn.id, authorKey).first();
        if (c) { if (!name) { name = cleanName(c.customer_name || ""); } if (!h) { h = cleanHandle(c.customer_handle || ""); } }
    }
    return { name, handle: h };
}

// ---- processing one stored change event ----------------------------------------------------------------
// ev.raw is { object, entry_id, item: { field, value } }. Returns "processed" or "ignored"; throws to be retried.
// A new comment on an ARCHIVED thread (one commenter on one post) brings the thread back to the inbox, the same way a new message
// reopens a done conversation. The thread key is the oldest comment row of that person on that post. No row is written unless an
// archived mark exists. Before the redesign migration is applied this does nothing.
export async function reopenCommentThread(env, business, connectionId, authorKey, mediaId) {
    if (!(await redesignReady(env)) || !authorKey) { return; }
    await env.DB.prepare("UPDATE social_inbox_thread_state SET archived_at = NULL WHERE business_id = ? AND kind = 'comment' AND archived_at IS NOT NULL AND thread_key = (SELECT id FROM social_inbox_comment WHERE business_id = ? AND connection_id = ? AND author_key = ? AND COALESCE(media_id, '') = ? ORDER BY created_at, id LIMIT 1)").bind(business, business, connectionId, String(authorKey), mediaId || "").run();
}

export async function processChange(env, deps, ev, ms, count, lib) {
    if (!(await commentsReady(env))) { return "ignored"; }
    const parsed = JSON.parse(ev.raw);
    const field = parsed && parsed.item && parsed.item.field, v = parsed && parsed.item && parsed.item.value;
    if (!v || typeof v !== "object") { throw new Error("bad event"); }
    const conn = await env.DB.prepare("SELECT * FROM social_connection WHERE id = ? AND business_id = ?").bind(ev.connection_id, ev.business_id).first();
    if (!conn) { return "ignored"; }
    const own = (id) => String(id) === String(conn.account_id) || String(id) === String(conn.page_id);
    const business = conn.business_id;
    if (ev.mid.indexOf("c:") === 0) {
        const isIg = field === "comments";
        const commentId = isIg ? v.id : v.comment_id, media = isIg ? v.media && v.media.id : v.post_id;
        const authorKey = v.from && v.from.id;
        if (!commentId || own(authorKey)) { return "ignored"; }
        const text = (isIg ? v.text : v.message) || "";
        const created = !isIg && Number(v.created_time) > 0 ? cmIso(Number(v.created_time) * 1000) : cmIso(ms);
        const a = await authorOf(env, conn, authorKey, isIg ? v.from.username : "", isIg ? "" : v.from.name);
        const ins = await env.DB.prepare("INSERT INTO social_inbox_comment (id, business_id, connection_id, network, language, comment_id, media_id, parent_comment_id, author_key, author_name, author_handle, text, created_at, stored_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new') ON CONFLICT DO NOTHING")
            .bind(crypto.randomUUID(), business, conn.id, conn.network, conn.language || null, commentId, media || null, v.parent_id || null, authorKey, a.name || null, a.handle || null, text, created, cmIso(ms)).run();
        count(cmWritten(ins));
        if (cmChanges(ins) !== 1) { return "processed"; }
        const row = await env.DB.prepare("SELECT id FROM social_inbox_comment WHERE comment_id = ? AND business_id = ?").bind(commentId, business).first();
        try { await reopenCommentThread(env, business, conn.id, authorKey, media); } catch (e) { cmLogFail("reopen failed", e); }   // never lose the alert below
        let post = { title: "", link: "", checked: false };
        try {
            const tok = await metaPageToken(deps, env, conn, "inbox");
            post = await findPost(env, deps, conn, media, tok);
        } catch (e) { cmLogFail("post lookup failed", e); }
        if (post.checked && row) {
            count(cmWritten(await env.DB.prepare("UPDATE social_inbox_comment SET post_title = ?, post_link = ?, post_checked_at = ? WHERE id = ? AND business_id = ?").bind(post.title || null, post.link || null, cmIso(ms), row.id, business).run()));
        }
        try { await sendCommentAlert(env, deps, lib, conn, personLabel(a.name, a.handle, (conn.network === "instagram" ? "Instagram" : "Facebook") + " ..." + String(authorKey).slice(-4)), "comment", post.title, row ? row.id : ""); } catch (e) { cmLogFail("alert failed", e); }
        return "processed";
    }
    if (ev.mid.indexOf("x:") === 0) {
        const authorKey = v.from && v.from.id;
        if (!authorKey || own(authorKey)) { return "ignored"; }
        const a = await authorOf(env, conn, authorKey, "", v.from.name);
        const key = "r:" + v.post_id + ":" + authorKey;
        const ins = await env.DB.prepare("INSERT INTO social_inbox_comment (id, business_id, connection_id, network, language, comment_id, media_id, author_key, author_name, author_handle, text, created_at, stored_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new') ON CONFLICT DO NOTHING")
            .bind(crypto.randomUUID(), business, conn.id, conn.network, conn.language || null, key, v.post_id, authorKey, a.name || null, a.handle || null, "[reaction" + (v.reaction_type ? ":" + v.reaction_type : "") + "]", cmIso(ms), cmIso(ms)).run();
        count(cmWritten(ins));
        if (cmChanges(ins) !== 1) { return "processed"; }
        const row = await env.DB.prepare("SELECT id FROM social_inbox_comment WHERE comment_id = ? AND business_id = ?").bind(key, business).first();
        try { await reopenCommentThread(env, business, conn.id, authorKey, v.post_id); } catch (e) { cmLogFail("reopen failed", e); }
        try { await sendCommentAlert(env, deps, lib, conn, personLabel(a.name, a.handle, "Facebook ..." + String(authorKey).slice(-4)), "reaction", "", row ? row.id : ""); } catch (e) { cmLogFail("alert failed", e); }
        return "processed";
    }
    if (ev.mid.indexOf("m:") === 0) { return await processMention(env, deps, ev, conn, v, ms, count, lib); }
    return "ignored";
}

// A caption mention reads GET /{ig-id}?fields=mentioned_media.media_id({id}){...}; a comment mention reads mentioned_comment.comment_id({id}){...}.
async function processMention(env, deps, ev, conn, v, ms, count, lib) {
    if (conn.network !== "instagram" || !conn.account_id || !CM_DIGITS.test(String(conn.account_id))) { return "ignored"; }
    const media = cmIdText(v.media_id), cid = cmIdText(v.comment_id);
    if (!CM_DIGITS.test(media) || (cid && !CM_DIGITS.test(cid))) { return "ignored"; }
    const kind = cid ? "comment" : "caption";
    const have = await env.DB.prepare("SELECT id FROM social_inbox_mention WHERE business_id = ? AND connection_id = ? AND kind = ? AND media_id = ? AND comment_id = ?").bind(conn.business_id, conn.id, kind, media, cid).first();
    if (have) { return "processed"; }
    const tok = await metaPageToken(deps, env, conn, "inbox");
    if (!tok.ok) { throw new Error("no page token: " + scrub(tok.kind)); }
    const fields = cid ? "mentioned_comment.comment_id(" + cid + "){text,timestamp,username}" : "mentioned_media.media_id(" + media + "){caption,media_type,permalink,timestamp,username}";
    const r = await metaGraph(deps, tok.pageToken, "GET", "/" + conn.account_id, { fields });
    if (!r.ok) {
        // a private account sends no data: nothing is stored and nothing is retried
        if (r.kind === "not_found" || r.kind === "other") { return "ignored"; }
        throw new Error("mention read failed: " + scrub(r.kind));
    }
    const d = (cid ? r.data.mentioned_comment : r.data.mentioned_media) || null;
    if (!d || typeof d !== "object") { return "ignored"; }
    const handle = cleanHandle(d.username || "");
    const text = titleStart(cid ? d.text : d.caption, CAPTION_START);
    const permalink = typeof d.permalink === "string" && /^https:\/\//.test(d.permalink) ? d.permalink.slice(0, 500) : null;
    const ins = await env.DB.prepare("INSERT INTO social_inbox_mention (id, business_id, connection_id, kind, media_id, comment_id, author_handle, text, permalink, media_type, created_at, stored_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new') ON CONFLICT (business_id, connection_id, kind, media_id, comment_id) DO NOTHING")
        .bind(crypto.randomUUID(), conn.business_id, conn.id, kind, media, cid, handle || null, text || null, permalink, typeof d.media_type === "string" ? d.media_type.slice(0, 30) : null, cmIso(ms), cmIso(ms)).run();
    count(cmWritten(ins));
    if (cmChanges(ins) !== 1) { return "processed"; }
    const row = await env.DB.prepare("SELECT id FROM social_inbox_mention WHERE business_id = ? AND connection_id = ? AND kind = ? AND media_id = ? AND comment_id = ?").bind(conn.business_id, conn.id, kind, media, cid).first();
    try { await sendCommentAlert(env, deps, lib, conn, personLabel("", handle, "Instagram"), cid ? "mention_comment" : "mention_caption", "", row ? row.id : ""); } catch (e) { cmLogFail("alert failed", e); }
    return "processed";
}

// ---- tags: Meta sends no webhook, so one poll an hour per Instagram account ------------------------------------
// Off unless SOCIAL_INBOX_ENABLED is "1". Its own function, never inside inboxTick or the publish tick. Its own small
// request budget (at most 2 outside requests a run) and it never reads or spends the publish tick's budget. It also does
// nothing in a minute where the publish tick wrote a log row, so publishing is never starved.
export async function tagsTick(env, ms, deps, lib) {
    if (!env || env.SOCIAL_INBOX_ENABLED !== "1") { return { off: true }; }
    if (!(await commentsReady(env))) { return { not_ready: true }; }
    try {
        const busy = await env.DB.prepare("SELECT 1 x FROM sched_log WHERE at >= ? LIMIT 1").bind(cmIso(ms - 120000)).first();
        if (busy) { return { skipped: "publish tick busy" }; }
    } catch (e) { /* no scheduler tables: nothing to starve */ }
    // One business at a time, Apex first: each uses only its own Instagram connections and its own token; the request budget of a run is shared.
    let requests = 0, polled = 0, added = 0;
    for (const business of [CM_BIZ].concat(SOCIAL_CLIENT_BUSINESSES)) {
    const conns = (await env.DB.prepare("SELECT * FROM social_connection WHERE business_id = ? AND network = 'instagram' AND state = 'connected' ORDER BY id").bind(business).all()).results || [];
    for (const conn of conns) {
        if (requests >= TAGS_MAX_REQUESTS) { break; }
        if (!conn.account_id || !CM_DIGITS.test(String(conn.account_id))) { continue; }
        const mark = await env.DB.prepare("SELECT id, last_polled_at FROM social_inbox_mention WHERE business_id = ? AND connection_id = ? AND kind = 'tag' AND media_id = '__poll__'").bind(business, conn.id).first();
        if (mark && mark.last_polled_at && Date.parse(mark.last_polled_at) > ms - TAGS_POLL_GAP_MS) { continue; }
        // the marker is cmWritten BEFORE the call, so a crash cannot make the poll repeat every five minutes
        if (mark) { await env.DB.prepare("UPDATE social_inbox_mention SET last_polled_at = ? WHERE id = ? AND business_id = ?").bind(cmIso(ms), mark.id, business).run(); }
        else { await env.DB.prepare("INSERT OR IGNORE INTO social_inbox_mention (id, business_id, connection_id, kind, media_id, comment_id, created_at, stored_at, status, last_polled_at) VALUES (?, ?, ?, 'tag', '__poll__', '', ?, ?, 'ignored', ?)").bind(crypto.randomUUID(), business, conn.id, cmIso(ms), cmIso(ms), cmIso(ms)).run(); }
        let rows = 1;
        try {
            // one outside request per account: the connection's own inbox token, no Page token lookup (UNVERIFIED which token Meta wants)
            const tok = await resolveToken(env, conn, "inbox", deps);
            if (!tok.ok) { await addCommentUsage(env, business, ms, rows); continue; }
            requests++;
            const r = await metaGraph(deps, tok.token, "GET", "/" + conn.account_id + "/tags", { fields: "id,caption,media_type,permalink,timestamp,username", limit: 25 });
            polled++;
            if (r.ok && Array.isArray(r.data.data)) {
                for (const m of r.data.data.slice(0, 25)) {
                    if (!m || !CM_DIGITS.test(cmIdText(m.id))) { continue; }
                    const handle = cleanHandle(m.username || "");
                    const ins = await env.DB.prepare("INSERT INTO social_inbox_mention (id, business_id, connection_id, kind, media_id, comment_id, author_handle, text, permalink, media_type, created_at, stored_at, status) VALUES (?, ?, ?, 'tag', ?, '', ?, ?, ?, ?, ?, ?, 'new') ON CONFLICT (business_id, connection_id, kind, media_id, comment_id) DO NOTHING")
                        .bind(crypto.randomUUID(), business, conn.id, cmIdText(m.id), handle || null, titleStart(m.caption, CAPTION_START) || null, typeof m.permalink === "string" && /^https:\/\//.test(m.permalink) ? m.permalink.slice(0, 500) : null, typeof m.media_type === "string" ? m.media_type.slice(0, 30) : null, cmIso(ms), cmIso(ms)).run();
                    rows += cmWritten(ins);
                    if (cmChanges(ins) === 1) {
                        added++;
                        const row = await env.DB.prepare("SELECT id FROM social_inbox_mention WHERE business_id = ? AND connection_id = ? AND kind = 'tag' AND media_id = ?").bind(business, conn.id, cmIdText(m.id)).first();
                        try { await sendCommentAlert(env, deps, lib, conn, personLabel("", handle, "Instagram"), "tag", "", row ? row.id : ""); } catch (e) { cmLogFail("alert failed", e); }
                    }
                }
            }
        } catch (e) { cmLogFail("tags poll failed", e); }
        try { await addCommentUsage(env, business, ms, rows); } catch (e) { cmLogFail("usage not counted", e); }
    }
    }
    return { polled, added, requests };
}

// ---- deleting data ------------------------------------------------------------------------------------------
export async function deleteCommentsOfConnection(env, businessId, connectionId) {
    if (!(await commentsReady(env))) { return { comments: 0, mentions: 0 }; }
    const cids = ((await env.DB.prepare("SELECT id FROM social_inbox_comment WHERE business_id = ? AND connection_id = ?").bind(businessId, connectionId).all()).results || []).map((r) => r.id);
    const mids = ((await env.DB.prepare("SELECT id FROM social_inbox_mention WHERE business_id = ? AND connection_id = ?").bind(businessId, connectionId).all()).results || []).map((r) => r.id);
    await eraseRedesignForComments(env, businessId, cids, mids);
    await env.DB.batch([
        env.DB.prepare("DELETE FROM social_inbox_event WHERE business_id = ? AND connection_id = ? AND (mid LIKE 'c:%' OR mid LIKE 'm:%' OR mid LIKE 'x:%')").bind(businessId, connectionId),
        env.DB.prepare("DELETE FROM social_inbox_comment WHERE business_id = ? AND connection_id = ?").bind(businessId, connectionId),
        env.DB.prepare("DELETE FROM social_inbox_mention WHERE business_id = ? AND connection_id = ?").bind(businessId, connectionId)
    ]);
    return { comments: 1, mentions: 1 };
}

// The ids of the comment rows and mention rows a delete is about to remove (the redesign's translations and thread marks go with them).
const commentRowIdsOf = async (env, businessId, authorCond, binds) => ((await env.DB.prepare("SELECT id FROM social_inbox_comment WHERE business_id = ? AND " + authorCond).bind(...binds).all()).results || []).map((r) => r.id);
const mentionRowIdsOf = async (env, businessId, authorCond, binds) => ((await env.DB.prepare("SELECT id FROM social_inbox_mention WHERE business_id = ? AND " + authorCond + " AND media_id <> '__poll__'").bind(...binds).all()).results || []).map((r) => r.id);

// One person's comments, mentions and their raw events, by the author id (and the handle when one is given).
// Returns counts. Writes no personal data anywhere.
export async function deleteCommentsByAuthor(env, businessId, authorKey, handle) {
    if (!(await commentsReady(env))) { return { comments: 0, mentions: 0 }; }
    const h = cleanHandle(handle || "").toLowerCase();
    const key = CM_DIGITS.test(String(authorKey || "")) ? String(authorKey) : "";
    if (!key && !h) { return { comments: 0, mentions: 0 }; }
    const authorCond = "(" + [key ? "author_key = ?" : null, h ? "LOWER(author_handle) = ?" : null].filter(Boolean).join(" OR ") + ")";
    const where = () => "business_id = ? AND " + authorCond;
    const binds = [businessId].concat(key ? [key] : [], h ? [h] : []);
    const cs = (await env.DB.prepare("SELECT comment_id, media_id FROM social_inbox_comment WHERE " + where() ).bind(...binds).all()).results || [];
    const ms = (await env.DB.prepare("SELECT media_id, comment_id FROM social_inbox_mention WHERE " + where() + " AND media_id <> '__poll__'").bind(...binds).all()).results || [];
    await eraseRedesignForComments(env, businessId, await commentRowIdsOf(env, businessId, authorCond, binds), await mentionRowIdsOf(env, businessId, authorCond, binds));
    const stmts = [];
    for (const c of cs) {
        stmts.push(env.DB.prepare("DELETE FROM social_inbox_event WHERE business_id = ? AND mid IN (?, ?)").bind(businessId, "c:" + c.comment_id, "x:" + String(c.comment_id).replace(/^r:/, "")));
    }
    for (const m of ms) { stmts.push(env.DB.prepare("DELETE FROM social_inbox_event WHERE business_id = ? AND mid = ?").bind(businessId, "m:" + m.media_id + ":" + (m.comment_id || "0"))); }
    for (let i = 0; i < stmts.length; i += 40) { await env.DB.batch(stmts.slice(i, i + 40)); }
    await env.DB.batch([
        env.DB.prepare("DELETE FROM social_inbox_comment WHERE " + where()).bind(...binds),
        env.DB.prepare("DELETE FROM social_inbox_mention WHERE " + where() + " AND media_id <> '__poll__'").bind(...binds)
    ]);
    return { comments: cs.length, mentions: ms.length };
}
