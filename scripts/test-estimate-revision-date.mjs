// A revision asks for its "Valid until" date, and the server stores the date asked for.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const read = (f) => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");
const cut = (src, name) => { const a = src.search(new RegExp("(async )?function " + name + "\\(")); return src.slice(a, src.indexOf("\n}\n", a) + 3); };
const gm = read("gm.js"), worker = read("worker/index.js");
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString("en-CA"); };

// Portal
let sheet = "", picked = null, input = "";
const ui = { gmT: (p, e) => e, escHtml: String, formatDate: String, localDateStr: (d) => (d || new Date()).toLocaleDateString("en-CA"),
  gmSheetOpen: (t, h) => { sheet = h; }, gmSheetClose: () => {}, gmToast: () => {}, document: { getElementById: () => ({ value: input }) } };
vm.createContext(ui);
vm.runInContext("var gmEstValidAsk = null;" + ["gmEstValidSuggest", "gmEstAskValidUntil", "gmEstValidPick"].map((n) => cut(gm, n)).join(""), ui);

const live = { created_at: day(-5) + " 10:00:00", valid_until: day(25) };
ui.gmEstAskValidUntil(live, (d) => { picked = d; });
assert.ok(sheet.includes('value="' + day(30) + '"'), "offers the same length from today");
assert.ok(sheet.includes("Keep " + day(25)), "a date still ahead can be kept");
ui.gmEstValidPick(true); assert.equal(picked, day(25));

picked = null;
ui.gmEstAskValidUntil({ created_at: day(-60), valid_until: day(-30) }, (d) => { picked = d; });
assert.ok(!sheet.includes("Keep ") && sheet.includes("has passed"), "a passed date cannot be kept");
input = day(-1); ui.gmEstValidPick(false); assert.equal(picked, null, "a past date is refused");
input = day(14); ui.gmEstValidPick(false); assert.equal(picked, day(14));

// Server
async function revise(body) {
  let stored = null, status = 200;
  const ctx = { authenticate: async () => ({}), requireClientAccess: () => true, gmEstSellerGuard: async () => null,
    gmEstLoad: async () => ({ status: "expired", revision: 1, number: "E1", valid_until: "2026-01-01", options: [] }),
    actorName: () => "x", gmEstNewToken: () => "t", crypto: { randomUUID: () => "new" }, gmStr: (v, n) => (v ? String(v).slice(0, n) : null),
    gmEstWriteExtraFields: async () => {}, gmEstWriteOptions: async () => {}, gmLogLeadEvents: async () => {},
    jsonOk: (d) => d, jsonErr: (m, s) => { status = s || 400; return m; } };
  const env = { DB: { prepare: (sql) => ({ bind: (...a) => ({ first: async () => ({ r: 1 }), run: async () => { if (sql.startsWith("INSERT INTO gm_estimates")) { stored = a[12]; } } }) }) } };
  vm.createContext(ctx);
  vm.runInContext(cut(worker, "gmEstNextRevision") + cut(worker, "handlePostGmEstimateRevise"), ctx);
  await ctx.handlePostGmEstimateRevise("c", "e", { json: async () => { if (body === undefined) { throw new Error("no body"); } return body; } }, env);
  return { stored, status };
}
assert.equal((await revise({ valid_until: "2027-02-03" })).stored, "2027-02-03", "the asked date is stored");
assert.equal((await revise(undefined)).stored, "2026-01-01", "an older app keeps the old date");
const bad = await revise({ valid_until: "soon" });
assert.ok(bad.stored === null && bad.status === 400, "a bad date writes nothing");
console.log("ok  revision date: portal asks, server stores it");
