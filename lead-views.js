// Pipeline views: Today, Board and the Rail stage dashboard (lead card redesign, phase 6). Loaded after gm.js, lead-views-logic.js
// and lead-card.js. The numbers and the grouping come from lead-views-logic.js (pure, tested).
//
//   * Today and Board are two extra choices next to the existing view buttons. They show only in the portal look
//     (html.bs-ui or html.portal-ui); the choice is remembered on this device in localStorage and is NOT sent to the server
//     (handlePutGmViewMode and the automatic Stacked or Rail choice are untouched). Stacked, Rail and the Spreadsheet are unchanged.
//   * Today: what to do next, in four groups, each row with Call and, when online booking is on, Send booking link.
//   * Board: one column per stage. Drag a card with the pointer, or press "Move to". Every move goes through gmSetStage, the
//     stage picker's own code path: Lost still asks for the reason first, Closed still creates the project, and a refused
//     move puts the card back with a message.
//   * Rail dashboard: count, total dollars, oldest lead and average days in the selected stage; for Lost the reasons as chips.
//
// No fixed inline styles. The only styles code sets at run time are the dragged card's position and width (listed in
// scripts/test-lead-views.mjs).

var GM_LV_KEY_PREFIX = "apex_gm_view_choice_";
var GM_LV_TODAY_ROWS = 50;      // rows a Today group draws before "Show more"
var GM_LV_COLUMN_CARDS = 100;   // cards a Board column draws before "Show more"
var GM_LV_DRAG_PX = 6;          // how far the pointer moves before a press becomes a drag

var gmLv = {
  choice: null, choiceFor: null,   // "today", "board" or "" (the automatic Stacked or Rail)
  pending: {},                     // lead id -> stage it is being moved to
  quiet: false,                    // a Board move is waiting on the Lost reason sheet: do not open the lead card after it
  more: {},                        // group or stage -> extra rows drawn after "Show more"
  showAll: {},                     // stage -> true when a Closed or Lost column shows every lead
  boardStage: null,                // the column shown on a phone
  moveId: null,                    // the lead the "Move to" sheet is for
  bk: null, bkFor: null, bkBusy: false,   // is online booking on for this business (null = not known yet)
  reason: null, reasonKeys: [],    // Rail dashboard: the Lost reason chip in use
  drag: null
};

