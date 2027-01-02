// Apex connector for Claude: the proof in the real Workers runtime (local workerd).
//
//   node scripts/connector-workerd-proof.mjs
//
// Node allows new Function. The Workers runtime refuses it. A dry run only
// bundles. So this starts the Worker in LOCAL workerd through wrangler and
// talks to it over plain http on 127.0.0.1.
//
// It never uses the repo's wrangler.toml. It writes a temporary config in a
// temporary folder with a made up database name and id, passes the settings
// with --var only, and uses a made up key. Nothing live is touched: no
// --remote, no login, no deploy, no .dev.vars file.
// To the temporary LOCAL database only it applies the schema fixture of the
// app, the two access switch migrations the fixture lacks, and the connector's
// migration. It plants made up businesses there. Then it runs the WHOLE sign in
// flow through the real routes and reads the mcp_rows line of every request.
// It FAILS on any step that read or wrote more rows than its cap (run 2).
// Run 3 adds: a LARGE business (500 leads, one lead with 200 notes and 200
// contacts, 300 events, 300 jobs, 300 estimates with 3 options each, 300 price
// items, 30 people of mixed status) that goes through the real sign in and
// then asks every tool with every area and finances on; a second business
// that asks for the large one's records and cursors; server/discover and
// notifications/cancelled; a refresh with a token signed by the previous key;
// and the scheduled purge, twice. It takes a few minutes: a business may make
// 20 calls in one minute, so the script waits for the next minute when needed.
// Not named test-*: the suite runner skips it.
import { writeFileSync, readFileSync, mkdtempSync, rmSync, readdirSync } from "node:fs";
import { createHash, randomBytes, randomUUID, generateKeyPairSync, createSign } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const WORKER = fileURLToPath(new URL("../worker/index.js", import.meta.url));
const MIGRATION = fileURLToPath(new URL("../migrations/2026-12-07_claude_connector.sql", import.meta.url));
// Actions build: the add only migration of the draft switches and the estimate drafts table.
const ACTIONS_MIGRATION = fileURLToPath(new URL("../migrations/2026-12-08_claude_connector_actions.sql", import.meta.url));
const SCHEMA = fileURLToPath(new URL("./fixtures/live-schema-2026-10-30.sql", import.meta.url));
const ACCESS_MIGRATIONS = [["client_access_off", "../migrations/2026-12-05_client_access_switch.sql"], ["client_login_off", "../migrations/2026-12-05_client_login_off.sql"]];
// Run 3: the one new index on login_people (its file is found by its ending).
const INDEX_MIGRATION = fileURLToPath(new URL("../migrations/" + readdirSync(new URL("../migrations/", import.meta.url)).filter((f) => /^\d{4}-\d{2}-\d{2}_login_people_client_status\.sql$/.test(f))[0], import.meta.url));
// The (client_id, username) index of the owner check's people read.
const NAME_INDEX_MIGRATIONS = readdirSync(new URL("../migrations/", import.meta.url)).filter((f) => /^\d{4}-\d{2}-\d{2}_login_people_client_username\.sql$/.test(f)).map((f) => fileURLToPath(new URL("../migrations/" + f, import.meta.url)));
// The (client_id, role) index of the owner read of a Google sign in.
const ROLE_INDEX_MIGRATIONS = readdirSync(new URL("../migrations/", import.meta.url)).filter((f) => /^\d{4}-\d{2}-\d{2}_login_people_client_role\.sql$/.test(f)).map((f) => fileURLToPath(new URL("../migrations/" + f, import.meta.url)));
// A made up Google sign in: a key pair of this run only. The wrapper answers
// the Worker's certificate read with its public half; nothing goes to Google.
const GOOGLE = generateKeyPairSync("rsa", { modulusLength: 2048 });
const GOOGLE_JWKS = { keys: [Object.assign(GOOGLE.publicKey.export({ format: "jwk" }), { kid: "proof-kid" })] };
function googleToken(email) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = part({ alg: "RS256", kid: "proof-kid" }) + "." + part({ iss: "https://securetoken.google.com/proof-project", aud: "proof-project", sub: "proof-sub", email: email, auth_time: now, iat: now, exp: now + 3600 });
  return head + "." + createSign("RSA-SHA256").update(head).sign(GOOGLE.privateKey).toString("base64url");
}
// Columns the tools read that were added after the schema fixture was taken:
// each file is applied to the temporary local database only when the fixture
// lacks its column.
const COLUMN_MIGRATIONS = [["gm_jobs", "addr_city", "../migrations/2026-11-05_job_address.sql"], ["gm_leads", "paused_until", "../migrations/2026-11-13_lead_reason_pause_finance.sql"]];
const DB_NAME = "connector-proof-db";
// THE CAPS, rows read and rows written per request. This is the proof's own
// copy of the row caps in MCP_LIMITS (worker/index.js), written beside the
// checks on purpose: it is the one allowed place outside MCP_LIMITS. If a
// step is over its cap the code is fixed, never the cap.
const CAPS = { mcp: [45, 0], toolCall: [160, 2], toolAction: [3300, 420], refresh: [45, 0], revoke: [45, 5], request: [30, 3], decision: [50, 2], complete: [30, 14], exchange: [40, 16], card: [40, 0], controls: [20, 3], disconnect: [20, 12], purge: [130, 50] };
// Two tighter checks of this proof: the code exchange keeps a room of at least
// 8 rows under its cap of 40, and no tool call writes more than its one log row.
const EXCHANGE_READ_MOST = 32;
const TOOL_WRITE_MOST = 1;
// Three more numbers of MCP_LIMITS the proof has to know to drive the Worker:
// the calls one business may make in one UTC minute, the purge's cron, and
// the most log rows one purge run deletes.
const BURST_PER_MINUTE = 20;
const PURGE_CRON = "40 7 * * *";
const PURGE_ROWS_PER_RUN = 50;
const CLIENT_ID = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const COOKIE = "__Host-apex_claude_req";
const { mcpSign } = await import(new URL("../worker/mcp/credential.mjs", import.meta.url).href);
const ORIGIN = "https://connector.example";
const KEY = "proof-only-made-up-key-0123456789-abcdefghij";
// A second made up key: for one step the Worker runs with this as its current
// key and KEY as its previous key.
const KEY_NEXT = "proof-only-made-up-next-key-9876543210-zyxwvutsrq";
const KEY_UNKNOWN = "proof-only-made-up-unknown-key-555555-mnopqrstuv";

const probe = spawnSync("wrangler", ["--version"], { encoding: "utf8" });
if (probe.status !== 0) { console.log("NOT RUN  wrangler is not installed here"); process.exit(2); }

let fail = 0;
const ok = (c, m, d) => { console.log((c ? "PASS  " : "FAIL  ") + m + (c ? "" : (d ? "  -> " + d : ""))); if (!c) { fail++; } };

const dir = mkdtempSync(join(tmpdir(), "connector-proof-"));
const persist = mkdtempSync(join(tmpdir(), "connector-proof-state-"));
// A temporary entry file that wraps the Worker: it adds two addresses, used
// only here. One stores a generation in a business's counter object (for the
// planted connections). The Worker itself has no such route.
const entry = join(dir, "entry.mjs");
writeFileSync(entry, [
  "import worker, { ClaudeBudget } from " + JSON.stringify(WORKER) + ";",
  "export { ClaudeBudget };",
  "const realFetch = globalThis.fetch;",
  "globalThis.fetch = (input, init) => String(input && input.url ? input.url : input).startsWith(\"https://www.googleapis.com/service_accounts/\") ? Promise.resolve(new Response(" + JSON.stringify(JSON.stringify(GOOGLE_JWKS)) + ")) : realFetch(input, init);",
  "export default {",
  "  async fetch(request, env, ctx) {",
  "    if (new URL(request.url).pathname === \"/__proof_seed\") {",
  "      const b = await request.json();",
  "      const stub = env.CLAUDE_BUDGET.get(env.CLAUDE_BUDGET.idFromName(\"mcpb:\" + b.businessId));",
  "      return new Response(JSON.stringify(await stub.mcpSetGen(b.gen)));",
  "    }",
  // Run 3: ONE more address, used only here: it calls the Worker's own
  // scheduled handler with the cron it is given and waits for what it started.
  "    if (new URL(request.url).pathname === \"/__proof_cron\") {",
  "      const b = await request.json();",
  "      const waits = [];",
  "      await worker.scheduled({ cron: b.cron }, env, { waitUntil: (p) => { waits.push(p); } });",
  "      await Promise.all(waits);",
  "      return new Response(JSON.stringify({ ran: true, waited: waits.length }));",
  "    }",
  "    if (new URL(request.url).pathname === \"/__proof_cursor\") {",
  "      const b = await request.json();",
  "      const stub = env.CLAUDE_BUDGET.get(env.CLAUDE_BUDGET.idFromName(\"mcp_purge\"));",
  "      return new Response(JSON.stringify(await stub.mcpCursorSet(b.v)));",
  "    }",
  "    return worker.fetch(request, env, ctx);",
  "  }",
  "};",
  ""
].join("\n"));
const config = join(dir, "wrangler.toml");
writeFileSync(config, [
  'name = "connector-proof"',
  "main = " + JSON.stringify(entry),
  'compatibility_date = "2024-09-23"',
  'compatibility_flags = ["nodejs_compat"]',
  "",
  "[[d1_databases]]",
  'binding = "DB"',
  "database_name = " + JSON.stringify(DB_NAME),
  'database_id = "00000000-0000-4000-8000-000000000001"',
  "",
  "[[durable_objects.bindings]]",
  'name = "CLAUDE_BUDGET"',
  'class_name = "ClaudeBudget"',
  "",
  "[[migrations]]",
  'tag = "v1-claude-budget"',
  'new_sqlite_classes = ["ClaudeBudget"]',
  "",
  "[vars]",
  'MCP_ENABLED = "0"',
  'FIREBASE_PROJECT_ID = "proof-project"',
  ""
].join("\n"));

