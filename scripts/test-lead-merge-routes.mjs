// Lead card redesign, phase 1: related, merge, unmerge, same-customer and not-duplicate.
//
//   node scripts/test-lead-merge-routes.mjs
//
// The real handlers run against an in-memory SQLite that has the LIVE definitions (with their unique
// indexes) of every table a merge moves rows in. Each route: 401 not signed in, 403 another business,
// 400 bad input, 404 a lead that is not there, 403 a seller on a lead that is not theirs.
import { makeDb, loadWorker, makeStubs, mkReq, USERS, workerSrc } from "./fixtures/lead-reason-harness.mjs";

let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + " got " + JSON.stringify(actual)));
};
const state = { user: USERS.owner };
const database = makeDb({ live: true });
const W = loadWorker(makeStubs(state));
const env = { DB: database.DB };
const q = (sql, ...a) => database.q(sql, ...a);
const BASE = "https://w.example/api/clients/c1/gm/leads/";

let n = 0;
const seed = (id, over) => {
  const row = Object.assign({ id, client_id: "c1", cliente: "Maria Silva", estagio: "novo_lead", vendedor: "Ana Lima", data_lead: "2026-12-01 09:00",
    updated_at: "2026-12-01 09:00:00", created_at: "2026-12-01 09:00:00" }, over || {});
  if (row.telefone && row.phone_key === undefined) { row.phone_key = W.gmPhoneKey(row.telefone); }
  if (row.spouse_phone && row.spouse_phone_key === undefined) { row.spouse_phone_key = W.gmPhoneKey(row.spouse_phone); }
  if (row.email && row.email_key === undefined) { row.email_key = W.gmEmailKey(row.email); }
  const k = Object.keys(row);
  database.raw.prepare("INSERT INTO gm_leads (" + k.join(",") + ") VALUES (" + k.map(() => "?").join(",") + ")").run(...k.map((x) => row[x]));
};
const lead = (id) => q("SELECT * FROM gm_leads WHERE id = ?", id)[0];
const evs = (id) => q("SELECT action, field, old_value, new_value FROM gm_lead_events WHERE lead_id = ? ORDER BY rowid", id);
const call = async (fn, user, leadId, body, cid, extra) => {
  state.user = user;
  if (typeof W[fn] !== "function") { return { status: "no handler " + fn, body: {} }; }
  const res = await W[fn](cid || "c1", leadId, mkReq(body === undefined ? {} : body, {}, BASE + leadId + (extra || "")), env);
  return { status: res.status, body: await res.json() };
};
const related = (id, user, cid) => call("handleGetGmLeadRelated", user === undefined ? USERS.owner : user, id, {}, cid, "/related");
const merge = (id, other, user, cid) => call("handlePostGmLeadMerge", user === undefined ? USERS.owner : user, id, { other_lead_id: other }, cid, "/merge");
const unmerge = (id, body, user, cid) => call("handlePostGmLeadUnmerge", user === undefined ? USERS.owner : user, id, body || {}, cid, "/unmerge");
const same = (id, other, user, cid) => call("handlePostGmLeadSameCustomer", user === undefined ? USERS.owner : user, id, { other_lead_id: other }, cid, "/same-customer");
const notDup = (id, other, user, cid) => call("handlePostGmLeadNotDuplicate", user === undefined ? USERS.owner : user, id, { other_lead_id: other }, cid, "/not-duplicate");

// ================= related =================
seed("A", { telefone: "(407) 555-0142", email: "maria@example.com" });
seed("A-phone", { cliente: "Same phone", telefone: "+1 407 555 0142" });
seed("A-mail", { cliente: "Same mail", email: "MARIA@example.com" });
seed("A-spouse", { cliente: "Spouse number matches", spouse_phone: "407-555-0142" });
seed("A-done", { cliente: "Past job", telefone: "4075550142", estagio: "fechado", valor: 8000, data_lead: "2025-06-01 10:00", origem: "Thumbtack" });
seed("A-lost", { cliente: "Lost one", telefone: "4075550142", estagio: "perdido" });
seed("A-merged", { cliente: "Merged copy", telefone: "4075550142", merged_into_lead_id: "A-phone", merged_at: "2026-12-02" });
seed("A-other", { cliente: "Other business", client_id: "c2", telefone: "4075550142", estagio: "fechado" });
seed("A-nomatch", { cliente: "Nobody", telefone: "3215559999", email: "other@example.com" });
seed("A-bruno", { cliente: "Bruno's lead", telefone: "4075550142", vendedor: "Bruno" });
database.raw.prepare("INSERT INTO gm_jobs (id, client_id, lead_id, obra, job_name) VALUES ('J-done','c1','A-done','Past job','Pool 2025')").run();

