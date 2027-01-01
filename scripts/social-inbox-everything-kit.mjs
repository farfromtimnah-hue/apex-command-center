// Shared fakes for the inbox "everything" tests (phases 1 to 7): in memory D1 with the real migrations,
// a fake Meta, a fake push, helpers to deliver a signed webhook and to call the staff routes.
// No network, no real token, no live database.
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import * as inbox from "../worker/social-inbox.mjs";
import { handleBsSocialInbox } from "../worker/social-inbox-routes.mjs";
import { handleBsSocialComments } from "../worker/social-inbox-comment-routes.mjs";

export const here = (p) => new URL("../" + p, import.meta.url);
export const read = (p) => readFileSync(here(p), "utf8");
export const SECRETS = { SOCIAL_META_APP_SECRET: "APP-SECRET-FAKE-1", SOCIAL_META_WEBHOOK_VERIFY_TOKEN: "VERIFY-TOKEN-FAKE-2", SOCIAL_META_INBOX_TOKEN: "INBOX-TOKEN-FAKE-3", SOCIAL_META_TOKEN: "READ-TOKEN-FAKE-4" };
export const T0 = Date.parse("2026-12-29T15:00:00Z");
export const HOUR = 3600000, DAY = 86400000;
export const FB_PT = "1111111111111111", FB_EN = "9007199254740993", IG_PT = "17841400000000001", IG_EN = "17841400000000002";
export const iso = (ms) => new Date(ms).toISOString();

export function makeEnv(extra, opts) {
  const o = opts || {};
  const raw = new DatabaseSync(":memory:");
  raw.exec(read("migrations/social_stats.sql"));
  raw.exec(read("migrations/social_meta_layer.sql"));
  raw.exec(read("migrations/social_inbox.sql"));
  if (!o.noHandoff) { raw.exec(read("migrations/social_inbox_handoff.sql")); }
  if (!o.noCollab) { raw.exec(read("migrations/social_collab.sql")); }
  if (o.scheduler) { raw.exec(read("migrations/social_scheduler.sql")); }
  if (o.comments) { raw.exec(read("migrations/social_inbox_comments_mentions.sql")); raw.exec(read("migrations/2027-01-01_social_inbox_ids_per_business.sql")); }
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
    batch: async (list) => { const out = []; for (const s of list) { out.push(await s.run()); } return out; }
  };
  const ASSETS = {
    put: async (key, body, oo) => { files.set(key, { body: body instanceof ArrayBuffer ? new Uint8Array(body) : body, o: oo }); },
    get: async (key) => { const f = files.get(key); return f ? { body: f.body, httpMetadata: (f.o && f.o.httpMetadata) || {}, arrayBuffer: async () => f.body } : null; },
    delete: async (key) => { (Array.isArray(key) ? key : [key]).forEach((k) => files.delete(k)); }
  };
  return Object.assign({ raw, DB, ASSETS, files, SOCIAL_INBOX_ENABLED: "1" }, SECRETS, extra || {});
}
export const rows = (env, sql, ...b) => env.raw.prepare(sql).all(...b).map((r) => Object.assign({}, r));
export const one = (env, sql, ...b) => rows(env, sql, ...b)[0];

