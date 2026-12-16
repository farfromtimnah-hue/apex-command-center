// T5: on phones a long business name keeps a readable width: the name column
// carries no utility class that overrides its own rules, so the buttons wrap
// to a second row first.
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
ok(/\.hero-shell \.hero-idblock \{ flex: 1 1 180px; \}/.test(phone), "on phones it asks for 180px before sharing the line");
ok(/\.hero-shell \{ flex-wrap: wrap; \}/.test(phone), "on phones the header row may wrap");

process.exit(failed ? 1 : 0);
