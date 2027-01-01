// Three fixes, each with its test.   node scripts/test-portal-social-fixes.mjs
//  1. The client Social windows (social.html, social-calendar.html, social-inbox.html) fit their content: each page tells the
//     portal its height, the portal sizes the window to it, a pop over sheet gets the full window. (The measured heights in a real
//     browser: node scripts/measure-social-frames.mjs.)
//  2. The staff YouTube Disconnect screen says what privacy.html says is deleted and kept.
//  3. The website publishes only the guides a signed out visitor may see; the client Social guides come only through the gate.
import vm from "node:vm";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { buildPublic } from "./build-public-guides.mjs";

const require = createRequire(import.meta.url);
const HelpCore = require("../help-core.js");
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
let pass = 0, fail = 0;
const t = (label, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); ok ? pass++ : fail++; console.log((ok ? "PASS  " : "FAIL  ") + label + (ok ? "" : "\n        expected " + JSON.stringify(want) + "\n        got      " + JSON.stringify(got))); };
const PAGES = ["social.html", "social-calendar.html", "social-inbox.html"];

// =============================== 1. the windows fit their content ===============================
const portal = read("portal.html");
const a = portal.indexOf("// Each social page reports its real height");
const handlerSrc = portal.slice(a, portal.indexOf("function socialFramesLang()", a));
t("the portal has the size handler", a > 0 && handlerSrc.includes('"apex-social-height"'), true);

