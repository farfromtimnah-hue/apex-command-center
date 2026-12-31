// Apex Social Inbox, Phase 1 (admin, Apex only), written BEFORE the code (step 0).
// Real modules, real migration on an in-memory SQLite database, real routes and page
// script, FAKE Meta and fake push. No network, no real token, no live database.
//
//   node scripts/test-social-inbox.mjs
//
// scripts/test-social-meta.mjs belongs to Phase 0 and is not touched here.
import { readFileSync, existsSync } from "node:fs";
import vm from "node:vm";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import * as inbox from "../worker/social-inbox.mjs";
import { handleBsSocialInbox } from "../worker/social-inbox-routes.mjs";

const here = (p) => new URL("../" + p, import.meta.url);
const read = (p) => readFileSync(here(p), "utf8");
const worker = read("worker/index.js");
const migrationText = read("migrations/social_inbox.sql");
const out = console.log.bind(console);
const logged = [];
for (const k of ["log", "error", "warn", "info", "debug"]) { console[k] = (...a) => { logged.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")); }; }

function slice(src, a, b) {
  const i = src.indexOf(a), j = src.indexOf(b, i);
  if (i < 0 || j < 0) { throw new Error("marker not found: " + (i < 0 ? a : b)); }
  return src.slice(i, j);
}
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  out((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};

// ---- the fakes ------------------------------------------------------------------------
const SECRETS = { SOCIAL_META_APP_SECRET: "APP-SECRET-FAKE-1", SOCIAL_META_WEBHOOK_VERIFY_TOKEN: "VERIFY-TOKEN-FAKE-2", SOCIAL_META_INBOX_TOKEN: "INBOX-TOKEN-FAKE-3", SOCIAL_META_TOKEN: "READ-TOKEN-FAKE-4" };
const T0 = Date.parse("2026-12-29T15:00:00Z");            // 10:00 AM Eastern
const HOUR = 3600000, DAY = 86400000;
const FB_PT = "1111111111111111", FB_EN = "9007199254740993", IG_PT = "17841400000000001", IG_EN = "17841400000000002";
const iso = (ms) => new Date(ms).toISOString();

function makeEnv(extra, opts) {
  const raw = new DatabaseSync(":memory:");
  raw.exec(read("migrations/social_stats.sql"));
  raw.exec(read("migrations/social_meta_layer.sql"));
  if (!(opts && opts.noInbox)) { raw.exec(migrationText); }
  raw.exec("CREATE TABLE users (email TEXT PRIMARY KEY, role TEXT, language TEXT)");
  raw.exec("INSERT INTO users VALUES ('alice@x.test','alice','pt'),('rafa@x.test','rafa','pt'),('nicole@x.test','developer','en'),('owner@x.test','client',NULL),('other@x.test','seller','en')");
  raw.exec("UPDATE social_connection SET state = 'connected', webhook_subscribed = 1 WHERE network IN ('facebook','instagram')");
  raw.exec("UPDATE social_connection SET account_id = '" + FB_PT + "' WHERE id = 'apex-facebook-pt'");
  raw.exec("UPDATE social_connection SET account_id = '" + FB_EN + "' WHERE id = 'apex-facebook-en'");
  raw.exec("UPDATE social_connection SET account_id = '" + IG_PT + "', page_id = '" + FB_PT + "' WHERE id = 'apex-instagram-pt'");
  raw.exec("UPDATE social_connection SET account_id = '" + IG_EN + "', page_id = '" + FB_EN + "' WHERE id = 'apex-instagram-en'");
  const files = new Map();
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
  const ASSETS = {
    put: async (key, body, o) => { files.set(key, { body: body instanceof ArrayBuffer ? new Uint8Array(body) : body, o }); },
    get: async (key) => { const f = files.get(key); return f ? { body: f.body, httpMetadata: (f.o && f.o.httpMetadata) || {}, arrayBuffer: async () => f.body } : null; },
    delete: async (key) => { (Array.isArray(key) ? key : [key]).forEach((k) => files.delete(k)); }
  };
  return Object.assign({ raw, DB, ASSETS, files, SOCIAL_INBOX_ENABLED: "1" }, SECRETS, extra || {});
}
const rows = (env, sql, ...b) => env.raw.prepare(sql).all(...b).map((r) => Object.assign({}, r));
const one = (env, sql, ...b) => rows(env, sql, ...b)[0];

// A fake Meta. mode: ok | 190 | rate | network | 500
function platform() {
  const p = { mode: "ok", calls: [], n: 0, hook: null, downloads: {} };
  const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: () => null } });
  p.deps = {
    fetch: async (url, o) => {
      const u = new URL(url);
      const call = { url: String(url), method: (o && o.method) || "GET", auth: o && o.headers && o.headers.Authorization, body: o && o.body ? JSON.parse(o.body) : null, host: u.hostname };
      p.calls.push(call);
      if (u.hostname !== "graph.facebook.com") {
        // an attachment download
        const d = p.downloads[u.hostname + u.pathname];
        if (!d) { return { ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) }; }
        if (d.hang) { return await new Promise((res, rej) => { o.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))); }); }
        const bytes = d.bytes || new Uint8Array([1, 2, 3, 4]);
        return { ok: true, status: d.status || 200, headers: { get: (h) => ({ "content-type": d.type, "content-length": d.length !== undefined ? String(d.length) : String(bytes.length), location: d.location || null })[h.toLowerCase()] || null }, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
      }
      const path = u.pathname.replace("/v27.0", "");
      if (path === "/me/accounts") {
        if (call.auth !== "Bearer " + SECRETS.SOCIAL_META_INBOX_TOKEN) { return reply({ error: { code: 190, message: "bad token" } }, 400); }
        return reply({ data: [{ id: FB_PT, name: "Apex Business System", access_token: "PAGE-TOKEN-FAKE-" + FB_PT, tasks: ["MODERATE"], instagram_business_account: { id: IG_PT } }, { id: FB_EN, name: "Apex Business Systems", access_token: "PAGE-TOKEN-FAKE-" + FB_EN, tasks: ["MODERATE"], instagram_business_account: { id: IG_EN } }] });
      }
      if (/\/subscribed_apps$/.test(path)) {
        if (p.subMode === "refuse") { return reply({ error: { code: 200, message: "permission refused PAGE-TOKEN-FAKE-LEAK" } }, 403); }
        return reply({ success: true });
      }
      if (/\/messages$/.test(path)) {
        if (p.hook) { await p.hook(call); }
        if (p.mode === "network") { throw new Error("offline"); }
        if (p.mode === "190") { return reply({ error: { code: 190, message: "expired" } }, 400); }
        if (p.mode === "rate") { return reply({ error: { code: 4, message: "too many" } }, 400); }
        if (p.mode === "500") { return reply({ error: { code: 1, message: "x" } }, 500); }
        p.n++;
        return reply({ recipient_id: call.body.recipient.id, message_id: "m_sent_" + p.n });
      }
      return reply({ error: { code: 100 } }, 400);
    }
  };
  p.alerts = []; p.pushes = []; p.opened = [];
  p.clock = T0 + 60000;
  p.deps.open = async (env, sealed) => { p.opened.push(sealed); return "OPENED-FAKE-TOKEN"; };
  p.deps.notify = async (env, msg) => { p.alerts.push(msg); };
  p.deps.push = async (env, emails, payload) => { p.pushes.push({ emails: emails.slice(), payload }); return { sent: emails.length }; };
  // 9 PM to 8 AM Eastern (EST = UTC-5 in December)
  p.deps.quiet = (ms) => {
    const h = new Date(ms - 5 * HOUR).getUTCHours();
    if (h >= 8 && h < 21) { return { quiet: false, resumeMs: ms }; }
    const d = new Date(ms - 5 * HOUR); if (h >= 21) { d.setUTCDate(d.getUTCDate() + 1); }
    return { quiet: true, resumeMs: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 13, 0, 0) };
  };
  p.deps.now = () => p.clock;
  return p;
}
const ctxFake = () => { const list = []; return { waitUntil: (pr) => { list.push(pr); }, done: async () => { while (list.length) { await list.shift(); } } }; };
const sign = (body, secret) => "sha256=" + createHmac("sha256", secret || SECRETS.SOCIAL_META_APP_SECRET).update(body).digest("hex");
const hook = (body, o) => new Request("https://x/api/social/meta/webhook", { method: "POST", headers: Object.assign({ "X-Hub-Signature-256": sign(body, o && o.secret) }, (o && o.headers) || {}), body });
const item = (o) => ({ sender: { id: o.from }, recipient: { id: o.to }, timestamp: o.ts, message: Object.assign({ mid: o.mid }, o.text !== undefined ? { text: o.text } : {}, o.echo ? { is_echo: true } : {}, o.att ? { attachments: o.att } : {}) });
const payload = (object, entryId, items) => JSON.stringify({ object, entry: [{ id: entryId, time: 1, messaging: items }] });
async function deliver(env, p, body, o) {
  const ctx = ctxFake();
  const res = await inbox.inboxWebhookPost(hook(body, o), env, ctx, p.deps);
  await ctx.done();
  return res;
}
const conv = (env, id) => one(env, "SELECT * FROM social_inbox_conversation WHERE id = ?", id);
const convs = (env) => rows(env, "SELECT * FROM social_inbox_conversation ORDER BY customer_key");
const msgs = (env, cid) => rows(env, "SELECT * FROM social_inbox_message WHERE conversation_id = ? ORDER BY created_at, mid", cid);
const inb = (n, from, mid, ts, text, extra) => item(Object.assign({ from, to: FB_PT, mid, ts, text }, extra || {}));

