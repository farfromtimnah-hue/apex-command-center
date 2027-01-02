// Staff routes that run the Meta App Review API calls from INSIDE the Worker, for the test client ONLY, and keep the call ledger.
//
//   POST /api/bs/social/meta-calls/run      one bounded batch of the plan's calls, then the ledger table (JSON)
//   GET  /api/bs/social/meta-calls/ledger   the ledger: JSON with a one screen table (add ?format=text for the table alone)
//
// WHY INSIDE THE WORKER: the tokens are stored sealed (tokenSeal) and only this Worker can open them. Nothing here returns,
// logs or stores a token. The plan, the engine and the table are worker/social-meta-calls.mjs (shared with the local script).
//
// WALLS (each one answers with its step name and why; see the header of social-meta-calls.mjs):
//   staff login (authenticate + bsIsStaff); the business must be test-client-temp-001 (checked before the database is touched);
//   writes only with writes:true AND targets.writesApproved true, on ids and texts in the request; GET /me must be the test Page and
//   GET /app must be Apex Lead Sync before the first counted call; the run lock is saved before the first call (no call without a ledger).
//
// TOKENS: the Page token is the sealed token of the test client's Facebook connection (social_connection, token_kind page, made by the
// client Connect button on Apex Lead Sync). The business's Lead Sync USER token is the sealed token of the lead ads connection
// (gm_meta_connections.token_sealed for the same client id); it serves pages_show_list and business_management. If it is missing or
// cannot be opened the run says so and those two permissions use the Page token (which Meta may refuse: UNPROVEN), recorded as such.
//
// LEDGER STORAGE: ONE small JSON object in the existing R2 bucket ASSETS, key "meta-call-ledger/test-client-temp-001.json".
//   - No D1 schema change, no migration, and no D1 write at all (this file only READS two rows). R2 is not counted by the D1 write cap.
//   - Small: counts per permission plus the last 400 calls and the last 100 failures (about 200 KB at most).
//   - Private: no route serves an ASSETS key that a request names; objects are served only by the key a database row holds.
//   - Restartable: counts come from this object; a finished permission is never repeated.
//   - R2 has no compare and swap here, so a run takes a lock (runId + expiry) inside the object, saves it, reads it back and
//     continues only if its own runId is there. Two clicks at once: the one whose lock was overwritten stops with a 409.
//
// LIMITS: at most 30 Graph calls and 6 writes per request, at most 12 ledger saves (about 47 subrequests with the 5 database and
// storage reads, under the Worker's 50). Run it again to continue from the ledger. Paced (400 ms) and it stops a permission at the
// first Meta rate limit ("wait a few minutes, then run again"), so it never sleeps through a long backoff.
//
//   deps = { authenticate, bsIsStaff, jsonOk, jsonErr, jsonErr2, open, fetch, now?, sleep?, cors? }

import { remaining, TEST_BUSINESS, LEAD_SYNC_APP_ID, DEFAULT_GRAPH_BASE, PLAN, Stats, makeScrub, utcText, easternText, isDone, table, summaryRows, graph, validateTargets, runPermissions, haltOf, trackUsage, USAGE_FREE_PCT, USAGE_STOP_PCT, PACE_MS, RUN_CALLS_HARD_MAX } from "./social-meta-calls.mjs";
import { SOCIAL_CLIENT_BUSINESSES } from "./social-business.mjs";
import { clientMetaApp } from "./social-meta.mjs";

export const LEDGER_KEY = "meta-call-ledger/" + TEST_BUSINESS + ".json";
export const ROUTE = "/api/bs/social/meta-calls";
export const LOCK_MS = 180000;
export const CALLS_DEFAULT = 24, CALLS_MAX = 28, WRITES_PER_REQUEST = 6, SAVE_EVERY = 5, SAVES_MAX = 9, PACE_DEFAULT = 400;
if (CALLS_MAX > RUN_CALLS_HARD_MAX) { throw new Error("CALLS_MAX must never exceed the hard cap of " + RUN_CALLS_HARD_MAX + " calls per run"); }
const EVENTS_KEEP = 400, FAILS_KEEP = 100, RUNS_KEEP = 40, MESSAGES_KEEP = 60, CALLS_SHOWN = 40;
const DIGITS = /^\d{1,40}$/;

const kindOf = (e) => String((e && e.name) || "Error").replace(/[^A-Za-z0-9_]/g, "").slice(0, 40) || "Error";

