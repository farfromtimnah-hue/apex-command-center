// Apex phone add-on, phase 1 (foundation). Pure, testable functions plus the handlers the routes in worker/index.js call.
//
// What this phase does: a signed Twilio voice webhook that answers with a short fixed test message and logs the call,
// a per business wall, caller lookup, a call log, settings, and the daily retention job.
// What it never does: ring a phone, record, use a model, send a text, call out. There is no Dial, Record, Connect or Gather here.
//
// The signature check for the voice webhook is twilioSignatureOk in worker/index.js (a plain function, not exported). The route
// passes it in as `signatureFn`. The key is env.TWILIO_VOICE_SIGNING_KEY and nothing else. This file never reads any other Twilio
// secret and never calls a Twilio endpoint: the only network the module may use is what `deps` injects (nothing in phase 1).
//
// Every failure path says which call failed, what came back and how many items, in the answer and in the log. Phone numbers are
// logged as their last four digits only. Secrets are never logged.

export const PHONE_TEST_CLIENTS = ["test-client-temp-001"];   // phase 1 runs for this business only; the portal and a test compare the lists
export const PHONE_BODY_MAX = 65536;
export const PHONE_TEXT_MAX = 2000;
export const PHONE_CALLER_DAILY = 8;
export const PHONE_RESPONSE_BUDGET_MS = 1800;
export const PHONE_ANON_KEYS = ["", "anonymous", "+266696687"];

// ---- small helpers ------------------------------------------------------------------------------------------------

// The same normalizer as gmPhoneKey in worker/index.js (digits only, the last 10, nothing under 7 digits). A test proves they agree.
export function phoneKey(v) {
  if (typeof v !== "string" && typeof v !== "number") { return null; }
  const digits = String(v).replace(/\D/g, "");
  if (digits.length < 7) { return null; }
  return digits.slice(-10);
}

// A caller with no usable number (empty, "anonymous", Twilio's anonymous code, or under 7 digits) shares the one bucket "anon".
export function callerKey(from) {
  const s = String(from == null ? "" : from).trim();
  if (PHONE_ANON_KEYS.indexOf(s.toLowerCase()) !== -1) { return "anon"; }
  return phoneKey(s) || "anon";
}

// "+1" and ten digits for a real US number, else "". Area code and exchange start with 2 to 9.
export function toE164(v) {
  let d = String(v == null ? "" : v).replace(/\D/g, "");
  if (d.length === 11 && d.charAt(0) === "1") { d = d.slice(1); }
  if (d.length !== 10 || !/^[2-9]\d{2}[2-9]\d{6}$/.test(d)) { return ""; }
  return "+1" + d;
}

export function last4(v) {
  const d = String(v == null ? "" : v).replace(/\D/g, "");
  return d.length >= 4 ? d.slice(-4) : (d ? d : "none");
}

