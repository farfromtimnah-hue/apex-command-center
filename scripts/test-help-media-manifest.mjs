// The Learn (Aprenda) media manifest checks must FAIL when they should, not only pass.
// Runs scripts/help-media-manifest-lib.mjs on small made up guides, manifests and local folders (no network, no R2),
// then on the real help/guides.json and help/media-manifest.json.
//   node scripts/test-help-media-manifest.mjs
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { namedMediaPaths, checkCoverage, verifyLocal, loadManifest } from "./help-media-manifest-lib.mjs";

let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
const sha = (b) => createHash("sha256").update(b).digest("hex");

const A = Buffer.from("picture-a-bytes");
const B = Buffer.from("picture-b-bytes!");
const P = Buffer.from("poster-bytes");
const guides = { version: 1, guides: [{ id: "g1", sections: [{ id: "s", steps: [
  { n: 1, image: { pt: "help/img/guides/g1/a-01.pt.jpg", en: "help/img/guides/g1/a-01.en.jpg" } }] }],
  video: { pt: { src: "https://apex.resonateai.online/help/video/g1-pt.mp4", poster: "https://apex.resonateai.online/help/video/g1-pt.jpg" }, en: null } }] };
const entry = (b, extra) => ({ size: b.length, sha256: sha(b), source: "local", ...(extra || {}) });
const goodManifest = () => ({ version: 1, files: {
  "help/img/guides/g1/a-01.pt.jpg": entry(A), "help/img/guides/g1/a-01.en.jpg": entry(B),
  "help/video/g1-pt.mp4": entry(Buffer.from("video-bytes")), "help/video/g1-pt.jpg": entry(P) } });

// ---- names read from guides.json
const names = namedMediaPaths(guides);
ok(names.length === 4 && names.includes("help/video/g1-pt.mp4") && names.includes("help/video/g1-pt.jpg"), "names: 2 pictures, the video and its poster are found (got " + names.length + "), video links reduced to their path");

// ---- coverage
ok(checkCoverage(guides, goodManifest()).errors.length === 0, "coverage: a complete manifest passes");
{
  const m = goodManifest(); delete m.files["help/img/guides/g1/a-01.en.jpg"];
  const r = checkCoverage(guides, m);
  ok(r.errors.length === 1 && r.missing.length === 1 && /a-01\.en\.jpg/.test(r.errors[0]) && /names 4/.test(r.errors[0]) && /1 are not in/.test(r.errors[0]), "NEGATIVE coverage: a named picture missing from the manifest FAILS, and the message names the file and the counts :: " + r.errors[0]);
}
{
  const m = goodManifest(); m.files["help/img/guides/g1/old-99.pt.jpg"] = entry(A);
  const r = checkCoverage(guides, m);
  ok(r.errors.length === 1 && r.orphans.length === 1 && /stale/.test(r.errors[0]) && /old-99/.test(r.errors[0]), "NEGATIVE coverage: a stale manifest (lists a file no guide names) FAILS :: " + r.errors[0]);
}
{
  const g2 = JSON.parse(JSON.stringify(guides)); g2.guides[0].sections[0].steps.push({ n: 2, image: { pt: "help/img/guides/g1/new-02.pt.jpg", en: "help/img/guides/g1/new-02.en.jpg" } });
  const r = checkCoverage(g2, goodManifest());
  ok(r.errors.length === 1 && r.missing.length === 2, "NEGATIVE coverage: guides.json gaining two pictures while the manifest is not rebuilt FAILS (2 missing)");
}
{
  const m = goodManifest(); m.files["help/video/g1-pt.jpg"].sha256 = "xyz";
  ok(checkCoverage(guides, m).errors.some((e) => /malformed/.test(e)), "NEGATIVE coverage: a malformed entry FAILS");
  ok(checkCoverage(guides, null).errors.length === 1 && /not a version 1 manifest/.test(checkCoverage(guides, null).errors[0]), "NEGATIVE coverage: no manifest file FAILS with a message");
  const m2 = goodManifest(); m2.files["help/video/g1-pt.jpg"].in_r2 = false;
  const r2 = checkCoverage(guides, m2);
  ok(r2.errors.length === 0 && r2.notYetUploaded.length === 1, "coverage: a file flagged in_r2 false (not yet uploaded) is listed, not an error");
}

// ---- local files against the manifest
const dir = mkdtempSync(join(tmpdir(), "manifest-test-"));
try {
  mkdirSync(join(dir, "help-private/img/guides/g1"), { recursive: true });
  writeFileSync(join(dir, "help-private/img/guides/g1/a-01.pt.jpg"), A);
  writeFileSync(join(dir, "help-private/img/guides/g1/a-01.en.jpg"), B);
  const m = goodManifest();
  const good = verifyLocal(m, dir);
  ok(good.errors.length === 0 && good.checked === 2 && good.absent === 2, "local: matching files pass (2 checked, 2 with no local copy are not an error)");
  writeFileSync(join(dir, "help-private/img/guides/g1/a-01.pt.jpg"), Buffer.from("a much longer stale copy of the picture"));
  const sz = verifyLocal(m, dir);
  ok(sz.errors.length === 1 && /a-01\.pt\.jpg: expected 15 bytes/.test(sz.allErrors[0]) && /found 39 bytes/.test(sz.allErrors[0]), "NEGATIVE local: a local file of the wrong size FAILS, with expected and found :: " + sz.allErrors[0]);
  writeFileSync(join(dir, "help-private/img/guides/g1/a-01.pt.jpg"), Buffer.from("picture-a-BYTES"));
  const hs = verifyLocal(m, dir);
  ok(hs.errors.length === 1 && /same size/.test(hs.allErrors[0]) && /sha256/.test(hs.allErrors[0]), "NEGATIVE local: same size but other bytes FAILS on the hash :: " + hs.allErrors[0]);
  rmSync(join(dir, "help-private"), { recursive: true });
  const none = verifyLocal(m, dir);
  ok(none.errors.length === 0 && none.checked === 0 && none.hasFolder === false, "local: no help-private folder (fresh checkout) is not an error and checks 0 files");
} finally { rmSync(dir, { recursive: true, force: true }); }

// ---- the real files
const root = new URL("../", import.meta.url).pathname;
const REAL = JSON.parse(readFileSync(root + "help/guides.json", "utf8"));
const MANIFEST = loadManifest(root);
const real = checkCoverage(REAL, MANIFEST);
ok(real.errors.length === 0 && real.named > 4000, "real: help/guides.json names " + real.named + " paths and help/media-manifest.json lists exactly those" + (real.errors.length ? " :: " + real.errors.join(" || ") : ""));
console.log("INFO  real manifest: " + real.listed + " entries, " + real.notYetUploaded.length + " flagged not yet uploaded" + (real.notYetUploaded.length ? " (" + real.notYetUploaded.join(", ") + ")" : ""));
console.log(pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
