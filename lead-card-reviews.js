// Review requests on the new lead card and on the project (lead card redesign, phase 5). Loaded after gm.js and lead-card.js.
//
//   * Closed card: "Ask for a Google review" (the hero button) and, only for a lead that has a Thumbtack review link, "Ask for a
//     Thumbtack review". Both run gmLcReviewPress(target). Never on an estimate: the press does nothing unless the lead is Closed.
//   * Project: a Thumbtack button under the existing Google one, only when the project's lead has a Thumbtack review link.
//   * Every press opens Messages or WhatsApp with the text filled in (links built by gmLcSendHref) and the person presses Send. Apex
//     sends nothing. The request is written to the server only after a button is pressed, and the line "Review requested 10/05/2026
//     by Maria" changes only after the server answers.
//
// Every customer is asked the same neutral way (FTC 16 CFR Part 465, Google Business Profile policy): no incentive, never only the
// happy ones, and nothing in this file reads a logged objection, a note, a sentiment or a rating. A test keeps it that way.

var gmLcRv = {};          // lead id -> { state: "loading" | "ready" | "error", d: the review-request payload }
var gmLcRvSend = null;    // the open review sheet: { kind: "lead" | "project", id, target, state, d, phone, toName, message, note }

function gmLcRvEsc(s) { return escHtml(String(s === null || s === undefined ? "" : s)); }

function gmLcReviewLineText(last) {
  if (!last || !last.requested_at) { return ""; }
  return gmT("Avaliação pedida em ", "Review requested ") + formatDateUTC(last.requested_at) + (last.requested_by ? gmT(" por ", " by ") + last.requested_by : "");
}

// ═══ The line on the Closed card ═══════════════════════════════════════════════════════
function gmLcReviewSlotHtml(lead) {
  if (!lead || lead.estagio !== "fechado") { return ""; }
  var r = gmLcRv[lead.id];
  if (!r || r.state === "loading") { return '<p class="lc-quiet" role="status">' + gmLcRvEsc(gmT("Verificando os pedidos de avaliação…", "Checking review requests…")) + '</p>'; }
  if (r.state === "error") {
    return '<p class="lc-quiet">' + gmLcRvEsc(gmT("Não foi possível carregar os pedidos de avaliação.", "Could not load review requests.")) + ' ' +
      '<button type="button" class="lc-link" onclick="gmLcReviewLoad(\'' + gmLcJs(lead.id) + '\')">' + gmLcRvEsc(gmT("Tentar de novo", "Try again")) + '</button></p>';
  }
  var line = gmLcReviewLineText(r.d && r.d.last);
  return '<p class="lc-quiet">' + gmLcRvEsc(line || gmT("Nenhum pedido de avaliação ainda.", "No review request yet.")) + '</p>';
}

function gmLcReviewSlotDraw(leadId) {
  if (typeof gmLcCurrent === "function" && !gmLcCurrent(leadId)) { return; }
  if (gmDetailLead) { gmLcSet("lcReviewSlot", gmLcReviewSlotHtml(gmDetailLead)); }
}

function gmLcReviewLoad(leadId) {
  var lead = gmDetailLead;
  if (!lead || lead.id !== leadId || lead.estagio !== "fechado") { return Promise.resolve(); }
  if (!gmLcRv[leadId] || gmLcRv[leadId].state === "error") { gmLcRv[leadId] = { state: "loading", d: null }; gmLcReviewSlotDraw(leadId); }
  return gmApi("leads/" + encodeURIComponent(leadId) + "/review-request").then(function(d) {
    gmLcRv[leadId] = { state: "ready", d: d };
    gmLcReviewSlotDraw(leadId);
  }).catch(function(e) {
    console.error("review state: " + (e && e.message));
    gmLcRv[leadId] = { state: "error", d: null };
    gmLcReviewSlotDraw(leadId);
  });
}

// ═══ The sheet ═══════════════════════════════════════════════════════════════════════════
function gmLcReviewTitle(target) {
  return target === "thumbtack" ? gmT("Pedir avaliação no Thumbtack", "Ask for a Thumbtack review") : gmT("Pedir avaliação no Google", "Ask for a Google review");
}

function gmLcReviewParts(d, target) {
  if (!d) { return { hasLink: false, message: "" }; }
  if (target === "thumbtack") { return { hasLink: !!(d.thumbtack && d.thumbtack.has_link), message: (d.thumbtack && d.thumbtack.message) || "" }; }
  return { hasLink: !!d.has_link, message: d.message || "" };
}

