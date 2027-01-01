// Connect YouTube, for a CLIENT business: the owner connects their OWN channel (Google sign in, authorization code flow with
// PKCE, offline access), confirms the channel, and can Disconnect, which takes the permission back at Google and erases
// everything Apex stored for that channel. ONE channel per business.
//
// Walls: the business comes from the session only (socialGate). The refresh token is sealed per business with the existing
// seal, opened only to call Google, sent to Google only in a POST body or an Authorization header, and never reaches a
// browser, a log, an error text, an audit row or an address. The access token is never stored. Apex's own channels can
// never be claimed here (pick refuses a channel any other business holds, and Apex's two channel ids by value).
// Google's answers are DATA: only a channel id of the strict pattern, a cleaned and capped title and handle and the
// permission names are kept; nothing inside them is acted on.
//
// The Google client and the redirect address are the SAME as the staff connect (worker/social-youtube.mjs, YT_REDIRECT):
// one Google project, one verification. A state signed here carries k = "c" and its own key label, so the staff callback
// refuses it and this callback refuses a staff state.
//
// Taking a permission back (revoke) ends the WHOLE grant of that Google account for this app. So a grant nobody finished
// is revoked only when that cannot cut off a connected channel: Google said which channel it is (at least one), no business
// has that channel connected, and the caller's business has no connected channel. Otherwise the tokens are dropped
// unrevoked (Apex then holds nothing), the answer says so (revoked: false) and the screen tells the person how to remove
// Apex at their Google Account. A revoke Google could not be reached for is tried again by the timer.
//
// Who comes back from Google must be who pressed Connect: the callback hands the returning BROWSER a fresh one time code
// (only its hash is kept), and the channel list and the confirmation need that code AND the starter's own login. The id
// inside the signed state opens nothing, so a Google address forwarded to someone else cannot attach their channel.
//
//   deps = { fetch, open, seal, authenticate, bsIsStaff, jsonOk, jsonErr, jsonErr2, now?, social?: { refresh, kitFor } }

import { runStep, reasonOf, failureText } from "./social-youtube-erase.mjs";
import { YT_AUTH_URL, YT_DATA, YT_REDIRECT, youtubeSetUp, ytCall, tokenRequest, revoke, youtubeDisconnect, cleanChannelText, cleanChannelHandle } from "./social-youtube.mjs";
import { socialGate, clientActor, clientLimited, SOCIAL_CLIENT_BUSINESSES, faultReply } from "./social-business.mjs";
import { DAILY_CAP_DEFAULT } from "./social-publish.mjs";

// The three permissions, and nothing else: the minimum Apex really calls for a client channel.
//   youtube.readonly       channels.list, playlistItems.list and videos.list of the channel's own data (the numbers screen)
//   yt-analytics.readonly  YouTube Analytics reports of the channel's own content (the analytics cards)
//   youtube.upload         videos.insert: the narrowest permission that can upload the videos the owner schedules
export const YT_CLIENT_SCOPES = [
    "https://www.googleapis.com/auth/youtube.readonly",
    "https://www.googleapis.com/auth/yt-analytics.readonly",
    "https://www.googleapis.com/auth/youtube.upload"
];
export const YT_CLIENT_FEATURES = [
    { key: "numbers", en: "Channel numbers and videos", pt: "Números e vídeos do canal", scope: YT_CLIENT_SCOPES[0] },
    { key: "analytics", en: "Channel analytics", pt: "Análises do canal", scope: YT_CLIENT_SCOPES[1] },
    { key: "scheduling", en: "Scheduled video uploads", pt: "Envio de vídeos agendados", scope: YT_CLIENT_SCOPES[2] }
];
// Apex's OWN two channels (public channel ids, read from social_connection on 12/31/2026). They can never be claimed
// through a client connect, whatever the table holds at that moment. The table check in pick stays as well.
export const APEX_OWN_CHANNEL_IDS = ["UCBcPOoqW7t_Rn7skFw0UniQ", "UCaKSUu2Xz_aXDnQ5tRr0jIA"];
// The address YouTube's API policies name for taking access back ("the Google security settings page").
export const YT_GOOGLE_ACCESS_URL = "https://security.google.com/settings/security/permissions";
export const YT_CLIENT_PORTAL_URL = "https://apex.resonateai.online/portal.html";
export const YT_CLIENT_TTL_MS = 10 * 60000;
const MAX_PENDING = 5;
const MAX_CHANNELS = 5;
const RETRY_REVOKE_MS = 24 * 3600000;      // an abandoned grant Google could not be told to end yet is tried again for a day
const STATE_LABEL = "apex-youtube-client-state-v1:";

// ---- small helpers -----------------------------------------------------------------------------------------------------
const iso = (ms) => new Date(ms).toISOString();
const nowOf = (deps) => (deps && typeof deps.now === "function" ? deps.now() : Date.now());
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHANNEL_RE = /^UC[A-Za-z0-9_-]{22}$/;
const BUSINESS_RE = /^[A-Za-z0-9_-]{1,50}$/;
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
export { cleanChannelText };
const cleanHandle = cleanChannelHandle;
const log = (what, code) => console.log("youtube client connect " + what + ": " + String(code === undefined || code === null ? "" : code).replace(/[^A-Za-z0-9 _.:-]/g, "").slice(0, 60));
const bad = (deps) => deps.jsonErr2("Dados inválidos.", "Invalid data.", 400);
const notYet = (deps) => deps.jsonErr2("Ainda não disponível.", "Not available yet.", 503, { available: false });
const notSetUp = (deps) => deps.jsonErr2("O YouTube ainda não está configurado no Apex.", "YouTube is not set up in Apex yet.", 409, { available: false });
const tooMany = (deps) => deps.jsonErr2("Muitas tentativas. Espere um pouco.", "Too many tries. Wait a moment.", 429);
const expired = (deps) => deps.jsonErr2("Esta conexão expirou. Comece de novo.", "This connection expired. Start again.", 410);
const connectionId = (business) => business + "-youtube";
export const youtubeClientConnectionId = connectionId;

