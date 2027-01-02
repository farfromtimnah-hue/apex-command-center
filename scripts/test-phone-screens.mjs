// Apex phone add-on, phase 1: the pure logic behind the screens (phone-logic.js) and the static rules for the three screen files.
//
//   node scripts/test-phone-screens.mjs
//
// 12 hour times, durations, the Needs you / Handled split, the chips, the words in English and Portuguese (same keys), the caller line, dates,
// money, the work hours text, and a static check that phone.html, phone.js and phone.css use no browser pop up, no new color, no outside address,
// no inline style and no tabs of their own. Also how the client portal wires the phone tabs, and the customer card's "no request while off" rule.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { makeDocument } from "./fixtures/doc-dom.mjs";

const root = new URL("../", import.meta.url);
const read = (f) => readFileSync(new URL(f, root), "utf8");
let fails = 0, passes = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { passes++; } else { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};

let L = null;
try {
  const ctx = { console, JSON, Object, Array, String, Number, RegExp, Math, Date, Intl, isNaN, parseInt, parseFloat, encodeURIComponent };
  vm.createContext(ctx);
  vm.runInContext(read("phone-logic.js"), ctx);
  L = ctx;
} catch (e) { console.log("FAIL  phone-logic.js could not be loaded: " + e.message); process.exit(1); }

// ---- 12 hour times ----
t("12 hour: 2:35 PM", L.phoneClock12(14, 35), "2:35 PM");
t("12 hour: midnight is 12:05 AM", L.phoneClock12(0, 5), "12:05 AM");
t("12 hour: noon is 12:00 PM", L.phoneClock12(12, 0), "12:00 PM");
t("12 hour: 11:59 PM and 1:00 AM", [L.phoneClock12(23, 59), L.phoneClock12(1, 0)], ["11:59 PM", "1:00 AM"]);
t("12 hour: an hour or minute out of range is nothing", [L.phoneClock12(24, 0), L.phoneClock12(5, 60), L.phoneClock12("x", 1)], ["", "", ""]);
t("stored HH:MM to 12 hour text", [L.phoneHhmmTo12("08:00"), L.phoneHhmmTo12("17:30"), L.phoneHhmmTo12("00:00"), L.phoneHhmmTo12("12:00"), L.phoneHhmmTo12("8am")], ["8:00 AM", "5:30 PM", "12:00 AM", "12:00 PM", ""]);
t("12 hour picker back to stored HH:MM", [L.phone12ToHhmm(8, 0, "AM"), L.phone12ToHhmm(5, 30, "PM"), L.phone12ToHhmm(12, 0, "AM"), L.phone12ToHhmm(12, 15, "PM"), L.phone12ToHhmm(13, 0, "AM")], ["08:00", "17:30", "00:00", "12:15", ""]);
t("a stored UTC time is the business's own time of day (Eastern, January)", L.phoneTimeLocal("2027-01-05 19:35:00", "America/New_York"), "2:35 PM");
t("... midnight and noon in the business's zone", [L.phoneTimeLocal("2027-01-05 05:05:00", "America/New_York"), L.phoneTimeLocal("2027-01-05 17:00:00", "America/New_York")], ["12:05 AM", "12:00 PM"]);
t("... daylight time is taken into account (July)", L.phoneTimeLocal("2027-07-05 18:35:00", "America/New_York"), "2:35 PM");
t("... a different zone gives a different time", L.phoneTimeLocal("2027-01-05 19:35:00", "America/Chicago"), "1:35 PM");
t("... an unreadable time is nothing", [L.phoneTimeLocal("", "America/New_York"), L.phoneTimeLocal("not a time", "America/New_York")], ["", ""]);
t("date is MM/DD/YYYY, in the business's zone", [L.phoneDateLocal("2027-01-05 19:35:00", "America/New_York"), L.phoneDateLocal("2027-01-06 02:00:00", "America/New_York")], ["01/05/2027", "01/05/2027"]);
t("a plain stored date is MM/DD/YYYY", [L.phoneDatePlain("2027-03-29"), L.phoneDatePlain("2027-03-29 08:00:00"), L.phoneDatePlain("")], ["03/29/2027", "03/29/2027", ""]);
t("no 24 hour output anywhere in the times", ["2027-01-05 23:10:00", "2027-01-05 13:00:00"].map((x) => /AM|PM/.test(L.phoneTimeLocal(x, "America/New_York"))), [true, true]);

// ---- duration, money ----
t("duration text", [L.phoneDuration(180), L.phoneDuration(200), L.phoneDuration(20), L.phoneDuration(0), L.phoneDuration(null)], ["3 min", "3 min", "1 min", "", ""]);
t("money: $20.00, $0, $1,200.00", [L.phoneMoneyCents(2000), L.phoneMoneyCents(0), L.phoneMoneyCents(120000), L.phoneMoneyCents(5)], ["$20.00", "$0", "$1,200.00", "$0.05"]);

