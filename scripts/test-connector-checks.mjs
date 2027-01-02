// T12. The checks on every call of the Apex connector for Claude: the full
// check (the connection, then the owner checks b to e), what a confirmed
// refusal does, what a failed read does, and the shape of every statement.
// Real router, fake counter namespace, SQLite in memory. Nothing live is touched.
import { readFileSync } from "node:fs";
import { readdirSync } from "node:fs";
import { ORIGIN, KEY, mod, makeWorld, makeDb, plant, credential, connectorBlock, mcpFile, stripComments, bindsBusiness, ownValues, planOf, planProblems, allDbs, makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const S = mod.MCP_STATEMENTS;
const names = Object.keys(S);
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const GOOGLE = "owner1@example.test";
const allLogs = [];

// A world with one live connection of biz_1 (generation 1 in D1 and in the
// object), approved by the owner's login or by the owner's Google account.
async function world(kind, o) {
  const w = makeWorld(o || {});
  const send = w.send;
  w.send = async function (x) { const r = await send(x); w.logs.forEach((l) => allLogs.push(l)); w.logs.length = 0; return r; };
  plant(w.d, Object.assign({ gen: 1 }, kind === "google" ? { approverKind: "google", approverKey: GOOGLE } : {}));
  // A second business, untouched by everything below.
  plant(w.d, { biz: "biz_2", conn: "aic_2", user: "aiu_2", gen: 1 });
  await w.ns.direct("mcpb:biz_1").mcpSetGen(1);
  await w.ns.direct("mcpb:biz_2").mcpSetGen(1);
  w.token = await credential({ generation: 1 });
  w.call = () => w.send({ body: PING, token: w.token });
  return w;
}
const conn = (w, id) => w.d.all("SELECT * FROM ai_connections WHERE id = ?", id || "aic_1")[0];
const aiSnapshot = (w) => JSON.stringify([w.d.all("SELECT * FROM ai_connections ORDER BY id"), w.d.all("SELECT * FROM ai_users ORDER BY id"), w.d.all("SELECT * FROM ai_action_log")]);
const is401 = (r) => r.status === 401 && r.text === "" && /^Bearer resource_metadata=/.test(String(r.headers.get("WWW-Authenticate")));
const isUnavailable = (r) => r.status === 429 && r.text === '{"error":"unavailable","message":"Apex could not reach its data right now. Wait a minute and try again."}';
const person = (w, id, role, username, status, biz) => w.d.raw.prepare("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES (?, ?, ?, ?, ?, ?, ?)")
  .run(id, biz || "biz_1", role, "Person " + id, "+1555" + String(1000000 + Math.floor(Math.random() * 8999999)), username, status);
const sql = (text) => (w) => w.d.raw.exec(text);

// ======================================================================
// 1. A good call, for both kinds of approver.
// ======================================================================
for (const kind of ["login", "google"]) {
  const w = await world(kind);
  const r = await w.call();
  ok(r.status === 200, "a " + kind + " approved connection whose owner checks hold is answered", r.status);
  ok(w.d.statements.length === 3 && w.d.writes().length === 0 && JSON.stringify(w.d.statements) === JSON.stringify(kind === "login" ? [S.connectionFull, S.approverLogin, S.peopleOfLogin] : [S.connectionFull, S.approverGoogle, S.peopleOfOwner]),
    "the full check of a " + kind + " approved connection is three statements and no write", w.d.statements.length);
}

// ======================================================================
// 2. Each refusal b to e. A CONFIRMED refusal revokes and raises the generation.
// ======================================================================
const REFUSALS = {
  login: [
    ["b: the business has an access off row", sql("INSERT INTO client_access_off (client_id, off_at, off_by, source) VALUES ('biz_1', '2026-12-07T14:00:00.000Z', 'staff', 'staff')")],
    ["b: the business was turned off after the approval, and is on again", sql("INSERT INTO client_access_history (id, client_id, action, at, by, source) VALUES ('h1', 'biz_1', 'off', '2026-12-07T12:00:00.001Z', 'staff', 'staff'), ('h2', 'biz_1', 'on', '2026-12-07T12:30:00.000Z', 'staff', 'staff')")],
    ["c: the clients row is archived", sql("UPDATE clients SET archived = 1 WHERE id = 'biz_1'")],
    ["c: there is no clients row", sql("DELETE FROM clients WHERE id = 'biz_1'")],
    ["d: the login row is gone", sql("DELETE FROM client_logins WHERE username = 'owner1'")],
    ["d: the login now belongs to another business", sql("UPDATE client_logins SET client_id = 'biz_2' WHERE username = 'owner1'")],
    ["d: the login has the role seller", sql("UPDATE client_logins SET role = 'seller' WHERE username = 'owner1'")],
    ["d: the login has the role partner", sql("UPDATE client_logins SET role = 'partner' WHERE username = 'owner1'")],
    ["d: the login has the role staff", sql("UPDATE client_logins SET role = 'staff' WHERE username = 'owner1'")],
    ["d: the login has a salesperson name", sql("UPDATE client_logins SET seller_name = 'Sam' WHERE username = 'owner1'")],
    ["d: the login is switched off", sql("INSERT INTO client_login_off (username, client_id, off_at, off_by) VALUES ('owner1', 'biz_1', '2026-12-07T14:00:00.000Z', 'staff')")],
    ["d: the login's only person is disabled", (w) => person(w, "p1", "client", "owner1", "disabled")],
    ["d: the login's people are all disabled", (w) => { person(w, "p1", "client", "owner1", "disabled"); person(w, "p2", "client", "owner1", "disabled"); }]
  ],
  google: [
    ["b: the business has an access off row", sql("INSERT INTO client_access_off (client_id, off_at, off_by, source) VALUES ('biz_1', '2026-12-07T14:00:00.000Z', 'staff', 'staff')")],
    ["b: the business was turned off after the approval, and is on again", sql("INSERT INTO client_access_history (id, client_id, action, at, by, source) VALUES ('h1', 'biz_1', 'off', '2026-12-07T13:00:00.000Z', 'staff', 'staff')")],
    ["c: the clients row is archived", sql("UPDATE clients SET archived = 1 WHERE id = 'biz_1'")],
    ["c: there is no clients row", sql("DELETE FROM clients WHERE id = 'biz_1'")],
    ["e: the users row is gone", sql("DELETE FROM users WHERE email = '" + GOOGLE + "'")],
    ["e: the users row has the role alice", sql("UPDATE users SET role = 'alice' WHERE email = '" + GOOGLE + "'")],
    ["e: the users row belongs to another business", sql("UPDATE users SET client_id = 'biz_2' WHERE email = '" + GOOGLE + "'")],
    ["e: the business has a legacy cutover row", sql("INSERT INTO login_legacy_cutover (client_id, disabled_at, disabled_by) VALUES ('biz_1', '2026-12-07T14:00:00.000Z', 'staff')")],
    ["e: the owner person is disabled", (w) => person(w, "p1", "client", "owner1", "disabled")],
    ["e: every owner person is disabled", (w) => { person(w, "p1", "client", "owner1", "disabled"); person(w, "p2", "client", null, "disabled"); }]
  ]
};
for (const kind of ["login", "google"]) {
  for (const [label, breakIt] of REFUSALS[kind]) {
    const w = await world(kind);
    ok((await w.call()).status === 200, kind + ", " + label + ": (the connection works first)");
    breakIt(w);
    const st = w.d.statements.length;
    const r = await w.call();
    const row = conn(w);
    ok(is401(r), kind + ", " + label + ": the call is refused, 401 and nothing else", { status: r.status, text: r.text.slice(0, 60) });
    ok(row.revoked_at !== null && row.revoked_reason === "owner_check" && row.token_gen === 2, kind + ", " + label + ": the connection is revoked and its generation raised in D1", row);
    ok(JSON.stringify(w.ns.gens("mcpb:biz_1")) === JSON.stringify({ mcp_gen: 1, "mcp_gen:aic_1": 2 }) && JSON.stringify(w.ns.gens("mcpb:biz_2")) === JSON.stringify({ mcp_gen: 1 }), kind + ", " + label + ": and then in the object of that business only", w.ns.gens("mcpb:biz_1"));
    ok(w.d.statements.length - st <= 4 && w.d.statements[w.d.statements.length - 1] === S.revokeOne && w.d.foreignWrites().length === 0, kind + ", " + label + ": at most three statements for the check and one for the revoke", w.d.statements.length - st);
    ok(conn(w, "aic_2").revoked_at === null, kind + ", " + label + ": the other business is untouched");
    // Putting things right brings nothing back.
    const calls = w.ns.calls.length, st2 = w.d.statements.length;
    const again = await w.call();
    ok(is401(again) && w.d.statements.length === st2 && w.ns.calls.length <= calls + 1, kind + ", " + label + ": the next call is refused with no statement (the old generation)", [again.status, w.d.statements.length - st2]);
  }
}

// ---- things that must NOT refuse
{
  let w = await world("login");
  w.d.raw.exec("INSERT INTO client_access_history (id, client_id, action, at, by, source) VALUES ('h1', 'biz_1', 'off', '2026-12-07T10:00:00.000Z', 'staff', 'staff'), ('h2', 'biz_1', 'on', '2026-12-07T11:00:00.000Z', 'staff', 'staff')");
  ok(conn(w).approved_at === "2026-12-07T12:00:00.000Z" && (await w.call()).status === 200 && conn(w).revoked_at === null, "off at 10:00 and back on, approved at 12:00 the same day: the connection WORKS");
  w.d.raw.exec("INSERT INTO client_access_history (id, client_id, action, at, by, source) VALUES ('h3', 'biz_1', 'on', '2026-12-07T13:00:00.000Z', 'staff', 'staff'), ('h4', 'biz_2', 'off', '2026-12-07T13:00:00.000Z', 'staff', 'staff')");
  ok((await w.call()).status === 200, "an 'on' row after the approval, and an 'off' row of another business, refuse nothing");
  ok(is401(await w.send({ body: PING, token: await credential({ businessId: "biz_2", connectionId: "aic_2", generation: 1 }) })) && conn(w, "aic_2").revoked_reason === "owner_check", "(that other business is refused for its own off row)");
  w = await world("login");
  person(w, "p1", "client", "owner1", "disabled"); person(w, "p2", "client", "owner1", "active");
  ok((await w.call()).status === 200, "a login with one disabled person and one active person passes");
  w = await world("login");
  person(w, "p9", "staff", "staff-sue", "disabled");
  ok((await w.call()).status === 200, "a disabled person of another login refuses nothing; no person row at all passes");
  w = await world("login");
  w.d.raw.exec("UPDATE client_logins SET role = '' WHERE username = 'owner1'");
  ok((await w.call()).status === 200, "a login with an empty role is the owner's and passes");
  w = await world("google");
  person(w, "p1", "client", "owner1", "invited"); person(w, "p2", "seller", "seller-sam", "disabled");
  ok((await w.call()).status === 200, "a Google approver whose owner person is not disabled passes; a disabled salesperson refuses nothing");
  w = await world("login");
  w.d.raw.exec("INSERT INTO login_legacy_cutover (client_id, disabled_at, disabled_by) VALUES ('biz_1', 'x', 'x')");
  ok((await w.call()).status === 200, "the legacy cutover row refuses only a Google approved connection, not a login approved one");
}
// ---- Run 3 (F3b): the person the connection row names is read by its id, never by a scan of the business's people
{
  const set = (w, id) => w.d.raw.prepare("UPDATE ai_connections SET approver_person_id = ? WHERE id = 'aic_1'").run(id);
  for (const kind of ["login", "google"]) {
    const approverRead = kind === "login" ? S.approverLogin : S.approverGoogle;
    let w = await world(kind);
    person(w, "p1", "client", "owner1", "active"); person(w, "p2", "client", "owner1", "disabled"); set(w, "p1");
    let r = await w.call();
    ok(r.status === 200 && JSON.stringify(w.d.statements) === JSON.stringify([S.connectionFull, approverRead, S.personById]), kind + ": approver_person_id set and that person active: the call works with no peopleOfLogin or peopleOfOwner statement run", w.d.statements.map((q) => q.slice(0, 50)));
    w = await world(kind);
    person(w, "p1", "client", "owner1", "disabled"); person(w, "p2", "client", "owner1", "active"); set(w, "p1");
    r = await w.call();
    ok(is401(r) && conn(w).revoked_at !== null && conn(w).revoked_reason === "owner_check" && JSON.stringify(w.ns.gens("mcpb:biz_1")) === JSON.stringify({ mcp_gen: 1, "mcp_gen:aic_1": 2 }), kind + ": approver_person_id set and that person disabled: refused and revoked (also when another person of the login is active)", [r.status, conn(w).revoked_reason]);
    w = await world(kind);
    person(w, "p2", "client", "owner1", "active"); set(w, "p_gone");
    r = await w.call();
    ok(is401(r) && conn(w).revoked_at !== null && conn(w).revoked_reason === "owner_check", kind + ": approver_person_id set and the row missing: refused and revoked", [r.status, conn(w).revoked_reason]);
    w = await world(kind);
    person(w, "p1", "client", "owner1", "active", "biz_2"); set(w, "p1");
    r = await w.call();
    ok(is401(r) && conn(w).revoked_at !== null, kind + ": a person id of another business is a missing row: refused and revoked", r.status);
    w = await world(kind);
    person(w, "p1", "client", "owner1", "invited"); set(w, "p1");
    ok((await w.call()).status === 200, kind + ": an invited person is not disabled: the call works");
    w = await world(kind);
    person(w, "p1", "client", "owner1", "active");
    r = await w.call();
    ok(r.status === 200 && w.d.statements[2] === (kind === "login" ? S.peopleOfLogin : S.peopleOfOwner) && w.d.statements.indexOf(S.personById) === -1, kind + ": approver_person_id empty: the Run 2 read runs", w.d.statements.map((q) => q.slice(0, 50)));
    w = await world(kind);
    person(w, "p1", "client", "owner1", "active"); set(w, "");
    ok((await w.call()).status === 200 && w.d.statements.indexOf(S.personById) === -1, kind + ": an empty text counts as empty too");
  }
  let w = await world("login");
  person(w, "p1", "client", "someone-else", "active"); set(w, "p1");
  ok(is401(await w.call()) && conn(w).revoked_at !== null, "login: a person whose username is not the approver's is a mismatch: refused and revoked");
  w = await world("google");
  person(w, "p1", "staff", "owner1", "active"); set(w, "p1");
  ok(is401(await w.call()) && conn(w).revoked_at !== null, "google: a person whose role is not client is a mismatch: refused and revoked");
  w = await world("login");
  person(w, "p1", "client", "owner1", "active"); set(w, "p1");
  w.d.throwsOn = { test: (q) => q === S.personById };
  ok(isUnavailable(await w.call()) && conn(w).revoked_at === null, "the person read throwing is UNAVAILABLE and revokes nothing");
}
// ---- an approver the connection row does not name refuses, and revokes
for (const [label, change] of [["no approver key", "UPDATE ai_connections SET approver_key = NULL WHERE id = 'aic_1'"], ["an empty approver key", "UPDATE ai_connections SET approver_key = '' WHERE id = 'aic_1'"]]) {
  const w = await world("login");
  w.d.raw.exec(change);
  const r = await w.call();
  ok(is401(r) && conn(w).revoked_at !== null, "a connection with " + label + " is refused and revoked", r.status);
}

// ======================================================================
// 3. A failed read is UNAVAILABLE and revokes nothing.
// ======================================================================
const TABLES = { login: ["ai_connections", "ai_users", "clients", "client_access_off", "client_access_history", "client_logins", "client_login_off", "login_people"],
  google: ["ai_connections", "ai_users", "clients", "client_access_off", "client_access_history", "users", "login_legacy_cutover", "login_people"] };
for (const kind of ["login", "google"]) {
  for (const table of TABLES[kind]) {
    const w = await world(kind);
    w.d.raw.exec("ALTER TABLE " + table + " RENAME TO gone_" + table);
    const r = await w.call();
    const still = w.d.all("SELECT revoked_at, token_gen FROM " + (table === "ai_connections" ? "gone_ai_connections" : "ai_connections") + " WHERE id = 'aic_1'")[0];
    ok(isUnavailable(r), kind + ": the table " + table + " missing is UNAVAILABLE", { status: r.status, text: r.text });
    ok(still.revoked_at === null && still.token_gen === 1 && JSON.stringify(w.ns.gens("mcpb:biz_1")) === JSON.stringify({ mcp_gen: 1 }) && w.d.writes().length === 0, kind + ": the table " + table + " missing revokes nothing", still);
    w.d.raw.exec("ALTER TABLE gone_" + table + " RENAME TO " + table);
    ok((await w.call()).status === 200, kind + ": with " + table + " back the same token works again");
  }
  const reads = kind === "login" ? [S.connectionFull, S.approverLogin, S.peopleOfLogin] : [S.connectionFull, S.approverGoogle, S.peopleOfOwner];
  for (let i = 0; i < reads.length; i++) {
    const w = await world(kind);
    const before = aiSnapshot(w);
    let n = 0;
    w.d.throwsOn = { test: (q) => q === reads[i] && ++n > 0 };
    const r = await w.call();
    ok(isUnavailable(r) && n === 1 && aiSnapshot(w) === before && JSON.stringify(w.ns.gens("mcpb:biz_1")) === JSON.stringify({ mcp_gen: 1 }), kind + ": statement " + (i + 1) + " of the check throwing is UNAVAILABLE and revokes nothing", { status: r.status, n: n });
  }
  // A column that is missing.
  const w = await world(kind);
  w.d.raw.exec("ALTER TABLE ai_connections RENAME COLUMN exchanged_at TO was_exchanged_at");
  ok(isUnavailable(await w.call()) && w.d.writes().length === 0, kind + ": a missing column is UNAVAILABLE, never a pass");
}
{
  // The revoke itself failing: UNAVAILABLE, never a pass.
  const w = await world("login");
  w.d.raw.exec("UPDATE clients SET archived = 1 WHERE id = 'biz_1'");
  w.d.throwsOn = /^UPDATE ai_connections/;
  const r = await w.call();
  ok(isUnavailable(r) && conn(w).revoked_at === null, "a refusal whose revoke fails is UNAVAILABLE", r.status);
  w.d.throwsOn = null;
  ok(is401(await w.call()) && conn(w).revoked_at !== null, "and the next call refuses and revokes");
  // The object failing after the D1 revoke: still refused, D1 is right.
  const w2 = await world("login");
  w2.d.raw.exec("UPDATE clients SET archived = 1 WHERE id = 'biz_1'");
  const realGet = w2.ns.get;
  w2.ns.get = function (name) { const face = realGet(name); face.mcpBumpGen = async function () { throw new Error("DO down"); }; return face; };
  const r2 = await w2.call();
  w2.ns.get = realGet;
  ok(is401(r2) && conn(w2).revoked_at !== null && conn(w2).token_gen === 2 && JSON.stringify(w2.ns.gens("mcpb:biz_1")) === JSON.stringify({ mcp_gen: 1 }), "when the object cannot be raised the revoke has still happened in D1", r2.status);
  w2.d.raw.exec("UPDATE clients SET archived = 0 WHERE id = 'biz_1'");
  ok(is401(await w2.call()), "and the check in D1 refuses every later call, even with the business back");
}

// ======================================================================
// 4. Every statement text of data.mjs.
// ======================================================================
const plain = makeDb();
// The per person switches table (client files) and the connector's two columns on it.
["migrations/2026-12-16_client_files.sql", "migrations/2026-12-26_claude_connector_assistants.sql"].forEach((m) => plain.raw.exec(readFileSync(new URL("../" + m, import.meta.url), "utf8")));
const LIMITS = (await world("login")).W.MCP_LIMITS;
// Every subselect, cut out with its brackets.
function subselects(q) {
  const out = [];
  let from = 0;
  for (;;) {
    const a = q.indexOf("(SELECT ", from);
    if (a < 0) { break; }
    let depth = 0, b = a;
    for (; b < q.length; b++) { if (q[b] === "(") { depth++; } else if (q[b] === ")") { depth--; if (depth === 0) { break; } } }
    out.push(q.slice(a, b + 1));
    from = a + 1;
  }
  return out;
}
// Run 3: 34 statements after checkpoint 1 (personById, activePeople, alertMark),
// 37 after checkpoint 3 (purgeNextBusiness, businessExists, purgeOld),
// 55 after checkpoint 4 (the log row of a tool call and the 17 reads of the six tools).
// Actions build changed this rule: 9 more (the action log row with record ids, the five of the estimate drafts table, three small checks).
// Stage 1 (2026-12-26): 1 more (leadMerged).
// Assistants' own sign in (2026-12-26): personPerms, revokeMine and cardLogMine added, cardPerson gone (the card reads the names in cardConnection).
// Build A (2026-12-29) added one statement on purpose (requestBack): 70 became 71.
ok(names.length === 71, "data.mjs holds " + names.length + " statements", names.length);
// THE ONLY EXCEPTIONS of the rule "binds the business with client_id = ? and
// ends with LIMIT 50 or less" (E6). Each carries its own fixed bound, checked
// here by its exact text. businessExists is not an exception of the bound: it
// binds the business as clients.id = ?, a form accepted for it alone.
const EXCEPTIONS = ["purgeNextBusiness", "purgeOld", "alertMark"];
const EXACT = {
  purgeNextBusiness: "SELECT client_id FROM ai_action_log WHERE client_id > ? ORDER BY client_id LIMIT 1",
  purgeOld: "DELETE FROM ai_action_log WHERE client_id = ? AND at < ? AND seq < (SELECT seq + 50 FROM ai_action_log WHERE client_id = ? ORDER BY seq LIMIT 1)",
  alertMark: "INSERT INTO ai_alert_marks (kind, sent_at) VALUES (?, ?) ON CONFLICT(kind) DO UPDATE SET sent_at = excluded.sent_at WHERE ai_alert_marks.sent_at < ? RETURNING kind",
  businessExists: "SELECT 1 AS here FROM clients WHERE id = ? LIMIT 1"
};
ok(EXCEPTIONS.every((n) => names.indexOf(n) !== -1), "every named exception is a real statement");
ok(names.filter((n) => /\bDELETE\b/i.test(S[n])).join() === "purgeOld", "purgeOld is the ONE statement that deletes");
for (const n of names) {
  const q = S[n];
  if (EXACT[n] !== undefined) { ok(q === EXACT[n], n + ": a named exception (or the one accepted form), with its exact text and its own fixed bound", q); }
  if (n === "businessExists") { ok(!bindsBusiness(q) && /^SELECT 1 AS here FROM clients WHERE id = \? LIMIT 1$/.test(q), n + ": binds the business as clients.id = ? (accepted for it alone)"); }
  else if (n === "purgeOld") { ok(bindsBusiness(q) && (q.match(/client_id = \?/g) || []).length === 2, n + ": binds the business in the delete and in its inner SELECT"); }
  else if (EXCEPTIONS.indexOf(n) === -1) { ok(bindsBusiness(q), n + ": binds the business (client_id = ?, or the client_id column of an INSERT)"); }
  else { ok(!bindsBusiness(q), n + ": a named exception (it has its own fixed bound)"); }
  if (/^SELECT\b/.test(q)) {
    const lim = /\bLIMIT (\d+)$/.exec(q);
    ok(lim !== null && Number(lim[1]) >= 1 && Number(lim[1]) <= 50, n + ": the SELECT ends with LIMIT 50 or less", lim && lim[1]);
  }
  const subs = subselects(q);
  // Run 3: the one subselect that is not LIMIT 1 is the bounded list the active
  // people count counts: its LIMIT is MCP_LIMITS.activePeopleMost, as a literal.
  if (n === "purgeOld") { ok(subs.length === 1 && subs[0] === "(SELECT seq + " + LIMITS.purgeRowsPerRun + " FROM ai_action_log WHERE client_id = ? ORDER BY seq LIMIT 1)" && LIMITS.purgeRowsPerRun === 50 && /AND seq < \(SELECT seq \+ 50 /.test(q), n + ": its subselect binds the business, ends with LIMIT 1, and bounds the delete to 50 sequence numbers, which is MCP_LIMITS.purgeRowsPerRun", subs); }
  else if (n === "activePeople") { ok(subs.length === 1 && new RegExp(" LIMIT " + LIMITS.activePeopleMost + "\\)$").test(subs[0]) && LIMITS.activePeopleMost === 16 && /client_id = \?/.test(subs[0]), n + ": its subselect binds the business and ends with LIMIT 16, which is MCP_LIMITS.activePeopleMost", subs); }
  // Security review 2026-12-07: the limit of 20 open drafts. One row at most: the 20th open draft of the business.
  else if (n === "estDraftInsert") { ok(subs.length === 1 && subs[0] === "(SELECT 1 FROM ai_estimate_drafts WHERE client_id = ? AND placed_estimate_id IS NULL LIMIT 1 OFFSET 19)", n + ": its subselect binds the business and reads at most its 20th open draft (LIMIT 1 OFFSET 19)", subs); }
  else { ok(subs.every((x) => / LIMIT 1\)$/.test(x) && /client_id = \?/.test(x)), n + ": every subselect (inside EXISTS, a MAX or a value) binds the business and ends with LIMIT 1", subs.filter((x) => !/ LIMIT 1\)$/.test(x))); }
  ok(ownValues(q).length === 0, n + ": no value of its own beyond the fixed state words", ownValues(q));
  ok(!/datetime\(|CURRENT_TIMESTAMP|strftime\(|\bDROP\b|\bALTER\b|\bREPLACE\b/i.test(q) && (n === "purgeOld" || !/\bDELETE\b/i.test(q)), n + ": no timestamp of its own, no drop or alter, and no delete (purgeOld apart)");
  const plan = planOf(plain, q);
  ok((plan.length > 0 || /^INSERT (OR IGNORE )?INTO \w+ \([^)]*\) VALUES \(/.test(q)) && planProblems(plan).length === 0, n + ": the plan is a SEARCH by primary key or a named index, no SCAN of a real table, no USE TEMP B-TREE", plan);
}
// ---- Run 3 (F3): the plans of the people reads
{
  const planText = (n) => planOf(plain, S[n]).join(" | ");
  ok(/^SEARCH login_people USING (COVERING )?INDEX idx_login_people_client_status \(client_id=\? AND status=\?\)/.test(planOf(plain, S.activePeople).filter((l) => /login_people/.test(l))[0] || ""), "the active people count uses idx_login_people_client_status on both of its columns", planText("activePeople"));
  ok(/LIMIT 16\) LIMIT 1$/.test(S.activePeople) && /status = 'active'/.test(S.activePeople), "the active people count reads at most 16 entries and counts only status 'active'", S.activePeople);
  for (const n of ["peopleOfLogin", "peopleOfOwner"]) {
    const plan = planOf(plain, S[n]);
    console.log("PLAN  " + n + ": " + plan.join(" | "));
    ok(plan.length === 1 && /^SEARCH login_people USING INDEX idx_login_people_client(_status)? \(client_id=\?\)$/.test(plan[0]) && !/SCAN/.test(plan.join(" ")), n + ": a SEARCH of login_people by an index on client_id, no SCAN (the status column does not narrow this read)", plan);
  }
  ok(JSON.stringify(planOf(plain, S.personById)) === JSON.stringify(["SEARCH login_people USING INDEX sqlite_autoindex_login_people_1 (id=?)"]), "personById is a SEARCH by primary key", planOf(plain, S.personById));
  ok(/^SELECT id, username, role, status FROM login_people WHERE id = \? AND client_id = \? LIMIT 1$/.test(S.personById) && /c\.approver_person_id/.test(S.connectionFull), "personById reads one row by its id AND its business; the connection row carries approver_person_id");
}
ok(planProblems(["SCAN ai_connections"]).length === 1 && planProblems(["SEARCH ai_users USING INDEX idx_x (a=?)", "USE TEMP B-TREE FOR ORDER BY"]).length === 1 && planProblems(["SCAN u"]).length === 1, "(the plan check itself fails on a SCAN and on a TEMP B-TREE)");
ok(subselects("a (SELECT 1 FROM t WHERE client_id = ?) b").length === 1 && !/ LIMIT 1\)$/.test(subselects("a (SELECT 1 FROM t WHERE client_id = ?) b")[0]), "(the subselect check itself fails on a subselect without LIMIT 1)");

