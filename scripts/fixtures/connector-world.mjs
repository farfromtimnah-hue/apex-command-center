// What the connector tests share: the real Worker (loadWorker), the real
// ClaudeBudget class cut from worker/index.js behind a fake Durable Object
// namespace that records every call, a D1 shaped database over node:sqlite
// that records every statement, a clock the test can move, and a helper that
// sends a request through the real router (handleFetch).
// No network, no production data, no real key and no real host.
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { loadWorker } from "./flow-world.mjs";
import { varSrc, workerSrc } from "./d1-shim.mjs";

const root = new URL("../../", import.meta.url);
export const ORIGIN = "https://connector.example";
export const KEY = "test-only-connector-key-0123456789-abcdefgh";
export const MIGRATION = "migrations/2026-12-07_claude_connector.sql";
// Actions build: the add only migration applied after the connector's (new switches, the estimate drafts table).
export const ACTIONS_MIGRATION = "migrations/2026-12-08_claude_connector_actions.sql";
export const ACTION_SWITCHES = ["invoices_on", "documents_on", "leads_draft", "calendar_draft", "projects_draft", "estimates_draft", "invoices_draft", "documents_draft"];
export const mod = await import(new URL("worker/mcp/index.mjs", root).href);
export { workerSrc };

// ---- the connector block of worker/index.js and the files of worker/mcp/
export function connectorBlock() {
  const a = workerSrc.indexOf("// Apex connector for Claude (connector run 1 of 3)");
  const b = workerSrc.indexOf("// Unanswered Ask questions: true while this login is under its small daily");
  if (a < 0 || b < 0 || b < a) { throw new Error("connector block markers not found in worker/index.js"); }
  return workerSrc.slice(a, b);
}
export function mcpFile(name) { return readFileSync(new URL("worker/mcp/" + name, root), "utf8"); }
// Source text without its comments, for scans that look for code.
export function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/[^\n]*$/gm, "").replace(/([;{},)])\s*\/\/[^\n]*$/gm, "$1");
}

// ---- a clock the test can move (the Worker and the class read the global Date)
const RealDate = Date;
export const clock = { now: RealDate.parse("2026-12-07T15:00:00Z") };
class FakeDate extends RealDate {
  constructor(...a) { if (a.length) { super(...a); } else { super(clock.now); } }
  static now() { return clock.now; }
}
globalThis.Date = FakeDate;
export const nowSeconds = () => Math.floor(clock.now / 1000);
export const today = () => new RealDate(clock.now).toISOString().slice(0, 10);

// ---- the real ClaudeBudget class behind a fake namespace
const i0 = workerSrc.indexOf("export class ClaudeBudget extends DurableObject {");
const classSrc = workerSrc.slice(i0, workerSrc.indexOf("\n}\n", i0) + 3).replace(/^export /, "");
const VARS = ["CLAUDE_DAILY_ASK_PER_LOGIN", "CLAUDE_DAILY_SUGGEST_PER_LOGIN", "CLAUDE_DAILY_OTHER_PER_LOGIN", "CLAUDE_DAILY_GLOBAL",
  "CLAUDE_DAILY_MISS_PER_LOGIN", "CLAUDE_BUDGET_FAIL_CLOSED", "CLAUDE_BUDGET_LIMITS", "MCP_LIMITS", "MCP_MS_PER_SECOND"];
const built = new Function("class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }\n" +
  VARS.map(function (v) { return varSrc(v); }).join("\n") + "\n" + classSrc + "\nreturn { ClaudeBudget: ClaudeBudget, MCP_LIMITS: MCP_LIMITS };")();
const ClaudeBudget = built.ClaudeBudget;
// The MCP_LIMITS the class reads (its own copy in this fixture). A test may
// set a number on it for one case and must put it back.
export const OBJECT_LIMITS = built.MCP_LIMITS;

// opts.broken: every call on an object throws. opts.brokenMethods: a list of
// method names that throw. calls: every call, in order.
export const BUDGET_METHODS = ["check", "mcpCount", "mcpSetGen", "mcpPause", "mcpBumpGen", "mcpUseOnce", "mcpStartFamily", "mcpRotate",
  "mcpCountRequest", "mcpSetPeople", "mcpCall", "mcpAddRows", "mcpAddRowsGlobal", "mcpCursorGet", "mcpCursorSet"];
