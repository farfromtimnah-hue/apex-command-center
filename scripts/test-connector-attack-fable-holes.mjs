// Apex connector for Claude, Build A: THE INDEPENDENT ATTACK RUN (2026-12-29), THE OPEN ITEMS.
// Each check in this file states the SAFE behaviour. A check that FAILS is an open item this run proved on the code
// of Build A (head a386e6f3). When an item is fixed its check passes; nothing here is to be loosened or removed.
// The defenses that held are in scripts/test-connector-attack-fable.mjs.
//   X1 (limits, low): the owner signed in two ways is counted as two people (10 requests a day, not 5).
//   X2 (no outbound, KNOWN OPEN, not reachable from a tool today): Workers AI, the PDF browser and the image service
//      are still handed to an action and the functions that use them do not refuse on the flag.
//   X3 (estimates, NOT BUILT in Build A, planned for Build C): a 0 dollar standard line does not count as missing.
//   X4 (log, KNOWN): the disconnect log line names nobody and no number.
// The real router, the real counter class, the app's schema in a database in memory. No network, made up people only.
//
//   node scripts/test-connector-attack-fable-holes.mjs
import { readFileSync } from "node:fs";
import { ORIGIN, KEY, API, mod, clock, today, credential, plant, makeWorld, makeDb, startFlow, connectApp, plantBusiness, plantLogin, workerSrc, CODE_APP, makeChecker } from "./fixtures/connector-world.mjs";
import { lead } from "./fixtures/connector-records.mjs";

const T = makeChecker();
const ok = T.ok;
const PERMS = ["migrations/2026-12-16_client_files.sql", "migrations/2026-12-26_claude_connector_assistants.sql"];
function world() {
  const d = makeDb();
  PERMS.forEach((f) => d.raw.exec(readFileSync(new URL("../" + f, import.meta.url), "utf8")));
  const w = makeWorld({ d: d });
  w.A = plantBusiness(d);
  const token = plantLogin(d, "biz_1", "partner-pat", "partner", "Pat Partner");
  d.raw.prepare("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status, accepted_at) VALUES ('person-pat', 'biz_1', 'partner', 'Pat Partner', '+18135554001', 'partner-pat', 'active', '2026-12-01')").run();
  w.pat = { token: token };
  return w;
}
const api = (w, who, method, path, body) => w.send(Object.assign({ origin: API, method: method, path: path }, typeof who === "string" ? { token: who } : { session: who }, body === undefined ? {} : { body: body }));

// ======================================================================
// X1. FIVE REQUESTS A DAY FOR ONE PERSON. The owner is one person however they sign in (the connector's own rule for
// connections: SAME_PERSON in worker/mcp/data.mjs). The count of requests uses the sign in instead.
// ======================================================================
{
  const w = world();
  const ask = async (who) => { const f = await startFlow(w); return api(w, who, "POST", "/api/claude/requests", { p: f.p, g: f.g }); };
  const got = [];
  for (let i = 0; i < 6; i++) { got.push((await ask(w.A.token)).status); }
  ok(got.join() === "200,200,200,200,200,429", "(the owner, signed in with the sign in name, is stopped after 5 requests)", got);
  const more = [];
  for (let i = 0; i < 6; i++) { more.push((await ask(w.A.google())).status); }
  const rows = w.ns.rows("mcpb:biz_1").filter((x) => /^mcp_req/.test(x.kind));
  ok(more.every((s) => s === 429), "X1. the same owner, now signed in with Google, is still stopped that day (one person, 5 requests)", { answers: more, counts: rows });
  ok(rows.filter((x) => /^mcp_reqp:/.test(x.kind)).length === 1, "X1. the counter holds ONE count for the owner, not one for each way of signing in", rows);
}

