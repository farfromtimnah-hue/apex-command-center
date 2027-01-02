// The lead card, new look (lead card redesign, phase 2). Loaded after gm.js by portal.html and client.html.
//
// gmRenderLeadSheet (gm.js) is the old card and is not touched. This file adds gmRenderLeadSheetV2 and one switch:
//   * GM_LEAD_CARD_V2 below is THE flag. true = everybody sees the new card, false = nobody does, unless their own
//     browser asked: open the app with ?leadcard=2 (new card) or ?leadcard=0 (old card). The choice is remembered in
//     localStorage on that browser, and ?leadcard=default forgets it. A browser that chose 0 keeps the old card even
//     while the flag is true.
//   * The new card only ever shows inside the portal look (html.bs-ui or html.portal-ui). Pages on plain gm.css
//     keep the old card.
//   * Rolling back is the one line below.
//
// Hooks the later phases fill (each has an element or a function with this name):
//   lcBannerSlot (duplicate banner), lcPastWorkSlot (past work strip), lcQuickTextsSlot + gmLcQuickTextsOpen +
//   gmLcTemplatesOpen (templates), gmLcReviewPress (Google and Thumbtack review buttons), gmLcSourcesRowHtml (sources),
//   gmLcMergeOpen (merge with another lead).
//
// Everything a person reads goes through gmT(pt, en). Nothing here sends anything by itself: Call, Text and WhatsApp
// open the person's own phone apps, exactly as the old card does.

var GM_LEAD_CARD_V2 = true;
var GM_LC_PREVIEW_KEY = "apex_leadcard_preview";
var gmLcPreviewOn = false;
var gmLcPreviewOff = false;

