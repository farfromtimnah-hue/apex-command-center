// Routes of the Apex Social Inbox. Modelled on handleBsSocial in worker/index.js. Two entries, ONE implementation:
// handleBsSocialInbox (staff: authenticate, bsIsStaff else 403, business "apex") and handlePortalSocialInbox (the owner
// login of a listed client business, its own business id, a short allowlist of actions). The business comes from the
// session only (socialGate): never from the address, the body or a header. Everything the handler needs from index.js is passed in as deps:
//   { authenticate, bsIsStaff, jsonOk, jsonErr, jsonErr2, actorName, cors?, now?,
//     fetch, open, notify, push, quiet, attachmentTimeoutMs? }
// Message text is data. It is returned as plain strings and never acted on.

import { inboxReady, inboxSetup, STAFF_ROLES, queueReply, retryReply, deletePerson, publicAttachments, INBOX_BUSINESS, UNSUPPORTED_MARK, accountLabel, addInboxUsage, sendSenderAction, sendFileMessage, SEND_FILE_MAX, humanAgentOpen, windowClosed } from "./social-inbox.mjs";
import { collabForConversation } from "./social-collab.mjs";
import { scrub, metaGraph, metaPageToken, resolveToken } from "./social-meta.mjs";
import { conversationLabel, lookupProfile, writeProfile, maskPerson, cleanHandle } from "./social-inbox-people.mjs";
import { parseMarker, rowSentence, isEmojiOnly, emojiOf, describeItem } from "./social-inbox-kinds.mjs";
import { socialGate, clientActor, clientLimited } from "./social-business.mjs";
import { redesignReady, cleanPicUrl } from "./social-inbox-redesign-lib.mjs";
import { refreshPictures } from "./social-inbox-redesign.mjs";

// The only actions a client login may call. Anything else answers 404 for a client: no assign, hand off, notes, block,
// setup, delete by person, send file, typing, saved replies, profile, quick replies or developer tools.
export const CLIENT_INBOX_ACTIONS = ["list", "open", "reply", "retry"];
const CLIENT_LIMITED = ["reply", "retry"];

