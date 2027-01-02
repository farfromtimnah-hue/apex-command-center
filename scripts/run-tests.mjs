// Runs every scripts/test-*.mjs and fails if one that should pass does not.
//
//   node scripts/run-tests.mjs            run all
//   node scripts/run-tests.mjs calendar   only files whose name contains "calendar"
//
// Why this exists: package.json's "test" was a stub, so the test files only
// ran when somebody remembered. The 2026-11-01 clock change bug (a calendar
// showing November 1 twice) shipped because nothing ran a date test on that
// day. GitHub runs this on every push (.github/workflows/tests.yml).
//
// Lists live in scripts/tests-skip.json:
//   known_failing  tests that fail today for a known, logged reason. They still
//                  run and are printed, but do not fail the run. Fix one, then
//                  delete it from the list (the runner tells you when it passes).
//   needs_outside  tests that need a live service, a secret or a database.
//                  They are not run here.
import { readdirSync, readFileSync, existsSync, cpSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";

const dir = new URL("./", import.meta.url);
const cfg = JSON.parse(readFileSync(new URL("tests-skip.json", dir), "utf8"));
const only = process.argv[2] || "";
const names = readdirSync(dir).filter(f => /^test-.*\.mjs$/.test(f) && f.includes(only)).sort();
// The slowest tests need about 20 s of CPU on a quiet machine (test-reminder-texts, test-abc-branches); with six running at once
// or the Mac busy they took 60 s and the old 60 s limit killed them (2026-12-30: "20 of 22 failures were 60 second timeouts").
// 180 s still catches a test that hangs. TEST_TIMEOUT_MS and TEST_PARALLEL change both for one run.
const TIMEOUT_MS = Number(process.env.TEST_TIMEOUT_MS) || 180000;
const PARALLEL = Number(process.env.TEST_PARALLEL) || 6;

// Tests compare the iPhone copies (www/ and ios/App/App/public/) with the root files. Both are generated and gitignored, so
// a fresh checkout (GitHub, a new worktree) has neither and those tests died with "ENOENT ... www/...". Make them the way
// `npm run sync` does, only for files that are missing: a copy that exists is never overwritten, so a copy that has drifted still fails its test.
const rootDir = new URL("../", import.meta.url).pathname;
if (!existsSync(rootDir + "www")) {
  const b = spawnSync("sh", [rootDir + "scripts/build-webdir.sh"], { stdio: "inherit" });
  if (b.status !== 0) { console.log("Could not make www/ (scripts/build-webdir.sh exited " + b.status + "): tests that read the iPhone copies will fail."); }
}
if (existsSync(rootDir + "www") && existsSync(rootDir + "ios/App/App")) {
  cpSync(rootDir + "www", rootDir + "ios/App/App/public", { recursive: true, force: false, errorOnExist: false });
}

function run(name) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [new URL(name, dir).pathname], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", d => { out += d; });
    p.stderr.on("data", d => { out += d; });
    const t = setTimeout(() => { p.kill("SIGKILL"); out += "\nTIMEOUT after " + TIMEOUT_MS / 1000 + " s"; }, TIMEOUT_MS);
    p.on("close", code => { clearTimeout(t); resolve({ name, code, out }); });
  });
}

const todo = names.filter(n => !cfg.needs_outside.includes(n));
const skipped = names.length - todo.length;
const results = [];
let i = 0;
await Promise.all(Array.from({ length: PARALLEL }, async () => {
  while (i < todo.length) { const n = todo[i++]; results.push(await run(n)); }
}));

let bad = 0;
for (const r of results.sort((a, b) => a.name.localeCompare(b.name))) {
  const known = cfg.known_failing.includes(r.name);
  if (r.code === 0 && known) { console.log("NOW PASSES (remove from known_failing): " + r.name); }
  else if (r.code !== 0 && known) { console.log("known failing: " + r.name); }
  else if (r.code !== 0) { bad++; const lines = r.out.split("\n");
    const failing = lines.filter(l => /FAIL|Error|TIMEOUT/.test(l)).slice(0, 15);
    console.log("\nFAIL: " + r.name + "\n" + (failing.length ? failing.join("\n") + "\n--- last lines ---\n" : "") + lines.slice(-8).join("\n")); }
}
console.log("\n" + results.filter(r => r.code === 0).length + " passed, " + bad + " failed, " +
  results.filter(r => r.code !== 0 && cfg.known_failing.includes(r.name)).length + " known failing, " + skipped + " need outside services (not run)");
process.exit(bad ? 1 : 0);
