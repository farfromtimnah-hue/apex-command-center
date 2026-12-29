/* Pay first. One question (the kind of work), then Stripe. After payment the same page sets up the sign in:
   a passkey (one text code first, which the passkey service requires).
   The page never decides that somebody paid: the Worker asks Stripe. Plain JavaScript, no libraries, no secrets.
   Routes (POST, JSON): signup/go, signup/setup, signup/setup-phone, passkey-invite/*. */
(function () {
  var root = document.getElementById('pay');
  if (!root) { return; }
  var API = root.getAttribute('data-api'), APP = root.getAttribute('data-app');
  var KINDS = JSON.parse(root.getAttribute('data-kinds'));
  var PT = document.documentElement.lang.indexOf('pt') === 0;
  var $ = function (id) { return document.getElementById(id); };
  var L = PT ? {
    opening: 'Abrindo o pagamento...', wait: 'Só um momento...', checking: 'Verificando...',
    sent: function (m) { return 'Enviamos um código por mensagem de texto para ' + m + '.'; },
    resend: 'Enviar um novo código', resendIn: function (n) { return 'Enviar um novo código em ' + n + 's'; },
    eCode: 'Digite os 6 números da mensagem.', eName: 'Digite o seu nome.', ePhone: 'Digite um número de telefone.', eBiz: 'Digite o nome do seu negócio.',
    noCode: 'Para este número o código por mensagem não está disponível. Use um número dos EUA ou do Canadá, ou escreva para support@resonateai.online.',
    noPasskey: 'Este navegador não cria passkeys. Abra este link no Safari ou no Chrome, em outro celular ou em um computador. O seu pagamento está guardado.',
    cancelled: 'A criação da passkey foi cancelada. Toque de novo.',
    copied: 'Link copiado.', copyBelow: 'Copie o link abaixo.',
    err: {
      not_open: 'A assinatura não está aberta agora.', plan_unknown: 'Esse plano não está disponível agora.', not_paid: 'Ainda não recebemos o seu pagamento. Espere um momento e tente de novo.',
      in_progress: 'Quase lá. Ainda estamos criando a sua conta.', account_exists: 'Esta conta já está pronta. Entre no Apex.',
      session_unknown: 'Não encontramos este pagamento. Se você pagou, escreva para support@resonateai.online.',
      link_expired: 'Este link venceu. Escreva para support@resonateai.online e enviamos um novo.',
      fulfill_failed: 'O seu pagamento foi aprovado, mas não conseguimos terminar a conta. Escreva para support@resonateai.online.',
      too_many: 'Muitas tentativas. Espere um pouco e tente de novo.',
      code: 'Esse código não funcionou. Peça um novo código.', network: 'Não foi possível falar com o Apex. Confira a sua conexão e tente de novo.',
      other: 'Algo deu errado. Tente de novo.' },
    nota: function (w) { return 'Entrou na lista de espera pelo site. Tipo de serviço: ' + w + '.'; }
  } : {
    opening: 'Opening payment...', wait: 'One moment...', checking: 'Checking...',
    sent: function (m) { return 'We sent a code by text message to ' + m + '.'; },
    resend: 'Send a new code', resendIn: function (n) { return 'Send a new code in ' + n + 's'; },
    eCode: 'Type the 6 numbers from the message.', eName: 'Please type your name.', ePhone: 'Please type a phone number.', eBiz: 'Please type your business name.',
    noCode: 'A text code is not available for this number. Use a US or Canada number, or write to support@resonateai.online.',
    noPasskey: 'This browser cannot make a passkey. Open this link in Safari or Chrome, on another phone or on a computer. Your payment is saved.',
    cancelled: 'Passkey setup was cancelled. Tap again.',
    copied: 'Link copied.', copyBelow: 'Copy the link below.',
    err: {
      not_open: 'Subscribing is not open right now.', plan_unknown: 'That plan is not available right now.', not_paid: 'We have not received your payment yet. Please wait a moment and try again.',
      in_progress: 'Almost there. We are still creating your account.', account_exists: 'This account is already set up. Sign in to Apex.',
      session_unknown: 'We could not find this payment. If you paid, write to support@resonateai.online.',
      link_expired: 'This link has expired. Write to support@resonateai.online and we will send a new one.',
      fulfill_failed: 'Your payment went through, but we could not finish your account. Write to support@resonateai.online.',
      too_many: 'Too many tries. Please wait a while and try again.',
      code: 'That code did not work. Ask for a new code.', network: 'We could not reach Apex. Check your connection and try again.',
      other: 'Something went wrong. Please try again.' },
    nota: function (w) { return 'Joined the waitlist on the website. Kind of work: ' + w + '.'; }
  };

  var ls = function (op, k, v) {
    try { if (op === 'get') { return window.localStorage.getItem(k); } if (op === 'set') { window.localStorage.setItem(k, v); } else { window.localStorage.removeItem(k); } } catch (e) {}
    return null;
  };
  var ss = function (op, k, v) {
    try { if (op === 'get') { return window.sessionStorage.getItem(k); } if (op === 'set') { window.sessionStorage.setItem(k, v); } else { window.sessionStorage.removeItem(k); } } catch (e) {}
    return null;
  };
  var VIEWS = ['pv-pick', 'pv-plans', 'pv-wait', 'pv-joined', 'pv-busy', 'pv-code', 'pv-create', 'pv-phone', 'pv-stuck', 'pv-done'];
  var ART = JSON.parse(root.getAttribute('data-art'));
  /* The plan screen: the picked kind of work's cover photo behind, its plan boxes in front. */
  var plans = function (group, key) {
    var a = ART[key] || ART['else'], stage = $('pv-plans');
    $('plans-pic').src = (root.getAttribute('data-up') || '') + 'img/' + a[0];
    stage.style.setProperty('--desktop', a[1]); stage.style.setProperty('--phone', a[2]); stage.style.setProperty('--zoom', 1);
    stage.classList.toggle('mk-below', !!a[3]);
    [].forEach.call(document.querySelectorAll('.plan[data-group]'), function (p) { p.classList.toggle('show', p.getAttribute('data-group') === group); });
    $('plans-h').textContent = $('plans-h').getAttribute('data-' + group);
    $('docs-english').hidden = group !== 'building';
    show('pv-plans');
  };
  var show = function (id) {
    $('pv-plans').classList.toggle('mk-stage', id === 'pv-plans'); $('pv-plans').classList.toggle('mk-on', id === 'pv-plans');
    VIEWS.forEach(function (v) { $(v).hidden = v !== id; });
    window.scrollTo(0, 0);
    var f = $(id).querySelector('[data-focus]'); if (f) { f.focus(); }
  };
  var say = function (id, text) { $(id).textContent = text || ''; };
  var post = function (path, body) {
    return window.fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, data: d || {} }; }); })
      .catch(function () { return { status: 0, data: {} }; });
  };
  var why = function (res) {
    var c = res.data.code || '';
    if (res.status === 0) { c = 'network'; } else if (res.status === 429 && !c) { c = 'too_many'; }
    return L.err[c] ? c : 'other';
  };
  var busy = function (text) { say('busy-text', text); say('busy-err', ''); $('busy-retry').hidden = true; $('busy-again').hidden = true; show('pv-busy'); };

  var q = new URLSearchParams(window.location.search);
  var hash = /^#k=([A-Za-z0-9_\-]{20,200})$/.exec(window.location.hash);
  var refSlug = ss('get', 'apexRef'); if (!/^[a-z2-7]{10,40}$/.test(refSlug || '')) { refSlug = null; }
  var CHANNELS = { ig: 'Instagram', igbr: 'Instagram BR', fb: 'Facebook', fbbr: 'Facebook BR', yt: 'YouTube', ytbr: 'YouTube BR', li: 'LinkedIn' };
  var src = ss('get', 'apexSrc');
  var channel = src === 'signin' ? 'website:signin' : (src && Object.prototype.hasOwnProperty.call(CHANNELS, src) ? CHANNELS[src] : 'website');
  var preview = q.get('preview') || ss('get', 'apexPreview'); if (q.get('preview')) { ss('set', 'apexPreview', q.get('preview')); }

  /* ---- the one question, then Stripe ---- */
  var work = null, going = false;
  var go = function (plan, cycle) {
    if (going) { return; }
    going = true; busy(L.opening);
    post('signup/go', { plan_key: (plan === 'construction' ? 'construction_247' : plan) + '_' + cycle, language: PT ? 'pt' : 'en', work: work ? KINDS[work][0] : null,
      affiliate_ref: refSlug || undefined, affiliate_via: channel, website: $('pay-trap').value, preview: preview || undefined }).then(function (res) {
      var url = null;
      try { var x = new URL(res.data.checkout_url); if (x.protocol === 'https:' && /(^|\.)stripe\.com$/.test(x.hostname)) { url = x.href; } } catch (e) {}
      if (url) { if (window.apexVisit) { window.apexVisit('pay'); } window.location.assign(url); return; }
      going = false; say('pick-err', L.err[why(res)]); show('pv-pick');
    });
  };
  var picked = function (k) {
    work = k; say('pick-err', '');
    var plan = KINDS[k][1];
    if (plan === 'construction') { plans('building', k); return; }
    if (plan === 'cleaning') { plans('cleaning', k); return; }
    say('e-all', ''); show('pv-wait');
  };
  [].forEach.call(document.querySelectorAll('[data-work]'), function (b) { b.addEventListener('click', function () { picked(b.getAttribute('data-work')); }); });
  [].forEach.call(document.querySelectorAll('[data-go]'), function (b) {
    b.addEventListener('click', function () { go(b.getAttribute('data-go'), $('c-y').checked ? 'year' : 'month'); });
  });
  [].forEach.call(document.querySelectorAll('[data-back]'), function (b) { b.addEventListener('click', function () { show('pv-pick'); }); });
  window.addEventListener('pageshow', function (e) { if (e.persisted) { going = false; show('pv-pick'); } });

  /* Kinds of work with no price yet: the waitlist, the same intake the site already uses. */
  var openedAt = Date.now();
  $('pv-wait').addEventListener('submit', function (e) {
    e.preventDefault();
    var name = $('f-name').value.trim(), phone = $('f-phone').value.trim(), biz = $('f-biz').value.trim(), okPhone = /^[0-9+()\-.\s]{7,60}$/.test(phone);
    say('e-name', name ? '' : L.eName); say('e-phone', okPhone ? '' : L.ePhone); say('e-biz', biz ? '' : L.eBiz);
    if (!name || !biz || !okPhone) { return; }
    var label = KINDS[work][0], base = root.getAttribute('data-waitlist'), fallback = root.getAttribute('data-slug');
    var body = { nome: name, telefone: phone, email: null, empresa: biz, setor: label, nota: L.nota(label), idioma: PT ? 'pt' : 'en', website: $('f-web').value, elapsed_ms: Date.now() - openedAt };
    var send = function (slug) {
      var b = {}, k; for (k in body) { b[k] = body[k]; }
      if (slug === fallback) { b.origem = 'website'; b.origem_detalhe = channel; }
      return window.fetch(base + slug, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    };
    var slug = refSlug || fallback;
    $('wait-send').disabled = true; say('e-all', '');
    send(slug).then(function (r) { return r.status === 404 && slug !== fallback ? send(fallback) : r; })
      .then(function (r) { if (!r.ok) { throw new Error('status ' + r.status); } show('pv-joined'); })
      .catch(function () { $('wait-send').disabled = false; say('e-all', L.err.network); });
  });

  /* ---- after payment: set up the sign in ---- */
  var who = null;      /* { session_id } or { key } */
  var info = null;     /* the last signup/setup answer */
  var invite = null, options = null, cool = 0, timer = null;
  var passkeys = !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create);
  var withWho = function (extra) { var o = {}, k; for (k in who) { o[k] = who[k]; } for (k in extra) { o[k] = extra[k]; } return o; };
  var forget = function () { ls('del', 'apexPaid'); ss('del', 'apexInvite'); ss('del', 'apexSentFor'); };
  var done = function () { forget(); show('pv-done'); };
  var enter = function (d) {
    forget();
    ls('set', 'apex_client_token', d.token); ls('set', 'apex_client_id', d.client_id); ls('set', 'apex_client_name', d.client_name || '');
    window.location.href = APP + 'portal.html';
  };
  /* Anyone who cannot finish here keeps the way back: the same setup in another browser or on another device. */
  var setupLink = function () {
    var base = window.location.origin + window.location.pathname;
    return who.key ? base + '#k=' + who.key : base + '?paid=1&session_id=' + who.session_id;
  };
  var stuck = function (note) { say('stuck-note', note || ''); say('link-note', ''); $('link-field').hidden = true; show('pv-stuck'); };
  var setup = function (tries) {
    busy(L.wait);
    var kept = ss('get', 'apexInvite');
    post('signup/setup', withWho({ have_invite: !!kept })).then(function (res) {
      if (res.status === 200 && res.data.done) { done(); return; }
      if (res.status === 200 && res.data.ready) {
        info = res.data; invite = res.data.invite || kept; if (invite) { ss('set', 'apexInvite', invite); }
        if (!passkeys) { stuck(L.noPasskey); return; }
        if (!info.can_text || !invite) { say('e-phone2', L.noCode); show('pv-phone'); return; }
        startCode(); return;
      }
      var c = why(res);
      if ((c === 'in_progress' || c === 'not_paid' || c === 'too_many') && (tries || 0) < 24) { window.setTimeout(function () { setup((tries || 0) + 1); }, 3500); return; }
      if (c === 'account_exists') { done(); return; }
      busy(''); say('busy-err', L.err[c]); $('busy-retry').hidden = false; $('busy-again').hidden = c !== 'not_paid' && c !== 'session_unknown';
    });
  };
  $('busy-retry').addEventListener('click', function () { setup(0); });
  $('busy-again').addEventListener('click', function () { forget(); show('pv-pick'); });

  var tick = function () {
    var b = $('code-resend');
    if (cool > 0) { b.disabled = true; b.textContent = L.resendIn(cool); cool -= 1; timer = window.setTimeout(tick, 1000); } else { b.disabled = false; b.textContent = L.resend; }
  };
  var cooldown = function (n) { window.clearTimeout(timer); cool = Math.max(0, Math.min(120, parseInt(n, 10) || 0)); tick(); };
  /* A number that already has an Apex passkey confirms with it, on the invite page. */
  var usePasskeyPage = function () { window.location.href = APP + 'invite-login.html?t=' + encodeURIComponent(invite); };
  /* A link that is used up or replaced gets one fresh one, so nobody is stuck on a dead link. */
  var renewed = false;
  var renew = function () {
    if (renewed) { return false; }
    renewed = true; ss('del', 'apexInvite'); ss('del', 'apexSentFor'); setup(0);
    return true;
  };
  var sendCode = function () {
    say('e-code', '');
    post('passkey-invite/send-code', { t: invite }).then(function (res) {
      if (res.data.code === 'use_passkey') { usePasskeyPage(); return; }
      if (res.status !== 200) { if (res.status !== 0 && renew()) { return; } say('e-code', L.err.code); cooldown(0); return; }
      say('code-sent', L.sent(info.masked_phone)); cooldown(res.data.resend_in);
    });
  };
  var startCode = function () {
    say('e-code', ''); $('f-code').value = ''; say('code-sent', L.sent(info.masked_phone)); show('pv-code');
    if (ss('get', 'apexSentFor') !== invite) { ss('set', 'apexSentFor', invite); sendCode(); } else { cooldown(0); }
  };
  var verifying = false;
  var verify = function () {
    var code = $('f-code').value.replace(/\D/g, '');
    if (code.length !== 6) { say('e-code', L.eCode); return; }
    if (verifying) { return; }
    verifying = true; say('e-code', L.checking);
    post('passkey-invite/verify-code', { t: invite, code: code }).then(function (res) {
      verifying = false;
      if (res.data.code === 'use_passkey') { usePasskeyPage(); return; }
      if (res.status !== 200 || !res.data.options) { if (res.data.restart && renew()) { return; } say('e-code', L.err.code); return; }
      options = res.data.options; say('e-create', ''); show('pv-create');
    });
  };
  /* Six digits are enough: an autofilled code goes on by itself. */
  $('f-code').addEventListener('input', function () { if ($('f-code').value.replace(/\D/g, '').length === 6) { verify(); } });
  $('pv-code').addEventListener('submit', function (e) { e.preventDefault(); verify(); });
  $('code-resend').addEventListener('click', function () { $('f-code').value = ''; sendCode(); });
  $('code-change').addEventListener('click', function () { say('e-phone2', ''); show('pv-phone'); });
  [].forEach.call(document.querySelectorAll('[data-stuck]'), function (b) { b.addEventListener('click', function () { stuck(''); }); });
  $('link-copy').addEventListener('click', function () {
    var f = $('link-field'); f.value = setupLink(); f.hidden = false; say('link-note', L.copyBelow);
    if (navigator.clipboard) { navigator.clipboard.writeText(f.value).then(function () { say('link-note', L.copied); }, function () {}); }
  });
  $('stuck-back').addEventListener('click', function () { setup(0); });
  $('pv-phone').addEventListener('submit', function (e) {
    e.preventDefault();
    say('e-phone2', '');
    post('signup/setup-phone', withWho({ country: $('f-country').value, phone: $('f-phone2').value.trim() })).then(function (res) {
      if (res.status === 200 && res.data.done) { done(); return; }
      if (res.status !== 200 || !res.data.ready) { say('e-phone2', res.status === 400 ? L.ePhone : L.err[why(res)]); return; }
      info = res.data; invite = res.data.invite || null;
      if (!invite || !info.can_text) { say('e-phone2', L.noCode); return; }
      ss('set', 'apexInvite', invite); startCode();
    });
  });

  var toBuf = function (s) {
    var b = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (b.length % 4) { b += '='; }
    var bin = window.atob(b), out = new Uint8Array(bin.length), i; for (i = 0; i < bin.length; i++) { out[i] = bin.charCodeAt(i); }
    return out.buffer;
  };
  var fromBuf = function (buf) {
    var a = new Uint8Array(buf), s = '', i; for (i = 0; i < a.length; i++) { s += String.fromCharCode(a[i]); }
    return window.btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  $('create-go').addEventListener('click', function () {
    var pk = {}, k; for (k in options) { pk[k] = options[k]; }
    pk.challenge = toBuf(options.challenge);
    pk.user = { id: toBuf(options.user.id), name: options.user.name, displayName: options.user.displayName };
    if (options.excludeCredentials) { pk.excludeCredentials = options.excludeCredentials.map(function (c) { return { type: c.type || 'public-key', id: toBuf(c.id), transports: c.transports }; }); }
    var btn = $('create-go'); btn.disabled = true; say('e-create', '');
    /* Called straight from the tap: Safari requires it. */
    navigator.credentials.create({ publicKey: pk }).then(function (cred) {
      var r = cred.response, out = { id: cred.id, rawId: fromBuf(cred.rawId), type: cred.type || 'public-key',
        response: { clientDataJSON: fromBuf(r.clientDataJSON), attestationObject: fromBuf(r.attestationObject) },
        clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {} };
      if (r.getTransports) { out.response.transports = r.getTransports(); }
      if (cred.authenticatorAttachment) { out.authenticatorAttachment = cred.authenticatorAttachment; }
      /* 18 or over and signing up for a business was agreed on the payment page. */
      return post('passkey-invite/register', { t: invite, adult_confirmed: true, credential: JSON.stringify(out) });
    }).then(function (res) {
      btn.disabled = false;
      if (res.status === 200 && res.data.token) { enter(res.data); return; }
      say('e-create', L.err.other);
    }).catch(function () { btn.disabled = false; say('e-create', L.cancelled); });
  });

  /* ---- start ---- */
  var sid = q.get('session_id');
  if (hash) { who = { key: hash[1] }; }
  else if (sid && /^cs_[A-Za-z0-9_]{1,200}$/.test(sid)) { who = { session_id: sid }; }
  else if (!q.get('plan')) {
    try { var kept = JSON.parse(ls('get', 'apexPaid') || 'null'); if (kept && kept.exp > Date.now()) { who = kept.who; } } catch (e) {}
  }
  if (who) {
    ls('set', 'apexPaid', JSON.stringify({ who: who, exp: Date.now() + 30 * 24 * 3600 * 1000 }));
    try { window.history.replaceState(null, '', window.location.pathname); } catch (e) {}
    setup(0);
    return;
  }
  var plan = q.get('plan'), cycle = q.get('cycle') === 'year' ? 'year' : 'month';
  var asked = q.get('work'); if (asked && Object.prototype.hasOwnProperty.call(KINDS, asked)) { work = asked; }
  try { window.history.replaceState(null, '', window.location.pathname); } catch (e) {}
  /* A price button already names the plan: straight to its monthly or yearly choice and payment. */
  if (plan === 'construction') { if (cycle === 'year') { $('c-y').checked = true; } plans('building', work || 'general'); return; }
  if (plan === 'cleaning') { if (q.get('cycle')) { go('cleaning', cycle); } else { plans('cleaning', 'cleaning'); } return; }
  show('pv-pick');
})();
