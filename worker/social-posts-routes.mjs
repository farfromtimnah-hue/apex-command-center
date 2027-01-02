// Staff routes of the Apex Post Scheduler (Phase 1, Apex only). Modelled on handleBsSocial in
// worker/index.js: authenticate, bsIsStaff else 403. The business comes from socialBusinessOf(user)
// and never from the address or the body. Everything the handler needs from index.js is passed in:
//   deps = { authenticate, bsIsStaff, jsonOk, jsonErr, jsonErr2, actorName, cors?, now?, linkSecret,
//            businessOf? (tests and Phase 2 only) }
// Post text, notes and alt text are data. They are stored and returned as plain strings, never acted on.

import { socialBusinessOf, socialGate, clientActor, SCHEDULER_BUSINESS, CLIENT_UPLOAD_BYTES_CAP, faultReply } from "./social-business.mjs";
import { youtubeCanUpload } from "./social-youtube-scopes.mjs";
import { withYoutube } from "./social-youtube-publish.mjs";
import { FORMATS, FORMAT_NETWORK, YT_FORMAT, YT_PRIVACY, cleanTitle, hasAngle, utf8Bytes, ZONE, DAILY_CAP_DEFAULT, DAILY_CAP_MAX, RETRY_CAP_MS, LIMITS, cleanCaption, parseIdList, orderMedia, easternToUtc, easternText, formatEastern12, checkLeadTime, approvalHash, isHumanApprover, validateItem, reasonOf, kidsAnswerOf } from "./social-publish.mjs";
import { handleBoost, boostChips } from "./social-ads.mjs";
import { sniffMedia, fingerprint, sha256Bytes, signMediaLink, verifyMediaLink, MEDIA_LIMITS, mediaKey } from "./social-media.mjs";

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const POST_HOSTS = ["facebook.com", "www.facebook.com", "m.facebook.com", "fb.watch", "fb.com", "www.fb.com", "instagram.com", "www.instagram.com", "youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"];
const METHODS = { list: "GET", "media-file": "GET", "public-media": "GET", "boost-options": "GET" };
const LIMITED = ["media-start", "media-part", "media-finish", "create", "schedule", "rhythm", "focus", "boost-options", "boost-preview", "boost-create"];
const TERMINAL = ["canceled", "published"];
const EDITABLE = ["draft", "scheduled", "held", "failed", "retry"];
const CANCELABLE = ["draft", "scheduled", "preparing", "retry", "held", "failed", "unknown"];   // unknown: a person checked the account and it did not go out
const bad = (deps) => deps.jsonErr2("Dados inválidos.", "Invalid data.", 400);
const isClientApprover = (text) => typeof text === "string" && /^client:[A-Za-z0-9._@+-]{1,80}$/.test(text);
const notFound = (deps) => deps.jsonErr2("Não encontrado.", "Not found.", 404);
const YT_DEFAULT_PRIVACY = "public";
const iso = (ms) => new Date(ms).toISOString();

// logStmt builds the log row without running it, so a save that must be all or nothing can put it in one env.DB.batch.
const logStmt = (env, biz, itemId, actor, event, detail, hash, ms) => env.DB.prepare("INSERT INTO sched_log (id, business_id, item_id, at, actor, event, detail, caption_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), biz, itemId || null, iso(ms), actor, event, detail ? String(detail).slice(0, 200) : null, hash || null);
async function log(env, biz, itemId, actor, event, detail, hash, ms) {
    await logStmt(env, biz, itemId, actor, event, detail, hash, ms).run();
}
const getItem = (env, biz, id) => env.DB.prepare("SELECT * FROM sched_item WHERE id = ? AND business_id = ?").bind(id, biz).first();
// The posting accounts: Instagram and Facebook. A YouTube channel is returned only when asked for (withYoutube): the rhythm,
// the focus setting and the generic item list are for Instagram and Facebook only.
const getConn = (env, biz, id, withYoutube) => env.DB.prepare("SELECT id, business_id, network, language, name, handle, account_id, state, sealed_token, sealed_refresh, scopes FROM social_connection WHERE id = ? AND business_id = ? AND network IN ('facebook', 'instagram'" + (withYoutube ? ", 'youtube'" : "") + ")").bind(id, biz).first();
// Two columns come from migrations/social_post_file_names_and_cover.sql: social_media.filename and sched_item.cover_ms.
// Until that migration is applied the Worker works as before (no file name, no cover frame). A yes is remembered; a no is asked again.
const COLS_READY = new WeakMap();
async function cols(env) {
    const have = COLS_READY.get(env.DB) || { filename: false, cover: false };
    if (!have.filename) { try { await env.DB.prepare("SELECT filename FROM social_media LIMIT 1").first(); have.filename = true; } catch (e) { /* not applied yet */ } }
    if (!have.cover) { try { await env.DB.prepare("SELECT cover_ms FROM sched_item LIMIT 1").first(); have.cover = true; } catch (e) { /* not applied yet */ } }
    COLS_READY.set(env.DB, have);
    return have;
}
const MEDIA_BASE = "id, business_id, kind, mime, bytes, width, height, alt_text, check_state";
async function mediaSel(env, more) { return MEDIA_BASE + (more ? ", " + more : "") + ((await cols(env)).filename ? ", filename" : ""); }
// A file name is shown as text only. Path pieces, control characters and long names are cut here, once.
export function cleanFileName(v) {
    if (typeof v !== "string") { return ""; }
    return v.replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, "").replace(/^.*[\\/]/, "").trim().slice(0, 200);
}
async function mediaFor(env, biz, ids) {
    if (!ids.length) { return []; }
    const rows = (await env.DB.prepare("SELECT " + (await mediaSel(env, "sha256")) + " FROM social_media WHERE business_id = ? AND id IN (" + ids.map(() => "?").join(",") + ")").bind(biz, ...ids).all()).results || [];
    return rows;
}
const cleanText = (v, max) => (typeof v === "string" ? cleanCaption(v).slice(0, max) : null);

