// Security bug S3 (2026-12-16), the page side of the finish step.
// The return of an ABC Supply, Thumbtack or Facebook sign-in carries a one-time
// code after the #. portal.html holds it in the tab (so it survives the sign in
// page), gm.js hands it out once and posts it to <kind>/finish. The real code
// of portal.html and gm.js is cut out and run against a fake window. No network.
//   node scripts/test-connect-finish-page.mjs
import { readFileSync } from "node:fs";
let fail = 0;
const ok = (c, m, d) => { console.log((c ? "PASS  " : "FAIL  ") + m + (c || !d ? "" : "  -> " + d)); if (!c) { fail++; } };
const root = new URL("../", import.meta.url);
const portal = readFileSync(new URL("portal.html", root), "utf8");
const gm = readFileSync(new URL("gm.js", root), "utf8");
const index = readFileSync(new URL("index.html", root), "utf8");

// ---- cut the real code out ----
const keyAt = portal.indexOf('var KEY = "apex_connect_finish";');
const start = portal.lastIndexOf("(function() {", keyAt);
const end = portal.indexOf("})();", keyAt) + 5;
ok(keyAt > 0 && start > 0 && end > start, "portal.html has the hold step");
const holdSrc = portal.slice(start, end);
ok(start < portal.indexOf("function PORTAL_DEEP_TAB"), "it runs before the portal reads ?tab=");
function fnSrc(name) {
  const at = gm.indexOf("\nfunction " + name + "(");
  if (at < 0) { throw new Error("gm.js has no " + name); }
  return gm.slice(at + 1, gm.indexOf("\n}\n", at) + 2);
}
const takeSrc = 'var GM_CONNECT_FINISH_KEY = "apex_connect_finish";\n' + fnSrc("gmConnectFinishTake") + "\n" + fnSrc("gmConnectFinish");

// ---- a fake tab: one sessionStorage that lives across page loads ----
function newTab() {
  const store = {};
  return { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; }, _s: store };
}
function page(storage, url) {
  const u = new URL(url);
  const loc = { pathname: u.pathname, search: u.search, hash: u.hash };
  const win = { location: loc, sessionStorage: storage, history: { replaceState: function (a, b, to) { const n = new URL(to, "https://apex.resonateai.online"); loc.pathname = n.pathname; loc.search = n.search; loc.hash = n.hash; } } };
  return win;
}
const runHold = (win) => new Function("window", "sessionStorage", holdSrc)(win, win.sessionStorage);
function gmIn(win, api) {
  return new Function("window", "gmApi", "console", takeSrc + "\nreturn { take: gmConnectFinishTake, finish: gmConnectFinish };")(win, api || (() => Promise.resolve({})), { error() {} });
}
const CODE = "ab12".repeat(12);
const BASE = "https://apex.resonateai.online/portal.html";

