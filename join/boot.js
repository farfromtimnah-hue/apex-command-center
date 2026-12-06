/* Runs first, before the page paints. Plain JavaScript, nothing sent anywhere.
   1. Saves ?ref=<partner link slug> for this visit, so the waitlist credits whoever sent the visitor.
      Also saves ?src=<where the link was placed, for example signin> for this visit.
   2. Picks the language: ?lang=pt or ?lang=en wins and is remembered; otherwise the remembered choice; otherwise the browser language.
   Portuguese pages live in /pt/ with the same file names. */
(function () {
  var q = new URLSearchParams(window.location.search), ls = null, ss = null;
  try { ls = window.localStorage; } catch (e) {}
  try { ss = window.sessionStorage; } catch (e) {}
  var ref = q.get('ref');
  if (ref && /^[a-z2-7]{10,40}$/.test(ref) && ss) { try { ss.setItem('apexRef', ref); } catch (e) {} }
  var src = q.get('src');
  if (src && /^[a-z0-9-]{1,30}$/i.test(src) && ss) { try { ss.setItem('apexSrc', src.toLowerCase()); } catch (e) {} }
  var asked = q.get('lang');
  if (asked !== 'pt' && asked !== 'en') { asked = null; }
  if (asked && ls) { try { ls.setItem('apexLang', asked); } catch (e) {} }
  var saved = null;
  try { saved = ls && ls.getItem('apexLang'); } catch (e) {}
  var want = asked || (saved === 'pt' || saved === 'en' ? saved : ((navigator.language || '').toLowerCase().indexOf('pt') === 0 ? 'pt' : 'en'));
  var here = document.documentElement.lang.toLowerCase().indexOf('pt') === 0 ? 'pt' : 'en';
  if (want !== here) {
    var file = window.location.pathname.split('/').pop() || 'index.html';
    var to = here === 'en' ? 'pt/' + file : '../' + file;
    window.location.replace(to + window.location.search + window.location.hash);
  }
})();
