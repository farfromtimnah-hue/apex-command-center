// Stage 1 of the connector (2026-12-26): the allow list, the pasted app id,
// merged leads, the staff limit, the access switch (subscription gating of
// main), no send from a calendar entry, and the third database file.
import { readFileSync } from "node:fs";
import { makeWorld, plant, credential, makeDb } from "./fixtures/connector-world.mjs";
import { loadWorker } from "./fixtures/flow-world.mjs";

let passed = 0, failed = 0;
function ok(cond, name, extra) {
  if (cond) { passed++; console.log("PASS  " + name); }
  else { failed++; console.log("FAIL  " + name + (extra === undefined ? "" : "  -> " + (typeof extra === "string" ? extra : JSON.stringify(extra)))); }
}
const ALL = { leads_on: 1, calendar_on: 1, leads_draft: 1, calendar_draft: 1 };
async function world(opts) {
  const w = makeWorld(Object.assign({ db: { full: true } }, opts || {}));
  plant(w.d, ALL);
  await w.ns.direct("mcpb:biz_1").mcpSetGen(0);
  return w;
}
async function call(w, name, args) {
  const r = await w.send({ token: await credential(), body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args || {} } } });
  const out = r.json && r.json.result ? r.json.result.structuredContent : null;
  return { r, out, text: r.text || "", code: out ? (out.error || "ok") : "http " + r.status };
}

// ---- the allow list
{
  const live = loadWorker();
  ok(JSON.stringify(live.MCP_ALLOWED_BUSINESSES) === JSON.stringify(["test-client-temp-001"]), "the live allow list is the sandbox test client and nobody else", live.MCP_ALLOWED_BUSINESSES);
  for (const [label, allow] of [["an empty list", []], ["a list without this business", ["test-client-temp-001"]]]) {
    const w = await world({ allow });
    const c = await call(w, "list_leads_needing_attention");
    ok(c.r.status === 401, label + " refuses a valid credential (401)", c.r.status);
    const d = await call(w, "create_lead", { cliente: "No" });
    ok(d.r.status === 401 && w.d.all("SELECT * FROM gm_leads").length === 0, label + " writes nothing", d.r.status);
  }
}

