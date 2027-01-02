// Erasing ONE client business's social data: every social table and every stored file. The ONE function behind
// both Disconnect (worker/social-connect.mjs) and Meta's data deletion callback (inboxDeletionPost in social-inbox.mjs).
// Both callers are about FACEBOOK AND INSTAGRAM. A business may also have its own YouTube channel connected
// (worker/social-youtube-connect.mjs). While that channel is connected, nothing of YouTube is touched here: the channel's
// row and sealed sign in, its numbers, reports and jobs, its scheduled videos with their settings, log rows and files, the
// posting switch of that channel and the business's daily counters all stay (YOUTUBE_KEEP below). So a Meta Disconnect or
// a Meta deletion request never deletes YouTube data silently and never leaves a Google permission with no stored sign in.
// YouTube is erased only by its own Disconnect (eraseYoutubeBusiness), which takes the permission back at Google first.
// With NO connected YouTube channel everything else goes, as before. Two tables are NEVER deleted here, in any case
// (YOUTUBE_TOKEN_TABLES): social_youtube_pending (an unfinished connect: its sealed Google sign in) and
// social_youtube_revoke (a revoke Google could not be reached for). Deleting them would leave a live Google permission
// with no stored sign in to take it back with. Their own timers revoke at Google and then delete the rows (10 minutes,
// and up to 7 days). When the caller passes lib.releaseYoutube, an unfinished connect is released at Google at once.
// SOCIAL_ERASE_TABLES follows the deletion registry (data/deletion-registry-v1.json): a test fails when the list and the
// registry differ, and when a table created by migrations/social_*.sql is in neither. So a table added later cannot be forgotten.
// It imports nothing: the caller passes lib = { deleteInboxConnectionData }.
// Apex's own business ("apex") is never erased here, whatever the caller says. Posts already published on the
// owner's Facebook or Instagram are NOT touched: Apex deletes only what Apex stores.

const NAME_RE = /^[a-z][a-z0-9_]{1,60}$/;
const SOCIAL_TABLE_RE = /^(social_|sched_)/;
const BUSINESS_RE = /^[A-Za-z0-9_-]{1,50}$/;

// Every social table deleted by business, in the registry's order (social_connection last).
export const SOCIAL_ERASE_TABLES = [
    "sched_account",
    "sched_boost",                  // a boost record (ad account, created ids, budget, the step ledger): migrations/social_boost.sql
    "sched_item",
    "sched_log",
    "sched_rhythm_slot",
    "sched_setting",
    "sched_youtube_plan",
    "sched_youtube_post",
    "social_advice",
    "social_collab_check",
    "social_collab_invite",
    "social_collab_log",
    "social_connect_grant",
    "social_connect_pending",
    "social_inbox_audit",
    "social_inbox_comment",
    "social_inbox_draft",
    "social_inbox_event",
    "social_inbox_mention",
    "social_inbox_message",
    "social_inbox_template",
    "social_inbox_topic",           // redesign tables: topic, person_topic, template_ext, channel_link and pref hold no customer data
    "social_inbox_person_topic",
    "social_inbox_thread_state",    // holds a topic or an assignee on one customer's thread
    "social_inbox_template_ext",
    "social_inbox_channel_link",
    "social_inbox_pref",
    "social_inbox_translation",     // translated customer text
    "social_inbox_person_pic",      // the address of a customer's picture on Meta
    "social_inbox_usage",
    "social_job",
    "social_marker",
    "social_media",
    "social_metric_daily",
    "social_metric_status",
    "social_note",
    "social_oauth_state",
    "social_post_metric",
    "social_post_sample",
    "social_post_state",
    "social_rule",
    "social_usage_business",
    "social_usage_bytes",
    "social_youtube_auth",
    "social_youtube_pending",
    "social_youtube_report",
    "social_youtube_revoke",
    "sched_group",
    "social_inbox_conversation",
    "social_post",
    "social_connection"
];

// The social tables the registry says to delete by business, lowest order first. Exported for the tests.
export function socialTablesOf(tables) {
    return Object.keys(tables || {})
        .filter((name) => NAME_RE.test(name) && SOCIAL_TABLE_RE.test(name) && tables[name] && tables[name].action === "delete" && tables[name].where === "business_id = ?1")
        .sort((a, b) => (Number(tables[a].order) || 0) - (Number(tables[b].order) || 0) || a.localeCompare(b));
}

const changesOf = (res) => Number(res && res.meta && res.meta.changes) || 0;

// Rows that hold a sealed Google sign in still waiting to be revoked: only their own timers delete them (after the revoke).
export const YOUTUBE_TOKEN_TABLES = ["social_youtube_pending", "social_youtube_revoke"];

