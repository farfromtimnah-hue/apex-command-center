// The staff control that turns a business's access off and on (run B, phase 11),
// on the staff client page. Turning off takes two separate windows inside the
// page; turning on takes one. The server decides who may see it.
//
// apexAccessSwitchMount({ card, body, path, api(path, opts), isEn() })
// apexAccessSwitchRedraw() after the page language changes.
(function () {
  var TEXT = {
    en: {
      on: "Access is on.", offSince: "Access off since {date}, by Apex staff.",
      turnOff: "Turn off access", turnOn: "Turn access on",
      title: "Turn off access for this account?",
      all: "ALL users on this account will no longer be able to access it: owner, partners, staff and salespeople. Users affected: {n}.",
      cancel: "Cancel", next: "Continue",
      again: "Confirm once more: turn off access for {name} now.", yes: "Yes, turn off access",
      sure: "Are you sure you want to turn access back on for {name}?", yesOn: "Yes, turn it on",
      failed: "We could not save. Nothing changed."
    },
    pt: {
      on: "Acesso ligado.", offSince: "Acesso desligado desde {date}, pela equipe Apex.",
      turnOff: "Desligar o acesso", turnOn: "Reativar o acesso",
      title: "Desligar o acesso desta conta?",
      all: "TODOS os usuários desta conta não vão mais conseguir entrar: dono, sócios, equipe e vendedores. Usuários afetados: {n}.",
      cancel: "Cancelar", next: "Continuar",
      again: "Confirme mais uma vez: desligar o acesso de {name} agora.", yes: "Sim, desligar o acesso",
      sure: "Tem certeza de que quer reativar o acesso de {name}?", yesOn: "Sim, reativar",
      failed: "Não foi possível salvar. Nada mudou."
    }
  };
  // Both windows have the same height with the buttons pinned to the bottom, so
  // the bottom button of window two (Cancel) sits where Continue was.
  var CSS =
    ".apxs-overlay{position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(20,18,16,0.55);z-index:10050;display:flex;align-items:flex-end;justify-content:center;}" +
    ".apxs-box{background:#fff;color:#1a1a1d;width:100%;max-width:440px;height:390px;max-height:96vh;overflow-y:auto;display:flex;flex-direction:column;border-radius:16px 16px 0 0;padding:20px 20px calc(20px + env(safe-area-inset-bottom));font-size:14px;line-height:1.5;box-sizing:border-box;}" +
    "@media (min-width:601px){.apxs-overlay{align-items:center;padding:16px;}.apxs-box{border-radius:16px;}}" +
    ".apxs-title{font-size:16px;font-weight:700;margin:0 0 10px;}" +
    ".apxs-p{margin:0 0 10px;}" +
    ".apxs-error{color:#b44040;font-weight:600;margin:0;}" +
    ".apxs-buttons{margin-top:auto;display:flex;flex-direction:column;gap:10px;}" +
    ".apxs-btn{min-height:48px;width:100%;border-radius:10px;font-family:inherit;font-size:14px;font-weight:700;cursor:pointer;background:#fff;border:1px solid #e8e2d9;color:#1a1a1d;}" +
    ".apxs-danger{background:#b44040;border-color:#b44040;color:#fff;}" +
    ".apxs-btn:disabled{opacity:0.42;cursor:not-allowed;}";

  var cfg = null;
  var state = null;
  var pushed = false;

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) { node.className = cls; }
    if (text !== undefined && text !== null) { node.textContent = text; }
    return node;
  }
  function button(label, cls, fn) {
    var b = el("button", cls, label);
    b.setAttribute("type", "button");
    b.addEventListener("click", fn);
    return b;
  }
  function words() { return TEXT[cfg.isEn() ? "en" : "pt"]; }
  function usDate(ymd) {
    var p = String(ymd || "").split("-");
    return p.length === 3 ? p[1] + "/" + p[2] + "/" + p[0] : "";
  }

  function removeWindow() {
    var old = document.getElementById("apxSwitch");
    if (old && old.parentNode) { old.parentNode.removeChild(old); }
  }
  function close() {
    removeWindow();
    if (pushed) {
      pushed = false;
      if (window.history && window.history.back) { window.history.back(); }
    }
  }
  function onBack() { pushed = false; removeWindow(); }

  function openWindow(title, lines, makeButtons) {
    removeWindow();
    if (!pushed && window.history && window.history.pushState) {
      window.history.pushState({ apxSwitch: 1 }, "");
      pushed = true;
    }
    var overlay = el("div", "apxs-overlay");
    overlay.id = "apxSwitch";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.addEventListener("click", function (ev) { if (ev.target === overlay) { close(); } });
    var box = el("div", "apxs-box");
    if (title) { box.appendChild(el("div", "apxs-title", title)); }
    for (var i = 0; i < lines.length; i++) { box.appendChild(el("p", "apxs-p", lines[i])); }
    var error = el("p", "apxs-error", words().failed);
    error.hidden = true;
    error.setAttribute("role", "alert");
    box.appendChild(error);
    var row = el("div", "apxs-buttons");
    var made = makeButtons(error);
    for (var j = 0; j < made.length; j++) { row.appendChild(made[j]); }
    box.appendChild(row);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
  }

  function save(off, confirmButton, error) {
    if (confirmButton.disabled) { return; }
    confirmButton.disabled = true;
    error.hidden = true;
    function fail() { error.hidden = false; confirmButton.disabled = false; }
    cfg.api(cfg.path, { method: "POST", body: { off: off, confirm: true } }).then(function (res) {
      if (!res.ok) { fail(); return; }
      return res.json().then(function (data) { state = data; close(); draw(); });
    }).catch(fail);
  }

  function offWindowOne() {
    var t = words();
    openWindow(state.name, [t.title, t.all.replace("{n}", String(state.users_affected))], function () {
      return [button(t.cancel, "apxs-btn", close), button(t.next, "apxs-btn", offWindowTwo)];
    });
  }

  function offWindowTwo() {
    var t = words();
    var cancel = button(t.cancel, "apxs-btn", close);
    openWindow("", [t.again.replace("{name}", state.name)], function (error) {
      var yes = button(t.yes, "apxs-btn apxs-danger", function () { save(true, yes, error); });
      // Off for one second, so a double tap cannot reach it.
      yes.disabled = true;
      window.setTimeout(function () { yes.disabled = false; }, 1000);
      return [yes, cancel];
    });
    cancel.focus();
  }

  function onWindow() {
    var t = words();
    openWindow(state.name, [t.sure.replace("{name}", state.name)], function (error) {
      var yes = button(t.yesOn, "apxs-btn", function () { save(false, yes, error); });
      return [yes, button(t.cancel, "apxs-btn", close)];
    });
  }

  function draw() {
    if (!cfg || !state) { return; }
    var t = words();
    var body = cfg.body;
    body.textContent = "";
    body.appendChild(el("p", "apxs-p", state.off ? t.offSince.replace("{date}", usDate(state.off_date)) : t.on));
    body.appendChild(button(state.off ? t.turnOn : t.turnOff, "apxs-btn" + (state.off ? "" : " apxs-danger"), state.off ? onWindow : offWindowOne));
  }

  window.apexAccessSwitchMount = function (o) {
    cfg = o;
    state = null;
    if (!document.getElementById("apxsStyle")) {
      var s = el("style", "", CSS);
      s.id = "apxsStyle";
      (document.head || document.body).appendChild(s);
    }
    if (window.addEventListener) { window.addEventListener("popstate", onBack); }
    return cfg.api(cfg.path).then(function (res) {
      if (!res.ok) { cfg.card.hidden = true; return; }
      return res.json().then(function (data) { state = data; cfg.card.hidden = false; draw(); });
    }).catch(function () { cfg.card.hidden = true; });
  };
  window.apexAccessSwitchRedraw = function () { removeWindow(); draw(); };
})();
