// Sending Apex's own invoice: the message, the link that goes in it, and the
// steps. ONE copy, loaded by finance-new.html (the invoice rows) and by
// apex-invoice-view.html (staff review mode). Moved here from finance-new.html
// on 2026-10-04 so the two pages cannot drift apart; the message a client
// receives is character for character what finance-new.html built before.
// scripts/test-apex-invoice-send.mjs compares the two.
//
// Nothing here knows which page it is on. Each page hands in what it has:
//   deps.apiFetch(path, opts)     the page's signed-in fetch
//   deps.templates()              the prefetched message templates (or null)
//   deps.clientLinkEnabled()      true when the master switch is ON
//   deps.isEn()                   true for English
//   deps.fmtCents(cents)          $1,234.56
//   deps.toast(text)              how the page tells the person something
//   deps.onSent()                 called after the invoice is recorded as sent
//   deps.confirm                  false skips the question before sending
//   deps.onMarkFailed(e)          optional; replaces the default "could not be
//                                 marked sent" message
(function(root) {
  var FALLBACK_TEMPLATE = "Ola! Segue a fatura para sua aprovacao:\n{invoiceLink}";

  // The staff-era link. This is the link that goes out while the master
  // switch is OFF.
  //
  // The parameter name is invoice_id on purpose. With ?id= the template found
  // nothing, took its LOCAL FALLBACK branch and rendered a static demo file
  // (another client's name, no total). That is what was seen on JM Luxury
  // Pool's INV-000018.
  function staffLink(inv) {
    return "https://apex.resonateai.online/templates/apex-invoice-template-DRAFT.html?v=1787770400&invoice_id=" +
      encodeURIComponent(inv.id) + "&src=finance-new";
  }

  function templateFor(deps) {
    var all = deps && deps.templates ? deps.templates() : null;
    return (all && all.invoice_send) || FALLBACK_TEMPLATE;
  }

  function buildMessage(tpl, link) {
    return tpl.split("{invoiceLink}").join(link);
  }

  // The digits a WhatsApp link uses (the same rule as every other copy).
  function linkDigits(tel) {
    var raw = String(tel || ""), d = raw.replace(/\D/g, "");
    if (/^\s*\+/.test(raw)) { return d; }
    if (d.length === 11 && !/^1[2-9][0-8]/.test(d) && /^[1-9][1-9]9/.test(d)) { return "55" + d; }
    if (d.length === 10 && /^[2-9]/.test(d)) { return "1" + d; }
    return d;
  }

  function waUrlFor(inv, message) {
    return "https://wa.me/" +
      (inv.client_whatsapp ? linkDigits(inv.client_whatsapp) : "") +
      "?text=" + encodeURIComponent(message);
  }

  // The client's link when the master switch is ON, null when it is OFF or
  // anything fails (the caller then keeps the link it always used).
  function clientLinkForSend(invoiceId, deps) {
    if (deps.clientLinkEnabled() !== true) { return Promise.resolve(null); }
    return deps.apiFetch("/api/finance-new/invoices/" + invoiceId + "/client-link", { method: "POST" })
      .then(function(r) { return r.json().catch(function() { return {}; }); })
      .then(function(d) { return (d && !d.error && d.link_enabled === true && d.link) ? d.link : null; })
      .catch(function() { return null; });
  }

  // THE POPUP-BLOCKER FIX.
  //
  // window.open() runs SYNCHRONOUSLY here, inside the click, before any await
  // or .then(). A popup opened after an async hop has lost the user-gesture
  // context and is silently blocked -- which has produced both a dead button
  // and a white screen on this app before. Message templates are prefetched at
  // page load for exactly this reason, so nothing has to be awaited before the
  // window exists.
  function sendWhatsApp(inv, deps) {
    if (!inv) { return; }
    // In-page question instead of the browser's confirm box. pageDialog runs
    // the yes-action synchronously inside the tap on "Yes", so window.open
    // below is still inside the user gesture and the popup-blocker fix holds.
    if (deps.confirm !== false) {
      var who = inv.client_name || "";
      var amount = deps.fmtCents(inv.amount_cents);
      var en = deps.isEn();
      var ask = en
        ? "Send invoice " + inv.number + " (" + amount + ") to " + who + " on WhatsApp now?"
        : "Enviar a fatura " + inv.number + " (" + amount + ") para " + who + " no WhatsApp agora?";
      askInPage(deps, {
        message: ask,
        yes: en ? "Yes, send it" : "Sim, enviar",
        keep: en ? "Do not send" : "N\u00e3o enviar"
      }, function() { runSend(inv, deps); });
      return;
    }
    runSend(inv, deps);
  }

  // Shows the question as an in-page card: deps.ask, else the page's
  // pageDialog, else this file's own card. It never silently does nothing.
  function askInPage(deps, o, onYes) {
    var fn = deps.ask || (typeof pageDialog === "function" ? pageDialog : fallbackCard);
    o.onYes = onYes;
    if (fn(o) === false && fn !== fallbackCard) { fallbackCard(o); }
    return true;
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

  function runSend(inv, deps) {
    var invoiceId = inv.id;

    // CONFIRM BEFORE SENDING (the invoice rows). Sending is irreversible from
    // the client's point of view -- the message is in their WhatsApp -- and it
    // flips the invoice to 'sent'. INV-000018 went out before anyone had
    // previewed it because this button was the only one on the row. The
    // confirm names the client and the amount so a mis-click on the wrong row
    // is caught too. The review page passes confirm: false: there the person
    // is looking at the invoice itself. (The question is asked in sendWhatsApp
    // above, before this runs, as an in-page card.)

    var waWindow = window.open("", "_blank");

    var invoiceLink = staffLink(inv);
    var tpl = templateFor(deps);
    var message = buildMessage(tpl, invoiceLink);
    var waUrl = waUrlFor(inv, message);

    // 'sent' records that she pressed the button. There is no email path.
    //
    // ORDER MATTERS, AND IT USED TO BE WRONG. This fetch ran AFTER the
    // WhatsApp handoff, and handing off to another app can suspend or tear
    // down this page before an in-flight request finishes -- the same way
    // the Contact Log recorded nothing for months. Paired with an empty
    // `.catch(function(){})` that threw the failure away, the result was an
    // invoice that stayed in draft with nothing on screen saying why:
    // INV-000031 (JM, $2,000) sat there after Alice had sent it AND the
    // client had paid it, and she could not mark it paid because only a
    // 'sent' invoice can be.
    //
    // The request is fired FIRST, while the page is certainly still alive,
    // and WhatsApp opens once it has been sent. The blank window is already
    // open from the click, so the popup-blocker fix still holds -- opening
    // it up front is exactly what makes this reordering safe.
    function openWhatsApp() {
      if (waWindow) { waWindow.location.href = waUrl; }
      else { window.open(waUrl, "_blank"); }
    }

    deps.apiFetch("/api/finance-new/invoices/" + invoiceId + "/mark-sent", { method: "POST" })
      .then(function(r) { return r.json().catch(function() { return {}; }); })
      .then(function(d) {
        if (d && d.error) { throw new Error(d.error); }
        // Master switch ON (and only then): the message carries the
        // client's public link in place of the staff one. Asked for AFTER
        // mark-sent, because pay links exist only for a sent invoice. With
        // the switch OFF this resolves null at once and nothing changes.
        return clientLinkForSend(invoiceId, deps);
      })
      .then(function(clientLink) {
        // THE STAFF LINK MUST NEVER REACH A CLIENT WHILE THE SWITCH IS ON.
        // Built 2026-10-15 alongside the no-login redirect fix: before this,
        // a failed/disabled client-link call silently fell through to
        // staffLink() below and WhatsApp opened with the login-gated
        // staff-era address anyway -- the exact link that put JM Luxury
        // Pools in front of a Command Center sign-in screen. With the
        // switch ON, no client link means no send: the blank WhatsApp
        // window is closed, the invoice goes back to draft (so it is not
        // stuck "sent" with nothing actually delivered), and the person is
        // told in-page, with no browser pop-up, so they can try again.
        if (deps.clientLinkEnabled() === true && !clientLink) {
          if (waWindow && !waWindow.closed) { waWindow.close(); }
          deps.apiFetch("/api/finance-new/invoices/" + invoiceId + "/mark-draft", {
            method: "POST",
            body: { reason: "client link could not be created; invoice was not sent" }
          }).catch(function() {}).then(function() {
            deps.toast(deps.isEn()
              ? "Could not create the client link. The invoice was not sent. Try again."
              : "Nao foi possivel criar o link do cliente. A fatura nao foi enviada. Tente novamente.");
          });
          return;
        }
        if (clientLink) {
          message = buildMessage(tpl, clientLink);
          waUrl = waUrlFor(inv, message);
        }
        openWhatsApp();
        deps.onSent();
      })
      .catch(function(e) {
        // WhatsApp opens EITHER WAY. Failing to record the status must never
        // stop her sending the invoice -- that would turn a bookkeeping
        // problem into a client-facing one. She is told what did not happen
        // and which button fixes it.
        openWhatsApp();
        if (deps.onMarkFailed) { deps.onMarkFailed(e); return; }
        deps.toast(deps.isEn()
          ? "Sent on WhatsApp, but it could not be marked sent: " +
            (e.message || "unknown error") + ". Use \"Mark sent\" on the row."
          : "Enviada no WhatsApp, mas nao foi possivel marcar como enviada: " +
            (e.message || "erro desconhecido") + ". Use \"Marcar enviada\" na linha.");
      });
  }

  // Mark an invoice sent WITHOUT going through WhatsApp.
  //
  // The send button was the only route to 'sent', and it is welded to
  // WhatsApp: it builds https://wa.me/<number> from the client record. JM
  // LUXURY POOLS has NO whatsapp and NO phone on file, so that URL is
  // built with an empty number and goes nowhere -- and the invoice can
  // never leave draft, which blocks marking it paid. Alice sends plenty of
  // invoices another way; recording that must not depend on one channel.
  //
  // inv may be null (the row was not found); the question then names only
  // the id, as it always did.
  function markSentOnly(invoiceId, inv, deps) {
    var who = inv ? (inv.client_name || "") : "";
    var amount = inv ? deps.fmtCents(inv.amount_cents) : "";
    var num = inv ? inv.number : invoiceId;
    // Same confirm discipline as the WhatsApp path: naming the client and
    // the amount is what makes a mis-click on the wrong row catchable.
    var ask = deps.isEn()
      ? "Mark invoice " + num + " (" + amount + ") to " + who +
        " as sent? Use this when it was already sent some other way."
      : "Marcar a fatura " + num + " (" + amount + ") para " + who +
        " como enviada? Use quando ela ja foi enviada de outra forma.";
    var en2 = deps.isEn();
    askInPage(deps, {
      message: ask,
      yes: en2 ? "Yes, mark as sent" : "Sim, marcar como enviada",
      keep: en2 ? "Do not mark" : "N\u00e3o marcar"
    }, function() { runMarkSent(invoiceId, deps); });
  }

  function runMarkSent(invoiceId, deps) {
    deps.apiFetch("/api/finance-new/invoices/" + invoiceId + "/mark-sent", { method: "POST" })
      .then(function(r) { return r.json().catch(function() { return {}; }); })
      .then(function(d) {
        if (d && d.error) { throw new Error(d.error); }
        deps.toast(deps.isEn() ? "Marked as sent." : "Marcada como enviada.");
        deps.onSent();
      })
      .catch(function(e) {
        deps.toast((deps.isEn() ? "Could not mark sent: " : "Nao foi possivel marcar como enviada: ") +
              (e.message || "erro"));
      });
  }

  var api = {
    FALLBACK_TEMPLATE: FALLBACK_TEMPLATE,
    staffLink: staffLink,
    templateFor: templateFor,
    buildMessage: buildMessage,
    waUrlFor: waUrlFor,
    clientLinkForSend: clientLinkForSend,
    sendWhatsApp: sendWhatsApp,
    markSentOnly: markSentOnly
  };
  root.ApexInvoiceSend = api;
  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
})(typeof window !== "undefined" ? window : this);
