// T3. Apex connector for Claude: the call counter. The real ClaudeBudget class
// (cut from worker/index.js) runs behind a fake Durable Object namespace that
// records every call. Requests go through the real router (handleFetch).
// No network, no production data.
//
//   node scripts/test-connector-count.mjs
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { varSrc } from "./fixtures/d1-shim.mjs";
import { mod, ORIGIN, clock, today, credential, makeWorld, makeNamespace, makeDb, plant, connectorBlock, mcpFile, stripComments, workerSrc, makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const S = mod.MCP_STATEMENTS;
const CHALLENGE = 'Bearer resource_metadata="' + ORIGIN + '/.well-known/oauth-protected-resource/mcp"';
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const isBusy = (r) => r.status === 429 && r.text === '{"error":"busy","message":"Apex is paused for your business for now. Try again in about ten minutes, or tomorrow."}' && r.headers.get("Retry-After") === "600" && r.headers.get("Content-Type") === "application/json" && r.headers.get("Cache-Control") === "no-store";
const isUnavailable = (r) => r.status === 429 && r.text === '{"error":"unavailable","message":"Apex could not reach its data right now. Wait a minute and try again."}' && r.headers.get("Retry-After") === "60" && r.headers.get("Content-Type") === "application/json" && r.headers.get("Cache-Control") === "no-store";
const BIZ = (id) => "mcpb:" + id;
const GLOBAL = () => "mcpg:" + today();
const countOf = (w, name, kind) => { const r = w.ns.rows(name).filter((x) => x.kind === kind)[0]; return r ? r.n : 0; };
const setRow = (w, name, kind, n) => w.ns.state(name).db.prepare("INSERT INTO mcp_counts (kind, n) VALUES (?, ?) ON CONFLICT(kind) DO UPDATE SET n = excluded.n").run(kind, n);
async function world(o) {
  const w = makeWorld(o);
  plant(w.d);
  plant(w.d, { biz: "biz_2", conn: "aic_2", user: "aiu_2" });
  await w.ns.direct(BIZ("biz_1")).mcpSetGen(0);
  await w.ns.direct(BIZ("biz_2")).mcpSetGen(0);
  return w;
}
const minuteNow = () => new Date(clock.now).toISOString().slice(0, 16);
// The connector statements only (an urgent alert writes its ticket through the app's own path).
const connectorStatements = (w) => w.d.statements.filter((q) => !/support_tickets|push_subscriptions|device_tokens|FROM users|FROM login_people WHERE role/.test(q) || /ai_/.test(q));
const tok1 = await credential();
const tok2 = await credential({ businessId: "biz_2", connectionId: "aic_2" });

// ---- the order, the names and the numbers
{
  const w = await world();
  const r = await w.send({ body: PING, token: tok1 });
  ok(r.status === 200, "a good credential of the stored generation passes the count", r);
  // Run 3 (G5) changed these rules: the business count is mcpCall (the limits
  // live in the object), the global count is only the breaker at callsPerDay
  // (100,000, was 1,500), and the rows of the request are added afterwards.
  ok(w.ns.calls.length === 4 && w.ns.calls[0].name === BIZ("biz_1") && w.ns.calls[1].name === GLOBAL() && w.ns.calls[2].name === BIZ("biz_1") && w.ns.calls[3].name === GLOBAL(), "the per business object is asked first, then the global object; the rows are added to both afterwards", w.ns.calls.map((c) => c.name));
  ok(w.ns.calls.map((c) => c.method).join() === "mcpCall,mcpCount,mcpAddRows,mcpAddRowsGlobal", "the calls are mcpCall, mcpCount, mcpAddRows and mcpAddRowsGlobal, never check", w.ns.calls.map((c) => c.method));
  ok(JSON.stringify(w.ns.calls[0].args) === JSON.stringify([today(), minuteNow(), 0, clock.now, "aic_1"]), "the business count is mcpCall with the day, the minute, the generation of the credential and the time", w.ns.calls[0].args);
  ok(w.ns.calls[1].args[0] === "mcp_calls" && w.ns.calls[1].args[1] === 100000 && w.ns.calls[1].args[2] === undefined, "the global count is kind mcp_calls, limit 100000 (the breaker), with no generation", w.ns.calls[1].args);
  ok(countOf(w, BIZ("biz_1"), "mcp_calls:" + today()) === 1 && countOf(w, GLOBAL(), "mcp_calls") === 1, "each object counted one call");
  ok(w.ns.state(BIZ("biz_1")).alarm === null, "the business object sets no delete alarm");
  ok(w.ns.state(GLOBAL()).alarm === clock.now + 2 * 86400000, "the global object of the day sets the two day delete alarm");
  ok(w.ns.names().every((n) => n.indexOf("g:") !== 0 && n.indexOf("u:") !== 0), "no object of the Claude API cap was touched", w.ns.names());
}

// ---- both counts come before any statement
{
  const ns = makeNamespace();
  let early = 0, touched = 0;
  const d = makeDb({ before: function () {
    touched++;
    const counted = ns.calls.filter((c) => c.method === "mcpCount" || c.method === "mcpCall").map((c) => c.name);
    if (!(counted.length === 2 && counted[0] === BIZ("biz_1") && counted[1] === GLOBAL())) { early++; throw new Error("the database was touched before both counts were recorded"); }
  } });
  const w = makeWorld({ d: d, ns: ns });
  plant(w.d);
  await ns.direct(BIZ("biz_1")).mcpSetGen(0);
  const r = await w.send({ body: PING, token: tok1 });
  ok(r.status === 200 && touched === 3 && early === 0, "the database is touched only after the business count and the global count were both recorded", { status: r.status, touched: touched, early: early });
  const before = touched;
  const wrong = await w.send({ body: PING, token: await credential({ generation: 4 }) });
  ok(wrong.status === 401 && touched === before, "a wrong generation never reaches the database");
}

// ---- every authenticated POST is one call, whatever its method
{
  const w = await world();
  const bodies = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    PING,
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_price_list", arguments: {} } }
  ];
  for (const b of bodies) { await w.send({ body: b, token: tok1 }); }
  ok(countOf(w, BIZ("biz_1"), "mcp_calls:" + today()) === 5 && countOf(w, GLOBAL(), "mcp_calls") === 5, "initialize, the notification, ping, tools/list and tools/call each count as one call",
    [countOf(w, BIZ("biz_1"), "mcp_calls:" + today()), countOf(w, GLOBAL(), "mcp_calls")]);
}

