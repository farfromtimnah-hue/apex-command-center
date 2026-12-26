// Security review of 98d8e354: one section per finding, plus Nicole's ruling
// that logins which exist today keep today's access. The REAL Worker on an
// in-memory database. No network, no production database.
//
//   node scripts/test-client-files-review.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { filesWorld } from "./fixtures/client-files-world.mjs";

let fail = 0, pass = 0;
const log = console.log;
console.log = function () {}; console.error = function () {};
const ok = (c, m, extra) => { log((c ? "PASS  " : "FAIL  ") + m + (c || extra === undefined ? "" : "  " + String(extra).slice(0, 300))); if (c) { pass++; } else { fail++; } };
const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const KEEP = "migrations/optional_cf_keep_todays_access.sql";
async function section(name, fn) {
  log("--- " + name);
  try { await fn(); } catch (e) { ok(false, name + " crashed", e && e.stack); }
}
const person = (w, id, cid, role, user, phone) => w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES (?, ?, ?, ?, ?, ?, 'active')", id, cid, role, user || id, phone, user);
// Documents of a project, one of each kind that serves a file.
async function paperwork(w) {
  const d = w.d, A = w.A, put = (k) => w.env.ASSETS.put(k, "BYTES " + k);
  d.x("INSERT INTO gm_contracts (id, client_id, job_id, lead_id, number, revision, status, library_version, template_scope, selections_json, answers_json, flags_json, rules_json, contract_amount_cents, contract_date, public_token, created_by) VALUES ('ct-nina', ?, 'job-nina', ?, 'CT-9', 1, 'completed', 'v1', 'x', '{}', '{}', '{}', '{}', 100, '2026-12-01', 'tok-ct9', 'x')", A, w.leadA2);
  d.x("INSERT INTO gm_job_punch_items (id, client_id, job_id, text, photo_r2_key, photo_content_type) VALUES ('punch-n', ?, 'job-nina', 'door', 'punch-photos/client-1/p.jpg', 'image/jpeg')", A);
  d.x("INSERT INTO gm_job_lienors (id, client_id, job_id, name, conditional_release_r2_key) VALUES ('lien-n', ?, 'job-nina', 'Supplier', 'lien-releases/client-1/l.pdf')", A);
  d.x("INSERT INTO gm_job_affidavits (id, client_id, job_id, mode, notarized_r2_key, notarized_at) VALUES ('aff-n', ?, 'job-nina', 'notary', 'affidavits/client-1/a.pdf', datetime('now'))", A);
  await put("punch-photos/client-1/p.jpg"); await put("lien-releases/client-1/l.pdf"); await put("affidavits/client-1/a.pdf");
}

