// Security pass 2026-12-07, battle test: sessions and sign in.
//   node scripts/test-security-attacks-sessions.mjs
import { newAttackWorld, attack, check, sha } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld();
const d = w.d, A = w.A;
const leads = "/api/clients/" + A + "/gm/leads";
const out = (r) => r.status === 401 || r.status === 403;
const raw = (tok, path) => w.req("GET", path || leads, undefined, { headers: { Authorization: "Bearer " + tok } });

check("set up: the owner's session works", (await w.as("GET", leads, undefined, "owner1")).status === 200);
// ---- made up and tampered credentials ----
attack("no credential at all", await w.req("GET", leads), out);
attack("a made up capt_ token", await raw("capt_" + "a".repeat(40)), out);
attack("the stored HASH of a real token used as the token (database leak)", await raw("capt_" + sha(w.tokens.owner1)), out);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const none = b64({ alg: "none", typ: "JWT" }) + "." + b64({ email: "dev@apex.test", email_verified: true, aud: "test", iss: "https://securetoken.google.com/test", sub: "x", exp: Math.floor(Date.now() / 1000) + 600, iat: Math.floor(Date.now() / 1000) }) + ".";
attack("a staff Google token with algorithm none", await raw(none, "/api/clients"), out);
const real = w.tokens.dev.split(".");
const forgedBody = b64(Object.assign(JSON.parse(Buffer.from(real[1], "base64url").toString()), { email: "alice@apex.test" }));
attack("a real staff token with the email swapped (signature no longer matches)", await raw(real[0] + "." + forgedBody + "." + real[2], "/api/clients"), out);
attack("the vault service role claimed without its secret", await raw("vault", "/api/vault/clients"), out);
// ---- a session after the person or the business is gone ----
w.login("gone1", A, "staff", "Gone Person");
check("set up: the new staff login works", (await w.as("GET", leads, undefined, "gone1")).status === 200);
d.x("UPDATE client_auth_tokens SET expires_at = ? WHERE username = 'gone1'", new Date(Date.now() - 1000).toISOString());
attack("an expired session", await w.as("GET", leads, undefined, "gone1"), out);
d.x("UPDATE client_auth_tokens SET expires_at = ? WHERE username = 'gone1'", new Date(Date.now() + 3600000).toISOString());
d.x("DELETE FROM client_logins WHERE username = 'gone1'");
attack("a session whose login was deleted (token row left behind)", await w.as("GET", leads, undefined, "gone1"), out);
// A person turned off in People.
w.login("off1", A, "staff", "Off Person");
let peopleCols = d.q("PRAGMA table_info(login_people)").map((r) => r.name);
check("set up: the people table is in the test database", peopleCols.indexOf("status") !== -1, peopleCols.join());
d.x("INSERT INTO login_people (id, client_id, display_name, phone_e164, role, status, username) VALUES ('person-off1', ?, 'Off Person', '+18135550177', 'staff', 'disabled', 'off1')", A);
attack("a still valid session of a person turned off in People", await w.as("GET", leads, undefined, "off1"), out);
// A seller login row with no name must not become an owner.
w.login("blank-seller", A, "seller", null);
const bs = await w.as("GET", "/api/clients/" + A + "/gm/finance", undefined, "blank-seller");
attack("a salesperson login with an empty name reads the owner's Finance", bs, out, bs.text.slice(0, 120));
const bl = await w.as("GET", leads, undefined, "blank-seller");
attack("a salesperson login with an empty name reads every lead", bl, (r) => out(r) || !/Nina Lead/.test(r.text), bl.text.slice(0, 120));
// The business is archived, then access is switched off.
d.x("UPDATE clients SET status = 'archived' WHERE id = ?", w.B);
const arch = await w.as("GET", "/api/clients/" + w.B + "/gm/leads", undefined, "owner2");
log("TRACE a session of an archived business -> " + arch.status + " (reported, not judged here)");
d.x("UPDATE clients SET status = 'active' WHERE id = ?", w.B);
// ---- password guessing ----
let codes = [];
for (let i = 0; i < 14; i++) { const r = await w.req("POST", "/api/auth/client-login", { username: "owner1", password: "guess-" + i }, { ip: "198.51.100.77" }); codes.push(r.status); }
attack("14 password guesses for one username from one address", codes.join(","), codes.slice(-3).every((c) => c === 429), codes.join(","));
let codes2 = [];
for (let i = 0; i < 40; i++) { const r = await w.req("POST", "/api/auth/client-login", { username: "user-" + i, password: "x" }, { ip: "198.51.100.78" }); codes2.push(r.status); }
attack("40 guesses over 40 usernames from one address", codes2.filter((c) => c === 429).length + " refused as too many", codes2.slice(-3).every((c) => c === 429), codes2.join(","));
process.exit(process.exitCode || 0);
