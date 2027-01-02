// Tests for scripts/meta-call-ledger.mjs against a FAKE Meta server (no real Meta call, no real token).
// Run: node scripts/test-meta-call-ledger.mjs
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { run, PLAN, LEAD_SYNC_APP_ID, TEST_BUSINESS, READS_REQUIRED, WRITES_REQUIRED } from "./meta-call-ledger.mjs";

const PAGE_TOKEN = "EAAFAKEPAGETOKEN0123456789abcdefghijkl", USER_TOKEN = "EAAFAKEUSERTOKEN0123456789abcdefghijkl";
const T = { businessId: TEST_BUSINESS, writesApproved: true, pageId: "111", igId: "222", testPostId: "111_333", pageCommentIds: ["333_1", "333_2"], igMediaId: "444",
    igCommentIds: ["555", "556"], pagePsid: "666", igsid: "777", postMessages: ["p1", "p2", "p3", "p4", "p5"], replyMessages: ["r1", "r2", "r3", "r4", "r5"],
    dmMessages: ["d1", "d2", "d3", "d4", "d5"], igImageUrl: "https://example.test/a.jpg", igCaptions: ["c1", "c2", "c3", "c4", "c5"] };

// ---- fake Meta -------------------------------------------------------------------------------------------------------
function startFake(state) {
    const server = http.createServer((req, res) => {
        const u = new URL(req.url, "http://x");
        let body = ""; req.on("data", (c) => { body += c; });
        req.on("end", () => {
            const auth = req.headers.authorization || "";
            state.hits.push({ method: req.method, path: u.pathname, auth });
            if (u.searchParams.has("access_token")) { state.tokenInUrl = true; }
            if (auth !== "Bearer " + PAGE_TOKEN && auth !== "Bearer " + USER_TOKEN) { return send(res, 400, { error: { message: "Invalid OAuth access token " + auth, type: "OAuthException", code: 190 } }); }
            const isUser = auth === "Bearer " + USER_TOKEN;
            const p = u.pathname.replace(/^\/v27\.0/, "");
            const key = req.method + " " + p;
            if (state.fail && state.fail.test(key)) { return send(res, 400, { error: { message: "Fake failure for " + key + " with " + auth, type: "OAuthException", code: 10, fbtrace_id: "TRACE1" } }); }
            const list = (n) => ({ data: Array.from({ length: n }, (_, i) => ({ id: "x" + i })) });
            if (key === "GET /me") { return send(res, 200, isUser ? { id: "999" } : { id: "111" }); }
            if (key === "GET /app") { return send(res, 200, { id: state.appId || LEAD_SYNC_APP_ID }); }
            if (key === "GET /me/accounts" || key === "GET /me/businesses") { return isUser ? send(res, 200, list(2)) : send(res, 400, { error: { message: "needs user token", code: 100 } }); }
            if (key === "GET /111/subscribed_apps") { return send(res, 200, { data: [{ id: LEAD_SYNC_APP_ID, subscribed_fields: ["feed", "leadgen"] }] }); }
            if (key === "POST /111/subscribed_apps") { state.subFields = JSON.parse(body).subscribed_fields; return send(res, 200, { success: true }); }
            if (key === "POST /222/media") { return send(res, 200, { id: "9001" }); }
            if (state.softFail && key === "POST /111/feed") { return send(res, 200, { success: false }); }
            if (req.method === "POST") { return send(res, 200, { id: "new1", success: true }); }
            if (key === "GET /222/stories" && state.emptyStories) { return send(res, 200, { data: [] }); }
            return send(res, 200, list(3));
        });
    });
    return new Promise((r) => server.listen(0, "127.0.0.1", () => r(server)));
}
function send(res, code, obj) { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); }

