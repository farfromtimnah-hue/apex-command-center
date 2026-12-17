// Saving a lead field before the Pipeline list has loaded (the email box on the send sheet).
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("../gm.js", import.meta.url), "utf8");
const a = src.indexOf("function gmSaveLeadField");
const fn = src.slice(a, src.indexOf("\n}\n", a) + 3);
let done = false, toast = "";
const ctx = { gmDetailLead: null, gmLeadsData: null, gmPartnersData: null, console,
  gmApi: () => Promise.resolve({ lead: { id: "l1", email: "a@example.com" } }),
  gmLeadComputed: () => {}, gmLoadCrmSilent: () => {}, gmToast: (t) => { toast = t; } };
vm.createContext(ctx);
vm.runInContext(fn, ctx);
ctx.gmSaveLeadField("email", "a@example.com", () => { done = true; }, undefined, { id: "l1" });
await new Promise((r) => setTimeout(r, 10));
assert.equal(toast, "", "no error message");
assert.ok(done, "the sheet's own step runs after the save");
console.log("ok  a lead field saves before the Pipeline has loaded");
