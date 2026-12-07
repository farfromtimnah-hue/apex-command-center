// T2. Apex connector for Claude: the tables. The migration file is applied to
// an in-memory SQLite database (node:sqlite). Nothing live is touched and the
// file is applied nowhere else by this build.
//
//   node scripts/test-connector-tables.mjs
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const FILE = "migrations/2026-12-07_claude_connector.sql";
let fail = 0, pass = 0;
const ok = (c, m, d) => { console.log((c ? "PASS  " : "FAIL  ") + m + (c ? "" : (d ? "  -> " + d : ""))); if (c) { pass++; } else { fail++; } };
const refused = (fn) => { try { fn(); return false; } catch (e) { return true; } };

let sql = "";
try { sql = readFileSync(new URL("../" + FILE, import.meta.url), "utf8"); } catch (e) { sql = ""; }
ok(sql.length > 0, "the migration file exists: " + FILE);
if (!sql) { console.log("\n" + pass + " passed, " + fail + " failed"); process.exit(1); }

const db = new DatabaseSync(":memory:");
ok(!refused(() => db.exec(sql)), "the migration applies to an empty in-memory database");
ok(!refused(() => db.exec(sql)), "applying it a second time changes nothing and does not fail");

const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
ok(JSON.stringify(tables.map((t) => t.name)) === JSON.stringify(["ai_action_log", "ai_auth_requests", "ai_connections", "ai_users"]),
  "it creates exactly the four connector tables (run 2 removed ai_auth_codes)", tables.map((t) => t.name).join(","));
ok(tables.every((t) => /WITHOUT ROWID/i.test(t.sql)), "every table is WITHOUT ROWID");
const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name").all().map((r) => r.name);
ok(JSON.stringify(indexes) === JSON.stringify(["idx_ai_auth_requests_expires", "idx_ai_connections_client_gen", "idx_ai_connections_live", "idx_ai_users_client", "idx_ai_users_live"]),
  "only the five named indexes exist", indexes.join(","));
const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all().map((r) => r.name);
ok(triggers.length === 2, "exactly two triggers exist", triggers.join(","));

