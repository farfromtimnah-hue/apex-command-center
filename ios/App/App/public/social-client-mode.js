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
  function btn(label, cls, fn) { var b = el("button", cls, label); b.setAttribute("type", "button"); b.addEventListener("click", fn); return b; }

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
    if (!token) { return Promise.resolve({ ok: false, status: 401, body: {} }); }
    var o = { method: method || "GET", headers: { "Authorization": "Bearer " + token } };
    if (body !== undefined) { o.headers["Content-Type"] = "application/json"; o.body = JSON.stringify(body); }
    return fetch(WORKER + CLIENT_PREFIX + path, o).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok, status: r.status, body: b || {} }; });
    }).catch(function () { return { ok: false, status: 0, body: {} }; });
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
  function words(r) {
    if (r.status === 0) { return t("Sem conexão.", "No connection."); }
    if (r.status === 401) { return t("Entre de novo no portal.", "Sign in to the portal again."); }
    if (r.status === 403) { return t("Ainda não disponível para a sua conta.", "Not available yet for your account."); }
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
    call("/connect/start", "POST", kind === "instagram" ? { kind: "instagram" } : {}).then(function (r) {
      ui.busy = false;
      if (!r.ok || typeof r.body.url !== "string" || r.body.url.indexOf("https://www.facebook.com/") !== 0) { ui.msg = words(r); ui.bad = true; draw(); return; }
      // Facebook's own page cannot be shown inside a frame: the whole window goes there and comes back to the portal.
      (window.top || window).location.href = r.body.url;
    });
  }
  function loadPages() {
    ui.busy = true; draw();
    call("/connect/pages?pending=" + encodeURIComponent(back), "GET").then(function (r) {
      ui.busy = false;
      if (!r.ok) { ui.msg = words(r); ui.bad = true; ui.pages = null; }
      else { ui.pages = r.body.pages || []; ui.pending = back; }
      draw();
    });
  }
  function pick(id) {
    if (ui.busy) { return; }
    ui.busy = true; draw();
    call("/connect/pick", "POST", { pending: ui.pending, page: id, language: isEn() ? "en" : "pt" }).then(function (r) {
      ui.busy = false; ui.pages = null; ui.pending = "";
      if (!r.ok) { ui.msg = words(r); ui.bad = true; draw(); return; }
      ui.result = r.body; ui.msg = t("Conectado.", "Connected."); ui.bad = false;
      loadState().then(function () { fire("apex:socialconnected"); });
    });
  }
  function disconnect() {
    if (ui.busy) { return; }
    ui.busy = true; draw();
    call("/connect/disconnect", "POST", { confirm: true }).then(function (r) {
      ui.busy = false; ui.confirm = false;
      if (!r.ok) { ui.msg = words(r); ui.bad = true; draw(); return; }
      ui.msg = t(r.body.note_pt || "Desconectado.", r.body.note_en || "Disconnected."); ui.bad = false; ui.result = null;
      loadState().then(function () { fire("apex:socialconnected"); });
    });
  }
  // The Connect buttons, ONE place for both screens. Each choice is a button with one short line under it.
  // With only the Facebook login set: the first choice alone, no question. With the Instagram only login set as well:
  // a short question above, then both choices.
  function connectChoice(label, note, kind) {
    var w = el("div", "sc-choice");
    w.style.cssText = "display:flex;flex-direction:column;align-items:flex-start;gap:6px;";
    var b = btn(label, "btn-gold", function () { if (kind) { connect(kind); } else { connect(); } }); b.disabled = ui.busy; w.appendChild(b);
    w.appendChild(el("div", "sc-note", note));
    return w;
  }
  function connectButtons(host, s) {
    var fbChoice = connectChoice(t("Conectar Facebook e Instagram", "Connect Facebook and Instagram"), t("Você tem uma Página do Facebook. O Instagram ligado a ela vem junto.", "You have a Facebook Page. The Instagram account linked to it comes with it."));
    if (s && s.instagram_login_available) {
      var wrap = el("div", "sc-choices");
      wrap.style.cssText = "display:flex;flex-direction:column;gap:14px;flex:1 1 100%;";
      wrap.appendChild(el("div", "sc-note", t("Como você quer conectar?", "How do you want to connect?")));
      wrap.appendChild(fbChoice);
      wrap.appendChild(connectChoice(t("Conectar só o Instagram", "Connect Instagram only"), t("Você não tem Página do Facebook. Você entra com a sua conta empresarial da Meta.", "You have no Facebook Page. You sign in with your Meta business account."), "instagram"));
      host.appendChild(wrap);
      return null;
    }
    host.appendChild(fbChoice);
    return null;
  }
  function line(box, text, cls) { box.appendChild(el("div", cls || "sc-note", text)); }
  // ONE panel: the Facebook and Instagram section, then the YouTube section.
  function draw() {
    var box = document.getElementById("socialConnect");
    if (!box) { return; }
    box.replaceChildren();
    box.hidden = false;
    // one column (the same class as each section), so the two sections keep the same space between them as their own lines
    var wrap = el("div", "sc-form");
    box.appendChild(wrap);
    drawMeta(wrap);
    drawYoutube(wrap);
    drawNothingYet();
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
    card.appendChild(el("b", "", t("Nada conectado ainda.", "Nothing is connected yet.")));
    line(card, t("Conecte uma conta para ver os seus números aqui.", "Connect an account to see your numbers here."));
    line(card, t("O Apex só lê e publica nas SUAS contas. Você pode desconectar quando quiser, e tudo é apagado.", "Apex only reads and posts on YOUR accounts. You can disconnect whenever you want, and everything is deleted."));
    var acts = el("div", "sc-actions");
    var igNote = metaOk ? connectButtons(acts, mode.state) : null;
    if (ytOk && !inApp()) { var yb = btn(t("Conectar o YouTube", "Connect YouTube"), "btn-gold", ytConnect); yb.disabled = yt.busy; acts.appendChild(yb); }
    card.appendChild(acts);
    if (igNote) { card.appendChild(igNote); }
    if (ytOk && inApp()) { line(card, t("Para conectar o YouTube, abra o Apex no navegador (computador ou celular). O Google não permite entrar por dentro do app.", "To connect YouTube, open Apex in a web browser (computer or phone). Google does not allow signing in inside the app.")); }
    grid.appendChild(card);
  }
  function drawMeta(box) {
    var card = el("div", "sc-form");
    card.appendChild(el("b", "", t("Conexão com o Facebook e o Instagram", "Facebook and Instagram connection")));
    if (!token) { line(card, t("Entre de novo no portal para usar esta tela.", "Sign in to the portal again to use this screen."), "sc-note is-error"); box.appendChild(card); return; }
    var s = mode.state;
    if (ui.msg) { line(card, ui.msg, ui.bad ? "sc-note is-error" : "sc-note"); }
    if (back === "declined") { line(card, t("Você não concluiu a conexão no Facebook. Nada foi conectado.", "You did not finish the connection on Facebook. Nothing was connected."), "sc-note is-error"); }
    if (back === "failed") { line(card, t("O Facebook não concluiu a conexão. Tente de novo.", "Facebook did not complete the connection. Try again."), "sc-note is-error"); }
    if (!s) { line(card, t("Carregando...", "Loading...")); box.appendChild(card); return; }
    if (ui.pages) {
      line(card, (ui.pages.length && ui.pages[0].instagram_only) ? t("Escolha a conta do Instagram da sua empresa:", "Choose your business's Instagram account:") : ui.pages.length ? t("Escolha a página do Facebook da sua empresa:", "Choose your business's Facebook Page:") : t("O Facebook não listou nenhuma página que você administra.", "Facebook listed no Page that you manage."), ui.pages.length ? "sc-note" : "sc-note is-error");
      var list = el("div", "sc-actions");
      ui.pages.forEach(function (p) {
        var label = p.instagram_only ? "Instagram" + (p.instagram_handle ? " @" + p.instagram_handle : "") : p.name + (p.instagram ? " + Instagram" + (p.instagram_handle ? " @" + p.instagram_handle : "") : " (" + t("sem conta profissional do Instagram ligada", "no Instagram professional account linked") + ")");
        var b = btn(label, "btn-gold", function () { pick(p.id); }); b.disabled = ui.busy; list.appendChild(b);
      });
      list.appendChild(btn(t("Cancelar", "Cancel"), "btn-line", function () { ui.pages = null; ui.pending = ""; draw(); }));
      card.appendChild(list); box.appendChild(card); return;
    }
    if (s.failed === 403) { line(card, t("Ainda não disponível.", "Not available yet.")); box.appendChild(card); return; }
    if (!s.connected) {
      line(card, s.available ? t("Ainda não disponível: conecte a página do Facebook da sua empresa e a conta profissional do Instagram ligada a ela.", "Not available yet: connect your business's Facebook Page and the Instagram professional account linked to it.") : t("Ainda não disponível.", "Not available yet."));
      line(card, t("O Apex só lê e publica nas SUAS contas. Você pode desconectar quando quiser, e tudo é apagado.", "Apex only reads and posts on YOUR accounts. You can disconnect whenever you want, and everything is deleted."));
      if (s.available) { var a0 = el("div", "sc-actions"); var n0 = connectButtons(a0, s); card.appendChild(a0); if (n0) { card.appendChild(n0); } }
      box.appendChild(card); return;
    }
    (s.accounts || []).forEach(function (a) {
      var name = (a.network === "instagram" ? "Instagram" : "Facebook") + ": " + (a.network === "instagram" && a.handle ? "@" + a.handle : a.name);
      var h = HEALTH[a.health];
      line(card, name + (h ? " - " + t(h[0], h[1]) : " - " + t("conectado", "connected")) + (a.health === "ok" && !a.webhook_subscribed ? " (" + t("as mensagens novas ainda não chegam aqui", "new messages do not arrive here yet") + ")" : ""), h ? "sc-note is-error" : "sc-note");
    });
    (s.features || []).filter(function (f) { return !f.on; }).forEach(function (f) {
      line(card, t(f.pt, f.en) + ": " + t("desligado, falta a permissão ", "off, missing permission ") + f.missing.join(", "), "sc-note is-error");
    });
    var acts = el("div", "sc-actions");
    var needs = (s.accounts || []).some(function (a) { return a.health !== "ok"; }) || (s.features || []).some(function (f) { return !f.on; });
    if (needs) { var rb = btn(t("Conectar de novo", "Reconnect"), "btn-gold", function () { connect(s.instagram_only ? "instagram" : undefined); }); rb.disabled = ui.busy; acts.appendChild(rb); }
    if (!ui.confirm) { acts.appendChild(btn(t("Desconectar", "Disconnect"), "btn-line", function () { ui.confirm = true; ui.msg = ""; draw(); })); }
    card.appendChild(acts);
    if (ui.confirm) {
      line(card, t("Desconectar e apagar? Isto apaga do Apex as mensagens, os comentários, os números, os rascunhos, os posts agendados e os arquivos enviados desta conexão. Os posts já publicados continuam no seu Facebook e Instagram.", "Disconnect and delete? This deletes from Apex the messages, comments, numbers, drafts, scheduled posts and uploaded files of this connection. Posts already published stay on your Facebook and Instagram."), "sc-note is-error");
      var c2 = el("div", "sc-actions");
      var yes = btn(t("Sim, desconectar e apagar", "Yes, disconnect and delete"), "btn-line", disconnect); yes.disabled = ui.busy;
      c2.appendChild(yes);
      c2.appendChild(btn(t("Manter conectado", "Keep it connected"), "btn-gold", function () { ui.confirm = false; draw(); }));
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
      if (!r.ok || typeof r.body.url !== "string" || r.body.url.indexOf("https://accounts.google.com/") !== 0) { yt.msg = words(r); yt.bad = true; draw(); return; }
      // Google's own page cannot be shown inside a frame: the whole window goes there and comes back to the portal.
      (window.top || window).location.href = r.body.url;
    });
  }
  function ytLoadChannels() {
    yt.busy = true; draw();
    call("/youtube/channels?pending=" + encodeURIComponent(ytBack), "GET").then(function (r) {
      yt.busy = false;
      if (!r.ok) { yt.msg = words(r); yt.bad = true; yt.channels = null; }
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
      if (!r.ok) { yt.msg = words(r) + (r.body && r.body.revoked === true ? "" : " " + ytStill()); yt.bad = true; draw(); return; }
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
      if (!r.ok) { yt.msg = words(r) + " " + ytStill(); }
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
      if (!r.ok) { yt.msg = words(r); yt.bad = true; draw(); return; }
      // the Worker's note says "taken back at Google" only when Google confirmed it; it is kept across the screen's reload
      ytSay(t(r.body.note_pt || "Desconectado.", r.body.note_en || "Disconnected."), r.body.revoked === false);
      ytAfter();
    });
  }
  function drawYoutube(box) {
    if (!token) { return; }
    var card = el("div", "sc-form sc-youtube");
    card.appendChild(el("b", "", t("Conexão com o YouTube", "YouTube connection")));
    var s = mode.youtube;
    if (yt.msg) { line(card, yt.msg, yt.bad ? "sc-note is-error" : "sc-note"); }
    if (!yt.done && YT_BACK[ytBack]) { line(card, t(YT_BACK[ytBack][0], YT_BACK[ytBack][1]) + (ytBack === "denied" || ytBack === "expired" ? "" : " " + ytStill()), "sc-note is-error"); }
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
    if (s.failed === 403 || (!s.available && !s.connected)) { line(card, t("Ainda não disponível.", "Not available yet.")); box.appendChild(card); return; }
    if (!s.connected) {
      line(card, t("Não conectado. Conecte o canal do YouTube da sua empresa para ver os números do canal aqui e agendar o envio dos seus vídeos. O Apex vai pedir ao Google estas três permissões:", "Not connected. Connect your business's YouTube channel to see your channel's numbers here and schedule your video uploads. Apex will ask Google for these three permissions:"));
      var ul = el("ul", "sc-perms");
      YT_PERMISSIONS.forEach(function (p) { ul.appendChild(el("li", "sc-note", t(p[0], p[1]))); });
      card.appendChild(ul);
      line(card, t("O Apex nunca muda nem apaga mais nada no seu canal. Você pode desconectar quando quiser, e tudo o que o Apex guardou é apagado.", "Apex never changes or deletes anything else on your channel. You can disconnect whenever you want, and everything Apex stored is deleted."));
      if (inApp()) { line(card, t("Para conectar, abra o Apex no navegador (computador ou celular). O Google não permite entrar por dentro do app.", "To connect, open Apex in a web browser (computer or phone). Google does not allow signing in inside the app.")); }
      else { var a0 = el("div", "sc-actions"); var go = btn(t("Conectar o YouTube", "Connect YouTube"), "btn-gold", ytConnect); go.disabled = yt.busy; a0.appendChild(go); card.appendChild(a0); }
      ytLegal(card);
      box.appendChild(card); return;
    }
    var ch = s.channel || {};
    var needs = ch.health !== "ok";
    var who = el("div", needs ? "sc-note is-error" : "sc-note");
    who.textContent = "YouTube: " + String(ch.name || "YouTube") + (ch.handle ? " (@" + String(ch.handle) + ")" : "") + " - " + (needs ? t("o Google pede que você conecte de novo. Os números e os envios deste canal estão parados até lá.", "Google asks you to connect again. This channel's numbers and uploads are stopped until then.") : t("conectado", "connected"));
    card.appendChild(who);
    (s.features || []).forEach(function (f) { line(card, t(f.pt, f.en) + ": " + (f.on ? t("ligado", "on") : t("desligado", "off")), f.on ? "sc-note" : "sc-note is-error"); });
    if (!needs) { line(card, s.posting_enabled ? t("A postagem está ligada para este canal. Cada vídeo só sobe depois que você aprova e agenda. Você pode desligar no calendário de posts.", "Posting is on for this channel. A video goes up only after you approve and schedule it. You can switch it off in the post calendar.") : t("A postagem está desligada para este canal. Ligue no calendário de posts para enviar vídeos.", "Posting is off for this channel. Switch it on in the post calendar to upload videos.")); }
    var acts = el("div", "sc-actions");
    if (needs && !inApp()) { var rb = btn(t("Conectar de novo", "Reconnect"), "btn-gold", ytConnect); rb.disabled = yt.busy; acts.appendChild(rb); }
    if (needs && inApp()) { line(card, t("Para conectar, abra o Apex no navegador (computador ou celular). O Google não permite entrar por dentro do app.", "To connect, open Apex in a web browser (computer or phone). Google does not allow signing in inside the app.")); }
    if (!yt.confirm) { acts.appendChild(btn(t("Desconectar o YouTube", "Disconnect YouTube"), "btn-line", function () { yt.confirm = true; yt.msg = ""; draw(); })); }
    card.appendChild(acts);
    if (yt.confirm) {
      line(card, t("Desconectar e apagar? O Apex retira a permissão no Google e apaga agora os números do canal, os relatórios, a lista de vídeos, os vídeos agendados e os arquivos de vídeo enviados que nenhum outro post usa. Os vídeos já publicados continuam no seu canal. Você também pode remover o acesso do Apex na página de configurações de segurança do Google.", "Disconnect and delete? Apex takes back its permission at Google and deletes now the channel's numbers, the reports, the video list, the scheduled videos and the uploaded video files no other post uses. Videos already published stay on your channel. You can also remove Apex's access on the Google security settings page."), "sc-note is-error");
      var c2 = el("div", "sc-actions");
      var yes = btn(t("Sim, desconectar e apagar", "Yes, disconnect and delete"), "btn-line", ytDisconnect); yes.disabled = yt.busy;
      c2.appendChild(yes);
      c2.appendChild(btn(t("Manter conectado", "Keep it connected"), "btn-gold", function () { yt.confirm = false; draw(); }));
      card.appendChild(c2);
    }
    ytLegal(card);
    box.appendChild(card);
  }

  // Called by each screen once its own page is ready (instead of the staff sign in).
  mode.boot = function () {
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