// ---- groups and chips ----
const calls = [
  { id: "a", needs_you: 1, outcome: null }, { id: "b", needs_you: 0 }, { id: "c", needs_you: 1, outcome: "called back" },
  { id: "d", needs_you: 1, callback_done_at: "2027-01-05 10:00:00" }, { id: "e", needs_you: 1, not_customer: 1 }, { id: "f", needs_you: 1, spam: 1 }, { id: "g", needs_you: 1 }
];
const g = L.phoneSplitGroups(calls);
t("Needs you holds only calls that need the owner, with no outcome, not done, not spam, not 'not a customer'", g.needs.map((x) => x.id), ["a", "g"]);
t("Handled holds the rest", g.handled.map((x) => x.id), ["b", "c", "d", "e", "f"]);
t("chips: the six keys in order", L.PHONE_CHIPS.map((c) => c.key), ["all", "needs", "ai", "voicemail", "new", "spam"]);
t("chips: the four approved words come first, then the two added", L.PHONE_CHIPS.map((c) => L.phoneT(c.word, "en")), ["All", "Needs you", "AI answered", "Voicemail", "New leads", "Spam"]);
t("chips: what each one asks the Worker for", L.PHONE_CHIPS.map((c) => L.phoneChipQuery(c.key)), [{}, { group: "needs" }, { filter: "ai" }, { filter: "voicemail" }, { filter: "new" }, { filter: "spam" }]);
t("chips: an unknown key asks for everything", L.phoneChipQuery("zzz"), {});
t("query string: only what is set, encoded", L.phoneQueryString({ group: "needs", q: "a b", limit: 50, cursor: "", none: null }), "?group=needs&q=a%20b&limit=50");

// ---- words: the same keys in both languages, nothing empty ----
const en = Object.keys(L.PHONE_WORDS.en).sort(), pt = Object.keys(L.PHONE_WORDS.pt).sort();
t("English and Portuguese have the same keys", pt, en);
t("no empty word in either language", [en.filter((k) => !String(L.PHONE_WORDS.en[k]).trim()), pt.filter((k) => !String(L.PHONE_WORDS.pt[k]).trim())], [[], []]);
const approved = {
  title: ["Calls", "Chamadas"], chipAll: ["All", "Todas"], chipNeeds: ["Needs you", "Precisa de você"], chipAi: ["AI answered", "Atendida pela IA"], chipVoicemail: ["Voicemail", "Correio"],
  chipNew: ["New leads", "Novos leads"], chipSpam: ["Spam", "Spam"], groupNeeds: ["Needs you", "Precisa de você"], groupHandled: ["Handled", "Resolvidas"],
  badgeAi: ["AI answered", "IA atendeu"], badgeYou: ["You answered", "Você atendeu"], badgeCallback: ["Callback promised", "Retorno prometido"], badgeEmergency: ["Emergency", "Emergência"], badgeTest: ["Test call", "Chamada de teste"],
  newCaller: ["New caller", "Novo contato"], privateNumber: ["Private number", "Número privado"], summary: ["Summary", "Resumo"], whatWant: ["What they want", "O que querem"],
  nameAddr: ["Name and address", "Nome e endereço"], promised: ["Promised", "Prometido"], callBack: ["Call back from my phone", "Ligar de volta do meu telefone"],
  textTemplate: ["Text with template", "Texto com modelo"], playCall: ["Play call", "Ouvir"], notAvailable: ["Not available yet", "Ainda não disponível"],
  underButtons: ["The call and text open your own phone. Your number shows, not the business line.", "A chamada e o texto abrem o seu telefone. Aparece o seu número."],
  emptyCalls: ["No calls yet. Call your business number to try it.", "Nenhuma chamada ainda. Ligue para o número do seu negócio para testar."],
  loadError: ["Calls did not load.", "As chamadas não carregaram."], summaryPending: ["Summary not ready, trying again.", "Resumo ainda não pronto, tentando de novo."],
  settingsTitle: ["Phone settings", "Ajustes do telefone"], answering: ["Phone answering", "Atendimento"], on: ["On", "Ligado"], off: ["Off", "Desligado"],
  workHours: ["Work hours", "Horário de trabalho"], ringAfter: ["Ring my phone after hours", "Tocar fora do horário"], keepSound: ["Keep call sound", "Guardar áudio"],
  testNumbers: ["Test numbers allowed", "Números de teste permitidos"], add: ["+ Add", "+ Adicionar"], minutes: ["Minutes this month", "Minutos neste mês"],
  spend: ["Spend limit over the plan", "Limite de gasto acima do plano"], addonOffTitle: ["Add phone answering", "Adicionar atendimento por telefone"], addonOffBody: ["Ask Apex to turn this on", "Peça ao Apex para ativar"]
};
t("every approved word is used exactly as written, English and Portuguese", Object.keys(approved).filter((k) => L.PHONE_WORDS.en[k] !== approved[k][0] || L.PHONE_WORDS.pt[k] !== approved[k][1]), []);
t("the mark spam and not a customer buttons exist in both languages (not in the mockup)", [L.phoneT("markSpam", "en"), L.phoneT("notCustomer", "en"), L.phoneT("markSpam", "pt").length > 0], ["Mark spam", "Not a customer", true]);
t("an unknown word key comes back as the key (never an error)", L.phoneT("zzz", "pt"), "zzz");
t("sound removed: the date comes from the row, MM/DD/YYYY, both languages", [L.phoneSoundRemoved("2027-03-29", "en"), L.phoneSoundRemoved("2027-03-29", "pt"), L.phoneSoundRemoved(null, "en")], ["Sound removed on 03/29/2027.", "Áudio removido em 03/29/2027.", ""]);
t("Portuguese words keep their accents", ["chipNeeds", "badgeYou", "nameAddr", "loadError", "addonOffBody"].map((k) => /[ãáéêíóúçÃÁÉÊÍÓÚÇ]/.test(L.PHONE_WORDS.pt[k])), [true, true, true, true, true]);

