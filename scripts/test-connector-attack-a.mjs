// Apex connector for Claude, Build A (2026-12-29): THE ATTACK TESTS of the security step.
// Written after parts 1 to 8 passed, to break them: the loopback sign in of Claude Code, the same person and
// same app rule, the count of requests per person, the plain flag, and the wall between two businesses.
// The real router, the real counter class, the app's schema in a database in memory. Every person, phone,
// address and key is made up. No network: every outside call lands in a fake that records it.
//
//   node scripts/test-connector-attack-a.mjs
import { readFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { ORIGIN, KEY, API, mod, clock, today, makeWorld, makeDb, authorizePath, startFlow, approve, connectToCode, connectApp, plantBusiness, plantLogin, CLIENT_ID, REDIRECT, CODE_CLIENT_ID, PASTED_CLIENT_ID, LOOPBACK, LOOPBACK_IP, CODE_APP, COOKIE, VERIFIER, makeChecker } from "./fixtures/connector-world.mjs";
import { lead } from "./fixtures/connector-records.mjs";

const T = makeChecker();
const ok = T.ok;
const PERMS = ["migrations/2026-12-16_client_files.sql", "migrations/2026-12-26_claude_connector_assistants.sql"];
const everyAnswer = [];
let phone = 0;
function person(d, biz, username, role, name) {
  const token = plantLogin(d, biz, username, role, name);
  d.raw.prepare("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status, accepted_at) VALUES (?, ?, ?, ?, ?, ?, 'active', '2026-12-01')").run("person-" + username, biz, role, name, "+1813555" + String(3000 + ++phone), username);
  return { id: "person-" + username, username: username, token: token };
}
function world() {
  const d = makeDb();
  PERMS.forEach((f) => d.raw.exec(readFileSync(new URL("../" + f, import.meta.url), "utf8")));
  const w = makeWorld({ d: d });
  w.A = plantBusiness(d);
  w.B = plantBusiness(d, { biz: "biz_2", name: "Second Co", username: "owner2", email: "owner2@example.test" });
  w.pat = person(d, "biz_1", "partner-pat", "partner", "Pat Partner");
  w.quinn = person(d, "biz_1", "partner-quinn", "partner", "Quinn Partner");
  w.two = person(d, "biz_2", "partner-two", "partner", "Two Partner");
  w.keepCounts = false;
  const send = w.send;
  w.send = async function (x) {
    if (!w.keepCounts) {
      for (const name of w.ns.names()) { if (name.indexOf("mcpb:") === 0) { w.ns.state(name).db.exec("CREATE TABLE IF NOT EXISTS mcp_counts (kind TEXT PRIMARY KEY, n INTEGER NOT NULL); DELETE FROM mcp_counts WHERE kind NOT LIKE 'mcp_gen%' AND kind NOT LIKE 'mcp_people%'"); } }
      w.W.MCP_REFUSED.clear();
    }
    const r = await send(x);
    everyAnswer.push({ path: (x && x.path) || "/mcp", status: r.status, location: r.headers.get("Location"), text: r.text });
    return r;
  };
  return w;
}
const form = (o) => Object.keys(o).filter((k) => o[k] !== undefined).map((k) => k + "=" + encodeURIComponent(o[k])).join("&");
const post = (w, fields) => w.send({ path: "/oauth/token", body: form(fields), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
const exchange = (w, c, over) => post(w, Object.assign({ grant_type: "authorization_code", client_id: CODE_CLIENT_ID, redirect_uri: LOOPBACK, code: c.code, code_verifier: VERIFIER }, over || {}));
const refresh = (w, c, id) => post(w, { grant_type: "refresh_token", client_id: id, refresh_token: c.tokens.refresh_token });
const ping = (w, c) => w.send({ body: { jsonrpc: "2.0", id: 1, method: "ping" }, token: c.tokens.access_token });
const alive = async (w, list) => { const out = []; for (const c of list) { out.push((await ping(w, c)).status); } return out.join(); };
const api = (w, who, method, path, body) => w.send(Object.assign({ origin: API, method: method, path: path }, who === null ? {} : (typeof who === "string" ? { token: who } : { session: who }), body === undefined ? {} : { body: body }));
const row = (w, id) => w.d.all("SELECT * FROM ai_connections WHERE id = ?", id)[0];
const isGrant = (r) => r.status === 400 && r.json && r.json.error === "invalid_grant";
const isAppPage = (r) => r.status === 400 && r.text.indexOf("This app cannot connect to Apex.") !== -1 && r.headers.get("Location") === null;
async function must(w, who, over) { const c = await connectApp(w, who, over); if (c.failed) { throw new Error("connect failed: " + c.failed); } return c; }
const snapshot = (w, biz) => JSON.stringify([w.d.all("SELECT * FROM ai_connections WHERE client_id = ? ORDER BY id", biz), w.d.all("SELECT * FROM ai_users WHERE client_id = ? ORDER BY id", biz), w.d.all("SELECT * FROM ai_auth_requests WHERE client_id = ? ORDER BY id", biz),
  w.d.all("SELECT * FROM ai_estimate_drafts WHERE client_id = ? ORDER BY id", biz), w.d.all("SELECT * FROM gm_leads WHERE client_id = ? ORDER BY id", biz)]);
const LOOK_ALIKES = ["http://localhost.evil.com:3118/callback", "http://localhost@evil.com/callback", "http://localhost:3118@evil.com/callback", "http://127.0.0.1.evil.com:3118/callback", "http://127.0.0.2:3118/callback", "http://0.0.0.0:3118/callback",
  "https://localhost:3118/callback", "http://[::1]:3118/callback", "http://localhost:3118/callback/", "http://localhost:3118/callback?x=1", "http://localhost:3118/callback#x", "http://LOCALHOST:3118/callback", "http://localhost:80/callback",
  "http://localhost/callback", "http://localhost:3118/callback\t", "http://localhost:3118/callback ", "http://localhost:3118/callback\n", "http://localhost:3118/callback\u0000", "http://localhost:3118/%63allback", "http://localhost:3118/callback%2F..",
  "http://evil.example/callback", "http://localhost:3118/callback\r\nLocation: https://evil.example/"];

// ======================================================================
// 1. Look alike loopback addresses, at every step that could ever hold one.
// ======================================================================
{
  const w = world();
  for (const uri of LOOK_ALIKES) {
    let r = await w.send({ method: "GET", path: authorizePath({ client_id: CODE_CLIENT_ID, redirect_uri: uri }) });
    ok(isAppPage(r) && r.cookies.length === 0, "authorize, Claude Code's id with " + JSON.stringify(uri) + ": the local page, no redirect, no cookie", r.status);
    // A signed blob cannot be made by an attacker (it needs the key). Even one signed with the real key is refused when it holds such an address.
    const good = (await startFlow(w, CODE_APP)).blob;
    const p = Buffer.from(JSON.stringify(Object.assign({}, good, { id: "c".repeat(43), redirect_uri: uri }))).toString("base64url");
    r = await api(w, w.A.token, "POST", "/api/claude/requests", { p: p, g: await mod.mcpSignBlob(p, KEY) });
    ok(r.status === 400 && w.d.all("SELECT id FROM ai_auth_requests WHERE redirect_uri = ?", uri).length === 0, "a blob signed with the real key that holds " + JSON.stringify(uri) + " makes no request", r.status);
  }
  // A blob signed with another key, holding a GOOD loopback address: refused (the address is not what protects the blob).
  const real = await startFlow(w, CODE_APP);
  const forged = await api(w, w.A.token, "POST", "/api/claude/requests", { p: real.p, g: await mod.mcpSignBlob(real.p, "another-key-another-key-another-key-0123") });
  ok(forged.status === 400, "a request blob signed with another key is refused", forged.status);
  // An address planted straight into the database (as if a statement had gone wrong) never becomes a redirect.
  for (const uri of ["http://localhost.evil.com:3118/callback", "http://evil.example/callback", "https://evil.example/cb", "http://localhost:3118/callback/", ""]) {
    for (const how of ["deny", "allow"]) {
      const flow = await startFlow(w, CODE_APP);
      await api(w, w.A.token, "POST", "/api/claude/requests", { p: flow.p, g: flow.g });
      w.d.raw.prepare("UPDATE ai_auth_requests SET redirect_uri = ? WHERE id = ?").run(uri, flow.id);
      const r = await api(w, w.A.token, "POST", "/api/claude/requests/" + flow.id + "/decision", { allow: how === "allow" });
      ok(r.status === 400 && JSON.stringify(r.json).indexOf("evil") === -1 && !(r.json && (r.json.redirect || r.json.complete)), "a request row whose stored address became " + JSON.stringify(uri) + ": " + how + " answers no address and no ticket", r.text);
    }
    // At complete: the owner allowed a good request, then the stored address changes before the browser comes back.
    const flow = await startFlow(w, CODE_APP);
    const a = await approve(w, flow, w.A.token);
    w.d.raw.prepare("UPDATE ai_auth_requests SET redirect_uri = ? WHERE id = ?").run(uri, flow.id);
    const r = await w.send({ method: "GET", path: a.complete, cookie: flow.cookie });
    ok(isAppPage(r) && w.d.all("SELECT id FROM ai_connections WHERE id = ?", flow.id).length === 0, "complete with the stored address " + JSON.stringify(uri) + ": the local page, no redirect, and NO connection row is made", [r.status, r.headers.get("Location")]);
    // At the exchange: the connection row itself holds the bad address.
    const c = await connectToCode(w, w.A.token, CODE_APP);
    w.d.raw.prepare("UPDATE ai_connections SET redirect_uri = ? WHERE id = ?").run(uri, c.connectionId);
    for (const sent of [LOOPBACK, uri]) {
      const x = await exchange(w, c, { redirect_uri: sent || undefined });
      ok((isGrant(x) || (x.status === 400 && x.json.error === "invalid_request")) && row(w, c.connectionId).exchanged_at === null, "the exchange of a connection whose stored address is " + JSON.stringify(uri) + ", sent with " + JSON.stringify(sent) + ": refused, no token", x.text);
    }
  }
}

// ======================================================================
// 2. The id and the address are never mixed: at authorize, the decision, complete and the exchange, both ways.
// ======================================================================
{
  const w = world();
  const MIXES = [["Claude Code's id with the claude.ai address", CODE_CLIENT_ID, REDIRECT], ["Claude's id with a loopback address", CLIENT_ID, LOOPBACK], ["the pasted id with a loopback address", PASTED_CLIENT_ID, LOOPBACK_IP]];
  for (const [label, id, uri] of MIXES) {
    ok(isAppPage(await w.send({ method: "GET", path: authorizePath({ client_id: id, redirect_uri: uri }) })), "authorize with " + label + ": the local page");
    const startAs = uri === REDIRECT ? {} : CODE_APP;
    // decision
    for (const allow of [true, false]) {
      const flow = await startFlow(w, startAs);
      await api(w, w.A.token, "POST", "/api/claude/requests", { p: flow.p, g: flow.g });
      w.d.raw.prepare("UPDATE ai_auth_requests SET client_identity = ?, redirect_uri = ? WHERE id = ?").run(id, uri, flow.id);
      const r = await api(w, w.A.token, "POST", "/api/claude/requests/" + flow.id + "/decision", { allow: allow });
      ok(r.status === 400 && !(r.json && (r.json.redirect || r.json.complete)), "the decision (" + (allow ? "allow" : "deny") + ") of a request that holds " + label + ": refused, no ticket and no address", r.text);
    }
    // complete
    const flow = await startFlow(w, startAs);
    const a = await approve(w, flow, w.A.token);
    w.d.raw.prepare("UPDATE ai_auth_requests SET client_identity = ?, redirect_uri = ? WHERE id = ?").run(id, uri, flow.id);
    const r = await w.send({ method: "GET", path: a.complete, cookie: flow.cookie });
    ok(isAppPage(r) && w.d.all("SELECT id FROM ai_connections WHERE id = ?", flow.id).length === 0, "complete of a request that holds " + label + ": the local page and no connection", r.status);
    // exchange: what the request carries, and what the row holds
    const c = await connectToCode(w, w.A.token, startAs);
    let x = await exchange(w, c, { client_id: id, redirect_uri: uri });
    ok(isGrant(x) && row(w, c.connectionId).exchanged_at === null, "the exchange sent with " + label + ": invalid_grant", x.text);
    w.d.raw.prepare("UPDATE ai_connections SET client_identity = ?, redirect_uri = ? WHERE id = ?").run(id, uri, c.connectionId);
    for (const [sid, suri] of [[id, uri], [CODE_CLIENT_ID, LOOPBACK], [CLIENT_ID, REDIRECT]]) {
      x = await exchange(w, c, { client_id: sid, redirect_uri: suri });
      ok(isGrant(x) && row(w, c.connectionId).exchanged_at === null, "the exchange of a connection row that holds " + label + " (sent as " + sid.slice(-22) + " and " + suri.slice(0, 22) + "): invalid_grant", x.text);
    }
  }
  // A row with NO stored id counts as Claude: it can never be exchanged as Claude Code.
  const c = await connectToCode(w, w.A.token, CODE_APP);
  w.d.raw.prepare("UPDATE ai_connections SET client_identity = NULL WHERE id = ?").run(c.connectionId);
  ok(isGrant(await exchange(w, c)), "a loopback connection whose stored id is missing is not exchanged (nothing stored never means Claude Code)");
}

// ======================================================================
// 3. The port and the path between the start and the exchange; a code used twice; PKCE; odd bytes in the form.
// ======================================================================
{
  const w = world();
  const c = await connectToCode(w, w.A.token, CODE_APP);
  for (const uri of ["http://localhost:3119/callback", "http://localhost:31180/callback", "http://127.0.0.1:3118/callback", "http://localhost:3118/callback/", "http://localhost:3118/cb", "http://localhost:3118/callback%00", LOOPBACK + " ", LOOPBACK + "\n", LOOPBACK + "\u0000", "\t" + LOOPBACK]) {
    const r = await exchange(w, c, { redirect_uri: uri });
    ok(isGrant(r) && row(w, c.connectionId).exchanged_at === null && row(w, c.connectionId).revoked_at === null, "exchange with the address " + JSON.stringify(uri) + " (started with " + LOOPBACK + "): invalid_grant, and the real code is not burned", r.text);
  }
  // Double encoded in the form body, and the address sent twice.
  for (const raw of ["redirect_uri=http%253A%252F%252Flocalhost%253A3118%252Fcallback", "redirect_uri=" + encodeURIComponent(LOOPBACK) + "&redirect_uri=" + encodeURIComponent(LOOPBACK), "redirect_uri=" + encodeURIComponent(LOOPBACK) + "&redirect_uri=" + encodeURIComponent("http://evil.example/")]) {
    const r = await w.send({ path: "/oauth/token", body: "grant_type=authorization_code&client_id=" + encodeURIComponent(CODE_CLIENT_ID) + "&code=" + encodeURIComponent(c.code) + "&code_verifier=" + VERIFIER + "&" + raw, headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    ok(r.status === 400 && row(w, c.connectionId).exchanged_at === null, "exchange with " + raw.slice(0, 60) + ": refused", r.text);
  }
  for (const v of ["x".repeat(43), "", VERIFIER + "x"]) { ok((await exchange(w, c, { code_verifier: v || undefined })).status === 400 && row(w, c.connectionId).exchanged_at === null, "exchange with the verifier " + JSON.stringify(v.slice(0, 8)) + ": refused"); }
  const first = await exchange(w, c);
  const second = await exchange(w, c);
  ok(first.status === 200 && isGrant(second) && row(w, c.connectionId).revoked_reason === "code_replay", "a code used twice: the second use is refused and ends that connection", [first.status, second.text]);
  ok((await w.send({ body: { jsonrpc: "2.0", id: 1, method: "ping" }, token: first.json.access_token })).status === 401, "and the tokens of the first use stop working");
  // A loopback request with no challenge or with the plain method never gets a request blob.
  for (const over of [{ code_challenge: undefined }, { code_challenge_method: "plain" }, { code_challenge_method: undefined }, { code_challenge: VERIFIER, code_challenge_method: "plain" }]) {
    const r = await w.send({ method: "GET", path: authorizePath(Object.assign({}, CODE_APP, over)) });
    const loc = r.headers.get("Location") || "";
    ok(r.status === 302 && loc.indexOf(LOOPBACK + "?error=invalid_request&") === 0 && loc.indexOf("#p=") === -1 && r.cookies.length === 0, "a loopback request with " + JSON.stringify(over) + " is refused (error=invalid_request to its own address): no blob, no cookie", loc.slice(0, 70));
  }
  // The cookie of another browser: a local program that only knows the complete link gets nothing.
  const flow = await startFlow(w, CODE_APP);
  const a = await approve(w, flow, w.A.token);
  for (const cookie of [undefined, COOKIE + "=" + "z".repeat(43)]) {
    const r = await w.send({ method: "GET", path: a.complete, cookie: cookie });
    ok(r.status === 400 && r.headers.get("Location") === null && w.d.all("SELECT id FROM ai_connections WHERE id = ?", flow.id).length === 0, "the complete link of a loopback request opened " + (cookie ? "with another browser's cookie" : "with no cookie") + ": no code, no redirect, no connection", r.status);
  }
}

// ======================================================================
// 4. The Origin of a call, and the Allow page.
// ======================================================================
{
  const w = world();
  const code = await must(w, w.A.token, CODE_APP);
  const body = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  ok((await w.send({ body: body, token: code.tokens.access_token })).status === 200, "a call with no Origin (Claude Code) is answered");
  for (const from of ["https://evil.example", "http://localhost:3118", "http://127.0.0.1:3118", "https://claude.ai.evil.example", "https://claude.ai:444", "http://claude.ai", "null", "", "file://"]) {
    const r = await w.send({ body: body, token: code.tokens.access_token, headers: { Origin: from } });
    ok(r.status === 403 && r.text === "", "a call with the Origin " + JSON.stringify(from) + " is refused (403, no body)", r.status);
  }
  // The Allow page: the address and the warning.
  const flow = await startFlow(w, { client_id: CODE_CLIENT_ID, redirect_uri: "http://127.0.0.1:40123/callback" });
  const made = await api(w, w.A.token, "POST", "/api/claude/requests", { p: flow.p, g: flow.g });
  ok(made.status === 200 && made.json.return_host === "http://127.0.0.1:40123/callback" && made.json.app_name === "Claude Code" && made.json.loopback === true, "the Allow page is given the loopback address with its port, the name Claude Code and loopback true", made.text);
  const page = readFileSync(new URL("../claude-approve.html", import.meta.url), "utf8");
  ok(page.indexOf("This will return to an app on your own computer. Press Allow only if you just started this from Claude Code on this computer.") !== -1 && /if \(local\) \{ card\.appendChild\(both\("p", "ca-note", WORDS\.loopback\)\); \}/.test(page) && /var local = isLoopback\(blob\.redirect\);/.test(page) &&
    /card\.appendChild\(el\("div", "ca-host", local \? blob\.redirect : \(request\.return_host \|\| ""\)\)\);/.test(page), "the page shows the warning and the request's own address whenever the request returns to this computer (it does not wait for the server to say so)");
  ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(page), "and it puts every value on the page as text");
}

// ======================================================================
// 5. THE WALL: the same person and same app rule never reaches another person or another business.
// ======================================================================
{
  const w = world();
  const sent = [];
  Object.assign(w.env, { APNS_KEY_P8: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }), APNS_KEY_ID: "TESTKEYID1", APNS_TEAM_ID: "TESTTEAM01", APNS_BUNDLE_ID: "test.bundle" });
  w.d.raw.prepare("INSERT INTO apns_device_tokens (token, user_email) VALUES ('dev-a', 'login:owner1'), ('dev-b', 'login:owner2')").run();
  w.fetch = async function (url, init) { sent.push({ url: String(url), body: init && typeof init.body === "string" ? init.body : "" }); return new Response("", { status: 200 }); };
  const a1 = await must(w, w.A.token), a2 = await must(w, w.A.token, CODE_APP), p1 = await must(w, w.pat.token), p2 = await must(w, w.pat.token, CODE_APP), q1 = await must(w, w.quinn.token, CODE_APP);
  const pushesA = sent.length;
  const beforeA = snapshot(w, "biz_1");
  const countsA = JSON.stringify(w.ns.rows("mcpb:biz_1").filter((x) => /^mcp_(gen|people)/.test(x.kind)));
  // Business B does everything it can: both apps, twice, both people, the same ports as A.
  const b1 = await must(w, w.B.token), b2 = await must(w, w.B.token, CODE_APP), b3 = await must(w, w.B.token), b4 = await must(w, w.B.token, CODE_APP), t1 = await must(w, w.two.token, CODE_APP), t2 = await must(w, w.two.token, CODE_APP);
  ok(snapshot(w, "biz_1") === beforeA, "after six connections of business B (both apps, the same addresses, both people), every connector row of business A is byte for byte unchanged");
  ok((await alive(w, [a1, a2, p1, p2, q1])) === "200,200,200,200,200", "and all five connections of A still work");
  ok(JSON.stringify(w.ns.rows("mcpb:biz_1").filter((x) => /^mcp_(gen|people)/.test(x.kind))) === countsA, "the generations in A's counter object did not move");
  ok((await alive(w, [b1, b2, b3, b4, t1, t2])) === "401,401,200,200,401,200", "inside B: only the same person's older connection of the same app ended");
  ok(sent.length > pushesA && sent.slice(pushesA).every((s) => s.url.indexOf("dev-b") !== -1) && sent.slice(0, pushesA).every((s) => s.url.indexOf("dev-a") !== -1), "the owner's push of each new connection went to that business's own owner only", sent.map((s) => s.url.slice(-6)));
  ok(sent.slice(0, pushesA).length === 5 && JSON.parse(sent[1].body).aps.alert.body === "A new app was connected to Claude for the owner: Claude Code. If this was not you, open Apex, Settings, Claude and press Disconnect." &&
    JSON.parse(sent[4].body).aps.alert.body === "A new app was connected to Claude for partner-quinn: Claude Code. If this was not you, open Apex, Settings, Claude and press Disconnect.", "one push for each new connection, and it names the person and the app", sent.slice(0, 5).map((s) => s.body.slice(0, 120)));
  // Inside A: one person against another.
  const p3 = await must(w, w.pat.token, { client_id: CODE_CLIENT_ID, redirect_uri: "http://127.0.0.1:3118/callback" });
  ok((await alive(w, [a1, a2, p1, p2, p3, q1])) === "200,200,200,401,200,200", "a partner connecting Claude Code again ends only that partner's older Claude Code connection: not the owner's, not the other partner's on the same address");
  // Reading, changing, ending by id.
  const allIds = { "the owner's Claude": a1.id, "the owner's Claude Code": a2.id, "the other partner's": q1.id, "another business's": b3.id };
  const users = () => JSON.stringify(w.d.all("SELECT * FROM ai_users ORDER BY id"));
  for (const [label, id] of Object.entries(allIds)) {
    const before = users();
    let r = await api(w, w.pat.token, "PUT", "/api/clients/biz_1/claude/controls?connection=" + id, { leads: true, leads_draft: true });
    ok(r.status === 403 && users() === before, "a partner cannot change the switches of " + label + " connection by passing its id", r.status);
    r = await api(w, w.pat.token, "DELETE", "/api/clients/biz_1/claude/connection?connection=" + id);
    ok(r.status === 403, "a partner cannot end " + label + " connection by passing its id (403)", r.status);
  }
  ok((await alive(w, [a1, a2, q1, b3])) === "200,200,200,200", "none of those four connections ended", await alive(w, [a1, a2, q1, b3]));
  const cardPat = await api(w, w.pat.token, "GET", "/api/clients/biz_1/claude");
  ok(cardPat.status === 200 && [a1.id, a2.id, q1.id, b3.id, b4.id].every((id) => cardPat.text.indexOf(id) === -1), "a partner's card holds no id of the owner's, the other partner's or another business's connections");
  for (const [label, who, path] of [["B's owner, A's card", w.B.token, "/api/clients/biz_1/claude"], ["B's partner, A's card", w.two.token, "/api/clients/biz_1/claude"], ["nobody, A's card", null, "/api/clients/biz_1/claude"]]) {
    const r = await api(w, who, "GET", path);
    ok((r.status === 403 || r.status === 401) && r.text.indexOf(a1.id) === -1, label + ": refused (" + r.status + ")");
  }
  const cardB = await api(w, w.B.token, "GET", "/api/clients/biz_2/claude");
  ok(cardB.status === 200 && [a1.id, a2.id, p1.id, p3.id, q1.id].every((id) => cardB.text.indexOf(id) === -1) && cardB.json.connections.length === 2, "B's owner sees B's own two connections and no id of A");
  for (const id of [a1.id, a2.id, p1.id]) {
    const before = users();
    let r = await api(w, w.B.token, "PUT", "/api/clients/biz_2/claude/controls?connection=" + id, { leads: true });
    ok(r.status === 403 && users() === before, "B's owner cannot change an A connection through B's own address (403)");
    r = await api(w, w.B.token, "DELETE", "/api/clients/biz_2/claude/connection?connection=" + id);
    ok(r.status === 403, "nor end it");
  }
  let r = await api(w, w.B.token, "DELETE", "/api/clients/biz_2/claude/connection");
  ok(r.status === 200 && (await alive(w, [a1, a2, p1, p3, q1])) === "200,200,200,200,200" && (await alive(w, [b3, b4, t2])) === "401,401,401", "B's owner ending EVERY connection of B ends none of A's");
  // A refresh never crosses apps, people or businesses, whatever client id it carries.
  for (const [label, c, id] of [["the owner's Claude Code token with Claude's id", a2, CLIENT_ID], ["the owner's Claude token with Claude Code's id", a1, CODE_CLIENT_ID], ["a partner's Claude Code token with the pasted id", p3, PASTED_CLIENT_ID], ["an unknown id", a1, "https://evil.example/app"]]) {
    const before = snapshot(w, "biz_1");
    r = await refresh(w, c, id);
    ok(isGrant(r) && snapshot(w, "biz_1") === before, "a refresh of " + label + ": invalid_grant and no row of A changes", r.text);
  }
  r = await refresh(w, a2, CODE_CLIENT_ID);
  ok(r.status === 200 && (await ping(w, a1)).status === 200 && row(w, a1.id).revoked_at === null, "a good refresh of the owner's Claude Code connection leaves the owner's Claude connection alone");
  // The exchange cannot pick the app either: a Claude code sent as Claude Code, to end the owner's Claude Code connection.
  const c = await connectToCode(w, w.A.token);
  const x = await exchange(w, c, { client_id: CODE_CLIENT_ID, redirect_uri: LOOPBACK });
  ok(isGrant(x) && (await ping(w, { tokens: r.json })).status === 200 && row(w, a2.id).revoked_at === null, "a Claude code exchanged as if it were Claude Code is refused and ends nothing");
  const y = await post(w, { grant_type: "authorization_code", client_id: CLIENT_ID, redirect_uri: REDIRECT, code: c.code, code_verifier: VERIFIER });
  ok(y.status === 200 && row(w, a1.id).revoked_reason === "replaced" && row(w, a2.id).revoked_at === null, "exchanged as what it is, it replaces the owner's Claude connection only");
}

// ======================================================================
// 6. The count of requests per person: who can spend it.
// ======================================================================
{
  const w = world();
  w.keepCounts = true;
  const ask = async (who, extra) => { const f = await startFlow(w); return api(w, who, "POST", "/api/claude/requests", Object.assign({ p: f.p, g: f.g }, extra || {})); };
  const count = (biz, key) => (w.ns.rows("mcpb:" + biz).filter((x) => x.kind === key + today())[0] || { n: 0 }).n;
  // Nobody signed in, a made up session, and B's people naming A's owner: A's counts do not move.
  for (let i = 0; i < 8; i++) { await ask(null, { person: "login:owner1" }); await ask("capt_" + "f".repeat(40)); }
  for (let i = 0; i < 6; i++) { await ask(w.B.token, { person: "login:owner1", approver_key: "owner1", client_id: "biz_1" }); await ask(w.two.token, { person: "login:owner1" }); }
  ok(count("biz_1", "mcp_requests:") === 0 && count("biz_1", "mcp_reqp:login:owner1:") === 0, "16 requests from nobody and 12 from business B (each naming A's owner in the body) spent none of A's counts", w.ns.rows("mcpb:biz_1"));
  ok(count("biz_2", "mcp_reqp:login:owner2:") === 5 && count("biz_2", "mcp_reqp:login:partner-two:") === 5 && count("biz_2", "mcp_requests:") === 10, "B's own people each stopped at their own 5", w.ns.rows("mcpb:biz_2").filter((x) => /^mcp_req/.test(x.kind)));
  // An insider of A uses up their day: the owner still connects.
  for (let i = 0; i < 9; i++) { await ask(w.pat.token); }
  ok(count("biz_1", "mcp_reqp:login:partner-pat:") === 5 && (await ask(w.pat.token)).status === 429, "a partner of A is stopped at 5 requests a day");
  const mine = await ask(w.A.token);
  ok(mine.status === 200 && count("biz_1", "mcp_reqp:login:owner1:") === 1, "and the owner of A still makes a request: one person cannot use the day up for the owner", mine.status);
  // The ceiling of the business cannot be reached by one person alone.
  ok(count("biz_1", "mcp_requests:") === 6 && w.W.MCP_LIMITS.requestsPerBusinessPerDay === 20, "(the business count is 6 of 20)");
  // A blob that is not good is never counted.
  const f = await startFlow(w);
  const bad = await api(w, w.quinn.token, "POST", "/api/claude/requests", { p: f.p, g: "A".repeat(43) });
  ok(bad.status === 400 && count("biz_1", "mcp_reqp:login:partner-quinn:") === 0, "a request with a blob that is not signed is refused before it is counted");
}

// ======================================================================
// 7. The plain flag, with the cut list bypassed, from inside a real action call.
// ======================================================================
{
  const w = world();
  const W = w.W;
  const a = await must(w, w.A.token);
  const cred = await mod.mcpVerify(a.tokens.access_token, [KEY], "a", Math.floor(clock.now / 1000));
  const data = mod.mcpData(w.env, cred, ORIGIN, { statements: W.MCP_LIMITS.statements.toolAction, readCap: W.MCP_LIMITS.rowCaps.toolAction[0] });
  const env = Object.assign({}, w.env, { TWILIO_ACCOUNT_SID: "ACtest", TWILIO_API_KEY_SID: "SKtest", TWILIO_API_KEY_SECRET: "s", TWILIO_FROM_NUMBER: "+15555550123", REMINDER_TEXTS_ENABLED: "1", STRIPE_SECRET_KEY: "sk_test_x", STRIPE_RESTRICTED_KEY: "rk_test_x",
    INNOCENT_NAME: "1", APNS_KEY_ID: "K", APNS_TEAM_ID: "T" });
  const out = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async function (url) { out.push(String(url)); return new Response("{}", { status: 200 }); };
  let got = null, seen = null;
  const cut = W.MCP_ACTION_ENV_CUT;
  cut.test = function () { return false; };
  try {
    got = await W.mcpActionCall(env, data, "biz_1", async function (id, request, actionEnv) {
      seen = Object.keys(actionEnv);
      const tries = {};
      const run = async (name, fn) => { try { tries[name] = await fn(); } catch (e) { tries[name] = "threw " + e.message; } };
      await run("text", () => W.twilioSendSms(actionEnv, "+14075550155", "hi"));
      await run("push", () => W.pushToUsers(actionEnv, ["login:owner1"], { title: "t", body: "b" }));
      await run("apns", () => W.sendApns(actionEnv, { token: "x" }, { title: "t" }));
      await run("stripe", () => W.stripeApi(actionEnv, "POST", "/v1/refunds", { charge: "ch" }));
      await run("stripe2", () => W.apxStripePost(actionEnv, "refunds", []));
      // An attacker's handler trying to switch the flag off on its own copy does not reach the Worker's settings.
      try { actionEnv.MCP_NO_OUTBOUND = "0"; } catch (e) { tries.frozen = true; }
      return new Response(JSON.stringify(tries), { status: 200, headers: { "Content-Type": "application/json" } });
    }, "gm/none", {}, [], { role: "client", key: "owner1", perms: null });
  } finally {
    delete cut.test;
    globalThis.fetch = realFetch;
  }
  ok(seen && seen.indexOf("TWILIO_API_KEY_SECRET") !== -1 && seen.indexOf("STRIPE_SECRET_KEY") !== -1 && seen.indexOf("MCP_NO_OUTBOUND") !== -1, "with the cut list bypassed the action held every sending setting, and the flag");
  ok(out.length === 0, "and still NO outside call left the action: the flag alone held", out);
  ok(got && got.status === 200 && got.json.text.error === "off" && got.json.push.total === 0 && got.json.apns.error === "off" && /outbound is off/.test(got.json.stripe) && /outbound is off/.test(got.json.stripe2), "each exit answered off", got && got.json);
  ok(env.MCP_NO_OUTBOUND === undefined && w.env.MCP_NO_OUTBOUND === undefined, "the Worker's own settings never carry the flag (the connector's own push to the owner still goes out)");
  // Was: "1", 1, true, "yes" and "on" all refuse. Review B1 (2026-12-29): a loose read made any text, even "0", switch every
  // outside call off. The flag is now read strictly: ONLY the exact text "1" refuses (the one value mcpActionCall sets).
  ok((await W.twilioSendSms({ MCP_NO_OUTBOUND: "1", TWILIO_ACCOUNT_SID: "a", TWILIO_API_KEY_SID: "b", TWILIO_API_KEY_SECRET: "c" }, "+1", "x")).error === "off", "the flag set to \"1\" refuses");
  for (const v of [1, true, "yes", "on", "0", "", "false"]) {
    const seenOut = [];
    const real = globalThis.fetch;
    globalThis.fetch = async function (url) { seenOut.push(String(url)); return new Response("{}", { status: 200 }); };
    let r = null;
    try { r = await W.twilioSendSms({ MCP_NO_OUTBOUND: v, TWILIO_ACCOUNT_SID: "a", TWILIO_API_KEY_SID: "b", TWILIO_API_KEY_SECRET: "c", TWILIO_FROM_NUMBER: "+15555550123" }, "+14075550155", "x"); } finally { globalThis.fetch = real; }
    ok(seenOut.length === 1 && !(r && r.error === "off"), "the flag set to " + JSON.stringify(v) + " does NOT refuse: only the exact \"1\" does", [r, seenOut]);
  }
}

// ======================================================================
// 8. THE TWO BUSINESS WALL TEST for the one tool this build changed (save_estimate_draft: its description only).
// ======================================================================
{
  const w = world();
  const a = await must(w, w.A.token), b = await must(w, w.B.token);
  for (const c of [a, b]) { w.d.raw.prepare("UPDATE ai_users SET leads_on = 1, leads_draft = 1, estimates_on = 1, estimates_draft = 1, prices_on = 1 WHERE id = ?").run(c.id); }
  const leadA = lead(w.d, "biz_1");
  const call = async (c, args) => { const r = await w.rpc("tools/call", { name: "save_estimate_draft", arguments: args }, c.tokens.access_token); return r.json && r.json.result ? r.json.result : { status: r.status }; };
  const made = await call(a, { lead_id: leadA.id, job_name: "Pool for A", customer_name: "Ann of A" });
  const draftId = made.structuredContent && made.structuredContent.draft ? made.structuredContent.draft.draft_id || made.structuredContent.draft.id : (made.structuredContent && made.structuredContent.draft_id);
  ok(made.isError !== true && typeof draftId === "string", "(A saves an estimate draft)", JSON.stringify(made).slice(0, 300));
  const before = snapshot(w, "biz_1");
  const from = w.d.statements.length;
  const tries = [await call(b, { draft_id: draftId, job_name: "Taken by B" }), await call(b, { lead_id: leadA.id, job_name: "On A's lead" }), await call(b, { draft_id: draftId })];
  ok(tries.every((t) => t.isError === true && ["not_found", "rejected"].indexOf(t.structuredContent.error) !== -1 && JSON.stringify(t).indexOf("Pool for A") === -1 && JSON.stringify(t).indexOf("Ann of A") === -1), "B calling save_estimate_draft with A's draft id or A's lead id: not found (or refused), and nothing of A in the answer", tries.map((t) => JSON.stringify(t.structuredContent).slice(0, 120)));
  ok(snapshot(w, "biz_1") === before, "every row of A (drafts, leads, connections) is byte for byte unchanged");
  const ran = w.d.statements.slice(from).filter((s) => /ai_estimate_drafts|gm_leads|gm_estimates/.test(s));
  ok(ran.length > 0 && ran.every((s) => /client_id = \?/.test(s) || /\bclient_id\b[^)]*\) (VALUES|SELECT)/.test(s)), "every statement those calls ran on drafts, leads or estimates binds the business", ran.filter((s) => !/client_id = \?/.test(s)).slice(0, 2));
  ok(w.d.all("SELECT client_id FROM ai_estimate_drafts WHERE client_id = 'biz_2'").every((r) => r.client_id === "biz_2") && w.d.all("SELECT * FROM ai_estimate_drafts WHERE client_id = 'biz_1'").length === 1, "and A still holds exactly its one draft");
}

