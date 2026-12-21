// Lead card redesign, phase 7: the small fixes found while looking at every screen on the test client.
//
//   node scripts/test-lead-card-polish.mjs
//
// 1. "About them" says "1 kid" (not "1 kids") and "The job" keeps its comma when there is no address.
// 2. The Move to list (Board) puts the keyboard focus on the first stage, so Tab and Enter work inside it.
// 3. On a phone the four pipeline view buttons sit in a two by two grid, "Show paused" has its own line, the
//    Today and Board lists leave room under the last card for the round add button, and the Send booking link
//    button never wraps its label.
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const card = readFileSync(new URL("lead-card.js", root), "utf8");
const views = readFileSync(new URL("lead-views.js", root), "utf8");
const css = readFileSync(new URL("lead-views.css", root), "utf8");

let fails = 0;
const t = (label, ok) => { if (!ok) { fails++; } console.log((ok ? "PASS" : "FAIL") + "  " + label); };

// 1. run gmLcSummaries on its own with the few helpers it needs
const start = card.indexOf("function gmLcSummaries(lead) {");
const end = card.indexOf("\nfunction ", start + 10);
const fn = card.slice(start, end);
function summaries(lead, svcHtml, addr) {
  const ctx = {
    gmLcIsCouple: (l) => Number(l.is_couple) === 1,
    gmLcKidNames: (l) => String(l.kids_names || "").split(",").map((x) => x.trim()).filter(Boolean),
    gmT: (pt, en) => en, isEn: () => true,
    gmLcLangLabel: () => "", gmLeadFieldDisplay: () => svcHtml, gmLcDef: () => ({}),
    gmLeadAddressLine: () => addr, fmtNum: (v) => "$" + v, gmCostsHidden: () => false,
    gmLeadPausedNow: () => false, gmTodayLocal: () => "2026-12-20", escHtml: (s) => String(s),
    gmStageLabel: (s) => s, gmLcPlural: (n, a, b) => n + " " + (n === 1 ? a : b), gmLcAgo: () => "",
    gmStatusLabel: (x) => x, gmLcSourcesList: () => [], gmLcBookingSummary: () => "", gmLcFieldIdx: () => 0, gmLeadFieldDefs: () => [{}],
  };
  vm.createContext(ctx);
  try { vm.runInContext(fn + "\nthis.out = gmLcSummaries(lead);", Object.assign(ctx, { lead })); } catch (e) { return { err: String(e && e.message) }; }
  return ctx.out;
}
const one = summaries({ is_couple: 0, has_kids: 1, kids_names: "Leo" }, "Roof repair", "");
const two = summaries({ is_couple: 0, has_kids: 1, kids_names: "Leo, Bia" }, "Roof repair", "");
t("1 kid is singular", !one.err && /1 kid\b/.test(one.about) && !/1 kids/.test(one.about));
t("2 kids is plural", !two.err && /2 kids/.test(two.about));
t("service and no address keeps the comma", !one.err && one.job === "Roof repair, no address yet");
t("no service and no address starts with a capital", !one.err && summaries({ is_couple: 0 }, "", "").job === "No address yet");
t("service and address", !one.err && summaries({ is_couple: 0 }, "Roof repair", "12 Oak St").job === "Roof repair, 12 Oak St");

// 2. Move to list: focus
const open = views.slice(views.indexOf("function gmLvMoveOpen(id) {"), views.indexOf("function gmLvMoveTo(i) {"));
t("the Move to list focuses its first stage", /gmSheetOpen\([\s\S]*lv-move-opt[\s\S]*\.focus\(\)/.test(open));

// 3. phone layout rules
t("view buttons are a two column grid on a phone", /@media \(max-width: 560px\)[\s\S]*?\.gm-view-btns \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/.test(css));
t("Show paused takes a full row", /\.gm-view-btns > :not\(button\) \{ grid-column: 1 \/ -1; \}/.test(css));
t("room under the last card for the add button", /@media \(max-width: 767px\)[\s\S]*?\.lv-board \{ padding-bottom: 92px; \}/.test(css));
t("Send booking link does not wrap", /\.lv-row-acts \.lv-btn \{[^}]*white-space: nowrap/.test(css));
t("the stage the lead is in stays readable in the Move to list", /\.lv-move-opt\.gm-chip-sel \{ background: #fff;/.test(css));

// 4. Notes fold: the Add button must not take the whole row (found taking the Aprenda pictures, 2026-12-21).
//    The rule "lc-fold-body .btn-gold { width: calc(100% - 32px) }" also hit the Add button inside the flex row
//    .gm-note-add and squeezed the text box to about 25 px. A later rule of the same strength gives it back its size.
const lcCss = readFileSync(new URL("lead-card.css", root), "utf8");
const gmCss = readFileSync(new URL("gm.css", root), "utf8");
const gmJs = readFileSync(new URL("gm.js", root), "utf8");
const wideAt = lcCss.indexOf(".lc-fold-body .btn-gold { margin: 12px 16px; width: calc(100% - 32px); }");
const noteAt = lcCss.search(/\.lc-fold-body \.gm-note-save \{ margin: 0; width: auto; \}/);
t("the Add button of the Notes fold keeps its own width, after the full width button rule", wideAt > 0 && noteAt > wideAt);
t("the note box still takes the free room in its row", /\.gm-note-input \{[^}]*flex: 1; min-width: 0;/.test(gmCss) && /\.gm-note-add \{ display: flex;/.test(gmCss));

// 5. Portuguese wording: no English word in the contact history line, a capital letter on the commission hint,
//    and the Worker's English "already has an outcome" error has its Portuguese.
t("contact history says acompanhamentos in Portuguese", /gmLcPlural\(cnt, "acompanhamento", "acompanhamentos"\)/.test(card));
t("commission hint starts with a capital in both languages", /gmT\("Toque em Valor não definido, no alto do card, para definir o valor primeiro\.", "Tap Value not set at the top of the card to set the value first\."\)/.test(card));
t("this contact already has an outcome is translated", /"This contact already has an outcome": "Este contato já tem um resultado\."/.test(gmJs));

// 6. Help-picture fixes (2026-12-21): the template editor preview, and the Lost reason sheet's lead name.
const tplJs = readFileSync(new URL("lead-card-templates.js", root), "utf8");
t("the editor preview's sample service is a plain service name, not 'your project' (that made 'about your your project')", /GM_TPL_SAMPLE = \{[^}]*service: \{ en: "pool deck", pt: "deck de piscina", es: "terraza de piscina" \}/.test(tplJs) && !/service: \{ en: "your project"/.test(tplJs));
t("the Lost reason sheet's lead name uses the app font (Inter), not the serif", /\.gm-lr-who \{[^}]*font-family: 'Inter', sans-serif;/.test(gmCss) && !/\.gm-lr-who \{[^}]*Newsreader/.test(gmCss));

console.log(fails ? "\n" + fails + " FAILED" : "\nall checks passed");
process.exit(fails ? 1 : 0);
