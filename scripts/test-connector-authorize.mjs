// T7. Apex connector for Claude: GET /oauth/authorize, the two metadata
// routes, the local error pages and what may leave a connector route.
// Requests go through the real router (handleFetch) with fake bindings that
// record every Durable Object call and every statement.
// No network, no production data, no real key, no real host.
//
//   node scripts/test-connector-authorize.mjs
import { ORIGIN, KEY, mod, clock, makeWorld, makeDb, makeNamespace, authorizePath, startFlow, sha256, CLIENT_ID, REDIRECT, COOKIE, CHALLENGE_OF, VERIFIER, connectorBlock, stripComments, makeChecker } from "./fixtures/connector-world.mjs";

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
  ok(/MUST be confirmed by the coordinator before the flag turns on/.test(block), "the client id constant carries the comment that it must be confirmed");
  ok(!/registration_endpoint|\/register\b|localhost|claude\.com/.test(stripComments(block)), "the block has no client registration, no localhost and no claude.com address");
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
