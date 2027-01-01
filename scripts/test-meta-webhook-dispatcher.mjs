// The Lead Sync Page callback /api/meta/webhook as a DISPATCHER (handleMetaWebhookRoute in worker/index.js).
// The REAL Worker functions (cut out of worker/index.js, like test-meta-lead-ads.mjs does) and the REAL social inbox intake
// (worker/social-inbox.mjs) run on ONE in-memory SQLite that holds the lead ads tables AND every social table, as production does.
// A fake Meta, no network, no real token.   node scripts/test-meta-webhook-dispatcher.mjs
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { makeDb, build } from "./fixtures/d1-shim.mjs";
import { inboxIngest, inboxWebhookPost, inboxDeletionPost, inboxReady, eraseSocialForUser, inboxDeletionFor } from "../worker/social-inbox.mjs";
import { clientMetaApp } from "../worker/social-meta.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
const same = (a, b, m) => { const x = JSON.stringify(a), y = JSON.stringify(b); ok(x === y, m + (x === y ? "" : "\n        expected " + y + "\n        got      " + x)); };
const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const indexSrc = read("worker/index.js");

const FNS = ["jsonOk", "jsonErr", "jsonErr2", "gmActorReplacer", "tokenEncKey", "tokenIsSealed", "tokenSeal", "tokenOpen", "bytesToB64", "b64ToBytes", "gmStr", "gmEstNewToken",
  "metaSettings", "metaTablesReady", "metaNotAvailable", "metaPlain", "metaHex", "metaHmac", "metaSafeEqual", "metaB64urlToBytes", "metaScrub", "metaFetch", "metaGraph", "metaErrTransient",
  "metaSubscribePage", "metaKeepApp", "metaOwnFields", "metaRemoveConnection", "metaAfter", "handleGetMetaWebhook", "metaLeadgenChanges", "metaStoreEvents", "handlePostMetaWebhook", "handleMetaWebhookRoute",
  "metaProcessMany", "metaRetryStored", "metaFlagReconnect", "metaProcessEvent", "metaLeadAdRead", "metaLeadAdSave", "metaParseSignedRequest", "metaClearRawCopies", "handlePostMetaDataDeletion",
  "handleMetaDeletionRoute", "metaFmtDateEastern", "handleGetMetaDeletionStatus"];
const VARS = ["DEFAULT_ORIGIN", "CORS_HEADERS", "GM_ACTOR_KEY_RE", "GM_HIDDEN_ACTORS", "TOKEN_SEAL_PREFIX", "APEX_TIMEZONE", "META", "META_LEAD_ORIGEM", "META_ACTOR", "META_NA_PT", "META_NA_EN", "META_TRANSIENT_CODES"];

const LEAD_SECRET = "lead-sync-secret-AAAA-1111", LEAD_VERIFY = "lead-verify-1";
const CLIENT_SECRET = "client-app-secret-BBBB-2222", CLIENT_ID = "2636167286809999";
const BUSINESS = "test-client-temp-001";
const CLIENT_PAGE = "3333333333333333", CLIENT_IG = "17841400000000033", LEAD_ONLY_PAGE = "111", APEX_PAGE = "2222222222222222";
const SOCIAL_MIGRATIONS = ["social_stats", "social_meta_layer", "social_stats_3", "social_notes", "social_youtube", "social_inbox", "social_inbox_handoff", "social_collab", "social_inbox_comments_mentions", "2027-01-01_social_inbox_ids_per_business", "social_inbox_redesign", "social_client_connect", "social_client_youtube", "social_scheduler", "social_scheduler_post_window", "social_youtube_posting", "social_scheduler_rhythm", "social_post_file_names_and_cover"];
const ENV_BASE = { META_APP_ID: "2636167286809966", META_APP_SECRET: LEAD_SECRET, META_LOGIN_CONFIG_ID: "cfg-1", META_WEBHOOK_VERIFY_TOKEN: LEAD_VERIFY, TOKEN_ENC_KEY: Buffer.alloc(32, 7).toString("base64"), SOCIAL_META_APP_SECRET: "admin-social-secret-CCCC-3333", SOCIAL_META_WEBHOOK_VERIFY_TOKEN: "admin-verify" };

