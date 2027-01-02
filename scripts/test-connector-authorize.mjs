// T7. Apex connector for Claude: GET /oauth/authorize, the two metadata
// routes, the local error pages and what may leave a connector route.
// Requests go through the real router (handleFetch) with fake bindings that
// record every Durable Object call and every statement.
// No network, no production data, no real key, no real host.
//
//   node scripts/test-connector-authorize.mjs
import { readFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { ORIGIN, KEY, API, mod, clock, makeWorld, makeDb, makeNamespace, authorizePath, startFlow, connectToCode, connectApp, plantBusiness, plantLogin, sha256, CLIENT_ID, REDIRECT, CODE_CLIENT_ID, PASTED_CLIENT_ID, LOOPBACK, LOOPBACK_IP, CODE_APP, COOKIE, CHALLENGE_OF, VERIFIER, connectorBlock, stripComments, makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const seen = [];
function world(o) {
  const w = makeWorld(o);
  const send = w.send;
  w.send = async function (x) { const r = await send(x); seen.push(Object.assign({ path: (x && x.path) || "/mcp" }, r)); return r; };
  return w;
}
const get = (w, path, extra) => w.send(Object.assign({ method: "GET", path: path }, extra || {}));
const untouched = (w) => w.ns.calls.length === 0 && w.d.statements.length === 0;
const MARK = "ZZMARKERZZ";
const APP_LINE = "This app cannot connect to Apex.";
const APP_LINE_PT = "Este aplicativo não pode se conectar à Apex.";
const BUSY_LINE = "Too busy right now. Try again in a few minutes.";
const isPage = (r, line) => r.status === (line === BUSY_LINE ? 429 : 400) && String(r.headers.get("Content-Type")).indexOf("text/html") === 0 && r.text.indexOf(line) !== -1 &&
  r.headers.get("Location") === null && r.headers.get("Content-Security-Policy") === "default-src 'none'; frame-ancestors 'none'" && r.headers.get("X-Frame-Options") === "DENY" &&
  r.headers.get("Cache-Control") === "no-store" && r.headers.get("Referrer-Policy") === "no-referrer" && r.headers.get("X-Content-Type-Options") === "nosniff" && r.cookies.length === 0;

// ======================================================================
// 1. The one app: a wrong client id or return address gets the page, never a redirect
// ======================================================================
{
  const w = world();
  const wrong = [
    ["a wrong client id", { client_id: "https://evil.example/" + MARK }],
    ["a client id that only starts with the right one", { client_id: CLIENT_ID + "x" }],
    ["a client id with a trailing slash", { client_id: CLIENT_ID + "/" }],
    ["the client id in capitals", { client_id: CLIENT_ID.toUpperCase() }],
    ["Claude Code's own client id", { client_id: "claude-code" }],
    ["no client id", { client_id: undefined }],
    ["a wrong return address", { redirect_uri: "https://evil.example/" + MARK }],
    ["a return address with an extra path", { redirect_uri: REDIRECT + "/more" }],
    ["a return address with a query", { redirect_uri: REDIRECT + "?next=" + MARK }],
    ["a return address with a fragment", { redirect_uri: REDIRECT + "#x" }],
    ["a return address on another host", { redirect_uri: "https://claude.ai.evil.example/api/mcp/auth_callback" }],
    ["a return address over http", { redirect_uri: REDIRECT.replace("https:", "http:") }],
    ["a localhost address", { redirect_uri: "http://localhost:3118/callback" }],
    ["a 127.0.0.1 address", { redirect_uri: "http://127.0.0.1:3118/callback" }],
    ["a claude.com address", { redirect_uri: "https://claude.com/api/mcp/auth_callback" }],
    ["no return address", { redirect_uri: undefined }]
  ];
  for (const [label, over] of wrong) {
    const r = await get(w, authorizePath(Object.assign({ state: MARK }, over)));
    ok(isPage(r, APP_LINE) && r.text.indexOf(APP_LINE_PT) !== -1, label + ": the local error page in both languages, no redirect", { status: r.status, loc: r.headers.get("Location") });
    ok(r.text.indexOf(MARK) === -1 && r.text.indexOf("evil") === -1 && r.text.indexOf("claude") === -1, label + ": the page echoes nothing from the request");
  }
  let r = await get(w, authorizePath() + "&client_id=" + encodeURIComponent(CLIENT_ID));
  ok(isPage(r, APP_LINE), "a client id sent twice: the page", r.status);
  r = await get(w, authorizePath() + "&redirect_uri=" + encodeURIComponent("https://evil.example/cb"));
  ok(isPage(r, APP_LINE), "a second return address beside the right one: the page", r.status);
  ok(untouched(w), "none of these touched a Durable Object or the database");
  ok(/<script|src=|href=|https?:\/\//i.test(r.text) === false, "the page holds no script, no outside file and no link");
}

// ======================================================================
// 2. Everything else that is wrong redirects ONLY to the constant
// ======================================================================
{
  const w = world();
  const back = (r) => { const loc = r.headers.get("Location") || ""; return loc.indexOf(REDIRECT + "?") === 0 ? new URL(loc).searchParams : null; };
  const cases = [
    ["missing PKCE", { code_challenge: undefined }, "invalid_request"],
    ["plain PKCE", { code_challenge_method: "plain" }, "invalid_request"],
    ["no PKCE method", { code_challenge_method: undefined }, "invalid_request"],
    ["a challenge of 42 characters", { code_challenge: "a".repeat(42) }, "invalid_request"],
    ["a challenge of 44 characters", { code_challenge: "a".repeat(44) }, "invalid_request"],
    ["a challenge with a character that is not base64url", { code_challenge: "a".repeat(42) + "+" }, "invalid_request"],
    ["a wrong resource", { resource: "https://other.example/mcp" }, "invalid_request"],
    ["the resource without its path", { resource: ORIGIN }, "invalid_request"],
    ["no resource", { resource: undefined }, "invalid_request"],
    ["a wrong response type", { response_type: "token" }, "invalid_request"],
    ["no response type", { response_type: undefined }, "invalid_request"],
    ["a wrong scope", { scope: "write" }, "invalid_scope"],
    ["two scopes", { scope: "apex write" }, "invalid_scope"],
    // Security review 2026-12-07: the scope is named apex; the old name read is refused like any other.
    ["the old scope name read", { scope: "read" }, "invalid_scope"]
  ];
  for (const [label, over, error] of cases) {
    const r = await get(w, authorizePath(Object.assign({ state: "s t&a=te/" + MARK }, over)));
    const q = back(r);
    ok(r.status === 302 && q !== null && q.get("error") === error && q.get("iss") === ORIGIN && q.get("state") === "s t&a=te/" + MARK && [...q.keys()].sort().join() === "error,iss,state",
      label + ": 302 to the constant with error=" + error + ", iss and the state", { status: r.status, loc: r.headers.get("Location") });
    ok(r.cookies.length === 0 && r.text === "", label + ": no cookie and no body");
  }
  for (const [label, over] of [["a missing state", { state: undefined }], ["an empty state", { state: "" }], ["a state of 513 characters", { state: "s".repeat(513) }]]) {
    const r = await get(w, authorizePath(over));
    const q = back(r);
    ok(r.status === 302 && q !== null && q.get("error") === "invalid_request" && q.get("iss") === ORIGIN && !q.has("state") && [...q.keys()].sort().join() === "error,iss", label + ": 302 with error=invalid_request and iss, and NO state", r.headers.get("Location"));
  }
  let r = await get(w, authorizePath({ state: "s".repeat(512) }));
  ok(r.status === 302 && (r.headers.get("Location") || "").indexOf(w.W.DEFAULT_ORIGIN + "/claude-approve.html#") === 0, "a state of exactly 512 characters is accepted", r.status);
  r = await get(w, authorizePath({ scope: undefined }));
  ok(r.status === 302 && (r.headers.get("Location") || "").indexOf("#p=") !== -1, "no scope at all is accepted", r.headers.get("Location"));
  r = await get(w, authorizePath({ scope: "" }));
  ok(r.status === 302 && (r.headers.get("Location") || "").indexOf("#p=") !== -1, "an empty scope is accepted");
  ok(untouched(w), "none of these touched a Durable Object or the database");
}

// ======================================================================
// 3. A valid request: the cookie and the signed blob in the fragment
// ======================================================================
{
  const w = world();
  const r = await get(w, authorizePath({ state: "my state/1" }));
  const loc = r.headers.get("Location") || "";
  ok(r.status === 302 && r.text === "", "a valid request answers 302 with no body", r.status);
  const m = /^https:\/\/apex\.resonateai\.online\/claude-approve\.html#p=([A-Za-z0-9_-]+)&g=([A-Za-z0-9_-]{43})$/.exec(loc);
  ok(m !== null && loc.indexOf(w.W.DEFAULT_ORIGIN + "/claude-approve.html#") === 0, "it redirects to the approval page of the app, with p and g in the fragment", loc.slice(0, 80));
  ok(loc.indexOf("?") === -1, "nothing is in the query: the blob is never sent to a server");
  ok(r.cookies.length === 1, "exactly one cookie is set", r.cookies);
  const c = r.cookies[0] || "";
  const cm = /^__Host-apex_claude_req=([A-Za-z0-9_-]{43}); HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=600$/.exec(c);
  ok(cm !== null, "the cookie is __Host-apex_claude_req with HttpOnly, Secure, SameSite=Lax, Path=/ and Max-Age=600", c);
  ok(!/Domain=/i.test(c), "the cookie names no domain");
  const blob = m ? JSON.parse(Buffer.from(m[1], "base64url").toString("utf8")) : {};
  ok(JSON.stringify(Object.keys(blob)) === JSON.stringify(["id", "client_id", "redirect_uri", "state", "code_challenge", "resource", "scope", "cookie_hash", "exp"]), "the blob holds exactly id, client_id, redirect_uri, state, code_challenge, resource, scope, cookie_hash and exp", Object.keys(blob));
  ok(/^[A-Za-z0-9_-]{43}$/.test(blob.id) && blob.client_id === CLIENT_ID && blob.redirect_uri === REDIRECT && blob.state === "my state/1" && blob.code_challenge === CHALLENGE_OF(VERIFIER) && blob.resource === ORIGIN + "/mcp" && blob.scope === "apex", "its fields are the request's own", blob);
  ok(cm !== null && blob.cookie_hash === sha256(cm[1]), "cookie_hash is the SHA-256 of the cookie value, and the value itself is not in the blob");
  ok(m !== null && cm !== null && loc.indexOf(cm[1]) === -1, "the cookie value is nowhere in the address");
  ok(blob.exp === new Date(clock.now + 600000).toISOString(), "exp is 600 seconds ahead, as an ISO time", blob.exp);
  ok(m !== null && (await mod.mcpVerifyBlob(m[1], m[2], [KEY])) === true, "g is the tag of p under the connector's key");
  ok(r.headers.get("Referrer-Policy") === "no-referrer" && r.headers.get("X-Content-Type-Options") === "nosniff" && r.headers.get("Cache-Control") === "no-store", "the redirect carries Referrer-Policy: no-referrer, nosniff and no-store");
  const again = await get(w, authorizePath({ state: "my state/1" }));
  const m2 = /#p=([A-Za-z0-9_-]+)&g=/.exec(again.headers.get("Location") || "");
  ok(m2 !== null && m !== null && m2[1] !== m[1] && again.cookies[0] !== c, "a second request gets another id and another cookie value");
  for (let i = 0; i < 25; i++) { await get(w, authorizePath()); }
  ok(untouched(w), "/oauth/authorize makes no Durable Object call and no statement however often it is called", { calls: w.ns.calls.length, statements: w.d.statements.length });
  ok(w.logs.length === 0, "and it logs nothing", w.logs.slice(0, 3));
}

// ======================================================================
// 4. The metadata
// ======================================================================
{
  const w = world();
  const pr = { resource: ORIGIN + "/mcp", authorization_servers: [ORIGIN], bearer_methods_supported: ["header"], scopes_supported: ["apex"] };
  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
    const r = await get(w, path);
    ok(r.status === 200 && JSON.stringify(r.json) === JSON.stringify(pr) && String(r.headers.get("Content-Type")).indexOf("application/json") === 0, path + " is exactly the protected resource metadata", r.text);
  }
  const r = await get(w, "/.well-known/oauth-authorization-server");
  const as = { issuer: ORIGIN, authorization_endpoint: ORIGIN + "/oauth/authorize", token_endpoint: ORIGIN + "/oauth/token", response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], scopes_supported: ["apex"], client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true };
  ok(r.status === 200 && JSON.stringify(r.json) === JSON.stringify(as), "/.well-known/oauth-authorization-server is exactly the authorization server metadata", r.text);
  ok(r.text.indexOf("registration_endpoint") === -1, "there is no registration_endpoint");
  ok(untouched(w), "the metadata reads no database and calls no Durable Object");
}
{
  // Run 3 (G6): the decided public address, as a TEST value only (it is set in no file).
  const PUBLIC = "https://mcp.resonateai.online";
  const w = world({ env: { MCP_PUBLIC_ORIGIN: PUBLIC } });
  const at = (path) => w.send({ method: "GET", path: path, origin: PUBLIC });
  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
    const r = await at(path);
    ok(r.status === 200 && r.json && r.json.resource === "https://mcp.resonateai.online/mcp" && JSON.stringify(r.json.authorization_servers) === JSON.stringify(["https://mcp.resonateai.online"]), "with the decided public address, " + path + " names the resource https://mcp.resonateai.online/mcp", r.text);
  }
  const r = await at("/.well-known/oauth-authorization-server");
  ok(r.status === 200 && r.json && r.json.issuer === "https://mcp.resonateai.online" && r.json.authorization_endpoint === "https://mcp.resonateai.online/oauth/authorize" && r.json.token_endpoint === "https://mcp.resonateai.online/oauth/token",
    "the issuer is https://mcp.resonateai.online and the endpoints sit under it", r.text);
  const all = [r.json.issuer, r.json.authorization_endpoint, r.json.token_endpoint];
  ok(all.every((u) => u === PUBLIC || u.indexOf(PUBLIC + "/") === 0), "the three endpoints sit under the public address", all);
  ok((await w.send({ method: "GET", path: "/.well-known/oauth-authorization-server" })).status === 404, "the same path on another host is 404");
}

