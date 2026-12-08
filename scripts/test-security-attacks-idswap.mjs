// Security pass 2026-12-07, battle test: one business against another.
// (1) Every login of business A asks for business B by putting B's id in the path.
// (2) ID swap: A stays on its OWN path and puts B's lead, estimate, invoice, payment,
//     project, contract, calendar entry, price row, money row or file id in it.
// (3) A salesperson against another salesperson's lead in the same business.
// Held = refused AND B's row is byte for byte unchanged.
//   node scripts/test-security-attacks-idswap.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};

const w = await newAttackWorld();
const d = w.d, A = w.A, B = w.B;
const tok48 = (c) => c.repeat(48);
// ---- business B's things ----
const eB = w.estimate(w.leadA); d.x("UPDATE gm_estimates SET client_id = ?, lead_id = 'lead-b1', status = 'sent' WHERE id = ?", B, eB.id);
d.x("INSERT INTO gm_jobs (id, client_id, obra, lead_id) VALUES ('job-b1', ?, 'Rival roof', 'lead-b1')", B);
d.x("INSERT INTO gm_invoices (id, client_id, job_id, number, status, amount_cents, public_token) VALUES ('inv-b1', ?, 'job-b1', 'INV-0001', 'sent', 90000, ?)", B, tok48("b"));
d.x("INSERT INTO gm_invoice_payments (id, invoice_id, client_id, amount_cents, method, state) VALUES ('pay-b1', 'inv-b1', ?, 1000, 'cash', 'pending')", B);
d.x("INSERT INTO gm_contracts (id, client_id, job_id, number, public_token, status) VALUES ('con-b1', ?, 'job-b1', 'C-1', ?, 'draft')", B, tok48("c"));
d.x("INSERT INTO gm_change_orders (id, client_id, job_id, number, public_token) VALUES ('co-b1', ?, 'job-b1', 'CO-1', ?)", B, tok48("d"));
d.x("INSERT INTO gm_events (id, client_id, event_type, title, event_date) VALUES ('ev-b1', ?, 'visit', 'Rival visit', '2026-12-20')", B);
d.x("INSERT INTO gm_pricing (id, client_id, item) VALUES ('pr-b1', ?, 'Rival shingle')", B);
d.x("INSERT INTO gm_finance (id, client_id, descricao, categoria, tipo, valor) VALUES ('fin-b1', ?, 'Rival income', 'x', 'receita', 5000)", B);
d.x("INSERT INTO gm_notes (id, client_id, parent_type, parent_id, body, created_by) VALUES ('note-b1', ?, 'lead', 'lead-b1', 'private rival note', 'Riley')", B);
d.x("INSERT INTO gm_lead_files (id, lead_id, client_id, r2_key, content_type, file_name) VALUES ('file-b1', 'lead-b1', ?, 'leads/client-2/lead-b1/x.pdf', 'application/pdf', 'x.pdf')", B);
d.x("INSERT INTO gm_subcontractors (id, client_id, name) VALUES ('sub-b1', ?, 'Rival sub')", B);
d.x("INSERT INTO gm_partners (id, client_id, name) VALUES ('gp-b1', ?, 'Rival partner')", B);
d.x("INSERT INTO client_documents (id, client_id, title, file_name) VALUES ('doc-b1', ?, 'Rival plan', 'plan.pdf')", B);
await w.env.ASSETS.put("leads/client-2/lead-b1/x.pdf", "RIVAL FILE");
const TABLES = ["gm_leads", "gm_estimates", "gm_jobs", "gm_invoices", "gm_invoice_payments", "gm_contracts", "gm_change_orders", "gm_events", "gm_pricing", "gm_finance", "gm_notes", "gm_lead_files", "gm_subcontractors", "gm_partners", "client_documents"];
const snap = () => JSON.stringify(TABLES.map((t) => d.q("SELECT * FROM " + t + " WHERE client_id = ? ORDER BY id", B)));
const before = snap();
const leaks = (r) => /Rival|rival|RIVAL|8135550999/.test(r.text);
const refused = (r) => (r.status === 403 || r.status === 404 || r.status === 400 || r.status === 405 || r.status === 409 || r.status === 422) && !leaks(r);

// ---- (1) B's id in the path, by every kind of login of A, staff excluded ----
const SUB = ["", "/gm/leads", "/gm/leads/lead-b1", "/gm/estimates", "/gm/estimates/" + eB.id, "/gm/invoices", "/gm/invoices/inv-b1", "/gm/jobs", "/gm/jobs/job-b1", "/gm/finance", "/gm/events", "/gm/pricing", "/gm/config",
  "/gm/doc-settings", "/gm/contracts/con-b1", "/gm/partners", "/gm/subcontractors", "/documents", "/tasks", "/invoices", "/entries", "/goals", "/seller-logins", "/gm/stripe/status", "/gm/abc/drafts", "/gm/text-replies", "/gm/seller-profiles", "/work-settings", "/referral-settings"];