const fetchCalls = [];
function world(extraEnv) {
    const d = makeDb();
    d.raw.exec("CREATE TABLE gm_leads (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, cliente TEXT NOT NULL)");
    read("migrations/meta_lead_ads.sql").replace(/^\s*--[^\n]*$/gm, "").split(";").forEach((s) => { if (s.trim()) { d.raw.exec(s); } });
    for (const m of SOCIAL_MIGRATIONS) { d.raw.exec(read("migrations/" + m + ".sql")); }
    // the client business's own Page and Instagram account, connected through the client Connect screen
    const ins = d.raw.prepare("INSERT INTO social_connection (id, business_id, network, account_key, language, name, handle, account_id, sealed_token, scopes, state, page_id, token_kind, webhook_subscribed, connected_by, connected_at) VALUES (?, ?, ?, 'main', 'en', ?, ?, ?, 'sealed:CLIENT-PAGE-TOKEN-FAKE', '[]', 'connected', ?, 'page', 1, 'client:tester', '2026-12-29T15:00:00.000Z')");
    ins.run(BUSINESS + "-facebook", BUSINESS, "facebook", "Client Page", null, CLIENT_PAGE, CLIENT_PAGE);
    ins.run(BUSINESS + "-instagram", BUSINESS, "instagram", "clienttest", "clienttest", CLIENT_IG, CLIENT_PAGE);
    d.raw.exec("UPDATE social_connection SET account_id = '" + APEX_PAGE + "' WHERE id = 'apex-facebook-en'");
    const stubs = {
        authenticate: async () => null, REQUEST_CTX: new WeakMap(),
        fetch: async (u) => { fetchCalls.push(String(u)); return new Response(JSON.stringify({ error: { code: 100, message: "the fake Meta answers nothing" } }), { status: 400, headers: { "Content-Type": "application/json" } }); },
        gmLeadGeocodeIfNeeded: async () => {}, gmGetConfig: async () => ({}), pushToUsers: async () => {},
        inboxIngest, clientMetaApp, socialInboxReady: inboxReady, socialEraseForUser: eraseSocialForUser, socialDeletionFor: inboxDeletionFor,
        socialInboxDeps: () => ({ fetch: async (u) => { fetchCalls.push(String(u)); return new Response(JSON.stringify({ error: { code: 100 } }), { status: 400, headers: { "Content-Type": "application/json" } }); }, open: async (e, s) => String(s).replace(/^sealed:/, ""), now: () => Date.parse("2026-12-29T15:00:00Z"), notify: async () => {}, push: async () => ({ sent: 0 }) })
    };
    const F = build(FNS, VARS, stubs);
    const env = Object.assign({ DB: d.DB }, ENV_BASE, extraEnv || {});
    return { d, env, F, stubs };
}
const API = "https://apex-api.farfromtimnah.workers.dev";
const sign = (text, secret) => "sha256=" + createHmac("sha256", secret).update(text).digest("hex");
const hook = (body, o) => {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    const headers = { "Content-Type": "application/json" };
    if (!o || o.header !== null) { headers["X-Hub-Signature-256"] = (o && o.header) || sign(text, (o && o.secret) || LEAD_SECRET); }
    return new Request(API + "/api/meta/webhook", { method: "POST", headers, body: text });
};
const lead = (id, page) => ({ object: "page", entry: [{ id: page, time: 1, changes: [{ field: "leadgen", value: { leadgen_id: id, page_id: page, form_id: 12312312312, ad_id: 66, created_time: 1440120384 } }] }] });
const dm = (page, from, mid, text) => ({ object: "page", entry: [{ id: page, time: 1, messaging: [{ sender: { id: from }, recipient: { id: page }, timestamp: Date.parse("2026-12-29T14:59:00Z"), message: { mid, text } }] }] });
const igComment = (ig, id, text) => ({ object: "instagram", entry: [{ id: ig, time: 1, changes: [{ field: "comments", value: { id, media: { id: "18000000000000001" }, from: { id: "5001", username: "someone" }, text } }] }] });
const answer = async (res) => ({ status: res.status, text: await res.text() });
const n = (w, sql) => w.d.q(sql)[0].c;

// ============ both secrets the SAME value or different: the route reads the client names only ==========================
const CLIENT_DIFF = { SOCIAL_CLIENT_META_APP_ID: CLIENT_ID, SOCIAL_CLIENT_META_APP_SECRET: CLIENT_SECRET };
const CLIENT_SAME = { SOCIAL_CLIENT_META_APP_ID: "2636167286809966", SOCIAL_CLIENT_META_APP_SECRET: LEAD_SECRET };