// ---- ready ----------------------------------------------------------------------------------------------------------------
const READY = new WeakMap();
export async function youtubeClientReady(env) {
    try {
        const hit = READY.get(env.DB);
        if (hit && Date.now() - hit < 60000) { return true; }
        const res = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('social_youtube_pending', 'social_usage_bytes', 'social_youtube_auth', 'social_youtube_revoke', 'sched_account', 'sched_youtube_post')").all();
        if (((res && res.results) || []).length !== 6) { log("not ready", ((res && res.results) || []).length + " of the 6 tables exist"); return false; }
        READY.set(env.DB, Date.now());
        return true;
    } catch (e) { log("readiness check threw", e && e.name); return false; }
}
const configured = (env, deps) => youtubeSetUp(env) && !!deps && typeof deps.seal === "function" && typeof deps.open === "function";

// ---- the signed, single use, 10 minute state --------------------------------------------------------------------------------
// Its own key label (the staff state uses another), so neither callback can read the other's state.
async function stateKey(env) {
    const seed = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(STATE_LABEL + String(env.TOKEN_ENC_KEY || "")));
    return crypto.subtle.importKey("raw", seed, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}
export async function youtubeClientSignState(env, payload) {
    const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
    const mac = await crypto.subtle.sign("HMAC", await stateKey(env), new TextEncoder().encode(body));
    return body + "." + b64url(mac);
}
// The payload, or null: wrong signature, wrong shape, not k = "c", from the future, or older than 10 minutes.
export async function youtubeClientReadState(env, state, ms) {
    try {
        const text = String(state || "");
        if (text.length > 1200) { return null; }
        const parts = text.split(".");
        if (parts.length !== 2 || !parts[0] || !parts[1]) { return null; }
        const want = b64url(await crypto.subtle.sign("HMAC", await stateKey(env), new TextEncoder().encode(parts[0])));
        if (!sameText(want, parts[1])) { return null; }
        const p = JSON.parse(new TextDecoder().decode(unb64url(parts[0])));
        if (!p || typeof p !== "object" || p.k !== "c" || !UUID.test(String(p.p)) || typeof p.b !== "string" || !BUSINESS_RE.test(p.b) || !/^[0-9a-f]{32}$/.test(String(p.u)) || !/^[0-9a-f]{64}$/.test(String(p.n)) || !Number.isInteger(p.t)) { return null; }
        if (p.t > ms + 60000 || p.t + YT_CLIENT_TTL_MS < ms) { return null; }
        return p;
    } catch (e) { return null; }
}
// Does this state SAY it is a client state? Read without trusting it: only used to choose which callback answers.
function looksClient(state) {
    try {
        const parts = String(state || "").split(".");
        if (parts.length !== 2 || parts[0].length > 1000) { return false; }
        const p = JSON.parse(new TextDecoder().decode(unb64url(parts[0])));
        return !!p && typeof p === "object" && p.k === "c";
    } catch (e) { return false; }
}

// ---- pending rows ----------------------------------------------------------------------------------------------------------
const userMark = async (userRef) => (await sha256Hex("user:" + userRef)).slice(0, 32);
const channelKey = async (pendingId, channelId) => (await sha256Hex("channel:" + pendingId + ":" + channelId)).slice(0, 24);
const backHash = (code) => sha256Hex("back:" + code);
// The row of a finished Google visit, found ONLY by the one time return code the callback gave the returning browser
// (its hash is in state_hash), for the same business and the same login that pressed Connect.
async function pendingOf(env, business, userRef, code, ms) {
    if (typeof code !== "string" || !UUID.test(code)) { return null; }
    const row = await env.DB.prepare("SELECT * FROM social_youtube_pending WHERE business_id = ? AND state_hash = ?").bind(business, await backHash(code)).first();
    if (!row || row.user_ref !== userRef || row.used_at || !row.sealed_channels || Date.parse(row.expires_at) <= ms) { return null; }
    return row;
}
async function openChannels(env, deps, row) {
    try {
        const data = JSON.parse(await deps.open(env, row.sealed_channels));
        if (!data || typeof data.refresh !== "string" || !data.refresh || !Array.isArray(data.channels)) { return null; }
        data.channels = data.channels.filter((c) => c && CHANNEL_RE.test(String(c.id)));
        return data;
    } catch (e) { return null; }
}

