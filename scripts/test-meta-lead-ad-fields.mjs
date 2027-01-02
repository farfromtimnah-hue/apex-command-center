process.env.TZ = "America/Chicago";
// Customer card ad fields: the ad's own details on a Facebook or Instagram lead.
// The REAL Worker functions (cut out of worker/index.js) on an in-memory SQLite
// built from the real migration files, with a FAKE fetch standing in for Meta,
// plus the real gmMetaLeadHtml and gmMetaWhen cut out of gm.js.
// No network, no production database, fake tokens only.
//
//   node scripts/test-meta-lead-ad-fields.mjs
import { readFileSync, existsSync } from "node:fs";
import { createHmac } from "node:crypto";
import { makeDb, build, fnSrc, workerSrc } from "./fixtures/d1-shim.mjs";
import { collectPages } from "../worker/social-connect.mjs";
import { connectedByFrom as socialConnectedByFrom, isMissingColumn as socialIsMissingColumn } from "../worker/social-connected-by.mjs";

let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) fail++; };
// A section that throws is a FAIL line, never a silent skip.
async function section(name, fn) {
  try { await fn(); } catch (e) { ok(false, name + " could not run: " + (e && e.message)); }
}
const root = new URL("../", import.meta.url);
const gmSrc = readFileSync(new URL("gm.js", root), "utf8");
const dtSrc = readFileSync(new URL("datetime.js", root), "utf8");
const baseMigration = readFileSync(new URL("migrations/meta_lead_ads.sql", root), "utf8");
const adMigrationUrl = new URL("migrations/meta_lead_ad_fields.sql", root);
const adMigration = existsSync(adMigrationUrl) ? readFileSync(adMigrationUrl, "utf8") : "";
const fixtureUrl = new URL("scripts/fixtures/test-client-ad-lead-sample.sql", root);

const FNS = ["jsonOk", "jsonErr", "jsonErr2", "gmActorReplacer", "requireClientAccess", "sessionSellerName", "actorName",
  "tokenEncKey", "tokenIsSealed", "tokenSeal", "tokenOpen", "bytesToB64", "b64ToBytes", "gmStr", "gmEstNewToken",
  "gmLogLeadEvents", "gmInsertLead", "gmLeadKeyFields", "gmPhoneKey", "gmEmailKey", "gmLeadEmailOk", "tzIsValid", "tzParts", "tzPad2", "tzLocalNowStamp", "tzZoneForState", "resolveRequestZone", "gmClientPushTargets", "clientRequestAllowed", "sellerRequestAllowed",
  "metaSettings", "metaTablesReady", "metaNotAvailable", "metaPlain", "metaOwnerGuard", "metaHex", "metaHmac", "metaSafeEqual",
  "metaB64urlToBytes", "metaScrub", "metaFetch", "metaGraph", "metaErrTransient", "metaRedirectUri", "metaDialogUrl", "metaBack",
  "metaStateUse", "connectFinishReady", "connectFinishHash", "connectFinishHold", "connectFinishTake", "connectFinishBack", "connectFinishCode", "metaConnectApply", "handlePostGmMetaFinish", "metaStatusPayload", "metaSubscribePage", "metaKeepApp", "metaOwnFields", "metaRemoveConnection", "metaGrantedPages", "metaCallOf", "metaCallFailed", "metaStepOf", "metaDiagCompact", "metaCallsLog", "metaEmptyReason",
  "handleGetGmMetaStatus", "handlePostGmMetaConnect", "handlePostGmMetaPages", "metaAfter",
  "handleGetMetaCallback", "metaLeadgenChanges", "metaStoreEvents", "handlePostMetaWebhook",
  "metaProcessMany", "metaRetryStored", "metaFmtPhone", "metaNyStamp", "metaLeadFields", "metaFlagReconnect", "metaProcessEvent",
  "metaLeadAdRead", "metaLeadAdSave", "contractFmtPhone"];
const VARS = ["TZ_STATE_ZONES", "TZ_STATE_NAMES", "DEFAULT_ORIGIN", "CORS_HEADERS", "GM_ACTOR_KEY_RE", "GM_HIDDEN_ACTORS", "TOKEN_SEAL_PREFIX", "CONNECT_FINISH", "APEX_TIMEZONE",
  "GM_MONTH_NAMES_PT", "GM_LEAD_COST_FIELDS", "GM_LEAD_REASON_COLS", "GM_ORIGENS", "META", "META_LEAD_ORIGEM", "META_ACTOR", "META_NA_PT", "META_NA_EN", "META_TRANSIENT_CODES"];

