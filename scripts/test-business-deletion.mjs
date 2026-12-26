// Runs C and D: closure, warnings (push and banner only), the owner's delete and keep,
// a non owner's own sign in, the registry and dry run, the records download, the
// deletion engine and its locks, the stop of overdue charges and the in app cancel.
// The REAL Worker through its real router on an in-memory SQLite (live schema plus
// migrations), with fake Stripe, Stytch and push. Nothing is sent anywhere and no
// live database is touched.
//
//   node scripts/test-business-deletion.mjs
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { newBilling, sha } from "./fixtures/billing-world.mjs";

const log = console.log;
console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|---)/.test(s)) { log(s); } };
console.error = function () {};
let fail = 0, pass = 0;
const ok = (c, m, extra) => { log((c ? "PASS  " : "FAIL  ") + m + (c || !extra ? "" : "  :: " + String(extra).slice(0, 300))); if (c) { pass++; } else { fail++; } };
const root = new URL("../", import.meta.url);
const MIG = "migrations/2026-12-07_business_deletion.sql";
const DAY = 86400000;
const et = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms === undefined ? Date.now() : ms));
const addDays = (ymd, n) => new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10) + n)).toISOString().slice(0, 10);
// A tick at minute 37 of an hour that is not quiet in New York (3 PM Eastern) and not the 4 hour block.
function tickAt(dayOffset) {
  const d = new Date(Date.now() + (dayOffset || 0) * DAY);
  const ymd = et(d.getTime());
  for (let h = 0; h < 24; h++) {
    const t = new Date(ymd + "T" + String(h).padStart(2, "0") + ":37:00Z");
    const hh = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(t));
    if (hh === 15 && et(t.getTime()) === ymd) { return t; }
  }
  throw new Error("no tick");
}

