// T1. Apex connector for Claude: the signed credential and the door of POST /mcp.
// The real Worker runs through handleFetch with fake bindings that record
// every Durable Object call and every database statement.
// No network, no production data, no real key, no real host.
//
//   node scripts/test-connector-door.mjs
import { createHmac } from "node:crypto";
import { newWorld as makeFlowWorld } from "./fixtures/flow-world.mjs";
import { ORIGIN, KEY, mod, clock, nowSeconds, credential, makeWorld, makeDb, makeNamespace, plant, mcpFile, stripComments, workerSrc, makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const b64 = (s) => Buffer.from(s, "utf8").toString("base64url");
const unb64 = (s) => Buffer.from(s, "base64url").toString("utf8");
// A credential built by hand from any body string, signed with the test key.
const handSigned = (bodyString, key) => { const body = b64(bodyString); return "apxai_" + body + "." + createHmac("sha256", key || KEY).update(body).digest("base64url"); };
const RANDOM = "A".repeat(43);
const FORM = /^apxai_[A-Za-z0-9_-]{1,440}\.[A-Za-z0-9_-]{43}$/;
const verify = (text, kind, keys) => mod.mcpVerify(text, keys || [KEY], kind || "a", nowSeconds());

// ======================================================================
// 1. mcpSign and mcpVerify
// ======================================================================
const good = await credential();
ok(FORM.test(good), "a signed credential matches the pinned form");
const fields = unb64(good.slice(6).split(".")[0]).split(":");
ok(fields.length === 7 && fields[0] === "v1" && fields[1] === "a" && fields[3] === "biz_1" && fields[4] === "aic_1" && fields[5] === "0", "the body is v1:kind:expiry:business:connection:generation:random", fields.join(":"));
ok(/^[A-Za-z0-9_-]{43}$/.test(fields[6]), "the random part is 43 base64url characters");
ok((await credential()) !== good && unb64((await credential()).slice(6).split(".")[0]).split(":")[6] !== fields[6], "two credentials with the same fields differ (fresh random bytes)");
let v = await verify(good);
ok(v.ok === true && v.kind === "a" && v.businessId === "biz_1" && v.connectionId === "aic_1" && v.generation === 0 && v.expiry === nowSeconds() + 600, "a good credential verifies and answers its fields", v);
ok(JSON.stringify(Object.keys(v).sort()) === JSON.stringify(["businessId", "connectionId", "expiry", "generation", "kind", "ok"]), "the answer holds exactly ok, kind, expiry, businessId, connectionId and generation");

const refusedCases = [];
const flipped = good.slice(0, -2) + (good.slice(-2, -1) === "A" ? "B" : "A") + good.slice(-1);
refusedCases.push(["a forged tag", flipped]);
const parts = good.slice(6).split(".");
refusedCases.push(["a changed business id with the old tag", "apxai_" + b64(unb64(parts[0]).replace(":biz_1:", ":biz_2:")) + "." + parts[1]]);
refusedCases.push(["a changed generation with the old tag", "apxai_" + b64(unb64(parts[0]).replace(":aic_1:0:", ":aic_1:1:")) + "." + parts[1]]);
refusedCases.push(["a changed expiry with the old tag", "apxai_" + b64(unb64(parts[0]).replace(/^v1:a:\d+:/, "v1:a:" + (nowSeconds() + 800) + ":")) + "." + parts[1]]);
refusedCases.push(["no prefix", good.slice(6)]);
refusedCases.push(["another prefix", "capt_" + good.slice(6)]);
refusedCases.push(["no tag", "apxai_" + parts[0]]);
refusedCases.push(["a tag of 42 characters", good.slice(0, -1)]);
refusedCases.push(["a tag of 44 characters", good + "A"]);
refusedCases.push(["a body over 440 characters", "apxai_" + "A".repeat(441) + "." + parts[1]]);
refusedCases.push(["a space inside", good.replace(".", " .")]);
refusedCases.push(["a trailing line break", good + "\n"]);
refusedCases.push(["an empty string", ""]);
refusedCases.push(["a number", 12345]);
refusedCases.push(["null", null]);
refusedCases.push(["signed with another key", await credential({ key: "another-key-another-key-another-key-0000" })]);
const E = nowSeconds() + 600;
refusedCases.push(["a body of six fields, rightly signed", handSigned("v1:a:" + E + ":biz_1:aic_1:0")]);
refusedCases.push(["a body of eight fields, rightly signed", handSigned("v1:a:" + E + ":biz_1:aic_1:0:" + RANDOM + ":x")]);
refusedCases.push(["version v2, rightly signed", handSigned("v2:a:" + E + ":biz_1:aic_1:0:" + RANDOM)]);
refusedCases.push(["an unknown kind, rightly signed", handSigned("v1:x:" + E + ":biz_1:aic_1:0:" + RANDOM)]);
refusedCases.push(["an expiry with a leading zero, rightly signed", handSigned("v1:a:0" + E + ":biz_1:aic_1:0:" + RANDOM)]);
refusedCases.push(["an expiry that is not digits, rightly signed", handSigned("v1:a:" + E + ".5:biz_1:aic_1:0:" + RANDOM)]);
refusedCases.push(["a generation with a leading zero, rightly signed", handSigned("v1:a:" + E + ":biz_1:aic_1:01:" + RANDOM)]);
refusedCases.push(["a negative generation, rightly signed", handSigned("v1:a:" + E + ":biz_1:aic_1:-1:" + RANDOM)]);
refusedCases.push(["an empty generation, rightly signed", handSigned("v1:a:" + E + ":biz_1:aic_1::" + RANDOM)]);
refusedCases.push(["a business id with a dot, rightly signed", handSigned("v1:a:" + E + ":biz.1:aic_1:0:" + RANDOM)]);
refusedCases.push(["a business id with a space, rightly signed", handSigned("v1:a:" + E + ":biz 1:aic_1:0:" + RANDOM)]);
refusedCases.push(["an empty connection id, rightly signed", handSigned("v1:a:" + E + ":biz_1::0:" + RANDOM)]);
refusedCases.push(["a random part of 42 characters, rightly signed", handSigned("v1:a:" + E + ":biz_1:aic_1:0:" + "A".repeat(42))]);
refusedCases.push(["a refresh credential offered as an access credential", await credential({ kind: "r" })]);
refusedCases.push(["a code offered as an access credential", await credential({ kind: "c" })]);
refusedCases.push(["a ticket offered as an access credential", await credential({ kind: "t" })]);
refusedCases.push(["an expired credential", await credential({ expiry: nowSeconds() - 1 })]);
refusedCases.push(["a credential that expires this very second", await credential({ expiry: nowSeconds() })]);
refusedCases.push(["an access credential that expires 901 seconds ahead", await credential({ expiry: nowSeconds() + 901 })]);
refusedCases.push(["an access credential that expires a day ahead", await credential({ expiry: nowSeconds() + 86400 })]);
for (const [label, text] of refusedCases) {
  v = await verify(text);
  ok(v && v.ok === false && Object.keys(v).length === 1, "mcpVerify refuses " + label + " with { ok: false } and nothing else", v);
}
// The same tag bytes written with another last character (unused bits set) are refused too.
const lastChars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const twin = good.slice(0, -1) + lastChars[lastChars.indexOf(good.slice(-1)) ^ 1];
ok((await verify(twin)).ok === false, "a second spelling of the same tag is refused");
ok((await verify(await credential({ expiry: nowSeconds() + 900 }))).ok === true, "an access credential that expires exactly 900 seconds ahead is accepted");
ok((await verify(await credential({ expiry: nowSeconds() + 1 }))).ok === true, "an access credential that expires one second ahead is accepted");
const refresh = await credential({ kind: "r", expiry: nowSeconds() + 30 * 86400 });
ok((await verify(refresh, "r")).ok === true, "a refresh credential may expire far ahead when a refresh credential is wanted");
ok((await verify(good, "r")).ok === false, "an access credential is refused when a refresh credential is wanted");
ok((await mod.mcpVerify(good, [KEY], "a", NaN)).ok === false && (await mod.mcpVerify(good, [KEY], "a", undefined)).ok === false, "a missing clock refuses");
ok((await mod.mcpVerify(good, [], "a", nowSeconds())).ok === false && (await mod.mcpVerify(good, undefined, "a", nowSeconds())).ok === false, "an empty key list refuses");
ok((await mod.mcpVerify(good, ["short"], "a", nowSeconds())).ok === false, "a key shorter than 32 characters is never used");
const OLD = "the-previous-test-key-0123456789-abcdefgh";
const signedOld = await credential({ key: OLD });
ok((await verify(signedOld, "a", [KEY, OLD])).ok === true, "a credential signed with the previous key verifies when the list holds it second");
ok((await verify(signedOld, "a", [KEY])).ok === false, "and is refused when the list holds only the current key");
const throwsOn = async (o) => { try { await credential(o); return false; } catch (e) { return true; } };
ok(await throwsOn({ businessId: "biz:1" }), "mcpSign refuses a business id with a colon");
ok(await throwsOn({ connectionId: "" }), "mcpSign refuses an empty connection id");
ok(await throwsOn({ kind: "x" }), "mcpSign refuses an unknown kind");
ok(await throwsOn({ generation: -1 }) && await throwsOn({ generation: 1.5 }), "mcpSign refuses a generation that is not a whole number of 0 or more");
ok(await throwsOn({ expiry: 0 }) && await throwsOn({ expiry: "soon" }), "mcpSign refuses an expiry that is not a whole number of seconds");
ok(await throwsOn({ key: "short" }), "mcpSign refuses a key shorter than 32 characters");

// ---- mcpGenerationOk
const row = { id: "aic_1", client_id: "biz_1", token_gen: 0 };
const cred = await verify(good);
ok(mod.mcpGenerationOk(cred, row) === true, "mcpGenerationOk: the same generation, connection and business pass");
ok(mod.mcpGenerationOk(cred, Object.assign({}, row, { token_gen: 1 })) === false, "mcpGenerationOk: a newer generation in the row refuses");
ok(mod.mcpGenerationOk(cred, Object.assign({}, row, { token_gen: "0" })) === false, "mcpGenerationOk: a generation that is not a number refuses");
ok(mod.mcpGenerationOk(cred, Object.assign({}, row, { id: "aic_2" })) === false, "mcpGenerationOk: another connection refuses");
ok(mod.mcpGenerationOk(cred, Object.assign({}, row, { client_id: "biz_2" })) === false, "mcpGenerationOk: another business refuses");
ok(mod.mcpGenerationOk(cred, null) === false && mod.mcpGenerationOk(null, row) === false && mod.mcpGenerationOk({ ok: false }, row) === false, "mcpGenerationOk: a missing row or a failed credential refuses");

// ---- the file itself
const credSrc = stripComments(mcpFile("credential.mjs"));
ok(/subtle\.verify\(\s*"HMAC"/.test(credSrc), "credential.mjs checks the tag with crypto.subtle.verify(\"HMAC\", ...)");
ok(!/\btag\w*\s*[!=]==?/i.test(credSrc) && !/[!=]==?\s*tag\w*/i.test(credSrc), "credential.mjs never compares the tag with == or ===");
ok(/getRandomValues\(/.test(credSrc) && !/Date\.now|Math\.random|new Date/.test(credSrc), "the random part comes from crypto.getRandomValues, never Date.now or Math.random");
ok(!/env\b|\.prepare\(|CLAUDE_BUDGET|console\.|fetch\(/.test(credSrc), "credential.mjs touches no binding, no database and no log");
// Run 3 (G8) changed this rule: a previous key is read, in ONE place, mcpSettings
// (T15 checks what it does). No module under worker/mcp/ names it.
const PREVIOUS_KEY_NAME = "MCP_TOKEN_KEY_" + "PREVIOUS";
{
  const src = stripComments(workerSrc);
  const a = src.indexOf("\nfunction mcpSettings(env) {"), b = src.indexOf("\n}\n", a);
  ok(a > 0 && src.split(PREVIOUS_KEY_NAME).length === 2 && src.indexOf(PREVIOUS_KEY_NAME) > a && src.indexOf(PREVIOUS_KEY_NAME) < b &&
    !/PREVIOUS/.test(mcpFile("credential.mjs")) && ["data.mjs", "index.mjs", "tools.mjs", "untrusted.mjs"].every((f) => mcpFile(f).indexOf(PREVIOUS_KEY_NAME) === -1), "the previous key setting is read once, in mcpSettings, and no connector module names it");
}

// ======================================================================
// 2. The door refuses a bad credential with 401 and touches nothing
// ======================================================================
const CHALLENGE = 'Bearer resource_metadata="' + ORIGIN + '/.well-known/oauth-protected-resource/mcp"';
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const badTokens = [
  ["no credential", null],
  ["a misshapen credential", "apxai_not-a-credential"],
  ["a forged tag", flipped],
  ["a changed field with the old tag", refusedCases[1][1]],
  ["a wrong kind", await credential({ kind: "r" })],
  ["an access credential that expires more than 900 seconds ahead", await credential({ expiry: nowSeconds() + 901 })],
  ["an expired credential", await credential({ expiry: nowSeconds() - 1 })],
  ["a credential signed with another key", await credential({ key: "another-key-another-key-another-key-0000" })],
  ["a login token of the portal", "capt_0123456789abcdef0123456789abcdef01234567"]
];
for (const [label, token] of badTokens) {
  const w = makeWorld();
  plant(w.d);
  const r = await w.send({ body: PING, token: token });
  ok(r.status === 401 && r.headers.get("WWW-Authenticate") === CHALLENGE, label + ": 401 with the WWW-Authenticate header", { status: r.status, h: r.headers.get("WWW-Authenticate") });
  ok(r.text === "", label + ": the answer holds no tool name, no data and no detail", r.text);
  ok(w.ns.calls.length === 0 && w.d.statements.length === 0, label + ": no Durable Object call and no statement", { calls: w.ns.calls.length, statements: w.d.statements });
}
{
  const w = makeWorld();
  plant(w.d);
  let r = await w.send({ body: PING, headers: { Authorization: "Basic " + good } });
  ok(r.status === 401 && w.ns.calls.length === 0 && w.d.statements.length === 0, "a credential under another scheme than Bearer: 401, nothing touched");
  r = await w.send({ body: PING, path: "/mcp?access_token=" + encodeURIComponent(good) });
  ok(r.status === 401 && w.ns.calls.length === 0 && w.d.statements.length === 0, "a credential in the query string is never read: 401, nothing touched");
  r = await w.send({ body: Object.assign({ access_token: good, token: good }, PING) });
  ok(r.status === 401 && w.ns.calls.length === 0 && w.d.statements.length === 0, "a credential in the body is never read: 401, nothing touched");
}

// ======================================================================
// 3. An apxai_ credential on normal routes is no login at all
// ======================================================================
{
  const src = workerSrc.slice(workerSrc.indexOf("\nasync function authenticateInner("));
  const iAi = src.indexOf('token.indexOf("apxai_") === 0'), iCapt = src.indexOf('token.indexOf("capt_") === 0');
  ok(iAi > 0 && iAi < iCapt && /if \(token\.indexOf\("apxai_"\) === 0\) \{ return null; \}/.test(src.slice(0, iCapt)), "authenticateInner returns null for an apxai_ token before the capt_ branch");
  const fw = makeFlowWorld();
  const realFetch = globalThis.fetch;
  let outbound = 0;
  globalThis.fetch = async function () { outbound++; throw new Error("no network in tests"); };
  const routes = [["GET", "/api/clients"], ["GET", "/api/clients/" + fw.CID + "/gm/leads"], ["GET", "/api/role"]];
  for (const [method, path] of routes) {
    const call = async (auth) => {
      const headers = { "CF-Connecting-IP": "203.0.113.9", "User-Agent": "TestBrowser/1.0" };
      if (auth) { headers.Authorization = auth; }
      const res = await fw.W.handleFetch(new Request("https://apex-api.test" + path, { method: method, headers: headers }), fw.env, { waitUntil: function () { return undefined; } });
      return { status: res.status, text: await res.text() };
    };
    const none = await call(null);
    const withAi = await call("Bearer " + good);
    ok(none.status === 401 || none.status === 403, method + " " + path + " refuses a caller with no Authorization header (" + none.status + ")", none);
    ok(withAi.status === none.status && withAi.text === none.text, method + " " + path + ": an apxai_ credential is refused exactly as no Authorization header", withAi);
  }
  ok(outbound === 0, "an apxai_ credential on a normal route causes no outbound request");
  globalThis.fetch = realFetch;
}

// ======================================================================
// 4. The door, step by step. Every answer below is collected: none may be 5xx.
// ======================================================================
const seen = [];
const allLogs = [];
async function doorWorld(o) {
  const w = makeWorld(o);
  if (!(o && o.db && o.db.noTables)) { plant(w.d); }
  if (!(o && o.budget && o.budget.broken) && w.env.CLAUDE_BUDGET) { await w.ns.direct("mcpb:biz_1").mcpSetGen(0); w.ns.calls.length = 0; }
  const send = w.send;
  w.send = async function (x) { const r = await send(x); seen.push(r); w.logs.forEach((l) => allLogs.push(l)); w.logs.length = 0; return r; };
  return w;
}
const untouched = (w) => w.ns.calls.length === 0 && w.d.statements.length === 0;
const is404 = (r) => r.status === 404 && r.text === "" && r.headers.get("WWW-Authenticate") === null;
const isToolFailed = (r) => r.status === 429 && r.text === '{"error":"unavailable","message":"A tool of Apex stopped with an error. Check the record in Apex before asking again, then try again."}' && r.headers.get("Retry-After") === "60";
const isUnavailable = (r) => r.status === 429 && r.text === '{"error":"unavailable","message":"Apex could not reach its data right now. Wait a minute and try again."}' && r.headers.get("Retry-After") === "60" && r.headers.get("Content-Type") === "application/json" && r.headers.get("Cache-Control") === "no-store";

// ---- step 1: the settings. Off means a plain 404, even with a good credential.
const offCases = [
  ["MCP_ENABLED is \"0\"", { MCP_ENABLED: "0" }],
  ["MCP_ENABLED is not set", { MCP_ENABLED: undefined }],
  ["MCP_ENABLED is \"true\"", { MCP_ENABLED: "true" }],
  ["MCP_ENABLED is the number 1", { MCP_ENABLED: 1 }],
  ["MCP_ENABLED is \" 1\"", { MCP_ENABLED: " 1" }],
  ["the origin setting is missing", { MCP_PUBLIC_ORIGIN: undefined }],
  ["the origin setting is empty", { MCP_PUBLIC_ORIGIN: "" }],
  ["the origin setting is http", { MCP_PUBLIC_ORIGIN: "http://connector.example" }],
  ["the origin setting has a path", { MCP_PUBLIC_ORIGIN: ORIGIN + "/mcp" }],
  ["the origin setting ends with a slash", { MCP_PUBLIC_ORIGIN: ORIGIN + "/" }],
  ["the origin setting has a query", { MCP_PUBLIC_ORIGIN: ORIGIN + "?x=1" }],
  ["the origin setting is not an address", { MCP_PUBLIC_ORIGIN: "connector.example" }],
  ["the key is missing", { MCP_TOKEN_KEY: undefined }],
  ["the key is 31 characters", { MCP_TOKEN_KEY: KEY.slice(0, 31) }],
  ["the key is empty", { MCP_TOKEN_KEY: "" }],
  ["the key is not a string", { MCP_TOKEN_KEY: 12345678901234567890123456789012345 }]
];
for (const [label, env] of offCases) {
  const w = await doorWorld({ env: env });
  const r = await w.send({ body: PING, token: good });
  ok(is404(r) && untouched(w), "off when " + label + ": a plain 404, nothing touched", { status: r.status, text: r.text });
}
{
  const w = await doorWorld({ env: { MCP_TOKEN_KEY: KEY.slice(0, 32) } });
  const r = await w.send({ body: PING, token: await credential({ key: KEY.slice(0, 32) }) });
  ok(r.status === 200, "a key of exactly 32 characters is long enough", r.status);
}

// ---- step 2: the host
{
  const w = await doorWorld();
  for (const [label, origin] of [["another host", "https://other.example"], ["the host over http", "http://connector.example"], ["the host on another port", "https://connector.example:8443"], ["a host that only starts the same", "https://connector.example.evil.test"]]) {
    const r = await w.send({ body: PING, token: good, origin: origin });
    ok(is404(r) && untouched(w), "a wrong host (" + label + "): 404, nothing touched", r.status);
  }
  const r = await w.send({ method: "GET", origin: "https://other.example" });
  ok(is404(r), "the host is checked before the method (404, not 405)");
}

// ---- step 3: the method
{
  const w = await doorWorld();
  for (const method of ["GET", "HEAD", "PUT", "DELETE", "PATCH", "OPTIONS"]) {
    const r = await w.send({ method: method, token: good });
    ok(r.status === 405 && untouched(w), method + " /mcp: 405, nothing touched", r.status);
  }
  const r = await w.send({ method: "GET" });
  ok(r.status === 405, "the method is checked before the credential (405, not 401)");
  const other = await w.send({ path: "/mcp/", body: PING, token: good });
  // Security review 2026-12-07 (main changed this rule): /mcp/ is an ordinary app path, and since main's
  // consulting moves build every ordinary app request may run the app's one cached probe of sqlite_master.
  // The connector itself still touches nothing: no counter object call, and no statement but that probe.
  ok(other.status === 404 && w.ns.calls.length === 0 && w.d.statements.every((q) => /FROM sqlite_master WHERE type = 'table' AND name = 'consulting_moves'/.test(q.sql || q)),
    "run 1 adds no other path: /mcp/ is not the connector (404, no counter object call, no statement but the app's own moves probe)", { status: other.status, statements: w.d.statements });
}

// ---- step 4: the body limit, 64 KB
{
  const w = await doorWorld();
  const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(65536) } });
  let r = await w.send({ body: big, token: good });
  ok(r.status === 413 && untouched(w), "a body over 64 KB with no Content-Length: 413 while reading, nothing touched", r.status);
  r = await w.send({ body: big, token: good, headers: { "Content-Length": String(Buffer.byteLength(big)) } });
  ok(r.status === 413 && untouched(w), "a body over 64 KB by its Content-Length: 413, nothing touched", r.status);
  r = await w.send({ body: JSON.stringify(PING), token: good, headers: { "Content-Length": "65537" } });
  ok(r.status === 413 && untouched(w), "a Content-Length of 65537: 413 before the body is read", r.status);
  r = await w.send({ body: big, headers: { "Content-Length": String(Buffer.byteLength(big)) } });
  ok(r.status === 413, "the declared size is checked before the credential (413, not 401)", r.status);
  r = await w.send({ body: big });
  ok(r.status === 401 && untouched(w), "without a credential the body is never read at all (401)", r.status);
  r = await w.send({ body: JSON.stringify(PING), token: good, headers: { "Content-Length": "lots" } });
  ok(r.status === 400 && untouched(w), "a Content-Length that is not a number: 400", r.status);
  const fits = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "" } });
  const exact = fits.replace('"pad":""', '"pad":"' + "x".repeat(65536 - Buffer.byteLength(fits)) + '"');
  r = await w.send({ body: exact, token: good, headers: { "Content-Length": "65536" } });
  ok(Buffer.byteLength(exact) === 65536 && r.status !== 413, "a body of exactly 64 KB is not refused for its size (" + r.status + ")", r.status);
  const wide = '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"pad":"' + "é".repeat(33000) + '"}}';
  r = await w.send({ body: wide, token: good });
  ok(wide.length < 65536 && r.status === 413, "the limit counts bytes, not characters", r.status);
}

