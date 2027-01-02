// Apex phone add-on, phase 1 (foundation): the signed voice webhook, the switches, the allowlist, replay, caller lookup, snapshots, the per
// business wall, rate limits, the loop guard, the write budget, the status callback, the owner routes, the no messages rule, the retention job
// and every failure path message.
//
//   node scripts/test-phone-foundation.mjs
//
// The REAL twilioSignatureOk and the real route glue are cut out of worker/index.js as source text; worker/phone.mjs is imported as it ships.
// In memory SQLite with the real migration file. No network, no live database, no secret (every key here is made up).
import { DatabaseSync } from "node:sqlite";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fnSrc, varSrc, workerSrc } from "./fixtures/d1-shim.mjs";
import { loadWorker, makeStubs } from "./fixtures/lead-reason-harness.mjs";

let fails = 0, passes = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { passes++; } else { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};
const has = (label, text, part) => t(label, String(text).indexOf(part) !== -1, true);

let P = null;
try { P = await import("../worker/phone.mjs"); } catch (e) { console.log("FAIL  worker/phone.mjs could not be loaded: " + e.message); process.exit(1); }

const MIGRATION = readFileSync(new URL("../migrations/2026-12-29_phone_section.sql", import.meta.url), "utf8");
const LEADS_SQL = `
CREATE TABLE gm_leads (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, cliente TEXT, telefone TEXT, estagio TEXT, city TEXT, addr_city TEXT, lang_primary TEXT,
  vendedor TEXT, vendedor_secundario TEXT, phone_key TEXT, spouse_phone_key TEXT, merged_into_lead_id TEXT, updated_at TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE gm_contracts (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, lead_id TEXT, status TEXT);`;

const T = "test-client-temp-001";
const BIZ_NUMBER = "+18134373318", MARIA = "+14075550142", OTHER = "+14075550199";
const KEY = "fake-voice-signing-key-for-tests";
const NOW = new Date("2027-01-05T15:00:00Z");
const sid = (n) => "CA" + n.toString(16).padStart(32, "0");

function mkDb() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(MIGRATION); raw.exec(LEADS_SQL);
  const stats = { reads: 0, writes: 0, rows: 0, failOn: null, delayMs: 0 };
  const hook = async (sql) => {
    if (stats.delayMs) { await new Promise((r) => setTimeout(r, stats.delayMs)); }
    if (stats.failOn && stats.failOn.test(sql)) { throw new Error("injected test failure near 5551234567: " + sql.slice(0, 24)); }
  };
  const clean = (v) => { if (v === undefined) { throw new Error("D1 shim: undefined bound"); } return v === true ? 1 : v === false ? 0 : v; };
  const prep = (sql, args) => ({
    bind: (...a) => prep(sql, a.map(clean)),
    first: async () => { await hook(sql); stats.reads++; const r = raw.prepare(sql).get(...args); return r === undefined ? null : Object.assign({}, r); },
    all: async () => { await hook(sql); stats.reads++; return { results: raw.prepare(sql).all(...args).map((r) => Object.assign({}, r)) }; },
    run: async () => { await hook(sql); stats.writes++; const r = raw.prepare(sql).run(...args); stats.rows += Number(r.changes); return { meta: { changes: Number(r.changes) } }; }
  });
  const DB = { prepare: (sql) => prep(sql, []), batch: async (st) => {
    raw.exec("BEGIN"); const out = [];
    try { for (const s of st) { out.push(await s.run()); } raw.exec("COMMIT"); return out; } catch (e) { raw.exec("ROLLBACK"); throw e; }
  } };
  return { DB, raw, stats, q: (sql, ...a) => raw.prepare(sql).all(...a).map((r) => Object.assign({}, r)) };
}

// The real signature function, as it ships in worker/index.js.
const realSig = new Function("stripeConstantTimeEqual_unused", "crypto", "btoa", fnSrc("stripeConstantTimeEqual") + "\n" + fnSrc("twilioSignatureOk") + "\nreturn twilioSignatureOk;")(null, globalThis.crypto, globalThis.btoa);
const sign = (url, params, key) => createHmac("sha1", key).update(url + Object.keys(params).sort().map((k) => k + params[k]).join("")).digest("base64");

const URL_V = "https://apex-api.example/api/phone/voice", URL_S = "https://apex-api.example/api/phone/status";
function mkReq(url, params, o) {
  o = o || {};
  const key = o.key === undefined ? KEY : o.key;
  const headers = { "Content-Type": o.ct || "application/x-www-form-urlencoded" };
  if (!o.noSig) { headers["X-Twilio-Signature"] = o.sig || sign(o.signUrl || url, params, key); }
  const method = o.method || "POST";
  return new Request(url, { method, headers, body: method === "GET" ? undefined : (o.body !== undefined ? o.body : new URLSearchParams(params).toString()) });
}

function world(o) {
  o = o || {};
  const db = mkDb();
  db.raw.prepare("INSERT INTO phone_numbers (id, client_id, e164, label, role, voice_enabled) VALUES ('n1', ?, ?, 'test line', ?, 1)").run(T, BIZ_NUMBER, o.role || "test");
  db.raw.prepare("INSERT INTO phone_settings (client_id, addon_on, answering_on, allowlist_json) VALUES (?, 1, 1, ?)").run(T, JSON.stringify([MARIA, OTHER]));
  db.raw.prepare("INSERT INTO gm_leads (id, client_id, cliente, estagio, city, addr_city, lang_primary, vendedor, phone_key, spouse_phone_key, updated_at) VALUES ('L1', ?, 'Maria Silva', 'Estimate Enviado', 'Tampa', NULL, 'en', 'Ana Lima', ?, NULL, '2027-01-01 10:00:00')").run(T, P.phoneKey(MARIA));
  const env = { DB: db.DB, PHONE_VOICE_ENABLED: "1", TWILIO_VOICE_SIGNING_KEY: KEY, PHONE_DAILY_MINUTES_ALL: "60", PHONE_MAX_CALL_SECONDS: "300" };
  const logs = [];
  let n = 0;
  const w = {
    db, env, logs,
    deps: (extra) => Object.assign({ signatureFn: realSig, log: (m) => logs.push(m), now: () => w.now, uuid: () => "id-" + (++n) }, extra || {}),
    now: NOW,
    call: async (num, from, extra, ro) => {
      const params = { CallSid: sid(num), From: from, To: BIZ_NUMBER, CallStatus: "ringing" };
      const res = await P.handleVoice(mkReq(URL_V, params, ro), w.env, w.deps(extra));
      return { res, text: await res.text(), status: res.status, reason: res.headers.get("X-Phone-Reason") };
    },
    status: async (num, st, dur, ro) => {
      const params = { CallSid: sid(num), CallStatus: st, CallDuration: String(dur) };
      const res = await P.handleStatus(mkReq(URL_S, params, ro), w.env, w.deps());
      return { status: res.status, text: await res.text() };
    },
    count: (table) => db.q("SELECT COUNT(*) AS c FROM " + table)[0].c
  };
  return w;
}
const calls = (w) => w.count("phone_calls");
const allTables = ["phone_calls", "phone_rate", "phone_call_events", "phone_usage", "phone_blocks"];
const totalRows = (w) => allTables.reduce((s, x) => s + w.count(x), 0);

// ================= A. Signature =================
{
  const w = world();
  let r = await w.call(1, MARIA);
  t("A valid signature is accepted and the call is answered with the test message", [r.status, r.text.indexOf("Apex test line") !== -1, r.text.indexOf("<Hangup/>") !== -1], [200, true, true]);
  t("A the row is logged", calls(w), 1);
  const before = totalRows(w);
  const stats0 = Object.assign({}, w.db.stats);
  const bad = [
    ["missing signature", (n) => w.call(n, MARIA, null, { noSig: true }), "header is missing"],
    ["wrong signature", (n) => w.call(n, MARIA, null, { sig: "AAAAAAAAAAAAAAAAAAAAAAAAAAA=" }), "does not match"],
    ["altered body", (n) => P.handleVoice(mkReq(URL_V, { CallSid: sid(n), From: MARIA, To: BIZ_NUMBER }, { body: new URLSearchParams({ CallSid: sid(n), From: OTHER, To: BIZ_NUMBER }).toString() }), w.env, w.deps()).then(async (x) => ({ status: x.status, text: await x.text() })), "does not match"],
    ["altered url", (n) => w.call(n, MARIA, null, { signUrl: "https://apex-api.example/api/phone/other" }), "does not match"],
    ["empty key", (n) => w.call(n, MARIA, null, { key: "" }), "does not match"]
  ];
  let i = 10;
  for (const [label, fn, part] of bad) {
    const x = await fn(++i);
    t("A " + label + " returns 403", x.status, 403);
    has("A " + label + " says why", x.text, part);
  }
  const noKeyEnv = Object.assign({}, w.env, { TWILIO_VOICE_SIGNING_KEY: "" });
  const rk = await P.handleVoice(mkReq(URL_V, { CallSid: sid(30), From: MARIA, To: BIZ_NUMBER }, { key: "" }), noKeyEnv, w.deps());
  t("A an empty signing key on the Worker returns 403", rk.status, 403);
  has("A ... and names the key", await rk.text(), "TWILIO_VOICE_SIGNING_KEY");
  t("A every refused signature wrote nothing to any table", totalRows(w), before);
  t("A ... and made zero database reads or writes (a forged flood never touches D1)", [w.db.stats.reads - stats0.reads, w.db.stats.writes - stats0.writes], [0, 0]);
  const mixed = world();
  mixed.env.TWILIO_AUTH_TOKEN = "fake-auth-token-never-read"; delete mixed.env.TWILIO_VOICE_SIGNING_KEY;
  const mk = await P.handleVoice(mkReq(URL_V, { CallSid: sid(40), From: MARIA, To: BIZ_NUMBER }, { key: "fake-auth-token-never-read" }), mixed.env, mixed.deps());
  t("A TWILIO_AUTH_TOKEN set and the voice key unset: refused 403, nothing logged", [mk.status, calls(mixed)], [403, 0]);
  const only = world(); only.env.TWILIO_AUTH_TOKEN = undefined;
  const ok2 = await only.call(41, MARIA);
  t("A only TWILIO_VOICE_SIGNING_KEY set: it works", [ok2.status, calls(only)], [200, 1]);
  const get = await P.handleVoice(mkReq(URL_V, {}, { method: "GET", noSig: true }), w.env, w.deps());
  t("A other methods are 405", get.status, 405);
  const ctype = await P.handleVoice(mkReq(URL_V, { a: "1" }, { ct: "application/json" }), w.env, w.deps());
  t("A other content types are 415", ctype.status, 415);
  const big = await P.handleVoice(mkReq(URL_V, { a: "1" }, { body: "a=" + "x".repeat(70000) }), w.env, w.deps());
  t("A a body over 64 KB is 413", big.status, 413);
}