async function world(o) {
  o = o || {};
  const env = Object.assign({ BILLING_TOKEN_KEY: "billing-token-key-for-tests-0123456789" }, o.unset ? {} : { DELETION_ENABLED: "1", DELETION_ARMED_CLIENT_IDS: o.armed === undefined ? "client-1" : o.armed }, o.env || {});
  const w = await newBilling({ migrations: o.noTable ? [] : [MIG], env: env });
  const d = w.d, CID = w.CID;
  d.x("UPDATE clients SET plan = 'business_system', package = NULL WHERE id = ?", CID);
  d.x("INSERT INTO clients (id, name, plan, language) VALUES ('client-2', 'Other Business', 'business_system', 'pt')");
  d.x("INSERT INTO clients (id, name, plan) VALUES ('test-client-temp-001', 'Test', 'business_system')");
  d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status, stytch_user_id) VALUES ('p-owner', ?, 'client', 'Pat Owner', '+14075550101', 'owner1', 'active', 'stytch-owner')", CID);
  const fresh = new Date(Date.now() + 30 * DAY - 60000).toISOString();
  const add = (u, cid, role, person) => {
    d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (?, ?, 'x', 0, ?, ?)", u, cid, role, u);
    w.tokens[u] = "capt_" + sha("tok-" + u).slice(0, 40);
    d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, ?, ?, ?)", sha(w.tokens[u]), cid, u, new Date(Date.now() + 3600000).toISOString());
    if (person) { d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status, stytch_user_id) VALUES (?, ?, ?, ?, ?, ?, 'active', ?)", person[0], cid, role, u, person[1], u, person[2]); }
  };
  add("partner1", CID, "partner", ["p-partner", "+14075550102", "stytch-partner"]);
  add("staff1", CID, "staff", ["p-staff", "+14075550103", "stytch-shared"]);
  add("owner2", "client-2", "client", ["p-owner2", "+14075550201", "stytch-owner2"]);
  add("staff2", "client-2", "staff", ["p-staff2", "+14075550103", "stytch-shared"]);
  add("ownertest", "test-client-temp-001", "client", null);
  w.freshen = (u) => d.x("UPDATE client_auth_tokens SET expires_at = ? WHERE token_hash = ?", fresh, sha(w.tokens[u]));
  d.x("INSERT INTO users (email, role) VALUES ('dev@apex.test', 'developer')");
  w.tokens.dev = await w.google.token("dev@apex.test", Math.floor(Date.now() / 1000) + 3600);
  d.x("INSERT INTO push_subscriptions (id, user_email, endpoint, p256dh, auth) VALUES ('ps-owner', 'login:owner1', 'https://push.test/o', 'k', 'a')");
  d.x("INSERT INTO push_subscriptions (id, user_email, endpoint, p256dh, auth) VALUES ('ps-partner', 'login:partner1', 'https://push.test/p', 'k', 'a')");
  d.x("INSERT INTO push_subscriptions (id, user_email, endpoint, p256dh, auth) VALUES ('ps-owner2', 'login:owner2', 'https://push.test/o2', 'k', 'a')");
  w.touched = (id) => { const r = d.one("SELECT last_error, last_sent_at FROM push_subscriptions WHERE id = ?", id); return !!(r && (r.last_error || r.last_sent_at)); };
  w.go = (m, p, b, who) => w.req(m, p, b, { who: who });
  w.closure = () => d.one("SELECT * FROM business_closures WHERE client_id = ? AND state = 'open'", CID);
  // Business data in both businesses.
  for (const cid of [CID, "client-2"]) {
    d.x("INSERT INTO gm_leads (id, client_id, cliente, telefone) VALUES (?, ?, 'Jordan', '8135550111')", "lead-" + cid, cid);
    d.x("INSERT INTO gm_estimates (id, client_id, lead_id, number, revision, status, mode, job_name, customer_name, valid_until, schedule_json, public_token, created_by) VALUES (?, ?, ?, 'EST-1', 1, 'sent', 'single', 'Patio', 'Jordan', '2027-01-01', '[]', ?, 'x')", "est-" + cid, cid, "lead-" + cid, sha("pub-" + cid).slice(0, 48));
    d.x("INSERT INTO gm_estimate_options (id, estimate_id, tier, label, sort_order, subtotal_cents, total_cents) VALUES (?, ?, 'single', 'single', 0, 100, 100)", "opt-" + cid, "est-" + cid);
    d.x("INSERT INTO gm_estimate_items (id, estimate_id, option_id, category, item_name, line_type, qty, rate_cents, amount_cents, sort_order) VALUES (?, ?, ?, 'W', 'Patio', 'standard', 1, 100, 100, 0)", "it-" + cid, "est-" + cid, "opt-" + cid);
    d.x("INSERT INTO gm_jobs (id, client_id, obra, lead_id) VALUES (?, ?, 'Patio', ?)", "job-" + cid, cid, "lead-" + cid);
    d.x("INSERT INTO gm_job_photos (id, job_id, client_id, r2_key, content_type) VALUES (?, ?, ?, ?, 'image/jpeg')", "ph-" + cid, "job-" + cid, cid, "job-photos/" + cid + "/a.jpg");
    await w.env.ASSETS.put("job-photos/" + cid + "/a.jpg", "jpg");
    await w.env.ASSETS.put("estimates/est-" + cid + "/snapshot-r1.json", "{}");
    await w.env.ASSETS.put("doc-pdfs/" + cid + "/estimate/x.pdf", "pdf");
  }
  await w.env.ASSETS.put("contracts/admin/statedoc-x.pdf", "admin");
  // R2 list as the real one pages it: at most "limit" keys, then a cursor.
  w.env.ASSETS.list = async function (o) {
    const all = [...w.env.ASSETS.m.keys()].filter((k) => k.indexOf(o.prefix || "") === 0).sort();
    const from = o.cursor ? Number(o.cursor) : 0, lim = Math.min(o.limit || 1000, 1000);
    const objects = all.slice(from, from + lim).map((k) => ({ key: k }));
    return from + lim < all.length ? { objects: objects, truncated: true, cursor: String(from + lim) } : { objects: objects, truncated: false };
  };
  // D1's limits, enforced: no compound SELECT of more than 5 terms, at most 100 bound values.
  const prep = w.env.DB.prepare;
  w.env.DB.prepare = function (sql) {
    if ((String(sql).match(/\bUNION\b/gi) || []).length > 4) { throw new Error("too many terms in compound SELECT"); }
    const st = prep.call(w.env.DB, sql);
    const bind = st.bind;
    st.bind = function () { if (arguments.length > 100) { throw new Error("too many SQL variables"); } return bind.apply(st, arguments); };
    return st;
  };
  return w;
}
const countAll = (w, cid) => {
  const tables = w.d.q("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((r) => r.name);
  const out = {};
  for (const t of tables) {
    const cols = w.d.q("PRAGMA table_info(" + t + ")").map((c) => c.name);
    if (cols.indexOf("client_id") === -1) { continue; }
    // A table made WITHOUT ROWID (the AI connector's) is read in the order of its first column.
    const noRowid = /WITHOUT ROWID/i.test(w.d.one("SELECT sql FROM sqlite_master WHERE name = ?", t).sql || "");
    out[t] = JSON.stringify(w.d.q("SELECT * FROM " + t + " WHERE client_id = ? ORDER BY " + (noRowid ? "1" : "rowid"), cid));
  }
  return out;
};

console.log("--- switches unset: nothing is possible ---");
{
  const w = await world({ unset: true });
  w.freshen("owner1");
  const r = await w.go("POST", "/api/me/delete-business", {}, "owner1");
  ok(r.status === 409 && r.json.error_en === "This is not available yet." && w.d.one("SELECT COUNT(*) n FROM business_closures").n === 0, "DELETION_ENABLED unset: the owner's delete answers not available and writes nothing", r.text);
  const c = await w.go("GET", "/api/me/closure", undefined, "owner1");
  ok(c.status === 200 && c.json.armed === false && c.json.show === false, "the screen data says not armed (the run B dialog stays)", c.text);
  w.freshen("partner1");
  const m = await w.go("POST", "/api/me/delete", {}, "partner1");
  ok(m.status === 409 && w.d.one("SELECT COUNT(*) n FROM client_logins WHERE username = 'partner1'").n === 1, "DELETION_ENABLED unset: a non owner's delete changes nothing", m.text);
  const dc = await w.go("POST", "/api/admin/deletions/cancel", { client_id: w.CID, paid_end: "2026-12-01" }, "dev");
  ok(dc.status === 409, "DELETION_ENABLED unset: recording a cancellation is refused", dc.text);
  const rec = await w.W.businessRecordCancel(w.env, w.CID, "2026-12-01", "web", "test");
  ok(rec.ok === false && rec.why === "setting_unset", "businessRecordCancel refuses with the setting unset");
  const t = await w.W.closureTick(w.env, tickAt(0));
  ok(t.ran === true && t.closures === 0 && w.d.one("SELECT COUNT(*) n FROM deletion_jobs").n === 0, "the tick finds nothing and queues nothing");
}
{
  const w = await world({ noTable: true });
  w.freshen("owner1");
  const r = await w.go("POST", "/api/me/delete-business", {}, "owner1");
  ok(r.status === 409 && /not available/.test(r.json.error_en), "migration not applied: not available, nothing changes", r.text);
}

console.log("--- the owner's delete request (armed) ---");
{
  const w = await world();
  ok((await w.go("POST", "/api/me/delete-business", {}, null)).status === 401, "not signed in: 401");
  for (const who of ["partner1", "staff1", "seller-sam"]) {
    const r = await w.go("POST", "/api/me/delete-business", {}, who);
    ok(r.status === 403, who + " cannot delete the business: 403", r.text);
  }
  const bad = await w.go("POST", "/api/me/delete-business", { client_id: "client-2" }, "owner1");
  ok(bad.status === 400, "a body naming another business: 400", bad.text);
  const stale = await w.go("POST", "/api/me/delete-business", {}, "owner1");
  ok(stale.status === 403 && stale.json.code === "fresh_check", "an old session without the password: 403, asked for the password", stale.text);
  const wrong = await w.go("POST", "/api/me/delete-business", { password: "nope" }, "owner1");
  ok(wrong.status === 403 && wrong.json.code === "wrong_password", "a wrong password: 403", wrong.text);
  ok(w.d.one("SELECT COUNT(*) n FROM business_closures").n === 0, "nothing recorded by the refused tries");
  w.freshen("owner1");
  const r = await w.go("POST", "/api/me/delete-business", {}, "owner1");
  const c = w.closure();
  ok(r.status === 200 && c && c.kind === "delete" && c.all_date === addDays(et(), 30), "a fresh owner session records a delete closure dated 30 days later", r.text);
  ok(r.json.deletion_date === c.all_date && r.json.received_date === et(), "the answer carries the received date and the date the server will use");
  const pushes = w.d.q("SELECT * FROM closure_notices WHERE closure_id = ? AND channel = 'push'", c.id);
  const quiet = w.d.q("SELECT 1 FROM closure_notices").length === 0;
  ok(pushes.length === 1 || quiet, "the first warning is pushed and recorded at the request (or held in quiet hours)", JSON.stringify(pushes));
  ok(!w.touched("ps-partner") && !w.touched("ps-owner2"), "no push went to a partner or to another business");
  const again = await w.go("POST", "/api/me/delete-business", {}, "owner1");
  ok(again.status === 200 && again.json.closure_id === c.id && w.d.one("SELECT COUNT(*) n FROM business_closures").n === 1, "a second press returns the same request");
  const sub = await w.go("GET", "/api/me/closure", undefined, "partner1");
  ok(sub.status === 200 && sub.json.show === true && sub.json.role === "partner", "a partner sees the banner data, never the button");
  const sell = await w.go("GET", "/api/me/closure", undefined, "seller-sam");
  ok(sell.status === 200 && sell.json.show === false, "a salesperson sees nothing");

  console.log("--- the banner proof ---");
  const body = { closure_id: c.id, stage: "all", erase_date: c.all_date };
  ok((await w.go("POST", "/api/me/closure/shown", body, null)).status === 401, "proof unauthenticated: 401");
  ok((await w.go("POST", "/api/me/closure/shown", body, "partner1")).status === 403, "proof from a partner: 403");
  ok((await w.go("POST", "/api/me/closure/shown", body, "staff1")).status === 403, "proof from staff: 403");
  const prev = await w.req("POST", "/api/me/closure/shown?previewAs=" + w.CID, body, { who: "dev" });
  ok(prev.status === 403, "proof from a developer previewing as the business: 403", prev.text);
  ok((await w.go("POST", "/api/me/closure/shown", Object.assign({}, body, { erase_date: "2030-01-01" }), "owner1")).status === 400, "proof for another date: 400");
  const sh = await w.go("POST", "/api/me/closure/shown", body, "owner1");
  ok(sh.status === 200 && JSON.stringify(sh.json.proved) === JSON.stringify(["30"]), "the owner's view proves the 30 day warning only (the 7 day one is not due)", sh.text);
  const sh2 = await w.go("POST", "/api/me/closure/shown", body, "owner1");
  ok(sh2.status === 200 && sh2.json.proved.length === 0 && w.d.q("SELECT 1 FROM closure_notices WHERE channel = 'banner'").length === 1, "the proof is recorded once");

  console.log("--- keep my business, then delete again ---");
  const keepBad = await w.go("POST", "/api/me/keep-business", {}, "partner1");
  ok(keepBad.status === 403, "a partner cannot keep the business: 403");
  const keep = await w.go("POST", "/api/me/keep-business", {}, "owner1");
  ok(keep.status === 200 && !w.closure() && w.d.one("SELECT state FROM business_closures WHERE id = ?", c.id).state === "kept", "Keep my business ends the delete");
  const re = await w.go("POST", "/api/me/delete-business", {}, "owner1");
  ok(re.status === 200 && re.json.closure_id !== c.id && w.d.q("SELECT 1 FROM closure_notices WHERE closure_id = ? AND channel = 'banner'", re.json.closure_id).length === 0,
    "deleting again makes a NEW request with no proof carried over");
}
{
  const w = await world();
  w.d.x("INSERT INTO invoices (id, client_id, number, amount_cents, status) VALUES ('inv-1', ?, 'A-1', 100, 'paid')", w.CID);
  w.freshen("owner1");
  const r = await w.go("POST", "/api/me/delete-business", {}, "owner1");
  ok(r.status === 403 && r.json.consulting === true && w.d.one("SELECT COUNT(*) n FROM business_closures").n === 0, "a business with consulting history is refused up front", r.text);
  ok(await w.W.deletionConsultingHistory(w.env, w.CID) === true && await w.W.deletionConsultingHistory(w.env, "client-2") === false, "one function decides consulting history");
}
{
  const w = await world({ armed: "client-2" });
  w.freshen("owner1");
  const r = await w.go("POST", "/api/me/delete-business", {}, "owner1");
  ok(r.status === 409, "a business not in DELETION_ARMED_CLIENT_IDS: not available", r.text);
  const t = await world({ armed: "all" });
  t.freshen("ownertest");
  const tr = await t.go("POST", "/api/me/delete-business", {}, "ownertest");
  ok(tr.status === 409 && t.d.one("SELECT COUNT(*) n FROM business_closures").n === 0, "the test business is refused even when every business is armed", tr.text);
}

console.log("--- dates ---");
{
  const w = await world();
  const d1 = w.W.closureDates("cancel", null, "2028-02-29");
  ok(d1.records_date === "2029-02-28" && d1.pictures_date === "2028-05-29", "cancel: records 1 year after the paid end (02/29 becomes 02/28), pictures 90 days after", JSON.stringify(d1));
  const d2 = w.W.closureDates("delete", "2026-12-07", null);
  ok(d2.all_date === "2027-01-06", "delete: 30 days after the request, whatever the paid period", JSON.stringify(d2));
  const can = await w.go("POST", "/api/admin/deletions/cancel", { client_id: w.CID, paid_end: "2026-12-01", source: "web" }, "dev");
  ok(can.status === 200 && can.json.records_date === "2027-12-01" && can.json.pictures_date === "2027-03-01", "developer records a cancellation with the dates", can.text);
  const twice = await w.go("POST", "/api/admin/deletions/cancel", { client_id: w.CID, paid_end: "2026-12-01", source: "web" }, "dev");
  ok(twice.status === 409, "a second cancel over an open closure is refused");
  ok((await w.go("POST", "/api/admin/deletions/cancel", { client_id: w.CID, paid_end: "2026-12-01" }, "owner1")).status === 403, "an owner cannot record a cancellation: 403");
  w.freshen("owner1");
  const del = await w.go("POST", "/api/me/delete-business", {}, "owner1");
  const cancelRow = w.d.one("SELECT * FROM business_closures WHERE kind = 'cancel'");
  ok(del.status === 200 && cancelRow.state === "replaced" && w.closure().replaces_id === cancelRow.id, "delete during a cancel: the cancel ends as replaced and the delete points to it");
  await w.go("POST", "/api/me/keep-business", {}, "owner1");
  const back = w.closure();
  ok(back && back.kind === "cancel" && back.id !== cancelRow.id && back.records_date === cancelRow.records_date, "Keep my business returns to a NEW cancel row with the original dates");
  const rs = await w.go("POST", "/api/admin/deletions/restart", { client_id: w.CID }, "dev");
  ok(rs.status === 200 && !w.closure(), "a restart ends the closure");
}

console.log("--- the deletion engine and its locks ---");
async function dueWorld(o) {
  const w = await world(o);
  w.freshen("owner1");
  await w.go("POST", "/api/me/delete-business", {}, "owner1");
  const c = w.closure();
  // Move the request 40 days back so the date has come and both warnings are 7+ days overdue without proof.
  const req = new Date(Date.now() - 40 * DAY).toISOString();
  w.d.x("UPDATE business_closures SET requested_at = ?, all_date = ? WHERE id = ?", req, et(), c.id);
  return { w: w, c: w.closure() };
}
{
  const { w, c } = await dueWorld();
  // Connector security review 2026-12-07: the AI connector's own rows of a business go with it.
  for (const f of ["2026-12-07_claude_connector.sql", "2026-12-08_claude_connector_actions.sql"]) { w.d.raw.exec(readFileSync(new URL("../migrations/" + f, import.meta.url), "utf8")); }
  for (const cid of [w.CID, "client-2"]) {
    w.d.x("INSERT INTO ai_users (id, client_id, status, created_at, updated_at) VALUES (?, ?, 'active', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')", "aiu-" + cid, cid);
    w.d.x("INSERT INTO ai_connections (id, ai_user_id, client_id, approver_kind, approver_key, resource, token_gen) VALUES (?, ?, ?, 'login', 'owner1', 'https://connector.example/mcp', 1)", "aic-" + cid, "aiu-" + cid, cid);
    w.d.x("INSERT INTO ai_auth_requests (id, client_id, state, created_at, expires_at) VALUES (?, ?, 's', '2026-12-01T10:00:00.000Z', '2026-12-01T10:10:00.000Z')", "air-" + cid, cid);
    w.d.x("INSERT INTO ai_estimate_drafts (id, client_id, body, created_at, updated_at) VALUES (?, ?, ?, '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')", "aid-" + cid, cid, JSON.stringify({ customer_name: "Maria Customer", customer_email: "maria@example.test" }));
    w.d.x("INSERT INTO ai_action_log (client_id, seq, at, tool, result) VALUES (?, 1, '2026-12-01T10:00:00.000Z', 'get_lead', 'ok')", cid);
  }
  const before2 = countAll(w, "client-2");
  const usersBefore = w.d.q("SELECT * FROM users WHERE client_id IS NULL OR client_id != ?", w.CID);
  await w.W.closureTick(w.env, tickAt(0));
  ok(w.d.one("SELECT COUNT(*) n FROM deletion_jobs").n === 0, "no approval: nothing is queued on the date");
  ok(w.d.q("SELECT 1 FROM closure_notices WHERE closure_id = ? AND channel = 'approval_alert'", c.id).length === 1, "she is alerted that it waits for her approval");
  await w.W.closureTick(w.env, tickAt(0));
  ok(w.d.q("SELECT 1 FROM closure_notices WHERE channel = 'approval_alert'").length === 1, "the alert is not repeated the same day");
  const card = await w.go("GET", "/api/admin/deletions", undefined, "dev");
  const item = card.json && card.json.items && card.json.items[0];
  ok(card.status === 200 && item && item.stages[0].blocks.indexOf("waiting_approval") !== -1 && item.owner && typeof item.owner.devices === "number", "the developer view shows what blocks it and the owner facts", card.text);
  ok(w.d.one("SELECT COUNT(*) n FROM closure_approvals").n === 0, "opening the list approved nothing");
  ok((await w.go("GET", "/api/admin/deletions", undefined, "owner1")).status === 403, "the developer view is refused to an owner");
  ok((await w.go("POST", "/api/admin/deletions/approve", { closure_id: c.id, stage: "all", erase_date: c.all_date }, "owner1")).status === 403, "approval by a non developer: 403");
  const ap = await w.go("POST", "/api/admin/deletions/approve", { closure_id: c.id, stage: "all", erase_date: c.all_date }, "dev");
  ok(ap.status === 200, "she approves with one button", ap.text);
  // Legal hold blocks.
  await w.go("POST", "/api/admin/deletions/hold", { client_id: w.CID, on: true }, "dev");
  await w.W.closureTick(w.env, tickAt(0));
  ok(w.d.one("SELECT COUNT(*) n FROM deletion_jobs").n === 0, "a legal hold alone blocks the stage");
  await w.go("POST", "/api/admin/deletions/hold", { client_id: w.CID, on: false }, "dev");
  // Unset setting blocks.
  w.env.DELETION_ENABLED = "";
  await w.W.closureTick(w.env, tickAt(0));
  ok(w.d.one("SELECT COUNT(*) n FROM deletion_jobs").n === 0, "the setting unset alone blocks the stage");
  w.env.DELETION_ENABLED = "1";
  w.env.DELETION_ARMED_CLIENT_IDS = "client-9";
  await w.W.closureTick(w.env, tickAt(0));
  ok(w.d.one("SELECT COUNT(*) n FROM deletion_jobs").n === 0, "an unarmed business alone blocks the stage");
  w.env.DELETION_ARMED_CLIENT_IDS = "client-1";
  // Runs: queue and batches.
  let runs = 0;
  for (let i = 0; i < 60 && w.d.one("SELECT state FROM business_closures WHERE id = ?", c.id).state === "open"; i++) {
    await w.W.closureTick(w.env, tickAt(0));
    const j = w.d.one("SELECT id FROM deletion_jobs WHERE state IN ('queued', 'running')");
    if (j) { w.d.x("UPDATE deletion_jobs SET lease_until = NULL WHERE id = ?", j.id); }
    runs++;
  }
  ok(runs <= 20, "it finishes in at most 20 hourly runs (" + runs + ")");
  const job = w.d.one("SELECT * FROM deletion_jobs");
  ok(job && job.state === "done", "the job runs to the end in batches", JSON.stringify(job));
  const after = countAll(w, w.CID);
  const leftover = Object.keys(after).filter((t) => after[t] !== "[]" && w.W.deletionRegistry().tables[t] && w.W.deletionRegistry().tables[t].action === "delete");
  ok(leftover.length === 0, "business A has no rows left outside the keep list", leftover.join(" "));
  ok(w.d.one("SELECT COUNT(*) n FROM gm_estimate_items WHERE estimate_id = 'est-client-1'").n === 0, "child rows without a client_id are gone too");
  ok(["ai_users", "ai_connections", "ai_auth_requests", "ai_estimate_drafts"].every((t) => w.d.one("SELECT COUNT(*) n FROM " + t + " WHERE client_id = ?", w.CID).n === 0),
    "the AI connector's rows of business A are gone: its assistant, its connection, its requests and the estimate drafts with customer details");
  ok(w.d.one("SELECT COUNT(*) n FROM ai_action_log WHERE client_id = ?", w.CID).n === 1, "the connector's add only log row is kept (ids and tool names only)");
  ok(JSON.stringify(countAll(w, "client-2")) === JSON.stringify(before2), "business B is byte for byte unchanged");
  ok(JSON.stringify(w.d.q("SELECT * FROM users WHERE client_id IS NULL OR client_id != ?", w.CID)) === JSON.stringify(usersBefore), "no users row of anyone else changed");
  const keys = [...w.env.ASSETS.m.keys()];
  ok(!keys.some((k) => k.indexOf("client-1") !== -1) && keys.indexOf("job-photos/client-2/a.jpg") !== -1 && keys.indexOf("contracts/admin/statedoc-x.pdf") !== -1, "A's files are gone, B's and Apex's stay", keys.join(" "));
  const cl = w.d.one("SELECT * FROM clients WHERE id = ?", w.CID);
  ok(cl && cl.phone === null && cl.email === null && cl.archived === 1, "the clients row stays with personal fields emptied");
  ok(w.d.one("SELECT state FROM business_closures WHERE id = ?", c.id).state === "done" && w.d.q("SELECT 1 FROM closure_notices WHERE channel = 'done_push'").length === 1, "the closure is done and the Done push was recorded");
  const pub = await w.req("GET", "/api/public/estimates/" + sha("pub-client-1").slice(0, 48));
  ok(pub.status === 410 && pub.json.error_en === "This document is no longer available.", "a public document link answers no longer available", pub.text);
  const ka = await w.go("POST", "/api/me/keep-business", {}, "owner1");
  ok(ka.status === 401 || ka.status === 403, "nobody of the business can sign in any more", ka.status);
  const twice = await w.W.executeBusinessDeletion(w.env, job.id);
  ok(twice.ran === false || twice.blocked || twice.done !== true, "running the finished job again changes nothing");
}
{
  const { w, c } = await dueWorld({ armed: "all" });
  w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = 'test-client-temp-001'");
  const g = await w.W.deletionGate(w.env, "test-client-temp-001");
  ok(g.ok === false && g.why === "test_business", "the test client is refused by the gate even when armed");
  await w.go("POST", "/api/admin/deletions/approve", { closure_id: c.id, stage: "all", erase_date: c.all_date }, "dev");
  await w.W.closureTick(w.env, tickAt(0));
  const j = w.d.one("SELECT * FROM deletion_jobs");
  // Keep my business after the first destructive step is refused.
  for (let i = 0; i < 4; i++) { w.d.x("UPDATE deletion_jobs SET lease_until = NULL"); await w.W.executeBusinessDeletion(w.env, j.id); }
  const k = w.d.one("SELECT destructive_at FROM deletion_jobs WHERE id = ?", j.id);
  const keep = await w.W.businessRestart(w.env, w.CID, "dev");
  ok(k.destructive_at && keep.ok === false && keep.why === "deletion_started", "restart is refused after the first destructive step", JSON.stringify(keep));
  // Two runs at once: the lease lets only one work.
  w.d.x("UPDATE deletion_jobs SET lease_until = NULL");
  const both = await Promise.all([w.W.executeBusinessDeletion(w.env, j.id), w.W.executeBusinessDeletion(w.env, j.id)]);
  ok(both.filter((b) => b.ran).length === 1, "two ticks at once: only one claims the job");
}
{
  const { w, c } = await dueWorld();
  await w.go("POST", "/api/admin/deletions/approve", { closure_id: c.id, stage: "all", erase_date: c.all_date }, "dev");
  // Queue without running: a lease in the future keeps the tick's batch away.
  w.d.x("INSERT INTO deletion_jobs (id, client_id, closure_id, stage, erase_date, requested_at, state, step, lease_until) VALUES ('dj-x', ?, ?, 'all', ?, ?, 'queued', 'lock', ?)", w.CID, c.id, c.all_date, new Date().toISOString(), new Date(Date.now() + 3600000).toISOString());
  const keep = await w.go("POST", "/api/me/keep-business", {}, "owner1");
  ok(keep.status === 200 && w.d.one("SELECT state FROM deletion_jobs").state === "cancelled", "Keep my business before anything was removed ends the job in the same batch", keep.text);
  // After only the lock (nothing removed): a restart ends it and lifts the lock.
  await w.go("POST", "/api/me/delete-business", {}, "owner1");
  const c2 = w.closure();
  w.d.x("UPDATE business_closures SET all_date = ? WHERE id = ?", et(), c2.id);
  w.d.x("INSERT INTO deletion_jobs (id, client_id, closure_id, stage, erase_date, requested_at, state, step) VALUES ('dj-y', ?, ?, 'all', ?, ?, 'queued', 'keys')", w.CID, c2.id, et(), new Date().toISOString());
  w.d.x("INSERT INTO client_access_off (client_id, off_at, off_by, source) VALUES (?, ?, 'deletion', 'deleted')", w.CID, new Date().toISOString());
  const rs = await w.W.businessRestart(w.env, w.CID, "dev");
  ok(rs.ok === true && w.d.one("SELECT COUNT(*) n FROM client_access_off WHERE client_id = ?", w.CID).n === 0, "a restart before anything was removed lifts the hard lock", JSON.stringify(rs));
}
{
  const w = await world();
  w.freshen("owner1");
  await w.go("POST", "/api/me/delete-business", {}, "owner1");
  const c = w.closure();
  w.d.x("UPDATE business_closures SET all_date = ? WHERE id = ?", et(), c.id);
  const early = await w.go("POST", "/api/admin/deletions/approve", { closure_id: c.id, stage: "all", erase_date: addDays(et(), 1) }, "dev");
  ok(early.status === 400, "an approval for a date that is not the stored date is refused");
  w.d.x("UPDATE business_closures SET all_date = ? WHERE id = ?", addDays(et(), 3), c.id);
  const before = await w.go("POST", "/api/admin/deletions/approve", { closure_id: c.id, stage: "all", erase_date: addDays(et(), 3) }, "dev");
  ok(before.status === 409 && before.json.code === "before_date", "approval is refused before the date", before.text);
  w.env.DELETION_AUTO = "1";
  w.d.x("UPDATE business_closures SET all_date = ?, requested_at = ? WHERE id = ?", et(), new Date(Date.now() - 40 * DAY).toISOString(), c.id);
  const r = await w.W.closureStageReady(w.env, w.closure(), { stage: "all", date: et() }, Date.now());
  ok(r.run === false && r.needsApproval === true, "an unproved warning needs her approval even with DELETION_AUTO", JSON.stringify(r));
}

console.log("--- phase 17: a person who is not the owner ---");
{
  const w = await world();
  ok((await w.go("POST", "/api/me/delete", {}, null)).status === 401, "not signed in: 401");
  w.freshen("owner1");
  ok((await w.go("POST", "/api/me/delete", {}, "owner1")).status === 403, "the owner is refused (the owner deletes the business)");
  const stale = await w.go("POST", "/api/me/delete", {}, "partner1");
  ok(stale.status === 403 && stale.json.code === "fresh_check", "no fresh check: 403");
  w.freshen("staff1");
  const before2 = countAll(w, "client-2");
  const r = await w.go("POST", "/api/me/delete", {}, "staff1");
  const p = w.d.one("SELECT * FROM login_people WHERE id = 'p-staff'");
  ok(r.status === 200 && p.status === "disabled" && p.phone_e164 === "removed:p-staff" && p.stytch_user_id === null && p.removed_at, "the person's sign in is closed and the number becomes a marker; the name stays", r.text);
  ok(w.d.one("SELECT COUNT(*) n FROM client_logins WHERE username = 'staff1'").n === 0, "their login row is gone");
  ok(!w.calls.stytch.some((c) => c.path.indexOf("stytch-shared") !== -1), "a Stytch user shared with another business is not deleted");
  ok(JSON.stringify(countAll(w, "client-2")) === JSON.stringify(before2), "another business is untouched");
  const after = await w.go("GET", "/api/role", undefined, "staff1");
  ok(after.status === 401 || after.status === 403, "the old session no longer works", after.status);
  const en = await w.go("GET", "/api/me/closure", undefined, "owner1");
  ok(en.status === 200, "the owner's own session is unaffected");
  w.freshen("partner1");
  const pr = await w.go("POST", "/api/me/delete", {}, "partner1");
  ok(pr.status === 200 && w.calls.stytch.some((c) => c.path.indexOf("stytch-partner") !== -1), "an unshared Stytch user is deleted through Stytch", pr.text);
}
{
  const w = await world({ armed: "" });
  w.freshen("partner1");
  const r = await w.go("POST", "/api/me/delete", {}, "partner1");
  ok(r.status === 409 && w.d.one("SELECT status FROM login_people WHERE id = 'p-partner'").status === "active", "an unarmed business: not available, nothing changes", r.text);
}

console.log("--- phase 18: the registry and the dry run ---");
{
  const reg = JSON.parse(readFileSync(new URL("data/deletion-registry-v1.json", root), "utf8"));
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("scripts/fixtures/live-schema-2026-10-30.sql", root), "utf8"));
  const named = new Set();
  const strip = (s) => s.replace(/--.*$/gm, "");
  for (const f of readdirSync(new URL("migrations/", root))) { for (const m of strip(readFileSync(new URL("migrations/" + f, root), "utf8")).matchAll(/CREATE TABLE (?:IF NOT EXISTS )?["`]?(\w+)/gi)) { named.add(m[1]); } }
  for (const m of strip(readFileSync(new URL("worker/schema.sql", root), "utf8")).matchAll(/CREATE TABLE (?:IF NOT EXISTS )?["`]?(\w+)/gi)) { named.add(m[1]); }
  db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().forEach((r) => named.add(r.name));
  const temp = /_new$|_v2$/;
  const missing = [...named].filter((t) => !temp.test(t) && !reg.tables[t]);
  ok(missing.length === 0, "every table of the schema and the migrations is in the registry (" + named.size + " names)", missing.join(" "));
  const fkBad = [];
  db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().forEach((r) => {
    db.prepare("PRAGMA foreign_key_list(" + r.name + ")").all().forEach((f) => {
      const a = reg.tables[r.name], b = reg.tables[f.table];
      if (a && b && a.action === "delete" && b.action === "delete" && !(a.order < b.order)) { fkBad.push(r.name + "->" + f.table); }
      if (a && b && a.action === "delete" && b.action !== "delete" && f.table !== "clients" && f.table !== "users") { fkBad.push(r.name + "->" + f.table + " (parent kept)"); }
    });
  });
  ok(fkBad.length === 0, "every child is deleted before its parent (foreign keys)", fkBad.join(" "));
  const unc = Object.keys(reg.tables).filter((t) => reg.tables[t].action === "not_classified");
  ok(unc.length === 0, "no table is left not classified", unc.join(" "));
  const w = await world();
  const withClient = w.d.q("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name).filter((t) => w.d.q("PRAGMA table_info(" + t + ")").some((c) => c.name === "client_id"));
  const wrong = withClient.filter((t) => reg.tables[t] && reg.tables[t].action === "none");
  ok(wrong.length === 0, "no table with a client_id is classified as not about a business", wrong.join(" "));
  const before = w.d.q("SELECT COUNT(*) n FROM gm_leads")[0].n;
  let plan = await w.W.planBusinessDeletion(w.env, w.CID, "0");
  const all = plan.tables.slice();
  while (plan.next_cursor) { plan = await w.W.planBusinessDeletion(w.env, w.CID, plan.next_cursor); all.push(...plan.tables); }
  ok(all.find((t) => t.table === "gm_leads").rows === 1 && all.find((t) => t.table === "gm_estimate_items").rows === 1, "the dry run counts business A's rows (its own lead and estimate item only)");
  ok(w.d.q("SELECT COUNT(*) n FROM gm_leads")[0].n === before, "the dry run writes nothing");
  const files = await w.W.deletionFileKeys(w.env, w.CID, "all", { maxQueries: 100, maxLists: 100 });
  ok(files.complete && files.keys.length === 3 && files.keys.every((k) => k.key.indexOf("client-1") !== -1), "the file list holds only business A's keys", JSON.stringify(files.keys));
  const pics = await w.W.deletionFileKeys(w.env, w.CID, "pictures", { maxQueries: 100, maxLists: 100 });
  ok(pics.keys.length === 1 && pics.keys[0].key === "job-photos/client-1/a.jpg", "the pictures stage lists photographs only; a PDF is never a picture");
  w.d.x("INSERT INTO gm_job_photos (id, job_id, client_id, r2_key) VALUES ('ph-x', 'job-client-1', ?, 'contracts/admin/statedoc-x.pdf')", w.CID);
  const ref = await w.W.deletionFileKeys(w.env, w.CID, "all", { maxQueries: 100, maxLists: 100 });
  ok(ref.refused.length === 1 && !ref.keys.some((k) => k.key.indexOf("contracts/admin") === 0), "a row naming a key outside the business's patterns is refused and reported");
  const pr = await w.go("GET", "/api/admin/deletions/plan?client_id=" + w.CID, undefined, "dev");
  ok(pr.status === 200 && Array.isArray(pr.json.tables), "the developer reads the dry run");
  ok((await w.go("GET", "/api/admin/deletions/plan?client_id=" + w.CID, undefined, "owner1")).status === 403, "an owner cannot read the dry run");
}

console.log("--- phase 19: the owner downloads the records ---");
{
  const w = await world({ unset: true });
  ok((await w.go("GET", "/api/me/export/manifest", undefined, null)).status === 401, "not signed in: 401");
  for (const who of ["partner1", "staff1", "seller-sam"]) { ok((await w.go("GET", "/api/me/export/manifest", undefined, who)).status === 403, who + " cannot download: 403"); }
  w.d.x("INSERT INTO gm_roadmap (id, client_id, mes, acao) VALUES ('rm-1', ?, '2026-12', 'x')", w.CID);
  w.d.x("INSERT INTO gm_subcontractors (id, client_id, name) VALUES ('sub-1', ?, 'Sub')", w.CID);
  const m = await w.go("GET", "/api/me/export/manifest", undefined, "owner1");
  const names = (m.json && m.json.tables || []).map((t) => t.name);
  ok(m.status === 200 && m.json.tables_complete === true && ["gm_leads", "gm_roadmap", "gm_subcontractors", "gm_estimates"].every((n) => names.indexOf(n) !== -1) && m.json.files.length === 3,
    "the manifest counts every allow listed table within D1's limits, the last ones too", m.text);
  const exportNames = Object.keys(JSON.parse(readFileSync(new URL("data/deletion-registry-v1.json", root), "utf8")).export);
  ok(exportNames.length > 50, "(the allow list has " + exportNames.length + " tables)");
  const csv = await w.go("GET", "/api/me/export/table?name=gm_estimates&page=0", undefined, "owner1");
  ok(csv.status === 200 && csv.text.indexOf("est-client-1") !== -1 && csv.text.indexOf("est-client-2") === -1, "the CSV holds this business's rows only");
  ok(!/public_token|token_sealed|password/.test(csv.text.split("\r\n")[0]), "no token or secret column is in the CSV");
  const bad = await w.go("GET", "/api/me/export/table?name=client_auth_tokens&page=0", undefined, "owner1");
  ok(bad.status === 400, "a table off the allow list is refused");
  w.d.x("UPDATE gm_leads SET cliente = '=HYPERLINK(1)' WHERE client_id = ?", w.CID);
  const inj = await w.go("GET", "/api/me/export/table?name=gm_leads&page=0", undefined, "owner1");
  ok(inj.text.indexOf("'=HYPERLINK") !== -1, "a cell starting with = is escaped", inj.status + " " + inj.text.slice(0, 300));
  const f = await w.go("GET", "/api/me/export/file?entry=" + m.json.files[0].entry, undefined, "owner1");
  ok(f.status === 200, "a file downloads by its manifest entry");
  ok((await w.go("GET", "/api/me/export/file?entry=f" + "0".repeat(24), undefined, "owner1")).status === 404, "an unknown entry: 404 (the browser never names a key)");
}

{
  const w = await world({ unset: true });
  for (let i = 0; i < 1300; i++) { await w.env.ASSETS.put("job-photos/client-1/p" + String(i).padStart(5, "0") + ".jpg", "x"); }
  const m = await w.go("GET", "/api/me/export/manifest", undefined, "owner1");
  let files = m.json.files.map((x) => Object.assign({ page: "" }, x)), next = m.json.files_next, pages = 1;
  while (next) {
    const p = await w.go("GET", "/api/me/export/manifest?files_cursor=" + encodeURIComponent(next), undefined, "owner1");
    files = files.concat(p.json.files.map((x) => Object.assign({ page: p.json.files_page }, x))); next = p.json.files_next; pages++;
    if (pages > 50) { break; }
  }
  const uniq = new Set(files.map((f) => f.entry));
  ok(pages > 1 && uniq.size === 1303, "a business with 1,303 files: the file list pages through all of them (" + uniq.size + " in " + pages + " pages)");
  const last = files[files.length - 1];
  const f = await w.go("GET", "/api/me/export/file?entry=" + last.entry + "&page=" + encodeURIComponent(last.page), undefined, "owner1");
  ok(f.status === 200, "a file of a later page downloads by its page and entry", f.status + " " + f.text);
  ok((await w.go("GET", "/api/me/export/manifest?files_cursor=%%%", undefined, "owner1")).status === 400, "a bad page cursor: 400");
}
{
  const { w, c } = await dueWorld();
  for (let i = 0; i < 1300; i++) { await w.env.ASSETS.put("job-photos/client-1/p" + String(i).padStart(5, "0") + ".jpg", "x"); }
  await w.env.ASSETS.put("job-photos/client-2/keep.jpg", "x");
  await w.go("POST", "/api/admin/deletions/approve", { closure_id: c.id, stage: "all", erase_date: c.all_date }, "dev");
  let tr = [];
  for (let i = 0; i < 80 && w.d.one("SELECT state FROM business_closures WHERE id = ?", c.id).state === "open"; i++) {
    const r = await w.W.closureTick(w.env, tickAt(0));
    tr.push(JSON.stringify(r.batch));
    w.d.x("UPDATE deletion_jobs SET lease_until = NULL");
  }
  if (process.env.DBG) { log(tr.slice(0, 12).join("\n")); }
  const keys = [...w.env.ASSETS.m.keys()];
  const jb = w.d.one("SELECT state, step, rows_written FROM deletion_jobs");
  ok(w.d.one("SELECT state FROM business_closures WHERE id = ?", c.id).state === "done" && !keys.some((k) => k.indexOf("client-1") !== -1) && keys.indexOf("job-photos/client-2/keep.jpg") !== -1,
    "a deletion with 1,300 files finishes and removes all of them, nothing of another business", JSON.stringify(jb) + " " + keys.length);
  ok(w.d.one("SELECT COUNT(*) n FROM deletion_file_keys").n === 0, "the working key list is emptied at the end");
}

console.log("--- the developer card ---");
{
  const w = await world({ unset: true });
  const r = await w.go("GET", "/api/admin/deletions", undefined, "dev");
  ok(r.status === 200 && r.json.available === false && r.json.items.length === 0, "with the switches off the developer list is empty and not available (the card stays hidden)", r.text);
  const { w: w2 } = await dueWorld();
  const r2 = await w2.go("GET", "/api/admin/deletions", undefined, "dev");
  const st = r2.json.items[0].stages[0];
  ok(st.block_words.length === st.blocks.length && st.block_words.every((b) => b.en && b.pt && !/_/.test(b.en)), "each block comes with words in both languages, never a raw code", JSON.stringify(st.block_words));
}

console.log("--- push: never an empty list, owner devices only ---");
{
  const w = await world();
  const r = await w.W.closurePushOne(w.env, "", { title: "x", body: "y" }, true);
  ok(r.result === "no device" && !w.touched("ps-owner") && !w.touched("ps-partner"), "an empty address sends nothing to anyone");
  w.env.BLOCK_SENDS = "1";
  const b = await w.W.closurePushOne(w.env, "login:owner1", { title: "x", body: "y" }, true);
  ok(b.result === "not sent" && !w.touched("ps-owner"), "BLOCK_SENDS sends nothing");
}

console.log("--- billing: overdue charges stop, the iPhone app can cancel a card ---");
{
  const w = await world({ unset: true });
  w.d.x("INSERT INTO billing_accounts (client_id, plan_key, source, livemode, status, current_period_end, created_at) VALUES (?, 'cleaning_month', 'stripe', 0, 'active', ?, datetime('now'))", w.CID, new Date(Date.now() + 10 * DAY).toISOString());
  w.d.x("INSERT INTO billing_stripe (client_id, stripe_customer_id, stripe_subscription_id, price_id, status) VALUES (?, 'cus_1', 'sub_1', 'price_x', 'active')", w.CID);
  ok((await w.go("POST", "/api/billing/cancel-in-app", {}, "partner1")).status === 403, "a partner cannot cancel: 403");
  ok((await w.go("POST", "/api/billing/cancel-in-app", { x: 1 }, "owner1")).status === 400, "a body: 400");
  const r = await w.go("POST", "/api/billing/cancel-in-app", {}, "owner1");
  const post = w.calls.stripe.filter((c) => c.path === "/v1/subscriptions/sub_1" && c.method === "POST")[0];
  ok(r.status === 200 && post && post.params.get("cancel_at_period_end") === "true", "the owner cancels in the app: set to end at the paid period end, no link out", r.text);
}

console.log("--- run B requests become the real thing once armed ---");
{
  const w = await world({ armed: "" });
  // Security pass 2026-12-08 changed this rule: asking to delete the business needs a sign in of the last minutes (or the password). The owner here has just signed in.
  w.freshen("owner1");
  const r = await w.go("POST", "/api/me/deletion-request", { scope: "business" }, "owner1");
  ok(r.status === 200 && w.d.one("SELECT COUNT(*) n FROM support_tickets WHERE kind = 'deletion' AND status = 'open'").n === 1, "(setup) a run B request is a ticket");
  await w.W.closureTick(w.env, tickAt(0));
  ok(!w.closure(), "unarmed: the ticket stays a ticket");
  w.env.DELETION_ARMED_CLIENT_IDS = "client-1";
  await w.W.closureTick(w.env, tickAt(0));
  const c = w.closure();
  ok(c && c.kind === "delete" && c.all_date === addDays(et(), 30) && w.d.one("SELECT status FROM support_tickets WHERE kind = 'deletion'").status === "resolved",
    "armed: the ticket becomes a delete closure dated from today and is resolved once");
  await w.W.closureTick(w.env, tickAt(0));
  ok(w.d.one("SELECT COUNT(*) n FROM business_closures").n === 1, "it is converted only once");
}

// Security pass 2026-12-08: the whole run again for an owner whose login has a DOT in it (a
// Google email owner, or a username like pat.owner). The ticket is read back from its text and
// the old pattern stopped at the first dot, so such a request was never carried out. And five
// older tickets of businesses that are not armed no longer keep a later one from being reached.
console.log("--- a request by a login with a dot, behind five tickets of unarmed businesses ---");
{
  const w = await world({ armed: "" });
  const fresh = new Date(Date.now() + 30 * 24 * 3600 * 1000 - 60000).toISOString();
  const { createHash } = await import("node:crypto");
  const sha2 = (x) => createHash("sha256").update(x).digest("hex");
  w.d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES ('pat.owner@gmail.test', 'client-1', 'x', 0, 'client', NULL)");
  w.tokens["pat.owner@gmail.test"] = "capt_" + sha2("tok-dot").slice(0, 40);
  w.d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, 'client-1', 'pat.owner@gmail.test', ?)", sha2(w.tokens["pat.owner@gmail.test"]), fresh);
  for (let i = 0; i < 5; i++) {
    w.d.x("INSERT INTO support_tickets (id, created_at, reporter_name, language, kind, page, transcript_json, original_words, summary_en, status) VALUES (?, '2026-01-0" + (i + 1) + " 10:00:00', 'x', 'en', 'deletion', 'account-deletion', '[]', 'x', ?, 'open')",
      "del-older-" + i, "Account deletion request. Business id: not-armed-" + i + ". Login: someone. Role: client. Scope: business. Requested 2026-01-01. Deletion date 2026-01-31.");
  }
  const r = await w.go("POST", "/api/me/deletion-request", { scope: "business" }, "pat.owner@gmail.test");
  ok(r.status === 200, "(setup) the owner with a dot in the login files the request (" + r.status + ")");
  w.env.DELETION_ARMED_CLIENT_IDS = "client-1";
  await w.W.closureTick(w.env, tickAt(0));
  const c = w.closure();
  ok(!!c && c.kind === "delete" && c.all_date === addDays(et(), 30), "the request of a login with a dot becomes the delete closure, even behind five older tickets of other businesses");
  ok(w.d.one("SELECT COUNT(*) n FROM support_tickets WHERE kind = 'deletion' AND status = 'open' AND id LIKE 'del-older-%'").n === 5, "the five tickets of unarmed businesses are left as they were");
  await w.W.closureTick(w.env, tickAt(0));
  ok(w.d.one("SELECT COUNT(*) n FROM business_closures").n === 1, "and it is converted only once");
}

log((fail ? "FAIL" : "PASS") + "  " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