function health(conn, env, biz) {
    if (conn.network === "youtube") {
        if (!conn.sealed_refresh || conn.state === "not_connected") { return "not_connected"; }
        if (conn.state === "needs_reconnect") { return "needs_reconnect"; }
        if (!youtubeCanUpload(conn)) { return "needs_upload_permission"; }
        return "ok";
    }
    const cred = !!conn.sealed_token || (biz === "apex" && !!env.SOCIAL_META_PUBLISH_TOKEN);
    if (!cred || conn.state === "not_connected") { return "not_connected"; }
    if (["needs_reconnect", "missing_scope", "blocked_by_meta"].includes(conn.state)) { return conn.state; }
    if (!conn.account_id) { return "no_account_id"; }
    return "ok";
}
function itemOut(r, marked, yt) {
    const reason = r.error_code ? reasonOf(r.error_code) : null;
    return {
        id: r.id, group_id: r.group_id, connection_id: r.connection_id, format: r.format, caption: r.caption,
        media_ids: parseIdList(r.media_ids), alt_texts: (() => { try { const v = JSON.parse(r.alt_texts || "[]"); return Array.isArray(v) ? v : []; } catch (e) { return []; } })(),
        scheduled_for_ms: r.scheduled_for_ms, scheduled_local: r.scheduled_local, time12: r.scheduled_for_ms ? formatEastern12(r.scheduled_for_ms) : null,
        status: r.status, approved_by: r.approved_by, approved_at: r.approved_at, post_url: r.post_url, published_at: r.published_at,
        error_code: r.error_code, reason, unknown_outcome: !!r.unknown_outcome, attempts: r.attempts, next_attempt_at: r.next_attempt_at, updated_at: r.updated_at,
        reapprove: !!(marked && marked.has(r.id) && r.status === "draft"), cover_ms: Number(r.cover_ms) || 0,
        yt: r.format === YT_FORMAT && yt ? { title: yt.title, privacy: yt.privacy, synthetic: !!yt.synthetic, made_for_kids: kidsAnswerOf(yt.made_for_kids) === null ? null : kidsAnswerOf(yt.made_for_kids) === 1 } : null
    };
}
// The video settings of YouTube items, by item id. Only asked when there is a YouTube item (so a business before the migration never queries it).
async function ytRows(env, biz, rows) {
    const ids = rows.filter((r) => r.format === YT_FORMAT).map((r) => r.id);
    if (!ids.length) { return new Map(); }
    const where = " FROM sched_youtube_post WHERE business_id = ? AND item_id IN (" + ids.map(() => "?").join(",") + ")";
    try {
        const list = (await env.DB.prepare("SELECT item_id, title, privacy, synthetic, made_for_kids" + where).bind(biz, ...ids).all()).results || [];
        return new Map(list.map((x) => [x.item_id, x]));
    } catch (e) {
        // The made_for_kids column may not exist yet (migration 2027-01-02_youtube_made_for_kids.sql): read without it, every video then reads as "not answered".
        console.error("social posts: reading the YouTube settings with made_for_kids failed for " + ids.length + " item(s); reading without it");
    }
    try {
        const list = (await env.DB.prepare("SELECT item_id, title, privacy, synthetic" + where).bind(biz, ...ids).all()).results || [];
        return new Map(list.map((x) => [x.item_id, x]));
    } catch (e) { return new Map(); }
}
async function outOf(env, biz, r, marked) { return itemOut(r, marked, (await ytRows(env, biz, [r])).get(r.id)); }
// A write of the "Made for kids" answer failed. Says which statement, why, and that nothing was saved (the batch is all or none).
const kidsWriteFailed = (deps, e, what) => {
    const missing = /made_for_kids/i.test(String(e && e.message));
    console.error("made for kids save failed: " + what + (missing ? " (column missing)" : ""));
    return deps.jsonErr2(
        missing ? "Não foi possível salvar a resposta de \"Feito para crianças\": a coluna made_for_kids ainda não existe no banco (falta aplicar a migração 2027-01-02_youtube_made_for_kids.sql). Nada foi salvo." : "Não foi possível salvar a resposta de \"Feito para crianças\" (" + what + "). Nada foi salvo.",
        missing ? "Could not save the \"Made for kids\" answer: the made_for_kids column is not in the database yet (migration 2027-01-02_youtube_made_for_kids.sql has not been applied). Nothing was saved." : "Could not save the \"Made for kids\" answer (" + what + "). Nothing was saved.",
        503, { field: "made_for_kids", column_missing: missing });
};
const ytTableReady = async (env, biz) => { try { await env.DB.prepare("SELECT 1 AS ok FROM sched_youtube_post WHERE business_id = ? LIMIT 1").bind(biz).first(); return true; } catch (e) { return false; } };
const ytOf = (env, biz, id) => env.DB.prepare("SELECT * FROM sched_youtube_post WHERE item_id = ? AND business_id = ?").bind(id, biz).first();
// The item with its video settings on it: the shape validateItem and approvalHash read.
async function withYt(env, biz, row) { return row.format === YT_FORMAT ? withYoutube(row, await ytOf(env, biz, row.id)) : row; }
// "Moved, needs approval again" is kept in the log that already exists: an approved post that was edited or moved gets an
// 'edit' row saying "changed, approve again", and an 'approve' row after it clears the mark. Nothing new is stored.
async function reapproveRows(env, biz) {
    return (await env.DB.prepare("SELECT i.* FROM sched_item i WHERE i.business_id = ? AND i.status = 'draft' AND i.scheduled_for_ms IS NOT NULL AND EXISTS (SELECT 1 FROM sched_log l WHERE l.business_id = i.business_id AND l.item_id = i.id AND l.event = 'edit' AND l.detail = 'changed, approve again' AND l.rowid > COALESCE((SELECT MAX(a.rowid) FROM sched_log a WHERE a.business_id = i.business_id AND a.item_id = i.id AND a.event = 'approve'), 0)) ORDER BY i.scheduled_for_ms, i.id LIMIT 100").bind(biz).all()).results || [];
}
// Old YouTube plans (Phase 2) are still listed if any were saved. Nothing publishes from this table: a YouTube video is a real item (format yt_short) with its settings in sched_youtube_post.
const YT = { titleMax: 100, descMax: 5000, languages: ["en", "pt"] };
async function youtubePlans(env, biz, from, to) {
    try {
        return ((await env.DB.prepare("SELECT id, group_id, connection_id, language, title, description, media_ids, scheduled_local, status FROM sched_youtube_plan WHERE business_id = ? AND ((scheduled_local >= ? AND scheduled_local < ?) OR scheduled_local IS NULL) ORDER BY scheduled_local, id LIMIT 100").bind(biz, from, to).all()).results || [])
            .map((r) => ({ id: r.id, group_id: r.group_id, connection_id: r.connection_id, language: r.language, title: r.title, description: r.description, media_ids: parseIdList(r.media_ids), scheduled_local: r.scheduled_local, status: r.status }));
    } catch (e) { return []; }
}
// ---- the rhythm (slots), the focus setting and the numbers behind the stars (Phase 3) ------------------------------------
// A slot is only a place on the calendar. Nothing here posts, schedules or approves anything.
const RH_TYPES = ["any", "reel", "clip", "tip", "carousel"];
const RH_MAX = 35;
const rhTable = async (env, biz) => { try { await env.DB.prepare("SELECT 1 AS ok FROM sched_rhythm_slot WHERE business_id = ? LIMIT 1").bind(biz).first(); await env.DB.prepare("SELECT 1 AS ok FROM sched_setting WHERE business_id = ? LIMIT 1").bind(biz).first(); return true; } catch (e) { return false; } };
async function rhythmOf(env, biz) {
    try {
        const slots = ((await env.DB.prepare("SELECT id, dow, time_local, content_type, scope FROM sched_rhythm_slot WHERE business_id = ? ORDER BY dow, time_local, position, id LIMIT 100").bind(biz).all()).results || []).map((r) => ({ id: r.id, dow: r.dow, time: r.time_local, type: r.content_type, scope: r.scope }));
        const mark = await env.DB.prepare("SELECT value FROM sched_setting WHERE business_id = ? AND key = 'rhythm_saved'").bind(biz).first();
        const focus = await env.DB.prepare("SELECT value FROM sched_setting WHERE business_id = ? AND key = 'focus'").bind(biz).first();
        return { rhythm: { saved: !!mark || slots.length > 0, slots }, focus: focus && focus.value ? focus.value : "instagram" };
    } catch (e) { return { rhythm: { saved: false, slots: [] }, focus: "instagram" }; }
}
// The newest reading of reach for each posted item of the month: Instagram "reach", Facebook "post_total_media_view_unique".
// The platform's own number wins over one added by hand, then the later day. A post with no reading is simply not listed.
async function statsOf(env, biz, from, to) {
    try {
        const list = (await env.DB.prepare("SELECT i.id AS item_id, m.value AS value, m.source AS source, m.day AS day FROM sched_item i JOIN social_connection c ON c.id = i.connection_id AND c.business_id = i.business_id JOIN social_post p ON p.business_id = i.business_id AND p.connection_id = i.connection_id AND p.platform_post_id = i.platform_post_id JOIN social_post_metric m ON m.business_id = p.business_id AND m.post_id = p.id AND m.part = '' AND ((c.network = 'instagram' AND m.metric = 'reach') OR (c.network = 'facebook' AND m.metric = 'post_total_media_view_unique')) WHERE i.business_id = ? AND i.status = 'published' AND i.scheduled_local >= ? AND i.scheduled_local < ? LIMIT 2000").bind(biz, from, to).all()).results || [];
        const out = {};
        for (const r of list) {
            const cur = out[r.item_id], better = !cur || (r.source === "api" && cur.source !== "api") || (r.source === cur.source && r.day > cur.day);
            if (better) { out[r.item_id] = { reach: Number(r.value), source: r.source, day: r.day }; }
        }
        return out;
    } catch (e) { return {}; }
}
const mediaOut = (m) => ({ id: m.id, kind: m.kind, mime: m.mime, bytes: m.bytes, width: m.width, height: m.height, alt_text: m.alt_text, check_state: m.check_state, filename: m.filename || null });

