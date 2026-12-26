// Duplicates, past work, merge and unmerge on the new lead card (lead card redesign, phase 4).
// Loaded after gm.js and lead-card.js. Nothing here blocks anything: the banner only offers, and every answer from the server is
// shown before it is believed (no success until the server says so).
//
// What lives here:
//   * The banner "May be the same lead" in #lcBannerSlot, from GET leads/:id/related (phone first, then email).
//   * The strip "Past work with this customer" in #lcPastWorkSlot (matching Closed leads and their projects).
//   * Merge with another lead (gmLcMergeOpen): pick, confirm in the page with what is kept, result with what was left behind.
//   * Undo for the last merge, right after it and from the merged survivor (POST unmerge).
//   * "New job, same customer" (POST same-customer) and "Not the same lead" (POST not-duplicate).
// The server decides everything that matters: both leads must belong to this business, and a seller can merge only leads they own.

var gmLcRel = {};            // lead id -> { state: "loading" | "ready" | "error", duplicates: [], past_work: [] }
var gmLcMergeSt = null;      // the merge sheet: { leadId, query, otherId, busy, err }
var gmLcBusyOn = {};         // "kind:otherId" -> true while a request for that button is out
var gmLcUndoBusy = {};       // survivor id -> true while an unmerge is out

function gmLcMEsc(s) { return escHtml(String(s === null || s === undefined ? "" : s)); }

function gmLcJoinList(list) {
  var and = gmT(" e ", " and ");
  if (list.length <= 2) { return list.join(and); }
  return list.slice(0, -1).join(", ") + and + list[list.length - 1];
}

// A date the server stored: date only values stay as they are, stamps are shown on the same clock as every other stamp.
function gmLcDateOf(s) {
  if (!s) { return ""; }
  return /^\d{4}-\d\d-\d\d$/.test(String(s)) ? formatDate(s) : formatDateUTC(s);
}

function gmLcPhoneDigits(p) {
  var d = String(p === null || p === undefined ? "" : p).replace(/\D/g, "");
  return d.length >= 7 ? d.slice(-10) : "";
}

// ═══ Related leads: loading ═══════════════════════════════════════════════════════════
function gmLcRelLoad(leadId, force) {
  var had = gmLcRel[leadId];
  if (!had || had.state === "error" || force) { gmLcRel[leadId] = { state: had && had.state === "ready" ? "ready" : "loading", duplicates: (had && had.duplicates) || [], past_work: (had && had.past_work) || [] }; }
  gmLcRelDraw(leadId);
  return gmApi("leads/" + encodeURIComponent(leadId) + "/related").then(function(d) {
    gmLcRel[leadId] = { state: "ready", duplicates: (d && d.duplicates) || [], past_work: (d && d.past_work) || [] };
    gmLcRelDraw(leadId);
  }).catch(function(e) {
    console.error("related leads: " + (e && e.message));
    gmLcRel[leadId] = { state: "error", duplicates: [], past_work: [] };
    gmLcRelDraw(leadId);
  });
}

function gmLcRelDraw(leadId) {
  if (typeof gmLcCurrent === "function" && !gmLcCurrent(leadId)) { return; }
  var lead = gmDetailLead;
  if (!lead) { return; }
  gmLcSet("lcBannerSlot", gmLcBannerHtml(lead));
  gmLcSet("lcPastWorkSlot", gmLcPastWorkHtml(lead));
}

// ═══ The merged survivor: is there a merge to undo? ═════════════════════════════════════
// The events come newest first. A lead_unmerged cancels the next older lead_merged; the newest merge left over can be undone.
function gmLcMergeUndoInfo(events) {
  var skip = 0;
  var list = events || [];
  for (var i = 0; i < list.length; i++) {
    var a = list[i] && list[i].action;
    if (a === "lead_unmerged") { skip++; }
    else if (a === "lead_merged") {
      if (skip > 0) { skip--; } else { return { name: list[i].new_value || "" }; }
    }
  }
  return null;
}

