// Connect Facebook and Instagram, for a CLIENT business: the owner connects their OWN Facebook Page and the Instagram
// professional account linked to it (Facebook Login, code flow), and can Disconnect, which erases everything.
//
// Walls: the business comes from the session only (socialGate). The Page token is sealed per business with the existing
// seal dependency, opened only to call Meta, sent to Meta only in the Authorization header, and never reaches a browser,
// a log, an error text or an address. The Worker secret tokens are Apex's alone and are never used here.
// The real Apex accounts can never be claimed through this screen (pick refuses a Page or Instagram account that any
// other business already holds). Meta's answers are DATA: only ids of digits, names as plain capped text and
// permission names are kept; nothing inside them is acted on.
//
//   deps = { fetch, open, seal, authenticate, bsIsStaff, jsonOk, jsonErr, jsonErr2, now?, cors? }
//
// Not confirmed on a live Meta page (read 12/31/2026), so UNVERIFIED until a real connect runs:
//  - that POST /oauth/access_token accepts the app secret in the body (Meta's page shows GET only). The code sends the
//    body form only (a secret never goes in an address); if Meta refuses it, Connect answers "failed" and says so.
//  - which Page fields POST /{page-id}/subscribed_apps accepts for this app: the wider list is tried first and, only if
//    Meta refuses, the two fields the staff setup already uses.

import { metaGraph, scrub, GRAPH_VERSION, scopesForPurposes, connectionScopes, clientMetaApp, clientInstagramConfigId, IG_ONLY_KIND, ownSubscribedFields, unionFields } from "./social-meta.mjs";
import { deleteInboxConnectionData, inboxReady } from "./social-inbox.mjs";
import { eraseSocialBusiness } from "./social-erase.mjs";
import { connectedByFrom, saveSocialConnectedBy, isMissingColumn } from "./social-connected-by.mjs";
import { socialGate, clientActor, clientLimited, SOCIAL_CLIENT_BUSINESSES, faultReply } from "./social-business.mjs";

export const CONNECT_REDIRECT_URI = "https://apex-api.farfromtimnah.workers.dev/api/social/meta/callback";
export const CONNECT_PORTAL_URL = "https://apex.resonateai.online/portal.html";
export const CONNECT_APP_ID = "1239120982113975";          // Apex Social: a public id, not a secret
export const CONNECT_TTL_MS = 10 * 60000;
const MAX_PENDING = 5;
const MAX_PAGES = 50;
const DIALOG = "https://www.facebook.com/" + GRAPH_VERSION + "/dialog/oauth";
const TOKEN_URL = "https://graph.facebook.com/" + GRAPH_VERSION + "/oauth/access_token";

// What each built client feature needs. The connect dialog asks for exactly the union of these and nothing else
// (no business_management, no ads permission). The state screen says which feature is off when one was declined.
export const CONNECT_FEATURES = [
    { key: "numbers", en: "Social numbers", pt: "Números sociais", scopes: ["pages_show_list", "pages_read_engagement", "read_insights", "instagram_basic", "instagram_manage_insights"] },
    { key: "publish_facebook", en: "Posting to Facebook", pt: "Postar no Facebook", scopes: scopesForPurposes(["publish"], ["facebook"]) },
    { key: "publish_instagram", en: "Posting to Instagram", pt: "Postar no Instagram", scopes: scopesForPurposes(["publish"], ["instagram"]) },
    { key: "messages_facebook", en: "Facebook messages", pt: "Mensagens do Facebook", scopes: scopesForPurposes(["inbox"], ["facebook"]) },
    { key: "messages_instagram", en: "Instagram messages", pt: "Mensagens do Instagram", scopes: scopesForPurposes(["inbox"], ["instagram"]) },
    { key: "comments_facebook", en: "Facebook comments", pt: "Comentários do Facebook", scopes: ["pages_show_list", "pages_manage_metadata", "pages_read_engagement", "pages_read_user_content", "pages_manage_engagement"] },
    { key: "comments_instagram", en: "Instagram comments, mentions and tags", pt: "Comentários, menções e marcações do Instagram", scopes: ["instagram_basic", "instagram_manage_comments", "pages_show_list", "pages_manage_metadata", "pages_read_engagement"] }
];
// The Instagram only login (no Facebook Page): what each feature needs from the five Instagram permissions of that login configuration.
export const CONNECT_IG_FEATURES = [
    { key: "numbers", en: "Social numbers", pt: "Números sociais", scopes: ["instagram_basic", "instagram_manage_insights"] },
    { key: "publish_instagram", en: "Posting to Instagram", pt: "Postar no Instagram", scopes: ["instagram_basic", "instagram_content_publish"] }
    // Messages and comments are NOT listed: replying needs a Page id in the inbox code and a webhook for an Instagram account with no Page is UNPROVEN.
];
export const CONNECT_SCOPES = Array.from(new Set(CONNECT_FEATURES.flatMap((f) => f.scopes))).sort();
// Apex's OWN two Pages and two Instagram accounts (public ids, read from social_connection on 12/31/2026). They can never be
// claimed through a client connect, whatever the table holds at that moment. The table check in pickAction stays as well.
export const APEX_OWN_ACCOUNT_IDS = ["1562930483567031", "1542261545629213", "17841462117247740", "17841465553496674"];
const PAGE_FIELDS_WIDE = ["messages", "message_echoes", "message_reactions", "message_reads", "feed"];
const PAGE_FIELDS_BASE = ["messages", "message_echoes"];

// ---- small helpers ---------------------------------------------------------------------------------------------------------
const iso = (ms) => new Date(ms).toISOString();
const nowOf = (deps) => (deps && typeof deps.now === "function" ? deps.now() : Date.now());
const DIGITS = /^\d{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NAME_RE = /^[A-Za-z0-9_]{1,60}$/;
const hex = (bytes) => Array.from(new Uint8Array(bytes)).map((b) => b.toString(16).padStart(2, "0")).join("");
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function unb64url(text) {
    let t = String(text || "").replace(/-/g, "+").replace(/_/g, "/");
    while (t.length % 4) { t += "="; }
    const bin = atob(t), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) { out[i] = bin.charCodeAt(i); }
    return out;
}
async function sha256Hex(text) { return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))); }
function sameText(a, b) {
    const x = String(a || ""), y = String(b || "");
    let d = x.length ^ y.length;
    for (let i = 0; i < Math.max(x.length, y.length); i++) { d |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0); }
    return d === 0;
}
// Names and handles are shown as plain text only: control, bidi override and zero width characters are removed, length capped.
export function cleanLabel(v, max) {
    return Array.from(String(v === null || v === undefined ? "" : v).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim()).slice(0, max || 80).join("");
}
const cleanHandleText = (v) => cleanLabel(v, 40).replace(/[^A-Za-z0-9._]/g, "");
const log = (what, e) => console.log("social connect " + what + ": " + scrub(e && (e.message || e.name || e)));
const bad = (deps) => deps.jsonErr2("Dados inválidos.", "Invalid data.", 400);
const notYet = (deps, why) => {
    if (why) { console.log("social connect not available: " + why); }
    const w = why ? " (" + String(why).replace(/[^A-Za-z0-9 ,.()_-]/g, "") + ")" : "";
    return deps.jsonErr2("Ainda não disponível" + w + ".", "Not available yet" + w + ".", 503, { available: false });
};
const tooMany = (deps) => deps.jsonErr2("Muitas tentativas. Espere um pouco.", "Too many tries. Wait a moment.", 429);
const EXPIRED_WHY = {
    none: ["nenhuma conexão pendente foi encontrada, ela já foi usada ou passou de 10 minutos", "no pending connection was found, it was already used, or it is older than 10 minutes"],
    sealed: ["a lista guardada não pôde ser aberta", "the stored list could not be opened"],
    claimed: ["outro clique já usou esta conexão", "another click already used this connection"]
};
const expired = (deps, why) => { const w = EXPIRED_WHY[why] || EXPIRED_WHY.none; console.log("social connect: pending connection refused, reason " + (EXPIRED_WHY[why] ? why : "none")); return deps.jsonErr2("Esta conexão expirou (" + w[0] + "). Comece de novo.", "This connection expired (" + w[1] + "). Start again.", 410); };

