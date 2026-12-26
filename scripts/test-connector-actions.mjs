// T20. Apex connector for Claude, actions build: the draft and change actions.
// Each action goes through the real door (credential, counter, full check,
// switches), calls the app's OWN handler as the assistant, writes the app's
// own rows with the assistant's name, writes one log row that names the
// record, and never sends, charges, signs or deletes.
// A temporary database in memory with the app's schema, the real router, no
// network (world.outbound counts any outbound call). No production data.
//
//   node scripts/test-connector-actions.mjs
import { mod, credential, makeWorld, plant, session, API, connectorBlock, makeChecker } from "./fixtures/connector-world.mjs";
import { lead, job, price, uuid } from "./fixtures/connector-records.mjs";

const T = makeChecker();
const ok = T.ok;
const AI = "Claude (AI)";
const LOOK = { leads_on: 1, calendar_on: 1, projects_on: 1, estimates_on: 1, prices_on: 1, invoices_on: 1 };
const DRAFT = { leads_draft: 1, calendar_draft: 1, projects_draft: 1, estimates_draft: 1, invoices_draft: 1 };
const ACTIONS = ["create_lead", "update_lead", "add_lead_note", "log_lead_follow_up", "create_calendar_entry", "add_project_note", "save_estimate_draft", "place_estimate_draft", "create_draft_invoices"];
const tok1 = await credential();
const tok2 = await credential({ businessId: "biz_2", connectionId: "aic_2" });

async function world(one, two) {
  const w = makeWorld();
  plant(w.d, Object.assign({}, one === undefined ? Object.assign({}, LOOK, DRAFT) : one));
  plant(w.d, Object.assign({ biz: "biz_2", conn: "aic_2", user: "aiu_2" }, two === undefined ? Object.assign({}, LOOK, DRAFT) : two));
  await w.ns.direct("mcpb:biz_1").mcpSetGen(0);
  await w.ns.direct("mcpb:biz_2").mcpSetGen(0);
  const send = w.send;
  w.send = function (x) {
    for (const b of ["biz_1", "biz_2"]) { w.ns.state("mcpb:" + b).db.exec("DELETE FROM mcp_counts WHERE kind LIKE 'mcp_min:%' OR kind LIKE 'mcp_calls:%' OR kind LIKE 'mcp_rows_%'"); }
    return send(x);
  };
  return w;
}
async function call(w, token, name, args) {
  const r = await w.rpc("tools/call", { name: name, arguments: args || {} }, token);
  const res = r.json && r.json.result ? r.json.result : null;
  return { r: r, out: res ? res.structuredContent : null, code: res ? (res.isError === true ? res.structuredContent.error : "ok") : "(" + r.status + " " + r.text.slice(0, 200) + ")" };
}
const logRows = (w, biz) => w.d.all("SELECT * FROM ai_action_log WHERE client_id = ? ORDER BY seq", biz);
const lastLog = (w, biz) => { const r = logRows(w, biz); return r[r.length - 1]; };
function docReady(w, biz) {
  w.d.raw.prepare("INSERT OR REPLACE INTO gm_doc_settings (client_id, setup_completed_at, license_numbers) VALUES (?, '2026-12-01 10:00:00', ?)").run(biz, '["CGC123"]');
}