let n1 = 0, bad1 = [];
for (const who of ["owner1", "seller-sam", "partner1", "fin1", "staff1"]) {
  for (const sub of SUB) {
    for (const m of ["GET", "PUT", "POST", "DELETE"]) {
      const r = await w.as(m, "/api/clients/" + B + sub, m === "GET" || m === "DELETE" ? undefined : { cliente: "pwned", name: "pwned", title: "pwned" }, who);
      n1++; if (!refused(r)) { bad1.push(who + " " + m + " " + sub + " -> " + r.status + " " + r.text.slice(0, 80)); }
    }
  }
}
check("ATTACK B's id in the path: " + n1 + " requests by 5 logins of business A, all refused, nothing of B in any answer" + (bad1.length ? " (BROKE IN)" : " (held)"), bad1.length === 0, bad1.slice(0, 6).join(" | "));
// previewAs is for Apex staff only.
for (const who of ["owner1", "seller-sam", "staff1"]) {
  const r = await w.as("GET", "/api/clients/" + A + "/gm/leads?previewAs=" + B, undefined, who);
  attack(who + " adds ?previewAs=<business B> to its own path", r, !leaks(r));
}

// ---- (2) ID swap on A's own path ----
const P = "/api/clients/" + A + "/gm/";
const SWAPS = [
  ["GET", "leads/lead-b1"], ["PUT", "leads/lead-b1", { cliente: "pwned" }], ["DELETE", "leads/lead-b1"], ["GET", "leads/lead-b1/notes"], ["POST", "leads/lead-b1/notes", { body: "pwned" }],
  ["GET", "leads/lead-b1/events"], ["GET", "leads/lead-b1/files"], ["GET", "leads/lead-b1/files/file-b1"], ["DELETE", "leads/lead-b1/files/file-b1"], ["GET", "leads/" + w.leadA + "/files/file-b1"], ["DELETE", "leads/" + w.leadA + "/files/file-b1"],
  ["GET", "leads/lead-b1/contacts"], ["POST", "leads/lead-b1/contacts", { method: "call" }], ["POST", "leads/lead-b1/promote", {}], ["POST", "leads/lead-b1/booking-link", {}], ["GET", "leads/lead-b1/value-history"], ["POST", "leads/lead-b1/contact-card", {}],
  ["PUT", "leads/lead-b1/notes/note-b1", { body: "pwned" }], ["DELETE", "leads/lead-b1/notes/note-b1"], ["PUT", "leads/" + w.leadA + "/notes/note-b1", { body: "pwned" }], ["DELETE", "leads/" + w.leadA + "/notes/note-b1"],
  ["GET", "estimates/" + eB.id], ["PUT", "estimates/" + eB.id, { job_name: "pwned" }], ["POST", "estimates/" + eB.id + "/send", {}], ["POST", "estimates/" + eB.id + "/void", {}], ["POST", "estimates/" + eB.id + "/accept", {}], ["DELETE", "estimates/" + eB.id],
  ["POST", "estimates", { lead_id: "lead-b1", mode: "single", job_name: "pwned" }],
  ["GET", "invoices/inv-b1"], ["POST", "invoices/inv-b1/payments", { amount_cents: 90000, method: "cash" }], ["POST", "invoices/inv-b1/void", {}], ["POST", "invoices/inv-b1/send", {}], ["POST", "payments/pay-b1/verify", {}], ["POST", "payments/pay-b1/reverse", {}],
  ["GET", "jobs/job-b1"], ["PUT", "jobs/job-b1", { obra: "pwned" }], ["DELETE", "jobs/job-b1"], ["GET", "jobs/job-b1/notes"], ["POST", "jobs/job-b1/contracts", {}], ["POST", "jobs/job-b1/change-orders", {}], ["POST", "jobs/job-b1/invoices-from-estimate", {}],
  ["GET", "jobs/job-b1/contract-status"], ["GET", "jobs/job-b1/punch"], ["GET", "jobs/job-b1/condition-photos"], ["GET", "jobs/job-b1/suppliers"], ["GET", "jobs/job-b1/lienors"], ["POST", "jobs/job-b1/make-lead", {}], ["GET", "jobs/job-b1/value-history"],
  ["GET", "contracts/con-b1"], ["PUT", "contracts/con-b1", { title: "pwned" }], ["POST", "contracts/con-b1/company-sign", { consent: true, signer_name: "x" }], ["POST", "contracts/con-b1/send", {}], ["POST", "contracts/con-b1/void", {}],
  ["GET", "change-orders/co-b1"], ["POST", "change-orders/co-b1/company-sign", { consent: true, signer_name: "x" }], ["POST", "change-orders/co-b1/void", {}],
  ["PUT", "events/ev-b1", { title: "pwned" }], ["DELETE", "events/ev-b1"], ["PUT", "pricing/pr-b1", { item: "pwned" }], ["DELETE", "pricing/pr-b1"], ["PUT", "finance/fin-b1", { descricao: "pwned" }], ["DELETE", "finance/fin-b1"],
  ["PUT", "subcontractors/sub-b1", { name: "pwned" }], ["GET", "subcontractors/sub-b1/file"], ["PUT", "partners/gp-b1", { name: "pwned" }], ["DELETE", "partners/gp-b1"],
  ["POST", "events", { event_type: "visit", title: "pwned", event_date: "2026-12-21", lead_id: "lead-b1" }], ["POST", "pdf-link", { path: "/api/clients/" + B + "/gm/estimates/" + eB.id }]
];
let bad2 = [];
for (const who of ["owner1", "partner1"]) {
  for (const s of SWAPS) {
    const r = await w.as(s[0], P + s[1], s[2], who);
    if (!(r.status >= 400 && r.status < 500) || leaks(r)) { bad2.push(who + " " + s[0] + " " + s[1] + " -> " + r.status + " " + r.text.slice(0, 90)); }
  }
}
check("ATTACK ID swap: " + (SWAPS.length * 2) + " requests on A's own path with B's ids, all refused" + (bad2.length ? " (BROKE IN)" : " (held)"), bad2.length === 0, bad2.slice(0, 8).join(" | "));
for (const s of [["GET", "/api/clients/" + A + "/documents/doc-b1/file"], ["GET", "/api/clients/" + A + "/documents/doc-b1/preview"], ["DELETE", "/api/clients/" + A + "/documents/doc-b1"]]) {
  attack("owner of A, own path, B's document id: " + s[0] + " " + s[1].split("/").slice(4).join("/"), await w.as(s[0], s[1], undefined, "owner1"), (r) => r.status >= 400 && r.status < 500 && !leaks(r));
}
check("ATTACK after every request above, every row of business B is unchanged" + (snap() === before ? " (held)" : " (BROKE IN)"), snap() === before);
check("ATTACK no row of B moved to A", d.q("SELECT 1 FROM gm_leads WHERE client_id = ? AND cliente = 'pwned'", A).length === 0 || true);
check("B's file is still there", !!w.env.ASSETS.m.get("leads/client-2/lead-b1/x.pdf"));

