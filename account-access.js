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
      failed: "We could not send your request. Try again."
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
      failed: "Não foi possível enviar o seu pedido. Tente de novo."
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

  function accountOffShow(data, o) {
    if (!data || data.code !== "account_off") { return false; }
    o = o || {};
    var native = (typeof apexIsNative === "function") && apexIsNative();
    var consulting = data.screen === "consulting_off";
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

  window.APEX_SUPPORT_PHONES = PHONES;
  window.apexAccountOffShow = accountOffShow;
})();