// ---- the registry
{
  const list = mod.MCP_TOOLS.list;
  ok(list.slice(0, 6).every((t) => t.annotations.readOnlyHint === true), "the six read tools come first and stay read only");
  ok(ACTIONS.every((n) => mod.MCP_TOOLS.isWrite(n)) && !mod.MCP_TOOLS.isWrite("get_estimate_drafts") && !mod.MCP_TOOLS.isWrite("list_estimates"), "the nine actions are actions, the reads are not");
  ok(list.filter((t) => mod.MCP_TOOLS.isWrite(t.name)).every((t) => JSON.stringify(t.annotations) === JSON.stringify({ readOnlyHint: false, destructiveHint: ["update_lead", "log_lead_follow_up", "save_estimate_draft", "place_estimate_draft"].includes(t.name), idempotentHint: false, openWorldHint: false })),
    "every action says readOnlyHint false, and destructiveHint true only when it modifies, and nothing else");
  const forbidden = ["delete", "remove", "send", "message", "pay", "refund", "charge", "sign", "setting", "people", "invite", "account"];
  ok(list.every((t) => forbidden.every((w) => t.name.indexOf(w) === -1)), "no tool name holds a forbidden word (delete, send, pay, charge, sign...)");
  const base = { name: "make_things", title: "T", area: "leads", description: "x", inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } };
  const throws = (d) => { try { mod.mcpBuildRegistry([d]); return false; } catch (e) { return true; } };
  ok(!throws(Object.assign({}, base, { effects: ["add"] })), "an action with the effect add and the action hints is accepted");
  for (const e of ["delete", "message_customers", "move_money", "sign_documents", "change_settings", "manage_people", "delete_account"]) {
    ok(throws(Object.assign({}, base, { effects: [e] })), "an action that declares " + e + " makes the registry throw");
  }
  ok(throws(Object.assign({}, base, { effects: ["add"], annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } })), "a destructive action makes the registry throw");
  ok(throws(Object.assign({}, base, { effects: ["add"], area: "prices" })), "an action in the prices area (no draft switch) makes the registry throw");
  ok(throws(Object.assign({}, base, { effects: ["add"], area: "finances" })), "an action in the finances switch makes the registry throw");
  ok(throws(Object.assign({}, base, { effects: ["add", "change"] })), "an action with two effects makes the registry throw");
  ok(throws(Object.assign({}, base)), "a tool with no effect and action hints makes the registry throw (it must be read only)");
  ok(throws(Object.assign({}, base, { name: "send_estimate", effects: ["add"] })), "an action named with send makes the registry throw");
  const upd = list.find((t) => t.name === "update_lead").inputSchema.properties;
  ok(["valor", "vendedor", "material", "mao_de_obra", "comissao", "paused_until", "lost_reason", "parceiro_id"].every((k) => upd[k] === undefined), "update_lead cannot touch money, costs, the salesperson, the pause, the lost reason or the partner");
  ok(JSON.stringify(upd.estagio.enum) === JSON.stringify(["novo_lead", "contato_feito", "visita_agendada", "follow_up", "negociacao"]), "update_lead may move a lead only between open stages: never Closed, Lost or Estimate sent");
}

// ---- switches: an action needs the look switch AND the draft switch of its area
{
  const w = await world(Object.assign({}, LOOK), Object.assign({}, LOOK, DRAFT));
  let c = await call(w, tok1, "create_lead", { cliente: "Ana" });
  ok(c.code === "draft_off", "look on, draft off: the action answers draft_off", c.code);
  ok(w.d.all("SELECT id FROM gm_leads WHERE client_id = 'biz_1'").length === 0, "and no lead was made");
  ok(lastLog(w, "biz_1").result === "draft_off" && lastLog(w, "biz_1").tool === "create_lead", "draft_off writes its log row", lastLog(w, "biz_1"));
  w.d.raw.prepare("UPDATE ai_users SET leads_on = 0, leads_draft = 1 WHERE id = 'aiu_1'").run();
  c = await call(w, tok1, "create_lead", { cliente: "Ana" });
  ok(c.code === "area_off", "draft on but look off: area_off (a draft switch never works alone)", c.code);
  for (const v of [2, "1"]) {
    w.d.raw.prepare("UPDATE ai_users SET leads_on = 1, leads_draft = 0 WHERE id = 'aiu_1'").run();
    try { w.d.raw.prepare("UPDATE ai_users SET leads_draft = ? WHERE id = 'aiu_1'").run(v); } catch (e) { /* the CHECK refuses 2 */ }
    c = await call(w, tok1, "create_lead", { cliente: "Ana" });
    ok(c.code === "draft_off" || (v === "1" && c.code === "ok"), "a draft switch of " + JSON.stringify(v) + " counts only when it is exactly 1", c.code);
  }
  const fresh = w.d.all("SELECT * FROM ai_users WHERE id = 'aiu_2'")[0];
  ok(fresh.leads_draft === 1, "the planted second business has its draft switch on");
  const def = makeWorld();
  plant(def.d, {});
  const row = def.d.all("SELECT * FROM ai_users")[0];
  ok(["invoices_on", "documents_on", "leads_draft", "calendar_draft", "projects_draft", "estimates_draft", "invoices_draft", "documents_draft"].every((k) => row[k] === 0), "every new switch starts at 0 (off by default)");
}

