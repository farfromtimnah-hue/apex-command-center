// T10. The owner's routes of the Apex connector for Claude: the card, the six
// switches and Disconnect. Through the real router, with a fake counter
// namespace and a real SQLite database in memory. Nothing live is touched.
import { ORIGIN, KEY, API, mod, clock, today, makeWorld, plant, plantBusiness, plantLogin, session, connectToCode, startFlow, credential, CLIENT_ID, REDIRECT, VERIFIER, makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const S = mod.MCP_STATEMENTS;
const STATEMENTS = Object.values(S);
const AREAS = ["leads", "calendar", "projects", "estimates", "prices", "finances"];
const allLogs = [];
const seen = [];
const worlds = [];

function world(o) {
  const w = makeWorld(o || {});
  const send = w.send;
  w.send = async function (x) {
    const r = await send(x);
    if (x && /\/claude/.test(String(x.path))) { seen.push(r); }
    w.logs.forEach((l) => { if (l.indexOf("BS_LANDING_URL is not set") !== 0) { allLogs.push(l); } });
    w.logs.length = 0;
    return r;
  };
  worlds.push(w);
  return w;
}
function owned(o) {
  const w = world(o);
  w.A = plantBusiness(w.d);
  w.B = plantBusiness(w.d, { biz: "biz_2", name: "Second Co", username: "owner2", email: "owner2@example.test" });
  return w;
}
const as = (who) => (typeof who === "string" ? { token: who } : (who ? { session: who } : {}));
const card = (w, who, biz, over) => w.send(Object.assign({ origin: API, method: "GET", path: "/api/clients/" + (biz || "biz_1") + "/claude" }, as(who), over || {}));
const save = (w, who, body, biz, over) => w.send(Object.assign({ origin: API, method: "PUT", path: "/api/clients/" + (biz || "biz_1") + "/claude/controls", body: body }, as(who), over || {}));
const disconnect = (w, who, biz, over) => w.send(Object.assign({ origin: API, method: "DELETE", path: "/api/clients/" + (biz || "biz_1") + "/claude/connection" }, as(who), over || {}));
const form = (o) => Object.keys(o).map((k) => k + "=" + encodeURIComponent(o[k])).join("&");
const exchange = (w, code) => w.send({ path: "/oauth/token", body: form({ grant_type: "authorization_code", client_id: CLIENT_ID, redirect_uri: REDIRECT, code: code, code_verifier: VERIFIER }), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
async function connect(w, who) {
  const c = await connectToCode(w, who || w.A.token);
  const r = await exchange(w, c.code);
  if (r.status !== 200) { throw new Error("connect: the exchange failed (" + r.status + " " + r.text + ")"); }
  return { id: c.connectionId, tokens: r.json };
}
const conn = (w, id) => w.d.all("SELECT * FROM ai_connections WHERE id = ?", id)[0];
const aiUser = (w, id) => w.d.all("SELECT * FROM ai_users WHERE id = ?", id)[0];
const switches = (w, id) => { const u = aiUser(w, id); return AREAS.map((a) => u[a + "_on"]).join(""); };
const logRows = (w, biz) => w.d.all("SELECT * FROM ai_action_log WHERE client_id = ? ORDER BY seq", biz || "biz_1");
const snapshot = (w) => JSON.stringify([w.d.all("SELECT * FROM ai_connections ORDER BY id"), w.d.all("SELECT * FROM ai_users ORDER BY id"), w.d.all("SELECT * FROM ai_action_log ORDER BY client_id, seq"), w.d.all("SELECT * FROM ai_auth_requests ORDER BY id")]);
const ours = (w, from) => w.d.statements.slice(from || 0).filter((q) => STATEMENTS.indexOf(q) !== -1);
const isBusy = (r) => r.status === 429 && r.text === '{"error":"busy","message":"Apex is paused for your business for now. Try again in about ten minutes, or tomorrow."}';
const isUnavailable = (r) => r.status === 429 && r.text === '{"error":"unavailable","message":"Apex could not reach its data right now. Wait a minute and try again."}';
const isOk = (r) => r.status === 200 && r.text === '{"ok":true}';
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };

// ======================================================================
// 1. The owner reaches all five routes. A new connection has every switch 0.
// ======================================================================
{
  const w = owned();
  let r = await card(w, w.A.token);
  ok(r.status === 200 && JSON.stringify(r.json) === JSON.stringify({ enabled: true, address: ORIGIN + "/mcp", connected: false }), "the owner reads the card before connecting: enabled, the address, not connected", r.text);
  const flow = await startFlow(w);
  r = await w.send({ origin: API, path: "/api/claude/requests", body: { p: flow.p, g: flow.g }, token: w.A.token });
  ok(r.status === 200, "the owner reaches POST /api/claude/requests", r.status);
  r = await w.send({ origin: API, path: "/api/claude/requests/" + flow.id + "/decision", body: { allow: false }, token: w.A.token });
  ok(r.status === 200, "the owner reaches POST /api/claude/requests/:id/decision", r.status);
  const c = await connect(w);
  ok(switches(w, c.id) === "000000", "a new connection has all six switches 0", switches(w, c.id));
  const calls = w.ns.calls.length, st = w.d.statements.length;
  r = await card(w, w.A.token);
  ok(r.status === 200 && r.json.enabled === true && r.json.connected === true && r.json.address === ORIGIN + "/mcp" && r.json.connected_at === conn(w, c.id).exchanged_at && r.json.last_used_at === "",
    "the owner reads the card: connected, when, and last used empty in run 2", r.text.slice(0, 200));
  ok(JSON.stringify(r.json.switches) === JSON.stringify({ leads: false, calendar: false, projects: false, estimates: false, prices: false, finances: false,
    // Actions build: the two new look switches and the draft switches, all off.
    invoices: false, documents: false, leads_draft: false, calendar_draft: false, projects_draft: false, estimates_draft: false, invoices_draft: false, documents_draft: false }) && Array.isArray(r.json.log) && r.json.log.length === 0, "the card shows every switch off and an empty log", r.json.switches);
  // Build A (2026-12-29, part 2) changed this rule on purpose: one person may hold two connections (Claude and Claude Code), so the card also lists each of the caller's own. (Old list: enabled, address, connected, connected_at, approver_name, last_used_at, switches, log.)
  ok(JSON.stringify(Object.keys(r.json)) === JSON.stringify(["enabled", "address", "connected", "connected_at", "approver_name", "last_used_at", "switches", "connections", "log"]), "the card has exactly its named fields", Object.keys(r.json));
  ok(r.json.connections.length === 1 && JSON.stringify(Object.keys(r.json.connections[0])) === JSON.stringify(["id", "app", "connected_at", "approver_name", "last_used_at", "switches"]) && r.json.connections[0].app === "claude" && r.json.connections[0].connected_at === r.json.connected_at && JSON.stringify(r.json.connections[0].switches) === JSON.stringify(r.json.switches),
    "its one connection is listed with its id, its app (Claude), the day it was connected and the same switches", r.json.connections);
  const names = w.ns.calls.slice(calls).map((x) => x.method + " " + String(x.args[0]).split(":")[0]);
  // Run 3 (G5): the rows of a counted request are added afterwards.
  ok(JSON.stringify(names) === JSON.stringify(["mcpCount mcp_owner", "mcpCount mcp_calls", "mcpAddRows " + today(), "mcpAddRowsGlobal biz_1"]) && ours(w, st).length <= 3 && ours(w, st).every((q) => /^SELECT/.test(q)), "the card takes the owner count and the global count, then at most three SELECT statements; then its rows are added", [names, ours(w, st).length]);
  r = await save(w, w.A.token, { leads: true });
  ok(isOk(r) && switches(w, c.id) === "100000", "the owner saves a switch", [r.text, switches(w, c.id)]);
  r = await disconnect(w, w.A.token);
  ok(isOk(r) && conn(w, c.id).revoked_at !== null && conn(w, c.id).revoked_reason === "disconnect", "the owner disconnects", conn(w, c.id));
  ok((await w.send({ body: PING, token: c.tokens.access_token })).status === 401 && w.ns.gen("mcpb:biz_1", c.id) === 2, "after Disconnect the access token is refused and the generation is raised in the object");
  r = await card(w, w.A.token);
  ok(r.status === 200 && r.json.connected === false, "the card shows not connected afterwards");
  const g = owned();
  const cg = await connect(g, g.A.google());
  ok(isOk(await save(g, g.A.google(), { calendar: true })) && switches(g, cg.id) === "010000" && isOk(await disconnect(g, g.A.google())) && conn(g, cg.id).revoked_at !== null, "an owner signed in with Google saves and disconnects too");
}

// ======================================================================
// 2. Everyone else is refused, on each of the three routes, and nothing changes.
// ======================================================================
{
  const w = owned();
  const c = await connect(w);
  await save(w, w.A.token, { leads: true, prices: true });
  const before = snapshot(w);
  const ownerLike = { username: "owner1", role: "client", login_role: "client", client_id: "biz_1", must_change_password: false, access_ended: false, auth_method: "password", display_name: "Pat Owner" };
  const refused = [
    ["a partner", plantLogin(w.d, "biz_1", "partner-pat", "partner", "Pat Partner"), ""],
    ["a staff login", plantLogin(w.d, "biz_1", "staff-sue", "staff", "Sue Staff"), ""],
    ["a staff_finance login", plantLogin(w.d, "biz_1", "fin-fay", "staff_finance", "Fay Finance"), ""],
    ["a salesperson", plantLogin(w.d, "biz_1", "seller-sam", "seller", "Sam Seller"), ""],
    ["an unknown role", plantLogin(w.d, "biz_1", "odd-olly", "weird_role", "Olly Odd"), ""],
    ["a document render token", Object.assign({}, ownerLike, { auth_method: "render" }), ""],
    ["the admin role alice", { email: "alice@apex.test", role: "alice", client_id: null, auth_method: "google", must_change_password: false, access_ended: false }, ""],
    ["the admin role rafa", { email: "rafa@apex.test", role: "rafa", client_id: null, auth_method: "google", must_change_password: false, access_ended: false }, ""],
    ["the admin role developer", { email: "dev@apex.test", role: "developer", client_id: null, auth_method: "google", must_change_password: false, access_ended: false }, ""],
    ["an admin with previewAs", { email: "alice@apex.test", role: "alice", client_id: null, auth_method: "google", must_change_password: false, access_ended: false }, "?previewAs=biz_1"],
    ["the owner's own session with previewAs", w.A.token, "?previewAs=biz_1"],
    ["the owner's own session with previewSeller", w.A.token, "?previewSeller=Sam"],
    ["a session that must change its password", Object.assign({}, ownerLike, { must_change_password: true }), ""],
    ["a session of an ended business", Object.assign({}, ownerLike, { access_ended: true }), ""],
    ["a session with a salesperson name", Object.assign({}, ownerLike, { seller_name: "Sam" }), ""],
    ["the owner of another business", w.B.token, ""]
  ];
  w.d.raw.prepare("UPDATE clients SET staff_manage = 1 WHERE id = 'biz_1'").run();
  for (const [label, who, query] of refused) {
    const rs = [
      await w.send(Object.assign({ origin: API, method: "GET", path: "/api/clients/biz_1/claude" + query }, as(who))),
      await w.send(Object.assign({ origin: API, method: "PUT", path: "/api/clients/biz_1/claude/controls" + query, body: { leads: false } }, as(who))),
      await w.send(Object.assign({ origin: API, method: "DELETE", path: "/api/clients/biz_1/claude/connection" + query }, as(who)))
    ];
    ok(rs.every((r) => r.status === 403), label + " gets 403 on the card, the switches and Disconnect", rs.map((r) => r.status));
  }
  const none = [await card(w, null), await save(w, null, { leads: false }), await disconnect(w, null)];
  ok(none.every((r) => r.status === 401), "not signed in: 401 on all three", none.map((r) => r.status));
  const cred = [await card(w, c.tokens.access_token), await save(w, c.tokens.access_token, { leads: false }), await disconnect(w, c.tokens.access_token), await card(w, await credential())];
  ok(cred.every((r) => r.status === 401), "an apxai_ credential on these routes: 401", cred.map((r) => r.status));
  ok(snapshot(w) === before, "nothing changed for any of them");
  // Business A's owner cannot read or change business B.
  const cb = await connect(w, w.B.token);
  await save(w, w.B.token, { finances: true }, "biz_2");
  const beforeB = snapshot(w);
  const cross = [await card(w, w.A.token, "biz_2"), await save(w, w.A.token, { finances: false }, "biz_2"), await disconnect(w, w.A.token, "biz_2")];
  ok(cross.every((r) => r.status === 403 && r.text.indexOf("Second Co") === -1) && snapshot(w) === beforeB && switches(w, cb.id) === "000001" && conn(w, cb.id).revoked_at === null, "business A's owner cannot read or change business B: 403 and nothing changes", cross.map((r) => r.status));
  ok(isOk(await save(w, w.A.token, { leads: false })) && switches(w, c.id) === "000010" && switches(w, cb.id) === "000001", "a save of A changes A's row only");
}

// ======================================================================
// 3. The body of a save.
// ======================================================================
{
  const w = owned();
  const c = await connect(w);
  const before = snapshot(w);
  const bad = [["an unknown key", { leads: true, payments: true }], ["a column name as the key", { leads_on: true }], ["a number", { leads: 1 }], ["the text true", { leads: "true" }], ["null", { leads: null }],
    ["an empty object", {}], ["a list", [true]], ["text", "leads"], ["a number alone", 5], ["null alone", null]];
  for (const [label, body] of bad) {
    const r = await save(w, w.A.token, body);
    ok(r.status === 400, "a save with " + label + " is 400", r.status);
  }
  const broken = await w.send({ origin: API, method: "PUT", path: "/api/clients/biz_1/claude/controls", body: "{not json", headers: { "Content-Type": "application/json" }, token: w.A.token });
  ok(broken.status === 400 && snapshot(w) === before, "a body that is not JSON is 400, and none of them changed anything", broken.status);
  ok(isOk(await save(w, w.A.token, { leads: true, calendar: true, projects: true, estimates: true, prices: true, finances: true })) && switches(w, c.id) === "111111", "all six on in one save");
  ok(isOk(await save(w, w.A.token, { leads: false, calendar: false, projects: false, estimates: false, prices: false, finances: false })) && switches(w, c.id) === "000000", "all six off in one save");
}

// ======================================================================
// 4. One statement for all the offs, one for all the ons. Counts. Repeats.
// ======================================================================
{
  const w = owned();
  const c = await connect(w);
  await save(w, w.A.token, { leads: true, calendar: true, projects: true });
  let st = w.d.statements.length, calls = w.ns.calls.length, logs = logRows(w).length;
  let r = await save(w, w.A.token, { leads: false, calendar: false, estimates: true, prices: true });
  let ran = ours(w, st);
  ok(isOk(r) && switches(w, c.id) === "001110", "a mixed save applies its offs and its ons", switches(w, c.id));
  ok(ran.filter((q) => q === S.controlsOff).length === 1 && ran.filter((q) => q === S.controlsOn).length === 1 && ran.filter((q) => /^UPDATE/.test(q)).length === 2, "all the offs are ONE statement and all the ons are ONE statement", ran.map((q) => q.slice(0, 30)));
  ok(ran.indexOf(S.controlsOff) < ran.indexOf(S.controlsOn), "the offs run before the ons");
  const names = w.ns.calls.slice(calls).map((x) => x.method + " " + String(x.args[0]).split(":")[0]);
  ok(JSON.stringify(names) === JSON.stringify(["mcpCount mcp_owner", "mcpCount mcp_calls", "mcpAddRows " + today(), "mcpAddRowsGlobal biz_1"]), "a save with any on takes the owner count and the global count; then its rows are added (run 3, G5)", names);
  ok(logRows(w).length === logs + 1, "the changing save appended exactly one log row", logRows(w).length - logs);
  const last = logRows(w).slice(-1)[0];
  ok(last.tool === "controls" && last.result === "ok" && last.arg_names === JSON.stringify(["leads", "calendar", "estimates", "prices"]) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(last.at) && last.record_ids === null,
    "the log row: tool controls, result ok, arg_names the keys sent, an ISO time, and no value", last);
  // An off only save: no count.
  calls = w.ns.calls.length; logs = logRows(w).length; st = w.d.statements.length;
  r = await save(w, w.A.token, { projects: false, estimates: false });
  ok(isOk(r) && switches(w, c.id) === "000010" && w.ns.calls.length === calls, "an off only save takes NO count", w.ns.calls.length - calls);
  ok(ours(w, st).filter((q) => /^UPDATE/.test(q)).length === 1 && ours(w, st)[0] === S.controlsOff && logRows(w).length === logs + 1, "it is one UPDATE and one log row");
  // The repeat writes zero rows.
  const before = snapshot(w);
  st = w.d.statements.length;
  r = await save(w, w.A.token, { projects: false, estimates: false });
  ok(isOk(r) && snapshot(w) === before && ours(w, st).every((q) => q === S.controlsOff) && w.ns.calls.length === calls, "a repeat of the off save writes zero rows, appends no log row and takes no count", ours(w, st).length);
  r = await save(w, w.A.token, { prices: true });
  ok(isOk(r) && snapshot(w) === before, "a repeat of an on that is already on writes zero rows too");
  // Disconnect: no count, one log row, and the repeat writes nothing.
  calls = w.ns.calls.length; logs = logRows(w).length;
  r = await disconnect(w, w.A.token);
  const after = w.ns.calls.slice(calls).map((x) => x.method);
  ok(isOk(r) && JSON.stringify(after) === JSON.stringify(["mcpBumpGen"]), "Disconnect takes NO count: its one object call raises the generation", after);
  ok(logRows(w).length === logs + 1 && logRows(w).slice(-1)[0].tool === "disconnect" && logRows(w).slice(-1)[0].result === "ok" && /^\["by:owner:[A-Za-z0-9._@-]+","ended:\d+"\]$/.test(logRows(w).slice(-1)[0].arg_names), "the real Disconnect appended exactly one log row (X4, 2026-12-30: it names who pressed it and how many ended)", logRows(w).slice(-1)[0]);
  const gone = snapshot(w);
  calls = w.ns.calls.length;
  r = await disconnect(w, w.A.token);
  ok(isOk(r) && snapshot(w) === gone && w.ns.calls.length === calls, "a repeat of Disconnect answers ok, writes zero rows, appends no log row and makes no object call");
  const seqs = logRows(w).map((x) => x.seq);
  ok(JSON.stringify(seqs) === JSON.stringify(seqs.map((_, i) => i + 1)), "the log's seq counts 1, 2, 3 ... for the business", seqs);
  // A save with nothing connected changes nothing.
  r = await save(w, w.A.token, { leads: true });
  ok(isOk(r) && snapshot(w) === gone, "a save with no live connection changes no row: the old row is never picked by status alone", switches(w, c.id));
  // Reconnect: a save changes exactly one row, the new one.
  const c2 = await connect(w);
  const oldRow = JSON.stringify(aiUser(w, c.id));
  r = await save(w, w.A.token, { finances: true, leads: false });
  ok(isOk(r) && switches(w, c2.id) === "000001" && JSON.stringify(aiUser(w, c.id)) === oldRow, "after Disconnect and reconnect a save changes exactly one row, the new one", [switches(w, c2.id), switches(w, c.id)]);
  const cardNow = await card(w, w.A.token);
  ok(cardNow.json.switches.finances === true && cardNow.json.switches.prices === false && cardNow.json.log.length === logRows(w).length && cardNow.json.log.every((x) => JSON.stringify(Object.keys(x)) === '["at","tool","result"]') && cardNow.json.log[0].tool === "controls",
    "the card shows the new connection's switches and the log, newest first, with at, tool and result only", cardNow.json.log.slice(0, 2));
  // A pending, never exchanged connection is not the live one.
  const w2 = owned();
  const pending = await connectToCode(w2, w2.A.token);
  r = await save(w2, w2.A.token, { leads: true });
  ok(isOk(r) && switches(w2, pending.connectionId) === "000000" && (await card(w2, w2.A.token)).json.connected === false, "a connection that was never exchanged cannot have its switches set and does not show as connected");
  r = await disconnect(w2, w2.A.token);
  ok(isOk(r) && conn(w2, pending.connectionId).revoked_at !== null && w2.ns.calls.every((x) => x.method !== "mcpBumpGen"), "Disconnect ends it too, and does not move the object for a connection that was never exchanged");
}
{
  // The log's primary key conflict is tried again.
  const w = owned();
  const c = await connect(w);
  let n = 0;
  const realPrepare = w.d.DB.prepare;
  w.d.DB.prepare = function (sql) {
    if (sql === S.logLast && n < 2) { n++; w.d.raw.prepare("INSERT INTO ai_action_log (client_id, seq, at, tool, result) VALUES ('biz_1', ?, '2026-12-07T15:00:00.000Z', 'controls', 'ok')").run(n); return realPrepare.call(w.d.DB, "SELECT 0 AS seq FROM ai_action_log WHERE client_id = ? LIMIT 1"); }
    return realPrepare.call(w.d.DB, sql);
  };
  const r = await save(w, w.A.token, { leads: false, calendar: true });
  w.d.DB.prepare = realPrepare;
  ok(isOk(r) && logRows(w).length === 3 && logRows(w)[2].seq === 3 && switches(w, c.id) === "010000", "a seq another writer took is tried again, up to 3 times, and the row lands on the next seq", logRows(w).map((x) => x.seq));
}

// ======================================================================
// 5. Off only saves and Disconnect do not need the counter object.
// ======================================================================
for (const [label, opts] of [["the object throws", { budget: { broken: true } }], ["the binding is missing", { env: { CLAUDE_BUDGET: undefined } }]]) {
  const w = world(opts);
  plant(w.d, { leads_on: 1, calendar_on: 1, gen: 1 });
  const token = session(w.d, "biz_1", "owner1", 60);
  let r = await save(w, token, { leads: false });
  ok(isOk(r) && switches(w, "aiu_1") === "010000", "when " + label + ": an off only save still succeeds", [r.status, r.text]);
  r = await save(w, token, { calendar: false, projects: true });
  ok(isUnavailable(r) && switches(w, "aiu_1") === "000000", "when " + label + ": a mixed save applies the offs, applies no on and answers UNAVAILABLE", [r.status, r.text, switches(w, "aiu_1")]);
  r = await card(w, token);
  ok(isUnavailable(r), "when " + label + ": the card is UNAVAILABLE, never a 5xx", r.status);
  r = await disconnect(w, token);
  ok(isOk(r) && conn(w, "aic_1").revoked_at !== null && conn(w, "aic_1").token_gen === 2, "when " + label + ": Disconnect still succeeds and D1 is revoked and raised", [r.status, r.text]);
  ok(logRows(w).length === 3, "when " + label + ": the log rows were still appended", logRows(w).length);
}
{
  // Over the count: the offs only, and BUSY.
  const w = owned();
  const c = await connect(w);
  await save(w, w.A.token, { leads: true, calendar: true });
  const object = w.ns.direct("mcpb:biz_1");
  for (let i = 0; i < 200; i++) { await object.mcpCount("mcp_owner:" + today(), 200); }
  const logs = logRows(w).length;
  let r = await save(w, w.A.token, { leads: false, projects: true });
  ok(isBusy(r) && switches(w, c.id) === "010000", "a mixed save over the count applies the offs only and answers BUSY", [r.text, switches(w, c.id)]);
  ok(logRows(w).length === logs + 1, "the off that changed a row is logged");
  r = await save(w, w.A.token, { calendar: false });
  ok(isOk(r) && switches(w, c.id) === "000000", "an off only save over the count still succeeds");
  r = await save(w, w.A.token, { projects: true });
  ok(isBusy(r) && switches(w, c.id) === "000000", "an on only save over the count is BUSY and changes nothing");
  ok(isBusy(await card(w, w.A.token)), "the card over the count is BUSY");
  ok(isOk(await disconnect(w, w.A.token)) && conn(w, c.id).revoked_at !== null, "Disconnect over the count still succeeds");
}
{
  // The connector's tables are missing.
  const w = world({ db: { plain: false, noTables: false } });
  w.A = plantBusiness(w.d);
  w.d.raw.exec("ALTER TABLE ai_connections RENAME TO gone_connections");
  const r = await disconnect(w, w.A.token);
  ok(isOk(r), "Disconnect answers ok when the connector's table is missing", [r.status, r.text]);
  ok(isUnavailable(await save(w, w.A.token, { leads: false })) && isUnavailable(await card(w, w.A.token)), "the switches and the card are UNAVAILABLE then, never a 5xx");
}

{
  // Run 3 (F1) changed this rule: a missing COLUMN is a failure, never a quiet ok.
  const w = world();
  w.A = plantBusiness(w.d);
  plant(w.d, { gen: 1, noOwner: true });
  w.d.raw.exec("ALTER TABLE ai_connections DROP COLUMN exchanged_at");
  let r = await disconnect(w, w.A.token);
  ok(isUnavailable(r), "Disconnect on a database where ai_connections lacks exchanged_at answers 429 UNAVAILABLE, not ok", [r.status, r.text]);
  ok(w.d.all("SELECT revoked_at FROM ai_connections WHERE id = 'aic_1'")[0].revoked_at === null, "(nothing was revoked there)");
  const sent = w.d.alerts();
  ok(sent.length === 1 && /^Apex Claude connector: a revoke failed for business biz_1 at UTC hour \d{4}-\d{2}-\d{2}T\d{2}\./.test(sent[0]), "one alert of kind revoke_failed is sent, with the business id", sent);
  r = await disconnect(w, w.A.token);
  ok(isUnavailable(r) && w.d.alerts().length === 1, "a second failing Disconnect in the same hour is UNAVAILABLE again and sends no second alert", w.d.alerts().length);
  ok(w.d.foreignWritesButAlerts().length === 0 && w.d.foreignWrites().length === 1, "the only write outside the connector's tables is the one alert ticket", w.d.foreignWrites().length);
  w.alertsExpected = 1;
  // No connector table at all: still ok, and silent.
  const none = world();
  none.noConnectorTables = true;
  none.A = plantBusiness(none.d);
  none.d.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'ai!_%' ESCAPE '!'").forEach((t) => none.d.raw.exec("DROP TABLE " + t.name));
  r = await disconnect(none, none.A.token);
  ok(isOk(r) && none.d.alerts().length === 0, "Disconnect on a database with no connector tables at all still answers { ok: true } and sends no alert", [r.status, r.text, none.d.alerts()]);
}

// ======================================================================
// 6. The flag is off.
// ======================================================================
for (const flag of ["0", undefined, "true"]) {
  const w = world({ env: { MCP_ENABLED: flag } });
  plant(w.d, { leads_on: 1, gen: 1 });
  const token = session(w.d, "biz_1", "owner1", 60);
  const label = "MCP_ENABLED " + JSON.stringify(flag);
  const st = w.d.statements.length;
  let r = await card(w, token);
  ok(r.status === 200 && r.text === '{"enabled":false}' && ours(w, st).length === 0 && w.ns.calls.length === 0, label + ": the owner's card answers { enabled: false }, reads no connector table and takes no count", r.text);
  r = await card(w, plantLogin(w.d, "biz_1", "seller-" + String(flag), "seller", "Sam"));
  ok(r.status === 403, label + ": the card is still owner only", r.status);
  r = await save(w, token, { leads: false });
  ok(r.status === 404 && switches(w, "aiu_1") === "100000", label + ": the switches answer 404 and change nothing", r.status);
  const a = await w.send({ origin: API, path: "/api/claude/requests", body: { p: "x", g: "y" }, token: token });
  const b = await w.send({ origin: API, path: "/api/claude/requests/" + "A".repeat(43) + "/decision", body: { allow: true }, token: token });
  ok(a.status === 404 && b.status === 404, label + ": the approval routes answer 404", [a.status, b.status]);
  r = await disconnect(w, token);
  ok(isOk(r) && conn(w, "aic_1").revoked_at !== null && conn(w, "aic_1").revoked_reason === "disconnect" && w.ns.gen("mcpb:biz_1", "aic_1") === 1, label + ": Disconnect still sets revoked_at and raises the generation", conn(w, "aic_1"));
  ok(logRows(w).length === 1 && logRows(w)[0].tool === "disconnect", label + ": and appends its log row");
}

// ======================================================================
// 7. Across every call of this file.
// ======================================================================
ok(seen.length > 150 && seen.every((r) => r.status >= 200 && r.status < 500 && !r.thrown && r.cookies.length === 0), "none of the " + seen.length + " answers is a 5xx, a throw or carries a cookie", [...new Set(seen.map((r) => r.status))]);
// Run 3 (H3) changed this rule: a failed counter on a save with ons also sends one counter_down alert.
const counterDown = /^Apex Claude connector: a counter object failed at UTC hour \d{4}-\d{2}-\d{2}T\d{2}\. Connector requests may be answered unavailable until it works again\.$/;
ok(worlds.every((w) => w.d.foreignWritesButAlerts().length === 0 && w.d.alerts().filter((t) => !counterDown.test(t)).length === (w.alertsExpected || 0) && w.d.alerts().filter((t) => counterDown.test(t)).length <= 1),
  "no INSERT, UPDATE or DELETE on a table that does not start with ai_ (the ticket of an urgent alert apart): one revoke_failed alert in the one failing Disconnect, at most one counter_down alert where the counter failed, and no other alert", worlds.map((w) => w.d.alerts()).filter((a) => a.length));
ok(worlds.filter((w) => !w.noConnectorTables).every((w) => w.d.all("SELECT * FROM ai_action_log").every((x) => ["controls", "disconnect"].indexOf(x.tool) !== -1 && x.result === "ok" && x.record_ids === null && x.error_code === null &&
  (x.arg_names === null || JSON.parse(x.arg_names).every((k) => AREAS.indexOf(k) !== -1 || (x.tool === "disconnect" && /^(by:(owner|partner|[a-z_]+):[A-Za-z0-9._@-]{0,60}|ended:\d+)$/.test(k)))))), "no log row holds a value, a credential or anything but the fixed words and key names");
ok(allLogs.every((l) => /^(mcp_[a-z_]+ [A-Za-z]*|mcp_rows \d+ \d+ \d+)$/.test(l)) && allLogs.every((l) => l.indexOf("apxai_") === -1 && l.indexOf(KEY) === -1), "every log line is a fixed word with an error name or the mcp_rows line", allLogs.filter((l) => !/^(mcp_[a-z_]+ [A-Za-z]*|mcp_rows \d+ \d+ \d+)$/.test(l)).slice(0, 4));
ok(worlds.every((w) => w.outbound === 0), "no outbound request was made");
void clock;
T.done();
