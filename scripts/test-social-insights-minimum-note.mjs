// The "nothing is broken, this is a Facebook or Instagram minimum" notes on a social card (2027-01-02).
// Real heldHtml, missingHtml and MISSING_LABELS from social.html run in a node vm. No network.
//   node scripts/test-social-insights-minimum-note.mjs
import vm from "node:vm";
import { readFileSync } from "node:fs";
const page = readFileSync(new URL("../social.html", import.meta.url), "utf8");
function slice(a, b) { const i = page.indexOf(a), j = page.indexOf(b, i); if (i < 0 || j < 0) { throw new Error("marker: " + a); } return page.slice(i, j); }
const code = slice("    function readWentThrough", "    var POST_TYPES");
const numbersCode = slice("    var METRIC_LABELS", "    // YouTube's own numbers") + slice("    function numbersHtml", "    function confirmHtml");
let fails = 0;
const t = (label, actual, expected) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); if (!ok) { fails++; } console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n   expected " + JSON.stringify(expected) + "\n   got      " + JSON.stringify(actual))); };
function run(lang) {
  const ctx = vm.createContext({ t: (pt, en) => (lang === "pt" ? pt : en), pair: (x) => x[lang === "pt" ? 0 : 1], escHtml: (x) => String(x), num: String, changeText: () => "", dayName: String });
  vm.runInContext(code, ctx); vm.runInContext(numbersCode, ctx);
  const f = (c) => vm.runInContext("heldHtml(" + JSON.stringify(c) + ") + missingHtml(" + JSON.stringify(c) + ")", ctx);
  f.fail = (c) => vm.runInContext("failureHtml(" + JSON.stringify(c) + ")", ctx);
  f.nums = (c) => vm.runInContext("numbersHtml(" + JSON.stringify(c) + ")", ctx);
  return f;
}
const fb = (o) => Object.assign({ network: "facebook", state: "connected", numbers: [{ metric: "fan_count", value: 42 }], missing: { refused: [], held: [] } }, o || {});
const ig = (o) => Object.assign({ network: "instagram", state: "connected", numbers: [{ metric: "followers_count", value: 32 }], missing: { refused: [], held: ["follower_demographics"] } }, o || {});
for (const [lang, want] of [["en", ["Page insights appear once your Page has 100 or more likes. Nothing is broken; this is a Facebook minimum.", "Facebook or Instagram shows these only after a minimum (100 likes or followers). Nothing is broken: ", "Instagram shows follower details only from 100 followers. Nothing is broken."]],
  ["pt", ["Os números da Página aparecem quando ela tiver 100 curtidas ou mais. Não há nada errado; é um mínimo do Facebook.", "O Facebook ou o Instagram só mostra estes depois de um mínimo (100 curtidas ou seguidores). Não há nada errado: ", "O Instagram só mostra os detalhes dos seguidores a partir de 100 seguidores. Não há nada errado."]]]) {
  const f = run(lang);
  t(lang + ": Facebook at 42 likes, read went through: the Page note shows", f(fb()).includes(want[0]), true);
  t(lang + ": Facebook at 100 likes: no note", f(fb({ numbers: [{ metric: "fan_count", value: 100 }] })).includes("minimum"), false);
  t(lang + ": held list on a good read: the held line and the Instagram line show", [f(ig()).includes(want[1] + (lang === "en" ? "age, gender and city" : "idade, gênero e cidade")), f(ig()).includes(want[2])], [true, true]);
  for (const st of ["failed", "needs_reconnect"]) {
    const out = f(fb({ state: st, missing: { refused: [], held: ["page_media_view"] } })) + f(ig({ state: st }));
    t(lang + ": state " + st + ": the friendly notes do NOT show (a real error is not hidden)", [out.includes("Nothing is broken"), out.includes("Não há nada errado"), out.includes("data-minimum-note")], [false, false, false]);
  }
  // Rule 15: each failure state names the call, the code and the count.
  for (const st of ["failed", "needs_reconnect"]) {
    const c = fb({ state: st, last_error: "meta 190", numbers: [{ metric: "fan_count", value: 42 }, { metric: "followers_count", value: null, unavailable: true }] });
    const out = f.fail(c);
    t(lang + ": " + st + ": names the call, the code, the short meaning and the count", [out.includes(lang === "en" ? "Facebook Page insights" : "Insights da Página do Facebook"), out.includes("meta 190"), out.includes(lang === "en" ? "sign in expired" : "acesso expirou"), out.includes(lang === "en" ? "2 numbers were not updated" : "2 números não foram atualizados"), out.includes('data-read-failure="' + st + '"')], [true, true, true, true, true]);
    t(lang + ": " + st + ": Instagram names its own call", f.fail(ig({ state: st, last_error: "http 500" })).includes(lang === "en" ? "Instagram account insights" : "Insights da conta do Instagram"), true);
  }
  t(lang + ": a good read draws no failure line", f.fail(fb()), "");
  t(lang + ": a saved secret-looking answer is not the worker's job, but the page only prints what it is given, escaped", f.fail(fb({ state: "failed", last_error: null })).includes(lang === "en" ? "no answer was saved" : "nenhuma resposta guardada"), true);
  // Under 100 likes the friendly note replaces bare "not available" rows; after a failure the rows stay.
  const rows = [{ metric: "fan_count", value: 42 }, { metric: "followers_count", value: null, unavailable: true }];
  t(lang + ": under 100 likes on a good read: no bare 'not available' row", f.nums(fb({ numbers: rows })).includes(lang === "en" ? "not available" : "não disponível"), false);
  t(lang + ": after a failure the 'not available' row stays", f.nums(fb({ state: "failed", numbers: rows })).includes(lang === "en" ? "not available" : "não disponível"), true);
  t(lang + ": at 100 likes with a missing number the row shows", f.nums(fb({ numbers: [{ metric: "fan_count", value: 100 }, rows[1]] })).includes(lang === "en" ? "not available" : "não disponível"), true);
  t(lang + ": no long dash in the wording", want.some((w) => /[\u2013\u2014]/.test(w)), false);
}
console.log(fails ? fails + " FAILED" : "all passed");
process.exit(fails ? 1 : 0);