// ======================================================================
// 5. The source.
// ======================================================================
{
  const block = connectorBlock();
  const files = readdirSync(new URL("../worker/mcp/", import.meta.url)).filter((f) => /\.mjs$/.test(f)).sort();
  const all = { "the connector block": block };
  files.forEach((f) => { all["worker/mcp/" + f] = mcpFile(f); });
  const FAIL_OPEN = ["clientAccessIsOff", "clientAccessState", "loginPersonIsOff", "loginOwnerPersonIsOff", "loginPeopleAllDisabled", "loginSwitchedOff", "loginTurnedOff", "passkeyLegacyCutoverActive", "claudeBudgetGate"];
  for (const k of Object.keys(all)) {
    const code = stripComments(all[k]);
    ok(FAIL_OPEN.every((name) => code.indexOf(name) === -1), k + ": none of the fail open helper names", FAIL_OPEN.filter((name) => code.indexOf(name) !== -1));
    ok(code.indexOf("fetch(") === -1, k + ": no fetch(");
    ok(!/datetime\('now'\)|CURRENT_TIMESTAMP/i.test(all[k]), k + ": no datetime('now') and no CURRENT_TIMESTAMP");
    if (k !== "worker/mcp/data.mjs") { ok(!/env\.DB\b/.test(all[k]) && all[k].indexOf(".prepare(") === -1 && all[k].indexOf(".batch(") === -1, k + ": no env.DB, .prepare( or .batch("); }
  }
  // Actions build changed this rule: the app's database of an action (appDatabase) prepares and batches through data.mjs too.
  ok((all["worker/mcp/data.mjs"].match(/env\.DB\.prepare\(/g) || []).length === 4 && (all["worker/mcp/data.mjs"].match(/env\.DB\.batch\(/g) || []).length === 2, "data.mjs prepares in four places (a statement and a batch, its own and the app's of an action) and batches in two");
  const door = block.slice(block.indexOf("async function mcpDoor("), block.indexOf("\n}\n", block.indexOf("async function mcpDoor(")));
  ok(/await data\.fullCheck\(mcpPermsOf\)/.test(door) && door.indexOf("connectionFor") === -1 && /connection\.revoke === true/.test(door), "the door runs the full check and revokes on a confirmed refusal");
}

// ======================================================================
// 6. Across every database of this file.
// ======================================================================
ok(allDbs.length > 50 && allDbs.every((d) => d.foreignWrites().length === 0), "the write list of all " + allDbs.length + " databases shows no INSERT, UPDATE or DELETE on a table that does not start with ai_", allDbs.filter((d) => d.foreignWrites().length).map((d) => d.foreignWrites()).slice(0, 2));
ok(allLogs.every((l) => /^(mcp_[a-z_]+ [A-Za-z]*|mcp_rows \d+ \d+ \d+)$/.test(l) && l.indexOf("apxai_") === -1 && l.indexOf(KEY) === -1), "every log line is a fixed word with an error name, or the mcp_rows line", allLogs.filter((l) => !/^(mcp_[a-z_]+ [A-Za-z]*|mcp_rows \d+ \d+ \d+)$/.test(l)).slice(0, 4));
void ORIGIN;
T.done();
