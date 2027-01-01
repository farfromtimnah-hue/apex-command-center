// Apex Social Inbox, Phase 1 (admin, Apex only): the webhook, the saving of messages,
// replies sent by a person, attachments, phone alerts, the polling tick and data deletion.
//
// Imports the shared Meta layer (social-meta.mjs) and never edits it. Pure functions with
// injected dependencies: deps = { fetch, open, notify, push, collab?, now?, attachmentTimeoutMs? }.
// deps.collab (optional) is the collab request hook from social-collab.mjs. This file never imports that one.
// Walls: every query carries business_id. Message text from customers is DATA: it is stored
// and shown as plain text and nothing here ever acts on it. A reply is only ever sent because
// a person pressed Send (or Retry); no code in this file writes or sends one by itself.
// Tokens go to Meta in a header only and are never logged: logs pass through scrub().

import { resolveToken, metaGraph, metaPageToken, subscribePage, stateForKind, verifySignature, columnsReady, scrub } from "./social-meta.mjs";
import { lookupProfile, writeProfile, personLabel, idLabel, MAX_INBOUND_FOR_LOOKUP } from "./social-inbox-people.mjs";
import { collectChanges, isChangeMid, commentsReady, commentsUsedToday, addCommentUsage, alertCommentCapOnce, COMMENT_WRITE_CAP, processChange, deleteCommentsOfConnection, deleteCommentsByAuthor } from "./social-inbox-comments.mjs";
import { describeItem, markerOf, pushBody, hostOf, titleStart, emojiOf } from "./social-inbox-kinds.mjs";
import { eraseSocialBusiness } from "./social-erase.mjs";
import { eraseRedesignForConversations, redesignReady } from "./social-inbox-redesign-lib.mjs";
import { APEX_OWN_ACCOUNT_IDS } from "./social-connect.mjs";

// Cached translations of one message (the words changed, so the old translation is wrong). Does nothing before the migration.
async function dropTranslations(env, business, messageId) {
    if (!(await redesignReady(env))) { return; }
    await env.DB.prepare("DELETE FROM social_inbox_translation WHERE business_id = ? AND message_ref = ?").bind(business, messageId).run();
}
import { SOCIAL_CLIENT_BUSINESSES, CLIENT_INBOX_WRITE_CAP, CLIENT_COMMENT_WRITE_CAP } from "./social-business.mjs";

export const SOCIAL_INBOX_WRITE_CAP = 5000;      // rows a day, counted apart from social_stats' cap
export const INBOX_BUSINESS = "apex";
const SENDER_CAP_PER_HOUR = 30;
const REPLY_CAP_HOUR = 30;
const REPLY_CAP_DAY = 300;
const MAX_TEXT = 4000;
const PREVIEW_CHARS = 100;
const REPLY_MAX_CHARS = 900;
const REPLY_MAX_BYTES = 1000;
const MAX_BODY_BYTES = 1000000;
const INLINE_EVENTS = 25;
const MAX_ATTEMPTS = 5;
const WINDOW_MS = 24 * 3600000;
const RAW_KEEP_MS = 30 * 24 * 3600000;
const STALE_WEBHOOK_MS = 2 * 24 * 3600000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_ATTACH = 10;
const DOWNLOAD_LIMIT = 5;
const DEFAULT_ATTACH_TIMEOUT = 10000;
export const STAFF_ROLES = ["alice", "rafa", "developer"];
const ALLOWED_FILE_TYPES = ["image/png", "image/jpeg", "audio/aac", "audio/mp4", "audio/x-m4a", "audio/wav", "video/mp4", "video/webm", "video/quicktime", "application/pdf"];
const DOWNLOAD_KINDS = ["image", "audio", "video", "file"];
const ORIGIN = "https://apex-api.farfromtimnah.workers.dev";
const NA_EN = "Not available yet.";
export const UNSUPPORTED_MARK = "[unsupported]";   // stored as the preview; the page writes the words in both languages