// ---- no client app set: the route IS the lead handler (answers compared one by one) -------------------------------------
{
    const w = world();
    const cases = [
        ["a lead event signed by Lead Sync", lead("5001", LEAD_ONLY_PAGE), {}],
        ["the same lead event again", lead("5001", LEAD_ONLY_PAGE), {}],
        ["a wrong signature", lead("5002", LEAD_ONLY_PAGE), { secret: "wrong" }],
        ["no signature header", lead("5003", LEAD_ONLY_PAGE), { header: null }],
        ["the client app's would-be secret", lead("5004", LEAD_ONLY_PAGE), { secret: CLIENT_SECRET }],
        ["a message event signed by Lead Sync", dm(CLIENT_PAGE, "7001", "m_a", "hello"), {}],
        ["not JSON", "not json", {}],
        ["an Instagram comment", igComment(CLIENT_IG, "17900000000000001", "nice"), {}]
    ];
    for (const [label, body, o] of cases) {
        const viaRoute = await answer(await w.F.handleMetaWebhookRoute(hook(body, o), w.env));
        const direct = await answer(await w.F.handlePostMetaWebhook(hook(body, o), w.env));
        same(viaRoute, direct, "no client app set, " + label + ": the route answers exactly as the lead handler does (" + direct.status + ")");
    }
    ok(n(w, "SELECT COUNT(*) c FROM gm_meta_events") === 1, "no client app set: only the one good lead event was stored (as before)");
    ok(n(w, "SELECT COUNT(*) c FROM social_inbox_event") === 0, "no client app set: a message signed by Lead Sync reaches NO social table (behavior unchanged)");
    for (const [label, env] of [["only the id", { SOCIAL_CLIENT_META_APP_ID: CLIENT_ID }], ["only the secret", { SOCIAL_CLIENT_META_APP_SECRET: CLIENT_SECRET }], ["an id that is not digits", { SOCIAL_CLIENT_META_APP_ID: "x1", SOCIAL_CLIENT_META_APP_SECRET: CLIENT_SECRET }]]) {
        const p = world(env);
        const a = await answer(await p.F.handleMetaWebhookRoute(hook(dm(CLIENT_PAGE, "7001", "m_p", "hi"), { secret: CLIENT_SECRET }), p.env));
        ok(a.status === 401 && n(p, "SELECT COUNT(*) c FROM social_inbox_event") === 0, "a half set client app (" + label + ") does not switch the dispatcher on");
    }
}

// ---- the client app set, a DIFFERENT app (the test app while filming) -------------------------------------------------------
{
    const w = world(CLIENT_DIFF);
    const lr = await answer(await w.F.handleMetaWebhookRoute(hook(lead("6001", LEAD_ONLY_PAGE)), w.env));
    ok(lr.status === 200 && lr.text === "EVENT_RECEIVED" && n(w, "SELECT COUNT(*) c FROM gm_meta_events WHERE leadgen_id = '6001'") === 1, "a lead event signed by Lead Sync reaches the lead code and is stored");
    ok(n(w, "SELECT COUNT(*) c FROM social_inbox_event") === 0, "that lead event left no social row");

    const sr = await answer(await w.F.handleMetaWebhookRoute(hook(dm(CLIENT_PAGE, "7001", "m_client_1", "hello from a customer"), { secret: CLIENT_SECRET }), w.env));
    const ev = w.d.q("SELECT business_id, connection_id, mid, object FROM social_inbox_event");
    ok(sr.status === 200 && sr.text === "EVENT_RECEIVED", "a message event signed by the client app is answered 200 EVENT_RECEIVED");
    same(ev, [{ business_id: BUSINESS, connection_id: BUSINESS + "-facebook", mid: "m_client_1", object: "page" }], "it lands in the inbox of the CLIENT business, on its own connection");
    ok(n(w, "SELECT COUNT(*) c FROM social_inbox_conversation WHERE business_id = '" + BUSINESS + "'") === 1, "and the conversation is created for that client business");
    ok(n(w, "SELECT COUNT(*) c FROM gm_meta_events") === 1, "a message event never reached the lead tables");

    const ic = await answer(await w.F.handleMetaWebhookRoute(hook(igComment(CLIENT_IG, "17900000000000002", "great post"), { secret: CLIENT_SECRET }), w.env));
    ok(ic.status === 200 && n(w, "SELECT COUNT(*) c FROM social_inbox_event WHERE business_id = '" + BUSINESS + "' AND mid = 'c:17900000000000002'") === 1, "an Instagram comment event (object instagram) reaches the client business too");

    const lc = await answer(await w.F.handleMetaWebhookRoute(hook(lead("6002", LEAD_ONLY_PAGE), { secret: CLIENT_SECRET }), w.env));
    ok(lc.status === 200 && n(w, "SELECT COUNT(*) c FROM gm_meta_events WHERE leadgen_id = '6002'") === 0, "a lead event signed by the CLIENT app is answered 200 and ignored: only Lead Sync's signature reaches the lead code");
    const ml = await answer(await w.F.handleMetaWebhookRoute(hook(dm(CLIENT_PAGE, "7002", "m_client_2", "signed by the wrong app")), w.env));
    ok(ml.status === 200 && n(w, "SELECT COUNT(*) c FROM social_inbox_event WHERE mid = 'm_client_2'") === 0, "a message event signed by Lead Sync (not the client app) is answered 200 and ignored");

    const apex = await answer(await w.F.handleMetaWebhookRoute(hook(dm(APEX_PAGE, "7003", "m_apex_1", "to Apex's own Page"), { secret: CLIENT_SECRET }), w.env));
    ok(apex.status === 200 && n(w, "SELECT COUNT(*) c FROM social_inbox_event WHERE mid = 'm_apex_1'") === 0 && n(w, "SELECT COUNT(*) c FROM social_inbox_message WHERE business_id = 'apex'") === 0, "an event for Apex's own Page through this door is dropped: Apex's business never comes in through the client door, and nothing is stored that could shadow the admin door");
    const unknown = await answer(await w.F.handleMetaWebhookRoute(hook(dm("9999999999999999", "7004", "m_unknown_1", "no connection"), { secret: CLIENT_SECRET }), w.env));
    ok(unknown.status === 200 && n(w, "SELECT COUNT(*) c FROM social_inbox_event WHERE mid = 'm_unknown_1'") === 0, "an event for a Page nobody connected is dropped, not stored");

    for (const [label, req] of [["a wrong signature", hook(lead("6003", LEAD_ONLY_PAGE), { secret: "wrong-secret" })], ["no header", hook(lead("6003", LEAD_ONLY_PAGE), { header: null })], ["a header without sha256=", hook(lead("6003", LEAD_ONLY_PAGE), { header: createHmac("sha256", LEAD_SECRET).update(JSON.stringify(lead("6003", LEAD_ONLY_PAGE))).digest("hex") })], ["the admin Social secret", hook(dm(CLIENT_PAGE, "7005", "m_admin_secret", "x"), { secret: ENV_BASE.SOCIAL_META_APP_SECRET })], ["a body altered after signing", hook(dm(CLIENT_PAGE, "7006", "m_altered", "x"), { header: sign(JSON.stringify(dm(CLIENT_PAGE, "7006", "m_orig", "x")), CLIENT_SECRET) })]]) {
        const a = await answer(await w.F.handleMetaWebhookRoute(req, w.env));
        ok(a.status === 401 && a.text === "Bad signature", "a bad signature is refused with 401: " + label);
    }
    ok(n(w, "SELECT COUNT(*) c FROM gm_meta_events") === 1 && n(w, "SELECT COUNT(*) c FROM social_inbox_event") === 2, "refused events stored nothing (totals: 1 lead, 2 client events)");
    ok(fetchCalls.length === 0 || fetchCalls.every((u) => !/2636167286809999/.test(u)), "nothing was sent to Meta by the dispatcher");

    const ser = await answer(await w.F.handleMetaWebhookRoute(hook("not json", { secret: CLIENT_SECRET }), w.env));
    ok(ser.status === 400, "a body that is not JSON, signed by the client app, is 400");
    const lnj = await answer(await w.F.handleMetaWebhookRoute(hook("not json"), w.env));
    ok(lnj.status === 400, "a body that is not JSON, signed by Lead Sync, is 400 as before");
}

