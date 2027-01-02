// T9. Apex connector for Claude: the token route (code exchange and refresh
// rotation), the four object methods behind it and the signed request blob.
// The real ClaudeBudget class runs behind a fake Durable Object namespace and
// requests go through the real router (handleFetch). No network, no
// production data, no real key.
//
//   node scripts/test-connector-token.mjs
import { createHash, createHmac } from "node:crypto";
import { ORIGIN, KEY, API, mod, clock, today, nowSeconds, makeWorld, makeNamespace, plantBusiness, connectToCode, credential, sha256, CLIENT_ID, REDIRECT, VERIFIER, mcpFile, stripComments, workerSrc, makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const BIZ = (id) => "mcpb:" + id;
const H1 = sha("one"), H2 = sha("two"), H3 = sha("three");

// ======================================================================
// 1. The signed request blob
// ======================================================================
{
  const text = Buffer.from(JSON.stringify({ id: "x", exp: "2026-12-07T15:10:00.000Z" })).toString("base64url");
  const tag = await mod.mcpSignBlob(text, KEY);
  ok(/^[A-Za-z0-9_-]{43}$/.test(tag), "mcpSignBlob answers a tag of 43 base64url characters", tag);
  ok(tag === createHmac("sha256", KEY).update("req:" + text).digest("base64url"), "the tag is HMAC-SHA-256 over req: and the text");
  ok(tag !== createHmac("sha256", KEY).update(text).digest("base64url"), "the tag is not the tag of a credential body of the same text");
  ok((await mod.mcpVerifyBlob(text, tag, [KEY])) === true, "mcpVerifyBlob accepts the right tag");
  ok((await mod.mcpVerifyBlob(text + "A", tag, [KEY])) === false, "a changed blob is refused");
  ok((await mod.mcpVerifyBlob(text, tag.slice(0, -2) + (tag.slice(-2, -1) === "A" ? "B" : "A") + tag.slice(-1), [KEY])) === false, "a wrong tag is refused");
  ok((await mod.mcpVerifyBlob(text, tag.slice(0, 42), [KEY])) === false && (await mod.mcpVerifyBlob(text, tag + "A", [KEY])) === false, "a tag of 42 or 44 characters is refused");
  ok((await mod.mcpVerifyBlob(text, tag, ["another-key-another-key-another-key-0000"])) === false, "a tag made with another key is refused");
  ok((await mod.mcpVerifyBlob(text, tag, ["another-key-another-key-another-key-0000", KEY])) === true, "the key list may hold a second key");
  ok((await mod.mcpVerifyBlob(text, tag, [])) === false && (await mod.mcpVerifyBlob(text, tag, undefined)) === false && (await mod.mcpVerifyBlob(text, tag, ["short"])) === false, "an empty key list or a short key refuses");
  ok((await mod.mcpVerifyBlob(12, tag, [KEY])) === false && (await mod.mcpVerifyBlob(text, null, [KEY])) === false && (await mod.mcpVerifyBlob("", tag, [KEY])) === false, "a blob or a tag that is not text refuses");
  let threw = false;
  try { await mod.mcpSignBlob(text, "short"); } catch (e) { threw = true; }
  ok(threw, "mcpSignBlob refuses a key shorter than 32 characters");
  const credSrc = stripComments(mcpFile("credential.mjs"));
  ok((credSrc.match(/subtle\.verify\(\s*"HMAC"/g) || []).length === 3, "credential.mjs checks its three kinds of tag (a credential, a request blob and, since run 3, a cursor) with crypto.subtle.verify");
  ok(!/\btag\w*\s*[!=]==?/i.test(credSrc) && !/[!=]==?\s*tag\w*/i.test(credSrc), "credential.mjs never compares tag text");
}

// ======================================================================
// 2. The four object methods
// ======================================================================
{
  const ns = makeNamespace();
  const o = ns.direct(BIZ("biz_1"));
  let r = await o.mcpBumpGen();
  ok(r.ok === true && r.n === 1 && ns.gen(BIZ("biz_1")) === 1, "mcpBumpGen on an object with no generation stores 1", r);
  await o.mcpSetGen(6);
  r = await o.mcpBumpGen();
  ok(r.ok === true && r.n === 7 && ns.gen(BIZ("biz_1")) === 7, "mcpBumpGen adds one to the stored generation and answers the new number", r);
}
{
  const ns = makeNamespace();
  const o = ns.direct(BIZ("biz_1"));
  const now = clock.now;
  let r = await o.mcpUseOnce("code:" + H1, 90, now);
  ok(r.ok === true, "mcpUseOnce: the first use of a name is ok", r);
  r = await o.mcpUseOnce("code:" + H1, 90, now + 1000);
  ok(r.ok === false && r.why === "used", "mcpUseOnce: the second use answers used", r);
  r = await o.mcpUseOnce("code:" + H2, 90, now + 1000);
  ok(r.ok === true, "mcpUseOnce: another name is ok");
  ok(ns.stateRows(BIZ("biz_1")).length === 2, "two use rows are stored", ns.stateRows(BIZ("biz_1")));
  r = await o.mcpUseOnce("code:" + H3, 90, now + 92000);
  ok(r.ok === true && ns.stateRows(BIZ("biz_1")).length === 1, "mcpUseOnce removes the use rows that expired", ns.stateRows(BIZ("biz_1")));
  r = await o.mcpUseOnce("code:" + H1, 90, now + 92000);
  ok(r.ok === true, "a name whose row expired may be stored again (its credential expired with it)");
  for (const bad of [["", 90, now], [5, 90, now], ["x".repeat(201), 90, now], ["code:x", 0, now], ["code:x", -1, now], ["code:x", 90, "now"], ["code:x", 90, NaN]]) {
    r = await o.mcpUseOnce(...bad);
    ok(r.ok === false && r.why === "bad", "mcpUseOnce refuses a bad argument (" + JSON.stringify(bad).slice(0, 30) + ")", r);
  }
}
{
  const ns = makeNamespace();
  const o = ns.direct(BIZ("biz_1"));
  const now = clock.now;
  let r = await o.mcpStartFamily(3, H1, now);
  ok(r.ok === true && r.n === 3 && ns.gen(BIZ("biz_1")) === 3, "mcpStartFamily raises the generation and answers the stored one", r);
  const rows = () => Object.fromEntries(ns.stateRows(BIZ("biz_1")).map((x) => [x.name, x.v]));
  ok(rows().mcp_refresh === H1 && rows().mcp_refresh_prev === undefined, "it stores the refresh hash as the current one", rows());
  r = await o.mcpStartFamily(2, H2, now);
  ok(r.ok === true && r.n === 3 && rows().mcp_refresh === H1, "a lower generation answers the stored one and stores no hash", r);
  await o.mcpRotate(3, H1, H2, now);
  ok(rows().mcp_refresh === H2 && rows().mcp_refresh_prev === H1, "(a rotation leaves a previous hash)", rows());
  r = await o.mcpStartFamily(4, H3, now);
  ok(r.n === 4 && rows().mcp_refresh === H3 && rows().mcp_refresh_prev === undefined, "a new family clears the previous hash", rows());
  for (const bad of [[-1, H1, now], [1.5, H1, now], ["4", H1, now], [5, "nothex", now], [5, H1.slice(1), now], [5, null, now]]) {
    r = await o.mcpStartFamily(...bad);
    ok(r.ok === false && ns.gen(BIZ("biz_1")) === 4 && rows().mcp_refresh === H3, "mcpStartFamily refuses a bad argument and changes nothing (" + JSON.stringify(bad).slice(0, 24) + ")", r);
  }
}
{
  const ns = makeNamespace();
  const o = ns.direct(BIZ("biz_1"));
  const now = clock.now;
  const rows = () => JSON.stringify(ns.stateRows(BIZ("biz_1")));
  let r = await o.mcpRotate(1, H1, H2, now);
  ok(r.ok === false && r.why === "gen", "mcpRotate with no stored generation answers gen", r);
  await o.mcpStartFamily(1, H1, now);
  r = await o.mcpRotate(2, H1, H2, now);
  ok(r.ok === false && r.why === "gen", "mcpRotate with another generation answers gen", r);
  r = await o.mcpRotate(1, H1, H2, now);
  ok(r.ok === true, "mcpRotate with the current hash rotates", r);
  const after = rows();
  r = await o.mcpRotate(1, H1, H3, now + 59000);
  ok(r.ok === false && r.why === "just_rotated" && rows() === after, "the token just replaced, 59 seconds later: just_rotated and nothing changes", r);
  r = await o.mcpRotate(1, H1, H3, now + 60000);
  ok(r.ok === false && r.why === "old" && rows() === after, "the token just replaced, 60 seconds later: old", r);
  r = await o.mcpRotate(1, H3, H1, now);
  ok(r.ok === false && r.why === "old" && rows() === after, "a hash that is neither the current nor the previous one: old", r);
  r = await o.mcpRotate(1, H2, H3, now + 1000);
  ok(r.ok === true, "the current hash rotates again");
  r = await o.mcpRotate(1, H1, H3, now + 2000);
  ok(r.ok === false && r.why === "old", "after a second rotation the first token is old at once", r);
  for (const bad of [[1, "x", H3, now], [1, H3, "x", now], [1, H3, H1, "now"], ["1", H3, H1, now]]) {
    r = await o.mcpRotate(...bad);
    ok(r.ok === false && r.why !== "just_rotated", "mcpRotate refuses a bad argument (" + JSON.stringify(bad).slice(0, 24) + ")", r);
  }
  ok(ns.state(BIZ("biz_1")).alarm === null, "none of these methods set a delete alarm on the business object");
  const sqlLog = ns.state(BIZ("biz_1")).sqlLog.filter((q) => !/^CREATE TABLE IF NOT EXISTS counts /.test(q));
  ok(sqlLog.length > 0 && sqlLog.every((q) => /\bmcp_(counts|state)\b/.test(q) && !/\bcounts\b(?<!mcp_counts)/.test(q)), "mcpRotate, mcpUseOnce, mcpStartFamily and mcpBumpGen never touch the counts table", sqlLog.filter((q) => !/\bmcp_(counts|state)\b/.test(q)));
}
{
  // The source of the four methods: atomic (no await), and no call of check(kind).
  const a = workerSrc.indexOf("    async mcpBumpGen(conn) {");
  // Run 3 added more methods after these four: the slice ends where they start.
  const b = workerSrc.indexOf("    mcpFirstRefusal(name, day) {", a);
  const src = stripComments(workerSrc.slice(a, b));
  ok(a > 0 && ["async mcpBumpGen(conn)", "async mcpUseOnce(name, ttlSeconds, now)", "async mcpStartFamily(gen, refreshHash, now, conn)", "async mcpRotate(gen, presentedHash, newHash, now, conn)"].every((n) => src.indexOf(n) !== -1), "the class holds mcpBumpGen, mcpUseOnce, mcpStartFamily and mcpRotate");
  ok(!/\bawait\b/.test(src), "none of the four methods awaits between its read and its write (each is atomic)");
  ok(!/\.check\(|\bcounts\b(?<!mcp_counts)|CLAUDE_BUDGET_LIMITS/.test(src), "none of them touches check(kind) or the counts table");
  const ns = makeNamespace();
  await ns.direct("u:someone:" + today()).check("other");
  ok(ns.state("u:someone:" + today()).sqlLog.every((q) => !/mcp_/.test(q)), "check(kind) never sees a connector table");
}

// ======================================================================
// 3. POST /oauth/token through the real router. Each case under its own name.
// ======================================================================
const seen = [];
const allLogs = [];
const worlds = [];
function world(o) {
  const w = makeWorld(Object.assign({ db: { full: true } }, o || {}));
  const send = w.send;
  w.send = async function (x) { const r = await send(x); if (x && x.path === "/oauth/token") { seen.push(r); } w.logs.forEach((l) => { if (l.indexOf("BS_LANDING_URL is not set") !== 0) { allLogs.push(l); } }); w.logs.length = 0; return r; };
  w.A = plantBusiness(w.d);
  w.B = plantBusiness(w.d, { biz: "biz_2", name: "Second Co", username: "owner2", email: "owner2@example.test" });
  worlds.push(w);
  return w;
}
const form = (o) => Object.keys(o).filter((k) => o[k] !== undefined).map((k) => k + "=" + encodeURIComponent(o[k])).join("&");
const post = (w, fields, headers) => w.send({ path: "/oauth/token", body: form(fields), headers: Object.assign({ "Content-Type": "application/x-www-form-urlencoded" }, headers || {}) });
const exchange = (w, code, over) => post(w, Object.assign({ grant_type: "authorization_code", client_id: CLIENT_ID, redirect_uri: REDIRECT, code: code, code_verifier: VERIFIER }, over || {}));
const refresh = (w, token, over) => post(w, Object.assign({ grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: token }, over || {}));
const conn = (w, id) => w.d.all("SELECT * FROM ai_connections WHERE id = ?", id)[0];
const aiUser = (w, id) => w.d.all("SELECT * FROM ai_users WHERE id = ?", id)[0];
const isGrant = (r) => r.status === 400 && r.text === '{"error":"invalid_grant"}' && r.headers.get("Cache-Control") === "no-store";
const isUnavailable = (r) => r.status === 429 && r.text === '{"error":"unavailable","message":"Apex could not reach its data right now. Wait a minute and try again."}';
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const mcp = (w, token) => w.send({ body: PING, token: token });
const STATEMENTS = Object.values(mod.MCP_STATEMENTS);
const connectorStatements = (w, from) => w.d.statements.slice(from || 0).filter((q) => STATEMENTS.indexOf(q) !== -1);
const connectorWrites = (w, from) => connectorStatements(w, from).filter((q) => /^(INSERT|UPDATE)/.test(q));
// A connected business: answers { w, c (the flow), tokens (the JSON of the exchange) }.
async function connected(o) {
  const w = world(o);
  const c = await connectToCode(w, w.A.token);
  const r = await exchange(w, c.code);
  if (r.status !== 200) { throw new Error("connected: the exchange failed (" + r.status + " " + r.text + ")"); }
  return { w: w, c: c, tokens: r.json, answer: r };
}
async function named(name, fn) {
  const before = T.fail;
  const say = (c, m, d) => ok(c, name + ": " + m, d);
  try { await fn(say); } catch (e) { ok(false, name + ": threw " + (e && e.message)); }
  if (T.fail === before) { console.log("CASE  " + name + " passed"); }
}

await named("token_wrong_content_type_refused_before_anything", async (say) => {
  const w = world();
  const c = await connectToCode(w, w.A.token);
  const calls = w.ns.calls.length, st = w.d.statements.length;
  for (const type of ["application/json", "text/plain", "multipart/form-data", ""]) {
    const r = await w.send({ path: "/oauth/token", body: form({ grant_type: "authorization_code", client_id: CLIENT_ID, redirect_uri: REDIRECT, code: c.code, code_verifier: VERIFIER }), headers: { "Content-Type": type } });
    say(r.status === 400 && r.json && r.json.error === "invalid_request", "Content-Type " + JSON.stringify(type) + " is refused: 400", { status: r.status, text: r.text });
  }
  say(w.ns.calls.length === calls && w.d.statements.length === st && conn(w, c.connectionId).exchanged_at === null, "nothing was counted, read or changed");
  const big = await w.send({ path: "/oauth/token", body: "grant_type=authorization_code&pad=" + "x".repeat(8200), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  say(big.status === 413 && w.ns.calls.length === calls, "a body over 8 KB is refused: 413", big.status);
  const none = await post(w, { client_id: CLIENT_ID });
  const odd = await post(w, { grant_type: "password", client_id: CLIENT_ID });
  say(none.status === 400 && none.json.error === "invalid_request" && odd.status === 400 && odd.json.error === "unsupported_grant_type" && w.ns.calls.length === calls, "no grant type: invalid_request; another grant type: unsupported_grant_type; nothing touched", [none.text, odd.text]);
});

await named("code_exchange_ok", async (say) => {
  const w = world();
  const c = await connectToCode(w, w.A.token);
  const calls = w.ns.calls.length;
  const r = await exchange(w, c.code);
  say(r.status === 200 && JSON.stringify(Object.keys(r.json)) === JSON.stringify(["access_token", "token_type", "expires_in", "refresh_token", "scope"]) && r.json.token_type === "Bearer" && r.json.expires_in === 600 && r.json.scope === "apex",
    "200 with access_token, token_type Bearer, expires_in 600, refresh_token and scope read", r.text.slice(0, 120));
  say(r.headers.get("Cache-Control") === "no-store" && String(r.headers.get("Content-Type")).indexOf("application/json") === 0 && r.headers.get("Referrer-Policy") === "no-referrer" && r.cookies.length === 0, "the answer is JSON, no-store, with no cookie");
  const a = await mod.mcpVerify(r.json.access_token, [KEY], "a", nowSeconds()), f = await mod.mcpVerify(r.json.refresh_token, [KEY], "r", nowSeconds());
  const row = conn(w, c.connectionId);
  say(a.ok && a.connectionId === c.connectionId && a.businessId === "biz_1" && a.expiry === nowSeconds() + 600 && a.generation === row.token_gen, "the access token: kind a, 600 seconds, the connection and its generation", a);
  say(f.ok && f.connectionId === c.connectionId && f.expiry === nowSeconds() + 30 * 86400 && f.generation === row.token_gen, "the refresh token: kind r, 30 days, the same connection and generation", f);
  say(row.exchanged_at === new Date(clock.now).toISOString() && row.token_gen === 1 && row.revoked_at === null && aiUser(w, c.connectionId).status === "active", "the connection is exchanged with generation 1 and its assistant row is active", row);
  say(w.ns.gen("mcpb:biz_1", c.connectionId) === 1 && w.ns.stateRows("mcpb:biz_1").some((x) => x.name === "mcp_refresh:" + c.connectionId && x.v === sha256(r.json.refresh_token)), "the object holds generation 1 and the hash of the refresh token");
  const names = w.ns.calls.slice(calls).map((x) => x.method + " " + String(x.args[0]).split(":")[0]);
  // Run 3 (G5): the business count is mcpCall, and the rows are added afterwards.
  say(JSON.stringify(names) === JSON.stringify(["mcpCall " + today(), "mcpCount mcp_calls", "mcpUseOnce code", "mcpStartFamily 1", "mcpAddRows " + today(), "mcpAddRowsGlobal biz_1"]) && w.ns.calls[calls].args[2] === undefined, "object calls in order: the business count without a generation, the global count, the single use, the family; then the rows are added", names);
  say((await mcp(w, r.json.access_token)).status === 200, "the access token works on /mcp");
  say(["leads_on", "calendar_on", "projects_on", "estimates_on", "prices_on", "finances_on"].every((k) => aiUser(w, c.connectionId)[k] === 0), "every switch of the new connection is 0");
  const g = world();
  const cg = await connectToCode(g, g.A.google());
  const rg = await exchange(g, cg.code);
  say(rg.status === 200 && conn(g, cg.connectionId).approver_kind === "google", "a connection a Google owner approved exchanges too", rg.status);
});

await named("code_wrong_verifier_refused_and_unused", async (say) => {
  const w = world();
  const c = await connectToCode(w, w.A.token);
  for (const [label, v] of [["another verifier", "w".repeat(43)], ["a verifier of 42 characters", "v".repeat(42)], ["a verifier of 129 characters", "v".repeat(129)], ["a verifier with a space", "v".repeat(42) + " "], ["the challenge itself", c.flow.blob.code_challenge]]) {
    const r = await exchange(w, c.code, { code_verifier: v });
    say(isGrant(r), label + " is refused: invalid_grant", r.text);
  }
  const missing = await exchange(w, c.code, { code_verifier: undefined });
  say(missing.status === 400 && missing.json.error === "invalid_request", "no verifier: invalid_request", missing.text);
  const row = conn(w, c.connectionId);
  say(row.exchanged_at === null && row.revoked_at === null && row.token_gen === 0 && connectorWrites(w).filter((q) => /exchanged_at = \?/.test(q) || /revoked_at = \?, revoked_reason/.test(q) && /AND id = \?/.test(q)).length === 0 && !w.ns.stateRows("mcpb:biz_1").some((x) => x.name.indexOf("mcp_use:code:") === 0), "the code is unused and the connection unchanged", row);
  const r = await exchange(w, c.code);
  say(r.status === 200, "and the right verifier still works afterwards", r.status);
});

await named("code_wrong_client_refused", async (say) => {
  const w = world();
  const c = await connectToCode(w, w.A.token);
  const calls = w.ns.calls.length, st = w.d.statements.length;
  for (const id of ["https://evil.example/app", CLIENT_ID + "/", "claude-code"]) {
    const r = await exchange(w, c.code, { client_id: id });
    say(isGrant(r), "client id " + id + " is refused: invalid_grant", r.text);
  }
  const r = await exchange(w, c.code, { client_id: undefined });
  say(r.status === 400 && r.json.error === "invalid_request", "no client id: invalid_request");
  say(w.ns.calls.length === calls && w.d.statements.length === st, "no object call and no statement");
});

await named("code_wrong_redirect_refused", async (say) => {
  const w = world();
  const c = await connectToCode(w, w.A.token);
  const calls = w.ns.calls.length, st = w.d.statements.length;
  for (const uri of ["https://evil.example/cb", REDIRECT + "/x", "http://localhost:1234/cb", "https://claude.com/api/mcp/auth_callback"]) {
    const r = await exchange(w, c.code, { redirect_uri: uri });
    say(isGrant(r), "return address " + uri + " is refused: invalid_grant", r.text);
  }
  say(w.ns.calls.length === calls && w.d.statements.length === st, "no object call and no statement");
  w.d.raw.prepare("UPDATE ai_connections SET redirect_uri = 'https://evil.example/cb' WHERE id = ?").run(c.connectionId);
  let r = await exchange(w, c.code);
  say(isGrant(r) && conn(w, c.connectionId).exchanged_at === null, "a stored return address that is not the constant is refused", r.text);
  w.d.raw.prepare("UPDATE ai_connections SET redirect_uri = ?, resource = 'https://other.example/mcp' WHERE id = ?").run(REDIRECT, c.connectionId);
  r = await exchange(w, c.code);
  say(isGrant(r) && conn(w, c.connectionId).exchanged_at === null, "a stored resource that is not this connector is refused", r.text);
});

await named("code_expired_refused_without_database", async (say) => {
  const w = world();
  const c = await connectToCode(w, w.A.token);
  const calls = w.ns.calls.length, st = w.d.statements.length;
  clock.now += 91000;
  const r = await exchange(w, c.code);
  clock.now -= 91000;
  say(isGrant(r) && w.ns.calls.length === calls && w.d.statements.length === st, "a code 91 seconds old: invalid_grant with no object call and no statement", { text: r.text, calls: w.ns.calls.length - calls });
  for (const [label, text] of [["a forged code", c.code.slice(0, -2) + (c.code.slice(-2, -1) === "A" ? "B" : "A") + c.code.slice(-1)], ["a ticket as the code", c.approval.ticket], ["an access token as the code", await credential({ connectionId: c.connectionId })], ["text that is no credential", "abc"]]) {
    const x = await exchange(w, text);
    say(isGrant(x) && w.ns.calls.length === calls && w.d.statements.length === st, label + ": invalid_grant, nothing touched", x.text);
  }
});

await named("code_replay_revokes_connection_and_raises_generation", async (say) => {
  const { w, c, tokens } = await connected();
  say((await mcp(w, tokens.access_token)).status === 200 && w.ns.gen("mcpb:biz_1", c.connectionId) === 1, "(the first exchange works)");
  const r = await exchange(w, c.code);
  const row = conn(w, c.connectionId);
  say(isGrant(r) && r.text.indexOf("apxai_") === -1, "the same code a second time: invalid_grant and no token", r.text);
  say(row.revoked_at !== null && row.revoked_reason === "code_replay" && row.token_gen === 2, "the connection is revoked and its generation raised in D1", row);
  say(w.ns.gen("mcpb:biz_1", c.connectionId) === 2, "and then in the object");
  say((await mcp(w, tokens.access_token)).status === 401 && isGrant(await refresh(w, tokens.refresh_token)), "the tokens of the first exchange no longer work");
  const again = await exchange(w, c.code);
  say(isGrant(again) && conn(w, c.connectionId).token_gen === 2 && w.ns.gen("mcpb:biz_1", c.connectionId) === 2, "a third use changes nothing more");
});

await named("code_exchange_batch_order_connection_update_last", async (say) => {
  const w = world();
  const c = await connectToCode(w, w.A.token);
  const st = w.d.statements.length, batches = w.d.batches.length;
  await exchange(w, c.code);
  const S = mod.MCP_STATEMENTS;
  const ran = connectorStatements(w, st);
  const at = ran.indexOf(S.exchangeActivate);
  say(w.d.batches.length === batches + 1 && w.d.batches[batches] === 4, "the exchange is ONE batch of four statements", w.d.batches.slice(batches));
  say(at >= 0 && JSON.stringify(ran.slice(at, at + 4)) === JSON.stringify([S.exchangeActivate, S.exchangeRevokeOthers, S.exchangeEndOthers, S.exchangeFinish]), "in this order: the assistant row active, the other connections revoked, the other assistant rows ended, and LAST the connection update", ran.slice(at, at + 4).map((q) => q.slice(0, 40)));
  const guard = "EXISTS (SELECT 1 FROM ai_connections WHERE id = ? AND client_id = ? AND revoked_at IS NULL AND exchanged_at IS NULL LIMIT 1)";
  say([S.exchangeActivate, S.exchangeRevokeOthers, S.exchangeEndOthers].every((q) => q.indexOf(guard) !== -1) && S.exchangeFinish.indexOf("EXISTS") === -1, "every statement but the last carries the guard");
  say(/^UPDATE ai_connections SET exchanged_at = \?, token_gen = \(SELECT COALESCE\(MAX\(token_gen\), 0\) \+ 1 FROM ai_connections WHERE client_id = \? LIMIT 1\) WHERE id = \? AND client_id = \? AND revoked_at IS NULL AND exchanged_at IS NULL/.test(S.exchangeFinish), "the last statement is the connection update of the design", S.exchangeFinish);
  say(ran.slice(0, at).every((q) => /^SELECT/.test(q)), "nothing is written before the batch", ran.slice(0, at).filter((q) => !/^SELECT/.test(q)));
});

await named("code_exchange_ends_older_connection_in_same_batch", async (say) => {
  const { w, c, tokens } = await connected();
  const second = await connectToCode(w, w.A.token);
  say((await mcp(w, tokens.access_token)).status === 200 && conn(w, c.connectionId).revoked_at === null, "an approval that is completed but not redeemed changes nothing for the live connection");
  const batches = w.d.batches.length;
  const r = await exchange(w, second.code);
  const oldRow = conn(w, c.connectionId), newRow = conn(w, second.connectionId);
  say(r.status === 200 && w.d.batches.length === batches + 1, "the second exchange succeeds in one batch", r.status);
  say(oldRow.revoked_at === newRow.exchanged_at && oldRow.revoked_reason === "replaced" && oldRow.token_gen === 2 && aiUser(w, c.connectionId).status === "ended", "the older connection is revoked and its assistant row ended, at the same moment", oldRow);
  say(newRow.token_gen === 3 && JSON.stringify(w.ns.gens("mcpb:biz_1")) === JSON.stringify(Object.fromEntries([["mcp_gen:" + c.connectionId, 2], ["mcp_gen:" + second.connectionId, 3]].sort())) && aiUser(w, second.connectionId).status === "active", "the new generation is above every older one, in D1 and in the object", [newRow.token_gen, w.ns.gens("mcpb:biz_1")]);
  say((await mcp(w, tokens.access_token)).status === 401 && isGrant(await refresh(w, tokens.refresh_token)), "the older tokens stop working");
  say((await mcp(w, r.json.access_token)).status === 200, "the new access token works");
  say(w.d.all("SELECT COUNT(*) AS n FROM ai_connections WHERE client_id = 'biz_1' AND revoked_at IS NULL")[0].n === 1 && w.d.all("SELECT COUNT(*) AS n FROM ai_users WHERE client_id = 'biz_1' AND status <> 'ended'")[0].n === 1, "the business has one live connection and one assistant row that is not ended");
});

await named("code_exchange_on_revoked_connection_refused", async (say) => {
  const w = world();
  const c = await connectToCode(w, w.A.token);
  w.d.raw.prepare("UPDATE ai_connections SET revoked_at = '2026-12-07T14:00:00.000Z', revoked_reason = 'test' WHERE id = ?").run(c.connectionId);
  const st = w.d.statements.length;
  const r = await exchange(w, c.code);
  say(isGrant(r) && conn(w, c.connectionId).exchanged_at === null && connectorWrites(w, st).length === 0, "a code of a revoked connection: invalid_grant and nothing written", r.text);
  const other = world();
  const c2 = await connectToCode(other, other.A.token);
  const forged = await mod.mcpSign({ kind: "c", expiry: nowSeconds() + 90, businessId: "biz_2", connectionId: c2.connectionId, generation: 0 }, KEY);
  const r2 = await exchange(other, forged);
  say(isGrant(r2) && conn(other, c2.connectionId).exchanged_at === null, "a code that names another business than the connection's finds no row: invalid_grant");
});

await named("code_owner_check_fails_refused", async (say) => {
  const breaks = [
    ["the business was turned off", (w) => w.d.raw.prepare("INSERT INTO client_access_off (client_id, off_at, off_by, source) VALUES ('biz_1', '2026-12-07T14:59:00.000Z', 'staff', 'staff')").run()],
    ["the business was archived", (w) => w.d.raw.prepare("UPDATE clients SET archived = 1 WHERE id = 'biz_1'").run()],
    ["the owner's login was switched off", (w) => w.d.raw.prepare("INSERT INTO client_login_off (username, client_id, off_at, off_by) VALUES ('owner1', 'biz_1', '2026-12-07T14:59:00.000Z', 'staff')").run()],
    ["the business was off and on again after the approval", (w) => w.d.raw.prepare("INSERT INTO client_access_history (id, client_id, action, at, by, source) VALUES ('h1', 'biz_1', 'off', '2099-01-01T00:00:00.000Z', 'staff', 'staff')").run()]
  ];
  for (const [label, breakIt] of breaks) {
    const w = world();
    const c = await connectToCode(w, w.A.token);
    breakIt(w);
    const r = await exchange(w, c.code);
    const row = conn(w, c.connectionId);
    say(isGrant(r) && row.exchanged_at === null, "when " + label + ": invalid_grant, no token", r.text);
    say(row.revoked_at !== null && row.revoked_reason === "owner_check" && Object.keys(w.ns.gens("mcpb:biz_1")).length === 0, "when " + label + ": the connection is revoked (a confirmed refusal) and the object is not moved", row);
  }
  const w = world();
  const c = await connectToCode(w, w.A.token);
  w.d.throwsOn = /FROM client_logins/;
  const r = await exchange(w, c.code);
  say(isUnavailable(r) && conn(w, c.connectionId).revoked_at === null && conn(w, c.connectionId).exchanged_at === null, "a read that FAILS is UNAVAILABLE and revokes nothing", r.text);
  w.d.throwsOn = null;
  say((await exchange(w, c.code)).status === 200, "and the code still works once the database is back");
});

await named("refresh_rotates", async (say) => {
  const { w, c, tokens } = await connected();
  clock.now += 5000;
  const calls = w.ns.calls.length;
  const r = await refresh(w, tokens.refresh_token);
  say(r.status === 200 && JSON.stringify(Object.keys(r.json)) === JSON.stringify(["access_token", "token_type", "expires_in", "refresh_token", "scope"]) && r.json.expires_in === 600 && r.json.token_type === "Bearer" && r.json.scope === "apex", "200 with a new access token and a new refresh token", r.text.slice(0, 100));
  say(r.json.refresh_token !== tokens.refresh_token && r.json.access_token !== tokens.access_token, "both are new");
  const f = await mod.mcpVerify(r.json.refresh_token, [KEY], "r", nowSeconds()), a = await mod.mcpVerify(r.json.access_token, [KEY], "a", nowSeconds());
  say(f.ok && f.generation === 1 && f.connectionId === c.connectionId && f.expiry === nowSeconds() + 30 * 86400 && a.ok && a.generation === 1 && a.expiry === nowSeconds() + 600, "the same connection and the SAME generation: a rotation does not raise it", [f, a]);
  say(w.ns.gen("mcpb:biz_1", c.connectionId) === 1 && conn(w, c.connectionId).token_gen === 1, "the generation did not move, in the object or in D1");
  const rows = Object.fromEntries(w.ns.stateRows("mcpb:biz_1").map((x) => [x.name, x.v]));
  say(rows["mcp_refresh:" + c.connectionId] === sha256(r.json.refresh_token) && rows["mcp_refresh_prev:" + c.connectionId] === sha256(tokens.refresh_token), "the object holds the hash of the new token as current and of the old one as previous");
  const names = w.ns.calls.slice(calls).map((x) => x.method + " " + String(x.args[0]).split(":")[0]);
  // Run 3 (G5): the business count is mcpCall, and the rows are added afterwards.
  say(JSON.stringify(names) === JSON.stringify(["mcpCall " + today(), "mcpCount mcp_calls", "mcpRotate 1", "mcpAddRows " + today(), "mcpAddRowsGlobal biz_1"]) && w.ns.calls[calls].args[2] === 1, "object calls: the business count WITH the generation, the global count, the rotation; then the rows are added", names);
  say((await mcp(w, r.json.access_token)).status === 200 && (await mcp(w, tokens.access_token)).status === 200, "the new access token works, and the old one until it expires");
  const next = await refresh(w, r.json.refresh_token);
  say(next.status === 200, "the new refresh token rotates again", next.status);
  clock.now -= 5000;
});

await named("refresh_writes_no_d1_row", async (say) => {
  const { w, tokens } = await connected();
  const st = w.d.statements.length;
  const before = JSON.stringify([w.d.all("SELECT * FROM ai_connections"), w.d.all("SELECT * FROM ai_users"), w.d.all("SELECT * FROM ai_auth_requests"), w.d.all("SELECT * FROM ai_action_log")]);
  const r = await refresh(w, tokens.refresh_token);
  say(r.status === 200 && w.d.statements.slice(st).every((q) => /^\s*SELECT/i.test(q)), "a refresh runs only SELECT statements", w.d.statements.slice(st).filter((q) => !/^\s*SELECT/i.test(q)));
  say(JSON.stringify([w.d.all("SELECT * FROM ai_connections"), w.d.all("SELECT * FROM ai_users"), w.d.all("SELECT * FROM ai_auth_requests"), w.d.all("SELECT * FROM ai_action_log")]) === before, "no row of the connector changed");
  say(connectorStatements(w, st).length <= 3 && w.logs.length === 0 && allLogs.filter((l) => /^mcp_rows /.test(l)).length > 0, "at most three statements, and its mcp_rows line was written", connectorStatements(w, st).length);
});

await named("refresh_two_at_once_one_wins_other_429", async (say) => {
  const { w, c, tokens } = await connected();
  const [a, b] = await Promise.all([refresh(w, tokens.refresh_token), refresh(w, tokens.refresh_token)]);
  const won = [a, b].filter((r) => r.status === 200), lost = [a, b].filter((r) => r.status === 429);
  say(won.length === 1 && lost.length === 1, "one of two refreshes sent at once wins and the other gets 429", [a.status, b.status]);
  say(lost.length === 1 && lost[0].text === '{"error":"temporarily_unavailable"}' && lost[0].headers.get("Retry-After") === "5" && lost[0].headers.get("Cache-Control") === "no-store", "the loser: temporarily_unavailable with Retry-After 5", lost[0] && lost[0].text);
  say(conn(w, c.connectionId).revoked_at === null && w.ns.gen("mcpb:biz_1", c.connectionId) === 1, "nothing is revoked");
  say(won.length === 1 && (await refresh(w, won[0].json.refresh_token)).status === 200, "and the winner's new token works");
});

await named("refresh_just_rotated_changes_nothing", async (say) => {
  const { w, c, tokens } = await connected();
  const first = await refresh(w, tokens.refresh_token);
  const snapshot = () => JSON.stringify([w.ns.rows("mcpb:biz_1").filter((x) => x.kind.indexOf("mcp_gen") === 0), w.ns.stateRows("mcpb:biz_1"), conn(w, c.connectionId)]);
  const before = snapshot();
  clock.now += 59000;
  const r = await refresh(w, tokens.refresh_token);
  say(r.status === 429 && r.text === '{"error":"temporarily_unavailable"}' && snapshot() === before, "the token just replaced, 59 seconds later: 429 and NOTHING changes", r.text);
  say((await refresh(w, first.json.refresh_token)).status === 200, "the current token still rotates afterwards");
  clock.now -= 59000;
});

await named("refresh_old_token_revokes", async (say) => {
  const { w, c, tokens } = await connected();
  const first = await refresh(w, tokens.refresh_token);
  const second = await refresh(w, first.json.refresh_token);
  say(second.status === 200, "(two rotations)");
  const r = await refresh(w, tokens.refresh_token);
  const row = conn(w, c.connectionId);
  say(isGrant(r), "the first token after a second rotation: invalid_grant", r.text);
  say(row.revoked_at !== null && row.revoked_reason === "refresh_reuse" && row.token_gen === 2 && w.ns.gen("mcpb:biz_1", c.connectionId) === 2, "the connection is revoked and the generation raised, D1 and the object", row);
  say((await mcp(w, second.json.access_token)).status === 401 && isGrant(await refresh(w, second.json.refresh_token)), "the newest tokens stop working too: the owner connects again");
  const lost = await connected();
  const f = await refresh(lost.w, lost.tokens.refresh_token);
  clock.now += 61000;
  const late = await refresh(lost.w, lost.tokens.refresh_token);
  say(f.status === 200 && isGrant(late) && conn(lost.w, lost.c.connectionId).revoked_at !== null, "THE LOST ANSWER WINDOW: the replaced token offered again after 60 seconds is old and revokes", late.text);
  clock.now -= 61000;
});

await named("refresh_after_revoke_refused", async (say) => {
  const { w, c, tokens } = await connected();
  w.d.raw.prepare("UPDATE ai_connections SET revoked_at = '2026-12-07T15:00:01.000Z', revoked_reason = 'test' WHERE id = ?").run(c.connectionId);
  const st = w.d.statements.length;
  const r = await refresh(w, tokens.refresh_token);
  say(isGrant(r) && connectorWrites(w, st).length === 0, "a refresh for a revoked connection: invalid_grant, nothing written (the object still held the old generation)", r.text);
  say(!w.ns.stateRows("mcpb:biz_1").some((x) => x.name.indexOf("mcp_refresh_prev") === 0), "and no rotation happened");
  const other = await connected();
  other.w.d.raw.prepare("INSERT INTO client_login_off (username, client_id, off_at, off_by) VALUES ('owner1', 'biz_1', '2026-12-07T15:00:01.000Z', 'staff')").run();
  const r2 = await refresh(other.w, other.tokens.refresh_token);
  const row = conn(other.w, other.c.connectionId);
  say(isGrant(r2) && row.revoked_at !== null && row.revoked_reason === "owner_check" && other.w.ns.gen("mcpb:biz_1", other.c.connectionId) === 2, "a refresh whose owner check is refused revokes the connection and raises the generation", row);
});

// Run 3 (F2): the refresh grant goes through the net too.
await named("refresh_over_net_pauses_business", async (say) => {
  const knob = { rows: undefined };
  const { w, tokens } = await connected({ db: { rowsRead: (sql) => (sql === mod.MCP_STATEMENTS.peopleOfLogin ? knob.rows : undefined) } });
  const cb = await connectToCode(w, w.B.token);
  const tb = (await exchange(w, cb.code)).json;
  say(w.W.MCP_LIMITS.rowsPerCall === 200, "(the net is 200 rows for one call)");
  knob.rows = 201;
  const r = await refresh(w, tokens.refresh_token);
  knob.rows = undefined;
  say(r.status === 200, "the refresh that measured 201 rows is still answered", r.status);
  say(w.ns.rows("mcpb:biz_1").some((x) => x.kind === "mcp_paused:" + today()), "a refresh whose measured rows read is over rowsPerCall pauses the business", w.ns.rows("mcpb:biz_1"));
  const isBusy = (x) => x.status === 429 && x.text === '{"error":"busy","message":"Apex is paused for your business for now. Try again in about ten minutes, or tomorrow."}';
  say(isBusy(await refresh(w, r.json.refresh_token)) && isBusy(await mcp(w, r.json.access_token)), "the next refresh and the next /mcp call of that business answer BUSY");
  w.W.MCP_REFUSED.clear();
  say(isBusy(await refresh(w, r.json.refresh_token)) && isBusy(await mcp(w, r.json.access_token)), "also when the memory of this running copy is empty (the object holds the pause)");
  say(!w.ns.rows("mcpb:biz_2").some((x) => /^mcp_paused:/.test(x.kind)) && (await mcp(w, tb.access_token)).status === 200 && (await refresh(w, tb.refresh_token)).status === 200, "another business is not touched: its call and its refresh work");
  const knob2 = { on: false };
  const w2 = await connected({ db: { rowsRead: (sql) => (knob2.on ? (sql === mod.MCP_STATEMENTS.peopleOfLogin ? 200 : 0) : undefined) } });
  knob2.on = true;
  say((await refresh(w2.w, w2.tokens.refresh_token)).status === 200, "(a refresh that read exactly 200 rows is answered)");
  say(!w2.w.ns.rows("mcpb:biz_1").some((x) => /^mcp_paused:/.test(x.kind)), "a refresh that read exactly 200 rows pauses nothing");
});

await named("refresh_stale_generation_no_database", async (say) => {
  const { w, c, tokens } = await connected();
  const second = await connectToCode(w, w.A.token);
  await exchange(w, second.code);
  const st = w.d.statements.length, calls = w.ns.calls.length;
  let r = await refresh(w, tokens.refresh_token);
  say(isGrant(r) && w.d.statements.length === st && w.ns.calls.length === calls + 1, "a refresh token of an old generation: invalid_grant with one object call and no statement", { text: r.text, calls: w.ns.calls.length - calls });
  r = await refresh(w, tokens.refresh_token);
  say(isGrant(r) && w.d.statements.length === st && w.ns.calls.length === calls + 1, "the second time: no object call either (remembered)", w.ns.calls.length - calls);
  say(conn(w, c.connectionId).revoked_reason === "replaced", "(its connection was replaced)");
});

await named("access_token_as_refresh_refused", async (say) => {
  const { w, c, tokens } = await connected();
  const st = w.d.statements.length, calls = w.ns.calls.length;
  for (const [label, t] of [["the access token", tokens.access_token], ["a code", c.code], ["a forged refresh token", tokens.refresh_token.slice(0, -2) + (tokens.refresh_token.slice(-2, -1) === "A" ? "B" : "A") + tokens.refresh_token.slice(-1)], ["an expired refresh token", await credential({ kind: "r", connectionId: c.connectionId, generation: 1, expiry: nowSeconds() - 1 })]]) {
    const r = await refresh(w, t);
    say(isGrant(r), label + " offered as a refresh token: invalid_grant", r.text);
  }
  const wrongClient = await refresh(w, tokens.refresh_token, { client_id: "https://evil.example/app" });
  const noToken = await refresh(w, undefined);
  say(isGrant(wrongClient) && noToken.status === 400 && noToken.json.error === "invalid_request", "a wrong client id: invalid_grant; no token: invalid_request");
  say(w.d.statements.length === st && w.ns.calls.length === calls, "no object call and no statement for any of them");
  say((await refresh(w, tokens.refresh_token)).status === 200, "and the real refresh token still works");
});

await named("refresh_as_access_refused", async (say) => {
  const { w, tokens } = await connected();
  const st = w.d.statements.length, calls = w.ns.calls.length;
  const r = await mcp(w, tokens.refresh_token);
  say(r.status === 401 && w.d.statements.length === st && w.ns.calls.length === calls, "a refresh token on /mcp: 401, nothing touched", r.status);
});

await named("object_throws_no_token_issued", async (say) => {
  for (const method of ["mcpUseOnce", "mcpStartFamily"]) {
    const w = world();
    const c = await connectToCode(w, w.A.token);
    const ns = w.ns, realGet = ns.get;
    ns.get = function (name) { const face = realGet(name); face[method] = async function () { ns.calls.push({ name: name, method: method, args: [] }); throw new Error("DO down"); }; return face; };
    const r = await exchange(w, c.code);
    say(isUnavailable(r) && r.text.indexOf("apxai_") === -1, "when " + method + " throws in the exchange: UNAVAILABLE and no token", r.text);
    const row = conn(w, c.connectionId);
    if (method === "mcpUseOnce") { say(row.exchanged_at === null && row.revoked_at === null, "nothing was written when the single use check failed", row); }
    else { say(row.revoked_at !== null && row.revoked_reason === "family_failed" && ns.calls.every((x) => x.method !== "mcpBumpGen"), "the new connection is revoked in D1, without a bump: the owner connects again", row); }
  }
  const { w, c, tokens } = await connected();
  const ns = w.ns, realGet = ns.get;
  ns.get = function (name) { const face = realGet(name); face.mcpRotate = async function () { throw new Error("DO down"); }; return face; };
  const r = await refresh(w, tokens.refresh_token);
  say(isUnavailable(r) && r.text.indexOf("apxai_") === -1 && conn(w, c.connectionId).revoked_at === null, "when mcpRotate throws in a refresh: UNAVAILABLE, no token, nothing revoked", r.text);
  const down = await connected();
  down.w.ns.get = function () { throw new Error("DO down"); };
  const r2 = await refresh(down.w, down.tokens.refresh_token);
  say(isUnavailable(r2), "when the counter itself is down: UNAVAILABLE", r2.text);
});

await named("a_revoke_of_an_unexchanged_connection_leaves_the_live_one_working", async (say) => {
  const { w, c, tokens } = await connected();
  const second = await connectToCode(w, w.A.token);
  // Two uses of the new code at almost the same moment: the object already holds its hash.
  await w.ns.direct("mcpb:biz_1").mcpUseOnce("code:" + sha256(second.code), 90, clock.now);
  const r = await exchange(w, second.code);
  const row = conn(w, second.connectionId);
  say(isGrant(r) && row.revoked_at !== null && row.revoked_reason === "code_replay" && row.exchanged_at === null, "the unexchanged connection is revoked", row);
  say(JSON.stringify(w.ns.gens("mcpb:biz_1")) === JSON.stringify({ ["mcp_gen:" + c.connectionId]: 1 }) && w.ns.calls.every((x) => x.method !== "mcpBumpGen"), "the object's generation does not move");
  say((await mcp(w, tokens.access_token)).status === 200 && (await refresh(w, tokens.refresh_token)).status === 200 && conn(w, c.connectionId).revoked_at === null, "the live connection keeps working");
});

await named("start_family_answering_another_generation_revokes_and_returns_no_token", async (say) => {
  const w = world();
  const c = await connectToCode(w, w.A.token);
  await w.ns.direct("mcpb:biz_1").mcpSetGen(9);
  const r = await exchange(w, c.code);
  const row = conn(w, c.connectionId);
  say(isUnavailable(r) && r.text.indexOf("apxai_") === -1, "the object answers generation 9 for a connection of generation 1: UNAVAILABLE, no token", r.text);
  say(row.revoked_at !== null && row.revoked_reason === "family_failed" && w.ns.gen("mcpb:biz_1") === 9 && !w.ns.stateRows("mcpb:biz_1").some((x) => x.name.indexOf("mcp_refresh") === 0), "the new connection is revoked in D1, the object is not bumped and holds no refresh hash", row);
  const again = await connectToCode(w, w.A.token);
  await exchange(w, again.code);
  const third = await connectToCode(w, w.A.token);
  const r3 = await exchange(w, third.code);
  say(r3.status === 200 || isUnavailable(r3), "(connecting again moves the generation of D1 up towards the object's)");
});

await named("generation_is_raised_d1_first_then_the_object", async (say) => {
  const { w, c, tokens } = await connected();
  const first = await refresh(w, tokens.refresh_token);
  const second = await refresh(w, first.json.refresh_token);
  const ns = w.ns, realGet = ns.get;
  let d1AtBump = null;
  ns.get = function (name) { const face = realGet(name); face.mcpBumpGen = async function () { d1AtBump = conn(w, c.connectionId); throw new Error("DO down"); }; return face; };
  const r = await refresh(w, tokens.refresh_token);
  say(isGrant(r) && d1AtBump !== null && d1AtBump.revoked_at !== null && d1AtBump.token_gen === 2, "when the object step is reached, D1 is already revoked and raised", d1AtBump);
  say(conn(w, c.connectionId).token_gen === 2 && w.ns.gen("mcpb:biz_1", c.connectionId) === 1, "the object step threw: D1 is raised, the object is not");
  ns.get = realGet;
  say((await mcp(w, second.json.access_token)).status === 401, "and the next call is still refused, by the check in D1");
  say(isGrant(await refresh(w, second.json.refresh_token)), "a refresh too");
});

// ---- only hashes are stored, anywhere
{
  let values = 0, found = [];
  for (const w of worlds) {
    for (const table of ["ai_users", "ai_connections", "ai_auth_requests", "ai_action_log"]) {
      for (const row of w.d.all("SELECT * FROM " + table)) { for (const k of Object.keys(row)) { values++; if (String(row[k]).indexOf("apxai_") !== -1) { found.push(table + "." + k); } } }
    }
    for (const name of w.ns.names()) {
      for (const row of w.ns.rows(name).concat(w.ns.stateRows(name))) { for (const k of Object.keys(row)) { values++; if (String(row[k]).indexOf("apxai_") !== -1) { found.push(name + "." + k); } } }
    }
  }
  ok(values > 2000 && found.length === 0, "the object and D1 hold only hashes: a scan of " + values + " stored values finds no apxai_", found.slice(0, 5));
  // Run 3 (H1, H3) changed this rule: a failed counter and the first refusal of
  // a paused business each send one urgent alert, through the app's alert
  // path (one support_tickets insert). Nothing else writes outside ai_ tables.
  const fixedAlert = /^Apex Claude connector: (a counter object failed at UTC hour \d{4}-\d{2}-\d{2}T\d{2}\. Connector requests may be answered unavailable until it works again\.|business biz_[12] reached its daily pause \(more than 200 rows read in one call\) limit for \d{4}-\d{2}-\d{2}\. Only this business is refused until the limit resets\.)$/;
  ok(worlds.every((w) => w.d.foreignWritesButAlerts().length === 0 && w.d.alerts().length <= 1 && w.d.alerts().every((t) => fixedAlert.test(t))), "no INSERT, UPDATE or DELETE on a table that does not start with ai_, the one ticket of a fixed urgent alert apart", worlds.map((w) => w.d.alerts()).filter((a) => a.length));
}
ok(seen.length > 60 && seen.every((r) => r.status >= 200 && r.status < 500 && !r.thrown && r.status !== 302 && r.cookies.length === 0), "none of the " + seen.length + " token answers is 5xx, a redirect or carries a cookie", [...new Set(seen.map((r) => r.status))]);
ok(seen.every((r) => [200, 400, 413, 429].indexOf(r.status) !== -1 && r.headers.get("Cache-Control") === "no-store"), "every token answer is 200, 400, 413 or 429 and no-store", [...new Set(seen.map((r) => r.status))]);
ok(allLogs.every((l) => /^(mcp_[a-z_]+ [A-Za-z]*|mcp_rows \d+ \d+ \d+)$/.test(l)) && allLogs.every((l) => l.indexOf("apxai_") === -1 && l.indexOf(KEY) === -1), "every log line is a fixed word with an error name or the mcp_rows line, and none holds a credential or the key", allLogs.filter((l) => !/^(mcp_[a-z_]+ [A-Za-z]*|mcp_rows \d+ \d+ \d+)$/.test(l)).slice(0, 4));

T.done();