export function makeNamespace(opts) {
  opts = opts || {};
  const objects = new Map();
  const calls = [];
  function objectFor(name) {
    if (!objects.has(name)) {
      const db = new DatabaseSync(":memory:");
      const state = { alarm: null, sqlLog: [], db: db };
      const ctx = { storage: {
        sql: { exec: function (q, ...b) { state.sqlLog.push(q); const st = db.prepare(q); return /^\s*select/i.test(q) ? { toArray: function () { return st.all(...b); } } : (st.run(...b), { toArray: function () { return []; } }); } },
        getAlarm: async function () { return state.alarm; }, setAlarm: async function (t) { state.alarm = t; }, deleteAll: async function () { state.alarm = null; }
      } };
      state.instance = new ClaudeBudget(ctx, {});
      objects.set(name, state);
    }
    return objects.get(name);
  }
  const ns = {
    calls: calls,
    names: function () { return [...objects.keys()]; },
    state: function (name) { return objectFor(name); },
    rows: function (name) {
      const st = objectFor(name);
      const has = st.db.prepare("SELECT name FROM sqlite_master WHERE name = 'mcp_counts'").get();
      return has ? st.db.prepare("SELECT kind, n FROM mcp_counts ORDER BY kind").all().map(function (r) { return Object.assign({}, r); }) : [];
    },
    direct: function (name) { return objectFor(name).instance; },
    // The rows of the object's second table (refresh hashes and used names).
    stateRows: function (name) {
      const st = objectFor(name);
      const has = st.db.prepare("SELECT name FROM sqlite_master WHERE name = 'mcp_state'").get();
      return has ? st.db.prepare("SELECT name, v, at FROM mcp_state ORDER BY name").all().map(function (r) { return Object.assign({}, r); }) : [];
    },
    // The row mcp_gen, or with a connection named exactly mcp_gen:<connection>.
    gen: function (name, conn) { const kind = conn ? "mcp_gen:" + conn : "mcp_gen"; const r = ns.rows(name).filter(function (x) { return x.kind === kind; })[0]; return r ? r.n : null; },
    // Every generation row of the object, as { kind: n }.
    gens: function (name) { return Object.fromEntries(ns.rows(name).filter(function (x) { return x.kind === "mcp_gen" || x.kind.indexOf("mcp_gen:") === 0; }).map(function (x) { return [x.kind, x.n]; })); },
    idFromName: function (n) { return n; },
    get: function (name) {
      const face = {};
      BUDGET_METHODS.forEach(function (method) {
        face[method] = async function (...args) {
          calls.push({ name: name, method: method, args: args });
          if (opts.broken || (opts.brokenMethods && opts.brokenMethods.indexOf(method) !== -1)) { throw new Error("DO down"); }
          const inst = objectFor(name).instance;
          if (typeof inst[method] !== "function") { throw new TypeError("no such method: " + method); }
          return inst[method](...args);
        };
      });
      return face;
    }
  };
  return ns;
}

// ---- a D1 shaped database that records every statement
// opts.noTables: the connector tables do not exist. opts.throws: every statement throws.
// opts.noMeta: answers carry no meta. opts.before: called with the SQL before each statement.
// opts.full: the whole schema of the app first (the fixture copy and the two
// switch migrations), so the owner checks can read their tables.
// opts.throwsOn: a RegExp; a statement whose text matches it throws.
// Run 3: the one new index on login_people has its own migration file (its
// date is the day it was made, so the file is found by its ending).
export const INDEX_MIGRATION = "migrations/" + readdirSync(new URL("migrations/", root)).filter(function (f) { return /^\d{4}-\d{2}-\d{2}_login_people_client_status\.sql$/.test(f); })[0];
export const FULL_SCHEMA = ["scripts/fixtures/live-schema-2026-10-30.sql", "migrations/2026-12-05_client_access_switch.sql", "migrations/2026-12-05_client_login_off.sql", INDEX_MIGRATION,
  // Run 3: the columns the tools read that were added after the schema file was taken.
  "migrations/2026-11-05_job_address.sql", "migrations/2026-11-13_lead_reason_pause_finance.sql",
  // Main: the lead card columns (merge marks, matching keys) every lead write uses.
  "migrations/lead_card_redesign.sql"];
