// Builds help/media-manifest.json: the committed list (path, byte size, sha256) of every picture, poster and video
// that help/guides.json names. Only names, sizes and hashes; the pictures themselves are private and never committed.
// The tests (test-help-system.mjs, test-help-private.mjs, test-help-media-manifest.mjs) compare guides.json with it.
//
//   node scripts/build-help-media-manifest.mjs                 build from the source folder, read R2 for paths it lacks
//   node scripts/build-help-media-manifest.mjs --r2 none       build only from local files (fails if a named path has none)
//   node scripts/build-help-media-manifest.mjs --r2 all        also compare EVERY local file with R2 (read only, slow)
//   node scripts/build-help-media-manifest.mjs --check         change nothing: compare guides.json, the manifest and local files
//   --source <dir>        folder shaped like help-private (default ~/apex-client-files/help-private, the only folder that matches R2)
//   --local-file <key>=<file>   a named path whose file lives elsewhere (for a picture that is not uploaded yet)
//   --out <file>          manifest to write (default help/media-manifest.json)
//
// R2 is only READ (wrangler r2 object get, which downloads to a temp file that is deleted). Nothing is ever uploaded,
// deleted or written to D1 by this script. Uploading stays with scripts/help-media-upload.mjs.
//
// Entry fields: size, sha256, source ("local" = the source folder or --local-file, "r2" = read from R2),
// in_r2 (true = the object was read in R2, false = R2 said the key does not exist: "not yet uploaded"; absent = R2 was not asked).
// Every failure says which call was made, what came back, and how many items (rule 15).
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdtempSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { namedMediaPaths, checkCoverage, verifyLocal, loadManifest, MANIFEST_PATH } from "./help-media-manifest-lib.mjs";

const REPO = new URL("../", import.meta.url).pathname;
const BUCKET = "apex-command-center";
const ACCOUNT = "b52dcd8983e33e42355f98649193e20c";
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i === -1 ? dflt : args[i + 1]; };
const allOpt = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
const SOURCE = opt("--source", join(homedir(), "apex-client-files/help-private"));
const R2MODE = opt("--r2", "missing");
const OUT = opt("--out", join(REPO, MANIFEST_PATH));
const CHECK = args.includes("--check");
const CONCURRENCY = Number(process.env.R2_CONCURRENCY) || 8; // WRANGLER_BIN=/path/to/wrangler skips the slow npx lookup

function die(msg) { console.error("ERROR " + msg); process.exit(1); }

const guides = JSON.parse(readFileSync(join(REPO, "help/guides.json"), "utf8"));
const named = namedMediaPaths(guides);

if (CHECK) {
  const m = loadManifest(REPO);
  const cov = checkCoverage(guides, m);
  const loc = m ? verifyLocal(m, REPO) : { errors: [], summary: "no manifest, nothing to compare" };
  console.log("guides.json names " + cov.named + " paths; manifest lists " + cov.listed + "; " + loc.summary + "; " + cov.notYetUploaded.length + " flagged not yet uploaded" + (cov.notYetUploaded.length ? " (" + cov.notYetUploaded.join(", ") + ")" : ""));
  const errs = cov.errors.concat(loc.errors);
  errs.forEach((e) => console.error("ERROR " + e));
  process.exit(errs.length ? 1 : 0);
}

if (!["none", "missing", "all"].includes(R2MODE)) { die("--r2 must be none, missing or all, got " + R2MODE); }
if (!existsSync(SOURCE)) { die("source folder " + SOURCE + " does not exist (expected a folder shaped like help-private/ with img/guides and video inside)"); }

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) { continue; }
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { walk(p, out); } else { out.push(p); }
  }
  return out;
}
const localByKey = {};
const extraKeys = new Set(); // paths listed with --local-file: R2 is always asked about them (they are the ones that may be not yet uploaded)
for (const f of walk(SOURCE, [])) { localByKey["help/" + f.slice(SOURCE.length + 1)] = f; }
for (const spec of allOpt("--local-file")) {
  const eq = (spec || "").indexOf("=");
  if (eq < 1 || !existsSync(spec.slice(eq + 1))) { die("--local-file needs key=existing-file, got " + spec); }
  localByKey[spec.slice(0, eq)] = spec.slice(eq + 1);
  extraKeys.add(spec.slice(0, eq));
}
console.log("source " + SOURCE + ": " + Object.keys(localByKey).length + " files; guides.json names " + named.length + " paths; R2 mode " + R2MODE);

function wrangler(cmdArgs) {
  return new Promise((resolve) => {
    execFile(process.env.WRANGLER_BIN || "npx", process.env.WRANGLER_BIN ? cmdArgs : ["wrangler", ...cmdArgs], { env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT }, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout) + String(stderr) });
    });
  });
}
async function pool(items, worker) {
  let i = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => { while (i < items.length) { await worker(items[i++]); } }));
}

