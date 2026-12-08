/* The move page for a consulting client whose account staff turned off. The link carries a key after the #.
   Without the key the page stays as written. Routes (POST, JSON): status, checkout, finish. */
(function () {
  var API = 'https://apex-api.farfromtimnah.workers.dev/api/move/';
  var APP = 'https://apex.resonateai.online/portal.html';
  var loc = window.location;
  function store(k, v) {
    try { if (v !== undefined) { window.sessionStorage.setItem(k, v); } return window.sessionStorage.getItem(k) || ''; }
    catch (e) { console.log('storage not available'); return v || ''; }
  }
  var query = new URLSearchParams(loc.search || '');
  var fromLink = (String(loc.hash || '').match(/^#m=(mov_[a-f0-9]{64})$/) || [])[1];
  var token = fromLink ? store('apexMove', fromLink) : store('apexMove');
  if (!token) { return; }
  // The key is taken out of the address bar at once.
  if (fromLink) { try { window.history.replaceState(null, '', loc.pathname + loc.search); } catch (e) { console.log('address not cleared'); } }
  var asked = query.get('lang') || store('apexMoveLang');
  var lang = asked === 'en' || asked === 'pt' ? asked : (String(document.documentElement.lang || document.documentElement.getAttribute('lang') || '').indexOf('pt') === 0 ? 'pt' : 'en');
  if (query.get('lang')) { store('apexMoveLang', lang); }
  var TEXT = {
    en: {
      title: 'Move your account', wait: 'One moment...', line: 'Your consulting access is turned off. Your records stay with you.',
      what: 'You keep the account you already have. Money owed for consulting stays on the consulting side.',
      kind: 'Kind of business', cleaning: 'Cleaning', construction: 'Building and remodeling', yearly: ', yearly', monthly: ', monthly',
      every: function (y) { return 'It renews automatically every ' + (y ? 'year' : 'month') + ' until you cancel.'; },
      cancel: 'To cancel: sign in to Apex, open Settings, then Billing, and choose Cancel subscription.',
      renewBox: function (y) { return 'I agree that the subscription renews automatically every ' + (y ? 'year' : 'month') + ' at the price shown until I cancel. I can cancel at any time in Apex: Settings, Billing, Cancel subscription.'; },
      agree: 'I have read this and I agree.', adult: 'I confirm that I am 18 or older and that I am signing up for a business.',
      terms: 'Terms', privacy: 'Privacy', pay: 'Go to payment', opening: 'Opening payment...', pick: 'Choose the kind of business.', tick: 'Tick all three boxes to continue.',
      fail: 'That did not work. Please try again.', changed: 'The terms changed. Reload the page and read them again.',
      done: 'Your account is moved.', sign: 'Sign in the same way as before.', open: 'Open Apex', checking: 'Confirming your payment...',
      slow: 'Your payment is still being confirmed. Try again in a minute.', retry: 'Try again', canceled: 'The payment was canceled. Nothing was charged.',
      link_expired: 'This link has expired. Sign in to Apex again to get a new one.', moved: 'Your account is already moved.',
      not_open: 'Moving your account is not open yet. Contact support and we will talk it through with you.'
    },
    pt: {
      title: 'Mude a sua conta', wait: 'Um momento...', line: 'O seu acesso de consultoria está desativado. Os seus registros continuam com você.',
      what: 'Você continua com a conta que já tem. O que está em aberto da consultoria fica do lado da consultoria.',
      kind: 'Tipo de negócio', cleaning: 'Limpeza', construction: 'Construção e reformas', yearly: ', anual', monthly: ', mensal',
      every: function (y) { return 'Renova automaticamente ' + (y ? 'todo ano' : 'todo mês') + ' até você cancelar.'; },
      cancel: 'Para cancelar: entre no Apex, abra Ajustes, depois Faturamento, e escolha Cancelar assinatura.',
      renewBox: function (y) { return 'Concordo que a assinatura se renova automaticamente ' + (y ? 'todo ano' : 'todo mês') + ' pelo preço mostrado até eu cancelar. Posso cancelar quando quiser no Apex: Ajustes, Faturamento, Cancelar assinatura.'; },
      agree: 'Li e concordo.', adult: 'Confirmo que tenho 18 anos ou mais e que estou assinando para um negócio.',
      terms: 'Termos', privacy: 'Privacidade', pay: 'Ir para o pagamento', opening: 'Abrindo o pagamento...', pick: 'Escolha o tipo de negócio.', tick: 'Marque as três caixas para continuar.',
      fail: 'Não deu certo. Tente novamente.', changed: 'Os termos mudaram. Recarregue a página e leia de novo.',
      done: 'A sua conta foi mudada.', sign: 'Entre do mesmo jeito de antes.', open: 'Abrir o Apex', checking: 'Confirmando o seu pagamento...',
      slow: 'O seu pagamento ainda está sendo confirmado. Tente novamente em um minuto.', retry: 'Tentar novamente', canceled: 'O pagamento foi cancelado. Nada foi cobrado.',
      link_expired: 'Este link expirou. Entre no Apex de novo para receber um novo.', moved: 'A sua conta já foi mudada.',
      not_open: 'A mudança de conta ainda não está aberta. Fale com o suporte e conversamos com você.'
    }
  };
  var T = TEXT[lang];
  var main = document.getElementById('main');
  if (!main) { return; }

  function add(parent, tag, text, cls) {
    var e = document.createElement(tag);
    if (text) { e.textContent = text; }
    if (cls) { e.className = cls; }
    parent.appendChild(e);
    return e;
  }
  var box;
  function screen() {
    main.textContent = '';
    box = add(add(main, 'section', '', 'band'), 'div', '', 'wrap fields');
    box.setAttribute('style', 'padding-top:7rem');
    add(box, 'h1', T.title);
    return box;
  }
  function post(route, body) {
    body.token = token;
    return window.fetch(API + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, json: j || {} }; }); });
  }
  function appLink() { var a = add(box, 'a', T.open, 'btn'); a.setAttribute('href', APP); }
  function done(text) { screen(); add(box, 'p', text); add(box, 'p', T.sign); appLink(); }
  function refused(code) {
    if (code === 'moved') { done(T.moved); return; }
    screen();
    add(box, 'p', code === 'link_expired' ? T.link_expired : (code === 'not_open' ? T.not_open : T.fail));
  }

  function finish(sessionId) {
    screen();
    add(box, 'p', T.checking);
    function again() {
      screen();
      add(box, 'p', T.slow);
      var b = add(box, 'button', T.retry, 'btn');
      b.addEventListener('click', function () { finish(sessionId); });
    }
    post('finish', { session_id: sessionId }).then(function (r) {
      if (r.ok && r.json.moved) { done(T.done); return; }
      if (r.json.code === 'link_expired' || r.json.code === 'not_open') { refused(r.json.code); return; }
      again();
    }).catch(again);
  }

  function link(parent, url, text) {
    if (!url || url.indexOf('https://') !== 0) { return; }
    var a = add(parent, 'a', text);
    a.setAttribute('href', url);
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener');
    add(parent, 'span', ' ');
  }
  function tickBox(text) {
    var row = add(box, 'label', '', 'su-check');
    var input = add(row, 'input');
    input.type = 'checkbox';
    var words = add(row, 'span', ' ' + text);
    return { input: input, words: words };
  }

  function offer(d) {
    screen();
    add(box, 'p', d.business_name);
    add(box, 'p', T.line);
    add(box, 'p', T.what);
    if (query.get('canceled')) { add(box, 'p', T.canceled); }
    var plans = d.plans || [];
    var picked = plans.length === 1 ? plans[0] : null;
    var radios = [];
    if (plans.length > 1) {
      add(box, 'p', T.kind);
      plans.forEach(function (p) {
        var row = add(box, 'label', '', 'su-check');
        var input = add(row, 'input');
        input.type = 'radio';
        input.name = 'kind';
        var several = plans.filter(function (x) { return x.trade === p.trade; }).length > 1;
        add(row, 'span', ' ' + (T[p.trade] || p.trade) + (several ? (p.interval === 'year' ? T.yearly : T.monthly) : ''));
        input.addEventListener('change', function () { picked = p; show(); });
        radios.push(input);
      });
    }
    var price = add(box, 'p');
    var renews = add(box, 'p');
    add(box, 'p', T.cancel);
    add(box, 'p', lang === 'pt' ? d.refund_rule_pt : d.refund_rule_en);
    add(box, 'p', lang === 'pt' ? d.agreement_text_pt : d.agreement_text_en).setAttribute('style', 'white-space:pre-wrap');
    var links = add(box, 'p');
    link(links, d.terms_url, T.terms);
    link(links, d.privacy_url, T.privacy);
    var agree = tickBox(T.agree), renewal = tickBox(T.renewBox(false)), adult = tickBox(T.adult);
    var error = add(box, 'p', '', 'err-all');
    error.setAttribute('role', 'alert');
    var pay = add(box, 'button', T.pay, 'btn');
    function show() {
      if (!picked) { return; }
      price.textContent = picked.price || '';
      renews.textContent = T.every(picked.interval === 'year');
      renewal.words.textContent = ' ' + T.renewBox(picked.interval === 'year');
      error.textContent = '';
    }
    show();
    pay.addEventListener('click', function () {
      if (!picked) { error.textContent = T.pick; return; }
      if (!agree.input.checked || !renewal.input.checked || !adult.input.checked) { error.textContent = T.tick; return; }
      error.textContent = '';
      pay.disabled = true;
      pay.textContent = T.opening;
      function fail(text) { pay.disabled = false; pay.textContent = T.pay; error.textContent = text || T.fail; }
      post('checkout', { plan_key: picked.plan_key, terms_version: d.terms_version, language: lang, renewal_consent: true, adult_business: true }).then(function (r) {
        if (r.ok && typeof r.json.url === 'string' && r.json.url.indexOf('https://') === 0) { loc.assign(r.json.url); return; }
        fail(r.json.code === 'terms_changed' ? T.changed : T.fail);
      }).catch(function () { fail(); });
    });
  }

  if (query.get('paid') && query.get('session_id')) { finish(query.get('session_id')); return; }
  screen();
  add(box, 'p', T.wait);
  post('status', {}).then(function (r) {
    if (!r.ok) { refused(r.json.code); return; }
    // The business's own language, unless this page was opened in one.
    if (!asked && (r.json.language === 'en' || r.json.language === 'pt')) { lang = r.json.language; T = TEXT[lang]; }
    // Kept for the way back from the payment page.
    store('apexMoveLang', lang);
    offer(r.json);
  }).catch(function () { refused(''); });
})();
