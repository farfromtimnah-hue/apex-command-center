// The Home card "Customer responses": a stopped flow's server written reason
// reads in the owner's language, rows stored in English only included.
//
//   node scripts/test-home-card-reason-language.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
let passed = 0, failed = 0;
const ok = (c, name, extra) => { if (c) { passed++; } else { failed++; console.log("FAIL " + name + (extra ? "  " + extra : "")); } };

const gm = read("gm.js"), worker = read("worker/index.js");
const src = gm.slice(gm.indexOf("function gmConReasonText"), gm.indexOf("function gmConResponsesCardHtml"));
const say = (en, reason) => vm.runInNewContext(src + "; gmConReasonText(reason)", { reason, gmT: (pt, e) => en ? e : pt });

const old = "This project already has contract CON-0037 (completed). Open it from the project.";
ok(say(false, old) === "Este projeto já tem o contrato CON-0037 (assinado pelos dois). Abra pelo projeto.", "old contract row in Portuguese", say(false, old));
ok(say(true, old) === old, "English owner unchanged");
ok(say(false, old + "\u001eFrase do servidor.") === "Frase do servidor.", "a two language row shows the server's Portuguese");
// Every fixed reason the Worker writes in English only has a Portuguese line.
const fixed = [...worker.matchAll(/gm(?:Est|ContractChainInvoice)\w*Stopped\(env, \w+, (?:null, |cid, )?"([^"]+)"(?: \+|, job\.id\)|\))/g)].map(m => m[1]);
ok(fixed.length >= 6, "the Worker's fixed reasons were found", String(fixed.length));
for (const f of fixed) {
  const sample = /: $/.test(f) ? f + "x" : f;
  ok(say(false, sample) !== sample, "Portuguese for: " + f);
}
ok(say(false, "something the owner typed") === "something the owner typed", "unknown words stay as written");

console.log(passed + " passed, " + failed + " failed");
process.exit(failed ? 1 : 0);