// ---- the pasted app id
{
  const w = await world();
  const W = w.W;
  ok(W.MCP_PASTED_CLIENT_ID === "apex-claude", "the pasted app id is the fixed one", W.MCP_PASTED_CLIENT_ID);
  const ask = async (id) => w.send({ method: "GET", path: "/oauth/authorize?client_id=" + encodeURIComponent(id) + "&redirect_uri=" + encodeURIComponent("https://claude.ai/api/mcp/auth_callback") +
    "&state=abc&response_type=code&code_challenge=" + "a".repeat(43) + "&code_challenge_method=S256&resource=" + encodeURIComponent("https://mcp.test/mcp") });
  const src = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  ok(!/client_id"?\)? !== MCP_CLIENT_ID|blob\.client_id !== MCP_CLIENT_ID|clientId !== MCP_CLIENT_ID/.test(src), "no check of the app id compares with the one address alone");
  const bad = await ask("apex-claude-2");
  ok(!/claude-approve/.test(JSON.stringify(bad.headers)), "another app id is not sent on to the approval page", bad.status);
}

// ---- merged leads
{
  const w = await world();
  const ins = w.d.raw.prepare("INSERT INTO gm_leads (id, client_id, cliente, estagio, created_at, merged_into_lead_id) VALUES (?, 'biz_1', ?, 'novo_lead', '2026-12-01 10:00:00', ?)");
  ins.run("lead-kept", "Kept Person", null);
  ins.run("lead-gone", "Hidden Copy", "lead-kept");
  let c = await call(w, "list_leads_needing_attention");
  ok(c.code === "ok" && c.text.includes("Kept Person") && !c.text.includes("Hidden Copy"), "a merged away lead is not listed", c.code);
  c = await call(w, "get_lead", { id: "lead-gone" });
  ok(c.code === "not_found", "a merged away lead cannot be read by its id", c.code);
  for (const [name, args] of [["update_lead", { id: "lead-gone", proxima_acao: "x" }], ["add_lead_note", { lead_id: "lead-gone", body: "x" }],
    ["log_lead_follow_up", { lead_id: "lead-gone", method: "Email" }], ["create_calendar_entry", { event_type: "visita", title: "x", event_date: "2027-01-05", lead_id: "lead-gone" }]]) {
    c = await call(w, name, args);
    ok(c.code !== "ok" && /merged into another/.test(c.text), name + " refuses a merged away lead and says why", c.text);
  }
  ok(w.d.all("SELECT * FROM gm_notes").length === 0 && w.d.all("SELECT * FROM gm_lead_contacts").length === 0 && w.d.all("SELECT * FROM gm_events").length === 0 &&
    !w.d.all("SELECT proxima_acao FROM gm_leads WHERE id = 'lead-gone'")[0].proxima_acao, "nothing was written on the hidden copy");

  // ---- no send: a visit added for a lead, with texts switched on in the Worker
  w.env.REMINDER_TEXTS_ENABLED = "1";
  w.env.TWILIO_ACCOUNT_SID = "AC_test"; w.env.TWILIO_AUTH_TOKEN = "test"; w.env.TWILIO_FROM_NUMBER = "+15550000000";
  w.d.raw.prepare("UPDATE gm_leads SET telefone = '8135550100' WHERE id = 'lead-kept'").run();
  const before = w.outbound;
  c = await call(w, "create_calendar_entry", { event_type: "visita", title: "Visit", event_date: "2027-01-05", start_time: "10:00", lead_id: "lead-kept" });
  ok(c.code === "ok" && w.outbound === before, "a visit added for a lead sends nothing", c.code);
  const queued = w.d.all("SELECT name FROM sqlite_master WHERE name = 'reminder_text_queue'").length ? w.d.all("SELECT * FROM reminder_text_queue").length : 0;
  ok(queued === 0, "no text is held for later", queued);
  // The timed text reminder of a client's own entry needs a booking request with a recorded "agreed": there is none.
  ok(w.d.all("SELECT * FROM gm_booking_requests WHERE event_id = ?", c.out.entry_id).length === 0, "the entry has no booking request, so no timed reminder text can follow");

  // ---- the staff limit: the assistant is no person and no login
  const people = () => w.d.all("SELECT COUNT(*) AS n FROM login_people")[0].n + w.d.all("SELECT COUNT(*) AS n FROM client_logins WHERE username <> 'owner1'")[0].n;
  ok(people() === 0, "a connected assistant that has worked has no row among the people or the logins", people());
}
{
  const src = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  const seats = src.slice(src.indexOf("// CHANGE J: seat counting."), src.indexOf("// CHANGE J: seat counting.") + 1500);
  ok(seats.includes("FROM login_people") && !/ai_users|ai_connections/.test(seats), "the seat count reads people only, never the assistant's tables");
  ok(!/(INSERT|UPDATE)[^"]*\b(login_people|client_logins)\b/.test(readFileSync(new URL("../worker/mcp/data.mjs", import.meta.url), "utf8")), "the connector writes no person and no login");
}

// ---- the access switch of a subscription (billing, ended, staff)
for (const source of ["billing", "ended", "staff"]) {
  const w = await world();
  w.d.raw.prepare("INSERT INTO client_access_off (client_id, off_at, off_by, source) VALUES ('biz_1', '2026-12-26T12:00:00Z', 'test', ?)").run(source);
  const c = await call(w, "create_lead", { cliente: "No" });
  ok(c.r.status === 401 && w.d.all("SELECT * FROM gm_leads").length === 0, "access off (" + source + "): refused, nothing written", c.r.status);
}

// ---- the third database file applies on the app's schema
{
  const d = makeDb({ full: true });
  d.raw.exec(readFileSync(new URL("../migrations/2026-12-26_claude_connector_changes.sql", import.meta.url), "utf8"));
  ok(["gm_jobs", "gm_finance", "gm_partners", "gm_roadmap", "gm_base_ouro"].every((t) => d.all("PRAGMA table_info(" + t + ")").filter((c) => c.name === "created_by" || c.name === "updated_by").length === 2), "the five tables gain created_by and updated_by");
  ok(d.all("PRAGMA table_info(ai_changes)").length === 13, "the change table is made");
}

console.log(passed + " passed, " + failed + " failed");
process.exit(failed ? 1 : 0);