const freePort = () => new Promise((res) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
const children = [];
const stopAll = () => { children.forEach((c) => { try { c.kill("SIGTERM"); } catch (e) { console.log("stop: " + e.name); } }); };
process.on("exit", () => {
  stopAll();
  [dir, persist].forEach((d) => { try { rmSync(d, { recursive: true, force: true }); } catch (e) { console.log("cleanup: " + e.name); } });
});
const wranglerEnv = Object.assign({}, process.env, { WRANGLER_SEND_METRICS: "false", CI: "1" });

// keys: { key, previous } (made up values; previous only for the one step).
async function start(enabled, host, keys) {
  const port = await freePort();
  const key = (keys && keys.key) || KEY;
  const args = ["dev", "--local", "--config", config, "--persist-to", persist, "--host", host || "connector.example", "--upstream-protocol", "https",
    "--port", String(port), "--ip", "127.0.0.1",
    "--var", "MCP_ENABLED:" + enabled, "--var", "MCP_PUBLIC_ORIGIN:" + ORIGIN, "--var", "MCP_TOKEN_KEY:" + key];
  if (keys && keys.previous) { args.push("--var", "MCP_TOKEN_KEY_PREVIOUS:" + keys.previous); }
  const child = spawn("wrangler", args, { cwd: dir, env: wranglerEnv, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  const state = { log: "", port: port, child: child };
  child.stdout.on("data", (d) => { state.log += d; });
  child.stderr.on("data", (d) => { state.log += d; });
  const t0 = Date.now();
  while (!/Ready on/.test(state.log) && Date.now() - t0 < 120000 && child.exitCode === null) { await new Promise((r) => setTimeout(r, 300)); }
  if (!/Ready on/.test(state.log)) {
    console.log("FAIL  workerd did not start: " + state.log.split(KEY_NEXT).join("[key]").split(KEY).join("[key]").slice(-1500));
    process.exit(1);
  }
  return state;
}
async function stop(state) {
  const done = new Promise((r) => state.child.on("close", r));
  state.child.kill("SIGTERM");
  await Promise.race([done, new Promise((r) => setTimeout(r, 8000))]);
}
// The local temporary database only: --local, the temporary config, the same persist folder.
function d1(args) {
  const out = spawnSync("wrangler", ["d1", "execute", DB_NAME, "--local", "--config", config, "--persist-to", persist, "--yes"].concat(args), { cwd: dir, env: wranglerEnv, encoding: "utf8" });
  return { ok: out.status === 0, text: String(out.stdout || "") + String(out.stderr || "") };
}
// Business 1 goes through the whole flow, against a history. Business 2 has a
// planted live connection and is used for the door checks and the daily limit.
const BIZ = "proof_biz_1", OWNER = "proof-owner-1";
const BIZ2 = "proof_biz_2", CONN2 = "proof_conn_2", AIU2 = "proof_aiu_2", OWNER2 = "proof-owner-2";
const sign = (o) => mcpSign(Object.assign({ kind: "a", expiry: Math.floor(Date.now() / 1000) + 600, businessId: BIZ2, connectionId: CONN2, generation: 1 }, o || {}), (o && o.key) || KEY);
async function seed(state, businessId, gen) {
  const res = await fetch("http://127.0.0.1:" + state.port + "/__proof_seed", { method: "POST", body: JSON.stringify({ businessId: businessId, gen: gen }) });
  return res.status === 200;
}
// One request to the local Worker. o: { headers, json, form, token, cookie }.
async function http(state, method, path, o) {
  o = o || {};
  const headers = Object.assign({}, o.headers || {});
  let body;
  if (o.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(o.json); }
  if (o.form !== undefined) { headers["Content-Type"] = "application/x-www-form-urlencoded"; body = Object.keys(o.form).map((k) => k + "=" + encodeURIComponent(o.form[k])).join("&"); }
  if (o.token) { headers.Authorization = "Bearer " + o.token; }
  if (o.cookie) { headers.Cookie = o.cookie; }
  const res = await fetch("http://127.0.0.1:" + state.port + path, { method: method, headers: headers, body: body, redirect: "manual" });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { json = null; }
  return { status: res.status, text: text, json: json, headers: res.headers };
}
const send = (state, method, body, headers, token) => http(state, method, "/mcp", { json: body, headers: headers || {}, token: token });
const post = (state, body, headers, token) => send(state, "POST", body, headers, token);
const show = (label, r) => console.log("      " + label + " -> " + r.status + " " + r.text.replace(/apxai_[A-Za-z0-9_.-]+/g, "apxai_[hidden]").slice(0, 300));
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const rowLines = (state) => (state.log.match(/mcp_rows \d+ \d+ \d+/g) || []).map((l) => l.split(" ").slice(1).map(Number));
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const cron = (state, name) => http(state, "POST", "/__proof_cron", { json: { cron: name } });
// A business may make BURST_PER_MINUTE calls in one UTC minute. Before a call
// the script counts for itself and waits for the next minute when it is near.
const minuteCalls = new Map();
async function nextMinute() {
  await sleep(60000 - (Date.now() % 60000) + 1500);
}
async function pace(biz) {
  const minute = Math.floor(Date.now() / 60000);
  let cur = minuteCalls.get(biz);
  if (!cur || cur.minute !== minute) { cur = { minute: minute, n: 0 }; }
  if (cur.n >= BURST_PER_MINUTE - 4 || Date.now() % 60000 > 52000) {
    await nextMinute();
    cur = { minute: Math.floor(Date.now() / 60000), n: 0 };
  }
  cur.n++;
  minuteCalls.set(biz, cur);
}
// What a stopped Worker's output must not hold.
function logChecks(state, label) {
  const leaked = state.log.indexOf(KEY) !== -1 || state.log.indexOf(KEY_NEXT) !== -1 || /apxai_/.test(state.log) || state.log.indexOf(SESSION) !== -1 || state.log.indexOf(SESSION_BIG) !== -1;
  ok(!leaked, label + ": the Worker's output holds neither a key, a credential nor a session");
  ok(!/Uncaught|Unhandled|\b5\d\d\b Internal/.test(state.log), label + ": the Worker logged no uncaught error");
  ok(!/Code generation from strings disallowed|EvalError/.test(state.log), label + ": workerd logged no refusal of new Function");
}

// ---- 1. the flag off: 404 on every connector route
let w = await start("0");
let r = await post(w, PING);
show("flag off", r);
ok(r.status === 404, "flag off: POST /mcp answers 404", String(r.status));
r = await post(w, PING, null, await sign());
ok(r.status === 404, "flag off with a rightly signed credential: still 404", String(r.status));
for (const [method, path] of [["GET", "/.well-known/oauth-protected-resource"], ["GET", "/.well-known/oauth-protected-resource/mcp"], ["GET", "/.well-known/oauth-authorization-server"], ["GET", "/oauth/authorize"], ["GET", "/oauth/complete"], ["POST", "/oauth/token"]]) {
  r = await http(w, method, path, method === "POST" ? { form: { grant_type: "refresh_token" } } : {});
  ok(r.status === 404, "flag off: " + method + " " + path + " answers 404", String(r.status));
}
r = await cron(w, PURGE_CRON);
await sleep(800);
ok(r.status === 200 && r.json && r.json.ran === true && rowLines(w).length === 0 && !/purge_failed|mcp_purge/.test(w.log), "flag off: the purge's cron tick does nothing at all (no statement, no line)", r.status + " " + r.text.slice(0, 80));
await stop(w);

// ---- 2. a wrong host: 404 (the same Worker, reached under another host name)
w = await start("1", "other.example");
r = await post(w, PING, null, await sign());
ok(r.status === 404, "a wrong host: 404", String(r.status));
r = await http(w, "GET", "/oauth/authorize");
ok(r.status === 404, "a wrong host: /oauth/authorize is 404 too", String(r.status));
await stop(w);

// ---- 3. the temporary local database: the app's tables, the connector's tables, made up rows
let x = d1(["--file", SCHEMA]);
ok(x.ok, "the app's schema fixture applies to the temporary local database", x.text.slice(-400));
const fixtureText = readFileSync(SCHEMA, "utf8");
for (const [table, file] of ACCESS_MIGRATIONS) {
  if (fixtureText.indexOf("CREATE TABLE " + table + " ") === -1 && fixtureText.indexOf("CREATE TABLE IF NOT EXISTS " + table + " ") === -1) {
    x = d1(["--file", fileURLToPath(new URL(file, import.meta.url))]);
    ok(x.ok, "the fixture lacks " + table + ": its migration applies to the temporary local database", x.text.slice(-400));
  }
}
for (const [table, column, file] of COLUMN_MIGRATIONS) {
  x = d1(["--json", "--command", "SELECT COUNT(*) AS n FROM pragma_table_info('" + table + "') WHERE name = '" + column + "'"]);
  let has = -1;
  try { has = JSON.parse(x.text.slice(x.text.indexOf("[")))[0].results[0].n; } catch (e) { has = -1; }
  ok(has === 0 || has === 1, "the temporary local database says whether " + table + " has the column " + column, x.text.slice(-300));
  if (has === 0) {
    x = d1(["--file", fileURLToPath(new URL(file, import.meta.url))]);
    ok(x.ok, "the fixture lacks " + table + "." + column + ": its migration applies to the temporary local database", x.text.slice(-400));
  }
}
x = d1(["--file", MIGRATION]);
ok(x.ok, "the connector's migration applies to the temporary local database", x.text.slice(-400));
x = d1(["--file", ACTIONS_MIGRATION]);
ok(x.ok, "the actions migration applies after it", x.text.slice(-400));
x = d1(["--file", INDEX_MIGRATION]);
ok(x.ok, "the new index file applies to the temporary local database", x.text.slice(-400));
for (const file of ROLE_INDEX_MIGRATIONS) {
  x = d1(["--file", file]);
  ok(x.ok, "the role index file applies to the temporary local database", x.text.slice(-400));
}
for (const file of NAME_INDEX_MIGRATIONS) {
  x = d1(["--file", file]);
  ok(x.ok, "the username index file applies to the temporary local database", x.text.slice(-400));
}
const AT = new Date().toISOString();
const SESSION = "capt_" + randomBytes(20).toString("hex");            // made up, local only
const SESSION_BIG = "capt_" + randomBytes(20).toString("hex");        // made up, local only
const sha = (t) => createHash("sha256").update(t).digest("hex");
const q = (v) => "'" + String(v).replace(/'/g, "''") + "'";
const plantSql = [];
for (const [biz, owner] of [[BIZ, OWNER], [BIZ2, OWNER2]]) {
  plantSql.push("INSERT INTO clients (id, name, owners, status, language) VALUES (" + q(biz) + ", " + q("Proof " + biz) + ", 'Proof Owner', 'active', 'en');");
  plantSql.push("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (" + q(owner) + ", " + q(biz) + ", 'x', 0, 'client', NULL);");
}
// A fresh owner session of business 1 (created_at is the database's own now).
plantSql.push("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (" + q(sha(SESSION)) + ", " + q(BIZ) + ", " + q(OWNER) + ", " + q(new Date(Date.now() + 3600000).toISOString()) + ");");
// The history of business 1: 40 ended assistant rows with 40 revoked
// connections, 40 access history rows, 20 people rows.
for (let i = 1; i <= 40; i++) {
  const day = "2026-0" + (1 + (i % 9)) + "-" + String(1 + (i % 27)).padStart(2, "0") + "T10:00:00.000Z";
  plantSql.push("INSERT INTO ai_users (id, client_id, status, created_at, updated_at) VALUES (" + q("old_aiu_" + i) + ", " + q(BIZ) + ", 'ended', " + q(day) + ", " + q(day) + ");");
  plantSql.push("INSERT INTO ai_connections (id, ai_user_id, client_id, approver_kind, approver_key, approver_person_id, resource, redirect_uri, approved_at, exchanged_at, revoked_at, revoked_reason, token_gen) VALUES (" +
    [q("old_conn_" + i), q("old_aiu_" + i), q(BIZ), "'login'", q(OWNER), "'proof_person_1'", q(ORIGIN + "/mcp"), q(REDIRECT), q(day), q(day), q(day), "'disconnect'", i].join(", ") + ");");
  plantSql.push("INSERT INTO client_access_history (id, client_id, action, at, by, source) VALUES (" + q("proof_hist_" + i) + ", " + q(BIZ) + ", " + (i % 2 ? "'off'" : "'on'") + ", " + q(day) + ", 'proof', 'staff');");
}
for (let i = 1; i <= 20; i++) {
  plantSql.push("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES (" + q("proof_person_" + i) + ", " + q(BIZ) + ", " + (i === 1 ? "'client'" : "'staff'") + ", " + q("Proof Person " + i) + ", " +
    q("+1555000" + String(1000 + i)) + ", " + q(i === 1 ? OWNER : "proof-staff-" + i) + ", 'active');");
}
// One completed, never exchanged connection with its pending assistant row.
plantSql.push("INSERT INTO ai_users (id, client_id, status, created_at, updated_at) VALUES ('pending_aiu', " + q(BIZ) + ", 'pending', " + q(AT) + ", " + q(AT) + ");");
plantSql.push("INSERT INTO ai_connections (id, ai_user_id, client_id, approver_kind, approver_key, approver_person_id, resource, redirect_uri, code_challenge, approved_at, token_gen) VALUES ('pending_conn', 'pending_aiu', " +
  [q(BIZ), "'login'", q(OWNER), "'proof_person_1'", q(ORIGIN + "/mcp"), q(REDIRECT), "'x'", q(AT), 0].join(", ") + ");");
// Business 2: a live connection of generation 1, the price list on.
plantSql.push("INSERT INTO ai_users (id, client_id, prices_on, status, created_at, updated_at) VALUES (" + [q(AIU2), q(BIZ2), 1, "'active'", q(AT), q(AT)].join(", ") + ");");
plantSql.push("INSERT INTO ai_connections (id, ai_user_id, client_id, approver_kind, approver_key, resource, redirect_uri, approved_at, exchanged_at, token_gen) VALUES (" +
  [q(CONN2), q(AIU2), q(BIZ2), "'login'", q(OWNER2), q(ORIGIN + "/mcp"), q(REDIRECT), q(AT), q(AT), 1].join(", ") + ");");
// ---- run 3: the LARGE business, with 30 people rows. Its owner asks and allows
// in section 12; its tool calls use a planted live connection that names the
// approver's own person row.
const BIG = "proof_big", OWNER_BIG = "proof-owner-big", CONN_BIG = "proof_conn_big", AIU_BIG = "proof_aiu_big";
const TWIN = "proof_twin", OWNER_TWIN = "proof-owner-twin", CONN_T = "proof_conn_twin", AIU_T = "proof_aiu_twin";
const GONE = "proof_gone";
const ids = (n) => Array.from({ length: n }, () => randomUUID());
const pad = (n, w) => String(n).padStart(w || 3, "0");
const dayPlus = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const stampAt = (i) => new Date(Date.UTC(2026, 9, 1) + i * 3600000).toISOString().slice(0, 19).replace("T", " ");
const made = {};
function plantBusiness(biz, owner, size) {
  const m = { leads: ids(size.leads), events: ids(size.events), jobs: ids(size.jobs), estimates: ids(size.estimates), prices: ids(size.prices) };
  made[biz] = m;
  plantSql.push("INSERT INTO clients (id, name, owners, status, language) VALUES (" + q(biz) + ", " + q("Proof " + biz) + ", 'Proof Owner', 'active', 'en');");
  plantSql.push("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (" + q(owner) + ", " + q(biz) + ", 'x', 0, 'client', NULL);");
  m.leads.forEach((id, i) => {
    const stage = i % 10 === 3 ? "fechado" : (i % 10 === 7 ? "perdido" : "novo_lead");
    plantSql.push("INSERT INTO gm_leads (id, client_id, cliente, estagio, data_lead, created_at, valor, servico, proxima_acao) VALUES (" + [q(id), q(biz), q("Customer " + pad(i)), q(stage), q("2026-11-" + pad(1 + (i % 28), 2)), q(stampAt(i)), 1000 + i, "'Roof'", "'Call back'"].join(", ") + ");");
  });
  for (let i = 0; i < size.notes; i++) {
    plantSql.push("INSERT INTO gm_notes (id, client_id, parent_type, parent_id, body, created_by, created_at) VALUES (" + [q(randomUUID()), q(biz), "'lead'", q(m.leads[0]), q("Note " + pad(i) + " of the busy lead"), "'Pat'", q(stampAt(i))].join(", ") + ");");
    plantSql.push("INSERT INTO gm_lead_contacts (id, lead_id, client_id, method, result, notes, logged_at, logged_by) VALUES (" + [q(randomUUID()), q(m.leads[0]), q(biz), "'Phone call'", "'Answered'", q("Contact " + pad(i)), q(stampAt(i)), "'Pat'"].join(", ") + ");");
  }
  m.events.forEach((id, i) => {
    plantSql.push("INSERT INTO gm_events (id, client_id, event_type, title, event_date, start_time, end_time, all_day) VALUES (" + [q(id), q(biz), "'visita_tecnica'", q("Visit " + pad(i)), q(dayPlus(i % 60)), "'09:00'", "'10:00'", 0].join(", ") + ");");
  });
  m.jobs.forEach((id, i) => {
    plantSql.push("INSERT INTO gm_jobs (id, client_id, obra, status, inicio, prazo_previsto) VALUES (" + [q(id), q(biz), q("Job " + pad(i)), "'Em andamento'", "'2026-11-01'", "'2027-01-15'"].join(", ") + ");");
  });
  m.estimates.forEach((id, i) => {
    plantSql.push("INSERT INTO gm_estimates (id, client_id, lead_id, number, revision, status, mode, job_name, customer_name, valid_until, created_at, public_token) VALUES (" +
      [q(id), q(biz), q(m.leads[i % m.leads.length]), q("EST-" + pad(i + 1, 4)), 1, "'sent'", "'tiers'", q("Estimate " + pad(i)), q("Customer " + pad(i)), "'2027-01-31'", q(stampAt(i)), q("tok_" + randomUUID())].join(", ") + ");");
    ["good", "better", "best"].forEach((tier, k) => {
      plantSql.push("INSERT INTO gm_estimate_options (id, estimate_id, tier, label, sort_order, subtotal_cents, discount_cents, total_cents) VALUES (" + [q(randomUUID()), q(id), q(tier), q(tier), k, 100000 * (k + 1), 0, 100000 * (k + 1)].join(", ") + ");");
    });
  });
  m.prices.forEach((id, i) => {
    plantSql.push("INSERT INTO gm_pricing (id, client_id, item, unit, kind, category, description, price, cost_breakdown, sort_order) VALUES (" + [q(id), q(biz), q("Item " + pad(i) + " of " + biz), "'un'", "'product'", "'Roofing'", "'A thing'", 100 + i, "'[]'", i].join(", ") + ");");
  });
  for (let i = 1; i <= size.people; i++) {
    const status = i === 1 ? "active" : ["active", "invited", "disabled"][i % 3];
    plantSql.push("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES (" + [q(biz + "_person_" + i), q(biz), i === 1 ? "'client'" : "'staff'", q("Person " + i + " of " + biz), q("+1555" + (biz === BIG ? "1" : "2") + "00" + String(1000 + i)), q(i === 1 ? owner : biz + "-staff-" + i), q(status)].join(", ") + ");");
  }
}
plantBusiness(BIG, OWNER_BIG, { leads: 500, notes: 200, events: 300, jobs: 300, estimates: 300, prices: 300, people: 30 });
plantSql.push("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (" + q(sha(SESSION_BIG)) + ", " + q(BIG) + ", " + q(OWNER_BIG) + ", " + q(new Date(Date.now() + 3600000).toISOString()) + ");");
plantSql.push("INSERT INTO ai_users (id, client_id, leads_on, calendar_on, projects_on, estimates_on, prices_on, finances_on, status, created_at, updated_at) VALUES (" + [q(AIU_BIG), q(BIG), 1, 1, 1, 1, 1, 1, "'active'", q(AT), q(AT)].join(", ") + ");");
plantSql.push("INSERT INTO ai_connections (id, ai_user_id, client_id, approver_kind, approver_key, approver_person_id, resource, redirect_uri, approved_at, exchanged_at, token_gen) VALUES (" +
  [q(CONN_BIG), q(AIU_BIG), q(BIG), "'login'", q(OWNER_BIG), q(BIG + "_person_1"), q(ORIGIN + "/mcp"), q(REDIRECT), q(AT), q(AT), 1].join(", ") + ");");
// Actions build: the large business also lets the assistant draft (leads, calendar, estimates) and has its document settings done.
plantSql.push("UPDATE ai_users SET leads_draft = 1, calendar_draft = 1, estimates_draft = 1 WHERE id = " + q(AIU_BIG) + ";");
plantSql.push("INSERT INTO gm_doc_settings (client_id, license_numbers, setup_completed_at) VALUES (" + q(BIG) + ", '[\"CGC-PROOF\"]', " + q(AT) + ");");
const GOOGLE_BIG = "owner-big@proof.test";
plantSql.push("INSERT INTO users (email, role, display_name, client_id) VALUES (" + [q(GOOGLE_BIG), "'client'", "'Proof Owner'", q(BIG)].join(", ") + ");");
// The second business. Every record id of the app is a primary key of its
// table, so two businesses cannot hold the same id: this one has its own
// records, and it ASKS for the large business's ids and cursors. Its finances
// switch is OFF, so its calls run the other statement of each money tool (the
// large business, with finances on, runs the first).
plantBusiness(TWIN, OWNER_TWIN, { leads: 5, notes: 2, events: 5, jobs: 5, estimates: 5, prices: 5, people: 1 });
plantSql.push("INSERT INTO ai_users (id, client_id, leads_on, calendar_on, projects_on, estimates_on, prices_on, finances_on, status, created_at, updated_at) VALUES (" + [q(AIU_T), q(TWIN), 1, 1, 1, 1, 1, 0, "'active'", q(AT), q(AT)].join(", ") + ");");
plantSql.push("INSERT INTO ai_connections (id, ai_user_id, client_id, approver_kind, approver_key, resource, redirect_uri, approved_at, exchanged_at, token_gen) VALUES (" +
  [q(CONN_T), q(AIU_T), q(TWIN), "'login'", q(OWNER_TWIN), q(ORIGIN + "/mcp"), q(REDIRECT), q(AT), q(AT), 1].join(", ") + ");");
// A business that is gone (no clients row) with 60 log rows older than 30
// days, and 5 old log rows of business 2, which still exists.
for (let i = 1; i <= 60; i++) {
  plantSql.push("INSERT INTO ai_action_log (client_id, seq, at, tool, result) VALUES (" + [q(GONE), i, q("2026-01-" + pad(1 + (i % 28), 2) + "T10:00:00.000Z"), "'list_calendar'", "'ok'"].join(", ") + ");");
}
for (let i = 1; i <= 5; i++) {
  plantSql.push("INSERT INTO ai_action_log (client_id, seq, at, tool, result) VALUES (" + [q(BIZ2), i, q("2026-01-0" + i + "T10:00:00.000Z"), "'list_calendar'", "'ok'"].join(", ") + ");");
}
const plantFile = join(dir, "plant.sql");
writeFileSync(plantFile, plantSql.join("\n") + "\n");
x = d1(["--file", plantFile]);
ok(x.ok, "the made up rows are planted: two businesses with an owner login, a fresh owner session, and for business 1 a history of 40 revoked connections, 40 ended assistant rows, 40 access history rows, 20 people rows and one never exchanged connection", x.text.slice(-600));
ok(x.ok, "and for run 3: the large business (500 leads, one with 200 notes and 200 contacts, 300 events, 300 jobs, 300 estimates with 3 options each, 300 price items, 30 people of mixed status, a live connection with every area on), the second business with a live connection, and a gone business with 60 old log rows", x.text.slice(-600));

// ---- 4. the flag on
w = await start("1");
const CHALLENGE = 'Bearer resource_metadata="' + ORIGIN + '/.well-known/oauth-protected-resource/mcp"';
// wrangler's local proxy rewrites the Worker's own origin inside answer headers
// to the local address it listens on. The Worker sent CHALLENGE (pinned by
// scripts/test-connector-door.mjs); what arrives here names the local address.
const is401 = (a) => a.status === 401 && a.text === "" &&
  (a.headers.get("WWW-Authenticate") === CHALLENGE || a.headers.get("WWW-Authenticate") === CHALLENGE.replace(ORIGIN, "http://127.0.0.1:" + w.port));

// One step of the flow. cap: [rows read, rows written], or null for a step
// that must not touch the database. Every step that touches the database must
// print exactly ONE mcp_rows line. The numbers are printed and checked.
const measured = [];
let lastRows = null;   // [statements, rows read, rows written] of the last step that touched the database
async function step(label, cap, go) {
  lastRows = null;
  await sleep(150);
  const before = rowLines(w).length;
  const out = await go();
  const want = cap ? 1 : 0;
  const t0 = Date.now();
  while (rowLines(w).length < before + want && Date.now() - t0 < 5000) { await sleep(100); }
  await sleep(cap ? 150 : 500);
  const lines = rowLines(w).slice(before);
  if (!cap) {
    ok(lines.length === 0, label + ": the database is not touched (no mcp_rows line)", JSON.stringify(lines));
    measured.push([label, "no statement", "", ""]);
    return out;
  }
  ok(lines.length === 1, label + ": exactly one mcp_rows line", JSON.stringify(lines));
  if (lines.length === 1) {
    const [st, read, written] = lines[0];
    lastRows = lines[0];
    measured.push([label, st + " statements", read + " read (cap " + cap[0] + ")", written + " written (cap " + cap[1] + ")"]);
    ok(read <= cap[0] && written <= cap[1], label + ": " + st + " statements, " + read + " rows read (cap " + cap[0] + "), " + written + " rows written (cap " + cap[1] + ")", "OVER THE CAP");
  }
  return out;
}
const VERIFIER = randomBytes(32).toString("base64url");
const authorizeQuery = (state) => "?response_type=code&client_id=" + encodeURIComponent(CLIENT_ID) + "&redirect_uri=" + encodeURIComponent(REDIRECT) + "&state=" + state +
  "&code_challenge=" + createHash("sha256").update(VERIFIER).digest("base64url") + "&code_challenge_method=S256&resource=" + encodeURIComponent(ORIGIN + "/mcp") + "&scope=apex";
const cookieOf = (res) => { const m = new RegExp(COOKIE + "=([A-Za-z0-9_-]{43})").exec(String(res.headers.get("set-cookie") || "")); return m ? m[1] : ""; };
const pathOf = (url) => { const u = new URL(url); return u.pathname + u.search; };
const tokenForm = (code) => ({ grant_type: "authorization_code", client_id: CLIENT_ID, redirect_uri: REDIRECT, code: code, code_verifier: VERIFIER });
const refreshForm = (t) => ({ grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: t });
const isGrant = (a) => a.status === 400 && a.text === '{"error":"invalid_grant"}';

// The flow up to the owner's Allow. n names the round in the printed steps.
// who: { session, biz } (business 1 when left out).
async function toAllow(n, who) {
  const session = (who && who.session) || SESSION;
  const biz = (who && who.biz) || BIZ;
  const tag = "round " + n + ": ";
  const state = "proof-state-" + n;
  const a = await step(tag + "GET /oauth/authorize", null, () => http(w, "GET", "/oauth/authorize" + authorizeQuery(state)));
  const to = String(a.headers.get("location") || "");
  const frag = new URLSearchParams(to.slice(to.indexOf("#") + 1));
  const cookieValue = cookieOf(a);
  ok(a.status === 302 && to.indexOf("https://apex.resonateai.online/claude-approve.html#p=") === 0 && cookieValue.length === 43, tag + "authorize answers 302 to the approval page with the request blob in the fragment, and sets the cookie", a.status + " " + to.slice(0, 80));
  const created = await step(tag + "POST /api/claude/requests", CAPS.request, () => http(w, "POST", "/api/claude/requests", { json: { p: frag.get("p"), g: frag.get("g") }, token: session }));
  ok(created.status === 200 && created.json && /^[A-Za-z0-9_-]{43}$/.test(String(created.json.id)) && created.json.business_name === "Proof " + biz, tag + "the owner's request is created", created.status + " " + created.text.slice(0, 200));
  const id = created.json ? created.json.id : "";
  const allowed = await step(tag + "POST /api/claude/requests/:id/decision (Allow)", CAPS.decision, () => http(w, "POST", "/api/claude/requests/" + id + "/decision", { json: { allow: true }, token: session }));
  ok(allowed.status === 200 && allowed.json && String(allowed.json.complete).indexOf(ORIGIN + "/oauth/complete?req=" + id + "&t=apxai_") === 0, tag + "Allow answers the address to complete", String(allowed.status));
  return { id: id, state: state, completePath: allowed.json ? pathOf(allowed.json.complete) : "/oauth/complete", cookie: COOKIE + "=" + cookieValue };
}
// The flow up to the code.
async function toCode(n, checks, who) {
  const tag = "round " + n + ": ";
  const { id, state, completePath, cookie } = await toAllow(n, who);
  if (checks) {
    const wrongTicket = completePath.slice(0, -2) + (completePath.slice(-2, -1) === "A" ? "B" : "A") + completePath.slice(-1);
    let bad = await step(tag + "GET /oauth/complete with a wrong ticket", null, () => http(w, "GET", wrongTicket, { cookie: cookie }));
    ok(bad.status === 400 && bad.headers.get("location") === null && /not started in this browser/.test(bad.text), "a wrong ticket fails: the local page, no redirect", String(bad.status));
    bad = await step(tag + "GET /oauth/complete with no cookie", null, () => http(w, "GET", completePath));
    ok(bad.status === 400 && bad.headers.get("location") === null && /not started in this browser/.test(bad.text), "a missing cookie fails: the local page, no redirect", String(bad.status));
  }
  const done = await step(tag + "GET /oauth/complete", CAPS.complete, () => http(w, "GET", completePath, { cookie: cookie }));
  const back = String(done.headers.get("location") || "");
  const code = back.indexOf(REDIRECT + "?") === 0 ? new URL(back).searchParams.get("code") : "";
  ok(done.status === 302 && /^apxai_/.test(String(code)) && new URL(back || "https://x.invalid/").searchParams.get("state") === state, tag + "complete answers 302 to the one return address with the code and the state", done.status + " " + back.slice(0, 60));
  return { id: id, code: code };
}
async function exchange(n, code) {
  const t = await step("round " + n + ": POST /oauth/token (code exchange)", CAPS.exchange, () => http(w, "POST", "/oauth/token", { form: tokenForm(code) }));
  ok(t.status === 200 && t.json && /^apxai_/.test(String(t.json.access_token)) && /^apxai_/.test(String(t.json.refresh_token)) && t.json.expires_in === 600 && t.json.token_type === "Bearer", "round " + n + ": the code is exchanged for an access token and a refresh token", String(t.status));
  ok(lastRows !== null && lastRows[1] <= EXCHANGE_READ_MOST, "round " + n + ": the code exchange read at most " + EXCHANGE_READ_MOST + " rows (a room of at least 8 under its cap of " + CAPS.exchange[0] + ")", lastRows ? String(lastRows[1]) : "no line");
  return t.json || {};
}

// ---- 5. the WHOLE flow through the real routes, for the business with a history
let meta = await http(w, "GET", "/.well-known/oauth-authorization-server");
ok(meta.status === 200 && meta.json && meta.json.code_challenge_methods_supported.join() === "S256" && meta.json.registration_endpoint === undefined, "the server metadata is served, S256 only, with no registration endpoint", String(meta.status));
meta = await http(w, "GET", "/.well-known/oauth-protected-resource/mcp");
ok(meta.status === 200 && meta.json && Array.isArray(meta.json.authorization_servers), "the resource metadata is served", String(meta.status));
const one = await toCode(1, true);
const tokens1 = await exchange(1, one.code);
r = await step("round 1: POST /mcp with the access token", CAPS.mcp, () => post(w, PING, null, tokens1.access_token));
ok(r.status === 200, "a call to /mcp with the access token is answered", String(r.status));
const refreshed = await step("round 1: POST /oauth/token (refresh)", CAPS.refresh, () => http(w, "POST", "/oauth/token", { form: refreshForm(tokens1.refresh_token) }));
ok(refreshed.status === 200 && refreshed.json && refreshed.json.refresh_token !== tokens1.refresh_token, "the refresh answers a new access token and a new refresh token", String(refreshed.status));
r = await step("round 1: the old refresh token again within 60 seconds", CAPS.refresh, () => http(w, "POST", "/oauth/token", { form: refreshForm(tokens1.refresh_token) }));
ok(r.status === 429 && r.text === '{"error":"temporarily_unavailable"}' && r.headers.get("Retry-After") === "5", "the token just replaced answers 429 and nothing changes", r.status + " " + r.text);
r = await step("round 1: POST /mcp with the newest access token", CAPS.mcp, () => post(w, PING, null, refreshed.json.access_token));
ok(r.status === 200, "the connection still works after that 429", String(r.status));
r = await step("round 1: GET /api/clients/:id/claude (the card)", CAPS.card, () => http(w, "GET", "/api/clients/" + BIZ + "/claude", { token: SESSION }));
ok(r.status === 200 && r.json && r.json.enabled === true && r.json.connected === true && r.json.approver_name === "Proof Person 1" && Object.keys(r.json.switches).every((k) => r.json.switches[k] === false), "the owner's card shows the connection with every switch off", r.text.slice(0, 200));
r = await step("round 1: PUT /api/clients/:id/claude/controls (ons)", CAPS.controls, () => http(w, "PUT", "/api/clients/" + BIZ + "/claude/controls", { json: { leads: true, calendar: true, prices: true }, token: SESSION }));
ok(r.status === 200 && r.text === '{"ok":true}', "the owner saves three switches on", r.status + " " + r.text);
r = await step("round 1: PUT /api/clients/:id/claude/controls (offs and ons)", CAPS.controls, () => http(w, "PUT", "/api/clients/" + BIZ + "/claude/controls", { json: { leads: false, calendar: false, projects: true, estimates: true }, token: SESSION }));
ok(r.status === 200 && r.text === '{"ok":true}', "the owner saves a mixed set of switches", r.status + " " + r.text);
r = await step("round 1: POST /mcp, tools/call with the area on", CAPS.toolCall, () => post(w, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "list_price_list", arguments: {} } }, null, refreshed.json.access_token));
ok(r.status === 200 && r.json && r.json.result && r.json.result.isError !== true && Array.isArray(r.json.result.structuredContent.items) && r.json.result.structuredContent.items.length === 0 && lastRows !== null && lastRows[2] <= TOOL_WRITE_MOST,
  "the switch the owner turned on reaches the tool: a real answer (this business has no price items) and one log row", r.text.slice(0, 200));
r = await step("round 1: DELETE /api/clients/:id/claude/connection (Disconnect)", CAPS.disconnect, () => http(w, "DELETE", "/api/clients/" + BIZ + "/claude/connection", { token: SESSION }));
ok(r.status === 200 && r.text === '{"ok":true}', "the owner disconnects", r.status + " " + r.text);
r = await step("round 1: POST /mcp after Disconnect", null, () => post(w, PING, null, refreshed.json.access_token));
ok(is401(r), "a call after Disconnect is 401", String(r.status));
r = await step("round 1: refresh after Disconnect", null, () => http(w, "POST", "/oauth/token", { form: refreshForm(refreshed.json.refresh_token) }));
ok(isGrant(r), "a refresh after Disconnect is invalid_grant", r.status + " " + r.text);

// ---- 6. the same code a second time revokes
const two = await toCode(2, false);
const tokens2 = await exchange(2, two.code);
r = await step("round 2: the same code a second time", [CAPS.exchange[0], CAPS.revoke[1]], () => http(w, "POST", "/oauth/token", { form: tokenForm(two.code) }));
ok(isGrant(r), "the same code a second time is invalid_grant", r.status + " " + r.text);
r = await step("round 2: POST /mcp after the replay", null, () => post(w, PING, null, tokens2.access_token));
ok(is401(r), "and its connection is revoked: the access token of the first exchange is 401", String(r.status));

// ---- 7. an old refresh token after a second rotation revokes
const three = await toCode(3, false);
const tokens3 = await exchange(3, three.code);
const rot1 = await step("round 3: first rotation", CAPS.refresh, () => http(w, "POST", "/oauth/token", { form: refreshForm(tokens3.refresh_token) }));
const rot2 = await step("round 3: second rotation", CAPS.refresh, () => http(w, "POST", "/oauth/token", { form: refreshForm(rot1.json ? rot1.json.refresh_token : "") }));
ok(rot1.status === 200 && rot2.status === 200, "two rotations in a row work", rot1.status + " " + rot2.status);
r = await step("round 3: the first refresh token after the second rotation", CAPS.revoke, () => http(w, "POST", "/oauth/token", { form: refreshForm(tokens3.refresh_token) }));
ok(isGrant(r), "an old refresh token after a second rotation is invalid_grant", r.status + " " + r.text);
r = await step("round 3: POST /mcp after the reuse", null, () => post(w, PING, null, rot2.json ? rot2.json.access_token : ""));
ok(is401(r), "and its connection is revoked: the newest access token is 401", String(r.status));
r = await step("round 3: the card after the reuse", CAPS.card, () => http(w, "GET", "/api/clients/" + BIZ + "/claude", { token: SESSION }));
ok(r.status === 200 && r.json && r.json.connected === false, "the owner's card shows not connected", r.text.slice(0, 120));

// ---- 7b. the cookie of another browser with the owner's real ticket: it
// fails, creates nothing, and the ticket is used up (it works once).
const four = await toAllow(4);
r = await step("round 4: GET /oauth/complete with the cookie of another browser", [CAPS.complete[0], 0], () => http(w, "GET", four.completePath, { cookie: COOKIE + "=" + randomBytes(32).toString("base64url") }));
ok(r.status === 400 && r.headers.get("location") === null && /not started in this browser/.test(r.text), "the cookie of another browser fails: the local page, no redirect, no row written", String(r.status));
r = await step("round 4: GET /oauth/complete again with the right cookie", null, () => http(w, "GET", four.completePath, { cookie: four.cookie }));
ok(r.status === 400 && r.headers.get("location") === null, "the ticket was used up by that attempt: the owner starts again from Claude", String(r.status));

// ---- 8. the door, on business 2 (a planted live connection of generation 1).
// All of it runs inside one UTC minute, so the limit of one minute is exact.
if (Date.now() % 60000 > 12000) { await nextMinute(); }
const flowLines = rowLines(w).length;
ok(await seed(w, BIZ2, 1), "the generation 1 is stored in the counter object of business 2");
const good = await sign();
let counted = 0;      // calls the business counter has counted
let reachedData = 0;  // calls that reached the database (one mcp_rows line each)
const kinds = [];     // for each of those, in order: "mcp" or "tool"

r = await send(w, "GET", undefined, null, good);
ok(r.status === 405, "GET /mcp: 405", String(r.status));
r = await post(w, [{ jsonrpc: "2.0", id: 1, method: "tools/list" }, PING], null, good);
ok(r.status === 400, "a batch: 400", String(r.status));
r = await post(w, PING);
ok(is401(r), "no credential: 401 with the WWW-Authenticate header", r.status + " [" + r.headers.get("WWW-Authenticate") + "]");
r = await post(w, PING, null, good.slice(0, -2) + (good.slice(-2, -1) === "A" ? "B" : "A") + good.slice(-1));
ok(is401(r), "a forged tag: 401", String(r.status));
r = await post(w, PING, null, await sign({ expiry: Math.floor(Date.now() / 1000) - 5 }));
ok(is401(r), "an expired credential: 401", String(r.status));
r = await post(w, PING, null, await sign({ generation: 0 }));
ok(is401(r), "a credential of an old generation: 401", String(r.status));
r = await post(w, PING, null, await sign({ kind: "r" }));
ok(is401(r), "a refresh token on /mcp: 401", String(r.status));
await sleep(600);
ok(rowLines(w).length === flowLines, "none of the refusals above reached the database (no new mcp_rows line)", String(rowLines(w).length - flowLines));

r = await post(w, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "proof", version: "1" } } }, null, good);
counted++; reachedData++; kinds.push("mcp");
show("initialize", r);
ok(r.status === 200 && r.json && r.json.result && r.json.result.serverInfo.name === "Apex" && r.json.result.protocolVersion === "2025-06-18", "a good credential gets initialize, serverInfo name Apex");
r = await post(w, { jsonrpc: "2.0", id: 2, method: "tools/list" }, null, good);
counted++; reachedData++; kinds.push("mcp");
const names = r.json && r.json.result ? r.json.result.tools.map((t) => t.name) : [];
console.log("      tools/list -> " + r.status + " " + JSON.stringify(names));
ok(r.status === 200 && JSON.stringify(names) === JSON.stringify(["list_leads_needing_attention", "get_lead", "list_calendar", "get_project_status", "list_estimates", "list_price_list",
  // Actions build: the actions and the drafts read follow the six.
  "create_lead", "update_lead", "add_lead_note", "log_lead_follow_up", "create_calendar_entry", "add_project_note", "save_estimate_draft", "get_estimate_drafts", "place_estimate_draft", "create_draft_invoices"]), "tools/list answers exactly the six read names, then the actions");
