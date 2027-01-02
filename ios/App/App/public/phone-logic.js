// Apex phone add-on, phase 1: the pure logic behind the Calls screen, the call sheet and the Phone settings.
// No page, no network, no clock: the caller hands in the times and the language. scripts/test-phone-screens.mjs tests it, and phone.js
// and lead-card.js use the same functions, so what the test checks is what the screen shows.
//
// Stored times are UTC "YYYY-MM-DD HH:MM:SS" (D1). Every time shown is 12 hour with AM or PM, every date is MM/DD/YYYY, every amount is
// "$1,200.00", in English and in Portuguese. A time of day is worked out in the business's own time zone (tz), never the phone's.

// ═══ Words, English and Portuguese, the same keys in both ═════════════════════════
var PHONE_WORDS = {
  en: {
    title: "Calls", chipAll: "All", chipNeeds: "Needs you", chipAi: "AI answered", chipVoicemail: "Voicemail", chipNew: "New leads", chipSpam: "Spam",
    groupNeeds: "Needs you", groupHandled: "Handled", search: "Search name or town",
    badgeAi: "AI answered", badgeYou: "You answered", badgeCallback: "Callback promised", badgeEmergency: "Emergency", badgeTest: "Test call",
    newCaller: "New caller", privateNumber: "Private number",
    summary: "Summary", whatWant: "What they want", nameAddr: "Name and address", promised: "Promised", transcript: "Transcript",
    callBack: "Call back from my phone", textTemplate: "Text with template", playCall: "Play call", notAvailable: "Not available yet",
    underButtons: "The call and text open your own phone. Your number shows, not the business line.",
    markSpam: "Mark spam", notCustomer: "Not a customer", saidTitle: "What did they say?", saidHint: "Write what the caller told you, in their words.",
    saidSave: "Save", saidCancel: "Cancel", close: "Close", saved: "Saved",
    emptyCalls: "No calls yet. Call your business number to try it.", loadError: "Calls did not load.", detailError: "The call did not load.",
    saveError: "Could not save.", summaryPending: "Summary not ready, trying again.", soundRemoved: "Sound removed on {date}.",
    loading: "Loading...", tryAgain: "Try again", callsFor: "Calls",
    settingsTitle: "Phone settings", answering: "Phone answering", on: "On", off: "Off", workHours: "Work hours", ringAfter: "Ring my phone after hours",
    keepSound: "Keep call sound", testNumbers: "Test numbers allowed", add: "+ Add", addPlaceholder: "Phone number", remove: "Remove",
    minutes: "Minutes this month", warn: "{pct}%. Warning sent at 80%.", spend: "Spend limit over the plan",
    ringsIn: "Rings in work hours", ringsAfter: "Rings after hours", languages: "Languages", keepTranscripts: "Keep transcripts", hand: "Phone hand", left: "Left", right: "Right",
    badge: "Dock badge", badgeDot: "Gold dot", badgeNumber: "Number", days: "{n} days", offWord: "Off", save: "Save",
    addonOffTitle: "Add phone answering", addonOffBody: "Ask Apex to turn this on",
    unknownWhat: "Not recorded", noSummary: "No summary yet.", phoneCall: "Phone call", callsNoneLead: "No calls for this customer.",
    emptyFiltered: "No calls match this filter or search. 0 came back.", noSignIn: "You are not signed in.", more: "Show more", callerNumber: "Caller", when: "When",
    lookupFailed: "Caller ending {last4} (customer lookup failed)", notAvailableNow: "Not available yet"
  },
  pt: {
    title: "Chamadas", chipAll: "Todas", chipNeeds: "Precisa de você", chipAi: "Atendida pela IA", chipVoicemail: "Correio", chipNew: "Novos leads", chipSpam: "Spam",
    groupNeeds: "Precisa de você", groupHandled: "Resolvidas", search: "Buscar nome ou cidade",
    badgeAi: "IA atendeu", badgeYou: "Você atendeu", badgeCallback: "Retorno prometido", badgeEmergency: "Emergência", badgeTest: "Chamada de teste",
    newCaller: "Novo contato", privateNumber: "Número privado",
    summary: "Resumo", whatWant: "O que querem", nameAddr: "Nome e endereço", promised: "Prometido", transcript: "Transcrição",
    callBack: "Ligar de volta do meu telefone", textTemplate: "Texto com modelo", playCall: "Ouvir", notAvailable: "Ainda não disponível",
    underButtons: "A chamada e o texto abrem o seu telefone. Aparece o seu número.",
    markSpam: "Marcar como spam", notCustomer: "Não é cliente", saidTitle: "O que disseram?", saidHint: "Escreva o que a pessoa disse, com as palavras dela.",
    saidSave: "Salvar", saidCancel: "Cancelar", close: "Fechar", saved: "Salvo",
    emptyCalls: "Nenhuma chamada ainda. Ligue para o número do seu negócio para testar.", loadError: "As chamadas não carregaram.", detailError: "A chamada não carregou.",
    saveError: "Não foi possível salvar.", summaryPending: "Resumo ainda não pronto, tentando de novo.", soundRemoved: "Áudio removido em {date}.",
    loading: "Carregando...", tryAgain: "Tentar de novo", callsFor: "Chamadas",
    settingsTitle: "Ajustes do telefone", answering: "Atendimento", on: "Ligado", off: "Desligado", workHours: "Horário de trabalho", ringAfter: "Tocar fora do horário",
    keepSound: "Guardar áudio", testNumbers: "Números de teste permitidos", add: "+ Adicionar", addPlaceholder: "Número de telefone", remove: "Remover",
    minutes: "Minutos neste mês", warn: "{pct}%. Aviso enviado aos 80%.", spend: "Limite de gasto acima do plano",
    ringsIn: "Toques no horário de trabalho", ringsAfter: "Toques fora do horário", languages: "Idiomas", keepTranscripts: "Guardar transcrições", hand: "Mão do telefone", left: "Esquerda", right: "Direita",
    badge: "Aviso no menu", badgeDot: "Ponto dourado", badgeNumber: "Número", days: "{n} dias", offWord: "Desligado", save: "Salvar",
    addonOffTitle: "Adicionar atendimento por telefone", addonOffBody: "Peça ao Apex para ativar",
    unknownWhat: "Não registrado", noSummary: "Nenhum resumo ainda.", phoneCall: "Ligação", callsNoneLead: "Nenhuma chamada para este cliente.",
    emptyFiltered: "Nenhuma chamada combina com este filtro ou busca. Vieram 0.", noSignIn: "Você não está conectado.", more: "Mostrar mais", callerNumber: "Quem ligou", when: "Quando",
    lookupFailed: "Quem ligou, final {last4} (busca do cliente falhou)", notAvailableNow: "Ainda não disponível"
  }
};
var PHONE_WEEKDAYS = {
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  pt: ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"]
};