// Every database makeDb made in this process, so a test can check them all.
export const allDbs = [];
export function makeDb(opts) {
  opts = opts || {};
  const db = new DatabaseSync(":memory:");
  // The app's own tables are there unless a test asks for the connector's alone (plain) or for none (noTables).
  if (!opts.plain && !opts.noTables) { FULL_SCHEMA.forEach(function (f) { db.exec(readFileSync(new URL(f, root), "utf8")); }); }
  if (!opts.noTables) { db.exec(readFileSync(new URL(MIGRATION, root), "utf8")); }
  if (!opts.noTables && !opts.noActions) { db.exec(readFileSync(new URL(ACTIONS_MIGRATION, root), "utf8")); }
  const statements = [];
  const isWrite = function (sql) { return /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql); };
  function prepared(sql, args) {
    function run(kind) {
      statements.push(sql);
      if (opts.before) { opts.before(sql); }
      if (opts.throws || (made.throwsOn && made.throwsOn.test(sql))) { throw new Error("D1 down"); }
      const st = db.prepare(sql);
      const meta = opts.noMeta ? undefined : { rows_read: 0, rows_written: 0, changes: 0 };
      if (kind === "first") { const r = st.get(...args); if (meta) { meta.rows_read = r === undefined ? 0 : 2; } return r === undefined ? null : Object.assign({}, r); }
      if (kind === "all") {
        const rows = st.all(...args).map(function (r) { return Object.assign({}, r); });
        // opts.rowsRead: a number, or a function of the SQL text; undefined means the usual number.
        const custom = typeof opts.rowsRead === "function" ? opts.rowsRead(sql) : opts.rowsRead;
        // opts.rowsPer: rows read for each row returned (2 when not given).
        if (meta) { meta.rows_read = custom === undefined ? rows.length * (typeof opts.rowsPer === "number" ? opts.rowsPer : 2) : custom; }
        // A write sent through all() (the connector does): what it changed.
        if (meta && isWrite(sql)) { meta.changes = Number(db.prepare("SELECT changes() AS c").get().c); meta.rows_written = meta.changes; }
        return meta ? { results: rows, meta: meta } : { results: rows };
      }
      const r = st.run(...args);
      if (meta) { meta.changes = Number(r.changes); meta.rows_written = Number(r.changes); }
      return meta ? { meta: meta } : {};
    }
    return {
      bind: function (...a) { return prepared(sql, a); },
      first: async function () { return run("first"); },
      all: async function () { return run("all"); },
      run: async function () { return run("run"); }
    };
  }
  const made = {
    // A batch is one transaction, as in D1: a statement that throws undoes the others.
    DB: { prepare: function (sql) { return prepared(sql, []); }, batch: async function (list) {
      made.batches.push(list.length);
      db.exec("BEGIN");
      try { const out = []; for (const s of list) { out.push(await s.all()); } db.exec("COMMIT"); return out; }
      catch (e) { db.exec("ROLLBACK"); throw e; }
    } },
    raw: db, statements: statements, batches: [], throwsOn: opts.throwsOn || null,
    all: function (sql, ...args) { return db.prepare(sql).all(...args).map(function (r) { return Object.assign({}, r); }); },
    // Writes on a table whose name does not start with ai_ (there must be none).
    foreignWrites: function () { return statements.filter(function (s) { const m = /^\s*(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+([A-Za-z_]+)/i.exec(s); return m && m[1].indexOf("ai_") !== 0; }); },
    // The connector's urgent alerts that reached the app's alert path: the text
    // of each support_tickets row it wrote (notifyNicoleTelegram), oldest first.
    // (The app sends alerts of its own through the same path: they are not these.)
    alerts: function () {
      if (!db.prepare("SELECT 1 AS x FROM sqlite_master WHERE name = 'support_tickets'").get()) { return []; }
      return db.prepare("SELECT original_words FROM support_tickets WHERE page = 'telegram-alert' ORDER BY rowid").all().map(function (r) { return r.original_words; })
        .filter(function (t) { return String(t).indexOf("Apex Claude connector:") === 0; });
    },
    // Writes on a table that is not the connector's, the alert path's one ticket insert left out.
    foreignWritesButAlerts: function () { return made.foreignWrites().filter(function (s) { return !/^\s*INSERT OR IGNORE INTO support_tickets \(/.test(s); }); },
    // Statements of the connector: everything except the entry's and the router's own reads.
    writes: function () { return statements.filter(function (s) { return /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b/i.test(s); }); }
  };
  allDbs.push(made);
  return made;
}

// ---- a planted business with an ai_users row and a connection row
export function plant(d, o) {
  o = Object.assign({ biz: "biz_1", conn: "aic_1", user: "aiu_1", status: "active", gen: 0, resource: ORIGIN + "/mcp", revoked: null,
    leads_on: 0, calendar_on: 0, projects_on: 0, estimates_on: 0, prices_on: 0, finances_on: 0 }, o || {});
  const at = "2026-12-07T12:00:00.000Z";
  if (o.approverKey === undefined) { o.approverKey = o.biz === "biz_1" ? "owner1" : "owner_" + o.biz; }
  // The owner's side the full check reads: the business and the login that approved.
  if (!o.noOwner && d.raw.prepare("SELECT 1 AS x FROM sqlite_master WHERE name = 'clients'").get()) {
    d.raw.prepare("INSERT OR IGNORE INTO clients (id, name, owners, status, language) VALUES (?, ?, 'Pat Owner', 'active', 'en')").run(o.biz, "Business " + o.biz);
    if ((o.approverKind || "login") === "login") { d.raw.prepare("INSERT OR IGNORE INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (?, ?, 'x', 0, 'client', NULL)").run(o.approverKey, o.biz); }
    else { d.raw.prepare("INSERT OR IGNORE INTO users (email, role, display_name, client_id) VALUES (?, 'client', 'Pat Owner', ?)").run(o.approverKey, o.biz); }
  }
  d.raw.prepare("INSERT INTO ai_users (id, client_id, leads_on, calendar_on, projects_on, estimates_on, prices_on, finances_on, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(o.user, o.biz, o.leads_on, o.calendar_on, o.projects_on, o.estimates_on, o.prices_on, o.finances_on, o.status, at, at);
  // Actions build: the new switches, only when a test sets one.
  ACTION_SWITCHES.forEach(function (k) { if (o[k] === 1) { d.raw.prepare("UPDATE ai_users SET " + k + " = 1 WHERE id = ?").run(o.user); } });
  d.raw.prepare("INSERT INTO ai_connections (id, ai_user_id, client_id, approver_kind, approver_key, resource, approved_at, revoked_at, token_gen, exchanged_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(o.conn, o.user, o.biz, o.approverKind || "login", o.approverKey, o.resource, o.approvedAt || at, o.revoked, o.gen, o.exchanged === undefined ? at : o.exchanged);
  return o;
}

// ---- a signed access credential (the test key, never a real one)
export async function credential(o) {
  o = Object.assign({ kind: "a", expiry: nowSeconds() + 600, businessId: "biz_1", connectionId: "aic_1", generation: 0 }, o || {});
  return mod.mcpSign(o, o.key || KEY);
}

// ---- one world: env with fakes, and a call through the real router
// How many requests of makeWorld().send are in flight, and what they replaced.
const sending = { n: 0, log: null, err: null, fetch: null };
export function makeWorld(opts) {
  opts = opts || {};
  const W = loadWorker();
  // Stage 1 allow list: the live Worker lists only the sandbox test client. The made up businesses of these tests are
  // added here; opts.allow replaces the list (an empty list is nobody). test-connector-stage1.mjs tests the list itself.
  if (opts.allow) { W.MCP_ALLOWED_BUSINESSES.length = 0; }
  (opts.allow || ["biz_1", "biz_2", "biz_3"]).forEach(function (b) { W.MCP_ALLOWED_BUSINESSES.push(b); });
  const d = opts.d || makeDb(opts.db);
  const ns = opts.ns || makeNamespace(opts.budget);
  const env = Object.assign({ DB: d.DB, CLAUDE_BUDGET: ns, FIREBASE_PROJECT_ID: "test", MCP_ENABLED: "1", MCP_PUBLIC_ORIGIN: ORIGIN, MCP_TOKEN_KEY: KEY }, opts.env || {});
  Object.keys(env).forEach(function (k) { if (env[k] === undefined) { delete env[k]; } });
  if (W.MCP_REFUSED && typeof W.MCP_REFUSED.clear === "function") { W.MCP_REFUSED.clear(); }
  if (W.MCP_ALERTED && typeof W.MCP_ALERTED.clear === "function") { W.MCP_ALERTED.clear(); }
  const logs = [];
  const world = {
    W: W, env: env, d: d, ns: ns, logs: logs,
    // o: { method, path, origin (the request's own origin), headers, body (string or object), token }
    send: async function (o) {
      o = Object.assign({ method: "POST", path: "/mcp", origin: ORIGIN, headers: {} }, o || {});
      const headers = Object.assign({}, o.headers);
      if (o.token !== undefined && o.token !== null) { headers.Authorization = "Bearer " + o.token; }
      // o.session: a verified session planted for this one request (a Google
      // sign in cannot be made in a test: its token is checked against Google).
      if (o.session) { headers.Authorization = "Bearer planted-session"; }
      if (o.cookie) { headers.Cookie = o.cookie; }
      if (o.body !== undefined && headers["Content-Type"] === undefined) { headers["Content-Type"] = "application/json"; }
      const init = { method: o.method, headers: headers };
      if (o.body !== undefined) { init.body = typeof o.body === "string" ? o.body : JSON.stringify(o.body); }
      // Two requests may be sent at once (Promise.all): the real console and the
      // real fetch are saved by the first one in and put back by the last one out.
      if (sending.n++ === 0) { sending.log = console.log; sending.err = console.error; sending.fetch = globalThis.fetch; }
      console.log = function (...a) { logs.push(a.join(" ")); };
      console.error = function (...a) { logs.push(a.join(" ")); };
      let res = null, thrown = null;
      const waits = [];
      const req = new Request(o.origin + o.path, init);
      if (o.session) { W.AUTH_CACHE.set(req, o.session); }
      // world.fetch: a fake a test plants to see what would leave (an alert to Telegram).
      globalThis.fetch = world.fetch ? world.fetch : async function () { world.outbound++; throw new Error("no network in tests"); };
      try { res = await (o.entry ? W.default.fetch(req, env, { waitUntil: function (p) { waits.push(p); } }) : W.handleFetch(req, env, { waitUntil: function (p) { waits.push(p); } })); await Promise.all(waits); }
      catch (e) { thrown = e; }
      finally { if (--sending.n === 0) { console.log = sending.log; console.error = sending.err; globalThis.fetch = sending.fetch; } }
      if (thrown) { return { status: 0, thrown: thrown, text: "", json: null, headers: new Headers() }; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) { json = null; }
      return { status: res.status, text: text, json: json, headers: res.headers, cookies: typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [] };
    },
    outbound: 0, fetch: null,
    rpc: function (method, params, token, id) {
      const body = { jsonrpc: "2.0", method: method };
      if (id !== null) { body.id = id === undefined ? 1 : id; }
      if (params !== undefined) { body.params = params; }
      return world.send({ body: body, token: token });
    }
  };
  return world;
}

// ---- the owner's side: a business, its owner login, a session, a Google owner
export const API = "https://apex-api.test";
const sqlTime = (ms) => new RealDate(ms).toISOString().slice(0, 19).replace("T", " ");
// o: { biz, name, username, email, ageSeconds (how old the session is) }
export function plantBusiness(d, o) {
  o = Object.assign({ biz: "biz_1", name: "Sunrise Builders", username: "owner1", email: "owner1@example.test", ageSeconds: 60 }, o || {});
  d.raw.prepare("INSERT INTO clients (id, name, owners, status, language) VALUES (?, ?, 'Pat Owner', 'active', 'en')").run(o.biz, o.name);
  d.raw.prepare("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (?, ?, 'x', 0, 'client', NULL)").run(o.username, o.biz);
  d.raw.prepare("INSERT INTO users (email, role, display_name, client_id) VALUES (?, 'client', 'Pat Owner', ?)").run(o.email, o.biz);
  o.token = session(d, o.biz, o.username, o.ageSeconds);
  o.google = function (ageSeconds) {
    return { email: o.email, role: "client", display_name: "Pat Owner", avatar_url: null, client_id: o.biz, must_change_password: false, access_ended: false, auth_method: "google",
      auth_time: Math.floor(clock.now / 1000) - (ageSeconds === undefined ? 60 : ageSeconds) };
  };
  return o;
}
// Another login of the same business. role: seller, partner, staff_finance, staff, or anything else.
export function plantLogin(d, biz, username, role, sellerName) {
  d.raw.prepare("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (?, ?, 'x', 0, ?, ?)").run(username, biz, role, sellerName || null);
  return session(d, biz, username, 60);
}
let sessionN = 0;
export function session(d, biz, username, ageSeconds) {
  const token = "capt_" + createHash("sha256").update("session-" + (++sessionN)).digest("hex").slice(0, 40);
  d.raw.prepare("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(createHash("sha256").update(token).digest("hex"), biz, username, new RealDate(clock.now + 3600000).toISOString(), sqlTime(clock.now - (ageSeconds === undefined ? 60 : ageSeconds) * 1000));
  return token;
}
export const sha256 = (s) => createHash("sha256").update(s).digest("hex");
export const CLIENT_ID = "https://claude.ai/oauth/mcp-oauth-client-metadata";
export const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
export const COOKIE = "__Host-apex_claude_req";
// Build A (2026-12-29): the second app. Claude Code signs in with its own published id and a loopback return address.
export const CODE_CLIENT_ID = "https://claude.ai/oauth/claude-code-client-metadata";
export const PASTED_CLIENT_ID = "apex-claude";
export const LOOPBACK = "http://localhost:3118/callback";
export const LOOPBACK_IP = "http://127.0.0.1:49152/callback";
export const CODE_APP = Object.freeze({ client_id: CODE_CLIENT_ID, redirect_uri: LOOPBACK });
export const CHALLENGE_OF = (verifier) => createHash("sha256").update(verifier).digest("base64url");
export const VERIFIER = "v".repeat(43);
// The query of a good GET /oauth/authorize, with any field replaced (undefined removes it).
export function authorizePath(over) {
  const q = Object.assign({ response_type: "code", client_id: CLIENT_ID, redirect_uri: REDIRECT, code_challenge: CHALLENGE_OF(VERIFIER), code_challenge_method: "S256", resource: ORIGIN + "/mcp", scope: "apex", state: "state-1" }, over || {});
  const parts = [];
  Object.keys(q).forEach(function (k) { if (q[k] !== undefined) { parts.push(k + "=" + encodeURIComponent(q[k])); } });
  return "/oauth/authorize?" + parts.join("&");
}
// Starts the flow in "a browser": answers { p, g, cookie (the header to send back), id, blob }.
export async function startFlow(w, over) {
  const r = await w.send({ method: "GET", path: authorizePath(over) });
  const loc = r.headers.get("Location") || "";
  const m = /#p=([A-Za-z0-9_-]+)&g=([A-Za-z0-9_-]+)$/.exec(loc);
  if (r.status !== 302 || !m) { throw new Error("startFlow: authorize did not redirect to the approval page (" + r.status + ")"); }
  const set = (r.cookies[0] || "").split(";")[0];
  const blob = JSON.parse(Buffer.from(m[1], "base64url").toString("utf8"));
  return { p: m[1], g: m[2], cookie: set, id: blob.id, blob: blob, answer: r };
}
// The owner creates the request and allows it: answers { complete (a path on ORIGIN), ticket }.
export async function approve(w, flow, who) {
  const auth = typeof who === "string" ? { token: who } : { session: who };
  const made = await w.send(Object.assign({ origin: API, path: "/api/claude/requests", body: { p: flow.p, g: flow.g } }, auth));
  if (made.status !== 200) { return { made: made }; }
  const decided = await w.send(Object.assign({ origin: API, path: "/api/claude/requests/" + flow.id + "/decision", body: { allow: true } }, auth));
  if (decided.status !== 200 || !decided.json || !decided.json.complete) { return { made: made, decided: decided }; }
  const u = new URL(decided.json.complete);
  return { made: made, decided: decided, complete: u.pathname + u.search, ticket: u.searchParams.get("t"), completeOrigin: u.origin };
}
// The whole way to a code: answers { code, state, connectionId } or the failing answer.
export async function connectToCode(w, who, over) {
  const flow = await startFlow(w, over);
  const a = await approve(w, flow, who);
  if (!a.complete) { return { flow: flow, approval: a }; }
  const r = await w.send({ method: "GET", path: a.complete, cookie: flow.cookie });
  const loc = r.headers.get("Location") || "";
  const u = loc ? new URL(loc) : null;
  return { flow: flow, approval: a, answer: r, code: u ? u.searchParams.get("code") : null, state: u ? u.searchParams.get("state") : null, connectionId: flow.id };
}

// ---- what every statement text of data.mjs must be
// The business is bound: client_id = ?, or an INSERT whose columns hold client_id.
export function bindsBusiness(sql) {
  return /client_id = \?/.test(sql) || /^INSERT (OR IGNORE )?INTO \w+ \([^)]*\bclient_id\b[^)]*\) VALUES/.test(sql);
}
// The only words a statement may hold as a value of its own: states of the
// connector's rows and of the owner's side. Everything else is a bound parameter.
export const SQL_WORDS = ["'allow'", "'deny'", "'pending'", "'active'", "'ended'", "'client'", "'off'"];
export function ownValues(sql) {
  return (sql.replace(/LIMIT \d+/g, "").match(/'[^']*'|"[^"]*"|\d{3,}/g) || []).filter(function (v) { return SQL_WORDS.indexOf(v) === -1; });
}
// The query plan: every step is a SEARCH by primary key (also under its
// automatic index name) or by a named index. A subquery marker and the
// constant row of an INSERT ... SELECT are not steps over a table.
export function planOf(d, sql) {
  const marks = (sql.match(/\?/g) || []).length;
  return d.raw.prepare("EXPLAIN QUERY PLAN " + sql).all(...new Array(marks).fill("x")).map(function (r) { return r.detail; });
}
export function planProblems(plan) {
  return plan.filter(function (line) {
    if (/USE TEMP B-TREE/.test(line)) { return true; }
    if (/^(CORRELATED )?SCALAR SUBQUERY \d+$/.test(line) || line === "SCAN CONSTANT ROW") { return false; }
    // Run 3: a count over a bounded subselect (the active people count). The
    // subselect itself and the walk over its own rows are not steps over a
    // table: the step that reads the table is listed on its own and is checked.
    if (/^CO-ROUTINE \(subquery-\d+\)$/.test(line) || /^SCAN \(subquery-\d+\)$/.test(line)) { return false; }
    // Run 3: the purge deletes by a list of keys it selects first (seq IN (...)).
    // The line names the list, not a step over a table.
    if (/^LIST SUBQUERY \d+$/.test(line)) { return false; }
    // Run 3: the price list finds the position of its cursor row by its row
    // number (one row, by the table's own key), once.
    if (/^SEARCH \w+ USING INTEGER PRIMARY KEY \(rowid=\?\)$/.test(line) || /^REUSE SUBQUERY \d+$/.test(line)) { return false; }
    return !/^SEARCH \w+ USING (PRIMARY KEY|(COVERING )?INDEX (idx_\w+|sqlite_autoindex_\w+_1)) \(/.test(line);
  });
}

export function makeChecker() {
  const state = { pass: 0, fail: 0 };
  state.ok = function (c, m, d) { console.log((c ? "PASS  " : "FAIL  ") + m + (c ? "" : (d !== undefined ? "  -> " + (typeof d === "string" ? d : JSON.stringify(d)) : ""))); if (c) { state.pass++; } else { state.fail++; } };
  state.done = function () { console.log("\n" + state.pass + " passed, " + state.fail + " failed"); process.exit(state.fail ? 1 : 0); };
  return state;
}

// Build A: the whole way to tokens as one app. over: the fields of authorizePath (client_id and redirect_uri pick the app).
// Answers { id, tokens, app } or { failed }.
export async function connectApp(w, who, over) {
  const q = Object.assign({ client_id: CLIENT_ID, redirect_uri: REDIRECT }, over || {});
  const c = await connectToCode(w, who, q);
  if (!c.code) { return { failed: c.approval && c.approval.made ? c.approval.made.status + (c.approval.decided ? "/" + c.approval.decided.status : "") : "start", flow: c }; }
  const body = ["grant_type=authorization_code", "client_id=" + encodeURIComponent(q.client_id), "redirect_uri=" + encodeURIComponent(q.redirect_uri), "code=" + encodeURIComponent(c.code), "code_verifier=" + VERIFIER].join("&");
  const r = await w.send({ path: "/oauth/token", body: body, headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  return r.status === 200 ? { id: c.connectionId, tokens: r.json, app: q, flow: c } : { failed: "exchange " + r.status, flow: c, answer: r };
}
