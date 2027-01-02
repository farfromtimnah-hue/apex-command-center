// T14. Apex connector for Claude: the urgent alerts (H1 to H4, the alert of
// F1, the alert of F3c). Nothing sits silently, and nothing is sent twice.
// Every alert goes through the app's own alert path (notifyNicoleTelegram): a
// Telegram message and a support_tickets row. The fetch is a FAKE and the
// Telegram settings are test values: nothing leaves this machine.
//
//   node scripts/test-connector-alerts.mjs
import { ORIGIN, KEY, API, mod, clock, today, makeWorld, makeNamespace, plantBusiness, connectToCode, credential, CLIENT_ID, REDIRECT, VERIFIER, OBJECT_LIMITS, connectorBlock, stripComments, makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const S = mod.MCP_STATEMENTS;
const START = clock.now;
const BIZ = (id) => "mcpb:" + id;
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const isBusy = (r) => r.status === 429 && r.text === '{"error":"busy","message":"Apex is paused for your business for now. Try again in about ten minutes, or tomorrow."}';
const UNAVAILABLE_BYTES = (r) => r.status === 429 && r.text === '{"error":"unavailable","message":"Apex could not reach its data right now. Wait a minute and try again."}' && r.headers.get("Retry-After") === "60" && r.headers.get("Content-Type") === "application/json" && r.headers.get("Cache-Control") === "no-store";
const form = (o) => Object.keys(o).map((k) => k + "=" + encodeURIComponent(o[k])).join("&");
const hourNow = () => new Date(clock.now).toISOString().slice(0, 13);
const allTexts = [];   // every alert text this file saw leave
const allUrls = [];    // every outbound address
const allTickets = []; // every support_tickets insert seen

// A world whose alert path can "send": test values and a fake fetch.
function world(o) {
  const w = makeWorld(o || {});
  w.env.TELEGRAM_BOT_TOKEN = "test-bot-token";
  w.env.TELEGRAM_ALERT_CHAT_ID = "test-chat";
  w.sent = [];
  w.bodies = [];
  w.fetch = async function (url, init) {
    const u = String(url);
    allUrls.push(u);
    const body = String((init && init.body) || "");
    w.bodies.push(body);
    if (u.indexOf("https://api.telegram.org/") === 0) { const text = new URLSearchParams(body).get("text"); w.sent.push(text); allTexts.push(text); }
    return new Response("{}", { status: 200 });
  };
  const send = w.send;
  w.send = async function (x) { const r = await send(x); w.last = w.logs.slice(); w.logs.length = 0; return r; };
  // A direct call of a Worker function, with the fake fetch in place and the console quiet.
  w.direct = async function (fn) {
    const realFetch = globalThis.fetch, realLog = console.log, realErr = console.error;
    globalThis.fetch = w.fetch; console.log = function () { return undefined; }; console.error = function () { return undefined; };
    try { return await fn(); } finally { globalThis.fetch = realFetch; console.log = realLog; console.error = realErr; }
  };
  w.tickets = function () { return w.d.statements.filter((q) => /support_tickets/.test(q) && /^\s*INSERT/i.test(q)); };
  if (!(o && o.noBusiness)) {
    w.A = plantBusiness(w.d);
    w.B = plantBusiness(w.d, { biz: "biz_2", name: "Second Co", username: "owner2", email: "owner2@example.test" });
  }
  worlds.push(w);
  return w;
}
const worlds = [];
async function connect(w, who) {
  const c = await connectToCode(w, who || w.A.token);
  const r = await w.send({ path: "/oauth/token", body: form({ grant_type: "authorization_code", client_id: CLIENT_ID, redirect_uri: REDIRECT, code: c.code, code_verifier: VERIFIER }), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  if (r.status !== 200) { throw new Error("connect: the exchange failed (" + r.status + " " + r.text + ")"); }
  return { id: c.connectionId, tokens: r.json };
}
const fill = (w, biz, kind, n) => w.ns.state(BIZ(biz)).db.prepare("INSERT INTO mcp_counts (kind, n) VALUES (?, ?) ON CONFLICT(kind) DO UPDATE SET n = excluded.n").run(kind, n);

// ======================================================================
// 1. H1: a business over its daily calls.
// ======================================================================
{
  const w = world();
  const a = await connect(w), b = await connect(w, w.B.token);
  fill(w, "biz_1", "mcp_calls:" + today(), 250);
  const ticketsBefore = w.tickets().length;
  const secret = { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "get_lead", arguments: { id: "lead-secret-123" } } };
  const r = await w.send({ body: secret, token: a.tokens.access_token });
  ok(isBusy(r), "a business over its daily calls is refused with the BUSY bytes", [r.status, r.text]);
  ok(w.sent.length === 1 && w.sent[0] === "Apex Claude connector: business biz_1 reached its daily calls limit for " + today() + ". Only this business is refused until the limit resets.", "it sends ONE Telegram message with the fixed text", w.sent);
  ok(w.tickets().length === ticketsBefore + 1 && w.d.alerts().length === 1 && w.d.alerts()[0] === w.sent[0], "and ONE support_tickets insert, through notifyNicoleTelegram, with the same text", w.tickets().length - ticketsBefore);
  ok(w.sent[0].indexOf("biz_1") !== -1 && w.sent[0].indexOf("biz_2") === -1, "the alert holds the business id and no other business's id");
  const everything = w.bodies.join("\n") + "\n" + JSON.stringify(w.d.all("SELECT * FROM support_tickets"));
  ok(everything.indexOf("apxai_") === -1 && everything.indexOf(a.tokens.access_token) === -1 && everything.indexOf("lead-secret-123") === -1 && everything.indexOf("get_lead") === -1 && everything.indexOf("jsonrpc") === -1 && everything.indexOf(KEY) === -1,
    "no credential, no key and nothing of the request body is in the message or in the ticket");
  const other = await w.send({ body: PING, token: b.tokens.access_token });
  ok(other.status === 200 && w.sent.length === 1, "a second business is not refused and not named", other.status);
  for (let i = 0; i < 30; i++) { w.W.MCP_REFUSED.clear(); await w.send({ body: PING, token: a.tokens.access_token }); }
  ok(w.sent.length === 1 && w.tickets().length === ticketsBefore + 1, "30 more refusals of the same day send nothing more", w.sent.length);
}

// ======================================================================
// 2. H2: the account alert at two thirds.
// ======================================================================
const tally = (read, written) => ({ statements: 1, rowsRead: read, rowsWritten: written || 0 });
{
  // Build A (2026-12-29, part 5) changed this rule on purpose. Old: "as built both account budgets are 0" (the alarm was off).
  // New: as built the alarm is ON, 50,000 rows read and 20,000 rows written a day. A budget of 0 still means off, and that is still tested here.
  ok(OBJECT_LIMITS.accountRowsReadBudget === 50000 && OBJECT_LIMITS.accountRowsWrittenBudget === 20000, "as built the account budgets are 50,000 rows read and 20,000 rows written");
  OBJECT_LIMITS.accountRowsReadBudget = 0;
  OBJECT_LIMITS.accountRowsWrittenBudget = 0;
  const w = world();
  for (let i = 0; i < 6; i++) { await w.direct(() => w.W.mcpAddRows(w.env, null, "biz_" + i, tally(900000, 900000))); }
  ok(w.sent.length === 0 && w.d.alerts().length === 0, "with both budgets 0 the account alert does not fire, whatever the rows", w.sent);
  const o = makeNamespace().direct("mcpg:" + today());
  const r = await o.mcpAddRowsGlobal("biz_1", 5000000, 5000000, clock.now);
  ok(r.ok === true && r.alert === null, "the object answers { alert: null }", r);
}
try {
  OBJECT_LIMITS.accountRowsReadBudget = 3000;
  {
    // Six equal businesses: SPREAD OUT.
    const w = world();
    const ids = ["biz_a", "biz_b", "biz_c", "biz_d", "biz_e", "biz_f"];
    for (let i = 0; i < 5; i++) { await w.direct(() => w.W.mcpAddRows(w.env, null, ids[i], tally(333))); }
    ok(w.sent.length === 0, "at 1,665 rows read of a budget of 3,000 nothing is sent", w.sent);
    await w.direct(() => w.W.mcpAddRows(w.env, null, ids[5], tally(334)));
    ok(w.sent.length === 0, "at 1,999 rows read nothing is sent", w.sent);
    await w.direct(() => w.W.mcpAddRows(w.env, null, ids[5], tally(1)));
    ok(w.sent.length === 1, "it fires when the day reaches 2,000 rows read", w.sent);
    const text = w.sent[0] || "";
    ok(text === "Apex Claude connector: today's connector rows read reached two thirds of the daily budget (2000 of 3000, UTC day " + today() + "). Top five businesses: biz_f 17%, biz_a 17%, biz_b 17%, biz_c 17%, biz_d 17%. Verdict: SPREAD OUT. Normal growth, consider raising the Cloudflare plan.",
      "the text is the fixed one: the total, the budget, the day, five businesses with their shares, and SPREAD OUT for six equal businesses", text);
    ok((text.match(/biz_[a-f] \d+%/g) || []).length === 5, "it names at most five businesses, each with its share");
    for (let i = 0; i < 6; i++) { await w.direct(() => w.W.mcpAddRows(w.env, null, ids[i], tally(400))); }
    ok(w.sent.length === 1, "it fires once a day: more rows the same day send nothing", w.sent.length);
    ok(w.d.all("SELECT kind FROM ai_alert_marks").length === 0, "the account alert is held by the global object, not by an hourly mark");
    // The answer of the object itself.
    const o = makeNamespace().direct("mcpg:" + today());
    await o.mcpAddRowsGlobal("biz_x", 1500, 0, clock.now);
    const hit = await o.mcpAddRowsGlobal("biz_y", 500, 7, clock.now);
    ok(JSON.stringify(hit.alert) === JSON.stringify({ measure: "read", total: 2000, budget: 3000, top: [{ id: "biz_x", rows: 1500, share: 75 }, { id: "biz_y", rows: 500, share: 25 }] }), "the object answers the measure, the total, the budget and the top businesses with rows and a whole percent", hit.alert);
    ok((await o.mcpAddRowsGlobal("biz_y", 500, 0, clock.now)).alert === null, "and null afterwards");
  }
  {
    // Two businesses hold 60 percent: CONCENTRATED.
    const w = world();
    await w.direct(() => w.W.mcpAddRows(w.env, null, "biz_big", tally(700)));
    await w.direct(() => w.W.mcpAddRows(w.env, null, "biz_mid", tally(500)));
    for (const id of ["biz_s1", "biz_s2", "biz_s3", "biz_s4", "biz_s5", "biz_s6", "biz_s7"]) { await w.direct(() => w.W.mcpAddRows(w.env, null, id, tally(100))); }
    ok(w.sent.length === 0, "(1,900 rows: nothing yet)", w.sent);
    await w.direct(() => w.W.mcpAddRows(w.env, null, "biz_s8", tally(100)));
    const text = w.sent[0] || "";
    ok(w.sent.length === 1 && text === "Apex Claude connector: today's connector rows read reached two thirds of the daily budget (2000 of 3000, UTC day " + today() + "). Top five businesses: biz_big 35%, biz_mid 25%, biz_s1 5%, biz_s2 5%, biz_s3 5%. Verdict: CONCENTRATED. Look at those accounts first.",
      "when two businesses hold 60 percent the verdict is CONCENTRATED, and only five of the ten businesses are named", text);
  }
  {
    // Exactly half in the top two is CONCENTRATED; just under half is SPREAD OUT.
    const w = world();
    for (const [id, n] of [["biz_1", 500], ["biz_2", 500], ["biz_3", 400], ["biz_4", 300], ["biz_5", 300]]) { await w.direct(() => w.W.mcpAddRows(w.env, null, id, tally(n))); }
    ok(w.sent.length === 1 && / Verdict: CONCENTRATED\. Look at those accounts first\.$/.test(w.sent[0]), "the top two holding exactly half is CONCENTRATED", w.sent);
    const w2 = world();
    for (const [id, n] of [["biz_1", 500], ["biz_2", 499], ["biz_3", 401], ["biz_4", 300], ["biz_5", 300]]) { await w2.direct(() => w2.W.mcpAddRows(w2.env, null, id, tally(n))); }
    ok(w2.sent.length === 1 && / Verdict: SPREAD OUT\. Normal growth, consider raising the Cloudflare plan\.$/.test(w2.sent[0]), "the top two holding just under half is SPREAD OUT", w2.sent);
  }
  {
    // The next UTC day is a new global object: it may alert again.
    const w = world();
    await w.direct(() => w.W.mcpAddRows(w.env, null, "biz_1", tally(2500)));
    clock.now = START + 86400000;
    await w.direct(() => w.W.mcpAddRows(w.env, null, "biz_1", tally(100)));
    ok(w.sent.length === 1, "the next UTC day starts from zero", w.sent.length);
    await w.direct(() => w.W.mcpAddRows(w.env, null, "biz_1", tally(1900)));
    ok(w.sent.length === 2, "and alerts once more when that day reaches two thirds", w.sent.length);
    clock.now = START;
  }
} finally {
  OBJECT_LIMITS.accountRowsReadBudget = 0;
}
try {
  // The same for rows written.
  OBJECT_LIMITS.accountRowsWrittenBudget = 300;
  const w = world();
  await w.direct(() => w.W.mcpAddRows(w.env, null, "biz_1", tally(50, 199)));
  ok(w.sent.length === 0, "(199 rows written of a budget of 300: nothing)");
  await w.direct(() => w.W.mcpAddRows(w.env, null, "biz_2", tally(50, 1)));
  ok(w.sent.length === 1 && w.sent[0] === "Apex Claude connector: today's connector rows written reached two thirds of the daily budget (200 of 300, UTC day " + today() + "). Top five businesses: biz_1 100%, biz_2 1%. Verdict: CONCENTRATED. Look at those accounts first.",
    "rows written alert the same way against their own budget", w.sent);
} finally {
  OBJECT_LIMITS.accountRowsWrittenBudget = 0;
}

// ======================================================================
// 3. H3: a counter object that is down is not silent, and not loud.
// ======================================================================
const counterText = () => "Apex Claude connector: a counter object failed at UTC hour " + hourNow() + ". Connector requests may be answered unavailable until it works again.";
{
  // With ai_alert_marks present: 100 failing calls in one hour, one alert.
  const w = world({ budget: { broken: true } });
  const tok = await credential();
  let same = 0;
  for (let i = 0; i < 100; i++) { if (UNAVAILABLE_BYTES(await w.send({ body: PING, token: tok }))) { same++; } }
  ok(same === 100, "the counter object throwing on 100 calls: the client gets the Run 2 UNAVAILABLE bytes every time", same);
  ok(w.sent.length === 1 && w.sent[0] === counterText(), "exactly ONE counter_down alert is sent, with the fixed text", w.sent);
  ok(JSON.stringify(w.d.all("SELECT kind, sent_at FROM ai_alert_marks")) === JSON.stringify([{ kind: "counter_down", sent_at: new Date(clock.now).toISOString() }]), "ai_alert_marks holds one row, of that kind, with the time it was sent", w.d.all("SELECT * FROM ai_alert_marks"));
  ok(w.d.statements.filter((q) => q === S.alertMark).length === 1, "the shared mark was asked once: the memory of the running copy held the other 99");
  // Other running copies (their memory is empty): the shared mark holds them.
  for (let i = 0; i < 100; i++) { w.W.MCP_ALERTED.clear(); await w.send({ body: PING, token: tok }); }
  ok(w.sent.length === 1 && w.d.statements.filter((q) => q === S.alertMark).length === 101, "100 more failing calls, each from a copy with an empty memory, send nothing: the shared mark in D1 holds the hour", w.sent.length);
  clock.now = START + 3599000;
  w.W.MCP_ALERTED.clear();
  await w.send({ body: PING, token: await credential() });
  ok(w.sent.length === 1, "one second before the hour is over: still nothing", w.sent.length);
  clock.now = START + 3601000;
  w.W.MCP_ALERTED.clear();
  await w.send({ body: PING, token: await credential() });
  ok(w.sent.length === 2 && w.sent[1] === counterText() && w.d.all("SELECT kind FROM ai_alert_marks").length === 1, "after the hour one more alert goes out, and the table still holds one row", w.sent.length);
  clock.now = START;
}
{
  // With ai_alert_marks missing: one alert per running copy per hour.
  const w = world({ budget: { broken: true } });
  w.d.raw.exec("DROP TABLE ai_alert_marks");
  const tok = await credential();
  let same = 0;
  for (let i = 0; i < 100; i++) { if (UNAVAILABLE_BYTES(await w.send({ body: PING, token: tok }))) { same++; } }
  ok(same === 100 && w.sent.length === 1 && w.sent[0] === counterText(), "with ai_alert_marks missing and the counter throwing: the answers are the same bytes and one alert is sent by this running copy", [same, w.sent.length]);
  w.W.MCP_ALERTED.clear();
  for (let i = 0; i < 50; i++) { await w.send({ body: PING, token: tok }); }
  ok(w.sent.length === 2, "another running copy (an empty memory) sends its own one alert for the hour, and no more", w.sent.length);
  clock.now = START + 3601000;
  await w.send({ body: PING, token: await credential() });
  ok(w.sent.length === 3, "after the hour the same copy alerts once more", w.sent.length);
  clock.now = START;
}
{
  // The mark statement itself throwing: send anyway, held by the memory.
  const w = world({ budget: { broken: true } });
  w.d.throwsOn = { test: (q) => q === S.alertMark };
  const tok = await credential();
  for (let i = 0; i < 20; i++) { await w.send({ body: PING, token: tok }); }
  ok(w.sent.length === 1, "when the D1 mark throws the alert is sent anyway, once per running copy per hour", w.sent.length);
}
{
  // A counter that answers without a reason, and one that fails on an owner's route.
  const ns = makeNamespace();
  const real = ns.get;
  ns.get = function (n) { const f = real(n); f.mcpCall = async function () { return { ok: false }; }; return f; };
  const w = world({ ns: ns });
  const r = await w.send({ body: PING, token: await credential() });
  ok(UNAVAILABLE_BYTES(r) && w.sent.length === 1 && w.sent[0] === counterText(), "a counter that refuses without a reason: UNAVAILABLE and one counter_down alert", [r.status, w.sent]);
  const w2 = world({ budget: { broken: true } });
  const card = await w2.send({ origin: API, method: "GET", path: "/api/clients/biz_1/claude", token: w2.A.token });
  ok(UNAVAILABLE_BYTES(card) && w2.sent.length === 1 && w2.sent[0] === counterText(), "the owner's card with the counter down: UNAVAILABLE and one counter_down alert", [card.status, w2.sent]);
  const save = await w2.send({ origin: API, method: "PUT", path: "/api/clients/biz_1/claude/controls", body: { leads: true }, token: w2.A.token });
  ok(UNAVAILABLE_BYTES(save) && w2.sent.length === 1, "a save with an on in the same hour: UNAVAILABLE and no second alert", [save.status, w2.sent.length]);
  const page = await w2.send({ method: "GET", path: "/oauth/complete?req=" + "r".repeat(43) + "&t=" + (await credential({ kind: "t", connectionId: "r".repeat(43) })), cookie: "__Host-apex_claude_req=" + "c".repeat(43) });
  ok(page.status === 429 && /text\/html/.test(page.headers.get("Content-Type") || "") && w2.sent.length === 1, "/oauth/complete with the counter down answers the busy page (429, no 5xx) and, in the same hour, no second alert", page.status);
}
{
  // What stays silent, as in run 2: a failed D1 read and a missing connector table on /mcp.
  const w = world();
  const a = await connect(w);
  w.d.throwsOn = { test: (q) => q === S.connectionFull };
  const r = await w.send({ body: PING, token: a.tokens.access_token });
  ok(UNAVAILABLE_BYTES(r) && w.sent.length === 0, "a failed D1 read on /mcp answers UNAVAILABLE and sends no alert (as in run 2)", [r.status, w.sent]);
  const w2 = world();
  const b = await connect(w2);
  w2.d.raw.exec("DROP TABLE ai_connections");
  const r2 = await w2.send({ body: PING, token: b.tokens.access_token });
  ok(UNAVAILABLE_BYTES(r2) && w2.sent.length === 0, "a missing connector table on /mcp answers UNAVAILABLE and sends no alert (as in run 2)", [r2.status, w2.sent]);
}

// ======================================================================
// 4. F1 and F3c: the two alerts of checkpoint 1.
// ======================================================================
{
  const w = world();
  await connect(w);
  w.d.throwsOn = { test: (q) => /^UPDATE ai_connections SET revoked_at/.test(q) };
  await w.direct(() => w.W.mcpRevokeFor(w.env, "biz_1", { all: true }, "test"));
  const want = "Apex Claude connector: a revoke failed for business biz_1 at UTC hour " + hourNow() + ". Its connection may still be live. Check the connector tables in the database.";
  ok(w.sent.length === 1 && w.sent[0] === want, "a revoke that fails for another reason than a missing table sends the revoke_failed alert", w.sent);
  await w.direct(() => w.W.mcpRevokeFor(w.env, "biz_1", { all: true }, "test"));
  const gone = await w.send({ origin: API, method: "DELETE", path: "/api/clients/biz_1/claude/connection", token: w.A.token });
  ok(UNAVAILABLE_BYTES(gone) && w.sent.length === 1, "a second and a third failed revoke in the same hour (a hook, then Disconnect) send nothing more; Disconnect answers UNAVAILABLE", [gone.status, w.sent.length]);
  const w2 = world();
  w2.d.raw.exec("DROP TABLE ai_action_log; DROP TABLE ai_connections; DROP TABLE ai_users; DROP TABLE ai_auth_requests");
  await w2.direct(() => w2.W.mcpRevokeFor(w2.env, "biz_1", { all: true }, "test"));
  ok(w2.sent.length === 0, "a missing connector TABLE stays quiet: no alert", w2.sent);
}
{
  const knob = { on: false };
  const w = world({ db: { rowsRead: (sql) => (knob.on && sql === S.connectionFull ? 46 : undefined) } });
  const a = await connect(w);
  knob.on = true;
  const r = await w.send({ body: PING, token: a.tokens.access_token });
  ok(UNAVAILABLE_BYTES(r), "a call stopped at its read cap answers UNAVAILABLE", [r.status, r.text]);
  ok(w.sent.length === 1 && w.sent[0] === "Apex Claude connector: a request of business biz_1 was stopped at its row cap at UTC hour " + hourNow() + ". It was answered unavailable.", "and sends the row_cap alert, naming only that business", w.sent);
  w.W.MCP_REFUSED.clear();
  await w.send({ body: PING, token: a.tokens.access_token });
  ok(w.sent.length === 1, "a second stop in the same hour sends nothing more", w.sent.length);
}

{
  // I5: the purge failing (here: the delete trigger of run 2 is still in the database).
  const w = world({ noBusiness: true });
  const old = new Date(clock.now - 400 * 86400000).toISOString();
  for (let i = 1; i <= 3; i++) { w.d.raw.prepare("INSERT INTO ai_action_log (client_id, seq, at, tool, arg_names, result) VALUES ('biz_gone', ?, ?, 'list_calendar', '[]', 'ok')").run(i, old); }
  w.d.raw.exec("DROP TRIGGER ai_action_log_no_delete; CREATE TRIGGER ai_action_log_no_delete BEFORE DELETE ON ai_action_log BEGIN SELECT RAISE(ABORT, 'ai_action_log is add only'); END;");
  await w.direct(() => w.W.mcpPurge(w.env));
  ok(w.sent.length === 1 && w.sent[0] === "Apex Claude connector: the scheduled purge of the action log failed at UTC hour " + hourNow() + ". No log row was lost. Check the connector tables in the database.", "a purge that fails sends the purge_failed alert, with the fixed text", w.sent);
  ok(w.d.all("SELECT COUNT(*) AS c FROM ai_action_log")[0].c === 3, "and no log row was lost");
  await w.direct(() => w.W.mcpPurge(w.env));
  ok(w.sent.length === 1, "a second failing purge in the same hour sends nothing more", w.sent.length);
  const w2 = world({ noBusiness: true });
  w2.d.raw.exec("DROP TABLE ai_action_log");
  await w2.direct(() => w2.W.mcpPurge(w2.env));
  ok(w2.sent.length === 0, "a purge that finds no connector table stays quiet");
}

// ======================================================================
// 5. H1: the one function.
// ======================================================================
{
  const block = stripComments(connectorBlock());
  const notify = block.match(/notifyNicoleTelegram\(/g) || [];
  const a = block.indexOf("async function mcpAlertSend("), b = block.indexOf("\n}\n", a);
  ok(notify.length === 1 && block.indexOf("notifyNicoleTelegram(") > a && block.indexOf("notifyNicoleTelegram(") < b, "the connector calls notifyNicoleTelegram in ONE place, inside the alert function", notify.length);
  ok(!/\bfetch\(/.test(block) && !/api\.telegram\.org|sendMessage|apexPush|support_tickets/.test(block), "the connector block makes no outbound request and names no alert channel of its own");
  const kinds = [...new Set((block.match(/mcpAlert\(env, [a-zA-Z]+, "[a-z_]+"/g) || []).map((x) => /"([a-z_]+)"/.exec(x)[1]))].sort();
  ok(JSON.stringify(kinds) === JSON.stringify(["account", "breaker", "counter_down", "limit", "purge_failed", "revoke_failed", "row_cap"]), "the kinds the connector sends: account, breaker, counter_down, limit, purge_failed, revoke_failed and row_cap", kinds);
  ok(JSON.stringify(makeWorld().W.MCP_ALERT_HOURLY) === JSON.stringify(["counter_down", "revoke_failed", "row_cap", "purge_failed", "breaker"]), "the kinds held to one an hour");
  // It never throws and never changes an answer, whatever the alert path does.
  const w = world({ noBusiness: true });
  w.fetch = async function () { throw new Error("telegram down"); };
  w.d.throwsOn = { test: () => true };
  let threw = false, value = "unset";
  try { value = await w.direct(() => w.W.mcpAlert(w.env, null, "limit", "Apex Claude connector: test.")); } catch (e) { threw = true; }
  ok(!threw && value === undefined, "with Telegram and the database both failing, mcpAlert neither throws nor answers anything", [threw, value]);
  const w2 = world({ noBusiness: true });
  delete w2.env.DB;
  threw = false;
  try { await w2.direct(() => w2.W.mcpAlert(w2.env, null, "counter_down", "Apex Claude connector: test.")); await w2.direct(() => w2.W.mcpAlert(undefined, undefined, "limit", "x")); } catch (e) { threw = true; }
  ok(!threw, "with no database binding, and even with no env at all, mcpAlert does not throw");
  // With a ctx that has waitUntil the work is handed to it; without one the caller awaits it.
  const w3 = world({ noBusiness: true });
  const waits = [];
  const got = await w3.direct(async () => { const p = w3.W.mcpAlert(w3.env, { waitUntil: function (x) { waits.push(x); } }, "limit", "Apex Claude connector: test one."); await p; const early = w3.sent.length; await Promise.all(waits); return early; });
  ok(waits.length === 1 && w3.sent.length === 1, "with a ctx that has waitUntil the promise is passed to ctx.waitUntil", [waits.length, got]);
  await w3.direct(() => w3.W.mcpAlert(w3.env, null, "limit", "Apex Claude connector: test two."));
  ok(w3.sent.length === 2 && w3.sent[1] === "Apex Claude connector: test two.", "without a ctx the alert is sent before mcpAlert's promise settles");
  await w3.direct(() => w3.W.mcpAlert(w3.env, { waitUntil: function () { throw new Error("no waitUntil here"); } }, "limit", "Apex Claude connector: test three."));
  ok(w3.sent.length === 3, "a ctx whose waitUntil throws: the alert is still sent, and nothing is thrown");
  // The mark statement: one row per kind, and it never grows.
  const data = mod.mcpData({ DB: w3.d.DB }, { alerts: true }, "", { statements: 1, readCap: null });
  ok(JSON.stringify(Object.keys(data).sort()) === JSON.stringify(["alertMark", "finish"]), "the alert form of mcpData has ONE function, alertMark (and finish)", Object.keys(data));
  const iso = (ms) => new Date(ms).toISOString();
  const mark = async (kind, at) => { const d = mod.mcpData({ DB: w3.d.DB }, { alerts: true }, "", { statements: 1, readCap: null }); try { return await d.alertMark(kind, iso(at), iso(at - 3600000)); } finally { d.finish(); } };
  const first = await mark("row_cap", START), again = await mark("row_cap", START + 1000), edge = await mark("row_cap", START + 3600000), later = await mark("row_cap", START + 3600001), other = await mark("purge_failed", START + 5);
  ok(first === true && again === false && edge === false && later === true && other === true, "alertMark: true the first time, false inside the hour (and exactly at the hour), true after it, and each kind has its own hour", [first, again, edge, later, other]);
  ok(w3.d.all("SELECT kind FROM ai_alert_marks ORDER BY kind").map((x) => x.kind).join() === "purge_failed,row_cap", "the table holds one row per kind and never grows");
}

// ======================================================================
// 6. Every alert text this file saw.
// ======================================================================
ok(allTexts.length >= 20, "this file saw " + allTexts.length + " alert messages leave");
ok(allUrls.length > 0 && allUrls.every((u) => u === "https://api.telegram.org/bottest-bot-token/sendMessage"), "every outbound request went to api.telegram.org (the fake), and to nothing else", [...new Set(allUrls)].map((u) => u.replace(/bot[^/]+/, "bot(token)")));
const connectorTexts = allTexts.filter((t) => !/^Apex Claude connector: test/.test(t));
ok(connectorTexts.every((t) => t.indexOf("—") === -1 && t.indexOf("–") === -1), "no alert text holds a long dash or an en dash");
ok(connectorTexts.every((t) => t.indexOf("?") === -1 && !/https?:\/\//.test(t)), "no alert text holds a URL or a query");
ok(connectorTexts.every((t) => !/\bcost/i.test(t) && !/\bcusto/i.test(t)), "no alert text holds the word cost");
ok(connectorTexts.every((t) => t.indexOf("Apex Claude connector: ") === 0 && t.indexOf("apxai_") === -1 && t.indexOf(KEY) === -1 && !/Sunrise Builders|Second Co|Pat Owner|owner1|owner2/.test(t)), "every alert starts with the fixed words and holds no credential, no key and no name of a business or a person");
ok(connectorTexts.every((t) => /^[A-Za-z0-9 .,:()'%_-]+$/.test(t)), "every alert is made of plain words, ids, numbers, a day or an hour", connectorTexts.filter((t) => !/^[A-Za-z0-9 .,:()'%_-]+$/.test(t)));
worlds.forEach((w) => w.tickets().forEach((q) => allTickets.push(q)));
ok(allTickets.length > 10 && allTickets.every((q) => /^INSERT OR IGNORE INTO support_tickets \(id, created_at, reporter_email, reporter_name, language, kind, page, transcript_json, original_words, summary_en, guidance, status\) VALUES \(\?, \?, 'system', 'System \(auto\)', 'en', 'broken', 'telegram-alert', '\[\]', \?, \?, NULL, 'open'\)$/.test(q)),
  "every support_tickets insert is the alert path's own (notifyNicoleTelegram)", [...new Set(allTickets)].length);
void ORIGIN;
T.done();