const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "proof", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
r = await post(w, { jsonrpc: "2.0", id: 3, method: "tools/list", params: { _meta: META } }, { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/list" }, good);
counted++; reachedData++; kinds.push("mcp");
ok(r.status === 200 && r.json && r.json.result && r.json.result.tools.length === 16, "tools/list answers the same sixteen for protocol 2026-07-28");
r = await post(w, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "list_leads_needing_attention", arguments: {} } }, null, good);
counted++; reachedData++; kinds.push("tool");
show("tools/call, area off", r);
ok(r.status === 200 && r.json && r.json.result && r.json.result.isError === true && r.json.result.structuredContent.error === "area_off", "tools/call with the area off answers area_off");
r = await post(w, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "list_price_list", arguments: {} } }, null, good);
counted++; reachedData++; kinds.push("tool");
show("tools/call, area on", r);
ok(r.status === 200 && r.json && r.json.result && r.json.result.isError !== true && Array.isArray(r.json.result.structuredContent.items), "tools/call with the area on answers a real page (no items: this business has none)");
r = await post(w, { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "list_price_list", arguments: { cursor: "not base64url!" } } }, null, good);
counted++; reachedData++; kinds.push("tool");
ok(r.status === 200 && r.json && r.json.result && r.json.result.structuredContent.error === "bad_argument", "a refused argument answers bad_argument (the validator ran in workerd)");
r = await post(w, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "proof_echo", arguments: { text: "hi" } } }, null, good);
counted++; reachedData++; kinds.push("tool");
ok(r.status === 200 && r.json && r.json.result && r.json.result.structuredContent.error === "not_found", "the temporary proof tool is gone: not_found");
// Run 3: two methods answered at the door: counted as calls, no statement.
r = await post(w, { jsonrpc: "2.0", id: 8, method: "server/discover" }, null, good);
counted++;
show("server/discover", r);
ok(r.status === 200 && r.text === '{"jsonrpc":"2.0","id":8,"result":{}}', "server/discover answers an empty result", r.status + " " + r.text.slice(0, 120));
r = await post(w, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 8, reason: "gave up" } }, null, good);
counted++;
ok(r.status === 202 && r.text === "", "notifications/cancelled answers 202 with no body", r.status + " " + r.text.slice(0, 80));

