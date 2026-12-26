// The desktop strip's drop menu stays inside the window: Apex is the last
// button and the strip buttons stretch, so its menu would run off the right
// edge between 769px and about 1160px.
//
//   node scripts/test-portal-apex-menu.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
let passed = 0, failed = 0;
const ok = (c, name, extra) => { if (c) { passed++; } else { failed++; console.log("FAIL " + name + (extra ? "  " + extra : "")); } };

const width = Number(read("portal.html").match(/\.pg-sheet\.pg-dropdown \.pg-panel \{[^}]*?width: (\d+)px/)[1]);
for (const file of ["portal.html", "www/portal.html", "ios/App/App/public/portal.html"]) {
  const fn = read(file).match(/    function portalDockTap\(key, anchor\) \{[\s\S]*?\n    \}/)[0];
  const place = (win, left) => {
    const panel = { style: {} };
    const sheet = { hidden: true, classList: { toggle() {} }, getAttribute: () => null, setAttribute() {} };
    vm.runInNewContext(fn + '; portalDockTap("grp-apex", anchor)', {
      portalGroupByKey: () => ({ tabs: [{ tab: "a" }, { tab: "b" }] }), portalGroupSheetClose() {}, switchTab() {}, portalLabelHtml: () => "", portalNewPillHtml: () => "",
      portalBadgeHtml: () => "", portalNavBadge: () => 0, currentTab: "x", window: { apexNavSvg: () => "", innerHeight: 800, innerWidth: win },
      document: { documentElement: { clientWidth: win }, getElementById: id => id === "portalGroupSheet" ? sheet : panel },
      anchor: { getBoundingClientRect: () => ({ left, bottom: 100 }) }
    });
    return parseInt(panel.style.left, 10);
  };
  for (const [win, left] of [[769, 640], [965, 769], [1160, 920]]) {
    const x = place(win, left);
    ok(x + width <= win - 8 && x >= 8, file + " menu inside a " + win + "px window", "left " + x);
  }
  ok(place(965, 40) === 40, file + " a menu that fits stays under its button");
  ok(place(1440, 1100) === 1100, file + " a wide window is unchanged");
}
console.log(passed + " passed, " + failed + " failed");
process.exit(failed ? 1 : 0);
