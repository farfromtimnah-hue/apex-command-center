// Business System social numbers, stage 4: YouTube. Connect and disconnect, the
// signed one time state, the wrong channel, sealed sign ins, what is collected,
// the thumbnail report, and every deletion the privacy page promises. Real
// modules and migrations on an in-memory SQLite database, the real Worker route
// code and page script, a FAKE Google. No network, no real key or token.
//
//   node scripts/test-social-youtube.mjs
import { readFileSync, readdirSync } from "node:fs";
import vm from "node:vm";
import { DatabaseSync } from "node:sqlite";
import { socialTick, socialCards, socialRefresh, socialHandSave, socialNoteSave, socialYoutubeStart, socialYoutubeCallback, socialYoutubeDisconnect } from "../worker/social-stats.mjs";
import { youtubeSignState, youtubeReadState, readReachCsv, YT_SCOPES, YT_REDIRECT } from "../worker/social-youtube.mjs";

const here = (p) => new URL("../" + p, import.meta.url);
const worker = readFileSync(here("worker/index.js"), "utf8");
const page = readFileSync(here("social.html"), "utf8");
const moduleSrc = readFileSync(here("worker/social-youtube.mjs"), "utf8");
const migration = ["social_stats", "social_stats_3", "social_notes", "social_youtube"].map((f) => readFileSync(here("migrations/" + f + ".sql"), "utf8")).join("");
function slice(src, a, b) {
  const i = src.indexOf(a), j = src.indexOf(b, i);
  if (i < 0 || j < 0) { throw new Error("marker not found: " + (i < 0 ? a : b)); }
  return src.slice(i, j);
}
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};

const KEY = Buffer.alloc(32, 7).toString("base64");
function makeEnv(extra) {
  const raw = new DatabaseSync(":memory:");
  raw.exec(migration);
  const DB = {
    prepare(sql) {
      let binds = [];
      const stmt = {
        bind: (...b) => { binds = b; return stmt; },
        first: async () => raw.prepare(sql).get(...binds) || null,
        all: async () => ({ results: raw.prepare(sql).all(...binds) }),
        run: async () => { const r = raw.prepare(sql).run(...binds); return { success: true, meta: { changes: Number(r.changes), rows_written: Number(r.changes) } }; }
      };
      return stmt;
    },
    batch: async (list) => { const out = []; for (const s of list) { out.push(await s.run()); } return out; }
  };
  return Object.assign({ raw, DB, SOCIAL_SYNC_ENABLED: "1", YOUTUBE_CLIENT_ID: "client-id-x", YOUTUBE_CLIENT_SECRET: "client-secret-x", TOKEN_ENC_KEY: KEY }, extra || {});
}
const CH = { pt: "UCaKSUu2Xz_aXDnQ5tRr0jIA", en: "UCBcPOoqW7t_Rn7skFw0UniQ" };
const VIDEO = { pt: "vidPT000001", en: "vidEN000001" };

