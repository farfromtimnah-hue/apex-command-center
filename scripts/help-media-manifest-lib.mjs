// Learn (Aprenda) media manifest: shared checks used by scripts/build-help-media-manifest.mjs,
// scripts/test-help-system.mjs, scripts/test-help-private.mjs and scripts/test-help-media-manifest.mjs.
//
// Why it exists: the guide pictures, posters and videos are PRIVATE (they live in R2, and help-private/ is gitignored),
// so a fresh checkout has none of them and a test that looks at the local disk fails there. help/media-manifest.json
// is committed and holds only names, byte sizes and sha256 hashes (never the pictures). The tests compare
// help/guides.json with it, and also check the local files against it when a help-private/ folder exists.
//
// Every failure message says which file, what was expected, what was found, and the counts (rule 15).
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";

export const MANIFEST_PATH = "help/media-manifest.json";
const MEDIA = /help\/(img|video)\/.+\.(jpg|jpeg|png|webp|mp4)$/i;

// Every picture, poster and video path that help/guides.json names, as "help/..." keys. Video src and poster are
// https://<host>/help/video/... links: only the path counts, exactly as the Worker reads them.
export function namedMediaPaths(guides) {
  const out = new Set();
  (function walk(v) {
    if (typeof v === "string") {
      let s = v;
      const m = /^https?:\/\/[^/]+\/(.*)$/.exec(s);
      if (m) { s = m[1]; }
      if (MEDIA.test(s) && s.startsWith("help/")) { out.add(s); }
    } else if (Array.isArray(v)) {
      v.forEach(walk);
    } else if (v && typeof v === "object") {
      Object.keys(v).forEach((k) => walk(v[k]));
    }
  })(guides);
  return [...out].sort();
}

export function sha256OfFile(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

const short = (list, n = 5) => list.slice(0, n).join(" | ") + (list.length > n ? " | ... (" + (list.length - n) + " more)" : "");

// Guides versus manifest. Fails when a named file is missing from the manifest (expected: every named file listed),
// when the manifest lists a file no guide names any more (stale), or when an entry is malformed.
export function checkCoverage(guides, manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== "object" || manifest.version !== 1 || !manifest.files || typeof manifest.files !== "object") {
    return { errors: [MANIFEST_PATH + " is not a version 1 manifest with a files object (found " + (manifest && typeof manifest === "object" ? "keys " + Object.keys(manifest).join(",") : String(manifest)) + "). Fix: node scripts/build-help-media-manifest.mjs"], named: namedMediaPaths(guides).length, listed: 0, missing: [], orphans: [], notYetUploaded: [] };
  }
  const named = namedMediaPaths(guides);
  const keys = Object.keys(manifest.files);
  const missing = named.filter((p) => !Object.prototype.hasOwnProperty.call(manifest.files, p));
  const namedSet = new Set(named);
  const orphans = keys.filter((k) => !namedSet.has(k));
  const bad = [];
  for (const k of keys) {
    const e = manifest.files[k];
    if (!e || !Number.isInteger(e.size) || e.size <= 0 || typeof e.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(e.sha256)) { bad.push(k); }
  }
  if (missing.length) {
    errors.push("guides.json names " + named.length + " picture, poster and video paths; " + missing.length + " are not in " + MANIFEST_PATH + " (which lists " + keys.length + "). Expected every named path to be listed, found " + missing.length + " missing, first: " + short(missing) + ". Fix: node scripts/build-help-media-manifest.mjs, then commit the manifest.");
  }
  if (orphans.length) {
    errors.push(MANIFEST_PATH + " is stale: it lists " + orphans.length + " path(s) that guides.json no longer names (manifest " + keys.length + " entries, guides.json " + named.length + " paths), first: " + short(orphans) + ". Fix: node scripts/build-help-media-manifest.mjs, then commit the manifest.");
  }
  if (bad.length) {
    errors.push(MANIFEST_PATH + " has " + bad.length + " malformed entr" + (bad.length === 1 ? "y" : "ies") + " (expected an integer size above 0 and a 64 character sha256), first: " + short(bad));
  }
  const notYetUploaded = keys.filter((k) => manifest.files[k] && manifest.files[k].in_r2 === false);
  return { errors, named: named.length, listed: keys.length, missing, orphans, notYetUploaded };
}

// When help-private/ (or old pictures still in help/) exists in this checkout, each local file that the manifest
// lists must match it: same size, same sha256. A file that is simply absent here is not an error (other Macs and CI
// have none). rootDir is the repository root (a path ending in a slash or not).
export function verifyLocal(manifest, rootDir) {
  const root = rootDir.endsWith("/") ? rootDir : rootDir + "/";
  const errors = [];
  let checked = 0, absent = 0;
  const hasFolder = existsSync(root + "help-private");
  for (const key of Object.keys((manifest && manifest.files) || {})) {
    const entry = manifest.files[key];
    if (!entry || !Number.isInteger(entry.size) || typeof entry.sha256 !== "string") { continue; } // checkCoverage reports malformed entries
    const candidates = [root + key.replace(/^help\//, "help-private/"), root + key];
    const file = candidates.find((f) => existsSync(f));
    if (!file) { absent++; continue; }
    checked++;
    const size = statSync(file).size;
    if (size !== entry.size) {
      errors.push(key + ": expected " + entry.size + " bytes (manifest), found " + size + " bytes in " + file.slice(root.length));
      continue;
    }
    const sha = sha256OfFile(file);
    if (sha !== entry.sha256) {
      errors.push(key + ": same size (" + size + " bytes) but expected sha256 " + entry.sha256.slice(0, 12) + "..., found " + sha.slice(0, 12) + "... in " + file.slice(root.length));
    }
  }
  const summary = "checked " + checked + " local file(s) against the manifest, " + absent + " manifest path(s) have no local copy here, " + errors.length + " differ";
  return { errors: errors.length ? [summary + ". First: " + short(errors, 3)] : [], allErrors: errors, checked, absent, hasFolder, summary };
}

export function loadManifest(rootDir) {
  const file = (rootDir.endsWith("/") ? rootDir : rootDir + "/") + MANIFEST_PATH;
  if (!existsSync(file)) { return null; }
  try { return JSON.parse(readFileSync(file, "utf8")); } catch (e) { throw new Error(MANIFEST_PATH + " is not valid JSON (expected the file built by scripts/build-help-media-manifest.mjs): " + e.message); }
}
