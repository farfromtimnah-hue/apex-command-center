// The one shared Meta (Facebook and Instagram) layer for the Apex Social app.
// The Social Inbox and the Post Scheduler both IMPORT this file and may not edit it.
//
// Pure functions with injected dependencies, same pattern as social-stats.mjs:
//   deps = { fetch, open, seal, now, appSecret, timeoutMs? }
// It writes nothing to D1 (callers write state), imports nothing from index.js, and
// is the only place that calls graph.facebook.com for the Apex Social app.
// Tokens go to Meta in the Authorization header only: never in an address, a body,
// a log or an error text.

// ---- Things not confirmed on a current official Meta page --------------------
// Phase 0 was built with no call to Meta and no page read, so each line below is
// UNVERIFIED (read date: none). A later builder checks them before live use.
//  - Graph POST edges accept a JSON body: UNVERIFIED. https://developers.facebook.com/docs/graph-api/overview
//  - Error code meanings beyond the Lead Sync list (4, 17, 32, 613, 1, 2, 341 are PROVEN
//    in index.js META_TRANSIENT_CODES): 190 subcodes 460, 463, 467; 80001; 80002; 368;
//    10 and 200 to 299. UNVERIFIED. https://developers.facebook.com/docs/graph-api/guides/error-handling
//  - Which Page scopes Instagram messaging strictly needs: UNVERIFIED.
//    https://developers.facebook.com/docs/messenger-platform/instagram/features
//  - A Worker secret token has no stored scope list, so the scope pre-check is skipped
//    for it and the answer is classified afterwards: UNVERIFIED that this is enough.
// ------------------------------------------------------------------------------

export const GRAPH_VERSION = "v27.0";
const GRAPH_BASE = "https://graph.facebook.com/";
const DEFAULT_TIMEOUT_MS = 10000;
const MAX_MESSAGE = 200;

// "ads_read" and "ads_manage" are the ads purposes (ads_read = reading ad spend, ads_manage = creating a paused ad). They use the
// person's own sealed login token (conn.ads_sealed_token), never the Page token and never a Worker secret.
export const META_PURPOSES = ["read", "publish", "inbox", "ads_read", "ads_manage"];

export const SOCIAL_META_SCOPES = {
    read: ["instagram_basic", "pages_read_engagement", "pages_show_list"],
    publish: {
        facebook: ["pages_manage_posts", "pages_read_engagement", "pages_show_list"],
        instagram: ["instagram_basic", "instagram_content_publish", "pages_read_engagement"]
    },
    inbox: {
        facebook: ["pages_show_list", "pages_manage_metadata", "pages_messaging", "pages_read_engagement"],
        instagram: ["instagram_basic", "instagram_manage_messages", "pages_show_list", "pages_manage_metadata", "pages_read_engagement"]
    },
    // Asked for only by name, never part of a required list. Whether to ask is
    // Nicole's decision at connect time.
    askWith: { inbox: ["business_management"] },
    // Only for owners who tick "Ads" on the Connect screen. ads_management depends on pages_read_engagement and pages_show_list
    // (https://developers.facebook.com/docs/permissions/, read 01/02/2027), which the publish purpose already asks for.
    ads_read: ["ads_read"],
    ads_manage: ["ads_management", "pages_read_engagement", "pages_show_list"]
};

export const SOCIAL_META_PAGE_TASKS = {
    // Posting needs the Page task CREATE_CONTENT only (Meta's own rule). The system user holds partial access
    // (Content, Messages, Community activity) by design, so it never has MANAGE (full control).
    publish: ["CREATE_CONTENT"],
    inbox: ["MODERATE"]
};

const SECRET_NAME = { read: "SOCIAL_META_TOKEN", publish: "SOCIAL_META_PUBLISH_TOKEN", inbox: "SOCIAL_META_INBOX_TOKEN" };
const ADS_PURPOSES = ["ads_read", "ads_manage"];
const NEW_COLUMNS = ["page_id", "token_kind", "last_error_code", "webhook_subscribed", "webhook_last_event_at", "checked_at", "connected_by", "connected_at"];
const NETWORKS = ["facebook", "instagram"];

