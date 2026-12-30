// US formats guard: dates month first, times 12 hour with AM/PM, amounts $8,382.00,
// in Portuguese AND English, in every layer (pages, Worker, templates, guides).
//
// This guard exists because Nicole's rule P6 kept leaking: she has "had to fix
// this site multiple times to make the dates correct" (2026-10-04), and day
// first dates, pt-BR formatting and 24 hour times crept back in each time the
// system grew. P6 in full: "US formats in every layer. Dates MM/DD/YYYY, times
// 12-hour with AM/PM, amounts $8,382.00, in both Portuguese and English. A
// Portuguese source document is not a format. Format a date in ONE place (the
// shared helper)."  The shared helpers: datetime.js (browser: usDateLabel,
// usMonthYear, usMoney, usNumber, formatDate, formatTime) and worker/index.js
// (usDateMonthFirst, fmtCentsUs, apptRemFmt12).
//
//   node scripts/test-us-formats-guard.mjs
//
// It FAILS, with file, line and the rule, on:
//   R1  a non en-US locale given to a date, time or number formatter
//       (toLocale*String, Intl.DateTimeFormat / NumberFormat / ...), or a
//       formatter called with no locale at all (that uses the phone's locale)
//   R2  a 24 hour clock: hour12: false, hourCycle, h23/h24, or "23h00" text
//   R3  a day before month hand built date: d/m numbers, "27 Dezembro",
//       " de " between a day and a month name, reverse().join("/")
//   R4  Portuguese "29 de dezembro" or "dezembro de 2026" date text
//   R5  "R$" in app copy
//   R6  a decimal comma written by hand (replace(".", ","))
// A non en-US locale that is NOT shown to a person (speech recognition, a
// payment page language, an ISO YYYY-MM-DD key) goes in
// scripts/us-formats-allowlist.json with the file, a pattern and the reason.
// An entry that no longer matches anything fails too, so the list cannot rot.
// Never make this pass by weakening it: fix the code, or write the reason.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) fail++; };
const rootDir = new URL("../", import.meta.url).pathname;
// A different tree can be scanned (the test proves itself red on a scratch copy).
const ROOT = process.env.US_FORMATS_ROOT || rootDir;

// ---- which files are scanned -------------------------------------------------
function listFiles() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(join(ROOT, dir))) {
      const rel = dir ? dir + "/" + name : name;
      const st = statSync(join(ROOT, rel));
      if (st.isDirectory()) {
        if (["join", "help", "templates", "worker", "p"].includes(rel.split("/")[0])) walk(rel);
      } else if (/\.(html|js|mjs)$/.test(name) && !/\.min\.js$/.test(name)) {
        out.push(rel);
      }
    }
  };
  walk("");
  out.push("help/guides.json");
  return out.filter((f) => !f.startsWith("worker/") || !/\.(test|spec)\./.test(f));
}

// ---- the rules -----------------------------------------------------------------
const MONTHS_PT = "janeiro|fevereiro|mar[cç]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro";
const MONTHS_ARRAY = "(?:months?|MONTHS?|MESES|monthNames|monthsPt|monthsEn|namesPt|namesEn|MONTH_NAMES)\\w*";
const FORMATTER_CALL = "(?:toLocale(?:Date|Time)?String|Intl\\s*\\.\\s*(?:DateTimeFormat|NumberFormat|RelativeTimeFormat|ListFormat|PluralRules))";

