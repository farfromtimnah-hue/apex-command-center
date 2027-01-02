// Business System social numbers, stages 1 to 4 (approved 2026-12-28):
// daily saving, "Refresh now", numbers added by hand and the six channel cards.
//
// Walls: every query carries business_id, which the caller takes from the
// signed in user (never from the address or the body). Tokens stay here: they
// are sent to the platform in a header, never in a web address, a log, an
// error message or an answer to the browser.
//
// Honest states: a failed or refused request writes no number. Nothing here
// ever turns a failure into a zero.

import { insightsTick, missingNumbers, recentPosts, askAgain } from "./social-insights.mjs";
import { SOCIAL_CLIENT_BUSINESSES, CLIENT_STATS_WRITE_CAP, CLIENT_YOUTUBE_ROWS_LEFT, CLIENT_YOUTUBE_CALLS } from "./social-business.mjs";
import { youtubeSetUp, youtubeAccess, youtubePull, youtubeStart, youtubeCallback, youtubeDisconnect, youtubeDeleteData, youtubeKeep, youtubeTick, youtubeAskAgain, youtubeView } from "./social-youtube.mjs";

export const SOCIAL_GRAPH = "https://graph.facebook.com/v27.0";
export const SOCIAL_WRITE_CAP = 10000;          // rows_written a day for all social writing
export const SOCIAL_MANUAL_GAP_MS = 60000;      // "Refresh now": once a minute per channel
export const SOCIAL_STALE_MS = 48 * 3600000;    // Telegram alert after 2 days
const JOB = "daily_counts";
const DAILY_HOUR = 6;                           // Eastern
const RETRY_MINUTES = [5, 30, 120, 360];
const RATE_CODES = [4, 17, 32, 613, 80001, 80002];

// The platform's own names. "shown" is what the card prints, "goal" the number
// the follower goal counts.
export const SOCIAL_NETWORKS = {
    instagram: { hand: ["followers_count", "follows_count", "media_count"], shown: ["followers_count", "media_count"], goal: "followers_count" },
    facebook: { hand: ["followers_count", "fan_count"], shown: ["followers_count", "fan_count"], goal: "fan_count" },
    youtube: { hand: ["subscriberCount", "viewCount", "videoCount"], shown: ["subscriberCount", "viewCount"], goal: "subscriberCount" }
};
const CARD_ORDER = { instagram: 1, facebook: 2, youtube: 3 };

// ---- time -----------------------------------------------------------------
export function socialDay(ms) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}
function easternHour(ms) {
    return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(new Date(ms)));
}
// The next 6:00 AM Eastern after ms.
export function socialNextDaily(ms) {
    let t = Math.floor(ms / 3600000) * 3600000 + 3600000;
    for (let i = 0; i < 40; i++, t += 3600000) {
        if (easternHour(t) === DAILY_HOUR) { return t; }
    }
    return ms + 86400000;
}
function iso(ms) { return new Date(ms).toISOString(); }
function dayDiff(a, b) { return Math.round((Date.parse(a + "T00:00:00Z") - Date.parse(b + "T00:00:00Z")) / 86400000); }
function dayMinus(day, n) { return new Date(Date.parse(day + "T00:00:00Z") - n * 86400000).toISOString().slice(0, 10); }

// ---- write budget ----------------------------------------------------------
function written(res) {
    const m = (res && res.meta) || {};
    return Number(m.rows_written != null ? m.rows_written : m.changes) || 0;
}
function usageDay(ms) { return new Date(ms).toISOString().slice(0, 10); }   // D1 counts by the UTC day
// Apex's rows are counted in social_usage, exactly as before. A client business has its OWN daily count and its own
// smaller cap (social_usage_business): a client at its cap never touches Apex's budget, and Apex's use never a client's.
// Until migrations/social_client_connect.sql is applied the per business table is not there: every count then stays in
// social_usage as before (the client routes answer "Not available yet" until then, so no client reaches this).
const BUDGET_READY = new WeakMap();
export async function businessBudgetReady(env) {
    try {
        const hit = BUDGET_READY.get(env.DB);
        if (hit && Date.now() - hit < 60000) { return true; }
        const there = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'social_usage_business'").first();
        if (!there) { return false; }
        BUDGET_READY.set(env.DB, Date.now());
        return true;
    } catch (e) { return false; }
}
const isApex = (business) => business === undefined || business === null || business === "apex";
const capOf = (business) => (isApex(business) ? SOCIAL_WRITE_CAP : CLIENT_STATS_WRITE_CAP);
async function usedToday(env, ms, business) {
    if (!isApex(business) && await businessBudgetReady(env)) {
        const own = await env.DB.prepare("SELECT rows_written FROM social_usage_business WHERE business_id = ? AND day = ?").bind(business, usageDay(ms)).first();
        return own ? Number(own.rows_written) : 0;
    }
    const row = await env.DB.prepare("SELECT rows_written FROM social_usage WHERE day = ?").bind(usageDay(ms)).first();
    return row ? Number(row.rows_written) : 0;
}
async function addUsage(env, ms, rows, business) {
    if (!rows) { return; }
    if (!isApex(business) && await businessBudgetReady(env)) {
        await env.DB.prepare(
            "INSERT INTO social_usage_business (business_id, day, rows_written) VALUES (?, ?, ?) ON CONFLICT(business_id, day) DO UPDATE SET rows_written = rows_written + excluded.rows_written"
        ).bind(business, usageDay(ms), rows + 1).run();
        return;
    }
    // +1 for this row itself.
    await env.DB.prepare(
        "INSERT INTO social_usage (day, rows_written) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET rows_written = rows_written + excluded.rows_written"
    ).bind(usageDay(ms), rows + 1).run();
}

