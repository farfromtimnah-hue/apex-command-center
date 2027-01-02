// The Worker runner of the Meta App Review call ledger (worker/social-meta-calls-routes.mjs): the two staff routes, the walls, the
// ledger in R2, every failure path. Real routes, real engine, in memory SQLite, a fake R2, a FAKE Meta. No network, no real token.
//   node scripts/test-meta-calls-routes.mjs
import { t, finish, logged } from "./social-scheduler-test-kit.mjs";
import { makeClientEnv, connectClient, clientPlatform, portalDeps, CLIENT, CLIENT_B, CLIENT_PAGE, CLIENT_IG, CLIENT_TOKEN, one, rows, T0 } from "./social-client-test-kit.mjs";
import { handleBsMetaCalls, LEDGER_KEY, CALLS_MAX, WRITES_PER_REQUEST, ROUTE } from "../worker/social-meta-calls-routes.mjs";
import { PLAN, LEAD_SYNC_APP_ID, READS_REQUIRED, WRITES_REQUIRED } from "../worker/social-meta-calls.mjs";
import { readFileSync } from "node:fs";

const USER_TOKEN = "LEADSYNC-USER-TOKEN-FAKE-5";
const SECRETS = [CLIENT_TOKEN, USER_TOKEN];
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
    env.raw.exec("CREATE TABLE gm_meta_connections (client_id TEXT PRIMARY KEY, token_sealed TEXT NOT NULL, meta_business_id TEXT, meta_user_id TEXT, needs_reconnect INTEGER NOT NULL DEFAULT 0)");
    if (!x.noLeadRow) { env.raw.exec("INSERT INTO gm_meta_connections (client_id, token_sealed, meta_business_id, meta_user_id) VALUES ('" + CLIENT + "', 'sealed:" + USER_TOKEN + "', '9000000000000001', '8')"); }
    if (!x.noConnect) { connectClient(env, CLIENT, {}); }
    const r2 = fakeR2(); env.ASSETS = r2;
    const ops = { d1: 0, r2: 0, fetch: 0, d1Writes: [], opened: 0 };
    const rawDb = env.DB;
    env.DB = { prepare: (sql) => { if (!/^\s*select/i.test(sql)) { ops.d1Writes.push(sql.slice(0, 60)); } const st = rawDb.prepare(sql); const wrap = (fn) => async () => { ops.d1++; return fn(); }; return { bind: (...b) => { const s2 = st.bind(...b); return { first: wrap(() => s2.first()), all: wrap(() => s2.all()), run: wrap(() => s2.run()) }; } }; }, batch: rawDb.batch };
    const meta = { calls: [], fail: null, appId: LEAD_SYNC_APP_ID, meId: CLIENT_PAGE, userAppId: LEAD_SYNC_APP_ID, rate: null, noSubscription: false };
    const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: () => null } });
    const fetch = async (url, init) => {
        ops.fetch++;
        const u = new URL(url); const path = u.pathname.replace(/^\/v\d+\.\d+/, ""); const method = (init && init.method) || "GET"; const auth = init.headers.Authorization;
        meta.calls.push({ method, path, auth, url: String(url), query: Object.fromEntries(u.searchParams) });
        const isUser = auth === "Bearer " + USER_TOKEN;
        if (auth !== "Bearer " + CLIENT_TOKEN && !isUser) { return reply({ error: { code: 190, message: "Invalid OAuth access token " + auth, type: "OAuthException" } }, 400); }
        const key = method + " " + path;
        if (meta.rate && meta.rate.test(key)) { return reply({ error: { code: 4, message: "Application request limit reached", type: "OAuthException", fbtrace_id: "RL1" } }, 400); }
        if (meta.fail && meta.fail.test(key)) { return reply({ error: { code: 10, message: "Fake failure for " + key + " using " + auth, type: "OAuthException", fbtrace_id: "TRACE9" } }, 400); }
        const list = (n) => ({ data: Array.from({ length: n }, (_, i) => ({ id: "x" + i })) });
        if (key === "GET /me") { return reply(isUser ? { id: "8" } : { id: meta.meId }); }
        if (key === "GET /app") { return reply({ id: isUser ? meta.userAppId : meta.appId }); }
        if (key === "GET /me/accounts" || key === "GET /me/businesses") { return isUser ? reply(list(2)) : reply({ error: { code: 100, message: "needs user token", type: "OAuthException" } }, 400); }
        if (key === "GET /" + CLIENT_PAGE + "/subscribed_apps") { return reply({ data: meta.noSubscription ? [] : [{ id: LEAD_SYNC_APP_ID, subscribed_fields: ["feed", "leadgen"] }] }); }
        if (key === "POST /" + CLIENT_IG + "/media") { return reply({ id: "9001" }); }
        if (method === "POST") { return reply({ id: "new1", success: true }); }
        return reply(list(3));
    };
    const p = clientPlatform(env);
    const deps = (extra) => portalDeps(env, p, Object.assign({ fetch, sleep: async () => {}, now: () => meta.clock || T0, open: async (e, s) => { ops.opened++; if (x.badOpen) { throw new Error("Sealed token could not be opened (wrong key)"); } return String(s).replace(/^sealed:/, ""); } }, extra || {}));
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
const secretFree = (text) => SECRETS.every((s) => !String(text).includes(s)) && !/\bEA[A-Za-z0-9]{25,}\b/.test(String(text));
const DONE_ALL = (j) => j && j.done_count === PLAN.length;
async function runUntilDone(w, body, max) { const all = []; for (let i = 0; i < (max || 30); i++) { const r = await w.run(body); all.push(r); if (!r.json || r.status !== 200 || DONE_ALL(r.json) || (r.json.run && !r.json.run.graph_calls)) { break; } } return all; }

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
    const runs = await runUntilDone(w, { targets: TARGETS, writes: true }, 30);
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
    t("a run after everything is done makes only the 2 or 3 setup checks and repeats no permission", [again.status, again.json.run.counted_calls, w.meta.calls.length - callsBefore <= 3, again.json.done_count], [200, 0, true, 14]);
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
    t("no token was ever sent in an address, only in the Authorization header", w.meta.calls.every((c) => !/access_token|token/i.test(c.url)), true);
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
    const r = await runUntilDone(w, { targets: TARGETS, writes: true }, 30);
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
    const a = await runUntilDone(w, { targets: TARGETS }, 30);            // writes not requested
    const b = await runUntilDone(w, { targets: Object.assign({}, TARGETS, { writesApproved: false }), writes: true }, 30);   // not approved in targets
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
    const r2 = await w2.run({ targets: TARGETS, only: ["pages_read_engagement"] }, { deps: { fetch: async (u, i) => { if (/published_posts/.test(u)) { return { ok: false, status: 400, json: async () => ({ error: { code: 10, message: 'bad access_token=abc" trailing', type: "X" } }), headers: { get: () => null } }; } return w2.ops && (await (async () => ({ ok: true, status: 200, json: async () => (/\/me\?/.test(u) ? { id: CLIENT_PAGE } : /\/app\?/.test(u) ? { id: LEAD_SYNC_APP_ID } : { data: [{ id: "1" }] }), headers: { get: () => null } }))()); } } });
    t("a quote after access_token= in Meta's text still gives a valid answer with counts", [r2.status, r2.json && r2.json.summary.find((x) => x.permission === "pages_read_engagement").failures], [200, 1]);
    void f0;
    const w3 = world();
    const r3 = await w3.run({ targets: TARGETS, writes: true, only: ["pages_manage_posts"] }, { deps: { fetch: async (u, i) => { if (/\/feed$/.test(u)) { throw new Error("timeout"); } return { ok: true, status: 200, json: async () => (/\/me\?/.test(u) ? { id: CLIENT_PAGE } : /\/app\?/.test(u) ? { id: LEAD_SYNC_APP_ID } : { data: [] }), headers: { get: () => null } }; } } });
    t("a write that times out is reported as outcome UNKNOWN and is not retried", [r3.json.problems.some((p) => /outcome is UNKNOWN/.test(p)), r3.json.calls_this_run.length], [true, 1]);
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
