// Business System social numbers, stage 3 (approved 2026-12-28): everything
// Instagram and Facebook will give about the account and each post.
//
// Honest states: a number is saved only when Meta sends it. A refused name is
// noted in social_metric_status ("not available yet"), a number Meta holds back
// under 100 followers is noted "held", an empty answer is noted "empty". None of
// them ever becomes a zero.
//
// Work is small on purpose: one "insights" step per five minute tick, with a
// limit on calls, so it never slows the live app. What did not fit runs on the
// next tick. The token travels only in a header (kit.graph).

const HOUR = 3600000, DAY = 86400000;
export const INSIGHTS_EVERY_MS = 2 * HOUR;      // stories live 24 hours
export const EARLY_EVERY_MS = 15 * 60000;       // views in a post's first hours
export const EARLY_WINDOW_MS = 6 * HOUR;
export const HISTORY_DAYS = 90;
const CALL_LIMIT = 90;
const TIME_LIMIT_MS = 45000;                    // a slow Meta must not stretch a run into the next tick
const CLAIM_MS = 10 * 60000;
const FAULT_MINUTES = [10, 30, 120, 240];       // after a passing fault; then the work moves on
const STORY_FRESH_MS = 1.5 * HOUR;
// Scopes asked once per post: one post's refusal must not silence the others.
const POST_SCOPE = /^(reel|feed|story|fb_post|fb_video|comments)(_by_follower)?$/;
const HISTORY_DAYS_PER_STEP = 8;
const REFUSED_RETRY_MS = DAY;
const POSTS_SHOWN = 12;
const STORY_DAYS_SHOWN = 7;
const REFUSAL_CODES = (c) => c === 3 || c === 10 || c === 100 || (c >= 200 && c <= 299);
// Meta shows these only from 100 followers.
const NEEDS_100 = ["follower_count", "follows_and_unfollows", "online_followers", "follower_demographics"];

const DAY_TOTALS = ["views", "likes", "comments", "shares", "saves", "replies", "reposts", "total_interactions", "accounts_engaged", "profile_links_taps"];
const BY_FORMAT = ["views", "reach", "likes", "comments", "shares", "saves", "total_interactions"];
const CORE = ["views", "reach", "likes", "comments", "shares", "saved", "total_interactions"];
const PAGE_DAILY = ["page_media_view", "page_total_media_view_unique", "page_post_engagements", "page_follows",
    "page_daily_follows_unique", "page_daily_unfollows_unique"];
const PAGE_MORE = ["page_views_total", "page_total_actions", "page_actions_post_reactions_total", "page_video_views",
    "page_video_view_time", "page_follows_country", "page_follows_city"];
const FB_POST = ["post_media_view", "post_total_media_view_unique", "post_clicks", "post_reactions_by_type_total"];
const FB_VIDEO = ["total_video_views", "total_video_15s_views", "total_video_avg_time_watched", "total_video_retention_graph",
    "total_video_view_time_by_age_bucket_and_gender", "total_video_view_time_by_distribution_type",
    "post_video_avg_time_watched", "post_video_view_time", "post_video_followers", "blue_reels_play_count"];

// ---- time ------------------------------------------------------------------
// Meta's insight days are Pacific days.
function zoneDay(ms, zone) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}
const pacificDay = (ms) => zoneDay(ms, "America/Los_Angeles");
const easternDay = (ms) => zoneDay(ms, "America/New_York");
const dayMinus = (day, n) => new Date(Date.parse(day + "T00:00:00Z") - n * DAY).toISOString().slice(0, 10);
export function pacificMidnight(day) {
    const at8 = Date.parse(day + "T08:00:00Z");
    return pacificDay(at8 - HOUR - 1) !== day && pacificDay(at8 - HOUR) === day ? at8 - HOUR : at8;   // 07:00 UTC in summer
}
const unix = (ms) => Math.floor(ms / 1000);
// A day value's end_time is the next midnight; step back into the day itself.
const endDay = (endTime) => { const t = Date.parse(endTime); return Number.isFinite(t) ? pacificDay(t - 12 * HOUR) : null; };

// ---- reading an insights answer ---------------------------------------------
const num = (v) => typeof v === "number" && Number.isFinite(v) ? v : null;
function partsOf(value) {
    if (num(value) !== null) { return [["", value]]; }
    if (value && typeof value === "object" && !Array.isArray(value)) {
        const out = [];
        for (const k of Object.keys(value).slice(0, 200)) { if (num(value[k]) !== null) { out.push([String(k).slice(0, 80), value[k]]); } }
        return out;
    }
    return [];
}
// [{ metric, breakdown, part, value, endTime }]
export function readInsights(data) {
    const out = [];
    for (const item of (data && Array.isArray(data.data) ? data.data : [])) {
        const metric = String((item && item.name) || "");
        if (!metric) { continue; }
        const total = item.total_value;
        if (total) {
            if (total.value !== undefined) {
                for (const [part, value] of partsOf(total.value)) { out.push({ metric, breakdown: part ? "key" : "", part, value }); }
            }
            for (const b of total.breakdowns || []) {
                const keys = (b.dimension_keys || []).join("+");
                for (const r of b.results || []) {
                    const value = num(r.value);
                    if (value !== null) { out.push({ metric, breakdown: keys, part: (r.dimension_values || []).join("+").slice(0, 80), value }); }
                }
            }
            continue;
        }
        for (const v of item.values || []) {
            for (const [part, value] of partsOf(v.value)) { out.push({ metric, breakdown: part ? "key" : "", part, value, endTime: v.end_time || null }); }
        }
    }
    return out;
}