// ---- the client app IS Lead Sync (after approval): one secret, both halves run on one body ------------------------------------
{
    const w = world(CLIENT_SAME);
    const body = { object: "page", entry: [
        { id: LEAD_ONLY_PAGE, time: 1, changes: [{ field: "leadgen", value: { leadgen_id: "8001", page_id: LEAD_ONLY_PAGE, form_id: 1, ad_id: 2, created_time: 3 } }] },
        { id: CLIENT_PAGE, time: 1, messaging: [{ sender: { id: "7101" }, recipient: { id: CLIENT_PAGE }, timestamp: Date.parse("2026-12-29T14:59:00Z"), message: { mid: "m_both_1", text: "one body, two kinds" } }] },
        { id: CLIENT_PAGE, time: 1, changes: [{ field: "feed", value: { item: "comment", verb: "add", comment_id: "3333333333333333_9001", post_id: "3333333333333333_9000", from: { id: "7102", name: "Sam" }, message: "a comment", created_time: 1 } }] }
    ] };
    const r = await answer(await w.F.handleMetaWebhookRoute(hook(body), w.env));
    ok(r.status === 200 && r.text === "EVENT_RECEIVED", "a mixed body signed once: 200 EVENT_RECEIVED");
    ok(n(w, "SELECT COUNT(*) c FROM gm_meta_events WHERE leadgen_id = '8001'") === 1, "the leadgen event reached the lead code");
    same(w.d.q("SELECT business_id, mid FROM social_inbox_event ORDER BY mid"), [{ business_id: BUSINESS, mid: "c:3333333333333333_9001" }, { business_id: BUSINESS, mid: "m_both_1" }], "the message and the comment reached the client business");
    const lonly = await answer(await w.F.handleMetaWebhookRoute(hook(lead("8002", LEAD_ONLY_PAGE)), w.env));
    ok(lonly.status === 200 && n(w, "SELECT COUNT(*) c FROM gm_meta_events WHERE leadgen_id = '8002'") === 1 && n(w, "SELECT COUNT(*) c FROM social_inbox_event") === 2, "a lead only body costs the social tables nothing (no row, no ignored row)");
    const dup = await answer(await w.F.handleMetaWebhookRoute(hook(body), w.env));
    ok(dup.status === 200 && n(w, "SELECT duplicates c FROM gm_meta_events WHERE leadgen_id = '8001'") === 1 && n(w, "SELECT COUNT(*) c FROM social_inbox_event") === 2, "the same delivery again is counted as a duplicate, never stored twice (both halves are idempotent)");
    const bad = await answer(await w.F.handleMetaWebhookRoute(hook(body, { secret: CLIENT_SECRET + "x" }), w.env));
    ok(bad.status === 401, "a wrong signature is 401 here too");
}