await section("1 private and restricted files on every route", async () => {
  const w = await filesWorld(); const d = w.d, A = w.A, FA = w.fileA;
  await paperwork(w);
  d.x("INSERT INTO gm_job_condition_photos (id, client_id, job_id, r2_key, content_type, note) VALUES ('cp-open', ?, 'job-nina', 'condition-photos/client-1/open.jpg', 'image/jpeg', 'wall')", A);
  await w.env.ASSETS.put("condition-photos/client-1/open.jpg", "BYTES open");
  const P = FA + "/gm/";
  // sent before the photo was marked private
  const early = await w.as("POST", P + "jobs/job-nina/acks", { kind: "before_photos" }, "owner1");
  const earlyTok = d.one("SELECT public_token FROM gm_job_acks WHERE id = ?", early.json.ack_id).public_token;
  await w.as("PUT", FA + "/cf/meta", { source: "condition", id: "cp-nina", private: true }, "owner1");
  ok((await w.as("GET", P + "jobs/job-nina/condition-photos/cp-nina/file", undefined, "staff1")).status === 404, "a private before photo does not open on its own old route");
  ok((await w.req("GET", "/api/public/acks/" + earlyTok + "/photo/cp-nina")).status === 404, "nor on an unsigned acknowledgment's public link sent earlier");
  ok(!/cp-nina/.test((await w.req("GET", "/api/public/acks/" + earlyTok)).text), "and that page no longer lists it");
  for (const who of ["staff1", "owner1"]) {
    const sent = await w.as("POST", P + "jobs/job-nina/acks", { kind: "before_photos" }, who);
    const row = sent.json && sent.json.ack_id ? d.one("SELECT public_token, payload_json FROM gm_job_acks WHERE id = ?", sent.json.ack_id) : null;
    ok(row && /cp-open/.test(row.payload_json) && !/cp-nina/.test(row.payload_json), who + " sends an acknowledgment: the private photo is not in it", sent.text);
    ok(row && (await w.req("GET", "/api/public/acks/" + row.public_token + "/photo/cp-nina")).status === 404, who + ": the public link cannot fetch it");
  }
  ok((await w.as("GET", P + "jobs/job-nina/condition-photos/cp-open/file", undefined, "staff1")).status === 200, "an ordinary before photo still opens");

  const routes = [
    ["GET", "jobs/job-nina/condition-photos/cp-open/file"], ["GET", "jobs/job-nina/condition-photos"], ["POST", "jobs/job-nina/condition-photos"],
    ["POST", "jobs/job-nina/acks", { kind: "before_photos" }], ["GET", "contracts/ct-nina"], ["GET", "contracts/ct-nina/preview"], ["POST", "contracts/ct-nina/signed-copy", {}],
    ["GET", "punch/punch-n/photo"], ["GET", "lienors/lien-n/file/conditional"], ["GET", "affidavits/aff-n/file"], ["GET", "jobs/job-nina/affidavit"]
  ];
  const before = [];
  for (const [m, p, b] of routes) { before.push((await w.as(m, P + p, b, "staff1")).status); }
  ok(before.every((s) => s !== 403), "default switches: every one of these behaves as it did", before.join(" "));
  w.perms("staff1", { files_all: 0 });
  for (const [m, p, b] of routes) {
    const r = await w.as(m, P + p, b, "staff1");
    ok(r.status === 403 || r.status === 404, "everyone's jobs off: " + m + " " + p + " refused", r.status + " " + r.text.slice(0, 80));
  }
  ok((await w.as("POST", P + "pdf-link", { kind: "contract", id: "ct-nina" }, "staff1")).status === 403, "and no PDF link for that contract");
  const punch = await w.as("GET", P + "jobs/job-nina/punch", undefined, "staff1");
  ok(punch.status === 200 && !/punch\/punch-n\/photo/.test(punch.text), "the punch list stays, without its photo link", punch.text.slice(0, 120));
  const liens = await w.as("GET", P + "jobs/job-nina/lienors", undefined, "staff1");
  ok(liens.status === 200 && !/lienors\/lien-n\/file/.test(liens.text), "the lienor list stays, without the release link");
});

