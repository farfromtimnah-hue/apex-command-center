// Text templates on the lead card (lead card redesign, phase 3). Loaded after gm.js, text-templates.js and lead-card.js.
//
// What lives here:
//   * Quick texts: the folded section in #lcQuickTextsSlot (starred templates, one tap opens Messages or WhatsApp).
//   * The All templates sheet (gmLcTemplatesOpen), grouped, a star on each row, Text and WhatsApp on each row.
//   * The Text templates card in Estimates, Settings (owner only): list, add, edit, star, archive.
//   * Contact logging for the contact card and the booking link when they are sent from the new card.
//
// The merge and language rules are NOT here: they are the one pure function in text-templates.js.
// Nothing is ever sent by Apex itself. Every send is a link that opens the person's own Messages or WhatsApp with the
// text filled in, and then the usual What happened? question when they come back.

var gmTplState = { clientId: null, list: null, loading: false, failed: "" };
var gmTplQuickOpen = {};      // lead id -> true while Quick texts is expanded
var gmTplLinks = {};          // lead id -> the booking link made so a template can use {link}
var gmTplLinkBusy = {};
var gmTplLinkFailed = {};
var gmTplStarBusy = {};       // template id -> true while the star is being saved
var gmTplDraft = null;        // the template being edited in the Settings editor
var gmTplLastField = "en";    // the body box the merge field buttons put text into

function gmTplClientId() { return typeof clientId !== "undefined" ? clientId : ""; }
function gmTplIsSeller() { return typeof gmIsSeller === "function" && gmIsSeller(); }
function gmTplEsc(s) { return escHtml(String(s === null || s === undefined ? "" : s)); }

// ═══ The list, loaded once per business and shared by all three places ═══════════
function gmTplLoad(force) {
  var cid = gmTplClientId();
  if (gmTplState.clientId !== cid) { gmTplState = { clientId: cid, list: null, loading: false, failed: "" }; }
  if (gmTplState.loading || (gmTplState.list && !force)) { return; }
  gmTplState.loading = true;
  gmTplState.failed = "";
  gmApi("text-templates").then(function(d) {
    if (gmTplState.clientId !== cid) { return; }
    gmTplState.list = d.templates || [];
    gmTplState.loading = false;
    gmTplRedraw();
  }).catch(function(e) {
    if (gmTplState.clientId !== cid) { return; }
    gmTplState.loading = false;
    gmTplState.failed = (e && e.message) || "error";
    console.error("text templates: " + gmTplState.failed);
    gmTplRedraw();
  });
  if (typeof gmDocMessages !== "undefined" && !gmDocMessages && typeof gmDocMsgLoad === "function") {
    gmDocMsgLoad().then(function() { gmTplRedraw(); }).catch(function(e) { console.error("doc messages: " + (e && e.message)); });
  }
}

function gmTplRedraw() {
  gmTplSettingsDraw();
  gmTplQuickDraw();
  gmTplAllDraw();
}

function gmTplSorted(list) {
  return list.slice().sort(function(a, b) {
    var ga = String(a.group_name || "").toLowerCase(), gb = String(b.group_name || "").toLowerCase();
    if (ga !== gb) { return ga < gb ? -1 : 1; }
    if ((a.sort_order || 0) !== (b.sort_order || 0)) { return (a.sort_order || 0) - (b.sort_order || 0); }
    var ta = String(a.title || "").toLowerCase(), tb = String(b.title || "").toLowerCase();
    return ta < tb ? -1 : (ta > tb ? 1 : 0);
  });
}

function gmTplStore(row) {
  var list = (gmTplState.list || []).filter(function(t) { return t.id !== row.id; });
  if (Number(row.archived) !== 1) { list.push(row); }
  gmTplState.list = gmTplSorted(list);
}

function gmTplObjLabel(key) {
  for (var i = 0; i < GM_TPL_OBJECTIONS.length; i++) {
    if (GM_TPL_OBJECTIONS[i][0] === key) { return gmObjectionLabel(GM_TPL_OBJECTIONS[i][1]); }
  }
  return "";
}

// ═══ The merged text for one person on one lead ═════════════════════════════════
function gmTplBookingState(lead) { return (typeof gmBkLeadState !== "undefined" && gmBkLeadState[lead.id]) || null; }

// The business's booking link for this lead, or "" when the business has no online booking (or it is not made yet).
function gmTplLinkFor(lead) {
  var st = gmTplBookingState(lead);
  if (st && !st.enabled) { return ""; }
  var r = st && st.request;
  if (r && r.url && (r.status === "waiting" || r.status === "booked")) { return r.url; }
  return gmTplLinks[lead.id] || "";   // made for a template; also kept while the booking state is being read again
}

function gmTplSenderVars() {
  var v = typeof gmDocSenderVars === "function" ? gmDocSenderVars() : {};
  return { seller: String(v.seller_name || "").trim(), company: String(v.business_name || "").trim() };
}

