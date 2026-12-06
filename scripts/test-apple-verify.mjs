// Phase S7: the Apple signed message verifier (appleVerifyJws). The REAL function from the Worker file,
// run on a TEST chain (root, intermediate, leaf) built in scripts/fixtures/apple-pki.mjs. The test root is
// passed in as a function argument, never by environment variable. Nothing real is called.
//
//   node scripts/test-apple-verify.mjs
import { loadWorker } from "./fixtures/flow-world.mjs";
import { buildChain, signJws, newKey, OID_LEAF, OID_INTERMEDIATE, oid } from "./fixtures/apple-pki.mjs";

let fail = 0;
const ok = (c, m, d) => { console.log((c ? "PASS  " : "FAIL  ") + m + (c ? "" : (d ? "  -> " + d : ""))); if (!c) { fail++; process.exitCode = 1; } };
console.error = function () {};
const W = loadWorker();
const DAY = 86400000, NOW = Date.now();
const PAY = { notificationType: "SUBSCRIBED", data: { bundleId: "com.test.app" } };

const chain = buildChain();
const run = async (jws, pinned, now) => W.appleVerifyJws(jws, pinned === undefined ? chain.fingerprint : pinned, now);
ok(typeof W.appleVerifyJws === "function", "appleVerifyJws exists in the Worker file");