function gmLvEsc(s) { return escHtml(String(s === null || s === undefined ? "" : s)); }
function gmLvJs(s) { return escHtml(String(s === null || s === undefined ? "" : s).replace(/\\/g, "\\\\").replace(/'/g, "\\'")); }

function gmLvPortalLook() {
  try {
    var c = document.documentElement.classList;
    return !!(c.contains("bs-ui") || c.contains("portal-ui"));
  } catch (e) { return false; }
}

// ═══ Which view is chosen (per device) ═════════════════════════════════════════════
function gmLvKey() { return GM_LV_KEY_PREFIX + (typeof clientId !== "undefined" ? clientId : ""); }

function gmLvInit() {
  var who = typeof clientId !== "undefined" ? clientId : "";
  if (gmLv.choiceFor === who && gmLv.choice !== null) { return; }
  gmLv.choiceFor = who;
  var saved = "";
  try { saved = window.localStorage.getItem(gmLvKey()) || ""; } catch (e) { saved = ""; }   // storage blocked: the automatic view
  gmLv.choice = saved === "today" || saved === "board" ? saved : "";
}

function gmLvSetChoice(v) {
  gmLv.choice = v;
  try {
    if (v) { window.localStorage.setItem(gmLvKey(), v); } else { window.localStorage.removeItem(gmLvKey()); }
  } catch (e) { /* storage blocked: it works for this visit only */ }
}

function gmLvActive() { gmLvInit(); return gmLvPortalLook() && gmLv.choice !== ""; }

function gmLvHint() {
  if (!gmLvActive()) { return ""; }
  return gmLv.choice === "today"
    ? gmT("O que fazer agora", "What to do next")
    : gmT("Arraste um card ou toque em Mover para trocar o estágio", "Drag a card or tap Move to change its stage");
}

function gmLvButtonsHtml() {
  if (!gmLvPortalLook()) { return ""; }
  gmLvInit();
  function btn(which, label) {
    var on = gmLv.choice === which;
    return '<button data-help="pipeline-today-and-board#views#' + (which === "board" ? "11" : "3") + '" type="button" class="btn-outline lv-viewbtn' + (on ? " lv-on" : "") + '" data-lv-view="' + which + '" aria-pressed="' + (on ? "true" : "false") +
      '" onclick="gmLvChoose(\'' + which + '\')">' + gmLvEsc(label) + '</button>';
  }
  return btn("today", gmT("Hoje", "Today")) + btn("board", gmT("Quadro", "Board"));
}

// Pressing the one in use goes back to the automatic Stacked or Rail.
function gmLvChoose(which) {
  gmLvInit();
  gmLvSetChoice(gmLv.choice === which ? "" : which);
  gmLv.reason = null;
  gmRenderCrm();
}

// ═══ Small helpers ═════════════════════════════════════════════════════════════════
function gmLvNow() { return { ms: Date.now(), today: gmTodayLocal() }; }

function gmLvFind(id) {
  var list = (gmLeadsData && gmLeadsData.leads) || [];
  for (var i = 0; i < list.length; i++) { if (list[i].id === id) { return list[i]; } }
  return null;
}

function gmLvDaysText(n) {
  return isEn() ? n + (n === 1 ? " day" : " days") : n + (n === 1 ? " dia" : " dias");
}

var GM_LV_SVG = {
  phone: '<path d="M6.6 3h3l1.5 4-2 1.3a11 11 0 0 0 5.6 5.6l1.3-2 4 1.5v3a2 2 0 0 1-2.2 2A15.5 15.5 0 0 1 4.6 5.2 2 2 0 0 1 6.6 3z"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  grip: '<circle cx="9" cy="6" r="1.3"/><circle cx="15" cy="6" r="1.3"/><circle cx="9" cy="12" r="1.3"/><circle cx="15" cy="12" r="1.3"/><circle cx="9" cy="18" r="1.3"/><circle cx="15" cy="18" r="1.3"/>',
  move: '<path d="M5 12h14"/><path d="M13 6l6 6-6 6"/>'
};
function gmLvIcon(name) { return '<svg class="lv-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + (GM_LV_SVG[name] || "") + '</svg>'; }

function gmLvRedraw() {
  var scroll = {}, left = 0;
  var cols = document.querySelector(".lv-cols");
  if (cols) { left = cols.scrollLeft; }
  Array.prototype.forEach.call(document.querySelectorAll(".lv-col-body"), function(el) {
    var st = el.parentNode && el.parentNode.getAttribute("data-stage");
    if (st) { scroll[st] = el.scrollTop; }
  });
  if (document.getElementById("gmCrmList") && typeof gmRenderCrmList === "function") { gmRenderCrmList(); }
  var cols2 = document.querySelector(".lv-cols");
  if (cols2) { cols2.scrollLeft = left; }
  Array.prototype.forEach.call(document.querySelectorAll(".lv-col-body"), function(el) {
    var st = el.parentNode && el.parentNode.getAttribute("data-stage");
    if (st && scroll[st]) { el.scrollTop = scroll[st]; }
  });
}

function gmLvOpenLead(id) {
  if (gmLv.drag && gmLv.drag.moved) { return; }
  var list = (gmLeadsData && gmLeadsData.leads) || [];
  for (var i = 0; i < list.length; i++) { if (list[i].id === id) { gmOpenLead(i); return; } }
}

// The view that is chosen, drawn into #gmCrmList. A failure here shows a message and a way back, never a blank screen.
function gmLvListHtml() {
  try {
    return gmLv.choice === "board" ? gmLvBoardHtml() : gmLvTodayHtml();
  } catch (e) {
    console.error("pipeline view: " + (e && e.message));
    return '<div class="content-card lv-empty" role="alert"><p>' + gmLvEsc(gmT("Não foi possível mostrar esta visão.", "Could not show this view.")) + '</p>' +
      '<button type="button" class="btn-outline" onclick="gmLvChoose(\'' + gmLv.choice + '\')">' + gmLvEsc(gmT("Voltar ao pipeline", "Back to the pipeline")) + '</button></div>';
  }
}

// ═══ Booking: is it on for this business (needed for the Send booking link button on Today) ═══
function gmLvBookingKnown() {
  var who = typeof clientId !== "undefined" ? clientId : "";
  if (gmLv.bkFor !== who) { gmLv.bkFor = who; gmLv.bk = null; gmLv.bkBusy = false; }
  if (gmLv.bk === null && typeof gmBkLeadState === "object" && gmBkLeadState) {
    Object.keys(gmBkLeadState).forEach(function(k) {
      var s = gmBkLeadState[k];
      if (gmLv.bk === null && s && typeof s.enabled === "boolean") { gmLv.bk = s.enabled; }
    });
  }
  return gmLv.bk;
}

function gmLvLoadBooking(leadId) {
  if (gmLv.bkBusy || gmLvBookingKnown() !== null || !leadId) { return; }
  gmLv.bkBusy = true;
  var who = gmLv.bkFor;
  gmApi("leads/" + encodeURIComponent(leadId) + "/booking").then(function(d) {
    if (gmLv.bkFor !== who) { return; }
    gmLv.bk = !!(d && d.enabled);
    gmLv.bkBusy = false;
    if (gmLv.choice === "today") { gmLvRedraw(); }
  }).catch(function(e) {
    // Not known: the button stays hidden and the rest of Today works.
    gmLv.bkBusy = false;
    gmLv.bk = false;
    console.error("booking state: " + (e && e.message));
  });
}

// ═══ Today ═════════════════════════════════════════════════════════════════════════
var GM_LV_GROUP_TITLES = {
  "new": ["Novos leads esperando", "New leads waiting"],
  visits: ["Visitas hoje e amanhã", "Visits today and tomorrow"],
  estimates: ["Orçamentos para acompanhar", "Estimates to follow up"],
  quiet: ["Leads parados", "Quiet leads"]
};

function gmLvVisitTime(at) {
  return /[T ]\d\d:\d\d/.test(String(at || "")) ? formatTime(at) : "";
}

function gmLvWhyText(item) {
  var n = item.days;
  if (item.why === "new_waiting") {
    return n === 0 ? gmT("Sem contato ainda. Chegou hoje.", "No contact yet. Arrived today.")
      : gmT("Sem contato ainda. Esperando há " + gmLvDaysText(n) + ".", "No contact yet. Waiting " + gmLvDaysText(n) + ".");
  }
  if (item.why === "visit_today" || item.why === "visit_tomorrow") {
    var when = item.why === "visit_today" ? gmT("hoje", "today") : gmT("amanhã", "tomorrow");
    var time = gmLvVisitTime(item.at);
    return gmT("Visita " + when + (time ? " às " + time : ""), "Visit " + when + (time ? " at " + time : ""));
  }
  if (item.why === "estimate_followup") {
    return gmT("Orçamento enviado há " + gmLvDaysText(n) + ", sem contato desde então.", "Estimate sent " + gmLvDaysText(n) + " ago, no contact since.");
  }
  return gmT("Sem contato nem mudança de estágio há " + gmLvDaysText(n) + ".", "No contact or stage change for " + gmLvDaysText(n) + ".");
}

// The person Call goes to: the lead's default person (the people sheet), else the lead's own phone.
function gmLvCallTarget(lead) {
  var phone = lead.telefone || "", to = "";
  if (typeof gmLcPerson === "function" && typeof gmLcDefaultWho === "function") {
    try {
      var p = gmLcPerson(lead, gmLcDefaultWho(lead));
      phone = p.phone || "";
      to = typeof gmLcIsCouple === "function" && gmLcIsCouple(lead) ? p.first : "";
    } catch (e) { phone = lead.telefone || ""; to = ""; }
  }
  return { phone: String(phone || "").replace(/[^\d+() .-]/g, ""), to: to };
}

// Call: the existing handler and logging. gmLogOutreach writes to the lead in gmDetailLead, so that is set first.
function gmLvCall(ev, id) {
  var lead = gmLvFind(id);
  if (!lead) { return false; }
  var t = gmLvCallTarget(lead);
  if (!t.phone) { if (ev && ev.preventDefault) { ev.preventDefault(); } return false; }
  gmDetailLead = lead;
  return gmStartCall(ev, t.phone, t.to);
}

// Send booking link: the existing booking send sheet.
function gmLvBook(id) {
  var lead = gmLvFind(id);
  if (!lead) { return; }
  gmDetailLead = lead;
  gmBkSendOpen(id);
}

function gmLvTodayRowHtml(item, bookingOn) {
  var lead = item.lead, id = gmLvJs(lead.id);
  var t = gmLvCallTarget(lead);
  var days = item.why === "visit_today" || item.why === "visit_tomorrow" ? gmLvDaysInStage(lead, Date.now()) : item.days;
  var call = t.phone
    ? '<a data-help="pipeline-today-and-board#views#7" class="lv-btn" href="' + gmLvEsc(gmCallHref(t.phone)) + '" onclick="return gmLvCall(event, \'' + id + '\')">' + gmLvIcon("phone") + gmLvEsc(gmT("Ligar", "Call")) + '</a>'
    : '<span class="lv-btn lv-off" role="link" aria-disabled="true">' + gmLvIcon("phone") + gmLvEsc(gmT("Sem telefone", "No phone number")) + '</span>';
  var book = bookingOn === true
    ? '<button data-help="pipeline-today-and-board#views#8" type="button" class="lv-btn lv-btn-two" onclick="gmLvBook(\'' + id + '\')">' + gmLvIcon("link") + gmLvEsc(gmT("Enviar link de agendamento", "Send booking link")) + '</button>'
    : "";
  return '<li class="lv-row" data-lead="' + gmLvEsc(lead.id) + '">' +
    '<button type="button" class="lv-row-main" onclick="gmLvOpenLead(\'' + id + '\')">' +
      '<span class="lv-row-name">' + gmLvEsc(lead.cliente) + '</span>' +
      '<span class="lv-row-why">' + gmLvEsc(gmLvWhyText(item)) + '</span>' +
    '</button>' +
    (days === null || days === undefined ? "" : '<span class="lv-days">' + gmLvEsc(gmLvDaysText(days)) + '</span>') +
    '<div class="lv-row-acts">' + call + book + '</div>' +
  '</li>';
}

function gmLvMoreButton(key, hidden, step) {
  return '<button type="button" class="lv-more" onclick="gmLvShowMore(\'' + key + '\', ' + step + ')">' +
    gmLvEsc(gmT("Mostrar mais " + Math.min(hidden, step), "Show " + Math.min(hidden, step) + " more")) + '</button>';
}

function gmLvShowMore(key, step) {
  gmLv.more[key] = (gmLv.more[key] || 0) + step;
  gmLvRedraw();
}

function gmLvTodayHtml() {
  var leads = (gmLeadsData && gmLeadsData.leads) || [];
  if (!leads.length) {
    return '<div class="content-card lv-empty"><p>' + gmLvEsc(gmT("Nenhum lead ainda. Toque em + para adicionar o primeiro.", "No leads yet. Tap + to add the first one.")) + '</p></div>';
  }
  var groups = gmLvTodayGroups(leads, gmLvNow());
  var first = null;
  groups.forEach(function(g) { if (!first && g.items.length) { first = g.items[0].lead.id; } });
  var bookingOn = gmLvBookingKnown();
  if (bookingOn === null && first) { setTimeout(function() { gmLvLoadBooking(first); }, 0); }
  var total = 0;
  groups.forEach(function(g) { total += g.items.length; });
  if (!total) {
    return '<div class="content-card lv-empty"><p class="lv-empty-title">' + gmLvEsc(gmT("Nada para fazer agora", "Nothing to do right now")) + '</p>' +
      '<p>' + gmLvEsc(gmT("Todo lead ativo teve contato recentemente e não há visitas hoje nem amanhã.", "Every live lead has had contact lately and no visits are coming up today or tomorrow.")) + '</p></div>';
  }
  var html = '<div class="lv-today" data-lv="today">';
  groups.forEach(function(g) {
    if (!g.items.length) { return; }
    var shown = GM_LV_TODAY_ROWS + (gmLv.more[g.key] || 0);
    var title = GM_LV_GROUP_TITLES[g.key];
    html += '<section class="content-card lv-group" data-group="' + g.key + '" aria-label="' + gmLvEsc(gmT(title[0], title[1])) + '">' +
      '<h3 class="lv-group-head"><span>' + gmLvEsc(gmT(title[0], title[1])) + '</span><span class="lv-count">' + g.items.length + '</span></h3><ul class="lv-list">';
    g.items.slice(0, shown).forEach(function(item) { html += gmLvTodayRowHtml(item, bookingOn); });
    html += '</ul>';
    if (g.items.length > shown) { html += gmLvMoreButton(g.key, g.items.length - shown, GM_LV_TODAY_ROWS); }
    html += '</section>';
  });
  return html + '</div>';
}

// ═══ Board ═════════════════════════════════════════════════════════════════════════
// The leads of one column: the same filters as the other views (search, month, seller, Show paused), and a lead that is
// being moved already sits in the column it is going to.
function gmLvColumnsLeads(stages) {
  var by = {};
  stages.forEach(function(s) { by[s] = []; });
  stages.forEach(function(s) {
    gmLeadsInStage(s).forEach(function(l) {
      var to = gmLv.pending[l.id];
      var key = to && by[to] ? to : s;
      by[key].push(l);
    });
  });
  return by;
}

function gmLvMoneyText(v) { return fmtNum(v, "currency"); }

function gmLvCardHtml(lead, stage) {
  var id = gmLvJs(lead.id);
  var days = gmLvDaysInStage(lead, Date.now());
  var busy = !!gmLv.pending[lead.id];
  var value = lead.valor !== null && lead.valor !== undefined ? gmLvMoneyText(lead.valor) : "";
  var next = lead.proxima_acao ? gmLvEsc(lead.proxima_acao) : '<span class="lv-quiet">' + gmLvEsc(gmT("Sem próxima ação", "No next action")) + '</span>';
  return '<article class="lv-card' + (busy ? " lv-card-busy" : "") + '" data-lead="' + gmLvEsc(lead.id) + '"' + (busy ? ' aria-busy="true"' : "") + '>' +
    '<div class="lv-grip" aria-hidden="true">' + gmLvIcon("grip") + '</div>' +
    '<button type="button" class="lv-card-open" onclick="gmLvOpenLead(\'' + id + '\')">' +
      '<span class="lv-card-name">' + gmLvEsc(lead.cliente) + '</span>' +
      (value ? '<span class="lv-card-value">' + gmLvEsc(value) + '</span>' : "") +
      '<span class="lv-card-meta">' + (busy ? gmLvEsc(gmT("Movendo…", "Moving…")) :
        (days === null ? "" : gmLvEsc(isEn() ? days + (days === 1 ? " day in stage" : " days in stage") : days + (days === 1 ? " dia no estágio" : " dias no estágio")))) + '</span>' +
      '<span class="lv-card-next">' + next + '</span>' +
    '</button>' +
    '<button data-help="pipeline-today-and-board#views#13" type="button" class="lv-move"' + (busy ? " disabled" : "") + ' onclick="gmLvMoveOpen(\'' + id + '\')" aria-label="' + gmLvEsc(gmT("Mover ", "Move ") + lead.cliente) + '">' +
      gmLvIcon("move") + gmLvEsc(gmT("Mover para", "Move to")) + '</button>' +
  '</article>';
}

function gmLvColumnHtml(col, on, stage) {
  var label = gmStageLabel(stage);
  var done = gmLvIsDoneStage(stage);
  var cap = GM_LV_COLUMN_CARDS + (gmLv.more[stage] || 0);
  var html = '<section class="lv-col' + (on ? " lv-col-on" : "") + '" data-stage="' + gmLvEsc(stage) + '" data-drop-stage="' + gmLvEsc(stage) + '" aria-label="' +
    gmLvEsc(label + ", " + col.count) + '">' +
    '<div class="lv-col-head"><span class="lv-col-name">' + gmLvEsc(label) + '</span><span class="lv-count">' + col.count + '</span>' +
    '<span class="lv-col-total">' + gmLvEsc(gmLvMoneyText(col.total)) + '</span></div><div class="lv-col-body">';
  if (!col.leads.length) { html += '<p class="lv-col-empty">' + gmLvEsc(gmT("Nenhum lead aqui", "No leads here")) + '</p>'; }
  col.leads.slice(0, cap).forEach(function(l) { html += gmLvCardHtml(l, stage); });
  if (col.leads.length > cap) { html += gmLvMoreButton(stage, col.leads.length - cap, GM_LV_COLUMN_CARDS); }
  if (done) {
    if (gmLv.showAll[stage]) {
      html += '<p class="lv-col-note"><button type="button" class="lv-link" onclick="gmLvToggleAll(\'' + gmLvJs(stage) + '\')">' + gmLvEsc(gmT("Mostrar só os últimos 30 dias", "Show only the last 30 days")) + '</button></p>';
    } else {
      html += '<p class="lv-col-note">' + gmLvEsc(gmT("Mostrando os últimos 30 dias.", "Showing the last 30 days.")) + ' ' +
        (col.hidden ? '<button type="button" class="lv-link" onclick="gmLvToggleAll(\'' + gmLvJs(stage) + '\')">' +
          gmLvEsc(gmT("Mostrar tudo (" + col.hidden + " a mais)", "Show all (" + col.hidden + " more)")) + '</button>' : "") + '</p>';
    }
  }
  return html + '</div></section>';
}

function gmLvToggleAll(stage) {
  gmLv.showAll[stage] = !gmLv.showAll[stage];
  gmLvRedraw();
}

function gmLvBoardHtml() {
  var stages = gmConfig.method.stages;
  if (!gmLv.boardStage || stages.indexOf(gmLv.boardStage) === -1) { gmLv.boardStage = stages[0]; }
  var by = gmLvColumnsLeads(stages);
  var now = Date.now();
  var cols = stages.map(function(s) { return gmLvBoardColumn(by[s], s, now, !!gmLv.showAll[s]); });
  var tabs = '<div class="lv-tabs" role="tablist" aria-label="' + gmLvEsc(gmT("Estágios", "Stages")) + '">';
  stages.forEach(function(s, i) {
    var on = s === gmLv.boardStage;
    tabs += '<button type="button" role="tab" class="lv-tab' + (on ? " lv-tab-on" : "") + '" data-drop-stage="' + gmLvEsc(s) + '" aria-selected="' + (on ? "true" : "false") +
      '" onclick="gmLvPickColumn(\'' + gmLvJs(s) + '\')">' + gmLvEsc(gmStageLabel(s)) + ' <span class="lv-tab-n">' + cols[i].count + '</span></button>';
  });
  tabs += '</div>';
  var html = '<div class="lv-board" data-lv="board">' + tabs + '<div class="lv-cols">';
  stages.forEach(function(s, i) { html += gmLvColumnHtml(cols[i], s === gmLv.boardStage, s); });
  return html + '</div><p class="lv-live" id="lvLive" role="status" aria-live="polite"></p></div>';
}

function gmLvPickColumn(stage) {
  gmLv.boardStage = stage;
  gmLvRedraw();
}

function gmLvLive(text) {
  var el = document.getElementById("lvLive");
  if (el) { el.textContent = text; }
}

// ═══ Moving a card ═════════════════════════════════════════════════════════════════
function gmLvMoveOpen(id) {
  var lead = gmLvFind(id);
  if (!lead) { return; }
  gmLv.moveId = id;
  var body = '<div class="u-fd-column u-ai-stretch gm-chip-set lv-move-list">';
  gmConfig.method.stages.forEach(function(s, i) {
    var cur = s === lead.estagio;
    body += '<button type="button" class="gm-choice-chip lv-move-opt' + (cur ? " gm-chip-sel" : "") + '"' + (cur ? ' aria-current="true"' : "") + ' data-stage="' + gmLvEsc(s) +
      '" onclick="gmLvMoveTo(' + i + ')">' + gmPillHtml(gmStageLabel(s), GM_STAGE_PILL[s]) + (cur ? ' <span class="lv-here">' + gmLvEsc(gmT("Aqui agora", "Here now")) + '</span>' : "") + '</button>';
  });
  body += '</div><button type="button" class="btn-outline gm-add-btn" onclick="gmSheetClose()">' + gmT("Cancelar", "Cancel") + '</button>';
  gmSheetOpen(gmLvEsc(gmT("Mover ", "Move ") + lead.cliente), body, "crm-lv-move");
  // Keyboard: the focus goes to the first stage in the list so Tab and Enter work inside the sheet (Escape already closes it).
  var firstOpt = document.querySelector(".lv-move-opt:not([aria-current])") || document.querySelector(".lv-move-opt");
  if (firstOpt && typeof firstOpt.focus === "function") { firstOpt.focus(); }
}

function gmLvMoveTo(i) {
  var stage = gmConfig.method.stages[i];
  var id = gmLv.moveId;
  gmLv.moveId = null;
  if (!stage || !id) { return; }
  var lead = gmLvFind(id);
  // Into Lost the Lost reason sheet takes over this one, so it is left open for it to replace.
  if (stage !== "perdido") { gmSheetClose(); }
  if (lead && lead.estagio !== stage) { gmLvMove(id, stage); }
}

// Every move, by drag or by the Move to list, goes through gmSetStage (the stage picker's own path).
function gmLvMove(id, stage) {
  var lead = gmLvFind(id);
  if (!lead || lead.estagio === stage || gmLv.pending[id]) { return; }
  var name = lead.cliente, from = lead.estagio;
  gmDetailLead = lead;
  if (stage === "perdido") {
    // Asks for the reason first. When that step ends (saved or cancelled) the board is drawn again instead of the lead card.
    gmLv.quiet = true;
    gmSetStage(stage);
    return;
  }
  gmLv.pending[id] = stage;
  gmLvRedraw();
  gmSetStage(stage, {
    after: function() {
      delete gmLv.pending[id];
      gmLvRedraw();
      gmLvLive(gmT(name + " foi para " + gmStageLabel(stage) + ".", name + " moved to " + gmStageLabel(stage) + "."));
      if (stage !== "fechado") { gmToast(gmT("Movido para " + gmStageLabel(stage), "Moved to " + gmStageLabel(stage))); }
    },
    onFail: function(e) {
      delete gmLv.pending[id];
      gmLvRedraw();
      var msg = gmT("Não foi possível mover " + name + ". O lead voltou para " + gmStageLabel(from) + ".",
                    "Could not move " + name + ". It is back in " + gmStageLabel(from) + ".");
      gmLvLive(msg);
      gmToast(msg + (e && e.message ? " " + e.message : ""));
      console.error("board move: " + (e && e.message));
    }
  });
}

// ═══ Drag with the pointer ═════════════════════════════════════════════════════════
// A mouse or pen drags from anywhere on the card. A finger drags from the grip only, so the page still scrolls. The Move to
// button does the same job for anyone who does not drag (keyboard, screen reader, one hand).
function gmLvDropStageAt(x, y) {
  var el = document.elementFromPoint(x, y);
  var hit = el && el.closest ? el.closest("[data-drop-stage]") : null;
  return hit ? hit.getAttribute("data-drop-stage") : null;
}

function gmLvDragMark(stage) {
  Array.prototype.forEach.call(document.querySelectorAll(".lv-drop-on"), function(el) { el.classList.remove("lv-drop-on"); });
  if (!stage) { return; }
  Array.prototype.forEach.call(document.querySelectorAll('[data-drop-stage="' + stage + '"]'), function(el) { el.classList.add("lv-drop-on"); });
}

function gmLvDragStart(ev) {
  if (ev.button !== undefined && ev.button !== 0) { return; }
  var t = ev.target;
  var card = t && t.closest ? t.closest(".lv-card") : null;
  if (!card || (t.closest && t.closest(".lv-move"))) { return; }
  var onGrip = !!t.closest(".lv-grip");
  if (!onGrip && ev.pointerType === "touch") { return; }
  gmLv.drag = { id: card.getAttribute("data-lead"), card: card, x: ev.clientX, y: ev.clientY, moved: false, ghost: null, stage: null, pointerId: ev.pointerId, dx: 0, dy: 0 };
  document.addEventListener("pointermove", gmLvDragMove);
  document.addEventListener("pointerup", gmLvDragEnd);
  document.addEventListener("pointercancel", gmLvDragCancel);
  document.addEventListener("keydown", gmLvDragKey);
}

function gmLvDragMove(ev) {
  var d = gmLv.drag;
  if (!d || (d.pointerId !== undefined && ev.pointerId !== d.pointerId)) { return; }
  if (!d.moved) {
    if (Math.abs(ev.clientX - d.x) + Math.abs(ev.clientY - d.y) < GM_LV_DRAG_PX) { return; }
    d.moved = true;
    var r = d.card.getBoundingClientRect();
    d.dx = d.x - r.left; d.dy = d.y - r.top;
    var ghost = d.card.cloneNode(true);
    ghost.classList.add("lv-ghost");
    ghost.removeAttribute("data-lead");
    ghost.style.width = r.width + "px";   // run time: the dragged card keeps its width
    document.body.appendChild(ghost);
    d.ghost = ghost;
    d.card.classList.add("lv-card-lifted");
    document.body.classList.add("lv-dragging");
  }
  ev.preventDefault();
  d.ghost.style.transform = "translate(" + Math.round(ev.clientX - d.dx) + "px, " + Math.round(ev.clientY - d.dy) + "px)";   // run time: follows the pointer
  d.stage = gmLvDropStageAt(ev.clientX, ev.clientY);
  gmLvDragMark(d.stage);
  var scroller = document.querySelector(".lv-cols");
  if (scroller) {
    var b = scroller.getBoundingClientRect();
    if (ev.clientX < b.left + 40) { scroller.scrollLeft -= 14; } else if (ev.clientX > b.right - 40) { scroller.scrollLeft += 14; }
  }
}

function gmLvDragStop() {
  var d = gmLv.drag;
  document.removeEventListener("pointermove", gmLvDragMove);
  document.removeEventListener("pointerup", gmLvDragEnd);
  document.removeEventListener("pointercancel", gmLvDragCancel);
  document.removeEventListener("keydown", gmLvDragKey);
  document.body.classList.remove("lv-dragging");
  gmLvDragMark(null);
  if (d) {
    if (d.ghost && d.ghost.parentNode) { d.ghost.parentNode.removeChild(d.ghost); }
    if (d.card) { d.card.classList.remove("lv-card-lifted"); }
  }
  // The click that follows a drag must not open the lead: gmLv.drag stays until that click has passed.
  setTimeout(function() { if (gmLv.drag === d) { gmLv.drag = null; } }, 0);
  return d;
}

function gmLvDragEnd(ev) {
  var d = gmLv.drag;
  if (!d || (d.pointerId !== undefined && ev.pointerId !== d.pointerId)) { return; }
  var stage = d.moved ? (gmLvDropStageAt(ev.clientX, ev.clientY) || d.stage) : null;
  gmLvDragStop();
  if (d.moved && stage) {
    var lead = gmLvFind(d.id);
    if (lead && lead.estagio !== stage) { gmLvMove(d.id, stage); }
  }
}

function gmLvDragCancel() { gmLvDragStop(); }
function gmLvDragKey(ev) { if (ev.key === "Escape") { gmLvDragStop(); } }

if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("pointerdown", function(ev) {
    if (gmLv.choice === "board" && ev.target && ev.target.closest && ev.target.closest(".lv-board")) { gmLvDragStart(ev); }
  });
}

// ═══ Rail ══════════════════════════════════════════════════════════════════════════

// leads: the leads of the selected stage that the list is about to show.
function gmLvRailDashHtml(stage, leads) {
  try {
    if (!gmLvPortalLook() || !leads || !leads.length) { return ""; }
    var s = gmLvStageStats(leads, stage, Date.now());
    var keys = s.reasons.map(function(r) { return r.key; });
    if (gmLv.reason !== null && keys.indexOf(gmLv.reason) === -1) { gmLv.reason = null; }
    gmLv.reasonKeys = keys;
    function tile(name, value) {
      return '<div class="gm-metric"><div class="gm-metric-name">' + gmLvEsc(name) + '</div><div class="gm-metric-value">' + gmLvEsc(value) + '</div></div>';
    }
    var html = '<div class="content-card lv-dash" data-lv="dash"><div class="lv-dash-grid">' +
      tile(gmT("Leads", "Leads"), String(s.count)) +
      tile(gmT("Valor total", "Total value"), gmLvMoneyText(s.total)) +
      tile(gmT("Mais antigo", "Oldest"), s.oldest === null ? gmT("Nenhum", "None") : gmLvDaysText(s.oldest)) +
      tile(gmT("Média no estágio", "Average in stage"), s.avg === null ? gmT("Nenhum", "None") : gmLvDaysText(s.avg)) +
      '</div>';
    if (s.reasons.length) {
      html += '<div class="lv-chips" role="group" aria-label="' + gmLvEsc(gmT("Filtrar por motivo da perda", "Filter by lost reason")) + '">' +
        '<button type="button" class="lv-chip' + (gmLv.reason === null ? " lv-chip-on" : "") + '" aria-pressed="' + (gmLv.reason === null ? "true" : "false") + '" onclick="gmLvPickReason(-1)">' +
        gmLvEsc(gmT("Todos", "All")) + ' <span class="lv-chip-n">' + s.count + '</span></button>';
      s.reasons.forEach(function(r, i) {
        var on = gmLv.reason === r.key;
        html += '<button type="button" class="lv-chip' + (on ? " lv-chip-on" : "") + '" aria-pressed="' + (on ? "true" : "false") + '" onclick="gmLvPickReason(' + i + ')">' +
          gmLvEsc(r.key ? gmLostReasonLabel(r.key) : gmT("Sem motivo registrado", "No reason recorded")) + ' <span class="lv-chip-n">' + r.count + '</span></button>';
      });
      html += '</div>';
    }
    return html + '</div>';
  } catch (e) {
    console.error("rail dashboard: " + (e && e.message));
    return "";
  }
}

function gmLvRailFilter(leads) {
  if (!gmLvPortalLook() || gmActiveStage !== "perdido" || gmLv.reason === null) { return leads; }
  return gmLvFilterByReason(leads, gmLv.reason);
}

function gmLvPickReason(i) {
  gmLv.reason = i < 0 ? null : (gmLv.reasonKeys[i] === undefined ? null : gmLv.reasonKeys[i]);
  gmRenderCrmList();
}

// "N days" in the stage, on a Rail row only.
function gmLvRailRowHtml(lead) {
  var h = gmLeadRowHtml(lead);
  if (!gmLvPortalLook()) { return h; }
  var n = gmLvDaysInStage(lead, Date.now());
  var tail = "</span></button>";
  if (n === null || h.slice(-tail.length) !== tail) { return h; }
  return h.slice(0, -tail.length) + '<div class="lv-rail-days">' + gmLvEsc(isEn() ? n + (n === 1 ? " day" : " days") : n + (n === 1 ? " dia" : " dias")) + '</div>' + tail;
}

// ═══ Joining the existing screens (the old functions stay as they are; these only add) ═══
if (typeof gmRenderLeadSheet === "function") {
  var gmLvRenderLeadSheetOld = gmRenderLeadSheet;
  gmRenderLeadSheet = function() {
    // The Lost reason step started from a Board move ends here: the board comes back, not the lead card.
    if (gmLv.quiet) { gmLv.quiet = false; gmLvRedraw(); return undefined; }
    return gmLvRenderLeadSheetOld.apply(this, arguments);
  };
}
if (typeof gmOpenLead === "function") {
  var gmLvOpenLeadOld = gmOpenLead;
  gmOpenLead = function() { gmLv.quiet = false; return gmLvOpenLeadOld.apply(this, arguments); };
}
// Choosing the old toggle or the spreadsheet leaves Today and Board, so coming back from the spreadsheet lands on Stacked or Rail as before.
if (typeof gmToggleViewMode === "function") {
  var gmLvToggleOld = gmToggleViewMode;
  gmToggleViewMode = function() { gmLvInit(); if (gmLv.choice) { gmLvSetChoice(""); } return gmLvToggleOld.apply(this, arguments); };
}
if (typeof gmGridOpen === "function") {
  var gmLvGridOpenOld = gmGridOpen;
  gmGridOpen = function() { gmLvInit(); if (gmLv.choice) { gmLvSetChoice(""); } return gmLvGridOpenOld.apply(this, arguments); };
}
if (typeof gmPickStage === "function") {
  var gmLvPickStageOld = gmPickStage;
  gmPickStage = function() { gmLv.reason = null; return gmLvPickStageOld.apply(this, arguments); };
}