// A fake Google. The refresh token "refresh-pt" reads the PT channel, and so on.
function google() {
  const g = {
    calls: [], alerts: [], revoked: [], jobs: {}, deletedJobs: [], refused: {}, revokeFails: false, scope: YT_SCOPES.join(" "),
    pick: "pt", videoIds: { pt: [VIDEO.pt], en: [VIDEO.en] }, subs: { pt: 17, en: 9 }, refuseDimension: "", afterData: null, snippet: null, channelItems: null
  };
  const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
  g.deps = {
    fetch: async (url, opts) => {
      opts = opts || {};
      const u = new URL(url), method = opts.method || "GET";
      const auth = (opts.headers && opts.headers.Authorization) || "";
      g.calls.push({ url: String(url), method, auth, body: String(opts.body || "") });
      if (u.href === "https://oauth2.googleapis.com/token") {
        const f = new URLSearchParams(String(opts.body));
        if (f.get("grant_type") === "authorization_code") {
          if (f.get("code") !== "good-code") { return reply({ error: "invalid_grant" }, 400); }
          return reply({ access_token: "access-" + g.pick, refresh_token: "refresh-" + g.pick, scope: g.scope });
        }
        const who = f.get("refresh_token").replace("refresh-", "");
        if (g.refused[who]) { return reply({ error: "invalid_grant" }, 400); }
        return reply({ access_token: "access-" + who });
      }
      if (u.href === "https://oauth2.googleapis.com/revoke") {
        if (g.revokeFails) { return reply({ error: "backend" }, 500); }
        g.revoked.push(new URLSearchParams(String(opts.body)).get("token")); return reply({});
      }
      const who = auth.replace("Bearer access-", "");
      if (u.hostname === "www.googleapis.com") {
        const part = u.pathname.split("/").pop();
        if (part === "channels") {
          if (g.afterData) { const f = g.afterData; g.afterData = null; await f(); }
          if (g.channelItems) { return reply({ items: g.channelItems(who) }); }
          return reply({ items: [{ id: CH[who] || "UCstranger00000000000000", snippet: g.snippet && g.snippet[who], statistics: { subscriberCount: String(g.subs[who] || 1), viewCount: "1234", videoCount: "3" }, contentDetails: { relatedPlaylists: { uploads: "UU-" + who } } }] });
        }
        if (part === "playlistItems") { return reply({ items: (g.videoIds[who] || []).map((id) => ({ contentDetails: { videoId: id } })) }); }
        if (part === "videos") {
          return reply({ items: u.searchParams.get("id").split(",").map((id) => ({ id, snippet: { title: "Title " + id, publishedAt: "2026-12-21T12:00:00Z", thumbnails: { medium: { url: "https://i.ytimg.com/vi/" + id + "/m.jpg" } } }, statistics: { viewCount: "40", likeCount: "3" } })) });
        }
      }
      if (u.hostname === "youtubeanalytics.googleapis.com") {
        const dims = u.searchParams.get("dimensions") || "", metrics = u.searchParams.get("metrics").split(",");
        if (g.refuseDimension && dims === g.refuseDimension) { return reply({ error: { code: 400, errors: [{ reason: "badRequest" }] } }, 400); }
        const head = (dims ? dims.split(",") : []).concat(metrics);
        const first = { day: "2026-12-24", video: (g.videoIds[who] || [])[0], elapsedVideoTimeRatio: 0.01 };
        const row = head.map((h) => (h in first ? first[h] : metrics.includes(h) ? 5 : "X"));
        return reply({ columnHeaders: head.map((name) => ({ name })), rows: [row] });
      }
      if (u.hostname === "youtubereporting.googleapis.com") {
        const path = u.pathname.replace("/v1", "");
        if (path === "/jobs" && method === "GET") { return reply({ jobs: g.jobs[who] ? [g.jobs[who]] : [] }); }
        if (path === "/jobs" && method === "POST") { g.jobs[who] = { id: "job-" + who, reportTypeId: JSON.parse(opts.body).reportTypeId }; return reply(g.jobs[who]); }
        if (path === "/jobs/job-" + who && method === "DELETE") { delete g.jobs[who]; g.deletedJobs.push(who); return reply({}, 200); }
        if (path === "/jobs/job-" + who + "/reports") {
          if (u.searchParams.get("createdAfter")) { return reply({}); }
          return reply({ reports: [
            { createTime: "2026-12-27T00:00:00Z", downloadUrl: "https://youtubereporting.googleapis.com/v1/media/" + who },
            { createTime: "2026-12-26T00:00:00Z", downloadUrl: "https://evil.example/steal" }] });
        }
        if (path === "/media/" + who) { return reply("date,channel_id,video_id,video_thumbnail_impressions,video_thumbnail_impressions_ctr\n20261225," + CH[who] + "," + g.videoIds[who][0] + ",120,0.05\n"); }
      }
      return reply({ error: { code: 404 } }, 404);
    },
    open: async (env, sealed) => String(sealed).replace(/^sealed:/, ""),
    seal: async (env, v) => "sealed:" + v,
    notify: async (env, msg) => { g.alerts.push(msg); }
  };
  return g;
}
const T0 = Date.parse("2026-12-28T15:00:00Z"), HOUR = 3600000, DAY = 86400000;
const rows = (env, sql, ...b) => env.raw.prepare(sql).all(...b).map((r) => Object.assign({}, r));
const conn = (env, id) => rows(env, "SELECT * FROM social_connection WHERE id = ?", id)[0];
const n = (env, table, where) => rows(env, "SELECT COUNT(*) n FROM " + table + (where ? " WHERE " + where : ""))[0].n;
const DATA_TABLES = ["social_metric_daily", "social_post", "social_post_metric", "social_youtube_report", "social_metric_status", "social_job", "social_youtube_auth"];
const saved = (env, id) => DATA_TABLES.reduce((sum, x) => sum + n(env, x, x === "social_post_metric" ? "post_id LIKE '" + id + ":%'" : "connection_id = '" + id + "'"), 0);
const card = async (env, id, ms) => (await socialCards(env, "apex", ms || T0)).channels.find((c) => c.id === id);
const stateOf = (url) => new URL(url).searchParams.get("state");
async function connect(env, g, id, ms) {
  g.pick = id.endsWith("pt") ? "pt" : "en";
  const start = await socialYoutubeStart(env, "apex", id, "Alice", ms || T0);
  return socialYoutubeCallback(env, g.deps, { code: "good-code", state: stateOf(start.auth_url) }, ms || T0);
}
async function ticks(env, g, from, count) {
  const out = [];
  for (let i = 0; i < count; i++) { out.push(await socialTick(env, from + i * 5 * 60000, g.deps)); }
  return out;
}

