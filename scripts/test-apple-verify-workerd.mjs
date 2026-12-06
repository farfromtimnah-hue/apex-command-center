// Phase S7: the Apple verifier once in LOCAL workerd (the Workers runtime), through wrangler dev --local.
// Only the verifier block of worker/index.js is lifted out and served. Local only: no network, no account,
// nothing is deployed. The answers must match what Node gives for the same messages.
//
//   node scripts/test-apple-verify-workerd.mjs
// If wrangler is not installed this prints NOT RUN and exits 2 (it never reports a pass it did not earn).
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { loadWorker } from "./fixtures/flow-world.mjs";
import { buildChain, signJws, newKey, OID_LEAF, OID_INTERMEDIATE } from "./fixtures/apple-pki.mjs";

const probe = spawnSync("wrangler", ["--version"], { encoding: "utf8" });
if (probe.status !== 0) { console.log("NOT RUN  wrangler is not installed here, the workerd check did not happen"); process.exit(2); }

let fail = 0;
const ok = (c, m, d) => { console.log((c ? "PASS  " : "FAIL  ") + m + (c ? "" : (d ? "  -> " + d : ""))); if (!c) { fail++; process.exitCode = 1; } };
const src = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
const a = src.indexOf("// ---- APPLE VERIFIER START ----"), b = src.indexOf("// ---- APPLE VERIFIER END ----");
const dir = mkdtempSync(join(tmpdir(), "apple-workerd-"));
writeFileSync(join(dir, "worker.js"), src.slice(a, b) + '\nexport default { async fetch(req) { var b = await req.json(); var r = await appleVerifyJws(b.jws, b.pinned, b.now); return new Response(JSON.stringify(r), { headers: { "Content-Type": "application/json" } }); } };\n');
writeFileSync(join(dir, "wrangler.toml"), 'name = "apple-verify-test"\nmain = "worker.js"\ncompatibility_date = "2024-09-23"\ncompatibility_flags = ["nodejs_compat"]\n');
const port = await new Promise((res) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
const child = spawn("wrangler", ["dev", "--local", "--port", String(port), "--ip", "127.0.0.1"], { cwd: dir, env: Object.assign({}, process.env, { WRANGLER_SEND_METRICS: "false", CI: "1" }), stdio: ["ignore", "pipe", "pipe"] });
let log = ""; child.stdout.on("data", (d) => { log += d; }); child.stderr.on("data", (d) => { log += d; });
const stop = () => { try { child.kill("SIGTERM"); } catch (e) { /* already gone */ } };
process.on("exit", () => { stop(); try { rmSync(dir, { recursive: true, force: true }); } catch (e) { /* temp folder */ } });
const start = Date.now();
while (!/Ready on/.test(log) && Date.now() - start < 90000 && child.exitCode === null) { await new Promise((r) => setTimeout(r, 300)); }
if (!/Ready on/.test(log)) { console.log("FAIL  workerd did not start: " + log.slice(-400)); stop(); process.exit(1); }

const W = loadWorker();
console.log = ((l) => (...x) => { const s = x.join(" "); if (!/^apple verify failed/.test(s)) { l(...x); } })(console.log);
const DAY = 86400000, NOW = Date.now();
const old = { notBefore: new Date(NOW - 400 * DAY), notAfter: new Date(NOW - 10 * DAY) };
const wrong = newKey();
const cases = [
  ["a good chain and signature", {}, null, true],
  ["a different pinned root", {}, "other", false],
  ["a changed payload", {}, "tamper", false],
  ["an expired leaf", { leafDates: old }, null, false],
  ["no marker on the leaf", { leafMarkers: [] }, null, false],
  ["an intermediate that is not a CA", { interCa: false }, null, false],
  ["a leaf signed by the wrong key", { leafSignKey: wrong.privateKey }, null, false],
  ["the intermediate marker on the leaf", { leafMarkers: [OID_INTERMEDIATE] }, null, false]
];
for (const [label, o, mode, want] of cases) {
  const c = buildChain(o);
  let jws = signJws({ notificationType: "TEST" }, c), pin = c.fingerprint;
  if (mode === "other") { pin = buildChain().fingerprint; }
  if (mode === "tamper") { const p = jws.split("."); jws = p[0] + "." + Buffer.from('{"notificationType":"REFUND"}').toString("base64url") + "." + p[2]; }
  const inNode = await W.appleVerifyJws(jws, pin);
  const res = await fetch("http://127.0.0.1:" + port + "/", { method: "POST", body: JSON.stringify({ jws, pinned: pin }) });
  const inWorkerd = await res.json();
  ok(inWorkerd.ok === want && inNode.ok === want && (want || inWorkerd.why === inNode.why), "workerd and Node agree: " + label + " (" + (want ? "accepted" : "refused, " + inWorkerd.why) + ")", JSON.stringify([inNode, inWorkerd]).slice(0, 300));
}
stop();
console.log(fail ? "\n" + fail + " check(s) failed" : "\nall checks passed");