// ================= B. Switches =================
{
  const cases = [
    ["PHONE_VOICE_ENABLED not 1", (w) => { w.env.PHONE_VOICE_ENABLED = "0"; }, "voice_off"],
    ["phone_numbers.voice_enabled 0", (w) => w.db.raw.exec("UPDATE phone_numbers SET voice_enabled = 0"), "number_off"],
    ["phone_settings.addon_on 0", (w) => w.db.raw.exec("UPDATE phone_settings SET addon_on = 0"), "addon_off"],
    ["phone_settings.answering_on 0", (w) => w.db.raw.exec("UPDATE phone_settings SET answering_on = 0"), "answering_off"],
    ["the number is not in phone_numbers", (w) => w.db.raw.exec("DELETE FROM phone_numbers"), "number_not_found"]
  ];
  for (const [label, setup, reason] of cases) {
    const w = world(); setup(w);
    const r = await w.call(1, MARIA);
    t("B " + label + ": a short message, Hangup, no call row", [r.status, r.text.indexOf("<Say") !== -1 && r.text.indexOf("<Hangup/>") !== -1, calls(w)], [200, true, 0]);
    has("B " + label + " says which switch", r.reason, reason);
  }
  const w = world(); w.db.raw.exec("UPDATE phone_numbers SET client_id = 'someone-else'; INSERT INTO phone_settings (client_id, addon_on) VALUES ('someone-else', 1)");
  const r = await w.call(1, MARIA);
  t("B a business that is not the test client is refused in phase 1", [r.reason.indexOf("not_enabled_for_business") === 0, calls(w)], [true, 0]);
}

// ================= C. Allowlist =================
{
  const w = world();
  const a = await w.call(1, "+14075550177");
  t("C a stranger on a test number hears the neutral message and no call row is written", [a.text.indexOf("cannot take your call") !== -1, a.text.indexOf("<Hangup/>") !== -1, calls(w)], [true, true, 0]);
  for (let i = 2; i < 8; i++) { await w.call(i, "+1407555017" + (i % 10)); }
  const ref = w.db.q("SELECT * FROM phone_rate WHERE caller_key = '_refused'");
  t("C 7 refused calls moved ONE counter row per business per day", [ref.length, ref[0].n], [1, 7]);
  t("C ... and the first refusal of the day logged ONE event", w.count("phone_call_events"), 1);
  const ok = await w.call(20, MARIA);
  const row = w.db.q("SELECT test, answered_by, status FROM phone_calls")[0];
  t("C an allowlisted caller gets the test message and a row with test = 1", [ok.text.indexOf("Apex test line") !== -1, row.test, calls(w)], [true, 1, 1]);
  const priv = await w.call(21, "anonymous");
  t("C a private caller is not on the test list", [priv.reason.indexOf("not_allowlisted") === 0, calls(w)], [true, 1]);
}

// ================= D. Replay =================
{
  const w = world();
  const a = await w.call(1, MARIA);
  const rowsBefore = w.db.stats.rows;
  const b = await w.call(1, MARIA);
  t("D the same CallSid twice: same TwiML", b.text, a.text);
  t("D ... one row, and the second request wrote 0 rows", [calls(w), w.db.stats.rows - rowsBefore], [1, 0]);
  const racer = world();
  racer.db.raw.prepare("INSERT INTO phone_calls (id, client_id, call_sid, language, started_at) VALUES ('x', ?, ?, 'en', '2027-01-05 14:00:00')").run(T, sid(5));
  const r = await racer.call(5, MARIA);
  t("D a CallSid already in the table is a replay, not a second row", [r.reason, calls(racer)], ["replay", 1]);
}

// ================= E. Caller lookup =================
{
  t("E three formats of one number make one key", ["+1 (407) 555-0142", "407-555-0142", "4075550142"].map(P.callerKey), ["4075550142", "4075550142", "4075550142"]);
  t("E private callers share the key anon", ["", "anonymous", "+266696687", "+1234"].map(P.callerKey), ["anon", "anon", "anon", "anon"]);
  const w = world();
  w.db.raw.exec("INSERT INTO gm_leads (id, client_id, cliente, estagio, city, vendedor, phone_key, spouse_phone_key, updated_at) VALUES ('L2', '" + T + "', 'Joao Spouse', 'Novo Lead', 'Orlando', 'Ana Lima', '4075550111', '4075550142', '2026-12-01 10:00:00')");
  const many = await P.lookupCaller(w.env.DB, T, "4075550142");
  t("E several leads on one number: many, the most recently updated one used", [many.lead_match, many.lead, many.name], ["many", "L1", "Maria Silva"]);
  const sp = await P.lookupCaller(w.env.DB, T, "4075550111");
  t("E a number found as a spouse number matches (spouse_phone_key)", [sp.lead_match, sp.lead], ["one", "L2"]);
  w.db.raw.exec("DELETE FROM gm_leads WHERE id = 'L1'");
  const sp2 = await P.lookupCaller(w.env.DB, T, "4075550142");
  t("E ... a spouse key alone matches one lead", [sp2.lead_match, sp2.lead], ["one", "L2"]);
  t("E no match", (await P.lookupCaller(w.env.DB, T, "9995550000")).lead_match, "none");
  t("E a private number is 'private' and reads nothing", (await P.lookupCaller(w.env.DB, T, "anon")).lead_match, "private");
  w.db.raw.exec("INSERT INTO gm_leads (id, client_id, cliente, phone_key) VALUES ('LB', 'other-business', 'Secret Person', '4075550999')");
  t("E a lead of another business with the same number is never matched", (await P.lookupCaller(w.env.DB, T, "4075550999")).lead_match, "none");
  const f = world(); f.db.stats.failOn = /FROM gm_leads/;
  const r = await f.call(1, MARIA);
  const row = f.db.q("SELECT lead_match, name_snap FROM phone_calls")[0];
  t("E a lookup failure falls back to unknown, still logs and still answers", [r.status, r.text.indexOf("Apex test line") !== -1, row.lead_match, row.name_snap], [200, true, "lookup_failed", null]);
  const lg = f.logs.find((l) => l.indexOf("d1_caller_lookup failed") !== -1) || "";
  has("E ... and the log names the call that failed", lg, "phone d1_caller_lookup failed:");
  t("E ... and no full phone number reaches the log", /\d{7,}/.test(f.logs.join("\n")), false);
}

