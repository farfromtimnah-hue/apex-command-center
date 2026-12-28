// TEMPORARY public save route of the package choice page: the REAL handler cut
// from worker/index.js on an in-memory SQLite. No network. Delete with the page.
//
//   node scripts/test-package-picks.mjs
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { fnSrc, varSrc } from "./fixtures/d1-shim.mjs";

let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) fail++; };
const KEY = "0123456789abcdef0123456789abcdef";
const vars = ["PACKAGE_PICKS_PAGE", "PACKAGE_PICKS_MAX_BODY", "PACKAGE_PICKS_MAX_PHONES", "PACKAGE_PICKS_PER_HOUR"].map((n) => varSrc(n)).join("\n");
const handler = new Function("jsonOk", "jsonErr",
  vars + "\nvar PACKAGE_PICKS_KEY_SHA256 = '" + createHash("sha256").update(KEY).digest("hex") + "';\n" + fnSrc("handlePostPackagePicks") + "\nreturn handlePostPackagePicks;")(
  (d) => ({ status: 200, d }), (e, s) => ({ status: s || 400, e }));

const db = new DatabaseSync(":memory:");
db.exec(readFileSync(new URL("../migrations/2026-12-28_package_picks.sql", import.meta.url), "utf8"));
let touched = 0;
const env = { DB: { prepare(sql) { touched++; const st = db.prepare(sql); let a = []; return {
  bind(...x) { a = x; return this; },
  async run() { return { meta: { changes: Number(st.run(...a).changes) } }; },
  async first() { return st.get(...a) || null; } }; } } };
const send = (body, raw) => { const text = raw !== undefined ? raw : JSON.stringify(body);
  return handler({ headers: { get: () => String(text.length) }, text: async () => text }, env); };
const base = (o) => Object.assign({ key: KEY, device: "a".repeat(16), seq: 1, picks: { "1": 1, "114": 3 } }, o);
const row = (d) => db.prepare("SELECT * FROM package_picks WHERE device = ?").get(d || "a".repeat(16));

ok((await send(base({ key: "f".repeat(32) }))).status === 404, "wrong key is 404");
ok((await send(base({ key: undefined }))).status === 404, "no key is 404");
ok((await send(null, "not json")).status === 404, "not JSON is 404");
ok((await send(null, "x".repeat(5000))).status === 413, "too large is 413");
for (const [m, o] of [["item 0", { picks: { "0": 1 } }], ["item 115", { picks: { "115": 1 } }], ["package 4", { picks: { "1": 4 } }],
  ["package as text", { picks: { "1": "1" } }], ["free text key", { picks: { "joao@x.com": 1 } }], ["__proto__", { picks: JSON.parse('{"__proto__":1}') }],
  ["picks array", { picks: [1] }], ["bad device", { device: "abc" }], ["bad seq", { seq: -1 }]]) {
  ok((await send(base(o))).status === 400, m + " is refused");
}
ok(touched === 0, "nothing above touched the database");
ok((await send(base({}))).status === 200 && row().picks === '{"1":1,"114":3}', "a good save is stored");
ok((await send(base({ seq: 2, picks: { "2": 2 } }))).status === 200 && row().picks === '{"2":2}', "a newer save replaces it");
ok((await send(base({ seq: 1, picks: { "9": 1 } }))).status === 200 && row().picks === '{"2":2}', "a late older save changes nothing");
ok((await send(base({ seq: 3, extra: "name" }))).status === 200 && !JSON.stringify(row()).includes("name"), "extra fields are not stored");
for (let i = 1; i < 8; i++) { await send(base({ device: i.toString(16).padStart(16, "0") })); }
ok((await send(base({ device: "b".repeat(16) }))).status === 429, "the 9th phone is refused");
ok((await send(base({ seq: 4 }))).status === 200 && row().seq === 4, "a known phone still saves at the cap");
db.exec("UPDATE package_picks SET writes = 300");
ok((await send(base({ seq: 5 }))).status === 429 && row().seq === 4, "over 300 in an hour is refused");
db.exec("UPDATE package_picks SET window_hour = '2000-01-01T00'");
ok((await send(base({ seq: 5 }))).status === 200 && row().writes === 1, "the next hour starts again");
process.exit(fail ? 1 : 0);
