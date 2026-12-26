// Client files: who may see, open and change what. The REAL Worker (router,
// client gate, handlers) on an in-memory database with two businesses and every
// login role. No network, no production database.
//
//   node scripts/test-client-files-permissions.mjs
import { readFileSync } from "node:fs";
import { filesWorld } from "./fixtures/client-files-world.mjs";

let fail = 0, pass = 0;
const log = console.log;
console.log = function () {}; console.error = function () {};
const ok = (c, m, extra) => { log((c ? "PASS  " : "FAIL  ") + m + (c || extra === undefined ? "" : "  " + String(extra).slice(0, 300))); if (c) { pass++; } else { fail++; } };
const same = (a, b) => JSON.stringify(a.slice().sort()) === JSON.stringify(b.slice().sort());

const w = await filesWorld();
const d = w.d, A = w.A, B = w.B, FA = w.fileA;
const EVERY = ["jf-sam", "jf-nina", "lf-sam", "lf-nina", "cp-nina", "sub-a", "doc-client", "doc-sales"];
const STAFF_ROLES = [["partner1", "partner"], ["fin1", "staff_finance"], ["staff1", "staff"]];

// ── Existing files appear without being moved ─────────────────────────────
const owner = await w.index("owner1");
ok(owner.status === 200 && same(owner.ids, EVERY), "owner: every existing file appears (lead, project, before photo, certificate, Apex shared); Apex hidden draft does not", owner.ids);
for (const [who, role] of STAFF_ROLES) {
  const r = await w.index(who);
  ok(r.status === 200 && same(r.ids, EVERY), role + ": sees the same files as before (all)", r.ids);
}
const sam = await w.index("seller-sam");
ok(sam.status === 200 && same(sam.ids, ["jf-sam", "lf-sam", "doc-sales"]), "salesperson: own customer and project files plus sales material only", sam.ids);
ok(!/Nina|Strategy plan|Draft not shared|Tile Sub/.test(JSON.stringify({ i: sam.json.items, j: sam.json.jobs, l: sam.json.leads })), "salesperson: no name of another salesperson's customer, no certificate, no hidden title");
ok(sam.json.jobs.length === 1 && sam.json.jobs[0].id === "job-sam", "salesperson: only their own project in the list", JSON.stringify(sam.json.jobs));

// ── Cross business ────────────────────────────────────────────────────────
for (const who of ["owner1", "partner1", "staff1", "seller-sam"]) {
  ok((await w.index(who, B)).status === 403, who + ": another business's Files list refused");
  ok((await w.open(who, "lead", "lf-b", B)).status === 403, who + ": another business's file by its own address refused");
  const swap = await w.open(who, "lead", "lf-b");
  ok(swap.status === 404 && !/BYTES/.test(swap.text), who + ": another business's file id under my address is not found", swap.status);
  ok((await w.open(who, "job", "jf-b")).status === 404 && (await w.open(who, "apex", "doc-b")).status === 404, who + ": same for its project file and shared document");
  const m = await w.as("PUT", FA + "/cf/meta", { source: "job", id: "jf-b", private: true }, who);
  ok(m.status >= 400 && !d.one("SELECT 1 AS x FROM cf_file_meta WHERE source_id = 'jf-b'"), who + ": cannot mark another business's file", m.status);
  const up = await w.upload(who, B, { type_key: "permit", job_id: "job-b" });
  ok(up.status === 403, who + ": cannot upload into another business", up.status);
  const up2 = await w.upload(who, A, { type_key: "permit", job_id: "job-b" });
  ok(up2.status === 404 && d.one("SELECT COUNT(*) AS n FROM gm_job_photos WHERE job_id = 'job-b'").n === 1, who + ": another business's project id is not a destination", up2.status);
}
ok((await w.index("owner2", B)).ids.indexOf("lf-b") !== -1 && (await w.index("owner2", A)).status === 403, "the other business sees its own files and not these");
ok((await w.as("GET", FA + "/cf", undefined)).status === 401, "no sign in: 401");
for (const who of ["owner1", "partner1", "staff1", "seller-sam"]) {
  ok((await w.as("GET", "/api/gm/cf/staff", undefined, who)).status === 403, who + ": the Apex staff documents screen is closed");
}
ok((await w.as("GET", "/api/gm/cf/staff", undefined, "support")).status === 403, "an unknown staff role is refused");