// ---- the platform ----------------------------------------------------------
async function graph(deps, token, path) {
    let res, data;
    try {
        const opts = { headers: { Authorization: "Bearer " + token } };
        if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) { opts.signal = AbortSignal.timeout(10000); }
        res = await deps.fetch(SOCIAL_GRAPH + path, opts);
        data = await res.json();
    } catch (e) {
        return { ok: false, kind: "error", code: res ? "http " + res.status + " unreadable" : (/abort|timeout/i.test(String(e && (e.name + " " + e.message))) ? "timeout" : "network") };
    }
    if (res.ok && data && !data.error) { return { ok: true, data: data }; }
    const c = data && data.error ? Number(data.error.code) : 0;
    const kind = c === 190 ? "auth" : (res.status === 429 || RATE_CODES.indexOf(c) !== -1 ? "rate" : "error");
    return { ok: false, kind: kind, code: c ? "meta " + c : "http " + res.status };
}

function sameName(a, b) { return String(a || "").toLowerCase() === String(b || "").replace(/^@/, "").toLowerCase(); }

// The Instagram account of this row, found by its own username only.
async function instagramAccount(deps, token, conn) {
    const found = (a) => a && /^\d+$/.test(String(a.id || "")) && sameName(a.username, conn.handle);
    if (conn.account_id && /^\d+$/.test(conn.account_id)) {
        const r = await graph(deps, token, "/" + conn.account_id + "?fields=id,username");
        if (r.ok && found(r.data)) { return { id: String(r.data.id) }; }
        if (!r.ok && (r.kind === "auth" || r.kind === "rate")) { return { error: r }; }
    }
    const assigned = await graph(deps, token, "/me/assigned_instagram_accounts?fields=id,username&limit=50");
    if (assigned.ok) {
        const hit = (assigned.data.data || []).filter(found)[0];
        if (hit) { return { id: String(hit.id) }; }
    } else if (assigned.kind !== "error") { return { error: assigned }; }
    const pages = await graph(deps, token, "/me/accounts?fields=instagram_business_account%7Bid,username%7D&limit=50");
    if (pages.ok) {
        const hit = (pages.data.data || []).map((p) => p && p.instagram_business_account).filter(found)[0];
        if (hit) { return { id: String(hit.id) }; }
    }
    // A list that could not be read is a failure, not "this account is absent".
    if (!assigned.ok) { return { error: assigned }; }
    if (!pages.ok) { return { error: pages }; }
    return { absent: true };
}

function count(v) { return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null; }

async function instagramPull(deps, token, conn) {
    const account = await instagramAccount(deps, token, conn);
    if (!account.id) { return account; }
    const fields = SOCIAL_NETWORKS.instagram.hand;
    const numbers = {};
    const all = await graph(deps, token, "/" + account.id + "?fields=" + fields.join(","));
    if (all.ok) {
        fields.forEach((f) => { const n = count(all.data[f]); if (n !== null) { numbers[f] = n; } });
    } else if (all.kind !== "error") {
        return { error: all };
    } else {
        // One refused name must not lose the others.
        for (const f of fields) {
            const one = await graph(deps, token, "/" + account.id + "?fields=" + f);
            if (!one.ok) { if (one.kind !== "error") { return { error: one }; } continue; }
            const n = count(one.data[f]);
            if (n !== null) { numbers[f] = n; }
        }
    }
    if (!Object.keys(numbers).length) { return { error: all.ok ? { kind: "error", code: "no numbers" } : all }; }
    return { id: account.id, numbers: numbers, unavailable: fields.filter((f) => !(f in numbers)) };
}

// The Facebook Page of this row, by its exact name, with the Page's own token.
// Page numbers can only be read with that token. It is never saved.
async function facebookPage(deps, token, conn) {
    // A connection made on the Connect screen holds the Page's OWN token (token_kind "page"): it is this Page and cannot list Pages.
    if (conn.token_kind === "page" && conn.sealed_token && /^\d+$/.test(String(conn.account_id || ""))) { return { id: String(conn.account_id), token: token }; }
    let after = "";
    for (let i = 0; i < 5; i++) {
        const r = await graph(deps, token, "/me/accounts?fields=id,name,access_token&limit=50" + after);
        if (!r.ok) { return { error: r }; }
        const hit = (r.data.data || []).filter((p) => p && /^\d+$/.test(String(p.id || "")) &&
            (String(p.id) === conn.account_id || String(p.name || "").trim().toLowerCase() === String(conn.name).toLowerCase()))[0];
        if (hit) { return { id: String(hit.id), token: hit.access_token || token }; }
        const next = r.data.paging && r.data.paging.next && r.data.paging.cursors && r.data.paging.cursors.after;
        if (!next) { break; }
        after = "&after=" + encodeURIComponent(next);
    }
    return { absent: true };
}