// ---- small helpers -----------------------------------------------------------------
const iso = (ms) => new Date(ms).toISOString();
const nowOf = (deps) => (deps && typeof deps.now === "function" ? deps.now() : Date.now());
const usageDay = (ms) => new Date(ms).toISOString().slice(0, 10);
function written(res) {
    if (Array.isArray(res)) { return res.reduce((a, r) => a + written(r), 0); }
    const m = (res && res.meta) || {};
    return Number(m.rows_written != null ? m.rows_written : m.changes) || 0;
}
function changes(res) { return Number(res && res.meta && res.meta.changes) || 0; }
function plain(text, status) {
    return new Response(text, { status: status || 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
function safeEqual(a, b) {
    const x = String(a === null || a === undefined ? "" : a), y = String(b === null || b === undefined ? "" : b);
    let diff = x.length ^ y.length;
    const n = Math.max(x.length, y.length);
    for (let i = 0; i < n; i++) { diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0); }
    return diff === 0;
}
function logFail(what, e) { console.log("social inbox " + what + ": " + scrub(e && (e.message || e.name))); }
function oneLine(text) { return String(text || "").replace(/\s+/g, " ").trim(); }
function networkName(n) { return n === "instagram" ? "Instagram" : "Facebook"; }
export function accountLabel(conn) { return networkName(conn.network) + (conn.language === "pt" || conn.language === "en" ? " " + conn.language.toUpperCase() : ""); }

// ---- ready check -------------------------------------------------------------------
const TABLES = ["social_inbox_event", "social_inbox_conversation", "social_inbox_message", "social_inbox_draft", "social_inbox_audit", "social_inbox_usage", "social_inbox_deletion"];
const readyCache = new WeakMap();
export async function inboxReady(env) {
    try {
        const hit = readyCache.get(env.DB);
        if (hit && Date.now() - hit < 60000) { return true; }
        const res = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'social_inbox_%'").all();
        const have = new Set(((res && res.results) || []).map((r) => r.name));
        if (!TABLES.every((x) => have.has(x))) { console.log("social inbox not ready: " + TABLES.filter((x) => have.has(x)).length + " of the " + TABLES.length + " inbox tables exist"); return false; }
        if (!(await columnsReady(env.DB))) { console.log("social inbox not ready: social_connection is missing some of the new columns"); return false; }
        readyCache.set(env.DB, Date.now());
        return true;
    } catch (e) { logFail("readiness check threw", e); return false; }
}

// ---- reading a webhook body ---------------------------------------------------------
// Numbers of 15 digits or more are quoted so they are never rounded. Unlike a plain regex
// this skips what is inside a JSON string, so a customer's text can never break the parse.
export function parseWebhookBody(text) {
    let out = "", i = 0;
    const n = text.length;
    while (i < n) {
        const ch = text[i];
        if (ch === '"') {
            let j = i + 1;
            while (j < n && text[j] !== '"') { j += text[j] === "\\" ? 2 : 1; }
            out += text.slice(i, j + 1); i = j + 1; continue;
        }
        if (ch === "-" || (ch >= "0" && ch <= "9")) {
            let j = i;
            while (j < n && /[0-9eE+.\-]/.test(text[j])) { j++; }
            const tok = text.slice(i, j);
            out += /^\d{15,}$/.test(tok) ? '"' + tok + '"' : tok; i = j; continue;
        }
        out += ch; i++;
    }
    return JSON.parse(out);
}

function idText(v) { return v === undefined || v === null ? "" : String(v); }

// A reaction to a message, a read receipt or an edit (they arrive only when Nicole has subscribed the field; none is subscribed by code).
// Shapes are UNVERIFIED: every field is optional and nothing inside is acted on. Keys: rx:<mid>:<sender>, rd:<mid>, ed:<mid>:<n>.
const SAFE_MID = /^[A-Za-z0-9_\-=+\/.:]{1,200}$/;
function extraItem(it, from, to) {
    const ts = Number(it.timestamp);
    const base = { sender: { id: from }, recipient: { id: to }, timestamp: Number.isFinite(ts) ? ts : 0 };
    const r = it.reaction;
    if (r && typeof r === "object" && typeof r.mid === "string" && SAFE_MID.test(r.mid) && (r.action === undefined || r.action === "react")) {
        const emoji = typeof r.emoji === "string" ? emojiOf(r.emoji) : "";
        const kind = typeof r.reaction === "string" && /^[a-z_]{1,20}$/.test(r.reaction) ? r.reaction : "";
        return { mid: "rx:" + r.mid + ":" + from, item: Object.assign(base, { reaction: { mid: r.mid, action: "react", emoji, reaction: kind } }) };
    }
    const rd = it.read;
    if (rd && typeof rd === "object" && typeof rd.mid === "string" && SAFE_MID.test(rd.mid)) { return { mid: "rd:" + rd.mid, item: Object.assign(base, { read: { mid: rd.mid } }) }; }
    const ed = it.message_edit;
    if (ed && typeof ed === "object" && typeof ed.mid === "string" && SAFE_MID.test(ed.mid)) {
        const n = Number(ed.num_edit);
        return { mid: "ed:" + ed.mid + ":" + (Number.isFinite(n) ? n : 1), item: Object.assign(base, { message_edit: { mid: ed.mid, text: typeof ed.text === "string" ? ed.text.slice(0, MAX_TEXT) : null, num_edit: Number.isFinite(n) ? n : 1 } }) };
    }
    return null;
}

function collectItems(body) {
    const items = [];
    if (!body || typeof body !== "object" || !["page", "instagram"].includes(body.object) || !Array.isArray(body.entry)) { return items; }
    for (const en of body.entry) {
        if (!en || !Array.isArray(en.messaging)) { continue; }
        const entryId = idText(en.id);
        if (!/^\d{1,40}$/.test(entryId)) { continue; }
        for (const it of en.messaging) {
            const from = idText(it && it.sender && it.sender.id), to = idText(it && it.recipient && it.recipient.id);
            if (!/^\d{1,40}$/.test(from) || !/^\d{1,40}$/.test(to)) { continue; }
            const extra = extraItem(it, from, to);
            if (extra) { items.push({ object: body.object, entry_id: entryId, mid: extra.mid, item: extra.item }); continue; }
            const m = it && it.message;
            if (!m || typeof m !== "object" || typeof m.mid !== "string" || !m.mid || m.mid.length > 300) { continue; }
            items.push({ object: body.object, entry_id: entryId, mid: m.mid, item: it });
        }
    }
    return items;
}

// GUARD WINDOW (filming commit, revert after filming). Apex's own Page and Instagram account can be held by a client business too.
// The same Meta event then reaches both doors with the same message id, and a message id is UNIQUE across all businesses. The admin
// door stores the plain id exactly as before. The client door (clientOnly) stores its OWN copy of a direct message under the id plus
// this suffix, for Apex's own four ids only, so it can never shadow the admin copy and is never dropped because of it. Only a new
// customer message is copied with the suffix; a comment and a mention are copied under their real ids (ids are unique per business);
// an echo, a reaction, a read receipt, an edit and a Page reaction are not copied.
export const CLIENT_COPY_SUFFIX = ":cl";
export const stripCopySuffix = (mid) => (typeof mid === "string" && mid.endsWith(CLIENT_COPY_SUFFIX) ? mid.slice(0, -CLIENT_COPY_SUFFIX.length) : mid);
// A client business that holds one of Apex's four ids stores its OWN sent message under the copy id too, so Apex's echo of it (plain id) is never shadowed.
function ownCopyMid(conn, mid) { return mid && conn && conn.business_id !== INBOX_BUSINESS && (APEX_OWN_ACCOUNT_IDS.includes(String(conn.account_id)) || APEX_OWN_ACCOUNT_IDS.includes(String(conn.page_id))) ? mid + CLIENT_COPY_SUFFIX : mid; }
function clientCopyOf(it) {
    // A comment (c:) and a mention (m:) are stored for the client under their REAL ids: the ids are unique per business, so no suffix.
    if (/^[cm]:/.test(it.mid)) { return it; }
    if (/^(x|rx|rd|ed):/.test(it.mid)) { return null; }
    const msg = it.item && it.item.message;
    if (!msg || typeof msg !== "object" || msg.is_echo === true) { return null; }
    const mid = msg.mid + CLIENT_COPY_SUFFIX;
    return Object.assign({}, it, { mid, item: Object.assign({}, it.item, { message: Object.assign({}, msg, { mid }) }) });
}

// ---- webhook: GET (Meta's check) ------------------------------------------------------
export async function inboxWebhookGet(request, env) {
    const mine = String((env && env.SOCIAL_META_WEBHOOK_VERIFY_TOKEN) || "").trim();
    if (!mine) { console.log("social inbox webhook handshake: refused 503, SOCIAL_META_WEBHOOK_VERIFY_TOKEN is not set"); return plain(NA_EN, 503); }
    const q = new URL(request.url).searchParams;
    if (q.get("hub.mode") === "subscribe" && safeEqual(q.get("hub.verify_token") || "", mine)) {
        return plain(String(q.get("hub.challenge") || "").slice(0, 200), 200);
    }
    console.log("social inbox webhook handshake: refused 403, hub.mode " + (q.get("hub.mode") === "subscribe" ? "subscribe" : "not subscribe") + ", verify phrase " + (q.get("hub.verify_token") ? "did not match" : "missing"));
    return plain("Forbidden", 403);
}

// ---- usage and the daily cap -----------------------------------------------------------
// Each business has its own count and its own cap: a client's flood never uses Apex's budget, and Apex's never a client's.
async function usedToday(env, ms, business) {
    const row = await env.DB.prepare("SELECT COALESCE(SUM(rows_written), 0) n FROM social_inbox_usage WHERE day = ? AND business_id = ?").bind(usageDay(ms), business || INBOX_BUSINESS).first();
    return row ? Number(row.n) : 0;
}
const inboxCapOf = (business) => (business === INBOX_BUSINESS ? SOCIAL_INBOX_WRITE_CAP : CLIENT_INBOX_WRITE_CAP);
const commentCapOf = (business) => (business === INBOX_BUSINESS ? COMMENT_WRITE_CAP : CLIENT_COMMENT_WRITE_CAP);
export async function addInboxUsage(env, business, ms, n) { return addUsage(env, business, ms, n); }
async function addUsage(env, business, ms, n) {
    if (!n) { return; }
    await env.DB.prepare("INSERT INTO social_inbox_usage (business_id, day, rows_written) VALUES (?, ?, ?) ON CONFLICT (business_id, day) DO UPDATE SET rows_written = rows_written + excluded.rows_written")
        .bind(business, usageDay(ms), n).run();
}
async function alertCapOnce(env, deps, ms) {
    const day = usageDay(ms);
    await env.DB.prepare("INSERT OR IGNORE INTO social_inbox_usage (business_id, day, rows_written) VALUES (?, ?, 0)").bind(INBOX_BUSINESS, day).run();
    const seen = await env.DB.prepare("SELECT COALESCE(MAX(alerted), 0) a FROM social_inbox_usage WHERE day = ? AND business_id = ?").bind(day, INBOX_BUSINESS).first();
    if (seen && Number(seen.a) === 1) { return; }
    await env.DB.prepare("UPDATE social_inbox_usage SET alerted = 1 WHERE business_id = ? AND day = ?").bind(INBOX_BUSINESS, day).run();
    if (deps && deps.notify) { await deps.notify(env, "Apex social inbox: the daily write cap (" + SOCIAL_INBOX_WRITE_CAP + " rows) was reached. New messages are NOT being saved until tomorrow."); }
}

// ---- webhook: POST -----------------------------------------------------------------------
export async function inboxWebhookPost(request, env, ctx, deps) {
    const secret = String((env && env.SOCIAL_META_APP_SECRET) || "").trim();
    if (!secret) { console.log("social inbox webhook: refused 503, SOCIAL_META_APP_SECRET is not set"); return plain(NA_EN, 503); }
    const raw = new Uint8Array(await request.arrayBuffer());
    if (raw.length > MAX_BODY_BYTES) { console.log("social inbox webhook: refused 413, body " + raw.length + " bytes is over " + MAX_BODY_BYTES); return plain("Too large", 413); }
    if (!(await verifySignature(raw, request.headers.get("X-Hub-Signature-256") || "", secret))) { console.log("social inbox webhook: refused 401, the signature did not match (header " + (request.headers.get("X-Hub-Signature-256") ? "present" : "missing") + ", body " + raw.length + " bytes)"); return plain("Bad signature", 401); }
    return await inboxIngest(env, ctx, deps, raw, null);
}

// Everything after the signature check: read the events, find each one's business by the connection's own account id, store,
// process. The admin door (above, Apex Social secret) calls it with no options, exactly as before. The Lead Sync Page callback
// (worker/index.js, the dispatcher) calls it with { clientOnly: true } after ITS OWN signature check with the client app's secret:
// then only a CLIENT business's connection can receive an event (Apex's own business never comes in through that door) and an
// event that matches no client connection is dropped, not stored (so it can never shadow the same message id at the admin door).
export async function inboxIngest(env, ctx, deps, raw, opts) {
    const clientOnly = !!(opts && opts.clientOnly);
    if (raw.length > MAX_BODY_BYTES) { console.log("social inbox ingest: refused 413, body " + raw.length + " bytes"); return plain("Too large", 413); }
    // Through the Lead Sync door a missing inbox table is not a reason for Meta to resend (and, in time, switch the callback off):
    // the lead half of the same delivery is answered on its own. Through the admin door it stays 503, as before.
    if (!(await inboxReady(env))) { if (clientOnly) { logFail("client events dropped: the inbox tables are not ready", null); return plain("EVENT_RECEIVED", 200); } console.log("social inbox ingest: refused 503, the inbox tables are not ready"); return plain(NA_EN, 503); }
    let body;
    try { body = parseWebhookBody(new TextDecoder().decode(raw)); } catch (e) { logFail("refused 400, the webhook body could not be read (" + raw.length + " bytes)", e); return plain("Bad request", 400); }
    const dmItems = collectItems(body);
    const changeItems = collectChanges(body);
    if (!dmItems.length && !changeItems.length) { console.log("social inbox ingest: the delivery held 0 usable message items and 0 usable change items (" + raw.length + " bytes); answered 200, nothing stored"); return plain("EVENT_RECEIVED", 200); }
    const ms = nowOf(deps);
    try {
        // Two caps, two counters: a flood of comments never stops direct messages and a flood of messages never stops comments.
        // Both are counted per business (checked below, once the event's connection is known).
        const items = dmItems;
        let changes_ = changeItems;
        if (changes_.length && !(await commentsReady(env))) { console.log("social inbox ingest: " + changes_.length + " comment change items dropped, the comment tables are not ready"); changes_ = []; }
        if (!items.length && !changes_.length) { console.log("social inbox ingest: nothing left to store after the readiness check"); return plain("EVENT_RECEIVED", 200); }
        // The only way an event finds a business: the connection's own account id.
        const ids = Array.from(new Set(items.concat(changes_).map((x) => x.entry_id))).slice(0, 100);
        const mark = ids.map(() => "?").join(",");
        const found = (await env.DB.prepare("SELECT id, business_id, network, language, account_id, page_id FROM social_connection WHERE network IN ('facebook','instagram') AND (account_id IN (" + mark + ") OR page_id IN (" + mark + "))").bind(...ids, ...ids).all()).results || [];
        const conns = clientOnly ? found.filter((c) => c.business_id !== INBOX_BUSINESS) : found;
        const pick = (it) => {
            const net = it.object === "instagram" ? "instagram" : "facebook";
            const own = conns.filter((c) => c.network === net && String(c.account_id) === it.entry_id);
            if (own.length) { return own.sort((a, b) => String(a.business_id).localeCompare(String(b.business_id)))[0]; }
            const viaPage = conns.filter((c) => net === "instagram" && c.network === "instagram" && String(c.page_id) === it.entry_id);
            return viaPage.sort((a, b) => String(a.business_id).localeCompare(String(b.business_id)))[0] || null;
        };
        // The cap of the business that owns the event (an event with no known connection counts for Apex, as before).
        // Only Apex's own cap ever raises an alert: a client business never sends anything to Apex staff.
        const capSeen = new Map();
        const overCap = async (business, change) => {
            const key = (change ? "c|" : "d|") + business;
            if (!capSeen.has(key)) {
                const hit = change ? (await commentsUsedToday(env, ms, business)) >= commentCapOf(business) : (await usedToday(env, ms, business)) >= inboxCapOf(business);
                if (hit && business === INBOX_BUSINESS) { await (change ? alertCommentCapOnce(env, deps, ms) : alertCapOnce(env, deps, ms)); }
                capSeen.set(key, hit);
            }
            return capSeen.get(key);
        };
        const dmStmts = [], cmStmts = [], matched = [], touchedDm = new Set(), touchedCm = new Set();
        let unmatchedDropped = 0, capDropped = 0, ownCopyDropped = 0;
        for (const item0 of items.concat(changes_)) {
            let it = item0;
            const c = pick(it);
            if (clientOnly && !c) { unmatchedDropped++; continue; }
            if (clientOnly && APEX_OWN_ACCOUNT_IDS.includes(it.entry_id)) { it = clientCopyOf(it); if (!it) { ownCopyDropped++; continue; } }
            const change = isChangeMid(it.mid);
            const owner = c ? c.business_id : INBOX_BUSINESS;
            if (await overCap(owner, change)) { capDropped++; continue; }
            if (c) { (change ? touchedCm : touchedDm).add(c.id); matched.push({ mid: it.mid, business: c.business_id }); }
            (change ? cmStmts : dmStmts).push({ owner, stmt: env.DB.prepare("INSERT INTO social_inbox_event (id, business_id, connection_id, mid, object, raw, status, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET duplicates = duplicates + 1")
                .bind(crypto.randomUUID(), c ? c.business_id : null, c ? c.id : null, it.mid, it.object, c ? JSON.stringify({ object: it.object, entry_id: it.entry_id, item: it.item }) : null, c ? "received" : "ignored", iso(ms)) });
        }
        console.log("social inbox ingest: " + (items.length + changes_.length) + " items in the delivery, " + (dmStmts.length + cmStmts.length) + " stored (" + matched.length + " matched a connection), " + unmatchedDropped + " dropped with no client connection, " + capDropped + " dropped over the daily cap, " + ownCopyDropped + " dropped as Apex's own account copies");
        if (!dmStmts.length && !cmStmts.length) { return plain("EVENT_RECEIVED", 200); }
        const rowsBy = new Map(), cmRowsBy = new Map();
        const add = (map, business, n) => { if (n) { map.set(business, (map.get(business) || 0) + n); } };
        const runAll = async (list, map) => {
            for (let i = 0; i < list.length; i += 40) {
                const part = list.slice(i, i + 40);
                const done = await env.DB.batch(part.map((x) => x.stmt));
                part.forEach((x, k) => add(map, x.owner, written(done[k])));
            }
        };
        await runAll(dmStmts, rowsBy);
        await runAll(cmStmts, cmRowsBy);
        for (const id of new Set([...touchedDm, ...touchedCm])) {
            const c = conns.find((x) => x.id === id);
            const n = written(await env.DB.prepare("UPDATE social_connection SET webhook_last_event_at = ? WHERE id = ? AND business_id = ?").bind(iso(ms), id, c.business_id).run());
            add(touchedDm.has(id) ? rowsBy : cmRowsBy, c.business_id, n);
        }
        for (const [business, n] of rowsBy) { await addUsage(env, business, ms, n); }
        for (const [business, n] of cmRowsBy) { await addCommentUsage(env, business, ms, n); }
        if (matched.length) {
            const work = processMids(env, deps, matched.slice(0, INLINE_EVENTS), ms);
            const safe = Promise.resolve(work).catch((e) => logFail("background work failed", e));
            if (ctx && ctx.waitUntil) { ctx.waitUntil(safe); } else { await safe; }
        }
    } catch (e) {
        logFail("could not store the events", e);
        return plain("Try again later", 503);
    }
    return plain("EVENT_RECEIVED", 200);
}

async function processMids(env, deps, mids, ms) {
    // A message id is unique per business, so the same id can be stored for two businesses: each is found with its own business.
    for (const { mid, business } of mids) {
        try {
            const ev = await env.DB.prepare("SELECT * FROM social_inbox_event WHERE mid = ? AND business_id = ?").bind(mid, business).first();
            if (ev && (ev.status === "received" || ev.status === "failed")) { await processEvent(env, deps, ev, ms); }
        } catch (e) { logFail("event failed", e); }
    }
}

// ---- processing one event ---------------------------------------------------------------
async function setEvent(env, ev, status, ms) {
    return written(await env.DB.prepare("UPDATE social_inbox_event SET status = ?, processed_at = ? WHERE id = ? AND business_id = ?").bind(status, iso(ms), ev.id, ev.business_id).run());
}

export async function processEvent(env, deps, ev, ms) {
    let rows = 0;
    const claim = await env.DB.prepare("UPDATE social_inbox_event SET status = 'processing', attempts = attempts + 1 WHERE id = ? AND business_id = ? AND status IN ('received', 'failed', 'processing')").bind(ev.id, ev.business_id).run();
    if (changes(claim) !== 1) { return "skipped"; }
    rows += written(claim);
    const attempts = Number(ev.attempts) + 1;
    let result = "failed";
    try {
        result = isChangeMid(ev.mid) ? await processChange(env, deps, ev, ms, (n) => { rows += n; }, INBOX_LIB)
            : /^(rx|rd|ed):/.test(ev.mid) ? await processExtra(env, deps, ev, ms, (n) => { rows += n; })
            : await processInner(env, deps, ev, ms, (n) => { rows += n; });
        rows += await setEvent(env, ev, result, ms);
    } catch (e) {
        logFail("event " + ev.id + " attempt " + attempts, e);
        if (attempts >= MAX_ATTEMPTS) {
            rows += await setEvent(env, ev, "dead", ms);
            // only Apex's own events alert: a client business never sends anything to Apex staff
            if (deps && deps.notify && ev.business_id === INBOX_BUSINESS) { await deps.notify(env, "Apex social inbox: a message event could not be saved after " + MAX_ATTEMPTS + " tries (event " + ev.id + ")."); }
            result = "dead";
        } else { rows += await setEvent(env, ev, "failed", ms); }
    }
    try { if (isChangeMid(ev.mid)) { await addCommentUsage(env, ev.business_id, ms, rows); } else { await addUsage(env, ev.business_id, ms, rows); } } catch (e) { logFail("usage not counted", e); }
    return result;
}

function cleanAttachments(msg) {
    const list = Array.isArray(msg.attachments) ? msg.attachments.slice(0, MAX_ATTACH) : [];
    return list.map((a, n) => {
        const type = a && typeof a.type === "string" && /^[a-z_]{1,30}$/.test(a.type) ? a.type : "file";
        const url = a && a.payload && typeof a.payload.url === "string" && a.payload.url.length <= 2000 ? a.payload.url : "";
        const out = { n, type, url };
        // a title only for something shared (a post or reel); a sticker is flagged, nothing else is read
        if (a && a.payload && typeof a.payload.title === "string" && ["share", "ig_post", "ig_reel", "reel", "post"].includes(type)) { out.title = titleStart(a.payload.title, 120); }
        if (a && a.payload && a.payload.sticker_id !== undefined && a.payload.sticker_id !== null) { out.sticker = true; }
        return out;
    });
}

async function processInner(env, deps, ev, ms, count) {
    const parsed = JSON.parse(ev.raw);
    const item = parsed.item, msg = item && item.message;
    if (!msg || typeof msg.mid !== "string") { throw new Error("bad event"); }
    const conn = await env.DB.prepare("SELECT * FROM social_connection WHERE id = ? AND business_id = ?").bind(ev.connection_id, ev.business_id).first();
    if (!conn) { return "ignored"; }
    const echo = msg.is_echo === true;
    const customer = idText(echo ? item.recipient && item.recipient.id : item.sender && item.sender.id);
    if (!/^\d{1,40}$/.test(customer) || customer === String(conn.account_id) || customer === String(conn.page_id)) { return "ignored"; }
    let at = Number(item.timestamp);
    if (!Number.isFinite(at) || at <= 0) { at = ms; }
    if (at > ms + 300000) { at = ms; }
    const created = iso(at);
    const business = conn.business_id;
    // Already stored (a duplicate, or the echo of our own reply)?
    const have = await env.DB.prepare("SELECT id, direction, status FROM social_inbox_message WHERE mid = ? AND business_id = ?").bind(msg.mid, business).first();
    if (have) {
        if (echo && have.status === "queued") { count(written(await env.DB.prepare("UPDATE social_inbox_message SET status = 'sent' WHERE id = ? AND business_id = ?").bind(have.id, business).run())); }
        return "processed";
    }
    let c = await env.DB.prepare("SELECT * FROM social_inbox_conversation WHERE business_id = ? AND connection_id = ? AND customer_key = ?").bind(business, conn.id, customer).first();
    if (c && c.blocked) { return "ignored"; }
    if (c && !echo) {
        const recent = await env.DB.prepare("SELECT COUNT(*) n FROM social_inbox_message WHERE conversation_id = ? AND business_id = ? AND direction = 'inbound' AND stored_at >= ?").bind(c.id, business, iso(ms - 3600000)).first();
        if (recent && Number(recent.n) >= SENDER_CAP_PER_HOUR) { return "ignored"; }
    }
    if (!c) {
        count(written(await env.DB.prepare("INSERT OR IGNORE INTO social_inbox_conversation (id, business_id, connection_id, network, language, customer_key, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?)")
            .bind(crypto.randomUUID(), business, conn.id, conn.network, conn.language || null, customer, iso(ms)).run()));
        c = await env.DB.prepare("SELECT * FROM social_inbox_conversation WHERE business_id = ? AND connection_id = ? AND customer_key = ?").bind(business, conn.id, customer).first();
        if (!c) { throw new Error("conversation not saved"); }
    }
    const text = typeof msg.text === "string" ? msg.text.slice(0, MAX_TEXT) : null;
    const messageId = crypto.randomUUID();
    const atts = await saveAttachments(env, deps, business, messageId, cleanAttachments(msg));
    const unsupported = !text && atts.length > 0 && atts.every((a) => a.type === "unsupported_type");
    const what = describeItem(msg, atts, text);
    // Context that is not an attachment (a story reply's story): one safe entry, never a Meta address or the media.
    const story = msg.reply_to && typeof msg.reply_to === "object" && msg.reply_to.story && typeof msg.reply_to.story === "object" ? msg.reply_to.story : null;
    if (story) { atts.push({ n: atts.length, type: "context", saved: false, what: "story_reply", host: hostOf(story.url) }); }
    // A reply to one of the earlier messages: only its id is kept, the page looks the quoted message up in our own table.
    if (msg.reply_to && typeof msg.reply_to === "object" && typeof msg.reply_to.mid === "string" && SAFE_MID.test(msg.reply_to.mid)) { atts.push({ n: atts.length, type: "context", saved: false, what: "reply_to", target: msg.reply_to.mid }); }
    let preview;
    if (unsupported) { preview = UNSUPPORTED_MARK; }
    else if (what.kind === "story_reply" && text) { preview = markerOf({ kind: "story_reply", detail: oneLine(text).replace(/[\[\]]/g, "").slice(0, 60) }); }
    else if (what.kind === "text") { preview = text ? oneLine(text).slice(0, PREVIEW_CHARS).replace(/^\[k:/, "[ k:") : (atts.length ? "[attachment]" : ""); }   // a customer's own "[k:...]" can never pass for a kind marker
    else { preview = markerOf(what); }
    const ins = await env.DB.prepare("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, attachments, status, created_at, stored_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING")
        .bind(messageId, business, c.id, msg.mid, echo ? "echo" : "inbound", text, atts.length ? JSON.stringify(atts) : null, echo ? "sent" : "received", created, iso(ms)).run();
    count(written(ins));
    if (changes(ins) !== 1) { return "processed"; }
    if (echo) {
        count(written(await env.DB.prepare("UPDATE social_inbox_conversation SET last_preview = CASE WHEN last_message_at IS NULL OR last_message_at <= ? THEN ? ELSE last_preview END, last_message_at = CASE WHEN last_message_at IS NULL OR last_message_at < ? THEN ? ELSE last_message_at END WHERE id = ? AND business_id = ?")
            .bind(created, preview, created, created, c.id, business).run()));
        return "processed";
    }
    count(written(await env.DB.prepare(
        "UPDATE social_inbox_conversation SET unread_count = CASE WHEN status = 'spam' THEN unread_count ELSE unread_count + 1 END, " +
        "status = CASE WHEN status = 'done' THEN 'open' ELSE status END, " +
        "last_inbound_at = CASE WHEN last_inbound_at IS NULL OR last_inbound_at < ? THEN ? ELSE last_inbound_at END, " +
        "window_expires_at = CASE WHEN last_inbound_at IS NULL OR last_inbound_at < ? THEN ? ELSE window_expires_at END, " +
        "last_preview = CASE WHEN last_message_at IS NULL OR last_message_at <= ? THEN ? ELSE last_preview END, " +
        "last_message_at = CASE WHEN last_message_at IS NULL OR last_message_at < ? THEN ? ELSE last_message_at END " +
        "WHERE id = ? AND business_id = ?")
        .bind(created, created, created, iso(at + WINDOW_MS), created, preview, created, created, c.id, business).run()));
    // An Instagram message that holds only an "unsupported" attachment can be a collab request. Only Meta's own list decides:
    // the hook reads it once, and when it finds a new request it sends the collab alert (never both alerts).
    let handled = false;
    if (unsupported && !echo && conn.network === "instagram" && deps && deps.collab && typeof deps.collab.onUnsupported === "function") {
        try { const r = await deps.collab.onUnsupported(env, deps, { conn, conversationId: c.id, messageId, customer, ms }); handled = !!(r && r.handled); }
        catch (e) { logFail("collab hook failed", e); }
    }
    // Who it is: one lookup, only while the person has no name yet and has sent three messages or fewer. Never blocks the message.
    // (An unsupported Instagram item may be a collab request: the collab hook does its own profile read, so this one waits for the next message.)
    const leaveToCollab = unsupported && conn.network === "instagram" && !!(deps && deps.collab && typeof deps.collab.onUnsupported === "function");
    if (!c.customer_name && !leaveToCollab) { try { count(await tryFillName(env, deps, conn, c, customer, business)); } catch (e) { logFail("name lookup failed", e); } }
    if (!handled) { try { count(await alertNewMessage(env, deps, conn, c.id, business, ms, unsupported ? { kind: "unsupported", detail: "" } : what)); } catch (e) { logFail("alert failed", e); } }
    return "processed";
}

// ---- reactions, read receipts and edits ---------------------------------------------------------------
const REACTION_EMOJI = { love: "\u2764\ufe0f", like: "\ud83d\udc4d", haha: "\ud83d\ude02", wow: "\ud83d\ude2e", sad: "\ud83d\ude22", angry: "\ud83d\ude21" };
async function processExtra(env, deps, ev, ms, count) {
    const parsed = JSON.parse(ev.raw);
    const it = parsed.item || {};
    const conn = await env.DB.prepare("SELECT * FROM social_connection WHERE id = ? AND business_id = ?").bind(ev.connection_id, ev.business_id).first();
    if (!conn) { return "ignored"; }
    const business = conn.business_id;
    const own = (id) => String(id) === String(conn.account_id) || String(id) === String(conn.page_id);
    const from = idText(it.sender && it.sender.id), to = idText(it.recipient && it.recipient.id);
    const customer = own(from) ? to : from;
    if (!/^\d{1,40}$/.test(customer) || own(customer)) { return "ignored"; }
    const c = await env.DB.prepare("SELECT * FROM social_inbox_conversation WHERE business_id = ? AND connection_id = ? AND customer_key = ?").bind(business, conn.id, customer).first();
    if (!c || c.blocked) { return "ignored"; }
    let at = Number(it.timestamp);
    if (!Number.isFinite(at) || at <= 0 || at > ms + 300000) { at = ms; }
    if (ev.mid.indexOf("rd:") === 0) {
        const r = await env.DB.prepare("UPDATE social_inbox_message SET status = 'seen' WHERE mid = ? AND business_id = ? AND conversation_id = ? AND direction IN ('out', 'echo') AND status = 'sent'").bind(it.read.mid, business, c.id).run();
        count(written(r));
        return "processed";
    }
    if (ev.mid.indexOf("ed:") === 0) {
        const e = it.message_edit || {};
        if (typeof e.text !== "string") { return "ignored"; }
        const m = await env.DB.prepare("SELECT id, attachments FROM social_inbox_message WHERE mid = ? AND business_id = ? AND conversation_id = ? AND direction = 'inbound'").bind(e.mid, business, c.id).first();
        if (!m) { return "ignored"; }
        let list = []; try { list = JSON.parse(m.attachments || "[]"); } catch (x) { list = []; }
        if (!Array.isArray(list)) { list = []; }
        if (!list.some((a) => a && a.type === "context" && a.what === "edited")) { list.push({ n: list.length, type: "context", saved: false, what: "edited" }); }
        count(written(await env.DB.prepare("UPDATE social_inbox_message SET text = ?, attachments = ? WHERE id = ? AND business_id = ?").bind(e.text, JSON.stringify(list), m.id, business).run()));
        await dropTranslations(env, business, m.id);   // an edited message must be translated again
        return "processed";
    }
    // a reaction: shown in the thread as a line; an alert only when it is to a message Apex sent
    const r = it.reaction || {};
    const target = await env.DB.prepare("SELECT direction FROM social_inbox_message WHERE mid = ? AND business_id = ? AND conversation_id = ?").bind(r.mid, business, c.id).first();
    if (!target || !["out", "echo"].includes(target.direction)) { return "ignored"; }
    const emoji = r.emoji || REACTION_EMOJI[r.reaction] || "";
    const ins = await env.DB.prepare("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, attachments, status, created_at, stored_at) VALUES (?, ?, ?, ?, 'event', ?, ?, 'received', ?, ?) ON CONFLICT DO NOTHING")
        .bind(crypto.randomUUID(), business, c.id, ev.mid, emoji || null, JSON.stringify([{ n: 0, type: "context", saved: false, what: "reaction" }]), iso(at), iso(ms)).run();
    count(written(ins));
    if (changes(ins) !== 1) { return "processed"; }
    try { count(await alertNewMessage(env, deps, conn, c.id, business, ms, { kind: "reaction", detail: emoji })); } catch (e) { logFail("alert failed", e); }
    return "processed";
}

// A sender action (mark_seen, typing_on, typing_off) for one conversation. Outward: only called from a person's action and only when
// its own switch is on. Never retried, never throws, changes nothing here.
export async function sendSenderAction(env, deps, conn, conv, action) {
    try {
        if (!conn || conn.business_id !== INBOX_BUSINESS) { return false; }   // typing and "seen" are shown to a customer: Apex's own accounts only
        const tk = await pageTokenFor(env, deps, conn);
        if (!tk.ok) { console.log("social inbox sender action " + action + ": no Page token (" + scrub(tk.kind) + ")"); return false; }
        const r = await metaGraph(deps, tk.pageToken, "POST", "/" + tk.pageId + "/messages", { recipient: { id: conv.customer_key }, sender_action: action });
        if (!r.ok) { console.log("social inbox sender action " + action + ": Meta refused (" + scrub(r.kind) + ", HTTP " + r.status + ", code " + r.code + ")"); }
        return !!r.ok;
    } catch (e) { logFail("sender action " + action + " threw", e); return false; }
}

// ---- who is this person -------------------------------------------------------------------------
// Returns rows written. Any failure writes nothing and logs only a short scrubbed code.
async function tryFillName(env, deps, conn, c, customer, business) {
    const n = await env.DB.prepare("SELECT COUNT(*) n FROM social_inbox_message WHERE conversation_id = ? AND business_id = ? AND direction = 'inbound'").bind(c.id, business).first();
    if (!n || Number(n.n) > MAX_INBOUND_FOR_LOOKUP) { return 0; }
    const tok = await metaPageToken(deps, env, conn, "inbox");
    if (!tok.ok) { console.log("social inbox name lookup: " + scrub(tok.kind)); return 0; }
    const r = await lookupProfile(deps, tok.pageToken, conn.network, customer);
    if (!r.ok) { console.log("social inbox name lookup: " + scrub(r.code)); return 0; }
    return await writeProfile(env, business, c.id, r);
}

// ---- attachments ---------------------------------------------------------------------------
export function attachmentHostOk(urlText) {
    try {
        const u = new URL(urlText);
        if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) { return false; }
        const h = u.hostname.toLowerCase();
        return h === "graph.facebook.com" || h === "lookaside.fbsbx.com" || /^scontent[a-z0-9.\-]*\.xx\.fbcdn\.net$/.test(h) || h === "cdninstagram.com" || h.endsWith(".cdninstagram.com");
    } catch (e) { return false; }
}

async function readCapped(res) {
    if (res.body && typeof res.body.getReader === "function") {
        const reader = res.body.getReader(), parts = [];
        let total = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) { break; }
            total += value.byteLength;
            if (total > MAX_FILE_BYTES) { try { await reader.cancel(); } catch (e) { /* ignore */ } return null; }
            parts.push(value);
        }
        const all = new Uint8Array(total); let o = 0;
        for (const p of parts) { all.set(p, o); o += p.byteLength; }
        return all;
    }
    const buf = await res.arrayBuffer();
    return buf.byteLength > MAX_FILE_BYTES ? null : new Uint8Array(buf);
}

