// Client files: slots, folders, the upload question, one stored copy, expiry and
// its reminders, search (PDF words included) and the Apex staff screen. The REAL
// Worker on an in-memory database. No network, no production database.
//
//   node scripts/test-client-files.mjs
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { deflateSync } from "node:zlib";
import { filesWorld } from "./fixtures/client-files-world.mjs";

let fail = 0, pass = 0;
const log = console.log;
console.log = function () {}; console.error = function () {};
const ok = (c, m, extra) => { log((c ? "PASS  " : "FAIL  ") + m + (c || extra === undefined ? "" : "  " + String(extra).slice(0, 300))); if (c) { pass++; } else { fail++; } };

const w = await filesWorld();
const d = w.d, A = w.A, FA = w.fileA;
const as = (m, p, b, who) => w.as(m, p, b, who || "owner1");
const slotsNow = async () => (await w.index("owner1")).json.slots;

// ── Slots follow the trade, and the owner edits them ─────────────────────
let r = await w.index("owner1");
ok(r.json.trade === "construction" && r.json.slots.map((s) => s.type_key).join() === "contract,permit,insurance,before_photos,after_photos", "construction: the construction slots", r.json.slots.map((s) => s.type_key));
d.x("UPDATE contract_client_settings SET trades_json = '[\"cleaning\"]' WHERE client_id = ?", A);
r = await w.index("owner1");
ok(r.json.trade === "cleaning" && r.json.slots.map((s) => s.type_key).join() === "service_agreement,insurance_bond,cleaning_checklist,before_photos,after_photos", "cleaning: the cleaning slots", r.json.slots.map((s) => s.type_key));
d.x("UPDATE contract_client_settings SET trades_json = '[\"general\"]' WHERE client_id = ?", A);
const added = await as("POST", FA + "/cf/slots", { name: "Survey" });
let slots = await slotsNow();
ok(added.status === 200 && slots.length === 6 && slots[5].en === "Survey", "add a slot", JSON.stringify(slots));
ok((await as("PUT", FA + "/cf/slots/d:permit", { name: "City permit" })).status === 200 && (await slotsNow()).some((s) => s.en === "City permit" && s.type_key === "permit"), "rename a default slot: same files, new name");
const permit = (await slotsNow()).find((s) => s.type_key === "permit");
ok((await as("DELETE", FA + "/cf/slots/" + permit.id)).status === 200 && !(await slotsNow()).some((s) => s.type_key === "permit"), "remove a slot");
ok((await w.index("owner1")).ids.indexOf("jf-sam") !== -1, "removing a slot keeps its files");

// ── Upload: one stored copy, in the home the old screens read ─────────────
const before = w.env.ASSETS.m.size;
const up = await w.upload("owner1", A, { type_key: "insurance", job_id: "job-sam", expiry_skipped: "1" });
ok(up.status === 200 && up.json.source === "job" && w.env.ASSETS.m.size === before + 1, "a project file is stored once", up.text);
ok((await as("GET", FA + "/gm/jobs/job-sam/photos")).text.indexOf(up.json.id) !== -1, "and the project's own screen shows it");
const byType = (await w.index("owner1")).json.items.filter((i) => i.type_key === "insurance" && i.id === up.json.id);
ok(byType.length === 1 && byType[0].job_id === "job-sam" && byType[0].expiry_skipped === true && byType[0].expires_on === null, "the same file shows under its job and under its type; the date was skipped");
const upL = await w.upload("owner1", A, { type_key: "estimate", lead_id: w.leadA2 });
ok(upL.status === 200 && upL.json.source === "lead" && !!d.one("SELECT 1 AS x FROM gm_lead_files WHERE id = ?", upL.json.id), "a customer's file goes on the lead", upL.text);
const upB = await w.upload("owner1", A, { type_key: "license", new_folder: "Company papers", expires_on: "2027-01-10" });
ok(upB.status === 200 && upB.json.source === "own" && !!d.one("SELECT 1 AS x FROM cf_folders WHERE name = 'Company papers' AND job_id IS NULL"), "a business file, into a new folder typed under Something else", upB.text);
ok((await w.upload("owner1", A, { job_id: "job-sam" })).status === 400, "the type is asked: no type, no upload");
ok((await w.upload("owner1", A, { type_key: "nonsense" })).status === 400, "an unknown type is refused");
ok((await w.upload("owner1", A, { type_key: "other" }, { name: "x.exe", type: "application/x-msdownload", body: "MZ" })).status === 400, "only PDF and photos");