const SECRET = "app-secret-5f1c9e7a";
const VERIFY = "verify-token-88aa";
const BIZ_TOKEN = "EAABIZTOKENxyz0001";
const PAGE_TOKEN = "EAAPAGETOKEN111aaa";
const CODE = "AQCODEabcdef123456";
const HIDDEN = [SECRET, VERIFY, BIZ_TOKEN, CODE, PAGE_TOKEN];
const ENV_OK = { META_APP_ID: "2636167286809966", META_APP_SECRET: SECRET, META_LOGIN_CONFIG_ID: "cfg-123", META_WEBHOOK_VERIFY_TOKEN: VERIFY,
  TOKEN_ENC_KEY: Buffer.alloc(32, 7).toString("base64") };
const OWNER = { role: "client", client_id: "c1", login_role: "client", display_name: "Marlow Owner", username: "marlow" };

const seen = [];
const logged = [];
const realErr = console.error;
console.error = function () { logged.push(Array.prototype.slice.call(arguments).map(String).join(" ")); };
async function read(res) {
  const text = await res.text();
  seen.push(text + " " + (res.headers.get("Location") || ""));
  return { status: res.status, text: text };
}
function runSql(db, sql) { sql.replace(/^\s*--[^\n]*$/gm, "").split(";").forEach((s) => { if (s.trim()) { db.exec(s); } }); }

// Every call any world made to Meta, for the "only GET" check.
const allCalls = [];
// Every statement any world ran, for the "no scan" check.
const allSql = [];

function world(opts) {
  opts = opts || {};
  const d = makeDb();
  d.raw.exec("CREATE TABLE gm_leads (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, mes_lead TEXT, data_lead TEXT, cliente TEXT NOT NULL, telefone TEXT, email TEXT, origem TEXT, parceiro_id TEXT, servico TEXT, observacao TEXT, vendedor TEXT, data_contato TEXT, data_estimate TEXT, valor REAL, estagio TEXT NOT NULL DEFAULT 'novo_lead', followups INTEGER, proxima_acao TEXT, mes_fechamento TEXT, address TEXT, city TEXT, addr_street TEXT, addr_city TEXT, addr_state TEXT, addr_zip TEXT, addr_access TEXT, addr_lat REAL, addr_lon REAL, addr_located TEXT, created_by TEXT, updated_by TEXT, material REAL, mao_de_obra REAL, outros REAL, custo_administrativo REAL, comissao REAL, imposto REAL, lost_reason TEXT, lost_reason_detail TEXT, lost_reason_source TEXT, parsed_from TEXT, paused_until TEXT, paused_at TEXT, paused_reason TEXT, finance_status TEXT, finance_status_other TEXT, pause_banner_cleared_at TEXT, pause_banner_cleared_by TEXT, is_couple INTEGER DEFAULT 0, spouse_name TEXT, spouse_phone TEXT, has_kids INTEGER DEFAULT 0, kids_names TEXT, decision_maker TEXT, default_contact TEXT DEFAULT 'primary', pref_method_primary TEXT, pref_method_spouse TEXT, lang_primary TEXT, lang_spouse TEXT, phone_key TEXT, spouse_phone_key TEXT, email_key TEXT, sources_json TEXT, merged_into_lead_id TEXT, merged_at TEXT, thumbtack_review_link TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))");
  d.raw.exec("CREATE TABLE gm_lead_events (id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, client_id TEXT NOT NULL, action TEXT NOT NULL, field TEXT, old_value TEXT, new_value TEXT, actor TEXT, reason TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))");
  d.raw.exec("CREATE TABLE users (email TEXT, client_id TEXT, role TEXT)");
  d.raw.exec("CREATE TABLE client_logins (username TEXT, client_id TEXT, seller_name TEXT)");
  runSql(d.raw, baseMigration);
  if (opts.migrated !== false) { runSql(d.raw, adMigration); }
  d.raw.prepare("INSERT INTO clients (id, name, language) VALUES ('c1', 'Marlow Pool and Patio', 'en'), ('c2', 'Other Test Roofing', 'pt'), ('test-client-temp-001', 'Marlow Pool and Patio', 'en')").run();
  d.raw.prepare("INSERT INTO client_logins (username, client_id, seller_name) VALUES ('marlow', 'c1', NULL)").run();

  // meta.ads / meta.forms: id -> answer, or { error, status } to refuse it.
  // meta.adDown: the ad address is not reached at all.
  const meta = { calls: [], leads: {}, ads: {}, forms: {}, adDown: false };
  const pushes = [];
  async function fakeFetch(url, init) {
    const u = new URL(url);
    const method = (init && init.method) || "GET";
    const params = method === "POST" ? new URLSearchParams((init && init.body) || "") : u.searchParams;
    const call = { method: method, path: u.pathname, host: u.origin, params: Object.fromEntries(params.entries()) };
    meta.calls.push(call);
    allCalls.push(call);
    const J = (body, status) => new Response(JSON.stringify(body), { status: status || 200, headers: { "Content-Type": "application/json" } });
    const path = u.pathname.replace(/^\/v[0-9.]+/, "");
    if (path === "/oauth/access_token") { return J({ access_token: BIZ_TOKEN, token_type: "bearer" }); }
    if (path === "/me") { return J(params.get("fields") === "id,name,email" ? { id: "777001" } : { client_business_id: "888001", id: "777001" }); }
    if (path === "/me/permissions") { return J({ data: [{ permission: "pages_show_list", status: "granted" }] }); }
    if (path === "/me/accounts") { return J({ data: [{ id: "111", name: "Marlow Page", access_token: PAGE_TOKEN, tasks: ["ADVERTISE"] }] }); }
    if (/^\/111\/subscribed_apps$/.test(path)) { return J({ success: true }); }
    const one = /^\/(\d+)$/.exec(path);
    if (one) {
      const id = one[1];
      if (meta.leads[id]) { return J(meta.leads[id]); }
      if (meta.ads[id] !== undefined) {
        if (meta.adDown) { throw new Error("connect ECONNREFUSED " + url); }
        const a = meta.ads[id];
        if (a.error) { return J({ error: a.error }, a.status || 400); }
        if (params.get("access_token") !== BIZ_TOKEN) { return J({ error: { message: "Invalid OAuth access token.", code: 190 } }, 401); }
        return J(a);
      }
      if (meta.forms[id] !== undefined) {
        const f = meta.forms[id];
        if (f.error) { return J({ error: f.error }, f.status || 400); }
        if (params.get("access_token") !== PAGE_TOKEN) { return J({ error: { message: "Invalid OAuth access token.", code: 190 } }, 401); }
        return J(f);
      }
      return J({ error: { message: "Unsupported get request.", code: 100 } }, 400);
    }
    return J({ error: { message: "unknown path in the fake", code: 1 } }, 500);
  }
  const stubs = {
    authenticate: async () => OWNER,
    fetch: fakeFetch,
    collectPages: collectPages,
    socialConnectedByFrom: socialConnectedByFrom,
    socialIsMissingColumn: socialIsMissingColumn,
    REQUEST_CTX: new WeakMap(),
    gmLeadGeocodeIfNeeded: async () => {},
    gmGetConfig: async () => ({ cycle_months: ["Outubro", "Novembro", "Dezembro"] }),
    pushToUsers: async (env, targets, payload) => { pushes.push({ targets: targets, payload: payload }); }
  };
  const F = build(FNS, VARS, stubs, opts.src);
  const env = Object.assign({ DB: d.DB }, ENV_OK);
  return { d, env, F, meta, pushes };
}