async function facebookPull(deps, token, conn) {
    const page = await facebookPage(deps, token, conn);
    if (!page.id) { return page; }
    const fields = SOCIAL_NETWORKS.facebook.hand;
    const numbers = {};
    let failed = null;
    for (const f of fields) {
        const one = await graph(deps, page.token, "/" + page.id + "?fields=" + f);
        if (!one.ok) { if (one.kind !== "error") { return { error: one }; } failed = one; continue; }
        const n = count(one.data[f]);
        if (n !== null) { numbers[f] = n; }
    }
    if (!Object.keys(numbers).length) { return { error: failed || { kind: "error", code: "no numbers" } }; }
    return { id: page.id, numbers: numbers, unavailable: fields.filter((f) => !(f in numbers)) };
}

// One adapter per network.
const ADAPTERS = { instagram: instagramPull, facebook: facebookPull, youtube: youtubePull };

// Apex's own channels use one Worker secret, SOCIAL_META_TOKEN (the Instagram
// feed keeps its own). Any other business has only its own sealed token, so
// Apex's token can never read for a client.
function hasCredential(env, conn) {
    if (!ADAPTERS[conn.network]) { return false; }
    // YouTube has its own sign in per channel; Apex's Meta token never applies.
    if (conn.network === "youtube") { return youtubeSetUp(env) && !!conn.sealed_refresh; }
    if (conn.business_id === "apex") { return !!(env.SOCIAL_META_TOKEN || conn.sealed_token); }
    return !!conn.sealed_token;
}
async function credential(env, deps, conn) {
    if (conn.network === "youtube") { return await youtubeAccess(env, deps, conn); }
    if (conn.sealed_token) { return await deps.open(env, conn.sealed_token); }
    return conn.business_id === "apex" ? env.SOCIAL_META_TOKEN : null;
}

// ---- one channel -----------------------------------------------------------
// Returns "updated", "failed", "rate", "needs_reconnect", "not_connected" or
// "gone" (disconnected meanwhile: nothing more may be written).
async function syncConnection(env, deps, conn, ms) {
    let out;
    try {
        const token = await credential(env, deps, conn);
        out = await ADAPTERS[conn.network](deps, token, conn);
        // A refused sign in is retried once before "Needs reconnect".
        if (out.error && out.error.kind === "auth") { out = await ADAPTERS[conn.network](deps, token, conn); }
    } catch (e) {
        out = { error: (e && e.social) || { kind: "error", code: "internal" } };
        console.log("social numbers: " + String(conn.network) + " sync for connection " + String(conn.id).slice(0, 60) + " failed (" + String(out.error.kind) + ", " + String(out.error.code).replace(/[^A-Za-z0-9 _.:-]/g, "").slice(0, 60) + (e && !e.social ? ", " + String(e.name || "Error").slice(0, 30) : "") + ")");
    }
    // Disconnected while Google was answering: nothing is written back.
    if (conn.network === "youtube") {
        const now = await env.DB.prepare("SELECT sealed_refresh FROM social_connection WHERE id = ? AND business_id = ?").bind(conn.id, conn.business_id).first();
        if (!now || now.sealed_refresh !== conn.sealed_refresh) { return "gone"; }
    }
    const at = iso(ms);
    const statements = [];
    let result;
    if (out.numbers) {
        result = "updated";
        const day = socialDay(ms);
        for (const metric of Object.keys(out.numbers)) {
            // Only a new or changed value is written.
            statements.push(env.DB.prepare(
                "INSERT INTO social_metric_daily (business_id, connection_id, metric, breakdown, part, day, value, kind, source, fetched_at) " +
                "VALUES (?, ?, ?, '', '', ?, ?, 'total', 'api', ?) " +
                "ON CONFLICT(business_id, connection_id, metric, breakdown, part, day, source) " +
                "DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at WHERE social_metric_daily.value <> excluded.value"
            ).bind(conn.business_id, conn.id, metric, day, out.numbers[metric], at));
        }
        statements.push(env.DB.prepare(
            "UPDATE social_connection SET state = 'connected', account_id = ?, unavailable = ?, last_success_at = ?, last_attempt_at = ?, " +
            "fail_since = NULL, alerted_at = NULL, last_error = NULL WHERE id = ? AND business_id = ?"
        ).bind(out.id, out.unavailable.join(","), at, at, conn.id, conn.business_id));
    } else {
        let state, error;
        if (out.absent) {
            state = conn.last_success_at ? "needs_reconnect" : "not_connected";
            result = state;
            error = "account not visible to the token";
        } else if (out.error.kind === "auth") {
            state = result = "needs_reconnect";
            error = out.error.code;
        } else {
            state = "failed";
            result = out.error.kind === "rate" ? "rate" : "failed";
            error = out.error.code;
        }
        const failSince = state === "not_connected" ? null : (conn.fail_since || at);
        statements.push(env.DB.prepare(
            "UPDATE social_connection SET state = ?, last_attempt_at = ?, fail_since = ?, last_error = ? WHERE id = ? AND business_id = ?"
        ).bind(state, at, failSince, error, conn.id, conn.business_id));
    }
    const done = await env.DB.batch(statements);
    await addUsage(env, ms, done.reduce((n, r) => n + written(r), 0), conn.business_id);
    return result;
}

async function scheduleNext(env, conn, job, result, ms) {
    if (result === "gone") { return; }
    let tries = 0, next = socialNextDaily(ms);
    if (result === "failed" || result === "rate") {
        tries = ((job && job.tries) || 0) + 1;
        next = ms + RETRY_MINUTES[Math.min(tries, RETRY_MINUTES.length) - 1] * 60000;
    }
    const res = await env.DB.prepare(
        "INSERT INTO social_job (id, business_id, connection_id, job, tries, next_run_at, last_error) VALUES (?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(business_id, connection_id, job) DO UPDATE SET tries = excluded.tries, next_run_at = excluded.next_run_at, last_error = excluded.last_error"
    ).bind(conn.id + ":" + JOB, conn.business_id, conn.id, JOB, tries, iso(next), tries ? result : null).run();
    await addUsage(env, ms, written(res), conn.business_id);
}