export function xmlEscape(v) {
  return String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function htmlText(v) {   // stored text: plain text with the five markup characters escaped
  return String(v == null ? "" : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;").trim();
}

// An error message short enough for a log line, with any run of 7 or more digits cut down to its last 4 (never a full number).
export function shortErr(e) {
  const m = String(e && e.message ? e.message : e || "unknown error");
  return m.replace(/\d{7,}/g, (d) => "***" + d.slice(-4)).slice(0, 160);
}

function p2(n) { return (n < 10 ? "0" : "") + n; }
// UTC keys built from the parts of the instant, never from a local date. Stored times are "YYYY-MM-DD HH:MM:SS" like datetime('now').
export function utcDay(d) { return d.getUTCFullYear() + "-" + p2(d.getUTCMonth() + 1) + "-" + p2(d.getUTCDate()); }
export function utcHour(d) { return utcDay(d) + " " + p2(d.getUTCHours()); }
export function utcMonth(d) { return d.getUTCFullYear() + "-" + p2(d.getUTCMonth() + 1); }
export function sqlStamp(d) { return utcDay(d) + " " + p2(d.getUTCHours()) + ":" + p2(d.getUTCMinutes()) + ":" + p2(d.getUTCSeconds()); }

// A phone table that is missing means the migration has not been applied yet. That is a known, calm state, not an error: the answer and the log say
// which route, which table and which file, and no 5xx is sent for a read.
export const PHONE_MIGRATION_FILE = "migrations/2026-12-29_phone_section.sql";
export function missingPhoneTable(err) {
  const m = /no such table: (phone_[a-z_]+)/.exec(String(err && err.message ? err.message : err || ""));
  return m ? m[1] : "";
}
function setupText(route, table, counts) {
  return "Phone is not set up yet on this account: " + route + " found the table " + table + " missing (" + counts + "). Apply " + PHONE_MIGRATION_FILE + " to turn it on.";
}
// Turns the 500 of an owner route into the calm answer when the cause is a missing phone table. Reads: 200 with setup_needed true. Writes: 503 with a named message.
export function setupNeededReply(label, method, r, log) {
  const table = r && r.status === 500 && r.body ? missingPhoneTable(r.body.error) : "";
  if (!table) { return r; }
  const message = setupText(label, table, method === "GET" ? "0 rows returned" : "0 rows changed");
  if (log) { log("phone setup needed: " + message); }
  return method === "GET" ? { status: 200, body: { setup_needed: true, addon_on: 0, calls: [], count: 0, next_cursor: null, message } } : { status: 503, body: { error: message, setup_needed: true } };
}

export class PhoneStepError extends Error {
  constructor(step, cause) {
    super("phone " + step + " failed: " + shortErr(cause));
    this.step = step;
  }
}

// Runs one external or database call. A failure is logged with the call's name and becomes a PhoneStepError.
async function runStep(ctx, name, fn) {
  ctx.step = name;
  try {
    const v = await fn();
    return v;
  } catch (e) {
    const err = new PhoneStepError(name, e);
    const table = missingPhoneTable(e);
    ctx.steps[name] = table ? "setup needed" : "failed";
    ctx.log(table ? "phone setup needed: " + name + " found the table " + table + " missing (0 rows read). Apply " + PHONE_MIGRATION_FILE : err.message);
    throw err;
  }
}

// ---- Twilio form, signature ----------------------------------------------------------------------------------------

export function parseTwilioForm(rawBody) {
  const out = {};
  new URLSearchParams(String(rawBody || "")).forEach((v, k) => { if (!Object.prototype.hasOwnProperty.call(out, k)) { out[k] = v; } });
  return out;
}

// { ok, reason }. The key is TWILIO_VOICE_SIGNING_KEY only. signatureFn is twilioSignatureOk from worker/index.js.
export async function verifyVoiceSignature(url, rawBody, header, env, signatureFn) {
  const key = String((env && env.TWILIO_VOICE_SIGNING_KEY) || "");
  if (!key) { return { ok: false, reason: "the voice signing key (TWILIO_VOICE_SIGNING_KEY) is not set on the Worker" }; }
  if (!header) { return { ok: false, reason: "the X-Twilio-Signature header is missing" }; }
  if (typeof signatureFn !== "function") { return { ok: false, reason: "no signature function was given to the check" }; }
  let good = false;
  try { good = await signatureFn(url, rawBody, header, key); }
  catch (e) { return { ok: false, reason: "the signature check threw: " + shortErr(e) }; }
  return good ? { ok: true, reason: "" } : { ok: false, reason: "the signature does not match this address and body" };
}

// ---- stage words, TwiML --------------------------------------------------------------------------------------------

// The stored stage is the Portuguese LABEL ("Estimate Enviado"). Same eight stages as GM_STAGE_DEFS in worker/index.js (a test compares).
const STAGES = [
  { key: "novo_lead",        pt: "Novo Lead",        en: "New Lead",        wordEn: "New",       wordPt: "Novo" },
  { key: "contato_feito",    pt: "Contato Feito",    en: "Contacted",       wordEn: "Contacted", wordPt: "Contatado" },
  { key: "visita_agendada",  pt: "Visita Agendada",  en: "Visit Scheduled", wordEn: "Visit",     wordPt: "Visita" },
  { key: "estimate_enviado", pt: "Estimate Enviado", en: "Estimate Sent",   wordEn: "Estimate",  wordPt: "Estimate" },
  { key: "follow_up",        pt: "Follow-up",        en: "Follow-up",       wordEn: "Follow-up", wordPt: "Follow-up" },
  { key: "negociacao",       pt: "Negociação",       en: "Negotiation",     wordEn: "Deciding",  wordPt: "Negociando" },
  { key: "fechado",          pt: "Fechado",          en: "Closed",          wordEn: "Customer",  wordPt: "Cliente" },
  { key: "perdido",          pt: "Perdido",          en: "Lost",            wordEn: "Past lead", wordPt: "Antigo" }
];
export const PHONE_STAGES = STAGES;
function foldWord(s) { return String(s == null ? "" : s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase(); }

export function shortStageWord(estagioLabel, lang, hasUnsignedContract) {
  const pt = lang === "pt";
  if (hasUnsignedContract) { return pt ? "Contrato" : "Contract"; }
  const raw = String(estagioLabel == null ? "" : estagioLabel);
  const f = foldWord(raw);
  for (let i = 0; i < STAGES.length; i++) {
    const s = STAGES[i];
    if (f === foldWord(s.pt) || f === foldWord(s.en) || f === s.key) { return pt ? s.wordPt : s.wordEn; }
  }
  return raw;   // an unknown label comes back as it is, never an error
}

const MESSAGES = {
  test_en: "This is the Apex test line. Your call was logged. Goodbye.",
  test_pt: "Esta é a linha de teste da Apex. Sua chamada foi registrada. Até logo.",
  neutral: "Thank you for calling. We cannot take your call right now. Goodbye.",
  trouble: "Sorry, we could not take your call right now. Goodbye."
};
export function phoneMessage(kind, lang) { return kind === "test" ? (lang === "pt" ? MESSAGES.test_pt : MESSAGES.test_en) : (MESSAGES[kind] || MESSAGES.neutral); }

// Every inserted value is escaped for XML. The only tags are Say and Hangup.
export function buildTwiml(text, lang) {
  const tag = lang === "pt" ? "pt-BR" : "en-US";
  return '<?xml version="1.0" encoding="UTF-8"?><Response><Say language="' + tag + '">' + xmlEscape(text) + "</Say><Hangup/></Response>";
}
export function twimlResponse(text, lang, reason, status) {
  return new Response(buildTwiml(text, lang), {
    status: status || 200,
    headers: { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store", "X-Phone-Reason": headerText(reason || "ok") }
  });
}
// A header value is plain printable ASCII (a database error can carry any character).
function headerText(v) { return String(v).replace(/[^\x20-\x7E]/g, "?").slice(0, 200); }
function plainResponse(text, status) {
  return new Response(String(text), { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}

// ---- guards ----------------------------------------------------------------------------------------------------------

// Later phases dial out; the guard exists now and is tested. { loop, reason }.
export function loopGuard(o) {
  o = o || {};
  const own = (o.ownNumbers || []).map(toE164).filter(Boolean);
  const from = toE164(o.from);
  if (from && own.indexOf(from) !== -1) { return { loop: true, reason: "the caller is one of this business's own numbers" }; }
  const dial = toE164(o.dialTarget);
  const fwd = toE164(o.forwardedFrom);
  if (dial && fwd && dial === fwd) { return { loop: true, reason: "the call was already forwarded from the number the code would dial" }; }
  if (Number(o.hops) > 1) { return { loop: true, reason: "the call has been passed on more than once (hops " + Number(o.hops) + ")" }; }
  return { loop: false, reason: "" };
}

// ---- database steps --------------------------------------------------------------------------------------------------

export async function resolveBusiness(db, toNumber) {
  const row = await db.prepare(
    "SELECT n.id AS number_id, n.client_id AS client_id, n.role AS role, n.voice_enabled AS voice_enabled, n.ring_cell_e164 AS ring_cell, " +
    "s.client_id AS settings_client, s.addon_on AS addon_on, s.answering_on AS answering_on, s.allowlist_json AS allowlist_json, " +
    "s.daily_call_cap AS daily_call_cap, s.per_caller_hourly AS per_caller_hourly " +
    "FROM phone_numbers n LEFT JOIN phone_settings s ON s.client_id = n.client_id WHERE n.e164 = ?"
  ).bind(toNumber).first();
  return row || null;
}

export async function lookupCaller(db, clientId, key) {
  const none = { lead_match: "none", lead: null, name: null, stage: null, town: null, language: "en", has_contract: false };
  if (!key || key === "anon") { return Object.assign({}, none, { lead_match: "private" }); }
  const rows = (await db.prepare(
    "SELECT id, cliente, estagio, city, addr_city, lang_primary FROM gm_leads " +
    "WHERE client_id = ? AND merged_into_lead_id IS NULL AND (phone_key = ? OR spouse_phone_key = ?) " +
    "ORDER BY COALESCE(updated_at, created_at) DESC LIMIT 2"
  ).bind(clientId, key, key).all()).results || [];
  if (!rows.length) { return none; }
  const lead = rows[0];
  const c = await db.prepare(
    "SELECT 1 AS x FROM gm_contracts WHERE client_id = ? AND lead_id = ? AND status IN ('sent','viewed') LIMIT 1"
  ).bind(clientId, lead.id).first();
  const lang = lead.lang_primary === "pt" ? "pt" : "en";
  return {
    lead_match: rows.length > 1 ? "many" : "one", lead: lead.id, name: lead.cliente || null,
    stage: shortStageWord(lead.estagio, lang, !!c), town: (lead.city || lead.addr_city || null), language: lang, has_contract: !!c
  };
}

// Reads only. Returns { limited: reason or "" }. Counts come from three small reads.
export async function rateCheck(db, o) {
  const { clientId, key, now, perCallerHourly, dailyCallCap, minutesAll } = o;
  const day = utcDay(now), hour = utcHour(now);
  const rows = (await db.prepare(
    "SELECT caller_key, window_start, n FROM phone_rate WHERE client_id = ? AND caller_key = ? AND window_start IN (?, ?)"
  ).bind(clientId, key, hour, day).all()).results || [];
  let hourN = 0, dayN = 0;
  rows.forEach((r) => { if (r.window_start === hour) { hourN = Number(r.n) || 0; } if (r.window_start === day) { dayN = Number(r.n) || 0; } });
  const biz = await db.prepare("SELECT COUNT(*) AS c FROM phone_calls WHERE client_id = ? AND started_at >= ?").bind(clientId, day + " 00:00:00").first();
  const glob = await db.prepare("SELECT n FROM phone_rate WHERE client_id = '_all' AND caller_key = '_minutes' AND window_start = ?").bind(day).first();
  const hourCap = Math.max(1, Number(perCallerHourly) || 3);
  const capDay = Math.max(1, Number(dailyCallCap) || 40);
  const counts = "hour " + hourN + "/" + hourCap + ", day " + dayN + "/" + PHONE_CALLER_DAILY + ", business today " + (biz ? biz.c : 0) + "/" + capDay;
  let limited = "";
  if (hourN >= hourCap) { limited = "caller_hour"; }
  else if (dayN >= PHONE_CALLER_DAILY) { limited = "caller_day"; }
  else if (biz && Number(biz.c) >= capDay) { limited = "business_day"; }
  else if (glob && Number(glob.n) >= Math.max(0, Number(minutesAll) || 0) * 60) { limited = "global_minutes"; }
  return { limited, counts };
}

const BUMP = "INSERT INTO phone_rate (client_id, caller_key, window_start, n) VALUES (?, ?, ?, 1) ON CONFLICT (client_id, caller_key, window_start) DO UPDATE SET n = n + 1";

async function bump(db, clientId, key, window) {
  await db.prepare(BUMP).bind(clientId, key, window).run();
}

// One counter row per business per day for every refused call (never a new row per call). The first refusal of the day also logs one event.
// Design (D1 writes are account wide): a flood of strangers must not become a flood of writes. The counter is written only while it is
// below PHONE_REFUSAL_WRITES_MAX for the day; past that a refusal costs reads only and the log says the counter is at its cap.
export const PHONE_REFUSAL_WRITES_MAX = 50;
async function countRefusal(ctx, clientId, reason) {
  const day = utcDay(ctx.now);
  const before = await ctx.db.prepare("SELECT n FROM phone_rate WHERE client_id = ? AND caller_key = '_refused' AND window_start = ?").bind(clientId, day).first();
  if (before && Number(before.n) >= PHONE_REFUSAL_WRITES_MAX) {
    ctx.log("phone refusal counter is at its cap of " + PHONE_REFUSAL_WRITES_MAX + " for today, 0 rows written for this refused call");
    ctx.steps.d1_refusal_counter = "at cap " + PHONE_REFUSAL_WRITES_MAX;
    return;
  }
  await bump(ctx.db, clientId, "_refused", day);
  if (!before || !Number(before.n)) {
    await ctx.db.prepare(
      "INSERT INTO phone_call_events (id, client_id, call_id, at, kind, detail_json, expires_at) VALUES (?, ?, NULL, ?, 'refused_first_of_day', ?, ?)"
    ).bind(ctx.uuid(), clientId, sqlStamp(ctx.now), JSON.stringify({ reason }), sqlStamp(new Date(ctx.now.getTime() + 365 * 86400000))).run();
  }
}

export async function insertCallRow(db, row) {
  const r = await db.prepare(
    "INSERT INTO phone_calls (id, client_id, call_sid, source, direction, from_e164, to_e164, forwarded_from, caller_key, stir_verstat, lead_id, lead_match, " +
    "name_snap, stage_snap, town_snap, language, answered_by, started_at, status, hops, test, ai_flags_json) " +
    "VALUES (?, ?, ?, 'live', 'in', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'test_line', ?, 'logged', ?, ?, ?) ON CONFLICT (call_sid) DO NOTHING"
  ).bind(row.id, row.client_id, row.call_sid, row.from_e164, row.to_e164, row.forwarded_from, row.caller_key, row.stir_verstat, row.lead_id, row.lead_match,
    row.name_snap, row.stage_snap, row.town_snap, row.language, row.started_at, row.hops, row.test, row.ai_flags_json).run();
  return !!(r && r.meta && r.meta.changes === 1);
}

// ---- the voice webhook -----------------------------------------------------------------------------------------------

// What a failed signature check looked at, for the log only: the address (origin and path, never the query values), the number of form
// fields, and the header (present or not, its length). Never the key, the header value or a phone number.
function sigLogDetail(request, raw, header) {
  let where = "an unreadable address";
  try { const u = new URL(request.url); where = u.origin + u.pathname + (u.search ? " (query with " + u.searchParams.size + " values)" : ""); } catch (e) { where = "an unreadable address"; }
  return "checked address " + where + ", " + Object.keys(parseTwilioForm(raw)).length + " form fields, header " + (header ? "present, " + header.length + " characters" : "missing");
}

function refuse(ctx, reason, detail) {
  ctx.log("phone voice refused (" + reason + "): " + detail);
  return twimlResponse(phoneMessage("neutral", "en"), "en", reason + ": " + detail);
}

// deps: { signatureFn, edgeLimited(key), log, now, uuid, timeoutMs }
export async function handleVoice(request, env, deps) {
  deps = deps || {};
  const ctx = {
    db: env && env.DB, now: deps.now ? deps.now() : new Date(), log: deps.log || ((m) => console.log(m)),
    uuid: deps.uuid || (() => crypto.randomUUID()), steps: {}, step: "start"
  };
  const baseLog = ctx.log;
  ctx.log = (m) => baseLog(ctx.timedOut ? m + " (after the fallback message was already sent to the caller)" : m);
  const budget = Number(deps.timeoutMs) || PHONE_RESPONSE_BUDGET_MS;
  let timer = null;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => {
      ctx.timedOut = true;
      baseLog("phone voice answered late: step " + ctx.step + " was still running after " + budget + " ms, answering with the fallback message (0 rows written by the timer)");
      resolve(twimlResponse(phoneMessage("trouble", "en"), "en", "timeout at step " + ctx.step + " after " + budget + " ms"));
    }, budget);
  });
  try {
    return await Promise.race([voiceFlow(request, env, deps, ctx), late]);
  } catch (e) {
    ctx.log("phone voice flow threw at step " + ctx.step + ": " + shortErr(e) + " (answering with the fallback message)");
    return twimlResponse(phoneMessage("trouble", "en"), "en", "unexpected failure at step " + ctx.step + ": " + shortErr(e));
  } finally { clearTimeout(timer); }
}

async function voiceFlow(request, env, deps, ctx) {
  if (request.method !== "POST") { return plainResponse("Method not allowed: /api/phone/voice takes POST only (got " + request.method + ").", 405); }
  const ct = String(request.headers.get("Content-Type") || "").toLowerCase();
  if (ct.indexOf("application/x-www-form-urlencoded") !== 0) {
    return plainResponse("Unsupported content type: /api/phone/voice takes application/x-www-form-urlencoded only (got " + (ct.split(";")[0] || "none") + ").", 415);
  }
  const declared = Number(request.headers.get("Content-Length") || 0);
  if (declared > PHONE_BODY_MAX) { return plainResponse("Body too large: " + declared + " bytes declared, the limit is " + PHONE_BODY_MAX + ".", 413); }
  let raw = "";
  try { raw = await request.text(); }
  catch (e) { ctx.log("phone voice body read failed: " + shortErr(e)); return plainResponse("Could not read the request body: " + shortErr(e) + " (0 fields).", 400); }
  if (raw.length > PHONE_BODY_MAX) { return plainResponse("Body too large: " + raw.length + " characters, the limit is " + PHONE_BODY_MAX + ".", 413); }

  // 1. The signature, before any database read or write.
  ctx.step = "signature_check";
  const sig = await verifyVoiceSignature(request.url, raw, request.headers.get("X-Twilio-Signature") || "", env, deps.signatureFn);
  if (!sig.ok) {
    ctx.log("phone voice signature check failed: " + sig.reason + "; " + sigLogDetail(request, raw, request.headers.get("X-Twilio-Signature") || "") + " (0 database calls made)");
    return plainResponse("Forbidden: voice signature check failed: " + sig.reason + ".", 403);
  }
  ctx.steps.signature_check = "ok";
  const form = parseTwilioForm(raw);
  const to = toE164(form.To);
  const from = toE164(form.From);
  const key = callerKey(form.From);

  // 2. The edge limiter (Workers Rate Limiting). Missing or failing means the request goes on; the table limits below still apply.
  ctx.step = "edge_limiter";
  if (typeof deps.edgeLimited !== "function") {
    ctx.log("phone edge limiter is not set up on this Worker (PHONE_LIMITER), going on with the table limits only");
    ctx.steps.edge_limiter = "absent";
  } else {
    let limited = false;
    try {
      const r = await deps.edgeLimited(phoneKey(to) + ":" + key);
      if (r === "absent") { ctx.log("phone edge limiter binding PHONE_LIMITER is not on this Worker, going on with the table limits only"); ctx.steps.edge_limiter = "absent"; }
      else if (r === "unreadable") { ctx.log("phone edge limiter answered with no success field, going on with the table limits only"); ctx.steps.edge_limiter = "unreadable"; }
      else { limited = r === true; ctx.steps.edge_limiter = "ok"; }
    }
    catch (e) { ctx.log("phone edge limiter failed, going on (table limits still apply): " + shortErr(e)); ctx.steps.edge_limiter = "failed"; }
    if (limited) { return refuse(ctx, "edge_limited", "the edge limiter refused this caller for number ending " + last4(to)); }
  }

  if (String(env.PHONE_VOICE_ENABLED || "") !== "1") { return refuse(ctx, "voice_off", "PHONE_VOICE_ENABLED is not 1 (nothing written)"); }
  if (!to) { return refuse(ctx, "bad_to_number", "the dialed number is missing or is not a US number (nothing written)"); }
  if (!/^CA[0-9a-fA-F]{32}$/.test(String(form.CallSid || ""))) { return refuse(ctx, "bad_call_sid", "the CallSid is missing or not shaped like one (nothing written)"); }

  // 3. Which business owns the dialed number.
  let biz = null;
  try { biz = await runStep(ctx, "d1_number_lookup", () => resolveBusiness(ctx.db, to)); }
  catch (e) { return twimlResponse(phoneMessage("trouble", "en"), "en", e.message); }
  if (!biz) { return refuse(ctx, "number_not_found", "d1_number_lookup found 0 rows for the number ending " + last4(to)); }
  ctx.steps.d1_number_lookup = "ok n=1";
  const clientId = biz.client_id;
  if (PHONE_TEST_CLIENTS.indexOf(clientId) === -1) { return refuse(ctx, "not_enabled_for_business", "phase 1 runs only for the test business (nothing written)"); }
  if (!Number(biz.voice_enabled)) { return refuse(ctx, "number_off", "voice_enabled is 0 for the number ending " + last4(to) + " (nothing written)"); }
  if (!biz.settings_client || !Number(biz.addon_on)) { return refuse(ctx, "addon_off", "the phone add-on is off for this business (nothing written)"); }
  if (!Number(biz.answering_on)) { return refuse(ctx, "answering_off", "the owner's Phone answering switch is off (nothing written)"); }

  // 4. Replay: the same CallSid again returns the same message and writes nothing.
  let old = null;
  try { old = await runStep(ctx, "d1_replay_check", () => ctx.db.prepare("SELECT id, client_id, language FROM phone_calls WHERE call_sid = ?").bind(form.CallSid).first()); }
  catch (e) { return twimlResponse(phoneMessage("trouble", "en"), "en", e.message); }
  if (old) {
    if (old.client_id !== clientId) { return refuse(ctx, "call_sid_other_business", "that CallSid belongs to another business (nothing written)"); }
    ctx.log("phone voice replay: CallSid already logged (1 row), same answer, 0 rows written");
    return twimlResponse(phoneMessage("test", old.language === "pt" ? "pt" : "en"), old.language === "pt" ? "pt" : "en", "replay");
  }

  // 5. The allowlist, for a test number. A refused caller only moves one counter row.
  const refuseCounted = async (reason, detail) => {
    try { await runStep(ctx, "d1_refusal_counter", () => countRefusal(ctx, clientId, reason)); }
    catch (e) { ctx.steps.d1_refusal_counter = "failed: " + e.step; }   // runStep already logged it; the caller still gets the short refusal below
    return refuse(ctx, reason, detail);
  };
  if (biz.role === "test") {
    let list = [];
    try { const parsed = JSON.parse(biz.allowlist_json || "[]"); list = Array.isArray(parsed) ? parsed : []; }
    catch (e) { ctx.log("phone allowlist_json did not parse (" + shortErr(e) + "), treating it as an empty list (0 numbers)"); list = []; }
    if (!from || list.map(toE164).indexOf(from) === -1) {
      return await refuseCounted("not_allowlisted", "the caller ending " + last4(form.From) + " is not on the test list of " + list.length + " numbers");
    }
  }

  // 6. Block list.
  let blocked = null;
  try { blocked = await runStep(ctx, "d1_block_check", () => ctx.db.prepare("SELECT reason FROM phone_blocks WHERE client_id = ? AND caller_key = ?").bind(clientId, key).first()); }
  catch (e) { return twimlResponse(phoneMessage("trouble", "en"), "en", e.message); }
  if (blocked) { return await refuseCounted("blocked", "the caller key ending " + last4(key) + " is on the block list"); }

  // 7. Rate limits.
  let rate = null;
  try {
    rate = await runStep(ctx, "d1_rate_check", () => rateCheck(ctx.db, {
      clientId, key, now: ctx.now, perCallerHourly: biz.per_caller_hourly, dailyCallCap: biz.daily_call_cap, minutesAll: Number(env.PHONE_DAILY_MINUTES_ALL || 60)
    }));
  } catch (e) { return twimlResponse(phoneMessage("trouble", "en"), "en", e.message); }
  if (rate.limited) { return await refuseCounted("limit_" + rate.limited, "limit hit (" + rate.counts + ")"); }
  ctx.steps.d1_rate_check = "ok " + rate.counts;

  // 8. Loop guard (nothing is dialed in this phase, the guard is ready for later ones).
  let ownNumbers = [];
  try {
    ownNumbers = ((await runStep(ctx, "d1_own_numbers", () => ctx.db.prepare("SELECT e164 FROM phone_numbers WHERE client_id = ?").bind(clientId).all())).results || []).map((r) => r.e164);
  } catch (e) { return twimlResponse(phoneMessage("trouble", "en"), "en", e.message); }
  const hops = Math.max(0, parseInt(new URL(request.url).searchParams.get("hops") || "0", 10) || 0);
  const lg = loopGuard({ from: form.From, forwardedFrom: form.ForwardedFrom, hops, ownNumbers, dialTarget: biz.ring_cell });
  if (lg.loop) { return await refuseCounted("loop", lg.reason); }

  // 9. Caller lookup. A failure falls back to "unknown" and the call is still logged and answered.
  let who = { lead_match: "none", lead: null, name: null, stage: null, town: null, language: "en" };
  try {
    who = await runStep(ctx, "d1_caller_lookup", () => lookupCaller(ctx.db, clientId, key));
    ctx.steps.d1_caller_lookup = "ok match=" + who.lead_match;
  } catch (e) { who.lead_match = "lookup_failed"; }

  if (ctx.timedOut) {
    ctx.log("phone voice stopped before d1_call_insert: 0 rows written for this call");
    return twimlResponse(phoneMessage("trouble", "en"), "en", "stopped after the time budget");
  }
  // 10. The call row. ON CONFLICT DO NOTHING: a second request with the same CallSid inserts nothing.
  const id = ctx.uuid();
  let inserted = false;
  try {
    inserted = await runStep(ctx, "d1_call_insert", () => insertCallRow(ctx.db, {
      id, client_id: clientId, call_sid: form.CallSid, from_e164: from || null, to_e164: to, forwarded_from: toE164(form.ForwardedFrom) || null,
      caller_key: key, stir_verstat: String(form.StirVerstat || "").slice(0, 40) || null, lead_id: who.lead, lead_match: who.lead_match,
      name_snap: who.name, stage_snap: who.stage, town_snap: who.town, language: who.language, started_at: sqlStamp(ctx.now), hops,
      test: biz.role === "test" ? 1 : 0, ai_flags_json: JSON.stringify({ p1_steps: ctx.steps })
    }));
  } catch (e) { return twimlResponse(phoneMessage("trouble", "en"), "en", e.message); }
  ctx.steps.d1_call_insert = inserted ? "ok n=1" : "ok n=0 (CallSid already there)";
  if (!inserted) {
    ctx.log("phone voice: call insert found the CallSid already there (0 rows inserted), same answer");
    return twimlResponse(phoneMessage("test", who.language), who.language, "replay");
  }

  // 11. Count the call against the caller's hour and day (two rows). A failure here is logged; the call is already logged and answered.
  try {
    await runStep(ctx, "d1_rate_bump", async () => {
      const day = utcDay(ctx.now), hour = utcHour(ctx.now);
      if (typeof ctx.db.batch === "function") { await ctx.db.batch([ctx.db.prepare(BUMP).bind(clientId, key, hour), ctx.db.prepare(BUMP).bind(clientId, key, day)]); }
      else { await bump(ctx.db, clientId, key, hour); await bump(ctx.db, clientId, key, day); }
    });
    ctx.steps.d1_rate_bump = "ok n=2";
  } catch (e) { ctx.steps.d1_rate_bump = "failed: " + e.step; }   // runStep already logged it; the call itself is already saved
  ctx.log("phone voice logged: call for the number ending " + last4(to) + ", caller ending " + last4(form.From) + ", match " + who.lead_match + ", steps " + JSON.stringify(ctx.steps));
  return twimlResponse(phoneMessage("test", who.language), who.language, "logged");
}

// ---- the status callback ---------------------------------------------------------------------------------------------

const FINAL = { completed: "completed", busy: "busy", failed: "failed", "no-answer": "no_answer", canceled: "canceled" };

export async function handleStatus(request, env, deps) {
  deps = deps || {};
  const ctx = { db: env && env.DB, now: deps.now ? deps.now() : new Date(), log: deps.log || ((m) => console.log(m)), uuid: deps.uuid || (() => crypto.randomUUID()), steps: {}, step: "start" };
  if (request.method !== "POST") { return plainResponse("Method not allowed: /api/phone/status takes POST only (got " + request.method + ").", 405); }
  const ct = String(request.headers.get("Content-Type") || "").toLowerCase();
  if (ct.indexOf("application/x-www-form-urlencoded") !== 0) { return plainResponse("Unsupported content type: /api/phone/status takes application/x-www-form-urlencoded only.", 415); }
  let raw = "";
  try { raw = await request.text(); } catch (e) { return plainResponse("Could not read the request body: " + shortErr(e) + " (0 fields).", 400); }
  if (raw.length > PHONE_BODY_MAX) { return plainResponse("Body too large: " + raw.length + " characters.", 413); }
  const sig = await verifyVoiceSignature(request.url, raw, request.headers.get("X-Twilio-Signature") || "", env, deps.signatureFn);
  if (!sig.ok) {
    ctx.log("phone status signature check failed: " + sig.reason + "; " + sigLogDetail(request, raw, request.headers.get("X-Twilio-Signature") || "") + " (0 database calls made)");
    return plainResponse("Forbidden: voice signature check failed: " + sig.reason + ".", 403);
  }
  if (String(env.PHONE_VOICE_ENABLED || "") !== "1") {
    ctx.log("phone status ignored: PHONE_VOICE_ENABLED is not 1 (0 database calls made, 0 rows written)");
    return plainResponse("Ignored: phone voice is off (0 database calls made, 0 rows written).", 200);
  }
  const form = parseTwilioForm(raw);
  const final = FINAL[String(form.CallStatus || "").toLowerCase()];
  if (!final) {
    ctx.log("phone status ignored: CallStatus is not a final one (0 rows written)");
    return plainResponse("Ignored: the status is not a final one (0 rows written).", 200);
  }
  let row = null;
  try { row = await runStep(ctx, "d1_status_lookup", () => ctx.db.prepare("SELECT id, client_id, started_at, ended_at FROM phone_calls WHERE call_sid = ?").bind(String(form.CallSid || "")).first()); }
  catch (e) {
    if (missingPhoneTable(e)) { return plainResponse("Ignored: phone is not set up yet (table " + missingPhoneTable(e) + " missing, 0 rows written). Apply " + PHONE_MIGRATION_FILE + ".", 200); }
    return plainResponse(e.message + " (0 rows updated).", 500);
  }
  if (!row) {
    ctx.log("phone status: d1_status_lookup found 0 rows for that CallSid, nothing written");
    return plainResponse("Ignored: d1_status_lookup found 0 rows for that CallSid (0 rows written).", 200);
  }
  const maxSec = Math.max(1, Number(env.PHONE_MAX_CALL_SECONDS || 300));
  const dur = Math.max(0, parseInt(form.CallDuration || "0", 10) || 0);
  const billable = Math.min(dur, maxSec);
  try {
    // One batch (one transaction): the close and the usage counters together, so a failure leaves nothing half done and Twilio's retry counts once.
    const closed = await runStep(ctx, "d1_close_and_usage", () => closeAndCount(ctx.db, { id: row.id, clientId: row.client_id, status: final, duration: dur, billable, now: ctx.now }));
    if (!closed) {
      ctx.log("phone status: the call was already closed (0 rows updated), usage not added again");
      return plainResponse("Ignored: the call was already closed (0 rows updated, usage not added again).", 200);
    }
  } catch (e) {
    if (missingPhoneTable(e)) { return plainResponse("Ignored: phone is not set up yet (table " + missingPhoneTable(e) + " missing, 0 rows written). Apply " + PHONE_MIGRATION_FILE + ".", 200); }
    return plainResponse(e.message + " (nothing was closed, 0 usage rows added).", 500);
  }
  ctx.log("phone status: call closed as " + final + ", " + billable + " billable seconds, usage added (3 rows written in one batch)");
  return plainResponse("OK: closed as " + final + ".", 200);
}

// Closes the row once. false when it was already closed.
export async function closeCall(db, o) {
  const r = await db.prepare(
    "UPDATE phone_calls SET status = ?, duration_sec = ?, billable_sec = ?, ended_at = ? WHERE id = ? AND client_id = ? AND ended_at IS NULL"
  ).bind(o.status, o.duration, o.billable, sqlStamp(o.now), o.id, o.clientId).run();
  return !!(r && r.meta && r.meta.changes === 1);
}

// Close the row and add its seconds in ONE batch. The two usage statements run only when the close changed a row (changes() is 1), so a
// repeated status adds nothing. Returns true when this request closed the call.
export async function closeAndCount(db, o) {
  const month = utcMonth(o.now), day = utcDay(o.now);
  const stmts = [
    db.prepare("UPDATE phone_calls SET status = ?, duration_sec = ?, billable_sec = ?, ended_at = ? WHERE id = ? AND client_id = ? AND ended_at IS NULL")
      .bind(o.status, o.duration, o.billable, sqlStamp(o.now), o.id, o.clientId),
    db.prepare("INSERT INTO phone_usage (client_id, month, calls, seconds_total) SELECT ?, ?, 1, ? WHERE changes() = 1 " +
      "ON CONFLICT (client_id, month) DO UPDATE SET calls = calls + 1, seconds_total = seconds_total + excluded.seconds_total").bind(o.clientId, month, o.billable),
    db.prepare("INSERT INTO phone_rate (client_id, caller_key, window_start, n) SELECT '_all', '_minutes', ?, ? WHERE changes() = 1 " +
      "ON CONFLICT (client_id, caller_key, window_start) DO UPDATE SET n = n + excluded.n").bind(day, o.billable)
  ];
  const res = typeof db.batch === "function" ? await db.batch(stmts) : [await stmts[0].run(), await stmts[1].run(), await stmts[2].run()];
  return !!(res && res[0] && res[0].meta && res[0].meta.changes === 1);
}

// The month's usage for the business and the day's seconds of every business (the global minutes stop).
export async function upsertUsage(db, o) {
  const stmts = [
    db.prepare(
      "INSERT INTO phone_usage (client_id, month, calls, seconds_total) VALUES (?, ?, 1, ?) " +
      "ON CONFLICT (client_id, month) DO UPDATE SET calls = calls + 1, seconds_total = seconds_total + excluded.seconds_total"
    ).bind(o.clientId, utcMonth(o.now), o.seconds),
    db.prepare(
      "INSERT INTO phone_rate (client_id, caller_key, window_start, n) VALUES ('_all', '_minutes', ?, ?) " +
      "ON CONFLICT (client_id, caller_key, window_start) DO UPDATE SET n = n + excluded.n"
    ).bind(utcDay(o.now), o.seconds)
  ];
  if (typeof db.batch === "function") { await db.batch(stmts); } else { for (const s of stmts) { await s.run(); } }
}

// ---- the daily retention job -----------------------------------------------------------------------------------------

// At most 50 rows per table per run, never a bulk delete. Only rows past their expiry. Returns counts and what failed.
export async function retentionJob(db, now, deps) {
  deps = deps || {};
  const log = deps.log || ((m) => console.log(m));
  const stamp = sqlStamp(now || new Date());
  const cutoffDay = utcDay(new Date((now || new Date()).getTime() - 2 * 86400000));
  const out = { transcripts: 0, events: 0, sound_keys: 0, rate: 0, failed: [] };
  const tryStep = async (name, fn) => {
    try { out[name] = await fn(); }
    catch (e) {
      out.failed.push(name);
      const table = missingPhoneTable(e);
      log(table ? "phone setup needed: retention " + name + " found the table " + table + " missing (0 rows changed). Apply " + PHONE_MIGRATION_FILE : "phone retention " + name + " failed: " + shortErr(e) + " (0 rows changed)");
    }
  };
  await tryStep("transcripts", async () => Number(((await db.prepare(
    "DELETE FROM phone_transcripts WHERE call_id IN (SELECT call_id FROM phone_transcripts WHERE expires_at IS NOT NULL AND expires_at < ? LIMIT 50)").bind(stamp).run()).meta || {}).changes || 0));
  await tryStep("events", async () => Number(((await db.prepare(
    "DELETE FROM phone_call_events WHERE id IN (SELECT id FROM phone_call_events WHERE expires_at IS NOT NULL AND expires_at < ? LIMIT 50)").bind(stamp).run()).meta || {}).changes || 0));
  await tryStep("rate", async () => Number(((await db.prepare(
    "DELETE FROM phone_rate WHERE rowid IN (SELECT rowid FROM phone_rate WHERE window_start < ? LIMIT 50)").bind(cutoffDay).run()).meta || {}).changes || 0));
  await tryStep("sound_keys", async () => {
    const rows = (await db.prepare(
      "SELECT id, audio_key FROM phone_calls WHERE audio_key IS NOT NULL AND audio_expires_at IS NOT NULL AND audio_expires_at < ? LIMIT 50").bind(stamp).all()).results || [];
    if (!rows.length) { return 0; }
    if (typeof deps.deleteSound !== "function") {
      log("phone retention sound_keys: " + rows.length + " expired sound keys found but no sound deleter was given, left as they are (0 rows changed)");
      out.failed.push("sound_keys");
      return 0;
    }
    let n = 0;
    for (const r of rows) {
      await deps.deleteSound(r.audio_key);
      const u = await db.prepare("UPDATE phone_calls SET audio_key = NULL WHERE id = ?").bind(r.id).run();
      n += Number((u.meta || {}).changes || 0);
    }
    return n;
  });
  log("phone retention: transcripts " + out.transcripts + ", events " + out.events + ", sound keys " + out.sound_keys + ", rate rows " + out.rate + ", failed steps " + out.failed.length);
  return out;
}

// ---- owner and salesperson routes (the session decides the business, never the request) ------------------------------
//
// ctx: { db, clientId, owner (true for the owner login), seller (the salesperson's name or null), email, tz, log }
// Every function returns { status, body }. Errors say which step failed, what came back and how many items.

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
function fail(status, error) { return { status, body: { error } }; }

export const CALL_LIST_FIELDS = "c.id, c.started_at, c.duration_sec, c.status, c.answered_by, c.name_snap, c.stage_snap, c.town_snap, c.lead_id, c.lead_match, c.language, " +
  "c.needs_you, c.needs_reason, c.outcome, c.spam, c.not_customer, c.test, c.summary, c.callback_promised_for, c.callback_done_at, c.caller_key";

function sellerJoin(ctx) {
  return ctx.seller
    ? { sql: " JOIN gm_leads l ON l.id = c.lead_id AND l.client_id = c.client_id", where: " AND (l.vendedor = ? OR l.vendedor_secundario = ?)", binds: [ctx.seller, ctx.seller] }
    : { sql: "", where: "", binds: [] };
}

function isOff(ctx) { return PHONE_TEST_CLIENTS.indexOf(ctx.clientId) === -1; }

async function addonOn(ctx) {
  const row = await ctx.db.prepare("SELECT addon_on FROM phone_settings WHERE client_id = ?").bind(ctx.clientId).first();
  return !!(row && Number(row.addon_on));
}

// Shared opening: a session with no business gets an empty answer that says so; a business with the add-on off is refused with the reason.
async function openRoute(ctx, route) {
  if (!ctx.clientId) { return { early: { status: 200, body: { calls: [], count: 0, message: route + ": this sign-in has no business, so 0 calls are shown." } } }; }
  if (isOff(ctx)) { return { early: fail(403, route + ": the phone add-on is not available for this business yet (0 calls returned).") }; }
  try { if (!(await addonOn(ctx))) { return { early: fail(403, route + ": the phone add-on is off for this business (0 calls returned).") }; } }
  catch (e) { ctx.log("phone d1_addon_check failed: " + shortErr(e)); return { early: fail(500, route + " failed at d1_addon_check: " + shortErr(e) + " (0 calls returned).") }; }
  return { early: null };
}

export async function apiCallsList(ctx, q) {
  const route = "GET /api/phone/calls";
  const o = await openRoute(ctx, route);
  if (o.early) { return o.early; }
  const limit = Math.min(100, Math.max(1, parseInt(q.limit || "50", 10) || 50));
  const group = ["needs", "handled", "all"].indexOf(q.group) !== -1 ? q.group : "all";
  const filter = ["ai", "voicemail", "new", "spam"].indexOf(q.filter) !== -1 ? q.filter : "";
  const term = String(q.q || "").trim().slice(0, 40);
  const lead = String(q.lead_id || "");
  if (lead && !ID_RE.test(lead)) { return fail(400, route + ": lead_id is not a valid id (0 calls returned)."); }
  const sj = sellerJoin(ctx);
  const where = ["c.client_id = ?"], binds = [ctx.clientId];
  if (filter === "spam") { where.push("c.spam = 1"); } else { where.push("c.spam = 0"); }
  const needs = "(c.needs_you = 1 AND c.outcome IS NULL AND c.callback_done_at IS NULL AND c.not_customer = 0)";
  if (group === "needs") { where.push(needs); } else if (group === "handled") { where.push("NOT " + needs); }
  if (filter === "ai") { where.push("c.answered_by = 'ai'"); }
  if (filter === "voicemail") { where.push("c.answered_by = 'voicemail'"); }
  if (filter === "new") { where.push("c.lead_match = 'none'"); }
  if (lead) { where.push("c.lead_id = ?"); binds.push(lead); }
  if (term) {
    const like = "%" + term.replace(/[\\%_]/g, "\\$&") + "%";
    where.push("(c.name_snap LIKE ? ESCAPE '\\' OR c.town_snap LIKE ? ESCAPE '\\' OR c.from_e164 LIKE ? ESCAPE '\\')");
    binds.push(like, like, like);
  }
  const cur = String(q.cursor || "");
  if (cur) {
    const m = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\|([A-Za-z0-9_-]{1,64})$/.exec(cur);
    if (!m) { return fail(400, route + ": the cursor is not valid (0 calls returned)."); }
    where.push("(c.started_at < ? OR (c.started_at = ? AND c.id < ?))");
    binds.push(m[1], m[1], m[2]);
  }
  const asked = "group=" + group + (filter ? ", filter=" + filter : "") + (term ? ", a search word" : "") + (lead ? ", one customer" : "") + ", limit=" + limit;
  let rows = [];
  try {
    rows = (await ctx.db.prepare(
      "SELECT " + CALL_LIST_FIELDS + " FROM phone_calls c" + sj.sql + " WHERE " + where.join(" AND ") + sj.where + " ORDER BY c.started_at DESC, c.id DESC LIMIT ?"
    ).bind(...binds, ...sj.binds, limit + 1).all()).results || [];
  } catch (e) {
    ctx.log("phone d1_calls_list failed: " + shortErr(e));
    return fail(500, route + " failed at d1_calls_list: " + shortErr(e) + " (asked " + asked + ", 0 calls returned).");
  }
  const more = rows.length > limit;
  if (more) { rows = rows.slice(0, limit); }
  const calls = rows.map((r) => { const c = Object.assign({}, r); c.caller_last4 = r.caller_key && r.caller_key !== "anon" ? String(r.caller_key).slice(-4) : ""; delete c.caller_key; return c; });
  const last = calls[calls.length - 1];
  const body = { calls, count: calls.length, next_cursor: more && last ? last.started_at + "|" + last.id : null };
  if (!calls.length) { body.message = "Asked for " + asked + ": 0 calls came back."; ctx.log("phone calls list: " + body.message); }
  return { status: 200, body };
}

export async function apiCallGet(ctx, id) {
  const route = "GET /api/phone/calls/:id";
  if (!ID_RE.test(String(id || ""))) { return fail(400, route + ": the call id is not valid (0 calls returned)."); }
  const o = await openRoute(ctx, route);
  if (o.early) { return o.early.status === 200 ? fail(404, route + ": this sign-in has no business, so 0 calls can be opened.") : o.early; }
  const sj = sellerJoin(ctx);
  let row = null;
  try {
    row = await ctx.db.prepare("SELECT c.* FROM phone_calls c" + sj.sql + " WHERE c.client_id = ? AND c.id = ?" + sj.where).bind(ctx.clientId, id, ...sj.binds).first();
  } catch (e) { ctx.log("phone d1_call_detail failed: " + shortErr(e)); return fail(500, route + " failed at d1_call_detail: " + shortErr(e) + " (0 calls returned)."); }
  if (!row) { return fail(404, route + ": 0 calls found with that id for this business."); }
  let transcript = null;
  if (ctx.owner) {
    try { transcript = await ctx.db.prepare("SELECT text, expires_at FROM phone_transcripts WHERE call_id = ? AND client_id = ?").bind(id, ctx.clientId).first(); }
    catch (e) { ctx.log("phone d1_transcript_read failed: " + shortErr(e)); return fail(500, route + " failed at d1_transcript_read: " + shortErr(e) + " (the call was found, 0 transcripts read)."); }
  }
  const call = {
    id: row.id, started_at: row.started_at, answered_at: row.answered_at, ended_at: row.ended_at, duration_sec: row.duration_sec, status: row.status,
    answered_by: row.answered_by, from_e164: row.from_e164, name_snap: row.name_snap, stage_snap: row.stage_snap, town_snap: row.town_snap,
    lead_id: row.lead_id, lead_match: row.lead_match, language: row.language, needs_you: row.needs_you, needs_reason: row.needs_reason,
    outcome: row.outcome, their_words: row.their_words, summary: row.summary, callback_promised_for: row.callback_promised_for,
    callback_done_at: row.callback_done_at, spam: row.spam, not_customer: row.not_customer, test: row.test,
    sound_available: !!row.audio_key, sound_removed_on: !row.audio_key && row.audio_expires_at ? String(row.audio_expires_at).slice(0, 10) : null,
    transcript: transcript ? transcript.text : null, can_flag: !ctx.seller
  };
  return { status: 200, body: { call } };
}

function cleanText(v, field, route) {
  if (v === undefined || v === null || v === "") { return { value: null }; }
  if (typeof v !== "string") { return { error: route + ": " + field + " must be plain text (got " + typeof v + ")." }; }
  if (v.length > PHONE_TEXT_MAX) { return { error: route + ": " + field + " is " + v.length + " characters, the most allowed is " + PHONE_TEXT_MAX + "." }; }
  return { value: htmlText(v) || null };
}

export async function apiCallOutcome(ctx, id, body) {
  const route = "POST /api/phone/calls/:id/outcome";
  if (!ID_RE.test(String(id || ""))) { return fail(400, route + ": the call id is not valid (0 calls changed)."); }
  const o = await openRoute(ctx, route);
  if (o.early) { return o.early.status === 200 ? fail(404, route + ": this sign-in has no business, 0 calls changed.") : o.early; }
  body = body && typeof body === "object" ? body : {};
  const out = cleanText(body.outcome, "outcome", route), words = cleanText(body.their_words, "their_words", route);
  if (out.error) { return fail(400, out.error); }
  if (words.error) { return fail(400, words.error); }
  if (out.value === null && words.value === null) { return fail(400, route + ": send outcome or their_words (0 fields came in, 0 calls changed)."); }
  try {
    const r = await ctx.db.prepare(
      "UPDATE phone_calls SET outcome = COALESCE(?, outcome), their_words = COALESCE(?, their_words) WHERE client_id = ? AND id = ?" +
      (ctx.seller ? " AND lead_id IN (SELECT id FROM gm_leads WHERE client_id = ? AND (vendedor = ? OR vendedor_secundario = ?))" : "")
    ).bind(out.value, words.value, ctx.clientId, id, ...(ctx.seller ? [ctx.clientId, ctx.seller, ctx.seller] : [])).run();
    if (!r.meta || r.meta.changes !== 1) { return fail(404, route + ": 0 calls found with that id for this business (0 calls changed)."); }
  } catch (e) { ctx.log("phone d1_outcome_update failed: " + shortErr(e)); return fail(500, route + " failed at d1_outcome_update: " + shortErr(e) + " (0 calls changed)."); }
  return { status: 200, body: { ok: true, changed: 1 } };
}

export async function apiCallFlag(ctx, id, which, body) {
  const route = "POST /api/phone/calls/:id/" + (which === "spam" ? "spam" : "not-customer");
  if (ctx.seller) { return fail(403, route + ": only the owner or office staff can mark a call (0 calls changed)."); }
  if (!ID_RE.test(String(id || ""))) { return fail(400, route + ": the call id is not valid (0 calls changed)."); }
  const o = await openRoute(ctx, route);
  if (o.early) { return o.early.status === 200 ? fail(404, route + ": this sign-in has no business, 0 calls changed.") : o.early; }
  const col = which === "spam" ? "spam" : "not_customer";
  const on = body && body.on === false ? 0 : 1;
  try {
    const r = await ctx.db.prepare("UPDATE phone_calls SET " + col + " = ? WHERE client_id = ? AND id = ?").bind(on, ctx.clientId, id).run();
    if (!r.meta || r.meta.changes !== 1) { return fail(404, route + ": 0 calls found with that id for this business (0 calls changed)."); }
  } catch (e) { ctx.log("phone d1_flag_update failed: " + shortErr(e)); return fail(500, route + " failed at d1_flag_update: " + shortErr(e) + " (0 calls changed)."); }
  return { status: 200, body: { ok: true, changed: 1 } };
}

// ---- settings --------------------------------------------------------------------------------------------------------

export function validHours(h) {
  if (!h || typeof h !== "object" || !Array.isArray(h.days) || !h.days.length || h.days.length > 7) { return "work_hours.days must be a list of 1 to 7 weekdays (0 is Sunday to 6 is Saturday)"; }
  const seen = {};
  for (const d of h.days) { if (!Number.isInteger(d) || d < 0 || d > 6 || seen[d]) { return "work_hours.days has a value that is not a different weekday from 0 to 6"; } seen[d] = 1; }
  const t = /^([01]\d|2[0-3]):([0-5]\d)$/;
  if (typeof h.start !== "string" || typeof h.end !== "string" || !t.test(h.start) || !t.test(h.end)) { return "work_hours.start and work_hours.end must look like 08:00 and 17:00"; }
  if (h.start >= h.end) { return "work_hours.start must be before work_hours.end"; }
  return "";
}

export function cleanAllowlist(list) {
  if (!Array.isArray(list)) { return { error: "allowlist must be a list of phone numbers" }; }
  if (list.length > 40) { return { error: "allowlist has " + list.length + " entries, the most read is 40" }; }
  const out = [];
  for (const v of list) {
    const e = toE164(v);
    if (!e) { return { error: "allowlist has an entry that is not a real US number (an entry ending " + last4(v) + ")" }; }
    if (out.indexOf(e) === -1) { out.push(e); }
  }
  if (out.length > 10) { return { error: "allowlist has " + out.length + " different numbers, the most allowed is 10" }; }
  return { list: out };
}

export async function apiSettingsGet(ctx) {
  const route = "GET /api/phone/settings";
  if (!ctx.clientId) { return { status: 200, body: { addon_on: 0, message: route + ": this sign-in has no business (0 settings rows)." } }; }
  if (isOff(ctx)) { return { status: 200, body: { addon_on: 0, message: route + ": the phone add-on is not available for this business yet (0 settings rows read)." } }; }
  let s = null, num = null, usage = null, pref = null;
  try {
    s = await ctx.db.prepare("SELECT * FROM phone_settings WHERE client_id = ?").bind(ctx.clientId).first();
    if (!s || !Number(s.addon_on)) {
      const why = !s ? "0 settings rows exist for this business" : "the add-on is off in the settings row (1 row read)";
      ctx.log("phone settings: " + why);
      return { status: 200, body: { addon_on: 0, message: route + ": " + why + ", so the phone add-on is off." } };
    }
    if (!ctx.owner) { return { status: 200, body: { addon_on: 1 } }; }
    num = await ctx.db.prepare("SELECT role FROM phone_numbers WHERE client_id = ? ORDER BY created_at LIMIT 1").bind(ctx.clientId).first();
    usage = await ctx.db.prepare("SELECT seconds_total FROM phone_usage WHERE client_id = ? AND month = ?").bind(ctx.clientId, utcMonth(new Date())).first();
    pref = ctx.email ? await ctx.db.prepare("SELECT hand FROM phone_user_prefs WHERE client_id = ? AND user_email = ?").bind(ctx.clientId, ctx.email).first() : null;
  } catch (e) { ctx.log("phone d1_settings_read failed: " + shortErr(e)); return fail(500, route + " failed at d1_settings_read: " + shortErr(e) + " (0 settings rows returned)."); }
  const json = (v, d) => { try { const p = JSON.parse(v); return p === null || p === undefined ? d : p; } catch (e) { return d; } };
  return { status: 200, body: {
    addon_on: 1, answering_on: Number(s.answering_on), work_hours: json(s.work_hours_json, null), ring_outside_hours: Number(s.ring_outside_hours),
    rings_in_hours: Number(s.rings_in_hours), rings_after_hours: Number(s.rings_after_hours), languages: json(s.languages_json, ["en", "pt", "es"]),
    audio_keep_days: Number(s.audio_keep_days), transcript_keep_days: Number(s.transcript_keep_days), monthly_minutes_cap: Number(s.monthly_minutes_cap),
    overage_limit_cents: Number(s.overage_limit_cents), daily_call_cap: Number(s.daily_call_cap), show_number_badge: Number(s.show_number_badge),
    number_role: num ? num.role : null, allowlist: json(s.allowlist_json, []), minutes_used: Math.ceil((usage ? Number(usage.seconds_total) : 0) / 60),
    hand: pref && pref.hand === "left" ? "left" : "right"
  } };
}

const INT_RANGES = { rings_in_hours: [0, 5], rings_after_hours: [0, 5], overage_limit_cents: [0, 100000], transcript_keep_days: [30, 730] };

export async function apiSettingsPut(ctx, body) {
  const route = "PUT /api/phone/settings";
  if (!ctx.clientId) { return fail(403, route + ": this sign-in has no business (0 settings rows changed)."); }
  if (!ctx.owner) { return fail(403, route + ": only the owner can change phone settings (0 settings rows changed)."); }
  if (isOff(ctx)) { return fail(403, route + ": the phone add-on is not available for this business yet (0 settings rows changed)."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) { return fail(400, route + ": the body must be a JSON object (0 fields came in, 0 settings rows changed)."); }
  const KNOWN = ["answering_on", "ring_outside_hours", "show_number_badge", "rings_in_hours", "rings_after_hours", "audio_keep_days", "transcript_keep_days", "overage_limit_cents",
    "monthly_minutes_cap", "daily_call_cap", "work_hours", "languages", "allowlist", "hand", "addon_on"];
  // Fields that try to name another business or touch the phone numbers are ignored by design (the business is the session's; numbers are Apex's) and listed in the answer.
  const BY_DESIGN = ["client_id", "numbers", "e164", "voice_enabled"];
  const unknown = Object.keys(body).filter((k) => KNOWN.indexOf(k) === -1 && BY_DESIGN.indexOf(k) === -1);
  if (unknown.length) { return fail(400, route + ": unknown setting " + unknown.slice(0, 5).join(", ") + " (" + unknown.length + " of " + Object.keys(body).length + " fields not known, 0 settings rows changed)."); }
  const ignored = Object.keys(body).filter((k) => BY_DESIGN.indexOf(k) !== -1);
  if (Object.prototype.hasOwnProperty.call(body, "addon_on")) { return fail(400, route + ": addon_on cannot be changed here. Only Apex turns the phone add-on on (0 settings rows changed)."); }
  let cur = null;
  try { cur = await ctx.db.prepare("SELECT * FROM phone_settings WHERE client_id = ?").bind(ctx.clientId).first(); }
  catch (e) { ctx.log("phone d1_settings_read failed: " + shortErr(e)); return fail(500, route + " failed at d1_settings_read: " + shortErr(e) + " (0 settings rows changed)."); }
  if (cur && !Number(cur.addon_on)) { return fail(403, route + ": the phone add-on is off for this business, so 0 settings rows were changed."); }
  if (!cur) { return fail(404, route + ": 0 settings rows exist for this business. Ask Apex to turn the phone add-on on (0 settings rows changed)."); }
  const sets = [], binds = [], bad = (m) => fail(400, route + ": " + m + " (0 settings rows changed).");
  const bool = (name) => { const v = body[name]; if (v !== 0 && v !== 1 && v !== true && v !== false) { return false; } sets.push(name + " = ?"); binds.push(v === true ? 1 : v === false ? 0 : v); return true; };
  for (const name of ["answering_on", "ring_outside_hours", "show_number_badge"]) {
    if (Object.prototype.hasOwnProperty.call(body, name) && !bool(name)) { return bad(name + " must be 0 or 1"); }
  }
  for (const name of Object.keys(INT_RANGES)) {
    if (!Object.prototype.hasOwnProperty.call(body, name)) { continue; }
    const v = body[name], r = INT_RANGES[name];
    if (!Number.isInteger(v) || v < r[0] || v > r[1]) { return bad(name + " must be a whole number from " + r[0] + " to " + r[1]); }
    sets.push(name + " = ?"); binds.push(v);
  }
  if (Object.prototype.hasOwnProperty.call(body, "audio_keep_days")) {
    if ([0, 30, 90, 180].indexOf(body.audio_keep_days) === -1) { return bad("audio_keep_days must be 0 (off), 30, 90 or 180"); }
    sets.push("audio_keep_days = ?"); binds.push(body.audio_keep_days);
  }
  for (const name of ["monthly_minutes_cap", "daily_call_cap"]) {
    if (!Object.prototype.hasOwnProperty.call(body, name)) { continue; }
    const v = body[name];
    if (!Number.isInteger(v) || v < 1) { return bad(name + " must be a whole number of 1 or more"); }
    if (v > Number(cur[name])) { return bad(name + " cannot be raised here (now " + cur[name] + ", asked " + v + "). Ask Apex"); }
    sets.push(name + " = ?"); binds.push(v);
  }
  if (Object.prototype.hasOwnProperty.call(body, "work_hours")) {
    const msg = validHours(body.work_hours);
    if (msg) { return bad(msg); }
    sets.push("work_hours_json = ?"); binds.push(JSON.stringify({ days: body.work_hours.days.slice().sort(), start: body.work_hours.start, end: body.work_hours.end }));
  }
  if (Object.prototype.hasOwnProperty.call(body, "languages")) {
    const l = body.languages;
    if (!Array.isArray(l) || !l.length || l.some((x) => ["en", "pt", "es"].indexOf(x) === -1) || new Set(l).size !== l.length) { return bad("languages must be a list of en, pt or es with no repeats"); }
    sets.push("languages_json = ?"); binds.push(JSON.stringify(l));
  }
  if (Object.prototype.hasOwnProperty.call(body, "allowlist")) {
    let role = null;
    try { role = (await ctx.db.prepare("SELECT role FROM phone_numbers WHERE client_id = ? ORDER BY created_at LIMIT 1").bind(ctx.clientId).first() || {}).role; }
    catch (e) { ctx.log("phone d1_number_role failed: " + shortErr(e)); return fail(500, route + " failed at d1_number_role: " + shortErr(e) + " (0 settings rows changed)."); }
    if (role !== "test") { return bad("the test number list applies to a test number only"); }
    const a = cleanAllowlist(body.allowlist);
    if (a.error) { return bad(a.error); }
    sets.push("allowlist_json = ?"); binds.push(JSON.stringify(a.list));
  }
  let hand = null;
  if (Object.prototype.hasOwnProperty.call(body, "hand")) {
    if (body.hand !== "left" && body.hand !== "right") { return bad("hand must be left or right"); }
    if (!ctx.email) { return bad("hand cannot be saved for a sign-in with no email or username"); }
    hand = body.hand;
  }
  if (!sets.length && !hand) { return bad("no setting came in that can be changed here"); }
  try {
    if (sets.length) {
      const r = await ctx.db.prepare("UPDATE phone_settings SET " + sets.join(", ") + ", updated_at = datetime('now') WHERE client_id = ?").bind(...binds, ctx.clientId).run();
      if (!r.meta || r.meta.changes !== 1) { return fail(404, route + ": 0 settings rows found to change."); }
    }
    if (hand) {
      await ctx.db.prepare("INSERT INTO phone_user_prefs (user_email, client_id, hand) VALUES (?, ?, ?) ON CONFLICT (user_email, client_id) DO UPDATE SET hand = excluded.hand").bind(ctx.email, ctx.clientId, hand).run();
    }
  } catch (e) { ctx.log("phone d1_settings_update failed: " + shortErr(e)); return fail(500, route + " failed at d1_settings_update: " + shortErr(e) + " (0 settings rows changed)."); }
  return { status: 200, body: { ok: true, changed: sets.length + (hand ? 1 : 0), ignored } };
}