// A fake Meta. Profile lookups: p.profiles[id] = { name, username }; p.profileMode ok | consent | network | hang.
// Extra answers: p.handlers = [{ test(method, path, call) -> bool, reply(call) -> [status, body] }].
export function platform() {
  const p = { mode: "ok", profileMode: "ok", calls: [], n: 0, hook: null, downloads: {}, profiles: {}, handlers: [], permissions: null, subscribed: null };
  const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: () => null } });
  p.reply = reply;
  p.deps = {
    fetch: async (url, o) => {
      const u = new URL(url);
      const call = { url: String(url), method: (o && o.method) || "GET", auth: o && o.headers && o.headers.Authorization, body: o && o.body ? JSON.parse(o.body) : null, host: u.hostname, params: Object.fromEntries(u.searchParams) };
      p.calls.push(call);
      if (u.hostname !== "graph.facebook.com") {
        const d = p.downloads[u.hostname + u.pathname];
        if (!d) { return { ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) }; }
        const bytes = d.bytes || new Uint8Array([1, 2, 3, 4]);
        return { ok: true, status: d.status || 200, headers: { get: (h) => ({ "content-type": d.type, "content-length": String(bytes.length) })[h.toLowerCase()] || null }, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
      }
      const path = u.pathname.replace("/v27.0", "");
      for (const h of p.handlers) { if (h.test(call.method, path, call)) { const r = await h.reply(call); return reply(r[1], r[0]); } }
      if (path === "/me/accounts") {
        if (call.auth !== "Bearer " + SECRETS.SOCIAL_META_INBOX_TOKEN) { return reply({ error: { code: 190, message: "bad token" } }, 400); }
        return reply({ data: [{ id: FB_PT, name: "Apex Business System", access_token: "PAGE-TOKEN-FAKE-" + FB_PT, tasks: ["MODERATE"], instagram_business_account: { id: IG_PT } }, { id: FB_EN, name: "Apex Business Systems", access_token: "PAGE-TOKEN-FAKE-" + FB_EN, tasks: ["MODERATE"], instagram_business_account: { id: IG_EN } }] });
      }
      if (path === "/me/permissions") {
        if (call.auth !== "Bearer " + SECRETS.SOCIAL_META_INBOX_TOKEN) { return reply({ error: { code: 190, message: "bad token" } }, 400); }
        return reply({ data: p.permissions || [{ permission: "instagram_manage_messages", status: "granted" }, { permission: "instagram_manage_comments", status: "granted" }, { permission: "pages_manage_engagement", status: "declined" }] });
      }
      if (/\/subscribed_apps$/.test(path)) {
        if (p.subMode === "refuse") { return reply({ error: { code: 200, message: "permission refused PAGE-TOKEN-FAKE-LEAK" } }, 403); }
        if (call.method === "GET") { return reply({ data: [{ id: "1239120982113975", name: "Apex Social", subscribed_fields: p.subscribed || ["messages", "comments"] }] }); }
        return reply({ success: true });
      }
      if (/\/messages$/.test(path)) {
        if (p.hook) { await p.hook(call); }
        if (p.mode === "network") { throw new Error("offline"); }
        if (p.mode === "190") { return reply({ error: { code: 190, message: "expired" } }, 400); }
        if (p.mode === "rate") { return reply({ error: { code: 4, message: "too many" } }, 400); }
        if (p.mode === "500") { return reply({ error: { code: 1, message: "x" } }, 500); }
        p.n++;
        return reply({ recipient_id: call.body.recipient.id || "9990001", message_id: "m_sent_" + p.n });
      }
      const prof = /^\/(\d{1,40})$/.exec(path);
      if (prof && call.method === "GET" && call.params.fields && /name/.test(call.params.fields)) {
        if (p.profileMode === "network") { throw new Error("offline"); }
        if (p.profileMode === "hang") { return await new Promise((res, rej) => { o.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))); }); }
        if (p.profileMode === "consent") { return reply({ error: { code: 230, message: "consent needed" } }, 400); }
        const pr = p.profiles[prof[1]];
        return pr ? reply(Object.assign({ id: prof[1] }, pr)) : reply({ error: { code: 100, message: "no such" } }, 400);
      }
      return reply({ error: { code: 100 } }, 400);
    }
  };
  p.alerts = []; p.pushes = []; p.opened = [];
  p.clock = T0 + 60000;
  p.deps.open = async (env, sealed) => { p.opened.push(sealed); return "OPENED-FAKE-TOKEN"; };
  p.deps.notify = async (env, msg) => { p.alerts.push(msg); };
  p.deps.push = async (env, emails, payload) => { p.pushes.push({ emails: emails.slice(), payload }); return { sent: emails.length }; };
  p.deps.now = () => p.clock;
  return p;
}
export const ctxFake = () => { const list = []; return { waitUntil: (pr) => { list.push(pr); }, done: async () => { while (list.length) { await list.shift(); } } }; };
export const sign = (body, secret) => "sha256=" + createHmac("sha256", secret || SECRETS.SOCIAL_META_APP_SECRET).update(body).digest("hex");
export const hook = (body, o) => new Request("https://x/api/social/meta/webhook", { method: "POST", headers: Object.assign({ "X-Hub-Signature-256": sign(body, o && o.secret) }, (o && o.headers) || {}), body });
export const item = (o) => ({ sender: { id: o.from }, recipient: { id: o.to }, timestamp: o.ts, message: Object.assign({ mid: o.mid }, o.text !== undefined ? { text: o.text } : {}, o.echo ? { is_echo: true } : {}, o.att ? { attachments: o.att } : {}, o.reply_to ? { reply_to: o.reply_to } : {}) });
export const payload = (object, entryId, items) => JSON.stringify({ object, entry: [{ id: entryId, time: 1, messaging: items }] });
export async function deliver(env, p, body, o) {
  const ctx = ctxFake();
  const res = await inbox.inboxWebhookPost(hook(body, o), env, ctx, p.deps);
  await ctx.done();
  return res;
}

// The staff route caller: h.user decides the role. Same shape the existing inbox tests use.
export function routes(env, p) {
  const h = { user: { role: "rafa", email: "rafa@x.test" }, deps: null };
  const json = (b, s) => new Response(JSON.stringify(b), { status: s || 200, headers: { "Content-Type": "application/json" } });
  h.deps = Object.assign({}, p.deps, {
    authenticate: async () => h.user,
    bsIsStaff: (u) => ["alice", "rafa", "developer"].includes(u.role),
    jsonOk: (b) => json(Object.assign({ ok: true }, b)),
    jsonErr: (m, s) => json({ ok: false, error: m }, s),
    jsonErr2: (pt, en, s, extra) => json(Object.assign({ ok: false, pt, en }, extra || {}), s),
    actorName: (u) => u.email
  });
  h.call = async (action, body, extra, query) => {
    const res = await handleBsSocialInbox({ url: "https://x/api/bs/social/inbox" + (query ? "?" + query : ""), json: async () => body }, env, action, h.deps, extra);
    let b = null; try { b = await res.clone().json(); } catch (e) { b = null; }
    return { status: res.status, body: b };
  };
  // the comment, mention and tag routes: query is a search string for the list actions
  h.callC = async (action, body, query) => {
    const res = await handleBsSocialComments({ url: "https://x/api/bs/social/inbox/x" + (query ? "?" + query : ""), json: async () => body }, env, action, h.deps);
    let b = null; try { b = await res.clone().json(); } catch (e) { b = null; }
    return { status: res.status, body: b };
  };
  return h;
}