// ---- the file text
const code = sql.replace(/^\s*--[^\n]*$/gm, "");
ok(!/datetime\s*\(/i.test(sql), "the file holds no datetime(");
ok(!/CURRENT_TIMESTAMP/i.test(sql), "the file holds no CURRENT_TIMESTAMP");
ok(!/\b(ALTER|DROP|INSERT|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/i.test(code), "it changes no existing table and writes no row (no ALTER, DROP, INSERT, UPDATE or DELETE statement)");
ok(/wrangler d1 execute/.test(sql) && /NOT applied/i.test(sql) && /Changed by run 2 \(still not applied\)/i.test(sql), "the header holds the apply command, says it is not applied and says what run 2 changed");
ok(!/ai_auth_codes\b(?! and its index are gone)/.test(sql), "the file creates no ai_auth_codes table and no index on it");
ok(!/raised on every rotation/i.test(sql) && /never on a refresh\s+-- rotation|never on a refresh\s*\n-- rotation/i.test(sql), "the comment on token_gen no longer says it is raised on every rotation");
const indexSql = Object.fromEntries(db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").all().map((r) => [r.name, r.sql.replace(/\s+/g, " ")]));
ok(/ON ai_connections \(client_id, token_gen\)$/.test(indexSql.idx_ai_connections_client_gen || ""), "idx_ai_connections_client_gen is on (client_id, token_gen)", indexSql.idx_ai_connections_client_gen);
ok(/ON ai_connections \(client_id\) WHERE revoked_at IS NULL$/.test(indexSql.idx_ai_connections_live || ""), "idx_ai_connections_live is a partial index on (client_id) WHERE revoked_at IS NULL", indexSql.idx_ai_connections_live);
ok(/ON ai_users \(client_id\) WHERE status <> 'ended'$/.test(indexSql.idx_ai_users_live || ""), "idx_ai_users_live is a partial index on (client_id) WHERE status <> 'ended'", indexSql.idx_ai_users_live);
const cols = (t) => db.prepare("PRAGMA table_info(" + t + ")").all();
const names = (t) => cols(t).map((c) => c.name).join(",");
ok(names("ai_users") === "id,client_id,app,display_name,leads_on,calendar_on,projects_on,estimates_on,prices_on,finances_on,status,created_at,updated_at", "ai_users has the named columns", names("ai_users"));
ok(names("ai_connections") === "id,ai_user_id,client_id,approver_kind,approver_key,approver_person_id,approver_role,client_identity,redirect_uri,resource,approved_at,last_used_at,revoked_at,revoked_reason,token_gen,rotated_at,code_challenge,exchanged_at", "ai_connections has the named columns (run 2 added code_challenge and exchanged_at)", names("ai_connections"));
ok(names("ai_auth_requests") === "id,client_identity,redirect_uri,state,code_challenge,resource,scope,cookie_hash,ticket_hash,client_id,created_at,expires_at,decided_at,decision,approver_kind,approver_key,approver_person_id,approver_role,approved_at,used_at", "ai_auth_requests has the named columns", names("ai_auth_requests"));
ok(names("ai_action_log") === "client_id,seq,at,connection_id,ai_user_id,oauth_client,tool,arg_names,record_ids,result,error_code,result_bytes,rows_read,rows_written", "ai_action_log has the named columns", names("ai_action_log"));
const allCols = ["ai_users", "ai_connections", "ai_auth_requests", "ai_action_log"].flatMap(cols);
ok(allCols.every((c) => c.dflt_value === null || /^('[a-zA-Z]*'|0)$/.test(String(c.dflt_value))), "no column default makes a timestamp (defaults are 0 or a fixed word)",
  allCols.filter((c) => c.dflt_value !== null).map((c) => c.name + "=" + c.dflt_value).join(","));

// ---- ai_users: the six switches
const NOW = "2026-12-07T12:00:00.000Z";
db.prepare("INSERT INTO ai_users (id, client_id, created_at, updated_at) VALUES ('aiu_1', 'biz_1', ?, ?)").run(NOW, NOW);
const u = db.prepare("SELECT * FROM ai_users WHERE id = 'aiu_1'").get();
const SW = ["leads_on", "calendar_on", "projects_on", "estimates_on", "prices_on", "finances_on"];
ok(SW.every((k) => u[k] === 0), "all six switches default to 0", JSON.stringify(u));
ok(u.status === "pending", "a new ai_users row is pending, not active", u.status);
ok(u.app === "claude" && u.display_name === "Claude", "app is claude and display_name is Claude");
SW.forEach((k) => {
  ok(refused(() => db.prepare("UPDATE ai_users SET " + k + " = 2 WHERE id = 'aiu_1'").run()), "CHECK refuses " + k + " = 2");
  ok(refused(() => db.prepare("UPDATE ai_users SET " + k + " = NULL WHERE id = 'aiu_1'").run()), k + " cannot be NULL");
});
ok(!refused(() => db.prepare("UPDATE ai_users SET leads_on = 1 WHERE id = 'aiu_1'").run()), "a switch can be set to 1");
ok(refused(() => db.prepare("UPDATE ai_users SET status = 'owner' WHERE id = 'aiu_1'").run()), "CHECK refuses an unknown status");
["pending", "active", "ended"].forEach((s) => ok(!refused(() => db.prepare("UPDATE ai_users SET status = ? WHERE id = 'aiu_1'").run(s)), "status " + s + " is accepted"));

// ---- ai_connections
db.prepare("INSERT INTO ai_connections (id, ai_user_id, client_id, approver_kind, resource) VALUES ('aic_1', 'aiu_1', 'biz_1', 'login', 'https://connector.example/mcp')").run();
ok(db.prepare("SELECT token_gen FROM ai_connections WHERE id = 'aic_1'").get().token_gen === 0, "token_gen defaults to 0");
ok(refused(() => db.prepare("UPDATE ai_connections SET approver_kind = 'staff' WHERE id = 'aic_1'").run()), "CHECK refuses an approver_kind that is not login or google");
ok(refused(() => db.prepare("UPDATE ai_connections SET token_gen = NULL WHERE id = 'aic_1'").run()), "token_gen cannot be NULL");

// ---- ai_action_log: add only
db.prepare("INSERT INTO ai_action_log (client_id, seq, at, tool, result) VALUES ('biz_1', 1, ?, 'list_calendar', 'ok')").run(NOW);
ok(refused(() => db.prepare("UPDATE ai_action_log SET result = 'changed' WHERE client_id = 'biz_1'").run()), "UPDATE on ai_action_log is rejected by the trigger");
ok(refused(() => db.prepare("DELETE FROM ai_action_log WHERE client_id = 'biz_1'").run()), "DELETE on ai_action_log is rejected by the trigger");
ok(db.prepare("SELECT result FROM ai_action_log WHERE client_id = 'biz_1' AND seq = 1").get().result === "ok", "the row is unchanged after both attempts");
ok(refused(() => db.prepare("INSERT INTO ai_action_log (client_id, seq, at, tool, result) VALUES ('biz_1', 1, ?, 'x', 'ok')").run(NOW)), "the key of ai_action_log is (client_id, seq)");

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