let r = await related("A", null);
t("related: not signed in is 401", r.status, 401);
r = await related("A", USERS.otherOwner);
t("related: an owner of another business is 403", r.status, 403);
r = await related("nope");
t("related: an unknown lead is 404", r.status, 404);
r = await related("A-bruno", USERS.seller);
t("related: a seller on a lead that is not theirs is 403", r.status, 403);
r = await related("A");
t("related: 200", r.status, 200);
const dupIds = (r.body.duplicates || []).map((d) => d.id).sort();
t("related: duplicates match by phone, spouse phone or email, live only, same business only, not merged, not itself",
  dupIds, ["A-bruno", "A-mail", "A-phone", "A-spouse"]);
t("related: past work is the closed matching lead, with its project", (r.body.past_work || []).map((p) => [p.id, p.name, p.stage, p.value, p.project_id, p.project_name]),
  [["A-done", "Past job", "fechado", 8000, "J-done", "Pool 2025"]]);
const d0 = (r.body.duplicates || []).find((d) => d.id === "A-phone") || {};
t("related: a duplicate carries only what the banner needs", Object.keys(d0).sort(), ["date", "id", "match", "name", "source", "sources", "stage", "value"]);
t("related: how it matched", (r.body.duplicates || []).map((d) => d.id + ":" + d.match).sort(), ["A-bruno:phone", "A-mail:email", "A-phone:phone", "A-spouse:phone"]);
t("related: nothing from the other business or the merged copy", JSON.stringify(r.body).includes("Other business") || JSON.stringify(r.body).includes("Merged copy"), false);
r = await related("A", USERS.seller);
t("related: a seller on their own lead sees only their own matching leads", [r.status, (r.body.duplicates || []).map((d) => d.id).sort(), (r.body.past_work || []).length], [200, ["A-mail", "A-phone", "A-spouse"], 1]);
// a lead with empty keys
seed("E1", { cliente: "No phone no email" });
r = await related("E1");
t("related: a lead with no phone and no email has none (200)", [r.status, r.body.duplicates, r.body.past_work], [200, [], []]);
// keys not backfilled yet: the lead's own phone is read from its telefone
seed("N1", { cliente: "Not backfilled", telefone: "(407) 555-0142", phone_key: null });
r = await related("N1");
t("related: a lead whose keys are not backfilled yet still matches", (r.body.duplicates || []).map((d) => d.id).includes("A-phone"), true);

// not-duplicate and same-customer hide a match
r = await notDup("A", "A-phone", null);
t("not-duplicate: not signed in is 401", r.status, 401);
r = await notDup("A", "A-phone", USERS.otherOwner);
t("not-duplicate: another business is 403", r.status, 403);
r = await notDup("A", "A-phone", USERS.owner, "c1");
t("not-duplicate: 200 and a row", [r.status, r.body.marked, q("SELECT kind, lead_id, other_lead_id, created_by FROM gm_lead_links WHERE client_id='c1'")], [200, true, [{ kind: "not_duplicate", lead_id: "A", other_lead_id: "A-phone", created_by: "Piscinas Sol" }]]);
r = await notDup("A", "A-phone");
t("not-duplicate: a second press adds no second row", q("SELECT COUNT(*) AS n FROM gm_lead_links").map((x) => x.n), [1]);
r = await related("A");
t("related: the marked lead is gone from the banner", (r.body.duplicates || []).map((d) => d.id).includes("A-phone"), false);
r = await related("A-phone");
t("related: and from the other lead's banner too", (r.body.duplicates || []).map((d) => d.id).includes("A"), false);
r = await notDup("A", "A", USERS.owner);
t("not-duplicate: itself is 400", r.status, 400);
r = await notDup("A", "has space/../x");
t("not-duplicate: a bad id is 400", r.status, 400);
r = await notDup("A", 123);
t("not-duplicate: a number is 400", r.status, 400);
r = await notDup("A", "A-other");
t("not-duplicate: a lead of another business is 404", r.status, 404);
r = await notDup("A", "A-bruno", USERS.seller);
t("not-duplicate: a seller on a lead that is not theirs is 403", r.status, 403);
r = await notDup("A-bruno", "A", USERS.seller);
t("not-duplicate: a seller on a lead that is not theirs (the path one) is 403", r.status, 403);

