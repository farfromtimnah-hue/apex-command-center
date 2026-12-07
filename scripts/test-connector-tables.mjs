// T2. Apex connector for Claude: the tables. The migration file is applied to
// an in-memory SQLite database (node:sqlite). Nothing live is touched and the
// file is applied nowhere else by this build.
//
//   node scripts/test-connector-tables.mjs
import { readFileSync, readdirSync } from "node:fs";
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
// Run 3 changed this rule: ai_alert_marks (one row per kind of urgent alert) is the fifth table.
ok(JSON.stringify(tables.map((t) => t.name)) === JSON.stringify(["ai_action_log", "ai_alert_marks", "ai_auth_requests", "ai_connections", "ai_users"]),
  "it creates exactly the five connector tables (run 2 removed ai_auth_codes, run 3 added ai_alert_marks)", tables.map((t) => t.name).join(","));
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
// Run 3 (F1): the pre checks for the coordinator, as comments.
ok(/BEFORE APPLYING, read only checks on the live database/.test(sql) && /^--\s+PRAGMA table_info\(ai_connections\);$/m.test(sql) && /^--\s+SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'ai_action_log_no_delete';$/m.test(sql), "the header holds the two read only pre checks");
ok(/^--\s+ALTER TABLE ai_connections ADD COLUMN code_challenge TEXT;$/m.test(sql) && /^--\s+ALTER TABLE ai_connections ADD COLUMN exchanged_at TEXT;$/m.test(sql) && /^--\s+DROP TRIGGER ai_action_log_no_delete;/m.test(sql), "the header says how to add a missing column and replace an old trigger by hand");
ok(/^--\s+CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations\/2026-12-07_claude_connector\.sql$/m.test(sql), "the apply command carries the account id in front");
ok(/Changed by run 3 \(still not applied\)/i.test(sql), "the header says what run 3 changed");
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
ok(names("ai_alert_marks") === "kind,sent_at" && cols("ai_alert_marks")[0].pk === 1 && cols("ai_alert_marks")[1].notnull === 1, "ai_alert_marks has kind (the primary key) and sent_at (not null)", names("ai_alert_marks"));
const allCols = ["ai_users", "ai_connections", "ai_auth_requests", "ai_action_log", "ai_alert_marks"].flatMap(cols);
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
// Run 3 (I3) changed the delete trigger: it reads the clients table (a row
// leaves only when it is older than 30 days AND its business is gone). The
// live database has that table; here a small one stands in for it, so the
// refusal below is the trigger's own and not a missing table.
db.exec("CREATE TABLE clients (id TEXT PRIMARY KEY)");
db.prepare("INSERT INTO clients (id) VALUES ('biz_1')").run();
const whyNot = (fn) => { try { fn(); return ""; } catch (e) { return String(e.message); } };
ok(/ai_action_log is add only/.test(whyNot(() => db.prepare("DELETE FROM ai_action_log WHERE client_id = 'biz_1'").run())), "DELETE on ai_action_log is rejected by the trigger, with its own message");
ok(sql.indexOf("CREATE TRIGGER IF NOT EXISTS ai_action_log_no_delete\nBEFORE DELETE ON ai_action_log\nWHEN EXISTS (SELECT 1 FROM clients WHERE id = OLD.client_id LIMIT 1) OR OLD.at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')\nBEGIN\n  SELECT RAISE(ABORT, 'ai_action_log is add only');\nEND;") !== -1,
  "the delete trigger is the decided text: it refuses unless the business is gone and the row is older than 30 days (T16 checks what it does)");
ok(/Changed by run 3 \(still not applied\): the delete trigger of ai_action_log/.test(sql), "the header says run 3 changed the delete trigger");
ok(db.prepare("SELECT result FROM ai_action_log WHERE client_id = 'biz_1' AND seq = 1").get().result === "ok", "the row is unchanged after both attempts");
ok(refused(() => db.prepare("INSERT INTO ai_action_log (client_id, seq, at, tool, result) VALUES ('biz_1', 1, ?, 'x', 'ok')").run(NOW)), "the key of ai_action_log is (client_id, seq)");

// ---- ai_alert_marks: one row per kind, never more
db.prepare("INSERT INTO ai_alert_marks (kind, sent_at) VALUES ('counter_down', ?)").run(NOW);
ok(refused(() => db.prepare("INSERT INTO ai_alert_marks (kind, sent_at) VALUES ('counter_down', ?)").run(NOW)), "ai_alert_marks holds one row per kind");
ok(refused(() => db.prepare("INSERT INTO ai_alert_marks (kind, sent_at) VALUES ('row_cap', NULL)").run()), "sent_at cannot be NULL");