try {
  // ── not set up yet ────────────────────────────────────────────────────────
  {
    const env = makeEnv({ YOUTUBE_CLIENT_ID: "", YOUTUBE_CLIENT_SECRET: "" }), g = google();
    const start = await socialYoutubeStart(env, "apex", "apex-youtube-pt", "Alice", T0);
    t("without the Google project: a plain answer, no address, nothing written", [start.status, start.en, start.auth_url, n(env, "social_oauth_state")], [409, "YouTube is not set up yet. The Google project still has to be made.", undefined, 0]);
    t("the card says so", [(await card(env, "apex-youtube-pt")).youtube.ready, (await card(env, "apex-youtube-pt")).youtube.linked], [false, false]);
    await ticks(env, g, T0, 2);
    t("the tick calls no Google address", g.calls.filter((c) => /google/.test(c.url) && !/graph\.facebook/.test(c.url)).length, 0);
    t("a callback then is refused", (await socialYoutubeCallback(env, g.deps, { code: "good-code", state: "a.b" }, T0)).result, "not_set_up");
  }

  // ── the consent address and the state ─────────────────────────────────────
  {
    const env = makeEnv(), g = google();
    const start = await socialYoutubeStart(env, "apex", "apex-youtube-pt", "Alice", T0);
    const q = new URL(start.auth_url).searchParams;
    t("Google address: read only, offline, the fixed return route and login", [new URL(start.auth_url).host, q.get("scope"), q.get("access_type"), q.get("redirect_uri"), q.get("login_hint")],
      ["accounts.google.com", "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly", "offline", YT_REDIRECT, "resonatesistemas@gmail.com"]);
    t("the address holds no secret", [start.auth_url.includes("client-secret-x"), start.auth_url.includes(KEY)], [false, false]);
    t("another business cannot start it, nor a Meta channel", [(await socialYoutubeStart(env, "client-1", "apex-youtube-pt", "x", T0)).status, (await socialYoutubeStart(env, "apex", "apex-instagram-pt", "x", T0)).status], [404, 404]);
    const state = q.get("state");
    t("a changed state is refused", [await youtubeReadState(env, state.slice(0, -2) + (state.endsWith("A") ? "BB" : "AA"), T0), await youtubeReadState(env, "junk", T0), await youtubeReadState(env, "", T0)], [null, null, null]);
    t("a state signed with another key is refused", await youtubeReadState(makeEnv({ TOKEN_ENC_KEY: Buffer.alloc(32, 9).toString("base64") }), state, T0), null);
    t("a state lasts ten minutes", [!!(await youtubeReadState(env, state, T0 + 9 * 60000)), await youtubeReadState(env, state, T0 + 10 * 60000)], [true, null]);
    const forged = await youtubeSignState(env, { b: "apex", c: "apex-youtube-pt", n: "never-issued", e: T0 + 60000 });
    t("a well signed state Apex never issued is refused", (await socialYoutubeCallback(env, g.deps, { code: "good-code", state: forged }, T0)).result, "expired");
    t("nothing was asked of Google for it", g.calls.length, 0);
    const out = await socialYoutubeCallback(env, g.deps, { code: "good-code", state }, T0);
    t("connects the right channel", out, { result: "ok", connection: "apex-youtube-pt" });
    const calls = g.calls.length;
    t("the same state does not work twice", (await socialYoutubeCallback(env, g.deps, { code: "good-code", state }, T0)).result, "expired");
    t("and the second try asks Google nothing", g.calls.length, calls);
  }

  // ── refusals ──────────────────────────────────────────────────────────────
  {
    const env = makeEnv(), g = google();
    g.pick = "stranger";
    let start = await socialYoutubeStart(env, "apex", "apex-youtube-pt", "Alice", T0);
    let out = await socialYoutubeCallback(env, g.deps, { code: "good-code", state: stateOf(start.auth_url) }, T0);
    t("wrong channel: refused, nothing kept, permission taken back", [out.result, conn(env, "apex-youtube-pt").sealed_refresh, saved(env, "apex-youtube-pt"), g.revoked], ["wrong", null, 0, ["refresh-stranger"]]);
    await connect(env, g, "apex-youtube-en");
    g.revoked.length = 0;
    g.pick = "en";
    start = await socialYoutubeStart(env, "apex", "apex-youtube-pt", "Alice", T0);
    out = await socialYoutubeCallback(env, g.deps, { code: "good-code", state: stateOf(start.auth_url) }, T0);
    t("our other channel on the wrong card: refused, and the connected one is not revoked", [out.result, conn(env, "apex-youtube-pt").sealed_refresh, g.revoked, conn(env, "apex-youtube-en").sealed_refresh], ["wrong", null, [], "sealed:refresh-en"]);
    g.pick = "pt"; g.scope = YT_SCOPES[0];
    start = await socialYoutubeStart(env, "apex", "apex-youtube-pt", "Alice", T0);
    t("a missing permission is refused", (await socialYoutubeCallback(env, g.deps, { code: "good-code", state: stateOf(start.auth_url) }, T0)).result, "scopes");
    t("and nothing is kept", conn(env, "apex-youtube-pt").sealed_refresh, null);
    start = await socialYoutubeStart(env, "apex", "apex-youtube-pt", "Alice", T0);
    t("she presses cancel at Google", (await socialYoutubeCallback(env, g.deps, { error: "access_denied", state: stateOf(start.auth_url) }, T0)).result, "denied");
    start = await socialYoutubeStart(env, "apex", "apex-youtube-pt", "Alice", T0);
    t("a bad code", (await socialYoutubeCallback(env, g.deps, { code: "bad", state: stateOf(start.auth_url) }, T0)).result, "failed");
  }

  // ── a connected channel is never cut off by something else ───────────────
  {
    const env = makeEnv(), g = google();
    await connect(env, g, "apex-youtube-pt");
    const real = g.deps.fetch;
    g.deps.fetch = async (url, opts) => String(url).includes("/youtube/v3/channels?part=id") ? { ok: false, status: 500, json: async () => ({ error: { code: 500 } }) } : real(url, opts);
    t("a Google fault during a reconnect revokes nothing", [(await connect(env, g, "apex-youtube-pt")).result, g.revoked, conn(env, "apex-youtube-pt").sealed_refresh], ["failed", [], "sealed:refresh-pt"]);
    g.deps.fetch = real;
    g.revokeFails = true;
    await socialYoutubeDisconnect(env, "apex", "apex-youtube-pt", T0, g.deps);
    g.revokeFails = false;
    await connect(env, g, "apex-youtube-pt");
    await socialTick(env, T0 + HOUR, g.deps);
    t("an old waiting revoke is dropped when she reconnects", [g.revoked, n(env, "social_youtube_revoke"), conn(env, "apex-youtube-pt").state], [[], 0, "connected"]);
  }
  {
    const env = makeEnv(), g = google();
    await connect(env, g, "apex-youtube-pt");
    const real = g.deps.fetch;
    let done = false;
    g.deps.fetch = async (url, opts) => {
      if (!done && String(url).includes("part=contentDetails")) { done = true; await socialYoutubeDisconnect(env, "apex", "apex-youtube-pt", T0 + HOUR, g.deps); return { ok: false, status: 401, json: async () => ({ error: { code: 401 } }) }; }
      return real(url, opts);
    };
    await socialTick(env, T0 + HOUR, g.deps);
    t("disconnected during a collection run: no job row or anything else comes back", [done, saved(env, "apex-youtube-pt")], [true, 0]);
  }
  {
    const env = makeEnv(), g = google();
    await connect(env, g, "apex-youtube-pt");
    env.raw.exec("DROP TABLE social_youtube_revoke; DROP TABLE social_youtube_auth;");
    env.SOCIAL_META_TOKEN = "meta";
    const out = await socialTick(env, T0 + HOUR, g.deps);
    t("a missing YouTube table never stops the rest of the social job", [Array.isArray(out.ran), out.ran.some((r) => r.id.startsWith("apex-instagram"))], [true, true]);
  }
  {
    const env = makeEnv(), g = google();
    await connect(env, g, "apex-youtube-pt");
    await ticks(env, g, T0 + 5 * 60000, 3);
    const before = n(env, "social_post_metric", "metric = 'viewCount'");
    await socialRefresh(env, "apex", "apex-youtube-pt", T0 + DAY, g.deps);
    await ticks(env, g, T0 + DAY + 60000, 2);
    t("an unchanged video number is not saved again the next day", n(env, "social_post_metric", "metric = 'viewCount'"), before);
    await socialRefresh(env, "apex", "apex-youtube-pt", T0 + 8 * DAY, g.deps);
    await ticks(env, g, T0 + 8 * DAY + 60000, 2);
    t("but it is saved again after a week", n(env, "social_post_metric", "metric = 'viewCount'"), before + 1);
    t("the terms and privacy links stay when connected", /if \(!shownLegal\) \{ h \+= ytLegalHtml\(\); \}/.test(page), true);
  }

  for (const part of ["playlistItems", "videos"]) {
    const env = makeEnv(), g = google();
    await connect(env, g, "apex-youtube-pt");
    const real = g.deps.fetch;
    let once = true;
    g.deps.fetch = async (url, opts) => {
      if (once && new URL(url).pathname === "/youtube/v3/" + part) { once = false; return { ok: false, status: 500, json: async () => ({ error: { code: 500 } }) }; }
      return real(url, opts);
    };
    await socialTick(env, T0 + HOUR, g.deps);
    await socialTick(env, T0 + 3 * HOUR, g.deps);
    t("a passing fault on " + part + " does not lose the thumbnail history", [once, n(env, "social_post_metric", "metric = 'video_thumbnail_impressions'")], [false, 1]);
  }
  {
    const env = makeEnv(), g = google();
    await connect(env, g, "apex-youtube-pt");
    const real = g.deps.fetch;
    let done = false;
    g.deps.fetch = async (url, opts) => {
      if (!done && String(url).includes("part=contentDetails")) {
        done = true;
        await socialYoutubeDisconnect(env, "apex", "apex-youtube-pt", T0 + HOUR, g.deps);
        await socialHandSave(env, "apex", { connection_id: "apex-youtube-pt", metric: "subscriberCount", value: "20", day: "2026-12-28" }, T0 + HOUR);
        await socialYoutubeStart(env, "apex", "apex-youtube-pt", "Alice", T0 + HOUR);
        return { ok: false, status: 401, json: async () => ({ error: { code: 401 } }) };
      }
      return real(url, opts);
    };
    await socialTick(env, T0 + HOUR, g.deps);
    t("the old run's cleanup leaves a new Connect and a hand number alone", [n(env, "social_oauth_state"), n(env, "social_metric_daily", "source = 'hand'"), n(env, "social_job")], [1, 1, 0]);
  }

  // ── the name and handle are read again every day (Google: stored data refreshed within 30 days) ──
  {
    const seedOld = (env, id) => env.raw.prepare("UPDATE social_connection SET name = 'Old Name', handle = 'oldname' WHERE id = ?").run(id);
    const nameOf = (env, id) => { const r = conn(env, id); return [r.name, r.handle]; };
    // 1. a renamed channel: the row reads the new name and handle after one run
    {
      const env = makeEnv(), g = google();
      await connect(env, g, "apex-youtube-pt");
      seedOld(env, "apex-youtube-pt");
      g.snippet = { pt: { title: "New Name", customUrl: "@newname" } };
      await ticks(env, g, T0 + 8 * DAY, 3);
      t("refresh 1: a renamed channel is saved with its new name and handle (the @ removed)", nameOf(env, "apex-youtube-pt"), ["New Name", "newname"]);
      // unchanged text: no second write of that row
      const before = n(env, "social_connection", "name = 'New Name'");
      await ticks(env, g, T0 + 9 * DAY, 3);
      t("refresh 1b: the same name again changes nothing and the row count is the same", [before, n(env, "social_connection", "name = 'New Name'")], [1, 1]);
    }
    // 2. Google sends no snippet: nothing changes
    {
      const env = makeEnv(), g = google();
      await connect(env, g, "apex-youtube-pt");
      seedOld(env, "apex-youtube-pt");
      await ticks(env, g, T0 + 8 * DAY, 3);
      t("refresh 2: no snippet in Google's answer: name and handle stay as saved, and the numbers job still ran", [nameOf(env, "apex-youtube-pt"), n(env, "social_post", "connection_id = 'apex-youtube-pt'") > 0], [["Old Name", "oldname"], true]);
      g.snippet = { pt: { title: "", customUrl: "@ghost" } };
      await ticks(env, g, T0 + 9 * DAY, 3);
      t("refresh 2b: a snippet with an empty title is not trusted: nothing changes", nameOf(env, "apex-youtube-pt"), ["Old Name", "oldname"]);
    }
    // 3. another channel of the same login comes back: its name is never taken
    {
      const env = makeEnv(), g = google();
      await connect(env, g, "apex-youtube-pt");
      seedOld(env, "apex-youtube-pt");
      g.channelItems = (who) => [{ id: CH.en, snippet: { title: "Other Channel", customUrl: "@other" }, statistics: { subscriberCount: "5" }, contentDetails: { relatedPlaylists: { uploads: "UU-en" } } }];
      await ticks(env, g, T0 + 8 * DAY, 3);
      t("refresh 3: only another channel came back: this row keeps its name, and the other row is not touched", [nameOf(env, "apex-youtube-pt"), conn(env, "apex-youtube-en").name === "Other Channel"], [["Old Name", "oldname"], false]);
      g.channelItems = (who) => [
        { id: CH.en, snippet: { title: "Other Channel", customUrl: "@other" }, statistics: { subscriberCount: "5" } },
        { id: CH.pt, snippet: { title: "Right One", customUrl: "@rightone" }, statistics: { subscriberCount: "17" }, contentDetails: { relatedPlaylists: { uploads: "UU-pt" } } }];
      await ticks(env, g, T0 + 9 * DAY, 3);
      t("refresh 3b: with both back, this row takes its own channel's name only", [nameOf(env, "apex-youtube-pt"), conn(env, "apex-youtube-en").name !== "Other Channel"], [["Right One", "rightone"], true]);
    }
    // 4. hostile text is stored cleaned and capped
    {
      const env = makeEnv(), g = google();
      await connect(env, g, "apex-youtube-pt");
      g.snippet = { pt: { title: "Bad\u202e Na\u200bme\u0000" + "x".repeat(200), customUrl: "@ha<b>nd\u202ele" + "y".repeat(100) } };
      await ticks(env, g, T0 + 8 * DAY, 3);
      const [nm, hd] = nameOf(env, "apex-youtube-pt");
      t("refresh 4: control, bidi and zero width characters are removed, the name is capped at 80 and the handle at 40 (cut first, as at connect) with only handle characters", [nm.startsWith("Bad Name"), Array.from(nm).length, /[\u0000-\u001f\u202a-\u202e\u200b]/.test(nm), hd.length <= 40 && hd.length > 30, /^[A-Za-z0-9._-]+$/.test(hd)], [true, 80, false, true, true]);
      g.snippet = { pt: { title: "Plain Name" } };
      await ticks(env, g, T0 + 9 * DAY, 3);
      t("refresh 4b: no customUrl from Google clears the saved handle (Google's current answer), the name updates", nameOf(env, "apex-youtube-pt"), ["Plain Name", null]);
    }
    // 5. disconnected while the run works: no name is written
    {
      const env = makeEnv(), g = google();
      await connect(env, g, "apex-youtube-pt");
      seedOld(env, "apex-youtube-pt");
      g.snippet = { pt: { title: "Late Name", customUrl: "@late" } };
      g.afterData = async () => { await socialYoutubeDisconnect(env, "apex", "apex-youtube-pt", T0 + 8 * DAY, g.deps); };
      await ticks(env, g, T0 + 8 * DAY, 3);
      t("refresh 5: the sign in was removed during the run: the new name is never written, and nothing of the channel is left", [nameOf(env, "apex-youtube-pt"), conn(env, "apex-youtube-pt").sealed_refresh, saved(env, "apex-youtube-pt")], [["Old Name", "oldname"], null, 0]);
    }
    // 5b. a refused sign in: no new name is written with a dead grant
    {
      const env = makeEnv(), g = google();
      await connect(env, g, "apex-youtube-pt");
      g.snippet = { pt: { title: "Will Go", customUrl: "@go" } };
      await ticks(env, g, T0 + 8 * DAY, 3);
      g.refused.pt = true;
      g.snippet = { pt: { title: "Never Seen", customUrl: "@never" } };
      await socialTick(env, T0 + 16 * DAY, g.deps);
      await socialTick(env, T0 + 16 * DAY + 5 * 60000, g.deps);
      t("refresh 5b: Google refuses the sign in (invalid_grant): the new name is not written, the existing revoke and delete rules are untouched", nameOf(env, "apex-youtube-pt"), ["Will Go", "go"]);
    }
    // 6. both of Apex's own channels refresh
    {
      const env = makeEnv(), g = google();
      await connect(env, g, "apex-youtube-pt"); await connect(env, g, "apex-youtube-en");
      g.snippet = { pt: { title: "PT New", customUrl: "@ptnew" }, en: { title: "EN New", customUrl: "@ennew" } };
      await ticks(env, g, T0 + 8 * DAY, 6);
      t("refresh 6: both of Apex's own channels are refreshed", [nameOf(env, "apex-youtube-pt"), nameOf(env, "apex-youtube-en")], [["PT New", "ptnew"], ["EN New", "ennew"]]);
    }
    // the code path reads the snippet in the existing call, with no extra Google request
    t("refresh 7: one channels call carries contentDetails and snippet together (no extra request), and no new permission is added", [/channels\?part=contentDetails,snippet&mine=true/.test(moduleSrc), YT_SCOPES.length], [true, 2]);
  }

  // ── connected: numbers, collection, the report job ────────────────────────
  {
    const env = makeEnv(), g = google();
    await connect(env, g, "apex-youtube-pt");
    const row = conn(env, "apex-youtube-pt");
    t("sign in stored sealed, in the refresh column only", [row.sealed_refresh, row.sealed_token, row.state, row.scopes], ["sealed:refresh-pt", null, "connected", YT_SCOPES.join(" ")]);
    t("the thumbnail report job is started at once", g.jobs.pt && g.jobs.pt.reportTypeId, "channel_reach_basic_a1");
    let c = await card(env, "apex-youtube-pt");
    t("the card has YouTube's counts at once, and no calculated change", [c.numbers.map((x) => x.value), c.state, c.change, c.youtube.linked], [[17, 1234], "connected", null, true]);
    await socialTick(env, T0 + 8 * DAY, g.deps);
    t("a week later there is still no change line", (await card(env, "apex-youtube-pt", T0 + 8 * DAY)).change, null);
    await ticks(env, g, T0 + 8 * DAY + 5 * 60000, 3);
    t("splits and the retention curve are kept as YouTube sent them", rows(env, "SELECT scope || ':' || report k FROM social_youtube_report ORDER BY k").map((r) => r.k),
      ["account:content_type", "account:country", "account:demographics", "account:device", "account:subscribed", "account:totals", "account:traffic",
        "video:" + VIDEO.pt + ":country", "video:" + VIDEO.pt + ":demographics", "video:" + VIDEO.pt + ":device", "video:" + VIDEO.pt + ":retention", "video:" + VIDEO.pt + ":subscribed", "video:" + VIDEO.pt + ":traffic"]);
    t("daily numbers under YouTube's own names", rows(env, "SELECT metric FROM social_metric_daily WHERE connection_id = 'apex-youtube-pt' AND day = '2026-12-24' ORDER BY metric").map((r) => r.metric),
      ["averageViewDuration", "averageViewPercentage", "comments", "engagedViews", "estimatedMinutesWatched", "likes", "shares", "subscribersGained", "subscribersLost", "views"]);
    t("thumbnail impressions and click rate by their day", rows(env, "SELECT metric, day, value FROM social_post_metric WHERE metric LIKE 'video_thumbnail%' ORDER BY metric"),
      [{ metric: "video_thumbnail_impressions", day: "2026-12-25", value: 120 }, { metric: "video_thumbnail_impressions_ctr", day: "2026-12-25", value: 0.05 }]);
    t("a report link outside Google is never fetched", g.calls.some((x) => x.url.includes("evil.example")), false);
    t("tokens go in a header or to Google's token address, never in a web address", g.calls.some((x) => /access-|refresh-|client-secret/.test(x.url)), false);
    c = await card(env, "apex-youtube-pt", T0 + 8 * DAY);
    t("the screen view: period totals from YouTube and one video", [c.youtube.period.numbers.views, c.youtube.videos.length, c.youtube.videos[0].words, c.youtube.videos[0].numbers.viewCount], [5, 1, "Title " + VIDEO.pt, 40]);
    t("YouTube numbers stay on YouTube cards", (await socialCards(env, "apex", T0)).channels.filter((x) => x.network !== "youtube").map((x) => [x.youtube, x.posts.length, x.numbers.every((m) => m.value === null)]).every((x) => x[0] === undefined && x[1] === 0 && x[2]), true);
    const before = n(env, "social_post_metric");
    await socialTick(env, T0 + 8 * DAY + HOUR, g.deps);
    t("an idle tick adds nothing", n(env, "social_post_metric"), before);
    g.videoIds.pt = [];
    await socialRefresh(env, "apex", "apex-youtube-pt", T0 + 9 * DAY, g.deps);
    await ticks(env, g, T0 + 9 * DAY + 60000, 2);
    t("a video removed on YouTube is removed from Apex", [n(env, "social_post"), n(env, "social_youtube_report", "scope LIKE 'video:%'")], [0, 0]);
  }
  {
    const env = makeEnv(), g = google();
    g.refuseDimension = "ageGroup,gender";
    await connect(env, g, "apex-youtube-pt");
    await ticks(env, g, T0 + 5 * 60000, 2);
    t("a refused report is noted and saves no number", [rows(env, "SELECT status FROM social_metric_status WHERE metric = 'demographics' AND scope = 'youtube'")[0].status, n(env, "social_youtube_report", "report = 'demographics'")], ["refused", 0]);
    t("the card lists it as not available", (await card(env, "apex-youtube-pt")).missing.refused.includes("demographics"), true);
  }

  // ── disconnect ────────────────────────────────────────────────────────────
  {
    const env = makeEnv(), g = google();
    await connect(env, g, "apex-youtube-pt");
    await connect(env, g, "apex-youtube-en");
    await ticks(env, g, T0 + 5 * 60000, 4);
    await socialHandSave(env, "apex", { connection_id: "apex-youtube-pt", metric: "subscriberCount", value: "18", day: "2026-12-28" }, T0);
    await socialNoteSave(env, "apex", { connection_id: "apex-youtube-pt", text: "Shorter opening" }, T0, "Alice");
    const other = saved(env, "apex-youtube-en");
    t("both channels hold data first", [saved(env, "apex-youtube-pt") > 20, other > 20], [true, true]);
    t("another business cannot disconnect it", (await socialYoutubeDisconnect(env, "client-1", "apex-youtube-pt", T0, g.deps)).status, 404);
    const out = await socialYoutubeDisconnect(env, "apex", "apex-youtube-pt", T0, g.deps);
    t("revoked at Google, report job removed", [out.revoked, g.revoked, g.deletedJobs], [true, ["refresh-pt"], ["pt"]]);
    t("every saved YouTube row of that channel is gone, hand numbers too", [saved(env, "apex-youtube-pt"), n(env, "social_post_state", "post_id LIKE 'apex-youtube-pt:%'")], [0, 0]);
    const row = conn(env, "apex-youtube-pt");
    t("the sign in is gone and the card starts over", [row.sealed_refresh, row.state, row.last_success_at, row.account_id], [null, "not_connected", null, CH.pt]);
    t("the other channel and our notes are untouched", [saved(env, "apex-youtube-en"), n(env, "social_note")], [other, 1]);
    await ticks(env, g, T0 + DAY, 3);
    t("nothing comes back for the disconnected channel", saved(env, "apex-youtube-pt"), 0);
  }
  {
    const env = makeEnv(), g = google();
    await connect(env, g, "apex-youtube-pt");
    g.revokeFails = true;
    const out = await socialYoutubeDisconnect(env, "apex", "apex-youtube-pt", T0, g.deps);
    t("Google not answering the revoke: data still deleted, said plainly, kept to retry", [out.revoked, saved(env, "apex-youtube-pt"), n(env, "social_youtube_revoke")], [false, 0, 1]);
    g.revokeFails = false;
    await socialTick(env, T0 + HOUR, g.deps);
    t("the revoke is tried again and then forgotten", [g.revoked, n(env, "social_youtube_revoke")], [["refresh-pt"], 0]);
  }
  {
    const env = makeEnv(), g = google();
    await connect(env, g, "apex-youtube-pt");
    g.afterData = async () => { await socialYoutubeDisconnect(env, "apex", "apex-youtube-pt", T0 + DAY, g.deps); };
    await socialRefresh(env, "apex", "apex-youtube-pt", T0 + DAY, g.deps);
    t("disconnected while Google was answering: nothing written back", [saved(env, "apex-youtube-pt"), conn(env, "apex-youtube-pt").state], [0, "not_connected"]);
  }

  // ── the permission check and the deletions it forces ──────────────────────
  {
    const env = makeEnv(), g = google();
    await connect(env, g, "apex-youtube-pt");
    env.SOCIAL_SYNC_ENABLED = "0";
    await socialTick(env, T0 + DAY + HOUR, g.deps);
    t("checked with Google even with saving off", rows(env, "SELECT auth_checked_at a FROM social_youtube_auth")[0].a, new Date(T0 + DAY + HOUR).toISOString());
    g.refused.pt = true;
    await socialTick(env, T0 + 3 * DAY, g.deps);
    t("refused: the card asks to reconnect, data kept for now", [conn(env, "apex-youtube-pt").state, saved(env, "apex-youtube-pt") > 0], ["needs_reconnect", true]);
    await socialTick(env, T0 + 9 * DAY, g.deps);
    t("six days later still kept", saved(env, "apex-youtube-pt") > 0, true);
    await socialTick(env, T0 + 10 * DAY + 60000, g.deps);
    t("after 7 days refused: deleted, sign in dropped, she is told", [saved(env, "apex-youtube-pt"), conn(env, "apex-youtube-pt").sealed_refresh, g.alerts.filter((a) => /deleted/.test(a)).length], [0, null, 1]);
  }
  {
    const env = makeEnv(), g = google();
    await connect(env, g, "apex-youtube-pt");
    env.YOUTUBE_CLIENT_SECRET = "";
    await socialTick(env, T0 + 28 * DAY, g.deps);
    t("cannot be checked: kept at 28 days", saved(env, "apex-youtube-pt") > 0, true);
    await socialTick(env, T0 + 29 * DAY, g.deps);
    t("deleted before 30 days pass without a check", saved(env, "apex-youtube-pt"), 0);
  }
  {
    const env = makeEnv(), g = google();
    await connect(env, g, "apex-youtube-pt");
    await ticks(env, g, T0 + 5 * 60000, 2);
    env.SOCIAL_SYNC_ENABLED = "0";
    await socialTick(env, T0 + 31 * DAY, g.deps);
    t("a good check: titles and pictures older than 30 days are dropped, statistics stay", [n(env, "social_post", "first_words IS NOT NULL OR thumbnail_url IS NOT NULL"), n(env, "social_post"), n(env, "social_post_metric") > 0], [0, 1, true]);
  }

  // ── the promises in the code itself ───────────────────────────────────────
  {
    t("only the two read only permissions", (moduleSrc.match(/auth\/[a-z.\-]+/g) || []).sort(), ["auth/youtube.readonly", "auth/yt-analytics.readonly"]);
    t("no AI is reachable from the YouTube code", /env\.AI\b|anthropic|claude|gemini|openai|x\.ai/i.test(moduleSrc), false);
    const readers = readdirSync(here("worker/mcp")).filter((f) => f.endsWith(".mjs") && /social_/.test(readFileSync(here("worker/mcp/" + f), "utf8")));
    t("the Claude connector reads no social table", [readers, /social_(youtube|post|metric|connection)/.test(worker)], [[], false]);
    t("the new migration only adds", /\b(DROP|ALTER|DELETE|UPDATE|REPLACE)\b/i.test(migration.replace(/--.*$/gm, "")), false);
    t("every new table is in the business deletion registry", ["social_oauth_state", "social_youtube_auth", "social_youtube_report", "social_youtube_revoke"].filter((x) => !JSON.parse(readFileSync(here("data/deletion-registry-v1.json"), "utf8")).tables[x]), []);
    t("reach report reading takes both date forms and refuses junk", readReachCsv("date,video_id,video_thumbnail_impressions,video_thumbnail_impressions_ctr\n2026-12-25,abcde12345,2,\nbad,x,1,1"), [{ day: "2026-12-25", video: "abcde12345", impressions: 2, ctr: null }]);
  }

  // ── the return route ──────────────────────────────────────────────────────
  {
    const env = makeEnv(), g = google();
    const ctx = {
      console: { log() {}, error() {} }, Date, URL, encodeURIComponent, Response, fetch: g.deps.fetch, tokenOpen: g.deps.open, tokenSeal: g.deps.seal, notifyNicoleTelegram: g.deps.notify,
      socialYoutubeCallback
    };
    vm.createContext(ctx);
    vm.runInContext(slice(worker, "function socialDeps()", "async function handleBsSocial"), ctx);
    vm.runInContext(slice(worker, "var SOCIAL_PAGE_URL", "// Router for the Business System routes"), ctx);
    const start = await socialYoutubeStart(env, "apex", "apex-youtube-pt", "Alice", Date.now());
    let res = await ctx.handleSocialGoogleCallback({ url: YT_REDIRECT + "?code=good-code&state=" + encodeURIComponent(stateOf(start.auth_url)) }, env);
    t("back to the Social page with one word, nothing from Google in the address", [res.status, res.headers.get("Location"), res.headers.get("Cache-Control"), res.headers.get("Referrer-Policy")],
      [302, "https://apex.resonateai.online/social.html?youtube=ok&channel=apex-youtube-pt", "no-store", "no-referrer"]);
    res = await ctx.handleSocialGoogleCallback({ url: YT_REDIRECT + "?code=%3Cscript%3E&state=nope" }, env);
    t("a junk visit", res.headers.get("Location"), "https://apex.resonateai.online/social.html?youtube=expired");
    t("the route needs no Apex sign in and is registered once", (worker.match(/path === "\/api\/bs\/social\/google\/callback"/g) || []).length, 1);
  }

  // ── the screen ────────────────────────────────────────────────────────────
  {
    const env = makeEnv(), g = google();
    await connect(env, g, "apex-youtube-en");
    await ticks(env, g, T0 + 5 * 60000, 2);
    const nodes = {};
    const node = () => ({ innerHTML: "", textContent: "", className: "", disabled: false });
    let en = true, native = false, posted = [], went = "", replaced = "", data = await socialCards(env, "apex", T0);
    const window = {
      location: { search: "?youtube=wrong&channel=apex-youtube-pt", pathname: "/social.html", assign: (u) => { went = u; } },
      history: { replaceState: (a, b, u) => { replaced = u; } },
      apexIsNative: () => native
    };
    const pc = {
      window, console, Date, Intl, Number, Math, Object, Promise, URLSearchParams,
      document: { getElementById: (id) => (nodes[id] = nodes[id] || node()), addEventListener() {} },
      isEn: () => en, t: (a, b) => (en ? b : a),
      escHtml: (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
      apiFetch: async (path, opts) => {
        posted.push([path, opts && opts.body]);
        const out = path === "/api/bs/social" ? data : path.endsWith("/start") ? { auth_url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" } : { disconnected: true, revoked: true };
        return { ok: true, status: 200, json: async () => out };
      }
    };
    vm.createContext(pc);
    vm.runInContext(readFileSync(here("datetime.js"), "utf8"), pc);   // the page loads datetime.js first
    vm.runInContext(slice(page, "/* SOCIAL-START */", "/* SOCIAL-END */"), pc);
    pc.readYoutubeReturn();
    await pc.loadSocial();
    const html = () => nodes.socialGrid.innerHTML;
    const cardHtml = (id) => slice(html() + '<article class="sc-card" data-channel="end"', 'data-channel="' + id + '"', "</article>");
    const text = (id) => cardHtml(id).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    t("the wrong channel message is on that card and the address is cleaned", [text("apex-youtube-pt").includes("Wrong channel: nothing was connected."), replaced], [true, "/social.html"]);
    t("not connected: Connect button, the login, the terms", ["Connect YouTube", "resonatesistemas@gmail.com", "Apex Business System BR", "YouTube Terms of Service", "Remove access at Google"].filter((w) => !text("apex-youtube-pt").includes(w)), []);
    t("connected: Disconnect, YouTube's numbers and the video", ["Disconnect YouTube", "YouTube's numbers", "views", "subscribers gained", "Recent videos", "Title " + VIDEO.en, "120 impressions", "click rate as YouTube reports it 0.05"].filter((w) => !text("apex-youtube-en").includes(w)), []);
    t("no change line and no 'more' or 'fewer' on YouTube", /\d (more|fewer) in \d/.test(text("apex-youtube-en")), false);
    en = false; pc.render();
    t("Portuguese", ["Desconectar o YouTube", "Os números do YouTube", "Vídeos recentes"].filter((w) => !text("apex-youtube-en").includes(w)), []);
    en = true; pc.render();
    await pc.connectYoutube("apex-youtube-pt");
    t("Connect goes to Google", [posted.filter((x) => x[0] === "/api/bs/social/youtube/start")[0][1].connection_id, went.startsWith("https://accounts.google.com/")], ["apex-youtube-pt", true]);
    vm.runInContext('state.ytRemove = "apex-youtube-en"; render();', pc);
    t("Disconnect asks on the page first and says what goes", [text("apex-youtube-en").includes("Disconnect and delete? Apex takes back its permission at Google and deletes the saved YouTube data at once: the channel's name and ID, the numbers, the reports, the video list, the scheduled videos and the uploaded video files no other post uses."), posted.some((x) => x[0].endsWith("/disconnect"))], [true, false]);
    await pc.disconnectYoutube();
    t("yes sends that channel", posted.filter((x) => x[0].endsWith("/disconnect"))[0][1].connection_id, "apex-youtube-en");
    native = true; pc.render();
    t("in the phone app it says to use a browser, with no Connect button", [text("apex-youtube-pt").includes("open Apex in a web browser"), /onclick="connectYoutube/.test(cardHtml("apex-youtube-pt"))], [true, false]);
    t("no browser pop-ups on the page", /(^|[^A-Za-z.])(alert|confirm|prompt)\(/.test(page), false);
  }
} catch (e) {
  fails++;
  console.log("FAIL  " + (e && e.stack));
}
console.log(fails ? "\n" + fails + " FAILED" : "\nAll passed");
process.exit(fails ? 1 : 0);