// ── Expiry can be added later ─────────────────────────────────────────────
ok((await as("PUT", FA + "/cf/meta", { source: "job", id: up.json.id, expires_on: "2027-02-01" })).status === 200, "add the skipped date later");
ok((await w.index("owner1")).json.items.find((i) => i.id === up.json.id).expires_on === "2027-02-01", "and it shows");
ok((await as("PUT", FA + "/cf/meta", { source: "job", id: up.json.id, expires_on: "soon" })).status === 400, "a bad date is refused");
ok((await as("PUT", FA + "/cf/meta", { source: "sub_coi", id: "sub-a", expires_on: "2027-04-01" })).status === 200 && d.one("SELECT coi_expires FROM gm_subcontractors WHERE id = 'sub-a'").coi_expires === "2027-04-01", "a certificate's date is the subcontractor's own date");

// ── Folders and templates ─────────────────────────────────────────────────
ok((await as("POST", FA + "/cf/folders/template", { template: "construction", same_for_all: true, lang: "en" })).status === 200, "apply a template to every project");
let idx = (await w.index("owner1")).json;
ok(idx.same_setup === true && idx.folders.some((f) => f.name === "Before" && f.parent_id) && idx.folders.filter((f) => !f.job_id).length >= 6, "folders and subfolders, the same for every client");
await as("POST", FA + "/cf/folders/template", { template: "construction", same_for_all: true, lang: "en" });
ok((await w.index("owner1")).json.folders.length === idx.folders.length, "applying it again makes no doubles");
ok((await as("POST", FA + "/cf/folders/template", { template: "cleaning", same_for_all: false, job_id: "job-sam", lang: "pt" })).status === 200, "or just this project");
idx = (await w.index("owner1")).json;
ok(idx.same_setup === false && idx.folders.some((f) => f.job_id === "job-sam" && f.name === "Contratos"), "that project's own folders");
const permits = idx.folders.find((f) => f.name === "Permits");
ok((await as("PUT", FA + "/cf/meta", { source: "job", id: "jf-sam", folder_id: permits.id })).status === 200, "file into a folder");
ok((await as("DELETE", FA + "/cf/folders/" + permits.id)).status === 409, "a folder with files is not deleted");
ok((await as("PUT", FA + "/cf/folders/" + permits.id, { name: "City permits" })).status === 200, "rename a folder");
ok((await w.upload("owner1", A, { type_key: "permit", job_id: "job-nina", folder_id: idx.folders.find((f) => f.job_id === "job-sam").id })).status === 404, "one project's own folder is not another's destination");

// ── Search ────────────────────────────────────────────────────────────────
const find = async (q) => (await w.index("owner1", A, q)).ids;
ok((await find("patio-permit")).includes("jf-sam"), "search by file name");
ok((await find("seguro")).includes(up.json.id) && (await find("insurance")).includes(up.json.id), "search by type, in both languages");
ok((await find("paver patio")).includes("jf-sam"), "search by project");
ok((await find("Jordan Rivers")).includes("jf-sam") && (await find("jordan")).includes("lf-sam"), "search by customer");
ok((await find("city permits")).includes("jf-sam"), "search by folder");

// The words inside a typed PDF, read by the browser's own reader.
const apexPdfText = createRequire(import.meta.url)("../pdf-text.js");
function pdf(content, compress) {
  const body = compress ? deflateSync(Buffer.from(content, "latin1")) : Buffer.from(content, "latin1");
  const head = "%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n4 0 obj\n<< /Length " + body.length + (compress ? " /Filter /FlateDecode" : "") + " >>\nstream\n";
  const b = Buffer.concat([Buffer.from(head, "latin1"), body, Buffer.from("\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF", "latin1")]);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
}
const words = "BT /F1 12 Tf 72 700 Td (Retaining wall engineering) Tj 0 -20 Td [(Lot )-250(seventy)] TJ ET";
ok(/Retaining wall engineering Lot seventy/.test((await apexPdfText(pdf(words, true))).replace(/\s+/g, " ")), "reads a compressed PDF", await apexPdfText(pdf(words, true)));
ok(/Retaining wall/.test(await apexPdfText(pdf(words, false))), "and an uncompressed one");
ok((await apexPdfText(new TextEncoder().encode("not a pdf").buffer)) === "" && (await apexPdfText(new ArrayBuffer(0))) === "", "anything else gives nothing, without an error");
const upT = await w.upload("owner1", A, { type_key: "other", job_id: "job-sam", text: await apexPdfText(pdf(words, true)) });
ok((await find("retaining seventy")).includes(upT.json.id), "search finds the words inside it");
ok((await find("retaining nothing-here")).length === 0, "all the words must match");
ok(!JSON.stringify((await w.index("owner1", A, "retaining")).json).includes("seventy"), "the stored words are never sent back");
ok((await w.index("owner1")).json.items.find((i) => i.id === "lf-sam").needs_text === true, "an older PDF is marked as not read yet");
await as("PUT", FA + "/cf/meta", { source: "lead", id: "lf-sam", text: "Assinatura da inspeção ﬁnal" });
ok((await find("inspecao final")).includes("lf-sam"), "accents and joined letters do not matter");

