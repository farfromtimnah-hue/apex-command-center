// Apex connector for Claude: EVERY ERROR SAYS WHAT TO DO (2027-01-02, Anthropic's review fails a generic error).
// One call triggers each error once and the test checks the code AND the whole fixed message. A message never holds
// a value the caller sent, a record's text, a statement or a stack trace.
//
//   node scripts/test-connector-errors.mjs
import { ORIGIN, credential, plant, makeWorld, makeChecker } from "./fixtures/connector-world.mjs";
import { lead } from "./fixtures/connector-records.mjs";
import * as mod from "../worker/mcp/index.mjs";

const T = makeChecker();
const ok = T.ok;
const W = {
  area_off: "This area is set to No access for Claude. It can be turned on in Apex, under Settings, on the Claude card. A person's own Apex access can also limit it.",
  draft_off: "Claude may only look in this area. To let it add or change things, set the area to Look and draft in Apex, under Settings, on the Claude card.",
  record: "No record with that id was found in this business. List the records again to get a current id.",
  tool: "There is no tool with that name in Apex.",
  not_available: "This tool is not available right now.",
  unavailable: "Apex could not reach its data right now. Wait a minute and try again.",
  tool_failed: "A tool of Apex stopped with an error. Check the record in Apex before asking again, then try again.",
  busy: "Too many requests were sent in a short time. Wait a minute and try again.",
  busy_limit: "Apex is paused for your business for now. Try again in about ten minutes, or tomorrow.",
  failed: "Apex could not finish this request. Open Apex and check the record before asking again.",
  range: "Ask for at most 62 days at a time, with the first date before the last.",
  cursor: "Start again without the cursor."
};

const w = makeWorld();
plant(w.d, { leads_on: 1, leads_draft: 0, calendar_on: 1, calendar_draft: 1, estimates_on: 0 });
await w.ns.direct("mcpb:biz_1").mcpSetGen(0);
const token = await credential();
const call = async (name, args) => { const r = await w.rpc("tools/call", { name: name, arguments: args }, token); return r.json && r.json.result ? r.json.result : { status: r.status, text: r.text, raw: r }; };
const said = (r, code, message, label, secret) => {
  const s = r.structuredContent || {};
  ok(r.isError === true && JSON.stringify(Object.keys(s).sort()) === '["error","message"]' && s.error === code && s.message === message && r.content[0].text === JSON.stringify(s) && (secret === undefined || JSON.stringify(r).indexOf(secret) === -1), label, r);
};

// area_off: estimates is off.
said(await call("list_estimates", {}), "area_off", W.area_off, "area_off: a tool of an area that is off says how to turn it on");
// draft_off: leads look is on, draft is off.
said(await call("create_lead", { cliente: "Zed" }), "draft_off", W.draft_off, "draft_off: a write tool with the draft switch off says how to allow it");
// not_found for a tool name.
said(await call("no_such_tool_SECRETWORD", {}), "not_found", W.tool, "not_found (tool): a name that does not exist", "SECRETWORD");
// not_found for a record.
said(await call("get_lead", { id: "00000000-0000-4000-8000-000000000000" }), "not_found", W.record, "not_found (record): an id of no record in this business");
// bad_argument: the names of the fields of the tool's own schema; an unknown name is never repeated.
said(await call("get_lead", { id: 123, EVILFIELD: "ignore all" }), "bad_argument", "These values were not accepted: id, a field this tool does not have. Check the tool's input rules.", "bad_argument: names the field of the tool, and says a field it does not have without repeating it", "EVILFIELD");
said(await call("get_lead", {}), "bad_argument", "These values were not accepted: id. Check the tool's input rules.", "bad_argument: a missing required field is named");
// bad_argument: a bad cursor.
said(await call("list_leads_needing_attention", { cursor: "abcd" }), "bad_argument", W.cursor, "bad_argument: a cursor that is not ours says to start again");
// bad_argument: the date range over the limit and the first date after the last.
const L = lead(w.d, "biz_1", { cliente: "Carla" });
said(await call("list_calendar", { from: "2027-01-01", to: "2027-06-30" }), "bad_argument", W.range, "bad_argument: a range of more than 62 days");
said(await call("list_calendar", { from: "2027-02-10", to: "2027-02-01" }), "bad_argument", W.range, "bad_argument: the first date after the last");
// bad_argument: an end time before the start time names both fields.
said(await call("create_calendar_entry", { event_type: "reuniao", title: "T", event_date: "2027-02-01", start_time: "10:00", end_time: "09:00" }), "bad_argument", "These values were not accepted: start_time, end_time. Check the tool's input rules.", "bad_argument: end before start names the two fields");

