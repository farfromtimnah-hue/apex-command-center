// Security pass 2026-12-07, battle test: (1) a scheduling link that staff skipped, or that
// ran out, used to book anyway; (2) a salesperson fetching photos of another salesperson's project.
//   node scripts/test-security-attacks-dead-link-and-photos.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld();
const d = w.d, A = w.A;
// ---- (1) dead scheduling links ----
for (const st of ["skipped", "expired"]) {
  const tok = "deadlink" + st;
  d.x("INSERT INTO scheduling_requests (id, token, client_id, client_name, week_start, week_end, status) VALUES (?, ?, ?, 'Sunrise Builders', '2026-12-14', '2026-12-20', ?)", "sr-" + st, tok, A, st);
  const r = await w.req("POST", "/api/scheduling/link/" + tok + "/book", { date: "2026-12-15", time: "10:00" });
  attack("book a meeting through a link that is " + st, r, r.status === 409, r.text.slice(0, 120));
  const n = await w.req("POST", "/api/scheduling/link/" + tok + "/none", { note: "pwned" });
  attack("write 'none of these work' feedback on a link that is " + st, n, n.status === 409 && d.one("SELECT status FROM scheduling_requests WHERE token = ?", tok).status === st, n.status + " " + n.text.slice(0, 100));
}
check("no session and no booking was made", d.q("SELECT 1 FROM scheduling_bookings").length === 0);
// ---- (2) photos of another salesperson's project ----
d.x("INSERT INTO gm_jobs (id, client_id, obra, lead_id) VALUES ('job-nina', ?, 'Nina project', ?)", A, w.leadA2);
d.x("INSERT INTO gm_job_punch_items (id, client_id, job_id, text, photo_r2_key) VALUES ('punch-nina', ?, 'job-nina', 'fix door', 'punch-photos/client-1/p.jpg')", A);
d.x("INSERT INTO gm_job_condition_photos (id, client_id, job_id, r2_key) VALUES ('cond-nina', ?, 'job-nina', 'condition-photos/client-1/c.jpg')", A);
await w.env.ASSETS.put("punch-photos/client-1/p.jpg", "NINA PUNCH PHOTO");
await w.env.ASSETS.put("condition-photos/client-1/c.jpg", "NINA CONDITION PHOTO");
const P = "/api/clients/" + A + "/gm/";
const own = await w.as("GET", P + "punch/punch-nina/photo", undefined, "owner1");
check("set up: the owner opens the photo", own.status === 200 && /NINA PUNCH/.test(own.text), own.status + " " + own.text.slice(0, 80));
attack("salesperson Sam opens a punch list photo of Nina's project", await w.as("GET", P + "punch/punch-nina/photo", undefined, "seller-sam"), (r) => r.status >= 400 && !/NINA/.test(r.text));
attack("salesperson Sam opens a condition photo of Nina's project", await w.as("GET", P + "jobs/job-nina/condition-photos/cond-nina/file", undefined, "seller-sam"), (r) => r.status >= 400 && !/NINA/.test(r.text));
const nina = await w.as("GET", P + "punch/punch-nina/photo", undefined, "seller-nina");
check("Nina still opens her own project's photo", nina.status === 200, nina.status + " " + nina.text.slice(0, 80));
process.exit(process.exitCode || 0);
