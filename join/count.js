/* Page visit count for pages that do not load boot.js (the Instagram link pages and the affiliate pages).
   Same rules as boot.js: one number per day, channel, page and language. No cookie, nothing that says who.
   ?nocount=1 stops counting on this device; a ?preview= tab is never counted. Each tab counts a page once. */
(function () {
  var q = new URLSearchParams(window.location.search), ls = null, ss = null;
  try { ls = window.localStorage; } catch (e) {}
  try { ss = window.sessionStorage; } catch (e) {}
  var src = q.get('src');
  if (src && /^[a-z0-9-]{1,30}$/i.test(src) && ss) { try { ss.setItem('apexSrc', src.toLowerCase()); } catch (e) {} }
  var skip = q.get('nocount');
  if ((skip === '1' || skip === '0') && ls) { try { ls.setItem('apexNoCount', skip); } catch (e) {} }
  if (q.get('preview') && ss) { try { ss.setItem('apexNoCountTab', '1'); } catch (e) {} }
  var here = document.documentElement.lang.toLowerCase().indexOf('pt') === 0 ? 'pt' : 'en';
  window.apexVisit = function (step) {
    try {
      if (!ss || ss.getItem('apexNoCountTab') === '1' || (ls && ls.getItem('apexNoCount') === '1')) { return; }
      if (navigator.webdriver || /bot|crawl|spider|preview|headless|lighthouse/i.test(navigator.userAgent || '')) { return; }
      if (ss.getItem('apexSeen_' + step) === '1') { return; }
      ss.setItem('apexSeen_' + step, '1');
      if (ss.getItem('apexSeen_' + step) !== '1') { return; }
      var tag = ss.getItem('apexSrc') || '';
      var channel = ['signin', 'ig', 'igbr', 'fb', 'fbbr', 'yt', 'ytbr', 'li'].indexOf(tag) === -1 ? 'website' : tag;
      window.fetch('https://apex-api.farfromtimnah.workers.dev/api/visit', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ channel: channel, step: step, language: here }) }).catch(function () {});
    } catch (e) {}
  };
})();
