// Staff routes of the Apex Social Inbox (Phase 1). Modelled on handleBsSocial in worker/index.js:
// authenticate, bsIsStaff else 403, and the business is the constant "apex": it never comes from
// the address or the body. Everything the handler needs from index.js is passed in as deps:
//   { authenticate, bsIsStaff, jsonOk, jsonErr, jsonErr2, actorName, cors?, now?,
//     fetch, open, notify, push, quiet, attachmentTimeoutMs? }
// Message text is data. It is returned as plain strings and never acted on.

import { inboxReady, inboxSetup, STAFF_ROLES, queueReply, retryReply, deletePerson, publicAttachments, INBOX_BUSINESS, UNSUPPORTED_MARK, accountLabel, addInboxUsage } from "./social-inbox.mjs";
import { collabForConversation } from "./social-collab.mjs";
import { scrub, metaGraph, metaPageToken, resolveToken } from "./social-meta.mjs";
import { conversationLabel, lookupProfile, writeProfile, maskPerson, cleanHandle } from "./social-inbox-people.mjs";
import { parseMarker, rowSentence, isEmojiOnly, emojiOf, describeItem } from "./social-inbox-kinds.mjs";

const BIZ = INBOX_BUSINESS;
const H_MS = 3600000, D_MS = 86400000;
const ROUTE_NETWORKS = ["facebook", "instagram"], ROUTE_LANGS = ["en", "pt"], ROUTE_STATES = ["unread", "open", "done", "mine", "spam", "forme"];
const DEV_ONLY = ["backfill-names", "meta-check"];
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
function convOut(c, ms) {
    const open = !!c.window_expires_at && Date.parse(c.window_expires_at) > ms && !c.blocked && c.status !== "spam";
    return {
        id: c.id, connection_id: c.connection_id, network: c.network, language: c.language, customer_key: c.customer_key, customer_label: label(c), customer_name: c.customer_name || null, customer_handle: c.customer_handle || null,
        preview_kind: previewKind(c),
        status: c.status, unread_count: Number(c.unread_count) || 0, assigned_to: c.assigned_to || null, last_message_at: c.last_message_at, last_preview: c.last_preview,
        window_open: open, window_expires_at: c.window_expires_at || null, blocked: !!c.blocked,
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
    const cred = !!conn.sealed_token || !!(conn.business_id === BIZ && env.SOCIAL_META_INBOX_TOKEN);
    if (!cred || conn.state === "not_connected") { return "not_connected"; }
    if (conn.state === "needs_reconnect") { return "needs_reconnect"; }
    if (conn.state === "missing_scope" || conn.state === "blocked_by_meta") { return conn.state; }
    const fresh = !!conn.webhook_last_event_at && Date.parse(conn.webhook_last_event_at) >= ms - 2 * D_MS;
    if (!conn.webhook_subscribed && !fresh) { return "no_webhook"; }
    if (!fresh) { return "stale_webhook"; }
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
function itemOut(m) {
    const d = itemOf(m);
    if (d.kind === "text") { return null; }
    return { kind: d.kind, detail: d.kind === "story_reply" ? "" : d.detail.split("|").pop(), en: rowSentence(d.kind, d.detail, "en"), pt: rowSentence(d.kind, d.detail, "pt") };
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
    const total = await env.DB.prepare("SELECT COALESCE(SUM(unread_count), 0) n FROM social_inbox_conversation WHERE business_id = ? AND status <> 'spam' AND blocked = 0").bind(BIZ).first();
    const per = (await env.DB.prepare("SELECT connection_id, SUM(unread_count) n FROM social_inbox_conversation WHERE business_id = ? AND status <> 'spam' AND blocked = 0 GROUP BY connection_id").bind(BIZ).all()).results || [];
    const counts = {};
    per.forEach((r) => { counts[r.connection_id] = Number(r.n) || 0; });
    const conns = (await env.DB.prepare("SELECT id, business_id, network, language, name, handle, state, sealed_token, webhook_subscribed, webhook_last_event_at FROM social_connection WHERE business_id = ? AND network IN ('facebook', 'instagram') ORDER BY network DESC, language DESC").bind(BIZ).all()).results || [];
    let forMe = 0;
    if (ready) { forMe = Number((await env.DB.prepare("SELECT COUNT(*) n FROM social_inbox_conversation c WHERE c.business_id = ? AND " + FOR_ME_SQL).bind(BIZ, String(deps.userEmail || "")).first()).n) || 0; }
    return deps.jsonOk({
        me: String(deps.userEmail || ""), people: (await staffPeople(env)).map((p) => ({ email: p.email, name: p.name })), handoff_ready: ready, for_me_count: forMe,
        conversations: page.map((c) => convOut(c, ms)),
        unread_total: Number(total.n) || 0, counts,
        accounts: conns.map((a) => ({ id: a.id, network: a.network, language: a.language, name: a.name, handle: a.handle, health: health(a, env, ms), unread: counts[a.id] || 0 })),
        next_before: more ? page[page.length - 1].last_message_at + "|" + page[page.length - 1].id : null
    });
}

async function openAction(env, deps, body, actor, ms) {
    const c = await getConv(env, body.conversation_id);
    if (!c) { return deps.jsonErr("Not found", 404); }
    const rows = (await env.DB.prepare("SELECT id, direction, text, attachments, sent_by, status, error_code, attempts, created_at FROM social_inbox_message WHERE conversation_id = ? AND business_id = ? ORDER BY created_at DESC, id DESC LIMIT 200").bind(c.id, BIZ).all()).results || [];
    await env.DB.prepare("UPDATE social_inbox_conversation SET unread_count = 0 WHERE id = ? AND business_id = ?").bind(c.id, BIZ).run();
    await audit(env, actor, "read", c.id, ms);
    const fresh = Object.assign({}, c, { unread_count: 0 });
    const collabs = await collabForConversation(env, c.id);
    const left = c.window_expires_at ? Math.max(0, Math.floor((Date.parse(c.window_expires_at) - ms) / H_MS)) : 0;
    return deps.jsonOk({
        conversation: convOut(fresh, ms), window_open: convOut(fresh, ms).window_open, window_hours_left: left,
        messages: rows.reverse().map((m) => ({
            id: m.id, direction: m.direction, text: m.text, item: itemOut(m), attachments: publicAttachments(m.attachments), collab: collabs.find((x) => x.message_id === m.id) || null, sent_by: m.sent_by || null,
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

export async function handleBsSocialInbox(request, env, action, deps, extra) {
    const user = await deps.authenticate(request, env);
    if (!user) { return deps.jsonErr("Unauthorized", 401); }
    if (!deps.bsIsStaff(user)) { return deps.jsonErr("Forbidden", 403); }
    if (DEV_ONLY.includes(action) && user.role !== "developer") { return deps.jsonErr("Forbidden", 403); }
    try {
        if (!(await inboxReady(env))) { return notReady(deps); }
        const ms = typeof deps.now === "function" ? deps.now() : Date.now();
        const actor = String(user.email || "").toLowerCase() || deps.actorName(user);
        const d = Object.assign({}, deps, { userEmail: actor });
        if (action === "list") { return await listAction(request, env, d, ms); }
        if (action === "file") { return await fileAction(env, d, extra); }
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) { return bad(d); }
        if (action === "backfill-names") { return await backfillAction(env, d, body, actor, ms); }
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
            return outcome(d, await queueReply(env, d, conn, c, body.text, actor, ms), c.id);
        }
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
