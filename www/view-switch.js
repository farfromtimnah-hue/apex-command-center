// View switcher for a person with two views (business and partner area),
// 2026-12-07. Same look as the staff side switch in nav.js: a gold header pill
// and a small dark menu with a check on the current view. A person with one view
// never sees it: the Worker decides (GET /api/two-views).
(function () {
  var API = "https://apex-api.farfromtimnah.workers.dev";
  var FLAG = "apex_two_views";
  var asked = 0;

  function store(k, v) { try { if (v === null) { localStorage.removeItem(k); } else { localStorage.setItem(k, v); } } catch (e) { /* storage blocked */ } }
  function read(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }
  function el(tag, cls) { var n = document.createElement(tag); if (cls) { n.className = cls; } return n; }
  function bi(node, pt, en) {
    var a = el("span", "show-pt"), b = el("span", "show-en");
    a.textContent = pt; b.textContent = en;
    node.textContent = ""; node.appendChild(a); node.appendChild(b);
    return node;
  }
  function call(path, token, body) {
    return fetch(API + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d || {} }; });
    });
  }
  function css() {
    if (document.getElementById("apexViewCss")) { return; }
    var s = el("style"); s.id = "apexViewCss";
    s.textContent =
      ".apex-view-btn{display:inline-flex;align-items:center;gap:6px;background:transparent;border:1.5px solid rgba(255,255,255,0.18);color:#C9A43A;font-family:'Inter',sans-serif;font-size:11px;font-weight:700;padding:0 10px;height:36px;border-radius:18px;cursor:pointer;flex-shrink:0;white-space:nowrap}" +
      ".apex-view-menu{position:fixed;z-index:10000;min-width:210px;max-width:calc(100vw - 16px);background:#1a1a1d;border:1px solid #3a3a40;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,0.45);padding:6px;font-family:'Inter',sans-serif}" +
      ".apex-view-menu button{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;background:none;border:none;color:rgba(255,255,255,0.8);font-family:'Inter',sans-serif;font-size:14px;font-weight:500;padding:12px;border-radius:8px;cursor:pointer;text-align:left;min-height:44px}" +
      ".apex-view-menu button:hover{background:rgba(255,255,255,0.08)}" +
      ".apex-view-menu button.apex-view-current{color:#C9A43A}" +
      ".apex-view-note{font-size:10px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase;color:rgba(255,255,255,0.35);padding:6px 12px 4px}" +
      ".apex-view-error{font-size:12px;color:#e08585;padding:4px 12px 8px}" +
      ".apex-view-error:empty{display:none}";
    document.head.appendChild(s);
  }
  function closeMenu() {
    var m = document.getElementById("apexViewMenu");
    if (m && m.parentNode) { m.parentNode.removeChild(m); }
    var b = document.getElementById("apexViewBtn");
    if (b) { b.setAttribute("aria-expanded", "false"); }
    document.removeEventListener("click", outside, true);
  }
  function outside(ev) {
    var m = document.getElementById("apexViewMenu");
    if (m && ev.target && m.contains(ev.target)) { return; }
    if (ev.target && ev.target.closest && ev.target.closest("#apexViewBtn")) { ev.stopPropagation(); }
    closeMenu();
  }

  function go(here, token, to, button, error) {
    button.disabled = true;
    error.textContent = "";
    function failed() { button.disabled = false; bi(error, "Não foi possível trocar. Tente novamente.", "Could not switch. Try again."); }
    call("/api/two-views/switch", token, { to: to }).then(function (r) {
      if (!r.ok || !r.data.token) { failed(); return; }
      store(FLAG, "1");
      if (to === "partner") {
        store("apex_partner_token", r.data.token);
        // The partner area opens in the language the portal is showing.
        store("apex_partner_lang", document.body.classList.contains("lang-en") ? "en" : "pt");
        window.location.href = "partner.html";
      } else {
        store("apex_client_token", r.data.token);
        store("apex_client_id", r.data.client_id);
        store("apex_client_name", r.data.client_name || "");
        window.location.href = "portal.html";
      }
    }).catch(failed);
  }

  function openMenu(btn, here, token, data) {
    if (document.getElementById("apexViewMenu")) { closeMenu(); return; }
    var menu = el("div", "apex-view-menu");
    menu.id = "apexViewMenu";
    menu.setAttribute("role", "menu");
    var note = el("div", "apex-view-note");
    bi(note, "Trocar de área", "Switch view");
    menu.appendChild(note);
    var error = el("div", "apex-view-error");
    error.setAttribute("role", "status");
    function item(pt, en, current, to) {
      var b = el("button", current ? "apex-view-current" : "");
      b.type = "button";
      b.setAttribute("role", "menuitem");
      b.appendChild(bi(el("span"), pt, en));
      if (current) { var c = el("span"); c.textContent = "✓"; c.setAttribute("aria-hidden", "true"); b.appendChild(c); }
      b.onclick = function () { if (current) { closeMenu(); return; } go(here, token, to, b, error); };
      menu.appendChild(b);
    }
    var others = data.businesses || [];
    if (here === "business") {
      item("Meu negócio", "My business", true);
      others.forEach(function (biz) { item(biz.name, biz.name, false, biz.id); });
      if (data.partner) { item("Área do parceiro", "Partner area", false, "partner"); }
    } else {
      var many = others.length > 1;
      others.forEach(function (biz) {
        item(many ? biz.name : "Meu negócio", many ? biz.name : "My business", false, biz.id);
      });
      item("Área do parceiro", "Partner area", true);
    }
    menu.appendChild(error);
    document.body.appendChild(menu);
    var r = btn.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 226)) + "px";
    menu.style.top = (r.bottom + 6) + "px";
    btn.setAttribute("aria-expanded", "true");
    window.setTimeout(function () { document.addEventListener("click", outside, true); }, 0);
  }

  window.apexViewSwitchRemove = function () {
    asked += 1;
    closeMenu();
    var b = document.getElementById("apexViewBtn");
    if (b && b.parentNode) { b.parentNode.removeChild(b); }
  };

  // here: "business" (portal.html) or "partner" (partner.html); token: that page's session.
  window.apexViewSwitch = function (here, token) {
    window.apexViewSwitchRemove();
    var mine = asked;
    if (!token) { return Promise.resolve(); }
    return call("/api/two-views", token).then(function (r) {
      if (mine !== asked || !r.ok) { return; }
      var has = r.data.partner === true || !!(r.data.businesses && r.data.businesses.length);
      var host = document.querySelector(".header-right");
      if (!has || !host) { return; }
      css();
      var b = el("button", "apex-view-btn");
      b.type = "button";
      b.id = "apexViewBtn";
      b.setAttribute("aria-haspopup", "menu");
      b.setAttribute("aria-expanded", "false");
      if (here === "business") { bi(b, "Meu negócio ▾", "My business ▾"); }
      else { bi(b, "Parceiro ▾", "Partner ▾"); }
      b.onclick = function () { openMenu(b, here, token, r.data); };
      host.insertBefore(b, host.firstChild);
    }).catch(function () { /* no switcher without a connection */ });
  };

  // Signing out after switching signs out of both views on this device.
  window.apexViewSignOut = function (here) {
    if (read(FLAG) !== "1") { return; }
    store(FLAG, null);
    var key = here === "business" ? "apex_partner_token" : "apex_client_token";
    var token = read(key);
    if (!token) { return; }
    var path = here === "business" ? "/api/affiliate-portal/logout" : "/api/auth/client-logout";
    try {
      fetch(API + path, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token }, body: "{}" })
        .then(function () {}, function () {});
    } catch (e) { /* the local sign out below still happens */ }
    store(key, null);
    if (here === "partner") { store("apex_client_id", null); store("apex_client_name", null); }
  };
})();