// While a YouTube channel of the business is connected (preserve mode), how each table is treated:
//   "skip"        YouTube's own table, or a daily counter of the whole business: nothing is deleted
//   "connection"  rows of the YouTube connection stay (column connection_id)
//   "post"        rows of the YouTube channel's videos stay (post_id starts with "<connection id>:")
//   "log"         log rows of the YouTube items stay
//   "group"       a group that still holds an item stays
//   "media"       a file a YouTube item uses stays
// Every table not named here is deleted by business as always (it holds Facebook and Instagram data only).
export const YOUTUBE_KEEP = {
    sched_youtube_post: "skip", social_youtube_auth: "skip", social_youtube_report: "skip", social_youtube_revoke: "skip", social_youtube_pending: "skip",
    social_oauth_state: "skip", social_usage_business: "skip", social_usage_bytes: "skip",
    sched_account: "connection", sched_item: "connection", social_job: "connection", social_metric_daily: "connection", social_metric_status: "connection", social_post: "connection",
    social_post_metric: "post", social_post_sample: "post", social_post_state: "post",
    sched_log: "log", sched_group: "group", social_media: "media", social_connection: "row"
};

async function deleteKeys(env, keys) {
    if (!env.ASSETS || !keys.length) { return 0; }
    for (let i = 0; i < keys.length; i += 100) { await env.ASSETS.delete(keys.slice(i, i + 100)); }
    return keys.length;
}
// Every key under one of this business's own folders. The prefix is built here from the business id, never from a request.
async function deletePrefix(env, prefix, keep) {
    if (!env.ASSETS || typeof env.ASSETS.list !== "function") { return 0; }
    let n = 0, cursor;
    for (let i = 0; i < 50; i++) {
        const page = await env.ASSETS.list(cursor ? { prefix, cursor, limit: 500 } : { prefix, limit: 500 });
        const keys = ((page && page.objects) || []).map((o) => o.key).filter((k) => typeof k === "string" && k.indexOf(prefix) === 0 && !(keep && keep.has(k)));
        n += await deleteKeys(env, keys);
        if (!page || !page.truncated || !page.cursor) { break; }
        cursor = page.cursor;
    }
    return n;
}

