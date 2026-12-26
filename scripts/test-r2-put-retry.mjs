// A short Cloudflare R2 outage must not fail a save. 2026-12-11: a customer's
// estimate acceptance answered 500 on R2 error 10043 and worked 2 seconds later.
// The REAL r2PutWithRetry cut from worker/index.js, plus the real accept route
// through the real router on an in-memory database. No network.
//
//   node scripts/test-r2-put-retry.mjs
import { build, workerSrc, hasFn } from "./fixtures/d1-shim.mjs";
import { newWorld } from "./fixtures/flow-world.mjs";
import { readFileSync } from "node:fs";

let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) fail++; };
const r2Error = (code) => new Error("put: Please look at https://www.cloudflarestatus.com for issues or contact customer support. (" + code + ")");

// A bucket that throws the queued errors in order, then saves.
function bucket(errors) {
  const b = { calls: [], put: async function () { b.calls.push(Array.from(arguments)); if (errors.length) { throw errors.shift(); } return { key: arguments[0] }; } };
  return b;
}

if (!hasFn("r2PutWithRetry")) {
  ok(false, "worker/index.js has r2PutWithRetry");
} else {
  const waits = [], lines = [];
  const F = build(["r2PutWithRetry"], ["R2_PUT_RETRY_WAITS_MS"], {
    setTimeout: (fn, ms) => { waits.push(ms); fn(); },
    console: { warn: (...a) => lines.push(a.join(" ")), log: (...a) => lines.push(a.join(" ")), error: (...a) => lines.push(a.join(" ")) }
  });
  const run = async (errors, key) => {
    waits.length = 0; lines.length = 0;
    const b = bucket(errors), opts = { httpMetadata: { contentType: "image/png" } };
    let out = null, thrown = null;
    try { out = await F.r2PutWithRetry(b, key || "avatars/someone@example.test.png", "SECRET-CONTENT", opts); } catch (e) { thrown = e; }
    return { b, opts, out, thrown };
  };

  let r = await run([]);
  ok(r.b.calls.length === 1 && r.out.key === "avatars/someone@example.test.png" && waits.length === 0 && lines.length === 0, "a save that works is tried once, returns what put returns, and logs nothing");

  r = await run([r2Error(10043)]);
  ok(!r.thrown && r.b.calls.length === 2 && r.out && r.out.key, "fails once with (10043), then succeeds");
  ok(r.b.calls[1][1] === "SECRET-CONTENT" && r.b.calls[1][2] === r.opts, "the retry sends the same value and options");
  ok(waits.join() === "300", "waits 300 ms before the first retry");
  ok(lines.length === 1 && /avatars/.test(lines[0]) && /10043/.test(lines[0]) && /try 2/.test(lines[0]), "one console line per retry, with the key prefix, try number and error code");
  ok(!/someone|SECRET/.test(lines.join()), "the line has no file name, no personal data and no contents");

  for (const code of [10001, 10058]) {
    r = await run([r2Error(code)]);
    ok(!r.thrown && r.b.calls.length === 2, "(" + code + ") is retried");
  }

  const four = [r2Error(10043), r2Error(10043), r2Error(10043), r2Error(10043)], last = four[3];
  r = await run(four);
  ok(r.b.calls.length === 4 && r.thrown === last && r.thrown.message === r2Error(10043).message, "fails 4 times and throws the last error unchanged");
  ok(waits.join() === "300,1200,2500" && lines.length === 3, "waits 300, 1200 and 2500 ms, with 3 retry lines");

  for (const e of [new Error("put: Your metadata headers exceed the maximum allowed metadata size. (10012)"), new Error("network gone"), new Error("(10043) was mentioned, but this is another error (10002)")]) {
    r = await run([e]);
    ok(r.b.calls.length === 1 && r.thrown === e && waits.length === 0, "an unrelated error is tried only once: " + e.message.slice(-30));
  }
}

// The real route: the customer accepts while the first save fails.
for (const kind of ["drawn", "typed"]) {
  const w = newWorld();
  const est = w.estimate(w.lead());
  w.d.x("UPDATE gm_estimates SET status = 'sent' WHERE id = ?", est.id);
  const realPut = w.env.ASSETS.put, keys = [];
  let failed = false;
  w.env.ASSETS.put = async function (k, v, o) { keys.push(k); if (!failed) { failed = true; throw r2Error(10043); } return realPut(k, v, o); };
  const realErr = console.error, realWarn = console.warn; console.error = () => {}; console.warn = () => {};
  const res = await w.pub("POST", "/estimates/" + est.token + "/accept", { signer_name: "Jordan Rivers", consent: true, signature_kind: kind, signature_png: "data:image/png;base64,iVBORw0KGgo=" });
  console.error = realErr; console.warn = realWarn;
  const row = w.d.one("SELECT status, accepted_signature_r2_key, snapshot_r2_key FROM gm_estimates WHERE id = ?", est.id);
  const what = kind === "drawn" ? "signature image" : "snapshot";
  ok(res.status === 200 && res.json && res.json.accepted === true, "accept route answers 200 when the first save (" + what + ") fails with (10043): got " + res.status + (res.status === 200 ? "" : " " + res.text));
  ok(row.status === "accepted" && w.env.ASSETS.m.has(row.snapshot_r2_key) && (kind !== "drawn" || w.env.ASSETS.m.has(row.accepted_signature_r2_key)) && keys[0] === keys[1], "the estimate is accepted and the " + what + " is stored on the second try");
}

// Every save in the Worker goes through the helper.
{
  const core = readFileSync(new URL("../worker/wizard-core.js", import.meta.url), "utf8");
  const direct = (workerSrc + core).match(/\b(ASSETS|TASK_FILES)\.put\(/g) || [];
  ok(direct.length === 0, "no direct env.ASSETS.put or env.TASK_FILES.put is left (found " + direct.length + ")");
}

console.log(fail ? "\n" + fail + " FAILED" : "\nALL PASS");
process.exit(fail ? 1 : 0);
