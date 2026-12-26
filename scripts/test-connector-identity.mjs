// T6. Apex connector for Claude: the assistant is its own identity. It is never
// a login, a person, a staff user or a portal token, and the kill switch is in
// wrangler.toml exactly once. Source scans only: no network, no database.
//
//   node scripts/test-connector-identity.mjs
import { readFileSync, readdirSync } from "node:fs";
import { connectorBlock, mcpFile, workerSrc, makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const block = connectorBlock();
const files = readdirSync(new URL("../worker/mcp/", import.meta.url)).filter((f) => /\.mjs$/.test(f)).sort();
const all = { "the connector block": block };
files.forEach((f) => { all["worker/mcp/" + f] = mcpFile(f); });
ok(block.length > 2000 && files.length >= 5, "the connector block and the files of worker/mcp/ were found", { block: block.length, files: files });

const LOGIN_TABLES = ["client_logins", "login_people", "users", "client_auth_tokens"];
// Run 2 changed three rules of this loop, and only where the prompt of run 2
// requires it. (1) data.mjs READS client_logins, login_people and users for
// the owner checks: there they may be named inside a SELECT, never in a
// write, and client_auth_tokens is still not named at all. (2) data.mjs writes
// the connector's own tables: every write names a table that starts with ai_.
// (3) The owner check of the block reads the verified session of the OWNER
// (mcpPerson, mcpApprover, mcpFreshSignIn): outside those three functions the
// old rule holds unchanged. The assistant itself still has none of these.
const statements = Object.values((await import(new URL("../worker/mcp/data.mjs", import.meta.url).href)).MCP_STATEMENTS);
function cut(src, name) {
  const a = src.indexOf("\nasync function " + name + "(") !== -1 ? src.indexOf("\nasync function " + name + "(") : src.indexOf("\nfunction " + name + "(");
  if (a < 0) { throw new Error("function not found in the connector block: " + name); }
  return src.slice(0, a) + src.slice(src.indexOf("\n}\n", a) + 3);
}
for (const k of Object.keys(all)) {
  const src = all[k];
  const isData = k === "worker/mcp/data.mjs";
  for (const table of LOGIN_TABLES) {
    const re = new RegExp("\\b(INSERT\\s+(OR\\s+\\w+\\s+)?INTO|UPDATE|REPLACE\\s+INTO|DELETE\\s+FROM)\\s+" + table + "\\b", "i");
    ok(!re.test(src), k + ": no INSERT or UPDATE names " + table);
    if (isData && table !== "client_auth_tokens") {
      const named = statements.filter((q) => new RegExp("\\b" + table + "\\b").test(q));
      const inCode = (src.replace(/^\s*\/\/[^\n]*$/gm, "").match(new RegExp("\\b" + table + "\\b", "g")) || []).length;
      const inStatements = named.reduce((n, q) => n + (q.match(new RegExp("\\b" + table + "\\b", "g")) || []).length, 0);
      ok(named.length > 0 && named.every((q) => /^SELECT\b/.test(q)) && inCode === inStatements, k + ": the table " + table + " is named only inside SELECT statements (the owner checks)", { named: named.length, inCode: inCode, inStatements: inStatements });
    } else {
      ok(!new RegExp("\\b" + table + "\\b").test(src), k + ": the table " + table + " is not named at all");
    }
  }
  ok(src.indexOf("capt_") === -1, k + ": the string capt_ does not appear");
  if (isData) {
    const writes = src.match(/\b(INSERT\s+(OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+[A-Za-z_]+\s*(\(|SET\b)/g) || [];
    ok(writes.length > 0 && writes.every((x) => /\s(ai_users|ai_connections|ai_auth_requests|ai_action_log|ai_alert_marks|ai_estimate_drafts)\s*(\(|SET)$/.test(x)), k + ": every statement that writes names one of the connector's own tables", writes.filter((x) => !/\sai_/.test(x)));
    // Run 3 (section I) changed this rule: the scheduled purge is the ONE delete, and only of the action log.
    ok((src.match(/\bDELETE\s+FROM\b/gi) || []).length === 1 && /"DELETE FROM ai_action_log WHERE client_id = \? AND at < \? AND seq < \(SELECT seq \+ 50 FROM ai_action_log WHERE client_id = \? ORDER BY seq LIMIT 1\)"/.test(src), k + ": ONE DELETE, the purge of the action log, and no other");
  } else {
    ok(!/\b(INSERT\s+(OR\s+\w+\s+)?INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|REPLACE\s+INTO)\b/i.test(src), k + ": no statement that writes to D1 at all");
  }
  // Actions build changed this rule: mcpActionCall is the ONE function that plants the assistant's session
  // (AUTH_CACHE, login_role "ai_assistant") for the one app handler an action calls.
  const rest = k === "the connector block" ? ["mcpPerson", "mcpApprover", "mcpFreshSignIn", "mcpActionCall"].reduce(cut, src) : src;
  ok(!/login_role|password|passkey|authenticateClientToken|verifyFirebaseToken|AUTH_CACHE/.test(rest), k + ": no password, passkey, login_role or login helper" + (k === "the connector block" ? " outside the three functions that check the OWNER's session" : ""));
}
// Those three functions only READ the session: they hold no statement, no token and no helper that makes a session.
{
  const three = ["mcpPerson", "mcpApprover", "mcpFreshSignIn"].map((n) => { const a = block.indexOf("function " + n + "("); return block.slice(a, block.indexOf("\n}\n", a)); }).join("\n");
  ok(!/authenticateClientToken|verifyFirebaseToken|AUTH_CACHE|passkey|token_hash|\.prepare\(|env\.DB|=\s*"client"\s*;|user\.\w+\s*=[^=]/.test(three), "the three owner functions read the verified session and change nothing");
  ok((three.match(/await authenticate\(request, env\)/g) || []).length === 1, "and reach the session only through authenticate()");
}
// The only places the Worker names the connector's prefix: the one line in
// authenticateInner, and nothing that would make it a session.
const lines = workerSrc.split("\n").filter((l) => l.indexOf("apxai_") !== -1 && !/^\s*\/\//.test(l));
ok(lines.length === 1 && lines[0].trim() === 'if (token.indexOf("apxai_") === 0) { return null; }', "outside comments the Worker names apxai_ once: the line that makes it no login", lines);
// Run 2 changed this rule: the sign in flow added six paths. The list is pinned.
const pathsLine = block.split("\n").filter((l) => /^var MCP_PATHS = /.test(l))[0] || "";
ok(pathsLine === 'var MCP_PATHS = ["/mcp", "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server", "/oauth/authorize", "/oauth/complete", "/oauth/token"];',
  "the connector's paths are exactly /mcp, the three metadata paths, /oauth/authorize, /oauth/complete and /oauth/token", pathsLine);
ok(!/\/oauth\/register|registration_endpoint/.test(block), "there is no client registration route");
const routeLines = workerSrc.split("\n").filter((l) => /mcpRoute\(/.test(l) && !/^(async )?function /.test(l));
// Run 3 (H1) changed this line: mcpRoute receives ctx, so an alert can run after the answer.
ok(routeLines.length === 1 && routeLines[0].trim() === 'if (MCP_PATHS.indexOf(path) !== -1) { return mcpRoute(request, env, ctx); }', "mcpRoute is reached from one place, for the paths of MCP_PATHS only", routeLines);
// Security review 2026-12-07 (main changed this rule): main's handleFetch now runs a database probe before
// handleFetchRoutes, so the connector's one route line stands in handleFetch itself, ahead of that probe and of
// the session check, and handleFetchRoutes (which only handleFetch calls with a request) never sees a connector path.
const iRoute = workerSrc.indexOf('if (MCP_PATHS.indexOf(path) !== -1) { return mcpRoute(request, env, ctx); }');
const iFetch = workerSrc.indexOf("\nasync function handleFetch(request, env, ctx) {");
const iProbe = workerSrc.indexOf("await movesProbe(env);", iFetch);
const iAuth = workerSrc.indexOf("await authenticate(request, env)", iFetch);
ok(iFetch > 0 && iRoute > iFetch && iRoute < iProbe && iRoute < iAuth, "the connector's route stands in handleFetch before the app's database probe and before the session check");
ok((workerSrc.match(/import\("\.\/mcp\/index\.mjs"\)/g) || []).length === 1 && (workerSrc.match(/import\("\.\/mcp\/data\.mjs"\)/g) || []).length === 1, "the Worker holds exactly one import of the protocol module and one of the data file");

// ---- wrangler.toml
const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
const mcpLines = toml.split("\n").filter((l) => /MCP_ENABLED/.test(l));
ok(mcpLines.length === 1, "wrangler.toml holds exactly one MCP_ENABLED line", mcpLines);
ok(mcpLines.length === 1 && /^MCP_ENABLED\s*=\s*"[01]"\s*$/.test(mcpLines[0]), "its value is \"0\" or \"1\"", mcpLines);
const otherMcp = toml.split("\n").filter((l) => /MCP/.test(l) && !/^MCP_ENABLED\s*=/.test(l));
ok(JSON.stringify(otherMcp) === JSON.stringify(['MCP_PUBLIC_ORIGIN = "https://mcp.resonateai.online"']), "the only other line of wrangler.toml that names MCP is the permanent public address (no key)", otherMcp);
ok(toml.indexOf(mcpLines[0]) > toml.indexOf("[vars]"), "the line is under [vars]");

T.done();
