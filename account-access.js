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
    ".apx-consent{display:flex;gap:10px;align-items:flex-start;font-size:14px;line-height:1.4;min-height:44px;margin:0 0 12px;cursor:pointer;}" +
    ".apx-consent input{width:22px;height:22px;flex:0 0 auto;margin:0;accent-color:#C9A43A;cursor:pointer;}" +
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
    var pw = null;
    var cancel = button(t.cancel, "apx-plain", close);
    var send = button(t.send, "apx-main", function () {
      if (send.disabled) { return; }
      send.disabled = true;
      error.hidden = true;
      function fail(text) { error.textContent = typeof text === "string" && text ? text : t.failed; error.hidden = false; send.disabled = false; }
      o.send(o.isOwner ? "business" : "me", pw && pw.value ? pw.value : undefined).then(function (res) {
        return res.json().then(function (data) {
          if (!res.ok) {
            if (data && data.consulting === true && o.onConsulting) { close(); o.onConsulting(); return; }
            // The same proof the owner's delete screens ask for: the password, or a new sign in.
            // The sentence is the server's own, in the person's language.
            var said = data && (o.lang === "en" ? data.error_en : data.error_pt);
            if (res.status === 403 && data && data.code === "fresh_check" && said && !pw) {
              box.insertBefore(el("p", "apx-p", said), error);
              pw = el("input", "", "");
              pw.type = "password";
              pw.setAttribute("autocomplete", "current-password");
              pw.style.cssText = "width:100%;box-sizing:border-box;min-height:44px;padding:10px;border:1px solid #e8e2d9;border-radius:10px;font-size:16px;margin-bottom:8px;";
              box.insertBefore(pw, error);
              send.disabled = false;
              if (typeof pw.focus === "function") { pw.focus(); }
              return;
            }
            if (res.status === 403 && data && (data.code === "fresh_check" || data.code === "wrong_password" || data.code === "fresh_signin") && said) { fail(said); return; }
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
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener");
      box.appendChild(a);
    });
    function tickRow(label) {
      var row = el("label", "apx-consent", "");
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

  // ---- Runs C and D, phase 23: delete my account (armed), the banner, the download ----
  // Shown only when the server says the business is armed (DELETION_ENABLED, the
  // armed list, business_system, no consulting history). Otherwise the run B dialog
  // above stays exactly as it is.
  var CL = {
    en: {
      delTitle: "Delete this business",
      step1: "Only want to stop paying? Cancel instead. We keep your records for 1 year and your pictures for 90 days after your paid month ends. You can sign in to view, download or restart.",
      cancelSub: "Cancel my subscription", cont: "Continue to delete", keep: "Keep my business",
      p1: "This closes {business} for everyone who works there and deletes its customers, estimates, contracts, invoices, payments, files and connections. The law may require your business to keep some of these records, so download your copy first. Your customers' document links will stop working when deletion is complete.",
      p2a: "We will delete everything on {date}. Until then you can stop the deletion.",
      notCharged: "You will not be charged again.", useUntil: "You can use Apex until {paid}.", after: "After that you can still sign in to download your records or stop the deletion.",
      refunds: "Refunds follow the Refund and Cancellation Policy.",
      apple: "Apple keeps billing you until you cancel. Please cancel first.", openApple: "Open Apple subscriptions",
      p3: "Apex keeps its own billing records with you, proof of this request and of the terms you agreed to, proof of text message consent, anything a legal duty or an open dispute requires, and backup copies until they expire.",
      passkey: "To confirm it is you, use your passkey.", password: "To confirm it is you, enter your password.",
      google: "To confirm it is you, sign out, sign in again, and return here.",
      warnings: "Warnings will be shown here and sent as notifications.",
      download: "Download my records", deleteOn: "Delete this business on {date}",
      received: "Received {received}. Deletion date {due}. You will get a notification when it is done.",
      meTitle: "Delete my account", meBtn: "Delete my account", cancel: "Cancel", close: "Close",
      meDone: "Your request was received on {date}. Your sign in is closed.",
      bannerDelete: "This business will be deleted on {date}.",
      bannerEnded: "Your subscription ended on {date}. You can view and download your records.",
      bannerPictures: "Pictures will be deleted on {date}.", bannerRecords: "Records will be deleted on {date}.",
      support: "Contact support", delMine: "Delete my account",
      notAvail: "This is not available yet.", failed: "Could not save. Try again.",
      noPdf: "No stored PDF", preparing: "Preparing your download. {done} of {total} files.", part: "Part {n} of {total}",
      ready: "Download ready.", notIncluded: "These files could not be included:", prepFailed: "Could not prepare the download. Try again.",
      webOnly: "To download your records, sign in at apex.resonateai.online in a web browser.",
      cancelInApp: "Cancel subscription", cancelSure: "We keep your records for 1 year and your pictures for 90 days after your paid month ends. You can sign in to view, download or restart.",
      scheduled: "Your subscription ends on {date}. You keep access until then."
    },
    pt: {
      delTitle: "Excluir esta empresa",
      step1: "Só quer parar de pagar? Cancele a assinatura. Guardamos os seus registros por 1 ano e as suas fotos por 90 dias depois do fim do mês pago. Você pode entrar para ver, baixar ou reativar.",
      cancelSub: "Cancelar minha assinatura", cont: "Continuar para excluir", keep: "Manter minha empresa",
      p1: "Isto fecha {business} para todos que trabalham nela e apaga clientes, orçamentos, contratos, faturas, pagamentos, arquivos e conexões. A lei pode exigir que a sua empresa guarde alguns desses registros, então baixe a sua cópia antes. Os links de documentos enviados aos seus clientes vão parar de funcionar quando a exclusão terminar.",
      p2a: "Vamos apagar tudo em {date}. Até lá você pode interromper a exclusão.",
      notCharged: "Você não será cobrado novamente.", useUntil: "Você pode usar o Apex até {paid}.", after: "Depois disso, ainda pode entrar para baixar os seus registros ou interromper a exclusão.",
      refunds: "Os reembolsos seguem a Política de Reembolso e Cancelamento.",
      apple: "A Apple continua cobrando até você cancelar. Cancele primeiro.", openApple: "Abrir assinaturas da Apple",
      p3: "O Apex guarda os registros de cobrança dele com você, a prova deste pedido e dos termos aceitos, a prova de consentimento para mensagens de texto, o que a lei ou uma disputa em aberto exigir, e cópias de segurança até expirarem.",
      passkey: "Para confirmar que é você, use a sua passkey.", password: "Para confirmar que é você, digite a sua senha.",
      google: "Para confirmar que é você, saia, entre de novo e volte aqui.",
      warnings: "Os avisos serão mostrados aqui e enviados como notificações.",
      download: "Baixar meus registros", deleteOn: "Excluir esta empresa em {date}",
      received: "Recebido em {received}. Data da exclusão: {due}. Você receberá uma notificação quando estiver concluído.",
      meTitle: "Excluir minha conta", meBtn: "Excluir minha conta", cancel: "Cancelar", close: "Fechar",
      meDone: "Recebemos o seu pedido em {date}. O seu acesso está fechado.",
      bannerDelete: "Esta empresa será excluída em {date}.",
      bannerEnded: "A sua assinatura terminou em {date}. Você pode ver e baixar os seus registros.",
      bannerPictures: "As fotos serão excluídas em {date}.", bannerRecords: "Os registros serão excluídos em {date}.",
      support: "Falar com o suporte", delMine: "Excluir minha conta",
      notAvail: "Isto ainda não está disponível.", failed: "Não foi possível salvar. Tente novamente.",
      noPdf: "Sem PDF salvo", preparing: "Preparando o seu download. {done} de {total} arquivos.", part: "Parte {n} de {total}",
      ready: "Download pronto.", notIncluded: "Estes arquivos não puderam ser incluídos:", prepFailed: "Não foi possível preparar o download. Tente novamente.",
      webOnly: "Para baixar os seus registros, entre em apex.resonateai.online pelo navegador.",
      cancelInApp: "Cancelar assinatura", cancelSure: "Guardamos os seus registros por 1 ano e as suas fotos por 90 dias depois do fim do mês pago. Você pode entrar para ver, baixar ou reativar.",
      scheduled: "Sua assinatura termina em {date}. Você mantém o acesso até lá."
    }
  };
  function clT(lang) { return CL[lang === "en" ? "en" : "pt"]; }
  function overlayBox(id) {
    addStyle();
    removeById(id);
    var overlay = el("div", "apx-overlay");
    overlay.id = id;
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    var box = el("div", "apx-box");
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    return box;
  }
  function errLine(box, text) {
    var e = el("p", "apx-error", text || "");
    e.hidden = true;
    e.setAttribute("role", "alert");
    box.appendChild(e);
    return e;
  }
  function readErr(res, j, t) {
    if (res.status === 409 && j && j.code === "not_available") { return t.notAvail; }
    if (j && (j.error_en || j.error_pt)) { return (t === CL.en ? j.error_en : j.error_pt) || j.error || t.failed; }
    return t.failed;
  }

  // The closure state of this session, read once per page (owner and partner only).
  var closureState = null;
  function closureLoad(o) {
    return o.api("/api/me/closure").then(function (res) {
      if (!res.ok) { return null; }
      return res.json().then(function (j) { closureState = j || null; return closureState; });
    }).catch(function () { return null; });
  }

  // ---- the banner, at the top of the page, for as long as a closure is open ----
  function bannerDraw(o) {
    removeById("apxClosureBanner");
    var s = closureState;
    if (!s || s.show !== true || !s.closure) { return; }
    var t = clT(o.lang), c = s.closure;
    addStyle();
    var bar = el("div", "apx-billing");
    bar.id = "apxClosureBanner";
    bar.setAttribute("role", "status");
    if (c.kind === "delete") {
      bar.appendChild(el("p", "apx-title", t.bannerDelete.replace("{date}", usDate(c.all_date))));
    } else {
      bar.appendChild(el("p", "apx-title", t.bannerEnded.replace("{date}", usDate(c.paid_end))));
      if (c.pictures_date) { bar.appendChild(el("p", "apx-p", t.bannerPictures.replace("{date}", usDate(c.pictures_date)))); }
      bar.appendChild(el("p", "apx-p", t.bannerRecords.replace("{date}", usDate(c.records_date))));
    }
    if (s.role === "owner") {
      bar.appendChild(button(t.download, "apx-plain", function () { downloadRecords(o); }));
      if (c.kind === "delete") {
        var keepErr = null;
        var keepFail = function () { keepErr.hidden = false; keepB.disabled = false; };
        var keepB = button(t.keep, "apx-main", function () {
          if (keepB.disabled) { return; }
          keepB.disabled = true;
          keepErr.hidden = true;
          o.api("/api/me/keep-business", { method: "POST", body: {} }).then(function (res) {
            if (!res.ok) { keepFail(); return; }
            closureLoad(o).then(function () { bannerDraw(o); });
          }).catch(keepFail);
        });
        bar.appendChild(keepB);
        keepErr = errLine(bar, t.failed);
      } else {
        bar.appendChild(button(t.support, "apx-plain", function () { whatsapp(PHONES.technical, "[Apex]"); }));
        bar.appendChild(button(t.delMine, "apx-link", function () { deleteFlow(o); }));
      }
    }
    var host = document.getElementById("appMain") || document.body;
    host.insertBefore(bar, host.firstChild);
    // The proof: the owner's own session drew it. One POST per stage shown.
    if (s.role === "owner") {
      (c.stages || []).forEach(function (st) {
        o.api("/api/me/closure/shown", { method: "POST", body: { closure_id: c.id, stage: st.stage, erase_date: st.date } }).catch(function () {});
      });
    }
  }
  function closureStart(o) {
    if (!o || o.preview) { return Promise.resolve(null); }
    return closureLoad(o).then(function (s) { bannerDraw(o); return s; });
  }

  // ---- the owner's delete (armed) and a non owner's own sign in ----
  // Returns false when the screen is not armed (the caller keeps the run B dialog).
  function deleteFlow(o) {
    var s = closureState;
    if (!s || s.armed !== true) { return false; }
    if (s.role === "owner") { ownerStep(o, s); return true; }
    if (s.role === "partner" || s.role === "other") { meFlow(o); return true; }
    return false;
  }
  function ownerStep(o, s) {
    var t = clT(o.lang);
    if (s.sub_source === "apple" && !(s.closure && s.closure.kind === "delete")) {
      var box1 = overlayBox("apxDeletion");
      box1.appendChild(el("div", "apx-title", t.delTitle));
      box1.appendChild(el("p", "apx-p", t.step1));
      box1.appendChild(button(t.cancelSub, "apx-plain", function () { openApple(); }));
      box1.appendChild(button(t.cont, "apx-main", function () { ownerStep2(o, s); }));
      box1.appendChild(button(t.keep, "apx-link", function () { removeById("apxDeletion"); }));
      return;
    }
    // Source web: there is no in page cancel yet on this screen (step 1 is hidden, see the report). Source none: straight to step 2.
    ownerStep2(o, s);
  }
  function openApple() {
    var plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.ApexStore;
    if (plugin && plugin.manageSubscriptions) { plugin.manageSubscriptions().catch(function () {}); return; }
    window.open("https://apps.apple.com/account/subscriptions/", "_blank");
  }
  function ownerStep2(o, s) {
    var t = clT(o.lang);
    var box = overlayBox("apxDeletion");
    var date = s.delete_date;
    var paid = s.paid_end;
    var biz = s.business_name || "";
    box.appendChild(el("div", "apx-title", t.delTitle));
    box.appendChild(el("p", "apx-p", t.p1.replace("{business}", biz)));
    var p2 = [t.p2a.replace("{date}", usDate(date))];
    if (paid) {
      var paidShown = paid <= date;
      if (s.sub_source === "apple") { p2.push(t.apple); } else { p2.push(t.notCharged); }
      p2.push(t.useUntil.replace("{paid}", usDate(paidShown ? paid : date)));
      if (paidShown) { p2.push(t.after); }
      if (s.sub_source !== "apple") { p2.push(t.refunds); }
    }
    box.appendChild(el("p", "apx-p", p2.join(" ")));
    if (s.sub_source === "apple") { box.appendChild(button(t.openApple, "apx-plain", openApple)); }
    box.appendChild(el("p", "apx-muted", t.p3));
    var cf = s.confirm || {};
    var needPw = !cf.fresh && cf.has_password;
    var how = el("p", "apx-p", cf.fresh ? t.passkey : (needPw ? t.password : t.google));
    box.appendChild(how);
    var pw = null;
    if (needPw) {
      pw = el("input", "", "");
      pw.type = "password";
      pw.setAttribute("autocomplete", "current-password");
      pw.style.cssText = "width:100%;box-sizing:border-box;min-height:44px;padding:10px;border:1px solid #e8e2d9;border-radius:10px;font-size:16px;margin-bottom:8px;";
      box.appendChild(pw);
    }
    box.appendChild(el("p", "apx-muted", t.warnings));
    var err = errLine(box);
    box.appendChild(button(t.download, "apx-plain", function () { downloadRecords(o); }));
    var go = button(t.deleteOn.replace("{date}", usDate(date)), "apx-main", function () {
      if (go.disabled) { return; }
      go.disabled = true;
      err.hidden = true;
      var body = {};
      if (pw && pw.value) { body.password = pw.value; }
      o.api("/api/me/delete-business", { method: "POST", body: body }).then(function (res) {
        return res.json().then(function (j) {
          if (!res.ok) { err.textContent = readErr(res, j, t); err.hidden = false; go.disabled = false; return; }
          box.textContent = "";
          box.appendChild(el("div", "apx-title", t.delTitle));
          box.appendChild(el("p", "apx-p", t.received.replace("{received}", usDate(j.received_date)).replace("{due}", usDate(j.deletion_date))));
          box.appendChild(button(t.close, "apx-plain", function () { removeById("apxDeletion"); closureLoad(o).then(function () { bannerDraw(o); }); }));
        });
      }).catch(function () { err.textContent = t.failed; err.hidden = false; go.disabled = false; });
    });
    box.appendChild(go);
    box.appendChild(button(t.keep, "apx-link", function () { removeById("apxDeletion"); }));
  }
  // A person who is not the owner (phase 17). o.otherText is the run B sentence.
  function meFlow(o) {
    var t = clT(o.lang);
    var box = overlayBox("apxDeletion");
    box.appendChild(el("div", "apx-title", t.meTitle));
    box.appendChild(el("p", "apx-p", TEXT[o.lang === "en" ? "en" : "pt"].other));
    var cf = (closureState && closureState.confirm) || {};
    var needPw = !cf.fresh && cf.has_password;
    box.appendChild(el("p", "apx-p", cf.fresh ? t.passkey : (needPw ? t.password : t.google)));
    var pw = null;
    if (needPw) {
      pw = el("input", "", "");
      pw.type = "password";
      pw.setAttribute("autocomplete", "current-password");
      pw.style.cssText = "width:100%;box-sizing:border-box;min-height:44px;padding:10px;border:1px solid #e8e2d9;border-radius:10px;font-size:16px;margin-bottom:8px;";
      box.appendChild(pw);
    }
    var err = errLine(box);
    var go = button(t.meBtn, "apx-main", function () {
      if (go.disabled) { return; }
      go.disabled = true;
      err.hidden = true;
      var body = {};
      if (pw && pw.value) { body.password = pw.value; }
      o.api("/api/me/delete", { method: "POST", body: body }).then(function (res) {
        return res.json().then(function (j) {
          if (!res.ok) { err.textContent = readErr(res, j, t); err.hidden = false; go.disabled = false; return; }
          box.textContent = "";
          box.appendChild(el("div", "apx-title", t.meTitle));
          box.appendChild(el("p", "apx-p", t.meDone.replace("{date}", usDate(j.received_date))));
          box.appendChild(button(t.close, "apx-plain", function () { removeById("apxDeletion"); if (o.onSignOut) { o.onSignOut(); } }));
        });
      }).catch(function () { err.textContent = t.failed; err.hidden = false; go.disabled = false; });
    });
    box.appendChild(go);
    box.appendChild(button(t.cancel, "apx-plain", function () { removeById("apxDeletion"); }));
  }

  // ---- the records download: one store only .zip built in the page ----
  var CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Uint32Array(256);
      for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) { c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; } CRC_TABLE[n] = c >>> 0; }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) { crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8); }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  // entries: [{ name, bytes: Uint8Array }] -> Blob (zip, method 0 = stored, no compression).
  function zipStore(entries) {
    var parts = [], central = [], offset = 0;
    var enc = new TextEncoder();
    function u16(v) { return [v & 0xFF, (v >>> 8) & 0xFF]; }
    function u32(v) { return [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF]; }
    entries.forEach(function (e) {
      var name = enc.encode(e.name);
      var crc = crc32(e.bytes);
      var head = [].concat(u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(e.bytes.length), u32(e.bytes.length), u16(name.length), u16(0));
      parts.push(new Uint8Array(head), name, e.bytes);
      central.push([].concat(u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(e.bytes.length), u32(e.bytes.length),
        u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset)), name);
      offset += head.length + name.length + e.bytes.length;
    });
    var cdSize = 0, cdParts = [];
    for (var i = 0; i < central.length; i += 2) { var h = new Uint8Array(central[i]); cdParts.push(h, central[i + 1]); cdSize += h.length + central[i + 1].length; }
    var end = new Uint8Array([].concat(u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(cdSize), u32(offset), u16(0)));
    return new Blob(parts.concat(cdParts, [end]), { type: "application/zip" });
  }
  var ZIP_PART_BYTES = 200 * 1024 * 1024;
  function downloadRecords(o) {
    var t = clT(o.lang);
    var box = overlayBox("apxDownload");
    box.appendChild(el("div", "apx-title", t.download));
    if (o.native) {
      box.appendChild(el("p", "apx-p", t.webOnly));
      box.appendChild(button(t.close, "apx-plain", function () { removeById("apxDownload"); }));
      return;
    }
    var status = el("p", "apx-p", t.preparing.replace("{done}", "0").replace("{total}", "0"));
    status.setAttribute("role", "status");
    box.appendChild(status);
    var closeB = button(t.close, "apx-plain", function () { removeById("apxDownload"); });
    box.appendChild(closeB);
    function fail() { status.textContent = t.prepFailed; }
    // Every page of files first (a large business has many), then every table page and file.
    function manifestAll() {
      return o.api("/api/me/export/manifest").then(function (res) {
        if (!res.ok) { throw new Error("manifest"); }
        return res.json();
      }).then(function (m) {
        var files = (m.files || []).map(function (f) { return { entry: f.entry, name: f.name, page: m.files_page || "" }; });
        function more(next) {
          if (!next) { m.allFiles = files; return m; }
          return o.api("/api/me/export/manifest?files_cursor=" + encodeURIComponent(next)).then(function (r) {
            if (!r.ok) { throw new Error("files page"); }
            return r.json();
          }).then(function (p) {
            (p.files || []).forEach(function (f) { files.push({ entry: f.entry, name: f.name, page: p.files_page || next }); });
            return more(p.files_next);
          });
        }
        return more(m.files_next);
      });
    }
    manifestAll().then(function (m) {
      var jobs = [], seen = {};
      (m.tables || []).forEach(function (tb) { for (var p = 0; p < tb.pages; p++) { jobs.push({ kind: "table", name: tb.name, page: p }); } });
      m.allFiles.forEach(function (f) { if (seen[f.entry]) { return; } seen[f.entry] = true; jobs.push({ kind: "file", entry: f.entry, name: f.name, page: f.page }); });
      var total = jobs.filter(function (j) { return j.kind === "file"; }).length, done = 0, failed = [], entries = [], size = 0, blobs = [];
      // A table that could not be counted is reported as not included; the download is then never called ready.
      (m.tables_failed || []).forEach(function (n) { failed.push(n); });
      if (m.tables_complete === false && !(m.tables_failed || []).length) { failed.push("records"); }
      function flush() {
        if (!entries.length) { return; }
        blobs.push(zipStore(entries));
        entries = []; size = 0;
      }
      function next(i) {
        if (i >= jobs.length) {
          if (m.no_pdf && m.no_pdf.length) {
            entries.push({ name: "no-stored-pdf.csv", bytes: new TextEncoder().encode("kind,number," + t.noPdf + "\r\n" + m.no_pdf.map(function (x) { return x.kind + "," + String(x.number || "").replace(/[,\r\n]/g, " ") + ",1"; }).join("\r\n")) });
          }
          flush();
          blobs.forEach(function (b, n) {
            var a = document.createElement("a");
            a.href = URL.createObjectURL(b);
            a.download = "apex-records" + (blobs.length > 1 ? "-" + (n + 1) + "-of-" + blobs.length : "") + ".zip";
            document.body.appendChild(a); a.click(); a.parentNode.removeChild(a);
          });
          if (failed.length) {
            // Never "Download ready" when something is missing.
            status.textContent = t.prepFailed;
            box.insertBefore(el("p", "apx-error", t.notIncluded), closeB);
            failed.forEach(function (f) { box.insertBefore(el("p", "apx-muted", f), closeB); });
            return;
          }
          status.textContent = t.ready + (blobs.length > 1 ? " " + t.part.replace("{n}", String(blobs.length)).replace("{total}", String(blobs.length)) : "");
          return;
        }
        var j = jobs[i];
        var path = j.kind === "table" ? "/api/me/export/table?name=" + encodeURIComponent(j.name) + "&page=" + j.page
          : "/api/me/export/file?entry=" + encodeURIComponent(j.entry) + (j.page ? "&page=" + encodeURIComponent(j.page) : "");
        o.api(path).then(function (r) {
          if (!r.ok) { throw new Error("x"); }
          return r.arrayBuffer();
        }).then(function (buf) {
          var bytes = new Uint8Array(buf);
          if (size + bytes.length > ZIP_PART_BYTES) { flush(); }
          entries.push({ name: j.kind === "table" ? "records/" + j.name + (j.page ? "-" + (j.page + 1) : "") + ".csv" : "files/" + j.name, bytes: bytes });
          size += bytes.length;
        }).catch(function () { failed.push(j.name); }).then(function () {
          if (j.kind === "file") { done++; status.textContent = t.preparing.replace("{done}", String(done)).replace("{total}", String(total)); }
          next(i + 1);
        });
      }
      next(0);
    }).catch(fail);
  }

  // ---- the iPhone app: a card subscriber cancels inside the app (no link out) ----
  function nativeCancelCard(box, o) {
    if (!box || !o || !o.native) { return Promise.resolve(false); }
    return o.api("/api/billing/status").then(function (res) {
      if (!res.ok) { return false; }
      return res.json().then(function (d) {
        if (!d || d.has_billing !== true || d.source !== "stripe" || d.can_manage !== true) { return false; }
        var t = clT(o.lang), b = BILL[o.lang === "en" ? "en" : "pt"];
        addStyle();
        box.textContent = "";
        box.appendChild(el("div", "apx-title", b.title));
        box.appendChild(el("p", "apx-p", b.status + ": " + (BILL_STATUS[o.lang === "en" ? "en" : "pt"][d.status] || "")));
        if (d.cancel_at) { box.appendChild(el("p", "apx-p", t.scheduled.replace("{date}", usDateFromIso(d.cancel_at)))); box.hidden = false; return true; }
        box.appendChild(button(t.cancelInApp, "apx-link", function () {
          var w = overlayBox("apxCancelSub");
          w.appendChild(el("div", "apx-title", t.cancelInApp));
          w.appendChild(el("p", "apx-p", t.cancelSure));
          var err = errLine(w);
          var yes = button(t.cancelSub, "apx-main", function () {
            if (yes.disabled) { return; }
            yes.disabled = true;
            o.api("/api/billing/cancel-in-app", { method: "POST", body: {} }).then(function (r) {
              return r.json().then(function (j) {
                if (!r.ok) { err.textContent = readErr(r, j, t); err.hidden = false; yes.disabled = false; return; }
                w.textContent = "";
                w.appendChild(el("p", "apx-p", t.scheduled.replace("{date}", usDateFromIso(j.cancel_at))));
                w.appendChild(button(t.close, "apx-plain", function () { removeById("apxCancelSub"); nativeCancelCard(box, o); }));
              });
            }).catch(function () { err.textContent = t.failed; err.hidden = false; yes.disabled = false; });
          });
          w.appendChild(yes);
          w.appendChild(button(t.keep, "apx-plain", function () { removeById("apxCancelSub"); }));
        }));
        box.hidden = false;
        return true;
      });
    }).catch(function () { return false; });
  }

  window.apexClosureStart = closureStart;
  window.apexDeleteFlow = deleteFlow;
  window.apexMeDeleteFlow = meFlow;
  window.apexDownloadRecords = downloadRecords;
  window.apexNativeCancelCard = nativeCancelCard;
  window.apexClosureState = function () { return closureState; };

  window.APEX_SUPPORT_PHONES = PHONES;
  window.apexAccountOffShow = accountOffShow;
})();