// ================= F. Snapshots =================
{
  const words = [["Novo Lead", "New", "Novo"], ["Contato Feito", "Contacted", "Contatado"], ["Visita Agendada", "Visit", "Visita"], ["Estimate Enviado", "Estimate", "Estimate"],
    ["Follow-up", "Follow-up", "Follow-up"], ["Negociação", "Deciding", "Negociando"], ["Fechado", "Customer", "Cliente"], ["Perdido", "Past lead", "Antigo"]];
  t("F the eight stage words in English", words.map((x) => P.shortStageWord(x[0], "en", false)), words.map((x) => x[1]));
  t("F the eight stage words in Portuguese", words.map((x) => P.shortStageWord(x[0], "pt", false)), words.map((x) => x[2]));
  t("F an unknown label comes back as it is, no error", P.shortStageWord("Algo Novo 42", "en", false), "Algo Novo 42");
  t("F an unsigned sent contract says Contract or Contrato", [P.shortStageWord("Fechado", "en", true), P.shortStageWord("Fechado", "pt", true)], ["Contract", "Contrato"]);
  const defs = new Function(varSrc("GM_STAGE_DEFS") + "\nreturn GM_STAGE_DEFS;")();
  t("F the stage list matches GM_STAGE_DEFS in worker/index.js", P.PHONE_STAGES.map((s) => [s.key, s.pt, s.en]), defs.map((s) => [s.key, s.pt, s.en]));
  const w = world();
  await w.call(1, MARIA);
  let row = w.db.q("SELECT name_snap, stage_snap, town_snap, lead_id, lead_match FROM phone_calls")[0];
  t("F name, stage and town are stored on the row", row, { name_snap: "Maria Silva", stage_snap: "Estimate", town_snap: "Tampa", lead_id: "L1", lead_match: "one" });
  w.db.raw.exec("INSERT INTO gm_contracts (id, client_id, lead_id, status) VALUES ('K1', '" + T + "', 'L1', 'viewed')");
  w.now = new Date("2027-01-05T16:00:00Z");
  await w.call(2, MARIA);
  row = w.db.q("SELECT stage_snap FROM phone_calls WHERE call_sid = ?", sid(2))[0];
  t("F with an unsigned sent contract the stage word is Contract", row.stage_snap, "Contract");
  w.db.raw.exec("UPDATE gm_leads SET lang_primary = 'pt', city = NULL, addr_city = 'Orlando'");
  w.now = new Date("2027-01-05T17:00:00Z");
  const r = await w.call(3, MARIA);
  row = w.db.q("SELECT stage_snap, town_snap, language FROM phone_calls WHERE call_sid = ?", sid(3))[0];
  t("F a Portuguese lead: Portuguese words, the address town when city is empty, a Portuguese answer", [row.stage_snap, row.town_snap, row.language, r.text.indexOf("linha de teste") !== -1], ["Contrato", "Orlando", "pt", true]);
}

// ================= H. Rate limits =================
{
  const w = world();
  const r = [];
  for (let i = 1; i <= 4; i++) { r.push(await w.call(i, MARIA)); }
  t("H 3 calls an hour per caller: the 4th is refused", [r[2].reason, r[3].reason.indexOf("limit_caller_hour") === 0, calls(w)], ["logged", true, 3]);
  has("H ... and the refusal says the counts", r[3].reason, "hour 3/3");
  t("H refusals use the one row a day counter and log the limit event once", [w.db.q("SELECT n FROM phone_rate WHERE caller_key = '_refused'")[0].n, w.count("phone_call_events")], [1, 1]);
  await w.call(5, MARIA); await w.call(6, MARIA);
  t("H ... more refusals add to the same row, not new rows", [w.db.q("SELECT n FROM phone_rate WHERE caller_key = '_refused'")[0].n, w.count("phone_call_events")], [3, 1]);

  const d = world();
  let last = null;
  for (let i = 1; i <= 9; i++) { d.now = new Date(Date.UTC(2027, 0, 5, i, 30, 0)); last = await d.call(i, MARIA); }
  t("H 8 calls a day per caller: the 9th is refused", [calls(d), last.reason.indexOf("limit_caller_day") === 0], [8, true]);

  const c = world(); c.db.raw.exec("UPDATE phone_settings SET daily_call_cap = 2");
  await c.call(1, MARIA); await c.call(2, OTHER);
  const third = await c.call(3, MARIA);
  t("H the business daily call cap refuses beyond its number", [calls(c), third.reason.indexOf("limit_business_day") === 0], [2, true]);

  const g = world(); g.env.PHONE_DAILY_MINUTES_ALL = "1";
  g.db.raw.prepare("INSERT INTO phone_rate (client_id, caller_key, window_start, n) VALUES ('_all', '_minutes', '2027-01-05', 60)").run();
  const gr = await g.call(1, MARIA);
  t("H the global minutes stop refuses", [gr.reason.indexOf("limit_global_minutes") === 0, calls(g)], [true, 0]);

  const b = world(); b.db.raw.prepare("INSERT INTO phone_blocks (client_id, caller_key, reason) VALUES (?, ?, 'spam')").run(T, P.phoneKey(MARIA));
  const br = await b.call(1, MARIA);
  t("H a blocked caller gets the same short message", [br.text.indexOf("cannot take your call") !== -1, br.reason.indexOf("blocked") === 0, calls(b)], [true, true, 0]);

  const a = world({ role: "business" });
  const ar = [];
  for (const from of ["", "anonymous", "+266696687", ""]) { ar.push(await a.call(ar.length + 1, from)); }
  t("H callers with no number share ONE bucket: hiding the number never escapes the limits", [ar.map((x) => x.reason.split(":")[0].split(" ")[0]), a.db.q("SELECT COUNT(*) AS c FROM phone_rate WHERE caller_key = 'anon'")[0].c], [["logged", "logged", "logged", "limit_caller_hour"], 2]);
  const e = world();
  const el = await e.call(1, MARIA, { edgeLimited: async () => true });
  t("H the edge limiter refusing answers before any database call", [el.reason.indexOf("edge_limited") === 0, e.db.stats.reads, calls(e)], [true, 0, 0]);
  const e2 = world();
  const el2 = await e2.call(1, MARIA, { edgeLimited: async () => { throw new Error("binding broke"); } });
  t("H an edge limiter that fails lets the call go on (table limits still apply) and says so", [el2.status, calls(e2), e2.logs.some((l) => l.indexOf("edge limiter failed") !== -1)], [200, 1, true]);
}

// ================= I. Loop rule =================
{
  t("I the loop guard: caller is the business's own number", P.loopGuard({ from: BIZ_NUMBER, ownNumbers: [BIZ_NUMBER] }).loop, true);
  t("I the loop guard: ForwardedFrom equals the number that would be dialed", P.loopGuard({ from: MARIA, forwardedFrom: "+14075550123", dialTarget: "+14075550123", ownNumbers: [] }).loop, true);
  t("I the loop guard: hops above 1", [P.loopGuard({ hops: 2 }).loop, P.loopGuard({ hops: 1 }).loop], [true, false]);
  t("I the loop guard: an ordinary call passes", P.loopGuard({ from: MARIA, ownNumbers: [BIZ_NUMBER], hops: 0 }).loop, false);
  const w = world({ role: "business" });
  const own = await w.call(1, BIZ_NUMBER);
  t("I a call from the business's own number is ended with a short message", [own.reason.indexOf("loop") === 0, calls(w)], [true, 0]);
  const params = { CallSid: sid(2), From: MARIA, To: BIZ_NUMBER };
  const hop = await P.handleVoice(mkReq(URL_V + "?hops=2", params), w.env, w.deps());
  t("I a call with hops above 1 is ended with a short message", [hop.headers.get("X-Phone-Reason").indexOf("loop") === 0, calls(w)], [true, 0]);
}

// ================= J. Writes =================
{
  const w = world();
  const before = w.db.stats.rows;
  await w.call(1, MARIA);
  const voiceRows = w.db.stats.rows - before;
  await w.status(1, "completed", 42);
  const lifeRows = w.db.stats.rows - before;
  t("J one normal call writes no more than 6 rows, from ring to hang up", [voiceRows <= 4, lifeRows <= 6, lifeRows], [true, true, 6]);
  t("J no bulk statement: every write touched at most one row", w.db.stats.rows <= w.db.stats.writes + 2, true);
}

// ================= K. Status callback =================
{
  const w = world();
  await w.call(1, MARIA);
  const un = await w.status(1, "completed", 42, { noSig: true });
  t("K an unsigned status is refused", [un.status, w.db.q("SELECT ended_at FROM phone_calls")[0].ended_at], [403, null]);
  const r = await w.status(1, "completed", 42);
  const row = w.db.q("SELECT status, duration_sec, billable_sec, ended_at FROM phone_calls")[0];
  t("K a completed status closes the row", [r.status, row.status, row.duration_sec, row.billable_sec, !!row.ended_at], [200, "completed", 42, 42, true]);
  t("K ... and updates phone_usage", w.db.q("SELECT calls, seconds_total FROM phone_usage")[0], { calls: 1, seconds_total: 42 });
  const again = await w.status(1, "completed", 42);
  t("K the same status twice adds its seconds to phone_usage once", [w.db.q("SELECT seconds_total FROM phone_usage")[0].seconds_total, w.db.q("SELECT n FROM phone_rate WHERE caller_key = '_minutes'")[0].n], [42, 42]);
  has("K ... and says it was already closed", again.text, "already closed");
  const rowsBefore = w.db.stats.rows;
  const unk = await w.status(99, "completed", 10);
  t("K a status for an unknown CallSid writes nothing", [w.db.stats.rows - rowsBefore, unk.status], [0, 200]);
  has("K ... and says 0 rows were found", unk.text, "0 rows");
  const ring = await w.status(1, "ringing", 0);
  has("K a non final status is ignored and says so", ring.text, "not a final one");
  await w.call(2, OTHER); await w.status(2, "completed", 900);
  const u = world(); await u.call(1, MARIA); u.db.stats.failOn = /INSERT INTO phone_usage/;
  const ur = await u.status(1, "completed", 30);
  t("K a usage write that fails rolls the close back too (one batch): 500, names the step, nothing closed, nothing counted", [ur.status, ur.text.indexOf("d1_close_and_usage") !== -1, ur.text.indexOf("0 usage rows added") !== -1, u.db.q("SELECT ended_at FROM phone_calls")[0].ended_at, u.count("phone_usage")], [500, true, true, null, 0]);
  u.db.stats.failOn = null;
  const retry = await u.status(1, "completed", 30);
  t("K ... and Twilio's retry then closes it and counts the seconds once", [retry.status, u.db.q("SELECT seconds_total FROM phone_usage")[0].seconds_total], [200, 30]);
  const again2 = await u.status(1, "completed", 30);
  t("K ... a third post adds nothing (the counters only run when the close changed a row)", [u.db.q("SELECT seconds_total, calls FROM phone_usage")[0], u.db.q("SELECT n FROM phone_rate WHERE caller_key = '_minutes'")[0].n, again2.text.indexOf("already closed") !== -1], [{ seconds_total: 30, calls: 1 }, 30, true]);
  t("K a long call counts at most PHONE_MAX_CALL_SECONDS", w.db.q("SELECT billable_sec, duration_sec FROM phone_calls WHERE call_sid = ?", sid(2))[0], { billable_sec: 300, duration_sec: 900 });
}

