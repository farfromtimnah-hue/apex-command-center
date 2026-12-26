// T3: a button written "hidden" must stay hidden. A class rule that sets
// display beats the browser's own [hidden] rule, so it needs its own.
//   node scripts/test-signin-hidden-buttons.mjs
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const html = read("index.html");
const sheets = [...html.matchAll(/<link rel="stylesheet" href="([\w-]+\.css)/g)].map((m) => read(m[1]));
const css = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).concat(sheets).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");

let failed = 0, n = 0;
for (const [tag] of html.matchAll(/<button\b[^>]*\shidden[\s>][^>]*>?/g)) {
  const classes = ((tag.match(/class="([^"]*)"/) || [])[1] || "").split(/\s+/).filter(Boolean);
  const shows = classes.filter((c) => new RegExp("\\." + c + "(?![\\w-])[^{}\\[:]*\\{[^}]*\\bdisplay\\s*:\\s*(?!none)").test(css));
  if (!shows.length) { continue; }
  n++;
  const hides = classes.some((c) => new RegExp("\\." + c + "\\[hidden\\][^{}]*\\{[^}]*display\\s*:\\s*none").test(css));
  const id = (tag.match(/id="([^"]*)"/) || [])[1];
  console.log((hides ? "PASS  " : "FAIL  ") + id + " stays hidden (" + shows.join(", ") + " sets display)");
  if (!hides) { failed++; }
}
if (!n) { console.log("FAIL  found no hidden button to check"); failed++; }
process.exit(failed ? 1 : 0);