// ======================================================================
// X2. WORKERS AI, THE PDF BROWSER AND THE IMAGE SERVICE (known open from the review of 2026-12-29).
// Today no tool call can reach them (proved in the other file, D3). These checks are the second wall, which is not built.
// ======================================================================
{
  const w = makeWorld();
  plant(w.d, { leads_on: 1, leads_draft: 1 });
  await w.ns.direct("mcpb:biz_1").mcpSetGen(0);
  const cred = await mod.mcpVerify(await credential(), [KEY], "a", Math.floor(clock.now / 1000));
  const data = mod.mcpData(w.env, cred, ORIGIN, { statements: w.W.MCP_LIMITS.statements.toolAction, readCap: w.W.MCP_LIMITS.rowCaps.toolAction[0] });
  const env = Object.assign({}, w.env, { AI: { run: async function () { return {}; } }, BROWSER: { fetch: async function () { return new Response(""); } }, IMAGES: { input: function () { return {}; } } });
  let seen = null;
  await w.W.mcpActionCall(env, data, "biz_1", async function (id, request, actionEnv) { seen = Object.keys(actionEnv); return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }); }, "gm/none", {}, [], { role: "client", key: "owner1", perms: null });
  ok(seen && seen.indexOf("MCP_NO_OUTBOUND") !== -1, "(the action ran and its settings carry the flag)", seen);
  ok(seen && ["AI", "BROWSER", "IMAGES"].every((k) => seen.indexOf(k) === -1), "X2. the copy of the settings an action gets carries no AI, BROWSER or IMAGES binding", seen && seen.filter((k) => ["AI", "BROWSER", "IMAGES"].indexOf(k) !== -1));
  // The functions that use those three services, found by script, and whether each refuses on the flag in its first statement.
  const CODE = workerSrc.replace(/^[ \t]*\/\/[^\n]*$/gm, "").replace(/([;{},)])[ \t]*\/\/[^\n]*$/gm, "$1");
  const lines = CODE.split("\n");
  const fns = new Map();
  let cur = null;
  lines.forEach((line) => {
    const m = /^(?:async )?function ([A-Za-z0-9_$]+)\(/.exec(line);
    if (m) { cur = { name: m[1], body: [] }; fns.set(m[1], cur); } else if (/^\S/.test(line) && !/^\}/.test(line)) { cur = null; }
    if (cur) { cur.body.push(line); }
  });
  const guarded = (name) => { const b = fns.get(name).body.join("\n"); return /^if \((env|cfg) && \1\.MCP_NO_OUTBOUND === "1"\) \{ (return|throw) /.test(b.slice(b.indexOf("{") + 1).replace(/^\s+/, "")); };
  const users = [...fns.keys()].filter((n) => fns.get(n).body.some((l) => /\.AI\b|\.IMAGES\b|\.BROWSER\b|puppeteer\.launch/.test(l.replace(/"(?:[^"\\]|\\.)*"/g, '""'))));
  const open = users.filter((n) => !guarded(n));
  ok(users.length >= 7 && users.indexOf("docPdfLaunch") !== -1 && users.indexOf("taskVoiceTranscribe") !== -1 && users.indexOf("sellerWalletImages") !== -1, "(the script found the functions that use Workers AI, the browser or the image service: " + users.join(", ") + ")");
  ok(open.length === 0, "X2. every function that uses Workers AI, the PDF browser or the image service refuses on the flag in its first statement", open);
}

// ======================================================================
// X3. A 0 DOLLAR STANDARD LINE COUNTS AS MISSING (the brief of Build C says this is also closed in the existing draft tools).
// ======================================================================
{
  const w = makeWorld();
  plant(w.d, { leads_on: 1, leads_draft: 1, estimates_on: 1, estimates_draft: 1, prices_on: 1, finances_on: 1 });
  await w.ns.direct("mcpb:biz_1").mcpSetGen(0);
  w.d.raw.prepare("INSERT OR REPLACE INTO gm_doc_settings (client_id, setup_completed_at, license_numbers) VALUES ('biz_1', '2026-12-01 10:00:00', ?)").run('["CGC123"]');
  const token = await credential();
  const call = async (name, args) => { const r = await w.rpc("tools/call", { name: name, arguments: args }, token); return r.json && r.json.result ? r.json.result : { status: r.status, text: r.text }; };
  const L = lead(w.d, "biz_1", { cliente: "Carla" });
  const base = { lead_id: L.id, job_name: "Roof", schedule: [{ label: "Done", pct: 100 }] };
  for (const [label, line] of [["a standard line priced 0", { item_name: "Whole roof", qty: 1, rate_cents: 0, line_type: "standard" }], ["a line priced 0 with no kind given (the app treats it as standard)", { item_name: "Whole roof", qty: 1, rate_cents: 0 }]]) {
    const saved = await call("save_estimate_draft", Object.assign({}, base, { options: [{ items: [line] }] }));
    const s = saved.structuredContent || {};
    ok(saved.isError !== true && s.ready === false && Array.isArray(s.missing) && s.missing.some((m) => /rate_cents/.test(m.field)), "X3. save_estimate_draft with " + label + ": not ready, and the price of that line is asked for", { ready: s.ready, missing: s.missing });
    const placed = await call("place_estimate_draft", { draft_id: s.draft_id });
    const made = w.d.all("SELECT id FROM gm_estimates WHERE client_id = 'biz_1'").length;
    ok(placed.isError === true && made === 0, "X3. place_estimate_draft refuses that draft: no estimate with a 0 dollar standard line is put into Apex", { answer: placed.structuredContent, estimates_made: made });
    w.d.raw.exec("DELETE FROM gm_estimate_items; DELETE FROM gm_estimate_options; DELETE FROM gm_estimates; DELETE FROM ai_estimate_drafts");
  }
  // (control) A line that is MEANT to be free is not missing: included, or an allowance.
  const free = await call("save_estimate_draft", Object.assign({}, base, { options: [{ items: [{ item_name: "Roof", qty: 1, rate_cents: 100000 }, { item_name: "Cleanup", qty: 1, rate_cents: 0, line_type: "included" }] }] }));
  ok(free.isError !== true && free.structuredContent.ready === true, "(control) an included line at 0 dollars beside a priced line is ready", free.structuredContent);
}

// ======================================================================
// X4. THE DISCONNECT LOG LINE says who pressed it and how many connections ended.
// ======================================================================
{
  const w = world();
  for (const [who, over] of [[w.A.token, undefined], [w.A.token, CODE_APP], [w.pat.token, undefined]]) { const c = await connectApp(w, who, over); if (c.failed) { throw new Error("connect failed: " + c.failed); } }
  const r = await api(w, w.A.token, "DELETE", "/api/clients/biz_1/claude/connection?everyone=1");
  const row = w.d.all("SELECT * FROM ai_action_log WHERE client_id = 'biz_1' AND tool = 'disconnect'")[0] || {};
  const text = JSON.stringify(row);
  ok(r.status === 200 && w.d.all("SELECT id FROM ai_connections WHERE client_id = 'biz_1' AND revoked_at IS NULL").length === 0, "(the owner's disconnect everyone ended all three connections)", r.text);
  ok(/owner1|owner|client/.test(JSON.stringify([row.arg_names, row.record_ids, row.oauth_client, row.connection_id, row.ai_user_id, row.error_code])), "X4. the disconnect line names who pressed it", text);
  ok(/\b3\b/.test(JSON.stringify([row.arg_names, row.record_ids, row.result, row.rows_written])) || (typeof row.record_ids === "string" && JSON.parse(row.record_ids).length === 3), "X4. the disconnect line says how many connections ended (3), or names them", text);
}

void today;
T.done();
