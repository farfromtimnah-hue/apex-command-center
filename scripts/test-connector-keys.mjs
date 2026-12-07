// T15. Apex connector for Claude: two keys for verifying (G8). The current
// key signs everything. The previous key only verifies, so a change of key
// does not cut every connection at once. The keys here are made up test
// values. No network, no production data.
//
//   node scripts/test-connector-keys.mjs
import { ORIGIN, API, mod, clock, nowSeconds, makeWorld, plantBusiness, startFlow, approve, credential, CLIENT_ID, REDIRECT, VERIFIER, connectorBlock, stripComments, makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const S = mod.MCP_STATEMENTS;
const OLD = "test-only-previous-key-0123456789-abcdefgh";
const NEW = "test-only-current-key-9876543210-zyxwvuts";
const THIRD = "test-only-other-key-5555555555-mmmmmmmmmm";
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const form = (o) => Object.keys(o).map((k) => k + "=" + encodeURIComponent(o[k])).join("&");
const tokenCall = (w, fields) => w.send({ path: "/oauth/token", body: form(fields), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
const exchange = (w, code) => tokenCall(w, { grant_type: "authorization_code", client_id: CLIENT_ID, redirect_uri: REDIRECT, code: code, code_verifier: VERIFIER });
const refresh = (w, token) => tokenCall(w, { grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: token });
const kept = []; // every answer text, header value and log line of this file

function world(env) {
  const w = makeWorld({ env: env });
  const send = w.send;
  w.send = async function (x) {
    const r = await send(x);
    kept.push(r.text);
    r.headers.forEach(function (v) { kept.push(v); });
    w.logs.forEach((l) => kept.push(l));
    w.logs.length = 0;
    return r;
  };
  w.A = plantBusiness(w.d);
  worlds.push(w);
  return w;
}
const worlds = [];
// The change of key: what was the only key becomes the previous one.
function rotate(w) { w.env.MCP_TOKEN_KEY = NEW; w.env.MCP_TOKEN_KEY_PREVIOUS = OLD; }
const connectorRan = (w, from) => w.d.statements.slice(from).filter((q) => Object.values(S).indexOf(q) !== -1);
const verifies = async (text, keys, kind) => { const v = await mod.mcpVerify(text, keys, kind, nowSeconds()); return !!(v && v.ok === true); };
const completeOf = (w, a, flow) => w.send({ method: "GET", path: a.complete, cookie: flow.cookie });
const codeOf = (r) => { const loc = r.headers.get("Location") || ""; return loc ? new URL(loc).searchParams.get("code") : null; };

// ======================================================================
// 1. What mcpSettings answers.
// ======================================================================
{
  const W = makeWorld().W;
  const base = { MCP_ENABLED: "1", MCP_PUBLIC_ORIGIN: ORIGIN, MCP_TOKEN_KEY: NEW };
  const keys = (extra) => W.mcpSettings(Object.assign({}, base, extra || {})).keys;
  ok(JSON.stringify(keys()) === JSON.stringify([NEW]), "with no previous key: keys is the current key alone");
  ok(JSON.stringify(keys({ MCP_TOKEN_KEY_PREVIOUS: OLD })) === JSON.stringify([NEW, OLD]), "with a previous key of 32 characters or more that differs: the current key first, then the previous one");
  for (const [label, value] of [["short (31 characters)", "p".repeat(31)], ["empty", ""], ["equal to the current key", NEW], ["a number", 12345678901234567890123456789012], ["null", null], ["a list", [OLD]]]) {
    const s = W.mcpSettings(Object.assign({}, base, { MCP_TOKEN_KEY_PREVIOUS: value }));
    ok(s.on === true && JSON.stringify(s.keys) === JSON.stringify([NEW]), "a previous key that is " + label + " is ignored, never an error", s);
  }
  ok(JSON.stringify(keys({ MCP_TOKEN_KEY_PREVIOUS: "p".repeat(32) })) === JSON.stringify([NEW, "p".repeat(32)]), "a previous key of exactly 32 characters is used");
  const off = W.mcpSettings({ MCP_ENABLED: "1", MCP_PUBLIC_ORIGIN: ORIGIN, MCP_TOKEN_KEY: "short", MCP_TOKEN_KEY_PREVIOUS: OLD });
  ok(off.on === false && off.keys.length === 0, "a good previous key never turns the connector on when the current key is missing or short", off);
}

// ======================================================================
// 2. Signed by the previous key: accepted.
// ======================================================================
{
  // A blob.
  const w = world({ MCP_TOKEN_KEY: OLD });
  const flow = await startFlow(w);
  ok((await mod.mcpVerifyBlob(flow.p, flow.g, [OLD])) === true && (await mod.mcpVerifyBlob(flow.p, flow.g, [NEW])) !== true, "(the blob was signed by the key that is about to become the previous one)");
  rotate(w);
  const made = await w.send({ origin: API, path: "/api/claude/requests", body: { p: flow.p, g: flow.g }, token: w.A.token });
  ok(made.status === 200 && made.json.id === flow.id, "a blob signed by the previous key is accepted", [made.status, made.text]);
}
{
  // A ticket.
  const w = world({ MCP_TOKEN_KEY: OLD });
  const flow = await startFlow(w);
  const a = await approve(w, flow, w.A.token);
  ok(await verifies(a.ticket, [OLD], "t") && !(await verifies(a.ticket, [NEW], "t")), "(the ticket was signed by the key that is about to become the previous one)");
  rotate(w);
  const done = await completeOf(w, a, flow);
  const code = codeOf(done);
  ok(done.status === 302 && !!code, "a ticket signed by the previous key is accepted", done.status);
  ok(await verifies(code, [NEW], "c") && !(await verifies(code, [OLD], "c")), "and the code made from it is signed by the CURRENT key alone");
}
{
  // A code, an access token and a refresh token.
  const w = world({ MCP_TOKEN_KEY: OLD });
  const flow = await startFlow(w);
  const a = await approve(w, flow, w.A.token);
  const code = codeOf(await completeOf(w, a, flow));
  ok(await verifies(code, [OLD], "c") && !(await verifies(code, [NEW], "c")), "(the code was signed by the key that is about to become the previous one)");
  rotate(w);
  const r = await exchange(w, code);
  ok(r.status === 200 && !!r.json.access_token, "a code signed by the previous key is accepted", [r.status, r.text]);
  ok(await verifies(r.json.access_token, [NEW], "a") && await verifies(r.json.refresh_token, [NEW], "r") && !(await verifies(r.json.access_token, [OLD], "a")) && !(await verifies(r.json.refresh_token, [OLD], "r")),
    "and both tokens of the answer are signed by the CURRENT key alone");
  // Tokens the previous key signed (as if issued before the change of key).
  const oldAccess = await credential({ key: OLD, businessId: "biz_1", connectionId: flow.id, generation: 1 });
  const oldRefresh = await credential({ key: OLD, kind: "r", businessId: "biz_1", connectionId: flow.id, generation: 1, expiry: nowSeconds() + 3600 });
  const call = await w.send({ body: PING, token: oldAccess });
  ok(call.status === 200, "an access token signed by the previous key is accepted", [call.status, call.text]);
  // The refresh token the object knows is the one of the exchange; rotate it once
  // with the current key, then show a previous-key refresh token passes the verify.
  const again = await refresh(w, r.json.refresh_token);
  ok(again.status === 200 && await verifies(again.json.refresh_token, [NEW], "r") && await verifies(again.json.access_token, [NEW], "a"), "a refresh answers tokens signed by the current key alone", again.status);
  const from = w.d.statements.length;
  const calls = w.ns.calls.length;
  const viaOld = await refresh(w, oldRefresh);
  ok(viaOld.status === 400 && viaOld.text === '{"error":"invalid_grant"}' && w.ns.calls.length > calls && connectorRan(w, from).length > 0,
    "a refresh token signed by the previous key passes the verify: it reaches the counter object and the database (it is then refused only because it is not this family's current token)", [viaOld.status, w.ns.calls.length - calls]);
}
{
  // The same refresh token, kept across the change of key: it rotates.
  const w = world({ MCP_TOKEN_KEY: OLD });
  const flow = await startFlow(w);
  const a = await approve(w, flow, w.A.token);
  const tokens = (await exchange(w, codeOf(await completeOf(w, a, flow)))).json;
  ok(await verifies(tokens.refresh_token, [OLD], "r") && !(await verifies(tokens.refresh_token, [NEW], "r")), "(the refresh token was signed by the key that is about to become the previous one)");
  rotate(w);
  const r = await refresh(w, tokens.refresh_token);
  ok(r.status === 200 && await verifies(r.json.refresh_token, [NEW], "r") && await verifies(r.json.access_token, [NEW], "a"), "a refresh token signed by the previous key is accepted and rotated: the new tokens are signed by the current key", [r.status, r.text.slice(0, 60)]);
  ok((await w.send({ body: PING, token: tokens.access_token })).status === 200 && (await w.send({ body: PING, token: r.json.access_token })).status === 200, "the access token of before the change and the one of after both work");
  // The previous key is taken away: only what the current key signed still works.
  delete w.env.MCP_TOKEN_KEY_PREVIOUS;
  ok((await w.send({ body: PING, token: tokens.access_token })).status === 401 && (await w.send({ body: PING, token: r.json.access_token })).status === 200, "once the previous key is removed, its tokens are refused and the current key's still work");
}

// ======================================================================
// 3. Signed by a key that matches neither: refused before anything runs.
// ======================================================================
{
  const w = world({ MCP_TOKEN_KEY: NEW, MCP_TOKEN_KEY_PREVIOUS: OLD });
  const flow = await startFlow(w);
  const a = await approve(w, flow, w.A.token);
  const id = flow.id;
  const untouched = async (label, run, want) => {
    const calls = w.ns.calls.length, from = w.d.statements.length;
    const r = await run();
    ok(want(r) && w.ns.calls.length === calls && connectorRan(w, from).length === 0, label + " signed by a key that matches neither is refused, with no Durable Object call and no connector statement", [r.status, r.text.slice(0, 60), w.ns.calls.length - calls, connectorRan(w, from).length]);
  };
  await untouched("an access token", async () => w.send({ body: PING, token: await credential({ key: THIRD, businessId: "biz_1", connectionId: id, generation: 1 }) }), (r) => r.status === 401 && r.text === "");
  await untouched("a refresh token", async () => refresh(w, await credential({ key: THIRD, kind: "r", businessId: "biz_1", connectionId: id, generation: 1, expiry: nowSeconds() + 3600 })), (r) => r.status === 400 && r.text === '{"error":"invalid_grant"}');
  await untouched("a code", async () => exchange(w, await credential({ key: THIRD, kind: "c", businessId: "biz_1", connectionId: id, generation: 0, expiry: nowSeconds() + 60 })), (r) => r.status === 400 && r.text === '{"error":"invalid_grant"}');
  const badTicket = await credential({ key: THIRD, kind: "t", businessId: "biz_1", connectionId: id, generation: 0, expiry: nowSeconds() + 60 });
  await untouched("a ticket", async () => w.send({ method: "GET", path: "/oauth/complete?req=" + id + "&t=" + badTicket, cookie: flow.cookie }), (r) => r.status === 400 && /text\/html/.test(r.headers.get("Content-Type") || ""));
  const flow2 = await startFlow(w);
  const forged = await mod.mcpSignBlob(flow2.p, THIRD);
  await untouched("a blob", async () => w.send({ origin: API, path: "/api/claude/requests", body: { p: flow2.p, g: forged }, token: w.A.token }), (r) => r.status === 400 && r.json && r.json.code === "expired");
  // The real ticket still works afterwards: nothing above changed anything.
  const done = await completeOf(w, a, flow);
  ok(done.status === 302 && !!codeOf(done), "after the five refusals the real flow still completes");
}

// ======================================================================
// 4. A full flow with two keys: everything the Worker makes is signed by
//    the current key alone, and neither key appears anywhere.
// ======================================================================
{
  const w = world({ MCP_TOKEN_KEY: NEW, MCP_TOKEN_KEY_PREVIOUS: OLD });
  const flow = await startFlow(w);
  const a = await approve(w, flow, w.A.token);
  const code = codeOf(await completeOf(w, a, flow));
  const t1 = (await exchange(w, code)).json;
  await w.send({ body: PING, token: t1.access_token });
  const t2 = (await refresh(w, t1.refresh_token)).json;
  await w.send({ body: { jsonrpc: "2.0", id: 2, method: "tools/list" }, token: t2.access_token });
  await w.send({ origin: API, method: "GET", path: "/api/clients/biz_1/claude", token: w.A.token });
  await w.send({ origin: API, method: "PUT", path: "/api/clients/biz_1/claude/controls", body: { leads: true }, token: w.A.token });
  await w.send({ origin: API, method: "DELETE", path: "/api/clients/biz_1/claude/connection", token: w.A.token });
  const made = [["the blob", (await mod.mcpVerifyBlob(flow.p, flow.g, [NEW])) === true && (await mod.mcpVerifyBlob(flow.p, flow.g, [OLD])) !== true],
    ["the ticket", await verifies(a.ticket, [NEW], "t") && !(await verifies(a.ticket, [OLD], "t"))],
    ["the code", await verifies(code, [NEW], "c") && !(await verifies(code, [OLD], "c"))],
    ["the first access token", await verifies(t1.access_token, [NEW], "a") && !(await verifies(t1.access_token, [OLD], "a"))],
    ["the first refresh token", await verifies(t1.refresh_token, [NEW], "r") && !(await verifies(t1.refresh_token, [OLD], "r"))],
    ["the second access token", await verifies(t2.access_token, [NEW], "a") && !(await verifies(t2.access_token, [OLD], "a"))],
    ["the second refresh token", await verifies(t2.refresh_token, [NEW], "r") && !(await verifies(t2.refresh_token, [OLD], "r"))]];
  made.forEach(([label, good]) => ok(good, "in a full flow with two keys, " + label + " verifies with the current key alone (and not with the previous one)"));
}
{
  // A short previous key changes nothing.
  const w = world({ MCP_TOKEN_KEY: NEW, MCP_TOKEN_KEY_PREVIOUS: "p".repeat(31) });
  const flow = await startFlow(w);
  const a = await approve(w, flow, w.A.token);
  const tokens = (await exchange(w, codeOf(await completeOf(w, a, flow)))).json;
  ok(!!tokens.access_token && (await w.send({ body: PING, token: tokens.access_token })).status === 200, "with a short previous key the whole flow works as with one key");
  const calls = w.ns.calls.length, from = w.d.statements.length;
  const r = await w.send({ body: PING, token: await credential({ key: "p".repeat(31) + "x", businessId: "biz_1", connectionId: flow.id, generation: 1 }) });
  const r2 = await w.send({ body: PING, token: await credential({ key: OLD, businessId: "biz_1", connectionId: flow.id, generation: 1 }) });
  ok(r.status === 401 && r2.status === 401 && w.ns.calls.length === calls && connectorRan(w, from).length === 0, "and nothing signed by another key is accepted", [r.status, r2.status]);
}

// ======================================================================
// 5. Neither key's text is in any answer, header, log line or stored value.
// ======================================================================
{
  const stored = [];
  worlds.forEach((w) => {
    w.d.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().forEach((t) => {
      w.d.raw.prepare("SELECT * FROM " + t.name).all().forEach((row) => Object.values(row).forEach((v) => { if (v !== null && v !== undefined) { stored.push(String(v)); } }));
    });
    w.ns.names().forEach((n) => { w.ns.rows(n).forEach((row) => { stored.push(String(row.kind)); stored.push(String(row.n)); }); w.ns.stateRows(n).forEach((row) => Object.values(row).forEach((v) => stored.push(String(v)))); });
    w.ns.calls.forEach((c) => c.args.forEach((x) => stored.push(String(x))));
  });
  const holds = (list) => list.filter((v) => v.indexOf(OLD) !== -1 || v.indexOf(NEW) !== -1 || v.indexOf(THIRD) !== -1);
  ok(kept.length > 200 && holds(kept).length === 0, "no answer, header or log line of " + kept.length + " holds a key", holds(kept).slice(0, 3));
  ok(stored.length > 500 && holds(stored).length === 0, "no stored value of " + stored.length + " (D1 rows, object rows, object call arguments) holds a key", holds(stored).slice(0, 3));
  ok(stored.every((v) => v.indexOf("apxai_") === -1), "and none holds a credential");
}

// ======================================================================
// 6. The source: every verify takes the list, every sign takes keys[0].
// ======================================================================
{
  const block = stripComments(connectorBlock());
  const signs = block.match(/mod\.mcpSign(Blob)?\([^;]*;/g) || [];
  ok(signs.length >= 6 && signs.every((x) => /settings\.keys\[0\]\);$/.test(x)), "every sign in the connector block (" + signs.length + ") uses settings.keys[0] and nothing else", signs.filter((x) => !/settings\.keys\[0\]\);$/.test(x)));
  const verifiesSrc = block.match(/mod\.mcpVerify(Blob)?\([^;]*;/g) || [];
  ok(verifiesSrc.length >= 5 && verifiesSrc.every((x) => /settings\.keys[,)]/.test(x) && x.indexOf("keys[") === -1), "every verify in the connector block (" + verifiesSrc.length + ") takes the whole list settings.keys", verifiesSrc.filter((x) => !/settings\.keys[,)]/.test(x)));
  ok((block.match(/keys\[1\]|MCP_TOKEN_KEY_PREVIOUS/g) || []).length === 1, "the previous key is named once (in mcpSettings) and never picked by its place in the list");
}
void clock;
T.done();
