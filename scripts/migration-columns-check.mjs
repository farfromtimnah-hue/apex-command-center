// Prints only the "ALTER TABLE <table> ADD COLUMN <name>" lines of a migration whose column is missing, so the migration can be
// applied again safely. It never connects to any database. Give it PRAGMA table_info output saved as JSON per table
// (a list of rows, or {results:[...]}, or wrangler's [{results:[...]}]).
//
//   node scripts/migration-columns-check.mjs migrations/meta_connected_email.sql social_connection=a.json gm_meta_connections=b.json
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function rowsFrom(json) {
  if (Array.isArray(json) && json[0] && Array.isArray(json[0].results)) { return json[0].results; }
  if (Array.isArray(json)) { return json; }
  return (json && json.results) || [];
}

// tables: { tableName: [rows with .name] }. A table that is not given counts as "no columns known": every line for it is printed.
export function missingAlterLines(tables, migrationText) {
  return String(migrationText).split("\n").filter((l) => /^ALTER TABLE \w+ ADD COLUMN \w+/.test(l)).filter((l) => {
    const m = l.match(/^ALTER TABLE (\w+) ADD COLUMN (\w+)/);
    const have = new Set(((tables || {})[m[1]] || []).map((r) => String(r && r.name)));
    return !have.has(m[2]);
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [file, ...pairs] = process.argv.slice(2);
  if (!file) { console.error("usage: node scripts/migration-columns-check.mjs migration.sql table=info.json ..."); process.exit(2); }
  const tables = {};
  for (const p of pairs) { const i = p.indexOf("="); tables[p.slice(0, i)] = rowsFrom(JSON.parse(readFileSync(p.slice(i + 1), "utf8"))); }
  const lines = missingAlterLines(tables, readFileSync(file, "utf8"));
  if (lines.length) { console.log(lines.join("\n")); }
}
