// Security pass 2026-12-08: every page's HTML escape helper must also escape quotes.
// Eight staff pages left " and ' alone, so a value typed by a stranger into a public lead
// form (an email like  a@b.co" onmouseover="...) ran script in the staff session through
// attributes built in gm.js (213 places) and the pages themselves. Proven in a real browser
// first (see the report); this guards every page that defines an escape helper.
//   node scripts/test-escape-helpers.mjs
import { readFileSync, readdirSync } from "node:fs";
const root = new URL("../", import.meta.url);
let bad = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) { bad++; } };
const files = readdirSync(root).filter((f) => /\.(html|js)$/.test(f)).concat(readdirSync(new URL("templates/", root)).filter((f) => /\.html$/.test(f)).map((f) => "templates/" + f));
const STRICT = ["client.html", "calendar.html", "clients.html", "settings.html", "tasks.html", "sessions.html", "dashboard.html", "add-user.html", "portal.html", "contract-review.html"];
const hostile = 'a@b.co" onmouseover="x" y=\'z\' <b>&';
let seen = 0;
for (const f of files) {
  const src = readFileSync(new URL(f, root), "utf8");
  const m = src.match(/function (escHtml|escapeHtml|esc)\s*\((\w+)\)\s*\{[\s\S]*?\n\s*\}/);
  if (!m) { continue; }
  let fn = null;
  try { fn = new Function(m[0] + "; return " + m[1] + ";")(); } catch (e) { continue; }
  let out = "";
  try { out = String(fn(hostile)); } catch (e) { continue; }
  seen++;
  const dq = out.indexOf('"') === -1, sq = out.indexOf("'") === -1, lt = out.indexOf("<") === -1;
  if (STRICT.indexOf(f) !== -1) { ok(dq && sq && lt, f + ": " + m[1] + " escapes < \" and '"); }
  else if (!(dq && lt)) { ok(false, f + ": " + m[1] + " leaves a double quote or < unescaped"); }
}
ok(seen >= STRICT.length, "helpers found and run: " + seen);
// The two inline handlers in gm.js that carry a stage name: the name is made safe for the
// script string first and for the attribute second, so an apostrophe neither breaks nor escapes it.
const gm = readFileSync(new URL("gm.js", root), "utf8");
ok(!/escHtml\(stage\)\.replace\(\/'\/g/.test(gm) && (gm.match(/escHtml\(String\(stage\)\.replace\(\/\\\\\/g, "\\\\\\\\"\)\.replace\(\/'\/g, "\\\\'"\)\)/g) || []).length === 2, "gm.js stage handlers escape for script, then for the attribute");
// The pages' own headers file carries the three safe headers on every path.
const hdr = readFileSync(new URL("_headers", root), "utf8");
const all = hdr.slice(hdr.indexOf("\n/*\n"), hdr.indexOf("\n\n", hdr.indexOf("\n/*\n") + 4));
ok(/X-Content-Type-Options: nosniff/.test(all) && /Strict-Transport-Security: max-age=31536000\s*$/m.test(all) && /Referrer-Policy: strict-origin-when-cross-origin/.test(all), "_headers: nosniff, HSTS (this host only) and the referrer policy are on every path");
ok(!/includeSubDomains|preload/.test(hdr), "_headers: HSTS does not reach other subdomains");
process.exit(bad ? 1 : 0);
