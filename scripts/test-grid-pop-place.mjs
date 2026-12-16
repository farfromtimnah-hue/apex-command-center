// T4: the spreadsheet pop-up (column filter, Columns, Saved views, cell editor)
// stays inside the window: it opens upward when there is no room below.
// Runs the shipped gmGridPlacePop.
//   node scripts/test-grid-pop-place.mjs
import vm from "node:vm";
import { gmFn } from "./fixtures/gm-extract.mjs";

let failed = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) { failed++; } };

function place(top, bottom, vh) {
  const host = { style: {} };
  const c = { Math, window: { innerWidth: 1200, innerHeight: vh }, document: { getElementById: () => host } };
  vm.createContext(c);
  vm.runInContext(gmFn("gmGridPlacePop"), c);
  c.gmGridPlacePop({ getBoundingClientRect: () => ({ left: 40, top, bottom }) });
  const s = host.style, h = parseInt(s.maxHeight, 10);
  const up = !!s.bottom && s.bottom !== "auto";
  const from = up ? vh - parseInt(s.bottom, 10) - h : parseInt(s.top, 10);
  return { up, from, to: from + h, h };
}

for (const [top, bottom, vh, up] of [[742, 778, 800, true], [600, 636, 800, true], [300, 336, 500, true], [200, 236, 800, false], [100, 136, 220, true], [40, 76, 220, false]]) {
  const r = place(top, bottom, vh);
  const clear = r.up ? r.to <= top : r.from >= bottom;
  ok(r.from >= 0 && r.to <= vh && r.h > 0 && clear && r.up === up,
    "header " + top + "-" + bottom + " in " + vh + ": opens " + (r.up ? "up" : "down") + ", " + r.from + " to " + r.to);
}
// The same element is reused: a downward opening clears the earlier bottom.
ok(place(200, 236, 800).up === false, "downward opening sets no bottom");

process.exit(failed ? 1 : 0);