async function downloadOne(env, deps, key, url) {
    if (!attachmentHostOk(url)) { return { saved: false, reason: "host" }; }
    if (!env.ASSETS) { return { saved: false, reason: "storage" }; }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), deps.attachmentTimeoutMs || DEFAULT_ATTACH_TIMEOUT);
    try {
        const res = await deps.fetch(url, { method: "GET", headers: {}, redirect: "manual", signal: ctl.signal });
        if (res.status >= 300 && res.status < 400) { return { saved: false, reason: "redirect" }; }
        if (!res.ok) { return { saved: false, reason: "status" }; }
        const len = Number(res.headers && res.headers.get ? res.headers.get("content-length") : NaN);
        if (Number.isFinite(len) && len > MAX_FILE_BYTES) { return { saved: false, reason: "size" }; }
        const bytes = await readCapped(res);
        if (!bytes) { return { saved: false, reason: "size" }; }
        const type = String((res.headers && res.headers.get && res.headers.get("content-type")) || "").split(";")[0].trim().toLowerCase();
        const ok = ALLOWED_FILE_TYPES.includes(type);
        const stored = ok ? type : "application/octet-stream";
        await env.ASSETS.put(key, bytes, { httpMetadata: { contentType: stored } });
        const out = { saved: true, key, content_type: stored, size: bytes.byteLength };
        if (!ok) { out.download_only = true; }
        return out;
    } catch (e) {
        return { saved: false, reason: ctl.signal.aborted ? "timeout" : "error" };
    } finally { clearTimeout(timer); }
}