// ═══ The banner ══════════════════════════════════════════════════════════════════════════
function gmLcDupText(item) {
  var src = (item.sources && item.sources.length ? item.sources : (item.source ? [item.source] : [])).map(function(s) { return gmStatusLabel(s); });
  var from = gmLcJoinList(src);
  var date = gmLcDateOf(item.date);
  var same = item.match === "email" ? gmT("o mesmo email", "the same email") : gmT("o mesmo telefone", "the same phone number");
  var added = !from && item.added_by ? gmT(" Adicionado por ", " Added by ") + item.added_by + "." : "";
  if (isEn()) {
    var art = /^[aeiou]/i.test(from) ? "an" : "a";
    return item.name + ", " + art + " " + (from ? from + " " : "") + "lead" + (date ? " from " + date : "") + ", has " + same + "." + added;
  }
  return item.name + ", lead" + (from ? " de " + from : "") + (date ? " de " + date : "") + ", tem " + same + "." + added;
}

function gmLcDupBannerHtml(lead, item) {
  var id = gmLcJs(item.id);
  var off = gmLcBusyOn["dup:" + item.id] ? ' disabled aria-busy="true"' : "";
  return '<div class="lc-banner" role="group" aria-label="' + gmLcMEsc(gmT("Pode ser o mesmo lead", "May be the same lead")) + '">' +
    '<b>' + gmLcMEsc(gmT("Pode ser o mesmo lead", "May be the same lead")) + '</b>' +
    '<p>' + gmLcMEsc(gmLcDupText(item)) + ' ' + gmLcMEsc(gmT("Mesmo trabalho, ou um novo trabalho para o mesmo cliente?", "Same job, or a new job for the same customer?")) + '</p>' +
    '<div class="lc-acts">' +
      '<button data-help="lead-duplicates-and-past-work#merge#2" type="button" class="lc-btn"' + off + ' onclick="gmLcMergePick(\'' + id + '\')">' + gmLcMEsc(gmT("Mesmo trabalho, unir", "Same job, merge")) + '</button>' +
      '<button data-help="lead-duplicates-and-past-work#other#1" type="button" class="lc-btn lc-btn-two"' + off + ' onclick="gmLcSameCustomer(\'' + id + '\')">' + gmLcMEsc(gmT("Novo trabalho, mesmo cliente", "New job, same customer")) + '</button>' +
    '</div>' +
    '<button data-help="lead-duplicates-and-past-work#other#2" type="button" class="lc-link lc-banner-no"' + off + ' onclick="gmLcNotDuplicate(\'' + id + '\')">' + gmLcMEsc(gmT("Não é o mesmo lead", "Not the same lead")) + '</button>' +
  '</div>';
}

function gmLcUndoLineHtml(lead) {
  var sig = gmLcSignalsFor(lead.id);
  if (!sig.loaded || !sig.loaded.events) { return ""; }
  var info = gmLcMergeUndoInfo(sig.events);
  if (!info) { return ""; }
  var busy = gmLcUndoBusy[lead.id];
  return '<div class="lc-banner lc-banner-quiet" role="group">' +
    '<b>' + gmLcMEsc(gmT("Unido com ", "Merged with ") + info.name) + '</b>' +
    '<p>' + gmLcMEsc(gmT("A outra cópia está escondida, não apagada. Dá para desfazer.", "The other copy is hidden, not deleted. You can undo it.")) + '</p>' +
    '<button data-help="lead-duplicates-and-past-work#merge#9" type="button" class="lc-btn lc-btn-two"' + (busy ? ' disabled aria-busy="true"' : "") + ' onclick="gmLcUndoRun(\'' + gmLcJs(lead.id) + '\')">' +
      gmLcMEsc(busy ? gmT("Desfazendo…", "Undoing…") : gmT("Desfazer a união", "Undo merge")) + '</button>' +
  '</div>';
}

function gmLcBannerHtml(lead) {
  var r = gmLcRel[lead.id];
  var s = "";
  if (r && r.state === "loading") {
    s += '<p class="lc-quiet" role="status">' + gmLcMEsc(gmT("Verificando se é o mesmo cliente…", "Checking for the same customer…")) + '</p>';
  } else if (r && r.state === "error") {
    s += '<div class="lc-banner lc-banner-quiet" role="group"><p>' + gmLcMEsc(gmT("Não foi possível verificar se é o mesmo cliente.", "Could not check for the same customer.")) + '</p>' +
      '<button type="button" class="lc-btn lc-btn-two" onclick="gmLcRelLoad(\'' + gmLcJs(lead.id) + '\', true)">' + gmLcMEsc(gmT("Tentar de novo", "Try again")) + '</button></div>';
  } else if (r && r.state === "ready") {
    r.duplicates.slice(0, 3).forEach(function(d) { s += gmLcDupBannerHtml(lead, d); });
    if (r.duplicates.length > 3) {
      var n = r.duplicates.length - 3;
      s += '<p class="lc-quiet">' + gmLcMEsc(isEn() ? n + " more possible matches" : n + " outras possíveis correspondências") + '</p>';
    }
  }
  return s + gmLcUndoLineHtml(lead);
}