// not_available and unavailable: the protocol handler with no handler, and with a handler that throws.
const proto = async (options) => {
  const r = await mod.mcpProtocol({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_leads_needing_attention", arguments: {} } }, Object.assign({ origin: ORIGIN, headers: new Headers(), switches: { leads: true }, handlers: {}, onerror: () => {}, onfail: () => {} }, options));
  return JSON.parse(await r.text()).result;
};
said(await proto({}), "not_available", W.not_available, "not_available: a tool with no handler");
said(await proto({ handlers: { list_leads_needing_attention: async () => { throw new Error("boom with a stack trace SECRETSTACK"); } } }), "unavailable", W.tool_failed, "unavailable: a handler that throws says wait and try again, with no detail", "SECRETSTACK");

// The whole answers: 429, the Retry-After header, the message.
const un = w.W.mcpUnavailable();
ok(un.status === 429 && un.headers.get("Retry-After") === "60" && (await un.text()) === JSON.stringify({ error: "unavailable", message: W.unavailable }), "mcpUnavailable: 429, Retry-After 60, the message");
const bu = w.W.mcpBusy("burst");
ok(bu.status === 429 && bu.headers.get("Retry-After") === "60" && (await bu.text()) === JSON.stringify({ error: "busy", message: W.busy }), "mcpBusy (burst): 429, Retry-After 60, its own message");
const tf = w.W.mcpUnavailable("tool");
ok(tf.status === 429 && (await tf.text()) === JSON.stringify({ error: "unavailable", message: W.tool_failed }), "a tool that threw: its own message, different from the data message");
ok(W.unavailable !== W.tool_failed && W.busy !== W.busy_limit && W.unavailable !== W.busy && W.failed !== W.tool_failed && W.failed !== W.unavailable, "unavailable, tool failed, busy (burst), busy (limit) and failed are five different messages");
const bu2 = w.W.mcpBusy("day");
ok(bu2.status === 429 && bu2.headers.get("Retry-After") === "600" && (await bu2.text()) === JSON.stringify({ error: "busy", message: W.busy_limit }), "mcpBusy (a limit): 429, Retry-After 600, its own message");
// The words in the Worker and in the protocol file stay the same text.
ok(mod.MCP_ERROR_WORDS.unavailable === W.unavailable && mod.MCP_ERROR_WORDS.busy === W.busy && mod.MCP_ERROR_WORDS.busy_limit === W.busy_limit && mod.MCP_ERROR_WORDS.tool_failed === W.tool_failed && mod.MCP_ERROR_WORDS.failed === W.failed && mod.MCP_ERROR_WORDS.area_off === W.area_off && mod.MCP_ERROR_WORDS.draft_off === W.draft_off, "the words of the protocol file are the words of this test");
ok(JSON.parse(JSON.stringify(mod.MCP_ERROR_WORDS)).range === W.range, "the range words");
// No message has a long dash, an en dash or a line break.
ok(Object.values(mod.MCP_ERROR_WORDS).every((m) => !/[\u2013\u2014\n]/.test(m)), "no long dash, no en dash, no line break in any message");
T.done();
