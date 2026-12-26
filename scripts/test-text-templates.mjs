// Lead card redesign, phase 3: the one pure function behind text templates (merge fields and language fallback),
// run against the real text-templates.js in a sandbox.
//
//   node scripts/test-text-templates.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + " got " + JSON.stringify(actual)));
};

let ctx = null;
try {
  const src = readFileSync(new URL("text-templates.js", root), "utf8");
  ctx = { console, JSON, Object, Array, String, Number, RegExp, Math };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
} catch (e) {
  console.log("FAIL  text-templates.js could not be loaded: " + e.message);
  process.exit(1);
}
const T = ctx;

const tpl = (o) => Object.assign({ id: "t1", title: "T", group_name: null, body_en: null, body_pt: null, body_es: null, objection_key: null, favorite: 0, archived: 0 }, o);
const vals = { name: "Camila", seller: "Maria", company: "Test Co", service: "Roof repair", link: "https://x.test/b/abc" };

// ── which language ────────────────────────────────────────────────────
t("the person's language comes first", T.gmTplPickLang({ person: "pt", lead: "es", biz: "en" }), "pt");
t("then the lead's language", T.gmTplPickLang({ person: "", lead: "es", biz: "pt" }), "es");
t("then the business language", T.gmTplPickLang({ person: null, lead: "", biz: "pt" }), "pt");
t("then English", T.gmTplPickLang({ person: "", lead: "", biz: "" }), "en");
t("a code that is not en, pt or es is skipped", T.gmTplPickLang({ person: "fr", lead: "pt", biz: "en" }), "pt");
t("no input at all gives English", T.gmTplPickLang(), "en");

// ── which body ────────────────────────────────────────────────────────
t("the wanted language is used when it has text", T.gmTplPickBody(tpl({ body_en: "E", body_pt: "P" }), "pt"), { lang: "pt", body: "P" });
t("an empty body falls back to English", T.gmTplPickBody(tpl({ body_en: "E", body_pt: "" }), "pt"), { lang: "en", body: "E" });
t("a blank (spaces only) body counts as empty", T.gmTplPickBody(tpl({ body_en: "E", body_pt: "   " }), "pt"), { lang: "en", body: "E" });
t("with no English, any other language is used (pt before es)", T.gmTplPickBody(tpl({ body_es: "S", body_pt: "P" }), "en"), { lang: "pt", body: "P" });
t("with only Spanish, Spanish is used for a Portuguese person", T.gmTplPickBody(tpl({ body_es: "S" }), "pt"), { lang: "es", body: "S" });
t("a template with no text at all gives nothing", T.gmTplPickBody(tpl({}), "en"), { lang: "", body: "" });

// ── merge fields ──────────────────────────────────────────────────────
t("all five fields fill in", T.gmTplMerge("Hi {name}, it's {seller} from {company} about {service}. Book: {link}", vals),
  "Hi Camila, it's Maria from Test Co about Roof repair. Book: https://x.test/b/abc");
t("a field used twice fills twice", T.gmTplMerge("{name} {name}", vals), "Camila Camila");
t("an empty name does not leave a hole before a comma", T.gmTplMerge("Hi {name}, it's {seller}.", Object.assign({}, vals, { name: "" })), "Hi, it's Maria.");
t("an empty service does not leave a double space", T.gmTplMerge("About your {service} job.", Object.assign({}, vals, { service: "" })), "About your job.");
// A lead with no service: a possessive right before {service} at the end of a sentence gets the plain word, not a hole.
const noSvc = Object.assign({}, vals, { service: "" });
t("no service: 'about your {service}?' reads 'about your project?'", T.gmTplMerge("Do you have a minute to talk about your {service}?", noSvc), "Do you have a minute to talk about your project?");
t("no service: Portuguese 'sobre o seu {service}.' reads 'sobre o seu projeto.'", T.gmTplMerge("Posso falar sobre o seu {service}.", noSvc), "Posso falar sobre o seu projeto.");
t("no service: Spanish 'su {service}' at the end of the line", T.gmTplMerge("Hablemos de su {service}", noSvc), "Hablemos de su proyecto");
t("no service: 'your {service} project' just closes up (no 'project project')", T.gmTplMerge("Talk about your {service} project.", noSvc), "Talk about your project.");
t("no service: a field not after a possessive still closes up", T.gmTplMerge("Still need help with {service}?", noSvc), "Still need help with?");
t("with a service: 'about your {service}?' reads 'about your pool deck?'", T.gmTplMerge("Talk about your {service}?", Object.assign({}, vals, { service: "pool deck" })), "Talk about your pool deck?");
t("with a service: 'your {service} project' reads 'your pool deck project'", T.gmTplMerge("Talk about your {service} project.", Object.assign({}, vals, { service: "pool deck" })), "Talk about your pool deck project.");
t("a whitespace-only service counts as no service", T.gmTplMerge("about your {service}?", Object.assign({}, vals, { service: "  " })), "about your project?");
t("a field that is not one of the five is left alone", T.gmTplMerge("Hi {nickname}", vals), "Hi {nickname}");
t("a value that holds a dollar sign or a brace is not read as a pattern", T.gmTplMerge("Hi {name} {service}", { name: "$&", service: "{link}" }), "Hi $& {link}");