// ═══ Past work ══════════════════════════════════════════════════════════════════════════
function gmLcPastWorkHtml(lead) {
  var r = gmLcRel[lead.id];
  if (!r || r.state !== "ready" || !r.past_work.length) { return ""; }
  var rows = r.past_work.slice(0, 5).map(function(p) {
    var money = Number(p.value) > 0 ? fmtNum(p.value, "currency") : "";
    var when = gmLcDateOf(p.closed_at || p.date);
    var sub = [gmStageLabel(p.stage), when].filter(function(x) { return x; }).join(", ");
    return '<button type="button" class="lc-past" onclick="gmLcPastOpen(\'' + gmLcJs(p.id) + '\')">' +
      '<span class="lc-past-t"><b>' + gmLcMEsc(p.project_name || p.name) + '</b><span>' + gmLcMEsc(sub) + '</span></span>' +
      (money ? '<span class="lc-past-v">' + gmLcMEsc(money) + '</span>' : "") +
      '<span class="lc-past-c">' + gmLcIcon("chev") + '</span></button>';
  }).join("");
  var more = r.past_work.length > 5 ? '<p class="lc-quiet lc-past-more">' + gmLcMEsc(isEn() ? (r.past_work.length - 5) + " more" : (r.past_work.length - 5) + " mais") + '</p>' : "";
  return '<div class="lc-group lc-pastwork"><p class="lc-gtitle lc-past-title">' + gmLcMEsc(gmT("Trabalhos anteriores com este cliente", "Past work with this customer")) + '</p>' + rows + more + '</div>';
}

function gmLcPastOpen(id) {
  var lead = gmDetailLead;
  var r = lead && gmLcRel[lead.id];
  var hit = null;
  ((r && r.past_work) || []).forEach(function(p) { if (p.id === id) { hit = p; } });
  if (!hit) { return; }
  if (hit.project_id) { gmOpenJobById(hit.project_id); } else { gmOpenLeadById(hit.id); }
}

// ═══ The list after a merge or an undo ═══════════════════════════════════════════════════
// The server leaves a merged copy out of every list, so reading the list again is what makes it disappear from every view.
function gmLcReloadLeads(selectId) {
  return gmApi("leads").then(function(d) {
    gmLeadsData = d;
    if (document.getElementById("gmCrmBody")) { gmRenderCrm(); }
    var hit = null;
    ((d && d.leads) || []).forEach(function(l) { if (l.id === selectId) { hit = l; } });
    if (hit) { gmDetailLead = hit; }
    return !!hit;
  });
}

function gmLcAfterChange(leadId, message) {
  var sig = gmLcSignalsFor(leadId);
  delete sig.loaded.events;
  gmLcRel[leadId] = { state: "loading", duplicates: [], past_work: [] };
  if (message) { gmToast(message); }
  gmRenderLeadSheet();
}

// ═══ Merge with another lead ═════════════════════════════════════════════════════════════
function gmLcMatchesLead(a, b) {
  var pa = [a.phone_key || gmLcPhoneDigits(a.telefone), a.spouse_phone_key || gmLcPhoneDigits(a.spouse_phone)].filter(function(x) { return x; });
  var pb = [b.phone_key || gmLcPhoneDigits(b.telefone), b.spouse_phone_key || gmLcPhoneDigits(b.spouse_phone)].filter(function(x) { return x; });
  for (var i = 0; i < pa.length; i++) { if (pb.indexOf(pa[i]) !== -1) { return "phone"; } }
  var ea = String(a.email_key || a.email || "").trim().toLowerCase(), eb = String(b.email_key || b.email || "").trim().toLowerCase();
  return ea && ea === eb ? "email" : "";
}