// ---- 9. the limit of one minute of one business: calls up to the 20th pass,
// the 21st is BUSY and asks to try again after one minute. (Run 2 proved the
// daily limit here with 300 calls; with 20 calls a minute that would take a
// quarter of an hour. The daily limits are proved by scripts/test-connector-limits.mjs.)
let wrong = 0;
while (counted < BURST_PER_MINUTE) {
  r = await post(w, PING, null, good);
  counted++; reachedData++; kinds.push("mcp");
  if (r.status !== 200) { wrong++; }
}
ok(wrong === 0, "calls up to the " + BURST_PER_MINUTE + "th of the business in one minute pass (" + counted + " counted)", wrong + " did not");
const isBurst = (a) => a.status === 429 && a.text === '{"error":"busy","message":"Apex is paused for your business for now. Try again in about ten minutes, or tomorrow."}' && a.headers.get("Retry-After") === "60";
r = await post(w, PING, null, good);
show("the 21st call of the minute", r);
ok(isBurst(r), "the 21st call of the business in that minute answers BUSY with Retry-After 60", r.status + " " + r.text + " " + r.headers.get("Retry-After"));
r = await post(w, PING, null, good);
ok(isBurst(r), "and so does the next one");

// ---- 10. the rows every /mcp call of business 2 read and wrote, as the local D1 reported them
await sleep(1500);
const lines = rowLines(w).slice(flowLines);
const maxOf = (i) => lines.reduce((m, l) => Math.max(m, l[i]), 0);
const distinct = [...new Set(lines.map((l) => l.join(" ")))];
console.log("      mcp_rows lines of business 2: " + lines.length + " (one per call that reached the database)");
console.log("      distinct values (statements, rows read, rows written): " + JSON.stringify(distinct));
console.log("      most statements in one call: " + maxOf(0) + ", most rows read: " + maxOf(1) + ", most rows written: " + maxOf(2));
ok(lines.length === reachedData, "every call that reached the database wrote its mcp_rows line (" + reachedData + " expected)", String(lines.length));
const plain = lines.filter((l, i) => kinds[i] === "mcp"), toolLines = lines.filter((l, i) => kinds[i] === "tool");
ok(plain.length > 0 && plain.every((l) => l[0] === 3 && l[1] <= CAPS.mcp[0] && l[2] <= CAPS.mcp[1]), "every call that is not a tool call ran exactly the 3 statements of the full check, read at most " + CAPS.mcp[0] + " rows and wrote none", JSON.stringify(plain.filter((l) => l[0] !== 3 || l[1] > CAPS.mcp[0] || l[2] > 0)));
ok(toolLines.length === 4 && toolLines.every((l) => l[1] <= CAPS.toolCall[0] && l[2] === TOOL_WRITE_MOST), "every tool call read at most " + CAPS.toolCall[0] + " rows and wrote exactly its one log row (a refused one too)", JSON.stringify(toolLines));
ok(lines.some((l) => l[1] > 0), "the local database does report rows read (the numbers are measured, not assumed)", JSON.stringify(distinct));

