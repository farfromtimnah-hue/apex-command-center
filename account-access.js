// Shared by the sign in page and the client portal. Builds its own dialogs with
// createElement and textContent (nothing typed by a person is read as HTML).
//
// APEX_SUPPORT_PHONES : the two support WhatsApp numbers, written here only.
// apexAccountOffShow(data, o) : the screen for a refusal whose code is
//   "account_off" (returns false for anything else). o.lang, o.apiBase,
//   o.onSignOut(), o.onLeave() before leaving for the landing page. In the
//   iPhone app nothing links to that page, whatever the server sent.
//
// apexDeletionOpen(o) : the in app deletion request (Business System).
//   o.lang "en" or "pt"; o.isOwner; o.send(scope) returns a fetch promise;
//   o.onConsulting() when the server says this business is on the consulting
//   side (that side keeps its own WhatsApp request).
(function () {
  var TEXT = {
    en: {
      title: "Delete my account",
      owner: "Your account and your company's data will be deleted within 30 days. We confirm in writing once it is done.",
      other: "This removes your sign in, your passkeys, your devices and your phone number from Apex. Records you made for the business, such as estimates and notes, belong to the business and stay with it.",
      note: "Apex accounts are created by the consultancy, so the request is confirmed first -- no single person can erase a company's records on their own.",
      send: "Send deletion request",
      cancel: "Cancel",
      close: "Close",
      done: "Received {received}. Deletion date {due}. We will confirm in writing when it is done.",
      failed: "Could not send your request. Try again.",
      apple: "You subscribed through Apple. Apple keeps billing you until you cancel the subscription in your Apple account.",
      manage: "Manage Apple subscription"
    },
    pt: {
      title: "Excluir minha conta",
      owner: "Sua conta e os dados da sua empresa serão excluídos em até 30 dias. Confirmamos por escrito quando estiver concluído.",
      other: "Isto remove o seu acesso, as suas passkeys, os seus aparelhos e o seu número de telefone do Apex. Os registros que você fez para a empresa, como orçamentos e anotações, pertencem à empresa e continuam com ela.",
      note: "As contas do Apex são criadas pela consultoria, então o pedido passa por uma confirmação para que ninguém apague os registros de uma empresa sozinho.",
      send: "Enviar pedido de exclusão",
      cancel: "Cancelar",
      close: "Fechar",
      done: "Recebido em {received}. Data da exclusão: {due}. Vamos confirmar por escrito quando estiver concluído.",
      failed: "Não foi possível enviar o seu pedido. Tente novamente.",
      apple: "Você assinou pela Apple. A Apple continua cobrando até você cancelar a assinatura na sua conta Apple.",
      manage: "Gerenciar assinatura da Apple"
    }
  };

  var CSS =
    ".apx-overlay{position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(20,18,16,0.55);z-index:10100;display:flex;align-items:flex-end;justify-content:center;}" +
    ".apx-box{background:#fff;color:#1a1a1d;width:100%;max-width:460px;max-height:92vh;overflow-y:auto;border-radius:16px 16px 0 0;box-shadow:0 -8px 40px rgba(0,0,0,0.3);padding:18px 18px calc(18px + env(safe-area-inset-bottom));font-family:'Inter',sans-serif;font-size:14px;line-height:1.5;text-align:left;}" +
    "@media (min-width:601px){.apx-overlay{align-items:center;padding:16px;}.apx-box{border-radius:16px;}}" +
    ".apx-title{font-size:16px;font-weight:700;margin:0 0 12px;}" +
    ".apx-p{margin:0 0 12px;}" +
    ".apx-muted{margin:0 0 16px;color:#6b6660;}" +
    ".apx-error{margin:0 0 12px;color:#b44040;font-weight:600;}" +
    ".apx-btn{display:block;width:100%;box-sizing:border-box;min-height:46px;padding:11px 14px;margin-top:8px;border-radius:10px;font-family:inherit;font-size:14px;font-weight:700;text-align:center;text-decoration:none;cursor:pointer;}" +
    ".apx-main{background:#C9A43A;border:1px solid #C9A43A;color:#1a1a1d;}" +
    ".apx-plain{background:#fff;border:1px solid #e8e2d9;color:#1a1a1d;}" +
    ".apx-btn:disabled{opacity:0.42;cursor:not-allowed;}" +
    ".apx-btn[hidden]{display:none;}" +
    ".apx-link{background:none;border:none;color:#6b6660;text-decoration:underline;font-weight:500;}" +
    ".apx-billing{margin:16px;padding:16px;background:#fff;border:1px solid #e8e2d9;border-radius:12px;max-width:460px;}" +
    ".apx-locked{position:fixed;top:0;left:0;right:0;bottom:0;background:#f9f7f4;color:#1a1a1d;z-index:10000;display:flex;align-items:center;justify-content:center;padding:24px;overflow-y:auto;font-family:'Inter',sans-serif;font-size:15px;line-height:1.5;text-align:center;}" +
    ".apx-locked-box{width:100%;max-width:380px;margin:auto;}";

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) { node.className = cls; }
    if (text !== undefined && text !== null) { node.textContent = text; }
    return node;
  }

  function button(label, kind, fn) {
    var b = el("button", "apx-btn " + kind, label);
    b.setAttribute("type", "button");
    b.addEventListener("click", fn);
    return b;
  }

  function addStyle() {
    if (document.getElementById("apxStyle")) { return; }
    var s = el("style", "", CSS);
    s.id = "apxStyle";
    (document.head || document.body).appendChild(s);
  }

  function removeById(id) {
    var old = document.getElementById(id);
    if (old && old.parentNode) { old.parentNode.removeChild(old); }
  }

  // "2026-12-05" to "12/05/2026".
  function usDate(ymd) {
    var p = String(ymd || "").split("-");
    return p.length === 3 ? p[1] + "/" + p[2] + "/" + p[0] : "";
  }

  function deletionOpen(o) {
    var t = TEXT[o.lang === "en" ? "en" : "pt"];
    addStyle();
    removeById("apxDeletion");
    var overlay = el("div", "apx-overlay");
    overlay.id = "apxDeletion";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    var box = el("div", "apx-box");
    var first = el("p", "apx-p", o.isOwner ? t.owner : t.other);
    var second = el("p", "apx-muted", t.note);
    var error = el("p", "apx-error", t.failed);
    error.hidden = true;
    error.setAttribute("role", "alert");
    function close() { removeById("apxDeletion"); }
    var cancel = button(t.cancel, "apx-plain", close);
    var send = button(t.send, "apx-main", function () {
      if (send.disabled) { return; }
      send.disabled = true;
      error.hidden = true;
      function fail() { error.hidden = false; send.disabled = false; }
      o.send(o.isOwner ? "business" : "me").then(function (res) {
        return res.json().then(function (data) {
          if (!res.ok) {
            if (data && data.consulting === true && o.onConsulting) { close(); o.onConsulting(); return; }
            fail();
            return;
          }
          var received = usDate(data && data.received_date);
          var due = usDate(data && data.deletion_date);
          if (!received || !due) { fail(); return; }
          first.textContent = t.done.replace("{received}", received).replace("{due}", due);
          second.hidden = true;
          if (data.apple_billing === true) {
            // Apple's billing is not ours to stop: say so, and open Apple's own subscription screen.
            box.insertBefore(el("p", "apx-p", t.apple), cancel);
            var plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.ApexStore;
            if (plugin) {
              var manage = button(t.manage, "apx-main", function () { plugin.manageSubscriptions().catch(function (e) { console.log("manage: " + e); }); });
              box.insertBefore(manage, cancel);
              manage.click();
            }
          }
          send.hidden = true;
          cancel.textContent = t.close;
        });
      }).catch(fail);
    });
    box.appendChild(el("div", "apx-title", t.title));
    box.appendChild(first);
    box.appendChild(second);
    box.appendChild(error);
    box.appendChild(send);
    box.appendChild(cancel);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
  }

  window.apexDeletionOpen = deletionOpen;

  // WARNING: the two numbers differ by few digits. Verify the last four before
  // touching either line.
  var PHONES = { technical: "14016514117", business: "12144487559" };

  var OFF = {
    en: { bs: "This account is turned off. To turn it back on, contact support.", first: "This account is turned off.", second: "For help, contact support.", help: "Contact support", out: "Sign out", del: "Delete my account", message: "[Apex] Account turned off" },
    pt: { bs: "Esta conta est\u00e1 desativada. Para reativar, fale com o suporte.", first: "Esta conta est\u00e1 desativada.", second: "Para obter ajuda, fale com o suporte.", help: "Falar com o suporte", out: "Sair", del: "Excluir minha conta", message: "[Apex] Conta desativada" }
  };

  function whatsapp(phone, text) {
    window.open("https://wa.me/" + phone + "?text=" + encodeURIComponent(text), "_blank");
  }

  // The consulting side keeps its WhatsApp deletion request: the same words and
  // the same message as the portal's openDeleteAccount and submitDeleteAccount.
  function consultingDeletionOpen(lang, businessName) {
    var t = TEXT[lang];
    addStyle();
    removeById("apxDeletion");
    var overlay = el("div", "apx-overlay");
    overlay.id = "apxDeletion";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    var box = el("div", "apx-box");
    function close() { removeById("apxDeletion"); }
    box.appendChild(el("div", "apx-title", t.title));
    box.appendChild(el("p", "apx-p", t.owner));
    box.appendChild(el("p", "apx-muted", t.note));
    box.appendChild(button(t.send, "apx-main", function () {
      whatsapp(PHONES.technical, "Pedido de exclus\u00e3o de conta\n\nEmpresa: " + (businessName || "-") +
        "\n\nO titular pediu a exclus\u00e3o da conta e dos dados pelo aplicativo.");
      close();
    }));
    box.appendChild(button(t.cancel, "apx-plain", close));
    overlay.appendChild(box);
    document.body.appendChild(overlay);
  }


  // ---- the billing screen of the access switch (billing S5) ------------------------
  // An account that billing turned off. Web owner: what happened, Pay now, Update payment method.
  // Anyone else on the web: locked, ask the owner. The iPhone app, every role: one plain sentence,
  // no link and no pay words.
  var BS = {
    en: {
      title: "Couldn't process your last payment", sentence: "Your account is on hold because of a problem with your last payment.",
      pay: "Pay now", update: "Update payment method", help: "Contact support", out: "Sign out", del: "Delete my account",
      received: "Payment received. Please sign in again.", check: "Check again", notYet: "Not confirmed yet. Try again in a moment.",
      endedTitle: "Your subscription ended.", locked: "This account is locked. Contact the account owner.",
      native: "There is a billing problem on this account. For help, contact support.",
      fail: "Could not open the page. Try again.", message: "[Apex] Billing problem"
    },
    pt: {
      title: "N\u00e3o foi poss\u00edvel processar seu \u00faltimo pagamento", sentence: "Sua conta est\u00e1 suspensa por causa de um problema de pagamento.",
      pay: "Pagar agora", update: "Atualizar forma de pagamento", help: "Falar com o suporte", out: "Sair", del: "Excluir minha conta",
      received: "Pagamento recebido. Entre novamente.", check: "Verificar novamente", notYet: "Ainda n\u00e3o confirmado. Tente de novo em instantes.",
      endedTitle: "A sua assinatura terminou.", locked: "Esta conta est\u00e1 bloqueada. Fale com o dono da conta.",
      native: "H\u00e1 um problema de cobran\u00e7a nesta conta. Para obter ajuda, fale com o suporte.",
      fail: "N\u00e3o foi poss\u00edvel abrir a p\u00e1gina. Tente novamente.", message: "[Apex] Problema de cobran\u00e7a"
    }
  };

  // The app's subscribe screens, when the store is there. The plain locked screen below stays underneath, so anything
  // that cannot be offered leaves the person where they were before.
  function appSubscribeOver(data, o, onDelete) {
    if (!window.apexSubscribeAvailable || !window.apexSubscribeAvailable()) { return; }
    var token = typeof data.billing_token === "string" ? data.billing_token : "";
    var owner = data.billing_owner === true;
    if (owner && !token) { return; }
    window.apexSubscribeShow({
      lang: o.lang === "en" ? "en" : "pt", notOwner: !owner,
      request: function (name, body) {
        body.token = token;
        return fetch((o.apiBase || "") + "/api/billing/app/" + name, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      },
      onSignOut: function () { removeById("apxLocked"); removeById("apxDeletion"); if (o.onSignOut) { o.onSignOut(); } },
      onDelete: onDelete,
      onSupport: function () { whatsapp(PHONES.technical, BS[o.lang === "en" ? "en" : "pt"].message + (data.business_name ? ": " + data.business_name : "")); }
    });
  }

  function billingScreenShow(data, o, native) {
    var lang = o.lang === "en" ? "en" : "pt";
    var t = BS[lang];
    var name = data.business_name || "";
    addStyle();
    removeById("apxLocked");
    var screen = el("div", "apx-locked");
    screen.id = "apxLocked";
    screen.setAttribute("role", "dialog");
    screen.setAttribute("aria-modal", "true");
    var box = el("div", "apx-locked-box");
    var owner = data.billing_owner === true;
    var token = typeof data.billing_token === "string" ? data.billing_token : "";
    function support() { whatsapp(PHONES.technical, t.message + (name ? ": " + name : "")); }
    function signOut() {
      removeById("apxLocked");
      removeById("apxDeletion");
      if (o.onSignOut) { o.onSignOut(); }
    }
    function deletion() {
      deletionOpen({
        lang: lang,
        isOwner: data.deletion_owner === true,
        send: function (scope) {
          if (!data.delete_token) { return Promise.reject(new Error("no token")); }
          return fetch((o.apiBase || "") + "/api/me/deletion-request", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scope: scope, token: data.delete_token })
          });
        }
      });
    }
    if (native) {
      box.appendChild(el("p", "apx-title", t.native));
      box.appendChild(button(t.help, "apx-main", support));
      box.appendChild(button(t.out, "apx-plain", signOut));
      box.appendChild(button(t.del, "apx-link", deletion));
    } else if (!owner) {
      box.appendChild(el("p", "apx-title", t.locked));
      box.appendChild(button(t.out, "apx-plain", signOut));
    } else {
      var ended = data.billing_kind === "ended";
      var heading = el("p", "apx-title", ended ? t.endedTitle : t.title);
      box.appendChild(heading);
      var sentence = el("p", "apx-p", ended ? "" : t.sentence);
      sentence.hidden = ended;
      box.appendChild(sentence);
      var note = el("p", "apx-p", "");
      note.hidden = true;
      note.setAttribute("role", "status");
      function post(route) {
        return fetch((o.apiBase || "") + "/api/billing/locked/" + route, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: token })
        }).then(function (res) { return res.json().then(function (j) { return { ok: res.ok, json: j || {} }; }); });
      }
      var checkBtn = null;
      function open(route, b) {
        if (b.disabled) { return; }
        b.disabled = true;
        note.hidden = true;
        if (checkBtn) { checkBtn.hidden = false; }
        function fail() { note.textContent = t.fail; note.hidden = false; b.disabled = false; }
        post(route).then(function (r) {
          b.disabled = false;
          if (!r.ok || typeof r.json.url !== "string" || r.json.url.indexOf("https://") !== 0) { fail(); return; }
          window.location.href = r.json.url;
        }).catch(fail);
      }
      if (token && !ended) {
        var payBtn = button(t.pay, "apx-main", function () { open("invoice", payBtn); });
        var updBtn = button(t.update, "apx-plain", function () { open("card", updBtn); });
        box.appendChild(payBtn);
        box.appendChild(updBtn);
        checkBtn = button(t.check, "apx-plain", function () {
          if (checkBtn.disabled) { return; }
          checkBtn.disabled = true;
          post("status").then(function (r) {
            checkBtn.disabled = false;
            if (r.ok && r.json.on === true) {
              heading.textContent = t.received;
              sentence.hidden = true;
              note.hidden = true;
              [payBtn, updBtn, checkBtn, helpBtn, delBtn].forEach(function (b) { b.hidden = true; });
            } else { note.textContent = t.notYet; note.hidden = false; }
          }).catch(function () { checkBtn.disabled = false; note.textContent = t.notYet; note.hidden = false; });
        });
        checkBtn.hidden = true;
        box.appendChild(checkBtn);
      }
      box.appendChild(note);
      var helpBtn = button(t.help, "apx-main", support);
      box.appendChild(helpBtn);
      box.appendChild(button(t.out, "apx-plain", signOut));
      var delBtn = button(t.del, "apx-link", deletion);
      box.appendChild(delBtn);
    }
    screen.appendChild(box);
    document.body.appendChild(screen);
    if (native) { appSubscribeOver(data, o, deletion); }
    return true;
  }

  // A consulting owner turned off by hand, once billing is live: the subscribe screen. Web: the card page opens with a
  // single use ticket. iPhone app: the app's own subscribe screens, over the plain turned off screen.
  var BUY = {
    en: { title: "Business system", line: "Your consulting access is turned off. Your records stay with you.", go: "Subscribe", fail: "Could not open the page. Try again." },
    pt: { title: "Sistema para empresas", line: "O seu acesso de consultoria est\u00e1 desativado. Os seus registros continuam com voc\u00ea.", go: "Assinar", fail: "N\u00e3o foi poss\u00edvel abrir a p\u00e1gina. Tente novamente." }
  };
  function consultingBuyShow(data, o, native) {
    var lang = o.lang === "en" ? "en" : "pt";
    var t = OFF[lang], b = BUY[lang];
    var name = data.business_name || "";
    addStyle();
    removeById("apxLocked");
    var screen = el("div", "apx-locked");
    screen.id = "apxLocked";
    screen.setAttribute("role", "dialog");
    screen.setAttribute("aria-modal", "true");
    var box = el("div", "apx-locked-box");
    function support() { whatsapp(PHONES.business, t.message + (name ? ": " + name : "")); }
    function deletion() { consultingDeletionOpen(lang, name); }
    function signOut() {
      removeById("apxLocked");
      removeById("apxDeletion");
      if (o.onSignOut) { o.onSignOut(); }
    }
    function post(route, body) {
      body.token = data.billing_token;
      return fetch((o.apiBase || "") + "/api/billing/app/" + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    }
    var note = el("p", "apx-error", b.fail);
    note.hidden = true;
    note.setAttribute("role", "alert");
    if (native) {
      box.appendChild(el("p", "apx-title", t.first));
      box.appendChild(el("p", "apx-p", t.second));
    } else {
      box.appendChild(el("p", "apx-title", b.title));
      box.appendChild(el("p", "apx-p", b.line));
      var go = button(b.go, "apx-main", function () {
        if (go.disabled) { return; }
        go.disabled = true;
        note.hidden = true;
        function fail() { note.hidden = false; go.disabled = false; }
        // The owner's own move page, when the server gave its link.
        var move = String(data.landing_url || "");
        if (move.indexOf("https://") === 0 && move.indexOf("#m=") !== -1) {
          if (o.onLeave) { o.onLeave(); }
          window.location.href = move;
          return;
        }
        post("web-ticket", { language: lang }).then(function (res) {
          return res.json().then(function (j) {
            if (!res.ok || !j || typeof j.url !== "string" || j.url.indexOf("https://") !== 0) { fail(); return; }
            window.location.href = j.url;
          });
        }).catch(fail);
      });
      box.appendChild(go);
      box.appendChild(note);
    }
    box.appendChild(button(t.help, native ? "apx-main" : "apx-plain", support));
    box.appendChild(button(t.out, "apx-plain", signOut));
    box.appendChild(button(t.del, "apx-link", deletion));
    screen.appendChild(box);
    document.body.appendChild(screen);
    if (native && window.apexSubscribeAvailable && window.apexSubscribeAvailable()) {
      window.apexSubscribeShow({ lang: lang, consultingOff: true, request: post, onSignOut: signOut, onDelete: deletion, onSupport: support });
    }
    return true;
  }

  function accountOffShow(data, o) {
    if (!data || data.code !== "account_off") { return false; }
    o = o || {};
    var native = (typeof apexIsNative === "function") && apexIsNative();
    if (data.screen === "billing") { return billingScreenShow(data, o, native); }
    var consulting = data.screen === "consulting_off";
    if (consulting && data.can_subscribe === true && data.billing_owner === true && typeof data.billing_token === "string") {
      return consultingBuyShow(data, o, native);
    }
    var landing = String(data.landing_url || "");
    if (consulting && !native && landing.indexOf("https://") === 0) {
      if (o.onLeave) { o.onLeave(); }
      window.location.href = landing;
      return true;
    }
    var lang = o.lang === "en" ? "en" : "pt";
    var t = OFF[lang];
    var name = data.business_name || "";
    addStyle();
    removeById("apxLocked");
    var screen = el("div", "apx-locked");
    screen.id = "apxLocked";
    screen.setAttribute("role", "dialog");
    screen.setAttribute("aria-modal", "true");
    var box = el("div", "apx-locked-box");
    if (consulting) {
      box.appendChild(el("p", "apx-title", t.first));
      box.appendChild(el("p", "apx-p", t.second));
    } else {
      box.appendChild(el("p", "apx-title", t.bs));
    }
    box.appendChild(button(t.help, "apx-main", function () {
      whatsapp(consulting ? PHONES.business : PHONES.technical, t.message + (name ? ": " + name : ""));
    }));
    box.appendChild(button(t.out, "apx-plain", function () {
      removeById("apxLocked");
      removeById("apxDeletion");
      if (o.onSignOut) { o.onSignOut(); }
    }));
    box.appendChild(button(t.del, "apx-link", function () {
      if (consulting) { consultingDeletionOpen(lang, name); return; }
      deletionOpen({
        lang: lang,
        isOwner: data.deletion_owner === true,
        send: function (scope) {
          if (!data.delete_token) { return Promise.reject(new Error("no token")); }
          return fetch((o.apiBase || "") + "/api/me/deletion-request", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scope: scope, token: data.delete_token })
          });
        }
      });
    }));
    screen.appendChild(box);
    document.body.appendChild(screen);
    return true;
  }


  // ---- the owner billing card (billing S4) --------------------------------------
  // Drawn only for a Business System owner on the web. In the iPhone app it draws
  // nothing and asks for nothing: no billing button, no web address.
  var BILL = {
    en: {
      title: "Billing", plan: "Plan", status: "Status", renews: "Renews on {date}", ends: "Ends on {date}",
      scheduled: "Your subscription ends on {date}. You keep access until then.",
      manage: "Manage billing", cancel: "Cancel subscription",
      already: "Your cancellation is already set. Your access continues until {date}.",
      failed: "Could not open the page. Try again.",
      fallback: "We could not open the page. Use this link:", writeTo: "Or write to {address}."
    },
    pt: {
      title: "Faturamento", plan: "Plano", status: "Situa\u00e7\u00e3o", renews: "Renova em {date}", ends: "Termina em {date}",
      scheduled: "Sua assinatura termina em {date}. Voc\u00ea mant\u00e9m o acesso at\u00e9 l\u00e1.",
      manage: "Gerenciar faturamento", cancel: "Cancelar assinatura",
      already: "Seu cancelamento j\u00e1 est\u00e1 agendado. Seu acesso continua at\u00e9 {date}.",
      failed: "N\u00e3o foi poss\u00edvel abrir a p\u00e1gina. Tente novamente.",
      fallback: "N\u00e3o foi poss\u00edvel abrir a p\u00e1gina. Use este link:", writeTo: "Ou escreva para {address}."
    }
  };
  var BILL_STATUS = {
    en: { active: "Active", trialing: "Trial", past_due: "Payment problem", unpaid: "Payment problem", paused: "Paused", canceled: "Canceled", incomplete: "Incomplete", incomplete_expired: "Expired" },
    pt: { active: "Ativa", trialing: "Em teste", past_due: "Problema de pagamento", unpaid: "Problema de pagamento", paused: "Pausada", canceled: "Cancelada", incomplete: "Incompleta", incomplete_expired: "Expirada" }
  };
  var BILL_TRADE = { en: { cleaning: "Cleaning", construction: "Construction" }, pt: { cleaning: "Limpeza", construction: "Constru\u00e7\u00e3o" } };
  var BILL_INTERVAL = { en: { month: "monthly", year: "yearly" }, pt: { month: "mensal", year: "anual" } };
  var billState = null;

  // MM/DD/YYYY, in Eastern time like the rest of the app.
  function usDateFromIso(iso) {
    var d = new Date(iso);
    if (!iso || isNaN(d.getTime())) { return ""; }
    return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  }
  function billingCardDraw() {
    if (!billState || !billState.data) { return; }
    var o = billState.o, box = billState.box, d = billState.data;
    var lang = o.lang === "en" ? "en" : "pt";
    var t = BILL[lang];
    addStyle();
    box.textContent = "";
    box.appendChild(el("div", "apx-title", t.title));
    var plan = (BILL_TRADE[lang][d.trade] || d.plan_key || "") + (BILL_INTERVAL[lang][d.interval] ? ", " + BILL_INTERVAL[lang][d.interval] : "");
    if (plan) { box.appendChild(el("p", "apx-p", t.plan + ": " + plan)); }
    box.appendChild(el("p", "apx-p", t.status + ": " + (BILL_STATUS[lang][d.status] || "")));
    if (d.cancel_at) { box.appendChild(el("p", "apx-p", t.scheduled.replace("{date}", usDateFromIso(d.cancel_at)))); }
    else if (d.period_end) { box.appendChild(el("p", "apx-muted", t.renews.replace("{date}", usDateFromIso(d.period_end)))); }
    var note = el("p", "apx-p", "");
    note.hidden = true;
    note.setAttribute("role", "status");
    function show(text) { note.textContent = text; note.hidden = false; }
    function showFallback(j) {
      note.textContent = "";
      note.appendChild(el("span", "", t.fallback + " "));
      if (j && typeof j.login_link === "string" && j.login_link.indexOf("https://") === 0) {
        var a = el("a", "", j.login_link);
        a.setAttribute("href", j.login_link);
        a.setAttribute("rel", "noopener");
        note.appendChild(a);
      }
      if (j && j.support) { note.appendChild(el("span", "", " " + t.writeTo.replace("{address}", String(j.support)))); }
      note.hidden = false;
    }
    function go(path, b) {
      if (b.disabled) { return; }
      b.disabled = true;
      note.hidden = true;
      function fail() { show(t.failed); b.disabled = false; }
      o.api(path, { method: "POST", body: {} }).then(function (res) {
        return res.json().then(function (j) {
          if (j && j.already_scheduled === true) { show(t.already.replace("{date}", usDateFromIso(j.cancel_at))); b.disabled = false; return; }
          if (j && j.fallback === true) { showFallback(j); b.disabled = false; return; }
          if (!res.ok || !j || typeof j.url !== "string" || j.url.indexOf("https://") !== 0) { fail(); return; }
          window.location.href = j.url;
        });
      }).catch(fail);
    }
    var manage = button(t.manage, "apx-plain", function () { go("/api/billing/portal", manage); });
    var cancel = button(t.cancel, "apx-link", function () { go("/api/billing/cancel", cancel); });
    box.appendChild(manage);
    box.appendChild(cancel);
    box.appendChild(note);
    box.hidden = false;
  }
  // o: { lang, native, api(path, opts) -> Promise<Response> }
  function billingCard(box, o) {
    if (!box || !o || o.native) { return Promise.resolve(false); }
    billState = { box: box, o: o, data: null };
    box.hidden = true;
    return o.api("/api/billing/status").then(function (res) {
      if (!res.ok) { return false; }
      return res.json().then(function (j) {
        if (!j || j.has_billing !== true || j.can_manage !== true) { return false; }
        billState.data = j;
        billingCardDraw();
        return true;
      });
    }).catch(function () { return false; });
  }
  window.apexBillingCard = billingCard;
  window.apexBillingCardRerender = function (lang) {
    if (billState) { billState.o.lang = lang === "en" ? "en" : "pt"; billingCardDraw(); }
    if (endedState) { endedState.o.lang = lang === "en" ? "en" : "pt"; endedCardDraw(); }
  };


  // ---- the ended card (billing S6) ------------------------------------------------
  // The owner of a business whose subscription ended: what happened, how long the records are kept, and a
  // Restart button on the web. In the iPhone app: one plain sentence, no button and no web address.
  var END = {
    en: {
      title: "Your subscription ended.", line: "You can still view and download your records.",
      kept: "Your records are kept until {records}. Your pictures are kept until {pictures}.",
      restart: "Restart subscription", failed: "Could not open the page. Try again.",
      price: "Price: {price}.", renews: "It renews automatically every {period} until you cancel.", month: "month", year: "year",
      cancelHow: "To cancel: open Settings, then Billing, and choose Cancel subscription.",
      renewBox: "I agree that the subscription renews automatically every {period} at the price shown until I cancel. I can cancel at any time in Apex: Settings, Billing, Cancel subscription.",
      adultBox: "I confirm that I am 18 or older and that I am signing up for a business.", tick: "Tick both boxes to continue.", terms: "Terms", privacy: "Privacy"
    },
    pt: {
      title: "A sua assinatura terminou.", line: "Voc\u00ea ainda pode ver e baixar os seus registros.",
      kept: "Seus registros ficam guardados at\u00e9 {records}. Suas fotos ficam guardadas at\u00e9 {pictures}.",
      restart: "Reiniciar assinatura", failed: "N\u00e3o foi poss\u00edvel abrir a p\u00e1gina. Tente novamente.",
      price: "Pre\u00e7o: {price}.", renews: "A assinatura se renova automaticamente todo {period} at\u00e9 voc\u00ea cancelar.", month: "m\u00eas", year: "ano",
      cancelHow: "Para cancelar: abra Ajustes, depois Faturamento, e escolha Cancelar assinatura.",
      renewBox: "Concordo que a assinatura se renova automaticamente todo {period} pelo pre\u00e7o mostrado at\u00e9 eu cancelar. Posso cancelar quando quiser no Apex: Ajustes, Faturamento, Cancelar assinatura.",
      adultBox: "Confirmo que tenho 18 anos ou mais e que estou assinando para um neg\u00f3cio.", tick: "Marque as duas caixas para continuar.", terms: "Termos", privacy: "Privacidade"
    }
  };
  var endedState = null;
  function endedCardDraw() {
    if (!endedState) { return; }
    var o = endedState.o, box = endedState.box;
    var lang = o.lang === "en" ? "en" : "pt";
    var t = END[lang];
    addStyle();
    box.textContent = "";
    if (o.native) {
      box.appendChild(el("p", "apx-p", BS[lang].native));
      box.hidden = false;
      return;
    }
    var d = endedState.data || {};
    box.appendChild(el("div", "apx-title", t.title));
    box.appendChild(el("p", "apx-p", t.line));
    if (d.records_erase_after && d.pictures_erase_after) {
      box.appendChild(el("p", "apx-muted", t.kept.replace("{records}", usDateFromIso(d.records_erase_after)).replace("{pictures}", usDateFromIso(d.pictures_erase_after))));
    }
    var note = el("p", "apx-p", t.failed);
    note.hidden = true;
    note.setAttribute("role", "status");
    // Before the pay button: the price, when it renews, how to cancel, and two ticks.
    var period = d.interval === "year" ? t.year : t.month;
    if (d.price) { box.appendChild(el("p", "apx-title", t.price.replace("{price}", String(d.price)))); }
    box.appendChild(el("p", "apx-p", t.renews.replace("{period}", period)));
    box.appendChild(el("p", "apx-muted", t.cancelHow));
    if (d.refund_rule_en || d.refund_rule_pt) { box.appendChild(el("p", "apx-muted", (lang === "en" ? d.refund_rule_en : d.refund_rule_pt) || "")); }
    [[d.terms_url, t.terms], [d.privacy_url, t.privacy]].forEach(function (x) {
      if (typeof x[0] !== "string" || x[0].indexOf("https://") !== 0) { return; }
      var a = el("a", "apx-link", x[1]);
      a.setAttribute("href", x[0]);
      a.setAttribute("rel", "noopener");
      box.appendChild(a);
    });
    function tickRow(label) {
      var row = el("label", "apx-p", "");
      var input = el("input", "", "");
      input.type = "checkbox";
      row.appendChild(input);
      row.appendChild(el("span", "", " " + label));
      box.appendChild(row);
      return input;
    }
    var renewTick = tickRow(t.renewBox.replace("{period}", period));
    var adultTick = tickRow(t.adultBox);
    var go = button(t.restart, "apx-main", function () {
      if (go.disabled) { return; }
      note.hidden = true;
      if (!renewTick.checked || !adultTick.checked) { note.textContent = t.tick; note.hidden = false; return; }
      go.disabled = true;
      function fail() { note.textContent = t.failed; note.hidden = false; go.disabled = false; }
      o.api("/api/billing/restart", { method: "POST", body: { renewal_consent: true, adult_business: true } }).then(function (res) {
        return res.json().then(function (j) {
          if (!res.ok || !j || typeof j.url !== "string" || j.url.indexOf("https://") !== 0) { fail(); return; }
          window.location.href = j.url;
        });
      }).catch(fail);
    });
    box.appendChild(go);
    box.appendChild(note);
    box.hidden = false;
  }
  // o: { lang, native, api(path, opts) -> Promise<Response> }
  function endedCard(box, o) {
    if (!box || !o) { return Promise.resolve(false); }
    endedState = { box: box, o: o, data: null };
    if (o.native) {
      endedCardDraw();
      // With the store available the owner also gets the subscribe screen; without it, the one plain sentence stays.
      if (window.apexSubscribeAvailable && window.apexSubscribeAvailable()) {
        window.apexSubscribeShow({
          lang: o.lang === "en" ? "en" : "pt",
          request: function (name, body) { return o.api("/api/billing/app/" + name, { method: "POST", body: body }); },
          onSignOut: o.onSignOut, onDelete: o.onDelete
        });
      }
      return Promise.resolve(true);
    }
    return o.api("/api/billing/status").then(function (res) {
      if (!res.ok) { return false; }
      return res.json().then(function (j) { endedState.data = j || {}; endedCardDraw(); return true; });
    }).catch(function () { return false; });
  }
  window.apexEndedCard = endedCard;

  window.APEX_SUPPORT_PHONES = PHONES;
  window.apexAccountOffShow = accountOffShow;
})();