// ================= wall and owner routes (the real route glue) =================
const state = { user: null };
const jsonOk = (d) => new Response(JSON.stringify(d), { status: 200, headers: { "Content-Type": "application/json" } });
const jsonErr = (m, s) => new Response(JSON.stringify({ error: m }), { status: s || 400, headers: { "Content-Type": "application/json" } });
const glueSrc = ["effectiveSellerName", "sessionSellerName", "previewSellerName", "isAdminRole", "gmStr", "phoneSession", "phoneReply", "handlePhoneApi"].map((n) => fnSrc(n)).join("\n");
const mkGlue = (db) => new Function("authenticate", "jsonOk", "jsonErr", "resolveRequestZone", "PHONE", "console", glueSrc + "\nreturn { handlePhoneApi: handlePhoneApi, phoneSession: phoneSession };")(
  async () => state.user, jsonOk, jsonErr, async () => "America/New_York", P, { log: () => {} });
{
  P.PHONE_TEST_CLIENTS.push("biz-a", "biz-b");
  const db = mkDb();
  const raw = db.raw;
  for (const c of ["biz-a", "biz-b"]) {
    raw.prepare("INSERT INTO phone_settings (client_id, addon_on, allowlist_json) VALUES (?, 1, '[]')").run(c);
    raw.prepare("INSERT INTO phone_numbers (id, client_id, e164, role, voice_enabled) VALUES (?, ?, ?, 'test', 1)").run("num-" + c, c, c === "biz-a" ? "+18135550101" : "+18135550102");
  }
  raw.exec("INSERT INTO gm_leads (id, client_id, cliente, vendedor, vendedor_secundario) VALUES ('LA1','biz-a','Lead One','Ana Lima',NULL),('LA2','biz-a','Lead Two','Bruno Reis',NULL),('LA3','biz-a','Lead Three','Bruno Reis','Ana Lima'),('LB1','biz-b','Lead B','Ana Lima',NULL)");
  const ins = "INSERT INTO phone_calls (id, client_id, call_sid, lead_id, name_snap, started_at, caller_key, from_e164) VALUES (?, ?, ?, ?, ?, ?, '4075550142', '+14075550142')";
  raw.prepare(ins).run("a1", "biz-a", sid(101), "LA1", "Lead One", "2027-01-05 10:00:00");
  raw.prepare(ins).run("a2", "biz-a", sid(102), "LA2", "Lead Two", "2027-01-05 11:00:00");
  raw.prepare(ins).run("a3", "biz-a", sid(103), null, null, "2027-01-05 12:00:00");
  raw.prepare(ins).run("a4", "biz-a", sid(104), "LA3", "Lead Three", "2027-01-05 13:00:00");
  raw.prepare(ins).run("b1", "biz-b", sid(201), "LB1", "Lead B", "2027-01-05 09:00:00");
  const G = mkGlue(db);
  const env = { DB: db.DB };
  const U = {
    ownerA: { role: "client", login_role: "client", client_id: "biz-a", username: "owner-a" }, ownerB: { role: "client", login_role: "client", client_id: "biz-b", username: "owner-b" },
    sellerA: { role: "client", login_role: "seller", seller_name: "Ana Lima", client_id: "biz-a", username: "ana" },
    partnerA: { role: "client", login_role: "partner", client_id: "biz-a", username: "partner-a" },
    alice: { role: "alice", display_name: "Alice" }
  };
  const api = async (user, method, path, body) => {
    state.user = user;
    const init = { method, headers: { "Content-Type": "application/json" } };
    if (body !== undefined) { init.body = JSON.stringify(body); }
    const res = await G.handlePhoneApi(new Request("https://w.example" + path, init), env, path.split("?")[0], method);
    return { status: res.status, body: await res.json() };
  };
  const ids = (r) => (r.body.calls || []).map((c) => c.id).sort();

  let r = await api(U.ownerA, "GET", "/api/phone/calls");
  t("G owner A lists A's calls and none of B's", [r.status, ids(r)], [200, ["a1", "a2", "a3", "a4"]]);
  r = await api(U.ownerA, "GET", "/api/phone/calls?client_id=biz-b&lead_id=LB1");
  t("G a client_id in the query is ignored (A never sees B, even asking for B's lead)", [r.status, ids(r)], [200, []]);
  has("G ... and the empty answer says what was asked and that 0 came back", r.body.message, "0 calls came back");
  r = await api(U.ownerA, "GET", "/api/phone/calls/b1");
  t("G owner A cannot open B's call", r.status, 404);
  has("G ... and the message says 0 calls were found", r.body.error, "0 calls found");
  r = await api(U.ownerA, "POST", "/api/phone/calls/b1/outcome", { outcome: "called", client_id: "biz-b" });
  t("G owner A cannot set an outcome on B's call, and B's row is untouched", [r.status, db.q("SELECT outcome FROM phone_calls WHERE id = 'b1'")[0].outcome], [404, null]);
  r = await api(U.ownerA, "POST", "/api/phone/calls/b1/spam", {});
  t("G owner A cannot mark B's call as spam", [r.status, db.q("SELECT spam FROM phone_calls WHERE id = 'b1'")[0].spam], [404, 0]);
  r = await api(U.ownerA, "PUT", "/api/phone/settings", { client_id: "biz-b", answering_on: 0 });
  t("G a client_id in a settings body is ignored: A changed, B did not", [r.status, db.q("SELECT answering_on FROM phone_settings WHERE client_id = 'biz-a'")[0].answering_on, db.q("SELECT answering_on FROM phone_settings WHERE client_id = 'biz-b'")[0].answering_on], [200, 0, 1]);
  r = await api(U.ownerA, "PUT", "/api/phone/settings", { answering_on: 1 });
  r = await api(U.ownerB, "GET", "/api/phone/calls");
  t("G owner B sees only B's call", ids(r), ["b1"]);
  r = await api(U.ownerB, "GET", "/api/phone/settings");
  t("G settings get returns the session's own business", [r.status, r.body.addon_on], [200, 1]);

  r = await api(U.sellerA, "GET", "/api/phone/calls");
  t("G a salesperson sees only calls whose lead has their name as vendedor or vendedor_secundario, never a call with no lead", ids(r), ["a1", "a4"]);
  r = await api(U.sellerA, "GET", "/api/phone/calls/a2");
  t("G a salesperson cannot open a call of another salesperson's customer", r.status, 404);
  r = await api(U.sellerA, "GET", "/api/phone/calls/a3");
  t("G ... nor a call with no matched lead", r.status, 404);
  r = await api(U.sellerA, "POST", "/api/phone/calls/a2/outcome", { outcome: "x" });
  t("G ... nor save words on it", [r.status, db.q("SELECT outcome FROM phone_calls WHERE id = 'a2'")[0].outcome], [404, null]);
  r = await api(U.sellerA, "POST", "/api/phone/calls/a1/outcome", { outcome: "Will sign Friday", their_words: "Call me back" });
  t("G a salesperson can save words on their own customer's call", [r.status, db.q("SELECT outcome FROM phone_calls WHERE id = 'a1'")[0].outcome], [200, "Will sign Friday"]);
  r = await api(U.sellerA, "GET", "/api/phone/settings");
  t("G a non owner gets only addon_on from settings get", r.body, { addon_on: 1 });
  r = await api(U.sellerA, "PUT", "/api/phone/settings", { answering_on: 0 });
  t("G a salesperson cannot change settings", r.status, 403);
  r = await api(U.partnerA, "PUT", "/api/phone/settings", { answering_on: 0 });
  t("G a partner cannot change settings either (owner only)", [r.status, db.q("SELECT answering_on FROM phone_settings WHERE client_id = 'biz-a'")[0].answering_on], [403, 1]);
  r = await api(U.sellerA, "POST", "/api/phone/calls/a1/spam", {});
  t("G a salesperson cannot mark spam", r.status, 403);
  r = await api(U.partnerA, "GET", "/api/phone/calls");
  t("G a partner reads all of the business's calls", ids(r), ["a1", "a2", "a3", "a4"]);

  r = await api(U.alice, "GET", "/api/phone/calls");
  t("G a staff role with no business in its session gets an empty list and no error", [r.status, r.body.count, ids(r)], [200, 0, []]);
  has("G ... and the empty answer says why", r.body.message, "no business");
  r = await api(U.alice, "GET", "/api/phone/settings");
  t("G ... and settings say the add-on is off", [r.status, r.body.addon_on], [200, 0]);
  has("G ... and say why", r.body.message, "no business");
  r = await api(null, "GET", "/api/phone/calls");
  t("G no session is 401", r.status, 401);

  // the gate lists
  const W = loadWorker(makeStubs({}));
  t("G the owner gate lets the phone routes through by exact path and method", [
    W.clientRequestAllowed("/api/phone/calls", "GET", "c1"), W.clientRequestAllowed("/api/phone/calls/abc-1", "GET", "c1"), W.clientRequestAllowed("/api/phone/calls/abc-1/outcome", "POST", "c1"),
    W.clientRequestAllowed("/api/phone/settings", "PUT", "c1"), W.clientRequestAllowed("/api/phone/calls", "POST", "c1"), W.clientRequestAllowed("/api/phone/calls/abc/outcome", "GET", "c1"),
    W.clientRequestAllowed("/api/phone/calls/abc/extra/x", "GET", "c1"), W.clientRequestAllowed("/api/phone/voice", "POST", "c1")
  ], [true, true, true, true, false, false, false, false]);
  t("G the salesperson gate lets through only the short list", [
    W.sellerRequestAllowed("/api/phone/calls", "GET", "c1"), W.sellerRequestAllowed("/api/phone/calls/abc", "GET", "c1"), W.sellerRequestAllowed("/api/phone/calls/abc/outcome", "POST", "c1"),
    W.sellerRequestAllowed("/api/phone/settings", "GET", "c1"), W.sellerRequestAllowed("/api/phone/settings", "PUT", "c1"), W.sellerRequestAllowed("/api/phone/calls/abc/spam", "POST", "c1")
  ], [true, true, true, true, false, false]);
  t("G the staff deny list names PUT /api/phone/settings", /\{ m: "PUT", abs: "\/api\/phone\/settings" \}/.test(workerSrc), true);

  // ================= L. Outcome and settings =================
  r = await api(U.ownerA, "POST", "/api/phone/calls/a2/outcome", { outcome: "<script>alert(1)</script> & more", their_words: "x".repeat(2000) });
  t("L the owner saves outcome and their_words as escaped plain text, 2,000 characters allowed", [r.status, db.q("SELECT outcome FROM phone_calls WHERE id = 'a2'")[0].outcome, db.q("SELECT LENGTH(their_words) AS n FROM phone_calls WHERE id = 'a2'")[0].n], [200, "&lt;script&gt;alert(1)&lt;/script&gt; &amp; more", 2000]);
  r = await api(U.ownerA, "POST", "/api/phone/calls/a2/outcome", { their_words: "x".repeat(2001) });
  t("L 2,001 characters are refused with the count", [r.status, r.body.error.indexOf("2001 characters") !== -1], [400, true]);
  r = await api(U.ownerA, "POST", "/api/phone/calls/a2/outcome", {});
  t("L an empty body is refused and says 0 fields came in", [r.status, r.body.error.indexOf("0 fields") !== -1], [400, true]);
  r = await api(U.ownerA, "POST", "/api/phone/calls/a2/outcome", { outcome: 5 });
  t("L a number where text belongs is refused", r.status, 400);
  r = await api(U.ownerA, "POST", "/api/phone/calls/zz_nope/outcome", { outcome: "x" });
  t("L an unknown call id is 404", r.status, 404);

  raw.prepare("UPDATE phone_numbers SET role = 'test' WHERE client_id = 'biz-a'").run();
  const numbersBefore = JSON.stringify(db.q("SELECT * FROM phone_numbers ORDER BY id"));
  const put = (b) => api(U.ownerA, "PUT", "/api/phone/settings", b);
  const bad = async (label, b, part) => { const x = await put(b); t("L settings put refuses " + label, [x.status, (x.body.error || "").indexOf(part) !== -1], [400, true]); };
  await bad("a work hours shape that is not a list of days", { work_hours: { days: "Mon", start: "08:00", end: "17:00" } }, "work_hours.days");
  await bad("work hours that end before they start", { work_hours: { days: [1, 2], start: "17:00", end: "08:00" } }, "before");
  await bad("work hours that are not times", { work_hours: { days: [1], start: "8am", end: "5pm" } }, "08:00");
  await bad("rings above 5", { rings_in_hours: 6 }, "0 to 5");
  await bad("rings that are not whole numbers", { rings_after_hours: 1.5 }, "whole number");
  await bad("a raised minutes cap", { monthly_minutes_cap: 999 }, "cannot be raised");
  await bad("a raised daily call cap", { daily_call_cap: 41 }, "cannot be raised");
  await bad("a changed addon_on", { addon_on: 0 }, "Only Apex");
  await bad("audio keep days that are not in the list", { audio_keep_days: 45 }, "0 (off), 30, 90 or 180");
  await bad("an allowlist of 11 different numbers", { allowlist: Array.from({ length: 11 }, (_, i) => "+140755501" + String(i).padStart(2, "0")) }, "the most allowed is 10");
  await bad("an allowlist entry that is not a real US number", { allowlist: ["12345"] }, "not a real US number");
  await bad("an unknown field next to a valid one (nothing is saved)", { answering_on: 0, answring: 1 }, "unknown setting answring");
  t("L ... and nothing was saved by that refused body", db.q("SELECT answering_on FROM phone_settings WHERE client_id = 'biz-a'")[0].answering_on, 1);
  await bad("a body that changes nothing", { nothing: 1 }, "unknown setting nothing");
  {
    const ok = await put({ monthly_minutes_cap: 100, daily_call_cap: 10, rings_in_hours: 3, rings_after_hours: 0, work_hours: { days: [5, 1, 2], start: "08:00", end: "17:00" }, ring_outside_hours: 1, audio_keep_days: 30, languages: ["en", "pt"], overage_limit_cents: 2000, hand: "left" });
    const s = db.q("SELECT * FROM phone_settings WHERE client_id = 'biz-a'")[0];
    t("L a valid settings put lowers the caps and saves the rest", [ok.status, s.monthly_minutes_cap, s.daily_call_cap, s.rings_in_hours, s.work_hours_json, s.overage_limit_cents, s.addon_on], [200, 100, 10, 3, '{"days":[1,2,5],"start":"08:00","end":"17:00"}', 2000, 1]);
    t("L the hand setting is saved for this person and this business only", db.q("SELECT user_email, client_id, hand FROM phone_user_prefs"), [{ user_email: "owner-a", client_id: "biz-a", hand: "left" }]);
    const al = await put({ allowlist: ["(407) 555-0142", "+14075550142", "407-555-0199", "1 407 555 0123"] });
    t("L the test number list drops duplicates and stores +1 and ten digits", [al.status, JSON.parse(db.q("SELECT allowlist_json FROM phone_settings WHERE client_id = 'biz-a'")[0].allowlist_json)], [200, ["+14075550142", "+14075550199", "+14075550123"]]);
    const sw = await put({ answering_on: 0 });
    const s2 = db.q("SELECT * FROM phone_settings WHERE client_id = 'biz-a'")[0];
    t("L the Phone answering switch writes answering_on only", [sw.status, s2.answering_on, s2.rings_in_hours, s2.monthly_minutes_cap, s2.addon_on], [200, 0, 3, 100, 1]);
    const byDesign = await put({ answering_on: 1, client_id: "biz-b", numbers: [{ e164: "+18005550000" }], e164: "+18005550000", voice_enabled: 1 });
    t("L fields that name another business or the numbers are ignored by design and listed in the answer", byDesign.body.ignored, ["client_id", "numbers", "e164", "voice_enabled"]);
    t("L settings put never touches phone_numbers, even when asked", [byDesign.status, JSON.stringify(db.q("SELECT * FROM phone_numbers ORDER BY id"))], [200, numbersBefore]);
    raw.prepare("UPDATE phone_numbers SET role = 'business' WHERE client_id = 'biz-a'").run();
    await bad("a test number list on a business number", { allowlist: ["+14075550142"] }, "test number only");
    raw.prepare("DELETE FROM phone_settings WHERE client_id = 'biz-a'").run();
    raw.prepare("INSERT INTO phone_settings (client_id, addon_on) VALUES ('biz-a', 0)").run();
    const offPut = await put({ answering_on: 1 });
    t("L settings put with addon_on 0 is refused 403, names the add-on and says 0 rows changed", [offPut.status, offPut.body.error.indexOf("add-on is off") !== -1, offPut.body.error.indexOf("0 settings rows") !== -1, db.q("SELECT answering_on FROM phone_settings WHERE client_id = 'biz-a'")[0].answering_on], [403, true, true, 1]);
    raw.prepare("DELETE FROM phone_settings WHERE client_id = 'biz-a'").run();
      const none = await put({ answering_on: 1 });
    t("L settings put with no settings row changes nothing and says 0 rows exist", [none.status, none.body.error.indexOf("0 settings rows exist") !== -1, db.q("SELECT COUNT(*) AS c FROM phone_settings WHERE client_id = 'biz-a'")[0].c], [404, true, 0]);
    const gs = await api(U.ownerA, "GET", "/api/phone/settings");
    t("L settings get with no settings row says 0 rows exist (never a silent empty answer)", [gs.body.addon_on, gs.body.message.indexOf("0 settings rows exist") !== -1], [0, true]);
    const off = await api(U.ownerA, "GET", "/api/phone/calls");
    t("L a business with no add-on row is refused and the answer says 0 calls", [off.status, off.body.error.indexOf("0 calls") !== -1], [403, true]);
  }

  // ================= failure paths: each one says which call failed =================
  raw.prepare("INSERT INTO phone_settings (client_id, addon_on) VALUES ('biz-a', 1)").run();
  db.stats.failOn = /FROM phone_calls c/;
  r = await api(U.ownerA, "GET", "/api/phone/calls?group=needs&limit=20");
  t("R a list query that fails is a 500 that names the step, what was asked and how many came back", [r.status, r.body.error.indexOf("d1_calls_list") !== -1, r.body.error.indexOf("group=needs") !== -1, r.body.error.indexOf("0 calls returned") !== -1], [500, true, true, true]);
  t("R ... and no full phone number is in the message", /\d{7,}/.test(r.body.error), false);
  db.stats.failOn = /SELECT c\.\* FROM phone_calls c/;
  r = await api(U.ownerA, "GET", "/api/phone/calls/a1");
  t("R a detail query that fails names d1_call_detail", [r.status, r.body.error.indexOf("d1_call_detail") !== -1], [500, true]);
  db.stats.failOn = /UPDATE phone_calls SET outcome/;
  r = await api(U.ownerA, "POST", "/api/phone/calls/a1/outcome", { outcome: "x" });
  t("R an outcome update that fails names d1_outcome_update and 0 calls changed", [r.status, r.body.error.indexOf("d1_outcome_update") !== -1, r.body.error.indexOf("0 calls changed") !== -1], [500, true, true]);
  db.stats.failOn = /UPDATE phone_settings/;
  r = await api(U.ownerA, "PUT", "/api/phone/settings", { answering_on: 1 });
  t("R a settings update that fails names d1_settings_update", [r.status, r.body.error.indexOf("d1_settings_update") !== -1], [500, true]);
  db.stats.failOn = /SELECT \* FROM phone_settings/;
  r = await api(U.ownerA, "GET", "/api/phone/settings");
  t("R a settings read that fails names d1_settings_read and 0 rows", [r.status, r.body.error.indexOf("d1_settings_read") !== -1, r.body.error.indexOf("0 settings rows") !== -1], [500, true, true]);
  db.stats.failOn = null;
  r = await api(U.ownerA, "PUT", "/api/phone/settings", "not json at all");
  t("R a body that is not an object is refused and says so", [r.status], [400]);
  state.user = U.ownerA;
  const badJson = await G.handlePhoneApi(new Request("https://w.example/api/phone/settings", { method: "PUT", body: "{oops" }), env, "/api/phone/settings", "PUT");
  t("R a body that is not JSON is 400 and says 0 fields were read", [badJson.status, (await badJson.json()).error.indexOf("0 fields read") !== -1], [400, true]);
  const nr = await api(U.ownerA, "DELETE", "/api/phone/calls");
  t("R an unknown phone route says no such route", [nr.status], [404]);
}