// ======================================================================
// RUN 3
// ======================================================================
// ---- 12. the people reads of the approval steps (section F3 d).
// The large business has 30 person rows. Its owner (a login) must be able to
// ask and to allow, inside the same caps as a small business.
{
  const a = await http(w, "GET", "/oauth/authorize" + authorizeQuery("proof-state-big"));
  const to = String(a.headers.get("location") || "");
  const frag = new URLSearchParams(to.slice(to.indexOf("#") + 1));
  const created = await step("the large business (30 people rows): POST /api/claude/requests", CAPS.request, () => http(w, "POST", "/api/claude/requests", { json: { p: frag.get("p"), g: frag.get("g") }, token: SESSION_BIG }));
  ok(created.status === 200 && created.json && created.json.business_name === "Proof " + BIG, "a business with 30 people rows: the owner's request is created", created.status + " " + created.text.slice(0, 200));
  const id = created.json ? created.json.id : "";
  const allowed = await step("the large business: POST /api/claude/requests/:id/decision (Allow)", CAPS.decision, () => http(w, "POST", "/api/claude/requests/" + id + "/decision", { json: { allow: true }, token: SESSION_BIG }));
  ok(allowed.status === 200 && allowed.json && String(allowed.json.complete).indexOf(ORIGIN + "/oauth/complete?req=") === 0, "and Allow answers the address to complete", String(allowed.status));
}
x = d1(["--json", "--command", "SELECT (SELECT COUNT(*) FROM login_people WHERE client_id = '" + BIG + "') AS people, (SELECT COUNT(*) FROM login_people WHERE client_id = '" + BIG + "' AND status = 'active') AS active, (SELECT COUNT(*) FROM ai_auth_requests WHERE client_id = '" + BIG + "') AS requests"]);
let peopleRow = null;
try { peopleRow = JSON.parse(x.text.slice(x.text.indexOf("[")))[0].results[0]; } catch (e) { peopleRow = null; }
console.log("      the large business: " + JSON.stringify(peopleRow));
ok(peopleRow && peopleRow.people === 30 && peopleRow.active > 1 && peopleRow.active < 30 && peopleRow.requests === 1, "the large business has 30 people rows of mixed status, and its one request row", JSON.stringify(peopleRow));
// The same business, its owner signed in with Google: the owner is found by
// role, not by username.
{
  const a = await http(w, "GET", "/oauth/authorize" + authorizeQuery("proof-state-google"));
  const to = String(a.headers.get("location") || "");
  const frag = new URLSearchParams(to.slice(to.indexOf("#") + 1));
  const token = googleToken(GOOGLE_BIG);
  const created = await step("the large business, Google sign in: POST /api/claude/requests", CAPS.request, () => http(w, "POST", "/api/claude/requests", { json: { p: frag.get("p"), g: frag.get("g") }, token: token }));
  ok(created.status === 200 && created.json && created.json.business_name === "Proof " + BIG, "Google sign in, 30 people rows: the owner's request is created", created.status + " " + created.text.slice(0, 200));
  const id = created.json ? created.json.id : "";
  const allowed = await step("the large business, Google sign in: POST /api/claude/requests/:id/decision (Allow)", CAPS.decision, () => http(w, "POST", "/api/claude/requests/" + id + "/decision", { json: { allow: true }, token: token }));
  ok(allowed.status === 200 && allowed.json && String(allowed.json.complete).indexOf(ORIGIN + "/oauth/complete?req=") === 0, "Google sign in: Allow answers the address to complete", String(allowed.status));
}
// One more round of business 1, kept for the key change of step 16.
const six = await toCode(6, false);
const tokensSix = await exchange(6, six.code);
ok(await seed(w, BIG, 1), "the generation 1 is stored in the counter object of the large business");

