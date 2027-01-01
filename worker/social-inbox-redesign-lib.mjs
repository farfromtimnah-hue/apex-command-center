// Shared helpers of the inbox redesign (2026-12-31): are the new tables there, the staff people, topics, the pay link
// defaults. Staff side only: nothing here is reachable from a client login. Every query carries business_id.
// No customer text is read or logged here.

import { STAFF_ROLES } from "./social-inbox.mjs";

export const REDESIGN_TABLES = ["social_inbox_topic", "social_inbox_person_topic", "social_inbox_thread_state", "social_inbox_template_ext", "social_inbox_channel_link", "social_inbox_pref", "social_inbox_translation", "social_inbox_person_pic"];
export const THREAD_KINDS = ["dm", "comment", "mention"];
export const ID_RE = /^[A-Za-z0-9_:.\-]{1,80}$/;

// True once the migration is applied. A positive answer is remembered for a minute per database; a missing table is asked again.
const readyCache = new WeakMap();
export async function redesignReady(env) {
    try {
        const hit = readyCache.get(env.DB);
        if (hit && Date.now() - hit < 60000) { return true; }
        const res = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'social_inbox_%'").all();
        const have = new Set(((res && res.results) || []).map((r) => r.name));
        if (!REDESIGN_TABLES.every((n) => have.has(n))) { return false; }
        readyCache.set(env.DB, Date.now());
        return true;
    } catch (e) { return false; }
}

// The staff people the code already knows: users with a staff role. Nobody else is ever offered.
export async function staffPeople(env) {
    const mark = STAFF_ROLES.map(() => "?").join(",");
    let res;
    try { res = await env.DB.prepare("SELECT email, role, display_name, avatar_url FROM users WHERE role IN (" + mark + ")").bind(...STAFF_ROLES).all(); }
    catch (e) {
        try { res = await env.DB.prepare("SELECT email, role, display_name FROM users WHERE role IN (" + mark + ")").bind(...STAFF_ROLES).all(); }
        catch (e2) { res = await env.DB.prepare("SELECT email, role FROM users WHERE role IN (" + mark + ")").bind(...STAFF_ROLES).all(); }
    }
    return ((res && res.results) || []).filter((r) => r && r.email).map((r) => {
        const email = String(r.email).trim().toLowerCase();
        const name = String(r.display_name || "").trim();
        return { email, name: name || email.split("@")[0], role: r.role, avatar_url: r.avatar_url || "" };
    });
}

