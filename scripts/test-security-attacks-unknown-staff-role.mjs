// Security pass 2026-12-08, battle test: a signed in person whose role is none of Apex's
// staff roles and not a business (a users row with another role value: a leftover, a typo, a
// role added later). About 25 staff routes only asked "is someone signed in" and relied on
// the central gate, which only holds back BUSINESS sessions. Such a person read every
// business's list, notes, contacts, transcripts and calendar.
//   node scripts/test-security-attacks-unknown-staff-role.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld();
const d = w.d, A = w.A;
d.x("INSERT INTO sessions (id, client_id, client_name, date, status) VALUES ('sess-1', ?, 'SECRET Sunrise Builders session', '2026-12-01', 'approved')", A);
d.x("INSERT INTO client_notes (id, client_id, content) VALUES ('n1', ?, 'SECRET staff note')", A);
const ROUTES = [
  ["GET", "/api/clients"], ["GET", "/api/clients/engagement-dates"], ["GET", "/api/clients/" + A + "/notes"], ["POST", "/api/clients/" + A + "/notes", { content: "pwned", note: "pwned" }], ["GET", "/api/clients/" + A + "/contacts"],
  ["GET", "/api/clients/" + A + "/digital-presence"], ["GET", "/api/sessions"], ["GET", "/api/sessions/calendar"], ["GET", "/api/sessions/voice-flagged"], ["GET", "/api/sessions/sess-1/transcript"],
  ["GET", "/api/sessions/sess-1/pdf-data"], ["PATCH", "/api/sessions/sess-1/task-completions", { completions: {} }], ["POST", "/api/sessions/schedule", { client_id: A, date: "2026-12-30", time: "10:00" }],
  ["POST", "/api/sessions/sess-1/whatsapp", {}], ["POST", "/api/sessions/sess-1/reminder-sent", {}], ["GET", "/api/fireflies/transcripts"], ["POST", "/api/fireflies/pull", {}], ["POST", "/api/fireflies/dismiss", { id: "x" }],
  ["GET", "/api/lead-stages"], ["GET", "/api/google/calendar/events"], ["GET", "/api/google/calendar/event/abc"], ["POST", "/api/google/calendar/event", { summary: "x" }], ["GET", "/api/vendors/by-client/" + A]
];
let got = [];
for (const r of ROUTES) {
  const res = await w.as(r[0], r[1], r[2], "support");
  if (res.status !== 403 && res.status !== 401) { got.push(r[0] + " " + r[1].replace(A, "<id>") + " -> " + res.status + (/SECRET/.test(res.text) ? " (SECRET text returned)" : "")); }
}
check("ATTACK a signed in person with an unknown role calls " + ROUTES.length + " staff routes: " + (ROUTES.length - got.length) + " refused, " + got.length + " reached" + (got.length ? " (BROKE IN)" : " (held)"), got.length === 0, got.join(" | "));
check("the note was not written", d.q("SELECT 1 FROM client_notes WHERE content = 'pwned'").length === 0);
// Apex staff are not affected.
let lost = [];
for (const r of ROUTES.filter((x) => x[0] === "GET")) {
  for (const who of ["dev", "rafa", "alice"]) { const res = await w.as(r[0], r[1], undefined, who); if (res.status === 403) { lost.push(who + " " + r[1].replace(A, "<id>")); } }
}
check("Apex staff (developer, rafa, alice) are not refused on any of the read routes", lost.length === 0, lost.join(" | "));
process.exit(process.exitCode || 0);
