// The "nothing is broken, this is a Facebook or Instagram minimum" notes on a social card (2027-01-02).
// Real heldHtml, missingHtml and MISSING_LABELS from social.html run in a node vm. No network.
//   node scripts/test-social-insights-minimum-note.mjs
import vm from "node:vm";
import { readFileSync } from "node:fs";
const page = readFileSync(new URL("../social.html", import.meta.url), "utf8");
function slice(a, b) { const i = page.indexOf(a), j = page.indexOf(b, i); if (i < 0 || j < 0) { throw new Error("marker: " + a); } return page.slice(i, j); }
const code = slice("    function readWentThrough", "    var POST_TYPES");
let fails = 0;
const t = (label, actual, expected) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); if (!ok) { fails++; } console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n   expected " + JSON.stringify(expected) + "\n   got      " + JSON.stringify(actual))); };
function run(lang) {
  const ctx = vm.createContext({ t: (pt, en) => (lang === "pt" ? pt : en), pair: (x) => x[lang === "pt" ? 0 : 1], escHtml: (x) => String(x) });
  vm.runInContext(code, ctx);
  return (c) => vm.runInContext("heldHtml(" + JSON.stringify(c) + ") + missingHtml(" + JSON.stringify(c) + ")", ctx);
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
  t(lang + ": no long dash in the wording", want.some((w) => /[\u2013\u2014]/.test(w)), false);
}
console.log(fails ? fails + " FAILED" : "all passed");
process.exit(fails ? 1 : 0);