function syncOn(env) { return env.SOCIAL_SYNC_ENABLED === "1"; }

const KIT = {
    cap: SOCIAL_WRITE_CAP, graph, written, usedToday, addUsage, credential, hasCredential,
    target: (deps, token, conn) => conn.network === "facebook" ? facebookPage(deps, token, conn) : instagramAccount(deps, token, conn)
};
// The same kit for one client business: its own count and its own cap.
const kitFor = (business) => (isApex(business) ? KIT : Object.assign({}, KIT, {
    cap: CLIENT_STATS_WRITE_CAP, youtubeLeft: CLIENT_YOUTUBE_ROWS_LEFT, youtubeCalls: CLIENT_YOUTUBE_CALLS,
    usedToday: (env, ms) => usedToday(env, ms, business),
    addUsage: (env, ms, rows) => addUsage(env, ms, rows, business)
}));
// For the client YouTube connect (worker/social-youtube-connect.mjs): the budget of one business, passed in by worker/index.js.
export const socialKitFor = kitFor;
// A client business's numbers wait whenever Apex has a post going out (or just had one), so they can never take a
// request Apex's own publishing needs. Also false until migrations/social_client_connect.sql is applied.
async function clientWorkAllowed(env, ms) {
    if (!(await businessBudgetReady(env))) { return false; }
    try {
        const busy = await env.DB.prepare("SELECT 1 x FROM sched_item WHERE business_id = ? AND ((status IN ('scheduled', 'preparing', 'retry') AND scheduled_for_ms <= ?) OR status = 'publishing') LIMIT 1").bind("apex", ms + 15 * 60000).first();
        if (busy) { return false; }
    } catch (e) { console.log("social tick: the scheduler tables are not there, nothing to wait for"); }
    return true;
}

// ---- the five minute tick ---------------------------------------------------
export async function socialTick(env, ms, deps) {
    // The YouTube permission check and its deletions run even with saving off.
    // Its own catch: a YouTube fault must never stop the Instagram and Facebook work.
    let kept = [];
    try { kept = await youtubeKeep(env, deps, KIT, ms, kitFor); } catch (e) { console.log("social youtube check failed: " + (e && e.name)); }
    if (!syncOn(env)) { return { off: true, youtube_kept: kept }; }
    // Apex's own channels first, exactly as before. Then, only when Apex has no post going out, at most one channel of each
    // listed client business: with that business's own sealed token, its own count and its own cap. One failing never stops the next.
    const conns = (await env.DB.prepare("SELECT * FROM social_connection WHERE business_id = ? ORDER BY id").bind("apex").all()).results || [];
    const jobs = (await env.DB.prepare("SELECT business_id, connection_id, tries, next_run_at FROM social_job WHERE job = ?").bind(JOB).all()).results || [];
    const ran = [];
    let used = null;
    for (const conn of conns) {
        if (ran.length >= 6 || !hasCredential(env, conn)) { continue; }
        const job = jobs.filter((j) => j.business_id === conn.business_id && j.connection_id === conn.id)[0];
        if (job && Date.parse(job.next_run_at) > ms) { continue; }
        if (used === null) { used = await usedToday(env, ms); }
        if (used >= SOCIAL_WRITE_CAP) { break; }
        const result = await syncConnection(env, deps, conn, ms);
        await scheduleNext(env, conn, job, result, ms);
        ran.push({ id: conn.id, result: result });
        used = await usedToday(env, ms);
    }
    await staleAlerts(env, ms, deps);
    // A channel is only looked into once the daily count has reached it.
    const fresh = ran.length
        ? (await env.DB.prepare("SELECT * FROM social_connection WHERE business_id = ? ORDER BY id").bind("apex").all()).results || []
        : conns;
    // Meta's post numbers and YouTube's reports are separate steps.
    const insights = await insightsTick(env, deps, KIT, fresh.filter((c) => c.network !== "youtube"), ms);
    let youtube = null;
    try { youtube = await youtubeTick(env, deps, KIT, fresh, ms); } catch (e) { console.log("social youtube step failed: " + (e && e.name)); }
    const clients = [];
    try {
        if (await clientWorkAllowed(env, ms)) {
            for (const business of SOCIAL_CLIENT_BUSINESSES) {
                try { clients.push(await clientTick(env, deps, business, jobs, ms)); }
                catch (e) { console.log("social client step failed: " + (e && e.name)); }
            }
        }
    } catch (e) { console.log("social client steps failed: " + (e && e.name)); }
    return { ran: ran, insights: insights, youtube: youtube, clients: clients };
}

