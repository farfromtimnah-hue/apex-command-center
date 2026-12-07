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
// Not named test-*: the suite runner skips it.
import { writeFileSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const WORKER = fileURLToPath(new URL("../worker/index.js", import.meta.url));
const MIGRATION = fileURLToPath(new URL("../migrations/2026-12-07_claude_connector.sql", import.meta.url));
const SCHEMA = fileURLToPath(new URL("./fixtures/live-schema-2026-10-30.sql", import.meta.url));
const ACCESS_MIGRATIONS = [["client_access_off", "../migrations/2026-12-05_client_access_switch.sql"], ["client_login_off", "../migrations/2026-12-05_client_login_off.sql"]];
const DB_NAME = "connector-proof-db";
// THE CAPS, rows read and rows written per request. This is the proof's own
// copy of the row caps in MCP_LIMITS (worker/index.js), written beside the
// checks on purpose: it is the one allowed place outside MCP_LIMITS. If a
// step is over its cap the code is fixed, never the cap.
const CAPS = { mcp: [45, 0], refresh: [45, 0], revoke: [45, 5], request: [30, 3], decision: [30, 2], complete: [30, 14], exchange: [40, 16], card: [40, 0], controls: [20, 3], disconnect: [20, 12] };
const CLIENT_ID = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const COOKIE = "__Host-apex_claude_req";
const { mcpSign } = await import(new URL("../worker/mcp/credential.mjs", import.meta.url).href);
const ORIGIN = "https://connector.example";
const KEY = "proof-only-made-up-key-0123456789-abcdefghij";

const probe = spawnSync("wrangler", ["--version"], { encoding: "utf8" });
if (probe.status !== 0) { console.log("NOT RUN  wrangler is not installed here"); process.exit(2); }

let fail = 0;
const ok = (c, m, d) => { console.log((c ? "PASS  " : "FAIL  ") + m + (c ? "" : (d ? "  -> " + d : ""))); if (!c) { fail++; } };

const dir = mkdtempSync(join(tmpdir(), "connector-proof-"));
const persist = mkdtempSync(join(tmpdir(), "connector-proof-state-"));
// A temporary entry file that wraps the Worker: it adds ONE address, used only
// here, that stores a generation in a business's counter object (run 2 will do
// that at approval). The Worker itself has no such route.
const entry = join(dir, "entry.mjs");
writeFileSync(entry, [
  "import worker, { ClaudeBudget } from " + JSON.stringify(WORKER) + ";",
  "export { ClaudeBudget };",
  "export default {",
  "  async fetch(request, env, ctx) {",
  "    if (new URL(request.url).pathname === \"/__proof_seed\") {",
  "      const b = await request.json();",
  "      const stub = env.CLAUDE_BUDGET.get(env.CLAUDE_BUDGET.idFromName(\"mcpb:\" + b.businessId));",
  "      return new Response(JSON.stringify(await stub.mcpSetGen(b.gen)));",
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

async function start(enabled, host) {
  const port = await freePort();
  const args = ["dev", "--local", "--config", config, "--persist-to", persist, "--host", host || "connector.example", "--upstream-protocol", "https",
    "--port", String(port), "--ip", "127.0.0.1",
    "--var", "MCP_ENABLED:" + enabled, "--var", "MCP_PUBLIC_ORIGIN:" + ORIGIN, "--var", "MCP_TOKEN_KEY:" + KEY];
  const child = spawn("wrangler", args, { cwd: dir, env: wranglerEnv, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  const state = { log: "", port: port, child: child };
  child.stdout.on("data", (d) => { state.log += d; });
  child.stderr.on("data", (d) => { state.log += d; });
  const t0 = Date.now();
  while (!/Ready on/.test(state.log) && Date.now() - t0 < 120000 && child.exitCode === null) { await new Promise((r) => setTimeout(r, 300)); }
  if (!/Ready on/.test(state.log)) {
    console.log("FAIL  workerd did not start: " + state.log.split(KEY).join("[key]").slice(-1500));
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
x = d1(["--file", MIGRATION]);
ok(x.ok, "the connector's migration applies to the temporary local database", x.text.slice(-400));
const AT = new Date().toISOString();
const SESSION = "capt_" + randomBytes(20).toString("hex");            // made up, local only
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
const plantFile = join(dir, "plant.sql");
writeFileSync(plantFile, plantSql.join("\n") + "\n");
x = d1(["--file", plantFile]);
ok(x.ok, "the made up rows are planted: two businesses with an owner login, a fresh owner session, and for business 1 a history of 40 revoked connections, 40 ended assistant rows, 40 access history rows, 20 people rows and one never exchanged connection", x.text.slice(-600));

// ---- 4. the flag on
w = await start("1");
const CHALLENGE = 'Bearer resource_metadata="' + ORIGIN + '/.well-known/oauth-protected-resource/mcp"';
// wrangler's local proxy rewrites the Worker's own origin inside answer headers
// to the local address it listens on. The Worker sent CHALLENGE (pinned by
// scripts/test-connector-door.mjs); what arrives here names the local address.
const is401 = (a) => a.status === 401 && a.text === "" &&
  (a.headers.get("WWW-Authenticate") === CHALLENGE || a.headers.get("WWW-Authenticate") === CHALLENGE.replace(ORIGIN, "http://127.0.0.1:" + w.port));
const isBusy = (a) => a.status === 429 && a.text === '{"error":"busy"}' && a.headers.get("Retry-After") === "600";

// One step of the flow. cap: [rows read, rows written], or null for a step
// that must not touch the database. Every step that touches the database must
// print exactly ONE mcp_rows line. The numbers are printed and checked.
const measured = [];
async function step(label, cap, go) {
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
    measured.push([label, st + " statements", read + " read (cap " + cap[0] + ")", written + " written (cap " + cap[1] + ")"]);
    ok(read <= cap[0] && written <= cap[1], label + ": " + st + " statements, " + read + " rows read (cap " + cap[0] + "), " + written + " rows written (cap " + cap[1] + ")", "OVER THE CAP");
  }
  return out;
}
const VERIFIER = randomBytes(32).toString("base64url");
const authorizeQuery = (state) => "?response_type=code&client_id=" + encodeURIComponent(CLIENT_ID) + "&redirect_uri=" + encodeURIComponent(REDIRECT) + "&state=" + state +
  "&code_challenge=" + createHash("sha256").update(VERIFIER).digest("base64url") + "&code_challenge_method=S256&resource=" + encodeURIComponent(ORIGIN + "/mcp") + "&scope=read";
const cookieOf = (res) => { const m = new RegExp(COOKIE + "=([A-Za-z0-9_-]{43})").exec(String(res.headers.get("set-cookie") || "")); return m ? m[1] : ""; };
const pathOf = (url) => { const u = new URL(url); return u.pathname + u.search; };
const tokenForm = (code) => ({ grant_type: "authorization_code", client_id: CLIENT_ID, redirect_uri: REDIRECT, code: code, code_verifier: VERIFIER });
const refreshForm = (t) => ({ grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: t });
const isGrant = (a) => a.status === 400 && a.text === '{"error":"invalid_grant"}';

// The flow up to the owner's Allow. n names the round in the printed steps.
async function toAllow(n) {
  const tag = "round " + n + ": ";
  const state = "proof-state-" + n;
  const a = await step(tag + "GET /oauth/authorize", null, () => http(w, "GET", "/oauth/authorize" + authorizeQuery(state)));
  const to = String(a.headers.get("location") || "");
  const frag = new URLSearchParams(to.slice(to.indexOf("#") + 1));
  const cookieValue = cookieOf(a);
  ok(a.status === 302 && to.indexOf("https://apex.resonateai.online/claude-approve.html#p=") === 0 && cookieValue.length === 43, tag + "authorize answers 302 to the approval page with the request blob in the fragment, and sets the cookie", a.status + " " + to.slice(0, 80));
  const created = await step(tag + "POST /api/claude/requests", CAPS.request, () => http(w, "POST", "/api/claude/requests", { json: { p: frag.get("p"), g: frag.get("g") }, token: SESSION }));
  ok(created.status === 200 && created.json && /^[A-Za-z0-9_-]{43}$/.test(String(created.json.id)) && created.json.business_name === "Proof " + BIZ, tag + "the owner's request is created", created.status + " " + created.text.slice(0, 200));
  const id = created.json ? created.json.id : "";
  const allowed = await step(tag + "POST /api/claude/requests/:id/decision (Allow)", CAPS.decision, () => http(w, "POST", "/api/claude/requests/" + id + "/decision", { json: { allow: true }, token: SESSION }));
  ok(allowed.status === 200 && allowed.json && String(allowed.json.complete).indexOf(ORIGIN + "/oauth/complete?req=" + id + "&t=apxai_") === 0, tag + "Allow answers the address to complete", String(allowed.status));
  return { id: id, state: state, completePath: allowed.json ? pathOf(allowed.json.complete) : "/oauth/complete", cookie: COOKIE + "=" + cookieValue };
}
// The flow up to the code.
async function toCode(n, checks) {
  const tag = "round " + n + ": ";
  const { id, state, completePath, cookie } = await toAllow(n);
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
r = await step("round 1: POST /mcp, tools/call with the area on", CAPS.mcp, () => post(w, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "list_price_list", arguments: {} } }, null, refreshed.json.access_token));
ok(r.status === 200 && r.json && r.json.result && r.json.result.structuredContent.error === "not_available", "the switch the owner turned on reaches the tool (not_available in run 2)", r.text.slice(0, 160));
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

console.log("\n      ROWS PER STEP (statements, rows read, rows written, as the local D1 reported them)");
measured.forEach((m) => console.log("      " + m[0].padEnd(64) + " " + String(m[1]).padEnd(14) + String(m[2]).padEnd(20) + m[3]));
console.log("");
const flowLines = rowLines(w).length;

// ---- 8. the door, on business 2 (a planted live connection of generation 1)
ok(await seed(w, BIZ2, 1), "the generation 1 is stored in the counter object of business 2");
const good = await sign();
let counted = 0;      // calls the business counter has counted
let reachedData = 0;  // calls that reached the database (one mcp_rows line each)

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
counted++; reachedData++;
show("initialize", r);
ok(r.status === 200 && r.json && r.json.result && r.json.result.serverInfo.name === "Apex" && r.json.result.protocolVersion === "2025-06-18", "a good credential gets initialize, serverInfo name Apex");
r = await post(w, { jsonrpc: "2.0", id: 2, method: "tools/list" }, null, good);
counted++; reachedData++;
const names = r.json && r.json.result ? r.json.result.tools.map((t) => t.name) : [];
console.log("      tools/list -> " + r.status + " " + JSON.stringify(names));
ok(r.status === 200 && JSON.stringify(names) === JSON.stringify(["list_leads_needing_attention", "get_lead", "list_calendar", "get_project_status", "list_estimates", "list_price_list"]), "tools/list answers exactly the six names");
const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "proof", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
r = await post(w, { jsonrpc: "2.0", id: 3, method: "tools/list", params: { _meta: META } }, { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/list" }, good);
counted++; reachedData++;
ok(r.status === 200 && r.json && r.json.result && r.json.result.tools.length === 6, "tools/list answers the six for protocol 2026-07-28");
r = await post(w, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "list_leads_needing_attention", arguments: {} } }, null, good);
counted++; reachedData++;
show("tools/call, area off", r);
ok(r.status === 200 && r.json && r.json.result && r.json.result.isError === true && r.json.result.structuredContent.error === "area_off", "tools/call with the area off answers area_off");
r = await post(w, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "list_price_list", arguments: {} } }, null, good);
counted++; reachedData++;
show("tools/call, area on", r);
ok(r.status === 200 && r.json && r.json.result && r.json.result.isError === true && r.json.result.structuredContent.error === "not_available", "tools/call with the area on answers not_available");
r = await post(w, { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "list_price_list", arguments: { cursor: "not base64url!" } } }, null, good);
counted++; reachedData++;
ok(r.status === 200 && r.json && r.json.result && r.json.result.structuredContent.error === "bad_argument", "a refused argument answers bad_argument (the validator ran in workerd)");
r = await post(w, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "proof_echo", arguments: { text: "hi" } } }, null, good);
counted++; reachedData++;
ok(r.status === 200 && r.json && r.json.result && r.json.result.structuredContent.error === "not_found", "the temporary proof tool is gone: not_found");
ok(!/Code generation from strings disallowed|EvalError/.test(w.log), "workerd logged no refusal of new Function");

