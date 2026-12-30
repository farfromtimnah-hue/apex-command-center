// Before photos: the Worker returns an absolute file address and apiFetch adds the Worker address itself,
// so gm.js must hand apiFetch a path only (a doubled host left the picture grey, 2026-12-30).
import fs from "node:fs";
let pass = 0, fail = 0;
function t(name, ok) { if (ok) { pass++; console.log("PASS  " + name); } else { fail++; console.log("FAIL  " + name); } }
const src = fs.readFileSync(new URL("../gm.js", import.meta.url), "utf8");
const m = src.match(/function gmApiPath\(url\) \{[^\n]*\}/);
t("gmApiPath exists", !!m);
const gmApiPath = new Function(m[0] + "; return gmApiPath;")();
t("absolute Worker address becomes a path", gmApiPath("https://apex-api.farfromtimnah.workers.dev/api/clients/c1/gm/jobs/j1/condition-photos/p1/file") === "/api/clients/c1/gm/jobs/j1/condition-photos/p1/file");
t("a path stays a path", gmApiPath("/api/x/y") === "/api/x/y");
t("empty stays empty", gmApiPath("") === "" && gmApiPath(null) === "");
t("photo loader uses gmApiPath", /function gmDLoadImg[\s\S]*?apiFetch\(gmApiPath\(url\)\)/.test(src));
t("file viewer uses gmApiPath", /apiFetch\(gmApiPath\(url\)\)\.then\(function\(res\) \{ if \(!res\.ok\)/.test(src));
t("a failed load says the photo was received and allows a reload", /function failed\(\)[\s\S]*?gmDLoadImg\(elId, url\)[\s\S]*?gmToast/.test(src));
for (const p of ["../www/gm.js", "../ios/App/App/public/gm.js"]) {
  const f = new URL(p, import.meta.url);
  if (fs.existsSync(f)) { t(p + " matches gm.js", fs.readFileSync(f, "utf8") === src); }
}
console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