// ================= failure paths of the webhook =================
{
  const w = world(); w.db.stats.failOn = /FROM phone_numbers n/;
  let r = await w.call(1, MARIA);
  t("R a number lookup that fails still answers Twilio, says the step in the answer and the log, and writes nothing", [r.status, r.text.indexOf("Hangup") !== -1, r.reason.indexOf("phone d1_number_lookup failed") === 0, w.logs.some((l) => l.indexOf("phone d1_number_lookup failed") === 0), calls(w)], [200, true, true, true, 0]);
  t("R ... and no full number is in the log", /\d{7,}/.test(w.logs.join("\n")), false);
  const n = world();
  n.db.raw.exec("DELETE FROM phone_numbers");
  r = await n.call(1, MARIA);
  has("R a number that is not there says d1_number_lookup found 0 rows", r.reason, "d1_number_lookup found 0 rows");
  has("R ... and the log says the same", n.logs.join("\n"), "0 rows");
  const i = world(); i.db.stats.failOn = /INSERT INTO phone_calls/;
  r = await i.call(1, MARIA);
  t("R a call insert that fails answers a trouble message and names d1_call_insert", [r.status, r.reason.indexOf("d1_call_insert") !== -1, r.text.indexOf("could not take your call") !== -1], [200, true, true]);
  const b = world(); b.db.stats.failOn = /INSERT INTO phone_rate/;
  r = await b.call(1, MARIA);
  t("R a counter write that fails is logged by name and the call is still logged and answered", [r.status, calls(b), b.logs.some((l) => l.indexOf("phone d1_rate_bump failed") === 0)], [200, 1, true]);
  const rc = world(); rc.db.stats.failOn = /FROM phone_rate WHERE client_id = \? AND caller_key = \?/;
  r = await rc.call(1, MARIA);
  t("R a rate check that fails names d1_rate_check and writes no call row", [r.reason.indexOf("d1_rate_check") !== -1, calls(rc)], [true, 0]);
  const st = world(); await st.call(1, MARIA); st.db.stats.failOn = /UPDATE phone_calls SET status/;
  const sr = await st.status(1, "completed", 5);
  t("R a status update that fails is a 500 that names d1_close_and_usage", [sr.status, sr.text.indexOf("d1_close_and_usage") !== -1], [500, true]);
  const tm = world(); tm.db.stats.delayMs = 200;
  r = await tm.call(1, MARIA, { timeoutMs: 40 });
  t("R a flow that runs past its time budget answers a fallback message and says which step was slow", [r.reason.indexOf("timeout at step") === 0, r.text.indexOf("could not take your call") !== -1, tm.logs.some((l) => l.indexOf("answered late") !== -1)], [true, true, true]);
  const bc = world();
  bc.db.raw.exec("UPDATE phone_settings SET allowlist_json = '{not json'");
  r = await bc.call(1, MARIA);
  t("R an allowlist that does not parse is treated as empty, logged with the count, and the caller is refused", [r.reason.indexOf("not_allowlisted") === 0, bc.logs.some((l) => l.indexOf("did not parse") !== -1 && l.indexOf("0 numbers") !== -1)], [true, true]);
  const bs = world();
  const mis = await P.handleVoice(mkReq(URL_V, { CallSid: "nope", From: MARIA, To: BIZ_NUMBER }), bs.env, bs.deps());
  t("R a CallSid that is not shaped like one is refused, nothing written", [mis.headers.get("X-Phone-Reason").indexOf("bad_call_sid") === 0, calls(bs)], [true, 0]);
}