// ---- taking an unfinished grant back, only when that is safe ------------------------------------------------------------------
// Returns "revoked", "skipped" (not safe, or nothing to revoke) or "failed" (Google could not be reached or refused).
async function safeRevoke(env, deps, business, channelIds, token) {
    // Not knowing whose grant it is (no channel list, or an empty one) is never enough to revoke.
    if (!token || !Array.isArray(channelIds) || !channelIds.length) { return "skipped"; }
    const mine = await env.DB.prepare("SELECT 1 AS x FROM social_connection WHERE business_id = ? AND network = 'youtube' AND sealed_refresh IS NOT NULL LIMIT 1").bind(business).first();
    if (mine) { return "skipped"; }
    const ids = channelIds.filter((id) => CHANNEL_RE.test(String(id)));
    if (!ids.length || ids.some((id) => APEX_OWN_CHANNEL_IDS.includes(id))) { return "skipped"; }
    {
        // CROSS BUSINESS ON PURPOSE (the one such read in this file): is this channel connected to ANY business? It reads only business ids.
        const held = await env.DB.prepare("SELECT business_id FROM social_connection WHERE network = 'youtube' AND sealed_refresh IS NOT NULL AND account_id IN (" + ids.map(() => "?").join(",") + ") LIMIT 1").bind(...ids).first();
        if (held) { return "skipped"; }
    }
    return (await revoke(deps, token)) ? "revoked" : "failed";
}
// Pending rows of ONE business: each is revoked (when safe) and deleted. all: every row; otherwise only expired ones.
// A row Google could not be told about yet stays for the next run, for up to a day after it expired.
async function releasePending(env, deps, business, ms, all) {
    const rows = (await env.DB.prepare("SELECT id, business_id, sealed_channels, expires_at FROM social_youtube_pending WHERE business_id = ? AND (expires_at < ? OR ? = 1) LIMIT 20").bind(business, iso(ms), all ? 1 : 0).all()).results || [];
    let removed = 0, revoked = 0;
    for (const row of rows) {
        let result = "skipped";
        if (row.sealed_channels) {
            const data = await openChannels(env, deps, row);
            if (data) { result = await safeRevoke(env, deps, business, data.channels.map((c) => c.id), data.refresh); }
        }
        if (result === "revoked") { revoked++; }
        if (result === "failed" && ms - Date.parse(row.expires_at) < RETRY_REVOKE_MS) { continue; }
        const r = await env.DB.prepare("DELETE FROM social_youtube_pending WHERE id = ? AND business_id = ?").bind(row.id, business).run();
        removed += Number(r && r.meta && r.meta.changes) || 0;
    }
    return { removed, revoked };
}
// For the Meta erase of a business with NO connected YouTube channel (worker/social-erase.mjs): what is left of an
// unfinished YouTube connect is revoked (when safe) before its rows are deleted there.
export async function youtubeReleaseLeftovers(env, deps, business, ms) {
    if (typeof business !== "string" || !BUSINESS_RE.test(business) || business === "apex") { return { removed: 0, revoked: 0 }; }
    if (!(await youtubeClientReady(env)) || !configured(env, deps)) { return { removed: 0, revoked: 0 }; }
    return await releasePending(env, deps, business, ms, true);
}
// The five minute timer (worker/index.js), with its own catch, after the other social steps. Before the migration it does nothing.
export async function youtubePendingCleanup(env, deps, ms) {
    if (!(await youtubeClientReady(env)) || !configured(env, deps)) { return { removed: 0, revoked: 0 }; }
    const out = { removed: 0, revoked: 0 };
    // Apex's own posts go first: while one is due (or about to be), this waits for a later tick.
    try {
        const busy = await env.DB.prepare("SELECT 1 AS x FROM sched_item WHERE business_id = ? AND ((status IN ('scheduled', 'preparing', 'retry') AND scheduled_for_ms <= ?) OR status = 'publishing') LIMIT 1").bind("apex", ms + 15 * 60000).first();
        if (busy) { return Object.assign(out, { waited: true }); }
    } catch (e) { log("cleanup: the scheduler tables are not readable", e && e.name); }
    for (const business of SOCIAL_CLIENT_BUSINESSES) {
        try { const r = await releasePending(env, deps, business, ms, false); out.removed += r.removed; out.revoked += r.revoked; }
        catch (e) { log("cleanup failed", e && e.name); }
    }
    return out;
}

// ---- start -----------------------------------------------------------------------------------------------------------------
async function startAction(env, deps, business, user, ms) {
    if (!configured(env, deps)) { return notSetUp(deps); }
    const userRef = clientActor(user);
    await releasePending(env, deps, business, ms, false);
    const live = await env.DB.prepare("SELECT COUNT(*) n FROM social_youtube_pending WHERE business_id = ?").bind(business).first();
    if (Number(live && live.n) >= MAX_PENDING) { return tooMany(deps); }
    const id = crypto.randomUUID();
    const nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
    // PKCE: 64 random bytes, base64url (86 characters of the allowed alphabet). Only its SHA-256 goes to Google now.
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(64)));
    const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    await env.DB.prepare("INSERT INTO social_youtube_pending (id, business_id, user_ref, state_hash, verifier_sealed, sealed_channels, expires_at, created_at, used_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL)")
        .bind(id, business, userRef, await sha256Hex(nonce), await deps.seal(env, verifier), iso(ms + YT_CLIENT_TTL_MS), iso(ms)).run();
    // The person is bound by a hash of their login reference: the reference itself never travels in an address.
    const state = await youtubeClientSignState(env, { k: "c", p: id, b: business, u: await userMark(userRef), n: nonce, t: ms });
    const q = new URLSearchParams({
        client_id: env.YOUTUBE_CLIENT_ID, redirect_uri: YT_REDIRECT, response_type: "code", scope: YT_CLIENT_SCOPES.join(" "),
        access_type: "offline", prompt: "consent select_account", include_granted_scopes: "false", state: state,
        code_challenge: challenge, code_challenge_method: "S256"
    });
    return deps.jsonOk({ url: YT_AUTH_URL + "?" + q.toString() });
}