// ---- the ledger object ---------------------------------------------------------------------------------------------------
class WorkerLedger extends Stats {
    constructor(now, scrub) {
        super();
        this.now = now; this.scrub = scrub; this.events = []; this.failures = []; this.runs = []; this.lock = null; this.guard = { last_end_ms: 0, last_pct: null, last_header: null, last_field: null, hold_until_ms: 0, incident: null }; this.scopes = {}; this.thisRun = []; this.runCalls = [];
        this.createdAt = now(); this.updatedAt = now();
    }
    static from(obj, now, scrub) {
        const l = new WorkerLedger(now, scrub);
        if (!obj) { return l; }
        l.load(obj.stats);
        l.events = Array.isArray(obj.events) ? obj.events : []; l.failures = Array.isArray(obj.failures) ? obj.failures : []; l.runs = Array.isArray(obj.runs) ? obj.runs : [];
        l.guard = Object.assign(l.guard, obj.guard && typeof obj.guard === "object" ? obj.guard : {}); l.tokenMode = obj.token_mode === "user" ? "user" : "default"; l.scopes = obj.scopes && typeof obj.scopes === "object" ? obj.scopes : {}; l.found = obj.found && typeof obj.found === "object" ? obj.found : {}; l.lock = obj.lock || null; l.createdAt = obj.created_at_ms || l.createdAt; l.updatedAt = obj.updated_at_ms || l.updatedAt;
        return l;
    }
    add(ev) {
        const ts = this.now();
        const full = Object.assign({ ts, tsUtc: utcText(ts), tsEastern: easternText(ts) }, ev);
        for (const k of Object.keys(full)) { if (typeof full[k] === "string") { full[k] = this.scrub(full[k]).slice(0, 400); } }
        this.apply(full);
        this.events.push(full); if (this.events.length > EVENTS_KEEP) { this.events.splice(0, this.events.length - EVENTS_KEEP); }
        if (full.type === "call" && !full.ok) { this.failures.push(full); if (this.failures.length > FAILS_KEEP) { this.failures.splice(0, this.failures.length - FAILS_KEEP); } }
        if (full.type === "call") { this.runCalls.push(full); if (full.permission !== "_setup") { this.thisRun.push(full); } }
        this.updatedAt = ts;
    }
    toObject() {
        return { v: 1, business: TEST_BUSINESS, created_at_ms: this.createdAt, updated_at_ms: this.updatedAt, updated_utc: utcText(this.updatedAt), lock: this.lock, guard: this.guard, token_mode: this.tokenMode, scopes: this.scopes, found: this.found, stats: this.dump(), events: this.events, failures: this.failures, runs: this.runs };
    }
}

// The app access token (APP_ID|APP_SECRET) is built here, used once per token as the Authorization header of GET /debug_token, and
// scrubbed out of everything stored or returned. It is never stored, never logged, never returned.
function appTokenOf(env) {
    const ca = clientMetaApp(env);
    const cand = [];
    if (ca.mode === "client") { cand.push({ id: ca.appId, secret: ca.appSecret }); }
    cand.push({ id: String((env && env.META_APP_ID) || "").trim(), secret: String((env && env.META_APP_SECRET) || "").trim() });
    const hit = cand.find((c) => c.id === LEAD_SYNC_APP_ID && c.secret);
    return hit ? { ok: true, secret: hit.secret, token: hit.id + "|" + hit.secret } : { ok: false };
}

async function loadLedger(env, now, scrub) {
    if (!env || !env.ASSETS || typeof env.ASSETS.get !== "function") { return { ok: false, status: 503, step: "ledger storage", detail: "the R2 bucket binding ASSETS is not available in this Worker" }; }
    let obj;
    try { obj = await env.ASSETS.get(LEDGER_KEY); } catch (e) { return { ok: false, status: 500, step: "read the ledger", detail: "R2 get failed (" + kindOf(e) + ")" }; }
    if (!obj) { return { ok: true, led: new WorkerLedger(now, scrub), existed: false }; }
    let parsed;
    try { parsed = JSON.parse(await obj.text()); } catch (e) { return { ok: false, status: 500, step: "read the ledger", detail: "the stored ledger is not JSON; nothing was overwritten (" + kindOf(e) + ")" }; }
    if (!parsed || parsed.v !== 1 || parsed.business !== TEST_BUSINESS) { return { ok: false, status: 500, step: "read the ledger", detail: "the stored ledger is not a version 1 ledger of " + TEST_BUSINESS + "; nothing was overwritten" }; }
    return { ok: true, led: WorkerLedger.from(parsed, now, scrub), existed: true };
}
async function saveLedger(env, led) {
    try { await env.ASSETS.put(LEDGER_KEY, JSON.stringify(led.toObject()), { httpMetadata: { contentType: "application/json" } }); return { ok: true }; }
    catch (e) { return { ok: false, detail: "R2 put failed (" + kindOf(e) + ")" }; }
}

