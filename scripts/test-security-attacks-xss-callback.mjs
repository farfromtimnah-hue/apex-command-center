// Security pass 2026-12-07: a link to the Google Drive return address must not run script.
//   node scripts/test-security-attacks-xss-callback.mjs
import { newAttackWorld, attack } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
const w = await newAttackWorld();
const r = await w.req("GET", "/api/google-drive/oauth/callback?error=" + encodeURIComponent("<script>alert(1)</script>"));
attack("script in ?error= of the Drive return address", r, r.text.indexOf("<script>") === -1, r.text.slice(0, 160));