// ---- Run 3 (F3a): the ONE new index on login_people, in its own migration file
{
  const dir = new URL("../migrations/", import.meta.url);
  const found = readdirSync(dir).filter((f) => /_login_people_client_status\.sql$/.test(f));
  ok(found.length === 1 && /^\d{4}-\d{2}-\d{2}_login_people_client_status\.sql$/.test(found[0]), "there is exactly one index migration file, named by its date", found.join(","));
  const text = found.length === 1 ? readFileSync(new URL(found[0], dir), "utf8") : "";
  const body = text.replace(/^\s*--[^\n]*$/gm, "").trim();
  ok(body === "CREATE INDEX IF NOT EXISTS idx_login_people_client_status ON login_people (client_id, status);", "it holds exactly one statement: the composite index on (client_id, status), with no partial WHERE", body);
  ok(/add only/i.test(text) && /NOT applied/i.test(text) && /PRAGMA index_list\(login_people\);/.test(text) && /CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations\//.test(text) && /active people count/i.test(text),
    "its header says add only, what the index serves, not applied, the read only pre check and the apply command");
  ok(!/idx_login_people_client_status/.test(code), "the connector migration does NOT hold this index");
  const live = new DatabaseSync(":memory:");
  live.exec(readFileSync(new URL("../scripts/fixtures/live-schema-2026-10-30.sql", import.meta.url), "utf8"));
  const shape = () => JSON.stringify(live.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'idx_login_people_client_status' ORDER BY type, name").all());
  const peopleCols = () => JSON.stringify(live.prepare("PRAGMA table_info(login_people)").all());
  const peopleIdx = () => live.prepare("PRAGMA index_list(login_people)").all().map((r) => r.name).sort();
  live.prepare("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status) VALUES ('p1', 'biz_1', 'client', 'Pat', '+15550000001', 'disabled')").run();
  const before = { shape: shape(), cols: peopleCols(), idx: peopleIdx(), rows: JSON.stringify(live.prepare("SELECT * FROM login_people").all()) };
  ok(!refused(() => live.exec(text)) && !refused(() => live.exec(text)), "the index file applies to a copy of the live schema, twice");
  ok(peopleCols() === before.cols && JSON.stringify(live.prepare("SELECT * FROM login_people").all()) === before.rows, "login_people has the same columns and the same rows after it");
  ok(JSON.stringify(peopleIdx()) === JSON.stringify(before.idx.concat(["idx_login_people_client_status"]).sort()), "login_people has the same indexes plus exactly idx_login_people_client_status", peopleIdx().join(","));
  const made = live.prepare("SELECT sql FROM sqlite_master WHERE name = 'idx_login_people_client_status'").get();
  ok(made && /ON login_people \(client_id, status\)$/.test(made.sql) && !/WHERE/i.test(made.sql) && JSON.stringify(live.prepare("PRAGMA index_info(idx_login_people_client_status)").all().map((r) => r.name)) === '["client_id","status"]', "it is on (client_id, status), not partial", made && made.sql);
  ok(shape() === before.shape, "no other table, index or trigger of the schema changed");
}

// ---- the (client_id, username) index: the owner check reads ONE login's people,
// not every person of the business (a large business could not connect).
{
  const dir = new URL("../migrations/", import.meta.url);
  const found = readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}_login_people_client_username\.sql$/.test(f));
  const text = found.length === 1 ? readFileSync(new URL(found[0], dir), "utf8") : "";
  ok(text.replace(/^\s*--[^\n]*$/gm, "").trim() === "CREATE INDEX IF NOT EXISTS idx_login_people_client_username ON login_people (client_id, username);", "the username index file holds exactly one add only statement", found.join(","));
  const live = new DatabaseSync(":memory:");
  live.exec(readFileSync(new URL("../scripts/fixtures/live-schema-2026-10-30.sql", import.meta.url), "utf8"));
  for (const f of readdirSync(dir).filter((n) => /_login_people_client_(status|username)\.sql$/.test(n))) { live.exec(readFileSync(new URL(f, dir), "utf8")); }
  const plan = live.prepare("EXPLAIN QUERY PLAN SELECT id, status FROM login_people WHERE client_id = ? AND username = ? LIMIT 50").all("b", "u").map((r) => r.detail).join(" | ");
  ok(plan === "SEARCH login_people USING INDEX idx_login_people_client_username (client_id=? AND username=?)", "the people read of one login searches on both columns", plan);
  ok(readFileSync(new URL("../worker/mcp/data.mjs", import.meta.url), "utf8").indexOf('peopleOfLogin: "SELECT id, status FROM login_people WHERE client_id = ? AND username = ? LIMIT 50"') !== -1, "and that is the Worker's own statement");
}

// ---- the (client_id, role) index: the owner read of a Google sign in.
{
  const dir = new URL("../migrations/", import.meta.url);
  const found = readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}_login_people_client_role\.sql$/.test(f));
  const text = found.length === 1 ? readFileSync(new URL(found[0], dir), "utf8") : "";
  ok(text.replace(/^\s*--[^\n]*$/gm, "").trim() === "CREATE INDEX IF NOT EXISTS idx_login_people_client_role ON login_people (client_id, role);", "the role index file holds exactly one add only statement", found.join(","));
  const live = new DatabaseSync(":memory:");
  live.exec(readFileSync(new URL("../scripts/fixtures/live-schema-2026-10-30.sql", import.meta.url), "utf8"));
  for (const f of readdirSync(dir).filter((n) => /_login_people_client_(status|username|role)\.sql$/.test(n))) { live.exec(readFileSync(new URL(f, dir), "utf8")); }
  const plan = live.prepare("EXPLAIN QUERY PLAN SELECT id, status FROM login_people WHERE client_id = ? AND role = 'client' LIMIT 50").all("b").map((r) => r.detail).join(" | ");
  ok(plan === "SEARCH login_people USING INDEX idx_login_people_client_role (client_id=? AND role=?)", "the owner read by role searches on both columns", plan);
  ok(readFileSync(new URL("../worker/mcp/data.mjs", import.meta.url), "utf8").indexOf("peopleOfOwner: \"SELECT id, status FROM login_people WHERE client_id = ? AND role = 'client' LIMIT 50\"") !== -1, "and that is the Worker's own statement");
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
