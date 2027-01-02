// T16. Apex connector for Claude: the log hold and the scheduled purge (I3 to
// I6). The action log is add only. A row leaves in one way only: it is older
// than 30 days AND its business no longer exists, and then the purge removes
// it in small batches. A temporary database in memory with the migration
// applied, the real ClaudeBudget class behind a fake namespace, and the
// Worker's real scheduled handler. No network, no production data.
//
// The delete trigger compares with the clock of the DATABASE (the one place
// that does), so this file sets the fake clock of the Worker to the real time.
//
//   node scripts/test-connector-loghold.mjs
import { readFileSync } from "node:fs";
import { MIGRATION, mod, clock, makeWorld, makeDb, plantBusiness, planOf, connectorBlock, stripComments, makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const S = mod.MCP_STATEMENTS;
const root = new URL("../", import.meta.url);
const migration = readFileSync(new URL(MIGRATION, root), "utf8");
const wrangler = readFileSync(new URL("wrangler.toml", root), "utf8");
const workerSrc = readFileSync(new URL("worker/index.js", root), "utf8");
const DAY = 86400000;
const PURGE_CRON = "40 7 * * *";
const FIVE_CRON = "*/5 * * * *";
// One statement the five minute work makes on every tick (the appointment reminders).
const FIVE_MINUTE_SPY = /^SELECT id, client_id, client_name, date, time, session_type, location, created_by, send_text_reminder FROM sessions/;
const allLogs = [];
const savedClock = clock.now;

// The real time, read from the database clock itself.
{
  const d = makeDb();
  clock.now = Number(d.raw.prepare("SELECT CAST(strftime('%s', 'now') AS INTEGER) AS s").get().s) * 1000;
}
const iso = (ms) => new Date(ms).toISOString();
const daysAgo = (n) => iso(clock.now - n * DAY);

function world(o) {
  const w = makeWorld(o || {});
  w.env.TELEGRAM_BOT_TOKEN = "test-bot-token";
  w.env.TELEGRAM_ALERT_CHAT_ID = "test-chat";
  w.sent = [];
  w.fetch = async function (url, init) { if (String(url).indexOf("https://api.telegram.org/") === 0) { w.sent.push(new URLSearchParams(String((init && init.body) || "")).get("text")); } return new Response("{}", { status: 200 }); };
  // The Worker's real scheduled handler, with the given cron. Answers the log lines of the tick.
  w.tick = async function (cron, noCtx) {
    const waits = [], logs = [];
    const realLog = console.log, realErr = console.error, realFetch = globalThis.fetch;
    console.log = function (...a) { logs.push(a.join(" ")); }; console.error = function (...a) { logs.push(a.join(" ")); };
    globalThis.fetch = w.fetch;
    let thrown = null;
    try {
      await w.W.default.scheduled({ cron: cron, scheduledTime: clock.now }, w.env, noCtx ? undefined : { waitUntil: function (p) { waits.push(p); } });
      await Promise.all(waits);
    } catch (e) { thrown = e; }
    console.log = realLog; console.error = realErr; globalThis.fetch = realFetch;
    w.waits = waits.length;
    if (thrown) { throw thrown; }
    return logs;
  };
  w.purge = async function () { const logs = await w.tick(PURGE_CRON); logs.forEach((l) => allLogs.push(l)); return logs; };
  return w;
}
// Log rows of a business: n rows, the first written `age` days ago, one second apart.
let planted = 0;
function logRows(w, biz, n, age, from) {
  const st = w.d.raw.prepare("INSERT INTO ai_action_log (client_id, seq, at, tool, arg_names, result) VALUES (?, ?, ?, 'list_calendar', '[]', 'ok')");
  for (let i = 0; i < n; i++) { st.run(biz, (from || 0) + i + 1, iso(clock.now - age * DAY + i * 1000)); planted++; }
}
const rowsOf = (w, biz) => w.d.raw.prepare("SELECT COUNT(*) AS c FROM ai_action_log WHERE client_id = ?").get(biz).c;
const refused = (w, sql, ...binds) => { try { w.d.raw.prepare(sql).run(...binds); return ""; } catch (e) { return String(e.message); } };
const business = (w, id) => plantBusiness(w.d, { biz: id, name: "Co " + id, username: "owner-" + id, email: id + "@example.test" });
const cursor = (w) => { const r = w.ns.stateRows("mcp_purge").filter((x) => x.name === "mcp_purge_cursor")[0]; return r ? r.v : undefined; };
const purgeStatements = (w, from) => w.d.statements.slice(from || 0).filter((q) => q === S.purgeNextBusiness || q === S.businessExists || q === S.purgeOld);

// ======================================================================
// 1. I3: the trigger, in the migration file and in a database.
// ======================================================================
{
  const want = "CREATE TRIGGER IF NOT EXISTS ai_action_log_no_delete\nBEFORE DELETE ON ai_action_log\nWHEN EXISTS (SELECT 1 FROM clients WHERE id = OLD.client_id LIMIT 1) OR OLD.at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')\nBEGIN\n  SELECT RAISE(ABORT, 'ai_action_log is add only');\nEND;";
  ok(migration.indexOf(want) !== -1 && migration.split("CREATE TRIGGER IF NOT EXISTS ai_action_log_no_delete").length === 2, "the migration holds the delete trigger exactly as decided, once");
  const L = makeWorld().W.MCP_LIMITS;
  const days = /'now', '-(\d+) days'\)/.exec(migration);
  ok(days && Number(days[1]) === L.logHoldDays && L.logHoldDays === 30, "the 30 days of the trigger agree with MCP_LIMITS.logHoldDays", days && days[1]);
  ok((migration.match(/strftime\(|datetime\(|CURRENT_TIMESTAMP/g) || []).length === 1, "the trigger is the ONE place of the migration that reads the clock of the database");
  ok(/CREATE TRIGGER IF NOT EXISTS ai_action_log_no_update\nBEFORE UPDATE ON ai_action_log\nBEGIN\n  SELECT RAISE\(ABORT, 'ai_action_log is add only'\);\nEND;/.test(migration), "the update trigger did not change: every update is refused");
  ok(/Changed by run 3 \(still not applied\): the delete trigger of ai_action_log/.test(migration) && /ai_alert_marks/.test(migration.slice(0, migration.indexOf("CREATE TABLE"))), "the header of the file says what run 3 changed: this trigger and the table ai_alert_marks");
}
{
  const w = world();
  business(w, "biz_here");
  logRows(w, "biz_here", 1, 0); logRows(w, "biz_here", 1, 29, 1); logRows(w, "biz_here", 1, 31, 2); logRows(w, "biz_here", 1, 400, 3);
  for (const [seq, age] of [[1, "written now"], [2, "29 days old"], [3, "31 days old"], [4, "400 days old"]]) {
    const why = refused(w, "DELETE FROM ai_action_log WHERE client_id = 'biz_here' AND seq = ?", seq);
    ok(/ai_action_log is add only/.test(why), "a DELETE of a log row of a business that EXISTS is refused by the trigger: a row " + age, why);
  }
  ok(/ai_action_log is add only/.test(refused(w, "DELETE FROM ai_action_log WHERE client_id = 'biz_here'")) && rowsOf(w, "biz_here") === 4, "and so is a DELETE of all of them: the four rows are still there");
  logRows(w, "biz_gone", 1, 0); logRows(w, "biz_gone", 1, 29, 1); logRows(w, "biz_gone", 1, 31, 2);
  ok(/ai_action_log is add only/.test(refused(w, "DELETE FROM ai_action_log WHERE client_id = 'biz_gone' AND seq = 1")), "a DELETE of a row written now, of a business with no clients row, is refused");
  ok(/ai_action_log is add only/.test(refused(w, "DELETE FROM ai_action_log WHERE client_id = 'biz_gone' AND seq = 2")), "a DELETE of a row 29 days old, of a business with no clients row, is refused");
  ok(/ai_action_log is add only/.test(refused(w, "DELETE FROM ai_action_log WHERE client_id = 'biz_gone'")) && rowsOf(w, "biz_gone") === 3, "a DELETE that holds one young row is refused whole: nothing was deleted");
  ok(refused(w, "DELETE FROM ai_action_log WHERE client_id = 'biz_gone' AND seq = 3") === "" && rowsOf(w, "biz_gone") === 2, "ONLY a row older than 30 days of a business with no clients row may be deleted");
  for (const sql of ["UPDATE ai_action_log SET result = 'x' WHERE client_id = 'biz_gone'", "UPDATE ai_action_log SET at = '2000-01-01T00:00:00.000Z' WHERE client_id = 'biz_here' AND seq = 1"]) {
    ok(/ai_action_log is add only/.test(refused(w, sql)), "an UPDATE is always refused (a row cannot be made to look old): " + sql.slice(0, 40));
  }
}

// ======================================================================
// 2. I5: the purge.
// ======================================================================
{
  const w = world();
  business(w, "biz_here");
  logRows(w, "biz_gone", 10, 40);    // old, its business is gone: purged
  logRows(w, "biz_here", 10, 400);   // very old, its business exists: kept
  logRows(w, "biz_young", 10, 29);   // its business is gone, but younger than 30 days: kept
  const logs = await w.purge();
  ok(rowsOf(w, "biz_gone") === 0, "the purge deletes rows older than 30 days of a business with no clients row", rowsOf(w, "biz_gone"));
  ok(rowsOf(w, "biz_here") === 10, "the purge never deletes a row of a business that exists, whatever its age", rowsOf(w, "biz_here"));
  ok(rowsOf(w, "biz_young") === 10, "the purge leaves rows younger than 30 days, even when their business is gone", rowsOf(w, "biz_young"));
  ok(logs.filter((l) => /^mcp_rows \d+ \d+ \d+$/.test(l)).length === 1 && logs.every((l) => /^mcp_rows \d+ \d+ \d+$/.test(l)), "the run writes exactly one mcp_rows line and nothing else", logs);
  ok(w.sent.length === 0 && w.d.alerts().length === 0, "a good run sends no alert");
  ok(w.ns.calls.every((c) => c.name === "mcp_purge" && (c.method === "mcpCursorGet" || c.method === "mcpCursorSet")), "its only Durable Object calls are the cursor of the object mcp_purge: it adds no rows to any counter", w.ns.calls.map((c) => c.name + " " + c.method));
  ok(w.ns.state("mcp_purge").alarm === null, "the cursor object has no alarm");
  // Several more runs: nothing else ever goes.
  for (let i = 0; i < 6; i++) { await w.purge(); }
  ok(rowsOf(w, "biz_here") === 10 && rowsOf(w, "biz_young") === 10, "six more runs delete nothing more");
  // The business that existed is deleted: its rows, all older than 30 days, go on a later run.
  w.d.raw.prepare("DELETE FROM clients WHERE id = 'biz_here'").run();
  for (let i = 0; i < 4; i++) { await w.purge(); }
  ok(rowsOf(w, "biz_here") === 0 && rowsOf(w, "biz_young") === 10, "once a business is deleted its rows older than 30 days are purged; the young rows of the other stay");
  // The young rows age: after the hold they go too.
  clock.now += 2 * DAY;
  await w.purge();
  ok(rowsOf(w, "biz_young") === 10, "(the Worker's clock alone moving does not open the trigger: the database clock decides)");
  clock.now -= 2 * DAY;
}
{
  // A run deletes at most 50 rows; 120 old rows are emptied in three runs.
  const w = world();
  logRows(w, "biz_gone", 120, 45);
  const L = w.W.MCP_LIMITS;
  const left = [];
  for (let i = 0; i < 3; i++) { await w.purge(); left.push(rowsOf(w, "biz_gone")); }
  ok(JSON.stringify(left) === JSON.stringify([70, 20, 0]), "a business with 120 old rows is emptied in three runs: 50, 50, then 20", left);
  ok(L.purgeRowsPerRun === 50 && /AND seq < \(SELECT seq \+ 50 FROM /.test(S.purgeOld), "the 50 of the statement is MCP_LIMITS.purgeRowsPerRun");
  const oldest = w.d.raw.prepare("SELECT COUNT(*) AS c FROM ai_action_log").get().c;
  ok(oldest === 0, "nothing is left");
  // Two businesses that are gone, with many rows: still at most 50 a run.
  const w2 = world();
  logRows(w2, "biz_a", 80, 60); logRows(w2, "biz_b", 80, 60);
  const total = () => w2.d.raw.prepare("SELECT COUNT(*) AS c FROM ai_action_log").get().c;
  const steps = [];
  for (let i = 0; i < 5; i++) { const before = total(); await w2.purge(); steps.push(before - total()); }
  ok(steps.every((n) => n <= 50) && steps.reduce((a, b) => a + b, 0) === 160 && total() === 0, "with two gone businesses of 80 rows each, every run deletes at most 50 rows, and five runs empty both", steps);
  // The oldest rows go first.
  const w3 = world();
  logRows(w3, "biz_gone", 60, 50);
  await w3.purge();
  const seqs = w3.d.raw.prepare("SELECT MIN(seq) AS lo, MAX(seq) AS hi, COUNT(*) AS c FROM ai_action_log WHERE client_id = 'biz_gone'").get();
  ok(seqs.lo === 51 && seqs.hi === 60 && seqs.c === 10, "a run deletes the oldest rows first (the lowest seq)", seqs);
}
{
  // At most purgeBusinessesPerRun businesses a run, and the cursor carries on.
  const w = world();
  const L = w.W.MCP_LIMITS;
  for (let i = 0; i < 25; i++) { const id = "biz_" + String(i).padStart(2, "0"); business(w, id); logRows(w, id, 1, 90); }
  logRows(w, "biz_zz_gone", 3, 90);
  let from = w.d.statements.length;
  await w.purge();
  let ran = purgeStatements(w, from);
  ok(ran.filter((q) => q === S.purgeNextBusiness).length === L.purgeBusinessesPerRun && L.purgeBusinessesPerRun === 10 && ran.length === 20 && ran.every((q) => q !== S.purgeOld), "one run looks at 10 businesses at most: 10 searches and 10 existence checks, and no delete for a business that exists", ran.length);
  ok(cursor(w) === "biz_09", "the cursor is the last business id it finished with", cursor(w));
  from = w.d.statements.length;
  await w.purge();
  ok(cursor(w) === "biz_19" && purgeStatements(w, from).length === 20, "the next run starts after the cursor", cursor(w));
  from = w.d.statements.length;
  await w.purge();
  ran = purgeStatements(w, from);
  ok(rowsOf(w, "biz_zz_gone") === 0 && ran.filter((q) => q === S.purgeOld).length === 1 && cursor(w) === "biz_24", "the third run reaches the business that is gone and purges it; the run stops there, and that business is looked at again next time", [rowsOf(w, "biz_zz_gone"), cursor(w)]);
  from = w.d.statements.length;
  await w.purge();
  ok(cursor(w) === "" && purgeStatements(w, from).length === 1, "when no business is left after the cursor it wraps to the start and stops", [cursor(w), purgeStatements(w, from).length]);
  from = w.d.statements.length;
  await w.purge();
  ok(cursor(w) === "biz_09" && w.d.statements.slice(from).filter((q) => Object.values(S).indexOf(q) !== -1).length <= L.statements.purge, "and the walk starts again; a run never passes its statement limit of 30");
  ok(w.d.raw.prepare("SELECT COUNT(*) AS c FROM ai_action_log").get().c === 25, "the 25 businesses that exist kept their rows");
}
{
  // The cursor object failing: the run starts from the beginning and logs a fixed word.
  const w = world({ budget: { broken: true } });
  logRows(w, "biz_gone", 5, 40);
  const logs = await w.purge();
  ok(rowsOf(w, "biz_gone") === 0 && logs.filter((l) => l === "mcp_purge_cursor Error").length === 2 && logs.filter((l) => /^mcp_rows /.test(l)).length === 1, "when the cursor object throws the purge starts from the beginning, still purges, and logs the fixed word", logs);
  ok(w.sent.length === 0, "that sends no alert: the purge itself did not fail");
}

// ======================================================================
// 3. I5.4: quiet on a missing table, loud on any other failure.
// ======================================================================
{
  const w = world();
  w.d.raw.exec("DROP TABLE ai_action_log");
  const logs = await w.purge();
  ok(w.sent.length === 0 && logs.every((l) => !/purge_failed/.test(l)), "a missing connector table: the purge returns quietly, with no alert", logs);
  // The trigger refusing: the alert.
  const w2 = world();
  logRows(w2, "biz_gone", 5, 40);
  w2.d.raw.exec("DROP TRIGGER ai_action_log_no_delete; CREATE TRIGGER ai_action_log_no_delete BEFORE DELETE ON ai_action_log BEGIN SELECT RAISE(ABORT, 'ai_action_log is add only'); END;");
  const logs2 = await w2.purge();
  const hour = new Date(clock.now).toISOString().slice(0, 13);
  ok(rowsOf(w2, "biz_gone") === 5 && logs2.indexOf("purge_failed Error") !== -1, "when the trigger refuses the delete (the run 2 trigger is still there), nothing is deleted and the fixed word purge_failed is logged", logs2);
  ok(w2.sent.length === 1 && w2.sent[0] === "Apex Claude connector: the scheduled purge of the action log failed at UTC hour " + hour + ". No log row was lost. Check the connector tables in the database.", "and the purge_failed alert is sent, with the fixed text", w2.sent);
  ok(logs2.filter((l) => /^mcp_rows /.test(l)).length === 1, "the mcp_rows line is still written");
  await w2.purge(); await w2.purge();
  ok(w2.sent.length === 1, "two more failing runs in the same hour send nothing more", w2.sent.length);
  // A failed read.
  const w3 = world();
  logRows(w3, "biz_gone", 5, 40);
  w3.d.throwsOn = { test: (q) => q === S.businessExists };
  const logs3 = await w3.purge();
  ok(rowsOf(w3, "biz_gone") === 5 && w3.sent.length === 1 && /the scheduled purge of the action log failed/.test(w3.sent[0]) && logs3.indexOf("purge_failed Error") !== -1, "a failed read of clients deletes nothing (a business is never taken for gone) and sends the alert", [rowsOf(w3, "biz_gone"), w3.sent.length]);
  ok(logs2.concat(logs3).every((l) => /^(purge_failed [A-Za-z]*|mcp_[a-z_]+ [A-Za-z]*|mcp_rows \d+ \d+ \d+)$/.test(l) && l.indexOf("biz_gone") === -1), "the log lines are fixed words with an error name, and name no business", logs2.concat(logs3));
}

// ======================================================================
// 4. I4: the schedule.
// ======================================================================
{
  const L = makeWorld().W.MCP_LIMITS;
  const crons = /^crons = (\[.*\])$/m.exec(wrangler);
  ok(crons && crons[1] === '["*/5 * * * *", "40 7 * * *"]' && JSON.parse(crons[1])[1] === L.purgeCron && L.purgeCron === PURGE_CRON, "wrangler.toml has the two crons, and the second is MCP_LIMITS.purgeCron", crons && crons[1]);
  ok((wrangler.match(/^crons = /gm) || []).length === 1, "there is one crons line");
  const a = workerSrc.indexOf("    scheduled: async function(event, env, ctx) {");
  const body = stripComments(workerSrc.slice(a, a + 1200));
  ok(a > 0 && /scheduled: async function\(event, env, ctx\) \{\s*installSendBlock\(env\);\s*if \(event && event\.cron === MCP_LIMITS\.purgeCron\) \{\s*if \(ctx && typeof ctx\.waitUntil === "function"\) \{ ctx\.waitUntil\(mcpPurge\(env\)\); \} else \{ await mcpPurge\(env\); \}(?:\s*if \(String\(env\.PHONE_VOICE_ENABLED \|\| ""\) === "1"\) \{ await phoneRetentionTick\(env, ctx\); \})?\s*return;\s*\}/.test(body),
    "the scheduled handler returns early on the purge cron, right after the guard that blocks sends in test runs, and before any other work");
  ok((workerSrc.match(/mcpPurge\(/g) || []).length === 3, "mcpPurge is defined once and called from that one place (twice in its one line)");
  // Phone add-on retention (added 2027-01-02, Nicole's yes): the ONE allowed extra line in that branch, and only while PHONE_VOICE_ENABLED is "1".
  ok(/else \{ await mcpPurge\(env\); \}\s*if \(String\(env\.PHONE_VOICE_ENABLED \|\| ""\) === "1"\) \{ await phoneRetentionTick\(env, ctx\); \}\s*return;/.test(body), "the purge branch holds exactly one added line, the phone retention call, guarded by PHONE_VOICE_ENABLED, after mcpPurge and before the return");
  ok((workerSrc.match(/phoneRetentionTick\(/g) || []).length === 2 && (workerSrc.match(/PHONE\.retentionJob\(/g) || []).length === 1, "phoneRetentionTick is defined once and called from that one place");
  {
    const ph = world({ env: { PHONE_VOICE_ENABLED: undefined } });
    await ph.tick(PURGE_CRON);
    ok(!ph.d.statements.some((x) => /phone_/.test(x)), "with PHONE_VOICE_ENABLED unset the purge tick runs no phone statement");
    const on = world({ env: { PHONE_VOICE_ENABLED: "1" } });
    await on.tick(PURGE_CRON);
    ok(on.d.statements.some((x) => /^DELETE FROM phone_transcripts/.test(x)) && !on.d.statements.some((x) => /sessions|gm_leads/.test(x)), "with PHONE_VOICE_ENABLED 1 the purge tick runs the phone clean up statements and still none of the five minute work");
  }

  // Flag off: the purge cron runs nothing at all.
  const off = world({ env: { MCP_ENABLED: "0" } });
  logRows(off, "biz_gone", 5, 40);
  await off.tick(PURGE_CRON);
  ok(off.d.statements.length === 0 && off.ns.calls.length === 0 && off.ns.names().length === 0 && rowsOf(off, "biz_gone") === 5, "with the flag off the scheduled handler on the purge cron runs no statement and no Durable Object call", [off.d.statements.length, off.ns.calls.length]);
  for (const [label, env] of [["no flag at all", { MCP_ENABLED: undefined }], ["no key", { MCP_TOKEN_KEY: undefined }], ["no public origin", { MCP_PUBLIC_ORIGIN: undefined }]]) {
    const w = world({ env: env });
    await w.tick(PURGE_CRON);
    ok(w.d.statements.length === 0 && w.ns.calls.length === 0, "the same with " + label);
  }
  // Flag off or on, the purge cron never runs the five minute work.
  ok(off.d.statements.every((q) => !FIVE_MINUTE_SPY.test(q)) && off.waits === 1, "on the purge cron the five minute work does not run (flag off)");
  const on = world();
  logRows(on, "biz_gone", 5, 40);
  await on.tick(PURGE_CRON);
  ok(on.d.statements.length > 0 && on.d.statements.every((q) => q === S.purgeNextBusiness || q === S.businessExists || q === S.purgeOld) && rowsOf(on, "biz_gone") === 0, "on the purge cron, flag on, ONLY the purge's three statements run: the five minute work does not", [...new Set(on.d.statements)].map((q) => q.slice(0, 50)));
  ok(on.d.statements.every((q) => !FIVE_MINUTE_SPY.test(q)), "(the statement the five minute work always makes was not made)");
  // The five minute cron runs its own work and never the purge.
  const five = world();
  logRows(five, "biz_gone", 5, 40);
  await five.tick(FIVE_CRON);
  ok(five.d.statements.some((q) => FIVE_MINUTE_SPY.test(q)), "on the five minute cron the five minute work runs (its spy statement was made)");
  ok(purgeStatements(five).length === 0 && five.ns.calls.length === 0 && rowsOf(five, "biz_gone") === 5, "and the purge does not: no purge statement, no cursor call, no row deleted", purgeStatements(five).length);
  // An event with no cron, and the handler called with no ctx.
  const none = world();
  logRows(none, "biz_gone", 5, 40);
  const realLog = console.log; console.log = function () { return undefined; };
  try { await none.W.default.scheduled({ scheduledTime: clock.now }, none.env, { waitUntil: function (p) { p.catch(function () { return undefined; }); } }); } finally { console.log = realLog; }
  ok(purgeStatements(none).length === 0 && rowsOf(none, "biz_gone") === 5, "an event with no cron is not the purge");
  const bare = world();
  logRows(bare, "biz_gone", 5, 40);
  await bare.tick(PURGE_CRON, true);
  ok(rowsOf(bare, "biz_gone") === 0, "with no ctx the purge is awaited by the handler itself");
}

// ======================================================================
// 5. The purge's statements are bounded, and its form holds nothing else.
// ======================================================================
{
  const d = makeDb();
  const next = planOf(d, S.purgeNextBusiness);
  ok(next.length === 1 && next[0] === "SEARCH ai_action_log USING PRIMARY KEY (client_id>?)", "purgeNextBusiness is a SEARCH on the primary key, no SCAN", next);
  const old = planOf(d, S.purgeOld);
  ok(JSON.stringify(old) === JSON.stringify(["SEARCH ai_action_log USING PRIMARY KEY (client_id=? AND seq<?)", "SCALAR SUBQUERY 1", "SEARCH ai_action_log USING PRIMARY KEY (client_id=?)"]), "purgeOld: the delete and its inner SELECT are both a SEARCH on the primary key, no SCAN", old);
  console.log("PLAN  purgeNextBusiness: " + next.join(" | "));
  console.log("PLAN  purgeOld: " + old.join(" | "));
  const exists = planOf(d, S.businessExists);
  ok(exists.length === 1 && /^SEARCH clients USING (COVERING INDEX|INDEX|PRIMARY KEY) \S+ \(id=\?\)$/.test(exists[0]), "businessExists is a SEARCH of clients by its primary key", exists);
  ok(S.purgeNextBusiness === "SELECT client_id FROM ai_action_log WHERE client_id > ? ORDER BY client_id LIMIT 1" && S.businessExists === "SELECT 1 AS here FROM clients WHERE id = ? LIMIT 1" &&
    S.purgeOld === "DELETE FROM ai_action_log WHERE client_id = ? AND at < ? AND seq < (SELECT seq + 50 FROM ai_action_log WHERE client_id = ? ORDER BY seq LIMIT 1)", "the three statements are the decided text");
  const form = mod.mcpData({ DB: d.DB }, { purge: true }, "", { statements: 30, readCap: 120 });
  ok(JSON.stringify(Object.keys(form).sort()) === JSON.stringify(["businessExists", "finish", "purgeNextBusiness", "purgeOld"]), "the purge form of mcpData has only purgeNextBusiness, businessExists and purgeOld (and finish)", Object.keys(form));
  for (const bad of [{ purge: true, alerts: true }, { purge: 1 }, { purge: true, businessId: "biz_1" }]) {
    let threw = false;
    try { mod.mcpData({ DB: d.DB }, bad, "", { statements: 30, readCap: 120 }); } catch (e) { threw = true; }
    ok(threw, "mcpData refuses a purge form that is not exactly { purge: true }: " + JSON.stringify(bad));
  }
  const owner = mod.mcpData({ DB: d.DB }, "biz_1", "", { statements: 10, readCap: null });
  ok(!("purgeOld" in owner) && !("purgeNextBusiness" in owner) && !("businessExists" in owner), "no other form of mcpData can purge");
  let threw = 0;
  for (const run of [() => form.purgeOld("", iso(clock.now)), () => form.purgeOld("biz_1", "2026-01-01"), () => form.purgeOld("biz_1", undefined), () => form.businessExists(""), () => form.purgeNextBusiness(null)]) { try { await run(); } catch (e) { threw++; } }
  ok(threw === 5 && d.statements.length === 0, "a bad argument throws before any statement runs");
  // The source of mcpPurge.
  const block = stripComments(connectorBlock());
  const a = block.indexOf("async function mcpPurge(env) {"), src = block.slice(a, block.indexOf("\n}\n", a));
  ok(a > 0 && /MCP_LIMITS\.statements\.purge/.test(src) && /MCP_LIMITS\.rowCaps\.purge\[0\]/.test(src) && /MCP_LIMITS\.logHoldDays \* 86400000/.test(src) && /MCP_LIMITS\.purgeBusinessesPerRun/.test(src) && !/\b(30|50|10|120)\b/.test(src.replace(/86400000/g, "")),
    "mcpPurge takes its statement limit, its read cap, the hold and the number of businesses from MCP_LIMITS, and holds no number of its own");
  ok(!/mcpAddRows|mcpCount|mcpCall|mcpNet/.test(src), "the purge takes no count and adds no rows to any counter");
  ok(!/datetime\(|CURRENT_TIMESTAMP|strftime/.test(src) && /new Date\(Date\.now\(\) - /.test(src), "the cutoff is new Date(...).toISOString(), never the database clock");
}

ok(planted > 400, "(this file planted " + planted + " log rows of its own)");
clock.now = savedClock;
T.done();
