// nav.js carries a version stamp on every page that loads it, so a new page can
// never pair with an old cached nav.js (run A fix).
//
//   node scripts/test-nav-version.mjs
import { readFileSync, readdirSync, existsSync } from "node:fs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
const root = new URL("../", import.meta.url);

for (const dir of ["", "ios/App/App/public/"]) {
  const base = new URL(dir || "./", root);
  const pages = readdirSync(base).filter((f) => f.endsWith(".html"));
  const loading = [], bare = [], stamps = new Set();
  for (const p of pages) {
    const s = readFileSync(new URL(p, base), "utf8");
    for (const m of s.matchAll(/<script[^>]*\ssrc="\/?nav\.js(\?v=\d+)?"/g)) { loading.push(p); if (!m[1]) { bare.push(p); } else { stamps.add(m[1]); } }
  }
  ok(loading.length > 20, (dir || "web") + ": pages that load nav.js: " + loading.length);
  ok(bare.length === 0, (dir || "web") + ": every one carries a version stamp (" + bare.length + " without)");
  ok(stamps.size === 1, (dir || "web") + ": and it is the same stamp everywhere (" + stamps.size + ")");
}
const hook = readFileSync(new URL("scripts/pre-commit", root), "utf8");
const list = (/\nVERSIONED_ASSETS="([^"]+)"/.exec(hook) || [])[1] || "";
ok(list.split(" ").indexOf("nav.js") !== -1, "the commit hook restamps nav.js when it changes");
const sw = readFileSync(new URL("sw.js", root), "utf8");
ok(/var PRECACHE_URLS = \[\s*"nav\.js",/.test(sw) && existsSync(new URL("nav.js", root)), "nav.js is still in the service worker's precache list and the file is there");
console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