await section("2 a login without costs: typed or zero costs are ignored, stored ones kept", async () => {
  const w = await filesWorld(); const d = w.d, A = w.A, FA = w.fileA;
  d.x("INSERT INTO gm_pricing (id, client_id, item, price, cost_breakdown, cost_total) VALUES ('price-1', ?, 'Pavers', 10, '[{\"label\":\"Tile\",\"amount\":4,\"type\":\"material\"}]', 4)", A);
  // the request shape of the installed iPhone app: cost fields as zeros
  const est = (extra) => ({ lead_id: w.leadA, job_name: "Patio", schedule: [{ label: "Completion", pct: 100 }], mode: "single",
    options: [{ items: [Object.assign({ item_name: "Custom wall", qty: 1, rate_cents: 5000, material_cost_cents: 0, labor_cost_cents: 0, other_cost_cents: 0 }, extra || {})] }] });
  const made = await w.as("POST", FA + "/gm/estimates", est(), "staff1");
  ok(made.status === 200, "staff saves an estimate from the old app's request", made.text);
  const eid = made.json.estimate.id;
  d.x("UPDATE gm_estimate_items SET material_cost_cents = 1234 WHERE estimate_id = ?", eid);
  const line = d.one("SELECT id FROM gm_estimate_items WHERE estimate_id = ?", eid).id;
  const again = await w.as("PUT", FA + "/gm/estimates/" + eid, est({ source_line_id: line }), "staff1");
  const kept = d.one("SELECT i.material_cost_cents AS m FROM gm_estimate_items i JOIN gm_estimate_options o ON o.id = i.option_id WHERE i.estimate_id = ?", eid);
  ok(again.status === 200 && kept && kept.m === 1234, "saving again keeps the stored cost", again.text + " " + JSON.stringify(kept));
  d.x("UPDATE gm_leads SET material = 987612345 WHERE id = ?", w.leadA);
  const put = await w.as("PUT", FA + "/gm/leads/" + w.leadA, { material: 0, cliente: "Jordan Rivers" }, "staff1");
  ok(put.status === 200 && d.one("SELECT material FROM gm_leads WHERE id = ?", w.leadA).material === 987612345, "a lead save with a zero cost succeeds and keeps the stored one", put.text);
  const price = await w.as("PUT", FA + "/gm/pricing/price-1", { notes: "n", cost_breakdown: [{ label: "x", amount: 0, type: "material" }] }, "staff1");
  ok(price.status === 200 && d.one("SELECT cost_total FROM gm_pricing WHERE id = 'price-1'").cost_total === 4, "price list costs are kept", price.text);
  d.x("UPDATE gm_leads SET estagio = 'Fechado' WHERE id = ?", w.leadA);
  const imp = await w.as("POST", FA + "/gm/pricing/import", { csv: "item,price,material\nPavers,11,0\n", mapping: { item: 0, price: 1 }, cost_types: { material: "material" }, mode: "commit", commit: true }, "staff1");
  ok(d.one("SELECT cost_total FROM gm_pricing WHERE id = 'price-1'").cost_total === 4, "a spreadsheet import does not overwrite stored costs", imp.text.slice(0, 200));
  const head = read("migrations/2026-12-16_client_files.sql").split("CREATE TABLE")[0];
  ok(!/Worker behaves exactly as before/.test(head) && /changes what existing logins/i.test(head), "the migration header says what running it alone does");
});

