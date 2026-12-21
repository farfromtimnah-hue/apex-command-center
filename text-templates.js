// Text templates: the one pure place for the merge fields and the language fallback (lead card redesign, phase 3).
// No page, no network. lead-card.js and the Settings card call these; scripts/test-text-templates.mjs tests them.
//
// Merge fields: {name} {seller} {company} {service} {link}.
// Language: the person's own, then the lead's, then the business's, then English. A body that is empty falls back to
// English, then to any other language. When there is no booking link the sentence that holds {link} is left out.

var GM_TPL_LANGS = ["en", "pt", "es"];
var GM_TPL_FIELDS = ["name", "seller", "company", "service", "link"];

function gmTplIsLang(code) { return GM_TPL_LANGS.indexOf(code) !== -1; }

// o: { person, lead, biz } language codes, each optional.
function gmTplPickLang(o) {
  o = o || {};
  var order = [o.person, o.lead, o.biz];
  for (var i = 0; i < order.length; i++) {
    if (gmTplIsLang(order[i])) { return order[i]; }
  }
  return "en";
}

function gmTplHasText(v) { return typeof v === "string" && v.trim() !== ""; }

// The body to use for a wanted language: that language, else English, else any other one.
function gmTplPickBody(tpl, lang) {
  var t = tpl || {};
  var tryOrder = [lang, "en", "pt", "es"];
  for (var i = 0; i < tryOrder.length; i++) {
    var code = tryOrder[i];
    if (gmTplIsLang(code) && gmTplHasText(t["body_" + code])) { return { lang: code, body: t["body_" + code] }; }
  }
  return { lang: "", body: "" };
}

function gmTplHasLink(tpl) {
  var t = tpl || {};
  return GM_TPL_LANGS.some(function(c) { return typeof t["body_" + c] === "string" && t["body_" + c].indexOf("{link}") !== -1; });
}

// vals: { name, seller, company, service, link }. A sentence runs to the next . ! ? or the end of its line.
function gmTplMerge(body, vals) {
  vals = vals || {};
  var text = String(body === null || body === undefined ? "" : body);
  var link = gmTplHasText(vals.link) ? String(vals.link).trim() : "";
  if (!link) {
    var kept = [];
    text.split("\n").forEach(function(line) {
      if (line.indexOf("{link}") === -1) { kept.push(line); return; }
      var rest = line.replace(/[^.!?\n]*\{link\}[^.!?\n]*[.!?]*/g, "");
      if (rest.trim() !== "") { kept.push(rest); }   // a line that held only the link sentence goes away with it
    });
    text = kept.join("\n");
  }
  // A lead with no service: "about your {service}?" must not end up as "about your?". When the field has no value and a
  // possessive stands right before it at the end of a sentence, the field becomes the plain word for it (your project).
  if (!gmTplHasText(vals.service)) {
    var NOUN = { your: "project", seu: "projeto", sua: "projeto", su: "proyecto" };
    text = text.replace(/\b(your|seu|sua|su)[ \t]+\{service\}(?=[ \t]*(?:[.,!?;:]|$))/gim, function(all, pos) {
      return pos + " " + NOUN[pos.toLowerCase()];
    });
  }
  text = text.replace(/([ \t]*)\{(name|seller|company|service|link)\}/g, function(all, space, field) {
    var v = field === "link" ? link : (gmTplHasText(vals[field]) ? String(vals[field]).trim() : "");
    return v ? space + v : "";
  });
  return text.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+([,.!?;:])/g, "$1").replace(/[ \t]+\n/g, "\n").trim();
}

// ctx: { person, lead, biz } language codes plus the five merge values. Returns { lang, text }.
function gmTplRender(tpl, ctx) {
  ctx = ctx || {};
  var lang = gmTplPickLang({ person: ctx.person, lead: ctx.lead, biz: ctx.biz });
  var picked = gmTplPickBody(tpl, lang);
  return { lang: picked.lang, text: gmTplMerge(picked.body, ctx), usesLink: picked.body.indexOf("{link}") !== -1 };
}

function gmTplFavorites(list) {
  return (list || []).filter(function(t) { return t && Number(t.favorite) === 1 && Number(t.archived) !== 1; });
}

function gmTplForObjection(list, key) {
  if (!key) { return null; }
  var hit = (list || []).filter(function(t) { return t && t.objection_key === key && Number(t.archived) !== 1; })[0];
  return hit || null;
}

// Groups for the All templates sheet: named groups in name order, then the ones with no group, then the answers keyed
// to an objection in a group of their own. Archived ones are left out. Order inside a group is the order given.
function gmTplGroups(list) {
  var named = {}, names = [], plain = [], objection = [];
  (list || []).forEach(function(t) {
    if (!t || Number(t.archived) === 1) { return; }
    if (t.objection_key) { objection.push(t); return; }
    var g = gmTplHasText(t.group_name) ? t.group_name.trim() : "";
    if (!g) { plain.push(t); return; }
    if (!named[g]) { named[g] = []; names.push(g); }
    named[g].push(t);
  });
  names.sort(function(a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : (a.toLowerCase() > b.toLowerCase() ? 1 : 0); });
  var out = names.map(function(n) { return { name: n, objection: false, items: named[n] }; });
  if (plain.length) { out.push({ name: "", objection: false, items: plain }); }
  if (objection.length) { out.push({ name: "", objection: true, items: objection }); }
  return out;
}

// The eight fixed objections: the key a template is saved with, and the label the contact log stores (gm.js GM_OBJECTIONS).
var GM_TPL_OBJECTIONS = [
  ["too_expensive", "Too expensive"],
  ["others_cheaper", "The other guys are cheaper"],
  ["cant_afford", "Can't afford it"],
  ["need_to_think", "Need to think about it"],
  ["need_to_talk", "Need to talk to someone"],
  ["getting_quotes", "Getting other quotes"],
  ["already_have_someone", "Already have someone"],
  ["dont_need_it", "We don't need it"]
];

function gmTplObjectionKey(label) {
  for (var i = 0; i < GM_TPL_OBJECTIONS.length; i++) {
    if (GM_TPL_OBJECTIONS[i][1] === label) { return GM_TPL_OBJECTIONS[i][0]; }
  }
  return "";
}

// A message the server wrote for the lead's main person ("Hi Camila, ...") sent to the other person of a couple:
// only the greeting name changes. Anything that does not start with a greeting to the first person is left alone.
function gmTplSwapGreeting(text, fromName, toName) {
  var s = String(text === null || text === undefined ? "" : text);
  if (!fromName || !toName || fromName === toName) { return s; }
  var m = /^(Hi|Oi) /.exec(s);
  if (!m) { return s; }
  var rest = s.slice(m[0].length);
  if (rest.slice(0, fromName.length) !== fromName) { return s; }
  var after = rest.charAt(fromName.length);
  if (after && /[A-Za-z\u00C0-\u024F]/.test(after)) { return s; }
  return m[0] + toName + rest.slice(fromName.length);
}
