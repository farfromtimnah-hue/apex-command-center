// The staff control that turns a business's access off and on (run B, phase 11),
// on the staff client page. Turning off takes two separate windows inside the
// page; turning on takes one. The server decides who may see it.
//
// apexAccessSwitchMount({ card, body, path, api(path, opts), isEn() })
// apexAccessSwitchRedraw() after the page language changes.
// The second block of this file is the staff billing screens (billing S4).
(function () {
  var TEXT = {
    en: {
      on: "Access is on.", offSince: "Access off since {date}, by Apex staff.",
      turnOff: "Turn off access", turnOn: "Turn on access",
      title: "Turn off access for this account?",
      all: "All users on this account will no longer be able to access it: owner, partners, staff and salespeople. Users affected: {n}.",
      cancel: "Cancel", next: "Continue",
      again: "Confirm once more: turn off access for {name} now.", yes: "Turn off access",
      sure: "Are you sure you want to turn access back on for {name}?", yesOn: "Turn on access",
      failed: "Could not save. Nothing changed.",
      source: "Source: {source}", srcStaff: "Apex staff", srcBilling: "billing", offBilling: "Access off since {date}, by billing.",
      keepOff: "Keep access off", keepSure: "Keep access off for {name}? A later payment will not turn it back on.", comp: "Give free access (comp)",
      offEnded: "Access off since {date}: the owner cancelled. It turns on again only if the owner restarts.", srcEnded: "subscription ended"
    },
    pt: {
      on: "Acesso ativado.", offSince: "Acesso desativado desde {date}, pela equipe Apex.",
      turnOff: "Desativar o acesso", turnOn: "Reativar o acesso",
      title: "Desativar o acesso desta conta?",
      all: "Todos os usuários desta conta não vão mais conseguir entrar: dono, sócios, equipe e vendedores. Usuários afetados: {n}.",
      cancel: "Cancelar", next: "Continuar",
      again: "Confirme mais uma vez: desativar o acesso de {name} agora.", yes: "Desativar o acesso",
      sure: "Tem certeza de que quer reativar o acesso de {name}?", yesOn: "Reativar o acesso",
      failed: "Não foi possível salvar. Nada mudou.",
      source: "Origem: {source}", srcStaff: "equipe Apex", srcBilling: "faturamento", offBilling: "Acesso desativado desde {date}, pelo faturamento.",
      keepOff: "Manter o acesso desativado", keepSure: "Manter o acesso de {name} desativado? Um pagamento futuro não vai reativá-lo.", comp: "Dar acesso grátis (cortesia)",
      offEnded: "Acesso desativado desde {date}: o dono cancelou. S\u00f3 volta se o dono reiniciar a assinatura.", srcEnded: "assinatura encerrada"
    }
  };
  // Both windows have the same height with the buttons pinned to the bottom, so
  // the bottom button of window two (Cancel) sits where Continue was.
  var CSS =
    ".apxs-overlay{position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(20,18,16,0.55);z-index:10050;display:flex;align-items:flex-end;justify-content:center;}" +
    ".apxs-box{background:#fff;color:#1a1a1d;width:100%;max-width:440px;height:390px;max-height:96vh;overflow-y:auto;display:flex;flex-direction:column;border-radius:16px 16px 0 0;padding:20px 20px calc(20px + env(safe-area-inset-bottom));font-size:14px;line-height:1.5;box-sizing:border-box;}" +
    "@media (min-width:601px){.apxs-overlay{align-items:center;padding:16px;}.apxs-box{border-radius:16px;}}" +
    ".apxs-title{font-size:16px;font-weight:700;margin:0 0 10px;}" +
    ".apxs-p{margin:0 0 10px;}" +
    ".apxs-error{color:#b44040;font-weight:600;margin:0;}" +
    ".apxs-buttons{margin-top:auto;display:flex;flex-direction:column;gap:10px;}" +
    ".apxs-btn{min-height:48px;width:100%;border-radius:10px;font-family:inherit;font-size:14px;font-weight:700;cursor:pointer;background:#fff;border:1px solid #e8e2d9;color:#1a1a1d;}" +
    ".apxs-danger{background:#b44040;border-color:#b44040;color:#fff;}" +
    ".apxs-btn:disabled{opacity:0.42;cursor:not-allowed;}";

  var cfg = null;
  var state = null;
  var pushed = false;

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) { node.className = cls; }
    if (text !== undefined && text !== null) { node.textContent = text; }
    return node;
  }
  function button(label, cls, fn) {
    var b = el("button", cls, label);
    b.setAttribute("type", "button");
    b.addEventListener("click", fn);
    return b;
  }
  function words() { return TEXT[cfg.isEn() ? "en" : "pt"]; }
  function usDate(ymd) {
    var p = String(ymd || "").split("-");
    return p.length === 3 ? p[1] + "/" + p[2] + "/" + p[0] : "";
  }

  function removeWindow() {
    var old = document.getElementById("apxSwitch");
    if (old && old.parentNode) { old.parentNode.removeChild(old); }
  }
  function close() {
    removeWindow();
    if (pushed) {
      pushed = false;
      if (window.history && window.history.back) { window.history.back(); }
    }
  }
  function onBack() { pushed = false; removeWindow(); }

  function openWindow(title, lines, makeButtons, failText) {
    removeWindow();
    if (!pushed && window.history && window.history.pushState) {
      window.history.pushState({ apxSwitch: 1 }, "");
      pushed = true;
    }
    var overlay = el("div", "apxs-overlay");
    overlay.id = "apxSwitch";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.addEventListener("click", function (ev) { if (ev.target === overlay) { close(); } });
    var box = el("div", "apxs-box");
    if (title) { box.appendChild(el("div", "apxs-title", title)); }
    for (var i = 0; i < lines.length; i++) { box.appendChild(el("p", "apxs-p", lines[i])); }
    var error = el("p", "apxs-error", failText || words().failed);
    error.hidden = true;
    error.setAttribute("role", "alert");
    box.appendChild(error);
    var row = el("div", "apxs-buttons");
    var made = makeButtons(error);
    for (var j = 0; j < made.length; j++) { row.appendChild(made[j]); }
    box.appendChild(row);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
  }

  function save(off, confirmButton, error) {
    if (confirmButton.disabled) { return; }
    confirmButton.disabled = true;
    error.hidden = true;
    function fail() { error.hidden = false; confirmButton.disabled = false; }
    cfg.api(cfg.path, { method: "POST", body: { off: off, confirm: true } }).then(function (res) {
      if (!res.ok) { fail(); return; }
      return res.json().then(function (data) { state = data; close(); draw(); });
    }).catch(fail);
  }

  function offWindowOne() {
    var t = words();
    openWindow(state.name, [t.title, t.all.replace("{n}", String(state.users_affected))], function () {
      return [button(t.cancel, "apxs-btn", close), button(t.next, "apxs-btn", offWindowTwo)];
    });
  }

  function offWindowTwo() {
    var t = words();
    var cancel = button(t.cancel, "apxs-btn", close);
    openWindow("", [t.again.replace("{name}", state.name)], function (error) {
      var yes = button(t.yes, "apxs-btn apxs-danger", function () { save(true, yes, error); });
      // Off for one second, so a double tap cannot reach it.
      yes.disabled = true;
      window.setTimeout(function () { yes.disabled = false; }, 1000);
      return [yes, cancel];
    });
    cancel.focus();
  }

  function onWindow() {
    var t = words();
    openWindow(state.name, [t.sure.replace("{name}", state.name)], function (error) {
      var yes = button(t.yesOn, "apxs-btn", function () { save(false, yes, error); });
      return [yes, button(t.cancel, "apxs-btn", close)];
    });
  }

  // Keep access off: a billing off becomes a staff off, so a payment never turns it back on (billing S5).
  function keepWindow() {
    var t = words();
    openWindow(state.name, [t.keepSure.replace("{name}", state.name)], function (error) {
      var yes = button(t.keepOff, "apxs-btn apxs-danger", function () { save(true, yes, error); });
      return [yes, button(t.cancel, "apxs-btn", close)];
    });
  }
  // A canceled, paused or locked business gets a comp override instead of turn on.
  function giveComp(b, error) {
    if (b.disabled) { return; }
    b.disabled = true;
    error.hidden = true;
    function fail() { error.hidden = false; b.disabled = false; }
    cfg.api("/api/billing/admin/override", { method: "POST", body: { client_id: cfg.clientId, override: "comp" } }).then(function (res) {
      if (!res.ok) { fail(); return; }
      return cfg.api(cfg.path).then(function (r2) {
        return r2.json().then(function (data) { state = data; draw(); if (window.apexBillingPanelReload) { window.apexBillingPanelReload(); } });
      });
    }).catch(fail);
  }

  function draw() {
    if (!cfg || !state) { return; }
    var t = words();
    var body = cfg.body;
    body.textContent = "";
    var billingOff = state.off && state.source === "billing";
    var endedOff = state.off && state.source === "ended";
    body.appendChild(el("p", "apxs-p", state.off ? (endedOff ? t.offEnded : (billingOff ? t.offBilling : t.offSince)).replace("{date}", usDate(state.off_date)) : t.on));
    if (state.off) { body.appendChild(el("p", "apxs-p", t.source.replace("{source}", endedOff ? t.srcEnded : (billingOff ? t.srcBilling : t.srcStaff)))); }
    if (endedOff) {
      // No turn on for an ended business: only a restart or a payment brings it back.
    } else if (billingOff && state.offer_comp && cfg.clientId) {
      var compError = el("p", "apxs-error", t.failed);
      compError.hidden = true;
      compError.setAttribute("role", "alert");
      var comp = button(t.comp, "apxs-btn", function () { giveComp(comp, compError); });
      body.appendChild(comp);
      body.appendChild(compError);
    } else {
      body.appendChild(button(state.off ? t.turnOn : t.turnOff, "apxs-btn" + (state.off ? "" : " apxs-danger"), state.off ? onWindow : offWindowOne));
    }
    if ((billingOff || endedOff) && state.offer_keep_off) { body.appendChild(button(t.keepOff, "apxs-btn", keepWindow)); }
  }

  function addSwitchStyle() {
    if (!document.getElementById("apxsStyle")) {
      var s = el("style", "", CSS);
      s.id = "apxsStyle";
      (document.head || document.body).appendChild(s);
    }
    if (window.addEventListener) { window.addEventListener("popstate", onBack); }
  }

  // The same two windows as turning access off, for another action that cannot be taken back.
  // o: { en, title, lines, again, yes, failed, run() -> Promise<boolean> }
  window.apexTwoStepConfirm = function (o) {
    var t = TEXT[o.en ? "en" : "pt"];
    addSwitchStyle();
    function two() {
      var cancel = button(t.cancel, "apxs-btn", close);
      openWindow("", [o.again], function (error) {
        var yes = button(o.yes, "apxs-btn apxs-danger", function () {
          if (yes.disabled) { return; }
          yes.disabled = true;
          error.hidden = true;
          o.run().then(function (done) {
            if (done) { close(); return; }
            error.hidden = false;
            yes.disabled = false;
          });
        });
        // Off for one second, so a double tap cannot reach it.
        yes.disabled = true;
        window.setTimeout(function () { yes.disabled = false; }, 1000);
        return [yes, cancel];
      }, o.failed);
      cancel.focus();
    }
    openWindow(o.title, o.lines, function () {
      return [button(t.cancel, "apxs-btn", close), button(t.next, "apxs-btn", two)];
    }, o.failed);
  };

  window.apexAccessSwitchMount = function (o) {
    cfg = o;
    state = null;
    addSwitchStyle();
    return cfg.api(cfg.path).then(function (res) {
      if (!res.ok) { cfg.card.hidden = true; return; }
      return res.json().then(function (data) { state = data; cfg.card.hidden = false; draw(); });
    }).catch(function () { cfg.card.hidden = true; });
  };
  window.apexAccessSwitchRedraw = function () { removeWindow(); draw(); };
})();

