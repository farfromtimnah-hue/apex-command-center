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
// Not named test-*: the suite runner skips it.
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const WORKER = fileURLToPath(new URL("../worker/index.js", import.meta.url));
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
  'database_name = "connector-proof-db"',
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

async function start(enabled) {
  const port = await freePort();
  const args = ["dev", "--local", "--config", config, "--persist-to", persist, "--host", "connector.example", "--upstream-protocol", "https",
    "--port", String(port), "--ip", "127.0.0.1",
    "--var", "MCP_ENABLED:" + enabled, "--var", "MCP_PUBLIC_ORIGIN:" + ORIGIN, "--var", "MCP_TOKEN_KEY:" + KEY];
  const child = spawn("wrangler", args, { cwd: dir, env: Object.assign({}, process.env, { WRANGLER_SEND_METRICS: "false", CI: "1" }), stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  const state = { log: "", port: port, child: child };
  child.stdout.on("data", (d) => { state.log += d; });
  child.stderr.on("data", (d) => { state.log += d; });
  const t0 = Date.now();
  while (!/Ready on/.test(state.log) && Date.now() - t0 < 120000 && child.exitCode === null) { await new Promise((r) => setTimeout(r, 300)); }
  if (!/Ready on/.test(state.log)) {
    console.log("FAIL  workerd did not start: " + state.log.replace(KEY, "[key]").slice(-1500));
    process.exit(1);
  }
  return state;
}
async function stop(state) {
  const done = new Promise((r) => state.child.on("close", r));
  state.child.kill("SIGTERM");
  await Promise.race([done, new Promise((r) => setTimeout(r, 8000))]);
}
const BIZ = "proof_biz_1", CONN = "proof_conn_1";
const sign = (o) => mcpSign(Object.assign({ kind: "a", expiry: Math.floor(Date.now() / 1000) + 600, businessId: BIZ, connectionId: CONN, generation: 1 }, o || {}), (o && o.key) || KEY);
async function seed(state, businessId, gen) {
  const res = await fetch("http://127.0.0.1:" + state.port + "/__proof_seed", { method: "POST", body: JSON.stringify({ businessId: businessId, gen: gen }) });
  return res.status === 200;
}
async function post(state, body, headers, token) {
  headers = Object.assign({ "Content-Type": "application/json" }, headers || {});
  if (token) { headers.Authorization = "Bearer " + token; }
  const res = await fetch("http://127.0.0.1:" + state.port + "/mcp", { method: "POST", headers: headers, body: JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { json = null; }
  return { status: res.status, text: text, json: json, headers: res.headers };
}
const show = (label, r) => console.log("      " + label + " -> " + r.status + " " + r.text.slice(0, 600));

// ---- 1. the flag off: 404
let w = await start("0");
let r = await post(w, { jsonrpc: "2.0", id: 1, method: "ping" });
show("flag off", r);
ok(r.status === 404, "flag off: POST /mcp answers 404", String(r.status));
await stop(w);

// ---- 2. the flag on: the credential, the generation and the protocol inside workerd
w = await start("1");
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const CHALLENGE = 'Bearer resource_metadata="' + ORIGIN + '/.well-known/oauth-protected-resource/mcp"';
// wrangler's local proxy rewrites the Worker's own origin inside answer headers
// to the local address it listens on. The Worker sent CHALLENGE (pinned by
// scripts/test-connector-door.mjs); what arrives here names the local address.
const is401 = (x) => x.status === 401 && x.text === "" &&
  (x.headers.get("WWW-Authenticate") === CHALLENGE || x.headers.get("WWW-Authenticate") === CHALLENGE.replace(ORIGIN, "http://127.0.0.1:" + w.port));
ok(await seed(w, BIZ, 1), "the generation 1 is stored in the counter object of the proof business");
r = await post(w, PING);
ok(is401(r), "no credential: 401 with the WWW-Authenticate header", r.status + " [" + r.headers.get("WWW-Authenticate") + "] [" + r.text + "]");
const good = await sign();
r = await post(w, PING, null, good.slice(0, -2) + (good.slice(-2, -1) === "A" ? "B" : "A") + good.slice(-1));
ok(is401(r), "a forged tag: 401", String(r.status));
r = await post(w, PING, null, await sign({ expiry: Math.floor(Date.now() / 1000) - 5 }));
ok(is401(r), "an expired credential: 401", String(r.status));
r = await post(w, PING, null, await sign({ generation: 0 }));
ok(is401(r), "a credential of an old generation: 401", String(r.status));
r = await post(w, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "proof", version: "1" } } }, null, good);
show("initialize", r);
ok(r.status === 200 && r.json && r.json.result && r.json.result.serverInfo.name === "Apex" && r.json.result.protocolVersion === "2025-06-18", "initialize answers in workerd, serverInfo name Apex");
r = await post(w, { jsonrpc: "2.0", id: 2, method: "tools/list" }, null, good);
show("tools/list", r);
ok(r.status === 200 && r.json && r.json.result && r.json.result.tools.length === 1 && r.json.result.tools[0].name === "proof_echo", "tools/list answers the one proof tool");
r = await post(w, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "proof_echo", arguments: { text: "hello workerd" } } }, null, good);
show("tools/call good", r);
ok(r.status === 200 && r.json && r.json.result && r.json.result.structuredContent.echoed === "hello workerd" && !r.json.result.isError, "tools/call with a valid string is answered");
r = await post(w, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "proof_echo", arguments: { text: "no <tags>" } } }, null, good);
show("tools/call bad", r);
ok(r.status === 200 && r.json && r.json.result && r.json.result.isError === true && r.json.result.structuredContent.error === "bad_argument", "tools/call with a refused string answers bad_argument (the validator ran in workerd)");
const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "proof", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
r = await post(w, { jsonrpc: "2.0", id: 6, method: "tools/list", params: { _meta: META } }, { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/list" }, good);
show("tools/list 2026-07-28", r);
ok(r.status === 200 && r.json && r.json.result && r.json.result.tools.length === 1, "tools/list answers for protocol 2026-07-28");
const refused = /Code generation from strings disallowed|EvalError/.test(w.log);
ok(!refused, "workerd logged no refusal of new Function");
await stop(w);

console.log(fail ? "\n" + fail + " check(s) failed" : "\nall checks passed");
process.exit(fail ? 1 : 0);