await section("3 the guard reads only what it needs", async () => {
  const measure = async (extraLeads) => {
    const w = await filesWorld(); const d = w.d, A = w.A, FA = w.fileA;
    for (let i = 0; i < extraLeads; i++) {
      d.x("INSERT INTO gm_leads (id, client_id, cliente, telefone, vendedor, estagio) VALUES (?, ?, 'L', '1', 'X', 'Estimate')", "bulk-" + i, A);
      if (i < extraLeads / 4) { d.x("INSERT INTO gm_jobs (id, client_id, obra, lead_id) VALUES (?, ?, 'J', ?)", "bj-" + i, A, "bulk-" + i); }
    }
    w.perms("staff1", { files_all: 0 });
    const P = w.env.DB.prepare.bind(w.env.DB); let rows = 0;
    w.env.DB.prepare = function (sql) {
      const wrap = (s) => ({ bind: (...a) => wrap(s.bind(...a)), all: async () => { const x = await s.all(); rows += (x.results || []).length; return x; },
        first: async () => { const x = await s.first(); if (x) { rows++; } return x; }, run: () => s.run(), _sync: () => s._sync() });
      return wrap(P(sql));
    };
    const out = {};
    for (const [name, who, path] of [["photo", "staff1", "/gm/jobs/job-sam/photos/jf-sam/file"], ["list", "staff1", "/gm/jobs/job-sam/photos"],
      ["new screen file", "staff1", "/cf/file/job/jf-sam"], ["seller lead file", "seller-sam", "/gm/leads/" + w.leadA + "/files/lf-sam/file"], ["owner photo", "owner1", "/gm/jobs/job-sam/photos/jf-sam/file"]]) {
      rows = 0; await w.as("GET", FA + path, undefined, who); out[name] = rows;
    }
    return out;
  };
  // D1 bills rows walked, not rows returned: the guard's own queries must use id lookups.
  {
    const w = await filesWorld(); w.perms("staff1", { files_all: 0 });
    const P = w.env.DB.prepare.bind(w.env.DB), seen = [];
    w.env.DB.prepare = function (sql) { seen.push(sql); return P(sql); };
    await w.as("GET", w.fileA + "/gm/jobs/job-sam/photos/jf-sam/file", undefined, "staff1");
    w.env.DB.prepare = P;
    const guard = seen.filter((q) => /json_each/.test(q) && /gm_(jobs|leads)/.test(q));
    const plans = guard.map((q) => w.d.raw.prepare("EXPLAIN QUERY PLAN " + q).all(...Array(q.split("?").length - 1).fill("x")).map((r) => r.detail).join("; "));
    const bad = plans.filter((p) => /SCAN gm_(jobs|leads)\b|idx_gmj_client|idx_gml_client/.test(p));
    ok(guard.length >= 2 && bad.length === 0, "the guard's " + guard.length + " project and customer queries look rows up by id", plans.join(" | "));
  }
  const small = await measure(4), big = await measure(400);
  for (const k of Object.keys(small)) { ok(big[k] <= small[k] + 1 && big[k] < 30, k + ": rows read do not grow with the business (" + small[k] + " at 6 leads, " + big[k] + " at 402)"); }
});

await section("4 a partner cannot give back what they do not have", async () => {
  const w = await filesWorld(); const d = w.d, A = w.A, FA = w.fileA;
  person(w, "p-fin", A, "staff_finance", "fin1", "+14075550104");
  person(w, "p-staff", A, "staff", "staff1", "+14075550103");
  w.perms("partner1", { money: 0 });
  ok((await w.as("PUT", "/api/gm/people/p-fin/perms", { money: false }, "owner1")).status === 200, "set up: the owner switches money off for a person");
  ok((await w.as("PUT", "/api/gm/people/p-fin/perms", { reset: true }, "partner1")).status === 403, "partner without money: reset refused");
  ok((await w.as("GET", FA + "/gm/finance", undefined, "fin1")).status === 403, "and the person still has none");
  ok((await w.as("POST", "/api/gm/people/p-staff/role", { role: "staff_finance" }, "partner1")).status === 403 && d.one("SELECT role FROM client_logins WHERE username = 'staff1'").role === "staff", "role change that would add money: refused");
  ok((await w.as("POST", "/api/gm/people", { name: "Via Role", role: "staff_finance", phone: "4075550995" }, "partner1")).status === 403, "nor by adding a new person with it");
  ok((await w.as("POST", "/api/gm/people", { name: "Plain Finance", role: "staff_finance", phone: "4075550994", perms: { money: false, see_costs: true } }, "partner1")).status === 200, "with money switched off they may add them");
  ok((await w.as("PUT", "/api/gm/people/p-staff/perms", { files_all: false }, "partner1")).status === 200, "taking access away is still allowed");
  ok((await w.as("POST", "/api/gm/people/p-staff/role", { role: "staff_finance" }, "owner1")).status === 200, "the owner changes the role freely");
});

await section("5 rollback: screens off, protection on", async () => {
  const w = await filesWorld(); const FA = w.fileA;
  await w.as("PUT", FA + "/cf/meta", { source: "job", id: "jf-sam", private: true }, "owner1");
  w.env.CF_SCREENS = "off";
  ok((await w.as("GET", FA + "/cf", undefined, "owner1")).status === 404, "CF_SCREENS=off: the Files screen is gone");
  ok((await w.as("GET", "/api/gm/cf/staff", undefined, "rafa")).status === 404, "and the staff one");
  ok((await w.as("GET", "/api/portal/me", undefined, "owner1")).json.client_files === false, "the portal is told so");
  ok((await w.as("GET", FA + "/gm/jobs/job-sam/photos/jf-sam/file", undefined, "staff1")).status === 404, "private files stay private");
  ok((await w.as("GET", FA + "/gm/finance", undefined, "staff1")).status === 403, "switches still hold");
});