// ---- one half failing never drops the other half's events --------------------------------------------------------------------------
{
    const w = world(CLIENT_SAME);
    w.d.raw.exec("DROP TABLE gm_meta_events");   // the lead store fails
    const body = { object: "page", entry: [
        { id: LEAD_ONLY_PAGE, time: 1, changes: [{ field: "leadgen", value: { leadgen_id: "8101", page_id: LEAD_ONLY_PAGE } }] },
        { id: CLIENT_PAGE, time: 1, messaging: [{ sender: { id: "7201" }, recipient: { id: CLIENT_PAGE }, timestamp: Date.parse("2026-12-29T14:59:00Z"), message: { mid: "m_keep_1", text: "keep me" } }] }
    ] };
    const r = await answer(await w.F.handleMetaWebhookRoute(hook(body), w.env));
    ok(r.status === 503, "the lead side could not store: 503, so Meta sends the delivery again");
    ok(n(w, "SELECT COUNT(*) c FROM social_inbox_event WHERE mid = 'm_keep_1'") === 1, "and the message in the same delivery was still stored");
}
{
    const w = world(CLIENT_SAME);
    const realPrepare = w.env.DB.prepare;
    w.env.DB.prepare = (sql) => {
        const st = realPrepare(sql);
        if (!/^INSERT INTO social_inbox_event/.test(sql)) { return st; }
        return { bind: (...a) => { const b = st.bind(...a); b._sync = () => { throw new Error("disk full"); }; return b; } };
    };
    const body = { object: "page", entry: [
        { id: LEAD_ONLY_PAGE, time: 1, changes: [{ field: "leadgen", value: { leadgen_id: "8201", page_id: LEAD_ONLY_PAGE } }] },
        { id: CLIENT_PAGE, time: 1, messaging: [{ sender: { id: "7301" }, recipient: { id: CLIENT_PAGE }, timestamp: Date.parse("2026-12-29T14:59:00Z"), message: { mid: "m_fail_1", text: "cannot store" } }] }
    ] };
    const r = await answer(await w.F.handleMetaWebhookRoute(hook(body), w.env));
    ok(r.status === 503, "the social side could not store: 503, so Meta sends the delivery again");
    ok(n(w, "SELECT COUNT(*) c FROM gm_meta_events WHERE leadgen_id = '8201'") === 1, "and the lead in the same delivery was still stored");
}
{   // the inbox tables are not installed: the lead half is answered alone, Meta is not told to resend forever
    const w = world(CLIENT_SAME);
    w.d.raw.exec("DROP TABLE social_inbox_event");
    const r = await answer(await w.F.handleMetaWebhookRoute(hook({ object: "page", entry: [
        { id: LEAD_ONLY_PAGE, time: 1, changes: [{ field: "leadgen", value: { leadgen_id: "8301", page_id: LEAD_ONLY_PAGE } }] },
        { id: CLIENT_PAGE, time: 1, messaging: [{ sender: { id: "7401" }, recipient: { id: CLIENT_PAGE }, timestamp: 1, message: { mid: "m_na_1", text: "x" } }] }] }), w.env));
    ok(r.status === 200 && n(w, "SELECT COUNT(*) c FROM gm_meta_events WHERE leadgen_id = '8301'") === 1, "inbox tables missing: the lead is stored and the delivery is answered 200 (no endless resend)");
}

// ---- the inbox intake split: the admin door is exactly what it was -------------------------------------------------------------------
{
    const w = world(CLIENT_DIFF);
    const deps = w.stubs.socialInboxDeps();
    const adminPost = (secret, body) => { const text = JSON.stringify(body); return inboxWebhookPost(new Request(API + "/api/social/meta/webhook", { method: "POST", headers: { "X-Hub-Signature-256": sign(text, secret) }, body: text }), w.env, null, deps); };
    ok((await adminPost(CLIENT_SECRET, dm(APEX_PAGE, "7501", "m_adm_1", "x"))).status === 401 && (await adminPost(LEAD_SECRET, dm(APEX_PAGE, "7501", "m_adm_1", "x"))).status === 401, "the admin door refuses both the client app's secret and Lead Sync's secret");
    const okAdmin = await adminPost(ENV_BASE.SOCIAL_META_APP_SECRET, dm(APEX_PAGE, "7502", "m_adm_2", "to Apex"));
    ok(okAdmin.status === 200 && n(w, "SELECT COUNT(*) c FROM social_inbox_event WHERE mid = 'm_adm_2' AND business_id = 'apex'") === 1, "the admin door accepts the Apex Social secret and stores for business apex, as before");
    const unknownAdmin = await adminPost(ENV_BASE.SOCIAL_META_APP_SECRET, dm("9999999999999998", "7503", "m_adm_3", "no connection"));
    ok(unknownAdmin.status === 200 && n(w, "SELECT COUNT(*) c FROM social_inbox_event WHERE mid = 'm_adm_3' AND status = 'ignored'") === 1, "the admin door still stores an event with no connection as ignored, as before");
    const direct = await inboxIngest(w.env, null, deps, new TextEncoder().encode(JSON.stringify(dm(CLIENT_PAGE, "7504", "m_adm_4", "y"))), null);
    ok(direct.status === 200 && n(w, "SELECT COUNT(*) c FROM social_inbox_event WHERE mid = 'm_adm_4' AND business_id = '" + BUSINESS + "'") === 1, "the intake without options keeps the admin behavior (any business's connection)");
}