// ---- the callback: Google sends the browser here with NO Apex session. Only the signed state is trusted. -------------------------
const PLAIN_WHY = {
    not_ready: ["the connect tables or the Google settings are not ready on the server", "as tabelas ou as configurações do Google não estão prontas no servidor"],
    used: ["this connection was already used, expired or not found", "esta conexão já foi usada, expirou ou não foi encontrada"],
    claim_lost: ["another request was already handling this connection", "outra requisição já estava tratando esta conexão"],
    internal: ["an internal error happened after Google returned (see the Worker log line \"youtube client connect callback failed\")", "ocorreu um erro interno depois do retorno do Google (veja a linha \"youtube client connect callback failed\" no log do Worker)"]
};
function plainPage(status, why) {
    const w = PLAIN_WHY[why] || null;
    if (why) { log("callback refused", "status " + (status || 400) + " reason " + String(why).replace(/[^a-z_]/g, "")); }
    const html = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"robots\" content=\"noindex\"><title>Apex</title></head><body>" +
        "<p>This link is not valid or has expired. Go back to Apex and press Connect YouTube again.</p>" + (w ? "<p>Reason: " + w[0] + ".</p>" : "") +
        "<p>Este link n&atilde;o &eacute; v&aacute;lido ou expirou. Volte ao Apex e toque em Conectar o YouTube de novo.</p>" + (w ? "<p>Motivo: " + w[1] + ".</p>" : "") + "</body></html>";
    return new Response(html, { status: status || 400, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'" } });
}
const backToPortal = (word) => new Response(null, { status: 302, headers: { "Location": YT_CLIENT_PORTAL_URL + "?social_youtube=" + encodeURIComponent(word), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });

// Answers a Response when this visit belongs to the client connect (or carries no usable state at all), and null when the
// state is a staff one: worker/index.js then hands the visit to the staff callback, unchanged.
const ytWord = (step, code) => ("failed-" + step + (code === undefined || code === null || code === "" ? "" : "-" + code)).replace(/[^A-Za-z0-9-]/g, "").slice(0, 40);
export async function youtubeClientCallback(request, env, deps) {
    let spent = false;
    try {
        const ms = nowOf(deps);
        const q = new URL(request.url).searchParams;
        const raw = q.get("state");
        // the signature first: a stranger's hit costs no database read
        const st = youtubeSetUp(env) ? await youtubeClientReadState(env, raw, ms) : null;
        if (!st) {
            if (!raw || looksClient(raw)) { log("callback refused", "status 400 reason state missing, forged or too old"); return plainPage(400); }   // no state, or a client state that is forged or too old
            return null;                                              // anything else is the staff callback's to judge
        }
        if (!configured(env, deps) || !(await youtubeClientReady(env))) { return plainPage(503, "not_ready"); }
        const row = await env.DB.prepare("SELECT * FROM social_youtube_pending WHERE id = ? AND business_id = ?").bind(st.p, st.b).first();
        if (!row || !sameText(await userMark(row.user_ref), st.u) || row.used_at || row.sealed_channels || Date.parse(row.expires_at) <= ms || !sameText(row.state_hash, await sha256Hex(st.n))) { return plainPage(400, "used"); }
        // single use: the state is spent here, before anything is asked of Google
        const claim = await env.DB.prepare("UPDATE social_youtube_pending SET state_hash = 'spent' WHERE id = ? AND business_id = ? AND state_hash = ? AND used_at IS NULL AND sealed_channels IS NULL").bind(row.id, row.business_id, row.state_hash).run();
        if (Number(claim.meta && claim.meta.changes) !== 1) { return plainPage(400, "claim_lost"); }
        spent = true;
        const drop = async () => { await env.DB.prepare("DELETE FROM social_youtube_pending WHERE id = ? AND business_id = ?").bind(row.id, row.business_id).run(); };
        const code = q.get("code");
        if (q.get("error")) { log("Google returned an error instead of a code", q.get("error")); await drop(); return backToPortal(q.get("error") === "access_denied" ? "denied" : ytWord("google", q.get("error"))); }
        if (!code || code.length > 2000) { log("Google returned no usable code", code ? "too long" : "missing"); await drop(); return backToPortal(ytWord("nocode")); }
        let verifier = "";
        try { verifier = await deps.open(env, row.verifier_sealed); } catch (e) { verifier = ""; }
        if (!verifier) { log("the stored sign in check value could not be opened", "empty"); await drop(); return backToPortal(ytWord("verifier")); }
        // The code, the verifier and the client secret travel in the POST body only (tokenRequest), never in an address.
        const t = await tokenRequest(env, deps, { grant_type: "authorization_code", code: code, redirect_uri: YT_REDIRECT, code_verifier: verifier });
        if (!t.ok) { log("code exchange refused", t.code); await drop(); return backToPortal(ytWord("token", String(t.code).replace(/^google /, "").replace(/^http /, "") )); }
        const access = String(t.data.access_token || ""), refresh = typeof t.data.refresh_token === "string" ? t.data.refresh_token : "";
        const granted = String(t.data.scope || "").split(/\s+/).filter(Boolean);
        const complete = YT_CLIENT_SCOPES.every((s) => granted.indexOf(s) !== -1);
        // Which channel is this? Asked before anything is kept (it needs the first permission; without it Google refuses).
        let channels = null, channelFail = null;
        if (granted.indexOf(YT_CLIENT_SCOPES[0]) !== -1) {
            const r = await ytCall(deps, access, YT_DATA + "/channels?part=id,snippet&mine=true&maxResults=" + MAX_CHANNELS);
            if (r.ok) {
                channels = (Array.isArray(r.data.items) ? r.data.items : []).filter((c) => c && CHANNEL_RE.test(String(c.id))).slice(0, MAX_CHANNELS).map((c) => {
                    const s = c.snippet || {};
                    return { id: String(c.id), title: cleanChannelText(s.title, 80), handle: cleanHandle(s.customUrl) };
                });
            } else { log("could not read the channel", r.code); channelFail = r.code; }
            if (r.ok) { log("channels returned", String((channels || []).length)); }
        }
        const ids = channels ? channels.map((c) => c.id) : null;
        // Nothing is kept when a permission was unticked, when Google gave no refresh token, or when there is no channel.
        if (!complete || !refresh || !channels || !channels.length) {
            await safeRevoke(env, deps, row.business_id, ids, refresh || access);
            await drop();
            log("nothing kept", "channels " + (channels ? channels.length : "not read") + ", all permissions " + complete + ", refresh token " + (refresh ? "present" : "missing"));
            return backToPortal(!complete ? "scopes" : (channels && !channels.length) ? "nochannel" : !channels ? ytWord("channel", channelFail === null ? "noscope" : String(channelFail).replace(/^google /, "")) : ytWord("norefresh"));
        }
        // The access token is not kept. The refresh token waits sealed, for 10 minutes, for the person to confirm the channel.
        // The returning browser gets a fresh one time code; only its hash is kept. Nothing else opens this row.
        try {
            const back = crypto.randomUUID();
            const sealed = await deps.seal(env, JSON.stringify({ refresh: refresh, scopes: YT_CLIENT_SCOPES.filter((s) => granted.indexOf(s) !== -1), channels: channels }));
            const kept = await env.DB.prepare("UPDATE social_youtube_pending SET sealed_channels = ?, state_hash = ? WHERE id = ? AND business_id = ?").bind(sealed, await backHash(back), row.id, row.business_id).run();
            if (Number(kept.meta && kept.meta.changes) !== 1) { throw new Error("not kept"); }
            return backToPortal(back);
        } catch (e) {
            // The token could not be kept: it is taken back (when safe) instead of being dropped silently.
            log("could not keep the sign in", e && e.name);
            await safeRevoke(env, deps, row.business_id, ids, refresh);
            await drop();
            return backToPortal(ytWord("keep"));
        }
    } catch (e) {
        log("callback failed", (e && e.name) + " " + String((e && e.message) || "").slice(0, 80));
        return spent ? backToPortal(ytWord("internal")) : plainPage(500, "internal");
    }
}

// ---- channels: the channel the person may confirm (title and an opaque key only) ---------------------------------------------
async function channelsAction(request, env, deps, business, user, ms) {
    const row = await pendingOf(env, business, clientActor(user), new URL(request.url).searchParams.get("pending"), ms);
    if (!row) { return expired(deps); }
    const data = await openChannels(env, deps, row);
    if (!data) { return expired(deps); }
    const out = [];
    for (const c of data.channels) { out.push({ key: await channelKey(row.id, c.id), title: c.title || "YouTube", handle: c.handle || "" }); }
    return deps.jsonOk({ channels: out });
}

// ---- pick (confirm the channel), or cancel -----------------------------------------------------------------------------------
function healthOf(conn) {
    if (!conn || !conn.sealed_refresh || conn.state === "not_connected") { return "not_connected"; }
    if (conn.state === "needs_reconnect") { return "needs_reconnect"; }
    const have = String(conn.scopes || "").split(/[\s,]+/);
    if (!YT_CLIENT_SCOPES.every((s) => have.indexOf(s) !== -1)) { return "needs_reconnect"; }
    return "ok";
}
async function pickAction(env, deps, business, user, body, ms) {
    if (!configured(env, deps)) { return notSetUp(deps); }
    const cancel = body.cancel === true;
    if (!cancel && (typeof body.channel !== "string" || !/^[0-9a-f]{24}$/.test(body.channel))) { return bad(deps); }
    const language = body.language === undefined ? "en" : body.language;
    if (!["en", "pt"].includes(language)) { return bad(deps); }
    const userRef = clientActor(user);
    const row = await pendingOf(env, business, userRef, body.pending, ms);
    if (!row) { return expired(deps); }
    const data = await openChannels(env, deps, row);
    if (!data) { return expired(deps); }
    let channel = null;
    if (!cancel) {
        for (const c of data.channels) { if (await channelKey(row.id, c.id) === body.channel) { channel = c; break; } }
        if (!channel) { return deps.jsonErr("Not found", 404); }
    }
    // The pending record is used once, whatever happens next: a second click (or a replay) finds nothing.
    const claim = await env.DB.prepare("UPDATE social_youtube_pending SET used_at = ? WHERE id = ? AND business_id = ? AND used_at IS NULL").bind(iso(ms), row.id, business).run();
    if (Number(claim.meta && claim.meta.changes) !== 1) { return expired(deps); }
    const drop = async () => { await env.DB.prepare("DELETE FROM social_youtube_pending WHERE id = ? AND business_id = ?").bind(row.id, business).run(); };
    // Hands the grant back (when safe). A revoke Google could not be reached for keeps the row: the timer tries again.
    const giveBack = async () => { const r = await safeRevoke(env, deps, business, data.channels.map((c) => c.id), data.refresh); if (r !== "failed") { await drop(); } return r; };
    // A refusal says whether the permission was taken back at Google; when it was not, the screen shows where to remove Apex.
    const refuse = (pt, en, status, r) => deps.jsonErr2(pt, en, status, { revoked: r === "revoked", google_access_url: YT_GOOGLE_ACCESS_URL });
    try {
        if (cancel) { const r = await giveBack(); return deps.jsonOk({ canceled: true, revoked: r === "revoked", google_access_url: YT_GOOGLE_ACCESS_URL }); }
        // Nobody else's channel: one that ANY other business holds (Apex's own included) is refused, and Apex's two by value.
        // This one statement looks across businesses on purpose; it reads only business ids and tells the caller nothing but "taken".
        const taken = await env.DB.prepare("SELECT business_id FROM social_connection WHERE business_id <> ? AND network = 'youtube' AND account_id = ? LIMIT 1").bind(business, channel.id).first();
        if (taken || APEX_OWN_CHANNEL_IDS.includes(channel.id)) {
            return refuse("Este canal já está conectado a outra conta do Apex.", "This channel is already connected to another Apex account.", 409, await giveBack());
        }
        const id = connectionId(business);
        const mine = await env.DB.prepare("SELECT id, account_id, sealed_refresh FROM social_connection WHERE business_id = ? AND network = 'youtube'").bind(business).first();
        if (mine && (mine.id !== id || (mine.sealed_refresh && String(mine.account_id || "") !== channel.id))) {
            return refuse("Outro canal já está conectado. Desconecte primeiro.", "Another channel is already connected. Disconnect first.", 409, await giveBack());
        }
        const scopes = YT_CLIENT_SCOPES.filter((s) => Array.isArray(data.scopes) && data.scopes.indexOf(s) !== -1);
        if (scopes.length !== YT_CLIENT_SCOPES.length) { return refuse("Faltou uma permissão. Conecte de novo e aceite todas.", "A permission is missing. Connect again and accept them all.", 409, await giveBack()); }
        const at = iso(ms);
        const sealed = await deps.seal(env, data.refresh);
        await env.DB.batch([
            env.DB.prepare(
                "INSERT INTO social_connection (id, business_id, network, account_key, language, name, handle, account_id, sealed_refresh, scopes, state, connected_by, connected_at, last_attempt_at) " +
                "VALUES (?, ?, 'youtube', 'main', ?, ?, ?, ?, ?, ?, 'connected', ?, ?, ?) " +
                "ON CONFLICT(id) DO UPDATE SET language = excluded.language, name = excluded.name, handle = excluded.handle, account_id = excluded.account_id, sealed_refresh = excluded.sealed_refresh, " +
                "scopes = excluded.scopes, state = 'connected', connected_by = excluded.connected_by, connected_at = excluded.connected_at, last_error = NULL, fail_since = NULL, alerted_at = NULL, last_manual_at = NULL " +
                "WHERE social_connection.business_id = excluded.business_id"
            ).bind(id, business, language, channel.title || "YouTube", channel.handle || null, channel.id, sealed, scopes.join(" "), userRef, at, at),
            env.DB.prepare("INSERT INTO social_youtube_auth (connection_id, business_id, connected_at, connected_by, auth_checked_at, tried_at, refused_since) " +
                "VALUES (?, ?, ?, ?, ?, ?, NULL) ON CONFLICT(connection_id) DO UPDATE SET connected_at = excluded.connected_at, connected_by = excluded.connected_by, " +
                "auth_checked_at = excluded.auth_checked_at, tried_at = excluded.tried_at, refused_since = NULL WHERE social_youtube_auth.business_id = excluded.business_id")
                .bind(id, business, at, userRef, at, at),
            // "Posting is on": the person just granted the upload permission on Google's screen. Every post still needs this same
            // person's approval, and the box can be switched off on the calendar.
            env.DB.prepare("INSERT INTO sched_account (connection_id, business_id, posting_enabled, daily_cap, updated_by, updated_at) VALUES (?, ?, 1, ?, ?, ?) " +
                "ON CONFLICT (connection_id) DO UPDATE SET posting_enabled = 1, updated_by = excluded.updated_by, updated_at = excluded.updated_at WHERE sched_account.business_id = excluded.business_id")
                .bind(id, business, DAILY_CAP_DEFAULT, userRef, at),
            env.DB.prepare("DELETE FROM social_job WHERE business_id = ? AND connection_id = ?").bind(business, id),
            // A revoke still waiting from an earlier Disconnect would now cut off this new sign in.
            env.DB.prepare("DELETE FROM social_youtube_revoke WHERE business_id = ?").bind(business),
            env.DB.prepare("DELETE FROM social_youtube_pending WHERE id = ? AND business_id = ?").bind(row.id, business)
        ]);
        const saved = await env.DB.prepare("SELECT business_id FROM social_connection WHERE id = ? AND business_id = ?").bind(id, business).first();
        if (!saved) { return refuse("Não foi possível conectar agora. Tente novamente.", "Could not connect now. Please try again.", 500, await giveBack()); }
        // Show numbers at once. A fault here does not undo the connection.
        if (deps.social && typeof deps.social.refresh === "function") {
            try { await deps.social.refresh(env, business, id, ms, deps); } catch (e) { log("first read failed", e && e.name); }
        }
        return deps.jsonOk({ connected: true, channel: channel.title || "YouTube", handle: channel.handle || "", posting_enabled: true, features: YT_CLIENT_FEATURES.map((f) => ({ key: f.key, en: f.en, pt: f.pt, on: true })) });
    } catch (e) {
        // The row is NOT dropped here: it holds the sealed sign in, and the timer revokes it at Google before deleting it.
        log("pick failed", e && e.name);
        return refuse("Não foi possível conectar agora. Tente novamente.", "Could not connect now. Please try again.", 500, "pending");
    }
}

// ---- state: what the screen shows ----------------------------------------------------------------------------------------------
async function stateAction(env, deps, business, ms) {
    const conn = await env.DB.prepare("SELECT id, language, name, handle, state, scopes, sealed_refresh, connected_at, last_success_at FROM social_connection WHERE business_id = ? AND network = 'youtube'").bind(business).first();
    const health = healthOf(conn);
    const linked = health !== "not_connected";
    let posting = false;
    if (linked) {
        const a = await env.DB.prepare("SELECT posting_enabled FROM sched_account WHERE connection_id = ? AND business_id = ?").bind(conn.id, business).first();
        posting = !!(a && a.posting_enabled);
    }
    const have = linked ? String(conn.scopes || "").split(/[\s,]+/) : [];
    return deps.jsonOk({
        available: configured(env, deps), connected: linked, time: iso(ms),
        channel: linked ? { id: conn.id, name: cleanChannelText(conn.name, 80), handle: conn.handle ? cleanHandle(conn.handle) : "", language: conn.language || "en", health: health, connected_at: conn.connected_at || null, updated_at: conn.last_success_at || null } : null,
        posting_enabled: posting,
        features: linked ? YT_CLIENT_FEATURES.map((f) => ({ key: f.key, en: f.en, pt: f.pt, on: health === "ok" && have.indexOf(f.scope) !== -1 })) : []
    });
}

// ---- disconnect and deletion: ONE function, for the Disconnect button and for the deletion on request route ----------------------
const MINI_KIT = { written: (res) => Number(res && res.meta && res.meta.changes) || 0, addUsage: async () => {} };
const countOf = async (stmt) => Number(((await stmt.first()) || {}).n) || 0;
// Everything Apex holds of this business's YouTube: the permission is taken back at Google (kept for a retry when Google
// cannot be reached), then the numbers, reports, jobs, sign in rows, video list, scheduled YouTube items with their
// settings and log rows, the posting switch, the uploaded video files no other post uses, and the connection row itself.
// Videos already published stay on the owner's channel: Apex deletes only what Apex stores. Facebook and Instagram
// data of the same business is not touched. Apex's own business is never erased here, whatever the caller says.
// The erase stopped at a step: the answer says which (the steps ride along), and pressing Disconnect again continues.
function stopOut(out, row) { out.failed = row.step; out.failure = failureText(out.steps, out.revoked); return out; }
export async function eraseYoutubeBusiness(env, deps, business, ms) {
    if (typeof business !== "string" || !BUSINESS_RE.test(business) || business === "apex") { return { ok: false, refused: true }; }
    const kit = deps && deps.social && typeof deps.social.kitFor === "function" ? deps.social.kitFor(business) : MINI_KIT;
    const out = { ok: true, channels: 0, revoked: true, videos: 0, numbers: 0, reports: 0, scheduled: 0, files: 0, steps: [] };
    const conns = (await env.DB.prepare("SELECT id, business_id, sealed_refresh FROM social_connection WHERE business_id = ? AND network = 'youtube'").bind(business).all()).results || [];
    out.channels = conns.filter((c) => !!c.sealed_refresh).length;
    const own = "social-media/" + business + "/";
    for (const conn of conns) {
        out.videos += await countOf(env.DB.prepare("SELECT COUNT(*) n FROM social_post WHERE business_id = ? AND connection_id = ?").bind(business, conn.id));
        out.numbers += await countOf(env.DB.prepare("SELECT COUNT(*) n FROM social_metric_daily WHERE business_id = ? AND connection_id = ?").bind(business, conn.id));
        out.reports += await countOf(env.DB.prepare("SELECT COUNT(*) n FROM social_youtube_report WHERE business_id = ? AND connection_id = ?").bind(business, conn.id));
        // ONE function for the revoke, the scheduled videos with their files, and the saved numbers, name, handle and id: the same call as the
        // staff button (worker/social-youtube.mjs and social-youtube-erase.mjs). The sign in is removed last, so a failed step can be tried again.
        const d = await youtubeDisconnect(env, deps, kit, business, conn.id, ms, { scheduled: true });
        out.steps = out.steps.concat(d.steps || []);
        if (d.status !== 200) { out.failed = d.failed || "disconnect"; out.failure = { pt: d.pt, en: d.en }; return out; }
        if (d.revoked === false) { out.revoked = false; }
        out.scheduled += d.counts.scheduled; out.files += d.counts.files;
        const rowGone = await runStep(out.steps, "delete_connection_row", "D1 delete of the posting switch and of the channel's row", async () => {
            const done = await env.DB.batch([
                env.DB.prepare("DELETE FROM sched_account WHERE business_id = ? AND connection_id = ?").bind(business, conn.id),
                env.DB.prepare("DELETE FROM social_connection WHERE id = ? AND business_id = ? AND network = 'youtube'").bind(conn.id, business)
            ]);
            return { count: done.reduce((a, r) => a + MINI_KIT.written(r), 0) };
        });
        if (!rowGone.ok) { return stopOut(out, rowGone); }
    }
    // An uploaded VIDEO that no remaining post of this business uses goes too, also one that was never put in a post
    // (the confirmation says so). Pictures and an upload still in progress are left alone.
    if (conns.length) {
        let kept = 0, firstWhy = "", removed = 0;
        const swept = await runStep(out.steps, "delete_unused_videos", "D1 select, R2 delete and D1 delete of uploaded videos no post uses", async () => {
            const videos = (await env.DB.prepare("SELECT id, r2_key FROM social_media WHERE business_id = ? AND kind = 'video' AND check_state = 'ok' LIMIT 500").bind(business).all()).results || [];
            if (videos.length >= 500) { kept++; firstWhy = "500 videos were looked at and more may remain"; }
            for (const v of videos) {
                try {
                    const used = await env.DB.prepare("SELECT id FROM sched_item WHERE business_id = ? AND media_ids LIKE ? LIMIT 1").bind(business, '%"' + v.id + '"%').first();
                    if (used) { continue; }
                    if (String(v.r2_key || "").indexOf(own) !== 0) { throw new Error("a file key is outside this business's folder"); }
                    if (!env.ASSETS || typeof env.ASSETS.delete !== "function") { throw new Error("the file storage is not connected"); }
                    await env.ASSETS.delete(v.r2_key);
                    await env.DB.prepare("DELETE FROM social_media WHERE id = ? AND business_id = ?").bind(v.id, business).run();
                    removed++;
                } catch (e) { kept++; if (!firstWhy) { firstWhy = reasonOf(e); } }
            }
            if (kept) { throw new Error(kept + " video file(s) not deleted (" + removed + " deleted), first reason: " + firstWhy); }
            return { count: removed };
        });
        out.files += removed;
        if (!swept.ok) { return stopOut(out, swept); }
    }
    // A connect in progress goes too (revoked when safe; one Google could not be told about yet is left to the timer).
    if (await youtubeClientReady(env)) {
        const rel = await runStep(out.steps, "release_pending_connect", "revoke at Google and D1 delete of a connect still in progress", async () => { const r = await releasePending(env, deps, business, ms, true); return { count: r.removed }; });
        if (!rel.ok) { return stopOut(out, rel); }
    }
    return out;
}
// Two notes: "taken back at Google" is said ONLY when Google confirmed it.
export const YT_DISCONNECT_NOTE = {
    en: "Apex took back its permission at Google and deleted everything it stored for your YouTube channel. Videos already published stay on your channel. You can also check or remove Apex's access yourself on the Google security settings page: " + YT_GOOGLE_ACCESS_URL,
    pt: "O Apex retirou a permissão no Google e apagou tudo o que guardava do seu canal do YouTube. Os vídeos já publicados continuam no seu canal. Você também pode conferir ou remover o acesso do Apex na página de configurações de segurança do Google: " + YT_GOOGLE_ACCESS_URL
};
export const YT_DISCONNECT_NOTE_PENDING = {
    en: "Apex deleted everything it stored for your YouTube channel. Videos already published stay on your channel. Google has not confirmed yet that Apex's permission was taken back: Apex will keep trying for 7 days. You can remove Apex's access yourself now on the Google security settings page: " + YT_GOOGLE_ACCESS_URL,
    pt: "O Apex apagou tudo o que guardava do seu canal do YouTube. Os vídeos já publicados continuam no seu canal. O Google ainda não confirmou a retirada da permissão do Apex: o Apex vai continuar tentando por 7 dias. Você pode remover o acesso do Apex agora na página de configurações de segurança do Google: " + YT_GOOGLE_ACCESS_URL
};
async function disconnectAction(env, deps, business, body, ms) {
    if (body.confirm !== true) { return bad(deps); }
    const r = await eraseYoutubeBusiness(env, deps, business, ms);
    if (!r.ok) { return deps.jsonErr("Forbidden", 403); }
    // A step failed: say which call and what came back, with every step, so the person is never told "done" or given a blank error.
    if (r.failed) { return deps.jsonErr2(r.failure.pt, r.failure.en, 500, { failed: r.failed, revoked: r.revoked, steps: r.steps }); }
    return deps.jsonOk({
        steps: r.steps,
        disconnected: true, revoked: r.revoked,
        counts: { channels: r.channels, videos: r.videos, numbers: r.numbers, reports: r.reports, scheduled: r.scheduled, files: r.files },
        note_en: (r.revoked ? YT_DISCONNECT_NOTE : YT_DISCONNECT_NOTE_PENDING).en, note_pt: (r.revoked ? YT_DISCONNECT_NOTE : YT_DISCONNECT_NOTE_PENDING).pt,
        google_access_url: YT_GOOGLE_ACCESS_URL
    });
}

// ---- the client entry -------------------------------------------------------------------------------------------------------
export const YT_CLIENT_ACTIONS = { start: "POST", channels: "GET", pick: "POST", disconnect: "POST", state: "GET" };
const LIMITED = ["start", "pick", "disconnect"];
export async function handlePortalSocialYoutube(request, env, action, deps) {
    const user = await deps.authenticate(request, env);
    const gate = socialGate(user, deps, "client");
    if (gate.status === 401) { return deps.jsonErr("Unauthorized", 401); }
    if (gate.status !== 200) { return deps.jsonErr("Forbidden", 403); }
    if (!YT_CLIENT_ACTIONS[action]) { return deps.jsonErr("Not found", 404); }
    if (request.method !== YT_CLIENT_ACTIONS[action]) { return deps.jsonErr("Method not allowed", 405); }
    const business = gate.business;
    try {
        const ms = nowOf(deps);
        if (!(await youtubeClientReady(env))) { return action === "state" ? deps.jsonOk({ available: false, connected: false, channel: null, posting_enabled: false, features: [], time: iso(ms) }) : notYet(deps); }
        if (LIMITED.includes(action) && await clientLimited(env, business, user)) { return tooMany(deps); }
        if (!user.username) { return deps.jsonErr("Forbidden", 403); }
        if (action === "state") { return await stateAction(env, deps, business, ms); }
        if (action === "channels") { return await channelsAction(request, env, deps, business, user, ms); }
        if (action === "start") { return await startAction(env, deps, business, user, ms); }
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) { return bad(deps); }
        if (action === "pick") { return await pickAction(env, deps, business, user, body, ms); }
        return await disconnectAction(env, deps, business, body, ms);
    } catch (e) {
        return faultReply(deps, "social youtube connect", action, e);
    }
}