// ---- the generation: wrong and missing
{
  const w = await world();
  const newer = await credential({ generation: 1 });
  let r = await w.send({ body: PING, token: newer });
  ok(r.status === 401 && r.headers.get("WWW-Authenticate") === CHALLENGE && r.text === "", "a credential of another generation than the stored one: 401 with the header", r);
  ok(w.d.statements.length === 0, "a wrong generation runs zero statements", w.d.statements);
  ok(w.ns.calls.length === 1 && w.ns.calls[0].name === BIZ("biz_1") && countOf(w, GLOBAL(), "mcp_calls") === 0, "a wrong generation leaves the global count unchanged and asks the global object nothing");
  ok(countOf(w, BIZ("biz_1"), "mcp_calls:" + today()) === 0, "a wrong generation adds nothing to the business count");
  // not remembered: raise the generation (the database first, then the object,
  // as run 2 will) and the same credential works at once
  w.d.raw.prepare("UPDATE ai_connections SET token_gen = 1 WHERE id = 'aic_1'").run();
  await w.ns.direct(BIZ("biz_1")).mcpSetGen(1);
  r = await w.send({ body: PING, token: newer });
  ok(r.status === 200, "a generation refusal is not remembered: after mcpSetGen the same credential works at once", r);
  const statementsBefore = w.d.statements.length;
  r = await w.send({ body: PING, token: tok1 });
  ok(r.status === 401 && w.d.statements.length === statementsBefore, "and the credential of the old generation is now refused with zero statements", r);
}
{
  const w = makeWorld();
  plant(w.d);
  const r = await w.send({ body: PING, token: tok1 });
  ok(r.status === 401 && r.headers.get("WWW-Authenticate") === CHALLENGE, "a business whose generation was never stored: 401 with the header", r);
  ok(w.d.statements.length === 0 && countOf(w, GLOBAL(), "mcp_calls") === 0 && w.ns.calls.length === 1, "a missing generation runs zero statements and leaves the global count unchanged");
  const again = await w.send({ body: PING, token: tok1 });
  ok(again.status === 401 && w.ns.calls.length === 2, "a generation refusal is never answered from memory: the object is asked again");
}