const API = "https://apex-api.farfromtimnah.workers.dev";
function sign(body) { return "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex"); }
function hook(body) {
  const text = JSON.stringify(body);
  return new Request(API + "/api/meta/webhook", { method: "POST", headers: { "Content-Type": "application/json", "X-Hub-Signature-256": sign(text) }, body: text });
}
function event(leadgenId, formId) {
  const v = { leadgen_id: leadgenId, page_id: 111, created_time: 1440120384 };
  if (formId) { v.form_id = formId; }
  return { object: "page", entry: [{ id: "111", time: 1438292065, changes: [{ field: "leadgen", value: v }] }] };
}
// A lead the way Meta answers it. Pass null for a key to leave it out.
function leadAnswer(id, extra) {
  const base = {
    id: String(id), created_time: "2026-12-05T19:42:00+0000", ad_id: "70001", ad_name: "Lead ad name", adset_name: "Lead ad set",
    campaign_id: "99", campaign_name: "Lead campaign", form_id: "80001", platform: "fb", is_organic: false,
    field_data: [{ name: "full_name", values: ["Dana Marlow"] }, { name: "phone_number", values: ["+14075550142"] }, { name: "email", values: ["dana@example.com"] },
      { name: "what_kind_of_patio?", values: ["Pavers"] }]
  };
  const out = Object.assign(base, extra || {});
  Object.keys(out).forEach((k) => { if (out[k] === null) { delete out[k]; } });
  return out;
}
const AD_ANSWER = { id: "70001", name: "Free patio design visit", adset: { name: "Homeowners near Tampa", id: "5" }, campaign: { name: "Marlow Spring Pool Openings", objective: "OUTCOME_LEADS", id: "6" } };
const FORM_ANSWER = { id: "80001", name: "Pool and patio quote form" };

