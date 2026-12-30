// Prints only the ALTER lines of migrations/social_post_file_names_and_cover.sql whose column is missing, so the migration
// can be applied again safely. It never connects to any database. Give it the PRAGMA table_info output (JSON) of
// social_media and then sched_item:
//   node scripts/social-post-columns-check.mjs social_media.json sched_item.json
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MIGRATION = new URL("../migrations/social_post_file_names_and_cover.sql", import.meta.url);

export function rowsFrom(json) {
  if (Array.isArray(json) && json[0] && Array.isArray(json[0].results)) { return json[0].results; }
  if (Array.isArray(json)) { return json; }
  return (json && json.results) || [];
}
// tables: { social_media: rows, sched_item: rows }
export function missingAlterLines(tables, migrationText) {
  return String(migrationText).split("\n").filter((l) => /^ALTER TABLE \w+ ADD COLUMN \w+/.test(l)).filter((l) => {
    const m = l.match(/^ALTER TABLE (\w+) ADD COLUMN (\w+)/);
    return !new Set(((tables || {})[m[1]] || []).map((r) => String(r && r.name))).has(m[2]);
  });
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.length < 4) { console.error("usage: node scripts/social-post-columns-check.mjs social_media.json sched_item.json"); process.exit(2); }
  const t = { social_media: rowsFrom(JSON.parse(readFileSync(process.argv[2], "utf8"))), sched_item: rowsFrom(JSON.parse(readFileSync(process.argv[3], "utf8"))) };
  const lines = missingAlterLines(t, readFileSync(MIGRATION, "utf8"));
  if (lines.length) { console.log(lines.join("\n")); }
}
