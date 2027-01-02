// The CLIENT side of the social tools: every /api/portal/social/* route, in one place. Each one calls the SAME
// implementation as the staff route (never a copy), with the business taken from the client's own session (socialGate).
// A route that is not in PORTAL_SOCIAL_ROUTES does not exist for a client: 404. worker/index.js holds one line that
// calls portalSocialRoute, and one line in the client allowlist that calls portalSocialKnown.
//
// NOT here on purpose (no client route): assign, hand off and staff notes, block, setup, delete by person, saved replies,
// collab, hand entered numbers and notes, website visit counts, the STAFF YouTube routes, sending files in DMs, ice breakers,
// the typing indicator, the persistent menu, the comments on/off switch, quick replies, duplicate and mark as posted.
//
//   deps = { fetch, open, seal, notify, push, authenticate, bsIsStaff, jsonOk, jsonErr, jsonErr2, actorName, cors?, now?, linkSecret?,
//            social: { inbox, comments, posts, connect, connectReady, cards, refresh, youtube, kitFor, youtubeRelease } }
// social.youtube is the client YouTube connect (handlePortalSocialYoutube, worker/social-youtube-connect.mjs): a client
// connects its OWN channel there. The staff YouTube routes (/api/bs/social/youtube/...) have no client twin.
// deps.social holds the client entries of the other social modules (handlePortalSocialInbox, handlePortalSocialComments,
// handlePortalSocialPosts, handlePortalSocialConnect, connectReady, socialCards, socialRefresh): passed in, so this file
// imports only the business rules and stays a plain table of routes.

import { socialGate, clientLimited, faultReply } from "./social-business.mjs";

const BASE = "/api/portal/social";
// [method, path under /api/portal/social, which handler, the action]. Exact matches only.
export const PORTAL_SOCIAL_ROUTES = [
    ["GET", "", "stats", "cards"],
    ["POST", "/refresh", "stats", "refresh"],
    ["GET", "/inbox", "inbox", "list"],
    ["POST", "/inbox/open", "inbox", "open"],
    ["POST", "/inbox/reply", "inbox", "reply"],
    ["POST", "/inbox/retry", "inbox", "retry"],
    ["GET", "/inbox/comments", "comments", "comments-list"],
    ["POST", "/inbox/comments/open", "comments", "comment-open"],
    ["POST", "/inbox/comments/reply", "comments", "comment-reply"],
    ["POST", "/inbox/comments/hide", "comments", "comment-hide"],
    ["POST", "/inbox/comments/delete", "comments", "comment-delete"],
    ["POST", "/inbox/comments/private", "comments", "comment-private"],
    ["GET", "/inbox/mentions", "comments", "mentions-list"],
    ["POST", "/inbox/mentions/status", "comments", "mention-status"],
    ["GET", "/posts", "posts", "list"],
    ["POST", "/posts", "posts", "create"],
    ["POST", "/posts/update", "posts", "update"],
    ["POST", "/posts/schedule", "posts", "schedule"],
    ["POST", "/posts/cancel", "posts", "cancel"],
    ["POST", "/posts/retry-now", "posts", "retry-now"],
    ["POST", "/posts/account", "posts", "account"],
    ["POST", "/posts/rhythm", "posts", "rhythm"],
    ["POST", "/posts/focus", "posts", "focus"],
    ["GET", "/boost/options", "posts", "boost-options"],
    ["POST", "/boost/preview", "posts", "boost-preview"],
    ["POST", "/boost/create", "posts", "boost-create"],
    ["POST", "/media/start", "posts", "media-start"],
    ["POST", "/media/part", "posts", "media-part"],
    ["POST", "/media/finish", "posts", "media-finish"],
    ["POST", "/media/remove", "posts", "media-remove"],
    ["POST", "/connect/start", "connect", "start"],
    ["GET", "/connect/pages", "connect", "pages"],
    ["POST", "/connect/pick", "connect", "pick"],
    ["POST", "/connect/disconnect", "connect", "disconnect"],
    ["GET", "/connect/state", "connect", "state"],
    ["POST", "/youtube/start", "youtube", "start"],
    ["GET", "/youtube/channels", "youtube", "channels"],
    ["POST", "/youtube/pick", "youtube", "pick"],
    ["POST", "/youtube/disconnect", "youtube", "disconnect"],
    ["GET", "/youtube/state", "youtube", "state"]
];
const MEDIA_FILE_RE = /^\/api\/portal\/social\/posts\/media\/([A-Za-z0-9_-]{1,64})$/;

