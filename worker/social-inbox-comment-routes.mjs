// Staff routes for comments, mentions and tags in the Apex Social Inbox (Instagram and Facebook).
// Same gate as the direct message routes: authenticate, bsIsStaff else 403, the business is the constant "apex"
// (never from the address or the body), every id is looked up in its table with business_id.
// A person presses every button: nothing here replies, hides, deletes, privately replies or turns comments off by itself.
// Meta's refusals never change a connection's health (the direct message inbox must never lose health because of these routes).
// Text of customers is data: returned as plain strings and never acted on, never logged, never put in an crAudit row.

import { inboxReady, addInboxUsage } from "./social-inbox.mjs";
import { commentsReady, deleteCommentsByAuthor } from "./social-inbox-comments.mjs";
import { metaGraph, metaPageToken, scrub } from "./social-meta.mjs";
import { lookupProfile, writeProfile, cleanHandle } from "./social-inbox-people.mjs";
import { socialGate, clientActor, clientLimited } from "./social-business.mjs";
import { redesignReady, staffPeople, topicExists } from "./social-inbox-redesign-lib.mjs";

const CR_ID_RE = /^[A-Za-z0-9_:.\-]{1,80}$/;
const CR_DIGITS = /^\d{1,40}$/;
const CR_H_MS = 3600000, CR_D_MS = 86400000;
export const COMMENT_REPLY_MAX_CHARS = 2200;
export const PRIVATE_REPLY_MAX_BYTES = 1000;
export const PRIVATE_REPLY_DAYS = 7;
export const COMMENT_REPLY_CAP_HOUR = 30;
export const COMMENT_REPLY_CAP_DAY = 300;
export const COMMENT_ACTION_CAP_HOUR = 120;

// The only actions a client login may call (anything else is 404 for a client): no comments on/off switch, no reply
// on someone else's post (mention reply), no delete by person.
export const CLIENT_COMMENT_ACTIONS = ["comments-list", "mentions-list", "comment-open", "comment-reply", "comment-hide", "comment-delete", "comment-private", "mention-status"];
const CLIENT_COMMENT_LIMITED = ["comment-reply", "comment-hide", "comment-delete", "comment-private"];