async function readBody(request, deps) {
    const len = Number(request.headers.get("Content-Length") || 0);
    if (len > 200000) { return null; }
    try { const v = await request.json(); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch (e) { return null; }
}

// ---- list -----------------------------------------------------------------------------------------------------
async function listAction(request, env, deps, biz, ms) {
    const q = new URL(request.url).searchParams;
    const month = q.get("month") || easternText(ms).slice(0, 7);
    if (!MONTH_RE.test(month)) { return bad(deps); }
    const [y, m] = month.split("-").map(Number);
    const next = m === 12 ? (y + 1) + "-01" : y + "-" + String(m + 1).padStart(2, "0");
    const items = (await env.DB.prepare("SELECT * FROM sched_item WHERE business_id = ? AND scheduled_local >= ? AND scheduled_local < ? AND status <> 'canceled' ORDER BY scheduled_for_ms, id LIMIT 500").bind(biz, month + "-01 00:00", next + "-01 00:00").all()).results || [];
    const unscheduled = (await env.DB.prepare("SELECT * FROM sched_item WHERE business_id = ? AND scheduled_for_ms IS NULL AND status = 'draft' ORDER BY created_at DESC LIMIT 50").bind(biz).all()).results || [];
    const needs = (await env.DB.prepare("SELECT * FROM sched_item WHERE business_id = ? AND status IN ('failed', 'unknown', 'held') ORDER BY updated_at DESC LIMIT 50").bind(biz).all()).results || [];
    const marks = await reapproveRows(env, biz), marked = new Set(marks.map((r) => r.id));
    const conns = (await env.DB.prepare("SELECT c.id, c.network, c.language, c.name, c.handle, c.account_id, c.state, c.sealed_token, a.posting_enabled, a.daily_cap FROM social_connection c LEFT JOIN sched_account a ON a.connection_id = c.id AND a.business_id = c.business_id WHERE c.business_id = ? AND c.network IN ('facebook', 'instagram') ORDER BY c.network DESC, c.language DESC").bind(biz).all()).results || [];
    const accounts = conns.map((c) => ({ id: c.id, network: c.network, language: c.language, name: c.name, handle: c.handle, health: health(c, env, biz), posting_enabled: !!c.posting_enabled, daily_cap: c.daily_cap || DAILY_CAP_DEFAULT }));
    const wanted = new Set(); [items, unscheduled, needs, marks].forEach((l) => l.forEach((r) => parseIdList(r.media_ids).forEach((id) => wanted.add(id))));
    const media = (await env.DB.prepare("SELECT " + (await mediaSel(env)) + " FROM social_media WHERE business_id = ? AND check_state = 'ok' ORDER BY created_at DESC LIMIT 60").bind(biz).all()).results || [];
    const have = new Set(media.map((x) => x.id));
    const extra = [...wanted].filter((id) => !have.has(id));
    const more = extra.length ? await mediaFor(env, biz, extra) : [];
    // YouTube accounts carry their own health (can the stored sign in upload?) and the same posting switch as the others.
    const ytAccounts = ((await env.DB.prepare("SELECT c.id, c.business_id, c.network, c.language, c.name, c.handle, c.account_id, c.state, c.sealed_refresh, c.scopes, a.posting_enabled, a.daily_cap FROM social_connection c LEFT JOIN sched_account a ON a.connection_id = c.id AND a.business_id = c.business_id WHERE c.business_id = ? AND c.network = 'youtube' ORDER BY c.language").bind(biz).all()).results || [])
        .map((c) => ({ id: c.id, network: "youtube", language: c.language, name: c.name, handle: c.handle, state: c.state, health: health(c, env, biz), can_post: youtubeCanUpload(c) && !!c.sealed_refresh && c.state !== "needs_reconnect", posting_enabled: !!c.posting_enabled, daily_cap: c.daily_cap || DAILY_CAP_DEFAULT }));
    const ytPlans = await youtubePlans(env, biz, month + "-01 00:00", next + "-01 00:00");
    const ytMap = await ytRows(env, biz, items.concat(unscheduled, needs, marks));
    const rh = await rhythmOf(env, biz), stats = await statsOf(env, biz, month + "-01 00:00", next + "-01 00:00");
    return deps.jsonOk({
        youtube_accounts: ytAccounts, youtube_plans: ytPlans, youtube_ready: await ytTableReady(env, biz), rhythm: rh.rhythm, focus: rh.focus, stats,
        month, now_ms: ms, publishing_enabled: env.SOCIAL_PUBLISH_ENABLED === "1", zone: ZONE,
        items: items.map((r) => itemOut(r, marked, ytMap.get(r.id))), unscheduled: unscheduled.map((r) => itemOut(r, marked, ytMap.get(r.id))),
        needs_you: { items: needs.map((r) => itemOut(r, marked, ytMap.get(r.id))), reapprove: marks.map((r) => itemOut(r, marked, ytMap.get(r.id))), accounts: accounts.concat(ytAccounts).filter((a) => ["needs_reconnect", "missing_scope", "blocked_by_meta", "needs_upload_permission"].includes(a.health)).map((a) => ({ id: a.id, name: a.name, network: a.network, language: a.language, health: a.health, reason: reasonOf(a.health === "blocked_by_meta" ? "blocked_by_meta" : a.health) })) },
        accounts, media: media.concat(more).map(mediaOut), formats: FORMATS,
        boosts: await boostChips(env, biz)
    });
}

// ---- create and update -----------------------------------------------------------------------------------------
function timeFrom(text) {
    if (text === undefined || text === null || text === "") { return { ok: true, ms: null, local: null }; }
    const r = easternToUtc(text);
    return r.ok ? r : { ok: false, reason: r.reason };
}
const timeRefused = (deps, r) => r.reason === "nonexistent"
    ? deps.jsonErr2("Esse horário não existe neste dia (mudança do horário de verão).", "That time does not exist on this day (clock change).", 400)
    : deps.jsonErr2("Data ou hora inválida.", "Invalid date or time.", 400);

async function checkItemInput(env, deps, biz, raw, base) {
    // base: the stored row for an update, or null. Returns {error:Response} or {value}.
    const v = {};
    const has = (k) => raw[k] !== undefined;
    const connId = has("connection_id") ? raw.connection_id : base && base.connection_id;
    if (typeof connId !== "string" || !ID_RE.test(connId)) { return { error: bad(deps) }; }
    const format = has("format") ? raw.format : base && base.format;
    if (!FORMATS.includes(format) || (format === YT_FORMAT && !base)) { return { error: bad(deps) }; }   // a YouTube video is made only through the youtube list
    const conn = await getConn(env, biz, connId, format === YT_FORMAT);
    if (!conn) { return { error: bad(deps) }; }
    v.connection_id = connId; v.conn = conn;
    v.format = format;
    const caption = has("caption") ? raw.caption : base ? base.caption : "";
    if (typeof caption !== "string" || caption.length > 10000) { return { error: bad(deps) }; }
    v.caption = cleanCaption(caption);
    const ids = has("media_ids") ? raw.media_ids : base ? parseIdList(base.media_ids) : [];
    if (!Array.isArray(ids) || ids.length > MEDIA_LIMITS.perPostMax || !ids.every((x) => typeof x === "string" && ID_RE.test(x)) || new Set(ids).size !== ids.length) { return { error: bad(deps) }; }
    const rowsFound = await mediaFor(env, biz, ids);
    if (rowsFound.length !== ids.length) { return { error: bad(deps) }; }
    v.media_ids = ids;
    let alts = has("alt_texts") ? raw.alt_texts : base ? (() => { try { return JSON.parse(base.alt_texts || "[]"); } catch (e) { return []; } })() : [];
    if (!Array.isArray(alts) || alts.length > ids.length || !alts.every((x) => typeof x === "string" && x.length <= 1000)) { return { error: bad(deps) }; }
    v.alt_texts = ids.map((_, i) => cleanText(alts[i] || "", 400) || "");
    // The cover frame of an Instagram reel, in milliseconds (Graph API thumb_offset). Only a reel has one.
    const coverRaw = has("cover_ms") ? raw.cover_ms : base ? (Number(base.cover_ms) || 0) : 0;
    if (!Number.isInteger(coverRaw) || coverRaw < 0 || coverRaw > 3600000 || (coverRaw > 0 && format !== "ig_reel")) { return { error: bad(deps) }; }
    if (coverRaw > 0 && !(await cols(env)).cover) { return { error: deps.jsonErr2("O quadro de capa ainda não está disponível.", "The cover frame is not available yet.", 409, { available: false }) }; }
    v.cover_ms = coverRaw;
    if (has("scheduled_local")) {
        const tm = timeFrom(raw.scheduled_local);
        if (!tm.ok) { return { error: timeRefused(deps, tm) }; }
        v.scheduled_for_ms = tm.ms; v.scheduled_local = tm.local;
    } else if (base) { v.scheduled_for_ms = base.scheduled_for_ms; v.scheduled_local = base.scheduled_local; }
    else { v.scheduled_for_ms = null; v.scheduled_local = null; }
    return { value: v };
}

async function createAction(env, deps, biz, body, actor, ms) {
    if (!body || !Array.isArray(body.items) || body.items.length > 6 || (body.items.length < 1 && !(Array.isArray(body.youtube) && body.youtube.length))) { return bad(deps); }
    const title = body.title === undefined ? "" : cleanText(body.title, 120), notes = body.notes === undefined ? "" : cleanText(body.notes, 500);
    if (title === null || notes === null) { return bad(deps); }
    const groupTime = body.scheduled_local;
    const checked = [];
    for (const raw of body.items) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) { return bad(deps); }
        const input = Object.assign({}, raw); if (input.scheduled_local === undefined && groupTime !== undefined) { input.scheduled_local = groupTime; }
        const r = await checkItemInput(env, deps, biz, input, null);
        if (r.error) { return r.error; }
        checked.push(r.value);
    }
    // YouTube videos (real items since 2026-12-30): checked completely before anything is saved, so a refusal leaves nothing behind.
    const videos = [];
    if (body.youtube !== undefined) {
        if (!Array.isArray(body.youtube) || body.youtube.length > 2) { return bad(deps); }
        if (body.youtube.length && !(await ytTableReady(env, biz))) { return deps.jsonErr2("YouTube ainda não está disponível.", "YouTube is not available yet.", 409, { available: false }); }
        const gt = timeFrom(groupTime);
        if (!gt.ok) { return timeRefused(deps, gt); }
        for (const y of body.youtube) {
            if (!y || typeof y !== "object" || Array.isArray(y) || !YT.languages.includes(y.language) || videos.some((p) => p.language === y.language)) { return bad(deps); }
            if (typeof y.title !== "string" || (y.description !== undefined && typeof y.description !== "string") || (y.description || "").length > YT.descMax + 100) { return bad(deps); }
            const ttl = cleanTitle(y.title), desc = cleanCaption(y.description || "");
            if (!ttl || Array.from(ttl).length > YT.titleMax || utf8Bytes(desc) > YT.descMax || hasAngle(ttl) || hasAngle(desc)) { return bad(deps); }
            // Public is the default: everything posted is on purpose. Unlisted or private only when a person chose it.
            const privacy = y.privacy === undefined ? YT_DEFAULT_PRIVACY : y.privacy;
            if (!YT_PRIVACY.includes(privacy) || (y.synthetic !== undefined && typeof y.synthetic !== "boolean")) {
                await log(env, biz, null, actor, "error", "yt create refused: privacy " + String(y.privacy).slice(0, 40), null, ms);
                return bad(deps);
            }
            // "Made for kids": true, false, or left out (a draft not yet answered). NO default. Scheduling refuses a video with no answer.
            if (y.made_for_kids !== undefined && y.made_for_kids !== null && typeof y.made_for_kids !== "boolean") {
                await log(env, biz, null, actor, "error", "yt create refused: made_for_kids is a " + typeof y.made_for_kids + ", not true or false", null, ms);
                return deps.jsonErr2("\"Feito para crianças\" deve ser Sim ou Não.", "\"Made for kids\" must be Yes or No.", 400, { field: "made_for_kids", language: y.language });
            }
            const conn = await env.DB.prepare("SELECT id FROM social_connection WHERE business_id = ? AND network = 'youtube' AND language = ?").bind(biz, y.language).first();
            if (!conn) { return bad(deps); }
            // The file comes from the video's own list, or from the same language's other post.
            const mine = checked.find((c) => c.conn.language === y.language);
            const ids = Array.isArray(y.media_ids) ? y.media_ids : mine ? mine.media_ids : null;
            if (!ids || ids.length !== 1 || typeof ids[0] !== "string" || !ID_RE.test(ids[0])) { return bad(deps); }
            if ((await mediaFor(env, biz, ids)).length !== 1) { return bad(deps); }
            videos.push({ language: y.language, title: ttl, description: desc, privacy, synthetic: y.synthetic === true, kids: y.made_for_kids === true ? 1 : y.made_for_kids === false ? 0 : null, connection_id: conn.id, media_ids: ids, local: gt.local, ms: gt.ms });
        }
    }
    // One env.DB.batch: the group, its items, their log rows and the YouTube videos are all saved or none are (S2).
    // group_id: the window of a saved draft group was opened again. The group keeps its id; its old drafts (and only drafts) are
    // replaced by what the window now holds, in this same batch. A scheduled or posted sibling is never touched.
    let groupId = crypto.randomUUID();
    const stmts = [];
    if (body.group_id !== undefined) {
        if (typeof body.group_id !== "string" || !ID_RE.test(body.group_id)) { return bad(deps); }
        if (!(await env.DB.prepare("SELECT id FROM sched_group WHERE id = ? AND business_id = ?").bind(body.group_id, biz).first())) { return notFound(deps); }
        groupId = body.group_id;
        const old = (await env.DB.prepare("SELECT id FROM sched_item WHERE group_id = ? AND business_id = ? AND status = 'draft'").bind(groupId, biz).all()).results || [];
        for (const o of old) {
            stmts.push(env.DB.prepare("UPDATE sched_item SET status = 'canceled', lock_until = NULL, updated_at = ? WHERE id = ? AND business_id = ? AND status = 'draft'").bind(iso(ms), o.id, biz));
            stmts.push(logStmt(env, biz, o.id, actor, "cancel", "draft replaced by the reopened window", null, ms));
        }
    } else {
        stmts.push(env.DB.prepare("INSERT INTO sched_group (id, business_id, title, notes, source, created_by, created_at) VALUES (?, ?, ?, ?, 'person', ?, ?)").bind(groupId, biz, title, notes, actor, iso(ms)));
    }
    const ids = [];
    for (const v of checked) {
        const id = crypto.randomUUID();
        ids.push(id);
        stmts.push(env.DB.prepare("INSERT INTO sched_item (id, business_id, group_id, connection_id, format, caption, media_ids, alt_texts, scheduled_for_ms, scheduled_local, tz, status, source, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'person', ?, ?, ?)")
            .bind(id, biz, groupId, v.connection_id, v.format, v.caption, JSON.stringify(v.media_ids), JSON.stringify(v.alt_texts), v.scheduled_for_ms, v.scheduled_local, ZONE, actor, iso(ms), iso(ms)));
        if (v.cover_ms > 0) { stmts.push(env.DB.prepare("UPDATE sched_item SET cover_ms = ? WHERE id = ? AND business_id = ?").bind(v.cover_ms, id, biz)); }
        stmts.push(logStmt(env, biz, id, actor, "create", v.connection_id + " " + v.format, null, ms));
    }
    const ytIds = [];
    for (const p of videos) {
        const id = crypto.randomUUID();
        ytIds.push(id);
        stmts.push(env.DB.prepare("INSERT INTO sched_item (id, business_id, group_id, connection_id, format, caption, media_ids, alt_texts, scheduled_for_ms, scheduled_local, tz, status, source, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'person', ?, ?, ?)")
            .bind(id, biz, groupId, p.connection_id, YT_FORMAT, p.description, JSON.stringify(p.media_ids), JSON.stringify([""]), p.ms, p.local, ZONE, actor, iso(ms), iso(ms)));
        stmts.push(env.DB.prepare("INSERT INTO sched_youtube_post (item_id, business_id, title, privacy, synthetic, made_for_kids, put_started, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)").bind(id, biz, p.title, p.privacy, p.synthetic ? 1 : 0, p.kids, iso(ms), iso(ms)));
        stmts.push(logStmt(env, biz, id, actor, "create", p.connection_id + " " + YT_FORMAT, null, ms));
        if (p.privacy !== YT_DEFAULT_PRIVACY) { stmts.push(logStmt(env, biz, id, actor, "yt_privacy", "chosen on purpose: " + p.privacy, null, ms)); }
    }
    try { await env.DB.batch(stmts); }
    catch (e) { if (videos.length) { return kidsWriteFailed(deps, e, "create " + videos.length + " YouTube video" + (videos.length === 1 ? "" : "s")); } throw e; }
    const out = [];
    for (const id of ids) { out.push(itemOut(await getItem(env, biz, id))); }
    const outYt = [];
    for (const id of ytIds) { outYt.push(await outOf(env, biz, await getItem(env, biz, id))); }
    return deps.jsonOk({ group_id: groupId, items: out, youtube: outYt });
}