// One implementation for every business: the functions below are made once per business id (BIZ is fixed inside build).
const BUILT = new Map();
function routesFor(business) {
    if (!BUILT.has(business)) { BUILT.set(business, build(business, business !== INBOX_BUSINESS)); }
    return BUILT.get(business);
}
function build(BIZ, CLIENT) {
const H_MS = 3600000, D_MS = 86400000;
const ROUTE_NETWORKS = ["facebook", "instagram"], ROUTE_LANGS = ["en", "pt"], ROUTE_STATES = ["unread", "open", "done", "mine", "spam", "forme"];
const OUR_APP_ID = "1239120982113975";   // Apex Social (Meta app id)
const DEV_ONLY = ["backfill-names", "meta-check", "profile-set", "subscribe-feed"];
const TYPING_GAP_MS = 3000, typingLast = new Map();
const MAX_QUICK = 13, QUICK_TITLE_MAX = 20, TEMPLATE_TITLE_MAX = 60, TEMPLATE_MAX_CHARS = 900, TEMPLATE_MAX_BYTES = 1000, TEMPLATE_CAP = 100;
const PROFILE_MAX_ITEMS = 4, PROFILE_TEXT_MAX = 80;
const ID_RE = /^[A-Za-z0-9_:.\-]{1,80}$/;
const LABELS = ["needs_reply", "needs_developer", "fyi"];
const HAND_COLS = ["handoff_note", "handoff_label", "handoff_by", "handoff_at", "handoff_seen"];
const isoOf = (ms) => new Date(ms).toISOString();

const bad = (deps) => deps.jsonErr2("Dados inválidos.", "Invalid data.", 400);
const notReady = (deps) => deps.jsonErr2("Ainda não disponível.", "Not available yet.", 503, { available: false });
const refused = (deps, r) => deps.jsonErr2(r.pt, r.en, r.status);

// "Maria Silva (@maria)", the name, "@maria", or the id label "Instagram ...1234".
function label(c) { return conversationLabel(c); }

// What the list row says about the newest item: a plain words sentence in both languages for anything that is not text.
function previewKind(c) {
    const mk = parseMarker(c.last_preview);
    if (mk) {
        const extra = mk.kind === "story_reply" && mk.detail ? ": " + mk.detail : "";
        return { kind: mk.kind, en: rowSentence(mk.kind, mk.detail, "en") + extra, pt: rowSentence(mk.kind, mk.detail, "pt") + extra };
    }
    if (typeof c.last_preview === "string" && isEmojiOnly(c.last_preview)) {
        const e = emojiOf(c.last_preview);
        return { kind: "emoji", en: "Emoji: " + e, pt: "Emoji: " + e };
    }
    return null;
}
function convOut(c, ms, env) {
    const ha = !!env && env.HUMAN_AGENT_ENABLED === "1" && !c.blocked && c.status !== "spam" && humanAgentOpen(c, ms);
    const open = !!c.window_expires_at && Date.parse(c.window_expires_at) > ms && !c.blocked && c.status !== "spam";
    return {
        id: c.id, connection_id: c.connection_id, network: c.network, language: c.language, customer_key: c.customer_key, customer_label: label(c), customer_name: c.customer_name || null, customer_handle: c.customer_handle || null,
        preview_kind: previewKind(c), picture_url: cleanPicUrl(c.pic_url || "") || null,
        status: c.status, unread_count: Number(c.unread_count) || 0, assigned_to: c.assigned_to || null, last_message_at: c.last_message_at, last_preview: c.last_preview,
        window_open: open, window_expires_at: c.window_expires_at || null, blocked: !!c.blocked,
        human_agent: !!ha, human_agent_days_left: ha ? Math.max(0, Math.ceil((Date.parse(c.last_inbound_at) + 7 * D_MS - ms) / D_MS)) : 0,
        handoff_pending: handoffPending(c), handoff_by: c.handoff_by || null, handoff_label: c.handoff_label || null, handoff_note: c.handoff_note || null, handoff_at: c.handoff_at || null
    };
}
// A hand off is pending (the alert) until the person it is for marks it Handled or it is reassigned.
function handoffPending(c) { return !!c.handoff_by && !!c.assigned_to && Number(c.handoff_seen) === 0; }

// Before migrations/social_inbox_handoff.sql is applied the five columns are missing: everything else
// keeps working and the hand off routes answer "not available yet".
const handReadyCache = new WeakMap();
async function handoffReady(env) {
    try {
        const hit = handReadyCache.get(env.DB);
        if (hit && Date.now() - hit < 60000) { return true; }
        const res = await env.DB.prepare("PRAGMA table_info(social_inbox_conversation)").all();
        const have = new Set(((res && res.results) || []).map((r) => r.name));
        if (!HAND_COLS.every((x) => have.has(x))) { return false; }
        handReadyCache.set(env.DB, Date.now());
        return true;
    } catch (e) { return false; }
}
// The staff people the code already knows: users with a staff role. Nobody else is ever offered.
async function staffPeople(env) {
    const mark = STAFF_ROLES.map(() => "?").join(",");
    let res;
    try { res = await env.DB.prepare("SELECT email, role, display_name FROM users WHERE role IN (" + mark + ")").bind(...STAFF_ROLES).all(); }
    catch (e) { res = await env.DB.prepare("SELECT email, role FROM users WHERE role IN (" + mark + ")").bind(...STAFF_ROLES).all(); }
    return ((res && res.results) || []).filter((r) => r && r.email).map((r) => {
        const email = String(r.email).trim().toLowerCase();
        const name = String(r.display_name || "").trim();
        return { email, name: name || email.split("@")[0], role: r.role };
    });
}
const notReadyHand = (deps) => deps.jsonErr2("Passar para outra pessoa ainda não está disponível.", "Hand off is not available yet.", 503, { available: false, handoff: false });
function cleanNote(raw) {
    if (raw === undefined || raw === null) { return { ok: true, value: null }; }
    if (typeof raw !== "string" || raw.length > 1000) { return { ok: false }; }
    const v = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
    if (Array.from(v).length > 200) { return { ok: false }; }
    return { ok: true, value: v || null };
}
function health(conn, env, ms) {
    const cred = !!conn.sealed_token || !!(conn.business_id === INBOX_BUSINESS && env.SOCIAL_META_INBOX_TOKEN);   // the Worker secret is Apex's alone
    if (!cred || conn.state === "not_connected") { return "not_connected"; }
    if (conn.state === "needs_reconnect") { return "needs_reconnect"; }
    if (conn.state === "missing_scope" || conn.state === "blocked_by_meta") { return conn.state; }
    const fresh = !!conn.webhook_last_event_at && Date.parse(conn.webhook_last_event_at) >= ms - 2 * D_MS;
    if (!conn.webhook_subscribed && !fresh) { return "no_webhook"; }
    // A page that is subscribed but quiet is NORMAL (nobody wrote in 2 days): not a fault, no warning (Nicole, 2026-12-31). Only a missing subscription is a fault.
    return "ok";
}
function likeEscape(s) { return s.replace(/[\\%_]/g, (m) => "\\" + m); }

async function audit(env, actor, action, conversationId, ms) {
    await env.DB.prepare("INSERT INTO social_inbox_audit (id, business_id, actor, action, conversation_id, at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), BIZ, actor, action, conversationId || null, isoOf(ms)).run();
}
const getConv = (env, id) => env.DB.prepare("SELECT * FROM social_inbox_conversation WHERE id = ? AND business_id = ?").bind(id, BIZ).first();
const getConn = (env, id) => env.DB.prepare("SELECT * FROM social_connection WHERE id = ? AND business_id = ?").bind(id, BIZ).first();

// Rows saved before the marker existed say "[attachment]". When the newest message holds only an unsupported
// attachment, the list says so (the page writes the words), so an old row never shows "[attachment]".
async function fixOldPreviews(env, rows) {
    for (const c of rows) {
        if (c.last_preview !== "[attachment]") { continue; }
        const m = await env.DB.prepare("SELECT text, attachments FROM social_inbox_message WHERE conversation_id = ? AND business_id = ? ORDER BY created_at DESC, id DESC LIMIT 1").bind(c.id, BIZ).first();
        let list = [];
        try { list = JSON.parse((m && m.attachments) || "[]"); } catch (e) { list = []; }
        if (m && !m.text && Array.isArray(list) && list.length && list.every((a) => a && a.type === "unsupported_type")) { c.last_preview = UNSUPPORTED_MARK; }
        else if (m && Array.isArray(list) && list.length) { const d = itemOf(m); if (d.kind !== "text") { c.last_preview = "[k:" + d.kind + (d.detail ? "|" + d.detail : "") + "]"; } }
    }
}

// What one stored message is, in plain words in both languages (null for plain text).
function itemOf(m) {
    let list = [];
    try { list = JSON.parse(m.attachments || "[]"); } catch (e) { list = []; }
    if (!Array.isArray(list)) { list = []; }
    const story = list.some((a) => a && a.type === "context" && a.what === "story_reply");
    const d = describeItem(story ? { reply_to: { story: true } } : {}, list.filter((a) => a && typeof a === "object"), m.text || "");
    return d;
}
function ctxList(m) { try { const l = JSON.parse(m.attachments || "[]"); return Array.isArray(l) ? l : []; } catch (e) { return []; } }
function editedOf(m) { return ctxList(m).some((a) => a && a.type === "context" && a.what === "edited"); }
// An inbound message that is a reply to an earlier one shows that message's start when it is in our table.
function quotedOf(m, quotes) {
    const q = ctxList(m).find((a) => a && a.type === "context" && a.what === "reply_to" && typeof a.target === "string");
    if (!q) { return null; }
    const text = quotes.get(q.target);
    return typeof text === "string" && text ? Array.from(text.replace(/\s+/g, " ").trim()).slice(0, 120).join("") : "";
}
function itemOut(m) {
    if (m.direction === "event") { const e = m.text || ""; return { kind: "reaction", detail: e, en: "Reacted" + (e ? " " + e : "") + " to your message", pt: "Reagiu" + (e ? " " + e : "") + " à sua mensagem" }; }
    const d = itemOf(m);
    if (d.kind === "text") { return null; }
    return { kind: d.kind, detail: d.kind === "story_reply" ? "" : d.detail.split("|").pop(), en: rowSentence(d.kind, d.detail, "en"), pt: rowSentence(d.kind, d.detail, "pt") };
}

// The picture ADDRESS of each customer on the page (only the address kept in social_inbox_person_pic, never a copy of the picture).
async function attachPictures(env, rows) {
    if (!rows.length || !(await redesignReady(env))) { return; }
    const ids = rows.map((c) => c.id);
    const got = new Map(((await env.DB.prepare("SELECT conversation_id, url FROM social_inbox_person_pic WHERE business_id = ? AND conversation_id IN (" + ids.map(() => "?").join(",") + ")").bind(BIZ, ...ids).all()).results || []).map((r) => [r.conversation_id, r.url]));
    rows.forEach((c) => { c.pic_url = got.get(c.id) || null; });
}

const FOR_ME_SQL = "c.assigned_to = ? AND c.handoff_by IS NOT NULL AND c.handoff_seen = 0 AND c.status <> 'spam' AND c.blocked = 0";
async function listAction(request, env, deps, ms) {
    const q = new URL(request.url).searchParams;
    const network = q.get("network"), language = q.get("language"), connection = q.get("connection_id"), status = q.get("status"), search = q.get("q"), limitText = q.get("limit"), before = q.get("before");
    if ((network !== null && !ROUTE_NETWORKS.includes(network)) || (language !== null && !ROUTE_LANGS.includes(language)) || (status !== null && !ROUTE_STATES.includes(status))) { return bad(deps); }
    if ((connection !== null && !ID_RE.test(connection)) || (search !== null && search.length > 100)) { return bad(deps); }
    if (limitText !== null && !/^\d{1,3}$/.test(limitText)) { return bad(deps); }
    if (before !== null && !/^[0-9T:.\-Z]{1,40}\|[A-Za-z0-9\-]{1,80}$/.test(before)) { return bad(deps); }
    const limit = Math.min(50, Math.max(1, limitText === null ? 50 : Number(limitText)));
    const ready = await handoffReady(env);
    const where = ["c.business_id = ?"], bind = [BIZ];
    if (network) { where.push("c.network = ?"); bind.push(network); }
    if (language) { where.push("c.language = ?"); bind.push(language); }
    if (connection) { where.push("c.connection_id = ?"); bind.push(connection); }
    if (status === "unread") { where.push("c.unread_count > 0 AND c.status <> 'spam'"); }
    else if (status === "mine") { where.push("c.assigned_to = ?"); bind.push(String(deps.userEmail || "")); }
    else if (status === "forme") {
        where.push(ready ? FOR_ME_SQL : "c.assigned_to = ? AND c.status <> 'spam'"); bind.push(String(deps.userEmail || ""));
    }
    else if (status) { where.push("c.status = ?"); bind.push(status); }
    else { where.push("c.status <> 'spam'"); }
    if (search) {
        const like = "%" + likeEscape(search) + "%";
        where.push("(c.customer_name LIKE ? ESCAPE '\\' OR c.customer_handle LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM social_inbox_message m WHERE m.conversation_id = c.id AND m.business_id = c.business_id AND m.text LIKE ? ESCAPE '\\'))");
        bind.push(like, "%" + likeEscape(search.replace(/^@+/, "")) + "%", like);
    }
    if (before) { const [ts, id] = before.split("|"); where.push("(c.last_message_at < ? OR (c.last_message_at = ? AND c.id < ?))"); bind.push(ts, ts, id); }
    const rows = (await env.DB.prepare("SELECT c.* FROM social_inbox_conversation c WHERE " + where.join(" AND ") + " ORDER BY c.last_message_at DESC, c.id DESC LIMIT ?").bind(...bind, limit + 1).all()).results || [];
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    await fixOldPreviews(env, page);
    await attachPictures(env, page);
    const total = await env.DB.prepare("SELECT COALESCE(SUM(unread_count), 0) n FROM social_inbox_conversation WHERE business_id = ? AND status <> 'spam' AND blocked = 0").bind(BIZ).first();
    const per = (await env.DB.prepare("SELECT connection_id, SUM(unread_count) n FROM social_inbox_conversation WHERE business_id = ? AND status <> 'spam' AND blocked = 0 GROUP BY connection_id").bind(BIZ).all()).results || [];
    const counts = {};
    per.forEach((r) => { counts[r.connection_id] = Number(r.n) || 0; });
    const conns = (await env.DB.prepare("SELECT id, business_id, network, language, name, handle, state, sealed_token, webhook_subscribed, webhook_last_event_at FROM social_connection WHERE business_id = ? AND network IN ('facebook', 'instagram') ORDER BY network DESC, language DESC").bind(BIZ).all()).results || [];
    let forMe = 0;
    if (ready) { forMe = Number((await env.DB.prepare("SELECT COUNT(*) n FROM social_inbox_conversation c WHERE c.business_id = ? AND " + FOR_ME_SQL).bind(BIZ, String(deps.userEmail || "")).first()).n) || 0; }
    return deps.jsonOk({
        me: String(deps.userEmail || ""), people: CLIENT ? [] : (await staffPeople(env)).map((p) => ({ email: p.email, name: p.name })), handoff_ready: CLIENT ? false : ready, for_me_count: forMe,
        conversations: page.map((c) => convOut(c, ms)),
        unread_total: Number(total.n) || 0, counts,
        accounts: conns.map((a) => ({ id: a.id, network: a.network, language: a.language, name: a.name, handle: a.handle, health: health(a, env, ms), unread: counts[a.id] || 0 })),
        next_before: more ? page[page.length - 1].last_message_at + "|" + page[page.length - 1].id : null
    });
}

async function openAction(env, deps, body, actor, ms) {
    const c = await getConv(env, body.conversation_id);
    if (!c) { return deps.jsonErr("Not found", 404); }
    const rows = (await env.DB.prepare("SELECT id, mid, direction, text, attachments, sent_by, status, error_code, attempts, created_at FROM social_inbox_message WHERE conversation_id = ? AND business_id = ? ORDER BY created_at DESC, id DESC LIMIT 200").bind(c.id, BIZ).all()).results || [];
    const quotes = new Map(rows.map((r) => [r.mid, r.text]));
    await env.DB.prepare("UPDATE social_inbox_conversation SET unread_count = 0 WHERE id = ? AND business_id = ?").bind(c.id, BIZ).run();
    await audit(env, actor, "read", c.id, ms);
    // Mark seen shows the customer "Seen": an outward signal, OFF unless Nicole sets SOCIAL_INBOX_MARK_SEEN to 1. Once per unread burst
    // (only when there was something unread), never for blocked or spam, failure silent, never retried.
    if (!CLIENT && env.SOCIAL_INBOX_MARK_SEEN === "1" && Number(c.unread_count) > 0 && !c.blocked && c.status !== "spam") {
        const conn = await getConn(env, c.connection_id);
        if (conn) { await sendSenderAction(env, deps, conn, c, "mark_seen"); }
    }
    const fresh = Object.assign({}, c, { unread_count: 0 });
    if (await redesignReady(env)) {   // a picture address missing or older than a few hours is read again; any failure leaves the initials
        await refreshPictures(env, deps, [c], ms, 1);
        await attachPictures(env, [fresh]);
    }
    const collabs = CLIENT ? [] : await collabForConversation(env, c.id);
    const left = c.window_expires_at ? Math.max(0, Math.floor((Date.parse(c.window_expires_at) - ms) / H_MS)) : 0;
    return deps.jsonOk({
        conversation: convOut(fresh, ms, env), window_open: convOut(fresh, ms, env).window_open, window_hours_left: left, typing_enabled: !CLIENT && env.SOCIAL_INBOX_TYPING === "1",
        messages: rows.reverse().map((m) => ({
            id: m.id, mid: m.direction === "event" || String(m.mid || "").indexOf("q:") === 0 ? null : (m.mid || null), direction: m.direction, text: m.text, item: itemOut(m), edited: editedOf(m), quoted: quotedOf(m, quotes), attachments: publicAttachments(m.attachments), collab: collabs.find((x) => x.message_id === m.id) || null, sent_by: m.sent_by || null,
            status: m.status, error_code: m.error_code || null, can_retry: m.direction === "out" && m.status === "failed" && Number(m.attempts) < 3, created_at: m.created_at
        }))
    });
}

function outcome(deps, r, convId) {
    if (r.refused) { return refused(deps, r.refused); }
    const res = r.result;
    if (res.status === "failed") {
        const unknown = res.unknown === true;
        return deps.jsonErr2(
            unknown ? "Pode ter sido enviada. Confira no Meta Business Suite antes de tentar de novo." : "Não foi possível enviar. Tente novamente.",
            unknown ? "It may have been sent. Check in Meta Business Suite before trying again." : "The reply could not be sent. Try again.",
            502, { message: { id: res.id, status: "failed", error_code: res.error_code }, unknown, conversation_id: convId });
    }
    return deps.jsonOk({ message: { id: res.id, status: res.status, retry: res.retry === true }, conversation_id: convId });
}

// ---- names backfill and the read only Meta probe (developer role only) ----------------------------------
const NAME_RE = /^[A-Za-z0-9_]{1,60}$/;
const namesOnly = (list) => (Array.isArray(list) ? list : []).filter((x) => typeof x === "string" && NAME_RE.test(x)).slice(0, 80);

// Dry run by default: Meta is read, nothing is written. A real write needs { dry: false } in the body.
async function backfillAction(env, deps, body, actor, ms) {
    const dry = body.dry !== false;
    const convs = (await env.DB.prepare("SELECT * FROM social_inbox_conversation WHERE business_id = ? AND (customer_name IS NULL OR customer_name = '') ORDER BY last_message_at DESC, id DESC LIMIT 25").bind(BIZ).all()).results || [];
    const tokens = new Map();
    let found = 0, written = 0, failed = 0, rowsWritten = 0;
    const samples = [];
    for (const c of convs) {
        if (!tokens.has(c.connection_id)) {
            const conn = await getConn(env, c.connection_id);
            tokens.set(c.connection_id, conn ? await metaPageToken(deps, env, conn, "inbox") : { ok: false });
        }
        const tok = tokens.get(c.connection_id);
        if (!tok.ok) { failed++; continue; }
        const r = await lookupProfile(deps, tok.pageToken, c.network, c.customer_key);
        if (!r.ok) { failed++; continue; }
        found++;
        if (samples.length < 5) { samples.push({ masked: maskPerson(r.name, r.handle), name_length: r.name.length, handle_length: r.handle.length }); }
        if (!dry) { const n = await writeProfile(env, BIZ, c.id, r); if (n > 0) { written++; rowsWritten += n; } }
    }
    if (!dry) { await audit(env, actor, "backfill_names", null, ms); if (rowsWritten) { await addInboxUsage(env, BIZ, ms, rowsWritten); } }
    return deps.jsonOk({ dry, checked: convs.length, found, written, failed, samples });
}

// Reads only. Answers with names of permissions and subscribed fields: never a token, an address or an id.
async function metaCheckAction(env, deps) {
    const conns = (await env.DB.prepare("SELECT * FROM social_connection WHERE business_id = ? AND network IN ('facebook', 'instagram') ORDER BY network DESC, language DESC").bind(BIZ).all()).results || [];
    const out = { permissions: { ok: false, granted: [], declined: [], error: null }, pages: [], instagram: [] };
    if (!conns.length) { out.permissions.error = "not_connected"; return deps.jsonOk(out); }
    const r = await resolveToken(env, conns[0], "inbox", deps);
    if (!r.ok) { out.permissions.error = String(r.kind).slice(0, 30); }
    else {
        const p = await metaGraph(deps, r.token, "GET", "/me/permissions", {});
        if (p.ok) {
            const list = Array.isArray(p.data.data) ? p.data.data : [];
            out.permissions.ok = true;
            out.permissions.granted = namesOnly(list.filter((x) => x && x.status === "granted").map((x) => x.permission));
            out.permissions.declined = namesOnly(list.filter((x) => x && x.status !== "granted").map((x) => x.permission));
        } else { out.permissions.error = String(p.kind).slice(0, 30); }
    }
    const seenPages = new Set();
    const fieldsOf = (data) => namesOnly(Array.from(new Set((Array.isArray(data && data.data) ? data.data : []).flatMap((a) => (a && Array.isArray(a.subscribed_fields) ? a.subscribed_fields : [])))));
    for (const conn of conns) {
        const tok = await metaPageToken(deps, env, conn, "inbox");
        const pageId = conn.network === "instagram" ? conn.page_id : conn.account_id;
        const account = accountLabel(conn);
        if (!tok.ok) { out.pages.push({ account, ok: false, error: String(tok.kind).slice(0, 30), fields: [] }); continue; }
        if (pageId && /^\d+$/.test(String(pageId)) && !seenPages.has(String(pageId))) {
            seenPages.add(String(pageId));
            const a = await metaGraph(deps, tok.pageToken, "GET", "/" + pageId + "/subscribed_apps", {});
            out.pages.push({ account: conn.network === "instagram" ? "Facebook page of " + account : account, ok: a.ok, error: a.ok ? null : String(a.kind).slice(0, 30), fields: a.ok ? fieldsOf(a.data) : [] });
        }
        if (conn.network === "instagram" && conn.account_id && /^\d+$/.test(String(conn.account_id))) {
            const a = await metaGraph(deps, tok.pageToken, "GET", "/" + conn.account_id + "/subscribed_apps", {});
            out.instagram.push({ account, ok: a.ok, error: a.ok ? null : String(a.kind).slice(0, 30), fields: a.ok ? fieldsOf(a.data) : [] });
        }
    }
    return deps.jsonOk(out);
}


// ---- saved replies (templates): business level text a person writes; picking one only fills the composer ----------------
const tplReadyCache = new WeakMap();
async function templatesReady(env) {
    try {
        const hit = tplReadyCache.get(env.DB);
        if (hit && Date.now() - hit < 60000) { return true; }
        const r = await env.DB.prepare("PRAGMA table_info(social_inbox_template)").all();
        if (!((r && r.results) || []).length) { return false; }
        tplReadyCache.set(env.DB, Date.now());
        return true;
    } catch (e) { return false; }
}
const cleanLine = (v, max) => (typeof v === "string" ? Array.from(v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()).slice(0, max).join("") : "");
async function templatesAction(env, deps, action, body, actor, ms) {
    if (!(await templatesReady(env))) { return notReady(deps); }
    if (action === "templates") {
        if (await redesignReady(env)) {
            // the old fields come back exactly as before; the redesign adds group, Portuguese text, quick, retired
            const rows = (await env.DB.prepare("SELECT t.id, t.title, t.text, e.group_name, e.text_pt, e.quick, e.retired_at, e.sort FROM social_inbox_template t LEFT JOIN social_inbox_template_ext e ON e.template_id = t.id AND e.business_id = t.business_id WHERE t.business_id = ? ORDER BY COALESCE(e.sort, 0), t.title LIMIT ?").bind(BIZ, TEMPLATE_CAP).all()).results || [];
            return deps.jsonOk({ templates: rows.map((r) => ({ id: r.id, title: r.title, text: r.text, group_name: r.group_name || "Support", text_pt: r.text_pt || "", quick: Number(r.quick) === 1, retired: !!r.retired_at })) });
        }
        const rows = (await env.DB.prepare("SELECT id, title, text FROM social_inbox_template WHERE business_id = ? ORDER BY title LIMIT ?").bind(BIZ, TEMPLATE_CAP).all()).results || [];
        return deps.jsonOk({ templates: rows });
    }
    if (action === "template-save") {
        const title = cleanLine(body.title, TEMPLATE_TITLE_MAX);
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!title || !text || Array.from(text).length > TEMPLATE_MAX_CHARS || new TextEncoder().encode(text).length > TEMPLATE_MAX_BYTES) { return bad(deps); }
        if (body.id !== undefined && (typeof body.id !== "string" || !ID_RE.test(body.id))) { return bad(deps); }
        // the redesign's extra fields (all optional, so the old callers keep working): group, Portuguese text, quick, retired
        const ext = {};
        if (body.group_name !== undefined) { ext.group_name = cleanLine(body.group_name, 40); if (!ext.group_name) { return bad(deps); } }
        if (body.text_pt !== undefined) {
            const pt = typeof body.text_pt === "string" ? body.text_pt.trim() : null;
            if (pt === null || Array.from(pt).length > TEMPLATE_MAX_CHARS || new TextEncoder().encode(pt).length > TEMPLATE_MAX_BYTES) { return bad(deps); }
            ext.text_pt = pt;
        }
        for (const flag of ["quick", "retired"]) { if (body[flag] !== undefined) { if (typeof body[flag] !== "boolean") { return bad(deps); } ext[flag] = body[flag]; } }
        const hasExt = Object.keys(ext).length > 0;
        if (hasExt && !(await redesignReady(env))) { return notReady(deps); }
        const writeExt = async (id) => {
            if (!hasExt) { return; }
            await env.DB.prepare("INSERT OR IGNORE INTO social_inbox_template_ext (template_id, business_id, group_name, text_pt, quick, sort) VALUES (?, ?, 'Support', NULL, 0, 0)").bind(id, BIZ).run();
            const sets = [], bind = [];
            if (ext.group_name !== undefined) { sets.push("group_name = ?"); bind.push(ext.group_name); }
            if (ext.text_pt !== undefined) { sets.push("text_pt = ?"); bind.push(ext.text_pt || null); }
            if (ext.quick !== undefined) { sets.push("quick = ?"); bind.push(ext.quick ? 1 : 0); }
            if (ext.retired !== undefined) { sets.push("retired_at = ?"); bind.push(ext.retired ? isoOf(ms) : null); }
            await env.DB.prepare("UPDATE social_inbox_template_ext SET " + sets.join(", ") + " WHERE template_id = ? AND business_id = ?").bind(...bind, id, BIZ).run();
        };
        if (body.id) {
            const up = await env.DB.prepare("UPDATE social_inbox_template SET title = ?, text = ?, updated_at = ? WHERE id = ? AND business_id = ?").bind(title, text, isoOf(ms), body.id, BIZ).run();
            if (Number(up.meta.changes) !== 1) { return deps.jsonErr("Not found", 404); }
            await writeExt(body.id);
            await audit(env, actor, "template_save", null, ms);
            return deps.jsonOk({ id: body.id });
        }
        const n = await env.DB.prepare("SELECT COUNT(*) n FROM social_inbox_template WHERE business_id = ?").bind(BIZ).first();
        if (Number(n.n) >= TEMPLATE_CAP) { return deps.jsonErr2("Há modelos demais. Apague um antes.", "There are too many saved replies. Delete one first.", 409); }
        const id = crypto.randomUUID();
        await env.DB.prepare("INSERT INTO social_inbox_template (id, business_id, title, text, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id, BIZ, title, text, actor, isoOf(ms), isoOf(ms)).run();
        await writeExt(id);
        await audit(env, actor, "template_save", null, ms);
        return deps.jsonOk({ id });
    }
    if (typeof body.id !== "string" || !ID_RE.test(body.id)) { return bad(deps); }
    const del = await env.DB.prepare("DELETE FROM social_inbox_template WHERE id = ? AND business_id = ?").bind(body.id, BIZ).run();
    if (Number(del.meta.changes) !== 1) { return deps.jsonErr("Not found", 404); }
    if (await redesignReady(env)) { await env.DB.prepare("DELETE FROM social_inbox_template_ext WHERE template_id = ? AND business_id = ?").bind(body.id, BIZ).run(); }
    await audit(env, actor, "template_delete", null, ms);
    return deps.jsonOk({ deleted: true });
}

// ---- ice breakers and the persistent menu: they change what customers see on the LIVE Instagram profile -----------------
// Developer only. Without confirm: true the route only returns the preview and sends NOTHING to Meta. The shapes are UNVERIFIED.
async function profileAction(env, deps, body, actor, ms) {
    if (!["ice_breakers", "persistent_menu"].includes(body.kind) || !Array.isArray(body.items) || typeof body.connection_id !== "string" || !ID_RE.test(body.connection_id)) { return bad(deps); }
    const items = body.items.map((x) => cleanLine(x, PROFILE_TEXT_MAX)).filter(Boolean).slice(0, PROFILE_MAX_ITEMS);
    if (!items.length || items.length !== body.items.length) { return bad(deps); }
    const conn = await getConn(env, body.connection_id);
    if (!conn || conn.network !== "instagram" || !/^\d{1,40}$/.test(String(conn.account_id || ""))) { return deps.jsonErr("Not found", 404); }
    const shape = body.kind === "ice_breakers"
        ? { ice_breakers: [{ call_to_actions: items.map((q, i) => ({ question: q, payload: "ib" + (i + 1) })), locale: "default" }] }
        : { persistent_menu: [{ locale: "default", composer_input_disabled: false, call_to_actions: items.map((q, i) => ({ type: "postback", title: q.slice(0, 30), payload: "pm" + (i + 1) })) }] };
    if (body.confirm !== true) { return deps.jsonOk({ sent: false, preview: { kind: body.kind, account: accountLabel(conn), items }, confirm_needed: true }); }
    const tok = await metaPageToken(deps, env, conn, "inbox");
    if (!tok.ok) { return deps.jsonErr2("Esta conta não está conectada para isso.", "This account is not connected for that.", 502); }
    const r = await metaGraph(deps, tok.pageToken, "POST", "/" + conn.account_id + "/messenger_profile", shape);
    if (!r.ok) {
        return r.kind === "missing_scope"
            ? deps.jsonErr2("O Meta diz que falta uma permissão de mensagens do Instagram.", "Meta says an Instagram messaging permission is missing.", 502)
            : deps.jsonErr2("O Meta não aceitou.", "Meta did not accept it.", 502, { unknown: r.kind === "transient" });
    }
    await audit(env, actor, body.kind === "ice_breakers" ? "profile_ice_breakers" : "profile_persistent_menu", null, ms);
    return deps.jsonOk({ sent: true });
}

// ---- typing indicator: shown to a real customer, so OFF unless SOCIAL_INBOX_TYPING is 1; a person typing is the only trigger --------
async function typingAction(env, deps, body, c, ms) {
    if (env.SOCIAL_INBOX_TYPING !== "1") { return deps.jsonErr2("O indicador de digitação está desligado.", "The typing indicator is off.", 409); }
    if (typeof body.on !== "boolean") { return bad(deps); }
    if (c.blocked || c.status === "spam" || windowClosed(c, ms)) { return deps.jsonErr2("Não é possível agora.", "Not possible now.", 409); }
    const last = typingLast.get(c.id) || 0;
    if (body.on && ms - last < TYPING_GAP_MS) { return deps.jsonOk({ sent: false }); }
    if (body.on) { typingLast.set(c.id, ms); if (typingLast.size > 500) { typingLast.clear(); } }
    const conn = await getConn(env, c.connection_id);
    if (!conn) { return deps.jsonErr("Not found", 404); }
    return deps.jsonOk({ sent: await sendSenderAction(env, deps, conn, c, body.on ? "typing_on" : "typing_off") });
}

// ---- reply options a person chose: reply to one message, quick reply buttons ------------------------------------------------------------
async function replyOptions(env, body, c) {
    const opts = {};
    if (body.reply_to_mid !== undefined) {
        if (typeof body.reply_to_mid !== "string" || !body.reply_to_mid || body.reply_to_mid.length > 300 || body.reply_to_mid.indexOf("q:") === 0) { return null; }
        const m = await env.DB.prepare("SELECT 1 x FROM social_inbox_message WHERE mid = ? AND conversation_id = ? AND business_id = ?").bind(body.reply_to_mid, c.id, BIZ).first();
        if (!m) { return null; }
        opts.replyToMid = body.reply_to_mid;
    }
    if (body.quick_replies !== undefined) {
        if (!Array.isArray(body.quick_replies) || body.quick_replies.length > MAX_QUICK) { return null; }
        if (body.quick_replies.some((x) => typeof x !== "string" || Array.from(x.trim()).length > QUICK_TITLE_MAX)) { return null; }
        const qs = body.quick_replies.map((x) => cleanLine(x, QUICK_TITLE_MAX));
        if (qs.some((x) => !x) || qs.length !== body.quick_replies.length) { return null; }
        opts.quickReplies = qs.map((title) => ({ title, payload: title }));
    }
    return opts;
}

// A person picked a file and pressed Send. Multipart: conversation_id and file. Off unless SOCIAL_INBOX_ATTACH_SEND is 1.
async function sendFileAction(request, env, deps, actor, ms) {
    if (env.SOCIAL_INBOX_ATTACH_SEND !== "1") { return deps.jsonErr2("Enviar arquivos ainda não está disponível.", "Sending files is not available yet.", 503, { available: false }); }
    const form = await request.formData().catch(() => null);
    const id = form && form.get("conversation_id"), file = form && form.get("file");
    if (typeof id !== "string" || !ID_RE.test(id) || !file || typeof file.arrayBuffer !== "function") { return bad(deps); }
    const c = await getConv(env, id);
    if (!c) { return deps.jsonErr("Not found", 404); }
    const conn = await getConn(env, c.connection_id);
    if (!conn) { return deps.jsonErr("Not found", 404); }
    if (typeof file.size === "number" && file.size > SEND_FILE_MAX) { return deps.jsonErr2("O arquivo é grande demais.", "The file is too large.", 413); }   // before reading it into memory
    const bytes = new Uint8Array(await file.arrayBuffer());
    const r = await sendFileMessage(env, deps, conn, c, bytes, actor, ms);
    if (!r.refused) { await audit(env, actor, "send_file", c.id, ms); }
    return outcome(deps, r, c.id);
}

// A developer presses this once: each connected Facebook Page also gets the "feed" field (comments and reactions on the Page's posts),
// keeping the fields it already has (setting subscribed_fields replaces the list, so the current ones are read first and kept).
async function subscribeFeedAction(env, deps, actor, ms) {
    const conns = (await env.DB.prepare("SELECT * FROM social_connection WHERE business_id = ? AND network = 'facebook'").bind(BIZ).all()).results || [];
    const out = [];
    for (const conn of conns) {
        const tok = await metaPageToken(deps, env, conn, "inbox");
        const account = accountLabel(conn);
        if (!tok.ok) { out.push({ account, ok: false, error: String(tok.kind).slice(0, 30) }); continue; }
        const cur = await metaGraph(deps, tok.pageToken, "GET", "/" + tok.pageId + "/subscribed_apps", {});
        // Only OUR app's entry is read. Setting subscribed_fields replaces the whole list, so when the read fails or our fields are
        // not there the POST is skipped: it could otherwise drop the message fields of this Page.
        const mine = cur.ok && Array.isArray(cur.data.data) ? cur.data.data.find((a) => a && String(a.id) === OUR_APP_ID) : null;
        const have = mine && Array.isArray(mine.subscribed_fields) ? mine.subscribed_fields.filter((x) => typeof x === "string" && NAME_RE.test(x)) : [];
        if (!have.length) { out.push({ account, ok: false, error: cur.ok ? "no_current_fields" : String(cur.kind).slice(0, 30), fields: [] }); continue; }
        const fields = Array.from(new Set(have.concat(["feed"])));
        const r = await metaGraph(deps, tok.pageToken, "POST", "/" + tok.pageId + "/subscribed_apps", { subscribed_fields: fields.join(",") });
        out.push({ account, ok: !!r.ok, error: r.ok ? null : String(r.kind).slice(0, 30), fields: r.ok ? fields : [] });
    }
    await audit(env, actor, "subscribe_feed", null, ms);
    return deps.jsonOk({ accounts: out });
}

async function handle(request, env, action, deps, extra, user) {
    if (CLIENT && !CLIENT_INBOX_ACTIONS.includes(action)) { return deps.jsonErr("Not found", 404); }
    if (DEV_ONLY.includes(action) && user.role !== "developer") { return deps.jsonErr("Forbidden", 403); }
    try {
        if (!(await inboxReady(env))) { return notReady(deps); }
        const ms = typeof deps.now === "function" ? deps.now() : Date.now();
        const actor = CLIENT ? clientActor(user) : (String(user.email || "").toLowerCase() || deps.actorName(user));
        const d = Object.assign({}, deps, { userEmail: actor });
        if (action === "list") { return await listAction(request, env, d, ms); }
        if (action === "file") { return await fileAction(env, d, extra); }
        if (action === "templates") { return await templatesAction(env, d, "templates", {}, actor, ms); }
        if (action === "send-file") { return await sendFileAction(request, env, d, actor, ms); }
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) { return bad(d); }
        if (action === "template-save" || action === "template-delete") { return await templatesAction(env, d, action, body, actor, ms); }
        if (action === "profile-set") { return await profileAction(env, d, body, actor, ms); }
        if (action === "backfill-names") { return await backfillAction(env, d, body, actor, ms); }
        if (action === "subscribe-feed") { return await subscribeFeedAction(env, d, actor, ms); }
        if (action === "meta-check") { return await metaCheckAction(env, d); }
        if (action === "setup") { const r = await inboxSetup(env, d, BIZ); await audit(env, actor, "setup", null, ms); return d.jsonOk({ accounts: r }); }
        if (action === "retry") {
            if (typeof body.message_id !== "string" || !ID_RE.test(body.message_id)) { return bad(d); }
            const m = await env.DB.prepare("SELECT * FROM social_inbox_message WHERE id = ? AND business_id = ?").bind(body.message_id, BIZ).first();
            const c = m && await getConv(env, m.conversation_id);
            const conn = c && await getConn(env, c.connection_id);
            if (!m || !c || !conn) { return d.jsonErr("Not found", 404); }
            return outcome(d, await retryReply(env, d, conn, c, m, ms), c.id);
        }
        if (typeof body.conversation_id !== "string" || !ID_RE.test(body.conversation_id)) { return bad(d); }
        if (action === "reply" && typeof body.text !== "string") { return bad(d); }
        if (CLIENT && action === "reply" && body.quick_replies !== undefined) { return bad(d); }   // buttons a customer would see: not for client accounts
        if (action === "status" && !["open", "done", "spam"].includes(body.status)) { return bad(d); }
        for (const flag of ["assigned", "blocked"]) { if (body[flag] !== undefined && typeof body[flag] !== "boolean") { return bad(d); } }
        if (action === "open") { return await openAction(env, d, body, actor, ms); }
        if (action === "handoff" || action === "handoff-clear") {
            if (!(await handoffReady(env))) { return notReadyHand(d); }
        }
        if (action === "handoff") {
            // only a real staff person other than the actor, a note of 200 characters or fewer, a known label
            const people = await staffPeople(env);
            const to = typeof body.to === "string" ? body.to.trim().toLowerCase() : "";
            const note = cleanNote(body.note);
            const labelOk = body.label === undefined || body.label === null || LABELS.includes(body.label);
            if (!to || to === actor || !people.some((p) => p.email === to) || !note.ok || !labelOk) { return bad(d); }
            d._hand = { to, note: note.value, label: body.label || null };
        }
        const c = await getConv(env, body.conversation_id);
        if (!c) { return d.jsonErr("Not found", 404); }
        if (action === "reply") {
            const conn = await getConn(env, c.connection_id);
            if (!conn) { return d.jsonErr("Not found", 404); }
            const opts = await replyOptions(env, body, c);
            if (!opts) { return bad(d); }
            return outcome(d, await queueReply(env, d, conn, c, body.text, actor, ms, opts), c.id);
        }
        if (action === "typing") { return await typingAction(env, d, body, c, ms); }
        if (action === "assign") {
            const to = body.assigned === false ? null : actor;
            const hand = await handoffReady(env);   // taking it or letting it go also clears a pending hand off
            await env.DB.prepare("UPDATE social_inbox_conversation SET assigned_to = ?" + (hand ? ", handoff_seen = 1" : "") + " WHERE id = ? AND business_id = ?").bind(to, c.id, BIZ).run();
            await audit(env, actor, "assign", c.id, ms);
            return d.jsonOk({ conversation: convOut(Object.assign({}, c, { assigned_to: to }, hand ? { handoff_seen: 1 } : {}), ms) });
        }
        if (action === "handoff") {
            const r = d._hand;
            await env.DB.prepare("UPDATE social_inbox_conversation SET assigned_to = ?, handoff_note = ?, handoff_label = ?, handoff_by = ?, handoff_at = ?, handoff_seen = 0 WHERE id = ? AND business_id = ?").bind(r.to, r.note, r.label, actor, isoOf(ms), c.id, BIZ).run();
            await audit(env, actor, "handoff", c.id, ms);
            return d.jsonOk({ conversation: convOut(Object.assign({}, c, { assigned_to: r.to, handoff_note: r.note, handoff_label: r.label, handoff_by: actor, handoff_at: isoOf(ms), handoff_seen: 0 }), ms) });
        }
        if (action === "handoff-clear") {
            if (String(c.assigned_to || "").toLowerCase() !== actor) { return d.jsonErr("Forbidden", 403); }
            if (!handoffPending(c)) { return bad(d); }
            await env.DB.prepare("UPDATE social_inbox_conversation SET handoff_seen = 1 WHERE id = ? AND business_id = ?").bind(c.id, BIZ).run();
            await audit(env, actor, "handoff_clear", c.id, ms);
            return d.jsonOk({ conversation: convOut(Object.assign({}, c, { handoff_seen: 1 }), ms) });
        }
        if (action === "status") {
            await env.DB.prepare("UPDATE social_inbox_conversation SET status = ? WHERE id = ? AND business_id = ?").bind(body.status, c.id, BIZ).run();
            await audit(env, actor, "status", c.id, ms);
            return d.jsonOk({ conversation: convOut(Object.assign({}, c, { status: body.status }), ms) });
        }
        if (action === "block") {
            const on = body.blocked !== false;
            await env.DB.prepare("UPDATE social_inbox_conversation SET blocked = ?, status = ? WHERE id = ? AND business_id = ?").bind(on ? 1 : 0, on ? "spam" : "open", c.id, BIZ).run();
            await audit(env, actor, on ? "block" : "unblock", c.id, ms);
            return d.jsonOk({ conversation: convOut(Object.assign({}, c, { blocked: on ? 1 : 0, status: on ? "spam" : "open" }), ms) });
        }
        if (action === "delete-person") {
            const r = await deletePerson(env, BIZ, c.id);
            await audit(env, actor, "delete_person", c.id, ms);
            return d.jsonOk({ deleted: true, messages: r ? r.messages : 0 });
        }
        return d.jsonErr("Not found", 404);
    } catch (e) {
        console.error("handleBsSocialInbox " + action, scrub(e && e.message));
        return deps.jsonErr2("Não foi possível agora. Tente novamente.", "That did not work. Please try again.", 500);
    }
}

// GET a saved attachment: staff only, the business checked, never public, never sniffed.
async function fileAction(env, deps, extra) {
    if (!extra || typeof extra.message_id !== "string" || !ID_RE.test(extra.message_id) || !Number.isInteger(extra.n) || extra.n < 0) { return deps.jsonErr("Not found", 404); }
    const m = await env.DB.prepare("SELECT attachments FROM social_inbox_message WHERE id = ? AND business_id = ?").bind(extra.message_id, BIZ).first();
    let list = [];
    try { list = JSON.parse((m && m.attachments) || "[]"); } catch (e) { list = []; }
    const a = Array.isArray(list) ? list.find((x) => x && x.n === extra.n) : null;
    // Only keys under this business's own folder are ever read.
    if (!a || !a.saved || typeof a.key !== "string" || a.key.indexOf("social-inbox/" + BIZ + "/") !== 0 || !env.ASSETS) { return deps.jsonErr("Not found", 404); }
    const obj = await env.ASSETS.get(a.key);
    if (!obj) { return deps.jsonErr("Not found", 404); }
    const download = !!a.download_only || !["image/png", "image/jpeg"].includes(a.content_type);
    const headers = Object.assign({}, deps.cors || {}, {
        "Content-Type": a.download_only ? "application/octet-stream" : String(a.content_type || "application/octet-stream"),
        "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'; sandbox"
    });
    if (download) { headers["Content-Disposition"] = 'attachment; filename="attachment-' + extra.n + '"'; }
    return new Response(obj.body, { status: 200, headers });
}

return { handle };
}

// ---- the two entries -----------------------------------------------------------------------------------------------------
async function enter(request, env, action, deps, extra, side) {
    const user = await deps.authenticate(request, env);
    const gate = socialGate(user, deps, side);
    if (gate.status === 401) { return deps.jsonErr("Unauthorized", 401); }
    if (gate.status !== 200) { return deps.jsonErr("Forbidden", 403); }
    if (side === "client" && CLIENT_LIMITED.includes(action) && await clientLimited(env, gate.business, user)) {
        return deps.jsonErr2("Muitas tentativas. Espere um pouco.", "Too many tries. Wait a moment.", 429);
    }
    return await routesFor(gate.business).handle(request, env, action, deps, extra, user);
}
export function handleBsSocialInbox(request, env, action, deps, extra) { return enter(request, env, action, deps, extra, "staff"); }
export function handlePortalSocialInbox(request, env, action, deps, extra) { return enter(request, env, action, deps, extra, "client"); }
