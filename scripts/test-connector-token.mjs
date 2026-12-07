// T9. Apex connector for Claude: the token route (code exchange and refresh
// rotation), the four object methods behind it and the signed request blob.
// The real ClaudeBudget class runs behind a fake Durable Object namespace and
// requests go through the real router (handleFetch). No network, no
// production data, no real key.
//
//   node scripts/test-connector-token.mjs
import { createHash, createHmac } from "node:crypto";
import { KEY, mod, clock, today, makeNamespace, mcpFile, stripComments, workerSrc, makeChecker } from "./fixtures/connector-world.mjs";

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
  ok((credSrc.match(/subtle\.verify\(\s*"HMAC"/g) || []).length === 2, "credential.mjs checks both kinds of tag with crypto.subtle.verify");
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
  const a = workerSrc.indexOf("    async mcpBumpGen() {");
  const b = workerSrc.indexOf("\n}\n", a);
  const src = stripComments(workerSrc.slice(a, b));
  ok(a > 0 && ["async mcpBumpGen()", "async mcpUseOnce(name, ttlSeconds, now)", "async mcpStartFamily(gen, refreshHash, now)", "async mcpRotate(gen, presentedHash, newHash, now)"].every((n) => src.indexOf(n) !== -1), "the class holds mcpBumpGen, mcpUseOnce, mcpStartFamily and mcpRotate");
  ok(!/\bawait\b/.test(src), "none of the four methods awaits between its read and its write (each is atomic)");
  ok(!/\.check\(|\bcounts\b(?<!mcp_counts)|CLAUDE_BUDGET_LIMITS/.test(src), "none of them touches check(kind) or the counts table");
  const ns = makeNamespace();
  await ns.direct("u:someone:" + today()).check("other");
  ok(ns.state("u:someone:" + today()).sqlLog.every((q) => !/mcp_/.test(q)), "check(kind) never sees a connector table");
}

T.done();