// ---- the caller line ----
t("caller line: name, stage and town", L.phoneCallerLine({ lead_match: "one", name_snap: "Maria", stage_snap: "Contract", town_snap: "Tampa" }, "en"), "Maria \u00b7 Contract \u00b7 Tampa");
t("caller line: a name with no stage or town", L.phoneCallerLine({ lead_match: "one", name_snap: "Maria", stage_snap: null, town_snap: null }, "en"), "Maria");
t("caller line: an unknown caller shows the last four digits", [L.phoneCallerLine({ lead_match: "none", caller_last4: "4117" }, "en"), L.phoneCallerLine({ lead_match: "none", caller_last4: "4117" }, "pt")], ["New caller \u00b7 4117", "Novo contato \u00b7 4117"]);
t("caller line: a private number", [L.phoneCallerLine({ lead_match: "private" }, "en"), L.phoneCallerLine({ lead_match: "private" }, "pt")], ["Private number", "Número privado"]);
t("badges: a phase 1 call is a test call, in both languages", [L.phoneBadges({ test: 1 }, "en"), L.phoneBadges({ test: 1 }, "pt"), L.phoneBadges({ test: 0 }, "en")], [["Test call"], ["Chamada de teste"], []]);
t("badges: AI answered, callback promised", L.phoneBadges({ answered_by: "ai", callback_promised_for: "tomorrow", needs_reason: "" }, "en"), ["AI answered", "Callback promised"]);
t("row times: the time over the length", L.phoneRowTimes({ started_at: "2027-01-05 19:35:00", duration_sec: 180 }, "America/New_York"), { time: "2:35 PM", length: "3 min" });
t("saved text comes back as words for textContent", L.phoneUnescape("&lt;b&gt; &amp; &quot;x&quot; &#39;y&#39;"), "<b> & \"x\" 'y'");

// ---- settings words ----
t("work hours text", [L.phoneWorkHoursText({ days: [1, 2, 3, 4, 5], start: "08:00", end: "17:00" }, "en"), L.phoneWorkHoursText({ days: [1, 2, 3, 4, 5], start: "08:00", end: "17:00" }, "pt")], ["Mon to Fri \u00b7 8:00 AM to 5:00 PM", "Seg a Sex \u00b7 8:00 AM às 5:00 PM"]);
t("work hours text: days that are not in a row are listed", L.phoneWorkHoursText({ days: [1, 3, 5], start: "09:00", end: "13:30" }, "en"), "Mon, Wed, Fri \u00b7 9:00 AM to 1:30 PM");
t("keep days", [L.phoneKeepText(90, "en"), L.phoneKeepText(90, "pt"), L.phoneKeepText(0, "en"), L.phoneKeepText(0, "pt")], ["90 days", "90 dias", "Off", "Desligado"]);
t("minutes used and the warning text", [L.phoneMinutesText(212, 250), L.phoneWarnText(212, 250, "en"), L.phoneWarnText(212, 250, "pt"), L.phonePercent(0, 0)], ["212 / 250", "85%. Warning sent at 80%.", "85%. Aviso enviado aos 80%.", 0]);
t("an error line names the call, the status and the message", [L.phoneErrorDetail("GET /api/phone/calls", 500, "failed at d1_calls_list (0 calls returned)"), L.phoneErrorDetail("GET /api/phone/calls", 0, "")], ["GET /api/phone/calls answered 500: failed at d1_calls_list (0 calls returned)", "GET /api/phone/calls did not answer"]);
t("history line: Phone call or Ligação, with the summary words", [L.phoneHistoryLine({ summary: "Wants a quote &amp; a visit" }, "en"), L.phoneHistoryLine({}, "pt")], [{ label: "Phone call", summary: "Wants a quote & a visit" }, { label: "Ligação", summary: "" }]);