// same customer: copies the people where this lead's are empty
seed("S-old", { cliente: "Old job", estagio: "fechado", telefone: "3215550100", is_couple: 1, spouse_name: "Carlos", spouse_phone: "(321) 555-0101", has_kids: 1, kids_names: "Ana, Leo",
  decision_maker: "spouse", default_contact: "spouse", pref_method_primary: "whatsapp", pref_method_spouse: "call", lang_primary: "pt", lang_spouse: "en" });
seed("S-new", { cliente: "New job", telefone: "3215550100", lang_primary: "es" });
r = await same("S-new", "S-old", null);
t("same-customer: not signed in is 401", r.status, 401);
r = await same("S-new", "S-old", USERS.otherOwner);
t("same-customer: another business is 403", r.status, 403);
r = await same("S-new", "S-new");
t("same-customer: itself is 400", r.status, 400);
r = await same("S-new", "A-other");
t("same-customer: a lead of another business is 404", r.status, 404);
r = await same("S-new", "S-old");
const sn = lead("S-new");
t("same-customer: 200", [r.status, r.body.linked], [200, true]);
t("same-customer: the people are copied where empty", [sn.is_couple, sn.spouse_name, sn.spouse_phone, sn.spouse_phone_key, sn.has_kids, sn.kids_names, sn.decision_maker, sn.default_contact, sn.pref_method_primary, sn.pref_method_spouse, sn.lang_spouse],
  [1, "Carlos", "(321) 555-0101", "3215550101", 1, "Ana, Leo", "spouse", "spouse", "whatsapp", "call", "en"]);
t("same-customer: a value this lead already has is kept", sn.lang_primary, "es");
t("same-customer: a link row and a history row", [q("SELECT kind FROM gm_lead_links WHERE lead_id = 'S-new'").map((x) => x.kind), evs("S-new").some((e) => e.action === "same_customer_marked")], [["same_customer"], true]);
r = await same("S-new", "S-old");
t("same-customer: a second press adds no second link", q("SELECT COUNT(*) AS n FROM gm_lead_links WHERE lead_id = 'S-new'").map((x) => x.n), [1]);
t("same-customer: the old lead is untouched", lead("S-old").spouse_name, "Carlos");
r = await same("S-new", "A-bruno", USERS.seller);
t("same-customer: a seller needs both leads to be theirs (403)", r.status, 403);

// ================= merge =================
const KIDS = ["gm_estimates", "gm_invoices", "gm_contracts", "gm_change_orders", "gm_job_acks", "gm_homeowner_responses", "gm_booking_requests", "gm_events", "gm_lead_contacts",
  "gm_lead_events", "gm_lead_files", "gm_send_log", "gm_job_value_history", "gm_meta_events", "gm_thumbtack_events", "leads_grid_events", "gm_lead_other_log"];
