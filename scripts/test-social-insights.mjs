// Business System social numbers, stage 3 (2026-12-28): posts, stories, account
// numbers and what Meta refuses. Real module and migrations on an in-memory
// SQLite database, FAKE Meta answers. No network, no real token.
//
//   node scripts/test-social-insights.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { DatabaseSync } from "node:sqlite";
import { socialTick, socialCards, socialRefresh } from "../worker/social-stats.mjs";
import { readInsights, pacificMidnight } from "../worker/social-insights.mjs";

const here = (p) => new URL("../" + p, import.meta.url);
const migration = readFileSync(here("migrations/social_stats.sql"), "utf8") + readFileSync(here("migrations/social_stats_3.sql"), "utf8") + readFileSync(here("migrations/social_notes.sql"), "utf8") + readFileSync(here("migrations/social_youtube.sql"), "utf8");
const page = readFileSync(here("social.html"), "utf8");
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};
function makeEnv() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(migration); raw.exec(migration);
  const DB = {
    prepare(sql) {
      let binds = [];
      const stmt = {
        bind: (...b) => { binds = b; return stmt; },
        first: async () => raw.prepare(sql).get(...binds) || null,
        all: async () => ({ results: raw.prepare(sql).all(...binds) }),
        run: async () => { const r = raw.prepare(sql).run(...binds); return { meta: { changes: Number(r.changes), rows_written: Number(r.changes) } }; }
      };
      return stmt;
    },
    batch: async (list) => { const out = []; for (const s of list) { out.push(await s.run()); } return out; }
  };
  return { raw, DB, SOCIAL_SYNC_ENABLED: "1", SOCIAL_META_TOKEN: "SYSTEM-SECRET" };
}
const T0 = Date.parse("2026-12-28T17:00:00Z");           // 12:00 PM Eastern
const MIN = 60000, HOUR = 3600000, DAY = 86400000;
const PUBLISHED = "2026-12-28T14:00:00+0000";
const IG = { 111: "apexbusinesssystem", 222: "apexbusinesssystem.en" };
const PAGES = [{ id: "901", name: "Apex Business System", access_token: "PAGE-SECRET" }, { id: "902", name: "Apex Business Systems", access_token: "PAGE-SECRET" }];
function meta() {
  const m = { calls: [], stories: 1, fault: false, rate: false, storyFew: false, pageInsights: false, views: 41 };
  const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body });
  const refuse = (code) => reply({ error: { code } }, 400);
  const total = (name, value) => ({ name, total_value: { value } });
  m.deps = {
    notify: async () => {}, open: async () => "CLIENT",
    fetch: async (url, opts) => {
      const u = new URL(url), path = u.pathname.replace("/v27.0", ""), fields = u.searchParams.get("fields") || "";
      const names = (u.searchParams.get("metric") || "").split(",");
      const bd = u.searchParams.get("breakdown");
      m.calls.push({ url: String(url), auth: opts.headers.Authorization, path });
      if (m.rate) { return refuse(4); }
      if (path === "/me/assigned_instagram_accounts") { return reply({ data: Object.keys(IG).map((id) => ({ id, username: IG[id] })) }); }
      if (path === "/me/accounts") { return reply({ data: PAGES }); }
      let x = /^\/(111|222)$/.exec(path);
      if (x) { return reply(fields.includes("username") ? { id: x[1], username: IG[x[1]] } : { followers_count: 6, follows_count: 3, media_count: 6 }); }
      if (/^\/90[12]$/.test(path)) { return reply(fields === "followers_count" ? { followers_count: 0 } : { fan_count: 0 }); }
      x = /^\/(111|222)\/media$/.exec(path);
      if (x) { return reply({ data: [1, 2, 3, 4, 5, 6].map((n) => ({ id: x[1] + "0" + n, caption: "Reel number " + n, media_product_type: "REELS", media_type: "VIDEO", permalink: "https://instagram.example/p/" + n, thumbnail_url: "https://cdn.example/t.jpg", timestamp: PUBLISHED, like_count: 2, comments_count: 2 })) }); }
      x = /^\/(111|222)\/stories$/.exec(path);
      if (x) { return reply({ data: Array.from({ length: m.stories }, (_, i) => ({ id: x[1] + (i ? String(i + 100) : "") + "77", media_type: "IMAGE", media_url: "https://cdn.example/s.jpg", timestamp: "2026-12-28T15:41:00+0000" })) }); }
      x = /^\/(111|222)\/insights$/.exec(path);
      if (x) {
        if (names.includes("profile_views")) { return refuse(100); }
        if (names.some((n) => ["follower_count", "follows_and_unfollows", "online_followers", "follower_demographics"].includes(n))) { return reply({ data: [] }); }
        if (u.searchParams.get("metric_type") === "time_series") { return reply({ data: [{ name: "reach", values: [{ value: 9, end_time: "2026-12-28T08:00:00+0000" }] }] }); }
        if (bd === "media_product_type") { return reply({ data: names.map((n) => ({ name: n, total_value: { breakdowns: [{ dimension_keys: ["media_product_type"], results: [{ dimension_values: ["REEL"], value: 2 }] }] } })) }); }
        if (bd) { return reply({ data: names.map((n) => ({ name: n, total_value: { breakdowns: [{ dimension_keys: [bd] }] } })) }); }
        return reply({ data: names.map((n) => total(n, 5)) });
      }
      x = /^\/(\d+77)\/insights$/.exec(path);
      if (x) {
        if (m.storyFew) { return refuse(10); }
        if (names.includes("link_clicks")) { return refuse(100); }
        if (m.fault) { return reply({ error: { code: 2 } }, 500); }
        if (bd === "story_navigation_action_type") { return reply({ data: [{ name: "navigation", total_value: { value: 5, breakdowns: [{ dimension_keys: [bd], results: [{ dimension_values: ["tap_forward"], value: 4 }, { dimension_values: ["tap_exit"], value: 1 }] }] } }] }); }
        if (bd) { return reply({ data: [] }); }
        return reply({ data: names.map((n) => total(n, n === "views" ? 7 : n === "replies" ? 0 : 3)) });
      }
      x = /^\/((?:111|222)0\d)\/insights$/.exec(path);
      if (x) {
        if (names.includes("follows") || names.includes("crossposted_views")) { return refuse(100); }
        if (bd) { return refuse(100); }
        return reply({ data: names.map((n) => ({ name: n, values: [{ value: n === "views" ? m.views : n === "saved" ? 0 : n === "reach" ? 20 : 2 }] })) });
      }
      x = /^\/(90[12])\/published_posts$/.exec(path);
      if (x) { return reply({ data: [{ id: x[1] + "_5", created_time: PUBLISHED, message: "Facebook post", permalink_url: "https://facebook.example/5", full_picture: "https://cdn.example/f.jpg" }] }); }
      if (/^\/90[12]\/insights$/.test(path)) { return refuse(200); }
      if (/^\/90[12]_5$/.test(path)) { return fields.startsWith("attachments") ? reply({}) : reply({ [fields.split(".")[0]]: { summary: { total_count: fields.startsWith("reactions") ? 2 : 0 } } }); }
      if (/^\/90[12]_5\/insights$/.test(path)) { return refuse(200); }
      return reply({ data: [] });
    }
  };
  return m;
}
const rows = (env, sql, ...b) => env.raw.prepare(sql).all(...b).map((r) => Object.assign({}, r));
const one = (env, sql, ...b) => rows(env, sql, ...b)[0];
const value = (env, post, metric, part) => { const r = one(env, "SELECT value FROM social_post_metric WHERE post_id = ? AND metric = ? AND part = ? ORDER BY day DESC", post, metric, part || ""); return r ? r.value : null; };
async function ticks(env, m, from, n) { let ms = from, calls = 0; for (let i = 0; i < n; i++, ms += 5 * MIN) { const r = await socialTick(env, ms, m.deps); for (const x of r.insights) { calls = Math.max(calls, x.calls); } } return calls; }
const card = async (env, id, ms) => (await socialCards(env, "apex", ms || T0 + HOUR)).channels.find((c) => c.id === id);

