// Lead card redesign, phase 2: the switch. One flag, off for everyone, and a per browser preview (?leadcard=2).
//
//   node scripts/test-lead-card-switch.mjs
//
// The old card (gmRenderLeadSheet in gm.js) must stay exactly as it is and be the one that shows unless the flag is on
// or this browser asked for the preview, and only inside the portal look (html.bs-ui or html.portal-ui). Pages that use
// plain gm.css never see the new card.
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const src = readFileSync(new URL("lead-card.js", root), "utf8");
const gm = readFileSync(new URL("gm.js", root), "utf8");

let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + " got " + JSON.stringify(actual)));
};

function load(o) {
  o = o || {};
  const store = Object.assign({}, o.store || {});
  const log = [];
  const ctx = {
    console, Date, Math, JSON, Object, Array, String, Number, RegExp, Promise, setTimeout, clearTimeout, encodeURIComponent,
    navigator: { userAgent: "x" },
    document: { documentElement: { classList: { contains: (c) => (o.classes || []).includes(c) } }, querySelector: () => null, getElementById: () => null },
    location: { search: o.search || "" },
    localStorage: o.storageBroken
      ? { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } }
      : { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    isEn: () => true, escHtml: (s) => String(s),
    gmDetailLead: { id: "l1", cliente: "Camila Lima" },
    gmLeadsData: { leads: [{ id: "l1", cliente: "Camila Lima" }] },
    __log: log,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext("function gmT(pt, en) { return isEn() ? en : pt; }", ctx);
  vm.runInContext("function gmRenderLeadSheet() { __log.push('old'); }\nfunction gmOpenLead(idx) { __log.push('open' + idx); gmDetailLead = gmLeadsData.leads[idx]; gmRenderLeadSheet(); }", ctx);
  vm.runInContext(src, ctx);
  // The tests below that say "flag off" set it off here; the ones that say "flag on" pass flag: true (the shipped value is checked once, below).
  vm.runInContext("GM_LEAD_CARD_V2 = " + (o.flag === true ? "true" : "false") + ";", ctx);
  // The real new card needs the whole page; here it only records that it was chosen (or throws, to prove the fallback).
  vm.runInContext(o.v2throws ? "gmRenderLeadSheetV2 = function() { throw new Error('boom'); };" : "gmRenderLeadSheetV2 = function() { __log.push('new'); };", ctx);
  ctx.__store = store;
  return ctx;
}
const run = (ctx) => { ctx.__log.length = 0; vm.runInContext("gmRenderLeadSheet()", ctx); return ctx.__log.slice(); };

t("the flag exists and is ON (phase 8: the new card is the default in the portal look)", /\nvar GM_LEAD_CARD_V2 = true;/.test("\n" + src), true);
t("gm.js still has gmRenderLeadSheet, untouched by the switch", /\nfunction gmRenderLeadSheet\(\) \{\n  var lead = gmDetailLead;/.test("\n" + gm), true);
t("gm.js does not mention the new card's render function inside gmRenderLeadSheet", !/function gmRenderLeadSheet\(\)[\s\S]{0,400}V2/.test(gm), true);

// resolve
{
  const c = load({ classes: ["portal-ui"] });
  t("?leadcard=2 turns the preview on and stores it", [c.gmLcPreviewResolve("?leadcard=2", null).on, c.gmLcPreviewResolve("?leadcard=2", null).write], [true, "2"]);
  t("?leadcard=0 turns it off and remembers that choice on this browser", [c.gmLcPreviewResolve("?leadcard=0", "2").on, c.gmLcPreviewResolve("?leadcard=0", "2").off, c.gmLcPreviewResolve("?leadcard=0", "2").write], [false, true, "0"]);
  t("?leadcard=default forgets the choice", [c.gmLcPreviewResolve("?leadcard=default", "0").on, c.gmLcPreviewResolve("?leadcard=default", "0").off, c.gmLcPreviewResolve("?leadcard=default", "0").write], [false, false, "default"]);
  t("a stored 0 stays off on the next visit", [c.gmLcPreviewResolve("", "0").on, c.gmLcPreviewResolve("", "0").off, c.gmLcPreviewResolve("", "0").write], [false, true, null]);
  t("no parameter keeps what was stored (on)", [c.gmLcPreviewResolve("", "2").on, c.gmLcPreviewResolve("", "2").write], [true, null]);
  t("no parameter and nothing stored is off", c.gmLcPreviewResolve("", null).on, false);
  t("other values do nothing", c.gmLcPreviewResolve("?leadcard=7", null).on, false);
  t("it reads the parameter among others", c.gmLcPreviewResolve("?tab=crm&leadcard=2&x=1", null).on, true);
}

// dispatch
t("flag off, no preview: the old card", run(load({ classes: ["portal-ui"] })), ["old"]);
t("preview on, portal look: the new card", run(load({ classes: ["portal-ui"], search: "?leadcard=2" })), ["new"]);
t("preview on, staff look (bs-ui): the new card", run(load({ classes: ["bs-ui"], search: "?leadcard=2" })), ["new"]);
t("if the new card ever throws, the old card shows instead", (() => { const c = load({ classes: ["portal-ui"], search: "?leadcard=2", v2throws: true }); c.console = { error() {} }; return run(c); })(), ["old"]);
t("preview on but a page with plain gm.css: the old card", run(load({ classes: [], search: "?leadcard=2" })), ["old"]);
t("a stored preview survives a reload", run(load({ classes: ["portal-ui"], store: { apex_leadcard_preview: "2" } })), ["new"]);
t("?leadcard=0 stores 0 in place of the preview and the old card shows", (() => { const c = load({ classes: ["portal-ui"], search: "?leadcard=0", store: { apex_leadcard_preview: "2" } }); return [run(c), c.__store.apex_leadcard_preview]; })(), [["old"], "0"]);
t("?leadcard=default removes the stored choice", (() => { const c = load({ classes: ["portal-ui"], search: "?leadcard=default", store: { apex_leadcard_preview: "0" } }); return "apex_leadcard_preview" in c.__store; })(), false);
// the flag is ON: everyone in the portal look gets the new card, except a browser that chose the old one
t("flag on, nothing stored: the new card", run(load({ classes: ["portal-ui"], flag: true })), ["new"]);
t("flag on, staff look (bs-ui): the new card", run(load({ classes: ["bs-ui"], flag: true })), ["new"]);
t("flag on, plain gm.css page: the old card", run(load({ classes: [], flag: true })), ["old"]);
t("flag on, this browser chose ?leadcard=0: the old card", run(load({ classes: ["portal-ui"], flag: true, search: "?leadcard=0" })), ["old"]);
t("flag on, a stored 0 from an earlier visit: the old card", run(load({ classes: ["portal-ui"], flag: true, store: { apex_leadcard_preview: "0" } })), ["old"]);
t("flag on, ?leadcard=default after a 0: the new card again", run(load({ classes: ["portal-ui"], flag: true, search: "?leadcard=default", store: { apex_leadcard_preview: "0" } })), ["new"]);
t("flag on, new card throws: the old card shows instead", (() => { const c = load({ classes: ["portal-ui"], flag: true, v2throws: true }); c.console = { error() {} }; return run(c); })(), ["old"]);
t("flag on, blocked storage: the new card", run(load({ classes: ["portal-ui"], flag: true, storageBroken: true })), ["new"]);
t("?leadcard=2 writes the preview to localStorage", load({ classes: ["portal-ui"], search: "?leadcard=2" }).__store.apex_leadcard_preview, "2");
t("blocked storage never breaks the card: the old card still shows", run(load({ classes: ["portal-ui"], storageBroken: true })), ["old"]);
t("blocked storage with ?leadcard=2 still shows the new card for this visit", run(load({ classes: ["portal-ui"], storageBroken: true, search: "?leadcard=2" })), ["new"]);
t("gmLeadCardV2On is false with no portal look even when the flag is on", (() => { const c = load({ classes: [] }); vm.runInContext("GM_LEAD_CARD_V2 = true", c); return vm.runInContext("gmLeadCardV2On()", c); })(), false);
t("gmLeadCardV2On is true with the flag on in the portal look and no preview", (() => { const c = load({ classes: ["portal-ui"] }); vm.runInContext("GM_LEAD_CARD_V2 = true", c); return [vm.runInContext("gmLeadCardV2On()", c), run(c)]; })(), [true, ["new"]]);

// the selected person resets each time the card opens
{
  const c = load({ classes: ["portal-ui"], search: "?leadcard=2" });
  vm.runInContext("gmLcSel = 'spouse'; gmLcSelLead = 'l1';", c);
  vm.runInContext("gmOpenLead(0)", c);
  t("opening a lead puts the person back to the default", vm.runInContext("gmLcSel", c), "");
}

console.log(fails ? "\n" + fails + " check(s) failed" : "\nall checks passed");
process.exit(fails ? 1 : 0);
