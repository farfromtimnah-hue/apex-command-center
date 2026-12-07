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
ok(!/MCP_TOKEN_KEY_PREVIOUS/.test(workerSrc) && !/PREVIOUS/.test(mcpFile("credential.mjs")), "no code names a previous key setting");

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

T.done();