try {
  t("insight answers are read in all three shapes", readInsights({ data: [{ name: "a", total_value: { value: 3 } }, { name: "b", values: [{ value: { like: 2 } }] }, { name: "c", total_value: { breakdowns: [{ dimension_keys: ["k"], results: [{ dimension_values: ["x"], value: 1 }] }] } }, { name: "d", values: [] }] })
    .map((r) => [r.metric, r.part, r.value]), [["a", "", 3], ["b", "like", 2], ["c", "x", 1]]);
  t("Pacific midnight in winter, summer and on both change days", ["2026-12-28", "2027-07-01", "2027-03-14", "2027-11-07"].map((d) => new Date(pacificMidnight(d)).toISOString().slice(11, 16)), ["08:00", "07:00", "08:00", "07:00"]);

  const env = makeEnv(), m = meta();
  const most = await ticks(env, m, T0, 12);
  t("no step goes over its call limit", most <= 90, true);
  t("four channels connected", rows(env, "SELECT id FROM social_connection WHERE state = 'connected' ORDER BY id").map((r) => r.id), ["apex-facebook-en", "apex-facebook-pt", "apex-instagram-en", "apex-instagram-pt"]);
  t("six posts and one story per Instagram account, one per Page", rows(env, "SELECT connection_id c, type, COUNT(*) n FROM social_post GROUP BY 1, 2 ORDER BY 1, 2").map((r) => r.c.replace("apex-", "") + " " + r.type + " " + r.n),
    ["facebook-en facebook 1", "facebook-pt facebook 1", "instagram-en reel 6", "instagram-en story 1", "instagram-pt reel 6", "instagram-pt story 1"]);
  const reel = "apex-instagram-pt:11101";
  t("reel numbers", ["views", "reach", "likes", "comments", "shares", "saved", "ig_reels_avg_watch_time", "reels_skip_rate"].map((k) => value(env, reel, k)), [41, 20, 2, 2, 2, 0, 2, 2]);
  t("a refused name writes no number", [value(env, reel, "follows"), value(env, reel, "crossposted_views")], [null, null]);
  t("story numbers, with taps and exits", [value(env, "apex-instagram-pt:11177", "views"), value(env, "apex-instagram-pt:11177", "navigation", "story_navigation_action_type:tap_forward"), value(env, "apex-instagram-pt:11177", "navigation", "story_navigation_action_type:tap_exit")], [7, 4, 1]);
  t("account day totals saved; profile visits refused, no row", [one(env, "SELECT value FROM social_metric_daily WHERE connection_id = 'apex-instagram-pt' AND metric = 'views' AND breakdown = '' AND day = '2026-12-28'").value,
    one(env, "SELECT COUNT(*) n FROM social_metric_daily WHERE metric IN ('profile_views', 'follower_count', 'follower_demographics')").n], [5, 0]);
  t("history stops at the day before the first post", one(env, "SELECT MIN(day) d FROM social_metric_daily WHERE connection_id = 'apex-instagram-pt'").d, "2026-12-22");
  t("first hours sampled", one(env, "SELECT COUNT(DISTINCT at) n FROM social_post_sample WHERE post_id = ? AND metric = 'views'", reel).n >= 3, true);
  const status = (c, name) => (one(env, "SELECT status FROM social_metric_status WHERE connection_id = ? AND metric = ?", c, name) || {}).status;
  t("held under 100 followers, refused, and ok are told apart", [status("apex-instagram-pt", "follower_demographics"), status("apex-instagram-pt", "profile_views"), status("apex-instagram-pt", "link_clicks"), status("apex-facebook-pt", "page_media_view")], ["held", "refused", "refused", "refused"]);
  t("Page calls use the Page's own token, never in an address", [m.calls.filter((c) => /^\/90/.test(c.path)).every((c) => c.auth === "Bearer PAGE-SECRET"), m.calls.some((c) => /SECRET|access_token=/.test(c.url))], [true, false]);
  t("no token is stored", /SECRET/.test(JSON.stringify(["social_connection", "social_job", "social_post", "social_metric_status"].map((n) => rows(env, "SELECT * FROM " + n)))), false);

  let c = await card(env, "apex-instagram-pt");
  t("the screen gets the six posts and the story", [c.posts.filter((p) => p.type === "reel").length, c.posts.filter((p) => p.type === "story").length], [6, 1]);
  t("a post's numbers on the screen", c.posts.find((p) => p.type === "reel").numbers, { views: 41, reach: 20, likes: 2, comments: 2, shares: 2, saves: 0 });
  t("story numbers on the screen: link clicks refused stays empty", (({ views, replies, taps_forward, exits, taps_back, link_clicks }) => ({ views, replies, taps_forward, exits, taps_back, link_clicks }))(c.posts.find((p) => p.type === "story").numbers), { views: 7, replies: 0, taps_forward: 4, exits: 1, taps_back: null, link_clicks: null });
  c = await card(env, "apex-facebook-pt");
  t("a Page post without read_insights: views, reach, shares, saves empty, never zero", c.posts[0].numbers, { views: null, reach: null, likes: 2, comments: 0, shares: null, saves: null });
  t("the Page card lists what is not available", ["page_media_view", "post_media_view"].every((n) => c.missing.refused.includes(n)), true);

  const calls = m.calls.length, before = one(env, "SELECT rows_written n FROM social_usage").n;
  await socialTick(env, T0 + 62 * MIN, m.deps);
  t("between runs only the 15 minute look calls Meta", m.calls.slice(calls).every((x) => /\/media$|insights$|^\/me\/|^\/\d+$/.test(x.path)), true);
  m.views = 90;
  await socialRefresh(env, "apex", "apex-instagram-pt", T0 + 2 * HOUR, m.deps);
  await ticks(env, m, T0 + 2 * HOUR + 5 * MIN, 3);
  t("Refresh now reads the posts again the same day", value(env, reel, "views"), 90);
  t("rows written stay counted and small", [one(env, "SELECT rows_written n FROM social_usage").n > before, one(env, "SELECT rows_written n FROM social_usage").n < 10000], [true, true]);

  const e2 = makeEnv(), m2 = meta(); m2.storyFew = true;
  await ticks(e2, m2, T0, 6);
  t("a story with too few viewers: nothing saved, marked held", [value(e2, "apex-instagram-pt:11177", "views"), (one(e2, "SELECT status FROM social_metric_status WHERE scope = 'story' AND metric = 'views'") || {}).status], [null, "held"]);
  m2.storyFew = false;
  await ticks(e2, m2, T0 + 5 * HOUR, 6);
  t("the next run asks the story again and saves it", value(e2, "apex-instagram-pt:11177", "views"), 7);

  const e3 = makeEnv(), m3 = meta();
  await socialTick(e3, T0, m3.deps);
  m3.rate = true;
  await socialTick(e3, T0 + 20 * MIN, m3.deps);
  t("a rate limit waits an hour and writes no number", one(e3, "SELECT last_error e FROM social_job WHERE job = 'insights' AND last_error IS NOT NULL").e, "meta 4");

  const e4 = makeEnv(), m4 = meta();
  e4.raw.exec("INSERT INTO social_connection (id, business_id, network, account_key, language, name, handle, last_success_at) VALUES ('c1', 'client-1', 'instagram', 'pt', 'pt', 'C', 'apexbusinesssystem', 'x')");
  await ticks(e4, m4, T0, 6);
  t("Apex's token never reads for a client", one(e4, "SELECT COUNT(*) n FROM social_job WHERE business_id = 'client-1'").n, 0);

  const e5 = makeEnv(), m5 = meta(); m5.stories = 30;
  await ticks(e5, m5, T0, 24);
  t("30 stories on each account are all read, and posts and account numbers still arrive",
    [one(e5, "SELECT COUNT(*) n FROM social_post_state s JOIN social_post p ON p.id = s.post_id WHERE p.type = 'story'").n,
      one(e5, "SELECT COUNT(*) n FROM social_post_state s JOIN social_post p ON p.id = s.post_id WHERE p.type = 'reel'").n,
      one(e5, "SELECT COUNT(DISTINCT connection_id) n FROM social_metric_daily WHERE breakdown = '' AND metric = 'views'").n], [60, 12, 2]);
  const many = await card(e5, "apex-instagram-pt");
  t("stories never push the posts off the screen", [many.posts.filter((p) => p.type === "reel").length, many.posts.filter((p) => p.type === "story").length], [6, 12]);

  const e6 = makeEnv(), m6 = meta(); m6.fault = true;
  await ticks(e6, m6, T0, 6);
  t("a passing fault: the story is not marked read, and it retries later", [one(e6, "SELECT COUNT(*) n FROM social_post_state WHERE post_id LIKE '%77'").n, one(e6, "SELECT tries n FROM social_job WHERE job = 'insights' AND connection_id = 'apex-instagram-pt'").n > 0], [0, true]);
  m6.fault = false;
  await ticks(e6, m6, T0 + 5 * HOUR, 6);
  t("after the fault passes the story is read", value(e6, "apex-instagram-pt:11177", "views"), 7);

  const plan = rows(env, "EXPLAIN QUERY PLAN SELECT value FROM social_post_metric WHERE business_id = 'apex' AND post_id IN ('a','b') AND metric IN ('views') AND day >= '2026-12-01'").map((r) => r.detail).join(" ");
  t("the screen's post query is narrowed by day or by metric", /day>|metric=/.test(plan), true);

  // Story numbers typed by hand show as such until Meta gives its own.
  const e8 = makeEnv(), m8 = meta(); m8.storyFew = true;
  await ticks(e8, m8, T0, 6);
  const story = "apex-instagram-pt:11177";
  e8.raw.prepare("INSERT INTO social_post_metric VALUES ('apex', ?, 'views', '', '2026-12-28', 1, 'hand', '2026-12-28T17:50:00.000Z')").run(story);
  let s8 = (await card(e8, "apex-instagram-pt")).posts.find((p) => p.type === "story");
  t("a hand number shows and is marked", [s8.numbers.views, s8.hand], [1, ["views"]]);
  m8.storyFew = false;
  await ticks(e8, m8, T0 + 5 * HOUR, 6);
  s8 = (await card(e8, "apex-instagram-pt", T0 + 6 * HOUR)).posts.find((p) => p.type === "story");
  t("Meta's later number replaces the hand one", [s8.numbers.views, s8.hand], [7, []]);
  e8.raw.prepare("UPDATE social_post_metric SET fetched_at = '2026-12-30T00:00:00.000Z', day = '2026-12-29' WHERE source = 'hand'").run();
  t("even a newer hand entry never covers Meta's number", (await card(e8, "apex-instagram-pt", T0 + 30 * HOUR)).posts.find((p) => p.type === "story").numbers.views, 7);

  // The live screen on release day: the 15 minute look had run, the full post read had not.
  const e7 = makeEnv(), m7 = meta();
  for (const id of ["apex-instagram-pt", "apex-instagram-en", "apex-facebook-pt", "apex-facebook-en"]) {
    e7.raw.prepare("INSERT INTO social_job (id, business_id, connection_id, job, next_run_at) VALUES (?, 'apex', ?, 'insights', '2099-01-01T00:00:00.000Z')").run(id + ":insights", id);
  }
  await ticks(e7, m7, T0 - 2 * HOUR, 1);
  const early = await card(e7, "apex-instagram-pt");
  t("numbers read in a post's first hours show before the full read", [one(e7, "SELECT COUNT(*) n FROM social_post_metric").n, early.posts[0].numbers],
    [0, { views: 41, reach: 20, likes: 2, comments: 2, shares: null, saves: null }]);

  // ── the page ──
  const nodes = {};
  const node = () => ({ innerHTML: "", textContent: "", className: "", disabled: false });
  const data = await socialCards(env, "apex", T0 + 3 * HOUR);
  const pc = {
    console, Date, Intl, Number, Math, Object, Promise,
    document: { getElementById: (id) => (nodes[id] = nodes[id] || node()), addEventListener() {} },
    isEn: () => true, t: (a, b) => b,
    escHtml: (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    apiFetch: async () => ({ ok: true, status: 200, json: async () => data })
  };
  vm.createContext(pc);
  vm.runInContext(readFileSync(here("datetime.js"), "utf8"), pc);   // the page loads datetime.js first
  vm.runInContext(page.slice(page.indexOf("/* SOCIAL-START */"), page.indexOf("/* SOCIAL-END */")), pc);
  await pc.loadSocial();
  const text = nodes.socialGrid.innerHTML.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  t("notes box on all six cards, escaped, apart from numbers", [(nodes.socialGrid.innerHTML.match(/Our notes/g) || []).length, /Written by us/.test(text)], [6, true]);
  data.channels[0].notes = [{ id: "n1", body: "<b>x</b>", author: "Alice", created_at: "2026-12-28T17:00:00Z" }];
  data.channels[0].posts = [{ type: "story", published_at: "2026-12-28T15:00:00Z", words: "", numbers: { views: 1, replies: 0, reach: null, exits: null }, hand: ["views"] }];
  await pc.loadSocial();
  const first = nodes.socialGrid.innerHTML.split("</article>")[0];
  t("story: what exists, marked by hand, then one sentence", ["views", "added by hand", "after 5 people view it", "&lt;b&gt;x&lt;/b&gt;", "Alice, December 28"].filter((w) => !first.includes(w)), []);
  t("no row of 'not available' on a story", first.includes("not available</dd>"), false);
  t("the page shows posts, stories and missing words", ["Recent posts", "Reel", "Story", "Reel number 1", "views 90", "not available", "taps forward 4", "Not available yet:", "Nothing is broken"].filter((w) => !text.includes(w)), []);
} catch (e) {
  fails++;
  console.log("FAIL  " + (e && e.stack));
}
console.log(fails ? "\n" + fails + " FAILED" : "\nAll passed");
process.exit(fails ? 1 : 0);