// ---- one run for one channel -------------------------------------------------
class Stop extends Error { constructor(why, code) { super(why); this.why = why; this.code = code; } }

async function newRun(env, deps, kit, conn, token, ms) {
    const rows = (await env.DB.prepare("SELECT scope, metric, status, code, checked_at FROM social_metric_status WHERE business_id = ? AND connection_id = ?")
        .bind(conn.business_id, conn.id).all()).results || [];
    const status = new Map(rows.map((r) => [r.scope + "|" + r.metric, r]));
    return { env, deps, kit, conn, token, ms, at: new Date(ms).toISOString(), status, calls: 0, statements: [], used: await kit.usedToday(env, ms),
        followers: null, started: Date.now(), faults: 0, refusals: new Map(), giveUp: false };
}
async function flush(run) {
    if (!run.statements.length) { return; }
    const list = run.statements.splice(0, run.statements.length);
    let n = 0;
    for (let i = 0; i < list.length; i += 80) {
        const done = await run.env.DB.batch(list.slice(i, i + 80));
        n += done.reduce((a, r) => a + run.kit.written(r), 0);
    }
    await run.kit.addUsage(run.env, run.ms, n);
    run.used += n;
    if (run.used >= run.kit.cap) { throw new Stop("cap"); }
}
const room = (run, calls) => run.calls + (calls || 1) <= CALL_LIMIT && Date.now() - run.started < TIME_LIMIT_MS;
// True when nothing since "before" failed in passing, so the work counts as done.
const clean = (run, before) => run.giveUp || run.faults === before;

async function call(run, path, token) {
    if (!room(run)) { throw new Stop("more"); }
    run.calls++;
    const r = await run.kit.graph(run.deps, token || run.token, path);
    if (!r.ok && (r.kind === "auth" || r.kind === "rate")) { throw new Stop(r.kind, r.code); }
    if (!r.ok && !refusal(r)) { run.faults++; }
    return r;
}
const refusal = (r) => { const m = /^meta (\d+)$/.exec(r.code || ""); return m && REFUSAL_CODES(Number(m[1])) ? Number(m[1]) : 0; };

function note(run, scope, metric, status, code) {
    const key = scope + "|" + metric, cur = run.status.get(key);
    // One old post refusing a number must not hide a number that other posts give.
    if (cur && cur.status === "ok" && status !== "ok" && run.ms - Date.parse(cur.checked_at) < 7 * DAY) { return; }
    if (cur && cur.status === status && run.ms - Date.parse(cur.checked_at) < DAY) { return; }
    const row = { scope, metric, status, code: code || null, checked_at: run.at };
    run.status.set(key, row);
    run.statements.push(run.env.DB.prepare(
        "INSERT INTO social_metric_status (business_id, connection_id, scope, metric, status, code, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(business_id, connection_id, scope, metric) DO UPDATE SET status = excluded.status, code = excluded.code, checked_at = excluded.checked_at"
    ).bind(run.conn.business_id, run.conn.id, scope, metric, status, row.code, run.at));
}
const skipped = (run, scope, metric) => {
    // Per post: given up for this run only, after three posts refused it.
    if (POST_SCOPE.test(scope)) { return (run.refusals.get(scope + "|" + metric) || 0) >= 3; }
    const cur = run.status.get(scope + "|" + metric);
    return !!cur && (cur.status === "refused" || cur.status === "held") && run.ms - Date.parse(cur.checked_at) < REFUSED_RETRY_MS;
};
const heldKind = (run, metric) => NEEDS_100.indexOf(metric) !== -1 && run.followers !== null && run.followers < 100 ? "held" : null;

// Ask for a group of numbers. One refused name must not lose the others.
async function ask(run, scope, metrics, pathFor, token) {
    const list = metrics.filter((m) => !skipped(run, scope, m));
    if (!list.length) { return []; }
    const r = await call(run, pathFor(list), token);
    if (r.ok) {
        const got = readInsights(r.data);
        for (const m of list) { note(run, scope, m, got.some((g) => g.metric === m) ? "ok" : (heldKind(run, m) || "empty")); }
        return got.filter((g) => list.indexOf(g.metric) !== -1);
    }
    const code = refusal(r);
    if (!code) { return []; }   // a passing fault: ask again next time
    if (list.length > 1 && code === 100) {
        let out = [];
        for (const m of list) { out = out.concat(await ask(run, scope, [m], pathFor, token)); }
        return out;
    }
    for (const m of list) {
        // Code 10 on a story is Meta's "not enough viewers": it says nothing about other stories.
        const few = scope === "story" && code === 10;
        if (!few) { run.refusals.set(scope + "|" + m, (run.refusals.get(scope + "|" + m) || 0) + 1); }
        note(run, scope, m, heldKind(run, m) || (few ? "held" : "refused"), r.code);
    }
    return [];
}
// A plain field on an object, noted like a metric.
async function askField(run, scope, name, path, read, token) {
    if (skipped(run, scope, name)) { return null; }
    const r = await call(run, path, token);
    if (r.ok) { const v = read(r.data); note(run, scope, name, v === null ? "empty" : "ok"); return v; }
    if (refusal(r)) { note(run, scope, name, "refused", r.code); }
    return null;
}

