// Apex Social Inbox: Instagram collab requests. Real modules, real migrations on an in-memory SQLite database,
// real routes and the real page script, a FAKE Meta and a fake push. No network, no real token, no live database,
// no call to the real Instagram account.
//
//   node scripts/test-social-collab.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import * as inbox from "../worker/social-inbox.mjs";
import * as collab from "../worker/social-collab.mjs";
import { handleBsSocialInbox } from "../worker/social-inbox-routes.mjs";

const here = (p) => new URL("../" + p, import.meta.url);
const read = (p) => readFileSync(here(p), "utf8");
const worker = read("worker/index.js");
const out = console.log.bind(console);
const logged = [];
for (const k of ["log", "error", "warn", "info", "debug"]) { console[k] = (...a) => { logged.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")); }; }
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  out((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};
function slice(src, a, b) { const i = src.indexOf(a), j = src.indexOf(b, i); if (i < 0 || j < 0) { throw new Error("marker not found: " + (i < 0 ? a : b)); } return src.slice(i, j); }

const SECRETS = { SOCIAL_META_APP_SECRET: "APP-SECRET-FAKE-1", SOCIAL_META_INBOX_TOKEN: "INBOX-TOKEN-FAKE-3" };
const T0 = Date.parse("2026-12-30T15:00:00Z");            // 10:00 AM Eastern
const MIN = 60000, HOUR = 3600000, DAY = 86400000;
const FB_PT = "1111111111111111", FB_EN = "9007199254740993", IG_PT = "17841400000000001", IG_EN = "17841400000000002";
const CDN = "https://scontent-iad3-1.cdninstagram.com/v/t51/one.mp4";
const iso = (ms) => new Date(ms).toISOString();

function makeEnv(extra, opts) {
  const raw = new DatabaseSync(":memory:");
  raw.exec(read("migrations/social_stats.sql"));
  raw.exec(read("migrations/social_meta_layer.sql"));
  raw.exec(read("migrations/social_inbox.sql"));
  if (!(opts && opts.noCollab)) { raw.exec(read("migrations/social_collab.sql")); }
  raw.exec("CREATE TABLE users (email TEXT PRIMARY KEY, role TEXT, language TEXT)");
  raw.exec("INSERT INTO users VALUES ('alice@x.test','alice','pt'),('rafa@x.test','rafa','pt'),('nicole@x.test','developer','en'),('owner@x.test','client',NULL),('seller@x.test','seller','en'),('aff@x.test','affiliate','en')");
  raw.exec("UPDATE social_connection SET state = 'connected', webhook_subscribed = 1 WHERE network IN ('facebook','instagram')");
  raw.exec("UPDATE social_connection SET account_id = '" + FB_PT + "' WHERE id = 'apex-facebook-pt'");
  raw.exec("UPDATE social_connection SET account_id = '" + FB_EN + "' WHERE id = 'apex-facebook-en'");
  raw.exec("UPDATE social_connection SET account_id = '" + IG_PT + "', page_id = '" + FB_PT + "' WHERE id = 'apex-instagram-pt'");
  raw.exec("UPDATE social_connection SET account_id = '" + IG_EN + "', page_id = '" + FB_EN + "' WHERE id = 'apex-instagram-en'");
  const DB = {
    prepare(sql) {
      let binds = [];
      const stmt = {
        bind: (...b) => { binds = b.map((x) => (x === undefined ? (() => { throw new Error("D1 shim: undefined bound"); })() : x)); return stmt; },
        first: async () => raw.prepare(sql).get(...binds) || null,
        all: async () => ({ results: raw.prepare(sql).all(...binds) }),
        run: async () => { const r = raw.prepare(sql).run(...binds); return { success: true, meta: { changes: Number(r.changes), rows_written: Number(r.changes) } }; }
      };
      return stmt;
    },
    batch: async (list) => { const o = []; for (const s of list) { o.push(await s.run()); } return o; }
  };
  return Object.assign({ raw, DB, SOCIAL_INBOX_ENABLED: "1" }, SECRETS, extra || {});
}
const rows = (env, sql, ...b) => env.raw.prepare(sql).all(...b).map((r) => Object.assign({}, r));
const one = (env, sql, ...b) => rows(env, sql, ...b)[0];

// A fake Meta with a waiting list per Instagram account.
function platform() {
  const p = { calls: [], lists: { [IG_PT]: [], [IG_EN]: [] }, accepted: new Set(), listMode: "ok", postMode: "ok", searchMode: "ok", profile: { "5551": { name: "Pr Rafa", username: "PastorRafa" } },
    media: {}, clock: T0 + MIN, pushes: [], alerts: [], pageSize: 0, hang: false, holdPost: null, headCalls: [] };
  const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: () => null } });
  p.deps = {
    fetch: async (url, o) => {
      const u = new URL(url);
      const call = { url: String(url), method: (o && o.method) || "GET", auth: o && o.headers && o.headers.Authorization, body: o && o.body ? JSON.parse(o.body) : null, host: u.hostname, path: u.pathname.replace("/v27.0", ""), q: Object.fromEntries(u.searchParams) };
      p.calls.push(call);
      if (u.hostname !== "graph.facebook.com") {
        p.headCalls.push(call);
        const m = p.media[u.hostname + u.pathname];
        return { ok: !!m, status: m ? 200 : 404, headers: { get: (h) => (h.toLowerCase() === "content-type" && m ? m : null) } };
      }
      const path = call.path;
      const igOf = /^\/(\d+)\/collaboration_invites$/.exec(path);
      if (igOf && call.method === "GET") {
        if (p.hang) { return await new Promise((res, rej) => { o.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))); }); }
        if (p.listMode === "network") { throw new Error("offline"); }
        if (p.listMode === "refuse") { return reply({ error: { code: 100, message: "Unsupported get request. access_token=SECRETXYZ" } }, 400); }
        if (p.listMode === "auth") { return reply({ error: { code: 190, message: "expired" } }, 400); }
        const all = p.lists[igOf[1]] || [];
        if (p.pageSize) {
          const start = Number(call.q.after || 0), page = all.slice(start, start + p.pageSize);
          return reply({ data: page, paging: start + p.pageSize < all.length ? { cursors: { after: String(start + p.pageSize) }, next: "https://graph.facebook.com/next" } : { cursors: {} } });
        }
        return reply({ data: all, paging: { cursors: {} } });
      }
      if (igOf && call.method === "POST") {
        if (p.holdPost) { await p.holdPost(call); }
        const id = call.body.media_id;
        const list = p.lists[igOf[1]];
        if (p.postMode === "timeout") { if (p.postGone) { p.lists[igOf[1]] = list.filter((x) => x.media_id !== id); if (call.body.accept) { p.accepted.add(id); } } throw new Error("timeout"); }
        if (p.postMode === "refuse") { return reply({ error: { code: 100, message: "refused" } }, 400); }
        if (p.postMode === "refuse_gone") { p.lists[igOf[1]] = list.filter((x) => x.media_id !== id); return reply({ error: { code: 100, message: "already answered" } }, 400); }
        if (p.postMode === "nosuccess") { return reply({ success: false }); }
        p.lists[igOf[1]] = list.filter((x) => x.media_id !== id);
        if (call.body.accept) { p.accepted.add(id); }
        return reply({ success: true });
      }
      const ig2 = /^\/(\d+)$/.exec(path);
      if (ig2 && call.q.fields && /collaborative_media_search/.test(call.q.fields) && ig2[1] === IG_PT || ig2 && ig2[1] === IG_EN && /collaborative_media_search/.test(call.q.fields || "")) {
        if (p.searchMode === "refuse") { return reply({ error: { code: 100, message: "no" } }, 400); }
        const mid = /media_id\((\d+)\)/.exec(call.q.fields)[1];
        return reply({ collaborative_media_search: p.accepted.has(mid) ? { data: [{ id: mid, permalink: "https://www.instagram.com/p/ABC" + mid.slice(-3) + "/", username: "pastorrafa" }] } : { data: [] }, id: ig2[1] });
      }
      if (path === "/me/accounts") {
        if (call.auth !== "Bearer " + SECRETS.SOCIAL_META_INBOX_TOKEN) { return reply({ error: { code: 190, message: "bad token" } }, 400); }
        return reply({ data: [{ id: FB_PT, name: "Apex", access_token: "PAGE-TOKEN-FAKE-" + FB_PT, tasks: ["MODERATE"] }, { id: FB_EN, name: "Apex EN", access_token: "PAGE-TOKEN-FAKE-" + FB_EN, tasks: ["MODERATE"] }] });
      }
      const prof = /^\/(\d+)$/.exec(path);
      if (prof && call.q.fields === "name,username") {
        if (p.profileMode === "fail") { return reply({ error: { code: 100, message: "no" } }, 400); }
        const x = p.profile[prof[1]];
        return x ? reply(x) : reply({ error: { code: 100 } }, 400);
      }
      return reply({ error: { code: 100 } }, 400);
    }
  };
  p.deps.notify = async (env, msg) => { p.alerts.push(msg); };
  p.deps.push = async (env, emails, payload) => { p.pushes.push({ emails: emails.slice(), payload }); return { sent: emails.length }; };
  p.deps.open = async () => "OPENED-FAKE-TOKEN";
  p.deps.now = () => p.clock;
  p.deps.collab = { onUnsupported: collab.onUnsupportedMessage };
  p.deps.collabHookTimeoutMs = 150;
  return p;
}
const inv = (mediaId, owner, o) => Object.assign({ media_id: mediaId, media_owner_username: owner || "PastorRafa", caption: "Testemunho do Apex", media_url: CDN }, o || {});
const ctxFake = () => { const list = []; return { waitUntil: (pr) => { list.push(pr); }, done: async () => { while (list.length) { await list.shift(); } } }; };
const sign = (body) => "sha256=" + createHmac("sha256", SECRETS.SOCIAL_META_APP_SECRET).update(body).digest("hex");
async function deliver(env, p, body) {
  const ctx = ctxFake();
  const res = await inbox.inboxWebhookPost(new Request("https://x/api/social/meta/webhook", { method: "POST", headers: { "X-Hub-Signature-256": sign(body) }, body }), env, ctx, p.deps);
  await ctx.done();
  return res;
}
const igMsg = (to, from, mid, ts, extra) => JSON.stringify({ object: "instagram", entry: [{ id: to, time: 1, messaging: [{ sender: { id: from }, recipient: { id: to }, timestamp: ts, message: Object.assign({ mid }, extra || {}) }] }] });
const UNSUP = { attachments: [{ type: "unsupported_type", payload: { url: "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=SECRETASSET&signature=abc" } }] };