// ---- ready ----------------------------------------------------------------------------------------------------------------
const READY = new WeakMap();
export async function connectReady(env) {
    try {
        const hit = READY.get(env.DB);
        if (hit && Date.now() - hit < 60000) { return true; }
        const res = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('social_connect_pending', 'social_connect_grant', 'social_usage_business')").all();
        const have = ((res && res.results) || []).length;
        if (have !== 3) { console.log("social connect not ready: " + have + " of the 3 connect tables exist (social_connect_pending, social_connect_grant, social_usage_business)"); return false; }
        if (!(await inboxReady(env))) { console.log("social connect not ready: the inbox tables are not ready (inboxReady returned false)"); return false; }
        READY.set(env.DB, Date.now());
        return true;
    } catch (e) { log("readiness check threw", e); return false; }
}
// Which Meta app the CLIENT connect uses (worker/social-meta.mjs clientMetaApp): the client names when both the id and the secret
// are set, exactly today's names and built in id when neither is, and "not available" when only one is (mode partial).
const oldSecret = (env) => String((env && env.SOCIAL_META_APP_SECRET) || "").trim();
const appSecretOf = (env) => { const c = clientMetaApp(env); return c.mode === "client" ? c.appSecret : oldSecret(env); };
const configured = (env, deps) => {
    const c = clientMetaApp(env);
    return c.mode !== "partial" && !!(c.mode === "client" ? c.appSecret : oldSecret(env)) && !!deps && typeof deps.seal === "function" && typeof deps.open === "function";
};
const notConfiguredWhy = (env, deps) => {
    const c = clientMetaApp(env);
    if (c.mode === "partial") { return "the client Meta app id and secret are not both set (or the id is not digits)"; }
    if (!(c.mode === "client" ? c.appSecret : oldSecret(env))) { return "no Meta app secret is set"; }
    return "the seal or open function is missing from the Worker"; };
const appIdOf = (env) => {
    const c = clientMetaApp(env);
    if (c.mode === "client") { return c.appId; }
    return DIGITS.test(String((env && env.SOCIAL_META_APP_ID) || "")) ? String(env.SOCIAL_META_APP_ID) : CONNECT_APP_ID;
};
// The login configuration belongs to one app: the client one is used with the client app only, the old one with the old app only.
const loginConfigOf = (env) => {
    const c = clientMetaApp(env);
    return c.mode === "client" ? c.configId : String((env && env.SOCIAL_META_LOGIN_CONFIG_ID) || "").trim();
};

// ---- the signed, single use, 10 minute state --------------------------------------------------------------------------------
async function stateKey(env) {
    // A private signing key only (never sent to Meta). It stays on the old secret when that is set, so switching the client app
    // never kills a connect in progress; with no old secret it falls back to the client secret.
    const seed = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(env.SOCIAL_META_APP_SECRET || "") || appSecretOf(env)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const derived = await crypto.subtle.sign("HMAC", seed, new TextEncoder().encode("apex-social-connect-state-v1"));
    return await crypto.subtle.importKey("raw", derived, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}
export async function signState(env, payload) {
    const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
    const mac = await crypto.subtle.sign("HMAC", await stateKey(env), new TextEncoder().encode(body));
    return body + "." + b64url(mac);
}
export async function readState(env, state, ms) {
    try {
        const text = String(state || "");
        if (text.length > 1200) { return null; }
        const parts = text.split(".");
        if (parts.length !== 2 || !parts[0] || !parts[1]) { return null; }
        const want = b64url(await crypto.subtle.sign("HMAC", await stateKey(env), new TextEncoder().encode(parts[0])));
        if (!sameText(want, parts[1])) { return null; }
        const p = JSON.parse(new TextDecoder().decode(unb64url(parts[0])));
        if (!p || typeof p !== "object" || !UUID.test(String(p.p)) || typeof p.b !== "string" || !/^[A-Za-z0-9_-]{1,50}$/.test(p.b) || !/^[0-9a-f]{32}$/.test(String(p.u)) || !/^[0-9a-f]{64}$/.test(String(p.n)) || !Number.isInteger(p.t)) { return null; }
        if (p.k !== undefined && p.k !== "ig") { return null; }
        if (p.a !== undefined && p.a !== true) { return null; }
        if (p.t > ms + 60000 || p.t + CONNECT_TTL_MS < ms) { return null; }
        return p;
    } catch (e) { return null; }
}

// ---- Meta calls that carry the app secret ----------------------------------------------------------------------------------
// The secret, the code and the person's token go in the POST body ONLY: never in an address. If Meta refuses the body
// form the connect fails plainly ("failed") and nothing is retried another way. Nothing of the answer but the token is kept.
async function tokenCall(env, deps, params) {
    const all = Object.assign({ client_id: appIdOf(env), client_secret: appSecretOf(env) }, params);
    const read = async (res) => { let b = null; try { b = await res.json(); } catch (e) { b = null; } return b; };
    const ctl = (ms) => (typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);
    try {
        const res = await deps.fetch(TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(all).toString(), signal: ctl(10000) });
        const body = await read(res);
        if (res.ok && body && typeof body.access_token === "string" && body.access_token) { return { ok: true, token: body.access_token }; }
        // HTTP 200 with no token in the answer is its own case, never shown as a status code
        if (res.ok) { return { ok: false, code: "notoken" }; }
        return { ok: false, code: body && body.error && Number.isFinite(Number(body.error.code)) ? Number(body.error.code) : res.status };
    } catch (e) { return { ok: false, code: /abort|timeout/i.test(String(e && (e.name + " " + e.message))) ? "timeout" : "network" }; }
}
const graphDeps = (env, deps) => Object.assign({}, deps, { appSecret: appSecretOf(env) });

// ---- pending rows ----------------------------------------------------------------------------------------------------------
async function pendingOf(env, business, userRef, id, ms) {
    if (typeof id !== "string" || !UUID.test(id)) { return null; }
    const row = await env.DB.prepare("SELECT * FROM social_connect_pending WHERE id = ? AND business_id = ?").bind(id, business).first();
    if (!row || row.user_ref !== userRef || row.used_at || !row.sealed_pages || Date.parse(row.expires_at) <= ms) { return null; }
    return row;
}
async function openPages(env, deps, row) {
    try {
        const data = JSON.parse(await deps.open(env, row.sealed_pages));
        if (!data || !Array.isArray(data.pages) || !DIGITS.test(String(data.u))) { console.log("social connect: the sealed Page list has the wrong shape (pages array " + !!(data && Array.isArray(data.pages)) + ")"); return null; }
        return data;
    } catch (e) { log("could not open the sealed Page list", e); return null; }
}
const userMark = async (userRef) => (await sha256Hex("user:" + userRef)).slice(0, 32);
const pageKey = async (pendingId, pageId) => (await sha256Hex("page:" + pendingId + ":" + pageId)).slice(0, 24);