// Only a new or changed value is written.
function saveDaily(run, metric, breakdown, part, day, value, kind) {
    run.statements.push(run.env.DB.prepare(
        "INSERT INTO social_metric_daily (business_id, connection_id, metric, breakdown, part, day, value, kind, source, fetched_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'api', ?) " +
        "ON CONFLICT(business_id, connection_id, metric, breakdown, part, day, source) " +
        "DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at WHERE social_metric_daily.value <> excluded.value"
    ).bind(run.conn.business_id, run.conn.id, metric, breakdown, part, day, value, kind, run.at));
}
function savePostMetric(run, postId, metric, part, value) {
    run.statements.push(run.env.DB.prepare(
        "INSERT INTO social_post_metric (business_id, post_id, metric, part, day, value, source, fetched_at) VALUES (?, ?, ?, ?, ?, ?, 'api', ?) " +
        "ON CONFLICT(business_id, post_id, metric, part, day, source) " +
        "DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at WHERE social_post_metric.value <> excluded.value"
    ).bind(run.conn.business_id, postId, metric, part, easternDay(run.ms), value, run.at));
}
function savePostRows(run, postId, got) {
    for (const g of got) { savePostMetric(run, postId, g.metric, g.part ? (g.breakdown === "key" ? g.part : g.breakdown + ":" + g.part) : "", g.value); }
}
// Links expire and captions change: rewritten at most once a day.
function savePost(run, p) {
    const id = run.conn.id + ":" + p.platformId;
    run.statements.push(run.env.DB.prepare(
        "INSERT INTO social_post (id, business_id, connection_id, platform_post_id, type, published_at, first_words, thumbnail_url, post_url, text_refreshed_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(business_id, connection_id, platform_post_id) DO UPDATE SET type = excluded.type, first_words = excluded.first_words, " +
        "thumbnail_url = excluded.thumbnail_url, post_url = excluded.post_url, text_refreshed_at = excluded.text_refreshed_at " +
        "WHERE social_post.text_refreshed_at IS NULL OR social_post.text_refreshed_at <= ?"
    ).bind(id, run.conn.business_id, run.conn.id, p.platformId, p.type, p.published, String(p.text || "").slice(0, 200), p.thumb || null, p.url || null,
        run.at, new Date(run.ms - DAY).toISOString()));
    return id;
}

// ---- Instagram ----------------------------------------------------------------
const IG_MEDIA_FIELDS = "id,caption,media_product_type,media_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count";
function igPost(m, type) {
    if (!m || !/^\d+$/.test(String(m.id || ""))) { return null; }
    const product = type || String(m.media_product_type || "").toUpperCase();
    return {
        platformId: String(m.id),
        type: product === "REELS" ? "reel" : product === "STORY" ? "story" : (m.media_type === "CAROUSEL_ALBUM" ? "carousel" : "feed"),
        published: Number.isFinite(Date.parse(m.timestamp)) ? new Date(Date.parse(m.timestamp)).toISOString() : null,
        text: m.caption, thumb: m.thumbnail_url || (m.media_type === "VIDEO" ? null : m.media_url), url: m.permalink,
        likes: num(m.like_count), comments: num(m.comments_count)
    };
}
const insightsPath = (id, extra) => (list) => "/" + id + "/insights?metric=" + list.join(",") + (extra || "");

async function igPostNumbers(run, p, postId) {
    const path = insightsPath(p.platformId);
    if (p.type === "story") {
        savePostRows(run, postId, await ask(run, "story", ["views", "reach", "replies", "shares", "total_interactions"], path));
        savePostRows(run, postId, await ask(run, "story", ["follows", "profile_visits"], path));
        savePostRows(run, postId, await ask(run, "story", ["navigation"], insightsPath(p.platformId, "&breakdown=story_navigation_action_type")));
        savePostRows(run, postId, await ask(run, "story", ["profile_activity"], insightsPath(p.platformId, "&breakdown=action_type")));
        savePostRows(run, postId, await ask(run, "story", ["link_clicks"], path));
        return;
    }
    const scope = p.type === "reel" ? "reel" : "feed";
    if (p.likes !== null) { savePostMetric(run, postId, "like_count", "", p.likes); }
    if (p.comments !== null) { savePostMetric(run, postId, "comments_count", "", p.comments); }
    savePostRows(run, postId, await ask(run, scope, CORE, path));
    if (scope === "reel") {
        savePostRows(run, postId, await ask(run, scope, ["ig_reels_avg_watch_time", "ig_reels_video_view_total_time"], path));
        savePostRows(run, postId, await ask(run, scope, ["reels_skip_rate"], path));
        savePostRows(run, postId, await ask(run, scope, ["crossposted_views", "facebook_views"], path));
    }
    savePostRows(run, postId, await ask(run, scope, ["reposts"], path));
    savePostRows(run, postId, await ask(run, scope, ["follows", "profile_visits"], path));
    savePostRows(run, postId, await ask(run, scope, ["profile_activity"], insightsPath(p.platformId, "&breakdown=action_type")));
    // Followers or not, on one post.
    const split = await ask(run, scope + "_by_follower", ["reach"], insightsPath(p.platformId, "&metric_type=total_value&breakdown=follow_type"));
    savePostRows(run, postId, split.filter((g) => g.part && g.breakdown !== ""));
    // Comments need a permission this token may not have. Only whether Meta
    // answers is noted; no name or words are saved.
    if (p.comments > 0) {
        await askField(run, "comments", "comment_words", "/" + p.platformId + "/comments?fields=id&limit=1",
            (d) => d && d.data && d.data.length ? true : null);
    }
}