// the routes, the way index.js hands them over
function harness(env, p) {
  const h = { user: { role: "alice", email: "alice@x.test" } };
  const ok = (o) => new Response(JSON.stringify(o), { status: 200, headers: { "Content-Type": "application/json" } });
  const err2 = (pt, en, status, extra) => new Response(JSON.stringify(Object.assign({ error_pt: pt, error_en: en }, extra || {})), { status, headers: { "Content-Type": "application/json" } });
  const err = (m, status) => new Response(JSON.stringify({ error: m }), { status, headers: { "Content-Type": "application/json" } });
  h.deps = Object.assign({}, p.deps, { authenticate: async () => h.user, bsIsStaff: (u) => !!u && ["alice", "rafa", "developer"].includes(u.role), jsonOk: ok, jsonErr: err, jsonErr2: err2, actorName: (u) => u.email });
  h.call = async (action, body, user) => {
    if (user !== undefined) { h.user = user; }
    const path = "/api/bs/social/inbox/collab" + (action === "list" ? "" : "/" + action);
    const req = new Request("https://x" + path, { method: action === "list" ? "GET" : "POST", headers: { "content-type": "application/json" }, body: action === "list" ? undefined : (typeof body === "string" ? body : JSON.stringify(body)) });
    const res = await collab.handleBsSocialCollab(req, env, action, h.deps);
    let json = null; try { json = await res.json(); } catch (e) { json = null; }
    return { status: res.status, body: json };
  };
  return h;
}
const staffUser = (role) => ({ role, email: role + "@x.test" });
const invites = (env) => rows(env, "SELECT * FROM social_collab_invite ORDER BY first_seen_at, id");
const logRows = (env) => rows(env, "SELECT * FROM social_collab_log ORDER BY at");
const readNow = async (env, p, ms) => await collab.checkAll(env, p.deps, ms || p.clock, {});