function unique(list) { return Array.from(new Set(list)); }

// Required scope names for one purpose and one network (all networks when the
// network is unknown or not given).
function required(purpose, network) {
    const s = SOCIAL_META_SCOPES[purpose];
    if (!s) { return []; }
    if (Array.isArray(s)) { return s.slice(); }
    if (s[network]) { return s[network].slice(); }
    return unique([].concat(s.facebook, s.instagram));
}

// The union the connect dialog asks for. askWith lists join only when asked for by name.
export function scopesForPurposes(purposes, networks, askWith) {
    const out = [];
    for (const p of purposes || []) {
        for (const n of (networks && networks.length ? networks : NETWORKS)) { out.push(...required(p, n)); }
    }
    for (const name of askWith || []) { out.push(...((SOCIAL_META_SCOPES.askWith || {})[name] || [])); }
    return unique(out);
}

// The granted list from conn.scopes: a JSON list or comma text. Never throws.
export function connectionScopes(conn) {
    try {
        const raw = conn && conn.scopes;
        if (Array.isArray(raw)) { return raw.filter((x) => typeof x === "string" && x); }
        if (typeof raw !== "string" || !raw.trim()) { return []; }
        const text = raw.trim();
        if (text[0] === "[" || text[0] === "{") {
            try {
                const parsed = JSON.parse(text);
                return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string" && x) : [];
            } catch (e) { /* fall through to comma text */ }
        }
        return text.split(",").map((x) => x.trim()).filter(Boolean);
    } catch (e) { return []; }
}

export function missingScopes(conn, purpose) {
    const have = connectionScopes(conn);
    // An Instagram only connection (system user token, no Page) never holds a pages_* permission and is never asked for one.
    const list = required(purpose, conn && conn.network);
    return (conn && conn.token_kind === IG_ONLY_KIND ? list.filter((s) => !/^pages_/.test(s)) : list).filter((s) => !have.includes(s));
}

export function missingPageTasks(tasks, purpose) {
    const have = Array.isArray(tasks) ? tasks : [];
    return (SOCIAL_META_PAGE_TASKS[purpose] || []).filter((x) => !have.includes(x));
}