// ---- step 5: the Origin header
{
  const w = await doorWorld();
  for (const o of ["https://evil.example", "https://claude.ai.evil.example", "http://claude.ai", "https://claude.ai:444", "null", "https://CLAUDE.ai/"]) {
    const r = await w.send({ body: PING, token: good, headers: { Origin: o } });
    ok(r.status === 403 && untouched(w), "a foreign Origin header (" + o + "): 403, nothing touched", r.status);
  }
  let r = await w.send({ body: PING, headers: { Origin: "https://evil.example" } });
  ok(r.status === 403, "the Origin header is checked before the credential (403, not 401)");
  r = await w.send({ body: PING, token: good, headers: { Origin: "https://claude.ai" } });
  ok(r.status === 200, "Origin https://claude.ai is allowed", r.status);
  r = await w.send({ body: PING, token: good, headers: { Origin: ORIGIN } });
  ok(r.status === 200, "the connector's own origin is allowed", r.status);
  r = await w.send({ body: PING, token: good });
  ok(r.status === 200, "no Origin header is allowed", r.status);
}

// ---- step 7: the body is one JSON object
{
  const w = await doorWorld();
  const batch = [{ jsonrpc: "2.0", id: 1, method: "tools/list" }, { jsonrpc: "2.0", id: 2, method: "ping" }];
  let r = await w.send({ body: JSON.stringify(batch), token: good });
  ok(r.status === 400 && untouched(w), "a batch (a JSON array): 400, never processed, not even counted", { status: r.status, calls: w.ns.calls.length });
  r = await w.send({ body: JSON.stringify([PING]), token: good });
  ok(r.status === 400 && untouched(w), "a batch of one: 400");
  for (const [label, body] of [["bad JSON", "{not json"], ["an empty body", ""], ["a JSON string", '"ping"'], ["a JSON number", "5"], ["JSON null", "null"], ["bytes that are not text", "￾\u0000{"]]) {
    r = await w.send({ body: body, token: good });
    ok(r.status === 400 && untouched(w), label + ": 400, nothing touched", r.status);
  }
  r = await w.send({ body: "{not json" });
  ok(r.status === 401, "the credential is checked before the body is parsed (401, not 400)", r.status);
}

