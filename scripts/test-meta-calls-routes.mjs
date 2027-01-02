// The Worker runner of the Meta App Review call ledger (worker/social-meta-calls-routes.mjs): the two staff routes, the walls, the
// ledger in R2, every failure path. Real routes, real engine, in memory SQLite, a fake R2, a FAKE Meta. No network, no real token.
//   node scripts/test-meta-calls-routes.mjs
import { t, finish, logged } from "./social-scheduler-test-kit.mjs";
import { makeClientEnv, connectClient, clientPlatform, portalDeps, CLIENT, CLIENT_B, CLIENT_PAGE, CLIENT_IG, CLIENT_TOKEN, one, rows, T0 } from "./social-client-test-kit.mjs";
import { handleBsMetaCalls, LEDGER_KEY, CALLS_MAX, WRITES_PER_REQUEST, ROUTE } from "../worker/social-meta-calls-routes.mjs";
import { PLAN, LEAD_SYNC_APP_ID, READS_REQUIRED, WRITES_REQUIRED, RUN_CALLS_HARD_MAX } from "../worker/social-meta-calls.mjs";
import { readFileSync } from "node:fs";

const USER_TOKEN = "LEADSYNC-USER-TOKEN-FAKE-5";
const APP_SECRET = "APP-SECRET-FAKE-77aa";
const APP_TOKEN = LEAD_SYNC_APP_ID + "|" + APP_SECRET;
const ALL14 = PLAN.map((p) => p.permission);
const SECRETS = [CLIENT_TOKEN, USER_TOKEN, APP_SECRET];
const STAFF = "nicole@x.test";
const TARGETS = { writesApproved: true, testPostId: CLIENT_PAGE + "_101", pageCommentIds: [CLIENT_PAGE + "_201", CLIENT_PAGE + "_202"], igMediaId: "17900000000000001", igCommentIds: ["17900000000000002", "17900000000000003"],
    pagePsid: "5000000000000001", igsid: "5000000000000002", postMessages: ["Apex test post 1", "Apex test post 2", "Apex test post 3", "Apex test post 4", "Apex test post 5"],
    replyMessages: ["r1", "r2", "r3", "r4", "r5"], dmMessages: ["d1", "d2", "d3", "d4", "d5"], igImageUrl: "https://example.test/a.jpg", igCaptions: ["c1", "c2", "c3", "c4", "c5"] };

// ---- the world -------------------------------------------------------------------------------------------------------------------
function fakeR2() {
    const r = { map: new Map(), gets: 0, puts: 0, failPut: false, foreignLock: false };
    r.get = async (key) => { r.gets++; const v = r.map.get(key); if (v === undefined) { return null; } let text = v; if (r.foreignLock && r.lockSeen) { const o = JSON.parse(v); o.lock = { run_id: "someone-else", at: T0, until: T0 + 10 ** 9 }; text = JSON.stringify(o); } return { text: async () => text }; };
    r.put = async (key, body) => { r.puts++; if (r.failPut) { throw new TypeError("R2 is down"); } r.map.set(key, String(body)); if (r.foreignLock) { r.lockSeen = true; } };
    return r;
}
function world(o) {
    const x = o || {};
    const env = makeClientEnv({});
    if (!x.noAppSecret) { env.META_APP_ID = LEAD_SYNC_APP_ID; env.META_APP_SECRET = APP_SECRET; }
    env.raw.exec("CREATE TABLE gm_meta_connections (client_id TEXT PRIMARY KEY, token_sealed TEXT NOT NULL, meta_business_id TEXT, meta_user_id TEXT, needs_reconnect INTEGER NOT NULL DEFAULT 0)");
    if (!x.noLeadRow) { env.raw.exec("INSERT INTO gm_meta_connections (client_id, token_sealed, meta_business_id, meta_user_id) VALUES ('" + CLIENT + "', 'sealed:" + USER_TOKEN + "', '9000000000000001', '8')"); }
    if (!x.noConnect) { connectClient(env, CLIENT, {}); }
    if (x.noIg) { env.raw.exec("DELETE FROM social_connection WHERE network = 'instagram'"); }
    const r2 = fakeR2(); env.ASSETS = r2;
    const ops = { d1: 0, r2: 0, fetch: 0, d1Writes: [], opened: 0 };
    const rawDb = env.DB;
    env.DB = { prepare: (sql) => { if (!/^\s*select/i.test(sql)) { ops.d1Writes.push(sql.slice(0, 60)); } const st = rawDb.prepare(sql); const wrap = (fn) => async () => { ops.d1++; return fn(); }; return { bind: (...b) => { const s2 = st.bind(...b); return { first: wrap(() => s2.first()), all: wrap(() => s2.all()), run: wrap(() => s2.run()) }; } }; }, batch: rawDb.batch };
    const meta = { calls: [], fail: null, appId: LEAD_SYNC_APP_ID, meId: CLIENT_PAGE, userAppId: LEAD_SYNC_APP_ID, rate: null, rateCode: 4, rateMessage: null, rateStatus: 400, usageAfter: null, tickets: [], appUsage: null, bucUsage: null, usageOff: false, noSubscription: false, media: null, scopePage: null, scopeUser: null, debugFail: null, debugFailUser: false, debugDataUser: null, declinedUser: null, permsFail: false, debugData: null, posts: null, pageComments: null, igComments: null, convs: null, igConvs: null };
    // Meta sends its usage headers on every answer; the fake does too (low numbers unless a test sets meta.appUsage, meta.bucUsage or meta.usageOff)
    const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: (n) => {
        const h = String(n).toLowerCase();
        if (meta.usageOff) { return null; }
        if (h === "x-app-usage") { return JSON.stringify(meta.usageAfter && meta.calls.length > meta.usageAfter.n ? meta.usageAfter.usage : (meta.appUsage || { call_count: 4, total_time: 3, total_cputime: 2 })); }
        if (h === "x-business-use-case-usage" && meta.bucUsage) { return JSON.stringify(meta.bucUsage); }
        return null;
    } } });
    const fetch = async (url, init) => {
        ops.fetch++;
        const u = new URL(url); const path = u.pathname.replace(/^\/v\d+\.\d+/, ""); const method = (init && init.method) || "GET"; const auth = init.headers.Authorization;
        meta.calls.push({ method, path, auth, url: String(url), query: Object.fromEntries(u.searchParams), body: init.body ? String(init.body) : null });
        const isUser = auth === "Bearer " + USER_TOKEN;
        if (path === "/debug_token") {
            if (meta.rate && meta.rate.test("GET /debug_token")) { return reply({ error: { code: meta.rateCode, message: meta.rateMessage || "Application request limit reached", type: "OAuthException", fbtrace_id: "RL1" } }, meta.rateStatus); }
            if (auth !== "Bearer " + APP_TOKEN) { return reply({ error: { code: 190, message: "debug_token needs the app token, got " + auth, type: "OAuthException" } }, 400); }
            if (meta.debugFail || (meta.debugFailUser && u.searchParams.get("input_token") === USER_TOKEN)) { return reply({ error: { code: 190, message: "debug_token refused", type: "OAuthException", fbtrace_id: "DBG1" } }, 400); }
            const inputIsUser = u.searchParams.get("input_token") === USER_TOKEN;
            const sc = inputIsUser ? (meta.scopeUser || ALL14) : (meta.scopePage || ALL14);
            return reply({ data: Object.assign({ app_id: LEAD_SYNC_APP_ID, application: "Apex Lead Sync", type: inputIsUser ? "USER" : "PAGE", is_valid: true, scopes: sc, expires_at: 1900000000 }, inputIsUser ? (meta.debugDataUser || {}) : {}, meta.debugData || {}) });
        }
        if (auth !== "Bearer " + CLIENT_TOKEN && !isUser) { return reply({ error: { code: 190, message: "Invalid OAuth access token " + auth, type: "OAuthException" } }, 400); }
        const key = method + " " + path;
        if (meta.rate && meta.rate.test(key)) { return reply({ error: { code: meta.rateCode, message: meta.rateMessage || "Application request limit reached", type: "OAuthException", fbtrace_id: "RL1" } }, meta.rateStatus); }
        if (meta.fail && meta.fail.test(key)) { return reply({ error: { code: 10, message: "Fake failure for " + key + " using " + auth, type: "OAuthException", fbtrace_id: "TRACE9" } }, 400); }
        const list = (n) => ({ data: Array.from({ length: n }, (_, i) => ({ id: "x" + i })) });
        if (key === "GET /me/permissions") { if (!isUser || meta.permsFail) { return reply({ error: { code: 100, message: "perms refused", type: "OAuthException" } }, 400); } return reply({ data: (meta.scopeUser || ALL14).map((n) => ({ permission: n, status: "granted" })).concat((meta.declinedUser || []).map((n) => ({ permission: n, status: "declined" }))) }); }
        if (key === "GET /me") { return reply(isUser ? { id: "8" } : { id: meta.meId }); }
        if (key === "GET /app") { return reply({ id: isUser ? meta.userAppId : meta.appId }); }
        if (key === "GET /me/accounts" || key === "GET /me/businesses") { return isUser ? reply(list(2)) : reply({ error: { code: 100, message: "needs user token", type: "OAuthException" } }, 400); }
        if (key === "GET /" + CLIENT_PAGE + "/subscribed_apps") { return reply({ data: meta.noSubscription ? [] : [{ id: LEAD_SYNC_APP_ID, subscribed_fields: ["feed", "leadgen"] }] }); }
        if (key === "POST /" + CLIENT_IG + "/media") { return reply({ id: "9001" }); }
        const hoursAgo = (h) => new Date((meta.clock || T0) - h * 3600000).toISOString();
        const ids = (a) => a.map((id) => ({ id }));
        if (key === "GET /" + CLIENT_PAGE + "/published_posts") { return reply({ data: meta.posts || [{ id: CLIENT_PAGE + "_300", created_time: hoursAgo(50) }, { id: CLIENT_PAGE + "_301", created_time: hoursAgo(5) }] }); }
        if (key === "GET /" + CLIENT_PAGE + "_301/comments") { return reply({ data: ids(meta.pageComments || [CLIENT_PAGE + "_401", CLIENT_PAGE + "_402"]) }); }
        if (key === "GET /17900000000000099/comments") { return reply({ data: ids(meta.igComments || ["17900000000000501", "17900000000000502"]) }); }
        if (key === "GET /" + CLIENT_PAGE + "/conversations") {
            const ig = u.searchParams.get("platform") === "instagram";
            const fullList = (ig ? meta.igConvs : meta.convs) || [{ id: "t_1", updated_time: hoursAgo(1), participants: { data: [{ id: ig ? CLIENT_IG : CLIENT_PAGE }, { id: ig ? "5000000000000888" : "5000000000000777" }] }, messages: { data: [{ from: { id: ig ? "5000000000000888" : "5000000000000777" }, created_time: hoursAgo(1) }, { from: { id: ig ? CLIENT_IG : CLIENT_PAGE }, created_time: hoursAgo(0.5) }] } }] ;
            const asked = u.searchParams.get("fields") || "";
            const answer = reply({ data: /participants/.test(asked) ? fullList : fullList.map((c) => ({ id: c.id, updated_time: c.updated_time })) });
            return answer;
        }
        if (key === "GET /" + CLIENT_IG + "/media") { return reply({ data: (meta.media || ["17900000000000099", "17900000000000098"]).map((id) => ({ id })) }); }
        if (method === "POST") { if (meta.bumpOnPost) { meta.clock = (meta.clock || T0) + meta.bumpOnPost; meta.bumpOnPost = null; } return reply({ id: "new1", success: true }); }
        return reply(list(3));
    };
    const p = clientPlatform(env);
    const deps = (extra) => portalDeps(env, p, Object.assign({ fetch, sleep: async () => {}, now: () => meta.clock || T0, notify: async (e, text) => { meta.tickets.push(text); }, open: async (e, s) => { ops.opened++; if (x.badOpen) { throw new Error("Sealed token could not be opened (wrong key)"); } return String(s).replace(/^sealed:/, ""); } }, extra || {}));
    const send = async (action, who, body, extra) => {
        const method = action === "ledger" ? "GET" : "POST";
        const headers = {}; if (who) { headers["X-Test-User"] = who; }
        let rb; if (body !== undefined && method === "POST") { rb = typeof body === "string" ? body : JSON.stringify(body); headers["Content-Type"] = "application/json"; }
        const before = { d1: ops.d1, r2: r2.gets + r2.puts, fetch: ops.fetch };
        const res = await handleBsMetaCalls(new Request("https://api.x.test" + ROUTE + "/" + action + (extra && extra.query ? "?" + extra.query : ""), { method, headers, body: rb }), env, action, deps(extra && extra.deps));
        const text = await res.clone().text(); let json = null; try { json = JSON.parse(text); } catch (e) { json = null; }
        return { status: res.status, json, text, subrequests: (ops.d1 - before.d1) + (r2.gets + r2.puts - before.r2) + (ops.fetch - before.fetch), fetches: ops.fetch - before.fetch };
    };
    const ledgerObj = () => { const v = r2.map.get(LEDGER_KEY); return v ? JSON.parse(v) : null; };
    return { env, r2, ops, meta, send, ledgerObj, run: (body, extra) => send("run", STAFF, Object.assign({ test_client: CLIENT }, body || {}), extra) };
}
// a custom fetch for a test, with the two scope reads answered the normal way (the runner reads the granted scopes before any counted call)
const withScopes = (inner) => async (u, i) => { if (/\/debug_token/.test(u)) { return { ok: true, status: 200, json: async () => ({ data: { app_id: LEAD_SYNC_APP_ID, is_valid: true, scopes: ALL14 } }), headers: { get: () => null } }; } return inner(u, i); };
const secretFree = (text) => SECRETS.every((s) => !String(text).includes(s)) && !/\bEA[A-Za-z0-9]{25,}\b/.test(String(text));
const DONE_ALL = (j) => j && j.done_count === PLAN.length;
async function runUntilDone(w, body, max) { const all = []; for (let i = 0; i < (max || 90); i++) { const r = await w.run(body); all.push(r); if (!r.json || r.status !== 200 || DONE_ALL(r.json) || (r.json.run && !r.json.run.graph_calls)) { break; } } return all; }

