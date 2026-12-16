// T5: on phones a short business name stays on one row with the buttons; a long
// one keeps a readable width and the buttons wrap to a second row together.
//   node scripts/test-hero-name-width.mjs
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const html = read("portal.html");
let failed = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) { failed++; } };

const cls = ((html.match(/<div class="([^"]*\bhero-idblock\b[^"]*)">/) || [])[1] || "").split(/\s+/);
ok(cls.join(" ") === "hero-idblock", "the name column has no utility class: " + cls.join(" "));
ok(/\n    \.hero-idblock \{ flex: 1; min-width: 0; overflow-wrap: anywhere; \}/.test(html), "it keeps the same layout on wide screens and breaks a long word");
const phone = [...html.matchAll(/@media \(max-width: 600px\) \{([\s\S]*?)\n    \}/g)].map((m) => m[1]).join("\n");
ok(/\.hero-shell \.hero-idblock \{ flex: 1 1 auto; max-width: calc\(100% - 68px\); \}/.test(phone), "on phones it is as wide as its text and never drops under the logo");
ok(/<div class="hero-actions">\s*<button[^>]*id="heroSupportBtn"[\s\S]*?id="heroGearBtn"/.test(html), "Help and the gear wrap together");
ok(/\.hero-shell-main, \.hero-shell-main \.hero-actions \{ gap: 10px; \}/.test(phone), "on phones the smaller gap leaves room for a short name");
ok(/\.hero-shell \{ flex-wrap: wrap; \}/.test(phone), "on phones the header row may wrap");

process.exit(failed ? 1 : 0);
