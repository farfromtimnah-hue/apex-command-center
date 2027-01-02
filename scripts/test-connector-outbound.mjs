// Apex connector, Build A fixes (2026-12-29, review B1 and N1): NOTHING leaves the Worker from inside an assistant action.
// 1. The plain flag MCP_NO_OUTBOUND is read strictly: only the exact text "1" stops outbound.
// 2. EVERY call the Worker makes to an outside host sits behind the flag: this file finds every fetch in
//    worker/index.js by script, names the function that holds it, and proves that function refuses, or that
//    every way into it refuses. A new outside call that is not behind the flag fails this file.
// 3. Each guarded function is called with the flag set: no outside call, and no touch of the database first.
// No network (fetch is a counter here), no production data.
//
//   node scripts/test-connector-outbound.mjs
import { mod, credential, makeWorld, plant, ORIGIN, KEY, clock, workerSrc, makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const world0 = makeWorld();
const W = world0.W;
const WORDS = "outbound is off inside an assistant action";

// ======================================================================
// THE SOURCE, read by script.
// ======================================================================
// Line comments are taken out here (the shared stripComments also cuts from a "*/*" inside a string, which hides code).
const CODE = workerSrc.replace(/^\s*\/\/[^\n]*$/gm, "").replace(/([;{},)])\s*\/\/[^\n]*$/gm, "$1");
const lines = CODE.split("\n");
const noStrings = (line) => line.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/'(?:[^'\\]|\\.)*'/g, "''");
// Every top level function: its name, its parameters, its lines.
const fns = new Map();
const ownerOf = [];
{
  let cur = null;
  lines.forEach((line, i) => {
    const m = /^(?:async )?function ([A-Za-z0-9_$]+)\(([^)]*)\)/.exec(line);
    if (m) { cur = { name: m[1], params: m[2].split(",").map((p) => p.trim()).filter(Boolean), start: i, body: [] }; fns.set(cur.name, cur); }
    else if (/^\S/.test(line) && !/^\}/.test(line)) { cur = null; }
    ownerOf[i] = cur ? cur.name : "<top>";
    if (cur) { cur.body.push(line); }
    if (cur && line === "}") { cur = null; }
  });
}
const text = (name) => fns.get(name).body.join("\n");
const firstStatement = (name) => { const b = text(name); return b.slice(b.indexOf("{") + 1).replace(/^\s+/, ""); };
const GUARD = /^if \((env|cfg) && \1\.MCP_NO_OUTBOUND === "1"\) \{ (return|throw) /;
const guarded = (name) => fns.has(name) && GUARD.test(firstStatement(name)) && fns.get(name).params.indexOf(GUARD.exec(firstStatement(name))[1]) !== -1;

// Every line that calls fetch, hands fetch to somebody, or keeps it under another name.
const sites = [];
lines.forEach((line, i) => {
  const bare = noStrings(line);
  if (/(^|[^A-Za-z0-9_.$])fetch\(/.test(bare) || /(^|[^A-Za-z0-9_.$])fetch(?![A-Za-z0-9_$(:])/.test(bare)) { sites.push({ at: i, fn: ownerOf[i], line: line.trim() }); }
});
const holders = [...new Set(sites.map((s) => s.fn))];
// The functions that name another function (a call, or the name handed on as a value).
const usesOf = (name) => {
  const re = new RegExp("(^|[^A-Za-z0-9_$.])" + name.replace(/\$/g, "\\$") + "(?![A-Za-z0-9_$])");
  const out = [];
  lines.forEach((line, i) => { if (i !== (fns.get(name) || {}).start && ownerOf[i] !== name && re.test(noStrings(line))) { out.push({ fn: ownerOf[i], at: i, line: line.trim() }); } });
  return out;
};
const usersOf = (name) => [...new Set(usesOf(name).map((u) => u.fn))];
// The Worker's scheduled entry (the clock). It runs with the Worker's own settings and no action can call it.
const SCHEDULED = (() => { const a = lines.indexOf("    scheduled: async function(event, env, ctx) {"); let b = a; while (lines[b] !== "    }," && lines[b] !== "    }" && b < lines.length) { b++; } return [a, b]; })();
// A call made in the else of the flag's own if: `if (env && env.MCP_NO_OUTBOUND === "1") { ...no call... } else { await name(...); }`.
const branched = (name, line) => new RegExp('^if \\(env && env\\.MCP_NO_OUTBOUND === "1"\\) \\{ [^{}]* \\} else \\{ (await )?' + name + "\\([^{}]*\\); \\}$").test(line) && line.split(name + "(").length === 2;
// A function with no guard of its own is covered when EVERY function that names it is guarded, or is covered the
// same way. For the two helpers that only work with an access token (Google Calendar, Zoho Books) a caller also
// counts when it takes the token from the guarded token function: without a token there is no call to make.
const TOKEN_OF = { googleCalendarApiCall: "getGoogleAccessToken", zohoBankingFetch: "getZohoAccessToken" };
function coveredHow(name, token, trail) {
  if (guarded(name)) { return "guarded"; }
  if (!fns.has(name) || trail.indexOf(name) !== -1) { return null; }
  const users = usersOf(name);
  if (!users.length) { return "never called"; }
  const via = [];
  for (const u of users) {
    const uses = usesOf(name).filter((x) => x.fn === u);
    if (u === "<top>") {
      if (uses.every((x) => x.at > SCHEDULED[0] && x.at < SCHEDULED[1])) { via.push("the scheduled entry (the clock, with the Worker's own settings: no action can call it)"); continue; }
      return null;
    }
    if (guarded(u)) { via.push(u); continue; }
    if (fns.get(u).params.indexOf("env") !== -1 && uses.every((x) => branched(name, x.line))) { via.push(u + " (the call sits in the else of the flag's own if)"); continue; }
    if (token && guarded(token) && text(u).indexOf(token + "(env)") !== -1) { via.push(u + " (token from " + token + ")"); continue; }
    const deeper = coveredHow(u, token, trail.concat([name]));
    if (!deeper || deeper === "never called") { return null; }
    via.push(u + " <- " + deeper);
  }
  return "every way in refuses: " + via.join("; ");
}
// The four functions that read a file of the app's OWN site (terms, privacy, the share picture, a page): not outside.
const ownSite = (name) => sites.filter((s) => s.fn === name).every((s) => /fetch\(DEFAULT_ORIGIN \+ "\//.test(s.line));
const OWN = ["gmLegalDocIdentity", "handleGetTermsPdf", "docLinkServe", "docLinkPageHtml"];
// The alert to the developer: the send is switched off by the flag, the ticket in the app's own database is still written.
const ALERT = "notifyNicoleTelegram";

const report = [];
{
  ok(sites.length >= 79 && holders.indexOf("<top>") === -1, "the script found the Worker's fetch lines (" + sites.length + "), and every one sits inside a named function", sites.filter((s) => s.fn === "<top>"));
  ok(JSON.stringify(holders.filter(ownSite).sort()) === JSON.stringify(OWN.slice().sort()), "the functions that only read a file of the app's own site are these four, and each of their fetch lines starts at DEFAULT_ORIGIN", holders.filter(ownSite));
  const alertBody = text(ALERT);
  ok(/^var outboundOff = !!\(env && env\.MCP_NO_OUTBOUND === "1"\);/.test(firstStatement(ALERT)) && /if \(!outboundOff && env\.TELEGRAM_BOT_TOKEN && env\.TELEGRAM_ALERT_CHAT_ID\) \{\s*try \{\s*await fetch\("https:\/\/api\.telegram\.org/.test(alertBody) && sites.filter((s) => s.fn === ALERT).length === 1,
    "the developer alert reads the flag in its first statement and its ONE outside call is inside the check of it");
  for (const name of holders) {
    if (OWN.indexOf(name) !== -1) { report.push(name + ": own site"); continue; }
    if (name === ALERT) { report.push(name + ": the send is off on the flag"); continue; }
    const how = coveredHow(name, TOKEN_OF[name] || null, []);
    report.push(name + ": " + how);
    ok(!!how && how !== "never called", name + ": holds an outside call and refuses inside an assistant action (" + (how && how.length > 90 ? how.slice(0, 90) + "..." : how) + ")", how);
  }
  // The modules beside the Worker make no call of their own: the social modules only use the fetch they are handed.
  ok(SCHEDULED[0] > 0 && SCHEDULED[1] > SCHEDULED[0] + 20 && JSON.stringify(usersOf("socialDeps").sort()) === JSON.stringify(["<top>", "handleBsSocial", "handleSocialGoogleCallback"]) && guarded("handleBsSocial") && guarded("handleSocialGoogleCallback"),
    "the fetch handed to the social modules (socialDeps) is taken in three places: two handlers that refuse on the flag, and the scheduled entry", usersOf("socialDeps"));
  ok(lines.filter((l) => /verifyFirebaseToken\(/.test(l) && !/^async function /.test(l)).every((l) => /verifyFirebaseToken\([A-Za-z]+, env\.FIREBASE_PROJECT_ID, env\)/.test(l)) && usesOf("gmLeadGeocodeIfNeeded").length === 4 && usesOf("gmLeadGeocodeIfNeeded").every((u) => branched("gmLeadGeocodeIfNeeded", u.line) && /\{ gmLeadGeocodeOff\(f, (null|existing)\); \}/.test(u.line)) && !/fetch|geocod/i.test(text("gmLeadGeocodeOff").split("\n").slice(1).join("\n")) &&
    lines.filter((l) => /gmWeatherDayVerdict\(/.test(l) && !/^async function /.test(l)).every((l) => /, undefined, env\)/.test(l)),
    "the sign in check and the day's weather get the settings at EVERY call, and each of the four address lookups sits in the else of the flag's own if (inside an action the place is set to unknown, with no lookup)");
}
const GUARDED = [...fns.keys()].filter(guarded);
ok(GUARDED.length >= 60, "functions whose FIRST statement refuses on the flag: " + GUARDED.length, GUARDED.length);
ok((CODE.match(/MCP_NO_OUTBOUND\)/g) || []).length === 0 && (CODE.match(/MCP_NO_OUTBOUND === "1"/g) || []).length >= GUARDED.length,
  "no place in the Worker reads the flag loosely (any text counting as on): every read is === \"1\", or the loud check for a setting that must not exist");

// ======================================================================
// EACH GUARDED FUNCTION, called with the flag set: nothing leaves, and the database is not touched first.
// ======================================================================
const calls = [];
const realFetch = globalThis.fetch;
const realLog = console.log, realErr = console.error;
const quiet = async (fn) => { console.log = function () {}; console.error = function () {}; try { return await fn(); } finally { console.log = realLog; console.error = realErr; } };
globalThis.fetch = async function (url) { calls.push(String(url)); return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }); };
try {
  const untouchable = new Proxy({}, { get: function (t, k) { throw new Error("the database was touched before the guard (" + String(k) + ")"); } });
  const flaggedEnv = () => ({ MCP_NO_OUTBOUND: "1", DB: untouchable, TELEGRAM_BOT_TOKEN: "t", TELEGRAM_ALERT_CHAT_ID: "c", TWILIO_ACCOUNT_SID: "a", TWILIO_API_KEY_SID: "b", TWILIO_API_KEY_SECRET: "c", TWILIO_FROM_NUMBER: "+15555550123", REMINDER_TEXTS_ENABLED: "1",
    STRIPE_SECRET_KEY: "sk_test_x", STRIPE_RESTRICTED_KEY: "rk_test_x", CLAUDE_API_KEY: "k", PLAID_CLIENT_ID: "p", PLAID_SECRET: "s", STYTCH_PROJECT_ID: "p", STYTCH_SECRET: "s", FIREFLIES_API_KEY: "f", FIREBASE_PROJECT_ID: "test" });
  const argFor = (p) => p === "env" ? flaggedEnv() : p === "cfg" ? { MCP_NO_OUTBOUND: "1", api_origin: "https://partner.example", auth_origin: "https://auth.example" } : p === "request" ? new Request("https://apex-api.test/x", { method: "POST", body: "{}" }) : "x";
  const off = (v) => !!v && typeof v === "object" && (v.error === "off" || v.reason === "off" || (v.total === 0 && v.sent === 0) || (v.lat === null && v.lon === null && v.located === null));
  const missing = GUARDED.filter((n) => typeof W[n] !== "function");
  ok(missing.length === 0, "every guarded function can be reached by this test", missing);
  let bad = [];
  for (const name of GUARDED) {
    if (typeof W[name] !== "function") { continue; }
    const before = calls.length;
    let got;
    try { got = await quiet(() => W[name].apply(null, fns.get(name).params.map(argFor))); } catch (e) { got = "threw: " + String(e && e.message); }
    if (calls.length !== before || !(got === "threw: " + WORDS || off(got))) { bad.push([name, got, calls.slice(before)]); }
  }
  ok(bad.length === 0, "each of the " + GUARDED.length + " guarded functions, called with the flag set and every key it needs: NO outside call, no read of the database first, and the fixed refusal", bad);

  // THE FLAG IS READ STRICTLY: only the exact text "1".
  for (const v of ["0", "", "false", "off", "no", "yes", "on", "true", 1, true, null, undefined]) {
    const before = calls.length;
    const env = { TWILIO_ACCOUNT_SID: "a", TWILIO_API_KEY_SID: "b", TWILIO_API_KEY_SECRET: "c", TWILIO_FROM_NUMBER: "+15555550123" };
    if (v !== undefined) { env.MCP_NO_OUTBOUND = v; }
    await quiet(() => W.twilioSendSms(env, "+14075550155", "x"));
    ok(calls.length === before + 1 && calls[before].indexOf("https://api.twilio.com/") === 0, "the flag " + (v === undefined ? "missing" : "set to " + JSON.stringify(v)) + " does NOT stop a text: only the exact text \"1\" does");
  }
  {
    const before = calls.length;
    const r = await quiet(() => W.twilioSendSms({ MCP_NO_OUTBOUND: "1", TWILIO_ACCOUNT_SID: "a", TWILIO_API_KEY_SID: "b", TWILIO_API_KEY_SECRET: "c", TWILIO_FROM_NUMBER: "+15555550123" }, "+14075550155", "x"));
    ok(calls.length === before && r && r.error === "off", "the flag set to \"1\" stops it");
  }

  // THE HELPERS WITH NO GUARD OF THEIR OWN, each with its control: without the flag the call is made.
  const tried = async (fn) => { const before = calls.length; let got; try { got = await quiet(fn); } catch (e) { got = "threw: " + String(e && e.message); } return { got: got, out: calls.slice(before) }; };
  let a, b;
  {
    // The address lookup. Inside an action: gmLeadGeocodeOff, which calls nothing.
    const NEW = () => ({ addr_street: "1 Main St", addr_city: "Tampa", addr_state: "FL", addr_zip: "33610" });
    const OLD = { addr_street: "9 Old Rd", addr_city: "Tampa", addr_state: "FL", addr_zip: "33610", addr_lat: 27.9, addr_lon: -82.4, addr_located: "exact" };
    const f1 = NEW(), f2 = NEW(), f3 = { servico_desc: "x" }, f4 = Object.assign(NEW(), { addr_lat: 1, addr_lon: 2, addr_located: "manual" }), f5 = NEW();
    a = await tried(() => { W.gmLeadGeocodeOff(f1, null); W.gmLeadGeocodeOff(f2, OLD); W.gmLeadGeocodeOff(f3, OLD); W.gmLeadGeocodeOff(f4, OLD); });
    ok(a.out.length === 0 && f1.addr_lat === null && f1.addr_located === null && f2.addr_lat === null && f2.addr_lon === null && f2.addr_located === null, "inside an action a new or changed address is looked up NOWHERE: the place becomes unknown (never the point of the old address)", [f1, f2]);
    ok(!("addr_lat" in f3) && f4.addr_lat === 1 && f4.addr_located === "manual", "an unchanged address keeps its point, and a position sent from the device still wins");
    b = await tried(() => W.gmLeadGeocodeIfNeeded(f5, null));
    ok(b.out.length >= 1 && b.out[0].indexOf("https://geocoding.geo.census.gov/") === 0, "(control) outside an action the same save asks the Census lookup", b.out.slice(0, 1));
  }
  a = await tried(() => W.gmWeatherDayVerdict(27.9, -82.4, "2026-12-30", "America/New_York", undefined, { MCP_NO_OUTBOUND: "1" }));
  b = await tried(() => W.gmWeatherDayVerdict(27.9, -82.4, "2026-12-30", "America/New_York", undefined, {}));
  ok(a.out.length === 0 && a.got === "threw: " + WORDS && b.out.length >= 1 && b.out[0].indexOf("https://api.weather.gov/") === 0, "the day's weather: off with the flag, asked without it", [a, b.out.slice(0, 1)]);
  a = await tried(() => W.getHourlyForecast(27.9, -82.4, { MCP_NO_OUTBOUND: "1" }, "America/New_York"));
  ok(a.out.length === 0 && a.got === "threw: " + WORDS, "the hourly weather: off with the flag", a);
  // ABC Supply and Thumbtack: the flag rides on the settings object every call needs.
  for (const [label, settings, call] of [["ABC Supply", "abcSettings", (cfg) => W.abcFetch(cfg, "GET", cfg.api_origin + "/x", {}, [])], ["Thumbtack", "thumbtackSettings", (cfg) => W.thumbtackApi(cfg, "tok", "GET", "/x", null, [])],
    ["Thumbtack (token)", "thumbtackSettings", (cfg) => W.thumbtackTokenCall(cfg, { grant_type: "x" }, [])]]) {
    const plain = W[settings]({ ABC_CLIENT_ID: "i", ABC_CLIENT_SECRET: "s", ABC_PROD_CLIENT_ID: "i", ABC_PROD_CLIENT_SECRET: "s", THUMBTACK_STAGING_CLIENT_ID: "i", THUMBTACK_STAGING_CLIENT_SECRET: "s", TOKEN_ENC_KEY: "k" }, "biz_1");
    const flagged = W[settings]({ MCP_NO_OUTBOUND: "1", ABC_CLIENT_ID: "i", ABC_CLIENT_SECRET: "s", ABC_PROD_CLIENT_ID: "i", ABC_PROD_CLIENT_SECRET: "s", THUMBTACK_STAGING_CLIENT_ID: "i", THUMBTACK_STAGING_CLIENT_SECRET: "s", TOKEN_ENC_KEY: "k" }, "biz_1");
    const zero = W[settings]({ MCP_NO_OUTBOUND: "0" }, "biz_1");
    ok(flagged.MCP_NO_OUTBOUND === "1" && !("MCP_NO_OUTBOUND" in plain) && !("MCP_NO_OUTBOUND" in zero) && Object.getOwnPropertyDescriptor(flagged, "MCP_NO_OUTBOUND").writable === false && JSON.stringify(Object.keys(flagged).filter((k) => k !== "MCP_NO_OUTBOUND")) === JSON.stringify(Object.keys(plain)),
      label + ": the settings made inside an action carry the flag (it cannot be written over); the app's normal settings do not hold the name at all");
    a = await tried(() => call(flagged));
    b = await tried(() => call(plain));
    ok(a.out.length === 0 && a.got === "threw: " + WORDS && b.out.length === 1, label + ": off with the flag, sent without it", [a, b.out]);
  }
  a = await tried(() => W.notifyNicoleTelegram({ MCP_NO_OUTBOUND: "1", TELEGRAM_BOT_TOKEN: "t", TELEGRAM_ALERT_CHAT_ID: "c" }, "m", { noTicket: true }));
  b = await tried(() => W.notifyNicoleTelegram({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_ALERT_CHAT_ID: "c" }, "m", { noTicket: true }));
  ok(a.out.length === 0 && b.out.length === 1 && b.out[0].indexOf("https://api.telegram.org/") === 0, "the developer alert: not sent with the flag, sent without it", [a, b.out]);
  a = await tried(() => W.verifyFirebaseToken("e30.e30.x", "test", { MCP_NO_OUTBOUND: "1" }));
  ok(a.out.length === 0 && a.got === "threw: " + WORDS, "the Google sign in check asks Google for nothing inside an action", a);
} finally {
  globalThis.fetch = realFetch;
}

// ======================================================================
// INSIDE A REAL ACTION CALL: the copy of the settings carries the flag, it cannot be written over, and with the
// cut list bypassed (so every key is there) none of the newly guarded exits sends anything.
// ======================================================================
{
  const w = makeWorld();
  plant(w.d, { leads_on: 1, leads_draft: 1 });
  await w.ns.direct("mcpb:biz_1").mcpSetGen(0);
  const cred = await mod.mcpVerify(await credential(), [KEY], "a", Math.floor(clock.now / 1000));
  const data = mod.mcpData(w.env, cred, ORIGIN, { statements: w.W.MCP_LIMITS.statements.toolAction, readCap: w.W.MCP_LIMITS.rowCaps.toolAction[0] });
  const env = Object.assign({}, w.env, { TELEGRAM_BOT_TOKEN: "t", TELEGRAM_ALERT_CHAT_ID: "c", CLAUDE_API_KEY: "k", PLAID_CLIENT_ID: "p", PLAID_SECRET: "s", STYTCH_PROJECT_ID: "p", STYTCH_SECRET: "s", FIREFLIES_API_KEY: "f",
    TWILIO_ACCOUNT_SID: "a", TWILIO_API_KEY_SID: "b", TWILIO_API_KEY_SECRET: "c", TWILIO_FROM_NUMBER: "+15555550123", ABC_PROD_CLIENT_ID: "i", ABC_PROD_CLIENT_SECRET: "s", TOKEN_ENC_KEY: "k" });
  const out = [];
  const real = globalThis.fetch, log = console.log, err = console.error;
  globalThis.fetch = async function (url) { out.push(String(url)); return new Response("{}", { status: 200 }); };
  console.log = function () {}; console.error = function () {};
  const cut = w.W.MCP_ACTION_ENV_CUT;
  cut.test = function () { return false; };
  let got = null, wrote = null, after = null;
  try {
    got = await w.W.mcpActionCall(env, data, "biz_1", async function (id, request, actionEnv) {
      const tries = {};
      const run = async (name, fn) => { try { tries[name] = await fn(); } catch (e) { tries[name] = "threw " + e.message; } };
      try { actionEnv.MCP_NO_OUTBOUND = "0"; wrote = actionEnv.MCP_NO_OUTBOUND; } catch (e) { wrote = "refused"; }
      try { delete actionEnv.MCP_NO_OUTBOUND; } catch (e) { /* refused */ }
      after = actionEnv.MCP_NO_OUTBOUND;
      await run("text", () => w.W.twilioSendSms(actionEnv, "+14075550155", "hi"));
      await run("alert", () => w.W.notifyNicoleTelegram(actionEnv, "m", { noTicket: true }));
      await run("claude", () => w.W.taskVoiceAskClaude(actionEnv, "p"));
      await run("plaid", () => w.W.plaidFetch(actionEnv, "/x", {}));
      await run("stytch", () => w.W.stytchCall(actionEnv, "/x", {}));
      await run("fireflies", () => w.W.firefliesGraphQL(actionEnv, "q", {}));
      await run("google", () => w.W.getGoogleAccessToken(actionEnv));
      await run("zoho", () => w.W.getZohoAccessToken(actionEnv));
      await run("drive", () => w.W.getGoogleDriveAccessToken(actionEnv));
      await run("abc", () => { const cfg = w.W.abcSettings(actionEnv, "biz_1"); return w.W.abcFetch(cfg, "GET", cfg.api_origin + "/x", {}, []); });
      await run("social", () => w.W.handleBsSocial(request, actionEnv, "refresh"));
      return new Response(JSON.stringify(tries), { status: 200, headers: { "Content-Type": "application/json" } });
    }, "gm/none", {}, [], { role: "client", key: "owner1", perms: null });
  } finally {
    delete cut.test;
    globalThis.fetch = real; console.log = log; console.error = err;
  }
  ok(after === "1" && wrote !== "0", "inside an action the flag cannot be written over or deleted: it stays \"1\"", [wrote, after]);
  ok(out.length === 0, "with the cut list bypassed and every key present, NO outside call left the action (text, alert, Claude API, Plaid, Stytch, Fireflies, Google, Zoho, Drive, ABC Supply, social)", out);
  ok(got && got.status === 200 && ["claude", "plaid", "stytch", "fireflies", "google", "zoho", "drive", "abc", "social"].every((k) => got.json[k] === "threw " + WORDS) && got.json.text.error === "off", "and each one answered its refusal", got && got.json);
  ok(env.MCP_NO_OUTBOUND === undefined && w.env.MCP_NO_OUTBOUND === undefined, "the Worker's own settings never carry the flag");
}

// ======================================================================
// THE REAL TOOL, end to end: Claude creates a lead with an address, then changes the address. The lead is saved,
// and nothing at all leaves the Worker (no address lookup). The same save by a signed in person does ask the lookup.
// ======================================================================
{
  const w = makeWorld();
  plant(w.d, { leads_on: 1, leads_draft: 1 });
  await w.ns.direct("mcpb:biz_1").mcpSetGen(0);
  const token = await credential();
  const out = [];
  w.fetch = async function (url) { out.push(String(url)); return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }); };
  const call = async (name, args) => { const r = await w.rpc("tools/call", { name: name, arguments: args }, token); return r.json && r.json.result ? r.json.result : { status: r.status, text: r.text }; };
  const made = await call("create_lead", { cliente: "Ana Address", addr_street: "1 Main St", addr_city: "Tampa", addr_state: "FL", addr_zip: "33610" });
  const rows = () => w.d.all("SELECT id, cliente, addr_street, addr_lat, addr_lon, addr_located, created_by FROM gm_leads WHERE client_id = 'biz_1' AND cliente = 'Ana Address'");
  ok(made.isError !== true && rows().length === 1 && rows()[0].addr_street === "1 Main St" && rows()[0].created_by === "Claude (AI)", "create_lead with an address saves the lead, by Claude (AI)", [made.structuredContent, rows()]);
  ok(out.length === 0 && rows()[0].addr_lat === null && rows()[0].addr_lon === null && rows()[0].addr_located === null, "and NO outside call was made: the address went to no lookup, and the lead has no map point", [out, rows()]);
  w.d.raw.prepare("UPDATE gm_leads SET addr_lat = 27.9, addr_lon = -82.4, addr_located = 'exact' WHERE id = ?").run(rows()[0].id);
  const changed = await call("update_lead", { id: rows()[0].id, addr_street: "22 Other Ave" });
  ok(changed.isError !== true && out.length === 0 && rows()[0].addr_street === "22 Other Ave" && rows()[0].addr_lat === null && rows()[0].addr_located === null, "update_lead with a new address: saved, no outside call, and the point of the OLD address is not kept", [changed.structuredContent, out, rows()]);
}

// ======================================================================
// PINS (fresh review 2027-01-02, items E and the phone line): removing any one of these turns this file red.
// The four routers that hand the social modules their outside fetch refuse on the flag in their FIRST statement, and each
// one is also called with the flag set by the generic block above (it must throw, nothing may leave).
// The phone add-on's retention job runs only on the clock's purge tick and only while PHONE_VOICE_ENABLED is exactly "1".
// ======================================================================
{
  const PINNED = ["handleMetaWebhookRoute", "handleMetaDeletionRoute", "bsRoute", "handleFetchRoutes"];
  PINNED.forEach((n) => ok(guarded(n), "PIN: " + n + " refuses on the flag in its first statement"));
  ok(PINNED.every((n) => GUARDED.indexOf(n) !== -1), "PIN: the four routers are in the list the flagged call block runs");
  ok(/if \(event && event\.cron === MCP_LIMITS\.purgeCron\) \{[^\n]*\n\s*[^\n]*\n\s*if \(String\(env\.PHONE_VOICE_ENABLED \|\| ""\) === "1"\) \{ await phoneRetentionTick\(env, ctx\); \}\n\s*return;/.test(CODE) && usesOf("phoneRetentionTick").length === 1 && usesOf("phoneRetentionTick")[0].at > SCHEDULED[0] && usesOf("phoneRetentionTick")[0].at < SCHEDULED[1],
    "PIN: phoneRetentionTick is called in ONE place, inside the scheduled entry's purge branch, and only while PHONE_VOICE_ENABLED is exactly \"1\"");
}

// ======================================================================
// B1: THE FLAG AS A SETTING OF THE LIVE WORKER IS A MISTAKE, and it is loud.
// ======================================================================
{
  const src = CODE;
  ok(/fetch: async function\(request, env, ctx\) \{\n        mcpOutboundMisset\(env\);/.test(src) && /scheduled: async function\(event, env, ctx\) \{\s*installSendBlock\(env\);\s*if \(event && event\.cron === MCP_LIMITS\.purgeCron\) \{\s*[^\n]*\n\s*(?:[^\n]*\n\s*)?return;\s*\}\s*mcpOutboundMisset\(env\);/.test(src),
    "the Worker's fetch entry checks for the misplaced setting in its first statement, and the scheduled entry right after the purge tick's early return, before any other work");
  for (const [value, loud] of [["1", true], ["0", true], ["", true], [undefined, false]]) {
    const w = makeWorld({ env: { MCP_NO_OUTBOUND: value } });
    await w.send({ entry: true, method: "GET", path: "/.well-known/oauth-protected-resource" });
    const said = w.logs.filter((l) => l.indexOf("MCP_NO_OUTBOUND is set on the Worker's own settings") !== -1);
    ok(loud ? said.length === 1 && said[0].indexOf("Remove that setting.") !== -1 && (value === "1") === (said[0].indexOf("every text, push, payment and other outside call is OFF") !== -1) : said.length === 0,
      "a request to a Worker " + (value === undefined ? "without the setting logs nothing about it" : "whose own settings hold MCP_NO_OUTBOUND = " + JSON.stringify(value) + " logs one loud error line that says to remove it"), said);
  }
}

console.log("\nEvery function that holds an outside call, and how it refuses inside an assistant action:");
report.forEach((r) => console.log("  " + r));
T.done();
