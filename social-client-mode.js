// The ONE setting of the three social screens (social.html, social-calendar.html, social-inbox.html).
// Each screen has one implementation. Opened by Apex staff it works as always. Opened inside the client portal
// (the portal tab frames the same page with ?portal=1) it runs in CLIENT mode:
//   - every call goes to /api/portal/social/... (the client's own business, decided by the Worker from the session),
//   - the staff only controls are not drawn (assign, hand off, notes, block, setup, collab, saved replies,
//     hand entered numbers, the notes box, website visits, the staff YouTube connect),
//   - the Connect Facebook and Instagram panel is shown (this file draws it, once, for all three screens),
//   - the Connect YouTube section is shown in the SAME panel: the owner connects their OWN channel (Google sign in),
//     confirms it, and can Disconnect. The channel name is set with textContent only; Google's own words are never copied here.
// Hiding a control is not the wall: the Worker refuses every route a client may not call.
// Every name and text that comes from the Worker or from Meta is set with textContent. No pop ups: confirmations are in the page.
(function () {
  "use strict";
  var STAFF_PREFIX = "/api/bs/social", CLIENT_PREFIX = "/api/portal/social";
  var search = String(window.location.search || "");
  var client = /[?&]portal=1(?:&|$)/.test(search);
  var token = null;
  if (client) { try { token = window.localStorage.getItem("apex_client_token"); } catch (e) { token = null; } }

  var mode = {
    client: client,
    staff: !client,                       // true: the staff only controls are drawn
    prefix: client ? CLIENT_PREFIX : STAFF_PREFIX,
    // The one place a path is turned into the client's path.
    path: function (p) {
      p = String(p || "");
      return client && p.indexOf(STAFF_PREFIX) === 0 ? CLIENT_PREFIX + p.slice(STAFF_PREFIX.length) : p;
    },
    token: function () { return token; },
    connected: null,                      // Facebook and Instagram: null until the state was read; then true or false
    state: null,
    youtubeConnected: null,               // the client's own YouTube channel: null until read; then true or false
    youtube: null,
    anyConnected: false                   // true when Facebook and Instagram OR YouTube is connected (the numbers and the calendar start then)
  };
  window.SocialMode = mode;
  if (!client) { return; }

  document.documentElement.classList.add("social-client");
  var WORKER = "https://apex-api.farfromtimnah.workers.dev";
  function isEn() { return document.body ? document.body.classList.contains("lang-en") : true; }
  function t(pt, en) { return isEn() ? en : pt; }
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) { n.className = cls; } if (text !== undefined && text !== null) { n.textContent = String(text); } return n; }
  function btn(label, cls, fn, help) { var b = el("button", cls, label); b.setAttribute("type", "button"); if (help) { b.setAttribute("data-help", help); } b.addEventListener("click", fn); return b; }

  // Tells the screen something changed (the screens listen for these three names).
  function fire(name) { if (typeof CustomEvent === "function") { document.dispatchEvent(new CustomEvent(name)); } }

  // The language follows the portal: ?lang=en or pt when the frame opens, and a message from the portal when the person switches.
  function setLang(lang) {
    if (!document.body || (lang !== "en" && lang !== "pt")) { return; }
    document.body.classList.remove(lang === "en" ? "lang-pt" : "lang-en");
    document.body.classList.add(lang === "en" ? "lang-en" : "lang-pt");
    fire("apex:langchange");
    draw();
  }
  mode.setLang = setLang;
  window.addEventListener("message", function (ev) {
    if (ev.origin !== window.location.origin || !ev.data || ev.data.type !== "apex-social-lang") { return; }
    setLang(ev.data.lang);
  });

  function call(path, method, body) {
    if (!token) { return Promise.resolve({ ok: false, status: 401, body: {}, path: path }); }
    var o = { method: method || "GET", headers: { "Authorization": "Bearer " + token } };
    if (body !== undefined) { o.headers["Content-Type"] = "application/json"; o.body = JSON.stringify(body); }
    return fetch(WORKER + CLIENT_PREFIX + path, o).then(function (r) {
      return r.json().then(function (b) { return { ok: r.ok, status: r.status, body: b || {}, path: path }; }, function () { return { ok: r.ok, status: r.status, body: {}, path: path, unreadable: true }; });
    }, function (e) { return { ok: false, status: 0, body: {}, path: path, why: String((e && e.name) || "network") }; });
  }

  // ---- the Connect panel ------------------------------------------------------------------------------------------
  var ui = { busy: false, msg: "", bad: false, confirm: false, pages: null, pending: "", result: null };
  var m = search.match(/[?&]social_connect=([A-Za-z0-9-]{1,40})(?:&|$)/);
  var back = m ? m[1] : "";
  var HEALTH = {
    needs_reconnect: ["O Facebook pede que você conecte de novo.", "Facebook asks you to connect again."],
    missing_scope: ["Falta uma permissão. Conecte de novo e aceite todas.", "A permission is missing. Connect again and accept them all."],
    blocked_by_meta: ["O Meta bloqueou esta conta por enquanto.", "Meta has blocked this account for now."]
  };
  // Which call failed and what came back, always appended to the plain words (path and status only, never a token).
  function where(r) {
    var p = String((r && r.path) || "").split("?")[0];
    var st = r && r.status === 0 ? (r.why || "network error") : "HTTP " + (r && r.status) + (r && r.unreadable ? ", unreadable answer" : "");
    return " [" + p + ": " + st + "]";
  }
  function words(r) { return plainWords(r); }
  function wordsAt(r) { return plainWords(r) + where(r); }
  function plainWords(r) {
    if (r.status === 0) { return t("Sem conexão.", "No connection."); }
    if (r.status === 401) { return t("Entre de novo no portal.", "Sign in to the portal again."); }
    if (r.status === 403) { var b3 = r.body || {}; var own = isEn() ? (b3.error_en || b3.en) : (b3.error_pt || b3.pt); return own || t("Ainda não disponível para a sua conta.", "Not available yet for your account."); }
    if (r.status === 429) { return t("Muitas tentativas. Espere um pouco.", "Too many tries. Wait a moment."); }
    var b = r.body || {};
    return (isEn() ? (b.error_en || b.en) : (b.error_pt || b.pt)) || t("Não foi possível agora. Tente novamente.", "That did not work. Please try again.");
  }
  function loadState() {
    return call("/connect/state", "GET").then(function (r) {
      mode.state = r.ok ? r.body : { available: false, connected: false, accounts: [], features: [], failed: r.status };
      mode.connected = !!(r.ok && r.body.connected);
      return call("/youtube/state", "GET");
    }).then(function (y) {
      mode.youtube = y.ok ? y.body : { available: false, connected: false, channel: null, features: [], failed: y.status };
      mode.youtubeConnected = !!(y.ok && y.body.connected);
      mode.anyConnected = !!(mode.connected || mode.youtubeConnected);
      draw();
      fire("apex:socialstate");
    });
  }
  // kind "instagram" = the Instagram only login (no Facebook Page); anything else = the Facebook login, exactly as before.
  function connect(kind) {
    if (ui.busy) { return; }
    ui.busy = true; ui.msg = ""; draw();
    // Ads permissions are asked for only when the owner ticked Ads (never for the Instagram only login).
    call("/connect/start", "POST", kind === "instagram" ? { kind: "instagram" } : (sel.ads ? { ads: true } : {})).then(function (r) {
      ui.busy = false;
      if (!r.ok || typeof r.body.url !== "string" || r.body.url.indexOf("https://www.facebook.com/") !== 0) { ui.msg = wordsAt(r); ui.bad = true; draw(); return; }
      // Facebook's own page cannot be shown inside a frame: the whole window goes there and comes back to the portal.
      (window.top || window).location.href = r.body.url;
    });
  }
  function loadPages() {
    ui.busy = true; draw();
    call("/connect/pages?pending=" + encodeURIComponent(back), "GET").then(function (r) {
      ui.busy = false;
      if (!r.ok) { ui.msg = wordsAt(r); ui.bad = true; ui.pages = null; }
      else { ui.pages = r.body.pages || []; ui.pending = back; ui.detailEn = r.body.detail_en || ""; ui.detailPt = r.body.detail_pt || ""; ui.instagramOnly = !!r.body.instagram_only; }
      draw();
    });
  }
  function pick(id) {
    if (ui.busy) { return; }
    ui.busy = true; draw();
    call("/connect/pick", "POST", { pending: ui.pending, page: id, language: isEn() ? "en" : "pt" }).then(function (r) {
      ui.busy = false; ui.pages = null; ui.pending = "";
      if (!r.ok) { ui.msg = wordsAt(r); ui.bad = true; draw(); return; }
      ui.result = r.body; ui.msg = t("Conectado.", "Connected."); ui.bad = false;
      // Loud and named: Ads was ticked and Facebook did not grant it (the Worker says why, and whether a login configuration decided the list).
      if (r.body.ads_warning) { ui.msg = t(r.body.ads_warning.pt, r.body.ads_warning.en); ui.bad = true; }
      loadState().then(function () { fire("apex:socialconnected"); });
    });
  }
  function disconnect() {
    if (ui.busy) { return; }
    ui.busy = true; draw();
    call("/connect/disconnect", "POST", { confirm: true }).then(function (r) {
      ui.busy = false; ui.confirm = false;
      if (!r.ok) { ui.msg = wordsAt(r); ui.bad = true; draw(); return; }
      ui.msg = t(r.body.note_pt || "Desconectado.", r.body.note_en || "Disconnected."); ui.bad = false; ui.result = null;
      loadState().then(function () { fire("apex:socialconnected"); });
    });
  }
  // ---- "Which social media do you have?" ------------------------------------------------------------------------------
  // Three check rows (Facebook Page, Instagram, YouTube). Only the buttons that fit what was checked are drawn. Connected rows are
  // locked and ticked. The last answer is remembered in this browser, scoped to the business (the client id), so a connected or
  // returning customer does not tick again. Nothing here is sent to the Worker: the checks only choose which button is drawn.
  var sel = { fb: false, ig: false, yt: false, ads: false };
  var helpOpen = false;
  var WHICH_KEY = "apex_social_which_";
  function whichKey() {
    try { var id = window.localStorage.getItem("apex_client_id"); return id ? WHICH_KEY + String(id).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80) : ""; }
    catch (e) { return ""; }
  }
  function whichLoad() {
    var k = whichKey();
    if (!k) { return; }
    try {
      var raw = window.localStorage.getItem(k);
      if (!raw) { return; }
      var v = JSON.parse(raw);
      if (v && typeof v === "object") { sel.fb = v.fb === true; sel.ig = v.ig === true; sel.yt = v.yt === true; }
    } catch (e) { sel.fb = false; sel.ig = false; sel.yt = false; }
  }
  function whichSave() {
    var k = whichKey();
    if (!k) { return; }
    try { window.localStorage.setItem(k, JSON.stringify({ fb: sel.fb, ig: sel.ig, yt: sel.yt })); } catch (e) { sel.kept = false; }
  }
  function metaLocked() { return !!(mode.state && mode.state.connected); }
  function ytLocked() { return !!(mode.youtube && mode.youtube.connected); }
  function picked(k) { return (k === "yt" ? ytLocked() : metaLocked()) || sel[k]; }
  var WHICH_CSS = ".sc-choice{display:flex;flex-direction:column;align-items:flex-start;gap:6px}.sc-which fieldset{border:0;min-width:0}.sc-which legend{font-size:16px;font-weight:700;padding:0;margin-bottom:2px}" +
    ".sc-which .checks{display:flex;flex-direction:column;gap:8px;margin-top:10px}" +
    ".sc-which .check,.sc-which .sc-ads-check{display:flex;flex-direction:row;align-items:center;gap:12px;min-height:52px;padding:8px 14px;border-radius:14px;background:var(--fill,rgba(120,120,128,.12));cursor:pointer;font-size:16px;font-weight:600;color:var(--text,#1a1a1d);border:1.5px solid transparent}" +
    ".sc-which .check:has(input:checked),.sc-which .sc-ads-check:has(input:checked){background:var(--gold-dim,rgba(201,164,58,.14));border-color:var(--gold,#C9A43A)}" +
    ".sc-which .check:has(input:focus-visible),.sc-which .sc-ads-check:has(input:focus-visible){outline:2px solid var(--gold,#C9A43A);outline-offset:2px}" +
    ".sc-form.sc-which .check input,.sc-form.sc-which .sc-ads-check input{width:24px;height:24px;min-height:0;padding:0;flex:0 0 auto;cursor:pointer;accent-color:var(--text,#1a1a1d)}" +
    ".sc-which .check input:focus-visible,.sc-which .sc-ads-check input:focus-visible{outline:none}" +
            ".sc-which .sc-sep{border-top:1px solid var(--border,#e8e2d9);padding-top:12px;display:flex;flex-direction:column;gap:10px}.sc-which .sc-sep b{font-size:15px}" +
    ".sc-which .sc-calm{font-size:14px;color:var(--text,#1a1a1d);background:var(--fill,rgba(120,120,128,.12));border-radius:14px;padding:10px 12px}" +
    ".sc-which .sc-help{font-size:14px;color:var(--text,#1a1a1d);background:var(--gold-dim,rgba(201,164,58,.14));border-radius:14px;padding:10px 12px}" +
    ".sc-form>*{min-width:0;max-width:100%}.sc-form .sc-note,.sc-form .sc-help,.sc-form .sc-calm,.sc-form li{overflow-wrap:anywhere;word-break:break-word}.sc-form .sc-perms{margin:0;padding-left:20px}.sc-help summary{cursor:pointer;font-weight:600}";
  function whichStyle() {
    try {
      if (!document.head || document.getElementById("scWhichStyle")) { return; }
      var st = document.createElement("style"); st.id = "scWhichStyle"; st.textContent = WHICH_CSS; document.head.appendChild(st);
    } catch (e) { sel.kept = false; }
  }
  // One Connect choice: the button with one short line under it.
  function connectChoice(label, note, fn, help) {
    var w = el("div", "sc-choice");
    var b = btn(label, "btn-gold", fn, help); b.disabled = ui.busy; w.appendChild(b);
    w.appendChild(el("div", "sc-note", note));
    return w;
  }
  // The screen is drawn again after a tick; the keyboard keeps its place.
  function refocus(selector) {
    try { var n = document.querySelector(selector); if (n && n.focus) { n.focus(); } } catch (e) { sel.kept = false; }
  }
  // Connect material is for what is NOT connected yet: a connected network is never offered again (no check row, no Connect button).
  function metaOffered() { return !metaLocked() && !!(mode.state && mode.state.available && !mode.state.failed); }
  function ytOffered() { return !ytLocked() && !!(mode.youtube && mode.youtube.available && !mode.youtube.failed); }
  function offeredPicked() { return (!metaLocked() && (sel.fb || sel.ig)) || (!ytLocked() && sel.yt); }
  function drawChecks(host) {
    var fs = el("fieldset");
    fs.appendChild(el("legend", "", t("Quais redes sociais você tem?", "Which social media do you have?")));
    fs.appendChild(el("div", "sc-note", t("Marque todas as que você tem.", "Check all that apply.")));
    var box = el("div", "checks");
    [["fb", "Página do Facebook", "Facebook Page"], ["ig", "Instagram", "Instagram"], ["yt", "YouTube", "YouTube"]].forEach(function (r) {
      var k = r[0];
      if (k === "yt" ? ytLocked() : metaLocked()) { return; }
      var lab = el("label", "check");
      var cb = document.createElement("input"); cb.setAttribute("type", "checkbox"); cb.checked = sel[k];
      cb.setAttribute("data-which", k);
      cb.addEventListener("change", function () { sel[k] = !!cb.checked; whichSave(); ui.msg = ""; draw(); refocus('input[data-which="' + k + '"]'); });
      lab.appendChild(cb); lab.appendChild(el("span", "", t(r[1], r[2])));
      box.appendChild(lab);
    });
    fs.appendChild(box);
    host.appendChild(fs);
  }
  // The Ads choice: a check box like the others. Ticked, the next Connect also asks Facebook for the two ads permissions.
  function adsCheck() {
    var lab = el("label", "sc-ads-check");
    var cb = document.createElement("input"); cb.setAttribute("type", "checkbox"); cb.checked = sel.ads; cb.setAttribute("data-which", "ads");
    cb.addEventListener("change", function () { sel.ads = !!cb.checked; draw(); refocus('input[data-which="ads"]'); });
    lab.appendChild(cb); lab.appendChild(el("span", "", t("Anúncios: ver o gasto e o custo por lead, e impulsionar um post", "Ads: see ad spend and cost per lead, and boost a post")));
    var w = el("div", "sc-choice"); w.appendChild(lab);
    w.appendChild(el("div", "sc-note", t("Pede ao Facebook a permissão de anúncios. O anúncio é criado em pausa e só quando você aperta o botão.", "Asks Facebook for the ads permission. An ad is created paused, and only when you press the button.")));
    return w;
  }
  // The Facebook and Instagram answer for what is checked (nothing connected on Meta yet). The gates stay as they were:
  // the Facebook setting decides Not available yet; the Instagram only button exists only when its setting exists.
  function metaAnswer(host, s) {
    var fb = picked("fb"), ig = picked("ig");
    if (!fb && !ig) { return; }
    var sec = el("div", "sc-sep");
    sec.appendChild(el("b", "", fb && ig ? t("Facebook e Instagram", "Facebook and Instagram") : fb ? "Facebook" : "Instagram"));
    if (!s.available || s.failed) { sec.appendChild(el("div", "sc-note", t("Ainda não disponível.", "Not available yet."))); host.appendChild(sec); return; }
    if (fb) { sec.appendChild(adsCheck()); }
    if (fb && !ig) {
      sec.appendChild(connectChoice(t("Conectar o Facebook", "Connect Facebook"), t("Nós conectamos a sua Página.", "We connect your Page."), function () { connect(); }));
    } else if (fb && ig) {
      sec.appendChild(connectChoice(t("Conectar Facebook e Instagram", "Connect Facebook and Instagram"), t("O seu Instagram vem junto com a sua Página, se ele estiver ligado a ela.", "Your Instagram comes with your Page, if it is linked to it."), function () { connect(); }));
      var hb = btn(t("O seu Instagram está ligado à sua Página do Facebook?", "Is your Instagram linked to your Facebook Page?"), "sc-link", function () { helpOpen = !helpOpen; draw(); refocus('button[data-which-help="1"]'); });
      hb.setAttribute("aria-expanded", helpOpen ? "true" : "false"); hb.setAttribute("data-which-help", "1");
      sec.appendChild(hb);
      if (helpOpen) { sec.appendChild(el("div", "sc-help", t("Se sim, use este botão. Se o seu Instagram não está ligado a uma Página, desmarque o Facebook acima: você verá o botão só do Instagram.", "If yes, use this button. If your Instagram is not linked to a Page, uncheck Facebook above: you will see the Instagram only button."))); }
    } else if (s.instagram_login_available) {
      sec.appendChild(connectChoice(t("Conectar só o Instagram", "Connect Instagram only"), t("Você entra com a sua conta empresarial da Meta.", "You sign in with your Meta business account."), function () { connect("instagram"); }));
      sec.appendChild(el("div", "sc-calm", t("Este caminho serve para publicar e para os números das redes sociais. Ele não traz as mensagens nem os comentários.", "This route is for posting and social numbers. It does not bring messages or comments.")));
    } else {
      sec.appendChild(el("div", "sc-note", t("Ainda não disponível.", "Not available yet.")));
    }
    host.appendChild(sec);
  }
  // The permission wording the panel used to show in full, folded under one short line so the check boxes stay the first thing on the page (wording unchanged).
  function ytDetails(host) {
    var d = el("details", "sc-help");
    d.appendChild(el("summary", "", t("O que o Apex pede", "What Apex asks for")));
    d.appendChild(el("div", "sc-note", t("O Apex vai pedir ao Google estas três permissões:", "Apex will ask Google for these three permissions:")));
    var ul = el("ul", "sc-perms");
    YT_PERMISSIONS.forEach(function (p) { ul.appendChild(el("li", "sc-note", t(p[0], p[1]))); });
    d.appendChild(ul);
    d.appendChild(el("div", "sc-note", t("O Apex nunca muda nem apaga mais nada no seu canal. Você pode desconectar quando quiser, e tudo o que o Apex guardou é apagado.", "Apex never changes or deletes anything else on your channel. You can disconnect whenever you want, and everything Apex stored is deleted.")));
    host.appendChild(d);
  }
  // The YouTube choice of the short form (the numbers screen's own card). The panel's YouTube section has the full words.
  function ytAnswer(host) {
    if (!picked("yt") || ytLocked()) { return; }
    var s = mode.youtube;
    var sec = el("div", "sc-sep");
    sec.appendChild(el("b", "", t("Conexão com o YouTube", "YouTube connection")));
    if (!s || !s.available || s.failed) { sec.appendChild(el("div", "sc-note", t("Ainda não disponível.", "Not available yet."))); }
    else if (inApp()) { sec.appendChild(el("div", "sc-note", t("Para conectar o YouTube, abra o Apex no navegador (computador ou celular). O Google não permite entrar por dentro do app.", "To connect YouTube, open Apex in a web browser (computer or phone). Google does not allow signing in inside the app."))); }
    else { var c = connectChoice(t("Conectar o YouTube", "Connect YouTube"), t("Você entra com a sua Conta do Google. É separado do Facebook e do Instagram.", "You sign in with your Google Account. It is separate from Facebook and Instagram."), ytConnect, "social-connect-youtube#connect#5"); c.children[0].disabled = yt.busy; sec.appendChild(c); ytLegal(sec); ytDetails(sec); }
    host.appendChild(sec);
  }
  // ONE short line with links, never a paragraph. full: with nothing connected it also says the short promise; with something
  // connected it is only the links (Privacy, and for a connected channel the YouTube terms and where to remove the access at Google).
  function privacyLine(host, linksOnly) {
    var p = el("div", "sc-note", linksOnly ? "" : t("O Apex só lê e publica nas SUAS contas. Você pode desconectar quando quiser, e tudo é apagado. ", "Apex only reads and posts on YOUR accounts. You can disconnect whenever you want, and everything is deleted. "));
    p.setAttribute("data-privacy-line", "1");
    p.appendChild(linkTo("privacy.html", t("Privacidade do Apex", "Apex privacy")));
    if (ytLocked()) {
      p.appendChild(document.createTextNode(" "));
      p.appendChild(linkTo("https://www.youtube.com/t/terms", t("Termos de Serviço do YouTube", "YouTube Terms of Service")));
      p.appendChild(document.createTextNode(" "));
      p.appendChild(linkTo(YT_GOOGLE_ACCESS, t("Remover o acesso no Google", "Remove access at Google")));
    }
    host.appendChild(p);
  }
  // The whole form: the question, the checks, and the answer for what is checked. Drawn ONCE per screen.
  function connectForm(host, inGrid) {
    var card = el("div", "sc-form sc-which");
    card.appendChild(el("b", "", t("Conecte as suas redes sociais", "Connect your social media")));
    drawChecks(card);
    var answers = el("div", "sc-form"); answers.setAttribute("role", "region"); answers.setAttribute("aria-live", "polite");
    if (!metaLocked()) { metaAnswer(answers, mode.state); }
    if (inGrid) { ytAnswer(answers); }
    if (!offeredPicked()) { answers.appendChild(el("div", "sc-note", t("Marque as que você tem.", "Check the ones you have."))); }
    card.appendChild(answers);
    if (!inGrid) { privacyLine(card, false); }
    host.appendChild(card);
  }
  var formOn = false;
  function gridHome() { return !!(document.getElementById("socialGrid") && token && mode.state && mode.youtube && !mode.anyConnected); }
  function line(box, text, cls) { box.appendChild(el("div", cls || "sc-note", text)); }
  // ONE panel: the Facebook and Instagram section, then the YouTube section.
  function draw() {
    var box = document.getElementById("socialConnect");
    if (!box) { return; }
    box.replaceChildren();
    box.hidden = false;
    // one column (the same class as each section), so the two sections keep the same space between them as their own lines
    var wrap = el("div", "sc-form");
    whichStyle();
    // the question and the checks are drawn ONCE per screen: in the numbers screen's own card when nothing is connected there, else here
    // the form (the question and the checks) exists only while at least one network that can be connected is not connected yet
    formOn = !!(token && mode.state && mode.youtube && !gridHome() && (metaOffered() || ytOffered()));
    if (formOn) { connectForm(wrap, false); }
    drawMeta(wrap);
    drawYoutube(wrap);
    stateFailures(wrap);
    // something is connected and there is nothing to add: the only extra line is the short links line (Privacy, and the YouTube links)
    if (token && mode.anyConnected && !formOn && wrap.children.length) { privacyLine(wrap, true); }
    // an empty panel is not drawn at all (no blank block)
    if (wrap.children.length) { box.appendChild(wrap); }
    box.hidden = !wrap.children.length;
    place(box);
    drawNothingYet();
  }
  // On the numbers screen with something connected, the numbers come first: the panel sits BELOW them. It sits above the numbers only
  // while it has news to show (a message, a result of coming back from Facebook or Google, a choice to make).
  // Something is connected and the state call of the OTHER network failed (not a 403, which means Not available yet): say which call,
  // the status and the count, on the page and in the log. Never a silent gap.
  function stateFailures(wrap) {
    if (!mode.anyConnected) { return; }
    [["Facebook/Instagram", "/connect/state", mode.state, mode.state && mode.state.connected], ["YouTube", "/youtube/state", mode.youtube, mode.youtube && mode.youtube.connected]].forEach(function (r) {
      var st = r[2];
      if (!st || !st.failed || st.failed === 403 || r[3]) { return; }
      var why = st.failed === 0 ? "network error" : "HTTP " + st.failed;
      wrap.appendChild(el("div", "sc-note is-error", r[0] + ": " + t("não foi possível verificar", "could not check") + " [GET " + r[1] + ": " + why + ", 0 " + t("itens", "items") + "]"));
      try { window.console.error("[social connect] GET " + r[1] + " failed: " + why + ", 0 items returned"); } catch (e) { /* no console */ }
    });
  }
  function hasNews() {
    var backNews = back === "declined" || /^failed(-|$)/.test(back);
    var ytNews = !yt.done && !!(YT_BACK[ytBack] || /^failed-/.test(ytBack));
    return !!(ui.pages || ui.msg || backNews || yt.channels || yt.msg || ytNews);
  }
  function place(box) {
    var grid = document.getElementById("socialGrid");
    if (!grid || !box.parentNode || !grid.parentNode) { return; }
    var below = mode.anyConnected && !hasNews();
    try {
      if (below) { if (grid.nextElementSibling !== box) { grid.parentNode.insertBefore(box, grid.nextSibling); } }
      else if (box.nextElementSibling !== grid) { grid.parentNode.insertBefore(box, grid); }
    } catch (e) {
      // the panel stays where it is (still shown, only its place is not the intended one); the reason is in the log
      mode.placeError = "moving the connect panel " + (below ? "below" : "above") + " the numbers failed: " + String((e && e.message) || e);
      try { window.console.error("[social connect] " + mode.placeError); } catch (e2) { /* no console */ }
      try { var ne = el("div", "sc-note is-error", t("A ordem desta tela não pôde ser ajustada.", "This screen's order could not be adjusted.") + " [" + mode.placeError + "]"); box.appendChild(ne); } catch (e3) { /* the log has it */ }
    }
  }
  // The numbers screen only (social.html has #socialGrid): with nothing connected, the grid says so in one plain line and
  // carries the same Connect buttons right there, instead of "Loading..." for ever. The panel above stays as it is.
  function drawNothingYet() {
    var grid = document.getElementById("socialGrid");
    if (!grid || !token || !mode.state || !mode.youtube || mode.anyConnected) { return; }
    grid.replaceChildren();
    var card = el("div", "sc-form");
    card.setAttribute("id", "socialNothingYet");
    var metaOk = !!(mode.state.available && !mode.state.failed);
    var ytOk = !!(mode.youtube.available && !mode.youtube.failed);
    if (!metaOk && !ytOk) {
      card.appendChild(el("b", "", t("Ainda não disponível.", "Not available yet.")));
      grid.appendChild(card);
      return;
    }
    // the check boxes first; the plain "nothing connected" words sit below them
    connectForm(card, true);
    card.appendChild(el("b", "", t("Nada conectado ainda.", "Nothing is connected yet.")));
    line(card, t("Conecte uma conta para ver os seus números aqui.", "Connect an account to see your numbers here."));
    line(card, t("O Apex só lê e publica nas SUAS contas. Você pode desconectar quando quiser, e tudo é apagado.", "Apex only reads and posts on YOUR accounts. You can disconnect whenever you want, and everything is deleted."));
    grid.appendChild(card);
  }
  function drawMeta(box) {
    var card = el("div", "sc-form");
    // connected: no heading, only one compact line per connected account with its Disconnect
    if (!(mode.state && mode.state.connected)) { card.appendChild(el("b", "", t("Conexão com o Facebook e o Instagram", "Facebook and Instagram connection"))); }
    if (!token) { line(card, t("Entre de novo no portal para usar esta tela.", "Sign in to the portal again to use this screen."), "sc-note is-error"); box.appendChild(card); return; }
    var s = mode.state;
    if (ui.msg) { line(card, ui.msg, ui.bad ? "sc-note is-error" : "sc-note"); }
    if (back === "declined") { line(card, t("Você não concluiu a conexão no Facebook. Nada foi conectado.", "You did not finish the connection on Facebook. Nothing was connected."), "sc-note is-error"); }
    if (/^failed(-|$)/.test(back)) {
      line(card, t("O Facebook não concluiu a conexão. Tente de novo.", "Facebook did not complete the connection. Try again."), "sc-note is-error");
      var fm = /^failed-([a-z]+)-([A-Za-z0-9]+)$/.exec(back);
      var steps = { token: ["a troca do código com o Facebook", "the code exchange with Facebook"], "long": ["a troca pelo acesso longo no Facebook", "the long-lived access exchange with Facebook"], me: ["a leitura de quem conectou (/me)", "reading who connected (/me)"], igme: ["a leitura de quem conectou no Instagram (/me)", "reading who connected on Instagram (/me)"], internal: ["um erro interno do Apex depois do retorno do Facebook", "an internal Apex error after Facebook returned"] };
      if (fm && steps[fm[1]]) { line(card, t("Etapa que falhou: ", "Step that failed: ") + t(steps[fm[1]][0], steps[fm[1]][1]) + (fm[2] === "none" || fm[1] === "internal" ? "." : t(". Código de erro: ", ". Error code: ") + fm[2] + "."), "sc-note is-error"); }
      else if (back === "failed-internal") { line(card, t("Etapa que falhou: um erro interno do Apex depois do retorno do Facebook.", "Step that failed: an internal Apex error after Facebook returned."), "sc-note is-error"); }
    }
    if (!s) { line(card, t("Carregando...", "Loading...")); box.appendChild(card); return; }
    if (ui.pages) {
      line(card, (ui.pages.length && ui.pages[0].instagram_only) ? t("Escolha a conta do Instagram da sua empresa:", "Choose your business's Instagram account:") : ui.pages.length ? t("Escolha a página do Facebook da sua empresa:", "Choose your business's Facebook Page:") : (ui.instagramOnly ? t("O Instagram não listou nenhuma conta para este acesso.", "Instagram listed no account for this access.") : t("O Facebook não listou nenhuma página que você administra.", "Facebook listed no Page that you manage.")), ui.pages.length ? "sc-note" : "sc-note is-error");
      if (!ui.pages.length) { line(card, (isEn() ? ui.detailEn : ui.detailPt) || t("Nenhum detalhe veio do Worker.", "No detail came back from the Worker."), "sc-note is-error"); }
      var list = el("div", "sc-actions");
      ui.pages.forEach(function (p) {
        var label = p.instagram_only ? "Instagram" + (p.instagram_handle ? " @" + p.instagram_handle : "") : p.name + (p.instagram ? " + Instagram" + (p.instagram_handle ? " @" + p.instagram_handle : "") : " (" + t("sem conta profissional do Instagram ligada", "no Instagram professional account linked") + ")");
        var b = btn(label, "btn-gold", function () { pick(p.id); }); b.disabled = ui.busy; list.appendChild(b);
      });
      list.appendChild(btn(t("Cancelar", "Cancel"), "btn-line", function () { ui.pages = null; ui.pending = ""; draw(); }));
      card.appendChild(list); box.appendChild(card); return;
    }
    if (s.failed === 403) { if (!formOn && !mode.anyConnected) { line(card, t("Ainda não disponível.", "Not available yet.")); } if (card.children.length > 1) { box.appendChild(card); } return; }
    if (!s.connected) {
      // the question and the checks (the form) carry the choice; this card only says so when there is no form
      if (!s.available && !formOn && !mode.anyConnected) { line(card, t("Ainda não disponível.", "Not available yet.")); }
      if (card.children.length > 1) { box.appendChild(card); }
      return;
    }
    (s.accounts || []).forEach(function (a) {
      var name = (a.network === "instagram" ? "Instagram" : "Facebook") + ": " + (a.network === "instagram" && a.handle ? "@" + a.handle : a.name);
      var h = HEALTH[a.health];
      line(card, name + (h ? " - " + t(h[0], h[1]) : " - " + t("conectado", "connected")) + (a.health === "ok" && !a.webhook_subscribed ? " (" + t("as mensagens novas ainda não chegam aqui", "new messages do not arrive here yet") + ")" : ""), h ? "sc-note is-error" : "sc-note");
    });
    // Who connected: the Facebook login's name and email, shown once. An email that was not shared is said plainly.
    var fbAcc = (s.accounts || []).filter(function (a) { return a.network === "facebook"; })[0] || (s.accounts || [])[0];
    if (fbAcc && fbAcc.connected_by && (fbAcc.connected_by.name || fbAcc.connected_by.email || s.columns_ready)) {
      var cb0 = fbAcc.connected_by;
      line(card, t("Conectado por ", "Connected by ") + (cb0.name ? cb0.name + ", " : "") + (cb0.email ? cb0.email : t("e-mail não compartilhado", "email not shared")), "sc-note");
    }
    (s.features || []).filter(function (f) { return !f.on; }).forEach(function (f) {
      line(card, t(f.pt, f.en) + ": " + t("desligado, falta a permissão ", "off, missing permission ") + f.missing.join(", "), "sc-note is-error");
    });
    // Only when the Worker says (s.ads is always sent by the Worker): an answer without it shows no Ads line and no button.
    var adsKnown = !!s.ads;
    var adsOn = !!(s.ads && s.ads.manage);
    if (adsKnown && !s.instagram_only) {
      line(card, adsOn ? t("Anúncios: permitidos.", "Ads: allowed.") : t("Anúncios: desligados. Reconecte para permitir anúncios.", "Ads: off. Reconnect to allow ads."), "sc-note");
    }
    var acts = el("div", "sc-actions");
    var needs = (s.accounts || []).some(function (a) { return a.health !== "ok"; }) || (s.features || []).some(function (f) { return !f.on; });
    if (adsKnown && !s.instagram_only && !adsOn) { var ab = btn(t("Reconectar e permitir anúncios", "Reconnect and allow ads"), "btn-line", function () { sel.ads = true; connect(); }); ab.disabled = ui.busy; acts.appendChild(ab); }
    if (needs) { var rb = btn(t("Conectar de novo", "Reconnect"), "btn-gold", function () { connect(s.instagram_only ? "instagram" : undefined); }, s.instagram_only ? "social-connect-instagram-only#problems#1" : "social-connect-facebook#problems#4"); rb.disabled = ui.busy; acts.appendChild(rb); }
    if (!ui.confirm) { acts.appendChild(btn(t("Desconectar", "Disconnect"), "btn-line", function () { ui.confirm = true; ui.msg = ""; draw(); }, s.instagram_only ? "social-connect-instagram-only#disconnect#1" : "social-connect-facebook#disconnect#1")); }
    card.appendChild(acts);
    if (ui.confirm) {
      line(card, t("Desconectar e apagar? Isto apaga do Apex as mensagens, os comentários, os números, os rascunhos, os posts agendados e os arquivos enviados desta conexão. Os posts já publicados continuam no seu Facebook e Instagram.", "Disconnect and delete? This deletes from Apex the messages, comments, numbers, drafts, scheduled posts and uploaded files of this connection. Posts already published stay on your Facebook and Instagram."), "sc-note is-error");
      var c2 = el("div", "sc-actions");
      var yes = btn(t("Sim, desconectar e apagar", "Yes, disconnect and delete"), "btn-line", disconnect, s.instagram_only ? "social-connect-instagram-only#disconnect#2" : "social-connect-facebook#disconnect#2"); yes.disabled = ui.busy;
      c2.appendChild(yes);
      c2.appendChild(btn(t("Manter conectado", "Keep it connected"), "btn-gold", function () { ui.confirm = false; draw(); }, s.instagram_only ? "social-connect-instagram-only#disconnect#3" : "social-connect-facebook#disconnect#3"));
      card.appendChild(c2);
    }
    box.appendChild(card);
  }
  mode.draw = draw;

  // ---- the YouTube section of the same panel ------------------------------------------------------------------------
  var yt = { busy: false, msg: "", bad: false, confirm: false, channels: null, pending: "", done: false };
  var ym = search.match(/[?&]social_youtube=([A-Za-z0-9-]{1,40})(?:&|$)/);
  var ytBack = ym ? ym[1] : "";
  var YT_BACK = {
    denied: ["Você não permitiu o acesso no Google. Nada foi conectado.", "You did not allow access at Google. Nothing was connected."],
    expired: ["O pedido venceu ou já foi usado. Toque em Conectar o YouTube de novo.", "The request expired or was already used. Press Connect YouTube again."],
    failed: ["O Google não concluiu a conexão. Nada foi guardado. Tente de novo.", "Google did not complete the connection. Nothing was kept. Try again."],
    scopes: ["Faltou uma permissão. Nada foi guardado. Toque em Conectar o YouTube de novo e deixe as três opções marcadas.", "A permission was missing. Nothing was kept. Press Connect YouTube again and leave all three options ticked."],
    nochannel: ["Esta Conta do Google não tem um canal do YouTube. Nada foi conectado.", "This Google Account has no YouTube channel. Nothing was connected."]
  };
  var YT_PERMISSIONS = [
    ["Ver o seu canal e os seus vídeos: para mostrar aqui os números do canal e a lista de vídeos.", "See your channel and videos: to show your channel's numbers and your video list here."],
    ["Ver os relatórios do seu canal: para mostrar aqui os relatórios do próprio YouTube sobre o seu conteúdo (visualizações, tempo assistido, público).", "See your channel's reports: to show YouTube's own reports about your content here (views, watch time, audience)."],
    ["Enviar os vídeos que você agenda: só os vídeos que você mesmo aprova e agenda no calendário de posts.", "Upload the videos you schedule: only the videos you yourself approve and schedule in the post calendar."]
  ];
  var YT_GOOGLE_ACCESS = "https://security.google.com/settings/security/permissions";
  // Said whenever a Google permission may still be listed at Google although Apex kept nothing (the link is in this section).
  function ytStill() { return t("Se a sua Conta do Google ainda mostrar o Apex, remova o acesso em \"Remover o acesso no Google\", logo abaixo.", "If your Google Account still lists Apex, remove the access with \"Remove access at Google\", just below."); }
  // The last message of this section is kept for this browser tab only, so it is still there after the screen reloads
  // itself (a Disconnect or a new connection restarts the screen). It holds Apex's own words, never a key or a code.
  var YT_NOTE_KEY = "apex_youtube_note";
  function ytSay(msg, bad) {
    yt.msg = msg; yt.bad = !!bad;
    try { window.sessionStorage.setItem(YT_NOTE_KEY, JSON.stringify({ msg: String(msg), bad: !!bad, at: Date.now() })); } catch (e) { yt.kept = false; }
  }
  // Shown only across the reload that follows at once (15 seconds): an older note is dropped.
  function ytRecall() {
    try {
      var raw = window.sessionStorage.getItem(YT_NOTE_KEY);
      if (!raw) { return; }
      window.sessionStorage.removeItem(YT_NOTE_KEY);
      var n = JSON.parse(raw);
      if (n && typeof n.msg === "string" && n.msg.length < 1200 && Date.now() - Number(n.at) < 15000) { yt.msg = n.msg; yt.bad = !!n.bad; yt.done = true; }
    } catch (e) { yt.kept = false; }
  }
  function inApp() {
    try { return !!((window.apexIsNative && window.apexIsNative()) || (window.parent && window.parent !== window && window.parent.apexIsNative && window.parent.apexIsNative())); }
    catch (e) { return false; }
  }
  function linkTo(href, text) { var a = el("a", "sc-link", text); a.setAttribute("href", href); a.setAttribute("target", "_blank"); a.setAttribute("rel", "noopener noreferrer"); return a; }
  // YouTube's API terms ask for these links wherever a person connects a channel.
  function ytLegal(card) {
    var p = el("div", "sc-note", t("Ao conectar, você concorda com os ", "By connecting you agree to the "));
    p.appendChild(linkTo("https://www.youtube.com/t/terms", t("Termos de Serviço do YouTube", "YouTube Terms of Service")));
    p.appendChild(document.createTextNode(". "));
    p.appendChild(linkTo("privacy.html", t("Privacidade do Apex", "Apex privacy")));
    p.appendChild(document.createTextNode(" "));
    p.appendChild(linkTo("https://policies.google.com/privacy", t("Privacidade do Google", "Google privacy")));
    p.appendChild(document.createTextNode(" "));
    p.appendChild(linkTo(YT_GOOGLE_ACCESS, t("Remover o acesso no Google", "Remove access at Google")));
    card.appendChild(p);
  }
  function ytConnect() {
    if (yt.busy) { return; }
    yt.busy = true; yt.msg = ""; draw();
    call("/youtube/start", "POST", {}).then(function (r) {
      yt.busy = false;
      if (!r.ok || typeof r.body.url !== "string" || r.body.url.indexOf("https://accounts.google.com/") !== 0) { yt.msg = wordsAt(r); yt.bad = true; draw(); return; }
      // Google's own page cannot be shown inside a frame: the whole window goes there and comes back to the portal.
      (window.top || window).location.href = r.body.url;
    });
  }
  function ytLoadChannels() {
    yt.busy = true; draw();
    call("/youtube/channels?pending=" + encodeURIComponent(ytBack), "GET").then(function (r) {
      yt.busy = false;
      if (!r.ok) { yt.msg = wordsAt(r); yt.bad = true; yt.channels = null; }
      else { yt.channels = r.body.channels || []; yt.pending = ytBack; }
      draw();
    });
  }
  function ytAfter() { return loadState().then(function () { fire("apex:socialconnected"); }); }
  function ytPick(key) {
    if (yt.busy) { return; }
    yt.busy = true; draw();
    call("/youtube/pick", "POST", { pending: yt.pending, channel: key, language: isEn() ? "en" : "pt" }).then(function (r) {
      yt.busy = false; yt.channels = null; yt.pending = ""; yt.done = true;
      // a refusal says whether the permission was taken back at Google; when it was not, the person is told where to remove it
      if (!r.ok) { yt.msg = words(r) + (r.body && r.body.revoked === true ? "" : " " + ytStill()) + where(r); yt.bad = true; draw(); return; }
      ytSay(t("YouTube conectado. A postagem está ligada para este canal: cada vídeo só sobe depois que você aprova e agenda.", "YouTube connected. Posting is on for this channel: a video goes up only after you approve and schedule it."), false);
      ytAfter();
    });
  }
  function ytCancel() {
    if (yt.busy) { return; }
    yt.busy = true; draw();
    call("/youtube/pick", "POST", { pending: yt.pending, cancel: true }).then(function (r) {
      yt.busy = false; yt.channels = null; yt.pending = ""; yt.done = true;
      // "taken back at Google" is said only when the Worker says it was
      if (!r.ok) { yt.msg = words(r) + " " + ytStill() + where(r); }
      else if (r.body.revoked === true) { yt.msg = t("Cancelado. Nada foi conectado e a permissão foi retirada no Google.", "Canceled. Nothing was connected and the permission was taken back at Google."); }
      else { yt.msg = t("Cancelado. Nada foi conectado e o Apex não guardou nada.", "Canceled. Nothing was connected and Apex kept nothing.") + " " + ytStill(); }
      yt.bad = !r.ok; draw();
    });
  }
  function ytDisconnect() {
    if (yt.busy) { return; }
    yt.busy = true; draw();
    call("/youtube/disconnect", "POST", { confirm: true }).then(function (r) {
      yt.busy = false; yt.confirm = false;
      if (!r.ok) { yt.msg = wordsAt(r); yt.bad = true; draw(); return; }
      // the Worker's note says "taken back at Google" only when Google confirmed it; it is kept across the screen's reload
      ytSay(t(r.body.note_pt || "Desconectado.", r.body.note_en || "Disconnected."), r.body.revoked === false);
      ytAfter();
    });
  }
  function drawYoutube(box) {
    if (!token) { return; }
    var card = el("div", "sc-form sc-youtube");
    var s = mode.youtube;
    // connected: no heading, only one compact line for the channel with its Disconnect
    if (!(s && s.connected && !yt.channels)) { card.appendChild(el("b", "", t("Conexão com o YouTube", "YouTube connection"))); }
    if (yt.msg) { line(card, yt.msg, yt.bad ? "sc-note is-error" : "sc-note"); }
    if (!yt.done && YT_BACK[ytBack]) { line(card, t(YT_BACK[ytBack][0], YT_BACK[ytBack][1]) + (ytBack === "denied" || ytBack === "expired" ? "" : " " + ytStill()), "sc-note is-error"); }
    if (!yt.done && /^failed-/.test(ytBack)) {
      var ytSteps = { google: ["Google devolveu um erro em vez do código", "Google returned an error instead of the code"], nocode: ["o Google não enviou o código", "Google sent no code"], verifier: ["a verificação guardada não pôde ser aberta", "the stored check value could not be opened"], token: ["a troca do código com o Google", "the code exchange with Google"], channel: ["a leitura do seu canal no Google", "reading your channel at Google"], norefresh: ["o Google não deu o acesso que permite atualizar", "Google did not give the refreshable access"], keep: ["guardar o acesso no Apex", "keeping the access in Apex"], internal: ["um erro interno do Apex depois do retorno do Google", "an internal Apex error after Google returned"] };
      var ym2 = /^failed-([a-z]+)(?:-([A-Za-z0-9]+))?$/.exec(ytBack);
      line(card, t(YT_BACK.failed[0], YT_BACK.failed[1]) + " " + ytStill(), "sc-note is-error");
      if (ym2 && ytSteps[ym2[1]]) { line(card, t("Etapa que falhou: ", "Step that failed: ") + t(ytSteps[ym2[1]][0], ytSteps[ym2[1]][1]) + (ym2[2] ? t(". Detalhe: ", ". Detail: ") + ym2[2] + "." : "."), "sc-note is-error"); }
    }
    if (!s) { line(card, t("Carregando...", "Loading...")); box.appendChild(card); return; }
    // back from Google: the confirmation step
    if (yt.channels) {
      line(card, yt.channels.length ? t("Este é o canal que você quer conectar ao Apex?", "Is this the channel you want to connect to Apex?") : t("O Google não informou nenhum canal.", "Google reported no channel."), yt.channels.length ? "sc-note" : "sc-note is-error");
      var list = el("div", "sc-actions");
      yt.channels.forEach(function (c) {
        var name = el("b", "sc-channel-name"); name.textContent = String(c.title || "YouTube") + (c.handle ? " (@" + String(c.handle) + ")" : "");
        card.appendChild(name);
        var b = btn(t("Confirmar este canal", "Confirm this channel"), "btn-gold", function () { ytPick(c.key); }); b.disabled = yt.busy; list.appendChild(b);
      });
      var cb = btn(t("Cancelar", "Cancel"), "btn-line", ytCancel); cb.disabled = yt.busy; list.appendChild(cb);
      card.appendChild(list); box.appendChild(card); return;
    }
    // unchecked (and a form is drawn): the YouTube section stays out of the way unless it has news (a message, the confirmation above)
    // nothing connected on the numbers screen: the checks and the YouTube Connect button are in the grid's own card, so this panel adds no second Connect YouTube block (its news lines above stay)
    if (!s.connected && gridHome()) { if (card.children.length > 1) { box.appendChild(card); } return; }
    // nothing to show about YouTube unless it was checked; with nothing at all connected and no form, the plain Not available yet line stays
    var want = sel.yt || (!formOn && !mode.anyConnected);
    if (s.failed === 403 || (!s.available && !s.connected)) { if (want) { line(card, t("Ainda não disponível.", "Not available yet.")); } if (card.children.length > 1) { box.appendChild(card); } return; }
    if (!s.connected && !want) { if (card.children.length > 1) { box.appendChild(card); } return; }
    if (!s.connected) {
      // the permission wording is folded under one short line (wording unchanged), the same as under the numbers screen's own button
      if (inApp()) { line(card, t("Para conectar, abra o Apex no navegador (computador ou celular). O Google não permite entrar por dentro do app.", "To connect, open Apex in a web browser (computer or phone). Google does not allow signing in inside the app.")); }
      else { var go = connectChoice(t("Conectar o YouTube", "Connect YouTube"), t("Você entra com a sua Conta do Google. É separado do Facebook e do Instagram.", "You sign in with your Google Account. It is separate from Facebook and Instagram."), ytConnect, "social-connect-youtube#connect#5"); go.children[0].disabled = yt.busy; card.appendChild(go); ytLegal(card); ytDetails(card); }
      box.appendChild(card); return;
    }
    var ch = s.channel || {};
    var needs = ch.health !== "ok";
    var who = el("div", needs ? "sc-note is-error" : "sc-note");
    who.textContent = "YouTube: " + String(ch.name || "YouTube") + (ch.handle ? " (@" + String(ch.handle) + ")" : "") + " - " + (needs ? t("o Google pede que você conecte de novo. Os números e os envios deste canal estão parados até lá.", "Google asks you to connect again. This channel's numbers and uploads are stopped until then.") : t("conectado", "connected"));
    card.appendChild(who);
    (s.features || []).filter(function (f) { return !f.on; }).forEach(function (f) { line(card, t(f.pt, f.en) + ": " + t("desligado", "off"), "sc-note is-error"); });
    if (!needs && !s.posting_enabled) { line(card, t("A postagem está desligada para este canal. Ligue no calendário de posts para enviar vídeos.", "Posting is off for this channel. Switch it on in the post calendar to upload videos.")); }
    var acts = el("div", "sc-actions");
    if (needs && !inApp()) { var rb = btn(t("Conectar de novo", "Reconnect"), "btn-gold", ytConnect, "social-connect-youtube#problems#5"); rb.disabled = yt.busy; acts.appendChild(rb); }
    if (needs && inApp()) { line(card, t("Para conectar, abra o Apex no navegador (computador ou celular). O Google não permite entrar por dentro do app.", "To connect, open Apex in a web browser (computer or phone). Google does not allow signing in inside the app.")); }
    if (!yt.confirm) { acts.appendChild(btn(t("Desconectar o YouTube", "Disconnect YouTube"), "btn-line", function () { yt.confirm = true; yt.msg = ""; draw(); }, "social-connect-youtube#disconnect#1")); }
    card.appendChild(acts);
    if (yt.confirm) {
      line(card, t("Desconectar e apagar? O Apex retira a permissão no Google e apaga agora os números do canal, os relatórios, a lista de vídeos, os vídeos agendados e os arquivos de vídeo enviados que nenhum outro post usa. Os vídeos já publicados continuam no seu canal. Você também pode remover o acesso do Apex na página de configurações de segurança do Google.", "Disconnect and delete? Apex takes back its permission at Google and deletes now the channel's numbers, the reports, the video list, the scheduled videos and the uploaded video files no other post uses. Videos already published stay on your channel. You can also remove Apex's access on the Google security settings page."), "sc-note is-error");
      var c2 = el("div", "sc-actions");
      var yes = btn(t("Sim, desconectar e apagar", "Yes, disconnect and delete"), "btn-line", ytDisconnect, "social-connect-youtube#disconnect#2"); yes.disabled = yt.busy;
      c2.appendChild(yes);
      c2.appendChild(btn(t("Manter conectado", "Keep it connected"), "btn-gold", function () { yt.confirm = false; draw(); }, "social-connect-youtube#disconnect#4"));
      card.appendChild(c2);
    }
    box.appendChild(card);
  }

  // ---- the window fits its content ---------------------------------------------------------------------------------
  // Inside the portal's window this page tells the portal how tall it really is (page to portal, same site only), and the portal
  // sizes the window to it: no blank block under the content, the footers sit right below it. While a pop over (a fixed sheet
  // over the page) is open the page says so instead, and the portal gives the window its full size so the sheet has room.
  (function () {
    try {
      if (window.parent === window) { return; }
      var last = "", queued = false;
      var sheetOpen = function () {
        var n = document.querySelectorAll(".modal-overlay, .ib-sheetbg");
        for (var i = 0; i < n.length; i++) { if (!n[i].hidden && n[i].offsetHeight > 0 && window.getComputedStyle(n[i]).display !== "none") { return true; } }
        return false;
      };
      var send = function () {
        queued = false;
        if (!document.body) { return; }
        var open = sheetOpen();
        var h = Math.ceil(document.body.getBoundingClientRect().height);
        var key = (open ? "sheet:" : "") + h;
        if (h > 0 && key !== last) { last = key; window.parent.postMessage({ type: "apex-social-height", height: h, sheet: open }, window.location.origin); }
      };
      var soon = function () { if (!queued) { queued = true; (window.requestAnimationFrame || window.setTimeout)(send); } };
      var watch = function () {
        if (window.ResizeObserver) { new ResizeObserver(soon).observe(document.body); }
        if (window.MutationObserver) { new MutationObserver(soon).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden", "style"] }); }
        window.addEventListener("load", soon); soon();
      };
      if (document.body) { watch(); } else { document.addEventListener("DOMContentLoaded", watch); }
    } catch (e) { /* the window keeps its full size */ }
  })();

  // Called by each screen once its own page is ready (instead of the staff sign in).
  mode.boot = function () {
    whichLoad();
    var lang = (search.match(/[?&]lang=(en|pt)(?:&|$)/) || [])[1];
    if (lang) { setLang(lang); }
    ytRecall();
    draw();
    return loadState().then(function () {
      if (back && back !== "declined" && back !== "failed" && /^[0-9a-f-]{36}$/.test(back)) { loadPages(); }
      if (ytBack && /^[0-9a-f-]{36}$/.test(ytBack)) { ytLoadChannels(); }
    });
  };
})();