async function updateAction(env, deps, biz, body, actor, ms) {
    if (!body || typeof body.item_id !== "string" || !ID_RE.test(body.item_id)) { return bad(deps); }
    const row = await getItem(env, biz, body.item_id);
    if (!row) { return notFound(deps); }
    if (!EDITABLE.includes(row.status)) { return deps.jsonErr2("Este post não pode mais ser editado.", "This post can no longer be edited.", 409); }
    const r = await checkItemInput(env, deps, biz, body, row);
    if (r.error) { return r.error; }
    const v = r.value;
    // A YouTube video also carries a title, who can see it and the AI mark; they are part of what the person approved.
    let yt = null, ytNew = null;
    if (row.format === YT_FORMAT) {
        yt = await ytOf(env, biz, row.id);
        if (!yt) { return bad(deps); }
        ytNew = { title: yt.title, privacy: yt.privacy, synthetic: yt.synthetic ? 1 : 0, kids: kidsAnswerOf(yt.made_for_kids) };
        if (body.yt_title !== undefined) { const ttl = typeof body.yt_title === "string" ? cleanTitle(body.yt_title) : ""; if (!ttl || Array.from(ttl).length > YT.titleMax || hasAngle(ttl)) { return bad(deps); } ytNew.title = ttl; }
        if (body.yt_privacy !== undefined) { if (!YT_PRIVACY.includes(body.yt_privacy)) { await log(env, biz, row.id, actor, "error", "yt edit refused: privacy " + String(body.yt_privacy).slice(0, 40), null, ms); return bad(deps); } ytNew.privacy = body.yt_privacy; }
        if (body.yt_synthetic !== undefined) { if (typeof body.yt_synthetic !== "boolean") { return bad(deps); } ytNew.synthetic = body.yt_synthetic ? 1 : 0; }
        // Only a real Yes or No is stored. Leaving it out keeps the answer as it is (a video never answered stays unanswered).
        if (body.yt_made_for_kids !== undefined) {
            if (typeof body.yt_made_for_kids !== "boolean") {
                await log(env, biz, row.id, actor, "error", "yt edit refused: yt_made_for_kids is a " + (body.yt_made_for_kids === null ? "null" : typeof body.yt_made_for_kids) + ", not true or false", null, ms);
                return deps.jsonErr2("\"Feito para crianças\" deve ser Sim ou Não.", "\"Made for kids\" must be Yes or No.", 400, { field: "made_for_kids", item_id: row.id });
            }
            ytNew.kids = body.yt_made_for_kids ? 1 : 0;
        }
        if (utf8Bytes(v.caption) > YT.descMax || hasAngle(v.caption)) { return bad(deps); }
    }
    const kidsChanged = !!ytNew && ytNew.kids !== kidsAnswerOf(yt.made_for_kids);
    const ytChanged = !!ytNew && (ytNew.title !== yt.title || ytNew.privacy !== yt.privacy || ytNew.synthetic !== (yt.synthetic ? 1 : 0) || kidsChanged);
    const changed = ytChanged || v.connection_id !== row.connection_id || v.format !== row.format || v.caption !== cleanCaption(row.caption) || JSON.stringify(v.media_ids) !== JSON.stringify(parseIdList(row.media_ids)) || v.scheduled_for_ms !== row.scheduled_for_ms || v.cover_ms !== (Number(row.cover_ms) || 0);
    const reset = !!row.approved_by && changed;
    // The answer is written FIRST and alone: if its column is missing nothing else has been changed, and the person is told so. A later
    // refusal of the edit leaves an answer that no longer matches the approved hash, so the video is held, never posted on a guess.
    if (kidsChanged) {
        try { await env.DB.prepare("UPDATE sched_youtube_post SET made_for_kids = ?, updated_at = ? WHERE item_id = ? AND business_id = ?").bind(ytNew.kids, iso(ms), row.id, biz).run(); }
        catch (e) { return kidsWriteFailed(deps, e, "edit of item " + row.id); }
    }
    const res = await env.DB.prepare("UPDATE sched_item SET connection_id = ?, format = ?, caption = ?, media_ids = ?, alt_texts = ?, scheduled_for_ms = ?, scheduled_local = ?, status = ?, approved_by = ?, approved_at = ?, approved_hash = ?, error_code = ?, error_text = ?, updated_at = ? WHERE id = ? AND business_id = ? AND status = ?")
        .bind(v.connection_id, v.format, v.caption, JSON.stringify(v.media_ids), JSON.stringify(v.alt_texts), v.scheduled_for_ms, v.scheduled_local, reset ? "draft" : row.status, reset ? null : row.approved_by, reset ? null : row.approved_at, reset ? null : row.approved_hash, reset ? null : row.error_code, reset ? null : row.error_text, iso(ms), row.id, biz, row.status).run();
    if (res.meta.changes !== 1) { return deps.jsonErr2("O post mudou. Abra de novo.", "The post changed. Open it again.", 409); }
    if (v.cover_ms !== (Number(row.cover_ms) || 0)) { await env.DB.prepare("UPDATE sched_item SET cover_ms = ? WHERE id = ? AND business_id = ?").bind(v.cover_ms, row.id, biz).run(); }
    if (ytChanged && ytNew.privacy !== yt.privacy) { await log(env, biz, row.id, actor, "yt_privacy", yt.privacy + " to " + ytNew.privacy, null, ms); }
    if (ytChanged) { await env.DB.prepare("UPDATE sched_youtube_post SET title = ?, privacy = ?, synthetic = ?, updated_at = ? WHERE item_id = ? AND business_id = ?").bind(ytNew.title, ytNew.privacy, ytNew.synthetic, iso(ms), row.id, biz).run(); }
    if (kidsChanged) { await log(env, biz, row.id, actor, "yt_made_for_kids", (kidsAnswerOf(yt.made_for_kids) === null ? "unanswered" : kidsAnswerOf(yt.made_for_kids) ? "yes" : "no") + " to " + (ytNew.kids ? "yes" : "no"), null, ms); }
    await log(env, biz, row.id, actor, "edit", reset ? "changed, approve again" : "edited", null, ms);
    return deps.jsonOk({ item: Object.assign(await outOf(env, biz, await getItem(env, biz, row.id)), { reapprove: reset }), approval_reset: reset });
}