// ---- answers ---------------------------------------------------------------------------------------------------------------
// Every failure names the route, the action and the step, and carries its counts (rule 15). Never a token.
function failAnswer(deps, action, status, step, en, extra) {
    const tag = " [" + ROUTE + "/" + action + ": " + step + ", HTTP " + status + "]";
    console.log(ROUTE + "/" + action + " " + step + " failed with HTTP " + status + ": " + String(en).slice(0, 160));
    return deps.jsonErr2("Não funcionou." + tag + " " + en, en + tag, status, Object.assign({ route: ROUTE + "/" + action, step }, extra || {}));
}
const CALLS_KEYS = ["permission", "kind", "counted", "step", "method", "endpoint", "tokenKind", "ok", "httpStatus", "items", "errorCode", "errorSubcode", "errorType", "errorMessage", "fbtrace", "tsUtc", "tsEastern"];
const compact = (e) => { const o = {}; for (const k of CALLS_KEYS) { if (e[k] !== undefined && e[k] !== null) { o[k] = e[k]; } } return o; };
// A request can make CALLS_MAX Graph calls, 2 or 3 of them setup checks; the estimate adds nothing for ids that still have to be found.
const runsLeft = (led) => Math.ceil(remaining(led).calls / (CALLS_MAX - 6));
const counts = (led) => ({ done: PLAN.filter((p) => isDone(led, p)).length, of: PLAN.length });
// The found ids for display: a person's id (pagePsid, igsid) is shown only as its last 4 digits, and the time of the last message as a
// 12 hour US Eastern time. The full ids stay in the stored ledger, inside the Worker, for the write step.
function foundView(led) {
    const o = {};
    for (const k of Object.keys(led.found || {})) {
        const v = led.found[k];
        if (/LastInboundMs$/.test(k)) { o[k.replace(/Ms$/, "Eastern")] = Number.isFinite(v) ? easternText(v) : null; continue; }
        o[k] = k === "pagePsid" || k === "igsid" ? "..." + String(v).slice(-4) : v;
    }
    return o;
}
// The rate limit guard as the staff see it: last seen usage, the hold, and the incident (times in US Eastern, 12 hour).
function guardView(led, now) {
    const g = led.guard || {};
    const t = now();
    return { last_run_ended_eastern: g.last_end_ms ? easternText(g.last_end_ms) : null, last_seen_usage_percent: g.last_pct === null || g.last_pct === undefined ? null : g.last_pct, last_seen_usage_header: g.last_header ? g.last_header + " " + g.last_field : null,
        next_run_allowed_eastern: g.hold_until_ms && g.hold_until_ms > t ? easternText(g.hold_until_ms) : null,
        incident: g.incident ? { since_eastern: easternText(g.incident.at_ms), until_eastern: easternText(g.incident.until_ms), meta_code: g.incident.code, ticket_raised: !!g.incident.ticketed, active: g.incident.until_ms > t } : null };
}
// Granted scope NAMES per token kind, as last read by a run (never a token).
function scopesView(led) {
    const o = {};
    for (const k of ["page", "user"]) { const r = led.scopes && led.scopes[k]; o[k] = r ? { app_id: r.app_id || null, application: r.application || null, type: r.type || null, is_valid: r.valid === true, expires: r.expires_eastern || "not stated", refused: r.refused || null, count: r.count, names: r.names, declined: r.declined || [], source: r.source, valid: r.valid, expires_utc: r.expires_utc || null, read_utc: r.read_utc, read_eastern: r.read_eastern } : null; }
    return o;
}
const scopesText = (led) => ["page", "user"].map((k) => { const r = led.scopes && led.scopes[k]; return "Token, " + k + ": " + (r ? "app " + (r.app_id || "unknown") + (r.application ? " (" + r.application + ")" : "") + (r.app_id === LEAD_SYNC_APP_ID ? " = Apex Lead Sync" : " = NOT Apex Lead Sync " + LEAD_SYNC_APP_ID + ", no call is counted") + ", type " + (r.type || "unknown") + ", " + (r.valid ? "valid" : "NOT valid") + ", ends " + (r.expires_eastern || "not stated") + (r.refused ? "\n  REFUSED: " + r.refused : "") : "not read yet") + "\nGranted scopes, " + k + " token: " + (r ? r.count + " (" + r.names.join(", ") + ")" + (r.declined && r.declined.length ? "; declined: " + r.declined.join(", ") : "") + ", read " + r.read_utc : "not read yet"); }).join("\n");
function ledgerView(led, now) {
    const c = counts(led);
    return { business: TEST_BUSINESS, app: "Apex Lead Sync " + LEAD_SYNC_APP_ID, started: led.events.length > 0, updated_utc: led.events.length ? utcText(led.updatedAt) : null, updated_eastern: led.events.length ? easternText(led.updatedAt) : null,
        running: !!(led.lock && led.lock.until > now()), done_count: c.done, permissions: c.of, all_done: c.done === c.of, token_mode: led.tokenMode, guard: guardView(led, now), calls_remaining: remaining(led).calls, runs_remaining: runsLeft(led), next_step: c.done === c.of ? "every permission is at the full count" : "run it again: about " + runsLeft(led) + " more run" + (runsLeft(led) === 1 ? "" : "s") + " of up to " + CALLS_MAX + " Graph calls each (an estimate; ids still to be found add a few calls)", found_ids: foundView(led), scopes: scopesView(led), summary: summaryRows(led), table: table(led) };
}
// Scrub every string while walking the object (never the serialized JSON, which a pattern could break).
function deepScrub(scrub, v) {
    if (typeof v === "string") { return scrub(v); }
    if (Array.isArray(v)) { return v.map((x) => deepScrub(scrub, x)); }
    if (v && typeof v === "object") { const o = {}; for (const k of Object.keys(v)) { o[k] = deepScrub(scrub, v[k]); } return o; }
    return v;
}
const clean = (deps, scrub, body) => deps.jsonOk(deepScrub(scrub, body));

// ---- entry ---------------------------------------------------------------------------------------------------------------------
export async function handleBsMetaCalls(request, env, action, deps) {
    const user = await deps.authenticate(request, env);
    if (!user) { return deps.jsonErr("Unauthorized", 401); }
    if (!deps.bsIsStaff(user)) { return deps.jsonErr("Forbidden", 403); }
    const now = deps.now || (() => Date.now());
    try {
        if (action === "ledger") { return await ledgerRoute(request, env, deps, now); }
        if (action === "run") { return await runRoute(request, env, deps, now); }
        return deps.jsonErr("Not found", 404);
    } catch (e) {
        const kind = kindOf(e);
        return failAnswer(deps, action, 500, "unexpected fault", "server fault " + kind + " (nothing secret is shown; a run lock taken by this request ends by itself within 3 minutes; open the ledger route to see what was saved)", { fault: kind });
    }
}