function phoneLang(l) { return l === "pt" ? "pt" : "en"; }
function phoneT(key, lang) {
  var w = PHONE_WORDS[phoneLang(lang)];
  return Object.prototype.hasOwnProperty.call(w, key) ? w[key] : key;
}
function phoneFill(text, values) {
  return String(text).replace(/\{(\w+)\}/g, function (m, k) { return Object.prototype.hasOwnProperty.call(values || {}, k) ? String(values[k]) : m; });
}

// ═══ Times, dates, money ═══════════════════════════════════════════════════════
function phonePad2(n) { return (n < 10 ? "0" : "") + n; }

// 14, 35 -> "2:35 PM"; 0, 5 -> "12:05 AM"; 12, 0 -> "12:00 PM".
function phoneClock12(h, m) {
  var hh = Number(h), mm = Number(m);
  if (!(hh >= 0 && hh <= 23) || !(mm >= 0 && mm <= 59)) { return ""; }
  var ap = hh >= 12 ? "PM" : "AM";
  var h12 = hh % 12; if (h12 === 0) { h12 = 12; }
  return h12 + ":" + phonePad2(mm) + " " + ap;
}
// "08:00" -> "8:00 AM" (the stored work hours are written HH:MM).
function phoneHhmmTo12(v) {
  var m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(v || ""));
  return m ? phoneClock12(Number(m[1]), Number(m[2])) : "";
}
// 8, 0, "AM" -> "08:00"; 12, 30, "PM" -> "12:30"; 12, 0, "AM" -> "00:00".
function phone12ToHhmm(h12, minute, ampm) {
  var h = Number(h12), m = Number(minute);
  if (!(h >= 1 && h <= 12) || !(m >= 0 && m <= 59) || (ampm !== "AM" && ampm !== "PM")) { return ""; }
  var hour24 = h % 12 + (ampm === "PM" ? 12 : 0);
  return phonePad2(hour24) + ":" + phonePad2(m);
}
function phoneUtcDate(str) {
  if (!str) { return null; }
  var s = String(str).replace(" ", "T");
  if (!/[Zz]|[+-]\d\d:?\d\d$/.test(s)) { s += "Z"; }
  var d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}
