// The ONE setting of the three social screens (social.html, social-calendar.html, social-inbox.html).
// Each screen has one implementation. Opened by Apex staff it works as always. Opened inside the client portal
// (the portal tab frames the same page with ?portal=1) it runs in CLIENT mode:
//   - every call goes to /api/portal/social/... (the client's own business, decided by the Worker from the session),
//   - the staff only controls are not drawn (assign, hand off, notes, block, setup, collab, saved replies,
//     hand entered numbers, the notes box, website visits, YouTube),
//   - the Connect Facebook and Instagram panel is shown (this file draws it, once, for all three screens).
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
    connected: null,                      // null until the state was read; then true or false
    state: null
  };
  window.SocialMode = mode;
  if (!client) { return; }

  document.documentElement.classList.add("social-client");
  var WORKER = "https://apex-api.farfromtimnah.workers.dev";
  function isEn() { return document.body ? document.body.classList.contains("lang-en") : true; }
  function t(pt, en) { return isEn() ? en : pt; }
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) { n.className = cls; } if (text !== undefined && text !== null) { n.textContent = String(text); } return n; }
  function btn(label, cls, fn) { var b = el("button", cls, label); b.setAttribute("type", "button"); b.addEventListener("click", fn); return b; }

  // The language follows the portal: ?lang=en or pt when the frame opens, and a message from the portal when the person switches.
  function setLang(lang) {
    if (!document.body || (lang !== "en" && lang !== "pt")) { return; }
    document.body.classList.remove(lang === "en" ? "lang-pt" : "lang-en");
    document.body.classList.add(lang === "en" ? "lang-en" : "lang-pt");
    try { document.dispatchEvent(new CustomEvent("apex:langchange")); } catch (e) { /* an old browser: the next load shows the language */ }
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
      draw();
      try { document.dispatchEvent(new CustomEvent("apex:socialstate")); } catch (e) { /* the screen reads the state at its next load */ }
    });
  }
  function connect() {
    if (ui.busy) { return; }
    ui.busy = true; ui.msg = ""; draw();
    call("/connect/start", "POST", {}).then(function (r) {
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
      loadState().then(function () { try { document.dispatchEvent(new CustomEvent("apex:socialconnected")); } catch (e) { /* shown at the next load */ } });
    });
  }
  function disconnect() {
    if (ui.busy) { return; }
    ui.busy = true; draw();
    call("/connect/disconnect", "POST", { confirm: true }).then(function (r) {
      ui.busy = false; ui.confirm = false;
      if (!r.ok) { ui.msg = words(r); ui.bad = true; draw(); return; }
      ui.msg = t(r.body.note_pt || "Desconectado.", r.body.note_en || "Disconnected."); ui.bad = false; ui.result = null;
      loadState().then(function () { try { document.dispatchEvent(new CustomEvent("apex:socialconnected")); } catch (e) { /* shown at the next load */ } });
    });
  }
  function line(box, text, cls) { box.appendChild(el("div", cls || "sc-note", text)); }
  function draw() {
    var box = document.getElementById("socialConnect");
    if (!box) { return; }
    box.replaceChildren();
    box.hidden = false;
    var card = el("div", "sc-form");
    card.appendChild(el("b", "", t("Conexão com o Facebook e o Instagram", "Facebook and Instagram connection")));
    if (!token) { line(card, t("Entre de novo no portal para usar esta tela.", "Sign in to the portal again to use this screen."), "sc-note is-error"); box.appendChild(card); return; }
    var s = mode.state;
    if (ui.msg) { line(card, ui.msg, ui.bad ? "sc-note is-error" : "sc-note"); }
    if (back === "declined") { line(card, t("Você não concluiu a conexão no Facebook. Nada foi conectado.", "You did not finish the connection on Facebook. Nothing was connected."), "sc-note is-error"); }
    if (back === "failed") { line(card, t("O Facebook não concluiu a conexão. Tente de novo.", "Facebook did not complete the connection. Try again."), "sc-note is-error"); }
    if (!s) { line(card, t("Carregando...", "Loading...")); box.appendChild(card); return; }
    if (ui.pages) {
      line(card, ui.pages.length ? t("Escolha a página do Facebook da sua empresa:", "Choose your business's Facebook Page:") : t("O Facebook não listou nenhuma página que você administra.", "Facebook listed no Page that you manage."), ui.pages.length ? "sc-note" : "sc-note is-error");
      var list = el("div", "sc-actions");
      ui.pages.forEach(function (p) {
        var label = p.name + (p.instagram ? " + Instagram" + (p.instagram_handle ? " @" + p.instagram_handle : "") : " (" + t("sem conta profissional do Instagram ligada", "no Instagram professional account linked") + ")");
        var b = btn(label, "btn-gold", function () { pick(p.id); }); b.disabled = ui.busy; list.appendChild(b);
      });
      list.appendChild(btn(t("Cancelar", "Cancel"), "btn-line", function () { ui.pages = null; ui.pending = ""; draw(); }));
      card.appendChild(list); box.appendChild(card); return;
    }
    if (s.failed === 403) { line(card, t("Ainda não disponível.", "Not available yet.")); box.appendChild(card); return; }
    if (!s.connected) {
      line(card, s.available ? t("Ainda não disponível: conecte a página do Facebook da sua empresa e a conta profissional do Instagram ligada a ela.", "Not available yet: connect your business's Facebook Page and the Instagram professional account linked to it.") : t("Ainda não disponível.", "Not available yet."));
      line(card, t("O Apex só lê e publica nas SUAS contas. Você pode desconectar quando quiser, e tudo é apagado.", "Apex only reads and posts on YOUR accounts. You can disconnect whenever you want, and everything is deleted."));
      if (s.available) { var a0 = el("div", "sc-actions"); var cb = btn(t("Conectar o Facebook e o Instagram", "Connect Facebook and Instagram"), "btn-gold", connect); cb.disabled = ui.busy; a0.appendChild(cb); card.appendChild(a0); }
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
    if (needs) { var rb = btn(t("Conectar de novo", "Reconnect"), "btn-gold", connect); rb.disabled = ui.busy; acts.appendChild(rb); }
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

  // Called by each screen once its own page is ready (instead of the staff sign in).
  mode.boot = function () {
    var lang = (search.match(/[?&]lang=(en|pt)(?:&|$)/) || [])[1];
    if (lang) { setLang(lang); }
    draw();
    return loadState().then(function () { if (back && back !== "declined" && back !== "failed" && /^[0-9a-f-]{36}$/.test(back)) { loadPages(); } });
  };
})();
