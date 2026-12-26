// One-time backfill of gm_leads.phone_key and gm_leads.email_key for leads that existed before the
// lead card redesign (migrations/lead_card_redesign.sql). New leads get their keys when they are saved.
//
//   node scripts/backfill-lead-keys.mjs --dry-run            reads the live database (read only), prints the counts and ten MASKED samples
//   node scripts/backfill-lead-keys.mjs --write              reads, then writes ONCE (batches of 200 rows per file)
//   node scripts/backfill-lead-keys.mjs --sqlite file.db ... the same against a throwaway SQLite file (never the live database)
//
// The keys come from the Worker's own gmPhoneKey and gmEmailKey (cut out of worker/index.js as source text),
// so the backfill and the app can never disagree. It only fills keys that are empty. It never prints a full phone
// number or a full email. Every wrangler command carries CLOUDFLARE_ACCOUNT_ID.
import { spawnSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fnSrc } from "./fixtures/d1-shim.mjs";

const normalizer = new Function(fnSrc("gmLeadEmailOk") + "\n" + fnSrc("gmPhoneKey") + "\n" + fnSrc("gmEmailKey") + "\nreturn { gmPhoneKey, gmEmailKey };")();

export const selectSql = "SELECT id, client_id, telefone, email, phone_key, email_key FROM gm_leads " +
  "WHERE (telefone IS NOT NULL AND telefone <> '' AND phone_key IS NULL) OR (email IS NOT NULL AND email <> '' AND email_key IS NULL)";

// Pure: which rows get which keys. A key that is already there is left alone.
export function planBackfill(rows) {
  const updates = [];
  let phones = 0, emails = 0;
  for (const r of rows) {
    const phone = r.phone_key ? null : normalizer.gmPhoneKey(r.telefone);
    const email = r.email_key ? null : normalizer.gmEmailKey(r.email);
    if (!phone && !email) { continue; }
    if (phone) { phones++; }
    if (email) { emails++; }
    updates.push({ id: r.id, client_id: r.client_id, phone_key: phone, email_key: email });
  }
  return { scanned: rows.length, updates, phones, emails };
}

const maskPhone = (p) => (p ? "***" + String(p).slice(-1) : "-");
const maskEmail = (e) => (e ? e[0] + "***@***" : "-");
// Ten samples, masked: the length of the number and the last digit only; the first letter of an email and nothing else.
export function maskedSamples(updates, rows, n) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return updates.slice(0, n).map((u) => {
    const r = byId.get(u.id) || {};
    return "lead " + String(u.id).slice(0, 4) + "...: phone " + (u.phone_key ? "(" + String(r.telefone || "").replace(/\D/g, "").length + " digits) " + maskPhone(u.phone_key) : "-") + ", email " + maskEmail(u.email_key);
  });
}

const q = (v) => "'" + String(v).replace(/'/g, "''") + "'";
// One UPDATE per row, only filling empty keys, scoped by id and client.
export function buildSql(updates) {
  return updates.map((u) => {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(String(u.id)) || !/^[A-Za-z0-9-]{1,64}$/.test(String(u.client_id))) { throw new Error("unexpected id"); }
    if (u.phone_key !== null && !/^\d{7,10}$/.test(String(u.phone_key))) { throw new Error("unexpected phone key"); }
    if (u.email_key !== null && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(u.email_key))) { throw new Error("unexpected email key"); }
    const sets = [];
    if (u.phone_key) { sets.push("phone_key = COALESCE(phone_key, " + q(u.phone_key) + ")"); }
    if (u.email_key) { sets.push("email_key = COALESCE(email_key, " + q(u.email_key) + ")"); }
    return "UPDATE gm_leads SET " + sets.join(", ") + " WHERE id = " + q(u.id) + " AND client_id = " + q(u.client_id) + ";";
  }).join("\n") + "\n";
}

export function batches(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) { out.push(list.slice(i, i + size)); }
  return out;
}

const WRANGLER_ENV = Object.assign({}, process.env, { CLOUDFLARE_ACCOUNT_ID: "b52dcd8983e33e42355f98649193e20c" });
function wrangler(args) {
  const r = spawnSync("npx", ["wrangler", "d1", "execute", "apex-command-center", "--remote"].concat(args), { env: WRANGLER_ENV, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) { throw new Error("wrangler failed: " + String(r.stderr || "").slice(0, 300)); }
  return r.stdout;
}

async function main() {
  const argv = process.argv.slice(2);
  const write = argv.includes("--write");
  const sqliteAt = argv.includes("--sqlite") ? argv[argv.indexOf("--sqlite") + 1] : null;
  let rows;
  let local = null;
  if (sqliteAt) { local = new DatabaseSync(sqliteAt); rows = local.prepare(selectSql).all(); }
  else {
    const out = JSON.parse(wrangler(["--json", "--command", selectSql]));
    rows = (out[0] && out[0].results) || [];
  }
  const plan = planBackfill(rows);
  console.log("leads that need a key: " + rows.length + " read; " + plan.updates.length + " will be updated (" + plan.phones + " phone keys, " + plan.emails + " email keys)");
  maskedSamples(plan.updates, rows, 10).forEach((s) => console.log("  " + s));
  if (!write) { console.log("dry run: nothing written. Run with --write to write once."); return; }
  const parts = batches(plan.updates, 200);
  // The statements hold phone digits: they go to a private temp folder that is removed at the end, never into the repository.
  const dir = local ? null : mkdtempSync(join(tmpdir(), "lead-keys-"));
  try {
    parts.forEach((part, i) => {
      const sql = buildSql(part);
      if (local) { local.exec(sql); return; }
      const file = join(dir, "keys-" + (i + 1) + ".sql");
      writeFileSync(file, sql);
      wrangler(["--file=" + file]);
      console.log("batch " + (i + 1) + " of " + parts.length + ": " + part.length + " rows written");
    });
  } finally { if (dir) { rmSync(dir, { recursive: true, force: true }); } }
  console.log("done: " + plan.updates.length + " rows");
}

if (process.argv[1] && import.meta.url === new URL("file://" + process.argv[1]).href) { main().catch((e) => { console.error(String(e && e.message).slice(0, 300)); process.exit(1); }); }
