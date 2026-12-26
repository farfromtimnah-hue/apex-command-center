// Security pass 2026-12-08, battle test: the vault connector's self test route took SQL from
// the caller and RAN it. Its table check only read the word after FROM or JOIN, so
// "FROM clients, client_logins" passed, and the row count that came back was a yes/no oracle:
// a holder of the (non finance) vault token could read login hashes, stored tokens and the
// finance tables one bit at a time.
//   node scripts/test-security-attacks-vault-selftest.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld({ env: { VAULT_SERVICE_TOKEN: "vault-token-for-tests-0000000000", VAULT_SERVICE_TOKEN_ALICE: "alice-token-for-tests-0000000000" } });
const st = (sql, tok, extra) => w.req("POST", "/api/vault/selftest", Object.assign({ sql: sql }, extra || {}), { headers: { Authorization: "Bearer " + (tok || "vault-token-for-tests-0000000000") } });
const ran = (r) => r.status === 200 && r.json && typeof r.json.row_count === "number";
// The oracle: does owner1's password hash start with 'x'? (it is 'x' in this test database)
const yes = await st("SELECT 1 FROM clients, client_logins WHERE client_logins.username = 'owner1' AND client_logins.password_hash LIKE 'x%'");
const no = await st("SELECT 1 FROM clients, client_logins WHERE client_logins.username = 'owner1' AND client_logins.password_hash LIKE 'q%'");
attack("read a login's password hash one letter at a time through the row count", yes, !(ran(yes) && ran(no) && yes.json.row_count !== no.json.row_count), "row counts: " + (yes.json && yes.json.row_count) + " vs " + (no.json && no.json.row_count));
attack("the non finance token counts rows of a finance table", await st("SELECT 1 FROM clients, invoices"), (r) => !ran(r));
attack("a quoted table name", await st('SELECT 1 FROM "oauth_tokens"'), (r) => !ran(r));
attack("a table name in parentheses", await st("SELECT 1 FROM(oauth_tokens)"), (r) => !ran(r));
for (const [label, sql] of [["INSERT", "INSERT INTO clients (id, name) VALUES ('x', 'x')"], ["DELETE", "DELETE FROM clients"], ["two statements", "SELECT 1; DELETE FROM clients"], ["a finance table by name", "SELECT * FROM invoices"]]) {
  attack(label + " through the self test", await st(sql), (r) => r.status === 403);
}
const fine = await st("SELECT id FROM clients");
check("the self test still says whether a plain read would be allowed, without running it", fine.status === 200 && fine.json.blocked === false && fine.json.row_count === undefined, fine.text.slice(0, 160));
check("no token is still 401", (await w.req("POST", "/api/vault/selftest", { sql: "SELECT 1 FROM clients" })).status === 401);
check("the business count is unchanged", w.d.q("SELECT 1 FROM clients").length === 2);
process.exit(process.exitCode || 0);