// One day of account numbers (totals and their splits).
async function igDay(run, id, day) {
    const range = "&since=" + unix(pacificMidnight(day)) + "&until=" + (unix(pacificMidnight(dayMinus(day, -1))) - 1);
    const total = "&period=day&metric_type=total_value" + range;
    const save = (got) => { for (const g of got) { saveDaily(run, g.metric, g.breakdown, g.part, day, g.value, "day_total"); } };
    save(await ask(run, "account", DAY_TOTALS, insightsPath(id, total)));
    save(await ask(run, "account", ["profile_views"], insightsPath(id, total)));
    save(await ask(run, "account", ["follows_and_unfollows"], insightsPath(id, total + "&breakdown=follow_type")));
    save((await ask(run, "by_format", BY_FORMAT, insightsPath(id, total + "&breakdown=media_product_type"))).filter((g) => g.breakdown));
    save((await ask(run, "by_follower", ["reach", "total_interactions"], insightsPath(id, total + "&breakdown=follow_type"))).filter((g) => g.breakdown));
    save((await ask(run, "views_by_follower", ["views"], insightsPath(id, total + "&breakdown=follower_type"))).filter((g) => g.breakdown));
}
async function igSeries(run, id, from, to) {
    const got = await ask(run, "account", ["reach"], insightsPath(id, "&period=day&metric_type=time_series&since=" +
        unix(pacificMidnight(from)) + "&until=" + unix(pacificMidnight(dayMinus(to, -1)))));
    const more = await ask(run, "account", ["follower_count"], insightsPath(id, "&period=day&since=" +
        unix(pacificMidnight(dayMinus(pacificDay(run.ms), 29))) + "&until=" + unix(pacificMidnight(pacificDay(run.ms)))));
    for (const g of got.concat(more)) {
        const day = g.endTime && endDay(g.endTime);
        if (day) { saveDaily(run, g.metric, g.breakdown, g.part, day, g.value, "daily"); }
    }
}
async function igAudience(run, id, day) {
    for (const breakdown of ["age", "gender", "city", "country"]) {
        const got = await ask(run, "audience_" + breakdown, ["follower_demographics"],
            insightsPath(id, "&period=lifetime&metric_type=total_value&breakdown=" + breakdown));
        for (const g of got) { if (g.part) { saveDaily(run, g.metric, g.breakdown, g.part, day, g.value, "total"); } }
    }
    const online = await ask(run, "account", ["online_followers"], insightsPath(id, "&period=lifetime"));
    for (const g of online) { const d = g.endTime && endDay(g.endTime); if (d && g.part) { saveDaily(run, g.metric, "hour", g.part, d, g.value, "daily"); } }
}

async function postStates(run) {
    const rows = (await run.env.DB.prepare(
        "SELECT p.platform_post_id AS pid, s.metrics_at AS at FROM social_post p JOIN social_post_state s ON s.business_id = p.business_id AND s.post_id = p.id " +
        "WHERE p.business_id = ? AND p.connection_id = ?"
    ).bind(run.conn.business_id, run.conn.id).all()).results || [];
    return new Map(rows.map((r) => [r.pid, Date.parse(r.at)]));
}
function markPost(run, postId) {
    run.statements.push(run.env.DB.prepare(
        "INSERT INTO social_post_state (business_id, post_id, metrics_at) VALUES (?, ?, ?) ON CONFLICT(business_id, post_id) DO UPDATE SET metrics_at = excluded.metrics_at"
    ).bind(run.conn.business_id, postId, run.at));
}
// Posts of the last 30 days daily, older ones weekly. asked is "Refresh now".
function postDue(run, p, seen, asked) {
    const last = seen.get(p.platformId);
    if (!last) { return true; }
    const young = p.published && run.ms - Date.parse(p.published) < 30 * DAY;
    if (!young) { return run.ms - last >= 7 * DAY; }
    return easternDay(last) !== easternDay(run.ms) || (!!asked && last < asked);
}