// ============ the deletion callback: one call erases lead data and client social data ===========================================
const b64u = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const signedRequest = (payload, secret) => { const body = b64u(Buffer.from(JSON.stringify(payload))); return b64u(createHmac("sha256", secret).update(body).digest()) + "." + body; };
const delReq = (payload, secret, asJson) => {
    const sr = payload === null ? "garbage" : signedRequest(payload, secret);
    return asJson ? new Request(API + "/api/meta/data-deletion", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ signed_request: sr }) })
        : new Request(API + "/api/meta/data-deletion", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "signed_request=" + encodeURIComponent(sr) });
};
const USER = "777001";
// a person who has BOTH kinds of data: a lead ads connection (one Page, leads already received) and a client social connection
async function twoKinds(w) {
    w.d.raw.exec("INSERT INTO clients (id, name, language) VALUES ('c1', 'Zeta Pools', 'en')");
    w.d.raw.prepare("INSERT INTO gm_meta_connections (client_id, token_sealed, meta_user_id) VALUES ('c1', 'x', ?)").run(USER);
    w.d.raw.prepare("INSERT INTO gm_meta_pages (id, client_id, page_id, page_name, token_sealed, subscribed) VALUES ('p1', 'c1', '111', 'Lead Page', 'x', 0)").run();
    w.d.raw.prepare("INSERT INTO social_connect_grant (id, business_id, connection_id, fb_user_id, created_at, revoked_at) VALUES ('g1', ?, ?, ?, '2026-12-29T15:00:00.000Z', NULL)").run(BUSINESS, BUSINESS + "-facebook", USER);
    await w.F.handleMetaWebhookRoute(hook(dm(CLIENT_PAGE, "7601", "m_del_1", "a customer message"), { secret: w.env.SOCIAL_CLIENT_META_APP_SECRET }), w.env);
    await w.F.handleMetaWebhookRoute(hook(lead("9101", "111"), { secret: LEAD_SECRET }), w.env);
}
const left = (w) => ({
    leadConnections: n(w, "SELECT COUNT(*) c FROM gm_meta_connections WHERE meta_user_id = '" + USER + "'"), leadPages: n(w, "SELECT COUNT(*) c FROM gm_meta_pages WHERE client_id = 'c1'"),
    socialConnections: n(w, "SELECT COUNT(*) c FROM social_connection WHERE business_id = '" + BUSINESS + "'"), socialEvents: n(w, "SELECT COUNT(*) c FROM social_inbox_event WHERE business_id = '" + BUSINESS + "'"),
    socialMessages: n(w, "SELECT COUNT(*) c FROM social_inbox_message WHERE business_id = '" + BUSINESS + "'"), grants: n(w, "SELECT COUNT(*) c FROM social_connect_grant WHERE business_id = '" + BUSINESS + "'"),
    apexConnections: n(w, "SELECT COUNT(*) c FROM social_connection WHERE business_id = 'apex'")
});
{   // no client app set: the route is the lead handler; social data is never touched (today's behavior)
    const w = world(); await twoKinds(w);
    const before = left(w);
    const viaRoute = await answer(await w.F.handleMetaDeletionRoute(delReq({ algorithm: "HMAC-SHA256", user_id: USER }, LEAD_SECRET), w.env));
    const after = left(w);
    const j = JSON.parse(viaRoute.text);
    ok(viaRoute.status === 200 && /^[0-9a-f]{32}$/.test(j.confirmation_code) && j.url === "https://apex-api.farfromtimnah.workers.dev/api/meta/deletion-status/" + j.confirmation_code, "no client app set: the lead deletion answers a 32 character code and its status address as before");
    same([after.leadConnections, after.leadPages], [0, 0], "no client app set: the lead connection and its Pages are erased");
    same([after.socialConnections, after.socialEvents, after.grants], [before.socialConnections, before.socialEvents, before.grants], "no client app set: social data is NOT touched (unchanged from today)");
    ok(n(w, "SELECT connections_removed c FROM gm_meta_deletions WHERE code = '" + j.confirmation_code + "'") === 1, "no client app set: the count is the lead count only");
    const w2 = world(); await twoKinds(w2);
    for (const [label, req] of [["a wrong secret", delReq({ user_id: USER }, "wrong")], ["garbage", delReq(null)], ["the admin Social secret", delReq({ user_id: USER }, ENV_BASE.SOCIAL_META_APP_SECRET)]]) {
        const viaR = await answer(await w2.F.handleMetaDeletionRoute(req, w2.env));
        const dir = await answer(await w2.F.handlePostMetaDataDeletion(label === "garbage" ? delReq(null) : label === "a wrong secret" ? delReq({ user_id: USER }, "wrong") : delReq({ user_id: USER }, ENV_BASE.SOCIAL_META_APP_SECRET), w2.env));
        same(viaR, dir, "no client app set, " + label + ": answered exactly as the lead handler does (" + dir.status + ")");
    }
}
for (const [mode, extra] of [["the client app is Lead Sync itself (one secret)", CLIENT_SAME], ["the client app is a different app", CLIENT_DIFF]]) {
    const w = world(extra); await twoKinds(w);
    const secret = w.env.SOCIAL_CLIENT_META_APP_SECRET;
    const before = left(w);
    ok(before.socialEvents === 1 && before.socialMessages === 1 && before.leadConnections === 1 && before.socialConnections === 2, "(" + mode + ") setup: the person has lead data and client social data");
    const bad = await answer(await w.F.handleMetaDeletionRoute(delReq({ user_id: USER }, "wrong-secret"), w.env));
    const bad2 = await answer(await w.F.handleMetaDeletionRoute(delReq({ user_id: USER }, ENV_BASE.SOCIAL_META_APP_SECRET), w.env));
    const bad3 = await answer(await w.F.handleMetaDeletionRoute(delReq(null), w.env));
    const bad4 = await answer(await w.F.handleMetaDeletionRoute(delReq({ algorithm: "HMAC-SHA256" }, secret), w.env));
    ok([bad, bad2, bad3, bad4].every((r) => r.status === 400) && JSON.stringify(left(w)) === JSON.stringify(before), "(" + mode + ") a wrong secret, the admin secret, garbage and a request with no user_id are 400 and erase nothing");
    if (mode.indexOf("Lead Sync itself") >= 0) {
        const r = await answer(await w.F.handleMetaDeletionRoute(delReq({ algorithm: "HMAC-SHA256", user_id: USER }, LEAD_SECRET, true), w.env));
        const j = JSON.parse(r.text);
        const a = left(w);
        ok(r.status === 200 && /^[0-9a-f]{32}$/.test(j.confirmation_code), "(" + mode + ") ONE call is answered with ONE confirmation code (a JSON request body works too)");
        same([a.leadConnections, a.leadPages, a.socialConnections, a.socialEvents, a.socialMessages, a.grants], [0, 0, 0, 0, 0, 0], "(" + mode + ") lead data AND the client's social data are both erased by that one call");
        ok(n(w, "SELECT connections_removed c FROM gm_meta_deletions WHERE code = '" + j.confirmation_code + "'") === 3, "(" + mode + ") the code's count adds the lead connection (1) and the social connections (2)");
        const st = await w.F.handleGetMetaDeletionStatus(j.confirmation_code, new Request(API + "/x"), w.env);
        ok(st.status === 200 && /was deleted on \d\d\/\d\d\/\d{4}/.test(await st.text()), "(" + mode + ") the status page opens and says it was deleted (MM/DD/YYYY)");
        ok(a.apexConnections === before.apexConnections && a.apexConnections > 0, "(" + mode + ") Apex's own business is never erased by a callback");
        const again = await answer(await w.F.handleMetaDeletionRoute(delReq({ algorithm: "HMAC-SHA256", user_id: USER }, LEAD_SECRET), w.env));
        ok(again.status === 200 && n(w, "SELECT connections_removed c FROM gm_meta_deletions WHERE code = '" + JSON.parse(again.text).confirmation_code + "'") === 0, "(" + mode + ") asking again finds nothing left and answers with its own code");
    } else {
        const lr = await answer(await w.F.handleMetaDeletionRoute(delReq({ algorithm: "HMAC-SHA256", user_id: USER }, LEAD_SECRET), w.env));
        const la = left(w);
        ok(lr.status === 200 && la.leadConnections === 0 && la.socialConnections === before.socialConnections && la.socialEvents === before.socialEvents, "(" + mode + ") a request signed by Lead Sync erases lead data only (the social data belongs to the other app's user id)");
        const w2 = world(extra); await twoKinds(w2);
        const cr = await answer(await w2.F.handleMetaDeletionRoute(delReq({ algorithm: "HMAC-SHA256", user_id: USER }, secret), w2.env));
        const cj = JSON.parse(cr.text), ca = left(w2);
        ok(cr.status === 200 && /\/api\/social\/meta\/deletion-status\/[0-9a-f]{32}$/.test(cj.url), "(" + mode + ") a request signed by the client app answers with the social status address");
        same([ca.socialConnections, ca.socialEvents, ca.socialMessages, ca.grants, ca.leadConnections, ca.leadPages], [0, 0, 0, 0, 1, 1], "(" + mode + ") it erases the client's social data and leaves the lead data alone");
    }
}
{   // the same user id on a connection made through the old path (connected_by), and a user with nothing
    const w = world(CLIENT_SAME);
    w.d.raw.prepare("UPDATE social_connection SET connected_by = ? WHERE business_id = ?").run(USER, BUSINESS);
    w.d.raw.prepare("UPDATE social_connection SET connected_by = ? WHERE business_id = 'apex'").run(USER);
    const r = await answer(await w.F.handleMetaDeletionRoute(delReq({ user_id: USER }, LEAD_SECRET), w.env));
    ok(r.status === 200 && n(w, "SELECT COUNT(*) c FROM social_connection WHERE business_id = '" + BUSINESS + "'") === 2 && n(w, "SELECT COUNT(*) c FROM social_connection WHERE business_id = 'apex'") > 0, "a connection found through connected_by is erased as in the admin callback (its rows are kept, emptied) and Apex's own business is never touched");
    const none = await answer(await w.F.handleMetaDeletionRoute(delReq({ user_id: "55555" }, LEAD_SECRET), w.env));
    ok(none.status === 200 && n(w, "SELECT connections_removed c FROM gm_meta_deletions WHERE code = '" + JSON.parse(none.text).confirmation_code + "'") === 0, "a user with no data of either kind still gets a code that says nothing was found");
    const odd = await answer(await w.F.handleMetaDeletionRoute(delReq({ user_id: "a b;c" }, LEAD_SECRET), w.env));
    ok(odd.status === 200, "a user id the social side cannot use is still answered by the lead handler as before");
}
{   // the admin deletion stays what it was
    const w = world(CLIENT_DIFF); await twoKinds(w);
    const deps = w.stubs.socialInboxDeps();
    const admin = (secret) => inboxDeletionPost(new Request(API + "/api/social/meta/data-deletion", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "signed_request=" + encodeURIComponent(signedRequest({ algorithm: "HMAC-SHA256", user_id: USER }, secret)) }), w.env, deps);
    ok((await admin(LEAD_SECRET)).status === 401 && (await admin(CLIENT_SECRET)).status === 401, "the admin deletion refuses Lead Sync's secret and the client app's secret");
    const a = await admin(ENV_BASE.SOCIAL_META_APP_SECRET);
    const aj = JSON.parse(await a.text());
    ok(a.status === 200 && /\/api\/social\/meta\/deletion-status\/[0-9a-f]{32}$/.test(aj.url) && n(w, "SELECT COUNT(*) c FROM social_connection WHERE business_id = '" + BUSINESS + "'") === 0 && n(w, "SELECT COUNT(*) c FROM gm_meta_connections") === 1, "the admin deletion still erases client social data with its own code and never touches lead data");
    ok(/if \(path === "\/api\/social\/meta\/data-deletion" && method === "POST"\) \{ return inboxDeletionPost\(request, env, socialInboxDeps\(\)\); \}/.test(indexSrc) && /if \(path === META\.deletion_path && method === "POST"\) \{ return handleMetaDeletionRoute\(request, env\); \}/.test(indexSrc), "the routes: Lead Sync's deletion goes through the combined handler, the admin deletion route is unchanged");
}

// ---- the routes in the Worker file ------------------------------------------------------------------------------------------
{
    ok(/if \(path === META\.webhook_path && method === "POST"\) \{ return handleMetaWebhookRoute\(request, env\); \}/.test(indexSrc), "the Lead Sync webhook route calls the dispatcher");
    ok(/if \(path === "\/api\/social\/meta\/webhook" && method === "POST"\) \{ return inboxWebhookPost\(request, env, REQUEST_CTX\.get\(request\), socialInboxDeps\(\)\); \}/.test(indexSrc), "the admin webhook route is byte for byte what it was");
    ok(/if \(path === "\/api\/social\/meta\/webhook" && method === "GET"\) \{ return inboxWebhookGet\(request, env\); \}/.test(indexSrc) && /if \(path === META\.webhook_path && method === "GET"\) \{ return handleGetMetaWebhook\(request, env\); \}/.test(indexSrc), "both verification handshakes (GET) are untouched");
    ok(!/SOCIAL_CLIENT_META/.test(indexSrc.slice(indexSrc.indexOf("async function handleGetMetaWebhook"), indexSrc.indexOf("// POST /api/meta/webhook   (public: the signature is the lock)"))), "the GET handshake code does not read the client names");
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
