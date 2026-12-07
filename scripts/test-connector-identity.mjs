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
for (const k of Object.keys(all)) {
  const src = all[k];
  for (const table of LOGIN_TABLES) {
    const re = new RegExp("\\b(INSERT\\s+(OR\\s+\\w+\\s+)?INTO|UPDATE|REPLACE\\s+INTO|DELETE\\s+FROM)\\s+" + table + "\\b", "i");
    ok(!re.test(src), k + ": no INSERT or UPDATE names " + table);
    ok(!new RegExp("\\b" + table + "\\b").test(src), k + ": the table " + table + " is not named at all");
  }
  ok(src.indexOf("capt_") === -1, k + ": the string capt_ does not appear");
  ok(!/\b(INSERT\s+(OR\s+\w+\s+)?INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|REPLACE\s+INTO)\b/i.test(src), k + ": no statement that writes to D1 at all (run 1 writes nothing)");
  ok(!/login_role|password|passkey|authenticateClientToken|verifyFirebaseToken|AUTH_CACHE/.test(src), k + ": no password, passkey, login_role or login helper");
}
// The only places the Worker names the connector's prefix: the one line in
// authenticateInner, and nothing that would make it a session.
const lines = workerSrc.split("\n").filter((l) => l.indexOf("apxai_") !== -1 && !/^\s*\/\//.test(l));
ok(lines.length === 1 && lines[0].trim() === 'if (token.indexOf("apxai_") === 0) { return null; }', "outside comments the Worker names apxai_ once: the line that makes it no login", lines);
ok(!/["'`]\/oauth|\.well-known\/oauth-authorization-server/.test(block) && !/path === "\/(?!mcp")[a-z/.-]*"[^\n]*mcpRoute/.test(workerSrc), "run 1 adds no route but /mcp (no /oauth route)");
const routeLines = workerSrc.split("\n").filter((l) => /mcpRoute\(/.test(l) && !/^(async )?function /.test(l));
ok(routeLines.length === 1 && routeLines[0].trim() === 'if (path === "/mcp") { return mcpRoute(request, env); }', "mcpRoute is reached from one place, for the path /mcp only", routeLines);
const iRoute = workerSrc.indexOf('if (path === "/mcp") { return mcpRoute(request, env); }');
const iRoutes = workerSrc.indexOf("\nasync function handleFetchRoutes(");
const iOptions = workerSrc.indexOf('if (method === "OPTIONS") {', iRoutes);
ok(iRoutes > 0 && iRoute > iRoutes && iRoute < iOptions, "the /mcp route stands in handleFetchRoutes before the OPTIONS block");

// ---- wrangler.toml
const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
const mcpLines = toml.split("\n").filter((l) => /MCP_ENABLED/.test(l));
ok(mcpLines.length === 1, "wrangler.toml holds exactly one MCP_ENABLED line", mcpLines);
ok(mcpLines.length === 1 && /^MCP_ENABLED\s*=\s*"[01]"\s*$/.test(mcpLines[0]), "its value is \"0\" or \"1\"", mcpLines);
ok(toml.split("\n").filter((l) => /MCP/.test(l)).length === 1, "no other line of wrangler.toml names MCP (no origin, no key)");
ok(toml.indexOf(mcpLines[0]) > toml.indexOf("[vars]"), "the line is under [vars]");

T.done();