function phoneLocalParts(str, tz) {
  var d = phoneUtcDate(str);
  if (!d) { return null; }
  var opts = { year: "numeric", month: "2-digit", day: "2-digit", hour: "numeric", minute: "2-digit", hour12: true };
  if (tz) { opts.timeZone = tz; }
  var out = {};
  try {
    new Intl.DateTimeFormat("en-US", opts).formatToParts(d).forEach(function (p) { out[p.type] = p.value; });
  } catch (e) {
    return null;
  }
  return out;
}
// A stored UTC time as the business's own time of day: "2:35 PM". "" when it cannot be read.
function phoneTimeLocal(str, tz) {
  var p = phoneLocalParts(str, tz);
  if (!p || !p.hour || !p.minute) { return ""; }
  return Number(p.hour) + ":" + p.minute + " " + String(p.dayPeriod || "").toUpperCase();
}
function phoneDateLocal(str, tz) {
  var p = phoneLocalParts(str, tz);
  return p && p.month ? p.month + "/" + p.day + "/" + p.year : "";
}
// "2027-03-29" or "2027-03-29 08:00:00" -> "03/29/2027" (a plain stored date, no zone).
function phoneDatePlain(str) {
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(str || ""));
  return m ? m[2] + "/" + m[3] + "/" + m[1] : "";
}
// 180 -> "3 min"; under a minute -> "1 min"; nothing -> "".
function phoneDuration(sec) {
  var n = Number(sec);
  if (!(n > 0)) { return ""; }
  return Math.max(1, Math.round(n / 60)) + " min";
}
// 2000 -> "$20.00"; 0 or nothing -> "$0".
function phoneMoneyCents(cents) {
  var n = Math.round(Number(cents) || 0);
  if (n <= 0) { return "$0"; }
  var whole = Math.floor(n / 100), rest = n % 100;
  return "$" + String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + phonePad2(rest);
}
function phoneKeepText(days, lang) {
  var n = Number(days);
  if (!(n > 0)) { return phoneT("offWord", lang); }
  return phoneFill(phoneT("days", lang), { n: n });
}

// ═══ The list ══════════════════════════════════════════════════════════════════════
// The same rule as the Worker's "needs" filter (worker/phone.mjs apiCallsList).
function phoneIsNeeds(c) {
  return Number(c.needs_you) === 1 && !c.outcome && !c.callback_done_at && !Number(c.not_customer) && !Number(c.spam);
}
function phoneSplitGroups(calls) {
  var out = { needs: [], handled: [] };
  (calls || []).forEach(function (c) { (phoneIsNeeds(c) ? out.needs : out.handled).push(c); });
  return out;
}
// Chip key -> the query the Worker takes.
function phoneChipQuery(chip) {
  var map = { all: {}, needs: { group: "needs" }, ai: { filter: "ai" }, voicemail: { filter: "voicemail" }, "new": { filter: "new" }, spam: { filter: "spam" } };
  return Object.prototype.hasOwnProperty.call(map, chip) ? map[chip] : {};
}
var PHONE_CHIPS = [
  { key: "all", word: "chipAll" }, { key: "needs", word: "chipNeeds" }, { key: "ai", word: "chipAi" },
  { key: "voicemail", word: "chipVoicemail" }, { key: "new", word: "chipNew" }, { key: "spam", word: "chipSpam" }
];
function phoneQueryString(obj) {
  var parts = [];
  Object.keys(obj || {}).forEach(function (k) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") { parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(obj[k])); }
  });
  return parts.length ? "?" + parts.join("&") : "";
}

