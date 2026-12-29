/* Apex's OWN consulting contract builder (Rafa's contract tool, 2026-09-29).
   One file, used by the lead page (client.html) and the X-Ray results meeting
   prep (meeting-prep.html), which Rafa opens from the lead. Same look and flow
   as the portal's contract sheet in gm.js (bottom sheet, hero, grouped rows,
   Preview, sign as the company, send, PDF), drawn with gm.css's .gm-sheet-*
   classes but with no dependency on gm.js.

   Flow: pick the package and add-ons -> the form fills from the lead ->
   Salvar -> Pre-visualizar -> Rafael signs for Apex (Alice asks him by push)
   -> Enviar ao cliente (WhatsApp / copy link) -> each representative signs
   on apex-contract.html -> the signed PDF is filed under Documentos (hidden
   from the client) -> "Salvar condicoes no cliente" makes it the payment plan.

   Rules from rafa-vault entry 48 / registro 45: the TOTAL is fixed by the
   package, the SCHEDULE is always asked; vendor costs roll into the total and
   never print. Host pages call ApexContract.init({ api: fn }) where
   fn(path, method, bodyObj) returns a fetch Response promise. */
(function() {
  "use strict";

  var API = null;
  var S = { clientId: null, mount: null, list: [], prefill: null, packages: null, vendors: [], role: null, clientPhone: null };
  var F = null;          // the builder form state
  var editingId = null;  // contract id being edited (null = new)
  var PAGE = "apex-contract";

  // Task 5.1: draft autosave. draftId/draftVersion track the server row so
  // two open tabs can never silently overwrite each other's newer save.
  // savedNote is the small "Salvo" mark shown near the save button.
  var draftId = null, draftVersion = 0, draftTimer = null, draftSaving = false, savedNote = "";
  function draftRoute() { return base() + "/draft"; }
  function scheduleDraftSave() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(function() {
      readForm();
      draftSaveNow();
    }, 1500);
  }
  function draftSaveNow() {
    if (draftSaving || !S.clientId) { return; }
    draftSaving = true;
    var data = JSON.parse(JSON.stringify(F));
    delete data._count; delete data._first; delete data._freq; delete data._scopePkg;
    call(draftRoute(), "PUT", { data: data, version: draftVersion }).then(function(res) {
      return res.json().then(function(d) { return { ok: res.ok, data: d }; });
    }).then(function(r) {
      draftSaving = false;
      if (!r.ok) {
        // A version conflict means another tab saved a newer draft; this
        // tab's own in-progress typing is left alone (never discarded by
        // force), but the "Salvo" mark does not fire for an unsaved state.
        return;
      }
      draftId = r.data.id; draftVersion = r.data.version;
      savedNote = "Salvo";
      var el = byId("apxSavedNote");
      if (el) { el.textContent = savedNote; }
    }).catch(function() { draftSaving = false; });
  }
  // Loaded once, when the builder opens fresh (never for an existing
  // contract being edited). Resumes the open draft if one exists.
  function draftLoad() {
    return call(draftRoute(), "GET").then(function(res) { return res.json(); }).then(function(d) {
      if (d && d.draft) {
        draftId = d.draft.id; draftVersion = d.draft.version;
        return d.draft.data;
      }
      draftId = null; draftVersion = 0;
      return null;
    }).catch(function() { return null; });
  }

  var PKG = {
    start:    { label: "START",    program: "APEX START™",    months: 0 },
    growth:   { label: "GROWTH",   program: "APEX Growth™",   months: 4 },
    advanced: { label: "ADVANCED", program: "APEX Advanced™", months: 6 }
  };
  // Vendor services INSIDE a package's price (Nicole, 2026-09-29): ADVANCED
  // carries social media at $220/month and the site at $300 once.
  // Never printed; once the client signs they land on the Fornecedores page
  // so Pra. Alice knows what to send to Brazil.
  var PKG_INCLUDED = {
    advanced: [
      { key: "social", label: "Gest\u00e3o de redes sociais", recurrence: "monthly", months: 6, vendor_cost_cents: 22000 },
      { key: "site",   label: "Site estrat\u00e9gico",        recurrence: "once",    months: 1, vendor_cost_cents: 30000 }
    ]
  };
  // The services Apex can add on top of a package, exactly the list the vendors
  // page already holds (Gest\u00e3o de tr\u00e1fego, Edi\u00e7\u00e3o de v\u00eddeos, Site, SEO,
  // Sistema - Aplicativo, ...). Picked as a MULTI-select: a client often takes
  // several. Each service is tied to its vendor internally; the vendor is never
  // chosen here and never printed. The contract shows only the service name and
  // description. Services a package already includes in its price
  // (PKG_INCLUDED: social media and the site) are not offered again, so nothing
  // is double-listed.
  function addonServices(pkgKey) {
    var skipSocial = (PKG_INCLUDED[pkgKey] || []).some(function(x) { return x.key === "social"; });
    var skipSite = (PKG_INCLUDED[pkgKey] || []).some(function(x) { return x.key === "site"; });
    return sellableVendors().filter(function(v) {
      var t = String(v.vendor_type || v.name || "");
      if (skipSocial && /marketing|redes/i.test(t)) { return false; }
      if (skipSite && /^site/i.test(t)) { return false; }
      return true;
    }).map(function(v) {
      var label = String(v.vendor_type || v.name || "");
      return { key: v.id, vendor_id: v.id, label: label, recurrence: /^site/i.test(label) ? "once" : "monthly" };
    });
  }
  // Per-package scope catalog, printed on the client-facing contract as
  // "O que est\u00e1 incluido" (deliverables only, never a price). START and
  // ADVANCED are left empty for now. Apex's own Growth scope document, 2026.
  // Vendor services (tr\u00e1fego pago, redes sociais, v\u00eddeos, site, design) are
  // deliberately NOT here: they live only in the add-ons dropdown, which
  // records a vendor + a fillable price slot. A scope checkbox has neither,
  // so double-listing would let someone add an untracked, unreconcilable
  // add-on through the checkbox (Nicole, 2026-10-13).
  var PKG_SCOPE = {
    growth: [
      { key: "consultoria_semanal", label: "Consultoria semanal", desc: "Reuni\u00f5es de Dire\u00e7\u00e3o Estrat\u00e9gica toda semana durante tr\u00eas meses, com pauta, decis\u00e3o registrada e respons\u00e1vel definido." },
      { key: "disc", label: "Identidade do L\u00edder (DISC)", desc: "Perfil comportamental DISC com devolutiva individual." },
      { key: "raiox", label: "Raio-X Estrat\u00e9gico 360\u00b0", desc: "Levantamento completo da empresa: financeiro, comercial, opera\u00e7\u00e3o, marketing e equipe." },
      { key: "direcao", label: "Dire\u00e7\u00e3o Estrat\u00e9gica", desc: "Miss\u00e3o, vis\u00e3o, valores, persona do cliente ideal e organograma estrat\u00e9gico." },
      { key: "bsc", label: "Metrifica\u00e7\u00e3o (Painel BSC APEX\u2122)", desc: "Painel de indicadores com leitura semanal; cada indicador com dono, meta e frequ\u00eancia." },
      { key: "oferta", label: "Oferta e Posicionamento", desc: "O que a empresa vende, para quem, com qual mensagem e por qual pre\u00e7o." },
      { key: "vendas", label: "Vendas", desc: "Processo comercial completo: script de atendimento, roteiro de follow-up, proposta padr\u00e3o e etapas do funil." },
      { key: "gestao_leads", label: "Gest\u00e3o de Leads", desc: "Cada lead registrado da entrada ao fechamento: agendamento, visita, or\u00e7amento, follow-up." },
      { key: "financeiro", label: "Financeiro", desc: "Separa\u00e7\u00e3o de pessoa f\u00edsica e jur\u00eddica, fluxo de caixa, custos fixos e vari\u00e1veis e precifica\u00e7\u00e3o." },
      { key: "margem", label: "Margem", desc: "Custo real e margem de cada servi\u00e7o, identificado e corrigido com n\u00famero." },
      { key: "sys_empresa", label: "Gest\u00e3o da empresa (Sistema APEX)", desc: "Metas, a\u00e7\u00f5es em andamento, respons\u00e1veis, prazos e hist\u00f3rico das reuni\u00f5es." },
      { key: "sys_leads", label: "Gest\u00e3o de leads / funil (Sistema APEX)", desc: "Funil completo: entrada, agendamento, visita, or\u00e7amento, follow-up e fechamento." },
      { key: "sys_financeiro", label: "M\u00f3dulo financeiro (Sistema APEX)", desc: "Receitas, despesas, fluxo de caixa, custos e margem por servi\u00e7o." },
      { key: "sys_estrategico", label: "M\u00f3dulo estrat\u00e9gico (Sistema APEX)", desc: "Miss\u00e3o, vis\u00e3o, valores, organograma, persona e plano de 90 dias." },
      { key: "sys_bsc", label: "Painel BSC APEX\u2122 (Sistema APEX)", desc: "Os indicadores da empresa em uma tela, com leitura semanal." },
      { key: "sys_ferramentas", label: "20+ ferramentas de gest\u00e3o implantadas", desc: "Templates, planilhas e scripts comerciais prontos para uso." }
    ],
    start: [],
    advanced: []
  };
  // Accounting is a referral: the client pays the accountant directly, so it
  // is never an add-on and never on the vendor tally.
  function sellableVendors() { return S.vendors.filter(function(v) { return !/contab/i.test(v.vendor_type || ""); }); }
  function defaultVendorId() { var m = sellableVendors().filter(function(v) { return /marketing/i.test(v.vendor_type || ""); }); return m.length === 1 ? m[0].id : null; }
  function vendorOptions(sel) {
    return '<option value="">&mdash; escolher &mdash;</option>' + sellableVendors().map(function(v) { return '<option value="' + esc(v.id) + '"' + (v.id === sel ? " selected" : "") + '>' + esc(v.name) + (v.vendor_type ? " (" + esc(v.vendor_type) + ")" : "") + '</option>'; }).join("");
  }
  var STATUS = {
    draft:  { pt: "Rascunho",                cls: "gm-muted" },
    ready:  { pt: "Assinado pela Apex",      cls: "gm-gold" },
    sent:   { pt: "Enviado ao cliente",      cls: "gm-gold" },
    viewed: { pt: "Aberto pelo cliente",     cls: "gm-gold" },
    signed: { pt: "Assinado por todos",      cls: "gm-green" },
    void:   { pt: "Cancelado",               cls: "gm-red" }
  };

  // ── small helpers ─────────────────────────────────────────────────────
  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }
  function money(c) { var n = Math.round(Number(c) || 0); return "$" + String(Math.floor(n / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + String(n % 100).padStart(2, "0"); }
  // Task 2.5: an empty/unreadable field is null (missing), never a typed-
  // looking 0 -- only generic toCents() callers that genuinely want 0 for
  // "nothing entered" should guard with `|| 0` at the call site.
  function toCents(v) { var n = parseFloat(String(v == null ? "" : v).replace(/[^0-9.]/g, "")); return isNaN(n) ? null : Math.round(n * 100); }
  function centsInput(c) { return c ? (Math.round(c) / 100).toFixed(2) : ""; }
  function todayET() {
    try { var p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); return p; }
    catch (e) { return (function(d){return d.getFullYear()+"-"+("0"+(d.getMonth()+1)).slice(-2)+"-"+("0"+d.getDate()).slice(-2);})(new Date()); }
  }
  function addMonths(s, n, dayWanted) {
    var p = s.split("-").map(Number);
    var y = p[0], m = p[1] - 1 + n;
    y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
    var last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    var d = Math.min(dayWanted || p[2], last);
    return y + "-" + String(m + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0");
  }
  function addDays(s, n) { var d = new Date(s + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); } // utc-ok: UTC calendar arithmetic on purpose
  function fmtDate(s) { if (!/^\d{4}-\d{2}-\d{2}$/.test(s || "")) { return ""; } var p = s.split("-"); return p[1] + "/" + p[2] + "/" + p[0]; }
  function fmtWhen(v) {
    if (!v) { return ""; }
    var s = String(v).replace(" ", "T"); if (!/[Zz]|[+-]\d\d:?\d\d$/.test(s)) { s += "Z"; }
    var d = new Date(s); if (isNaN(d.getTime())) { return v; }
    try { var p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "2-digit", day: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(d).reduce(function(a, x) { a[x.type] = x.value; return a; }, {});
      return p.month + "/" + p.day + "/" + p.year + " " + p.hour + ":" + p.minute + " " + (p.dayPeriod || "").toUpperCase(); } catch (e) { return v; }
  }
  function byId(id) { return document.getElementById(id); }
  function call(path, method, body) {
    return API(path, method || "GET", body).then(function(res) {
      return res.json().catch(function() { return {}; }).then(function(d) {
        if (!res.ok) { var err = new Error(d.error_pt || d.error || ("Erro " + res.status)); err.problems = d.problems || null; err.problem_items = d.problem_items || null; throw err; }
        return d;
      });
    });
  }
  function base() { return "/api/clients/" + encodeURIComponent(S.clientId) + "/apex-contracts"; }
  function link(c, preview) { return c.link + (preview ? "&preview=1" : ""); }
  function isRafa() { return S.role === "rafa" || S.role === "developer"; }

  // ── bottom sheet (gm.css look, own lifecycle) ─────────────────────────
  var sheetEl = null;
  function sheetOpen(title, body) {
    sheetClose();
    var o = document.createElement("div");
    o.className = "gm-sheet-overlay";
    o.innerHTML = '<div class="gm-sheet apx-sheet"><div class="gm-sheet-grabber"></div><div class="gm-sheet-head"><div class="gm-sheet-title">' + title +
      '</div><button type="button" class="gm-sheet-close" aria-label="Fechar" onclick="ApexContract.close()">&#10005;</button></div><div class="gm-sheet-body">' + body + '</div></div>';
    o.addEventListener("click", function(ev) { if (ev.target === o) { sheetClose(); } });
    // Task 5.1: autosave. Any typed field anywhere in the sheet (delegated,
    // since most text inputs here have no onchange of their own -- they are
    // only read when readForm() runs) debounces a draft save. Builder only
    // (editingId null): an existing contract's own answers already save
    // through gmConSaveAnswers-equivalent explicit actions.
    o.addEventListener("input", function() { if (!editingId) { scheduleDraftSave(); } });
    document.body.appendChild(o);
    sheetEl = o;
  }
  function sheetClose() { if (sheetEl && sheetEl.parentNode) { sheetEl.parentNode.removeChild(sheetEl); } sheetEl = null; }
  function section(title, inner, note) {
    return '<div class="gm-sheet-section"><div class="gm-sheet-section-title">' + title + (note ? ' <span class="gm-sheet-section-note">' + note + '</span>' : "") + '</div>' + inner + '</div>';
  }
  function row(label, value, onclick, sub) {
    var tag = onclick ? "button" : "div";
    return '<' + tag + (onclick ? ' type="button" data-help="admin-client-money#money#2" onclick="' + onclick + '"' : "") + ' class="gm-sheet-row" style="' + (onclick ? "" : "cursor:default;") + '"><span class="gm-sheet-row-body"><span class="gm-sheet-row-label">' + label +
      '</span><span class="gm-sheet-row-value' + (value ? "" : " gm-empty") + '">' + (value || "&mdash;") + '</span>' + (sub ? '<span class="gm-sheet-row-sub">' + sub + '</span>' : "") + '</span>' +
      (onclick ? '<span class="gm-sheet-row-chev"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M9 6l6 6-6 6"/></svg></span>' : "") + '</' + tag + '>';
  }
  function chip(label, sel, onclick) { return '<button type="button" data-help="admin-client-record-forms#forms#6" class="gm-choice-chip' + (sel ? " gm-chip-sel" : "") + '" onclick="' + onclick + '">' + label + '</button>'; }
  function field(label, html) { return '<label class="gm-field-label" style="display:block;margin:10px 0 4px;">' + label + '</label>' + html; }
  function pill(st) { var s = STATUS[st] || { pt: st, cls: "gm-muted" }; return '<span class="gm-pill ' + s.cls + '">' + s.pt + '</span>'; }

  // ── card on the host page ─────────────────────────────────────────────
  var hasOpenDraft = false;
  function load() {
    return call(base()).then(function(d) {
      S.list = d.contracts || []; S.prefill = d.prefill || {}; S.packages = d.packages || {}; S.vendors = d.vendors || []; S.role = d.role; S.clientPhone = d.phone || null;
      // Task 5.1: whether this client has an open draft -- the card's
      // button reads "Continuar contrato" instead of "Montar contrato"
      // when one exists, same button either way (openBuilder resumes it).
      return call(draftRoute()).then(function(dd) { hasOpenDraft = !!(dd && dd.draft); }).catch(function() { hasOpenDraft = false; });
    }).then(function() {
      renderCard();
    }).catch(function(e) {
      if (S.mount) { S.mount.innerHTML = '<div class="gm-derived-note" style="color:var(--red);">Não foi possível carregar os contratos: ' + esc(e.message) + '</div>'; }
      console.error(e);
    });
  }
  function renderCard() {
    if (!S.mount) { return; }
    var h = "";
    if (S.list.length) {
      h += '<div class="gm-sheet-group" style="margin-bottom:10px;">' + S.list.map(function(c) {
        var prog = (PKG[c.package_key] || {}).program || c.package_key;
        return row(esc(c.number) + " &middot; " + esc(prog), money(c.total_cents), "ApexContract.open('" + c.id + "')", (STATUS[c.status] || {}).pt || c.status);
      }).join("") + '</div>';
    } else {
      h += '<div class="gm-derived-note" style="margin:0 0 10px;">Nenhum contrato ainda.</div>';
    }
    h += '<button data-help="admin-client-record-forms#forms#6" type="button" class="gm-btn-primary" style="margin-top:0;" onclick="ApexContract.build()">' +
      (hasOpenDraft ? "Continuar contrato" : "Montar contrato") + '</button>';
    S.mount.innerHTML = h;
  }

  // ── the builder ───────────────────────────────────────────────────────
  function freshForm() {
    var p = S.prefill || {};
    var today = todayET();
    var reps = (p.representatives || []).map(function(r) { return { name: r.name, gender: "m", title: r.title || "" }; });
    if (!reps.length) { reps = [{ name: "", gender: "m", title: "" }]; }
    var f = {
      package_key: p.package_key || null, pricing_option: null,
      company_name: p.company_name || "", company_city: p.company_city || "", company_state: p.company_state || "", segment: p.segment || "",
      representatives: reps,
      contract_date: today, start_date: today, end_date: null,
      package_price_cents: 0, schedule: [], payment_method: "card_zelle",
      addons: [], bonuses: [], notes: "", signing_city: "", scope_items: null,
      _count: 1, _first: today, _freq: 1
    };
    if (f.package_key) { applyPackage(f, f.package_key, true); }
    return f;
  }
  // Package defaults: the price and a suggested split. The split is only a
  // starting point; Rafa sets how THIS client pays (never inherited).
  function applyPackage(f, key, keepDates) {
    var P = S.packages || {};
    f.package_key = key;
    var dv = defaultVendorId();
    f.included_services = (PKG_INCLUDED[key] || []).map(function(x) { return { key: x.key, label: x.label, recurrence: x.recurrence, months: x.months, vendor_cost_cents: x.vendor_cost_cents, vendor_id: dv }; });
    // Scope defaults to everything checked whenever the package changes; an
    // existing selection for THIS package (editing a saved contract) is kept.
    var scopeKeys = (PKG_SCOPE[key] || []).map(function(x) { return x.key; });
    if (!keepDates || f._scopePkg !== key) { f.scope_items = scopeKeys.slice(); }
    f._scopePkg = key;
    // Task 2.5: no typed fallback number. A package price missing from
    // Settings leaves package_price_cents null (shown empty, "Falta", the
    // contract not sendable) rather than a made-up figure that reads as real.
    if (key === "start") {
      f.package_price_cents = (P.start && P.start.price) ? Math.round(P.start.price * 100) : null;
      f.pricing_option = "upfront"; f._count = 1; f.payment_method = "zelle";
      if (!f.end_date) { f.end_date = addDays(f.start_date, 30); }
    } else if (key === "growth") {
      var g = P.growth || {};
      f.pricing_option = f.pricing_option === "upfront" ? "upfront" : "installment";
      var gPrice = f.pricing_option === "upfront" ? g.upfront : g.installment_total;
      f.package_price_cents = gPrice ? Math.round(gPrice * 100) : null;
      f._count = f.pricing_option === "upfront" ? 1 : (g.count || 4);
      f.payment_method = "card_zelle"; f.end_date = null;
    } else {
      var a = P.advanced || {};
      f.pricing_option = "installment";
      f.package_price_cents = a.installment_total ? Math.round(a.installment_total * 100) : null;
      f._count = a.count || 6; f.payment_method = "card_zelle"; f.end_date = null;
    }
    f._first = f.contract_date;
    rebuildSchedule(f);
  }
  // Task 2.5: null, not a number, when the package price itself is missing
  // -- addons cannot patch over a missing base price, and a caller that
  // does not check for null would otherwise silently total a contract
  // around a $0 package.
  function totalCents(f) {
    if (f.package_price_cents === null || f.package_price_cents === undefined) { return null; }
    var t = f.package_price_cents;
    // An addon price field cleared by hand means "free", same as a brand
    // new addon's own 0 default (line ~768) -- only the PACKAGE base price
    // is ever "missing" rather than "zero".
    f.addons.forEach(function(a) {
      var ap = a.client_price_cents || 0;
      t += a.recurrence === "once" ? ap : ap * (a.months || 1);
    });
    return t;
  }
  // Equal instalments on the same day each month (or every 3 months); any
  // remainder cents land on the last one. Rows stay editable (balloon plans).
  function rebuildSchedule(f) {
    var total = totalCents(f);
    // Task 2.5: a missing package price builds no schedule at all -- an
    // empty list reads as "not ready" everywhere the schedule is shown,
    // rather than a row of $0.00 payments that looks like a real plan.
    if (total === null) { f.schedule = []; return; }
    var n = Math.max(1, Math.min(36, parseInt(f._count, 10) || 1));
    var each = Math.floor(total / n);
    var first = f._first || f.contract_date || todayET();
    var day = Number(first.slice(8, 10));
    var out = [];
    for (var i = 0; i < n; i++) { out.push({ due_date: addMonths(first, i * (f._freq || 1), day), amount_cents: i === n - 1 ? total - each * (n - 1) : each }); }
    f.schedule = out;
  }
  function readForm() {
    // Everything typed is read back into F before any re-render.
    var q = function(id) { var el = byId(id); return el ? el.value : null; };
    if (!byId("apxCompany")) { return; }
    F.company_name = q("apxCompany").trim(); F.company_city = q("apxCity").trim(); F.segment = (q("apxSegment") || "").trim();
    if (byId("apxStateMount") && window.ClientPlaces) {
      var stateRes = ClientPlaces.stateOnlyRead(byId("apxStateMount"));
      F.company_state = stateRes.stateCode || "";
    }
    F.representatives.forEach(function(r, i) { r.name = (q("apxRepName" + i) || "").trim(); r.title = (q("apxRepTitle" + i) || "").trim(); });
    if (byId("apxAnyOne")) { F.any_one_signs = byId("apxAnyOne").checked; }
    F.contract_date = q("apxDate") || F.contract_date; F.start_date = q("apxStart") || F.start_date;
    if (byId("apxEnd")) { F.end_date = q("apxEnd") || null; }
    F.package_price_cents = toCents(q("apxPrice"));
    F.addons.forEach(function(a, i) {
      a.vendor_id = q("apxAddVendor" + i) || null;
      var v = null; S.vendors.forEach(function(x) { if (x.id === a.vendor_id) { v = x; } });
      a.vendor_name = v ? v.name : null;
      a.label = (q("apxAddLabel" + i) || "").trim(); a.description = (q("apxAddDesc" + i) || "").trim();
      // An addon price is "free" when cleared, never "missing" -- only the
      // package base price (F.package_price_cents above) carries the
      // null-means-missing rule.
      a.client_price_cents = toCents(q("apxAddPrice" + i)) || 0; a.months = parseInt(q("apxAddMonths" + i), 10) || 1;
      var vc = q("apxAddCost" + i); a.vendor_cost_cents = (vc === null || vc === "") ? null : toCents(vc);
    });
    F.bonuses = F.bonuses.map(function(b, i) { return (q("apxBonus" + i) || "").trim(); });
    (F.included_services || []).forEach(function(x, i) {
      if (byId("apxIncVendor" + i)) { x.vendor_id = q("apxIncVendor" + i) || null; }
      if (byId("apxIncCost" + i)) { var v = q("apxIncCost" + i); x.vendor_cost_cents = v === "" ? null : toCents(v); }
    });
    F.notes = (q("apxNotes") || "").trim();
    F._count = parseInt(q("apxCount"), 10) || 1; F._first = q("apxFirst") || F._first;
    F.schedule.forEach(function(s, i) { s.due_date = q("apxDue" + i) || s.due_date; s.amount_cents = toCents(q("apxAmt" + i)); });
  }

  function renderBuilder() {
    var f = F;
    var h = "";
    // 1. Package
    var pk = '<div class="gm-chip-set" id="apxPackage">' + ["start", "growth", "advanced"].map(function(k) { return chip(PKG[k].label, f.package_key === k, "ApexContract._pkg('" + k + "')"); }).join("") + '</div>';
    if (f.package_key === "growth") {
      var g = (S.packages && S.packages.growth) || {};
      pk += '<div class="gm-chip-set" style="margin-top:8px;">' + chip("À vista " + money((g.upfront || 6997) * 100), f.pricing_option === "upfront", "ApexContract._opt('upfront')") +
        chip("Parcelado " + (g.count || 4) + "× " + money((g.amount || 2197) * 100), f.pricing_option !== "upfront", "ApexContract._opt('installment')") + '</div>';
    }
    if (f.package_key) {
      pk += field("Valor do pacote ($)", '<input class="gm-input" id="apxPrice" inputmode="decimal" value="' + centsInput(f.package_price_cents) + '" onchange="ApexContract._reprice()">');
      pk += '<div class="gm-derived-note" style="margin-top:0;">O total é fixo. Se o cliente pedir desconto, mude a forma de pagar, não o valor.</div>';
      if ((f.included_services || []).length) {
        pk += '<div class="gm-field-label" style="margin:14px 0 4px;">Fornecedores inclu\u00eddos no pre\u00e7o (n\u00e3o aparecem no contrato; v\u00e3o para a p\u00e1gina de Fornecedores)</div>';
        f.included_services.forEach(function(x, i) {
          pk += '<div style="border:1px solid var(--border);border-radius:12px;padding:8px 12px 2px;margin-bottom:8px;"><div style="font-weight:700;font-size:14px;">' + esc(x.label) + ' <span class="gm-derived-note">' + (x.recurrence === "once" ? "uma vez" : "por m\u00eas, " + x.months + " meses") + '</span></div>' +
            field("Fornecedor", '<select class="gm-input" id="apxIncVendor' + i + '">' + vendorOptions(x.vendor_id) + '</select>') +
            field("Custo do fornecedor ($" + (x.recurrence === "once" ? "" : " por m\u00eas") + ")", '<input class="gm-input" id="apxIncCost' + i + '" inputmode="decimal" value="' + centsInput(x.vendor_cost_cents) + '">') + '</div>';
        });
      }
    }
    h += section("1. Pacote", pk);
    if (!f.package_key) { return h; }

    // 1b. Scope (deliverables, no prices) — checked by default, uncheck what
    // doesn't apply to this client. Prints on the client-facing contract.
    var scopeCatalog = PKG_SCOPE[f.package_key] || [];
    if (scopeCatalog.length) {
      var sel = f.scope_items || [];
      var sc = scopeCatalog.map(function(x, i) {
        var checked = sel.indexOf(x.key) !== -1;
        return '<label style="display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-bottom:1px solid var(--border);">' +
          '<input type="checkbox" id="apxScope' + i + '" data-key="' + esc(x.key) + '"' + (checked ? " checked" : "") + ' onchange="ApexContract._scopeToggle(\'' + esc(x.key) + '\', this.checked)" style="width:20px;height:20px;flex:0 0 auto;margin-top:2px;">' +
          '<span><span style="font-weight:700;font-size:14px;display:block;">' + esc(x.label) + '</span><span class="gm-derived-note" style="margin:2px 0 0;">' + esc(x.desc) + '</span></span></label>';
      }).join("");
      h += section("Escopo", '<div class="gm-sheet-group" style="padding:0 2px;">' + sc + '</div>', "O que está incluído — aparece no contrato, sem valores");
    }

    // 2. Company, from the lead
    var co = field("Nome da empresa (como vai no contrato)", '<input class="gm-input" id="apxCompany" value="' + esc(f.company_name) + '">') +
      field("Cidade", '<input class="gm-input" id="apxCity" value="' + esc(f.company_city) + '" placeholder="ex: Sarasota">') +
      field("Estado", '<div id="apxStateMount"></div>');
    if (f.package_key === "start") { co += field("Segmento", '<input class="gm-input" id="apxSegment" value="' + esc(f.segment) + '" placeholder="ex: reforma">'); }
    co += '<div class="gm-field-label" style="margin:12px 0 4px;">Representantes (cada um assina)</div>';
    f.representatives.forEach(function(r, i) {
      co += '<div style="border:1px solid var(--border);border-radius:12px;padding:10px 12px 2px;margin-bottom:8px;">' +
        '<input class="gm-input" id="apxRepName' + i + '" value="' + esc(r.name) + '" placeholder="Nome completo">' +
        '<div class="gm-chip-set" style="margin-bottom:8px;">' + chip("Ele", r.gender !== "f", "ApexContract._gender(" + i + ",'m')") + chip("Ela", r.gender === "f", "ApexContract._gender(" + i + ",'f')") +
        (f.representatives.length > 1 ? '<button type="button" class="gm-choice-chip" onclick="ApexContract._repDel(' + i + ')">Remover</button>' : "") + '</div>' +
        '<input class="gm-input" id="apxRepTitle' + i + '" value="' + esc(r.title) + '" placeholder="Cargo (vazio = ' + esc(defaultTitle(r)) + ')"></div>';
    });
    co += '<button type="button" class="gm-btn-secondary" id="apxRepAdd" style="margin-top:0;" onclick="ApexContract._repAdd()">+ Representante</button>';
    if (f.representatives.length > 1) {
      co += '<label style="display:flex;gap:10px;align-items:flex-start;margin-top:14px;font-size:15px;line-height:1.35;"><input type="checkbox" id="apxAnyOne"' + (f.any_one_signs ? " checked" : "") + ' style="margin-top:4px;width:20px;height:20px;"><span><b>Basta uma assinatura</b><br>Qualquer um dos representantes pode assinar sozinho. O contrato diz isso.</span></label>';
    }
    h += section("2. Empresa", co, S.prefill && S.prefill.is_lead ? "preenchido pelo lead" : "");

    // 3. Dates
    var dt = field("Data do contrato", '<input class="gm-input" type="date" id="apxDate" value="' + esc(f.contract_date) + '">') +
      field("Início", '<input class="gm-input" type="date" id="apxStart" value="' + esc(f.start_date) + '">');
    if (f.package_key === "start") { dt += field("Término da vigência", '<input class="gm-input" type="date" id="apxEnd" value="' + esc(f.end_date || "") + '">'); }
    else { dt += '<div class="gm-derived-note">Duração: ' + PKG[f.package_key].months + ' meses. O término é calculado a partir do início.</div>'; }
    h += section("3. Datas", dt);

    // 4. Add-ons (vendor services). The client sees the service, never its cost.
    var ad = "";
    var picked = {};
    f.addons.forEach(function(a) { if (a.key) { picked[a.key] = true; } });
    ad += field("Servi\u00e7os (marque quantos o cliente levar)", '<div class="gm-chip-set" style="margin:4px 0 10px;">' +
      addonServices(f.package_key).map(function(sv) { return chip(esc(sv.label), !!picked[sv.key], "ApexContract._svcToggle('" + esc(sv.key) + "')"); }).join("") + '</div>');
    f.addons.forEach(function(a, i) {
      ad += '<div style="border:1px solid var(--border);border-radius:12px;padding:10px 12px 2px;margin-bottom:8px;">' +
        (a.key ? '<input type="hidden" id="apxAddVendor' + i + '" value="' + esc(a.vendor_id || "") + '">' : field("Fornecedor (interno: nunca aparece no contrato)", '<select class="gm-input" id="apxAddVendor' + i + '">' + vendorOptions(a.vendor_id) + '</select>')) +
        field("Serviço (aparece no contrato)", '<input class="gm-input" id="apxAddLabel' + i + '" value="' + esc(a.label) + '" placeholder="ex: Gestão de tráfego pago">') +
        field("Descrição (aparece no contrato)", '<input class="gm-input" id="apxAddDesc' + i + '" value="' + esc(a.description) + '">') +
        '<div class="gm-chip-set" style="margin:4px 0 6px;">' + chip("Mensal", a.recurrence !== "once", "ApexContract._addRec(" + i + ",'monthly')") + chip("Uma vez", a.recurrence === "once", "ApexContract._addRec(" + i + ",'once')") + '</div>' +
        field("Preço ao cliente ($" + (a.recurrence === "once" ? "" : " por mês") + ")", '<input class="gm-input" id="apxAddPrice' + i + '" inputmode="decimal" value="' + centsInput(a.client_price_cents) + '" onchange="ApexContract._reprice()">') +
        (a.recurrence === "once" ? '<input type="hidden" id="apxAddMonths' + i + '" value="1">' : field("Quantos meses", '<input class="gm-input" id="apxAddMonths' + i + '" inputmode="numeric" value="' + (a.months || 1) + '" onchange="ApexContract._reprice()">')) +
        field("Custo do fornecedor (interno, não aparece)", '<input class="gm-input" id="apxAddCost' + i + '" inputmode="decimal" value="' + centsInput(a.vendor_cost_cents) + '">') +
        '<button type="button" class="gm-choice-chip" style="margin-bottom:10px;" onclick="ApexContract._addDel(' + i + ')">Remover</button></div>';
    });
    ad += '<button type="button" class="gm-btn-secondary" style="margin-top:0;" onclick="ApexContract._addAdd()">+ Outro serviço</button>';
    h += section("4. Adicionais", ad, "somam ao total; o custo não aparece");

    // 5. Payment: always asked
    var tot = totalCents(f), sum = 0;
    f.schedule.forEach(function(s) { sum += s.amount_cents; });
    var pay = '<div class="gm-sheet-hero" style="margin-bottom:10px;"><div class="gm-sheet-hero-half" style="cursor:default;"><span class="gm-sheet-hero-body"><span class="gm-sheet-hero-label">Total do contrato</span><span class="gm-sheet-hero-value">' + money(tot) + '</span></span></div></div>' +
      '<div class="gm-chip-set">' + chip("Cartão ou Zelle", f.payment_method !== "zelle", "ApexContract._method('card_zelle')") + chip("Só Zelle", f.payment_method === "zelle", "ApexContract._method('zelle')") + '</div>' +
      field("Número de parcelas", '<input class="gm-input" id="apxCount" inputmode="numeric" value="' + (f._count || 1) + '" onchange="ApexContract._resched()">') +
      field("1º vencimento", '<input class="gm-input" type="date" id="apxFirst" value="' + esc(f._first || "") + '" onchange="ApexContract._resched()">') +
      '<div class="gm-chip-set" style="margin-bottom:8px;">' + chip("Mensal", (f._freq || 1) === 1, "ApexContract._freq(1)") + chip("Trimestral", f._freq === 3, "ApexContract._freq(3)") + '</div>' +
      '<div class="gm-sheet-group" id="apxSchedule">' + f.schedule.map(function(s, i) {
        return '<div style="display:flex;gap:8px;align-items:center;padding:8px 10px;border-bottom:1px solid var(--border);"><span style="width:34px;font-weight:700;font-size:13px;">' + (i + 1) + 'ª</span>' +
          '<input class="gm-input" style="margin:0;flex:1;min-width:0;" type="date" id="apxDue' + i + '" value="' + esc(s.due_date || "") + '">' +
          '<input class="gm-input" style="margin:0;width:120px;" inputmode="decimal" id="apxAmt' + i + '" value="' + centsInput(s.amount_cents) + '" onchange="ApexContract._sum()"></div>';
      }).join("") + '</div>' +
      '<div class="gm-derived-note" id="apxSum">' + sumNote(sum, tot) + '</div>';
    h += section("5. Pagamento", pay, "sempre perguntado ao cliente");

    // 6. Bonus + specific clause
    var bo = f.bonuses.map(function(b, i) { return '<div style="display:flex;gap:8px;"><input class="gm-input" id="apxBonus' + i + '" value="' + esc(b) + '" placeholder="ex: DISC para a esposa"><button type="button" class="gm-choice-chip" style="margin-bottom:10px;" onclick="ApexContract._bonusDel(' + i + ')">&#10005;</button></div>'; }).join("") +
      '<button type="button" class="gm-btn-secondary" style="margin-top:0;" onclick="ApexContract._bonusAdd()">+ Bônus</button>' +
      field("Cláusula específica deste cliente (opcional)", '<textarea class="gm-input" id="apxNotes" placeholder="Entra como uma cláusula própria, antes do foro.">' + esc(f.notes) + '</textarea>');
    h += section("6. Bônus e observações", bo, "sem custo para o cliente");

    // Task 5.1: the live "Falta:" list, recomputed from the in-memory
    // draft on every redraw (the server's own apxProblems check still
    // blocks sending; this is a preview as the person types, never the
    // authority).
    h += liveMissingHtml(f);
    h += '<div class="gm-warn" id="apxErr" style="margin-top:6px;"></div>' +
      (editingId ? "" : '<div class="gm-derived-note" id="apxSavedNote" style="min-height:16px;">' + esc(savedNote) + '</div>') +
      '<button data-help="admin-client-record-forms#forms#6" type="button" class="gm-btn-primary" id="apxSave" onclick="ApexContract._save()">' + (editingId ? "Salvar alterações" : "Salvar contrato") + '</button>';
    return h;
  }
  function defaultTitle(r) {
    if (F && F.package_key === "start") { return r.gender === "f" ? "Sócia Administradora" : "Sócio Administrador"; }
    return r.gender === "f" ? "Proprietária / Representante Legal" : "Proprietário / Representante Legal";
  }
  function sumNote(sum, tot) {
    if (sum === tot) { return "As parcelas somam " + money(sum) + ". Confere com o total."; }
    return '<span class="gm-warn">As parcelas somam ' + money(sum) + ", mas o total é " + money(tot) + ". Ajuste um valor ou toque em Gerar de novo.</span>" +
      ' <button data-help="admin-client-record-forms#forms#6" type="button" class="gm-choice-chip" onclick="ApexContract._resched()">Gerar de novo</button>' + balanceChip(sum, tot);
  }
  // "Equilibrar automaticamente": only the last payment moves, by the difference, and only on the click.
  // Offered only when that payment stays above zero.
  function balanceChip(sum, tot) {
    var last = ((F && F.schedule) || []).slice(-1)[0];
    if (!last || (last.amount_cents || 0) + (tot - sum) <= 0) { return ""; }
    return ' <button data-help="admin-client-record-forms#forms#6" type="button" class="gm-choice-chip" id="apxBalance" onclick="ApexContract._balance()">Equilibrar automaticamente</button>';
  }
  function redrawBuilder(scrollKeep) {
    if (!sheetEl) { return; }
    var body = sheetEl.querySelector(".gm-sheet-body"), sheet = sheetEl.querySelector(".gm-sheet");
    var top = sheet ? sheet.scrollTop : 0;
    body.innerHTML = renderBuilder();
    initStateMount();
    if (scrollKeep && sheet) { sheet.scrollTop = top; }
  }
  // D2: builds the State type-ahead into its mount every time the builder
  // redraws (the mount element is new HTML each time, like every other
  // field here — there is no persistent DOM to update in place).
  function initStateMount() {
    var mount = byId("apxStateMount");
    if (!mount || !window.ClientPlaces) { return; }
    ClientPlaces.stateOnlyControl(mount, F.company_state || null, { lang: function() { return document.body.classList.contains("lang-en"); } });
  }
  // Task 5.1: shared by an existing contract's own data and a resumed
  // draft's data -- same shape, same field defaults.
  function applyLoadedData(data) {
    F = JSON.parse(JSON.stringify(data || {}));
    F.representatives = F.representatives && F.representatives.length ? F.representatives : [{ name: "", gender: "m", title: "" }];
    F.addons = F.addons || []; F.bonuses = F.bonuses || []; F.schedule = F.schedule || []; F.included_services = F.included_services || [];
    if (!F.scope_items) { F.scope_items = (PKG_SCOPE[F.package_key] || []).map(function(x) { return x.key; }); }
    F._scopePkg = F.package_key;
    F._count = F.schedule.length || 1; F._first = (F.schedule[0] && F.schedule[0].due_date) || F.contract_date; F._freq = 1;
    if (F.schedule.length > 1) {
      var d0 = F.schedule[0].due_date, day = Number(d0.slice(8, 10));
      if (F.schedule[1].due_date === addMonths(d0, 3, day)) { F._freq = 3; }
    }
  }
  // Task 5.1: the live "Falta:" list -- a client-side mirror of the
  // server's apxProblems(d), named each missing field instead of a single
  // blocking error. Preview only; the server still has the real say.
  function liveMissingHtml(f) {
    var items = [];
    if (!f.package_key) { items.push("Pacote"); }
    if (!f.company_name) { items.push("Nome da empresa"); }
    if (!f.company_city) { items.push("Cidade da empresa"); }
    if (!f.company_state) { items.push("Estado da empresa"); }
    if (!(f.representatives || []).some(function(r) { return r.name; })) { items.push("Ao menos um representante"); }
    if (!f.contract_date) { items.push("Data do contrato"); }
    if (!f.start_date) { items.push("Data de início"); }
    if (f.package_key === "start" && !f.end_date) { items.push("Data de término"); }
    if (!f.package_price_cents) { items.push("Valor do pacote"); }
    if (!(f.schedule || []).length) { items.push("Cronograma de pagamento"); }
    var sum = 0, missingSchedule = false;
    (f.schedule || []).forEach(function(s) { sum += s.amount_cents || 0; if (!s.due_date || !s.amount_cents) { missingSchedule = true; } });
    if (missingSchedule) { items.push("Data e valor de cada parcela"); }
    if (!items.length) { return ""; }
    return '<div class="gm-sheet-section"><div class="gm-warn"><strong>Falta:</strong><ul style="margin:6px 0 0 18px;">' +
      items.map(function(t) { return '<li>' + esc(t) + '</li>'; }).join("") + '</ul></div></div>';
  }

  function openBuilder(existing, focusCode) {
    editingId = existing ? existing.id : null;
    if (existing) {
      applyLoadedData(existing.data);
      sheetOpen("Editar contrato " + esc(existing.number), renderBuilder());
      initStateMount();
      if (focusCode) { focusField(focusCode); }
      return;
    }
    // Task 5.1: a fresh "Montar contrato" first checks for an open draft of
    // THIS client and resumes it instead of starting blank.
    F = freshForm();
    draftId = null; draftVersion = 0;
    sheetOpen("Montar contrato", renderBuilder());
    initStateMount();
    draftLoad().then(function(data) {
      if (data && editingId === null && sheetEl) {
        applyLoadedData(data);
        redrawBuilder(false);
        initStateMount();
      }
    });
  }

  function save() {
    readForm();
    var err = byId("apxErr"); if (err) { err.textContent = ""; }
    var data = JSON.parse(JSON.stringify(F));
    delete data._count; delete data._first; delete data._freq; delete data._scopePkg;
    data.representatives = data.representatives.filter(function(r) { return r.name; });
    var btn = byId("apxSave"); if (btn) { btn.disabled = true; btn.textContent = "Salvando..."; }
    var p = editingId ? call(base() + "/" + editingId, "PUT", { data: data }) : call(base(), "POST", data);
    p.then(function(d) {
      return load().then(function() { openDetail(d.contract.id); });
    }).catch(function(e) {
      if (btn) { btn.disabled = false; btn.textContent = editingId ? "Salvar alterações" : "Salvar contrato"; }
      if (err) { err.textContent = e.message; }
    });
  }

  // ── the contract sheet (after saving) ─────────────────────────────────
  function find(id) { var out = null; S.list.forEach(function(c) { if (c.id === id) { out = c; } }); return out; }
  // ── "Falta completar": one row per problem, each with its own fix ─────────
  // The Worker sends problem_items ({code, text}); an older answer with only
  // the strings still draws, as rows with no code (the Editar button covers it).
  function itemsOf(c) {
    if (c.problem_items && c.problem_items.length) { return c.problem_items; }
    return (c.problems || []).map(function(t) { return { code: "", text: t }; });
  }
  // Which builder field each problem code points at (first one found wins).
  var FIELD_FOR = {
    package: ["apxPackage"], company_name: ["apxCompany"], company_city: ["apxCity"], company_state: ["apxStateMount"],
    representatives: ["apxRepName0", "apxRepAdd"], contract_date: ["apxDate"], start_date: ["apxStart"], end_date: ["apxEnd"],
    package_price: ["apxPrice", "apxPackage"], schedule_empty: ["apxCount"], schedule_incomplete: ["apxSchedule"], schedule_sum: ["apxSchedule"]
  };
  function focusField(code) {
    var ids = FIELD_FOR[code] || [], el = null;
    if (code === "schedule_incomplete" && F) {
      (F.schedule || []).forEach(function(s, i) { if (!el && (!s.due_date || !s.amount_cents)) { el = byId(!s.due_date ? "apxDue" + i : "apxAmt" + i); } });
    }
    ids.forEach(function(id) { if (!el) { el = byId(id); } });
    if (!el) { return; }
    if (el.scrollIntoView) { el.scrollIntoView({ block: "center" }); }
    var target = el.matches && el.matches("input,select,textarea,button") ? el : (el.querySelector ? el.querySelector("input,button") : null);
    if (target && target.focus) { target.focus(); }
  }
  function problemRow(c, it) {
    var h = '<div class="gm-warn apx-problem" data-code="' + esc(it.code) + '" style="font-size:14px;margin:8px 0;">';
    if (it.code === "company_state") {
      h += '<div>Falta o estado da empresa.</div><div id="apxFixStateMount"></div>' +
        '<button type="button" class="gm-btn-secondary" id="apxFixState" onclick="ApexContract._fixState(\'' + c.id + '\')">Salvar estado</button>';
    } else if (it.code === "schedule_sum" && typeof it.diff_cents === "number") {
      var gap = it.diff_cents, last = ((c.data && c.data.schedule) || []).slice(-1)[0];
      h += '<div>As parcelas somam ' + money(it.sum_cents) + ', mas o total é ' + money(it.total_cents) + '. ' +
        (gap > 0 ? "Faltam " + money(gap) : "Passam de " + money(-gap)) + '.</div>';
      if (last && (last.amount_cents || 0) + gap > 0) {
        h += '<button type="button" class="gm-btn-secondary" id="apxFixLast" onclick="ApexContract._fixLast(\'' + c.id + '\')">Equilibrar automaticamente</button>';
      }
      h += '<button type="button" class="gm-btn-secondary" onclick="ApexContract._fixEdit(\'' + c.id + '\',\'schedule_sum\')">Editar parcelas</button>';
    } else if (it.code) {
      h += '<div>' + esc(it.text) + '</div>' +
        '<button type="button" class="gm-btn-secondary" onclick="ApexContract._fixEdit(\'' + c.id + '\',\'' + esc(it.code) + '\')">Corrigir</button>';
    } else {
      h += '<div>' + esc(it.text) + '</div>';
    }
    return h + '</div>';
  }
  function problemsHtml(c) {
    var items = itemsOf(c);
    if (!items.length) { return ""; }
    return section("Falta completar", '<div class="gm-sheet-group" style="padding:10px 13px;">' + items.map(function(it) { return problemRow(c, it); }).join("") + '</div>');
  }
  function initFixState() {
    var m = byId("apxFixStateMount");
    if (!m || !window.ClientPlaces) { return; }
    ClientPlaces.stateOnlyControl(m, null, { lang: function() { return document.body.classList.contains("lang-en"); } });
  }
  // Saves a changed copy of the contract's data through the one PUT route, then
  // redraws the contract view from the server's answer (new problems list).
  function saveFix(id, change) {
    var c = find(id); if (!c) { return Promise.resolve(); }
    var data = JSON.parse(JSON.stringify(c.data || {}));
    change(data);
    return call(base() + "/" + id, "PUT", { data: data }).then(function() { return load(); }).then(function() { openDetail(id); });
  }
  // When a save, ask or sign answer carries problems, draw them as rows, not red text.
  function showProblems(id, e) {
    var c = find(id);
    if (!c || !e || !(e.problem_items || e.problems)) { return false; }
    c.problem_items = e.problem_items || (e.problems || []).map(function(t) { return { code: "", text: t }; });
    c.problems = c.problem_items.map(function(it) { return it.text; });
    openDetail(id);
    return true;
  }
  function openDetail(id) {
    var c = find(id);
    if (!c) { return; }
    var doc = c.contract || {};
    var h = '<div class="gm-sheet-hero"><div class="gm-sheet-hero-half" style="cursor:default;"><span class="gm-sheet-hero-body"><span class="gm-sheet-hero-label">Status</span><span class="gm-sheet-hero-pill">' + pill(c.status) + '</span></span></div>' +
      '<div class="gm-sheet-hero-half" style="cursor:default;"><span class="gm-sheet-hero-body"><span class="gm-sheet-hero-label">Total do contrato</span><span class="gm-sheet-hero-value">' + money(c.total_cents) + '</span>' +
      (c.vendor_cost_cents ? '<span class="gm-sheet-hero-hint">Custo de fornecedores (interno): ' + money(c.vendor_cost_cents) + '</span>' : "") + '</span></div></div>';

    var acts = '<div class="gm-est-actions">';
    if (c.status === "draft") {
      var open = itemsOf(c).length > 0;
      h += problemsHtml(c);
      acts += '<button type="button" class="gm-btn-secondary" onclick="ApexContract._edit(\'' + c.id + '\')">Editar</button>';
      acts += '<a class="gm-btn-secondary" href="' + esc(link(c, true)) + '" target="_blank" rel="noopener">Pré-visualizar</a>';
      var dis = open ? ' disabled' : "";
      if (isRafa()) { acts += '<button type="button" class="gm-btn-primary" id="apxSignOpen"' + dis + ' onclick="ApexContract._signOpen(\'' + c.id + '\')">Assinar pela Apex</button>'; }
      else { acts += '<button type="button" class="gm-btn-primary" id="apxAsk"' + dis + ' onclick="ApexContract._ask(\'' + c.id + '\')">Pedir assinatura ao Pr. Rafael</button>'; }
    } else if (c.status === "ready" || c.status === "sent" || c.status === "viewed") {
      acts += '<button data-help="admin-client-money#money#3" type="button" class="gm-btn-primary" onclick="ApexContract._sendOpen(\'' + c.id + '\')">' + (c.status === "ready" ? "Enviar ao cliente" : "Enviar de novo") + '</button>';
      acts += '<a data-help="admin-client-money#money#3" class="gm-btn-secondary" href="' + esc(link(c, true)) + '" target="_blank" rel="noopener">Ver contrato</a>';
      if (!(c.client_signatures || []).length) { acts += '<button data-help="admin-client-money#money#3" type="button" class="gm-btn-secondary" onclick="ApexContract._reopen(\'' + c.id + '\')">Editar (retira a assinatura da Apex)</button>'; }
    } else if (c.status === "signed") {
      acts += '<a class="gm-btn-secondary" href="' + esc(link(c, true)) + '" target="_blank" rel="noopener">Ver contrato assinado</a>';
      if (!c.terms_applied_at) { acts += '<button data-help="admin-client-money#money#3" type="button" class="gm-btn-primary" id="apxTerms" onclick="ApexContract._terms(\'' + c.id + '\')">Salvar condições de pagamento no cliente</button>'; }
    }
    if (c.status !== "void" && c.status !== "draft") {
      acts += '<a class="gm-btn-secondary" href="https://apex-api.farfromtimnah.workers.dev/api/public/pdf/apex-contract/' + esc(c.link.split("t=")[1]) + '" target="_blank" rel="noopener">Baixar PDF</a>';
    }
    acts += '</div>';
    if (c.status === "draft" && open) { acts += '<div class="gm-derived-note" id="apxWhyDisabled">Resolva os itens acima para continuar.</div>'; }
    acts += '<div class="gm-warn" id="apxActErr" style="margin-top:8px;"></div>';
    h += acts;

    var info = row("Programa", esc(doc.program || ""), null) +
      row("Empresa", esc(doc.company_name || ""), null) +
      row("Criado", esc(fmtWhen(c.created_at)), null, esc(c.created_by || ""));
    if (c.sent_at) { info += row("Enviado", esc(fmtWhen(c.sent_at)), null); }
    if (c.first_viewed_at) { info += row("Aberto pelo cliente", esc(fmtWhen(c.first_viewed_at)), null); }
    if (c.terms_applied_at) { info += row("Condições de pagamento", "Salvas no cliente", null, esc(fmtWhen(c.terms_applied_at))); }
    if (c.document_id) { info += row("Cópia assinada", "Em Documentos (oculta do cliente)", null); }
    if (c.status === "void") { info += row("Motivo do cancelamento", esc(c.void_reason || ""), null); }
    h += section("Contrato", '<div class="gm-sheet-group">' + info + '</div>');

    var sig = row("Apex", c.company_signature ? esc(c.company_signature.signer_name) : "", null, c.company_signature ? "Assinou " + esc(fmtWhen(c.company_signature.signed_at)) : "Aguardando");
    ((doc.signers && doc.signers.client) || []).forEach(function(s) {
      var done = null; (c.client_signatures || []).forEach(function(x) { if (x.index === s.index) { done = x; } });
      var skip = !done && doc.any_one_signs && (c.client_signatures || []).length;
      sig += row(esc(s.org), esc(done ? done.signer_name : s.name), null, done ? "Assinou " + esc(fmtWhen(done.signed_at)) : (skip ? "Não precisa assinar" : "Aguardando"));
    });
    h += section("Assinaturas", '<div class="gm-sheet-group">' + sig + '</div>');

    if (c.status !== "void" && c.status !== "signed") {
      h += '<button type="button" class="gm-btn-secondary" style="color:var(--red);" onclick="ApexContract._voidOpen(\'' + c.id + '\')">Cancelar contrato</button>';
    }
    sheetOpen("Contrato " + esc(c.number), h);
    initFixState();
  }

  function actErr(e, id) { if (id && showProblems(id, e)) { return; } var el = byId("apxActErr") || byId("apxSignErr"); if (el) { el.textContent = e.message + (e.problems ? " " + e.problems.join(" ") : ""); } }
  function after(id) { return function() { return load().then(function() { openDetail(id); }); }; }

  // Rafael signs for Apex (typed or drawn), same pad as the portal.
  var pad = { ctx: null, drew: false, drawing: false }, companyKind = "typed";
  function signOpen(id) {
    var c = find(id); if (!c) { return; }
    var who = (c.contract && c.contract.signers && c.contract.signers.company) || { name: "Rafael Prata" };
    var h = '<p class="gm-derived-note" style="margin-top:0;">Leia a pré-visualização antes de assinar. Depois de assinado, o texto fica congelado.</p>' +
      '<a class="gm-btn-secondary" style="text-align:center;text-decoration:none;" href="' + esc(link(c, true)) + '" target="_blank" rel="noopener">Pré-visualizar</a>' +
      field("Nome", '<input class="gm-input" id="apxSigName" value="' + esc(who.name) + '">') +
      '<div class="gm-chip-set">' + chip("Digitar meu nome", companyKind === "typed", "ApexContract._ckind('typed','" + id + "')") + chip("Desenhar", companyKind === "drawn", "ApexContract._ckind('drawn','" + id + "')") + '</div>' +
      (companyKind === "drawn" ? '<canvas id="apxSigCanvas" style="width:100%;height:160px;border:2px dashed var(--border);border-radius:10px;background:#fff;touch-action:none;display:block;margin-top:10px;"></canvas><button type="button" class="gm-btn-secondary" onclick="ApexContract._clear()">Limpar</button>' : "") +
      '<label style="display:flex;gap:10px;align-items:flex-start;margin-top:12px;font-size:14px;"><input type="checkbox" id="apxSigConsent" style="width:22px;height:22px;flex:0 0 auto;"><span>Assino eletronicamente este contrato em nome da APEX Business &amp; Leadership.</span></label>' +
      '<div class="gm-warn" id="apxSignErr" style="margin-top:8px;"></div><button type="button" class="gm-btn-primary" id="apxSignBtn" onclick="ApexContract._sign(\'' + id + '\')">Assinar pela Apex</button>' +
      '<button type="button" class="gm-btn-secondary" onclick="ApexContract.open(\'' + id + '\')">Voltar</button>';
    sheetOpen("Assinar pela Apex", h);
    if (companyKind === "drawn") { setupPad(); }
  }
  function setupPad() {
    var c = byId("apxSigCanvas"); if (!c) { return; }
    var ratio = window.devicePixelRatio || 1, w = c.clientWidth || 300;
    c.width = Math.round(w * ratio); c.height = Math.round(160 * ratio);
    var ctx = c.getContext("2d"); ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.lineWidth = 2.2; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#111";
    pad = { ctx: ctx, drew: false, drawing: false };
    function pos(ev) { var r = c.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; }
    c.onpointerdown = function(ev) { pad.drawing = true; pad.drew = true; var p = pos(ev); ctx.beginPath(); ctx.moveTo(p.x, p.y); ev.preventDefault(); };
    c.onpointermove = function(ev) { if (!pad.drawing) { return; } var p = pos(ev); ctx.lineTo(p.x, p.y); ctx.stroke(); ev.preventDefault(); };
    c.onpointerup = c.onpointerleave = function() { pad.drawing = false; };
  }
  function sign(id) {
    var err = byId("apxSignErr"); err.textContent = "";
    if (!byId("apxSigConsent").checked) { err.textContent = "Confirme a assinatura eletrônica."; return; }
    var body = { signer_name: byId("apxSigName").value.trim(), signature_kind: companyKind, consent: true };
    if (companyKind === "drawn") { if (!pad.drew) { err.textContent = "Desenhe a assinatura."; return; } body.signature_png = byId("apxSigCanvas").toDataURL("image/png"); }
    var b = byId("apxSignBtn"); b.disabled = true; b.textContent = "Assinando...";
    call(base() + "/" + id + "/company-sign", "POST", body).then(after(id)).catch(function(e) { b.disabled = false; b.textContent = "Assinar pela Apex"; actErr(e, id); });
  }

  // Send: WhatsApp with the link, or copy it. Either marks it sent.
  // Always re-reads the contract first: a page left open would otherwise send
  // a link that has since changed (2026-09-29, a renamed test link went out
  // dead, with no preview card).
  function sendOpen(id) {
    return load().then(function() { sendRender(id); });
  }
  function sendRender(id) {
    var c = find(id); if (!c) { return; }
    var doc = c.contract || {};
    var first = ((doc.signers && doc.signers.client) || [])[0];
    var firstName = first ? String(first.name).split(/\s+/)[0] : "";
    var msg = "Olá" + (firstName ? " " + firstName : "") + "! Segue o contrato do " + (doc.program || "programa APEX") + " para você ler e assinar pelo celular: " + (c.share_link || c.link);
    var phone = String(S.clientPhone || "").replace(/\D/g, "");
    if (phone.length === 10) { phone = "1" + phone; }
    var wa = "https://wa.me/" + (phone || "") + "?text=" + encodeURIComponent(msg);
    var h = field("Mensagem", '<textarea class="gm-input" id="apxMsg">' + esc(msg) + '</textarea>') +
      '<a class="gm-btn-primary" style="text-align:center;text-decoration:none;" id="apxWa" href="' + esc(wa) + '" target="_blank" rel="noopener" onclick="ApexContract._sent(\'' + id + '\', true)">Enviar pelo WhatsApp</a>' +
      '<button type="button" class="gm-btn-secondary" onclick="ApexContract._copy(\'' + id + '\')">Copiar link</button>' +
      '<button data-help="admin-client-money#money#3" type="button" class="gm-btn-secondary" onclick="ApexContract._linkToggle(\'' + id + '\')">' +
        (c.link_disabled_at ? '<span class="show-pt">Ativar link</span><span class="show-en">Enable link</span>' : '<span class="show-pt">Desativar link</span><span class="show-en">Disable link</span>') + '</button>' +
      (c.link_disabled_at ? '<div class="gm-derived-note" style="color:var(--red);"><span class="show-pt">O link deste contrato está desativado: o cliente não consegue abrir.</span><span class="show-en">This contract\'s link is disabled: the client cannot open it.</span></div>' : "") +
      '<div class="gm-derived-note" id="apxCopyNote"></div>' +
      (doc.signers && doc.signers.client && doc.signers.client.length > 1 ? '<div class="gm-derived-note">Os ' + doc.signers.client.length + ' representantes assinam no mesmo link, um de cada vez.</div>' : "") +
      '<button type="button" class="gm-btn-secondary" onclick="ApexContract.open(\'' + id + '\')">Voltar</button>';
    sheetOpen("Enviar ao cliente", h);
    var ta = byId("apxMsg");
    if (ta) { ta.oninput = function() { byId("apxWa").href = "https://wa.me/" + (phone || "") + "?text=" + encodeURIComponent(ta.value); }; }
  }
  function markSent(id, keepOpen) {
    return call(base() + "/" + id + "/sent", "POST", {}).then(function() { return load(); }).then(function() { if (!keepOpen) { openDetail(id); } }).catch(function(e) { console.error(e); });
  }
  function copy(id) {
    var c = find(id); if (!c) { return; }
    var note = byId("apxCopyNote");
    var done = function() { if (note) { note.textContent = "Link copiado."; } markSent(id, true); };
    var l = c.share_link || c.link;
    // Link shown in an in-page card (it used to be the browser's prompt box);
    // marking it sent still happens when the card is closed, as it did then.
    function showLink() {
      if (!askPage({ message: "Copie o link:", keep: "Fechar", field: { value: l, readonly: true }, onKeep: done })) { done(); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(l).then(done).catch(showLink); }
    else { showLink(); }
  }

  // In-page question/notice: the page's own pageDialog, else this file's own
  // card (an old cached page next to this newer script must still work).
  function askPage(o) {
    if (typeof pageDialog === "function") {
      if (pageDialog(o) !== false) { return true; }
    }
    return fallbackCard(o);
  }

  // Own minimal in-page card, used only when the page offers no pageDialog (an
  // old cached copy of the page next to this newer script). Plain inline
  // styles; Keep is focused; Escape and a tap outside mean Keep; Yes runs once.
  function fallbackCard(o) {
    var done = false;
    var ov = document.createElement("div");
    ov.setAttribute("role", "dialog");
    ov.setAttribute("aria-modal", "true");
    ov.style.cssText = "position:fixed;top:0;right:0;bottom:0;left:0;z-index:10000;background:rgba(26,26,29,0.45);display:flex;align-items:center;justify-content:center;padding:20px;";
    var box = document.createElement("div");
    box.style.cssText = "background:#fff;color:#1a1a1d;border-radius:12px;max-width:420px;width:100%;max-height:90vh;overflow-y:auto;padding:22px 24px;box-sizing:border-box;font-family:sans-serif;box-shadow:0 8px 48px rgba(26,26,29,0.22);";
    box.addEventListener("click", function(e) { e.stopPropagation(); });
    var p = document.createElement("div");
    p.style.cssText = "font-size:14px;line-height:1.5;white-space:pre-line;";
    p.textContent = o.message || "";
    box.appendChild(p);
    var input = null;
    if (o.field) {
      input = document.createElement("input");
      input.type = "text";
      input.value = o.field.value || "";
      if (o.field.readonly) { input.readOnly = true; }
      input.style.cssText = "width:100%;box-sizing:border-box;padding:10px;border:1px solid #d8d2c8;border-radius:8px;font-size:14px;margin-top:12px;";
      box.appendChild(input);
    }
    var row = document.createElement("div");
    row.style.cssText = "display:flex;flex-direction:column;gap:10px;margin-top:16px;";
    var yesBtn = null;
    var keepBtn = document.createElement("button");
    keepBtn.type = "button";
    keepBtn.textContent = o.keep || "";
    keepBtn.style.cssText = "padding:10px 16px;border-radius:7px;border:1px solid #e8e2d9;background:transparent;color:#1a1a1d;font-size:14px;cursor:pointer;";
    if (o.yes) {
      yesBtn = document.createElement("button");
      yesBtn.type = "button";
      yesBtn.textContent = o.yes;
      yesBtn.style.cssText = "padding:10px 16px;border-radius:7px;border:none;background:#C9A43A;color:#fff;font-size:14px;font-weight:600;cursor:pointer;";
      row.appendChild(yesBtn);
    }
    row.appendChild(keepBtn);
    box.appendChild(row);
    ov.appendChild(box);
    function finish(isYes) {
      if (done) { return; }
      done = true;
      document.removeEventListener("keydown", onKey, true);
      if (ov.parentNode) { ov.parentNode.removeChild(ov); }
      if (isYes) { if (o.onYes) { o.onYes(input ? input.value : ""); } }
      else if (o.onKeep) { o.onKeep(); }
    }
    function onKey(e) {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); }
    }
    if (yesBtn) { yesBtn.addEventListener("click", function() { finish(true); }); }
    keepBtn.addEventListener("click", function() { finish(false); });
    ov.addEventListener("click", function(e) { if (e.target === ov) { finish(false); } });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(ov);
    if (input) { input.focus(); } else { keepBtn.focus(); }
    return true;
  }


  // Customer link control: switch the contract's public link off and on.
  // Disabling replaces the contract's address for good.
  function linkEn() { return window.apexIsEn ? window.apexIsEn() : (document.body && document.body.classList.contains("lang-en")); }
  function linkToggle(id) {
    var c = find(id); if (!c) { return; }
    var disable = !c.link_disabled_at;
    var msg = disable
      ? (linkEn() ? "Disable this contract's link?\n\nWhile it is disabled, anyone who opens the link sees that it is not valid and cannot read or sign.\n\nThe contract's old address stops working for good. If you enable it again, send the link to the client again."
                  : "Desativar o link deste contrato?\n\nEnquanto estiver desativado, quem abrir o link vê que ele não é válido e não consegue ler nem assinar.\n\nO endereço antigo do contrato deixa de funcionar para sempre. Se você ativar de novo, envie o link outra vez ao cliente.")
      : (linkEn() ? "Enable this contract's link?\n\nThe contract opens again, at a new address. Send the link to the client again."
                  : "Ativar o link deste contrato?\n\nO contrato volta a abrir, em um endereço novo. Envie o link outra vez ao cliente.");
    var en = linkEn();
    askPage({
      message: msg,
      yes: disable ? (en ? "Yes, disable the link" : "Sim, desativar o link") : (en ? "Yes, enable the link" : "Sim, ativar o link"),
      keep: disable ? (en ? "Keep the link on" : "Manter o link ativo") : (en ? "Keep the link off" : "Manter o link desativado"),
      onYes: function() {
        call(base() + "/" + id + "/" + (disable ? "disable-link" : "enable-link"), "POST", {})
          .then(function() { return load(); })
          .then(function() { sendRender(id); })
          .catch(actErr);
      }
    });
  }

  function voidOpen(id) {
    sheetOpen("Cancelar contrato", field("Motivo", '<input class="gm-input" id="apxVoidReason" placeholder="ex: cliente escolheu outro pacote">') +
      '<p class="gm-derived-note">O link do cliente passa a dizer que o contrato foi cancelado. Nada é apagado.</p>' +
      '<div class="gm-warn" id="apxActErr"></div><button type="button" class="gm-btn-primary" onclick="ApexContract._void(\'' + id + '\')">Cancelar contrato</button>' +
      '<button type="button" class="gm-btn-secondary" onclick="ApexContract.open(\'' + id + '\')">Voltar</button>');
  }

  // ── public surface ────────────────────────────────────────────────────
  window.ApexContract = {
    init: function(opts) { API = opts.api; },
    // Draws the list + "Montar contrato" into el for this lead/client.
    mount: function(el, clientId, extra) { S.mount = el; S.clientId = clientId; if (extra && extra.phone) { S.clientPhone = extra.phone; } return load(); },
    // Opens the builder straight away (meeting prep button).
    start: function(clientId, extra) {
      S.clientId = clientId; if (extra && extra.phone) { S.clientPhone = extra.phone; }
      return load().then(function() {
        var live = S.list.filter(function(c) { return c.status !== "void"; })[0];
        if (live) { openDetail(live.id); } else { openBuilder(null); }
      });
    },
    build: function() { openBuilder(null); },
    open: function(id) { openDetail(id); },
    close: sheetClose,
    _pkg: function(k) { readForm(); if (F.package_key !== k) { applyPackage(F, k); } redrawBuilder(true); },
    _opt: function(o) { readForm(); F.pricing_option = o; applyPackage(F, "growth"); redrawBuilder(true); },
    _reprice: function() { readForm(); rebuildSchedule(F); redrawBuilder(true); },
    _resched: function() { readForm(); rebuildSchedule(F); redrawBuilder(true); },
    _freq: function(n) { readForm(); F._freq = n; rebuildSchedule(F); redrawBuilder(true); },
    _sum: function() { readForm(); var s = 0; F.schedule.forEach(function(x) { s += x.amount_cents; }); var el = byId("apxSum"); if (el) { el.innerHTML = sumNote(s, totalCents(F)); } },
    _balance: function() {
      readForm();
      var sum = 0; F.schedule.forEach(function(x) { sum += x.amount_cents; });
      var last = F.schedule[F.schedule.length - 1], gap = totalCents(F) - sum;
      if (!last || last.amount_cents + gap <= 0) { return; }
      last.amount_cents += gap; redrawBuilder(true);
    },
    _method: function(m) { readForm(); F.payment_method = m; redrawBuilder(true); },
    _gender: function(i, g) { readForm(); F.representatives[i].gender = g; redrawBuilder(true); },
    _repAdd: function() { readForm(); F.representatives.push({ name: "", gender: "m", title: "" }); redrawBuilder(true); },
    _repDel: function(i) { readForm(); F.representatives.splice(i, 1); redrawBuilder(true); },
    _scopeToggle: function(key, on) {
      readForm();
      F.scope_items = F.scope_items || [];
      var i = F.scope_items.indexOf(key);
      if (on && i === -1) { F.scope_items.push(key); }
      else if (!on && i !== -1) { F.scope_items.splice(i, 1); }
    },
    _addAdd: function() { readForm(); F.addons.push({ vendor_id: null, label: "", description: "", recurrence: "monthly", months: (PKG[F.package_key] || {}).months || 1, client_price_cents: 0, vendor_cost_cents: null }); redrawBuilder(true); },
    _svcToggle: function(key) {
      readForm();
      var at = -1;
      F.addons.forEach(function(a, i) { if (a.key === key) { at = i; } });
      if (at !== -1) { F.addons.splice(at, 1); }
      else {
        var sv = null; addonServices(F.package_key).forEach(function(x) { if (x.key === key) { sv = x; } });
        if (!sv) { return; }
        F.addons.push({ key: sv.key, vendor_id: sv.vendor_id, label: sv.label, description: "", recurrence: sv.recurrence,
          months: sv.recurrence === "once" ? 1 : ((PKG[F.package_key] || {}).months || 1), client_price_cents: 0, vendor_cost_cents: null });
      }
      rebuildSchedule(F); redrawBuilder(true);
    },
    _addDel: function(i) { readForm(); F.addons.splice(i, 1); rebuildSchedule(F); redrawBuilder(true); },
    _addRec: function(i, r) { readForm(); F.addons[i].recurrence = r; rebuildSchedule(F); redrawBuilder(true); },
    _bonusAdd: function() { readForm(); F.bonuses.push(""); redrawBuilder(true); },
    _bonusDel: function(i) { readForm(); F.bonuses.splice(i, 1); redrawBuilder(true); },
    _save: save,
    _edit: function(id) { openBuilder(find(id)); },
    _fixEdit: function(id, code) { openBuilder(find(id), code); },
    _fixState: function(id) {
      var m = byId("apxFixStateMount"), err = byId("apxActErr");
      var code = m && window.ClientPlaces ? ClientPlaces.stateOnlyRead(m).stateCode : "";
      if (!code) { if (err) { err.textContent = "Escolha o estado da lista."; } return; }
      var b = byId("apxFixState"); if (b) { b.disabled = true; b.textContent = "Salvando..."; }
      saveFix(id, function(d) { d.company_state = code; }).catch(function(e) { if (b) { b.disabled = false; b.textContent = "Salvar estado"; } actErr(e, id); });
    },
    _fixLast: function(id) {
      var c = find(id); if (!c) { return; }
      var gap = null; itemsOf(c).forEach(function(it) { if (it.code === "schedule_sum") { gap = it.diff_cents; } });
      if (typeof gap !== "number") { return; }
      var b = byId("apxFixLast"); if (b) { b.disabled = true; b.textContent = "Salvando..."; }
      saveFix(id, function(d) { var l = d.schedule[d.schedule.length - 1]; l.amount_cents = l.amount_cents + gap; }).catch(function(e) { if (b) { b.disabled = false; b.textContent = "Equilibrar automaticamente"; } actErr(e, id); });
    },
    _signOpen: function(id) { companyKind = "typed"; signOpen(id); },
    _ckind: function(k, id) { var nm = byId("apxSigName") ? byId("apxSigName").value : null; companyKind = k; signOpen(id); if (nm !== null && byId("apxSigName")) { byId("apxSigName").value = nm; } },
    _clear: function() { var c = byId("apxSigCanvas"); if (c && pad.ctx) { pad.ctx.clearRect(0, 0, c.width, c.height); pad.drew = false; } },
    _sign: sign,
    _ask: function(id) { var b = byId("apxAsk"); if (b) { b.disabled = true; } call(base() + "/" + id + "/ask-rafael", "POST", {}).then(function(d) { if (b) { b.textContent = d.pushed ? "Pedido enviado ao Pr. Rafael" : "Pedido registrado"; } }).catch(function(e) { if (b) { b.disabled = false; } actErr(e, id); }); },
    _sendOpen: sendOpen,
    _sent: function(id) { markSent(id, true); },
    _copy: copy,
    _linkToggle: linkToggle,
    _reopen: function(id) { call(base() + "/" + id, "PUT", { reopen: true }).then(function() { return load(); }).then(function() { openBuilder(find(id)); }).catch(actErr); },
    _voidOpen: voidOpen,
    _void: function(id) { var r = (byId("apxVoidReason").value || "").trim(); call(base() + "/" + id + "/void", "POST", { reason: r }).then(after(id)).catch(actErr); },
    _terms: function(id) { var b = byId("apxTerms"); if (b) { b.disabled = true; b.textContent = "Salvando..."; } call(base() + "/" + id + "/apply-terms", "POST", {}).then(after(id)).catch(function(e) { if (b) { b.disabled = false; b.textContent = "Salvar condições de pagamento no cliente"; } actErr(e); }); }
  };
})();