// ======================================================================
// 5. Off, a wrong host, a wrong method, and every dependency throwing
// ======================================================================
const PATHS = [["/.well-known/oauth-protected-resource", "GET"], ["/.well-known/oauth-protected-resource/mcp", "GET"], ["/.well-known/oauth-authorization-server", "GET"],
  ["/oauth/authorize", "GET"], ["/oauth/complete", "GET"], ["/oauth/token", "POST"]];
{
  for (const [label, env] of [["MCP_ENABLED is \"0\"", { MCP_ENABLED: "0" }], ["MCP_ENABLED is not set", { MCP_ENABLED: undefined }], ["the key is missing", { MCP_TOKEN_KEY: undefined }], ["the origin setting is missing", { MCP_PUBLIC_ORIGIN: undefined }]]) {
    const w = world({ env: env });
    for (const [path, method] of PATHS) {
      const r = await w.send({ method: method, path: path === "/oauth/authorize" ? authorizePath() : path, body: method === "POST" ? "grant_type=x" : undefined, headers: method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {} });
      ok(r.status === 404 && r.text === "" && r.cookies.length === 0 && untouched(w), "off when " + label + ": " + path + " answers a plain 404, nothing touched", r.status);
    }
  }
  const w = world();
  for (const [path, method] of PATHS) {
    const r = await w.send({ method: method, origin: "https://other.example", path: path === "/oauth/authorize" ? authorizePath() : path, body: method === "POST" ? "grant_type=x" : undefined, headers: method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {} });
    ok(r.status === 404 && r.text === "" && untouched(w), "a wrong host: " + path + " answers 404, nothing touched", r.status);
    for (const wrongMethod of method === "GET" ? ["POST", "PUT", "DELETE", "HEAD"] : ["GET", "PUT", "DELETE"]) {
      const r2 = await w.send({ method: wrongMethod, path: path === "/oauth/authorize" ? authorizePath() : path, body: wrongMethod === "GET" || wrongMethod === "HEAD" ? undefined : "x=1", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
      ok(r2.status === 405 && r2.headers.get("Allow") === method && untouched(w), wrongMethod + " " + path + ": 405, nothing touched", r2.status);
    }
  }
}
{
  const explode = () => { throw new Error("planted failure " + KEY); };
  const broken = [
    ["the database throws", { db: { throws: true } }],
    ["the counter object throws", { budget: { broken: true } }],
    ["both bindings are missing", { env: { DB: undefined, CLAUDE_BUDGET: undefined } }],
    ["idFromName throws", { ns: Object.assign(makeNamespace(), { idFromName: explode }) }],
    ["prepare throws", { env: { DB: { prepare: explode, batch: explode } } }]
  ];
  for (const [label, o] of broken) {
    const w = world(o);
    for (const [path, method] of PATHS) {
      const r = await w.send({ method: method, path: path === "/oauth/authorize" ? authorizePath() : path === "/oauth/complete" ? "/oauth/complete?req=x&t=y" : path, cookie: COOKIE + "=" + "c".repeat(43),
        body: method === "POST" ? "grant_type=authorization_code" : undefined, headers: method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {} });
      ok(r.status >= 200 && r.status < 500 && !r.thrown, "when " + label + ": " + path + " answers " + r.status + ", never 5xx", r.status);
    }
  }
}

// ======================================================================
// 6. What may leave: 302 and the one cookie only on authorize and complete
// ======================================================================
{
  const w = world();
  const safe = w.W.mcpSafeAnswer;
  const redirect = () => new Response(null, { status: 302, headers: [["Location", REDIRECT + "?code=x&iss=y"], ["Set-Cookie", COOKIE + "=v; Path=/"]] });
  for (const route of ["/mcp", "/oauth/token", "/.well-known/oauth-authorization-server", undefined]) {
    const a = safe(redirect(), route);
    ok(a.status !== 302 && a.headers.getSetCookie().length === 0 && a.headers.get("Location") === null, "a 302 with a cookie never leaves " + (route || "a route with no name") + " (" + a.status + ")");
  }
  for (const route of ["/oauth/authorize", "/oauth/complete"]) {
    const a = safe(redirect(), route);
    ok(a.status === 302 && a.headers.getSetCookie().length === 1 && a.headers.getSetCookie()[0].indexOf(COOKIE + "=") === 0, route + " may send the 302 and the one cookie");
    const two = safe(new Response(null, { status: 302, headers: [["Location", REDIRECT + "?code=x"], ["Set-Cookie", "session=abc; Path=/"], ["Set-Cookie", COOKIE + "=v; Path=/"]] }), route);
    ok(two.headers.getSetCookie().length === 1 && two.headers.getSetCookie()[0].indexOf(COOKIE + "=") === 0, route + " sends no cookie of another name", two.headers.getSetCookie());
    const other = safe(new Response(null, { status: 302, headers: [["Location", REDIRECT + "?code=x"], ["Set-Cookie", "__Host-apex_claude_req2=v; Path=/"]] }), route);
    ok(other.headers.getSetCookie().length === 0, route + " drops a cookie whose name only starts the same");
    const away = safe(new Response(null, { status: 302, headers: { Location: "https://evil.example/?x=1" } }), route);
    ok(away.status === 429 && away.headers.get("Location") === null, route + ": a redirect to any other address is discarded (the busy page)", away.status);
    const near = safe(new Response(null, { status: 302, headers: { Location: REDIRECT + ".evil.example/?x=1" } }), route);
    ok(near.status === 429 && near.headers.get("Location") === null, route + ": a redirect to an address that only starts like the constant is discarded", near.status);
    const boom = safe(new Response("stack", { status: 500 }), route);
    ok(boom.status === 429 && (await boom.text()).indexOf(BUSY_LINE) !== -1, route + ": an answer of 500 or more becomes the busy page (429)");
    const none = safe(undefined, route);
    ok(none.status === 429 && String(none.headers.get("Content-Type")).indexOf("text/html") === 0, route + ": a missing answer becomes the busy page");
  }
  const tok = safe(new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }), "/oauth/token");
  ok(tok.headers.get("Referrer-Policy") === "no-referrer" && tok.headers.get("X-Content-Type-Options") === "nosniff", "an /oauth/token answer carries Referrer-Policy: no-referrer and nosniff");
  const mcp = safe(new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }), "/mcp");
  ok(mcp.status === 200 && mcp.headers.get("Referrer-Policy") === null, "nothing changes for /mcp");
}

