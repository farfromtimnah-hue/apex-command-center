// T8. Apex connector for Claude: the owner's two approval routes and
// GET /oauth/complete. The real Worker runs through handleFetch over the whole
// schema of the app (the fixture copy), with a counter namespace that records
// every call. No network, no production data, no real key.
//
//   node scripts/test-connector-approval.mjs
import { ORIGIN, KEY, API, mod, clock, today, nowSeconds, makeWorld, makeDb, plant, plantBusiness, plantLogin, session, startFlow, approve, connectToCode, credential, sha256, REDIRECT, COOKIE, makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const STATEMENTS = Object.values(mod.MCP_STATEMENTS);
const connectorStatements = (w) => w.d.statements.filter((s) => STATEMENTS.indexOf(s) !== -1);
const allLogs = [];
function world(o) {
  const w = makeWorld(Object.assign({ db: { full: true } }, o || {}));
  const send = w.send;
  // The one line the app's own sign in gate writes for a turned off business,
  // before any connector code runs, is not a connector log line.
  w.send = async function (x) { const r = await send(x); w.logs.forEach((l) => { if (l.indexOf("BS_LANDING_URL is not set") !== 0) { allLogs.push(l); } }); return r; };
  w.A = plantBusiness(w.d);
  w.B = plantBusiness(w.d, { biz: "biz_2", name: "Second Co", username: "owner2", email: "owner2@example.test" });
  return w;
}
const create = (w, flow, who, over) => w.send(Object.assign({ origin: API, path: "/api/claude/requests", body: { p: flow.p, g: flow.g } }, typeof who === "string" ? { token: who } : { session: who }, over || {}));
const decide = (w, id, allow, who) => w.send(Object.assign({ origin: API, path: "/api/claude/requests/" + id + "/decision", body: { allow: allow } }, typeof who === "string" ? { token: who } : { session: who }));
const requests = (w) => w.d.all("SELECT * FROM ai_auth_requests ORDER BY created_at, id");
const connections = (w) => w.d.all("SELECT * FROM ai_connections ORDER BY approved_at, id");
const aiUsers = (w) => w.d.all("SELECT * FROM ai_users ORDER BY created_at, id");
const isExpired = (r) => r.status === 400 && r.json && r.json.code === "expired";
const isBusy = (r) => r.status === 429 && r.text === '{"error":"busy","message":"Apex is paused for your business for now. Try again in about ten minutes, or tomorrow."}';
const BROWSER_LINE = "This request was not started in this browser. Start again from Claude.";
const isBrowserPage = (r) => r.status === 400 && r.text.indexOf(BROWSER_LINE) !== -1 && r.text.indexOf("Este pedido não foi iniciado neste navegador. Comece novamente pelo Claude.") !== -1 && r.headers.get("Location") === null;
const b64 = (o) => Buffer.from(JSON.stringify(o), "utf8").toString("base64url");

// ======================================================================
// 1. Creating the request
// ======================================================================
{
  const w = world();
  const flow = await startFlow(w);
  ok(w.ns.calls.length === 0 && w.d.statements.length === 0, "the browser's start touched nothing");
  const r = await create(w, flow, w.A.token);
  ok(r.status === 200 && r.json, "the owner creates the request from the blob", r);
  // Build A (2026-12-29, part 1) changed this rule on purpose: the answer also says whether the return address is on the person's own computer (loopback), so the Allow page can warn. (Old list: app_name, business_name, id, requested_at, return_host, signed_in_name.)
  ok(JSON.stringify(Object.keys(r.json || {}).sort()) === JSON.stringify(["app_name", "business_name", "id", "loopback", "requested_at", "return_host", "signed_in_name"]) && r.json.loopback === false, "the answer holds only the id, the business name, the signed in name, the time, the app name, the return host and loopback (false for claude.ai)", r.json);
  ok(r.json && r.json.id === flow.id && r.json.business_name === "Sunrise Builders" && r.json.app_name === "Claude (claude.ai)" && r.json.return_host === "claude.ai" && r.json.requested_at === new Date(clock.now).toISOString(), "with the right values", r.json);
  const rows = requests(w);
  ok(rows.length === 1 && rows[0].id === flow.id && rows[0].client_id === "biz_1" && rows[0].client_identity === flow.blob.client_id && rows[0].redirect_uri === REDIRECT && rows[0].state === "state-1" &&
    rows[0].code_challenge === flow.blob.code_challenge && rows[0].resource === ORIGIN + "/mcp" && rows[0].scope === "apex" && rows[0].cookie_hash === flow.blob.cookie_hash && rows[0].expires_at === flow.blob.exp && rows[0].decided_at === null,
    "one row: client_id is the session's business, client_identity is the app, expires_at is the blob's own exp", rows[0]);
  // Run 3 (F4): the request count is mcpCountRequest, by the blob id. Run 3 (G5): the rows of the request are added afterwards.
  ok(JSON.stringify(w.ns.calls.map((c) => c.name + " " + c.method + " " + c.args[0])) === JSON.stringify(["mcpb:biz_1 mcpCount mcp_owner:" + today(), "mcpb:biz_1 mcpCountRequest " + today(), "mcpg:" + today() + " mcpCount mcp_calls",
    "mcpb:biz_1 mcpAddRows " + today(), "mcpg:" + today() + " mcpAddRowsGlobal biz_1"]) && w.ns.calls[1].args[1] === flow.id,
    "the counts: the owner count, the request count by the blob id, then the global count; then the rows are added", w.ns.calls.map((c) => c.name + " " + c.method + " " + c.args[0]));
  ok(w.logs.filter((l) => /^mcp_rows /.test(l)).length === 1, "one mcp_rows line", w.logs);
  const again = await create(w, flow, w.A.token);
  ok(again.status === 200 && requests(w).length === 1 && again.json.requested_at === r.json.requested_at, "the same blob twice writes one row", requests(w).length);
  const other = await create(w, flow, w.B.token);
  ok(isExpired(other) && requests(w).length === 1 && requests(w)[0].client_id === "biz_1", "the row is read back with the business bound: another business's owner sees nothing", other);
  const g = await create(w, await startFlow(w), w.A.google());
  ok(g.status === 200 && g.json.signed_in_name === "Pat Owner", "a Google owner session creates a request too", g);
}
{
  // A bad blob: no count and no connector statement.
  const w = world();
  const flow = await startFlow(w);
  const tampered = b64(Object.assign({}, flow.blob, { state: "other" }));
  const expired = b64(Object.assign({}, flow.blob, { exp: new Date(clock.now - 1000).toISOString() }));
  const signed = async (o) => { const p = b64(o); return { p: p, g: await mod.mcpSignBlob(p, KEY) }; };
  const cases = [
    ["a changed blob", { p: tampered, g: flow.g }],
    ["a forged blob id under the old tag", { p: b64(Object.assign({}, flow.blob, { id: "Z".repeat(43) })), g: flow.g }],
    ["a wrong tag", { p: flow.p, g: flow.g.slice(0, -2) + (flow.g.slice(-2, -1) === "A" ? "B" : "A") + flow.g.slice(-1) }],
    ["a tag made with another key", { p: flow.p, g: await mod.mcpSignBlob(flow.p, "another-key-another-key-another-key-0000") }],
    ["a blob with an old exp and its old tag", { p: expired, g: flow.g }],
    ["a rightly signed blob that expired", await signed(Object.assign({}, flow.blob, { exp: new Date(clock.now - 1000).toISOString() }))],
    ["a rightly signed blob for another client id", await signed(Object.assign({}, flow.blob, { client_id: "https://evil.example/app" }))],
    ["a rightly signed blob for another return address", await signed(Object.assign({}, flow.blob, { redirect_uri: "https://evil.example/cb" }))],
    ["a rightly signed blob for another resource", await signed(Object.assign({}, flow.blob, { resource: "https://other.example/mcp" }))],
    ["a rightly signed blob with a wrong scope", await signed(Object.assign({}, flow.blob, { scope: "write" }))],
    ["a rightly signed blob with a short challenge", await signed(Object.assign({}, flow.blob, { code_challenge: "a".repeat(42) }))],
    ["a rightly signed blob with one more field", await signed(Object.assign({}, flow.blob, { extra: 1 }))],
    ["a rightly signed blob that is not JSON", { p: Buffer.from("not json").toString("base64url"), g: await mod.mcpSignBlob(Buffer.from("not json").toString("base64url"), KEY) }],
    ["no blob", {}],
    ["a body that is a list", [flow.p, flow.g]]
  ];
  for (const [label, body] of cases) {
    const r = await create(w, flow, w.A.token, { body: body });
    ok(isExpired(r), label + " is refused: 400 with code expired", { status: r.status, text: r.text.slice(0, 80) });
  }
  ok(w.ns.calls.length === 0 && connectorStatements(w).length === 0 && requests(w).length === 0, "none of them took a count or ran a connector statement", { calls: w.ns.calls.length, statements: connectorStatements(w) });
  clock.now += 601000;
  const late = await create(w, flow, session(w.d, "biz_1", "owner1", 10));
  ok(isExpired(late) && w.ns.calls.length === 0, "the good blob, 601 seconds later: expired, no count");
  clock.now -= 601000;
}

// ======================================================================
// 2. Who may approve, and how fresh the sign in must be
// ======================================================================
{
  const w = world();
  const flow = await startFlow(w);
  let r = await create(w, flow, session(w.d, "biz_1", "owner1", 901));
  ok(r.status === 401 && r.json && r.json.code === "sign_in_again" && w.ns.calls.length === 0 && connectorStatements(w).length === 0, "a session older than 900 seconds is refused: 401 sign_in_again, no count, no statement", r);
  r = await create(w, flow, w.A.google(901));
  ok(r.status === 401 && r.json && r.json.code === "sign_in_again", "a Google session with an old auth_time is refused the same way", r);
  const noTime = w.A.google(); delete noTime.auth_time;
  r = await create(w, flow, noTime);
  ok(r.status === 401 && r.json && r.json.code === "sign_in_again", "a Google session with no auth_time counts as too old", r);
  r = await create(w, flow, session(w.d, "biz_1", "owner1", 899));
  ok(r.status === 200, "a session of 899 seconds is fresh enough", r.status);
  r = await decide(w, flow.id, true, session(w.d, "biz_1", "owner1", 901));
  ok(r.status === 401 && r.json && r.json.code === "sign_in_again" && requests(w)[0].decided_at === null, "the decision needs a fresh sign in too", r);
  r = await create(w, flow, null);
  ok(r.status === 401, "not signed in: 401", r.status);
  r = await create(w, flow, await credential());
  ok(r.status === 401, "a connector credential is no sign in: 401", r.status);
  const seller = plantLogin(w.d, "biz_1", "seller-sam", "seller", "Sam Seller");
  const partner = plantLogin(w.d, "biz_1", "partner-pat", "partner", "Pat Partner");
  const staff = plantLogin(w.d, "biz_1", "staff-sue", "staff", "Sue Staff");
  for (const [label, t] of [["a salesperson", seller], ["a partner", partner], ["a staff login", staff]]) {
    r = await create(w, flow, t);
    const d = await decide(w, flow.id, true, t);
    ok(r.status === 403 && d.status === 403, label + " cannot create or decide a request: 403", [r.status, d.status]);
  }
  for (const role of ["alice", "rafa", "developer"]) {
    r = await create(w, flow, { email: role + "@apex.test", role: role, client_id: null, auth_method: "google", auth_time: nowSeconds() - 5 });
    ok(r.status === 403, "the admin role " + role + " cannot approve: 403", r.status);
  }
  ok(requests(w).length === 1 && requests(w)[0].decided_at === null, "nothing was written by any of them");
}
{
  // The owner checks of I2 before any write.
  const blocked = [
    ["whose business has a client_access_off row", (w) => w.d.raw.prepare("INSERT INTO client_access_off (client_id, off_at, off_by, source) VALUES ('biz_1', '2026-12-07T10:00:00.000Z', 'staff', 'staff')").run()],
    ["whose clients row is archived", (w) => w.d.raw.prepare("UPDATE clients SET archived = 1 WHERE id = 'biz_1'").run()],
    ["whose login has a client_login_off row", (w) => w.d.raw.prepare("INSERT INTO client_login_off (username, client_id, off_at, off_by) VALUES ('owner1', 'biz_1', '2026-12-07T10:00:00.000Z', 'staff')").run()],
    ["whose person rows are all disabled", (w) => w.d.raw.prepare("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES ('p1', 'biz_1', 'client', 'Pat', '+18135550100', 'owner1', 'disabled')").run()],
    ["whose login row is a salesperson's", (w) => w.d.raw.prepare("UPDATE client_logins SET seller_name = 'Pat' WHERE username = 'owner1'").run()]
  ];
  for (const [label, breakIt] of blocked) {
    const w = world();
    const flow = await startFlow(w);
    const first = await create(w, flow, w.A.token);
    breakIt(w);
    const before = w.d.writes().length;
    const flow2 = await startFlow(w);
    const r = await create(w, flow2, w.A.token);
    const d = await decide(w, flow.id, true, w.A.token);
    ok(first.status === 200 && r.status >= 400 && r.status < 500 && d.status >= 400 && d.status < 500, "an owner " + label + " cannot create or decide a request (" + r.status + ", " + d.status + ")", [first.status, r.status, d.status]);
    ok(w.d.writes().length === before && requests(w).length === 1 && requests(w)[0].decided_at === null, "an owner " + label + ": no row is written", w.d.writes().slice(before));
  }
  const w = world();
  w.d.raw.prepare("INSERT INTO login_legacy_cutover (client_id, disabled_at) VALUES ('biz_1', '2026-12-07T10:00:00.000Z')").run();
  const r = await create(w, await startFlow(w), w.A.google());
  ok(r.status === 403 && requests(w).length === 0, "a Google owner of a business with a legacy cutover row cannot create a request", r.status);
  const w2 = world();
  w2.d.raw.prepare("UPDATE users SET role = 'developer' WHERE email = 'owner1@example.test'").run();
  const r2 = await create(w2, await startFlow(w2), w2.A.google());
  ok(r2.status === 403 && requests(w2).length === 0, "a Google session whose users row is not the owner's cannot create a request", r2.status);
  const w3 = world();
  w3.d.raw.prepare("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES ('p1', 'biz_1', 'client', 'Pat', '+18135550100', 'owner1', 'disabled')").run();
  w3.d.raw.prepare("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES ('p2', 'biz_1', 'client', 'Pat', '+18135550101', 'owner1', 'active')").run();
  const r3 = await create(w3, await startFlow(w3), w3.A.token);
  ok(r3.status === 200, "an owner with one disabled and one active person row passes", r3.status);
}
{
  // Run 3 (F4) changed this rule: 5 DIFFERENT blobs a day, and a repeat of a blob counts nothing.
  const w = world();
  // Build A (2026-12-29, part 3) changed this rule on purpose. Old: 5 per business. New: 5 per person, under 20 per business. Everything below is one person, so it reads the same.
  ok(w.W.MCP_LIMITS.requestsPerPersonPerDay === 5 && w.W.MCP_LIMITS.requestsPerBusinessPerDay === 20, "the limit is 5 requests to connect per person per day, and 20 per business", [w.W.MCP_LIMITS.requestsPerPersonPerDay, w.W.MCP_LIMITS.requestsPerBusinessPerDay]);
  const first = await startFlow(w);
  const answers = [];
  for (let i = 0; i < 10; i++) { answers.push(await create(w, first, w.A.token)); }
  const counted = () => (w.ns.rows("mcpb:biz_1").filter((x) => x.kind === "mcp_requests:" + today())[0] || { n: 0 }).n;
  ok(answers.every((r) => r.status === 200 && r.text === answers[0].text) && requests(w).length === 1, "the same blob sent 10 times in one day: every answer is the same row", answers.map((r) => r.status));
  ok(counted() === 1, "and it counts once", counted());
  for (let i = 0; i < 4; i++) { const r = await create(w, await startFlow(w), w.A.token); if (r.status !== 200) { ok(false, "different blob " + (i + 2) + " of the day passes", r); } }
  ok(requests(w).length === 5 && counted() === 5, "five different blobs of one day pass", [requests(w).length, counted()]);
  const before = w.d.statements.length;
  const r = await create(w, await startFlow(w), w.A.token);
  ok(isBusy(r) && requests(w).length === 5 && connectorStatements({ d: { statements: w.d.statements.slice(before) } }).length === 0, "the 6th DIFFERENT blob of one day answers BUSY and writes no row", r);
  const repeat = await create(w, first, w.A.token);
  ok(repeat.status === 200 && repeat.text === answers[0].text && counted() === 5, "the first blob still answers its row after the limit (a repeat is never counted)", repeat.status);
  const other = await create(w, await startFlow(w), w.B.token);
  ok(other.status === 200, "another business still creates its request", other.status);
  // The seen row lasts as long as the request: after it, the day's count is what refuses.
  const seen = w.ns.stateRows("mcpb:biz_1").filter((x) => /^mcp_req_seen:/.test(x.name));
  ok(seen.length === 5 && seen.every((x) => x.at === clock.now + 600000), "the object keeps one seen row per blob id, until the request expires", seen.length);
  // The object method itself.
  const o = w.ns.direct("mcpb:biz_9");
  const day = today();
  ok(JSON.stringify(await o.mcpCountRequest(day, "blob-a", 2, 600, clock.now)) === '{"ok":true}' && JSON.stringify(await o.mcpCountRequest(day, "blob-a", 2, 600, clock.now)) === '{"ok":true,"repeat":true}', "mcpCountRequest: a new blob id is counted, the same id again is a repeat");
  await o.mcpCountRequest(day, "blob-b", 2, 600, clock.now);
  const third = await o.mcpCountRequest(day, "blob-c", 2, 600, clock.now), fourth = await o.mcpCountRequest(day, "blob-d", 2, 600, clock.now);
  ok(third.ok === false && third.why === "limit" && third.limit === "requests" && third.alert === true && fourth.ok === false && fourth.alert === false, "mcpCountRequest: over the limit refuses, and alert is true the first time only", [third, fourth]);
  ok((await o.mcpCountRequest(day, "blob-a", 2, 600, clock.now + 601000)).ok === false, "a seen row past its expiry is no repeat any more");
  for (const a of [[day, "", 2, 600, clock.now], ["2026-1-1", "x", 2, 600, clock.now], [day, "x", 0, 600, clock.now], [day, "x", 2, 0, clock.now], [day, "x", 2, 600, "now"]]) {
    const bad = await o.mcpCountRequest(...a);
    ok(bad.ok === false && bad.why === "bad", "mcpCountRequest refuses a bad input: " + JSON.stringify(a.slice(0, 4)), bad);
  }
}

// ======================================================================
// 3. The decision
// ======================================================================
{
  const w = world();
  const flow = await startFlow(w);
  await create(w, flow, w.A.token);
  let r = await decide(w, flow.id, true, w.B.token);
  ok(isExpired(r) && requests(w)[0].decided_at === null, "a decision by another business's owner changes no row", r);
  for (const bad of [{}, { allow: "yes" }, { allow: 1 }, { allow: true, extra: 1 }, [true], "allow"]) {
    r = await w.send({ origin: API, path: "/api/claude/requests/" + flow.id + "/decision", body: bad, token: w.A.token });
    ok(r.status === 400 && requests(w)[0].decided_at === null, "a decision body of " + JSON.stringify(bad) + " is refused: 400", r.status);
  }
  const callsBefore = w.ns.calls.length;
  r = await decide(w, flow.id, true, w.A.token);
  const row = requests(w)[0];
  ok(r.status === 200 && r.json && Object.keys(r.json).join() === "complete", "Allow answers only { complete }", r.json);
  const u = new URL(r.json.complete);
  ok(u.origin === ORIGIN && u.pathname === "/oauth/complete" && u.searchParams.get("req") === flow.id && /^apxai_/.test(u.searchParams.get("t")), "complete is ORIGIN/oauth/complete with the request id and the ticket");
  const ticket = u.searchParams.get("t");
  const v = await mod.mcpVerify(ticket, [KEY], "t", nowSeconds());
  ok(v.ok === true && v.businessId === "biz_1" && v.connectionId === flow.id && v.generation === 0 && v.expiry === nowSeconds() + 600, "the ticket is kind t, for the business, with the request id, generation 0, 600 seconds", v);
  ok(row.decision === "allow" && row.decided_at === new Date(clock.now).toISOString() && row.approved_at === row.decided_at && row.ticket_hash === sha256(ticket) && row.approver_kind === "login" && row.approver_key === "owner1" && row.approver_role === "client" && row.approver_person_id === "",
    "the row holds the decision, the approver (login, the username, role client) and only the hash of the ticket", row);
  // Run 3 (G4, G5): Allow also stores the count of active people, and the rows of the request are added.
  ok(JSON.stringify(w.ns.calls.slice(callsBefore).map((c) => c.method + " " + c.args[0])) === JSON.stringify(["mcpCount mcp_owner:" + today(), "mcpCount mcp_calls", "mcpSetPeople 0", "mcpAddRows " + today(), "mcpAddRowsGlobal biz_1"]),
    "the decision takes the owner count and the global count, not the request count; Allow stores the people count; then the rows are added", w.ns.calls.slice(callsBefore).map((c) => c.method + " " + c.args[0]));
  ok(connections(w).length === 0 && aiUsers(w).length === 0, "Allow creates no connection and no code: no connection row exists before complete succeeds");
  r = await decide(w, flow.id, true, w.A.token);
  ok(isExpired(r) && requests(w)[0].ticket_hash === sha256(ticket), "a decision sent twice changes one row: the second is refused and the ticket hash stays", r);
  r = await decide(w, flow.id, false, w.A.token);
  ok(isExpired(r) && requests(w)[0].decision === "allow", "a Deny after an Allow changes nothing");
  r = await decide(w, "A".repeat(43), true, w.A.token);
  ok(isExpired(r), "a decision for a request that does not exist: expired", r.status);
}
{
  const w = world();
  const flow = await startFlow(w, { state: "st/ate&1" });
  await create(w, flow, w.A.google());
  w.d.raw.prepare("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES ('person-9', 'biz_1', 'client', 'Pat', '+18135550100', 'owner1', 'active')").run();
  const flow2 = await startFlow(w);
  await create(w, flow2, w.A.google());
  let r = await decide(w, flow2.id, true, w.A.google());
  const row = requests(w).filter((x) => x.id === flow2.id)[0];
  ok(r.status === 200 && row.approver_kind === "google" && row.approver_key === "owner1@example.test" && row.approver_person_id === "person-9", "a Google approval stores kind google, the email and the owner person's id", row);
  r = await decide(w, flow.id, false, w.A.google());
  const loc = r.json && r.json.redirect ? new URL(r.json.redirect) : null;
  ok(r.status === 200 && Object.keys(r.json).join() === "redirect" && loc && r.json.redirect.indexOf(REDIRECT + "?") === 0 && loc.searchParams.get("error") === "access_denied" && loc.searchParams.get("iss") === ORIGIN && loc.searchParams.get("state") === "st/ate&1",
    "Deny answers { redirect } to the constant with access_denied, iss and the state", r.json);
  const denied = requests(w).filter((x) => x.id === flow.id)[0];
  ok(denied.decision === "deny" && denied.ticket_hash === null && denied.approver_key === null, "a denied row holds no ticket and no approver");
  clock.now += 601000;
  const flow3 = await startFlow(w);
  clock.now -= 601000;
  const w2 = world();
  const f = await startFlow(w2);
  await create(w2, f, w2.A.token);
  clock.now += 601000;
  r = await decide(w2, f.id, true, session(w2.d, "biz_1", "owner1", 5));
  ok(isExpired(r) && requests(w2)[0].decided_at === null, "a decision after the request expired changes nothing", r);
  clock.now -= 601000;
  ok(flow3.id.length === 43, "(the clock is back)");
}

// ======================================================================
// 4. The ticket AND the cookie
// ======================================================================
// Run 3 (F4) changed the rule these cases lean on: a business creates 5
// requests to connect a day. The cases below need more than 5 in one world,
// so the day's request count of the object is put back to zero first.
function newRequestDay(w) {
  w.ns.names().filter((n) => /^mcpb:/.test(n)).forEach((n) => { if (w.ns.rows(n).length) { w.ns.state(n).db.exec("DELETE FROM mcp_counts WHERE kind LIKE 'mcp_requests:%' OR kind LIKE 'mcp_reqp:%'"); } }); // Build A: the count of a person (mcp_reqp:) is put back to zero with the count of the business
}
async function approved(w, who) {
  newRequestDay(w);
  const flow = await startFlow(w);
  const a = await approve(w, flow, who || w.A.token);
  if (!a.complete) { throw new Error("approval failed: " + JSON.stringify([a.made && a.made.status, a.decided && a.decided.status])); }
  return { flow: flow, complete: a.complete, ticket: a.ticket };
}
const complete = (w, path, cookie) => w.send({ method: "GET", path: path, cookie: cookie });
{
  const w = world();
  const untouchedAfter = async (label, fn) => {
    const a = await approved(w);
    const calls = w.ns.calls.length, st = w.d.statements.length;
    const r = await fn(a);
    ok(isBrowserPage(r) && r.cookies.length === 0, label + ": the local error page", { status: r.status, text: r.text.slice(0, 60) });
    ok(connections(w).length === 0, label + ": no connection row");
    return { r: r, calls: w.ns.calls.length - calls, statements: w.d.statements.length - st, a: a };
  };
  let x = await untouchedAfter("the right cookie with no ticket", (a) => complete(w, "/oauth/complete?req=" + a.flow.id, a.flow.cookie));
  ok(x.calls === 0 && x.statements === 0, "the right cookie with no ticket: nothing touched", x);
  x = await untouchedAfter("the right cookie with a wrong ticket", (a) => complete(w, "/oauth/complete?req=" + a.flow.id + "&t=" + a.ticket.slice(0, -2) + (a.ticket.slice(-2, -1) === "A" ? "B" : "A") + a.ticket.slice(-1), a.flow.cookie));
  ok(x.calls === 0 && x.statements === 0, "the right cookie with a wrong ticket: nothing touched", x);
  x = await untouchedAfter("the right cookie with an access token as the ticket", async (a) => complete(w, "/oauth/complete?req=" + a.flow.id + "&t=" + await credential({ connectionId: a.flow.id }), a.flow.cookie));
  ok(x.calls === 0 && x.statements === 0, "a credential of another kind is no ticket: nothing touched", x);
  x = await untouchedAfter("the right ticket with no cookie", (a) => complete(w, a.complete, undefined));
  ok(x.calls === 0 && x.statements === 0, "the right ticket with no cookie: nothing touched", x);
  x = await untouchedAfter("the right ticket with a cookie of another name", (a) => complete(w, a.complete, "other=" + a.flow.cookie.split("=")[1]));
  ok(x.calls === 0 && x.statements === 0, "a cookie of another name is no cookie: nothing touched", x);
  const other = await approved(w);
  x = await untouchedAfter("the right ticket with another browser's cookie", (a) => complete(w, a.complete, other.flow.cookie));
  ok(x.statements > 0, "(the batch ran and its guard refused)");
  let r = await complete(w, x.a.complete, x.a.flow.cookie);
  ok(isBrowserPage(r) && connections(w).length === 0, "and that ticket is spent: the right cookie afterwards fails too", r.status);
  x = await untouchedAfter("a ticket for another request", (a) => complete(w, "/oauth/complete?req=" + a.flow.id + "&t=" + other.ticket, a.flow.cookie));
  ok(x.calls === 0 && x.statements === 0, "a ticket for another request: nothing touched", x);
  x = await untouchedAfter("another request's id with its own ticket and this browser's cookie", (a) => complete(w, other.complete, a.flow.cookie));
  ok(connections(w).length === 0, "cookie and ticket of two different requests never succeed");
  const lateOne = await approved(w);
  clock.now += 601000;
  r = await complete(w, lateOne.complete, lateOne.flow.cookie);
  ok(isBrowserPage(r) && connections(w).length === 0, "the right cookie and ticket after 601 seconds: the ticket expired", r.status);
  clock.now -= 601000;
}
{
  const w = world();
  const a = await approved(w);
  ok(connections(w).length === 0 && aiUsers(w).length === 0, "no connection row exists before complete succeeds");
  const callsBefore = w.ns.calls.length;
  const r = await complete(w, a.complete, a.flow.cookie);
  const loc = r.headers.get("Location") || "";
  const u = loc ? new URL(loc) : null;
  ok(r.status === 302 && loc.indexOf(REDIRECT + "?") === 0 && u.searchParams.get("iss") === ORIGIN && u.searchParams.get("state") === "state-1" && [...u.searchParams.keys()].sort().join() === "code,iss,state", "only cookie AND ticket together succeed: 302 to the constant with code, iss and the state", loc.slice(0, 90));
  const code = u.searchParams.get("code");
  const v = await mod.mcpVerify(code, [KEY], "c", nowSeconds());
  ok(v.ok === true && v.businessId === "biz_1" && v.connectionId === a.flow.id && v.generation === 0 && v.expiry === nowSeconds() + 90, "the code is kind c, for the connection, generation 0, 90 seconds", v);
  ok(r.cookies.length === 1 && /^__Host-apex_claude_req=; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=0$/.test(r.cookies[0]), "the cookie is cleared", r.cookies);
  const c = connections(w), users = aiUsers(w);
  ok(c.length === 1 && c[0].id === a.flow.id && c[0].ai_user_id === a.flow.id && c[0].client_id === "biz_1" && c[0].approver_kind === "login" && c[0].approver_key === "owner1" && c[0].approver_role === "client" && c[0].client_identity === a.flow.blob.client_id &&
    c[0].redirect_uri === REDIRECT && c[0].resource === ORIGIN + "/mcp" && c[0].code_challenge === a.flow.blob.code_challenge && c[0].token_gen === 0 && c[0].exchanged_at === null && c[0].revoked_at === null && c[0].approved_at === requests(w)[0].approved_at,
    "the connection row: its id is the request id, the approver, the app, the challenge, generation 0, not exchanged", c[0]);
  ok(users.length === 1 && users[0].id === a.flow.id && users[0].client_id === "biz_1" && users[0].status === "pending" && ["leads_on", "calendar_on", "projects_on", "estimates_on", "prices_on", "finances_on"].every((k) => users[0][k] === 0), "one ai_users row, pending, every switch 0", users[0]);
  ok(requests(w)[0].used_at === new Date(clock.now).toISOString(), "the request is marked used");
  const names = w.ns.calls.slice(callsBefore).map((x) => x.name + " " + x.method + " " + String(x.args[0]).split(":")[0]);
  // Run 3 (G5): the business count is mcpCall (day, minute, generation, time), and the rows are added afterwards.
  ok(JSON.stringify(names) === JSON.stringify(["mcpb:biz_1 mcpCall " + today(), "mcpg:" + today() + " mcpCount mcp_calls", "mcpb:biz_1 mcpUseOnce ticket", "mcpb:biz_1 mcpAddRows " + today(), "mcpg:" + today() + " mcpAddRowsGlobal biz_1"]) && w.ns.calls[callsBefore].args[2] === undefined, "complete: the business count without a generation, the global count, then the ticket is used once; then the rows are added", names);
  ok(w.d.batches.length === 1 && w.d.batches[0] === 5, "the database work of complete is ONE batch of five statements", w.d.batches);
  ok(Object.keys(w.ns.gens("mcpb:biz_1")).length === 0, "complete does not touch the generation of the business object");
  ok(w.ns.stateRows("mcpb:biz_1").every((x) => x.name.indexOf("apxai_") === -1 && String(x.v).indexOf("apxai_") === -1), "the object holds the hash of the ticket, never the ticket");
  const before = JSON.stringify([connections(w), aiUsers(w), requests(w)]);
  const again = await complete(w, a.complete, a.flow.cookie);
  ok(isBrowserPage(again) && JSON.stringify([connections(w), aiUsers(w), requests(w)]) === before, "complete called twice changes nothing the second time (a ticket used twice fails)", again.status);
  ok(w.d.foreignWrites().length === 0, "no INSERT, UPDATE or DELETE on a table that does not start with ai_", w.d.foreignWrites());
  ok(w.outbound === 0, "no outbound request was made");
}
{
  // A second complete revokes the earlier UNEXCHANGED connection; an exchanged one keeps working.
  const w = world();
  plant(w.d, { conn: "live_conn", user: "live_user", gen: 4 });
  await w.ns.direct("mcpb:biz_1").mcpSetGen(4);
  const live = await credential({ connectionId: "live_conn", generation: 4 });
  const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
  ok((await w.send({ body: PING, token: live })).status === 200, "(the older exchanged connection works)");
  const first = await connectToCode(w, w.A.token);
  ok(typeof first.code === "string" && connections(w).length === 2, "a first approval is completed and not redeemed");
  ok((await w.send({ body: PING, token: live })).status === 200, "an unredeemed approval leaves the older EXCHANGED connection working");
  const second = await connectToCode(w, w.A.token);
  const rows = connections(w);
  const one = rows.filter((c) => c.id === first.connectionId)[0], two = rows.filter((c) => c.id === second.connectionId)[0], old = rows.filter((c) => c.id === "live_conn")[0];
  ok(typeof second.code === "string" && one.revoked_at !== null && one.revoked_reason === "replaced" && two.revoked_at === null, "a second complete revokes the earlier unexchanged connection", one);
  ok(aiUsers(w).filter((u) => u.id === first.connectionId)[0].status === "ended" && aiUsers(w).filter((u) => u.id === second.connectionId)[0].status === "pending", "and ends its ai_users row");
  ok(rows.filter((c) => c.exchanged_at === null && c.revoked_at === null).length === 1, "so the business has at most one unexchanged connection");
  ok(old.revoked_at === null && aiUsers(w).filter((u) => u.id === "live_user")[0].status === "active", "the exchanged connection and its row are untouched");
  ok(JSON.stringify(w.ns.gens("mcpb:biz_1")) === JSON.stringify({ mcp_gen: 4 }), "the object's generation does not move");
  ok((await w.send({ body: PING, token: live })).status === 200, "and the live connection still works");
  const otherBiz = await connectToCode(w, w.B.token);
  ok(typeof otherBiz.code === "string" && connections(w).filter((c) => c.id === second.connectionId)[0].revoked_at === null, "a complete of another business revokes nothing here");
}
{
  // A request the owner denied, or never decided, cannot be completed.
  const w = world();
  const flow = await startFlow(w);
  await create(w, flow, w.A.token);
  const forged = await mod.mcpSign({ kind: "t", expiry: nowSeconds() + 600, businessId: "biz_1", connectionId: flow.id, generation: 0 }, KEY);
  let r = await complete(w, "/oauth/complete?req=" + flow.id + "&t=" + forged, flow.cookie);
  ok(isBrowserPage(r) && connections(w).length === 0, "a rightly signed ticket whose hash is not the stored one cannot complete an undecided request", r.status);
  await decide(w, flow.id, false, w.A.token);
  const forged2 = await mod.mcpSign({ kind: "t", expiry: nowSeconds() + 600, businessId: "biz_1", connectionId: flow.id, generation: 0 }, KEY);
  r = await complete(w, "/oauth/complete?req=" + flow.id + "&t=" + forged2, flow.cookie);
  ok(isBrowserPage(r) && connections(w).length === 0, "a denied request cannot be completed");
}
{
  // The limits of complete, and failures.
  const w = world();
  const a = await approved(w);
  w.ns.state("mcpb:biz_1").db.prepare("INSERT INTO mcp_counts (kind, n) VALUES (?, 300) ON CONFLICT(kind) DO UPDATE SET n = 300").run("mcp_calls:" + today());
  let r = await complete(w, a.complete, a.flow.cookie);
  ok(r.status === 429 && r.text.indexOf("Too busy right now. Try again in a few minutes.") !== -1 && r.text.indexOf("Muito movimento agora. Tente de novo em alguns minutos.") !== -1 && connections(w).length === 0, "complete over the business limit: the busy page (429)", r.status);
  const w2 = world({ budget: { brokenMethods: ["mcpUseOnce"] } });
  const a2 = await approved(w2);
  r = await complete(w2, a2.complete, a2.flow.cookie);
  ok(r.status === 429 && r.text.indexOf("Too busy right now.") !== -1 && connections(w2).length === 0 && requests(w2)[0].used_at === null, "when the single use check throws: the busy page, and nothing is written", r.status);
  const w3 = world();
  const a3 = await approved(w3);
  w3.d.throwsOn = /INSERT INTO ai_connections/;
  r = await complete(w3, a3.complete, a3.flow.cookie);
  ok(r.status === 429 && connections(w3).length === 0 && aiUsers(w3).length === 0 && requests(w3)[0].used_at === null, "when one statement of the batch throws: the busy page, and the whole batch is undone", { status: r.status, users: aiUsers(w3).length });
}

// ---- the log
ok(allLogs.length > 0 && allLogs.every((l) => /^(mcp_[a-z_]+ [A-Za-z]*|mcp_rows \d+ \d+ \d+)$/.test(l)), "every log line is a fixed word with an error name, or the mcp_rows line", allLogs.filter((l) => !/^(mcp_[a-z_]+ [A-Za-z]*|mcp_rows \d+ \d+ \d+)$/.test(l)).slice(0, 5));
ok(allLogs.every((l) => l.indexOf("apxai_") === -1 && l.indexOf(KEY) === -1), "the ticket appears in no log line, and neither does the key");

T.done();