// ── Opening files follows the same rules ──────────────────────────────────
ok((await w.open("seller-sam", "job", "jf-sam")).status === 200, "salesperson opens a file of their own project (approved table: own jobs on)");
for (const [s, i] of [["job", "jf-nina"], ["lead", "lf-nina"], ["condition", "cp-nina"], ["sub_coi", "sub-a"], ["apex", "doc-client"], ["apex", "doc-hidden"]]) {
  const r = await w.open("seller-sam", s, i);
  ok(r.status === 404 && !/BYTES/.test(r.text), "salesperson cannot open " + s + " " + i, r.status);
}
ok((await w.open("owner1", "apex", "doc-hidden")).status === 404, "owner cannot open an Apex draft that was not shared (as before)");
ok((await w.as("GET", FA + "/gm/jobs/job-sam/photos", undefined, "seller-sam")).status === 403, "salesperson: the old project photo route stays closed (as before)");

// ── Private files ─────────────────────────────────────────────────────────
ok((await w.as("PUT", FA + "/cf/meta", { source: "job", id: "jf-sam", private: true }, "staff1")).status === 403, "staff cannot mark a file private");
ok((await w.as("PUT", FA + "/cf/meta", { source: "job", id: "jf-sam", private: true }, "seller-sam")).status === 403, "salesperson cannot mark a file private");
ok((await w.upload("staff1", A, { type_key: "permit", job_id: "job-sam", private: "1" })).status === 403, "staff cannot upload as private");
for (const [s, i] of [["job", "jf-sam"], ["lead", "lf-sam"], ["sub_coi", "sub-a"], ["condition", "cp-nina"], ["apex", "doc-client"]]) {
  ok((await w.as("PUT", FA + "/cf/meta", { source: s, id: i, private: true }, "owner1")).status === 200, "owner marks " + s + " " + i + " private");
}
const hiddenNow = ["jf-sam", "lf-sam", "sub-a", "cp-nina", "doc-client"];
for (const who of ["fin1", "staff1", "seller-sam"]) {
  const r = await w.index(who);
  ok(r.status === 200 && r.ids.every((x) => hiddenNow.indexOf(x) === -1), who + ": private files leave the list", r.ids);
  ok((await w.open(who, "job", "jf-sam")).status === 404 && (await w.open(who, "lead", "lf-sam")).status === 404, who + ": private files do not open");
  ok((await w.index(who, A, "permit")).ids.indexOf("jf-sam") === -1, who + ": search does not find a private file");
}
ok((await w.index("partner1")).ids.indexOf("jf-sam") !== -1 && (await w.open("partner1", "job", "jf-sam")).status === 200, "partner sees private files (default on)");
ok((await w.open("rafa", "job", "jf-sam")).status === 404, "Apex staff do not see a business's private file");
// the old routes obey the same mark
const oldList = await w.as("GET", FA + "/gm/jobs/job-sam/photos", undefined, "staff1");
ok(oldList.status === 200 && !/jf-sam/.test(oldList.text), "staff: private file leaves the old project file list too", oldList.text);
ok((await w.as("GET", FA + "/gm/jobs/job-sam/photos/jf-sam/file", undefined, "staff1")).status === 404, "staff: old project file address is closed for it");
ok((await w.as("DELETE", FA + "/gm/jobs/job-sam/photos/jf-sam", undefined, "staff1")).status === 404 && !!d.one("SELECT 1 AS x FROM gm_job_photos WHERE id = 'jf-sam'"), "staff: cannot delete a private file they cannot see");
ok((await w.as("GET", FA + "/gm/leads/" + w.leadA + "/files/lf-sam/file", undefined, "seller-sam")).status === 404, "salesperson: old lead file address is closed for a private file");
ok(!/lf-sam/.test((await w.as("GET", FA + "/gm/leads/" + w.leadA + "/files", undefined, "seller-sam")).text), "salesperson: private file leaves the old lead list");
ok((await w.as("GET", FA + "/gm/subcontractors/sub-a/file/coi", undefined, "staff1")).status === 404, "staff: private certificate does not open on the old route");
ok(/"coi_url":null/.test((await w.as("GET", FA + "/gm/subcontractors", undefined, "staff1")).text), "staff: no link to it in the old list");
ok(!/cp-nina/.test(JSON.stringify((await w.as("GET", FA + "/gm/jobs/job-nina/condition-photos", undefined, "staff1")).json.photos)), "staff: private before photo leaves the old list");
ok((await w.as("GET", FA + "/documents/doc-client/file", undefined, "staff1")).status === 404 && !/Strategy plan/.test((await w.as("GET", FA + "/documents", undefined, "staff1")).text), "staff: private Apex document closed on the old documents routes");
ok((await w.as("GET", FA + "/documents/doc-client/file", undefined, "rafa")).status === 200, "Apex staff still open their own shared document");
ok((await w.as("GET", FA + "/gm/jobs/job-sam/photos/jf-sam/file", undefined, "owner1")).status === 200, "owner still opens it on the old route");