// ── the {link} sentence ───────────────────────────────────────────────
t("with no booking link the sentence that holds {link} is left out", T.gmTplMerge("Hi {name}. Pick a time here: {link}. Talk soon!", Object.assign({}, vals, { link: "" })), "Hi Camila. Talk soon!");
t("the link sentence on its own line is dropped with its line", T.gmTplMerge("Hi {name}.\nPick a time: {link}\nTalk soon!", Object.assign({}, vals, { link: "" })), "Hi Camila.\nTalk soon!");
t("a template that is only the link sentence ends up empty", T.gmTplMerge("Pick a time: {link}", Object.assign({}, vals, { link: "" })), "");
t("a missing link value (undefined) behaves like empty", T.gmTplMerge("Hi. Book: {link}", { name: "A" }), "Hi.");
t("with a link the sentence stays", T.gmTplMerge("Hi. Book: {link}", vals), "Hi. Book: https://x.test/b/abc");

// ── the whole thing ───────────────────────────────────────────────────
{
  const r = T.gmTplRender(tpl({ body_en: "Hi {name}, it's {seller}.", body_pt: "Oi {name}, aqui é {seller}." }), { person: "pt", lead: "en", biz: "en", name: "Camila", seller: "Maria" });
  t("render picks the person's language and fills it", [r.lang, r.text], ["pt", "Oi Camila, aqui é Maria."]);
}
{
  const r = T.gmTplRender(tpl({ body_en: "Hi {name}.", body_pt: "" }), { person: "pt", lead: "pt", biz: "pt", name: "Camila" });
  t("render falls back to English when the Portuguese body is empty", [r.lang, r.text], ["en", "Hi Camila."]);
}
{
  const r = T.gmTplRender(tpl({}), { name: "A" });
  t("render of a template with no text gives empty text", r.text, "");
}
t("hasLink sees {link} in any language", [T.gmTplHasLink(tpl({ body_pt: "x {link}" })), T.gmTplHasLink(tpl({ body_en: "x" }))], [true, false]);

// ── lists ─────────────────────────────────────────────────────────────
const list = [
  tpl({ id: "a", title: "Intro", group_name: "First contact", body_en: "x", favorite: 1 }),
  tpl({ id: "b", title: "Nudge", group_name: "Follow-up", body_en: "x" }),
  tpl({ id: "c", title: "Too pricey", group_name: "Follow-up", body_en: "x", objection_key: "too_expensive", favorite: 1 }),
  tpl({ id: "d", title: "No group", body_en: "x" }),
  tpl({ id: "e", title: "Old", group_name: "First contact", body_en: "x", archived: 1 }),
  tpl({ id: "f", title: "Think", body_en: "x", objection_key: "need_to_think" })
];
t("favorites skip archived and keep the stars", T.gmTplFavorites(list).map((x) => x.id), ["a", "c"]);
t("the answer for an objection is the template keyed to it", (T.gmTplForObjection(list, "too_expensive") || {}).id, "c");
t("no template for an objection gives null", T.gmTplForObjection(list, "cant_afford"), null);
t("an archived template is never suggested", T.gmTplForObjection(list.concat([tpl({ id: "z", body_en: "x", objection_key: "cant_afford", archived: 1 })]), "cant_afford"), null);
{
  const g = T.gmTplGroups(list);
  t("groups: normal groups first in name order, then ungrouped, objection answers last in their own group",
    g.map((x) => [x.name, x.objection ? "objection" : "normal", x.items.map((i) => i.id)]),
    [["First contact", "normal", ["a"]], ["Follow-up", "normal", ["b"]], ["", "normal", ["d"]], ["", "objection", ["c", "f"]]]);
}
t("no templates gives no groups", T.gmTplGroups([]), []);

// ── added: the pieces the lead card needs next to the merge ────────────
{
  const r1 = T.gmTplRender(tpl({ body_en: "Hi {name}. Book: {link}" }), { name: "A", link: "" });
  const r2 = T.gmTplRender(tpl({ body_en: "Hi {name}." }), { name: "A", link: "https://x.test/b" });
  t("render says whether the body it used holds {link}", [r1.usesLink, r2.usesLink], [true, false]);
  t("the sentence is left out of the text when there is no link", r1.text, "Hi A.");
}
t("the eight objection keys are the ones the Worker allows", T.GM_TPL_OBJECTIONS.map((x) => x[0]),
  ["too_expensive", "others_cheaper", "cant_afford", "need_to_think", "need_to_talk", "getting_quotes", "already_have_someone", "dont_need_it"]);
t("a logged objection (as the contact log stores it) maps to its key", [T.gmTplObjectionKey("Too expensive"), T.gmTplObjectionKey("We don't need it"), T.gmTplObjectionKey("Nope"), T.gmTplObjectionKey("")], ["too_expensive", "dont_need_it", "", ""]);
{
  const gm = readFileSync(new URL("gm.js", root), "utf8");
  const labels = [...gm.slice(gm.indexOf("var GM_OBJECTIONS = ["), gm.indexOf("function gmObjectionLabel")).matchAll(/key: "([^"]+)"/g)].map((m) => m[1]);
  t("the objection labels are exactly the ones gm.js logs, in the same order", T.GM_TPL_OBJECTIONS.map((x) => x[1]), labels);
}
t("the greeting is changed to the other person (English)", T.gmTplSwapGreeting("Hi Camila, it's Maria from Test Co. Save my contact", "Camila", "Marcos"), "Hi Marcos, it's Maria from Test Co. Save my contact");
t("the greeting is changed to the other person (Portuguese)", T.gmTplSwapGreeting("Oi Camila, aqui está o link", "Camila", "Marcos"), "Oi Marcos, aqui está o link");
t("a text that does not greet the first person is left alone", T.gmTplSwapGreeting("Hello there, Camila", "Camila", "Marcos"), "Hello there, Camila");
t("no names, no change", T.gmTplSwapGreeting("Hi Camila", "", "Marcos"), "Hi Camila");

console.log(fails ? "\n" + fails + " FAILED" : "\nall passed");
process.exit(fails ? 1 : 0);
