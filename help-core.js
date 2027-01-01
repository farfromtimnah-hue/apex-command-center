// Learn (Aprenda): the pure, DOM-free rules of the self-serve help system.
// One file, two homes: the browser loads it with a script tag (window.HelpCore)
// and the Node tests require() it. Nothing here touches the page, the network
// or storage, so every rule can be tested on its own.
//
// What lives here: the text normalizer, the button-to-guide resolver, the deep
// link parser, the long press timing rule, the guide file validator, the video
// rule (videoFor), the model reply validator, and the flag guard.
(function (root, factory) {
  if (typeof module === "object" && module.exports) { module.exports = factory(); }
  else { root.HelpCore = factory(); }
}(typeof self !== "undefined" ? self : this, function () {

  var LONG_PRESS_MS = 550;
  var MOVE_PX = 10;
  var ID_RE = /^[A-Za-z0-9_-]{1,60}$/;
  var DASH_RE = /[–—]/;

  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
  function isId(v) { return typeof v === "string" && ID_RE.test(v); }

  // Lowercase, no accents, one space between words, no edge spaces. Used on
  // both sides of every label comparison so "Orçamento" matches "orcamento".
  function normalize(s) {
    if (s === null || s === undefined) { return ""; }
    var out = String(s).toLowerCase();
    if (out.normalize) { out = out.normalize("NFD"); }
    return out.replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").replace(/^ | $/g, "");
  }

  // ---- resolver ---------------------------------------------------------
  var labelCacheData = null;
  var labelCacheMap = null;

  function labelMap(data) {
    if (labelCacheData === data && labelCacheMap) { return labelCacheMap; }
    var map = {};
    var guides = (data && Array.isArray(data.guides)) ? data.guides : [];
    for (var g = 0; g < guides.length; g++) {
      var buttons = Array.isArray(guides[g].buttons) ? guides[g].buttons : [];
      for (var b = 0; b < buttons.length; b++) {
        var langs = ["pt", "en"];
        for (var l = 0; l < langs.length; l++) {
          var list = buttons[b].labels && buttons[b].labels[langs[l]];
          if (!Array.isArray(list)) { continue; }
          for (var i = 0; i < list.length; i++) {
            var key = normalize(list[i]);
            // The first match wins, so a later duplicate never overrides it.
            if (key && !has(map, key)) { map[key] = { guide: guides[g].id, section: buttons[b].section || null, step: (typeof buttons[b].step === "number") ? buttons[b].step : null }; }
          }
        }
      }
    }
    labelCacheData = data;
    labelCacheMap = map;
    return map;
  }

  function findGuide(data, id) {
    var guides = (data && Array.isArray(data.guides)) ? data.guides : [];
    for (var i = 0; i < guides.length; i++) { if (guides[i].id === id) { return guides[i]; } }
    return null;
  }

  function hasSection(guide, id) {
    var secs = Array.isArray(guide.sections) ? guide.sections : [];
    for (var i = 0; i < secs.length; i++) { if (secs[i].id === id) { return true; } }
    return false;
  }

  // info: { dataHelp: "guide#section#step" or null, texts: [visible text, aria-label] }
  // Returns { guide, section, step } (section and step may be null) or null.
  function resolveTarget(info, data) {
    if (!info || !data || !Array.isArray(data.guides) || !data.guides.length) { return null; }
    if (typeof info.dataHelp === "string" && info.dataHelp) {
      var parts = info.dataHelp.split("#");
      var g = parts[0], s = parts.length > 1 ? parts[1] : "", n = parts.length > 2 ? parts[2] : "";
      var step = null;
      var valid = parts.length <= 3 && isId(g) && (s === "" || isId(s)) && (n === "" || /^[1-9][0-9]{0,2}$/.test(n));
      if (valid) {
        var guide = findGuide(data, g);
        if (guide && (s === "" || hasSection(guide, s))) {
          if (n !== "") { step = parseInt(n, 10); }
          return { guide: g, section: s === "" ? null : s, step: step };
        }
      }
    }
    var texts = Array.isArray(info.texts) ? info.texts : [];
    var map = labelMap(data);
    for (var t = 0; t < texts.length; t++) {
      var key = normalize(texts[t]);
      if (key && has(map, key)) { return { guide: map[key].guide, section: map[key].section, step: map[key].step }; }
    }
    // Last resort: the nearest window or sheet says which guide explains it
    // (data-help-default). A button with its own label or its own data-help never gets here.
    if (typeof info.fallbackHelp === "string" && info.fallbackHelp) {
      return resolveTarget({ dataHelp: info.fallbackHelp, texts: [] }, data);
    }
    return null;
  }

  // ---- deep links -------------------------------------------------------
  // help.html?guide=ID&section=SECTION&step=N&lang=pt|en&audience=admin|client.
  // Anything that is not a plain id (or one of the listed values) comes back as
  // null, never as a repaired value.
  function parseDeepLink(search) {
    var out = { guide: null, section: null, step: null, lang: null, audience: null };
    if (typeof search !== "string" || !search) { return out; }
    var p;
    try { p = new URLSearchParams(search); } catch (e) { return out; }
    var g = p.get("guide"), s = p.get("section"), n = p.get("step"), l = p.get("lang"), a = p.get("audience");
    if (isId(g)) { out.guide = g; }
    if (isId(s)) { out.section = s; }
    if (typeof n === "string" && /^[1-9][0-9]{0,2}$/.test(n)) { out.step = parseInt(n, 10); }
    if (l === "pt" || l === "en") { out.lang = l; }
    if (a === "admin" || a === "client") { out.audience = a; }
    return out;
  }

  // ---- long press -------------------------------------------------------
  // events[0] is the pointer down {type:"down", x, y, t}. Later events are
  // "move", "up", "cancel" or "scroll", in time order. endT is "now".
  // A move of MORE than MOVE_PX from the start cancels; exactly MOVE_PX does not.
  function longPressOutcome(events, endT) {
    var down = events && events[0];
    if (!down || down.type !== "down") { return { fired: false, at: null }; }
    for (var i = 1; i < events.length; i++) {
      var ev = events[i];
      if (ev.t - down.t >= LONG_PRESS_MS) { return { fired: true, at: down.t + LONG_PRESS_MS }; }
      if (ev.type === "move") {
        if (movedTooFar(down.x, down.y, ev.x, ev.y)) { return { fired: false, at: null }; }
      } else if (ev.type === "up" || ev.type === "cancel" || ev.type === "scroll") {
        return { fired: false, at: null };
      }
    }
    if (endT - down.t >= LONG_PRESS_MS) { return { fired: true, at: down.t + LONG_PRESS_MS }; }
    return { fired: false, at: null };
  }

  function movedTooFar(x0, y0, x1, y1) {
    var dx = x1 - x0, dy = y1 - y0;
    return Math.sqrt(dx * dx + dy * dy) > MOVE_PX;
  }

  // ---- video ------------------------------------------------------------
  function isHttps(v) { return typeof v === "string" && /^https:\/\//.test(v); }

  // One language of a guide's video: null (no video), a plain https string
  // (the old shape, same as {src}), or {src, poster?} with https addresses.
  function validVideoValue(v) {
    if (v === null) { return true; }
    if (typeof v === "string") { return isHttps(v); }
    if (!isObj(v) || !isHttps(v.src)) { return false; }
    return v.poster === undefined || isHttps(v.poster);
  }

  // What the play card needs for this guide in this language: { src, poster }
  // (poster is null when there is none), or null when there is no video.
  // The same rules as the validator, so a bad address never reaches the page.
  function videoFor(guide, lang) {
    if (lang !== "pt" && lang !== "en") { return null; }
    if (!isObj(guide) || !isObj(guide.video) || !has(guide.video, lang)) { return null; }
    var v = guide.video[lang];
    if (!validVideoValue(v) || v === null) { return null; }
    if (typeof v === "string") { return { src: v, poster: null }; }
    return { src: v.src, poster: v.poster === undefined ? null : v.poster };
  }

  // ---- guide file validator --------------------------------------------
  function bi(v) { return isObj(v) && typeof v.pt === "string" && v.pt.replace(/\s/g, "") !== "" && typeof v.en === "string" && v.en.replace(/\s/g, "") !== ""; }

  function validateGuides(data) {
    var errs = [];
    if (!isObj(data)) { return ["file is not an object"]; }
    if (data.version !== 1) { errs.push("version must be 1"); }
    if (!Array.isArray(data.guides)) { errs.push("guides must be an array"); return errs; }
    if (!isObj(data.pages)) { errs.push("pages must be an object"); }
    var seen = {};

    function checkText(v, where) {
      if (!bi(v)) { errs.push(where + ": needs non-empty pt and en"); return; }
      if (DASH_RE.test(v.pt) || DASH_RE.test(v.en)) { errs.push(where + ": no long dash or en dash in visible text"); }
    }

    // groups: name -> list of role tokens (or "*" for everyone, signed out too).
    // lead is never in a group: a guide shows to a lead only when it names lead.
    var groupsOk = true;
    if (!has(data, "groups")) { groupsOk = false; }
    else if (!isObj(data.groups)) { errs.push("groups must be an object"); groupsOk = false; }
    else {
      Object.keys(data.groups).forEach(function (name) {
        var members = data.groups[name];
        if (!isId(name) || has(ROLE_SET, name)) { errs.push("group " + name + ": name must be a plain id and not a role token"); }
        if (!Array.isArray(members) || !members.length) { errs.push("group " + name + ": needs a non-empty list"); return; }
        members.forEach(function (m) {
          if (m === "lead") { errs.push("group " + name + ": lead is never inside a group, name it in the guide"); }
          else if (m !== "*" && !has(ROLE_SET, m)) { errs.push("group " + name + ": unknown role token " + m); }
        });
      });
    }
    function checkWho(who, groups, where) {
      if (!Array.isArray(who) || !who.length) { errs.push(where + ": who must be a non-empty list"); return; }
      who.forEach(function (t) {
        if (typeof t !== "string" || !t) { errs.push(where + ": who entries must be text"); return; }
        if (has(ROLE_SET, t)) { return; }
        if (groupsOk && isObj(groups) && has(groups, t)) { return; }
        errs.push(where + ": who has unknown group or token " + t);
      });
    }

    data.guides.forEach(function (g, gi) {
      var w = "guide[" + gi + "]";
      if (!isObj(g)) { errs.push(w + ": not an object"); return; }
      if (!isId(g.id)) { errs.push(w + ": id must be a plain id"); }
      else if (has(seen, g.id)) { errs.push(w + ": duplicate guide id " + g.id); }
      else { seen[g.id] = true; }
      w = "guide " + g.id;
      checkText(g.title, w + " title");
      checkText(g.summary, w + " summary");
      if (has(g, "audience") && g.audience !== "admin" && g.audience !== "client") { errs.push(w + ": audience must be \"admin\" or \"client\" (or left out)"); }
      if (has(g, "who")) { checkWho(g.who, data.groups, w); }
      if (has(g, "feature") && g.feature !== "social") { errs.push(w + ": feature must be \"social\" (or left out)"); }
      if (has(g, "feature") && guideAudience(g) !== "client") { errs.push(w + ": only a client guide can carry a feature"); }
      if (!isObj(g.keywords) || !Array.isArray(g.keywords.pt) || !Array.isArray(g.keywords.en)) { errs.push(w + ": keywords needs pt and en arrays"); }
      if (g.video !== null && g.video !== undefined) {
        if (!isObj(g.video)) { errs.push(w + ": video must be null or {pt, en}"); }
        else {
          ["pt", "en"].forEach(function (lg) {
            if (has(g.video, lg) && !validVideoValue(g.video[lg])) { errs.push(w + ": video." + lg + " must be null, an https address, or {src, poster?} with https addresses"); }
          });
        }
      }
      var secIds = {};
      var stepNums = {};
      if (!Array.isArray(g.sections)) { errs.push(w + ": sections must be an array"); }
      (Array.isArray(g.sections) ? g.sections : []).forEach(function (s, si) {
        var sw = w + " section[" + si + "]";
        if (!isObj(s)) { errs.push(sw + ": not an object"); return; }
        if (!isId(s.id)) { errs.push(sw + ": id must be a plain id"); }
        else if (has(secIds, s.id)) { errs.push(sw + ": duplicate section id " + s.id); }
        else { secIds[s.id] = true; stepNums[s.id] = {}; }
        checkText(s.title, sw + " title");
        if (!Array.isArray(s.steps)) { errs.push(sw + ": steps must be an array"); return; }
        s.steps.forEach(function (st, ti) {
          var tw = sw + " step[" + ti + "]";
          if (!isObj(st)) { errs.push(tw + ": not an object"); return; }
          if (typeof st.n !== "number" || st.n < 1 || Math.floor(st.n) !== st.n) { errs.push(tw + ": n must be a whole number from 1"); }
          else if (isId(s.id) && stepNums[s.id]) {
            if (has(stepNums[s.id], String(st.n))) { errs.push(tw + ": duplicate step number " + st.n); }
            stepNums[s.id][String(st.n)] = true;
          }
          checkText(st.text, tw + " text");
          if (st.image !== null && st.image !== undefined) {
            if (!isObj(st.image) || typeof st.image.pt !== "string" || typeof st.image.en !== "string" || !st.image.pt || !st.image.en) { errs.push(tw + ": image must be null or {pt, en} paths"); }
          }
        });
      });
      var buttons = Array.isArray(g.buttons) ? g.buttons : [];
      buttons.forEach(function (b, bi2) {
        var bw = w + " button[" + bi2 + "]";
        if (!isObj(b) || !isObj(b.labels) || !Array.isArray(b.labels.pt) || !Array.isArray(b.labels.en) || !b.labels.pt.length || !b.labels.en.length) { errs.push(bw + ": labels needs non-empty pt and en arrays"); return; }
        if (!has(secIds, b.section)) { errs.push(bw + ": section " + b.section + " does not exist"); return; }
        if (!has(stepNums[b.section], String(b.step))) { errs.push(bw + ": step " + b.step + " does not exist in section " + b.section); }
      });
    });

    if (isObj(data.pages)) {
      Object.keys(data.pages).forEach(function (k) {
        var p = data.pages[k], pw = "page " + k;
        if (!isObj(p)) { errs.push(pw + ": not an object"); return; }
        checkText(p.title, pw + " title");
        checkText(p.overview, pw + " overview");
        if (!Array.isArray(p.guides)) { errs.push(pw + ": guides must be an array"); return; }
        p.guides.forEach(function (id) { if (!has(seen, id)) { errs.push(pw + ": lists unknown guide " + id); } });
      });
    }
    return errs;
  }

  // The strict check for the real guide file (the fixtures stay lenient): groups
  // must exist, and every client guide must say who may see it.
  function validateTags(data) {
    var errs = validateGuides(data).filter(function (e) { return /who|group|token/.test(e); });
    if (!isObj(data) || !isObj(data.groups)) { errs.push("groups must be an object"); return errs; }
    (Array.isArray(data.guides) ? data.guides : []).forEach(function (g) {
      if (isObj(g) && guideAudience(g) === "client" && !has(g, "who")) { errs.push("guide " + g.id + ": a client guide needs a who list"); }
      if (isObj(g) && guideAudience(g) === null) { errs.push("guide " + g.id + ": bad audience"); }
    });
    return errs;
  }

  // ---- the two sides ----------------------------------------------------
  // A guide belongs to the admin side (the staff app) or the client side (the
  // client portal). No field means client. A bad value belongs to neither side,
  // so a typo can never put an admin guide in front of a client.
  var STAFF_ROLES = ["alice", "rafa", "developer", "seller"];

  function guideAudience(guide) {
    if (!isObj(guide) || !has(guide, "audience") || guide.audience === undefined) { return isObj(guide) ? "client" : null; }
    return (guide.audience === "admin" || guide.audience === "client") ? guide.audience : null;
  }

  function filterByAudience(guides, audience) {
    var out = [];
    if (!Array.isArray(guides) || (audience !== "admin" && audience !== "client")) { return out; }
    for (var i = 0; i < guides.length; i++) { if (guideAudience(guides[i]) === audience) { out.push(guides[i]); } }
    return out;
  }

  // pageName: the screen file name, with or without .html. The client portal
  // starts on the client side; every other screen starts on the admin side.
  function defaultAudienceForPage(pageName) {
    var n = typeof pageName === "string" ? pageName.replace(/\.html$/, "") : "";
    return n === "portal" ? "client" : "admin";
  }

  // Same four roles the Worker treats as staff (supportStaffAuthed). On a page
  // this only decides whether to SHOW the side button; the server decides who may
  // see the other side.
  function isStaffRole(role) { return typeof role === "string" && STAFF_ROLES.indexOf(role) !== -1; }

  // ---- who may see a guide (the role model) -----------------------------
  // Viewer role tokens. The Worker computes the token from the verified session,
  // never from a request field. apex_seller is reserved: no login makes it yet.
  var ADMIN_TOKENS = ["alice", "rafa", "developer"];
  var CLIENT_TOKENS = ["owner", "partner", "staff_finance", "staff", "seller", "lead"];
  var RESERVED_TOKENS = ["apex_seller"];
  var ROLE_SET = {};
  ADMIN_TOKENS.concat(CLIENT_TOKENS, RESERVED_TOKENS).forEach(function (t) { ROLE_SET[t] = true; });
  // A client guide with no who list is open to these (never to a lead).
  var DEFAULT_WHO = ["owner", "partner", "staff_finance", "staff", "seller"];

  // info: { role, login_role, client_status } exactly as authenticate() and the
  // clients row give them. Returns one token, or null (signed out, or a login
  // this code does not know, which then gets only the public guides).
  function viewerRoleToken(info) {
    if (!isObj(info)) { return null; }
    var role = info.role;
    if (role === "alice" || role === "rafa" || role === "developer") { return role; }
    if (role !== "client") { return null; }
    var lr = info.login_role;
    var tok;
    if (lr === undefined || lr === null || lr === "" || lr === "client") { tok = "owner"; }
    else if (lr === "partner" || lr === "staff_finance" || lr === "staff" || lr === "seller") { tok = lr; }
    else { return null; }
    // A lead is the most limited view: it wins over every client-tier login.
    if (info.client_status === "lead") { return "lead"; }
    return tok;
  }

  function isAdminToken(t) { return ADMIN_TOKENS.indexOf(t) !== -1; }

  // True when this role may see this guide. role null (or anything that is not
  // a string) is a signed out visitor. Fails closed: an unknown role token, an
  // unknown who entry or a bad audience hides the guide.
  // feats: the features of the viewer (a list, or "*" when the check already happened). A guide with a
  // "feature" (today "social") is hidden from every client login that does not have the feature.
  function guideVisibleTo(guide, groups, role, feats) {
    if (!isObj(guide) || !isId(guide.id)) { return false; }
    var anon = (role === null || role === undefined || role === "");
    if (!anon && (typeof role !== "string" || !has(ROLE_SET, role))) { return false; }
    if (!anon && isAdminToken(role)) { return true; }
    if (guideAudience(guide) !== "client") { return false; }
    if (has(guide, "feature")) {
      if (typeof guide.feature !== "string") { return false; }
      if (feats !== "*" && !(Array.isArray(feats) && feats.indexOf(guide.feature) !== -1)) { return false; }
    }
    var who = has(guide, "who") ? guide.who : DEFAULT_WHO;
    if (!Array.isArray(who) || !who.length) { return false; }
    var allowed = false;
    for (var i = 0; i < who.length; i++) {
      var t = who[i];
      if (typeof t !== "string") { return false; }
      if (has(ROLE_SET, t)) { if (!anon && t === role) { allowed = true; } continue; }
      if (!isObj(groups) || !has(groups, t) || !Array.isArray(groups[t])) { return false; }
      var m = groups[t];
      for (var j = 0; j < m.length; j++) {
        if (m[j] === "*") { allowed = true; }
        else if (!anon && m[j] === role && m[j] !== "lead") { allowed = true; }
      }
    }
    return allowed;
  }

  // A copy of the data with only the guides this role may see. The who lists
  // and the groups never leave: a viewer must not learn how guides are tagged.
  // audience (admin or client) narrows a staff viewer to one side; a client-tier
  // viewer is always the client side. pages keeps only screens that still list
  // a visible guide.
  function filterGuides(data, role, audience, feats) {
    var out = { version: data && data.version, guides: [], pages: {} };
    if (!isObj(data) || !Array.isArray(data.guides)) { return out; }
    var staff = (typeof role === "string" && isAdminToken(role));
    var side = staff ? (audience === "client" ? "client" : "admin") : "client";
    var keep = {};
    data.guides.forEach(function (g) {
      if (!guideVisibleTo(g, data.groups, role, feats)) { return; }
      if (guideAudience(g) !== side) { return; }
      var copy = {};
      Object.keys(g).forEach(function (k) { if (k !== "who" && k !== "feature") { copy[k] = g[k]; } });
      out.guides.push(copy);
      keep[g.id] = true;
    });
    if (isObj(data.pages)) {
      Object.keys(data.pages).forEach(function (k) {
        var p = data.pages[k];
        if (!isObj(p) || !Array.isArray(p.guides)) { return; }
        var ids = p.guides.filter(function (id) { return has(keep, id); });
        if (!ids.length) { return; }
        var pc = {};
        Object.keys(p).forEach(function (pk) { pc[pk] = p[pk]; });
        pc.guides = ids;
        out.pages[k] = pc;
      });
    }
    return out;
  }

  function effectiveAudience(isStaff, requested) {
    if (!isStaff) { return "client"; }
    return requested === "client" ? "client" : "admin";
  }

  // ---- model reply validator -------------------------------------------
  // index: { ids: { guideId: { sections: { sectionId: true } } } } (the same
  // shape the Worker builds). The model's text is never trusted: only ids that
  // exist survive, and the reply is plain text, cut and cleaned. index.other
  // ({ ids }) is the other side's list, present only for staff: other_side keeps
  // up to 2 ids from it, and only when no guide on the requested side fits.
  var NOT_FOUND = function (kind) { return { found: false, guide_ids: [], best: null, reply: "", other_side: [], kind: kind || "unclear" }; };

  // The five kinds of answer. Anything else the model says is unclear.
  var KINDS = ["answer", "missing_guide", "new_feature", "coming_soon", "unclear"];
  function normalizeKind(k) { return (typeof k === "string" && KINDS.indexOf(k) !== -1) ? k : "unclear"; }

  function validateReply(text, index, comingSoon) {
    if (typeof text !== "string" || !index || !isObj(index.ids)) { return NOT_FOUND(); }
    var t = text.replace(/^\s+|\s+$/g, "");
    if (t.indexOf("```") === 0) { t = t.replace(/^```[A-Za-z]*\s*/, "").replace(/\s*```$/, ""); }
    var obj;
    try { obj = JSON.parse(t); } catch (e) { return NOT_FOUND(); }
    if (!isObj(obj)) { return NOT_FOUND(); }
    var kind = normalizeKind(obj.kind);
    if (kind === "coming_soon") {
      // Only an id from the list passed in counts. Anything else is unclear.
      var soonOk = false;
      if (typeof obj.coming_soon_id === "string" && Array.isArray(comingSoon)) {
        for (var c = 0; c < comingSoon.length; c++) {
          var item = comingSoon[c];
          if ((typeof item === "string" ? item : (isObj(item) ? item.id : null)) === obj.coming_soon_id) { soonOk = true; }
        }
      }
      if (!soonOk) { return NOT_FOUND(); }
      var soon = NOT_FOUND("coming_soon");
      soon.coming_soon_id = obj.coming_soon_id;
      return soon;
    }

    var ids = [];
    if (Array.isArray(obj.guide_ids)) {
      for (var i = 0; i < obj.guide_ids.length && ids.length < 3; i++) {
        var id = obj.guide_ids[i];
        if (typeof id === "string" && has(index.ids, id) && ids.indexOf(id) === -1) { ids.push(id); }
      }
    }
    var best = null;
    if (isObj(obj.best) && typeof obj.best.guide === "string" && typeof obj.best.section === "string" &&
        has(index.ids, obj.best.guide) && isObj(index.ids[obj.best.guide].sections) && has(index.ids[obj.best.guide].sections, obj.best.section)) {
      best = { guide: obj.best.guide, section: obj.best.section };
      if (ids.indexOf(best.guide) === -1) { ids.unshift(best.guide); ids = ids.slice(0, 3); }
    }
    if (!ids.length) {
      // "answer" with no real guide is the model slipping: the feature exists, the guide does not.
      var miss = NOT_FOUND(kind === "answer" ? "missing_guide" : kind);
      if (isObj(index.other) && isObj(index.other.ids) && Array.isArray(obj.other_side)) {
        for (var o = 0; o < obj.other_side.length && miss.other_side.length < 2; o++) {
          var oid = obj.other_side[o];
          if (typeof oid === "string" && has(index.other.ids, oid) && miss.other_side.indexOf(oid) === -1) { miss.other_side.push(oid); }
        }
        // A guide on the other side means the feature exists.
        if (miss.other_side.length) { miss.kind = "missing_guide"; }
      }
      return miss;
    }
    var reply = "";
    if (typeof obj.reply === "string") { reply = obj.reply.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").replace(/^\s+|\s+$/g, "").slice(0, 400); }
    return { found: true, guide_ids: ids, best: best, reply: reply, other_side: [], kind: "answer" };
  }

  // What the page does with an answer that has no guide cards. A Worker that
  // sends no kind (or a kind this page does not know) keeps today's message.
  function replyKind(r) {
    var k = (isObj(r) && typeof r.kind === "string") ? r.kind : "";
    return KINDS.indexOf(k) !== -1 ? k : "missing_guide";
  }

  // ---- the suggestion flow ----------------------------------------------
  // The transcript is held by the browser and sent whole each turn. The Worker
  // has a twin of cleanTranscript and validateSuggestTurn (both are tested
  // against the same cases). Nothing here is HTML: every text is plain data.
  var CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/g;
  function plainText(v, max) {
    return String(v).replace(/[\n\r\t]+/g, " ").replace(CONTROL_RE, "").replace(/^\s+|\s+$/g, "").slice(0, max);
  }

  // Returns the cleaned transcript, or null when the body is not acceptable:
  // not an array, empty or more than 10 items, an item that is not {role, text},
  // a role other than user or assistant, an empty text, no user item, the first
  // item not the person's question, or that question not 3 to 300 characters.
  // Each text is cut to 600 characters, never rejected for length.
  function cleanTranscript(items) {
    if (!Array.isArray(items) || !items.length || items.length > SUGGEST_MAX_ITEMS) { return null; }
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var m = items[i];
      if (!isObj(m) || (m.role !== "user" && m.role !== "assistant") || typeof m.text !== "string") { return null; }
      var text = plainText(m.text, 600);
      if (!text) { return null; }
      out.push({ role: m.role, text: text });
    }
    if (out[0].role !== "user") { return null; }
    var firstFull = plainText(items[0].text, 100000);
    if (firstFull.length < 3 || firstFull.length > 300) { return null; }
    return out;
  }

  function questionsAsked(transcript) {
    var n = 0;
    if (Array.isArray(transcript)) { for (var i = 0; i < transcript.length; i++) { if (transcript[i] && transcript[i].role === "assistant") { n++; } } }
    return n;
  }

  // "Send it as it is" is offered once at least one question was asked.
  function canFinish(transcript) { return questionsAsked(transcript) >= 1; }

  function startTranscript(question) {
    return [{ role: "user", text: plainText(question, 300) }];
  }

  function addAnswer(transcript, text) {
    var out = Array.isArray(transcript) ? transcript.slice() : [];
    out.push({ role: "user", text: plainText(text, 600) });
    return out;
  }

  // The page state after the Worker answered. Never changes the old transcript.
  //   asking: the Worker asked a question; it is added as an assistant item.
  //   done:   sent is true ONLY when logged === true; retry only when it was not
  //           saved and the cause is not the daily cap.
  //   error:  the reply was not a question and not a final answer.
  function nextSuggestState(transcript, apiResult) {
    var base = Array.isArray(transcript) ? transcript.slice() : [];
    if (!isObj(apiResult)) { return { phase: "error", transcript: base }; }
    if (apiResult.done === true) {
      var logged = apiResult.logged === true;
      return {
        phase: "done", transcript: base,
        reply: typeof apiResult.reply === "string" ? plainText(apiResult.reply, 400) : "",
        sent: logged, retry: !logged && apiResult.capped !== true && apiResult.coming_soon !== true
      };
    }
    var q = typeof apiResult.question === "string" ? plainText(apiResult.question, 300) : "";
    if (apiResult.done === false && q) {
      base.push({ role: "assistant", text: q });
      return { phase: "asking", transcript: base, question: q };
    }
    return { phase: "error", transcript: base };
  }

  // One limit for the number of questions, and one for the transcript length
  // (5 questions and 5 answers plus the first message fit in 14 items with room).
  var SUGGEST_MAX_QUESTIONS = 5;
  var SUGGEST_MAX_ITEMS = 14;
  var NOT_SAID = "not said";
  var SPEC_FIELDS = ["what", "trigger", "data", "result", "who", "rules"];

  var NEUTRAL_Q = { pt: "O que exatamente o recurso deveria fazer, passo a passo?", en: "What exactly should the feature do, step by step?" };
  var THANKS = { pt: "Agradecemos por nos contar. Enviamos sua sugestão para a equipe.", en: "Thank you for telling us. Your suggestion was sent to the team." };

  // The spec fields from a model object: each a plain string cut to 300, or "not said".
  // missing: at most 8 strings of at most 120 characters. Anything else is dropped.
  function cleanSpec(raw) {
    var spec = {};
    for (var i = 0; i < SPEC_FIELDS.length; i++) {
      var v = isObj(raw) && typeof raw[SPEC_FIELDS[i]] === "string" ? plainText(raw[SPEC_FIELDS[i]], 300) : "";
      spec[SPEC_FIELDS[i]] = v || NOT_SAID;
    }
    var missing = [];
    if (isObj(raw) && Array.isArray(raw.missing)) {
      for (var j = 0; j < raw.missing.length && missing.length < 8; j++) {
        var m = typeof raw.missing[j] === "string" ? plainText(raw.missing[j], 120) : "";
        if (m) { missing.push(m); }
      }
    }
    spec.missing = missing;
    return spec;
  }

  // text: the model's answer. state: { asked, finish, first, language }.
  // asked is how many questions are already in the transcript; finish is true
  // when the server forces the end. The model's text is never run and never HTML.
  // A done answer is { done, spec, reply }; the verdict is NEVER taken from the model.
  function validateSuggestTurn(text, state) {
    var lang = (state && state.language === "en") ? "en" : "pt";
    var canAsk = !!state && !state.finish && state.asked < SUGGEST_MAX_QUESTIONS;
    function fallback() {
      if (canAsk) { return { done: false, question: NEUTRAL_Q[lang] }; }
      var spec = cleanSpec({});
      spec.what = plainText((state && state.first) || "", 300) || NOT_SAID;
      spec.missing = ["trigger", "data", "result", "who", "rules"];
      return { done: true, spec: spec, reply: THANKS[lang] };
    }
    if (typeof text !== "string") { return fallback(); }
    var t = text.replace(/^\s+|\s+$/g, "");
    if (t.indexOf("```") === 0) { t = t.replace(/^```[A-Za-z]*\s*/, "").replace(/\s*```$/, ""); }
    var obj;
    try { obj = JSON.parse(t); } catch (e) {
        // The model sometimes writes a sentence around the JSON: take the part from the first { to the last }.
        var a = t.indexOf("{"), b = t.lastIndexOf("}");
        if (a === -1 || b <= a) { return fallback(); }
        try { obj = JSON.parse(t.slice(a, b + 1)); } catch (e2) { return fallback(); }
    }
    if (!isObj(obj)) { return fallback(); }
    if (obj.done === false) {
      var q = typeof obj.question === "string" ? plainText(obj.question, 300) : "";
      if (!q || !canAsk) { return fallback(); }
      return { done: false, question: q };
    }
    if (obj.done === true) {
      if (!isObj(obj.spec)) { return fallback(); }
      var reply = typeof obj.reply === "string" ? plainText(obj.reply, 400) : "";
      return { done: true, spec: cleanSpec(obj.spec), reply: reply || THANKS[lang] };
    }
    return fallback();
  }

  function isRealField(v) {
    if (typeof v !== "string") { return false; }
    var x = v.replace(/^\s+|\s+$/g, "");
    return x.length >= 8 && x.toLowerCase() !== NOT_SAID;
  }
  function isNotSaid(v) {
    if (typeof v !== "string") { return true; }
    var x = v.replace(/^\s+|\s+$/g, "").toLowerCase();
    return x === "" || x === NOT_SAID;
  }

  // The owner's verdict, always computed here from the validated spec:
  //   ready        what, trigger, data and result are all real (8 characters or more, not "not said")
  //   too_vague    what or result is "not said" or empty
  //   needs_detail anything else
  function suggestReadiness(spec) {
    if (!isObj(spec)) { return "too_vague"; }
    if (isRealField(spec.what) && isRealField(spec.trigger) && isRealField(spec.data) && isRealField(spec.result)) { return "ready"; }
    if (isNotSaid(spec.what) || isNotSaid(spec.result)) { return "too_vague"; }
    return "needs_detail";
  }

  // The text stored in support_tickets.summary_en: nine lines, line feeds only, 1500 characters at most.
  // A verdict that is not one of the three is recomputed from the spec, never invented.
  function helpSuggestSummary(spec, readiness, audience) {
    var sp = isObj(spec) ? spec : {};
    var r = (readiness === "ready" || readiness === "needs_detail" || readiness === "too_vague") ? readiness : suggestReadiness(sp);
    function line(label, v) { return label + ": " + (typeof v === "string" ? plainText(v, 300) : ""); }
    var missing = [];
    if (Array.isArray(sp.missing)) {
      for (var i = 0; i < sp.missing.length && missing.length < 8; i++) {
        var m = typeof sp.missing[i] === "string" ? plainText(sp.missing[i], 120) : "";
        if (m) { missing.push(m); }
      }
    }
    return [
      "READINESS: " + r,
      "SIDE: " + (audience === "admin" ? "admin" : "client"),
      line("WHAT", sp.what), line("TRIGGER", sp.trigger), line("DATA", sp.data),
      line("RESULT", sp.result), line("WHO", sp.who), line("RULES", sp.rules),
      "MISSING: " + (missing.length ? missing.join("; ") : "nothing")
    ].join("\n").slice(0, 1500);
  }

  // ---- the library address and the way back ------------------------------
  // The one place the "open the full Learn page" address is built. Only fixed values go
  // in: the side is admin or client, the language is pt or en, anything else is replaced.
  function libraryPath(audience, lang) {
    return "help.html?audience=" + (audience === "admin" ? "admin" : "client") + "&lang=" + (lang === "en" ? "en" : "pt");
  }
  // The page a menu remembers so the library can offer Back. Only a plain page file name
  // (portal.html, dashboard.html) passes; an address, a path or a script comes back as null.
  function safeReturn(v) {
    return (typeof v === "string" && /^[a-z0-9-]{1,40}\.html$/.test(v)) ? v : null;
  }

  // ---- flag guard -------------------------------------------------------
  // The whole feature is off unless the config says enabled === true exactly.
  function isEnabled(win) {
    return !!(win && win.APEX_HELP && win.APEX_HELP.enabled === true);
  }

  // A trailing "(Customer's screen · English)" says whose screen the picture shows. It is
  // shown as a small label, not as part of the sentence.
  function splitStepTag(text) {
    var t = String(text === undefined || text === null ? "" : text);
    var m = /^([\s\S]*?)\s*\(([^()]{2,60}\s\u00b7\s[^()]{2,60})\)\s*$/.exec(t);
    if (!m) { return { text: t, tag: "" }; }
    return { text: m[1], tag: m[2] };
  }

  // A step's text is one string: its first sentence is the action (shown as the bold
  // title) and the rest explains it. A text with no sentence end is all title.
  function splitStep(text) {
    var t = String(text === undefined || text === null ? "" : text).replace(/^\s+|\s+$/g, "");
    var m = /^(.+?[.!?])(?:\s+|$)([\s\S]*)$/.exec(t);
    if (!m) { return { title: t, body: "" }; }
    return { title: m[1].replace(/\.+$/, ""), body: m[2] };
  }

  return {
    LONG_PRESS_MS: LONG_PRESS_MS,
    MOVE_PX: MOVE_PX,
    ID_RE: ID_RE,
    normalize: normalize,
    resolveTarget: resolveTarget,
    parseDeepLink: parseDeepLink,
    longPressOutcome: longPressOutcome,
    movedTooFar: movedTooFar,
    validateGuides: validateGuides,
    validateTags: validateTags,
    videoFor: videoFor,
    guideAudience: guideAudience,
    filterByAudience: filterByAudience,
    defaultAudienceForPage: defaultAudienceForPage,
    effectiveAudience: effectiveAudience,
    isStaffRole: isStaffRole,
    ROLE_TOKENS: ADMIN_TOKENS.concat(CLIENT_TOKENS, RESERVED_TOKENS),
    viewerRoleToken: viewerRoleToken,
    guideVisibleTo: guideVisibleTo,
    filterGuides: filterGuides,
    validateReply: validateReply,
    KINDS: KINDS,
    replyKind: replyKind,
    cleanTranscript: cleanTranscript,
    questionsAsked: questionsAsked,
    canFinish: canFinish,
    startTranscript: startTranscript,
    addAnswer: addAnswer,
    nextSuggestState: nextSuggestState,
    validateSuggestTurn: validateSuggestTurn,
    suggestReadiness: suggestReadiness,
    helpSuggestSummary: helpSuggestSummary,
    SUGGEST_MAX_QUESTIONS: SUGGEST_MAX_QUESTIONS,
    SUGGEST_MAX_ITEMS: SUGGEST_MAX_ITEMS,
    isEnabled: isEnabled,
    libraryPath: libraryPath,
    safeReturn: safeReturn,
    splitStep: splitStep,
    splitStepTag: splitStepTag
  };
}));