// ---- harness ---------------------------------------------------------------------------------------------------------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-test-"));
const targetsFile = path.join(dir, "targets.json"); fs.writeFileSync(targetsFile, JSON.stringify(T));
let n = 0;
async function go(server, extra, envExtra, targetsPath) {
    const ledger = extra.ledger;
    const lines = [], errs = [];
    const code = await run({
        argv: ["--business", TEST_BUSINESS, "--targets", targetsPath || targetsFile, "--ledger", ledger, "--pace-ms", "0", "--writes"].concat(extra.args || []),
        env: Object.assign({ META_LEDGER_GRAPH_BASE: "http://127.0.0.1:" + server.address().port + "/v27.0", META_LEDGER_PAGE_TOKEN: PAGE_TOKEN, META_LEDGER_USER_TOKEN: USER_TOKEN }, envExtra || {}),
        stdout: (s) => lines.push(s), stderr: (s) => errs.push(s), sleep: async () => {}, rateBackoffMs: 0
    });
    return { code, out: lines.join("\n"), err: errs.join("\n") };
}
const readLedger = (f) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const okCalls = (evs, perm, kind) => evs.filter((e) => e.type === "call" && e.permission === perm && e.kind === kind && e.counted && e.ok).length;

// 1. everything passes
{
    const state = { hits: [] }; const server = await startFake(state); const ledger = path.join(dir, "l1.jsonl");
    const r = await go(server, { ledger });
    assert.equal(r.code, 0, r.out + r.err);
    const evs = readLedger(ledger);
    assert.equal(PLAN.length, 14);
    for (const p of PLAN) {
        assert.equal(okCalls(evs, p.permission, "read"), p.reads.length ? READS_REQUIRED : 0, p.permission + " reads");
        assert.equal(okCalls(evs, p.permission, "write"), p.write ? WRITES_REQUIRED : 0, p.permission + " writes");
    }
    assert.ok(r.out.includes("14 of 14 permissions at the full count"), r.out);
    assert.equal(state.subFields, "feed,leadgen", "subscription write repeats the existing fields");
    assert.equal(state.tokenInUrl, undefined, "token never in an address");
    const raw = fs.readFileSync(ledger, "utf8") + r.out + r.err;
    assert.ok(!raw.includes(PAGE_TOKEN) && !raw.includes(USER_TOKEN), "token never stored or printed");
    assert.ok(evs.find((e) => e.type === "call" && e.permission === "pages_show_list").tsEastern.match(/E[SD]T$/), "eastern time recorded");
    assert.ok(evs.every((e) => e.type !== "call" || e.tsUtc.endsWith("UTC")), "utc time recorded");
    const before = state.hits.length;
    // 2. restart: nothing is repeated
    const again = await go(server, { ledger });
    assert.equal(again.code, 0);
    const newHits = state.hits.slice(before).filter((h) => !["/v27.0/me", "/v27.0/app"].includes(h.path));
    assert.equal(newHits.length, 0, "a finished ledger makes no counted calls: " + JSON.stringify(newHits.slice(0, 3)));
    // report mode: no token, no calls
    const rep = []; const rc = await run({ argv: ["--report", "--ledger", ledger], env: {}, stdout: (s) => rep.push(s), stderr: () => {} });
    assert.equal(rc, 0); assert.ok(rep.join("\n").includes("pages_show_list"));
    server.close(); console.log("ok 1-2 all pass, token safe, restart repeats nothing");
}