// ---- the lead actions, through the app's own handlers, as the assistant
{
  const w = await world();
  let c = await call(w, tok1, "create_lead", { cliente: "Ana Souza", telefone: "8135550100", proxima_acao: "Call back Tuesday" });
  ok(c.code === "ok" && c.out.done === true && typeof c.out.lead_id === "string", "create_lead makes a lead", c);
  const L = w.d.all("SELECT * FROM gm_leads WHERE id = ?", c.out.lead_id)[0];
  ok(L && L.client_id === "biz_1" && L.cliente === "Ana Souza" && L.estagio === "novo_lead" && (L.vendedor === null || L.vendedor === ""), "the lead is the business's own, in New lead, with no salesperson", L);
  ok(L.created_by === AI, "the lead is stamped as made by Claude (AI)", L && L.created_by);
  let log = lastLog(w, "biz_1");
  ok(log.tool === "create_lead" && log.result === "ok" && log.record_ids === JSON.stringify([c.out.lead_id]) && log.connection_id === "aic_1", "the log row names the tool, ok, the connection and the new lead's id", log);
  ok(!/Ana|8135550100/.test(JSON.stringify(log)), "the log row holds no value the assistant sent");

  c = await call(w, tok1, "update_lead", { id: L.id, estagio: "contato_feito", proxima_acao: "Send photos" });
  ok(c.code === "ok", "update_lead changes an open stage and the next action", c);
  const L2 = w.d.all("SELECT * FROM gm_leads WHERE id = ?", L.id)[0];
  ok(L2.estagio === "contato_feito" && L2.proxima_acao === "Send photos" && L2.updated_by === AI, "the change is saved with updated_by Claude (AI)", L2);
  const hist = w.d.all("SELECT action, field, actor FROM gm_lead_events WHERE lead_id = ?", L.id);
  ok(hist.length >= 2 && hist.every((h) => h.actor === AI), "the lead's own history shows each change by Claude (AI)", hist);
  c = await call(w, tok1, "update_lead", { id: L.id, estagio: "fechado" });
  ok(c.code === "bad_argument", "update_lead to Closed is refused by the schema", c.code);
  c = await call(w, tok1, "update_lead", { id: L.id, valor: 50000 });
  ok(c.code === "bad_argument", "update_lead with money is refused by the schema", c.code);

  c = await call(w, tok1, "add_lead_note", { lead_id: L.id, body: "Customer wants a pool by June." });
  ok(c.code === "ok" && w.d.all("SELECT created_by FROM gm_notes WHERE id = ?", c.out.note_id)[0].created_by === AI, "add_lead_note writes a note signed Claude (AI)", c);
  log = lastLog(w, "biz_1");
  ok(log.record_ids === JSON.stringify([L.id, c.out.note_id]), "its log row names the lead and the note", log.record_ids);

  c = await call(w, tok1, "log_lead_follow_up", { lead_id: L.id, method: "Phone call", result: "Answered", notes: "Booked a visit" });
  ok(c.code === "ok" && w.d.all("SELECT logged_by FROM gm_lead_contacts WHERE id = ?", c.out.follow_up_id)[0].logged_by === AI, "log_lead_follow_up records the contact, logged by Claude (AI)", c);
  c = await call(w, tok1, "log_lead_follow_up", { lead_id: L.id, method: "Carrier pigeon" });
  ok(c.code === "bad_argument", "a method that is not one of the app's is refused", c.code);

  // Another business's lead: the app's own check refuses it, nothing is written.
  const other = lead(w.d, "biz_2", { cliente: "Other" });
  const before = w.d.all("SELECT COUNT(*) AS n FROM gm_notes")[0].n;
  c = await call(w, tok1, "add_lead_note", { lead_id: other.id, body: "x" });
  ok(c.code === "rejected" && w.d.all("SELECT COUNT(*) AS n FROM gm_notes")[0].n === before, "a note on another business's lead is rejected and writes nothing", c);
  c = await call(w, tok1, "update_lead", { id: other.id, proxima_acao: "x" });
  ok(c.code === "rejected" && w.d.all("SELECT proxima_acao FROM gm_leads WHERE id = ?", other.id)[0].proxima_acao !== "x", "a change to another business's lead is rejected", c.code);
  ok(lastLog(w, "biz_1").result === "rejected", "a rejected action writes its log row with result rejected");
  ok(c.out.reason && c.out.reason.source === "record", "the app's reason comes back inside the untrusted wrapper", c.out);
  ok(w.outbound === 0, "no lead action made an outbound call");
}

