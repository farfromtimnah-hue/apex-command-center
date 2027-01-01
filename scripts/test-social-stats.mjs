// Business System social numbers, stages 1 and 2 (2026-12-28): daily saving,
// "Refresh now", numbers added by hand, the six cards and the walls between
// businesses. Real module, real migration on an in-memory SQLite database,
// real routes and page script, FAKE platform answers. No network, no real token.
//
//   node scripts/test-social-stats.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { DatabaseSync } from "node:sqlite";
import { socialTick, socialCards, socialRefresh, socialHandSave, socialHandRemove, socialNoteSave, socialNoteRemove, socialNextDaily, socialDay, socialYoutubeStart, socialYoutubeDisconnect } from "../worker/social-stats.mjs";

const here = (p) => new URL("../" + p, import.meta.url);
const worker = readFileSync(here("worker/index.js"), "utf8");
const page = readFileSync(here("social.html"), "utf8");
const migration = readFileSync(here("migrations/social_stats.sql"), "utf8") + readFileSync(here("migrations/social_stats_3.sql"), "utf8") + readFileSync(here("migrations/social_notes.sql"), "utf8") + readFileSync(here("migrations/social_youtube.sql"), "utf8") + readFileSync(here("migrations/social_scheduler.sql"), "utf8") + readFileSync(here("migrations/social_youtube_posting.sql"), "utf8");
function slice(src, a, b) {
  const i = src.indexOf(a), j = src.indexOf(b, i);
  if (i < 0 || j < 0) { throw new Error("marker not found: " + (i < 0 ? a : b)); }
  return src.slice(i, j);
}
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label +
    (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};

// A D1 shaped face on node:sqlite. rows_written is the number of changed rows.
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
  return Object.assign({ raw, DB, SOCIAL_SYNC_ENABLED: "1", SOCIAL_META_TOKEN: "APEX-SECRET-TOKEN" }, extra || {});
}
const IDS = { pt: "111", en: "222" };
const NAMES = { pt: "apexbusinesssystem", en: "apexbusinesssystem.en" };
// mode: "ok" | "500" | "190" | "rate" | "network" | "listfail"
function platform() {
  const p = {
    mode: "ok", calls: [], alerts: [], opened: [],
    accounts: ["pt", "en"], numbers: { 111: { followers_count: 64, follows_count: 10, media_count: 31 }, 222: { followers_count: 12, follows_count: 3, media_count: 5 } },
    refuse: null
  };
  const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body });
  p.deps = {
    fetch: async (url, opts) => {
      p.calls.push({ url: String(url), auth: opts && opts.headers && opts.headers.Authorization });
      if (p.mode === "network") { throw new Error("offline"); }
      if (p.mode === "500") { return reply({ error: { code: 1, message: "x" } }, 500); }
      if (p.mode === "190") { return reply({ error: { code: 190 } }, 400); }
      if (p.mode === "rate") { return reply({ error: { code: 4 } }, 400); }
      const u = new URL(url);
      const path = u.pathname.replace("/v27.0", "");
      if (path === "/me/assigned_instagram_accounts") {
        if (p.mode === "listfail") { return reply({ error: { code: 100 } }, 400); }
        return reply({ data: p.accounts.map((l) => ({ id: IDS[l], username: NAMES[l] })) });
      }
      if (path === "/me/accounts") { return reply({ data: [] }); }
      if (path.slice(1).includes("/")) { return reply({ data: [] }); }
      const id = path.slice(1);
      const fields = u.searchParams.get("fields").split(",");
      if (fields.includes("username")) { const l = id === "111" ? "pt" : "en"; return reply({ id, username: NAMES[l] }); }
      if (p.refuse && fields.includes(p.refuse)) { return reply({ error: { code: 100 } }, 400); }
      const out = { id };
      fields.forEach((f) => { if (p.numbers[id] && f in p.numbers[id]) { out[f] = p.numbers[id][f]; } });
      return reply(out);
    },
    open: async (env, sealed) => { p.opened.push(sealed); return "CLIENT-TOKEN"; },
    notify: async (env, msg) => { p.alerts.push(msg); }
  };
  return p;
}
const T0 = Date.parse("2026-12-28T15:00:00Z");           // 10:00 AM Eastern
const HOUR = 3600000, DAY = 86400000;
const rows = (env, sql, ...b) => env.raw.prepare(sql).all(...b).map((r) => Object.assign({}, r));
const conn = (env, id) => rows(env, "SELECT * FROM social_connection WHERE id = ?", id)[0];
const metricRows = (env, id) => rows(env, "SELECT metric, day, value, source FROM social_metric_daily WHERE connection_id = ? ORDER BY day, metric, source", id);
const used = (env) => rows(env, "SELECT COALESCE(SUM(rows_written), 0) n FROM social_usage")[0].n;
async function cards(env, business, ms) {
  return socialCards(env, business || "apex", ms || T0);
}
const card = async (env, id, ms) => (await cards(env, "apex", ms)).channels.find((c) => c.id === id);

