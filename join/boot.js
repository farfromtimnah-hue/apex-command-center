/* Runs first, before the page paints. Plain JavaScript, nothing sent anywhere.
   1. Saves ?ref=<partner link slug> for this visit, so the waitlist credits whoever sent the visitor.
      Also saves ?src=<where the link was placed, for example signin> for this visit.
   2. Picks the language: ?lang=pt or ?lang=en wins and is remembered; otherwise the remembered choice; otherwise the browser language.
   Portuguese pages live in /pt/ with the same file names. */
(function () {
  var q = new URLSearchParams(window.location.search), ls = null, ss = null;
  var page = window.location.pathname.split('/').pop() || 'index.html';
  /* Sign up is pay first now: the old questions, price and sign up pages open pay.html, the one place the packages are described. A return from a payment
     started on the old page stays where it is. */
  if (page === 'start.html' || page === 'pricing.html' || (page === 'signup.html' && !q.get('session_id') && !q.get('paid') && !q.get('recover'))) {
    window.location.replace('pay.html' + window.location.search + window.location.hash);
    return;
  }
  try { ls = window.localStorage; } catch (e) {}
  try { ss = window.sessionStorage; } catch (e) {}
  var ref = q.get('ref');
  if (ref && /^[a-z2-7]{10,40}$/.test(ref) && ss) { try { ss.setItem('apexRef', ref); } catch (e) {} }
  var src = q.get('src');
  if (src && /^[a-z0-9-]{1,30}$/i.test(src) && ss) { try { ss.setItem('apexSrc', src.toLowerCase()); } catch (e) {} }
  /* Language (2027-01-01). Never the phone's language: a Brazilian on an English phone must see Portuguese.
     Order: 1. ?lang= in the link, 2. the language this person picked in this visit (footer links), 3. the channel the link came from
     (igbr, fbbr and ytbr are Portuguese, every other channel is English), 4. the language of the page that was opened.
     A saved choice from an earlier visit is read only on the sign up page (the way back after paying). */
  var PT_CHANNELS = ['igbr', 'fbbr', 'ytbr'], ALL_CHANNELS = ['signin', 'ig', 'igbr', 'fb', 'fbbr', 'yt', 'ytbr', 'li'];
  var asked = q.get('lang');
  if (asked !== 'pt' && asked !== 'en') { asked = null; }
  if (asked && ss) { try { ss.setItem('apexLangPick', asked); } catch (e) {} }
  var picked = null, tag = null, saved = null;
  try { picked = ss && ss.getItem('apexLangPick'); } catch (e) {}
  try { tag = ss && ss.getItem('apexSrc'); } catch (e) {}
  if (page === 'signup.html') { try { saved = ls && ls.getItem('apexLang'); } catch (e) {} }
  var byChannel = ALL_CHANNELS.indexOf(tag) === -1 ? null : (PT_CHANNELS.indexOf(tag) === -1 ? 'en' : 'pt');
  var want = asked || (picked === 'pt' || picked === 'en' ? picked : null) || (saved === 'pt' || saved === 'en' ? saved : null) || byChannel || null;
  var here = document.documentElement.lang.toLowerCase().indexOf('pt') === 0 ? 'pt' : 'en';
  if (want && want !== here) {
    var file = window.location.pathname.split('/').pop() || 'index.html';
    var to = here === 'en' ? 'pt/' + file : '../' + file;
    window.location.replace(to + window.location.search + window.location.hash);
    return;
  }
  /* Our own visit count: one number per day, channel, step and language. No cookie, nothing that says who.
     ?nocount=1 stops counting on this device (?nocount=0 starts it again). A ?preview= tab is never counted. */
  var skip = q.get('nocount');
  if ((skip === '1' || skip === '0') && ls) { try { ls.setItem('apexNoCount', skip); } catch (e) {} }
  if (q.get('preview') && ss) { try { ss.setItem('apexNoCountTab', '1'); } catch (e) {} }
  window.apexVisit = function (step) {
    try {
      if (!ss || ss.getItem('apexNoCountTab') === '1' || (ls && ls.getItem('apexNoCount') === '1')) { return; }
      if (navigator.webdriver || /bot|crawl|spider|preview|headless|lighthouse/i.test(navigator.userAgent || '')) { return; }
      if (ss.getItem('apexSeen_' + step) === '1') { return; }
      ss.setItem('apexSeen_' + step, '1');
      if (ss.getItem('apexSeen_' + step) !== '1') { return; }
      var tag = ss.getItem('apexSrc') || '';
      var channel = ['signin', 'ig', 'igbr', 'fb', 'fbbr', 'yt', 'ytbr', 'li'].indexOf(tag) === -1 ? 'website' : tag;
      /* A plain text body needs no preflight; keepalive lets it finish while the page is leaving for Stripe. */
      window.fetch('https://apex-api.farfromtimnah.workers.dev/api/visit', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ channel: channel, step: step, language: here }) }).catch(function () {});
    } catch (e) {}
  };
  /* Not the move page (existing clients), and not somebody coming back from a payment or with a setup link. */
  if (page !== 'move.html' && !q.get('session_id') && !q.get('paid') && !q.get('canceled') && !q.get('recover') && window.location.hash.indexOf('#k=') !== 0) {
    window.apexVisit('join');
    /* The page itself: the direct pay link and the regular join page are counted apart (2027-01-01). */
    if (page === 'pay.html') { window.apexVisit('pay_page'); } else if (page === 'index.html') { window.apexVisit('join_page'); }
  }
})();
/* Somebody who paid on this device and has not finished setting up their sign in is shown the way back. */
(function () {
  var page = window.location.pathname.split('/').pop() || 'index.html';
  if (page === 'pay.html') { return; }
  document.addEventListener('DOMContentLoaded', function () {
    var kept = null;
    try { kept = JSON.parse(window.localStorage.getItem('apexPaid') || 'null'); } catch (e) {}
    var main = document.getElementById('main');
    if (!main || !kept || !(kept.exp > Date.now())) { return; }
    var p = document.createElement('p'), a = document.createElement('a');
    p.className = 'finish-setup'; a.className = 'btn small'; a.href = 'pay.html';
    a.textContent = document.documentElement.lang.indexOf('pt') === 0 ? 'Terminar de criar o meu acesso' : 'Finish setting up your sign in';
    p.appendChild(a);
    p.style.paddingTop = '6rem';
    main.insertBefore(p, main.firstChild);
  });
})();
