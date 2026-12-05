// Shared by the sign in page and the client portal. Builds its own dialogs with
// createElement and textContent (nothing typed by a person is read as HTML).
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
    ".apx-overlay{position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(20,18,16,0.55);z-index:1200;display:flex;align-items:flex-end;justify-content:center;}" +
    ".apx-box{background:#fff;color:#1a1a1d;width:100%;max-width:460px;max-height:92vh;overflow-y:auto;border-radius:16px 16px 0 0;box-shadow:0 -8px 40px rgba(0,0,0,0.3);padding:18px 18px calc(18px + env(safe-area-inset-bottom));font-family:'Inter',sans-serif;font-size:14px;line-height:1.5;text-align:left;}" +
    "@media (min-width:601px){.apx-overlay{align-items:center;padding:16px;}.apx-box{border-radius:16px;}}" +
    ".apx-title{font-size:16px;font-weight:700;margin:0 0 12px;}" +
    ".apx-p{margin:0 0 12px;}" +
    ".apx-muted{margin:0 0 16px;color:#6b6660;}" +
    ".apx-error{margin:0 0 12px;color:#b44040;font-weight:600;}" +
    ".apx-btn{display:block;width:100%;box-sizing:border-box;min-height:46px;padding:11px 14px;margin-top:8px;border-radius:10px;font-family:inherit;font-size:14px;font-weight:700;text-align:center;text-decoration:none;cursor:pointer;}" +
    ".apx-main{background:#C9A43A;border:1px solid #C9A43A;color:#1a1a1d;}" +
    ".apx-plain{background:#fff;border:1px solid #e8e2d9;color:#1a1a1d;}" +
    ".apx-btn:disabled{opacity:0.42;cursor:not-allowed;}";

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
})();