async function ledgerRoute(request, env, deps, now) {
    const scrub = makeScrub([]);
    const loaded = await loadLedger(env, now, scrub);
    if (!loaded.ok) { return failAnswer(deps, "ledger", loaded.status, loaded.step, loaded.detail); }
    const view = ledgerView(loaded.led, now);
    const fails = loaded.led.failures.slice(-20).map(compact);
    let format = ""; try { format = new URL(request.url).searchParams.get("format") || ""; } catch (e) { format = ""; }
    if (format === "text") {
        const head = "Meta call ledger, " + TEST_BUSINESS + ", app Apex Lead Sync " + LEAD_SYNC_APP_ID + (view.updated_utc ? ", last change " + view.updated_utc + " | " + view.updated_eastern : ", not started") + (view.running ? " (a run is in progress)" : "");
        return new Response(scrub(head + "\n\n" + view.table + "\n\n" + scopesText(loaded.led) + "\n"), { status: 200, headers: Object.assign({ "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }, deps.cors || {}) });
    }
    return clean(deps, scrub, Object.assign({ ok: true }, view, { failures: fails, runs: loaded.led.runs.slice(-10) }));
}

function parseOptions(body) {
    const o = { only: undefined, limit: undefined, maxCalls: CALLS_DEFAULT, paceMs: PACE_DEFAULT, tokenMode: "default", writes: body.writes === true, moreFailures: body.allow_more_failures === true };
    if (body.only !== undefined) {
        if (!Array.isArray(body.only) || !body.only.length || !body.only.every((n) => PLAN.some((p) => p.permission === n))) { return { error: "only must be a list of permission names from the plan" }; }
        o.only = body.only;
    }
    if (body.limit !== undefined) { if (!Number.isInteger(body.limit) || body.limit < 1 || body.limit > 1000) { return { error: "limit must be a whole number from 1 to 1000" }; } o.limit = body.limit; }
    if (body.max_calls !== undefined) { if (!Number.isInteger(body.max_calls) || body.max_calls < 1 || body.max_calls > CALLS_MAX) { return { error: "max_calls must be a whole number from 1 to " + CALLS_MAX }; } o.maxCalls = body.max_calls; }
    if (body.token_mode !== undefined) { if (body.token_mode !== "user" && body.token_mode !== "page") { return { error: "token_mode must be \"user\" (every read uses the Lead Sync user token) or \"page\" (the default)" }; } o.tokenMode = body.token_mode === "user" ? "user" : "default"; }
    if (body.pace_ms !== undefined) { if (typeof body.pace_ms !== "number" || !(body.pace_ms >= 0) || body.pace_ms > 3000) { return { error: "pace_ms must be a number from 0 to 3000" }; } o.paceMs = body.pace_ms; }
    return { o };
}

async function runRoute(request, env, deps, now) {
    const action = "run";
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) { return failAnswer(deps, action, 400, "read the request", "the request body is not a JSON object"); }
    // Wall 1: the business, before the database, the token or Meta is touched.
    // The request must NAME the test client (test_client); the business the run works on is always the constant, never this text.
    if (body.test_client !== TEST_BUSINESS || !SOCIAL_CLIENT_BUSINESSES.includes(TEST_BUSINESS)) {
        const shown = typeof body.test_client === "string" ? body.test_client.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 50) : "(none)";
        return failAnswer(deps, action, 403, "business check", "test_client \"" + shown + "\" is refused; the only business allowed is " + TEST_BUSINESS + " (send test_client: \"" + TEST_BUSINESS + "\")", { refused: true });
    }
    const po = parseOptions(body);
    if (po.error) { return failAnswer(deps, action, 400, "check the options", po.error); }
    const o = po.o;
    const targetsIn = body.targets === undefined ? {} : body.targets;
    if (!targetsIn || typeof targetsIn !== "object" || Array.isArray(targetsIn)) { return failAnswer(deps, action, 400, "check the targets", "targets must be a JSON object"); }
    if (targetsIn.businessId !== undefined && targetsIn.businessId !== TEST_BUSINESS) { return failAnswer(deps, action, 403, "business check", "targets.businessId must be " + TEST_BUSINESS, { refused: true }); }

    const loaded0 = await loadLedger(env, now, makeScrub([]));
    if (!loaded0.ok) { return failAnswer(deps, action, loaded0.status, loaded0.step, loaded0.detail); }
    let led = loaded0.led;
    if (led.lock && led.lock.until > now()) { return failAnswer(deps, action, 409, "run lock", "another run (started " + utcText(led.lock.at) + ") holds the ledger until " + utcText(led.lock.until) + "; it ends by itself, then run again", { lock_until_utc: utcText(led.lock.until) }); }

    // the rate limit guard: no call is made, and nothing else is touched, while Meta's limit is on or the last run ended less than 10 minutes ago
    const gd = led.guard || {};
    const nowT = now();
    const retryAnswer = (why, at) => failAnswer(deps, action, 429, "pace guard", why + " Retry after " + easternText(at) + ". No Meta call was made.", { refused: true, retry_at_eastern: easternText(at), retry_after_seconds: Math.max(1, Math.ceil((at - nowT) / 1000)), counts: { graph_calls: 0, counted_calls: 0 } });
    if (gd.hold_until_ms && gd.hold_until_ms > nowT) { return retryAnswer("Meta's app wide limit is on (" + (gd.incident && gd.incident.code !== null && gd.incident.code !== undefined ? "Meta code " + gd.incident.code + ", " : "") + "the limit is shared with real customers' Lead Sync, inbox and publishing); the runner waits until Meta's time.", gd.hold_until_ms); }
    if (gd.last_end_ms && nowT - gd.last_end_ms < PACE_MS && !(typeof gd.last_pct === "number" && gd.last_pct < USAGE_FREE_PCT)) {
        return retryAnswer("The last run ended at " + easternText(gd.last_end_ms) + " and the last seen usage was " + (typeof gd.last_pct === "number" ? gd.last_pct + " percent (" + gd.last_header + " " + gd.last_field + ")" : "not known (Meta sent no usage header)") + "; a new run is accepted 10 minutes after the last one ends unless the usage is under " + USAGE_FREE_PCT + " percent.", gd.last_end_ms + PACE_MS);
    }

    // the connections: two reads, no write
    let fb, ig, leadRow = null;
    try {
        const conns = (await env.DB.prepare("SELECT id, network, account_id, sealed_token, state, token_kind FROM social_connection WHERE business_id = ? AND network IN ('facebook', 'instagram')").bind(TEST_BUSINESS).all()).results || [];
        fb = conns.find((c) => c.network === "facebook"); ig = conns.find((c) => c.network === "instagram");
        try { leadRow = await env.DB.prepare("SELECT token_sealed, meta_business_id, needs_reconnect FROM gm_meta_connections WHERE client_id = ?").bind(TEST_BUSINESS).first(); } catch (e) { leadRow = null; }
    } catch (e) { return failAnswer(deps, action, 500, "read the connections", "reading the test client's connections failed (" + kindOf(e) + ")"); }
    if (!fb || !fb.sealed_token || fb.state === "not_connected" || !DIGITS.test(String(fb.account_id || ""))) {
        return failAnswer(deps, action, 409, "find the Page token", "the test client has no connected Facebook Page with a token (Facebook row " + (fb ? "found, state " + String(fb.state).slice(0, 20) + ", token " + (fb.sealed_token ? "present" : "missing") : "not found") + "); connect it with the client Connect button first");
    }
    if (fb.token_kind !== "page") { return failAnswer(deps, action, 409, "find the Page token", "the Facebook connection holds a token of kind \"" + String(fb.token_kind).slice(0, 20) + "\", not a Page token"); }
    const igReason = !ig ? "no Instagram connection row" : !ig.sealed_token ? "the Instagram connection has no token" : ig.state === "not_connected" ? "the Instagram connection state is not_connected" : !DIGITS.test(String(ig.account_id || "")) ? "the Instagram connection has no numeric account id" : "";
    const igLive = ig && ig.sealed_token && ig.state !== "not_connected" && DIGITS.test(String(ig.account_id || ""));

    // the tokens, opened here and nowhere else
    let pageToken = "", userToken = "", userNote = "";
    try { pageToken = await deps.open(env, fb.sealed_token); } catch (e) { return failAnswer(deps, action, 500, "open the Page token", "the sealed Page token could not be opened (" + kindOf(e) + ")"); }
    if (!pageToken) { return failAnswer(deps, action, 500, "open the Page token", "the sealed Page token opened to nothing"); }
    if (leadRow && leadRow.token_sealed && !leadRow.needs_reconnect) {
        try { userToken = (await deps.open(env, leadRow.token_sealed)) || ""; if (!userToken) { userNote = "the Lead Sync user token opened to nothing"; } } catch (e) { userNote = "the Lead Sync user token could not be opened (" + kindOf(e) + ")"; }
    } else { userNote = leadRow ? "the Lead Sync connection needs a reconnect" : "the test client has no Lead Sync user token (no lead ads connection)"; }
    if (o.tokenMode === "user" && !userToken) { return failAnswer(deps, action, 409, "token_mode user", "token_mode user needs the Lead Sync user token and there is none (" + userNote + "); no call was made; reconnect the test client through the Lead Sync sign-in first", { refused: true }); }
    led.tokenMode = o.tokenMode;
    const appTok = appTokenOf(env);
    const scrub = makeScrub([pageToken, userToken, appTok.ok ? appTok.token : "", appTok.ok ? appTok.secret : ""]);
    led.scrub = scrub;
    const answerClean = (obj) => clean(deps, scrub, obj);

    // the targets: Page and Instagram ids come from the connections, never from the request
    const t = Object.assign({}, targetsIn);
    delete t.businessId; delete t.writesApproved;
    if (t.pageId !== undefined && String(t.pageId) !== String(fb.account_id)) { return failAnswer(deps, action, 400, "check the targets", "targets.pageId is not the test client's Page; it is taken from the connection, leave it out"); }
    if (t.igId !== undefined && !(igLive && String(t.igId) === String(ig.account_id))) { return failAnswer(deps, action, 400, "check the targets", "targets.igId is not the test client's Instagram account; it is taken from the connection, leave it out"); }
    t.pageId = String(fb.account_id);
    if (igLive) { t.igId = String(ig.account_id); }
    if (t.businessPortfolioId === undefined && leadRow && DIGITS.test(String(leadRow.meta_business_id || ""))) { t.businessPortfolioId = String(leadRow.meta_business_id); }
    const tBad = validateTargets(t);
    if (tBad) { return failAnswer(deps, action, 400, "check the targets", tBad); }
    const writesOn = o.writes && targetsIn.writesApproved === true;

    // the lock: saved first, read back, kept only if it is ours (no call is made without a ledger)
    const runId = crypto.randomUUID();
    const startedAt = now();
    led.lock = { run_id: runId, at: startedAt, until: startedAt + LOCK_MS };
    const saved0 = await saveLedger(env, led);
    if (!saved0.ok) { return failAnswer(deps, action, 500, "save the run lock", saved0.detail + "; no Meta call was made"); }
    const back = await loadLedger(env, now, scrub);
    if (!back.ok) { return failAnswer(deps, action, back.status, "run lock", "reading the ledger back after taking the lock failed: " + back.detail + "; no Meta call was made (the lock ends by itself within 3 minutes)"); }
    if (!back.led.lock || back.led.lock.run_id !== runId) { return failAnswer(deps, action, 409, "run lock", "another run took the ledger at the same moment; no Meta call was made. Run again in a minute"); }

    const messages = [];
    const err = (line) => { const clean1 = scrub(line).slice(0, 400); console.log(ROUTE + "/run " + runId.slice(0, 8) + " " + clean1); if (messages.length < MESSAGES_KEEP) { messages.push(clean1); } };
    const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const ctx = { base: DEFAULT_GRAPH_BASE, fetch: deps.fetch, timeoutMs: 15000 };
    const setupCost = 3 + (userToken ? 2 : 0);   // /me, /app (per token), debug_token (per token) and one possible /me/permissions fallback for the user token
    const usageState = { peak: null, last: null, eta_min: 0 };
    let halt = null;   // Meta said the limit is reached, or the usage header is at the stop percent: no further call in this run
    const gq = async (token, method, pth, params, step) => {
        const r = await graph(ctx, token, method, pth, params);
        trackUsage(usageState, r);
        if (!halt) { halt = haltOf(r, { step: step || pth, method, path: pth, nowMs: now(), scrub }); if (halt) { err((halt.kind === "rate" ? "RATE LIMIT " : "USAGE STOP ") + halt.text); } }
        return r;
    };
    let saves = 1, saveProblem = null, sinceSave = 0, result = null, setupStop = null;
    const budget = { calls: o.maxCalls - setupCost, writes: WRITES_PER_REQUEST };
    const persist = async () => { if (led.lock) { led.lock.until = now() + LOCK_MS; } const r = await saveLedger(env, led); saves++; sinceSave = 0; if (!r.ok) { saveProblem = r.detail; } return r.ok; };
    try {
        if (budget.calls < 1) { setupStop = { status: 400, step: "check the options", en: "max_calls " + o.maxCalls + " is too small for the setup checks (" + setupCost + " calls) plus one counted call" }; }
        led.add({ type: "run_start", run_id: runId, businessId: TEST_BUSINESS, app: "Apex Lead Sync " + LEAD_SYNC_APP_ID, writes: writesOn, paceMs: o.paceMs, limit: o.limit || null, userTokenGiven: !!userToken, maxCalls: o.maxCalls });
        const pause = async () => { if (o.paceMs > 0) { await sleep(Math.round(o.paceMs * (0.7 + Math.random() * 0.6))); } };
        const setup = async (step, token, kind, pth, params) => {
            const r = await gq(token, "GET", pth, params, step);
            led.add({ type: "call", permission: "_setup", kind: "setup", counted: false, step, method: "GET", endpoint: pth, tokenKind: kind, ok: r.ok, httpStatus: r.status, errorCode: r.ok ? null : r.code, errorMessage: r.ok ? null : r.message });
            await pause(); return r;
        };
        if (!setupStop) {
            // wall 2: the token is the test Page's, of the app Apex Lead Sync (fail closed)
            const me = await setup("token belongs to the test Page", pageToken, "page", "/me", { fields: "id" });
            if (!me.ok) { setupStop = { status: 502, step: "token belongs to the test Page", en: "GET /me with the Page token -> HTTP " + me.status + ", Meta code " + me.code + ": " + scrub(me.message).slice(0, 200) }; }
            else if (String(me.data.id) !== t.pageId) { setupStop = { status: 409, step: "token belongs to the test Page", en: "the Page token belongs to a different Page than the test client's connection (no counted call was made)" }; }
        }
        for (const [kind, tok] of [["page", pageToken], ["user", userToken]]) {
            if (setupStop || halt || !tok) { continue; }
            const app = await setup("token belongs to Apex Lead Sync", tok, kind, "/app", { fields: "id" });
            if (!app.ok) { setupStop = { status: 502, step: "token belongs to Apex Lead Sync", en: "GET /app with the " + kind + " token -> HTTP " + app.status + ", Meta code " + app.code + ": " + scrub(app.message).slice(0, 200) }; }
            else if (String(app.data.id) !== LEAD_SYNC_APP_ID) { setupStop = { status: 409, step: "token belongs to Apex Lead Sync", en: "the " + kind + " token belongs to app " + String(app.data.id).replace(/[^0-9]/g, "").slice(0, 20) + ", not Apex Lead Sync " + LEAD_SYNC_APP_ID + " (no counted call was made)" }; }
        }
        // the granted scopes of BOTH tokens (names only), read before any counted call and written to the ledger
        const scopes = { page: null, user: null };
        if (!setupStop && !halt) {
            if (!appTok.ok) { setupStop = { status: 409, step: "granted scopes", en: "the Worker has no app secret for Apex Lead Sync " + LEAD_SYNC_APP_ID + " (META_APP_ID or SOCIAL_CLIENT_META_APP_ID must be that app, with its secret), so the granted scopes cannot be read; no counted call was made" }; }
        }
        for (const [kind, tok] of [["page", pageToken], ["user", userToken]]) {
            if (setupStop || halt || !tok) { continue; }
            const step = "granted scopes of the " + kind + " token";
            const rec = (names, declined, source, extra) => Object.assign({ names, declined, source, count: names.length, valid: extra.valid, read_utc: utcText(now()), read_eastern: easternText(now()) }, extra.id || {});
            // who debug_token says the token is: the app id and name, the token type, and when it ends (names and numbers only, never the token)
            const identity = (d) => ({ app_id: /^\d{1,40}$/.test(String(d.app_id || "")) ? String(d.app_id) : null, application: typeof d.application === "string" ? d.application.replace(/[^\p{L}\p{N} ._-]/gu, "").slice(0, 80) : null, type: typeof d.type === "string" ? d.type.replace(/[^A-Za-z_ ]/g, "").slice(0, 30) : null, expires_eastern: Number(d.expires_at) > 0 ? easternText(Number(d.expires_at) * 1000) : d.expires_at === 0 ? "never" : "not stated" });
            const dbg = await gq(appTok.token, "GET", "/debug_token", { input_token: tok }, step);
            const d = dbg.ok && dbg.data && dbg.data.data && typeof dbg.data.data === "object" && !Array.isArray(dbg.data.data) ? dbg.data.data : null;
            led.add({ type: "call", permission: "_setup", kind: "setup", counted: false, step, method: "GET", endpoint: "/debug_token", tokenKind: "app", ok: dbg.ok && !!d, httpStatus: dbg.status, items: d ? 1 : 0, errorCode: dbg.ok ? null : dbg.code, errorMessage: dbg.ok ? (d ? null : "debug_token answered without a data object") : dbg.message });
            await pause();
            let got = null, failText = "";
            if (d) {
                const idn = identity(d);
                const refuseApp = (why) => { failText = "debug_token says the " + kind + " token " + why + "; expected Apex Lead Sync " + LEAD_SYNC_APP_ID + "; no call is counted for a token that is not that app"; led.scopes[kind] = Object.assign(rec([], [], "debug_token", { valid: d.is_valid === true }), idn, { refused: failText }); };
                if (!idn.app_id) { refuseApp("did not say which app it belongs to (app_id missing, 1 item returned)"); }
                else if (idn.app_id !== LEAD_SYNC_APP_ID) { refuseApp("belongs to app " + idn.app_id + (idn.application ? " (" + idn.application + ")" : "")); }
                else if (d.is_valid !== true) { failText = "debug_token says the " + kind + " token is not valid (is_valid " + String(d.is_valid) + ")"; }
                else { got = rec((Array.isArray(d.scopes) ? d.scopes : []).filter((n) => typeof n === "string" && /^[a-z_]{3,60}$/.test(n)), [], "debug_token", { valid: true, id: idn }); }
            } else { failText = "GET /debug_token -> HTTP " + dbg.status + ", Meta code " + (dbg.code === null || dbg.code === undefined ? "none" : dbg.code) + ", 0 items: " + scrub(dbg.message || "no data object").slice(0, 200); }
            if (!got && kind === "user" && !halt && !failText.startsWith("debug_token says") && !failText.startsWith("debug_token for")) {
                // the user token can also be asked what it holds (/me/permissions); this one call is paid from the setup share of the call budget
                const perm = await gq(tok, "GET", "/me/permissions", {}, step + " (fallback /me/permissions)");
                const rows = perm.ok && perm.data && Array.isArray(perm.data.data) ? perm.data.data : null;
                led.add({ type: "call", permission: "_setup", kind: "setup", counted: false, step: step + " (fallback /me/permissions)", method: "GET", endpoint: "/me/permissions", tokenKind: "user", ok: perm.ok && !!rows, httpStatus: perm.status, items: rows ? rows.length : 0, errorCode: perm.ok ? null : perm.code, errorMessage: perm.ok ? (rows ? null : "no data list") : perm.message });
                await pause();
                if (rows) {
                    got = rec(rows.filter((r) => r && r.status === "granted" && typeof r.permission === "string").map((r) => r.permission), rows.filter((r) => r && r.status === "declined" && typeof r.permission === "string").map((r) => r.permission), "me/permissions", { valid: true });
                    failText = "";
                } else { failText += "; fallback GET /me/permissions -> HTTP " + perm.status + ", Meta code " + (perm.code === null || perm.code === undefined ? "none" : perm.code) + ", " + (rows ? rows.length : 0) + " items"; }
            }
            if (!got) { setupStop = { status: 502, step, en: failText + "; no counted call was made" }; continue; }
            if (!got.names.length) { setupStop = { status: 409, step, en: "the " + kind + " token was granted an EMPTY scope list (0 scopes, source " + got.source + "); an empty list is not accepted, so nothing is counted; reconnect so the token holds the permissions" }; continue; }
            led.scopes[kind] = got; scopes[kind] = got.names;
        }
        if (halt) { setupStop = null; }   // the failure of the call that met the limit is the halt itself
        if (!setupStop && !halt) {
            result = await runPermissions({ led, usageState, targets: t, tokens: { page: pageToken, user: userToken }, scopes, igReason, tokenMode: o.tokenMode, writesOn, only: o.only, limit: o.limit, moreFailures: o.moreFailures, ctx, scrub, err, pause, sleep,
                rateStop: true, budget,
                afterCall: async (kind) => {
                    sinceSave++;
                    if (saveProblem) { budget.calls = 0; return; }
                    if ((kind === "write" || sinceSave >= SAVE_EVERY) && saves < SAVES_MAX - 1) { await persist(); if (saveProblem) { budget.calls = 0; } }
                } });
            if (result && result.halt && !halt) { halt = result.halt; }
        }
    } catch (e) {
        const done = PLAN.filter((p) => isDone(led, p)).length;
        const msg = "unexpected fault " + kindOf(e) + " inside the run after " + led.runCalls.length + " calls this run (" + led.runCalls.filter((c) => c.ok).length + " ok); " + done + " of " + PLAN.length + " permissions done; the calls made are in this answer and in the ledger if it saved";
        err("UNEXPECTED " + msg);
        result = { problems: [msg], paused: null };
    }
    // end: record, release the lock, save once more
    const endedAt = now();
    const thisCalls = led.thisRun.slice();
    const graphUsed = led.runCalls.filter((e) => e.method !== "-").length;
    const problems = result ? result.problems.slice() : [];
    if (setupStop) { problems.push(setupStop.step + ": " + setupStop.en); }
    // the rate limit guard: when this run ended, the last usage Meta showed, how long Meta says to wait, and ONE ticket per incident
    const gu = led.guard;
    if (graphUsed > 0) { gu.last_end_ms = endedAt; }   // a run that made no call to Meta did not load it
    if (usageState.last) { gu.last_pct = usageState.last.pct; gu.last_header = usageState.last.header; gu.last_field = usageState.last.field; }
    let ticket = null;
    if (halt) {
        gu.hold_until_ms = Math.max(gu.hold_until_ms || 0, halt.untilMs);
        if (halt.kind === "rate") {
            if (!problems.some((q) => q.includes(halt.text.slice(0, 60)))) { problems.push(halt.text); }
            const inc = gu.incident;
            if (inc && inc.ticketed && inc.until_ms > startedAt) { inc.until_ms = Math.max(inc.until_ms, halt.untilMs); ticket = "no new ticket: the incident that began " + easternText(inc.at_ms) + " already has its ticket"; }
            else {
                gu.incident = { at_ms: endedAt, until_ms: halt.untilMs, code: halt.code, ticketed: false };
                const text = "Apex Meta call runner hit Meta's APP WIDE rate limit (app Apex Lead Sync " + LEAD_SYNC_APP_ID + ", " + (halt.code === null ? "no Meta code" : "Meta code " + halt.code) + ", HTTP " + halt.status + ", step " + halt.step + "). The limit is shared with real customers' Lead Sync, inbox and publishing, so they can be slowed too. Meta's unblock time: about " + easternText(halt.untilMs) + ". The runner stopped, made no further call and will not call again until then. One ticket per incident.";
                if (typeof deps.notify === "function") { try { await deps.notify(env, text, {}); gu.incident.ticketed = true; ticket = "one ticket raised for this incident"; } catch (e) { ticket = "the ticket could not be raised (" + kindOf(e) + ")"; } }
                else { ticket = "no ticket channel in this Worker"; }
            }
        }
    }
    const runRec = { run_id: runId, started_utc: utcText(startedAt), ended_utc: utcText(endedAt), ended_eastern: easternText(endedAt), graph_calls: graphUsed, counted_calls: thisCalls.length, ok_calls: thisCalls.filter((e) => e.ok).length, failed_calls: thisCalls.filter((e) => !e.ok).length, writes_on: writesOn, stopped: (result && result.paused) || (halt ? halt.text : null) || (setupStop ? "refused at " + setupStop.step : null), problems: problems.length };
    led.runs.push(runRec); if (led.runs.length > RUNS_KEEP) { led.runs.splice(0, led.runs.length - RUNS_KEEP); }
    led.add({ type: "run_end", run_id: runId, problems: problems.length });
    led.lock = null;
    // Only overwrite the stored ledger if our lock is still the one in it (a run that outlived its lock must not erase another run's events).
    const stored = await loadLedger(env, now, scrub);
    if (!stored.ok) { saveProblem = "could not re-read the ledger before the final save: " + stored.detail; }
    else if (!stored.led.lock || stored.led.lock.run_id !== runId) { saveProblem = "the run lock was lost (another run took the ledger); this run's calls are in this answer only and were NOT saved"; }
    else { const finalSave = await saveLedger(env, led); if (!finalSave.ok) { saveProblem = finalSave.detail; } }
    if (saveProblem) { problems.push("ledger save: " + saveProblem); }
    console.log(ROUTE + "/run " + runId.slice(0, 8) + ": graph calls " + graphUsed + ", counted " + thisCalls.length + " (" + runRec.ok_calls + " ok, " + runRec.failed_calls + " failed), problems " + problems.length + ", ledger saved " + (saveProblem ? "NO (" + saveProblem + ")" : "yes") + (problems.length ? "; problems: " + problems.join(" | ").slice(0, 600) : ""));

    const view = ledgerView(led, now);
    const common = { run: runRec, calls_this_run: thisCalls.slice(-CALLS_SHOWN).map(compact), messages, user_token: userToken ? "used for pages_show_list and business_management" : "not used: " + userNote + "; those two permissions used the Page token (recorded, Meta may refuse)",
        ledger_saved: !saveProblem, ledger_save_error: saveProblem,
        usage_stop: halt ? { kind: halt.kind, rate_limited: halt.kind === "rate", header: halt.header, field: halt.field, percent: halt.pct, meta_code: halt.code, http_status: halt.status, step: halt.step, run_again_after_eastern: easternText(halt.untilMs), wait_minutes: Math.ceil(halt.waitMs / 60000), message: halt.text } : null,
        usage_seen: { peak: usageState.peak ? { header: usageState.peak.header, field: usageState.peak.field, percent: usageState.peak.pct } : null, last: usageState.last ? { header: usageState.last.header, field: usageState.last.field, percent: usageState.last.pct } : null, stop_at_percent: USAGE_STOP_PCT }, ticket };
    if (setupStop) {
        return failAnswer(deps, action, setupStop.status, setupStop.step, setupStop.en, Object.assign({ refused: true, counts: { graph_calls: graphUsed, counted_calls: 0 } }, clean_(scrub, common), { table: view.table }));
    }
    return answerClean(Object.assign({ ok: problems.length === 0 && !saveProblem, problems }, view, common, { summary: view.summary }));
}
function clean_(scrub, obj) { return deepScrub(scrub, obj); }