// ============ 1. who may call ================================================================================================================
{
    const w = world();
    const nobody = await w.send("run", null, { test_client: CLIENT });
    t("signed out: run answers 401, no storage read, no Meta call, no token opened", [nobody.status, w.r2.gets + w.r2.puts, w.ops.fetch, w.ops.opened], [401, 0, 0, 0]);
    const nobodyL = await w.send("ledger", null);
    t("signed out: ledger answers 401", nobodyL.status, 401);
    const results = [];
    for (const who of ["client:test", "client:seller", "client:google", "client:apex", "owner@x.test", "seller@x.test"]) {
        const r = await w.send("run", who, { test_client: CLIENT }); const l = await w.send("ledger", who);
        results.push([who, r.status, l.status]);
    }
    t("every non staff login (client owner, seller, client google, a client named apex, owner and seller users) is refused on both routes with 401 or 403", results.every((x) => [401, 403].includes(x[1]) && [401, 403].includes(x[2])), true);
    t("nothing was opened, read, written or called for any of them", [w.r2.gets + w.r2.puts, w.ops.fetch, w.ops.opened, w.ops.d1], [0, 0, 0, 0]);
    for (const who of ["alice@x.test", "rafa@x.test", "nicole@x.test"]) {
        const l = await w.send("ledger", who);
        t("staff " + who + " may read the ledger", l.status, 200);
    }
}

// ============ 2. only the test client ========================================================================================================
{
    const w = world();
    const bad = [undefined, null, "", "apex", "APEX", CLIENT_B, "test-client-temp-001 ", "Test-Client-Temp-001", "test-client-temp-002", 5, ["test-client-temp-001"], { id: CLIENT }];
    const res = [];
    for (const b of bad) { const r = await w.send("run", STAFF, b === undefined ? {} : { test_client: b }); res.push([r.status, r.json && r.json.step, r.json && r.json.refused]); }
    t("every other business (and a missing or odd one) is refused with 403, step \"business check\"", res.every((x) => x[0] === 403 && x[1] === "business check" && x[2] === true), true);
    const viaField = await w.send("run", STAFF, { test_client: CLIENT_B, business: CLIENT, business_id: CLIENT, client_id: CLIENT, targets: { businessId: CLIENT } });
    t("a business named in any other field does not help", viaField.status, 403);
    const badTargetBiz = await w.run({ targets: { businessId: CLIENT_B } });
    t("targets.businessId of another business is refused", [badTargetBiz.status, badTargetBiz.json.step], [403, "business check"]);
    t("before the database, the token or Meta: no read, no token opened, no call, no write", [w.r2.gets + w.r2.puts, w.ops.d1, w.ops.opened, w.ops.fetch, w.ops.d1Writes.length], [0, 0, 0, 0, 0]);
    const shape = await w.send("run", STAFF, "[1,2");
    t("a body that is not a JSON object answers 400 and names the step", [shape.status, shape.json.step], [400, "read the request"]);
    const arr = await w.send("run", STAFF, []);
    t("an array body answers 400", arr.status, 400);
    const opt = [{ only: ["nope"] }, { limit: 0 }, { max_calls: CALLS_MAX + 1 }, { max_calls: 0 }, { pace_ms: -1 }, { pace_ms: 99999 }, { limit: "3" }].map(async (o) => (await w.run(o)));
    const optRes = await Promise.all(opt);
    t("bad options answer 400 \"check the options\"", optRes.map((r) => [r.status, r.json.step]), optRes.map(() => [400, "check the options"]));
    const tg = [{ targets: [] }, { targets: { pageId: "999" } }, { targets: { igId: "999" } }, { targets: { testPostId: "abc" } }, { targets: { postMessages: [""] } }, { targets: { igImageUrl: "http://x" } }];
    const tgRes = []; for (const b of tg) { tgRes.push(await w.run(b)); }
    t("bad targets answer 400, naming the step, and nothing was called", [tgRes.map((r) => r.status), w.ops.fetch, w.ops.opened > 0], [tg.map(() => 400), 0, true]);
    t("the messages say which target", tgRes.map((r) => r.json.error.includes("targets")), tg.map(() => true));
}

// ============ 3. a full run, restart, ledger, limits =========================================================================================
{
    const w = world();
    const runs = await runUntilDone(w, { targets: TARGETS, writes: true }, 90);
    const last = runs[runs.length - 1];
    t("repeated runs finish every permission: 14 of 14 in the ledger", [last.status, last.json.done_count, last.json.all_done, last.json.ok], [200, 14, true, true]);
    t("every run stayed inside the request limits: graph calls at most " + CALLS_MAX + ", writes at most " + WRITES_PER_REQUEST + ", total subrequests under 50",
        runs.map((r) => [r.json.run.graph_calls <= CALLS_MAX, r.subrequests < 50]).flat().every(Boolean), true);
    t("the run used more than one request (a bounded batch, restartable)", runs.length > 3, true);
    const lg = w.ledgerObj();
    const okCalls = (perm, kind) => lg.events.filter((e) => e.type === "call" && e.permission === perm && e.kind === kind && e.counted && e.ok).length;
    const st = lg.stats;
    for (const p of PLAN) {
        t(p.permission + ": ledger counts " + (p.reads.length ? READS_REQUIRED + " reads" : "no reads") + (p.write ? " and " + WRITES_REQUIRED + " writes" : ""), [st[p.permission].rOk, st[p.permission].wOk], [p.reads.length ? READS_REQUIRED : 0, p.write ? WRITES_REQUIRED : 0]);
    }
    t("the ledger records UTC and Eastern times for the last call of every permission", last.json.summary.every((r) => /UTC$/.test(r.last_call_utc) && /E[SD]T$/.test(r.last_call_eastern)), true);
    const callsBefore = w.meta.calls.length;
    const again = await w.run({ targets: TARGETS, writes: true });
    t("a run after everything is done makes only the setup checks (at most 5: /me, /app and debug_token for each token) and repeats no permission", [again.status, again.json.run.counted_calls, w.meta.calls.length - callsBefore <= 5, again.json.done_count], [200, 0, true, 14]);
    t("the one screen table is in the answer and says 14 of 14", [last.json.table.includes("14 of 14 permissions at the full count"), last.json.table.split("\n").length <= 24], [true, true]);
    const led = await w.send("ledger", STAFF);
    t("the ledger route answers the summary, the table and the failures list as JSON", [led.status, led.json.done_count, Array.isArray(led.json.failures), led.json.table === last.json.table || led.json.table.includes("14 of 14")], [200, 14, true, true]);
    const txt = await w.send("ledger", STAFF, undefined, { query: "format=text" });
    t("?format=text answers the table alone as plain text", [txt.status, txt.text.includes("14 of 14 permissions"), txt.json], [200, true, null]);
    // writes went only where the request named
    const posts = w.meta.calls.filter((c) => c.method === "POST").map((c) => c.path);
    const allowed = [new RegExp("^/" + CLIENT_PAGE + "/(subscribed_apps|feed|messages)$"), new RegExp("^/" + CLIENT_PAGE + "_20[12]/comments$"), new RegExp("^/" + CLIENT_IG + "/(media|media_publish|messages)$"), /^\/1790000000000000[23]\/replies$/];
    t("every WRITE went to the test Page, the test Instagram account or a comment id named in the request", posts.every((p) => allowed.some((re) => re.test(p))), true);
    t("all writes are counted: 30 of them (6 permissions with writes x 5, plus the publish containers)", w.meta.calls.filter((c) => c.method === "POST").length >= 30, true);
    // secrets
    const everything = runs.map((r) => r.text).join("\n") + led.text + txt.text + JSON.stringify(lg) + logged.join("\n");
    t("no token appears in any answer, in the stored ledger object or in any log line", secretFree(everything), true);
    t("no token was ever sent in an address, only in the Authorization header (except Meta's own debug_token form, see the next line)", w.meta.calls.filter((c) => c.path !== "/debug_token").every((c) => !/access_token|token/i.test(c.url)), true);
    t("GET /debug_token carries the token being inspected as input_token (Meta's documented form) and nothing else secret in the address: no access_token, no app secret, no app token", w.meta.calls.filter((c) => c.path === "/debug_token").every((c) => Object.keys(c.query).join() === "input_token" && !/access_token|APP-SECRET|\|/.test(c.url) && c.auth === "Bearer " + APP_TOKEN), true);
    t("no D1 write of any kind happened (the ledger is in R2, the database was only read)", w.ops.d1Writes, []);
    t("the ledger object is small", JSON.stringify(lg).length < 250000, true);
    t("the user token was used for pages_show_list and business_management, the Page token for the rest",
        [w.meta.calls.filter((c) => c.path === "/me/accounts").every((c) => c.auth === "Bearer " + USER_TOKEN), w.meta.calls.filter((c) => /^\/(me\/businesses)$/.test(c.path)).every((c) => c.auth === "Bearer " + USER_TOKEN),
            w.meta.calls.filter((c) => c.path === "/" + CLIENT_PAGE + "/feed").every((c) => c.auth === "Bearer " + CLIENT_TOKEN)], [true, true, true]);
    t("the business portfolio id came from the Lead Sync connection row, so owned_pages was read", w.meta.calls.some((c) => c.path === "/9000000000000001/owned_pages"), true);
}