try {
  // ── migration ─────────────────────────────────────────────────────────────
  {
    const env = makeEnv();
    env.raw.exec(migration);
    t("migration runs twice and seeds six Apex channels once", rows(env, "SELECT COUNT(*) n FROM social_connection WHERE business_id = 'apex'")[0].n, 6);
    t("migration only adds", /\b(DROP|ALTER|DELETE|UPDATE|REPLACE)\b/i.test(migration.replace(/--.*$/gm, "")), false);
    const c = await cards(env);
    t("six cards in order, all not connected", c.channels.map((x) => x.id + ":" + x.state),
      ["instagram-pt", "instagram-en", "facebook-pt", "facebook-en", "youtube-pt", "youtube-en"].map((s) => "apex-" + s + ":not_connected"));
    t("no number is shown as zero before anything is saved", c.channels.flatMap((x) => x.numbers.map((n) => n.value)).filter((v) => v !== null), []);
    t("only Instagram and Facebook can refresh", c.channels.filter((x) => x.can_refresh).map((x) => x.id), ["apex-instagram-pt", "apex-instagram-en", "apex-facebook-pt", "apex-facebook-en"]);
    t("the Instagram feed's token is never used here", (await cards(makeEnv({ SOCIAL_META_TOKEN: "", INSTAGRAM_ACCESS_TOKEN: "FEED" }))).channels.filter((x) => x.can_refresh).length, 0);
    const none = makeEnv({ SOCIAL_META_TOKEN: "" });
    t("with no token nothing can refresh", (await cards(none)).channels.filter((x) => x.can_refresh).length, 0);
  }

  // ── stage 1: daily saving ─────────────────────────────────────────────────
  {
    const env = makeEnv(), p = platform();
    env.SOCIAL_SYNC_ENABLED = "0";
    t("switch off: nothing runs", [(await socialTick(env, T0, p.deps)).off, p.calls.length, used(env)], [true, 0, 0]);
    env.SOCIAL_SYNC_ENABLED = "1";
    const ran = await socialTick(env, T0, p.deps);
    t("first tick saves both Instagram accounts; unseen Pages say so", ran.ran, [{ id: "apex-facebook-en", result: "not_connected" }, { id: "apex-facebook-pt", result: "not_connected" }, { id: "apex-instagram-en", result: "updated" }, { id: "apex-instagram-pt", result: "updated" }]);
    t("real rows for today (Eastern)", metricRows(env, "apex-instagram-pt"), [
      { metric: "followers_count", day: "2026-12-28", value: 64, source: "api" },
      { metric: "follows_count", day: "2026-12-28", value: 10, source: "api" },
      { metric: "media_count", day: "2026-12-28", value: 31, source: "api" }]);
    t("Facebook and YouTube stay empty", rows(env, "SELECT COUNT(*) n FROM social_metric_daily WHERE connection_id NOT LIKE 'apex-instagram%'")[0].n, 0);
    t("token goes in the header, never in the address", [p.calls.every((c) => c.auth === "Bearer APEX-SECRET-TOKEN"), p.calls.some((c) => c.url.includes("SECRET"))], [true, false]);
    t("rows written are counted", used(env) > 6, true);
    await socialTick(env, T0 + 2 * 60000, p.deps);
    await socialTick(env, T0 + 4 * 60000, p.deps);
    const calls = p.calls.length, before = used(env);
    await socialTick(env, T0 + 5 * 60000, p.deps);
    t("an idle tick calls nothing and writes nothing", [p.calls.length, used(env)], [calls, before]);
    t("next run is 6:00 AM Eastern tomorrow", rows(env, "SELECT next_run_at FROM social_job LIMIT 1")[0].next_run_at, "2026-12-29T11:00:00.000Z");
    t("6 AM across the clock change", new Date(socialNextDaily(Date.parse("2027-03-13T12:00:00Z"))).toISOString(), "2027-03-14T10:00:00.000Z");
    t("the day is Eastern, not UTC", socialDay(Date.parse("2026-12-29T03:00:00Z")), "2026-12-28");
    await socialTick(env, Date.parse("2026-12-29T11:00:00Z"), p.deps);
    t("the next day adds a new row even when the number is the same", metricRows(env, "apex-instagram-pt").filter((r) => r.metric === "followers_count").map((r) => r.day), ["2026-12-28", "2026-12-29"]);
  }

  // ── refresh now ───────────────────────────────────────────────────────────
  {
    const env = makeEnv(), p = platform();
    const first = await socialRefresh(env, "apex", null, T0, p.deps);
    t("refresh all: Instagram updated, unseen Pages not connected, YouTube not available", first.results.map((r) => r.result), ["updated", "updated", "not_connected", "not_connected", "not_available", "not_available"]);
    const calls = p.calls.length;
    const soon = await socialRefresh(env, "apex", "apex-instagram-pt", T0 + 20000, p.deps);
    t("once a minute: too soon, with the seconds left, no call", [soon.results[0], p.calls.length], [{ id: "apex-instagram-pt", result: "too_soon", wait: 40 }, calls]);
    env.raw.exec("UPDATE social_metric_daily SET fetched_at = 'old'");
    const again = await socialRefresh(env, "apex", "apex-instagram-pt", T0 + 61000, p.deps);
    t("after a minute it runs, and an unchanged number is not rewritten", [again.results[0].result, rows(env, "SELECT DISTINCT fetched_at f FROM social_metric_daily WHERE connection_id = 'apex-instagram-pt'").map((r) => r.f)], ["updated", ["old"]]);
    t("the Updated time moves", conn(env, "apex-instagram-pt").last_success_at, new Date(T0 + 61000).toISOString());
    p.numbers[111].followers_count = 66;
    await socialRefresh(env, "apex", "apex-instagram-pt", T0 + 130000, p.deps);
    t("a changed number is written over today's", metricRows(env, "apex-instagram-pt").find((r) => r.metric === "followers_count").value, 66);
    env.SOCIAL_SYNC_ENABLED = "";
    t("switch off pauses Refresh now too", (await socialRefresh(env, "apex", "apex-instagram-pt", T0 + 500000, p.deps)).results[0].result, "paused");
  }

  // ── honest states ─────────────────────────────────────────────────────────
  {
    const env = makeEnv(), p = platform();
    p.mode = "500";
    await socialRefresh(env, "apex", "apex-instagram-pt", T0, p.deps);
    let c = await card(env, "apex-instagram-pt");
    t("never worked and fails: Could not update, no number", [c.state, c.numbers.map((n) => n.value), metricRows(env, c.id)], ["failed", [null, null], []]);
    p.mode = "ok";
    await socialRefresh(env, "apex", "apex-instagram-pt", T0 + HOUR, p.deps);
    for (const [mode, state, result] of [["500", "failed", "failed"], ["network", "failed", "failed"], ["rate", "failed", "rate"], ["190", "needs_reconnect", "needs_reconnect"]]) {
      p.mode = mode;
      const ms = T0 + DAY + ["500", "network", "rate", "190"].indexOf(mode) * HOUR;
      p.calls.length = 0;
      const r = await socialRefresh(env, "apex", "apex-instagram-pt", ms, p.deps);
      c = await card(env, "apex-instagram-pt", ms);
      t(mode + ": state, saved number kept, no new row", [r.results[0].result, c.state, c.numbers[0].value, c.saved_day, metricRows(env, c.id).length], [result, state, 64, "2026-12-28", 3]);
      if (mode === "190") { t("a refused sign in is retried once", p.calls.length, 2); }
      if (mode === "rate") { t("rate limit waits before retrying", rows(env, "SELECT tries FROM social_job WHERE connection_id = 'apex-instagram-pt'")[0].tries, 3); }
    }
    p.mode = "ok"; p.accounts = [];
    env.raw.exec("UPDATE social_connection SET account_id = NULL");
    await socialRefresh(env, "apex", null, T0 + 2 * DAY, p.deps);
    t("account the token cannot see: needs reconnect if it worked before, else not connected",
      [conn(env, "apex-instagram-pt").state, conn(env, "apex-instagram-en").state], ["needs_reconnect", "not_connected"]);
    const e2 = makeEnv(), p2 = platform(); p2.mode = "listfail";
    await socialRefresh(e2, "apex", "apex-instagram-en", T0, p2.deps);
    t("an account list that cannot be read is a failure, not 'not connected'", conn(e2, "apex-instagram-en").state, "failed");
    const e3 = makeEnv(), p3 = platform(); p3.refuse = "follows_count";
    await socialRefresh(e3, "apex", "apex-instagram-pt", T0, p3.deps);
    t("one refused name does not lose the others", metricRows(e3, "apex-instagram-pt").map((r) => r.metric), ["followers_count", "media_count"]);
    delete p3.numbers[111].media_count; p3.refuse = null;
    const e4 = makeEnv();
    await socialRefresh(e4, "apex", "apex-instagram-pt", T0, p3.deps);
    c = await card(e4, "apex-instagram-pt");
    t("a missing number is 'not available', never zero", [c.numbers[1].value, c.numbers[1].unavailable], [null, true]);
    p3.numbers[111] = {};
    await socialRefresh(e4, "apex", "apex-instagram-pt", T0 + HOUR, p3.deps);
    t("an answer with no number at all is a failure", conn(e4, "apex-instagram-pt").state, "failed");
  }

  // ── write cap and alerts ──────────────────────────────────────────────────
  {
    const env = makeEnv(), p = platform();
    env.raw.prepare("INSERT INTO social_usage VALUES (?, 10000)").run("2026-12-28");
    await socialTick(env, T0, p.deps);
    const r = await socialRefresh(env, "apex", "apex-instagram-pt", T0, p.deps);
    t("at 10,000 rows a day the job and Refresh now stop", [p.calls.length, r.results[0].result], [0, "paused"]);
    t("numbers can still be typed by hand", (await socialHandSave(env, "apex", { connection_id: "apex-youtube-pt", metric: "subscriberCount", value: "17", day: "2026-12-28" }, T0)).status, 200);
  }
  {
    const env = makeEnv(), p = platform();
    await socialTick(env, T0, p.deps);
    p.mode = "500";
    await socialTick(env, T0 + DAY, p.deps);
    t("no alert before 2 days", p.alerts.length, 0);
    await socialTick(env, T0 + 2 * DAY + HOUR, p.deps);
    await socialTick(env, T0 + 3 * DAY, p.deps);
    t("one Telegram alert per failing channel after 2 days, not repeated", p.alerts.length, 4);
    t("the alert carries no token", p.alerts.join(" ").includes("TOKEN"), false);
    t("a channel that never had a token raises no alert", p.alerts.join(" ").includes("youtube"), false);
  }

  // ── change, collecting, goals ─────────────────────────────────────────────
  {
    const env = makeEnv(), p = platform();
    p.numbers[111].followers_count = 55;
    await socialRefresh(env, "apex", "apex-instagram-pt", T0 - 7 * DAY, p.deps);
    let c = await card(env, "apex-instagram-pt", T0 - 7 * DAY);
    t("one day of history: collecting, no change claimed", [c.state, c.change], ["collecting", null]);
    p.numbers[111].followers_count = 64;
    await socialRefresh(env, "apex", "apex-instagram-pt", T0, p.deps);
    c = await card(env, "apex-instagram-pt");
    t("a week of history: connected, 9 more in 7 days", [c.state, c.change], ["connected", { value: 9, days: 7 }]);
    t("goal under 200", [c.goal.target, c.goal.value, c.goal.reached], [200, 64, false]);
    p.numbers[111].followers_count = 200;
    await socialRefresh(env, "apex", "apex-instagram-pt", T0 + HOUR, p.deps);
    c = await card(env, "apex-instagram-pt");
    t("at 200 it suggests trial reels", [c.goal.reached, /trial reels/.test(c.goal.reached_en), /reels de teste/.test(c.goal.reached_pt)], [true, true, true]);
    t("the other language is counted on its own", (await card(env, "apex-instagram-en")).goal.value, null);
  }

  // ── by hand ───────────────────────────────────────────────────────────────
  {
    const env = makeEnv(), p = platform();
    const save = (b) => socialHandSave(env, "apex", Object.assign({ connection_id: "apex-facebook-pt", metric: "fan_count", value: "41", day: "2026-12-28" }, b), T0);
    for (const [label, body, status] of [
      ["unknown channel", { connection_id: "nope" }, 404], ["a number this network does not have", { metric: "subscriberCount" }, 400],
      ["empty value", { value: "" }, 400], ["negative", { value: "-3" }, 400], ["decimal", { value: "4.5" }, 400],
      ["future date", { day: "2026-12-29" }, 400], ["impossible date", { day: "2026-02-30" }, 400]]) {
      t("hand refused: " + label, (await save(body)).status, status);
    }
    t("nothing was written by refused entries", rows(env, "SELECT COUNT(*) n FROM social_metric_daily")[0].n, 0);
    t("hand saved", (await save({ value: "1,041" })).status, 200);
    let c = await card(env, "apex-facebook-pt");
    t("shown as added by hand, channel still not connected", [c.state, c.numbers[1].value, c.numbers[1].source], ["not_connected", 1041, "hand"]);
    await save({});
    c = await card(env, "apex-facebook-pt");
    t("the goal uses the hand number", [c.goal.value, c.goal.target], [41, 100]);
    await socialRefresh(env, "apex", "apex-instagram-pt", T0, p.deps);
    const hb = { connection_id: "apex-instagram-pt", metric: "followers_count", value: "70", day: "2026-12-28" };
    t("same day as a platform number: saved, platform shown", (await socialHandSave(env, "apex", hb, T0)).platform_shown, true);
    c = await card(env, "apex-instagram-pt");
    t("the platform number wins and the hand one is kept", [c.numbers[0].value, c.numbers[0].source, metricRows(env, c.id).filter((r) => r.source === "hand").length], [64, "api", 1]);
    await socialHandRemove(env, "apex", hb, T0);
    t("remove takes only the hand number", metricRows(env, "apex-instagram-pt").map((r) => r.source), ["api", "api", "api"]);
  }

  // ── walls between businesses ──────────────────────────────────────────────
  {
    const env = makeEnv(), p = platform();
    env.raw.exec("INSERT INTO social_connection (id, business_id, network, account_key, language, name, handle) VALUES ('c1-ig', 'client-1', 'instagram', 'pt', 'pt', 'Client', 'apexbusinesssystem')");
    env.raw.exec("INSERT INTO social_metric_daily VALUES ('client-1', 'c1-ig', 'followers_count', '', '', '2026-12-28', 999, 'total', 'api', 'x')");
    t("a business never sees another's channel", (await cards(env)).channels.map((c) => c.id).includes("c1-ig"), false);
    t("the client sees only its own", (await cards(env, "client-1")).channels.map((c) => [c.id, c.numbers[0].value]), [["c1-ig", 999]]);
    t("refresh by another business's id is not found", await socialRefresh(env, "apex", "c1-ig", T0, p.deps), null);
    t("hand entry on another business's id is not found", (await socialHandSave(env, "apex", { connection_id: "c1-ig", metric: "followers_count", value: "1", day: "2026-12-28" }, T0)).status, 404);
    t("remove on another business's id is not found", (await socialHandRemove(env, "apex", { connection_id: "c1-ig", metric: "followers_count", day: "2026-12-28" }, T0)).status, 404);
    await socialTick(env, T0, p.deps);
    t("Apex's secret never reads for a client with no token of its own", [conn(env, "c1-ig").last_attempt_at, rows(env, "SELECT value FROM social_metric_daily WHERE business_id = 'client-1'").map((r) => r.value)], [null, [999]]);
    env.raw.exec("UPDATE social_connection SET sealed_token = 'enc:v1:x' WHERE id = 'c1-ig'");
    p.calls.length = 0;
    await socialRefresh(env, "client-1", "c1-ig", T0 + HOUR, p.deps);
    t("a client's own sealed token is the only one used for it", [p.opened, [...new Set(p.calls.map((c) => c.auth))]], [["enc:v1:x"], ["Bearer CLIENT-TOKEN"]]);
    t("tokens never appear in what the screen gets", /enc:v1|TOKEN|sealed/i.test(JSON.stringify(await cards(env, "client-1"))), false);
  }

  // ── our notes ─────────────────────────────────────────────────────────────
  {
    const env = makeEnv();
    const add = (b, business) => socialNoteSave(env, business || "apex", Object.assign({ connection_id: "apex-youtube-pt", text: "Shorter opening" }, b), T0, "Alice");
    t("empty, too long and unknown channel are refused", [(await add({ text: "  " })).status, (await add({ text: "x".repeat(2001) })).status, (await add({ connection_id: "nope" })).status], [400, 400, 404]);
    t("a note is saved on a channel with no connection", (await add({})).status, 200);
    let n = (await card(env, "apex-youtube-pt")).notes[0];
    t("who and when", [n.body, n.author, n.created_at, n.updated_at], ["Shorter opening", "Alice", new Date(T0).toISOString(), null]);
    await socialNoteSave(env, "apex", { id: n.id, text: "Shorter opening, please" }, T0 + HOUR, "Rafa");
    n = (await card(env, "apex-youtube-pt")).notes[0];
    t("edit keeps the writer and names the editor", [n.body, n.author, n.edited_by], ["Shorter opening, please", "Alice", "Rafa"]);
    t("another business cannot see, edit or remove it", [(await cards(env, "client-1")).channels.length, (await socialNoteSave(env, "client-1", { id: n.id, text: "x" }, T0, "c")).status, (await socialNoteRemove(env, "client-1", { id: n.id })).status, (await add({}, "client-1")).status], [0, 404, 404, 404]);
    t("remove", [(await socialNoteRemove(env, "apex", { id: n.id })).status, (await card(env, "apex-youtube-pt")).notes], [200, []]);
  }

  // ── routes ────────────────────────────────────────────────────────────────
  {
    const env = makeEnv(), p = platform();
    let asUser = null, boom = false;
    const ctx = {
      console: { log() {}, error() {} }, Date, fetch: p.deps.fetch, tokenOpen: p.deps.open, tokenSeal: async (e, v) => "sealed:" + v, notifyNicoleTelegram: p.deps.notify,
      socialCards: async (e, b, ms) => { if (boom) { throw new Error("secret detail"); } return socialCards(e, b, ms); },
      socialRefresh, socialHandSave, socialHandRemove, socialNoteSave, socialNoteRemove, socialYoutubeStart, socialYoutubeDisconnect, actorName: (u) => "Admin " + u.role,
      jsonOk: (o) => ({ status: 200, body: o }), jsonErr: (m, s) => ({ status: s, body: { error: m } }),
      jsonErr2: (pt, en, s) => ({ status: s, body: { error: en, error_pt: pt } }),
      authenticate: async () => asUser
    };
    vm.createContext(ctx);
    vm.runInContext(slice(worker, "function isAdminRole(user)", "// Rafa and Nicole, NOT Alice."), ctx);
    vm.runInContext(slice(worker, "function bsIsStaff(user)", "\n"), ctx);
    vm.runInContext(slice(worker, "function socialDeps()", "// Router for the Business System routes"), ctx);
    vm.runInContext(slice(worker, "function bsRoute(", "// ═══"), ctx);
    const req = (body) => ({ url: "https://x/api/bs/social?business_id=client-1", json: async () => body });
    const call = (path, method, body) => ctx.bsRoute(path, method, req(body), env);
    const all = [["/api/bs/social", "GET"], ["/api/bs/social/refresh", "POST"], ["/api/bs/social/hand", "POST"], ["/api/bs/social/hand/remove", "POST"], ["/api/bs/social/note", "POST"], ["/api/bs/social/note/remove", "POST"], ["/api/bs/social/youtube/start", "POST"], ["/api/bs/social/youtube/disconnect", "POST"]];
    for (const [path, method] of all) {
      asUser = null;
      t(path + " signed out is 401", (await call(path, method, {})).status, 401);
      const got = [];
      for (const role of ["client", "seller", "affiliate", "vault-service"]) { asUser = { role, client_id: "test-client-temp-001" }; got.push((await call(path, method, {})).status); }
      t(path + " client, salesperson, affiliate and vault are 403", got, [403, 403, 403, 403]);
    }
    t("a refused caller reaches no platform and writes nothing", [p.calls.length, used(env)], [0, 0]);
    for (const role of ["alice", "rafa", "developer"]) {
      asUser = { role };
      const r = await call("/api/bs/social", "GET");
      t("staff " + role + " sees Apex's six, whatever the address says", [r.status, r.body.channels.length], [200, 6]);
    }
    t("refresh route", (await call("/api/bs/social/refresh", "POST", { connection_id: "apex-instagram-pt" })).body.results[0].result, "updated");
    t("refresh unknown id", (await call("/api/bs/social/refresh", "POST", { connection_id: "zzz" })).status, 404);
    t("refresh bad body", [(await call("/api/bs/social/refresh", "POST", null)).status, (await call("/api/bs/social/refresh", "POST", { connection_id: 5 })).status], [400, 400]);
    boom = true;
    const err = await call("/api/bs/social", "GET");
    t("a server error says nothing inside", [err.status, JSON.stringify(err.body).includes("secret")], [500, false]);
    t("the job sits above the 4 hour return, with its own catch",
      worker.indexOf("ctx.waitUntil(socialTick(env") > worker.indexOf("scheduled: async function") &&
      worker.indexOf("ctx.waitUntil(socialTick(env") < worker.indexOf("if (!(tickAt.getUTCHours() % 4 === 0") &&
      /ctx\.waitUntil\(socialTick\(env, tickAt\.getTime\(\), socialDeps\(\)\)\.catch\(/.test(worker), true);
  }

  // ── page ──────────────────────────────────────────────────────────────────
  {
    const env = makeEnv(), p = platform();
    await socialRefresh(env, "apex", "apex-instagram-pt", T0, p.deps);
    await socialHandSave(env, "apex", { connection_id: "apex-facebook-pt", metric: "fan_count", value: "41", day: "2026-12-27" }, T0);
    const nodes = {};
    const node = () => ({ innerHTML: "", textContent: "", className: "", disabled: false });
    let en = true, posted = [], reply = null, data = await cards(env);
    const pc = {
      console, Date, Intl, Number, Math, Object, Promise,
      document: { getElementById: (id) => (nodes[id] = nodes[id] || node()), addEventListener() {} },
      isEn: () => en, t: (a, b) => (en ? b : a),
      escHtml: (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
      apiFetch: async (path, opts) => {
        posted.push([path, opts && opts.body]);
        if (reply === "offline") { throw new Error("offline"); }
        return { ok: true, status: 200, json: async () => (path === "/api/bs/social" ? data : reply) };
      }
    };
    vm.createContext(pc);
    vm.runInContext(readFileSync(here("datetime.js"), "utf8"), pc);   // the page loads datetime.js first
    vm.runInContext(slice(page, "/* SOCIAL-START */", "/* SOCIAL-END */"), pc);
    await pc.loadSocial();
    const html = () => nodes.socialGrid.innerHTML;
    const cardText = (id) => slice(html() + '<article class="sc-card" data-channel="end"', 'data-channel="' + id + '"', "</article>").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    t("six cards", (html().match(/<article /g) || []).length, 6);
    t("connected card with numbers and goal", ["Collecting", "64 followers", "31 posts", "To trial reels", "64 of 200", "Refresh now"].filter((w) => !cardText("apex-instagram-pt").includes(w)), []);
    t("a channel with nothing says so and shows no number", [/No numbers yet/.test(cardText("apex-youtube-en")), /<strong>/.test(slice(html(), 'data-channel="apex-youtube-en"', "</article>"))], [true, false]);
    t("YouTube says it is not set up yet and the button is off", [cardText("apex-youtube-en").includes("YouTube is not set up yet. The Google project still has to be made."), /disabled>Connect YouTube</.test(slice(html(), 'data-channel="apex-youtube-en"', "</article>"))], [true, true]);
    t("hand number is marked and dated", ["41 likes", "added by hand", "December 27", "41 of 100", "show after 100 likes"].filter((w) => !cardText("apex-facebook-pt").includes(w)), []);
    en = false; pc.render();
    t("Portuguese", ["Coletando", "64 seguidores", "Até os reels de teste", "Atualizar agora"].filter((w) => !cardText("apex-instagram-pt").includes(w)), []);
    en = true;
    reply = { results: [{ id: "apex-instagram-pt", result: "too_soon", wait: 40 }] };
    const going = pc.refreshNow("apex-instagram-pt");
    t("while it runs the buttons say Refreshing and are off", [nodes.refreshAll.textContent, nodes.refreshAll.disabled, cardText("apex-instagram-pt").includes("Refreshing...")], ["Refreshing...", true, true]);
    await going;
    t("refresh sends that channel only", posted.filter((x) => x[0] === "/api/bs/social/refresh")[0][1].connection_id, "apex-instagram-pt");
    t("too soon says how long", cardText("apex-instagram-pt").includes("Wait 40 seconds and try again."), true);
    reply = "offline";
    await pc.refreshNow("");
    t("no connection: saved numbers stay and it says so", [/Could not refresh/.test(nodes.topMsg.textContent), cardText("apex-instagram-pt").includes("64 followers")], [true, true]);
    data = JSON.parse(JSON.stringify(data));
    Object.assign(data.channels[0], { state: "needs_reconnect" });
    Object.assign(data.channels[1], { state: "failed", can_refresh: true });
    reply = null; await pc.loadSocial();
    t("needs reconnect: saved date and Check again", ["Needs reconnect", "Saved numbers from December 28", "Check again"].filter((w) => !cardText("apex-instagram-pt").includes(w)), []);
    t("failed: Could not update and Try again", ["Could not update", "Try again"].filter((w) => !cardText("apex-instagram-en").includes(w)), []);
    Object.assign(data.channels[1], { state: "connected" });
    Object.assign(data.channels[1].numbers[1], { value: 9, day: "2026-12-20", source: "api", unavailable: true });
    await pc.loadSocial();
    t("a number the last update could not read shows its own day", cardText("apex-instagram-en").includes("9 posts Saved December 20"), true);
    pc.openHand("apex-youtube-pt");
    t("the form opens with today's date", /id="hDay" value="\d{4}-\d{2}-\d{2}"/.test(html()), true);
    t("no browser pop-ups and no token on the page", [/(^|[^A-Za-z.])(alert|confirm|prompt)\(/.test(page), /ACCESS_TOKEN|sealed_token/.test(page)], [false, false]);
  }

  // ── menu and copies ───────────────────────────────────────────────────────
  {
    const nav = readFileSync(here("nav.js"), "utf8");
    t("menu item is in the Business System list only", [slice(nav, "var NAV_ITEMS_BS", "];").includes('href: "social.html"'), (nav.match(/href: "social\.html"/g) || []).length], [true, 1]);
    t("phone menu has it on the Business System side", slice(nav, 'opts.side === "business_system"', "var clients =").includes('"social.html"'), true);
    for (const f of ["www/social.html", "ios/App/App/public/social.html"]) {
      t(f + " matches", readFileSync(here(f), "utf8") === readFileSync(here("social.html"), "utf8"), true);
    }
  }
} catch (e) {
  fails++;
  console.log("FAIL  " + (e && e.stack));
}
console.log(fails ? "\n" + fails + " FAILED" : "\nAll passed");
process.exit(fails ? 1 : 0);