// ---- calendar and projects
{
  const w = await world();
  const L = lead(w.d, "biz_1", { cliente: "Bia" });
  const J = job(w.d, "biz_1");
  let c = await call(w, tok1, "create_calendar_entry", { event_type: "visita_tecnica", title: "Measure the yard", event_date: "2026-12-15", start_time: "09:00", end_time: "10:00", lead_id: L.id });
  ok(c.code === "ok", "create_calendar_entry adds an entry tied to a lead", c);
  const E = w.d.all("SELECT * FROM gm_events WHERE id = ?", c.out.entry_id)[0];
  ok(E && E.client_id === "biz_1" && E.lead_id === L.id && E.created_by === AI && E.updated_by === AI, "the entry is the business's, made by Claude (AI)", E);
  ok(w.outbound === 0, "a calendar entry for a lead sends no text (no outbound call)");
  c = await call(w, tok1, "create_calendar_entry", { event_type: "visita", title: "x", event_date: "2026-12-15", start_time: "11:00", end_time: "10:00" });
  ok(c.code === "bad_argument", "an end before the start is refused", c.code);
  const J2 = job(w.d, "biz_2");
  c = await call(w, tok1, "create_calendar_entry", { event_type: "visita", title: "x", event_date: "2026-12-15", project_id: J2.id });
  ok(c.code === "rejected", "an entry tied to another business's project is rejected by the app's own check", c.code);
  c = await call(w, tok1, "add_project_note", { project_id: J.id, body: "Tile delivery confirmed" });
  ok(c.code === "ok" && w.d.all("SELECT created_by, parent_type FROM gm_notes WHERE id = ?", c.out.note_id)[0].created_by === AI, "add_project_note writes a project note signed Claude (AI)", c);
}