async function saveAttachments(env, deps, business, messageId, list) {
    const out = [];
    let tried = 0;
    for (const a of list) {
        const base = { n: a.n, type: a.type, saved: false };
        if (a.title) { base.title = a.title; }
        if (a.sticker) { base.sticker = true; }
        if (!DOWNLOAD_KINDS.includes(a.type)) {
            // An "unsupported_type" attachment (for example a collab request) holds only an address Apex must never show or open.
            if (a.type !== "unsupported_type" && /^https?:\/\//i.test(a.url) && a.url.length <= 500) { base.link = a.url; }
            out.push(base); continue;
        }
        if (!a.url) { base.reason = "none"; out.push(base); continue; }
        if (tried >= DOWNLOAD_LIMIT) { base.reason = "limit"; out.push(base); continue; }
        if (attachmentHostOk(a.url)) { tried++; }
        out.push(Object.assign(base, await downloadOne(env, deps, "social-inbox/" + business + "/" + messageId + "/" + a.n, a.url)));
    }
    const lost = out.filter((x) => x.reason && x.reason !== "none");
    if (lost.length) { console.log("social inbox attachments: " + lost.length + " of " + list.length + " were not saved (reasons: " + lost.map((x) => x.reason).join(",") + ")"); }
    return out;
}

// What a browser may be told about attachments: never a storage key or a Meta address.
export function publicAttachments(text) {
    let list = [];
    try { list = JSON.parse(text || "[]"); } catch (e) { list = []; }
    if (!Array.isArray(list)) { return []; }
    return list.map((a) => {
        if (a && a.type === "context") { return { n: a.n, type: "context", saved: false, what: String(a.what || "").slice(0, 30), host: String(a.host || "").slice(0, 100) }; }   // never an address, never a storage key
        const o = { n: a.n, type: a.type, saved: a.saved === true };
        if (a.title) { o.title = String(a.title).slice(0, 120); }
        if (a.sticker) { o.sticker = true; }
        if (a.saved) { o.content_type = a.content_type; if (a.download_only) { o.download_only = true; } }
        if (a.link && a.type !== "unsupported_type") { o.link = a.link; }   // an unsupported attachment's address never reaches a browser
        if (!a.saved && a.reason) { o.reason = a.reason; }
        return o;
    });
}

// ---- alerts --------------------------------------------------------------------------------
// Nicole, 2026-12-30: "I just want the notification sent when the notifications send. I don't like this holding of
// notifications." So every alert goes out at once, at any hour. There are no quiet hours, no waiting alerts and no
// timer that sends held ones, and no spacing that drops an alert.
export async function staffRows(env) {
    const mark = STAFF_ROLES.map(() => "?").join(",");
    let res;
    try { res = await env.DB.prepare("SELECT email, role, language FROM users WHERE role IN (" + mark + ")").bind(...STAFF_ROLES).all(); }
    catch (e) { res = await env.DB.prepare("SELECT email, role FROM users WHERE role IN (" + mark + ")").bind(...STAFF_ROLES).all(); }
    return ((res && res.results) || []).filter((r) => r && r.email);
}
function groupByLanguage(rows) {
    const g = { pt: [], en: [], both: [] };
    for (const r of rows) { (r.language === "pt" ? g.pt : r.language === "en" ? g.en : g.both).push(r.email); }
    return g;
}
export async function sendGrouped(env, deps, rows, build) {
    const g = groupByLanguage(rows);
    let sent = 0;
    for (const lang of ["pt", "en", "both"]) {
        if (!g[lang].length) { continue; }
        await deps.push(env, g[lang], build(lang));
        sent++;
    }
    return sent;
}

// What the comment and mention code needs from this file (passed in, so the two files never import each other).
export const INBOX_LIB = { staffRows, sendGrouped, accountLabel };

// Returns rows written (none). Never includes message text or the sender in the payload.
async function alertNewMessage(env, deps, conn, conversationId, business, ms, what) {
    if (!deps || !deps.push) { return 0; }
    if (business !== INBOX_BUSINESS) { return 0; }   // a client's messages never ring an Apex phone (it would show the client's customers to Apex)
    const c = await env.DB.prepare("SELECT status, blocked, network, customer_key, customer_name, customer_handle FROM social_inbox_conversation WHERE id = ? AND business_id = ?").bind(conversationId, business).first();
    if (!c || c.blocked || c.status === "spam") { return 0; }
    const staff = await staffRows(env);
    if (!staff.length) { return 0; }
    const label = accountLabel(conn);
    const who = personLabel(c.customer_name, c.customer_handle, idLabel(c.network, c.customer_key));
    const w = what || { kind: "text", detail: "" };
    await sendGrouped(env, deps, staff, (lang) => ({
        title: "Apex",
        body: pushBody(lang, who, w.kind, w.detail, label),
        url: "/social-inbox.html?c=" + conversationId,
        tag: "apex-inbox-" + conversationId
    }));
    return 0;
}

// ---- replies (only ever from a person's click) -----------------------------------------------
const refusal = (pt, en, status) => ({ pt, en, status: status || 409 });

const HUMAN_AGENT_MS = 7 * 24 * 3600000;
// Human Agent (built, DORMANT until Meta approves it and Nicole sets HUMAN_AGENT_ENABLED to 1): a closed 24 hour window may still be answered
// by a real person for up to 7 days after the last inbound message. The tag is added only to such a send.
export function windowClosed(conv, ms) { return !conv.window_expires_at || Date.parse(conv.window_expires_at) <= ms; }
export function humanAgentOpen(conv, ms) { return windowClosed(conv, ms) && !!conv.last_inbound_at && Date.parse(conv.last_inbound_at) + HUMAN_AGENT_MS > ms; }
export function replyRefusal(conv, text, ms, humanAgent) {
    if (typeof text !== "string") { return refusal("Dados inválidos.", "Invalid data.", 400); }
    if (!text.trim()) { return refusal("Escreva uma resposta.", "Write a reply first."); }
    if (Array.from(text).length > REPLY_MAX_CHARS) { return refusal("A resposta passa de 900 caracteres.", "The reply is over 900 characters."); }
    if (new TextEncoder().encode(text).length > REPLY_MAX_BYTES) { return refusal("A resposta passa de 1.000 bytes.", "The reply is over 1,000 bytes."); }
    if (conv.blocked || conv.status === "spam") { return refusal("Esta conversa está bloqueada ou marcada como spam.", "This conversation is blocked or marked as spam."); }
    if (windowClosed(conv, ms) && !(humanAgent && humanAgentOpen(conv, ms))) { return refusal("A janela de 24 horas fechou. Responda pelo Meta Business Suite.", "The 24 hour window closed. Reply in Meta Business Suite."); }
    return null;
}

async function replyCapHit(env, conv, ms) {
    const q = (since) => env.DB.prepare("SELECT COUNT(*) n FROM social_inbox_message m JOIN social_inbox_conversation c ON c.id = m.conversation_id AND c.business_id = m.business_id WHERE m.business_id = ? AND c.connection_id = ? AND m.direction = 'out' AND m.status IN ('sent', 'queued', 'seen') AND m.created_at >= ?")
        .bind(conv.business_id, conv.connection_id, iso(since)).first();
    const h = await q(ms - 3600000);
    if (Number(h.n) >= REPLY_CAP_HOUR) { return true; }
    const d = await q(ms - 86400000);
    return Number(d.n) >= REPLY_CAP_DAY;
}

const CAP_REFUSAL = refusal("Limite de respostas atingido. Tente mais tarde.", "Reply limit reached. Try again later.", 429);
const SENDING_REFUSAL = refusal("Já estamos enviando uma resposta.", "A reply is already being sent.");

// Queues the reply as a row first (a second click while one is queued does nothing), then sends.
export async function queueReply(env, deps, conn, conv, text, actor, ms, opts) {
    const bad = replyRefusal(conv, text, ms, env.HUMAN_AGENT_ENABLED === "1");
    if (bad) { return { refused: bad }; }
    if (await replyCapHit(env, conv, ms)) { return { refused: CAP_REFUSAL }; }
    const id = crypto.randomUUID();
    const ins = await env.DB.prepare(
        "INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, sent_by, status, attempts, created_at, stored_at) " +
        "SELECT ?, ?, ?, ?, 'out', ?, ?, 'queued', 1, ?, ? WHERE NOT EXISTS (SELECT 1 FROM social_inbox_message WHERE conversation_id = ? AND business_id = ? AND direction = 'out' AND status = 'queued')")
        .bind(id, conv.business_id, conv.id, "q:" + id, text, actor, iso(ms), iso(ms), conv.id, conv.business_id).run();
    if (changes(ins) !== 1) { return { refused: SENDING_REFUSAL }; }
    const msg = await env.DB.prepare("SELECT * FROM social_inbox_message WHERE id = ? AND business_id = ?").bind(id, conv.business_id).first();
    return { result: await sendQueued(env, deps, conn, conv, msg, ms, opts) };
}

export async function retryReply(env, deps, conn, conv, msg, ms) {
    if (msg.direction !== "out" || msg.status !== "failed" || Number(msg.attempts) >= 3) { return { refused: refusal("Esta resposta não pode ser reenviada.", "This reply cannot be sent again.") }; }
    const bad = replyRefusal(conv, msg.text, ms, env.HUMAN_AGENT_ENABLED === "1");
    if (bad) { return { refused: bad }; }
    if (await replyCapHit(env, conv, ms)) { return { refused: CAP_REFUSAL }; }
    const up = await env.DB.prepare("UPDATE social_inbox_message SET status = 'queued', error_code = NULL, retry_at = NULL, attempts = attempts + 1 WHERE id = ? AND business_id = ? AND status = 'failed' AND NOT EXISTS (SELECT 1 FROM social_inbox_message WHERE conversation_id = ? AND business_id = ? AND direction = 'out' AND status = 'queued')")
        .bind(msg.id, msg.business_id, conv.id, conv.business_id).run();
    if (changes(up) !== 1) { return { refused: SENDING_REFUSAL }; }
    const fresh = await env.DB.prepare("SELECT * FROM social_inbox_message WHERE id = ? AND business_id = ?").bind(msg.id, msg.business_id).first();
    return { result: await sendQueued(env, deps, conn, conv, fresh, ms) };
}

// The Page token comes from Apex's inbox token (or the connection's own sealed one).
async function pageTokenFor(env, deps, conn) {
    const pageId = conn.network === "instagram" ? conn.page_id : conn.account_id;
    if (!pageId || !/^\d+$/.test(String(pageId))) { return { ok: false, kind: "not_found" }; }
    const r = await resolveToken(env, conn, "inbox", deps);
    if (!r.ok) { return { ok: false, kind: r.kind }; }
    // A connection made on the Connect screen holds the Page's OWN token: asked directly whether it is this Page.
    if (r.source === "sealed" && conn.token_kind === "page") { return await tokenIsPage(deps, r.token, pageId); }
    let after = null, seen = 0;
    for (let i = 0; i < 5; i++) {
        const params = { fields: "id,name,access_token,tasks", limit: 100 };
        if (after) { params.after = after; }
        const list = await metaGraph(deps, r.token, "GET", "/me/accounts", params);
        if (!list.ok) {
            if (list.kind === "other" && i === 0) { return await tokenIsPage(deps, r.token, pageId); }
            return { ok: false, kind: list.kind, code: list.code };
        }
        const pages = Array.isArray(list.data.data) ? list.data.data : [];
        seen += pages.length;
        const page = pages.find((x) => x && String(x.id) === String(pageId));
        if (page) { return page.access_token ? { ok: true, pageId: String(page.id), pageToken: page.access_token } : { ok: false, kind: "not_found" }; }
        const paging = list.data.paging;
        after = paging && paging.next && paging.cursors && paging.cursors.after;
        if (!after) { break; }
    }
    if (!seen) { return await tokenIsPage(deps, r.token, pageId); }
    return { ok: false, kind: "not_found" };
}
async function tokenIsPage(deps, token, pageId) {
    const me = await metaGraph(deps, token, "GET", "/me", { fields: "id" });
    if (!me.ok) { return { ok: false, kind: me.kind, code: me.code }; }
    return String(me.data.id) === String(pageId) ? { ok: true, pageId: String(pageId), pageToken: token } : { ok: false, kind: "not_found" };
}

// Staff "setup", pressed once per account: finds an Instagram row's Page, then subscribes the Page to
// messages and message_echoes and records it. Apex's own business only. Only the kind of a failure
// is returned, never Meta's text. UNPROVEN: the field name instagram_business_account (check Meta's Page reference).
export async function inboxSetup(env, deps, businessId) {
    if (businessId !== INBOX_BUSINESS) { return []; }
    const conns = (await env.DB.prepare("SELECT * FROM social_connection WHERE business_id = ? AND network IN ('facebook','instagram')").bind(businessId).all()).results || [];
    const out = [];
    for (const row of conns) {
        let c = row;
        if (c.network === "instagram" && !c.page_id) {
            const r = await resolveToken(env, c, "inbox", deps);
            if (!r.ok) { out.push({ id: c.id, ok: false, kind: r.kind }); continue; }
            const list = await metaGraph(deps, r.token, "GET", "/me/accounts", { fields: "id,instagram_business_account", limit: 100 });
            const pages = list.ok && Array.isArray(list.data.data) ? list.data.data : [];
            const page = pages.find((p) => p && p.instagram_business_account && String(p.instagram_business_account.id) === String(c.account_id));
            if (!page) { out.push({ id: c.id, ok: false, kind: list.ok ? "not_found" : list.kind }); continue; }
            await env.DB.prepare("UPDATE social_connection SET page_id = ? WHERE id = ? AND business_id = ?").bind(String(page.id), c.id, businessId).run();
            c = Object.assign({}, c, { page_id: String(page.id) });
        }
        const pt = await pageTokenFor(env, deps, c);
        if (!pt.ok) { out.push({ id: c.id, ok: false, kind: pt.kind }); continue; }
        const sub = await subscribePage(deps, pt.pageId, pt.pageToken, ["messages", "message_echoes"]);
        await env.DB.prepare("UPDATE social_connection SET webhook_subscribed = ? WHERE id = ? AND business_id = ?").bind(sub.ok ? 1 : 0, c.id, businessId).run();
        out.push({ id: c.id, ok: !!sub.ok, kind: sub.ok ? null : sub.kind });
    }
    return out;
}

async function setConnectionState(env, conn, kind, code, message) {
    const state = stateForKind(kind);
    if (!state) { return; }
    await env.DB.prepare("UPDATE social_connection SET state = ?, last_error = ?, last_error_code = ? WHERE id = ? AND business_id = ?")
        .bind(state, scrub(message || "").slice(0, 200), code === null || code === undefined ? null : String(code), conn.id, conn.business_id).run();
}

// Sends one queued row. Returns {status: sent|queued|failed, error_code, unknown?}.
export async function sendQueued(env, deps, conn, conv, msg, ms, opts) {
    const fail = async (code, extra) => {
        await env.DB.prepare("UPDATE social_inbox_message SET status = 'failed', error_code = ?, retry_at = NULL WHERE id = ? AND business_id = ?").bind(String(code), msg.id, msg.business_id).run();
        return Object.assign({ id: msg.id, status: "failed", error_code: String(code) }, extra || {});
    };
    const tokenInfo = await pageTokenFor(env, deps, conn);
    if (!tokenInfo.ok) {
        if (tokenInfo.kind === "auth") { await setConnectionState(env, conn, "auth", tokenInfo.code, "token refused"); }
        return await fail(tokenInfo.kind === "auth" ? String(tokenInfo.code || "190") : tokenInfo.kind);
    }
    // Only what a person chose is added: a reply to one message, quick reply buttons, the Human Agent tag (closed window, switch on).
    const message = { text: msg.text };
    const o = opts || {};
    if (typeof o.replyToMid === "string" && o.replyToMid) { message.reply_to = { mid: stripCopySuffix(o.replyToMid) }; }
    if (Array.isArray(o.quickReplies) && o.quickReplies.length) { message.quick_replies = o.quickReplies.map((q) => ({ content_type: "text", title: q.title, payload: q.payload })); }
    const bodyOut = { recipient: { id: conv.customer_key }, message };
    if (env.HUMAN_AGENT_ENABLED === "1" && windowClosed(conv, ms)) { bodyOut.messaging_type = "MESSAGE_TAG"; bodyOut.tag = "HUMAN_AGENT"; }
    const sent = await metaGraph(deps, tokenInfo.pageToken, "POST", "/" + tokenInfo.pageId + "/messages", bodyOut);
    if (sent.ok) {
        const mid = sent.data && typeof sent.data.message_id === "string" && sent.data.message_id ? sent.data.message_id : null;
        const clash = mid ? await env.DB.prepare("SELECT id FROM social_inbox_message WHERE mid = ? AND business_id = ? AND id <> ?").bind(mid, msg.business_id, msg.id).first() : null;
        if (clash) {
            // The echo got here first: it becomes the one row.
            await env.DB.batch([
                env.DB.prepare("UPDATE social_inbox_message SET direction = 'out', status = 'sent', sent_by = ?, attempts = ?, error_code = NULL WHERE id = ? AND business_id = ?").bind(msg.sent_by, msg.attempts, clash.id, msg.business_id),
                env.DB.prepare("DELETE FROM social_inbox_message WHERE id = ? AND business_id = ?").bind(msg.id, msg.business_id)
            ]);
        } else {
            // Another business may already hold this message id (Apex's own Page echo, guard window): then this row keeps its own id.
            const other = mid ? await env.DB.prepare("SELECT 1 x FROM social_inbox_message WHERE mid = ? AND id <> ? AND business_id <> ?").bind(mid, msg.id, msg.business_id).first() : null;
            await env.DB.prepare("UPDATE social_inbox_message SET status = 'sent', mid = COALESCE(?, mid), error_code = NULL, retry_at = NULL WHERE id = ? AND business_id = ?").bind(other ? null : ownCopyMid(conn, mid), msg.id, msg.business_id).run();
        }
        const at = msg.created_at;
        await env.DB.prepare("UPDATE social_inbox_conversation SET last_preview = CASE WHEN last_message_at IS NULL OR last_message_at <= ? THEN ? ELSE last_preview END, last_message_at = CASE WHEN last_message_at IS NULL OR last_message_at < ? THEN ? ELSE last_message_at END WHERE id = ? AND business_id = ?")
            .bind(at, oneLine(msg.text).slice(0, PREVIEW_CHARS), at, at, conv.id, conv.business_id).run();
        return { id: clash ? clash.id : msg.id, status: "sent", error_code: null };
    }
    const code = sent.code === null || sent.code === undefined ? sent.kind : sent.code;
    if (sent.kind === "auth") { await setConnectionState(env, conn, "auth", sent.code, sent.message); return await fail(code); }
    if (sent.kind === "missing_scope" || sent.kind === "blocked") { await setConnectionState(env, conn, sent.kind, sent.code, sent.message); return await fail(code); }
    if (sent.kind === "rate" && Number(msg.attempts) < 2) {
        await env.DB.prepare("UPDATE social_inbox_message SET status = 'queued', error_code = 'rate', retry_at = ? WHERE id = ? AND business_id = ?").bind(iso(ms + 5 * 60000), msg.id, msg.business_id).run();
        return { id: msg.id, status: "queued", error_code: "rate", retry: true };
    }
    if (sent.kind === "transient") { return await fail("unknown", { unknown: true }); }   // it may have gone out: never sent twice by itself
    return await fail(code);
}


// ---- sending a file (a person picked it in the composer and pressed Send) --------------------------------------------------------------
// OFF unless SOCIAL_INBOX_ATTACH_SEND is 1: whether Meta's send API takes an upload instead of an address is UNVERIFIED, so the only
// form built is a signed address that lives 10 minutes, made for this one send. The type is read from the file's own bytes, never its name.
export const SEND_IMAGE_MAX = 8 * 1024 * 1024, SEND_FILE_MAX = 25 * 1024 * 1024, SIGNED_URL_MS = 10 * 60000;
export function sniffType(b) {
    const u = b instanceof Uint8Array ? b : new Uint8Array(b || []);
    const at = (i, str) => str.split("").every((ch, k) => u[i + k] === ch.charCodeAt(0));
    if (u.length > 8 && u[0] === 0x89 && at(1, "PNG")) { return { mime: "image/png", kind: "image" }; }
    if (u.length > 3 && u[0] === 0xff && u[1] === 0xd8 && u[2] === 0xff) { return { mime: "image/jpeg", kind: "image" }; }
    if (u.length > 5 && at(0, "%PDF-")) { return { mime: "application/pdf", kind: "file" }; }
    if (u.length > 12 && at(4, "ftyp")) { return at(8, "M4A") ? { mime: "audio/x-m4a", kind: "audio" } : { mime: "video/mp4", kind: "video" }; }
    if (u.length > 4 && u[0] === 0x1a && u[1] === 0x45 && u[2] === 0xdf && u[3] === 0xa3) { return { mime: "video/webm", kind: "video" }; }
    if (u.length > 12 && at(0, "RIFF") && at(8, "WAVE")) { return { mime: "audio/wav", kind: "audio" }; }
    if (u.length > 2 && u[0] === 0xff && (u[1] & 0xf6) === 0xf0) { return { mime: "audio/aac", kind: "audio" }; }
    return null;
}
async function fileSig(env, messageId, exp) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("inbox-file:" + String(env.SOCIAL_META_APP_SECRET || "")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(messageId + "." + exp))));
}
export async function sendFileMessage(env, deps, conn, conv, bytes, actor, ms) {
    if (conv.blocked || conv.status === "spam") { return { refused: refusal("Esta conversa está bloqueada ou marcada como spam.", "This conversation is blocked or marked as spam.") }; }
    if (windowClosed(conv, ms) && !(env.HUMAN_AGENT_ENABLED === "1" && humanAgentOpen(conv, ms))) { return { refused: refusal("A janela de 24 horas fechou. Responda pelo Meta Business Suite.", "The 24 hour window closed. Reply in Meta Business Suite.") }; }
    const type = sniffType(bytes);
    if (!type) { return { refused: refusal("Este tipo de arquivo não é aceito.", "This file type is not accepted.", 415) }; }
    if (bytes.byteLength > (type.kind === "image" ? SEND_IMAGE_MAX : SEND_FILE_MAX)) { return { refused: refusal("O arquivo é grande demais.", "The file is too large.", 413) }; }
    if (!env.ASSETS || !env.SOCIAL_META_APP_SECRET) { return { refused: refusal("Ainda não disponível.", "Not available yet.", 503) }; }
    if (await replyCapHit(env, conv, ms)) { return { refused: CAP_REFUSAL }; }
    const id = crypto.randomUUID(), key = "social-inbox/" + conv.business_id + "/" + id + "/0";
    const ins = await env.DB.prepare(
        "INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, attachments, sent_by, status, attempts, created_at, stored_at) " +
        "SELECT ?, ?, ?, ?, 'out', NULL, ?, ?, 'queued', 1, ?, ? WHERE NOT EXISTS (SELECT 1 FROM social_inbox_message WHERE conversation_id = ? AND business_id = ? AND direction = 'out' AND status = 'queued')")
        .bind(id, conv.business_id, conv.id, "q:" + id, JSON.stringify([{ n: 0, type: type.kind, saved: true, key, content_type: type.mime, size: bytes.byteLength }]), actor, iso(ms), iso(ms), conv.id, conv.business_id).run();
    if (changes(ins) !== 1) { return { refused: SENDING_REFUSAL }; }
    const failed = async (code) => { await env.DB.prepare("UPDATE social_inbox_message SET status = 'failed', error_code = ? WHERE id = ? AND business_id = ?").bind(String(code), id, conv.business_id).run(); return { result: { id, status: "failed", error_code: String(code) } }; };
    try { await env.ASSETS.put(key, bytes, { httpMetadata: { contentType: type.mime } }); }
    catch (e) { logFail("file not stored", e); return await failed("storage"); }   // never leave a queued row that blocks replies
    const tk = await pageTokenFor(env, deps, conn);
    if (!tk.ok) { return await failed(tk.kind); }
    const exp = ms + SIGNED_URL_MS;
    const url = ORIGIN + "/api/social/inbox-file/" + id + "/" + exp + "/" + (await fileSig(env, id, exp));
    const bodyOut = { recipient: { id: conv.customer_key }, message: { attachment: { type: type.kind, payload: { url, is_reusable: false } } } };
    if (env.HUMAN_AGENT_ENABLED === "1" && windowClosed(conv, ms)) { bodyOut.messaging_type = "MESSAGE_TAG"; bodyOut.tag = "HUMAN_AGENT"; }
    const r = await metaGraph(deps, tk.pageToken, "POST", "/" + tk.pageId + "/messages", bodyOut);
    if (!r.ok) { return await failed(r.kind === "transient" ? "unknown" : (r.code === null || r.code === undefined ? r.kind : r.code)); }
    const mid = r.data && typeof r.data.message_id === "string" && r.data.message_id ? r.data.message_id : null;
    const other = mid ? await env.DB.prepare("SELECT 1 x FROM social_inbox_message WHERE mid = ? AND id <> ? AND business_id <> ?").bind(mid, id, conv.business_id).first() : null;   // guard window: another business may hold this id
    await env.DB.prepare("UPDATE social_inbox_message SET status = 'sent', mid = COALESCE(?, mid) WHERE id = ? AND business_id = ?").bind(other ? null : ownCopyMid(conn, mid), id, conv.business_id).run();
    await env.DB.prepare("UPDATE social_inbox_conversation SET last_preview = '[k:media|" + (type.kind === "audio" ? "voice" : type.kind === "image" ? "photo" : type.kind) + "]', last_message_at = ? WHERE id = ? AND business_id = ? AND (last_message_at IS NULL OR last_message_at < ?)").bind(iso(ms), conv.id, conv.business_id, iso(ms)).run();
    return { result: { id, status: "sent", error_code: null } };
}
// The one public address: valid for 10 minutes, for one stored file of ours, signed with a key that is not the webhook signature itself.
export async function inboxFileSigned(env, messageId, exp, sig, now) {
    const nf = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    if (!/^[A-Za-z0-9\-]{1,80}$/.test(String(messageId)) || !/^\d{10,15}$/.test(String(exp)) || !/^[a-f0-9]{64}$/.test(String(sig))) { return nf(); }
    if (Number(exp) < now || Number(exp) > now + SIGNED_URL_MS + 60000) { return nf(); }
    if (!safeEqual(await fileSig(env, messageId, exp), sig)) { return nf(); }
    const m = await env.DB.prepare("SELECT attachments FROM social_inbox_message WHERE id = ? AND business_id = ? AND direction = 'out'").bind(messageId, INBOX_BUSINESS).first();
    let list = []; try { list = JSON.parse((m && m.attachments) || "[]"); } catch (e) { list = []; }
    const a = Array.isArray(list) ? list.find((x) => x && x.key && x.n === 0) : null;
    if (!a || String(a.key).indexOf("social-inbox/" + INBOX_BUSINESS + "/") !== 0 || !env.ASSETS) { return nf(); }
    const obj = await env.ASSETS.get(a.key);
    if (!obj) { return nf(); }
    return new Response(obj.body, { status: 200, headers: { "Content-Type": String(a.content_type || "application/octet-stream"), "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'; sandbox" } });
}

