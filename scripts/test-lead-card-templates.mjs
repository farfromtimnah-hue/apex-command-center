// Lead card redesign, phase 3: the template screens' logic, run against the real text-templates.js, lead-card.js and
// lead-card-templates.js in a sandbox: the exact text and recipient of every link for both people of a couple, the
// seller view, the contact row written by every send, the suggested answer, the empty and error states, the editor
// checks, and the contact card and booking sheets pointed at the selected person.
//
//   node scripts/test-lead-card-templates.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const read = (f) => readFileSync(new URL(f, root), "utf8");
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + " got " + JSON.stringify(actual)));
};
const has = (label, hay, needle) => t(label, String(hay).includes(needle), true);
const hasNot = (label, hay, needle) => t(label, String(hay).includes(needle), false);

function load(opts) {
  opts = opts || {};
  const log = { outreach: [], api: [], toasts: [] };
  const els = {};
  const ctx = {
    console: { log: console.log, error: () => {} }, Date, Math, JSON, Object, Array, String, Number, RegExp, parseInt, parseFloat, isNaN, encodeURIComponent, Promise,
    setTimeout, clearTimeout, navigator: { userAgent: opts.ua || "Mozilla/5.0 (Linux; Android 14)" },
    document: { documentElement: { classList: { contains: (c) => c === "portal-ui" } }, querySelector: (q) => els[q] || null, getElementById: (id) => els[id] || null, createElement: () => ({ classList: { add() {} }, setAttribute() {} }) },
    location: { search: "" }, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    isEn: () => opts.en !== false,
    escHtml: (s) => String(s === null || s === undefined ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    formatDate: (s) => s, formatDateTime: (s) => s, fmtNum: (n) => String(n),
    gmLeadAddressLine: () => "", gmStageLabel: (k) => k, gmLostReasonLabel: (k) => k,
    gmObjectionLabel: (k) => k, gmCostsHidden: () => false, gmIsSeller: () => !!opts.seller, gmRelativeAge: () => "yesterday",
    gmFmtPhone: (x) => "FMT" + x, gmIcon: (n) => "<svg data-i=\"" + n + "\"></svg>",
    gmWaDigits: (tel) => { const d = String(tel || "").replace(/\D/g, ""); return d.length === 10 ? "1" + d : d; },
    gmApi: (path, o) => { log.api.push([path, o && o.method || "GET", o && o.body]); return opts.apiReply ? opts.apiReply(path, o) : Promise.resolve({}); },
    gmToast: (m) => log.toasts.push(m), gmSheetOpen: () => {}, gmSheetClose: () => {},
    gmLogOutreach: (m, who) => log.outreach.push([m, who]),
    gmBkLeadState: opts.bk || {}, gmDocMessages: { settings_lite: { sender_first_name: "Maria", legal_name: "Test Co" } },
    gmDocMsgLoad: () => Promise.resolve({}),
    gmDocSenderVars: () => ({ seller_name: "Maria", business_name: "Test Co" }),
    GM_TPL_OBJECTIONS_UNUSED: 1,
    clientId: "c1"
  };
  ctx.window = ctx;
  ctx.__els = els; ctx.__log = log;
  vm.createContext(ctx);
  vm.runInContext("function gmT(pt, en) { return isEn() ? en : pt; }", ctx);
  vm.runInContext(read("text-templates.js"), ctx);
  vm.runInContext(read("lead-card.js"), ctx);
  vm.runInContext(read("lead-card-templates.js"), ctx);
  ctx.gmLcPreviewOn = opts.preview !== false;   // the new card is on for this browser (?leadcard=2)
  vm.runInContext("GM_LEAD_CARD_V2 = " + (opts.preview !== false ? "true" : "false") + ";", ctx);   // the shipped flag is true; "the new card off" means the flag false too
  return ctx;
}

const tpl = (o) => Object.assign({ id: "t1", title: "Check in", group_name: "Follow-up", body_en: null, body_pt: null, body_es: null, objection_key: null, favorite: 0, archived: 0 }, o);
const couple = { id: "L1", cliente: "Camila Lima", telefone: "(813) 555-0142", is_couple: 1, spouse_name: "Marcos", spouse_phone: "(813) 555-0199", default_contact: "primary",
  servico: "Roof repair", lang_primary: "en", lang_spouse: "pt", pref_method_spouse: "whatsapp", estagio: "contato_feito" };
const hello = tpl({ id: "t1", body_en: "Hi {name}, it's {seller} from {company}. Still need help with {service}?", body_pt: "Oi {name}, aqui é {seller} da {company}. Ainda precisa de ajuda com {service}?" });

// ── both people of a couple: exact text and recipient ───────────────────
{
  const c = load();
  const a = c.gmTplPlan(hello, couple, "primary");
  t("primary: the text is merged in the person's language (English)", a.text, "Hi Camila, it's Maria from Test Co. Still need help with Roof repair?");
  t("primary: the Text link goes to her number with the text", a.hrefText, "sms:8135550142?body=" + encodeURIComponent(a.text));
  t("primary: the WhatsApp link goes to her number with the text", a.hrefWa, "https://wa.me/18135550142?text=" + encodeURIComponent(a.text));
  t("primary: the contact row is written for 'Camila'", a.to, "Camila");
  const b = c.gmTplPlan(hello, couple, "spouse");
  t("spouse: the text is in HIS language (Portuguese) and his name", b.text, "Oi Marcos, aqui é Maria da Test Co. Ainda precisa de ajuda com Roof repair?");
  t("spouse: the Text link goes to his number", b.hrefText, "sms:8135550199?body=" + encodeURIComponent(b.text));
  t("spouse: the WhatsApp link goes to his number", b.hrefWa, "https://wa.me/18135550199?text=" + encodeURIComponent(b.text));
  t("spouse: the contact row is written for 'Marcos'", b.to, "Marcos");
  t("spouse prefers WhatsApp", b.pref, "whatsapp");
  const iph = load({ ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)" });
  t("on an iPhone the sms body separator is &", iph.gmTplPlan(hello, couple, "spouse").hrefText.startsWith("sms:8135550199&body="), true);
}
{
  const c = load();
  const solo = { id: "L2", cliente: "Ana Souza", telefone: "(813) 555-0100", servico: "", lang_primary: "pt" };
  const p = c.gmTplPlan(hello, solo, "primary");
  t("one person: no 'To' name is written on the contact row", p.to, "");
  t("one person with no service: the sentence closes up and the lead language is used", p.text, "Oi Ana, aqui é Maria da Test Co. Ainda precisa de ajuda com?");
  const noPhone = c.gmTplPlan(hello, { id: "L3", cliente: "Ana Souza" }, "primary");
  t("no phone: no links and the buttons are off", [noPhone.hrefText, noPhone.hrefWa, noPhone.hasPhone], ["", "", false]);
  const onlyEn = c.gmTplPlan(tpl({ body_en: "Hi {name}" }), { id: "L4", cliente: "Ana", telefone: "8135550100", lang_primary: "pt" }, "primary");
  t("Portuguese person, only an English body: falls back to English", [onlyEn.lang, onlyEn.text], ["en", "Hi Ana"]);
}

// ── {link}: only where the business has booking ─────────────────────────
{
  const withLink = tpl({ id: "t9", body_en: "Hi {name}. Pick a time here: {link}" });
  const off = load({ bk: { L1: { enabled: false, language: "en", request: null } } });
  const a = off.gmTplPlan(withLink, couple, "primary");
  t("no booking: the sentence with {link} is left out and nothing waits", [a.text, a.pending, a.usesLink], ["Hi Camila.", false, false]);
  const wait = load({ bk: { L1: { enabled: true, language: "en", request: null } } });
  const b = wait.gmTplPlan(withLink, couple, "primary");
  t("booking on but the link is not made yet: the buttons wait", [b.pending, b.usesLink], [true, false]);
  const on = load({ bk: { L1: { enabled: true, language: "en", request: { status: "waiting", url: "https://doc.test/book/abc" } } } });
  const c2 = on.gmTplPlan(withLink, couple, "primary");
  t("booking on and a link exists: it is in the text", [c2.text, c2.pending, c2.usesLink], ["Hi Camila. Pick a time here: https://doc.test/book/abc", false, true]);
  const dead = load({ bk: { L1: { enabled: true, language: "en", request: { status: "cancelled", url: "https://doc.test/book/old" } } } });
  t("an old cancelled link is never reused", dead.gmTplPlan(withLink, couple, "primary").text, "Hi Camila.");
  const noBk = load({});
  t("booking state not loaded yet: the sentence is left out, nothing waits", [noBk.gmTplPlan(withLink, couple, "primary").text, noBk.gmTplPlan(withLink, couple, "primary").pending], ["Hi Camila.", false]);
  const biz = load({ bk: { L5: { enabled: false, language: "pt", request: null } } });
  const plain = { id: "L5", cliente: "Ana", telefone: "8135550100" };
  t("no person or lead language: the business language is used", biz.gmTplPlan(hello, plain, "primary").lang, "pt");
}

// ── every send writes a contact row, like Call, Text and WhatsApp ──────
{
  const c = load();
  c.gmDetailLead = couple;
  c.gmTplState = { clientId: "c1", list: [hello], loading: false, failed: "" };
  c.gmLcSelLead = "L1"; c.gmLcSel = "spouse";
  c.gmTplSent("t1", "text");
  c.gmTplSent("t1", "whatsapp");
  t("Text writes a 'Text message' row for the selected person", c.__log.outreach[0], ["Text message", "Marcos"]);
  t("WhatsApp writes a 'WhatsApp' row for the selected person", c.__log.outreach[1], ["WhatsApp", "Marcos"]);
  c.gmLcSel = ""; c.gmLcSelLead = "";
  c.gmTplSent("t1", "text");
  t("with nobody picked it goes to the default person", c.__log.outreach[2], ["Text message", "Camila"]);
  c.gmTplSent("nope", "text");
  t("an unknown template writes nothing", c.__log.outreach.length, 3);
  t("a template with no {link} does not touch the booking request", c.__log.api.some((x) => /booking-sent/.test(x[0])), false);
}
{
  const withLink = tpl({ id: "t9", body_en: "Hi {name}. Pick a time here: {link}" });
  const c = load({ bk: { L1: { enabled: true, language: "en", request: { status: "waiting", url: "https://doc.test/book/abc" } } } });
  c.gmDetailLead = couple;
  c.gmTplState = { clientId: "c1", list: [withLink], loading: false, failed: "" };
  c.gmTplSent("t9", "text");
  t("a template that carries the booking link marks the link as sent", c.__log.api.map((x) => x[0]), ["leads/L1/booking-sent"]);
  c.gmBkLeadState = {};   // the booking state is read again after a send; the link must still be in the next text
  t("while the booking state is being read again the link is still used", c.gmTplPlan(withLink, couple, "primary").text, "Hi Camila. Pick a time here: https://doc.test/book/abc");
}

// ── rows: stars, seller view, disabled buttons ──────────────────────────
{
  const owner = load();
  const seller = load({ seller: true });
  const fav = tpl({ id: "t2", favorite: 1, body_en: "x" });
  has("owner: the star is a button that can be pressed", owner.gmTplStarHtml(fav), "<button");
  has("owner: a favorite star says pressed", owner.gmTplStarHtml(fav), 'aria-pressed="true"');
  hasNot("seller: the star is not a button", seller.gmTplStarHtml(fav), "<button");
  has("seller: the star still shows", seller.gmTplStarHtml(fav), "lc-on");
  t("seller: the Settings card is not drawn", seller.gmTplSettingsHtml(), "");
  has("owner: the Settings card is drawn", owner.gmTplSettingsHtml(), "Text templates");
  const row = owner.gmTplRowHtml(hello, couple, "primary", true);
  has("the row has a Text button with the sms link", row, 'href="sms:8135550142?body=');
  has("the row has a WhatsApp button with the wa.me link", row, 'href="https://wa.me/18135550142?text=');
  has("the WhatsApp link opens in its own tab without giving the page away", row, 'target="_blank" rel="noopener"');
  const noPhone = owner.gmTplRowHtml(hello, { id: "L3", cliente: "Ana" }, "primary", false);
  hasNot("no phone: no link on the buttons", noPhone, "href=");
  has("no phone: the buttons say so to a screen reader", noPhone, 'aria-disabled="true"');
  const evil = owner.gmTplRowHtml(tpl({ id: "t3", title: "<img src=x onerror=1>", body_en: "<b>{name}</b>" }), couple, "primary", true);
  hasNot("a title or body with markup is escaped", evil, "<img");
}

// ── states: loading, error, empty ──────────────────────────────────────
{
  const owner = load(), seller = load({ seller: true });
  has("loading", owner.gmTplStateHtml(), "Loading templates");
  owner.gmTplState = { clientId: "c1", list: [], loading: false, failed: "" };
  seller.gmTplState = { clientId: "c1", list: [], loading: false, failed: "" };
  has("empty (owner): the spec wording", owner.gmTplStateHtml(), "No templates yet. Add one in Settings.");
  has("empty (owner): a way to open Settings", owner.gmTplStateHtml(), "gmTplOpenSettings()");
  has("empty (seller): the same sentence", seller.gmTplStateHtml(), "No templates yet. Add one in Settings.");
  hasNot("empty (seller): no Settings button", seller.gmTplStateHtml(), "gmTplOpenSettings");
  owner.gmTplState = { clientId: "c1", list: null, loading: false, failed: "Forbidden" };
  has("error: says so and offers Try again", owner.gmTplStateHtml(), "Try again");
  owner.gmTplState = { clientId: "c1", list: [hello], loading: false, failed: "" };
  t("with templates there is no state banner", owner.gmTplStateHtml(), "");
}
{
  const pt = load({ en: false });
  pt.gmTplState = { clientId: "c1", list: [], loading: false, failed: "" };
  has("empty in Portuguese keeps the accents", pt.gmTplStateHtml(), "Nenhum modelo ainda. Adicione um em Ajustes.");
}

// ── Quick texts: favorites, suggested answer ─────────────────────────────
{
  const c = load();
  const star = tpl({ id: "t1", title: "Check in", favorite: 1, body_en: "Hi {name}" });
  const other = tpl({ id: "t2", title: "Not starred", body_en: "Yo {name}" });
  const price = tpl({ id: "t3", title: "Price answer", objection_key: "too_expensive", body_en: "About price, {name}" });
  c.gmTplState = { clientId: "c1", list: [star, other, price], loading: false, failed: "" };
  c.gmDetailLead = couple;
  const body = c.gmTplQuickBodyHtml(couple, "primary");
  has("Quick texts shows the starred template", body, "Check in");
  hasNot("Quick texts hides a template that is not starred", body, "Not starred");
  hasNot("no objection logged: no suggested answer", body, "Suggested answer");
  c.gmLcSignals = { L1: { events: [], files: [], contacts: [{ objection: "Too expensive", logged_at: "2026-12-01 10:00:00" }], contracts: [], review: null, loaded: {}, failed: {} } };
  const withObj = c.gmTplQuickBodyHtml(couple, "primary");
  has("an objection is logged and a template is keyed to it: Suggested answer", withObj, "Suggested answer");
  t("the suggested answer comes first", withObj.indexOf("Price answer") < withObj.indexOf("Check in"), true);
  c.gmLcSignals.L1.contacts = [{ objection: "Getting other quotes", logged_at: "2026-12-01 10:00:00" }];
  hasNot("an objection with no template keyed to it shows nothing extra", c.gmTplQuickBodyHtml(couple, "primary"), "Suggested answer");
  t("Quick texts starts folded", c.gmTplQuickHtml(couple).includes(" hidden>") && c.gmTplQuickHtml(couple).includes('aria-expanded="false"'), true);
  has("the summary counts the favorites", c.gmTplQuickSummary(couple), "1 favorite.");
  has("Quick texts offers the whole library", body, "gmLcTemplatesOpen()");
}

// ── the editor ───────────────────────────────────────────────────────────
{
  const c = load();
  const ok = { title: "T", group: "", objection: "", body: { en: "x", pt: "", es: "" } };
  t("a good draft has no errors", c.gmTplValidate(ok), {});
  t("no title", Object.keys(c.gmTplValidate(Object.assign({}, ok, { title: "  " }))), ["title"]);
  t("no text in any language", Object.keys(c.gmTplValidate(Object.assign({}, ok, { body: { en: "", pt: " ", es: "" } }))), ["body_en"]);
  t("a title over 80 characters", Object.keys(c.gmTplValidate(Object.assign({}, ok, { title: "a".repeat(81) }))), ["title"]);
  t("a body over 600 characters", Object.keys(c.gmTplValidate(Object.assign({}, ok, { body: { en: "x", pt: "a".repeat(601), es: "" } }))), ["body_pt"]);
  t("a group over 60 characters", Object.keys(c.gmTplValidate(Object.assign({}, ok, { group: "g".repeat(61) }))), ["group"]);
  c.gmTplState = { clientId: "c1", list: [tpl({ id: "a", title: "B", group_name: "Z" }), tpl({ id: "b", title: "A", group_name: "Z" }), tpl({ id: "c", title: "C", group_name: "A" })], loading: false, failed: "" };
  c.gmTplStore(tpl({ id: "d", title: "A", group_name: "A" }));
  t("a saved template goes into the list in group then title order", c.gmTplState.list.map((x) => x.id), ["d", "c", "b", "a"]);
  c.gmTplStore(tpl({ id: "d", title: "A", group_name: "A", archived: 1 }));
  t("an archived template leaves the list", c.gmTplState.list.map((x) => x.id), ["c", "b", "a"]);
}

// ── the contact card and booking sheets, pointed at the selected person ───
function fakeSheet(extra) {
  const mk = (cls) => ({ attrs: { href: "old" }, cls: [cls], classList: { add(c) { this.owner.cls.push(c); }, owner: null }, onclick: "orig",
    setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } });
  const sms = mk("sms"), wa = mk("wa"); sms.classList.owner = sms; wa.classList.owner = wa;
  const strong = { textContent: "old" }, prev = { textContent: "old msg" };
  const section = { firstChild: null, inserted: [], insertBefore(n) { this.inserted.push(n.textContent); } };
  const body = { querySelector: (q) => ({ "a.gm-contact-btn.gm-sms": sms, "a.gm-contact-btn.gm-wa": wa, ".gm-derived-note strong": strong, ".gm-sheet-section": section, "p.gm-derived-note.u-ws-pre-wrap": prev }[q] || null) };
  return { sms, wa, strong, prev, section, body };
}
{
  const c = load();
  const sh = fakeSheet();
  c.__els[".gm-sheet-body"] = sh.body; c.__els["gmDocSendPreview"] = sh.prev;
  c.document.createElement = () => ({ classList: { add() {} }, set className(v) {}, textContent: "" });
  c.gmDetailLead = couple; c.gmLcSelLead = "L1"; c.gmLcSel = "spouse";
  const msg = "Hi Camila, it's Maria from Test Co. Save my contact: https://x.test/card?t=1";
  c.gmTplPatchSendSheet("card", "L1", msg);
  t("contact card, spouse selected: Text link goes to his number with his greeting", sh.sms.attrs.href, "sms:8135550199?body=" + encodeURIComponent("Hi Marcos, it's Maria from Test Co. Save my contact: https://x.test/card?t=1"));
  t("contact card, spouse selected: WhatsApp link goes to his number", sh.wa.attrs.href, "https://wa.me/18135550199?text=" + encodeURIComponent("Hi Marcos, it's Maria from Test Co. Save my contact: https://x.test/card?t=1"));
  t("contact card: the phone note and preview follow the person", [sh.strong.textContent, sh.prev.textContent.startsWith("Hi Marcos,")], ["FMT(813) 555-0199", true]);
  t("contact card: a couple is told who it goes to", sh.section.inserted, ["To: Marcos"]);
  sh.sms.onclick(); sh.wa.onclick();
  t("contact card: pressing Text and WhatsApp writes contact rows for Marcos", c.__log.outreach, [["Text message", "Marcos"], ["WhatsApp", "Marcos"]]);
  t("contact card: nothing is marked as a booking send", c.__log.api.length, 0);
}
{
  const c = load();
  const sh = fakeSheet();
  c.__els[".gm-sheet-body"] = sh.body;
  c.gmDetailLead = { id: "L2", cliente: "Ana Souza", telefone: "(813) 555-0100" };
  let marked = 0; c.gmBkSendMark = () => { marked++; };
  c.gmTplPatchSendSheet("booking", "L2", "Hi Ana, here is the link: https://doc.test/b/1");
  t("booking, one person: links go to her number with the message as it was", sh.sms.attrs.href, "sms:8135550100?body=" + encodeURIComponent("Hi Ana, here is the link: https://doc.test/b/1"));
  sh.wa.onclick();
  t("booking: pressing WhatsApp writes a contact row (no name for one person) and marks the link sent", [c.__log.outreach, marked], [[["WhatsApp", ""]], 1]);
  const none = fakeSheet(); c.__els[".gm-sheet-body"] = none.body;
  c.gmDetailLead = { id: "L3", cliente: "Ana", telefone: "" };
  c.gmTplPatchSendSheet("booking", "L3", "Hi Ana");
  t("booking, no phone: the two links are switched off", [none.sms.attrs.href, none.wa.attrs.href, none.sms.cls.includes("lc-off")], [undefined, undefined, true]);
  const other = fakeSheet(); c.__els[".gm-sheet-body"] = other.body;
  c.gmTplPatchSendSheet("booking", "SOMEONE-ELSE", "Hi");
  t("a sheet for a different lead than the open card is left alone", other.sms.attrs.href, "old");
}
{
  const c = load({ preview: false });
  const sh = fakeSheet(); c.__els[".gm-sheet-body"] = sh.body;
  c.gmDetailLead = couple;
  c.gmTplPatchSendSheet("card", "L1", "Hi Camila");
  t("with the new card off (flag false, no preview) the old send sheets are untouched", [sh.sms.attrs.href, sh.sms.onclick], ["old", "orig"]);
}

console.log(fails ? "\n" + fails + " check(s) failed" : "\nall checks passed");
process.exit(fails ? 1 : 0);