function gmTplContext(lead, p) {
  var st = gmTplBookingState(lead);
  var sv = gmTplSenderVars();
  return { person: p.lang, lead: lead.lang_primary || "", biz: st ? st.language : "",
    name: p.first, seller: sv.seller, company: sv.company, service: String(lead.servico || "").trim(), link: gmTplLinkFor(lead) };
}

// Everything one row needs: the text, who it goes to, and both links.
function gmTplPlan(tpl, lead, who) {
  var p = gmLcPerson(lead, who);
  var r = gmTplRender(tpl, gmTplContext(lead, p));
  var st = gmTplBookingState(lead);
  var waitingForLink = r.usesLink && !!(st && st.enabled) && !gmTplLinkFor(lead) && !gmTplLinkFailed[lead.id];
  return {
    text: r.text, lang: r.lang, usesLink: r.usesLink && !!gmTplLinkFor(lead), link: gmTplLinkFor(lead), pending: waitingForLink,
    to: gmLcIsCouple(lead) ? p.first : "", first: p.first, phone: p.phone,
    hasPhone: gmLcHas(p.phone), pref: p.pref,
    hrefText: gmLcSendHref("text", p.phone, r.text), hrefWa: gmLcSendHref("whatsapp", p.phone, r.text)
  };
}

// Makes the booking link when a template on screen needs {link}. Only called once a person has opened Quick texts or
// All templates, and only for a business that has online booking on.
function gmTplEnsureLink(lead) {
  var st = gmTplBookingState(lead);
  if (!st || !st.enabled || gmTplLinkFor(lead) || gmTplLinkBusy[lead.id] || gmTplLinkFailed[lead.id]) { return; }
  if (!(gmTplState.list || []).some(function(t) { return gmTplHasLink(t) && Number(t.archived) !== 1; })) { return; }
  gmTplLinkBusy[lead.id] = true;
  gmApi("leads/" + encodeURIComponent(lead.id) + "/booking-link", { method: "POST" }).then(function(d) {
    gmTplLinkBusy[lead.id] = false;
    if (d && d.url) { gmTplLinks[lead.id] = d.url; } else { gmTplLinkFailed[lead.id] = true; }
    gmTplRedraw();
  }).catch(function(e) {
    gmTplLinkBusy[lead.id] = false;
    gmTplLinkFailed[lead.id] = true;
    console.error("booking link for templates: " + (e && e.message));
    gmTplRedraw();
  });
}

// The answer for the objection logged on this lead, when a template is keyed to it.
function gmTplSuggested(lead) {
  var list = gmTplState.list;
  if (!list || !lead) { return null; }
  var label = typeof gmLcLatestObjection === "function" ? gmLcLatestObjection(gmLcSignalsFor(lead.id)) : "";
  return gmTplForObjection(list, gmTplObjectionKey(label));
}

// ═══ One row (Quick texts and All templates share it) ═══════════════════════════
function gmTplSendBtnHtml(kind, tpl, plan) {
  var label = kind === "whatsapp" ? "WhatsApp" : gmT("Mensagem", "Text");
  var icon = kind === "whatsapp" ? "wa" : "sms";
  var main = kind === "whatsapp" ? plan.pref === "whatsapp" : plan.pref !== "whatsapp";
  var cls = "lc-sq lc-sq-" + kind + (main ? " lc-sq-main" : "");
  var aria = label + ": " + tpl.title + (plan.first ? " " + gmT("para", "to") + " " + plan.first : "");
  if (!plan.hasPhone || plan.pending || !plan.text) {
    return '<span class="' + cls + ' lc-off" role="link" aria-disabled="true"' + (plan.pending ? ' aria-busy="true"' : "") + ' aria-label="' + gmTplEsc(aria) + '">' + gmIcon(icon) + '</span>';
  }
  return '<a data-help="lead-text-templates#send#' + (kind === "whatsapp" ? "5" : "4") + '" class="' + cls + '" href="' + gmTplEsc(kind === "whatsapp" ? plan.hrefWa : plan.hrefText) + '"' + (kind === "whatsapp" ? ' target="_blank" rel="noopener"' : "") +
    ' aria-label="' + gmTplEsc(aria) + '" onclick="gmTplSent(\'' + gmLcJs(tpl.id) + '\', \'' + kind + '\')">' + gmIcon(icon) + '</a>';
}

function gmTplStarHtml(tpl) {
  var on = Number(tpl.favorite) === 1;
  var label = on ? gmT("Favorito", "Favorite") : gmT("Não é favorito", "Not a favorite");
  var svg = '<svg class="lc-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.500l2.600 5.400 5.900.8-4.300 4.100 1 5.800L12 16.800l-5.200 2.800 1-5.800L3.500 9.700l5.900-.8z"/></svg>';
  if (gmTplIsSeller()) { return '<span data-help="lead-text-templates#send#2" class="lc-star' + (on ? ' lc-on' : "") + '" role="img" aria-label="' + gmTplEsc(label) + '">' + svg + '</span>'; }
  var busy = !!gmTplStarBusy[tpl.id];
  return '<button data-help="lead-text-templates#send#2" type="button" class="lc-star' + (on ? ' lc-on' : "") + '" aria-pressed="' + (on ? "true" : "false") + '"' + (busy ? ' disabled aria-busy="true"' : "") +
    ' aria-label="' + gmTplEsc(gmT("Favorito: ", "Favorite: ") + tpl.title) + '" onclick="gmTplToggleStar(\'' + gmLcJs(tpl.id) + '\')">' + svg + '</button>';
}