// ================= every step's result is on the row and in the log =================
{
  const w = world();
  await w.call(1, MARIA);
  const flags = JSON.parse(w.db.q("SELECT ai_flags_json FROM phone_calls")[0].ai_flags_json);
  t("S the call row records the result of each step that ran before it was saved", Object.keys(flags.p1_steps), ["signature_check", "edge_limiter", "d1_number_lookup", "d1_rate_check", "d1_caller_lookup"]);
  has("S ... with its counts", flags.p1_steps.d1_rate_check, "hour 0/3");
  const last = w.logs[w.logs.length - 1];
  t("S the log line of a saved call names the insert and the counter write as well", [last.indexOf("d1_call_insert") !== -1, last.indexOf("d1_rate_bump") !== -1, last.indexOf("ok n=2") !== -1], [true, true, true]);
  const hdr = P.twimlResponse("x", "en", "caf\u00e9 problem \n next", 200).headers.get("X-Phone-Reason");
  t("S a reason with characters outside plain ASCII still makes a valid header", /^[\x20-\x7E]+$/.test(hdr), true);
}

// ================= quota, limiter, signature detail, time budget =================
{
  const w = world();
  const before = w.db.stats.rows;
  for (let i = 1; i <= 200; i++) { await w.call(i, "+1407555" + String(1000 + i)); }
  const wrote = w.db.stats.rows - before;
  t("F1 200 calls from 200 strangers write at most 51 rows (counter capped at 50 for the day, plus the one first-of-day event)", [wrote <= 51, w.db.q("SELECT n FROM phone_rate WHERE caller_key = '_refused'")[0].n, calls(w)], [true, 50, 0]);
  has("F1 ... and past the cap the log says so with the cap", w.logs.join("\n"), "at its cap of 50");
  has("F1 ... and the caller still hears the short message", (await w.call(999, "+14075559999")).text, "cannot take your call");
}
{
  const w = world();
  const r = await w.call(1, MARIA, { edgeLimited: async () => "absent" });
  t("F2 a missing PHONE_LIMITER binding is logged and recorded, and the call goes on", [r.status, w.logs.some((l) => l.indexOf("PHONE_LIMITER is not on this Worker") !== -1), JSON.parse(w.db.q("SELECT ai_flags_json FROM phone_calls")[0].ai_flags_json).p1_steps.edge_limiter], [200, true, "absent"]);
  const w2 = world();
  await w2.call(1, MARIA, { edgeLimited: async () => "unreadable" });
  t("F2 a limiter that answers without a success field is logged and recorded", [w2.logs.some((l) => l.indexOf("no success field") !== -1), JSON.parse(w2.db.q("SELECT ai_flags_json FROM phone_calls")[0].ai_flags_json).p1_steps.edge_limiter], [true, "unreadable"]);
  const w3 = world();
  await w3.call(1, MARIA, { edgeLimited: undefined });
  t("F2 no limiter function at all is logged and recorded", [w3.logs.some((l) => l.indexOf("not set up on this Worker") !== -1), JSON.parse(w3.db.q("SELECT ai_flags_json FROM phone_calls")[0].ai_flags_json).p1_steps.edge_limiter], [true, "absent"]);
  const real = new Function(fnSrc("phoneEdgeLimited") + "\nreturn phoneEdgeLimited;")();
  t("F2 the real route helper says absent (no binding), unreadable (no success field), true or false", [await real({}, "k"), await real({ PHONE_LIMITER: { limit: async () => ({}) } }, "k"), await real({ PHONE_LIMITER: { limit: async () => ({ success: false }) } }, "k"), await real({ PHONE_LIMITER: { limit: async () => ({ success: true }) } }, "k")], ["absent", "unreadable", true, false]);
}
{
  const w = world();
  await w.call(1, MARIA, null, { sig: "AAAA", signUrl: URL_V });
  const line = w.logs.find((l) => l.indexOf("signature check failed") !== -1) || "";
  t("F3 a failed signature logs the address it checked, the field count and the header length", [line.indexOf("checked address https://apex-api.example/api/phone/voice") !== -1, line.indexOf("4 form fields") !== -1, line.indexOf("header present, 4 characters") !== -1], [true, true, true]);
  t("F3 ... and never the key, the header value or a full number", [line.indexOf(KEY), line.indexOf("AAAA") !== -1 && /header value/.test(line), /\d{7,}/.test(line)], [-1, false, false]);
  const q = world();
  await P.handleVoice(mkReq(URL_V + "?hops=1&secret=abc", { CallSid: sid(1), From: MARIA, To: BIZ_NUMBER }, { noSig: true }), q.env, q.deps());
  const ql = q.logs.find((l) => l.indexOf("signature check failed") !== -1) || "";
  t("F3 ... a missing header says so, and query values are never written", [ql.indexOf("header missing") !== -1, ql.indexOf("abc"), ql.indexOf("query with 2 values") !== -1], [true, -1, true]);
  const s2 = world();
  await s2.status(1, "completed", 5, { sig: "BBBB" });
  t("F3 the status route logs the same detail", s2.logs.some((l) => l.indexOf("phone status signature check failed") !== -1 && l.indexOf("checked address https://apex-api.example/api/phone/status") !== -1 && l.indexOf("3 form fields") !== -1), true);
}
{
  const w = world(); w.db.stats.delayMs = 30;
  const r = await w.call(1, MARIA, { timeoutMs: 50 });
  await new Promise((res) => setTimeout(res, 900));
  const txt = w.logs.join("\n");
  t("F4 after the fallback message the flow never logs a saved call, says it stopped, and writes no call row", [r.reason.indexOf("timeout at step") === 0, txt.indexOf("phone voice logged") === -1, calls(w)], [true, true, 0]);
  t("F4 ... and every later line says the fallback was already sent", w.logs.filter((l) => l.indexOf("answered late") === -1 && l.indexOf("stopped before d1_call_insert") !== -1).every((l) => l.indexOf("after the fallback message was already sent") !== -1) && txt.indexOf("stopped before d1_call_insert") !== -1, true);
}

