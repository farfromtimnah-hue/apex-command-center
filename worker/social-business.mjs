// Which business a signed in person works on. Staff get "apex". A client login gets its own business id
// (user.client_id, from the session only) when that business is in SOCIAL_CLIENT_BUSINESSES. Everyone else
// gets null and the routes answer 403. The business never comes from the body, the query, a header or the address.
// The staff check is passed in (bsIsStaff from index.js).
export const SCHEDULER_BUSINESS = "apex";

// THE ONE LIST. A client business sees the social tabs and may call /api/portal/social/* only when its id is here.
// It must equal the three social lists of PORTAL_TAB_GATES in portal.html (a test compares them) and it never
// holds "apex". Emptying it closes every client social route at once.
export const SOCIAL_CLIENT_BUSINESSES = ["test-client-temp-001"];

// Per business daily shares, so a client can never use up Apex's own budget (Apex's counters hold Apex's rows only).
export const CLIENT_STATS_WRITE_CAP = 1000;     // rows a day of numbers and insights, per client business
export const CLIENT_INBOX_WRITE_CAP = 1000;     // rows a day of messages, per client business
export const CLIENT_COMMENT_WRITE_CAP = 500;    // rows a day of comments, mentions and tags, per client business
// Uploaded bytes a day (pictures and videos, every network), per client business: two files of the largest size Apex
// stores (MEDIA_LIMITS.videoMaxBytes, 300 MB each; a test compares the two numbers). Apex's own uploads are not counted.
export const CLIENT_UPLOAD_BYTES_CAP = 600 * 1024 * 1024;
// A client business's share of the YouTube step: rows kept back of its CLIENT_STATS_WRITE_CAP for its Facebook and
// Instagram numbers, and requests to Google in one run (Apex's own: 3,000 of 10,000 rows and 45 requests).
export const CLIENT_YOUTUBE_ROWS_LEFT = 300;
export const CLIENT_YOUTUBE_CALLS = 20;

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{1,50}$/;
const RESERVED = ["apex", "null", "undefined", "none", "all", "staff", "admin"];

export function socialBusinessOf(user, isStaff) {
    if (!user || typeof isStaff !== "function") { return null; }
    return isStaff(user) ? SCHEDULER_BUSINESS : null;
}

// True for a real client business id that is on the list. "apex", an empty or a reserved id is never one.
export function isSocialClientBusiness(id, list) {
    const allowed = Array.isArray(list) ? list : SOCIAL_CLIENT_BUSINESSES;
    if (typeof id !== "string" || !CLIENT_ID_RE.test(id) || RESERVED.includes(id.toLowerCase())) { return false; }
    return allowed.includes(id);
}

// The business of a signed in person, for both sides. Staff: "apex", exactly as before. The owner login of a
// listed client business: its own id. Everyone else (a salesperson, a staff seat of a client, an ended account,
// a print token, a client not on the list, a client whose id is "apex" or empty): null.
// deps.clientBusinesses exists for tests only; worker/index.js never passes it (a test checks that).
export function socialBusinessOfRequest(user, deps) {
    if (!user || !deps || typeof deps.bsIsStaff !== "function") { return null; }
    if (deps.bsIsStaff(user)) { return SCHEDULER_BUSINESS; }
    if (user.role !== "client") { return null; }
    if (user.login_role && user.login_role !== "client") { return null; }
    if (user.access_ended || user.auth_method === "render") { return null; }
    return isSocialClientBusiness(user.client_id, deps.clientBusinesses) ? user.client_id : null;
}

// The gate both entries use. side "staff": only staff, business "apex". side "client": only a listed client's
// owner login; a staff login on a client route is refused (Apex staff never look into a client's social data).
// Returns { status, business }.
export function socialGate(user, deps, side) {
    if (!user) { return { status: 401, business: null }; }
    const business = socialBusinessOfRequest(user, deps);
    if (side === "client") {
        if (!business || business === SCHEDULER_BUSINESS || deps.bsIsStaff(user)) { return { status: 403, business: null }; }
        return { status: 200, business };
    }
    if (!deps.bsIsStaff(user) || business !== SCHEDULER_BUSINESS) { return { status: 403, business: null }; }
    return { status: 200, business };
}

// Who a client person is in rows that record an actor: never an email (a client login has none).
export function clientActor(user) { return "client:" + String((user && user.username) || "").slice(0, 80); }

// Rate limit for anything a client can trigger repeatedly. Nothing is counted in D1; an unreachable counter lets the call through.
export async function clientLimited(env, business, user) {
    try {
        if (!env || !env.SOCIAL_LIMITER) { return false; }
        const r = await env.SOCIAL_LIMITER.limit({ key: business + ":" + String((user && user.username) || "") });
        return !(r && r.success);
    } catch (e) { console.log("social client limiter unreachable, the person is let through: " + String((e && e.message) || e).slice(0, 120)); return false; }
}

// The answer for an unexpected fault inside a route (rule 15): the log line and the answer both name the route and the action and the
// kind of fault (its class name, e.g. "TypeError", and a scrubbed first 120 characters in the LOG only), never a token or a secret.
export function faultReply(deps, route, action, e) {
    const kind = String((e && e.name) || "Error").replace(/[^A-Za-z0-9_]/g, "").slice(0, 40) || "Error";
    const text = String((e && e.message) || "").replace(/(Bearer\s+\S+|access_token\S*|EAA[A-Za-z0-9_-]*|[A-Za-z0-9_-]{30,})/g, "[removed]").slice(0, 120);
    console.log(route + " " + action + " failed with HTTP 500: " + kind + (text ? ", " + text : ""));
    const tag = " [" + route + " " + String(action).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) + ": server fault " + kind + "]";
    return deps.jsonErr2("Não foi possível agora. Tente novamente." + tag, "That did not work. Please try again." + tag, 500);
}
