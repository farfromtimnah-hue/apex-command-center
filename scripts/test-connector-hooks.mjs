// T11. The revoke hooks of the Apex connector for Claude. First a SOURCE
// test: each of the ten functions holds a call of mcpRevokeFor. Then
// behaviour: each of the ten functions is called for real, against a SQLite
// database in memory, and the right connections end. Nothing live is touched.
import { ORIGIN, API, KEY, mod, clock, makeWorld, plant, plantBusiness, plantLogin, session, credential, workerSrc, connectorBlock, makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const TEN = ["handlePostGmPersonStatus", "handlePostGmPersonDeviceEvent", "handlePostGmPersonPasskeyRevoke", "handlePostGmPersonRole", "handlePostClientChangePassword", "loginStopLostPassword",
  "handlePostClientLoginCreate", "handlePostGmOldLoginStatus", "legacyCutoverApply", "clientAccessSet"];

// ======================================================================
// 1. The source.
// ======================================================================
function cut(name) {
  const m = new RegExp("\\n(async )?function " + name + "\\(").exec(workerSrc);
  if (!m) { return null; }
  const a = m.index + 1;
  return workerSrc.slice(a, workerSrc.indexOf("\n}\n", a) + 2);
}
for (const name of TEN) {
  const body = cut(name);
  ok(body !== null && body.indexOf("mcpRevokeFor(") !== -1, name + " holds a call of mcpRevokeFor(");
  ok(body !== null && (body.match(/await mcpRevokeFor\(env, /g) || []).length === (body.match(/mcpRevokeFor\(/g) || []).length, name + ": every call is awaited, so the revoke is done before the answer");
}
ok(cut("handlePostGmPersonStatus").indexOf("mcpRevokeFor(") < cut("handlePostGmPersonStatus").indexOf("} else {") && cut("handlePostGmPersonStatus").indexOf("mcpRevokeFor(", cut("handlePostGmPersonStatus").indexOf("} else {")) === -1, "handlePostGmPersonStatus calls it in the disable branch only");
ok((cut("handlePostGmPersonDeviceEvent").match(/mcpRevokeFor\(/g) || []).length === 3, "handlePostGmPersonDeviceEvent calls it for left, new phone and lost");
{
  const access = cut("clientAccessSet");
  const offEnd = access.indexOf("\n        return;\n");
  ok(access.indexOf("mcpRevokeFor(") > 0 && access.indexOf("mcpRevokeFor(") < offEnd && access.indexOf("mcpRevokeFor(", offEnd) === -1, "clientAccessSet calls it only where it turns a business off");
  const hook = cut("mcpRevokeFor");
  ok(hook !== null && /await mcpDataModule\(\)/.test(hook) && !/mcpModule\(\)|index\.mjs|mcpSettings|MCP_ENABLED/.test(hook), "mcpRevokeFor loads the data file alone, never the protocol library, and does not read the flag");
  ok(!/mcpCount|mcpCountOwner|mcpCountCall/.test(hook), "mcpRevokeFor takes no count");
  const block = connectorBlock();
  ok((block.match(/function mcpDataModule\(\) \{ return import\("\.\/mcp\/data\.mjs"\); \}/g) || []).length === 1 && (workerSrc.match(/import\("\.\/mcp\/data\.mjs"\)/g) || []).length === 1, "there is one data import function, and it is the one import of the data file");
  const dataSrc = (await import("node:fs")).readFileSync(new URL("../worker/mcp/data.mjs", import.meta.url), "utf8");
  ok(!/index\.mjs|tools\.mjs|@modelcontextprotocol/.test(dataSrc), "the data file imports neither the protocol module nor the library");
}

// ======================================================================
// 2. Behaviour. One world per case: business biz_1 with its owner login, an
// owner person, a staff person and a salesperson; and business biz_2.
// ======================================================================
const allLogs = [];
function world(o) {
  const w = makeWorld(Object.assign({ env: Object.assign({ PASSKEY_LOGIN_ENABLED: "1" }, (o && o.env) || {}) }, o && o.budget ? { budget: o.budget } : {}));
  w.A = plantBusiness(w.d);
  w.B = plantBusiness(w.d, { biz: "biz_2", name: "Second Co", username: "owner2", email: "owner2@example.test" });
  const person = w.d.raw.prepare("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status, accepted_at) VALUES (?, ?, ?, ?, ?, ?, 'active', '2026-11-01T00:00:00.000Z')");
  person.run("p_owner", "biz_1", "client", "Pat Owner", "+15550000001", "owner1");
  w.staff = plantLogin(w.d, "biz_1", "staff-sue", "staff", null);
  person.run("p_staff", "biz_1", "staff", "Sue Staff", "+15550000002", "staff-sue");
  w.seller = plantLogin(w.d, "biz_1", "seller-sam", "seller", "Sam Seller");
  person.run("p_seller", "biz_1", "seller", "Sam Seller", "+15550000003", "seller-sam");
  w.oldSeller = plantLogin(w.d, "biz_1", "old-seller", "seller", "Old Seller");
  person.run("p_owner2", "biz_2", "client", "Olga Owner", "+15550000004", "owner2");
  const key = w.d.raw.prepare("INSERT INTO login_passkeys (id, person_id, webauthn_registration_id, created_at) VALUES (?, ?, ?, '2026-11-01T00:00:00.000Z')");
  key.run("k_owner", "p_owner", "reg-owner"); key.run("k_staff", "p_staff", "reg-staff"); key.run("k_seller", "p_seller", "reg-seller");
  // The connections. In biz_1: one the owner's login approved, one the
  // owner's Google account approved. In biz_2: one of its own owner.
  plant(w.d, { conn: "c_login", user: "u_login", gen: 1, noOwner: true });
  plant(w.d, { conn: "c_google", user: "u_google", gen: 2, approverKind: "google", approverKey: "owner1@example.test", noOwner: true });
  plant(w.d, { biz: "biz_2", conn: "c_other", user: "u_other", gen: 1, approverKey: "owner2", noOwner: true });
  w.d.raw.exec("UPDATE ai_connections SET approver_person_id = 'p_owner' WHERE client_id = 'biz_1'; UPDATE ai_connections SET approver_person_id = 'p_owner2' WHERE client_id = 'biz_2';");
  if (!(o && o.noGen)) { w.genReady = (async () => { await w.ns.direct("mcpb:biz_1").mcpSetGen(2); await w.ns.direct("mcpb:biz_2").mcpSetGen(1); })(); }
  if (o && o.flag !== undefined) { w.env.MCP_ENABLED = o.flag; }
  return w;
}
const ADMIN = { email: "alice@apex.test", role: "alice", client_id: null, auth_method: "google", must_change_password: false, access_ended: false };
const OWNER = { username: "owner1", role: "client", login_role: "client", client_id: "biz_1", must_change_password: false, access_ended: false, auth_method: "password", token_hash: "h-owner" };
const SELLER = { username: "seller-sam", role: "client", login_role: "seller", seller_name: "Sam Seller", client_id: "biz_1", must_change_password: false, access_ended: false, auth_method: "password", token_hash: "h-seller" };
function request(w, who, body) {
  const req = new Request(API + "/api/test-hook", { method: "POST", headers: { "Content-Type": "application/json", "Authorization": "Bearer planted-session" }, body: JSON.stringify(body || {}) });
  w.W.AUTH_CACHE.set(req, who);
  return req;
}
// Runs one of the ten functions with the console captured and no network.
async function run(w, fn) {
  if (w.genReady) { await w.genReady; }
  const realLog = console.log, realErr = console.error, realFetch = globalThis.fetch;
  const lines = [];
  console.log = function (...a) { lines.push(a.join(" ")); };
  console.error = function (...a) { lines.push(a.join(" ")); };
  globalThis.fetch = async function () { throw new Error("no network in tests"); };
  let out = null, thrown = null;
  try { out = await fn(); } catch (e) { thrown = e; }
  finally { console.log = realLog; console.error = realErr; globalThis.fetch = realFetch; }
  lines.filter((l) => /^mcp_/.test(l)).forEach((l) => allLogs.push(l));
  let status = null, text = null;
  if (out && typeof out.status === "number" && typeof out.text === "function") { status = out.status; text = await out.text(); }
  return { out: out, thrown: thrown, status: status, text: text, lines: lines };
}
const revoked = (w) => w.d.all("SELECT id FROM ai_connections WHERE revoked_at IS NOT NULL ORDER BY id").map((r) => r.id).join(",");
const reasonOf = (w, id) => w.d.all("SELECT revoked_reason FROM ai_connections WHERE id = ?", id)[0].revoked_reason;
const aiSnapshot = (w) => JSON.stringify([w.d.all("SELECT * FROM ai_connections ORDER BY id"), w.d.all("SELECT * FROM ai_users ORDER BY id"), w.d.all("SELECT * FROM ai_action_log")]);
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };

// Each case: [name, the function it proves, how to run it, which connections end, the reason].
const CASES = [
  ["the owner person is disabled", "handlePostGmPersonStatus", (w) => w.W.handlePostGmPersonStatus("p_owner", "disable", request(w, ADMIN), w.env), "c_google,c_login", "person_disabled"],
  ["a staff person is disabled", "handlePostGmPersonStatus", (w) => w.W.handlePostGmPersonStatus("p_staff", "disable", request(w, OWNER), w.env), "", null],
  ["a salesperson is disabled", "handlePostGmPersonStatus", (w) => w.W.handlePostGmPersonStatus("p_seller", "disable", request(w, OWNER), w.env), "", null],
  ["the owner person is enabled (not the disable branch)", "handlePostGmPersonStatus", (w) => w.W.handlePostGmPersonStatus("p_owner", "enable", request(w, ADMIN), w.env), "", null],
  ["the owner's device is reported left", "handlePostGmPersonDeviceEvent", (w) => w.W.handlePostGmPersonDeviceEvent("p_owner", request(w, ADMIN, { reason: "left" }), w.env), "c_google,c_login", "device_left"],
  ["the owner reports a new phone", "handlePostGmPersonDeviceEvent", (w) => w.W.handlePostGmPersonDeviceEvent("p_owner", request(w, ADMIN, { reason: "new_phone" }), w.env), "c_google,c_login", "device_new_phone"],
  ["the owner's device is reported lost", "handlePostGmPersonDeviceEvent", (w) => w.W.handlePostGmPersonDeviceEvent("p_owner", request(w, ADMIN, { reason: "lost", when: "now" }), w.env), "c_google,c_login", "device_lost"],
  ["a staff member's device is reported lost", "handlePostGmPersonDeviceEvent", (w) => w.W.handlePostGmPersonDeviceEvent("p_staff", request(w, OWNER, { reason: "lost", when: "now" }), w.env), "", null],
  ["a passkey of the owner is removed", "handlePostGmPersonPasskeyRevoke", (w) => w.W.handlePostGmPersonPasskeyRevoke("p_owner", "k_owner", request(w, ADMIN), w.env), "c_google,c_login", "passkey_removed"],
  ["a passkey of a salesperson is removed", "handlePostGmPersonPasskeyRevoke", (w) => w.W.handlePostGmPersonPasskeyRevoke("p_seller", "k_seller", request(w, OWNER), w.env), "", null],
  ["a staff member's role is changed", "handlePostGmPersonRole", (w) => w.W.handlePostGmPersonRole("p_staff", request(w, OWNER, { role: "staff_finance" }), w.env), "", null],
  ["the owner changes the password", "handlePostClientChangePassword", (w) => w.W.handlePostClientChangePassword(request(w, OWNER, { new_password: "Correct-Horse-Battery-9!" }), w.env), "c_login", "password_changed"],
  ["a salesperson changes the password", "handlePostClientChangePassword", (w) => w.W.handlePostClientChangePassword(request(w, SELLER, { new_password: "Correct-Horse-Battery-9!" }), w.env), "", null],
  ["the owner's password is stopped after a lost device", "loginStopLostPassword", (w) => w.W.loginStopLostPassword(w.env, { id: "p_owner", client_id: "biz_1", role: "client", username: "owner1", phone_e164: "+15550000001" }), "c_google,c_login", "password_stopped"],
  ["a staff member's password is stopped after a lost device", "loginStopLostPassword", (w) => w.W.loginStopLostPassword(w.env, { id: "p_staff", client_id: "biz_1", role: "staff", username: "staff-sue", phone_e164: "+15550000002" }), "", null],
  ["an admin resets the owner's login", "handlePostClientLoginCreate", (w) => w.W.handlePostClientLoginCreate("biz_1", request(w, ADMIN), w.env), "c_login", "credential_reset"],
  ["an old salesperson login is turned off", "handlePostGmOldLoginStatus", (w) => w.W.handlePostGmOldLoginStatus("old-seller", "disable", request(w, OWNER), w.env), "", null],
  ["the legacy login cutover is applied", "legacyCutoverApply", async (w) => {
    w.d.raw.exec("INSERT INTO client_login_off (username, client_id, off_at, off_by) VALUES ('staff-sue', 'biz_1', 'x', 'x'), ('seller-sam', 'biz_1', 'x', 'x'), ('old-seller', 'biz_1', 'x', 'x')");
    return w.W.legacyCutoverApply(w.env, "biz_1", "alice");
  }, "c_google", "legacy_cutover"],
  ["the business is turned off", "clientAccessSet", (w) => w.W.clientAccessSet(w.env, "biz_1", true, { by: "alice", role: "alice" }, "staff"), "c_google,c_login", "access_off"],
  ["the business is turned on (not the off branch)", "clientAccessSet", (w) => w.W.clientAccessSet(w.env, "biz_1", false, { by: "alice", role: "alice" }, "staff"), "", null]
];
const proved = new Set();
const answers = {};
for (const flag of ["1", "0"]) {
  for (const [label, fnName, go, expected, reason] of CASES) {
    const w = world({ flag: flag });
    const r = await run(w, () => go(w));
    const tag = (flag === "0" ? "flag off: " : "") + label;
    ok(!r.thrown && (r.status === null || r.status === 200), tag + ": the action itself succeeded", r.thrown ? String(r.thrown && r.thrown.message) : [r.status, r.text && r.text.slice(0, 160)]);
    ok(revoked(w) === expected, tag + ": it revokes exactly " + (expected || "nothing"), revoked(w));
    if (expected) {
      proved.add(fnName);
      const ids = expected.split(",");
      ok(ids.every((id) => reasonOf(w, id) === reason), tag + ": the reason is " + reason, ids.map((id) => reasonOf(w, id)));
      ok(w.d.all("SELECT token_gen FROM ai_connections WHERE id = ?", ids[0])[0].token_gen > (ids[0] === "c_google" ? 2 : 1) && JSON.stringify(w.ns.gens("mcpb:biz_1")) === JSON.stringify(Object.fromEntries([["mcp_gen", 2]].concat(ids.slice().sort().map((id) => ["mcp_gen:" + id, 3])))) && JSON.stringify(w.ns.gens("mcpb:biz_2")) === JSON.stringify({ mcp_gen: 1 }), tag + ": the generation is raised in D1 and then in the object of that business only", w.ns.gens("mcpb:biz_1"));
      ok(w.ns.calls.every((x) => x.method === "mcpBumpGen" || x.name !== "mcpb:biz_1") && w.ns.calls.every((x) => x.method !== "mcpCount"), tag + ": it takes no count");
    } else {
      ok(w.ns.calls.length === 0, tag + ": the object is not touched", w.ns.calls.length);
    }
    ok(revoked(w).indexOf("c_other") === -1, tag + ": the connection of the other business stays alive");
    if (flag === "1") { answers[label] = [r.status, r.text === null ? JSON.stringify(r.out) : r.text]; }
  }
}
ok(TEN.every((n) => proved.has(n) || n === "handlePostGmPersonRole" || n === "handlePostGmOldLoginStatus"), "each hook that can reach an owner's connection was seen to revoke one", TEN.filter((n) => !proved.has(n)));
{
  // The role change and the old salesperson login can never be an owner's. The
  // revoke by person and by login is still proved on a connection planted for them.
  const w = world();
  w.d.raw.exec("UPDATE ai_connections SET approver_person_id = 'p_staff' WHERE id = 'c_google'");
  let r = await run(w, () => w.W.handlePostGmPersonRole("p_staff", request(w, OWNER, { role: "staff_finance" }), w.env));
  ok(r.status === 200 && revoked(w) === "c_google" && reasonOf(w, "c_google") === "role_changed", "handlePostGmPersonRole revokes a connection that person approved, and only that one", revoked(w));
  const w2 = world();
  w2.d.raw.exec("UPDATE ai_connections SET approver_key = 'old-seller' WHERE id = 'c_login'");
  r = await run(w2, () => w2.W.handlePostGmOldLoginStatus("old-seller", "disable", request(w2, OWNER), w2.env));
  ok(r.status === 200 && revoked(w2) === "c_login" && reasonOf(w2, "c_login") === "login_off", "handlePostGmOldLoginStatus revokes a connection that login approved, and only that one", revoked(w2));
}

// ---- revocation is permanent
{
  const w = world();
  await run(w, () => w.W.handlePostGmPersonStatus("p_owner", "disable", request(w, ADMIN), w.env));
  const after = aiSnapshot(w);
  const r = await run(w, () => w.W.handlePostGmPersonStatus("p_owner", "enable", request(w, ADMIN), w.env));
  ok(r.status === 200 && w.d.all("SELECT status FROM login_people WHERE id = 'p_owner'")[0].status === "active" && aiSnapshot(w) === after, "a person disabled then enabled stays disconnected: nothing comes back");
  const tok = await credential({ connectionId: "c_login", generation: 1 });
  ok((await w.send({ body: PING, token: tok })).status === 401, "the old access token is refused afterwards");
  const w2 = world();
  await run(w2, () => w2.W.clientAccessSet(w2.env, "biz_1", true, { by: "alice", role: "alice" }, "staff"));
  const off = aiSnapshot(w2);
  await run(w2, () => w2.W.clientAccessSet(w2.env, "biz_1", false, { by: "alice", role: "alice" }, "staff"));
  ok(aiSnapshot(w2) === off && revoked(w2) === "c_google,c_login", "a business turned off and on again stays disconnected");
}
// ---- the legacy cutover hook runs again and again
{
  const w = world();
  w.d.raw.exec("INSERT INTO client_login_off (username, client_id, off_at, off_by) VALUES ('staff-sue', 'biz_1', 'x', 'x'), ('seller-sam', 'biz_1', 'x', 'x'), ('old-seller', 'biz_1', 'x', 'x')");
  const first = await run(w, () => w.W.legacyCutoverApply(w.env, "biz_1", "alice"));
  const after = aiSnapshot(w), calls = w.ns.calls.length;
  const second = await run(w, () => w.W.legacyCutoverApply(w.env, "biz_1", "alice"));
  ok(first.out && first.out.ok === true && second.out && second.out.ok === true && aiSnapshot(w) === after && w.ns.calls.length === calls, "the legacy cutover hook run twice changes no row the second time and does not touch the object again");
  ok(revoked(w) === "c_google", "and it never revokes a login approved connection");
}
// ---- a hook that fails does not break its caller
{
  for (const [label, breakIt, word] of [
    ["the revoke statement throws", (w) => { w.d.throwsOn = /^UPDATE ai_connections/; }, "mcp_hook Error"],
    ["the counter object throws", (w) => { w.ns.get = function () { throw new Error("DO down"); }; }, "mcp_bump Error"],
    ["the counter binding is missing", (w) => { delete w.env.CLAUDE_BUDGET; }, "mcp_bump Error"]
  ]) {
    const w = world();
    await w.genReady;
    breakIt(w);
    const r = await run(w, () => w.W.handlePostGmPersonStatus("p_owner", "disable", request(w, ADMIN), w.env));
    ok(r.status === 200 && r.text === answers["the owner person is disabled"][1] && !r.thrown, "when " + label + ": the caller's answer is unchanged", [r.status, r.text && r.text.slice(0, 100)]);
    ok(r.lines.filter((l) => /^mcp_/.test(l)).join("|").indexOf(word) !== -1, "when " + label + ": the log holds the fixed word and the error name", r.lines.filter((l) => /^mcp_/.test(l)));
    if (word === "mcp_bump Error") { ok(revoked(w) === "c_google,c_login" && w.d.alerts().length === 0, "when " + label + ": the revoke has still happened in D1, and no alert is sent", revoked(w)); }
    // Run 3 (F1): a revoke that failed is not silent.
    else { ok(w.d.alerts().length === 1 && /^Apex Claude connector: a revoke failed for business biz_1 at UTC hour /.test(w.d.alerts()[0]), "when " + label + ": one alert of kind revoke_failed is sent", w.d.alerts()); }
    const r2 = await run(w, () => w.W.clientAccessSet(w.env, "biz_1", true, { by: "alice", role: "alice" }, "staff"));
    ok(!r2.thrown && w.d.all("SELECT 1 AS x FROM client_access_off WHERE client_id = 'biz_1'").length === 1, "when " + label + ": turning the business off still works");
  }
}
// ---- Run 3 (F1) changed this rule: a missing COLUMN is a failure of the hook, never quiet
{
  const w = world();
  await w.genReady;
  w.d.raw.exec("ALTER TABLE ai_connections DROP COLUMN exchanged_at");
  const r = await run(w, () => w.W.handlePostGmPersonStatus("p_owner", "disable", request(w, ADMIN), w.env));
  ok(r.status === 200 && r.text === answers["the owner person is disabled"][1] && !r.thrown, "ai_connections lacks exchanged_at: the hook's caller answers as before", [r.status, r.text && r.text.slice(0, 100)]);
  ok(r.lines.filter((l) => /^mcp_/.test(l)).indexOf("mcp_hook Error") !== -1, "the missing column logs the fixed word mcp_hook and the error name", r.lines.filter((l) => /^mcp_/.test(l)));
  ok(w.d.alerts().length === 1 && /^Apex Claude connector: a revoke failed for business biz_1 at UTC hour /.test(w.d.alerts()[0]), "the missing column sends one alert of kind revoke_failed", w.d.alerts());
  const r2 = await run(w, () => w.W.clientAccessSet(w.env, "biz_1", true, { by: "alice", role: "alice" }, "staff"));
  ok(!r2.thrown && w.d.alerts().length === 1, "a second failing hook in the same hour does not break its caller and sends no second alert", w.d.alerts().length);
}
// ---- the connector's tables are missing: nothing changes, the caller's answer is the same, quietly
for (const [label, fnName, go] of CASES.filter((c) => c[3] !== "" || c[1] === "handlePostGmPersonRole" || c[1] === "handlePostGmOldLoginStatus")) {
  const w = world();
  await w.genReady;
  w.d.raw.exec("ALTER TABLE ai_connections RENAME TO gone_connections");
  const before = JSON.stringify(w.d.all("SELECT * FROM gone_connections ORDER BY id"));
  const r = await run(w, () => go(w));
  // Random tokens (an invite link, a temporary password) and times differ from run to run.
  const same = (text) => String(text).replace(/[A-Za-z0-9_-]{20,}/g, "~").replace(/\d{4}-\d{2}-\d{2}T[0-9:.]+Z/g, "~").replace(/"temp_password":"[^"]*"/g, "~");
  ok(!r.thrown && same(r.text === null ? JSON.stringify(r.out) : r.text) === same(answers[label][1]) && r.status === answers[label][0], "tables missing, " + label + " (" + fnName + "): the caller's answer is unchanged", [r.status, r.text && r.text.slice(0, 120)]);
  ok(JSON.stringify(w.d.all("SELECT * FROM gone_connections ORDER BY id")) === before && w.ns.calls.length === 0 && r.lines.every((l) => !/^mcp_/.test(l)), "tables missing, " + label + ": it changes nothing, touches no object and logs nothing", r.lines.filter((l) => /^mcp_/.test(l)));
  ok(w.d.alerts().length === 0, "tables missing, " + label + ": the missing table sends no alert", w.d.alerts());
}

ok(allLogs.every((l) => /^(mcp_[a-z_]+ [A-Za-z]*|mcp_rows \d+ \d+ \d+)$/.test(l) && l.indexOf(KEY) === -1), "every connector log line is a fixed word with an error name, or the mcp_rows line", allLogs.filter((l) => !/^(mcp_[a-z_]+ [A-Za-z]*|mcp_rows \d+ \d+ \d+)$/.test(l)).slice(0, 4));
void ORIGIN; void mod; void clock; void session;
T.done();