// ---- F1: a credential of an OLD generation is remembered; a higher or missing one never is
{
  const w = await world();
  w.d.raw.prepare("UPDATE ai_connections SET token_gen = 2 WHERE id = 'aic_1'").run();
  await w.ns.direct(BIZ("biz_1")).mcpSetGen(2);
  const direct = w.ns.direct(BIZ("biz_1"));
  let a = await direct.mcpCount("mcp_calls:" + today(), 300, 1);
  ok(a.ok === false && a.why === "gen" && a.stale === true, "mcpCount marks a generation below the stored one as stale", a);
  a = await direct.mcpCount("mcp_calls:" + today(), 300, 3);
  ok(a.ok === false && a.why === "gen" && a.stale === false, "mcpCount does not mark a generation above the stored one as stale", a);
  a = await w.ns.direct(BIZ("biz_never")).mcpCount("mcp_calls:" + today(), 300, 0);
  ok(a.ok === false && a.why === "gen" && a.stale === false, "mcpCount does not mark a missing generation as stale", a);
  const stale = await credential({ generation: 1 });
  let r = await w.send({ body: PING, token: stale });
  ok(r.status === 401 && w.ns.calls.length === 1 && w.d.statements.length === 0, "the first request of a stale credential asks the business object once and runs no statement", { status: r.status, calls: w.ns.calls.length });
  r = await w.send({ body: PING, token: stale });
  ok(r.status === 401 && r.headers.get("WWW-Authenticate") === CHALLENGE && w.ns.calls.length === 1 && w.d.statements.length === 0, "the second request of a stale credential makes no object call and no statement", { status: r.status, calls: w.ns.calls.length });
  const ahead = await credential({ generation: 3 });
  r = await w.send({ body: PING, token: ahead });
  const afterFirst = w.ns.calls.length;
  r = await w.send({ body: PING, token: ahead });
  ok(r.status === 401 && afterFirst === 2 && w.ns.calls.length === 3, "a credential whose generation is ahead is never remembered: the object is asked each time", w.ns.calls.length);
  w.d.raw.prepare("UPDATE ai_connections SET token_gen = 3 WHERE id = 'aic_1'").run();
  await w.ns.direct(BIZ("biz_1")).mcpSetGen(3);
  r = await w.send({ body: PING, token: ahead });
  ok(r.status === 200, "a credential whose generation was ahead works at once after mcpSetGen", r);
  const good = await w.send({ body: PING, token: await credential({ generation: 3 }) });
  ok(good.status === 200, "the remembered stale generation does not block the current generation of the same business", good.status);
}

// ---- F2: the net remembers the business even when mcpPause throws
{
  const ns = makeNamespace();
  const realGet = ns.get;
  ns.get = function (name) { const face = realGet(name); face.mcpPause = async function () { ns.calls.push({ name: name, method: "mcpPause", args: [] }); throw new Error("pause down"); }; return face; };
  // Run 3 (F3c) changed this rule: the overrun is on the LAST statement of the
  // call (an overrun before it stops the call at its read cap instead).
  const w = makeWorld({ ns: ns, db: { rowsRead: (sql) => (/^SELECT id, status FROM login_people /.test(sql) ? 201 : 0) } });
  plant(w.d);
  await ns.direct(BIZ("biz_1")).mcpSetGen(0);
  let r = await w.send({ body: PING, token: tok1 });
  ok(r.status === 200 && ns.calls.some((c) => c.method === "mcpPause"), "the call that read 201 rows is answered and the pause was tried", r.status);
  ok(!ns.rows(BIZ("biz_1")).some((x) => /^mcp_paused:/.test(x.kind)), "the pause itself failed: no pause row was stored");
  const before = ns.calls.length;
  r = await w.send({ body: PING, token: tok1 });
  ok(isBusy(r) && ns.calls.length === before, "when mcpPause throws the business is still remembered: the next call answers BUSY", { status: r.status, text: r.text });
}

// ---- F3: the day is part of the memory key
{
  const saved = clock.now;
  clock.now = Date.parse("2026-12-07T23:55:00Z");
  const w = await world();
  setRow(w, BIZ("biz_1"), "mcp_calls:" + today(), 250);
  const t = await credential();
  let r = await w.send({ body: PING, token: t });
  ok(isBusy(r), "a business at its limit at 23:55 UTC answers BUSY", r);
  const calls = w.ns.calls.length;
  r = await w.send({ body: PING, token: t });
  ok(isBusy(r) && w.ns.calls.length === calls, "and the refusal is remembered for the rest of that UTC day");
  clock.now += 6 * 60000;
  r = await w.send({ body: PING, token: t });
  ok(r.status === 200, "six minutes later, in the next UTC day, the refusal of yesterday does not block the business", { status: r.status, text: r.text });
  clock.now = saved;
}