// An opaque id for a staff person: the page uses it in an address, never the email.
export async function staffOpaqueId(email) {
    const bytes = new TextEncoder().encode("apex-staff:" + String(email).trim().toLowerCase());
    const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return Array.from(d.slice(0, 10)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function topicsOf(env, biz) {
    return ((await env.DB.prepare("SELECT id, name, sort, retired_at FROM social_inbox_topic WHERE business_id = ? ORDER BY sort, name").bind(biz).all()).results || [])
        .map((t) => ({ id: t.id, name: t.name, retired: !!t.retired_at }));
}
export async function topicExists(env, biz, id, activeOnly) {
    if (typeof id !== "string" || !ID_RE.test(id)) { return false; }
    const r = await env.DB.prepare("SELECT retired_at FROM social_inbox_topic WHERE id = ? AND business_id = ?").bind(id, biz).first();
    return !!r && (!activeOnly || !r.retired_at);
}
export async function skillsOf(env, biz, email) {
    return ((await env.DB.prepare("SELECT topic_id FROM social_inbox_person_topic WHERE business_id = ? AND email = ?").bind(biz, String(email).toLowerCase()).all()).results || []).map((r) => r.topic_id);
}

// The default pay link of a channel account: the DIRECT pay page of its language (never a link tree page), with the
// channel tag kept so the visit is still counted. Tags proven in join/boot.js and worker/social-stats.mjs VISIT_CHANNELS.
const SRC = { instagram: { en: "ig", pt: "igbr" }, facebook: { en: "fb", pt: "fbbr" } };
export function defaultPayLink(network, language) {
    const lang = language === "pt" ? "pt" : "en";
    const src = SRC[network] && SRC[network][lang];
    if (!src) { return ""; }
    return lang === "pt"
        ? "https://apex.resonateai.online/join/pt/pay.html?src=" + src + "&lang=pt"
        : "https://apex.resonateai.online/join/pay.html?src=" + src + "&lang=en";
}
// https only, no spaces, no credentials, a sane length. A blank answer means "clear it".
export function cleanPayLink(v) {
    if (v === null || v === undefined || v === "") { return { ok: true, value: null }; }
    if (typeof v !== "string" || v.length > 300 || /[\s\u0000-\u001f\u007f<>"'`\\]/.test(v)) { return { ok: false }; }
    let u;
    try { u = new URL(v); } catch (e) { return { ok: false }; }
    if (u.protocol !== "https:" || u.username || u.password || !u.hostname || u.hostname.indexOf(".") < 0) { return { ok: false }; }
    return { ok: true, value: u.toString() };
}

export const cleanLine = (v, max) => (typeof v === "string" ? Array.from(v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()).slice(0, max).join("") : "");

// A customer's picture address from Meta: only https on Meta's own picture hosts, a sane length.
const PIC_HOSTS = /(^|\.)(fbcdn\.net|cdninstagram\.com|fbsbx\.com)$/;
export function cleanPicUrl(v) {
    if (typeof v !== "string" || v.length > 1500) { return ""; }
    let u;
    try { u = new URL(v); } catch (e) { return ""; }
    if (u.protocol !== "https:" || u.username || u.password || !PIC_HOSTS.test(u.hostname.toLowerCase()) || /[\s"'<>\\]/.test(v)) { return ""; }
    return u.toString();
}

// Erasing what the redesign holds for one conversation (called by deletePerson, the delete by author route and the connection delete).
// Safe before the migration: it checks for the tables first.
export async function eraseRedesignForConversations(env, biz, conversationIds) {
    if (!conversationIds.length || !(await redesignReady(env))) { return 0; }
    let n = 0;
    for (let i = 0; i < conversationIds.length; i += 40) {
        const ids = conversationIds.slice(i, i + 40), mark = ids.map(() => "?").join(",");
        const stmts = [
            env.DB.prepare("DELETE FROM social_inbox_translation WHERE business_id = ? AND message_ref IN (SELECT id FROM social_inbox_message WHERE business_id = ? AND conversation_id IN (" + mark + "))").bind(biz, biz, ...ids),
            env.DB.prepare("DELETE FROM social_inbox_thread_state WHERE business_id = ? AND kind = 'dm' AND thread_key IN (" + mark + ")").bind(biz, ...ids),
            env.DB.prepare("DELETE FROM social_inbox_person_pic WHERE business_id = ? AND conversation_id IN (" + mark + ")").bind(biz, ...ids)
        ];
        await env.DB.batch(stmts);
        n += ids.length;
    }
    return n;
}
// Same for comment rows and mention rows (by the row ids that are about to be deleted).
export async function eraseRedesignForComments(env, biz, commentRowIds, mentionIds) {
    if (!(await redesignReady(env))) { return 0; }
    const stmts = [];
    const chunk = (list, f) => { for (let i = 0; i < list.length; i += 40) { stmts.push(f(list.slice(i, i + 40))); } };
    chunk(commentRowIds, (ids) => env.DB.prepare("DELETE FROM social_inbox_translation WHERE business_id = ? AND message_ref IN (" + ids.map(() => "?").join(",") + ")").bind(biz, ...ids));
    // the picture address of the commenter (thread key = the author id, or the row id) and of each mention
    const authorKeys = [];
    for (let i = 0; i < commentRowIds.length; i += 40) {
        const ids = commentRowIds.slice(i, i + 40);
        ((await env.DB.prepare("SELECT author_key FROM social_inbox_comment WHERE business_id = ? AND author_key IS NOT NULL AND id IN (" + ids.map(() => "?").join(",") + ")").bind(biz, ...ids).all()).results || []).forEach((r) => authorKeys.push(r.author_key));
    }
    const picKeys = commentRowIds.map((id) => "cm:" + id).concat(authorKeys.map((k) => "cm:" + k), mentionIds.map((id) => "mn:" + id));
    chunk(picKeys, (ids) => env.DB.prepare("DELETE FROM social_inbox_person_pic WHERE business_id = ? AND conversation_id IN (" + ids.map(() => "?").join(",") + ")").bind(biz, ...ids));
    chunk(commentRowIds, (ids) => env.DB.prepare("DELETE FROM social_inbox_thread_state WHERE business_id = ? AND kind = 'comment' AND thread_key IN (" + ids.map(() => "?").join(",") + ")").bind(biz, ...ids));
    chunk(mentionIds, (ids) => env.DB.prepare("DELETE FROM social_inbox_thread_state WHERE business_id = ? AND kind = 'mention' AND thread_key IN (" + ids.map(() => "?").join(",") + ")").bind(biz, ...ids));
    chunk(mentionIds, (ids) => env.DB.prepare("DELETE FROM social_inbox_translation WHERE business_id = ? AND message_ref IN (" + ids.map(() => "?").join(",") + ")").bind(biz, ...ids));
    for (let i = 0; i < stmts.length; i += 40) { await env.DB.batch(stmts.slice(i, i + 40)); }
    return stmts.length;
}