// Lines (not whole-file) rules. Each has a name, the rule text, and a test on one line.
const LINE_RULES = [
  { id: "R1", text: "a non en-US locale given to a date, time or number formatter: US format only (rule P6)",
    test: (l) => /["'`](?!en-US["'`])[a-z]{2}-[A-Z]{2}["'`]/.test(stripLangAttrs(l)) },
  { id: "R2", text: "24 hour clock: use 12 hour with AM/PM (rule P6)",
    test: (l) => /hour12\s*:\s*false|hourCycle|\bh23\b|\bh24\b/.test(l) ||
      (!/<path|viewBox|\bd="M|<symbol|data:image/.test(l) &&
        (/(?<![\w.\-])([01]?\d|2[0-3])h[0-5]\d(?![\w.\-])/.test(l) || /\b(?:às?|das?|até|entre) ([01]?\d|2[0-3])h(?![\w.\-])/.test(l))) },
  { id: "R3", text: "day before month hand built date: month first, through the shared helper (rule P6)",
    test: (l) => new RegExp([
      "\\$\\{\\s*(?:d|day|dd)\\s*\\}\\s*/\\s*\\$\\{\\s*(?:m|mo|mm|month)\\s*\\}",
      "\\b(?:d|dd|day)\\s*\\+\\s*[\"']/[\"']\\s*\\+\\s*(?:m|mm|mo|month)\\b",
      "\\[2\\]\\s*\\+\\s*[\"'][/.\\-][\"']\\s*\\+\\s*\\w+\\[1\\]",
      "getU?T?C?Date\\(\\)\\)?\\s*\\+\\s*[\"']/[\"'][^;]{0,40}getU?T?C?Month\\(",
      "[\"'](?:dd/mm|DD/MM|dd/MM|d/m)[\"']",
      "getU?T?C?Date\\(\\)\\)*\\s*\\+\\s*[\"'][ ,]*[\"']\\s*\\+\\s*(?:\\w+\\()?[\\w.]*" + MONTHS_ARRAY + "\\s*\\[",
      "[\"'] de [\"']\\s*\\+\\s*[\\w.()]*" + MONTHS_ARRAY + "\\s*\\[",
      "[\"'] de [\"']\\s*\\+\\s*(?:month|mes|mon)\\b",
      MONTHS_ARRAY + "\\s*\\[[^\\]]*\\]\\s*\\+\\s*[\"'] de [\"']",
      "reverse\\(\\)\\s*\\.\\s*join\\(\\s*[\"'][/.]",
    ].join("|")).test(l) },
  { id: "R4", text: "Portuguese day-first date text (29 de dezembro, dezembro de 2026): month first, e.g. dezembro 29, 2026 (rule P6)",
    test: (l) => new RegExp("(?<![\\d.,$])\\b\\d{1,2}\\s*(?:º|°)?\\s+de\\s+(?:" + MONTHS_PT + ")\\b|\\b(?:" + MONTHS_PT + ")\\s+de\\s+\\d{4}\\b|\\b\\d{1,2}º\\b", "i").test(l) },
  { id: "R5", text: "R$ in app copy: US clients see dollars (rule P6)",
    test: (l) => /\bR\$/.test(l) },
  { id: "R6", text: "a decimal comma written by hand: amounts and numbers use a point (rule P6)",
    test: (l) => /\.replace\(\s*["']\.["']\s*,\s*["'],["']\s*\)/.test(l) },
];

// An HTML lang or hreflang attribute names the page language, it formats nothing.
function stripLangAttrs(l) {
  return l.replace(/\b(?:hreflang|lang|xml:lang)\s*=\s*["'][^"']*["']/gi, "")
          .replace(/\.lang\s*=\s*[^;\n]*/g, "")
          .replace(/<link[^>]*hreflang[^>]*>/gi, "");
}
const isCommentLine = (l) => /^\s*(\/\/|\/\*|\*|<!--)/.test(l);

// Whole-file rule: a formatter called with something other than "en-US" as its first
// argument (no argument means the device's own locale). en-CA / sv-SE style ISO key
// makers are caught by R1 and allowlisted; this catches variables and empty calls.
function formatterFindings(text) {
  const out = [];
  const re = new RegExp(FORMATTER_CALL + "\\(\\s*([^)]{0,1})", "g");
  let m;
  while ((m = re.exec(text))) {
    const rest = text.slice(m.index + m[0].length - m[1].length, m.index + m[0].length + 40);
    if (/^["'`]en-US["'`]/.test(rest)) { continue; }
    // Intl.DateTimeFormat().resolvedOptions().timeZone only reads the zone name, it formats nothing.
    if (/^\)\s*\.\s*resolvedOptions\(/.test(rest)) { continue; }
    if (/^["'`][a-z]{2}-[A-Z]{2}["'`]/.test(rest)) { continue; } // R1 reports it
    const line = text.slice(0, m.index).split("\n").length;
    out.push({ rule: "R1", line, text: "a date, time or number formatter without the fixed \"en-US\" locale uses the phone's own language (rule P6)" });
  }
  return out;
}

// ---- scan --------------------------------------------------------------------------
function scan() {
  const found = [];
  for (const f of listFiles()) {
    const text = readFileSync(join(ROOT, f), "utf8");
    const lines = text.split("\n");
    lines.forEach((l, i) => {
      if (isCommentLine(l)) { return; }
      // A hand built date is often split over two lines: test the pair as well (R3 only).
      const pair = l + " " + (lines[i + 1] || "").trim();
      for (const r of LINE_RULES) {
        if (r.test(l) || (r.id === "R3" && r.test(pair))) { found.push({ file: f, line: i + 1, rule: r.id, why: r.text, src: l.trim().slice(0, 160), raw: l }); }
      }
    });
    for (const x of formatterFindings(text)) {
      found.push({ file: f, line: x.line, rule: x.rule, why: x.text, src: (lines[x.line - 1] || "").trim().slice(0, 160), raw: lines[x.line - 1] || "" });
    }
    // An ISO key maker (en-CA, sv-SE) may never be used for text a person reads.
    const iso = /Intl\.DateTimeFormat\(\s*["'](?:en-CA|sv-SE)["']\s*,\s*\{[^}]{0,300}\}/g;
    let m;
    while ((m = iso.exec(text))) {
      if (/month\s*:\s*["'](?:long|short|narrow)["']|weekday\s*:/.test(m[0])) {
        const line = text.slice(0, m.index).split("\n").length;
        found.push({ file: f, line, rule: "R1", why: "en-CA / sv-SE is only an ISO YYYY-MM-DD key maker, never for a month name or weekday a person reads (rule P6)", src: (lines[line - 1] || "").trim().slice(0, 160), raw: "NO-ALLOW", noAllow: true });
      }
    }
  }
  return found;
}

const allow = JSON.parse(readFileSync(new URL("us-formats-allowlist.json", import.meta.url), "utf8"));
ok(Array.isArray(allow) && allow.every((e) => e.file && e.pattern && e.reason && e.reason.length > 15), "allowlist: every entry has file, pattern and a real reason");

const found = scan();
const used = new Set();
const bad = [];
for (const v of found) {
  const idx = v.noAllow ? -1 : allow.findIndex((e) => e.file === v.file && new RegExp(e.pattern).test(v.raw));
  if (idx >= 0) { used.add(idx); } else { bad.push(v); }
}
for (const v of bad) {
  console.log("FAIL  " + v.file + ":" + v.line + "  [" + v.rule + "] " + v.why + "\n        " + v.src);
  fail++;
}
ok(!bad.length, "no forbidden date, time, number or money format in the source (" + found.length + " matches, " + used.size + " allowlist entries used)");
allow.forEach((e, i) => { if (!used.has(i)) { ok(false, "allowlist entry matches nothing any more, delete it: " + e.file + "  " + e.pattern); } });
ok(allow.every((_, i) => used.has(i)), "every allowlist entry still matches something");

// ---- the shared helpers behave (only on the real tree) -------------------------------------------------------
if (!process.env.US_FORMATS_ROOT) {
  const read = (f) => readFileSync(join(rootDir, f), "utf8");
  const B = new Function(read("datetime.js") + "; return { usDateLabel, usMonthYear, usMoney, usNumber, formatDate, formatTime };")();
  ok(B.usDateLabel("2026-12-29", "en") === "December 29, 2026", "browser: December 29, 2026 reads month first in English");
  ok(B.usDateLabel("2026-12-29", "pt") === "dezembro 29, 2026", "browser: December 29, 2026 reads month first in Portuguese");
  ok(B.usDateLabel(new Date(2026, 11, 29), "en", { weekday: true, short: true }) === "Tue, Dec 29", "browser: short English form is Tue, Dec 29");
  ok(B.usDateLabel(new Date(2026, 11, 29), "pt", { weekday: true, short: true }) === "ter, dez 29", "browser: short Portuguese form is ter, dez 29");
  ok(B.usDateLabel(new Date(2026, 11, 27), "pt", { weekday: true, cap: true, year: false }) === "Dom, Dezembro 27", "browser: a calendar heading reads Dom, Dezembro 27 (not Dom, 27 Dezembro)");
  ok(B.formatDate("2026-12-29") === "12/29/2026", "browser: numeric date is 12/29/2026");
  ok(B.formatTime("14:05") === "2:05 PM", "browser: 14:05 comes out 2:05 PM");
  ok(B.usMoney(8382) === "$8,382.00", "browser: 8382 comes out $8,382.00 (same in both languages)");
  ok(B.usNumber(1234567.5) === "1,234,567.5", "browser: numbers use a comma for thousands and a point for decimals");

  const w = read("worker/index.js");
  const slice = (a, b) => { const i = w.indexOf(a); const j = w.indexOf(b, i); if (i < 0 || j < 0) { throw new Error("worker slice not found: " + a); } return w.slice(i, j); };
  const W = new Function(
    slice("function usDateMonthFirst(", "function apxDateLong(") + "\n" +
    "var APX_MONTHS_PT = " + slice("var APX_MONTHS_PT = ", "\n").replace("var APX_MONTHS_PT = ", "") + "\n" +
    "function apxIsDate(s) { return /^\\d{4}-\\d{2}-\\d{2}$/.test(String(s || \"\")); }\n" +
    slice("function apxDateLong(", "// US date order") + "\n" +
    slice("function fmtCentsUs(", "\n}\n") + "\n}\n" +
    slice("function apptRemFmt12(", "\n}\n") + "\n}\n" +
    "return { usDateMonthFirst, apxDateLong, fmtCentsUs, apptRemFmt12 };")();
  ok(W.apxDateLong("2026-12-29") === "dezembro 29, 2026", "worker: the Portuguese contract date for December 29, 2026 is dezembro 29, 2026");
  ok(W.usDateMonthFirst("December", "29", "2026") === "December 29, 2026", "worker: English text date is December 29, 2026");
  ok(W.apptRemFmt12("14:05") === "2:05 PM", "worker: 14:05 comes out 2:05 PM");
  ok(W.fmtCentsUs(838200) === "$8,382.00", "worker: 838200 cents comes out $8,382.00");

  // Pages that call the helpers must load datetime.js, or the date is blank on that screen.
  const needs = /usDateLabel|usMonthYear|usMoney|usNumber|US_MONTHS_(?:SHORT|LONG)|US_WEEKDAYS_SHORT|calendar-grid\.js|src="gm\.js/;
  const rootPages = readdirSync(rootDir).filter((f) => f.endsWith(".html"));
  const missing = rootPages.filter((f) => { const t = read(f); return needs.test(t) && !/src="datetime\.js[?"]/.test(t); });
  ok(!missing.length, "every page that uses the date helpers loads datetime.js" + (missing.length ? " (missing: " + missing.join(", ") + ")" : ""));
}

console.log(fail ? "\n" + fail + " FAILED" : "\nAll checks passed.");
process.exit(fail ? 1 : 0);