// ---- steps 8 to 10 in a good call, and the log
{
  const w = await doorWorld();
  const r = await w.send({ body: PING, token: good });
  ok(r.status === 200 && r.json && JSON.stringify(r.json.result) === "{}", "a good call passes every step and is answered", r);
  // Run 3 (G5): after the two counts, the rows of the call are added to both objects.
  ok(w.ns.calls.map((c) => c.method).join() === "mcpCall,mcpCount,mcpAddRows,mcpAddRowsGlobal" && w.d.statements.length === 3 && w.d.writes().length === 0, "it made two counter calls, the three statements of the full check (run 2) and the two calls that add its rows, and wrote nothing", w.ns.calls.map((c) => c.method));
  ok(r.headers.get("Cache-Control") === "no-store" && r.headers.get("Content-Type").indexOf("application/json") === 0, "the answer is application/json and no-store");
}

// ---- every dependency throwing in turn: 429, never 5xx, never a throw
{
  const explode = () => { throw new Error("planted failure with a secret word: " + KEY); };
  const cases = [];
  cases.push(["the counter binding is missing", { env: { CLAUDE_BUDGET: undefined } }]);
  cases.push(["the counter object throws", { budget: { broken: true } }]);
  cases.push(["idFromName throws", { ns: Object.assign(makeNamespace(), { idFromName: explode }) }]);
  cases.push(["get of the namespace throws", { ns: Object.assign(makeNamespace(), { get: explode }) }]);
  cases.push(["the counter answers nothing", { ns: Object.assign(makeNamespace(), { get: () => ({ mcpCount: async () => undefined }) }) }]);
  cases.push(["the counter answers an unknown refusal", { ns: Object.assign(makeNamespace(), { get: () => ({ mcpCount: async () => ({ ok: false, why: "other" }) }) }) }]);
  cases.push(["the database binding is missing", { env: { DB: undefined } }]);
  cases.push(["prepare throws", { env: { DB: { prepare: explode } } }]);
  cases.push(["bind throws", { env: { DB: { prepare: () => ({ bind: explode }) } } }]);
  cases.push(["the statement rejects", { env: { DB: { prepare: () => ({ bind: () => ({ all: async () => explode() }) }) } } }]);
  cases.push(["the statement answers nothing", { env: { DB: { prepare: () => ({ bind: () => ({ all: async () => undefined }) }) } } }]);
  cases.push(["the statement answers no list", { env: { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: "x" }) }) }) } } }]);
  cases.push(["the connector tables do not exist", { db: { noTables: true } }]);
  for (const [label, o] of cases) {
    const w = await doorWorld(o);
    const r = await w.send({ body: PING, token: good });
    ok(isUnavailable(r) && !r.thrown, "when " + label + ": UNAVAILABLE (429), never 5xx", { status: r.status, text: r.text, thrown: r.thrown && r.thrown.message });
  }
  // a tool handler that throws, planted where run 3 will put the real tools
  const w = await doorWorld();
  w.d.raw.prepare("UPDATE ai_users SET prices_on = 1, leads_on = 1").run();
  const H = w.W.MCP_TOOL_HANDLERS;
  // Run 3 (J2) changed this rule: the six read tools have their handlers. They are put back at the end.
  ok(H && typeof H === "object" && JSON.stringify(Object.keys(H)) === JSON.stringify(["list_leads_needing_attention", "get_lead", "list_calendar", "get_project_status", "list_estimates", "list_price_list",
    // Actions build changed this rule: the draft and change actions and the read of the estimate drafts.
    "create_lead", "update_lead", "add_lead_note", "log_lead_follow_up", "create_calendar_entry", "add_project_note", "save_estimate_draft", "get_estimate_drafts", "place_estimate_draft", "create_draft_invoices"]) && Object.values(H).every((f) => typeof f === "function"), "the handlers are the six read tools, the actions and the drafts read, and nothing else", H && Object.keys(H));
  const realHandlers = Object.assign({}, H);
  H.list_price_list = explode;
  H.list_leads_needing_attention = async () => { await null; explode(); };
  let leadRuns = 0;
  H.get_lead = async () => { leadRuns++; return { secret: "must never be seen" }; };
  let r = await w.send({ body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_price_list", arguments: {} } }, token: good });
  ok(isToolFailed(r), "a planted tool handler that throws: UNAVAILABLE (429)", { status: r.status, text: r.text });
  r = await w.send({ body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_leads_needing_attention", arguments: {} } }, token: good });
  ok(isToolFailed(r), "a planted tool handler that rejects later: UNAVAILABLE (429)", { status: r.status, text: r.text });
  const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
  r = await w.send({ body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_price_list", arguments: {}, _meta: META } }, token: good, headers: { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "list_price_list" } });
  ok(isToolFailed(r), "the same under protocol 2026-07-28: UNAVAILABLE (429)", { status: r.status, text: r.text });
  // get_lead is planted and called: arguments its schema refuses never reach the handler.
  for (const [label, args] of [["no id", {}], ["an unknown argument", { id: "lead-1", extra: 1 }], ["an id that is not text", { id: 5 }]]) {
    r = await w.send({ body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_lead", arguments: args } }, token: good });
    ok(r.status === 200 && r.json && r.json.result && r.json.result.isError === true && r.json.result.structuredContent.error === "bad_argument" && leadRuns === 0,
      "get_lead with " + label + ": bad_argument, and the planted handler never ran", { status: r.status, text: r.text.slice(0, 200), runs: leadRuns });
  }
  w.d.raw.prepare("UPDATE ai_users SET leads_on = 0").run();
  r = await w.send({ body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_lead", arguments: { id: "lead-1" } } }, token: good });
  ok(r.status === 200 && r.json && r.json.result && r.json.result.structuredContent.error === "area_off" && leadRuns === 0, "get_lead with its area off: area_off, and the planted handler never ran", { text: r.text.slice(0, 200), runs: leadRuns });
  Object.assign(H, realHandlers);
  // the last line of defence, on its own
  const safe = w.W.mcpSafeAnswer;
  const statusOf = (x) => safe(x).status;
  ok(statusOf(new Response("boom", { status: 500 })) === 429 && statusOf(new Response("boom", { status: 503 })) === 429 && statusOf(new Response("x", { status: 599 })) === 429, "an answer of 500 or more is discarded: 429");
  ok(statusOf(undefined) === 429 && statusOf(null) === 429 && statusOf({ status: "200" }) === 429 && statusOf({}) === 429, "a missing or misshapen answer is discarded: 429");
  ok(await safe(new Response("stack trace here", { status: 500 })).text() === '{"error":"unavailable","message":"Apex could not reach its data right now. Wait a minute and try again."}', "the discarded answer's body is not passed on");
  ok(statusOf(new Response("{}", { status: 200 })) === 200 && statusOf(new Response(null, { status: 202 })) === 202 && statusOf(new Response("{}", { status: 404 })) === 404, "200, 202 and 404 pass through");
  ok(statusOf(new Response("{}", { status: 406 })) === 400 && statusOf(new Response("{}", { status: 415 })) === 400 && statusOf(new Response(null, { status: 499 })) === 400, "any other refusal of the protocol library becomes 400");
  ok(safe(new Response("{}", { status: 200, headers: { "Mcp-Session-Id": "x", "Set-Cookie": "a=b" } })).headers.get("Mcp-Session-Id") === null, "no session id and no cookie ever leaves");
}

// ---- F5: the request's Content-Type, and what the protocol handler may answer
{
  const w = await doorWorld();
  for (const [label, type] of [["text/plain", "text/plain"], ["a form", "application/x-www-form-urlencoded"], ["an empty type", ""], ["a type that only ends with json", "text/json"]]) {
    const r = await w.send({ body: JSON.stringify(PING), token: good, headers: { "Content-Type": type } });
    ok(r.status === 400 && untouched(w), "a request Content-Type of " + label + ": 400, nothing touched", r.status);
  }
  let r = await w.send({ body: JSON.stringify(PING), headers: { "Content-Type": "text/plain" } });
  ok(r.status === 401, "the credential is checked before the request Content-Type (401, not 400)", r.status);
  r = await w.send({ body: JSON.stringify(PING), token: good, headers: { "Content-Type": "application/json; charset=utf-8" } });
  ok(r.status === 200, "application/json with a charset is accepted", r.status);
  r = await w.send({ body: { jsonrpc: "2.0", method: "notifications/initialized" }, token: good });
  ok(r.status === 202 && r.text === "", "a notification is still answered 202 with no body", { status: r.status, text: r.text });
  const from = w.W.mcpProtocolAnswer;
  ok(typeof from === "function", "mcpProtocolAnswer exists");
  if (typeof from === "function") {
    const isUn = async (x) => { const a = from(x); return a.status === 429 && (await a.text()) === '{"error":"unavailable","message":"Apex could not reach its data right now. Wait a minute and try again."}'; };
    ok(await isUn(new Response("<html>", { status: 200, headers: { "Content-Type": "text/html" } })), "a protocol answer that is not application/json is UNAVAILABLE");
    ok(await isUn(new Response("data: x", { status: 200, headers: { "Content-Type": "text/event-stream" } })), "an event stream from the protocol handler is UNAVAILABLE");
    ok(await isUn(new Response("{}", { status: 200 })), "a protocol answer with no JSON Content-Type is UNAVAILABLE");
    ok(await isUn(new Response("accepted", { status: 202, headers: { "Content-Type": "text/plain" } })), "a 202 that carries a body that is not JSON is UNAVAILABLE");
    ok(await isUn(undefined) && await isUn(null), "a missing protocol answer is UNAVAILABLE");
    ok(from(new Response(null, { status: 202 })).status === 202, "a 202 with no body passes");
    const nf = from(new Response('{"e":1}', { status: 404, headers: { "Content-Type": "application/json" } }));
    ok(nf.status === 400 && (await nf.text()) === '{"e":1}', "a 404 from the library becomes 400: on /mcp a 404 means only off or a wrong host", nf.status);
    const fine = from(new Response('{"a":1}', { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } }));
    ok(fine.status === 200 && (await fine.text()) === '{"a":1}', "a JSON answer passes unchanged");
  }
}

// ---- G7 (run 3): server/discover and notifications/cancelled are answered at the door
{
  const w = await doorWorld();
  const callsOf = () => (w.ns.rows("mcpb:biz_1").filter((x) => /^mcp_calls:/.test(x.kind))[0] || { n: 0 }).n;
  let r = await w.send({ body: { jsonrpc: "2.0", id: 41, method: "server/discover" }, token: good });
  ok(r.status === 200 && r.text === '{"jsonrpc":"2.0","id":41,"result":{}}' && r.headers.get("Content-Type") === "application/json" && r.headers.get("Cache-Control") === "no-store", "server/discover answers 200 with an empty result and the id of the request", { status: r.status, text: r.text });
  ok(w.d.statements.length === 0 && callsOf() === 1 && w.ns.calls.map((c) => c.method).join() === "mcpCall,mcpCount", "it ran zero statements and took one business count (and the global one)", [w.d.statements.length, w.ns.calls.map((c) => c.method)]);
  r = await w.send({ body: { jsonrpc: "2.0", id: "abc", method: "server/discover", params: { anything: [1, 2] } }, token: good });
  ok(r.status === 200 && r.text === '{"jsonrpc":"2.0","id":"abc","result":{}}', "an id that is text comes back as it was sent, and params change nothing", r.text);
  r = await w.send({ body: { jsonrpc: "2.0", id: { a: 1 }, method: "server/discover" }, token: good });
  ok(r.status === 200 && r.text === '{"jsonrpc":"2.0","id":null,"result":{}}', "an id that is neither text nor a number is answered as null", r.text);
  w.ns.calls.length = 0;
  r = await w.send({ body: { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 41, reason: "gave up" } }, token: good });
  ok(r.status === 202 && r.text === "" && r.headers.get("Cache-Control") === "no-store", "notifications/cancelled answers 202 with no body", { status: r.status, text: r.text });
  ok(w.d.statements.length === 0 && callsOf() === 4 && w.ns.calls.map((c) => c.method).join() === "mcpCall,mcpCount", "it ran zero statements and took one business count (and the global one)", [w.d.statements.length, callsOf()]);
  r = await w.send({ body: { jsonrpc: "2.0", id: 42, method: "server/unknown" }, token: good });
  ok(r.status === 400 && r.json && r.json.error && r.json.error.code === -32601 && w.d.statements.length === 3, "a third unknown method is still refused as in run 2 (400, method not found), after the full check", { status: r.status, text: r.text.slice(0, 120) });
  // Both come after the count: a credential of an old generation gets neither.
  const w2 = await doorWorld();
  await w2.ns.direct("mcpb:biz_1").mcpSetGen(3);
  r = await w2.send({ body: { jsonrpc: "2.0", id: 1, method: "server/discover" }, token: good });
  ok(r.status === 401 && w2.d.statements.length === 0, "server/discover with a credential of an old generation: 401, as every other method", r.status);
  // And after the limits: a business over its burst gets BUSY, not an answer.
  const w3 = await doorWorld();
  w3.ns.state("mcpb:biz_1").db.prepare("INSERT INTO mcp_counts (kind, n) VALUES (?, 20)").run("mcp_min:" + new Date(clock.now).toISOString().slice(0, 16));
  r = await w3.send({ body: { jsonrpc: "2.0", id: 1, method: "server/discover" }, token: good });
  ok(r.status === 429 && r.text === '{"error":"busy","message":"Too many requests were sent in a short time. Wait a minute and try again."}' && r.headers.get("Retry-After") === "60", "server/discover of a business over its burst: BUSY", { status: r.status, text: r.text });
}

// ---- the Worker's REAL entry (default.fetch) with a database and a counter that both throw
{
  const d = makeDb({ throws: true });
  const w = makeWorld({ d: d, budget: { broken: true } });
  // Test values only: the alert path sends nothing real (the fetch below is a fake).
  w.env.TELEGRAM_BOT_TOKEN = "test-bot-token";
  w.env.TELEGRAM_ALERT_CHAT_ID = "test-chat";
  const realFetch = globalThis.fetch;
  const outbound = [];
  globalThis.fetch = async function (url, init) { outbound.push({ url: String(url), body: String((init && init.body) || "") }); return new Response("{}", { status: 200 }); };
  const realLog = console.log, realErr = console.error;
  console.log = function () { return undefined; };
  console.error = function () { return undefined; };
  let res = null, thrown = null;
  const waits = [];
  try {
    res = await w.W.default.fetch(new Request(ORIGIN + "/mcp", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + good }, body: JSON.stringify(PING) }), w.env, { waitUntil: function (p) { waits.push(p); } });
    await Promise.all(waits);
  } catch (e) { thrown = e; }
  console.log = realLog; console.error = realErr;
  globalThis.fetch = realFetch;
  ok(!thrown && res && res.status === 429, "through the Worker's real entry, with a database and a counter that throw: 429", { status: res && res.status, thrown: thrown && thrown.message });
  // Run 3 (H3, H4) changed this rule: a counter that is down is not silent.
  // The one counter_down alert goes through notifyNicoleTelegram: one Telegram
  // message with the fixed text and one support_tickets insert. No error
  // report of the request is written and nothing stores its body.
  const tickets = d.statements.filter((q) => /support_tickets/.test(q));
  ok(tickets.length === 1 && /^INSERT OR IGNORE INTO support_tickets \(id, created_at, reporter_email, reporter_name, language, kind, page, transcript_json, original_words, summary_en, guidance, status\) VALUES \(\?, \?, 'system', 'System \(auto\)', 'en', 'broken', 'telegram-alert', '\[\]', \?, \?, NULL, 'open'\)$/.test(tickets[0]),
    "the only support_tickets statement is the alert path's own insert of one alert", tickets);
  const sentText = outbound.length === 1 ? new URLSearchParams(outbound[0].body).get("text") : "";
  ok(outbound.length === 1 && outbound[0].url === "https://api.telegram.org/bottest-bot-token/sendMessage" && /^Apex Claude connector: a counter object failed at UTC hour \d{4}-\d{2}-\d{2}T\d{2}\. Connector requests may be answered unavailable until it works again\.$/.test(sentText),
    "the only outbound request goes to api.telegram.org, with the fixed text of one counter_down alert", outbound.map((o) => o.url.replace(/bot[^/]+/, "bot(token)")));
  ok(d.statements.every((q) => q.indexOf("ping") === -1 && q.indexOf("apxai_") === -1 && !/error_reports|request_body|body_json/.test(q)) && outbound.every((o) => o.body.indexOf("apxai_") === -1 && o.body.indexOf("jsonrpc") === -1),
    "no statement and no outbound request holds the request body or the credential");
  seen.push({ status: res ? res.status : 0, thrown: thrown, text: res ? await res.text() : "" });
}

// ---- nothing above answered 5xx, threw, or logged more than a fixed word
ok(seen.length > 70 && seen.every((r) => r.status >= 200 && r.status < 500 && !r.thrown), "none of the " + seen.length + " answers above is 5xx and no throw escaped", seen.filter((r) => !(r.status < 500)).map((r) => r.status));
ok(seen.every((r) => [200, 202, 400, 401, 403, 404, 405, 413, 429].indexOf(r.status) !== -1), "every status is one of 200, 202, 400, 401, 403, 404, 405, 413, 429", [...new Set(seen.map((r) => r.status))]);
ok(allLogs.length > 0 && allLogs.every((l) => /^(mcp_[a-z_]+ [A-Za-z]*|mcp_rows \d+ \d+ \d+)$/.test(l)), "every log line is a fixed word with an error name, or the mcp_rows line", allLogs.filter((l) => !/^(mcp_[a-z_]+ [A-Za-z]*|mcp_rows \d+ \d+ \d+)$/.test(l)).slice(0, 5));
ok(allLogs.every((l) => l.indexOf(KEY) === -1 && l.indexOf("apxai_") === -1 && l.indexOf("planted") === -1), "no log line holds the key, a credential or an error message");
ok(seen.every((r) => r.text.indexOf(KEY) === -1 && r.text.indexOf("planted") === -1 && r.text.indexOf("must never be seen") === -1), "no answer holds the key or an error message");

T.done();