// One implementation for every business: the functions below are made once per business id (CR_BIZ is fixed inside build).
const CR_BUILT = new Map();
function crRoutesFor(business) {
    if (!CR_BUILT.has(business)) { CR_BUILT.set(business, crBuild(business, business !== "apex")); }
    return CR_BUILT.get(business);
}
function crBuild(CR_BIZ, CR_CLIENT) {
const crIso = (ms) => new Date(ms).toISOString();
const crBad = (deps) => deps.jsonErr2("Dados inválidos.", "Invalid data.", 400);
const crNotReady = (deps) => deps.jsonErr2("Ainda não disponível.", "Not available yet.", 503, { available: false });
const crWritten = (res) => Number(res && res.meta && (res.meta.rows_written != null ? res.meta.rows_written : res.meta.changes)) || 0;
const changed = (res) => Number(res && res.meta && res.meta.changes) || 0;

async function crAudit(env, actor, action, rowId, ms) {
    await env.DB.prepare("INSERT INTO social_inbox_audit (id, business_id, actor, action, conversation_id, at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), CR_BIZ, actor, action, rowId || null, crIso(ms)).run();
}
const crGetConn = (env, id) => env.DB.prepare("SELECT * FROM social_connection WHERE id = ? AND business_id = ?").bind(id, CR_BIZ).first();
const getComment = (env, id) => env.DB.prepare("SELECT * FROM social_inbox_comment WHERE id = ? AND business_id = ?").bind(id, CR_BIZ).first();
const getMention = (env, id) => env.DB.prepare("SELECT * FROM social_inbox_mention WHERE id = ? AND business_id = ? AND media_id <> '__poll__'").bind(id, CR_BIZ).first();

// The Meta permission an action needs, named in the refusal ("Meta says permission X is missing").
function permissionFor(network, what) {
    if (network === "facebook") { return "pages_manage_engagement"; }
    if (what === "private") { return "instagram_manage_messages"; }
    if (what === "toggle") { return "instagram_manage_comments"; }
    return "instagram_manage_comments";
}
// A plain refusal from a failed Meta call: never Meta's text, never a token. unknown = the answer was lost, it may have gone out.
function metaRefusal(deps, r, permission, unknownPt, unknownEn) {
    if (r.kind === "missing_scope") { return deps.jsonErr2("O Meta diz que falta a permissão " + permission + ".", "Meta says permission " + permission + " is missing.", 502, { permission }); }
    if (r.kind === "auth") { return deps.jsonErr2("O Meta recusou o acesso desta conta. Peça à Nicole para atualizar a conexão.", "Meta refused access for this account. Ask Nicole to refresh the connection.", 502); }
    if (r.kind === "rate") { return deps.jsonErr2("O Meta diz que há pedidos demais. Tente mais tarde.", "Meta says there are too many requests. Try again later.", 429); }
    if (r.kind === "blocked") { return deps.jsonErr2("O Meta bloqueou esta ação.", "Meta blocked this action.", 502); }
    if (r.kind === "transient") { return deps.jsonErr2(unknownPt || "Pode ter sido enviado. Confira no Instagram ou no Facebook.", unknownEn || "It may have gone through. Check Instagram or Facebook.", 502, { unknown: true }); }
    if (r.kind === "not_connected" || r.kind === "needs_reconnect" || r.kind === "not_found") { return deps.jsonErr2("Esta conta não está conectada para isso.", "This account is not connected for that.", 502); }
    return deps.jsonErr2("O Meta não aceitou.", "Meta did not accept it.", 502);
}
// The kind of failure that proves nothing was sent (anything but a lost answer).
const nothingSent = (r) => r.kind !== "transient";

async function withPage(env, deps, conn) {
    const tok = await metaPageToken(deps, env, conn, "inbox");
    return tok;
}

async function actionCapHit(env, ms) {
    const r = await env.DB.prepare("SELECT COUNT(*) n FROM social_inbox_audit WHERE business_id = ? AND action IN ('comment_reply', 'comment_hide', 'comment_unhide', 'comment_delete', 'comment_private_reply') AND at >= ?").bind(CR_BIZ, crIso(ms - CR_H_MS)).first();
    return Number(r && r.n) >= COMMENT_ACTION_CAP_HOUR;
}
async function crReplyCapHit(env, table, conn, ms) {
    const col = table === "social_inbox_comment" ? "our_reply_id" : "our_reply_id";
    const q = (since) => env.DB.prepare("SELECT COUNT(*) n FROM " + table + " WHERE business_id = ? AND connection_id = ? AND " + col + " IS NOT NULL AND handled_at >= ?").bind(CR_BIZ, conn.id, crIso(since)).first();
    if (Number((await q(ms - CR_H_MS)).n) >= COMMENT_REPLY_CAP_HOUR) { return true; }
    return Number((await q(ms - CR_D_MS)).n) >= COMMENT_REPLY_CAP_DAY;
}
const CR_CAP_REFUSAL = (deps) => deps.jsonErr2("Limite de respostas atingido. Tente mais tarde.", "Reply limit reached. Try again later.", 429);

function replyTextRefusal(deps, text, maxChars) {
    if (typeof text !== "string") { return crBad(deps); }
    if (!text.trim()) { return deps.jsonErr2("Escreva uma resposta.", "Write a reply first.", 409); }
    if (Array.from(text).length > maxChars) { return deps.jsonErr2("A resposta passa de " + maxChars + " caracteres.", "The reply is over " + maxChars + " characters.", 409); }
    return null;
}

// ---- what a row looks like to the page ---------------------------------------------------------------------------
function who(c) {
    const n = c.author_name, h = c.author_handle;
    if (n && h) { return n + " (@" + h + ")"; }
    if (n) { return n; }
    if (h) { return "@" + h; }
    return (c.network === "instagram" ? "Instagram" : "Facebook") + " ..." + String(c.author_key || "").slice(-4);
}
function commentOut(c, ms) {
    const age = Date.parse(c.created_at);
    const daysLeft = Number.isFinite(age) ? Math.max(0, Math.ceil((age + PRIVATE_REPLY_DAYS * CR_D_MS - ms) / CR_D_MS)) : 0;
    const isReaction = typeof c.text === "string" && /^\[reaction(:[a-z_]+)?\]$/.test(c.text);
    return {
        id: c.id, connection_id: c.connection_id, network: c.network, language: c.language, who: who(c), author_name: c.author_name || null, author_handle: c.author_handle || null,
        text: c.status === "deleted" ? null : (isReaction ? null : c.text), is_reaction: isReaction, reaction: isReaction ? String(c.text).slice(10, -1) || null : null,
        reply: !!c.parent_comment_id, status: c.status, created_at: c.created_at, post_title: c.post_title || null, post_link: c.post_link || null,
        replied: !!c.our_reply_id && c.our_reply_id.indexOf("q:") !== 0, reply_unknown: !!c.our_reply_id && c.our_reply_id.indexOf("q:") === 0,
        media_known: !!c.media_id && c.network === "instagram", private_replied: !!c.private_replied_at, private_days_left: c.private_replied_at || c.status === "deleted" || isReaction ? 0 : (daysLeft > 0 && ms - age <= PRIVATE_REPLY_DAYS * CR_D_MS ? daysLeft : 0)
    };
}
function mentionOut(m) {
    return {
        id: m.id, connection_id: m.connection_id, kind: m.kind, who: m.author_handle ? "@" + m.author_handle : (m.author_name || "Instagram"), author_handle: m.author_handle || null, text: m.text || null,
        permalink: m.permalink || null, media_type: m.media_type || null, status: m.status, created_at: m.created_at, replied: !!m.our_reply_id && m.our_reply_id.indexOf("q:") !== 0, reply_unknown: !!m.our_reply_id && m.our_reply_id.indexOf("q:") === 0,
        can_reply: m.kind !== "tag"
    };
}

// ---- lists -----------------------------------------------------------------------------------------------------------
async function listComments(request, env, deps, ms) {
    const q = new URL(request.url).searchParams;
    const network = q.get("network"), language = q.get("language"), connection = q.get("connection_id"), status = q.get("status"), before = q.get("before"), limitText = q.get("limit");
    if ((network !== null && !["facebook", "instagram"].includes(network)) || (language !== null && !["en", "pt"].includes(language)) || (status !== null && !["new", "seen", "hidden", "deleted", "replied"].includes(status))) { return crBad(deps); }
    if ((connection !== null && !CR_ID_RE.test(connection)) || (limitText !== null && !/^\d{1,3}$/.test(limitText)) || (before !== null && !/^[0-9T:.\-Z]{1,40}\|[A-Za-z0-9\-]{1,80}$/.test(before))) { return crBad(deps); }
    const limit = Math.min(50, Math.max(1, limitText === null ? 50 : Number(limitText)));
    const where = ["business_id = ?"], bind = [CR_BIZ];
    if (network) { where.push("network = ?"); bind.push(network); }
    if (language) { where.push("language = ?"); bind.push(language); }
    if (connection) { where.push("connection_id = ?"); bind.push(connection); }
    if (status) { where.push("status = ?"); bind.push(status); } else { where.push("status <> 'deleted'"); }
    if (before) { const [ts, id] = before.split("|"); where.push("(created_at < ? OR (created_at = ? AND id < ?))"); bind.push(ts, ts, id); }
    const rows = (await env.DB.prepare("SELECT * FROM social_inbox_comment WHERE " + where.join(" AND ") + " ORDER BY created_at DESC, id DESC LIMIT ?").bind(...bind, limit + 1).all()).results || [];
    const more = rows.length > limit, page = rows.slice(0, limit);
    const unread = await env.DB.prepare("SELECT COUNT(*) n FROM social_inbox_comment WHERE business_id = ? AND status = 'new'").bind(CR_BIZ).first();
    const per = (await env.DB.prepare("SELECT connection_id, COUNT(*) n FROM social_inbox_comment WHERE business_id = ? AND status = 'new' GROUP BY connection_id").bind(CR_BIZ).all()).results || [];
    const counts = {}; per.forEach((r) => { counts[r.connection_id] = Number(r.n) || 0; });
    return deps.jsonOk({ comments: page.map((c) => commentOut(c, ms)), unread_total: Number(unread.n) || 0, counts, next_before: more ? page[page.length - 1].created_at + "|" + page[page.length - 1].id : null });
}

async function openComment(env, deps, body, actor, ms) {
    const c = await getComment(env, body.id);
    if (!c) { return deps.jsonErr("Not found", 404); }
    if (c.status === "new") { await env.DB.prepare("UPDATE social_inbox_comment SET status = 'seen' WHERE id = ? AND business_id = ? AND status = 'new'").bind(c.id, CR_BIZ).run(); c.status = "seen"; }
    const replies = (await env.DB.prepare("SELECT * FROM social_inbox_comment WHERE business_id = ? AND parent_comment_id = ? ORDER BY created_at LIMIT 50").bind(CR_BIZ, c.comment_id).all()).results || [];
    await crAudit(env, actor, "comment_read", c.id, ms);
    return deps.jsonOk({ comment: commentOut(c, ms), replies: replies.map((r) => commentOut(r, ms)) });
}

async function listMentions(request, env, deps) {
    const q = new URL(request.url).searchParams;
    const status = q.get("status"), kind = q.get("kind"), limitText = q.get("limit");
    if ((status !== null && !["new", "seen", "replied", "ignored"].includes(status)) || (kind !== null && !["caption", "comment", "tag"].includes(kind)) || (limitText !== null && !/^\d{1,3}$/.test(limitText))) { return crBad(deps); }
    const limit = Math.min(50, Math.max(1, limitText === null ? 50 : Number(limitText)));
    const where = ["business_id = ?", "media_id <> '__poll__'"], bind = [CR_BIZ];
    if (status) { where.push("status = ?"); bind.push(status); } else { where.push("status <> 'ignored'"); }
    if (kind) { where.push("kind = ?"); bind.push(kind); }
    const rows = (await env.DB.prepare("SELECT * FROM social_inbox_mention WHERE " + where.join(" AND ") + " ORDER BY created_at DESC, id DESC LIMIT ?").bind(...bind, limit).all()).results || [];
    const unread = await env.DB.prepare("SELECT COUNT(*) n FROM social_inbox_mention WHERE business_id = ? AND status = 'new' AND media_id <> '__poll__'").bind(CR_BIZ).first();
    return deps.jsonOk({ mentions: rows.map(mentionOut), unread_total: Number(unread.n) || 0 });
}

// ---- public reply to a comment ---------------------------------------------------------------------------------------------
// The attempt is claimed first (our_reply_id = q:<id>), so a second press while one is in flight, or after a lost answer, sends nothing.
async function replyToComment(env, deps, body, actor, ms) {
    const bt = replyTextRefusal(deps, body.text, COMMENT_REPLY_MAX_CHARS);
    if (bt) { return bt; }
    const c = await getComment(env, body.id);
    if (!c) { return deps.jsonErr("Not found", 404); }
    const conn = await crGetConn(env, c.connection_id);
    if (!conn) { return deps.jsonErr("Not found", 404); }
    if (c.status === "deleted") { return deps.jsonErr2("Este comentário foi apagado.", "This comment was deleted.", 409); }
    if (/^\[reaction/.test(c.text || "")) { return deps.jsonErr2("Uma reação não recebe resposta.", "A reaction cannot be answered.", 409); }
    if (c.our_reply_id) { return c.our_reply_id.indexOf("q:") === 0 ? deps.jsonErr2("Desconhecido: confira no Instagram ou no Facebook antes de tentar de novo.", "Unknown: check Instagram or Facebook before trying again.", 409, { unknown: true }) : deps.jsonErr2("Este comentário já foi respondido.", "This comment was already answered.", 409); }
    if (await crReplyCapHit(env, "social_inbox_comment", conn, ms)) { return CR_CAP_REFUSAL(deps); }
    if (await actionCapHit(env, ms)) { return CR_CAP_REFUSAL(deps); }
    const claim = await env.DB.prepare("UPDATE social_inbox_comment SET our_reply_id = ?, handled_by = ?, handled_at = ? WHERE id = ? AND business_id = ? AND our_reply_id IS NULL AND status <> 'deleted'").bind("q:" + crypto.randomUUID(), actor, crIso(ms), c.id, CR_BIZ).run();
    if (changed(claim) !== 1) { return deps.jsonErr2("Já estamos enviando uma resposta.", "A reply is already being sent.", 409); }
    const tok = await withPage(env, deps, conn);
    if (!tok.ok) { await env.DB.prepare("UPDATE social_inbox_comment SET our_reply_id = NULL WHERE id = ? AND business_id = ? AND our_reply_id LIKE 'q:%'").bind(c.id, CR_BIZ).run(); return metaRefusal(deps, tok, permissionFor(conn.network, "reply")); }
    const path = conn.network === "instagram" ? "/" + c.comment_id + "/replies" : "/" + c.comment_id + "/comments";
    const r = await metaGraph(deps, tok.pageToken, "POST", path, { message: body.text });
    if (!r.ok) {
        if (nothingSent(r)) { await env.DB.prepare("UPDATE social_inbox_comment SET our_reply_id = NULL WHERE id = ? AND business_id = ? AND our_reply_id LIKE 'q:%'").bind(c.id, CR_BIZ).run(); }
        return metaRefusal(deps, r, permissionFor(conn.network, "reply"), "Pode ter sido enviada. Confira no Instagram ou no Facebook antes de tentar de novo.", "It may have been sent. Check Instagram or Facebook before trying again.");
    }
    const replyId = r.data && typeof r.data.id === "string" && r.data.id ? r.data.id : "sent";
    await env.DB.prepare("UPDATE social_inbox_comment SET our_reply_id = ?, status = CASE WHEN status = 'hidden' THEN 'hidden' ELSE 'replied' END WHERE id = ? AND business_id = ?").bind(replyId, c.id, CR_BIZ).run();
    await crAudit(env, actor, "comment_reply", c.id, ms);
    return deps.jsonOk({ replied: true });
}

// ---- hide, unhide, delete -----------------------------------------------------------------------------------------------------
async function hideComment(env, deps, body, actor, ms) {
    if (typeof body.hidden !== "boolean") { return crBad(deps); }
    const c = await getComment(env, body.id);
    if (!c) { return deps.jsonErr("Not found", 404); }
    const conn = await crGetConn(env, c.connection_id);
    if (!conn) { return deps.jsonErr("Not found", 404); }
    if (c.status === "deleted") { return deps.jsonErr2("Este comentário foi apagado.", "This comment was deleted.", 409); }
    if (await actionCapHit(env, ms)) { return CR_CAP_REFUSAL(deps); }
    const tok = await withPage(env, deps, conn);
    if (!tok.ok) { return metaRefusal(deps, tok, permissionFor(conn.network, "hide")); }
    const r = await metaGraph(deps, tok.pageToken, "POST", "/" + c.comment_id, conn.network === "instagram" ? { hide: body.hidden } : { is_hidden: body.hidden });
    if (!r.ok) { return metaRefusal(deps, r, permissionFor(conn.network, "hide")); }
    const next = body.hidden ? "hidden" : (c.our_reply_id && c.our_reply_id.indexOf("q:") !== 0 ? "replied" : "seen");
    await env.DB.prepare("UPDATE social_inbox_comment SET status = ? WHERE id = ? AND business_id = ?").bind(next, c.id, CR_BIZ).run();
    await crAudit(env, actor, body.hidden ? "comment_hide" : "comment_unhide", c.id, ms);
    return deps.jsonOk({ status: next });
}

// Deleting is for good on Instagram or Facebook. The route refuses without the flag that only the page's own confirmation sets.
// Apex keeps a tombstone: status deleted, the text and the names cleared.
async function deleteComment(env, deps, body, actor, ms) {
    if (body.confirm_delete !== true) { return deps.jsonErr2("Confirme antes de apagar.", "Confirm before deleting.", 409, { confirm_needed: true }); }
    const c = await getComment(env, body.id);
    if (!c) { return deps.jsonErr("Not found", 404); }
    const conn = await crGetConn(env, c.connection_id);
    if (!conn) { return deps.jsonErr("Not found", 404); }
    if (c.status === "deleted") { return deps.jsonOk({ status: "deleted" }); }
    if (await actionCapHit(env, ms)) { return CR_CAP_REFUSAL(deps); }
    const isReaction = /^\[reaction/.test(c.text || "");
    if (!isReaction) {
        const tok = await withPage(env, deps, conn);
        if (!tok.ok) { return metaRefusal(deps, tok, permissionFor(conn.network, "delete")); }
        const r = await metaGraph(deps, tok.pageToken, "DELETE", "/" + c.comment_id, {});
        if (!r.ok && r.code !== 803) { return metaRefusal(deps, r, permissionFor(conn.network, "delete")); }   // 100 or 803: already gone on Meta's side
    }
    await env.DB.prepare("UPDATE social_inbox_comment SET status = 'deleted', text = NULL, author_name = NULL, author_handle = NULL, handled_by = ?, handled_at = ? WHERE id = ? AND business_id = ?").bind(actor, crIso(ms), c.id, CR_BIZ).run();
    // the raw webhook copy holds the comment text and the username too: it goes with the text
    await env.DB.prepare("DELETE FROM social_inbox_event WHERE business_id = ? AND mid IN (?, ?)").bind(CR_BIZ, "c:" + c.comment_id, "x:" + String(c.comment_id).replace(/^r:/, "")).run();
    if (await redesignReady(env)) { await env.DB.prepare("DELETE FROM social_inbox_translation WHERE business_id = ? AND message_ref = ?").bind(CR_BIZ, c.id).run(); }   // the translated words go with the words
    await crAudit(env, actor, "comment_delete", c.id, ms);
    return deps.jsonOk({ status: "deleted" });
}

// ---- private reply -------------------------------------------------------------------------------------------------------------------
// Within 7 days of the comment, once per comment, up to 1000 bytes. private_replied_at is set BEFORE the Meta call in a conditional
// UPDATE: a lost answer keeps it set (the page says "unknown: check Instagram") and a second press is refused in code.
async function privateReply(env, deps, body, actor, ms) {
    if (typeof body.text !== "string") { return crBad(deps); }
    if (!body.text.trim()) { return deps.jsonErr2("Escreva uma resposta.", "Write a reply first.", 409); }
    if (new TextEncoder().encode(body.text).length > PRIVATE_REPLY_MAX_BYTES) { return deps.jsonErr2("A resposta passa de 1.000 bytes.", "The reply is over 1,000 bytes.", 409); }
    const c = await getComment(env, body.id);
    if (!c) { return deps.jsonErr("Not found", 404); }
    const conn = await crGetConn(env, c.connection_id);
    if (!conn) { return deps.jsonErr("Not found", 404); }
    if (c.status === "deleted" || /^\[reaction/.test(c.text || "")) { return deps.jsonErr2("Não é possível responder em particular a isto.", "A private reply is not possible here.", 409); }
    if (c.private_replied_at) { return deps.jsonErr2("Desconhecido: já houve uma resposta em particular. Confira no Instagram.", "Unknown: a private reply was already tried. Check Instagram.", 409, { unknown: true }); }
    const age = ms - Date.parse(c.created_at);
    if (!Number.isFinite(age) || age > PRIVATE_REPLY_DAYS * CR_D_MS) { return deps.jsonErr2("Passaram mais de 7 dias desde o comentário. Já não dá para responder em particular.", "More than 7 days have passed since the comment. A private reply is no longer possible.", 409); }
    const hour = await env.DB.prepare("SELECT COUNT(*) n FROM social_inbox_comment WHERE business_id = ? AND connection_id = ? AND private_replied_at >= ?").bind(CR_BIZ, conn.id, crIso(ms - CR_H_MS)).first();
    if (Number(hour.n) >= COMMENT_REPLY_CAP_HOUR) { return CR_CAP_REFUSAL(deps); }
    if (conn.network === "instagram" && !CR_DIGITS.test(String(conn.account_id || ""))) { return deps.jsonErr2("Esta conta não está conectada para isso.", "This account is not connected for that.", 502); }
    const claim = await env.DB.prepare("UPDATE social_inbox_comment SET private_replied_at = ?, handled_by = ? WHERE id = ? AND business_id = ? AND private_replied_at IS NULL").bind(crIso(ms), actor, c.id, CR_BIZ).run();
    if (changed(claim) !== 1) { return deps.jsonErr2("Já houve uma resposta em particular.", "A private reply was already sent.", 409); }
    const tok = await withPage(env, deps, conn);
    const release = async () => { await env.DB.prepare("UPDATE social_inbox_comment SET private_replied_at = NULL WHERE id = ? AND business_id = ?").bind(c.id, CR_BIZ).run(); };
    if (!tok.ok) { await release(); return metaRefusal(deps, tok, permissionFor(conn.network, "private")); }
    const r = conn.network === "instagram"
        ? await metaGraph(deps, tok.pageToken, "POST", "/" + conn.account_id + "/messages", { recipient: { comment_id: c.comment_id }, message: { text: body.text } })
        : await metaGraph(deps, tok.pageToken, "POST", "/" + c.comment_id + "/private_replies", { message: body.text });
    if (!r.ok) {
        if (nothingSent(r)) { await release(); }
        return metaRefusal(deps, r, permissionFor(conn.network, "private"), "Desconhecido: confira no Instagram ou no Facebook.", "Unknown: check Instagram or Facebook.");
    }
    // The person Meta says received it becomes the customer of a conversation, so the answer lands in one thread.
    const recipient = r.data && (r.data.recipient_id || (r.data.recipient && r.data.recipient.id)) ? String(r.data.recipient_id || r.data.recipient.id) : "";
    const mid = r.data && typeof r.data.message_id === "string" && r.data.message_id ? r.data.message_id : "pr:" + c.id;
    let conversationId = null;
    try {
    if (CR_DIGITS.test(recipient)) {
        let conv = await env.DB.prepare("SELECT * FROM social_inbox_conversation WHERE business_id = ? AND connection_id = ? AND customer_key = ?").bind(CR_BIZ, conn.id, recipient).first();
        let rows = 0;
        if (!conv) {
            rows += crWritten(await env.DB.prepare("INSERT OR IGNORE INTO social_inbox_conversation (id, business_id, connection_id, network, language, customer_key, customer_handle, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)").bind(crypto.randomUUID(), CR_BIZ, conn.id, conn.network, conn.language || null, recipient, c.author_handle ? cleanHandle(c.author_handle) : null, crIso(ms)).run());
            conv = await env.DB.prepare("SELECT * FROM social_inbox_conversation WHERE business_id = ? AND connection_id = ? AND customer_key = ?").bind(CR_BIZ, conn.id, recipient).first();
        }
        if (conv) {
            conversationId = conv.id;
            rows += crWritten(await env.DB.prepare("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, sent_by, status, attempts, created_at, stored_at) VALUES (?, ?, ?, ?, 'out', ?, ?, 'sent', 1, ?, ?) ON CONFLICT (mid) DO NOTHING").bind(crypto.randomUUID(), CR_BIZ, conv.id, mid, body.text, actor, crIso(ms), crIso(ms)).run());
            rows += crWritten(await env.DB.prepare("UPDATE social_inbox_conversation SET last_preview = ?, last_message_at = ? WHERE id = ? AND business_id = ? AND (last_message_at IS NULL OR last_message_at < ?)").bind(String(body.text).replace(/\s+/g, " ").trim().slice(0, 100), crIso(ms), conv.id, CR_BIZ, crIso(ms)).run());
            if (!conv.customer_name) {   // the Phase 1 name lookup, so the thread has a name
                try {
                    const prof = await lookupProfile(deps, tok.pageToken, conn.network, recipient);
                    if (prof.ok) { rows += await writeProfile(env, CR_BIZ, conv.id, prof); }
                } catch (e) { console.log("social inbox comments name lookup: failed"); }
            }
        }
        if (rows) { try { await addInboxUsage(env, CR_BIZ, ms, rows); } catch (e) { console.log("social inbox comments usage not counted"); } }
    }
    } catch (e) { console.log("social inbox comments private reply: the message went out but a local write failed"); conversationId = null; }   // never answer "try again" for something that was sent
    try { await crAudit(env, actor, "comment_private_reply", c.id, ms); } catch (e) { console.log("social inbox comments private reply: audit not written"); }
    return deps.jsonOk({ sent: true, conversation_id: conversationId });
}

// ---- mentions: a public reply (a comment from Apex) --------------------------------------------------------------------------------
async function replyToMention(env, deps, body, actor, ms) {
    const bt = replyTextRefusal(deps, body.text, COMMENT_REPLY_MAX_CHARS);
    if (bt) { return bt; }
    const m = await getMention(env, body.id);
    if (!m) { return deps.jsonErr("Not found", 404); }
    const conn = await crGetConn(env, m.connection_id);
    if (!conn || conn.network !== "instagram" || !CR_DIGITS.test(String(conn.account_id || ""))) { return deps.jsonErr("Not found", 404); }
    if (m.kind === "tag") { return deps.jsonErr2("Uma marcação não recebe resposta aqui.", "A tag cannot be answered here.", 409); }
    if (m.our_reply_id) { return m.our_reply_id.indexOf("q:") === 0 ? deps.jsonErr2("Desconhecido: confira no Instagram antes de tentar de novo.", "Unknown: check Instagram before trying again.", 409, { unknown: true }) : deps.jsonErr2("Esta menção já foi respondida.", "This mention was already answered.", 409); }
    if (await crReplyCapHit(env, "social_inbox_mention", conn, ms) || await actionCapHit(env, ms)) { return CR_CAP_REFUSAL(deps); }
    const claim = await env.DB.prepare("UPDATE social_inbox_mention SET our_reply_id = ?, handled_by = ?, handled_at = ? WHERE id = ? AND business_id = ? AND our_reply_id IS NULL").bind("q:" + crypto.randomUUID(), actor, crIso(ms), m.id, CR_BIZ).run();
    if (changed(claim) !== 1) { return deps.jsonErr2("Já estamos enviando uma resposta.", "A reply is already being sent.", 409); }
    const release = async () => { await env.DB.prepare("UPDATE social_inbox_mention SET our_reply_id = NULL WHERE id = ? AND business_id = ? AND our_reply_id LIKE 'q:%'").bind(m.id, CR_BIZ).run(); };
    const tok = await withPage(env, deps, conn);
    if (!tok.ok) { await release(); return metaRefusal(deps, tok, "instagram_manage_comments"); }
    const params = { media_id: m.media_id, message: body.text };
    if (m.comment_id) { params.comment_id = m.comment_id; }
    const r = await metaGraph(deps, tok.pageToken, "POST", "/" + conn.account_id + "/mentions", params);
    if (!r.ok) {
        if (nothingSent(r)) { await release(); }
        return metaRefusal(deps, r, "instagram_manage_comments", "Pode ter sido enviada. Confira no Instagram antes de tentar de novo.", "It may have been sent. Check Instagram before trying again.");
    }
    await env.DB.prepare("UPDATE social_inbox_mention SET our_reply_id = ?, status = 'replied' WHERE id = ? AND business_id = ?").bind(r.data && typeof r.data.id === "string" && r.data.id ? r.data.id : "sent", m.id, CR_BIZ).run();
    await crAudit(env, actor, "mention_reply", m.id, ms);
    return deps.jsonOk({ replied: true });
}

// ---- delete a person who only commented or mentioned ------------------------------------------------------------------------------------
// By a comment or mention id of ours, or by author handle. Removes their rows and raw events and writes an crAudit row with no personal data.
async function deletePeople(env, deps, body, actor, ms) {
    let key = "", handle = "";
    if (typeof body.comment_id === "string" && CR_ID_RE.test(body.comment_id)) {
        const c = await getComment(env, body.comment_id) || await getMention(env, body.comment_id);
        if (!c) { return deps.jsonErr("Not found", 404); }
        key = c.author_key || ""; handle = c.author_handle || "";
        if (!key && !handle) { return deps.jsonErr2("Não há dados da pessoa para apagar.", "There is nothing about this person to delete.", 409); }
    } else if (typeof body.handle === "string") {
        handle = cleanHandle(body.handle);
        if (!handle) { return crBad(deps); }
    } else { return crBad(deps); }
    const r = await deleteCommentsByAuthor(env, CR_BIZ, key, handle);
    await crAudit(env, actor, "delete_commenter", null, ms);
    return deps.jsonOk({ deleted: true, comments: r.comments, mentions: r.mentions });
}

// ---- comments on or off for one of Apex's own posts: only a person's press, after the page's confirmation --------------------------------
async function toggleComments(env, deps, body, actor, ms) {
    if (typeof body.enabled !== "boolean") { return crBad(deps); }
    if (body.confirm_toggle !== true) { return deps.jsonErr2("Confirme antes de mudar.", "Confirm before changing.", 409, { confirm_needed: true }); }
    const c = await getComment(env, body.id);
    if (!c || !c.media_id) { return deps.jsonErr("Not found", 404); }
    const conn = await crGetConn(env, c.connection_id);
    if (!conn || conn.network !== "instagram") { return deps.jsonErr2("Isto só existe no Instagram.", "This only exists on Instagram.", 409); }
    if (await actionCapHit(env, ms)) { return CR_CAP_REFUSAL(deps); }
    const tok = await withPage(env, deps, conn);
    if (!tok.ok) { return metaRefusal(deps, tok, "instagram_manage_comments"); }
    const r = await metaGraph(deps, tok.pageToken, "POST", "/" + c.media_id, { comment_enabled: body.enabled });
    if (!r.ok) { return metaRefusal(deps, r, "instagram_manage_comments"); }
    await crAudit(env, actor, body.enabled ? "comment_turn_on" : "comment_turn_off", c.id, ms);
    return deps.jsonOk({ enabled: body.enabled });
}

async function seenMention(env, deps, body, actor, ms) {
    if (!["seen", "ignored"].includes(body.status)) { return crBad(deps); }
    const m = await getMention(env, body.id);
    if (!m) { return deps.jsonErr("Not found", 404); }
    await env.DB.prepare("UPDATE social_inbox_mention SET status = ? WHERE id = ? AND business_id = ? AND status <> 'replied'").bind(body.status, m.id, CR_BIZ).run();
    await crAudit(env, actor, "mention_" + body.status, m.id, ms);
    return deps.jsonOk({ status: body.status });
}

// ---- the redesign: one commenter on one post is ONE thread; topic, archive and assignee live in social_inbox_thread_state ------------
// STAFF ONLY: these two actions are not in CLIENT_COMMENT_ACTIONS, so a client login gets 404 before anything runs.
// The thread key of a comment thread is the id of its OLDEST comment row (deleted rows count, so the key never moves).
async function threadOldest(env, id) {
    const c = await getComment(env, id);
    if (!c) { return null; }
    if (!c.author_key) { return { first: c, rows: [c] }; }
    const rows = (await env.DB.prepare("SELECT * FROM social_inbox_comment WHERE business_id = ? AND connection_id = ? AND author_key = ? AND COALESCE(media_id, '') = ? ORDER BY created_at, id LIMIT 200").bind(CR_BIZ, c.connection_id, c.author_key, c.media_id || "").all()).results || [];
    return { first: rows[0] || c, rows };
}
// Opening a thread shows every comment of that person on that post, and marks the new ones seen (the existing comment-open does it for one).
async function threadOpen(env, deps, body, actor, ms) {
    const t = await threadOldest(env, body.id);
    if (!t || t.first.id !== body.id) { return deps.jsonErr("Not found", 404); }
    const live = t.rows.filter((r) => r.status !== "deleted");
    await env.DB.prepare("UPDATE social_inbox_comment SET status = 'seen' WHERE business_id = ? AND connection_id = ? AND status = 'new' AND ((author_key IS NOT NULL AND author_key = ? AND COALESCE(media_id, '') = ?) OR id = ?)").bind(CR_BIZ, t.first.connection_id, t.first.author_key || "", t.first.media_id || "", t.first.id).run();
    live.forEach((r) => { if (r.status === "new") { r.status = "seen"; } });
    await crAudit(env, actor, "comment_read", t.first.id, ms);
    const newest = live[live.length - 1] || null;
    return deps.jsonOk({ thread: { id: t.first.id, count: live.length }, comments: live.map((r) => commentOut(r, ms)), latest: newest ? commentOut(newest, ms) : null });
}
// topic, archive and assignee of a comment thread, a mention, or the topic of a direct message conversation (kind dm: topic only; the
// conversation's own archive and assign routes are the old status, assign and handoff actions).
async function threadState(env, deps, body, actor, ms) {
    if (!(await redesignReady(env))) { return crNotReady(deps); }
    if (!["comment", "mention", "dm"].includes(body.kind)) { return crBad(deps); }
    const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
    if (!has("topic_id") && !has("archived") && !has("assigned_to")) { return crBad(deps); }
    if (body.kind === "dm" && (has("archived") || has("assigned_to"))) { return crBad(deps); }
    if (has("archived") && typeof body.archived !== "boolean") { return crBad(deps); }
    if (has("topic_id") && body.topic_id !== null && typeof body.topic_id !== "string") { return crBad(deps); }
    if (has("assigned_to") && body.assigned_to !== null && typeof body.assigned_to !== "string") { return crBad(deps); }
    // the item must exist in THIS business (404 otherwise), and for a comment thread the id must be the thread key
    let found = false;
    if (body.kind === "comment") { const t = await threadOldest(env, body.id); found = !!t && t.first.id === body.id; }
    else if (body.kind === "mention") { found = !!(await getMention(env, body.id)); }
    else { found = !!(await env.DB.prepare("SELECT id FROM social_inbox_conversation WHERE id = ? AND business_id = ?").bind(body.id, CR_BIZ).first()); }
    if (!found) { return deps.jsonErr("Not found", 404); }
    if (has("topic_id") && body.topic_id !== null && !(await topicExists(env, CR_BIZ, body.topic_id, true))) { return crBad(deps); }
    let assignee = null;
    if (has("assigned_to") && body.assigned_to !== null) {
        assignee = String(body.assigned_to).trim().toLowerCase();
        if (!(await staffPeople(env)).some((p) => p.email === assignee)) { return crBad(deps); }
    }
    await env.DB.prepare("INSERT OR IGNORE INTO social_inbox_thread_state (business_id, kind, thread_key, updated_at) VALUES (?, ?, ?, ?)").bind(CR_BIZ, body.kind, body.id, crIso(ms)).run();
    const sets = ["updated_at = ?"], bind = [crIso(ms)];
    if (has("topic_id")) { sets.push("topic_id = ?"); bind.push(body.topic_id); }
    if (has("assigned_to")) { sets.push("assigned_to = ?"); bind.push(assignee); }
    if (has("archived")) { sets.push("archived_at = ?"); bind.push(body.archived ? crIso(ms) : null); }
    await env.DB.prepare("UPDATE social_inbox_thread_state SET " + sets.join(", ") + " WHERE business_id = ? AND kind = ? AND thread_key = ?").bind(...bind, CR_BIZ, body.kind, body.id).run();
    await crAudit(env, actor, "thread_state_" + body.kind, body.id, ms);
    return deps.jsonOk({ kind: body.kind, id: body.id });
}

// ---- the entry --------------------------------------------------------------------------------------------------------------------------
const BODY_ACTIONS = ["thread-open", "thread-state", "comment-toggle", "comment-open", "comment-reply", "comment-hide", "comment-delete", "comment-private", "mention-reply", "mention-status", "people-delete"];
async function crHandle(request, env, action, deps, user) {
    if (CR_CLIENT && !CLIENT_COMMENT_ACTIONS.includes(action)) { return deps.jsonErr("Not found", 404); }
    try {
        if (!(await inboxReady(env)) || !(await commentsReady(env))) { return crNotReady(deps); }
        const ms = typeof deps.now === "function" ? deps.now() : Date.now();
        const actor = CR_CLIENT ? clientActor(user) : (String(user.email || "").toLowerCase() || deps.actorName(user));
        const d = Object.assign({}, deps, { userEmail: actor });
        if (action === "comments-list") { return await listComments(request, env, d, ms); }
        if (action === "mentions-list") { return await listMentions(request, env, d); }
        if (!BODY_ACTIONS.includes(action)) { return d.jsonErr("Not found", 404); }
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) { return crBad(d); }
        if (action !== "people-delete" && (typeof body.id !== "string" || !CR_ID_RE.test(body.id))) { return crBad(d); }
        if (action === "thread-open") { return await threadOpen(env, d, body, actor, ms); }
        if (action === "thread-state") { return await threadState(env, d, body, actor, ms); }
        if (action === "comment-toggle") { return await toggleComments(env, d, body, actor, ms); }
        if (action === "comment-open") { return await openComment(env, d, body, actor, ms); }
        if (action === "comment-reply") { return await replyToComment(env, d, body, actor, ms); }
        if (action === "comment-hide") { return await hideComment(env, d, body, actor, ms); }
        if (action === "comment-delete") { return await deleteComment(env, d, body, actor, ms); }
        if (action === "comment-private") { return await privateReply(env, d, body, actor, ms); }
        if (action === "mention-reply") { return await replyToMention(env, d, body, actor, ms); }
        if (action === "mention-status") { return await seenMention(env, d, body, actor, ms); }
        if (action === "people-delete") { return await deletePeople(env, d, body, actor, ms); }
        return d.jsonErr("Not found", 404);
    } catch (e) {
        console.error("handleBsSocialComments " + action, scrub(e && e.message));
        return deps.jsonErr2("Não foi possível agora. Tente novamente.", "That did not work. Please try again.", 500);
    }
}

return { handle: crHandle };
}

// ---- the two entries: staff (business "apex") and the owner login of a listed client business ----------------------------
async function crEnter(request, env, action, deps, side) {
    const user = await deps.authenticate(request, env);
    const gate = socialGate(user, deps, side);
    if (gate.status === 401) { return deps.jsonErr("Unauthorized", 401); }
    if (gate.status !== 200) { return deps.jsonErr("Forbidden", 403); }
    if (side === "client" && CLIENT_COMMENT_LIMITED.includes(action) && await clientLimited(env, gate.business, user)) {
        return deps.jsonErr2("Muitas tentativas. Espere um pouco.", "Too many tries. Wait a moment.", 429);
    }
    return await crRoutesFor(gate.business).handle(request, env, action, deps, user);
}
export function handleBsSocialComments(request, env, action, deps) { return crEnter(request, env, action, deps, "staff"); }
export function handlePortalSocialComments(request, env, action, deps) { return crEnter(request, env, action, deps, "client"); }