// A private folder hides what is inside it.
d.x("DELETE FROM cf_file_meta");
const folder = (await w.as("POST", FA + "/cf/folders", { name: "Money", private: true }, "owner1")).json.id;
ok((await w.as("PUT", FA + "/cf/meta", { source: "lead", id: "lf-nina", folder_id: folder }, "owner1")).status === 200, "owner files into a private folder");
const st = await w.index("staff1");
ok(st.ids.indexOf("lf-nina") === -1 && !/Money/.test(JSON.stringify(st.json.folders)), "staff: a private folder and its files are not shown", st.ids);
ok((await w.upload("staff1", A, { type_key: "permit", job_id: "job-sam", folder_id: folder })).status === 404, "staff: cannot upload into a private folder");

// ── The Advanced switches ─────────────────────────────────────────────────
d.x("DELETE FROM cf_file_meta"); d.x("DELETE FROM cf_folders"); d.x("DELETE FROM cf_person_perms");
w.perms("staff1", { files_all: 0 });
let r = await w.index("staff1");
ok(r.status === 200 && same(r.ids, ["doc-client", "doc-sales"]), "staff with everyone's files off: only what Apex shares (they have no jobs of their own)", r.ids);
ok((await w.as("GET", FA + "/gm/jobs/job-sam/photos/jf-sam/file", undefined, "staff1")).status === 404, "and the old routes agree");
ok((await w.upload("staff1", A, { type_key: "permit", job_id: "job-sam" })).status === 403, "and cannot upload there");
ok((await w.as("POST", FA + "/gm/jobs/job-sam/photos", { x: 1 }, "staff1")).status === 403, "nor on the old upload route");
w.perms("seller-sam", { files_own: 0 });
r = await w.index("seller-sam");
ok(same(r.ids, ["doc-sales"]), "salesperson with own files off: sales material only", r.ids);
ok((await w.as("GET", FA + "/gm/leads/" + w.leadA + "/files/lf-sam/file", undefined, "seller-sam")).status === 404, "and the old lead file route agrees");
d.x("DELETE FROM cf_person_perms");
w.perms("seller-sam", { files_all: 1 });
r = await w.index("seller-sam");
ok(r.ids.indexOf("jf-nina") !== -1 && r.ids.indexOf("lf-nina") !== -1 && r.ids.indexOf("sub-a") === -1 && r.ids.indexOf("doc-client") === -1, "salesperson with everyone's files on: other jobs yes, certificates and the business's own Apex documents still no", r.ids);
d.x("DELETE FROM cf_person_perms");