function gmTplRowHtml(tpl, lead, who, withStar) {
  var plan = gmTplPlan(tpl, lead, who);
  return '<div class="lc-qt-row">' + (withStar ? gmTplStarHtml(tpl) : "") +
    '<div class="lc-qt-t"><b>' + gmTplEsc(tpl.title) + '</b><span class="' + (withStar ? "lc-qt-two" : "lc-qt-one") + '">' + gmTplEsc(plan.text) + '</span></div>' +
    gmTplSendBtnHtml("text", tpl, plan) + gmTplSendBtnHtml("whatsapp", tpl, plan) + '</div>';
}

// The click on Text or WhatsApp. The link itself is already on the button and opens the person's own app; this only
// writes the contact row (gmLogOutreach, the same one Call, Text and WhatsApp use) and marks a booking link as sent.
function gmTplSent(templateId, kind) {
  var lead = gmDetailLead;
  var tpl = (gmTplState.list || []).filter(function(t) { return t.id === templateId; })[0];
  if (!lead || !tpl) { return; }
  var plan = gmTplPlan(tpl, lead, gmLcWho(lead));
  gmLogOutreach(kind === "whatsapp" ? "WhatsApp" : "Text message", plan.to);
  if (plan.usesLink) {
    gmTplLinks[lead.id] = plan.link;
    gmApi("leads/" + encodeURIComponent(lead.id) + "/booking-sent", { method: "POST" })
      .then(function() { gmLcLoadBooking(lead.id); })
      .catch(function(e) { console.error("booking-sent: " + (e && e.message)); });
  }
}

function gmTplToggleStar(templateId) {
  var tpl = (gmTplState.list || []).filter(function(t) { return t.id === templateId; })[0];
  if (!tpl || gmTplIsSeller() || gmTplStarBusy[templateId]) { return; }
  gmTplStarBusy[templateId] = true;
  gmTplRedraw();
  gmApi("text-templates/" + encodeURIComponent(templateId), { method: "PUT", body: { favorite: Number(tpl.favorite) === 1 ? 0 : 1 } }).then(function(d) {
    gmTplStarBusy[templateId] = false;
    if (d && d.template) { gmTplStore(d.template); }
    gmTplRedraw();
  }).catch(function(e) {
    gmTplStarBusy[templateId] = false;
    gmToast((e && e.message) || gmT("Não foi possível salvar.", "Could not save."));
    console.error("template star: " + (e && e.message));
    gmTplRedraw();
  });
}

function gmTplOpenSettings() {
  gmSheetClose();
  if (typeof switchTab === "function") { switchTab("gmestimates"); }
  if (typeof gmEstimatesGo === "function") { gmEstimatesGo("settings"); }
}

// What to show instead of a list: loading, could not load, or nothing yet. "" when there are templates to show.
function gmTplStateHtml() {
  if (gmTplState.failed) {
    return '<div class="lc-note lc-note-err" role="alert">' + gmTplEsc(gmT("Não foi possível carregar os modelos. ", "Could not load the templates. ")) +
      '<button type="button" class="lc-link" onclick="gmTplLoad(true); gmTplRedraw()">' + gmTplEsc(gmT("Tentar de novo", "Try again")) + '</button></div>';
  }
  if (!gmTplState.list) { return '<p class="lc-note" role="status">' + gmTplEsc(gmT("Carregando os modelos…", "Loading templates…")) + '</p>'; }
  if (!gmTplState.list.length) {
    return '<div class="lc-note"><p class="lc-note-line">' + gmTplEsc(gmT("Nenhum modelo ainda. Adicione um em Ajustes.", "No templates yet. Add one in Settings.")) + '</p>' +
      (gmTplIsSeller() ? '<p class="lc-note-line">' + gmTplEsc(gmT("O dono da empresa adiciona os modelos.", "The business owner adds the templates.")) + '</p>'
        : '<button type="button" class="lc-btn lc-btn-two" onclick="gmTplOpenSettings()">' + gmTplEsc(gmT("Abrir Ajustes", "Open Settings")) + '</button>') + '</div>';
  }
  return "";
}