const kidSql = {
  gm_estimates: "INSERT INTO gm_estimates (id, client_id, lead_id, number, job_name, public_token) VALUES (?, 'c1', ?, 'E-' || ?, 'Job', ?)",
  gm_invoices: "INSERT INTO gm_invoices (id, client_id, lead_id, job_id, number, public_token) VALUES (?, 'c1', ?, 'J', 'I-' || ?, ?)",
  gm_contracts: "INSERT INTO gm_contracts (id, client_id, lead_id, job_id, number, public_token) VALUES (?, 'c1', ?, 'J', 'C-' || ?, ?)",
  gm_change_orders: "INSERT INTO gm_change_orders (id, client_id, lead_id, job_id, number, public_token) VALUES (?, 'c1', ?, 'J', 'O-' || ?, ?)",
  gm_job_acks: "INSERT INTO gm_job_acks (id, client_id, job_id, lead_id, kind, public_token) VALUES (?, 'c1', 'J', ?, 'completion', ?)",
  gm_homeowner_responses: "INSERT INTO gm_homeowner_responses (id, client_id, lead_id, doc_kind, doc_id, response) VALUES (?, 'c1', ?, 'contract', 'D', 'declined')",
  gm_booking_requests: "INSERT INTO gm_booking_requests (id, token, client_id, lead_id) VALUES (?, ?, 'c1', ?)",
  gm_events: "INSERT INTO gm_events (id, client_id, event_type, title, event_date, lead_id) VALUES (?, 'c1', 'visit', 'Visit', '2026-12-22', ?)",
  gm_lead_contacts: "INSERT INTO gm_lead_contacts (id, client_id, lead_id, method) VALUES (?, 'c1', ?, 'Phone call')",
  gm_lead_events: "INSERT INTO gm_lead_events (id, client_id, lead_id, action) VALUES (?, 'c1', ?, 'created')",
  gm_lead_files: "INSERT INTO gm_lead_files (id, client_id, lead_id, r2_key, content_type) VALUES (?, 'c1', ?, 'k', 'image/png')",
  gm_send_log: "INSERT INTO gm_send_log (id, client_id, kind, lead_id, channel) VALUES (?, 'c1', 'review_request', ?, 'sms')",
  gm_job_value_history: "INSERT INTO gm_job_value_history (id, client_id, lead_id, entity, field, source) VALUES (?, 'c1', ?, 'lead', 'valor', 'manual')",
  gm_meta_events: "INSERT INTO gm_meta_events (id, client_id, lead_id, leadgen_id) VALUES (?, 'c1', ?, 'lg-' || ?)",
  gm_thumbtack_events: "INSERT INTO gm_thumbtack_events (id, negotiation_id, business_id, client_id, lead_id) VALUES (?, ?, 'b', 'c1', ?)",
  leads_grid_events: "INSERT INTO leads_grid_events (id, who, role, client_id, mode, action, lead_id) VALUES (?, 'w', 'client', 'c1', 'm', 'a', ?)",
  gm_lead_other_log: "INSERT INTO gm_lead_other_log (id, client_id, lead_id, field, text) VALUES (?, 'c1', ?, 'lost_reason', 'x')"
};
let tok = 0;
const kid = (table, leadId) => {
  const id = "k-" + (++tok);
  let args = /public_token|token|negotiation_id/.test(kidSql[table]) && !/'D'/.test(kidSql[table]) ? [id, leadId, "tok-" + tok] : [id, leadId];
  if (/\|\| \?/.test(kidSql[table])) { args = /public_token/.test(kidSql[table]) ? [id, leadId, id, "tok-" + tok] : [id, leadId, id]; }
  if (table === "gm_booking_requests") { database.raw.prepare(kidSql[table]).run(id, "tok-" + tok, leadId); }
  else if (table === "gm_thumbtack_events") { database.raw.prepare(kidSql[table]).run(id, "neg-" + tok, leadId); }
  else { database.raw.prepare(kidSql[table]).run(...args); }
  return id;
};
const owner = (table, id) => q("SELECT lead_id FROM " + table + " WHERE id = ?", id)[0].lead_id;

seed("M1", { cliente: "Survivor", telefone: "(407) 555-0100", email: "keep@example.com", origem: "Thumbtack", servico: "Roof", updated_at: "2026-12-10 10:00:00" });
seed("M2", { cliente: "Copy", telefone: "(407) 555-0200", email: "second@example.com", origem: "Tráfego pago", servico: "Gutters", observacao: "Wants a quote", proxima_acao: "Call Friday",
  updated_at: "2026-12-05 10:00:00", spouse_name: "Rita" });