// ---- 13. every tool, on the large business, with every area and finances on
const toolRows = [];
let callId = 100;
// One tool call through the real route. Fails the proof on a wrong status, on
// a row cap, and on more than one row written.
async function tool(label, token, biz, name, args) {
  await pace(biz);
  const answer = await step("tool: " + label, CAPS.toolCall, () => post(w, { jsonrpc: "2.0", id: ++callId, method: "tools/call", params: { name: name, arguments: args || {} } }, null, token));
  if (lastRows) { toolRows.push([label, lastRows[0], lastRows[1], lastRows[2]]); }
  ok(lastRows !== null && lastRows[2] <= TOOL_WRITE_MOST, "tool: " + label + " wrote at most " + TOOL_WRITE_MOST + " row (its log row)", lastRows ? String(lastRows[2]) : "no line");
  const result = answer.json && answer.json.result ? answer.json.result : null;
  return { status: answer.status, error: result && result.isError === true ? String(result.structuredContent && result.structuredContent.error) : "", data: result && result.isError !== true ? result.structuredContent : null, text: answer.text };
}
const good200 = (a) => a.status === 200 && a.error === "" && a.data !== null;
const idsOf = (items) => (items || []).map((i) => i.id);
const allIn = (list, set) => list.length > 0 && list.every((id) => set.has(id));
const setOf = (biz, kind) => new Set(made[biz][kind]);
const T_BIG = await sign({ businessId: BIG, connectionId: CONN_BIG });

// Tool 1: every page, each followed by its cursor once.
let page = await tool("list_leads_needing_attention, page 1", T_BIG, BIG, "list_leads_needing_attention", {});
const leadIds = [];
let scanned = 0, pages = 0;
while (good200(page) && pages < 30) {
  pages++;
  leadIds.push(...idsOf(page.data.items));
  scanned += page.data.scanned;
  if (!page.data.more || !page.data.next_cursor) { break; }
  page = await tool("list_leads_needing_attention, page " + (pages + 1), T_BIG, BIG, "list_leads_needing_attention", { cursor: page.data.next_cursor });
}
ok(good200(page) && scanned === 500 && leadIds.length === 400 && new Set(leadIds).size === 400 && allIn(leadIds, setOf(BIG, "leads")),
  "tool 1 walked all 500 leads of the large business in " + pages + " pages: 400 open ones, each once, all its own", "scanned " + scanned + ", items " + leadIds.length + ", last " + page.status + " " + page.error);