// One client business's turn in the tick: at most one channel's daily numbers, then its own post numbers.
async function clientTick(env, deps, business, jobs, ms) {
    const kit = kitFor(business);
    const conns = (await env.DB.prepare("SELECT * FROM social_connection WHERE business_id = ? AND network IN ('facebook', 'instagram', 'youtube') ORDER BY id").bind(business).all()).results || [];
    if (!conns.length) { return { business: "client", ran: 0 }; }
    const hasYoutube = conns.some((c) => c.network === "youtube");
    let ran = 0;
    for (const conn of conns) {
        if (ran >= 1 || !hasCredential(env, conn) || conn.state === "needs_reconnect") { continue; }
        const job = jobs.filter((j) => j.business_id === conn.business_id && j.connection_id === conn.id)[0];
        if (job && Date.parse(job.next_run_at) > ms) { continue; }
        if (await kit.usedToday(env, ms) >= kit.cap) { break; }
        const result = await syncConnection(env, deps, conn, ms);
        await scheduleNext(env, conn, job, result, ms);
        ran++;
    }
    if (ran) { return { business: "client", ran }; }
    // Meta's post numbers and YouTube's reports are separate steps, each with this business's own token, count and cap.
    // Its own catch: a failing YouTube channel never stops the Facebook and Instagram numbers, or the next business.
    const insights = await insightsTick(env, deps, kit, conns.filter((c) => c.network !== "youtube"), ms);
    if (!hasYoutube) { return { business: "client", ran, insights: insights.length }; }
    let youtube = null;
    try { youtube = await youtubeTick(env, deps, kit, conns, ms); } catch (e) { console.log("social client youtube step failed: " + (e && e.name)); }
    return { business: "client", ran, insights: insights.length, youtube: youtube ? youtube.result : null };
}

// Once per outage: a channel that worked, or has been failing, and has had no
// good update for 2 days.
async function staleAlerts(env, ms, deps) {
    const rows = (await env.DB.prepare(
        "SELECT id, business_id, network, name, last_success_at, fail_since FROM social_connection WHERE business_id = ? AND alerted_at IS NULL AND COALESCE(last_success_at, fail_since) <= ?"
    ).bind("apex", iso(ms - SOCIAL_STALE_MS)).all()).results || [];   // Apex's own channels only: a client's channel never alerts Apex staff
    for (const row of rows) {
        const claim = await env.DB.prepare("UPDATE social_connection SET alerted_at = ? WHERE id = ? AND business_id = ? AND alerted_at IS NULL")
            .bind(iso(ms), row.id, row.business_id).run();
        if (!claim.meta || claim.meta.changes !== 1) { continue; }
        await addUsage(env, ms, written(claim));
        await deps.notify(env, "Apex social: " + row.network + " \"" + row.name + "\" (business " + row.business_id + ") has not updated for 2 days.");
    }
}

// ---- the screen --------------------------------------------------------------
function connections(env, businessId) {
    return env.DB.prepare(
        "SELECT id, business_id, network, account_key, language, name, handle, account_id, sealed_token, sealed_refresh, scopes, state, unavailable, last_success_at, last_attempt_at, last_error " +
        "FROM social_connection WHERE business_id = ?"
    ).bind(businessId).all().then((r) => (r.results || []).sort((a, b) =>
        (CARD_ORDER[a.network] - CARD_ORDER[b.network]) || (a.language === "pt" ? -1 : 1)));
}

// Newest value of each metric; the platform's number beats the hand one for the same day.
function latest(rows) {
    const out = {};
    for (const r of rows) {
        const cur = out[r.metric];
        if (!cur || r.day > cur.day || (r.day === cur.day && r.source === "api")) { out[r.metric] = r; }
    }
    return out;
}
// Change against the value saved 7 to 10 days before the newest one.
function change(rows, metric, newest) {
    if (!newest) { return null; }
    const from = dayMinus(newest.day, 10), to = dayMinus(newest.day, 7);
    const older = latest(rows.filter((r) => r.metric === metric && r.day >= from && r.day <= to))[metric];
    return older ? { value: newest.value - older.value, days: dayDiff(newest.day, older.day) } : null;
}