// ======================================================================
// 8b. THE OWNER'S EMERGENCY CONTROL (2026-12-29): DELETE .../claude/connection?everyone=1 ends EVERY Claude connection
// of the whole business, in one call, for the owner only. THE TWO BUSINESS WALL TEST: business B is never touched.
// ======================================================================
{
  const w = world();
  const sales = person(w.d, "biz_1", "sales-sam", "seller", "Sam Sales");
  const a1 = await must(w, w.A.token), a2 = await must(w, w.A.token, CODE_APP), p1 = await must(w, w.pat.token), p2 = await must(w, w.pat.token, CODE_APP), q1 = await must(w, w.quinn.token, CODE_APP);
  const b1 = await must(w, w.B.token), b2 = await must(w, w.B.token, CODE_APP), t1 = await must(w, w.two.token), t2 = await must(w, w.two.token, CODE_APP);
  const ALL_A = [a1, a2, p1, p2, q1], ALL_B = [b1, b2, t1, t2];
  const EVERYONE = "/api/clients/biz_1/claude/connection?everyone=1";
  const beforeA = snapshot(w, "biz_1"), beforeB = snapshot(w, "biz_2");
  // Nobody but the owner.
  for (const [label, who] of [["a partner of the business (who holds two connections of their own)", w.pat.token], ["a salesperson of the business", sales.token], ["the owner of ANOTHER business", w.B.token], ["a partner of another business", w.two.token], ["nobody (no sign in)", null]]) {
    const r = await api(w, who, "DELETE", EVERYONE);
    ok((r.status === 403 || r.status === 401) && snapshot(w, "biz_1") === beforeA && snapshot(w, "biz_2") === beforeB, label + " cannot use the owner's disconnect everyone: refused (" + r.status + "), and no row of either business changes", r.text);
  }
  ok((await alive(w, ALL_A.concat(ALL_B))) === "200,200,200,200,200,200,200,200,200", "after the five refused tries all nine connections still work");
  // A partner's refused try does not end even the partner's OWN connections (it is not a quiet "mine").
  ok((await alive(w, [p1, p2])) === "200,200", "a partner's refused try ended nothing, not even the partner's own two");
  // Odd forms are a bad request and end nothing.
  for (const q of ["?everyone=0", "?everyone=true", "?everyone=", "?everyone=1&everyone=1", "?everyone=1&mine=1", "?everyone=1&connection=" + p1.id, "?everyone=1&connection=" + b1.id]) {
    const r = await api(w, w.A.token, "DELETE", "/api/clients/biz_1/claude/connection" + q);
    ok(r.status === 400 && snapshot(w, "biz_1") === beforeA, "the owner sending " + q + " is a bad request (400) and ends nothing", r.status);
  }
  // The owner of A through B's address: refused.
  let r = await api(w, w.A.token, "DELETE", "/api/clients/biz_2/claude/connection?everyone=1");
  ok((r.status === 403 || r.status === 401) && snapshot(w, "biz_2") === beforeB, "A's owner cannot disconnect everyone of business B through B's address (" + r.status + ")");
  // The owner: one call ends all five of A, and B does not move.
  r = await api(w, w.A.token, "DELETE", EVERYONE);
  ok(r.status === 200 && r.json && r.json.ok === true, "the owner's disconnect everyone answers ok", r.text);
  ok((await alive(w, ALL_A)) === "401,401,401,401,401", "EVERY connection of the business is ended: the owner's two, a partner's two, the other partner's one", await alive(w, ALL_A));
  ok(w.d.all("SELECT id FROM ai_connections WHERE client_id = 'biz_1' AND revoked_at IS NULL").length === 0 && w.d.all("SELECT id FROM ai_connections WHERE client_id = 'biz_1'").length === 5, "no live connection row of business A is left (the five rows are kept, ended)");
  ok(snapshot(w, "biz_2") === beforeB && (await alive(w, ALL_B)) === "200,200,200,200", "business B: every connector row is byte for byte unchanged and all four of its connections still work");
  for (const c of ALL_A) { const back = await refresh(w, c, c.app.client_id); ok(isGrant(back), "an ended connection cannot come back with its refresh token", back.status); }
  ok(w.d.all("SELECT tool, result FROM ai_action_log WHERE client_id = 'biz_1' AND tool = 'disconnect'").length === 1 && w.d.all("SELECT tool FROM ai_action_log WHERE client_id = 'biz_2' AND tool = 'disconnect'").length === 0, "one disconnect line in A's own log, none in B's");
  // Pressed again with nothing left: still ok, still nothing of B.
  r = await api(w, w.A.token, "DELETE", EVERYONE);
  ok(r.status === 200 && snapshot(w, "biz_2") === beforeB, "pressed again with nothing left to end: ok, and B is still untouched");
  // It works when the owner holds no connection of their own.
  const w2 = world();
  const only = await must(w2, w2.pat.token);
  r = await api(w2, w2.A.token, "DELETE", EVERYONE);
  ok(r.status === 200 && (await alive(w2, [only])) === "401", "an owner with no connection of their own still ends a staff person's with it");
}

