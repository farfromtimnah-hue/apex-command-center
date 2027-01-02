// The Meta API call ledger for Apex Lead Sync (app 2636167286809966), written 2027-01-01.
//
// WHY: Meta's App Review counts real successful API calls per permission. Last time "once or twice on everything" was not enough
// and Nicole waited for a counter that could never move. Rule: never tell her to wait for Meta's counter until THIS ledger shows
// the full number of successful calls for every permission (plan: knowledge/meta-app-review-api-call-counter-lessons-and-call-plan-2027-01-01.md).
//
// TWO DOORS, ONE LOGIC:
//   - the Worker runner at the bottom (two staff routes, the ledger lives in the existing R2 bucket ASSETS), and
//   - scripts/meta-call-ledger.mjs (a local script with a file ledger, tested against a fake Meta). It imports PLAN, the
//     engine (runPermissions), the table and the helpers from this file, so the 14 permission call list exists once.
//
// THE WALLS (Worker side; every one answers with the step that refused and why, never a token):
//   - staff login only (authenticate + bsIsStaff, the same gate as the other staff social routes). No shared secret, no address token.
//   - the business is test-client-temp-001 ONLY. Any other id is refused before the database, the token or Meta is touched.
//   - the token is opened inside the Worker, sent only in the Authorization header, and scrubbed out of everything stored or returned.
//   - WRITE calls happen only when the request says writes:true AND targets.writesApproved is true, and only on ids and texts named
//     in the request (Apex's own test content). Nothing is invented.
//   - before any counted call: GET /me must be the test Page and GET /app must be Apex Lead Sync. Either mismatch refuses the run.
//   - a call that cannot be written to the ledger is never made: the run takes the lock (written to R2) before the first call.
//
// NOT RUN AGAINST META. Which calls Meta COUNTS for each permission is UNPROVEN (the plan says so per row).

import { GRAPH_VERSION } from "./social-meta.mjs";
import { SOCIAL_CLIENT_BUSINESSES } from "./social-business.mjs";

export const TEST_BUSINESS = "test-client-temp-001";
export const LEAD_SYNC_APP_ID = "2636167286809966";
export const DEFAULT_GRAPH_BASE = "https://graph.facebook.com/" + GRAPH_VERSION;
export const READS_REQUIRED = 60;
export const WRITES_REQUIRED = 5;
export const MAX_FAILURES_PER_PERMISSION = 5;
export const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80006, 80008, 80009, 80014]);
export const ID = /^[0-9]+(_[0-9]+)?$/;
// ---- the app wide rate limit (read Meta's rate limiting page 2027-01-02) ---------------------------------------------------------------
// One limit is shared with every real customer of Apex (Lead Sync, inbox, publishing), so the runner watches Meta's usage headers and
// stops BEFORE the limit, and never calls again after Meta says "limit reached".
export const USAGE_STOP_PCT = 50;        // stop the run when any usage number is at or above this percent
export const USAGE_FREE_PCT = 20;        // a new run may start within PACE_MS of the last one only when the last seen usage is under this
export const PACE_MS = 10 * 60 * 1000;   // the minimum gap between two runs (unless usage is under USAGE_FREE_PCT)
export const WAIT_DEFAULT_MS = 15 * 60 * 1000;   // when Meta gives no time: the wait the runner asks for
export const RUN_CALLS_HARD_MAX = 60;    // never more than this many Graph calls in one run

// Ids the runner finds by itself from its own reads and keeps in the ledger as plain, non secret ids (never a token).
export const FOUND_KEYS = ["testPostId", "igMediaId", "pageCommentIds", "igCommentIds", "pagePsid", "igsid"];
// Meta's window to answer a person is 24 hours; the runner refuses above 23 (a safety margin), when it finds the id and again when it sends.
const WINDOW_MS = 23 * 60 * 60 * 1000;
const maskId = (id) => "..." + String(id).slice(-4);

// How each missing id is found. need: targets the read itself needs. deps: ids found first. perm: the permission the read is recorded
// under (a counted read like any other). list: a list of ids (else one id, the FIRST item). zero: what real event creates the id.
const numericIds = (data, list) => {
    const arr = Array.isArray(data) ? data : [];
    const ok = (o) => o && typeof o.id === "string" && ID.test(o.id);
    return list ? arr.filter(ok).map((o) => o.id).slice(0, 5) : (arr.length && ok(arr[0]) ? [arr[0].id] : []);
};
const sortNewest = (arr) => (arr.every((o) => o && o.created_time && Number.isFinite(Date.parse(o.created_time))) ? arr.slice().sort((a, b) => Date.parse(b.created_time) - Date.parse(a.created_time)) : arr);
// Conversations: the other person's id (never our own Page or Instagram id) and the time of the newest message that person sent.
function pickConversation(data, t) {
    const own = new Set([t.pageId, t.igId].filter(Boolean));
    let best = null;
    for (const c of Array.isArray(data) ? data : []) {
        const people = ((c && c.participants && c.participants.data) || []).map((q) => q && q.id).filter((id) => typeof id === "string" && ID.test(id) && !own.has(id));
        if (!people.length) { continue; }
        const inbound = (((c.messages && c.messages.data) || []).filter((m) => m && m.from && !own.has(String(m.from.id))).map((m) => Date.parse(m.created_time)).filter(Number.isFinite));
        const last = inbound.length ? Math.max(...inbound) : null;
        if (!best || (last !== null && (best.last === null || last > best.last))) { best = { id: people[0], last }; }
    }
    return best ? { ids: [best.id], extra: best.last === null ? {} : { lastInboundMs: best.last } } : { ids: [] };
}
export const FIND = {
    testPostId: { perm: "pages_read_engagement", need: ["pageId"], deps: [], step: "page/published_posts (find testPostId)", list: false, path: (t) => "/" + t.pageId + "/published_posts",
        params: () => ({ fields: "id,created_time", limit: 5 }), pick: (d) => ({ ids: numericIds(sortNewest(d), false) }),
        zero: "the Page has 0 published posts; a real post must be published on the Page first (this runner never posts to create one)" },
    igMediaId: { perm: "instagram_basic", need: ["igId"], deps: [], step: "ig/media (find igMediaId)", list: false, path: (t) => "/" + t.igId + "/media",
        params: () => ({ fields: "id,timestamp", limit: 5 }), pick: (d) => ({ ids: numericIds(d, false) }),
        zero: "the test Instagram account has no media; a real post must be published on it first (this runner never posts to create one)" },
    pageCommentIds: { perm: "pages_read_user_content", need: ["testPostId"], deps: ["testPostId"], step: "post/comments (find pageCommentIds)", list: true, path: (t) => "/" + t.testPostId + "/comments",
        params: () => ({ fields: "id,message,from", limit: 5 }), pick: (d) => ({ ids: numericIds(d, true) }),
        zero: "the Page post has 0 comments; a real person must comment on it first (this runner never comments to create one)" },
    igCommentIds: { perm: "instagram_manage_comments", need: ["igMediaId"], deps: ["igMediaId"], step: "ig media/comments (find igCommentIds)", list: true, path: (t) => "/" + t.igMediaId + "/comments",
        params: () => ({ fields: "id,text", limit: 5 }), pick: (d) => ({ ids: numericIds(d, true) }),
        zero: "the Instagram media has 0 comments; a real person must comment on it first (this runner never comments to create one)" },
    pagePsid: { perm: "pages_messaging", need: ["pageId"], deps: [], step: "page/conversations (find pagePsid)", list: false, path: (t) => "/" + t.pageId + "/conversations",
        params: () => ({ fields: "id,updated_time,participants,messages.limit(5){from,created_time}", limit: 5 }), pick: (d, t) => pickConversation(d, t), window: true,
        zero: "the Page has 0 conversations; a real person must send the Page a message first (this runner never messages to create one)" },
    igsid: { perm: "instagram_manage_messages", need: ["pageId"], deps: [], step: "page/conversations instagram (find igsid)", list: false, path: (t) => "/" + t.pageId + "/conversations",
        params: () => ({ platform: "instagram", fields: "id,updated_time,participants,messages.limit(5){from,created_time}", limit: 5 }), pick: (d, t) => pickConversation(d, t), window: true,
        zero: "the Instagram account has 0 conversations; a real person must send it a direct message first (this runner never messages to create one)" }
};