// ---- the tick ---------------------------------------------------------------------------------
// Off unless SOCIAL_INBOX_ENABLED is "1". Each step has its own catch. (No step sends alerts: alerts are never held.)
export async function inboxTick(env, ms, deps) {
    if (!env || env.SOCIAL_INBOX_ENABLED !== "1") { return { off: true }; }
    if (!(await inboxReady(env))) { return { not_ready: true }; }
    const out = { retried: 0, cleaned: 0, sent: 0, poll: null };
    try {   // (a) failed events again, up to 5 tries, then dead and one alert
        const old = iso(ms - 10 * 60000);
        const evs = (await env.DB.prepare("SELECT * FROM social_inbox_event WHERE business_id IS NOT NULL AND attempts < ? AND (status = 'failed' OR (status IN ('received', 'processing') AND received_at <= ?)) ORDER BY CASE WHEN business_id = 'apex' THEN 0 ELSE 1 END, received_at LIMIT 10").bind(MAX_ATTEMPTS, old).all()).results || [];
        for (const ev of evs) { await processEvent(env, deps, ev, ms); out.retried++; }
    } catch (e) { logFail("tick retry", e); }
    try {   // (b) raw copies older than 30 days; nothing else is deleted; once a day
        const day = usageDay(ms);
        await env.DB.prepare("INSERT OR IGNORE INTO social_inbox_usage (business_id, day, rows_written) VALUES (?, ?, 0)").bind(INBOX_BUSINESS, day).run();
        const mark = await env.DB.prepare("UPDATE social_inbox_usage SET cleaned = 1 WHERE business_id = ? AND day = ? AND cleaned = 0").bind(INBOX_BUSINESS, day).run();
        if (changes(mark) === 1) {
            // every business alike, on purpose (the 30 day rule is the same for all, and events no connection matched have no business)
            const res = await env.DB.prepare("UPDATE social_inbox_event SET raw = NULL WHERE raw IS NOT NULL AND received_at < ?").bind(iso(ms - RAW_KEEP_MS)).run();
            out.cleaned = changes(res);
        }
    } catch (e) { logFail("tick cleanup", e); }
    try {   // replies held for a rate limit go out once; a reply stuck queued with no retry time is marked unknown
      // One business at a time, Apex first: each uses only its own rows, connections and tokens, and one failing never stops the next.
      for (const business of [INBOX_BUSINESS].concat(SOCIAL_CLIENT_BUSINESSES)) { try {
        await env.DB.prepare("UPDATE social_inbox_message SET status = 'failed', error_code = 'unknown' WHERE business_id = ? AND direction = 'out' AND status = 'queued' AND retry_at IS NULL AND stored_at <= ?").bind(business, iso(ms - 10 * 60000)).run();
        const due = (await env.DB.prepare("SELECT * FROM social_inbox_message WHERE business_id = ? AND direction = 'out' AND status = 'queued' AND retry_at IS NOT NULL AND retry_at <= ? AND attempts < 2 LIMIT 5").bind(business, iso(ms)).all()).results || [];
        for (const m of due) {
            const c = await env.DB.prepare("SELECT * FROM social_inbox_conversation WHERE id = ? AND business_id = ?").bind(m.conversation_id, m.business_id).first();
            const conn = c && await env.DB.prepare("SELECT * FROM social_connection WHERE id = ? AND business_id = ?").bind(c.connection_id, m.business_id).first();
            await env.DB.prepare("UPDATE social_inbox_message SET attempts = attempts + 1 WHERE id = ? AND business_id = ?").bind(m.id, m.business_id).run();
            const fresh = Object.assign({}, m, { attempts: Number(m.attempts) + 1 });
            if (!c || !conn || replyRefusal(c, m.text, ms, env.HUMAN_AGENT_ENABLED === "1")) {
                await env.DB.prepare("UPDATE social_inbox_message SET status = 'failed', error_code = 'window', retry_at = NULL WHERE id = ? AND business_id = ?").bind(m.id, m.business_id).run();
                continue;
            }
            const r = await sendQueued(env, deps, conn, c, fresh, ms);
            if (r.status === "sent") { out.sent++; }
        }
      } catch (e) { logFail("tick replies", e); } }
    } catch (e) { logFail("tick replies", e); }
    // (d) UNPROVEN: the Graph edge and fields that list conversations were not read on a Meta page.
    // Not built. Nothing is called.
    out.poll = "not available yet";
    return out;
}

