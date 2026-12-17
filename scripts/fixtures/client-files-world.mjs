// Two businesses with files in every place the Files screen reads, and every
// login role, on the REAL Worker (attack-world.mjs). Used by test-client-files*.mjs.
import { newAttackWorld } from "./attack-world.mjs";

export const MIGRATION = "migrations/2026-12-16_client_files.sql";

export async function filesWorld(opts) {
  opts = opts || {};
  const w = await newAttackWorld({ migrations: opts.off ? [] : [MIGRATION] });
  const d = w.d, A = w.A, B = w.B;
  w.fileA = "/api/clients/" + A;
  w.fileB = "/api/clients/" + B;
  d.x("INSERT INTO gm_jobs (id, client_id, obra, job_name, lead_id) VALUES ('job-sam', ?, 'Jordan Rivers', 'Paver patio', ?)", A, w.leadA);
  d.x("INSERT INTO gm_jobs (id, client_id, obra, job_name, lead_id) VALUES ('job-nina', ?, 'Nina Lead', 'Kitchen', ?)", A, w.leadA2);
  d.x("INSERT INTO gm_jobs (id, client_id, obra, job_name, lead_id) VALUES ('job-b', ?, 'Rival Customer', 'Rival roof', 'lead-b1')", B);
  const put = async (key, body) => w.env.ASSETS.put(key, body);
  const jobFile = async (id, cid, job, name, type) => {
    const key = "job-photos/" + cid + "/" + id + (type === "application/pdf" ? ".pdf" : ".jpg");
    d.x("INSERT INTO gm_job_photos (id, job_id, client_id, r2_key, uploaded_by, content_type, file_name) VALUES (?, ?, ?, ?, 'Pat', ?, ?)", id, job, cid, key, type, name);
    await put(key, "BYTES " + id);
  };
  const leadFile = async (id, cid, lead, name) => {
    const key = "lead-files/" + lead + "/" + id + ".pdf";
    d.x("INSERT INTO gm_lead_files (id, lead_id, client_id, r2_key, file_name, content_type, uploaded_by) VALUES (?, ?, ?, ?, ?, 'application/pdf', 'Pat')", id, lead, cid, key, name);
    await put(key, "BYTES " + id);
  };
  await jobFile("jf-sam", A, "job-sam", "patio-permit.pdf", "application/pdf");
  await jobFile("jf-nina", A, "job-nina", "kitchen-photo.jpg", "image/jpeg");
  await jobFile("jf-b", B, "job-b", "rival-permit.pdf", "application/pdf");
  await leadFile("lf-sam", A, w.leadA, "signed-estimate.pdf");
  await leadFile("lf-nina", A, w.leadA2, "nina-notes.pdf");
  await leadFile("lf-b", B, "lead-b1", "rival-secret.pdf");
  d.x("INSERT INTO gm_job_condition_photos (id, client_id, job_id, r2_key, content_type, note) VALUES ('cp-nina', ?, 'job-nina', 'condition-photos/client-1/cp-nina.jpg', 'image/jpeg', 'old floor')", A);
  await put("condition-photos/client-1/cp-nina.jpg", "BYTES cp-nina");
  d.x("INSERT INTO gm_subcontractors (id, client_id, name, coi_r2_key, coi_expires) VALUES ('sub-a', ?, 'Tile Sub', 'sub-docs/client-1/coi.pdf', ?)", A, "2027-03-01");
  await put("sub-docs/client-1/coi.pdf", "BYTES coi");
  const doc = async (id, cid, title, visibility, visible) => {
    const key = "client-documents/" + cid + "/" + id + ".pdf";
    d.x("INSERT INTO client_documents (id, client_id, title, file_name, file_url, content_type, uploaded_by, visibility, client_visible) VALUES (?, ?, ?, ?, ?, 'application/pdf', 'Rafa', ?, ?)", id, cid, title, id + ".pdf", key, visibility, visible);
    await put(key, "BYTES " + id);
  };
  await doc("doc-client", A, "Strategy plan", "client", 1);
  await doc("doc-sales", A, "Approach scripts", "seller", 1);
  await doc("doc-hidden", A, "Draft not shared", "client", 0);
  await doc("doc-b", B, "Rival strategy", "client", 1);

  w.upload = async function (who, cid, fields, file) {
    const fd = new FormData();
    Object.keys(fields).forEach((k) => fd.append(k, fields[k]));
    const f = file || { name: "new.pdf", type: "application/pdf", body: "%PDF-1.4 test" };
    fd.append("file", new File([f.body], f.name, { type: f.type }));
    const req = new Request("https://apex-api.test/api/clients/" + cid + "/cf/upload", { method: "POST", headers: { Authorization: "Bearer " + w.tokens[who], "CF-Connecting-IP": "198.51.100.9" }, body: fd });
    const res = await w.W.default.fetch(req, w.env, { waitUntil: function () {} });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch (e) {}
    return { status: res.status, text: text, json: json };
  };
  w.index = async function (who, cid, q) {
    const r = await w.as("GET", "/api/clients/" + (cid || A) + "/cf" + (q ? "?q=" + encodeURIComponent(q) : ""), undefined, who);
    r.ids = r.json && r.json.items ? r.json.items.map((i) => i.id).sort() : [];
    return r;
  };
  w.open = (who, source, id, cid) => w.as("GET", "/api/clients/" + (cid || A) + "/cf/file/" + source + "/" + id, undefined, who);
  // The switches of one login, set the way the screen stores them.
  w.perms = (username, set, cid) => {
    const cols = Object.keys(set);
    d.x("INSERT OR REPLACE INTO cf_person_perms (client_id, person_key, " + cols.join(", ") + ") VALUES (?, ?, " + cols.map(() => "?").join(", ") + ")", cid || A, "login:" + username, ...cols.map((c) => (set[c] ? 1 : 0)));
  };
  return w;
}