// ---- the three fixed lines, and nothing else a person reads
{
  const block = connectorBlock();
  const lines = ["This app cannot connect to Apex.", "Este aplicativo n\\u00e3o pode se conectar \\u00e0 Apex.", "This request was not started in this browser. Start again from Claude.",
    "Este pedido n\\u00e3o foi iniciado neste navegador. Comece novamente pelo Claude.", "Too busy right now. Try again in a few minutes.", "Muito movimento agora. Tente de novo em alguns minutos."];
  ok(lines.every((l) => block.indexOf(l) !== -1), "the connector block holds the three fixed lines in English and Portuguese, accents as \\u escapes", lines.filter((l) => block.indexOf(l) === -1));
  ok(!/[^\x00-\x7F]/.test(stripComments(block)), "the connector block holds no character outside ASCII in its code");
  ok(/var MCP_CLIENT_ID = "https:\/\/claude\.ai\/oauth\/mcp-oauth-client-metadata";/.test(block) && /var MCP_REDIRECT_URI = "https:\/\/claude\.ai\/api\/mcp\/auth_callback";/.test(block), "the client id and the return address are two constants");
  // Build A: Claude Code's own published id is a third constant, compared exactly. Nothing is fetched to check it.
  ok(/var MCP_CODE_CLIENT_ID = "https:\/\/claude\.ai\/oauth\/claude-code-client-metadata";/.test(block), "Claude Code's id is a constant beside them");
  ok(/MUST be confirmed by the coordinator before the flag turns on/.test(block), "the client id constant carries the comment that it must be confirmed");
  // Build A changed this rule on purpose (part 1: Claude Code signs in with a loopback address). The old rule was "no localhost at all".
  // The new one is as strict about everything else and says exactly where the loopback hosts may stand: once each, inside the ONE anchored pattern.
  const code = stripComments(block);
  ok(!/registration_endpoint|\/register\b|claude\.com/.test(code), "the block has no client registration and no claude.com address");
  const loopLine = code.split("\n").filter((l) => /localhost|127\\?\.0\\?\.0\\?\.1/.test(l));
  ok(loopLine.length === 1 && /^var MCP_LOOPBACK = \/\^http:/.test(loopLine[0].trim()) && /\\\/callback\$\/;$/.test(loopLine[0].trim()) && (code.match(/localhost/g) || []).length === 1 && (code.match(/127\\?\.0\\?\.0\\?\.1/g) || []).length === 1,
    "localhost and 127.0.0.1 stand in ONE place in the block: the one pattern MCP_LOOPBACK, anchored at both ends (^http: ... /callback$)", loopLine);
  ok(!/\[::1\]|::1|0\.0\.0\.0/.test(code), "the block names no other loopback form ([::1] and 0.0.0.0 are refused)");
  ok(!/new URL\([^)]*redirect/.test(code) && !/decodeURIComponent\([^)]*redirect/i.test(code), "a return address is never parsed or decoded before it is compared");
}