// "Maria · Contract · Tampa", "New caller · 4117", "Private number".
function phoneCallerLine(c, lang) {
  if (c.lead_match === "private") { return phoneT("privateNumber", lang); }
  // The customer lookup failed: the caller may be a known customer, so never say "New caller".
  if (c.lead_match === "lookup_failed") { return phoneFill(phoneT("lookupFailed", lang), { last4: c.caller_last4 || "----" }); }
  if (c.name_snap) {
    return [c.name_snap, c.stage_snap, c.town_snap].filter(function (x) { return !!x; }).join(" \u00b7 ");
  }
  return phoneT("newCaller", lang) + (c.caller_last4 ? " \u00b7 " + c.caller_last4 : "");
}
// The small badges on a row, in order. Phase 1 calls are all test calls.
function phoneBadges(c, lang) {
  var out = [];
  if (Number(c.test) === 1) { out.push(phoneT("badgeTest", lang)); }
  if (c.answered_by === "ai") { out.push(phoneT("badgeAi", lang)); }
  if (c.answered_by === "you") { out.push(phoneT("badgeYou", lang)); }
  if (c.callback_promised_for && !c.callback_done_at) { out.push(phoneT("badgeCallback", lang)); }
  if (/emergency/i.test(String(c.needs_reason || ""))) { out.push(phoneT("badgeEmergency", lang)); }
  return out;
}
// "2:35 PM" over "3 min": the two lines at the right of a row.
function phoneRowTimes(c, tz) {
  return { time: phoneTimeLocal(c.started_at, tz), length: phoneDuration(c.duration_sec) };
}

// ═══ Text the server saved escaped (plain text with &amp; &lt; &gt; &quot; &#39;) -> the words, for textContent ═
function phoneUnescape(s) {
  return String(s == null ? "" : s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

// ═══ Settings ═══════════════════════════════════════════════════════════════════════
// [1,2,3,4,5] -> "Mon to Fri"; [1,3,5] -> "Mon, Wed, Fri". Sunday is 0.
function phoneDaysText(days, lang) {
  var names = PHONE_WEEKDAYS[phoneLang(lang)];
  var ds = (days || []).slice().sort(function (a, b) { return a - b; });
  if (!ds.length) { return ""; }
  var run = true;
  for (var i = 1; i < ds.length; i++) { if (ds[i] !== ds[i - 1] + 1) { run = false; } }
  if (run && ds.length >= 3) { return names[ds[0]] + (lang === "pt" ? " a " : " to ") + names[ds[ds.length - 1]]; }
  return ds.map(function (d) { return names[d]; }).join(", ");
}
// { days, start, end } -> "Mon to Fri · 8:00 AM to 5:00 PM".
function phoneWorkHoursText(wh, lang) {
  if (!wh || !wh.days || !wh.start || !wh.end) { return ""; }
  return phoneDaysText(wh.days, lang) + " \u00b7 " + phoneHhmmTo12(wh.start) + (lang === "pt" ? " às " : " to ") + phoneHhmmTo12(wh.end);
}
function phoneMinutesText(used, cap) { return Math.max(0, Number(used) || 0) + " / " + Math.max(0, Number(cap) || 0); }
function phonePercent(used, cap) {
  var c = Number(cap) || 0;
  return c > 0 ? Math.min(100, Math.round((Math.max(0, Number(used) || 0) / c) * 100)) : 0;
}
function phoneWarnText(used, cap, lang) { return phoneFill(phoneT("warn", lang), { pct: phonePercent(used, cap) }); }
function phoneSoundRemoved(isoDate, lang) {
  return isoDate ? phoneFill(phoneT("soundRemoved", lang), { date: phoneDatePlain(isoDate) }) : "";
}
// Every place a request can fail shows which call failed, what came back and that nothing was shown.
function phoneErrorDetail(route, status, serverMessage) {
  return route + " " + (status ? "answered " + status : "did not answer") + (serverMessage ? ": " + String(serverMessage).slice(0, 300) : "");
}
// The one line of a customer's card history: "Phone call" (or "Ligação"), the time, and the summary when there is one.
function phoneHistoryLine(c, lang) {
  return { label: phoneT("phoneCall", lang), summary: c.summary ? phoneUnescape(c.summary) : "" };
}

// The "Promised" line: a stored UTC time becomes "MM/DD/YYYY 2:00 PM" in the business's zone; words that are not a time are shown as they are.
function phonePromisedText(v, tz) {
  var d = phoneDateLocal(v, tz), t = phoneTimeLocal(v, tz);
  return d && t && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(String(v)) ? d + " " + t : String(v == null ? "" : v);
}