// ---- G4: business kinds never set the delete alarm, with or without a generation
{
  const ns = makeNamespace();
  const o = ns.direct(BIZ("biz_7"));
  await o.mcpSetGen(2);
  let r = await o.mcpCount("mcp_calls:" + today(), 300);
  ok(r.ok === true && (await ns.state(BIZ("biz_7")).instance.ctx.storage.getAlarm()) === null, "after a count without a generation, getAlarm() on a business object is null", r);
  r = await o.mcpCount("mcp_owner:" + today(), 200);
  ok(r.ok === true && r.n === 1, "mcp_owner:day is a business kind and counts", r);
  r = await o.mcpCount("mcp_requests:" + today(), 10);
  ok(r.ok === true && r.n === 1, "mcp_requests:day is a business kind and counts", r);
  ok(ns.state(BIZ("biz_7")).alarm === null && ns.gen(BIZ("biz_7")) === 2, "still no alarm, and the generation is kept");
  r = await o.mcpCount("mcp_calls:" + today(), 300, 9);
  ok(r.ok === false && r.why === "gen", "a number that is not the stored generation is still refused", r);
  await o.mcpPause(today());
  r = await o.mcpCount("mcp_calls:" + today(), 300);
  ok(r.ok === false && r.why === "paused", "the pause is checked for an mcp_calls count without a generation", r);
  r = await o.mcpCount("mcp_calls:" + today(), 300, 2);
  ok(r.ok === false && r.why === "paused", "and with a generation", r);
  r = await o.mcpCount("mcp_owner:" + today(), 200);
  const r2 = await o.mcpCount("mcp_requests:" + today(), 10);
  ok(r.ok === true && r2.ok === true, "the pause is never checked for mcp_owner or mcp_requests", [r, r2]);
  for (let i = 0; i < 8; i++) { await o.mcpCount("mcp_requests:" + today(), 10); }
  r = await o.mcpCount("mcp_requests:" + today(), 10);
  ok(r.ok === false && r.why === "limit", "the 11th request creation of a day is refused", r);
  const day1 = today();
  clock.now += 86400000;
  r = await o.mcpCount("mcp_owner:" + today(), 200);
  const kinds = ns.rows(BIZ("biz_7")).map((x) => x.kind);
  ok(r.ok === true && kinds.every((k) => k.indexOf(day1) === -1) && kinds.indexOf("mcp_gen") !== -1, "the next day the older rows of every business kind are cleared and the generation stays", kinds);
  clock.now -= 86400000;
  for (const bad of ["mcp_other:" + today(), "mcp_owner", "mcp_calls:today", "mcp_gen", "mcp_paused:" + today()]) {
    r = await o.mcpCount(bad, 5);
    ok(r.ok === false && r.why === "bad", "mcpCount refuses the kind " + bad, r);
  }
  const g = ns.direct("mcpg:" + today());
  r = await g.mcpCount("mcp_calls", 1500);
  ok(r.ok === true && ns.state("mcpg:" + today()).alarm !== null, "only the kind mcp_calls (the global object) sets the alarm");
}

