// A business's own logins reach the project supplier list (they were refused at
// the client allowlist), and no one reaches another business's project.
//
//   node scripts/test-security-attacks-job-suppliers.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};

const w = await newAttackWorld();
const d = w.d;
d.x("INSERT INTO gm_jobs (id, client_id, obra) VALUES ('job-a1', ?, 'Our roof')", w.A);
d.x("INSERT INTO gm_jobs (id, client_id, obra) VALUES ('job-b1', ?, 'Rival roof')", w.B);
d.x("INSERT INTO gm_job_suppliers (id, client_id, job_id, name) VALUES ('sup-b1', ?, 'job-b1', 'Rival Lumber')", w.B);
const url = (biz, job) => "/api/clients/" + biz + "/gm/jobs/" + job + "/suppliers";
const denied = function (r) { return r.status === 403 || r.status === 404; };
const names = () => d.q("SELECT name FROM gm_job_suppliers WHERE removed_at IS NULL ORDER BY name").map(r => r.name).join(",");

for (const who of ["owner1", "partner1", "fin1", "staff1"]) {
  const add = await w.as("POST", url(w.A, "job-a1"), { name: "Supply of " + who }, who);
  check(who + " adds a supplier to their own project", add.status === 200, add.status + " " + add.text.slice(0, 120));
  const list = await w.as("GET", url(w.A, "job-a1"), undefined, who);
  check(who + " reads their own project's suppliers", list.status === 200 && list.text.includes("Supply of " + who), list.status + " " + list.text.slice(0, 120));
  attack(who + " reads another business's project by its id", await w.as("GET", url(w.A, "job-b1"), undefined, who), denied);
  attack(who + " reads through the other business's address", await w.as("GET", url(w.B, "job-b1"), undefined, who), denied);
  attack(who + " adds to another business's project by its id", await w.as("POST", url(w.A, "job-b1"), { name: "Planted" }, who), denied);
  attack(who + " adds through the other business's address", await w.as("POST", url(w.B, "job-b1"), { name: "Planted" }, who), denied);
  attack(who + " removes the other business's supplier", await w.as("POST", url(w.A, "job-b1"), { remove_id: "sup-b1" }, who), denied);
  await w.as("POST", url(w.A, "job-a1"), { remove_id: "sup-b1" }, who);
  await w.as("POST", url(w.A, "job-a1"), { id: "sup-b1", name: "Taken" }, who);
}
check("the other business's supplier is untouched, nothing planted", names().includes("Rival Lumber") && !/Planted|Taken/.test(names()), names());
attack("the other owner reads our project", await w.as("GET", url(w.A, "job-a1"), undefined, "owner2"), denied);

const seller = Object.keys(w.tokens).find(k => /^seller(?!-b)/.test(k));
check("there is a salesperson login", !!seller, Object.keys(w.tokens).join());
attack("salesperson reads suppliers", await w.as("GET", url(w.A, "job-a1"), undefined, seller), denied);
attack("salesperson adds a supplier", await w.as("POST", url(w.A, "job-a1"), { name: "Planted" }, seller), denied);

process.exit(process.exitCode || 0);