{
  const r = await run(signJws(PAY, chain));
  ok(r && r.ok === true && r.payload.notificationType === "SUBSCRIBED" && r.header.alg === "ES256", "a good chain and a good signature: accepted, payload returned", JSON.stringify(r));
  const noColons = chain.fingerprint.replace(/:/g, "").toLowerCase();
  const r2 = await run(signJws(PAY, chain), noColons);
  ok(r2.ok === true, "the pin may be written without colons and in any case", JSON.stringify(r2));
}
{
  const r = await W.appleVerifyJws(signJws(PAY, chain));
  ok(r.ok === false, "with no test root given the pinned Apple Root CA G3 is used: a test chain is refused", JSON.stringify(r));
  const other = buildChain();
  ok((await run(signJws(PAY, chain), other.fingerprint)).ok === false, "a different root fingerprint is refused");
  ok((await run(signJws(PAY, chain), "00:11")).ok === false, "a pin that is too short is refused");
  ok((await run(signJws(PAY, chain), "")).ok === false, "an empty pin is refused (never the same as no pin)");
}
// the pinned constant is Apple Root CA G3 exactly as the prompt gives it
{
  const src = (await import("node:fs")).readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  ok(src.indexOf('"63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79"') !== -1, "the Apple Root CA G3 pin (SHA-256) is in the Worker, as given");
  ok(!/process\.env|env\.APPLE_ROOT|APPLE_TEST_ROOT/.test(src), "no environment variable can set a root");
}
// the header
{
  const bad = (label, jws, pinned) => run(jws, pinned).then((r) => ok(r.ok === false, label, JSON.stringify(r)));
  await bad("alg RS256 is refused", signJws(PAY, chain, { header: { alg: "RS256" } }));
  await bad("alg none is refused", signJws(PAY, chain, { header: { alg: "none" } }));
  await bad("no x5c is refused", signJws(PAY, chain, { header: { x5c: null } }));
  await bad("two certificates are refused", signJws(PAY, chain, { header: { x5c: chain.x5c.slice(0, 2) } }));
  await bad("four certificates are refused", signJws(PAY, chain, { header: { x5c: chain.x5c.concat([chain.x5c[2]]) } }));
  await bad("x5c not an array is refused", signJws(PAY, chain, { header: { x5c: chain.x5c.join(",") } }));
  await bad("a certificate that is not base64 is refused", signJws(PAY, chain, { header: { x5c: [chain.x5c[0], "!!!", chain.x5c[2]] } }));
  await bad("a certificate that is not a certificate is refused", signJws(PAY, chain, { header: { x5c: [chain.x5c[0], chain.x5c[1], Buffer.from("not a cert").toString("base64")] } }));
  await bad("not three parts", "a.b");
  await bad("empty", "");
  await bad("not a string", 12);
  await bad("an enormous message is refused", "a".repeat(40000) + ".b.c");
  await bad("payload that is not JSON is refused", signJws("not json", chain));
}
// the signature
{
  const good = signJws(PAY, chain);
  const [h, p, s] = good.split(".");
  const flip = (x) => x.slice(0, -2) + (x.slice(-2) === "AA" ? "BB" : "AA");
  ok((await run(h + "." + p + "." + flip(s))).ok === false, "a changed signature is refused");
  const p2 = Buffer.from(JSON.stringify({ notificationType: "REFUND", data: {} })).toString("base64url");
  ok((await run(h + "." + p2 + "." + s)).ok === false, "a changed payload is refused");
  ok((await run(h + "." + p + "." + s.slice(0, 20))).ok === false, "a short signature is refused");
  ok((await run(h + "." + p + ".")).ok === false, "an empty signature is refused");
  const k = newKey();
  ok((await run(signJws(PAY, chain, { key: k.privateKey }))).ok === false, "a signature from a key that is not the leaf's is refused");
  ok((await run(signJws(PAY, chain, { sigBytes: Buffer.alloc(64) }))).ok === false, "a signature of 64 zero bytes is refused");
}
// the chain
{
  const test = async (label, c, pinned) => { const r = await W.appleVerifyJws(signJws(PAY, c), pinned || c.fingerprint); ok(r.ok === false, label, JSON.stringify(r)); };
  const wrong = newKey();
  await test("a leaf not signed by the intermediate is refused", buildChain({ leafSignKey: wrong.privateKey }));
  await test("an intermediate not signed by the root is refused", buildChain({ interSignKey: wrong.privateKey }));
  await test("an intermediate that is not a CA is refused", buildChain({ interCa: false }));
  await test("a root that is not a CA is refused", buildChain({ rootCa: false }));
  await test("a leaf that is a CA is refused", buildChain({ leafCa: true }));
  const old = { notBefore: new Date(NOW - 400 * DAY), notAfter: new Date(NOW - 10 * DAY) };
  const future = { notBefore: new Date(NOW + 10 * DAY), notAfter: new Date(NOW + 400 * DAY) };
  await test("an expired leaf is refused", buildChain({ leafDates: old }));
  await test("an expired intermediate is refused", buildChain({ interDates: old }));
  await test("an expired root is refused", buildChain({ rootDates: old }));
  await test("a leaf not valid yet is refused", buildChain({ leafDates: future }));
  await test("an intermediate not valid yet is refused", buildChain({ interDates: future }));
  await test("a root not valid yet is refused", buildChain({ rootDates: future }));
  await test("a leaf with no Apple marker extension is refused", buildChain({ leafMarkers: [] }));
  await test("an intermediate with no Apple marker extension is refused", buildChain({ interMarkers: [] }));
  await test("a leaf with the intermediate's marker only is refused", buildChain({ leafMarkers: [OID_INTERMEDIATE] }));
  await test("an intermediate with the leaf's marker only is refused", buildChain({ interMarkers: [OID_LEAF] }));
  await test("a marker that appears only as text inside the name, not as an extension, is refused", buildChain({ leafMarkers: [], leafCn: "1.2.840.113635.100.6.11.1" }));
  const okOld = buildChain({});
  const r = await W.appleVerifyJws(signJws(PAY, okOld), okOld.fingerprint, NOW + 500 * DAY);
  ok(r.ok === false, "the validity is checked at the time given: far in the future everything has expired");
  const r2 = await W.appleVerifyJws(signJws(PAY, okOld), okOld.fingerprint, NOW);
  ok(r2.ok === true, "and at the real time it is fine");
  // the same JWS with the chain order shuffled
  const shuffled = signJws(PAY, okOld, { header: { x5c: [okOld.x5c[1], okOld.x5c[0], okOld.x5c[2]] } });
  ok((await W.appleVerifyJws(shuffled, okOld.fingerprint)).ok === false, "a chain in the wrong order is refused");
  // a self contained forged chain: the attacker's own root, correctly built, but not the pinned one
  const forged = buildChain();
  ok((await W.appleVerifyJws(signJws(PAY, forged))).ok === false, "an attacker's own well built chain does not match the pinned Apple root");
}
console.log(fail ? "\n" + fail + " check(s) failed" : "\nall checks passed");