function gmLcReviewSheetHtml(st) {
  var back = '<button type="button" class="gm-btn-secondary" onclick="gmLcReviewBack()">' + gmLcRvEsc(gmT("Voltar", "Back")) + '</button>';
  if (st.state === "loading") { return '<div class="gm-sheet-section"><p class="muted" role="status">' + gmLcRvEsc(gmT("Carregando…", "Loading…")) + '</p>' + back + '</div>'; }
  if (st.state === "error") {
    return '<div class="gm-sheet-section"><p class="gm-warn" role="alert">' + gmLcRvEsc(gmT("Não foi possível preparar o pedido de avaliação.", "Could not prepare the review request.")) + '</p>' +
      '<button type="button" class="gm-btn-secondary" onclick="gmLcReviewRetry()">' + gmLcRvEsc(gmT("Tentar de novo", "Try again")) + '</button>' + back + '</div>';
  }
  var parts = gmLcReviewParts(st.d, st.target);
  if (!parts.hasLink) {
    var why;
    if (st.target === "thumbtack") { why = '<p class="muted">' + gmLcRvEsc(gmT("Não há link de avaliação do Thumbtack para este cliente.", "There is no Thumbtack review link for this customer.")) + '</p>'; }
    else if (gmIsSeller()) { why = '<p class="muted">' + gmLcRvEsc(gmT("O dono ainda não adicionou o link de avaliação do Google.", "The owner has not added the Google review link yet.")) + '</p>'; }
    else {
      why = '<p class="muted">' + gmLcRvEsc(gmT("Adicione primeiro o seu link de avaliação do Google", "Add your Google review link first")) + '</p>' +
        '<button type="button" class="gm-btn-secondary" onclick="gmReviewOpenSettings()">' + gmLcRvEsc(gmT("Abrir configurações", "Open settings")) + '</button>';
    }
    return '<div class="gm-sheet-section">' + why + back + '</div>';
  }
  var phone = st.phone || (st.d && st.d.phone) || "";
  var text = st.message || parts.message;
  var last = st.d && st.d.last;
  var to = st.toName ? '<p class="u-ws-pre-wrap gm-derived-note">' + gmLcRvEsc(gmT("Para: ", "To: ") + st.toName) + '</p>' : "";
  var sms = gmLcSendHref("text", phone, text), wa = gmLcSendHref("whatsapp", phone, text);
  var send = sms
    ? '<div class="gm-contact-row">' +
        '<a class="gm-contact-btn gm-sms" href="' + gmLcRvEsc(sms) + '" onclick="gmLcReviewSent(\'text\')">' + gmIcon("sms") + gmLcRvEsc(gmT("Mensagem de texto", "Text message")) + '</a>' +
        '<a class="gm-contact-btn gm-wa" href="' + gmLcRvEsc(wa) + '" target="_blank" rel="noopener" onclick="gmLcReviewSent(\'whatsapp\')">' + gmIcon("wa") + 'WhatsApp</a></div>'
    : '<p class="gm-warn">' + gmLcRvEsc(gmT("Sem telefone do cliente no lead.", "No customer phone on the lead.")) + '</p>';
  return '<div class="gm-sheet-section">' + to + send +
    '<div class="u-mt-12px gm-field-label">' + gmLcRvEsc(gmT("Mensagem", "Message")) + '</div>' +
    '<p class="u-ws-pre-wrap gm-derived-note">' + gmLcRvEsc(text) + '</p>' +
    '<button data-help="ask-for-google-review#review#15" type="button" class="gm-btn-secondary" onclick="gmLcReviewCopy()">' + gmLcRvEsc(gmT("Copiar mensagem", "Copy message")) + '</button>' +
    (st.note ? '<p class="gm-warn" role="alert">' + gmLcRvEsc(st.note) + '</p>' : "") +
    (last && last.requested_at ? '<p class="gm-derived-note" id="gmLcRvLine">' + gmLcRvEsc(gmLcReviewLineText(last)) + '</p>' : "") +
    back + '</div>';
}

function gmLcReviewRender() {
  var st = gmLcRvSend;
  if (!st) { return; }
  gmSheetOpen(gmLcRvEsc(gmLcReviewTitle(st.target)), gmLcReviewSheetHtml(st));
}

// The person the buttons go to, and the message greeting them (the server writes it for the lead's main person).
function gmLcReviewFill(st, lead) {
  var who = gmLcWho(lead), p = gmLcPerson(lead, who);
  st.phone = p.phone || (st.d && st.d.phone) || "";
  st.toName = gmLcIsCouple(lead) ? p.first : "";
  var parts = gmLcReviewParts(st.d, st.target);
  st.message = typeof gmTplSwapGreeting === "function" ? gmTplSwapGreeting(parts.message, gmLcFirstName(lead.cliente), p.first) : parts.message;
}

function gmLcReviewPress(target) {
  var lead = gmDetailLead;
  // Never on an estimate or an open lead: a review is asked once the sale is won.
  if (!lead || lead.estagio !== "fechado") { return; }
  var st = { kind: "lead", id: lead.id, target: target === "thumbtack" ? "thumbtack" : "google", state: "loading", d: null, phone: "", toName: "", message: "", note: "" };
  gmLcRvSend = st;
  gmLcReviewRender();
  gmLcReviewFetch(st);
}

function gmLcReviewFetch(st) {
  gmApi("leads/" + encodeURIComponent(st.id) + "/review-request").then(function(d) {
    if (gmLcRvSend !== st) { return; }
    st.d = d; st.state = "ready";
    gmLcRv[st.id] = { state: "ready", d: d };
    var lead = gmDetailLead && gmDetailLead.id === st.id ? gmDetailLead : null;
    if (lead) { gmLcReviewFill(st, lead); }
    gmLcReviewRender();
  }).catch(function(e) {
    console.error("review request: " + (e && e.message));
    if (gmLcRvSend !== st) { return; }
    st.state = "error";
    gmLcReviewRender();
  });
}