async function connectAndSave(w) {
  const started = await read(await w.F.handlePostGmMetaConnect("c1", new Request(API + "/x", { method: "POST", body: "{}" }), w.env));
  const state = new URL(JSON.parse(started.text).url).searchParams.get("state");
  await read(await w.F.handleGetMetaCallback(new Request(API + "/api/meta/callback?code=" + CODE + "&state=" + state), w.env));
  await w.F.handlePostGmMetaPages("c1", new Request(API + "/x", { method: "POST", body: JSON.stringify({ page_ids: ["111"] }) }), w.env);
  w.meta.calls.length = 0;
}
async function send(w, leadgenId, formId) {
  const before = logged.length;
  const r = await read(await w.F.handlePostMetaWebhook(hook(event(leadgenId, formId)), w.env));
  return { status: r.status, newLogs: logged.slice(before) };
}
const adCalls = (w) => w.meta.calls.filter((c) => c.path === "/v25.0/70001");
const formCalls = (w) => w.meta.calls.filter((c) => c.path === "/v25.0/80001");
const leadRow = (w, leadgenId) => w.d.q("SELECT * FROM gm_leads WHERE meta_leadgen_id = ?", String(leadgenId))[0];
const eventRow = (w, leadgenId) => w.d.q("SELECT * FROM gm_meta_events WHERE leadgen_id = ?", String(leadgenId))[0];
async function freshWorld(opts) { const w = world(opts); await connectAndSave(w); return w; }
function track(w) { allSql.push(w.d.log); }

const worlds = [];

// -- T1 happy path, T10 a second copy of the same event
await section("T1", async () => {
  const w = await freshWorld(); worlds.push(w); track(w);
  w.meta.leads["5001"] = leadAnswer(5001);
  w.meta.ads["70001"] = AD_ANSWER;
  w.meta.forms["80001"] = FORM_ANSWER;
  const r = await send(w, 5001, 80001);
  const L = leadRow(w, 5001);
  ok(r.status === 200 && !!L, "T1: the lead exists");
  ok(L.meta_ad_id === "70001" && L.meta_ad_name === "Free patio design visit" && L.meta_adset_name === "Homeowners near Tampa" && L.meta_campaign_name === "Marlow Spring Pool Openings", "T1: the row holds the ad id and the names from the AD read (not the names on the lead)");
  ok(L.meta_campaign_objective === "OUTCOME_LEADS" && L.meta_form_name === "Pool and patio quote form", "T1: the row holds the objective and the form name");
  ok(L.meta_lead_created_at === "2026-12-05T19:42:00.000Z", "T1: the lead's created instant is saved in UTC (" + L.meta_lead_created_at + ")");
  ok(L.meta_platform === "fb" && L.meta_form_id === "80001" && L.meta_leadgen_id === "5001", "T1: the old columns are still saved");
  ok(eventRow(w, 5001).status === "created", "T1: the event is marked created");
  const ad = adCalls(w), form = formCalls(w);
  ok(ad.length === 1 && ad[0].method === "GET" && ad[0].params.access_token === BIZ_TOKEN && ad[0].params.fields === "name,adset{name},campaign{name,objective}" && ad[0].host === "https://graph.facebook.com", "T1: the ad read is one GET with the BUSINESS token and the ad field list");
  ok(form.length === 1 && form[0].method === "GET" && form[0].params.access_token === PAGE_TOKEN && form[0].params.fields === "name", "T1: the form read is one GET with the PAGE token and field name");
  ok(w.pushes.length === 1 && w.pushes[0].payload.title === "New Facebook lead: Dana Marlow", "T1: the owner's push was sent once");
  ok(r.newLogs.length === 0, "T1: nothing was logged on the happy path");
  // T10
  const again = await send(w, 5001, 80001);
  ok(again.status === 200 && adCalls(w).length === 1 && formCalls(w).length === 1 && w.pushes.length === 1 && w.d.q("SELECT COUNT(*) AS c FROM gm_leads")[0].c === 1, "T10: a second copy of the same event makes no second ad read and no second form read");
});

// -- T2 no ad information
await section("T2", async () => {
  const w = await freshWorld(); worlds.push(w); track(w);
  w.meta.leads["5002"] = leadAnswer(5002, { ad_id: null, ad_name: null, adset_name: null, campaign_name: null, form_id: null });
  w.meta.leads["5003"] = leadAnswer(5003, { ad_id: null, ad_name: null, adset_name: null, campaign_name: null, form_id: null, is_organic: true });
  w.meta.leads["5004"] = leadAnswer(5004, { is_organic: true });
  w.meta.ads["70001"] = AD_ANSWER;
  w.meta.forms["80001"] = FORM_ANSWER;
  const r2 = await send(w, 5002), r3 = await send(w, 5003), r4 = await send(w, 5004, 80001);
  ok(r2.status === 200 && r3.status === 200 && r4.status === 200, "T2: all three events answered 200");
  ok(w.meta.calls.filter((c) => /^\/v25\.0\/(70001)$/.test(c.path)).length === 0, "T2: no call to any ad path (no ad id, organic, and organic with an ad id)");
  [5002, 5003].forEach((id) => {
    const L = leadRow(w, id);
    ok(!!L && L.meta_ad_id === null && L.meta_adset_name === null && L.meta_campaign_objective === null && L.meta_form_name === null && L.meta_campaign_name === null && L.meta_ad_name === null, "T2: lead " + id + ": the columns that describe the ad are NULL");
    ok(eventRow(w, id).status === "created", "T2: lead " + id + ": the event is created");
  });
  ok(!!leadRow(w, 5004) && eventRow(w, 5004).status === "created" && leadRow(w, 5004).meta_adset_name === "Lead ad set" && leadRow(w, 5004).meta_campaign_objective === null, "T2: an organic lead with an ad id still makes no ad read, and keeps the names it came with");
  ok(r2.newLogs.length === 0 && r3.newLogs.length === 0, "T2: nothing was logged");
  const html = page({}).gmMetaLeadHtml(leadRow(w, 5002));
  ok(html.indexOf("[Campaign:") === -1 && html.indexOf("[Ad set:") === -1 && html.indexOf("[Ad:") === -1 && html.indexOf("[Lead form:") === -1 && !/: \]/.test(html) && !/: (null|undefined)\]/.test(html), "T2: the card draws no Campaign, Ad set, Ad or form row and no empty label");
});

