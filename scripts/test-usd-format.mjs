// US dollar amounts are written the US way ($1,470.00) in Portuguese text too:
// never "US$", never a Brazilian comma or dot grouping (Nicole, 2026-12-28).
//
//   node scripts/test-usd-format.mjs
import { readFileSync, readdirSync } from "node:fs";

let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) fail++; };
const root = new URL("../", import.meta.url);
const read = (f) => readFileSync(new URL(f, root), "utf8");

// "R$" is real money and stays; a comment line in a page is not shown to anyone.
const BAD = /US\$|(?<![RA-Za-z])\$\s?(\d{1,3}(\.\d{3})+(,\d\d)?|\d+,\d{2})(?!\d)/;
const pages = ["", "join/", "join/pt/"].flatMap((dir) => readdirSync(new URL(dir || ".", root)).filter((f) => f.endsWith(".html")).map((f) => dir + f));
for (const f of pages.concat(["help/guides.json"])) {
  const hits = read(f).split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => !/^\s*(\/\/|\/\*|\*)/.test(l) && !l.includes('rendered as "US$') && BAD.test(l));
  if (hits.length) { ok(false, f + ": US dollars in another format on line " + hits.map((h) => h[0]).join(", ")); }
}
ok(!fail, "pages and guides write US dollars the US way");

const worker = read("worker/index.js");
const fmt = /function fmtCentsUs\(cents\) \{[\s\S]*?\n\}/.exec(worker);
ok(!!fmt && new Function(fmt[0] + "; return fmtCentsUs(139700);")() === "$1,397.00", "worker: fmtCentsUs writes $1,397.00");
ok(!/fmtCentsPt/.test(worker), "worker: the overdue drafts push no longer uses a comma decimal format");

console.log(fail ? "\n" + fail + " FAILED" : "\nAll checks passed.");
process.exit(fail ? 1 : 0);