// bad requests first
r = await merge("M1", "M2", null);
t("merge: not signed in is 401", r.status, 401);
r = await merge("M1", "M2", USERS.otherOwner);
t("merge: an owner of another business is 403", r.status, 403);
r = await merge("nope", "M2");
t("merge: an unknown survivor is 404", r.status, 404);
r = await merge("M1", "nope");
t("merge: an unknown copy is 404", r.status, 404);
r = await merge("M1", "A-other");
t("merge: a lead of another business is 404 (nothing about it leaks)", [r.status, JSON.stringify(r.body).includes("Other business")], [404, false]);
r = await merge("M1", "M1");
t("merge: a lead with itself is 400", r.status, 400);
r = await call("handlePostGmLeadMerge", USERS.owner, "M1", {}, "c1", "/merge");
t("merge: no other_lead_id is 400", r.status, 400);
r = await merge("M1", "x y");
t("merge: a bad id is 400", r.status, 400);
r = await merge("M1", "A-bruno", USERS.seller);
t("merge: a seller cannot merge in a lead that is not theirs (403)", r.status, 403);
r = await merge("A-bruno", "M1", USERS.seller);
t("merge: a seller cannot merge into a lead that is not theirs (403)", r.status, 403);
t("merge: nothing changed after the refusals", [lead("M1").merged_into_lead_id, lead("M2").merged_into_lead_id, q("SELECT COUNT(*) AS n FROM gm_lead_merge_rows")[0].n], [null, null, 0]);

// children on both
const moved = {};
for (const tb of KIDS) { moved[tb] = [kid(tb, "M2"), kid(tb, "M2")]; }
const own = kid("gm_estimates", "M1");
database.raw.prepare("INSERT INTO gm_notes (id, client_id, parent_type, parent_id, body) VALUES ('N-M2','c1','lead','M2','a note'), ('N-JOB','c1','job','M2','a job note with a colliding id')").run();
database.raw.prepare("INSERT INTO gm_base_ouro (id, client_id, cliente, reactivated_lead_id) VALUES ('BO1','c1','Dormant','M2')").run();
database.raw.prepare("INSERT INTO gm_jobs (id, client_id, obra, lead_id) VALUES ('JOB-M2','c1','Copy','M2')").run();
database.raw.prepare("INSERT INTO gm_partners (id, client_id, name, lead_id) VALUES ('P-M2','c1','Copy','M2')").run();

r = await merge("M1", "M2");
t("merge: 200", [r.status, r.body.merged, r.body.survivor_id, r.body.merged_id], [200, true, "M1", "M2"]);
t("merge: the copy is marked and stamped", [lead("M2").merged_into_lead_id, !!lead("M2").merged_at], ["M1", true]);
t("merge: every child row moved to the survivor", KIDS.map((tb) => moved[tb].map((id) => owner(tb, id)).join(",")), KIDS.map(() => "M1,M1"));
t("merge: the survivor's own row stayed", owner("gm_estimates", own), "M1");
t("merge: the lead's notes moved, the job note with the same id did not", [q("SELECT parent_id FROM gm_notes WHERE id='N-M2'")[0].parent_id, q("SELECT parent_id FROM gm_notes WHERE id='N-JOB'")[0].parent_id], ["M1", "M2"]);
t("merge: the dormant customer link moved", q("SELECT reactivated_lead_id FROM gm_base_ouro WHERE id='BO1'")[0].reactivated_lead_id, "M1");
t("merge: the project and the partner moved (the survivor had none)", [q("SELECT lead_id FROM gm_jobs WHERE id='JOB-M2'")[0].lead_id, q("SELECT lead_id FROM gm_partners WHERE id='P-M2'")[0].lead_id], ["M1", "M1"]);
const rows = q("SELECT table_name, COUNT(*) AS n FROM gm_lead_merge_rows WHERE survivor_lead_id='M1' AND merged_lead_id='M2' GROUP BY table_name ORDER BY table_name");
t("merge: one merge row per moved row (two per table, plus note, dormant link, project, partner, and the lead marker)",
  rows.map((x) => x.table_name + ":" + x.n).sort(),
  Object.entries(Object.assign({ gm_leads: 1, gm_notes: 1, gm_base_ouro: 1, gm_jobs: 1, gm_partners: 1 }, Object.fromEntries(KIDS.map((tb) => [tb, 2])))).map(([a, b]) => a + ":" + b).sort());
t("merge: the answer counts what moved", [r.body.moved && r.body.moved.gm_lead_contacts, r.body.moved && r.body.moved.gm_notes, r.body.left_behind], [2, 1, []]);
const s1 = lead("M1");
t("merge: empty fields are copied from the copy", [s1.observacao, s1.proxima_acao, s1.spouse_name], ["Wants a quote", "Call Friday", "Rita"]);
t("merge: the survivor is newer, so its conflicting value wins", [s1.servico, s1.email], ["Roof", "keep@example.com"]);
t("merge: the older value is kept in History", evs("M1").filter((e) => e.action === "merge_conflict").map((e) => [e.field, e.old_value, e.new_value]).sort(),
  [["email", "second@example.com", "keep@example.com"], ["servico", "Gutters", "Roof"]]);