// ================= voice OFF (PHONE_VOICE_ENABLED not set): every phone route answers safely =================
{
  const w = world(); delete w.env.PHONE_VOICE_ENABLED;
  const s0 = Object.assign({}, w.db.stats);
  const r = await w.call(1, MARIA);
  t("OFF the voice route answers the short neutral message and Hangup, 200", [r.status, r.text.indexOf("cannot take your call") !== -1, r.text.indexOf("<Hangup/>") !== -1, r.reason.indexOf("voice_off") === 0], [200, true, true, true]);
  t("OFF ... with zero database reads or writes and no call row", [w.db.stats.reads - s0.reads, w.db.stats.writes - s0.writes, calls(w)], [0, 0, 0]);
  const un = await w.call(2, MARIA, null, { noSig: true });
  t("OFF an unsigned request is still 403", un.status, 403);
  await w.call(1, MARIA, null, null);
  const sv = Object.assign({}, w.db.stats);
  const stSigned = await w.status(1, "completed", 10);
  t("OFF a SIGNED status callback touches nothing: 200, says voice is off, 0 database calls", [stSigned.status, stSigned.text.indexOf("voice is off") !== -1, w.db.stats.reads - sv.reads, w.db.stats.writes - sv.writes], [200, true, 0, 0]);
  const st = await w.status(99, "completed", 10);
  t("OFF the status route ignores a call it does not know and writes nothing", [st.status, st.text.indexOf("0 rows") !== -1, w.db.stats.writes - s0.writes], [200, true, 0]);
  const live = world(); delete live.env.PHONE_VOICE_ENABLED;
  const rr = await live.call(1, MARIA);
  t("OFF even a test business with everything else on hears only the refusal", [rr.reason.indexOf("voice_off") === 0, calls(live)], [true, 0]);
  const oc = await P.apiCallsList({ db: w.env.DB, clientId: "some-other-business", owner: true, seller: null, log: () => {} }, {});
  const os = await P.apiSettingsGet({ db: w.env.DB, clientId: "some-other-business", owner: true, seller: null, log: () => {} });
  t("OFF the owner routes refuse a business that is not the test client (calls 403 saying 0 calls, settings add-on 0)", [oc.status, oc.body.error.indexOf("0 calls returned") !== -1, os.body.addon_on], [403, true, 0]);
}

// ================= the migration is not applied yet: every phone route is calm =================
{
  const tables = ["phone_numbers", "phone_settings", "phone_user_prefs", "phone_calls", "phone_call_events", "phone_transcripts", "phone_usage", "phone_rate", "phone_blocks", "phone_tool_tokens", "phone_agent_versions"];
  const bare = () => { const db = mkDb(); tables.forEach((x) => db.raw.exec("DROP TABLE " + x)); return db; };
  const logs = [];
  const G = mkGlue(null);
  const dbm = bare();
  const envm = { DB: dbm.DB };
  const api = async (method, path, body) => {
    state.user = { role: "client", login_role: "client", client_id: T, username: "owner-t" };
    const init = { method, headers: { "Content-Type": "application/json" } };
    if (body !== undefined) { init.body = JSON.stringify(body); }
    const res = await G.handlePhoneApi(new Request("https://w.example" + path, init), envm, path.split("?")[0], method);
    return { status: res.status, body: await res.json() };
  };
  const reads = [["GET", "/api/phone/settings"], ["GET", "/api/phone/calls"], ["GET", "/api/phone/calls/abc"]];
  for (const [m, path] of reads) {
    const r = await api(m, path);
    t("MISSING " + m + " " + path + " answers 200, setup_needed, add-on off, no 5xx", [r.status, r.body.setup_needed, r.body.addon_on], [200, true, 0]);
    has("MISSING ... and names the route, the table and the migration file", r.body.message, m + " " + path.split("?")[0]);
    has("MISSING ... table", r.body.message, "table phone_");
    has("MISSING ... file", r.body.message, "migrations/2026-12-29_phone_section.sql");
    has("MISSING ... counts", r.body.message, "0 rows returned");
    has("MISSING ... calm wording", r.body.message, "Phone is not set up yet on this account");
  }
  for (const [m, path, body] of [["PUT", "/api/phone/settings", { answering_on: 1 }], ["POST", "/api/phone/calls/abc/outcome", { outcome: "x" }], ["POST", "/api/phone/calls/abc/spam", {}]]) {
    const r = await api(m, path, body);
    t("MISSING " + m + " " + path + " is 503 with a named message (never 500)", [r.status, (r.body.error || "").indexOf("Phone is not set up yet on this account") !== -1, (r.body.error || "").indexOf("migrations/2026-12-29_phone_section.sql") !== -1, (r.body.error || "").indexOf("0 rows changed") !== -1], [503, true, true, true]);
  }
  const calmUnit = P.setupNeededReply("GET /x", "GET", { status: 500, body: { error: "failed at d1: D1_ERROR: no such table: phone_settings: SQLITE_ERROR" } }, (m) => logs.push(m));
  t("MISSING the log line names the route, the table and the file, as a state", [calmUnit.status, logs[0].indexOf("phone setup needed:") === 0, logs[0].indexOf("GET /x") !== -1, logs[0].indexOf("phone_settings") !== -1, logs[0].indexOf("2026-12-29_phone_section.sql") !== -1], [200, true, true, true, true]);
  t("MISSING another failure (not a missing phone table) is still a 500", P.setupNeededReply("GET /x", "GET", { status: 500, body: { error: "no such table: gm_leads" } }).status, 500);
  // the voice and status routes with voice ON and the tables missing
  const w = world(); w.env.DB = bare().DB;
  const v = await w.call(1, MARIA);
  t("MISSING the voice route answers 200 with the short message and Hangup", [v.status, v.text.indexOf("<Hangup/>") !== -1, v.reason.indexOf("phone d1_number_lookup failed") === 0 || v.reason.indexOf("no such table") !== -1], [200, true, true]);
  t("MISSING ... and the log says setup needed with the table and the file, not an error", [w.logs.some((l) => l.indexOf("phone setup needed: d1_number_lookup found the table phone_numbers missing") === 0 && l.indexOf("2026-12-29_phone_section.sql") !== -1), w.logs.some((l) => /failed:/.test(l))], [true, false]);
  const st = await w.status(1, "completed", 5);
  t("MISSING the status route (signed, voice on) is a calm 200, 0 rows written", [st.status, st.text.indexOf("phone is not set up yet") !== -1, st.text.indexOf("2026-12-29_phone_section.sql") !== -1], [200, true, true]);
  const off = world(); off.env.DB = bare().DB; delete off.env.PHONE_VOICE_ENABLED;
  const vo = await off.call(1, MARIA); const so = await off.status(1, "completed", 5);
  t("MISSING with voice off: voice refuses with no database call, status ignores it", [vo.reason.indexOf("voice_off") === 0, so.text.indexOf("voice is off") !== -1], [true, true]);
  const rl = []; const ret = await P.retentionJob(bare().DB, NOW, { log: (m) => rl.push(m) });
  t("MISSING the retention job logs a calm setup line per step, never an error line", [ret.failed.length, rl.filter((l) => l.indexOf("phone setup needed: retention") === 0).length, rl.some((l) => / failed: /.test(l))], [4, 4, false]);
}