// ============ 4. failure paths: each one says which call, the status, the counts ==============================================================
{   // a Meta failure on one permission
    const w = world();
    w.meta.fail = /^GET \/[0-9]+\/insights$/;
    const r = await w.run({ targets: TARGETS, writes: true, only: ["read_insights"] });
    const row = r.json.summary.find((x) => x.permission === "read_insights");
    t("a failing call: the answer says ok false, names the permission, step, HTTP status, Meta code and message, with counts", [r.status, r.json.ok, r.json.problems.length, row.failures, row.calls_made, row.state.startsWith("BLOCKED")], [200, false, 1, 1, 1, true]);
    t("the failure detail is complete", [row.last_failure.http_status, row.last_failure.meta_code, row.last_failure.meta_type, row.last_failure.fbtrace, /Fake failure/.test(row.last_failure.message), !!row.last_failure.at_utc, !!row.last_failure.at_eastern, row.last_failure.step, row.last_failure.method], [400, 10, "OAuthException", "TRACE9", true, true, true, "page/insights follows", "GET"]);
    t("the messages list carries the FAIL line with made and failed counts", r.json.messages.some((m) => /FAIL read_insights \[page\/insights follows\] GET \/\d+\/insights -> HTTP 400 code 10/.test(m) && /made 1, failed 1/.test(m)), true);
    t("it stopped at the first failure of a step that never succeeded (no piling up errors)", r.json.calls_this_run.length, 1);
    t("the token that appeared in Meta's error text is scrubbed everywhere", secretFree(r.text + JSON.stringify(w.ledgerObj())), true);
    const led = await w.send("ledger", STAFF);
    t("the ledger route shows the failure with its call and code", [led.json.failures.length, led.json.failures[0].errorCode, led.json.failures[0].httpStatus], [1, 10, 400]);
}
{   // the Page is not the test Page
    const w = world(); w.meta.meId = "123";
    const r = await w.run({ targets: TARGETS });
    t("GET /me says another Page: 409, step named, no counted call, ledger saved, lock released", [r.status, r.json.step, r.json.counts.counted_calls, r.json.ledger_saved, w.ledgerObj().lock], [409, "token belongs to the test Page", 0, true, null]);
    t("only the one setup call was made", w.meta.calls.length, 1);
}
{   // wrong app
    const w = world(); w.meta.appId = "1239120982113975";
    const r = await w.run({ targets: TARGETS });
    t("GET /app says Apex Social, not Lead Sync: 409 and says so, no counted call", [r.status, r.json.step, /not Apex Lead Sync/.test(r.json.error), r.json.counts.counted_calls, w.meta.calls.filter((c) => !["/me", "/app"].includes(c.path)).length], [409, "token belongs to Apex Lead Sync", true, 0, 0]);
}
{   // the user token belongs to another app
    const w = world(); w.meta.userAppId = "1239120982113975";
    const r = await w.run({ targets: TARGETS });
    t("a user token of another app is refused the same way (names \"user\")", [r.status, /the user token belongs to app 1239120982113975/.test(r.json.error)], [409, true]);
}
{   // the setup call itself fails
    const w = world(); w.meta.fail = /^GET \/me$/;
    const r = await w.run({ targets: TARGETS });
    t("GET /me failing: 502, HTTP status and Meta code in the answer", [r.status, /HTTP 400, Meta code 10/.test(r.json.error), r.json.step], [502, true, "token belongs to the test Page"]);
    t("the ledger holds the setup failure with its code", w.ledgerObj().failures.map((f) => [f.permission, f.errorCode]), [["_setup", 10]]);
}
{   // the sealed token cannot be opened
    const w = world({ badOpen: true });
    const r = await w.run({ targets: TARGETS });
    t("a sealed token that cannot be opened: 500, step \"open the Page token\", the error kind, no Meta call", [r.status, r.json.step, /Error/.test(r.json.error), w.ops.fetch, secretFree(r.text)], [500, "open the Page token", true, 0, true]);
}
{   // no Facebook connection
    const w = world({ noConnect: true });
    const r = await w.run({ targets: TARGETS });
    t("no Facebook connection: 409 with what was found, no Meta call", [r.status, r.json.step, /not found/.test(r.json.error), w.ops.fetch], [409, "find the Page token", true, 0]);
}
{   // Lead Sync user token missing
    const w = world({ noLeadRow: true });
    const r = await runUntilDone(w, { targets: TARGETS, writes: true }, 90);
    const last = r[r.length - 1];
    t("no Lead Sync user token: the answer says so, the user kind permissions used the Page token and it is recorded", [/not used: the test client has no Lead Sync user token/.test(last.json.user_token), w.meta.calls.filter((c) => c.path === "/me/accounts").every((c) => c.auth === "Bearer " + CLIENT_TOKEN), w.ledgerObj().events.filter((e) => e.permission === "pages_show_list" && e.kind === "read").every((e) => e.tokenKind === "page")], [true, true, true]);
    t("the Page token refused by Meta for /me/accounts is a recorded failure with its code (the truth about the fallback)", [last.json.summary.find((x) => x.permission === "pages_show_list").failures > 0, last.json.summary.find((x) => x.permission === "pages_show_list").last_failure.meta_code, last.json.done_count < 14], [true, 100, true]);
}
{   // the ledger cannot be saved: no call may be made
    const w = world(); w.r2.failPut = true;
    const r = await w.run({ targets: TARGETS });
    t("R2 put failing: 500 \"save the run lock\", nothing called, says so", [r.status, r.json.step, /no Meta call was made/.test(r.json.error), w.ops.fetch], [500, "save the run lock", true, 0]);
}
{   // the lock is held
    const w = world();
    await w.run({ targets: TARGETS, only: ["pages_show_list"], max_calls: 5 });
    const o = w.ledgerObj(); o.lock = { run_id: "abc", at: T0 - 1000, until: T0 + 100000 }; w.r2.map.set(LEDGER_KEY, JSON.stringify(o));
    const before = w.meta.calls.length;
    const r = await w.run({ targets: TARGETS });
    t("a live lock: 409 \"run lock\" with the time it ends, no call", [r.status, r.json.step, /UTC/.test(r.json.error), w.meta.calls.length - before], [409, "run lock", true, 0]);
    const o2 = w.ledgerObj(); o2.lock = { run_id: "abc", at: T0 - 500000, until: T0 - 100 }; w.r2.map.set(LEDGER_KEY, JSON.stringify(o2));
    const r2 = await w.run({ targets: TARGETS, only: ["pages_show_list"], max_calls: 6 });
    t("an expired lock (a dead run) is taken over", [r2.status, w.ledgerObj().lock], [200, null]);
}
{   // another run takes the lock at the same moment
    const w = world(); w.r2.foreignLock = true;
    const r = await w.run({ targets: TARGETS });
    t("lock race lost: 409, says no Meta call was made, none was", [r.status, r.json.step, /no Meta call was made/.test(r.json.error), w.ops.fetch], [409, "run lock", true, 0]);
}
{   // a stored ledger that is not JSON is never overwritten
    const w = world(); w.r2.map.set(LEDGER_KEY, "{not json");
    const r = await w.run({ targets: TARGETS }); const l = await w.send("ledger", STAFF);
    t("a corrupt ledger object: 500 \"read the ledger\", not overwritten, no call", [r.status, r.json.step, l.status, w.r2.map.get(LEDGER_KEY), w.ops.fetch, w.r2.puts], [500, "read the ledger", 500, "{not json", 0, 0]);
}
{   // no R2 binding
    const w = world(); delete w.env.ASSETS;
    const r = await w.run({ targets: TARGETS });
    t("no R2 binding: 503 naming the storage", [r.status, r.json.step], [503, "ledger storage"]);
}
{   // writes are off unless asked twice
    const w = world();
    const a = await runUntilDone(w, { targets: TARGETS }, 90);            // writes not requested
    const b = await runUntilDone(w, { targets: Object.assign({}, TARGETS, { writesApproved: false }), writes: true }, 90);   // not approved in targets
    t("no write call without writes:true AND writesApproved:true", w.meta.calls.filter((c) => c.method === "POST").length, 0);
    const last = b[b.length - 1];
    t("the blocked reason says writes are not enabled, reads were still finished, and the run says it did not finish", [last.json.problems.some((p) => /writes not enabled/.test(p)), last.json.summary.find((x) => x.permission === "pages_show_list").done || last.json.summary.find((x) => x.permission === "read_insights").done, last.json.ok, last.json.all_done], [true, true, false, false]);
    const lastA = a[a.length - 1];
    t("an unapproved first run reports it the same way", lastA.json.problems.some((p) => /writes not enabled/.test(p)), true);
}
{   // missing write targets are named
    const w = world();
    const only = { only: ["pages_manage_posts"], writes: true, targets: { writesApproved: true, postMessages: ["one", "two"] } };
    const r = await w.run(only);
    t("too few texts for the writes still to make: the run names the missing target and makes no write", [r.json.problems.some((p) => /postMessages \(needs 5 texts, has 2\)/.test(p)), w.meta.calls.filter((c) => c.method === "POST").length], [true, 0]);
}
{   // rate limit: stop, say so, never sleep through a long backoff
    const w = world(); let slept = 0; w.meta.rate = /^GET \/[0-9]+\/published_posts$/;
    const r = await w.run({ targets: TARGETS, only: ["pages_read_engagement"] }, { deps: { sleep: async (ms) => { slept += ms; } } });
    t("a Meta rate limit stops the permission with a clear note, one failure, and a wait instruction", [r.json.problems.some((p) => /rate limited.*code 4.*wait a few minutes, then run again/.test(p)), r.json.summary.find((x) => x.permission === "pages_read_engagement").failures, slept < 5000], [true, 1, true]);
}
{   // Meta answers 200 without JSON body / network error
    const w = world();
    const p = w.meta;
    const realDeps = w.send;
    const r = await w.run({ targets: TARGETS, only: ["instagram_basic"] }, { deps: { fetch: async () => { throw new Error("socket closed for " + CLIENT_TOKEN); } } });
    t("a network failure at the first setup call: 502 with the reason, the token scrubbed", [r.status, /network: socket closed for \[token\]/.test(r.json.error), secretFree(r.text + JSON.stringify(w.ledgerObj()))], [502, true, true]);
    void p; void realDeps;
}
{   // the subrequest budget: a hard request never goes over
    const w = world();
    const r = await w.run({ targets: TARGETS, writes: true, max_calls: CALLS_MAX, pace_ms: 0 });
    t("one request at the largest size: at most CALLS_MAX graph calls and under 46 subrequests in all", [r.json.run.graph_calls <= CALLS_MAX, r.subrequests < 46, r.json.run.stopped !== null || r.json.done_count === 14], [true, true, true]);
    t("a run that stops for its budget says so and the ledger continues where it stopped", [/paused/.test(r.json.run.stopped || ""), w.ledgerObj().stats.pages_show_list.rOk >= 1], [true, true]);
}

{   // review fixes: failures reach the log, a quote after access_token does not break the answer, an unknown write outcome stops
    const w = world(); w.meta.fail = /^GET \/[0-9]+\/insights$/;
    const n0 = logged.length;
    const r = await w.run({ targets: TARGETS, only: ["read_insights"] });
    const lines = logged.slice(n0).join("\n");
    t("the log names the failing call, HTTP status and Meta code, and the problems", [/FAIL read_insights \[page\/insights follows\].*HTTP 400 code 10/.test(lines), /problems: read_insights/.test(lines)], [true, true]);
    const w2 = world(); const f0 = w2.meta;
    const r2 = await w2.run({ targets: TARGETS, only: ["pages_read_engagement"] }, { deps: { fetch: withScopes(async (u, i) => { if (/published_posts/.test(u)) { return { ok: false, status: 400, json: async () => ({ error: { code: 10, message: 'bad access_token=abc" trailing', type: "X" } }), headers: { get: () => null } }; } return w2.ops && (await (async () => ({ ok: true, status: 200, json: async () => (/\/me\?/.test(u) ? { id: CLIENT_PAGE } : /\/app\?/.test(u) ? { id: LEAD_SYNC_APP_ID } : { data: [{ id: "1" }] }), headers: { get: () => null } }))()); }) } });
    t("a quote after access_token= in Meta's text still gives a valid answer with counts", [r2.status, r2.json && r2.json.summary.find((x) => x.permission === "pages_read_engagement").failures], [200, 1]);
    void f0;
    const w3 = world();
    const r3 = await w3.run({ targets: TARGETS, writes: true, only: ["pages_manage_posts"] }, { deps: { fetch: withScopes(async (u, i) => { if (/\/feed$/.test(u)) { throw new Error("timeout"); } return { ok: true, status: 200, json: async () => (/\/me\?/.test(u) ? { id: CLIENT_PAGE } : /\/app\?/.test(u) ? { id: LEAD_SYNC_APP_ID } : { data: [] }), headers: { get: () => null } }; }) } });
    t("a write that times out is reported as outcome UNKNOWN and is not retried", [r3.json.problems.some((p) => /outcome is UNKNOWN/.test(p)), r3.json.calls_this_run.length], [true, 1]);
}