// The leads a person can pick: other live leads of this business, never a merged copy; a seller sees only their own.
function gmLcMergeCandidates(lead, leads, o) {
  o = o || {};
  var q = String(o.query || "").trim().toLowerCase();
  var qd = q.replace(/\D/g, "");
  var out = [];
  (leads || []).forEach(function(l) {
    if (!l || l.id === lead.id || l.merged_into_lead_id) { return; }
    if (l.estagio === "fechado" || l.estagio === "perdido") { return; }
    if (o.seller && String(l.vendedor || "").trim() !== o.seller && String(l.vendedor_secundario || "").trim() !== o.seller) { return; }
    if (q) {
      var hay = [l.cliente, l.spouse_name, l.email].join(" ").toLowerCase();
      var digits = String(l.telefone || "").replace(/\D/g, "") + " " + String(l.spouse_phone || "").replace(/\D/g, "");
      if (hay.indexOf(q) === -1 && !(qd.length >= 3 && digits.indexOf(qd) !== -1)) { return; }
    }
    out.push({ id: l.id, lead: l, match: gmLcMatchesLead(lead, l) });
  });
  out.sort(function(a, b) {
    if (!!a.match !== !!b.match) { return a.match ? -1 : 1; }
    var na = String(a.lead.cliente || "").toLowerCase(), nb = String(b.lead.cliente || "").toLowerCase();
    return na < nb ? -1 : na > nb ? 1 : 0;
  });
  return out.map(function(x) { return { id: x.id, lead: x.lead, match: x.match }; });
}

function gmLcMergeSeller() { return typeof gmIsSeller === "function" && gmIsSeller() && typeof gmSellerDisplayName === "function" ? gmSellerDisplayName() : ""; }

function gmLcMergeOpen(preQuery) {
  var lead = gmDetailLead;
  if (!lead) { return; }
  gmLcMergeSt = { leadId: lead.id, query: typeof preQuery === "string" ? preQuery : "", otherId: "", busy: false, err: "" };
  gmLcMergePickerRender();
}

function gmLcMergeListHtml(lead) {
  var st = gmLcMergeSt;
  var list = gmLcMergeCandidates(lead, (gmLeadsData && gmLeadsData.leads) || [], { query: st.query, seller: gmLcMergeSeller() });
  if (!list.length) {
    return '<p class="lc-quiet" role="status">' + gmLcMEsc(st.query ? gmT("Nenhum lead encontrado.", "No lead found.") : gmT("Nenhum outro lead ativo para unir.", "No other live lead to merge with.")) + '</p>';
  }
  var shown = list.slice(0, 40);
  var s = '<div class="lc-group">' + shown.map(function(x) {
    var l = x.lead;
    var bits = [gmStageLabel(l.estagio), gmLcHas(l.telefone) ? (typeof gmFmtPhone === "function" ? gmFmtPhone(l.telefone) : l.telefone) : "", gmLcSourcesList(l).map(function(z) { return gmStatusLabel(z); }).join(", ") || (typeof gmLeadSourceFallback === "function" ? gmLeadSourceFallback(l) : "")].filter(function(z) { return z; });
    var tag = x.match ? '<span class="lc-tag lc-tag-match">' + gmLcMEsc(x.match === "email" ? gmT("Mesmo email", "Same email") : gmT("Mesmo telefone", "Same phone")) + '</span>' : "";
    return '<button type="button" class="lc-past lc-pick" onclick="gmLcMergePick(\'' + gmLcJs(x.id) + '\')"><span class="lc-past-t"><b>' + gmLcMEsc(l.cliente) + '</b><span>' + gmLcMEsc(bits.join(", ")) + '</span></span>' + tag + '<span class="lc-past-c">' + gmLcIcon("chev") + '</span></button>';
  }).join("") + '</div>';
  if (list.length > shown.length) { s += '<p class="lc-quiet">' + gmLcMEsc(isEn() ? "Showing 40 of " + list.length + ". Type a name or number to narrow it." : "Mostrando 40 de " + list.length + ". Digite um nome ou número para filtrar.") + '</p>'; }
  return s;
}

