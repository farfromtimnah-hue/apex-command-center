// Lead card redesign, phase 2: no fixed inline styles, and no colors outside the named ones.
//
//   node scripts/test-lead-card-no-inline-style.mjs
//
// All styles of the new card live in lead-card.css as shared classes. The only inline style allowed in lead-card.js is
// one that code must set at run time (a data driven width or color), and each one is listed in RUNTIME_INLINE below with
// its reason. lead-card.css may define a hex color only as one of the named custom properties (the eleven section icon
// colors and the three contact tile colors) plus white.
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const JS_FILES = ["lead-card.js", "lead-card-templates.js", "text-templates.js", "lead-card-merge.js", "lead-card-reviews.js"];
const jsBy = JS_FILES.map((f) => ({ f, src: readFileSync(new URL(f, root), "utf8") }));
const js = jsBy.map((x) => x.src).join("\n");
const css = readFileSync(new URL("lead-card.css", root), "utf8");

let fails = 0;
const t = (label, ok, detail) => {
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        " + detail));
};

// Run time inline styles that are allowed, each with the reason. Today: none.
const RUNTIME_INLINE = [];

const inlineStyleAttr = jsBy.flatMap((x) => x.src.split("\n").map((l, i) => ({ l, n: x.f + ":" + (i + 1) }))).filter((x) => /style\s*=\s*\\?["']|\.style\.|setAttribute\(\s*["']style["']|cssText/.test(x.l));
t("lead-card.js, lead-card-templates.js and text-templates.js write no style attribute and sets no element style", inlineStyleAttr.length === RUNTIME_INLINE.length,
  inlineStyleAttr.map((x) => "line " + x.n + ": " + x.l.trim().slice(0, 100)).join("\n        "));

const named = ["--lc-about", "--lc-job", "--lc-money", "--lc-est", "--lc-src", "--lc-hist", "--lc-book", "--lc-note", "--lc-file", "--lc-status", "--lc-hist2", "--lc-call", "--lc-text", "--lc-wa"];
named.forEach((n) => t("the custom property " + n + " is defined once", (css.match(new RegExp(n + "\\s*:", "g")) || []).length === 1, "not defined exactly once"));

const lines = css.split("\n");
const stray = [];
lines.forEach((l, i) => {
  const hex = l.match(/#[0-9a-fA-F]{3,8}\b/g);
  if (!hex) { return; }
  const isDef = /^\s*--lc-[a-z0-9]+\s*:\s*#[0-9a-fA-F]{6}\s*;/.test(l);
  hex.forEach((h) => { if (!isDef && h.toLowerCase() !== "#fff") { stray.push("line " + (i + 1) + ": " + l.trim().slice(0, 100)); } });
});
t("lead-card.css uses a hex color only to define a named property (or white)", stray.length === 0, stray.join("\n        "));

const bare = css.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => /^[^\s}@]/.test(l) && !/^html:is\(\.bs-ui, \.portal-ui\)/.test(l));
t("every rule in lead-card.css starts with html:is(.bs-ui, .portal-ui)", bare.length === 0, bare.join("\n        "));
t("[hidden] is forced to hide inside the card", /\[hidden\]\s*\{\s*display:\s*none\s*!important/.test(css), "no [hidden]{display:none !important}");
t("no transition: all, no pure black, no outline none, no gradient text", !/transition:\s*all|#000\b|outline:\s*none|background-clip:\s*text/.test(css), "a banned rule is in lead-card.css");
t("no 100vw and no vh without d", !/100vw|[^d]\d+vh\b/.test(css), "uses vw or vh");
t("no alert, confirm or prompt in lead-card.js", !/\b(alert|confirm|prompt)\s*\(/.test(js.replace(/\/\/.*$/gm, "")), "a browser pop-up call");
t("no long dash or en dash in lead-card.js or lead-card.css", !/[–—]/.test(js + css), "a long dash");
t("no innerHTML of raw text: every dynamic value goes through escHtml", !/innerHTML\s*=\s*[a-z]+\.(cliente|name|spouse_name|kids_names)/.test(js), "raw lead text in innerHTML");

console.log(fails ? "\n" + fails + " check(s) failed" : "\nall checks passed");
process.exit(fails ? 1 : 0);