// Money
const inv = FA + "/gm/invoices", fin = FA + "/gm/finance";
ok((await w.as("GET", fin, undefined, "staff1")).status === 403 && (await w.as("GET", inv, undefined, "staff1")).status === 403, "staff default: no finances, no invoices (as before)");
ok((await w.as("GET", fin, undefined, "fin1")).status === 200 && (await w.as("GET", inv, undefined, "partner1")).status === 200, "staff with finance and partner default: money on (as before)");
ok((await w.as("GET", inv, undefined, "seller-sam")).status === 403, "salesperson default: invoices off (approved table; this differs from before)");
ok((await w.as("POST", FA + "/gm/jobs/job-sam/invoices-from-estimate", {}, "seller-sam")).status === 403, "and cannot create one");
ok((await w.as("GET", fin, undefined, "seller-sam")).status === 403, "nor read finances");
w.perms("staff1", { money: 1 });
ok((await w.as("GET", fin, undefined, "staff1")).status === 200 && (await w.as("GET", inv, undefined, "staff1")).status === 200, "staff with money switched on: finances and invoices open");
w.perms("fin1", { money: 0 });
ok((await w.as("GET", fin, undefined, "fin1")).status === 403 && (await w.as("GET", inv, undefined, "fin1")).status === 403, "finance staff with money switched off: closed");
w.perms("partner1", { money: 0 });
ok((await w.as("GET", fin, undefined, "partner1")).status === 403, "partner with money switched off: closed");
w.perms("seller-sam", { money: 1 });
ok((await w.as("GET", inv, undefined, "seller-sam")).status === 200, "salesperson with money on: invoices on own jobs");
ok((await w.as("GET", fin, undefined, "seller-sam")).status === 403 && (await w.as("POST", fin, { valor: 1 }, "seller-sam")).status === 403, "and never the business Finances screen");
ok((await w.as("GET", inv, undefined, "owner1")).status === 200 && (await w.as("GET", fin, undefined, "owner1")).status === 200, "the owner is never affected");
d.x("DELETE FROM cf_person_perms");

// Costs
d.x("UPDATE gm_leads SET material = 987612345 WHERE id = ?", w.leadA);
d.x("UPDATE gm_jobs SET material = 987612345 WHERE id = 'job-sam'");
const cost = async (who) => /987612345/.test((await w.as("GET", FA + "/gm/jobs", undefined, who)).text);
ok(await cost("owner1") && await cost("fin1") && await cost("partner1"), "owner, partner and finance staff see costs");
ok(!(await cost("staff1")), "staff default: no costs (approved table; before they saw them)");
ok(!(await cost("seller-sam")), "salesperson default: no costs");
const put = await w.as("PUT", FA + "/gm/leads/" + w.leadA, { material: 1 }, "staff1");
ok(put.status === 400 && d.one("SELECT material FROM gm_leads WHERE id = ?", w.leadA).material === 987612345, "staff without costs cannot put a cost over the stored one", put.status);
const blank = await w.as("PUT", FA + "/gm/leads/" + w.leadA, { cliente: "Jordan Rivers", material: "" }, "staff1");
ok(blank.status === 200 && d.one("SELECT material FROM gm_leads WHERE id = ?", w.leadA).material === 987612345, "a blank cost field never wipes it", blank.text);
w.perms("staff1", { see_costs: 1 });
ok(await cost("staff1"), "staff with costs switched on see them");
d.x("UPDATE clients SET seller_sees_costs = 'yes' WHERE id = ?", A);
d.x("DELETE FROM cf_person_perms");
ok(await cost("seller-sam"), "the business's own 'salespeople see costs: yes' still counts");
w.perms("seller-sam", { see_costs: 0 });
ok(!(await cost("seller-sam")), "a person's own switch wins over it");
d.x("DELETE FROM cf_person_perms"); d.x("UPDATE clients SET seller_sees_costs = NULL WHERE id = ?", A);