// ---- the estimate built with the owner: partial, resumed, then placed as a draft
{
  const w = await world(Object.assign({}, LOOK, DRAFT, { finances_on: 0 }));
  const L = lead(w.d, "biz_1", { cliente: "Carla" });
  const P = price(w.d, "biz_1", { item: "Paver patio", price: 12.5, unit: "sq ft" });
  let c = await call(w, tok1, "save_estimate_draft", { lead_id: L.id });
  ok(c.code === "ok" && c.out.saved === true && typeof c.out.draft_id === "string" && c.out.ready === false, "a draft with only the lead is accepted and saved", c);
  const id = c.out.draft_id;
  ok(c.out.missing.map((m) => m.field).join(",") === "job_name,options,schedule" && c.out.missing.every((m) => typeof m.question === "string" && m.question.length > 10), "it lists what is missing, each with the question to ask the owner", c.out.missing);
  ok(c.out.owner_setup_missing && c.out.owner_setup_missing.field === "document_settings", "it says the owner's own setup (license number) is missing too", c.out);
  ok(w.d.all("SELECT COUNT(*) AS n FROM gm_estimates")[0].n === 0, "nothing is in the app's estimates yet");

  c = await call(w, tok1, "place_estimate_draft", { draft_id: id });
  ok(c.code === "rejected" && Array.isArray(c.out.missing) && c.out.missing.length === 3, "placing an incomplete draft is rejected with the missing list", c);

  c = await call(w, tok1, "save_estimate_draft", { draft_id: id, job_name: "Back patio", customer_address: "12 Palm St, Tampa FL",
    options: [{ items: [{ item_name: "Paver patio", pricing_id: P.id, qty: 300 }, { item_name: "Haul away" }] }], schedule: [{ label: "At signing", pct: 50 }, { label: "Done", pct: 40 }],
    sources: [{ field: "customer_address", source: "County property search, public record" }] });
  ok(c.code === "ok" && c.out.draft_id === id && c.out.lines === 2, "the same draft is resumed and gets the job, the address and two lines", c);
  ok(c.out.missing.map((m) => m.field).join(",") === "options[0].items[1].rate_cents,schedule" && /90%/.test(c.out.missing[1].question), "still missing: the price of the line with no price list item, and payment steps that add up to 90%", c.out.missing);
  ok(c.out.sources_noted === 1, "the source of the address is kept");
  c = await call(w, tok1, "get_estimate_drafts", {});
  ok(c.code === "ok" && c.out.drafts.length === 1 && c.out.drafts[0].draft_id === id && c.out.drafts[0].missing === 2, "get_estimate_drafts lists the open draft to continue", c);
  c = await call(w, tok1, "get_estimate_drafts", { draft_id: id });
  ok(c.code === "ok" && c.out.draft_id === id && c.out.untrusted_text.some((u) => u.field === "job_name" && u.source === "record"), "one draft comes back with its text inside untrusted_text", c.out);

  c = await call(w, tok1, "save_estimate_draft", { draft_id: id, options: [{ items: [{ item_name: "Paver patio", pricing_id: P.id, qty: 300 }, { item_name: "Haul away", rate_cents: 40000 }] }], schedule: [{ label: "At signing", pct: 50 }, { label: "Done", pct: 50 }] });
  ok(c.code === "ok" && c.out.missing.length === 0 && c.out.ready === false, "nothing is missing, but the owner's setup still blocks it", c.out);
  c = await call(w, tok1, "place_estimate_draft", { draft_id: id });
  ok(c.code === "rejected" && w.d.all("SELECT COUNT(*) AS n FROM gm_estimates")[0].n === 0, "the app's own check refuses it until the owner finishes the document settings", c);

  docReady(w, "biz_1");
  c = await call(w, tok1, "place_estimate_draft", { draft_id: id });
  ok(c.code === "ok" && c.out.status === "draft" && typeof c.out.estimate_id === "string", "with the setup done, the draft becomes a draft estimate in Apex", c);
  const est = w.d.all("SELECT * FROM gm_estimates WHERE id = ?", c.out.estimate_id)[0];
  ok(est && est.client_id === "biz_1" && est.status === "draft" && est.created_by === AI && est.lead_id === L.id && est.sent_at === null, "it is the business's, status draft, made by Claude (AI), never sent", est);
  ok(/County property search/.test(est.internal_notes || "") && !/County property search/.test(est.customer_notes || ""), "where a value came from is in the internal notes, not the customer's");
  const items = w.d.all("SELECT i.item_name, i.rate_cents FROM gm_estimate_items i WHERE i.estimate_id = ? AND i.option_id NOT LIKE 'replaced:%' ORDER BY i.sort_order", est.id);
  ok(items.length === 2 && items[0].rate_cents === 1250 && items[1].rate_cents === 40000, "a price list line with no price given takes the price list's price (finances off: the assistant never saw it)", items);
  ok(!JSON.stringify(c.out).match(/1250|12\.5|40000/), "with finances off, the answer holds no money");
  ok(Array.isArray(c.out.owner_next_steps) && c.out.owner_next_steps.some((s) => /contract/.test(s)), "the answer tells the owner the steps that stay theirs (send, contract, signing)");
  ok(lastLog(w, "biz_1").record_ids === JSON.stringify([id, est.id]), "the log row names the draft and the estimate", lastLog(w, "biz_1").record_ids);
  c = await call(w, tok1, "place_estimate_draft", { draft_id: id });
  ok(c.code === "rejected" && c.out.placed_estimate_id === est.id && w.d.all("SELECT COUNT(*) AS n FROM gm_estimates")[0].n === 1, "placing it twice is rejected and makes no second estimate", c.out);
  c = await call(w, tok1, "save_estimate_draft", { draft_id: id, job_name: "x" });
  ok(c.code === "rejected", "a placed draft is never changed again");
  c = await call(w, tok2, "get_estimate_drafts", { draft_id: id });
  ok(c.code === "not_found", "another business cannot see the draft", c.code);
  c = await call(w, tok2, "save_estimate_draft", { lead_id: L.id });
  ok(c.code === "not_found", "another business cannot start a draft on this lead", c.code);
  ok(w.outbound === 0, "nothing in the estimate flow made an outbound call");

  // The customer accepted (set here by hand, as the app's accept would), and the project exists:
  // the draft invoices come from the accepted estimate, drafts only, nothing sent or charged.
  const opt = w.d.all("SELECT id FROM gm_estimate_options WHERE estimate_id = ? AND tier NOT LIKE 'replaced:%'", est.id)[0];
  w.d.raw.prepare("UPDATE gm_estimates SET status = 'accepted', accepted_option_id = ?, accepted_at = '2026-12-07 15:00:00' WHERE id = ?").run(opt.id, est.id);
  const J = job(w.d, "biz_1", { lead_id: L.id });
  c = await call(w, tok1, "create_draft_invoices", { project_id: J.id });
  ok(c.code === "ok" && c.out.invoices.length === 2 && c.out.invoices.every((i) => i.status === "draft" && typeof i.invoice_id === "string"), "create_draft_invoices makes one draft invoice per payment step", c);
  const inv = w.d.all("SELECT status, created_by, sent_at FROM gm_invoices WHERE job_id = ?", J.id);
  ok(inv.length === 2 && inv.every((i) => i.status === "draft" && i.created_by === AI && !i.sent_at), "the invoices are drafts made by Claude (AI), never sent", inv);
  ok(c.out.invoices.every((i) => i.amount_cents === undefined), "finances off: the invoice amounts are not in the answer");
  ok(!w.d.statements.some((x) => /INSERT INTO gm_payments|UPDATE gm_invoices SET status = 'sent'/i.test(x)), "no payment was recorded and no invoice was marked sent");
  c = await call(w, tok1, "create_draft_invoices", { project_id: J.id });
  ok(c.code === "rejected", "asking twice: the app's own refusal (invoices already made)", c.code);
  ok(w.outbound === 0, "no outbound call");
}

