// The Files screen of the client portal (client files, 2026-12-16): job slots,
// folders, one upload question, skippable expiry, search, and the Advanced
// switches on the add person page. PRESENTATION ONLY: the Worker checks every
// one of these rules on every file (cfRoute, cfVisible).
var cfState = { on: false, data: null, screen: "home", jobId: null, leadId: null, slot: null, typeKey: null, browse: "project", q: "", results: null, indexed: {}, pick: null };

function cfBase() { return "/api/clients/" + clientId + "/cf"; }
function cfApi(path, opts) {
  return apiFetch(cfBase() + path, opts).then(function (res) {
    return res.json().then(function (d) {
      if (!res.ok) { var e = new Error((isEn() ? d.error_en : d.error_pt) || d.error || ("HTTP " + res.status)); e.status = res.status; throw e; }
      return d;
    });
  });
}
function cfAttr(v) { return JSON.stringify(v === undefined ? null : v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;"); }
function cfCall(fn) { var a = Array.prototype.slice.call(arguments, 1); return fn + "(" + a.map(cfAttr).join(",") + ")"; }

// The tab appears only when the server has the feature.
function cfEnable() {
  if (cfState.on) { return; }
  cfState.on = true;
  var tab = { tab: "gmfiles", icon: "file", labelPt: "Arquivos", labelEn: "Files" };
  var at = 0;
  PORTAL_TABS.forEach(function (t, i) { if (t.tab === "gmjobs") { at = i + 1; } });
  PORTAL_TABS.splice(at, 0, tab);
  PORTAL_GROUPS.forEach(function (g) {
    if (g.key === "grp-negocio") { g.tabs.splice(g.tabs.indexOf("gmjobs") + 1, 0, "gmfiles"); }
  });
  [SELLER_TABS, STAFF_FINANCE_TABS, STAFF_TABS].forEach(function (l) { if (l.indexOf("gmfiles") === -1) { l.push("gmfiles"); } });
  window.PORTAL_CLIENT_FILES = true;
  // Anything shared into the app while it was closed, once the portal is drawn.
  setTimeout(cfShareInbox, 2500);
}

// ── Loading ──────────────────────────────────────────────────────────────
function cfRoot() { return document.getElementById("cfRoot"); }
function cfLoad() {
  if (!cfRoot()) { return Promise.resolve(); }
  if (!cfState.data) { cfRoot().innerHTML = '<div class="content-card"><p class="muted">' + gmT("Carregando…", "Loading…") + '</p></div>'; }
  return cfApi("").then(function (d) {
    cfState.data = d;
    cfRender();
    cfIndexOld();
  }).catch(function (e) {
    cfRoot().innerHTML = '<div class="content-card"><p class="muted">' + escHtml(e.message) + '</p></div>';
  });
}
// Older typed PDFs have no search words yet: read a few each visit.
function cfIndexOld() {
  var todo = (cfState.data.items || []).filter(function (i) { return i.needs_text && !cfState.indexed[i.id]; }).slice(0, 4);
  todo.reduce(function (p, it) {
    cfState.indexed[it.id] = true;
    return p.then(function () {
      return apiFetch(it.url).then(function (r) { return r.ok ? r.arrayBuffer() : null; })
        .then(function (b) { return b ? apexPdfText(b) : null; })
        .then(function (t) { if (t !== null) { return cfApi("/meta", { method: "PUT", body: { source: it.source, id: it.id, text: t } }); } })
        .catch(function () {});
    });
  }, Promise.resolve());
}

// ── Reading the data ─────────────────────────────────────────────────────
function cfItems() { return (cfState.data && cfState.data.items) || []; }
function cfJob(id) { return ((cfState.data && cfState.data.jobs) || []).filter(function (j) { return j.id === id; })[0] || null; }
function cfLead(id) { return ((cfState.data && cfState.data.leads) || []).filter(function (l) { return l.id === id; })[0] || null; }
function cfJobItems(job) {
  return cfItems().filter(function (i) { return i.job_id === job.id || (!i.job_id && job.lead_id && i.lead_id === job.lead_id); });
}
function cfScopeItems() {
  if (cfState.jobId) { var j = cfJob(cfState.jobId); return j ? cfJobItems(j) : []; }
  if (cfState.leadId) { return cfItems().filter(function (i) { return i.lead_id === cfState.leadId; }); }
  return cfItems().filter(function (i) { return !i.job_id && !i.lead_id; });
}
function cfTypeLabel(key) {
  if (!key) { return gmT("Sem tipo", "Not sorted yet"); }
  var t = (cfState.data.types || []).filter(function (x) { return x.key === key; })[0] ||
    (cfState.data.slots || []).filter(function (x) { return x.type_key === key; })[0];
  return t ? (isEn() ? t.en : t.pt) : key;
}
function cfTypeExpires(key) {
  var t = (cfState.data.types || []).filter(function (x) { return x.key === key; })[0];
  return t ? t.expires : "ask";
}
function cfFolderPath(f) {
  var by = {}; (cfState.data.folders || []).forEach(function (x) { by[x.id] = x; });
  var names = [], seen = 0;
  while (f && seen++ < 8) { names.unshift(f.name); f = f.parent_id ? by[f.parent_id] : null; }
  return names.join(" / ");
}
function cfFoldersFor(jobId) {
  return (cfState.data.folders || []).filter(function (f) { return !f.job_id || f.job_id === jobId; })
    .sort(function (a, b) { return cfFolderPath(a).localeCompare(cfFolderPath(b), isEn() ? "en" : "pt"); });
}
// "expired", "soon" (30 days) or "".
function cfExpiry(item) {
  if (!item.expires_on) { return ""; }
  var today = localDateStr(), d = new Date(); d.setDate(d.getDate() + 30);
  if (item.expires_on < today) { return "expired"; }
  return item.expires_on <= localDateStr(d) ? "soon" : "";
}
function cfItemSub(i) {
  var bits = [];
  if (i.auto) { bits.push(gmT("Assinado no Apex", "Signed in Apex")); }
  else { bits.push(cfTypeLabel(i.type_key)); }
  var e = cfExpiry(i);
  if (i.expires_on) { bits.push((e === "expired" ? gmT("venceu ", "expired ") : gmT("vence ", "expires ")) + formatDate(i.expires_on)); }
  var j = i.job_id ? cfJob(i.job_id) : null, l = i.lead_id ? cfLead(i.lead_id) : null;
  if (!cfState.jobId && !cfState.leadId) {
    if (j) { bits.push(j.customer + (j.name && j.name !== j.customer ? " · " + j.name : "")); }
    else if (l) { bits.push(l.customer); }
  }
  if (i.private) { bits.push(gmT("Privado", "Private")); }
  return bits.join(" · ");
}

// ── Pieces ───────────────────────────────────────────────────────────────
function cfRow(title, sub, onclick, side) {
  return '<button type="button" class="gm-row" onclick="' + onclick + '"><span class="gm-lead-main">' +
    '<span class="u-ws-normal gm-lead-name">' + escHtml(title) + '</span>' +
    (sub ? '<div class="u-ws-normal gm-lead-sub">' + escHtml(sub) + '</div>' : "") + '</span>' +
    '<span class="gm-lead-side">' + (side || '<span class="cf-chev" aria-hidden="true">&rsaquo;</span>') + '</span></button>';
}
function cfSection(title, rows, empty) {
  return '<div class="gm-stage-section">' + (title ? '<div class="gm-stage-head"><span class="gm-stage-name">' + escHtml(title) + '</span></div>' : "") +
    (rows.length ? rows.join("") : '<div class="gm-stage-empty muted">' + escHtml(empty || "") + '</div>') + '</div>';
}
function cfFileRow(i) {
  var e = cfExpiry(i);
  return cfRow(i.title || gmT("Arquivo", "File"), cfItemSub(i), cfCall("cfOpenItem", i.source, i.id),
    e ? '<span class="gm-pill ' + (e === "expired" ? "gm-red" : "gm-gold") + '">' + (e === "expired" ? gmT("vencido", "expired") : gmT("vence logo", "expires soon")) + '</span>' : "");
}
function cfBackHtml() {
  return '<button type="button" class="gm-btn-secondary cf-back" onclick="cfBack()">&lsaquo; ' + gmT("Voltar", "Back") + '</button>';
}
function cfUploadButton(label) {
  return '<button type="button" class="gm-btn-primary cf-wide" onclick="cfUploadStart()">' + escHtml(label || gmT("Enviar um arquivo", "Upload a file")) + '</button>';
}

// ── The screens ──────────────────────────────────────────────────────────
function cfRender() {
  var root = cfRoot();
  if (!root || !cfState.data) { return; }
  if (cfState.jobId && !cfJob(cfState.jobId)) { cfState.jobId = null; cfState.screen = "home"; }
  var html = '<input type="search" class="gm-lead-search-input cf-wide" id="cfSearch" autocomplete="off" placeholder="' +
    escHtml(gmT("Buscar em todos os arquivos", "Search all files")) + '" value="' + escHtml(cfState.q) + '" oninput="cfSearchInput(this.value)">' +
    '<div id="cfBody">' + cfBodyHtml() + '</div>';
  root.innerHTML = html;
}
function cfRedraw() { var b = document.getElementById("cfBody"); if (b) { b.innerHTML = cfBodyHtml(); } else { cfRender(); } }
function cfBodyHtml() {
  if (cfState.q) { return cfSearchHtml(); }
  if (cfState.screen === "job") { return cfJobHtml(); }
  if (cfState.screen === "lead") { return cfLeadHtml(); }
  if (cfState.screen === "slot") { return cfSlotHtml(); }
  if (cfState.screen === "folders") { return cfFoldersHtml(); }
  if (cfState.screen === "type") { return cfTypeHtml(); }
  return cfHomeHtml();
}
function cfFilled(job, slot) {
  return cfJobItems(job).filter(function (i) { return i.type_key === slot.type_key; });
}
function cfHomeHtml() {
  var d = cfState.data;
  var html = '<div class="gm-subnav cf-switcher">' +
    '<button type="button" class="gm-stage-chip' + (cfState.browse === "project" ? " gm-chip-active" : "") + '" onclick="cfBrowse(\'project\')">' + gmT("Por projeto", "By project") + '</button>' +
    '<button type="button" class="gm-stage-chip' + (cfState.browse === "type" ? " gm-chip-active" : "") + '" onclick="cfBrowse(\'type\')">' + gmT("Por tipo", "By type") + '</button></div>';
  if (cfState.browse === "type") {
    var counts = {};
    cfItems().forEach(function (i) { var k = i.type_key || ""; counts[k] = (counts[k] || 0) + 1; });
    var keys = Object.keys(counts).sort(function (a, b) { return cfTypeLabel(a).localeCompare(cfTypeLabel(b)); });
    html += cfSection("", keys.map(function (k) { return cfRow(cfTypeLabel(k), cfCount(counts[k]), cfCall("cfGoType", k)); }), gmT("Nenhum arquivo ainda.", "No files yet."));
  } else {
    var jobs = (d.jobs || []).slice().sort(function (a, b) { return a.customer.localeCompare(b.customer); });
    html += cfSection(gmT("Projetos", "Projects"), jobs.map(function (j) {
      var full = d.slots.filter(function (s) { return cfFilled(j, s).length; }).length;
      var sub = [j.name && j.name !== j.customer ? j.name : "", gmT(full + " de " + d.slots.length + " preenchidos", full + " of " + d.slots.length + " filled")].filter(Boolean).join(" · ");
      return cfRow(j.customer || j.name, sub, cfCall("cfGoJob", j.id));
    }), gmT("Nenhum projeto ainda.", "No projects yet."));
    var leads = (d.leads || []).filter(function (l) { return cfItems().some(function (i) { return i.lead_id === l.id; }); });
    if (leads.length) {
      html += cfSection(gmT("Clientes sem projeto", "Customers without a project"), leads.map(function (l) {
        return cfRow(l.customer, cfCount(cfItems().filter(function (i) { return i.lead_id === l.id; }).length), cfCall("cfGoLead", l.id));
      }));
    }
    var other = cfItems().filter(function (i) { return !i.job_id && !i.lead_id; });
    html += cfSection("", [cfRow(gmT("Pastas e arquivos da empresa", "Business files and folders"), cfCount(other.length), cfCall("cfGoFolders", null))]);
  }
  return html + cfUploadButton();
}
function cfCount(n) { return n === 1 ? gmT("1 arquivo", "1 file") : gmT(n + " arquivos", n + " files"); }
// The job screen of the approved drawing: who, how full, each slot, other files.
function cfJobHtml() {
  var d = cfState.data, job = cfJob(cfState.jobId);
  if (!job) { return cfHomeHtml(); }
  var full = 0, soon = 0;
  var rows = d.slots.map(function (s) {
    var files = cfFilled(job, s);
    var warn = files.map(cfExpiry).filter(Boolean);
    if (files.length) { full++; }
    if (warn.length) { soon++; }
    var photos = files.length && files.every(function (f) { return /^image\//.test(f.content_type || ""); });
    var sub, state = "empty";
    if (files.length) {
      state = warn.length ? "warn" : "ok";
      var first = files.filter(cfExpiry)[0] || files[0];
      if (warn.length) { sub = (cfExpiry(first) === "expired" ? gmT("Venceu · ", "Expired · ") : gmT("Vence logo · ", "Expires soon · ")) + formatDate(first.expires_on); }
      else if (files.length === 1 && first.auto) { sub = gmT("Assinado", "Signed"); }
      else if (photos) { sub = files.length === 1 ? gmT("1 foto", "1 photo") : gmT(files.length + " fotos", files.length + " photos"); }
      else if (files.length === 1) { sub = gmT("Enviado", "Uploaded") + (first.expires_on ? gmT(" · vence ", " · expires ") + formatDate(first.expires_on) : ""); }
      else { sub = cfCount(files.length); }
    } else { sub = gmT("Vazio", "Empty"); }
    var label = isEn() ? s.en : s.pt;
    var icon = state === "ok" ? "&#10003;" : state === "warn" ? "!" : "+";
    var inner = '<span class="cf-ic cf-ic-' + state + '" aria-hidden="true">' + icon + '</span><span class="cf-slot-text"><span class="cf-slot-name">' + escHtml(label) + '</span><span class="cf-slot-sub">' + escHtml(sub) + '</span></span>';
    if (files.length) {
      return '<button type="button" class="cf-slot cf-slot-' + state + '" onclick="' + cfCall("cfGoSlot", s.id) + '">' + inner + '<span class="cf-chev" aria-hidden="true">&rsaquo;</span></button>';
    }
    return '<div class="cf-slot cf-slot-empty"><button type="button" class="cf-slot-open" onclick="' + cfCall("cfGoSlot", s.id) + '">' + inner + '</button>' +
      '<button type="button" class="cf-slot-btn" onclick="' + cfCall("cfUploadStart", { type_key: s.type_key, job_id: job.id }) + '">' + gmT("Enviar", "Upload") + '</button></div>';
  });
  var missing = d.slots.length - full;
  var line = gmT(full + " de " + d.slots.length + " preenchidos. ", full + " of " + d.slots.length + " filled. ") +
    (missing === 0 ? gmT("Nada faltando.", "Nothing missing.") : gmT(missing + " faltando.", missing + " missing.")) +
    (soon ? (soon === 1 ? gmT(" 1 vence logo ou venceu.", " 1 expired or expiring soon.") : gmT(" " + soon + " vencem logo ou venceram.", " " + soon + " expired or expiring soon.")) : "");
  var pct = d.slots.length ? Math.round(full / d.slots.length * 100) : 0;
  var others = cfJobItems(job).filter(function (i) { return !d.slots.some(function (s) { return s.type_key === i.type_key; }); }).length;
  return cfBackHtml() +
    '<div class="cf-hero"><span class="cf-hero-small">' + escHtml([job.customer, job.name !== job.customer ? job.name : ""].filter(Boolean).join(" · ")) + '</span>' +
    '<span class="cf-hero-big">' + escHtml(job.address || job.customer || job.name) + '</span></div>' +
    '<div class="cf-bar"><span style="width:' + pct + '%"></span></div><p class="cf-line">' + escHtml(line) + '</p>' +
    '<div class="content-card cf-slots">' + rows.join("") +
    (d.can.slots ? '<button type="button" class="cf-add" onclick="cfSlotAdd()">' + gmT("+ Adicionar um item", "+ Add a slot") + '</button>' : "") + '</div>' +
    cfSection("", [cfRow(gmT("Outros arquivos e pastas", "Other files and folders"), others ? cfCount(others) : "", cfCall("cfGoFolders", job.id))]) +
    cfUploadButton();
}
function cfLeadHtml() {
  var l = cfLead(cfState.leadId);
  var files = cfItems().filter(function (i) { return i.lead_id === cfState.leadId; });
  return cfBackHtml() + '<div class="cf-hero"><span class="cf-hero-small">' + gmT("Cliente", "Customer") + '</span><span class="cf-hero-big">' + escHtml(l ? l.customer : "") + '</span></div>' +
    cfSection("", files.map(cfFileRow), gmT("Nenhum arquivo ainda.", "No files yet.")) + cfUploadButton();
}
function cfSlotHtml() {
  // A default slot gets a saved id the first time it is edited ("d:permit" -> "<business>:d:permit").
  var job = cfJob(cfState.jobId), s = cfState.data.slots.filter(function (x) { return x.id === cfState.slot || x.id === clientId + ":" + cfState.slot; })[0];
  if (!job || !s) { cfState.screen = job ? "job" : "home"; return cfBodyHtml(); }
  var files = cfFilled(job, s);
  return cfBackHtml() + '<div class="cf-hero"><span class="cf-hero-small">' + escHtml(job.customer || job.name) + '</span><span class="cf-hero-big">' + escHtml(isEn() ? s.en : s.pt) + '</span></div>' +
    cfSection("", files.map(cfFileRow), gmT("Vazio.", "Empty.")) +
    '<button type="button" class="gm-btn-primary cf-wide" onclick="' + cfCall("cfUploadStart", { type_key: s.type_key, job_id: job.id }) + '">' + gmT("Enviar", "Upload") + '</button>' +
    (cfState.data.can.slots ? '<div class="cf-pair"><button type="button" class="gm-btn-secondary" onclick="' + cfCall("cfSlotRename", s.id) + '">' + gmT("Renomear item", "Rename slot") + '</button>' +
      '<button type="button" class="gm-btn-secondary" onclick="' + cfCall("cfSlotRemove", s.id) + '">' + gmT("Remover item", "Remove slot") + '</button></div>' : "");
}
function cfTypeHtml() {
  var files = cfItems().filter(function (i) { return (i.type_key || "") === cfState.typeKey; });
  return cfBackHtml() + '<div class="cf-hero"><span class="cf-hero-small">' + gmT("Tipo", "Type") + '</span><span class="cf-hero-big">' + escHtml(cfTypeLabel(cfState.typeKey)) + '</span></div>' +
    cfSection("", files.map(cfFileRow), gmT("Nenhum arquivo.", "No files.")) + cfUploadButton();
}
function cfFoldersHtml() {
  var d = cfState.data, jobId = cfState.jobId;
  var files = cfScopeItems();
  if (jobId) { files = files.filter(function (i) { return !d.slots.some(function (s) { return s.type_key === i.type_key; }) || i.folder_id; }); }
  var folders = cfFoldersFor(jobId);
  var job = jobId ? cfJob(jobId) : null;
  var html = cfBackHtml() + '<div class="cf-hero"><span class="cf-hero-small">' + gmT("Outros arquivos e pastas", "Other files and folders") + '</span><span class="cf-hero-big">' +
    escHtml(job ? (job.customer || job.name) : gmT("Empresa", "Business")) + '</span></div>';
  folders.forEach(function (f) {
    var inside = files.filter(function (i) { return i.folder_id === f.id; });
    html += cfSection(cfFolderPath(f) + (f.private ? " · " + gmT("Privada", "Private") : ""), inside.map(cfFileRow), gmT("Pasta vazia.", "Empty folder."));
    if (d.can.folders) {
      html += '<div class="cf-folder-tools"><button type="button" class="cf-link" onclick="' + cfCall("cfFolderRename", f.id) + '">' + gmT("Renomear", "Rename") + '</button>' +
        (d.can.private ? '<button type="button" class="cf-link" onclick="' + cfCall("cfFolderPrivate", f.id, !f.private) + '">' + (f.private ? gmT("Deixar de ser privada", "Make not private") : gmT("Tornar privada", "Make private")) + '</button>' : "") +
        (d.can.templates ? '<button type="button" class="cf-link" onclick="' + cfCall("cfFolderRemove", f.id) + '">' + gmT("Excluir pasta", "Delete folder") + '</button>' : "") + '</div>';
    }
  });
  var loose = files.filter(function (i) { return !i.folder_id || !folders.some(function (f) { return f.id === i.folder_id; }); });
  html += cfSection(folders.length ? gmT("Fora de pastas", "Not in a folder") : "", loose.map(cfFileRow), gmT("Nenhum arquivo.", "No files."));
  if (d.can.folders) {
    html += '<div class="cf-pair"><button type="button" class="gm-btn-secondary" onclick="cfFolderAdd()">' + gmT("+ Nova pasta", "+ New folder") + '</button>' +
      (d.can.templates ? '<button type="button" class="gm-btn-secondary" onclick="cfTemplateOpen()">' + gmT("Usar um modelo", "Use a template") + '</button>' : "") + '</div>';
  }
  return html + cfUploadButton();
}
function cfSearchHtml() {
  if (cfState.results === null) { return '<p class="muted">' + gmT("Buscando…", "Searching…") + '</p>'; }
  return cfSection("", cfState.results.map(cfFileRow), gmT("Nada encontrado.", "Nothing found."));
}
function cfSearchInput(v) {
  cfState.q = v;
  cfState.results = null;
  clearTimeout(cfState.timer);
  cfRedraw();
  if (!v.trim()) { cfState.q = ""; cfRedraw(); return; }
  cfState.timer = setTimeout(function () {
    var asked = cfState.q;
    cfApi("?q=" + encodeURIComponent(asked)).then(function (d) {
      if (cfState.q !== asked) { return; }
      cfState.results = d.items; cfRedraw();
    }).catch(function (e) { gmToast(e.message); });
  }, 300);
}

// ── Moving around ────────────────────────────────────────────────────────
function cfGo(screen, set) {
  cfState.screen = screen; cfState.q = "";
  Object.keys(set || {}).forEach(function (k) { cfState[k] = set[k]; });
  cfRender();
  window.scrollTo(0, 0);
}
function cfGoJob(id) { cfGo("job", { jobId: id, leadId: null }); }
function cfGoLead(id) { cfGo("lead", { leadId: id, jobId: null }); }
function cfGoSlot(id) { cfGo("slot", { slot: id }); }
function cfGoType(k) { cfGo("type", { typeKey: k, jobId: null, leadId: null }); }
function cfGoFolders(jobId) { cfGo("folders", { jobId: jobId || null, leadId: null }); }
function cfBrowse(b) { cfState.browse = b; cfRedraw(); }
function cfBack() {
  if (cfState.screen === "slot" || (cfState.screen === "folders" && cfState.jobId)) { cfGo("job"); return; }
  cfGo("home", { jobId: null, leadId: null });
}
// From a project or lead sheet.
function cfOpenFor(jobId, leadId) {
  if (typeof gmSheetCloseNow === "function") { gmSheetClose(); }
  cfState.jobId = jobId || null; cfState.leadId = leadId || null; cfState.screen = jobId ? "job" : "lead"; cfState.q = "";
  cfState.data = null;
  switchTab("gmfiles");
}

// ── Small dialogs over whatever is open ──────────────────────────────────
function cfOverClose() { var o = document.getElementById("cfOver"); if (o) { o.parentNode.removeChild(o); } }
function cfOver(title, body) {
  cfOverClose();
  var o = document.createElement("div");
  o.id = "cfOver";
  o.className = "gm-sheet-overlay cf-over";
  o.setAttribute("role", "dialog");
  o.setAttribute("aria-modal", "true");
  o.innerHTML = '<div class="gm-sheet"><div class="gm-sheet-grabber"></div><div class="gm-sheet-head"><div class="gm-sheet-title">' + escHtml(title) + '</div>' +
    '<button type="button" class="gm-sheet-close" aria-label="' + gmT("Fechar", "Close") + '" onclick="cfOverClose()">&#10005;</button></div>' +
    '<div class="gm-sheet-body">' + body + '</div></div>';
  o.addEventListener("click", function (ev) { if (ev.target === o) { cfOverClose(); } });
  document.body.appendChild(o);
  return o;
}
function cfField(label, control, id) {
  return '<label class="gm-field-label"' + (id ? ' for="' + id + '"' : "") + '>' + escHtml(label) + '</label><div class="gm-editor-input">' + control + '</div>';
}
function cfOptions(list, chosen) {
  return list.map(function (o) { return '<option value="' + escHtml(o[0]) + '"' + (o[0] === chosen ? " selected" : "") + '>' + escHtml(o[1]) + '</option>'; }).join("");
}
function cfTypeOptions(chosen) {
  var d = cfState.data, seen = {}, list = [];
  d.slots.concat(d.types).forEach(function (t) {
    var key = t.type_key || t.key;
    if (key === "other" || seen[key]) { return; }
    seen[key] = true;
    list.push([key, cfTypeLabel(key)]);
  });
  list.sort(function (a, b) { return a[1].localeCompare(b[1], isEn() ? "en" : "pt"); });
  list.unshift(["", gmT("Escolha", "Choose")]);
  list.push(["other", gmT("Outra coisa", "Something else")]);
  return cfOptions(list, chosen || "");
}
function cfFolderOptions(jobId, chosen, withNew) {
  var list = [["", gmT("Fora de pastas", "Not in a folder")]].concat(cfFoldersFor(jobId).map(function (f) { return [f.id, cfFolderPath(f)]; }));
  if (withNew) { list.push(["__new", gmT("Outra coisa (nova pasta)", "Something else (new folder)")]); }
  return cfOptions(list, chosen || "");
}
function cfPlaceOptions(chosen) {
  var d = cfState.data;
  var list = [["", gmT("Escolha", "Choose")]];
  d.jobs.slice().sort(function (a, b) { return a.customer.localeCompare(b.customer); }).forEach(function (j) {
    list.push(["job:" + j.id, j.customer + (j.name && j.name !== j.customer ? " · " + j.name : "")]);
  });
  d.leads.slice().sort(function (a, b) { return a.customer.localeCompare(b.customer); }).forEach(function (l) {
    list.push(["lead:" + l.id, l.customer + " · " + gmT("sem projeto", "no project")]);
  });
  if (!window.PORTAL_IS_SELLER) { list.push(["biz", gmT("A empresa (sem cliente)", "The business (no customer)")]); }
  return cfOptions(list, chosen);
}

// ── Upload: pick the file, then what type it is and where it goes ────────
// prefill: { type_key, job_id, lead_id, file, done } — what is known already.
function cfUploadStart(prefill) {
  var p = Object.assign({}, prefill || {});
  if (!prefill) {
    if (cfState.jobId) { p.job_id = cfState.jobId; }
    else if (cfState.leadId) { p.lead_id = cfState.leadId; }
    else if (cfState.screen === "folders") { p.business = true; }
    if (cfState.screen === "type" && cfState.typeKey) { p.type_key = cfState.typeKey; }
  }
  if (p.file) { cfUploadSheet(p); return; }
  var input = document.getElementById("cfPick");
  if (!input) {
    input = document.createElement("input");
    input.type = "file"; input.id = "cfPick"; input.accept = "image/*,application/pdf"; input.hidden = true;
    document.body.appendChild(input);
  }
  input.value = "";
  input.onchange = function () {
    if (!input.files || !input.files[0]) { return; }
    p.file = input.files[0];
    cfUploadSheet(p);
  };
  input.click();
}
function cfUploadSheet(p) {
  if (p.file.size > 15 * 1024 * 1024) { gmToast(gmT("Arquivo muito grande. Máximo 15 MB.", "File too large. Maximum 15 MB.")); return; }
  var ready = cfState.data ? Promise.resolve() : cfApi("").then(function (d) { cfState.data = d; });
  ready.then(function () {
    cfState.pick = { p: p, skipped: false, busy: false };
    var place = p.job_id ? "job:" + p.job_id : p.lead_id ? "lead:" + p.lead_id : p.business ? "biz" : "";
    // A customer who has a project but was named by lead: keep the lead.
    if (p.lead_id && !cfLead(p.lead_id)) { cfState.pick.hiddenLead = p.lead_id; }
    var body = '<p class="u-ws-normal muted">' + escHtml(p.file.name || gmT("Foto", "Photo")) + '</p>' +
      cfField(gmT("Que tipo é?", "What type is it?"), '<select id="cfType" onchange="cfUploadRefresh()">' + cfTypeOptions(p.type_key) + '</select>', "cfType") +
      cfField(gmT("Onde vai?", "Where does it go?"), (cfState.pick.hiddenLead
        ? '<select id="cfPlace" onchange="cfPlaceChanged()"><option value="lead:' + escHtml(p.lead_id) + '" selected>' + escHtml(gmT("Este cliente", "This customer")) + '</option></select>'
        : '<select id="cfPlace" onchange="cfPlaceChanged()">' + cfPlaceOptions(place) + '</select>'), "cfPlace") +
      cfField(gmT("Pasta", "Folder"), '<select id="cfFolder" onchange="cfUploadRefresh()">' + cfFolderOptions(p.job_id || null, p.folder_id, cfState.data.can.folders) + '</select>', "cfFolder") +
      '<div id="cfNewWrap" hidden>' + cfField(gmT("Nome da nova pasta", "Name of the new folder"), '<input type="text" id="cfNewFolder" maxlength="80">', "cfNewFolder") + '</div>' +
      '<div id="cfExpiry"></div>' +
      (cfState.data.can.private ? '<label class="cf-switch"><input type="checkbox" id="cfPrivate"><span>' + gmT("Privado", "Private") + '</span></label>' : "") +
      '<div class="err-msg" id="cfErr"></div>' +
      '<button' + (p.lead_id ? ' data-help="lead-notes-files-history#lead#9"' : "") + ' type="button" class="gm-btn-primary cf-wide" id="cfSend" onclick="cfUploadSend()">' + gmT("Enviar", "Upload") + '</button>';
    cfOver(gmT("Enviar arquivo", "Upload a file"), body);
    cfUploadRefresh();
  }).catch(function (e) { gmToast(e.message); });
}
function cfPlaceChanged() {
  var v = document.getElementById("cfPlace").value;
  var sel = document.getElementById("cfFolder");
  sel.innerHTML = cfFolderOptions(v.indexOf("job:") === 0 ? v.slice(4) : null, sel.value === "__new" ? "" : sel.value, cfState.data.can.folders);
  cfUploadRefresh();
}
// The expiry question shows only for types that expire, and Skip is one tap.
function cfUploadRefresh() {
  var type = document.getElementById("cfType").value;
  document.getElementById("cfNewWrap").hidden = document.getElementById("cfFolder").value !== "__new";
  var box = document.getElementById("cfExpiry");
  var kind = type ? cfTypeExpires(type) : false;
  if (cfState.pick.expFor === type) { return; }
  cfState.pick.expFor = type;
  cfState.pick.skipped = false;
  if (!kind) { box.innerHTML = ""; return; }
  box.innerHTML = cfField(kind === "ask" ? gmT("Isto vence? Se sim, quando?", "Does this expire? If so, when?") : gmT("Quando vence?", "When does it expire?"),
    '<input type="date" id="cfDate">', "cfDate") +
    '<button type="button" class="gm-btn-secondary cf-wide" onclick="cfSkipDate()">' + gmT("Pular", "Skip") + '</button>';
}
function cfSkipDate() {
  cfState.pick.skipped = true;
  document.getElementById("cfExpiry").innerHTML = '<p class="muted">' + gmT("Sem data. Você pode adicionar depois.", "No date. You can add it later.") + '</p>';
}
function cfUploadSend() {
  var pick = cfState.pick;
  if (!pick || pick.busy) { return; }
  var err = document.getElementById("cfErr");
  var type = document.getElementById("cfType").value;
  var place = document.getElementById("cfPlace").value;
  var folder = document.getElementById("cfFolder").value;
  var newName = folder === "__new" ? String(document.getElementById("cfNewFolder").value || "").trim() : "";
  if (!type) { err.textContent = gmT("Escolha o tipo.", "Choose the type."); return; }
  if (!place) { err.textContent = gmT("Escolha onde vai.", "Choose where it goes."); return; }
  if (folder === "__new" && !newName) { err.textContent = gmT("Informe o nome da pasta.", "Enter the folder name."); return; }
  var date = document.getElementById("cfDate");
  var priv = document.getElementById("cfPrivate");
  var file = pick.p.file;
  pick.busy = true;
  err.textContent = "";
  var btn = document.getElementById("cfSend");
  btn.disabled = true; btn.textContent = gmT("Enviando…", "Uploading…");
  var words = file.type === "application/pdf" ? file.arrayBuffer().then(apexPdfText).catch(function () { return ""; }) : Promise.resolve(null);
  words.then(function (text) {
    var fd = new FormData();
    fd.append("file", file);
    fd.append("type_key", type);
    if (place.indexOf("job:") === 0) { fd.append("job_id", place.slice(4)); }
    if (place.indexOf("lead:") === 0) { fd.append("lead_id", place.slice(5)); }
    if (newName) { fd.append("new_folder", newName); } else if (folder) { fd.append("folder_id", folder); }
    if (date && date.value) { fd.append("expires_on", date.value); }
    else if (pick.skipped || date) { fd.append("expiry_skipped", "1"); }
    if (priv && priv.checked) { fd.append("private", "1"); }
    if (text !== null) { fd.append("text", text); }
    return cfApi("/upload", { method: "POST", formData: fd });
  }).then(function () {
    cfOverClose();
    gmToast(gmT("Arquivo adicionado.", "File added."));
    if (pick.p.done) { pick.p.done(); }
    cfState.data = cfState.data || null;
    var root = cfRoot();
    if (root && !root.closest("[hidden]")) { cfLoad(); } else { cfState.data = null; }
  }).catch(function (e) {
    pick.busy = false;
    btn.disabled = false; btn.textContent = gmT("Enviar", "Upload");
    err.textContent = e.message;
  });
}

// ── One file: open, change type, folder, date, private, remove ───────────
function cfFind(source, id) {
  return cfItems().concat(cfState.results || []).filter(function (i) { return i.source === source && i.id === id; })[0] || null;
}
function cfOpenItem(source, id) {
  var i = cfFind(source, id);
  if (!i) { return; }
  if (i.auto) { gmOpenDocLink(i.open_url); return; }
  var sub = source === "sub_coi" || source === "sub_wc";
  var removable = i.can_delete || (!window.PORTAL_IS_SELLER && (source === "lead" || source === "job"));
  var body = '<p class="u-ws-normal muted">' + escHtml([i.file_name, i.uploaded_by, i.created_at ? formatDateUTC(i.created_at) : ""].filter(Boolean).join(" · ")) + '</p>' +
    '<button type="button" class="gm-btn-primary cf-wide" onclick="' + cfCall("gmOpenAuthedFile", i.url) + '">' + gmT("Abrir", "Open") + '</button>' +
    cfField(gmT("Que tipo é?", "What type is it?"), '<select id="cfEType">' + cfTypeOptions(i.type_key) + '</select>', "cfEType") +
    cfField(gmT("Pasta", "Folder"), '<select id="cfEFolder">' + cfFolderOptions(i.job_id, i.folder_id, false) + '</select>', "cfEFolder") +
    cfField(gmT("Vence em (pode ficar vazio)", "Expires on (can stay empty)"), '<input type="date" id="cfEDate" value="' + escHtml(i.expires_on || "") + '"' + ((sub && window.PORTAL_IS_SELLER) || source === "apex" ? " disabled" : "") + '>', "cfEDate") +
    (cfState.data.can.private ? '<label class="cf-switch"><input type="checkbox" id="cfEPrivate"' + (i.own_private ? " checked" : "") + '><span>' + gmT("Privado", "Private") + '</span></label>' : "") +
    '<div class="err-msg" id="cfErr"></div>' +
    (source === "apex" && window.PORTAL_IS_SELLER ? "" : '<button type="button" class="gm-btn-secondary cf-wide" onclick="' + cfCall("cfSaveItem", source, id) + '">' + gmT("Salvar", "Save") + '</button>') +
    (removable ? '<button type="button" class="gm-btn-secondary cf-wide u-c-red" onclick="' + cfCall("cfRemoveItem", source, id) + '">' + gmT("Remover arquivo", "Remove file") + '</button>' : "");
  cfOver(i.title || gmT("Arquivo", "File"), body);
}
function cfSaveItem(source, id) {
  var i = cfFind(source, id);
  var change = { source: source, id: id };
  var type = document.getElementById("cfEType").value;
  var folder = document.getElementById("cfEFolder").value;
  var date = document.getElementById("cfEDate");
  var priv = document.getElementById("cfEPrivate");
  if (type && type !== i.type_key) { change.type_key = type; }
  if (folder !== (i.folder_id || "")) { change.folder_id = folder || null; }
  if (!date.disabled && date.value !== (i.expires_on || "")) { change.expires_on = date.value || null; }
  if (priv && priv.checked !== !!i.own_private) { change.private = priv.checked; }
  if (Object.keys(change).length === 2) { cfOverClose(); return; }
  cfApi("/meta", { method: "PUT", body: change }).then(function () {
    cfOverClose(); gmToast(gmT("Salvo.", "Saved."));
    cfState.q = ""; return cfLoad();
  }).catch(function (e) { document.getElementById("cfErr").textContent = e.message; });
}
function cfRemoveItem(source, id) {
  var i = cfFind(source, id);
  gmAsk({
    message: gmT("Remover este arquivo?", "Remove this file?"),
    yes: gmT("Sim, remover", "Yes, remove"), keep: gmT("Manter", "Keep it"),
    onYes: function () {
      var done = function () { cfOverClose(); gmToast(gmT("Arquivo removido.", "File removed.")); cfState.q = ""; cfLoad(); };
      var fail = function (e) { gmToast(e.message); };
      if (source === "own") { cfApi("/file/own/" + encodeURIComponent(id), { method: "DELETE" }).then(done).catch(fail); return; }
      // Lead and project files are removed the way their own screens remove them.
      var lead = i.lead_id, job = i.job_id;
      gmApi(source === "lead" ? "leads/" + encodeURIComponent(lead) + "/files/" + encodeURIComponent(id)
        : "jobs/" + encodeURIComponent(job) + "/photos/" + encodeURIComponent(id), { method: "DELETE" }).then(done).catch(fail);
    }
  });
}

// ── Slots and folders ────────────────────────────────────────────────────
function cfAskName(title, value, yes, send) {
  gmAsk({
    message: title, input: { value: value || "" }, yes: yes, keep: gmT("Cancelar", "Cancel"),
    onYes: function (v) {
      v = String(v || "").trim();
      if (!v) { return; }
      send(v).then(cfLoad).catch(function (e) { gmToast(e.message); });
    }
  });
}
function cfSlotAdd() {
  cfAskName(gmT("Nome do novo item", "Name of the new slot"), "", gmT("Adicionar", "Add"), function (v) { return cfApi("/slots", { method: "POST", body: { name: v } }); });
}
function cfSlotRename(id) {
  var s = cfState.data.slots.filter(function (x) { return x.id === id; })[0];
  cfAskName(gmT("Renomear item", "Rename slot"), isEn() ? s.en : s.pt, gmT("Salvar", "Save"), function (v) {
    return cfApi("/slots/" + encodeURIComponent(id), { method: "PUT", body: { name: v } });
  });
}
function cfSlotRemove(id) {
  gmAsk({
    message: gmT("Remover este item?\n\nOs arquivos continuam guardados.", "Remove this slot?\n\nIts files stay saved."),
    yes: gmT("Sim, remover", "Yes, remove"), keep: gmT("Manter", "Keep it"),
    onYes: function () {
      cfApi("/slots/" + encodeURIComponent(id), { method: "DELETE" }).then(function () { cfState.screen = "job"; return cfLoad(); }).catch(function (e) { gmToast(e.message); });
    }
  });
}
function cfFolderById(id) { return cfState.data.folders.filter(function (f) { return f.id === id; })[0]; }
function cfFolderAdd() {
  var jobId = cfState.jobId;
  var body = cfField(gmT("Nome da pasta", "Folder name"), '<input type="text" id="cfFName" maxlength="80">', "cfFName") +
    cfField(gmT("Dentro de", "Inside"), '<select id="cfFParent">' + cfOptions([["", gmT("Nenhuma (pasta principal)", "Nothing (main folder)")]].concat(cfFoldersFor(jobId).map(function (f) { return [f.id, cfFolderPath(f)]; })), "") + '</select>', "cfFParent") +
    (jobId ? '<label class="cf-switch"><input type="checkbox" id="cfFAll"><span>' + gmT("A mesma pasta em todos os projetos", "The same folder for every project") + '</span></label>' : "") +
    '<div class="err-msg" id="cfErr"></div><button type="button" class="gm-btn-primary cf-wide" onclick="cfFolderCreate()">' + gmT("Criar pasta", "Create folder") + '</button>';
  cfOver(gmT("Nova pasta", "New folder"), body);
}
function cfFolderCreate() {
  var name = String(document.getElementById("cfFName").value || "").trim();
  var all = document.getElementById("cfFAll");
  if (!name) { document.getElementById("cfErr").textContent = gmT("Informe o nome.", "Enter the name."); return; }
  cfApi("/folders", { method: "POST", body: { name: name, parent_id: document.getElementById("cfFParent").value || null, job_id: all && all.checked ? null : cfState.jobId } })
    .then(function () { cfOverClose(); return cfLoad(); }).catch(function (e) { document.getElementById("cfErr").textContent = e.message; });
}
function cfFolderRename(id) {
  cfAskName(gmT("Renomear pasta", "Rename folder"), cfFolderById(id).name, gmT("Salvar", "Save"), function (v) { return cfApi("/folders/" + encodeURIComponent(id), { method: "PUT", body: { name: v } }); });
}
function cfFolderPrivate(id, on) {
  cfApi("/folders/" + encodeURIComponent(id), { method: "PUT", body: { private: on } }).then(cfLoad).catch(function (e) { gmToast(e.message); });
}
function cfFolderRemove(id) {
  gmAsk({
    message: gmT("Excluir esta pasta?", "Delete this folder?"), yes: gmT("Sim, excluir", "Yes, delete"), keep: gmT("Manter", "Keep it"),
    onYes: function () { cfApi("/folders/" + encodeURIComponent(id), { method: "DELETE" }).then(cfLoad).catch(function (e) { gmToast(e.message); }); }
  });
}
// Pick a template, then Apex asks whether every project gets the same setup.
function cfTemplateOpen() {
  var trade = cfState.data.trade;
  var body = cfField(gmT("Modelo", "Template"), '<select id="cfTpl">' + cfOptions([["construction", gmT("Obra: contratos, alvarás, seguros, fotos", "Construction: contracts, permits, insurance, photos")],
      ["cleaning", gmT("Limpeza: contratos, checklists, seguros, fotos", "Cleaning: agreements, checklists, insurance, photos")]], trade) + '</select>', "cfTpl") +
    '<p class="gm-field-label">' + gmT("Usar a mesma organização para todos os projetos?", "Use the same setup for every project?") + '</p>' +
    '<div class="err-msg" id="cfErr"></div>' +
    '<button type="button" class="gm-btn-primary cf-wide" onclick="cfTemplateApply(true)">' + gmT("Sim, em todos", "Yes, every project") + '</button>' +
    (cfState.jobId ? '<button type="button" class="gm-btn-secondary cf-wide" onclick="cfTemplateApply(false)">' + gmT("Não, só neste", "No, only this one") + '</button>' : "");
  cfOver(gmT("Usar um modelo", "Use a template"), body);
}
function cfTemplateApply(same) {
  cfApi("/folders/template", { method: "POST", body: { template: document.getElementById("cfTpl").value, same_for_all: same, job_id: cfState.jobId, lang: isEn() ? "en" : "pt" } })
    .then(function () { cfOverClose(); return cfLoad(); }).catch(function (e) { document.getElementById("cfErr").textContent = e.message; });
}

// ── The Advanced switches (People and access) ────────────────────────────
var CF_SWITCHES = [
  ["files_own", "Arquivos dos próprios clientes e obras", "Files on their own leads and jobs"],
  ["files_all", "Arquivos das obras de todos", "Files on everyone's jobs"],
  ["files_private", "Arquivos privados", "Private files"],
  ["money", "Dinheiro: faturas e finanças", "Money: invoices and finances"],
  ["see_costs", "Custos e margens", "Costs and margins"],
  ["prices", "Alterar preços nos orçamentos", "Change prices on estimates"],
  ["connect_ai", "Conectar o Claude", "Connect Claude"],
  ["ai_others", "Ver e desconectar o Claude de outras pessoas", "See and disconnect other people's Claude"]
];
// The two Claude switches show only when the server offers them.
var CF_CLAUDE_SWITCHES = ["connect_ai", "ai_others"];
// The approved default table (the server holds the real one).
var CF_DEFAULT_SWITCHES = {
  seller: { files_own: true, files_all: false, files_private: false, money: false, see_costs: false, prices: true },
  staff: { files_own: true, files_all: true, files_private: false, money: false, see_costs: false, prices: true, connect_ai: false, ai_others: false },
  staff_finance: { files_own: true, files_all: true, files_private: false, money: true, see_costs: true, prices: true, connect_ai: false, ai_others: false },
  partner: { files_own: true, files_all: true, files_private: true, money: true, see_costs: true, prices: true, connect_ai: true, ai_others: true }
};
var cfAdd = { open: false, role: "", set: {} };
function cfDefaultsFor(role) {
  var d = Object.assign({}, CF_DEFAULT_SWITCHES[role] || {});
  if (!window.PORTAL_CONNECT_SWITCHES) { CF_CLAUDE_SWITCHES.forEach(function (k) { delete d[k]; }); }
  if (role === "seller" && window.PORTAL_SELLER_COSTS === "yes") { d.see_costs = true; }
  return d;
}
function cfSwitchesHtml(role, values, onchange) {
  // A Claude switch is drawn only when the values hold it (never for a salesperson).
  var shown = CF_SWITCHES.filter(function (s) { return CF_CLAUDE_SWITCHES.indexOf(s[0]) === -1 || typeof values[s[0]] === "boolean"; });
  var notYet = role === "seller" && window.PORTAL_CONNECT_SWITCHES ?
    '<label class="cf-switch"><input type="checkbox" disabled><span>' + escHtml(gmT("Conectar o Claude", "Connect Claude")) + '<small>' + escHtml(gmT("Ainda não disponível", "Not available yet")) + '</small></span></label>' : "";
  return shown.map(function (s) {
    var hint = s[0] === "money" && role === "seller" ? gmT("Para vendedor: faturas das próprias obras. A tela Finanças continua fechada.", "For a salesperson: invoices on their own jobs. The Finances screen stays closed.") : "";
    return '<label class="cf-switch"><input type="checkbox" data-perm="' + s[0] + '"' + (values[s[0]] ? " checked" : "") + (onchange ? ' onchange="' + onchange + '"' : "") + '>' +
      '<span>' + escHtml(isEn() ? s[2] : s[1]) + (hint ? '<small>' + escHtml(hint) + '</small>' : "") + '</span></label>';
  }).join("") + notYet;
}
// The Advanced block of the Add a person card, for the role that is picked.
function cfAddPermsHtml(role) {
  if (!window.PORTAL_CLIENT_FILES || !role) { return ""; }
  if (cfAdd.role !== role) { cfAdd.role = role; cfAdd.set = {}; }
  var values = Object.assign(cfDefaultsFor(role), cfAdd.set);
  return '<button type="button" class="cf-link" onclick="cfAddToggle()" aria-expanded="' + cfAdd.open + '">' + gmT("Avançado", "Advanced") + (cfAdd.open ? " &#9652;" : " &#9662;") + '</button>' +
    (cfAdd.open ? '<div class="cf-perms">' + cfSwitchesHtml(role, values, "cfAddChanged(this)") + '</div>' : "");
}
function cfAddToggle() { cfAdd.open = !cfAdd.open; renderPeopleCard(); }
function cfAddChanged(el) {
  var k = el.getAttribute("data-perm");
  if (el.checked === cfDefaultsFor(cfAdd.role)[k]) { delete cfAdd.set[k]; } else { cfAdd.set[k] = el.checked; }
}
// What goes with the new person: only the switches that were changed.
function cfAddPerms(role) { return cfAdd.role === role && Object.keys(cfAdd.set).length ? cfAdd.set : undefined; }
function cfAddReset() { cfAdd = { open: false, role: "", set: {} }; }
function cfPermsUrl(key) {
  return "/api/gm/people/" + (key.charAt(0) === "o" ? "old-logins/" : "") + encodeURIComponent(key.slice(2)) + "/perms";
}
function cfPermsCall(key, opts) {
  return apiFetch(cfPermsUrl(key), opts).then(function (res) {
    return res.json().then(function (d) { if (!res.ok) { throw new Error((isEn() ? d.error_en : d.error_pt) || d.error || ("HTTP " + res.status)); } return d; });
  });
}
// key: "p:<person id>" or "o:<old username>".
function cfPersonButton(key) {
  if (!window.PORTAL_CLIENT_FILES) { return ""; }
  return '<button type="button" class="u-minh-44px u-p-4px-10px u-fs-12px btn-outline" onclick="' + cfCall("cfPersonOpen", key) + '">' + gmT("Avançado", "Advanced") + '</button>';
}
var cfPerson = null;
function cfPersonOpen(key) {
  cfPermsCall(key).then(function (d) {
    cfPerson = { key: key, d: d };
    var name = "";
    (peopleState.list || []).forEach(function (p) { if ("p:" + p.id === key) { name = p.name; } });
    (peopleState.oldLogins || []).forEach(function (l) { if ("o:" + l.username === key) { name = l.name; } });
    cfOver(name || gmT("Acesso", "Access"), '<div class="cf-perms">' + cfSwitchesHtml(d.role, d.perms) + '</div><div class="err-msg" id="cfErr"></div>' +
      '<button type="button" class="gm-btn-primary cf-wide" onclick="cfPersonSave()">' + gmT("Salvar", "Save") + '</button>' +
      (d.custom ? '<button type="button" class="gm-btn-secondary cf-wide" onclick="cfPersonReset()">' + gmT("Voltar ao padrão do tipo de acesso", "Back to the standard for this access") + '</button>' : ""));
  }).catch(function (e) { gmToast(e.message); });
}
function cfPersonSend(body) {
  cfPermsCall(cfPerson.key, { method: "PUT", body: body }).then(function () {
    cfOverClose(); gmToast(gmT("Salvo.", "Saved."));
  }).catch(function (e) { document.getElementById("cfErr").textContent = e.message; });
}
function cfPersonSave() {
  var change = {};
  Array.prototype.forEach.call(document.querySelectorAll("#cfOver input[data-perm]"), function (el) {
    var k = el.getAttribute("data-perm");
    if (el.checked !== !!cfPerson.d.perms[k]) { change[k] = el.checked; }
  });
  if (!Object.keys(change).length) { cfOverClose(); return; }
  cfPersonSend(change);
}
function cfPersonReset() { cfPersonSend({ reset: true }); }

// ── Shared from another app (iPhone) ─────────────────────────────────────
// The share extension leaves the file in an inbox; here it gets the two upload
// questions, one file at a time. Without the plugin (web, older app) nothing runs.
var cfShareSkip = {};
function cfShareBox() { var cap = window.Capacitor; return (cap && cap.Plugins && cap.Plugins.ApexShareInbox) || null; }
// Signing out empties the inbox: a phone can be shared.
function cfClearShared() {
  try { localStorage.removeItem("apex_share_owner"); } catch (e) {}
  var box = cfShareBox();
  return box ? box.clear().catch(function () {}) : Promise.resolve();
}
function cfShareInbox() {
  var box = cfShareBox(), owner = window.PORTAL_SHARE_OWNER;
  if (!box || !owner || !window.PORTAL_CLIENT_FILES || document.getElementById("cfOver")) { return Promise.resolve(); }
  // Offered only to the person who was last signed in here; otherwise emptied.
  if (localStorage.getItem("apex_share_owner") !== owner) {
    localStorage.setItem("apex_share_owner", owner);
    return box.clear().catch(function () {});
  }
  return box.list().then(function (r) {
    var name = ((r && r.files) || []).filter(function (n) { return !cfShareSkip[n]; })[0];
    if (!name) { return null; }
    cfShareSkip[name] = true;
    return box.read({ name: name }).then(function (got) {
      var bin = atob(got.data), bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) { bytes[i] = bin.charCodeAt(i); }
      var shown = name.replace(/^[0-9A-Fa-f-]{36}__/, "");
      var ext = shown.split(".").pop().toLowerCase();
      var types = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", heic: "image/heic" };
      cfUploadStart({ file: new File([bytes], shown, { type: types[ext] || "" }), done: function () { box.remove({ name: name }).then(cfShareInbox); } });
    });
  }).catch(function () {});
}
document.addEventListener("visibilitychange", function () { if (!document.hidden) { cfShareSkip = {}; cfShareInbox(); } });