export async function socialCards(env, businessId, ms) {
    const conns = await connections(env, businessId);
    const goals = (await env.DB.prepare(
        "SELECT id, network, inputs, threshold, sentence_pt, sentence_en, reached_pt, reached_en FROM social_rule " +
        "WHERE kind = 'goal' AND active = 1 AND business_id IN ('*', ?) ORDER BY network, threshold"
    ).bind(businessId).all()).results || [];
    const missing = await missingNumbers(env, businessId);
    const notes = (await env.DB.prepare(
        "SELECT id, connection_id, body, author, created_at, updated_at, edited_by FROM social_note WHERE business_id = ? ORDER BY created_at DESC LIMIT 200"
    ).bind(businessId).all()).results || [];
    const channels = [];
    for (const conn of conns) {
        const net = SOCIAL_NETWORKS[conn.network];
        if (!net) { continue; }
        const rows = (await env.DB.prepare(
            "SELECT metric, day, value, source FROM social_metric_daily WHERE business_id = ? AND connection_id = ? AND metric IN (" +
            net.hand.map(() => "?").join(",") + ") AND breakdown = '' ORDER BY day DESC LIMIT 400"
        ).bind(businessId, conn.id, ...net.hand).all()).results || [];
        const now = latest(rows);
        // No change line for YouTube: it would be a number Apex works out itself.
        const delta = conn.network === "youtube" ? null : change(rows, net.hand[0], now[net.hand[0]]);
        const canRefresh = hasCredential(env, conn);
        let state = conn.state;
        if (state === "connected" && !delta && conn.network !== "youtube") { state = "collecting"; }
        const goal = goals.filter((g) => g.network === conn.network && g.inputs === net.goal)
            .filter((g, i, all) => i === all.length - 1 || !now[g.inputs] || now[g.inputs].value < g.threshold)[0];
        channels.push({
            id: conn.id, network: conn.network, language: conn.language, name: conn.name,
            state: state,
            updated_at: conn.last_success_at,
            tried_at: conn.last_attempt_at,
            last_error: (conn.state === "failed" || conn.state === "needs_reconnect") && conn.last_error ? String(conn.last_error).replace(/[^A-Za-z0-9 _.:-]/g, "").slice(0, 60) : null,
            can_refresh: canRefresh,
            numbers: net.shown.map((m) => ({
                metric: m,
                value: now[m] ? now[m].value : null,
                day: now[m] ? now[m].day : null,
                source: now[m] ? now[m].source : null,
                unavailable: String(conn.unavailable || "").split(",").indexOf(m) !== -1
            })),
            saved_day: Object.keys(now).map((m) => now[m].day).sort().pop() || null,
            change: delta,
            goal: goal ? {
                metric: goal.inputs, target: goal.threshold,
                value: now[goal.inputs] ? now[goal.inputs].value : null,
                reached: !!now[goal.inputs] && now[goal.inputs].value >= goal.threshold,
                label_pt: goal.sentence_pt, label_en: goal.sentence_en,
                reached_pt: goal.reached_pt, reached_en: goal.reached_en
            } : null,
            hand_metrics: net.hand,
            missing: missing[conn.id] || { refused: [], held: [] },
            posts: await recentPosts(env, businessId, conn, ms),
            youtube: conn.network === "youtube" ? await youtubeView(env, businessId, conn, ms) : undefined,
            notes: notes.filter((n) => n.connection_id === conn.id)
                .map((n) => ({ id: n.id, body: n.body, author: n.author, created_at: n.created_at, updated_at: n.updated_at, edited_by: n.edited_by }))
        });
    }
    // Join page visits belong to Apex only. Not being able to read them never hides the channel cards.
    let visits = null;
    if (businessId === "apex") {
        try { visits = await visitSummary(env, ms); }
        catch (e) { console.log("visit summary failed: " + (e && e.message)); }
    }
    return { channels: channels, today: socialDay(ms), sync_on: syncOn(env), visits: visits };
}

// "Refresh now": one channel, or all of this business's channels.
export async function socialRefresh(env, businessId, connectionId, ms, deps) {
    let conns = await connections(env, businessId);
    if (connectionId) {
        conns = conns.filter((c) => c.id === connectionId);
        if (!conns.length) { return null; }
    }
    const results = [];
    for (const conn of conns) {
        if (!hasCredential(env, conn)) { results.push({ id: conn.id, result: "not_available" }); continue; }
        if (!syncOn(env) || await usedToday(env, ms, businessId) >= capOf(businessId)) { results.push({ id: conn.id, result: "paused" }); continue; }
        // The claim is one statement, so two taps at once cannot both run.
        const claim = await env.DB.prepare(
            "UPDATE social_connection SET last_manual_at = ? WHERE id = ? AND business_id = ? AND (last_manual_at IS NULL OR last_manual_at <= ?)"
        ).bind(iso(ms), conn.id, businessId, iso(ms - SOCIAL_MANUAL_GAP_MS)).run();
        if (!claim.meta || claim.meta.changes !== 1) {
            const row = await env.DB.prepare("SELECT last_manual_at FROM social_connection WHERE id = ? AND business_id = ?").bind(conn.id, businessId).first();
            const wait = row ? Math.ceil((Date.parse(row.last_manual_at) + SOCIAL_MANUAL_GAP_MS - ms) / 1000) : 60;
            results.push({ id: conn.id, result: "too_soon", wait: Math.max(1, wait) });
            continue;
        }
        await addUsage(env, ms, written(claim), businessId);
        const result = await syncConnection(env, deps, conn, ms);
        const job = await env.DB.prepare("SELECT tries FROM social_job WHERE business_id = ? AND connection_id = ? AND job = ?")
            .bind(businessId, conn.id, JOB).first();
        await scheduleNext(env, conn, job, result, ms);
        // The post numbers follow on the next five minute tick.
        if (result === "updated") { await (conn.network === "youtube" ? youtubeAskAgain : askAgain)(env, kitFor(businessId), conn, ms); }
        results.push({ id: conn.id, result: result === "gone" ? "not_connected" : result });
    }
    return { results: results };
}

// ---- YouTube connect and disconnect -------------------------------------------
export function socialYoutubeStart(env, businessId, connectionId, who, ms, posting) {
    return youtubeStart(env, businessId, connectionId, who, ms, posting);
}
export async function socialYoutubeCallback(env, deps, query, ms) {
    const out = await youtubeCallback(env, deps, KIT, query, ms);
    // Show numbers at once. A fault here does not undo the connection.
    if (out.result === "ok") {
        try {
            const conn = await env.DB.prepare("SELECT business_id FROM social_connection WHERE id = ?").bind(out.connection).first();
            await socialRefresh(env, conn.business_id, out.connection, ms, deps);
        } catch (e) { console.log("youtube first read failed: " + (e && e.name)); }
    }
    return out;
}
export function socialYoutubeDisconnect(env, businessId, connectionId, ms, deps) {
    // The staff button: the same steps as the client button, with the scheduled videos and their files deleted as privacy.html says.
    return youtubeDisconnect(env, deps, KIT, businessId, connectionId, ms, { scheduled: true });
}