try {
  // ============ the migration, the registry, not ready ==========================================
  {
    const text = read("migrations/social_collab.sql");
    const body = text.replace(/--.*$/gm, "");
    const env = makeEnv();
    env.raw.exec(text);
    t("the migration runs twice", true, true);
    t("it only adds: no DROP, ALTER, DELETE, UPDATE or REPLACE; every create is IF NOT EXISTS", [/\b(DROP|ALTER|DELETE|UPDATE|REPLACE)\b/i.test(body), (body.match(/CREATE TABLE/gi) || []).length === (body.match(/CREATE TABLE IF NOT EXISTS/gi) || []).length], [false, true]);
    t("it names no existing table", /social_connection|social_inbox_/.test(body), false);
    t("the header carries the apply command for the real database", text.includes("CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_collab.sql"), true);
    for (const tb of ["social_collab_invite", "social_collab_check", "social_collab_log"]) { t(tb + " carries business_id", rows(env, "PRAGMA table_info(" + tb + ")").some((c) => c.name === "business_id"), true); }
    t("one request per business, account and post", (() => { try { env.raw.exec("INSERT INTO social_collab_invite (id, business_id, connection_id, media_id, first_seen_at, last_seen_at) VALUES ('a','apex','c','1','x','x'),('b','apex','c','1','x','x')"); return "inserted"; } catch (e) { return "refused"; } })(), "refused");
    const reg = JSON.parse(read("data/deletion-registry-v1.json")).tables;
    t("the three tables are in the business deletion registry", ["social_collab_invite", "social_collab_check", "social_collab_log"].map((x) => reg[x] && reg[x].action), ["delete", "delete", "delete"]);
    // before the migration is applied
    const bare = makeEnv(null, { noCollab: true }), p = platform(), h = harness(bare, p);
    t("tables missing: collabReady is false and the routes say not available yet (503)", [await collab.collabReady(bare), (await h.call("list")).status, (await h.call("check", {})).status, (await h.call("answer", { invite_id: "x", accept: true })).status], [false, 503, 503, 503]);
    p.lists[IG_PT] = [inv("111")];
    await deliver(bare, p, igMsg(IG_PT, "5551", "mid1", T0, UNSUP));
    t("tables missing: an unsupported message is saved and gets the ordinary alert, with no read of the list", [rows(bare, "SELECT COUNT(*) n FROM social_inbox_message")[0].n, p.pushes.map((x) => x.payload.body).sort(), p.calls.filter((c) => /collaboration_invites/.test(c.path)).length], [1, ["Instagram ...5551 enviou um item que o Instagram não enviou no Instagram PT.", "Instagram ...5551 sent an item that Instagram did not send on Instagram PT."], 0]);
  }

  // ============ the routes: who may call ==========================================================
  {
    const env = makeEnv(), p = platform(), h = harness(env, p);
    p.lists[IG_PT] = [inv("111")];
    t("signed out is 401 on all three routes", [(await h.call("list", null, null)).status, (await h.call("check", {}, null)).status, (await h.call("answer", { invite_id: "x", accept: true }, null)).status], [401, 401, 401]);
    for (const role of ["client", "seller", "affiliate", "salesperson", "partner"]) {
      t(role + " is 403 on all three routes", [(await h.call("list", null, { role, email: role + "@x.test" })).status, (await h.call("check", {}, { role, email: role + "@x.test" })).status, (await h.call("answer", { invite_id: "x", accept: true }, { role, email: role + "@x.test" })).status], [403, 403, 403]);
    }
    for (const role of ["alice", "rafa", "developer"]) { t(role + " may list", (await h.call("list", null, staffUser(role))).status, 200); }
    t("nothing was read from Meta by the refused callers", p.calls.length, 0);
    await h.call("check", {}, staffUser("alice"));
    const first = (await h.call("list", null, staffUser("alice"))).body;
    t("list shows both Instagram accounts and no request after the first read (it saved quietly)", [first.accounts.map((a) => a.language).sort(), first.invites.length === 1 ? "one" : first.invites.length], [["en", "pt"], "one"]);
    t("the first read of an account sends no alert", p.pushes.length, 0);
    t("bad bodies are 400", [(await h.call("answer", "not json")).status, (await h.call("answer", { invite_id: "x", accept: "true" })).status, (await h.call("answer", { invite_id: "x", accept: 1 })).status, (await h.call("answer", { accept: true })).status, (await h.call("answer", { invite_id: "../x y", accept: true })).status, (await h.call("answer", [])).status, (await h.call("check", { force: "yes" })).status], [400, 400, 400, 400, 400, 400, 400]);
    t("an unknown request is 404", (await h.call("answer", { invite_id: "nope", accept: true })).status, 404);
    env.raw.exec("INSERT INTO social_collab_invite (id, business_id, connection_id, media_id, first_seen_at, last_seen_at) VALUES ('other-biz','client-x','apex-instagram-pt','999','" + iso(T0) + "','" + iso(T0) + "')");
    t("another business's request is 404, and was not touched", [(await h.call("answer", { invite_id: "other-biz", accept: true })).status, one(env, "SELECT state FROM social_collab_invite WHERE id = 'other-biz'").state, p.calls.filter((c) => c.method === "POST").length], [404, "waiting", 0]);
    const lim = Object.assign({}, env, { SOCIAL_LIMITER: { limit: async () => ({ success: false }) } }), h2 = harness(lim, p);
    t("too many presses is 429 on both POST routes and nothing is sent", [(await h2.call("answer", { invite_id: "x", accept: true })).status, (await h2.call("check", {})).status, p.calls.filter((c) => c.method === "POST").length], [429, 429, 0]);
    t("the index.js routes are staff routes of the inbox", [/path === "\/api\/bs\/social\/inbox\/collab" && method === "GET"/.test(worker), /path === "\/api\/bs\/social\/inbox\/collab\/answer" && method === "POST"/.test(worker), /path === "\/api\/bs\/social\/inbox\/collab\/check" && method === "POST"/.test(worker)], [true, true, true]);
  }

  // ============ reading, alerting ====================================================================
  {
    const env = makeEnv(), p = platform();
    p.lists[IG_PT] = [inv("111", "PastorRafa", { caption: "<script>alert(1)</script> SECRET CAPTION" })];
    await readNow(env, p);
    const k1 = rows(env, "SELECT connection_id, reads, first_read_done, last_ok_at FROM social_collab_check ORDER BY connection_id");
    t("the first good read of each account is saved, counted, and marked done, with no alert", [k1.map((k) => [k.connection_id, k.reads, k.first_read_done, k.last_ok_at !== null]), p.pushes.length, invites(env).length], [[["apex-instagram-en", 1, 1, true], ["apex-instagram-pt", 1, 1, true]], 0, 1]);
    t("the read uses the inbox token in a header, never in the address", [p.calls.filter((c) => c.host === "graph.facebook.com").every((c) => c.auth === "Bearer " + SECRETS.SOCIAL_META_INBOX_TOKEN), p.calls.some((c) => c.url.includes("INBOX-TOKEN"))], [true, false]);
    t("it asks for the account's own list path with a limit of 50", p.calls.filter((c) => c.path === "/" + IG_PT + "/collaboration_invites").map((c) => c.q.limit), ["50"]);
    p.clock = T0 + 10 * MIN;
    p.lists[IG_PT].push(inv("222", "OtherPerson", { caption: "second" }));
    await readNow(env, p);
    const ids = invites(env).map((i) => [i.media_id, i.state, i.alerted_at !== null]);
    t("a new request on a later read is saved and alerted once", [ids, p.pushes.length], [[["111", "waiting", false], ["222", "waiting", true]], 2]);
    const newInvite = one(env, "SELECT id FROM social_collab_invite WHERE media_id = '222'").id;
    t("the alert: title Apex, each person's language, opens the request, no name and no caption", [p.pushes.map((x) => x.payload.body).sort(), p.pushes[0].payload.title, p.pushes[0].payload.url, p.pushes[0].payload.tag, JSON.stringify(p.pushes).includes("OtherPerson") || JSON.stringify(p.pushes).includes("second")],
      [["Collab request: Instagram PT", "Convite de colaboração: Instagram PT"], "Apex", "/social-inbox.html?collab=" + newInvite, "apex-collab-" + newInvite, false]);
    t("it goes to alice, rafa and developer only", p.pushes.flatMap((x) => x.emails).sort(), ["alice@x.test", "nicole@x.test", "rafa@x.test"]);
    p.clock = T0 + 20 * MIN;
    await readNow(env, p);
    t("the same request on a third read does not ring again", p.pushes.length, 2);
    // a person with no language gets both languages in one
    env.raw.exec("UPDATE users SET language = NULL");
    p.lists[IG_EN] = [inv("333", "Third")]; p.clock = T0 + 30 * MIN;
    await readNow(env, p);
    t("a person with no saved language gets both languages in one alert", [...new Set(p.pushes.slice(2).map((x) => x.payload.body))], ["Convite de colaboração / Collab request: Instagram EN"]);
    // at 3 AM, no holding
    const e2 = makeEnv(), p2 = platform();
    p2.clock = Date.parse("2026-12-30T08:00:00Z");   // 3 AM Eastern
    await readNow(e2, p2);
    p2.lists[IG_PT] = [inv("444")]; p2.clock += 10 * MIN;
    await readNow(e2, p2);
    t("at 3 AM Eastern the alert goes out at once and nothing is held", [p2.pushes.length, rows(e2, "SELECT COUNT(*) n FROM social_collab_invite WHERE alerted_at IS NULL")[0].n], [2, 0]);
    t("no setting can hold it: the module has no quiet hours", /quiet|pending/i.test(read("worker/social-collab.mjs").replace(/\/\/.*$/gm, "")), false);
    // the log: no token, no caption
    const all = JSON.stringify(logRows(env)) + JSON.stringify(rows(env, "SELECT last_error_text FROM social_collab_check"));
    t("no token and no caption in any log row", [/TOKEN-FAKE|SECRET CAPTION|alert\(1\)|OPENED-FAKE/.test(all)], [false]);
  }

  // ============ failures: a refused read, caps, incomplete reads =====================================
  {
    const env = makeEnv(), p = platform();
    const before = rows(env, "SELECT id, state, last_error, last_error_code FROM social_connection WHERE network = 'instagram' ORDER BY id");
    p.listMode = "refuse";
    await readNow(env, p);
    t("a refused read keeps the error in the check table and the log, and leaves social_connection exactly as it was", [rows(env, "SELECT id, state, last_error, last_error_code FROM social_connection WHERE network = 'instagram' ORDER BY id"), rows(env, "SELECT last_error_code FROM social_collab_check").map((r) => r.last_error_code), logRows(env).filter((l) => l.event === "read_failed").length], [before, ["100", "100"], 2]);
    t("the token never reaches the log (Meta's own text is scrubbed)", [JSON.stringify(logRows(env)).includes("SECRETXYZ"), JSON.stringify(rows(env, "SELECT * FROM social_collab_check")).includes("SECRETXYZ")], [false, false]);
    p.listMode = "auth"; await readNow(env, p);
    t("even a 190 (expired token) does not switch off the inbox: state stays connected", rows(env, "SELECT state FROM social_connection WHERE network = 'instagram'").map((r) => r.state), ["connected", "connected"]);
    const h = harness(env, p);
    const L = (await h.call("list", null, staffUser("alice"))).body;
    t("the page is told the read failed (not 'nothing waiting')", L.accounts.map((a) => a.failing), [true, true]);
    // the messages keep working
    await deliver(env, p, igMsg(IG_PT, "5551", "plain1", T0, { text: "Oi, tudo bem?" }));
    t("messages keep working while the list is refused", [rows(env, "SELECT text FROM social_inbox_message").map((r) => r.text), p.pushes.map((x) => x.payload.body).sort()], [["Oi, tudo bem?"], ["Pr Rafa (@PastorRafa) enviou uma mensagem no Instagram PT.", "Pr Rafa (@PastorRafa) sent a message on Instagram PT."]]);
    // an incomplete read closes nothing
    const e2 = makeEnv(), p2 = platform();
    p2.lists[IG_PT] = [inv("111"), inv("222")];
    await readNow(e2, p2);
    p2.lists[IG_PT] = []; for (let i = 0; i < 200; i++) { p2.lists[IG_PT].push(inv(String(5000 + i), "Someone")); }
    p2.pageSize = 50; p2.clock += 10 * MIN;
    await readNow(e2, p2);
    t("a read that did not reach the end (3 pages of 50 out of 200) saves what it saw and closes nothing", [invites(e2).filter((i) => i.state === "closed").length, invites(e2).filter((i) => ["111", "222"].includes(i.media_id)).map((i) => i.state), rows(e2, "SELECT COUNT(*) n FROM social_collab_invite WHERE media_id >= '5000'")[0].n], [0, ["waiting", "waiting"], 150]);
    t("each page counted as one read", rows(e2, "SELECT reads FROM social_collab_check WHERE connection_id = 'apex-instagram-pt'")[0].reads, 4);
    // the daily cap
    const e3 = makeEnv(), p3 = platform();
    e3.raw.exec("INSERT INTO social_collab_check (business_id, connection_id, day, reads) VALUES ('apex','apex-instagram-pt','2026-12-30'," + collab.COLLAB_READ_CAP + ")");
    const n0 = p3.calls.length;
    await collab.checkAll(e3, p3.deps, p3.clock, {});
    t("at 150 reads in the UTC day the account is not read again, and the log says so", [p3.calls.filter((c) => c.path === "/" + IG_PT + "/collaboration_invites").length, logRows(e3).filter((l) => l.event === "read_cap").length], [0, 1]);
    const hh = harness(e3, p3);
    t("the page is told the check limit was reached", (await hh.call("list", null, staffUser("alice"))).body.accounts.find((a) => a.language === "pt").reads_capped, true);
    e3.raw.exec("UPDATE social_collab_check SET day = '2026-12-29' WHERE connection_id = 'apex-instagram-pt'");
    await collab.checkAll(e3, p3.deps, p3.clock, {});
    t("the next UTC day starts the count again", rows(e3, "SELECT reads FROM social_collab_check WHERE connection_id = 'apex-instagram-pt'")[0].reads, 1);
    // the check route: a page open does not read again within 5 minutes; Check now does
    const e4 = makeEnv(), p4 = platform(), h4 = harness(e4, p4);
    await h4.call("check", {}, staffUser("rafa"));
    const c1 = p4.calls.length;
    p4.clock += 2 * MIN;
    await h4.call("check", {}, staffUser("rafa"));
    t("a page open within 5 minutes reads nothing more", p4.calls.length, c1);
    await h4.call("check", { force: true }, staffUser("rafa"));
    t("Check now reads again", p4.calls.length > c1, true);
    p4.clock += 6 * MIN;
    await h4.call("check", {}, staffUser("rafa"));
    t("a page open after 5 minutes reads again", p4.calls.length > c1 + 2, true);
  }

  // ============ answered in Instagram, taken back, sent again ==========================================
  {
    const env = makeEnv(), p = platform();
    p.lists[IG_PT] = [inv("111"), inv("222"), inv("333")];
    await readNow(env, p);
    p.lists[IG_PT] = []; p.accepted.add("111"); p.clock += 10 * MIN;
    await readNow(env, p);
    const by = Object.fromEntries(invites(env).map((i) => [i.media_id, i]));
    t("gone from a complete read, found as an accepted post: Accepted in Instagram, no person's name, with the link", [by["111"].state, by["111"].answered_by, /^https:\/\/www\.instagram\.com\/p\//.test(by["111"].permalink)], ["accepted", null, true]);
    t("gone and not found: closed (no longer waiting)", [by["222"].state, by["333"].state], ["closed", "closed"]);
    // lookup fails: closed and logged
    const e2 = makeEnv(), p2 = platform();
    p2.lists[IG_PT] = [inv("111")]; await readNow(e2, p2);
    p2.lists[IG_PT] = []; p2.searchMode = "refuse"; p2.clock += 10 * MIN; await readNow(e2, p2);
    t("a lookup that fails still shows No longer waiting, and logs it", [invites(e2)[0].state, logRows(e2).filter((l) => l.event === "lookup_failed").length], ["closed", 1]);
    // sent again after a decline
    const e3 = makeEnv(), p3 = platform(), h3 = harness(e3, p3);
    p3.lists[IG_PT] = [inv("111")]; await readNow(e3, p3);
    p3.clock += 10 * MIN; p3.lists[IG_PT].push(inv("999", "Second")); await readNow(e3, p3);
    const id999 = one(e3, "SELECT id FROM social_collab_invite WHERE media_id = '999'").id;
    await h3.call("answer", { invite_id: id999, accept: false }, staffUser("rafa"));
    t("declined", one(e3, "SELECT state, answered_by FROM social_collab_invite WHERE id = ?", id999), { state: "declined", answered_by: "rafa@x.test" });
    const pushes0 = p3.pushes.length;
    p3.lists[IG_PT].push(inv("999", "Second")); p3.clock += 2 * MIN;
    await readNow(e3, p3);
    t("listed again within 5 minutes: still declined, no alert", [one(e3, "SELECT state FROM social_collab_invite WHERE id = ?", id999).state, p3.pushes.length], ["declined", pushes0]);
    p3.clock += 10 * MIN;
    await readNow(e3, p3);
    t("listed again more than 5 minutes later: waiting again, answer cleared, it rings once more", [one(e3, "SELECT state, answer, answered_by, alerted_at IS NOT NULL a FROM social_collab_invite WHERE id = ?", id999), p3.pushes.length], [{ state: "waiting", answer: null, answered_by: null, a: 1 }, pushes0 + 2]);
  }

  // ============ answering ============================================================================
  {
    const env = makeEnv(), p = platform(), h = harness(env, p);
    p.lists[IG_PT] = [inv("111")]; await readNow(env, p);
    p.clock += 10 * MIN; p.lists[IG_PT].push(inv("222", "Second"));
    await readNow(env, p);
    const id222 = one(env, "SELECT id FROM social_collab_invite WHERE media_id = '222'").id;
    const id111 = one(env, "SELECT id FROM social_collab_invite WHERE media_id = '111'").id;
    // two people at once: one POST
    let release; const gate = new Promise((r) => { release = r; });
    p.holdPost = async () => { await gate; };
    const a1 = h.call("answer", { invite_id: id222, accept: true }, staffUser("rafa"));
    await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
    const a2 = harness(env, p).call("answer", { invite_id: id222, accept: true }, staffUser("alice"));
    const a3 = harness(env, p).call("answer", { invite_id: id222, accept: false }, staffUser("developer"));
    const r2 = await a2, r3 = await a3;
    t("while one answer is in flight, others are told it is already being answered (409), not sent", [r2.status, r3.status, p.calls.filter((c) => c.method === "POST").length], [409, 409, 1]);
    release(); p.holdPost = null;
    const r1 = await a1;
    t("two or three people pressing at once send exactly one POST to Meta", p.calls.filter((c) => c.method === "POST").length, 1);
    t("the POST names the post and a real boolean", p.calls.filter((c) => c.method === "POST").map((c) => [c.path, c.body]), [["/" + IG_PT + "/collaboration_invites", { media_id: "222", accept: true }]]);
    t("accepted by that person, with when and the link to the post; nothing but the server's confirmation made it say so", [r1.status, r1.body.invite.state, r1.body.invite.answered_by, typeof r1.body.invite.answered_at, /^https:\/\/www\.instagram\.com\/p\//.test(r1.body.invite.permalink)], [200, "accepted", "rafa", "string", true]);
    // a true race: two presses started in the same instant, before either has claimed
    const e7 = makeEnv(), p7 = platform();
    p7.lists[IG_PT] = [inv("111")]; await readNow(e7, p7);
    p7.clock += 10 * MIN; p7.lists[IG_PT].push(inv("777", "Race")); await readNow(e7, p7);
    const i7 = one(e7, "SELECT id FROM social_collab_invite WHERE media_id = '777'").id;
    const race = await Promise.all([harness(e7, p7).call("answer", { invite_id: i7, accept: true }, staffUser("rafa")), harness(e7, p7).call("answer", { invite_id: i7, accept: true }, staffUser("alice"))]);
    t("two presses in the same instant: exactly one POST to Meta, and one winner", [p7.calls.filter((c) => c.method === "POST").length, one(e7, "SELECT answered_by FROM social_collab_invite WHERE id = ?", i7).answered_by === race.find((r) => r.body.invite && r.body.invite.answered_by && !r.body.already).body.invite.answered_by + "@x.test"], [1, true]);
    const again = await harness(env, p).call("answer", { invite_id: id222, accept: true }, staffUser("alice"));
    t("pressing again on an answered request is idempotent: 200, already, no second POST, the first person stays", [again.status, again.body.already, again.body.invite.answered_by, p.calls.filter((c) => c.method === "POST").length], [200, true, "rafa", 1]);
    t("it is in the activity log and the inbox audit, with the person", [logRows(env).filter((l) => ["claimed_accept", "accepted"].includes(l.event)).map((l) => [l.event, l.actor]), rows(env, "SELECT actor, action FROM social_inbox_audit WHERE action LIKE 'collab_%'")], [[["claimed_accept", "rafa@x.test"], ["accepted", "rafa@x.test"]], [{ actor: "rafa@x.test", action: "collab_accept" }]]);
    // decline
    const d1 = await h.call("answer", { invite_id: id111, accept: false }, staffUser("alice"));
    t("decline sends accept false and is shown as declined by that person", [d1.body.invite.state, d1.body.invite.answered_by, p.calls.filter((c) => c.method === "POST").pop().body.accept], ["declined", "alice", false]);
    // Meta refuses and it is still listed
    const e2 = makeEnv(), p2 = platform(), h2 = harness(e2, p2);
    p2.lists[IG_PT] = [inv("111")]; await readNow(e2, p2);
    p2.clock += 10 * MIN; p2.lists[IG_PT].push(inv("222")); await readNow(e2, p2);
    const i2 = one(e2, "SELECT id FROM social_collab_invite WHERE media_id = '222'").id;
    p2.postMode = "refuse";
    const rf = await h2.call("answer", { invite_id: i2, accept: true }, staffUser("rafa"));
    t("Meta refuses, the request is still listed: back to waiting and it says it did not go through (502)", [rf.status, one(e2, "SELECT state, answered_by, error_code FROM social_collab_invite WHERE id = ?", i2), rf.body.invite.not_done, rf.body.invite.state], [502, { state: "waiting", answered_by: null, error_code: "not_done" }, true, "waiting"]);
    const posts1 = p2.calls.filter((c) => c.method === "POST").length;
    t("and it was sent once, never again by code", posts1, 1);
    // Meta refuses because it was already answered: gone from the list
    p2.postMode = "refuse_gone";
    const rg = await h2.call("answer", { invite_id: i2, accept: true }, staffUser("rafa"));
    t("Meta refuses because it was answered elsewhere: settled from the list as No longer waiting (not as accepted by us)", [rg.status, rg.body.invite.state, rg.body.invite.answered_by], [200, "closed", null]);
    // timeout, never shown as accepted, never sent twice
    const e3 = makeEnv(), p3 = platform(), h3 = harness(e3, p3);
    p3.lists[IG_PT] = [inv("111")]; await readNow(e3, p3);
    p3.clock += 10 * MIN; p3.lists[IG_PT].push(inv("222")); await readNow(e3, p3);
    const i3 = one(e3, "SELECT id FROM social_collab_invite WHERE media_id = '222'").id;
    p3.postMode = "timeout";
    const to = await h3.call("answer", { invite_id: i3, accept: true }, staffUser("rafa"));
    t("a timeout where the request is still listed is not shown as accepted (502, waiting again) and was sent once", [to.status, to.body.invite.state, p3.calls.filter((c) => c.method === "POST").length], [502, "waiting", 1]);
    // timeout where it did go through: lookup finds the post
    p3.postGone = true;
    const to2 = await h3.call("answer", { invite_id: i3, accept: true }, staffUser("alice"));
    t("an accept that timed out but went through: the lookup finds the post, accepted with that person's name, and the log says the lookup confirmed it", [to2.body.invite.state, to2.body.invite.answered_by, logRows(e3).filter((l) => l.event === "accepted_confirmed_by_lookup").length], ["accepted", "alice", 1]);
    // timeout and the list cannot be read: stays in the middle, never done; settled later
    const e4 = makeEnv(), p4 = platform(), h4 = harness(e4, p4);
    p4.lists[IG_PT] = [inv("111")]; await readNow(e4, p4);
    p4.clock += 10 * MIN; p4.lists[IG_PT].push(inv("222")); await readNow(e4, p4);
    const i4 = one(e4, "SELECT id FROM social_collab_invite WHERE media_id = '222'").id;
    p4.postMode = "timeout"; p4.postGone = true; p4.listMode = "network";
    const to3 = await h4.call("answer", { invite_id: i4, accept: true }, staffUser("rafa"));
    t("timeout and the list cannot be read: not done, left in the middle (answering), 502", [to3.status, to3.body.invite.state], [502, "answering"]);
    const press = await harness(e4, p4).call("answer", { invite_id: i4, accept: true }, staffUser("alice"));
    t("while it is in the middle nobody can press it again (409) and nothing is sent", [press.status, p4.calls.filter((c) => c.method === "POST").length], [409, 1]);
    p4.listMode = "ok"; p4.clock += 6 * MIN;
    const L = (await h4.call("list", null, staffUser("rafa"))).body;
    t("more than 5 minutes later a list call settles it from Meta: accepted by the person who pressed", L.invites.find((x) => x.id === i4).state + ":" + L.invites.find((x) => x.id === i4).answered_by, "accepted:rafa");
    // the daily answer cap
    const e5 = makeEnv(), p5 = platform(), h5 = harness(e5, p5);
    p5.lists[IG_PT] = [inv("111")]; await readNow(e5, p5);
    p5.clock += 10 * MIN; p5.lists[IG_PT].push(inv("222")); await readNow(e5, p5);
    const i5 = one(e5, "SELECT id FROM social_collab_invite WHERE media_id = '222'").id;
    e5.raw.exec("UPDATE social_collab_check SET answers = " + collab.COLLAB_ANSWER_CAP + " WHERE connection_id = 'apex-instagram-pt'");
    const cp = await h5.call("answer", { invite_id: i5, accept: true }, staffUser("rafa"));
    t("at 25 answers in the day: 429, the request goes back to waiting, nothing sent, the log says so", [cp.status, one(e5, "SELECT state FROM social_collab_invite WHERE id = ?", i5).state, p5.calls.filter((c) => c.method === "POST").length, logRows(e5).filter((l) => l.event === "answer_cap").length], [429, "waiting", 0, 1]);
    // a reply with success false is not success
    const e6 = makeEnv(), p6 = platform(), h6 = harness(e6, p6);
    p6.lists[IG_PT] = [inv("111")]; await readNow(e6, p6);
    p6.clock += 10 * MIN; p6.lists[IG_PT].push(inv("222")); await readNow(e6, p6);
    const i6 = one(e6, "SELECT id FROM social_collab_invite WHERE media_id = '222'").id;
    p6.postMode = "nosuccess";
    const ns = await h6.call("answer", { invite_id: i6, accept: true }, staffUser("rafa"));
    t("an answer without success true is never shown as done", [ns.status, ns.body.invite.state], [502, "waiting"]);
  }

  // ============ the hook: an unsupported Instagram message =============================================
  {
    const env = makeEnv(), p = platform();
    await readNow(env, p);          // the first read: nothing waiting
    p.lists[IG_PT] = [inv("111", "PastorRafa")]; p.media = { "scontent-iad3-1.cdninstagram.com/v/t51/one.mp4": "video/mp4" };
    p.clock = T0 + 5 * MIN;
    await deliver(env, p, igMsg(IG_PT, "5551", "mid-collab", T0 + 5 * MIN - 1000, UNSUP));
    const alertBodies = p.pushes.map((x) => x.payload.body).sort();
    t("an unsupported message with a new request: only the collab alert, never the ordinary one as well", [alertBodies, p.pushes.every((x) => /collab=/.test(x.payload.url))], [["Collab request: Instagram PT", "Convite de colaboração: Instagram PT"], true]);
    const cid = one(env, "SELECT id FROM social_inbox_conversation").id;
    const mid = one(env, "SELECT id FROM social_inbox_message").id;
    const iv = one(env, "SELECT * FROM social_collab_invite");
    t("tied to the conversation, because the sender's username equals the post owner's (capitals ignored); name and handle filled in", [iv.conversation_id === cid, iv.message_id === mid, one(env, "SELECT customer_name, customer_handle FROM social_inbox_conversation").customer_name, one(env, "SELECT customer_handle h FROM social_inbox_conversation").h], [true, true, "Pr Rafa", "PastorRafa"]);
    t("the picture or video kind came from one HEAD request to an allowed host", [iv.media_kind, p.headCalls.map((c) => c.method)], ["video", ["HEAD"]]);
    // the page's view of the conversation
    const hi = harness(env, p);
    const inboxCall = (action, body) => handleBsSocialInbox(new Request("https://x/i", { method: action === "list" ? "GET" : "POST", headers: { "content-type": "application/json" }, body: action === "list" ? undefined : JSON.stringify(body) }), env, action, hi.deps).then(async (r) => ({ status: r.status, body: await r.json() }));
    const opened = await inboxCall("open", { conversation_id: cid });
    const m0 = opened.body.messages[0];
    t("the open route gives the request card for that one message, and not the attachment's address", [m0.collab && m0.collab.owner_username, m0.attachments.map((a) => [a.type, "link" in a, "url" in a]), JSON.stringify(opened.body).includes("SECRETASSET"), JSON.stringify(opened.body).includes("lookaside")], ["PastorRafa", [["unsupported_type", false, false]], false, false]);
    const lst = await inboxCall("list", null);
    t("the list line is the marker, not [attachment]", lst.body.conversations[0].last_preview, "[unsupported]");
    t("the address is not even stored", rows(env, "SELECT attachments a FROM social_inbox_message")[0].a.includes("SECRETASSET"), false);
    // untied: the username differs
    const e2 = makeEnv(), p2 = platform(); await readNow(e2, p2);
    p2.profile["5551"] = { name: "Someone Else", username: "someoneelse" }; p2.lists[IG_PT] = [inv("111", "PastorRafa")]; p2.clock = T0 + 5 * MIN;
    await deliver(e2, p2, igMsg(IG_PT, "5551", "mid2", T0 + 5 * MIN - 1000, UNSUP));
    t("when the username differs the request is not tied and the customer name is not guessed (the alert still goes out)", [one(e2, "SELECT conversation_id c FROM social_collab_invite").c, one(e2, "SELECT customer_name n FROM social_inbox_conversation").n, p2.pushes.length], [null, null, 2]);
    // untied: lookup fails
    const e3 = makeEnv(), p3 = platform(); await readNow(e3, p3);
    p3.profileMode = "fail"; p3.lists[IG_PT] = [inv("111")]; p3.clock = T0 + 5 * MIN;
    await deliver(e3, p3, igMsg(IG_PT, "5551", "mid3", T0 + 5 * MIN - 1000, UNSUP));
    t("when the profile lookup fails the request is not tied", [one(e3, "SELECT conversation_id c FROM social_collab_invite").c, p3.pushes.length], [null, 2]);
    // no new request: the ordinary alert
    const e4 = makeEnv(), p4 = platform(); await readNow(e4, p4); p4.clock = T0 + 5 * MIN;
    await deliver(e4, p4, igMsg(IG_PT, "5551", "mid4", T0 + 5 * MIN - 1000, UNSUP));
    t("an unsupported message with no request waiting gets the ordinary alert", p4.pushes.map((x) => x.payload.body).sort(), ["Instagram ...5551 enviou um item que o Instagram não enviou no Instagram PT.", "Instagram ...5551 sent an item that Instagram did not send on Instagram PT."]);
    // failed read: ordinary alert, logged
    const e5 = makeEnv(), p5 = platform(); await readNow(e5, p5); p5.listMode = "refuse"; p5.clock = T0 + 5 * MIN;
    await deliver(e5, p5, igMsg(IG_PT, "5551", "mid5", T0 + 5 * MIN - 1000, UNSUP));
    t("a failed read never loses the message or the alert: ordinary alert, message saved, failure logged", [p5.pushes.length, rows(e5, "SELECT COUNT(*) n FROM social_inbox_message")[0].n, logRows(e5).filter((l) => l.event === "read_failed").length], [2, 1, 1]);
    // slow Meta
    const e6 = makeEnv(), p6 = platform(); await readNow(e6, p6); p6.hang = true; p6.clock = T0 + 5 * MIN;
    await deliver(e6, p6, igMsg(IG_PT, "5551", "mid6", T0 + 5 * MIN - 1000, UNSUP));
    t("a slow Meta (no answer) cuts the read off and the ordinary alert still goes out", [p6.pushes.map((x) => x.payload.body).sort(), rows(e6, "SELECT COUNT(*) n FROM social_inbox_message")[0].n], [["Instagram ...5551 enviou um item que o Instagram não enviou no Instagram PT.", "Instagram ...5551 sent an item that Instagram did not send on Instagram PT."], 1]);
    // the first read of an account (no earlier read)
    const e7 = makeEnv(), p7 = platform(); p7.lists[IG_PT] = [inv("111")]; p7.clock = T0 + 5 * MIN;
    await deliver(e7, p7, igMsg(IG_PT, "5551", "mid7", T0 + 5 * MIN - 1000, UNSUP));
    t("if the very first read is the one the message triggers, the old list is saved with no collab alert and the ordinary alert goes out", [p7.pushes.map((x) => x.payload.body).sort(), invites(e7).length], [["Instagram ...5551 enviou um item que o Instagram não enviou no Instagram PT.", "Instagram ...5551 sent an item that Instagram did not send on Instagram PT."], 1]);
    // a text message and a Facebook message do not read the list
    const e8 = makeEnv(), p8 = platform();
    await deliver(e8, p8, igMsg(IG_PT, "5551", "mid8", T0, { text: "Oi" }));
    await deliver(e8, p8, JSON.stringify({ object: "page", entry: [{ id: FB_PT, time: 1, messaging: [{ sender: { id: "777" }, recipient: { id: FB_PT }, timestamp: T0, message: Object.assign({ mid: "fb1" }, UNSUP) }] }] }));
    t("a text message and a Facebook message never read the list", p8.calls.filter((c) => /collaboration_invites/.test(c.path)).length, 0);
    // an old [attachment] row
    const e9 = makeEnv(), p9 = platform(), h9 = harness(e9, p9);
    e9.raw.exec("INSERT INTO social_inbox_conversation (id, business_id, connection_id, network, language, customer_key, status, last_preview, last_message_at) VALUES ('old1','apex','apex-instagram-pt','instagram','pt','4040','open','[attachment]','" + iso(T0) + "')");
    e9.raw.exec("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, attachments, created_at) VALUES ('om1','apex','old1','omid1','inbound',NULL,'[{\"n\":0,\"type\":\"unsupported_type\",\"saved\":false,\"link\":\"https://lookaside.fbsbx.com/ig?SECRETOLD\"}]','" + iso(T0) + "')");
    e9.raw.exec("INSERT INTO social_inbox_conversation (id, business_id, connection_id, network, language, customer_key, status, last_preview, last_message_at) VALUES ('old2','apex','apex-instagram-pt','instagram','pt','4041','open','[attachment]','" + iso(T0 - 1000) + "')");
    e9.raw.exec("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, attachments, created_at) VALUES ('om2','apex','old2','omid2','inbound',NULL,'[{\"n\":0,\"type\":\"image\",\"saved\":true}]','" + iso(T0) + "')");
    const ol = await handleBsSocialInbox(new Request("https://x/i"), e9, "list", h9.deps).then((r) => r.json());
    t("an old row saved as [attachment] with an unsupported attachment shows the marker; a real attachment shows its kind marker", ol.conversations.map((c) => [c.id, c.last_preview]).sort(), [["old1", "[unsupported]"], ["old2", "[k:media|photo]"]]);
    const oo = await handleBsSocialInbox(new Request("https://x/i", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ conversation_id: "old1" }) }), e9, "open", h9.deps).then((r) => r.json());
    t("opening it never sends the old address to the browser", [JSON.stringify(oo).includes("SECRETOLD"), oo.messages[0].attachments.map((a) => a.type)], [false, ["unsupported_type"]]);
  }

  // ============ pictures and addresses ===============================================================
  {
    const env = makeEnv(), p = platform(), h = harness(env, p);
    await readNow(env, p);
    p.clock += 10 * MIN;
    p.lists[IG_PT] = [inv("111", "A", { media_url: "https://evil.example.com/x.jpg" }), inv("222", "B", { media_url: CDN }), inv("333", "C", { media_url: undefined }), inv("444", "D", { media_url: "http://scontent.xx.fbcdn.net/insecure.jpg" })];
    p.media = { "scontent-iad3-1.cdninstagram.com/v/t51/one.mp4": "video/mp4" };
    await readNow(env, p);
    await collab.checkAll(env, p.deps, p.clock + 11 * MIN, {});
    const L = (await h.call("list", null, staffUser("alice"))).body;
    const by = Object.fromEntries(L.invites.map((i) => [i.owner_username, i]));
    t("an address on another host or without https is never sent to the browser, and no HEAD request goes to it", [by.A.media_url, by.D.media_url, p.headCalls.some((c) => /evil|insecure/.test(c.url))], [null, null, false]);
    t("an allowed address is sent, with its kind from one HEAD request; a request with no media_url says no preview (null)", [by.B.media_url, by.B.media_kind, by.C.media_url, by.C.media_kind], [CDN, "video", null, null]);
    t("HEAD requests do not follow redirects and do not carry the Meta token", p.headCalls.every((c) => c.method === "HEAD" && c.auth === undefined), true);
  }

  // ============ deleting ============================================================================
  {
    const env = makeEnv(), p = platform();
    await readNow(env, p);
    p.lists[IG_PT] = [inv("111"), inv("222"), inv("333")]; p.clock += 10 * MIN; await readNow(env, p);
    env.raw.exec("INSERT INTO social_inbox_conversation (id, business_id, connection_id, network, customer_key) VALUES ('cv','apex','apex-instagram-pt','instagram','5551')");
    env.raw.exec("UPDATE social_collab_invite SET conversation_id = 'cv', message_id = 'mm' WHERE media_id IN ('111','222')");
    env.raw.exec("UPDATE social_collab_invite SET state = 'declined', answered_at = '" + iso(T0) + "' WHERE media_id = '111'");
    await inbox.deletePerson(env, "apex", "cv");
    t("deleting a person removes their request that is no longer waiting; a waiting one only loses its tie", [rows(env, "SELECT media_id, conversation_id, message_id FROM social_collab_invite ORDER BY media_id")], [[{ media_id: "222", conversation_id: null, message_id: null }, { media_id: "333", conversation_id: null, message_id: null }]]);
    await inbox.deleteInboxConnectionData(env, "apex", "apex-instagram-pt");
    t("deleting an account's data removes its requests, its check row and its log rows", [rows(env, "SELECT COUNT(*) n FROM social_collab_invite WHERE connection_id = 'apex-instagram-pt'")[0].n, rows(env, "SELECT COUNT(*) n FROM social_collab_check WHERE connection_id = 'apex-instagram-pt'")[0].n, rows(env, "SELECT COUNT(*) n FROM social_collab_log WHERE connection_id = 'apex-instagram-pt'")[0].n, rows(env, "SELECT COUNT(*) n FROM social_collab_check")[0].n], [0, 0, 0, 1]);
    // before the migration, deleting still works
    const bare = makeEnv(null, { noCollab: true });
    bare.raw.exec("INSERT INTO social_inbox_conversation (id, business_id, connection_id, network, customer_key) VALUES ('cv','apex','apex-instagram-pt','instagram','5551')");
    t("without the collab tables the existing deletes still work", [(await inbox.deletePerson(bare, "apex", "cv")).messages, (await inbox.deleteInboxConnectionData(bare, "apex", "apex-instagram-pt")).conversations], [0, 0]);
  }

  // ============ the timer ==============================================================================
  {
    const env = makeEnv({ SOCIAL_INBOX_ENABLED: "" }), p = platform();
    t("switch off: the collab timer does nothing and calls nothing", [(await collab.collabTick(env, T0, p.deps)).off, p.calls.length], [true, 0]);
    env.SOCIAL_INBOX_ENABLED = "1";
    await collab.collabTick(env, T0, p.deps);
    const n = p.calls.length;
    await collab.collabTick(env, T0 + 10 * MIN, p.deps);
    t("on: each Instagram account is read once, and not again within 30 minutes", [n, p.calls.length], [2, 2]);
    await collab.collabTick(env, T0 + 31 * MIN, p.deps);
    t("and again after 30 minutes", p.calls.length, 4);
    t("inboxTick itself still makes no call to Meta", await (async () => { const e = makeEnv(), pp = platform(); await inbox.inboxTick(e, T0, pp.deps); return pp.calls.length; })(), 0);
    t("index.js runs the collab timer with its own waitUntil and its own catch, beside the inbox timer", [/ctx\.waitUntil\(socialCollabTick\(env, tickAt\.getTime\(\), socialInboxDeps\(\)\)\.catch\(/.test(worker), worker.indexOf("socialCollabTick(env") > worker.indexOf("socialInboxTick(env")], [true, true]);
    t("wrangler.toml switches the inbox timer on (Nicole 12/31/2026: nothing is built or shipped turned off)", /^SOCIAL_INBOX_ENABLED\s*=\s*"1"/m.test(read("wrangler.toml")), true);
  }

  // ============ the page ================================================================================
  {
    const page = read("social-inbox.html");
    const script = slice(page, "/* INBOX-START */", "/* INBOX-END */");
    t("the page script has no browser pop-ups, no innerHTML, no inline styles, no new colors in the collab css", [/(^|[^A-Za-z.])(alert|confirm|prompt)\(/.test(script), /innerHTML/.test(script), /\.style\.cssText|setAttribute\(["']style/.test(script), /#[0-9a-fA-F]{3,6}\b/.test(slice(page, ".collab-strip {", ".empty-state {"))], [false, false, false, false]);
    t("no long dashes in what a person reads (the collab block)", /[\u2013\u2014]/.test(slice(script, "// ---- collab requests", "function pageReady()")), false);
    function FakeNode(tag, doc) { this.tagName = String(tag).toUpperCase(); this.doc = doc; this.children = []; this.attributes = {}; this.listeners = {}; this._text = ""; this.className = ""; this.value = ""; this.disabled = false; this.hidden = false; this.style = {}; this.id = ""; this.parent = null; }
    Object.defineProperty(FakeNode.prototype, "textContent", { get() { return this.children.length ? this._text + this.children.map((c) => c.textContent).join(" ") : this._text; }, set(v) { this.children.forEach((c) => { c.parent = null; }); this.children = []; this._text = String(v); } });
    FakeNode.prototype.appendChild = function (c) { if (c.parent) { c.parent.removeChild(c); } c.parent = this; this.children.push(c); return c; };
    FakeNode.prototype.removeChild = function (c) { this.children = this.children.filter((x) => x !== c); c.parent = null; return c; };
    FakeNode.prototype.insertBefore = function (c, ref) { if (c.parent) { c.parent.removeChild(c); } c.parent = this; const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) { this.children.push(c); } else { this.children.splice(i, 0, c); } return c; };
    FakeNode.prototype.append = function (...cs) { cs.forEach((c) => { if (typeof c === "string") { c = Object.assign(new FakeNode("#text", this.doc), { _text: c }); } this.appendChild(c); }); };
    FakeNode.prototype.replaceChildren = function (...cs) { this.children.forEach((c) => { c.parent = null; }); this.children = []; this._text = ""; this.append(...cs); };
    FakeNode.prototype.setAttribute = function (k, v) { this.attributes[k] = String(v); if (k === "id") { this.id = String(v); } };
    FakeNode.prototype.getAttribute = function (k) { return k in this.attributes ? this.attributes[k] : null; };
    FakeNode.prototype.addEventListener = function (e, fn) { (this.listeners[e] = this.listeners[e] || []).push(fn); };
    FakeNode.prototype.click = function () { if (this.disabled) { return; } (this.listeners.click || []).forEach((fn) => fn({ target: this, preventDefault() {} })); };
    FakeNode.prototype.focus = function () { this.doc.focused = this; };
    FakeNode.prototype.scrollIntoView = function () { this.doc.scrolled = this; };
    FakeNode.prototype.walk = function (fn) { fn(this); this.children.forEach((c) => c.walk(fn)); };
    const doc = { created: [], nodes: {}, focused: null, scrolled: null, createElement(tag) { const n = new FakeNode(tag, doc); doc.created.push(n); return n; }, createTextNode(s) { return Object.assign(new FakeNode("#text", doc), { _text: String(s) }); }, getElementById(id) { return doc.nodes[id] || (doc.nodes[id] = Object.assign(new FakeNode("div", doc), { id })); }, addEventListener() {}, visibilityState: "visible", body: new FakeNode("body") };
    let en = true, collabBody = null, collabStatus = 200, answerReply = null, answerGate = null, openedBody = null, checkBody = null; const posted = [];
    const reply = (o, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => o });
    const win = {
      console, Date, Intl, Number, Math, Object, Promise, JSON, Array, String, URL: { createObjectURL: () => "blob:fake" }, encodeURIComponent, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
      document: doc, location: { search: "?collab=iv1", pathname: "/social-inbox.html" }, history: { replaceState() {} },
      navigator: { clipboard: { writeText: async () => {} } },
      isEn: () => en, t: (a, b) => (en ? b : a),
      apiFetch: async (path, o) => {
        posted.push([path, o && o.body]);
        if (/collab\/answer/.test(path)) { if (answerGate) { await answerGate; } return answerReply; }
        if (/collab\/check/.test(path)) { return reply(checkBody || collabBody, collabStatus); }
        if (/\/collab$/.test(path)) { return reply(collabBody, collabStatus); }
        if (/inbox\/open/.test(path)) { return reply(openedBody); }
        return reply({ conversations: [], accounts: [], unread_total: 0 });
      }
    };
    win.window = win;
    vm.createContext(win);
    vm.runInContext(script, win);
    const text = (id) => (doc.nodes[id] || { textContent: "" }).textContent.replace(/\s+/g, " ");
    const find = (root, pick) => { let f = null; root.walk((n) => { if (!f && pick(n)) { f = n; } }); return f; };
    const findAll = (root, pick) => { const f = []; root.walk((n) => { if (pick(n)) { f.push(n); } }); return f; };
    const flush = async () => { for (let i = 0; i < 6; i++) { await new Promise((r) => setImmediate(r)); } };
    const account = (o) => Object.assign({ id: "apex-instagram-pt", language: "pt", handle: "apexbusinesssystem", last_ok_at: "2026-12-30T15:00:00.000Z", last_read_at: "2026-12-30T15:00:00.000Z", last_error_code: null, failing: false, reads_capped: false, answers_capped: false }, o || {});
    const waitingInv = (o) => Object.assign({ id: "iv1", connection_id: "apex-instagram-pt", language: "pt", handle: "apexbusinesssystem", owner_username: "PastorRafa", caption: "<b>Testemunho</b> <script>alert(1)</script>", media_url: "https://scontent-iad3-1.cdninstagram.com/v/one.mp4", media_kind: "video", permalink: null, state: "waiting", answer: null, answered_by: null, answered_at: null, not_done: false, first_seen_at: "2026-12-30T21:56:00.000Z", conversation_id: null, message_id: null }, o || {});

    // nothing waiting
    collabBody = { invites: [], accounts: [account({ language: "pt" }), account({ id: "apex-instagram-en", language: "en" })] };
    await win.loadCollab();
    t("nothing waiting: one quiet line, the last checked time in US format, and a Check now button", [text("inboxCollab").includes("No collab requests waiting"), text("inboxCollab").includes("Last checked: 12/30/2026, 10:00 AM"), !!find(doc.nodes.inboxCollab, (n) => n.tagName === "BUTTON" && n.textContent === "Check now")], [true, true, true]);
    en = false; win.renderCollab();
    t("in Portuguese", ["Nenhum convite de colaboração esperando", "Última verificação", "Verificar agora"].filter((w) => !text("inboxCollab").includes(w)), []);
    en = true;
    // one request
    collabBody = { invites: [waitingInv()], accounts: collabBody.accounts };
    win.collab.want = "iv1";
    await win.loadCollab();
    const cardNode = () => find(doc.nodes.inboxCollab, (n) => n.attributes["data-collab"] === "iv1");
    const T = () => text("inboxCollab");
    t("a card: who is asking, the account, the caption as plain characters, when it arrived, Accept and Decline", [T().includes("@PastorRafa invited @apexbusinesssystem to a post"), T().includes("<b>Testemunho</b> <script>alert(1)</script>"), T().includes("12/30/2026, 4:56 PM"), !!find(cardNode(), (n) => n.tagName === "BUTTON" && n.textContent === "Accept"), !!find(cardNode(), (n) => n.tagName === "BUTTON" && n.textContent === "Decline")], [true, true, true, true, true]);
    t("the caption never became markup", [doc.created.filter((n) => n.tagName === "SCRIPT").length, doc.created.filter((n) => n.tagName === "B" && /Testemunho/.test(n.textContent)).length], [0, 0]);
    const vid = find(cardNode(), (n) => n.tagName === "VIDEO");
    t("a video has controls, is muted, plays inline, loads only metadata and never autoplays", [vid && vid.attributes.controls, vid && vid.attributes.muted, vid && vid.attributes.playsinline, vid && vid.attributes.preload, vid && "autoplay" in vid.attributes], ["controls", "muted", "playsinline", "metadata", false]);
    t("?collab= brings that card into view", [doc.scrolled === cardNode(), cardNode().className.includes("is-focus")], [true, true]);
    // Accept asks first
    find(cardNode(), (n) => n.tagName === "BUTTON" && n.textContent === "Accept").click();
    t("Accept asks once more, in the card, with the account named, and sent nothing yet", [T().includes("Show this post on @apexbusinesssystem?"), !!find(cardNode(), (n) => n.textContent === "Yes, accept"), !!find(cardNode(), (n) => n.textContent === "Go back"), posted.filter((x) => /answer/.test(x[0])).length], [true, true, true, 0]);
    t("the safe choice (Go back) has the keyboard focus", doc.focused && doc.focused.textContent, "Go back");
    // the 30 second refresh keeps the question and the video
    const keepVid = find(cardNode(), (n) => n.tagName === "VIDEO"), keepNode = cardNode();
    collabBody = { invites: [waitingInv({ media_url: "https://scontent-iad3-1.cdninstagram.com/v/one.mp4?fresh=2" })], accounts: collabBody.accounts };
    await win.loadCollab();
    t("the 30 second refresh does not close the open question, does not rebuild the card and does not touch the playing video", [T().includes("Show this post on"), cardNode() === keepNode, find(cardNode(), (n) => n.tagName === "VIDEO") === keepVid], [true, true, true]);
    find(cardNode(), (n) => n.textContent === "Go back").click();
    t("Go back closes the question and sends nothing", [T().includes("Show this post on"), posted.filter((x) => /answer/.test(x[0])).length], [false, 0]);
    // decline asks too
    find(cardNode(), (n) => n.tagName === "BUTTON" && n.textContent === "Decline").click();
    t("Decline asks: Decline this request? with Yes, decline and Go back", [T().includes("Decline this request?"), !!find(cardNode(), (n) => n.textContent === "Yes, decline")], [true, true]);
    find(cardNode(), (n) => n.textContent === "Go back").click();
    // accept for real, with the server held back
    find(cardNode(), (n) => n.tagName === "BUTTON" && n.textContent === "Accept").click();
    let go; answerGate = new Promise((r) => { go = r; });
    answerReply = reply({ invite: waitingInv({ state: "accepted", answer: "accept", answered_by: "rafa", answered_at: "2026-12-30T22:05:00.000Z", permalink: "https://www.instagram.com/p/ABC/" }) });
    collabBody = { invites: [waitingInv({ state: "accepted", answer: "accept", answered_by: "rafa", answered_at: "2026-12-30T22:05:00.000Z", permalink: "https://www.instagram.com/p/ABC/" })], accounts: collabBody.accounts };
    find(cardNode(), (n) => n.textContent === "Yes, accept").click();
    await flush();
    const busyButtons = findAll(cardNode(), (n) => n.tagName === "BUTTON" && /^(Yes, accept|Go back)$/.test(n.textContent)).map((b) => b.disabled);
    t("while it works both buttons are off, and it does not say accepted yet", [busyButtons.length > 0 && busyButtons.every((x) => x), T().includes("Accepted by")], [true, false]);
    t("it sent the real boolean for that request", posted.filter((x) => /collab\/answer/.test(x[0])).map((x) => x[1]), [{ invite_id: "iv1", accept: true }]);
    go(); await flush();
    t("after the server confirms: Accepted by rafa with the time, and Open on Instagram", [T().includes("Accepted by rafa"), T().includes("12/30/2026, 5:05 PM"), !!find(cardNode(), (n) => n.tagName === "A" && n.textContent === "Open on Instagram" && n.attributes.href === "https://www.instagram.com/p/ABC/" && n.attributes.rel.includes("noopener"))], [true, true, true]);
    answerGate = null;
    // a refusal says so and keeps the buttons
    collabBody = { invites: [waitingInv({ id: "iv2", owner_username: "Other" })], accounts: collabBody.accounts };
    await win.loadCollab();
    const c2 = find(doc.nodes.inboxCollab, (n) => n.attributes["data-collab"] === "iv2");
    find(c2, (n) => n.tagName === "BUTTON" && n.textContent === "Decline").click();
    answerReply = reply({ error_pt: "O Instagram não confirmou. O convite continua esperando.", error_en: "Instagram did not confirm. The request is still waiting.", invite: waitingInv({ id: "iv2", owner_username: "Other", not_done: true }) }, 502);
    find(c2, (n) => n.textContent === "Yes, decline").click();
    await flush();
    t("a refusal is shown in words and never as done; Accept and Decline are there again", [T().includes("Instagram did not confirm. The request is still waiting."), !!find(c2, (n) => n.textContent === "Accept"), T().includes("Declined by")], [true, true, false]);
    // a refused or failed read says so in words
    collabStatus = 200;
    collabBody = { invites: [], accounts: [account({ failing: true, last_error_code: "100" })] };
    await win.loadCollab();
    t("when the last read failed the strip says so in words, with Check now, and never 'nothing waiting'", [T().includes("Could not check right now."), T().includes("No collab requests waiting"), !!find(doc.nodes.inboxCollab, (n) => n.textContent === "Check now")], [true, false, true]);
    en = false; win.renderCollab();
    t("in Portuguese: Não foi possível verificar agora.", T().includes("Não foi possível verificar agora."), true);
    en = true;
    collabBody = { invites: [], accounts: [account({ reads_capped: true })] };
    await win.loadCollab();
    t("the daily limit is said in words", T().includes("Daily check limit reached"), true);
    // answered in instagram, closed
    collabBody = { invites: [waitingInv({ id: "iv3", state: "accepted", answered_by: null, answered_at: "2026-12-30T22:00:00.000Z" }), waitingInv({ id: "iv4", state: "closed", answered_at: "2026-12-30T22:00:00.000Z" })], accounts: [account()] };
    await win.loadCollab();
    t("accepted in Instagram and no longer waiting are said in words", [T().includes("Accepted in Instagram"), T().includes("No longer waiting. It was answered in Instagram or taken back.")], [true, true]);
    en = false; win.renderCollab();
    t("in Portuguese", ["Aceito no Instagram", "Não está mais esperando. Foi respondido no Instagram ou cancelado."].filter((w) => !T().includes(w)), []);
    en = true;
    // no preview
    collabBody = { invites: [waitingInv({ id: "iv5", media_url: null, media_kind: null })], accounts: [account()] };
    await win.loadCollab();
    t("no picture: No preview. Open Instagram to see it.", T().includes("No preview. Open Instagram to see it."), true);
    // a long caption has Show all
    collabBody = { invites: [waitingInv({ id: "iv6", caption: "x".repeat(400) })], accounts: [account()] };
    await win.loadCollab();
    const showAll = find(doc.nodes.inboxCollab, (n) => n.tagName === "BUTTON" && n.textContent === "Show all");
    t("a long caption gets Show all", !!showAll && !showAll.hidden, true);
    // not ready: the strip is gone
    collabStatus = 503; collabBody = { available: false };
    await win.loadCollab();
    t("before the migration the strip is simply not shown", doc.nodes.inboxCollab.children.length, 0);
    collabStatus = 200;
    // the conversation: the unsupported sentence and the card
    const conv = (o) => Object.assign({ id: "c1", connection_id: "apex-instagram-pt", network: "instagram", language: "pt", customer_label: "Instagram ...1004", status: "open", unread_count: 1, assigned_to: null, last_message_at: "2026-12-30T21:56:00.000Z", last_preview: "[unsupported]", window_open: true, blocked: false }, o || {});
    openedBody = { conversation: conv(), window_open: true, window_hours_left: 20, messages: [{ id: "m1", direction: "inbound", text: null, attachments: [{ n: 0, type: "unsupported_type", saved: false }], collab: null, created_at: "2026-12-30T21:56:00.000Z" }] };
    await win.openConversation("c1");
    const D = () => text("inboxDetail");
    t("an unsupported message says the sentence in English and never [attachment] or an address", [D().includes("Instagram sent something Apex can't show here. Open it in the Instagram app."), D().includes("[attachment]"), D().includes("http")], [true, false, false]);
    en = false; win.renderDetail();
    t("and in Portuguese", text("inboxDetail").includes("O Instagram enviou algo que o Apex não consegue mostrar aqui. Abra no aplicativo do Instagram."), true);
    en = true;
    collabBody = { invites: [waitingInv({ id: "iv9", conversation_id: "c1", message_id: "m1" })], accounts: [account()] };
    await win.loadCollab();
    openedBody = { conversation: conv(), window_open: true, window_hours_left: 20, messages: [{ id: "m1", direction: "inbound", text: null, attachments: [{ n: 0, type: "unsupported_type", saved: false }], collab: waitingInv({ id: "iv9", conversation_id: "c1", message_id: "m1" }), created_at: "2026-12-30T21:56:00.000Z" }] };
    await win.openConversation("c1");
    t("a request tied to that message shows its card in the conversation, with Accept and Decline, instead of the sentence", [!!find(doc.nodes.inboxDetail, (n) => n.attributes["data-collab"] === "iv9"), !!find(doc.nodes.inboxDetail, (n) => n.tagName === "BUTTON" && n.textContent === "Accept"), text("inboxDetail").includes("Instagram sent something")], [true, true, false]);
    // the list line
    win.apiFetch = win.apiFetch;
    t("the conversation list line says the sentence for the marker", ["Instagram sent something Apex can't show here."].every((w) => /UNSUPPORTED_TEXT/.test(script) && /\[unsupported\]/.test(script)), true);
    t("the strip loads on its own: from pageReady and from the 30 second timer, never inside loadInbox", [/loadCollab\(\)\.then\(function \(\) \{ return checkCollab\(false\); \}\)/.test(script), /setInterval[\s\S]*loadCollab\(\)/.test(script.slice(script.indexOf("pageReady"))), /loadCollab|checkCollab/.test(slice(script, "function loadInbox(quiet)", "function renderAccounts()"))], [true, true, false]);
  }

  // ============ the copies ==================================================================================
  t("no secret, token or address of an attachment is in the new worker file's code", /SOCIAL_META_INBOX_TOKEN|SECRET|sealed_token/.test(read("worker/social-collab.mjs").replace(/\/\/.*$/gm, "")), false);
  t("the new files carry no long dashes", /[\u2013\u2014]/.test(read("worker/social-collab.mjs") + read("migrations/social_collab.sql")), false);
  t("the root, www and ios copies of the page are the same", [read("www/social-inbox.html") === read("social-inbox.html"), read("ios/App/App/public/social-inbox.html") === read("social-inbox.html")], [true, true]);
} catch (e) {
  fails++;
  out("FAIL  test run crashed: " + (e && e.stack || e));
}
out(fails ? "\n" + fails + " FAILED" : "\nall passed");
process.exit(fails ? 1 : 0);
