// RULE (2026-11-09): never step a LOCAL date by adding milliseconds.
//   new Date(d.getTime() + 86400000) is wrong on the day the clocks go back
//   (25 hours): the month grid showed November 1 twice. Use
//   new Date(y, m, d + 1). Guarded by scripts/test-no-ms-day-step.mjs and
//   scripts/test-calendar-grid-dst.mjs, run on every push by GitHub.
// Shared date/time display formatting — American convention (MM/DD/YYYY,
// 12-hour AM/PM) in every language. The PT/EN toggle must never change how
// a date or time renders: two people reading the same screen see the same
// value. Display only — stored data and outbound API payloads (D1, Google
// Calendar, Zoho) stay ISO dates and 24-hour times.

// ── Local calendar date / month ────────────────────────────────────────────
// TODAY, on the viewer's own calendar, as "YYYY-MM-DD".
//
// Use these ANY time you need a local calendar date or month — a month-picker
// seed, a date-input default, an overdue comparison, a "generated on" stamp.
// NEVER `new Date().toISOString().slice(0, 10)` for that purpose:
// toISOString() is UTC, so west of UTC it rolls to tomorrow's date during the
// local evening. In Brazil (UTC-3) that is every day from 21:00; on the last
// day of a month it also rolls the MONTH. The failure is invisible for most of
// the month and shows up only late on the final day — it will not appear in
// casual testing. See rule 21 in the universal rules; this exact bug has
// shipped three times.
//
// For a real UTC instant (a stored timestamp, an outbound API payload)
// toISOString() is correct — keep using it there.
function localDateStr(d) {
  var x = d || new Date();
  return x.getFullYear() + "-" +
    String(x.getMonth() + 1).padStart(2, "0") + "-" +
    String(x.getDate()).padStart(2, "0");
}

// This month, on the viewer's own calendar, as "YYYY-MM".
function localMonthStr(d) { return localDateStr(d).slice(0, 7); }

// "2026-07-26" -> "07/26/2026". Also accepts a full ISO datetime and
// formats its date portion. Empty -> "—"; unparseable -> input unchanged.
function formatDate(str) {
  if (!str) { return "—"; }
  var s = String(str).replace("T", " ").split(" ")[0];
  var p = s.split("-");
  if (p.length !== 3 || !p[0] || !p[1] || !p[2]) { return str; }
  return p[1] + "/" + p[2] + "/" + p[0];
}

// "14:00" / "14:00:00" -> "2:00 PM". Also accepts a full ISO datetime and
// formats its time portion (the Google Calendar sync stores full datetimes
// in sessions.end_time while the app's own writes store plain "HH:MM").
// Empty -> ""; unparseable -> input unchanged.
function formatTime(t) {
  if (!t) { return ""; }
  var s = String(t);
  var ti = s.indexOf("T");
  if (ti !== -1) { s = s.slice(ti + 1); }
  var p = s.split(":");
  if (p.length < 2) { return t; }
  var h = parseInt(p[0], 10);
  var m = p[1].slice(0, 2);
  if (isNaN(h) || !/^\d\d$/.test(m)) { return t; }
  var suffix = h >= 12 ? " PM" : " AM";
  var h12 = h % 12;
  if (h12 === 0) { h12 = 12; }
  return h12 + ":" + m + suffix;
}

// D1 stores audit timestamps in UTC (every datetime('now') column: logged_at,
// created_at, stage_changed_at, next_step_set_at, ...). formatDateTime below
// does pure string surgery and applies NO timezone conversion, so feeding it a
// UTC value renders the UTC clock: a contact logged at 10:08 PM Eastern shows
// as "2:08 AM" the NEXT DAY. That four-hour error is not hypothetical — it has
// already caused a real timeline to be misread.
//
// Use this for any stored-UTC timestamp. formatDateTime stays as-is for values
// that are already local wall-clock time — session date/time, which are
// entered and displayed as the time of the meeting itself and must NOT shift.
//
// Eastern is hardcoded on purpose: Apex operates on one clock, and the display
// must not change depending on where the person reading it happens to be.
// Intl handles EDT/EST, so this is correct across the DST boundary.
function formatDateTimeUTC(str) {
  if (!str) { return "—"; }
  var s = String(str).replace(" ", "T").split(".")[0];
  // A bare D1 timestamp carries no zone designator; without the "Z" the
  // browser would parse it as LOCAL time and the conversion would be a no-op
  // for Eastern users and wrong by the offset for everyone else.
  if (!/[Zz]|[+-]\d\d:?\d\d$/.test(s)) { s += "Z"; }
  var d = new Date(s);
  if (isNaN(d.getTime())) { return formatDateTime(str); }
  try {
    var p = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "numeric", minute: "2-digit", hour12: true
    }).formatToParts(d).reduce(function (acc, part) {
      acc[part.type] = part.value; return acc;
    }, {});
    return p.month + "/" + p.day + "/" + p.year + " " +
           p.hour + ":" + p.minute + " " + (p.dayPeriod || "").toUpperCase();
  } catch (e) {
    return formatDateTime(str);   // Intl unavailable: better raw than blank
  }
}