function gmLcMergePickerRender() {
  var lead = gmDetailLead, st = gmLcMergeSt;
  if (!lead || !st) { return; }
  gmSheetOpen(gmLcMEsc(gmT("Unir com outro lead", "Merge with another lead")),
    '<div class="lc-merge"><p class="lc-next-sentence">' + gmLcMEsc(gmT("Escolha o outro lead. Este lead fica, e a outra cópia é escondida.", "Pick the other lead. This lead stays and the other copy is hidden.")) + '</p>' +
    '<div class="lc-field"><label for="lcMergeQ">' + gmLcMEsc(gmT("Buscar por nome, telefone ou email", "Search by name, phone or email")) + '</label>' +
      '<input data-help="lead-duplicates-and-past-work#manual#4" type="search" id="lcMergeQ" value="' + gmLcMEsc(st.query) + '" autocomplete="off" oninput="gmLcMergeSearch(this.value)"></div>' +
    '<div id="lcMergeList">' + gmLcMergeListHtml(lead) + '</div>' +
    '<button type="button" class="lc-btn lc-btn-two lc-btn-block lc-gap" onclick="gmRenderLeadSheet()">' + gmLcMEsc(gmT("Voltar", "Back")) + '</button></div>', "lc-merge");
}

function gmLcMergeSearch(v) {
  var lead = gmDetailLead;
  if (!lead || !gmLcMergeSt) { return; }
  gmLcMergeSt.query = String(v || "");
  gmLcSet("lcMergeList", gmLcMergeListHtml(lead));
}

// What the merge keeps, in plain words. The server does the same thing; this page only says it first.
function gmLcMergeKeepLines(lead, other) {
  var lines = [];
  lines.push(gmT("Este lead fica. A cópia de ", "This lead stays. The copy of ") + other.cliente + gmT(" é escondida, não apagada.", " is hidden, not deleted."));
  var src = gmLcSourcesList(lead).slice();
  gmLcSourcesList(other).forEach(function(s) { if (src.indexOf(s) === -1) { src.push(s); } });
  if (src.length) { lines.push(gmT("Origens: ", "Sources: ") + gmLcJoinList(src.map(function(s) { return gmStatusLabel(s); }))); }   // a lead with no source has nothing to say here
  var a = gmLcPhoneDigits(lead.telefone), b = gmLcPhoneDigits(other.telefone);
  if (a && b && a !== b) { lines.push(gmT("Os dois telefones ficam guardados: ", "Both phone numbers are kept: ") + lead.telefone + gmT(" e ", " and ") + other.telefone + "."); }
  else if (a || b) { lines.push(gmT("Mesmo telefone.", "Same phone number.")); }
  lines.push(gmT("Orçamentos, contratos, arquivos, notas e contatos passam para este lead.", "Estimates, contracts, files, notes and contacts move to this lead."));
  lines.push(gmT("Onde os dois têm um valor, vale o mais novo. O valor antigo fica no Histórico.", "Where both have a value, the newest one wins. The older value stays in History."));
  lines.push(gmT("Preços e vendedores deste lead nunca são trocados. Os que estão vazios são preenchidos com os do outro lead.", "Prices and salespeople on this lead are never replaced. Empty ones are filled from the other lead."));
  lines.push(gmT("Dá para desfazer logo depois, ou mais tarde neste lead.", "You can undo it right after, or later from this lead."));
  return lines;
}

function gmLcMergePick(otherId) {
  var lead = gmDetailLead;
  if (!lead) { return; }
  var other = null;
  ((gmLeadsData && gmLeadsData.leads) || []).forEach(function(l) { if (l.id === otherId) { other = l; } });
  if (!other) {
    // Opened from the banner: the other lead may not be in the list the page holds.
    var rel = gmLcRel[lead.id];
    ((rel && rel.duplicates) || []).forEach(function(d) { if (d.id === otherId) { other = { id: d.id, cliente: d.name, estagio: d.stage, origem: d.source, added_by: d.added_by, sources_json: JSON.stringify(d.sources || []) }; } });
  }
  if (!other) { gmToast(gmT("Este lead não está disponível para você.", "This lead is not available to you.")); return; }
  gmLcMergeSt = { leadId: lead.id, query: (gmLcMergeSt && gmLcMergeSt.query) || "", otherId: otherId, other: other, busy: false, err: "" };
  gmLcMergeConfirmRender();
}