// ---- numbers added by hand ----------------------------------------------------
function handTarget(conns, body) {
    const conn = body && conns.filter((c) => c.id === body.connection_id)[0];
    if (!conn) { return { status: 404 }; }
    if (SOCIAL_NETWORKS[conn.network].hand.indexOf(body.metric) === -1) { return { status: 400, pt: "Escolha qual número é.", en: "Choose which number it is." }; }
    const day = String(body.day || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day + "T00:00:00Z")) ||
        new Date(day + "T00:00:00Z").toISOString().slice(0, 10) !== day || day < "2015-01-01") {
        return { status: 400, pt: "Escolha a data.", en: "Choose the date." };
    }
    return { conn: conn, day: day, metric: body.metric };
}

export async function socialHandSave(env, businessId, body, ms) {
    const hit = handTarget(await connections(env, businessId), body);
    if (!hit.conn) { return hit; }
    if (hit.day > socialDay(ms)) { return { status: 400, pt: "A data não pode ser no futuro.", en: "The date cannot be in the future." }; }
    const text = String(body.value == null ? "" : body.value).trim();
    if (!/^(\d{1,10}|\d{1,3}(,\d{3}){1,3})$/.test(text)) { return { status: 400, pt: "Digite um número inteiro, como 1,250.", en: "Type a whole number, like 1,250." }; }
    const value = Number(text.replace(/,/g, ""));
    const res = await env.DB.prepare(
        "INSERT INTO social_metric_daily (business_id, connection_id, metric, breakdown, part, day, value, kind, source, fetched_at) " +
        "VALUES (?, ?, ?, '', '', ?, ?, 'total', 'hand', ?) " +
        "ON CONFLICT(business_id, connection_id, metric, breakdown, part, day, source) DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at"
    ).bind(businessId, hit.conn.id, hit.metric, hit.day, value, iso(ms)).run();
    await addUsage(env, ms, written(res));
    const api = await env.DB.prepare(
        "SELECT value FROM social_metric_daily WHERE business_id = ? AND connection_id = ? AND metric = ? AND breakdown = '' AND part = '' AND day = ? AND source = 'api'"
    ).bind(businessId, hit.conn.id, hit.metric, hit.day).first();
    return { status: 200, saved: true, platform_shown: !!api };
}

export async function socialHandRemove(env, businessId, body, ms) {
    const hit = handTarget(await connections(env, businessId), body);
    if (!hit.conn) { return hit; }
    const res = await env.DB.prepare(
        "DELETE FROM social_metric_daily WHERE business_id = ? AND connection_id = ? AND metric = ? AND breakdown = '' AND part = '' AND day = ? AND source = 'hand'"
    ).bind(businessId, hit.conn.id, hit.metric, hit.day).run();
    await addUsage(env, ms, written(res));
    return { status: 200, removed: written(res) > 0 };
}