// ---- 9. the limit of one business: calls up to the 300th pass, the 301st is BUSY
let wrong = 0;
while (counted < 300) {
  r = await post(w, PING, null, good);
  counted++; reachedData++;
  if (r.status !== 200) { wrong++; }
}
ok(wrong === 0, "calls up to the 300th of the business pass (" + counted + " counted)", wrong + " did not");
r = await post(w, PING, null, good);
show("the 301st call", r);
ok(isBusy(r), "the 301st call of the business answers BUSY", r.status + " " + r.text);
r = await post(w, PING, null, good);
ok(isBusy(r), "and so does the next one");

// ---- 10. the rows every /mcp call of business 2 read and wrote, as the local D1 reported them
await sleep(1500);
const lines = rowLines(w).slice(flowLines);
const maxOf = (i) => lines.reduce((m, l) => Math.max(m, l[i]), 0);
const distinct = [...new Set(lines.map((l) => l.join(" ")))];
console.log("      mcp_rows lines of business 2: " + lines.length + " (one per call that reached the database)");
console.log("      distinct values (statements, rows read, rows written): " + JSON.stringify(distinct));
console.log("      most statements in one call: " + maxOf(0) + ", most rows read: " + maxOf(1) + ", most rows written: " + maxOf(2));
ok(lines.length === reachedData, "every call that reached the database wrote its mcp_rows line (" + reachedData + " expected)", String(lines.length));
ok(lines.length > 0 && lines.every((l) => l[0] === 3), "every call ran exactly the 3 statements of the full check");
ok(lines.length > 0 && maxOf(1) <= CAPS.mcp[0], "no call read more than " + CAPS.mcp[0] + " rows", "most: " + maxOf(1));
ok(lines.length > 0 && maxOf(2) <= CAPS.mcp[1], "no call wrote a row", "most: " + maxOf(2));
ok(lines.some((l) => l[1] > 0), "the local database does report rows read (the numbers are measured, not assumed)", JSON.stringify(distinct));
const leaked = w.log.indexOf(KEY) !== -1 || /apxai_/.test(w.log) || w.log.indexOf(SESSION) !== -1;
ok(!leaked, "the Worker's output holds neither the key, a credential nor the session");
ok(!/Uncaught|Unhandled|\b5\d\d\b Internal/.test(w.log), "the Worker logged no uncaught error");
await stop(w);