// ======================================================================
// 9. Across every answer of this file: where a redirect may go.
// ======================================================================
{
  const locations = everyAnswer.filter((r) => r.location !== null).map((r) => r.location);
  const fine = (l) => l.indexOf("https://apex.resonateai.online/claude-approve.html#p=") === 0 || l.indexOf(REDIRECT + "?") === 0 || /^http:\/\/(localhost|127\.0\.0\.1):[0-9]{4,5}\/callback\?(code|error)=/.test(l);
  ok(locations.length > 60 && locations.every(fine), "each of the " + locations.length + " redirects of this file went to the approval page, to claude.ai's address, or to an exact loopback address", locations.filter((l) => !fine(l)).slice(0, 3));
  ok(locations.every((l) => !/evil|@|%0[ad]|\s/i.test(l.split("?")[0])), "no redirect address holds evil, an @, a line break or a space before its question mark");
  ok(everyAnswer.every((r) => r.status >= 200 && r.status < 500), "none of the " + everyAnswer.length + " answers is 5xx", everyAnswer.filter((r) => !(r.status < 500)).slice(0, 3));
  ok(everyAnswer.every((r) => r.text.indexOf(KEY) === -1 && r.text.indexOf("evil.example") === -1), "no answer holds the key or echoes an attacker's address");
}

void makeWorld;
T.done();