function frame(win) {
    const attrs = {}; const f = { contentWindow: win, style: { height: "560px", minHeight: "560px" }, scrolled: 0,
        getAttribute: (k) => (k in attrs ? attrs[k] : null), setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; }, scrollIntoView() { f.scrolled++; } };
    return f;
}
function portalWith(frames, origin) {
    let listener = null;
    const ctx = { window: { location: { origin: origin || "https://apex.resonateai.online" }, addEventListener: (k, fn) => { if (k === "message") { listener = fn; } } }, document: { querySelectorAll: () => frames }, Number };
    vm.createContext(ctx); vm.runInContext(handlerSrc, ctx);
    return (ev) => listener(ev);
}
{
    const wins = PAGES.map((p) => ({ name: p })); const frames = wins.map(frame);
    const send = portalWith(frames);
    const O = "https://apex.resonateai.online";
    send({ origin: O, source: wins[1], data: { type: "apex-social-height", height: 812, sheet: false } });
    t("the calendar window takes its own height and only its own", [frames[0].style.height, frames[1].style.height, frames[1].style.minHeight, frames[2].style.height], ["560px", "812px", "0", "560px"]);
    send({ origin: O, source: wins[2], data: { type: "apex-social-height", height: 640 } });
    t("the inbox window takes its own height", [frames[2].style.height, frames[2].style.minHeight], ["640px", "0"]);
    send({ origin: O, source: wins[0], data: { type: "apex-social-height", height: 604 } });
    t("the numbers window takes its own height", frames[0].style.height, "604px");
    send({ origin: O, source: wins[1], data: { type: "apex-social-height", height: 812, sheet: true } });
    t("a pop over sheet gives the window its full CSS size back and brings it into view once", [frames[1].style.height, frames[1].style.minHeight, frames[1].getAttribute("data-sheet"), frames[1].scrolled], ["", "", "1", 1]);
    send({ origin: O, source: wins[1], data: { type: "apex-social-height", height: 900, sheet: true } });
    t("a second report while the sheet stays open does not scroll again", frames[1].scrolled, 1);
    send({ origin: O, source: wins[1], data: { type: "apex-social-height", height: 700, sheet: false } });
    t("closing the sheet returns the window to the content size", [frames[1].style.height, frames[1].getAttribute("data-sheet")], ["700px", null]);
    // each refusal, once
    const before = frames.map((f) => f.style.height).join();
    send({ origin: "https://evil.example", source: wins[0], data: { type: "apex-social-height", height: 50 } });
    send({ origin: O, source: wins[0], data: { type: "something-else", height: 50 } });
    send({ origin: O, source: wins[0], data: { type: "apex-social-height", height: 0 } });
    send({ origin: O, source: wins[0], data: { type: "apex-social-height", height: "x" } });
    send({ origin: O, source: wins[0], data: { type: "apex-social-height", height: 25000 } });
    send({ origin: O, source: { other: true }, data: { type: "apex-social-height", height: 50 } });
    send({ origin: O, source: wins[0], data: null });
    t("a wrong origin, a wrong type, a height of 0, a word, 25000, an unknown sender and no data are each ignored", frames.map((f) => f.style.height).join(), before);
}
const css = read("portal-ui.css");
t("the fixed size stays in the style sheet (it is what a pop over sheet gets back)", /html\.portal-ui \.social-frame \{[^}]*height: calc\(100vh - 150px\); min-height: 560px;/.test(css), true);
const mode = read("social-client-mode.js");
for (const p of PAGES) {
    const src = read(p);
    t(p + ": the body drops its full screen minimum in client mode, and loads the shared setting that reports the height", [/html\.social-client body \{ min-height: 0; \}/.test(src), /<script src="social-client-mode\.js\?v=\d+"><\/script>/.test(src), /apex-social-height/.test(src)], [true, true, false]);
}
// the page side: run the reporter in client mode with a fake page
function reporter(bodyHeight, sheetVisible) {
    const posted = []; let observe = null;
    const sheet = { hidden: false, offsetHeight: sheetVisible ? 400 : 0 };
    const body = { getBoundingClientRect: () => ({ height: bodyHeight }) };
    const win = { location: { search: "?portal=1&lang=en", origin: "https://apex.resonateai.online" }, localStorage: { getItem: () => "tok" }, addEventListener() {}, requestAnimationFrame: (fn) => fn(), getComputedStyle: () => ({ display: "flex" }),
        ResizeObserver: function (fn) { observe = fn; this.observe = () => {}; }, MutationObserver: function () { this.observe = () => {}; } };
    win.parent = { postMessage: (m, o) => posted.push([m, o]) }; win.window = win;
    const doc = { documentElement: { classList: { add() {} } }, body, querySelectorAll: () => [sheet], addEventListener() {}, getElementById: () => null, createElement: () => ({ classList: { add() {}, remove() {}, contains: () => true }, appendChild() {}, setAttribute() {}, addEventListener() {} }) };
    const ctx = { window: win, document: doc, fetch: async () => ({ ok: false }), CustomEvent: function () {}, ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver };
    Object.assign(win, { document: doc }); vm.createContext(ctx);
    vm.runInContext(mode, ctx);
    return posted;
}
{
    const p1 = reporter(477.2, false);
    t("the page reports its content height (rounded up) to the portal's own address", p1.map(([m, o]) => [m.type, m.height, m.sheet, o]), [["apex-social-height", 478, false, "https://apex.resonateai.online"]]);
    const p2 = reporter(477, true);
    t("the page says a pop over sheet is open", p2.map(([m]) => [m.height, m.sheet]), [[477, true]]);
    const p3 = reporter(0, false);
    t("a page with no height reports nothing (the window keeps its full size)", p3.length, 0);
}