// ═══ Quick texts ═══════════════════════════════════════════════════════════════
function gmTplQuickSummary(lead) {
  if (gmTplState.failed) { return gmT("Não foi possível carregar", "Could not load"); }
  if (!gmTplState.list) { return gmT("Carregando…", "Loading…"); }
  if (!gmTplState.list.length) { return gmT("Nenhum modelo ainda", "No templates yet"); }
  var n = gmTplFavorites(gmTplState.list).length;
  var app = gmLcPerson(lead, gmLcWho(lead)).pref === "whatsapp" ? "WhatsApp" : gmT("Mensagens", "Messages");
  var count = isEn() ? n + (n === 1 ? " favorite" : " favorites") : n + (n === 1 ? " favorito" : " favoritos");
  return count + ". " + gmT("Um toque abre " + app + " com o texto pronto.", "One tap opens " + app + " with the text ready.");
}

function gmTplQuickBodyHtml(lead, who) {
  var st = gmTplStateHtml();
  if (st) { return st; }
  var s = "";
  var sug = gmTplSuggested(lead);
  var favs = gmTplFavorites(gmTplState.list).filter(function(t) { return !sug || t.id !== sug.id; });
  if (sug) { s += '<p data-help="lead-text-templates#send#6" class="lc-gtitle">' + gmTplEsc(gmT("Resposta sugerida", "Suggested answer")) + '</p><div class="lc-group">' + gmTplRowHtml(sug, lead, who, false) + '</div>'; }
  if (favs.length) { s += '<div class="lc-group">' + favs.map(function(t) { return gmTplRowHtml(t, lead, who, false); }).join("") + '</div>'; }
  else if (!sug) {
    s += '<p class="lc-note">' + gmTplEsc(gmTplIsSeller()
      ? gmT("O dono ainda não marcou nenhum favorito. Veja Todos os modelos.", "The owner has not starred any templates yet. See All templates.")
      : gmT("Nenhum favorito ainda. Abra Todos os modelos e toque na estrela.", "No favorites yet. Open All templates and tap a star.")) + '</p>';
  }
  if (!gmTplPersonHasPhone(lead, who)) { s += '<p class="lc-note">' + gmTplEsc(gmT("Sem telefone para esta pessoa. Adicione um telefone para enviar.", "No phone number for this person. Add a phone to send.")) + '</p>'; }
  s += '<button type="button" class="lc-qt-all" onclick="gmLcTemplatesOpen()"><span>' + gmTplEsc(gmT("Todos os modelos e favoritos", "All templates and favorites")) + '</span>' + gmLcIcon("chev") + '</button>';
  return s;
}

function gmTplPersonHasPhone(lead, who) { return gmLcHas(gmLcPerson(lead, who).phone); }

function gmTplQuickHtml(lead) {
  var open = !!gmTplQuickOpen[lead.id];
  var who = gmLcWho(lead);
  return '<section class="lc-fold lc-fold-quick' + (open ? " lc-open" : "") + '" id="lcQuick">' +
    '<button data-help="lead-text-templates#send#3" type="button" class="lc-fold-head" id="lcQuickHead" aria-expanded="' + (open ? "true" : "false") + '" aria-controls="lcQuickBody" onclick="gmTplQuickToggle()">' +
      '<span class="lc-fi">' + gmLcIcon("chat") + '</span>' +
      '<span class="lc-fold-text"><span class="lc-ft">' + gmTplEsc(gmT("Textos rápidos", "Quick texts")) + '</span><span class="lc-fs" id="lcQuickSum">' + gmTplEsc(gmTplQuickSummary(lead)) + '</span></span>' +
      '<span class="lc-chev">' + gmLcIcon("chev") + '</span></button>' +
    '<div class="lc-fold-body" id="lcQuickBody"' + (open ? "" : " hidden") + '>' + (open ? gmTplQuickBodyHtml(lead, who) : "") + '</div></section>';
}

function gmTplQuickDraw() {
  var lead = gmDetailLead;
  var slot = document.getElementById("lcQuickTextsSlot");
  if (!slot || !lead || !document.getElementById("lcRoot")) { return; }
  slot.innerHTML = gmTplQuickHtml(lead);
  if (gmTplQuickOpen[lead.id]) { gmTplEnsureLink(lead); }
}

function gmTplQuickToggle() {
  var lead = gmDetailLead;
  if (!lead) { return; }
  gmTplQuickOpen[lead.id] = !gmTplQuickOpen[lead.id];
  gmTplLoad();
  gmTplQuickDraw();
}

// "Follow up now" and "Send a win back text" land here.
function gmLcQuickTextsOpen() {
  var lead = gmDetailLead;
  if (!lead || !document.getElementById("lcQuickTextsSlot")) { gmLcTemplatesOpen(); return; }
  gmTplQuickOpen[lead.id] = true;
  gmTplLoad();
  gmTplQuickDraw();
  var el = document.getElementById("lcQuick");
  if (el && el.scrollIntoView) { el.scrollIntoView({ block: "start" }); }
}

// ═══ All templates ═══════════════════════════════════════════════════════════════
function gmLcTemplatesOpen() {
  var lead = gmDetailLead;
  if (!lead) { return; }
  gmSheetOpen(gmTplEsc(gmT("Modelos de mensagem", "Message templates")),
    '<div id="lcTplAll"></div><button type="button" class="lc-btn lc-btn-two lc-btn-block lc-gap" onclick="gmRenderLeadSheet()">' + gmTplEsc(gmT("Voltar", "Back")) + '</button>', "lc-templates");
  gmTplLoad();
  gmTplAllDraw();
}