ok(good200(page) && page.data.more === false && page.data.next_cursor === null, "and the last page says there is no more");

// Tool 2: the lead with 200 notes and 200 contacts, then each of its cursors once.
const busyLead = made[BIG].leads[0];
let lead = await tool("get_lead (200 notes, 200 contacts)", T_BIG, BIG, "get_lead", { id: busyLead });
ok(good200(lead) && lead.data.lead && lead.data.lead.id === busyLead && lead.data.notes.length > 0 && lead.data.notes.length <= 50 && lead.data.contacts.length > 0 && lead.data.contacts.length <= 50 && lead.data.notes_more === true && lead.data.contacts_more === true,
  "get_lead answers the lead with at most 50 notes and 50 contacts and says there are more", lead.status + " " + lead.error + " " + lead.text.slice(0, 200));
if (good200(lead)) {
  const firstNotes = lead.data.notes.length, firstContacts = lead.data.contacts.length;
  console.log("      get_lead: " + firstNotes + " notes and " + firstContacts + " contacts on the first page");
  let more = await tool("get_lead, the notes cursor", T_BIG, BIG, "get_lead", { id: busyLead, notes_cursor: lead.data.notes_next_cursor });
  ok(good200(more) && more.data.notes.length > 0, "get_lead follows its notes cursor", more.status + " " + more.error);
  more = await tool("get_lead, the contacts cursor", T_BIG, BIG, "get_lead", { id: busyLead, contacts_cursor: lead.data.contacts_next_cursor });
  ok(good200(more) && more.data.contacts.length > 0, "get_lead follows its contacts cursor", more.status + " " + more.error);
}
let money = await tool("get_lead (a plain lead)", T_BIG, BIG, "get_lead", { id: made[BIG].leads[1] });
ok(good200(money) && money.data.lead && money.data.lead.id === made[BIG].leads[1], "get_lead answers a lead with no notes", money.status + " " + money.error);

// Tools 3 to 6: the first page, then its cursor once.
let bigCalendarCursor = "";
for (const [label, name, args, kind] of [["list_calendar", "list_calendar", { from: dayPlus(0), to: dayPlus(60) }, "events"], ["get_project_status (the list)", "get_project_status", {}, "jobs"], ["list_estimates", "list_estimates", {}, "estimates"], ["list_price_list", "list_price_list", {}, "prices"]]) {
  const first = await tool(label + ", page 1", T_BIG, BIG, name, args);
  ok(good200(first) && allIn(idsOf(first.data.items), setOf(BIG, kind)) && first.data.more === true && typeof first.data.next_cursor === "string", label + ": a first page of its own records (" + (first.data ? first.data.items.length : 0) + "), with more to come", first.status + " " + first.error + " " + first.text.slice(0, 160));
  if (!good200(first)) { continue; }
  if (name === "list_calendar") { bigCalendarCursor = first.data.next_cursor; }
  if (name === "list_estimates") {
    ok(first.data.items.every((e) => e.total_cents === 100000 && e.total_incomplete === false), "list_estimates: with finances on every estimate carries the total of its headline option", JSON.stringify(first.data.items.slice(0, 1)).slice(0, 200));
  }
  const second = await tool(label + ", page 2", T_BIG, BIG, name, Object.assign({}, args, { cursor: first.data.next_cursor }));
  const firstIds = new Set(idsOf(first.data.items));
  ok(good200(second) && allIn(idsOf(second.data.items), setOf(BIG, kind)) && idsOf(second.data.items).every((id) => !firstIds.has(id)), label + ": the cursor answers the next page, with no record of the first page again", second.status + " " + second.error);
}
const oneJob = await tool("get_project_status (one project)", T_BIG, BIG, "get_project_status", { id: made[BIG].jobs[0] });
ok(good200(oneJob) && JSON.stringify(oneJob.data).indexOf(made[BIG].jobs[0]) !== -1, "get_project_status answers one project by its id", oneJob.status + " " + oneJob.error + " " + oneJob.text.slice(0, 160));

// ---- 13b. ACTIONS (actions build) on the large business: the real app handlers in workerd,
// rows read and written measured against the action caps. Placing the estimate reads
// the whole price list of 300 items (the app's own read).
const actionRows = [];
async function action(label, name, args) {
  await pace(BIG);
  const answer = await step("action: " + label, CAPS.toolAction, () => post(w, { jsonrpc: "2.0", id: ++callId, method: "tools/call", params: { name: name, arguments: args || {} } }, null, T_BIG));
  if (lastRows) { actionRows.push([label, lastRows[0], lastRows[1], lastRows[2]]); }
  const result = answer.json && answer.json.result ? answer.json.result : null;
  return { status: answer.status, error: result && result.isError === true ? String(result.structuredContent && result.structuredContent.error) : "", data: result && result.isError !== true ? result.structuredContent : null, text: answer.text };
}
let act = await action("create_lead", "create_lead", { cliente: "Proof new lead", telefone: "8135550100" });
ok(good200(act) && typeof act.data.lead_id === "string", "create_lead makes a lead in workerd", act.status + " " + act.error + " " + act.text.slice(0, 200));
const newLead = act.data ? act.data.lead_id : made[BIG].leads[1];
act = await action("update_lead", "update_lead", { id: newLead, estagio: "contato_feito", proxima_acao: "Visit Friday" });
ok(good200(act), "update_lead changes it", act.status + " " + act.error + " " + act.text.slice(0, 200));
act = await action("add_lead_note (busy lead)", "add_lead_note", { lead_id: busyLead, body: "A note from the proof" });
ok(good200(act), "add_lead_note on the lead with 200 notes", act.status + " " + act.error);
act = await action("log_lead_follow_up", "log_lead_follow_up", { lead_id: busyLead, method: "Phone call", result: "Answered" });
ok(good200(act), "log_lead_follow_up on the lead with 200 contacts", act.status + " " + act.error);
act = await action("create_calendar_entry", "create_calendar_entry", { event_type: "visita_tecnica", title: "Proof visit", event_date: dayPlus(3), lead_id: newLead });
ok(good200(act), "create_calendar_entry", act.status + " " + act.error);
act = await action("save_estimate_draft (partial)", "save_estimate_draft", { lead_id: newLead });
ok(good200(act) && act.data.ready === false && act.data.missing.length > 0, "a partial estimate draft is saved with its missing list", act.status + " " + act.error + " " + act.text.slice(0, 200));
const draftId = act.data ? act.data.draft_id : "x";
act = await action("save_estimate_draft (complete, 5 price items)", "save_estimate_draft", { draft_id: draftId, job_name: "Proof roof", schedule: [{ label: "Signing", pct: 50 }, { label: "Done", pct: 50 }],
  options: [{ items: made[BIG].prices.slice(0, 5).map((id, i) => ({ item_name: "Line " + i, pricing_id: id, qty: 2 })) }] });
ok(good200(act) && act.data.ready === true, "the completed draft is ready", act.status + " " + act.error + " " + act.text.slice(0, 300));
act = await action("place_estimate_draft (300 item price list)", "place_estimate_draft", { draft_id: draftId });
ok(good200(act) && act.data.status === "draft" && typeof act.data.estimate_id === "string", "place_estimate_draft makes a draft estimate through the app's handler in workerd", act.status + " " + act.error + " " + act.text.slice(0, 300));
ok(!/BLOCKED outbound|mcp_action_log/.test(w.log), "no action tried an outbound call and no action log row failed");

// ---- 14. the second business: it sees its own records, and nothing of the large one
ok(await seed(w, TWIN, 1), "the generation 1 is stored in the counter object of the second business");
const T_TWIN = await sign({ businessId: TWIN, connectionId: CONN_T });
let other = await tool("second business: list_leads_needing_attention", T_TWIN, TWIN, "list_leads_needing_attention", {});
ok(good200(other) && other.data.items.length === 4 && allIn(idsOf(other.data.items), setOf(TWIN, "leads")), "the second business lists only its own leads", other.status + " " + other.error + " " + (other.data ? other.data.items.length : ""));
other = await tool("second business: get_lead with an id of the large business", T_TWIN, TWIN, "get_lead", { id: busyLead });
ok(other.status === 200 && other.error === "not_found" && other.text.indexOf("busy lead") === -1 && other.text.indexOf("Customer 000") === -1, "the second business asking for a lead of the large business gets not_found, and no word of it", other.status + " " + other.error);
other = await tool("second business: get_project_status with an id of the large business", T_TWIN, TWIN, "get_project_status", { id: made[BIG].jobs[0] });
ok(other.status === 200 && other.error === "not_found", "the same for a project of the large business", other.status + " " + other.error);
other = await tool("second business: list_calendar with a cursor of the large business", T_TWIN, TWIN, "list_calendar", { from: dayPlus(0), to: dayPlus(60), cursor: bigCalendarCursor });
ok(bigCalendarCursor !== "" && other.status === 200 && other.error === "bad_argument", "a cursor of the large business is refused for the second business (bad_argument)", other.status + " " + other.error);
for (const [name, args, kind, n] of [["list_calendar", { from: dayPlus(0), to: dayPlus(60) }, "events", 5], ["get_project_status", {}, "jobs", 5], ["list_estimates", {}, "estimates", 5], ["list_price_list", {}, "prices", 5]]) {
  other = await tool("second business: " + name, T_TWIN, TWIN, name, args);
  ok(good200(other) && other.data.items.length === n && allIn(idsOf(other.data.items), setOf(TWIN, kind)) && other.data.more === false, "the second business: " + name + " answers its own " + n + " records and no more", other.status + " " + other.error + " " + (other.data ? other.data.items.length : ""));
}
other = await tool("large business: get_lead with an id of the second business", T_BIG, BIG, "get_lead", { id: made[TWIN].leads[0] });
ok(other.status === 200 && other.error === "not_found", "and the large business asking for a lead of the second business gets not_found", other.status + " " + other.error);
other = await tool("large business: get_project_status with an id of the second business", T_BIG, BIG, "get_project_status", { id: made[TWIN].jobs[0] });
ok(other.status === 200 && other.error === "not_found", "the same for a project of the second business", other.status + " " + other.error);