// ---- "Our notes": written by admins, never a number from a platform -----------
export const SOCIAL_NOTE_MAX = 2000;
function noteText(body) {
    const text = String((body && body.text) || "").replace(/\r\n?/g, "\n").trim();
    if (!text) { return { status: 400, pt: "Escreva a anotação.", en: "Write the note." }; }
    if (text.length > SOCIAL_NOTE_MAX) { return { status: 400, pt: "A anotação é longa demais (máximo 2,000 letras).", en: "The note is too long (2,000 characters at most)." }; }
    return { text: text };
}
// A new note needs connection_id; an edit needs id.
export async function socialNoteSave(env, businessId, body, ms, author) {
    const clean = noteText(body);
    if (!clean.text) { return clean; }
    if (body.id !== undefined && body.id !== null && body.id !== "") {
        const res = await env.DB.prepare("UPDATE social_note SET body = ?, updated_at = ?, edited_by = ? WHERE id = ? AND business_id = ?")
            .bind(clean.text, iso(ms), author, String(body.id), businessId).run();
        return written(res) ? { status: 200, saved: true } : { status: 404 };
    }
    const conn = (await connections(env, businessId)).filter((c) => c.id === body.connection_id)[0];
    if (!conn) { return { status: 404 }; }
    await env.DB.prepare("INSERT INTO social_note (id, business_id, connection_id, body, author, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), businessId, conn.id, clean.text, author, iso(ms)).run();
    return { status: 200, saved: true };
}
export async function socialNoteRemove(env, businessId, body) {
    const res = await env.DB.prepare("DELETE FROM social_note WHERE id = ? AND business_id = ?").bind(String((body && body.id) || ""), businessId).run();
    return written(res) ? { status: 200, removed: true } : { status: 404 };
}

// ---- first party visit counter for the join pages (2026-12-28) --------------
// What is stored: one number per day (America/New_York), channel, step and
// language. Nothing about the visitor: no name, IP address, browser text or web
// address is ever written. The caller's browser text is read once, to skip
// obvious robots, and thrown away. "Subscribed" is not counted here: it is read
// from the paid sign ups Apex already keeps (billing_signups).
export const VISIT_CHANNELS = ["website", "signin", "ig", "igbr", "fb", "fbbr", "yt", "ytbr", "li"];
export const VISIT_STEPS = ["join", "pay"];
export const VISIT_PAGES = ["link", "pay_page", "join_page", "affiliate"];   // second table, site_page_visit_daily (2027-01-01)
export const VISIT_DAY_CAP = 5000;              // counted visits a day, all channels: the most rows this can write
export const VISIT_ORIGIN = "https://apex.resonateai.online";
const BOTS = /bot|crawl|spider|slurp|preview|headless|lighthouse|pingdom|monitor|facebookexternalhit|whatsapp|curl|wget|python|node-fetch|axios/i;

// What join/pay.js writes on the sign up (affiliate_via), back to the channel code.
const VIA = {
    "website": "website", "website:signin": "signin", "Instagram": "ig", "Instagram BR": "igbr", "Facebook": "fb",
    "Facebook BR": "fbbr", "YouTube": "yt", "YouTube BR": "ytbr", "LinkedIn": "li"
};

// POST /api/visit { channel, step, language }. Always the same empty answer, so
// it tells a caller nothing. limited(): the Worker's in memory limit per address.
export async function visitCount(request, env, ms, limited) {
    const done = new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": VISIT_ORIGIN, "Vary": "Origin" } });
    try {
        if (request.headers.get("Origin") !== VISIT_ORIGIN) { return done; }
        const agent = request.headers.get("User-Agent") || "";
        if (!agent || BOTS.test(agent)) { return done; }
        if (limited && limited()) { return done; }
        if (Number(request.headers.get("Content-Length") || 0) > 200) { return done; }
        const text = await request.text();
        if (text.length > 200) { return done; }
        const body = JSON.parse(text);
        const isPage = !!body && VISIT_PAGES.indexOf(body.step) !== -1;
        if (!body || VISIT_CHANNELS.indexOf(body.channel) === -1 || (VISIT_STEPS.indexOf(body.step) === -1 && !isPage) || (body.language !== "en" && body.language !== "pt")) { return done; }
        const day = socialDay(ms);
        if (isPage) {
            await env.DB.prepare(
                "INSERT INTO site_page_visit_daily (day, channel, page, language, count) SELECT ?, ?, ?, ?, 1 " +
                "WHERE (SELECT COALESCE(SUM(count), 0) FROM site_page_visit_daily WHERE day = ?) < ? " +
                "ON CONFLICT(day, channel, page, language) DO UPDATE SET count = count + 1"
            ).bind(day, body.channel, body.step, body.language, day, VISIT_DAY_CAP).run();
            return done;
        }
        await env.DB.prepare(
            "INSERT INTO site_visit_daily (day, channel, step, language, count) SELECT ?, ?, ?, ?, 1 " +
            "WHERE (SELECT COALESCE(SUM(count), 0) FROM site_visit_daily WHERE day = ?) < ? " +
            "ON CONFLICT(day, channel, step, language) DO UPDATE SET count = count + 1"
        ).bind(day, body.channel, body.step, body.language, day, VISIT_DAY_CAP).run();
    } catch (e) {
        console.log("visit count failed: " + (e && e.message));
    }
    return done;
}

// Per channel, the last 7 and 30 days (today included), from the day counting started.
export async function visitSummary(env, ms) {
    const today = socialDay(ms);
    const start = await env.DB.prepare("SELECT day FROM site_visit_start WHERE id = 1").first();
    if (!start) { return null; }
    const since = (n) => { const d = dayMinus(today, n - 1); return d > start.day ? d : start.day; };
    const from7 = since(7), from30 = since(30);
    const zero = () => ({ join: 0, pay: 0, subscribed: 0, link: 0, pay_page: 0, join_page: 0, affiliate: 0 });
    const channels = VISIT_CHANNELS.map((id) => ({ id: id, d7: zero(), d30: zero() }));
    const add = (id, day, key, n) => {
        const c = channels.find((x) => x.id === id);
        if (!c || day < from30 || day > today) { return; }
        c.d30[key] += n;
        if (day >= from7) { c.d7[key] += n; }
    };
    const visits = (await env.DB.prepare(
        "SELECT day, channel, step, SUM(count) AS n FROM site_visit_daily WHERE day >= ? GROUP BY day, channel, step"
    ).bind(from30).all()).results || [];
    for (const r of visits) {
        if (VISIT_STEPS.indexOf(r.step) !== -1) { add(r.channel, r.day, r.step, Number(r.n)); }
    }
    // The page counts (link, pay page, regular join page, affiliate page): a second table. Never hides the rest if it cannot be read.
    try {
        const pages = (await env.DB.prepare(
            "SELECT day, channel, page, SUM(count) AS n FROM site_page_visit_daily WHERE day >= ? GROUP BY day, channel, page"
        ).bind(from30).all()).results || [];
        for (const r of pages) { if (VISIT_PAGES.indexOf(r.page) !== -1) { add(r.channel, r.day, r.page, Number(r.n)); } }
    } catch (e) { console.log("page visit summary failed: " + (e && e.message)); }
    // Paid on the web: a live Stripe checkout that was paid. 'failed' is paid too (the account could not be made).
    // One day of slack on the query; the exact Eastern day is checked in add().
    const paid = (await env.DB.prepare(
        "SELECT affiliate_via, created_at FROM billing_signups WHERE kind = 'signup' AND livemode = 1 AND state IN ('paid', 'fulfilling', 'done', 'failed') " +
        "AND checkout_session_id IS NOT NULL AND affiliate_via IS NOT NULL AND created_at >= ?"
    ).bind(dayMinus(from30, 1)).all()).results || [];
    for (const r of paid) {
        const at = Date.parse(r.created_at);
        if (Number.isFinite(at) && Object.prototype.hasOwnProperty.call(VIA, r.affiliate_via)) { add(VIA[r.affiliate_via], socialDay(at), "subscribed", 1); }
    }
    return { start: start.day, channels: channels };
}