// ---- schedule (the approval), cancel, duplicate --------------------------------------------------------------------
async function itemsOfRequest(env, biz, body) {
    if (body && typeof body.item_id === "string" && ID_RE.test(body.item_id)) { const r = await getItem(env, biz, body.item_id); return r ? [r] : []; }
    if (body && typeof body.group_id === "string" && ID_RE.test(body.group_id)) { return (await env.DB.prepare("SELECT * FROM sched_item WHERE group_id = ? AND business_id = ? ORDER BY created_at, id").bind(body.group_id, biz).all()).results || []; }
    return null;
}
async function scheduleAction(env, deps, biz, body, user, actor, ms) {
    const list = await itemsOfRequest(env, biz, body);
    if (list === null) { return bad(deps); }
    if (!list.length) { return notFound(deps); }
    // Who approves: a staff person's email for Apex; for a client business the client's own login ("client:<username>").
    // The publish tick checks it again against the real login before anything goes out.
    const approver = biz === SCHEDULER_BUSINESS ? user.email : (user.username ? clientActor(user) : "");
    if (biz === SCHEDULER_BUSINESS ? !isHumanApprover(approver) : !isClientApprover(approver)) { return deps.jsonErr2("Só uma pessoa conectada pode aprovar.", "Only a signed in person can approve.", 403); }
    const todo = list.filter((r) => ["draft", "held"].includes(r.status));
    if (!todo.length) { return deps.jsonErr2("Nada para agendar aqui.", "Nothing to schedule here.", 409); }
    const prepared = [];
    const warnings = [];
    for (const row of todo) {
        const conn = await getConn(env, biz, row.connection_id, row.format === YT_FORMAT);
        const media = orderMedia(row, await mediaFor(env, biz, parseIdList(row.media_ids)));
        const full = await withYt(env, biz, row);
        // Worker deployed before the migration: the row has no made_for_kids column at all (undefined, not null). Say THAT first, not "needs an answer".
        if (row.format === YT_FORMAT && full.yt_made_for_kids === null && (await ytOf(env, biz, row.id)) && (await ytOf(env, biz, row.id)).made_for_kids === undefined) {
            return kidsWriteFailed(deps, new Error("made_for_kids column missing"), "schedule of item " + row.id);
        }
        const v = validateItem(full, media, conn);
        if (!v.ok) { return deps.jsonErr2(v.errors[0].pt, v.errors[0].en, 400, { errors: v.errors, item_id: row.id }); }
        if (row.scheduled_for_ms === null || row.scheduled_for_ms === undefined) { return deps.jsonErr2("Escolha a data e a hora.", "Choose the date and time.", 400, { item_id: row.id }); }
        const lead = checkLeadTime(row.scheduled_for_ms, ms);
        if (!lead.ok) { return deps.jsonErr2(lead.reason === "past" ? "Esse horário já passou." : "Escolha um horário pelo menos 10 minutos adiante.", lead.reason === "past" ? "That time has passed." : "Choose a time at least 10 minutes ahead.", 400, { item_id: row.id }); }
        const acct = await env.DB.prepare("SELECT posting_enabled FROM sched_account WHERE connection_id = ? AND business_id = ?").bind(row.connection_id, biz).first();
        if (!acct || !acct.posting_enabled) { warnings.push({ item_id: row.id, code: "posting_off", pt: "A postagem está desligada para esta conta. Ligue antes do horário.", en: "Posting is off for this account. Switch it on before the time." }); }
        if (conn && conn.network === "youtube" && !youtubeCanUpload(conn)) { warnings.push({ item_id: row.id, code: "needs_upload_permission", pt: "Reconecte o YouTube para permitir a postagem antes do horário.", en: "Reconnect YouTube to allow posting before the time." }); }
        prepared.push({ row, hash: await approvalHash(full, media) });
    }
    for (const p of prepared) {
        const res = await env.DB.prepare("UPDATE sched_item SET status = 'scheduled', approved_by = ?, approved_at = ?, approved_hash = ?, error_code = NULL, error_text = NULL, attempts = 0, next_attempt_at = NULL, lock_until = NULL, container_id = NULL, unknown_outcome = 0, updated_at = ? WHERE id = ? AND business_id = ? AND status IN ('draft', 'held')")
            .bind(approver, iso(ms), p.hash, iso(ms), p.row.id, biz).run();
        if (res.meta.changes !== 1) { return deps.jsonErr2("O post mudou. Abra de novo.", "The post changed. Open it again.", 409); }
        await log(env, biz, p.row.id, actor, "approve", "scheduled", p.hash, ms);
    }
    const fresh = [];
    for (const p of prepared) { fresh.push(await outOf(env, biz, await getItem(env, biz, p.row.id))); }
    return deps.jsonOk({ items: fresh, warnings });
}

async function cancelAction(env, deps, biz, body, actor, ms) {
    const list = await itemsOfRequest(env, biz, body);
    if (list === null) { return bad(deps); }
    if (!list.length) { return notFound(deps); }
    let done = 0;
    for (const row of list) {
        if (!CANCELABLE.includes(row.status)) { continue; }
        const res = await env.DB.prepare("UPDATE sched_item SET status = 'canceled', lock_until = NULL, updated_at = ? WHERE id = ? AND business_id = ? AND status = ?").bind(iso(ms), row.id, biz, row.status).run();
        if (res.meta.changes === 1) { done++; await log(env, biz, row.id, actor, "cancel", row.status, null, ms); }
    }
    if (!done) { return deps.jsonErr2("Este post não pode ser cancelado agora.", "This post cannot be canceled now.", 409); }
    return deps.jsonOk({ canceled: done });
}

