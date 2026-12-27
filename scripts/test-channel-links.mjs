// Offline check: the ?src= codes of the short channel links (resonateai.online/ig and the rest).
//
//   node scripts/test-channel-links.mjs
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
let fails = 0;
const t = (label, ok) => { if (!ok) { fails++; } console.log((ok ? "PASS" : "FAIL") + "  " + label); };

const map = (src, name) => {
  const m = src.match(new RegExp("var " + name + " = (\\{[^}]*\\});"));
  return m ? new Function("return " + m[1])() : {};
};
const waitlist = map(read("join/site.js"), "SOURCES"), signup = map(read("join/signup.js"), "CHANNELS");
const WANT = { ig: "Instagram", igbr: "Instagram BR", fb: "Facebook", fbbr: "Facebook BR", yt: "YouTube", ytbr: "YouTube BR", li: "LinkedIn" };
const accepted = new RegExp(read("join/boot.js").match(/src && \/(.+?)\/i\.test\(src\)/)[1], "i");
for (const [code, label] of Object.entries(WANT)) {
  t(code + ": saved by boot.js, named '" + label + "' on the waitlist and on sign up", accepted.test(code) && waitlist[code] === label && signup[code] === label);
}
t("the app sign in tag keeps its name", waitlist.signin === "app sign in page" && read("join/signup.js").includes("'website:signin'"));
t("no other codes are named", Object.keys(waitlist).length === 8 && Object.keys(signup).length === 7);
process.exit(fails ? 1 : 0);
