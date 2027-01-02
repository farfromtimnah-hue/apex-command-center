// Page visit counts (2027-01-01): link page, pay link, regular join page, affiliate page.
// Real module, real migrations on in-memory SQLite, real page scripts in a fake browser. No network.
//   node scripts/test-page-visits.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { DatabaseSync } from "node:sqlite";
import { visitCount, visitSummary, VISIT_DAY_CAP } from "../worker/social-stats.mjs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const m1 = read("migrations/2026-12-28_site_visits.sql"), m2 = read("migrations/2027-01-01_page_visits.sql");
const boot = read("join/boot.js"), count = read("join/count.js"), social = read("social.html");
let fails = 0;
const t = (label, actual, expected) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n   expected " + JSON.stringify(expected) + "\n   got      " + JSON.stringify(actual))); };
function makeEnv() {
  const raw = new DatabaseSync(":memory:"); raw.exec(m1); raw.exec(m2);
  raw.exec("CREATE TABLE billing_signups (kind TEXT, livemode INTEGER, state TEXT, checkout_session_id TEXT, affiliate_via TEXT, created_at TEXT)");
  const DB = { prepare(sql) { let b = []; const s = { bind: (...x) => { b = x; return s; }, first: async () => raw.prepare(sql).get(...b) || null,
    all: async () => ({ results: raw.prepare(sql).all(...b) }), run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...b).changes) } }) }; return s; } };
  return { raw, DB };
}
const NOW = Date.parse("2027-01-01T15:00:00Z"), UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15";
const req = (body) => new Request("https://x/api/visit", { method: "POST", body: JSON.stringify(body), headers: { Origin: "https://apex.resonateai.online", "User-Agent": UA } });
const prows = (env) => env.raw.prepare("SELECT * FROM site_page_visit_daily ORDER BY channel, page, language").all().map((r) => ({ ...r }));
t("migration only adds", /\b(DROP|ALTER|DELETE|UPDATE|REPLACE)\b/i.test(m2.replace(/--.*$/gm, "")), false);
{
  const env = makeEnv();
  // The migration stamps the start day from the real clock (date('now')). Pin it, as test-site-visits.mjs does, so the test does not depend on the day it runs.
  env.raw.exec("UPDATE site_visit_start SET day = '2026-12-28'");
  for (const [channel, step, language] of [["ig", "link", "en"], ["ig", "link", "en"], ["igbr", "link", "pt"], ["website", "affiliate", "en"], ["fb", "pay_page", "en"], ["website", "join_page", "pt"]]) {
    await visitCount(req({ channel, step, language }), env, NOW);
  }
  t("page visits land in the page table, counted per page", prows(env).map((r) => [r.channel, r.page, r.language, r.count]),
    [["fb", "pay_page", "en", 1], ["ig", "link", "en", 2], ["igbr", "link", "pt", 1], ["website", "affiliate", "en", 1], ["website", "join_page", "pt", 1]]);
  t("the old table is untouched", env.raw.prepare("SELECT COUNT(*) AS n FROM site_visit_daily").get().n, 0);
  for (const bad of [{ channel: "tiktok", step: "link", language: "en" }, { channel: "ig", step: "other", language: "en" }, { channel: "ig", step: "link", language: "es" }]) { await visitCount(req(bad), env, NOW); }
  t("bad channel, page or language is refused", prows(env).length, 5);
  await visitCount(req({ channel: "ig", step: "join", language: "en" }), env, NOW);
  t("the old steps still write the old table", env.raw.prepare("SELECT COUNT(*) AS n FROM site_visit_daily").get().n, 1);
  const s = await visitSummary(env, NOW), ig = s.channels.find((c) => c.id === "ig"), w = s.channels.find((c) => c.id === "website");
  t("the summary carries the page counts per channel", [ig.d7.link, ig.d30.link, ig.d7.join, w.d7.affiliate, w.d7.join_page, s.channels.find((c) => c.id === "fb").d7.pay_page], [2, 2, 1, 1, 1, 1]);
  env.raw.exec("INSERT INTO site_page_visit_daily VALUES ('2027-01-01','li','link','en'," + VISIT_DAY_CAP + ")");
  await visitCount(req({ channel: "ig", step: "link", language: "en" }), env, NOW);
  t("the daily cap stops page rows too", env.raw.prepare("SELECT count FROM site_page_visit_daily WHERE channel='ig' AND page='link'").get().count, 2);
}
function browser(script, url, opts = {}) {
  const u = new URL(url), sent = [];
  const store = (m) => ({ getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) });
  const ss = opts.ss || new Map(), ls = opts.ls || new Map();
  const window = { location: { search: u.search, pathname: u.pathname, hash: u.hash, replace() {} }, localStorage: store(ls), sessionStorage: store(ss),
    fetch: (to, o) => { sent.push(JSON.parse(o.body)); return Promise.resolve(); } };
  const ctx = { window, URLSearchParams, Date, JSON, navigator: { language: "en-US", userAgent: opts.ua || UA, webdriver: false },
    document: { documentElement: { lang: opts.lang || (u.pathname.includes("/pt/") || u.pathname.startsWith("/igbr") ? "pt-BR" : "en") }, addEventListener() {} } };
  vm.createContext(ctx); vm.runInContext(script, ctx);
  return { window, sent, ss };
}
const H = "https://apex.resonateai.online/";
{
  const a = browser(count, H + "ig/"); a.window.apexVisit("link"); a.window.apexVisit("link");
  t("the link page counts once per tab, under website when untagged", a.sent, [{ channel: "website", step: "link", language: "en" }]);
  const b = browser(count, H + "affiliate/?src=ig"); b.window.apexVisit("affiliate");
  t("the affiliate page keeps the channel tag", b.sent, [{ channel: "ig", step: "affiliate", language: "en" }]);
  const c = browser(count, H + "affiliate/pt/?src=fbbr"); c.window.apexVisit("affiliate");
  t("the Portuguese affiliate page counts as pt", c.sent, [{ channel: "fbbr", step: "affiliate", language: "pt" }]);
  const d = browser(count, H + "igbr/?preview=1"); d.window.apexVisit("link");
  const e = browser(count, H + "ig/", { ua: "Googlebot" }); e.window.apexVisit("link");
  const f = browser(count, H + "ig/?nocount=1"); f.window.apexVisit("link");
  t("preview, robots and nocount are not counted", [d.sent, e.sent, f.sent], [[], [], []]);
  t("no cookie in the new script", /document\.cookie/.test(count), false);
}
{
  const p = browser(boot, H + "join/pay.html?src=ig&lang=en");
  t("the direct pay link counts join and pay_page", p.sent.map((x) => x.step), ["join", "pay_page"]);
  const i = browser(boot, H + "join/?src=fb");
  t("the regular join page counts join and join_page", i.sent.map((x) => x.step), ["join", "join_page"]);
  const f = browser(boot, H + "join/faq.html");
  t("other join pages count only join", f.sent.map((x) => x.step), ["join"]);
  const r = browser(boot, H + "join/pay.html?paid=1&session_id=cs_1");
  t("a return from payment counts nothing", r.sent, []);
}
for (const f of ["ig/index.html", "igbr/index.html", "affiliate/index.html", "affiliate/pt/index.html"]) {
  const h = read(f); t(f + " loads the counter and counts its page", /join\/count\.js\?v=\d+"><\/script>\n<script>if \(window\.apexVisit\) \{ window\.apexVisit\('(link|affiliate)'\); \}<\/script>\n<\/body>/.test(h), true);
}
t("the Social page shows the four page rows", ["Opened the link page", "Opened the regular join page", "Opened the pay link", "Opened the affiliate page"].every((x) => social.includes(x)), true);
console.log(fails ? fails + " FAILED" : "all passed"); process.exit(fails ? 1 : 0);