// The switch names survive the cost filter (a field called "costs" would be stripped from the answer).
{
  const me = await w.as("GET", "/api/portal/me", undefined, "staff1");
  ok(me.json.perms && me.json.perms.see_costs === false && me.json.perms.money === false, "the portal is told each switch, the off ones too", JSON.stringify(me.json.perms));
}

// Prices
d.x("INSERT INTO gm_pricing (id, client_id, item, price) VALUES ('price-1', ?, 'Pavers', 10)", A);
const est = (rate, extra) => Object.assign({ lead_id: w.leadA, job_name: "Patio", schedule: [{ label: "Completion", pct: 100 }], mode: "single", options: [{ items: [{ item_name: "Pavers", pricing_id: "price-1", qty: 2, rate_cents: rate, rate_override_reason: "negotiated" }] }] }, extra || {});
const eurl = FA + "/gm/estimates";
ok((await w.as("POST", eurl, est(800), "seller-sam")).status === 200, "change prices default: a salesperson still changes a price (as before)");
w.perms("seller-sam", { prices: 0 });
ok((await w.as("POST", eurl, est(800), "seller-sam")).status === 403, "switched off: a changed price list rate is refused");
ok((await w.as("POST", eurl, est(1000, { discount_type: "percent", discount_value: 10 }), "seller-sam")).status === 403, "switched off: a discount is refused");
ok((await w.as("POST", eurl, { lead_id: w.leadA, job_name: "Patio", schedule: [{ label: "Completion", pct: 100 }], mode: "single", options: [{ items: [{ item_name: "Extra work", qty: 1, rate_cents: 999 }] }] }, "seller-sam")).status === 403, "switched off: a hand typed price is refused");
const made = await w.as("POST", eurl, est(1000), "seller-sam");
ok(made.status === 200, "switched off: the list price is fine", made.text);
const eid = made.json.estimate.id;
ok((await w.as("PUT", eurl + "/" + eid, est(900), "seller-sam")).status === 403, "switched off: cannot change the price on edit either");
ok((await w.as("PUT", eurl + "/" + eid, est(1000), "seller-sam")).status === 200, "switched off: saving at list price works");
ok((await w.as("PUT", eurl + "/" + eid, est(700), "owner1")).status === 200 && (await w.as("PUT", eurl + "/" + eid, est(700), "seller-sam")).status === 200, "a price the owner agreed stays when the salesperson saves again");
w.perms("staff1", { prices: 0 });
ok((await w.as("PUT", FA + "/gm/pricing/price-1", { price: 1 }, "staff1")).status === 403 && d.one("SELECT price FROM gm_pricing WHERE id = 'price-1'").price === 10, "switched off: cannot change the price list");
ok((await w.as("POST", FA + "/gm/pricing", { item: "New", price: 1 }, "staff1")).status === 403, "nor add to it");
ok((await w.as("DELETE", FA + "/gm/pricing/price-1", undefined, "staff1")).status === 403, "nor delete from it");
d.x("DELETE FROM cf_person_perms");