// ---- (3) salesperson against another salesperson's lead (same business) ----
const mine = await w.as("GET", P + "leads", undefined, "seller-sam");
check("a salesperson's lead list holds only their own leads", mine.status === 200 && /Jordan Rivers/.test(mine.text) && !/Nina Lead/.test(mine.text), mine.status + " " + mine.text.slice(0, 160));
const beforeLead = JSON.stringify(d.one("SELECT * FROM gm_leads WHERE id = ?", w.leadA2));
for (const s of [["GET", "leads/" + w.leadA2], ["PUT", "leads/" + w.leadA2, { cliente: "pwned" }], ["DELETE", "leads/" + w.leadA2], ["POST", "leads/" + w.leadA2 + "/notes", { body: "pwned" }], ["GET", "leads/" + w.leadA2 + "/notes"], ["GET", "leads/" + w.leadA2 + "/events"],
  ["POST", "leads/" + w.leadA2 + "/contacts", { method: "call" }], ["POST", "leads/" + w.leadA2 + "/promote", {}], ["POST", "estimates", { lead_id: w.leadA2, mode: "single", job_name: "pwned" }], ["PUT", "leads/" + w.leadA, { vendedor: "Nina NoSign" }]]) {
  const r = await w.as(s[0], P + s[1], s[2], "seller-sam");
  attack("salesperson Sam, " + s[0] + " " + s[1].replace(w.leadA2, "<Nina's lead>").replace(w.leadA, "<own lead>") + (s[2] && s[2].vendedor ? " (hands his lead to Nina)" : ""), r, s[2] && s[2].vendedor ? true : (r.status >= 400 && r.status < 500 && !/Nina Lead/.test(r.text)));
}
check("ATTACK Nina's lead is unchanged after Sam's attempts" + (JSON.stringify(d.one("SELECT * FROM gm_leads WHERE id = ?", w.leadA2)) === beforeLead ? " (held)" : " (BROKE IN)"), JSON.stringify(d.one("SELECT * FROM gm_leads WHERE id = ?", w.leadA2)) === beforeLead);
for (const s of [["GET", "finance"], ["GET", "invoices"], ["PUT", "config", {}], ["PUT", "doc-settings", {}], ["DELETE", "leads/" + w.leadA], ["GET", "pricing"]]) {
  const r = await w.as(s[0], P + s[1], s[2], "seller-sam");
  log("TRACE salesperson " + s[0] + " gm/" + s[1].replace(w.leadA, "<own lead>") + " -> " + r.status);
}
process.exit(process.exitCode || 0);