t("merge: sources are a union, origem stays the first", [s1.sources_json, s1.origem], [JSON.stringify(["Thumbtack", "Tráfego pago"]), "Thumbtack"]);
t("merge: two different phone numbers are both kept (the second in the empty spouse phone)", [s1.telefone, s1.phone_key, s1.spouse_phone, s1.spouse_phone_key],
  ["(407) 555-0100", "4075550100", "(407) 555-0200", "4075550200"]);
t("merge: the survivor's history says it", evs("M1").some((e) => e.action === "lead_merged" && e.field === "merge"), true);
const rowsAfterFirst = q("SELECT COUNT(*) AS n FROM gm_lead_merge_rows WHERE merged_lead_id='M2'")[0].n;
r = await merge("M1", "M2");
t("merge: the same pair a second time is 409 and writes nothing more", [r.status, q("SELECT COUNT(*) AS n FROM gm_lead_merge_rows WHERE merged_lead_id='M2'")[0].n], [409, rowsAfterFirst]);
seed("M3", { cliente: "Third" });
r = await merge("M3", "M2");
t("merge: a copy that is already merged elsewhere is 409", [r.status, lead("M2").merged_into_lead_id], [409, "M1"]);
r = await merge("M2", "M3");
t("merge: a merged copy cannot be a survivor (409)", [r.status, lead("M3").merged_into_lead_id], [409, null]);

// phone rules: a second phone goes to the spouse phone when it is empty
seed("P1", { cliente: "P survivor", telefone: "(407) 555-1111", updated_at: "2026-12-10 10:00:00" });
seed("P2", { cliente: "P copy", telefone: "(407) 555-2222", updated_at: "2026-12-09 10:00:00" });
r = await merge("P1", "P2");
t("merge: the second phone goes to the empty spouse phone field", [r.status, lead("P1").telefone, lead("P1").spouse_phone, lead("P1").spouse_phone_key], [200, "(407) 555-1111", "(407) 555-2222", "4075552222"]);
seed("P3", { cliente: "P survivor 2", telefone: "(407) 555-1111", spouse_phone: "(407) 555-3333", updated_at: "2026-12-10 10:00:00" });
seed("P4", { cliente: "P copy 2", telefone: "407-555-1111", updated_at: "2026-12-09 10:00:00" });
r = await merge("P3", "P4");
t("merge: the same number in another format is not a second number", [lead("P3").spouse_phone, lead("P3").observacao], ["(407) 555-3333", null]);

seed("P5", { cliente: "P survivor 3", telefone: "(407) 555-1111", spouse_phone: "(407) 555-3333", updated_at: "2026-12-10 10:00:00" });
seed("P6", { cliente: "P copy 3", telefone: "(407) 555-4444", updated_at: "2026-12-09 10:00:00" });
r = await merge("P5", "P6");
t("merge: with the spouse phone taken, the second phone goes into the note", [lead("P5").spouse_phone, lead("P5").observacao], ["(407) 555-3333", "Second phone: (407) 555-4444"]);

// newest wins when the copy is the newer lead
seed("W1", { cliente: "W survivor", servico: "Roof", email: "old@example.com", updated_at: "2026-12-01 10:00:00" });
seed("W2", { cliente: "W copy", servico: "Siding", email: "new@example.com", updated_at: "2026-12-09 10:00:00" });
r = await merge("W1", "W2");
t("merge: the newer copy's conflicting values win", [lead("W1").servico, lead("W1").email, lead("W1").email_key], ["Siding", "new@example.com", "new@example.com"]);
t("merge: the replaced values are kept in History", evs("W1").filter((e) => e.action === "merge_conflict").map((e) => [e.field, e.old_value, e.new_value]).sort(),
  [["email", "old@example.com", "new@example.com"], ["servico", "Roof", "Siding"]]);