// ── Signed contracts fill their slot ──────────────────────────────────────
d.x("INSERT INTO gm_contracts (id, client_id, job_id, lead_id, number, revision, status, library_version, template_scope, selections_json, answers_json, flags_json, rules_json, contract_amount_cents, contract_date, public_token, created_by, homeowner_signed_at) VALUES ('ct-1', ?, 'job-sam', ?, 'CT-1', 1, 'completed', 'v1', 'x', '{}', '{}', '{}', '{}', 100, '2026-12-01', 'tok-ct1', 'x', '2026-12-02 10:00:00')", A, w.leadA);
const auto = (await w.index("owner1")).json.items.find((i) => i.id === "ct-1");
ok(auto && auto.auto === true && auto.type_key === "contract" && auto.job_id === "job-sam", "a signed contract fills the slot by itself");

// ── Delete a business file ────────────────────────────────────────────────
ok((await as("DELETE", FA + "/cf/file/own/" + upB.json.id)).status === 200 && !d.one("SELECT 1 AS x FROM cf_files WHERE id = ?", upB.json.id), "remove a business file");
ok((await as("DELETE", FA + "/cf/file/job/jf-sam")).status === 404, "project files are removed only by their own screen's rules");

// ── Reminders ─────────────────────────────────────────────────────────────
const et = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const plus = (n) => new Date(Date.parse(et() + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
d.x("DELETE FROM cf_file_meta WHERE expires_on IS NOT NULL");
d.x("UPDATE gm_subcontractors SET coi_expires = ?", plus(6));
await as("PUT", FA + "/cf/meta", { source: "job", id: "jf-sam", expires_on: plus(25) });
await as("PUT", FA + "/cf/meta", { source: "lead", id: "lf-sam", expires_on: plus(90) });
d.x("INSERT OR IGNORE INTO push_subscriptions (id, user_email, endpoint, p256dh, auth) VALUES ('ps-o', 'login:owner1', 'https://push.test/o', 'k', 'a')");
d.x("INSERT OR IGNORE INTO push_subscriptions (id, user_email, endpoint, p256dh, auth) VALUES ('ps-s', 'login:staff1', 'https://push.test/s', 'k', 'a')");
d.x("DELETE FROM push_sent_log");
const tick = async (hour) => {
  const waits = [];
  await w.W.default.scheduled({ scheduledTime: Date.parse(new Date().toISOString().slice(0, 10) + "T" + hour + ":01:00Z") }, w.env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  return d.q("SELECT dedupe_key FROM push_sent_log WHERE dedupe_key LIKE 'cfexp:%' ORDER BY dedupe_key").map((x) => x.dedupe_key);
};
ok((await tick("09")).length === 0, "nothing is sent outside the daily hour");
const tried = () => d.q("SELECT user_email FROM push_subscriptions WHERE last_error IS NOT NULL OR last_sent_at IS NOT NULL").map((x) => x.user_email);
let keys = await tick("13");
const touched = tried();
ok(touched.includes("login:owner1") && !touched.includes("login:staff1"), "the reminder goes to the owner, not to staff", touched);
// A send that fails is tried again the next day; a send with nowhere to go, or one that worked, is not repeated.
d.x("DELETE FROM push_subscriptions");
keys = await tick("13");
ok(keys.length === 2 && keys.some((k) => k.startsWith("cfexp:job:jf-sam:") && k.endsWith(":30")) && keys.some((k) => k.startsWith("cfexp:sub_coi:sub-a:") && k.endsWith(":7")), "30 day and 7 day reminders, not for a date far off", keys);
ok((await tick("13")).length === 2, "each reminder once");
// Many at once go out a few per tick, so one run never hits the query limit.
d.x("DELETE FROM push_sent_log");
for (let n = 0; n < 8; n++) { d.x("INSERT INTO cf_files (id, client_id, r2_key, content_type, file_name) VALUES (?, ?, 'client-files/x/y.pdf', 'application/pdf', 'f.pdf')", "many" + n, A); d.x("INSERT INTO cf_file_meta (client_id, source, source_id, expires_on) VALUES (?, 'own', ?, ?)", A, "many" + n, plus(2)); }
ok((await tick("13")).length === 3 && (await tick("14")).length === 6, "three per tick, the rest on the next ones");

// ── The Apex staff screen ─────────────────────────────────────────────────
const staff = async (q, who) => (await as("GET", "/api/gm/cf/staff" + (q ? "?q=" + encodeURIComponent(q) : ""), undefined, who || "rafa")).json;
d.x("INSERT INTO client_assessments (id, client_id, assessment_type, status, activated_by, completed_at) VALUES ('xr', ?, 'business_xray', 'completed', 'x', '2026-11-20')", A);
d.x("INSERT INTO sessions (id, client_name, date, status, client_id) VALUES ('se1', 'Sunrise', '2026-12-01', 'approved', ?), ('se2', 'Sunrise', '2026-12-02', 'discarded', ?)", A, A);
d.x("INSERT INTO apex_contracts (id, client_id, seq, number, package_key, status, data_json, total_cents, public_token, created_by, signed_at) VALUES ('ac1', ?, 1, 'APX-1', 'x', 'signed', '{}', 1, 'tok-ac1', 'x', '2026-10-01')", A);
let s = await staff();
const slotOf = (id) => (s.items.find((i) => i.id === id) || {}).slot;
ok(slotOf("ac1") === "agreement" && slotOf("xr") === "xray" && slotOf("se1") === "sessions" && !s.items.some((i) => i.id === "se2"), "agreement, X-ray and sessions fill themselves");
ok(slotOf("doc-sales") === "s:sales_training" && slotOf("doc-client") === "unsorted" && slotOf("doc-hidden") === "unsorted", "existing documents appear without being filed again");
ok(s.items.some((i) => i.id === "doc-b") && s.clients.length >= 2, "across clients, for the by type view");
ok((await as("PUT", "/api/gm/cf/staff/meta", { client_id: A, id: "doc-client", staff_type_key: "s:strategy", text: "ninety day plan", expires_on: plus(3) }, "rafa")).status === 200, "file a document once");
s = await staff();
ok(slotOf("doc-client") === "s:strategy", "and it stays there");
ok((await as("PUT", "/api/gm/cf/staff/meta", { client_id: w.B, id: "doc-client", staff_type_key: "s:tools" }, "rafa")).status === 404, "a document is only filed under its own client");
ok((await staff("ninety")).items.map((i) => i.id).join() === "doc-client" && (await staff("rival")).items.some((i) => i.id === "doc-b") && (await staff("sales training")).items.some((i) => i.id === "doc-sales"), "staff search: words inside, client, type");
const cs = await as("POST", "/api/gm/cf/staff/slots", { name: "Legal" }, "rafa");
ok(cs.status === 200 && (await staff()).slots.some((x) => x.en === "Legal"), "staff add a slot");
ok((await as("DELETE", "/api/gm/cf/staff/slots/" + cs.json.id, undefined, "rafa")).status === 200 && !(await staff()).slots.some((x) => x.en === "Legal"), "and remove it");
ok((await w.index("owner1")).json.items.find((i) => i.id === "doc-client").type_key === null, "the staff filing does not change the business's own view");

// ── Deleting a business takes these with it ───────────────────────────────
const reg = JSON.parse(readFileSync(new URL("../data/deletion-registry-v1.json", import.meta.url), "utf8"));
ok(["cf_files", "cf_file_meta", "cf_folders", "cf_slots", "cf_settings", "cf_person_perms"].every((t) => reg.tables[t] && reg.tables[t].action === "delete"), "every new table is in the deletion list");
ok(reg.prefixes.some((p) => p.re === "^client-files/{client}/"), "and the new file folder");

log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