for (const kind of ["abc", "meta", "thumbtack"]) {
  // 1. Signed in, same tab: the return lands on the portal.
  let tab = newTab();
  let win = page(tab, BASE + "?tab=gmestimates&" + kind + "=finish#" + kind + "fc=" + CODE);
  runHold(win);
  ok(win.location.hash === "" && win.location.search === "?tab=gmestimates&" + kind + "=finish", kind + ": the code is taken out of the address at once");
  const posts = [];
  let word = null;
  const g = gmIn(win, (path, opts) => { posts.push({ path: path, opts: opts }); return Promise.resolve({ result: "connected" }); });
  const started = g.finish(kind, (w) => { word = w; });
  await new Promise((r) => setTimeout(r, 0));
  ok(started === true && posts.length === 1 && posts[0].path === kind + "/finish" && posts[0].opts.method === "POST" && posts[0].opts.body.code === CODE, kind + ": gm.js posts the code to " + kind + "/finish");
  ok(word === "connected", kind + ": the Worker's result word reaches the card");
  ok(tab.getItem("apex_connect_finish") === null && g.take(kind) === "", kind + ": the code is handed out once only");

  // 2. NOT signed in (the iPhone app's outside browser): portal -> sign in page -> portal.
  tab = newTab();
  win = page(tab, BASE + "?tab=gmestimates&" + kind + "=finish#" + kind + "fc=" + CODE);
  runHold(win);                                   // portal.html opens, then sends the browser to index.html
  const held = JSON.parse(tab.getItem("apex_connect_finish"));
  ok(held && held.kind === kind && held.code === CODE, kind + ": not signed in: the code is held in the tab through the sign in page");
  win = page(tab, BASE);                          // after sign in index.html opens portal.html plain
  runHold(win);
  ok(win.location.search === "?tab=gmestimates&" + kind + "=finish" && win.location.hash === "", kind + ": after sign in the portal opens on Estimates with the return put back");
  ok(gmIn(win).take(kind) === CODE, kind + ": and gm.js gets the same code");

  // 3. Refusals on the page side.
  tab = newTab();
  tab.setItem("apex_connect_finish", JSON.stringify({ kind: kind, code: CODE, at: Date.now() - 16 * 60000 }));
  win = page(tab, BASE);
  runHold(win);
  ok(tab.getItem("apex_connect_finish") === null && win.location.search === "", kind + ": a held code older than 15 minutes is dropped");
  tab = newTab();
  win = page(tab, BASE + "?tab=gmestimates&" + kind + "=finish#" + kind + "fc=zz");
  runHold(win);
  ok(tab.getItem("apex_connect_finish") === null && gmIn(win).finish(kind, () => {}) === false, kind + ": a malformed code is never held or posted");
  let failedWord = null;
  tab = newTab();
  win = page(tab, BASE + "?tab=gmestimates&" + kind + "=finish#" + kind + "fc=" + CODE);
  runHold(win);
  gmIn(win, () => Promise.reject(new Error("409"))).finish(kind, (w) => { failedWord = w; });
  await new Promise((r) => setTimeout(r, 0));
  ok(failedWord === "failed", kind + ": a refused finish shows as not connected");
}
// A staff preview is never sent to Estimates by a held code.
{
  const tab = newTab();
  tab.setItem("apex_connect_finish", JSON.stringify({ kind: "abc", code: CODE, at: Date.now() }));
  const win = page(tab, BASE + "?previewAs=test-client-temp-001");
  runHold(win);
  ok(win.location.search === "?previewAs=test-client-temp-001", "a staff preview address is left alone");
}
// A held code of one kind is not given to another card.
{
  const tab = newTab();
  tab.setItem("apex_connect_finish", JSON.stringify({ kind: "abc", code: CODE, at: Date.now() }));
  const win = page(tab, BASE + "?tab=gmestimates&abc=finish");
  ok(gmIn(win).take("meta") === "" && gmIn(win).take("abc") === CODE, "a code held for ABC is not handed to the Facebook card");
}

// ---- both returns are understood, so the page can ship before or after the Worker ----
for (const r of [["gmAbcReturnRead", "abc", '"failed"'], ["gmMetaReturnRead", "meta", '"nopages"'], ["gmTtReturnRead", "thumbtack", '"nowebhook"']]) {
  const src = fnSrc(r[0]);
  ok(src.indexOf('m[1] === "finish"') !== -1 && src.indexOf('gmConnectFinish("' + r[1] + '"') !== -1, r[0] + " handles the new return (finish)");
  ok(src.indexOf(r[2]) !== -1 && src.indexOf('m[1] === "failed"') !== -1, r[0] + " still handles the old return words");
}
// ---- the sign in page says what signing in will finish, in both languages ----
ok(/id="connectFinishLine" hidden/.test(index), "index.html: the line is hidden unless a return is held");
ok(index.indexOf("Entre aqui para concluir a conex&atilde;o com") !== -1 && index.indexOf("Sign in here to finish connecting") !== -1, "index.html: Portuguese and English wording");
ok(index.indexOf('abc: ["a ABC Supply", "ABC Supply"]') !== -1 && index.indexOf('meta: ["o Facebook", "Facebook"]') !== -1 && index.indexOf('thumbtack: ["o Thumbtack", "Thumbtack"]') !== -1, "index.html: the three names, with the Portuguese article");
ok(!/connectFinishLine"[^>]*style=/.test(index), "index.html: no inline style on the new line");

console.log(fail ? "\n" + fail + " FAILED" : "\nall passed");
process.exit(fail ? 1 : 0);