// ═══ The switch ═════════════════════════════════════════════════════════════
function gmLcPreviewResolve(search, stored) {
  var m = /[?&]leadcard=([^&#]*)/.exec(String(search || ""));
  if (m && m[1] === "2") { return { on: true, off: false, write: "2" }; }
  if (m && m[1] === "0") { return { on: false, off: true, write: "0" }; }
  if (m && m[1] === "default") { return { on: false, off: false, write: "default" }; }
  return { on: stored === "2", off: stored === "0", write: null };
}

function gmLcPreviewInit() {
  var stored = null;
  try { stored = window.localStorage.getItem(GM_LC_PREVIEW_KEY); } catch (e) { stored = null; }   // storage blocked: this visit only
  var r = gmLcPreviewResolve(window.location ? window.location.search : "", stored);
  try {
    if (r.write === "2" || r.write === "0") { window.localStorage.setItem(GM_LC_PREVIEW_KEY, r.write); }
    if (r.write === "default") { window.localStorage.removeItem(GM_LC_PREVIEW_KEY); }
  } catch (e2) { r.write = null; }                                                                 // storage blocked: this visit only
  gmLcPreviewOn = r.on;
  gmLcPreviewOff = r.off;
}

function gmLcPortalLook() {
  try {
    var c = document.documentElement.classList;
    return !!(c.contains("bs-ui") || c.contains("portal-ui"));
  } catch (e) { return false; }
}

function gmLeadCardV2On() { return gmLcPortalLook() && gmLcPreviewOff !== true && (GM_LEAD_CARD_V2 === true || gmLcPreviewOn === true); }

// ═══ Small pure helpers (no page needed, so tests can run them) ═════════════
var gmLcSel = "";          // who the buttons go to this time: "" (the default person), "primary" or "spouse"
var gmLcSelLead = "";      // the lead gmLcSel belongs to
var gmLcFoldOpen = {};     // lead id -> { fold id: true }
var gmLcSignals = {};      // lead id -> what the checklist reads from other tables (see gmLcSignalsFor)
var gmLcBkFailed = {};     // lead id -> true when the booking state could not be read

function gmLcFirstName(full) { return String(full || "").trim().split(/\s+/)[0] || ""; }
function gmLcJs(s) { return escHtml(String(s === null || s === undefined ? "" : s).replace(/\\/g, "\\\\").replace(/'/g, "\\'")); }
function gmLcT(o) { return o ? ((isEn() ? o.en : o.pt) || o.en || o.pt || "") : ""; }
function gmLcHas(v) { return v !== null && v !== undefined && String(v).trim() !== ""; }
function gmLcIsCouple(lead) { return !!(lead && Number(lead.is_couple) === 1 && gmLcHas(lead.spouse_name)); }

function gmLcNames(lead) {
  var full = String((lead && lead.cliente) || "").trim();
  var sp = String((lead && lead.spouse_name) || "").trim();
  if (!gmLcIsCouple(lead)) { return { title: full, first: gmLcFirstName(full), family: "" }; }
  var parts = full.split(/\s+/);
  var family = parts.slice(1).join(" ");
  var and = gmT("e", "and");
  if (/\s/.test(sp)) { return { title: full + " " + and + " " + sp, first: parts[0], family: family }; }
  return { title: parts[0] + " " + and + " " + sp + (family ? " " + family : ""), first: parts[0], family: family };
}

function gmLcLangLabel(code) {
  if (code === "en") { return gmT("Inglês", "English"); }
  if (code === "pt") { return gmT("Português", "Portuguese"); }
  if (code === "es") { return gmT("Espanhol", "Spanish"); }
  return "";
}

function gmLcKidNames(lead) {
  return String((lead && lead.kids_names) || "").split(/\s*(?:,|&|\band\b|\be\b)\s*/i).map(function(x) { return x.trim(); }).filter(function(x) { return x; });
}

// "Couple, English, 2 kids: Ana, Leo". Empty when there is nothing to say.
function gmLcFamilyLine(lead) {
  var bits = [];
  if (gmLcIsCouple(lead)) { bits.push(gmT("Casal", "Couple")); }
  var lang = gmLcLangLabel(lead && lead.lang_primary);
  if (lang) { bits.push(lang); }
  if (lead && Number(lead.has_kids) === 1) {
    var kids = gmLcKidNames(lead);
    if (!kids.length) { bits.push(gmT("Tem filhos", "Has kids")); }
    else { bits.push(kids.length + " " + (kids.length === 1 ? gmT("filho", "kid") : gmT("filhos", "kids")) + ": " + String(lead.kids_names).trim()); }
  }
  return bits.join(", ");
}

function gmLcDefaultWho(lead) {
  return gmLcIsCouple(lead) && lead.default_contact === "spouse" ? "spouse" : "primary";
}

function gmLcWho(lead) {
  if (gmLcSelLead !== lead.id) { gmLcSelLead = lead.id; gmLcSel = ""; }
  if (gmLcSel === "spouse" && gmLcIsCouple(lead)) { return "spouse"; }
  if (gmLcSel === "primary") { return "primary"; }
  return gmLcDefaultWho(lead);
}

function gmLcPerson(lead, who) {
  if (who === "spouse" && gmLcIsCouple(lead)) {
    return { who: "spouse", full: String(lead.spouse_name).trim(), first: gmLcFirstName(lead.spouse_name), phone: lead.spouse_phone || "",
      pref: lead.pref_method_spouse || "", lang: lead.lang_spouse || lead.lang_primary || "" };
  }
  return { who: "primary", full: String(lead.cliente || "").trim(), first: gmLcFirstName(lead.cliente), phone: lead.telefone || "",
    pref: lead.pref_method_primary || "", lang: lead.lang_primary || "" };
}

function gmLcTiles(lead, who) {
  var p = gmLcPerson(lead, who);
  var off = !gmLcHas(p.phone);
  return [
    { key: "call", label: gmT("Ligar", "Call") },
    { key: "text", label: gmT("SMS", "Text") },
    { key: "whatsapp", label: "WhatsApp" }
  ].map(function(x) { x.disabled = off; x.preferred = !off && p.pref === x.key; return x; });
}

// The ONE helper for the links that open Messages or WhatsApp with text filled in. The sms separator is & on iPhone,
// iPad and Mac and ? elsewhere; the WhatsApp number comes from gmWaDigits.
function gmLcSendHref(channel, phone, text) {
  if (!gmLcHas(phone)) { return ""; }
  var body = text ? encodeURIComponent(text) : "";
  if (channel === "whatsapp") { return "https://wa.me/" + gmWaDigits(phone) + (body ? "?text=" + body : ""); }
  var ua = (typeof navigator !== "undefined" && navigator.userAgent) || "";
  return "sms:" + String(phone).replace(/[^\d+]/g, "") + (body ? (/iPhone|iPad|Macintosh/.test(ua) ? "&" : "?") + "body=" + body : "");
}

// ── Time words for the hero ─────────────────────────────────────────────
function gmLcUtcMs(iso) {
  if (!iso) { return null; }
  var s = String(iso).replace(" ", "T");
  if (!/[Zz]|[+-]\d\d:?\d\d$/.test(s)) { s += "Z"; }
  var t = Date.parse(s);
  return isNaN(t) ? null : t;
}
function gmLcPlural(n, one, many) { return n + " " + (n === 1 ? one : many); }
function gmLcWaiting(iso, now) {
  var t = gmLcUtcMs(iso);
  if (t === null) { return ""; }
  var hours = Math.max(0, Math.floor((now - t) / 3600000));
  if (hours < 1) { return gmT("menos de 1 hora", "less than an hour"); }
  if (hours < 48) { return isEn() ? gmLcPlural(hours, "hour", "hours") : gmLcPlural(hours, "hora", "horas"); }
  var days = Math.floor(hours / 24);
  return isEn() ? gmLcPlural(days, "day", "days") : gmLcPlural(days, "dia", "dias");
}
function gmLcDaysBetween(iso, now) {
  var t = gmLcUtcMs(iso);
  return t === null ? null : Math.max(0, Math.floor((now - t) / 86400000));
}
function gmLcAgo(iso, now) {
  var d = gmLcDaysBetween(iso, now);
  if (d === null) { return ""; }
  if (d === 0) { return gmT("hoje", "today"); }
  if (d === 1) { return gmT("ontem", "yesterday"); }
  return isEn() ? d + " days ago" : "há " + d + " dias";
}
function gmLcDayCount(iso, now) {
  var d = gmLcDaysBetween(iso, now);
  if (d === null) { return ""; }
  return isEn() ? gmLcPlural(d, "day", "days") : gmLcPlural(d, "dia", "dias");
}

// ── Signals: what some checklist items read from other tables ───────────
function gmLcSignalsFor(leadId) {
  if (!gmLcSignals[leadId]) { gmLcSignals[leadId] = { events: [], files: [], contacts: [], contracts: [], review: null, loaded: {}, failed: {} }; }
  return gmLcSignals[leadId];
}

function gmLcLeadContract(lead, sig) {
  var best = null;
  ((sig && sig.contracts) || []).forEach(function(c) {
    if (c.lead_id !== lead.id || /^void/.test(String(c.status || ""))) { return; }
    if (!best || String(c.created_at || "") > String(best.created_at || "")) { best = c; }
  });
  return best;
}

function gmLcLatestObjection(sig) {
  var best = null;
  ((sig && sig.contacts) || []).forEach(function(c) {
    if (c.objection && (!best || String(c.logged_at || "") >= String(best.logged_at || ""))) { best = c; }
  });
  return best ? best.objection : "";
}

// true, false, or "pending" while the thing it reads has not arrived yet.
function gmLcTick(tick, lead, sig) {
  sig = sig || {};
  var need = function(kind, fn) {
    if (!(sig.loaded && sig.loaded[kind])) { return "pending"; }
    return !!fn();
  };
  var address = gmLcHas(lead.addr_street) || gmLcHas(lead.address);
  switch (tick) {
    case "first_contact_logged": return Number(lead.contatos_count) > 0;
    case "phone": return gmLcHas(lead.telefone);
    case "address": return address;
    case "service": return gmLcHas(lead.servico);
    case "contact_card_sent": return need("events", function() { return (sig.events || []).some(function(e) { return e.action === "contact_card_sent"; }); });
    case "needs_budget_noted": return gmLcHas(lead.observacao);
    case "decision_maker": return gmLcHas(lead.decision_maker);
    case "visit_booked": case "visit_date": return gmLcHas(lead.data_estimate);
    case "address_and_gate": return address && gmLcHas(lead.addr_access);
    case "photos": return need("files", function() { return (sig.files || []).length > 0; });
    case "estimate_viewed": return gmLcHas(lead.est_first_viewed_at);
    case "follow_up_date": case "win_back_date": return gmLcHas(lead.proxima_acao);
    case "finance_status": return gmLcHas(lead.finance_status);
    case "objection_logged": return need("contacts", function() { return !!gmLcLatestObjection(sig); });
    case "contract_sent": return need("contracts", function() {
      var c = gmLcLeadContract(lead, sig);
      return !!c && (!!c.sent_at || ["sent", "viewed", "completed"].indexOf(c.status) !== -1);
    });
    case "contract_signed": return need("contracts", function() {
      var c = gmLcLeadContract(lead, sig);
      return !!c && (!!c.homeowner_signed_at || c.status === "completed");
    });
    // No column on the lead holds a deposit; the item stays unticked and cannot be tapped.
    case "deposit_received": return false;
    case "review_asked": return need("review", function() { return !!(sig.review && sig.review.last); });
    case "margin_on_target": return lead.alvo_ok === true;
    case "reason_recorded": return gmLcHas(lead.lost_reason);
    default: return false;
  }
}

function gmLcConditions(lead, sig) {
  return {
    has_address: gmLcHas(lead.addr_street) || gmLcHas(lead.address),
    no_address: !(gmLcHas(lead.addr_street) || gmLcHas(lead.address)),
    has_views: gmLcHas(lead.est_first_viewed_at),
    has_objection: !!gmLcLatestObjection(sig),
    decider_known: gmLcIsCouple(lead) && gmLcHas(lead.decision_maker),
    deposit_received: false
  };
}

function gmLcLostFrom(sig) {
  var from = "";
  ((sig && sig.events) || []).forEach(function(e) {
    if (!from && e.action === "stage_changed" && e.new_value === "perdido" && e.old_value) { from = gmStageLabel(e.old_value); }
  });
  return from;
}

function gmLcHeroValues(lead, sig, now, who) {
  var person = gmLcPerson(lead, who || gmLcDefaultWho(lead));
  var contract = gmLcLeadContract(lead, sig);
  var decider = "";
  if (gmLcIsCouple(lead) && gmLcHas(lead.decision_maker)) { decider = gmLcFirstName(lead.decision_maker === "spouse" ? lead.spouse_name : lead.cliente); }
  var lastDays = gmLcDayCount(lead.ultimo_contato || lead.stage_changed_at, now);
  return {
    name: person.first,
    waiting: gmLcWaiting(lead.created_at || lead.data_lead, now),
    lastContact: lead.ultimo_contato ? gmLcAgo(lead.ultimo_contato, now) : "",
    visit: gmLcHas(lead.data_estimate) ? formatDateTime(lead.data_estimate) : gmT("ainda sem data", "date not set"),
    address: gmLeadAddressLine(lead),
    estimate: lead.est_number || "",
    views: lead.est_first_viewed_at ? gmLcAgo(lead.est_first_viewed_at, now) : "",
    touch: String(Number(lead.contatos_count) || 0),
    days: lastDays,
    objection: gmLcLatestObjection(sig) ? gmObjectionLabel(gmLcLatestObjection(sig)) : "",
    amount: lead.valor !== null && lead.valor !== undefined && lead.valor !== "" && Number(lead.valor) > 0 ? fmtNum(lead.valor, "currency") : "",
    decider: decider,
    signedDate: contract && contract.homeowner_signed_at ? formatDate(String(contract.homeowner_signed_at).slice(0, 10)) : "",
    reason: lead.lost_reason ? gmLostReasonLabel(lead.lost_reason) : gmT("não registrado", "not recorded"),
    lostFrom: gmLcLostFrom(sig),
    lostDate: lead.stage_changed_at ? formatDate(String(lead.stage_changed_at).slice(0, 10)) : ""
  };
}

// Fills {tokens}. A sentence that needs a value nobody has is left out rather than shown with a hole.
function gmLcFill(text, vals) {
  var missing = false;
  var out = String(text || "").replace(/\{([a-zA-Z]+)\}/g, function(m, k) {
    if (vals[k] === undefined || vals[k] === "") { missing = true; return m; }
    return vals[k];
  });
  if (!missing) { return out; }
  var kept = (out.match(/[^.]+\.?/g) || []).filter(function(s) { return !/\{[a-zA-Z]+\}/.test(s); });
  if (kept.length) { return kept.join("").trim(); }
  return out.replace(/\s*\{[a-zA-Z]+\}/g, "").replace(/\s{2,}/g, " ").trim();
}

// What the Next step card shows: the hero, the reminder note and the checklist, from the data file in gm/config.
function gmLcNeedsBuild(cfg, stage, lead, sig, opts) {
  opts = opts || {};
  var now = opts.now || Date.now();
  var def = cfg && cfg.stages ? cfg.stages[stage] : null;
  if (!def || !def.hero) {
    return { known: false, hero: { title: gmStageLabel(stage), sentence: "", button: "", action: "", thumbtackButton: "" }, note: "", items: [], done: 0, total: 0 };
  }
  var vals = gmLcHeroValues(lead, sig, now, opts.who);
  var conds = gmLcConditions(lead, sig);
  var title = gmLcT(def.hero.title), sentence = gmLcT(def.hero.sentence);
  var variants = def.hero.variants || [];
  for (var i = 0; i < variants.length; i++) {
    if (conds[variants[i].when]) {
      if (variants[i].title) { title = gmLcT(variants[i].title); }
      if (variants[i].sentence) { sentence = gmLcT(variants[i].sentence); }
      break;
    }
  }
  var hero = {
    title: gmLcFill(title, vals), sentence: gmLcFill(sentence, vals),
    button: gmLcFill(gmLcT(def.hero.button), vals), action: def.hero.action || "",
    thumbtackButton: def.hero.thumbtack_button && gmLcHas(lead.thumbtack_review_link) ? gmLcT(def.hero.thumbtack_button) : ""
  };
  if (stage === "follow_up" && Number(vals.touch) < 1) { hero.title = gmT("Follow-up", "Follow up"); }
  if (stage === "perdido" && !vals.lostFrom && vals.lostDate) { hero.sentence = gmT("Perdido no dia ", "Lost on ") + vals.lostDate + "."; }
  var items = [];
  (def.items || []).forEach(function(it) {
    if (it.only_when === "couple" && !gmLcIsCouple(lead)) { return; }
    if (it.tick === "margin_on_target" && gmCostsHidden()) { return; }
    var r = gmLcTick(it.tick, lead, sig);
    items.push({ key: it.key, tick: it.tick, label: gmLcT(it.label), field: it.field || null, done: r === true, pending: r === "pending", tappable: it.tappable !== false && !!it.field });
  });
  var done = items.filter(function(x) { return x.done; }).length;
  return { known: true, hero: hero, note: gmLcT(def.note), items: items, done: done, total: items.length };
}

// What tapping a missing item opens: just that field's existing editor, or the part of the card that holds it.
function gmLcNeedTarget(item, lead) {
  if (!item || item.tappable === false || !item.field) { return null; }
  switch (item.field) {
    case "phone": return { kind: "field", key: "telefone" };
    case "address":
      if (item.tick === "address_and_gate" && (gmLcHas(lead.addr_street) || gmLcHas(lead.address))) { return { kind: "field", key: "addr_access" }; }
      return { kind: "field", key: "addr_street" };
    case "service": return { kind: "field", key: "servico" };
    case "notes": return { kind: "field", key: "observacao" };
    case "estimate_date": return { kind: "field", key: "data_estimate" };
    case "next_action": return { kind: "field", key: "proxima_acao" };
    case "finance_status": return { kind: "fn", name: "gmLeadOpenFinance" };
    case "lost_reason": return { kind: "fn", name: "gmLeadOpenLostEdit" };
    case "contact_log": return { kind: "fn", name: "gmOpenContactLog" };
    case "contact_card": return { kind: "fn", name: "gmCardSendOpen" };
    case "decision_maker": return { kind: "fn", name: "gmLcPeopleOpen" };
    case "contract": return { kind: "fn", name: "gmLcContractOpen" };
    case "review": return { kind: "fn", name: "gmLcReviewPress" };
    case "files": return { kind: "fold", id: "files" };
    case "estimates": return { kind: "fold", id: "est" };
    case "costs": return { kind: "fold", id: "money" };
    default: return null;
  }
}

// ═══ Icons (stroked, same 24 grid) ═══════════════════════════════════════════
var GM_LC_ICONS = {
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>',
  pin: '<path d="M12 21s7-6.2 7-11.5A7 7 0 005 9.5C5 14.800 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  dollar: '<path d="M12 3v18M16.500 7.500C15.800 6.300 14.200 5.500 12 5.500c-2.600 0-4 1.200-4 3 0 4.200 8.500 2 8.500 6.500 0 1.800-1.700 3-4.500 3-2.300 0-4-.8-4.700-2.300"/>',
  doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 13h6M9 17h6"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="M15.500 8.500l-2 5-5 2 2-5z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  note: '<path d="M5 4h14v12l-5 5H5z"/><path d="M14 21v-5h5"/>',
  folder: '<path d="M3 6h7l2 2h9v11H3z"/>',
  cal: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  chev: '<path d="M9 6l6 6-6 6"/>',
  dots: '<circle cx="5" cy="12" r="1.200"/><circle cx="12" cy="12" r="1.200"/><circle cx="19" cy="12" r="1.200"/>',
  check: '<path d="M5 12.5l4.500 4.500L19 7.500"/>',
  chat: '<path d="M4 4h16a2 2 0 012 2v9a2 2 0 01-2 2H9l-5 4v-4H4a2 2 0 01-2-2V6a2 2 0 012-2z"/>'
};
function gmLcIcon(name) {
  return '<svg class="lc-svg" viewBox="0 0 24 24" aria-hidden="true">' + (GM_LC_ICONS[name] || "") + '</svg>';
}

// ═══ Helpers that read the page ══════════════════════════════════════════════
function gmLcFieldIdx(key) {
  var defs = gmLeadFieldDefs();
  for (var i = 0; i < defs.length; i++) { if (defs[i].key === key) { return i; } }
  return -1;
}
function gmLcEditJs(key) { return "gmEditLeadField(" + gmLcFieldIdx(key) + ")"; }
function gmLcDef(key) { return gmLeadFieldDefs()[gmLcFieldIdx(key)]; }

// A row for one editable field of the lead: the label and the shown value come from the same definition the old card uses.
function gmLcFieldRow(lead, key, icon, tour) {
  var def = gmLcDef(key);
  return gmSheetRowHtml(icon || "tag", gmT(def.pt, def.en), gmLeadFieldDisplay(lead, def), gmLcEditJs(key), tour || null);
}

function gmLcCurrent(leadId) { return !!(gmDetailLead && gmDetailLead.id === leadId && document.getElementById("lcRoot")); }

function gmLcSet(id, html) {
  var el = document.getElementById(id);
  if (el) { el.innerHTML = html; }
  return !!el;
}

// ═══ The card ════════════════════════════════════════════════════════════════
var GM_LC_FOLDS = [
  { id: "about",  cls: "about",  icon: "user",   pt: "Sobre eles", en: "About them" },
  { id: "job",    cls: "job",    icon: "pin",    pt: "O trabalho", en: "The job" },
  { id: "money",  cls: "money",  icon: "dollar", pt: "Valores", en: "Money" },
  { id: "est",    cls: "est",    icon: "doc",    pt: "Orçamentos e contrato", en: "Estimates and contract" },
  { id: "src",    cls: "src",    icon: "compass", pt: "De onde veio", en: "Where it came from" },
  { id: "ch",     cls: "hist",   icon: "clock",  pt: "Histórico de contatos", en: "Contact history" },
  { id: "st",     cls: "status", icon: "cal",    pt: "Situação e pausa", en: "Status and pause" },
  { id: "bk",     cls: "book",   icon: "cal",    pt: "Agendamento", en: "Booking" },
  { id: "notes",  cls: "note",   icon: "note",   pt: "Notas", en: "Notes" },
  { id: "files",  cls: "file",   icon: "folder", pt: "Arquivos", en: "Files and customer files" },
  { id: "hist",   cls: "hist2",  icon: "clock",  pt: "Histórico", en: "History" }
];

function gmLcFoldIsOpen(leadId, id) { return !!(gmLcFoldOpen[leadId] && gmLcFoldOpen[leadId][id]); }

function gmLcFoldHtml(lead, f, summary, content) {
  var open = gmLcFoldIsOpen(lead.id, f.id);
  return '<section class="lc-fold lc-fold-' + f.cls + (open ? " lc-open" : "") + '" id="lcfold-' + f.id + '">' +
    '<button' + ({ ch: ' data-help="contact-a-lead#contact#18"', about: ' data-help="lead-salesperson-and-filter#seller#3"', src: ' data-help="what-a-referred-person-sees#referral#14"', money: ' data-help="lead-salesperson-and-filter#seller#11"', job: ' data-help="lead-fields#fields#4"', est: ' data-help="estimate#create-send#4"', notes: ' data-help="lead-notes-files-history#lead#2"', files: ' data-help="lead-notes-files-history#lead#7"', hist: ' data-help="lead-notes-files-history#lead#13"' }[f.id] || "") + ' type="button" class="lc-fold-head" id="lch-' + f.id + '" aria-expanded="' + (open ? "true" : "false") + '" aria-controls="lcf-' + f.id + '" onclick="gmLcToggleFold(\'' + f.id + '\')">' +
      '<span class="lc-fi">' + gmLcIcon(f.icon) + '</span>' +
      '<span class="lc-fold-text"><span class="lc-ft">' + escHtml(gmT(f.pt, f.en)) + '</span><span class="lc-fs" id="lcs-' + f.id + '">' + summary + '</span></span>' +
      '<span class="lc-chev">' + gmLcIcon("chev") + '</span></button>' +
    '<div class="lc-fold-body" id="lcf-' + f.id + '"' + (open ? "" : " hidden") + '>' + content + '</div></section>';
}

function gmLcToggleFold(id, forceOpen) {
  var lead = gmDetailLead;
  var body = document.getElementById("lcf-" + id), head = document.getElementById("lch-" + id), sec = document.getElementById("lcfold-" + id);
  if (!lead || !body || !head || !sec) { return; }
  var open = forceOpen === true ? true : body.hidden;
  body.hidden = !open;
  head.setAttribute("aria-expanded", open ? "true" : "false");
  sec.classList.toggle("lc-open", open);
  if (!gmLcFoldOpen[lead.id]) { gmLcFoldOpen[lead.id] = {}; }
  gmLcFoldOpen[lead.id][id] = open;
  if (open && forceOpen === true && sec.scrollIntoView) { sec.scrollIntoView({ block: "start" }); }
}

function gmLcSourcesList(lead) {
  var list = [];
  try { var j = lead.sources_json ? JSON.parse(lead.sources_json) : null; if (Array.isArray(j)) { list = j.filter(function(x) { return gmLcHas(x); }); } } catch (e) { list = []; }
  if (!list.length && gmLcHas(lead.origem)) { list = [lead.origem]; }
  return list;
}

// The sources row. A lead can have more than one source once a merge keeps both (phase 4 fills sources_json).
function gmLcSourcesRowHtml(lead) {
  var list = gmLcSourcesList(lead).map(function(s) { return gmStatusLabel(s); });
  return gmSheetRowHtml("compass", gmT("Origem", "Source"), escHtml(list.join(gmT(" e ", " and ")) || (typeof gmLeadSourceFallback === "function" ? gmLeadSourceFallback(lead) : "")), gmLcEditJs("origem"), null,
    list.length > 1 ? "" : escHtml(gmT("Um lead pode ter mais de uma origem", "A lead can have more than one source")));
}

// ── Header ──────────────────────────────────────────────────────────────────
function gmLcHeaderHtml(lead) {
  var days = gmDaysSince(lead.stage_changed_at);
  var valor = gmLeadFieldDisplay(lead, gmLcDef("valor"));
  var fam = gmLcFamilyLine(lead);
  var famBtn = '<button data-help="lead-couple-and-people#people#4" type="button" class="lc-link" onclick="gmLcPeopleOpen()">' + escHtml(fam || gmLcIsCouple(lead) ? gmT("Editar", "Edit") : gmT("Adicionar cônjuge ou filhos", "Add spouse or kids")) + '</button>';
  return '<p class="lc-family">' + (fam ? escHtml(fam) + ". " : "") + famBtn + '</p>' +
    '<div class="lc-pillrow">' +
      '<button data-help="pipeline#lead-sheet#8" type="button" class="lc-pill lc-pill-stage" data-tour="crm-stage-change" aria-label="' + escHtml(gmT("Mudar estágio", "Change stage")) + '" onclick="gmOpenStagePicker()">' + escHtml(gmStageLabel(lead.estagio)) + '</button>' +
      (days !== null ? '<span class="lc-pill">' + escHtml(isEn() ? days + " day(s) in this stage" : days + " dia(s) neste estágio") + '</span>' : "") +
      '<button data-help="pipeline#lead-sheet#10" type="button" class="lc-pill lc-pill-value" aria-label="' + escHtml(gmT("Mudar valor estimado", "Change estimate value")) + '" onclick="' + gmLcEditJs("valor") + '">' +
        (valor ? valor : '<span class="lc-empty">' + escHtml(gmT("Valor não definido", "Value not set")) + '</span>') + '</button>' +
    '</div>';
}

// ── Person toggle, tiles, buttons (everything that follows the selected person) ──
function gmLcTagsHtml(lead, who) {
  var s = "";
  if (gmLcDefaultWho(lead) === who) { s += '<span class="lc-tag">' + escHtml(gmT("Ligações vão aqui", "Calls go here")) + '</span>'; }
  if (lead.decision_maker === who) { s += '<span class="lc-tag">' + escHtml(gmT("Decide", "Decides")) + '</span>'; }
  return s;
}

function gmLcPeopleToggleHtml(lead, who) {
  if (!gmLcIsCouple(lead)) { return ""; }
  var def = gmLcDefaultWho(lead);
  var s = '<div class="lc-people" role="group" aria-label="' + escHtml(gmT("Quem vai receber o contato", "Who the buttons go to")) + '">';
  ["primary", "spouse"].forEach(function(w) {
    var p = gmLcPerson(lead, w);
    s += '<button data-help="contact-a-lead#contact#9" type="button" class="lc-person' + (who === w ? " lc-on" : "") + '" aria-pressed="' + (who === w ? "true" : "false") + '" onclick="gmLcSelectPerson(\'' + w + '\')">' +
      '<span class="lc-pn">' + escHtml(p.first) + '</span><span class="lc-ps">' + escHtml(p.phone ? gmFmtPhone(p.phone) : gmT("Sem telefone", "No phone")) + '</span>' +
      '<span class="lc-tags">' + gmLcTagsHtml(lead, w) + '</span></button>';
  });
  var other = gmLcPerson(lead, who === "primary" ? "spouse" : "primary");
  var me = gmLcPerson(lead, who);
  s += '</div><p class="lc-hint">' + escHtml(who === def
    ? gmT("Os botões vão para " + me.first + ". Toque em " + other.first + " para trocar só desta vez.", "Buttons go to " + me.first + ". Tap " + other.first + " to switch for this time.")
    : gmT("Só desta vez: " + me.first + ". Na próxima volta para " + gmLcPerson(lead, def).first + ".", "This time only: " + me.first + ". Next time it goes back to " + gmLcPerson(lead, def).first + ".")) + '</p>';
  return s;
}

function gmLcTilesHtml(lead, who) {
  var p = gmLcPerson(lead, who);
  var tiles = gmLcTiles(lead, who);
  var to = gmLcIsCouple(lead) ? p.first : "";
  var icons = { call: "phone", text: "sms", whatsapp: "wa" };
  var s = '<div class="lc-tiles" data-tour="crm-detail-contact">';
  tiles.forEach(function(x) {
    var hl = ' data-help="contact-a-lead#contact#' + ({ call: 5, text: 6, whatsapp: 7 }[x.key] || 5) + '"';
    var cls = "lc-tile lc-tile-" + x.key + (x.preferred ? " lc-pref" : "");
    var inner = '<span class="lc-tic">' + gmIcon(icons[x.key]) + '</span><span class="lc-tl">' + escHtml(x.label) + '</span>' +
      (x.preferred ? '<span class="lc-pf">' + escHtml(gmT("Preferido", "Preferred")) + '</span>' : "");
    if (x.disabled) { s += '<span' + hl + ' class="' + cls + ' lc-off" role="link" aria-disabled="true">' + inner + '</span>'; return; }
    if (x.key === "call") {
      s += '<a' + hl + ' class="' + cls + '" href="' + gmCallHref(p.phone) + '" onclick="return gmStartCall(event, \'' + escHtml(String(p.phone).replace(/[^\d+() .-]/g, "")) + '\', \'' + gmLcJs(to) + '\')">' + inner + '</a>';
    } else if (x.key === "text") {
      s += '<a' + hl + ' class="' + cls + '" href="' + escHtml(gmLcSendHref("text", p.phone, "")) + '" onclick="gmLogOutreach(\'Text message\', \'' + gmLcJs(to) + '\')">' + inner + '</a>';
    } else {
      s += '<a' + hl + ' class="' + cls + '" href="' + escHtml(gmLcSendHref("whatsapp", p.phone, "")) + '" target="_blank" rel="noopener" onclick="gmLogOutreach(\'WhatsApp\', \'' + gmLcJs(to) + '\')">' + inner + '</a>';
    }
  });
  s += '</div><p class="lc-hint lc-hint-tight">';
  if (!gmLcHas(p.phone)) {
    s += escHtml(gmT("Nenhum telefone cadastrado", "No phone number on file")) + ' <button type="button" class="lc-link" onclick="' + (who === "spouse" ? "gmLcPeopleOpen()" : gmLcEditJs("telefone")) + '">' + escHtml(gmT("Adicionar", "Add")) + '</button>. ';
  } else if (p.pref) {
    var pl = { call: gmT("ligar", "call"), text: gmT("mensagem", "text"), whatsapp: "WhatsApp" }[p.pref] || p.pref;
    s += escHtml(gmT(p.first + " prefere " + pl + ". ", p.first + " likes " + pl + " best. ")) + '<button type="button" class="lc-link" onclick="gmLcPeopleOpen()">' + escHtml(gmT("Mudar", "Change")) + '</button>';
  }
  s += "</p><p class=\"lc-hint lc-hint-tight\">";
  if (gmLcHas(lead.email)) {
    s += '<a data-help="contact-a-lead#contact#8" class="lc-link" href="mailto:' + escHtml(lead.email) + '" onclick="gmLogOutreach(\'Email\', \'' + gmLcJs(to) + '\')">' + escHtml(gmT("Enviar email para ", "Email ") + (gmLcIsCouple(lead) ? p.first : "")).trim() + '</a>';
  } else {
    s += escHtml(gmT("Nenhum email cadastrado", "No email on file")) + ' <button data-help="contact-a-lead#contact#8" type="button" class="lc-link" onclick="' + gmLcEditJs("email") + '">' + escHtml(gmT("Adicionar", "Add")) + '</button>';
  }
  return s + '</p>';
}

// ── Booking: the button, only on New Lead and Contacted, only when booking is on ──
function gmLcStageTakesBooking(stage) { return stage === "novo_lead" || stage === "contato_feito"; }

function gmLcBookingInnerHtml(lead) {
  if (!gmLcStageTakesBooking(lead.estagio)) { return ""; }
  var st = gmBkLeadState[lead.id];
  if (!st) {
    if (gmLcBkFailed[lead.id]) { return '<p class="lc-hint">' + escHtml(gmT("Não foi possível ler o agendamento online.", "Could not read the online booking status.")) + ' <button type="button" class="lc-link" onclick="gmLcLoadBooking(\'' + gmLcJs(lead.id) + '\')">' + escHtml(gmT("Tentar de novo", "Try again")) + '</button></p>'; }
    return "";
  }
  if (st.enabled) {
    return '<button data-help="pipeline#lead-sheet#3" type="button" class="lc-btn lc-btn-block" onclick="gmBkSendOpen(\'' + gmLcJs(lead.id) + '\')">' + escHtml(gmT("Enviar link de agendamento", "Send booking link")) + '</button>';
  }
  if (gmIsSeller()) { return ""; }
  return '<p class="lc-hint"><button type="button" class="lc-link" onclick="gmLcOpenBookingSettings()">' + escHtml(gmT("Configurar o agendamento em Ajustes", "Set up booking in Settings")) + '</button></p>';
}

function gmLcBookingButtonHtml(lead) {
  return '<div class="lc-booking" id="lcBookingBox" data-lead="' + escHtml(lead.id) + '">' + gmLcBookingInnerHtml(lead) + '</div>';
}

function gmLcOpenBookingSettings() {
  gmSheetClose();
  if (typeof switchTab === "function") { switchTab("gmestimates"); }
  if (typeof gmEstimatesGo === "function") { gmEstimatesGo("settings"); }
}

function gmLcLoadBooking(leadId) {
  delete gmLcBkFailed[leadId];
  gmApi("leads/" + encodeURIComponent(leadId) + "/booking").then(function(d) {
    gmBkLeadState[leadId] = d;
    gmLcRefreshBooking(leadId);
  }).catch(function(e) {
    gmLcBkFailed[leadId] = true;
    console.error("booking state", e);
    gmLcRefreshBooking(leadId);
  });
}

function gmLcRefreshBooking(leadId) {
  if (!gmLcCurrent(leadId)) { return; }
  var lead = gmDetailLead;
  gmLcSet("lcBookingBox", gmLcBookingInnerHtml(lead));
  gmLcSet("lcf-bk", gmLcBookingFoldInner(lead));
  gmLcSet("lcs-bk", gmLcBookingSummary(lead));
  gmLcSet("lcNext", gmLcNextInnerHtml(lead));
  if (typeof gmTplQuickDraw === "function") { gmTplQuickDraw(); }
}

function gmLcContactActionsHtml(lead) {
  var sig = gmLcSignalsFor(lead.id);
  var sent = sig.loaded.events && (sig.events || []).some(function(e) { return e.action === "contact_card_sent"; });
  return '<div class="lc-duo">' +
    '<button data-help="contact-card#card#8" type="button" class="lc-btn lc-btn-two" onclick="gmCardSendOpen(\'' + gmLcJs(lead.id) + '\')">' + escHtml(sent ? gmT("Cartão de contato enviado", "Contact card sent") : gmT("Enviar cartão de contato", "Send contact card")) + '</button>' +
    '<button data-help="pipeline#lead-sheet#5" type="button" class="lc-btn lc-btn-two" onclick="gmLcTemplatesOpen()">' + escHtml(gmT("Todos os modelos", "All templates")) + '</button></div>';
}

// ── Next step card: the one hero ──────────────────────────────────────────────
function gmLcNeedsForLead(lead) {
  return gmLcNeedsBuild(gmConfig && gmConfig.stage_needs, lead.estagio, lead, gmLcSignalsFor(lead.id), { who: gmLcWho(lead) });
}

function gmLcHeroButtonHtml(lead, hero) {
  var who = gmLcWho(lead), p = gmLcPerson(lead, who);
  var action = hero.action;
  var st = gmBkLeadState[lead.id];
  if (action === "booking" && st && !st.enabled) { action = "call"; hero = { title: hero.title, sentence: hero.sentence, button: gmT("Ligar para ", "Call ") + p.first }; }
  if (action === "call") {
    if (!gmLcHas(p.phone)) { return '<span class="lc-btn lc-btn-block lc-off" role="link" aria-disabled="true">' + escHtml(gmT("Nenhum telefone cadastrado", "No phone number on file")) + '</span>'; }
    return '<a class="lc-btn lc-btn-block" href="' + gmCallHref(p.phone) + '" onclick="return gmStartCall(event, \'' + escHtml(String(p.phone).replace(/[^\d+() .-]/g, "")) + '\', \'' + gmLcJs(gmLcIsCouple(lead) ? p.first : "") + '\')">' + escHtml(hero.button) + '</a>';
  }
  var fn = { booking: "gmBkSendOpen('" + gmLcJs(lead.id) + "')", estimate: "gmEstWizardOpenForLead(gmDetailLead)", quick_texts: "gmLcQuickTextsOpen()",
    contract: "gmLcContractOpen()", review: "gmLcReviewPress('google')" }[action];
  if (!fn) { return ""; }
  var wait = action === "booking" && !st && !gmLcBkFailed[lead.id];
  return '<button' + (action === "review" ? ' data-help="ask-for-google-review#review#11"' : "") + ' type="button" class="lc-btn lc-btn-block"' + (wait ? ' disabled aria-busy="true"' : "") + ' onclick="' + fn + '">' + escHtml(hero.button) + '</button>';
}

function gmLcNextInnerHtml(lead) {
  var r = gmLcNeedsForLead(lead);
  var sig = gmLcSignalsFor(lead.id);
  var s = '<h3 class="lc-next-title">' + escHtml(r.hero.title) + '</h3>';
  if (r.hero.sentence) { s += '<p class="lc-next-sentence">' + escHtml(r.hero.sentence) + '</p>'; }
  var cardSent = sig.loaded.events && (sig.events || []).some(function(e) { return e.action === "contact_card_sent"; });
  if (r.note && !cardSent) { s += '<p class="lc-next-sentence">' + escHtml(r.note) + '</p>'; }
  if (r.hero.button) { s += gmLcHeroButtonHtml(lead, r.hero); }
  if (r.hero.thumbtackButton) { s += '<button type="button" class="lc-btn lc-btn-two lc-btn-block lc-gap" onclick="gmLcReviewPress(\'thumbtack\')">' + escHtml(r.hero.thumbtackButton) + '</button>'; }
  if (r.items.length) {
    s += '<div class="lc-needs"><div class="lc-needs-head"><span>' + escHtml(gmT("O que esta etapa precisa", "What this stage needs")) + '</span><span>' + escHtml(isEn() ? r.done + " of " + r.total : r.done + " de " + r.total) + '</span></div>';
    r.items.forEach(function(it, i) {
      var cls = "lc-need" + (it.done ? " lc-done" : "") + (it.pending ? " lc-wait" : "");
      var dot = '<span class="lc-dot">' + (it.done ? gmLcIcon("check") : "") + '</span><span class="lc-nl">' + escHtml(it.label) + '</span>';
      if (!it.done && !it.pending && it.tappable) {
        s += '<button type="button" class="' + cls + '" onclick="gmLcNeedTap(' + i + ')">' + dot + '<span class="lc-add">' + escHtml(gmT("Adicionar", "Add")) + '</span></button>';
      } else {
        s += '<div class="' + cls + '">' + dot + '</div>';
      }
    });
    s += '<p class="lc-foot">' + escHtml(gmT("São só lembretes. Nada aqui impede você de mover o lead.", "These are reminders. Nothing here ever stops you from moving the lead.")) + '</p></div>';
  }
  return s;
}

function gmLcNeedTap(i) {
  var lead = gmDetailLead;
  if (!lead) { return; }
  var item = gmLcNeedsForLead(lead).items[i];
  gmLcRunTarget(gmLcNeedTarget(item, lead));
}

function gmLcRunTarget(target) {
  var lead = gmDetailLead;
  if (!target || !lead) { return; }
  if (target.kind === "field") { gmEditLeadField(gmLcFieldIdx(target.key)); return; }
  if (target.kind === "fold") { gmLcToggleFold(target.id, true); return; }
  if (target.name === "gmLeadOpenFinance") { gmLeadOpenFinance(); }
  else if (target.name === "gmLeadOpenLostEdit") { gmLeadOpenLostEdit(); }
  else if (target.name === "gmOpenContactLog") { gmOpenContactLog(); }
  else if (target.name === "gmCardSendOpen") { gmCardSendOpen(lead.id); }
  else if (target.name === "gmLcPeopleOpen") { gmLcPeopleOpen(); }
  else if (target.name === "gmLcContractOpen") { gmLcContractOpen(); }
  else if (target.name === "gmLcReviewPress") { gmLcReviewPress("google"); }
}

function gmLcContractOpen() {
  var lead = gmDetailLead;
  if (!lead) { return; }
  var c = gmLcLeadContract(lead, gmLcSignalsFor(lead.id));
  if (c) { gmOpenContract(c.id); return; }
  gmToast(gmT("Este lead ainda não tem contrato. Veja Orçamentos e contrato.", "This lead has no contract yet. See Estimates and contract."));
  gmLcToggleFold("est", true);
}

function gmLcSelectPerson(who) {
  var lead = gmDetailLead;
  if (!lead || !gmLcIsCouple(lead)) { return; }
  gmLcSelLead = lead.id;
  gmLcSel = who === "spouse" ? "spouse" : "primary";
  gmLcRenderPersonBlocks(lead);
}

function gmLcRenderPersonBlocks(lead) {
  var who = gmLcWho(lead);
  gmLcSet("lcPerson", gmLcPeopleToggleHtml(lead, who) + gmLcTilesHtml(lead, who));
  gmLcSet("lcNext", gmLcNextInnerHtml(lead));
  if (typeof gmTplQuickDraw === "function") { gmTplQuickDraw(); }
}

// ── Hooks for the later phases ─────────────────────────────────────────────────
function gmLcInfoSheet(title, text) {
  gmSheetOpen(escHtml(title), '<p class="muted">' + escHtml(text) + '</p>' +
    '<button type="button" class="lc-btn lc-btn-block lc-gap" onclick="gmRenderLeadSheet()">' + escHtml(gmT("Voltar", "Back")) + '</button>', "lc-info");
}
// Fallbacks: lead-card-templates.js (loaded after this file) replaces both with the real All templates sheet and Quick texts.
function gmLcTemplatesOpen() { gmLcInfoSheet(gmT("Modelos de mensagem", "Message templates"), gmT("Ainda não disponível.", "Not available yet.")); }
function gmLcQuickTextsOpen() { gmLcTemplatesOpen(); }
// Google and Thumbtack review buttons: phase 5.
function gmLcReviewPress(target) { gmLcInfoSheet(target === "thumbtack" ? gmT("Avaliação no Thumbtack", "Thumbtack review") : gmT("Avaliação no Google", "Google review"), gmT("Ainda não disponível.", "Not available yet.")); }
// Merge with another lead: phase 4.
function gmLcMergeOpen() { gmLcInfoSheet(gmT("Unir com outro lead", "Merge with another lead"), gmT("Ainda não disponível.", "Not available yet.")); }

// ── The three dots menu ───────────────────────────────────────────────────────
function gmLcMenuOpen() {
  var lead = gmDetailLead;
  if (!lead) { return; }
  var row = function(label, js, help) { return gmSheetRowHtml("chevron", escHtml(label), "<span></span>", js, "", "", help); };
  var rows = row(gmT("Editar pessoas, filhos e preferências", "Edit people, kids and preferences"), "gmLcPeopleOpen()") +
    row(gmT("Enviar cartão de contato", "Send contact card"), "gmCardSendOpen('" + gmLcJs(lead.id) + "')") +
    row(gmT("Unir com outro lead", "Merge with another lead"), "gmLcMergeOpen()", "lead-duplicates-and-past-work#manual#2") +
    (lead.estagio !== "perdido" && lead.estagio !== "fechado" ? row(gmT("Pausar este lead", "Pause this lead"), "gmLeadOpenPause()") : "");
  gmSheetOpen(escHtml(gmT("Mais", "More")), '<div class="gm-sheet-group lc-menu">' + rows + '</div>' +
    '<button type="button" class="lc-btn lc-btn-two lc-btn-block lc-gap" onclick="gmRenderLeadSheet()">' + escHtml(gmT("Voltar", "Back")) + '</button>', "lc-menu");
}

// ── People sheet ──────────────────────────────────────────────────────────────
var gmLcDraft = null;

function gmLcPeopleOpen() {
  var lead = gmDetailLead;
  if (!lead) { return; }
  gmLcDraft = {
    leadId: lead.id, couple: gmLcIsCouple(lead) || Number(lead.is_couple) === 1,
    p: [
      { name: lead.cliente || "", phone: lead.telefone || "", pref: lead.pref_method_primary || "", lang: lead.lang_primary || "" },
      { name: lead.spouse_name || "", phone: lead.spouse_phone || "", pref: lead.pref_method_spouse || "", lang: lead.lang_spouse || "" }
    ],
    def: gmLcDefaultWho(lead), dec: lead.decision_maker || "", kids: Number(lead.has_kids) === 1, kidNames: lead.kids_names || "", err: "", busy: false
  };
  gmLcPeopleRender();
}

function gmLcDraftSet(i, key, value) { if (gmLcDraft) { gmLcDraft.p[i][key] = value; } }
function gmLcDraftKids(value) { if (gmLcDraft) { gmLcDraft.kidNames = value; } }

function gmLcPeopleRender() {
  var d = gmLcDraft;
  if (!d) { return; }
  var s = "";
  for (var i = 0; i < (d.couple ? 2 : 1); i++) {
    var q = d.p[i], w = i === 0 ? "primary" : "spouse";
    s += '<div class="lc-pcard"><h4>' + escHtml(gmT("Pessoa ", "Person ") + (i + 1)) + '</h4>' +
      '<div class="lc-field"><label for="lcpn' + i + '">' + escHtml(gmT("Nome", "Name")) + '</label><input id="lcpn' + i + '" type="text" autocomplete="off" value="' + escHtml(q.name) + '" oninput="gmLcDraftSet(' + i + ', \'name\', this.value)"></div>' +
      '<div class="lc-field"><label for="lcpp' + i + '">' + escHtml(gmT("Telefone", "Phone") + (i === 1 ? gmT(" (opcional)", " (optional)") : "")) + '</label><input id="lcpp' + i + '" type="tel" autocomplete="off" value="' + escHtml(q.phone) + '" oninput="gmLcDraftSet(' + i + ', \'phone\', this.value)"></div>' +
      '<div class="lc-field"><span class="lc-label">' + escHtml(gmT("Jeito preferido de falar", "Preferred way to reach")) + '</span><div class="lc-seg" role="group">';
    [["", gmT("Nenhum", "None")], ["call", gmT("Ligar", "Call")], ["text", gmT("SMS", "Text")], ["whatsapp", "WhatsApp"]].forEach(function(o) {
      s += '<button type="button" class="' + (q.pref === o[0] ? "lc-on" : "") + '" aria-pressed="' + (q.pref === o[0] ? "true" : "false") + '" onclick="gmLcDraftPref(' + i + ', \'' + o[0] + '\')">' + escHtml(o[1]) + '</button>';
    });
    s += '</div></div><div class="lc-field"><label for="lcpl' + i + '">' + escHtml(gmT("Idioma", "Language")) + '</label><select id="lcpl' + i + '" onchange="gmLcDraftSet(' + i + ', \'lang\', this.value)">';
    [["", i === 0 ? gmT("Não definido", "Not set") : gmT("Igual à primeira pessoa", "Same as the first person")], ["en", gmLcLangLabel("en")], ["pt", gmLcLangLabel("pt")], ["es", gmLcLangLabel("es")]].forEach(function(o) {
      s += '<option value="' + o[0] + '"' + (q.lang === o[0] ? " selected" : "") + '>' + escHtml(o[1]) + '</option>';
    });
    s += '</select></div>';
    if (d.couple) {
      s += '<button data-help="lead-couple-and-people#people#10" type="button" class="lc-radio' + (d.def === w ? " lc-on" : "") + '" aria-pressed="' + (d.def === w ? "true" : "false") + '" onclick="gmLcDraftDefault(\'' + w + '\')"><i></i>' + escHtml(gmT("Ligações e mensagens vão para esta pessoa", "Calls and texts go to this person")) + '</button>' +
        '<button data-help="lead-couple-and-people#people#11" type="button" class="lc-radio' + (d.dec === w ? " lc-on" : "") + '" aria-pressed="' + (d.dec === w ? "true" : "false") + '" onclick="gmLcDraftDecider(\'' + w + '\')"><i></i>' + escHtml(gmT("Quem decide", "Decision maker")) + '</button>';
    }
    s += '</div>';
  }
  s += d.couple
    ? '<button type="button" class="lc-btn lc-btn-two lc-btn-block lc-gap" onclick="gmLcDraftCouple(false)">' + escHtml(gmT("Remover a segunda pessoa", "Remove second person")) + '</button>'
    : '<button data-help="lead-couple-and-people#people#7" type="button" class="lc-btn lc-btn-two lc-btn-block lc-gap" onclick="gmLcDraftCouple(true)">' + escHtml(gmT("Adicionar cônjuge ou parceiro(a)", "Add spouse or partner")) + '</button>';
  s += '<div class="lc-pcard"><h4>' + escHtml(gmT("Filhos", "Kids")) + '</h4><button data-help="lead-couple-and-people#people#12" type="button" class="lc-radio' + (d.kids ? " lc-on" : "") + '" aria-pressed="' + (d.kids ? "true" : "false") + '" onclick="gmLcDraftKidsToggle()"><i></i>' + escHtml(gmT("Tem filhos", "Has kids")) + '</button>' +
    (d.kids ? '<div class="lc-field"><label for="lcpk">' + escHtml(gmT("Nomes (opcional, ajuda você a lembrar)", "Names (optional, helps you remember them)")) + '</label><input id="lcpk" type="text" maxlength="300" autocomplete="off" value="' + escHtml(d.kidNames) + '" oninput="gmLcDraftKids(this.value)"></div>' : "") + '</div>';
  s += '<p class="lc-error" id="lcPeopleErr" role="alert">' + escHtml(d.err) + '</p>' +
    '<button data-help="lead-couple-and-people#people#14" type="button" class="lc-btn lc-btn-block"' + (d.busy ? ' disabled aria-busy="true"' : "") + ' onclick="gmLcPeopleSave()">' + escHtml(d.busy ? gmT("Salvando…", "Saving…") : gmT("Salvar", "Save")) + '</button>' +
    '<button type="button" class="lc-btn lc-btn-two lc-btn-block lc-gap"' + (d.busy ? " disabled" : "") + ' onclick="gmRenderLeadSheet()">' + escHtml(gmT("Cancelar", "Cancel")) + '</button>';
  gmSheetOpen(escHtml(gmT("Pessoas", "People")), s, "lc-people");
}

function gmLcDraftPref(i, v) { if (gmLcDraft) { gmLcDraft.p[i].pref = v; gmLcPeopleRender(); } }
function gmLcDraftDefault(w) { if (gmLcDraft) { gmLcDraft.def = w; gmLcPeopleRender(); } }
function gmLcDraftDecider(w) { if (gmLcDraft) { gmLcDraft.dec = gmLcDraft.dec === w ? "" : w; gmLcPeopleRender(); } }
function gmLcDraftCouple(on) {
  var d = gmLcDraft;
  if (!d) { return; }
  d.couple = !!on;
  if (!on) { d.def = "primary"; if (d.dec === "spouse") { d.dec = ""; } d.p[1] = { name: "", phone: "", pref: "", lang: "" }; }
  gmLcPeopleRender();
}
function gmLcDraftKidsToggle() { if (gmLcDraft) { gmLcDraft.kids = !gmLcDraft.kids; gmLcPeopleRender(); } }

// The fields that changed, in the shapes the lead PUT accepts. Cleared values go as null.
function gmLcPeoplePayload(lead, d) {
  var orNull = function(v) { v = String(v === null || v === undefined ? "" : v).trim(); return v === "" ? null : v; };
  var want = {
    cliente: String(d.p[0].name).trim(),
    telefone: orNull(d.p[0].phone),
    is_couple: d.couple ? 1 : 0,
    spouse_name: d.couple ? orNull(d.p[1].name) : null,
    spouse_phone: d.couple ? orNull(d.p[1].phone) : null,
    has_kids: d.kids ? 1 : 0,
    kids_names: d.kids ? orNull(d.kidNames) : null,
    decision_maker: d.couple ? orNull(d.dec) : orNull(d.dec === "primary" ? "primary" : ""),
    default_contact: d.couple ? d.def : "primary",
    pref_method_primary: orNull(d.p[0].pref),
    pref_method_spouse: d.couple ? orNull(d.p[1].pref) : null,
    lang_primary: orNull(d.p[0].lang),
    lang_spouse: d.couple ? orNull(d.p[1].lang) : null
  };
  var out = {};
  Object.keys(want).forEach(function(k) {
    var cur = lead[k] === undefined || lead[k] === "" ? null : lead[k];
    if (k === "is_couple" || k === "has_kids") { cur = Number(lead[k]) === 1 ? 1 : 0; }
    if (k === "default_contact") { cur = lead[k] || "primary"; }
    if (String(cur) !== String(want[k])) { out[k] = want[k]; }
  });
  return out;
}

function gmLcPeopleSave() {
  var d = gmLcDraft, lead = gmDetailLead;
  if (!d || !lead || d.busy) { return; }
  var err = "";
  if (!String(d.p[0].name).trim()) { err = gmT("O nome do cliente é obrigatório.", "Client name is required."); }
  else if (d.couple && !String(d.p[1].name).trim()) { err = gmT("Escreva o nome da segunda pessoa ou remova-a.", "Write the second person's name, or remove them."); }
  if (err) { d.err = err; gmLcSet("lcPeopleErr", escHtml(err)); return; }
  var payload = gmLcPeoplePayload(lead, d);
  var keys = Object.keys(payload);
  if (!keys.length) { gmLcDraft = null; gmRenderLeadSheet(); return; }
  d.busy = true; d.err = "";
  gmLcPeopleRender();
  var first = keys[0], extra = {};
  keys.slice(1).forEach(function(k) { extra[k] = payload[k]; });
  gmSaveLeadField(first, payload[first], function() { gmLcDraft = null; gmLcSel = ""; gmRenderLeadSheet(); }, null, null, extra, function(e) {
    d.busy = false; d.err = (e && e.message) || gmT("Não foi possível salvar.", "Could not save.");
    gmLcPeopleRender();
  });
}

// ── Sections: the rows ────────────────────────────────────────────────────────
function gmLcAboutHtml(lead) {
  var rows = gmSheetRowHtml("user", gmT("Pessoas", "People"), escHtml(gmLcNames(lead).title), "gmLcPeopleOpen()") +
    gmSheetRowHtml("phone", gmT("Telefone", "Phone"), escHtml(gmLcHas(lead.telefone) ? gmFmtPhone(lead.telefone) : ""), gmLcEditJs("telefone")) +
    (gmLcIsCouple(lead) ? gmSheetRowHtml("phone", gmT("Telefone de ", "Phone of ") + escHtml(gmLcFirstName(lead.spouse_name)), escHtml(gmLcHas(lead.spouse_phone) ? gmFmtPhone(lead.spouse_phone) : ""), "gmLcPeopleOpen()") : "") +
    gmLcFieldRow(lead, "email", "mail") +
    gmSheetRowHtml("users", gmT("Filhos", "Kids"), escHtml(Number(lead.has_kids) === 1 ? (gmLcHas(lead.kids_names) ? lead.kids_names : gmT("Sim", "Yes")) : ""), "gmLcPeopleOpen()") +
    (gmLcIsCouple(lead) ? gmSheetRowHtml("check", gmT("Quem decide", "Decision maker"), escHtml(lead.decision_maker === "spouse" ? gmLcFirstName(lead.spouse_name) : (lead.decision_maker === "primary" ? gmLcFirstName(lead.cliente) : "")), "gmLcPeopleOpen()") : "") +
    gmSheetRowHtml("compass", gmT("Idioma", "Language"), escHtml(gmLcLangLabel(lead.lang_primary)), "gmLcPeopleOpen()") +
    (gmIsSeller() || gmListEmpty(gmConfig.config.vendedores) ? "" : gmLcFieldRow(lead, "vendedor", "person")) +
    gmLcFieldRow(lead, "vendedor_secundario", "person");
  return rows;
}

function gmLcAddressRowsHtml(lead) {
  var hasStruct = gmLeadHasStructuredAddr(lead);
  var open = gmLcFoldIsOpen(lead.id, "addr");
  var line = hasStruct ? gmLeadAddressLine(lead) : "";
  return (hasStruct ? "" : (lead.address || lead.city ? gmSheetRowHtml("map-pin", gmT("Endereço (antigo)", "Address (legacy)"), escHtml(gmLeadAddressLine(lead)), null, null,
      escHtml(gmT("Digitado como texto em um lead antigo. Continua aqui.", "Typed as plain text on an older lead. It stays."))) : "")) +
    gmSheetRowHtml("map-pin", gmT("Endereço", "Address"), escHtml(line), "gmLcToggleAddress()", null,
      escHtml(gmT("Rua, cidade, estado, CEP", "Street, city, state, ZIP"))) +
    '<div class="lc-addr" id="lcAddrRows"' + (open ? "" : " hidden") + '>' +
      gmLcFieldRow(lead, "addr_street", "map-pin") + gmLcFieldRow(lead, "addr_city", "building") + gmLcFieldRow(lead, "addr_state", "compass") + gmLcFieldRow(lead, "addr_zip", "tag") + '</div>';
}

function gmLcToggleAddress() {
  var lead = gmDetailLead, box = document.getElementById("lcAddrRows");
  if (!lead || !box) { return; }
  box.hidden = !box.hidden;
  if (!gmLcFoldOpen[lead.id]) { gmLcFoldOpen[lead.id] = {}; }
  gmLcFoldOpen[lead.id].addr = !box.hidden;
}

function gmLcJobHtml(lead) {
  var noCycle = gmListEmpty(gmConfig.config.cycle_months);
  return gmLcFieldRow(lead, "servico", "briefcase") + gmLcFieldRow(lead, "servico_desc", "tag") + gmLcFieldRow(lead, "observacao", "tag") +
    gmLcAddressRowsHtml(lead) + gmLocationRowHtml("lead") + gmLcFieldRow(lead, "addr_access", "key") +
    gmLcFieldRow(lead, "data_estimate", "calendar") + gmLcFieldRow(lead, "data_lead", "calendar") +
    (noCycle ? "" : gmLcFieldRow(lead, "mes_lead", "tag") + gmLcFieldRow(lead, "mes_fechamento", "tag"));
}

function gmLcMarginHtml(lead) {
  var target = (gmLeadsData && gmLeadsData.target_margin !== undefined) ? gmLeadsData.target_margin : null;
  var html = "", sub = "";
  if (lead.margem_pct !== null && lead.margem_pct !== undefined) {
    if (lead.alvo_ok === null || lead.alvo_ok === undefined) {
      html = '<span class="muted">' + fmtNum(lead.margem_pct, "percent") + '</span>';
      sub = gmT("sem margem alvo definida, não dá para dizer se está no alvo", "no target margin set, cannot say whether this is on target");
    } else if (lead.alvo_ok) {
      html = '<span class="gm-ok">&#10003; ' + fmtNum(lead.margem_pct, "percent") + '</span>';
    } else {
      html = '<span class="gm-warn">&#9888; ' + fmtNum(lead.margem_pct, "percent") + '</span>';
      sub = gmT("abaixo do alvo de ", "below the target of ") + fmtNum(target, "percent");
    }
  }
  return { html: html, sub: sub };
}

function gmLcMoneyHtml(lead) {
  var noCosts = gmCostsHidden();
  var s = gmThreePricesHtml(lead);
  s += gmSheetSection(noCosts ? gmT("Comissão", "Commission") : gmT("Custos", "Costs"),
    (noCosts ? "" : gmLcFieldRow(lead, "material", "tag") + gmLcFieldRow(lead, "mao_de_obra", "users") + gmLcFieldRow(lead, "outros", "tag") + gmLcFieldRow(lead, "custo_administrativo", "tag")) +
    gmLcFieldRow(lead, "comissao", "users") +
    (lead.comissao_dividida && lead.comissao_vendedor !== null && lead.comissao_vendedor !== undefined
      ? gmSheetRowHtml("users", gmT("Dividida 50/50", "Split 50/50"), escHtml(fmtNum(lead.comissao_vendedor, "currency")) + gmT(" para cada vendedor", " to each salesperson")) : "") +
    (noCosts ? "" : gmLcFieldRow(lead, "imposto", "tag")));
  var mg = gmLcMarginHtml(lead);
  var editable = !!(lead.valor && lead.valor > 0);
  s += gmSheetSection(gmT("Resultado", "Result"),
    (noCosts ? "" : gmSheetRowHtml("dollar", gmT("Custo total", "Total cost"), escHtml(fmtNum(lead.custo_total, "currency")))) +
    gmSheetRowHtml("users", gmT("Comissão (%)", "Commission (%)"), lead.comissao_pct === null || lead.comissao_pct === undefined ? "" : escHtml(fmtNum(lead.comissao_pct, "percent")),
      editable ? "gmEditLeadComissaoPct()" : null, null,
      editable ? gmT("de " + fmtNum(lead.valor, "currency") + " (valor bruto). Toque para mudar.", "of " + fmtNum(lead.valor, "currency") + " (gross sale). Tap to change.") : gmT("Toque em Valor não definido, no alto do card, para definir o valor primeiro.", "Tap Value not set at the top of the card to set the value first.")) +
    (noCosts ? "" : gmSheetRowHtml("dollar", gmT("Lucro", "Profit"), lead.lucro === null || lead.lucro === undefined ? "" : escHtml(fmtNum(lead.lucro, "currency"))) +
      gmSheetRowHtml("compass", gmT("Margem", "Margin"), mg.html, null, null, mg.sub)),
    gmT("calculado automaticamente", "calculated automatically"));
  var fin = lead.finance_status ? gmFinanceLabel(lead.finance_status) + (lead.finance_status === "other" && lead.finance_status_other ? ": " + lead.finance_status_other : "") : "";
  var finSub = lead.finance_status === "not_approved" && lead.estagio !== "perdido"
    ? gmT("Se você perder este lead, o motivo provavelmente é: ", "If you lose this lead, the reason is probably: ") + gmLostReasonLabel("cant_afford") + "." : "";
  s += gmSheetSection(gmT("Financiamento", "Finance"),
    gmSheetRowHtml("dollar", gmT("Situação do financiamento", "Finance status"), fin ? escHtml(fin) : "", "gmLeadOpenFinance()", null, finSub ? escHtml(finSub) : "") +
    gmLcFieldRow(lead, "status_financiamento", "tag"));
  return s;
}

function gmLcSourceHtml(lead) {
  return gmLcSourcesRowHtml(lead) +
    gmSheetRowHtml("handshake", gmT("Parceiro", "Partner"), gmLeadFieldDisplay(lead, gmLcDef("parceiro_id")), gmLcEditJs("parceiro_id"), "crm-lead-partner") +
    gmLeadReferralHtml(lead) + gmMetaLeadHtml(lead) + gmThumbtackLeadHtml(lead);
}

function gmLcContactHistoryHtml(lead) {
  var firstAt = lead.primeiro_contato || lead.data_contato || null;
  var utc = !!lead.primeiro_contato;
  return gmSheetRowHtml("repeat", gmT("Nº follow-ups", "# follow-ups"), String(lead.contatos_count || 0), "gmOpenContactLog()", "crm-followups", gmT("Toque para ver o histórico", "Tap to see the history")) +
    gmSheetRowHtml("clock", gmT("1º contato", "First contacted"), firstAt ? escHtml(gmRelativeAge(firstAt)) : "", null, null,
      firstAt ? escHtml(utc ? formatDateTimeUTC(firstAt) : formatDateTime(firstAt)) : "") +
    '<div id="lcRecent" class="lc-recent">' + gmLcRecentContactsHtml(lead) + '</div>';
}

// ── Phone calls on the customer card (phone add-on, phase 1) ────────────────────────────────────────────────────
// A call matched to this customer shows in the History list as "Phone call" / "Ligação" with its time and the one line summary.
// Asked only while the business has the add-on on (window.PORTAL_PHONE_ON, set by portal.html); with it off nothing shows and no request is made.
// The Worker returns an owner everything and a salesperson only their own customers' calls. A failure is written to the console with
// the call, the status and the count, and a quiet line says the calls did not load.
var gmLcPhoneCalls = {};   // lead id -> { calls: [...], loading } or { failed: true }
function gmLcPhoneLoad(leadId) {
  if (window.PORTAL_PHONE_ON !== true || typeof apiFetch !== "function" || !leadId || (gmLcPhoneCalls[leadId] && gmLcPhoneCalls[leadId].loading)) { return; }
  // Asked again each time the card opens, so a call that came in since shows. While it loads the lines already known stay.
  gmLcPhoneCalls[leadId] = { calls: gmLcPhoneCalls[leadId] && gmLcPhoneCalls[leadId].calls || [], loading: true };
  apiFetch("/api/phone/calls?lead_id=" + encodeURIComponent(leadId) + "&limit=5").then(function(res) {
    return res.json().then(function(body) { return { ok: res.ok, status: res.status, body: body || {} }; });
  }).then(function(x) {
    if (!x.ok) {
      console.log("phone history: GET /api/phone/calls answered " + x.status + " (" + String(x.body.error || "no message") + ", 0 calls shown)");
      gmLcPhoneCalls[leadId] = { failed: true };
    } else {
      gmLcPhoneCalls[leadId] = { calls: x.body.calls || [], tz: x.body.tz || null };
    }
    if (typeof gmRenderLeadHistory === "function") { gmRenderLeadHistory(leadId); }
  }).catch(function(e) {
    console.log("phone history: GET /api/phone/calls did not answer: " + (e && e.message ? e.message : e) + " (0 calls shown)");
    gmLcPhoneCalls[leadId] = { failed: true };
    if (typeof gmRenderLeadHistory === "function") { gmRenderLeadHistory(leadId); }
  });
}
// The lines to add inside the History list ("" when there is nothing to add). Same classes as the other history lines.
function gmLcPhoneHistoryHtml(leadId) {
  var d = gmLcPhoneCalls[leadId];
  if (window.PORTAL_PHONE_ON !== true || !d) { return ""; }
  if (d.failed) { return '<p class="u-p-10px-12px muted">' + escHtml(gmT("As ligações não carregaram.", "Phone calls did not load.")) + '</p>'; }
  return (d.calls || []).map(function(c) {
    var line = phoneHistoryLine(c, isEn() ? "en" : "pt");
    return '<div class="gm-hist"><div class="gm-hist-line"><strong>' + escHtml(line.label) + '</strong>' + (line.summary ? ': ' + escHtml(line.summary) : '') + '</div>' +
      '<div class="gm-hist-meta">' + escHtml(formatDateTimeUTC(c.started_at)) + '</div></div>';
  }).join("");
}

function gmLcRecentContactsHtml(lead) {
  var sig = gmLcSignalsFor(lead.id);
  if (sig.failed.contacts) { return '<p class="lc-note">' + escHtml(gmT("Não foi possível carregar os contatos.", "Could not load the contacts.")) + '</p>'; }
  if (!sig.loaded.contacts) { return '<p class="lc-note">' + escHtml(gmT("Carregando…", "Loading…")) + '</p>'; }
  if (!sig.contacts.length) { return '<p class="lc-note">' + escHtml(gmT("Nenhum contato registrado ainda.", "No contacts logged yet.")) + '</p>'; }
  return sig.contacts.slice().sort(function(a, b) { return String(b.logged_at || "").localeCompare(String(a.logged_at || "")); }).slice(0, 3).map(function(c) {
    var res = "";
    GM_CONTACT_RESULTS.forEach(function(r) { if (r.key === c.result) { res = gmT(r.pt, r.en); } });
    return gmSheetRowHtml(gmMethodIcon(c.method), gmMethodLabel(c.method) + (res ? " &middot; " + escHtml(res) : ""), escHtml(formatDateTimeUTC(c.logged_at)), null, null,
      c.notes ? escHtml(c.notes) : "");
  }).join("");
}

function gmLcStatusHtml(lead) {
  var rows = gmSheetRowHtml("tag", gmT("Estágio", "Stage"), escHtml(gmStageLabel(lead.estagio)), "gmOpenStagePicker()");
  if (lead.estagio === "perdido") {
    var why = lead.lost_reason ? gmLostReasonLabel(lead.lost_reason) : "";
    var sub = "";
    if (lead.lost_reason === "out_of_state" && lead.lost_reason_detail) { sub = gmStateName(lead.lost_reason_detail); }
    else if (lead.lost_reason_detail) { sub = lead.lost_reason_detail; }
    if (!lead.lost_reason && lead.lost_reason_source === "missing_old_app") { sub = gmT("Não registrado: perdido em uma versão antiga do app.", "Not recorded: lost in an older version of the app."); }
    rows += gmSheetRowHtml("tag", gmT("Motivo da perda", "Lost reason"), why ? escHtml(why) : "", "gmLeadOpenLostEdit()", null, sub ? escHtml(sub) : "");
  }
  if (lead.estagio !== "perdido" && lead.estagio !== "fechado") {
    var paused = gmLeadPausedNow(lead, gmTodayLocal());
    rows += gmSheetRowHtml("clock", gmT("Pausa", "Pause"), paused ? escHtml(gmT("Pausado até ", "Paused until ") + gmDayLabel(lead.paused_until)) : escHtml(gmT("Não pausado", "Not paused")),
      "gmLeadOpenPause()", null, paused && lead.paused_reason ? escHtml(lead.paused_reason) : "");
  }
  rows += gmLcFieldRow(lead, "proxima_acao", "check");
  return rows;
}

function gmLcBookingFoldInner(lead) {
  var st = gmBkLeadState[lead.id];
  if (!st) {
    return '<p class="lc-note">' + escHtml(gmLcBkFailed[lead.id] ? gmT("Não foi possível ler o agendamento.", "Could not read the booking.") : gmT("Carregando…", "Loading…")) + '</p>';
  }
  var s = st.enabled ? gmSheetRowHtml("link", gmT("Enviar link de agendamento", "Send booking link"), "", "gmBkSendOpen('" + gmLcJs(lead.id) + "')") : "";
  var r = st.request;
  if (!r) { return s + '<p class="lc-note">' + escHtml(st.enabled ? gmT("Nenhum link enviado ainda.", "No booking link sent yet.") : gmT("O agendamento online está desligado.", "Online booking is off.")) + '</p>'; }
  s += gmSheetRowHtml("calendar", gmT("Situação", "Status"), "<strong>" + gmBkStatusText(r) + "</strong>");
  (r.answers || []).forEach(function(a) { s += gmSheetRowHtml("tag", escHtml(isEn() ? a.label_en : a.label_pt), escHtml(isEn() ? a.value_en : a.value_pt)); });
  (r.customer_updates || []).forEach(function(u) {
    var nm = GM_BK_FIELD_NAMES[u.field] || [u.field, u.field];
    s += gmSheetRowHtml("person", gmT("O cliente atualizou: ", "Customer updated: ") + escHtml(gmT(nm[0], nm[1])), escHtml(u.customer_value), null, null,
      '<span class="gm-warn">' + gmT("você tem: ", "you have: ") + escHtml(u.business_value) + '</span>');
  });
  return s;
}

function gmLcBookingSummary(lead) {
  var st = gmBkLeadState[lead.id];
  if (!st) { return escHtml(gmLcBkFailed[lead.id] ? gmT("Indisponível", "Unavailable") : gmT("Carregando…", "Loading…")); }
  if (st.request) { return gmBkStatusText(st.request); }
  return escHtml(st.enabled ? gmT("Nenhum link enviado", "No link sent") : gmT("Desligado", "Off"));
}

function gmLcFilesFoldHtml(lead) {
  return '<div id="gmLeadFilesSection"></div>' +
    (window.PORTAL_CLIENT_FILES ? '<button type="button" class="lc-btn lc-btn-two lc-btn-block lc-gap" onclick="cfOpenFor(null,\'' + gmLcJs(lead.id) + '\')">' + escHtml(gmT("Arquivos do cliente", "Customer files")) + '</button>' : "");
}

// ── One line summaries ──────────────────────────────────────────────────────────
function gmLcSummaries(lead) {
  var n = gmLcIsCouple(lead) ? 2 : 1;
  var kids = Number(lead.has_kids) === 1 ? gmLcKidNames(lead).length : 0;
  var about = (n === 2 ? gmT("2 pessoas", "2 people") : gmT("1 pessoa", "1 person")) + (kids ? ", " + kids + " " + (kids === 1 ? gmT("filho", "kid") : gmT("filhos", "kids")) : "") + (gmLcLangLabel(lead.lang_primary) ? ", " + gmLcLangLabel(lead.lang_primary) : "");
  var svc = gmLeadFieldDisplay(lead, gmLcDef("servico"));
  var addr = gmLeadAddressLine(lead);
  var price = lead.valor ? fmtNum(lead.valor, "currency") : gmT("Sem preço ainda", "No price yet");
  var money = escHtml(price) + (gmCostsHidden() ? escHtml(gmT(", só comissão", ", commission only")) : (lead.margem_pct !== null && lead.margem_pct !== undefined ? escHtml(gmT(", margem ", ", margin ") + fmtNum(lead.margem_pct, "percent")) : ""));
  var paused = lead.estagio !== "perdido" && lead.estagio !== "fechado" && gmLeadPausedNow(lead, gmTodayLocal());
  var cnt = lead.contatos_count || 0;
  return {
    about: escHtml(about),
    job: svc + (svc ? escHtml(", ") : "") + escHtml(addr || (svc ? gmT("sem endereço ainda", "no address yet") : gmT("Sem endereço ainda", "No address yet"))),
    money: money,
    est: lead.est_number ? escHtml(lead.est_number) + (lead.valor ? escHtml(", " + fmtNum(lead.valor, "currency")) : "") : escHtml(gmT("Nenhum orçamento ainda", "No estimates yet")),
    src: escHtml(gmLcSourcesList(lead).map(function(s) { return gmStatusLabel(s); }).join(gmT(" e ", " and ")) || (typeof gmLeadSourceFallback === "function" ? gmLeadSourceFallback(lead) : "") || gmT("Origem não definida", "Source not set")),
    ch: escHtml(isEn() ? gmLcPlural(cnt, "follow-up", "follow-ups") : gmLcPlural(cnt, "acompanhamento", "acompanhamentos")) + (lead.ultimo_contato ? escHtml(", " + gmT("último ", "last ") + gmLcAgo(lead.ultimo_contato, Date.now())) : ""),
    st: escHtml(gmStageLabel(lead.estagio) + (paused ? gmT(", pausado", ", paused") : "")),
    bk: gmLcBookingSummary(lead),
    notes: escHtml(gmT("Notas com data", "Dated notes")),
    files: escHtml(gmT("Fotos e PDFs", "Photos and PDFs")),
    hist: escHtml(gmT("Quem fez o quê, e quando", "Who did what, and when"))
  };
}

// ═══ gmRenderLeadSheetV2 ══════════════════════════════════════════════════════
function gmRenderLeadSheetV2() {
  var lead = gmDetailLead;
  var who = gmLcWho(lead);
  var keepScroll = null;
  var oldBody = document.querySelector(".gm-sheet");
  if (oldBody && document.getElementById("lcRoot") && document.getElementById("lcRoot").getAttribute("data-lead") === lead.id) { keepScroll = oldBody.scrollTop; }
  var sums = gmLcSummaries(lead);
  var html = '<div class="lc" id="lcRoot" data-lead="' + escHtml(lead.id) + '" data-tour="crm-lead-hero">' +
    gmLcHeaderHtml(lead) +
    gmPauseBannerHtml(lead) +
    '<div id="lcBannerSlot" data-lc-slot="banners">' + (typeof gmLcBannerHtml === "function" ? gmLcBannerHtml(lead) : "") + '</div>' +
    '<div id="lcPastWorkSlot" data-lc-slot="past-work">' + (typeof gmLcPastWorkHtml === "function" ? gmLcPastWorkHtml(lead) : "") + '</div>' +
    '<div id="lcPerson">' + gmLcPeopleToggleHtml(lead, who) + gmLcTilesHtml(lead, who) + '</div>' +
    gmLcBookingButtonHtml(lead) +
    '<div id="lcActions">' + gmLcContactActionsHtml(lead) + '</div>' +
    '<div class="lc-card lc-next" id="lcNext">' + gmLcNextInnerHtml(lead) + '</div>' +
    '<div id="lcQuickTextsSlot" data-lc-slot="quick-texts">' + (typeof gmTplQuickHtml === "function" ? gmTplQuickHtml(lead) : "") + '</div>' +
    '<div id="lcReviewSlot" data-lc-slot="review">' + (typeof gmLcReviewSlotHtml === "function" ? gmLcReviewSlotHtml(lead) : "") + '</div>';
  GM_LC_FOLDS.forEach(function(f) {
    var content = "";
    if (f.id === "about") { content = gmLcAboutHtml(lead); }
    else if (f.id === "job") { content = gmLcJobHtml(lead); }
    else if (f.id === "money") { content = gmLcMoneyHtml(lead); }
    else if (f.id === "est") { content = gmLeadEstimatesSectionHtml(lead); }
    else if (f.id === "src") { content = gmLcSourceHtml(lead); }
    else if (f.id === "ch") { content = gmLcContactHistoryHtml(lead); }
    else if (f.id === "st") { content = gmLcStatusHtml(lead); }
    else if (f.id === "bk") { content = gmLcBookingFoldInner(lead); }
    else if (f.id === "notes") { content = '<div id="gmNotesSection"></div>'; }
    else if (f.id === "files") { content = gmLcFilesFoldHtml(lead); }
    else if (f.id === "hist") { content = '<div id="gmLeadHistorySection"></div>'; }
    html += gmLcFoldHtml(lead, f, sums[f.id], content);
  });
  html += '<button data-help="pipeline#lead-sheet#15" type="button" class="lc-btn lc-btn-danger lc-btn-block lc-gap" onclick="gmDeleteLead()">' + escHtml(gmT("Excluir lead", "Delete lead")) + '</button></div>';
  gmSheetOpen(escHtml(gmLcNames(lead).title), html, "crm-lead-detail");
  var head = document.querySelector(".gm-sheet-head");
  var closeBtn = head && head.querySelector(".gm-sheet-close");
  if (head && closeBtn) {
    var dots = document.createElement("button");
    dots.type = "button";
    dots.className = "lc-dots";
    dots.setAttribute("aria-label", gmT("Mais opções", "More options"));
    dots.setAttribute("data-help", "pipeline#lead-sheet#42");
    dots.setAttribute("onclick", "gmLcMenuOpen()");
    dots.innerHTML = gmLcIcon("dots");
    head.insertBefore(dots, closeBtn);
  }
  if (keepScroll !== null) { var nb = document.querySelector(".gm-sheet"); if (nb) { nb.scrollTop = keepScroll; } }
  gmLcLoadSignals(lead.id);
  gmLcLoadBooking(lead.id);
  if (typeof gmTplLoad === "function") { gmTplLoad(); }
  if (typeof gmLcRelLoad === "function") { gmLcRelLoad(lead.id); }
  if (typeof gmLcReviewLoad === "function") { gmLcReviewLoad(lead.id); }
  gmLoadLeadFiles(lead.id);
  gmLoadNotes("lead", lead.id);
  gmLoadLeadHistory(lead.id);
  gmLcPhoneLoad(lead.id);
  gmLoadLeadEstimates(lead.id);
}

// ── What the checklist and the contact history read from other tables ─────────────
function gmLcRefreshLive(leadId) {
  if (!gmLcCurrent(leadId)) { return; }
  var lead = gmDetailLead;
  gmLcSet("lcNext", gmLcNextInnerHtml(lead));
  gmLcSet("lcRecent", gmLcRecentContactsHtml(lead));
  gmLcSet("lcActions", gmLcContactActionsHtml(lead));
  if (typeof gmLcRelDraw === "function") { gmLcRelDraw(leadId); }
  if (typeof gmTplQuickDraw === "function") { gmTplQuickDraw(); }
}

function gmLcLoadSignals(leadId) {
  var sig = gmLcSignalsFor(leadId);
  var done = function(kind, ok) { sig.loaded[kind] = true; sig.failed[kind] = !ok; gmLcRefreshLive(leadId); };
  var enc = encodeURIComponent(leadId);
  gmApi("leads/" + enc + "/events").then(function(d) { sig.events = d.events || []; done("events", true); }).catch(function() { done("events", false); });
  gmApi("leads/" + enc + "/contacts").then(function(d) { sig.contacts = d.contacts || []; done("contacts", true); }).catch(function() { done("contacts", false); });
  gmApi("leads/" + enc + "/files").then(function(d) {
    sig.files = d.files || [];
    gmLeadFiles[leadId] = sig.files;
    gmRenderLeadFiles(leadId);
    done("files", true);
  }).catch(function() { done("files", false); });
  if (gmContractsEnabled()) {
    gmApi("contracts").then(function(d) { sig.contracts = d.contracts || []; done("contracts", true); }).catch(function() { done("contracts", false); });
  } else { sig.loaded.contracts = true; }
  if (gmDetailLead && gmDetailLead.estagio === "fechado") {
    gmApi("leads/" + enc + "/review-request").then(function(d) { sig.review = d || null; done("review", true); }).catch(function() { done("review", false); });
  } else { sig.loaded.review = true; }
}

// ── The What happened? sheet: book the visit while they are on your mind ───────────
var GM_LC_BOOK_NOW_STAGES = ["novo_lead", "contato_feito", "visita_agendada"];

function gmLcOutcomeBookingCardHtml(d) {
  if (!gmLeadCardV2On() || !d) { return ""; }
  var lead = gmLeadById(d.lead_id || (gmDetailLead && gmDetailLead.id));
  if (!lead || GM_LC_BOOK_NOW_STAGES.indexOf(lead.estagio) === -1) { return ""; }
  var st = gmBkLeadState[lead.id];
  if (!st || !st.enabled) { return ""; }
  return '<div class="lc-card lc-booknow"><h4>' + escHtml(gmT("Marque a visita enquanto eles ainda estão com você", "Book the visit while they are on your mind")) + '</h4>' +
    '<p class="lc-next-sentence">' + escHtml(gmT("Abre o link de agendamento, pronto para enviar por mensagem ou WhatsApp.", "Opens the booking link, ready to send by text or WhatsApp.")) + '</p>' +
    '<button data-help="contact-a-lead#contact#13" type="button" class="lc-btn lc-btn-block" onclick="gmLcOutcomeBook(\'' + gmLcJs(lead.id) + '\')">' + escHtml(gmT("Enviar o link agora", "Send booking link now")) + '</button></div>';
}

// Saves the answer first (the same routes as Save contact), so the prompt does not ask again, then opens the booking sheet.
function gmLcOutcomeBook(leadId) {
  var d = gmOutcomeDraft;
  if (!d || !d.result) { return; }
  var notes = d.to ? "To: " + d.to : null;
  var pendingId = d.isPending ? d.contact_id : null;
  var id = (d.isPending && d.lead_id) ? d.lead_id : leadId;
  var req = pendingId
    ? gmApi("leads/" + id + "/contacts/" + pendingId, { method: "PATCH", body: { result: d.result, objection: null, notes: notes } })
    : gmApi("leads/" + id + "/contacts", { method: "POST", body: { method: d.method, result: d.result, objection: null, notes: notes } });
  req.then(function(r) {
    var lead = gmLeadById(id);
    if (lead) { lead.contatos_count = r.contatos_count; lead.primeiro_contato = r.primeiro_contato; }
    gmLeadContacts = null;
    gmPendingClear();
    gmOutcomeDraft = null;
    delete gmLcSignalsFor(id).loaded.contacts;
    gmBkSendOpen(id);
  }).catch(function(e) {
    var el = document.getElementById("gmOutcomeErr");
    if (el) { el.textContent = e.message; } else { gmToast(e.message); }
    console.error(e);
  });
}

// ═══ Install: the preview, and the one switch in front of the old card ─────────────
gmLcPreviewInit();

if (typeof gmRenderLeadSheet === "function") {
  var gmRenderLeadSheetOld = gmRenderLeadSheet;
  gmRenderLeadSheet = function() {
    if (gmLeadCardV2On() && gmDetailLead) {
      try { return gmRenderLeadSheetV2(); } catch (e) { console.error("lead card (new look): " + (e && e.message)); }
    }
    return gmRenderLeadSheetOld();
  };
}
if (typeof gmOpenLead === "function") {
  var gmOpenLeadOld = gmOpenLead;
  // Opening a lead puts the buttons back on the default person.
  gmOpenLead = function(idx) { gmLcSel = ""; gmLcSelLead = ""; return gmOpenLeadOld(idx); };
}