// money is never overwritten by a conflicting value
seed("V1", { cliente: "V survivor", valor: 1000, updated_at: "2026-12-01 10:00:00" });
seed("V2", { cliente: "V copy", valor: 2000, updated_at: "2026-12-09 10:00:00" });
r = await merge("V1", "V2");
t("merge: the survivor's value is kept even when the copy is newer, the other is in History", [lead("V1").valor, evs("V1").some((e) => e.action === "merge_conflict" && e.field === "valor" && e.old_value === "2000")], [1000, true]);
seed("V3", { cliente: "V3" });
seed("V4", { cliente: "V4", valor: 2500 });
r = await merge("V3", "V4");
t("merge: an empty value is filled from the copy", lead("V3").valor, 2500);

// unique indexes: a project and a partner on both sides
seed("U1", { cliente: "U survivor" });
seed("U2", { cliente: "U copy" });
database.raw.prepare("INSERT INTO gm_jobs (id, client_id, obra, lead_id) VALUES ('JOB-U1','c1','U1','U1'), ('JOB-U2','c1','U2','U2')").run();
database.raw.prepare("INSERT INTO gm_partners (id, client_id, name, lead_id) VALUES ('P-U1','c1','U1','U1'), ('P-U2','c1','U2','U2')").run();
const ukid = kid("gm_lead_contacts", "U2");
r = await merge("U1", "U2");
t("merge: both sides having a project and a partner still merges (200)", r.status, 200);
t("merge: the conflicting rows stay on the hidden copy", [q("SELECT lead_id FROM gm_jobs WHERE id='JOB-U2'")[0].lead_id, q("SELECT lead_id FROM gm_partners WHERE id='P-U2'")[0].lead_id, q("SELECT lead_id FROM gm_jobs WHERE id='JOB-U1'")[0].lead_id], ["U2", "U2", "U1"]);
t("merge: the rest still moved", owner("gm_lead_contacts", ukid), "U1");
t("merge: the answer says what was left behind", (r.body.left_behind || []).map((x) => x.table).sort(), ["gm_jobs", "gm_partners"]);
t("merge: and History says it", evs("U1").filter((e) => e.action === "merge_left_behind").map((e) => e.new_value).sort(), ["gm_jobs", "gm_partners"]);

// a seller merges two of their own leads
seed("X1", { cliente: "Seller one" });
seed("X2", { cliente: "Seller two" });
r = await merge("X1", "X2", USERS.seller);
t("merge: a seller merges two leads of their own (200), named in History", [r.status, lead("X2").merged_into_lead_id], [200, "X1"]);

// The guard: a copy another merge already took cannot be taken twice, and moves nothing
seed("R1", { cliente: "R1" });
seed("R2", { cliente: "R2" });
seed("R3", { cliente: "R3" });
const rk = kid("gm_lead_contacts", "R2");
const [a, b] = await Promise.all([merge("R1", "R2"), merge("R3", "R2")]);
t("merge: two merges of the same copy at once, only one wins", [a.status, b.status].sort(), [200, 409]);
t("merge: and the copy's rows went to the winner only", [owner("gm_lead_contacts", rk), q("SELECT COUNT(*) AS n FROM gm_lead_merge_rows WHERE row_id = ? AND table_name='gm_lead_contacts'", rk)[0].n], [lead("R2").merged_into_lead_id, 1]);

// ================= unmerge =================
r = await unmerge("M1", {}, null);
t("unmerge: not signed in is 401", r.status, 401);
r = await unmerge("M1", {}, USERS.otherOwner);
t("unmerge: another business is 403", r.status, 403);
r = await unmerge("nope");
t("unmerge: an unknown lead is 404", r.status, 404);
r = await unmerge("A-bruno", {}, USERS.seller);
t("unmerge: a seller on a lead that is not theirs is 403", r.status, 403);
r = await unmerge("M3");
t("unmerge: a lead with nothing merged into it is 409", r.status, 409);
r = await unmerge("M1", { other_lead_id: "bad id" });
t("unmerge: a bad other_lead_id is 400", r.status, 400);
const lateKid = kid("gm_lead_contacts", "M1");   // added to the survivor after the merge
r = await unmerge("M1");
t("unmerge: 200", [r.status, r.body.unmerged, r.body.restored_id], [200, true, "M2"]);
t("unmerge: exactly the moved rows went back", KIDS.map((tb) => moved[tb].map((id) => owner(tb, id)).join(",")), KIDS.map(() => "M2,M2"));
t("unmerge: the survivor's own rows stayed", [owner("gm_estimates", own), owner("gm_lead_contacts", lateKid)], ["M1", "M1"]);
t("unmerge: the project, the partner, the note and the dormant link went back", [q("SELECT lead_id FROM gm_jobs WHERE id='JOB-M2'")[0].lead_id, q("SELECT lead_id FROM gm_partners WHERE id='P-M2'")[0].lead_id,
  q("SELECT parent_id FROM gm_notes WHERE id='N-M2'")[0].parent_id, q("SELECT reactivated_lead_id FROM gm_base_ouro WHERE id='BO1'")[0].reactivated_lead_id], ["M2", "M2", "M2", "M2"]);