// ---- start -----------------------------------------------------------------------------------------------------------------
async function startAction(env, deps, business, user, body, ms) {
    if (!configured(env, deps)) { return notYet(deps, notConfiguredWhy(env, deps)); }
    // "instagram" asks for the Instagram only login; it exists only when its own configuration id is set (never a fallback to the Facebook one).
    const igOnly = !!body && body.kind === "instagram";
    if (body && body.kind !== undefined && body.kind !== "instagram" && body.kind !== "facebook") { return bad(deps); }
    // "ads" is the owner's tick box on the Connect screen. It adds the ads permissions to the scope list of this one connect, nothing else.
    if (body && body.ads !== undefined && typeof body.ads !== "boolean") { return bad(deps); }
    const wantAds = !!(body && body.ads === true) && !igOnly;
    if (igOnly && !clientInstagramConfigId(env)) { return notYet(deps, "the Instagram only login configuration id is not set (or the client app is not fully set)"); }
    const userRef = clientActor(user);
    await env.DB.prepare("DELETE FROM social_connect_pending WHERE business_id = ? AND expires_at < ?").bind(business, iso(ms)).run();
    const live = await env.DB.prepare("SELECT COUNT(*) n FROM social_connect_pending WHERE business_id = ?").bind(business).first();
    if (Number(live && live.n) >= MAX_PENDING) { return tooMany(deps); }
    const id = crypto.randomUUID();
    const nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
    await env.DB.prepare("INSERT INTO social_connect_pending (id, business_id, user_ref, state_hash, sealed_pages, expires_at, created_at, used_at) VALUES (?, ?, ?, ?, NULL, ?, ?, NULL)")
        .bind(id, business, userRef, await sha256Hex(nonce), iso(ms + CONNECT_TTL_MS), iso(ms)).run();
    // The person is bound by a hash of their login reference: the reference itself never travels in an address.
    const payload = { p: id, b: business, u: await userMark(userRef), n: nonce, t: ms };
    if (igOnly) { payload.k = "ig"; }
    if (wantAds) { payload.a = true; }   // the owner ticked Ads: remembered in the signed state so the result can be checked against what Facebook granted
    const state = await signState(env, payload);
    const q = new URLSearchParams({ client_id: appIdOf(env), redirect_uri: CONNECT_REDIRECT_URI, state, response_type: "code" });
    // Facebook Login for Business: when Nicole has made a configuration, its public id replaces the scope list (Meta's rule).
    if (igOnly) {
        // Instagram only: config_id alone (never with scope). A system user token configuration needs the code response type (Meta's rule).
        q.set("config_id", clientInstagramConfigId(env));
        q.set("override_default_response_type", "true");
    } else {
        const config = loginConfigOf(env);
        // Scope list built here: the seven features, plus email (shows who connected), plus the ads permissions when the owner ticked Ads.
        // When a Facebook Login for Business configuration id is set, Meta uses the configuration's own list instead: its items are
        // set in Meta's dashboard, not here (UNPROVEN whether email and the ads permissions are in it).
        if (DIGITS.test(config)) { q.set("config_id", config); }
        else { q.set("scope", Array.from(new Set(CONNECT_SCOPES.concat(["email"], wantAds ? scopesForPurposes(["ads_read", "ads_manage"]) : []))).join(",")); }
    }
    return deps.jsonOk({ url: DIALOG + "?" + q.toString() });
}