// ======================================================================
// 7. BUILD A (2026-12-29). Claude Code signs in with its own published id and a loopback return address.
//    Rule 1: each app id goes with its own kind of return address and with no other.
//    Rule 2: a loopback address is one exact shape, checked by one anchored pattern over the raw text.
//    A request that fails either rule gets the local page, never a redirect.
// ======================================================================
const blobOf = (r) => { const m = /#p=([A-Za-z0-9_-]+)&g=/.exec(r.headers.get("Location") || ""); return m ? JSON.parse(Buffer.from(m[1], "base64url").toString("utf8")) : null; };
const refusedLocations = [];
{
  const w = world();
  ok(w.W.MCP_CODE_CLIENT_ID === CODE_CLIENT_ID && CODE_CLIENT_ID === "https://claude.ai/oauth/claude-code-client-metadata", "Claude Code's id is the constant MCP_CODE_CLIENT_ID, exactly the published address", w.W.MCP_CODE_CLIENT_ID);
  const good = [
    ["Claude's id with the claude.ai address", CLIENT_ID, REDIRECT],
    ["the pasted id with the claude.ai address", PASTED_CLIENT_ID, REDIRECT],
    ["Claude Code's id with localhost", CODE_CLIENT_ID, LOOPBACK],
    ["Claude Code's id with 127.0.0.1", CODE_CLIENT_ID, LOOPBACK_IP],
    ["Claude Code's id on port 1024", CODE_CLIENT_ID, "http://localhost:1024/callback"],
    ["Claude Code's id on port 65535", CODE_CLIENT_ID, "http://127.0.0.1:65535/callback"]
  ];
  for (const [label, id, uri] of good) {
    const r = await get(w, authorizePath({ client_id: id, redirect_uri: uri }));
    const b = blobOf(r);
    ok(r.status === 302 && (r.headers.get("Location") || "").indexOf(w.W.DEFAULT_ORIGIN + "/claude-approve.html#") === 0 && b !== null && b.client_id === id && b.redirect_uri === uri && r.cookies.length === 1,
      label + ": accepted, and the blob saves that exact id and that exact address with its port", { status: r.status, loc: r.headers.get("Location"), b: b });
  }
  const mixes = [
    ["Claude Code's id with the claude.ai address", CODE_CLIENT_ID, REDIRECT],
    ["Claude's id with a localhost address", CLIENT_ID, LOOPBACK],
    ["Claude's id with a 127.0.0.1 address", CLIENT_ID, LOOPBACK_IP],
    ["the pasted id with a localhost address", PASTED_CLIENT_ID, LOOPBACK],
    ["the pasted id with a 127.0.0.1 address", PASTED_CLIENT_ID, LOOPBACK_IP],
    ["Claude Code's id with a wrong address", CODE_CLIENT_ID, "https://evil.example/" + MARK],
    ["an unknown id with a loopback address", "https://evil.example/app", LOOPBACK],
    ["Claude Code's id in capitals", CODE_CLIENT_ID.toUpperCase(), LOOPBACK],
    ["Claude Code's id with a trailing slash", CODE_CLIENT_ID + "/", LOOPBACK]
  ];
  for (const [label, id, uri] of mixes) {
    const r = await get(w, authorizePath({ client_id: id, redirect_uri: uri, state: MARK }));
    refusedLocations.push(r.headers.get("Location"));
    ok(isPage(r, APP_LINE) && r.text.indexOf(MARK) === -1 && r.text.indexOf("localhost") === -1 && r.text.indexOf("127.0.0.1") === -1, label + ": the local page, no redirect, nothing echoed", { status: r.status, loc: r.headers.get("Location") });
  }
  const badLoop = [
    "http://localhost/callback", "http://127.0.0.1/callback", "http://localhost:/callback", "http://localhost:80/callback", "http://localhost:1023/callback", "http://localhost:0/callback",
    "http://localhost:65536/callback", "http://localhost:99999/callback", "http://localhost:03118/callback", "http://localhost:3118", "http://localhost:3118/", "http://localhost:3118/callback/",
    "http://localhost:3118/callback?x=1", "http://localhost:3118/callback?", "http://localhost:3118/callback#x", "http://localhost:3118/callback#", "http://localhost:3118/Callback", "http://localhost:3118/callback2",
    "http://localhost:3118/cb", "http://localhost:3118//callback", "http://localhost:3118/callback/..", "http://localhost:3118/%63allback", "http://localhost:3118/callback%2F", "http://localhost:3118/callback%00",
    "http://LOCALHOST:3118/callback", "http://Localhost:3118/callback", "HTTP://localhost:3118/callback", "https://localhost:3118/callback", "https://127.0.0.1:3118/callback",
    "http://localhost.evil.com:3118/callback", "http://localhost.evil.com/callback", "http://localhost@evil.com/callback", "http://localhost:3118@evil.com/callback", "http://user@localhost:3118/callback",
    "http://user:pw@localhost:3118/callback", "http://127.0.0.1.evil.com:3118/callback", "http://127.0.0.1.evil.com/callback", "http://127.0.0.2:3118/callback", "http://127.1:3118/callback", "http://127.0.0.01:3118/callback",
    "http://2130706433:3118/callback", "http://0x7f.0.0.1:3118/callback", "http://0.0.0.0:3118/callback", "http://[::1]:3118/callback", "http://[::ffff:127.0.0.1]:3118/callback", "http://[0:0:0:0:0:0:0:1]:3118/callback",
    "http://localhost.:3118/callback", "http://evil.localhost:3118/callback", "http://localhost:3118\\@evil.com/callback", "http://localhost:3118/callback\n", "http://localhost:3118/callback\r\n", "\nhttp://localhost:3118/callback",
    " http://localhost:3118/callback", "http://localhost:3118/callback ", "http://localhost:3118/callback\t", "http://localhost:31 18/callback", "http://local\thost:3118/callback", "http://localhost:3118/callback\u0000",
    "http://localhost\u0000.evil.com:3118/callback", "http://localhost:3118/callback\nLocation: https://evil.example/", "http://localhost:3118/callback\u00a0", "http://loc\u0430lhost:3118/callback", "http://localhost:\u0663118/callback",
    "//localhost:3118/callback", "localhost:3118/callback", "http:/localhost:3118/callback", "http:localhost:3118/callback", "ftp://localhost:3118/callback", "javascript://localhost:3118/callback",
    "http://localhost:3118/callback;x", "http://localhost:3118;x/callback", "http://localhost:+3118/callback", "http://localhost:3118.0/callback", "http://localhost:3e3/callback", "http://localhost:-3118/callback"
  ];
  for (const uri of badLoop) {
    const r = await get(w, authorizePath({ client_id: CODE_CLIENT_ID, redirect_uri: uri, state: MARK }));
    refusedLocations.push(r.headers.get("Location"));
    ok(isPage(r, APP_LINE) && r.text.indexOf(MARK) === -1 && r.text.indexOf("evil") === -1, "Claude Code's id with " + JSON.stringify(uri) + ": the local page, no redirect", { status: r.status, loc: r.headers.get("Location") });
    ok(w.W.mcpLoopbackOk(uri) === false && w.W.mcpPairOk(CODE_CLIENT_ID, uri) === false, "and the one pattern refuses " + JSON.stringify(uri));
  }
  // The same address once percent encoded again (a double encoded path): what arrives is not the exact text.
  for (const raw of ["redirect_uri=http%253A%252F%252Flocalhost%253A3118%252Fcallback", "redirect_uri=http%3A%2F%2Flocalhost%3A3118%2F%2563allback", "redirect_uri=http%3A%2F%2Flocalhost%3A3118%2Fcallback%252F..%252F"]) {
    const r = await get(w, authorizePath({ client_id: CODE_CLIENT_ID, redirect_uri: undefined }) + "&" + raw);
    refusedLocations.push(r.headers.get("Location"));
    ok(isPage(r, APP_LINE), "a double encoded address (" + raw + "): the local page, no redirect", r.status);
  }
  let r = await get(w, authorizePath(CODE_APP) + "&redirect_uri=" + encodeURIComponent(LOOPBACK_IP));
  refusedLocations.push(r.headers.get("Location"));
  ok(isPage(r, APP_LINE), "two loopback addresses in one request: the local page", r.status);
  ok(refusedLocations.length > 80 && refusedLocations.every((l) => l === null), "NO Location header was built for any of the " + refusedLocations.length + " refused pairs or addresses", refusedLocations.filter((l) => l !== null).slice(0, 3));
  ok(untouched(w), "none of these touched a Durable Object or the database");
  ok(["http://localhost:1024/callback", "http://127.0.0.1:65535/callback", LOOPBACK, LOOPBACK_IP].every((u) => w.W.mcpLoopbackOk(u) === true) && [undefined, null, 5, {}, [LOOPBACK], ""].every((u) => w.W.mcpLoopbackOk(u) === false), "the pattern accepts the two hosts on ports 1024 to 65535 and nothing that is not text");
  ok(w.W.mcpPairOk(CLIENT_ID, REDIRECT) && w.W.mcpPairOk(PASTED_CLIENT_ID, REDIRECT) && w.W.mcpPairOk(CODE_CLIENT_ID, LOOPBACK) && !w.W.mcpPairOk(CODE_CLIENT_ID, REDIRECT) && !w.W.mcpPairOk(CLIENT_ID, LOOPBACK) && !w.W.mcpPairOk(PASTED_CLIENT_ID, LOOPBACK) && !w.W.mcpPairOk(undefined, undefined), "mcpPairOk holds rule 1: the three good pairs and no mix");
}
{
  // An accepted loopback request that is wrong in another way goes back ONLY to the exact address it came with.
  const w = world();
  for (const [label, over, error] of [["missing PKCE", { code_challenge: undefined }, "invalid_request"], ["plain PKCE", { code_challenge_method: "plain" }, "invalid_request"], ["no PKCE method", { code_challenge_method: undefined }, "invalid_request"],
    ["a wrong resource", { resource: "https://other.example/mcp" }, "invalid_request"], ["a wrong scope", { scope: "write" }, "invalid_scope"]]) {
    for (const uri of [LOOPBACK, LOOPBACK_IP]) {
      const r = await get(w, authorizePath(Object.assign({ client_id: CODE_CLIENT_ID, redirect_uri: uri, state: "st/" + MARK }, over)));
      const loc = r.headers.get("Location") || "";
      const q = loc.indexOf(uri + "?") === 0 ? new URL(loc).searchParams : null;
      ok(r.status === 302 && q !== null && q.get("error") === error && q.get("iss") === ORIGIN && q.get("state") === "st/" + MARK && [...q.keys()].sort().join() === "error,iss,state" && r.cookies.length === 0 && blobOf(r) === null,
        "Claude Code, " + label + " (" + uri + "): refused with error=" + error + ", sent back to that exact address, no cookie and no request blob", { status: r.status, loc: loc });
    }
  }
  ok(untouched(w), "none of these touched a Durable Object or the database");
  // What may leave: a loopback redirect leaves only when the handler named that exact address for THIS answer.
  const safe = w.W.mcpSafeAnswer;
  for (const route of ["/oauth/authorize", "/oauth/complete"]) {
    for (const to of [LOOPBACK + "?code=x", LOOPBACK_IP + "?code=x&iss=y", "http://localhost:9999/callback?code=x", "http://localhost.evil.com:3118/callback?code=x", "http://localhost:3118/callback.evil.example/?x=1"]) {
      const a = safe(new Response(null, { status: 302, headers: { Location: to } }), route);
      ok(a.status === 429 && a.headers.get("Location") === null, route + ": a 302 to " + to + " that no handler named for this answer is discarded (the busy page)", a.status);
    }
  }
}

// ======================================================================
// 8. BUILD A. The whole way as Claude Code: the Allow page data, the saved address, the exchange, the log label.
// ======================================================================
function fullWorld() {
  const d = makeDb();
  PERMS_MIGRATIONS.forEach((f) => d.raw.exec(readFileSync(new URL("../" + f, import.meta.url), "utf8")));
  const w = world({ d: d });
  w.A = plantBusiness(d);
  w.B = plantBusiness(d, { biz: "biz_2", name: "Second Co", username: "owner2", email: "owner2@example.test" });
  w.partner = person(d, "biz_1", "partner-pat", "partner", "Pat Partner");
  w.partner2 = person(d, "biz_2", "partner-two", "partner", "Two Partner");
  const send = w.send;
  // The per minute and per day counts are not what is under test here.
  w.send = function (x) {
    for (const name of w.ns.names()) { if (name.indexOf("mcpb:") === 0) { w.ns.state(name).db.exec("CREATE TABLE IF NOT EXISTS mcp_counts (kind TEXT PRIMARY KEY, n INTEGER NOT NULL); DELETE FROM mcp_counts WHERE kind NOT LIKE 'mcp_gen%' AND kind NOT LIKE 'mcp_people%'"); } }
    w.W.MCP_REFUSED.clear();
    return send(x);
  };
  return w;
}
const PERMS_MIGRATIONS = ["migrations/2026-12-16_client_files.sql", "migrations/2026-12-26_claude_connector_assistants.sql"];
let phone = 0;
function person(d, biz, username, role, name) {
  const id = "person-" + username;
  const token = plantLogin(d, biz, username, role, name);
  d.raw.prepare("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status, accepted_at) VALUES (?, ?, ?, ?, ?, ?, 'active', '2026-12-01')").run(id, biz, role, name, "+1813555" + String(2000 + ++phone), username);
  return { id: id, username: username, token: token };
}
const form = (o) => Object.keys(o).filter((k) => o[k] !== undefined).map((k) => k + "=" + encodeURIComponent(o[k])).join("&");
const post = (w, fields) => w.send({ path: "/oauth/token", body: form(fields), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
const exchangeAs = (w, c, over) => post(w, Object.assign({ grant_type: "authorization_code", client_id: CODE_CLIENT_ID, redirect_uri: LOOPBACK, code: c.code, code_verifier: VERIFIER }, over || {}));
const refreshAs = (w, c, id) => post(w, { grant_type: "refresh_token", client_id: id, refresh_token: c.tokens.refresh_token });
const ping = (w, c) => w.send({ body: { jsonrpc: "2.0", id: 1, method: "ping" }, token: c.tokens.access_token });
const alive = async (w, list) => { const out = []; for (const c of list) { out.push((await ping(w, c)).status); } return out.join(); };
const api = (w, token, method, path, body) => w.send(Object.assign({ origin: API, method: method, path: path }, typeof token === "string" ? { token: token } : { session: token }, body === undefined ? {} : { body: body }));
const card = (w, token, biz) => api(w, token, "GET", "/api/clients/" + (biz || "biz_1") + "/claude");
const save = (w, token, body, id, biz) => api(w, token, "PUT", "/api/clients/" + (biz || "biz_1") + "/claude/controls" + (id ? "?connection=" + id : ""), body);
const disconnect = (w, token, id, biz) => api(w, token, "DELETE", "/api/clients/" + (biz || "biz_1") + "/claude/connection" + (id ? "?connection=" + id : ""));
const row = (w, id) => w.d.all("SELECT * FROM ai_connections WHERE id = ?", id)[0];
const userRow = (w, id) => w.d.all("SELECT * FROM ai_users WHERE id = ?", id)[0];
const isGrant = (r) => r.status === 400 && r.json && r.json.error === "invalid_grant";
const WARN_EN = "This will return to an app on your own computer. Press Allow only if you just started this from Claude Code on this computer.";
async function mustConnect(w, who, over) { const c = await connectApp(w, who, over); if (c.failed) { throw new Error("connect failed: " + c.failed + " " + (c.answer ? c.answer.text : "")); } return c; }
{
  const w = fullWorld();
  // The Allow page is told who the app says it is and the real return address.
  const flow = await startFlow(w, CODE_APP);
  const made = await api(w, w.A.token, "POST", "/api/claude/requests", { p: flow.p, g: flow.g });
  ok(made.status === 200 && made.json.app_name === "Claude Code" && made.json.return_host === LOOPBACK && made.json.loopback === true, "the Allow page data of a Claude Code request: the app name Claude Code, the real return address with its port, and loopback true", made.text);
  ok(JSON.stringify(Object.keys(made.json).sort()) === JSON.stringify(["app_name", "business_name", "id", "loopback", "requested_at", "return_host", "signed_in_name"]), "and no other key", Object.keys(made.json));
  const flowIp = await startFlow(w, { client_id: CODE_CLIENT_ID, redirect_uri: LOOPBACK_IP });
  const madeIp = await api(w, w.A.token, "POST", "/api/claude/requests", { p: flowIp.p, g: flowIp.g });
  ok(madeIp.status === 200 && madeIp.json.return_host === LOOPBACK_IP && madeIp.json.loopback === true, "a 127.0.0.1 request shows that address", madeIp.text);
  const flowWeb = await startFlow(w);
  const madeWeb = await api(w, w.A.token, "POST", "/api/claude/requests", { p: flowWeb.p, g: flowWeb.g });
  ok(madeWeb.status === 200 && madeWeb.json.app_name === "Claude (claude.ai)" && madeWeb.json.return_host === "claude.ai" && madeWeb.json.loopback === false, "a claude.ai request still says Claude (claude.ai) and claude.ai, loopback false", madeWeb.text);
  const saved = w.d.all("SELECT client_identity, redirect_uri FROM ai_auth_requests WHERE id = ?", flow.id)[0];
  ok(saved && saved.client_identity === CODE_CLIENT_ID && saved.redirect_uri === LOOPBACK, "the request row saves the exact id and the exact address with its port", saved);
  // Deny goes back to the exact loopback address.
  const denied = await api(w, w.A.token, "POST", "/api/claude/requests/" + flowIp.id + "/decision", { allow: false });
  const du = denied.json && typeof denied.json.redirect === "string" ? denied.json.redirect : "";
  ok(denied.status === 200 && du.indexOf(LOOPBACK_IP + "?") === 0 && new URL(du).searchParams.get("error") === "access_denied" && new URL(du).searchParams.get("iss") === ORIGIN, "Deny sends the browser back to the exact loopback address of that request", denied.text);
  // A blob whose pair is a mix is refused when the request is created (the blob is checked again from nothing).
  for (const [label, over] of [["Claude Code's id with the claude.ai address", { client_id: CODE_CLIENT_ID }], ["Claude's id with a loopback address", { redirect_uri: LOOPBACK }], ["the pasted id with a loopback address", { client_id: PASTED_CLIENT_ID, redirect_uri: LOOPBACK }],
    ["Claude Code's id with a look alike address", { client_id: CODE_CLIENT_ID, redirect_uri: "http://localhost.evil.com:3118/callback" }]]) {
    const bad = Object.assign({}, flowWeb.blob, { id: "b".repeat(43) }, over);
    const p = Buffer.from(JSON.stringify(bad)).toString("base64url");
    const g = await mod.mcpSignBlob(p, KEY);
    const r = await api(w, w.A.token, "POST", "/api/claude/requests", { p: p, g: g });
    ok(r.status === 400 && w.d.all("SELECT id FROM ai_auth_requests WHERE id = ?", bad.id).length === 0, "a signed blob that holds " + label + " makes no request row", r.text);
  }
}
{
  const w = fullWorld();
  const c = await connectToCode(w, w.A.token, CODE_APP);
  const loc = c.answer.headers.get("Location") || "";
  const q = loc.indexOf(LOOPBACK + "?") === 0 ? new URL(loc).searchParams : null;
  ok(c.answer.status === 302 && q !== null && typeof q.get("code") === "string" && q.get("iss") === ORIGIN && q.get("state") === "state-1" && [...q.keys()].sort().join() === "code,iss,state", "complete sends the code to the exact loopback address saved for that request", loc.slice(0, 60));
  const r0 = row(w, c.connectionId);
  ok(r0.client_identity === CODE_CLIENT_ID && r0.redirect_uri === LOOPBACK, "the connection row carries the same id and the same address", r0);
  // Rule 3: the identical string is required at the exchange.
  for (const [label, over] of [["another port", { redirect_uri: "http://localhost:3119/callback" }], ["the other loopback host on the same port", { redirect_uri: "http://127.0.0.1:3118/callback" }], ["another path", { redirect_uri: "http://localhost:3118/callback2" }],
    ["the claude.ai address", { redirect_uri: REDIRECT }], ["Claude's id", { client_id: CLIENT_ID }], ["the pasted id", { client_id: PASTED_CLIENT_ID }], ["Claude's id and the claude.ai address", { client_id: CLIENT_ID, redirect_uri: REDIRECT }],
    ["a trailing slash", { redirect_uri: LOOPBACK + "/" }], ["a query", { redirect_uri: LOOPBACK + "?x=1" }]]) {
    const r = await exchangeAs(w, c, over);
    ok(isGrant(r) && row(w, c.connectionId).exchanged_at === null && row(w, c.connectionId).revoked_at === null, "the exchange with " + label + " is refused: invalid_grant, nothing exchanged", r.text);
  }
  ok(isGrant(await exchangeAs(w, c, { code_verifier: "w".repeat(43) })), "a wrong verifier is refused for Claude Code too (PKCE S256 stays required)");
  const good = await exchangeAs(w, c);
  ok(good.status === 200 && typeof good.json.access_token === "string" && typeof good.json.refresh_token === "string", "the exchange with the identical address and Claude Code's id answers the tokens", good.text.slice(0, 80));
  const again = await exchangeAs(w, c);
  ok(isGrant(again) && row(w, c.connectionId).revoked_reason === "code_replay", "the same code a second time is refused and ends the connection (as for claude.ai)", again.text);
}
{
  // The log names the real app, and the MCP route treats a request with no Origin as before.
  const w = fullWorld();
  const web = await mustConnect(w, w.A.token);
  const code = await mustConnect(w, w.A.token, CODE_APP);
  for (const c of [web, code]) { await w.rpc("tools/call", { name: "list_estimates", arguments: {} }, c.tokens.access_token); }
  const logs = w.d.all("SELECT connection_id, oauth_client, result FROM ai_action_log WHERE client_id = 'biz_1' AND tool = 'list_estimates' ORDER BY seq");
  ok(logs.length === 2 && logs[0].connection_id === web.id && logs[0].oauth_client === "claude.ai" && logs[1].connection_id === code.id && logs[1].oauth_client === "claude-code", "the log row of a tool call names the real app: claude.ai for Claude, claude-code for Claude Code", logs);
  const body = { jsonrpc: "2.0", id: 1, method: "ping" };
  const none = await w.send({ body: body, token: code.tokens.access_token });
  ok(none.status === 200 && none.json && JSON.stringify(none.json.result) === "{}", "Claude Code sends no Origin: the call is answered exactly as today", none.status);
  for (const from of ["http://localhost:3118", "http://127.0.0.1:3118", "http://localhost", "null", "https://evil.example", "https://claude.ai.evil.example"]) {
    const r = await w.send({ body: body, token: code.tokens.access_token, headers: { Origin: from } });
    ok(r.status === 403, "an Origin of " + from + " is refused (403): only claude.ai and the connector itself may send one", r.status);
  }
  for (const from of ["https://claude.ai", ORIGIN]) {
    ok((await w.send({ body: body, token: code.tokens.access_token, headers: { Origin: from } })).status === 200, "an Origin of " + from + " is still accepted");
  }
}

// ======================================================================
// 9. BUILD A, part 2. A new connection ends only an older connection of the SAME person AND the SAME app.
// ======================================================================
{
  const w = fullWorld();
  const o1 = await mustConnect(w, w.A.token);
  const o2 = await mustConnect(w, w.A.token, CODE_APP);
  ok((await alive(w, [o1, o2])) === "200,200" && row(w, o1.id).revoked_at === null, "the owner connects Claude Code after Claude: both stay alive (the phone and the web are not signed out)", await alive(w, [o1, o2]));
  const p1 = await mustConnect(w, w.partner.token);
  const p2 = await mustConnect(w, w.partner.token, { client_id: CODE_CLIENT_ID, redirect_uri: LOOPBACK_IP });
  const b1 = await mustConnect(w, w.B.token);
  const b2 = await mustConnect(w, w.B.token, CODE_APP);
  ok((await alive(w, [o1, o2, p1, p2, b1, b2])) === "200,200,200,200,200,200", "two people of one business and another business, each with both apps: six live connections");
  const o3 = await mustConnect(w, w.A.token);
  ok((await ping(w, o1)).status === 401 && row(w, o1.id).revoked_reason === "replaced" && userRow(w, o1.id).status === "ended" && (await alive(w, [o2, o3, p1, p2, b1, b2])) === "200,200,200,200,200,200",
    "the owner connects Claude again: only the owner's older Claude connection ends", await alive(w, [o1, o2, o3, p1, p2, b1, b2]));
  const o4 = await mustConnect(w, w.A.token, { client_id: CODE_CLIENT_ID, redirect_uri: "http://127.0.0.1:50001/callback" });
  ok((await ping(w, o2)).status === 401 && row(w, o2.id).revoked_reason === "replaced" && (await alive(w, [o3, o4, p1, p2, b1, b2])) === "200,200,200,200,200,200",
    "the owner connects Claude Code again (another port, the other host): only the owner's older Claude Code connection ends", await alive(w, [o2, o3, o4, p1, p2, b1, b2]));
  const o5 = await mustConnect(w, w.A.google(), { client_id: PASTED_CLIENT_ID });
  ok((await ping(w, o3)).status === 401 && (await alive(w, [o4, o5, p1, p2, b1, b2])) === "200,200,200,200,200,200", "the pasted id is the same app as Claude's own id (and Google or password is the same owner): it replaces the Claude connection, never Claude Code's");
  const live = w.d.all("SELECT id FROM ai_connections WHERE client_id = 'biz_1' AND revoked_at IS NULL AND exchanged_at IS NOT NULL AND COALESCE(approver_role, 'client') = 'client'");
  ok(live.length === 2, "so one person has at most two live connections", live);
  // A refresh of one app never ends or renews the other app's connection.
  let r = await refreshAs(w, o4, CODE_CLIENT_ID);
  ok(r.status === 200 && (await ping(w, o5)).status === 200, "a refresh from Claude Code leaves the Claude connection as it was", r.status);
  o4.tokens = r.json;
  r = await refreshAs(w, o5, PASTED_CLIENT_ID);
  ok(r.status === 200 && (await ping(w, o4)).status === 200, "a refresh from Claude leaves the Claude Code connection as it was", r.status);
  o5.tokens = r.json;
  // The app of a connection is what was stored, never what the token request carries.
  for (const [label, c, id] of [["a Claude Code refresh token sent with Claude's id", o4, CLIENT_ID], ["a Claude Code refresh token sent with the pasted id", o4, PASTED_CLIENT_ID], ["a Claude refresh token sent with Claude Code's id", o5, CODE_CLIENT_ID],
    ["a Claude (pasted id) refresh token sent with Claude's own id", o5, CLIENT_ID]]) {
    const before = JSON.stringify([row(w, o4.id), row(w, o5.id)]);
    r = await refreshAs(w, c, id);
    ok(isGrant(r) && JSON.stringify([row(w, o4.id), row(w, o5.id)]) === before && (await alive(w, [o4, o5])) === "200,200", label + " is refused: invalid_grant, and neither connection changes", r.text);
  }
  r = await refreshAs(w, o4, CODE_CLIENT_ID);
  ok(r.status === 200, "and the right id still refreshes after those refusals (nothing was rotated or revoked)", r.text.slice(0, 60));
  // A connection that was approved but never exchanged is ended only by a new one of the same person and app.
  const pendWeb = await connectToCode(w, w.partner.token);
  const pendCode = await connectToCode(w, w.partner.token, { client_id: CODE_CLIENT_ID, redirect_uri: "http://localhost:4001/callback" });
  ok(row(w, pendWeb.connectionId).revoked_at === null && row(w, pendCode.connectionId).revoked_at === null, "a waiting Claude Code approval does not end a waiting Claude approval of the same person");
  const pendCode2 = await connectToCode(w, w.partner.token, { client_id: CODE_CLIENT_ID, redirect_uri: "http://localhost:4002/callback" });
  ok(row(w, pendCode.connectionId).revoked_reason === "replaced" && row(w, pendWeb.connectionId).revoked_at === null && row(w, pendCode2.connectionId).revoked_at === null, "a second waiting Claude Code approval ends the first one only");
  ok((await alive(w, [p1, p2, b1, b2])) === "200,200,200,200", "and none of it touched a live connection of that person or of another business");
}
{
  // The statements work the app out from the two STORED columns, inside the SQL.
  const S = (await import(new URL("../worker/mcp/data.mjs", import.meta.url).href)).MCP_STATEMENTS;
  for (const name of ["completeRevokeOthers", "completeEndOthers", "exchangeRevokeOthers", "exchangeEndOthers"]) {
    ok(/client_identity = \?/.test(S[name]) && /redirect_uri <> \?/.test(S[name]) && /approver_key/.test(S[name]), name + " compares the stored app (client_identity and redirect_uri) and the stored person inside the SQL");
  }
  const data = await import(new URL("../worker/mcp/data.mjs", import.meta.url).href);
  const w = world();
  ok(data.MCP_APP_MARKS && data.MCP_APP_MARKS.codeIdentity === w.W.MCP_CODE_CLIENT_ID && data.MCP_APP_MARKS.claudeBack === w.W.MCP_REDIRECT_URI && Object.isFrozen(data.MCP_APP_MARKS), "the two values the SQL binds are the Worker's own two constants");
}

// ======================================================================
// 10. BUILD A, part 2. The Claude card with two connections of one person, and the owner is told.
// ======================================================================
{
  const w = fullWorld();
  const o1 = await mustConnect(w, w.A.token);
  const o2 = await mustConnect(w, w.A.token, CODE_APP);
  const p1 = await mustConnect(w, w.partner.token);
  const p2 = await mustConnect(w, w.partner.token, { client_id: CODE_CLIENT_ID, redirect_uri: LOOPBACK_IP });
  const b1 = await mustConnect(w, w.B.token);
  let c = await card(w, w.A.token);
  const mine = c.json && Array.isArray(c.json.connections) ? c.json.connections : [];
  ok(c.status === 200 && mine.length === 2 && mine[0].id === o1.id && mine[0].app === "claude" && mine[1].id === o2.id && mine[1].app === "code", "the owner's card lists each of their own live connections with its app, Claude first", c.text.slice(0, 300));
  ok(mine.every((m) => JSON.stringify(Object.keys(m).sort()) === JSON.stringify(["app", "approver_name", "connected_at", "id", "last_used_at", "switches"]) && typeof m.connected_at === "string" && m.switches && m.switches.leads === false), "each one carries its id, its app, the day it was connected and its own switches", mine);
  ok(c.json.connected === true && c.json.connected_at === mine[0].connected_at && JSON.stringify(c.json.switches) === JSON.stringify(mine[0].switches), "the older single fields describe the Claude connection (an older page shows and changes the same one)");
  const others = c.json.others || [];
  ok(others.length === 2 && others.every((x) => x.name === "Pat Partner") && others.map((x) => x.app).sort().join() === "claude,code" && others.every((x) => x.id === p1.id || x.id === p2.id), "the partner's two connections are listed under other people, each with its app", others);
  // Each connection has its own switches.
  let r = await save(w, w.A.token, { leads: true }, o2.id);
  ok(r.status === 200 && userRow(w, o2.id).leads_on === 1 && userRow(w, o1.id).leads_on === 0, "the owner sets a switch of their Claude Code connection by its id: only that one changes", [r.status, r.text]);
  r = await save(w, w.A.token, { calendar: true });
  ok(r.status === 200 && userRow(w, o1.id).calendar_on === 1 && userRow(w, o2.id).calendar_on === 0, "a save with no id changes the Claude connection, never an unpredictable one", [r.status, userRow(w, o1.id).calendar_on, userRow(w, o2.id).calendar_on]);
  r = await save(w, w.partner.token, { projects: true }, p2.id);
  ok(r.status === 200 && userRow(w, p2.id).projects_on === 1 && userRow(w, p1.id).projects_on === 0, "a person who is not the owner addresses their own second connection by its id", [r.status, r.text]);
  r = await save(w, w.partner.token, { projects: true });
  ok(r.status === 200 && userRow(w, p1.id).projects_on === 1, "and with no id their Claude connection", [r.status, r.text]);
  const before = JSON.stringify(w.d.all("SELECT * FROM ai_users ORDER BY id"));
  for (const [label, token, id, biz] of [["the partner, the owner's Claude connection", w.partner.token, o1.id], ["the partner, the owner's Claude Code connection", w.partner.token, o2.id],
    ["the partner, a connection of another business", w.partner.token, b1.id], ["the owner, a connection of another business", w.A.token, b1.id], ["the other business's owner, a connection of this business through their own business", w.B.token, o2.id, "biz_2"],
    ["the other business's owner, through this business", w.B.token, o2.id, "biz_1"], ["the other business's partner", w.partner2.token, p2.id, "biz_2"]]) {
    r = await save(w, token, { estimates: true }, id, biz);
    ok(r.status === 403 && JSON.stringify(w.d.all("SELECT * FROM ai_users ORDER BY id")) === before, label + ": the switches cannot be set (403), no row changes", [r.status, r.text]);
    r = await disconnect(w, token, id, biz);
    ok(r.status === 403 && (await alive(w, [o1, o2, p1, p2, b1])) === "200,200,200,200,200", label + ": it cannot be disconnected (403), every connection stays", [r.status, r.text]);
  }
  c = await card(w, w.partner.token);
  ok(c.status === 200 && c.json.connections.length === 2 && c.json.connections.every((m) => m.id === p1.id || m.id === p2.id) && !c.json.others && JSON.stringify(c.json).indexOf(o1.id) === -1 && JSON.stringify(c.json).indexOf(o2.id) === -1, "a person's card shows only their own two connections", c.text.slice(0, 200));
  // Each block has its own Disconnect. Disconnect all still ends everything for that person.
  r = await disconnect(w, w.partner.token, p2.id);
  ok(r.status === 200 && (await alive(w, [o1, o2, p1, p2, b1])) === "200,200,200,401,200", "a person ends their own Claude Code connection by its id: only that one ends", await alive(w, [o1, o2, p1, p2, b1]));
  const p3 = await mustConnect(w, w.partner.token, { client_id: CODE_CLIENT_ID, redirect_uri: LOOPBACK_IP });
  r = await disconnect(w, w.partner.token);
  ok(r.status === 200 && (await alive(w, [o1, o2, p1, p3, b1])) === "200,200,401,401,200", "a person's Disconnect with no id ends both of theirs and nobody else's", await alive(w, [o1, o2, p1, p3, b1]));
  r = await disconnect(w, w.A.token, o2.id);
  ok(r.status === 200 && (await alive(w, [o1, o2, b1])) === "200,401,200", "the owner ends their own Claude Code connection by its id: Claude stays");
  // Disconnect all (mine=1): everything of the person who asks, the owner included, and nobody else's.
  const o3 = await mustConnect(w, w.A.token, CODE_APP);
  const p4 = await mustConnect(w, w.partner.token);
  for (const bad of ["?mine=0", "?mine=true", "?mine=", "?mine=1&mine=1", "?mine=1&connection=" + p4.id]) {
    r = await api(w, w.A.token, "DELETE", "/api/clients/biz_1/claude/connection" + bad);
    ok(r.status === 400 && (await alive(w, [o1, o3, p4, b1])) === "200,200,200,200", "Disconnect with " + bad + " is refused (400) and ends nothing", [r.status, r.text]);
  }
  r = await api(w, w.A.token, "DELETE", "/api/clients/biz_1/claude/connection?mine=1");
  ok(r.status === 200 && (await alive(w, [o1, o3, p4, b1])) === "401,401,200,200", "the owner's Disconnect all (mine=1) ends both of the owner's connections and nobody else's", await alive(w, [o1, o3, p4, b1]));
  r = await api(w, w.partner.token, "DELETE", "/api/clients/biz_1/claude/connection?mine=1");
  ok(r.status === 200 && (await alive(w, [p4, b1])) === "401,200", "a person's Disconnect all ends theirs");
  const o6 = await mustConnect(w, w.A.token), p5 = await mustConnect(w, w.partner.token);
  r = await disconnect(w, w.A.token);
  ok(r.status === 200 && (await alive(w, [o6, p5, b1])) === "401,401,200", "the owner's Disconnect with no id still ends every connection of the business (as before), and never another business's");
}
{
  // The owner is told when a new app connects (the older one now stays alive). A fake sender: the push leaves through fetch.
  const w = fullWorld();
  const key = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" });
  Object.assign(w.env, { APNS_KEY_P8: key, APNS_KEY_ID: "TESTKEYID1", APNS_TEAM_ID: "TESTTEAM01", APNS_BUNDLE_ID: "test.bundle" });
  w.d.raw.prepare("INSERT INTO apns_device_tokens (token, user_email) VALUES ('tok-owner-1', 'login:owner1')").run();
  w.d.raw.prepare("INSERT INTO apns_device_tokens (token, user_email) VALUES ('tok-owner-2', 'login:owner2')").run();
  w.d.raw.prepare("INSERT INTO apns_device_tokens (token, user_email) VALUES ('tok-partner-1', 'login:partner-pat')").run();
  plantLogin(w.d, "biz_1", "staff-sam", "staff", null);
  w.d.raw.prepare("INSERT INTO apns_device_tokens (token, user_email) VALUES ('tok-staff-1', 'login:staff-sam')").run();
  const sent = [];
  let failing = false;
  w.fetch = async function (url, init) {
    if (failing) { throw new Error("push host down"); }
    sent.push({ url: String(url), body: init && typeof init.body === "string" ? JSON.parse(init.body) : null });
    return new Response("", { status: 200 });
  };
  const words = (who, app) => "A new app was connected to Claude for " + who + ": " + app + ". If this was not you, open Apex, Settings, Claude and press Disconnect.";
  const o1 = await mustConnect(w, w.A.token);
  ok(sent.length === 1 && sent[0].url.indexOf("/3/device/tok-owner-1") !== -1 && sent[0].body.aps.alert.body === words("the owner", "Claude"), "a new Claude connection: ONE push to the owner's device with the fixed words, naming the person and the app", sent);
  const o2 = await mustConnect(w, w.A.token, CODE_APP);
  ok(sent.length === 2 && sent[1].url.indexOf("/3/device/tok-owner-1") !== -1 && sent[1].body.aps.alert.body === words("the owner", "Claude Code"), "a new Claude Code connection: one push that names Claude Code", sent.slice(1));
  await mustConnect(w, w.partner.token, CODE_APP);
  ok(sent.length === 3 && sent[2].url.indexOf("/3/device/tok-owner-1") !== -1 && sent[2].body.aps.alert.body === words("partner-pat", "Claude Code"), "another person's new connection: the owner is told, with that person's sign in name", sent.slice(2));
  ok(sent.every((s) => s.url.indexOf("tok-owner-2") === -1), "the owner of another business is never told");
  ok(sent.every((s) => JSON.stringify(s.body).indexOf("localhost") === -1 && JSON.stringify(s.body).indexOf("apxai_") === -1 && JSON.stringify(s.body).indexOf("3118") === -1), "the push holds no address, no port and no token");
  ok(sent.every((s) => s.url.indexOf("tok-partner-1") === -1 && s.url.indexOf("tok-staff-1") === -1), "F4: a partner's and a staff login's own device (a login with a role other than owner and no seller name) is never told (the notice goes to the owner's row and the owner's own logins only)", sent.map((s) => s.url.slice(-14)));
  const before = sent.length;
  const o1again = await mustConnect(w, w.A.token);
  ok(sent.length === before && (await ping(w, o1again)).status === 200 && (await ping(w, o1)).status === 401, "F4: a plain reconnect of the same app (it ends the older connection of that app) sends no new push", sent.length - before);
  const o2b = await mustConnect(w, w.A.token, CODE_APP);
  ok(sent.length === before && (await ping(w, o2b)).status === 200, "F4: a plain reconnect of Claude Code sends no new push either", sent.length - before);
  const n = sent.length;
  const cFail = await connectToCode(w, w.A.token);
  await exchangeAs(w, cFail, { client_id: CLIENT_ID, redirect_uri: REDIRECT, code_verifier: "w".repeat(43) });
  ok(sent.length === n, "a refused exchange sends no push");
  failing = true;
  const o3 = await connectApp(w, w.A.token);
  ok(!o3.failed && (await ping(w, o3)).status === 200, "a push that fails never fails the sign in", o3.failed);
  failing = false;
  void o1; void o2;
}

// ---- every answer above
const oauth = seen.filter((r) => r.path.indexOf("/oauth/") === 0);
ok(oauth.length > 100 && oauth.every((r) => r.headers.get("Referrer-Policy") === "no-referrer" && r.headers.get("X-Content-Type-Options") === "nosniff"), "every one of the " + oauth.length + " /oauth answers carries Referrer-Policy: no-referrer and X-Content-Type-Options: nosniff",
  oauth.filter((r) => r.headers.get("Referrer-Policy") !== "no-referrer").slice(0, 3).map((r) => r.path + " " + r.status));
ok(seen.every((r) => r.status >= 200 && r.status < 500 && !r.thrown), "none of the " + seen.length + " answers is 5xx and no throw escaped", seen.filter((r) => !(r.status < 500)).map((r) => r.path + " " + r.status).slice(0, 5));
ok(seen.every((r) => [200, 302, 400, 401, 403, 404, 405, 413, 429].indexOf(r.status) !== -1), "every status is one of 200, 302, 400, 401, 403, 404, 405, 413, 429", [...new Set(seen.map((r) => r.status))]);
ok(seen.filter((r) => r.path.indexOf("/oauth/token") === 0 || r.path === "/mcp").every((r) => r.status !== 302 && r.cookies.length === 0), "/mcp and /oauth/token never sent a 302 or a Set-Cookie");
ok(seen.every((r) => r.text.indexOf(KEY) === -1 && r.text.indexOf("planted") === -1), "no answer holds the key or an error message");

T.done();
