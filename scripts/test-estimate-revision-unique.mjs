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

// The same helper against a real SQLite table: it counts voided / superseded rows and gaps,
// is per estimate number, and only ever looks at the one business's rows.
const { DatabaseSync } = await import("node:sqlite");
const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE gm_estimates (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, number TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, status TEXT)");
const add = (c, num, r, st) => db.prepare("INSERT INTO gm_estimates (id, client_id, number, revision, status) VALUES (?,?,?,?,?)").run(c + num + r + st + Math.random(), c, num, r, st);
const realEnv = { DB: { prepare: (sql) => ({ bind: (...b) => ({ first: async () => db.prepare(sql).get(...b) ?? null }) }) } };
add("biz1", "EST-0001", 1, "sent"); add("biz1", "EST-0001", 2, "void"); add("biz1", "EST-0001", 4, "superseded");
add("biz2", "EST-0001", 9, "sent");   // another business, same number: must be invisible
add("biz1", "EST-0002", 1, "sent");   // another estimate of the same business
assert.equal(await ctx.gmEstNextRevision(realEnv, "biz1", "EST-0001", 1), 5, "counts void/superseded rows and gaps, ignores other business");
assert.equal(await ctx.gmEstNextRevision(realEnv, "biz2", "EST-0001", 9), 10);
assert.equal(await ctx.gmEstNextRevision(realEnv, "biz1", "EST-0002", 1), 2, "per estimate number");
assert.equal(await ctx.gmEstNextRevision(realEnv, "biz1", "EST-0099", 3), 4, "no rows: falls back to the opened revision");
console.log("ok  next revision on a real table: scoped to the business, per number, void rows counted");