// ================= M. No messages =================
{
  const src = readFileSync(new URL("../worker/phone.mjs", import.meta.url), "utf8");
  t("M phone.mjs calls no Twilio Messages endpoint", /Messages(\.json)?\b|api\.twilio\.com|\/Messages/.test(src), false);
  t("M phone.mjs never names TWILIO_AUTH_TOKEN", src.indexOf("TWILIO_AUTH_TOKEN"), -1);
  t("M phone.mjs has no OpenAI or GPT string", /openai|gpt-?\d|chatgpt/i.test(src), false);
  t("M phone.mjs has no secret shaped string of 32 or more characters", /["'`](?=[A-Za-z0-9+\/_=-]*\d)(?=[A-Za-z0-9+\/_=-]*[A-Za-z])[A-Za-z0-9+\/_=-]{32,}["'`]/.test(src), false);
  t("M phone.mjs has no Dial, Record, Connect or Gather tag", /<(Dial|Record|Connect|Gather|Sms|Message)\b/.test(src), false);
  t("M phone.mjs makes no network call of its own", /\bfetch\(|XMLHttpRequest|WebSocket/.test(src), false);
  const start = workerSrc.indexOf("// PHONE ADD-ON, phase 1 (foundation)");
  const end = workerSrc.indexOf("// APPOINTMENT REMINDERS. Pr. Rafa asked");
  const glue = workerSrc.slice(start, end);
  t("M the route glue in worker/index.js never names TWILIO_AUTH_TOKEN and passes twilioSignatureOk in", [glue.indexOf("TWILIO_AUTH_TOKEN"), glue.indexOf("signatureFn: twilioSignatureOk") > 0], [-1, true]);
  const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  const phoneToml = toml.slice(toml.indexOf("Phone add-on voice webhook"), toml.indexOf("Daily Claude caps"));
  t("M wrangler.toml's phone block never names TWILIO_AUTH_TOKEN", phoneToml.indexOf("TWILIO_AUTH_TOKEN"), -1);
  t("M wrangler.toml: PHONE_VOICE_ENABLED is \"0\", the limiter namespace is unique and the new secret is named", [/PHONE_VOICE_ENABLED\s*=\s*"0"/.test(toml), (toml.match(/namespace_id\s*=\s*"1003"/g) || []).length, toml.indexOf("TWILIO_VOICE_SIGNING_KEY") > 0, /PHONE_DAILY_MINUTES_ALL\s*=\s*"60"/.test(toml), /PHONE_MAX_CALL_SECONDS\s*=\s*"300"/.test(toml)], [true, 1, true, true, true]);
  const ns = [...toml.matchAll(/namespace_id\s*=\s*"(\d+)"/g)].map((m) => m[1]);
  t("M every rate limit namespace id is different", new Set(ns).size, ns.length);
  t("M the text reply route and twilioSignatureOk are unchanged (still exported nowhere, still one definition)", [(workerSrc.match(/async function twilioSignatureOk\(/g) || []).length, /export[^\n]*twilioSignatureOk/.test(workerSrc)], [1, false]);
  const gmKey = new Function(fnSrc("gmPhoneKey") + "\nreturn gmPhoneKey;")();
  const samples = ["+1 (407) 555-0142", "407-555-0142", "4075550142", "555-0142", "55-0142", "", null, undefined, 4075550142, "+55 11 91234-5678", "abc", "12345678901234"];
  t("M phoneKey and gmPhoneKey in worker/index.js agree on every sample", samples.map((s) => P.phoneKey(s)), samples.map((s) => gmKey(s)));
  t("M the voice routes are wired in the public section of fetch, with the signature function handed in", [workerSrc.indexOf('if (path === "/api/phone/voice")') > 0, workerSrc.indexOf('if (path === "/api/phone/status")') > 0], [true, true]);
  t("M the 07:40 branch calls the phone clean up once, after mcpPurge, only while PHONE_VOICE_ENABLED is 1 (test-connector-loghold pins the exact line)", /else \{ await mcpPurge\(env\); \}\s*if \(String\(env\.PHONE_VOICE_ENABLED \|\| ""\) === "1"\) \{ await phoneRetentionTick\(env, ctx\); \}\s*return;/.test(workerSrc), true);
}

// ================= N. Retention job =================
{
  const w = world();
  const stamp = "2027-01-05 15:00:00";
  for (let i = 0; i < 60; i++) {
    w.db.raw.prepare("INSERT INTO phone_transcripts (call_id, client_id, text, expires_at) VALUES (?, ?, 'words', '2026-01-01 00:00:00')").run("t" + i, T);
    w.db.raw.prepare("INSERT INTO phone_call_events (id, client_id, call_id, at, kind, expires_at) VALUES (?, ?, 'c', '2026-01-01 00:00:00', 'k', '2026-01-01 00:00:00')").run("e" + i, T);
    w.db.raw.prepare("INSERT INTO phone_rate (client_id, caller_key, window_start, n) VALUES (?, ?, '2026-12-01', 1)").run(T, "k" + i);
  }
  w.db.raw.prepare("INSERT INTO phone_transcripts (call_id, client_id, text, expires_at) VALUES ('keep', ?, 'fresh', '2028-01-01 00:00:00')").run(T);
  w.db.raw.prepare("INSERT INTO phone_call_events (id, client_id, call_id, at, kind, expires_at) VALUES ('keepe', ?, 'c', '2027-01-05 00:00:00', 'k', '2028-01-01 00:00:00')").run(T);
  w.db.raw.prepare("INSERT INTO phone_rate (client_id, caller_key, window_start, n) VALUES (?, 'fresh', '2027-01-05', 1), (?, '_refused', '2027-01-04', 1)").run(T, T);
  w.db.raw.prepare("INSERT INTO phone_calls (id, client_id, call_sid, audio_key, audio_expires_at, started_at) VALUES ('snd', ?, ?, 'key/1', '2026-01-01 00:00:00', '2026-01-01 00:00:00')").run(T, sid(500));
  const deleted = [];
  let out = await P.retentionJob(w.db.DB, new Date(stamp.replace(" ", "T") + "Z"), { log: (m) => w.logs.push(m), deleteSound: async (k) => { deleted.push(k); } });
  t("N one run deletes at most 50 expired transcripts, events and old counters", [out.transcripts, out.events, out.rate], [50, 50, 50]);
  t("N ... and clears the expired sound key once its sound is deleted", [out.sound_keys, deleted, w.db.q("SELECT audio_key FROM phone_calls WHERE id = 'snd'")[0].audio_key], [1, ["key/1"], null]);
  out = await P.retentionJob(w.db.DB, new Date(stamp.replace(" ", "T") + "Z"), { log: (m) => w.logs.push(m) });
  t("N the next run takes the rest (10 each)", [out.transcripts, out.events, out.rate], [10, 10, 10]);
  t("N rows that are not past their expiry stay", [w.count("phone_transcripts"), w.count("phone_call_events"), w.db.q("SELECT COUNT(*) AS c FROM phone_rate WHERE caller_key IN ('fresh','_refused')")[0].c], [1, 1, 2]);
  const bad = world(); bad.db.stats.failOn = /DELETE FROM phone_call_events/;
  out = await P.retentionJob(bad.db.DB, NOW, { log: (m) => bad.logs.push(m) });
  t("N a step that fails is logged by name, the other steps still run", [out.failed, bad.logs.some((l) => l.indexOf("phone retention events failed") === 0 && l.indexOf("0 rows changed") !== -1)], [["events"], true]);
  const ns = world(); ns.db.raw.prepare("INSERT INTO phone_calls (id, client_id, call_sid, audio_key, audio_expires_at) VALUES ('s2', ?, ?, 'k', '2020-01-01 00:00:00')").run(T, sid(501));
  out = await P.retentionJob(ns.db.DB, NOW, { log: (m) => ns.logs.push(m) });
  t("N expired sound keys with no sound deleter are left, and the log says how many", [out.failed, ns.logs.some((l) => l.indexOf("1 expired sound keys") !== -1)], [["sound_keys"], true]);
}

console.log("\n" + passes + " passed, " + fails + " failed");
process.exit(fails ? 1 : 0);