// Stories are gone after 24 hours, and the newest posts are what the screen
// shows, so both come before the account numbers.
async function instagramStories(run, id) {
    const stories = await call(run, "/" + id + "/stories?fields=id,caption,media_type,permalink,thumbnail_url,media_url,timestamp&limit=50");
    if (!stories.ok) { return false; }
    const seen = await postStates(run);
    // Never read first, then the one read longest ago. One read lately waits.
    const due = (stories.data.data || []).map((m) => igPost(m, "STORY"))
        .filter((p) => p && !(run.ms - seen.get(p.platformId) < STORY_FRESH_MS && !(run.asked > seen.get(p.platformId))))
        .sort((a, b) => (seen.get(a.platformId) || 0) - (seen.get(b.platformId) || 0));
    for (const p of due) {
        if (!room(run, 10)) { return true; }
        const before = run.faults, postId = savePost(run, p);
        await igPostNumbers(run, p, postId);
        if (clean(run, before)) { markPost(run, postId); }
        await flush(run);
    }
    return false;
}
// Newest first; "after" walks to older posts. True when some did not fit.
async function instagramPosts(run, id, cursor) {
    const seen = await postStates(run);
    let after = null, older = false;
    for (let page = 0; page < 40; page++) {
        const r = await call(run, "/" + id + "/media?fields=" + IG_MEDIA_FIELDS + "&limit=25" + (after ? "&after=" + encodeURIComponent(after) : ""));
        if (!r.ok) { break; }
        for (const m of r.data.data || []) {
            const p = igPost(m);
            if (!p) { continue; }
            if (p.published && (!cursor.oldest || p.published < cursor.oldest)) { cursor.oldest = p.published; }
            if (!postDue(run, p, seen, cursor.asked)) { continue; }
            if (!room(run, 14)) { older = true; break; }
            const before = run.faults, postId = savePost(run, p);
            await igPostNumbers(run, p, postId);
            if (clean(run, before)) { markPost(run, postId); }
            await flush(run);
        }
        after = r.data.paging && r.data.paging.next && r.data.paging.cursors ? r.data.paging.cursors.after : null;
        if (older || !after) { break; }
    }
    await flush(run);
    return older;
}

async function instagramRun(run, account, cursor) {
    const id = account.id, today = pacificDay(run.ms);
    run.asked = cursor.asked;
    const moreStories = await instagramStories(run, id);
    if (await instagramPosts(run, id, cursor) || moreStories) { throw new Stop("more"); }

    // Today and yesterday every time.
    await igDay(run, id, today);
    await igDay(run, id, dayMinus(today, 1));
    await flush(run);

    // Once a day: the last 7 days again (Meta reports late), reach and followers.
    if (cursor.deep !== easternDay(run.ms)) {
        for (let i = cursor.deepAt === easternDay(run.ms) ? cursor.deepDay || 2 : 2; i < 7; i++) {
            if (!room(run, 12)) { cursor.deepDay = i; cursor.deepAt = easternDay(run.ms); throw new Stop("more"); }
            const before = run.faults;
            await igDay(run, id, dayMinus(today, i));
            await flush(run);
            if (!clean(run, before)) { cursor.deepDay = i; cursor.deepAt = easternDay(run.ms); return; }
        }
        cursor.deepDay = 7; cursor.deepAt = easternDay(run.ms);
        if (!room(run, 16)) { throw new Stop("more"); }
        const before = run.faults;
        await igSeries(run, id, dayMinus(today, 29), today);
        await igAudience(run, id, today);
        await flush(run);
        if (!clean(run, before)) { return; }
        cursor.deep = easternDay(run.ms);
        delete cursor.deepDay; delete cursor.deepAt;
    }

    // History, a few days a run: back to 90 days, not before the first post.
    const limit = dayMinus(today, HISTORY_DAYS - 1);
    const first = cursor.oldest ? dayMinus(pacificDay(Date.parse(cursor.oldest)), 1) : today;
    const stopAt = first > limit ? first : limit;
    let next = cursor.back || dayMinus(today, 7);
    for (let i = 0; i < HISTORY_DAYS_PER_STEP && next >= stopAt; i++) {
        if (!room(run, 7)) { break; }
        const before = run.faults;
        await igDay(run, id, next);
        await flush(run);
        if (!clean(run, before)) { return; }
        next = dayMinus(next, 1);
        cursor.back = next;
    }
    if (next >= stopAt) { throw new Stop("more"); }
}

