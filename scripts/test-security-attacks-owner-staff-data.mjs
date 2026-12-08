// Security pass 2026-12-08, battle test: what a business's own logins get from the two
// portal routes that had no check of their own: Apex's internal sales notes about that
// business (lead stage, temperature, next step, where it came from, who referred it), the
// owner's contacts for a salesperson, and the consultant's own task list.
//   node scripts/test-security-attacks-owner-staff-data.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld();
const d = w.d, A = w.A;
d.x("UPDATE clients SET lead_stage = 'negotiation', lead_temperature = 'cold-SECRET', next_step = 'SECRET push the upsell', next_step_set_by = 'rafa', source_type = 'partner', source_detail = 'SECRET source', stage_changed_by = 'alice-SECRET', plan_changed_by = 'dev-SECRET', contacts = ?, whatsapp = '8135550100' WHERE id = ?", JSON.stringify([{ name: "Owner Spouse", phone: "8135550177-SECRETCONTACT" }]), A);
d.x("INSERT INTO tasks (id, client_id, type, description, status) VALUES ('t-c', ?, 'client', 'Send your logo', 'open')", A);
d.x("INSERT INTO tasks (id, client_id, type, description, status) VALUES ('t-k', ?, 'consultant', 'SECRET: client is behind on payments, raise it', 'open')", A);
const rec = (who) => w.as("GET", "/api/clients/" + A, undefined, who);
const tasks = (who, q) => w.as("GET", "/api/clients/" + A + "/tasks" + (q || ""), undefined, who);
for (const who of ["owner1", "partner1", "staff1", "seller-sam"]) {
  const r = await rec(who);
  attack(who + " reads Apex's internal sales notes about the business from its own record", r, r.status !== 200 || !/SECRET (push|source)|cold-SECRET|alice-SECRET|dev-SECRET|"lead_stage"/.test(r.text), (r.text.match(/"(next_step|lead_temperature|source_detail|lead_stage)":"[^"]*"/) || [""])[0]);
}
const sr = await rec("seller-sam");
attack("a salesperson reads the owner's private contact list from the business record", sr, sr.status !== 200 || !/SECRETCONTACT/.test(sr.text));
const own = await rec("owner1");
check("the owner still gets the business record the portal needs (name, logo, plan, switches, own contacts)", own.status === 200 && own.json.client.name === "Sunrise Builders" && "daily_log_enabled" in own.json.client && "plan" in own.json.client && /SECRETCONTACT/.test(own.text), own.text.slice(0, 200));
for (const q of ["", "?type=consultant"]) {
  const t = await tasks("owner1", q);
  attack("the owner asks for tasks" + (q ? " with " + q : "") + " and gets the consultant's own list", t, t.status !== 200 || !/SECRET/.test(t.text), t.text.slice(0, 160));
}
const mine = await tasks("owner1");
check("the owner still gets their own tasks", mine.status === 200 && /Send your logo/.test(mine.text));
const st = await w.as("GET", "/api/clients/" + A + "/tasks", undefined, "dev");
check("Apex staff still see both kinds", st.status === 200 && /SECRET/.test(st.text) && /Send your logo/.test(st.text));
const sd = await w.as("GET", "/api/clients/" + A, undefined, "dev");
check("Apex staff still see the sales fields", sd.status === 200 && /cold-SECRET/.test(sd.text));
attack("the owner of business B asks for A's record and tasks", await w.as("GET", "/api/clients/" + A + "/tasks", undefined, "owner2"), (r) => r.status === 403);
process.exit(process.exitCode || 0);
