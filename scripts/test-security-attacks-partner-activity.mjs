// Security pass 2026-12-07, battle test: a partner login reading the sign in history and the
// lost device review of the owner and of another partner.
//   node scripts/test-security-attacks-partner-activity.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld();
const d = w.d, A = w.A;
w.login("partner2", A, "partner", "Paul Partner");
const person = (id, role, user, phone) => d.x("INSERT INTO login_people (id, client_id, display_name, phone_e164, role, status, username) VALUES (?, ?, ?, ?, ?, 'active', ?)", id, A, id, phone, role, user);
person("p-owner", "client", "owner1", "+18135550101"); person("p-partner1", "partner", "partner1", "+18135550102"); person("p-partner2", "partner", "partner2", "+18135550103"); person("p-staff", "staff", "staff1", "+18135550104");
for (const id of ["p-owner", "p-partner1", "p-partner2", "p-staff"]) { d.x("INSERT INTO login_activity (id, client_id, person_id, kind, at, country, device_label) VALUES (?, ?, ?, 'login', ?, 'US', 'SECRET-DEVICE-' || ?)", "la-" + id, A, id, new Date().toISOString(), id); }
const act = (who, id) => w.as("GET", "/api/gm/activity?person=" + id, undefined, who);
const no = (r) => r.status === 403 && !/SECRET-DEVICE/.test(r.text);
attack("a partner reads the OWNER's sign in history", await act("partner1", "p-owner"), no);
attack("a partner reads ANOTHER partner's sign in history", await act("partner1", "p-partner2"), no);
attack("a partner reads the owner's lost device review", await w.as("GET", "/api/gm/people/p-owner/loss-review", undefined, "partner1"), (r) => r.status === 403);
attack("a staff login reads anyone's sign in history", await act("staff1", "p-owner"), (r) => r.status === 403);
attack("the owner of business B reads a person of business A", await act("owner2", "p-staff"), (r) => r.status === 403 || r.status === 404);
const ok = (r) => r.status === 200 && /SECRET-DEVICE/.test(r.text);
check("the owner still reads everyone's history", ok(await act("owner1", "p-partner1")) && ok(await act("owner1", "p-owner")) && ok(await act("owner1", "p-staff")));
check("a partner still reads a staff person's history, and their own", ok(await act("partner1", "p-staff")) && ok(await act("partner1", "p-partner1")));
check("Apex staff still read it", ok(await act("dev", "p-owner")));
process.exit(process.exitCode || 0);
