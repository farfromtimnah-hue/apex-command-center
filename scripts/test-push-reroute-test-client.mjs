// Push re-route for TEST clients. A staff push about a client whose id starts with
// "test-" goes ONLY to role 'developer' (Nicole), never to rafa or alice. A real
// client id, or no client id, keeps the old recipients.
//
// The helper is cut out of the real worker/index.js and run against a fake users
// table (nothing real is read or sent). The call sites are checked in the real
// source: each one must pick its staff through the helper with its old roles.
//
//   node scripts/test-push-reroute-test-client.mjs
import { readFileSync } from "node:fs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
const src = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");

function cut(name, isAsync) {
  const head = (isAsync ? "async function " : "function ") + name + "(";
  const at = src.indexOf(head);
  if (at < 0) { throw new Error("not found: " + name); }
  let i = src.indexOf("{", at), depth = 0;
  for (; i < src.length; i++) { if (src[i] === "{") { depth++; } else if (src[i] === "}") { depth--; if (!depth) { break; } } }
  return src.slice(at, i + 1);
}
const code = cut("pushRolesForClient") + "\n" + cut("pushStaffRowsForClient", true) + "\n" + cut("pushRecipientsForClient", true) +
  "\nreturn { pushRolesForClient, pushStaffRowsForClient, pushRecipientsForClient };";
const lib = new Function(code)();

const USERS = [
  { email: "rafa@x.test", role: "rafa" }, { email: "alice1@x.test", role: "alice" },
  { email: "alice2@x.test", role: "alice" }, { email: "dev@x.test", role: "developer" },
  { email: "cli@x.test", role: "client" }
];
const env = { DB: { prepare(sql) {
  const m = /role IN \(([?,]+)\)/.exec(sql);
  return { bind(...roles) { return { async all() {
    if (!m || roles.length !== m[1].split(",").length) { throw new Error("bad sql: " + sql); }
    return { results: USERS.filter((u) => roles.includes(u.role)).map((u) => ({ email: u.email, role: u.role })) };
  } }; } };
} } };
const sorted = (a) => a.slice().sort();

// 1. A test client id: developer only, whatever roles were asked for.
for (const [label, roles, old] of [
  ["help request", ["rafa"], ["rafa@x.test"]],
  ["custom clause", ["developer", "rafa"], ["dev@x.test", "rafa@x.test"]],
  ["contract signed", ["rafa", "alice", "developer"], ["alice1@x.test", "alice2@x.test", "dev@x.test", "rafa@x.test"]]
]) {
  for (const id of ["test-client-temp-001", "test-other"]) {
    const got = await lib.pushRecipientsForClient(env, id, roles);
    ok(JSON.stringify(got) === JSON.stringify(["dev@x.test"]), label + ": " + id + " gives only the developer");
  }
  // 2. A real client id keeps the old recipients.
  for (const id of ["c1", "client-7", "latest-test-1", "Test-upper"]) {
    const got = await lib.pushRecipientsForClient(env, id, roles);
    ok(JSON.stringify(sorted(got)) === JSON.stringify(sorted(old)), label + ": real id " + id + " keeps the old recipients");
  }
  // 3. No client id, empty id, or a non-string keeps old behaviour.
  for (const id of [undefined, null, "", 0, {}]) {
    const got = await lib.pushRecipientsForClient(env, id, roles);
    ok(JSON.stringify(sorted(got)) === JSON.stringify(sorted(old)), label + ": id " + JSON.stringify(id) + " keeps the old recipients");
  }
}
{
  const rows = await lib.pushStaffRowsForClient(env, "test-x", ["developer", "rafa"]);
  ok(rows.length === 1 && rows[0].role === "developer", "rows helper: test client gives the developer row only");
  const rows2 = await lib.pushStaffRowsForClient(env, "c1", ["developer", "rafa"]);
  ok(rows2.length === 2, "rows helper: real client gives both rows");
  ok((await lib.pushRecipientsForClient(env, "c1", [])).length === 0, "no roles means nobody, never everyone");
}

// Call sites: each picks its staff through the helper with the SAME roles it had before.
function body(name) { return cut(name, true); }
const site = (fn, re, label) => ok(re.test(body(fn)), label);
site("handlePostHelpRequest", /pushRecipientsForClient\(env, id, \["rafa"\]\)/, "help request: helper, roles rafa");
ok(!/role = 'rafa'/.test(body("handlePostHelpRequest")), "help request: no raw rafa lookup left");
site("handlePostGmContractCustomClause", /pushRecipientsForClient\(env, id, \["developer", "rafa"\]\)/, "custom clause: helper, roles developer and rafa");
site("billingAlertPush", /pushRecipientsForClient\(env, clientId, \["developer", "rafa"\]\)/, "billing alert: helper, roles developer and rafa");
site("billingAlertBackup", /pushStaffRowsForClient\(env, row\.client_id, \["developer", "rafa"\]\)/, "billing alert backup: helper, same roles");
site("taskNoteNotify", /pushRecipientsForClient\(env, task\.client_id, \[roles\[i\]\]\)/, "task note: helper per role");
ok(/pushRecipientsForClient\(env, r\.client_id, \["rafa", "alice", "developer"\]\)/.test(src), "contract signed: helper, roles rafa alice developer");
ok(/pushRecipientsForClient\(env, clientId, \["rafa"\]\)/.test(src), "contract to sign: helper, role rafa");
ok(!/var pushRoles = /.test(src) && !/var askRole = /.test(src), "the two inline test rules are gone (one place now)");

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
