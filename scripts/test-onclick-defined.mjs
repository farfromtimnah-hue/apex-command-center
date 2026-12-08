// Every function an affiliate or promo page names in onclick must exist on that
// page. Added after the partner tabs shipped without pSelectTab (2026-12-07).
import { readFileSync } from "node:fs";
let bad = 0;
for (const f of ["partner.html", "affiliates.html", "bs-promo.html"]) {
  const s = readFileSync(new URL("../" + f, import.meta.url), "utf8");
  for (const m of s.matchAll(/onclick="\s*([A-Za-z_]\w*)\(/g)) {
    const n = m[1];
    if (n.startsWith("apex")) continue; // shared functions from nav.js and friends
    if (!new RegExp("function\\s+" + n + "\\b|window\\." + n + "\\s*=|\\b(var|let|const)\\s+" + n + "\\b").test(s)) { console.log("FAIL  " + f + ": " + n + " is not defined"); bad++; }
  }
}
console.log(bad ? bad + " FAILED" : "PASS  every onclick function exists");
process.exit(bad ? 1 : 0);