function gmTplAllDraw() {
  var box = document.getElementById("lcTplAll");
  var lead = gmDetailLead;
  if (!box || !lead) { return; }
  var who = gmLcWho(lead), p = gmLcPerson(lead, who);
  var s = '<p class="lc-hint">' + gmTplEsc(gmTplIsSeller()
    ? gmT("Toque em Mensagem ou WhatsApp para abrir o texto para " + (p.first || gmT("o cliente", "the customer")) + ". O dono escolhe as estrelas.",
          "Tap Text or WhatsApp to open it for " + (p.first || "the customer") + ". The owner chooses the stars.")
    : gmT("Toque na estrela para colocar o modelo em Textos rápidos. Toque em Mensagem ou WhatsApp para abrir o texto para " + (p.first || gmT("o cliente", "the customer")) + ".",
          "Tap the star to put a template in Quick texts. Tap Text or WhatsApp to open it for " + (p.first || "the customer") + ".")) + '</p>';
  var st = gmTplStateHtml();
  if (st) { box.innerHTML = s + st; return; }
  var sug = gmTplSuggested(lead);
  if (sug) { s += '<p data-help="lead-text-templates#send#6" class="lc-gtitle">' + gmTplEsc(gmT("Resposta sugerida", "Suggested answer")) + '</p><div class="lc-group">' + gmTplRowHtml(sug, lead, who, true) + '</div>'; }
  gmTplGroups(gmTplState.list).forEach(function(g) {
    var title = g.objection ? gmT("Respostas a objeções", "Answers to objections") : (g.name || gmT("Sem grupo", "No group"));
    s += '<p class="lc-gtitle">' + gmTplEsc(title) + '</p><div class="lc-group">' + g.items.map(function(t) { return gmTplRowHtml(t, lead, who, true); }).join("") + '</div>';
  });
  if (!gmTplPersonHasPhone(lead, who)) { s += '<p class="lc-note">' + gmTplEsc(gmT("Sem telefone para esta pessoa. Adicione um telefone para enviar.", "No phone number for this person. Add a phone to send.")) + '</p>'; }
  box.innerHTML = s;
  gmTplEnsureLink(lead);
}

// ═══ Settings card (Estimates, Settings), owner only ═══════════════════════════════
function gmTplSettingsInner() {
  var st = gmTplStateHtml();
  var head = '<p class="u-m-0-0-8px muted">' + gmTplEsc(gmT(
    "Textos que você e a sua equipe enviam com um toque. Os favoritos aparecem em Textos rápidos no lead. Use {name}, {seller}, {company}, {service} e {link}.",
    "Texts you and your team send with one tap. Favorites show in Quick texts on a lead. Use {name}, {seller}, {company}, {service} and {link}.")) + '</p>';
  var add = '<button data-help="lead-text-templates#write#5" type="button" class="lc-btn lc-btn-two lc-gap" onclick="gmTplEditOpen(\'\')">' + gmTplEsc(gmT("Adicionar modelo", "Add template")) + '</button>';
  if (gmTplState.failed || !gmTplState.list) { return head + st; }
  if (!gmTplState.list.length) { return head + '<p class="lc-note">' + gmTplEsc(gmT("Nenhum modelo ainda.", "No templates yet.")) + '</p>' + add; }
  var rows = gmTplSorted(gmTplState.list).map(function(t) {
    var meta = [];
    if (gmLcHas(t.group_name)) { meta.push(t.group_name); }
    if (t.objection_key) { meta.push(gmT("Resposta a: ", "Answers: ") + gmTplObjLabel(t.objection_key)); }
    var langs = [];
    if (gmLcHas(t.body_en)) { langs.push("EN"); }
    if (gmLcHas(t.body_pt)) { langs.push("PT"); }
    if (gmLcHas(t.body_es)) { langs.push("ES"); }
    meta.push(langs.join(" "));
    return '<div class="lc-qt-row">' + gmTplStarHtml(t) +
      '<div class="lc-qt-t"><b>' + gmTplEsc(t.title) + '</b><span class="lc-qt-one">' + gmTplEsc(meta.join(" · ")) + '</span></div>' +
      '<button data-help="lead-text-templates#write#14" type="button" class="lc-mini" onclick="gmTplEditOpen(\'' + gmLcJs(t.id) + '\')">' + gmTplEsc(gmT("Editar", "Edit")) + '</button></div>';
  }).join("");
  return head + '<div class="lc-group">' + rows + '</div>' + add;
}

function gmTplSettingsHtml() {
  if (gmTplIsSeller()) { return ""; }
  gmTplLoad();
  return '<div class="gm-sheet-section" id="gmTplSettings" data-tour="text-templates"><p class="gm-sheet-section-title">' + gmTplEsc(gmT("Modelos de texto", "Text templates")) + '</p>' +
    '<div id="gmTplSettingsBody">' + gmTplSettingsInner() + '</div></div>';
}