// Staff screens for Apex billing (phase S4): the "Needs contact" list on the
// Business System side of the clients page, and the billing panel on one
// business. Built with createElement and textContent only (nothing from the
// server is read as HTML). The server decides who may see anything.
//
// apexNeedsContactMount({ card, body, api(path, opts), isEn() })
// apexBillingPanelMount({ card, body, clientId, api(path, opts), isEn() })
// apexBillingAdminRedraw() after the page language changes.
(function () {
  var TEXT = {
    en: {
      needs: "Needs contact", none: "Nobody needs contact.", setupH: "Paid, sign in not set up", paidAt: "Paid", nameK: "Name", emailK: "Email", linkBtn: "Copy setup link", linkDone: "Link copied. Send it to them.", linkShow: "Copy the link below and send it to them.", kind: "Kind", business: "Business", phone: "Phone", since: "Since", contacted: "Contacted",
      contactedBtn: "Contacted", failed: "Could not save. Nothing changed.",
      billing: "Billing", source: "Source", status: "Status", plan: "Plan", noSub: "No subscription",
      renews: "Renews on", endsOn: "Ends on", cancelOn: "Cancel scheduled for", pastDue: "Past due since", endedOn: "Ended on",
      recordsUntil: "Records kept until", picturesUntil: "Pictures kept until", access: "Access", accessOn: "On", accessOff: "Off",
      override: "Access override", overrideNone: "None", overrideComp: "Comp (free access)", overrideLock: "Lock (access off)",
      until: "Until", note: "Note", save: "Save", setBy: "Set by", payLink: "Payment link", pickPlan: "Choose a plan", makeLink: "Create payment link",
      copy: "Copy link", copied: "Copied", copyFailed: "It could not be copied.", noBilling: "No billing record for this business."
    },
    pt: {
      needs: "Precisa de contato", none: "Ninguém precisa de contato.", setupH: "Pagou e não criou o acesso", paidAt: "Pagou", nameK: "Nome", emailK: "E-mail", linkBtn: "Copiar o link de acesso", linkDone: "Link copiado. Envie para a pessoa.", linkShow: "Copie o link abaixo e envie para a pessoa.", kind: "Tipo", business: "Empresa", phone: "Telefone", since: "Desde", contacted: "Contato",
      contactedBtn: "Contatado", failed: "Não foi possível salvar. Nada mudou.",
      billing: "Faturamento", source: "Origem", status: "Situação", plan: "Plano", noSub: "Sem assinatura",
      renews: "Renova em", endsOn: "Termina em", cancelOn: "Cancelamento agendado para", pastDue: "Em atraso desde", endedOn: "Encerrada em",
      recordsUntil: "Registros guardados até", picturesUntil: "Fotos guardadas até", access: "Acesso", accessOn: "Ativado", accessOff: "Desativado",
      override: "Exceção de acesso", overrideNone: "Nenhuma", overrideComp: "Cortesia (acesso grátis)", overrideLock: "Bloqueio (acesso desativado)",
      until: "Até", note: "Observação", save: "Salvar", setBy: "Definido por", payLink: "Link de pagamento", pickPlan: "Escolha um plano", makeLink: "Criar link de pagamento",
      copy: "Copiar link", copied: "Copiado", copyFailed: "Não foi possível copiar.", noBilling: "Esta empresa não tem registro de faturamento."
    }
  };
  var KINDS = {
    signup_unfinished: ["Sign up not finished", "Cadastro não concluído"], paid_no_account: ["Paid, no account", "Pagou, sem conta"],
    duplicate_phone: ["Phone already used", "Telefone já usado"], wants_convert: ["Wants to convert", "Quer converter"],
    cancel_clicked: ["Clicked cancel", "Clicou em cancelar"], cancel_not_finished: ["Cancel not finished", "Cancelamento não concluído"],
    cancel_scheduled: ["Cancel scheduled", "Cancelamento agendado"], cancel_reversed: ["Cancel undone", "Cancelamento desfeito"],
    canceled: ["Canceled", "Cancelada"], payment_failed: ["Payment failed", "Pagamento falhou"],
    bank_confirm_needed: ["Bank confirmation needed", "Confirmação do banco necessária"], renewal_coming: ["Renewal coming", "Renovação próxima"],
    locked: ["Locked", "Bloqueada"], recovered: ["Recovered", "Recuperada"], refund: ["Refund", "Reembolso"], dispute: ["Dispute", "Disputa"],
    fraud_warning: ["Fraud warning", "Alerta de fraude"], sync_mismatch: ["Sync mismatch", "Divergência de sincronização"],
    portal_failed: ["Payment page failed", "Página de pagamento falhou"], deletion_scheduled: ["Deletion: charges stopped", "Exclusão: cobranças paradas"],
    deletion_stop_failed: ["Deletion: could not stop charges", "Exclusão: não foi possível parar as cobranças"],
    deletion_open_invoice: ["Deletion: overdue subscription canceled, no more charges", "Exclusão: assinatura em atraso cancelada, sem novas cobranças"],
    amount_unreadable: ["Monthly amount not read", "Valor mensal não lido"],
    apple_sandbox: ["Apple test purchase", "Compra de teste da Apple"],
    consulting_moved: ["Consulting moved to Business System", "Consultoria mudou para o Sistema para empresas"],
    consulting_paid_not_converted: ["Consulting paid, not converted", "Consultoria pagou, não convertida"]
  };
  var STATUS = {
    active: ["Active", "Ativa"], trialing: ["Trial", "Em teste"], past_due: ["Payment problem", "Problema de pagamento"], unpaid: ["Payment problem", "Problema de pagamento"],
    paused: ["Paused", "Pausada"], canceled: ["Canceled", "Cancelada"], incomplete: ["Incomplete", "Incompleta"], incomplete_expired: ["Expired", "Expirada"]
  };
  var TRADE = { cleaning: ["Cleaning", "Limpeza"], construction: ["Construction", "Construção"] };
  var INTERVAL = { month: ["monthly", "mensal"], year: ["yearly", "anual"] };
  var CSS =
    ".apxb-wrap{padding:16px 20px;font-size:14px;line-height:1.5;}" +
    ".apxb-row{display:flex;flex-wrap:wrap;gap:4px 12px;padding:10px 0;border-bottom:1px solid #e8e2d9;}" +
    ".apxb-k{flex:0 0 130px;color:#6b6660;font-size:12px;}" +
    ".apxb-v{flex:1 1 160px;font-weight:600;min-width:0;overflow-wrap:anywhere;}" +
    ".apxb-btn{min-height:44px;padding:8px 14px;border-radius:10px;font-family:inherit;font-size:14px;font-weight:700;cursor:pointer;background:#C9A43A;border:1px solid #C9A43A;color:#1a1a1d;}" +
    ".apxb-plain{background:#fff;border:1px solid #e8e2d9;}" +
    ".apxb-btn:disabled{opacity:0.42;cursor:not-allowed;}" +
    ".apxb-field{display:block;width:100%;box-sizing:border-box;min-height:44px;padding:8px 10px;margin:6px 0 10px;border:1px solid #e8e2d9;border-radius:10px;font-family:inherit;font-size:14px;}" +
    ".apxb-item{padding:6px 0 14px;border-bottom:2px solid #e8e2d9;}" +
    ".apxb-contact{display:flex;gap:8px;margin:10px 0;}.apxb-contact a{display:inline-flex;align-items:center;justify-content:center;flex:1;text-decoration:none;box-sizing:border-box;}" +
    ".apxb-label{display:block;color:#6b6660;font-size:12px;}" +
    ".apxb-h{font-size:13px;font-weight:700;margin:18px 0 4px;}" +
    ".apxb-err{color:#b44040;font-weight:600;margin:8px 0 0;}";
  var needs = null, panel = null;

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) { node.className = cls; }
    if (text !== undefined && text !== null) { node.textContent = text; }
    return node;
  }
  function addStyle() {
    if (document.getElementById("apxbStyle")) { return; }
    var s = el("style", "", CSS);
    s.id = "apxbStyle";
    (document.head || document.body).appendChild(s);
    // The page language changes a class on the body: draw again.
    if (typeof MutationObserver === "function" && document.body) {
      new MutationObserver(function () { window.apexBillingAdminRedraw(); }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    }
  }
  function lang(cfg) { return cfg.isEn() ? 0 : 1; }
  function words(cfg) { return TEXT[cfg.isEn() ? "en" : "pt"]; }
  function pick(map, key, cfg, fallback) { return map[key] ? map[key][lang(cfg)] : (fallback || String(key || "")); }
  function button(label, cls, fn) {
    var b = el("button", "apxb-btn " + cls, label);
    b.setAttribute("type", "button");
    b.addEventListener("click", fn);
    return b;
  }
  // MM/DD/YYYY, and MM/DD/YYYY h:mm AM/PM, in Eastern time (as the rest of the app).
  function parts(iso, withTime) {
    var d = new Date(iso);
    if (!iso || isNaN(d.getTime())) { return ""; }
    var o = { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" };
    if (withTime) { o.hour = "numeric"; o.minute = "2-digit"; o.hour12 = true; }
    var s = new Intl.DateTimeFormat("en-US", o).format(d);
    return withTime ? s.replace(",", "") : s;
  }
  function phoneText(e164) {
    var s = String(e164 || "");
    var us = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(s);
    if (us) { return "+1 (" + us[1] + ") " + us[2] + "-" + us[3]; }
    var br = /^\+55(\d{2})(\d{5})(\d{4})$/.exec(s);
    if (br) { return "+55 (" + br[1] + ") " + br[2] + "-" + br[3]; }
    return s;
  }
  function row(k, v) {
    var r = el("div", "apxb-row");
    r.appendChild(el("div", "apxb-k", k));
    r.appendChild(el("div", "apxb-v", v));
    return r;
  }

  // ---- Needs contact -----------------------------------------------------------
  // Call and WhatsApp, as on a lead (gm.js gmContactButtonsHtml).
  function contactButtons(phone, cfg) {
    var line = el("div", "apxb-contact");
    var call = el("a", "apxb-btn apxb-plain", cfg.isEn() ? "Call" : "Ligar");
    call.setAttribute("href", "tel:" + String(phone).replace(/[^\d+]/g, ""));
    var wa = el("a", "apxb-btn apxb-plain", "WhatsApp");
    wa.setAttribute("href", "https://wa.me/" + String(phone).replace(/\D/g, ""));
    wa.setAttribute("target", "_blank");
    wa.setAttribute("rel", "noopener");
    line.appendChild(call);
    line.appendChild(wa);
    return line;
  }
  function drawNeeds(items) {
    var cfg = needs.cfg, t = words(cfg);
    cfg.body.textContent = "";
    var wrap = el("div", "apxb-wrap");
    if (!items.length) { wrap.appendChild(el("p", "", t.none)); }
    items.forEach(function (it) {
      var r = el("div", "apxb-item");
      r.appendChild(row(t.kind, pick(KINDS, it.kind, cfg)));
      r.appendChild(row(t.business, it.business || ""));
      r.appendChild(row(t.phone, phoneText(it.phone)));
      r.appendChild(row(t.since, parts(it.created_at, true)));
      if (it.phone) { r.appendChild(contactButtons(it.phone, cfg)); }
      if (it.contacted_at) {
        r.appendChild(row(t.contacted, parts(it.contacted_at, true) + (it.contacted_by_role ? " (" + it.contacted_by_role + ")" : "")));
      } else {
        var err = el("p", "apxb-err", t.failed);
        err.hidden = true;
        err.setAttribute("role", "alert");
        var fail = function () { err.hidden = false; b.disabled = false; };
        var b = button(t.contactedBtn, "apxb-plain", function () {
          if (b.disabled) { return; }
          b.disabled = true;
          err.hidden = true;
          cfg.api("/api/billing/admin/contacted", { method: "POST", body: { id: it.id } }).then(function (res) {
            if (!res.ok) { fail(); return; }
            return loadNeeds();
          }).catch(fail);
        });
        r.appendChild(b);
        r.appendChild(err);
      }
      wrap.appendChild(r);
    });
    drawSetup(wrap, cfg, t);
    cfg.body.appendChild(wrap);
  }
  // Paid on the website and the sign in is not set up yet (pay first sign up).
  function drawSetup(wrap, cfg, t) {
    if (!needs.setup || !needs.setup.length) { return; }
    wrap.appendChild(el("div", "apxb-h", t.setupH));
    needs.setup.forEach(function (it) {
      var r = el("div", "apxb-item");
      r.appendChild(row(t.business, it.business || ""));
      r.appendChild(row(t.nameK, it.name || ""));
      r.appendChild(row(t.phone, phoneText(it.phone)));
      r.appendChild(row(t.emailK, it.email || ""));
      r.appendChild(row(t.paidAt, parts(it.paid_at, true)));
      if (it.phone) { r.appendChild(contactButtons(it.phone, cfg)); }
      var note = el("p", "", ""), field = el("input", "apxb-field"), err = el("p", "apxb-err", t.failed);
      field.setAttribute("readonly", "readonly"); field.setAttribute("aria-label", t.linkBtn);
      field.hidden = true; note.hidden = true; err.hidden = true;
      var b = button(t.linkBtn, "apxb-plain", function () {
        b.disabled = true; err.hidden = true;
        cfg.api("/api/billing/admin/setup-link", { method: "POST", body: { signup_id: it.signup_id } }).then(function (res) {
          if (!res.ok) { throw new Error("link"); }
          return res.json();
        }).then(function (data) {
          b.disabled = false; field.value = data.url; field.hidden = false; note.hidden = false; note.textContent = t.linkShow;
          if (navigator.clipboard) { navigator.clipboard.writeText(data.url).then(function () { note.textContent = t.linkDone; }, function () {}); }
        }).catch(function () { b.disabled = false; err.hidden = false; });
      });
      r.appendChild(b); r.appendChild(note); r.appendChild(field); r.appendChild(err);
      wrap.appendChild(r);
    });
  }
  function loadNeeds() {
    var cfg = needs.cfg;
    return cfg.api("/api/billing/admin/needs-contact").then(function (res) {
      if (!res.ok) { cfg.card.hidden = true; return; }
      return res.json().then(function (data) {
        needs.items = data.items || []; cfg.card.hidden = false; drawNeeds(needs.items);
        // The list of unfinished sign ups is added when it answers; the card does not wait for it.
        return cfg.api("/api/billing/admin/setup-pending").then(function (r2) {
          if (!r2.ok) { return; }
          return r2.json().then(function (d2) { needs.setup = d2.items || []; drawNeeds(needs.items); });
        }).catch(function () {});
      });
    }).catch(function () { cfg.card.hidden = true; });
  }
  window.apexNeedsContactMount = function (cfg) {
    addStyle();
    needs = { cfg: cfg, items: [] };
    return loadNeeds();
  };

  // ---- The billing panel on one business ------------------------------------------
  function planLabel(p, cfg) {
    if (!p.plan_key) { return ""; }
    return (p.trade ? pick(TRADE, p.trade, cfg) : p.plan_key) + (String(p.plan_key).indexOf("starter_") === 0 ? " Starter" : "") + (p.interval ? ", " + pick(INTERVAL, p.interval, cfg) : "");
  }
  function drawPanel() {
    var cfg = panel.cfg, t = words(cfg), d = panel.data;
    cfg.body.textContent = "";
    var wrap = el("div", "apxb-wrap");
    if (!d.has_billing) { wrap.appendChild(el("p", "", t.noBilling)); }
    else {
      wrap.appendChild(row(t.source, d.source === "stripe" ? "Stripe" : (d.source === "apple" ? "Apple" : t.noSub)));
      wrap.appendChild(row(t.status, pick(STATUS, d.status, cfg, "")));
      if (d.plan_key) { wrap.appendChild(row(t.plan, planLabel(d, cfg))); }
      if (d.current_period_end && !d.cancel_at) { wrap.appendChild(row(t.renews, parts(d.current_period_end, false))); }
      if (d.cancel_at) { wrap.appendChild(row(t.cancelOn, parts(d.cancel_at, false))); }
      if (d.past_due_since) { wrap.appendChild(row(t.pastDue, parts(d.past_due_since, false))); }
      if (d.ended_at) { wrap.appendChild(row(t.endedOn, parts(d.ended_at, false))); }
      if (d.records_erase_after) { wrap.appendChild(row(t.recordsUntil, parts(d.records_erase_after, false))); }
      if (d.pictures_erase_after) { wrap.appendChild(row(t.picturesUntil, parts(d.pictures_erase_after, false))); }
    }
    wrap.appendChild(row(t.access, d.access_off ? t.accessOff : t.accessOn));
    // The override: stored here, applied by the server.
    wrap.appendChild(el("div", "apxb-h", t.override));
    var sel = el("select", "apxb-field");
    [["", t.overrideNone], ["comp", t.overrideComp], ["lock", t.overrideLock]].forEach(function (o) {
      var op = el("option", "", o[1]); op.value = o[0]; sel.appendChild(op);
    });
    sel.value = d.override || "";
    var until = el("input", "apxb-field");
    until.setAttribute("type", "date");
    until.id = "apxbUntil";
    until.value = d.override_until ? String(d.override_until).slice(0, 10) : "";
    var note = el("input", "apxb-field");
    note.setAttribute("type", "text");
    note.setAttribute("maxlength", "500");
    note.setAttribute("aria-label", t.note);
    note.setAttribute("placeholder", t.note);
    note.value = d.override_note || "";
    wrap.appendChild(sel);
    var untilLabel = el("label", "apxb-label", t.until);
    untilLabel.setAttribute("for", "apxbUntil");
    wrap.appendChild(untilLabel);
    wrap.appendChild(until);
    wrap.appendChild(note);
    if (d.override && d.override_by_role) { wrap.appendChild(row(t.setBy, d.override_by_role)); }
    var err = el("p", "apxb-err", t.failed);
    err.hidden = true;
    var save = button(t.save, "", function () {
      if (save.disabled) { return; }
      save.disabled = true; err.hidden = true;
      var body = { client_id: cfg.clientId, override: sel.value || null };
      if (sel.value) { body.until = until.value || null; body.note = note.value || null; }
      cfg.api("/api/billing/admin/override", { method: "POST", body: body }).then(function (res) {
        if (!res.ok) { err.hidden = false; save.disabled = false; return; }
        return loadPanel();
      }).catch(function () { err.hidden = false; save.disabled = false; });
    });
    wrap.appendChild(save);
    wrap.appendChild(err);
    // The payment link: the plan is chosen from the plans that are on sale.
    if ((d.plans || []).length && d.client_plan === "business_system" && (!d.has_billing || d.source === "none" || d.status === "canceled")) {
      wrap.appendChild(el("div", "apxb-h", t.payLink));
      var plan = el("select", "apxb-field");
      var first = el("option", "", t.pickPlan); first.value = ""; plan.appendChild(first);
      d.plans.forEach(function (p) {
        var op = el("option", "", planLabel(p, cfg) + (p.size ? " (" + p.size + ")" : "")); op.value = p.plan_key; plan.appendChild(op);
      });
      var linkBox = el("input", "apxb-field");
      linkBox.setAttribute("type", "text"); linkBox.setAttribute("readonly", "readonly"); linkBox.hidden = true;
      var linkErr = el("p", "apxb-err", t.failed); linkErr.hidden = true;
      var copy = button(t.copy, "apxb-plain", function () {
        // The box stays selected, so a failed copy can be done by hand.
        linkBox.focus(); if (linkBox.select) { linkBox.select(); }
        function done(ok) {
          copy.textContent = ok ? t.copied : t.copy;
          linkErr.textContent = t.copyFailed;
          linkErr.hidden = ok;
        }
        if (window.navigator && window.navigator.clipboard && window.navigator.clipboard.writeText) {
          window.navigator.clipboard.writeText(linkBox.value).then(function () { done(true); }, function () { done(false); });
        } else { done(false); }
      });
      copy.hidden = true;
      var make = button(t.makeLink, "", function () {
        if (make.disabled || !plan.value) { return; }
        make.disabled = true; linkErr.hidden = true; linkErr.textContent = t.failed;
        cfg.api("/api/billing/admin/payment-link", { method: "POST", body: { client_id: cfg.clientId, plan_key: plan.value } }).then(function (res) {
          return res.json().then(function (j) {
            make.disabled = false;
            if (!res.ok || !j.url) { linkErr.hidden = false; return; }
            linkBox.value = j.url; linkBox.hidden = false; copy.hidden = false; copy.textContent = t.copy;
          });
        }).catch(function () { make.disabled = false; linkErr.hidden = false; });
      });
      wrap.appendChild(plan);
      wrap.appendChild(make);
      wrap.appendChild(linkBox);
      wrap.appendChild(copy);
      wrap.appendChild(linkErr);
    }
    cfg.body.appendChild(wrap);
  }
  function loadPanel() {
    var cfg = panel.cfg;
    return cfg.api("/api/billing/admin/client/" + encodeURIComponent(cfg.clientId)).then(function (res) {
      if (!res.ok) { cfg.card.hidden = true; return; }
      return res.json().then(function (data) { panel.data = data; cfg.card.hidden = false; drawPanel(); });
    }).catch(function () { cfg.card.hidden = true; });
  }
  window.apexBillingPanelMount = function (cfg) {
    addStyle();
    panel = { cfg: cfg, data: null };
    return loadPanel();
  };
  window.apexBillingPanelReload = function () { if (panel) { return loadPanel(); } };
  window.apexBillingAdminRedraw = function () {
    if (needs && needs.cfg && !needs.cfg.card.hidden) { drawNeeds(needs.items); }
    if (panel && panel.data) { drawPanel(); }
  };
})();