// ---- mcpSetGen never lowers
{
  const ns = makeNamespace();
  const o = ns.direct(BIZ("biz_9"));
  await o.mcpSetGen(3);
  await o.mcpSetGen(1);
  ok(ns.rows(BIZ("biz_9")).filter((r) => r.kind === "mcp_gen")[0].n === 3, "mcpSetGen never lowers the stored number");
  await o.mcpSetGen(3);
  await o.mcpSetGen(5);
  ok(ns.rows(BIZ("biz_9")).filter((r) => r.kind === "mcp_gen")[0].n === 5, "mcpSetGen stores a higher number");
  for (const bad of [-1, 1.5, "7", null, undefined, NaN]) { await o.mcpSetGen(bad); }
  ok(ns.rows(BIZ("biz_9")).filter((r) => r.kind === "mcp_gen")[0].n === 5, "mcpSetGen ignores a value that is not a whole number of 0 or more");
  const fresh = ns.direct(BIZ("biz_8"));
  await fresh.mcpSetGen(0);
  ok(ns.rows(BIZ("biz_8")).filter((r) => r.kind === "mcp_gen")[0].n === 0, "mcpSetGen stores generation 0 when nothing is stored");
  let r = await fresh.mcpCount("mcp_calls:" + today(), 300, "0");
  ok(r.ok === false && r.why === "gen", "mcpCount refuses a generation that is not the stored number (the text 0 is not the number 0)", r);
  r = await fresh.mcpCount("calls", 300, 0);
  ok(r.ok === false, "mcpCount refuses a kind that does not start with mcp_", r);
  r = await fresh.mcpCount("mcp_calls:" + today(), 0, 0);
  ok(r.ok === false, "mcpCount refuses a limit that is not above 0", r);
}

// ---- the business object keeps only today's rows
{
  const w = await world();
  await w.send({ body: PING, token: tok1 });
  const day1 = today();
  await w.ns.direct(BIZ("biz_1")).mcpPause(day1);
  clock.now += 86400000;
  const tokDay2 = await credential();
  const r = await w.send({ body: PING, token: tokDay2 });
  ok(r.status === 200, "the next UTC day the business is counted again from 0 (the pause of yesterday does not hold)", r);
  const kinds = w.ns.rows(BIZ("biz_1")).map((x) => x.kind);
  // Run 3 (G5): the day also has its minute count and its rows read and written.
  ok(JSON.stringify(kinds) === JSON.stringify(["mcp_calls:" + today(), "mcp_gen", "mcp_min:" + minuteNow(), "mcp_rows_read:" + today(), "mcp_rows_written:" + today()]), "the business object dropped the rows of the older day and kept the generation", kinds);
  ok(w.ns.state(BIZ("biz_1")).alarm === null, "and still has no delete alarm");
  clock.now -= 86400000;
}

// ---- a business at its limit
{
  const w = await world();
  // Run 3 (G3) changed this rule: a business with no stored people count may make 250 calls a day (was 300).
  setRow(w, BIZ("biz_1"), "mcp_calls:" + today(), 249);
  let r = await w.send({ body: PING, token: tok1 });
  ok(r.status === 200 && countOf(w, BIZ("biz_1"), "mcp_calls:" + today()) === 250, "the 250th call of a business passes");
  const globalBefore = countOf(w, GLOBAL(), "mcp_calls");
  const globalAsked = w.ns.calls.filter((c) => c.name === GLOBAL()).length;
  const statementsBefore = connectorStatements(w).length;
  r = await w.send({ body: PING, token: tok1 });
  ok(isBusy(r), "the 251st call of a business answers BUSY", r);
  ok(countOf(w, GLOBAL(), "mcp_calls") === globalBefore && w.ns.calls.filter((c) => c.name === GLOBAL()).length === globalAsked, "a business at 250 leaves the global counter unchanged and unasked");
  // Run 3 (H1): the first refusal of a day sends the business alert, through the app's alert path.
  ok(connectorStatements(w).length === statementsBefore && w.d.alerts().length === 1, "a refused count runs no connector statement; it sends the one business alert", w.d.alerts());
  const callsBefore = w.ns.calls.length;
  r = await w.send({ body: PING, token: tok1 });
  ok(isBusy(r) && w.ns.calls.length === callsBefore, "the next refusal is answered from memory with no further Durable Object call");
  r = await w.send({ body: PING, token: tok2 });
  ok(r.status === 200, "a second business still works", r);
  clock.now += 10 * 60000 - 1000;
  r = await w.send({ body: PING, token: await credential() });
  ok(isBusy(r) && w.ns.calls.length === callsBefore + 4, "just under 10 minutes later the refusal still comes from memory (the 4 calls between are the second business's)");
  clock.now += 2000;
  r = await w.send({ body: PING, token: await credential() });
  ok(isBusy(r) && w.ns.calls.length === callsBefore + 5 && w.ns.calls[w.ns.calls.length - 1].name === BIZ("biz_1") && w.d.alerts().length === 1, "after 10 minutes the object is asked again (and still refuses, with no second alert)");
  clock.now -= 10 * 60000 + 1000;
}