function gmLcReviewRetry() {
  var st = gmLcRvSend;
  if (!st || st.kind !== "lead") { return; }
  st.state = "loading";
  gmLcReviewRender();
  gmLcReviewFetch(st);
}

function gmLcReviewBack() {
  var st = gmLcRvSend;
  gmLcRvSend = null;
  if (st && st.kind === "project") {
    var list = (gmJobsData && gmJobsData.jobs) || [];
    for (var i = 0; i < list.length; i++) { if (list[i].id === st.id) { gmOpenJob(i); return; } }
    gmSheetClose();
    return;
  }
  gmRenderLeadSheet();
}

// One press of Text, WhatsApp or Copy. The link has already gone ahead; this writes the request and then, only when the server has
// answered, updates the line. A lead press writes lead_id, a project press writes project_id (the server does it by the route).
function gmLcReviewSent(channel) {
  var st = gmLcRvSend;
  if (!st || st.state !== "ready") { return; }
  var api = channel === "text" ? "sms" : channel === "whatsapp" ? "whatsapp" : "copy";
  if (st.kind === "lead" && channel !== "copy" && gmDetailLead && gmDetailLead.id === st.id) { gmLogOutreach(channel === "whatsapp" ? "WhatsApp" : "Text message", st.toName); }
  var path = (st.kind === "project" ? "jobs/" : "leads/") + encodeURIComponent(st.id) + "/review-request";
  st.note = "";
  gmApi(path, { method: "POST", body: { channel: api, target: st.target } }).then(function(r) {
    if (r && r.logged && r.last) {
      st.d.last = r.last;
      if (st.kind === "lead") { gmLcRv[st.id] = { state: "ready", d: st.d }; gmLcReviewSlotDraw(st.id); }
      else if (typeof gmReviewData !== "undefined" && gmReviewData[st.id]) { gmReviewData[st.id].last = r.last; if (typeof gmReviewLineDraw === "function") { gmReviewLineDraw(st.id); } }
    } else { st.note = gmT("O pedido não pôde ser registrado, mas a mensagem já foi aberta.", "The request could not be recorded, but the message was opened."); }
    if (gmLcRvSend === st) { gmLcReviewRender(); }
  }).catch(function(e) {
    console.error("review request log: " + (e && e.message));
    st.note = gmT("O pedido não pôde ser registrado, mas a mensagem já foi aberta.", "The request could not be recorded, but the message was opened.");
    if (gmLcRvSend === st) { gmLcReviewRender(); }
  });
}

function gmLcReviewCopy() {
  var st = gmLcRvSend;
  if (!st || st.state !== "ready") { return; }
  var text = st.message;
  var done = function() { gmToast(gmT("Mensagem copiada", "Message copied")); gmLcReviewSent("copy"); };
  if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(function() { gmLcReviewCopyCard(text); });
  } else { gmLcReviewCopyCard(text); }
}
function gmLcReviewCopyCard(text) {
  if (typeof gmReviewCopyCard === "function") { gmReviewCopyCard(text); }
}

// ═══ The project: the Thumbtack part ═══════════════════════════════════════════════════
// Under the existing Google button. Shown only when the project's lead has a Thumbtack review link (the project route says so).
function gmLcTtProjectHtml(jobId) {
  var d = typeof gmReviewData !== "undefined" ? gmReviewData[jobId] : null;
  if (!d || !d.thumbtack || !d.thumbtack.has_link) { return ""; }
  return '<button type="button" class="u-w-100 u-m-6px-0-4px gm-btn-secondary" id="gmLcTtBtn" onclick="gmLcTtProjectOpen(\'' + gmLcJs(jobId) + '\')">' +
    gmLcRvEsc(gmT("Pedir avaliação no Thumbtack", "Ask for a Thumbtack review")) + '</button>';
}

function gmLcTtProjectDraw(jobId) {
  var el = document.getElementById("gmLcTtSlot");
  if (el && typeof gmSheetKind !== "undefined" && gmSheetKind === "job" && gmSheetRow && gmSheetRow.id === jobId) { el.innerHTML = gmLcTtProjectHtml(jobId); }
}

function gmLcTtProjectOpen(jobId) {
  var d = gmReviewData[jobId];
  if (!d || !d.thumbtack || !d.thumbtack.has_link) { return; }
  var row = null;
  ((gmJobsData && gmJobsData.jobs) || []).forEach(function(j) { if (j.id === jobId) { row = j; } });
  var lead = row && row.lead_id ? gmLeadById(row.lead_id) : null;
  gmLcRvSend = { kind: "project", id: jobId, target: "thumbtack", state: "ready", d: d, phone: d.phone || (lead && lead.telefone) || "", toName: "", message: d.thumbtack.message, note: "" };
  gmLcReviewRender();
}
