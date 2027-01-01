// The short channel links on the Apex address: apex.resonateai.online/fb, /fbbr, /yt, /ytbr, /li go straight to the pay page with the tag and language.
//   node scripts/test-short-channel-pages.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
let fails = 0;
const t = (label, ok) => { if (!ok) { fails++; } console.log((ok ? "PASS" : "FAIL") + "  " + label); };
const WANT = { fb: "en", fbbr: "pt", yt: "en", ytbr: "pt", li: "en" };
for (const [c, l] of Object.entries(WANT)) {
  const html = read(c + "/index.html"), script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  for (const search of ["", "?ref=abcdefghijk"]) {
    let to = null;
    vm.runInNewContext(script, { URLSearchParams, window: { location: { search, hash: "", replace: (u) => { to = u; } } } });
    const u = new URL(to);
    t(c + search + ": goes to the " + l + " pay page with src and lang", u.origin + u.pathname === "https://apex.resonateai.online/join/" + (l === "pt" ? "pt/" : "") + "pay.html" && u.searchParams.get("src") === c && u.searchParams.get("lang") === l);
    if (search) { t(c + ": the partner ref is kept", u.searchParams.get("ref") === "abcdefghijk"); }
  }
  t(c + ": works without scripts and has no outside address", /<noscript><meta http-equiv="refresh"/.test(html) && !/https?:\/\/(?!apex\.resonateai\.online)/.test(html.replace(/xmlns="[^"]*"/g, "")));
}
process.exit(fails ? 1 : 0);