t("unmerge: the mark is cleared and the merge rows are gone", [lead("M2").merged_into_lead_id, lead("M2").merged_at, q("SELECT COUNT(*) AS n FROM gm_lead_merge_rows WHERE merged_lead_id='M2'")[0].n], [null, null, 0]);
t("unmerge: History says it", evs("M1").some((e) => e.action === "lead_unmerged"), true);
r = await unmerge("M1");
t("unmerge: a second press is 409", r.status, 409);
// the project left behind by the first merge: unmerge does not fail on it
r = await unmerge("U1");
t("unmerge: a merge that left a project behind undoes cleanly", [r.status, q("SELECT lead_id FROM gm_jobs WHERE id='JOB-U1'")[0].lead_id, q("SELECT lead_id FROM gm_jobs WHERE id='JOB-U2'")[0].lead_id, owner("gm_lead_contacts", ukid)], [200, "U1", "U2", "U2"]);
// a project made on the copy after the merge does not break the undo
seed("Y1", { cliente: "Y1" }); seed("Y2", { cliente: "Y2" });
database.raw.prepare("INSERT INTO gm_jobs (id, client_id, obra, lead_id) VALUES ('JOB-Y2','c1','Y2','Y2')").run();
await merge("Y1", "Y2");
database.raw.prepare("INSERT INTO gm_jobs (id, client_id, obra, lead_id) VALUES ('JOB-Y2b','c1','Y2 new','Y2')").run();
r = await unmerge("Y1");
t("unmerge: a project the copy got in the meantime does not make it fail", [r.status, lead("Y2").merged_into_lead_id], [200, null]);

// ================= wiring =================
const A = (fn, path, method) => (typeof W[fn] === "function" ? W[fn](path, method, "c1") : "no function");
const P = "/api/clients/c1/gm/leads/L1/";
for (const [route, method] of [["related", "GET"], ["merge", "POST"], ["unmerge", "POST"], ["same-customer", "POST"], ["not-duplicate", "POST"], ["review-request", "GET"], ["review-request", "POST"]]) {
  t("owner list allows " + method + " " + route, A("clientRequestAllowed", P + route, method), true);
  t("seller list allows " + method + " " + route, A("sellerRequestAllowed", P + route, method), true);
}
t("the lists refuse a made up neighbour route", [A("clientRequestAllowed", P + "merge-all", "POST"), A("sellerRequestAllowed", P + "related-x", "GET")], [false, false]);
t("the lists refuse the wrong method", [A("sellerRequestAllowed", P + "related", "POST"), A("sellerRequestAllowed", P + "merge", "GET")], [false, false]);
for (const [route, method, fn] of [["related", "GET", "handleGetGmLeadRelated"], ["merge", "POST", "handlePostGmLeadMerge"], ["unmerge", "POST", "handlePostGmLeadUnmerge"],
  ["same-customer", "POST", "handlePostGmLeadSameCustomer"], ["not-duplicate", "POST", "handlePostGmLeadNotDuplicate"]]) {
  t("the router sends " + method + " " + route + " to " + fn, new RegExp('gmCol === "leads" && segs\\[6\\] === "' + route + '" && method === "' + method + '"[\\s\\S]{0,160}' + fn + "\\(cid, segs\\[5\\]").test(workerSrc), true);
}

console.log(fails ? "\n" + fails + " FAILED" : "\nALL PASSED");
process.exit(fails ? 1 : 0);
