// Join page visit counter (2026-12-28). Real module and migration on an
// in-memory SQLite database, the real page scripts run in a fake browser.
// No network.
//
//   node scripts/test-site-visits.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { DatabaseSync } from "node:sqlite";
import { visitCount, visitSummary, VISIT_CHANNELS, VISIT_DAY_CAP } from "../worker/social-stats.mjs";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const migration = read("migrations/2026-12-28_site_visits.sql"), boot = read("join/boot.js"), payJs = read("join/pay.js");
const worker = read("worker/index.js"), page = read("social.html");
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};

function makeEnv() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(migration);
  raw.exec("CREATE TABLE billing_signups (kind TEXT, livemode INTEGER, state TEXT, checkout_session_id TEXT, affiliate_via TEXT, created_at TEXT)");
  const DB = { prepare(sql) {
    let binds = [];
    const s = { bind: (...b) => { binds = b; return s; }, first: async () => raw.prepare(sql).get(...binds) || null,
      all: async () => ({ results: raw.prepare(sql).all(...binds) }), run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...binds).changes) } }) };
    return s;
  } };
  return { raw, DB };
}
const NOW = Date.parse("2026-12-29T02:30:00Z");          // 9:30 PM on Dec 28, Eastern
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15";
const req = (body, headers) => new Request("https://x/api/visit", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
  headers: Object.assign({ Origin: "https://apex.resonateai.online", "User-Agent": UA, "CF-Connecting-IP": "203.0.113.9" }, headers || {}) });
const rows = (env) => env.raw.prepare("SELECT * FROM site_visit_daily ORDER BY day, channel, step, language").all().map((r) => Object.assign({}, r));
const good = { channel: "ig", step: "join", language: "pt" };

{
  t("migration only adds", /\b(DROP|ALTER|DELETE|UPDATE|REPLACE)\b/i.test(migration.replace(/--.*$/gm, "")), false);
  const env = makeEnv();
  env.raw.exec(migration);
  t("migration runs twice and keeps one start day", env.raw.prepare("SELECT COUNT(*) AS n FROM site_visit_start").get().n, 1);
  const a = await visitCount(req(good), env, NOW);
  await visitCount(req(good), env, NOW);
  t("two visits make one row with a count of 2, on the Eastern day", rows(env), [{ day: "2026-12-28", channel: "ig", step: "join", language: "pt", count: 2 }]);
  t("the answer is empty", [a.status, await a.text()], [204, ""]);
  t("only day, channel, step, language and count are stored", env.raw.prepare("SELECT name FROM pragma_table_info('site_visit_daily')").all().map((c) => c.name), ["day", "channel", "step", "language", "count"]);
}
{
  const env = makeEnv();
  const refused = [
    req({ ...good, channel: "tiktok" }), req({ ...good, step: "subscribed" }), req({ ...good, language: "es" }), req("not json"), req("null"),
    req({ ...good, pad: "x".repeat(300) }), req(good, { Origin: "https://evil.example" }), req(good, { "User-Agent": "Googlebot/2.1" }),
    req(good, { "User-Agent": "facebookexternalhit/1.1" }), req(good, { "User-Agent": "" })
  ];
  for (const r of refused) { await visitCount(r, env, NOW); }
  await visitCount(req(good), env, NOW, () => true);
  t("unknown values, other sites, robots, big bodies and limited callers write nothing", rows(env), []);
  env.raw.prepare("INSERT INTO site_visit_daily VALUES ('2026-12-28', 'website', 'join', 'en', ?)").run(VISIT_DAY_CAP);
  await visitCount(req(good), env, NOW);
  await visitCount(req({ channel: "website", step: "join", language: "en" }), env, NOW);
  t("at the daily cap nothing more is written", rows(env).map((r) => r.count), [VISIT_DAY_CAP]);
  const broken = { DB: { prepare() { throw new Error("no such table"); } } };
  t("a missing table still answers 204", (await visitCount(req(good), broken, NOW)).status, 204);
}
{
  const env = makeEnv();
  env.raw.exec("UPDATE site_visit_start SET day = '2026-12-01'");
  const visit = env.raw.prepare("INSERT INTO site_visit_daily VALUES (?, ?, ?, ?, ?)");
  visit.run("2026-12-28", "ig", "join", "pt", 3); visit.run("2026-12-28", "ig", "join", "en", 2); visit.run("2026-12-22", "ig", "pay", "en", 1);
  visit.run("2026-12-21", "ig", "join", "en", 4); visit.run("2026-11-30", "ig", "join", "en", 100);
  const paid = env.raw.prepare("INSERT INTO billing_signups VALUES (?, ?, ?, ?, ?, ?)");
  const at = "2026-12-28T12:00:00.000Z";
  paid.run("signup", 1, "done", "cs_1", "Instagram", at);
  paid.run("signup", 1, "paid", "cs_2", "Instagram", "2026-12-21T12:00:00.000Z");
  paid.run("signup", 1, "failed", "cs_3", "website:signin", at);
  paid.run("signup", 1, "checkout", "cs_4", "Instagram", at);      // opened, never paid
  paid.run("signup", 1, "expired", "cs_5", "Instagram", at);
  paid.run("signup", 0, "done", "cs_6", "Instagram", at);          // test mode
  paid.run("restart", 1, "done", "cs_7", "Instagram", at);         // an existing business
  paid.run("signup", 1, "done", null, "Instagram", at);            // not a web payment
  paid.run("signup", 1, "done", "cs_8", null, at);                 // bought in the app
  paid.run("signup", 1, "done", "cs_9", "Instagram", "2026-11-30T12:00:00.000Z"); // before counting
  const s = await visitSummary(env, NOW);
  const of = (id) => s.channels.find((c) => c.id === id);
  t("every known channel is listed", s.channels.map((c) => c.id), VISIT_CHANNELS);
  t("last 7 days", of("ig").d7, { join: 5, pay: 1, subscribed: 1, link: 0, pay_page: 0, join_page: 0, affiliate: 0 });
  t("last 30 days, nothing from before counting started", of("ig").d30, { join: 9, pay: 1, subscribed: 2, link: 0, pay_page: 0, join_page: 0, affiliate: 0 });
  t("the app sign in tag, and a paid sign up whose account failed", of("signin").d7.subscribed, 1);
}