// ---- 11. what the temporary local database holds at the end
x = d1(["--json", "--command", "SELECT COALESCE(revoked_reason, 'live') AS reason, COUNT(*) AS n FROM ai_connections WHERE client_id = '" + BIZ + "' AND id NOT LIKE 'old_conn_%' GROUP BY 1 ORDER BY 1"]);
let reasons = "";
try { reasons = JSON.parse(x.text.slice(x.text.indexOf("["))).map((b) => b.results.map((row) => row.reason + ":" + row.n).join(",")).join(","); } catch (e) { reasons = "unreadable " + e.name; }
console.log("      the connections of business 1 made or ended in this run, by reason: " + reasons);
ok(reasons === "code_replay:1,disconnect:1,refresh_reuse:1,replaced:1", "one connection ended by Disconnect, one by the replayed code, one by the reused refresh token, and the never exchanged one was replaced; none is live", reasons);
x = d1(["--json", "--command", "SELECT (SELECT COUNT(*) FROM ai_action_log WHERE client_id = '" + BIZ + "') AS log_rows, (SELECT COUNT(*) FROM ai_users WHERE client_id = '" + BIZ + "' AND status <> 'ended') AS not_ended, " +
  "(SELECT COUNT(*) FROM ai_auth_requests WHERE ticket_hash LIKE 'apxai_%' OR cookie_hash LIKE 'apxai_%' OR state LIKE 'apxai_%') AS stored_credentials"]);
let end = null;
try { end = JSON.parse(x.text.slice(x.text.indexOf("[")))[0].results[0]; } catch (e) { end = null; }
console.log("      at the end: " + JSON.stringify(end));
ok(end && end.log_rows === 3 && end.stored_credentials === 0, "the log holds the three rows of this run (two saves, one Disconnect) and no request row stores a credential", JSON.stringify(end));

console.log(fail ? "\n" + fail + " check(s) failed" : "\nall checks passed");
process.exit(fail ? 1 : 0);
