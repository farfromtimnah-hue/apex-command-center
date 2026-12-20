// Lead card redesign, phase 2: the logic behind the new card, run against the real lead-card.js in a sandbox.
//
//   node scripts/test-lead-card-logic.mjs
//
// Covers: the checklist ticks (exactly the rules the spec lists), the stage content read from the data file the Worker
// returns inside gm/config, tapping a missing item, the person model for a couple, the three tiles, the one send link
// helper, the contact note "To: Camila", and the family line.
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const src = readFileSync(new URL("lead-card.js", root), "utf8");
const gmSrc = readFileSync(new URL("gm.js", root), "utf8");
const needs = JSON.parse(readFileSync(new URL("data/lead-stage-needs-v1.json", root), "utf8"));

let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + " got " + JSON.stringify(actual)));
};

function load(opts) {
  opts = opts || {};
  const ctx = {
    console, Date, Math, JSON, Object, Array, String, Number, RegExp, parseInt, parseFloat, isNaN, encodeURIComponent, Promise,
    setTimeout, clearTimeout, navigator: { userAgent: opts.ua || "Mozilla/5.0 (Linux; Android 14)" },
    document: { documentElement: { classList: { contains: (c) => (opts.classes || ["portal-ui"]).includes(c) } }, querySelector: () => null, getElementById: () => null },
    location: { search: "" },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    isEn: () => opts.en !== false,
    escHtml: (s) => String(s === null || s === undefined ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    formatDate: (s) => { const m = String(s).slice(0, 10).split("-"); return m[1] + "/" + m[2] + "/" + m[0]; },
    formatDateTime: (s) => "12/22/2026 at 10:00 AM",
    fmtNum: (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2 }),
    gmLeadAddressLine: (l) => [l.addr_street, l.addr_city].filter(Boolean).join(", ") || l.address || "",
    gmStageLabel: (k) => ({ novo_lead: "New Lead", follow_up: "Follow-up", perdido: "Lost" }[k] || k),
    gmLostReasonLabel: (k) => ({ too_expensive: "Too expensive" }[k] || k),
    gmObjectionLabel: (k) => k,
    gmCostsHidden: () => !!opts.costsHidden,
    gmIsSeller: () => !!opts.seller,
    gmRelativeAge: () => "yesterday",
    gmFmtPhone: (x) => x,
    gmWaDigits: (tel) => { const d = String(tel || "").replace(/\D/g, ""); return d.length === 10 ? "1" + d : d; },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext("function gmT(pt, en) { return isEn() ? en : pt; }", ctx);
  vm.runInContext(src, ctx);
  return ctx;
}
const cfg = { stages: needs.generic, version: 1 };
const NOW = Date.parse("2026-12-20T15:00:00Z");

// ── names and the family line ─────────────────────────────────────────
{
  const c = load();
  const solo = { cliente: "Camila Lima", is_couple: 0 };
  const duo = { cliente: "Camila Lima", is_couple: 1, spouse_name: "Marcos", lang_primary: "en", has_kids: 1, kids_names: "Ana, Leo" };
  t("a single person shows the name as stored", c.gmLcNames(solo).title, "Camila Lima");
  t("a couple shows both first names and the family name once", c.gmLcNames(duo).title, "Camila and Marcos Lima");
  t("a spouse with their own family name shows both full names", c.gmLcNames({ cliente: "Camila Lima", is_couple: 1, spouse_name: "Marcos Souza" }).title, "Camila Lima and Marcos Souza");
  t("is_couple with no spouse name is treated as one person", c.gmLcNames({ cliente: "Camila Lima", is_couple: 1, spouse_name: "" }).title, "Camila Lima");
  t("family line for the couple with kids", c.gmLcFamilyLine(duo), "Couple, English, 2 kids: Ana, Leo");
  t("family line with kids but no names", c.gmLcFamilyLine({ cliente: "A B", has_kids: 1, kids_names: "" }), "Has kids");
  t("family line with one kid", c.gmLcFamilyLine({ cliente: "A B", has_kids: 1, kids_names: "Ana" }), "1 kid: Ana");
  t("family line is empty when there is nothing to say", c.gmLcFamilyLine(solo), "");
  const pt = load({ en: false });
  t("family line in Portuguese", pt.gmLcFamilyLine(duo), "Casal, Inglês, 2 filhos: Ana, Leo");
}

// ── the person who is selected ─────────────────────────────────────────
{
  const c = load();
  const duo = { cliente: "Camila Lima", telefone: "(813) 555-0142", is_couple: 1, spouse_name: "Marcos", spouse_phone: "(813) 555-0187", default_contact: "spouse", decision_maker: "primary", pref_method_primary: "whatsapp", pref_method_spouse: "call", lang_primary: "pt" };
  t("the default person is the one Calls go to", c.gmLcDefaultWho(duo), "spouse");
  t("a lead that is not a couple always defaults to the first person", c.gmLcDefaultWho({ is_couple: 0, default_contact: "spouse", spouse_name: "X" }), "primary");
  t("a couple with no spouse name defaults to the first person", c.gmLcDefaultWho({ is_couple: 1, default_contact: "spouse", spouse_name: "" }), "primary");
  const p = c.gmLcPerson(duo, "spouse");
  t("the second person: first name, phone and preferred way", [p.first, p.phone, p.pref, p.who], ["Marcos", "(813) 555-0187", "call", "spouse"]);
  t("the second person's language falls back to the first person's", p.lang, "pt");
  t("the first person: first name only for greetings", c.gmLcPerson(duo, "primary").first, "Camila");
  t("a missing second phone is empty, never the first person's phone", c.gmLcPerson({ is_couple: 1, spouse_name: "M", telefone: "123" }, "spouse").phone, "");
}

// ── the three tiles ────────────────────────────────────────────────────
{
  const c = load();
  const lead = { cliente: "Camila Lima", telefone: "(813) 555-0142", email: "c@example.org", pref_method_primary: "whatsapp" };
  const tiles = c.gmLcTiles(lead, "primary");
  t("three tiles in order: call, text, whatsapp", tiles.map((x) => x.key), ["call", "text", "whatsapp"]);
  t("the preferred one is marked, the others are not", tiles.map((x) => x.preferred), [false, false, true]);
  t("no tile is disabled when there is a phone", tiles.map((x) => x.disabled), [false, false, false]);
  const none = c.gmLcTiles({ cliente: "X Y" }, "primary");
  t("with no phone all three are disabled and nothing is preferred", [none.map((x) => x.disabled), none.some((x) => x.preferred)], [[true, true, true], false]);
  t("a preferred way with no phone is not shown as preferred", c.gmLcTiles({ pref_method_primary: "call" }, "primary").some((x) => x.preferred), false);
  t("the second person's tiles read the second phone", c.gmLcTiles({ is_couple: 1, spouse_name: "M", telefone: "111", spouse_phone: "", pref_method_spouse: "text" }, "spouse").map((x) => x.disabled), [true, true, true]);
}

// ── the one send link helper ───────────────────────────────────────────
{
  const android = load();
  const iphone = load({ ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" });
  t("sms on Android uses ? for the body", android.gmLcSendHref("text", "(813) 555-0142", "Hi Camila"), "sms:8135550142?body=Hi%20Camila");
  t("sms on iPhone uses & for the body", iphone.gmLcSendHref("text", "(813) 555-0142", "Hi Camila"), "sms:8135550142&body=Hi%20Camila");
  t("sms with no text has no body part", android.gmLcSendHref("text", "(813) 555-0142", ""), "sms:8135550142");
  t("whatsapp uses the digits from gmWaDigits", android.gmLcSendHref("whatsapp", "(813) 555-0142", "Hi"), "https://wa.me/18135550142?text=Hi");
  t("whatsapp with no text", android.gmLcSendHref("whatsapp", "+55 11 91234-5678", ""), "https://wa.me/5511912345678");
  t("a number with a plus keeps it for sms", android.gmLcSendHref("text", "+1 813 555 0142", ""), "sms:+18135550142");
  t("no phone gives no link", [android.gmLcSendHref("text", "", "x"), android.gmLcSendHref("whatsapp", "", "x")], ["", ""]);
  t("the text is URL encoded, including & and newlines", android.gmLcSendHref("text", "8135550142", "a&b\nc"), "sms:8135550142?body=a%26b%0Ac");
}

// ── the checklist: what ticks each item ─────────────────────────────────
const tickOf = (c, stage, lead, signals, key) => {
  const r = c.gmLcNeedsBuild(cfg, stage, lead, signals || {}, { now: NOW });
  const it = r.items.find((i) => i.key === key);
  return it ? (it.pending ? "pending" : it.done) : "missing";
};
{
  const c = load();
  const L = (o) => Object.assign({ id: "l1", cliente: "Camila Lima", estagio: "novo_lead" }, o || {});
  const S = (o) => Object.assign({ events: [], files: [], contacts: [], contracts: [], review: null, loaded: { events: true, files: true, contacts: true, contracts: true, review: true } }, o || {});
  t("first contact logged: no contact row", tickOf(c, "novo_lead", L({ contatos_count: 0 }), S(), "first_contact"), false);
  t("first contact logged: one contact row", tickOf(c, "novo_lead", L({ contatos_count: 1 }), S(), "first_contact"), true);
  t("phone: empty", tickOf(c, "novo_lead", L({ telefone: "" }), S(), "phone"), false);
  t("phone: filled", tickOf(c, "novo_lead", L({ telefone: "8135550142" }), S(), "phone"), true);
  t("address: nothing", tickOf(c, "novo_lead", L(), S(), "address"), false);
  t("address: structured street", tickOf(c, "novo_lead", L({ addr_street: "412 Palm Ave" }), S(), "address"), true);
  t("address: the older address text counts", tickOf(c, "novo_lead", L({ address: "412 Palm Ave" }), S(), "address"), true);
  t("service: empty", tickOf(c, "novo_lead", L(), S(), "service"), false);
  t("service: filled", tickOf(c, "novo_lead", L({ servico: "Pool" }), S(), "service"), true);
  t("contact card sent: no event", tickOf(c, "novo_lead", L(), S(), "contact_card"), false);
  t("contact card sent: a contact_card_sent event", tickOf(c, "novo_lead", L(), S({ events: [{ action: "contact_card_sent" }] }), "contact_card"), true);
  t("contact card sent: still loading shows pending, not a false miss", tickOf(c, "novo_lead", L(), { loaded: {} }, "contact_card"), "pending");
  t("needs and budget noted: job notes empty", tickOf(c, "contato_feito", L({ observacao: "  " }), S(), "needs_budget"), false);
  t("needs and budget noted: job notes filled", tickOf(c, "contato_feito", L({ observacao: "Budget 20k" }), S(), "needs_budget"), true);
  t("decision maker item is left out for one person", tickOf(c, "contato_feito", L({ is_couple: 0 }), S(), "decision_maker"), "missing");
  t("decision maker item shows for a couple, not set", tickOf(c, "contato_feito", L({ is_couple: 1, spouse_name: "M" }), S(), "decision_maker"), false);
  t("decision maker item for a couple, set", tickOf(c, "contato_feito", L({ is_couple: 1, spouse_name: "M", decision_maker: "spouse" }), S(), "decision_maker"), true);
  t("visit booked: no estimate date", tickOf(c, "contato_feito", L(), S(), "visit_booked"), false);
  t("visit booked: estimate date set", tickOf(c, "contato_feito", L({ data_estimate: "2026-12-22 10:00" }), S(), "visit_booked"), true);
  t("visit date set: estimate date set", tickOf(c, "visita_agendada", L({ data_estimate: "2026-12-22 10:00" }), S(), "visit_date"), true);
  t("address and gate: address only", tickOf(c, "visita_agendada", L({ addr_street: "1 A St" }), S(), "address_gate"), false);
  t("address and gate: address and access notes", tickOf(c, "visita_agendada", L({ addr_street: "1 A St", addr_access: "Side gate" }), S(), "address_gate"), true);
  t("photos: no file", tickOf(c, "visita_agendada", L(), S(), "photos"), false);
  t("photos: one file on the lead", tickOf(c, "visita_agendada", L(), S({ files: [{ id: "f1" }] }), "photos"), true);
  t("estimate viewed: not viewed", tickOf(c, "estimate_enviado", L(), S(), "viewed"), false);
  t("estimate viewed: the existing view tracking", tickOf(c, "estimate_enviado", L({ est_first_viewed_at: "2026-12-19 10:00:00" }), S(), "viewed"), true);
  t("follow up date set: empty", tickOf(c, "estimate_enviado", L(), S(), "follow_date"), false);
  t("follow up date set: next action filled", tickOf(c, "estimate_enviado", L({ proxima_acao: "Call Friday" }), S(), "follow_date"), true);
  t("finance status: not set", tickOf(c, "estimate_enviado", L(), S(), "finance"), false);
  t("finance status: set", tickOf(c, "estimate_enviado", L({ finance_status: "approved" }), S(), "finance"), true);
  t("objection logged: contacts without an objection", tickOf(c, "follow_up", L(), S({ contacts: [{ result: "Answered", objection: null }] }), "objection"), false);
  t("objection logged: a contact with an objection", tickOf(c, "follow_up", L(), S({ contacts: [{ objection: "Too expensive" }] }), "objection"), true);
  t("contract sent: no contract", tickOf(c, "negociacao", L(), S(), "contract_sent"), false);
  t("contract sent: a contract with status sent", tickOf(c, "negociacao", L(), S({ contracts: [{ lead_id: "l1", status: "sent" }] }), "contract_sent"), true);
  t("contract sent: a draft is not sent", tickOf(c, "negociacao", L(), S({ contracts: [{ lead_id: "l1", status: "draft" }] }), "contract_sent"), false);
  t("contract signed: sent only", tickOf(c, "fechado", L(), S({ contracts: [{ lead_id: "l1", status: "viewed" }] }), "contract_signed"), false);
  t("contract signed: homeowner signed", tickOf(c, "fechado", L(), S({ contracts: [{ lead_id: "l1", status: "completed", homeowner_signed_at: "2026-12-12 15:08:00" }] }), "contract_signed"), true);
  t("deposit received: never ticked and not tappable (no column holds it)", (() => {
    const it = c.gmLcNeedsBuild(cfg, "fechado", L(), S(), { now: NOW }).items.find((i) => i.key === "deposit");
    return [it.done, it.tappable];
  })(), [false, false]);
  t("review asked: no review request", tickOf(c, "fechado", L(), S(), "review"), false);
  t("review asked: a review_request row", tickOf(c, "fechado", L(), S({ review: { last: { at: "2026-12-19 10:00:00", by: "Maria" } } }), "review"), true);
  t("margin on target: alvo_ok true", tickOf(c, "negociacao", L({ alvo_ok: true }), S(), "margin"), true);
  t("margin on target: alvo_ok false", tickOf(c, "negociacao", L({ alvo_ok: false }), S(), "margin"), false);
  t("margin on target: unmeasured (null) is not ticked", tickOf(c, "negociacao", L({ alvo_ok: null }), S(), "margin"), false);
  const hidden = load({ costsHidden: true });
  t("margin on target is left out when costs are hidden from the seller", tickOf(hidden, "negociacao", L({ alvo_ok: true }), S(), "margin"), "missing");
  t("win back date: next action empty", tickOf(c, "perdido", L(), S(), "win_back"), false);
  t("win back date: next action filled", tickOf(c, "perdido", L({ proxima_acao: "Call in spring" }), S(), "win_back"), true);
  t("reason recorded: none", tickOf(c, "perdido", L(), S(), "reason"), false);
  t("reason recorded: lost_reason set", tickOf(c, "perdido", L({ lost_reason: "too_expensive" }), S(), "reason"), true);

  // counts and wording
  const r = c.gmLcNeedsBuild(cfg, "novo_lead", L({ contatos_count: 1, telefone: "813", servico: "Pool" }), S(), { now: NOW });
  t("New Lead has the five items from the data file", r.items.map((i) => i.key), ["first_contact", "phone", "address", "service", "contact_card"]);
  t("done and total counts", [r.done, r.total], [3, 5]);
  t("the New Lead contact card note comes from the data file", r.note, "Tap Send contact card above first, so your calls and texts do not come from an unknown number.");
  const rPt = load({ en: false }).gmLcNeedsBuild(cfg, "novo_lead", L(), S(), { now: NOW });
  t("Portuguese labels come from the data file", rPt.items[0].label, "Primeiro contato registrado");
  t("Portuguese note keeps its accents", /cartão/.test(rPt.note), true);
  const unknown = c.gmLcNeedsBuild(cfg, "mystery_stage", L({ estagio: "mystery_stage" }), S(), { now: NOW });
  t("a stage the file does not know: the plain stage name and no checklist", [unknown.items.length, unknown.hero.title, unknown.hero.button], [0, "mystery_stage", ""]);
  const custom = { stages: { novo_lead: { hero: { title: { en: "T", pt: "T" }, sentence: { en: "S", pt: "S" }, button: { en: "B", pt: "B" }, action: "call" }, items: [{ key: "roof", tick: "photos", label: { en: "Roof photos", pt: "Fotos do telhado" }, field: "files" }] } } };
  const rc = c.gmLcNeedsBuild(custom, "novo_lead", L(), S({ files: [{ id: "x" }] }), { now: NOW });
  t("the checklist is data driven: a different file gives a different list", [rc.items.map((i) => i.label), rc.done, rc.total], [["Roof photos"], 1, 1]);
}

// ── the hero for each stage ─────────────────────────────────────────────
{
  const c = load();
  const heroOf = (stage, lead, signals) => c.gmLcNeedsBuild(cfg, stage, Object.assign({ id: "l1", cliente: "Camila Lima", estagio: stage }, lead || {}), signals || {}, { now: NOW, who: "primary" }).hero;
  const h0 = heroOf("novo_lead", { created_at: "2026-12-20 12:00:00" });
  t("New Lead: call now with the waiting time", [h0.title, h0.sentence, h0.button, h0.action], ["Call Camila now", "Waiting 3 hours. Nobody has contacted this lead yet.", "Call Camila", "call"]);
  const h1 = heroOf("contato_feito", { ultimo_contato: "2026-12-19 15:00:00" });
  t("Contacted: the booking link is the main button", [h1.button, h1.action], ["Send booking link", "booking"]);
  t("Contacted: last contact in words", h1.sentence, "Last contact yesterday. Book a visit next.");
  const h2 = heroOf("visita_agendada", { data_estimate: "2026-12-22 10:00", addr_street: "412 Palm Ave", addr_city: "Tampa" });
  t("Visit Scheduled: the visit and the address", [h2.title, h2.sentence, h2.button, h2.action], ["Visit 12/22/2026 at 10:00 AM", "412 Palm Ave, Tampa", "Build the estimate", "estimate"]);
  t("Visit Scheduled with no address says so", heroOf("visita_agendada", { data_estimate: "2026-12-22 10:00" }).sentence, "No address yet");
  const h3 = heroOf("estimate_enviado", { est_number: "EST-0042", est_first_viewed_at: "2026-12-19 10:00:00", ultimo_contato: "2026-12-19 15:00:00" });
  t("Estimate Sent and viewed", [h3.title, h3.sentence, h3.action], ["Estimate EST-0042 viewed yesterday", "Last contact yesterday. No reply yet.", "quick_texts"]);
  t("Estimate Sent not viewed", heroOf("estimate_enviado", { est_number: "EST-0042" }).title, "Estimate EST-0042 sent");
  const h4 = heroOf("follow_up", { contatos_count: 3, ultimo_contato: "2026-12-15 15:00:00" }, { contacts: [{ objection: "Need to think about it", logged_at: "2026-12-15 15:00:00" }] });
  t("Follow-up: the touch number, days and the objection heard", [h4.title, h4.sentence], ["Follow up number 3", "Last contact 5 days ago. They said: Need to think about it."]);
  t("Follow-up without an objection", heroOf("follow_up", { contatos_count: 2, ultimo_contato: "2026-12-15 15:00:00" }).sentence, "Last contact 5 days ago. No objection logged yet.");
  const h5 = heroOf("negociacao", { valor: 24500, is_couple: 1, spouse_name: "Marcos", decision_maker: "spouse" });
  t("Negotiation: the amount, who has the final say, Open contract", [h5.title, h5.sentence, h5.button], ["Negotiating $24,500.00", "Marcos has the final say.", "Open contract"]);
  const h6 = heroOf("fechado", {}, { contracts: [{ lead_id: "l1", status: "completed", homeowner_signed_at: "2026-12-12 15:08:00" }] });
  t("Closed: contract signed date and the review as the main button", [h6.title, h6.button, h6.action], ["Won. Contract signed 12/12/2026", "Ask for a Google review", "review"]);
  t("Closed hero: a Thumbtack lead also gets the Thumbtack button", c.gmLcNeedsBuild(cfg, "fechado", { id: "l1", cliente: "A B", estagio: "fechado", thumbtack_negotiation_id: "n1", thumbtack_review_link: "https://www.thumbtack.com/r/1" }, {}, { now: NOW }).hero.thumbtackButton, "Ask for a Thumbtack review");
  t("Closed hero: an ordinary lead has no Thumbtack button", c.gmLcNeedsBuild(cfg, "fechado", { id: "l1", cliente: "A B", estagio: "fechado" }, {}, { now: NOW }).hero.thumbtackButton, "");
  const h7 = heroOf("perdido", { lost_reason: "too_expensive", stage_changed_at: "2026-11-30 12:00:00" }, { events: [{ action: "stage_changed", field: "estagio", old_value: "follow_up", new_value: "perdido" }] });
  t("Lost: the reason and where it was lost from", [h7.title, h7.sentence, h7.button], ["Lost: Too expensive", "Lost from Follow-up on 11/30/2026.", "Send a win back text"]);
  t("Lost with the history not loaded yet still reads well", heroOf("perdido", { lost_reason: "too_expensive", stage_changed_at: "2026-11-30 12:00:00" }).sentence, "Lost on 11/30/2026.");
  const hp = load({ en: false }).gmLcNeedsBuild(cfg, "novo_lead", { id: "l1", cliente: "Camila Lima", estagio: "novo_lead", created_at: "2026-12-20 12:00:00" }, {}, { now: NOW });
  t("Portuguese hero keeps accents", [hp.hero.title, hp.hero.sentence], ["Ligue para Camila agora", "Esperando há 3 horas. Ninguém falou com este lead ainda."]);
}

// ── tapping a missing item opens just that field's editor ───────────────
{
  const c = load();
  const item = (field, tick) => ({ field, tick: tick || "x" });
  const lead = { id: "l1" };
  t("phone opens the phone editor", c.gmLcNeedTarget(item("phone"), lead), { kind: "field", key: "telefone" });
  t("address with nothing opens the street editor", c.gmLcNeedTarget(item("address", "address"), lead), { kind: "field", key: "addr_street" });
  t("address and gate with the address filled opens the access notes", c.gmLcNeedTarget(item("address", "address_and_gate"), { id: "l1", addr_street: "1 A St" }), { kind: "field", key: "addr_access" });
  t("service", c.gmLcNeedTarget(item("service"), lead), { kind: "field", key: "servico" });
  t("notes", c.gmLcNeedTarget(item("notes"), lead), { kind: "field", key: "observacao" });
  t("estimate date", c.gmLcNeedTarget(item("estimate_date"), lead), { kind: "field", key: "data_estimate" });
  t("next action", c.gmLcNeedTarget(item("next_action"), lead), { kind: "field", key: "proxima_acao" });
  t("finance status opens the finance picker", c.gmLcNeedTarget(item("finance_status"), lead), { kind: "fn", name: "gmLeadOpenFinance" });
  t("lost reason opens the lost reason editor", c.gmLcNeedTarget(item("lost_reason"), lead), { kind: "fn", name: "gmLeadOpenLostEdit" });
  t("contact log opens the contact log", c.gmLcNeedTarget(item("contact_log"), lead), { kind: "fn", name: "gmOpenContactLog" });
  t("contact card opens the contact card sheet", c.gmLcNeedTarget(item("contact_card"), lead), { kind: "fn", name: "gmCardSendOpen" });
  t("decision maker opens the People sheet", c.gmLcNeedTarget(item("decision_maker"), lead), { kind: "fn", name: "gmLcPeopleOpen" });
  t("files opens the Files section", c.gmLcNeedTarget(item("files"), lead), { kind: "fold", id: "files" });
  t("estimates opens the Estimates section", c.gmLcNeedTarget(item("estimates"), lead), { kind: "fold", id: "est" });
  t("costs opens the Money section", c.gmLcNeedTarget(item("costs"), lead), { kind: "fold", id: "money" });
  t("a null field is not tappable", c.gmLcNeedTarget(item(null), lead), null);
  t("an item marked not tappable is not tappable", c.gmLcNeedTarget({ field: "phone", tappable: false }, lead), null);
}

// ── gmLogOutreach: the optional person name goes into the note as To: name ─
{
  const calls = [];
  const ctx = {
    gmDetailLead: { id: "l1", cliente: "Camila Lima" },
    gmApi: (path, o) => { calls.push({ path, body: o && o.body }); return new Promise(() => {}); },
    gmPendingWrite: (v) => { calls.push({ pending: v }); }, gmPendingRead: () => null,
    gmLeadContacts: null, console,
  };
  vm.createContext(ctx);
  const fn = (gmSrc.match(/function gmLogOutreach\(method, who\) \{[\s\S]*?\n\}\n/) || [""])[0];
  t("gmLogOutreach takes (method, who)", fn !== "", true);
  if (fn) {
    vm.runInContext(fn, ctx);
    vm.runInContext("gmLogOutreach('Text message', 'Camila')", ctx);
    t("the contact row note is To: Camila", calls.find((x) => x.path).body, { method: "Text message", result: null, objection: null, notes: "To: Camila" });
    calls.length = 0;
    vm.runInContext("gmLogOutreach('Phone call')", ctx);
    t("with no name the note stays empty, as today", calls.find((x) => x.path).body.notes, null);
  }
}

console.log(fails ? "\n" + fails + " check(s) failed" : "\nall checks passed");
process.exit(fails ? 1 : 0);