// ============ 4b. igMediaId: the runner finds it itself (nothing public is written by these tests: reads only) ==================================
const NO_MEDIA_ID = (() => { const o = Object.assign({}, TARGETS); delete o.igMediaId; return o; })();
const IG_MEDIA_GET = "GET /" + CLIENT_IG + "/media";
{   // the derived id is used for the media comments read
    const w = world();
    const r1 = await w.run({ targets: NO_MEDIA_ID, only: ["instagram_manage_comments"] });
    const comments = w.meta.calls.filter((c) => /^\/17900000000000099\/comments$/.test(c.path));
    const mediaReads = w.meta.calls.filter((c) => c.method + " " + c.path === IG_MEDIA_GET);
    t("igMediaId not given: the first id of GET /{igId}/media is read once and used for the media comments read", [r1.status, mediaReads.length, comments.length > 0, comments.every((c) => c.auth === "Bearer " + CLIENT_TOKEN)], [200, 1, true, true]);
    t("the derive read is recorded as a counted instagram_basic read with the Page token, and nothing was written", [w.ledgerObj().events.filter((e) => e.type === "call" && e.permission === "instagram_basic" && e.counted && e.ok && e.kind === "read").length, w.meta.calls.filter((c) => c.method === "POST").length], [1, 0]);
    t("the found media id is stored in the ledger as a plain id and shown by the ledger route", [w.ledgerObj().found.igMediaId, (await w.send("ledger", STAFF)).json.found_ids.igMediaId], ["17900000000000099", "17900000000000099"]);
    t("the answer has no problems about targets and no token anywhere", [r1.json.problems.some((p) => /igMediaId|targets are missing/.test(p)), secretFree(r1.text + JSON.stringify(w.ledgerObj()) + logged.join("\n"))], [false, true]);
    const all = await runUntilDone(w, { targets: NO_MEDIA_ID, only: ["instagram_manage_comments"] }, 6);
    t("the media comments reads finish (READS_REQUIRED) on the derived id over the next runs and the ledger counts them", [w.ledgerObj().stats.instagram_manage_comments.rOk >= READS_REQUIRED || w.ledgerObj().stats.instagram_manage_comments.rOk, all.every((r) => r.status === 200)], [true, true]);
}
{   // an id given in the request wins
    const w = world();
    const r = await w.run({ targets: Object.assign({}, NO_MEDIA_ID, { igMediaId: "17900000000000001" }), only: ["instagram_manage_comments"] });
    t("igMediaId given: no media list read is made, the given id is used, nothing is stored as found", [r.status, w.meta.calls.filter((c) => c.method + " " + c.path === IG_MEDIA_GET).length, w.meta.calls.some((c) => c.path === "/17900000000000001/comments"), w.meta.calls.some((c) => c.path === "/17900000000000099/comments"), w.ledgerObj().found.igMediaId], [200, 0, true, false, undefined]);
}
{   // the same run reuses a media read it already made (no second read)
    const w = world();
    const r = await w.run({ targets: NO_MEDIA_ID, only: ["instagram_basic", "instagram_manage_comments"], limit: 3 });
    t("the media list was already read by instagram_basic in this run: it is read once, and its first id is used", [r.status, w.meta.calls.filter((c) => c.method + " " + c.path === IG_MEDIA_GET).length, w.meta.calls.some((c) => c.path === "/17900000000000099/comments")], [200, 1, true]);
}
{   // zero media items: refused with the step, HTTP status, Meta code and item count; nothing invented
    const w = world(); w.meta.media = [];
    const n0 = logged.length;
    const r = await w.run({ targets: NO_MEDIA_ID, only: ["instagram_manage_comments"] });
    const prob = (r.json.problems || []).join(" | ");
    t("0 media items: refused, names the step, HTTP status, Meta code and the item count", [r.status, r.json.ok, /instagram_manage_comments: igMediaId was not given and cannot be found: step "ig\/media \(find igMediaId\)" GET \/\d+\/media -> HTTP 200, Meta code none, 0 items returned/.test(prob)], [200, false, true]);
    t("0 media items: no comments read, no write, the empty read is in the ledger, the permission is BLOCKED", [w.meta.calls.some((c) => /\/comments$/.test(c.path)), w.meta.calls.filter((c) => c.method === "POST").length, w.ledgerObj().events.some((e) => e.type === "call" && e.permission === "instagram_basic" && e.empty === true && e.items === 0), r.json.summary.find((x) => x.permission === "instagram_manage_comments").state.startsWith("BLOCKED"), w.ledgerObj().found.igMediaId], [false, 0, true, true, undefined]);
    t("0 media items: the log says so with the same counts", /REFUSED instagram_manage_comments: igMediaId was not given.*HTTP 200.*0 items returned/.test(logged.slice(n0).join("\n")), true);
}
{   // the media read fails: refused with the status and the code
    const w = world(); w.meta.fail = /^GET \/[0-9]+\/media$/;
    const r = await w.run({ targets: NO_MEDIA_ID, only: ["instagram_manage_comments"] });
    const prob = (r.json.problems || []).join(" | ");
    t("a failed media read: refused with the step, HTTP 400, Meta code 10 and 0 items returned", [r.status, r.json.ok, /step "ig\/media \(find igMediaId\)" GET \/\d+\/media -> HTTP 400, Meta code 10: Fake failure.*\(0 items returned\)/.test(prob)], [200, false, true]);
    t("a failed media read: no comments read, no write, the failure is recorded with its code as a find-an-id failure (_derive), NOT against instagram_basic's failure cap, no token shown", [w.meta.calls.some((c) => /\/comments$/.test(c.path)), w.meta.calls.filter((c) => c.method === "POST").length, w.ledgerObj().failures.filter((f) => f.permission === "_derive").map((f) => [f.httpStatus, f.errorCode]), w.ledgerObj().stats.instagram_basic ? w.ledgerObj().stats.instagram_basic.failed : 0, secretFree(r.text + JSON.stringify(w.ledgerObj()))], [false, 0, [[400, 10]], 0, true]);
}
{   // Meta answers with an id that is not numeric: refused, never used
    const w = world(); w.meta.media = ["abc_def"];
    const r = await w.run({ targets: NO_MEDIA_ID, only: ["instagram_manage_comments"] });
    t("a media id that is not a plain numeric id is refused and never used in an address", [/first id is not a plain numeric id/.test((r.json.problems || []).join(" ")), w.meta.calls.some((c) => /abc_def/.test(c.path)), w.meta.calls.some((c) => /\/comments$/.test(c.path))], [true, false, false]);
}
{   // no Instagram account connected: says so, no read
    const w = world({ noIg: true });
    const r = await w.run({ targets: NO_MEDIA_ID, only: ["instagram_manage_comments"] });
    t("no Instagram account connected: refused with the reason, no media read", [/igId is missing; 0 media read/.test((r.json.problems || []).join(" ")), w.meta.calls.some((c) => /\/media$/.test(c.path))], [true, false]);
}
{   // a request budget too small for the media read pauses instead of failing
    const w = world();
    const r = await w.run({ targets: NO_MEDIA_ID, only: ["instagram_manage_comments"], max_calls: 6 });
    t("budget too small for the media read: paused with a run-again note, no failure, no comments read", [/paused: this request's call budget is used before igMediaId could be read/.test(r.json.run.stopped || ""), r.json.problems.length, w.meta.calls.some((c) => /\/comments$/.test(c.path))], [true, 0, false]);
}

// ============ 4c. every other id the permissions need: testPostId, pageCommentIds, igCommentIds, pagePsid, igsid =================================
// (the fake Meta takes writes; nothing here touches a real account)
const without = (...keys) => { const o = Object.assign({}, TARGETS); for (const k of keys) { delete o[k]; } return o; };
const posted = (w) => w.meta.calls.filter((c) => c.method === "POST");
const problemsOf = (r) => (r.json.problems || []).join(" | ");
const getsTo = (w, re) => w.meta.calls.filter((c) => c.method === "GET" && re.test(c.path));
{   // testPostId
    const w = world();
    const r = await w.run({ targets: without("testPostId"), only: ["pages_read_user_content"] });
    t("testPostId not given: the NEWEST post of GET /{pageId}/published_posts is used (the list came oldest first) and kept in the ledger", [r.status, w.meta.calls.some((c) => c.path === "/" + CLIENT_PAGE + "_301/comments"), w.meta.calls.some((c) => c.path === "/" + CLIENT_PAGE + "_300/comments"), w.ledgerObj().found.testPostId], [200, true, false, CLIENT_PAGE + "_301"]);
    const g = world();
    await g.run({ targets: TARGETS, only: ["pages_read_user_content"] });
    t("testPostId given: no published_posts read is made, the given id is used", [getsTo(g, /published_posts$/).length, g.meta.calls.some((c) => c.path === "/" + CLIENT_PAGE + "_101/comments")], [0, true]);
    const z = world(); z.meta.posts = [];
    const rz = await z.run({ targets: without("testPostId"), only: ["pages_read_user_content"] });
    t("0 published posts: refused with step, HTTP 200, Meta code none, 0 items and what would create the post; no comments read", [/testPostId was not given and cannot be found: step "page\/published_posts \(find testPostId\)" GET \/\d+\/published_posts -> HTTP 200, Meta code none, 0 items returned; the Page has 0 published posts; a real post must be published/.test(problemsOf(rz)), getsTo(z, /\/comments$/).length, posted(z).length], [true, 0, 0]);
    const f = world(); f.meta.fail = /^GET \/[0-9]+\/published_posts$/;
    const rf = await f.run({ targets: without("testPostId"), only: ["pages_read_user_content"] });
    t("a failed published_posts read: refused with HTTP 400, Meta code 10 and 0 items returned", [/testPostId was not given and cannot be found: step "page\/published_posts \(find testPostId\)" GET .* -> HTTP 400, Meta code 10: Fake failure.*\(0 items returned\)/.test(problemsOf(rf)), getsTo(f, /\/comments$/).length], [true, 0]);
}
{   // pageCommentIds
    const w = world();
    const r = await w.run({ targets: without("testPostId", "pageCommentIds"), only: ["pages_manage_engagement"], writes: true });
    const ps = posted(w).map((c) => c.path);
    t("pageCommentIds not given: found from the newest post's comments (testPostId found first) and used by the reply writes; both kept in the ledger", [r.status, ps.length > 0, ps.every((x) => /^\/\d+_40[12]\/comments$/.test(x)), w.ledgerObj().found.pageCommentIds, w.ledgerObj().found.testPostId], [200, true, true, [CLIENT_PAGE + "_401", CLIENT_PAGE + "_402"], CLIENT_PAGE + "_301"]);
    const g = world(); await g.run({ targets: TARGETS, only: ["pages_manage_engagement"], writes: true });
    t("pageCommentIds given: no comments read, the given ids are used", [getsTo(g, /\/comments$/).length, posted(g).length > 0 && posted(g).every((c) => /^\/\d+_20[12]\/comments$/.test(c.path))], [0, true]);
    const z = world(); z.meta.pageComments = [];
    const rz = await z.run({ targets: without("testPostId", "pageCommentIds"), only: ["pages_manage_engagement"], writes: true });
    t("the post has 0 comments: refused with step, HTTP 200, 0 items and \"a real person must comment\"; nothing written", [/pageCommentIds was not given and cannot be found: step "post\/comments \(find pageCommentIds\)" GET \/\d+_301\/comments -> HTTP 200, Meta code none, 0 items returned; the Page post has 0 comments; a real person must comment on it first/.test(problemsOf(rz)), posted(z).length], [true, 0]);
    const f = world(); f.meta.fail = /^GET \/[0-9_]+\/comments$/;
    const rf = await f.run({ targets: without("pageCommentIds"), only: ["pages_manage_engagement"], writes: true });
    t("a failed comments read: refused with HTTP 400, Meta code 10; nothing written", [/pageCommentIds was not given and cannot be found: step "post\/comments \(find pageCommentIds\)".* -> HTTP 400, Meta code 10: Fake failure.*\(0 items returned\)/.test(problemsOf(rf)), posted(f).length], [true, 0]);
    const d = world(); d.meta.posts = [];
    const rd = await d.run({ targets: without("testPostId", "pageCommentIds"), only: ["pages_manage_engagement"], writes: true });
    t("a dependency with no id (0 posts) is named in the refusal of the id that needs it", [/pageCommentIds was not given and cannot be found: it needs testPostId, which cannot be found \(step "page\/published_posts \(find testPostId\)".*0 items returned/.test(problemsOf(rd)), posted(d).length], [true, 0]);
}
{   // igCommentIds
    const w = world();
    const all = await runUntilDone(w, { targets: without("igMediaId", "igCommentIds"), only: ["instagram_manage_comments"], writes: true }, 8);
    const ps = posted(w).map((c) => c.path);
    t("igCommentIds not given: found from the derived media's comments and used by the reply writes (5 writes); kept in the ledger", [ps.length, ps.every((x) => /^\/1790000000000050[12]\/replies$/.test(x)), w.ledgerObj().found.igCommentIds, w.ledgerObj().stats.instagram_manage_comments.wOk], [5, true, ["17900000000000501", "17900000000000502"], 5]);
    const z = world(); z.meta.igComments = [];
    const rz = await runUntilDone(z, { targets: without("igMediaId", "igCommentIds"), only: ["instagram_manage_comments"], writes: true }, 5);
    const last = rz[rz.length - 1];
    t("the media has 0 comments: the reads finish, the write is refused with step, HTTP 200, 0 items and \"a real person must comment\"; nothing written", [/igCommentIds was not given and cannot be found: step "ig media\/comments \(find igCommentIds\)"|igCommentIds was not given and cannot be found: .*0 items returned; the Instagram media has 0 comments; a real person must comment on it first/.test(problemsOf(last)), posted(z).length], [true, 0]);
}
{   // pagePsid
    const w = world();
    const all = await runUntilDone(w, { targets: without("pagePsid"), only: ["pages_messaging"], writes: true }, 8);
    const sent = posted(w).filter((c) => c.path === "/" + CLIENT_PAGE + "/messages");
    t("pagePsid not given: the other person's id from the Page conversations (never the Page's own id) is the message recipient; id and the time of the last inbound message are kept", [sent.length, sent.every((c) => JSON.parse(c.body).recipient.id === "5000000000000777"), w.ledgerObj().found.pagePsid, Number.isFinite(w.ledgerObj().found.pagePsidLastInboundMs)], [5, true, "5000000000000777", true]);
    const g = world(); await runUntilDone(g, { targets: TARGETS, only: ["pages_messaging"], writes: true }, 8);
    t("pagePsid given: the given id is used for every message", posted(g).filter((c) => /\/messages$/.test(c.path)).every((c) => JSON.parse(c.body).recipient.id === TARGETS.pagePsid), true);
    const z = world(); z.meta.convs = [];
    const rz = await runUntilDone(z, { targets: without("pagePsid"), only: ["pages_messaging"], writes: true }, 8);
    t("0 conversations: refused with step, HTTP 200, 0 items and \"a real person must send the Page a message\"; nothing sent", [/pagePsid was not given and cannot be found: step "page\/conversations \(find pagePsid\)" GET \/\d+\/conversations -> HTTP 200, Meta code none, 0 items returned; the Page has 0 conversations; a real person must send the Page a message first/.test(problemsOf(rz[rz.length - 1])), posted(z).length], [true, 0]);
    const o = world(); o.meta.convs = [{ id: "t_9", participants: { data: [{ id: CLIENT_PAGE }, { id: "5000000000000777" }] }, messages: { data: [{ from: { id: "5000000000000777" }, created_time: new Date(T0 - 50 * 3600000).toISOString() }] } }];
    const ro = await runUntilDone(o, { targets: without("pagePsid"), only: ["pages_messaging"], writes: true }, 8);
    t("the last message from that person is 50 hours old: refused, says when the message arrived and that the window is too close to closing; nothing sent", [/pagePsid was not given and cannot be found: .*more than 23 hours ago \(Meta's window is 24 hours; 1 hour is kept as a safety margin\).*a real person must message again first/.test(problemsOf(ro[ro.length - 1])), posted(o).length], [true, 0]);
}
{   // igsid
    const w = world();
    await runUntilDone(w, { targets: without("igsid"), only: ["instagram_manage_messages"], writes: true }, 8);
    const sent = posted(w).filter((c) => c.path === "/" + CLIENT_IG + "/messages");
    t("igsid not given: the other person's id from the Instagram conversations (never the account's own id) is the recipient; kept in the ledger", [sent.length, sent.every((c) => JSON.parse(c.body).recipient.id === "5000000000000888"), w.ledgerObj().found.igsid], [5, true, "5000000000000888"]);
    const z = world(); z.meta.igConvs = [];
    const rz = await runUntilDone(z, { targets: without("igsid"), only: ["instagram_manage_messages"], writes: true }, 8);
    t("0 Instagram conversations: refused with step, HTTP 200, 0 items and \"a real person must send it a direct message\"; nothing sent", [/igsid was not given and cannot be found: step "page\/conversations instagram \(find igsid\)".*0 items returned; the Instagram account has 0 conversations; a real person must send it a direct message first/.test(problemsOf(rz[rz.length - 1])), posted(z).length], [true, 0]);
    const f = world(); f.meta.fail = /^GET \/[0-9]+\/conversations$/;
    const rf = await f.run({ targets: without("igsid"), only: ["instagram_manage_messages"], writes: true });
    t("a failed conversations read stops the run with the step, HTTP 400 and Meta code 10 in the answer; nothing sent", [/HTTP 400 code 10/.test((rf.json.messages || []).join(" ")) || /code 10/.test(problemsOf(rf)), posted(f).length], [true, 0]);
}
{   // nothing secret, no D1 write, no write unless asked
    const w = world();
    const all = await runUntilDone(w, { targets: without("igMediaId", "igCommentIds", "testPostId", "pageCommentIds", "pagePsid", "igsid"), writes: true }, 90);
    const last = all[all.length - 1];
    t("every id missing at once: all 14 permissions reach the full count with writes approved, the found ids are in the ledger, no token anywhere, no D1 write", [last.json.done_count, Object.keys(w.ledgerObj().found).filter((k) => !/LastInbound/.test(k)).sort(), secretFree(all.map((r) => r.text).join("") + JSON.stringify(w.ledgerObj()) + logged.join("\n")), w.ops.d1Writes], [14, ["igCommentIds", "igMediaId", "igsid", "pageCommentIds", "pagePsid", "testPostId"], true, []]);
    const n = world();
    await runUntilDone(n, { targets: without("pageCommentIds", "igCommentIds", "pagePsid", "igsid") }, 8);
    t("writes not requested: ids for writes are never looked for and nothing is written", [posted(n).length, n.meta.calls.some((c) => /participants/.test(c.url))], [0, false]);
}

// ============ 4d. the reads margin is 60: an old ledger made at 25 reads is shown as 25 of 60 and resumes cleanly ===============================
{
    const w = world();
    const stats = {};
    for (const p of PLAN) { stats[p.permission] = { made: 30, failed: 0, rOk: p.reads.length ? 25 : 0, wOk: p.write ? WRITES_REQUIRED : 0, rMade: p.reads.length ? 25 : 0, wMade: p.write ? WRITES_REQUIRED : 0, empty: 0, last: T0, blocked: null, lastFail: null, stepOk: {} }; }
    w.r2.map.set(LEDGER_KEY, JSON.stringify({ v: 1, business: CLIENT, created_at_ms: T0, updated_at_ms: T0, lock: null, stats, events: [], failures: [], runs: [] }));
    t("the required reads per permission is 60 and writes stay 5", [READS_REQUIRED, WRITES_REQUIRED], [60, 5]);
    const led0 = await w.send("ledger", STAFF);
    const row = led0.json.summary.find((x) => x.permission === "pages_read_engagement");
    t("an old ledger with 25 reads loads and shows 25 of 60: not done; only the permissions with no reads (writes only) are at the full count", [led0.status, row.required_reads, row.done_reads, row.done, led0.json.done_count, led0.json.all_done], [200, 60, 25, false, PLAN.filter((p) => !p.reads.length).length, false]);
    const perms = PLAN.filter((p) => p.reads.length).length;
    t("the table says 60r required and 25r done (and 60r+5w / 25r+5w where there are writes), and how many reads are still to make", [/pages_read_engagement\s+60r\s+25r\s/.test(led0.json.table), /pages_messaging\s+60r\+5w\s+25r\+5w\s/.test(led0.json.table), led0.json.table.includes("Still to make: " + perms * 35 + " counted reads and 0 writes")], [true, true, true]);
    t("the answer says how many runs remain (an estimate from the counts) and to run again", [led0.json.runs_remaining >= Math.ceil(perms * 35 / 25), /run it again: about \d+ more runs/.test(led0.json.next_step)], [true, true]);
    const seen = [led0.json.runs_remaining];
    let last = null;
    for (let i = 0; i < 90; i++) { last = await w.run({ targets: TARGETS, writes: true }); seen.push(last.json.runs_remaining); if (last.json.all_done || !last.json.run.graph_calls) { break; } }
    t("the runs resume from the 25 already made: only 35 more reads per permission, 14 of 14 at the end, no write repeated", [last.json.done_count, w.ledgerObj().stats.pages_show_list.rOk, w.ledgerObj().stats.pages_show_list.rMade, w.ledgerObj().stats.pages_manage_posts.wMade, posted(w).length, last.json.runs_remaining], [14, 60, 60, 5, 0, 0]);
    t("the runs remaining never go up while the runs go on and end at 0", [seen.every((v, i) => i === 0 || v <= seen[i - 1]), seen[seen.length - 1]], [true, 0]);
    t("every run stayed inside the request limits", last.subrequests < 50 && last.json.run.graph_calls <= CALLS_MAX, true);
}

// ============ 4e. granted scopes: read for both tokens, recorded as names only, and a permission without its scope is never called or credited =========
const counted = (w) => w.ledgerObj().events.filter((e) => e.type === "call" && e.counted).length;
{   // scopes present
    const w = world();
    const r = await w.run({ targets: TARGETS, only: ["pages_show_list", "pages_read_engagement"], pace_ms: 0 });
    const lg = w.ledgerObj();
    t("both tokens' scopes are read before any counted call and the NAMES are stored in the ledger (14 each, source debug_token)", [lg.scopes.page.names.length, lg.scopes.user.names.length, lg.scopes.page.source, lg.scopes.page.names.includes("pages_manage_posts")], [14, 14, "debug_token", true]);
    t("the ledger route shows them as JSON and in the text format", [(await w.send("ledger", STAFF)).json.scopes.page.count, /Granted scopes, page token: 14 \(pages_show_list/.test((await w.send("ledger", STAFF, undefined, { query: "format=text" })).text), /Granted scopes, user token: 14/.test((await w.send("ledger", STAFF, undefined, { query: "format=text" })).text)], [14, true, true]);
    const dbg = w.meta.calls.filter((c) => c.path === "/debug_token");
    t("debug_token is asked once per token with the app token in the Authorization header; the app secret and the app token never appear in an answer, the ledger or a log", [dbg.length, dbg.every((c) => c.auth === "Bearer " + APP_TOKEN), secretFree(r.text + JSON.stringify(lg) + logged.join("\n")), !(r.text + JSON.stringify(lg) + logged.join("\n")).includes(APP_TOKEN)], [2, true, true, true]);
    t("the scope reads came before the first counted call", w.meta.calls.findIndex((c) => c.path === "/debug_token") < w.meta.calls.findIndex((c) => /published_posts|me\/accounts/.test(c.path)), true);
}
{   // scope absent: refused before any counted call, with the counts and the missing name
    const w = world(); w.meta.scopePage = ALL14.filter((n) => n !== "pages_manage_posts");
    const r = await w.run({ targets: TARGETS, only: ["pages_manage_posts", "pages_read_engagement"], limit: 2, writes: true, pace_ms: 0 });
    const pr = problemsOf(r);
    t("a scope absent from the page token: refused, the message names the permission, the token kind, how many scopes it holds and the missing name", [/pages_manage_posts NOT counted: the page token was granted 13 scopes \(pages_show_list, .*\); pages_manage_posts is absent; no call was made/.test(pr), r.json.ok], [true, false]);
    t("no call was made for it (no /feed write) and the other permission still ran", [posted(w).length, w.meta.calls.some((c) => /published_posts$/.test(c.path))], [0, true]);
    t("the ledger carries the refusal as BLOCKED and the run did not stop for the other permissions", [r.json.summary.find((x) => x.permission === "pages_manage_posts").state.startsWith("BLOCKED"), r.json.summary.find((x) => x.permission === "pages_read_engagement").calls_made > 0], [true, true]);
}
{   // earlier counts made while the scope was absent are shown as not credited
    const w = world(); w.meta.scopePage = ALL14.filter((n) => n !== "instagram_basic");
    const stats = {}; for (const p of PLAN) { stats[p.permission] = { made: 0, failed: 0, rOk: 0, wOk: 0, rMade: 0, wMade: 0, empty: 0, last: 0, blocked: null, lastFail: null, stepOk: {} }; }
    Object.assign(stats.instagram_basic, { made: 25, rOk: 25, rMade: 25 });
    const evs = Array.from({ length: 3 }, (_, i) => ({ type: "call", permission: "instagram_basic", kind: "read", counted: true, ok: true, step: "ig/media", ts: T0 + i }));
    w.r2.map.set(LEDGER_KEY, JSON.stringify({ v: 1, business: CLIENT, created_at_ms: T0, updated_at_ms: T0, lock: null, stats, events: evs, failures: [], runs: [] }));
    const before = (await w.send("ledger", STAFF)).json.summary.find((x) => x.permission === "instagram_basic");
    t("old ledger (no scopes field): loads, 25 reads credited, scopes not read yet", [before.done_reads, before.not_credited_reads, (await w.send("ledger", STAFF)).json.scopes], [25, 0, { page: null, user: null }]);
    const r = await w.run({ targets: TARGETS, only: ["instagram_basic"], pace_ms: 0 });
    const row = r.json.summary.find((x) => x.permission === "instagram_basic");
    t("the scope is absent now: the 25 earlier reads are NOT CREDITED (0 done, 25 not credited), not done, shown in the table, and the history is kept", [row.done_reads, row.not_credited_reads, row.done, /instagram_basic: 25 reads and 0 writes made while the token lacked this scope are NOT CREDITED/.test(r.json.table), w.ledgerObj().events.filter((e) => e.type === "call" && e.permission === "instagram_basic").length], [0, 25, false, true, 3]);
    t("and it made no call for it", w.meta.calls.some((c) => /\/media$|\/stories$/.test(c.path) && c.method === "GET"), false);
    w.meta.scopePage = null;
    const r2 = await w.run({ targets: TARGETS, only: ["instagram_basic"], pace_ms: 0 });
    const row2 = r2.json.summary.find((x) => x.permission === "instagram_basic");
    t("once the token holds the scope the run counts again from 0 credited (the 25 old reads stay not credited)", [row2.not_credited_reads, row2.done_reads > 0, row2.done], [25, true, false]);
}
{   // a user scope missing
    const w = world(); w.meta.scopeUser = ALL14.filter((n) => n !== "business_management");
    const r = await w.run({ targets: TARGETS, only: ["business_management", "pages_show_list"], limit: 2, pace_ms: 0 });
    t("a scope absent from the USER token names the user token and 13 scopes; the user token permission that is held still runs", [/business_management NOT counted: the user token was granted 13 scopes/.test(problemsOf(r)), w.meta.calls.some((c) => c.path === "/me/accounts"), w.meta.calls.some((c) => c.path === "/me/businesses")], [true, true, false]);
}
{   // debug_token fails
    const w = world(); w.meta.debugFail = true;
    const r = await w.run({ targets: TARGETS, pace_ms: 0 });
    t("debug_token failing for the page token: 502, the step, the call, HTTP status, Meta code and item count; nothing counted", [r.status, r.json.step, /GET \/debug_token -> HTTP 400, Meta code 190, 0 items: debug_token refused; no counted call was made/.test(r.json.error), counted(w), r.json.counts.counted_calls], [502, "granted scopes of the page token", true, 0, 0]);
    t("the failure is in the ledger with its code and the app token is nowhere", [w.ledgerObj().failures.some((f) => f.step === "granted scopes of the page token" && f.errorCode === 190 && f.httpStatus === 400), secretFree(r.text + JSON.stringify(w.ledgerObj()) + logged.join("\n"))], [true, true]);
}
{   // the user token: debug_token fails, /me/permissions answers
    const w = world(); w.meta.debugFailUser = true; w.meta.declinedUser = ["read_insights"]; w.meta.scopeUser = ALL14.filter((n) => n !== "read_insights");
    const r = await w.run({ targets: TARGETS, only: ["pages_show_list"], pace_ms: 0 });
    const lg = w.ledgerObj();
    t("user token debug_token failing falls back to /me/permissions: the granted names and the declined names are stored, source says so", [r.status, lg.scopes.user.source, lg.scopes.user.count, lg.scopes.user.declined, lg.scopes.page.source], [200, "me/permissions", 13, ["read_insights"], "debug_token"]);
    const f = world(); f.meta.debugFailUser = true; f.meta.permsFail = true;
    const rf = await f.run({ targets: TARGETS, only: ["pages_show_list"], pace_ms: 0 });
    t("both fail for the user token: 502 naming both calls with status, code and item count; nothing counted", [rf.status, rf.json.step, /GET \/debug_token -> HTTP 400, Meta code 190, 0 items.*fallback GET \/me\/permissions -> HTTP 400, Meta code 100, 0 items/.test(rf.json.error), counted(f)], [502, "granted scopes of the user token", true, 0]);
}
{   // empty scope list, invalid token, no app secret
    const w = world(); w.meta.scopePage = [];
    const r = await w.run({ targets: TARGETS, pace_ms: 0 });
    t("an empty scope list is refused, never accepted silently: 409 names the step and says 0 scopes; nothing counted", [r.status, r.json.step, /EMPTY scope list \(0 scopes, source debug_token\)/.test(r.json.error), counted(w)], [409, "granted scopes of the page token", true, 0]);
    const v = world(); v.meta.debugData = { is_valid: false };
    const rv = await v.run({ targets: TARGETS, pace_ms: 0 });
    t("a token debug_token calls not valid is refused with the step; nothing counted", [rv.status, /is not valid/.test(rv.json.error), counted(v)], [502, true, 0]);
    const n = world({ noAppSecret: true });
    const rn = await n.run({ targets: TARGETS, pace_ms: 0 });
    t("no app secret in the Worker: 409 \"granted scopes\", says which settings are missing, no debug_token call, nothing counted", [rn.status, rn.json.step, /META_APP_ID or SOCIAL_CLIENT_META_APP_ID/.test(rn.json.error), n.meta.calls.some((c) => c.path === "/debug_token"), counted(n)], [409, "granted scopes", true, false, 0]);
}
// ============ 4f. review fixes: stored ids are reused, the 24 hour rule is strict, read only runs find every id, other people's ids are masked ================
const convAt = (hours, extra) => [Object.assign({ id: "t_7", participants: { data: [{ id: CLIENT_PAGE }, { id: "5000000000000777" }] }, messages: { data: [{ from: { id: "5000000000000777" }, created_time: new Date(T0 - hours * 3600000).toISOString() }] } }, extra || {})];
{   // a stored id is used first; a newer post or media (the runner's own) never replaces it
    const w = world();
    await w.run({ targets: without("testPostId"), only: ["pages_read_user_content"], limit: 2 });
    w.meta.posts = [{ id: CLIENT_PAGE + "_999", created_time: new Date(T0 - 1000).toISOString() }, { id: CLIENT_PAGE + "_301", created_time: new Date(T0 - 5 * 3600000).toISOString() }];
    const before = getsTo(w, /published_posts$/).length;
    const r2 = await w.run({ targets: without("testPostId"), only: ["pages_read_user_content"], limit: 2 });
    t("run 2 reuses run 1's testPostId from the ledger: no published_posts read, comments read on the first post, not on the newer one", [getsTo(w, /published_posts$/).length - before, getsTo(w, /_301\/comments$/).length > 1, getsTo(w, /_999\/comments$/).length, w.ledgerObj().found.testPostId], [0, true, 0, CLIENT_PAGE + "_301"]);
    const m = world();
    await m.run({ targets: without("igMediaId"), only: ["instagram_manage_comments"], limit: 2 });
    m.meta.media = ["17900000000000777", "17900000000000099"];
    await m.run({ targets: without("igMediaId"), only: ["instagram_manage_comments"], limit: 2 });
    await m.run({ targets: without("igMediaId"), only: ["instagram_basic"], limit: 3 });
    t("a later run and the ordinary instagram_basic media read never replace the stored igMediaId with the newer (own) media", [m.ledgerObj().found.igMediaId, getsTo(m, /17900000000000777\/comments$/).length], ["17900000000000099", 0]);
}
{   // no time for the person's last message: refused, never used
    const w = world(); w.meta.convs = [{ id: "t_8", participants: { data: [{ id: CLIENT_PAGE }, { id: "5000000000000777" }] }, messages: { data: [{ from: { id: CLIENT_PAGE }, created_time: new Date(T0 - 3600000).toISOString() }] } }];
    const all = await runUntilDone(w, { targets: without("pagePsid"), only: ["pages_messaging"], writes: true }, 8);
    t("no message from that person with a time: refused (step, HTTP 200, 1 item, why), nothing sent, the id is not stored", [/pagePsid was not given and cannot be found: step "page\/conversations \(find pagePsid\)".*HTTP 200, Meta code none, 1 items returned, but none of the last 5 messages of the chosen person says when it arrived.*cannot be proven/.test(problemsOf(all[all.length - 1])), posted(w).length, w.ledgerObj().found.pagePsid], [true, 0, undefined]);
    const v = world(); v.meta.convs = [{ id: "t_8", participants: { data: [{ id: CLIENT_PAGE }, { id: "5000000000000777" }] }, messages: { data: [{ from: { id: "5000000000000777" } }] } }];
    const rv = await runUntilDone(v, { targets: without("pagePsid"), only: ["pages_messaging"], writes: true }, 8);
    t("a message without a created_time is the same refusal", [/cannot be proven/.test(problemsOf(rv[rv.length - 1])), posted(v).length], [true, 0]);
}
{   // the 23 hour boundary
    for (const [label, ms, want] of [["exactly 23 hours", 23 * 3600000, 5], ["23 hours and 1 second", 23 * 3600000 + 1000, 0], ["22 hours 59 minutes", 22 * 3600000 + 59 * 60000, 5], ["24 hours", 24 * 3600000, 0]]) {
        const w = world(); w.meta.convs = [{ id: "t_9", participants: { data: [{ id: CLIENT_PAGE }, { id: "5000000000000777" }] }, messages: { data: [{ from: { id: "5000000000000777" }, created_time: new Date(T0 - ms).toISOString() }] } }];
        const all = await runUntilDone(w, { targets: without("pagePsid"), only: ["pages_messaging"], writes: true }, 8);
        t("last message " + label + " old: " + (want ? "used, 5 messages sent" : "refused, nothing sent"), [posted(w).filter((c) => /\/messages$/.test(c.path)).length, want ? true : /more than 23 hours ago/.test(problemsOf(all[all.length - 1]))], [want, true]);
    }
}
{   // the age is checked again at the send: the clock moves 1 hour between finding the id and sending
    const w = world(); w.meta.convs = [{ id: "t_9", participants: { data: [{ id: CLIENT_PAGE }, { id: "5000000000000777" }] }, messages: { data: [{ from: { id: "5000000000000777" }, created_time: new Date(T0 - 22.5 * 3600000).toISOString() }] } }];
    w.meta.bumpOnPost = 3600000;   // the clock moves 1 hour while the first message is being sent
    const all = await runUntilDone(w, { targets: without("pagePsid"), only: ["pages_messaging"], writes: true }, 8);
    t("the age is checked again at every send: after the first message the clock passes 23 hours, the other 4 are not sent (no call made)", [posted(w).length, all.some((r) => /write NOT sent: the last message from that person arrived .* more than 23 hours before now/.test(problemsOf(r)))], [1, true]);
}
{   // read only runs find the ids the writes will need
    const w = world();
    const r = await w.run({ targets: without("testPostId", "pageCommentIds"), only: ["pages_manage_engagement"] });
    t("read only run: pageCommentIds (and testPostId) are found and kept without any write; the problem still says writes are not enabled", [w.ledgerObj().found.pageCommentIds, posted(w).length, /writes not enabled/.test(problemsOf(r))], [[CLIENT_PAGE + "_401", CLIENT_PAGE + "_402"], 0, true]);
    const p = world();
    const rp = await runUntilDone(p, { targets: without("pagePsid", "igsid"), only: ["pages_messaging", "instagram_manage_messages"] }, 12);
    t("read only run: pagePsid and igsid are found (ids and message times kept), nothing sent", [p.ledgerObj().found.pagePsid, p.ledgerObj().found.igsid, Number.isFinite(p.ledgerObj().found.pagePsidLastInboundMs), posted(p).length], ["5000000000000777", "5000000000000888", true, 0]);
    const z = world(); z.meta.convs = [];
    const rz = await runUntilDone(z, { targets: without("pagePsid"), only: ["pages_messaging"] }, 8);
    t("read only run with 0 conversations says so with the step, counts and the real event, besides \"writes not enabled\"", [/writes not enabled.*pagePsid was not given and cannot be found: step "page\/conversations \(find pagePsid\)".*0 items returned; the Page has 0 conversations/.test(problemsOf(rz[rz.length - 1]))], [true]);
}
{   // no Instagram: step, reason, fixing event
    const w = world({ noIg: true });
    const r = await w.run({ targets: without("igMediaId"), only: ["instagram_manage_comments"] });
    t("no Instagram account: the refusal carries the step, the reason from the connection and what fixes it", [/igMediaId was not given and cannot be found: step "ig\/media \(find igMediaId\)" was not made: the test client has no connected Instagram account \(igId is missing; 0 media read; no Instagram connection row\); connect an Instagram Professional account to the Facebook Page and connect it with the client Connect button/.test(problemsOf(r))], [true]);
}
{   // other people's ids are masked everywhere outside the stored ledger; times are 12 hour Eastern
    const w = world();
    const n0 = logged.length;
    const all = await runUntilDone(w, { targets: without("pagePsid", "igsid"), only: ["pages_messaging", "instagram_manage_messages"], writes: true }, 16);
    const led = await w.send("ledger", STAFF); const txt = await w.send("ledger", STAFF, undefined, { query: "format=text" });
    const shown = all.map((r) => r.text).join("\n") + led.text + txt.text + logged.slice(n0).join("\n");
    t("a person's id (pagePsid, igsid) is shown only as its last 4 digits: not in any run answer, the ledger route (JSON or text) or a log line", [shown.includes("5000000000000777"), shown.includes("5000000000000888"), led.json.found_ids.pagePsid, led.json.found_ids.igsid], [false, false, "...0777", "...0888"]);
    t("the last message time is shown as a 12 hour US Eastern time, never as raw milliseconds", [/^\d{1,2}\/\d{1,2}\/\d{4} \d{1,2}:\d\d:\d\d (AM|PM) E[SD]T$/.test(led.json.found_ids.pagePsidLastInboundEastern), "pagePsidLastInboundMs" in led.json.found_ids], [true, false]);
    t("the full ids stay in the stored ledger inside the Worker (the write step needs them) and the writes used them", [w.ledgerObj().found.pagePsid, posted(w).some((c) => JSON.parse(c.body).recipient && JSON.parse(c.body).recipient.id === "5000000000000777")], ["5000000000000777", true]);
}

{   // which app Meta says each token belongs to: recorded, shown, and a token of another app is never counted
    const w = world();
    const r = await w.run({ targets: TARGETS, only: ["pages_show_list"], limit: 2, pace_ms: 0 });
    const lg = w.ledgerObj(); const txt = (await w.send("ledger", STAFF, undefined, { query: "format=text" })).text; const js = (await w.send("ledger", STAFF)).json.scopes;
    t("correct app: app id, application name, token type, validity and the end time (US Eastern, 12 hour) are recorded for BOTH tokens and shown in the JSON", [js.page.app_id, js.page.application, js.page.type, js.page.is_valid, /^\d{1,2}\/\d{1,2}\/\d{4} \d{1,2}:\d\d:\d\d (AM|PM) E[SD]T$/.test(js.page.expires), js.user.app_id, js.user.type], [LEAD_SYNC_APP_ID, "Apex Lead Sync", "PAGE", true, true, LEAD_SYNC_APP_ID, "USER"]);
    t("and in the text ledger: the app is named as Apex Lead Sync for each token", [/Token, page: app 2636167286809966 \(Apex Lead Sync\) = Apex Lead Sync, type PAGE, valid, ends \d/.test(txt), /Token, user: app 2636167286809966 \(Apex Lead Sync\) = Apex Lead Sync, type USER, valid/.test(txt), counted(w) > 0], [true, true, true]);
    const n = world(); n.meta.debugData = { expires_at: 0 };
    await n.run({ targets: TARGETS, only: ["pages_show_list"], limit: 2, pace_ms: 0 });
    t("a token that never ends says \"never\"", n.ledgerObj().scopes.page.expires_eastern, "never");
}
{   // wrong app
    const w = world(); w.meta.debugData = { app_id: "1239120982113975", application: "Apex Social" };
    const r = await w.run({ targets: TARGETS, pace_ms: 0 });
    const txt = (await w.send("ledger", STAFF, undefined, { query: "format=text" })).text;
    t("a page token of another app: refused with the token kind, its app id and name and the expected app id; no call counted", [r.status, r.json.step, /the page token belongs to app 1239120982113975 \(Apex Social\); expected Apex Lead Sync 2636167286809966; no call is counted for a token that is not that app/.test(r.json.error), counted(w)], [502, "granted scopes of the page token", true, 0]);
    t("the text ledger says so: the app, NOT Apex Lead Sync, and the refusal", [/Token, page: app 1239120982113975 \(Apex Social\) = NOT Apex Lead Sync 2636167286809966, no call is counted/.test(txt), /REFUSED: debug_token says the page token belongs to app 1239120982113975/.test(txt)], [true, true]);
    const uw = world(); uw.meta.debugDataUser = { app_id: "1239120982113975", application: "Apex Social" };
    const ru = await uw.run({ targets: TARGETS, pace_ms: 0 });
    t("a USER token of another app is refused the same way and named as the user token; nothing counted", [ru.status, /the user token belongs to app 1239120982113975 \(Apex Social\); expected Apex Lead Sync 2636167286809966/.test(ru.json.error), counted(uw)], [502, true, 0]);
}
{   // app id missing in the answer
    const w = world(); w.meta.debugData = { app_id: undefined };
    const r = await w.run({ targets: TARGETS, pace_ms: 0 });
    t("debug_token without an app_id: refused, says the app id is missing, 1 item returned, the expected app; no call counted", [r.status, /the page token did not say which app it belongs to \(app_id missing, 1 item returned\); expected Apex Lead Sync 2636167286809966/.test(r.json.error), counted(w)], [502, true, 0]);
    const f = world(); f.meta.debugFail = true;
    const rf = await f.run({ targets: TARGETS, pace_ms: 0 });
    t("debug_token failing: the refusal names the call, HTTP status, Meta code and item count, so the app is unknown and nothing is counted", [rf.status, /GET \/debug_token -> HTTP 400, Meta code 190, 0 items/.test(rf.json.error), counted(f)], [502, true, 0]);
}
// ============ 4g. token_mode "user": every READ uses the Lead Sync user token; the ledger keeps the two kinds apart ==================================
{
    const w = world();
    const readPerms = PLAN.filter((p) => p.reads.length).map((p) => p.permission);
    const results = [];
    for (const perm of readPerms) { results.push(await w.run({ targets: TARGETS, token_mode: "user", only: [perm], limit: 3, pace_ms: 0 })); }
    const reads = w.meta.calls.filter((c) => c.method === "GET" && !["/me", "/app", "/debug_token", "/me/permissions"].includes(c.path));
    t("token_mode user: every read of every read permission was made with the USER token, none with the Page token", [reads.length > 20, reads.every((c) => c.auth === "Bearer " + USER_TOKEN), results.every((r) => r.status === 200 && r.json.problems.length === 0)], [true, true, true]);
    const seenEdge = (re) => reads.some((c) => re.test(c.path));
    t("and that covers each listed edge: published_posts, the Page itself, subscribed_apps, comments, conversations, insights, and the Instagram media, stories, tags and insights",
        [/published_posts$/, new RegExp("^/" + CLIENT_PAGE + "$"), /subscribed_apps$/, /_101\/comments$/, /conversations$/, new RegExp("^/" + CLIENT_PAGE + "/insights$"), new RegExp("^/" + CLIENT_IG + "/media$"), new RegExp("^/" + CLIENT_IG + "/stories$"), new RegExp("^/" + CLIENT_IG + "/tags$"), new RegExp("^/" + CLIENT_IG + "/insights$")].map(seenEdge), Array(10).fill(true));
    t("nothing was written", posted(w).length, 0);
    const led = (await w.send("ledger", STAFF)).json;
    const row = led.summary.find((x) => x.permission === "pages_read_engagement");
    t("the ledger keeps the kinds apart: 3 reads with the user token, 0 with the Page token, shown per permission (reads_user_token, reads_page_token)", [row.reads_user_token, row.reads_page_token, row.done_reads, led.token_mode], [3, 0, 3, "user"]);
    t("every counted call in the ledger says which token kind made it", w.ledgerObj().events.filter((e) => e.type === "call" && e.counted).every((e) => e.tokenKind === "user"), true);
    t("the text ledger says the read mode is the USER token", /Read mode: USER token\. Only reads made with the Lead Sync user token count here/.test((await w.send("ledger", STAFF, undefined, { query: "format=text" })).text), true);
}
{   // page token reads already in the ledger stay in the history, not in the user mode totals
    const w = world();
    const stats = {}; for (const p of PLAN) { stats[p.permission] = { made: 0, failed: 0, rOk: 0, wOk: 0, rMade: 0, wMade: 0, empty: 0, last: 0, blocked: null, lastFail: null, stepOk: {} }; }
    Object.assign(stats.pages_read_engagement, { made: 60, rOk: 60, rMade: 60 });
    w.r2.map.set(LEDGER_KEY, JSON.stringify({ v: 1, business: CLIENT, created_at_ms: T0, updated_at_ms: T0, lock: null, stats, events: [], failures: [], runs: [] }));
    const r = await w.run({ targets: TARGETS, token_mode: "user", only: ["pages_read_engagement"], limit: 2, pace_ms: 0 });
    const row = r.json.summary.find((x) => x.permission === "pages_read_engagement");
    t("an old ledger with 60 Page token reads: in user mode they do not count (2 of 60 done), they are shown as reads_page_token 60, not done", [row.done_reads, row.reads_page_token, row.reads_user_token, row.done], [2, 60, 2, false]);
    const before = w.meta.calls.length;
    const d = await w.run({ targets: TARGETS, only: ["pages_read_engagement"], pace_ms: 0 });
    t("a default mode run counts them as before (done, no counted call)", [d.json.summary.find((x) => x.permission === "pages_read_engagement").done, d.json.run.counted_calls, d.json.token_mode], [true, 0, "default"]);
}
{   // a step Meta refuses for the user token: says which step, path, HTTP status, Meta code and item count
    const w = world(); w.meta.fail = /^GET \/[0-9]+\/subscribed_apps$/;
    const r = await w.run({ targets: TARGETS, token_mode: "user", only: ["pages_read_engagement"], limit: 5, pace_ms: 0 });
    t("refused step: the answer names the step, the path, HTTP 400, Meta code 10 and 0 items, and says it was the USER token", /token_mode user: step "page\/subscribed_apps" GET \/\d+\/subscribed_apps -> HTTP 400, Meta code 10, 0 items returned with the USER token/.test(problemsOf(r)), true);
    t("the failure is in the ledger with the user token kind, and the run stopped there (no piling up)", [w.ledgerObj().failures.filter((f) => f.tokenKind === "user" && f.errorCode === 10).length, r.json.calls_this_run.length], [1, 3]);
}
{   // options and walls
    const w = world();
    const bad = await w.run({ token_mode: "bogus" });
    t("a token_mode that is not user or page is refused with 400", [bad.status, bad.json.step], [400, "check the options"]);
    const n = world({ noLeadRow: true });
    const nr = await n.run({ targets: TARGETS, token_mode: "user" });
    t("token_mode user without a Lead Sync user token: 409, says why, no Meta call", [nr.status, nr.json.step, /needs the Lead Sync user token/.test(nr.json.error), n.ops.fetch], [409, "token_mode user", true, 0]);
    const d = world();
    await d.run({ targets: TARGETS, only: ["pages_read_engagement"], limit: 2, pace_ms: 0 });
    const p = world();
    await p.run({ targets: TARGETS, token_mode: "page", only: ["pages_read_engagement"], limit: 2, pace_ms: 0 });
    t("the default and token_mode page still read with the Page token, exactly as before", [d.meta.calls.filter((c) => /published_posts$/.test(c.path)).every((c) => c.auth === "Bearer " + CLIENT_TOKEN), p.meta.calls.filter((c) => /published_posts$/.test(c.path)).every((c) => c.auth === "Bearer " + CLIENT_TOKEN), d.ledgerObj().token_mode, p.ledgerObj().token_mode], [true, true, "default", "default"]);
}
{   // the scope gate follows the token that is used; writes keep the Page token and stay off unless asked
    const w = world(); w.meta.scopeUser = ALL14.filter((n) => n !== "read_insights");
    const r = await w.run({ targets: TARGETS, token_mode: "user", only: ["read_insights"], limit: 2, pace_ms: 0 });
    t("user mode: the USER token lacks read_insights, so it is refused and named as the user token (13 scopes), no call", [/read_insights NOT counted: the user token was granted 13 scopes/.test(problemsOf(r)), w.meta.calls.some((c) => /insights$/.test(c.path))], [true, false]);
    const d = world(); d.meta.scopeUser = ALL14.filter((n) => n !== "read_insights");
    await d.run({ targets: TARGETS, only: ["read_insights"], limit: 2, pace_ms: 0 });
    t("default mode: the same user scopes do not matter (the Page token holds it), reads happen", d.meta.calls.some((c) => /insights$/.test(c.path)), true);
    const x = world();
    await x.run({ targets: TARGETS, token_mode: "user", only: ["pages_manage_posts"], writes: true, pace_ms: 0 });
    t("a write in user mode still uses the Page token", [posted(x).length > 0, posted(x).every((c) => c.auth === "Bearer " + CLIENT_TOKEN)], [true, true]);
    const f = world();
    await f.run({ targets: without("testPostId"), token_mode: "user", only: ["pages_read_user_content"], limit: 2, pace_ms: 0 });
    t("an id found by the runner in user mode is found with the user token too", [getsTo(f, /published_posts$/).length > 0, getsTo(f, /published_posts$/).every((c) => c.auth === "Bearer " + USER_TOKEN)], [true, true]);
}
// ============ 4h. the app wide rate limit: read the usage headers, stop before the limit, never retry a limit, one ticket per incident ================
const MIN = 60000;
{   // the usage headers are read on every answer and the latest percentages are kept
    const w = world(); w.meta.appUsage = { call_count: 12, total_time: 9, total_cputime: 30 }; w.meta.bucUsage = { "3333333333333333": [{ type: "pages", call_count: 7, total_cputime: 1, total_time: 2, estimated_time_to_regain_access: 0 }] };
    const r = await w.run({ targets: TARGETS, only: ["pages_show_list"], limit: 2, pace_ms: 0 });
    t("the usage headers are read: the highest percentage seen and the latest are in the answer, and the latest is kept in the ledger", [r.json.usage_seen.peak, r.json.usage_seen.last.percent, r.json.guard.last_seen_usage_percent, r.json.usage_seen.stop_at_percent], [{ header: "X-App-Usage", field: "total_cputime", percent: 30 }, 30, 30, 50]);
    t("below 50 percent the run is not stopped", [r.status, r.json.usage_stop, r.json.ok], [200, null, true]);
}
{   // usage at or above 50 percent: stop cleanly with a normal answer
    const w = world(); w.meta.appUsage = { call_count: 55, total_time: 3, total_cputime: 2 };
    const r = await w.run({ targets: TARGETS, pace_ms: 0 });
    t("usage 55 percent on the first answer: a normal 200 answer (not an error), the header, the field and the percentage named, no counted call, one Meta call only", [r.status, r.json.usage_stop && r.json.usage_stop.kind, r.json.usage_stop.header, r.json.usage_stop.field, r.json.usage_stop.percent, r.json.run.counted_calls, w.meta.calls.length], [200, "usage", "X-App-Usage", "call_count", 55, 0, 1]);
    t("it says run again later, and how", /STOPPED before the limit: Meta's X-App-Usage header says call_count is 55 percent \(the runner stops at 50\).*Run again later: the next run is accepted 10 minutes after this one ends, or at once when the usage is under 20 percent/.test(r.json.usage_stop.message), true);
    t("a usage stop is not a failure: ok stays true and no problem is listed, and no ticket is raised", [r.json.ok, r.json.problems.length, w.meta.tickets.length], [true, 0, 0]);
    const e = world(); e.meta.appUsage = { call_count: 10, total_time: 3, total_cputime: 2 }; e.meta.bucUsage = { "3333333333333333": [{ type: "pages", call_count: 62, total_cputime: 1, total_time: 2, estimated_time_to_regain_access: 12 }] };
    const re = await e.run({ targets: TARGETS, pace_ms: 0 });
    t("with Meta's estimated_time_to_regain_access the answer gives the time in US Eastern, 12 hour, and the minutes", [re.json.usage_stop.wait_minutes, /^\d{1,2}\/\d{1,2}\/\d{4} \d{1,2}:\d\d:\d\d (AM|PM) E[SD]T$/.test(re.json.usage_stop.run_again_after_eastern), /Meta estimates access is back at .* \(estimated_time_to_regain_access 12 minutes\)/.test(re.json.usage_stop.message), re.json.usage_stop.header], [12, true, true, "X-Business-Use-Case-Usage"]);
    const m = world(); m.meta.usageAfter = { n: 9, usage: { call_count: 70, total_time: 3, total_cputime: 2 } };
    const rm = await m.run({ targets: TARGETS, only: ["pages_read_engagement"], pace_ms: 0 });
    const made = m.meta.calls.length;
    t("usage rises past 50 in the middle of a run: the run stops at that answer, no further call, a normal 200 answer", [rm.status, rm.json.usage_stop && rm.json.usage_stop.percent, made <= 11, /paused: STOPPED before the limit/.test(rm.json.run.stopped || "")], [200, 70, true, true]);
}
{   // the pace guard: no new run within 10 minutes of the last one unless the usage is under 20 percent
    const w = world(); w.meta.appUsage = { call_count: 25, total_time: 3, total_cputime: 2 };
    await w.run({ targets: TARGETS, only: ["pages_show_list"], limit: 2, pace_ms: 0 });
    const before = w.meta.calls.length;
    const r = await w.run({ targets: TARGETS, only: ["pages_show_list"], limit: 2, pace_ms: 0 });
    t("usage 25 percent: a run straight after is refused with a 429 style answer that names the step, the last run's end, the usage, the rule and the time to retry; no Meta call", [r.status, r.json.step, /The last run ended at .* and the last seen usage was 25 percent \(X-App-Usage call_count\); a new run is accepted 10 minutes after the last one ends unless the usage is under 20 percent\. Retry after .* No Meta call was made\./.test(r.json.error), r.json.retry_after_seconds, w.meta.calls.length - before], [429, "pace guard", true, 600, 0]);
    w.meta.clock = T0 + 10 * MIN + 1000;
    const later = await w.run({ targets: TARGETS, only: ["pages_show_list"], limit: 2, pace_ms: 0 });
    t("10 minutes after the last run ended a new run is accepted", later.status, 200);
    const low = world();   // 4 percent
    await low.run({ targets: TARGETS, only: ["pages_show_list"], limit: 2, pace_ms: 0 });
    const lr = await low.run({ targets: TARGETS, only: ["pages_show_list"], limit: 2, pace_ms: 0 });
    t("usage under 20 percent: the next run may start at once", lr.status, 200);
    const u = world(); u.meta.usageOff = true;
    await u.run({ targets: TARGETS, only: ["pages_show_list"], limit: 2, pace_ms: 0 });
    const ur = await u.run({ targets: TARGETS, only: ["pages_show_list"], limit: 2, pace_ms: 0 });
    t("no usage header from Meta: the usage is not known, so the 10 minute gap applies and the answer says it is not known", [ur.status, /last seen usage was not known \(Meta sent no usage header\)/.test(ur.json.error)], [429, true]);
    t("the hard cap: a run never makes more calls than the hard cap of 60, and max_calls above the per run limit is refused", [CALLS_MAX <= RUN_CALLS_HARD_MAX, RUN_CALLS_HARD_MAX, (await world().run({ max_calls: CALLS_MAX + 1 })).status], [true, 60, 400]);
}
{   // a limit answer: stop the whole run, never retry, say it is app wide and when it ends, ONE ticket per incident
    for (const [code, msg] of [[4, null], [17, null], [32, null], [613, null], [80001, null], [1, "(#1) We will unblock your rate limit in 21 mins"]]) {
        const w = world(); w.meta.rate = /^GET \/[0-9]+\/published_posts$/; w.meta.rateCode = code; if (msg) { w.meta.rateMessage = msg; }
        let slept = 0;
        const r = await w.run({ targets: TARGETS, only: ["pages_read_engagement", "read_insights"], pace_ms: 0 }, { deps: { sleep: async (ms) => { slept += ms; } } });
        t("Meta code " + code + (msg ? " with the unblock text" : "") + ": the whole run stops (the next permission makes no call), the call is never retried, and the answer is a 200 that says so", [r.status, r.json.usage_stop && r.json.usage_stop.rate_limited, getsTo(w, /published_posts$/).length, getsTo(w, /\/insights$/).length, slept < 5000, r.json.ok], [200, true, 1, 0, true, false]);
    }
    const w = world(); w.meta.rate = /^GET \/app$/; w.meta.rateMessage = "(#4) Application request limit reached. We will unblock your rate limit in 21 mins"; w.meta.rateStatus = 403;
    const r = await w.run({ targets: TARGETS, pace_ms: 0 });
    const txt = r.json.usage_stop.message;
    t("the GET /app answer with Meta code 4 (the real incident): the run stops after 2 calls, the message names the step, path, HTTP status, code, says it is app wide, and gives the unblock time and minutes", [r.status, w.meta.calls.length, /STOPPED, rate limited at step "token belongs to Apex Lead Sync": GET \/app -> HTTP 403, Meta code 4: .*unblock your rate limit in 21 mins\. This limit is APP WIDE: real customers' Lead Sync, inbox and publishing share it\. No more calls were made in this run and none are retried; wait a few minutes, then run again: Meta says access returns about .* E[SD]T \(21 minutes\)/.test(txt), r.json.usage_stop.wait_minutes], [200, 2, true, 21]);
    t("ONE ticket for the incident, saying the limit is app wide and the unblock time", [w.meta.tickets.length, /APP WIDE rate limit/.test(w.meta.tickets[0]), /Meta code 4/.test(w.meta.tickets[0]), /unblock time: about .* E[SD]T/.test(w.meta.tickets[0]), /shared with real customers' Lead Sync, inbox and publishing/.test(w.meta.tickets[0]), /One ticket per incident/.test(w.meta.tickets[0]), r.json.ticket], [1, true, true, true, true, true, "one ticket raised for this incident"]);
    t("the incident is in the ledger and shown with its Eastern times", [r.json.guard.incident.ticket_raised, r.json.guard.incident.active, r.json.guard.incident.meta_code, !!r.json.guard.next_run_allowed_eastern], [true, true, 4, true]);
    const before = w.meta.calls.length;
    const again = await w.run({ targets: TARGETS, pace_ms: 0 });
    t("a run during the incident is refused with a 429 style answer (no Meta call, no new ticket)", [again.status, again.json.step, /app wide limit is on \(Meta code 4, the limit is shared with real customers' Lead Sync, inbox and publishing\)/.test(again.json.error), w.meta.calls.length - before, w.meta.tickets.length], [429, "pace guard", true, 0, 1]);
    w.meta.clock = T0 + 22 * MIN; w.meta.rate = null;
    const ok = await w.run({ targets: TARGETS, only: ["pages_show_list"], limit: 2, pace_ms: 0 });
    t("after Meta's time the runner works again and nothing stays blocked", [ok.status, ok.json.usage_stop, ok.json.ok], [200, null, true]);
    w.meta.rate = /^GET \/app$/; w.meta.clock = T0 + 40 * MIN;
    await w.run({ targets: TARGETS, pace_ms: 0 });
    t("a new incident after the first ended raises a new ticket (one per incident, not one per failed run)", w.meta.tickets.length, 2);
    const n = world(); n.meta.rate = /^GET \/app$/;
    const nr = await n.run({ targets: TARGETS, pace_ms: 0 });
    t("a limit is never a server error (no 5xx, so no automatic ticket per failed run)", nr.status < 500, true);
    t("no token and no app secret in the answer, the ticket text or the ledger", secretFree(JSON.stringify(nr.json) + n.meta.tickets.join(" ") + JSON.stringify(n.ledgerObj())), true);
}
{   // a limit in the middle of the scope reads or the fallback: no retry
    const w = world(); w.meta.rate = /^GET \/debug_token$/;
    const r = await w.run({ targets: TARGETS, pace_ms: 0 });
    t("a limit on debug_token: stop, 1 debug_token call only, the /me/permissions fallback is not tried", [r.status, r.json.usage_stop.rate_limited, getsTo(w, /debug_token$/).length, getsTo(w, /permissions$/).length, r.json.run.counted_calls], [200, true, 1, 0, 0]);
}
// ============ 5. static checks ============================================================================================================================
{
    const src = readFileSync(new URL("../worker/social-meta-calls-routes.mjs", import.meta.url), "utf8");
    const idx = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
    t("the routes file never writes to D1 (no INSERT, UPDATE, DELETE, CREATE, ALTER)", /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b\s/.test(src.replace(/\/\/.*$/gm, "").replace(/"[^"]*\b(no INSERT)[^"]*"/g, "")), false);
    t("index.js wires exactly the two routes, POST run and GET ledger, through handleBsMetaCalls", [idx.includes('path === "/api/bs/social/meta-calls/run" && method === "POST"'), idx.includes('path === "/api/bs/social/meta-calls/ledger" && method === "GET"'), (idx.match(/handleBsMetaCalls\(/g) || []).length], [true, true, 2]);
    t("the token is never passed to console.log in the routes file", /console\.log\([^)]*(pageToken|userToken)/.test(src), false);
}
finish();