// Date-only sibling of formatDateTimeUTC, for stored-UTC values that display as
// a date alone (no time on screen). Same classify-by-how-it's-WRITTEN rule:
// a datetime('now') / toISOString() value rendered without a time still owes
// the Eastern conversion, or a 10 PM Eastern write shows tomorrow's date.
// Returns "07/27/2026" — same MM/DD/YYYY as formatDate, no time component.
function formatDateUTC(str) {
  if (!str) { return "—"; }
  var s = String(str).replace(" ", "T").split(".")[0];
  if (!/[Zz]|[+-]\d\d:?\d\d$/.test(s)) { s += "Z"; }
  var d = new Date(s);
  if (isNaN(d.getTime())) { return formatDate(str); }
  try {
    var p = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(d).reduce(function (acc, part) {
      acc[part.type] = part.value; return acc;
    }, {});
    return p.month + "/" + p.day + "/" + p.year;
  } catch (e) {
    return formatDate(str);   // Intl unavailable: better raw than blank
  }
}

// "2026-07-26 14:00:00" / "2026-07-26T14:00:00" -> "07/26/2026 2:00 PM".
// Date-only input renders the date alone. Empty -> "—".
//
// NO timezone conversion — see formatDateTimeUTC above for stored-UTC values.
function formatDateTime(str) {
  if (!str) { return "—"; }
  var normalized = String(str).replace("T", " ").split(".")[0];
  var parts    = normalized.split(" ");
  var datePart = parts[0] || "";
  var timePart = parts[1] ? formatTime(parts[1]) : "";
  var date = formatDate(datePart);
  return timePart ? date + " " + timePart : date;
}

// ── Month-name dates and amounts, month first in BOTH languages ───────────
// Nicole's rule P6 (2026-10-04): a date is month first and an amount is
// $8,382.00 in Portuguese too. A Portuguese source document is not a format.
// Never build "29 de dezembro", "Dom, 27 Dezembro" or "8.382,00" by hand and
// never pass "pt-BR" to Intl or toLocale*: use these. Guarded by
// scripts/test-us-formats-guard.mjs.
var US_MONTHS_LONG = {
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  pt: ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"]
};
var US_MONTHS_SHORT = {
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  pt: ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"]
};
var US_WEEKDAYS_SHORT = {
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  pt: ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"]
};

// A date as a person reads it, month name first.
//   usDateLabel("2026-12-29", "en")                      -> "December 29, 2026"
//   usDateLabel("2026-12-29", "pt")                      -> "dezembro 29, 2026"
//   usDateLabel(d, "en", { weekday: true, short: true }) -> "Tue, Dec 29"
//   usDateLabel(d, "pt", { weekday: true, short: true }) -> "ter, dez 29"
// d is a local Date or a "YYYY-MM-DD" string (read as that calendar day, never
// through new Date(string), which is UTC). lang: "en" or "pt" (anything else
// is read as English). o.year: true/false (default true unless o.short);
// o.cap: capitalize the Portuguese names (for a heading). Unparseable -> "".
function usDateLabel(d, lang, o) {
  o = o || {};
  var L = lang === "pt" ? "pt" : "en";
  var y, m, day, dow;
  if (d instanceof Date) {
    if (isNaN(d.getTime())) { return ""; }
    y = d.getFullYear(); m = d.getMonth(); day = d.getDate(); dow = d.getDay();
  } else {
    var p = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ""));
    if (!p) { return ""; }
    y = Number(p[1]); m = Number(p[2]) - 1; day = Number(p[3]);
    dow = new Date(y, m, day).getDay();
  }
  var cap = function (s) { return o.cap && L === "pt" ? s.charAt(0).toUpperCase() + s.slice(1) : s; };
  var month = (o.short ? US_MONTHS_SHORT : US_MONTHS_LONG)[L][m];
  var out = cap(month) + " " + day;
  var withYear = o.year === undefined ? !o.short : !!o.year;
  if (withYear) { out += ", " + y; }
  if (o.weekday) { out = cap(US_WEEKDAYS_SHORT[L][dow]) + ", " + out; }
  return out;
}

// A month and year, month first: "December 2026" / "dezembro 2026".
function usMonthYear(y, monthIndex, lang, o) {
  var L = lang === "pt" ? "pt" : "en";
  var name = US_MONTHS_LONG[L][monthIndex];
  if (o && o.cap && L === "pt") { name = name.charAt(0).toUpperCase() + name.slice(1); }
  return name + " " + y;
}

// 8382 -> "$8,382.00" in both languages (never "8.382,00", never "R$").
// Negative -> "-$8,382.00". Not a number -> "".
function usMoney(n) {
  var v = Number(n);
  if (!isFinite(v)) { return ""; }
  var s = Math.abs(v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (v < 0 ? "-$" : "$") + s;
}

// A plain number with US grouping and point decimals, in both languages:
// 1234567.5 -> "1,234,567.5". Not a number -> "".
function usNumber(n, maxDecimals) {
  var v = Number(n);
  if (!isFinite(v)) { return ""; }
  var d = maxDecimals === undefined ? 2 : maxDecimals;
  var s = Math.abs(v).toFixed(d);
  if (s.indexOf(".") !== -1) { s = s.replace(/0+$/, "").replace(/\.$/, ""); }
  var parts = s.split(".");
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (v < 0 ? "-" : "") + parts.join(".");
}
