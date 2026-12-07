// What the connector tests share: the real Worker (loadWorker), the real
// ClaudeBudget class cut from worker/index.js behind a fake Durable Object
// namespace that records every call, a D1 shaped database over node:sqlite
// that records every statement, a clock the test can move, and a helper that
// sends a request through the real router (handleFetch).
// No network, no production data, no real key and no real host.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { loadWorker } from "./flow-world.mjs";
import { varSrc, workerSrc } from "./d1-shim.mjs";

const root = new URL("../../", import.meta.url);
export const ORIGIN = "https://connector.example";
export const KEY = "test-only-connector-key-0123456789-abcdefgh";
export const MIGRATION = "migrations/2026-12-07_claude_connector.sql";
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
  "CLAUDE_DAILY_MISS_PER_LOGIN", "CLAUDE_BUDGET_FAIL_CLOSED", "CLAUDE_BUDGET_LIMITS", "MCP_LIMITS"];
const ClaudeBudget = new Function("class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }\n" +
  VARS.map(function (v) { return varSrc(v); }).join("\n") + "\n" + classSrc + "\nreturn ClaudeBudget;")();

// opts.broken: every call on an object throws. opts.brokenMethods: a list of
// method names that throw. calls: every call, in order.
export const BUDGET_METHODS = ["check", "mcpCount", "mcpSetGen", "mcpPause", "mcpBumpGen", "mcpUseOnce", "mcpStartFamily", "mcpRotate"];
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
    gen: function (name) { const r = ns.rows(name).filter(function (x) { return x.kind === "mcp_gen"; })[0]; return r ? r.n : null; },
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
// Every database makeDb made in this process, so a test can check them all.
export const allDbs = [];
export function makeDb(opts) {
  opts = opts || {};
  const db = new DatabaseSync(":memory:");
  // The one table the Worker's entry and router read outside the connector.
  if (!opts.noTables) { db.exec(readFileSync(new URL(MIGRATION, root), "utf8")); }
  const statements = [];
  function prepared(sql, args) {
    function run(kind) {
      statements.push(sql);
      if (opts.before) { opts.before(sql); }
      if (opts.throws) { throw new Error("D1 down"); }
      const st = db.prepare(sql);
      const meta = opts.noMeta ? undefined : { rows_read: 0, rows_written: 0, changes: 0 };
      if (kind === "first") { const r = st.get(...args); if (meta) { meta.rows_read = r === undefined ? 0 : 2; } return r === undefined ? null : Object.assign({}, r); }
      if (kind === "all") {
        const rows = st.all(...args).map(function (r) { return Object.assign({}, r); });
        if (meta) { meta.rows_read = opts.rowsRead === undefined ? rows.length * 2 : opts.rowsRead; }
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
    DB: { prepare: function (sql) { return prepared(sql, []); }, batch: async function (list) { const out = []; for (const s of list) { out.push(await s.run()); } return out; } },
    raw: db, statements: statements,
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
  d.raw.prepare("INSERT INTO ai_users (id, client_id, leads_on, calendar_on, projects_on, estimates_on, prices_on, finances_on, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(o.user, o.biz, o.leads_on, o.calendar_on, o.projects_on, o.estimates_on, o.prices_on, o.finances_on, o.status, at, at);
  d.raw.prepare("INSERT INTO ai_connections (id, ai_user_id, client_id, approver_kind, resource, approved_at, revoked_at, token_gen) VALUES (?, ?, ?, 'login', ?, ?, ?, ?)")
    .run(o.conn, o.user, o.biz, o.resource, at, o.revoked, o.gen);
  return o;
}

// ---- a signed access credential (the test key, never a real one)
export async function credential(o) {
  o = Object.assign({ kind: "a", expiry: nowSeconds() + 600, businessId: "biz_1", connectionId: "aic_1", generation: 0 }, o || {});
  return mod.mcpSign(o, o.key || KEY);
}

// ---- one world: env with fakes, and a call through the real router
export function makeWorld(opts) {
  opts = opts || {};
  const W = loadWorker();
  const d = opts.d || makeDb(opts.db);
  const ns = opts.ns || makeNamespace(opts.budget);
  const env = Object.assign({ DB: d.DB, CLAUDE_BUDGET: ns, FIREBASE_PROJECT_ID: "test", MCP_ENABLED: "1", MCP_PUBLIC_ORIGIN: ORIGIN, MCP_TOKEN_KEY: KEY }, opts.env || {});
  Object.keys(env).forEach(function (k) { if (env[k] === undefined) { delete env[k]; } });
  if (W.MCP_REFUSED && typeof W.MCP_REFUSED.clear === "function") { W.MCP_REFUSED.clear(); }
  const logs = [];
  const world = {
    W: W, env: env, d: d, ns: ns, logs: logs,
    // o: { method, path, origin (the request's own origin), headers, body (string or object), token }
    send: async function (o) {
      o = Object.assign({ method: "POST", path: "/mcp", origin: ORIGIN, headers: {} }, o || {});
      const headers = Object.assign({}, o.headers);
      if (o.token !== undefined && o.token !== null) { headers.Authorization = "Bearer " + o.token; }
      if (o.body !== undefined && headers["Content-Type"] === undefined) { headers["Content-Type"] = "application/json"; }
      const init = { method: o.method, headers: headers };
      if (o.body !== undefined) { init.body = typeof o.body === "string" ? o.body : JSON.stringify(o.body); }
      const realLog = console.log, realErr = console.error;
      console.log = function (...a) { logs.push(a.join(" ")); };
      console.error = function (...a) { logs.push(a.join(" ")); };
      let res = null, thrown = null;
      const waits = [];
      try { res = await W.handleFetch(new Request(o.origin + o.path, init), env, { waitUntil: function (p) { waits.push(p); } }); await Promise.all(waits); }
      catch (e) { thrown = e; }
      finally { console.log = realLog; console.error = realErr; }
      if (thrown) { return { status: 0, thrown: thrown, text: "", json: null, headers: new Headers() }; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) { json = null; }
      return { status: res.status, text: text, json: json, headers: res.headers };
    },
    rpc: function (method, params, token, id) {
      const body = { jsonrpc: "2.0", method: method };
      if (id !== null) { body.id = id === undefined ? 1 : id; }
      if (params !== undefined) { body.params = params; }
      return world.send({ body: body, token: token });
    }
  };
  return world;
}

export function makeChecker() {
  const state = { pass: 0, fail: 0 };
  state.ok = function (c, m, d) { console.log((c ? "PASS  " : "FAIL  ") + m + (c ? "" : (d !== undefined ? "  -> " + (typeof d === "string" ? d : JSON.stringify(d)) : ""))); if (c) { state.pass++; } else { state.fail++; } };
  state.done = function () { console.log("\n" + state.pass + " passed, " + state.fail + " failed"); process.exit(state.fail ? 1 : 0); };
  return state;
}