function gmTplSettingsDraw() {
  var el = document.getElementById("gmTplSettingsBody");
  if (el) { el.innerHTML = gmTplSettingsInner(); }
}

// ── The editor ────────────────────────────────────────────────────────────────────────
var GM_TPL_SAMPLE = { name: "Alex", seller: "Sam", service: { en: "pool deck", pt: "deck de piscina", es: "terraza de piscina" }, link: "https://example.com/book/abc" };

function gmTplEditOpen(templateId) {
  if (gmTplIsSeller()) { return; }
  var t = templateId ? (gmTplState.list || []).filter(function(x) { return x.id === templateId; })[0] : null;
  if (templateId && !t) { return; }
  gmTplDraft = { id: t ? t.id : "", title: t ? t.title : "", group: t && t.group_name ? t.group_name : "", objection: t && t.objection_key ? t.objection_key : "",
    body: { en: t && t.body_en ? t.body_en : "", pt: t && t.body_pt ? t.body_pt : "", es: t && t.body_es ? t.body_es : "" }, err: {}, busy: false };
  gmTplLastField = "en";
  gmSheetOpen(gmTplEsc(t ? gmT("Editar modelo", "Edit template") : gmT("Novo modelo", "New template")), '<div id="lcTplForm"></div>', "lc-template-edit");
  gmTplFormDraw();
}

function gmTplFieldHtml(id, label, inner, errKey) {
  var d = gmTplDraft;
  return '<div class="lc-field"><label for="' + id + '">' + gmTplEsc(label) + '</label>' + inner +
    '<p class="lc-error" id="' + id + 'Err" role="alert">' + gmTplEsc(d.err[errKey] || "") + '</p></div>';
}

function gmTplFormDraw() {
  var d = gmTplDraft, box = document.getElementById("lcTplForm");
  if (!d || !box) { return; }
  var groups = [];
  (gmTplState.list || []).forEach(function(t) { if (gmLcHas(t.group_name) && groups.indexOf(t.group_name) === -1) { groups.push(t.group_name); } });
  var objOpts = '<option value="">' + gmTplEsc(gmT("Nenhuma", "None")) + '</option>' + GM_TPL_OBJECTIONS.map(function(o) {
    return '<option value="' + o[0] + '"' + (d.objection === o[0] ? " selected" : "") + '>' + gmTplEsc(gmTplObjLabel(o[0])) + '</option>';
  }).join("");
  var langs = [["en", gmT("Inglês", "English")], ["pt", gmT("Português", "Portuguese")], ["es", gmT("Espanhol", "Spanish")]];
  var s = gmTplFieldHtml("lcTplTitle", gmT("Título", "Title"), '<input type="text" id="lcTplTitle" maxlength="80" value="' + gmTplEsc(d.title) + '" oninput="gmTplDraftSet(\'title\', this.value)" autocomplete="off">', "title") +
    gmTplFieldHtml("lcTplGroup", gmT("Grupo (opcional)", "Group (optional)"), '<input type="text" id="lcTplGroup" maxlength="60" list="lcTplGroups" value="' + gmTplEsc(d.group) + '" oninput="gmTplDraftSet(\'group\', this.value)" autocomplete="off">' +
      '<datalist id="lcTplGroups">' + groups.map(function(g) { return '<option value="' + gmTplEsc(g) + '">'; }).join("") + '</datalist>', "group") +
    gmTplFieldHtml("lcTplObj", gmT("Resposta a uma objeção (opcional)", "Answer to an objection (optional)"), '<select data-help="lead-text-templates#write#7" id="lcTplObj" onchange="gmTplDraftSet(\'objection\', this.value)">' + objOpts + '</select>', "objection") +
    '<p class="lc-label">' + gmTplEsc(gmT("Inserir campo", "Insert a field")) + '</p><div class="lc-chips">' +
    GM_TPL_FIELDS.map(function(f) { return '<button data-help="lead-text-templates#write#9" type="button" class="lc-mini" onclick="gmTplInsertField(\'' + f + '\')">{' + f + '}</button>'; }).join("") + '</div>';
  langs.forEach(function(l) {
    var id = "lcTplBody-" + l[0];
    s += gmTplFieldHtml(id, gmT("Texto em ", "Text in ") + l[1], '<textarea id="' + id + '" rows="4" maxlength="600" onfocus="gmTplLastField = \'' + l[0] + '\'" oninput="gmTplDraftBody(\'' + l[0] + '\', this.value)">' + gmTplEsc(d.body[l[0]]) + '</textarea>' +
      '<p class="lc-count" id="lcTplCount-' + l[0] + '"></p>', "body_" + l[0]) +
      '<div class="lc-preview" id="lcTplPrev-' + l[0] + '" hidden></div>';
  });
  s += '<p class="lc-error" id="lcTplFormErr" role="alert">' + gmTplEsc(d.err.form || "") + '</p>' +
    '<button data-help="lead-text-templates#write#12" type="button" class="lc-btn lc-btn-block" id="lcTplSave" onclick="gmTplSave()"' + (d.busy ? ' disabled aria-busy="true"' : "") + '>' + gmTplEsc(d.busy ? gmT("Salvando…", "Saving…") : gmT("Salvar", "Save")) + '</button>' +
    (d.id ? '<button type="button" class="lc-btn lc-btn-danger lc-btn-block lc-gap" onclick="gmTplArchiveAsk()"' + (d.busy ? " disabled" : "") + '>' + gmTplEsc(gmT("Arquivar modelo", "Archive template")) + '</button>' : "") +
    '<button type="button" class="lc-btn lc-btn-two lc-btn-block lc-gap" onclick="gmSheetClose()">' + gmTplEsc(gmT("Cancelar", "Cancel")) + '</button>';
  box.innerHTML = s;
  ["en", "pt", "es"].forEach(gmTplPreviewDraw);
}