// ── Who may set the switches ──────────────────────────────────────────────
const person = (id, cid, role, user, phone) => d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES (?, ?, ?, ?, ?, ?, 'active')", id, cid, role, user, phone, user);
person("p-staff", A, "staff", "staff1", "+14075550103");
person("p-partner", A, "partner", "partner1", "+14075550102");
person("p-fin", A, "staff_finance", "fin1", "+14075550104");
person("p-b", B, "seller", "seller-b", "+14075550201");
const url = (id) => "/api/gm/people/" + id + "/perms";
let g = await w.as("GET", url("p-staff"), undefined, "owner1");
ok(g.status === 200 && g.json.perms.files_all === true && g.json.perms.money === false && g.json.custom === false, "owner reads a staff person's switches (defaults)", g.text);
ok((await w.as("PUT", url("p-staff"), { money: true }, "owner1")).status === 200 && (await w.as("GET", fin, undefined, "staff1")).status === 200, "owner switches money on: it takes effect on the next request");
ok((await w.as("PUT", url("p-staff"), { reset: true }, "owner1")).status === 200 && (await w.as("GET", fin, undefined, "staff1")).status === 403, "back to the default");
for (const who of ["staff1", "fin1", "seller-sam"]) {
  ok((await w.as("PUT", url("p-staff"), { money: true }, who)).status === 403, who + " cannot set anyone's switches");
}
ok((await w.as("PUT", url("p-partner"), { money: false }, "partner1")).status === 403, "a partner cannot set a partner's switches (their own included)");
ok((await w.as("PUT", url("p-staff"), { money: true }, "partner1")).status === 200, "a partner sets a staff person's switches");
w.perms("partner1", { files_private: 0 });
ok((await w.as("PUT", url("p-staff"), { files_private: true }, "partner1")).status === 403, "a partner cannot hand out what they do not have");
d.x("DELETE FROM cf_person_perms");
ok((await w.as("PUT", url("p-b"), { money: true }, "owner1")).status === 403 && (await w.as("GET", url("p-staff"), undefined, "owner2")).status === 403, "another business's people: refused both ways");
ok((await w.as("GET", "/api/gm/people/old-logins/seller-b/perms", undefined, "owner1")).status === 404, "another business's old login: not found");
ok((await w.as("PUT", "/api/gm/people/old-logins/seller-sam/perms", { files_all: true }, "owner1")).status === 200 && (await w.index("seller-sam")).ids.indexOf("jf-nina") !== -1, "an old style salesperson login has switches too");
d.x("DELETE FROM cf_person_perms");

const added = await w.as("POST", "/api/gm/people", { name: "New Helper", role: "staff", phone: "4075550999", perms: { see_costs: true, money: false } }, "owner1");
ok(added.status === 200 && d.one("SELECT see_costs FROM cf_person_perms WHERE person_key = ?", added.json.person.id).see_costs === 1, "switches chosen on the add person page are stored with the person", added.text);
w.perms("partner1", { money: 0 });
ok((await w.as("POST", "/api/gm/people", { name: "Other Helper", role: "staff", phone: "4075550998", perms: { money: true } }, "partner1")).status === 403 && !d.one("SELECT 1 AS x FROM login_people WHERE display_name = 'Other Helper'"), "a partner without money cannot add a person with money");

// ── Slots and folder setup are the owner's and partner's ──────────────────
d.x("DELETE FROM cf_person_perms");
for (const who of ["staff1", "fin1", "seller-sam"]) {
  ok((await w.as("POST", FA + "/cf/slots", { name: "X" }, who)).status === 403, who + " cannot add a slot");
  ok((await w.as("POST", FA + "/cf/folders/template", { template: "construction", same_for_all: true }, who)).status === 403, who + " cannot apply a folder setup");
}
ok((await w.as("POST", FA + "/cf/folders", { name: "Sam folder" }, "seller-sam")).status === 403, "a salesperson cannot create folders");
ok((await w.upload("seller-sam", A, { type_key: "permit", new_folder: "Sneaky", job_id: "job-sam" })).status === 403, "not through an upload either");
ok((await w.upload("seller-sam", A, { type_key: "permit" })).status === 403, "a salesperson uploads only to their own customer or project");
ok((await w.upload("seller-sam", A, { type_key: "permit", job_id: "job-nina" })).status === 403, "never to another salesperson's project");
ok((await w.upload("seller-sam", A, { type_key: "permit", job_id: "job-sam" })).status === 200, "their own project: allowed");