// ---- deleting data ------------------------------------------------------------------------------
async function deleteKeys(env, keys) {
    if (!env.ASSETS || !keys.length) { return 0; }
    for (let i = 0; i < keys.length; i += 100) { await env.ASSETS.delete(keys.slice(i, i + 100)); }
    return keys.length;
}
function keysOf(attachmentsText) {
    try { const l = JSON.parse(attachmentsText || "[]"); return Array.isArray(l) ? l.filter((a) => a && a.key).map((a) => String(a.key)) : []; } catch (e) { return []; }
}

// The collab request tables (migrations/social_collab.sql) may not exist yet: their deletes run apart from the batches
// below, and only when all three tables are there.
async function collabTablesThere(env) {
    try {
        const res = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'social_collab_%'").all();
        return ((res && res.results) || []).length >= 3;
    } catch (e) { return false; }
}

// One person's messages (the "delete this person's messages" button).
export async function deletePerson(env, businessId, conversationId) {
    const conv = await env.DB.prepare("SELECT id, blocked FROM social_inbox_conversation WHERE id = ? AND business_id = ?").bind(conversationId, businessId).first();
    if (!conv) { return null; }
    const msgs = (await env.DB.prepare("SELECT mid, attachments FROM social_inbox_message WHERE conversation_id = ? AND business_id = ?").bind(conversationId, businessId).all()).results || [];
    const keys = msgs.flatMap((m) => keysOf(m.attachments));
    await deleteKeys(env, keys);
    await eraseRedesignForConversations(env, businessId, [conversationId]);   // translations of this person's messages, the topic, the picture address
    const stmts = [
        env.DB.prepare("DELETE FROM social_inbox_event WHERE business_id = ? AND mid IN (SELECT mid FROM social_inbox_message WHERE conversation_id = ? AND business_id = ?)").bind(businessId, conversationId, businessId),
        env.DB.prepare("DELETE FROM social_inbox_draft WHERE conversation_id = ? AND business_id = ?").bind(conversationId, businessId),
        env.DB.prepare("DELETE FROM social_inbox_message WHERE conversation_id = ? AND business_id = ?").bind(conversationId, businessId)
    ];
    const person = await env.DB.prepare("SELECT customer_key, connection_id FROM social_inbox_conversation WHERE id = ? AND business_id = ?").bind(conversationId, businessId).first();
    if (person && person.customer_key) {
        await deleteCommentsByAuthor(env, businessId, person.customer_key, "");
        // raw copies of reactions, read receipts and edits (an edit holds the customer's text) have no message row: found by event kind and customer id
        stmts.push(env.DB.prepare("DELETE FROM social_inbox_event WHERE business_id = ? AND connection_id = ? AND (mid LIKE 'rd:%' OR mid LIKE 'ed:%' OR mid LIKE 'rx:%') AND raw LIKE ?").bind(businessId, person.connection_id, '%"id":"' + person.customer_key + '"%'));
    }   // the same person's comments and mentions
    stmts.push(conv.blocked
        ? env.DB.prepare("UPDATE social_inbox_conversation SET customer_name = NULL, customer_handle = NULL, last_preview = NULL, last_message_at = NULL, last_inbound_at = NULL, window_expires_at = NULL, unread_count = 0, assigned_to = NULL, push_pending_at = NULL WHERE id = ? AND business_id = ?").bind(conversationId, businessId)
        : env.DB.prepare("DELETE FROM social_inbox_conversation WHERE id = ? AND business_id = ?").bind(conversationId, businessId));
    await env.DB.batch(stmts);
    if (await collabTablesThere(env)) {
        // a request no longer waiting goes; one still waiting only loses its tie, because Meta would list it again and it would ring twice
        await env.DB.prepare("DELETE FROM social_collab_invite WHERE business_id = ? AND conversation_id = ? AND state NOT IN ('waiting', 'answering')").bind(businessId, conversationId).run();
        await env.DB.prepare("UPDATE social_collab_invite SET conversation_id = NULL, message_id = NULL WHERE business_id = ? AND conversation_id = ?").bind(businessId, conversationId).run();
    }
    return { messages: msgs.length, files: keys.length, kept_block: !!conv.blocked };
}

