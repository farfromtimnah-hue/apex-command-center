// Apex phone add-on, phase 1: the Calls screen, the call sheet and the Phone settings (phone.html).
// The client portal frames this page (portal.html loadPhoneFrame, the same way it frames the social screens): ?portal=1&view=calls|settings&lang=en|pt.
// Copies the Today view of the pipeline (lead-views.js): a title, chips and white boxes of rows. No tabs, pills or tab bar of its own.
//
// Every word from the Worker (names, towns, summaries, what the caller said) is set with textContent, never as markup.
// Every call is written so that a failure shows which call failed, what came back and that nothing was shown (phoneErrorDetail).
// No confirm(), alert() or prompt(): confirmations are in the page. The pure rules (times, groups, lines) are in phone-logic.js.
(function () {
  "use strict";
  var search = String(window.location.search || "");
  var view = /[?&]view=settings(?:&|$)/.test(search) ? "settings" : "calls";
  var lang = /[?&]lang=en(?:&|$)/.test(search) ? "en" : "pt";
  var token = null;
  try { token = window.localStorage.getItem("apex_client_token"); } catch (e) { token = null; }
  var LIMIT = 50;
  var st = { chip: "all", q: "", calls: [], cursor: null, tz: null, settings: null, sheetId: null, timer: null };

  function T(key) { return phoneT(key, lang); }
  function byId(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) { n.className = cls; }
    if (text !== undefined && text !== null) { n.textContent = String(text); }
    return n;
  }
  function btn(label, cls, fn) { var b = el("button", cls, label); b.setAttribute("type", "button"); b.addEventListener("click", fn); return b; }
  function clear(n) { n.textContent = ""; return n; }
  function setLang(l) {
    lang = l === "en" ? "en" : "pt";
    document.body.classList.remove(lang === "en" ? "lang-pt" : "lang-en");
    document.body.classList.add(lang === "en" ? "lang-en" : "lang-pt");
    document.documentElement.setAttribute("lang", lang);
    drawAll();
  }

  // ---- talking to the Worker. Never throws: a failure comes back as { ok: false, status, body, why } -------------------
  function api(method, path, body) {
    if (!token) { return Promise.resolve({ ok: false, status: 0, body: {}, why: "no sign-in token on this device", method: method, path: path }); }
    var o = { method: method, headers: { "Authorization": "Bearer " + token } };
    if (body !== undefined) { o.headers["Content-Type"] = "application/json"; o.body = JSON.stringify(body); }
    return fetch(apexWorkerBase() + path, o).then(function (r) {
      return r.json().then(function (b) { return { ok: r.ok, status: r.status, body: b || {}, method: method, path: path }; },
        function () { return { ok: r.ok, status: r.status, body: {}, method: method, path: path, why: "the answer was not readable" }; });
    }, function (e) { return { ok: false, status: 0, body: {}, method: method, path: path, why: String((e && e.message) || "network") }; });
  }
  function routeOf(r) { return r.method + " " + r.path.split("?")[0]; }
  function detailOf(r) {
    var msg = (r.body && r.body.error) || r.why || "";
    if (msg) { console.log("phone screen: " + routeOf(r) + " failed: " + (r.status || "no answer") + " " + String(msg).slice(0, 200)); }
    return phoneErrorDetail(routeOf(r), r.status, msg);
  }

  // ---- telling the portal how tall this page is (the same message the social screens send) ------------------------------
  function postHeight() {
    if (window.parent === window) { return; }
    var open = !byId("phSheet").hidden;
    var h = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    try { window.parent.postMessage({ type: "apex-social-height", height: h, sheet: open }, window.location.origin); }
    catch (e) { console.log("phone screen: the height could not be sent to the portal: " + String((e && e.message) || e)); }
  }

  // ---- shared pieces ----------------------------------------------------------------------------------------------------
  function errorCard(title, detail, retry) {
    var c = el("div", "content-card ph-error");
    c.setAttribute("role", "alert");
    c.appendChild(el("p", "lv-empty-title", title));
    c.appendChild(el("p", "ph-detail-line", detail));
    if (retry) { c.appendChild(btn(T("tryAgain"), "lv-btn lv-btn-two", retry)); }
    return c;
  }
  function showOnly(id) {
    ["phLoading", "phAddonOff", "phCalls", "phSettings"].forEach(function (x) { byId(x).hidden = (x !== id); });
    postHeight();
  }

  // ---- boot: is the add-on on? ------------------------------------------------------------------------------------------
  function boot() {
    setLang(lang);
    byId("phTitle").textContent = view === "settings" ? T("settingsTitle") : T("title");
    if (!token) {
      var host = byId("phCalls"); clear(host);
      host.appendChild(errorCard(T("loadError"), phoneErrorDetail("GET /api/phone/settings", 0, T("noSignIn") + " (0 calls)"), null));
      showOnly("phCalls");
      return;
    }
    api("GET", "/api/phone/settings").then(function (r) {
      if (!r.ok) {
        var h = byId("phCalls"); clear(h);
        h.appendChild(errorCard(view === "settings" ? T("settingsTitle") : T("loadError"), detailOf(r), boot));
        showOnly("phCalls");
        return;
      }
      if (r.body.addon_on !== 1) { showOnly("phAddonOff"); return; }
      st.settings = r.body;
      if (view === "settings") { renderSettings(); showOnly("phSettings"); }
      else { buildCalls(); loadCalls(true); showOnly("phCalls"); }
    });
  }

  // ---- the Calls screen -------------------------------------------------------------------------------------------------
  function buildCalls() {
    var chips = clear(byId("phChips"));
    PHONE_CHIPS.forEach(function (c) {
      var b = btn(T(c.word), "lv-tab" + (st.chip === c.key ? " lv-tab-on" : ""), function () { st.chip = c.key; buildCalls(); loadCalls(true); });
      b.setAttribute("aria-pressed", st.chip === c.key ? "true" : "false");
      chips.appendChild(b);
    });
    var s = byId("phSearch");
    s.setAttribute("placeholder", T("search"));
    s.setAttribute("aria-label", T("search"));
    if (!s.getAttribute("data-wired")) {
      s.setAttribute("data-wired", "1");
      s.addEventListener("input", function () {
        st.q = s.value.trim();
        if (st.timer) { window.clearTimeout(st.timer); }
        st.timer = window.setTimeout(function () { loadCalls(true); }, 350);
      });
    }
  }

  function callsQuery(cursor) {
    var q = Object.assign({}, phoneChipQuery(st.chip), { limit: LIMIT });
    if (st.q) { q.q = st.q; }
    if (cursor) { q.cursor = cursor; }
    return "/api/phone/calls" + phoneQueryString(q);
  }

  function loadCalls(reset) {
    var list = byId("phList");
    if (reset) { clear(list); list.appendChild(el("div", "content-card lv-empty", T("loading"))); byId("phMoreBox").hidden = true; }
    api("GET", callsQuery(reset ? null : st.cursor)).then(function (r) {
      if (!r.ok) {
        clear(list);
        list.appendChild(errorCard(T("loadError"), detailOf(r), function () { loadCalls(true); }));
        byId("phMoreBox").hidden = true;
        postHeight();
        return;
      }
      st.tz = r.body.tz || st.tz;
      st.calls = reset ? (r.body.calls || []) : st.calls.concat(r.body.calls || []);
      st.cursor = r.body.next_cursor || null;
      drawCalls();
    });
  }

  function groupHead(word, n) {
    var h = el("h3", "lv-group-head");
    h.appendChild(el("span", "", T(word)));
    h.appendChild(el("span", "lv-count", n));
    return h;
  }

  function callRow(c) {
    var li = el("li", "lv-row");
    var main = el("button", "lv-row-main");
    main.setAttribute("type", "button");
    main.appendChild(el("span", "lv-row-name", phoneCallerLine(c, lang)));
    var badges = phoneBadges(c, lang);
    if (c.summary) { main.appendChild(el("span", "lv-row-why", phoneUnescape(c.summary))); }
    if (badges.length) {
      var bx = el("span", "ph-badges");
      badges.forEach(function (b) { bx.appendChild(el("span", "ph-badge", b)); });
      main.appendChild(bx);
    }
    main.addEventListener("click", function () { openSheet(c.id); });
    li.appendChild(main);
    var t = phoneRowTimes(c, st.tz);
    var times = el("span", "ph-rowtimes");
    times.appendChild(el("span", "", t.time));
    if (t.length) { times.appendChild(el("span", "", t.length)); }
    li.appendChild(times);
    return li;
  }

  function drawCalls() {
    var list = clear(byId("phList"));
    if (!st.calls.length) {
      var filtered = st.chip !== "all" || !!st.q;
      list.appendChild(el("div", "content-card lv-empty", filtered ? T("emptyFiltered") : T("emptyCalls")));
      byId("phMoreBox").hidden = true;
      postHeight();
      return;
    }
    var g = phoneSplitGroups(st.calls);
    [["groupNeeds", g.needs], ["groupHandled", g.handled]].forEach(function (part) {
      if (!part[1].length) { return; }
      var box = el("div", "ph-group");
      box.appendChild(groupHead(part[0], part[1].length));
      var card = el("div", "content-card");
      var ul = el("ul", "lv-list");
      part[1].forEach(function (c) { ul.appendChild(callRow(c)); });
      card.appendChild(ul);
      box.appendChild(card);
      list.appendChild(box);
    });
    var more = byId("phMore");
    more.textContent = T("more");
    if (!more.getAttribute("data-wired")) { more.setAttribute("data-wired", "1"); more.addEventListener("click", function () { loadCalls(false); }); }
    byId("phMoreBox").hidden = !st.cursor;
    postHeight();
  }

  // ---- the call sheet ---------------------------------------------------------------------------------------------------
  function closeSheet() {
    byId("phSheet").hidden = true;
    st.sheetId = null;
    clear(byId("phSheetCard"));
    postHeight();
  }
  function sheetTop(title) {
    var top = el("div", "ph-sheet-top");
    var h = el("h2", "ph-sheet-title", title);
    h.setAttribute("id", "phSheetTitle");
    top.appendChild(h);
    var x = btn("\u00d7", "ph-close", closeSheet);
    x.setAttribute("aria-label", T("close"));
    top.appendChild(x);
    return top;
  }
  function block(title, text) {
    var b = el("div", "ph-block");
    b.appendChild(el("h3", "", title));
    b.appendChild(el("p", "", text));
    return b;
  }

  function openSheet(id) {
    st.sheetId = id;
    var card = clear(byId("phSheetCard"));
    card.appendChild(sheetTop(T("callsFor")));
    card.appendChild(el("p", "lv-quiet", T("loading")));
    byId("phSheet").hidden = false;
    postHeight();
    api("GET", "/api/phone/calls/" + encodeURIComponent(id)).then(function (r) {
      if (st.sheetId !== id) { return; }
      var c2 = clear(byId("phSheetCard"));
      c2.appendChild(sheetTop(T("callsFor")));
      if (!r.ok || !r.body.call) { c2.appendChild(errorCard(T("detailError"), detailOf(r), function () { openSheet(id); })); postHeight(); return; }
      drawSheet(c2, r.body.call);
      postHeight();
    });
  }

  function drawSheet(card, c) {
    var head = card.querySelector("#phSheetTitle");
    var line = phoneCallerLine({ lead_match: c.lead_match, name_snap: c.name_snap, stage_snap: c.stage_snap, town_snap: c.town_snap, caller_last4: (c.from_e164 || "").slice(-4) }, lang);
    head.textContent = line;
    var when = [phoneDateLocal(c.started_at, st.tz), phoneTimeLocal(c.started_at, st.tz), phoneDuration(c.duration_sec)].filter(function (x) { return !!x; }).join(" \u00b7 ");
    card.appendChild(el("p", "lv-quiet ph-detail-line", when));
    var badges = phoneBadges(c, lang);
    if (badges.length) { var bx = el("div", "ph-badges"); badges.forEach(function (b) { bx.appendChild(el("span", "ph-badge", b)); }); card.appendChild(bx); }

    card.appendChild(block(T("nameAddr"), [c.name_snap, c.town_snap].filter(function (x) { return !!x; }).join(" \u00b7 ") || T("unknownWhat")));
    var summary = c.summary ? phoneUnescape(c.summary) : (c.answered_by === "ai" ? T("summaryPending") : T("noSummary"));
    card.appendChild(block(T("summary"), summary));
    card.appendChild(block(T("whatWant"), c.their_words ? phoneUnescape(c.their_words) : T("unknownWhat")));
    if (c.callback_promised_for) { card.appendChild(block(T("promised"), c.callback_promised_for)); }
    if (c.transcript) { card.appendChild(block(T("transcript"), phoneUnescape(c.transcript))); }

    var acts = el("div", "ph-actions");
    if (c.from_e164) {
      var call = el("a", "lv-btn", T("callBack"));
      call.setAttribute("href", "tel:" + c.from_e164);
      acts.appendChild(call);
      if (c.lead_id && window.parent !== window) {
        acts.appendChild(btn(T("textTemplate"), "lv-btn lv-btn-two", function () {
          window.parent.postMessage({ type: "apex-phone-open-lead", lead_id: c.lead_id }, window.location.origin);
          closeSheet();
        }));
      } else {
        var text = el("a", "lv-btn lv-btn-two", T("textTemplate"));
        text.setAttribute("href", "sms:" + c.from_e164);
        acts.appendChild(text);
      }
    }
    var play = btn(T("playCall") + " \u00b7 " + T("notAvailable"), "lv-btn lv-btn-two lv-off", function () {});
    play.setAttribute("disabled", "disabled");
    acts.appendChild(play);
    card.appendChild(acts);
    card.appendChild(el("p", "ph-note", T("underButtons")));
    if (c.sound_removed_on) { card.appendChild(el("p", "ph-note", phoneSoundRemoved(c.sound_removed_on, lang))); }

    card.appendChild(btn(T("saidTitle"), "lv-btn", function () { openSaid(card, c); }));
    if (c.can_flag) {
      var quiet = el("div", "ph-quiet");
      quiet.appendChild(btn(T("markSpam"), "lv-link", function () { flag(c.id, "spam"); }));
      quiet.appendChild(btn(T("notCustomer"), "lv-link", function () { flag(c.id, "not-customer"); }));
      card.appendChild(quiet);
    }
    card.appendChild(el("p", "ph-msg", ""));
  }

  function sheetMsg(text, bad) {
    var m = byId("phSheetCard").querySelector(".ph-msg");
    if (!m) { return; }
    m.textContent = text;
    m.className = "ph-msg" + (bad ? " ph-bad" : "");
    postHeight();
  }

  // "What did they say?": their words first. The first line is kept as the outcome, all of it as their words.
  function openSaid(card, c) {
    clear(card);
    card.appendChild(sheetTop(T("saidTitle")));
    card.appendChild(el("p", "lv-quiet", T("saidHint")));
    var ta = el("textarea", "ph-said");
    ta.setAttribute("maxlength", "2000");
    ta.setAttribute("aria-label", T("saidTitle"));
    if (c.their_words) { ta.value = phoneUnescape(c.their_words); }
    card.appendChild(ta);
    var acts = el("div", "ph-actions");
    acts.appendChild(btn(T("saidSave"), "lv-btn", function () {
      var words = ta.value.trim();
      if (!words) { sheetMsg(T("saveError") + " (0 characters)", true); return; }
      var first = words.split(/\r?\n/)[0].slice(0, 200);
      api("POST", "/api/phone/calls/" + encodeURIComponent(c.id) + "/outcome", { outcome: first, their_words: words }).then(function (r) {
        if (!r.ok) { sheetMsg(T("saveError") + " " + detailOf(r), true); return; }
        loadCalls(true);
        openSheet(c.id);
      });
    }));
    acts.appendChild(btn(T("saidCancel"), "lv-btn lv-btn-two", function () { openSheet(c.id); }));
    card.appendChild(acts);
    card.appendChild(el("p", "ph-msg", ""));
    postHeight();
  }

  function flag(id, which) {
    api("POST", "/api/phone/calls/" + encodeURIComponent(id) + "/" + which, {}).then(function (r) {
      if (!r.ok) { sheetMsg(T("saveError") + " " + detailOf(r), true); return; }
      closeSheet();
      loadCalls(true);
    });
  }

  // ---- Phone settings ---------------------------------------------------------------------------------------------------
  function put(body, okMsg) {
    return api("PUT", "/api/phone/settings", body).then(function (r) {
      var m = byId("phSettings").querySelector(".ph-msg");
      if (!r.ok) {
        if (m) { m.textContent = T("saveError") + " " + detailOf(r); m.className = "ph-msg ph-bad"; }
        postHeight();
        return false;
      }
      if (m) { m.textContent = okMsg || T("saved"); m.className = "ph-msg"; }
      return true;
    });
  }
  function reloadSettings() {
    return api("GET", "/api/phone/settings").then(function (r) {
      if (r.ok && r.body.addon_on === 1) { st.settings = r.body; renderSettings(); }
      else if (!r.ok) { var m = byId("phSettings").querySelector(".ph-msg"); if (m) { m.textContent = T("saveError") + " " + detailOf(r); m.className = "ph-msg ph-bad"; } }
      postHeight();
    });
  }
  function row(nameKey, sub) {
    var r = el("div", "ph-srow");
    var main = el("div", "ph-srow-main");
    main.appendChild(el("span", "ph-srow-name", T(nameKey)));
    if (sub) { main.appendChild(el("span", "ph-srow-sub", sub)); }
    r.appendChild(main);
    var val = el("div", "ph-srow-val");
    r.appendChild(val);
    return { row: r, val: val, main: main };
  }
  function seg(options, current, onPick) {
    var s = el("div", "ph-seg");
    options.forEach(function (o) {
      var b = btn(o.label, o.value === current ? "ph-on" : "", function () { onPick(o.value); });
      b.setAttribute("aria-pressed", o.value === current ? "true" : "false");
      s.appendChild(b);
    });
    return s;
  }
  function pick(options, current, onChange, label) {
    var sel = el("select", "ph-field");
    sel.setAttribute("aria-label", label);
    options.forEach(function (o) {
      var op = el("option", "", o.label);
      op.value = String(o.value);
      if (String(o.value) === String(current)) { op.selected = true; }
      sel.appendChild(op);
    });
    sel.addEventListener("change", function () { onChange(sel.value); });
    return sel;
  }
  function onOff(current, key) {
    return seg([{ value: 1, label: T("on") }, { value: 0, label: T("off") }], current ? 1 : 0, function (v) {
      var body = {}; body[key] = v;
      put(body).then(function (ok) { if (ok) { st.settings[key] = v; renderSettings(); } });
    });
  }

  function renderSettings() {
    var s = st.settings, root = clear(byId("phSettings"));
    var card = el("div", "content-card");
    var r;

    r = row("answering"); r.val.appendChild(onOff(s.answering_on, "answering_on")); card.appendChild(r.row);

    r = row("workHours", phoneWorkHoursText(s.work_hours, lang) || T("unknownWhat"));
    r.val.appendChild(btn(T("workHours"), "lv-link", function () { renderHoursEditor(); }));
    card.appendChild(r.row);

    r = row("ringAfter"); r.val.appendChild(onOff(s.ring_outside_hours, "ring_outside_hours")); card.appendChild(r.row);

    r = row("keepSound", phoneKeepText(s.audio_keep_days, lang));
    r.val.appendChild(pick([30, 90, 180, 0].map(function (d) { return { value: d, label: phoneKeepText(d, lang) }; }), s.audio_keep_days, function (v) {
      put({ audio_keep_days: Number(v) }).then(reloadSettings);
    }, T("keepSound")));
    card.appendChild(r.row);

    if (s.number_role === "test") {
      r = row("testNumbers");
      var tags = el("div", "ph-tags");
      (s.allowlist || []).forEach(function (n) {
        var tag = el("span", "ph-tag", n);
        var rm = btn("\u00d7", "", function () {
          put({ allowlist: (s.allowlist || []).filter(function (x) { return x !== n; }) }).then(reloadSettings);
        });
        rm.setAttribute("aria-label", T("remove") + " " + n);
        tag.appendChild(rm);
        tags.appendChild(tag);
      });
      r.val.appendChild(tags);
      var inp = el("input", "ph-field");
      inp.setAttribute("type", "tel"); inp.setAttribute("inputmode", "tel"); inp.setAttribute("autocomplete", "off");
      inp.setAttribute("placeholder", T("addPlaceholder")); inp.setAttribute("aria-label", T("addPlaceholder"));
      r.val.appendChild(inp);
      r.val.appendChild(btn(T("add"), "lv-btn lv-btn-two", function () {
        var v = inp.value.trim();
        if (!v) { return; }
        put({ allowlist: (s.allowlist || []).concat([v]) }).then(function (ok) { if (ok) { reloadSettings(); } });
      }));
      card.appendChild(r.row);
    }

    r = row("minutes", phoneWarnText(s.minutes_used, s.monthly_minutes_cap, lang));
    r.val.appendChild(el("span", "", phoneMinutesText(s.minutes_used, s.monthly_minutes_cap)));
    var bar = el("div", "ph-bar");
    bar.appendChild(el("span", "ph-w" + (Math.round(phonePercent(s.minutes_used, s.monthly_minutes_cap) / 5) * 5)));
    r.main.appendChild(bar);
    card.appendChild(r.row);

    r = row("spend");
    var dollars = el("input", "ph-field");
    dollars.setAttribute("type", "number"); dollars.setAttribute("inputmode", "numeric"); dollars.setAttribute("min", "0"); dollars.setAttribute("max", "1000"); dollars.setAttribute("step", "1");
    dollars.setAttribute("aria-label", T("spend"));
    dollars.value = String(Math.round((s.overage_limit_cents || 0) / 100));
    r.val.appendChild(el("span", "", phoneMoneyCents(s.overage_limit_cents)));
    r.val.appendChild(dollars);
    r.val.appendChild(btn(T("save"), "lv-btn lv-btn-two", function () {
      var n = Number(dollars.value);
      put({ overage_limit_cents: Math.round(n * 100) }).then(reloadSettings);
    }));
    card.appendChild(r.row);
    root.appendChild(card);

    // Settings the approved mockup does not show (listed in the report): rings, languages, transcripts, hand, dock badge.
    var more = el("div", "content-card");
    var ringOpts = [0, 1, 2, 3, 4, 5].map(function (n) { return { value: n, label: String(n) }; });
    r = row("ringsIn"); r.val.appendChild(pick(ringOpts, s.rings_in_hours, function (v) { put({ rings_in_hours: Number(v) }).then(reloadSettings); }, T("ringsIn"))); more.appendChild(r.row);
    r = row("ringsAfter"); r.val.appendChild(pick(ringOpts, s.rings_after_hours, function (v) { put({ rings_after_hours: Number(v) }).then(reloadSettings); }, T("ringsAfter"))); more.appendChild(r.row);
    r = row("languages");
    [["en", "English"], ["pt", "Português"], ["es", "Español"]].forEach(function (l) {
      var on = (s.languages || []).indexOf(l[0]) !== -1;
      var b = btn(l[1], on ? "lv-tab lv-tab-on" : "lv-tab", function () {
        var cur = (s.languages || []).slice();
        var next = on ? cur.filter(function (x) { return x !== l[0]; }) : cur.concat([l[0]]);
        put({ languages: next }).then(reloadSettings);
      });
      b.setAttribute("aria-pressed", on ? "true" : "false");
      r.val.appendChild(b);
    });
    more.appendChild(r.row);
    r = row("keepTranscripts", phoneKeepText(s.transcript_keep_days, lang));
    r.val.appendChild(pick([30, 90, 180, 365].map(function (d) { return { value: d, label: phoneKeepText(d, lang) }; }), s.transcript_keep_days, function (v) {
      put({ transcript_keep_days: Number(v) }).then(reloadSettings);
    }, T("keepTranscripts")));
    more.appendChild(r.row);
    r = row("hand");
    r.val.appendChild(seg([{ value: "left", label: T("left") }, { value: "right", label: T("right") }], s.hand, function (v) { put({ hand: v }).then(reloadSettings); }));
    more.appendChild(r.row);
    r = row("badge");
    r.val.appendChild(seg([{ value: 0, label: T("badgeDot") }, { value: 1, label: T("badgeNumber") }], s.show_number_badge ? 1 : 0, function (v) { put({ show_number_badge: v }).then(reloadSettings); }));
    more.appendChild(r.row);
    root.appendChild(more);
    root.appendChild(el("p", "ph-msg", ""));
    postHeight();
  }

  // The work hours editor: days and two 12 hour times (hour, minutes, AM or PM). Saved as HH:MM.
  function renderHoursEditor() {
    var s = st.settings, wh = s.work_hours || { days: [1, 2, 3, 4, 5], start: "08:00", end: "17:00" };
    var root = clear(byId("phSettings"));
    var card = el("div", "content-card");
    var days = wh.days.slice();
    var r = row("workHours");
    var dayBox = el("div", "ph-tags");
    PHONE_WEEKDAYS[lang].forEach(function (name, i) {
      var on = days.indexOf(i) !== -1;
      var b = btn(name, on ? "lv-tab lv-tab-on" : "lv-tab", function () {
        var k = days.indexOf(i);
        if (k === -1) { days.push(i); } else { days.splice(k, 1); }
        b.className = days.indexOf(i) !== -1 ? "lv-tab lv-tab-on" : "lv-tab";
        b.setAttribute("aria-pressed", days.indexOf(i) !== -1 ? "true" : "false");
      });
      b.setAttribute("aria-pressed", on ? "true" : "false");
      dayBox.appendChild(b);
    });
    r.val.appendChild(dayBox);
    card.appendChild(r.row);
    function timePickers(label, hhmm) {
      var p = /^(\d\d):(\d\d)$/.exec(hhmm), hour24 = Number(p[1]), mm = Number(p[2]);
      var h12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
      var rr = row("workHours", label);
      var hs = pick([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(function (n) { return { value: n, label: String(n) }; }), h12, function () {}, label);
      var ms = pick([0, 15, 30, 45].map(function (n) { return { value: n, label: phonePad2(n) }; }), mm, function () {}, label);
      var ap = pick([{ value: "AM", label: "AM" }, { value: "PM", label: "PM" }], hour24 >= 12 ? "PM" : "AM", function () {}, label);
      rr.val.appendChild(hs); rr.val.appendChild(el("span", "", ":")); rr.val.appendChild(ms); rr.val.appendChild(ap);
      card.appendChild(rr.row);
      return function () { return phone12ToHhmm(hs.value, ms.value, ap.value); };
    }
    var getStart = timePickers(lang === "pt" ? "Início" : "Start", wh.start);
    var getEnd = timePickers(lang === "pt" ? "Fim" : "End", wh.end);
    root.appendChild(card);
    var acts = el("div", "ph-actions");
    acts.appendChild(btn(T("save"), "lv-btn", function () {
      put({ work_hours: { days: days.slice().sort(), start: getStart(), end: getEnd() } }).then(function (ok) { if (ok) { reloadSettings(); } });
    }));
    acts.appendChild(btn(T("saidCancel"), "lv-btn lv-btn-two", function () { renderSettings(); }));
    root.appendChild(acts);
    root.appendChild(el("p", "ph-msg", ""));
    postHeight();
  }

  function drawAll() {
    byId("phTitle").textContent = view === "settings" ? T("settingsTitle") : T("title");
    if (st.settings && view === "settings" && !byId("phSettings").hidden) { renderSettings(); }
    if (view === "calls" && !byId("phCalls").hidden) { buildCalls(); if (st.calls.length) { drawCalls(); } }
    if (st.sheetId && !byId("phSheet").hidden) { openSheet(st.sheetId); }
  }

  window.addEventListener("message", function (ev) {
    if (ev.origin !== window.location.origin || !ev.data || ev.data.type !== "apex-social-lang") { return; }
    if (ev.data.lang === "en" || ev.data.lang === "pt") { setLang(ev.data.lang); }
  });
  document.addEventListener("keydown", function (ev) { if ((ev.key === "Escape" || ev.key === "Esc") && !byId("phSheet").hidden) { closeSheet(); } });
  boot();
})();
