// Prints only the ALTER lines of migrations/social_meta_layer.sql whose column is
// missing from social_connection, so the migration can be applied again safely.
// It never connects to any database. Give it the output of
//   PRAGMA table_info(social_connection)
// saved as JSON (a list of rows, or {results:[...]}, or wrangler's [{results:[...]}]).
//
//   node scripts/social-meta-columns-check.mjs table-info.json
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MIGRATION = new URL("../migrations/social_meta_layer.sql", import.meta.url);

// rows: PRAGMA table_info rows ({name}). migrationText: the migration file text.
export function missingAlterLines(rows, migrationText) {
  const have = new Set((rows || []).map((r) => String(r && r.name)));
  return String(migrationText).split("\n").filter((l) => /^ALTER TABLE social_connection ADD COLUMN \w+/.test(l))
    .filter((l) => !have.has(l.match(/ADD COLUMN (\w+)/)[1]));
}

export function rowsFrom(json) {
  if (Array.isArray(json) && json[0] && Array.isArray(json[0].results)) { return json[0].results; }
  if (Array.isArray(json)) { return json; }
  return (json && json.results) || [];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (!process.argv[2]) { console.error("usage: node scripts/social-meta-columns-check.mjs table-info.json"); process.exit(2); }
  const lines = missingAlterLines(rowsFrom(JSON.parse(readFileSync(process.argv[2], "utf8"))), readFileSync(MIGRATION, "utf8"));
  if (lines.length) { console.log(lines.join("\n")); }
}