// Everything the inbox holds for one connection. Exported so the Phase 2 connect code can call it.
export async function deleteInboxConnectionData(env, businessId, connectionId) {
    const convs = (await env.DB.prepare("SELECT id FROM social_inbox_conversation WHERE business_id = ? AND connection_id = ?").bind(businessId, connectionId).all()).results || [];
    const msgs = (await env.DB.prepare("SELECT attachments FROM social_inbox_message WHERE business_id = ? AND conversation_id IN (SELECT id FROM social_inbox_conversation WHERE business_id = ? AND connection_id = ?)").bind(businessId, businessId, connectionId).all()).results || [];
    const keys = msgs.flatMap((m) => keysOf(m.attachments));
    await deleteKeys(env, keys);
    await eraseRedesignForConversations(env, businessId, convs.map((c) => c.id));
    await deleteCommentsOfConnection(env, businessId, connectionId);
    const sub = "(SELECT id FROM social_inbox_conversation WHERE business_id = ? AND connection_id = ?)";
    await env.DB.batch([
        env.DB.prepare("DELETE FROM social_inbox_event WHERE business_id = ? AND connection_id = ?").bind(businessId, connectionId),
        env.DB.prepare("DELETE FROM social_inbox_draft WHERE business_id = ? AND conversation_id IN " + sub).bind(businessId, businessId, connectionId),
        env.DB.prepare("DELETE FROM social_inbox_message WHERE business_id = ? AND conversation_id IN " + sub).bind(businessId, businessId, connectionId),
        env.DB.prepare("DELETE FROM social_inbox_conversation WHERE business_id = ? AND connection_id = ?").bind(businessId, connectionId)
    ]);
    if (await collabTablesThere(env)) {
        await env.DB.prepare("DELETE FROM social_collab_invite WHERE business_id = ? AND connection_id = ?").bind(businessId, connectionId).run();
        await env.DB.prepare("DELETE FROM social_collab_check WHERE business_id = ? AND connection_id = ?").bind(businessId, connectionId).run();
        await env.DB.prepare("DELETE FROM social_collab_log WHERE business_id = ? AND connection_id = ?").bind(businessId, connectionId).run();
    }
    return { conversations: convs.length, messages: msgs.length, files: keys.length };
}