// ── Preview by Apex staff stays read only ─────────────────────────────────
ok((await w.as("PUT", FA + "/cf/meta?previewAs=" + A, { source: "job", id: "jf-sam", private: true }, "rafa")).status === 403, "a plain preview cannot change a business's files");
const pv = await w.as("GET", FA + "/cf?previewAs=" + A + "&previewSeller=Sam%20Seller", undefined, "rafa");
ok(pv.status === 200 && !/jf-nina|lf-nina/.test(pv.text), "a salesperson preview shows the salesperson's view");

// ── The optional "keep today's access" step ───────────────────────────────
d.x("DELETE FROM cf_person_perms"); d.x("UPDATE clients SET seller_sees_costs = NULL WHERE id = ?", A);
d.raw.exec(readFileSync(new URL("../migrations/optional_cf_keep_todays_access.sql", import.meta.url), "utf8"));
ok((await w.as("GET", inv, undefined, "seller-sam")).status === 200 && (await w.as("GET", fin, undefined, "seller-sam")).status === 403, "kept access: a salesperson keeps invoices on own jobs, and still no finances");
ok(await cost("seller-sam") && await cost("staff1"), "kept access: existing salesperson and staff keep costs");
ok((await w.as("GET", fin, undefined, "staff1")).status === 403, "kept access: staff still have no finances");
d.x("UPDATE clients SET seller_sees_costs = 'no' WHERE id = ?", A);
ok(!(await cost("seller-sam")), "kept access: the business can still turn salesperson costs off");
ok((await w.as("PUT", "/api/gm/people/old-logins/seller-sam/perms", { money: false }, "owner1")).status === 200 && (await w.as("GET", inv, undefined, "seller-sam")).status === 403, "kept access: the owner can still switch money off");
ok((await w.as("POST", "/api/gm/people", { name: "Later Seller", role: "seller", phone: "4075550997" }, "owner1")).status === 200 && !d.one("SELECT 1 AS x FROM cf_person_perms p JOIN login_people l ON l.id = p.person_key WHERE l.display_name = 'Later Seller'"), "people added afterwards get the approved table");

// ── Before the migration: nothing changes ─────────────────────────────────
{
  const off = await filesWorld({ off: true }).catch((e) => e);
  ok(!(off instanceof Error), "a world without the migration builds", off && off.message);
  const F = off.fileA;
  ok((await off.as("GET", F + "/cf", undefined, "owner1")).status === 404, "before the migration: the Files screen says not available");
  ok((await off.as("GET", F + "/gm/invoices", undefined, "seller-sam")).status === 200, "before the migration: salesperson invoices as today");
  ok((await off.as("GET", F + "/gm/finance", undefined, "staff1")).status === 403 && (await off.as("GET", F + "/gm/finance", undefined, "fin1")).status === 200, "before the migration: money by role as today");
  off.d.x("UPDATE gm_jobs SET material = 987612345 WHERE id = 'job-sam'");
  ok(/987612345/.test((await off.as("GET", F + "/gm/jobs", undefined, "staff1")).text), "before the migration: staff see costs as today");
  ok((await off.as("GET", F + "/gm/jobs/job-sam/photos/jf-sam/file", undefined, "staff1")).status === 200 && (await off.as("GET", F + "/documents/doc-client/file", undefined, "staff1")).status === 200, "before the migration: old file routes as today");
  ok((await off.as("GET", F + "/gm/subcontractors/sub-a/file/coi", undefined, "staff1")).status === 200, "before the migration: certificates as today");
  const me = await off.as("GET", "/api/portal/me", undefined, "staff1");
  ok(me.status === 200 && me.json.perms === null && me.json.client_files === false, "before the migration: the portal is told there is no Files screen", me.text);
}

// The portal must not ask for what the server refuses without money: that sent the person back to sign in.
{
  const portal = readFileSync(new URL("../portal.html", import.meta.url), "utf8");
  ok(portal.indexOf("(portalNoMoney() ? Promise.resolve(null) : loadEntryState())") !== -1, "portal boot skips the daily log for a sign in without money");
}

log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
