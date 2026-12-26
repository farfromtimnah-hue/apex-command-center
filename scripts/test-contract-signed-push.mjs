// The owner gets one push when the customer signs a contract (2026-12-23).
// Real Worker functions, stubbed push. No network.
//
//   node scripts/test-contract-signed-push.mjs
import { makeDb, build, baseStubs, workerSrc } from "./fixtures/d1-shim.mjs";

let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) fail++; };

async function run(language, leadId) {
  const d = makeDb([]);
  d.raw.exec("CREATE TABLE users (email TEXT PRIMARY KEY, client_id TEXT, role TEXT)");
  d.raw.exec("CREATE TABLE client_logins (username TEXT PRIMARY KEY, client_id TEXT, seller_name TEXT)");
  d.raw.exec("CREATE TABLE login_people (client_id TEXT, username TEXT, role TEXT, language TEXT)");
  d.raw.prepare("INSERT INTO client_logins VALUES ('owner1', 'c1', NULL)").run();
  d.raw.prepare("INSERT INTO client_logins VALUES ('seller1', 'c1', 'Bob')").run();
  d.raw.prepare("INSERT INTO login_people VALUES ('c1', 'owner1', 'client', ?)").run(language);
  const calls = [];
  const F = build(["gmContractSignedPush", "gmClientPushTargets", "gmOwnerPushLang"], [], Object.assign({}, baseStubs, {
    pushToUsers: async (env, targets, payload) => { calls.push({ targets, payload }); },
    contractDisplayNumber: () => "CON-7"
  }));
  await F.gmContractSignedPush({ DB: d.DB }, { client_id: "c1", lead_id: leadId }, "Ana Silva");
  return calls;
}

const en = await run("en", "l1");
ok(en.length === 1 && en[0].payload.title === "Contract signed", "English owner: one push, English title");
ok(en[0].payload.body === "Ana Silva signed the contract CON-7", "body names the signer and the contract");
ok(en[0].targets.length === 1 && en[0].targets[0] === "login:owner1", "only the owner is told, not a salesperson");
ok(en[0].payload.url === "/portal.html?tab=gmcrm&lead=l1", "opens the lead");
const pt = await run("pt", null);
ok(pt[0].payload.title === "Contrato assinado" && pt[0].payload.url === "/portal.html?tab=analytics", "Portuguese title; no lead opens the analytics tab");

const src = workerSrc.slice(workerSrc.indexOf("async function handlePostPublicContractSign"), workerSrc.indexOf("async function gmContractChainInvoice("));
ok(src.indexOf("if (!c.flow_stopped) { await gmContractSignedPush(env, c, signer); }") > src.indexOf("gmContractChainInvoice(env, request, c, signer)"), "the signing route sends it after the invoice step");
ok(/async function gmContractChainInvoiceStopped\(env, c, reasonBoth\) \{\s*c\.flow_stopped = true;/.test(workerSrc), "a stopped flow keeps its own push only, never two");
process.exit(fail ? 1 : 0);