// -- T3 a Meta error on the ad
await section("T3", async () => {
  const cases = [
    ["403", { error: { message: "(#200) Requires ads_read permission", code: 200 }, status: 403 }, false, "meta_ad_read_failed 403"],
    ["500", { error: { message: "Server trouble", code: 2 }, status: 500 }, false, "meta_ad_read_failed 500"],
    ["not reached", AD_ANSWER, true, "meta_ad_read_failed 0"]
  ];
  for (const c of cases) {
    const w = await freshWorld(); worlds.push(w); track(w);
    w.meta.leads["5101"] = leadAnswer(5101);
    w.meta.ads["70001"] = c[1]; w.meta.adDown = c[2];
    w.meta.forms["80001"] = FORM_ANSWER;
    const r = await send(w, 5101, 80001);
    const L = leadRow(w, 5101);
    const conn = w.d.q("SELECT needs_reconnect FROM gm_meta_connections WHERE client_id = 'c1'")[0];
    ok(r.status === 200 && !!L && eventRow(w, 5101).status === "created" && w.pushes.length === 1, "T3 (" + c[0] + "): the lead exists, the event is created, the push went out");
    ok(L.meta_campaign_name === "Lead campaign" && L.meta_ad_name === "Lead ad name" && L.meta_adset_name === "Lead ad set" && L.meta_campaign_objective === null, "T3 (" + c[0] + "): the names fall back to the ones on the lead");
    ok(conn.needs_reconnect === 0, "T3 (" + c[0] + "): needs_reconnect is still 0");
    ok(r.newLogs.length === 1 && r.newLogs[0] === c[3], "T3 (" + c[0] + "): the only log line is exactly \"" + c[3] + "\" (got " + JSON.stringify(r.newLogs) + ")");
  }
});

// -- T4 a Meta error on the form
await section("T4", async () => {
  const w = await freshWorld(); worlds.push(w); track(w);
  w.meta.leads["5201"] = leadAnswer(5201);
  w.meta.ads["70001"] = AD_ANSWER;
  w.meta.forms["80001"] = { error: { message: "Unsupported get request", code: 100 }, status: 400 };
  const r = await send(w, 5201, 80001);
  const L = leadRow(w, 5201);
  ok(!!L && L.meta_form_name === null && L.meta_ad_name === "Free patio design visit" && L.meta_campaign_objective === "OUTCOME_LEADS" && L.meta_lead_created_at === "2026-12-05T19:42:00.000Z", "T4: meta_form_name is NULL and everything from the ad read is saved");
  ok(eventRow(w, 5201).status === "created" && w.pushes.length === 1, "T4: the event is created and the push went out");
  ok(r.newLogs.length === 1 && r.newLogs[0] === "meta_form_read_failed 400", "T4: the log line is exactly \"meta_form_read_failed 400\" (got " + JSON.stringify(r.newLogs) + ")");
});

// -- T5 migration not applied
await section("T5", async () => {
  const w = await freshWorld({ migrated: false }); worlds.push(w); track(w);
  w.meta.leads["5301"] = leadAnswer(5301);
  w.meta.ads["70001"] = AD_ANSWER;
  w.meta.forms["80001"] = FORM_ANSWER;
  const r = await send(w, 5301, 80001);
  const L = leadRow(w, 5301);
  ok(r.status === 200 && !!L && eventRow(w, 5301).status === "created", "T5: the lead exists and the event is created with the new columns missing");
  ok(L.meta_platform === "fb" && L.meta_campaign_name === "Lead campaign" && L.meta_ad_name === "Lead ad name" && L.meta_form_id === "80001" && L.meta_leadgen_id === "5301" && !!L.meta_answers_json, "T5: the six old columns are saved");
  ok(r.newLogs.indexOf("meta_ad_save_failed") !== -1 && r.newLogs.length === 1, "T5: the log holds meta_ad_save_failed (got " + JSON.stringify(r.newLogs) + ")");
  ok(w.pushes.length === 1, "T5: the push went out");
});

