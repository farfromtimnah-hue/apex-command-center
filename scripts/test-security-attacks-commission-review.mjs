// Security pass 2026-12-08, battle test: the owner has a commission review waiting on a lead
// (only the owner may dismiss it). The salesperson on that lead edits the commission, which
// used to clear the owner's review without the owner seeing it.
//   node scripts/test-security-attacks-commission-review.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld();
const d = w.d;
const P = "/api/clients/" + w.A + "/gm/leads/" + w.leadA;
const review = () => d.one("SELECT commission_review_json AS j, comissao AS c FROM gm_leads WHERE id = ?", w.leadA);
d.x("UPDATE gm_leads SET comissao = 500, commission_review_json = ? WHERE id = ?", JSON.stringify({ expected: 500, at: "2026-12-01" }), w.leadA);
const dis = await w.as("POST", P + "/commission-review/dismiss", {}, "seller-sam");
attack("the salesperson dismisses the owner's commission review directly", dis, dis.status === 403 && !!review().j);
const put = await w.as("PUT", P, { comissao: 9000, _reason: "mine" }, "seller-sam");
log("TRACE the salesperson edits the commission -> " + put.status + ", commission now " + review().c + " (whether a salesperson may set it is a decision, see the report)");
attack("the salesperson's commission edit wipes the owner's pending review", put, !!review().j, "review after the edit: " + review().j);
const own = await w.as("PUT", P, { comissao: 700 }, "owner1");
check("the owner's own commission edit still clears the review", own.status === 200 && !review().j, own.status + " " + review().j);
process.exit(process.exitCode || 0);