async function duplicateAction(env, deps, biz, body, actor, ms) {
    if (!body || typeof body.item_id !== "string" || !ID_RE.test(body.item_id)) { return bad(deps); }
    const row = await getItem(env, biz, body.item_id);
    if (!row) { return notFound(deps); }
    const groupId = crypto.randomUUID(), id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO sched_group (id, business_id, title, notes, source, created_by, created_at) VALUES (?, ?, 'Copy', '', 'person', ?, ?)").bind(groupId, biz, actor, iso(ms)).run();
    await env.DB.prepare("INSERT INTO sched_item (id, business_id, group_id, connection_id, format, caption, media_ids, alt_texts, tz, status, source, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'person', ?, ?, ?)")
        .bind(id, biz, groupId, row.connection_id, row.format, row.caption, row.media_ids, row.alt_texts, ZONE, actor, iso(ms), iso(ms)).run();
    if (row.format === YT_FORMAT) {
        const yt = await ytOf(env, biz, row.id);
        if (yt) { await env.DB.prepare("INSERT INTO sched_youtube_post (item_id, business_id, title, privacy, synthetic, put_started, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)").bind(id, biz, yt.title, yt.privacy, yt.synthetic ? 1 : 0, iso(ms), iso(ms)).run(); }
    }
    await log(env, biz, id, actor, "create", "duplicate of " + row.id, null, ms);
    return deps.jsonOk({ group_id: groupId, item: await outOf(env, biz, await getItem(env, biz, id)) });
}

// ---- unknown outcome and retry ------------------------------------------------------------------------------------------
async function markPostedAction(env, deps, biz, body, actor, ms) {
    if (!body || typeof body.item_id !== "string" || !ID_RE.test(body.item_id)) { return bad(deps); }
    let url = null;
    if (body.post_url !== undefined && body.post_url !== null && body.post_url !== "") {
        try {
            const u = new URL(String(body.post_url));
            if (u.protocol !== "https:" || !POST_HOSTS.includes(u.hostname) || String(body.post_url).length > 300) { return bad(deps); }
            url = u.toString();
        } catch (e) { return bad(deps); }
    }
    const row = await getItem(env, biz, body.item_id);
    if (!row) { return notFound(deps); }
    if (row.status !== "unknown") { return deps.jsonErr2("Só um post com resultado desconhecido pode ser marcado assim.", "Only a post with an unknown result can be marked this way.", 409); }
    const res = await env.DB.prepare("UPDATE sched_item SET status = 'published', unknown_outcome = 0, post_url = ?, published_at = ?, error_code = NULL, error_text = NULL, updated_at = ? WHERE id = ? AND business_id = ? AND status = 'unknown'").bind(url, iso(ms), iso(ms), row.id, biz).run();
    if (res.meta.changes !== 1) { return deps.jsonErr2("O post mudou. Abra de novo.", "The post changed. Open it again.", 409); }
    await log(env, biz, row.id, actor, "mark-posted", "marked by a person", row.approved_hash, ms);
    return deps.jsonOk({ item: await outOf(env, biz, await getItem(env, biz, row.id)) });
}

async function retryNowAction(env, deps, biz, body, actor, ms) {
    if (!body || typeof body.item_id !== "string" || !ID_RE.test(body.item_id)) { return bad(deps); }
    const row = await getItem(env, biz, body.item_id);
    if (!row) { return notFound(deps); }
    if (!["retry", "failed", "held", "unknown"].includes(row.status)) { return deps.jsonErr2("Este post não pode ser tentado de novo agora.", "This post cannot be retried now.", 409); }
    if (row.status === "unknown" && body.confirm_repost !== true) { return deps.jsonErr2("Confirme antes de postar de novo: o post pode já ter saído.", "Confirm before posting again: the post may already be out.", 409); }
    if (!row.approved_by || !row.approved_hash) { return deps.jsonErr2("Aprove o post de novo.", "Approve the post again.", 409); }
    if (ms > Number(row.scheduled_for_ms) + RETRY_CAP_MS) { return deps.jsonErr2("Passou de 2 horas do horário. Duplique e agende de novo.", "More than 2 hours past the time. Duplicate it and schedule again.", 409); }
    const media = orderMedia(row, await mediaFor(env, biz, parseIdList(row.media_ids)));
    const fullRow = await withYt(env, biz, row);
    // A YouTube video with no "Made for kids" answer is never retried: it would only be held again. Say why, naming the post.
    if (row.format === YT_FORMAT && kidsAnswerOf(fullRow.yt_made_for_kids) === null) {
        const nm = Array.from(cleanTitle(fullRow.yt_title)).slice(0, 40).join("");
        return deps.jsonErr2("O vídeo \"" + nm + "\" ainda não tem a resposta de \"Feito para crianças\". Abra o post, escolha Sim ou Não e aprove de novo.", "The video \"" + nm + "\" has no answer to \"Made for kids\" yet. Open the post, choose Yes or No, and approve it again.", 409, { field: "made_for_kids", item_id: row.id });
    }
    if ((await approvalHash(fullRow, media)) !== row.approved_hash) { return deps.jsonErr2("O post mudou depois da aprovação. Aprove de novo.", "The post changed after approval. Approve again.", 409); }
    const keepContainer = row.status === "retry" ? row.container_id : null;
    const res = await env.DB.prepare("UPDATE sched_item SET status = 'retry', attempts = 0, next_attempt_at = ?, lock_until = NULL, unknown_outcome = 0, container_id = ?, error_code = NULL, error_text = NULL, updated_at = ? WHERE id = ? AND business_id = ? AND status = ?").bind(ms, keepContainer, iso(ms), row.id, biz, row.status).run();
    if (res.meta.changes !== 1) { return deps.jsonErr2("O post mudou. Abra de novo.", "The post changed. Open it again.", 409); }
    // Only a person who checked the channel (confirm_repost) clears the sending mark, so the video is never uploaded twice by itself.
    if (row.format === YT_FORMAT && row.status === "unknown") { await env.DB.prepare("UPDATE sched_youtube_post SET put_started = 0, updated_at = ? WHERE item_id = ? AND business_id = ?").bind(iso(ms), row.id, biz).run(); }
    await log(env, biz, row.id, actor, "retry-now", row.status === "unknown" ? "post again, confirmed" : row.status, row.approved_hash, ms);
    return deps.jsonOk({ item: await outOf(env, biz, await getItem(env, biz, row.id)) });
}

async function accountAction(env, deps, biz, body, actor, ms) {
    if (!body || typeof body.connection_id !== "string" || !ID_RE.test(body.connection_id) || typeof body.posting_enabled !== "boolean") { return bad(deps); }
    let cap = null;
    if (body.daily_cap !== undefined) { if (!Number.isInteger(body.daily_cap) || body.daily_cap < 1 || body.daily_cap > DAILY_CAP_MAX) { return bad(deps); } cap = body.daily_cap; }
    const conn = await getConn(env, biz, body.connection_id, true);
    if (!conn) { return notFound(deps); }
    await env.DB.prepare("INSERT INTO sched_account (connection_id, business_id, posting_enabled, daily_cap, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (connection_id) DO UPDATE SET posting_enabled = excluded.posting_enabled, daily_cap = COALESCE(?, sched_account.daily_cap), updated_by = excluded.updated_by, updated_at = excluded.updated_at WHERE sched_account.business_id = excluded.business_id")
        .bind(conn.id, biz, body.posting_enabled ? 1 : 0, cap || DAILY_CAP_DEFAULT, actor, iso(ms), cap).run();
    await log(env, biz, null, actor, "account_switch", conn.id + (body.posting_enabled ? " on" : " off"), null, ms);
    const a = await env.DB.prepare("SELECT posting_enabled, daily_cap FROM sched_account WHERE connection_id = ? AND business_id = ?").bind(conn.id, biz).first();
    return deps.jsonOk({ account: { id: conn.id, posting_enabled: !!a.posting_enabled, daily_cap: a.daily_cap } });
}