// -- T6 no write to Meta
await section("T6", async () => {
  ok(allCalls.length > 5 && allCalls.every((c) => c.method === "GET" || /subscribed_apps|oauth|\/me/.test(c.path)), "T6: every call made while processing leads has method GET (" + allCalls.length + " calls seen incl. the connect set up)");
  ok(allCalls.filter((c) => /^\/v25\.0\/(70001|80001)$/.test(c.path)).every((c) => c.method === "GET"), "T6: every ad read and form read is GET");
  const src = fnSrc("metaLeadAdRead", workerSrc) + "\n" + fnSrc("metaLeadAdSave", workerSrc);
  ok(!/\b(POST|PUT|PATCH|DELETE)\b/.test(src), "T6: the words POST, PUT, PATCH and DELETE do not appear in the two new functions");
  const graphCalls = src.match(/metaGraph\(\s*[^,)]*/g) || [];
  ok(graphCalls.length === 2 && graphCalls.every((g) => /metaGraph\(\s*"GET"$/.test(g)), "T6: metaGraph is called twice and only with the literal \"GET\"");
  ok(!/facebook\.com|v\d+\.\d+/.test(src), "T6: no Meta host and no version string in the two new functions");
});

// -- T8 D1 statements
await section("T8", async () => {
  const off = workerSrc.replace("await metaLeadAdRead(", "(function () { throw new Error(\"off\"); })(");
  ok(off !== workerSrc, "T8: the new step can be switched off by the test");
  const run = async (src) => {
    const w = await freshWorld({ src: src }); worlds.push(w);
    w.meta.leads["5801"] = leadAnswer(5801);
    w.meta.ads["70001"] = AD_ANSWER; w.meta.forms["80001"] = FORM_ANSWER;
    const from = w.d.log.length;
    await send(w, 5801, 80001);
    return w.d.log.slice(from);
  };
  const withStep = await run(undefined), without = await run(off);
  const added = withStep.slice();
  without.forEach((s) => { const i = added.indexOf(s); if (i !== -1) { added.splice(i, 1); } });
  ok(added.length <= 2 && added.length === withStep.length - without.length, "T8: the new step adds at most 2 statements (it added " + added.length + ")");
  const sel = added.filter((s) => /^\s*SELECT/i.test(s)), upd = added.filter((s) => /^\s*UPDATE/i.test(s));
  ok(sel.length === 1 && /client_id = \?/.test(sel[0]) && /LIMIT 1/.test(sel[0]) && /gm_meta_connections/.test(sel[0]), "T8: the new SELECT contains \"client_id = ?\" and \"LIMIT 1\"");
  ok(upd.length === 1 && /WHERE id = \? AND client_id = \?/.test(upd[0]) && /gm_leads/.test(upd[0]), "T8: the new UPDATE contains \"WHERE id = ? AND client_id = ?\"");
  ok(!/\bCREATE TABLE\b|\bINSERT\b|\bDELETE\b/i.test(added.join(" ")), "T8: no new table and no insert or delete");
});

// -- T9 the card
function page(opts) {
  const src = "function isEn() { return opts.en !== false; }\nfunction gmT(pt, en) { return isEn() ? en : pt; }\n" +
    "var GM_META_Q_PT = { state: \"Estado\", zip_code: \"CEP\", post_code: \"CEP\", country: \"Pa\\u00eds\" };\n" +
    "function escHtml(s) { return String(s === null || s === undefined ? \"\" : s).replace(/&/g, \"&amp;\").replace(/</g, \"&lt;\").replace(/>/g, \"&gt;\").replace(/\"/g, \"&quot;\"); }\n" +
    "function gmSheetRowHtml(icon, label, value) { return \"[\" + label + \": \" + value + \"]\"; }\nfunction gmSheetSection(title, rows) { return \"{\" + title + \"}\" + rows; }\n" +
    [fnSrc("gmMetaQuestion", gmSrc), fnSrc("gmMetaWhen", gmSrc), fnSrc("gmMetaLeadHtml", gmSrc)].join("\n") + "\nreturn { gmMetaLeadHtml, gmMetaWhen };";
  return new Function("opts", src)(opts);
}
await section("T9", async () => {
  const full = { meta_leadgen_id: "5001", meta_platform: "fb", meta_campaign_name: "Marlow Spring Pool Openings", meta_adset_name: "Homeowners near Tampa", meta_ad_name: "Free patio design visit",
    meta_form_name: "Pool and patio quote form", meta_lead_created_at: "2026-12-05T19:42:00.000Z", meta_campaign_objective: "OUTCOME_LEADS", meta_ad_id: "70001",
    meta_answers_json: JSON.stringify([{ q: "what_kind_of_patio?", a: "Pavers" }]) };
  const en = page({}).gmMetaLeadHtml(full);
  const labelsEn = ["Platform", "Campaign", "Ad set", "Ad", "Lead form", "Lead received"];
  const valuesEn = ["Facebook", "Marlow Spring Pool Openings", "Homeowners near Tampa", "Free patio design visit", "Pool and patio quote form", "12/05/2026 1:42 PM"];
  const at = labelsEn.map((l, i) => en.indexOf("[" + l + ": " + valuesEn[i] + "]"));
  ok(en.indexOf("{Where this customer came from}") === 0 && at.every((p, i) => p > 0 && (i === 0 || p > at[i - 1])), "T9: English: all six rows with the exact labels, in the fixed order");
  ok(en.indexOf("{From the Facebook form}") > at[5] && en.indexOf("[What kind of patio?: Pavers]") > en.indexOf("{From the Facebook form}"), "T9: English: the answers section comes second");
  ok(en.indexOf("OUTCOME_LEADS") === -1 && en.indexOf("70001") === -1, "T9: the objective and the ad id are saved but not shown");
  const pt = page({ en: false }).gmMetaLeadHtml(full);
  const labelsPt = ["Plataforma", "Campanha", "Conjunto de anúncios", "Anúncio", "Formulário", "Lead recebido em"];
  const atPt = labelsPt.map((l, i) => pt.indexOf("[" + l + ": " + valuesEn[i] + "]"));
  ok(pt.indexOf("{De onde veio este contato}") === 0 && atPt.every((p, i) => p > 0 && (i === 0 || p > atPt[i - 1])), "T9: Portuguese: all six rows with the exact labels, in the fixed order");
  ok(pt.indexOf("{Do formulário do Facebook}") > atPt[5], "T9: Portuguese: the answers section title is unchanged");
  const keys = ["meta_platform", "meta_campaign_name", "meta_adset_name", "meta_ad_name", "meta_form_name", "meta_lead_created_at"];
  keys.forEach((k, i) => {
    const h = page({}).gmMetaLeadHtml(Object.assign({}, full, { [k]: null }));
    ok(h.indexOf("[" + labelsEn[i] + ": ") === -1 && labelsEn.every((l, j) => j === i || h.indexOf("[" + l + ": ") !== -1) && !/: \]/.test(h), "T9: without " + k + " only the \"" + labelsEn[i] + "\" row is absent, and no empty label");
  });
  const bare = { meta_leadgen_id: "5001", meta_answers_json: full.meta_answers_json };
  const hb = page({}).gmMetaLeadHtml(bare);
  ok(hb.indexOf("Where this customer came from") === -1 && hb.indexOf("{From the Facebook form}") === 0, "T9: no values at all: section one is absent and the answers section is still there");
  ok(page({}).gmMetaLeadHtml({ meta_leadgen_id: "5001" }) === "" && page({}).gmMetaLeadHtml({ meta_leadgen_id: null, meta_campaign_name: "x" }) === "", "T9: nothing at all gives an empty string; a lead with no lead id gives an empty string");
  ok(page({}).gmMetaLeadHtml(Object.assign({}, full, { meta_platform: "tiktok" })).indexOf("[Platform:") === -1, "T9: a platform that is not fb or ig draws no row");
  ok(page({}).gmMetaLeadHtml(Object.assign({}, full, { meta_platform: "ig" })).indexOf("[Platform: Instagram]") !== -1, "T9: Instagram reads Instagram");
  const xss = page({}).gmMetaLeadHtml(Object.assign({}, full, { meta_campaign_name: "<script>alert(1)</script>" }));
  ok(xss.indexOf("<script>") === -1 && xss.indexOf("&lt;script&gt;") !== -1, "T9: a campaign name holding <script> comes out escaped");
  ok(page({}).gmMetaWhen("2026-12-05T19:42:00.000Z") === "12/05/2026 1:42 PM", "T9: 2026-12-05T19:42:00.000Z reads 12/05/2026 1:42 PM (Chicago)");
  ok(page({}).gmMetaWhen("2026-07-04T05:05:00.000Z") === "07/04/2026 12:05 AM" && page({}).gmMetaWhen("2026-07-04T17:00:00.000Z") === "07/04/2026 12:00 PM", "T9: midnight reads 12:05 AM and noon reads 12:00 PM");
  const bad = page({}).gmMetaLeadHtml(Object.assign({}, full, { meta_lead_created_at: "not a date" }));
  ok(bad.indexOf("[Lead received:") === -1 && !/NaN|Invalid/.test(bad), "T9: a bad date draws no row");
  const code = fnSrc("gmMetaLeadHtml", gmSrc) + fnSrc("gmMetaWhen", gmSrc);
  ok(en.indexOf("Form ID") === -1 && pt.indexOf("ID do formul") === -1 && code.indexOf("Form ID") === -1 && code.indexOf("ID do formul") === -1, "T9: the text \"Form ID\" and \"ID do formul\" no longer appear");
  ok(!/\b(cost|costs|custo|custos)\b/i.test(code), "T9: the words cost and custo appear nowhere in the new strings");
  ok(!/[^\x00-\x7F]/.test(code), "T9: the new page code is plain ASCII");
  ok(gmSrc === readFileSync(new URL("ios/App/App/public/gm.js", root), "utf8"), "T9: ios/App/App/public/gm.js equals gm.js");
});

