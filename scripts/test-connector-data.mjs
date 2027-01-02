// T5. Apex connector for Claude: the connection check and the data wrapper
// (worker/mcp/data.mjs, the only connector code that runs a statement).
// Requests go through the real router (handleFetch) with fake bindings.
// No network, no production data.
//
//   node scripts/test-connector-data.mjs
import { readFileSync } from "node:fs";
import { readdirSync } from "node:fs";
import { ORIGIN, mod, credential, makeWorld, makeDb, plant, plantBusiness, connectorBlock, mcpFile, makeChecker, today, allDbs, bindsBusiness, ownValues, planOf, planProblems } from "./fixtures/connector-world.mjs";
// What a call of /mcp may run: the limits the Worker passes (MCP_LIMITS.statements).
// Run 3 (F3c): the read cap of the route travels with them (rowCaps.mcp).
const MCP_CALL = { statements: 3, extra: 1, readCap: 45 };

const T = makeChecker();
const ok = T.ok;
const CHALLENGE = 'Bearer resource_metadata="' + ORIGIN + '/.well-known/oauth-protected-resource/mcp"';
const is401 = (r) => r.status === 401 && r.headers.get("WWW-Authenticate") === CHALLENGE && r.text === "";
const isUnavailable = (r) => r.status === 429 && r.text === '{"error":"unavailable","message":"Apex could not reach its data right now. Wait a minute and try again."}' && r.headers.get("Retry-After") === "60";
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const tok = await credential();
async function world(plantOpts, worldOpts) {
  const w = makeWorld(worldOpts);
  if (plantOpts !== null) { plant(w.d, plantOpts || {}); }
  await w.ns.direct("mcpb:biz_1").mcpSetGen(plantOpts && plantOpts.objectGen !== undefined ? plantOpts.objectGen : 0);
  return w;
}
const codeOf = (r) => r.json && r.json.result && r.json.result.structuredContent ? r.json.result.structuredContent.error : "(none " + r.status + ")";

// ---- every statement text
const S = mod.MCP_STATEMENTS;
const names = Object.keys(S);
// Run 2 changed this rule: data.mjs now also holds the owner checks and the
// connector's own writes. The exact list of statement names is pinned here.
// Run 3 pinned the list again (checkpoint 1: personById, activePeople, alertMark).
const EXPECTED_NAMES = ["ownerBusiness", "approverLogin", "approverGoogle", "peopleOfLogin", "peopleOfOwner", "personById", "activePeople", "personPerms", "requestInsert", "requestRead", "requestAllow", "requestDeny",
  "completeUser", "completeConnection", "completeRevokeOthers", "completeEndOthers", "completeUse",
  "connectionFull", "exchangeActivate", "exchangeRevokeOthers", "exchangeEndOthers", "exchangeFinish", "revokeOne",
  "revokeAll", "revokeByKey", "revokeByPerson", "revokeByKind", "revokeMine", "controlsOff", "controlsOn", "cardConnection", "cardLog", "cardLogMine", "logLast", "logInsert", "logInsertCall",
  // Run 3 (section J): the reads of the six tools.
  "leadsPage", "leadsPageFinance", "leadOne", "leadOneFinance", "leadNotes", "leadContacts", "eventsPage", "jobOne", "jobOneFinance", "jobsPage", "jobsPageFinance",
  "estimatesPage", "estimateOptions", "pricesFirst", "pricesFirstFinance", "pricesAfter", "pricesAfterFinance",
  // Actions build: the action log row with record ids, the estimate drafts built with the owner, three small checks.
  "logInsertWrite", "estDraftInsert", "estDraftUpdate", "estDraftOne", "estDraftsOpen", "estDraftPlaced", "estDraftFinish", "estDraftRelease", "estimateState", "leadExists", "leadMerged", "leadContact", "priceRates",
  "purgeNextBusiness", "businessExists", "purgeOld", "alertMark"];