function gmLcMergeConfirmRender() {
  var lead = gmDetailLead, st = gmLcMergeSt;
  if (!lead || !st || !st.other) { return; }
  var lines = gmLcMergeKeepLines(lead, st.other).map(function(x) { return '<li>' + gmLcMEsc(x) + '</li>'; }).join("");
  gmSheetOpen(gmLcMEsc(gmT("Unir estes leads?", "Merge these leads?")),
    '<div class="lc-merge"><div class="lc-card"><h3 class="lc-next-title">' + gmLcMEsc(lead.cliente + gmT(" e ", " and ") + st.other.cliente) + '</h3>' +
    '<p class="lc-next-sentence">' + gmLcMEsc(gmT("O que vai ficar:", "What will be kept:")) + '</p><ul class="lc-list">' + lines + '</ul></div>' +
    '<p class="lc-error" id="lcMergeErr" role="alert">' + gmLcMEsc(st.err) + '</p>' +
    '<button data-help="lead-duplicates-and-past-work#merge#4" type="button" class="lc-btn lc-btn-block" id="lcMergeGo"' + (st.busy ? ' disabled aria-busy="true"' : "") + ' onclick="gmLcMergeRun()">' + gmLcMEsc(st.busy ? gmT("Unindo…", "Merging…") : st.err ? gmT("Tentar de novo", "Try again") : gmT("Unir estes leads", "Merge these leads")) + '</button>' +
    '<button type="button" class="lc-btn lc-btn-two lc-btn-block lc-gap"' + (st.busy ? " disabled" : "") + ' onclick="gmLcMergeOpen()">' + gmLcMEsc(gmT("Voltar", "Back")) + '</button></div>', "lc-merge");
}

var GM_LC_MOVED_LABELS = {
  gm_estimates: ["Orçamentos", "Estimates"], gm_invoices: ["Faturas", "Invoices"], gm_contracts: ["Contratos", "Contracts"], gm_change_orders: ["Ordens de mudança", "Change orders"],
  gm_job_acks: ["Confirmações", "Acknowledgments"], gm_homeowner_responses: ["Respostas do cliente", "Customer responses"], gm_partners: ["Indicações", "Referral partner"],
  gm_booking_requests: ["Agendamentos", "Bookings"], gm_events: ["Eventos", "Events"], gm_jobs: ["Projeto", "Project"], gm_lead_contacts: ["Contatos", "Contacts"],
  gm_lead_events: ["Histórico", "History entries"], gm_lead_files: ["Arquivos", "Files"], gm_send_log: ["Envios", "Sends"], gm_job_value_history: ["Valores", "Value history"],
  gm_meta_events: ["Eventos do Meta", "Meta events"], gm_thumbtack_events: ["Eventos do Thumbtack", "Thumbtack events"], leads_grid_events: ["Planilha", "Spreadsheet edits"],
  gm_lead_other_log: ["Outros registros", "Other records"], gm_base_ouro: ["Reativação", "Win back"], gm_notes: ["Notas", "Notes"]
};
var GM_LC_FIELD_LABELS = {
  email: ["Email", "Email"], servico: ["Serviço", "Service"], servico_desc: ["O que o cliente quer", "What the client wants"], observacao: ["Notas do trabalho", "Job notes"],
  proxima_acao: ["Próxima ação", "Next action"], data_estimate: ["Data da visita", "Estimate date"], parceiro_id: ["Parceiro", "Partner"], status_financiamento: ["Financiamento", "Financing"],
  finance_status: ["Financiamento", "Finance status"], spouse_name: ["Nome do cônjuge", "Spouse name"], kids_names: ["Nomes dos filhos", "Kids' names"], decision_maker: ["Quem decide", "Decision maker"],
  addr_access: ["Acesso e portão", "Gate and access"], address: ["Endereço", "Address"], actual_referrer: ["Quem indicou", "Referrer"],
  is_couple: ["Casal", "Couple"], has_kids: ["Filhos", "Kids"], spouse_phone: ["Telefone do cônjuge", "Spouse phone"], default_contact: ["Quem recebe as ligações", "Who calls go to"],
  pref_method_primary: ["Forma preferida", "Preferred way"], pref_method_spouse: ["Forma preferida do cônjuge", "Spouse preferred way"], lang_primary: ["Idioma", "Language"], lang_spouse: ["Idioma do cônjuge", "Spouse language"]
};
function gmLcMLabel(map, key) { var m = map[key]; return m ? gmT(m[0], m[1]) : key; }
function gmLcFieldName(key) {
  if (GM_LC_FIELD_LABELS[key]) { return gmLcMLabel(GM_LC_FIELD_LABELS, key); }
  var defs = typeof gmLeadFieldDefs === "function" && typeof gmConfig !== "undefined" && gmConfig ? gmLeadFieldDefs() : [];
  for (var i = 0; i < defs.length; i++) { if (defs[i].key === key) { return gmT(defs[i].pt, defs[i].en).replace(/ \(\$\)$/, ""); } }
  return key;
}