function find(path, method) {
    if (path.indexOf(BASE) !== 0) { return null; }
    const rest = path.slice(BASE.length);
    const hit = PORTAL_SOCIAL_ROUTES.find((r) => r[0] === method && r[1] === rest);
    if (hit) { return { kind: hit[2], action: hit[3], extra: null }; }
    const m = MEDIA_FILE_RE.exec(path);
    if (m && method === "GET") { return { kind: "posts", action: "media-file", extra: { id: m[1] } }; }
    return null;
}
// For the client allowlist in worker/index.js: true only for a route that exists here.
export function portalSocialKnown(path, method) { return !!find(String(path || ""), String(method || "")); }

// The numbers screen for a client: the same cards and the same Refresh as staff, for the client's own connections only.
// Staff-only parts are left out of the answer: notes, hand entered numbers and Apex's own website visits never go to a client.
async function portalStats(request, env, action, deps) {
    const user = await deps.authenticate(request, env);
    const gate = socialGate(user, deps, "client");
    if (gate.status === 401) { return deps.jsonErr("Unauthorized", 401); }
    if (gate.status !== 200) { return deps.jsonErr("Forbidden", 403); }
    const business = gate.business;
    try {
        const ms = typeof deps.now === "function" ? deps.now() : Date.now();
        if (action === "cards") {
            const out = await deps.social.cards(env, business, ms);
            out.visits = null;
            // The client's OWN YouTube channel is a card only while it is connected (its numbers, its videos and YouTube's own reports).
            out.channels = (out.channels || []).filter((c) => c.network === "facebook" || c.network === "instagram" || (c.network === "youtube" && !!c.youtube && c.youtube.linked === true))
                .map((c) => Object.assign({}, c, { notes: [], hand_metrics: [], youtube: c.network === "youtube" ? c.youtube : undefined }));
            return deps.jsonOk(out);
        }
        if (await clientLimited(env, business, user)) { return deps.jsonErr2("Muitas tentativas. Espere um pouco.", "Too many tries. Wait a moment.", 429); }
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) { return deps.jsonErr2("Dados inválidos.", "Invalid data.", 400); }
        const id = body.connection_id;
        if (id !== undefined && id !== null && typeof id !== "string") { return deps.jsonErr2("Dados inválidos.", "Invalid data.", 400); }
        const done = await deps.social.refresh(env, business, id || null, ms, deps);
        return done ? deps.jsonOk(done) : deps.jsonErr("Not found", 404);
    } catch (e) {
        return faultReply(deps, "social numbers", action, e);
    }
}

// Returns a Response, or null when the path is not a client social route at all (so index.js goes on to its own 404).
export async function portalSocialRoute(path, method, request, env, deps) {
    if (String(path || "").indexOf(BASE) !== 0) { return null; }
    const hit = find(path, method);
    if (!hit) {
        // Unknown under /api/portal/social: signed out 401, anyone else 404 (never a hint of what exists for staff).
        const user = await deps.authenticate(request, env);
        return user ? deps.jsonErr("Not found", 404) : deps.jsonErr("Unauthorized", 401);
    }
    if (hit.kind === "connect") { return await deps.social.connect(request, env, hit.action, deps); }
    // The YouTube connect checks the sign in, the business and its own tables itself ("Not available yet" before its migration).
    if (hit.kind === "youtube") {
        if (typeof deps.social.youtube !== "function") { return deps.jsonErr("Not found", 404); }
        return await deps.social.youtube(request, env, hit.action, deps);
    }
    // Until migrations/social_client_connect.sql is applied nothing of the client side works: "Not available yet", never a 500.
    // (The sign in and the business are still checked first, so a stranger learns nothing.)
    const user = await deps.authenticate(request, env);
    const gate = socialGate(user, deps, "client");
    if (gate.status === 401) { return deps.jsonErr("Unauthorized", 401); }
    if (gate.status !== 200) { return deps.jsonErr("Forbidden", 403); }
    if (!(await deps.social.connectReady(env))) { return deps.jsonErr2("Ainda não disponível.", "Not available yet.", 503, { available: false }); }
    if (hit.kind === "stats") { return await portalStats(request, env, hit.action, deps); }
    if (hit.kind === "inbox") { return await deps.social.inbox(request, env, hit.action, deps, hit.extra); }
    if (hit.kind === "comments") { return await deps.social.comments(request, env, hit.action, deps); }
    return await deps.social.posts(request, env, hit.action, deps, hit.extra);
}