// ---- the plan: endpoints per permission (UNPROVEN which calls Meta counts) ------------------------------------------
// need: "key" scalar target, "key[]" non empty list, "key[]!" list with one entry per write still to make.
const P = (t) => "/" + t.pageId;
const G = (t) => "/" + t.igId;
export const PLAN = [
    { permission: "pages_show_list", token: "user",
      reads: [{ name: "me/accounts", need: [], path: () => "/me/accounts", params: () => ({ fields: "id,name", limit: 5 }) }], write: null },
    { permission: "pages_read_engagement", token: "page",
      reads: [
          { name: "page/published_posts", need: ["pageId"], path: (t) => P(t) + "/published_posts", params: () => ({ fields: "id", limit: 5 }) },
          { name: "page fields", need: ["pageId"], path: (t) => P(t), params: () => ({ fields: "id,name,followers_count,fan_count" }) },
          { name: "page/subscribed_apps", need: ["pageId"], path: (t) => P(t) + "/subscribed_apps", params: () => ({}) }],
      write: null },
    { permission: "pages_manage_metadata", token: "page",
      reads: [{ name: "page/subscribed_apps", need: ["pageId"], path: (t) => P(t) + "/subscribed_apps", params: () => ({}) }],
      // Repeats the Page's EXISTING Lead Sync subscription (same fields). Never invents a subscription.
      write: { need: ["pageId"], calls: 2, run: async (t, k, api) => {
          const cur = await api.call({ step: "read existing subscription", method: "GET", path: P(t) + "/subscribed_apps", params: {}, counted: false });
          if (!cur.ok) { return cur; }
          const mine = (Array.isArray(cur.data.data) ? cur.data.data : []).find((a) => a && String(a.id) === LEAD_SYNC_APP_ID);
          const fields = mine && Array.isArray(mine.subscribed_fields) ? mine.subscribed_fields.filter((f) => typeof f === "string" && f) : [];
          if (!fields.length) { return api.fail("page/subscribed_apps POST", "REFUSED: the Page has no existing Lead Sync subscription to repeat (" + (Array.isArray(cur.data.data) ? cur.data.data.length : 0) + " apps listed); nothing invented"); }
          return api.call({ step: "page/subscribed_apps POST", method: "POST", path: P(t) + "/subscribed_apps", params: { subscribed_fields: fields.join(",") }, counted: true });
      } } },
    { permission: "pages_manage_posts", token: "page", reads: [],
      write: { need: ["pageId", "postMessages[]!"], calls: 1, run: async (t, k, api) =>
          api.call({ step: "page/feed POST", method: "POST", path: P(t) + "/feed", params: { message: t.postMessages[k % t.postMessages.length] }, counted: true }) } },
    { permission: "pages_read_user_content", token: "page",
      reads: [
          { name: "post/comments", need: ["testPostId"], path: (t) => "/" + t.testPostId + "/comments", params: () => ({ fields: "id,message,from", limit: 5 }) },
          { name: "page/feed with comments", need: ["pageId"], path: (t) => P(t) + "/feed", params: () => ({ fields: "id,comments.limit(3){id,message}", limit: 3 }) }],
      write: null },
    { permission: "pages_manage_engagement", token: "page", reads: [],
      write: { need: ["pageCommentIds[]", "replyMessages[]!"], calls: 1, run: async (t, k, api) =>
          api.call({ step: "comment reply POST", method: "POST", path: "/" + t.pageCommentIds[k % t.pageCommentIds.length] + "/comments", params: { message: t.replyMessages[k % t.replyMessages.length] }, counted: true }) } },
    { permission: "pages_messaging", token: "page",
      reads: [{ name: "page/conversations", need: ["pageId"], path: (t) => P(t) + "/conversations", params: () => ({ fields: "id,updated_time", limit: 5 }) }],
      write: { window: "pagePsid", need: ["pageId", "pagePsid", "dmMessages[]!"], calls: 1, run: async (t, k, api) =>
          api.call({ step: "page/messages POST", method: "POST", path: P(t) + "/messages",
              params: { recipient: { id: t.pagePsid }, messaging_type: "RESPONSE", message: { text: t.dmMessages[k % t.dmMessages.length] } }, counted: true }) } },
    { permission: "read_insights", token: "page",
      reads: [
          { name: "page/insights follows", need: ["pageId"], path: (t) => P(t) + "/insights", params: () => ({ metric: "page_follows,page_post_engagements", period: "day" }) },
          { name: "page/insights media view", need: ["pageId"], path: (t) => P(t) + "/insights", params: () => ({ metric: "page_media_view", period: "day" }) }],
      write: null },
    { permission: "instagram_basic", token: "page",
      reads: [
          { name: "ig account fields", need: ["igId"], path: (t) => G(t), params: () => ({ fields: "id,username,media_count,followers_count" }) },
          { name: "ig/media", need: ["igId"], path: (t) => G(t) + "/media", params: () => ({ fields: "id,timestamp", limit: 5 }) },
          { name: "ig/stories", need: ["igId"], path: (t) => G(t) + "/stories", params: () => ({ fields: "id", limit: 5 }) }],
      write: null },
    { permission: "instagram_content_publish", token: "page", reads: [],
      write: { need: ["igId", "igImageUrl", "igCaptions[]!"], calls: 2, run: async (t, k, api) => {
          const made = await api.call({ step: "ig/media container POST", method: "POST", path: G(t) + "/media", params: { image_url: t.igImageUrl, caption: t.igCaptions[k % t.igCaptions.length] }, counted: false });
          if (!made.ok) { return made; }
          const cid = made.data && made.data.id ? String(made.data.id) : "";
          if (!ID.test(cid)) { return api.fail("ig/media_publish POST", "container call answered without a usable id (0 ids returned)"); }
          return api.call({ step: "ig/media_publish POST", method: "POST", path: G(t) + "/media_publish", params: { creation_id: cid }, counted: true });
      } } },
    { permission: "instagram_manage_messages", token: "page",
      reads: [{ name: "page/conversations instagram", need: ["pageId"], path: (t) => P(t) + "/conversations", params: () => ({ platform: "instagram", fields: "id,updated_time", limit: 5 }) }],
      write: { window: "igsid", need: ["igId", "igsid", "dmMessages[]!"], calls: 1, run: async (t, k, api) =>
          api.call({ step: "ig/messages POST", method: "POST", path: G(t) + "/messages", params: { recipient: { id: t.igsid }, message: { text: t.dmMessages[k % t.dmMessages.length] } }, counted: true }) } },
    { permission: "instagram_manage_comments", token: "page",
      reads: [
          { name: "ig/tags", need: ["igId"], path: (t) => G(t) + "/tags", params: () => ({ fields: "id", limit: 5 }) },
          { name: "ig media/comments", need: ["igMediaId"], path: (t) => "/" + t.igMediaId + "/comments", params: () => ({ fields: "id,text", limit: 5 }) }],
      write: { need: ["igCommentIds[]", "replyMessages[]!"], calls: 1, run: async (t, k, api) =>
          api.call({ step: "ig comment replies POST", method: "POST", path: "/" + t.igCommentIds[k % t.igCommentIds.length] + "/replies", params: { message: t.replyMessages[k % t.replyMessages.length] }, counted: true }) } },
    { permission: "business_management", token: "user",
      reads: [
          { name: "me/businesses", need: [], path: () => "/me/businesses", params: () => ({ fields: "id,name", limit: 5 }) },
          { name: "me fields", need: [], path: () => "/me", params: () => ({ fields: "id,name" }) },
          { name: "business/owned_pages", need: ["businessPortfolioId"], optional: true, path: (t) => "/" + t.businessPortfolioId + "/owned_pages", params: () => ({ fields: "id,name", limit: 5 }) }],
      write: null },
    { permission: "instagram_manage_insights", token: "page",
      reads: [
          { name: "ig/insights reach", need: ["igId"], path: (t) => G(t) + "/insights", params: () => ({ metric: "reach", period: "day" }) },
          { name: "ig/insights views", need: ["igId"], path: (t) => G(t) + "/insights", params: () => ({ metric: "views", period: "day", metric_type: "total_value" }) }],
      write: null }
];

