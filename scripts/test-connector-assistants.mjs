// Apex connector for Claude: assistants' own sign in and permissions, and the
// attacks on them (another person, another business, a revoked token, a
// switched off area, role escalation). The real router, the real counter
// class, the app's schema in a SQLite database in memory. All people, phones
// and keys are made up. No network.
//
//   node scripts/test-connector-assistants.mjs
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { API, mod, planOf, makeWorld, makeDb, plantBusiness, plantLogin, session, connectToCode, CLIENT_ID, REDIRECT, VERIFIER, makeChecker } from "./fixtures/connector-world.mjs";
import { varSrc } from "./fixtures/d1-shim.mjs";
import { lead, job, price, estimate, option } from "./fixtures/connector-records.mjs";

const T = makeChecker();
const ok = T.ok;
const PERMS_MIGRATIONS = ["migrations/2026-12-16_client_files.sql", "migrations/2026-12-26_claude_connector_assistants.sql"];
const ROLES = ["partner", "staff_finance", "staff", "seller"];
let phone = 0;
const sha = (t) => createHash("sha256").update(t).digest("hex");

function person(d, biz, username, role, name) {
  const id = "person-" + username;
  const token = plantLogin(d, biz, username, role, name);
  d.raw.prepare("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status, accepted_at) VALUES (?, ?, ?, ?, ?, ?, 'active', '2026-12-01')")
    .run(id, biz, role, name, "+1813555" + String(1000 + ++phone), username);
  return { id: id, username: username, token: token };
}
// o.noColumns: the client files table without the connector's two columns.
function world(o) {
  o = o || {};
  const d = makeDb();
  PERMS_MIGRATIONS.slice(0, o.noColumns ? 1 : 2).forEach((f) => d.raw.exec(readFileSync(new URL("../" + f, import.meta.url), "utf8")));
  const w = makeWorld({ d: d, env: o.env });
  w.A = plantBusiness(d);
  w.B = plantBusiness(d, { biz: "biz_2", name: "Second Co", username: "owner2", email: "owner2@example.test" });
  w.p = {};
  w.p.partner = person(d, "biz_1", "partner-pat", "partner", "Pat Partner");
  w.p.fin = person(d, "biz_1", "fin-fay", "staff_finance", "Fay Finance");
  w.p.staff = person(d, "biz_1", "staff-sue", "staff", "Sue Staff");
  w.p.seller = person(d, "biz_1", "seller-sam", "seller", "Sam Seller");
  w.p.partner2 = person(d, "biz_2", "partner-two", "partner", "Two Partner");
  const send = w.send;
  // The per minute and per day counts are not what is under test here.
  w.send = function (x) {
    for (const name of w.ns.names()) { if (name.indexOf("mcpb:") === 0) { w.ns.state(name).db.exec("CREATE TABLE IF NOT EXISTS mcp_counts (kind TEXT PRIMARY KEY, n INTEGER NOT NULL); DELETE FROM mcp_counts WHERE kind NOT LIKE 'mcp_gen%' AND kind NOT LIKE 'mcp_people%'"); } }
    w.W.MCP_REFUSED.clear();
    return send(x);
  };
  return w;
}
const form = (o) => Object.keys(o).map((k) => k + "=" + encodeURIComponent(o[k])).join("&");
const post = (w, fields) => w.send({ path: "/oauth/token", body: form(fields), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
const refresh = (w, c) => post(w, { grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: c.tokens.refresh_token });
async function tryConnect(w, token) {
  const c = await connectToCode(w, token);
  if (!c.code) { return { failed: c.approval.made.status + (c.approval.decided ? "/" + c.approval.decided.status : ""), made: c.approval.made }; }
  const r = await post(w, { grant_type: "authorization_code", client_id: CLIENT_ID, redirect_uri: REDIRECT, code: c.code, code_verifier: VERIFIER });
  return r.status === 200 ? { id: c.connectionId, tokens: r.json } : { failed: "exchange " + r.status };
}
async function connect(w, token) {
  const c = await tryConnect(w, token);
  if (c.failed) { throw new Error("connect failed: " + c.failed); }
  return c;
}
const ping = (w, c) => w.send({ body: { jsonrpc: "2.0", id: 1, method: "ping" }, token: c.tokens.access_token });
async function call(w, c, name, args) {
  const r = await w.rpc("tools/call", { name: name, arguments: args || {} }, c.tokens.access_token);
  const res = r.json && r.json.result ? r.json.result : null;
  return { r: r, out: res ? res.structuredContent : null, code: res ? (res.isError === true ? res.structuredContent.error : "ok") : "(" + r.status + " " + r.text.slice(0, 200) + ")" };
}
const api = (w, token, method, path, body) => w.send(Object.assign({ origin: API, method: method, path: path, token: token }, body === undefined ? {} : { body: body }));
const card = (w, token, biz) => api(w, token, "GET", "/api/clients/" + (biz || "biz_1") + "/claude");
const save = (w, token, body, id, biz) => api(w, token, "PUT", "/api/clients/" + (biz || "biz_1") + "/claude/controls" + (id ? "?connection=" + id : ""), body);
const disconnect = (w, token, id, biz) => api(w, token, "DELETE", "/api/clients/" + (biz || "biz_1") + "/claude/connection" + (id ? "?connection=" + id : ""));
const setPerms = (w, who, body) => w.d.raw.prepare("INSERT INTO cf_person_perms (client_id, person_key, " + Object.keys(body).join(", ") + ") VALUES ('biz_1', ?, " + Object.keys(body).map(() => "?").join(", ") + ") ON CONFLICT (client_id, person_key) DO UPDATE SET " + Object.keys(body).map((k) => k + " = excluded." + k).join(", ")).run(who.id, ...Object.values(body));
const row = (w, id) => w.d.all("SELECT * FROM ai_connections WHERE id = ?", id)[0];
const ALL = ["leads", "calendar", "projects", "estimates", "prices", "finances", "invoices", "leads_draft", "calendar_draft", "projects_draft", "estimates_draft", "invoices_draft"];
const openAll = (w, c) => w.d.raw.prepare("UPDATE ai_users SET " + ALL.map((a) => (a.indexOf("_draft") > 0 ? a : a + "_on") + " = 1").join(", ") + " WHERE id = ?").run(c.id);
const alive = async (w, list) => { const out = []; for (const c of list) { out.push((await ping(w, c)).status); } return out.join(); };

// ---- 1. who may connect, per position
{
  const w = world();
  ok(!(await tryConnect(w, w.A.token)).failed, "the owner connects");
  ok(!(await tryConnect(w, w.p.partner.token)).failed, "partner or executive assistant connects by default");
  for (const who of ["fin", "staff"]) {
    const c = await tryConnect(w, w.p[who].token);
    ok(c.failed === "403", who + " is off by default", c.failed);
  }
  const s = await tryConnect(w, w.p.seller.token);
  ok(s.failed === "403" && s.made.json.code === "not_available", "a salesperson gets not available yet", s.failed);
  setPerms(w, w.p.seller, { connect_ai: 1 });
  ok((await tryConnect(w, w.p.seller.token)).failed === "403", "a stored switch does not let a salesperson in");
  setPerms(w, w.p.staff, { connect_ai: 1 });
  ok(!(await tryConnect(w, w.p.staff.token)).failed, "the owner can switch staff on");
  setPerms(w, w.p.partner, { connect_ai: 0 });
  ok((await tryConnect(w, w.p.partner.token)).failed === "403", "the owner can switch the partner off");
}
{
  const w = world({ noColumns: true });
  ok(!(await tryConnect(w, w.A.token)).failed && (await tryConnect(w, w.p.partner.token)).failed === "403", "before the migration (no columns) only the owner connects");
}

// ---- 2. two people connected at once: nobody signs anybody else out
{
  const w = world();
  setPerms(w, w.p.staff, { connect_ai: 1 });
  const o = await connect(w, w.A.token), p = await connect(w, w.p.partner.token), s = await connect(w, w.p.staff.token);
  ok((await alive(w, [o, p, s])) === "200,200,200", "three people are connected at the same time");
  let r = await refresh(w, p);
  ok(r.status === 200 && (await alive(w, [o, s])) === "200,200", "a refresh of one leaves the others working", r.status);
  p.tokens = r.json;
  r = await refresh(w, o);
  ok(r.status === 200, "and the owner refreshes after it", r.status);
  o.tokens = r.json;
  const p2 = await connect(w, w.p.partner.token);
  ok((await alive(w, [o, s, p2])) === "200,200,200" && (await ping(w, p)).status === 401 && row(w, p.id).revoked_reason === "replaced", "connecting again replaces only that person's connection");
  ok((await refresh(w, p)).status === 400, "the replaced refresh token is refused");
  const o2 = await connect(w, w.A.google());
  ok((await ping(w, o)).status === 401 && (await alive(w, [o2, p2, s])) === "200,200,200", "the owner is one person with Google or password: the earlier one ends, the others stay");
  r = await disconnect(w, w.p.partner.token);
  ok(r.status === 200 && (await ping(w, p2)).status === 401 && (await alive(w, [o2, s])) === "200,200", "a person's own Disconnect ends only theirs", r.text);
  ok((await refresh(w, p2)).status === 400 && (await refresh(w, s)).status === 200, "revoked: no refresh; the others refresh");
  r = await disconnect(w, w.A.token);
  ok(r.status === 200 && (await alive(w, [o2, s])) === "401,401", "the owner's Disconnect (no id) ends every connection");
}

// ---- 3. checked again on every call
{
  const changes = [
    ["the person is removed", (w) => w.d.raw.prepare("UPDATE login_people SET status = 'disabled' WHERE username = 'partner-pat'").run()],
    ["the login is switched off", (w) => w.d.raw.prepare("INSERT INTO client_login_off (username, client_id, off_at, off_by) VALUES ('partner-pat', 'biz_1', '2026-12-07T15:00:00.000Z', 't')").run()],
    ["the role changes", (w) => { w.d.raw.prepare("UPDATE client_logins SET role = 'staff_finance' WHERE username = 'partner-pat'").run(); w.d.raw.prepare("UPDATE login_people SET role = 'staff_finance' WHERE username = 'partner-pat'").run(); }],
    ["the role changes on the person alone", (w) => w.d.raw.prepare("UPDATE login_people SET role = 'staff' WHERE username = 'partner-pat'").run()],
    ["the permission is switched off", (w) => setPerms(w, w.p.partner, { connect_ai: 0 })],
    ["the login is made an owner login (escalation)", (w) => w.d.raw.prepare("UPDATE client_logins SET role = 'client' WHERE username = 'partner-pat'").run()]
  ];
  for (const [label, change] of changes) {
    for (const way of ["call", "refresh"]) {
      const w = world();
      const o = await connect(w, w.A.token), p = await connect(w, w.p.partner.token);
      change(w);
      const r = way === "call" ? await ping(w, p) : await refresh(w, p);
      ok(r.status === (way === "call" ? 401 : 400) && row(w, p.id).revoked_at !== null && (await ping(w, o)).status === 200, label + ": the " + way + " is refused, the connection ends, the owner is untouched", [r.status, row(w, p.id).revoked_reason]);
    }
  }
}

// ---- 4. what Claude may do = the connection's switches AND the person's permissions
{
  const w = world();
  setPerms(w, w.p.staff, { connect_ai: 1 });
  const o = await connect(w, w.A.token), s = await connect(w, w.p.staff.token);
  const L = lead(w.d, "biz_1", { cliente: "Carla", valor: 9000, material: 1234 });
  const J = job(w.d, "biz_1", { valor: 8000, material: 4321, lead_id: L.id });
  const P = price(w.d, "biz_1", { item: "Paver patio", price: 12.5 });
  const E = estimate(w.d, "biz_1", L.id);
  option(w.d, E.id, { total_cents: 777700 });
  let c = await call(w, s, "get_lead", { id: L.id });
  ok(c.code === "area_off", "a new connection of a person sees nothing until switched on", c.code);
  openAll(w, o); openAll(w, s);
  c = await call(w, s, "create_draft_invoices", { project_id: J.id });
  ok(c.code === "area_off" && w.d.all("SELECT COUNT(*) AS n FROM gm_invoices")[0].n === 0, "no money: the invoice tool, asked for by name, is refused", c.code);
  for (const [name, args] of [["get_lead", { id: L.id }], ["get_project_status", { id: J.id }], ["list_estimates", {}], ["list_price_list", {}], ["list_leads_needing_attention", {}]]) {
    const mine = await call(w, s, name, args), owners = await call(w, o, name, args);
    const money = /9000|8000|1234|4321|7777|12\.5|total_cents|"price"|material/;
    ok(mine.code === "ok" && !money.test(JSON.stringify(mine.out)), name + ": staff (no money, no costs) gets no money and no cost field", mine.out || mine.code);
    if (name !== "list_leads_needing_attention") { ok(money.test(JSON.stringify(owners.out)), name + ": the owner does see it (the test is not blind)"); }
  }
  setPerms(w, w.p.staff, { money: 1 });
  c = await call(w, s, "get_project_status", { id: J.id });
  ok(c.code === "ok" && c.out.project.valor === 8000 && !/4321|material/.test(JSON.stringify(c.out)), "money on, costs off: the value shows, the cost fields do not", c.out);
  const tools = { list_calendar: { from: "2026-12-01", to: "2026-12-30" }, get_estimate_drafts: {}, create_lead: { cliente: "Planted by staff" }, add_lead_note: { lead_id: L.id, body: "x" } };
  for (const [name, args] of Object.entries(tools)) { c = await call(w, s, name, args); ok(c.code === "ok", "staff switched on: " + name, c.code); }
  ok(w.d.all("SELECT created_by FROM gm_notes WHERE parent_id = ?", L.id)[0].created_by === "Claude (AI)", "a staff assistant's write is still signed Claude (AI)");
  c = await call(w, s, "create_lead", { cliente: "x", valor: 5 });
  ok(c.code === "bad_argument", "money cannot be typed into a lead", c.code);
  w.d.raw.prepare("UPDATE ai_users SET leads_on = 0, leads_draft = 0 WHERE id = ?").run(s.id);
  c = await call(w, s, "get_lead", { id: L.id });
  const c2 = await call(w, o, "get_lead", { id: L.id });
  ok(c.code === "area_off" && c2.code === "ok", "a switched off area is off for that connection only", [c.code, c2.code]);
  ok(mod.MCP_TOOLS.list.every((t) => new Function(varSrc("MCP_TOOL_ROUTES") + " return MCP_TOOL_ROUTES;")()[t.name]), "every tool has a route the role rules are checked against");
}
{
  // "Change prices on estimates" off: the app's own handler refuses a changed price.
  const w = world();
  const p = await connect(w, w.p.partner.token);
  openAll(w, p);
  setPerms(w, w.p.partner, { prices: 0 });
  w.d.raw.prepare("INSERT OR REPLACE INTO gm_doc_settings (client_id, setup_completed_at, license_numbers) VALUES ('biz_1', '2026-12-01 10:00:00', '[\"CGC123\"]')").run();
  const L = lead(w.d, "biz_1", { cliente: "Carla" });
  const P = price(w.d, "biz_1", { item: "Paver patio", price: 12.5, unit: "sq ft" });
  const place = async (rate) => {
    const d = await call(w, p, "save_estimate_draft", { lead_id: L.id, job_name: "Patio", customer_address: "12 Palm St, Tampa FL",
      options: [{ items: [Object.assign({ item_name: "Paver patio", pricing_id: P.id, qty: 10 }, rate === undefined ? {} : { rate_cents: rate })] }], schedule: [{ label: "Done", pct: 100 }] });
    return call(w, p, "place_estimate_draft", { draft_id: d.out.draft_id });
  };
  let c = await place(5);
  ok(c.code === "rejected" && w.d.all("SELECT COUNT(*) AS n FROM gm_estimates")[0].n === 0, "no price permission: a changed price is refused by the app and nothing is made", c.out || c.code);
  c = await place(undefined);
  ok(c.code === "ok", "the price list's own price is still allowed", c.out || c.code);
}

// ---- 5. the card: own only, unless allowed to manage; never above one's rank
{
  const w = world();
  setPerms(w, w.p.staff, { connect_ai: 1 });
  setPerms(w, w.p.fin, { connect_ai: 1 });
  const o = await connect(w, w.A.token), p = await connect(w, w.p.partner.token), s = await connect(w, w.p.staff.token), f = await connect(w, w.p.fin.token);
  openAll(w, o); openAll(w, p);
  for (const c of [o, p]) { await call(w, c, "create_lead", { cliente: "Log row " + c.id.slice(0, 4) }); }
  const names = (r) => (r.json.others || []).map((x) => x.name).sort().join();
  let r = await card(w, w.A.token);
  ok(r.status === 200 && r.json.connected && names(r) === "Fay Finance,Pat Partner,Sue Staff" && r.json.log.some((x) => x.who === "Pat Partner"), "the owner sees every connection and the log names who", r.json);
  r = await card(w, w.p.partner.token);
  ok(r.status === 200 && names(r) === "Fay Finance,Sue Staff" && r.json.log.every((x) => x.tool === "create_lead" && !x.who) && r.json.log.length === 1, "a partner sees their own log, and may manage staff, never the owner", r.json);
  r = await card(w, w.p.staff.token);
  ok(r.status === 200 && r.json.connected && !r.json.others && r.json.log.length === 0 && r.json.no_money === true, "staff sees only their own", r.json);
  ok((await card(w, w.p.seller.token)).json.code === "not_available", "a salesperson's card says not available yet");

  // attacks
  const before = () => JSON.stringify([w.d.all("SELECT id, revoked_at FROM ai_connections ORDER BY id"), w.d.all("SELECT * FROM ai_users ORDER BY id")]);
  const was = before();
  for (const [label, token, id] of [["staff on the owner", w.p.staff.token, o.id], ["staff on the partner", w.p.staff.token, p.id], ["staff on a colleague", w.p.staff.token, f.id],
    ["partner on the owner", w.p.partner.token, o.id], ["another business's owner", w.B.token, p.id], ["another business's partner", w.p.partner2.token, o.id]]) {
    const biz = token === w.B.token || token === w.p.partner2.token ? "biz_2" : "biz_1";
    const a = await disconnect(w, token, id, biz), b = await save(w, token, { leads: false }, id, biz), c = await save(w, token, { calendar: true }, id, biz);
    ok(a.status === 403 && b.status === 403 && c.status === 403, label + ": Disconnect and switches by connection id are refused", [a.status, b.status, c.status]);
  }
  for (const token of [w.B.token, w.p.partner2.token]) {
    const a = await card(w, token), b = await disconnect(w, token), c = await save(w, token, { leads: false }, o.id);
    ok(a.status === 403 && b.status === 403 && c.status === 403, "another business's person on this business's paths: 403", [a.status, b.status, c.status]);
  }
  ok(before() === was, "none of the attacks changed a row");
  r = await save(w, w.p.staff.token, { finances: true });
  ok(r.status === 403 && r.json.code === "not_for_access", "staff cannot switch finances on for their own Claude", r.text);
  r = await save(w, w.A.token, { invoices_draft: true }, s.id);
  ok(r.status === 403 && r.json.code === "not_for_access", "nor can the owner switch it on for them", r.text);
  // "See and disconnect other people's Claude" is only that: it changes nobody's switches, on or off.
  const theirs = () => JSON.stringify(w.d.all("SELECT * FROM ai_users WHERE id IN (?, ?) ORDER BY id", s.id, f.id));
  const kept = theirs();
  for (const [token, id] of [[w.p.partner.token, s.id], [w.p.partner.token, f.id]]) {
    for (const body of [{ leads_draft: true }, { calendar: true }, { leads: false }]) {
      r = await save(w, token, body, id);
      ok(r.status === 403, "a partner who may disconnect them cannot set " + Object.keys(body)[0] + " for somebody else", r.status);
    }
  }
  setPerms(w, w.p.staff, { ai_others: 1 });
  r = await save(w, w.p.staff.token, { leads_draft: true }, f.id);
  ok(r.status === 403 && theirs() === kept, "nor can a staff member with that switch on; no row changed", r.status);
  setPerms(w, w.p.staff, { ai_others: 0 });
  r = await card(w, w.p.partner.token);
  ok(r.json.others.length === 2 && r.json.others.every((x) => x.switches === undefined), "the partner's card carries no switches for others", r.json.others);
  r = await card(w, w.A.token);
  ok(r.json.others.every((x) => x.switches && x.switches.leads !== undefined), "the owner's card does", r.json.others);
  r = await save(w, w.A.token, { calendar: true }, s.id);
  ok(r.status === 200 && w.d.all("SELECT calendar_on FROM ai_users WHERE id = ?", s.id)[0].calendar_on === 1, "the owner sets another person's switches", r.text);
  r = await save(w, w.p.staff.token, { leads: true });
  ok(r.status === 200 && w.d.all("SELECT leads_on FROM ai_users WHERE id = ?", s.id)[0].leads_on === 1, "a person sets their own switches", r.text);
  r = await disconnect(w, w.p.partner.token, s.id);
  ok(r.status === 200 && row(w, s.id).revoked_at !== null && (await alive(w, [o, p, f])) === "200,200,200", "a partner disconnects a staff member, nobody else", r.text);
  setPerms(w, w.p.partner, { ai_others: 0 });
  r = await disconnect(w, w.p.partner.token, f.id);
  ok(r.status === 403 && (await ping(w, f)).status === 200, "with the owner's switch off a partner cannot disconnect others", r.status);
}

// ---- 6. nobody gives themselves the switch (role escalation through the app)
{
  const w = world({ env: { PASSKEY_LOGIN_ENABLED: "1" } });
  const perms = (token, who, body) => api(w, token, "PUT", "/api/gm/people/" + who.id + "/perms", body);
  for (const who of ["staff", "fin", "seller"]) {
    const r = await perms(w.p[who].token, w.p[who], { connect_ai: true });
    ok(r.status === 403, who + " cannot give themselves Connect Claude", r.status);
  }
  let r = await perms(w.p.partner.token, w.p.partner, { ai_others: true });
  ok(r.status === 403, "a partner cannot change a partner's switches (only the owner)", r.status);
  r = await perms(w.A.token, w.p.staff, { connect_ai: true });
  ok(r.status === 200 && r.json.perms.connect_ai === true && r.json.perms.ai_others === false, "the owner switches staff on from the person page", r.text);
  const s = await connect(w, w.p.staff.token);
  r = await perms(w.A.token, w.p.staff, { connect_ai: false });
  ok(r.status === 200 && row(w, s.id).revoked_reason === "connect_off" && (await ping(w, s)).status === 401, "switching it off ends the connection at once", [r.status, row(w, s.id).revoked_reason]);
  setPerms(w, w.p.partner, { ai_others: 0 });
  r = await perms(w.p.partner.token, w.p.fin, { ai_others: true });
  ok(r.status === 403, "a partner cannot hand out a switch they do not have", r.status);
  r = await perms(w.B.token, w.p.staff, { connect_ai: true });
  ok(r.status === 403 || r.status === 404, "another business's owner cannot touch the person", r.status);
  r = await perms(w.A.token, w.p.seller, { connect_ai: true });
  ok(r.status === 400 && w.d.all("SELECT COUNT(*) AS n FROM cf_person_perms WHERE person_key = ?", w.p.seller.id)[0].n === 0, "a salesperson cannot be switched on (not available yet)", r.status);
}

// ---- 7. the code exchange never walks the connection history
{
  const w = world();
  const users = mod.MCP_STATEMENTS;
  for (const name of ["completeEndOthers", "exchangeEndOthers"]) {
    const plan = planOf(w.d, users[name]);
    ok(plan.filter((l) => /^SEARCH c /.test(l)).length === 1 && plan.some((l) => /^SEARCH c USING PRIMARY KEY \(id=\?\)/.test(l)), name + ": the other assistant row's connection is read by its key", plan);
  }
  // With a history and two other people connected, a reconnect still ends the right rows and no others.
  const o = await connect(w, w.A.token), p = await connect(w, w.p.partner.token);
  let mine = p;
  for (let i = 0; i < 3; i++) { mine = await connect(w, w.p.partner.token); }
  const status = (id) => w.d.all("SELECT status FROM ai_users WHERE id = ?", id)[0].status;
  ok(status(o.id) === "active" && status(mine.id) === "active" && status(p.id) === "ended" && w.d.all("SELECT COUNT(*) AS n FROM ai_users WHERE status <> 'ended'")[0].n === 2, "only that person's earlier assistant rows are ended");
}

// ---- 8. rollback: a connection made before this stays usable by the earlier code after it refreshes
{
  const w = world();
  const o = await connect(w, w.A.token);
  // As the earlier code left it: one generation row and one refresh row for the business, none per connection.
  const st = w.ns.state("mcpb:biz_1").db;
  st.exec("UPDATE mcp_counts SET kind = 'mcp_gen' WHERE kind LIKE 'mcp_gen:%'; UPDATE mcp_state SET name = 'mcp_refresh' WHERE name LIKE 'mcp_refresh:%'");
  const other = await connect(w, w.p.partner.token);
  let r = await refresh(w, o);
  ok(r.status === 200, "the earlier connection refreshes under the new code", r.status);
  const rows = Object.fromEntries(w.ns.stateRows("mcpb:biz_1").map((x) => [x.name, x.v]));
  // What the earlier code reads: mcp_gen and mcp_refresh, and nothing else.
  ok(rows.mcp_refresh === sha(r.json.refresh_token) && w.ns.gen("mcpb:biz_1") === row(w, o.id).token_gen, "its new hash and its generation are in the rows the earlier code reads, so a rollback keeps it", rows);
  ok(!("mcp_refresh:" + o.id in rows), "and in no row of its own");
  o.tokens = r.json;
  ok((await refresh(w, o)).status === 200 && (await refresh(w, other)).status === 200 && (await ping(w, o)).status === 200, "it keeps rotating beside a new connection");
}

T.done();
