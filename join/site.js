/* Plain JavaScript, no libraries, nothing sent anywhere. Without this file every page still reads and every price shows.
   The scroll handler only reads a few positions and changes opacity. It does no other work. */
(function () {
  var root = document.documentElement;
  var top = document.querySelector('.top');
  var story = document.querySelector('.story');
  var calmQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  var wideQuery = window.matchMedia('(min-width: 861px)');
  root.className = 'js';
  var waiting = false;

  function clamp(x, a, b) { return x < a ? a : (x > b ? b : x); }
  function smooth(x) { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); }
  function head() {
    if (!top) { return; }
    // The bar's own row, not the element: on the questions screen the element is as tall as the page.
    var bar = top.firstElementChild || top;
    var tall = bar.offsetHeight + (parseFloat(window.getComputedStyle(top).paddingTop) || 0);
    root.style.setProperty('--head', tall + 'px');
    top.classList.toggle('tall', tall > window.innerHeight * 0.2);
  }

  /* ---- the story: the phone stays beside the words and changes with them ---- */
  var steps = story ? [].slice.call(story.querySelectorAll('.step')) : [];
  var layers = story ? [].slice.call(story.querySelectorAll('.layer')) : [];
  var counts = story ? story.getAttribute('data-counts').split(',').map(Number) : [];
  var starts = [], seen = [], current = -1;
  (function plan() {
    var k = 0;
    for (var i = 0; i < counts.length; i++) {
      for (var m = 0; m < counts[i]; m++) {
        starts[k] = (m === 0) ? (i === 0 ? -1 : i - 0.07) : i + m / counts[i] - 0.07;
        seen[k++] = -1;
      }
    }
  })();

  function liveOn() {
    if (!story) { return false; }
    var on = wideQuery.matches && !calmQuery.matches;
    story.classList.toggle('live', on);
    return on;
  }

  function updateStory() {
    var vh = window.innerHeight, c = vh * 0.5, s = 0, i, r;
    var first = steps[0].getBoundingClientRect();
    if (first.top <= c) {
      s = steps.length;
      for (i = 0; i < steps.length; i++) {
        r = steps[i].getBoundingClientRect();
        if (r.top <= c && r.bottom > c) { s = i + (c - r.top) / r.height; break; }
      }
    }
    var now = clamp(Math.floor(s), 0, steps.length - 1);
    if (now !== current) {
      current = now;
      for (i = 0; i < steps.length; i++) { steps[i].classList.toggle('on', i === now); }
    }
    for (i = 1; i < layers.length; i++) {
      var f = Math.round(smooth((s - starts[i]) / 0.14) * 100) / 100;
      if (f !== seen[i]) { seen[i] = f; layers[i].style.opacity = f; }
    }
  }

  /* ---- reveal as words come into view: only the ones still waiting are measured ---- */
  var rises = [].slice.call(document.querySelectorAll('.rise'));

  function update() {
    waiting = false;
    var vh = window.innerHeight, sy = window.pageYOffset;
    if (top) { top.classList.toggle('scrolled', sy > 16); }
    if (story && story.classList.contains('live')) { updateStory(); }
    for (var n = rises.length - 1; n >= 0; n--) {
      if (calmQuery.matches || rises[n].getBoundingClientRect().top < vh * 0.92) {
        rises[n].classList.add('in');
        rises.splice(n, 1);
      }
    }
  }
  function ask() { if (!waiting) { waiting = true; window.requestAnimationFrame(update); } }

  function setup() { head(); liveOn(); current = -1; ask(); }
  window.addEventListener('scroll', ask, { passive: true });
  window.addEventListener('resize', setup);
  if (wideQuery.addEventListener) { wideQuery.addEventListener('change', setup); calmQuery.addEventListener('change', setup); }
  setup();

  /* ---- decode every picture ahead of time, one at a time, so none stalls the scroll ---- */
  function warm() {
    var imgs = [].slice.call(document.querySelectorAll('img'));
    (function next() {
      var im = imgs.shift();
      if (!im) { return; }
      var go = im.decode ? im.decode() : Promise.resolve();
      go.then(function () { window.setTimeout(next, 30); }, function () { next(); });
    })();
  }
  window.addEventListener('load', function () { head(); window.setTimeout(warm, 200); });

  /* ---- words the script writes, in both languages ---- */
  var PT = document.documentElement.lang.toLowerCase().indexOf('pt') === 0;
  var S = PT ? {
    q: function (n, m) { return 'Pergunta ' + n + ' de ' + m; }, last: 'Último passo', cont: 'Continuar',
    told: function (w, t, f) { return 'Você nos contou: ' + w + '. Equipe: ' + t + '. O que mais toma o seu tempo: ' + f + '.'; },
    eName: 'Diga o seu nome, por favor.', ePhone: 'Digite um telefone para ligarmos, com pelo menos 7 números.',
    eBiz: 'Diga o nome do seu negócio, por favor.',
    saving: 'Guardando a sua vaga', join: 'Entrar na lista de espera',
    eAll: 'Não conseguimos guardar a sua vaga agora. Nada foi perdido nesta página. Tente de novo em instantes.',
    done: function (n) { return 'Tudo certo, ' + n + '. A sua vaga está guardada.'; },
    nota: function (w, t, f) { return 'Idioma da página: Português\nVeio da lista de espera do site Apex.\nTipo de serviço: ' + w + '\nTamanho da equipe: ' + t + '\nO que mais toma o tempo: ' + f; },
    forKind: 'Para ', title: 'Este é o Apex que combina com o seu serviço.',
    lead: function (k, t) { return 'Você nos contou: ' + k + ', ' + t + '.'; },
    tell: { 1: 'só você', 5: 'uma equipe de 2 a 5 pessoas', 10: 'uma equipe de 6 a 10 pessoas', 11: 'uma equipe de mais de 10 pessoas' }, yourTeam: 'a sua equipe',
    size: function (cap) { return 'A sua equipe é maior do que as ' + cap + ' pessoas que este plano inclui. O preço para equipes maiores ainda não foi definido.'; }
  } : {
    q: function (n, m) { return 'Question ' + n + ' of ' + m; }, last: 'Last step', cont: 'Continue',
    told: function (w, t, f) { return 'You told us: ' + w + '. Team: ' + t + '. Most of your time goes to: ' + f + '.'; },
    eName: 'Please tell us your name.', ePhone: 'Please enter a phone number we can call, with at least 7 digits.',
    eBiz: 'Please tell us your business name.',
    saving: 'Saving your place', join: 'Join the waitlist',
    eAll: 'We could not save your place just now. Nothing was lost on this page. Please try again in a moment.',
    done: function (n) { return 'Thank you, ' + n + '. Your place is saved.'; },
    nota: function (w, t, f) { return 'Page language: English\nCame from the Apex website waitlist.\nKind of work: ' + w + '\nTeam size: ' + t + '\nWhat takes most of their time: ' + f; },
    forKind: 'For ', title: 'Here is the Apex that fits your work.',
    lead: function (k, t) { return 'You told us: ' + k + ', ' + t + '.'; },
    tell: { 1: 'just you', 5: 'a team of 2 to 5', 10: 'a team of 6 to 10', 11: 'a team of more than 10' }, yourTeam: 'your team',
    size: function (cap) { return 'Your team is bigger than the ' + cap + ' people this plan includes. The price for bigger teams is not set yet.'; }
  };

  /* ---- the guided start: one question at a time ---- */
  var form = document.getElementById('startForm');
  if (form) {
    var qs = [].slice.call(form.querySelectorAll('.q'));
    var count = document.getElementById('count');
    var back = document.getElementById('back');
    var go = document.getElementById('go');
    var api = form.getAttribute('data-api');
    var defaultSlug = form.getAttribute('data-slug');
    var radios = api ? 3 : qs.length;
    /* With sign up open, the kinds listed in data-wait (no price yet) and teams bigger than their plan includes end on the waitlist step; the rest go to their price. */
    var waitKinds = form.getAttribute('data-wait');
    var goText = go.textContent;
    var note = document.getElementById('startNote'), noteText = note ? note.textContent : '';
    var waits = function () {
      if (!waitKinds) { return !!api; }
      var w = form.querySelector('input[name="work"]:checked');
      if (!w) { return false; }
      if (waitKinds.split(' ').indexOf(w.value) >= 0) { return true; }
      var t = form.querySelector('input[name="team"]:checked');
      return !!t && parseInt(t.value, 10) > (w.value === 'cleaning' ? 10 : 5);   /* the same caps as the price page */
    };
    var sync = function () {
      if (!waitKinds) { if (api) { go.style.display = at === qs.length - 1 ? 'inline-flex' : 'none'; } return; }
      var on = waits(), step = qs[radios];
      step.disabled = !on; step.hidden = !on;   /* switched off, its fields never reach the price page address */
      go.textContent = on ? S.join : goText;
      go.style.display = on ? (at === qs.length - 1 ? 'inline-flex' : 'none') : '';
      if (note) { note.textContent = on ? note.getAttribute('data-wait-note') : noteText; }
    };
    var at = 0, byPointer = false, sending = false, openedAt = Date.now();
    if (api) { form.noValidate = true; }
    form.addEventListener('pointerdown', function () { byPointer = true; });
    form.addEventListener('keydown', function () { byPointer = false; });
    var show = function (n) {
      at = n;
      qs.forEach(function (q, k) { q.classList.toggle('here', k === n); });
      count.textContent = n < radios ? S.q(n + 1, radios) : S.last;
      back.hidden = n === 0;
      sync();
      next.style.display = n < radios ? '' : 'none';
      window.scrollTo(0, 0);
    };
    var checked = function (name) { return form.querySelector('input[name="' + name + '"]:checked'); };
    var labelOf = function (el) { var l = el ? form.querySelector('label[for="' + el.id + '"]') : null; return l ? l.textContent.trim() : ''; };
    var told = function () {
      var w = checked('work'), t = checked('team'), f = checked('focus');
      var box = document.getElementById('told');
      if (box && w && t && f) { box.textContent = S.told(labelOf(w).toLowerCase(), labelOf(t).toLowerCase(), labelOf(f).toLowerCase()); }
    };
    var forward = function () {
      if (at >= radios) { return; }
      if (!qs[at].querySelector('input:checked')) { return; }
      if (at < qs.length - 1 && (at < radios - 1 || waits())) { if (at === radios - 1) { told(); } show(at + 1); } else { form.submit(); }
    };
    form.addEventListener('change', function (e) {
      if (waitKinds && (e.target.name === 'work' || e.target.name === 'team')) { sync(); }
      if (byPointer && e.target.type === 'radio') { window.setTimeout(forward, 220); }
    });
    var fail = function (id, text) { var e = document.getElementById(id); if (e) { e.textContent = text; } };
    var clear = function () { [].forEach.call(form.querySelectorAll('.err'), function (e) { e.textContent = ''; }); [].forEach.call(form.querySelectorAll('.fld input'), function (i) { i.removeAttribute('aria-invalid'); }); };
    var valid = function () {
      clear();
      var ok = true, v = function (id) { return document.getElementById(id).value.trim(); };
      var mark = function (id, eid, text) { fail(eid, text); document.getElementById(id).setAttribute('aria-invalid', 'true'); if (ok) { document.getElementById(id).focus(); } ok = false; };
      if (!v('f-name')) { mark('f-name', 'e-name', S.eName); }
      if (!/^[0-9+()\-.\s]{7,60}$/.test(v('f-phone'))) { mark('f-phone', 'e-phone', S.ePhone); }
      if (!v('f-biz')) { mark('f-biz', 'e-biz', S.eBiz); }
      return ok;
    };
    /* Field names are the partner intake's own. The trade goes to setor; everything else is readable lines in nota. */
    var payload = function () {
      var w = checked('work'), tm = checked('team'), f = checked('focus');
      return {
        nome: document.getElementById('f-name').value.trim(),
        telefone: document.getElementById('f-phone').value.trim(),
        email: null,
        empresa: document.getElementById('f-biz').value.trim(),
        setor: labelOf(w),
        nota: S.nota(labelOf(w), labelOf(tm), labelOf(f)),
        idioma: PT ? 'pt' : 'en',
        website: document.getElementById('f-web').value,
        elapsed_ms: Date.now() - openedAt
      };
    };
    var finish = function (name) {
      form.hidden = true;
      var d = document.getElementById('done');
      var n = document.getElementById('startNote'); if (n) { n.hidden = true; }
      count.hidden = true;
      document.getElementById('done-h').textContent = S.done(name.split(/\s+/)[0]);
      d.hidden = false; d.focus(); window.scrollTo(0, 0);
    };
    /* Whoever sent the visitor gets the credit. A slug the Worker does not know (404) falls back to the default link, so no lead is lost. */
    var stored = function (key, pattern) {
      var v = null;
      try { v = window.sessionStorage.getItem(key); } catch (e) {}
      return v && pattern.test(v) ? v : null;
    };
    var refSlug = function () { return stored('apexRef', /^[a-z2-7]{10,40}$/) || defaultSlug; };
    /* Where the visitor came from. Sent only when no affiliate is credited, so an affiliate's lead stays theirs. */
    /* ?src= codes of the short channel links on resonateai.online. Anything else is plain 'website'. */
    var SOURCES = { signin: 'app sign in page', ig: 'Instagram', igbr: 'Instagram BR', fb: 'Facebook', fbbr: 'Facebook BR', yt: 'YouTube', ytbr: 'YouTube BR', li: 'LinkedIn' };
    var sourceName = function () {
      var s = stored('apexSrc', /^[a-z0-9-]{1,30}$/);
      return s && Object.prototype.hasOwnProperty.call(SOURCES, s) ? SOURCES[s] : 'website';
    };
    var origin = function (body) {
      var o = {}, k;
      for (k in body) { if (Object.prototype.hasOwnProperty.call(body, k)) { o[k] = body[k]; } }
      o.origem = 'website';
      o.origem_detalhe = sourceName();
      return o;
    };
    var post = function (slug, body) {
      return window.fetch(api + slug, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    };
    form.addEventListener('submit', function (e) {
      if (!api || !waits()) { e.preventDefault(); forward(); return; }
      e.preventDefault();
      if (at < qs.length - 1) { forward(); return; }
      if (sending || !valid()) { return; }
      sending = true; go.disabled = true; go.textContent = S.saving;
      fail('e-all', '');
      var body = payload(), slug = refSlug(), affiliate = slug !== defaultSlug;
      post(slug, affiliate ? body : origin(body))
        .then(function (r) { return (r.status === 404 && affiliate) ? post(defaultSlug, origin(body)) : r; })
        .then(function (r) { if (!r.ok) { throw new Error('status ' + r.status); } return r.json(); })
        .then(function () { finish(body.nome); })
        .catch(function () {
          sending = false; go.disabled = false; go.textContent = S.join;
          fail('e-all', S.eAll);
        });
    });
    back.addEventListener('click', function () { if (at > 0) { show(at - 1); } });
    var next = document.createElement('button');
    next.type = 'button'; next.className = 'btn'; next.textContent = S.cont;
    next.addEventListener('click', function () { if (at < radios) { forward(); } });
    form.querySelector('.actions').insertBefore(next, back);
    show(0);
    /* Coming from the price page's waitlist button: the answers come along and the visitor lands on the last step. */
    if (waitKinds) {
      var from = new URLSearchParams(window.location.search);
      ['work', 'team', 'focus'].forEach(function (k) {
        [].forEach.call(form.querySelectorAll('input[name="' + k + '"]'), function (i) { if (i.value === from.get(k)) { i.checked = true; } });
      });
      sync();
      if (waits() && checked('team') && checked('focus')) { told(); show(radios); }
    }
  }

  /* ---- the price page: show the one plan that fits the answers ---- */
  var result = document.getElementById('result');
  if (result) {
    var kinds = JSON.parse(result.getAttribute('data-kinds'));
    var match = JSON.parse(result.getAttribute('data-match'));
    var q = new URLSearchParams(window.location.search);
    var kind = kinds[q.get('work')];
    if (kind) {
      var team = parseInt(q.get('team'), 10) || 1, plan = kind[1];
      var card = result.querySelector('.plan[data-plan="' + plan + '"]');
      document.getElementById('r-eyebrow').textContent = S.forKind + kind[0].toLowerCase();
      document.getElementById('r-title').textContent = S.title;
      document.getElementById('r-lead').textContent = S.lead(kind[0].toLowerCase(), S.tell[team] || S.yourTeam);
      document.getElementById('r-ask').hidden = true;
      document.getElementById('r-after').hidden = false;
      var m = card.querySelector('[data-match]');
      if (match[q.get('focus')]) { m.textContent = match[q.get('focus')]; }
      var size = card.querySelector('[data-size]');
      var cap = plan === 'cleaning' ? 10 : (plan === 'construction' ? 5 : 0);
      if (cap && team > cap) { size.textContent = S.size(cap); size.hidden = false; }
      if (plan === 'cleaning') { document.getElementById('cycle').hidden = false; }
      var wait = card.querySelector('[data-waitlist]');
      /* A team bigger than the plan includes is offered the waitlist, never Subscribe. */
      var over = card.querySelector('[data-subscribe]');
      if (over && cap && team > cap) {
        over.removeAttribute('data-subscribe'); over.setAttribute('data-waitlist', ''); over.setAttribute('href', 'start.html');
        over.textContent = S.join; size.hidden = true; wait = over;
        document.getElementById('cycle').hidden = true;
      }
      if (wait) {
        var carry = new URLSearchParams();
        ['work', 'team', 'focus'].forEach(function (k) { var v = q.get(k); if (v && /^[a-z0-9]{1,20}$/.test(v)) { carry.set(k, v); } });
        wait.href = wait.getAttribute('href') + '?' + carry.toString();
      }
      var sub = card.querySelector('[data-subscribe]');
      if (sub) {
        /* The Subscribe button carries the plan and the billing choice made on this page. */
        sub.addEventListener('click', function () {
          var yearly = document.getElementById('c-y');
          sub.href = sub.getAttribute('href').split('?')[0] + '?plan=' + plan + '&cycle=' + (yearly && yearly.checked ? 'year' : 'month');
          /* The three guided answers go along, so the new business carries them. */
          ['work', 'team', 'focus'].forEach(function (k) { var v = q.get(k); if (v && /^[a-z0-9]{1,20}$/.test(v)) { sub.href += '&' + k + '=' + v; } });
        });
      }
      card.classList.add('show');
    }
  }
})();