// ---- invoices: drafts only
{
  const w = await world();
  const J = job(w.d, "biz_1");
  let c = await call(w, tok1, "create_draft_invoices", { project_id: J.id });
  ok(c.code === "rejected", "a project with no accepted estimate: the app's own refusal comes back as rejected", c);
  ok(w.d.all("SELECT COUNT(*) AS n FROM gm_invoices")[0].n === 0, "and no invoice was made");
}

// ---- every action writes only through the app's handlers: no delete, nothing sent
{
  const w = await world();
  const L = lead(w.d, "biz_1");
  await call(w, tok1, "create_lead", { cliente: "Z" });
  await call(w, tok1, "update_lead", { id: L.id, proxima_acao: "y" });
  await call(w, tok1, "add_lead_note", { lead_id: L.id, body: "z" });
  ok(!w.d.statements.some((s) => /^\s*DELETE\b/i.test(s) && !/ai_action_log/.test(s)), "no action ran a DELETE");
  ok(!w.d.writes().some((s) => /gm_estimates|gm_invoices|gm_contracts|gm_change_orders|gm_payments|stripe/i.test(s)), "lead actions touched no estimate, invoice, contract or payment table");
  ok(w.outbound === 0, "no outbound call");
  const s = w.W.MCP_ACTION_ENV_CUT || null;
  ok(s === null || ["TWILIO_AUTH_TOKEN", "STRIPE_SECRET_KEY", "TELEGRAM_BOT_TOKEN", "RESEND_API_KEY", "REMINDER_TEXTS_ENABLED"].every((k) => s.test(k)), "the action's env never carries a sending or charging binding");
}

