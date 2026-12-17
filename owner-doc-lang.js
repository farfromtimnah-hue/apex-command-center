// The owner's preview of a customer document in the owner's portal language
// (Portuguese). Loaded by portal.html only. The customer pages
// (estimate-view, invoice-view, contract-view, change-order-view) are not
// changed: this works from outside, on the copy shown in the portal's viewer,
// so nothing in a link or on a homeowner's device can switch a document.
//
// Only fixed labels and headings are replaced: each rule names the element and
// the whole English text expected in it. What the owner typed and the legal
// wording (clauses, notices, consent, late payment, deposit law) have no rule.
// The translated copy is read only, so nobody can sign, accept or pay on it.
(function() {
  var D = "(\\d{2}/\\d{2}/\\d{4})";
  function r(sel, list) { return { sel: sel, list: list.map(function(p) { return [new RegExp("^(?:" + p[0] + ")$"), p[1]]; }) }; }
  var DOC_PT = { "Estimate": "Orçamento", "Invoice": "Fatura", "Contract": "Contrato", "Service Agreement": "Contrato de serviço", "Change order": "Aditivo" };
  var PM = [["Check", "Cheque"], ["Cash", "Dinheiro"], ["Bank transfer / ACH", "Transferência bancária / ACH"], ["Card", "Cartão"], ["Other", "Outro"]];
  var RULES = [
    r(".meta-left > .k", [["Prepared for", "Preparado para"], ["Bill to", "Cobrar de"], ["Owner", "Proprietário"]]),
    r(".from > .k", [["From", "De"]]),
    r(".meta-right > .title", [["(Estimate|Invoice|Contract|Service Agreement|Change order)", function(m, d) { return DOC_PT[d]; }]]),
    r("td.fl", [["Date", "Data"], ["Valid until", "Válido até"], ["Job", "Trabalho"], ["Options", "Opções"], ["Issued", "Emissão"], ["Due", "Vencimento"],
      ["Terms", "Prazo"], ["Contract date", "Data do contrato"], ["Offer valid until", "Oferta válida até"], ["Estimate", "Orçamento"], ["Negotiated adjustment", "Ajuste negociado"], ["Estimate price( \\(\\S+\\))?", function(m, n) { return "Preço do orçamento" + (n || ""); }],
      ["Current contract price after change orders", "Preço atual do contrato após aditivos"], ["Change order (\\S+) \\((signed|pending)\\)", function(m, n, s) { return "Aditivo " + n + " (" + (s === "signed" ? "assinado" : "pendente") + ")"; }], ["Completion signed", "Conclusão assinada"], ["Step", "Etapa"], ["To", "Referente a"]]),
    r("td.fv", [["Due on receipt", "No recebimento"], ["Net (\\d+) days", "$1 dias"], ["(.+) \\((\\d+(?:\\.\\d+)?)% of (contract|total)\\)", function(m, label, pct, of) { return label + " (" + pct + "% do " + (of === "total" ? "total" : "contrato") + ")"; }]]),
    r(".adt-label", [["Estimate total", "Total do orçamento"], ["Accepted option total", "Total da opção aceita"], ["(.+) option total", "Total da opção $1"],
      ["Balance due now", "Saldo a pagar agora"], ["Paid in full", "Pago integralmente"], ["Contract price", "Preço do contrato"], ["Credit to owner", "Crédito ao proprietário"], ["Change", "Alteração"]]),
    r(".stamp", [["DRAFT, NOT SENT", "RASCUNHO, NÃO ENVIADO"], ["ACCEPTED " + D, "ACEITO $1"], ["PAID", "PAGO"], ["PAST DUE", "VENCIDO"],
      ["SIGNED BY BOTH PARTIES", "ASSINADO PELAS DUAS PARTES"], ["SIGNED " + D, "ASSINADO $1"], ["OFFER EXPIRED", "OFERTA EXPIRADA"], ["DECLINED", "RECUSADO"]]),
    r("#viewTotal", [["View details", "Ver detalhes"], ["View balance", "Ver saldo"]]),
    r("#previewBanner", [["PREVIEW - not sent\\. This is exactly what the homeowner will see\\.", "PRÉVIA, não enviado."]]),
    r("h2", [["Scope of work", "Escopo do trabalho"], ["Choose your option", "Escolha a opção"], ["Payment schedule", "Parcelas"], ["Accepted payment methods", "Formas de pagamento aceitas"],
      ["Terms", "Condições"], ["Accept this estimate", "Aceitar este orçamento"], ["Balance", "Saldo"], ["Payments received", "Pagamentos recebidos"], ["Invoice", "Fatura"],
      ["Contract scope", "Escopo do contrato"], ["This invoice", "Esta fatura"], ["How to pay", "Como pagar"],
      ["Official documents given with this contract", "Documentos oficiais entregues com este contrato"], ["Subcontractors and suppliers", "Subempreiteiros e fornecedores"], ["Construction lien notice", "Aviso de garantia de obra (lien)"], ["Pool safety documents", "Documentos de segurança da piscina"],
      ["Signing", "Assinatura"], ["Sign this contract", "Assinar este contrato"], ["Sign this agreement", "Assinar este contrato de serviço"], ["Sign this change order", "Assinar este aditivo"],
      ["Or", "Ou"], ["Notice of Cancellation \\(2 copies\\)", "Aviso de cancelamento (2 vias)"], ["Notice of Cancellation \\(2 copies\\) - tap to read", "Aviso de cancelamento (2 vias): toque para ler"],
      ["Change Order (\\S+) to Contract (\\S+) dated " + D, "Aditivo $1 ao Contrato $2 de $3"], ["Change Order (\\S+) to Contract (\\S+)", "Aditivo $1 ao Contrato $2"], ["Change Order (\\S+) to the accepted estimate", "Aditivo $1 ao orçamento aceito"]]),
    r("h3", [["Accepted", "Aceito"], ["This estimate has expired\\.", "Este orçamento expirou."], ["Declined", "Recusado"], ["Changes requested", "Alterações pedidas"], ["Paid", "Pago"],
      ["Payment reported", "Pagamento informado"], ["Past due", "Vencido"], ["Signed", "Assinado"], ["Signed by both parties", "Assinado pelas duas partes"],
      ["Waiting for the company's signature", "Aguardando a assinatura da empresa"], ["This offer expired\\.", "Esta oferta expirou."], ["This offer expired on " + D + "\\.", "Esta oferta expirou em $1."],
      ["Pool safety documents", "Documentos de segurança da piscina"], ["One more step", "Mais um passo"], ["Step 1: sign the lien notice", "Passo 1: assine o aviso de lien"], ["Initials", "Iniciais"], ["Photos", "Fotos"], ["Second owner signature", "Assinatura do segundo proprietário"],
      ["(Estimate|Invoice|Contract|Change order) not found", function(m, d) { return DOC_PT[d] + ": não encontrado"; }]]),
    r(".signed-grid .k", [["Signature", "Assinatura"], ["Signer", "Quem assinou"], ["Date and time", "Data e hora"], ["Method", "Forma"], ["Device", "Aparelho"], ["Option", "Opção"],
      ["Company signature", "Assinatura da empresa"], ["Owner signature", "Assinatura do proprietário"], ["Second owner signature", "Assinatura do segundo proprietário"]]),
    r(".signed-grid .muted", [["Not signed yet", "Ainda não assinado"]]),
    r("button.pick", [["Select", "Escolher"], ["Selected", "Escolhida"]]),
    r("span.ok", [["Accepted", "Aceita"]]),
    r(".section-title", [["Add-ons", "Adicionais"]]),
    r(".totals .row > span:first-child", [["Subtotal", "Subtotal"], ["Discount( \\(.+%\\))?", function(m, p) { return "Desconto" + (p || ""); }], ["Total", "Total"],
      ["Materials and equipment", "Materiais e equipamentos"], ["Labor", "Mão de obra"], ["Contract total", "Total do contrato"], ["Estimate total", "Total do orçamento"]]),
    r("#balance .row > span:first-child", [["Contract total", "Total do contrato"], ["Estimate total", "Total do orçamento"], ["Late fees", "Juros de atraso"], ["Paid to date", "Pago até agora"],
      ["Credits / refunds", "Créditos / reembolsos"], ["This invoice", "Esta fatura"], ["Paid on this invoice", "Pago nesta fatura"], ["Credits on this invoice", "Créditos nesta fatura"],
      ["Balance due now", "Saldo a pagar agora"], ["Remaining balance", "Saldo restante"], ["Remaining contract balance", "Saldo restante do contrato"]]),
    r(".amt", [["Included", "Incluído"]]),
    r("div.math", [["Final amount reconciled on the invoice", "Valor final acertado na fatura"]]),
    r("#schedule .name", [["Deposit", "Sinal"], ["Mid-project", "Meio da obra"], ["Completion", "Conclusão"], ["Final payment", "Pagamento final"], ["Balance", "Saldo"]]),
    r("#payments .math", [["Receipt (\\S+)", "Recibo $1"]]),
    r(".pt-label", PM),
    r(".terms > b", [["Included", "Incluído"], ["Not included", "Não incluído"], ["Notes", "Observações"], ["Start date", "Data de início"], ["End date", "Data de término"],
      ["Validity", "Validade"], ["Late payment", "Atraso no pagamento"], ["Payment terms", "Prazo de pagamento"]]),
    r(".terms > p", [["This estimate is valid until " + D + "\\.", "Este orçamento é válido até $1."],
      ["(?:Net (\\d+) days|Due on receipt)\\. Please reference (\\S+) with your payment\\.", function(m, days, num) { return (days ? days + " dias" : "No recebimento") + ". Informe " + num + " no pagamento."; }]]),
    r("#scopeTitle", [["Scope of work", "Escopo do trabalho"], ["Contract scope", "Escopo do contrato"]]),
    r("#cardActions label[for]", [["Your full name", "Nome completo"], ["Your initials", "Iniciais"], ["Request changes", "Pedir alterações"], ["Decline \\(optional reason\\)", "Recusar (motivo opcional)"]]),
    r("#mainSigStep", [["Signature", "Assinatura"]]),
    r(".chips button", [["Type my name", "Digitar o nome"], ["Draw", "Desenhar"]]),
    r("button", [["Accept and sign", "Aceitar e assinar"], ["Sign contract", "Assinar contrato"], ["Sign change order", "Assinar aditivo"], ["Request changes", "Pedir alterações"],
      ["Send change request", "Enviar pedido de alteração"], ["Decline", "Recusar"], ["Decline this estimate", "Recusar este orçamento"], ["Decline this contract", "Recusar este contrato"],
      ["Decline this change order", "Recusar este aditivo"], ["Clear", "Limpar"], ["Request an updated (estimate|contract)", function(m, d) { return "Pedir " + (d === "estimate" ? "um orçamento atualizado" : "um contrato atualizado"); }], ["Pay", "Pagar"], ["Pay (\\S+) by card", "Pagar $1 no cartão"],
      ["Download your( accepted)? estimate \\(PDF\\)", "Baixar o orçamento (PDF, em inglês)"], ["Download( your)? invoice \\(PDF\\)", "Baixar a fatura (PDF, em inglês)"],
      ["Download (your signed )?contract \\(PDF\\)", "Baixar o contrato (PDF, em inglês)"], ["Download your signed contract \\(PDF\\)", "Baixar o contrato assinado (PDF, em inglês)"],
      ["Download change order \\(PDF\\)", "Baixar o aditivo (PDF, em inglês)"]]),
    r("#payMethods > p", [["Other ways to pay", "Outras formas de pagamento"]]),
    r(".co-table th", [["Added or removed", "Adicionado ou removido"], ["Qty", "Qtd."], ["Rate", "Preço"], ["Amount", "Valor"]]),
    r(".co-table td", [["Added:", "Adicionado:"]]),
    r(".co-table .credit", [["Removed:", "Removido:"]]),
    r(".co-totals .row > span:first-child", [["Contract Price before this Change Order", "Preço do contrato antes deste aditivo"], ["Credit", "Crédito"], ["Change", "Alteração"], ["New Contract Price", "Novo preço do contrato"]]),
    r(".co-line > strong", [["Effect on the schedule:", "Efeito no cronograma:"], ["Payment schedule:", "Parcelas:"]]),
    r(".co-line", [["no change to the schedule\\.", "sem mudança no cronograma."], ["(\\d+) working days? added to the schedule\\.", "$1 dia(s) útil(eis) a mais no cronograma."],
      ["(\\d+) working days? removed from the schedule\\.", "$1 dia(s) útil(eis) a menos no cronograma."]]),
    r(".legal-links a", [["Privacy Policy", "Política de Privacidade"], ["Terms", "Termos"]])
  ];

  function translate(doc) {
    RULES.forEach(function(rule) {
      var els = doc.querySelectorAll(rule.sel);
      for (var i = 0; i < els.length; i++) {
        // Only the element's own text: child elements hold names, numbers
        // and typed words, and are matched by their own rule or not at all.
        var nodes = els[i].childNodes;
        for (var j = 0; j < nodes.length; j++) {
          var n = nodes[j];
          if (n.nodeType !== 3) { continue; }
          var text = n.nodeValue.trim();
          if (!text) { continue; }
          for (var k = 0; k < rule.list.length; k++) {
            if (!rule.list[k][0].test(text)) { continue; }
            var out = n.nodeValue.replace(text, function() { return text.replace(rule.list[k][0], rule.list[k][1]); });
            if (out !== n.nodeValue) { n.nodeValue = out; }
            break;
          }
        }
      }
    });
  }

  // Everything that would answer the document is off; only the PDF button works.
  function lock(doc) {
    var els = doc.querySelectorAll("button, input, select, textarea, canvas");
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.id === "btnPdf") { continue; }
      if (!el.disabled) { el.disabled = true; }
      el.style.pointerEvents = "none";
    }
  }

  // The portal's own copy of the page, with the same token or preview id.
  function localSrc(url) {
    var m = String(url || "").match(/\/(estimate-view|invoice-view|contract-view|change-order-view)(?:\.html)?\?((?:t|preview)=[A-Za-z0-9-]+)(?:[&#]|$)/);
    return m ? m[1] + ".html?" + m[2] : null;
  }

  function prepare(doc) {
    if (!doc || !doc.body) { return; }
    var block = function(ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest("button, input, select, textarea, canvas, label") : null;
      if (t && t.id !== "btnPdf") { ev.preventDefault(); ev.stopPropagation(); }
    };
    ["click", "submit", "pointerdown"].forEach(function(type) { doc.addEventListener(type, block, true); });
    var run = function() { lock(doc); translate(doc); };
    new MutationObserver(run).observe(doc.body, { childList: true, subtree: true, characterData: true });
    run();
  }

  // viewer: the #gmAppViewer overlay holding the iframe. url: the customer's
  // own link, offered unchanged for "see it in English" and for signing.
  function attach(viewer, url) {
    if (!viewer) { return; }
    var frame = viewer.querySelector("iframe");
    var note = document.createElement("p");
    note.className = "gm-app-viewer-note";
    note.textContent = "Prévia em português, só para você. O cliente recebe este documento em inglês. ";
    var a = document.createElement("a");
    a.href = url; a.target = "_blank"; a.rel = "noopener";
    a.textContent = "Abrir como o cliente (inglês)";
    a.onclick = function() { return window.gmOpenDocLink ? window.gmOpenDocLink(a.href) : true; };
    note.appendChild(a);
    viewer.insertBefore(note, frame);
    frame.addEventListener("load", function() { prepare(frame.contentDocument); });
  }

  window.ApexOwnerDocLang = { localSrc: localSrc, attach: attach, translate: translate, lock: lock, prepare: prepare, rules: RULES };
})();