// ---- static rules for the three files ----
const html = read("phone.html"), js = read("phone.js"), css = read("phone.css"), logic = read("phone-logic.js");
const codeOnly = (s) => s.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
for (const [name, src] of [["phone.html", html], ["phone.js", js], ["phone.css", css], ["phone-logic.js", logic]]) {
  t(name + " has no confirm(, alert( or prompt(", /(^|[^A-Za-z0-9_.$])(window\.)?(confirm|alert|prompt)\(/.test(codeOnly(src)), false);
  t(name + " has no outside address", /https?:\/\/|\/\/[a-z0-9.-]+\.[a-z]{2,}\//i.test(codeOnly(src).replace(/<!--[\s\S]*?-->/g, "")), false);
}
const shared = ["bs.css", "mobile.css", "fonts.css", "portal-ui.css", "lead-views.css", "lead-card.css"].map(read).join("\n").toLowerCase();
const hexes = (s) => [...new Set((s.match(/#[0-9a-f]{3,8}\b/gi) || []).map((x) => x.toLowerCase()))];
for (const [name, src] of [["phone.html", html], ["phone.js", js], ["phone.css", css]]) {
  t(name + " uses no hex color that is not already in the shared css", hexes(src).filter((h) => shared.indexOf(h) === -1), []);
}
t("phone.js sets no element style and phone.html has no style attribute or block", [/\.style\b|cssText|setAttribute\(\s*["']style["']/.test(js), /\sstyle\s*=|<style/i.test(html)], [false, false]);
t("phone.html draws no tab bar, no tabs and no pills of its own", /mobile-tab-bar|role="tablist"|portal-group-tab|m-tab\b|nav-pill/.test(html + js), false);
t("phone.html is framed in the portal look (html.portal-ui) and loads only the repo's own files", [/<html[^>]*class="portal-ui"/.test(html), [...html.matchAll(/(?:src|href)="([^"#]+)"/g)].map((m) => m[1]).filter((u) => /^https?:|^\/\//.test(u))], [true, []]);
t("phone.html shows the real logo file", html.indexOf('src="assets/apex-logo-plain.png"') > 0, true);
t("phone.js never writes server words as markup (no innerHTML, no insertAdjacentHTML, no document.write)", /innerHTML|insertAdjacentHTML|document\.write|outerHTML/.test(js), false);
t("phone.js takes the Worker address from the shared apexWorkerBase()", [js.indexOf("apexWorkerBase()") > 0, /workers\.dev/.test(js)], [true, false]);
t("phone.js sends no client_id (the business is the session's)", /client_id/.test(js.replace(/lead_id/g, "")), false);
const used = [...js.matchAll(/\bT\("(\w+)"\)/g)].map((m) => m[1]).concat([...js.matchAll(/T\((\w+)\)/g)].length ? [] : []);
t("every word key phone.js asks for exists in both languages", [...new Set(used)].filter((k) => !(k in L.PHONE_WORDS.en) || !(k in L.PHONE_WORDS.pt)), []);
const chipWords = L.PHONE_CHIPS.map((c) => c.word);
t("every chip word exists in both languages", chipWords.filter((k) => !(k in L.PHONE_WORDS.en) || !(k in L.PHONE_WORDS.pt)), []);
const staticPairs = [...html.matchAll(/<span class="show-pt">([^<]+)<\/span><span class="show-en">([^<]+)<\/span>/g)];
t("phone.html's three fixed texts (loading, the add-on card's title and its line) come in Portuguese and English pairs", staticPairs.length, 3);
t("phone.html has no text outside a pair that a person reads (title tag aside)", html.replace(/<script[\s\S]*?<\/script>|<!--[\s\S]*?-->|<title[\s\S]*?<\/title>/g, "").replace(/<span class="show-(pt|en)">[^<]*<\/span>/g, "").replace(/<[^>]+>/g, "").trim(), "");
t("the 12 hour rule: no 24 hour format call in the three files", /hour12\s*:\s*false|hourCycle|\bh23\b|\bh24\b/.test(html + js + css + logic), false);

// ---- the client portal wires the phone tabs ----
const portal = read("portal.html"), worker = read("worker/phone.mjs");
const gate = /phone:\s*\[([^\]]*)\]/.exec(portal), wk = /PHONE_TEST_CLIENTS = \[([^\]]*)\]/.exec(worker);
t("the portal's phone business list equals the Worker's list", [gate && gate[1].replace(/\s/g, ""), gate && gate[1].replace(/\s/g, "") === (wk && wk[1].replace(/\s/g, ""))], ["\"test-client-temp-001\"", true]);
t("the portal has a Phone dock group holding Calls then Settings, after Agenda", /key: "grp-agenda"[\s\S]{0,400}key: "grp-phone"[^\n]*tabs: \["phonecalls", "phonesettings"\]/.test(portal), true);
t("the phone tabs show only while the add-on is on, Settings for the owner alone", [/PHONE_FRAMES\[t\.tab\][\s\S]{0,200}window\.PORTAL_PHONE_ON !== true/.test(portal), /phonesettings" && \(isSeller\(\) \|\| isStaffSession\(\) \|\| isPartnerSession\(\)\)/.test(portal)], [true, true]);
t("a salesperson's tab list is unchanged (no phone tab in phase 1; the Worker still scopes their calls)", /SELLER_TABS = \[[^\]]*phone/.test(portal), false);
t("the add-on check is only made for the business in the list (no request for any other business)", /function phoneAddonLoad\(\)[\s\S]{0,300}PORTAL_TAB_GATES\.phone\.indexOf\(clientId\) === -1\) \{ return; \}/.test(portal), true);
t("the portal has the two empty panels the tabs show in", [portal.indexOf('id="tabPhonecalls"') > 0, portal.indexOf('id="tabPhonesettings"') > 0, portal.indexOf('"Phonecalls", "Phonesettings"') > 0], [true, true, true]);
t("nav.js has a phone icon in the same style", /type === "phone"[\s\S]{0,120}<path d="M22 16\.92/.test(read("nav.js")), true);
t("the portal loads phone-logic.js before lead-card.js", portal.indexOf("phone-logic.js") > 0 && portal.indexOf("phone-logic.js") < portal.indexOf("lead-card.js"), true);

// ---- F7, F8, F10 ----
t("F7 the Promised line shows a stored time as MM/DD/YYYY and 12 hour time in the business's zone, and leaves plain words alone", [L.phonePromisedText("2027-03-29 18:00:00", "America/New_York"), L.phonePromisedText("2027-03-29T18:00:00Z", "America/New_York"), L.phonePromisedText("tomorrow morning", "America/New_York"), L.phonePromisedText(null, "x")], ["03/29/2027 2:00 PM", "03/29/2027 2:00 PM", "tomorrow morning", ""]);
t("F7 phone.js passes the promised value through that function", js.indexOf('phonePromisedText(c.callback_promised_for, st.tz)') > 0, true);
t("F8 a failed customer lookup is never shown as a new caller, in both languages", [L.phoneCallerLine({ lead_match: "lookup_failed", caller_last4: "4117" }, "en"), L.phoneCallerLine({ lead_match: "lookup_failed", caller_last4: "4117" }, "pt")], ["Caller ending 4117 (customer lookup failed)", "Quem ligou, final 4117 (busca do cliente falhou)"]);
// ---- the customer card: no request while the add-on is off ----
{
  const lc = read("lead-card.js");
  const a = lc.indexOf("var gmLcPhoneCalls"), b = lc.indexOf("function gmLcRecentContactsHtml(lead)");
  t("lead-card.js has the phone history block", [a > 0, b > a], [true, true]);
  const block = lc.slice(a, b);
  t("lead-card.js phone block writes no style and names no client_id", [/style\s*=|\.style\./.test(block), /client_id/.test(block)], [false, false]);
  const run = async (on) => {
    const requests = [];
    const ctx = {
      window: { PORTAL_PHONE_ON: on }, console: { log: (m) => requests.push("LOG " + m) }, encodeURIComponent, Promise, JSON,
      apiFetch: (path) => { requests.push(path); return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ calls: [{ started_at: "2027-01-05 19:35:00", summary: "Wants a quote" }] }) }); },
      gmRenderLeadHistory: () => { requests.push("RENDER"); }, escHtml: (s) => String(s), gmT: (p, e) => e, isEn: () => true, formatDateTimeUTC: (s) => "01/05/2027 2:35 PM", phoneHistoryLine: L.phoneHistoryLine, typeof: undefined
    };
    vm.createContext(ctx);
    vm.runInContext(block, ctx);
    ctx.gmLcPhoneLoad("lead-1");
    await new Promise((r) => setTimeout(r, 20));
    return { requests, html: ctx.gmLcPhoneHistoryHtml("lead-1") };
  };
  const off = await run(false);
  t("with the add-on off, no request is made and nothing shows", [off.requests, off.html], [[], ""]);
  const on = await run(true);
  t("with the add-on on, one request for that customer's calls and a Phone call line", [on.requests[0], on.html.indexOf("Phone call") > 0, on.html.indexOf("Wants a quote") > 0, on.html.indexOf("01/05/2027 2:35 PM") > 0], ["/api/phone/calls?lead_id=lead-1&limit=5", true, true, true]);
  const failing = async () => {
    const out = [];
    const ctx = { window: { PORTAL_PHONE_ON: true }, console: { log: (m) => out.push(m) }, encodeURIComponent, Promise, JSON,
      apiFetch: () => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ error: "failed at d1_calls_list (0 calls returned)" }) }),
      gmRenderLeadHistory: () => {}, escHtml: (s) => String(s), gmT: (p, e) => e, isEn: () => true, formatDateTimeUTC: () => "", phoneHistoryLine: L.phoneHistoryLine };
    vm.createContext(ctx); vm.runInContext(block, ctx);
    ctx.gmLcPhoneLoad("lead-2");
    await new Promise((r) => setTimeout(r, 20));
    return { out, html: ctx.gmLcPhoneHistoryHtml("lead-2") };
  };
  const bad = await failing();
  t("a failed request is written to the console with the call, the status and the count, and the card says so", [bad.out[0].indexOf("answered 500") > 0, bad.out[0].indexOf("0 calls shown") > 0, bad.html.indexOf("did not load") > 0], [true, true, true]);
  const gmjs = read("gm.js");
  t("the existing history list adds the phone lines and stays the same with the add-on off", [gmjs.indexOf("gmLcPhoneHistoryHtml(leadId)") > 0, gmjs.indexOf("!events.length && !phoneHtml") > 0], [true, true]);
}

// ---- the real page script, run in the repo's small DOM with a made up Worker ----
async function runPage(view, lang, routes, opts) {
  opts = opts || {};
  const body = html.slice(html.indexOf("<body"), html.lastIndexOf("</body>")).replace(/<script[\s\S]*?<\/script>/g, "").replace(/^<body[^>]*>/, "");
  const document = makeDocument(body);
  const sent = [];
  const fetchFn = (url, o) => {
    const path = String(url).replace("https://w.example", "");
    const key = ((o && o.method) || "GET") + " " + path.split("?")[0];
    sent.push({ key, path, body: o && o.body ? JSON.parse(o.body) : null });
    const r = routes[key] ? routes[key](path, o) : { status: 404, body: { error: "no route " + key } };
    return Promise.resolve({ ok: r.status >= 200 && r.status < 300, status: r.status, json: () => Promise.resolve(r.body) });
  };
  const win = { location: { search: "?portal=1&view=" + view + "&lang=" + lang, origin: "https://p.example" }, addEventListener() {}, localStorage: { getItem: () => (opts.noToken ? null : "fake-token"), setItem() {} }, setTimeout, clearTimeout };
  win.parent = win;
  const ctx = { window: win, document, console: { log: (m) => (opts.logs || []).push(m) }, fetch: fetchFn, apexWorkerBase: () => "https://w.example", Intl, Date, Object, Array, String, Number, JSON, Math, RegExp, Promise, isNaN, parseInt, encodeURIComponent, setTimeout, clearTimeout };
  vm.createContext(ctx);
  vm.runInContext(logic, ctx);
  vm.runInContext(js, ctx);
  await new Promise((r) => setTimeout(r, 30));
  return { document, sent, ctx, text: (id) => document.getElementById(id).textContent, click: (el) => { (el.listeners.click || []).forEach((f) => f({})); } };
}
const settingsOn = { addon_on: 1, answering_on: 1, work_hours: { days: [1, 2, 3, 4, 5], start: "08:00", end: "17:00" }, ring_outside_hours: 0, rings_in_hours: 2, rings_after_hours: 1, languages: ["en", "pt"], audio_keep_days: 90, transcript_keep_days: 365, monthly_minutes_cap: 250, overage_limit_cents: 2000, daily_call_cap: 40, show_number_badge: 0, number_role: "test", allowlist: ["+14075550142"], minutes_used: 212, hand: "right" };
const callList = { calls: [
  { id: "c1", started_at: "2027-01-05 19:35:00", duration_sec: 180, name_snap: "Maria Silva", stage_snap: "Contract", town_snap: "Tampa", lead_match: "one", test: 1, needs_you: 1, summary: "Wants a quote &amp; a visit", caller_last4: "0142" },
  { id: "c2", started_at: "2027-01-05 15:10:00", duration_sec: 20, name_snap: null, lead_match: "none", test: 1, needs_you: 0, caller_last4: "4117" },
  { id: "c3", started_at: "2027-01-05 05:05:00", duration_sec: 0, lead_match: "private", test: 1, needs_you: 0, caller_last4: "" }
], count: 3, next_cursor: null, tz: "America/New_York" };
const detail = { call: { id: "c1", started_at: "2027-01-05 19:35:00", duration_sec: 180, from_e164: "+14075550142", lead_id: "L1", lead_match: "one", name_snap: "Maria Silva", stage_snap: "Contract", town_snap: "Tampa", test: 1, can_flag: true, summary: null, their_words: null }, tz: "America/New_York" };
{
  const en = await runPage("calls", "en", { "GET /api/phone/settings": () => ({ status: 200, body: settingsOn }), "GET /api/phone/calls": () => ({ status: 200, body: callList }), "GET /api/phone/calls/c1": () => ({ status: 200, body: detail }) });
  const list = en.text("phList");
  t("page: the title and the chips in English", [en.text("phTitle"), en.text("phChips")], ["Calls", "AllNeeds youAI answeredVoicemailNew leadsSpam"]);
  t("page: rows show the caller line, the badge, the summary, the 12 hour time and the length", [list.indexOf("Maria Silva \u00b7 Contract \u00b7 Tampa") >= 0, list.indexOf("Test call") >= 0, list.indexOf("Wants a quote & a visit") >= 0, list.indexOf("2:35 PM") >= 0, list.indexOf("3 min") >= 0], [true, true, true, true, true]);
  t("page: an unknown caller and a private number", [list.indexOf("New caller \u00b7 4117") >= 0, list.indexOf("Private number") >= 0, list.indexOf("12:05 AM") >= 0], [true, true, true]);
  t("page: the groups Needs you and Handled, with counts", [list.indexOf("Needs you1") >= 0, list.indexOf("Handled2") >= 0], [true, true]);
  t("page: the add-on card is hidden and the calls are shown", [en.document.getElementById("phAddonOff").hidden, en.document.getElementById("phCalls").hidden], [true, false]);
  t("page: the first request is the add-on check, then the list with a limit (no client_id)", [en.sent[0].key, en.sent[1].path, /client_id/.test(JSON.stringify(en.sent))], ["GET /api/phone/settings", "/api/phone/calls?limit=50", false]);
  const chip = en.document.getElementById("phChips").querySelectorAll("button")[1];
  en.click(chip);
  await new Promise((r) => setTimeout(r, 20));
  t("page: a chip asks the Worker for that filter", en.sent[en.sent.length - 1].path, "/api/phone/calls?group=needs&limit=50");
  const row = en.document.getElementById("phList").querySelectorAll(".lv-row-main")[0];
  en.click(row);
  await new Promise((r) => setTimeout(r, 20));
  const sheet = en.text("phSheetCard");
  t("page: the call sheet shows the words, the buttons and the line under them", [en.document.getElementById("phSheet").hidden, ["Summary", "What they want", "Name and address", "Call back from my phone", "Text with template", "Play call", "Not available yet", "What did they say?", "Mark spam", "Not a customer", "The call and text open your own phone. Your number shows, not the business line."].filter((w) => sheet.indexOf(w) === -1)], [false, []]);
  t("page: the sheet shows the name and the town only, and the time in the business's zone", [sheet.indexOf("Maria Silva \u00b7 Tampa") >= 0, sheet.indexOf("01/05/2027") >= 0 && sheet.indexOf("2:35 PM") >= 0], [true, true]);
  const links = en.document.getElementById("phSheetCard").querySelectorAll("a");
  t("page: Call back is a tel: link to the caller, and the text goes to your own phone", [links.map((a) => a.getAttribute("href"))], [["tel:+14075550142", "sms:+14075550142"]]);
  const play = en.document.getElementById("phSheetCard").querySelectorAll("button").filter((b) => b.textContent.indexOf("Play call") === 0)[0];
  t("page: Play call is turned off with the reason, never a dead button", [play.hasAttribute("disabled"), play.textContent], [true, "Play call \u00b7 Not available yet"]);
  // What did they say?
  const said = en.document.getElementById("phSheetCard").querySelectorAll("button").filter((b) => b.textContent === "What did they say?")[0];
  en.click(said);
  const ta = en.document.getElementById("phSheetCard").querySelector("textarea");
  t("page: the what did they say sheet asks for their words first", [!!ta, en.text("phSheetCard").indexOf("Write what the caller told you") >= 0], [true, true]);
  ta.value = "Call me Friday\nabout the roof";
  en.click(en.document.getElementById("phSheetCard").querySelectorAll("button").filter((b) => b.textContent === "Save")[0]);
  await new Promise((r) => setTimeout(r, 20));
  t("page: saving posts outcome and their_words for that call only", en.sent.filter((x) => x.key === "POST /api/phone/calls/c1/outcome").map((x) => x.body), [{ outcome: "Call me Friday", their_words: "Call me Friday\nabout the roof" }]);
}
{
  const pt = await runPage("calls", "pt", { "GET /api/phone/settings": () => ({ status: 200, body: settingsOn }), "GET /api/phone/calls": () => ({ status: 200, body: callList }) });
  t("page: Portuguese title, chips, groups and badge", [pt.text("phTitle"), pt.text("phChips").indexOf("Precisa de você") > 0, pt.text("phList").indexOf("Resolvidas") > 0, pt.text("phList").indexOf("Chamada de teste") > 0, pt.text("phList").indexOf("Novo contato \u00b7 4117") > 0], ["Chamadas", true, true, true, true]);
  const none = await runPage("calls", "pt", { "GET /api/phone/settings": () => ({ status: 200, body: settingsOn }), "GET /api/phone/calls": () => ({ status: 200, body: { calls: [], count: 0, message: "0 calls came back." } }) });
  t("page: an empty list says what to do, in Portuguese", none.text("phList"), "Nenhuma chamada ainda. Ligue para o número do seu negócio para testar.");
}
{
  const logs = [];
  const bad = await runPage("calls", "en", { "GET /api/phone/settings": () => ({ status: 200, body: settingsOn }), "GET /api/phone/calls": () => ({ status: 500, body: { error: "GET /api/phone/calls failed at d1_calls_list: boom (asked group=all, limit=50, 0 calls returned)." } }) }, { logs });
  const txt = bad.text("phList");
  t("page: a failed list says which call failed, what came back and how many", [txt.indexOf("Calls did not load.") >= 0, txt.indexOf("GET /api/phone/calls answered 500") >= 0, txt.indexOf("d1_calls_list") >= 0, txt.indexOf("0 calls returned") >= 0, txt.indexOf("Try again") >= 0], [true, true, true, true, true]);
  t("page: ... and the same is written to the console", logs.some((l) => l.indexOf("GET /api/phone/calls failed: 500") >= 0), true);
  const off = await runPage("calls", "en", { "GET /api/phone/settings": () => ({ status: 200, body: { addon_on: 0 } }) });
  t("page: with the add-on off only the Add phone answering card shows, and no call is asked for", [off.document.getElementById("phAddonOff").hidden, off.text("phAddonOff").indexOf("Ask Apex to turn this on") >= 0, off.sent.length], [false, true, 1]);
  const nosign = await runPage("calls", "en", {}, { noToken: true });
  t("page: no sign in token says so and makes no request", [nosign.text("phCalls").indexOf("You are not signed in") >= 0, nosign.sent.length], [true, 0]);
  const failSettings = await runPage("settings", "en", { "GET /api/phone/settings": () => ({ status: 500, body: { error: "GET /api/phone/settings failed at d1_settings_read: boom (0 settings rows returned)." } }) });
  t("page: a failed settings read names the call and the count", [failSettings.text("phCalls").indexOf("d1_settings_read") >= 0, failSettings.text("phCalls").indexOf("0 settings rows returned") >= 0], [true, true]);
}
{
  const se = await runPage("settings", "en", { "GET /api/phone/settings": () => ({ status: 200, body: settingsOn }), "PUT /api/phone/settings": () => ({ status: 200, body: { ok: true } }) });
  const txt = se.text("phSettings");
  t("page: settings show the approved rows and words", ["Phone answering", "On", "Off", "Work hours", "Mon to Fri \u00b7 8:00 AM to 5:00 PM", "Ring my phone after hours", "Keep call sound", "90 days", "Test numbers allowed", "+ Add", "Minutes this month", "212 / 250", "85%. Warning sent at 80%.", "Spend limit over the plan", "$20.00"].filter((w) => txt.indexOf(w) === -1), []);
  t("page: the test number list shows the number and a remove button", [txt.indexOf("+14075550142") >= 0, se.document.getElementById("phSettings").querySelectorAll(".ph-tag button").length], [true, 1]);
  t("page: the title is Phone settings", se.text("phTitle"), "Phone settings");
  const off = se.document.getElementById("phSettings").querySelectorAll(".ph-seg button").filter((b) => b.textContent === "Off")[0];
  se.click(off);
  await new Promise((r) => setTimeout(r, 20));
  t("page: the Phone answering switch sends that one field", se.sent.filter((x) => x.key === "PUT /api/phone/settings").map((x) => x.body)[0], { answering_on: 0 });
  const biz = await runPage("settings", "pt", { "GET /api/phone/settings": () => ({ status: 200, body: Object.assign({}, settingsOn, { number_role: "business" }) }) });
  t("page: a business number shows no test number list; Portuguese words", [biz.text("phSettings").indexOf("Números de teste permitidos") === -1, biz.text("phSettings").indexOf("Atendimento") >= 0, biz.text("phSettings").indexOf("Seg a Sex \u00b7 8:00 AM às 5:00 PM") >= 0, biz.text("phTitle")], [true, true, true, "Ajustes do telefone"]);
  const fail = await runPage("settings", "en", { "GET /api/phone/settings": () => ({ status: 200, body: settingsOn }), "PUT /api/phone/settings": () => ({ status: 400, body: { error: "PUT /api/phone/settings: rings_in_hours must be a whole number from 0 to 5 (0 settings rows changed)." } }) });
  fail.click(fail.document.getElementById("phSettings").querySelectorAll(".ph-seg button").filter((b) => b.textContent === "Off")[0]);
  await new Promise((r) => setTimeout(r, 20));
  const msg = fail.document.getElementById("phSettings").querySelector(".ph-msg").textContent;
  t("page: a refused save says so, with the call, the status and the reason", [msg.indexOf("Could not save.") >= 0, msg.indexOf("PUT /api/phone/settings answered 400") >= 0, msg.indexOf("0 settings rows changed") >= 0], [true, true, true]);
}

{
  const se = await runPage("settings", "en", { "GET /api/phone/settings": () => ({ status: 200, body: settingsOn }) });
  const rows = se.document.getElementById("phSettings").querySelectorAll(".ph-srow");
  const find = (w) => rows.filter((r) => r.textContent.indexOf(w) === 0)[0];
  t("F10 ring, sound, transcript and ring count rows say Not available yet and have no control", ["Ring my phone after hours", "Keep call sound", "Keep transcripts", "Rings in work hours", "Rings after hours"].map((w) => { const r = find(w); return [r.textContent.indexOf("Not available yet") !== -1, r.querySelectorAll("select").length + r.querySelectorAll(".ph-seg").length]; }), [[true, 0], [true, 0], [true, 0], [true, 0], [true, 0]]);
  t("F10 the row still shows the saved value as a line under its name", [find("Keep call sound").textContent.indexOf("90 days") !== -1, find("Keep transcripts").textContent.indexOf("365 days") !== -1], [true, true]);
  t("F10 the settings that do work keep their controls (answering, spend limit)", [find("Phone answering").querySelectorAll(".ph-seg").length, find("Spend limit").querySelectorAll("input").length], [1, 1]);
}
console.log("\n" + passes + " passed, " + fails + " failed");
process.exit(fails ? 1 : 0);
