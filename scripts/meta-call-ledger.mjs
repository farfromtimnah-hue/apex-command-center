#!/usr/bin/env node
// Meta call ledger for Apex Lead Sync (app 2636167286809966), written 2027-01-01.
//
// WHAT IT DOES
//   For each of the 14 social permissions of the call plan it makes 25 successful READ calls and 5 successful WRITE
//   calls (where the plan has that kind; the numbers are the plan's own safety margin, not Meta's number), keeps a
//   ledger file (JSON lines, outside the repo), and prints a one screen table: permission, required, done, made,
//   failed, last call. It is paced, restartable (counts come from the ledger, a finished permission is never
//   repeated) and stops a permission early on errors so failures are not piled up.
//
// NOT RUN AGAINST META YET. Tested only against a fake Meta server (scripts/test-meta-call-ledger.mjs).
//   Every endpoint below is taken from the plan (code-reports/apex-meta-call-counter-lessons-and-call-plan-2027-01-01.md)
//   and the Worker code; which calls Meta COUNTS for each permission is UNPROVEN.
//
// WALLS
//   - Only the business test-client-temp-001 is allowed (--business and the targets file must both say it). Any other id
//     is refused before any token is read or any call is made.
//   - Writes happen only with --writes AND "writesApproved": true in the targets file, only on ids and texts named in the
//     targets file (Apex's own Page, Instagram account, test post, test comments, test recipients). Nothing is invented.
//   - The token must belong to the Apex test Page named in the targets file (GET /me id is compared) and to the app
//     Apex Lead Sync (GET /app id is compared). Either mismatch refuses the run (fail closed).
//
// HOW THE TOKEN IS SUPPLIED (the script never prints it and never writes it to the ledger)
//   It is read ONLY from environment variables, never from an argument, a file or the ledger:
//     META_LEDGER_PAGE_TOKEN   required. The Page token of the test client's connection made through the Lead Sync
//                              client Connect button (a token of the app Apex Lead Sync, NOT an Apex Social system user token).
//     META_LEDGER_USER_TOKEN   optional. A user token of the same app, used for pages_show_list (GET /me/accounts) and
//                              business_management (GET /me/businesses). Without it those two use the Page token, which Meta may
//                              refuse (UNPROVEN); the ledger records which token kind each call used.
//   The Worker seals the Page token (social_connection.sealed_token) and drops the user token after Connect, so the main
//   session gets it through an approved path (for example Nicole's own Graph API Explorer or a fresh Connect run by her), then:
//     read -rs META_LEDGER_PAGE_TOKEN   (paste, press Return; nothing is shown and nothing enters shell history)
//     export META_LEDGER_PAGE_TOKEN
//     node scripts/meta-call-ledger.mjs --business test-client-temp-001 --targets ~/code-reports/meta-call-targets.json --writes
//   or, from her clipboard without printing it:  META_LEDGER_PAGE_TOKEN="$(pbpaste)" node scripts/meta-call-ledger.mjs ...
//   The script deletes the variables from its own environment after reading them, sends the token only in the
//   Authorization header (never in an address), and scrubs it from every message it prints or stores.
//
// TARGETS FILE (JSON, kept outside the repo; ids are digits, "123_456" allowed for post and comment ids)
//   { "businessId": "test-client-temp-001", "writesApproved": true,
//     "pageId": "...", "igId": "...", "testPostId": "...", "pageCommentIds": ["..."], "igMediaId": "...",
//     "igCommentIds": ["..."], "pagePsid": "...", "igsid": "...", "businessPortfolioId": "(optional)",
//     "postMessages": [5 texts], "replyMessages": [5 texts], "dmMessages": [5 texts],
//     "igImageUrl": "https://...", "igCaptions": [5 texts] }
//
// RUN FLAGS
//   --business ID  (required, must be test-client-temp-001)   --targets FILE   --ledger FILE   --writes
//   --pace-ms N (default 1500, with jitter)   --limit-per-permission N (stop a permission after N counted calls THIS run,
//   for the plan's small first batch of 3)   --only perm1,perm2   --report (print the table from the ledger, no calls, no token)
//   --skip-app-check (records that the app id was not checked)   --allow-more-failures (lift the 5 failures per permission cap)
// EXIT CODES  0 every permission done, 1 something blocked or unfinished, 2 refused.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TEST_BUSINESS, LEAD_SYNC_APP_ID, DEFAULT_GRAPH_BASE, READS_REQUIRED, WRITES_REQUIRED, PLAN, Stats, makeScrub, utcText, easternText, isDone, table, graph, validateTargets, runPermissions } from "../worker/social-meta-calls.mjs";