// ---- small helpers ---------------------------------------------------------------------------------------------------
function parts(ms, zone) {
    const f = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true, timeZoneName: "short" });
    const o = {}; for (const p of f.formatToParts(new Date(ms))) { o[p.type] = p.value; }
    const clock = Number(o.hour) + ":" + o.minute, period = String(o.dayPeriod).toUpperCase();
    return { date: o.month + "/" + o.day + "/" + o.year, short: o.month + "/" + o.day + " " + clock + " " + period, time: clock + ":" + o.second + " " + period, zone: o.timeZoneName };
}
export function utcText(ms) { const p = parts(ms, "UTC"); return p.date + " " + p.time + " UTC"; }
export function easternText(ms) { const p = parts(ms, "America/New_York"); return p.date + " " + p.time + " " + p.zone; }
export function shortText(ms, zone) { return parts(ms, zone).short; }

export function makeScrub(secrets) {
    const list = secrets.filter((s) => typeof s === "string" && s.length >= 8);
    return (text) => {
        let t = String(text === undefined || text === null ? "" : text);
        for (const s of list) { t = t.split(s).join("[token]"); }
        return t.replace(/access_token=[^&\s"']+/gi, "access_token=[token]").replace(/Bearer\s+[A-Za-z0-9_\-.]+/g, "Bearer [token]").replace(/\bEA[A-Za-z0-9]{25,}\b/g, "[token]");
    };
}

// ---- the counts: rebuilt from events (script) or loaded from the stored ledger (Worker) ---------------------------------
export class Stats {
    constructor() { this.stats = new Map(); this.found = {}; this.tokenMode = "default"; }
    stat(perm) {
        if (!this.stats.has(perm)) { this.stats.set(perm, { made: 0, failed: 0, rOk: 0, wOk: 0, rMade: 0, wMade: 0, rOkUser: 0, ncR: 0, ncRU: 0, ncW: 0, empty: 0, last: 0, blocked: null, lastFail: null, stepOk: {} }); }
        return this.stats.get(perm);
    }
    apply(ev) {
        if (ev.type === "call" && ev.permission && !ev.permission.startsWith("_")) {
            const s = this.stat(ev.permission);
            s.made++; s.last = Math.max(s.last, ev.ts || 0); s.blocked = null;
            s.stepOk[ev.step] = (s.stepOk[ev.step] || 0) + (ev.ok ? 1 : 0);
            if (ev.kind === "read") { s.rMade++; }
            if (ev.kind === "write" && ev.counted) { s.wMade++; }
            if (ev.ok) { if (ev.counted && ev.kind === "read") { s.rOk++; if (ev.tokenKind === "user") { s.rOkUser++; } } if (ev.counted && ev.kind === "write") { s.wOk++; } if (ev.empty) { s.empty++; } }
            else { s.failed++; s.lastFail = ev; }
        } else if (ev.type === "blocked" && ev.permission) { this.stat(ev.permission).blocked = ev.reason; }
        else if (ev.type === "scope_missing" && ev.permission) { const s = this.stat(ev.permission); s.ncR = ev.ncR || 0; s.ncW = ev.ncW || 0; s.ncRU = ev.ncRU || 0; }
        else if (ev.type === "found" && FOUND_KEYS.includes(ev.key)) {
            const ids = Array.isArray(ev.value) ? ev.value : [ev.value];
            if (ids.length && ids.every((v) => typeof v === "string" && ID.test(v))) {
                this.found[ev.key] = ev.value;
                if (Number.isFinite(ev.lastInboundMs)) { this.found[ev.key + "LastInboundMs"] = ev.lastInboundMs; }
            }
        }
    }
    dump() { const o = {}; for (const [k, v] of this.stats) { o[k] = v; } return o; }
    load(o) { this.stats = new Map(); for (const k of Object.keys(o || {})) { this.stats.set(k, Object.assign(this.stat(k), o[k])); } }
}

export function required(p) { return { r: p.reads.length ? READS_REQUIRED : 0, w: p.write ? WRITES_REQUIRED : 0 }; }
// What counts: successful calls minus those made while the token did not hold the permission's scope ("not credited": they stay in the
// history, never in the totals). An old ledger has no such marks, so its counts are all credited until the scopes are read.
// In token_mode "user" only reads made with the Lead Sync USER token count toward the reads (the Page token reads stay in the history and
// in reads_page_token); in the default mode every counted read counts, as before.
export function credited(s, mode) {
    const r = mode === "user" ? (s.rOkUser || 0) - (s.ncRU || 0) : s.rOk - (s.ncR || 0);
    return { r: Math.max(0, r), w: Math.max(0, s.wOk - (s.ncW || 0)) };
}
export function isDone(led, p) { const s = led.stat(p.permission), q = required(p), c = credited(s, led.tokenMode); return c.r >= q.r && c.w >= q.w; }
export function stateOf(led, p) {
    const s = led.stat(p.permission);
    let state = isDone(led, p) ? "DONE" : s.blocked ? "BLOCKED" : s.made ? "PARTIAL" : "NOT STARTED";
    if (s.made >= 5 && s.failed / s.made > 0.05) { state += " F>5%"; }
    if (s.empty) { state += " EMPTY:" + s.empty; }
    return state;
}

// Counted calls still to make (reads, and writes at their calls per write), from the counts alone: an old ledger made under a lower
// reads margin shows its real gap here and is never "done" early.
export function remaining(led) {
    let reads = 0, writes = 0, calls = 0;
    for (const p of PLAN) {
        const s = led.stat(p.permission), q = required(p);
        const c = credited(s, led.tokenMode), r = Math.max(0, q.r - c.r), w = Math.max(0, q.w - c.w);
        reads += r; writes += w; calls += r + w * (p.write && p.write.calls ? p.write.calls : 1);
    }
    return { reads, writes, calls };
}

export function table(led) {
    const lines = [];
    const head = "PERMISSION                  REQ      DONE     MADE FAIL  LAST CALL (UTC | ET)                STATE";
    lines.push(head, "-".repeat(head.length));
    const notes = [];
    for (const p of PLAN) {
        const s = led.stat(p.permission), q = required(p);
        const f = (r, w) => (r ? r + "r" : "") + (r && w ? "+" : "") + (w ? w + "w" : "");
        const state = stateOf(led, p);
        const last = s.last ? shortText(s.last, "UTC") + " UTC | " + shortText(s.last, "America/New_York") + " ET" : "-";
        lines.push(p.permission.padEnd(27) + f(q.r, q.w).padEnd(8) + f(credited(s, led.tokenMode).r, credited(s, led.tokenMode).w).padEnd(9) + String(s.made).padStart(4) + String(s.failed).padStart(5) + "  " + last.padEnd(34) + state);
        if (s.ncR || s.ncW) { notes.push(p.permission + ": " + (s.ncR || 0) + " reads and " + (s.ncW || 0) + " writes made while the token lacked this scope are NOT CREDITED (kept in the history only)"); }
        if (s.blocked) { notes.push(p.permission + ": " + s.blocked); }
        else if (s.lastFail && !isDone(led, p)) { notes.push(p.permission + ": last failure code " + s.lastFail.errorCode + ", " + s.lastFail.errorMessage); }
    }
    const done = PLAN.filter((p) => isDone(led, p)).length;
    const rem = remaining(led);
    lines.push("", done + " of " + PLAN.length + " permissions at the full count. Only the ledger says so, never the Meta page.");
    if (led.tokenMode === "user") {
        const ru = PLAN.reduce((a, p) => a + (led.stat(p.permission).rOkUser || 0), 0), rp = PLAN.reduce((a, p) => a + (led.stat(p.permission).rOk - (led.stat(p.permission).rOkUser || 0)), 0);
        lines.push("Read mode: USER token. Only reads made with the Lead Sync user token count here (" + ru + " so far); " + rp + " reads made with the Page token are in the history, not in these totals.");
    }
    lines.push("Still to make: " + rem.reads + " counted reads and " + rem.writes + " writes (" + READS_REQUIRED + " reads and " + WRITES_REQUIRED + " writes are required per permission).");
    for (const n of notes) { lines.push("  " + n.slice(0, 200)); }
    return lines.join("\n");
}

// One line per permission for JSON answers (no token, no raw Meta body).
export function summaryRows(led) {
    return PLAN.map((p) => {
        const s = led.stat(p.permission), q = required(p), lf = s.lastFail;
        return {
            permission: p.permission, required_reads: q.r, required_writes: q.w, done_reads: credited(s, led.tokenMode).r, done_writes: credited(s, led.tokenMode).w, reads_user_token: Math.max(0, (s.rOkUser || 0) - (s.ncRU || 0)), reads_page_token: Math.max(0, s.rOk - (s.rOkUser || 0)), not_credited_reads: s.ncR || 0, not_credited_writes: s.ncW || 0, calls_made: s.made, failures: s.failed,
            done: isDone(led, p), state: stateOf(led, p), blocked: s.blocked || null,
            last_call_utc: s.last ? utcText(s.last) : null, last_call_eastern: s.last ? easternText(s.last) : null,
            last_failure: lf ? { step: lf.step, method: lf.method, endpoint: lf.endpoint, http_status: lf.httpStatus, meta_code: lf.errorCode, meta_subcode: lf.errorSubcode || null, meta_type: lf.errorType || null, message: lf.errorMessage, fbtrace: lf.fbtrace || null, at_utc: lf.tsUtc, at_eastern: lf.tsEastern } : null
        };
    });
}

// Meta's usage headers: X-App-Usage {call_count,total_time,total_cputime}, X-Business-Use-Case-Usage {id: [{type,call_count,total_cputime,
// total_time,estimated_time_to_regain_access}]}, and X-Page-Usage if it is ever sent (not in Meta's current page; read the same way).
// Percent numbers only. Returns null when no header was sent, else { rows, peak: {header, field, pct, id, type}, eta_min }.
export function parseUsage(headers) {
    const get = (n) => { try { return headers && typeof headers.get === "function" ? headers.get(n) : null; } catch (e) { return null; } };
    const json = (n) => { const v = get(n); if (!v) { return null; } try { return JSON.parse(v); } catch (e) { return null; } };
    const rows = [];
    const add = (header, o, id) => {
        if (!o || typeof o !== "object") { return; }
        const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
        rows.push({ header, id: id || null, type: typeof o.type === "string" ? o.type.replace(/[^A-Za-z_ ]/g, "").slice(0, 40) : null, call_count: num(o.call_count), total_time: num(o.total_time), total_cputime: num(o.total_cputime), eta_min: num(o.estimated_time_to_regain_access) });
    };
    add("X-App-Usage", json("x-app-usage"), null);
    add("X-Page-Usage", json("x-page-usage"), null);
    const buc = json("x-business-use-case-usage");
    if (buc && typeof buc === "object") { for (const id of Object.keys(buc).slice(0, 8)) { for (const e of (Array.isArray(buc[id]) ? buc[id] : []).slice(0, 8)) { add("X-Business-Use-Case-Usage", e, String(id).replace(/[^0-9]/g, "").slice(0, 30)); } } }
    if (!rows.length) { return null; }
    let peak = null;
    for (const r of rows) { for (const f of ["call_count", "total_time", "total_cputime"]) { if (!peak || r[f] > peak.pct) { peak = { header: r.header, field: f, pct: r[f], id: r.id, type: r.type }; } } }
    return { rows, peak, eta_min: Math.max(0, ...rows.map((r) => r.eta_min)) };
}
export function trackUsage(state, r) { if (state && r && r.usage && r.usage.peak && (!state.peak || r.usage.peak.pct > state.peak.pct)) { state.peak = r.usage.peak; } if (state && r && r.usage) { state.last = r.usage.peak; state.eta_min = Math.max(state.eta_min || 0, r.usage.eta_min || 0); } }
export const isRateAnswer = (r) => !!r && !r.ok && !r.budget && (RATE_LIMIT_CODES.has(r.code) || r.status === 429 || /unblock your rate limit|request limit reached|rate limit/i.test(String(r.message || "")));
// A run stops for good (no further call, no retry) when Meta says the limit is reached, and stops cleanly when the usage is at or above the
// stop percent. info = { step, method, path, nowMs, scrub }. Returns null or { kind, text, untilMs, waitMs, header, field, pct, code, status }.
export function haltOf(r, info) {
    const now = info.nowMs, shown = (ms) => easternText(ms);
    const scr = info.scrub || ((t) => t);
    if (isRateAnswer(r)) {
        const m = /in\s+(\d{1,4})\s*min/i.exec(String(r.message || ""));
        const waitMs = m ? Number(m[1]) * 60000 : (r.usage && r.usage.eta_min ? r.usage.eta_min * 60000 : WAIT_DEFAULT_MS);
        const until = now + waitMs;
        const pk = r.usage && r.usage.peak;
        return { kind: "rate", step: info.step, path: info.path, status: r.status, code: r.code === null || r.code === undefined ? null : r.code, header: pk ? pk.header : null, field: pk ? pk.field : null, pct: pk ? pk.pct : null, waitMs, untilMs: until,
            text: "STOPPED, rate limited at step \"" + info.step + "\": " + info.method + " " + info.path + " -> HTTP " + r.status + ", Meta code " + (r.code === null || r.code === undefined ? "none" : r.code) + ": " + scr(r.message || "no message").slice(0, 200) + ". This limit is APP WIDE: real customers' Lead Sync, inbox and publishing share it. No more calls were made in this run and none are retried; wait a few minutes, then run again: Meta " + (m ? "says" : "gave no time, so the runner asks for about 15 minutes; it says") + " access returns about " + shown(until) + " (" + Math.ceil(waitMs / 60000) + " minutes)" };
    }
    const pk = r && r.usage && r.usage.peak;
    if (pk && pk.pct >= USAGE_STOP_PCT) {
        const eta = r.usage.eta_min || 0, until = eta ? now + eta * 60000 : null;
        return { kind: "usage", step: info.step, path: info.path, status: r.status, code: null, header: pk.header, field: pk.field, pct: pk.pct, waitMs: eta ? eta * 60000 : PACE_MS, untilMs: until || now + PACE_MS,
            text: "STOPPED before the limit: Meta's " + pk.header + " header says " + pk.field + " is " + pk.pct + " percent (the runner stops at " + USAGE_STOP_PCT + "), seen on the answer of step \"" + info.step + "\" (" + info.method + " " + info.path + "). No more calls were made in this run. Run again later: " + (eta ? "Meta estimates access is back at " + shown(until) + " (estimated_time_to_regain_access " + eta + " minutes)" : "the next run is accepted 10 minutes after this one ends, or at once when the usage is under " + USAGE_FREE_PCT + " percent") };
    }
    return null;
}

// ---- one Graph call ----------------------------------------------------------------------------------------------------
function errOf(status, e) { return { ok: false, status, code: typeof e.code === "number" ? e.code : null, subcode: e.error_subcode || null, type: e.type || null, trace: e.fbtrace_id || null, message: String(e.message || "no message") }; }
// ctx: { base, fetch, timeoutMs }. The token goes only in the Authorization header, never in an address.
export async function graph(ctx, token, method, pth, params) {
    if (!/^\/[A-Za-z0-9_.\-\/]+$/.test(pth) || pth.includes("..") || pth.includes("//")) { return { ok: false, status: 0, code: null, message: "bad path" }; }
    let url = ctx.base + pth;
    const init = { method, headers: { Authorization: "Bearer " + token } };
    if (method === "GET") {
        const q = new URLSearchParams(); for (const k of Object.keys(params || {})) { q.set(k, String(params[k])); }
        const qs = q.toString(); if (qs) { url += "?" + qs; }
    } else { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(params || {}); }
    const ctl = new AbortController(); init.signal = ctl.signal;
    const timer = setTimeout(() => ctl.abort(), ctx.timeoutMs || 15000);
    try {
        const res = await ctx.fetch(url, init);
        let body = null; try { body = await res.json(); } catch (e) { body = null; }
        const usage = parseUsage(res.headers);
        const out = await (async () => {
        if (res.ok && body && typeof body === "object" && !body.error) {
            if (method !== "GET" && body.success === false) { return { ok: false, status: res.status, code: null, message: "Meta answered success:false" }; }
            if (method !== "GET" && body.success !== true && !body.id && !body.message_id) { return { ok: false, status: res.status, code: null, message: "write answered without success or id (keys: " + Object.keys(body).join(",") + ")" }; }
            return { ok: true, status: res.status, data: body };
        }
        if (res.ok && !(body && body.error)) { return { ok: false, status: res.status, code: null, message: "unreadable answer (HTTP " + res.status + " with no JSON object)" }; }
        return body && body.error ? errOf(res.status, body.error) : { ok: false, status: res.status, code: null, message: "HTTP " + res.status + " with no Meta error body" };
        })();
        out.usage = usage;
        return out;
    } catch (e) {
        return { ok: false, status: 0, code: null, message: "network: " + (e && e.name === "AbortError" ? "timeout" : (e && e.message) || "failed") };
    } finally { clearTimeout(timer); }
}

// ---- targets -----------------------------------------------------------------------------------------------------------
export function checkNeeds(p, part, t, remaining) {
    const missing = [];
    const steps = part === "read" ? p.reads.filter((s) => !s.optional || s.need.every((k) => t[k])) : [p.write];
    for (const s of steps) {
        for (const n of s.need) {
            const key = n.replace(/\[\]!?$/, "");
            if (n.endsWith("[]!")) { if (!Array.isArray(t[key]) || t[key].length < remaining) { missing.push(key + " (needs " + remaining + " texts, has " + (Array.isArray(t[key]) ? t[key].length : 0) + ")"); } }
            else if (n.endsWith("[]")) { if (!Array.isArray(t[key]) || !t[key].length) { missing.push(key + " (needs at least 1)"); } }
            else if (!t[n]) { missing.push(n); }
        }
    }
    return missing;
}

export function validateTargets(t) {
    const idKeys = ["pageId", "igId", "testPostId", "igMediaId", "pagePsid", "igsid", "businessPortfolioId"];
    for (const k of idKeys) { if (t[k] !== undefined && (typeof t[k] !== "string" || !ID.test(t[k]))) { return k + " is not a plain numeric id"; } }
    for (const k of ["pageCommentIds", "igCommentIds"]) { if (t[k] !== undefined && (!Array.isArray(t[k]) || !t[k].every((x) => typeof x === "string" && ID.test(x)))) { return k + " must be a list of numeric ids"; } }
    for (const k of ["postMessages", "replyMessages", "dmMessages", "igCaptions"]) { if (t[k] !== undefined && (!Array.isArray(t[k]) || !t[k].every((x) => typeof x === "string" && x.trim() && x.length <= 2000))) { return k + " must be a list of non empty texts"; } }
    if (t.igImageUrl !== undefined && !/^https:\/\/[^\s]+$/.test(String(t.igImageUrl))) { return "igImageUrl must be an https address"; }
    if (!t.pageId) { return "pageId is missing"; }
    return null;
}

// ---- the engine: the same loop for the script and the Worker -------------------------------------------------------------
// x = { led, targets, tokens: { page, user }, writesOn, only, limit, moreFailures, ctx, scrub, err(line), pause(), sleep(ms), rateBackoffMs,
//       rateStop (Worker: stop a permission at the first rate limit instead of sleeping),
//       budget: { calls, writes } (Worker: graph calls and writes this request may still make; absent in the script),
//       afterCall(kind) (Worker: save the ledger every few calls and after each write) }
// Returns { problems, paused }. paused is a sentence when the request budget stopped the run early (run it again), else null.
export async function runPermissions(x) {
    const { led, tokens, scrub, ctx } = x;
    const targets = Object.assign({}, x.targets);   // a copy: an id found during the run fills a gap here and never changes the request
    const problems = [];
    let paused = null;
    // Ids this run has read from Meta (per id kind), so a read already made in this run is never made twice.
    const seen = {};
    led.tokenMode = x.tokenMode === "user" ? "user" : "default";
    const readWithUser = led.tokenMode === "user" && !!tokens.user;
    const nowMs = () => (led.now ? led.now() : Date.now());
    let halt = null;   // set when Meta says the limit is reached or the usage header is at the stop percent: the whole run stops
    const haltPaused = () => (halt.kind === "usage" ? "paused: " + halt.text : halt.text);
    const evalRead = (f, r) => {
        const data = r.ok && r.data && Array.isArray(r.data.data) ? r.data.data : [];
        const picked = r.ok ? f.pick(data, targets) : { ids: [] };
        return { ok: r.ok, status: r.status, code: r.ok ? null : r.code, message: r.ok ? null : r.message, items: data.length, ids: picked.ids || [], lastInboundMs: picked.extra && picked.extra.lastInboundMs };
    };
    // A stored id stays: the id found first is kept, so a later read ("newest") that lands on a post or media the runner made itself
    // never replaces it. A conversation id is replaced only when its stored message is too old to answer.
    const storedOk = (key) => {
        const f = FIND[key], v = led.found[key];
        if (!(f.list ? Array.isArray(v) && v.length : typeof v === "string" && v)) { return false; }
        if (!f.window) { return true; }
        const ms = led.found[key + "LastInboundMs"];
        return Number.isFinite(ms) && nowMs() - ms <= WINDOW_MS;
    };
    const keep = (key, res) => {
        const f = FIND[key];
        if (storedOk(key)) { return; }
        const value = f.list ? res.ids : res.ids[0];
        if (JSON.stringify(led.found[key]) !== JSON.stringify(value) || (res.lastInboundMs !== undefined && led.found[key + "LastInboundMs"] !== res.lastInboundMs)) {
            led.add({ type: "found", key, value, lastInboundMs: res.lastInboundMs, source: "GET " + f.path(targets).replace(/[0-9]+/g, "{id}") });
        }
    };

    // One counted or uncounted Graph call, written to the ledger. The permission is named by the caller, so a read made to find an id
    // is recorded under the permission that read belongs to, even while another permission is the one being worked on.
    const doCall = async (permission0, kind, tokenKind, token, { step, method, path: pth, params, counted, deriveFor }) => {
        if (halt) { return { ok: false, budget: true, halted: true, status: 0, code: null, message: "the run was stopped: " + halt.text }; }
        if (x.budget) {
            if (x.budget.calls <= 0) { return { ok: false, budget: true, status: 0, code: null, message: "the call budget of this request is used" }; }
            x.budget.calls--;
        }
        const r = await graph(ctx, token, method, pth, params);
        trackUsage(x.usageState, r);
        if (!halt) { halt = haltOf(r, { step, method, path: pth, nowMs: nowMs(), scrub }); if (halt) { x.err((halt.kind === "rate" ? "RATE LIMIT " : "USAGE STOP ") + halt.text); } }
        // a read made only to FIND an id that fails is not a failure of the permission it belongs to (it must not eat that permission's failure cap)
        const permission = deriveFor && !r.ok ? "_derive" : permission0;
        let items = null, empty = false;
        if (r.ok && Array.isArray(r.data.data)) { items = r.data.data.length; empty = items === 0 && method === "GET"; }
        const query = method === "GET" && Object.keys(params).length ? "?" + new URLSearchParams(params).toString() : "";
        led.add({ type: "call", permission, kind, counted: !!counted, step, method, endpoint: pth + query, paramKeys: method === "GET" ? undefined : Object.keys(params), tokenKind, app: LEAD_SYNC_APP_ID,
            ok: r.ok, httpStatus: r.status, items, empty, errorCode: r.ok ? null : r.code, errorSubcode: r.ok ? null : r.subcode || null, errorType: r.ok ? null : r.type || null, fbtrace: r.ok ? null : r.trace || null, errorMessage: r.ok ? null : r.message });
        if (!r.ok) { const st = led.stat(permission); x.err("FAIL " + permission + " [" + step + "] " + method + " " + pth + " -> HTTP " + r.status + " code " + r.code + ": " + scrub(r.message) + " | made " + st.made + ", failed " + st.failed); }
        else if (empty) { x.err("EMPTY " + permission + " [" + step + "] " + method + " " + pth + " answered 0 items (call accepted by Meta, but check the account has content)"); }
        // A Page token read of one of the id lists: remember it (so it is not read twice) and keep its ids in the ledger.
        if (method === "GET" && (tokenKind === "page" || tokenKind === "user")) {
            for (const key of Object.keys(FIND)) {
                const f = FIND[key];
                if (!f.need.every((n) => targets[n]) || pth !== f.path(targets)) { continue; }
                if (key === "igsid" && params.platform !== "instagram") { continue; }
                if (key === "pagePsid" && params.platform === "instagram") { continue; }
                const res = evalRead(f, r);
                if (!res.ok || res.items === 0 || res.ids.length) { seen[key] = res; if (res.ok && res.ids.length && !f.window) { keep(key, res); } }
            }
        }
        await x.pause();
        return r;
    };

    // An id the request did not give. The request's own id always wins. Otherwise the id comes from a read of Meta made with the Page
    // token: one already made in this run, or one made now (a counted read like any other). Returns null when the id is now in targets,
    // { paused } when the request's call budget cannot pay for the read, { refuse } with the step, HTTP status, Meta code and item count.
    const have = (key) => (FIND[key].list ? Array.isArray(targets[key]) && targets[key].length > 0 : !!targets[key]);
    const deriveId = async (key) => {
        if (have(key)) { return null; }
        const f = FIND[key];
        const lead = key + " was not given and cannot be found: ";
        if (storedOk(key)) {
            targets[key] = led.found[key];
            if (f.window) { targets[key + "LastInboundMs"] = led.found[key + "LastInboundMs"]; }
            x.err("REUSED " + key + " " + (f.window ? maskId(targets[key]) : f.list ? targets[key].join(",") : targets[key]) + " from the ledger (found earlier; no read made)");
            return null;
        }
        for (const d of f.deps) { const r = await deriveId(d); if (r) { return r.refuse ? { refuse: lead + "it needs " + d + ", which cannot be found (" + r.refuse.replace(/^.*?cannot be found: /, "") + ")" } : r; } }
        if (!targets.pageId) { return { refuse: lead + "pageId is missing (0 items read)" }; }
        for (const n of f.need) {
            if (!targets[n]) { return { refuse: lead + (n === "igId" ? "step \"" + f.step + "\" was not made: the test client has no connected Instagram account (igId is missing; 0 media read; " + (x.igReason || "no reason given by the connection") + "); connect an Instagram Professional account to the Facebook Page and connect it with the client Connect button" : n + " is missing (0 items read)") }; }
        }
        const dKind = readWithUser ? "user" : "page";
        if (x.scopes && Array.isArray(x.scopes[dKind]) && !x.scopes[dKind].includes(f.perm)) {
            return { refuse: lead + "the read that finds it belongs to " + f.perm + ", which the " + dKind + " token was not granted (" + x.scopes[dKind].length + " scopes held); no call was made; nothing invented" };
        }
        let res = seen[key];
        if (!res) {
            if (halt) { return { paused: haltPaused() }; }
            if (x.budget && x.budget.calls < 2) { return { paused: "paused: this request's call budget is used before " + key + " could be read; run it again to continue from the ledger" }; }
            const r = await doCall(f.perm, "read", dKind, readWithUser ? tokens.user : tokens.page, { step: f.step, method: "GET", path: f.path(targets), params: f.params(targets), counted: true, deriveFor: key });
            if (x.afterCall) { await x.afterCall("read"); }
            if (halt) { return { paused: haltPaused() }; }
            if (r.budget) { return { paused: "paused: this request's call budget is used before " + key + " could be read; run it again to continue from the ledger" }; }
            res = evalRead(f, r);
            if (res.ok && res.ids.length && !f.window) { keep(key, res); }
        }
        const where = "step \"" + f.step + "\" GET " + f.path(targets) + " -> HTTP " + res.status;
        if (!res.ok) { return { refuse: lead + where + ", Meta code " + (res.code === null || res.code === undefined ? "none" : res.code) + ": " + scrub(res.message).slice(0, 200) + " (0 items returned); nothing invented" }; }
        if (!res.items) { return { refuse: lead + where + ", Meta code none, 0 items returned; " + f.zero + "; nothing invented" }; }
        if (!res.ids.length) { return { refuse: lead + where + ", Meta code none, " + res.items + " items returned, but " + (f.list ? "none of the ids is a plain numeric id" : key === "pagePsid" || key === "igsid" ? "no conversation has another person with a plain numeric id" : "the first id is not a plain numeric id") + "; nothing invented" }; }
        if (f.window) {
            if (res.lastInboundMs === undefined) { return { refuse: lead + where + ", Meta code none, " + res.items + " items returned, but none of the last 5 messages of the chosen person says when it arrived (no message from that person with a time), so the 24 hour window cannot be proven; a real person must message again first; nothing invented" }; }
            if (nowMs() - res.lastInboundMs > WINDOW_MS) { return { refuse: lead + where + ", Meta code none, " + res.items + " items returned, but the newest message from that person arrived " + utcText(res.lastInboundMs) + " (" + easternText(res.lastInboundMs) + "), more than 23 hours ago (Meta's window is 24 hours; 1 hour is kept as a safety margin), so a reply would be at risk; a real person must message again first; nothing invented" }; }
            keep(key, res);
            targets[key + "LastInboundMs"] = res.lastInboundMs;
        }
        targets[key] = f.list ? res.ids : res.ids[0];
        x.err("FOUND " + key + " " + (f.window ? maskId(res.ids[0]) : f.list ? res.ids.join(",") : res.ids[0]) + " (" + res.items + " items from GET " + f.path(targets).replace(/[0-9]+/g, "{id}") + "); used because the request did not give it");
        return null;
    };

    for (const p of PLAN) {
        if (x.only && !x.only.includes(p.permission)) { continue; }
        if (paused) { break; }
        const s = led.stat(p.permission), q = required(p);
        const baseKind = p.token === "user" && tokens.user ? "user" : "page";
        // token_mode "user": every READ uses the Lead Sync user token; writes keep the token they always used
        const readKind = readWithUser ? "user" : baseKind;
        const tokenKind = p.reads.length ? readKind : baseKind;
        // the scope gate: a permission the token of its kind was not granted is never called and never counted (x.scopes = { page, user }, lists of names, or absent)
        const grantedNames = x.scopes && x.scopes[tokenKind];
        if (Array.isArray(grantedNames) && !grantedNames.includes(p.permission)) {
            const why = p.permission + " NOT counted: the " + tokenKind + " token was granted " + grantedNames.length + " scopes (" + (grantedNames.join(", ") || "none") + "); " + p.permission + " is absent; no call was made; reconnect through the login that asks for it";
            led.add({ type: "scope_missing", permission: p.permission, tokenKind, ncR: s.rOk, ncRU: s.rOkUser || 0, ncW: s.wOk, missing: p.permission, granted: grantedNames.length });
            led.add({ type: "blocked", permission: p.permission, reason: why }); problems.push(p.permission + ": " + why); x.err("REFUSED " + why); continue;
        }
        if (isDone(led, p)) { continue; }
        const token = tokenKind === "user" ? tokens.user : tokens.page;
        if (s.failed >= MAX_FAILURES_PER_PERMISSION && !x.moreFailures) {
            const why = s.failed + " failures already in the ledger (cap " + MAX_FAILURES_PER_PERMISSION + "); read them, fix the cause, then allow more failures";
            led.add({ type: "blocked", permission: p.permission, reason: why }); problems.push(p.permission + ": " + why); continue;
        }
        let thisRun = 0, consecutive = 0, rateHits = 0, stop = null;
        for (const kind of ["read", "write"]) {
            const need = kind === "read" ? q.r - credited(s, led.tokenMode).r : q.w - credited(s, led.tokenMode).w;
            if (need <= 0) { continue; }
            if (kind === "write" && !x.writesOn) {
                // no write is made, but the ids the writes will need are found now, so a read only run shows whether they exist
                let idNote = "";
                for (const n of p.write.need) {
                    const key = n.replace(/\[\]!?$/, "");
                    if (!FIND[key] || have(key)) { continue; }
                    const d = await deriveId(key);
                    if (d && d.paused) { paused = d.paused; break; }
                    if (d && d.refuse) { idNote = "; " + d.refuse; x.err("REFUSED " + p.permission + ": " + d.refuse); break; }
                }
                if (paused) { stop = paused; break; }
                stop = "writes not enabled (needs writes on and writesApproved true in the targets); " + need + " writes not made" + idNote; break;
            }
            const stepsNeeded = kind === "read" ? p.reads.filter((st) => !st.optional || st.need.every((k) => targets[k])) : [p.write];
            let derivedStop = null;
            for (const st of stepsNeeded) {
                for (const n of st.need) {
                    const key = n.replace(/\[\]!?$/, "");
                    if (!FIND[key] || have(key)) { continue; }
                    const d = await deriveId(key);
                    if (d) { derivedStop = d; break; }
                }
                if (derivedStop) { break; }
            }
            if (derivedStop && derivedStop.paused) { paused = derivedStop.paused; stop = paused; break; }
            if (derivedStop && derivedStop.refuse) { x.err("REFUSED " + p.permission + ": " + derivedStop.refuse); stop = derivedStop.refuse; break; }
            const missing = checkNeeds(p, kind, targets, need);
            if (missing.length) { stop = "targets are missing: " + missing.join(", "); break; }
            const steps = p.reads.filter((st) => !st.optional || st.need.every((k) => targets[k]));
            const useKind = kind === "read" ? readKind : baseKind;
            const useToken = useKind === "user" ? tokens.user : tokens.page;
            if (kind === "write" && x.scopes && Array.isArray(x.scopes[useKind]) && !x.scopes[useKind].includes(p.permission)) {
                stop = p.permission + " writes NOT made: the " + useKind + " token was granted " + x.scopes[useKind].length + " scopes and " + p.permission + " is absent; no call was made"; break;
            }
            const api = {
                last: "", lastPath: "",
                fail: (step, message) => { api.last = step; x.err("FAIL " + p.permission + " [" + step + "] " + scrub(message) + " | made " + led.stat(p.permission).made + ", failed " + (led.stat(p.permission).failed + 1)); led.add({ type: "call", permission: p.permission, kind, counted: true, step, method: "-", endpoint: "-", tokenKind: useKind, ok: false, httpStatus: 0, errorCode: null, errorMessage: message }); return { ok: false, status: 0, code: null, message }; },
                call: async (spec) => { api.last = spec.step; api.lastPath = spec.path; return doCall(p.permission, kind, useKind, useToken, spec); }
            };
            while ((kind === "read" ? q.r - credited(s, led.tokenMode).r : q.w - credited(s, led.tokenMode).w) > 0) {
                if (kind === "write" && p.write.window && Number.isFinite(targets[p.write.window + "LastInboundMs"]) && nowMs() - targets[p.write.window + "LastInboundMs"] > WINDOW_MS) {
                    stop = p.permission + " write NOT sent: the last message from that person arrived " + utcText(targets[p.write.window + "LastInboundMs"]) + ", more than 23 hours before now (" + utcText(nowMs()) + "), so the 24 hour window is too close to closing; no call was made; a real person must message again first"; break;
                }
                if (x.limit && thisRun >= x.limit) { stop = "paused at the limit of " + x.limit + " counted calls per permission"; break; }
                if (x.budget) {
                    const perWrite = p.write && p.write.calls ? p.write.calls : 1;
                    if (x.budget.calls < (kind === "write" ? perWrite : 1) || (kind === "write" && x.budget.writes <= 0)) {
                        paused = "paused: this request's budget is used (" + (kind === "write" && x.budget.writes <= 0 ? "writes" : "calls") + "); run it again to continue from the ledger";
                        stop = paused; break;
                    }
                    if (kind === "write") { x.budget.writes--; }
                }
                const k = kind === "read" ? s.rMade : s.wMade;
                const r = kind === "read"
                    ? await api.call({ step: steps[k % steps.length].name, method: "GET", path: steps[k % steps.length].path(targets), params: steps[k % steps.length].params(targets), counted: true })
                    : await p.write.run(targets, k, api);
                thisRun++;
                if (x.afterCall) { await x.afterCall(kind); }
                if (halt) { paused = haltPaused(); stop = paused; break; }
                if (r.budget) { paused = "paused: this request's call budget is used; run it again to continue from the ledger"; stop = paused; break; }
                if (r.ok) { consecutive = 0; rateHits = 0; continue; }
                if (RATE_LIMIT_CODES.has(r.code)) {
                    rateHits++;
                    const st = led.stat(p.permission);
                    if (x.rateStop) { stop = "rate limited (step \"" + api.last + "\", HTTP " + r.status + " code " + r.code + "); made " + st.made + ", failed " + st.failed + "; wait a few minutes, then run again"; break; }
                    if (rateHits > 3 || (st.failed >= MAX_FAILURES_PER_PERMISSION && !x.moreFailures)) { stop = "rate limited (step \"" + api.last + "\", HTTP " + r.status + " code " + r.code + "); made " + st.made + ", failed " + st.failed; break; }
                    await x.sleep(x.rateBackoffMs === undefined ? 30000 * Math.pow(2, rateHits - 1) : x.rateBackoffMs); continue;
                }
                if (kind === "write" && r.status === 0 && /^network:/.test(String(r.message))) { const st = led.stat(p.permission); stop = "a write's outcome is UNKNOWN (step \"" + api.last + "\": " + scrub(r.message).slice(0, 100) + "); it may have been posted. Check the test account by hand before running again; made " + st.made + ", failed " + st.failed; break; }
                consecutive++;
                if (!led.stat(p.permission).stepOk[api.last]) { const st = led.stat(p.permission); stop = (useKind === "user" && led.tokenMode === "user" ? "token_mode user: step \"" + api.last + "\" GET " + api.lastPath + " -> HTTP " + r.status + ", Meta code " + (r.code === null || r.code === undefined ? "none" : r.code) + ", 0 items returned with the USER token (this edge may not accept a user token); " : "") + "step \"" + api.last + "\" failed and has never succeeded (HTTP " + r.status + " code " + r.code + "); stopped so errors are not piled up; made " + st.made + ", failed " + st.failed; break; }
                if (consecutive >= 2) { stop = "2 failures in a row (last HTTP " + r.status + " code " + r.code + ")"; break; }
                if (led.stat(p.permission).failed >= MAX_FAILURES_PER_PERMISSION && !x.moreFailures) { stop = "reached " + MAX_FAILURES_PER_PERMISSION + " failures"; break; }
            }
            if (stop) { break; }
        }
        if (stop) {
            if (stop.startsWith("paused")) { led.add({ type: "note", permission: p.permission, note: stop }); }
            else { led.add({ type: "blocked", permission: p.permission, reason: stop }); problems.push(p.permission + ": " + stop); }
        }
    }
    return { problems, paused, halt };
}