// Runs C and D, phase 23: the developer's Deletions card for one business (the alerts
// link here). The server answers only a developer session; for anyone else it stays hidden.
// Opening it approves nothing: the one button sends the approval.
// apexDeletionsPanelMount({ card, body, clientId, api(path, opts), isEn() })
(function () {
  var T = {
    en: {
      kindCancel: "Cancelled", kindDelete: "Delete requested", due: "Due", delivered: "Warning delivered", sent: "Warning sent", notDelivered: "Warning not delivered",
      waiting: "Waiting for your approval", cannot: "This cannot be undone.", approve: "Approve this deletion", noProof: "Nothing proves the owner saw this warning.",
      last: "Last sign in: {date}.", never: "The owner has not signed in since the request.", devices: "Devices registered for notifications: {number}.",
      push: "Notification {date}: {result}.", setHold: "Set legal hold", removeHold: "Remove legal hold", recordCancel: "Record a cancellation", paidEnd: "Paid end date",
      recordRestart: "Record a restart", failed: "Could not save. Try again.", none: "No deletion is open for this business.",
      stages: { all: "Everything", pictures: "Pictures", records: "Records" }, w30: "30 day warning", w7: "7 day warning"
    },
    pt: {
      kindCancel: "Cancelada", kindDelete: "Exclus\u00e3o pedida", due: "Vence em", delivered: "Aviso entregue", sent: "Aviso enviado", notDelivered: "Aviso n\u00e3o entregue",
      waiting: "Aguardando a sua aprova\u00e7\u00e3o", cannot: "Isso n\u00e3o pode ser desfeito.", approve: "Aprovar esta exclus\u00e3o", noProof: "Nada prova que o dono viu este aviso.",
      last: "\u00daltimo acesso: {date}.", never: "O dono n\u00e3o entrou desde o pedido.", devices: "Aparelhos registrados para notifica\u00e7\u00f5es: {number}.",
      push: "Notifica\u00e7\u00e3o {date}: {result}.", setHold: "Ativar reten\u00e7\u00e3o legal", removeHold: "Remover reten\u00e7\u00e3o legal", recordCancel: "Registrar um cancelamento", paidEnd: "Fim do per\u00edodo pago",
      recordRestart: "Registrar uma reativa\u00e7\u00e3o", failed: "N\u00e3o foi poss\u00edvel salvar. Tente novamente.", none: "Nenhuma exclus\u00e3o aberta para esta empresa.",
      stages: { all: "Tudo", pictures: "Fotos", records: "Registros" }, w30: "Aviso de 30 dias", w7: "Aviso de 7 dias"
    }
  };
  function el(tag, text, css) { var n = document.createElement(tag); if (text !== undefined && text !== null) { n.textContent = text; } if (css) { n.style.cssText = css; } return n; }
  function us(ymd) { var p = String(ymd || "").slice(0, 10).split("-"); return p.length === 3 ? p[1] + "/" + p[2] + "/" + p[0] : ""; }
  function usTime(iso) {
    var d = new Date(String(iso || "").replace(" ", "T") + (/Z$|[+-]\d\d:\d\d$/.test(String(iso || "")) ? "" : "Z"));
    if (isNaN(d.getTime())) { return ""; }
    return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "numeric", minute: "2-digit", hour12: true }).format(d);
  }
  var state = null;
  function btn(label, primary, fn) {
    var b = el("button", label, "display:block;width:100%;min-height:44px;margin-top:8px;border-radius:10px;font-weight:700;cursor:pointer;" +
      (primary ? "background:#C9A43A;border:1px solid #C9A43A;color:#1a1a1d;" : "background:#fff;border:1px solid #e8e2d9;color:#1a1a1d;"));
    b.type = "button"; b.addEventListener("click", fn); return b;
  }
  // A link is off while its request is out, so a second tap sends nothing.
  function link(label, fn) {
    var a = el("button", label, "background:none;border:none;color:#6b6660;text-decoration:underline;cursor:pointer;padding:6px 0;margin-right:14px;");
    a.type = "button";
    a.addEventListener("click", function () {
      if (a.disabled) { return; }
      var sending = fn();
      if (!sending) { return; }
      a.disabled = true;
      sending.then(function () { a.disabled = false; });
    });
    return a;
  }
  // Resolves true when saved.
  function post(path, body, note, t) {
    note.hidden = true;
    return state.cfg.api(path, { method: "POST", body: body }).then(function (res) {
      if (!res.ok) { note.textContent = t.failed; note.hidden = false; return false; }
      load();
      return true;
    }).catch(function () { note.textContent = t.failed; note.hidden = false; return false; });
  }
  function draw() {
    var cfg = state.cfg, t = T[cfg.isEn() ? "en" : "pt"];
    var body = cfg.body;
    body.textContent = "";
    var wrap = el("div", null, "padding:14px 20px;");
    var note = el("p", "", "color:#b44040;font-weight:600;"); note.hidden = true;
    var items = (state.data.items || []).filter(function (x) { return x.client_id === cfg.clientId; });
    if (!items.length) { wrap.appendChild(el("p", t.none, "color:#6b6660;")); }
    items.forEach(function (it) {
      wrap.appendChild(el("p", it.business + ": " + (it.kind === "delete" ? t.kindDelete : t.kindCancel), "font-weight:700;margin:0 0 8px;"));
      it.stages.forEach(function (st) {
        wrap.appendChild(el("p", t.due + " " + us(st.date) + " (" + (t.stages[st.stage] || "") + ")", "margin:0 0 4px;"));
        var unproved = false;
        st.warnings.forEach(function (w) {
          var label = w.shown_day ? t.delivered : (w.pushes.length ? t.sent : t.notDelivered);
          if (!w.shown_day) { unproved = true; }
          wrap.appendChild(el("p", (w.kind === "7" ? t.w7 : t.w30) + " " + us(w.due) + ": " + label, "margin:0 0 2px;color:#6b6660;"));
        });
        var words = (st.block_words || []).map(function (bw) { return cfg.isEn() ? bw.en : bw.pt; }).filter(Boolean);
        if (words.length) { wrap.appendChild(el("p", words.join(" "), "margin:4px 0;color:#b44040;")); }
        if (st.blocks.indexOf("waiting_approval") !== -1 && !st.approved) {
          wrap.appendChild(el("p", t.waiting, "margin:8px 0 4px;font-weight:700;"));
          if (unproved) {
            wrap.appendChild(el("p", t.noProof, "margin:0 0 4px;"));
            wrap.appendChild(el("p", it.owner.last_sign_in ? t.last.replace("{date}", usTime(it.owner.last_sign_in)) : t.never, "margin:0 0 2px;"));
            wrap.appendChild(el("p", t.devices.replace("{number}", String(it.owner.devices)), "margin:0 0 2px;"));
            st.warnings.forEach(function (w) { w.pushes.forEach(function (p) { wrap.appendChild(el("p", t.push.replace("{date}", us(p.day)).replace("{result}", p.result || ""), "margin:0 0 2px;color:#6b6660;")); }); });
          }
          wrap.appendChild(el("p", t.cannot, "margin:8px 0 0;font-weight:700;"));
          wrap.appendChild(btn(t.approve, true, function () {
            window.apexTwoStepConfirm({ en: cfg.isEn(), title: it.business,
              lines: [t.approve + ": " + t.due + " " + us(st.date) + " (" + (t.stages[st.stage] || "") + ")", t.cannot],
              again: t.cannot, yes: t.approve, failed: t.failed,
              run: function () { return post("/api/admin/deletions/approve", { closure_id: it.closure_id, stage: st.stage, erase_date: st.date }, note, t); } });
          }));
        }
      });
      wrap.appendChild(link(it.legal_hold ? t.removeHold : t.setHold, function () { return post("/api/admin/deletions/hold", { client_id: it.client_id, on: !it.legal_hold }, note, t); }));
    });
    // Until subscriptions call these by themselves, for testing.
    var row = el("div", null, "margin-top:12px;");
    var lab = el("label", t.paidEnd + " ", "display:block;color:#6b6660;");
    var input = el("input"); input.type = "date"; lab.appendChild(input);
    row.appendChild(lab);
    row.appendChild(link(t.recordCancel, function () { return input.value ? post("/api/admin/deletions/cancel", { client_id: cfg.clientId, paid_end: input.value }, note, t) : null; }));
    row.appendChild(link(t.recordRestart, function () { return post("/api/admin/deletions/restart", { client_id: cfg.clientId }, note, t); }));
    wrap.appendChild(row);
    wrap.appendChild(note);
    body.appendChild(wrap);
  }
  function load() {
    return state.cfg.api("/api/admin/deletions").then(function (res) {
      if (!res.ok) { state.cfg.card.hidden = true; return; }
      return res.json().then(function (d) {
        // With the deletion switches off the card never shows.
        if (!d || d.available !== true || d.enabled !== true) { state.cfg.card.hidden = true; return; }
        state.data = d; state.cfg.card.hidden = false; draw();
      });
    }).catch(function () { state.cfg.card.hidden = true; });
  }
  window.apexDeletionsPanelMount = function (cfg) { state = { cfg: cfg, data: null }; return load(); };
  window.apexDeletionsPanelRedraw = function () { if (state && state.data) { draw(); } };
})();