// The plan, the counting, the table and the engine live in worker/social-meta-calls.mjs (one copy, shared with the Worker runner).
export { TEST_BUSINESS, LEAD_SYNC_APP_ID, READS_REQUIRED, WRITES_REQUIRED, PLAN, table, makeScrub, utcText, easternText };

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_LEDGER = "/Users/nicolel/code-reports/meta-call-ledger-2027-01-01.jsonl";

// ---- the ledger: JSON lines, append only, counts rebuilt from the file ---------------------------------------------------
class Ledger extends Stats {
    constructor(file, scrub, now) {
        super();
        this.file = file; this.scrub = scrub; this.now = now; this.lock = file + ".lock";
        if (fs.existsSync(file)) {
            for (const line of fs.readFileSync(file, "utf8").split("\n")) {
                if (!line.trim()) { continue; }
                let ev; try { ev = JSON.parse(line); } catch (e) { throw new Error("ledger line is not JSON (" + file + "); refusing to continue so no count is lost"); }
                this.apply(ev);
            }
        }
    }
    add(ev) {
        const ts = this.now();
        const full = Object.assign({ ts, tsUtc: utcText(ts), tsEastern: easternText(ts) }, ev);
        for (const k of Object.keys(full)) { if (typeof full[k] === "string") { full[k] = this.scrub(full[k]); } }
        fs.appendFileSync(this.file, JSON.stringify(full) + "\n");
        this.apply(full);
    }
    release() { try { fs.unlinkSync(this.lock); } catch (e) { /* already gone */ } }
}

// ---- running ----------------------------------------------------------------------------------------------------------
function parseArgs(argv) {
    const o = { paceMs: 1500 }; const bad = [];
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i], nxt = () => argv[++i];
        if (/^EA[A-Za-z0-9]{20,}/.test(a)) { bad.push("a token-looking argument was given; tokens come only from the environment"); continue; }
        if (a === "--business") { o.business = nxt(); } else if (a === "--targets") { o.targets = nxt(); } else if (a === "--ledger") { o.ledger = nxt(); }
        else if (a === "--writes") { o.writes = true; } else if (a === "--report") { o.report = true; } else if (a === "--skip-app-check") { o.skipApp = true; }
        else if (a === "--allow-more-failures") { o.moreFailures = true; } else if (a === "--pace-ms") { o.paceMs = Number(nxt()); }
        else if (a === "--limit-per-permission") { o.limit = Number(nxt()); } else if (a === "--only") { o.only = String(nxt()).split(",").filter(Boolean); }
        else { bad.push("unknown argument " + a); }
    }
    if (!Number.isFinite(o.paceMs) || o.paceMs < 0) { bad.push("--pace-ms must be a number of 0 or more"); }
    if (o.limit !== undefined && !(o.limit >= 1)) { bad.push("--limit-per-permission must be 1 or more"); }
    return { o, bad };
}