// ---- 15. server/discover and notifications/cancelled with the real token: counted, no statement
await pace(BIG);
r = await step("POST /mcp server/discover", null, () => post(w, { jsonrpc: "2.0", id: "d1", method: "server/discover" }, null, T_BIG));
ok(r.status === 200 && r.text === '{"jsonrpc":"2.0","id":"d1","result":{}}', "server/discover answers an empty result and reads nothing", r.status + " " + r.text.slice(0, 100));
await pace(BIG);
r = await step("POST /mcp notifications/cancelled", null, () => post(w, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: "d1" } }, null, T_BIG));
ok(r.status === 202 && r.text === "", "notifications/cancelled answers 202 and reads nothing", String(r.status));
logChecks(w, "the first Worker");
await stop(w);

// ---- 16. the key is changed: the Worker now signs with a new key and still
// accepts what the previous key signed.
w = await start("1", null, { key: KEY_NEXT, previous: KEY });
const viaPrevious = await step("refresh with a token signed by the previous key", CAPS.refresh, () => http(w, "POST", "/oauth/token", { form: refreshForm(tokensSix.refresh_token) }));
ok(viaPrevious.status === 200 && viaPrevious.json && /^apxai_/.test(String(viaPrevious.json.access_token)) && viaPrevious.json.refresh_token !== tokensSix.refresh_token, "a refresh token signed by the previous key is accepted and answered with new tokens", viaPrevious.status + " " + viaPrevious.text.replace(/apxai_[A-Za-z0-9_.-]+/g, "apxai_[hidden]").slice(0, 120));
const { mcpVerify } = await import(new URL("../worker/mcp/credential.mjs", import.meta.url).href);
const newAccess = viaPrevious.json ? String(viaPrevious.json.access_token) : "";
const byNext = await mcpVerify(newAccess, [KEY_NEXT], "a", Math.floor(Date.now() / 1000));
const byOld = await mcpVerify(newAccess, [KEY], "a", Math.floor(Date.now() / 1000));
ok(byNext.ok === true && byOld.ok === false, "the new tokens are signed by the CURRENT key only", JSON.stringify([byNext.ok, byOld.ok]));
r = await step("POST /mcp with the new access token", CAPS.mcp, () => post(w, PING, null, newAccess));
ok(r.status === 200, "the new access token works", String(r.status));
await pace(BIG);
r = await step("POST /mcp with an access token signed by the previous key", CAPS.mcp, () => post(w, PING, null, T_BIG));
ok(r.status === 200, "an access token signed by the previous key still works until it expires", String(r.status));
const strange = await mcpSign({ kind: "a", expiry: Math.floor(Date.now() / 1000) + 600, businessId: BIG, connectionId: "x", generation: 1 }, KEY_UNKNOWN);
r = await step("POST /mcp with a token signed by an unknown key", null, () => post(w, PING, null, strange));
ok(is401(r), "a token signed by a key the Worker does not hold is 401, with no statement", String(r.status));

// ---- 17. the scheduled purge, twice, through the Worker's own scheduled handler
const countLog = (biz) => {
  const out = d1(["--json", "--command", "SELECT COUNT(*) AS n FROM ai_action_log WHERE client_id = '" + biz + "'"]);
  try { return JSON.parse(out.text.slice(out.text.indexOf("[")))[0].results[0].n; } catch (e) { return "unreadable " + e.name; }
};
const before2 = countLog(BIZ2);
ok(countLog(GONE) === 60, "before the purge the gone business has its 60 old log rows");
r = await step("the purge, first run", CAPS.purge, () => cron(w, PURGE_CRON));
ok(r.status === 200 && lastRows !== null && lastRows[2] === PURGE_ROWS_PER_RUN && countLog(GONE) === 10, "the first run deletes " + PURGE_ROWS_PER_RUN + " old rows of the gone business and stops", (lastRows ? lastRows[2] : "no line") + " written, left " + countLog(GONE));
r = await step("the purge, second run", CAPS.purge, () => cron(w, PURGE_CRON));
ok(r.status === 200 && lastRows !== null && lastRows[2] === 10 && countLog(GONE) === 0, "the second run deletes the last 10", (lastRows ? lastRows[2] : "no line") + " written, left " + countLog(GONE));
ok(countLog(BIZ2) === before2 && before2 >= 5, "the old log rows of a business that still exists are all kept (" + before2 + ")", String(countLog(BIZ2)));
ok(!/purge_failed/.test(w.log), "the purge logged no failure");
// The purge's worst case: nine existing businesses are looked at first, then a
// gone one gives a full delete. The cursor is put just before them.
{
  const sql = [];
  const row = (biz, seq) => "INSERT INTO ai_action_log (client_id, seq, at, tool, result) VALUES ('" + biz + "', " + seq + ", '2026-01-02T10:00:00.000Z', 'list_calendar', 'ok');";
  for (let i = 1; i <= 9; i++) {
    sql.push("INSERT INTO clients (id, name, owners, status, language) VALUES ('zz_e" + i + "', 'Proof', 'Proof Owner', 'active', 'en');");
    sql.push(row("zz_e" + i, 1));
  }
  for (let i = 1; i <= 60; i++) { sql.push(row("zz_gone", i)); }
  const file = join(dir, "worst.sql");
  writeFileSync(file, sql.join("\n") + "\n");
  x = d1(["--file", file]);
  ok(x.ok, "the worst case rows are planted", x.text.slice(-400));
  const set = await http(w, "POST", "/__proof_cursor", { json: { v: "zz_" } });
  ok(set.status === 200 && set.json && set.json.ok === true, "the purge cursor is put before them", set.status + " " + set.text.slice(0, 80));
  r = await step("the purge, worst case", CAPS.purge, () => cron(w, PURGE_CRON));
  ok(r.status === 200 && lastRows !== null && lastRows[2] === PURGE_ROWS_PER_RUN && countLog("zz_gone") === 10, "the worst case run looks past nine businesses and deletes " + PURGE_ROWS_PER_RUN, (lastRows ? lastRows.join(" ") : "no line") + ", left " + countLog("zz_gone"));
}
r = await step("the five minute tick", null, () => cron(w, "*/5 * * * *"));
ok(r.status === 200, "the five minute tick does not run the purge (no connector statement)", String(r.status));
logChecks(w, "the second Worker");
await stop(w);

console.log("\n      ROWS PER STEP (statements, rows read, rows written, as the local D1 reported them)");
measured.forEach((m) => console.log("      " + m[0].padEnd(76) + " " + String(m[1]).padEnd(14) + String(m[2]).padEnd(20) + m[3]));
console.log("\n      ROWS PER TOOL CALL (cap " + CAPS.toolCall[0] + " read, " + TOOL_WRITE_MOST + " written)");
toolRows.forEach((t) => console.log("      " + t[0].padEnd(76) + " " + (t[1] + " statements").padEnd(14) + (t[2] + " read").padEnd(20) + t[3] + " written"));
console.log("\n      ROWS PER ACTION (cap " + CAPS.toolAction[0] + " read, " + CAPS.toolAction[1] + " written)");
actionRows.forEach((t) => console.log("      " + t[0].padEnd(76) + " " + (t[1] + " statements").padEnd(14) + (t[2] + " read").padEnd(20) + t[3] + " written"));
const mostTool = toolRows.reduce((m, t) => (t[2] > m[2] ? t : m), ["none", 0, 0, 0]);
console.log("      the most rows one tool call read: " + mostTool[2] + " (" + mostTool[0] + ")");
console.log("");

// ---- 11. what the temporary local database holds at the end
x = d1(["--json", "--command", "SELECT COALESCE(revoked_reason, 'live') AS reason, COUNT(*) AS n FROM ai_connections WHERE client_id = '" + BIZ + "' AND id NOT LIKE 'old_conn_%' GROUP BY 1 ORDER BY 1"]);
let reasons = "";
try { reasons = JSON.parse(x.text.slice(x.text.indexOf("["))).map((b) => b.results.map((row) => row.reason + ":" + row.n).join(",")).join(","); } catch (e) { reasons = "unreadable " + e.name; }
console.log("      the connections of business 1 made or ended in this run, by reason: " + reasons);
ok(reasons === "code_replay:1,disconnect:1,live:1,refresh_reuse:1,replaced:1", "one connection ended by Disconnect, one by the replayed code, one by the reused refresh token, the never exchanged one was replaced, and the one of the key change is live", reasons);
x = d1(["--json", "--command", "SELECT (SELECT COUNT(*) FROM ai_action_log WHERE client_id = '" + BIZ + "') AS log_rows, (SELECT COUNT(*) FROM ai_users WHERE client_id = '" + BIZ + "' AND status <> 'ended') AS not_ended, " +
  "(SELECT COUNT(*) FROM ai_auth_requests WHERE ticket_hash LIKE 'apxai_%' OR cookie_hash LIKE 'apxai_%' OR state LIKE 'apxai_%') AS stored_credentials"]);
let end = null;
try { end = JSON.parse(x.text.slice(x.text.indexOf("[")))[0].results[0]; } catch (e) { end = null; }
console.log("      at the end: " + JSON.stringify(end));
ok(end && end.log_rows === 4 && end.stored_credentials === 0, "the log of business 1 holds the four rows of this run (two saves, one tool call, one Disconnect) and no request row stores a credential", JSON.stringify(end));
x = d1(["--json", "--command", "SELECT tool, result, COUNT(*) AS n, MAX(rows_written) AS w FROM ai_action_log WHERE client_id = '" + BIG + "' GROUP BY tool, result ORDER BY tool, result"]);
let bigLog = "";
try { bigLog = JSON.parse(x.text.slice(x.text.indexOf("[")))[0].results.map((row) => row.tool + ":" + row.result + ":" + row.n).join(","); } catch (e) { bigLog = "unreadable " + e.name; }
console.log("      the log of the large business, by tool and result: " + bigLog);
const bigCalls = toolRows.filter((t) => t[0].indexOf("second business") !== 0).length;
x = d1(["--json", "--command", "SELECT COUNT(*) AS n FROM ai_action_log WHERE client_id = '" + BIG + "'"]);
let bigLogRows = -1;
try { bigLogRows = JSON.parse(x.text.slice(x.text.indexOf("[")))[0].results[0].n; } catch (e) { bigLogRows = -1; }
ok(bigLogRows === bigCalls + actionRows.length, "every tool call and every action of the large business has its one log row (" + bigCalls + " calls, " + actionRows.length + " actions)", String(bigLogRows));

console.log(fail ? "\n" + fail + " check(s) failed" : "\nall checks passed");
process.exit(fail ? 1 : 0);