// ---- Facebook -----------------------------------------------------------------
async function fbPostNumbers(run, page, p, postId) {
    const t = page.token;
    if (p.shares !== null) { savePostMetric(run, postId, "shares", "", p.shares); }
    const total = (name) => (d) => d && d[name] && d[name].summary ? num(d[name].summary.total_count) : null;
    for (const name of ["reactions", "comments"]) {
        const v = await askField(run, "fb_post", name, "/" + p.platformId + "?fields=" + name + ".limit(0).summary(total_count)", total(name), t);
        if (v !== null) { savePostMetric(run, postId, name, "", v); }
    }
    savePostRows(run, postId, await ask(run, "fb_post", FB_POST, insightsPath(p.platformId), t));
    const video = await askField(run, "fb_post", "attachments", "/" + p.platformId + "?fields=attachments%7Bmedia_type,target%7D", (d) => {
        const a = d && d.attachments && d.attachments.data && d.attachments.data[0];
        return a && /video/i.test(a.media_type || "") && a.target && /^\d+$/.test(String(a.target.id || "")) ? String(a.target.id) : null;
    }, t);
    if (video) {
        savePostRows(run, postId, await ask(run, "fb_video", FB_VIDEO, (list) => "/" + video + "/video_insights?metric=" + list.join(","), t));
    }
}
async function facebookPosts(run, page, cursor) {
    const id = page.id, t = page.token, seen = await postStates(run);
    let after = null, older = false;
    for (let n = 0; n < 40; n++) {
        const r = await call(run, "/" + id + "/published_posts?fields=id,created_time,message,permalink_url,full_picture,shares&limit=25" +
            (after ? "&after=" + encodeURIComponent(after) : ""), t);
        if (!r.ok) {
            if (refusal(r)) { note(run, "fb_post", "published_posts", "refused", r.code); }
            break;
        }
        note(run, "fb_post", "published_posts", "ok");
        for (const m of r.data.data || []) {
            if (!m || !/^\d+(_\d+)?$/.test(String(m.id || ""))) { continue; }
            const p = {
                platformId: String(m.id), type: "facebook",
                published: Number.isFinite(Date.parse(m.created_time)) ? new Date(Date.parse(m.created_time)).toISOString() : null,
                text: m.message, thumb: m.full_picture, url: m.permalink_url, shares: m.shares ? num(m.shares.count) : null
            };
            if (!postDue(run, p, seen, cursor.asked)) { continue; }
            if (!room(run, 16)) { older = true; break; }
            const before = run.faults, postId = savePost(run, p);
            await fbPostNumbers(run, page, p, postId);
            if (clean(run, before)) { markPost(run, postId); }
            await flush(run);
        }
        after = r.data.paging && r.data.paging.next && r.data.paging.cursors ? r.data.paging.cursors.after : null;
        if (older || !after) { break; }
    }
    await flush(run);
    return older;
}
async function facebookRun(run, page, cursor) {
    const id = page.id, t = page.token, today = pacificDay(run.ms);
    if (await facebookPosts(run, page, cursor)) { throw new Stop("more"); }
    if (cursor.deep !== easternDay(run.ms)) {
        const days = cursor.history ? 7 : HISTORY_DAYS - 1;
        const range = "&period=day&since=" + unix(pacificMidnight(dayMinus(today, days))) + "&until=" + unix(run.ms);
        const before = run.faults;
        for (const group of [PAGE_DAILY, PAGE_MORE]) {
            const got = await ask(run, "page", group, insightsPath(id, range), t);
            for (const g of got) {
                const day = g.endTime && endDay(g.endTime);
                if (day) { saveDaily(run, g.metric, g.breakdown, g.part, day, g.value, "daily"); }
            }
        }
        await flush(run);
        if (!clean(run, before)) { return; }
        cursor.history = true;
        cursor.deep = easternDay(run.ms);
    }
}

// ---- the first hours of a post ---------------------------------------------------
async function earlyRun(run, account) {
    const r = await call(run, "/" + account.id + "/media?fields=" + IG_MEDIA_FIELDS + "&limit=15");
    if (!r.ok) { return; }
    const bucket = new Date(Math.floor(run.ms / EARLY_EVERY_MS) * EARLY_EVERY_MS).toISOString();
    for (const m of r.data.data || []) {
        const p = igPost(m);
        if (!p || !p.published || run.ms - Date.parse(p.published) > EARLY_WINDOW_MS) { continue; }
        const postId = savePost(run, p);
        const got = await ask(run, p.type === "reel" ? "reel" : "feed", ["views", "reach"], insightsPath(p.platformId));
        const values = got.filter((g) => !g.part).map((g) => [g.metric, g.value]);
        if (p.likes !== null) { values.push(["like_count", p.likes]); }
        if (p.comments !== null) { values.push(["comments_count", p.comments]); }
        for (const [metric, value] of values) {
            run.statements.push(run.env.DB.prepare(
                "INSERT OR IGNORE INTO social_post_sample (business_id, post_id, at, metric, value) VALUES (?, ?, ?, ?, ?)"
            ).bind(run.conn.business_id, postId, bucket, metric, value));
        }
        await flush(run);
    }
    await flush(run);
}

// ---- jobs ---------------------------------------------------------------------
async function setJob(env, kit, conn, job, ms, fields) {
    const res = await env.DB.prepare(
        "INSERT INTO social_job (id, business_id, connection_id, job, cursor, tries, next_run_at, last_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(business_id, connection_id, job) DO UPDATE SET cursor = excluded.cursor, tries = excluded.tries, " +
        "next_run_at = excluded.next_run_at, last_error = excluded.last_error"
    ).bind(conn.id + ":" + job, conn.business_id, conn.id, job, fields.cursor || null, fields.tries || 0, new Date(fields.next).toISOString(), fields.error || null).run();
    await kit.addUsage(env, ms, kit.written(res));
}

