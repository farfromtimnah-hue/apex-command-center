// Pipeline views: the one pure place for the Today grouping, the Board columns and the Rail stage dashboard
// (lead card redesign, phase 6). No page, no network, no clock: the caller hands in "now".
// scripts/test-lead-views-logic.mjs tests it.
//
// Stored times (stage_changed_at, created_at, ultimo_contato, est_sent_at) are UTC "YYYY-MM-DD HH:MM:SS" from D1.
// A visit (data_estimate) is local wall-clock time, so only its date part is read, and the local "today" is handed in
// (never derived here from toISOString).

// ═══ The rules, in one place ═══════════════════════════════════════════════════════
var GM_LV_TODAY_ORDER = ["new", "visits", "estimates", "quiet"];   // a lead is listed in the first of these that fits
var GM_LV_NEW_STAGE = "novo_lead";
var GM_LV_ESTIMATE_STAGE = "estimate_enviado";
var GM_LV_ESTIMATE_DAYS = 3;       // Estimate Sent for this many days with no contact since it was sent
var GM_LV_QUIET_DAYS = 5;          // no contact and no stage change for this many days
var GM_LV_VISIT_DAYS_AHEAD = 1;    // today and this many days after it
var GM_LV_RECENT_DAYS = 30;        // the Closed and Lost columns on the Board
var GM_LV_DONE_STAGES = ["fechado", "perdido"];

function gmLvIsDoneStage(stage) { return GM_LV_DONE_STAGES.indexOf(stage) !== -1; }

// ═══ Dates ═════════════════════════════════════════════════════════════════════════
// "YYYY-MM-DD" plus n days, on the calendar (no time zone involved).
function gmLvAddDays(dateStr, n) {
  var p = String(dateStr).slice(0, 10).split("-");
  var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + n);
  function p2(x) { return String(x).padStart(2, "0"); }
  return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate());
}

// Milliseconds of a stored UTC stamp, or null.
function gmLvParseUtc(iso) {
  if (!iso) { return null; }
  var s = String(iso).replace(" ", "T");
  if (!/[Zz]|[+-]\d\d:?\d\d$/.test(s)) { s += "Z"; }
  var t = Date.parse(s);
  return isNaN(t) ? null : t;
}

// Whole days between a stored UTC stamp and now. Never negative. Null when there is no usable stamp.
function gmLvDaysSince(iso, nowMs) {
  var t = gmLvParseUtc(iso);
  if (t === null) { return null; }
  return Math.max(0, Math.floor((nowMs - t) / 86400000));
}

function gmLvDaysInStage(lead, nowMs) { return gmLvDaysSince(lead && lead.stage_changed_at, nowMs); }

// ═══ Today ═════════════════════════════════════════════════════════════════════════
function gmLvIsPaused(lead, today) {
  var u = lead && lead.paused_until;
  return typeof u === "string" && u !== "" && today < u;
}

function gmLvHasContact(lead) {
  return Number(lead.contatos_count) > 0 || !!lead.ultimo_contato || !!lead.primeiro_contato;
}

// The reason a lead is on Today and how many days it counts, or null when it is on no list.
function gmLvTodayWhy(lead, nowMs, today) {
  var tomorrow = gmLvAddDays(today, GM_LV_VISIT_DAYS_AHEAD);
  // 1. A new lead nobody has contacted yet.
  if (lead.estagio === GM_LV_NEW_STAGE && !gmLvHasContact(lead)) {
    var waited = gmLvDaysSince(lead.created_at || lead.data_lead || lead.stage_changed_at, nowMs);
    return { group: "new", why: "new_waiting", days: waited === null ? 0 : waited,
      sort: gmLvParseUtc(lead.created_at || lead.stage_changed_at) };
  }
  // 2. A visit today or tomorrow (the local date of the visit).
  var visit = lead.data_estimate ? String(lead.data_estimate) : "";
  var vday = visit.slice(0, 10);
  if (vday === today || vday === tomorrow) {
    return { group: "visits", why: vday === today ? "visit_today" : "visit_tomorrow", days: 0, at: visit, sortKey: visit.replace(" ", "T") };
  }
  // 3. An estimate that went out and nobody has followed up since.
  if (lead.estagio === GM_LV_ESTIMATE_STAGE) {
    var inStage = gmLvDaysSince(lead.stage_changed_at || lead.est_sent_at, nowMs);
    var sentRef = gmLvParseUtc(lead.est_sent_at || lead.stage_changed_at);
    var lastContact = gmLvParseUtc(lead.ultimo_contato);
    var contactedSince = lastContact !== null && sentRef !== null && lastContact > sentRef;
    if (inStage !== null && inStage >= GM_LV_ESTIMATE_DAYS && !contactedSince) {
      return { group: "estimates", why: "estimate_followup", days: inStage };
    }
  }
  // 4. Any other live lead that has gone quiet: no contact and no stage change.
  var lastTouch = Math.max(gmLvParseUtc(lead.ultimo_contato) || 0, gmLvParseUtc(lead.stage_changed_at) || 0);
  if (lastTouch === 0) { lastTouch = gmLvParseUtc(lead.created_at) || 0; }
  if (lastTouch > 0) {
    var quiet = Math.max(0, Math.floor((nowMs - lastTouch) / 86400000));
    if (quiet >= GM_LV_QUIET_DAYS) { return { group: "quiet", why: "quiet", days: quiet }; }
  }
  return null;
}