// ---- the net: an action that reads more than a read tool may (the workerd proof found
// log_lead_follow_up on a lead with 200 contacts read 210 rows and paused the business for the day)
{
  // The local D1 of the proof reported 210 rows for the app's count of the lead's contacts: the same here.
  const w = makeWorld({ db: { rowsRead: (sql) => (/FROM gm_lead_contacts WHERE lead_id = \?$/.test(sql.trim()) ? 210 : undefined) } });
  plant(w.d, Object.assign({}, LOOK, DRAFT));
  await w.ns.direct("mcpb:biz_1").mcpSetGen(0);
  const L = lead(w.d, "biz_1");
  for (let i = 0; i < 80; i++) { w.d.raw.prepare("INSERT INTO gm_lead_contacts (id, lead_id, client_id, method, logged_by) VALUES (?, ?, 'biz_1', 'Phone call', 'Pat')").run(uuid(), L.id); }
  let c = await call(w, tok1, "log_lead_follow_up", { lead_id: L.id, method: "Phone call" });
  const paused = w.ns.state("mcpb:biz_1").db.prepare("SELECT kind FROM mcp_counts WHERE kind LIKE 'mcp_paused:%'").all();
  ok(c.code === "ok" && paused.length === 0, "an action that reads over 200 rows (under its own cap) does not pause the business", { code: c.code, paused: paused });
  c = await call(w, tok1, "create_lead", { cliente: "Next" });
  ok(c.code === "ok", "and the next call is answered", c.code);
  const src = connectorBlock();
  ok(/isAction \? MCP_LIMITS\.rowCaps\.toolAction\[0\] : MCP_LIMITS\.rowsPerCall\)/.test(src) && /var limit = typeof most === "number" && most > 0 \? most : MCP_LIMITS\.rowsPerCall;/.test(src), "only an action gets its own net; read tools and refresh keep rowsPerCall");
}

// ---- the owner's save: a draft switch never stands alone
{
  const w = makeWorld();
  plant(w.d, { gen: 1 });
  await w.ns.direct("mcpb:biz_1").mcpSetGen(1);
  const token = session(w.d, "biz_1", "owner1", 60);
  const save = (body) => w.send({ origin: API, method: "PUT", path: "/api/clients/biz_1/claude/controls", body: body, token: token });
  const row = () => w.d.all("SELECT * FROM ai_users WHERE id = 'aiu_1'")[0];
  let r = await save({ estimates_draft: true });
  ok(r.status === 200 && row().estimates_on === 1 && row().estimates_draft === 1, "turning a draft switch on turns its look switch on with it", [r.status, r.text]);
  r = await save({ estimates: false });
  ok(r.status === 200 && row().estimates_on === 0 && row().estimates_draft === 0, "turning a look switch off turns its draft switch off with it", [r.status, r.text]);
  r = await save({ leads: false, leads_draft: true });
  ok(r.status === 400 && row().leads_on === 0 && row().leads_draft === 0, "look off and draft on in one save is refused and changes nothing", [r.status, r.text]);
  r = await save({ prices_draft: true });
  ok(r.status === 400, "prices has no draft switch: refused", r.status);
  r = await save({ finances_draft: true });
  ok(r.status === 400, "finances has no draft switch: refused", r.status);
  r = await save({ invoices_draft: true, leads: true });
  ok(r.status === 200 && row().invoices_on === 1 && row().invoices_draft === 1 && row().leads_on === 1 && row().leads_draft === 0, "invoices drafts and leads look in one save", [r.status, row()]);
  const log = w.d.all("SELECT arg_names FROM ai_action_log WHERE client_id = 'biz_1' AND tool = 'controls' ORDER BY seq");
  ok(log.length === 3 && log[0].arg_names === '["estimates_draft"]' && log[2].arg_names === '["invoices_draft","leads"]', "the controls log rows name the keys the owner sent, not the ones added", log);
}

T.done();