function gmLcMergeResultHtml(r, otherName) {
  var moved = Object.keys(r.moved || {}).filter(function(k) { return Number(r.moved[k]) > 0; }).map(function(k) { return '<li>' + gmLcMEsc(gmLcMLabel(GM_LC_MOVED_LABELS, k) + ": " + r.moved[k]) + '</li>'; }).join("");
  var left = (r.left_behind || []).map(function(x) {
    return '<li>' + gmLcMEsc(gmLcMLabel(GM_LC_MOVED_LABELS, x.table) + gmT(": ficou na cópia escondida, porque este lead já tem um.", ": left on the hidden copy, because this lead already has one.")) + '</li>';
  }).join("");
  var conf = (r.conflicts || []).map(function(k) { return gmLcFieldName(k); });
  var s = '<div class="lc-merge"><div class="lc-card"><h3 class="lc-next-title">' + gmLcMEsc(gmT("Unido com ", "Merged with ") + otherName) + '</h3>' +
    '<p class="lc-next-sentence">' + gmLcMEsc(gmT("A outra cópia está escondida, não apagada. Dá para desfazer.", "The other copy is hidden, not deleted. You can undo it.")) + '</p>';
  if (moved) { s += '<p class="lc-label">' + gmLcMEsc(gmT("O que passou para este lead", "What moved to this lead")) + '</p><ul class="lc-list">' + moved + '</ul>'; }
  if (left) { s += '<p class="lc-label">' + gmLcMEsc(gmT("O que ficou para trás", "What was left behind")) + '</p><ul class="lc-list">' + left + '</ul>'; }
  if (conf.length) { s += '<p class="lc-label">' + gmLcMEsc(gmT("Valores antigos guardados no Histórico", "Older values kept in History")) + '</p><p class="lc-next-sentence">' + gmLcMEsc(gmLcJoinList(conf)) + '</p>'; }
  s += '</div>' +
    '<button data-help="lead-duplicates-and-past-work#merge#9" type="button" class="lc-btn lc-btn-two lc-btn-block" onclick="gmLcUndoRun(\'' + gmLcJs(r.survivor_id) + '\', \'' + gmLcJs(r.merged_id) + '\')">' + gmLcMEsc(gmT("Desfazer a união", "Undo merge")) + '</button>' +
    '<button data-help="lead-duplicates-and-past-work#merge#7" type="button" class="lc-btn lc-btn-block lc-gap" onclick="gmLcMergeDone()">' + gmLcMEsc(gmT("Pronto", "Done")) + '</button></div>';
  return s;
}

function gmLcMergeDone() {
  gmLcMergeSt = null;
  gmRenderLeadSheet();
}

function gmLcMergeRun() {
  var st = gmLcMergeSt, lead = gmDetailLead;
  if (!st || !lead || !st.otherId || st.busy) { return; }
  var leadId = lead.id, otherId = st.otherId, otherName = (st.other && st.other.cliente) || "";
  st.busy = true; st.err = "";
  gmLcMergeConfirmRender();
  gmApi("leads/" + encodeURIComponent(leadId) + "/merge", { method: "POST", body: { other_lead_id: otherId } }).then(function(r) {
    if (gmLcMergeSt === st) { gmLcMergeSt = null; }
    // The server has answered: now the list is read again so the hidden copy leaves every view, and the result is shown.
    return gmLcReloadLeads(leadId).catch(function(e) { console.error("merge reload: " + (e && e.message)); }).then(function() {
      var sig = gmLcSignalsFor(leadId);
      delete sig.loaded.events;
      gmLcRel[leadId] = { state: "loading", duplicates: [], past_work: [] };
      gmSheetOpen(gmLcMEsc(gmT("Unido", "Merged")), gmLcMergeResultHtml(r, otherName), "lc-merge");
    });
  }).catch(function(e) {
    st.busy = false;
    st.err = (e && e.message) || gmT("Não foi possível unir os leads.", "Could not merge the leads.");
    console.error("merge: " + st.err);
    if (gmLcMergeSt === st) { gmLcMergeConfirmRender(); }
  });
}

