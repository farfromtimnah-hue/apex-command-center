// Revising the same estimate twice never makes two drafts with the same -R number.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const worker = fs.readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
const cut = (name) => { const a = worker.search(new RegExp("(async )?function " + name + "\\(")); return worker.slice(a, worker.indexOf("\n}\n", a) + 3); };

// A tiny table of revisions for EST-0031 that the helper reads through the same SQL.
const rows = [1];
const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => ({ r: Math.max(...rows) }) }) }) } };
const ctx = {};
vm.createContext(ctx);
vm.runInContext(cut("gmEstNextRevision"), ctx);

// The sent estimate is R1; its first revision is R2; revising R1 again must be R3, not R2.
let n = await ctx.gmEstNextRevision(env, "c", "EST-0031", 1); assert.equal(n, 2); rows.push(n);
n = await ctx.gmEstNextRevision(env, "c", "EST-0031", 1); assert.equal(n, 3, "second revise of the same estimate gets the next free number");
rows.push(n);
n = await ctx.gmEstNextRevision(env, "c", "EST-0031", 1); assert.equal(n, 4);

// Both writers (the Revise button and Edit-on-a-sent-estimate) use it; neither does revision + 1 by itself.
for (const h of ["handlePutGmEstimate", "handlePostGmEstimateRevise"]) {
  const src = cut(h);
  assert.ok(src.includes("gmEstNextRevision("), h + " uses the shared next-number helper");
  assert.ok(!/est\.revision\s*\+\s*1/.test(src), h + " does not add 1 to the opened revision");
}
console.log("ok  estimate revision numbers stay unique");