export async function run(opts) {
    const argv = opts.argv || [], env = opts.env || process.env;
    const out = opts.stdout || ((s) => process.stdout.write(s + "\n")), err = opts.stderr || ((s) => process.stderr.write(s + "\n"));
    const now = opts.now || (() => Date.now()), sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const { o, bad } = parseArgs(argv);
    const refuse = (why) => { err("REFUSED: " + makeScrub([env.META_LEDGER_PAGE_TOKEN, env.META_LEDGER_USER_TOKEN])(why)); return 2; };
    if (bad.length) { return refuse(bad.join("; ")); }
    if (o.only) { const unknown = o.only.filter((n) => !PLAN.some((p) => p.permission === n)); if (unknown.length) { return refuse("--only names no permission: " + unknown.join(",")); } }

    const ledgerFile = path.resolve(o.ledger || DEFAULT_LEDGER);
    const rel = path.relative(REPO_ROOT, ledgerFile);
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) { return refuse("the ledger must live outside the repo (" + REPO_ROOT + ")"); }

    // report only: no token, no network
    if (o.report) {
        if (!fs.existsSync(ledgerFile)) { return refuse("no ledger at " + ledgerFile); }
        out(table(new Ledger(ledgerFile, makeScrub([]), now))); return 0;
    }

    // wall 1: the business, before anything else (no token read, no call)
    if (o.business !== TEST_BUSINESS) { return refuse("business " + JSON.stringify(o.business) + " is not allowed; the only business allowed is " + TEST_BUSINESS); }
    if (!o.targets) { return refuse("--targets FILE is required"); }
    let targets;
    try { targets = JSON.parse(fs.readFileSync(path.resolve(o.targets), "utf8")); } catch (e) { return refuse("targets file unreadable or not JSON"); }
    if (!targets || targets.businessId !== TEST_BUSINESS) { return refuse("targets file businessId must be " + TEST_BUSINESS); }
    const tBad = validateTargets(targets); if (tBad) { return refuse("targets file: " + tBad); }
    const writesOn = !!o.writes && targets.writesApproved === true;

    // graph base: Meta only; a local address is allowed for the fake server test
    const base = String(env.META_LEDGER_GRAPH_BASE || DEFAULT_GRAPH_BASE).replace(/\/+$/, "");
    if (base !== DEFAULT_GRAPH_BASE && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(base)) { return refuse("META_LEDGER_GRAPH_BASE may only be a local address (tests)"); }

    // the token: environment only, removed from the environment at once
    const pageToken = env.META_LEDGER_PAGE_TOKEN || "", userToken = env.META_LEDGER_USER_TOKEN || "";
    if (env === process.env) { delete process.env.META_LEDGER_PAGE_TOKEN; delete process.env.META_LEDGER_USER_TOKEN; }
    if (!pageToken) { return refuse("META_LEDGER_PAGE_TOKEN is not set (see the script header for how the token is supplied)"); }
    const scrub = makeScrub([pageToken, userToken]);

    let led;
    const lockFile = ledgerFile + ".lock";
    try { fs.writeFileSync(lockFile, String(process.pid), { flag: "wx" }); } catch (e) { return refuse(e && e.code === "EEXIST" ? "another run holds " + lockFile + " (delete it only if no run is active)" : "cannot create " + lockFile + " (does the ledger folder exist?)"); }
    try { led = new Ledger(ledgerFile, scrub, now); } catch (e) { try { fs.unlinkSync(lockFile); } catch (x) { /* gone */ } return refuse(e.message); }
    const onSignal = () => { led.release(); process.exit(1); };
    process.once("SIGINT", onSignal); process.once("SIGTERM", onSignal);
    const ctx = { base, fetch: opts.fetch || fetch, timeoutMs: opts.timeoutMs || 15000 };
    const problems = [];
    try {
        led.add({ type: "run_start", businessId: TEST_BUSINESS, app: "Apex Lead Sync " + LEAD_SYNC_APP_ID, writes: writesOn, paceMs: o.paceMs, limit: o.limit || null, userTokenGiven: !!userToken });
        const pause = async () => { if (o.paceMs > 0) { await sleep(Math.round(o.paceMs * (0.7 + Math.random() * 0.6))); } };

        const setup = async (step, token, kind, pth, params) => {
            const r = await graph(ctx, token, "GET", pth, params);
            led.add({ type: "call", permission: "_setup", kind: "setup", counted: false, step, method: "GET", endpoint: pth, tokenKind: kind, ok: r.ok, httpStatus: r.status, errorCode: r.ok ? null : r.code, errorMessage: r.ok ? null : r.message });
            await pause(); return r;
        };
        // wall 2: the token is the Apex test Page's, of the app Apex Lead Sync (fail closed)
        const me = await setup("token belongs to the test Page", pageToken, "page", "/me", { fields: "id" });
        if (!me.ok) { err("REFUSED: GET /me with the Page token -> HTTP " + me.status + " code " + me.code + ": " + scrub(me.message)); return 2; }
        if (String(me.data.id) !== String(targets.pageId)) { return refuse("the Page token belongs to a different Page than pageId in the targets file (no calls made with it)"); }
        for (const [kind, tok] of [["page", pageToken], ["user", userToken]]) {
            if (!tok) { continue; }
            if (o.skipApp) { led.add({ type: "note", note: "app id check skipped for the " + kind + " token (--skip-app-check)" }); continue; }
            const app = await setup("token belongs to Apex Lead Sync", tok, kind, "/app", { fields: "id" });
            if (!app.ok) { err("REFUSED: GET /app with the " + kind + " token -> HTTP " + app.status + " code " + app.code + ": " + scrub(app.message) + " (use --skip-app-check only after checking the app another way)"); return 2; }
            if (String(app.data.id) !== LEAD_SYNC_APP_ID) { return refuse("the " + kind + " token belongs to app " + app.data.id + ", not Apex Lead Sync " + LEAD_SYNC_APP_ID + " (Apex Social admin tokens do not fill the Lead Sync counter)"); }
        }

        const res = await runPermissions({ led, targets, tokens: { page: pageToken, user: userToken }, writesOn, only: o.only, limit: o.limit, moreFailures: o.moreFailures, ctx, scrub,
            err, pause, sleep, rateBackoffMs: opts.rateBackoffMs });
        problems.push(...res.problems);
        led.add({ type: "run_end", problems: problems.length });
        out(table(led));
        const allDone = PLAN.every((p) => isDone(led, p));
        return allDone && !problems.length ? 0 : 1;
    } finally { led.release(); process.removeListener("SIGINT", onSignal); process.removeListener("SIGTERM", onSignal); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    run({ argv: process.argv.slice(2) }).then((code) => { process.exitCode = code; }, (e) => { process.stderr.write("FAILED: " + String(e && e.message).slice(0, 300) + "\n"); process.exitCode = 1; });
}