// -- T11 the sample file for the screen recording
await section("T11", async () => {
  const text = readFileSync(fixtureUrl, "utf8");
  const code = text.replace(/^\s*--[^\n]*$/gm, "").trim();
  ok(!/\b(INSERT|DELETE|DROP|CREATE)\b/i.test(text), "T11: the sample holds no INSERT and no DELETE");
  const ids = (text.match(/(test-client-[a-z0-9-]+|client_id\s*=\s*'[^']*')/g) || []).map((s) => s.replace(/client_id\s*=\s*/, "").replace(/'/g, ""));
  ok(ids.length >= 2 && ids.every((s) => s === "test-client-temp-001") && !/'c1'|'c2'/.test(text), "T11: it names only test-client-temp-001");
  ok(code.split(";").filter((s) => s.trim()).length === 1 && /^UPDATE gm_leads SET/.test(code) && /^\s*--.*UPDATE gm_leads SET[^\n]*NULL/m.test(text) && /TEST ONLY/.test(text) && /NOT A MIGRATION/.test(text) && /Marlow Pool and Patio/.test(text), "T11: one live UPDATE, the undo is a comment, and the header says TEST ONLY, NOT A MIGRATION");
  ok(/STRIPE_SANDBOX_CLIENT_ID = "test-client-temp-001"/.test(workerSrc), "T11: test-client-temp-001 is the Worker's STRIPE_SANDBOX_CLIENT_ID");
  const w = await freshWorld(); worlds.push(w);
  const mine = await w.F.gmInsertLead(w.env, "test-client-temp-001", { cliente: "Sample Person", telefone: null, email: null, address: null, city: null, origem: "Tráfego pago", estagio: "novo_lead", data_lead: "2026-12-05T12:00", mes_lead: null }, "Test");
  const other = await w.F.gmInsertLead(w.env, "c1", { cliente: "Other Person", telefone: null, email: null, address: null, city: null, origem: "Tráfego pago", estagio: "novo_lead", data_lead: "2026-12-05T12:00", mes_lead: null }, "Test");
  const stmt = code.replace(/LEAD_ID_HERE/g, other);
  const wrong = w.d.raw.prepare(stmt).run();
  ok(Number(wrong.changes) === 0 && w.d.q("SELECT meta_leadgen_id FROM gm_leads WHERE id = ?", other)[0].meta_leadgen_id === null, "T11: run against a lead of another client it changes zero rows");
  const right = w.d.raw.prepare(code.replace(/LEAD_ID_HERE/g, mine)).run();
  ok(Number(right.changes) === 1, "T11: run against the test client's lead it changes exactly one row");
  const html = page({}).gmMetaLeadHtml(w.d.q("SELECT * FROM gm_leads WHERE id = ?", mine)[0]);
  ok(["Facebook", "Marlow Spring Pool Openings", "Homeowners near Tampa", "Free patio design visit", "Pool and patio quote form"].every((s) => html.indexOf(s) !== -1), "T11: the card for that row shows Facebook, the campaign, the ad set, the ad and the form");
  const undo = text.split("\n").filter((l) => /^\s*--\s*UPDATE gm_leads SET/.test(l))[0].replace(/^\s*--\s*/, "").replace(/LEAD_ID_HERE/g, mine);
  w.d.raw.prepare(undo).run();
  const after = w.d.q("SELECT meta_leadgen_id, meta_platform, meta_campaign_name, meta_adset_name, meta_ad_name, meta_form_name, meta_campaign_objective, meta_ad_id, meta_lead_created_at FROM gm_leads WHERE id = ?", mine)[0];
  ok(Object.values(after).every((v) => v === null), "T11: the undo line puts all nine columns back to NULL");
});

// -- T7 no token anywhere
await section("T7", async () => {
  const dump = JSON.stringify(worlds.map((w) => w.d.q("SELECT * FROM gm_leads")));
  ok(HIDDEN.filter((s) => seen.some((t) => t.indexOf(s) !== -1)).length === 0, "T7: no token in any of the " + seen.length + " answers");
  ok(HIDDEN.filter((s) => logged.some((t) => t.indexOf(s) !== -1)).length === 0, "T7: no token in any of the " + logged.length + " log lines");
  ok(HIDDEN.filter((s) => dump.indexOf(s) !== -1).length === 0, "T7: no token in any gm_leads column");
});

console.error = realErr;
console.log(fail ? "\n" + fail + " FAILED" : "\nall passed");
process.exit(fail ? 1 : 0);