await section("6 the Advanced button on a person works", async () => {
  const ctx = { window: { PORTAL_CLIENT_FILES: true }, document: { addEventListener() {} }, isEn: () => true, gmT: (p, e) => e, escHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;") };
  vm.createContext(ctx); vm.runInContext(read("files-view.js"), ctx);
  const html = ctx.cfPersonButton("p:abc");
  const onclick = /onclick="([^"]*)"/.exec(html)[1];
  const decoded = onclick.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&amp;/g, "&");
  ok(decoded === 'cfPersonOpen("p:abc")', "the click runs cfPersonOpen with the person", decoded);
});

await section("7 encoded slot and folder ids", async () => {
  const w = await filesWorld(); const FA = w.fileA;
  const slot = (await w.index("owner1")).json.slots[0];
  ok((await w.as("PUT", FA + "/cf/slots/" + encodeURIComponent(slot.id), { name: "Renamed" }, "owner1")).status === 200, "rename a default slot as the page sends it (" + encodeURIComponent(slot.id) + ")");
  const now = (await w.index("owner1")).json.slots[0];
  ok((await w.as("DELETE", FA + "/cf/slots/" + encodeURIComponent(now.id), undefined, "owner1")).status === 200, "remove a saved slot (" + encodeURIComponent(now.id) + ")");
  const fid = (await w.as("POST", FA + "/cf/folders", { name: "F" }, "owner1")).json.id;
  ok((await w.as("PUT", FA + "/cf/folders/" + fid.replace(/-/g, "%2D"), { name: "G" }, "owner1")).status === 200, "an encoded folder id too");
});

await section("8 Apex's documents: a business sets no search text and no expiry", async () => {
  const w = await filesWorld(); const d = w.d, FA = w.fileA;
  const day = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  for (const who of ["owner1", "partner1", "staff1", "seller-sam"]) {
    const t = await w.as("PUT", FA + "/cf/meta", { source: "apex", id: "doc-sales", text: "poisoned words" }, who);
    const e = await w.as("PUT", FA + "/cf/meta", { source: "apex", id: "doc-sales", expires_on: day }, who);
    const row = d.one("SELECT text_index, expires_on, set_by_login FROM cf_file_meta WHERE source = 'apex' AND source_id = 'doc-sales'");
    ok(e.status === 403 && (!row || (!row.text_index && !row.expires_on && !row.set_by_login)), who + ": neither", t.status + " " + e.status + " " + JSON.stringify(row));
  }
  ok((await w.index("owner1")).json.items.find((i) => i.id === "doc-sales").needs_text === false, "the portal is not asked to read Apex's PDFs");
  ok((await w.as("PUT", "/api/gm/cf/staff/meta", { client_id: w.A, id: "doc-sales", text: "real words", expires_on: day }, "rafa")).status === 200, "Apex staff still do");
});

await section("9 folder changes follow the project switch", async () => {
  const w = await filesWorld(); const d = w.d, FA = w.fileA;
  const id = (await w.as("POST", FA + "/cf/folders", { name: "Nina docs", job_id: "job-nina" }, "owner1")).json.id;
  w.perms("staff1", { files_all: 0 });
  ok((await w.as("PUT", FA + "/cf/folders/" + id, { name: "renamed" }, "staff1")).status === 404 && d.one("SELECT name FROM cf_folders WHERE id = ?", id).name === "Nina docs", "cannot rename another project's folder");
  w.perms("partner1", { files_all: 0 });
  ok((await w.as("DELETE", FA + "/cf/folders/" + id, undefined, "partner1")).status === 404, "nor delete it");
});