// ---- Meta's data deletion request ------------------------------------------------------------------
function b64urlBytes(s) {
    let t = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
    while (t.length % 4) { t += "="; }
    const bin = atob(t), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) { out[i] = bin.charCodeAt(i); }
    return out;
}
const hex = (bytes) => Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
async function parseSignedRequest(secret, signed) {
    const parts = String(signed || "").split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) { return null; }
    try {
        const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
        const want = hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(parts[1]))));
        if (!safeEqual(hex(b64urlBytes(parts[0])), want)) { return null; }
        const payload = JSON.parse(new TextDecoder().decode(b64urlBytes(parts[1])));
        if (payload && payload.algorithm && String(payload.algorithm).toUpperCase() !== "HMAC-SHA256") { return null; }
        return payload || null;
    } catch (e) { return null; }
}
function jsonResponse(obj, status) {
    return new Response(JSON.stringify(obj), { status: status || 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

export async function inboxDeletionPost(request, env, deps) {
    const secret = String((env && env.SOCIAL_META_APP_SECRET) || "").trim();
    if (!secret) { console.log("social deletion callback: refused 503, SOCIAL_META_APP_SECRET is not set"); return plain(NA_EN, 503); }
    try {
        const text = await request.text();
        if (text.length > 20000) { console.log("social deletion callback: refused 413, body " + text.length + " characters"); return plain("Too large", 413); }
        let signed = "";
        if (text.trim().charAt(0) === "{") { try { signed = String(JSON.parse(text).signed_request || ""); } catch (e) { signed = ""; console.log("social deletion callback: the JSON body could not be read"); } }
        else { signed = String(new URLSearchParams(text).get("signed_request") || ""); }
        const payload = await parseSignedRequest(secret, signed);
        if (!payload) { console.log("social deletion callback: refused 401, the signed request did not check out (" + (signed ? "present" : "missing") + ")"); return plain("Bad signature", 401); }
        if (payload.user_id === undefined || payload.user_id === null || payload.user_id === "") { console.log("social deletion callback: refused 400, the signed request has no user_id"); return plain("Bad request", 400); }
        return await inboxDeletionFor(env, deps, String(payload.user_id));
    } catch (e) {
        logFail("deletion request", e);
        return plain("Error handling the deletion request", 500);
    }
}

// What a verified deletion request does, whichever door it came through (the admin door above, Apex Social's secret; the Lead
// Sync deletion callback in worker/index.js, which answers for lead data AND social data with one call). Throws on a database error.
export async function inboxDeletionFor(env, deps, userId) {
    if (!(await inboxReady(env))) { console.log("social deletion: refused 503, the inbox tables are not ready"); return plain(NA_EN, 503); }
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(userId)) { console.log("social deletion: refused 400, the user id is not the expected shape (length " + String(userId).length + ")"); return plain("Bad request", 400); }
    const removed = await eraseSocialForUser(env, deps, userId);
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const code = hex(bytes);
    await env.DB.prepare("INSERT INTO social_inbox_deletion (code, connections_removed, created_at) VALUES (?, ?, ?)").bind(code, removed, iso(nowOf(deps))).run();
    return jsonResponse({ url: ORIGIN + "/api/social/meta/deletion-status/" + code, confirmation_code: code });
}

// Erases the social data of every CLIENT business that this Facebook user connected; returns how many connections went.
// userId must already match /^[A-Za-z0-9_-]{1,80}$/ and the inbox tables must be ready (the callers check both).
export async function eraseSocialForUser(env, deps, userId) {
    // Whose data: (1) a business whose connection this Facebook user granted on the Connect screen (social_connect_grant.fb_user_id),
    // (2) UNPROVEN, kept from Phase 1: a connection whose connected_by holds the Meta user id. Each match is erased through
    // eraseSocialBusiness, scoped by that connection's OWN business_id. Apex's own business is never removed by a callback.
    const lib = { deleteInboxConnectionData };
    const done = new Set();
    let removed = 0;
    const grantsThere = !!(await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'social_connect_grant'").first());
    if (grantsThere) {
        const grants = (await env.DB.prepare("SELECT business_id, MAX(CASE WHEN revoked_at IS NULL THEN 1 ELSE 0 END) live, COUNT(*) n FROM social_connect_grant WHERE fb_user_id = ? AND business_id <> ? GROUP BY business_id LIMIT 20").bind(userId, INBOX_BUSINESS).all()).results || [];
        for (const g of grants) {
            if (Number(g.live) === 1) {
                const r = await eraseSocialBusiness(env, lib, g.business_id, nowOf(deps));
                if (r.ok) { removed += r.connections; done.add(g.business_id); } else { console.log("social deletion: the erase of business " + g.business_id + " was refused (not on the client list); its data was NOT erased"); }
            } else {
                // an earlier grant that someone else has since replaced: only this person's own grant rows go
                await env.DB.prepare("DELETE FROM social_connect_grant WHERE business_id = ? AND fb_user_id = ?").bind(g.business_id, userId).run();
            }
        }
    }
    const rows = (await env.DB.prepare("SELECT DISTINCT business_id FROM social_connection WHERE connected_by = ? AND business_id <> ? LIMIT 20").bind(userId, INBOX_BUSINESS).all()).results || [];
    for (const r of rows) {
        if (done.has(r.business_id)) { continue; }
        const e = await eraseSocialBusiness(env, lib, r.business_id, nowOf(deps), { keepConnectionRows: true });
        if (e.ok) { removed += e.connections; } else { console.log("social deletion: the erase of business " + r.business_id + " was refused (not on the client list); its data was NOT erased"); }
    }
    console.log("social deletion: " + removed + " connections removed");
    return removed;
}

function easternDate(stamp) {
    const d = new Date(String(stamp || "").replace(" ", "T") + (/[Zz]|[+-]\d\d:?\d\d$/.test(String(stamp)) ? "" : "Z"));
    if (isNaN(d.getTime())) { return ""; }
    const p = {};
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).forEach((x) => { p[x.type] = x.value; });
    return p.month + "/" + p.day + "/" + p.year;
}
export async function inboxDeletionStatus(code, env) {
    if (!/^[a-f0-9]{32}$/.test(String(code || ""))) { return plain("Not found", 404); }
    let row = null;
    try { row = await env.DB.prepare("SELECT created_at, connections_removed FROM social_inbox_deletion WHERE code = ?").bind(code).first(); } catch (e) { row = null; logFail("deletion status lookup", e); }
    const day = row ? easternDate(row.created_at) : "";
    let en = "No deletion request was found for this code.", pt = "Nenhum pedido de exclus&atilde;o foi encontrado para este c&oacute;digo.";
    if (day && Number(row.connections_removed) > 0) {
        en = "Your Facebook and Instagram connection data was deleted on " + day + ".";
        pt = "Os dados da sua conex&atilde;o com o Facebook e o Instagram foram apagados em " + day + ".";
    } else if (day) {
        en = "We received your deletion request on " + day + ". We found no stored Facebook or Instagram connection for this account.";
        pt = "Recebemos o seu pedido de exclus&atilde;o em " + day + ". N&atilde;o encontramos nenhuma conex&atilde;o do Facebook ou do Instagram guardada para esta conta.";
    }
    const html = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"robots\" content=\"noindex\"><title>Apex</title></head><body><p>" + en + "</p><p>" + pt + "</p></body></html>";
    return new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" } });
}