function gmTplSampleCompany() {
  var v = gmTplSenderVars();
  return v.company || gmT("Sua Empresa", "Your Company");
}

function gmTplPreviewDraw(code) {
  var d = gmTplDraft;
  var el = document.getElementById("lcTplPrev-" + code), cnt = document.getElementById("lcTplCount-" + code);
  if (!d || !el) { return; }
  var body = d.body[code];
  if (cnt) { cnt.textContent = body.length + " / 600"; }
  if (!gmLcHas(body)) { el.hidden = true; el.textContent = ""; return; }
  var vals = { name: GM_TPL_SAMPLE.name, seller: GM_TPL_SAMPLE.seller, company: gmTplSampleCompany(), service: GM_TPL_SAMPLE.service[code], link: GM_TPL_SAMPLE.link };
  el.hidden = false;
  el.innerHTML = '<span class="lc-prev-k">' + gmTplEsc(gmT("Prévia com nomes de exemplo", "Preview with sample names")) + '</span><span class="lc-prev-t">' + gmTplEsc(gmTplMerge(body, vals)) + '</span>';
}

function gmTplDraftSet(key, value) { if (gmTplDraft) { gmTplDraft[key] = value; } }
function gmTplDraftBody(code, value) { if (gmTplDraft) { gmTplDraft.body[code] = value; gmTplPreviewDraw(code); } }

function gmTplInsertField(field) {
  var d = gmTplDraft, el = document.getElementById("lcTplBody-" + gmTplLastField);
  if (!d || !el) { return; }
  var a = el.selectionStart === undefined ? el.value.length : el.selectionStart;
  var b = el.selectionEnd === undefined ? a : el.selectionEnd;
  var next = el.value.slice(0, a) + "{" + field + "}" + el.value.slice(b);
  if (next.length > 600) { return; }
  el.value = next;
  gmTplDraftBody(gmTplLastField, next);
  el.focus();
  var pos = a + field.length + 2;
  if (el.setSelectionRange) { el.setSelectionRange(pos, pos); }
}

function gmTplValidate(d) {
  var err = {};
  if (!gmLcHas(d.title)) { err.title = gmT("Escreva um título.", "Write a title."); }
  else if (d.title.trim().length > 80) { err.title = gmT("O título pode ter até 80 caracteres.", "The title can be up to 80 characters."); }
  if (d.group.trim().length > 60) { err.group = gmT("O grupo pode ter até 60 caracteres.", "The group can be up to 60 characters."); }
  ["en", "pt", "es"].forEach(function(c) { if (d.body[c].length > 600) { err["body_" + c] = gmT("Até 600 caracteres.", "Up to 600 characters."); } });
  if (!gmLcHas(d.body.en) && !gmLcHas(d.body.pt) && !gmLcHas(d.body.es)) { err.body_en = gmT("Escreva o texto em pelo menos um idioma.", "Write the text in at least one language."); }
  return err;
}

function gmTplSave() {
  var d = gmTplDraft;
  if (!d || d.busy) { return; }
  d.err = gmTplValidate(d);
  if (Object.keys(d.err).length) {
    gmTplFormDraw();
    var first = document.querySelector("#lcTplForm .lc-error:not(:empty)");
    var field = first && first.parentNode && first.parentNode.querySelector("input, select, textarea");
    if (field && field.focus) { field.focus(); }
    return;
  }
  d.busy = true;
  gmTplFormDraw();
  var payload = { title: d.title.trim(), group_name: gmLcHas(d.group) ? d.group.trim() : null, objection_key: d.objection || null,
    body_en: gmLcHas(d.body.en) ? d.body.en : null, body_pt: gmLcHas(d.body.pt) ? d.body.pt : null, body_es: gmLcHas(d.body.es) ? d.body.es : null };
  var req = d.id ? gmApi("text-templates/" + encodeURIComponent(d.id), { method: "PUT", body: payload }) : gmApi("text-templates", { method: "POST", body: payload });
  req.then(function(r) {
    if (r && r.template) { gmTplStore(r.template); }
    gmTplDraft = null;
    gmSheetClose();
    gmToast(gmT("Modelo salvo.", "Template saved."));
    gmTplRedraw();
  }).catch(function(e) {
    d.busy = false;
    d.err = { form: (e && e.message) || gmT("Não foi possível salvar.", "Could not save.") };
    console.error("template save: " + (e && e.message));
    gmTplFormDraw();
  });
}