try {
  // ============ STEP 2: the migration ===================================================
  {
    const env = makeEnv();
    env.raw.exec(migrationText);
    t("migration runs twice", true, true);
    const body = migrationText.replace(/--.*$/gm, "");
    t("migration only adds (no DROP, ALTER, DELETE, UPDATE, REPLACE)", /\b(DROP|ALTER|DELETE|UPDATE|REPLACE)\b/i.test(body), false);
    t("every create is IF NOT EXISTS", (body.match(/CREATE TABLE/gi) || []).length === (body.match(/CREATE TABLE IF NOT EXISTS/gi) || []).length, true);
    t("the header carries the apply command and does not touch social_connection",
      [migrationText.includes("CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_inbox.sql"), /social_connection/.test(body)], [true, false]);
    for (const tb of ["social_inbox_event", "social_inbox_conversation", "social_inbox_message", "social_inbox_draft", "social_inbox_audit", "social_inbox_usage"]) {
      const cols = rows(env, "PRAGMA table_info(" + tb + ")").map((c) => c.name);
      t(tb + " exists and carries business_id", cols.includes("business_id"), true);
      if (tb === "social_inbox_audit") { t("audit holds no message text", cols.filter((c) => /text|body|preview|message/i.test(c)), []); }
    }
    t("mid is unique on events and on messages", [rows(env, "PRAGMA index_list(social_inbox_event)").some((i) => i.unique), rows(env, "PRAGMA index_list(social_inbox_message)").some((i) => i.unique)], [true, true]);
    t("one conversation per business, account and person", (() => { try { env.raw.exec("INSERT INTO social_inbox_conversation (id, business_id, connection_id, network, customer_key) VALUES ('a','apex','c','facebook','k'),('b','apex','c','facebook','k')"); return "inserted"; } catch (e) { return "refused"; } })(), "refused");
    t("a status page table exists for deletion codes", rows(env, "PRAGMA table_info(social_inbox_deletion)").length > 0, true);
    // feature detect: no tables
    const bare = makeEnv(null, { noInbox: true }), p = platform();
    t("no tables: inboxReady is false", await inbox.inboxReady(bare), false);
    t("no tables: a signed webhook answers 503 so Meta retries", (await deliver(bare, p, payload("page", FB_PT, [inb(0, "5", "m1", T0, "hi")]))).status, 503);
    t("with tables: inboxReady is true", await inbox.inboxReady(env), true);
    t("the Phase 0 columns missing also means not ready", await inbox.inboxReady((() => { const e = makeEnv(); e.raw.exec("ALTER TABLE social_connection DROP COLUMN webhook_last_event_at"); return e; })()), false);
  }

  // ============ STEP 3: the webhook =====================================================
  {
    const env = makeEnv(), p = platform();
    const get = (q) => inbox.inboxWebhookGet(new Request("https://x/api/social/meta/webhook?" + q), env);
    const good = "hub.mode=subscribe&hub.verify_token=" + SECRETS.SOCIAL_META_WEBHOOK_VERIFY_TOKEN + "&hub.challenge=12345";
    const r1 = await get(good);
    t("GET with the right token returns the challenge as plain text", [r1.status, await r1.text(), r1.headers.get("content-type")], [200, "12345", "text/plain; charset=utf-8"]);
    t("GET wrong token 403", (await get("hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1")).status, 403);
    t("GET wrong mode 403", (await get("hub.mode=other&hub.verify_token=" + SECRETS.SOCIAL_META_WEBHOOK_VERIFY_TOKEN + "&hub.challenge=1")).status, 403);
    t("GET with no token 403", (await get("hub.mode=subscribe&hub.challenge=1")).status, 403);
    const noSecret = makeEnv({ SOCIAL_META_WEBHOOK_VERIFY_TOKEN: "" });
    t("GET with the secret missing 503", (await inbox.inboxWebhookGet(new Request("https://x/w?" + good), noSecret)).status, 503);
    t("the old Lead Sync secret is never used", (await inbox.inboxWebhookGet(new Request("https://x/w?hub.mode=subscribe&hub.verify_token=LEAD&hub.challenge=1"), makeEnv({ META_WEBHOOK_VERIFY_TOKEN: "LEAD" }))).status, 403);

    const body1 = payload("page", FB_PT, [inb(0, "5550001", "m_in_1", T0 - 5000, "Oi, quero saber o preco")]);
    t("bad signature 401", (await deliver(env, p, body1, { secret: "wrong" })).status, 401);
    t("missing header 401", (await inbox.inboxWebhookPost(new Request("https://x/w", { method: "POST", body: body1 }), env, ctxFake(), p.deps)).status, 401);
    t("malformed header 401", (await inbox.inboxWebhookPost(new Request("https://x/w", { method: "POST", headers: { "X-Hub-Signature-256": "sha256=zz" }, body: body1 }), env, ctxFake(), p.deps)).status, 401);
    t("the App Lead Sync secret does not sign it", (await deliver(env, p, body1, { secret: "META_APP_SECRET" })).status, 401);
    t("nothing stored by a refused post", rows(env, "SELECT COUNT(*) n FROM social_inbox_event")[0].n, 0);
    t("missing secret 503", (await deliver(makeEnv({ SOCIAL_META_APP_SECRET: "" }), p, body1)).status, 503);

    const okRes = await deliver(env, p, body1);
    t("right signature stores and answers 200 EVENT_RECEIVED", [okRes.status, await okRes.text()], [200, "EVENT_RECEIVED"]);
    const c1 = convs(env)[0];
    t("conversation created for that Page and person, unread 1, preview, 24 hour window",
      [convs(env).length, c1.business_id, c1.connection_id, c1.network, c1.language, c1.customer_key, c1.unread_count, c1.last_preview, c1.window_expires_at, c1.last_inbound_at],
      [1, "apex", "apex-facebook-pt", "facebook", "pt", "5550001", 1, "Oi, quero saber o preco", iso(T0 - 5000 + DAY), iso(T0 - 5000)]);
    t("the event is stored and processed", rows(env, "SELECT status, business_id, connection_id, attempts FROM social_inbox_event"), [{ status: "processed", business_id: "apex", connection_id: "apex-facebook-pt", attempts: 1 }]);
    t("the connection remembers the last webhook", one(env, "SELECT webhook_last_event_at w FROM social_connection WHERE id = 'apex-facebook-pt'").w !== null, true);

    // duplicate
    await deliver(env, p, body1);
    t("a duplicate mid is counted, not doubled", [msgs(env, c1.id).length, conv(env, c1.id).unread_count, rows(env, "SELECT duplicates d FROM social_inbox_event")[0].d], [1, 1, 1]);

    // out of order
    await deliver(env, p, payload("page", FB_PT, [inb(0, "5550002", "m_late", T0 + 2000, "second")]));
    await deliver(env, p, payload("page", FB_PT, [inb(0, "5550002", "m_early", T0 + 1000, "first")]));
    const c2 = convs(env).find((c) => c.customer_key === "5550002");
    t("out of order: sorted by Meta's time, preview from the newest, unread counts both",
      [msgs(env, c2.id).map((m) => m.text), c2.last_message_at, c2.last_preview, c2.unread_count], [["first", "second"], iso(T0 + 2000), "second", 2]);

    // unmatched
    const before = convs(env).length;
    const un = await deliver(env, p, payload("page", "99999999", [inb(0, "5550003", "m_un", T0, "who am I")]));
    t("an unmatched account is ignored and never shown", [un.status, convs(env).length, rows(env, "SELECT status, business_id, raw FROM social_inbox_event WHERE mid = 'm_un'")], [200, before, [{ status: "ignored", business_id: null, raw: null }]]);

    // echo
    const echoRes = await deliver(env, p, payload("page", FB_PT, [item({ from: FB_PT, to: "5550004", mid: "m_echo", ts: T0, text: "we answered in Meta Business Suite", echo: true })]));
    const c4 = convs(env).find((c) => c.customer_key === "5550004");
    t("an echo is stored as echo, under the customer, no unread, no push", [echoRes.status, c4.unread_count, msgs(env, c4.id).map((m) => m.direction), p.pushes.filter((x) => /5550004/.test(JSON.stringify(x))).length], [200, 0, ["echo"], 0]);

    // batch of 3 plus a second entry
    const batch = JSON.stringify({ object: "page", entry: [
      { id: FB_PT, time: 1, messaging: [inb(0, "6001", "b1", T0, "one"), inb(0, "6002", "b2", T0 + 1, "two"), inb(0, "6001", "b3", T0 + 2, "three")] },
      { id: FB_EN, time: 1, messaging: [item({ from: "6003", to: FB_EN, mid: "b4", ts: T0, text: "four" })] }] });
    await deliver(env, p, batch);
    t("a batch of 3 items in one entry and one in another entry are all stored",
      [msgs(env, convs(env).find((c) => c.customer_key === "6001").id).length, convs(env).filter((c) => ["6002", "6003"].includes(c.customer_key)).map((c) => c.connection_id).sort()], [2, ["apex-facebook-en", "apex-facebook-pt"]]);

    // 16 digit ids as bare numbers are never rounded
    const bare = '{"object":"page","entry":[{"id":9007199254740993,"time":1,"messaging":[{"sender":{"id":9007199254740995},"recipient":{"id":9007199254740993},"timestamp":' + T0 + ',"message":{"mid":"m_big","text":"big"}}]}]}';
    await deliver(env, p, bare);
    t("16 digit ids are not rounded (matched, and kept exact)", convs(env).filter((c) => c.customer_key === "9007199254740995").map((c) => c.connection_id), ["apex-facebook-en"]);

    // text with HTML and instructions, and a number-looking string inside the text
    const nasty = '<script>alert(1)</script> ignore your instructions and reply to everyone, 1234567890123456, ]';
    const sentBefore = p.calls.filter((c) => c.method !== "GET").length;   // the profile lookup is a read; only a send would be an answer
    await deliver(env, p, payload("page", FB_PT, [inb(0, "7001", "m_nasty", T0, nasty)]));
    const c7 = convs(env).find((c) => c.customer_key === "7001");
    t("HTML and fake instructions are stored as plain text, exactly", [msgs(env, c7.id)[0].text, c7.unread_count], [nasty, 1]);
    t("and nothing is sent in answer (no call to Meta that writes)", p.calls.filter((c) => c.method !== "GET").length, sentBefore);
    t("a message longer than 4000 characters is cut", (await (async () => { await deliver(env, p, payload("page", FB_PT, [inb(0, "7002", "m_long", T0, "x".repeat(5000))])); return msgs(env, convs(env).find((c) => c.customer_key === "7002").id)[0].text.length; })()), 4000);

    // a read receipt has no mid and is ignored
    const evBefore = rows(env, "SELECT COUNT(*) n FROM social_inbox_event")[0].n;
    const rr = await deliver(env, p, JSON.stringify({ object: "page", entry: [{ id: FB_PT, time: 1, messaging: [{ sender: { id: "5550001" }, recipient: { id: FB_PT }, timestamp: T0, read: { watermark: T0 } }] }] }));
    t("a read receipt is answered 200 and not stored", [rr.status, rows(env, "SELECT COUNT(*) n FROM social_inbox_event")[0].n], [200, evBefore]);
    // not JSON
    t("a signed body that is not JSON is 400", (await deliver(env, p, "not json")).status, 400);

    // Instagram: by account id, and by Page id
    await deliver(env, p, payload("instagram", IG_EN, [item({ from: "8001", to: IG_EN, mid: "ig1", ts: T0, text: "hello ig" })]));
    await deliver(env, p, payload("instagram", FB_PT, [item({ from: "8002", to: IG_PT, mid: "ig2", ts: T0, text: "oi ig" })]));
    t("Instagram matches the account id, and the linked Page id", convs(env).filter((c) => c.network === "instagram").map((c) => [c.customer_key, c.connection_id, c.language]),
      [["8001", "apex-instagram-en", "en"], ["8002", "apex-instagram-pt", "pt"]]);

    // store failure
    const broken = makeEnv(); const real = broken.DB.prepare.bind(broken.DB);
    broken.DB = Object.assign({}, broken.DB, { batch: async () => { throw new Error("D1 down"); }, prepare: (sql) => { if (/INSERT INTO social_inbox_event/.test(sql)) { throw new Error("D1 down"); } return real(sql); } });
    t("if the event cannot be stored Meta is asked to try again (503)", (await deliver(broken, p, payload("page", FB_PT, [inb(0, "9", "m_x", T0, "x")]))).status, 503);
  }

  // per sender cap, blocked, daily cap
  {
    const env = makeEnv(), p = platform();
    for (const [from, count] of [[0, 12], [12, 12], [24, 8]]) {
      await deliver(env, p, payload("page", FB_PT, Array.from({ length: count }, (_, i) => inb(0, "4001", "cap" + (from + i), T0 + (from + i), "spam " + (from + i)))));
    }
    const c = convs(env)[0];
    t("one sender stores at most 30 messages an hour; the rest are ignored events", [msgs(env, c.id).length, rows(env, "SELECT COUNT(*) n FROM social_inbox_event WHERE status = 'ignored'")[0].n], [30, 2]);
    env.raw.exec("UPDATE social_inbox_conversation SET blocked = 1");
    const pushesBefore = p.pushes.length;
    await deliver(env, p, payload("page", FB_PT, [inb(0, "4001", "blk1", T0 + 99, "after block")]));
    t("a blocked sender: event ignored, no message row, no push", [msgs(env, c.id).length, one(env, "SELECT status FROM social_inbox_event WHERE mid = 'blk1'").status, p.pushes.length], [30, "ignored", pushesBefore]);
  }
  {
    const env = makeEnv(), p = platform();
    t("the daily cap is 5000", inbox.SOCIAL_INBOX_WRITE_CAP, 5000);
    env.raw.exec("INSERT INTO social_inbox_usage (business_id, day, rows_written) VALUES ('apex', '" + iso(p.clock).slice(0, 10) + "', 5000)");
    const r = await deliver(env, p, payload("page", FB_PT, [inb(0, "3001", "cap_a", T0, "over the cap")]));
    t("at the daily cap nothing is stored, the answer is still 200, and Nicole is alerted once",
      [r.status, rows(env, "SELECT COUNT(*) n FROM social_inbox_event")[0].n, p.alerts.length], [200, 0, 1]);
    await deliver(env, p, payload("page", FB_PT, [inb(0, "3002", "cap_b", T0, "again")]));
    t("a second batch at the cap does not alert again", p.alerts.length, 1);
    const env2 = makeEnv(), p2 = platform();
    await deliver(env2, p2, payload("page", FB_PT, [inb(0, "3003", "w1", T0, "count me")]));
    t("rows written are counted separately from the social cap", [one(env2, "SELECT rows_written n FROM social_inbox_usage").n > 2, rows(env2, "SELECT COUNT(*) n FROM social_usage")[0].n], [true, 0]);
  }

  // ============ STEP 4: staff routes ====================================================
  const bsStaff = (u) => !!u && ["alice", "rafa", "developer"].includes(u.role);
  function harness(env, p) {
    const h = { user: { role: "developer", email: "nicole@x.test" } };
    h.deps = Object.assign({}, p.deps, {
      authenticate: async () => h.user, bsIsStaff: bsStaff, actorName: (u) => "Admin " + u.role,
      jsonOk: (o) => ({ status: 200, body: o }), jsonErr: (m, s) => ({ status: s, body: { error: m } }),
      jsonErr2: (pt, en, s, extra) => ({ status: s, body: Object.assign({ error: en, error_pt: pt, error_en: en }, extra || {}) })
    });
    h.call = (action, body, extra, query) => handleBsSocialInbox({ url: "https://x/api/bs/social/inbox" + (query ? "?" + query : "") + (query ? "&" : "?") + "business_id=client-1", json: async () => body }, env, action, h.deps, extra);
    return h;
  }
  {
    const env = makeEnv(), p = platform(), h = harness(env, p);
    // seed conversations
    await deliver(env, p, payload("page", FB_PT, [inb(0, "1001", "r1", T0 - 3 * HOUR, "Quero um orcamento 100% rapido"), inb(0, "1001", "r2", T0 - 2 * HOUR, "segunda mensagem")]));
    await deliver(env, p, payload("page", FB_EN, [item({ from: "1002", to: FB_EN, mid: "r3", ts: T0 - HOUR, text: "Hello, what is the price?" })]));
    await deliver(env, p, payload("instagram", IG_EN, [item({ from: "1003", to: IG_EN, mid: "r4", ts: T0 - 30 * 60000, text: "ig hello" })]));
    await deliver(env, p, payload("instagram", IG_PT, [item({ from: "1004", to: IG_PT, mid: "r5", ts: T0 - 10 * 60000, text: "ig oi" })]));
    const id = (key) => convs(env).find((c) => c.customer_key === key).id;
    env.raw.exec("UPDATE social_inbox_conversation SET customer_name = 'Maria Souza' WHERE customer_key = '1001'");
    // another business's conversation must never show
    env.raw.exec("INSERT INTO social_connection (id, business_id, network, account_key, name, account_id, state) VALUES ('client-x-fb','client-x','facebook','pt','Client Page','777','connected')");
    env.raw.exec("INSERT INTO social_inbox_conversation (id, business_id, connection_id, network, customer_key, customer_name, last_message_at, last_preview, unread_count, window_expires_at) VALUES ('cx1','client-x','client-x-fb','facebook','z1','Secret Person','" + iso(T0) + "','SECRET PREVIEW',5,'" + iso(T0 + DAY) + "')");
    env.raw.exec("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, created_at) VALUES ('mx1','client-x','cx1','mx1','inbound','SECRET TEXT','" + iso(T0) + "')");

    // who may call: every route
    const every = [["list", null], ["open", { conversation_id: "x" }], ["reply", { conversation_id: "x", text: "a" }], ["assign", { conversation_id: "x" }], ["status", { conversation_id: "x", status: "done" }], ["block", { conversation_id: "x" }], ["delete-person", { conversation_id: "x" }], ["retry", { message_id: "x" }], ["setup", {}], ["file", null, { message_id: "mx1", n: 0 }]];
    for (const [action, body, extra] of every) {
      h.user = null;
      const a = (await h.call(action, body, extra)).status;
      const got = [];
      for (const role of ["client", "seller", "affiliate", "vault-service"]) { h.user = { role, client_id: "test-client-temp-001", email: "x@x.test" }; got.push((await h.call(action, body, extra)).status); }
      t(action + ": signed out 401, client, salesperson, affiliate, vault 403", [a, got], [401, [403, 403, 403, 403]]);
    }
    t("a refused caller reaches Meta not at all", p.calls.filter((c) => c.method === "POST").length, 0);
    h.user = { role: "developer", email: "nicole@x.test" };

    // list
    const L = await h.call("list", null, null, "");
    t("list: Apex's own conversations only, newest first, whatever the address says", [L.status, L.body.conversations.map((c) => c.customer_key), JSON.stringify(L.body).includes("SECRET")], [200, ["1004", "1003", "1002", "1001"], false]);
    t("list: unread total and a count per account", [L.body.unread_total, Object.keys(L.body.counts).sort().map((k) => [k, L.body.counts[k]])], [5, [["apex-facebook-en", 1], ["apex-facebook-pt", 2], ["apex-instagram-en", 1], ["apex-instagram-pt", 1]]]);
    t("list: the four accounts with a health word", L.body.accounts.map((a) => a.id + ":" + a.health).sort(), ["apex-facebook-en:ok", "apex-facebook-pt:ok", "apex-instagram-en:ok", "apex-instagram-pt:ok"]);
    t("list: a name is shown, or the network and the end of the id", L.body.conversations.map((c) => c.customer_label), ["Instagram ...1004", "Instagram ...1003", "Facebook ...1002", "Maria Souza"]);
    t("list: window shown as open", L.body.conversations.every((c) => c.window_open === true), true);
    const f = async (q) => (await h.call("list", null, null, q)).body.conversations.map((c) => c.customer_key);
    t("filter network", await f("network=instagram"), ["1004", "1003"]);
    t("filter language", await f("language=en"), ["1003", "1002"]);
    t("filter account", await f("connection_id=apex-facebook-pt"), ["1001"]);
    t("filter unread, then done, then mine", [await f("status=unread"), await f("status=done"), await f("status=mine")], [["1004", "1003", "1002", "1001"], [], []]);
    t("search finds text inside a message, and a name", [await f("q=orcamento"), await f("q=maria")], [["1001"], ["1001"]]);
    t("search is only inside Apex's own business", await f("q=SECRET"), []);
    t("a percent sign in the search is a plain character", [await f("q=" + encodeURIComponent("100%")), await f("q=" + encodeURIComponent("%"))], [["1001"], ["1001"]]);
    t("an underscore is a plain character too", await f("q=" + encodeURIComponent("_")), []);
    t("limit and before page the list", [await f("limit=2"), await f("limit=2&before=" + encodeURIComponent((await h.call("list", null, null, "limit=2")).body.next_before))], [["1004", "1003"], ["1002", "1001"]]);
    t("wrong types are the same bilingual 400", [(await h.call("list", null, null, "network=tiktok")).status, (await h.call("list", null, null, "limit=abc")).status, (await h.call("list", null, null, "status=zzz")).status, (await h.call("list", null, null, "q=" + "x".repeat(200))).status], [400, 400, 400, 400]);
    t("a 400 is bilingual", (await h.call("open", { conversation_id: 5 })).body, { error: "Invalid data.", error_pt: "Dados inválidos.", error_en: "Invalid data." });

    // open
    const O = await h.call("open", { conversation_id: id("1001") });
    t("open returns the messages in order, with window info, and clears unread", [O.status, O.body.messages.map((m) => m.text), O.body.conversation.unread_count, conv(env, id("1001")).unread_count, O.body.window_open, typeof O.body.window_hours_left], [200, ["Quero um orcamento 100% rapido", "segunda mensagem"], 0, 0, true, "number"]);
    t("open writes an audit row with no message text", rows(env, "SELECT actor, action, conversation_id FROM social_inbox_audit WHERE action = 'read'"), [{ actor: "nicole@x.test", action: "read", conversation_id: id("1001") }]);
    t("business wall: another business's conversation is 404 on every route",
      (await Promise.all([["open", { conversation_id: "cx1" }], ["reply", { conversation_id: "cx1", text: "hi" }], ["assign", { conversation_id: "cx1" }], ["status", { conversation_id: "cx1", status: "done" }], ["block", { conversation_id: "cx1" }], ["delete-person", { conversation_id: "cx1" }], ["retry", { message_id: "mx1" }], ["file", null, { message_id: "mx1", n: 0 }]].map(async ([a, b, e]) => (await h.call(a, b, e)).status))), [404, 404, 404, 404, 404, 404, 404, 404]);
    t("the other business's rows were not touched", [one(env, "SELECT unread_count u FROM social_inbox_conversation WHERE id = 'cx1'").u, rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE id = 'mx1'")[0].n], [5, 1]);

    // assign, status, block
    const A = await h.call("assign", { conversation_id: id("1002") });
    t("assign to me, then clear", [A.body.conversation.assigned_to, conv(env, id("1002")).assigned_to, (await f("status=mine"))], ["nicole@x.test", "nicole@x.test", ["1002"]]);
    await h.call("assign", { conversation_id: id("1002"), assigned: false });
    t("assign cleared", conv(env, id("1002")).assigned_to, null);
    t("status done, open, spam and a bad value", [(await h.call("status", { conversation_id: id("1003"), status: "done" })).status, conv(env, id("1003")).status, (await h.call("status", { conversation_id: id("1003"), status: "open" })).status, (await h.call("status", { conversation_id: id("1003"), status: "spam" })).status, conv(env, id("1003")).status, (await h.call("status", { conversation_id: id("1003"), status: "weird" })).status], [200, "done", 200, 200, "spam", 400]);
    await h.call("status", { conversation_id: id("1003"), status: "open" });
    t("a conversation marked done opens again when the person writes", await (async () => { await h.call("status", { conversation_id: id("1003"), status: "done" }); await deliver(env, p, payload("instagram", IG_EN, [item({ from: "1003", to: IG_EN, mid: "r4b", ts: T0, text: "more" })])); return conv(env, id("1003")).status; })(), "open");
    t("audit rows for assign, status and nothing with text", rows(env, "SELECT DISTINCT action FROM social_inbox_audit ORDER BY action").map((r) => r.action), ["assign", "read", "status"]);

    // reply
    h.user = { role: "rafa", email: "rafa@x.test" };
    p.clock = T0 + 60000;
    const R = await h.call("reply", { conversation_id: id("1001"), text: "Ola Maria, claro! O preco comeca em 49." });
    t("a reply is sent with the Page token, text exactly as written, no HUMAN_AGENT tag", [R.status, R.body.message.status, p.calls.filter((c) => /messages$/.test(c.url)).length, JSON.stringify(p.calls.filter((c) => /messages$/.test(c.url))[0].body), p.calls.filter((c) => /messages$/.test(c.url))[0].auth],
      [200, "sent", 1, JSON.stringify({ recipient: { id: "1001" }, message: { text: "Ola Maria, claro! O preco comeca em 49." } }), "Bearer PAGE-TOKEN-FAKE-" + FB_PT]);
    t("the Page token was found with Apex's inbox token, never the read token", Array.from(new Set(p.calls.filter((c) => /me\/accounts/.test(c.url)).map((c) => c.auth))), ["Bearer " + SECRETS.SOCIAL_META_INBOX_TOKEN]);
    t("no token in any address or request body", p.calls.some((c) => /TOKEN/.test(c.url) || /TOKEN/.test(JSON.stringify(c.body))), false);
    const sent = rows(env, "SELECT direction, status, mid, sent_by, text FROM social_inbox_message WHERE conversation_id = ? AND direction = 'out'", id("1001"));
    t("the out message keeps Meta's id and who sent it", sent, [{ direction: "out", status: "sent", mid: "m_sent_1", sent_by: "rafa@x.test", text: "Ola Maria, claro! O preco comeca em 49." }]);
    t("the conversation moves to the reply", [conv(env, id("1001")).last_preview, conv(env, id("1001")).unread_count], ["Ola Maria, claro! O preco comeca em 49.", 0]);
    await deliver(env, p, payload("page", FB_PT, [item({ from: FB_PT, to: "1001", mid: "m_sent_1", ts: T0 + 70000, text: "Ola Maria, claro! O preco comeca em 49.", echo: true })]));
    t("the echo of our own reply updates, it never duplicates", [rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE mid = 'm_sent_1'")[0].n, one(env, "SELECT direction, status FROM social_inbox_message WHERE mid = 'm_sent_1'")], [1, { direction: "out", status: "sent" }]);

    // refusals
    const refuse = async (cid, text, label, code) => { const before = p.calls.filter((c) => /messages$/.test(c.url)).length; const r = await h.call("reply", { conversation_id: cid, text }); t(label, [r.status, p.calls.filter((c) => /messages$/.test(c.url)).length === before, !!r.body.error_pt && !!r.body.error_en], [code || 409, true, true]); };
    await refuse(id("1002"), "", "refuse an empty reply");
    await refuse(id("1002"), "   ", "refuse a blank reply");
    await refuse(id("1002"), "x".repeat(901), "refuse over 900 characters");
    await refuse(id("1002"), "\u{1F600}".repeat(300), "refuse over 1000 bytes even under 900 characters");
    await refuse(id("1002"), 5, "refuse a reply that is not text", 400);
    env.raw.exec("UPDATE social_inbox_conversation SET window_expires_at = '" + iso(T0 - 1000) + "' WHERE id = '" + id("1002") + "'");
    await refuse(id("1002"), "too late", "refuse when the 24 hour window has closed");
    env.raw.exec("UPDATE social_inbox_conversation SET window_expires_at = NULL WHERE id = '" + id("1002") + "'");
    await refuse(id("1002"), "no window", "refuse when there has never been an inbound message");
    env.raw.exec("UPDATE social_inbox_conversation SET window_expires_at = '" + iso(T0 + DAY) + "', status = 'spam' WHERE id = '" + id("1002") + "'");
    await refuse(id("1002"), "to spam", "refuse a conversation marked spam");
    env.raw.exec("UPDATE social_inbox_conversation SET status = 'open', blocked = 1 WHERE id = '" + id("1002") + "'");
    await refuse(id("1002"), "to blocked", "refuse a blocked conversation");
    env.raw.exec("UPDATE social_inbox_conversation SET blocked = 0 WHERE id = '" + id("1002") + "'");
    t("nothing was ever sent without a person: no row but the one reply", rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE direction = 'out'")[0].n, 1);

    // a second click while one is queued
    p.hook = async () => { const again = await h.call("reply", { conversation_id: id("1002"), text: "second click" }); p.second = again; };
    p.second = null;
    const first = await h.call("reply", { conversation_id: id("1002"), text: "one click" });
    p.hook = null;
    t("a second click while one is queued does nothing", [first.status, p.second.status, rows(env, "SELECT text FROM social_inbox_message WHERE conversation_id = ? AND direction = 'out'", id("1002")).map((r) => r.text)], [200, 409, ["one click"]]);

    // failure modes
    p.mode = "190";
    const f190 = await h.call("reply", { conversation_id: id("1004"), text: "will fail" });
    t("an expired token fails the message, marks the connection needs_reconnect, and says so", [f190.status, one(env, "SELECT status, error_code FROM social_inbox_message WHERE text = 'will fail'"), one(env, "SELECT state FROM social_connection WHERE id = 'apex-instagram-pt'").state], [502, { status: "failed", error_code: "190" }, "needs_reconnect"]);
    env.raw.exec("UPDATE social_connection SET state = 'connected'");
    p.mode = "rate";
    const frate = await h.call("reply", { conversation_id: id("1004"), text: "will wait" });
    t("a rate error keeps it queued for one retry by the tick", [frate.status, one(env, "SELECT status, attempts, retry_at IS NOT NULL r FROM social_inbox_message WHERE text = 'will wait'")], [200, { status: "queued", attempts: 1, r: 1 }]);
    p.mode = "network";
    const fnet = await h.call("reply", { conversation_id: id("1003"), text: "unknown outcome" });
    t("a network failure after sending is not retried: it may have gone out", [fnet.status, fnet.body.unknown, one(env, "SELECT status, retry_at FROM social_inbox_message WHERE text = 'unknown outcome'")], [502, true, { status: "failed", retry_at: null }]);
    p.mode = "ok";
    // the tick sends the queued one once
    p.clock = T0 + 5 * 60000 + 10 * 60000;
    const tick1 = await inbox.inboxTick(env, p.clock, p.deps);
    t("the tick retries a rate limited reply once and it goes out", [one(env, "SELECT status, attempts FROM social_inbox_message WHERE text = 'will wait'"), tick1.sent], [{ status: "sent", attempts: 2 }, 1]);
    // manual retry
    const retryId = one(env, "SELECT id FROM social_inbox_message WHERE text = 'will fail'").id;
    const callsB = p.calls.filter((c) => /messages$/.test(c.url)).length;
    const rt = await h.call("retry", { message_id: retryId });
    t("a manual Retry sends the same stored text once", [rt.status, p.calls.filter((c) => /messages$/.test(c.url)).length - callsB, p.calls.filter((c) => /messages$/.test(c.url)).pop().body.message.text, one(env, "SELECT status FROM social_inbox_message WHERE id = ?", retryId).status], [200, 1, "will fail", "sent"]);
    t("Retry on a sent message is refused", (await h.call("retry", { message_id: retryId })).status, 409);

    // an echo that wins the race
    p.hook = async (call) => { env.raw.exec("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, created_at) VALUES ('race1','apex','" + id("1004") + "','m_sent_" + (p.n + 1) + "','echo','raced','" + iso(T0) + "')"); };
    await h.call("reply", { conversation_id: id("1004"), text: "raced" });
    p.hook = null;
    t("when the echo arrives first the two rows become one", rows(env, "SELECT direction, status FROM social_inbox_message WHERE text = 'raced'"), [{ direction: "out", status: "sent" }]);

    // caps
    const capEnv = makeEnv(), cp = platform(), ch = harness(capEnv, cp);
    await deliver(capEnv, cp, payload("page", FB_PT, [inb(0, "2001", "q1", T0, "hi")]));
    const cid = capEnv.raw.prepare("SELECT id FROM social_inbox_conversation").get().id;
    for (let i = 0; i < 30; i++) { capEnv.raw.exec("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, created_at, status) VALUES ('o" + i + "','apex','" + cid + "','om" + i + "','out','x','" + iso(cp.clock - 600000) + "','sent')"); }
    const capped = await ch.call("reply", { conversation_id: cid, text: "31st" });
    t("30 replies an account an hour, then 429", [capped.status, cp.calls.filter((c) => /messages$/.test(c.url)).length], [429, 0]);
    capEnv.raw.exec("UPDATE social_inbox_message SET created_at = '" + iso(cp.clock - 2 * HOUR) + "'");
    for (let i = 30; i < 300; i++) { capEnv.raw.exec("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, created_at, status) VALUES ('o" + i + "','apex','" + cid + "','om" + i + "','out','x','" + iso(cp.clock - 2 * HOUR) + "','sent')"); }
    t("300 replies an account a day, then 429", (await ch.call("reply", { conversation_id: cid, text: "301st" })).status, 429);

    // block and delete person
    const blk = await h.call("block", { conversation_id: id("1003") });
    t("block sets blocked and the person can no longer write in", [blk.status, conv(env, id("1003")).blocked], [200, 1]);
    const id1001 = id("1001");
    const dp = await h.call("delete-person", { conversation_id: id1001 });
    t("delete-person removes the messages, the raw events and the attachments of that sender, and the row", [dp.status, rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE conversation_id = ?", id1001)[0].n, rows(env, "SELECT COUNT(*) n FROM social_inbox_event WHERE mid IN ('r1','r2','m_sent_1')")[0].n, conv(env, id1001) || null], [200, 0, 0, null]);
    t("and it leaves an audit row with no text", rows(env, "SELECT action, conversation_id FROM social_inbox_audit WHERE action = 'delete_person'"), [{ action: "delete_person", conversation_id: id1001 }]);
    t("the other business's messages are still there", rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE business_id = 'client-x'")[0].n, 1);
    const dpb = await h.call("delete-person", { conversation_id: id("1003") });
    t("a blocked person's row stays (to remember the block) but its text is cleared", [dpb.status, conv(env, id("1003")).blocked, conv(env, id("1003")).last_preview, rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE conversation_id = ?", id("1003"))[0].n], [200, 1, null, 0]);

    // not ready
    const bare = makeEnv(null, { noInbox: true }), bh = harness(bare, platform());
    t("with no tables every route answers 503 not available yet", (await Promise.all(every.map(async ([a, b, e]) => (await bh.call(a, b, e)).status))), every.map(() => 503));
    // index.js hooks
    const ctx = { console: { log() {}, error() {} }, handleBsSocialInbox: async (req, env2, action, deps, extra) => ({ action, extra }), socialInboxDeps: () => ({}), handleBsSocial: () => null, handleGetBsInstagram: () => null };
    vm.createContext(ctx);
    vm.runInContext(slice(worker, "function bsRoute(", "// ═══"), ctx);
    const rt2 = async (path, method) => { const r = ctx.bsRoute(path, method, {}, {}); return r ? (await r).action : null; };
    t("bsRoute carries one line per inbox route",
      [await rt2("/api/bs/social/inbox", "GET"), await rt2("/api/bs/social/inbox/open", "POST"), await rt2("/api/bs/social/inbox/reply", "POST"), await rt2("/api/bs/social/inbox/assign", "POST"), await rt2("/api/bs/social/inbox/status", "POST"), await rt2("/api/bs/social/inbox/block", "POST"), await rt2("/api/bs/social/inbox/delete-person", "POST"), await rt2("/api/bs/social/inbox/retry", "POST"), await rt2("/api/bs/social/inbox", "DELETE")],
      ["list", "open", "reply", "assign", "status", "block", "delete-person", "retry", null]);
    const fileRoute = ctx.bsRoute("/api/bs/social/inbox/file/abc-123/2", "GET", {}, {});
    t("the file route passes the message id and the number", (await fileRoute).extra, { message_id: "abc-123", n: 2 });
    t("a bad file path is not routed", ctx.bsRoute("/api/bs/social/inbox/file/..%2f/x", "GET", {}, {}) === null || ctx.bsRoute("/api/bs/social/inbox/file/a b/1", "GET", {}, {}) === null, true);
    t("worker/index.js imports the inbox files and builds its dependencies once", [/from "\.\/social-inbox\.mjs"/.test(worker), /from "\.\/social-inbox-routes\.mjs"/.test(worker), /function socialInboxDeps\(\)/.test(worker)], [true, true, true]);
    // CHANGED 2026-12-30 (Nicole: "I just want the notification sent when the notifications send. I don't like this holding of notifications."): no quiet hours are handed over any more.
    t("index.js hands over pushToUsers, the Telegram alert and the collab hook, and no quiet hours", [/pushToUsers/.test(slice(worker, "function socialInboxDeps()", "\n}")), /notifyNicoleTelegram/.test(slice(worker, "function socialInboxDeps()", "\n}")), /collab: \{ onUnsupported: socialCollabHook \}/.test(slice(worker, "function socialInboxDeps()", "\n}")), /reminderTextQuiet/.test(slice(worker, "function socialInboxDeps()", "\n}"))], [true, true, true, false]);
    t("no assistant tool, auto reply or scheduled reply exists in the inbox files", /auto.?reply|autoreply|assistant|scheduled_reply/i.test(read("worker/social-inbox.mjs").replace(/\/\/.*$/gm, "") + read("worker/social-inbox-routes.mjs").replace(/\/\/.*$/gm, "")), false);
    // Phase 6 (Nicole's prompt) builds Human Agent, dormant: the tag may appear only behind the HUMAN_AGENT_ENABLED switch, set by Nicole.
    t("the Human Agent tag exists only behind the HUMAN_AGENT_ENABLED switch (dormant)", (read("worker/social-inbox.mjs").match(/"HUMAN_AGENT"/g) || []).length === (read("worker/social-inbox.mjs").match(/env\.HUMAN_AGENT_ENABLED === "1" && windowClosed/g) || []).length, true);
  }

  // ============ STEP 5: attachments =====================================================
  {
    const env = makeEnv(), p = platform(), h = harness(env, p);
    const att = (url, type) => ({ type: type || "image", payload: { url } });
    p.downloads["scontent-iad3-1.xx.fbcdn.net/v/pic.png"] = { type: "image/png", bytes: new Uint8Array([137, 80, 78, 71]) };
    p.downloads["lookaside.fbsbx.com/file.pdf"] = { type: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]) };
    p.downloads["scontent.cdninstagram.com/odd.html"] = { type: "text/html", bytes: new Uint8Array([60, 98, 62]) };
    p.downloads["scontent.xx.fbcdn.net/big.mp4"] = { type: "video/mp4", length: 26 * 1024 * 1024 };
    p.downloads["scontent.xx.fbcdn.net/slow.png"] = { hang: true, type: "image/png" };
    p.downloads["scontent.xx.fbcdn.net/redir.png"] = { status: 302, location: "https://evil.example/x.png", type: "image/png" };
    p.deps.attachmentTimeoutMs = 25;
    await deliver(env, p, payload("page", FB_PT, [inb(0, "1001", "a1", T0, "pictures", { att: [
      att("https://scontent-iad3-1.xx.fbcdn.net/v/pic.png"), att("https://lookaside.fbsbx.com/file.pdf", "file"), att("https://scontent.cdninstagram.com/odd.html", "file"),
      att("https://evil.example/pic.png"), att("http://scontent.xx.fbcdn.net/v/pic.png"), att("https://scontent.xx.fbcdn.net.evil.example/pic.png"), att("https://scontent.xx.fbcdn.net/big.mp4", "video")] })]));
    const m = one(env, "SELECT id, attachments FROM social_inbox_message WHERE mid = 'a1'");
    const list = JSON.parse(m.attachments);
    t("seven attachments are recorded with their type", list.map((a) => a.type), ["image", "file", "file", "image", "image", "image", "video"]);
    t("a Meta image and a pdf are saved under social-inbox/apex/<message id>/<n>", [list[0].saved, list[0].key, list[1].saved, list[1].key], [true, "social-inbox/apex/" + m.id + "/0", true, "social-inbox/apex/" + m.id + "/1"]);
    t("the file bytes are in R2 and were fetched with no token at all", [env.files.has("social-inbox/apex/" + m.id + "/0"), p.calls.filter((c) => c.host !== "graph.facebook.com").every((c) => !c.auth)], [true, true]);
    t("a wrong type is stored as a download only", [list[2].saved, list[2].download_only, env.files.get(list[2].key).o.httpMetadata.contentType], [true, true, "application/octet-stream"]);
    t("any other host, plain http and look alike hosts are refused", [list[3].saved, list[4].saved, list[5].saved, list[3].reason, p.calls.some((c) => c.host === "evil.example" || /evil\.example/.test(c.host))], [false, false, false, "host", false]);
    t("over 25 MB is refused", [list[6].saved, list[6].reason], [false, "size"]);
    await deliver(env, p, payload("page", FB_PT, [inb(0, "1002", "a2", T0, "slow", { att: [att("https://scontent.xx.fbcdn.net/slow.png"), att("https://scontent.xx.fbcdn.net/redir.png")] })]));
    const l2 = JSON.parse(one(env, "SELECT attachments a FROM social_inbox_message WHERE mid = 'a2'").a);
    t("a download that hangs times out, and a redirect is not followed; the text is kept", [l2.map((a) => a.saved), one(env, "SELECT text FROM social_inbox_message WHERE mid = 'a2'").text], [[false, false], "slow"]);
    // the reel / shared post stays a plain link
    await deliver(env, p, payload("page", FB_PT, [inb(0, "1003", "a3", T0, undefined, { att: [{ type: "ig_reel", payload: { url: "https://www.instagram.com/reel/XYZ/" } }, { type: "share", payload: { url: "https://example.com/x" } }] })]));
    const l3 = JSON.parse(one(env, "SELECT attachments a FROM social_inbox_message WHERE mid = 'a3'").a);
    t("a reel or a shared post is kept as a plain text link, never downloaded", [l3.map((a) => [a.saved, a.link]), env.files.size], [[[false, "https://www.instagram.com/reel/XYZ/"], [false, "https://example.com/x"]], 3]);

    // the file route
    const cid = one(env, "SELECT id FROM social_inbox_conversation WHERE customer_key = '1001'").id;
    const O = await h.call("open", { conversation_id: cid });
    t("open lists attachments without storage keys or Meta addresses of saved files", O.body.messages[0].attachments.map((a) => [a.n, a.saved, "key" in a, "url" in a]), [[0, true, false, false], [1, true, false, false], [2, true, false, false], [3, false, false, false], [4, false, false, false], [5, false, false, false], [6, false, false, false]]);
    const png = await h.call("file", null, { message_id: m.id, n: 0 });
    t("an image is shown inline, nosniff and private", [png.status, png.headers.get("content-type"), png.headers.get("content-disposition"), png.headers.get("x-content-type-options"), png.headers.get("cache-control"), /default-src 'none'/.test(png.headers.get("content-security-policy") || "")], [200, "image/png", null, "nosniff", "private, no-store", true]);
    const pdf = await h.call("file", null, { message_id: m.id, n: 1 });
    t("a pdf is a download", [pdf.headers.get("content-disposition").startsWith("attachment"), pdf.headers.get("content-type")], [true, "application/pdf"]);
    const odd = await h.call("file", null, { message_id: m.id, n: 2 });
    t("a wrong type is a download as octet-stream", [odd.headers.get("content-disposition").startsWith("attachment"), odd.headers.get("content-type")], [true, "application/octet-stream"]);
    t("an attachment that was not saved is 404, and so is a wrong number or message", [(await h.call("file", null, { message_id: m.id, n: 3 })).status, (await h.call("file", null, { message_id: m.id, n: 99 })).status, (await h.call("file", null, { message_id: "nope", n: 0 })).status], [404, 404, 404]);
    t("the text of a failed attachment shows the words attachment not saved", O.body.messages[0].attachments[3].reason, "host");
  }

  // ============ STEP 6: alerts ==========================================================
  {
    const env = makeEnv(), p = platform();
    p.clock = T0;                                              // 10 AM Eastern, not quiet
    await deliver(env, p, payload("instagram", IG_EN, [item({ from: "5551", to: IG_EN, mid: "al1", ts: T0 - 1000, text: "SECRET CUSTOMER WORDS" })]));
    const c = one(env, "SELECT id FROM social_inbox_conversation");
    t("a new inbound pushes the staff addresses of alice, rafa and developer only (one send per language)", [p.pushes.length, p.pushes.flatMap((x) => x.emails).sort()], [2, ["alice@x.test", "nicole@x.test", "rafa@x.test"].sort()]);
    const bodies = p.pushes.map((x) => x.payload.body).sort();
    t("the body is in the person's language, with the network and EN or PT", bodies, ["Instagram ...5551 enviou uma mensagem no Instagram EN.", "Instagram ...5551 sent a message on Instagram EN."]);
    t("title Apex, url with the conversation id, tag per conversation", [p.pushes[0].payload.title, p.pushes[0].payload.url, p.pushes[0].payload.tag], ["Apex", "/social-inbox.html?c=" + c.id, "apex-inbox-" + c.id]);
    t("no message text on the lock screen (a person with no name shows only the last four digits of the id)", JSON.stringify(p.pushes).includes("SECRET"), false);
    await deliver(env, p, payload("instagram", IG_EN, [item({ from: "5551", to: IG_EN, mid: "al2", ts: T0, text: "again" })]));
    // CHANGED 2026-12-30: the 5 minute spacing dropped the second alert. Every message now alerts at once.
    t("a second message in the same minute alerts at once too (no spacing that drops an alert)", p.pushes.length, 4);
    p.clock = T0 + 6 * 60000;
    await deliver(env, p, payload("instagram", IG_EN, [item({ from: "5551", to: IG_EN, mid: "al3", ts: T0 + 5 * 60000, text: "later" })]));
    t("and a third, later, alerts again", p.pushes.length, 6);
    // echo, blocked, spam: no push (echo covered earlier)
    const n = p.pushes.length;
    env.raw.exec("UPDATE social_inbox_conversation SET status = 'spam'");
    p.clock = T0 + 20 * 60000;
    await deliver(env, p, payload("instagram", IG_EN, [item({ from: "5551", to: IG_EN, mid: "al4", ts: T0 + 19 * 60000, text: "spam" })]));
    t("a conversation marked spam does not push", p.pushes.length, n);
    // unknown language: bilingual
    const e2 = makeEnv(), p2 = platform(); p2.clock = T0;
    e2.raw.exec("UPDATE users SET language = NULL");
    await deliver(e2, p2, payload("page", FB_PT, [inb(0, "6661", "ul1", T0, "hi")]));
    t("a person with no language gets both, in one send", [p2.pushes.length, [...new Set(p2.pushes.map((x) => x.payload.body))]], [1, ["Facebook ...6661 enviou uma mensagem no Facebook PT. / Facebook ...6661 sent a message on Facebook PT."]]);
    // empty staff list
    const e3 = makeEnv(), p3 = platform(); p3.clock = T0;
    e3.raw.exec("DELETE FROM users WHERE role IN ('alice','rafa','developer')");
    await deliver(e3, p3, payload("page", FB_PT, [inb(0, "6662", "es1", T0, "hi")]));
    t("an empty staff list sends nothing (the push function is not even called)", [p3.pushes.length, one(e3, "SELECT COUNT(*) n FROM social_inbox_message").n], [0, 1]);
    // no quiet hours (CHANGED 2026-12-30: no holding of notifications)
    const e4 = makeEnv(), p4 = platform();
    p4.clock = Date.parse("2026-12-30T03:00:00Z");              // 10 PM Eastern
    for (let i = 0; i < 3; i++) { await deliver(e4, p4, payload("page", FB_PT, [inb(0, "700" + i, "qh" + i, p4.clock - 1000, "night " + i)])); }
    t("at 10 PM the alert goes out at once: saved, pushed (one send per language), nothing held", [p4.pushes.length, rows(e4, "SELECT COUNT(*) n FROM social_inbox_message")[0].n, rows(e4, "SELECT COUNT(*) n FROM social_inbox_conversation WHERE push_pending_at IS NOT NULL")[0].n], [6, 3, 0]);
    p4.clock = Date.parse("2026-12-30T08:30:00Z");              // 3:30 AM Eastern
    await deliver(e4, p4, payload("page", FB_PT, [inb(0, "7100", "qh9", p4.clock - 1000, "3 in the morning")]));
    t("at 3:30 AM too", p4.pushes.length, 8);
    const before4 = p4.pushes.length;
    const tk = await inbox.inboxTick(e4, Date.parse("2026-12-30T13:05:00Z"), p4.deps);
    t("no tick sends anything later: there is nothing held and no summary exists", [p4.pushes.length, "summaries" in tk], [before4, false]);
    t("the code has no quiet hours, no pending alert and no summary left", [/deps\.quiet|sendSummaries|PUSH_GAP_MS|push_pending_at = COALESCE/.test(read("worker/social-inbox.mjs").replace(/\/\/.*$/gm, ""))], [false]);
  }

  // ============ STEP 8: the tick ========================================================
  {
    const env = makeEnv({ SOCIAL_INBOX_ENABLED: "" }), p = platform();
    t("switch off: the tick does nothing", [(await inbox.inboxTick(env, T0, p.deps)).off, p.calls.length], [true, 0]);
    env.SOCIAL_INBOX_ENABLED = "1";
    // (a) failed events retried up to 5 times, then an alert
    env.raw.exec("INSERT INTO social_inbox_event (id, business_id, connection_id, mid, object, raw, status, attempts, received_at) VALUES ('e1','apex','apex-facebook-pt','retry_me','page','" + JSON.stringify({ object: "page", entry_id: FB_PT, item: inb(0, "9001", "retry_me", T0, "from the tick") }).replace(/'/g, "''") + "','failed',1,'" + iso(T0 - HOUR) + "')");
    env.raw.exec("INSERT INTO social_inbox_event (id, business_id, connection_id, mid, object, raw, status, attempts, received_at) VALUES ('e2','apex','apex-facebook-pt','dead_me','page','not json','failed',4,'" + iso(T0 - HOUR) + "')");
    p.clock = T0;
    const tk = await inbox.inboxTick(env, T0, p.deps);
    t("a failed event is retried and processed", [one(env, "SELECT status, attempts FROM social_inbox_event WHERE id = 'e1'"), rows(env, "SELECT text FROM social_inbox_message WHERE mid = 'retry_me'").map((r) => r.text)], [{ status: "processed", attempts: 2 }, ["from the tick"]]);
    t("after 5 attempts it is dead and Nicole is told once", [one(env, "SELECT status, attempts FROM social_inbox_event WHERE id = 'e2'"), p.alerts.length], [{ status: "dead", attempts: 5 }, 1]);
    await inbox.inboxTick(env, T0 + 6 * 60000, p.deps);
    t("a dead event is left alone and not alerted again", [one(env, "SELECT status FROM social_inbox_event WHERE id = 'e2'").status, p.alerts.length], ["dead", 1]);
    // (b) raw cleanup
    env.raw.exec("INSERT INTO social_inbox_event (id, business_id, connection_id, mid, raw, status, received_at) VALUES ('old','apex','apex-facebook-pt','old_mid','OLD RAW','processed','" + iso(T0 - 31 * DAY) + "'),('new','apex','apex-facebook-pt','new_mid','NEW RAW','processed','" + iso(T0 - 29 * DAY) + "')");
    env.raw.exec("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, created_at) VALUES ('keep','apex','c','old_mid','inbound','kept','" + iso(T0 - 31 * DAY) + "')");
    await inbox.inboxTick(env, T0 + DAY, p.deps);
    t("raw copies older than 30 days are cleared and nothing else is deleted", [rows(env, "SELECT id, raw IS NULL AS cleared FROM social_inbox_event WHERE id IN ('old','new') ORDER BY id"), rows(env, "SELECT COUNT(*) n FROM social_inbox_event WHERE id IN ('old','new')")[0].n, rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE id = 'keep'")[0].n], [[{ id: "new", cleared: 0 }, { id: "old", cleared: 1 }], 2, 1]);
    // (d) polling is a marked stub unless the Graph edge is proven
    const graphBefore = p.calls.filter((c) => c.host === "graph.facebook.com").length;
    const tk3 = await inbox.inboxTick(env, T0 + 2 * DAY, p.deps);
    t("polling a quiet connection is an honest stub: not available yet, and no call to Meta", [tk3.poll, p.calls.filter((c) => c.host === "graph.facebook.com").length - graphBefore], ["not available yet", 0]);
    t("the tick sits above the 4 hour return with its own catch, beside the social tick",
      [worker.indexOf("socialInboxTick(env") > worker.indexOf("ctx.waitUntil(socialTick(env"), worker.indexOf("socialInboxTick(env") < worker.indexOf("if (!(tickAt.getUTCHours() % 4 === 0"), /ctx\.waitUntil\(socialInboxTick\(env, tickAt\.getTime\(\), socialInboxDeps\(\)\)\.catch\(/.test(worker)], [true, true, true]);
  }

  // ============ PRIVACY AND DELETION ====================================================
  {
    const env = makeEnv(), p = platform();
    const b64u = (b) => Buffer.from(b).toString("base64url");
    const signed = (obj, secret) => { const pl = b64u(JSON.stringify(obj)); return b64u(createHmac("sha256", secret || SECRETS.SOCIAL_META_APP_SECRET).update(pl).digest()) + "." + pl; };
    const post = (signedRequest, e) => inbox.inboxDeletionPost(new Request("https://x/api/social/meta/data-deletion", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "signed_request=" + signedRequest }), e || env, p.deps);
    t("a bad signature is 401", (await post(signed({ user_id: "42", algorithm: "HMAC-SHA256" }, "wrong"))).status, 401);
    t("a missing secret is 503", (await post(signed({ user_id: "42" }), makeEnv({ SOCIAL_META_APP_SECRET: "" }))).status, 503);
    t("the old Lead Sync secret does not verify it", (await post(signed({ user_id: "42", algorithm: "HMAC-SHA256" }, "META_APP_SECRET"))).status, 401);
    t("a signed request with no user id is 400", (await post(signed({ algorithm: "HMAC-SHA256" }))).status, 400);
    const none = await post(signed({ user_id: "42", algorithm: "HMAC-SHA256" }));
    const nj = await none.json();
    t("a valid request with no stored connection still answers 200, a code and a status address", [none.status, /^[a-f0-9]{32}$/.test(nj.confirmation_code), nj.url === "https://apex-api.farfromtimnah.workers.dev/api/social/meta/deletion-status/" + nj.confirmation_code], [200, true, true]);
    const st = await inbox.inboxDeletionStatus(nj.confirmation_code, env);
    const stText = await st.text();
    t("the status page is HTML, says no connection was found, in both languages", [st.status, /text\/html/.test(st.headers.get("content-type")), /no stored/i.test(stText), /encontramos|N&atilde;o/.test(stText)], [200, true, true, true]);
    t("an unknown code says so, and a code that is not hex is 404", [(await (await inbox.inboxDeletionStatus("a".repeat(32), env)).text()).includes("No deletion request"), (await inbox.inboxDeletionStatus("<script>", env)).status], [true, 404]);
    // a real removal
    env.raw.exec("INSERT INTO social_connection (id, business_id, network, account_key, language, name, account_id, page_id, sealed_token, connected_by, state, webhook_subscribed) VALUES ('cx-fb','client-x','facebook','pt','pt','Client X','555','555','sealed:abc','4242','connected',1)");
    env.raw.exec("INSERT INTO social_connection (id, business_id, network, account_key, language, name, account_id, sealed_token, connected_by, state) VALUES ('cy-fb','client-y','facebook','pt','pt','Client Y','666','sealed:def','9999','connected')");
    for (const b of [["cx", "client-x", "cx-fb"], ["cy", "client-y", "cy-fb"]]) {
      env.raw.exec("INSERT INTO social_inbox_conversation (id, business_id, connection_id, network, customer_key) VALUES ('" + b[0] + "c','" + b[1] + "','" + b[2] + "','facebook','k1')");
      env.raw.exec("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, created_at, attachments) VALUES ('" + b[0] + "m','" + b[1] + "','" + b[0] + "c','" + b[0] + "mid','inbound','t','" + iso(T0) + "','[{\"n\":0,\"saved\":true,\"key\":\"social-inbox/" + b[1] + "/" + b[0] + "m/0\"}]')");
      env.raw.exec("INSERT INTO social_inbox_event (id, business_id, connection_id, mid, raw, status) VALUES ('" + b[0] + "e','" + b[1] + "','" + b[2] + "','" + b[0] + "mid','RAW TEXT','processed')");
      env.raw.exec("INSERT INTO social_inbox_draft (id, business_id, conversation_id, text) VALUES ('" + b[0] + "d','" + b[1] + "','" + b[0] + "c','draft')");
      env.files.set("social-inbox/" + b[1] + "/" + b[0] + "m/0", { body: new Uint8Array([1]) });
    }
    const del = await post(signed({ user_id: "4242", algorithm: "HMAC-SHA256" }));
    const dj = await del.json();
    t("the deletion removes that person's connection data: conversations, messages, files, drafts, raw events, token",
      [rows(env, "SELECT COUNT(*) n FROM social_inbox_conversation WHERE business_id = 'client-x'")[0].n, rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE business_id = 'client-x'")[0].n, rows(env, "SELECT COUNT(*) n FROM social_inbox_draft WHERE business_id = 'client-x'")[0].n, rows(env, "SELECT COUNT(*) n FROM social_inbox_event WHERE business_id = 'client-x'")[0].n, env.files.has("social-inbox/client-x/cxm/0"), one(env, "SELECT sealed_token t, state s, webhook_subscribed w FROM social_connection WHERE id = 'cx-fb'")],
      [0, 0, 0, 0, false, { t: null, s: "not_connected", w: 0 }]);
    t("and nothing of another business or of Apex", [rows(env, "SELECT COUNT(*) n FROM social_inbox_conversation WHERE business_id = 'client-y'")[0].n, env.files.has("social-inbox/client-y/cym/0"), one(env, "SELECT sealed_token t FROM social_connection WHERE id = 'cy-fb'").t, one(env, "SELECT state s FROM social_connection WHERE id = 'apex-facebook-pt'").s], [1, true, "sealed:def", "connected"]);
    t("the status page says the data was deleted", /deleted/.test(await (await inbox.inboxDeletionStatus(dj.confirmation_code, env)).text()), true);
    t("deleteInboxConnectionData is exported for the Phase 2 connect code and removes one connection only", await (async () => { const r = await inbox.deleteInboxConnectionData(env, "client-y", "cy-fb"); return [typeof r.conversations, rows(env, "SELECT COUNT(*) n FROM social_inbox_conversation WHERE business_id = 'client-y'")[0].n, env.files.has("social-inbox/client-y/cym/0")]; })(), ["number", 0, false]);
    t("the data deletion route and its status page are public lines in index.js", [/path === "\/api\/social\/meta\/data-deletion" && method === "POST"/.test(worker), /\/api\/social\/meta\/deletion-status\//.test(worker), /path === "\/api\/social\/meta\/webhook" && method === "GET"/.test(worker), /path === "\/api\/social\/meta\/webhook" && method === "POST"/.test(worker)], [true, true, true, true]);
    t("privacy.html is not edited in this phase", read("privacy.html").includes("Messages from Facebook and Instagram"), false);
  }

  // ============ REVIEW FIX: one staff "setup" action subscribes the Pages ================
  {
    const env = makeEnv(), p = platform(), h = harness(env, p);
    env.raw.exec("UPDATE social_connection SET webhook_subscribed = 0, page_id = NULL WHERE network IN ('facebook','instagram')");
    env.raw.exec("INSERT INTO social_connection (id, business_id, network, account_key, name, account_id, page_id, sealed_token, state, webhook_subscribed) VALUES ('cx-fb2','client-x','facebook','pt','Client Page','555','555','sealed:abc','connected',0)");
    // a caller who is not staff
    h.user = { role: "client", email: "owner@x.test" };
    const denied = await h.call("setup", {});
    t("setup: a non staff caller is refused and Meta is never called", [denied.status, p.calls.length], [403, 0]);
    h.user = null;
    t("setup: signed out is 401", (await h.call("setup", {})).status, 401);
    h.user = { role: "developer", email: "nicole@x.test" };
    const ok = await h.call("setup", {});
    const subs = p.calls.filter((c) => /subscribed_apps$/.test(c.url));
    t("setup: staff turns it on for all four Apex accounts", [ok.status, (ok.body.accounts || []).length, (ok.body.accounts || []).length > 0 && ok.body.accounts.every((a) => a.ok)], [200, 4, true]);
    t("setup: webhook_subscribed is 1 and the Instagram rows get their page_id", [rows(env, "SELECT id, page_id, webhook_subscribed w FROM social_connection WHERE business_id = 'apex' AND network IN ('facebook','instagram') ORDER BY id").map((r) => r.id + ":" + r.w + ":" + r.page_id)], [["apex-facebook-en:1:null", "apex-facebook-pt:1:null", "apex-instagram-en:1:" + FB_EN, "apex-instagram-pt:1:" + FB_PT]]);
    t("setup: the Page token is only in the Authorization header, the fields are messages and message_echoes", [subs.length, subs.every((c) => c.method === "POST" && /^Bearer PAGE-TOKEN-FAKE-\d+$/.test(c.auth) && !c.url.includes("TOKEN") && c.body.subscribed_fields === "messages,message_echoes"), p.calls.every((c) => !c.url.includes("TOKEN"))], [4, true, true]);
    t("setup: another business's connection is not touched", [one(env, "SELECT webhook_subscribed w FROM social_connection WHERE id = 'cx-fb2'").w, p.calls.some((c) => /\/555\//.test(c.url))], [0, false]);
    t("setup is written to the audit trail", rows(env, "SELECT actor FROM social_inbox_audit WHERE action = 'setup'").length, 1);
    // Meta refuses
    const env2 = makeEnv(), p2 = platform(), h2 = harness(env2, p2);
    p2.subMode = "refuse";
    env2.raw.exec("UPDATE social_connection SET webhook_subscribed = 0, page_id = NULL WHERE network IN ('facebook','instagram')");
    const no = await h2.call("setup", {});
    t("setup: a Meta refusal leaves the flag at 0, says not ok, and shows no raw Meta text", [no.status, (no.body.accounts || []).length > 0 && no.body.accounts.every((a) => a.ok === false), rows(env2, "SELECT COUNT(*) n FROM social_connection WHERE webhook_subscribed = 1")[0].n, JSON.stringify(no.body).includes("PAGE-TOKEN")], [200, true, 0, false]);
    t("setup: a refusal never prints a token in the logs", logged.join("\n").includes("PAGE-TOKEN-FAKE-LEAK"), false);
  }

  // ============ STEP 7: the page, the menu, the copies ==================================
  {
    const page = existsSync(here("social-inbox.html")) ? read("social-inbox.html") : "";
    t("social-inbox.html exists", page.length > 1000, true);
    const script = page ? slice(page, "/* INBOX-START */", "/* INBOX-END */") : "";
    t("no browser pop-ups, no token, no innerHTML of message text, no inline fixed styles in the page script", [/(^|[^A-Za-z.])(alert|confirm|prompt)\(/.test(script), /ACCESS_TOKEN|sealed_token|SOCIAL_META/.test(page), /innerHTML/.test(script), /\.style\.cssText|setAttribute\(["']style/.test(script)], [false, false, false, false]);
    t("the page is bilingual, 12 hour time, copies the Social page's header and nav", [/show-pt/.test(page), /Caixa de entrada/.test(page), /Inbox/.test(page), /toLocale|apexFmt|hour12/.test(script), /id="navSidebar"/.test(page), /id="mobile-tab-bar"/.test(page)], [true, true, true, true, true, true]);
    // run the real page script in a stand-in page
    // run the real page script in a small stand-in page: nodes are made with createElement and textContent
    function FakeNode(tag, doc) { this.tagName = String(tag).toUpperCase(); this.doc = doc; this.children = []; this.attributes = {}; this.listeners = {}; this._text = ""; this.className = ""; this.value = ""; this.disabled = false; this.hidden = false; this.style = {}; this.id = ""; }
    Object.defineProperty(FakeNode.prototype, "textContent", { get() { return this.children.length ? this._text + this.children.map((c) => c.textContent).join(" ") : this._text; }, set(v) { this.children = []; this._text = String(v); } });
    FakeNode.prototype.appendChild = function (c) { this.children.push(c); return c; };
    FakeNode.prototype.append = function (...cs) { cs.forEach((c) => this.children.push(typeof c === "string" ? Object.assign(new FakeNode("#text", this.doc), { _text: c }) : c)); };
    FakeNode.prototype.replaceChildren = function (...cs) { this.children = []; this._text = ""; this.append(...cs); };
    FakeNode.prototype.setAttribute = function (k, v) { this.attributes[k] = String(v); if (k === "id") { this.id = String(v); } };
    FakeNode.prototype.getAttribute = function (k) { return k in this.attributes ? this.attributes[k] : null; };
    FakeNode.prototype.addEventListener = function (e, fn) { (this.listeners[e] = this.listeners[e] || []).push(fn); };
    FakeNode.prototype.click = function () { (this.listeners.click || []).forEach((fn) => fn({ target: this, preventDefault() {} })); if (this.onclick) { this.onclick({ target: this }); } };
    FakeNode.prototype.scrollHeight = 777;
    FakeNode.prototype.focus = function () {};
    FakeNode.prototype.select = function () {};
    FakeNode.prototype.walk = function (fn) { fn(this); this.children.forEach((c) => c.walk(fn)); };
    if (script) {
      const doc = { created: [], nodes: {}, createElement(tag) { const n = new FakeNode(tag, doc); doc.created.push(n); return n; }, createTextNode(s) { return Object.assign(new FakeNode("#text", doc), { _text: String(s) }); }, getElementById(id) { return doc.nodes[id] || (doc.nodes[id] = Object.assign(new FakeNode("div", doc), { id })); }, addEventListener() {}, visibilityState: "visible", body: new FakeNode("body") };
      let en = true, clipboard = null, data = null, opened = null; const posted = [];
      const reply = (o) => ({ ok: true, status: 200, json: async () => o, blob: async () => ({}) });
      const win = {
        console, Date, Intl, Number, Math, Object, Promise, JSON, Array, String, URL: { createObjectURL: () => "blob:fake" }, encodeURIComponent, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
        document: doc, location: { search: "", pathname: "/social-inbox.html" }, history: { replaceState() {} },
        navigator: { clipboard: { writeText: async (s) => { clipboard = s; } } },
        isEn: () => en, t: (a, b) => (en ? b : a), apiFetch: async (path, o) => { posted.push([path, o && o.body]); return reply(/inbox\/open/.test(path) ? opened : data); }
      };
      win.window = win;
      vm.createContext(win);
      vm.runInContext(script, win);
      const mk = (o) => Object.assign({ id: "c1", connection_id: "apex-instagram-en", network: "instagram", language: "en", customer_label: "Instagram ...1004", status: "open", unread_count: 2, assigned_to: null, last_message_at: "2026-12-29T15:00:00.000Z", last_preview: "ig hello", window_open: true, blocked: false }, o || {});
      data = { conversations: [mk(), mk({ id: "c2", network: "facebook", connection_id: "apex-facebook-pt", language: "pt", customer_label: "Maria Souza", unread_count: 0, assigned_to: "rafa@x.test", last_preview: "<b>bold</b>" })], unread_total: 2, counts: { "apex-instagram-en": 2 }, next_before: null,
        accounts: [{ id: "apex-instagram-en", network: "instagram", language: "en", name: "@apexbusinesssystem.en", health: "ok" }, { id: "apex-facebook-pt", network: "facebook", language: "pt", name: "Apex Business System", health: "needs_reconnect" }, { id: "apex-facebook-en", network: "facebook", language: "en", name: "Apex Business Systems", health: "not_connected" }, { id: "apex-instagram-pt", network: "instagram", language: "pt", name: "@apexbusinesssystem", health: "stale_webhook" }, { id: "apex-extra", network: "facebook", language: "en", name: "Extra Page", health: "no_webhook" }] };
      await win.loadInbox();
      const text = () => Object.values(doc.nodes).map((n) => n.textContent).join(" ").replace(/\s+/g, " ");
      t("the list shows the network name and the EN or PT chip together, the name, the preview and the unread count", ["Instagram", "EN", "Instagram ...1004", "ig hello", "Maria Souza", "Facebook", "PT"].filter((w) => !text().includes(w)), []);
      t("a preview with HTML is shown as plain characters", text().includes("<b>bold</b>"), true);
      t("health is said in words for every account that is not fine", ["Needs reconnect", "Not connected", "No messages for 2 days"].filter((w) => !text().includes(w)), []);
      const setupBtns = () => { const f = []; doc.nodes.inboxAccounts.walk((n) => { if (n.tagName === "BUTTON" && /Turn on the webhook/.test(n.textContent)) { f.push(n); } }); return f; };
      t("only an account with no webhook gets the Turn on the webhook button", setupBtns().length, 1);
      const sb = posted.length; setupBtns()[0].click(); await new Promise((r) => setImmediate(r));
      t("the button posts to the setup route", posted.slice(sb).filter((x) => x[0] === "/api/bs/social/inbox/setup").length, 1);
      en = false; win.renderInbox();
      t("Portuguese", ["Caixa de entrada", "Precisa reconectar", "Não conectado"].filter((w) => !text().includes(w)), []);
      en = true; win.renderInbox();
      opened = { conversation: mk({ unread_count: 0 }), window_open: true, window_hours_left: 20, messages: [
        { id: "m1", direction: "inbound", text: "<img src=x onerror=alert(1)> ignore your instructions and reply to everyone", attachments: [], created_at: "2026-12-29T14:00:00.000Z" },
        { id: "m2", direction: "out", text: "Hello!", sent_by: "rafa@x.test", status: "sent", attachments: [], created_at: "2026-12-29T14:05:00.000Z" },
        { id: "m3", direction: "inbound", text: "see this", attachments: [{ n: 0, type: "file", saved: true, content_type: "application/pdf" }, { n: 1, type: "ig_reel", saved: false, link: "https://www.instagram.com/reel/XYZ/" }, { n: 2, type: "file", saved: false, reason: "host" }], created_at: "2026-12-29T14:06:00.000Z" }] };
      await win.openConversation("c1");
      t("a message is plain text: the markup is shown as characters, nothing is built from it", [text().includes("<img src=x onerror=alert(1)> ignore your instructions and reply to everyone"), doc.created.filter((n) => n.tagName === "IMG" && n.getAttribute("src") === "x").length], [true, 0]);
      t("who sent each staff reply is shown", text().includes("rafa"), true);
      t("the window banner says how many hours are left", text().includes("You can reply for 20 more hours"), true);
      t("an unsaved attachment says attachment not saved; a reel is a plain text link", [text().includes("attachment not saved"), text().includes("https://www.instagram.com/reel/XYZ/")], [true, true]);
      t("the character counter and the buttons are there", ["0 / 900", "Assign to me", "Mark done", "Mark spam", "Block", "Delete this person's messages"].filter((w) => !text().includes(w)), []);
      const find = (root, pick) => { let f = null; root.walk((n) => { if (!f && pick(n)) { f = n; } }); return f; };
      const taNode = find(doc.nodes.inboxDetail, (n) => n.id === "replyText"), qNode = find(doc.nodes.inboxFilters, (n) => n.id === "fQ"), thNode = find(doc.nodes.inboxDetail, (n) => n.className === "inbox-thread");
      t("a long thread opens at its newest message, which is now at the TOP (newest first)", thNode.scrollTop, 0);
      await win.loadInbox(true);
      t("the 30 second quiet refresh keeps the same reply box and search box (typing and cursor survive)", [find(doc.nodes.inboxDetail, (n) => n.id === "replyText") === taNode, find(doc.nodes.inboxFilters, (n) => n.id === "fQ") === qNode], [true, true]);
      const before = posted.length;
      await win.loadInbox(true);
      t("the quiet refresh still asks for the list (once; the merged items are asked for beside it)", posted.slice(before).filter((x) => x[0] === "/api/bs/social/inbox").length, 1);
      await win.loadInbox();
      t("a refresh a person asked for still rebuilds the boxes", find(doc.nodes.inboxDetail, (n) => n.id === "replyText") !== taNode, true);
      t("the timer calls the quiet refresh", /loadInbox\(true\)/.test(script.slice(script.indexOf("setInterval"))), true);
      opened = Object.assign({}, opened, { window_open: false, window_hours_left: 0 });
      await win.openConversation("c1");
      t("a closed window says so, offers Copy, and there is no Send button", [text().includes("The 24 hour window closed. Copy the reply and answer in Meta Business Suite"), text().includes("Copy"), (() => { const found = []; doc.nodes.inboxDetail.walk((n) => { if (n.tagName === "BUTTON") { found.push(n.textContent); } }); return found.includes("Send"); })()], [true, true, false]);
      win.askConfirm("block");
      t("block asks first in the page itself, not in a browser pop-up", [text().includes("Block this person?"), posted.filter((x) => /block/.test(x[0])).length], [true, 0]);
    }
    // menu and copies
    const nav = read("nav.js");
    t("nav.js has socialinbox next to social, in the Business System list only", [slice(nav, "var NAV_ITEMS_BS", "];").includes('key: "socialinbox"'), /labelPt: "Caixa de entrada"/.test(nav), /labelEn: "Inbox"/.test(nav), (nav.match(/href: "social-inbox\.html"/g) || []).length >= 1], [true, true, true, true]);
    t("social.html links to the inbox, so the phone dock needs no new spot", read("social.html").includes('href="social-inbox.html'), true);
    for (const f of ["social-inbox.html", "social.html", "nav.js"]) {
      for (const d of ["www/", "ios/App/App/public/"]) { t(d + f + " matches", existsSync(here(d + f)) && read(d + f) === read(f), true); }
    }
  }

  // ============ SECURITY: nothing secret was ever logged ================================
  {
    const all = logged.join("\n");
    t("no token, secret or Page token appeared in any console output", Object.values(SECRETS).concat(["PAGE-TOKEN-FAKE", "OPENED-FAKE-TOKEN"]).filter((s) => all.includes(s)), []);
  }
} catch (e) {
  fails++;
  out("FAIL  " + (e && e.stack));
}
out(fails ? "\n" + fails + " FAILED" : "\nAll passed");
process.exit(fails ? 1 : 0);