// Build A (2026-12-29, part 1) added ONE statement on purpose: requestBack, the app id and the return address saved for a request, read before /oauth/complete writes anything.
ok(JSON.stringify(names) === JSON.stringify(EXPECTED_NAMES.slice(0, 12).concat(["requestBack"], EXPECTED_NAMES.slice(12))) && EXPECTED_NAMES[11] === "requestDeny" && EXPECTED_NAMES[12] === "completeUser", "MCP_STATEMENTS holds exactly the named statements of the actions build, and requestBack of Build A after requestDeny", names);
// The statements that do not bind a business (E6): each has its own fixed bound.
// Run 3 (section I) added the purge: purgeNextBusiness walks the log by its
// primary key (client_id > ?) and businessExists names the business as clients.id = ?.
const NO_BUSINESS = ["alertMark", "purgeNextBusiness", "businessExists"];
const NO_BUSINESS_TEXT = {
  alertMark: /^INSERT INTO ai_alert_marks \(kind, sent_at\) VALUES \(\?, \?\) ON CONFLICT\(kind\) DO UPDATE SET sent_at = excluded\.sent_at WHERE ai_alert_marks\.sent_at < \? RETURNING kind$/,
  purgeNextBusiness: /^SELECT client_id FROM ai_action_log WHERE client_id > \? ORDER BY client_id LIMIT 1$/,
  businessExists: /^SELECT 1 AS here FROM clients WHERE id = \? LIMIT 1$/
};
// Run 3 (section I) changed the rule "never DELETE": the purge is the ONE
// statement that deletes, and only from the action log, by this exact text.
const PURGE_OLD = "DELETE FROM ai_action_log WHERE client_id = ? AND at < ? AND seq < (SELECT seq + 50 FROM ai_action_log WHERE client_id = ? ORDER BY seq LIMIT 1)";
const dataSrc = mcpFile("data.mjs");
// Every SQL text of the file is inside MCP_STATEMENTS (or the one guard it is built from).
const outside = dataSrc.slice(0, dataSrc.indexOf("const REQUEST_GUARD")) + dataSrc.slice(dataSrc.indexOf("\n});", dataSrc.indexOf("export const MCP_STATEMENTS")));
ok(!/\b(SELECT\b[^\n]*\bFROM|INSERT (OR \w+ )?INTO|UPDATE \w+ SET|DELETE FROM|REPLACE INTO|CREATE TABLE|DROP TABLE|ALTER TABLE|PRAGMA )\b/.test(outside.replace(/^\s*\/\/[^\n]*$/gm, "")), "data.mjs holds no SQL text outside MCP_STATEMENTS");
ok(Object.isFrozen(S) && names.every((n) => typeof S[n] === "string" && (n === "purgeOld" ? S[n] === PURGE_OLD : /^(SELECT|INSERT|UPDATE)\b/.test(S[n]))), "every statement is fixed text that starts with SELECT, INSERT or UPDATE (never DROP or ALTER); the ONE DELETE is purgeOld, with its exact text");
ok(names.every((n) => !/\bDROP\b|\bALTER\b|\bREPLACE\b|datetime\(|CURRENT_TIMESTAMP|strftime\(/i.test(S[n]) && (n === "purgeOld" || !/\bDELETE\b/i.test(S[n]))), "no statement drops, alters or makes a timestamp of its own, and none but purgeOld deletes");
const writes = names.filter((n) => !/^SELECT\b/.test(S[n]));
ok(writes.length > 0 && writes.every((n) => /^(INSERT (OR IGNORE )?INTO|UPDATE) ai_\w+\b/.test(S[n]) || (n === "purgeOld" && /^DELETE FROM ai_action_log\b/.test(S[n]))), "every statement that writes names a table of the connector (ai_)", writes.filter((n) => !/^(INSERT (OR IGNORE )?INTO|UPDATE|DELETE FROM) ai_\w+\b/.test(S[n])));
// Run 2 changed this rule: the full check (I1) replaced the Run 1 connection
// check. Its first statement still finds the row by its id AND its business,
// and joins the assistant row on both keys.
const expected = S.connectionFull;
ok(/ FROM ai_connections c JOIN ai_users u ON u\.id = c\.ai_user_id AND u\.client_id = c\.client_id LEFT JOIN clients b ON b\.id = c\.client_id WHERE c\.id = \? AND c\.client_id = \? LIMIT 1$/.test(expected) && S.connectionFor === undefined,
  "the connection is read by its id AND its business, with the assistant row joined on both keys; the Run 1 statement is gone", expected);
const FULL_CHECK = [S.connectionFull, S.approverLogin, S.peopleOfLogin];
const plain = makeDb({ full: true });
// The per person switches table (client files) and the connector's two columns on it.
["migrations/2026-12-16_client_files.sql", "migrations/2026-12-26_claude_connector_assistants.sql"].forEach((m) => plain.raw.exec(readFileSync(new URL("../" + m, import.meta.url), "utf8")));
for (const n of names) {
  const sql = S[n];
  if (NO_BUSINESS.indexOf(n) === -1) { ok(bindsBusiness(sql), n + ": the statement binds the business id (client_id = ?, or the client_id column of an INSERT)"); }
  else { ok(!bindsBusiness(sql) && NO_BUSINESS_TEXT[n].test(sql), n + ": the named exception, with its exact text and its own fixed bound (one row, by a primary key)"); }
  if (/^SELECT\b/.test(sql)) {
    const lim = /\bLIMIT (\d+)\s*$/.exec(sql);
    ok(lim !== null && Number(lim[1]) >= 1 && Number(lim[1]) <= 50, n + ": the SELECT ends with a LIMIT of 50 or less", lim && lim[1]);
  }
  // Run 2 changed this rule: a statement may hold one of a few fixed state
  // words (the partial indexes need them as text). Everything else is bound.
  ok(ownValues(sql).length === 0, n + ": the statement holds no value of its own beyond the fixed state words, only bound parameters", ownValues(sql));
  const plan = planOf(plain, sql);
  ok((plan.length > 0 || /^INSERT (OR IGNORE )?INTO \w+ \([^)]*\) VALUES \(/.test(sql)) && planProblems(plan).length === 0, n + ": the plan is a SEARCH by primary key or a named index, with no SCAN of a table and no USE TEMP B-TREE", plan);
}

// ---- a good connection passes, with one statement and no write
{
  const w = await world();
  const r = await w.send({ body: PING, token: tok });
  ok(r.status === 200, "a good credential with an active connection passes the check", r);
  ok(JSON.stringify(w.d.statements) === JSON.stringify(FULL_CHECK), "the call ran exactly the three statements of the full check, in order", w.d.statements);
  ok(w.d.writes().length === 0, "no INSERT, UPDATE or DELETE ran");
  ok(w.logs.filter((l) => /^mcp_rows /.test(l)).length === 1 && /^mcp_rows 3 \d+ 0$/.test(w.logs.filter((l) => /^mcp_rows /.test(l))[0]), "the call wrote the one mcp_rows line: 3 statements, the rows read, 0 rows written", w.logs);
}

// ---- refusals of the connection check
const refusals = [
  ["a credential of business A with a connection id of business B", {}, { businessId: "biz_1", connectionId: "aic_2" }, true],
  ["a credential of business B for the connection of business A", {}, { businessId: "biz_2", connectionId: "aic_1" }, true],
  ["a connection that does not exist", {}, { connectionId: "aic_404" }, false],
  ["a revoked connection", { revoked: "2026-12-07T13:00:00.000Z" }, {}, false],
  ["a wrong resource", { resource: "https://other.example/mcp" }, {}, false],
  ["a resource without the path", { resource: ORIGIN }, {}, false],
  ["a pending ai_users row", { status: "pending" }, {}, false],
  ["an ended ai_users row", { status: "ended" }, {}, false],
  ["a newer generation in the database than in the credential", { gen: 1 }, {}, false],
  ["an older generation in the database than in the credential", { gen: 0, objectGen: 1 }, { generation: 1 }, false]
];
for (const [label, plantOpts, credOpts, second] of refusals) {
  const w = await world(plantOpts);
  if (second) { plant(w.d, { biz: "biz_2", conn: "aic_2", user: "aiu_2" }); await w.ns.direct("mcpb:biz_2").mcpSetGen(0); }
  const r = await w.send({ body: { jsonrpc: "2.0", id: 1, method: "tools/list" }, token: await credential(credOpts) });
  ok(is401(r), label + " is refused: 401 with the header and nothing else", { status: r.status, text: r.text.slice(0, 80) });
  ok(w.d.statements.length === 1 && w.d.writes().length === 0, label + ": one statement, no write", w.d.statements.length);
}
{
  // An ai_users row of another business than its connection never joins.
  const w = await world(null);
  plant(w.d, { user: "aiu_x", biz: "biz_other", conn: "aic_other" });
  w.d.raw.prepare("INSERT INTO ai_connections (id, ai_user_id, client_id, approver_kind, resource, token_gen) VALUES ('aic_1', 'aiu_x', 'biz_1', 'login', ?, 0)").run(ORIGIN + "/mcp");
  const r = await w.send({ body: PING, token: tok });
  ok(is401(r), "a connection whose ai_users row belongs to another business is refused", r.status);
}

// ---- a failed read is UNAVAILABLE, never a pass
{
  const w = await world(null, { db: { noTables: true } });
  const r = await w.send({ body: PING, token: tok });
  ok(isUnavailable(r), "a missing table is UNAVAILABLE", { status: r.status, text: r.text });
  const w2 = await world(null, { db: { throws: true } });
  const r2 = await w2.send({ body: PING, token: tok });
  ok(isUnavailable(r2), "a thrown read is UNAVAILABLE", { status: r2.status, text: r2.text });
  ok(w2.logs.every((l) => /^(mcp_[a-z_]+ [A-Za-z]+|mcp_rows \d+ \d+ \d+)$/.test(l)), "the log holds only a fixed word with the error name, and the mcp_rows line", w2.logs);
}
{
  // A column that is missing: the table of an older shape, without the six switches.
  const d = makeDb({ noTables: true });
  d.raw.exec("CREATE TABLE ai_users (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, status TEXT NOT NULL) WITHOUT ROWID; CREATE TABLE ai_connections (id TEXT PRIMARY KEY, ai_user_id TEXT, client_id TEXT, resource TEXT, revoked_at TEXT, token_gen INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;");
  d.raw.prepare("INSERT INTO ai_users VALUES ('aiu_1', 'biz_1', 'active')").run();
  d.raw.prepare("INSERT INTO ai_connections VALUES ('aic_1', 'aiu_1', 'biz_1', ?, NULL, 0)").run(ORIGIN + "/mcp");
  const w = await world(null, { d: d });
  const r = await w.send({ body: PING, token: tok });
  ok(isUnavailable(r), "a missing column refuses (UNAVAILABLE), it never passes", { status: r.status, text: r.text });
}

// ---- the switches: on only when the value is exactly 1
{
  const d = makeDb();
  plant(d);
  // The same table without the CHECK, so a value of 2 or NULL can be stored (in this in memory database only).
  d.raw.exec("ALTER TABLE ai_users RENAME TO ai_users_checked; CREATE TABLE ai_users (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, leads_on, calendar_on, projects_on, estimates_on, prices_on, finances_on, status TEXT NOT NULL, " +
    // Actions build: the new switches, with odd values too.
    "invoices_on, documents_on, leads_draft, calendar_draft, projects_draft, estimates_draft, invoices_draft, documents_draft) WITHOUT ROWID;");
  d.raw.prepare("INSERT INTO ai_users VALUES ('aiu_1', 'biz_1', 2, NULL, '1', 1.5, 1, 'yes', 'active', 2, NULL, 2, '1', 1.5, 'yes', 2, NULL)").run();
  d.raw.prepare("UPDATE ai_connections SET revoked_at = '' WHERE id = 'aic_1'").run();
  const w = await world(null, { d: d });
  const call = async (name, args) => codeOf(await w.rpc("tools/call", { name: name, arguments: args || {} }, tok));
  ok(await call("list_leads_needing_attention") === "area_off", "a switch value of 2 counts as off");
  ok(await call("list_calendar", { from: "2026-12-01", to: "2026-12-02" }) === "area_off", "a switch value of NULL counts as off");
  ok(await call("get_project_status") === "area_off", "a switch value of the text 1 counts as off");
  ok(await call("list_estimates") === "area_off", "a switch value of 1.5 counts as off");
  // Run 3 (J7) changed this rule: the tool is real, so an area that is on answers a page, not not_available.
  const priced = await w.rpc("tools/call", { name: "list_price_list", arguments: {} }, tok);
  ok(priced.status === 200 && priced.json && priced.json.result && priced.json.result.isError === undefined && Array.isArray(priced.json.result.structuredContent.items), "a switch value of exactly 1 counts as on (and an empty revoked_at counts as not revoked)");
}
{
  // finances_on = 1 opens no tool.
  const w = await world({ finances_on: 1 });
  const codes = [];
  for (const n of ["list_leads_needing_attention", "get_project_status", "list_estimates", "list_price_list"]) { codes.push(codeOf(await w.rpc("tools/call", { name: n, arguments: {} }, tok))); }
  ok(codes.every((c) => c === "area_off"), "the finances switch alone opens no tool", codes);
}

// ---- the wrapper: at most 3 statements, a missing meta counts 50 rows
{
  const d = makeDb();
  plant(d);
  const cred = await mod.mcpVerify(tok, ["test-only-connector-key-0123456789-abcdefgh"], "a", Math.floor(Date.now() / 1000));
  const data = mod.mcpData({ DB: d.DB }, cred, ORIGIN, MCP_CALL);
  const first = await data.fullCheck();
  ok(first.ok === true && first.switches.leads === false && Object.keys(first.switches).sort().join() === "calendar,calendar_draft,documents,documents_draft,estimates,estimates_draft,finances,invoices,invoices_draft,leads,leads_draft,prices,projects,projects_draft", "the full check answers ok and every switch (actions build: the look and draft switches)", first);
  let threw = false;
  try { await data.fullCheck(); } catch (e) { threw = true; }
  ok(threw && d.statements.length === 3, "a 4th statement in one call throws and is never sent to the database", d.statements.length);
  let noLimit = false;
  try { mod.mcpData({ DB: d.DB }, cred, ORIGIN); } catch (e) { noLimit = true; }
  ok(noLimit, "the wrapper refuses to start without a statement limit (run 2: the limit is per route and comes from MCP_LIMITS)");
  const ten = mod.mcpData({ DB: d.DB }, cred, ORIGIN, { statements: 10, readCap: null });
  const before = d.statements.length;
  for (let i = 0; i < 3; i++) { await ten.fullCheck(); }
  let eleventh = false;
  try { await ten.fullCheck(); } catch (e) { eleventh = true; }
  ok(eleventh && d.statements.length - before === 10, "a route with a limit of 10 runs 10 statements and refuses the 11th", d.statements.length - before);
  const t = data.finish();
  ok(t.statements === 3 && t.rowsRead === 4 && t.rowsWritten === 0, "the wrapper counted 3 statements and summed the rows read and written of each", t);
}
{
  const d = makeDb({ noMeta: true });
  plant(d);
  const cred = await mod.mcpVerify(tok, ["test-only-connector-key-0123456789-abcdefgh"], "a", Math.floor(Date.now() / 1000));
  // Run 3 (F3c): with the read cap of /mcp the unknown rows stop the call at
  // its second statement, so the count of 50 is measured with no cap.
  const capped = mod.mcpData({ DB: d.DB }, cred, ORIGIN, MCP_CALL);
  let stopped = "";
  try { await capped.fullCheck(); } catch (e) { stopped = e.message; }
  ok(stopped === "mcpData: row cap" && capped.finish().statements === 1, "with the read cap of /mcp, a statement that does not say what it read (50 rows counted) stops the call before its next statement", stopped);
  const data = mod.mcpData({ DB: d.DB }, cred, ORIGIN, { statements: 3, extra: 1, readCap: null });
  await data.fullCheck();
  const t = data.finish();
  ok(t.statements === 3 && t.rowsRead === 150 && t.rowsWritten === 150, "a missing meta counts 50 rows for each statement", t);
  const d2 = makeDb({ rowsRead: "many" });
  plant(d2);
  const data2 = mod.mcpData({ DB: d2.DB }, cred, ORIGIN, { statements: 3, extra: 1, readCap: null });
  await data2.fullCheck();
  ok(data2.finish().rowsRead === 150, "a meta value that is not a number counts 50 rows for each statement");
  const refusedInput = [null, { ok: false }, { ok: true, businessId: "biz_1" }];
  ok(refusedInput.every((c) => { try { mod.mcpData({ DB: d.DB }, c, ORIGIN, MCP_CALL); return false; } catch (e) { return true; } }), "the wrapper refuses to start without a verified credential");
  ok([""].every((c) => { try { mod.mcpData({ DB: d.DB }, c, ORIGIN, MCP_CALL); return false; } catch (e) { return true; } }), "and without a business id in the owner form");
}

// ---- the net: a measured overrun pauses its own business only
{
  // Run 3 (F3c) changed this rule: the overrun is measured on the LAST statement
  // of the call. An overrun before it stops the call at its read cap (below).
  const w = await world({}, { db: { rowsRead: (sql) => (sql === S.peopleOfLogin ? 201 : 0) } });
  plant(w.d, { biz: "biz_2", conn: "aic_2", user: "aiu_2" });
  await w.ns.direct("mcpb:biz_2").mcpSetGen(0);
  const r = await w.send({ body: PING, token: tok });
  ok(r.status === 200, "the call that read 201 rows is still answered", r.status);
  const paused = w.ns.rows("mcpb:biz_1").some((x) => x.kind === "mcp_paused:" + today());
  ok(paused, "a call that measured more than 200 rows pauses its business for the UTC day", w.ns.rows("mcpb:biz_1"));
  const next = await w.send({ body: PING, token: tok });
  ok(next.status === 429 && next.text === '{"error":"busy","message":"Apex is paused for your business for now. Try again in about ten minutes, or tomorrow."}', "that business answers BUSY from then on", next);
  w.d.statements.length = 0;
  // The other business reads 201 rows too in this fake database, so look at the pause rows before its call.
  ok(!w.ns.rows("mcpb:biz_2").some((x) => /^mcp_paused:/.test(x.kind)), "no other business is paused");
  const w200 = await world({}, { db: { rowsRead: (sql) => (sql === S.peopleOfLogin ? 200 : 0) } });
  await w200.send({ body: PING, token: tok });
  ok(!w200.ns.rows("mcpb:biz_1").some((x) => /^mcp_paused:/.test(x.kind)), "a call that read exactly 200 rows pauses nothing");
}

// ---- Run 3 (F3c): the read cap at run time
const capDbs = [];
{
  // The first statement of a /mcp call measures 46 rows: over the cap of 45.
  const w = await world({}, { db: { rowsRead: (sql) => (sql === S.connectionFull ? 46 : 0) } });
  capDbs.push(w.d);
  ok(w.W.MCP_LIMITS.rowCaps.mcp[0] === 45, "(the read cap of /mcp is 45 rows)");
  const r = await w.send({ body: PING, token: tok });
  ok(isUnavailable(r), "a request whose rows read go over its read cap before its last statement answers UNAVAILABLE", { status: r.status, text: r.text });
  ok(JSON.stringify(w.d.statements.filter((q) => Object.values(S).indexOf(q) !== -1 && q !== S.alertMark)) === JSON.stringify([S.connectionFull]), "it runs no further statement of the request", w.d.statements.map((q) => q.slice(0, 40)));
  const sent = w.d.alerts();
  ok(sent.length === 1 && /^Apex Claude connector: a request of business biz_1 was stopped at its row cap at UTC hour \d{4}-\d{2}-\d{2}T\d{2}\./.test(sent[0]), "and sends one row_cap alert", sent);
  await w.send({ body: PING, token: tok });
  ok(w.d.alerts().length === 1, "a second capped request in the same hour sends no second alert", w.d.alerts().length);
  const at45 = await world({}, { db: { rowsRead: (sql) => (sql === S.connectionFull ? 45 : 0) } });
  ok((await at45.send({ body: PING, token: tok })).status === 200 && at45.d.alerts().length === 0, "exactly 45 rows read is not over the cap: the call is answered");
  // The wrapper itself.
  const d = makeDb({ rowsRead: 30 });
  capDbs.push(d);
  plant(d);
  const cred = await mod.mcpVerify(tok, ["test-only-connector-key-0123456789-abcdefgh"], "a", Math.floor(Date.now() / 1000));
  const capped = mod.mcpData({ DB: d.DB }, cred, ORIGIN, { statements: 10, readCap: 45 });
  await capped.connectionRow(); await capped.connectionRow();
  let message = "", business = "";
  try { await capped.connectionRow(); } catch (e) { message = e.message; business = e.mcpRowCap; }
  ok(message === "mcpData: row cap" && business === "biz_1" && d.statements.length === 2, "the wrapper throws its row cap error, with the business, before the statement is sent", [message, d.statements.length]);
  const done = await capped.revokeConnection("aic_1", "test", "2026-12-07T15:00:00.000Z");
  ok(done.changed === 1 && d.all("SELECT revoked_at FROM ai_connections WHERE id = 'aic_1'")[0].revoked_at !== null, "a revoke statement still runs over the cap");
  const free = mod.mcpData({ DB: d.DB }, "biz_1", "", { statements: 10, readCap: null });
  for (let i = 0; i < 5; i++) { await free.connections(); }
  ok(free.finish().rowsRead >= 150, "a read cap of null is no cap at all (Disconnect, an off only save, the hooks)");
  let noCap = false;
  try { mod.mcpData({ DB: d.DB }, cred, ORIGIN, { statements: 3, extra: 1 }); } catch (e) { noCap = true; }
  ok(noCap, "the wrapper refuses to start when no read cap is passed: a cap is a number, or null said on purpose");
  // Disconnect with the same fixture still revokes.
  const w2 = makeWorld({ db: { rowsRead: 500 } });
  capDbs.push(w2.d);
  const A = plantBusiness(w2.d);
  plant(w2.d, { gen: 1, noOwner: true });
  const out = await w2.send({ origin: "https://apex-api.test", method: "DELETE", path: "/api/clients/biz_1/claude/connection", token: A.token });
  ok(out.status === 200 && out.text === '{"ok":true}' && w2.d.all("SELECT revoked_at FROM ai_connections WHERE id = 'aic_1'")[0].revoked_at !== null && w2.d.alerts().length === 0, "Disconnect with every statement reading 500 rows still revokes, and sends no alert", [out.status, out.text]);
}

// ---- no write, ever, during any call of this file (the read cap cases above apart: an alert and a revoke write)
const quiet = allDbs.filter((d) => capDbs.indexOf(d) === -1);
// Run 3 (J9) changed this rule: a tools/call writes its one row of the action log. Nothing else is ever written.
ok(quiet.length >= 20 && quiet.every((d) => d.writes().every((q) => q === S.logInsertCall)), "none of the " + quiet.length + " other databases made in this file ran an INSERT, UPDATE or DELETE, the log row of a tool call apart", quiet.filter((d) => d.writes().some((q) => q !== S.logInsertCall)).map((d) => d.writes()));
ok(capDbs.every((d) => d.foreignWritesButAlerts().length === 0), "the read cap cases wrote only connector tables and the alert ticket");

// ---- the source: where database code may be, and names that must not appear
{
  const block = connectorBlock();
  const files = readdirSync(new URL("../worker/mcp/", import.meta.url)).filter((f) => /\.mjs$/.test(f)).sort();
  ok(JSON.stringify(files) === JSON.stringify(["credential.mjs", "data.mjs", "index.mjs", "shape.mjs", "tools.mjs", "untrusted.mjs"]), "worker/mcp/ holds the six lowercase module files (run 3 added shape.mjs)", files);
  const all = { "the connector block": block };
  files.forEach((f) => { all["worker/mcp/" + f] = mcpFile(f); });
  const FORBIDDEN = ["clientAccessIsOff", "clientAccessState", "loginPersonIsOff", "loginOwnerPersonIsOff", "loginPeopleAllDisabled", "loginSwitchedOff", "loginTurnedOff", "passkeyLegacyCutoverActive", "claudeBudgetGate", "fetch("];
  for (const name of FORBIDDEN) {
    const hits = Object.keys(all).filter((k) => all[k].indexOf(name) !== -1);
    ok(hits.length === 0, "the name " + name + " appears nowhere in the connector block or worker/mcp/", hits);
  }
  for (const k of Object.keys(all)) {
    if (k === "worker/mcp/data.mjs") { continue; }
    ok(!/env\.DB\b/.test(all[k]) && all[k].indexOf(".prepare(") === -1 && all[k].indexOf(".batch(") === -1, k + " holds no env.DB, .prepare( or .batch(");
    ok(!/\b(SELECT|INSERT INTO|UPDATE \w+ SET|DELETE FROM)\b/.test(all[k]) && !/\bai_(users|connections|auth_requests|auth_codes|action_log)\b/.test(all[k]), k + " holds no SQL text and no table name");
  }
  // Run 2 changed this rule: data.mjs batches (complete and the code exchange are one transaction each).
  // Actions build changed this rule: the app's database of an action batches in data.mjs too (two places).
  ok(/env\.DB\.prepare\(/.test(all["worker/mcp/data.mjs"]) && (all["worker/mcp/data.mjs"].match(/env\.DB\.batch\(/g) || []).length === 2, "data.mjs is the one place that prepares a statement, and it batches in two places (its own, and an action's app database)");
  ok(files.every((f) => !/from\s+["'][^"']*\.\.\/index\.js["']|import\(["'][^"']*\.\.\/index\.js["']\)/.test(mcpFile(f))), "no module of worker/mcp/ imports worker/index.js");
  ok(!/RUN 2 WILL ADD/i.test(all["worker/mcp/data.mjs"]) && /It READS the owner's side/.test(all["worker/mcp/data.mjs"]) && /WRITES only the\s*\n\/\/ connector's own tables/.test(all["worker/mcp/data.mjs"]), "data.mjs says what it reads (the owner's side) and what it writes (only the connector's own tables)");
}

T.done();