// =============================== 2. the staff Disconnect text matches privacy.html ===============================
const priv = read("privacy.html");
const decode = (s) => s.replace(/&([a-zA-Z]+);/g, (m, n) => ({ ccedil: "ç", atilde: "ã", otilde: "õ", aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ecirc: "ê", ocirc: "ô", agrave: "à", Eacute: "É", amp: "&", quot: '"', nbsp: " ", rsquo: "’" }[n] || m)).replace(/<[^>]+>/g, "");
const para = (re) => { const m = priv.match(re); if (!m) { throw new Error("privacy.html paragraph not found: " + re); } return decode(m[0]); };
const enStop = para(/<p>How to stop: press Disconnect YouTube[^]*?<\/p>/);
const ptStop = para(/<p lang="pt">Como parar: toque em Desconectar o YouTube[^]*?<\/p>/);
const clean = (s) => s.replace(/’/g, "'").replace(/\s+/g, " ");
const listOf = (stop, lead, end) => { const i = stop.indexOf(lead); if (i < 0) { throw new Error("privacy sentence not found: " + lead); } const rest = stop.slice(i + lead.length); return clean(rest.slice(0, rest.indexOf(end))); };
const enList = listOf(enStop, "deletes the saved YouTube data at once: ", ". ");
const ptList = listOf(ptStop, "apaga na hora os dados do YouTube guardados: ", ". ");
const enItems = enList.split(/, | and /).map((x) => x.replace(/^(your channel's |your |the )/, "").trim()).filter(Boolean);
const ptItems = ptList.split(/, | e os | e /).map((x) => x.replace(/^(o |os |a |as |do seu canal, )/, "").trim()).filter(Boolean);
t("privacy.html lists what Disconnect YouTube deletes (read from the page itself)", enItems.length >= 5, true);
const social = read("social.html");
const sq = (lang) => { const m = social.match(/t\("(Desconectar e apagar\?[^"]*)", "(Disconnect and delete\?[^"]*)"\)/); if (!m) { throw new Error("staff Disconnect text not found in social.html"); } return clean(lang === "pt" ? m[1] : m[2]); };
const staffEn = sq("en"), staffPt = sq("pt");
const aboutName = (s) => s.replace(/^(channel's |canal, )/, "");
t("staff screen (English) names every item privacy.html says is deleted", enItems.filter((it) => !staffEn.includes(aboutName(it).replace(/^name and ID$/, "name and ID"))), []);
t("privacy.html (Portuguese) item list has the same count as the English one", ptItems.length, enItems.length);
t("staff screen (Portuguese) names every item privacy.html says is deleted", ptItems.filter((it) => !staffPt.includes(aboutName(it))), []);
for (const [lang, stop, staff, facts] of [["English", clean(enStop), staffEn, ["takes back its permission at Google", "at once", "7 days", "Videos already published stay"]], ["Portuguese", clean(ptStop), staffPt, ["retira a permissão no Google", "na hora", "7 dias", "Os vídeos já publicados continuam"]]]) {
    t("privacy.html (" + lang + ") still carries each fact the staff screen repeats", facts.filter((f) => !stop.includes(f)), []);
    t("staff screen (" + lang + ") repeats each of those facts", facts.filter((f) => !staff.includes(f)), []);
}
t("the staff screen's button says Yes, disconnect and delete, as the client screen does", /t\("Sim, desconectar e apagar", "Yes, disconnect and delete"\)/.test(social), true);
t("the old shorter promise is gone (only numbers, nothing on YouTube changes)", /deletes its saved YouTube numbers now/.test(social), false);

// =============================== 3. the website publishes only public guides ===============================
const full = JSON.parse(read("help/guides.json"));
const pub = JSON.parse(read("help/guides-public.json"));
const SOCIAL_IDS = ["social-connect-facebook", "social-connect-youtube", "social-numbers-client", "social-inbox-client", "social-post-calendar-client"];
t("the five client Social guides exist in the full file, gated by feature social and the owner login", SOCIAL_IDS.map((id) => { const g = full.guides.find((x) => x.id === id); return g && g.feature === "social" && JSON.stringify(g.who) === '["owner"]'; }), SOCIAL_IDS.map(() => true));
t("help/guides-public.json is exactly what scripts/build-public-guides.mjs writes from the full file", read("help/guides-public.json") === JSON.stringify(buildPublic(full), null, 2) + "\n", true);
t("the published file holds only the guides a signed out visitor may see", pub.guides.map((g) => g.id).sort(), full.guides.filter((g) => Array.isArray(g.who) && g.who.includes("public")).map((g) => g.id).sort());
t("the published file holds no client Social guide, no guide with a feature, no staff guide and no role only guide", [pub.guides.filter((g) => SOCIAL_IDS.includes(g.id) || "feature" in g).length, pub.guides.filter((g) => g.audience !== "client").length, pub.guides.filter((g) => !g.who.includes("public")).length], [0, 0, 0]);
t("the published file's text has none of the Social guides' words", SOCIAL_IDS.filter((id) => JSON.stringify(pub).includes(id)), []);
t("the published file validates as a guide file", HelpCore.validateGuides(pub).slice(0, 3), []);
// the gate still serves the Social guides, to the right login only (help-core is the Worker's tested twin)
const seen = (role, feats) => HelpCore.filterGuides(full, role, "client", feats).guides.map((g) => g.id).filter((id) => SOCIAL_IDS.includes(id));
t("the gate: an owner of a business with the Social tabs gets all five", seen("owner", ["social"]), SOCIAL_IDS);
t("the gate: an owner of any other business gets none", seen("owner", []), []);
t("the gate: a signed out visitor, a staff seat, a salesperson and a lead get none", [seen(null, []), seen("staff", ["social"]), seen("seller", ["social"]), seen("lead", ["social"])], [[], [], [], []]);
// the website keeps the full file off the site and the page falls back to the public one
const cfg = read("_config.yml");
t("_config.yml keeps help/guides.json off the website and still includes .well-known", [/^exclude:\n(  - .*\n)*  - help\/guides\.json\n/m.test(cfg), /include: \[".well-known"\]/.test(cfg)], [true, true]);
const hc = read("help-config.js");
t("the page's last resort copy is the public file, never the full one", [/help\/guides-public\.json/.test(hc), /"help\/guides\.json"/.test(hc)], [true, false]);
t("no page or script the website serves fetches the full file (only local tests, the Worker build and the local audit read it)", ["help.html", "help-widget.js", "help-config.js", "help-core.js"].filter((f) => /fetch\([^)]*help\/guides\.json/.test(read(f)) || /BASE \+ "help\/guides\.json"/.test(read(f)) && !/useLocal/.test(read(f))), []);
t("the Worker still bundles the full file from the same path (no Worker change is needed for this fix)", read("worker/index.js").includes('import HELP_GUIDES_V1 from "../help/guides.json";'), true);
// the last resort copy, run as the page does: a fake network
async function lastResort(status, body) {
    const calls = [];
    const win = { location: { search: "" }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, WORKER_URL: "https://worker.test", HelpCore,
        fetch: async (url) => { calls.push(url); if (/worker\.test/.test(url)) { throw new Error("worker down"); } return { ok: status === 200, status, json: async () => body }; } };
    win.window = win; const ctx = { window: win, fetch: win.fetch, Promise, Object, Array, Error, console }; vm.createContext(ctx); vm.runInContext(hc, ctx);
    try { const d = await win.APEX_HELP.loadGuides({ lang: "en", signedIn: false }); return { ids: d.guides.map((g) => g.id), fallback: d.fallback === true, calls }; } catch (e) { return { error: String(e.message), calls }; }
}
{
    const ok = await lastResort(200, pub);
    t("Worker down, signed out: the page shows exactly the public guides from the public file", [ok.ids, ok.fallback, ok.calls.filter((u) => /guides/.test(u) && !/worker\.test/.test(u))], [pub.guides.map((g) => g.id), true, ["https://apex.resonateai.online/help/guides-public.json"]]);
    const gone = await lastResort(404, {});
    t("Worker down and the public file missing: the error names the call and the answer", /GET https:\/\/apex\.resonateai\.online\/help\/guides-public\.json answered status 404/.test(gone.error || ""), true);
    const bad = await lastResort(200, { version: 2 });
    t("Worker down and the public file not a guide list: the error names the call, the version and the guide count", /GET https:\/\/apex\.resonateai\.online\/help\/guides-public\.json came back without a guide list \(version 2, guides none\)/.test(bad.error || ""), true);
}
// copies that ship to the phone app and the web folder stay identical
const same = [];
for (const f of ["portal.html", "social.html", "social-calendar.html", "social-inbox.html", "social-client-mode.js", "help-config.js"]) {
    for (const d of ["www/", "ios/App/App/public/"]) { if (!existsSync(new URL("../" + d + f, import.meta.url)) || read(d + f) !== read(f)) { same.push(d + f); } }
}
t("the web folder and the phone app copies of the changed pages are identical to the root ones", same, []);

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