// ---- the limit across every business
{
  const w = await world();
  await w.send({ body: PING, token: tok1 });
  // Run 3 (G2) changed this number: callsPerDay is 100,000 (was 1,500) and is only the emergency breaker.
  setRow(w, GLOBAL(), "mcp_calls", 99999);
  let r = await w.send({ body: PING, token: tok1 });
  ok(r.status === 200 && countOf(w, GLOBAL(), "mcp_calls") === 100000, "the 100,000th call across businesses passes");
  r = await w.send({ body: PING, token: tok2 });
  ok(isBusy(r) && countOf(w, GLOBAL(), "mcp_calls") === 100000, "the 100,001st call across businesses answers BUSY", r);
  const callsBefore = w.ns.calls.length;
  r = await w.send({ body: PING, token: tok1 });
  ok(isBusy(r) && w.ns.calls.length === callsBefore, "while the global refusal is remembered no Durable Object is called at all");
  const busyGlobal = r.text + "|" + r.headers.get("Retry-After");
  const w2 = await world();
  await w2.ns.direct(BIZ("biz_1")).mcpPause(today());
  const paused = await w2.send({ body: PING, token: tok1 });
  ok(isBusy(paused) && paused.text + "|" + paused.headers.get("Retry-After") === busyGlobal, "the BUSY answer is the same bytes for the business limit, the global limit and a pause");
}

// ---- a pause holds one business only
{
  const w = await world();
  await w.ns.direct(BIZ("biz_1")).mcpPause(today());
  let r = await w.send({ body: PING, token: tok1 });
  ok(isBusy(r) && countOf(w, GLOBAL(), "mcp_calls") === 0, "a paused business answers BUSY and the global count is not taken", r);
  r = await w.send({ body: PING, token: tok2 });
  ok(r.status === 200, "a pause of one business leaves the other business working", r);
  const before = w.ns.rows(BIZ("biz_2")).length;
  await w.ns.direct(BIZ("biz_2")).mcpPause("not-a-day");
  ok(w.ns.rows(BIZ("biz_2")).length === before, "mcpPause ignores a value that is not a day");
}

// ---- the counter fails closed
{
  const w = await world({ env: { CLAUDE_BUDGET: undefined } });
  const r = await w.send({ body: PING, token: tok1 });
  ok(isUnavailable(r), "a missing CLAUDE_BUDGET binding answers UNAVAILABLE", r);
  // Run 3 (H3) changed this rule: a counter that is down is not silent. The one alert goes through the app's alert path.
  ok(w.d.statements.every((q) => Object.values(S).indexOf(q) === -1 || q === S.alertMark) && w.d.alerts().length === 1 && /^Apex Claude connector: a counter object failed at UTC hour /.test(w.d.alerts()[0]), "and runs no connector statement but the mark of its one counter_down alert", w.d.alerts());
  const w2 = makeWorld({ budget: { broken: true } });
  plant(w2.d);
  const r2 = await w2.send({ body: PING, token: tok1 });
  ok(isUnavailable(r2) && w2.d.statements.every((q) => Object.values(S).indexOf(q) === -1 || q === S.alertMark), "a throwing counter object answers UNAVAILABLE with no connector statement but the alert mark", r2);
  const again = await w2.send({ body: PING, token: tok1 });
  ok(isUnavailable(again) && w2.ns.calls.length === 2, "a failed counter is not remembered: the object is asked again");
}