async function runJob(env, deps, kit, conn, job, name, ms) {
    let cursor = {};
    try { cursor = JSON.parse((job && job.cursor) || "{}") || {}; } catch (e) { cursor = {}; }
    const early = name === "early";
    let result = "done", error = null, tries = 0, next = ms + (early ? EARLY_EVERY_MS : INSIGHTS_EVERY_MS);
    let run = null;
    // Taken before the work starts, so an overlapping tick leaves it alone.
    const claim = await env.DB.prepare(
        "INSERT INTO social_job (id, business_id, connection_id, job, tries, next_run_at) VALUES (?, ?, ?, ?, 0, ?) " +
        "ON CONFLICT(business_id, connection_id, job) DO UPDATE SET next_run_at = excluded.next_run_at WHERE social_job.next_run_at <= ?"
    ).bind(conn.id + ":" + name, conn.business_id, conn.id, name, new Date(ms + CLAIM_MS).toISOString(), new Date(ms).toISOString()).run();
    if (!claim.meta || !claim.meta.changes) { return { id: conn.id, job: name, result: "busy", calls: 0 }; }
    await kit.addUsage(env, ms, kit.written(claim));
    try {
        const token = await kit.credential(env, deps, conn);
        const target = await kit.target(deps, token, conn);
        if (target.error) { throw new Stop(target.error.kind, target.error.code); }
        if (target.absent) { throw new Stop("absent"); }
        run = await newRun(env, deps, kit, conn, token, ms);
        run.giveUp = ((job && job.tries) || 0) >= FAULT_MINUTES.length;
        const followers = await env.DB.prepare(
            "SELECT value FROM social_metric_daily WHERE business_id = ? AND connection_id = ? AND metric = 'followers_count' AND breakdown = '' AND part = '' ORDER BY day DESC LIMIT 1"
        ).bind(conn.business_id, conn.id).first();
        run.followers = followers ? Number(followers.value) : null;
        if (run.used >= kit.cap) { throw new Stop("cap"); }
        if (early) { await earlyRun(run, target); }
        else if (conn.network === "instagram") { await instagramRun(run, target, cursor); }
        else { await facebookRun(run, target, cursor); }
        if (!early && run.faults && !run.giveUp) {
            const n = (job && job.tries) || 0;
            result = "error"; error = "passing fault"; tries = n + 1; next = ms + FAULT_MINUTES[n] * 60000;
        }
    } catch (e) {
        if (e instanceof Stop) {
            result = e.why;
            if (e.why === "more") { next = ms; tries = (job && job.tries) || 0; }
            else if (e.why === "rate") { next = ms + HOUR; error = e.code; tries = ((job && job.tries) || 0) + 1; }
            else { error = e.code || e.why; }
        } else {
            result = "error"; tries = ((job && job.tries) || 0) + 1; error = "internal";
            next = ms + HOUR;
            console.log("social " + name + " " + conn.id + " failed: " + (e && e.name));
        }
    }
    // Keep what was read before the stop.
    if (run && run.statements.length && result !== "cap") { try { await flush(run); } catch (e) { if (!(e instanceof Stop)) { throw e; } } }
    await setJob(env, kit, conn, name, ms, { cursor: early ? null : JSON.stringify(cursor), tries, next, error });
    return { id: conn.id, job: name, result, calls: run ? run.calls : 0 };
}

// Called by the five minute tick: every due "early" look, and at most one
// "insights" step (the one that has waited longest).
export async function insightsTick(env, deps, kit, conns, ms) {
    const jobs = (await env.DB.prepare("SELECT business_id, connection_id, job, cursor, tries, next_run_at FROM social_job WHERE job IN ('insights', 'early')")
        .all()).results || [];
    const find = (conn, name) => jobs.filter((j) => j.business_id === conn.business_id && j.connection_id === conn.id && j.job === name)[0];
    // Insights need the social token (or a business's own sealed one), and a
    // channel the daily count has already reached.
    const able = conns.filter((c) => kit.hasCredential(env, c) && c.last_success_at && c.state !== "needs_reconnect");
    const due = (j) => !j || Date.parse(j.next_run_at) <= ms;
    const out = [];
    for (const conn of able.filter((c) => c.network === "instagram" && due(find(c, "early"))).slice(0, 4)) {
        if (await kit.usedToday(env, ms) >= kit.cap) { return out; }
        out.push(await runJob(env, deps, kit, conn, find(conn, "early"), "early", ms));
    }
    const waited = (c) => { const j = find(c, "insights"); return j ? Date.parse(j.next_run_at) : 0; };
    const heavy = able.filter((c) => due(find(c, "insights"))).sort((a, b) => waited(a) - waited(b))[0];
    if (heavy && await kit.usedToday(env, ms) < kit.cap) {
        out.push(await runJob(env, deps, kit, heavy, find(heavy, "insights"), "insights", ms));
    }
    return out;
}

// "Refresh now": the channel's post numbers are read again on the next tick.
export async function askAgain(env, kit, conn, ms) {
    const job = await env.DB.prepare("SELECT cursor, next_run_at FROM social_job WHERE business_id = ? AND connection_id = ? AND job = 'insights'")
        .bind(conn.business_id, conn.id).first();
    if (!job) { return; }
    let cursor = {};
    try { cursor = JSON.parse(job.cursor || "{}") || {}; } catch (e) { cursor = {}; }
    cursor.asked = ms;
    await setJob(env, kit, conn, "insights", ms, { cursor: JSON.stringify(cursor), next: ms });
}