// leads: the pipeline list. now: { ms, today } with today as the local "YYYY-MM-DD".
// Returns the four groups, always, in order: [{ key, items: [{ lead, why, days, at? }] }].
function gmLvTodayGroups(leads, now) {
  var groups = {};
  GM_LV_TODAY_ORDER.forEach(function(k) { groups[k] = []; });
  (leads || []).forEach(function(lead) {
    if (!lead || gmLvIsDoneStage(lead.estagio) || gmLvIsPaused(lead, now.today)) { return; }
    var r = gmLvTodayWhy(lead, now.ms, now.today);
    if (!r) { return; }
    var item = { lead: lead, why: r.why, days: r.days };
    if (r.at) { item.at = r.at; }
    item.sortKey = r.sortKey; item.sort = r.sort;
    groups[r.group].push(item);
  });
  groups["new"].sort(function(a, b) {
    var x = a.sort === null || a.sort === undefined ? Infinity : a.sort, y = b.sort === null || b.sort === undefined ? Infinity : b.sort;
    return x - y;
  });
  groups.visits.sort(function(a, b) { return a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0; });
  groups.estimates.sort(function(a, b) { return b.days - a.days; });
  groups.quiet.sort(function(a, b) { return b.days - a.days; });
  return GM_LV_TODAY_ORDER.map(function(k) {
    return { key: k, items: groups[k].map(function(i) { var o = { lead: i.lead, why: i.why, days: i.days }; if (i.at) { o.at = i.at; } return o; }) };
  });
}

// ═══ Board ═════════════════════════════════════════════════════════════════════════
function gmLvMoney(leads) {
  var total = 0;
  leads.forEach(function(l) { total += Number(l.valor) || 0; });
  return Math.round(total * 100) / 100;
}

// One column. leads: the leads that sit in this stage (already filtered by search, seller, month and Show paused).
// Live stages: longest in the stage first. Closed and Lost: the last 30 days, newest first, unless showAll.
function gmLvBoardColumn(leads, stage, nowMs, showAll) {
  var list = (leads || []).slice();
  var hidden = 0;
  function ms(l) { return gmLvParseUtc(l.stage_changed_at); }
  if (gmLvIsDoneStage(stage)) {
    list.sort(function(a, b) {
      var x = ms(a), y = ms(b);
      if (x === null && y === null) { return 0; }
      if (x === null) { return 1; }
      if (y === null) { return -1; }
      return y - x;
    });
    if (!showAll) {
      var kept = list.filter(function(l) {
        var d = gmLvDaysSince(l.stage_changed_at, nowMs);
        return d !== null && d <= GM_LV_RECENT_DAYS;
      });
      hidden = list.length - kept.length;
      var count = list.length;
      return { stage: stage, leads: kept, count: count, hidden: hidden, total: gmLvMoney(kept) };
    }
  } else {
    list.sort(function(a, b) {
      var x = ms(a), y = ms(b);
      if (x === null && y === null) { return 0; }
      if (x === null) { return 1; }
      if (y === null) { return -1; }
      return x - y;
    });
  }
  return { stage: stage, leads: list, count: list.length, hidden: hidden, total: gmLvMoney(list) };
}

// ═══ Rail dashboard ════════════════════════════════════════════════════════════════
function gmLvReasonKey(lead) { return lead && lead.lost_reason ? String(lead.lost_reason) : ""; }

// The leads of a Lost list that carry one reason ("" is no reason recorded). A null or undefined key keeps them all.
function gmLvFilterByReason(leads, key) {
  if (key === null || key === undefined) { return (leads || []).slice(); }
  return (leads || []).filter(function(l) { return gmLvReasonKey(l) === key; });
}

// count, total dollars, oldest lead in days, average days in stage (one decimal); for Lost, the count per reason.
function gmLvStageStats(leads, stage, nowMs) {
  var inStage = (leads || []).filter(function(l) { return l && l.estagio === stage; });
  var days = [];
  inStage.forEach(function(l) { var d = gmLvDaysInStage(l, nowMs); if (d !== null) { days.push(d); } });
  var sum = 0;
  days.forEach(function(d) { sum += d; });
  var reasons = [];
  if (stage === "perdido") {
    var by = {};
    inStage.forEach(function(l) { var k = gmLvReasonKey(l); by[k] = (by[k] || 0) + 1; });
    Object.keys(by).forEach(function(k) { reasons.push({ key: k, count: by[k] }); });
    reasons.sort(function(a, b) { return b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0); });
  }
  return {
    stage: stage,
    count: inStage.length,
    total: gmLvMoney(inStage),
    oldest: days.length ? Math.max.apply(null, days) : null,
    avg: days.length ? Math.round((sum / days.length) * 10) / 10 : null,
    reasons: reasons
  };
}
