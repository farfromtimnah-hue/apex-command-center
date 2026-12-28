/* The sign up flow. Plain JavaScript, no libraries, no secrets: the page holds only a random sign up token the Worker gave it.
   Steps: details, text code, terms, Stripe Checkout (a redirect), then the finish page.
   Routes (all POST, JSON): start, verify, checkout, finish, recover/start, recover/verify. GET status says if sign up is open. */
(function () {
  var root = document.getElementById('signup');
  if (!root) { return; }
  var API = root.getAttribute('data-api');
  var PLANS = JSON.parse(root.getAttribute('data-plans'));
  var PT = document.documentElement.lang.indexOf('pt') === 0;
  var $ = function (id) { return document.getElementById(id); };

  var EN = {
    plan: function (t, p) { return 'Your plan: ' + t + ', ' + p + '.'; }, change: 'Change',
    sending: 'Sending...', send: 'Send me a code', checking: 'Checking...', confirm: 'Confirm', opening: 'Opening payment...', pay: 'Go to payment',
    resend: 'Send a new code', resendIn: function (n) { return 'Send a new code in ' + n + 's'; },
    sent: function (m) { return 'We sent a 6 digit code by text message to ' + m + '. It can take a minute.'; },
    sentWa: function (m) { return 'We sent a 6 digit code on WhatsApp to ' + m + '. It can take a minute.'; },
    eName: 'Please type your name.', eBiz: 'Please type your business name.', ePhone: 'Type the number without the country code. The country is the one chosen on the left.',
    eCode: 'Type the 6 numbers from the message.', eAgree: 'Tick all three boxes to continue.',
    renews: function (price, y) { return 'Price: ' + price + '. It renews automatically every ' + (y ? 'year' : 'month') + ' until you cancel.'; },
    howCancel: 'To cancel: sign in to Apex, open Settings, then Billing, and choose Cancel subscription.',
    renewBox: function (y) { return 'I agree that the subscription renews automatically every ' + (y ? 'year' : 'month') + ' at the price shown until I cancel. I can cancel at any time in Apex: Settings, Billing, Cancel subscription.'; },
    adultBox: 'I confirm that I am 18 or older and that I am signing up for a business.',
    canceled: 'The payment was canceled. Nothing was charged. You can try again when you are ready.',
    noDevice: 'We could not find your sign up on this device. Type your phone number and we will send you a code to get your setup link.',
    finishing: 'Setting up your account...', retry: 'Try again',
    err: {
      invalid: 'Something is missing or not right. Check your details and try again.',
      not_open: 'Sign up is not open yet. Please check back soon.',
      plan_unknown: 'That plan is not available right now. Go back to the prices and pick again.',
      session_unknown: 'Your sign up expired. Please start again.',
      code_wrong: 'That code is not right. Check the message and try again.',
      code_locked: 'Too many wrong codes. Please wait a while, then ask for a new code.',
      too_many: 'Too many tries. Please wait a while and try again.',
      unavailable: 'We could not do that right now. Please try again in a minute.',
      phone_unverified: 'Please confirm your phone number first.',
      terms_changed: 'Our terms were just updated. Please read them again and continue.',
      consent_required: 'Tick all three boxes to continue.',
      account_exists: 'This phone number already has an Apex account. Open the Apex app and sign in.',
      in_progress: 'Almost there. We are still setting up your account. One moment.',
      checkout_failed: 'We could not open the payment page. Nothing was charged. Please try again.',
      not_paid: 'We have not received your payment yet. Please wait a moment and try again.',
      fulfill_failed: 'Your payment went through, but we could not finish setting up your account. In a few minutes, use Already paid below.',
      invite_limit: 'You asked for the setup link too many times today. Please try again tomorrow.',
      phone: 'That phone number is not valid. Type the number without the country code.',
      country: 'We only take numbers from the United States and Canada (+1) or Brazil (+55).',
      brazil: 'Text codes to Brazil numbers are not open yet. Please choose US or Canada (+1) and use a US number for now.',
      network: 'We could not reach Apex. Check your connection and try again.',
      other: 'Something went wrong. Please try again.'
    }
  };
  var PTX = {
    plan: function (t, p) { return 'O seu plano: ' + t + ', ' + p + '.'; }, change: 'Mudar',
    sending: 'Enviando...', send: 'Enviar o código', checking: 'Verificando...', confirm: 'Confirmar', opening: 'Abrindo o pagamento...', pay: 'Ir para o pagamento',
    resend: 'Enviar um novo código', resendIn: function (n) { return 'Enviar um novo código em ' + n + 's'; },
    sent: function (m) { return 'Enviamos um código de 6 dígitos por mensagem de texto para ' + m + '. Pode levar um minuto.'; },
    sentWa: function (m) { return 'Enviamos um código de 6 dígitos pelo WhatsApp para ' + m + '. Pode levar um minuto.'; },
    eName: 'Digite o seu nome.', eBiz: 'Digite o nome do seu negócio.', ePhone: 'Digite o número sem o código do país. O país é o escolhido à esquerda.',
    eCode: 'Digite os 6 números da mensagem.', eAgree: 'Marque as três caixas para continuar.',
    renews: function (price, y) { return 'Preço: ' + price + '. A assinatura se renova automaticamente ' + (y ? 'todo ano' : 'todo mês') + ' até você cancelar.'; },
    howCancel: 'Para cancelar: entre no Apex, abra Ajustes, depois Faturamento, e escolha Cancelar assinatura.',
    renewBox: function (y) { return 'Concordo que a assinatura se renova automaticamente ' + (y ? 'todo ano' : 'todo mês') + ' pelo preço mostrado até eu cancelar. Posso cancelar quando quiser no Apex: Ajustes, Faturamento, Cancelar assinatura.'; },
    adultBox: 'Confirmo que tenho 18 anos ou mais e que estou assinando para um negócio.',
    canceled: 'O pagamento foi cancelado. Nada foi cobrado. Você pode tentar de novo quando quiser.',
    noDevice: 'Não encontramos o seu cadastro neste aparelho. Digite o seu celular e enviaremos um código para você receber o link de configuração.',
    finishing: 'Preparando a sua conta...', retry: 'Tentar de novo',
    err: {
      invalid: 'Algo está faltando ou não está certo. Confira os seus dados e tente de novo.',
      not_open: 'O cadastro ainda não está aberto. Volte em breve.',
      plan_unknown: 'Esse plano não está disponível agora. Volte aos preços e escolha de novo.',
      session_unknown: 'O seu cadastro expirou. Comece de novo.',
      code_wrong: 'Esse código não está certo. Confira a mensagem e tente de novo.',
      code_locked: 'Muitos códigos errados. Espere um pouco e peça um código novo.',
      too_many: 'Muitas tentativas. Espere um pouco e tente de novo.',
      unavailable: 'Não foi possível agora. Tente de novo em um minuto.',
      phone_unverified: 'Confirme primeiro o seu número de celular.',
      terms_changed: 'Os nossos termos acabaram de mudar. Leia de novo e continue.',
      consent_required: 'Marque as três caixas para continuar.',
      account_exists: 'Esse número já tem uma conta no Apex. Abra o aplicativo Apex e entre.',
      in_progress: 'Quase lá. Ainda estamos criando a sua conta. Um momento.',
      checkout_failed: 'Não foi possível abrir o pagamento. Nada foi cobrado. Tente de novo.',
      not_paid: 'Ainda não recebemos o seu pagamento. Espere um momento e tente de novo.',
      fulfill_failed: 'O seu pagamento foi aprovado, mas não conseguimos terminar a configuração da conta. Em alguns minutos, use Já pagou? abaixo.',
      invite_limit: 'Você já pediu o link de configuração muitas vezes hoje. Tente amanhã.',
      phone: 'Esse número de telefone não é válido. Digite o número sem o código do país.',
      country: 'Só aceitamos números dos Estados Unidos e Canadá (+1) ou do Brasil (+55).',
      brazil: 'Os códigos por mensagem para números do Brasil ainda não estão abertos. Escolha EUA ou Canadá (+1) e use um número dos EUA por enquanto.',
      network: 'Não foi possível falar com o Apex. Confira a sua conexão e tente de novo.',
      other: 'Algo deu errado. Tente de novo.'
    }
  };
  var L = PT ? PTX : EN;

  /* ---- small helpers ---- */
  var ss = function (op, k, v) {
    try { if (op === 'get') { return window.sessionStorage.getItem(k); } if (op === 'set') { window.sessionStorage.setItem(k, v); } else { window.sessionStorage.removeItem(k); } } catch (e) {}
    return null;
  };
  var stored = function (key, pattern) { var v = ss('get', key); return v && pattern.test(v) ? v : null; };
  /* The sign up token lives in sessionStorage (this tab) and in localStorage (any tab of this browser) for the 24 hour claim window. */
  var TOKEN_RE = /^[A-Za-z0-9_\-]{20,200}$/, TOKEN_MS = 24 * 3600 * 1000;
  var tokGet = function () {
    var v = stored('apexSignup', TOKEN_RE); if (v) { return v; }
    try {
      var o = JSON.parse(window.localStorage.getItem('apexSignupLS') || 'null');
      if (o && TOKEN_RE.test(o.v) && o.exp > Date.now()) { ss('set', 'apexSignup', o.v); return o.v; }
      window.localStorage.removeItem('apexSignupLS');
    } catch (e) {}
    return null;
  };
  var tokSet = function (v) { ss('set', 'apexSignup', v); try { window.localStorage.setItem('apexSignupLS', JSON.stringify({ v: v, exp: Date.now() + TOKEN_MS })); } catch (e) {} };
  var tokDel = function () { ss('del', 'apexSignup'); try { window.localStorage.removeItem('apexSignupLS'); } catch (e) {} };
  var STEPS = ['su-load', 'su-closed', 'su-nopick', 'su-details', 'su-code', 'su-agree', 'su-finishing', 'su-done', 'su-rec1', 'su-rec2'];
  var show = function (id) {
    STEPS.forEach(function (s) { $(s).hidden = s !== id; });
    window.scrollTo(0, 0);
    var h = $(id).querySelector('[data-focus]'); if (h) { h.focus(); }
  };
  var say = function (id, text) { var e = $(id); if (e) { e.textContent = text || ''; } };
  var busy = false;
  /* One request at a time. The button is off until the answer is back, so a second click cannot send twice. */
  var run = function (btn, busyText, work) {
    if (busy) { return; }
    busy = true; var was = btn.textContent; btn.disabled = true; btn.textContent = busyText;
    work(function () { busy = false; btn.disabled = false; btn.textContent = was; });
  };
  var call = function (path, body) {
    return window.fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, data: d || {} }; }); })
      .catch(function () { return { status: 0, data: {} }; });
  };
  /* Turns any answer into one of our own plain messages. The Worker's own wording is never shown. */
  var why = function (res) {
    var d = res.data, code = d.code || '';
    if (!code && res.status === 400) {
      var en = String(d.error_en || d.error || '');
      if (/^Invalid phone/i.test(en)) { code = 'phone'; } else if (/^We only accept/i.test(en)) { code = 'country'; } else if (/^Brazilian numbers/i.test(en)) { code = 'brazil'; }
    }
    if (res.status === 0) { code = 'network'; } else if (res.status >= 500) { code = 'unavailable'; } else if (res.status === 429 && !code) { code = 'too_many'; }
    return Object.prototype.hasOwnProperty.call(L.err, code) ? code : 'other';
  };
  var httpsUrl = function (u, host) {
    try { var x = new URL(u); return x.protocol === 'https:' && (!host || x.hostname === host || x.hostname.slice(-host.length - 1) === '.' + host) ? x.href : null; } catch (e) { return null; }
  };
  var phoneOk = function (country, v) {
    if (!/^[0-9()\-.\s]+$/.test(v)) { return false; }
    var n = v.replace(/\D/g, '').length;
    return country === '1' ? n === 10 : (n === 10 || n === 11);
  };

  /* The number is shaped as it is typed, the same as apexFormatPhoneByCountry in the app's nav.js. */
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

  /* ---- what the visit carries: plan, partner, source ---- */
  var q = new URLSearchParams(window.location.search);
  var planKind = q.get('plan'); if (!PLANS[planKind]) { planKind = stored('apexPlan', /^[a-z]{3,20}$/); } if (!PLANS[planKind]) { planKind = null; }
  var cycle = q.get('cycle') === 'year' ? 'year' : (q.get('cycle') === 'month' ? 'month' : stored('apexCycle', /^(month|year)$/) || 'month');
  if (planKind && !PLANS[planKind][cycle]) { cycle = 'month'; }
  if (q.get('plan') && planKind) { ss('set', 'apexPlan', planKind); ss('set', 'apexCycle', cycle); }
  var refSlug = stored('apexRef', /^[a-z2-7]{10,40}$/);
  /* ?src= codes of the short channel links; the same names as site.js. */
  var CHANNELS = { ig: 'Instagram', igbr: 'Instagram BR', fb: 'Facebook', fbbr: 'Facebook BR', yt: 'YouTube', ytbr: 'YouTube BR', li: 'LinkedIn' };
  var srcCode = stored('apexSrc', /^[a-z0-9-]{1,30}$/);
  var viaWord = srcCode === 'signin' ? 'website:signin' : (srcCode && Object.prototype.hasOwnProperty.call(CHANNELS, srcCode) ? CHANNELS[srcCode] : 'website');
  /* The guided answers (codes) come from the price page link and are kept for the visit and for new tabs; they are sent as the labels this page shows. */
  var LABELS = JSON.parse(root.getAttribute('data-answers') || '{}');
  var answers = (function () {
    var got = {}, saved = null, any = false;
    try { saved = JSON.parse(window.localStorage.getItem('apexAnswers') || 'null'); } catch (e) {}
    ['work', 'team', 'focus'].forEach(function (k) {
      var v = q.get(k) || (saved && saved[k]) || null;
      if (v && /^[a-z0-9]{1,20}$/.test(v) && LABELS[k] && Object.prototype.hasOwnProperty.call(LABELS[k], v)) { got[k] = v; any = true; }
    });
    if (any) { try { window.localStorage.setItem('apexAnswers', JSON.stringify(got)); } catch (e) {} }
    return got;
  })();
  var answerLabels = function () {
    var o = {}, any = false;
    ['work', 'team', 'focus'].forEach(function (k) { if (answers[k]) { o[k] = LABELS[k][answers[k]]; any = true; } });
    return any ? o : null;
  };
  /* The sandbox preview word from the page address, kept for this tab only so coming back from the payment page still works. */
  var previewWord = q.get('preview') || ss('get', 'apexPreview');
  if (q.get('preview')) { ss('set', 'apexPreview', q.get('preview')); }
  var openedAt = Date.now();
  var status = null;

  /* ---- the plan line ---- */
  if (planKind) {
    var p = PLANS[planKind];
    $('su-plan-text').textContent = L.plan(p.title, p[cycle]);
  }

  /* ---- step 1: details, and the code ---- */
  var country = $('f-country'); country.value = root.getAttribute('data-country') || '1';
  var recCountry = $('r-country'); recCountry.value = country.value;
  var phoneShape = function (select, input) {
    var apply = function () {
      input.placeholder = select.value === '55' ? '(11) 98765-4321' : '(407) 555-0123';
      if (input.value) { formatPhoneByCountry(input, select.value); }
    };
    select.addEventListener('change', apply);
    input.addEventListener('input', function () { formatPhoneByCountry(input, select.value); });
    apply();
  };
  phoneShape(country, $('f-phone'));
  phoneShape(recCountry, $('r-phone'));
  var cool = 0, timer = null;
  var tick = function () {
    var b = $('su-resend');
    if (cool > 0) { b.disabled = true; b.textContent = L.resendIn(cool); cool -= 1; timer = window.setTimeout(tick, 1000); }
    else { b.disabled = false; b.textContent = L.resend; }
  };
  var startCooldown = function (n) { window.clearTimeout(timer); cool = Math.max(0, Math.min(120, parseInt(n, 10) || 0)); tick(); };
  var details = null;
  var planKey = function () {
    var list = (status && status.plans) || [], i;
    for (i = 0; i < list.length; i++) { if (list[i].trade === planKind && list[i].interval === cycle) { return list[i].plan_key; } }
    return null;
  };
  var sendStart = function (btn, busyText, next, errId) {
    var name = $('f-name').value.trim(), biz = $('f-biz').value.trim(), num = $('f-phone').value.trim();
    var key = planKey();
    if (!key) { say(errId, L.err.plan_unknown); return; }
    var body = { business_name: biz, owner_name: name, country: country.value, phone: num, language: PT ? 'pt' : 'en', plan_key: key,
      affiliate_via: viaWord, website: $('f-web').value, elapsed_ms: Date.now() - openedAt };
    if (refSlug) { body.affiliate_ref = refSlug; }
    var al = answerLabels(); if (al) { body.answers = al; }
    var tok = tokGet(); if (tok) { body.token = tok; }
    run(btn, busyText, function (done) {
      /* The Worker fakes success for a form sent in under 3 seconds, so wait out the rest of that time first. */
      var wait = Math.max(0, 3300 - (Date.now() - openedAt));
      window.setTimeout(function () {
        body.elapsed_ms = Date.now() - openedAt;
        call('start', body).then(function (res) {
          done();
          if (res.status !== 200 || !res.data.token) { say(errId, L.err[why(res)]); return; }
          tokSet(res.data.token);
          try { window.localStorage.setItem('apexLang', PT ? 'pt' : 'en'); } catch (e) {}   /* a new tab opens in this language */
          say('su-code-text', (res.data.channel === 'whatsapp' ? L.sentWa : L.sent)(res.data.masked_phone || ''));
          say('e-code', ''); $('f-code').value = '';
          startCooldown(res.data.resend_in);
          next();
        });
      }, wait);
    });
  };
  $('su-details').addEventListener('submit', function (e) {
    e.preventDefault();
    say('e-name', ''); say('e-phone', ''); say('e-biz', ''); say('e-all', '');
    var bad = false;
    if (!$('f-name').value.trim()) { say('e-name', L.eName); bad = true; }
    if (!phoneOk(country.value, $('f-phone').value.trim())) { say('e-phone', L.ePhone); bad = true; }
    if (!$('f-biz').value.trim()) { say('e-biz', L.eBiz); bad = true; }
    if (bad) { return; }
    sendStart($('su-send'), L.sending, function () { show('su-code'); }, 'e-all');
  });
  $('su-resend').addEventListener('click', function () {
    say('e-code', '');
    sendStart($('su-resend'), L.sending, function () {}, 'e-code');
  });
  $('su-change').addEventListener('click', function () { say('e-all', ''); show('su-details'); });

  /* ---- step 2: the code ---- */
  $('su-code').addEventListener('submit', function (e) {
    e.preventDefault();
    var code = $('f-code').value.replace(/\s/g, '');
    if (!/^\d{6}$/.test(code)) { say('e-code', L.eCode); return; }
    say('e-code', '');
    run($('su-verify'), L.checking, function (done) {
      call('verify', { token: tokGet(), code: code }).then(function (res) {
        done();
        if (res.status === 200 && res.data.verified) { showAgree(); return; }
        var c = why(res);
        if (c === 'session_unknown') { tokDel(); say('e-all', L.err[c]); show('su-details'); return; }
        say('e-code', L.err[c]);
      });
    });
  });

  /* ---- step 3: terms, then Stripe ---- */
  var showAgree = function () {
    var text = status && (PT ? status.agreement_text_pt : status.agreement_text_en);
    $('su-terms').textContent = text || '';
    var links = $('su-links'); links.textContent = '';
    [[status && status.terms_url, PT ? 'Termos' : 'Terms'], [status && status.privacy_url, PT ? 'Privacidade' : 'Privacy']].forEach(function (x) {
      var u = x[0] && httpsUrl(x[0]); if (!u) { return; }
      var a = document.createElement('a'); a.href = u; a.target = '_blank'; a.rel = 'noopener'; a.className = 'more'; a.textContent = x[1]; links.appendChild(a);
    });
    var yearly = cycle === 'year';
    say('su-renew', planKind ? L.renews(PLANS[planKind][cycle], yearly) : '');
    say('su-cancel', L.howCancel);
    /* The refund rule is shown only when Apex has written one in the billing settings. */
    var refund = status && (PT ? status.refund_rule_pt : status.refund_rule_en);
    say('su-refund', refund || '');
    say('su-renew-label', L.renewBox(yearly)); say('su-adult-label', L.adultBox);
    $('f-agree').checked = false; $('f-renew').checked = false; $('f-adult').checked = false; say('e-agree', '');
    show('su-agree');
  };
  var loadStatus = function () {
    return window.fetch(API + 'status' + (previewWord ? '?preview=' + encodeURIComponent(previewWord) : '')).then(function (r) { return r.json(); }).then(function (d) { status = d && d.open ? d : null; return status; }).catch(function () { status = null; return null; });
  };
  $('su-agree').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!$('f-agree').checked || !$('f-renew').checked || !$('f-adult').checked) { say('e-agree', L.eAgree); return; }
    say('e-agree', '');
    run($('su-pay'), L.opening, function (done) {
      call('checkout', { token: tokGet(), terms_version: status && status.terms_version, renewal_consent: $('f-renew').checked, adult_business: $('f-adult').checked }).then(function (res) {
        if (res.status === 200 && res.data.paid && res.data.session_id) { done(); finishWith(res.data.session_id); return; }
        var url = res.status === 200 ? httpsUrl(res.data.checkout_url, 'stripe.com') : null;
        if (url) { window.location.assign(url); return; }   /* the button stays off while the browser leaves */
        done();
        var c = why(res);
        if (c === 'terms_changed') { loadStatus().then(function () { showAgree(); say('e-agree', L.err[c]); }); return; }
        if (c === 'session_unknown' || c === 'phone_unverified') { tokDel(); say('e-all', L.err[c]); show('su-details'); return; }
        say('e-agree', L.err[c]);
      });
    });
  });

  /* ---- the finish: back from Stripe with ?paid=1&session_id=cs_... ---- */
  var showDone = function (inviteUrl) {
    var u = httpsUrl(inviteUrl);
    if (!u) { say('e-fin', L.err.other); return; }
    $('su-invite').href = u; $('su-invite-wrap').hidden = false;
    var app = httpsUrl(root.getAttribute('data-app')); if (app) { $('su-signin').href = app; }
    tokDel(); try { window.localStorage.removeItem('apexAnswers'); } catch (e) {} ['apexSignupSid', 'apexPlan', 'apexCycle'].forEach(function (k) { ss('del', k); });
    show('su-done');
  };
  var finishWith = function (sid, tries) {
    tries = tries || 0;
    say('e-fin', ''); $('su-fin-retry').hidden = true; show('su-finishing');
    call('finish', { token: tokGet(), session_id: sid }).then(function (res) {
      if (res.status === 200 && res.data.invite_url) { showDone(res.data.invite_url); return; }
      var c = why(res);
      if ((c === 'in_progress' || c === 'not_paid') && tries < 24) { window.setTimeout(function () { finishWith(sid, tries + 1); }, 2500); return; }
      say('e-fin', L.err[c]);
      $('su-fin-retry').hidden = false;
      $('su-fin-retry').onclick = function () { finishWith(sid, 0); };
    });
  };

  /* ---- already paid: get the setup link by phone ---- */
  var recoverOpen = function (note, paid) { say('e-rec1', note || ''); $('su-rec-paid').hidden = !paid; show('su-rec1'); };
  [].forEach.call(document.querySelectorAll('[data-rec], #su-rec-open'), function (b) { b.addEventListener('click', function () { recoverOpen(''); }); });
  $('su-rec-back').addEventListener('click', function () { if (!planKind) { window.location.assign('pay.html'); return; } show(status ? 'su-details' : 'su-closed'); });
  $('su-rec1').addEventListener('submit', function (e) {
    e.preventDefault();
    say('e-rec1', '');
    if (!phoneOk(recCountry.value, $('r-phone').value.trim())) { say('e-rec1', L.ePhone); return; }
    run($('su-rec-send'), L.sending, function (done) {
      call('recover/start', { country: recCountry.value, phone: $('r-phone').value.trim() }).then(function (res) {
        done();
        if (res.status !== 200) { say('e-rec1', L.err[why(res)]); return; }
        $('r-code').value = ''; say('e-rec2', ''); show('su-rec2');
      });
    });
  });
  $('su-rec2').addEventListener('submit', function (e) {
    e.preventDefault();
    var code = $('r-code').value.replace(/\s/g, '');
    if (!/^\d{6}$/.test(code)) { say('e-rec2', L.eCode); return; }
    say('e-rec2', '');
    run($('su-rec-verify'), L.checking, function (done) {
      call('recover/verify', { country: recCountry.value, phone: $('r-phone').value.trim(), code: code }).then(function (res) {
        done();
        if (res.status === 200 && res.data.invite_url) { showDone(res.data.invite_url); return; }
        say('e-rec2', L.err[why(res)]);
      });
    });
  });

  /* ---- start ---- */
  var sid = q.get('session_id');
  var cameBack = q.get('paid') === '1' && sid && /^cs_[A-Za-z0-9_]{1,200}$/.test(sid);
  if (cameBack) { ss('set', 'apexSignupSid', sid); }
  if (q.get('paid') || q.get('canceled') || q.get('session_id')) { try { window.history.replaceState(null, '', window.location.pathname); } catch (e) {} }
  var savedSid = stored('apexSignupSid', /^cs_[A-Za-z0-9_]{1,200}$/);

  if (cameBack || (savedSid && !q.get('canceled') && tokGet())) {
    if (!tokGet()) { loadStatus().then(function () { recoverOpen(L.noDevice, true); }); }
    else { finishWith(cameBack ? sid : savedSid, 0); }
    return;
  }
  /* From the pay page: somebody who paid and lost the page gets back in with their phone number. */
  if (q.get('recover')) { loadStatus().then(function () { recoverOpen(''); }); return; }
  loadStatus().then(function (s) {
    if (!s) { show('su-closed'); return; }
    if (!planKind) { show('su-nopick'); return; }
    if (q.get('canceled') === '1' && tokGet()) { showAgree(); say('e-agree', L.canceled); return; }
    /* The team size is asked before sign up. Unknown: the questions first. Bigger than the plan includes: the waitlist. */
    if (!answers.team) { show('su-nopick'); return; }
    if (parseInt(answers.team, 10) > (planKind === 'cleaning' ? 10 : 5)) {
      window.location.replace('start.html?' + ['work', 'team', 'focus'].filter(function (k) { return answers[k]; }).map(function (k) { return k + '=' + answers[k]; }).join('&'));
      return;
    }
    show('su-details');
  });
})();