function gmTplArchiveAsk() {
  var d = gmTplDraft;
  if (!d || !d.id || d.busy) { return; }
  gmAsk({
    message: gmT("Arquivar este modelo?\n\nEle sai de Textos rápidos e de Todos os modelos. Os textos já enviados não mudam.", "Archive this template?\n\nIt leaves Quick texts and All templates. Texts already sent do not change."),
    yes: gmT("Arquivar", "Archive"), keep: gmT("Manter", "Keep it"),
    onYes: function() { gmTplArchive(d.id); }
  });
}

function gmTplArchive(templateId) {
  var d = gmTplDraft;
  if (d) { d.busy = true; gmTplFormDraw(); }
  gmApi("text-templates/" + encodeURIComponent(templateId), { method: "DELETE" }).then(function() {
    gmTplState.list = (gmTplState.list || []).filter(function(t) { return t.id !== templateId; });
    gmTplDraft = null;
    gmSheetClose();
    gmToast(gmT("Modelo arquivado.", "Template archived."));
    gmTplRedraw();
  }).catch(function(e) {
    if (d) { d.busy = false; d.err = { form: (e && e.message) || gmT("Não foi possível arquivar.", "Could not archive.") }; gmTplFormDraw(); }
    console.error("template archive: " + (e && e.message));
  });
}

// ═══ Contact card and booking link sent from the new card ═════════════════════════
// The old send sheets (gm.js) are reused as they are. When the sheet is opened from the new card, the two send links
// are pointed at the person the card has selected, and a press writes a contact row exactly like Call, Text and
// WhatsApp do (gmLogOutreach, then the What happened? question on return). Everywhere else the sheets are untouched.
function gmTplSheetLead(leadId) {
  var lead = gmDetailLead;
  return lead && lead.id === leadId && typeof gmLeadCardV2On === "function" && gmLeadCardV2On() ? lead : null;
}

function gmTplPatchSendSheet(kind, leadId, text) {
  var lead = gmTplSheetLead(leadId);
  var body = document.querySelector(".gm-sheet-body");
  if (!lead || !body) { return; }
  var who = gmLcWho(lead), p = gmLcPerson(lead, who);
  var to = gmLcIsCouple(lead) ? p.first : "";
  var msg = who === "spouse" ? gmTplSwapGreeting(text, gmLcFirstName(lead.cliente), p.first) : text;
  var sms = body.querySelector("a.gm-contact-btn.gm-sms"), wa = body.querySelector("a.gm-contact-btn.gm-wa");
  [["text", sms], ["whatsapp", wa]].forEach(function(x) {
    var a = x[1];
    if (!a) { return; }
    var href = gmLcSendHref(x[0], p.phone, msg);
    if (!href) { a.removeAttribute("href"); a.setAttribute("aria-disabled", "true"); a.classList.add("lc-off"); a.onclick = null; return; }
    a.setAttribute("href", href);
    a.onclick = function() {
      gmLogOutreach(x[0] === "whatsapp" ? "WhatsApp" : "Text message", to);
      if (kind === "booking" && typeof gmBkSendMark === "function") { gmBkSendMark(); }
    };
  });
  var strong = body.querySelector(".gm-derived-note strong");
  if (strong && gmLcHas(p.phone)) { strong.textContent = gmFmtPhone(p.phone); }
  var prev = document.getElementById("gmDocSendPreview") || body.querySelector("p.gm-derived-note.u-ws-pre-wrap");
  if (prev) { prev.textContent = msg; }
  if (gmLcIsCouple(lead)) {
    var note = document.createElement("p");
    note.className = "lc-sendto";
    note.textContent = gmT("Para: ", "To: ") + p.first;
    var section = body.querySelector(".gm-sheet-section");
    if (section) { section.insertBefore(note, section.firstChild); }
  }
}

if (typeof gmCardSendRender === "function") {
  var gmCardSendRenderOld = gmCardSendRender;
  gmCardSendRender = function() {
    gmCardSendRenderOld();
    if (gmCardSend && gmCardSend.d) { gmTplPatchSendSheet("card", gmCardSend.leadId, gmCardSend.d.message); }
  };
}
if (typeof gmBkRenderSendSheet === "function") {
  var gmBkRenderSendSheetOld = gmBkRenderSendSheet;
  gmBkRenderSendSheet = function() {
    gmBkRenderSendSheetOld();
    if (gmBkSendData && gmBkSendData.lead_id) { gmTplPatchSendSheet("booking", gmBkSendData.lead_id, gmBkMessage(gmBkSendData)); }
  };
}