// ---- the two counters never meet
{
  const w = await world();
  await w.send({ body: PING, token: tok1 });
  await w.ns.direct(BIZ("biz_1")).mcpPause(today());
  const mcpSql = w.ns.state(BIZ("biz_1")).sqlLog.concat(w.ns.state(GLOBAL()).sqlLog).filter((q) => !/^CREATE TABLE IF NOT EXISTS counts /.test(q));
  ok(mcpSql.length > 0 && mcpSql.every((q) => /\bmcp_counts\b/.test(q) && !/\bcounts\b(?<!mcp_counts)/.test(q)), "mcpCount, mcpSetGen and mcpPause never touch the counts table", mcpSql.filter((q) => !/\bmcp_counts\b/.test(q)));
  const ns = makeNamespace();
  await ns.direct("u:someone:" + today()).check("other");
  await ns.direct("g:" + today()).check("global");
  const checkSql = ns.state("u:someone:" + today()).sqlLog.concat(ns.state("g:" + today()).sqlLog);
  ok(checkSql.length > 0 && checkSql.every((q) => !/mcp_counts/.test(q)), "check(kind) never sees mcp_counts", checkSql.filter((q) => /mcp_counts/.test(q)));
  const r = await ns.direct("u:someone:" + today()).check("mcp_calls");
  ok(r.ok === false && r.limit === 0, "check(kind) knows no connector kind", r);
  const limits = new Function(["CLAUDE_DAILY_ASK_PER_LOGIN", "CLAUDE_DAILY_SUGGEST_PER_LOGIN", "CLAUDE_DAILY_OTHER_PER_LOGIN", "CLAUDE_DAILY_GLOBAL", "CLAUDE_DAILY_MISS_PER_LOGIN", "CLAUDE_BUDGET_FAIL_CLOSED", "CLAUDE_BUDGET_LIMITS"].map((n) => varSrc(n)).join("\n") + "\nreturn { limits: CLAUDE_BUDGET_LIMITS, closed: CLAUDE_BUDGET_FAIL_CLOSED };")();
  ok(Object.keys(limits.limits).every((k) => k.indexOf("mcp_") !== 0) && Object.keys(limits.closed).every((k) => k.indexOf("mcp_") !== 0), "CLAUDE_BUDGET_LIMITS and CLAUDE_BUDGET_FAIL_CLOSED hold no name that starts with mcp_");
  ok(limits.limits.global === 2000, "the Claude API cap is still 2,000 a day");
}