// 3. a failing endpoint is recorded with code and message, others finish, rerun fixes only that permission
{
    const state = { hits: [], fail: /^GET \/222\/stories$/ }; const server = await startFake(state); const ledger = path.join(dir, "l3.jsonl");
    const r = await go(server, { ledger });
    assert.equal(r.code, 1);
    const evs = readLedger(ledger);
    const fails = evs.filter((e) => e.type === "call" && e.permission === "instagram_basic" && !e.ok);
    assert.ok(fails.length >= 1 && fails[0].errorCode === 10 && fails[0].errorMessage.includes("Fake failure") && fails[0].httpStatus === 400 && fails[0].fbtrace === "TRACE1", JSON.stringify(fails[0]));
    assert.ok(!JSON.stringify(fails).includes(PAGE_TOKEN), "failure text has no token");
    assert.ok(/FAIL instagram_basic \[ig\/stories\] GET \/222\/stories -> HTTP 400 code 10/.test(r.err) && /made \d+, failed \d+/.test(r.err), "failure names call, status, counts: " + r.err);
    assert.ok(evs.some((e) => e.type === "blocked" && e.permission === "instagram_basic"));
    assert.ok(r.out.includes("BLOCKED") && r.out.includes("13 of 14"), r.out);
    assert.equal(okCalls(evs, "pages_messaging", "read"), READS_REQUIRED, "other permissions unaffected");
    // fix the endpoint, restart: only instagram_basic makes counted calls
    state.fail = null; const before = state.hits.length;
    const fixed = await go(server, { ledger });
    assert.equal(fixed.code, 0, fixed.out + fixed.err);
    const paths = new Set(state.hits.slice(before).map((h) => h.path).filter((p) => !["/v27.0/me", "/v27.0/app"].includes(p)));
    assert.deepEqual([...paths].every((p) => p.startsWith("/v27.0/222")), true, "restart only touched the unfinished permission: " + [...paths].join(","));
    assert.equal(okCalls(readLedger(ledger), "instagram_basic", "read"), READS_REQUIRED);
    server.close(); console.log("ok 3 failure recorded, stop early, restart finishes only the short permission");
}

// 4. a non test business is refused before any call or token use
{
    const state = { hits: [] }; const server = await startFake(state); const ledger = path.join(dir, "l4.jsonl");
    const errs = []; let code = await run({ argv: ["--business", "some-real-client", "--targets", targetsFile, "--ledger", ledger], env: { META_LEDGER_PAGE_TOKEN: PAGE_TOKEN, META_LEDGER_GRAPH_BASE: "http://127.0.0.1:" + server.address().port + "/v27.0" }, stdout: () => {}, stderr: (s) => errs.push(s) });
    assert.equal(code, 2); assert.ok(errs.join("").includes("not allowed")); assert.equal(state.hits.length, 0); assert.ok(!fs.existsSync(ledger));
    // targets file naming another business is refused too
    const other = path.join(dir, "other.json"); fs.writeFileSync(other, JSON.stringify(Object.assign({}, T, { businessId: "real-client-9" })));
    const r2 = await go(server, { ledger }, {}, other); assert.equal(r2.code, 2); assert.equal(state.hits.length, 0);
    // a token of the wrong Page, and of the wrong app, are refused
    const wrongPage = path.join(dir, "wp.json"); fs.writeFileSync(wrongPage, JSON.stringify(Object.assign({}, T, { pageId: "123" })));
    const r3 = await go(server, { ledger: path.join(dir, "l4b.jsonl") }, {}, wrongPage); assert.equal(r3.code, 2); assert.ok(r3.err.includes("different Page"));
    const st2 = { hits: [], appId: "1234" }; const s2 = await startFake(st2);
    const r4 = await go(s2, { ledger: path.join(dir, "l4c.jsonl") }); assert.equal(r4.code, 2); assert.ok(r4.err.includes("not Apex Lead Sync"));
    assert.ok(!st2.hits.some((h) => !["/v27.0/me", "/v27.0/app"].includes(h.path)), "no counted call after a refused app");
    // ledger inside the repo refused; token in an argument refused; no token refused
    const r5 = await run({ argv: ["--business", TEST_BUSINESS, "--targets", targetsFile, "--ledger", path.resolve("scripts/x.jsonl")], env: { META_LEDGER_PAGE_TOKEN: PAGE_TOKEN }, stdout: () => {}, stderr: () => {} }); assert.equal(r5, 2);
    const r6 = await run({ argv: ["--business", TEST_BUSINESS, PAGE_TOKEN], env: {}, stdout: () => {}, stderr: () => {} }); assert.equal(r6, 2);
    const r7 = await run({ argv: ["--business", TEST_BUSINESS, "--targets", targetsFile, "--ledger", path.join(dir, "l4d.jsonl")], env: { META_LEDGER_GRAPH_BASE: "http://127.0.0.1:" + server.address().port + "/v27.0" }, stdout: () => {}, stderr: () => {} }); assert.equal(r7, 2);
    const r8 = await run({ argv: ["--business", TEST_BUSINESS, "--targets", targetsFile, "--ledger", path.join(dir, "l4e.jsonl")], env: { META_LEDGER_PAGE_TOKEN: PAGE_TOKEN, META_LEDGER_GRAPH_BASE: "https://evil.example.com/v27.0" }, stdout: () => {}, stderr: () => {} }); assert.equal(r8, 2);
    server.close(); s2.close(); console.log("ok 4 non test business, wrong page, wrong app, repo ledger, token argument, missing token, foreign base all refused");
}