// ---- scrub and classify --------------------------------------------------------
// Removes anything that looks like a token or secret before text is logged or returned.
export function scrub(text) {
    if (text === null || text === undefined) { return ""; }
    let s = String(text);
    s = s.replace(/Bearer\s+[^\s"',;]+/gi, "Bearer [removed]");
    s = s.replace(/(access_token|appsecret_proof|client_secret|fb_exchange_token)(["']?\s*[=:]\s*["']?)[^\s"'&,}]+/gi, "$1$2[removed]");
    s = s.replace(/EAA[A-Za-z0-9_-]*/g, "[removed]");
    s = s.replace(/[A-Za-z0-9_-]{30,}/g, "[removed]");
    return s;
}

const RATE_CODES = [4, 17, 32, 613, 80001, 80002];
const TRANSIENT_CODES = [1, 2, 341];

// input: {status, body} (body is Meta's JSON or text) or a thrown error.
export function classifyMetaError(input) {
    let status = 0, code = null, subcode = null, text = "", thrown = false, name = "";
    try {
        if (input instanceof Error || (input && typeof input === "object" && !("status" in input) && !("body" in input) && ("message" in input || "name" in input))) {
            thrown = true; name = String(input.name || ""); text = String(input.message || "");
        } else if (input && typeof input === "object") {
            status = Number(input.status) || 0;
            const b = input.body;
            const err = b && typeof b === "object" ? b.error : null;
            if (err && typeof err === "object") {
                code = err.code === undefined || err.code === null ? null : Number(err.code);
                if (Number.isNaN(code)) { code = null; }
                subcode = err.error_subcode === undefined || err.error_subcode === null ? null : Number(err.error_subcode);
                text = String(err.message || err.type || "");
            } else if (typeof b === "string") { text = b; }
        }
    } catch (e) { /* stays "other" */ }
    let kind = "other";
    if (thrown) { kind = "transient"; }                                  // timeout, abort or network failure
    else if (code === 190 || status === 401) { kind = "auth"; }
    else if (RATE_CODES.includes(code) || status === 429) { kind = "rate"; }
    else if (TRANSIENT_CODES.includes(code) || status >= 500) { kind = "transient"; }
    else if (code === 10 || (code !== null && code >= 200 && code <= 299)) { kind = "missing_scope"; }
    else if (code === 368) { kind = "blocked"; }
    const label = thrown ? (/abort|timeout/i.test(name + " " + text) ? "request timed out" : "network failure") : text;
    return {
        kind, code, subcode, status,
        retryable: kind === "rate" || kind === "transient",
        needsReconnect: kind === "auth",
        message: scrub(label).slice(0, MAX_MESSAGE)
    };
}

// The state value a kind should set, or null for no change. The values that
// social-stats.mjs already uses (connected, collecting, needs_reconnect,
// not_connected, failed) are left alone.
export function stateForKind(kind) {
    if (kind === "auth") { return "needs_reconnect"; }
    if (kind === "missing_scope") { return "missing_scope"; }
    if (kind === "blocked") { return "blocked_by_meta"; }
    return null;
}

// ---- the CLIENT Meta app ----------------------------------------------------------------
// Customers connect their own Page through the CLIENT app. Three names, all optional:
//   SOCIAL_CLIENT_META_APP_ID, SOCIAL_CLIENT_META_APP_SECRET, SOCIAL_CLIENT_META_LOGIN_CONFIG_ID
// mode "old":     neither the id nor the secret is set. Everything behaves exactly as before this file knew about them:
//                 the client connect uses SOCIAL_META_APP_ID (or the built in Apex Social id), SOCIAL_META_APP_SECRET and
//                 SOCIAL_META_LOGIN_CONFIG_ID. The config name is ignored here: a login configuration belongs to ONE app.
// mode "client":  the id (digits) and the secret are both set. The client connect, its token calls and the client rows'
//                 appsecret_proof use THIS app only. The old names are never read for those, never changed.
// mode "partial": one of the two is set, or the id is not digits. The client connect answers "Not available yet": an id
//                 of one app with the secret of another would fail in a confusing way (or hide a typo).
// The admin paths (staff inbox, its signature check, signed file links, deletion, system user tokens) never call this.
export function clientMetaApp(env) {
    const id = String((env && env.SOCIAL_CLIENT_META_APP_ID) || "").trim();
    const secret = String((env && env.SOCIAL_CLIENT_META_APP_SECRET) || "").trim();
    const config = String((env && env.SOCIAL_CLIENT_META_LOGIN_CONFIG_ID) || "").trim();
    if (!id && !secret) { return { mode: "old" }; }
    if (/^\d{1,40}$/.test(id) && secret) { return { mode: "client", appId: id, appSecret: secret, configId: /^\d{1,40}$/.test(config) ? config : "" }; }
    return { mode: "partial" };
}

// The OPTIONAL second login configuration, for customers who have an Instagram account and no Facebook Page:
// SOCIAL_CLIENT_META_INSTAGRAM_LOGIN_CONFIG_ID (a public id, not a secret). It belongs to the CLIENT app, so it counts only in
// mode "client". Empty means the Instagram only button never shows and nothing else changes.
export function clientInstagramConfigId(env) {
    if (clientMetaApp(env).mode !== "client") { return ""; }
    const v = String((env && env.SOCIAL_CLIENT_META_INSTAGRAM_LOGIN_CONFIG_ID) || "").trim();
    return /^\d{1,40}$/.test(v) ? v : "";
}
// token_kind of a connection made with the Instagram only login (a system user token, no Page).
export const IG_ONLY_KIND = "instagram_system_user";

// ---- tokens ---------------------------------------------------------------------
// Returns {ok:true, token, source:"sealed"|"secret"} or {ok:false, kind}.
// kind: not_connected, missing_scope, needs_reconnect (bad_purpose for a wrong purpose name).
export async function resolveToken(env, conn, purpose, deps) {
    if (!META_PURPOSES.includes(purpose)) { return { ok: false, kind: "bad_purpose" }; }
    if (!conn) { return { ok: false, kind: "not_connected" }; }
    if (conn.state === "needs_reconnect") { return { ok: false, kind: "needs_reconnect" }; }
    // The ads purposes use only the person's own login token. Without it (or without the scope) the answer is missing_scope and
    // Meta is never called. A Worker secret is never used for ads.
    if (ADS_PURPOSES.includes(purpose)) {
        if (!conn.ads_sealed_token || missingScopes(conn, purpose).length) { return { ok: false, kind: "missing_scope" }; }
        let adsToken = null;
        try { adsToken = await deps.open(env, conn.ads_sealed_token); } catch (e) { adsToken = null; }
        if (!adsToken) { return { ok: false, kind: "needs_reconnect" }; }
        return { ok: true, token: adsToken, source: "sealed" };
    }
    if (conn.sealed_token) {
        if (missingScopes(conn, purpose).length) { return { ok: false, kind: "missing_scope" }; }
        let token = null;
        try { token = await deps.open(env, conn.sealed_token); } catch (e) { token = null; }
        if (!token) { return { ok: false, kind: "needs_reconnect" }; }
        return { ok: true, token, source: "sealed" };
    }
    // Only Apex's own business may use a Worker secret, and only the purpose's own.
    if (conn.business_id === "apex") {
        const secret = env && env[SECRET_NAME[purpose]];
        if (secret) { return { ok: true, token: secret, source: "secret" }; }
    }
    return { ok: false, kind: "not_connected" };
}

// ---- the low level call -----------------------------------------------------------
function toHex(buf) { return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join(""); }
function toBytes(x) {
    if (typeof x === "string") { return new TextEncoder().encode(x); }
    if (x instanceof Uint8Array) { return x; }
    if (x instanceof ArrayBuffer) { return new Uint8Array(x); }
    return null;
}
async function hmacHex(keyText, data) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(keyText), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return toHex(await crypto.subtle.sign("HMAC", key, data));
}

// Returns {ok:true, data} or {ok:false, kind, code, subcode, status, retryable, needsReconnect, message}.
export async function metaGraph(deps, token, method, path, params) {
    const verb = String(method || "GET").toUpperCase();
    const p = Object.assign({}, params || {});
    // Only a plain path: no "..", "?", "#", spaces or "//" (they could change the call).
    const pathText = String(path);
    const cleanPath = (pathText.startsWith("/") ? "" : "/") + pathText;
    if (!/^\/[A-Za-z0-9_.\-\/]+$/.test(cleanPath) || cleanPath.includes("..") || cleanPath.includes("//")) {
        return { ok: false, kind: "other", code: null, subcode: null, status: 0, retryable: false, needsReconnect: false, message: "bad path" };
    }
    // A timeout, network failure or 5xx on a non GET has an unknown outcome: the post
    // may have gone out. It is never marked retryable, so a caller cannot send it twice.
    const fail = (c) => Object.assign({ ok: false }, c, verb !== "GET" && c.kind === "transient" ? { retryable: false } : {});
    try {
        if (deps.appSecret) { p.appsecret_proof = await hmacHex(deps.appSecret, new TextEncoder().encode(token)); }
        let url = GRAPH_BASE + GRAPH_VERSION + cleanPath;
        const init = { method: verb, headers: { Authorization: "Bearer " + token } };
        if (verb === "GET") {
            const q = new URLSearchParams();
            for (const k of Object.keys(p)) { if (p[k] !== undefined && p[k] !== null) { q.set(k, String(p[k])); } }
            const qs = q.toString();
            if (qs) { url += "?" + qs; }
        } else {
            init.headers["Content-Type"] = "application/json";
            init.body = JSON.stringify(p);
        }
        const ctl = new AbortController();
        init.signal = ctl.signal;
        const timer = setTimeout(() => ctl.abort(), deps.timeoutMs || DEFAULT_TIMEOUT_MS);
        let res, body;
        try {
            res = await deps.fetch(url, init);
            try { body = await res.json(); } catch (e) { body = null; }
        } finally { clearTimeout(timer); }
        if (res.ok && body && typeof body === "object" && !body.error) { return { ok: true, data: body, status: res.status }; }
        if (res.ok && !(body && typeof body === "object")) {
            // A success status with an unreadable answer is a failure, never a success.
            return fail(classifyMetaError({ status: 502, body: "unreadable answer" }));
        }
        return fail(classifyMetaError({ status: res.status, body }));
    } catch (e) {
        return fail(classifyMetaError(e));
    }
}

// The normal entry for both features: token, scope check, call. When the token
// cannot be resolved it returns {ok:false, kind} and makes no call at all.
export async function callGraph(deps, env, conn, purpose, method, path, params) {
    const r = await resolveToken(env, conn, purpose, deps);
    if (!r.ok) { return { ok: false, kind: r.kind }; }
    return await metaGraph(deps, r.token, method, path, params);
}

// The Page id, Page token and tasks for a connection. Used server side only:
// the Page token must never reach a browser. Nothing is cached.
export async function metaPageToken(deps, env, conn, purpose) {
    if (!conn) { return { ok: false, kind: "not_connected" }; }
    const pageId = conn.network === "instagram" ? conn.page_id : conn.account_id;
    if (!pageId || !/^\d+$/.test(String(pageId))) { return { ok: false, kind: "not_found" }; }
    let r;
    if (conn.sealed_token) {
        // The row's own token. This lookup is not a "read" purpose call, so the
        // read scope list is not asked of it (a Facebook only row never has instagram_basic).
        if (conn.state === "needs_reconnect") { return { ok: false, kind: "needs_reconnect" }; }
        let token = null;
        try { token = await deps.open(env, conn.sealed_token); } catch (e) { token = null; }
        if (!token) { return { ok: false, kind: "needs_reconnect" }; }
        // A connection made on the Connect screen holds the Page's OWN token: asked directly whether it is this Page.
        if (conn.token_kind === "page") { return await sealedIsPage(deps, token, pageId); }
        r = { ok: true, token, source: "sealed" };
    } else {
        r = await resolveToken(env, conn, purpose || "read", deps);
        if (!r.ok) { return { ok: false, kind: r.kind }; }
    }
    let after = null, seen = 0;
    for (let i = 0; i < 5; i++) {
        const params = { fields: "id,name,access_token,tasks", limit: 100 };
        if (after) { params.after = after; }
        const list = await metaGraph(deps, r.token, "GET", "/me/accounts", params);
        if (!list.ok) {
            // A Page token cannot list Pages. The sealed token is used only after Meta says it IS this Page.
            if (r.source === "sealed" && list.kind === "other" && i === 0) { return await sealedIsPage(deps, r.token, pageId); }
            return { ok: false, kind: list.kind };
        }
        const pages = Array.isArray(list.data.data) ? list.data.data : [];
        seen += pages.length;
        const page = pages.find((x) => x && String(x.id) === String(pageId));
        if (page) {
            if (!page.access_token) { return { ok: false, kind: "not_found" }; }
            return { ok: true, pageId: String(page.id), pageToken: page.access_token, tasks: Array.isArray(page.tasks) ? page.tasks : [] };
        }
        const paging = list.data.paging;
        after = paging && paging.next && paging.cursors && paging.cursors.after;
        if (!after) { break; }
    }
    if (!seen && r.source === "sealed") { return await sealedIsPage(deps, r.token, pageId); }
    return { ok: false, kind: "not_found" };
}

// True only when Meta answers that this token's own id is the Page id. A person's
// token answers with the person's id, so it is never handed back as a Page token.
async function sealedIsPage(deps, token, pageId) {
    const me = await metaGraph(deps, token, "GET", "/me", { fields: "id" });
    if (!me.ok) { return { ok: false, kind: me.kind }; }
    if (String(me.data.id) !== String(pageId)) { return { ok: false, kind: "not_found" }; }
    return { ok: true, pageId: String(pageId), pageToken: token, tasks: null };
}

export async function subscribePage(deps, pageId, pageToken, fields) {
    if (!/^\d+$/.test(String(pageId))) { return { ok: false, kind: "other", message: "bad Page id" }; }
    return await metaGraph(deps, pageToken, "POST", "/" + pageId + "/subscribed_apps", { subscribed_fields: (fields || []).join(",") });
}

// ---- one Page, one subscription per app ---------------------------------------------------------------------------------
// A Page holds ONE subscribed_apps entry per app. When the client social tools and the lead ads tools run on the SAME app
// (Lead Sync), their two features write that one entry: the lead code sends "leadgen", the social code sends its five fields,
// and either one's DELETE removes the whole entry. So each feature reads its own app's entry first, sends the UNION of what is
// there and what it wants, and on turning off removes only its own fields (DELETE only when nothing else is left).
// UNPROVEN (Meta does not say): whether POST subscribed_fields replaces the list or merges into it. The union is right under
// both. If it merges, a turned off feature's fields stay subscribed until the whole entry is deleted: harmless (events of a
// business that is disconnected are dropped) and never loses the other feature.
const FIELD_NAME = /^[A-Za-z0-9_]{1,60}$/;
export async function ownSubscribedFields(deps, pageId, pageToken, appId) {
    if (!/^\d+$/.test(String(pageId)) || !/^\d+$/.test(String(appId))) { return { ok: false, kind: "other" }; }
    const r = await metaGraph(deps, pageToken, "GET", "/" + pageId + "/subscribed_apps", {});
    if (!r.ok) { return { ok: false, kind: r.kind }; }
    const list = Array.isArray(r.data.data) ? r.data.data : [];
    const own = list.find((a) => a && String(a.id) === String(appId));
    const fields = own && Array.isArray(own.subscribed_fields) ? own.subscribed_fields.filter((x) => typeof x === "string" && FIELD_NAME.test(x)) : [];
    return { ok: true, fields };
}
export const unionFields = (have, want) => Array.from(new Set((have || []).concat(want || [])));

// Meta signs the raw bytes of a webhook. Constant time compare; never throws.
export async function verifySignature(rawBody, header, appSecret) {
    try {
        if (!appSecret || typeof header !== "string") { return false; }
        const m = /^sha256=([0-9a-fA-F]{64})$/.exec(header);
        const bytes = toBytes(rawBody);
        if (!m || !bytes) { return false; }
        const want = await hmacHex(appSecret, bytes);
        const got = m[1].toLowerCase();
        let diff = want.length ^ got.length;
        for (let i = 0; i < want.length; i++) { diff |= want.charCodeAt(i) ^ (got.charCodeAt(i) || 0); }
        return diff === 0;
    } catch (e) { return false; }
}

// Read only: true when every new column exists on social_connection. Callers use
// it so the Worker works before the migration is applied.
export async function columnsReady(db) {
    try {
        const res = await db.prepare("PRAGMA table_info(social_connection)").all();
        const have = new Set(((res && res.results) || []).map((r) => r.name));
        return NEW_COLUMNS.every((c) => have.has(c));
    } catch (e) { return false; }
}