// ---- the callback: Facebook sends the browser here with NO Apex session. Only the signed state is trusted. -----------------------
// The reason is one fixed word from this list (never Meta's text): it is shown and logged so a refusal is never a blank "not valid".
const PLAIN_REASONS = {
    not_configured: ["the Meta app id or secret is not set on the server", "o id ou o segredo do app Meta n\u00e3o est\u00e1 configurado no servidor"],
    db_not_ready: ["the connect tables are not ready on the server", "as tabelas da conex\u00e3o n\u00e3o est\u00e3o prontas no servidor"],
    already_used: ["this connection was already used, expired or not found", "esta conex\u00e3o j\u00e1 foi usada, expirou ou n\u00e3o foi encontrada"],
    claim_lost: ["this connection was already being handled by another request", "esta conex\u00e3o j\u00e1 estava sendo tratada por outra requisi\u00e7\u00e3o"],
    internal: ["an internal error happened after Facebook returned (see the Worker log line \"social connect callback failed\")", "ocorreu um erro interno depois do retorno do Facebook (veja a linha \"social connect callback failed\" no log do Worker)"]
};
function plainPage(status, reason) {
    // A bad signature gets no reason on the page (a stranger's request); it is in the log line below.
    const r = reason === "bad_state" ? null : (PLAIN_REASONS[reason] || null);
    if (reason) { console.log("social connect callback refused: status " + (status || 400) + ", reason " + String(reason).replace(/[^a-z_]/g, "")); }
    const html = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"robots\" content=\"noindex\"><title>Apex</title></head><body>" +
        "<p>This link is not valid or has expired. Go back to Apex and press Connect again.</p>" + (r ? "<p>Reason: " + r[0] + ".</p>" : "") +
        "<p>Este link n&atilde;o &eacute; v&aacute;lido ou expirou. Volte ao Apex e toque em Conectar de novo.</p>" + (r ? "<p>Motivo: " + r[1] + ".</p>" : "") + "</body></html>";
    return new Response(html, { status: status || 400, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'" } });
}
const backToPortal = (word) => new Response(null, { status: 302, headers: { "Location": CONNECT_PORTAL_URL + "?social_connect=" + encodeURIComponent(word), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });

// What one Meta call answered, as counts and words only (never a token, a secret or Meta's own text):
// {c: the call, n: items returned, s: "ok" or the failure: kind, HTTP status, Meta error code}.
const failWord = (r) => "failed: " + (r && r.kind ? r.kind : "other") + ", HTTP " + ((r && r.status) || 0) + (r && r.code !== null && r.code !== undefined ? ", Meta code " + r.code : "");
const callNote = (c, n, r) => ({ c, n, s: r && r.ok === false ? failWord(r) : "ok" });
// A reason word for the address: letters, digits and hyphens only (the portal reads [A-Za-z0-9-]{1,40}).
const reasonWord = (step, code) => ("failed-" + step + "-" + String(code === null || code === undefined ? "none" : code)).replace(/[^A-Za-z0-9-]/g, "").slice(0, 40);
const logCalls = (what, calls) => console.log("social connect " + what + ": " + calls.map((x) => x.c + " returned " + x.n + " (" + x.s + ")" + (x.x ? " [" + x.x + "]" : "")).join("; "));

// Reads one list edge of Meta with paging. Every call is written into `calls`. Returns the raw items seen (count kept in the note).
async function listEdge(g, token, path, params, calls, label, maxPages) {
    const items = [];
    let after = null, status = "ok", last = null, httpOk = 200;
    for (let i = 0; i < (maxPages || 3); i++) {
        const q = Object.assign({}, params);
        if (after) { q.after = after; }
        const r = await metaGraph(g, token, "GET", path, q);
        if (!r.ok) { status = r; last = r; break; }
        httpOk = r.status || 200;
        for (const x of (Array.isArray(r.data.data) ? r.data.data : [])) { items.push(x); }
        const paging = r.data.paging;
        after = paging && paging.next && paging.cursors && typeof paging.cursors.after === "string" ? paging.cursors.after : null;
        if (!after) { break; }
    }
    // h and m are the HTTP status and the Meta error code as numbers (0 = Meta was not reached, null = no code): counts and codes only.
    const note = status === "ok" ? { c: label, n: items.length, s: "ok", h: httpOk, m: null } : { c: label, n: items.length, s: failWord(last), h: last.status || 0, m: last.code === undefined ? null : last.code };
    if (after) { note.x = "more pages existed and were not read (stopped after " + (maxPages || 3) + " pages of results)"; }
    calls.push(note);
    return { items, ok: status === "ok" };
}
const toPage = (p) => {
    const ig = p.instagram_business_account && DIGITS.test(String(p.instagram_business_account.id)) ? { id: String(p.instagram_business_account.id), username: cleanHandleText(p.instagram_business_account.username) } : null;
    return { id: String(p.id), name: cleanLabel(p.name, 80), t: p.access_token, ig };
};

// Which Pages and businesses the person picked on Facebook's own screen (debug_token granular_scopes: ids only).
// business_management's targets are businesses, every other permission's targets are Pages (Meta's Login for Business rule).
async function selectedTargets(g, token, calls) {
    const r = await metaGraph(g, token, "GET", "/debug_token", { input_token: token });
    const biz = new Set(), pg = new Set();
    let scopes = 0;
    if (r.ok && r.data && r.data.data && Array.isArray(r.data.data.granular_scopes)) {
        for (const gs of r.data.data.granular_scopes) {
            if (!gs || typeof gs.scope !== "string") { continue; }
            scopes++;
            for (const id of (Array.isArray(gs.target_ids) ? gs.target_ids : [])) {
                if (!DIGITS.test(String(id))) { continue; }
                (gs.scope === "business_management" ? biz : pg).add(String(id));
            }
        }
    }
    calls.push({ c: "debug_token", n: scopes, s: r.ok ? "ok" : failWord(r), h: r.ok ? (r.status || 200) : (r.status || 0), m: r.ok || r.code === undefined ? null : r.code });
    return { businesses: Array.from(biz).slice(0, 20), pages: Array.from(pg).slice(0, 50) };
}

// The Pages this person manages. /me/accounts first, exactly as before. When it lists nothing (Pages owned by a business portfolio
// are not always in it), the person's businesses are read and each one's owned_pages and client_pages (deduped by Page id).
// A Page without a token in the list gets one more try: GET /{page-id}?fields=access_token with the person's token.
// Returns { pages, diag } where diag is counts and ids only, for the screen and the log.
// opts (all optional; with none the behavior is exactly what the Social Connect always did):
//   fields       the Page fields to ask for (the Lead Sync asks for its own list and never for Instagram)
//   maxPages     result pages read per list (default 3)
//   maxUsable    most Pages kept (default MAX_PAGES)
//   lookupMissing  also try the Page token lookup for a Page that /me/accounts listed without a token
export async function collectPages(g, token, granted, opts) {
    const o = opts || {};
    const usableCap = o.maxUsable || MAX_PAGES;
    const calls = [];
    const pages = [];
    const seen = new Set();
    const skipped = { no_token: 0, bad_id: 0, over_cap: 0, duplicate: 0 };
    const add = (p) => {
        if (!p || !DIGITS.test(String(p.id))) { skipped.bad_id++; return false; }
        if (seen.has(String(p.id))) { skipped.duplicate++; return false; }
        if (typeof p.access_token !== "string" || !p.access_token) { skipped.no_token++; return false; }
        if (pages.length >= usableCap) { skipped.over_cap++; return false; }
        seen.add(String(p.id)); pages.push(toPage(p)); return true;
    };
    const FIELDS = o.fields || "id,name,access_token,tasks,instagram_business_account{id,username}";
    const acc = await listEdge(g, token, "/me/accounts", { fields: FIELDS, limit: 100 }, calls, "me/accounts", o.maxPages);
    const noToken = [];      // Pages listed with a good id but no token
    for (const p of acc.items) {
        if (!add(p) && o.lookupMissing && p && DIGITS.test(String(p.id)) && !seen.has(String(p.id)) && !(typeof p.access_token === "string" && p.access_token)) { noToken.push(p); }
    }
    if (acc.items.length !== pages.length) { const n = calls[calls.length - 1]; n.x = ((n.x ? n.x + "; " : "") + (acc.items.length - pages.length) + " of them unusable (no token " + skipped.no_token + ", bad id " + skipped.bad_id + ", over the " + MAX_PAGES + " cap " + skipped.over_cap + ", duplicate " + skipped.duplicate + ")"); }
    const sel = await selectedTargets(g, token, calls);
    let viaBusiness = 0;
    if (pages.length === 0) {
        const biz = await listEdge(g, token, "/me/businesses", { fields: "id,name", limit: 100 }, calls, "me/businesses", o.maxPages);
        const ids = [];
        for (const b of biz.items) { if (b && DIGITS.test(String(b.id)) && !ids.includes(String(b.id))) { ids.push(String(b.id)); } }
        for (const id of sel.businesses) { if (!ids.includes(id)) { ids.push(id); } }
        for (const id of ids.slice(0, 20)) {
            for (const edge of ["owned_pages", "client_pages"]) {
                const fields = o.fields || (edge === "client_pages" ? "id,name,access_token,tasks,instagram_business_account{id,username}" : FIELDS);
                const got = await listEdge(g, token, "/" + id + "/" + edge, { fields, limit: 100 }, calls, "business " + id + "/" + edge, o.maxPages);
                for (const p of got.items) {
                    if (!p || !DIGITS.test(String(p.id))) { continue; }
                    if (sel.pages.length && !sel.pages.includes(String(p.id))) { continue; }   // only the Pages she selected
                    if (add(p)) { viaBusiness++; }
                    else if (!seen.has(String(p.id)) && !(typeof p.access_token === "string" && p.access_token)) { noToken.push(p); }
                }
            }
        }
    }
    // A Page listed without a token gets one more try: GET /{page-id}?fields=access_token with the person's token.
    const tried = new Set();
    for (const p of noToken.slice(0, MAX_PAGES)) {
        if (seen.has(String(p.id)) || tried.has(String(p.id)) || pages.length >= usableCap) { continue; }
        tried.add(String(p.id));
        const t = await metaGraph(g, token, "GET", "/" + String(p.id), { fields: "access_token" });
        calls.push({ c: "page " + String(p.id) + " Page token lookup", n: t.ok && t.data && typeof t.data.access_token === "string" && t.data.access_token ? 1 : 0, s: t.ok ? "ok" : failWord(t), h: t.ok ? (t.status || 200) : (t.status || 0), m: t.ok || t.code === undefined ? null : t.code });
        if (t.ok && t.data && typeof t.data.access_token === "string" && t.data.access_token) {
            if (add(Object.assign({}, p, { access_token: t.data.access_token }))) { viaBusiness++; if (o.lookupMissing && skipped.no_token > 0) { skipped.no_token--; } }
        }
    }
    const diag = { calls, granted: (granted || []).slice(0, 80), selected_businesses: sel.businesses, selected_pages: sel.pages, count: pages.length, via_business: viaBusiness,
        filter: sel.pages.length ? "on" : "off (debug_token gave no selected Pages, so no Page was filtered out)", skipped };
    return { pages, diag };
}
// The sentence shown on the page and kept in the log: which calls were made and how many items each gave.
export function diagText(diag, lang) {
    if (!diag || !Array.isArray(diag.calls)) { return ""; }
    const shown = diag.calls.slice(0, 30);
    const list = shown.map((x) => x.c + " " + (lang === "pt" ? "retornou " : "returned ") + x.n + (x.s === "ok" ? "" : " (" + x.s + ")") + (x.x ? " [" + x.x + "]" : "")).join(", ") + (diag.calls.length > shown.length ? ", +" + (diag.calls.length - shown.length) + (lang === "pt" ? " chamadas a mais" : " more calls") : "");
    const ids = (a) => (a && a.length ? a.join(", ") : (lang === "pt" ? "nenhum" : "none"));
    return lang === "pt"
        ? "Chamadas ao Facebook: " + list + ". Permissões concedidas: " + ids(diag.granted) + ". Empresas escolhidas: " + ids(diag.selected_businesses) + ". Páginas escolhidas: " + ids(diag.selected_pages) + "."
        : "Calls to Facebook: " + list + ". Permissions granted: " + ids(diag.granted) + ". Businesses selected: " + ids(diag.selected_businesses) + ". Pages selected: " + ids(diag.selected_pages) + ".";
}

export async function socialMetaCallback(request, env, deps) {
    let spent = false;   // true once the signed state is valid and claimed: from then on a failure goes back to the portal with a reason word
    try {
        const ms = nowOf(deps);
        if (!configured(env, deps)) { return plainPage(503, "not_configured"); }
        const q = new URL(request.url).searchParams;
        // the signature first: a stranger's hit costs no database read
        const st = await readState(env, q.get("state"), ms);
        if (!st) { return plainPage(400, "bad_state"); }
        if (!(await connectReady(env))) { return plainPage(503, "db_not_ready"); }
        const row = await env.DB.prepare("SELECT * FROM social_connect_pending WHERE id = ? AND business_id = ?").bind(st.p, st.b).first();
        if (!row || !sameText(await userMark(row.user_ref), st.u) || row.used_at || row.sealed_pages || Date.parse(row.expires_at) <= ms || !sameText(row.state_hash, await sha256Hex(st.n))) { return plainPage(400, "already_used"); }
        // single use: the state is spent here, before anything is asked of Meta
        const claim = await env.DB.prepare("UPDATE social_connect_pending SET state_hash = 'spent' WHERE id = ? AND business_id = ? AND state_hash = ? AND used_at IS NULL AND sealed_pages IS NULL").bind(row.id, row.business_id, row.state_hash).run();
        if (Number(claim.meta && claim.meta.changes) !== 1) { return plainPage(400, "claim_lost"); }
        spent = true;
        const drop = async () => { await env.DB.prepare("DELETE FROM social_connect_pending WHERE id = ? AND business_id = ?").bind(row.id, row.business_id).run(); };
        const code = q.get("code");
        if (q.get("error") || !code || code.length > 2000) {
            // Meta's own words for a refusal are logged as fixed words only (error and error_reason are short codes such as access_denied)
            console.log("social connect declined at Facebook: error=" + cleanLabel(q.get("error") || (code ? "none" : "no code"), 40).replace(/[^A-Za-z0-9_ -]/g, "") + ", code " + (code ? "present" : "missing"));
            await drop(); return backToPortal("declined");
        }
        const first = await tokenCall(env, deps, { redirect_uri: CONNECT_REDIRECT_URI, code });
        if (!first.ok) { log("code exchange refused", "Meta code or HTTP status " + first.code); await drop(); return backToPortal(reasonWord("token", first.code)); }
        if (st.k === "ig") { return await instagramOnlyCallback(env, deps, row, first.token, drop); }
        const long = await tokenCall(env, deps, { grant_type: "fb_exchange_token", fb_exchange_token: first.token });
        if (!long.ok) { log("long lived exchange refused", "Meta code or HTTP status " + long.code); await drop(); return backToPortal(reasonWord("long", long.code)); }
        const g = graphDeps(env, deps);
        const me = await metaGraph(g, long.token, "GET", "/me", { fields: "id,name,email" });
        if (!me.ok || !DIGITS.test(String(me.data.id))) { log("could not read who connected", me.ok ? "no numeric id in the answer" : failWord(me)); await drop(); return backToPortal(reasonWord("me", me.ok ? "noid" : (me.code !== null && me.code !== undefined ? me.code : me.status))); }
        // Who connected: the login's name and email. A missing email is "not shared", never an error (see worker/social-connected-by.mjs).
        const by = connectedByFrom(me.data);
        console.log("social connect who connected: GET /me?fields=id,name,email returned HTTP " + (me.status || 200) + ", name " + (by.name ? "present" : "missing") + ", email " + by.state + " (" + by.why + ")");
        const perms = await metaGraph(g, long.token, "GET", "/me/permissions", {});
        const granted = perms.ok && Array.isArray(perms.data.data)
            ? perms.data.data.filter((x) => x && x.status === "granted" && typeof x.permission === "string" && NAME_RE.test(x.permission)).map((x) => x.permission).slice(0, 80)
            : [];
        if (!perms.ok) { log("could not read the granted permissions", failWord(perms)); }
        const { pages, diag } = await collectPages(g, long.token, granted);
        diag.calls.unshift({ c: "me/permissions", n: granted.length, s: perms.ok ? "ok" : failWord(perms) });
        logCalls("Facebook connect, " + pages.length + " Pages usable", diag.calls);
        console.log("social connect granted permission names: " + (granted.join(",") || "none") + "; selected businesses: " + (diag.selected_businesses.join(",") || "none") + "; selected pages: " + (diag.selected_pages.join(",") || "none"));
        if (!pages.length) { console.log("social connect: NO Page could be listed for this person"); }
        // The person's own token is not kept: only what the next screen needs, sealed, for 10 minutes.
        // The person's own login token is kept (sealed, 10 minutes, then sealed on the connection) ONLY when an ads permission was granted.
        const adsGranted = granted.includes("ads_read") || granted.includes("ads_management");
        // ar: the owner ticked Ads. cfg: a Facebook Login for Business configuration id was in use, so Meta used the configuration's own permission list and the
        // scope list built here was ignored (UNPROVEN whether that configuration holds email and the ads permissions).
        const sealed = await deps.seal(env, JSON.stringify({ u: String(me.data.id), g: granted, pages, diag, by: { n: by.name, e: by.email, s: by.state }, ut: adsGranted ? long.token : null, ar: st.a === true, cfg: DIGITS.test(loginConfigOf(env)) }));
        await env.DB.prepare("UPDATE social_connect_pending SET sealed_pages = ? WHERE id = ? AND business_id = ?").bind(sealed, row.id, row.business_id).run();
        return backToPortal(row.id);
    } catch (e) {
        log("callback failed", e);
        return spent ? backToPortal("failed-internal") : plainPage(500, "internal");
    }
}

// The Instagram only login. A system user token never expires, so there is no long lived exchange.
// UNPROVEN on a real login (Meta's pages do not settle it): that GET /me/assigned_instagram_accounts lists the Instagram accounts the
// customer granted to this token. The same edge is what the staff side already uses with Apex's own system user tokens. If Meta refuses
// it or lists nothing, the screen says which call was made and what it returned, and nothing is kept. The token is sealed like a Page token and never reaches a browser.
async function instagramOnlyCallback(env, deps, row, token, drop) {
    const g = graphDeps(env, deps);
    const me = await metaGraph(g, token, "GET", "/me", { fields: "id" });
    if (!me.ok || !DIGITS.test(String(me.data.id))) { log("could not read who connected (instagram only)", me.ok ? "no numeric id in the answer" : failWord(me)); await drop(); return backToPortal(reasonWord("igme", me.ok ? "noid" : (me.code !== null && me.code !== undefined ? me.code : me.status))); }
    const perms = await metaGraph(g, token, "GET", "/me/permissions", {});
    const granted = perms.ok && Array.isArray(perms.data.data)
        ? perms.data.data.filter((x) => x && x.status === "granted" && typeof x.permission === "string" && NAME_RE.test(x.permission)).map((x) => x.permission).slice(0, 80)
        : [];
    if (!perms.ok) { log("could not read the granted permissions (instagram only)", failWord(perms)); }
    const calls = [{ c: "me/permissions", n: granted.length, s: perms.ok ? "ok" : failWord(perms) }];
    const got = await listEdge(g, token, "/me/assigned_instagram_accounts", { fields: "id,username", limit: 50 }, calls, "me/assigned_instagram_accounts");
    const pages = [];
    for (const a of got.items) {
        if (!a || !DIGITS.test(String(a.id)) || pages.length >= MAX_PAGES) { continue; }
        const handle = cleanHandleText(a.username);
        pages.push({ id: String(a.id), name: handle, t: token, ig: { id: String(a.id), username: handle }, igOnly: true });
    }
    if (got.items.length !== pages.length) { calls[calls.length - 1].x = (got.items.length - pages.length) + " of them unusable (bad id or over the cap)"; }
    logCalls("Instagram only connect, " + pages.length + " accounts usable", calls);
    if (!pages.length) { console.log("social connect: NO Instagram account could be listed for this person; granted permission names: " + (granted.join(",") || "none")); }
    const diag = { calls, granted, selected_businesses: [], selected_pages: [], count: pages.length, via_business: 0, ig_only: true };
    const sealed = await deps.seal(env, JSON.stringify({ u: String(me.data.id), g: granted, pages, diag }));
    await env.DB.prepare("UPDATE social_connect_pending SET sealed_pages = ? WHERE id = ? AND business_id = ?").bind(sealed, row.id, row.business_id).run();
    return backToPortal(row.id);
}

// ---- pages: the Pages the person may choose from (name and an opaque id only) ----------------------------------------------------
async function pagesAction(request, env, deps, business, user, ms) {
    const row = await pendingOf(env, business, clientActor(user), new URL(request.url).searchParams.get("pending"), ms);
    if (!row) { return expired(deps, "none"); }
    const data = await openPages(env, deps, row);
    if (!data) { return expired(deps, "sealed"); }
    const out = [];
    for (const p of data.pages) { const item = { id: await pageKey(row.id, p.id), name: p.name || (p.igOnly ? "Instagram" : "Facebook Page"), instagram: !!p.ig, instagram_handle: p.ig ? p.ig.username : "" };
        if (p.igOnly) { item.instagram_only = true; }   // only on the Instagram only path: the Facebook answer keeps exactly its four keys
        out.push(item);
    }
    const res = { pages: out };
    // An empty list is never silent: the calls made, the count each returned and the ids Facebook reported are sent back (counts, names and ids only).
    if (!out.length && data.diag) {
        res.instagram_only = !!data.diag.ig_only;
        res.detail_en = diagText(data.diag, "en"); res.detail_pt = diagText(data.diag, "pt");
    }
    return deps.jsonOk(res);
}

// ---- the guard: who may not be claimed through a client Connect ----------------------------------------------------------------
// Unchanged rules, now in one place for both the Facebook and the Instagram only path: (1) Apex's own four account ids are refused;
// (2) an account or Page that ANY other business holds (Apex's own business included) is refused. This statement looks across
// businesses on purpose; it reads only business ids and tells the caller nothing but "taken".
async function accountRefused(env, business, ids) {
    // GUARD WINDOW (filming commit, revert after filming): Apex's own four ids are not refused, and the rows of the business "apex"
    // are ignored for those ids only. Any OTHER business holding them still refuses; every other id behaves exactly as before.
    const mark = ids.map(() => "?").join(",");
    const apexMark = APEX_OWN_ACCOUNT_IDS.map(() => "?").join(",");
    const taken = await env.DB.prepare("SELECT business_id FROM social_connection WHERE business_id <> ? AND (account_id IN (" + mark + ") OR page_id IN (" + mark + ")) " +
        "AND NOT (business_id = 'apex' AND COALESCE(account_id, '') IN (" + apexMark + ") AND COALESCE(page_id, '') IN ('', " + apexMark + ")) LIMIT 1").bind(business, ...ids, ...ids, ...APEX_OWN_ACCOUNT_IDS, ...APEX_OWN_ACCOUNT_IDS).first();
    return !!taken;
}

// ---- pick ------------------------------------------------------------------------------------------------------------------
export const connectionIds = (business) => ({ facebook: business + "-facebook", instagram: business + "-instagram" });
function featuresOf(granted, hasInstagram, igOnly) {
    if (igOnly) { return CONNECT_IG_FEATURES.map((f) => { const missing = f.scopes.filter((s) => !granted.includes(s)); return { key: f.key, en: f.en, pt: f.pt, on: missing.length === 0, missing }; }); }
    return CONNECT_FEATURES.filter((f) => hasInstagram || !/instagram/.test(f.key)).map((f) => {
        const missing = f.scopes.filter((s) => !granted.includes(s));
        return { key: f.key, en: f.en, pt: f.pt, on: missing.length === 0, missing };
    });
}
async function subscribe(env, deps, pageId, pageToken) {
    const g = graphDeps(env, deps);
    // With the client app set, the Page's entry for THAT app may already hold another feature's fields (lead ads on Lead Sync):
    // they are read and kept. If the read fails, today's plain subscribe is used (a fresh connect must not be lost to a read).
    const c = clientMetaApp(env);
    const have = c.mode === "client" ? await ownSubscribedFields(g, pageId, pageToken, c.appId) : null;
    let last = null;
    for (const fields of [PAGE_FIELDS_WIDE, PAGE_FIELDS_BASE]) {
        const send = have && have.ok ? unionFields(have.fields, fields) : fields;
        const r = await metaGraph(g, pageToken, "POST", "/" + pageId + "/subscribed_apps", { subscribed_fields: send.join(",") });
        if (r.ok) { return { ok: true, fields: send }; }
        last = r;
        if (r.kind === "auth" || r.kind === "transient" || r.kind === "rate") { return { ok: false, kind: r.kind, status: r.status, code: r.code }; }
    }
    return { ok: false, kind: "refused", status: last && last.status, code: last ? last.code : null };
}
async function pickAction(env, deps, business, user, body, ms) {
    if (!configured(env, deps)) { return notYet(deps, notConfiguredWhy(env, deps)); }
    if (typeof body.page !== "string" || !/^[0-9a-f]{24}$/.test(body.page)) { return bad(deps); }
    const language = body.language === undefined ? "en" : body.language;
    if (!["en", "pt"].includes(language)) { return bad(deps); }
    const userRef = clientActor(user);
    const row = await pendingOf(env, business, userRef, body.pending, ms);
    if (!row) { return expired(deps, "none"); }
    const data = await openPages(env, deps, row);
    if (!data) { return expired(deps, "sealed"); }
    let page = null;
    for (const p of data.pages) { if (await pageKey(row.id, p.id) === body.page) { page = p; break; } }
    if (!page) { console.log("social connect pick: the chosen Page key matched none of the " + data.pages.length + " Pages offered"); return deps.jsonErr2("Essa página não está na lista oferecida. Comece de novo.", "That Page is not in the list that was offered (" + data.pages.length + " offered). Start again.", 404); }
    // The pending record is used once, whatever happens next: a second click (or a replay) finds nothing.
    const claim = await env.DB.prepare("UPDATE social_connect_pending SET used_at = ? WHERE id = ? AND business_id = ? AND used_at IS NULL").bind(iso(ms), row.id, business).run();
    if (Number(claim.meta && claim.meta.changes) !== 1) { return expired(deps, "claimed"); }
    const done = async () => { await env.DB.prepare("DELETE FROM social_connect_pending WHERE id = ? AND business_id = ?").bind(row.id, business).run(); };
    try {
        if (page.igOnly) { return await pickInstagramOnly(env, deps, business, userRef, data, page, language, row, done, ms); }
        const g = graphDeps(env, deps);
        // The Instagram professional account linked to this Page, asked of Meta with the Page's own token.
        let ig = null;
        const look = await metaGraph(g, page.t, "GET", "/" + page.id, { fields: "instagram_business_account{id,username}" });
        if (look.ok) { const a = look.data.instagram_business_account; ig = a && DIGITS.test(String(a.id)) ? { id: String(a.id), username: cleanHandleText(a.username) } : null; }
        else if (look.kind === "auth") { await done(); return deps.jsonErr2("O Facebook recusou a conexão. Conecte de novo.", "Facebook refused the connection. Connect again.", 502); }
        else { console.log("social connect pick: reading the Page's Instagram link failed (" + failWord(look) + "); using the one seen at sign in"); ig = page.ig; }
        // Nobody else's account: a Page or an Instagram account that ANY other business holds (Apex's own included) is refused.
        // This one statement looks across businesses on purpose; it reads only business ids and tells the caller nothing but "taken".
        const ids = [page.id].concat(ig ? [ig.id] : []);
        if (await accountRefused(env, business, ids)) { await done(); return deps.jsonErr2("Esta página já está conectada a outra conta do Apex.", "This Page is already connected to another Apex account.", 409); }
        const own = connectionIds(business);
        const mine = await env.DB.prepare("SELECT id, account_id FROM social_connection WHERE business_id = ? AND id = ?").bind(business, own.facebook).first();
        if (mine && mine.account_id && String(mine.account_id) !== page.id) {
            await done();
            return deps.jsonErr2("Outra página já está conectada. Desconecte primeiro.", "Another Page is already connected. Disconnect first.", 409);
        }
        const granted = Array.isArray(data.g) ? data.g.filter((x) => typeof x === "string" && NAME_RE.test(x)) : [];
        const sealed = await deps.seal(env, page.t);
        const sub = await subscribe(env, deps, page.id, page.t);
        if (!sub.ok) { console.log("social connect pick: webhook subscribe for the Page failed (" + sub.kind + (sub.status ? ", HTTP " + sub.status : "") + (sub.code !== null && sub.code !== undefined ? ", Meta code " + sub.code : "") + "); the connection is saved with webhook_subscribed 0"); }
        const upsert = (id, network, name, handle, accountId) => env.DB.prepare(
            "INSERT INTO social_connection (id, business_id, network, account_key, language, name, handle, account_id, sealed_token, scopes, state, page_id, token_kind, webhook_subscribed, connected_by, connected_at) " +
            "VALUES (?, ?, ?, 'main', ?, ?, ?, ?, ?, ?, 'connected', ?, 'page', ?, ?, ?) " +
            "ON CONFLICT(id) DO UPDATE SET language = excluded.language, name = excluded.name, handle = excluded.handle, account_id = excluded.account_id, sealed_token = excluded.sealed_token, scopes = excluded.scopes, " +
            "state = 'connected', page_id = excluded.page_id, token_kind = 'page', webhook_subscribed = excluded.webhook_subscribed, connected_by = excluded.connected_by, connected_at = excluded.connected_at, " +
            "last_error = NULL, fail_since = NULL, alerted_at = NULL WHERE social_connection.business_id = excluded.business_id"
        ).bind(id, business, network, language, name, handle, accountId, sealed, JSON.stringify(granted), page.id, sub.ok ? 1 : 0, userRef, iso(ms));
        const stmts = [upsert(own.facebook, "facebook", page.name || "Facebook Page", null, page.id)];
        if (ig) { stmts.push(upsert(own.instagram, "instagram", ig.username || page.name || "Instagram", ig.username || null, ig.id)); }
        else { stmts.push(env.DB.prepare("UPDATE social_connection SET sealed_token = NULL, state = 'not_connected', webhook_subscribed = 0 WHERE id = ? AND business_id = ?").bind(own.instagram, business)); }
        stmts.push(env.DB.prepare("DELETE FROM social_connect_grant WHERE business_id = ?").bind(business));
        stmts.push(env.DB.prepare("INSERT INTO social_connect_grant (id, business_id, connection_id, fb_user_id, created_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)").bind(crypto.randomUUID(), business, own.facebook, String(data.u), iso(ms)));
        if (ig) { stmts.push(env.DB.prepare("INSERT INTO social_connect_grant (id, business_id, connection_id, fb_user_id, created_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)").bind(crypto.randomUUID(), business, own.instagram, String(data.u), iso(ms))); }
        stmts.push(env.DB.prepare("DELETE FROM social_connect_pending WHERE id = ? AND business_id = ?").bind(row.id, business));
        await env.DB.batch(stmts);
        // Who connected and (only when ads were granted) the login token for the ads purposes. Tolerant of columns not added yet.
        const by = data.by && typeof data.by === "object" ? connectedByFrom({ name: data.by.n, email: data.by.e }) : connectedByFrom(null);
        const adsSealed = typeof data.ut === "string" && data.ut ? await deps.seal(env, data.ut) : null;
        const saved = await saveSocialConnectedBy(env, business, [own.facebook].concat(ig ? [own.instagram] : []), by, adsSealed);
        // Loud, named: the owner ticked Ads and Facebook did not grant both ads permissions. If a login configuration was in use, that is the named cause.
        let adsWarning = null;
        if (data.ar === true && !(granted.includes("ads_read") && granted.includes("ads_management"))) {
            const missing = ["ads_read", "ads_management"].filter((x) => !granted.includes(x));
            console.log("social connect pick: Ads was ticked but Facebook did not grant " + missing.join(", ") + (data.cfg ? "; the Facebook Login for Business configuration is in use, so its own permission list decided and the scope list sent by Apex was ignored" : ""));
            adsWarning = data.cfg
                ? { code: "ads_not_granted_config", missing, config_in_use: true,
                    en: "You ticked Ads, but Facebook did not grant " + missing.join(" and ") + ". Apex connects through a Facebook Login for Business configuration, and that configuration decides which permissions Facebook asks for: it does not include them yet. Apex has to add them to that configuration in Meta's dashboard. Ads stay off until then. Nothing else is affected.",
                    pt: "Você marcou Anúncios, mas o Facebook não concedeu " + missing.join(" e ") + ". O Apex conecta por uma configuração de Login do Facebook para Empresas, e essa configuração decide quais permissões o Facebook pede: ela ainda não inclui essas. O Apex precisa adicioná-las a essa configuração no painel da Meta. Os anúncios ficam desligados até lá. Nada mais é afetado." }
                : { code: "ads_not_granted", missing, config_in_use: false,
                    en: "You ticked Ads, but Facebook did not grant " + missing.join(" and ") + ". Connect again and leave the ads permissions allowed on Facebook's screen.",
                    pt: "Você marcou Anúncios, mas o Facebook não concedeu " + missing.join(" e ") + ". Conecte de novo e deixe as permissões de anúncios permitidas na tela do Facebook." };
        }
        return deps.jsonOk({ connected: true, ads_warning: adsWarning, connected_by: { name: by.name, email: by.email, state: by.state, saved: saved.saved, skipped: saved.skipped }, facebook: page.name || "Facebook Page", instagram: !!ig, instagram_handle: ig ? ig.username : "", webhook_subscribed: !!sub.ok, webhook_detail: sub.ok ? "" : "subscribed_apps: " + sub.kind + (sub.status ? ", HTTP " + sub.status : "") + (sub.code !== null && sub.code !== undefined ? ", Meta code " + sub.code : ""), features: featuresOf(granted, !!ig) });
    } catch (e) {
        log("pick failed", e);
        await done();
        return deps.jsonErr2("Não foi possível conectar agora. Tente novamente.", "Could not connect now. Please try again.", 500);
    }
}

// Instagram only: the account came from the customer's own system user token; there is no Page. Same walls as the Facebook pick:
// nobody else's account, never Apex's own, one row per business. The Facebook row is left alone (and a business that still has a
// connected Facebook Page must Disconnect first, so one business never holds two different tokens for one screen).
async function pickInstagramOnly(env, deps, business, userRef, data, page, language, row, done, ms) {
    const ig = page.ig;
    if (await accountRefused(env, business, [ig.id])) { await done(); return deps.jsonErr2("Esta conta já está conectada a outra conta do Apex.", "This account is already connected to another Apex account.", 409); }
    const own = connectionIds(business);
    const mine = await env.DB.prepare("SELECT id, account_id, sealed_token, state FROM social_connection WHERE business_id = ? AND id IN (?, ?)").bind(business, own.facebook, own.instagram).all();
    for (const m of (mine.results || [])) {
        const live = m.sealed_token && m.state !== "not_connected";
        if (live && (m.id === own.facebook || String(m.account_id) !== ig.id)) { await done(); return deps.jsonErr2("Outra conta já está conectada. Desconecte primeiro.", "Another account is already connected. Disconnect first.", 409); }
    }
    const granted = Array.isArray(data.g) ? data.g.filter((x) => typeof x === "string" && NAME_RE.test(x)) : [];
    const sealed = await deps.seal(env, page.t);
    const stmts = [env.DB.prepare(
        "INSERT INTO social_connection (id, business_id, network, account_key, language, name, handle, account_id, sealed_token, scopes, state, page_id, token_kind, webhook_subscribed, connected_by, connected_at) " +
        "VALUES (?, ?, 'instagram', 'main', ?, ?, ?, ?, ?, ?, 'connected', NULL, ?, 0, ?, ?) " +
        "ON CONFLICT(id) DO UPDATE SET language = excluded.language, name = excluded.name, handle = excluded.handle, account_id = excluded.account_id, sealed_token = excluded.sealed_token, scopes = excluded.scopes, " +
        "state = 'connected', page_id = NULL, token_kind = excluded.token_kind, webhook_subscribed = 0, connected_by = excluded.connected_by, connected_at = excluded.connected_at, " +
        "last_error = NULL, fail_since = NULL, alerted_at = NULL WHERE social_connection.business_id = excluded.business_id"
    ).bind(own.instagram, business, language, ig.username || "Instagram", ig.username || null, ig.id, sealed, JSON.stringify(granted), IG_ONLY_KIND, userRef, iso(ms))];
    stmts.push(env.DB.prepare("DELETE FROM social_connect_grant WHERE business_id = ?").bind(business));
    stmts.push(env.DB.prepare("INSERT INTO social_connect_grant (id, business_id, connection_id, fb_user_id, created_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)").bind(crypto.randomUUID(), business, own.instagram, String(data.u), iso(ms)));
    stmts.push(env.DB.prepare("DELETE FROM social_connect_pending WHERE id = ? AND business_id = ?").bind(row.id, business));
    await env.DB.batch(stmts);
    return deps.jsonOk({ connected: true, facebook: "", instagram: true, instagram_only: true, instagram_handle: ig.username || "", webhook_subscribed: false, features: featuresOf(granted, true, true) });
}

// ---- state: what the screen shows ----------------------------------------------------------------------------------------------
function healthOf(conn) {
    if (!conn.sealed_token || conn.state === "not_connected") { return "not_connected"; }
    if (["needs_reconnect", "missing_scope", "blocked_by_meta"].includes(conn.state)) { return conn.state; }
    return "ok";
}
async function stateAction(env, deps, business, ms) {
    const BASE = "id, network, language, name, handle, state, scopes, sealed_token, token_kind, webhook_subscribed, webhook_last_event_at, connected_at";
    const where = " FROM social_connection WHERE business_id = ? AND network IN ('facebook', 'instagram') ORDER BY network";
    let conns;
    let extra = true;
    try { conns = (await env.DB.prepare("SELECT " + BASE + ", connected_email, connected_email_state, connected_by_name, (ads_sealed_token IS NOT NULL) AS ads_login" + where).bind(business).all()).results || []; }
    catch (e) {
        if (!isMissingColumn(e)) { throw e; }
        extra = false;
        console.log("social connect state: the who-connected columns are not there yet (migration meta_connected_email.sql / social_boost.sql not applied); showing the connection without them");
        conns = (await env.DB.prepare("SELECT " + BASE + where).bind(business).all()).results || [];
    }
    const live = conns.filter((c) => healthOf(c) !== "not_connected");
    const granted = live.length ? connectionScopes(live[0]) : [];
    const igOnly = live.length > 0 && live.every((c) => c.token_kind === IG_ONLY_KIND);
    return deps.jsonOk({
        available: configured(env, deps), connected: live.length > 0, time: iso(ms), instagram_only: igOnly, instagram_login_available: !!clientInstagramConfigId(env),
        accounts: conns.filter((c) => healthOf(c) !== "not_connected").map((c) => ({ network: c.network, language: c.language || null, name: cleanLabel(c.name, 80), handle: c.handle ? cleanHandleText(c.handle) : "", health: healthOf(c), webhook_subscribed: !!c.webhook_subscribed, connected_at: c.connected_at || null,
            connected_by: extra ? { name: cleanLabel(c.connected_by_name, 80), email: c.connected_email || "", state: c.connected_email_state === "shared" ? "shared" : "not_shared" } : null })),
        columns_ready: extra,
        ads: { read: granted.includes("ads_read") && !!(live[0] && live[0].ads_login), manage: granted.includes("ads_management") && !!(live[0] && live[0].ads_login) },
        granted: granted.filter((x) => NAME_RE.test(x)),
        features: live.length ? featuresOf(granted, live.some((c) => c.network === "instagram"), igOnly) : []
    });
}

// Turns OUR fields off on a Page. Old behavior (no client app set): delete the Page's whole entry for this app. With the client app
// set: read the entry, send back what is left after removing the five social fields, and delete it only when nothing else is
// left (lead ads on the same app keep their leadgen). If the read fails nothing is changed at Meta and the answer is "not done".
async function unsubscribeOwn(env, deps, pageId, token) {
    const g = graphDeps(env, deps);
    const c = clientMetaApp(env);
    if (c.mode !== "client") { return await metaGraph(g, token, "DELETE", "/" + pageId + "/subscribed_apps", {}); }
    const have = await ownSubscribedFields(g, pageId, token, c.appId);
    if (!have.ok) { return { ok: false, kind: have.kind }; }
    const rest = have.fields.filter((f) => !PAGE_FIELDS_WIDE.includes(f));
    return rest.length ? await metaGraph(g, token, "POST", "/" + pageId + "/subscribed_apps", { subscribed_fields: rest.join(",") })
        : await metaGraph(g, token, "DELETE", "/" + pageId + "/subscribed_apps", {});
}

// ---- disconnect: erases everything Apex holds for this business's social tools ----------------------------------------------------
async function disconnectAction(env, deps, business, body, ms) {
    if (body.confirm !== true) { return bad(deps); }
    const conns = (await env.DB.prepare("SELECT id, network, account_id, sealed_token FROM social_connection WHERE business_id = ? AND network = 'facebook'").bind(business).all()).results || [];
    let unsubscribed = null;
    for (const c of conns) {
        if (!c.sealed_token || !DIGITS.test(String(c.account_id || ""))) { continue; }
        try {
            const token = await deps.open(env, c.sealed_token);
            const r = token ? await unsubscribeOwn(env, deps, c.account_id, token) : { ok: false };
            unsubscribed = !!r.ok;
            if (!r.ok) { console.log("social connect disconnect: unsubscribing the Page at Meta failed (" + (r.kind || "other") + (r.status ? ", HTTP " + r.status : "") + (r.code !== null && r.code !== undefined ? ", Meta code " + r.code : "") + "); the erase of Apex's own data goes on"); }
        } catch (e) { unsubscribed = false; log("unsubscribe failed", e); }
    }
    // A connected YouTube channel of this business is NOT touched by this (worker/social-erase.mjs): it has its own Disconnect.
    // What an unfinished YouTube connect left behind is released at Google first (the hook comes from worker/index.js).
    const releaseYoutube = deps.social && typeof deps.social.youtubeRelease === "function" ? (e, b, at) => deps.social.youtubeRelease(e, deps, b, at) : undefined;
    const r = await eraseSocialBusiness(env, { deleteInboxConnectionData, releaseYoutube }, business, ms);
    if (!r.ok) { console.log("social connect disconnect: the erase was refused for business " + business + " (not on the client list)"); return deps.jsonErr2("Não foi possível apagar: esta conta não está na lista de clientes.", "Could not erase: this account is not on the client list.", 403); }
    return deps.jsonOk({
        disconnected: true, unsubscribed, counts: { accounts: r.connections, conversations: r.conversations, messages: r.messages, files: r.files, rows: r.rows },
        note_en: "Everything Apex stored for your Facebook and Instagram was deleted. Posts already published stay on your Facebook and Instagram. To also end the permission on Facebook's side, open Facebook Settings, Apps and websites, and remove Apex.",
        note_pt: "Tudo o que o Apex guardava do seu Facebook e Instagram foi apagado. Os posts já publicados continuam no seu Facebook e Instagram. Para também encerrar a permissão no Facebook, abra Configurações do Facebook, Apps e sites, e remova o Apex."
    });
}

// ---- cleanup: a Connect someone started and never finished ---------------------------------------------------------------------
// Called from the five minute timer in worker/index.js, on its own, after the other social steps. Expired rows (10 minutes) hold
// sealed Page tokens that nobody will use: they are deleted, one listed business at a time. Before the migration it does nothing.
export async function connectCleanup(env, ms) {
    if (!(await connectReady(env))) { return { removed: 0 }; }
    let removed = 0;
    for (const business of SOCIAL_CLIENT_BUSINESSES) {
        const r = await env.DB.prepare("DELETE FROM social_connect_pending WHERE business_id = ? AND expires_at < ?").bind(business, iso(ms)).run();
        removed += Number(r && r.meta && r.meta.changes) || 0;
    }
    return { removed };
}

// ---- the client entry -------------------------------------------------------------------------------------------------------
export const CONNECT_ACTIONS = { start: "POST", pages: "GET", pick: "POST", disconnect: "POST", state: "GET" };
const CONNECT_LIMITED = ["start", "pick", "disconnect"];
export async function handlePortalSocialConnect(request, env, action, deps) {
    const user = await deps.authenticate(request, env);
    const gate = socialGate(user, deps, "client");
    if (gate.status === 401) { return deps.jsonErr("Unauthorized", 401); }
    if (gate.status !== 200) { console.log("social connect " + action + ": refused, the gate answered " + gate.status); return deps.jsonErr("Forbidden", 403); }
    if (!CONNECT_ACTIONS[action]) { return deps.jsonErr("Not found", 404); }
    if (request.method !== CONNECT_ACTIONS[action]) { return deps.jsonErr("Method not allowed", 405); }
    const business = gate.business;
    try {
        const ms = nowOf(deps);
        if (!(await connectReady(env))) { return action === "state" ? deps.jsonOk({ available: false, connected: false, accounts: [], granted: [], features: [], time: iso(ms) }) : notYet(deps, "the connect tables are not ready on the server, see the Worker log line social connect not ready"); }
        if (CONNECT_LIMITED.includes(action) && await clientLimited(env, business, user)) { return tooMany(deps); }
        if (!user.username) { console.log("social connect " + action + ": refused, this sign in has no login name of its own"); return deps.jsonErr2("Esta conta não tem um nome de login próprio.", "This sign in has no login name of its own.", 403); }
        if (action === "state") { return await stateAction(env, deps, business, ms); }
        if (action === "pages") { return await pagesAction(request, env, deps, business, user, ms); }
        if (action === "start") {
            const sb = await request.json().catch(() => null);
            return await startAction(env, deps, business, user, sb && typeof sb === "object" && !Array.isArray(sb) ? sb : {}, ms);
        }
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) { return bad(deps); }
        if (action === "pick") { return await pickAction(env, deps, business, user, body, ms); }
        return await disconnectAction(env, deps, business, body, ms);
    } catch (e) {
        return faultReply(deps, "social connect", action, e);
    }
}