// opts.keepConnectionRows: the connection rows stay as empty "not connected" rows (no token, no ids kept from Meta's side
// are needed to show the card). Used only for a connection that was not made on the Connect screen.
// Returns { ok, refused?, connections, conversations, messages, files, rows, tables }.
export async function eraseSocialBusiness(env, lib, business, ms, opts) {
    const o = opts || {};
    if (typeof business !== "string" || !BUSINESS_RE.test(business) || business === "apex") { return { ok: false, refused: true }; }
    if (!lib || typeof lib.deleteInboxConnectionData !== "function") { return { ok: false, refused: true }; }
    const out = { ok: true, connections: 0, conversations: 0, messages: 0, files: 0, rows: 0, tables: {} };
    const have = new Set(((await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'social_%' OR name LIKE 'sched_%')").all()).results || []).map((r) => r.name));
    // 1 the inbox of each connection (conversations, messages, saved attachments, comments, mentions, events, drafts, collab rows)
    const conns = have.has("social_connection")
        ? (await env.DB.prepare("SELECT id FROM social_connection WHERE business_id = ?").bind(business).all()).results || []
        : [];
    out.connections = conns.length;
    // Is a YouTube channel of this business connected? Then YouTube stays (see the top of this file).
    const yt = have.has("social_connection")
        ? await env.DB.prepare("SELECT id FROM social_connection WHERE business_id = ? AND network = 'youtube' AND sealed_refresh IS NOT NULL LIMIT 1").bind(business).first()
        : null;
    const ytId = yt ? String(yt.id) : null;
    out.youtube_kept = !!ytId;
    if (ytId) { out.connections = conns.filter((c) => c.id !== ytId).length; }
    const keepMedia = new Set(), keepKeys = new Set();
    if (ytId && have.has("sched_item")) {
        const items = (await env.DB.prepare("SELECT media_ids FROM sched_item WHERE business_id = ? AND connection_id = ? LIMIT 2000").bind(business, ytId).all()).results || [];
        for (const it of items) {
            try { const list = JSON.parse(it.media_ids || "[]"); if (Array.isArray(list)) { list.filter((x) => typeof x === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(x)).forEach((x) => keepMedia.add(x)); } }
            catch (e) { console.log("social erase: a file list could not be read"); }
        }
    }
    if (!ytId && typeof lib.releaseYoutube === "function") {
        try { await lib.releaseYoutube(env, business, ms); } catch (e) { console.log("social erase: the unfinished YouTube connect could not be released"); }
    }
    if (have.has("social_inbox_conversation") && have.has("social_inbox_message") && have.has("social_inbox_event") && have.has("social_inbox_draft")) {
        for (const c of conns) {
            if (ytId && c.id === ytId) { continue; }   // a YouTube channel has no inbox
            const r = await lib.deleteInboxConnectionData(env, business, c.id);
            out.conversations += Number(r && r.conversations) || 0;
            out.messages += Number(r && r.messages) || 0;
            out.files += Number(r && r.files) || 0;
        }
    }
    // 2 the post files (and any upload still in parts), then anything left under the business's own two folders
    if (have.has("social_media")) {
        const media = (await env.DB.prepare("SELECT id, r2_key, upload_id, check_state FROM social_media WHERE business_id = ?").bind(business).all()).results || [];
        const own = "social-media/" + business + "/";
        for (const m of media) {
            if (keepMedia.has(m.id)) { keepKeys.add(String(m.r2_key || "")); continue; }
            if (m.upload_id && m.check_state === "uploading" && env.ASSETS && typeof env.ASSETS.resumeMultipartUpload === "function" && String(m.r2_key).indexOf(own) === 0) {
                try { await env.ASSETS.resumeMultipartUpload(m.r2_key, m.upload_id).abort(); } catch (e) { console.log("social erase: an unfinished upload was already gone"); }
            }
        }
        out.files += await deleteKeys(env, media.map((m) => String(m.r2_key || "")).filter((k) => k.indexOf(own) === 0 && !keepKeys.has(k)));
    }
    out.files += await deletePrefix(env, "social-media/" + business + "/", keepKeys);
    out.files += await deletePrefix(env, "social-inbox/" + business + "/");
    // 3 every social table of the registry, by business
    for (const name of SOCIAL_ERASE_TABLES) {
        if (!have.has(name)) { continue; }
        if (name === "social_connection" && o.keepConnectionRows) {
            // A connected YouTube channel keeps its row and its sealed sign in (ytId is null when there is none: every row is emptied, as before).
            // The connecting login's email, name and ads login token go with the rest. Each of those columns comes from its own migration
            // (meta_connected_email.sql, social_boost.sql): each is cleared by its own statement and a column that is not there yet is skipped, so one
            // migration applied without the other never leaves a stored email or token behind.
            const res = await env.DB.prepare("UPDATE social_connection SET sealed_token = NULL, sealed_refresh = NULL, scopes = NULL, state = 'not_connected', webhook_subscribed = 0, last_error = NULL WHERE business_id = ? AND (? IS NULL OR id <> ?)").bind(business, ytId, ytId).run();
            for (const col of ["connected_email", "connected_email_state", "connected_by_name", "ads_sealed_token"]) {
                try { await env.DB.prepare("UPDATE social_connection SET " + col + " = NULL WHERE business_id = ? AND (? IS NULL OR id <> ?)").bind(business, ytId, ytId).run(); }
                catch (e) {
                    if (!/no such column|has no column/i.test(String((e && e.message) || e))) { throw e; }
                    out.columns_skipped = (out.columns_skipped || []).concat([col]);
                }
            }
            out.tables[name] = changesOf(res);
            continue;
        }
        let res;
        if (YOUTUBE_TOKEN_TABLES.includes(name)) { continue; }
        const how = ytId ? YOUTUBE_KEEP[name] : null;
        if (how === "skip") { continue; }
        else if (how === "connection") { res = await env.DB.prepare("DELETE FROM " + name + " WHERE business_id = ? AND connection_id <> ?").bind(business, ytId).run(); }
        else if (how === "post") { res = await env.DB.prepare("DELETE FROM " + name + " WHERE business_id = ? AND NOT (post_id >= ? AND post_id < ?)").bind(business, ytId + ":", ytId + ";").run(); }
        else if (how === "log") { res = await env.DB.prepare("DELETE FROM sched_log WHERE business_id = ? AND (item_id IS NULL OR item_id NOT IN (SELECT id FROM sched_item WHERE business_id = ? AND connection_id = ?))").bind(business, business, ytId).run(); }
        else if (how === "group") { res = await env.DB.prepare("DELETE FROM sched_group WHERE business_id = ? AND id NOT IN (SELECT group_id FROM sched_item WHERE business_id = ? AND group_id IS NOT NULL)").bind(business, business).run(); }
        else if (how === "media") {
            // Every file row but the ones a YouTube item uses. Deleted by id, 50 at a time (D1 takes at most 100 values a statement).
            const all = (await env.DB.prepare("SELECT id FROM social_media WHERE business_id = ? LIMIT 2000").bind(business).all()).results || [];
            const gone = all.map((r) => String(r.id)).filter((id) => !keepMedia.has(id));
            let n = 0;
            for (let i = 0; i < gone.length; i += 50) {
                const part = gone.slice(i, i + 50);
                n += changesOf(await env.DB.prepare("DELETE FROM social_media WHERE business_id = ? AND id IN (" + part.map(() => "?").join(",") + ")").bind(business, ...part).run());
            }
            res = { meta: { changes: n } };
        }
        else if (how === "row") { res = await env.DB.prepare("DELETE FROM social_connection WHERE business_id = ? AND id <> ?").bind(business, ytId).run(); }
        else { res = await env.DB.prepare("DELETE FROM " + name + " WHERE business_id = ?").bind(business).run(); }
        const n = changesOf(res);
        if (n) { out.tables[name] = n; out.rows += n; }
    }
    return out;
}