// ---- the join page script ----
function browser(url, opts) {
  opts = opts || {};
  const u = new URL(url), sent = [], moved = [];
  const store = (m) => ({ getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) });
  const ls = opts.ls || new Map(), ss = opts.ss || new Map();
  const window = { location: { search: u.search, pathname: u.pathname, hash: u.hash, replace(to) { moved.push(to); } }, localStorage: store(ls), sessionStorage: store(ss),
    fetch: (to, o) => { sent.push({ to, body: JSON.parse(o.body), o }); return Promise.resolve(); } };
  const ctx = { window, URLSearchParams, Date, JSON, navigator: { language: opts.lang || "en-US", userAgent: opts.ua || UA, webdriver: !!opts.webdriver },
    document: { documentElement: { lang: u.pathname.includes("/pt/") ? "pt-BR" : "en" }, addEventListener() {} } };
  vm.createContext(ctx);
  vm.runInContext(boot, ctx);
  return { window, sent, ls, ss, moved, bodies: () => sent.map((x) => x.body) };
}
const J = "https://apex.resonateai.online/join/";
{
  const a = browser(J + "?src=IG");
  t("a tagged link counts under its channel", a.bodies(), [{ channel: "ig", step: "join", language: "en" }, { channel: "ig", step: "join_page", language: "en" }]);
  t("sent with keepalive as plain text, to the Worker", [a.sent[0].o.keepalive, a.sent[0].o.headers["Content-Type"], a.sent[0].to], [true, "text/plain", "https://apex-api.farfromtimnah.workers.dev/api/visit"]);
  t("a second page in the same tab is not counted again", browser(J + "faq.html", { ss: a.ss }).bodies(), []);
  a.window.apexVisit("pay"); a.window.apexVisit("pay");
  t("the payment step counts once", a.bodies().slice(2), [{ channel: "ig", step: "pay", language: "en" }]);
  t("untagged is website", browser(J).bodies()[0].channel, "website");
  t("an unknown tag is website", browser(J + "?src=flyer").bodies()[0].channel, "website");
  t("the phone's language is never used: an untagged page stays as opened", [browser(J, { lang: "pt-BR" }).moved, browser(J + "pt/", { lang: "en-US" }).moved], [[], []]);
  t("a Portuguese channel on the English page goes to the Portuguese page and counts nothing yet", (() => { const b = browser(J + "?src=fbbr", { lang: "en-US" }); return [b.moved, b.bodies()]; })(), [["pt/index.html?src=fbbr"], []]);
  t("the Portuguese page from a Portuguese channel counts as pt, even on an English phone", browser(J + "pt/?src=fbbr", { lang: "en-US" }).bodies(), [{ channel: "fbbr", step: "join", language: "pt" }, { channel: "fbbr", step: "join_page", language: "pt" }]);
  t("an English channel on a Portuguese page goes to the English page", browser(J + "pt/?src=fb", { lang: "pt-BR" }).moved, ["../index.html?src=fb"]);
  { const b = browser(J + "pt/?src=fbbr&lang=en"); t("?lang=en in the link wins over the channel", b.moved, ["../index.html?src=fbbr&lang=en"]);
    t("a pick lasts for the visit: the next page stays English", browser(J + "faq.html?src=fbbr", { ss: b.ss }).moved, []);
    t("the pick is not saved on the device", [...b.ls.keys()].includes("apexLang"), false); }
  t("an old saved language on the device is ignored", browser(J + "pt/", { ls: new Map([["apexLang", "en"]]) }).moved, []);
  for (const [label, url, o] of [["preview", J + "?preview=abc", {}], ["a robot", J, { ua: "Googlebot" }], ["an automated browser", J, { webdriver: true }],
    ["the move page", J + "move.html", {}], ["a return from payment", J + "pay.html?paid=1&session_id=cs_1", {}], ["a cancelled payment", J + "pay.html?canceled=1", {}]]) {
    t(label + " is not counted", browser(url, o).bodies(), []);
  }
  const off = browser(J + "?nocount=1");
  t("?nocount=1 stops counting on this device", [off.bodies(), browser(J, { ls: off.ls }).bodies()], [[], []]);
  t("?nocount=0 starts it again", browser(J + "?nocount=0", { ls: off.ls }).bodies().length, 2);
}
t("join/pay.js counts the payment step only once Stripe's page is ready", /if \(url\) \{ if \(window\.apexVisit\) \{ window\.apexVisit\('pay'\); \} window\.location\.assign\(url\)/.test(payJs), true);
t("the Worker route is public and limited in memory", /path === "\/api\/visit" && method === "POST"\) \{ return visitCount\(request, env, Date\.now\(\), function\(\) \{ return publicReadRateLimited\(request, "visit", null, 30, 0\)/.test(worker), true);
t("no cookie in the join script", /cookie\s*=|document\.cookie/.test(boot), false);

// ---- the Social page section ----
{
  const els = {};
  const el = () => ({ innerHTML: "" });
  els.visits = el(); els.visitsGrid = el();
  let en = true;
  const numbers = { join: 1200, pay: 3, subscribed: 1 }, zero = { join: 0, pay: 0, subscribed: 0 };
  const src = page.slice(page.indexOf("/* Visits from our own links"), page.indexOf("function readJson(res)"));
  const ctx = { state: { data: { visits: { start: "2026-12-29", channels: VISIT_CHANNELS.map((id) => ({ id, d7: id === "signin" ? zero : numbers, d30: id === "signin" ? zero : numbers })) } } },
    document: { getElementById: (id) => els[id] }, window: { localStorage: { getItem: () => "1" } }, Intl,
    t: (pt, e) => (en ? e : pt), pair: (p) => p[en ? 1 : 0], num: (n) => Number(n).toLocaleString("en-US"), dayName: (d) => d };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  ctx.renderVisits();
  t("English heading, start day and this device", ["Visits from your links", "Counting started on release day, 2026-12-29.", "Visits from this device are not counted."].map((s) => els.visits.innerHTML.includes(s)), [true, true, true]);
  t("one card per channel, the sign in tag only when it has numbers", (els.visitsGrid.innerHTML.match(/<article /g) || []).length, VISIT_CHANNELS.length - 1);
  t("both periods and the three steps", ["Last 7 days", "Last 30 days", "Opened any join page", "Reached payment", "Subscribed", "<dd>1,200</dd>"].map((s) => els.visitsGrid.innerHTML.includes(s)), [true, true, true, true, true, true]);
  t("no inline style", /style=/.test(els.visits.innerHTML + els.visitsGrid.innerHTML), false);
  en = false; ctx.renderVisits();
  t("Portuguese", [els.visits.innerHTML.includes("Visitas pelos seus links"), els.visitsGrid.innerHTML.includes("Foi ao pagamento")], [true, true]);
  ctx.state.data.visits = null; ctx.renderVisits();
  t("when it cannot be read it says so, with no zeros", [els.visits.innerHTML.includes("não estão disponíveis"), els.visitsGrid.innerHTML], [true, ""]);
}

console.log(fails ? fails + " FAILED" : "all passed");
process.exit(fails ? 1 : 0);