// 5. writes only when asked, empty list flagged, first batch limit, user token missing is recorded
{
    const state = { hits: [], emptyStories: true }; const server = await startFake(state); const ledger = path.join(dir, "l5.jsonl");
    const r = await go(server, { ledger, args: ["--only", "pages_manage_posts,instagram_basic,pages_show_list", "--limit-per-permission", "3"] });
    const evs = readLedger(ledger);
    assert.equal(okCalls(evs, "instagram_basic", "read"), 3, "first batch of 3");
    assert.ok(r.err.includes("EMPTY instagram_basic [ig/stories]") && r.out.includes("EMPTY:"), "empty list is never silent");
    // no --writes: writes blocked, none sent
    const led6 = path.join(dir, "l6.jsonl"); const before = state.hits.length;
    const errs = []; const code = await run({ argv: ["--business", TEST_BUSINESS, "--targets", targetsFile, "--ledger", led6, "--pace-ms", "0", "--only", "pages_manage_posts"], env: { META_LEDGER_GRAPH_BASE: "http://127.0.0.1:" + server.address().port + "/v27.0", META_LEDGER_PAGE_TOKEN: PAGE_TOKEN }, stdout: () => {}, stderr: (s) => errs.push(s), sleep: async () => {} });
    assert.equal(code, 1); assert.ok(!state.hits.slice(before).some((h) => h.method === "POST"), "no write without --writes");
    assert.ok(readLedger(led6).some((e) => e.type === "blocked" && e.reason.includes("writes not enabled")));
    // page token standing in for the user token: Meta refuses, recorded with code, stopped at the first call
    const led7 = path.join(dir, "l7.jsonl"); const r7 = await go(server, { ledger: led7, args: ["--only", "pages_show_list"] }, { META_LEDGER_USER_TOKEN: "" });
    const f7 = readLedger(led7).filter((e) => e.type === "call" && e.permission === "pages_show_list");
    assert.equal(f7.length, 1); assert.equal(f7[0].ok, false); assert.equal(f7[0].errorCode, 100); assert.equal(f7[0].tokenKind, "page");
    // a missing target is said plainly
    const partial = path.join(dir, "partial.json"); const t2 = Object.assign({}, T, { postMessages: ["only one"] }); fs.writeFileSync(partial, JSON.stringify(t2));
    const led8 = path.join(dir, "l8.jsonl"); const r8 = await go(server, { ledger: led8, args: ["--only", "pages_manage_posts"] }, {}, partial);
    assert.equal(r8.code, 1); assert.ok(readLedger(led8).some((e) => e.type === "blocked" && e.reason.includes("postMessages")));
    server.close(); console.log("ok 5 first batch, empty flagged, writes gated, page token fallback recorded, missing target named");
}
{
    const state = { hits: [], softFail: true }; const server = await startFake(state); const ledger = path.join(dir, "l9.jsonl");
    const r = await go(server, { ledger, args: ["--only", "pages_manage_posts"] });
    const f = readLedger(ledger).filter((e) => e.type === "call" && e.permission === "pages_manage_posts");
    assert.equal(r.code, 1); assert.equal(f.length, 1); assert.equal(f[0].ok, false); assert.ok(f[0].errorMessage.includes("success:false"));
    const u = await go(server, { ledger: path.join(dir, "l10.jsonl"), args: ["--only", "nope"] }); assert.equal(u.code, 2);
    server.close(); console.log("ok 6 success:false is a failure, unknown --only refused");
}
fs.rmSync(dir, { recursive: true, force: true });
console.log("ALL PASS");
