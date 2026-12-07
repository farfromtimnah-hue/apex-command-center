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
// It applies ONLY the connector's migration to the temporary local database,
// plants one made up business there, and reads the mcp_rows line of every call.
// In run 1 it FAILS on any call that read more than 4 rows or wrote any row.
// Not named test-*: the suite runner skips it.
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const WORKER = fileURLToPath(new URL("../worker/index.js", import.meta.url));
const MIGRATION = fileURLToPath(new URL("../migrations/2026-12-07_claude_connector.sql", import.meta.url));
const DB_NAME = "connector-proof-db";
const ROWS_READ_MAX = 4, ROWS_WRITTEN_MAX = 0;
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
const BIZ = "proof_biz_1", CONN = "proof_conn_1", AIU = "proof_aiu_1";
const sign = (o) => mcpSign(Object.assign({ kind: "a", expiry: Math.floor(Date.now() / 1000) + 600, businessId: BIZ, connectionId: CONN, generation: 1 }, o || {}), (o && o.key) || KEY);
async function seed(state, businessId, gen) {
  const res = await fetch("http://127.0.0.1:" + state.port + "/__proof_seed", { method: "POST", body: JSON.stringify({ businessId: businessId, gen: gen }) });
  return res.status === 200;
}
async function send(state, method, body, headers, token) {
  headers = Object.assign({}, headers || {});
  if (body !== undefined) { headers["Content-Type"] = "application/json"; }
  if (token) { headers.Authorization = "Bearer " + token; }
  const res = await fetch("http://127.0.0.1:" + state.port + "/mcp", { method: method, headers: headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { json = null; }
  return { status: res.status, text: text, json: json, headers: res.headers };
}
const post = (state, body, headers, token) => send(state, "POST", body, headers, token);
const show = (label, r) => console.log("      " + label + " -> " + r.status + " " + r.text.slice(0, 400));
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const rowLines = (state) => (state.log.match(/mcp_rows \d+ \d+ \d+/g) || []).map((l) => l.split(" ").slice(1).map(Number));

// ---- 1. the flag off: 404
let w = await start("0");
let r = await post(w, PING);
show("flag off", r);
ok(r.status === 404, "flag off: POST /mcp answers 404", String(r.status));
r = await post(w, PING, null, await sign());
ok(r.status === 404, "flag off with a rightly signed credential: still 404", String(r.status));
await stop(w);

// ---- 2. a wrong host: 404 (the same Worker, reached under another host name)
w = await start("1", "other.example");
r = await post(w, PING, null, await sign());
ok(r.status === 404, "a wrong host: 404", String(r.status));
await stop(w);

// ---- 3. the connector's migration, and one made up business, in the temporary local database
let x = d1(["--file", MIGRATION]);
ok(x.ok, "the connector's migration applies to the temporary local database", x.text.slice(-400));
const AT = new Date().toISOString();
x = d1(["--command", "INSERT INTO ai_users (id, client_id, prices_on, status, created_at, updated_at) VALUES ('" + AIU + "', '" + BIZ + "', 1, 'active', '" + AT + "', '" + AT + "'); " +
  "INSERT INTO ai_connections (id, ai_user_id, client_id, approver_kind, resource, approved_at, token_gen) VALUES ('" + CONN + "', '" + AIU + "', '" + BIZ + "', 'login', '" + ORIGIN + "/mcp', '" + AT + "', 1);"]);
ok(x.ok, "one made up business is planted: an active assistant row (price list on, every other area off) and a connection of generation 1", x.text.slice(-400));

// ---- 4. the flag on
w = await start("1");
const CHALLENGE = 'Bearer resource_metadata="' + ORIGIN + '/.well-known/oauth-protected-resource/mcp"';
// wrangler's local proxy rewrites the Worker's own origin inside answer headers
// to the local address it listens on. The Worker sent CHALLENGE (pinned by
// scripts/test-connector-door.mjs); what arrives here names the local address.
const is401 = (a) => a.status === 401 && a.text === "" &&
  (a.headers.get("WWW-Authenticate") === CHALLENGE || a.headers.get("WWW-Authenticate") === CHALLENGE.replace(ORIGIN, "http://127.0.0.1:" + w.port));
const isBusy = (a) => a.status === 429 && a.text === '{"error":"busy"}' && a.headers.get("Retry-After") === "600";
ok(await seed(w, BIZ, 1), "the generation 1 is stored in the counter object of the made up business");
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
ok(rowLines(w).length === 0, "none of the refusals above reached the database (no mcp_rows line yet)", JSON.stringify(rowLines(w)));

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

// ---- 5. the limit of one business: calls 8 to 300 pass, the 301st is BUSY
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

// ---- 6. the rows every call read and wrote, as the local D1 reported them
await new Promise((res) => setTimeout(res, 1500));
const lines = rowLines(w);
const maxOf = (i) => lines.reduce((m, l) => Math.max(m, l[i]), 0);
const distinct = [...new Set(lines.map((l) => l.join(" ")))];
console.log("      mcp_rows lines: " + lines.length + " (one per call that reached the database)");
console.log("      distinct values (statements, rows read, rows written): " + JSON.stringify(distinct));
console.log("      most statements in one call: " + maxOf(0) + ", most rows read: " + maxOf(1) + ", most rows written: " + maxOf(2));
ok(lines.length === reachedData, "every call that reached the database wrote its mcp_rows line (" + reachedData + " expected)", String(lines.length));
ok(lines.length > 0 && lines.every((l) => l[0] === 1), "every call ran exactly 1 statement");
ok(lines.length > 0 && maxOf(1) <= ROWS_READ_MAX, "no call read more than " + ROWS_READ_MAX + " rows", "most: " + maxOf(1));
ok(lines.length > 0 && maxOf(2) <= ROWS_WRITTEN_MAX, "no call wrote a row", "most: " + maxOf(2));
ok(lines.some((l) => l[1] > 0), "the local database does report rows read (the numbers are measured, not assumed)", JSON.stringify(distinct));
const leaked = w.log.indexOf(KEY) !== -1 || /apxai_/.test(w.log);
ok(!leaked, "the Worker's output holds neither the key nor a credential");
await stop(w);

console.log(fail ? "\n" + fail + " check(s) failed" : "\nall checks passed");
process.exit(fail ? 1 : 0);
