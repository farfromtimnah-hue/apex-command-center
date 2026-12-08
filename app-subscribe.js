// The iPhone app's subscribe screens, and the sign up inside the app. Used only in the app, through the ApexStore plugin
// (ios/App/App/ApexStorePlugin.swift). Everything is built with createElement and textContent.
//
//   apexSubscribeAvailable()   true only in the app with the store plugin
//   apexSubscribeShow(o)       o.lang, o.apiBase, o.request(name, body) -> Promise<Response> for "screen", "web-ticket",
//                              "transaction"; o.onSignOut(), o.onDelete(), o.onSupport(), o.onNothing() when there is
//                              nothing to sell; o.notOwner for staff and salespeople
//   apexSubscribeRetry(o)      sends purchases Apple has not been told are done (at every start)
//   apexSubscribeSignUp(o)     a new account: the same phone first sign up as the website, then the same screens
//
// No card is ever typed here (the card button opens Safari) and the phone never grants anything: a purchase is marked
// finished only after the server has checked Apple's signature.
(function () {
  var T = {
    en: {
      title: "Business system",
      included: "Includes leads, estimates, contracts, invoices and your team.",
      priceLine: function (p, y) { return p + (y ? " a year by card. Renews every year until you cancel." : " a month by card. Renews every month until you cancel."); },
      subscribe: "Subscribe", cardSub: "Pay by card on our website",
      appleLink: function (p, y) { return "Or subscribe with Apple, " + p + (y ? " a year" : " a month"); },
      appleBtn: "Subscribe with Apple",
      appleEqual: function (p, y) { return "Subscribe with Apple, " + p + (y ? " a year" : " a month"); },
      cardEqual: function (p, y) { return "Subscribe by card, " + p + (y ? " a year" : " a month"); },
      per: function (y) { return y ? "1 year subscription. Renews every year until you cancel." : "1 month subscription. Renews every month until you cancel."; },
      appleCancel: "Cancel any time in your Apple account, under Subscriptions.",
      restore: "Restore purchases", terms: "Terms of Use", privacy: "Privacy Policy", out: "Sign out", del: "Delete my account",
      consultingUs: "Your consulting access is turned off. Your records stay with you.",
      consultingOther: "This account is turned off. Subscribe to keep using it.",
      problem: "Payment problem.", payNow: "Pay now", switchApple: function (p, y) { return "Or switch to Apple, " + p + (y ? " a year" : " a month"); },
      billing: "There is a billing problem on this account.", support: "Contact support", updateApple: "Update payment with Apple",
      locked: "This account is locked. Please talk to the account owner.",
      wait: "One moment...", fail: "That did not work. Please try again.", pending: "Apple is still approving this purchase. We will open your account when it does.",
      notConfirmed: "Your purchase is not confirmed yet. We will try again the next time you open the app.",
      done: "Thank you. Your subscription is active. Please sign in again.", ok: "Continue", noRestore: "No purchase to restore was found."
    },
    pt: {
      title: "Sistema para empresas",
      included: "Inclui leads, orçamentos, contratos, faturas e a sua equipe.",
      priceLine: function (p, y) { return p + (y ? " por ano no cartão. Renova todo ano até você cancelar." : " por mês no cartão. Renova todo mês até você cancelar."); },
      subscribe: "Assinar", cardSub: "Pagar com cartão no nosso site",
      appleLink: function (p, y) { return "Ou assine pela Apple, " + p + (y ? " por ano" : " por mês"); },
      appleBtn: "Assinar pela Apple",
      appleEqual: function (p, y) { return "Assinar pela Apple, " + p + (y ? " por ano" : " por mês"); },
      cardEqual: function (p, y) { return "Assinar no cartão, " + p + (y ? " por ano" : " por mês"); },
      per: function (y) { return y ? "Assinatura de 1 ano. Renova todo ano até você cancelar." : "Assinatura de 1 mês. Renova todo mês até você cancelar."; },
      appleCancel: "Cancele quando quiser na sua conta Apple, em Assinaturas.",
      restore: "Restaurar compras", terms: "Termos de uso", privacy: "Política de privacidade", out: "Sair", del: "Excluir minha conta",
      consultingUs: "O seu acesso de consultoria está desativado. Os seus registros continuam com você.",
      consultingOther: "Esta conta está desativada. Assine para continuar usando.",
      problem: "Problema no pagamento.", payNow: "Pagar agora", switchApple: function (p, y) { return "Ou mude para a Apple, " + p + (y ? " por ano" : " por mês"); },
      billing: "Há um problema de cobrança nesta conta.", support: "Falar com o suporte", updateApple: "Atualizar pagamento na Apple",
      locked: "Esta conta está bloqueada. Fale com o dono da conta.",
      wait: "Um momento...", fail: "Não deu certo. Tente novamente.", pending: "A Apple ainda está aprovando esta compra. Abriremos a sua conta quando aprovar.",
      notConfirmed: "A sua compra ainda não foi confirmada. Vamos tentar de novo na próxima vez que você abrir o aplicativo.",
      done: "Obrigado. A sua assinatura está ativa. Entre novamente.", ok: "Continuar", noRestore: "Nenhuma compra para restaurar foi encontrada."
    }
  };

  var CSS =
    ".aps{position:fixed;top:0;left:0;right:0;bottom:0;background:#f9f7f4;color:#1a1a1d;z-index:10050;overflow-y:auto;font-family:'Inter',sans-serif;font-size:16px;line-height:1.5;text-align:center;padding:calc(24px + env(safe-area-inset-top)) 24px calc(24px + env(safe-area-inset-bottom));}" +
    ".aps-box{max-width:400px;margin:0 auto;}.aps h1{font-size:24px;margin:0 0 12px;}.aps p{margin:0 0 12px;}" +
    ".aps-price{font-size:22px;font-weight:700;}.aps-small{font-size:13px;color:#6b6660;}.aps-err{color:#b44040;font-weight:600;}" +
    ".aps-btn{display:block;width:100%;box-sizing:border-box;min-height:52px;padding:10px 14px;margin-top:10px;border-radius:12px;font-family:inherit;font-size:16px;font-weight:700;cursor:pointer;background:#C9A43A;border:1px solid #C9A43A;color:#1a1a1d;}" +
    ".aps-btn span{display:block;font-size:13px;font-weight:500;}.aps-plain{background:#fff;border-color:#e8e2d9;}" +
    ".aps-link{display:block;width:100%;min-height:44px;margin-top:8px;background:none;border:none;color:#1a1a1d;text-decoration:underline;font-family:inherit;font-size:16px;cursor:pointer;}" +
    ".aps-foot{margin-top:24px;}.aps-foot .aps-link{font-size:14px;color:#6b6660;margin-top:0;}" +
    ".aps-field{display:block;text-align:left;margin-bottom:10px;}.aps-field input,.aps-field select{display:block;width:100%;box-sizing:border-box;min-height:46px;font-size:16px;border:1px solid #e8e2d9;border-radius:10px;padding:8px 10px;background:#fff;}" +
    ".aps-phone{display:grid;grid-template-columns:minmax(0,11rem) minmax(0,1fr);gap:.5rem;}" +
    ".aps-check{display:flex;gap:10px;text-align:left;margin-bottom:10px;font-size:14px;}.aps-check input{width:22px;height:22px;flex:0 0 auto;}";

  function store() { return window.Capacitor && window.Capacitor.Plugins ? window.Capacitor.Plugins.ApexStore || null : null; }
  function available() { return typeof apexIsNative === "function" && apexIsNative() && !!store(); }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) { n.className = cls; }
    if (text !== undefined && text !== null) { n.textContent = text; }
    return n;
  }
  function button(label, cls, fn, sub) {
    var b = el("button", cls, label);
    b.setAttribute("type", "button");
    if (sub) { b.appendChild(el("span", "", sub)); }
    b.addEventListener("click", function () { fn(b); });
    return b;
  }
  function remove() {
    var old = document.getElementById("apexSubscribe");
    if (old && old.parentNode) { old.parentNode.removeChild(old); }
  }
  function screen() {
    if (!document.getElementById("apsStyle")) {
      var s = el("style", "", CSS);
      s.id = "apsStyle";
      (document.head || document.body).appendChild(s);
    }
    remove();
    var wrap = el("div", "aps");
    wrap.id = "apexSubscribe";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    var box = el("div", "aps-box");
    wrap.appendChild(box);
    document.body.appendChild(wrap);
    return box;
  }
  function asJson(res) { return res.json().then(function (j) { return { ok: res.ok, json: j || {} }; }); }

  // "USA" shows the website way to pay. Brazil, every other store, and a store that cannot be read show Apple only.
  function storeCountry() {
    return store().storefront().then(function (r) { return (r && r.country) || ""; }).catch(function (e) { console.log("store country not read: " + e); return ""; });
  }
  function applePrice(productId) {
    return store().products({ ids: [productId] }).then(function (r) {
      var p = r && r.products && r.products[0];
      return p && p.id === productId ? p.displayPrice : null;
    }).catch(function (e) { console.log("Apple product not read: " + e); return null; });
  }

  function openSafari(url) {
    if (typeof url === "string" && url.indexOf("https://") === 0) { return store().openUrl({ url: url }); }
    return Promise.reject(new Error("not a web address"));
  }

  // Sends one signed purchase to the server and finishes it only when the server says yes.
  function confirmPurchase(send, purchase) {
    return send(purchase.signedTransaction).then(asJson).then(function (r) {
      // A 200 alone is not a yes: the server also answers 200 for a purchase it only noted or ignored (a test purchase).
      var granted = !!r.json.invite_url || r.json.result === "applied" || r.json.result === "stale";
      if (!r.ok || !granted) { return { ok: false, json: r.json }; }
      return store().finish({ transactionId: purchase.transactionId }).then(function () { return { ok: true, json: r.json }; });
    });
  }

  function retry(o) {
    if (!available()) { return Promise.resolve(0); }
    var send = function (signed) { return o.request("transaction", { signed_transaction: signed }); };
    return store().unfinished().then(function (r) {
      var list = (r && r.transactions) || [];
      return list.reduce(function (chain, p) {
        return chain.then(function (n) {
          return confirmPurchase(send, p).then(function (res) { return n + (res.ok ? 1 : 0); })
            .catch(function (e) { console.log("purchase not confirmed yet: " + e); return n; });
        });
      }, Promise.resolve(0));
    }).catch(function (e) { console.log("unfinished purchases not read: " + e); return 0; });
  }

  function footer(box, o, t, data, note) {
    var foot = el("div", "aps-foot");
    foot.appendChild(button(t.restore, "aps-link", function (b) {
      b.disabled = true;
      note.textContent = t.wait;
      store().restore().then(function (r) {
        var list = (r && r.transactions) || [];
        if (!list.length) { note.textContent = t.noRestore; b.disabled = false; return null; }
        return confirmPurchase(function (signed) { return o.send(signed); }, list[0]).then(function (res) {
          if (res.ok) { finished(o, t, res.json); return; }
          note.textContent = t.fail; b.disabled = false;
        });
      }).catch(function (e) { console.log("restore failed: " + e); note.textContent = t.fail; b.disabled = false; });
    }));
    [[t.terms, data.terms_url], [t.privacy, data.privacy_url]].forEach(function (x) {
      foot.appendChild(button(x[0], "aps-link", function () {
        openSafari(x[1] || "https://apex.resonateai.online/" + (x[0] === t.terms ? "terms.html" : "privacy.html")).catch(function () { note.textContent = t.fail; });
      }));
    });
    if (o.onSignOut) { foot.appendChild(button(t.out, "aps-link", function () { remove(); o.onSignOut(); })); }
    if (o.onDelete) { foot.appendChild(button(t.del, "aps-link", function () { o.onDelete(); })); }
    box.appendChild(foot);
  }

  function finished(o, t, json) {
    var box = screen();
    box.appendChild(el("p", "aps-price", t.done));
    box.appendChild(button(t.ok, "aps-btn", function () {
      remove();
      if (o.onDone) { o.onDone(json); } else if (o.onSignOut) { o.onSignOut(); }
    }));
  }

  function buy(o, t, data, note, b) {
    b.disabled = true;
    note.textContent = t.wait;
    var ready = o.appleToken ? o.appleToken() : Promise.resolve(data.apple.app_account_token);
    ready.then(function (token) {
      return store().purchase({ productId: data.apple.product_id, appAccountToken: token });
    }).then(function (p) {
      if (!p || p.status === "cancelled") { note.textContent = ""; b.disabled = false; return null; }
      if (p.status === "pending") { note.textContent = t.pending; return null; }
      return confirmPurchase(function (signed) { return o.send(signed); }, p).then(function (res) {
        if (res.ok) { finished(o, t, res.json); return; }
        note.textContent = t.notConfirmed; b.disabled = false;
      });
    }).catch(function (e) { console.log("purchase failed: " + e); note.textContent = t.fail; b.disabled = false; });
  }

  function payByCard(o, t, note, b) {
    b.disabled = true;
    note.textContent = "";
    o.request("web-ticket", { language: o.lang }).then(asJson).then(function (r) {
      b.disabled = false;
      if (!r.ok) { note.textContent = t.fail; return null; }
      return openSafari(r.json.url);
    }).catch(function (e) { console.log("card page not opened: " + e); b.disabled = false; note.textContent = t.fail; });
  }

  // data: the server's answer for this business. us: the United States store. price: Apple's own price text or null.
  function draw(o, data, us, price) {
    var t = T[o.lang === "en" ? "en" : "pt"];
    var box = screen();
    var yearly = data.interval === "year";
    var note = el("p", "aps-err", "");
    note.setAttribute("role", "status");
    var apple = data.apple && price;
    if (data.kind === "payment_problem") {
      if (data.billed_by === "apple") {
        box.appendChild(el("h1", "", t.problem));
        box.appendChild(button(t.updateApple, "aps-btn", function () { store().manageSubscriptions().catch(function () { note.textContent = t.fail; }); }));
      } else if (us) {
        box.appendChild(el("h1", "", t.problem));
        if (data.can_card) { box.appendChild(button(t.payNow, "aps-btn", function (b) { payByCard(o, t, note, b); })); }
        if (apple) { box.appendChild(button(t.switchApple(price, yearly), "aps-link", function (b) { buy(o, t, data, note, b); })); }
      } else {
        box.appendChild(el("h1", "", t.billing));
        if (apple) {
          box.appendChild(el("p", "aps-price", price));
          box.appendChild(el("p", "aps-small", t.per(yearly)));
          box.appendChild(button(t.appleBtn, "aps-btn", function (b) { buy(o, t, data, note, b); }));
        }
        box.appendChild(button(t.support, "aps-btn aps-plain", function () { if (o.onSupport) { o.onSupport(); } }));
      }
    } else {
      if (o.consultingOff || data.consulting_off) { box.appendChild(el("p", "", us ? t.consultingUs : t.consultingOther)); }
      box.appendChild(el("h1", "", t.title));
      box.appendChild(el("p", "", t.included));
      var card = us && data.can_card && data.card_price;
      if (card && data.style === "two_equal_buttons") {
        box.appendChild(el("p", "aps-small", t.per(yearly)));
        box.appendChild(button(t.cardEqual(data.card_price, yearly), "aps-btn", function (b) { payByCard(o, t, note, b); }));
        if (apple) { box.appendChild(button(t.appleEqual(price, yearly), "aps-btn", function (b) { buy(o, t, data, note, b); })); }
      } else if (card) {
        box.appendChild(el("p", "aps-price", t.priceLine(data.card_price, yearly)));
        box.appendChild(button(t.subscribe, "aps-btn", function (b) { payByCard(o, t, note, b); }, t.cardSub));
        if (apple) { box.appendChild(button(t.appleLink(price, yearly), "aps-link", function (b) { buy(o, t, data, note, b); })); }
      } else if (apple) {
        box.appendChild(el("p", "aps-price", price));
        box.appendChild(el("p", "aps-small", t.per(yearly)));
        box.appendChild(button(t.appleBtn, "aps-btn", function (b) { buy(o, t, data, note, b); }));
      }
      if (apple) { box.appendChild(el("p", "aps-small", t.appleCancel)); }
    }
    box.appendChild(note);
    footer(box, o, t, data, note);
  }

  function lockedForOthers(o) {
    var t = T[o.lang === "en" ? "en" : "pt"];
    var box = screen();
    box.appendChild(el("h1", "", t.locked));
    if (o.onSignOut) { box.appendChild(button(t.out, "aps-btn aps-plain", function () { remove(); o.onSignOut(); })); }
  }

  // A consulting business has no plan yet: the person says which kind of business it is, then sees that price.
  function choose(o, data, us) {
    var lang = o.lang === "en" ? "en" : "pt";
    var t = T[lang];
    var box = screen();
    var note = el("p", "aps-err", "");
    note.setAttribute("role", "status");
    box.appendChild(el("p", "", us ? t.consultingUs : t.consultingOther));
    box.appendChild(el("h1", "", S[lang].kind));
    data.plans.forEach(function (plan) {
      var several = data.plans.filter(function (p) { return p.trade === plan.trade; }).length > 1;
      var label = (S[lang][plan.trade] || plan.trade) + (several ? (plan.interval === "year" ? (lang === "en" ? ", yearly" : ", anual") : (lang === "en" ? ", monthly" : ", mensal")) : "");
      box.appendChild(button(label, "aps-btn", function () {
        var one = {};
        Object.keys(data).forEach(function (k) { one[k] = data[k]; });
        Object.keys(plan).forEach(function (k) { one[k] = plan[k]; });
        one.plans = null;
        present(o, one).then(function (drawn) { if (!drawn) { note.textContent = t.fail; } });
      }));
    });
    box.appendChild(note);
    footer(box, o, t, data, note);
  }

  // Resolves true when a screen was drawn.
  function present(o, data) {
    if (!data || (data.kind !== "subscribe" && data.kind !== "payment_problem")) { return Promise.resolve(false); }
    return storeCountry().then(function (country) {
      if (data.plans && data.plans.length > 1) {
        var sellable = data.plans.some(function (p) { return p.apple || (country === "USA" && p.can_card); });
        if (sellable) { choose(o, data, country === "USA"); }
        return sellable;
      }
      var priced = data.apple ? applePrice(data.apple.product_id) : Promise.resolve(null);
      return priced.then(function (price) {
        var us = country === "USA";
        // With nothing that can be bought or fixed here, the caller keeps its plain screen.
        var appleFix = data.kind === "payment_problem" && data.billed_by === "apple";
        if (!appleFix && !price && !(us && data.can_card)) { return false; }
        draw(o, data, us, price);
        return true;
      });
    });
  }

  function show(o) {
    if (!available()) { return Promise.resolve(false); }
    if (o.notOwner) { lockedForOthers(o); return Promise.resolve(true); }
    var request = o.request;
    var withSend = {};
    Object.keys(o).forEach(function (k) { withSend[k] = o[k]; });
    withSend.send = function (signed) { return request("transaction", { signed_transaction: signed }); };
    return request("screen", {}).then(asJson).then(function (r) {
      return r.ok ? present(withSend, r.json) : false;
    }).catch(function (e) { console.log("subscribe screen not loaded: " + e); return false; });
  }

  // The number is shaped as it is typed, the same as apexFormatPhoneByCountry in nav.js (index.html does not load nav.js).
  function formatUsPhone(el) {
    try {
      if (!el) { return ""; }
      var raw = String(el.value || "");
      var hadPlus1 = /^\s*\+?1/.test(raw);
      var digits = raw.replace(/\D/g, "");
      if (digits.length === 11 && digits.charAt(0) === "1") { digits = digits.slice(1); }
      else if (digits.length > 10 && hadPlus1) { digits = digits.slice(digits.length - 10); }
      digits = digits.slice(0, 10);
      var out = digits;
      if (digits.length > 6) {
        out = "(" + digits.slice(0, 3) + ") " + digits.slice(3, 6) + "-" + digits.slice(6);
      } else if (digits.length > 3) {
        out = "(" + digits.slice(0, 3) + ") " + digits.slice(3);
      } else if (digits.length > 0) {
        out = "(" + digits;
      }
      el.value = out;
      return digits;
    } catch (e) { return ""; }
  }

  function formatPhoneByCountry(el, countryCode) {
    try {
      if (!el) { return ""; }
      if (String(countryCode) !== "55") { return formatUsPhone(el); }
      var raw = String(el.value || "");
      var plus = /^\s*\+/.test(raw);
      var digits = raw.replace(/\D/g, "");
      if (plus && (digits === "" || digits === "5")) { return ""; }
      if ((plus || digits.length > 11) && digits.indexOf("55") === 0) { digits = digits.slice(2); }
      digits = digits.slice(0, 11);
      var out = digits;
      if (digits.length > 6) {
        var cut = digits.length === 11 ? 7 : 6;
        out = "(" + digits.slice(0, 2) + ") " + digits.slice(2, cut) + "-" + digits.slice(cut);
      } else if (digits.length > 2) {
        out = "(" + digits.slice(0, 2) + ") " + digits.slice(2);
      } else if (digits.length > 0) {
        out = "(" + digits;
      }
      el.value = out;
      return digits;
    } catch (e) { console.error("phone format", e); return ""; }
  }

  // ---- a new account inside the app -------------------------------------------------------------------
  var S = {
    en: {
      title: "Create your account", name: "Your name", phone: "Your mobile phone number", us: "US or Canada (+1)", br: "Brazil (+55)",
      country: "Country", change: "Change my number", eCode: "Type the 6 numbers from the message.",
      resend: "Send a new code", resendIn: function (n) { return "Send a new code in " + n + "s"; },
      sent: function (m) { return "We sent a 6 digit code by text message to " + m + ". It can take a minute."; },
      sentWa: function (m) { return "We sent a 6 digit code on WhatsApp to " + m + ". It can take a minute."; },
      biz: "Your business name", kind: "Kind of business", cleaning: "Cleaning", construction: "Building and remodeling", send: "Send me a code",
      code: "Code from the text message", confirm: "Confirm", terms: "Terms", next: "Continue", back: "Back", tick: "Tick all three boxes to continue.",
      agree: "I have read this and I agree.", closed: "Sign up is not open yet. Please check back soon.", fill: "Fill in every field."
    },
    pt: {
      title: "Crie a sua conta", name: "Seu nome", phone: "Seu número de celular", us: "EUA ou Canadá (+1)", br: "Brasil (+55)",
      country: "País", change: "Trocar o meu número", eCode: "Digite os 6 números da mensagem.",
      resend: "Enviar um novo código", resendIn: function (n) { return "Enviar um novo código em " + n + "s"; },
      sent: function (m) { return "Enviamos um código de 6 dígitos por mensagem de texto para " + m + ". Pode levar um minuto."; },
      sentWa: function (m) { return "Enviamos um código de 6 dígitos pelo WhatsApp para " + m + ". Pode levar um minuto."; },
      biz: "Nome do seu negócio", kind: "Tipo de negócio", cleaning: "Limpeza", construction: "Construção e reformas", send: "Enviar o código",
      code: "Código da mensagem de texto", confirm: "Confirmar", terms: "Termos", next: "Continuar", back: "Voltar", tick: "Marque as três caixas para continuar.",
      agree: "Li e concordo.", closed: "O cadastro ainda não está aberto. Volte em breve.", fill: "Preencha todos os campos."
    }
  };

  function signUp(o) {
    if (!available()) { return Promise.resolve(false); }
    var lang = o.lang === "en" ? "en" : "pt";
    var t = S[lang], base = (o.apiBase || "") + "/api/signup/";
    var token = null, status = null, opened = Date.now();
    // What was typed is kept, so "Change my number" comes back to a filled form.
    var typed = { name: "", country: "1", phone: "", biz: "", kind: "cleaning" }, sent = null, timer = null;
    function post(path, body) {
      return window.fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    }
    function field(box, label, control) {
      var w = el("label", "aps-field", label);
      w.appendChild(control);
      box.appendChild(w);
      return control;
    }
    function option(select, value, label) { var n = el("option", "", label); n.value = value; select.appendChild(n); }
    function start(title) {
      var box = screen();
      box.appendChild(el("h1", "", title));
      var note = el("p", "aps-err", "");
      note.setAttribute("role", "status");
      return { box: box, note: note };
    }
    function end(s) {
      s.box.appendChild(s.note);
      s.box.appendChild(button(t.back, "aps-link", function () { remove(); }));
    }
    function problem(note, r) { note.textContent = (r && r.json && (lang === "en" ? r.json.error_en : r.json.error_pt)) || T[lang].fail; }

    // Asks for a code; used by the first send and by "Send a new code".
    function sendCode(note, b, next) {
      var plan = status.plans.filter(function (p) { return p.trade === typed.kind && p.interval === "month"; })[0];
      if (!typed.name.trim() || !typed.phone.trim() || !typed.biz.trim() || !plan) { note.textContent = t.fill; return; }
      b.disabled = true;
      note.textContent = "";
      var body = { business_name: typed.biz.trim(), owner_name: typed.name.trim(), country: typed.country, phone: typed.phone.trim(), language: lang,
        plan_key: plan.plan_key, website: "", elapsed_ms: Date.now() - opened, affiliate_via: "app" };
      if (token) { body.token = token; }
      post("start", body).then(asJson).then(function (r) {
        b.disabled = false;
        if (!r.ok || !r.json.token) { problem(note, r); return; }
        token = r.json.token;
        sent = r.json;
        next();
      }).catch(function () { b.disabled = false; problem(note); });
    }
    function details() {
      var s = start(t.title);
      var name = field(s.box, t.name, el("input"));
      var row = el("div", "aps-field");
      var label = el("label", "", t.phone);
      label.setAttribute("for", "apsPhone");
      row.appendChild(label);
      var pair = el("span", "aps-phone");
      var country = el("select");
      country.setAttribute("aria-label", t.country);
      option(country, "1", t.us); option(country, "55", t.br);
      var phone = el("input");
      phone.id = "apsPhone";
      phone.type = "tel";
      phone.inputMode = "tel";
      phone.setAttribute("autocomplete", "tel-national");
      pair.appendChild(country);
      pair.appendChild(phone);
      row.appendChild(pair);
      s.box.appendChild(row);
      var biz = field(s.box, t.biz, el("input"));
      var kind = el("select");
      option(kind, "cleaning", t.cleaning); option(kind, "construction", t.construction);
      field(s.box, t.kind, kind);
      name.value = typed.name; country.value = typed.country; phone.value = typed.phone; biz.value = typed.biz; kind.value = typed.kind;
      // The example and the shape of the number follow the picked country.
      function shape() {
        phone.setAttribute("placeholder", country.value === "55" ? "(11) 98765-4321" : "(407) 555-0123");
        if (phone.value) { formatPhoneByCountry(phone, country.value); }
      }
      country.addEventListener("change", shape);
      phone.addEventListener("input", function () { formatPhoneByCountry(phone, country.value); });
      shape();
      s.box.appendChild(button(t.send, "aps-btn", function (b) {
        typed = { name: name.value, country: country.value, phone: phone.value, biz: biz.value, kind: kind.value };
        sendCode(s.note, b, code);
      }));
      end(s);
    }
    function code() {
      var s = start(t.title);
      s.box.appendChild(el("p", "", (sent.channel === "whatsapp" ? t.sentWa : t.sent)(sent.masked_phone || "")));
      var input = field(s.box, t.code, el("input"));
      input.inputMode = "numeric";
      input.setAttribute("autocomplete", "one-time-code");
      input.setAttribute("maxlength", "12");
      s.box.appendChild(button(t.confirm, "aps-btn", function (b) {
        var value = String(input.value || "").replace(/\s/g, "");
        if (!/^\d{6}$/.test(value)) { s.note.textContent = t.eCode; return; }
        b.disabled = true;
        s.note.textContent = "";
        post("verify", { token: token, code: value }).then(asJson).then(function (r) {
          b.disabled = false;
          if (!r.ok) { problem(s.note, r); return; }
          window.clearTimeout(timer);
          agreement();
        }).catch(function () { b.disabled = false; problem(s.note); });
      }));
      var cool = Math.max(0, Math.min(120, parseInt(sent.resend_in, 10) || 0));
      var resend = button(t.resend, "aps-link", function (b) { sendCode(s.note, b, code); });
      function tick() {
        if (cool > 0) { resend.disabled = true; resend.textContent = t.resendIn(cool); cool -= 1; timer = window.setTimeout(tick, 1000); }
        else { resend.disabled = false; resend.textContent = t.resend; }
      }
      window.clearTimeout(timer);
      tick();
      s.box.appendChild(resend);
      s.box.appendChild(button(t.change, "aps-link", function () { window.clearTimeout(timer); details(); }));
      end(s);
    }
    function agreement() {
      post("app-offer", { token: token }).then(asJson).then(function (r) {
        var s = start(t.title);
        if (!r.ok) { problem(s.note, r); end(s); return; }
        var data = r.json, ticks = [];
        s.box.appendChild(el("p", "", (lang === "en" ? status.agreement_text_en : status.agreement_text_pt) || ""));
        [t.agree, data.renewal_label, data.adult_label].forEach(function (label) {
          var w = el("label", "aps-check");
          var c = el("input");
          c.type = "checkbox";
          w.appendChild(c);
          w.appendChild(el("span", "", label));
          s.box.appendChild(w);
          ticks.push(c);
        });
        s.box.appendChild(button(t.terms, "aps-link", function () { openSafari(data.terms_url).catch(function () { problem(s.note); }); }));
        s.box.appendChild(button(t.next, "aps-btn", function () {
          if (!ticks.every(function (c) { return c.checked; })) { s.note.textContent = t.tick; return; }
          offer(data);
        }));
        end(s);
      }).catch(function () { var s = start(t.title); problem(s.note); end(s); });
    }
    function offer(data) {
      var withData = {
        lang: lang, onSignOut: function () { remove(); },
        request: function () { return post("web-ticket", { token: token }); },
        appleToken: function () {
          return post("apple/token", { token: token, terms_version: data.terms_version, renewal_consent: true, adult_business: true }).then(asJson).then(function (r) {
            if (!r.ok) { throw new Error(r.json.code || "no token"); }
            return r.json.app_account_token;
          });
        },
        send: function (signed) { return post("apple/transaction", { token: token, signed_transaction: signed }); },
        onDone: function (json) { if (json && json.invite_url) { openSafari(json.invite_url).catch(function (e) { console.log("setup link not opened: " + e); }); } }
      };
      present(withData, data).then(function (drawn) {
        if (!drawn) { var s = start(t.title); s.box.appendChild(el("p", "", t.closed)); end(s); }
      });
    }

    return window.fetch(base + "status").then(function (r) { return r.json(); }).then(function (d) {
      if (!d || !d.open) { return false; }
      status = d;
      details();
      return true;
    }).catch(function (e) { console.log("sign up status not read: " + e); return false; });
  }

  window.apexSubscribeAvailable = available;
  window.apexSubscribeShow = show;
  window.apexSubscribeRetry = retry;
  window.apexSubscribeSignUp = signUp;
})();
