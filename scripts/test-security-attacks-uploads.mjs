// Security pass 2026-12-08, battle test: uploads. A page of script dressed as a picture or a
// PDF, a file far too big, a file name that tries to climb folders, another business, another
// salesperson's lead; and what comes back when the stored file is opened.
//   node scripts/test-security-attacks-uploads.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld();
const d = w.d, A = w.A, B = w.B;
const HTML = "<html><script>alert(document.cookie)</script></html>";
async function send(method, path, who, form) {
  const headers = { "CF-Connecting-IP": "198.51.100.9", "User-Agent": "TestBrowser/1.0" };
  if (who) { headers.Authorization = "Bearer " + w.tokens[who]; }
  const res = await w.W.default.fetch(new Request("https://apex-api.test" + path, { method: method, headers: headers, body: form }), w.env, { waitUntil: () => {} });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null; try { json = JSON.parse(buf.toString()); } catch (e) { json = null; }
  return { status: res.status, headers: res.headers, text: buf.toString(), json: json, size: buf.length };
}
const file = (field, content, type, name) => { const f = new FormData(); f.append(field, new Blob([content], { type: type }), name); return f; };
const stored = () => w.env.ASSETS.m.size;

// ---- the business logo ----
let n = stored();
attack("logo: a web page uploaded as itself (text/html)", await send("POST", "/api/clients/" + A + "/logo", "owner1", file("logo", HTML, "text/html", "x.html")), (r) => r.status === 400 && stored() === n);
attack("logo: an SVG picture (can carry script)", await send("POST", "/api/clients/" + A + "/logo", "owner1", file("logo", "<svg onload='alert(1)'/>", "image/svg+xml", "x.svg")), (r) => r.status === 400 && stored() === n);
attack("logo: uploaded to ANOTHER business", await send("POST", "/api/clients/" + B + "/logo", "owner1", file("logo", "PNG", "image/png", "x.png")), (r) => r.status === 403 && stored() === n);
attack("logo: no sign in", await send("POST", "/api/clients/" + A + "/logo", null, file("logo", "PNG", "image/png", "x.png")), (r) => r.status === 401 && stored() === n);
const big = new Uint8Array(21 * 1024 * 1024);
attack("logo: a 21 MB file", await send("POST", "/api/clients/" + A + "/logo", "owner1", file("logo", big, "image/png", "big.png")), (r) => r.status === 400 && stored() === n, "stored objects: " + (stored() - n));
const disguised = await send("POST", "/api/clients/" + A + "/logo", "owner1", file("logo", HTML, "image/png", "../../evil.html"));
check("set up: a page of script dressed as a PNG is taken (the type is what the browser said)", disguised.status === 200, disguised.status + " " + disguised.text.slice(0, 120));
const key = d.one("SELECT logo_url AS k FROM clients WHERE id = ?", A).k;
attack("logo: the file name tries to climb folders or keep .html", key, /^logos\/client-1-\d+\.png$/.test(key), key);
const got = await send("GET", "/api/clients/" + A + "/logo-image", null);
attack("logo: the disguised page opened from its public address runs as a page", got, got.status === 200 && /^image\//.test(got.headers.get("Content-Type") || "") && (got.headers.get("X-Content-Type-Options") || "").toLowerCase() === "nosniff",
  "Content-Type " + got.headers.get("Content-Type") + ", X-Content-Type-Options " + got.headers.get("X-Content-Type-Options"));
// ---- a file on a lead ----
const LF = "/api/clients/" + A + "/gm/leads/";
n = stored();
attack("lead file: a web page as itself", await send("POST", LF + w.leadA + "/files", "owner1", file("file", HTML, "text/html", "x.html")), (r) => r.status === 400 && stored() === n);
attack("lead file: 16 MB", await send("POST", LF + w.leadA + "/files", "owner1", file("file", new Uint8Array(16 * 1024 * 1024), "application/pdf", "big.pdf")), (r) => r.status === 400 && stored() === n);
attack("lead file: a salesperson uploads to ANOTHER salesperson's lead", await send("POST", LF + w.leadA2 + "/files", "seller-sam", file("file", "%PDF-1.4", "application/pdf", "x.pdf")), (r) => r.status === 403 && stored() === n);
attack("lead file: uploaded to a lead of ANOTHER business through the own path", await send("POST", LF + "lead-b1/files", "owner1", file("file", "%PDF-1.4", "application/pdf", "x.pdf")), (r) => r.status === 404 && stored() === n);
const up = await send("POST", LF + w.leadA + "/files", "seller-sam", file("file", HTML, "application/pdf", "../../../evil.html"));
check("set up: a page of script dressed as a PDF is taken on the salesperson's own lead", up.status === 200, up.status + " " + up.text.slice(0, 160));
const row = d.one("SELECT id, r2_key, file_name, content_type FROM gm_lead_files WHERE lead_id = ? ORDER BY rowid DESC LIMIT 1", w.leadA);
attack("lead file: the file name decides where it is stored", row.r2_key, row.r2_key.indexOf("..") === -1 && !/evil|\.html/.test(row.r2_key) && String(row.file_name).indexOf("/") === -1, JSON.stringify(row));
const open = await send("GET", LF + w.leadA + "/files/" + row.id + "/file", "owner1");
attack("lead file: the disguised page, opened by the owner, runs as a page in the app's address", open, open.status === 200 && (open.headers.get("Content-Type") || "") === "application/pdf" && (open.headers.get("X-Content-Type-Options") || "").toLowerCase() === "nosniff",
  "Content-Type " + open.headers.get("Content-Type") + ", X-Content-Type-Options " + open.headers.get("X-Content-Type-Options"));
attack("lead file: opened by the other business", await send("GET", "/api/clients/" + B + "/gm/leads/" + w.leadA + "/files/" + row.id + "/file", "owner2"), (r) => r.status === 404 || r.status === 403);
attack("lead file: opened with no sign in", await send("GET", LF + w.leadA + "/files/" + row.id + "/file", null), (r) => r.status === 401);
// Every answer of the Worker says "do not guess the type".
for (const [m, path, who] of [["GET", "/api/app-version", null], ["GET", "/api/clients/" + A + "/gm/leads", "owner1"], ["GET", "/api/nope", null], ["OPTIONS", "/api/clients", null], ["GET", "/api/public/estimates/" + "0".repeat(48), null]]) {
  const r = await send(m, path, who);
  check(m + " " + path.replace(A, "<own>") + " (" + r.status + ") carries X-Content-Type-Options: nosniff", (r.headers.get("X-Content-Type-Options") || "") === "nosniff");
}
process.exit(process.exitCode || 0);
