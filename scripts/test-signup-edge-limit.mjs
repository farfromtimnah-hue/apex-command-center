// The Rate Limiting binding on /api/signup/*: the REAL signupEdgeLimited cut from worker/index.js. No network.
//
//   node scripts/test-signup-edge-limit.mjs
import { readFileSync } from "node:fs";
import { build, baseStubs, workerSrc } from "./fixtures/d1-shim.mjs";

let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) fail++; };
const F = build(["ipRateKey", "signupEdgeLimited"], [], baseStubs);
const rq = (ip) => ({ headers: { get: (h) => (h === "CF-Connecting-IP" ? ip : null) } });
const keys = [];
const env = (success) => ({ SIGNUP_LIMITER: { limit: async (o) => { keys.push(o.key); return { success }; } } });

ok((await F.signupEdgeLimited(env(true), rq("1.2.3.4"))) === false && keys[0] === "1.2.3.4", "under the limit passes, keyed by address");
ok((await F.signupEdgeLimited(env(false), rq("1.2.3.4"))) === true, "over the limit is refused");
await F.signupEdgeLimited(env(true), rq("2001:db8:1:2:aaaa::1"));
ok(keys[keys.length - 1] === "2001:db8:1:2::/64", "IPv6 is keyed by its /64");
ok((await F.signupEdgeLimited({}, rq("1.2.3.4"))) === false, "no binding: passes");
ok((await F.signupEdgeLimited(env(false), rq(""))) === false, "no address: passes");
ok((await F.signupEdgeLimited({ SIGNUP_LIMITER: { limit: async () => { throw new Error("down"); } } }, rq("1.2.3.4"))) === false, "failing binding: passes");
ok(workerSrc.split("signupEdgeLimited(").length === 3, "called in one place only");
ok(/async function signupRoute\([^)]*\) \{\n(    \/\/[^\n]*\n)?    if \(path !== "\/api\/signup\/finish" && await signupEdgeLimited\(env, request\)\) \{ return signupTooMany\(\); \}/.test(workerSrc), "signupRoute checks it first, except the after-payment check");
const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
ok(/name\s*=\s*"SIGNUP_LIMITER"[\s\S]{0,120}limit\s*=\s*20\s*\n\s*period\s*=\s*60/.test(toml), "wrangler.toml declares 20 per 60 seconds");
process.exit(fail ? 1 : 0);