const tmp = mkdtempSync(join(tmpdir(), "help-manifest-"));
// One read only R2 get. Returns {state:"found",size,sha256} | {state:"absent"} | {state:"error",detail}.
async function r2Get(key, n) {
  const file = join(tmp, "dl-" + n);
  let last = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = await wrangler(["r2", "object", "get", BUCKET + "/" + key, "--remote", "--file", file]);
    if (r.ok && existsSync(file)) {
      const buf = readFileSync(file); rmSync(file, { force: true });
      if (buf.length > 0) { return { state: "found", size: buf.length, sha256: createHash("sha256").update(buf).digest("hex") }; }
      last = "downloaded 0 bytes";
    } else if (/specified key does not exist|NoSuchKey|10007/i.test(r.out)) {
      return { state: "absent" };
    } else { last = r.out.trim().split("\n").slice(-3).join(" / "); }
  }
  return { state: "error", detail: last };
}

const files = {};
const problems = [];
const tally = { local: 0, r2: 0, in_r2_true: 0, in_r2_false: 0, local_differs_from_r2: [] };
let done = 0;
await pool(named, async (key) => {
  const n = ++done;
  const f = localByKey[key];
  let entry = null;
  if (f) {
    const buf = readFileSync(f);
    entry = { size: buf.length, sha256: createHash("sha256").update(buf).digest("hex"), source: "local" };
    tally.local++;
  }
  if (!entry || R2MODE === "all" || (extraKeys.has(key) && R2MODE !== "none")) {
    if (R2MODE === "none") { problems.push(key + ": no local file in " + SOURCE + " and --r2 none was given (expected a file, found none)"); return; }
    const r = await r2Get(key, n);
    if (r.state === "error") { problems.push(key + ": call `wrangler r2 object get " + BUCKET + "/" + key + " --remote` failed twice, answer: " + r.detail); return; }
    if (r.state === "absent") {
      if (!entry) { problems.push(key + ": not in " + SOURCE + " and R2 says the key does not exist (pass --local-file " + key + "=<file> to list a local copy as not yet uploaded)"); return; }
      entry.in_r2 = false;
      tally.in_r2_false++;
    } else if (!entry) {
      entry = { size: r.size, sha256: r.sha256, source: "r2", in_r2: true };
      tally.r2++; tally.in_r2_true++;
    } else {
      entry.in_r2 = true; tally.in_r2_true++;
      if (r.size !== entry.size || r.sha256 !== entry.sha256) { tally.local_differs_from_r2.push(key + " (local " + entry.size + " bytes, R2 " + r.size + " bytes)"); }
    }
  }
  files[key] = entry;
  if (n % 50 === 0) { console.log("  " + n + " of " + named.length + " paths handled"); }
});
rmSync(tmp, { recursive: true, force: true });

if (tally.local_differs_from_r2.length) {
  problems.push(tally.local_differs_from_r2.length + " local file(s) differ from R2 (expected the source folder to equal R2), first: " + tally.local_differs_from_r2.slice(0, 5).join(" | "));
}
if (problems.length) {
  console.error("NOT WRITTEN: " + problems.length + " problem(s) out of " + named.length + " named paths (" + Object.keys(files).length + " handled fine):");
  problems.slice(0, 40).forEach((p) => console.error("  " + p));
  process.exit(1);
}

const sorted = {};
Object.keys(files).sort().forEach((k) => { sorted[k] = files[k]; });
const notUp = Object.keys(sorted).filter((k) => sorted[k].in_r2 === false);
const manifest = {
  version: 1,
  note: "Names, byte sizes and sha256 hashes of every picture, poster and video that help/guides.json names. The files are private (R2, key prefix help/) and are never committed. Built by scripts/build-help-media-manifest.mjs. in_r2 false means the file exists on Nicole's Mac but is not uploaded to R2 yet (node scripts/help-media-upload.mjs, needs her yes); in_r2 absent means R2 was not asked for that path.",
  counts: { paths: named.length, source_local: Object.values(sorted).filter((e) => e.source === "local").length, source_r2: Object.values(sorted).filter((e) => e.source === "r2").length, not_yet_uploaded: notUp.length },
  files: sorted
};
writeFileSync(OUT, JSON.stringify(manifest, null, 1) + "\n");
console.log("WROTE " + OUT + ": " + named.length + " paths (" + manifest.counts.source_local + " from local files, " + manifest.counts.source_r2 + " read from R2), " + notUp.length + " flagged not yet uploaded" + (notUp.length ? ": " + notUp.join(", ") : ""));
const cov = checkCoverage(guides, manifest);
if (cov.errors.length) { cov.errors.forEach((e) => console.error("ERROR " + e)); process.exit(1); }