// ---- the screen ----------------------------------------------------------------
// What Meta did not give, for each channel. A number that any part of the app
// did get is not listed as missing.
export async function missingNumbers(env, businessId) {
    const rows = (await env.DB.prepare("SELECT connection_id, scope, metric, status FROM social_metric_status WHERE business_id = ?")
        .bind(businessId).all()).results || [];
    const out = {};
    for (const conn of new Set(rows.map((r) => r.connection_id))) {
        const mine = rows.filter((r) => r.connection_id === conn);
        const have = new Set(mine.filter((r) => r.status === "ok").map((r) => r.metric));
        const pick = (status) => Array.from(new Set(mine.filter((r) => r.status === status && !have.has(r.metric)).map((r) => r.metric))).sort();
        out[conn] = { refused: pick("refused"), held: pick("held") };
    }
    return out;
}

// The names each column on the screen may be saved under, best first.
const SHOWN = {
    instagram: { views: ["views"], reach: ["reach"], likes: ["likes", "like_count"], comments: ["comments", "comments_count"], shares: ["shares"], saves: ["saved"] },
    facebook: { views: ["post_media_view"], reach: ["post_total_media_view_unique"], likes: ["reactions"], comments: ["comments"], shares: ["shares"], saves: [] }
};
// Stories: replies stand in the comments column; the rest is Meta's story list.
const STORY_SHOWN = {
    views: ["views"], reach: ["reach"], likes: [], comments: [], shares: ["shares"], saves: [],
    replies: ["replies"], profile_visits: ["profile_visits"], follows: ["follows"], link_clicks: ["link_clicks"]
};
const STORY_NAVIGATION = { taps_forward: "tap_forward", taps_back: "tap_back", exits: "tap_exit", next_story: "swipe_forward" };
// Which of two readings to show: the platform's own number over one added by
// hand; then the later day; then the later read.
function later(a, b) {
    if (!b) { return true; }
    // A number from the platform always replaces one added by hand.
    if (a.source !== b.source) { return a.source === "api"; }
    if (a.day !== b.day) { return a.day > b.day; }
    return a.fetched_at > b.fetched_at;
}
// Recent posts and stories with their newest numbers. A number never read stays null.
export async function recentPosts(env, businessId, conn, ms) {
    const names = SHOWN[conn.network];
    if (!names) { return []; }
    // Posts and stories are counted apart, so stories never push posts off the screen.
    const list = async (where) => (await env.DB.prepare(
        "SELECT id, type, published_at, first_words, thumbnail_url, post_url FROM social_post " +
        "WHERE business_id = ? AND connection_id = ? AND " + where + " ORDER BY published_at DESC LIMIT " + POSTS_SHOWN
    ).bind(businessId, conn.id, new Date(ms - STORY_DAYS_SHOWN * DAY).toISOString()).all()).results || [];
    const posts = (await list("type <> 'story' AND ? <> ''")).concat(await list("type = 'story' AND published_at >= ?"));
    if (!posts.length) { return []; }
    const wanted = Array.from(new Set([].concat(...Object.values(names), ...Object.values(STORY_SHOWN), "navigation")));
    // One query; only the last 9 days (older posts are read weekly).
    const rows = (await env.DB.prepare(
        "SELECT post_id, metric, part, day, value, source, fetched_at FROM social_post_metric WHERE business_id = ? AND post_id IN (" + posts.map(() => "?").join(",") +
        ") AND metric IN (" + wanted.map(() => "?").join(",") + ") AND day >= ? ORDER BY day"
    ).bind(businessId, ...posts.map((p) => p.id), ...wanted, dayMinus(easternDay(ms), 9)).all()).results || [];
    // A new post's first readings are saved every 15 minutes, before the full read.
    const samples = (await env.DB.prepare(
        "SELECT post_id, metric, value, at FROM social_post_sample WHERE business_id = ? AND post_id IN (" + posts.map(() => "?").join(",") +
        ") AND at >= ? ORDER BY at"
    ).bind(businessId, ...posts.map((p) => p.id), new Date(ms - 2 * DAY).toISOString()).all()).results || [];
    return posts.map((p) => {
        const newest = {};
        for (const r of rows) {
            const key = r.part ? r.metric + "|" + r.part : r.metric;
            if (r.post_id === p.id && later(r, newest[key])) { newest[key] = r; }
        }
        for (const s of samples) {
            const reading = { value: s.value, fetched_at: s.at, day: easternDay(Date.parse(s.at)), source: "api" };
            if (s.post_id === p.id && later(reading, newest[s.metric])) { newest[s.metric] = reading; }
        }
        const story = p.type === "story";
        const map = story ? STORY_SHOWN : names;
        const numbers = {}, hand = [];
        for (const key of Object.keys(map)) {
            // The list counts (like_count) and the insight (likes) are both kept: the later one wins.
            let found = null;
            for (const m of map[key]) { if (newest[m] && later(newest[m], found)) { found = newest[m]; } }
            numbers[key] = found ? found.value : null;
            if (found && found.source === "hand") { hand.push(key); }
        }
        if (story) {
            for (const key of Object.keys(STORY_NAVIGATION)) {
                const hit = newest["navigation|story_navigation_action_type:" + STORY_NAVIGATION[key]];
                numbers[key] = hit ? hit.value : null;
                if (hit && hit.source === "hand") { hand.push(key); }
            }
        }
        return { type: p.type, published_at: p.published_at, words: p.first_words, thumbnail: p.thumbnail_url, url: p.post_url, numbers, hand };
    });
}