await section("10 a database hiccup", async () => {
  const w = await filesWorld(); const FA = w.fileA;
  const P = w.env.DB.prepare.bind(w.env.DB);
  w.env.DB.prepare = function (sql) { if (/cf_person_perms/.test(sql)) { throw new Error("D1_ERROR: internal error"); } return P(sql); };
  const tryIt = async (who, path) => { try { return await w.as("GET", path, undefined, who); } catch (e) { return { status: "threw", text: e.message }; } };
  const owner = await tryIt("owner1", FA + "/gm/jobs/job-sam/photos/jf-sam/file");
  ok(owner.status === 200, "the owner's own files still open", owner.status);
  const me = await tryIt("owner1", "/api/portal/me");
  ok(me.status === 200, "and the portal still opens", me.status);
  const staff = await tryIt("staff1", FA + "/gm/finance");
  ok(staff.status === 503, "a person with switches is told to try again, never let past them", staff.status + " " + staff.text);
});

await section("11 shared files do not cross people on a shared phone", async () => {
  const run = async (stored) => {
    const calls = { clear: 0, read: 0 }, store = {};
    if (stored) { store.apex_share_owner = stored; }
    const ctx = { window: { PORTAL_CLIENT_FILES: true, Capacitor: { Plugins: { ApexShareInbox: {
        list: () => Promise.resolve({ files: calls.clear ? [] : ["11111111-1111-1111-1111-111111111111__a.pdf"] }),
        read: () => { calls.read++; return Promise.resolve({ data: "" }); }, remove: () => Promise.resolve({}), clear: () => { calls.clear++; return Promise.resolve({}); } } } } },
      document: { addEventListener() {}, getElementById: () => null }, localStorage: { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
      atob: (s) => Buffer.from(s, "base64").toString("binary"), File: class {}, setTimeout: () => 0 };
    vm.createContext(ctx); vm.runInContext(read("files-view.js"), ctx);
    ctx.cfUploadStart = () => {};
    ctx.window.PORTAL_SHARE_OWNER = "client-1|staff1";
    await ctx.cfShareInbox();
    return { calls, store, ctx };
  };
  const other = await run("client-1|owner1");
  ok(other.calls.clear === 1 && other.calls.read === 0, "a different person signs in: the inbox is emptied, nothing is offered", JSON.stringify(other.calls));
  const same = await run("client-1|staff1");
  ok(same.calls.clear === 0 && same.calls.read === 1, "the same person: their file is offered", JSON.stringify(same.calls));
  ok((await run(null)).calls.read === 0, "nobody recorded yet: nothing is offered");
  if (same.ctx.cfClearShared) { await same.ctx.cfClearShared(); }
  ok(same.calls.clear === 1 && !same.store.apex_share_owner, "signing out empties it");
  const portal = read("portal.html");
  const out = portal.slice(portal.indexOf("function handleSignOut("), portal.indexOf("function handleSignOut(") + 900);
  ok(/cfClearShared/.test(out), "the portal's sign out calls it");
  ok(/CAPPluginMethod\(name: "clear"/.test(read("ios/App/App/ApexShareInboxPlugin.swift")), "and the app has the method");
});

await section("Nicole's ruling: today's logins keep today's access", async () => {
  const seed = async (w) => {
    const d = w.d, A = w.A;
    d.x("INSERT INTO gm_pricing (id, client_id, item, price, cost_breakdown, cost_total) VALUES ('price-1', ?, 'Pavers', 10, '[{\"label\":\"Tile\",\"amount\":4,\"type\":\"material\"}]', 4)", A);
    d.x("UPDATE gm_leads SET material = 987612345 WHERE id = ?", w.leadA);
    d.x("UPDATE gm_jobs SET material = 987612345 WHERE id = 'job-sam'");
    person(w, "p-invited", A, "staff", null, "+14075550990");
  };
  // What each login can do, as statuses and what money figures the answers carry.
  const snapshot = async (w) => {
    const FA = w.fileA, out = {};
    const see = (r) => [r.status, /987612345/.test(r.text), /"cost_(total|breakdown)"/.test(r.text)].join("/");
    for (const who of ["owner1", "partner1", "fin1", "staff1", "seller-sam", "seller-nina"]) {
      for (const p of ["/gm/invoices", "/gm/finance", "/gm/jobs", "/gm/leads", "/gm/pricing", "/gm/config", "/gm/estimates", "/documents"]) {
        out[who + " GET " + p] = see(await w.as("GET", FA + p, undefined, who));
      }
      const me = await w.as("GET", "/api/portal/me", undefined, who);
      out[who + " seller_costs"] = String(me.json && me.json.seller_costs);
      const old = { lead_id: w.leadA, job_name: "Patio", schedule: [{ label: "Completion", pct: 100 }], mode: "single",
        options: [{ items: [{ item_name: "Pavers", pricing_id: "price-1", qty: 1, rate_cents: 900, rate_override_reason: "deal", material_cost_cents: 0, labor_cost_cents: 0, other_cost_cents: 0 }] }] };
      out[who + " POST estimate (old app body)"] = (await w.as("POST", FA + "/gm/estimates", old, who)).status;
      out[who + " PUT lead cost"] = (await w.as("PUT", FA + "/gm/leads/" + w.leadA, { material: 987612345 }, who)).status;
      out[who + " invoices from estimate"] = (await w.as("POST", FA + "/gm/jobs/job-sam/invoices-from-estimate", {}, who)).status;
      out[who + " lead file"] = (await w.as("GET", FA + "/gm/leads/" + w.leadA + "/files/lf-sam/file", undefined, who)).status;
      out[who + " project photo"] = (await w.as("GET", FA + "/gm/jobs/job-sam/photos/jf-sam/file", undefined, who)).status;
    }
    return out;
  };
  for (const setting of [null, "yes", "no"]) {
    const today = await filesWorld({ off: true });
    const after = await filesWorld();
    for (const w of [today, after]) { await seed(w); w.d.x("UPDATE clients SET seller_sees_costs = ? WHERE id = ?", setting, w.A); }
    after.d.raw.exec(read(KEEP));
    const a = await snapshot(today), b = await snapshot(after);
    const diff = Object.keys(a).filter((k) => String(a[k]) !== String(b[k])).map((k) => k + ": " + a[k] + " -> " + b[k]);
    ok(diff.length === 0, "business setting " + setting + ": " + Object.keys(a).length + " checks identical before and after both migrations", diff.join("; "));
    ok(after.d.one("SELECT as_before FROM cf_person_perms WHERE person_key = 'p-invited'").as_before === 1, "someone invited but not yet signed in is covered too");
  }
  // New logins follow the approved table.
  const w = await filesWorld(); await seed(w); w.d.raw.exec(read(KEEP));
  w.login("newstaff", w.A, "staff", "New Staff");
  w.login("newseller", w.A, "seller", "Sam Seller New");
  w.d.x("UPDATE gm_leads SET vendedor = 'Sam Seller New' WHERE id = ?", w.leadA);
  ok((await w.as("GET", w.fileA + "/gm/invoices", undefined, "newseller")).status === 403, "a new salesperson: no invoices");
  ok(!/987612345/.test((await w.as("GET", w.fileA + "/gm/jobs", undefined, "newseller")).text), "no costs");
  ok(!/987612345/.test((await w.as("GET", w.fileA + "/gm/jobs", undefined, "newstaff")).text) && (await w.as("GET", w.fileA + "/gm/finance", undefined, "newstaff")).status === 403, "new staff: no costs, no money");
  const head = read(KEEP).split("INSERT")[0];
  ok(!/NOT part of the publish steps/.test(head) && /REQUIRED/.test(head), "the second migration says it is a required step");
});

log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