// ═══ Undo ═════════════════════════════════════════════════════════════════════════════════
function gmLcUndoRun(survivorId, otherId) {
  if (gmLcUndoBusy[survivorId]) { return; }
  gmLcUndoBusy[survivorId] = true;
  gmLcRelDraw(survivorId);
  gmApi("leads/" + encodeURIComponent(survivorId) + "/unmerge", { method: "POST", body: otherId ? { other_lead_id: otherId } : {} }).then(function() {
    delete gmLcUndoBusy[survivorId];
    return gmLcReloadLeads(survivorId).catch(function(e) { console.error("unmerge reload: " + (e && e.message)); }).then(function() {
      gmLcAfterChange(survivorId, gmT("União desfeita. Os dois leads voltaram.", "Merge undone. Both leads are back."));
    });
  }).catch(function(e) {
    delete gmLcUndoBusy[survivorId];
    console.error("unmerge: " + (e && e.message));
    gmToast((e && e.message) || gmT("Não foi possível desfazer a união.", "Could not undo the merge."));
    gmLcRelDraw(survivorId);
  });
}

// ═══ New job, same customer / Not the same lead ═══════════════════════════════════════════════
function gmLcRelDrop(leadId, otherId) {
  var r = gmLcRel[leadId];
  if (r) { r.duplicates = r.duplicates.filter(function(d) { return d.id !== otherId; }); }
}

function gmLcSameCustomer(otherId) {
  var lead = gmDetailLead;
  if (!lead || gmLcBusyOn["dup:" + otherId]) { return; }
  var leadId = lead.id;
  gmLcBusyOn["dup:" + otherId] = true;
  gmLcRelDraw(leadId);
  gmApi("leads/" + encodeURIComponent(leadId) + "/same-customer", { method: "POST", body: { other_lead_id: otherId } }).then(function(r) {
    delete gmLcBusyOn["dup:" + otherId];
    var copied = (r && r.copied) || [];
    var row = r && r.lead;
    if (row) { copied.forEach(function(k) { if (row[k] !== undefined && gmDetailLead && gmDetailLead.id === leadId) { gmDetailLead[k] = row[k]; } }); }
    gmLcRelDrop(leadId, otherId);
    var names = [];
    copied.forEach(function(k) { var n = gmLcFieldName(k); if (names.indexOf(n) === -1) { names.push(n); } });
    gmToast(names.length ? gmT("Salvo. Copiado do trabalho anterior: ", "Saved. Copied from the earlier job: ") + names.join(", ") + "." : gmT("Salvo. Marcado como o mesmo cliente.", "Saved. Marked as the same customer."));
    gmRenderLeadSheet();
  }).catch(function(e) {
    delete gmLcBusyOn["dup:" + otherId];
    console.error("same customer: " + (e && e.message));
    gmToast((e && e.message) || gmT("Não foi possível salvar.", "Could not save."));
    gmLcRelDraw(leadId);
  });
}

function gmLcNotDuplicate(otherId) {
  var lead = gmDetailLead;
  if (!lead || gmLcBusyOn["dup:" + otherId]) { return; }
  var leadId = lead.id;
  gmLcBusyOn["dup:" + otherId] = true;
  gmLcRelDraw(leadId);
  gmApi("leads/" + encodeURIComponent(leadId) + "/not-duplicate", { method: "POST", body: { other_lead_id: otherId } }).then(function() {
    delete gmLcBusyOn["dup:" + otherId];
    gmLcRelDrop(leadId, otherId);
    gmLcRelDraw(leadId);
  }).catch(function(e) {
    delete gmLcBusyOn["dup:" + otherId];
    console.error("not duplicate: " + (e && e.message));
    gmToast((e && e.message) || gmT("Não foi possível salvar.", "Could not save."));
    gmLcRelDraw(leadId);
  });
}