async function rhythmAction(env, deps, biz, body, actor, ms) {
    if (!body || !Array.isArray(body.slots) || body.slots.length > RH_MAX) { return bad(deps); }
    const clean = [];
    for (const x of body.slots) {
        if (!x || typeof x !== "object" || Array.isArray(x)) { return bad(deps); }
        const hh = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(typeof x.time === "string" ? x.time : "");
        if (!Number.isInteger(x.dow) || x.dow < 0 || x.dow > 6 || !hh || !RH_TYPES.includes(x.type) || typeof x.scope !== "string") { return bad(deps); }
        if (!["all", "en", "pt"].includes(x.scope)) {
            if (!ID_RE.test(x.scope) || !(await getConn(env, biz, x.scope))) { return bad(deps); }
        }
        clean.push({ dow: x.dow, time: x.time, type: x.type, scope: x.scope });
    }
    if (!(await rhTable(env, biz))) { return deps.jsonErr2("O ritmo ainda não está disponível.", "The rhythm is not available yet.", 409, { available: false }); }
    // One env.DB.batch (atomic): the old slots go and the new ones come in together, or nothing changes (S1).
    const stmts = [env.DB.prepare("DELETE FROM sched_rhythm_slot WHERE business_id = ?").bind(biz)];
    let pos = 0;
    for (const x of clean) {
        stmts.push(env.DB.prepare("INSERT INTO sched_rhythm_slot (id, business_id, dow, time_local, content_type, scope, position, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), biz, x.dow, x.time, x.type, x.scope, pos++, actor, iso(ms)));
    }
    stmts.push(env.DB.prepare("INSERT INTO sched_setting (business_id, key, value, updated_by, updated_at) VALUES (?, 'rhythm_saved', '1', ?, ?) ON CONFLICT (business_id, key) DO UPDATE SET updated_by = excluded.updated_by, updated_at = excluded.updated_at").bind(biz, actor, iso(ms)));
    stmts.push(logStmt(env, biz, null, actor, "rhythm", clean.length + " slots", null, ms));
    await env.DB.batch(stmts);
    return deps.jsonOk({ slots: (await rhythmOf(env, biz)).rhythm.slots });
}
async function focusAction(env, deps, biz, body, actor, ms) {
    if (!body || typeof body.focus !== "string") { return bad(deps); }
    if (body.focus !== "instagram" && (!ID_RE.test(body.focus) || !(await getConn(env, biz, body.focus)))) { return bad(deps); }
    if (!(await rhTable(env, biz))) { return deps.jsonErr2("O canal de foco ainda não está disponível.", "The focus setting is not available yet.", 409, { available: false }); }
    await env.DB.prepare("INSERT INTO sched_setting (business_id, key, value, updated_by, updated_at) VALUES (?, 'focus', ?, ?, ?) ON CONFLICT (business_id, key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at").bind(biz, body.focus, actor, iso(ms)).run();
    await log(env, biz, null, actor, "focus", body.focus, null, ms);
    return deps.jsonOk({ focus: body.focus });
}

// ---- media upload (8 MB parts, R2 multipart for big videos) ------------------------------------------------------------------
const partCount = (bytes) => Math.max(1, Math.ceil(bytes / MEDIA_LIMITS.partBytes));
async function mediaStart(env, deps, biz, body, actor, ms) {
    if (!body || !Number.isInteger(body.bytes) || body.bytes < 1 || body.bytes > MEDIA_LIMITS.videoMaxBytes || !Number.isInteger(body.parts) || body.parts !== partCount(body.bytes) || body.parts > MEDIA_LIMITS.maxParts) { return bad(deps); }
    const n = await env.DB.prepare("SELECT COUNT(*) n FROM social_media WHERE business_id = ?").bind(biz).first();
    if (Number(n.n) >= MEDIA_LIMITS.perBusinessMax) { return deps.jsonErr2("Muitos arquivos guardados. Remova alguns.", "Too many stored files. Remove some.", 400); }
    // A client business has its own daily share of uploaded bytes (every network), so it can never use up Apex's storage.
    // Counted when the upload starts, in one statement (two uploads at once cannot both pass the cap). Apex's own uploads are not counted.
    if (biz !== SCHEDULER_BUSINESS) {
        let counted;
        try {
            counted = await env.DB.prepare("INSERT INTO social_usage_bytes (business_id, day, bytes) VALUES (?, ?, ?) ON CONFLICT(business_id, day) DO UPDATE SET bytes = social_usage_bytes.bytes + excluded.bytes WHERE social_usage_bytes.bytes + excluded.bytes <= ?")
                .bind(biz, iso(ms).slice(0, 10), body.bytes, CLIENT_UPLOAD_BYTES_CAP).run();
        } catch (e) { return deps.jsonErr2("Ainda não disponível.", "Not available yet.", 503, { available: false }); }   // migrations/social_client_youtube.sql is not applied yet
        if (Number(counted && counted.meta && counted.meta.changes) !== 1) { return deps.jsonErr2("O limite de envios de hoje foi atingido. Tente amanhã.", "Today's upload limit is reached. Try again tomorrow.", 429, { code: "upload_bytes_cap" }); }
    }
    const id = crypto.randomUUID();
    const fname = cleanFileName(body.filename);
    await env.DB.prepare("INSERT INTO social_media (id, business_id, r2_key, bytes, created_by, created_at, check_state, part_hashes) VALUES (?, ?, ?, ?, ?, ?, 'uploading', '{}')")
        .bind(id, biz, "social-media/" + biz + "/" + id + ".pending", body.bytes, actor, iso(ms)).run();
    if (fname && (await cols(env)).filename) { await env.DB.prepare("UPDATE social_media SET filename = ? WHERE id = ? AND business_id = ?").bind(fname, id, biz).run(); }
    await log(env, biz, null, actor, "media-start", id, null, ms);
    return deps.jsonOk({ media_id: id, part_bytes: MEDIA_LIMITS.partBytes, parts: body.parts });
}
async function dropMedia(env, biz, row) {
    try { if (row.upload_id) { await env.ASSETS.resumeMultipartUpload(row.r2_key, row.upload_id).abort(); } } catch (e) { /* the upload is gone already */ }
    try { await env.ASSETS.delete(row.r2_key); } catch (e) { /* nothing stored */ }
    await env.DB.prepare("DELETE FROM social_media WHERE id = ? AND business_id = ?").bind(row.id, biz).run();
}
async function mediaPart(request, env, deps, biz, q, ms) {
    const id = q.get("id"), n = Number(q.get("n"));
    if (!id || !ID_RE.test(id) || !Number.isInteger(n) || n < 1) { return bad(deps); }
    const row = await env.DB.prepare("SELECT * FROM social_media WHERE id = ? AND business_id = ? AND check_state = 'uploading'").bind(id, biz).first();
    if (!row) { return notFound(deps); }
    const total = partCount(row.bytes);
    if (n > total) { return bad(deps); }
    if (Number(request.headers.get("Content-Length") || 0) > MEDIA_LIMITS.partBytes) { return deps.jsonErr2("A parte é grande demais.", "The part is too large.", 413); }
    const data = new Uint8Array(await request.arrayBuffer());
    if (data.length > MEDIA_LIMITS.partBytes) { return deps.jsonErr2("A parte é grande demais.", "The part is too large.", 413); }
    const want = n < total ? MEDIA_LIMITS.partBytes : row.bytes - (total - 1) * MEDIA_LIMITS.partBytes;
    if (data.length !== want) { return bad(deps); }
    let key = row.r2_key, uploadId = row.upload_id;
    const set = { mime: row.mime, kind: row.kind, width: row.width, height: row.height };
    if (n === 1) {
        const s = sniffMedia(data);
        const cap = s.ok ? (s.kind === "image" ? MEDIA_LIMITS.imageMaxBytes : MEDIA_LIMITS.videoMaxBytes) : 0;
        if (!s.ok || row.bytes > cap) {
            await dropMedia(env, biz, row);
            return s.ok ? deps.jsonErr2("O arquivo é grande demais.", "The file is too large.", 400) : deps.jsonErr2(s.pt, s.en, 400);
        }
        key = mediaKey(biz, row.id, s.ext);
        Object.assign(set, { mime: s.mime, kind: s.kind, width: s.width, height: s.height });
        if (total > 1) { uploadId = (await env.ASSETS.createMultipartUpload(key, { httpMetadata: { contentType: s.mime } })).uploadId; }
    } else if (!row.kind) { return deps.jsonErr2("Envie a parte 1 primeiro.", "Send part 1 first.", 409); }
    let part;
    if (total === 1) {
        await env.ASSETS.put(key, data, { httpMetadata: { contentType: set.mime } });
        part = { partNumber: 1, etag: "single" };
    } else {
        if (!uploadId) { return deps.jsonErr2("Envie a parte 1 primeiro.", "Send part 1 first.", 409); }
        const up = env.ASSETS.resumeMultipartUpload(key, uploadId);
        part = await up.uploadPart(n, data);
    }
    const hashes = JSON.parse(row.part_hashes || "{}"); hashes[n] = await sha256Bytes(data);
    await env.DB.prepare("UPDATE social_media SET r2_key = ?, upload_id = ?, mime = ?, kind = ?, width = ?, height = ?, part_hashes = ? WHERE id = ? AND business_id = ? AND check_state = 'uploading'")
        .bind(key, uploadId || null, set.mime, set.kind, set.width, set.height, JSON.stringify(hashes), row.id, biz).run();
    return deps.jsonOk({ part: { partNumber: part.partNumber, etag: part.etag } });
}
async function mediaFinish(env, deps, biz, body, actor, ms) {
    if (!body || typeof body.media_id !== "string" || !ID_RE.test(body.media_id) || !Array.isArray(body.parts) || body.parts.length > MEDIA_LIMITS.maxParts) { return bad(deps); }
    const row = await env.DB.prepare("SELECT * FROM social_media WHERE id = ? AND business_id = ? AND check_state = 'uploading'").bind(body.media_id, biz).first();
    if (!row) { return notFound(deps); }
    const total = partCount(row.bytes), hashes = JSON.parse(row.part_hashes || "{}");
    const parts = body.parts.map((p) => ({ partNumber: Number(p && p.partNumber), etag: String((p && p.etag) || "") }));
    const complete = parts.length === total && Array.from({ length: total }, (_, i) => String(i + 1)).every((k) => hashes[k]) && parts.every((p) => Number.isInteger(p.partNumber) && p.partNumber >= 1 && p.partNumber <= total && p.etag.length > 0 && p.etag.length < 200);
    if (!complete || new Set(parts.map((p) => p.partNumber)).size !== total) { return deps.jsonErr2("Faltam partes do arquivo.", "Some parts of the file are missing.", 400); }
    if (total > 1) {
        try { await env.ASSETS.resumeMultipartUpload(row.r2_key, row.upload_id).complete(parts); }
        catch (e) { await dropMedia(env, biz, row); return deps.jsonErr2("O envio não fechou. Tente de novo.", "The upload did not close. Try again.", 400); }
    }
    const head = await env.ASSETS.head(row.r2_key);
    if (!head || head.size !== row.bytes) { await dropMedia(env, biz, Object.assign({}, row, { upload_id: null })); return deps.jsonErr2("O tamanho do arquivo não confere.", "The file size does not match.", 400); }
    const sha = await fingerprint(Array.from({ length: total }, (_, i) => hashes[String(i + 1)]));
    await env.DB.prepare("UPDATE social_media SET check_state = 'ok', upload_id = NULL, sha256 = ?, check_note = 'size and length reported by the browser are not checked' WHERE id = ? AND business_id = ?").bind(sha, row.id, biz).run();
    await log(env, biz, null, actor, "media-finish", row.id, sha, ms);
    return deps.jsonOk({ media: mediaOut(await env.DB.prepare("SELECT " + (await mediaSel(env)) + " FROM social_media WHERE id = ? AND business_id = ?").bind(row.id, biz).first()) });
}
async function mediaRemove(env, deps, biz, body, actor, ms) {
    if (!body || typeof body.media_id !== "string" || !ID_RE.test(body.media_id)) { return bad(deps); }
    const row = await env.DB.prepare("SELECT * FROM social_media WHERE id = ? AND business_id = ?").bind(body.media_id, biz).first();
    if (!row) { return notFound(deps); }
    const used = await env.DB.prepare("SELECT id FROM sched_item WHERE business_id = ? AND status NOT IN ('canceled', 'published') AND media_ids LIKE ? LIMIT 1").bind(biz, '%"' + row.id + '"%').first();
    if (used) { return deps.jsonErr2("Este arquivo está em um post. Cancele o post antes.", "This file is in a post. Cancel the post first.", 409); }
    await dropMedia(env, biz, row);
    await log(env, biz, null, actor, "media-remove", row.id, null, ms);
    return deps.jsonOk({ removed: true });
}

// ---- serving files ----------------------------------------------------------------------------------------------------------
function fileHeaders(deps, row, size) {
    return Object.assign({}, deps.cors || {}, { "Content-Type": row.mime || "application/octet-stream", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Accept-Ranges": "bytes", "Content-Length": String(size), "Cross-Origin-Resource-Policy": "cross-origin", "Referrer-Policy": "no-referrer" });
}
async function serveFile(request, env, deps, row) {
    if (!row || row.check_state !== "ok") { return null; }
    const head = await env.ASSETS.head(row.r2_key);
    if (!head) { return null; }
    const h = fileHeaders(deps, row, head.size);
    if (request.method === "HEAD") { return new Response(null, { status: 200, headers: h }); }
    const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("Range") || "");
    if (m && (m[1] !== "" || m[2] !== "")) {
        let start = m[1] === "" ? Math.max(0, head.size - Number(m[2])) : Number(m[1]);
        let end = m[1] === "" || m[2] === "" ? head.size - 1 : Math.min(Number(m[2]), head.size - 1);
        if (start > end || start >= head.size) { return new Response(null, { status: 416, headers: Object.assign({}, h, { "Content-Range": "bytes */" + head.size }) }); }
        const part = await env.ASSETS.get(row.r2_key, { range: { offset: start, length: end - start + 1 } });
        return new Response(part.body, { status: 206, headers: Object.assign({}, h, { "Content-Length": String(end - start + 1), "Content-Range": "bytes " + start + "-" + end + "/" + head.size }) });
    }
    const obj = await env.ASSETS.get(row.r2_key);
    return new Response(obj.body, { status: 200, headers: h });
}
async function publicMedia(request, env, deps, id, ms) {
    const miss = () => new Response("Not found", { status: 404, headers: Object.assign({}, deps.cors || {}, { "Cache-Control": "no-store" }) });
    try {
        if (typeof id !== "string" || !ID_RE.test(id)) { return miss(); }
        const q = new URL(request.url).searchParams;
        const e = q.get("e"), s = q.get("s");
        if (!e || !/^\d{1,12}$/.test(e) || !s) { return miss(); }
        const row = await env.DB.prepare("SELECT * FROM social_media WHERE id = ?").bind(id).first();
        if (!row) { return miss(); }
        if (!(await verifyMediaLink(deps.linkSecret, row.business_id, row.id, Number(e), s, ms))) { return miss(); }
        return (await serveFile(request, env, deps, row)) || miss();
    } catch (err) { console.error("social media link failed"); return miss(); }
}
async function staffFile(request, env, deps, biz, id) {
    if (typeof id !== "string" || !ID_RE.test(id)) { return notFound(deps); }
    const row = await env.DB.prepare("SELECT * FROM social_media WHERE id = ? AND business_id = ?").bind(id, biz).first();
    return (await serveFile(request, env, deps, row)) || notFound(deps);
}

// ---- the entries: ONE implementation, staff (business "apex") and the owner login of a listed client business ----------------------
// The only actions a client login may call (anything else is 404 for a client): its own posts, slots, rhythm and files.
// No duplicate and no "mark as posted". A YouTube video goes to the client's OWN connected channel (the youtube list of create).
export const CLIENT_POST_ACTIONS = ["list", "create", "update", "schedule", "cancel", "retry-now", "account", "rhythm", "focus", "media-start", "media-part", "media-finish", "media-remove", "media-file", "boost-options", "boost-preview", "boost-create"];
export function handleBsSocialPosts(request, env, action, deps, extra) { return postsEntry(request, env, action, deps, extra, "staff"); }
export function handlePortalSocialPosts(request, env, action, deps, extra) { return postsEntry(request, env, action, deps, extra, "client"); }
async function postsEntry(request, env, action, deps, extra, side) {
    const ms = deps.now ? deps.now() : Date.now();
    if (action === "public-media") { return side === "staff" ? await publicMedia(request, env, deps, extra && extra.id, ms) : notFound(deps); }
    try {
        const user = await deps.authenticate(request, env);
        if (!user) { return deps.jsonErr("Unauthorized", 401); }
        let biz;
        if (side === "client") {
            const gate = socialGate(user, deps, "client");
            if (gate.status !== 200) { return deps.jsonErr("Forbidden", 403); }
            if (!CLIENT_POST_ACTIONS.includes(action)) { return notFound(deps); }
            biz = gate.business;
        } else {
            if (!deps.bsIsStaff(user)) { return deps.jsonErr("Forbidden", 403); }
            biz = (deps.businessOf || socialBusinessOf)(user, deps.bsIsStaff);
        }
        if (!biz) { return deps.jsonErr("Forbidden", 403); }
        const method = METHODS[action] || "POST";
        if (request.method !== method) { return deps.jsonErr("Method not allowed", 405); }
        if (LIMITED.concat(side === "client" ? ["retry-now", "update", "account"] : []).includes(action) && env.SOCIAL_LIMITER) {
            const r = await env.SOCIAL_LIMITER.limit({ key: biz + ":" + (user.email || user.username || "") });
            if (!r.success) { return deps.jsonErr2("Muitas tentativas. Espere um pouco.", "Too many tries. Wait a moment.", 429); }
        }
        // The tables exist only after Nicole's yes to the migration. Until then: "not available yet".
        try { await env.DB.prepare("SELECT 1 AS ok FROM sched_item WHERE business_id = ? LIMIT 1").bind(biz).first(); }
        catch (e) { return deps.jsonErr2("Ainda não disponível.", "Not available yet.", 503, { available: false }); }
        const actor = side === "client" ? clientActor(user) : (deps.actorName ? deps.actorName(user) : user.email);
        if (action === "list") { return await listAction(request, env, deps, biz, ms); }
        // "Boost this post" (worker/social-ads.mjs): a paused ad only. The business is the one proven above, never from the request.
        if (action === "boost-options" || action === "boost-preview" || action === "boost-create") { return await handleBoost(request, env, action, deps, biz, actor); }
        if (action === "media-file") { return await staffFile(request, env, deps, biz, extra && extra.id); }
        if (action === "media-part") { return await mediaPart(request, env, deps, biz, new URL(request.url).searchParams, ms); }
        const body = await readBody(request, deps);
        if (!body) { return bad(deps); }
        switch (action) {
        case "create": return await createAction(env, deps, biz, body, actor, ms);
        case "update": return await updateAction(env, deps, biz, body, actor, ms);
        case "schedule": return await scheduleAction(env, deps, biz, body, user, actor, ms);
        case "cancel": return await cancelAction(env, deps, biz, body, actor, ms);
        case "duplicate": return await duplicateAction(env, deps, biz, body, actor, ms);
        case "mark-posted": return await markPostedAction(env, deps, biz, body, actor, ms);
        case "retry-now": return await retryNowAction(env, deps, biz, body, actor, ms);
        case "account": return await accountAction(env, deps, biz, body, actor, ms);
        case "rhythm": return await rhythmAction(env, deps, biz, body, actor, ms);
        case "focus": return await focusAction(env, deps, biz, body, actor, ms);
        case "media-start": return await mediaStart(env, deps, biz, body, actor, ms);
        case "media-finish": return await mediaFinish(env, deps, biz, body, actor, ms);
        case "media-remove": return await mediaRemove(env, deps, biz, body, actor, ms);
        default: return notFound(deps);
        }
    } catch (e) {
        return faultReply(deps, "social posts", action, e);
    }
}