// ---- the source
{
  const block = stripComments(connectorBlock());
  const files = ["index.mjs", "credential.mjs", "data.mjs", "tools.mjs", "untrusted.mjs"].map((f) => stripComments(mcpFile(f))).join("\n");
  ok(!/["'`]g:/.test(block) && !/["'`]g:/.test(files), "no connector code names the object \"g:\"");
  ok(!/claudeBudgetGate|claudeBudgetCall/.test(block), "the connector never uses claudeBudgetGate or claudeBudgetCall");
  ok(/\nfunction mcpBudget\(env, name, method, args\) \{/.test(workerSrc), "mcpBudget(env, name, method, args) exists");
  const limitsSrc = varSrc("MCP_LIMITS");
  const L = new Function(limitsSrc + "\nreturn MCP_LIMITS;")();
  // Run 3 (G2) changed these numbers: 100,000 calls a day as the breaker (was 1,500), and callsPerBusinessPerDay (300) is gone: 250 plus 50 per extra active person, at most 1,000.
  ok(L.callsPerDay === 100000 && L.callsPerBusinessPerDay === undefined && L.callsBasePerBusinessPerDay === 250 && L.callsPerExtraActivePerson === 50 && L.callsCeilingPerBusinessPerDay === 1000 &&
    L.rowsPerCall === 200 && L.refusedMemoryMs === 600000 && L.bodyBytes === 65536, "MCP_LIMITS holds 100,000 calls a day (the breaker), 250 to 1,000 per business, 200 rows per call, 10 minutes of memory and the 64 KB body limit", L);
  ok(L.accessSeconds === 600 && L.refreshSeconds === 30 * 86400 && L.codeSeconds === 90 && L.ticketSeconds === 600 && L.requestSeconds === 600 && L.justRotatedSeconds === 60 &&
    L.ownerCallsPerBusinessPerDay === 200 && L.requestsPerBusinessPerDay === 20 && L.requestsPerPersonPerDay === 5 && L.freshSignInSeconds === 900 && L.tokenBodyBytes === 8192,
    "run 2 added: access 600 s, refresh 30 days, code 90 s, ticket and request 600 s, the 60 s window, 200 owner requests, 900 s fresh sign in, the 8 KB token body; run 3 (F4): 5 request creations a day; Build A (2026-12-29, part 3) changed that rule on purpose: 5 a day for each person and 20 for the business", L);
  ok(JSON.stringify(L.rowCaps) === JSON.stringify({ mcp: [45, 0], toolCall: [160, 2], toolAction: [3300, 620], refresh: [45, 0], revoke: [45, 5], request: [30, 3], decision: [50, 2], complete: [30, 14], exchange: [40, 16], card: [40, 0], controls: [20, 3], disconnect: [20, 12], purge: [130, 50], alertMark: [2, 2] }),
    "the row caps per request (read, written) are the ones of the design (run 3, G2: toolCall, purge and alertMark added, decision 50 read; Build A part 5: an action may write 620, was 420)", L.rowCaps);
  ok(JSON.stringify(L.statements) === JSON.stringify({ mcp: 3, toolCall: 8, toolAction: 140, refresh: 3, revokeExtra: 1, card: 3, other: 10, purge: 30, alert: 1 }), "the statement limits per route are 3 for /mcp and refresh (plus 1 for a revoke), 3 for the card, 10 for the others and (run 3, G2) 8 for a tool call, 30 for the purge and 1 for an alert mark; Build A (part 5): 140 for an action, was 100", L.statements);
  // What mcpCountCall passes as an object name and as a kind.
  const countSrc = block.slice(block.indexOf("async function mcpCountCall("), block.indexOf("async function mcpCountOwner("));
  const passed = (countSrc.match(/"[a-z_]+:?" \+|\["[a-z_]+:?"/g) || []).map((x) => x.replace(/[\[ +]/g, ""));
  // Run 3 (G5) changed this rule: the business count is mcpCall, which names its own kinds inside the object.
  ok(JSON.stringify(passed) === JSON.stringify(['"mcpb:"', '"mcpg:"', '"mcp_calls"']) && /"mcpCall", \[day, minute, gen, now, credential\.connectionId\]/.test(countSrc), "the object names are mcpb: and mcpg:, the business count is mcpCall and the global kind is mcp_calls", passed);
  // The same for the count of an owner's route (run 2).
  const ownerSrc = block.slice(block.indexOf("async function mcpCountOwner("), block.indexOf("async function mcpNet("));
  const ownerPassed = (ownerSrc.match(/"[a-z_]+:?" \+|\["[a-z_]+:?"/g) || []).map((x) => x.replace(/[\[ +]/g, ""));
  // Run 3 (F4) changed this rule: the request count is mcpCountRequest of the object, which names its own kind.
  ok(JSON.stringify(ownerPassed) === JSON.stringify(['"mcpb:"', '"mcpg:"', '"mcp_owner:"', '"mcp_calls"']) && /"mcpCountRequest", \[day, blobId, MCP_LIMITS\.requestsPerBusinessPerDay, MCP_LIMITS\.requestSeconds, now, personKey, MCP_LIMITS\.requestsPerPersonPerDay\]/.test(ownerSrc), "an owner's route counts on mcpb: and mcpg: with the kinds mcp_owner: and mcp_calls, and the request count by the blob id (Build A, part 3: and by the person's key, with the person's own limit)", ownerPassed);
  const netSrc = block.slice(block.indexOf("async function mcpNet("), block.indexOf("function mcpPlain("));
  const netNames = (netSrc.match(/"[a-z_]+:?" \+/g) || []).map((x) => x.replace(/[ +]/g, ""));
  ok(netNames.length === 2 && netNames.every((n) => n === '"mcpb:"') && /"mcpPause"/.test(netSrc), "the net pauses the object of the business itself and no other", netNames);
  // Every row key the three methods of the class read or write.
  const classSrc = workerSrc.slice(workerSrc.indexOf("    async mcpCount(kind, limit, gen, conn) {"), workerSrc.indexOf("\n}\n", workerSrc.indexOf("    async mcpPause(day) {")));
  const rowKeys = (classSrc.match(/'[a-z_]+:?'|"[a-z_]+:" \+/g) || []).map((x) => x.replace(/['" +]/g, ""));
  ok(rowKeys.length >= 6 && rowKeys.every((k) => k.indexOf("mcp_") === 0), "every row key of the three class methods starts with mcp_", rowKeys);
  const budgetTest = fileURLToPath(new URL("./test-claude-budget.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [budgetTest], { encoding: "utf8" });
  ok(run.status === 0 && /36 passed, 0 failed/.test(run.stdout), "scripts/test-claude-budget.mjs passes", run.stdout.slice(-200));
  // The file as it was before the connector build. A later, deliberate change of that test updates this value.
  // Updated 2027-01-01 for commit 62b7909d, which added one stub line (helpViewerFeatures: () => []) because the help code gained that call; no check was removed or changed.
  ok(createHash("sha256").update(readFileSync(budgetTest)).digest("hex") === "17e517686bec2f0c68ff63e8487b1829f366205440782e10b3b84023200755f2", "scripts/test-claude-budget.mjs is unchanged by the connector build");
}

T.done();
