// T13. Apex connector for Claude: the limits of a business, scaled by its
// size (G3, G4, G5) and the counting of requests to connect (F4).
// The real ClaudeBudget class runs behind a fake Durable Object namespace and
// requests go through the real router (handleFetch), with a SQLite database in
// memory. No network, no production data, no real key.
//
//   node scripts/test-connector-limits.mjs
import { ORIGIN, KEY, API, mod, clock, today, makeWorld, makeNamespace, plant, plantBusiness, startFlow, connectToCode, credential, CLIENT_ID, REDIRECT, VERIFIER, session, workerSrc, stripComments, connectorBlock, OBJECT_LIMITS, makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const S = mod.MCP_STATEMENTS;
const BIZ = (id) => "mcpb:" + id;
const minuteOf = (ms) => new Date(ms).toISOString().slice(0, 16);
// Two busy answers: a burst refusal (Retry-After 60) and a daily or count refusal (Retry-After 600), each with its own fixed words.
const BUSY_TEXT = { "60": '{"error":"busy","message":"Too many requests were sent in a short time. Wait a minute and try again."}', "600": '{"error":"busy","message":"Apex is paused for your business for now. Try again in about ten minutes, or tomorrow."}' };
const isBusy = (r) => r.status === 429 && !!r.headers && r.text === BUSY_TEXT[r.headers.get("Retry-After")];
const isUnavailable = (r) => r.status === 429 && r.text === '{"error":"unavailable","message":"Apex could not reach its data right now. Wait a minute and try again."}';
const DISCOVER = { jsonrpc: "2.0", id: 7, method: "server/discover" };
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const START = clock.now;
const allLogs = [];

// ======================================================================
// 1. MCP_LIMITS as built (G2).
// ======================================================================
const L = makeWorld().W.MCP_LIMITS;
{
  const want = {
    callsPerDay: 100000, callsBasePerBusinessPerDay: 250, callsPerExtraActivePerson: 50, callsCeilingPerBusinessPerDay: 1000, activePeopleMost: 16, burstPerMinute: 20,
    // Build A (2026-12-29, parts 3 and 5) changed these numbers on purpose. Old: rowsWrittenTenthsPerAllowedCall 12, requestsPerBusinessPerDay 5 (and no count per person),
    // accountRowsReadBudget 0, accountRowsWrittenBudget 0 (the account alarm was off).
    rowsReadPerAllowedCall: 40, rowsWrittenTenthsPerAllowedCall: 40, rowsPerCall: 200, ownerCallsPerBusinessPerDay: 200, requestsPerBusinessPerDay: 20, requestsPerPersonPerDay: 5,
    accountRowsReadBudget: 50000, accountRowsWrittenBudget: 20000, accountAlertNumerator: 2, accountAlertDenominator: 3, unavailableAlertSeconds: 3600,
    logHoldDays: 30, purgeRowsPerRun: 50, purgeBusinessesPerRun: 10, purgeCron: "40 7 * * *",
    toolPageDefault: 25, toolPageMost: 50, estimatesPageMost: 15, notesMost: 50, contactsMost: 50, calendarDaysMost: 62, answerBytesMost: 102400,
    refusedMemoryMs: 600000, bodyBytes: 65536, accessSeconds: 600, refreshSeconds: 2592000, codeSeconds: 90, ticketSeconds: 600, requestSeconds: 600, justRotatedSeconds: 60, freshSignInSeconds: 900, tokenBodyBytes: 8192,
    // Actions build changed this rule: what one draft or change action's app handler may run, read and write.
    // Build A (part 5) changed these on purpose. Old: actionStatementsMost 80, actionRowsWrittenMost 400. New key: batchItemsMost.
    actionStatementsMost: 120, actionRowsReadMost: 3000, actionRowsWrittenMost: 600, batchItemsMost: 50
  };
  const wrong = Object.keys(want).filter((k) => L[k] !== want[k]);
  ok(wrong.length === 0, "MCP_LIMITS holds every number of G2, and the Run 2 keys unchanged", wrong.map((k) => k + "=" + L[k]));
  ok(L.callsPerBusinessPerDay === undefined, "callsPerBusinessPerDay is gone");
  // Build A (part 5): toolAction 100 became 140 (the 120 statements of an action plus the same 20 the connector keeps for its own check and log), and the action row cap 420 became 620.
  ok(JSON.stringify(L.statements) === JSON.stringify({ mcp: 3, toolCall: 8, toolAction: 140, refresh: 3, revokeExtra: 1, card: 3, other: 10, purge: 30, alert: 1 }), "the statement limits per route are the ones of G2, with the action limit of Build A", L.statements);
  ok(JSON.stringify(L.rowCaps) === JSON.stringify({ mcp: [45, 0], toolCall: [160, 2], toolAction: [3300, 620], refresh: [45, 0], revoke: [45, 5], request: [30, 3], decision: [50, 2], complete: [30, 14], exchange: [40, 16], card: [40, 0], controls: [20, 3], disconnect: [20, 12], purge: [130, 50], alertMark: [2, 2] }),
    "the row caps (read, written) are the ones of G2", L.rowCaps);
  ok(L.callsBasePerBusinessPerDay + L.callsPerExtraActivePerson * (L.activePeopleMost - 1) === L.callsCeilingPerBusinessPerDay, "activePeopleMost agrees with the base, the step and the ceiling: 250 + 50 x 15 = 1000");
  ok(Object.keys(L).length === Object.keys(want).length + 2, "MCP_LIMITS holds nothing else", Object.keys(L).filter((k) => want[k] === undefined && k !== "statements" && k !== "rowCaps"));
  ok(JSON.stringify(OBJECT_LIMITS) === JSON.stringify(L), "the class reads the same MCP_LIMITS");
}

// ======================================================================
// 2. The object: the allowance, by the stored count of active people.
// ======================================================================
// Makes calls until one is refused, moving the clock a minute every 20 calls.
// Answers { made, refusal }.
async function drain(o, most) {
  let made = 0, refusal = null;
  while (made <= most) {
    const r = await o.mcpCall(today(), minuteOf(clock.now), undefined, clock.now);
    if (r.ok !== true) {
      if (r.why === "limit" && r.limit === "burst") { clock.now += 60000; continue; }
      refusal = r; break;
    }
    made++;
  }
  return { made: made, refusal: refusal };
}
// Build A (2026-12-29, part 5) changed the rows written a day on purpose: 4 for each allowed call (was 1.2). Old numbers here: 300, 300, 300, 540, 1200.
for (const [people, calls, read, written] of [[undefined, 250, 10000, 1000], [0, 250, 10000, 1000], [1, 250, 10000, 1000], [5, 450, 18000, 1800], [16, 1000, 40000, 4000]]) {
  clock.now = START;
  const ns = makeNamespace();
  const o = ns.direct(BIZ("biz_1"));
  const label = people === undefined ? "no stored count" : people + " active people";
  if (people !== undefined) { ok((await o.mcpSetPeople(people, today())).ok === true, label + ": the first count is stored"); }
  const d = await drain(o, 1100);
  ok(d.made === calls && d.refusal.why === "limit" && d.refusal.limit === "calls" && d.refusal.alert === true, label + ": " + calls + " calls a day, and the next one is refused by the calls limit", d);
  // Rows read: one row under the budget passes, the budget itself refuses.
  const o2 = makeNamespace().direct(BIZ("biz_1"));
  if (people !== undefined) { await o2.mcpSetPeople(people, today()); }
  await o2.mcpAddRows(today(), read - 1, 0);
  let r = await o2.mcpCall(today(), minuteOf(clock.now), undefined, clock.now);
  ok(r.ok === true, label + ": " + (read - 1) + " rows read still allow a call", r);
  await o2.mcpAddRows(today(), 1, 0);
  r = await o2.mcpCall(today(), minuteOf(clock.now), undefined, clock.now);
  ok(r.ok === false && r.why === "limit" && r.limit === "rows_read" && r.alert === true, label + ": at " + read + " rows read the next call is refused by the rows read limit", r);
  const o3 = makeNamespace().direct(BIZ("biz_1"));
  if (people !== undefined) { await o3.mcpSetPeople(people, today()); }
  await o3.mcpAddRows(today(), 0, written - 1);
  r = await o3.mcpCall(today(), minuteOf(clock.now), undefined, clock.now);
  ok(r.ok === true, label + ": " + (written - 1) + " rows written still allow a call", r);
  await o3.mcpAddRows(today(), 0, 1);
  r = await o3.mcpCall(today(), minuteOf(clock.now), undefined, clock.now);
  ok(r.ok === false && r.why === "limit" && r.limit === "rows_written" && r.alert === true, label + ": at " + written + " rows written the next call is refused by the rows written limit", r);
}
clock.now = START;

// ---- the order of the checks, the burst, the pause, the generation
{
  const ns = makeNamespace();
  const o = ns.direct(BIZ("biz_1"));
  const day = today(), minute = minuteOf(clock.now);
  for (let i = 0; i < 20; i++) { const r = await o.mcpCall(day, minute, undefined, clock.now); if (r.ok !== true) { ok(false, "call " + (i + 1) + " of the minute passes", r); } }
  let r = await o.mcpCall(day, minute, undefined, clock.now);
  ok(r.ok === false && r.why === "limit" && r.limit === "burst" && r.alert === true, "the 21st call in one minute is refused by the burst limit", r);
  ok(ns.rows(BIZ("biz_1")).filter((x) => x.kind === "mcp_calls:" + day)[0].n === 20, "a refused call is not counted", ns.rows(BIZ("biz_1")));
  r = await o.mcpCall(day, minute, undefined, clock.now);
  ok(r.ok === false && r.limit === "burst" && r.alert === false, "the second burst refusal of the day does not ask for an alert", r);
  clock.now += 60000;
  r = await o.mcpCall(day, minuteOf(clock.now), undefined, clock.now);
  ok(r.ok === true && ns.rows(BIZ("biz_1")).filter((x) => /^mcp_min:/.test(x.kind)).length === 1, "the first call of the next minute works, and only the row of the current minute is kept", ns.rows(BIZ("biz_1")));
  // Burst is checked before calls, calls before rows read, rows read before rows written.
  const all = makeNamespace().direct(BIZ("biz_2"));
  await all.mcpAddRows(day, 10000, 1000);
  const got = [];
  const st = makeNamespace();
  const full = st.direct(BIZ("biz_3"));
  await full.mcpAddRows(day, 10000, 1000);
  st.state(BIZ("biz_3")).db.exec("INSERT INTO mcp_counts (kind, n) VALUES ('mcp_calls:" + day + "', 250), ('mcp_min:" + minuteOf(clock.now) + "', 20)");
  got.push((await full.mcpCall(day, minuteOf(clock.now), undefined, clock.now)).limit);
  st.state(BIZ("biz_3")).db.exec("DELETE FROM mcp_counts WHERE kind LIKE 'mcp_min:%'");
  got.push((await full.mcpCall(day, minuteOf(clock.now), undefined, clock.now)).limit);
  st.state(BIZ("biz_3")).db.exec("DELETE FROM mcp_counts WHERE kind LIKE 'mcp_calls:%'");
  got.push((await full.mcpCall(day, minuteOf(clock.now), undefined, clock.now)).limit);
  st.state(BIZ("biz_3")).db.exec("DELETE FROM mcp_counts WHERE kind LIKE 'mcp_rows_read:%'");
  got.push((await full.mcpCall(day, minuteOf(clock.now), undefined, clock.now)).limit);
  ok(JSON.stringify(got) === JSON.stringify(["burst", "calls", "rows_read", "rows_written"]), "the limits are checked in this order: burst, calls, rows read, rows written", got);
  ok((await all.mcpCall(day, minuteOf(clock.now), undefined, clock.now)).limit === "rows_read", "(rows read is reached before rows written)");
  // The generation, exactly as mcpCount does it, and before the pause and the limits.
  const g = makeNamespace();
  const og = g.direct(BIZ("biz_4"));
  r = await og.mcpCall(day, minuteOf(clock.now), 1, clock.now);
  ok(r.ok === false && r.why === "gen" && r.stale === false && g.rows(BIZ("biz_4")).every((x) => !/^mcp_calls:/.test(x.kind)), "a generation with no stored one answers gen, not stale, and counts nothing", r);
  await og.mcpSetGen(3);
  r = await og.mcpCall(day, minuteOf(clock.now), 2, clock.now);
  ok(r.ok === false && r.why === "gen" && r.stale === true, "a generation below the stored one answers gen and stale", r);
  r = await og.mcpCall(day, minuteOf(clock.now), 4, clock.now);
  ok(r.ok === false && r.why === "gen" && r.stale === false, "a generation above the stored one answers gen, not stale", r);
  r = await og.mcpCall(day, minuteOf(clock.now), "3", clock.now);
  ok(r.ok === false && r.why === "gen", "a generation that is not a number answers gen", r);
  ok((await og.mcpCall(day, minuteOf(clock.now), 3, clock.now)).ok === true && (await og.mcpCall(day, minuteOf(clock.now), undefined, clock.now)).ok === true, "the stored generation passes, and a call without a generation passes");
  await og.mcpPause(day);
  r = await og.mcpCall(day, minuteOf(clock.now), 3, clock.now);
  const r2 = await og.mcpCall(day, minuteOf(clock.now), undefined, clock.now);
  ok(r.ok === false && r.why === "paused" && r.alert === true && r2.why === "paused" && r2.alert === false, "a paused business answers paused, with the alert asked the first time only", [r, r2]);
  r = await og.mcpCall(day, minuteOf(clock.now), 2, clock.now);
  ok(r.why === "gen", "the generation is checked before the pause", r);
  ok((await ns.state(BIZ("biz_1")).instance.ctx.storage.getAlarm()) === null && (await g.state(BIZ("biz_4")).instance.ctx.storage.getAlarm()) === null, "after a count without a generation, getAlarm() on a business object is null");
  for (const bad of [["2026-1-1", minuteOf(clock.now)], [day, "2026-12-07 15:00"], [day, "2026-12-08T00:00"], [day, minuteOf(clock.now), undefined, "now"]]) {
    r = await og.mcpCall(bad[0], bad[1], bad[2], bad.length > 3 ? bad[3] : clock.now);
    ok(r.ok === false && r.why === "bad", "mcpCall refuses a bad input: " + JSON.stringify(bad), r);
  }
  // mcpAddRows.
  const add = makeNamespace();
  const oa = add.direct(BIZ("biz_5"));
  await oa.mcpAddRows(day, 7, 2); await oa.mcpAddRows(day, 3, 0);
  const rows = Object.fromEntries(add.rows(BIZ("biz_5")).map((x) => [x.kind, x.n]));
  ok(rows["mcp_rows_read:" + day] === 10 && rows["mcp_rows_written:" + day] === 2, "mcpAddRows adds to the day's rows read and rows written of the business", rows);
  for (const bad of [[day, -1, 0], [day, 1.5, 0], [day, 1, "2"], ["x", 1, 1]]) { ok((await oa.mcpAddRows(...bad)).ok === false, "mcpAddRows refuses a bad input: " + JSON.stringify(bad)); }
  // The next day: yesterday's rows are gone and the count starts again.
  clock.now += 86400000;
  r = await oa.mcpCall(today(), minuteOf(clock.now), undefined, clock.now);
  ok(r.ok === true && add.rows(BIZ("biz_5")).every((x) => x.kind.indexOf(day) === -1), "the first call of a new UTC day removes the rows of older days", add.rows(BIZ("biz_5")));
  clock.now = START;
}

// ---- mcpSetPeople: at once the first time, the next UTC day afterwards
{
  const ns = makeNamespace();
  const o = ns.direct(BIZ("biz_1"));
  const day = today();
  const people = () => Object.fromEntries(ns.rows(BIZ("biz_1")).filter((x) => /^mcp_people/.test(x.kind)).map((x) => [x.kind, x.n]));
  await o.mcpSetPeople(1, day);
  ok(people().mcp_people === 1, "the first count becomes the active count AT ONCE", people());
  await o.mcpSetPeople(5, day);
  ok(people().mcp_people === 1 && people()["mcp_people_next:" + day] === 5, "a later count is stored as the next count, with the day it was read", people());
  await o.mcpCall(day, minuteOf(clock.now), undefined, clock.now);
  ok(people().mcp_people === 1, "a call of the SAME day does not make it the active count", people());
  ok((await drain(o, 1100)).made === 249, "the allowance of that day stays 250");
  await o.mcpSetPeople(7, day);
  ok(people()["mcp_people_next:" + day] === 7 && Object.keys(people()).length === 2, "a newer count of the same day replaces the next count", people());
  clock.now = START + 86400000;
  await o.mcpCall(today(), minuteOf(clock.now), undefined, clock.now);
  ok(people().mcp_people === 7 && Object.keys(people()).length === 1, "the first call of a LATER UTC day makes the next count the active count", people());
  ok((await drain(o, 1100)).made === 549, "and the allowance of that day is 250 + 50 x 6 = 550");
  for (const bad of [-1, 17, 1.5, "3", null]) {
    let threw = false;
    try { await o.mcpSetPeople(bad, today()); } catch (e) { threw = true; }
    ok(threw, "mcpSetPeople throws for " + JSON.stringify(bad));
  }
  let threw = false;
  try { await o.mcpSetPeople(3, "today"); } catch (e) { threw = true; }
  ok(threw && people().mcp_people === 7, "and for a day that is not a day; nothing changed");
  clock.now = START;
}

// ---- F4's counting cases, on the object
{
  const ns = makeNamespace();
  const o = ns.direct(BIZ("biz_1"));
  const day = today();
  const first = await o.mcpCountRequest(day, "blob-1", 5, 600, clock.now);
  const repeats = [];
  for (let i = 0; i < 9; i++) { repeats.push(await o.mcpCountRequest(day, "blob-1", 5, 600, clock.now)); }
  ok(first.ok === true && first.repeat === undefined && repeats.every((r) => r.ok === true && r.repeat === true) && ns.rows(BIZ("biz_1")).filter((x) => x.kind === "mcp_requests:" + day)[0].n === 1, "the same blob 10 times counts once");
  for (let i = 2; i <= 5; i++) { await o.mcpCountRequest(day, "blob-" + i, 5, 600, clock.now); }
  const sixth = await o.mcpCountRequest(day, "blob-6", 5, 600, clock.now), seventh = await o.mcpCountRequest(day, "blob-7", 5, 600, clock.now);
  ok(sixth.ok === false && sixth.why === "limit" && sixth.limit === "requests" && sixth.alert === true && seventh.alert === false, "the 6th different blob of a day is refused, with the alert asked the first time only", [sixth, seventh]);
  ok(ns.stateRows(BIZ("biz_1")).filter((x) => /^mcp_req_seen:/.test(x.name)).length === 5, "a refused blob leaves no seen row");
  clock.now += 86400000;
  ok((await o.mcpCountRequest(today(), "blob-8", 5, 600, clock.now)).ok === true && ns.rows(BIZ("biz_1")).filter((x) => /^mcp_requests:/.test(x.kind)).length === 1 && ns.stateRows(BIZ("biz_1")).filter((x) => /^mcp_req_seen:/.test(x.name)).length === 1,
    "the next day counts from zero: the old count row and the expired seen rows are removed");
  clock.now = START;
}

// ======================================================================
// 3. Atomic, their own tables, and no number of their own.
// ======================================================================
{
  const i0 = workerSrc.indexOf("export class ClaudeBudget extends DurableObject {");
  const classSrc = stripComments(workerSrc.slice(i0, workerSrc.indexOf("\n}\n", i0)));
  const method = (name) => {
    const a = classSrc.search(new RegExp("\\n    (async )?" + name + "\\("));
    if (a < 0) { return null; }
    return classSrc.slice(a, classSrc.indexOf("\n    }\n", a));
  };
  for (const name of ["mcpCall", "mcpAddRows", "mcpSetPeople", "mcpCountRequest", "mcpFirstRefusal", "mcpAllowance"]) {
    const body = method(name);
    ok(body !== null && body.split("\n").slice(1).join("\n").indexOf("await") === -1, name + " never awaits: no step lies between its reads and its writes", body === null ? "missing" : "await found");
    ok(body !== null && !/\bcounts\b(?! \()/.test(body.replace(/mcp_counts/g, "")) && body.indexOf("this.check(") === -1 && body.indexOf("CLAUDE_") === -1, name + " never touches check(kind) or the counts of the Claude API cap");
  }
  const global = method("mcpAddRowsGlobal");
  ok(global !== null && (global.match(/await/g) || []).length === 2 && global.indexOf("await") > global.lastIndexOf("this.sql.exec("), "mcpAddRowsGlobal awaits only for its alarm, after its last read and write");
  const numbers = (classSrc.match(/\b(250|50|1000|40|12|20|16)\b/g) || []);
  ok(numbers.length === 0, "the class holds none of 250, 50, 1000, 40, 12, 20, 16 written as a number: every limit comes from MCP_LIMITS", numbers);
  ok(/MCP_LIMITS\.callsBasePerBusinessPerDay/.test(classSrc) && /MCP_LIMITS\.callsPerExtraActivePerson/.test(classSrc) && /MCP_LIMITS\.callsCeilingPerBusinessPerDay/.test(classSrc) && /MCP_LIMITS\.burstPerMinute/.test(classSrc) &&
    /MCP_LIMITS\.rowsReadPerAllowedCall/.test(classSrc) && /MCP_LIMITS\.rowsWrittenTenthsPerAllowedCall/.test(classSrc) && /MCP_LIMITS\.activePeopleMost/.test(classSrc), "the class reads each limit of a business from MCP_LIMITS by name");
  // What the object really ran: only its own two tables.
  const ns = makeNamespace();
  const o = ns.direct(BIZ("biz_1"));
  await o.mcpSetPeople(3, today()); await o.mcpCall(today(), minuteOf(clock.now), undefined, clock.now); await o.mcpAddRows(today(), 5, 1); await o.mcpCountRequest(today(), "b", 5, 600, clock.now);
  const ran = ns.state(BIZ("biz_1")).sqlLog.filter((q) => !/^CREATE TABLE IF NOT EXISTS (counts|mcp_counts|mcp_state) /.test(q));
  ok(ran.length > 8 && ran.every((q) => /\b(mcp_counts|mcp_state)\b/.test(q) && !/\b(FROM|INTO|UPDATE) counts\b/.test(q)), "the statements of these methods read and write mcp_counts and mcp_state only", ran.filter((q) => !/\b(mcp_counts|mcp_state)\b/.test(q)));
  ok(!ns.state(BIZ("biz_1")).db.prepare("SELECT COUNT(*) AS c FROM counts").get().c, "the table of the Claude API cap stays empty");
}

// ======================================================================
// 4. Through the Worker: the active people count is read once, at approval.
// ======================================================================
const form = (o) => Object.keys(o).map((k) => k + "=" + encodeURIComponent(o[k])).join("&");
const exchange = (w, code) => w.send({ path: "/oauth/token", body: form({ grant_type: "authorization_code", client_id: CLIENT_ID, redirect_uri: REDIRECT, code: code, code_verifier: VERIFIER }), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
const refresh = (w, token) => w.send({ path: "/oauth/token", body: form({ grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: token }), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
function world(o) {
  const w = makeWorld(o || {});
  w.kept = [];
  // The alert path "sends" to a fake: every Telegram message is counted (test values, no network).
  w.env.TELEGRAM_BOT_TOKEN = "test-bot-token";
  w.env.TELEGRAM_ALERT_CHAT_ID = "test-chat";
  w.sent = [];
  w.fetch = async function (url, init) { if (String(url).indexOf("https://api.telegram.org/") === 0) { w.sent.push(new URLSearchParams(String((init && init.body) || "")).get("text")); } return new Response("{}", { status: 200 }); };
  const send = w.send;
  w.send = async function (x) { const r = await send(x); w.logs.forEach((l) => { if (l.indexOf("BS_LANDING_URL is not set") !== 0) { allLogs.push(l); w.kept.push(l); } }); w.last = w.logs.slice(); w.logs.length = 0; return r; };
  w.A = plantBusiness(w.d);
  w.B = plantBusiness(w.d, { biz: "biz_2", name: "Second Co", username: "owner2", email: "owner2@example.test" });
  return w;
}
let personN = 0;
function people(w, biz, n, status) {
  for (let i = 0; i < n; i++) {
    personN++;
    w.d.raw.prepare("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES (?, ?, 'staff', 'Person', ?, ?, ?)").run("lp_" + personN, biz, "+1555" + String(1000000 + personN), "user-" + personN, status || "active");
  }
}
const stored = (w, biz) => Object.fromEntries(w.ns.rows(BIZ(biz || "biz_1")).filter((x) => /^mcp_people/.test(x.kind)).map((x) => [x.kind, x.n]));
async function connect(w, who) {
  const before = w.d.statements.length;
  const c = await connectToCode(w, who || w.A.token);
  const afterComplete = w.d.statements.length;
  const r = await exchange(w, c.code);
  if (r.status !== 200) { throw new Error("connect: the exchange failed (" + r.status + " " + r.text + ")"); }
  return { id: c.connectionId, tokens: r.json, from: before, completeEnd: afterComplete };
}
// The allowance the object now gives, measured by draining it.
async function allowance(w, biz) {
  const o = w.ns.direct(BIZ(biz || "biz_1"));
  const had = (w.ns.rows(BIZ(biz || "biz_1")).filter((x) => x.kind === "mcp_calls:" + today())[0] || { n: 0 }).n;
  const d = await drain(o, 1100);
  return had + d.made;
}
for (const [label, setup, want, wantPeople] of [
  ["a business with 1 active person", (w) => people(w, "biz_1", 1), 250, 1],
  ["a business with no person row at all", () => undefined, 250, 0],
  ["a business with 5 active people", (w) => people(w, "biz_1", 5), 450, 5],
  ["a business with 30 active people", (w) => people(w, "biz_1", 30), 1000, 16],
  ["a business with 1 active, 6 invited and 6 disabled people", (w) => { people(w, "biz_1", 1); people(w, "biz_1", 6, "invited"); people(w, "biz_1", 6, "disabled"); }, 250, 1],
  ["a business where a person was added and then disabled before the approval", (w) => { people(w, "biz_1", 2); w.d.raw.exec("UPDATE login_people SET status = 'disabled' WHERE id = 'lp_" + personN + "'"); }, 250, 1]
]) {
  clock.now = START;
  const w = world();
  setup(w);
  people(w, "biz_2", 9);
  const c = await connect(w);
  ok(stored(w).mcp_people === wantPeople, label + ": the count stored at approval is " + wantPeople, stored(w));
  ok((await allowance(w)) === want, label + " gets " + want + " calls a day", want);
  void c;
}
clock.now = START;
{
  // Where the count is read, and where it never is.
  const w = world();
  people(w, "biz_1", 3);
  const flow = await startFlow(w);
  let st = w.d.statements.length;
  await w.send({ origin: API, path: "/api/claude/requests", body: { p: flow.p, g: flow.g }, token: w.A.token });
  ok(w.d.statements.slice(st).indexOf(S.activePeople) === -1, "creating the request does not read the count");
  st = w.d.statements.length;
  let calls = w.ns.calls.length;
  const decided = await w.send({ origin: API, path: "/api/claude/requests/" + flow.id + "/decision", body: { allow: true }, token: w.A.token });
  const ran = w.d.statements.slice(st).filter((q) => Object.values(S).indexOf(q) !== -1);
  ok(decided.status === 200 && ran.filter((q) => q === S.activePeople).length === 1 && ran.indexOf(S.activePeople) < ran.indexOf(S.requestAllow) && ran.indexOf(S.activePeople) > ran.indexOf(S.ownerBusiness), "Allow reads the count once, after the owner check and before the decide UPDATE", ran.map((q) => q.slice(0, 40)));
  const set = w.ns.calls.slice(calls).filter((x) => x.method === "mcpSetPeople");
  ok(set.length === 1 && set[0].name === BIZ("biz_1") && set[0].args[0] === 3 && set[0].args[1] === today(), "and stores it in the object of that business, with the day", set);
  const u = new URL(decided.json.complete);
  st = w.d.statements.length;
  const done = await w.send({ method: "GET", path: u.pathname + u.search, cookie: flow.cookie });
  const code = new URL(done.headers.get("Location")).searchParams.get("code");
  const tokens = (await exchange(w, code)).json;
  await w.send({ body: PING, token: tokens.access_token });
  const fresh = (await refresh(w, tokens.refresh_token)).json;
  await w.send({ body: DISCOVER, token: fresh.access_token });
  ok(w.d.statements.slice(st).indexOf(S.activePeople) === -1 && w.d.statements.slice(st).length > 8, "the count is never read on complete, the code exchange, /mcp or refresh", w.d.statements.slice(st).filter((q) => q === S.activePeople).length);
  // Deny reads nothing of it.
  const flow2 = await startFlow(w);
  await w.send({ origin: API, path: "/api/claude/requests", body: { p: flow2.p, g: flow2.g }, token: w.A.token });
  st = w.d.statements.length; calls = w.ns.calls.length;
  const denied = await w.send({ origin: API, path: "/api/claude/requests/" + flow2.id + "/decision", body: { allow: false }, token: w.A.token });
  ok(denied.status === 200 && w.d.statements.slice(st).indexOf(S.activePeople) === -1 && w.ns.calls.slice(calls).every((x) => x.method !== "mcpSetPeople"), "Deny does not read or store the count");
}
{
  // A person added after an approval: only after the next approval, and only from the next UTC day.
  clock.now = START;
  const w = world();
  people(w, "biz_1", 1);
  await connect(w);
  people(w, "biz_1", 4);
  ok(stored(w).mcp_people === 1 && Object.keys(stored(w)).length === 1, "people added after an approval change nothing by themselves", stored(w));
  await w.send({ body: DISCOVER, token: (await connect(w)).tokens.access_token });
  ok(stored(w).mcp_people === 1 && stored(w)["mcp_people_next:" + today()] === 5, "the next approval stores the new count as the next count", stored(w));
  ok((await allowance(w)) === 250, "the allowance of the same UTC day stays 250");
  clock.now = START + 86400000;
  const again = await connect(w, session(w.d, "biz_1", "owner1", 60));
  const r = await w.send({ body: DISCOVER, token: again.tokens.access_token });
  ok(r.status === 200 && stored(w).mcp_people === 5, "from the next UTC day the new count is the active count", stored(w));
  ok((await allowance(w)) === 450, "and the allowance is 450");
  clock.now = START;
}
{
  // If the count or the object fails: UNAVAILABLE, and the request stays undecided.
  for (const [label, breakIt] of [["the count read throws", (w) => { w.d.throwsOn = { test: (q) => q === S.activePeople }; }], ["mcpSetPeople throws", (w) => { const real = w.ns.get; w.ns.get = function (n) { const f = real(n); f.mcpSetPeople = async function () { throw new Error("DO down"); }; return f; }; }]]) {
    const w = world();
    const flow = await startFlow(w);
    await w.send({ origin: API, path: "/api/claude/requests", body: { p: flow.p, g: flow.g }, token: w.A.token });
    breakIt(w);
    const r = await w.send({ origin: API, path: "/api/claude/requests/" + flow.id + "/decision", body: { allow: true }, token: w.A.token });
    const row = w.d.all("SELECT decided_at, decision, ticket_hash FROM ai_auth_requests WHERE id = ?", flow.id)[0];
    ok(isUnavailable(r) && row.decided_at === null && row.decision === null && row.ticket_hash === null, "when " + label + ": UNAVAILABLE, and the request stays undecided", [r.status, r.text, row]);
  }
}

// ======================================================================
// 5. Through the Worker: each limit refuses only its own business.
// ======================================================================
const fill = (w, biz, kind, n) => w.ns.state(BIZ(biz)).db.prepare("INSERT INTO mcp_counts (kind, n) VALUES (?, ?) ON CONFLICT(kind) DO UPDATE SET n = excluded.n").run(kind, n);
for (const [name, fillIt, words] of [
  ["calls", (w) => fill(w, "biz_1", "mcp_calls:" + today(), 250), "daily calls"],
  ["rows_read", (w) => fill(w, "biz_1", "mcp_rows_read:" + today(), 10000), "daily rows read"],
  ["rows_written", (w) => fill(w, "biz_1", "mcp_rows_written:" + today(), 1000), "daily rows written"],
  ["burst", (w) => fill(w, "biz_1", "mcp_min:" + minuteOf(clock.now), 20), "one minute burst"]
]) {
  clock.now = START;
  const w = world();
  const a = await connect(w), b = await connect(w, w.B.token);
  fillIt(w);
  const st = w.d.statements.length;
  const r = await w.send({ body: PING, token: a.tokens.access_token });
  ok(isBusy(r) && r.headers.get("Retry-After") === (name === "burst" ? "60" : "600") && w.d.statements.slice(st).every((q) => Object.values(S).indexOf(q) === -1), "over its " + name + " limit a business gets the BUSY bytes, Retry-After " + (name === "burst" ? "60" : "600") + ", and no connector statement runs", [r.status, r.text, r.headers.get("Retry-After")]);
  ok(!/limit|calls|rows|burst|\d{2,}/.test(r.text), "the refusal names no limit and no number", r.text);
  const other = await w.send({ body: PING, token: b.tokens.access_token });
  ok(other.status === 200, "a second business keeps working", other.status);
  const fr = await refresh(w, a.tokens.refresh_token);
  ok(isBusy(fr) && (await refresh(w, b.tokens.refresh_token)).status === 200, "the refresh of that business is refused too, and the other business's refresh works", fr.status);
  // Alerts: one per business per limit per day.
  const mine = () => w.d.alerts().filter((t) => t.indexOf("business biz_1 reached its " + words + " limit for " + today()) !== -1);
  ok(mine().length === 1 && w.d.alerts().length === 1 && mine()[0] === "Apex Claude connector: business biz_1 reached its " + words + " limit for " + today() + ". Only this business is refused until the limit resets.", "the first refusal sends exactly one alert, with the fixed text", w.d.alerts());
  for (let i = 0; i < 49; i++) { w.W.MCP_REFUSED.clear(); await w.send({ body: PING, token: a.tokens.access_token }); }
  ok(w.d.alerts().length === 1 && w.sent.length === 1 && w.sent[0] === w.d.alerts()[0], "the 50th refusal of the same day sends none (one Telegram message and one ticket in all)", [w.d.alerts().length, w.sent.length]);
  ok(w.d.alerts().every((t) => t.indexOf("biz_2") === -1), "no alert names the other business");
  if (name === "burst") {
    clock.now += 60000;
    ok((await w.send({ body: PING, token: a.tokens.access_token })).status === 200, "the first call of the next minute works again");
    fill(w, "biz_1", "mcp_min:" + minuteOf(clock.now), 20);
    w.W.MCP_REFUSED.clear();
    ok(isBusy(await w.send({ body: PING, token: a.tokens.access_token })) && w.d.alerts().length === 1, "a burst refusal later the same day sends no second alert");
  }
  // The next UTC day: the limit is gone, and a new refusal alerts once more.
  clock.now = START + 86400000;
  const next = await connect(w, session(w.d, "biz_1", "owner1", 60));
  ok((await w.send({ body: PING, token: next.tokens.access_token })).status === 200, "the next UTC day the business works again");
  fillIt(w);
  w.W.MCP_REFUSED.clear();
  ok(isBusy(await w.send({ body: PING, token: next.tokens.access_token })) && w.d.alerts().length === 2 && w.sent.length === 2, "the first refusal of the next day sends one alert", [w.d.alerts().length, w.sent.length]);
}
clock.now = START;
{
  // A burst refusal is remembered only until the start of the next UTC minute.
  clock.now = START + 30000;
  const w = world();
  const a = await connect(w);
  fill(w, "biz_1", "mcp_min:" + minuteOf(clock.now), 20);
  ok(isBusy(await w.send({ body: PING, token: a.tokens.access_token })), "(a burst refusal)");
  const calls = w.ns.calls.length;
  const again = await w.send({ body: PING, token: a.tokens.access_token });
  ok(isBusy(again) && again.headers.get("Retry-After") === "60" && w.ns.calls.length === calls, "a burst refusal is answered from memory for the rest of the minute, with no object call");
  clock.now = START + 60000;
  ok((await w.send({ body: PING, token: a.tokens.access_token })).status === 200 && w.ns.calls.length > calls, "at the start of the next UTC minute the object is asked again and the call works");
  clock.now = START;
}
{
  // The pause of the net alerts once, as the daily pause.
  const knob = { rows: undefined };
  const w = world({ db: { rowsRead: (sql) => (sql === S.peopleOfLogin ? knob.rows : undefined) } });
  const a = await connect(w);
  knob.rows = 201;
  await w.send({ body: PING, token: a.tokens.access_token });
  knob.rows = undefined;
  ok(w.d.alerts().length === 0, "the call that went over the net sends no alert itself");
  w.W.MCP_REFUSED.clear();
  const r = await w.send({ body: PING, token: a.tokens.access_token });
  w.W.MCP_REFUSED.clear();
  await w.send({ body: PING, token: a.tokens.access_token });
  ok(isBusy(r) && w.d.alerts().length === 1 && w.d.alerts()[0] === "Apex Claude connector: business biz_1 reached its daily pause (more than 200 rows read in one call) limit for " + today() + ". Only this business is refused until the limit resets.", "the first refusal of a paused business sends the daily pause alert once", w.d.alerts());
}
{
  // The owner count and the request count alert once too.
  const w = world();
  await connect(w);
  fill(w, "biz_1", "mcp_owner:" + today(), 200);
  const card = () => w.send({ origin: API, method: "GET", path: "/api/clients/biz_1/claude", token: w.A.token });
  ok(isBusy(await card()) && isBusy(await card()), "(the owner count refuses the card)");
  ok(w.d.alerts().length === 1 && w.d.alerts()[0] === "Apex Claude connector: business biz_1 reached its daily owner requests limit for " + today() + ". Only this business is refused until the limit resets.", "the owner count sends one alert a day", w.d.alerts());
  ok((await w.send({ origin: API, method: "GET", path: "/api/clients/biz_2/claude", token: w.B.token })).status === 200, "the other business's card still works");
  const w2 = world();
  for (let i = 0; i < 5; i++) { const f = await startFlow(w2); await w2.send({ origin: API, path: "/api/claude/requests", body: { p: f.p, g: f.g }, token: w2.A.token }); }
  for (let i = 0; i < 3; i++) { const f = await startFlow(w2); ok(isBusy(await w2.send({ origin: API, path: "/api/claude/requests", body: { p: f.p, g: f.g }, token: w2.A.token })), "different blob " + (6 + i) + " of the day is BUSY"); }
  // Build A (part 3) changed this rule on purpose: 5 a day are counted per PERSON now, so the 6th request of one person is that person's limit, and the alert says so. (Old words: "business biz_1 reached its daily connection requests limit ... Only this business is refused until the limit resets.")
  ok(w2.d.alerts().length === 1 && w2.d.alerts()[0] === "Apex Claude connector: one person of business biz_1 reached the daily connection requests limit of a person for " + today() + ". Only that person is refused until the limit resets.", "the request count of a person sends one alert a day", w2.d.alerts());
}

// ======================================================================
// 6. The global count is only an emergency breaker.
// ======================================================================
{
  clock.now = START;
  const w = world();
  people(w, "biz_1", 20); people(w, "biz_2", 20);
  const a = await connect(w), b = await connect(w, w.B.token);
  let ta = a.tokens.access_token, tb = b.tokens.access_token;
  clock.now += 60000; // the two calls of each connect belong to the minute before
  const used = (biz) => (w.ns.rows(BIZ(biz)).filter((x) => x.kind === "mcp_calls:" + today())[0] || { n: 0 }).n;
  let refusedEarly = 0, sent = 0;
  // Both businesses use their whole allowance of 1,000 calls in one UTC day.
  for (let minute = 0; used("biz_1") < 1000 || used("biz_2") < 1000; minute++) {
    for (let i = 0; i < 20; i++) {
      for (const [biz, tok] of [["biz_1", ta], ["biz_2", tb]]) {
        if (used(biz) >= 1000) { continue; }
        const r = await w.send({ body: DISCOVER, token: tok });
        sent++;
        if (r.status !== 200) { refusedEarly++; }
      }
    }
    clock.now += 60000;
    if (minute % 8 === 7) { ta = await credential({ businessId: "biz_1", connectionId: a.id, generation: 1 }); tb = await credential({ businessId: "biz_2", connectionId: b.id, generation: 1 }); }
  }
  ok(used("biz_1") === 1000 && used("biz_2") === 1000 && refusedEarly === 0, "two businesses each make their full allowance of 1,000 calls in one day and none is refused", [used("biz_1"), used("biz_2"), refusedEarly, sent]);
  const global = () => (w.ns.rows("mcpg:" + today()).filter((x) => x.kind === "mcp_calls")[0] || { n: 0 }).n;
  ok(global() > 2000 && global() < 2100 && w.d.alerts().length === 0, "the breaker did not trip, and no alert was sent", [global(), w.d.alerts()]);
  w.W.MCP_REFUSED.clear();
  ok(isBusy(await w.send({ body: DISCOVER, token: ta })) && isBusy(await w.send({ body: DISCOVER, token: tb })), "(the 1,001st call of each business is refused by its own limit)");
  // The breaker trips only at callsPerDay.
  clock.now = START + 86400000;
  const w2 = world();
  const c1 = await connect(w2), c2 = await connect(w2, w2.B.token);
  w2.ns.state("mcpg:" + today()).db.prepare("UPDATE mcp_counts SET n = ? WHERE kind = 'mcp_calls'").run(L.callsPerDay - 1);
  let r = await w2.send({ body: DISCOVER, token: c1.tokens.access_token });
  ok(r.status === 200 && w2.d.alerts().length === 0, "call number " + L.callsPerDay + " of the whole connector still passes");
  r = await w2.send({ body: DISCOVER, token: c1.tokens.access_token });
  const r2 = await w2.send({ body: DISCOVER, token: c2.tokens.access_token });
  ok(isBusy(r) && isBusy(r2), "over callsPerDay the breaker trips: every business is refused with the BUSY answer", [r.status, r2.status]);
  ok(w2.d.alerts().length === 1 && w2.d.alerts()[0] === "Apex Claude connector: the emergency breaker tripped at " + L.callsPerDay + " calls for UTC day " + today() + ". Every business is refused until the next UTC day.", "and the urgent alert is sent once", w2.d.alerts());
  w2.W.MCP_REFUSED.clear();
  await w2.send({ body: DISCOVER, token: c2.tokens.access_token });
  ok(w2.d.alerts().length === 1 && w2.d.all("SELECT kind FROM ai_alert_marks").map((x) => x.kind).join() === "breaker", "a second trip in the same hour sends none: the mark is in ai_alert_marks", w2.d.alerts().length);
  clock.now = START;
}

// ======================================================================
// 7. The rows of every counted request go to the counters.
// ======================================================================
{
  clock.now = START;
  const w = world();
  const added = (from) => w.ns.calls.slice(from).filter((x) => x.method === "mcpAddRows" || x.method === "mcpAddRowsGlobal").map((x) => x.name + " " + x.method + " " + (x.method === "mcpAddRows" ? x.args.slice(1).join(",") : x.args.slice(1, 3).join(",")));
  const tally = () => { const m = /^mcp_rows \d+ (\d+) (\d+)$/.exec(w.last.filter((l) => /^mcp_rows /.test(l))[0] || ""); return m ? m[1] + "," + m[2] : "none"; };
  const want = (biz) => [BIZ(biz || "biz_1") + " mcpAddRows " + tally(), "mcpg:" + today() + " mcpAddRowsGlobal " + tally()];
  const check = (label, from, biz) => ok(JSON.stringify(added(from)) === JSON.stringify(want(biz)) && tally() !== "none", label + " adds its rows to the business object and then to the global object", [added(from), tally()]);
  const flow = await startFlow(w);
  let c = w.ns.calls.length;
  await w.send({ origin: API, path: "/api/claude/requests", body: { p: flow.p, g: flow.g }, token: w.A.token });
  check("creating a request", c);
  c = w.ns.calls.length;
  const decided = await w.send({ origin: API, path: "/api/claude/requests/" + flow.id + "/decision", body: { allow: true }, token: w.A.token });
  check("the decision", c);
  const u = new URL(decided.json.complete);
  c = w.ns.calls.length;
  const done = await w.send({ method: "GET", path: u.pathname + u.search, cookie: flow.cookie });
  check("/oauth/complete", c);
  c = w.ns.calls.length;
  const tokens = (await exchange(w, new URL(done.headers.get("Location")).searchParams.get("code"))).json;
  check("the code exchange", c);
  c = w.ns.calls.length;
  await w.send({ body: PING, token: tokens.access_token });
  check("a call of /mcp", c);
  c = w.ns.calls.length;
  await refresh(w, tokens.refresh_token);
  check("a refresh", c);
  c = w.ns.calls.length;
  await w.send({ origin: API, method: "GET", path: "/api/clients/biz_1/claude", token: w.A.token });
  check("the card", c);
  c = w.ns.calls.length;
  await w.send({ origin: API, method: "PUT", path: "/api/clients/biz_1/claude/controls", body: { leads: true, calendar: false }, token: w.A.token });
  check("a save with an on", c);
  const day = Object.fromEntries(w.ns.rows(BIZ("biz_1")).map((x) => [x.kind, x.n]));
  const lines = w.kept.filter((l) => /^mcp_rows /.test(l)).map((l) => l.split(" ").map(Number));
  ok(day["mcp_rows_read:" + today()] === lines.reduce((s, l) => s + l[2], 0) && day["mcp_rows_written:" + today()] === lines.reduce((s, l) => s + l[3], 0), "the business object holds the sum of the rows of every mcp_rows line so far", [day["mcp_rows_read:" + today()], day["mcp_rows_written:" + today()]]);
  // What adds nothing (A10).
  c = w.ns.calls.length;
  const off = await w.send({ origin: API, method: "PUT", path: "/api/clients/biz_1/claude/controls", body: { leads: false }, token: w.A.token });
  ok(off.status === 200 && added(c).length === 0 && w.ns.calls.length === c, "a save that only turns areas off adds no rows and takes no count", added(c));
  c = w.ns.calls.length;
  await w.W.mcpRevokeFor(w.env, "biz_1", { all: true }, "test");
  ok(added(c).length === 0, "a revoke hook adds no rows", added(c));
  const w2 = world();
  await connect(w2);
  c = w2.ns.calls.length;
  const gone = await w2.send({ origin: API, method: "DELETE", path: "/api/clients/biz_1/claude/connection", token: w2.A.token });
  ok(gone.status === 200 && w2.ns.calls.slice(c).map((x) => x.method).join() === "mcpBumpGen", "Disconnect adds no rows: its one object call raises the generation", w2.ns.calls.slice(c).map((x) => x.method));
  // A request that ran no statement adds nothing.
  const w3 = world();
  const t3 = (await connect(w3)).tokens.access_token;
  c = w3.ns.calls.length;
  const st = w3.d.statements.length;
  await w3.send({ body: DISCOVER, token: t3 });
  ok(w3.d.statements.length === st && w3.ns.calls.slice(c).map((x) => x.method).join() === "mcpCall,mcpCount", "a call that ran no statement makes its two counts and adds no rows", w3.ns.calls.slice(c).map((x) => x.method));
  // The counter failing while the rows are added: the answer stays, one alert.
  const w4 = world();
  const t4 = (await connect(w4)).tokens.access_token;
  const real = w4.ns.get;
  w4.ns.get = function (n) { const f = real(n); f.mcpAddRows = async function () { throw new Error("DO down"); }; f.mcpAddRowsGlobal = async function () { throw new Error("DO down"); }; return f; };
  const r4 = await w4.send({ body: PING, token: t4 });
  ok(r4.status === 200 && w4.last.filter((l) => l === "mcp_rows_add Error").length === 2, "when the rows cannot be added the answer already decided stays, and the fixed word is logged", [r4.status, w4.last]);
  ok(w4.d.alerts().length === 1 && /^Apex Claude connector: a counter object failed at UTC hour /.test(w4.d.alerts()[0]), "and one counter_down alert is sent", w4.d.alerts());
}


// ======================================================================
// BUILD A (2026-12-29), part 3. Requests to connect are counted per PERSON (5 a day), under a ceiling per business (20).
// Before, 5 per business: one insider could use the day up and lock the owner out.
// ======================================================================
{
  ok(L.requestsPerPersonPerDay === 5 && L.requestsPerBusinessPerDay === 20, "5 requests to connect per person per day, 20 per business");
  const ns = makeNamespace();
  const o = ns.direct(BIZ("biz_9"));
  const day = today();
  const ask = (blob, who) => o.mcpCountRequest(day, blob, 20, 600, clock.now, who, 5);
  const rowsNow = () => Object.fromEntries(ns.rows(BIZ("biz_9")).filter((x) => /^mcp_req/.test(x.kind)).map((x) => [x.kind, x.n]));
  const five = [];
  for (let i = 1; i <= 5; i++) { five.push(await ask("ann-" + i, "login:ann")); }
  ok(five.every((r) => r.ok === true && r.repeat === undefined), "one person's first five different requests of a day pass");
  const sixth = await ask("ann-6", "login:ann"), seventh = await ask("ann-7", "login:ann");
  ok(sixth.ok === false && sixth.why === "limit" && sixth.limit === "requests_person" && sixth.alert === true && seventh.ok === false && seventh.alert === false, "that person's 6th is refused as the limit of a person, the alert asked the first time only", [sixth, seventh]);
  ok(rowsNow()["mcp_requests:" + day] === 5 && rowsNow()["mcp_reqp:login:ann:" + day] === 5 && ns.stateRows(BIZ("biz_9")).filter((x) => /^mcp_req_seen:/.test(x.name)).length === 5, "a refused request counts nothing, for the person or for the business, and leaves no seen row", rowsNow());
  const bob = await ask("bob-1", "login:bob");
  ok(bob.ok === true && rowsNow()["mcp_reqp:login:bob:" + day] === 1 && rowsNow()["mcp_requests:" + day] === 6, "ANOTHER person of the same business still passes: one person cannot use the day up for the others", [bob, rowsNow()]);
  ok((await ask("ann-1", "login:ann")).repeat === true && (await ask("ann-1", "login:bob")).repeat === true && rowsNow()["mcp_requests:" + day] === 6, "a repeat of a request already seen counts nothing, whoever sends it");
  ok((await ask("own-1", "google:Ann")).ok === true && (await ask("own-2", "login:Ann")).ok === true, "the key is compared exactly: another kind of sign in or another case is another count");
  // the ceiling of the business: 5 + 1 + 2 = 8 so far
  for (const who of ["login:cat", "login:dan"]) { for (let i = 1; i <= 5; i++) { await ask(who + "-" + i, who); } }
  ok(rowsNow()["mcp_requests:" + day] === 18, "(18 requests of five people so far)", rowsNow());
  ok((await ask("eve-1", "login:eve")).ok === true && (await ask("eve-2", "login:eve")).ok === true && rowsNow()["mcp_requests:" + day] === 20, "the 19th and the 20th of the business pass");
  const over = await ask("eve-3", "login:eve");
  ok(over.ok === false && over.why === "limit" && over.limit === "requests" && rowsNow()["mcp_reqp:login:eve:" + day] === 2 && rowsNow()["mcp_requests:" + day] === 20, "the 21st of the business is refused as the limit of the BUSINESS, though that person made only two; nothing is counted", [over, rowsNow()]);
  // bad inputs
  for (const [label, who, most] of [["a person key that is not text", 5, 5], ["an empty person key", "", 5], ["a person key of 201 characters", "k".repeat(201), 5], ["a person limit of 0", "login:zed", 0], ["a person limit that is not a number", "login:zed", "5"], ["a person key with no limit", "login:zed", undefined]]) {
    const r = await o.mcpCountRequest(day, "bad-1", 20, 600, clock.now, who, most);
    ok(r.ok === false && r.why === "bad", label + " is refused as bad and counts nothing", r);
  }
  ok(rowsNow()["mcp_requests:" + day] === 20 && rowsNow()["mcp_reqp:login:zed:" + day] === undefined, "(nothing was counted for them)");
  // the next day: every count starts from zero and the old rows are removed
  clock.now += 86400000;
  const next = await o.mcpCountRequest(today(), "ann-next", 20, 600, clock.now, "login:ann", 5);
  ok(next.ok === true && JSON.stringify(Object.keys(rowsNow()).sort()) === JSON.stringify(["mcp_reqp:login:ann:" + today(), "mcp_requests:" + today()]), "the next day counts from zero and the rows of the day before are removed, the person rows too", rowsNow());
  clock.now = START;
}
{
  // Through the router. The approver key is the VERIFIED session's (a login by its name, a Google account by its email), never a request field.
  const w = world();
  const ask = async (who) => { const f = await startFlow(w); return w.send(Object.assign({ origin: API, path: "/api/claude/requests", body: { p: f.p, g: f.g } }, typeof who === "string" ? { token: who } : { session: who })); };
  for (let i = 0; i < 5; i++) { const r = await ask(w.A.token); if (r.status !== 200) { ok(false, "the owner's request " + (i + 1) + " of the day passes", r.text); } }
  ok(isBusy(await ask(w.A.token)), "the password sign in's 6th request of the day is BUSY");
  const calls = w.ns.calls.filter((x) => x.method === "mcpCountRequest");
  ok(calls.length === 6 && calls.every((x) => x.name === "mcpb:biz_1" && x.args[2] === 20 && x.args[5] === "owner" && x.args[6] === 5), "each is counted in the object of its own business, by the approver key of the session, 20 for the business and 5 for the person", calls.slice(0, 1));
  ok(isBusy(await ask(w.A.google())), "the Google sign in of the same owner is the SAME person (X1, 2026-12-30): the 5 used up by the sign in name stop it too");
  ok((await ask(w.B.token)).status === 200, "and another business is never touched");
  // Nobody who is not signed in can spend a count.
  const before = w.ns.calls.length;
  for (const send of [{}, { token: "capt_" + "0".repeat(40) }, { token: "" }]) {
    const f = await startFlow(w);
    const r = await w.send(Object.assign({ origin: API, path: "/api/claude/requests", body: { p: f.p, g: f.g, approver: "login:owner1", person: "login:owner1" } }, send));
    ok(r.status === 401, "a request to connect from somebody who is not signed in is refused (401)", r.status);
  }
  ok(w.ns.calls.length === before, "and it reached no counter object: the count of a person cannot be used up from outside");
  const f = await startFlow(w);
  const forged = await w.send({ origin: API, path: "/api/claude/requests", body: { p: f.p, g: f.g, person: "login:somebody-else" }, token: w.B.token });
  const last = w.ns.calls.filter((x) => x.method === "mcpCountRequest").pop();
  ok(last.args[5] === "owner" && last.name === "mcpb:biz_2", "a person named in the body changes nothing: the key is the session's own", [forged.status, last.args[5]]);
}

// ======================================================================
// BUILD A, part 5. Room for one supplier invoice of 50 lines in one call and in one day, and the account alarm is on.
// ======================================================================
{
  // One item of the batch is one insert of the price list and one insert of the price log: 2 statements.
  const plan = (items) => (Number.isInteger(items) && items >= 1 && items <= L.batchItemsMost ? { statements: items * 2 } : null);
  const d = makeWorld().d;
  const indexes = d.all("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND tbl_name = 'gm_pricing'")[0].n;
  // Rows written by one insert, as D1 counts them: the row and one for each index of the table.
  const perItem = 1 + indexes;
  ok(L.batchItemsMost === 50 && plan(50) !== null && plan(50).statements === 100, "a batch of 50 items is planned as 100 statements (50 inserts and 50 log rows)", plan(50));
  ok(plan(51) === null && plan(0) === null && plan(50.5) === null, "a batch of 51 items is not planned");
  ok(plan(50).statements <= L.actionStatementsMost && L.actionStatementsMost === 120, "100 statements are inside the 120 one action may run (20 are left for the reads before the batch)", L.actionStatementsMost);
  ok(L.statements.toolAction === L.actionStatementsMost + 20, "and the request of an action may run those 120 and the connector's own 20 (the check, the log row)", L.statements.toolAction);
  ok(50 * perItem + 50 * perItem <= L.actionRowsWrittenMost && L.actionRowsWrittenMost === 600, "the rows 50 items write (each insert its row and one for each of the " + indexes + " indexes of the price list; the log rows counted the same) are inside the 600 one action may write", { perItem: perItem, most: L.actionRowsWrittenMost });
  ok(L.rowCaps.toolAction[1] === L.actionRowsWrittenMost + 20 && L.rowCaps.toolAction[0] === L.actionRowsReadMost + 300, "the row cap of an action request is the action's own rows and the connector's own (620 written, 3,300 read)", L.rowCaps.toolAction);
  const perDay = Math.floor(L.callsBasePerBusinessPerDay * L.rowsWrittenTenthsPerAllowedCall / 10);
  ok(perDay === 1000 && 50 * perItem * 2 <= perDay, "a business of one person may write 1,000 rows a day (4 for each of its 250 calls): one invoice of 50 lines fits in one day with room for the day's work", perDay);
  ok(L.callsBasePerBusinessPerDay === 250 && L.burstPerMinute === 20 && L.callsCeilingPerBusinessPerDay === 1000 && L.actionRowsReadMost === 3000, "the calls a day, the burst, the ceiling and the rows an action may read are as they were");
  // The app database of an action holds the action to these numbers.
  const w = makeWorld();
  plant(w.d, {});
  const cred = await mod.mcpVerify(await credential(), [KEY], "a", Math.floor(clock.now / 1000));
  const data = mod.mcpData(w.env, cred, ORIGIN, { statements: L.statements.toolAction, readCap: L.rowCaps.toolAction[0] });
  const app = data.appDatabase({ statements: L.actionStatementsMost, rowsRead: L.actionRowsReadMost, rowsWritten: L.actionRowsWrittenMost });
  const st = () => app.prepare("SELECT 1 AS x");
  await app.batch(Array.from({ length: 100 }, st));
  ok(app.used().statements === 100, "a batch of 100 statements runs inside one action");
  for (let i = 0; i < 20; i++) { await st().all(); }
  let threw = "";
  try { await st().all(); } catch (e) { threw = String(e.message); }
  ok(app.used().statements === 120 && threw === "mcpData: app statement limit", "the 121st statement of one action does not run", [app.used().statements, threw]);
  // The account alarm is on, at two thirds of each budget.
  ok(L.accountRowsWrittenBudget === 20000 && L.accountRowsReadBudget === 50000, "the account alarm is on: 20,000 rows written and 50,000 rows read a day");
  const ns = makeNamespace();
  const g = ns.direct("mcpg:" + today());
  let a = await g.mcpAddRowsGlobal("biz_1", 100, 13333, clock.now);
  ok(a.ok === true && a.alert === null, "13,333 rows written in a day: no alarm yet (two thirds of 20,000 is 13,334)", a);
  a = await g.mcpAddRowsGlobal("biz_2", 100, 1, clock.now);
  ok(a.alert !== null && a.alert.measure === "written" && a.alert.total === 13334 && a.alert.budget === 20000, "the 13,334th row written fires the account alarm, once", a);
  ok((await g.mcpAddRowsGlobal("biz_2", 100, 5000, clock.now)).alert === null, "and it does not fire again that day");
  const g2 = makeNamespace().direct("mcpg:" + today());
  ok((await g2.mcpAddRowsGlobal("biz_1", 33333, 0, clock.now)).alert === null && (await g2.mcpAddRowsGlobal("biz_1", 1, 0, clock.now)).alert.measure === "read", "rows read fire it at 33,334 (two thirds of 50,000)");
}

// ---- the source: who calls what
{
  const block = stripComments(connectorBlock());
  const fn = (name) => { const a = block.indexOf("async function " + name + "("); return a < 0 ? "" : block.slice(a, block.indexOf("\n}\n", a)); };
  ok(/"mcpCall", \[day, minute, gen, now, credential\.connectionId\]/.test(fn("mcpCountCall")) && !/mcp_calls:/.test(fn("mcpCountCall")) && /"mcpCount", \["mcp_calls", MCP_LIMITS\.callsPerDay\]/.test(fn("mcpCountCall")), "mcpCountCall uses mcpCall for the business and the global count only as the breaker");
  for (const name of ["mcpRevokeFor", "mcpDisconnect"]) { ok(fn(name).indexOf("mcpAddRows") === -1 && fn(name).indexOf("mcpCount") === -1 && fn(name).indexOf("mcpNet") === -1, name + " takes no count and adds no rows"); }
  for (const name of ["mcpRequestCreate", "mcpRequestDecision", "mcpComplete", "mcpTokenFromCode", "mcpCard", "mcpControls"]) { ok(/mcpAddRows\(env, /.test(fn(name)), name + " adds its rows"); }
  ok(/mcpAddRows\(env, /.test(fn("mcpNet")) && /mcpNet\(env, /.test(fn("mcpDoor")) && /mcpNet\(env, /.test(fn("mcpTokenFromRefresh")), "mcpNet adds the rows of /mcp and of a refresh");
}

ok(allLogs.every((l) => /^(mcp_[a-z_]+ [A-Za-z]*|mcp_rows \d+ \d+ \d+)$/.test(l) && l.indexOf("apxai_") === -1 && l.indexOf(KEY) === -1), "every log line is a fixed word with an error name, or the mcp_rows line", allLogs.filter((l) => !/^(mcp_[a-z_]+ [A-Za-z]*|mcp_rows \d+ \d+ \d+)$/.test(l)).slice(0, 4));
void ORIGIN; void plant;
T.done();
