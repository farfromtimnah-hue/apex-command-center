// Lead card redesign, phase 6: the pure logic behind the Today view, the Board columns and the Rail stage dashboard,
// run against the real lead-views-logic.js in a sandbox. No page, no network.
//
//   node scripts/test-lead-views-logic.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + " got " + JSON.stringify(actual)));
};

let L = null;
try {
  const src = readFileSync(new URL("lead-views-logic.js", root), "utf8");
  const ctx = { console, JSON, Object, Array, String, Number, RegExp, Math, Date, isNaN, parseInt, parseFloat };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  L = ctx;
} catch (e) {
  console.log("FAIL  lead-views-logic.js could not be loaded: " + e.message);
  process.exit(1);
}

// "Now" is Sunday 12/20/2026 at 15:00 UTC. Stored times are UTC "YYYY-MM-DD HH:MM:SS" (D1), visit times are local.
const NOW = Date.UTC(2026, 11, 20, 15, 0, 0);
const NOWO = { ms: NOW, today: "2026-12-20" };
const ago = (days, hours = 0) => {
  const d = new Date(NOW - days * 86400000 - hours * 3600000);
  const p = (n) => String(n).padStart(2, "0");
  return d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate()) + " " + p(d.getUTCHours()) + ":" + p(d.getUTCMinutes()) + ":" + p(d.getUTCSeconds());
};
let n = 0;
const lead = (o) => Object.assign({
  id: "L" + (++n), cliente: "Lead " + n, estagio: "contato_feito", valor: null,
  stage_changed_at: ago(1), created_at: ago(30), ultimo_contato: null, primeiro_contato: null, contatos_count: 0,
  est_sent_at: null, data_estimate: null, paused_until: null, proxima_acao: null, lost_reason: null
}, o);
const ids = (g, key) => g.find((x) => x.key === key).items.map((i) => i.lead.id);
const group = (gs, key) => gs.find((x) => x.key === key);

// ── constants at the top of the file ─────────────────────────────────
t("the group order is New, Visits, Estimates, Quiet", L.GM_LV_TODAY_ORDER, ["new", "visits", "estimates", "quiet"]);
t("estimate follow up waits 3 days", L.GM_LV_ESTIMATE_DAYS, 3);
t("a quiet lead is 5 days", L.GM_LV_QUIET_DAYS, 5);
t("closed and lost columns show 30 days", L.GM_LV_RECENT_DAYS, 30);

// ── date helpers ────────────────────────────────────────────────────
t("tomorrow", L.gmLvAddDays("2026-12-20", 1), "2026-12-21");
t("tomorrow over a month end", L.gmLvAddDays("2026-12-31", 1), "2027-01-01");
t("yesterday over a leap day", L.gmLvAddDays("2028-03-01", -1), "2028-02-29");
t("days since a UTC stamp", L.gmLvDaysSince(ago(3, 2), NOW), 3);
t("days since: a future stamp is 0", L.gmLvDaysSince("2027-01-01 00:00:00", NOW), 0);
t("days since: nothing", L.gmLvDaysSince(null, NOW), null);
t("days since: garbage", L.gmLvDaysSince("nope", NOW), null);

// ── Today: group 1, new leads waiting ───────────────────────────────
{
  const a = lead({ estagio: "novo_lead", created_at: ago(2) });
  const b = lead({ estagio: "novo_lead", created_at: ago(9) });
  const c = lead({ estagio: "novo_lead", created_at: ago(5), contatos_count: 1, ultimo_contato: ago(4) });
  const d = lead({ estagio: "contato_feito", created_at: ago(8) });
  const g = L.gmLvTodayGroups([a, b, c, d], NOWO);
  t("new leads waiting: no contact only, oldest first", ids(g, "new"), [b.id, a.id]);
  t("new leads waiting: the days are the waiting time", group(g, "new").items.map((i) => i.days), [9, 2]);
  t("new leads waiting: the reason code", group(g, "new").items[0].why, "new_waiting");
  t("a New Lead that was contacted goes on to the other groups", ids(g, "new").includes(c.id), false);
}

// ── Today: group 2, visits today and tomorrow ───────────────────────
{
  const today = lead({ estagio: "visita_agendada", data_estimate: "2026-12-20T16:30" });
  const tomorrow = lead({ estagio: "visita_agendada", data_estimate: "2026-12-21 09:00" });
  const dayAfter = lead({ estagio: "visita_agendada", data_estimate: "2026-12-22T09:00" });
  const yesterday = lead({ estagio: "visita_agendada", data_estimate: "2026-12-19T09:00" });
  const none = lead({ estagio: "visita_agendada", data_estimate: null });
  const later = lead({ estagio: "contato_feito", data_estimate: "2026-12-20T08:00" });
  const g = L.gmLvTodayGroups([tomorrow, today, dayAfter, yesterday, none, later], NOWO);
  t("visits: today and tomorrow only, earliest first", ids(g, "visits"), [later.id, today.id, tomorrow.id]);
  t("visits: why today", group(g, "visits").items.find((i) => i.lead.id === today.id).why, "visit_today");
  t("visits: why tomorrow", group(g, "visits").items.find((i) => i.lead.id === tomorrow.id).why, "visit_tomorrow");
  t("visits: the visit time is carried for the row", group(g, "visits").items.find((i) => i.lead.id === today.id).at, "2026-12-20T16:30");
}
{
  // The date is local: a time late in the evening local is still that local day, whatever UTC says.
  const late = lead({ estagio: "visita_agendada", data_estimate: "2026-12-20T23:45" });
  const g = L.gmLvTodayGroups([late], { ms: Date.UTC(2026, 11, 21, 4, 30, 0), today: "2026-12-20" });
  t("visits: uses the local date handed in, never UTC", ids(g, "visits"), [late.id]);
}

// ── Today: group 3, estimates to follow up ─────────────────────────
{
  const stale = lead({ estagio: "estimate_enviado", stage_changed_at: ago(4), est_sent_at: ago(4) });
  const exactly3 = lead({ estagio: "estimate_enviado", stage_changed_at: ago(3, 1), est_sent_at: ago(3, 1) });
  const fresh = lead({ estagio: "estimate_enviado", stage_changed_at: ago(2), est_sent_at: ago(2) });
  const touched = lead({ estagio: "estimate_enviado", stage_changed_at: ago(6), est_sent_at: ago(6), ultimo_contato: ago(1), contatos_count: 2 });
  const touchedBefore = lead({ estagio: "estimate_enviado", stage_changed_at: ago(6), est_sent_at: ago(5), ultimo_contato: ago(6), contatos_count: 1 });
  const noSent = lead({ estagio: "estimate_enviado", stage_changed_at: ago(7), est_sent_at: null });
  const g = L.gmLvTodayGroups([fresh, stale, touched, exactly3, touchedBefore, noSent], NOWO);
  t("estimates: 3 days or more with no contact since it was sent, longest wait first", ids(g, "estimates"), [noSent.id, touchedBefore.id, stale.id, exactly3.id]);
  t("estimates: the days", group(g, "estimates").items.map((i) => i.days), [7, 6, 4, 3]);
  t("estimates: a contact after it was sent keeps it out", ids(g, "estimates").includes(touched.id), false);
  t("estimates: 2 days is too soon", ids(g, "estimates").includes(fresh.id), false);
}

// ── Today: group 4, quiet leads ─────────────────────────────────────
{
  const quiet = lead({ estagio: "follow_up", stage_changed_at: ago(8), ultimo_contato: ago(7), contatos_count: 1 });
  const quietNoContact = lead({ estagio: "contato_feito", stage_changed_at: ago(5), created_at: ago(20) });
  const recentContact = lead({ estagio: "follow_up", stage_changed_at: ago(9), ultimo_contato: ago(1), contatos_count: 3 });
  const recentMove = lead({ estagio: "negociacao", stage_changed_at: ago(2), ultimo_contato: ago(9), contatos_count: 1 });
  const fourDays = lead({ estagio: "contato_feito", stage_changed_at: ago(4) });
  const g = L.gmLvTodayGroups([fourDays, recentMove, quiet, recentContact, quietNoContact], NOWO);
  t("quiet: 5 days with no contact and no stage change, quietest first", ids(g, "quiet"), [quiet.id, quietNoContact.id]);
  t("quiet: the days are since the last sign of life", group(g, "quiet").items.map((i) => i.days), [7, 5]);
  t("quiet: a contact in the last days keeps a lead out", ids(g, "quiet").includes(recentContact.id), false);
  t("quiet: a stage change in the last days keeps a lead out", ids(g, "quiet").includes(recentMove.id), false);
  t("quiet: 4 days is not yet quiet", ids(g, "quiet").includes(fourDays.id), false);
}

// ── Today: who is never listed, and the one place a lead appears ────
{
  const closed = lead({ estagio: "fechado", stage_changed_at: ago(40) });
  const lost = lead({ estagio: "perdido", stage_changed_at: ago(40) });
  const paused = lead({ estagio: "novo_lead", created_at: ago(9), paused_until: "2026-12-25" });
  const pauseEnded = lead({ estagio: "novo_lead", created_at: ago(8), paused_until: "2026-12-20" });
  const pausedEarlier = lead({ estagio: "novo_lead", created_at: ago(7), paused_until: "2026-12-10" });
  const g = L.gmLvTodayGroups([closed, lost, paused, pauseEnded, pausedEarlier], NOWO);
  const all = g.flatMap((x) => x.items.map((i) => i.lead.id));
  t("closed and lost never show", all.includes(closed.id) || all.includes(lost.id), false);
  t("a paused lead never shows", all.includes(paused.id), false);
  t("a pause that ended today or earlier is back", [pauseEnded.id, pausedEarlier.id].every((x) => all.includes(x)), true);
}
{
  // New Lead, no contact, with a visit tomorrow, and quiet for 9 days: first group that fits only.
  const both = lead({ estagio: "novo_lead", created_at: ago(9), stage_changed_at: ago(9), data_estimate: "2026-12-21T10:00" });
  const est = lead({ estagio: "estimate_enviado", stage_changed_at: ago(9), est_sent_at: ago(9), data_estimate: "2026-12-20T10:00" });
  const g = L.gmLvTodayGroups([both, est], NOWO);
  t("a lead appears once: the new lead is only in group 1", [ids(g, "new"), ids(g, "visits"), ids(g, "quiet")], [[both.id], [est.id], []]);
  t("a lead appears once: the estimate with a visit is in group 2, not 3 or 4", [ids(g, "estimates"), ids(g, "quiet")], [[], []]);
  t("the four groups always come back, in order", g.map((x) => x.key), ["new", "visits", "estimates", "quiet"]);
}
t("no leads: four empty groups", L.gmLvTodayGroups([], NOWO).map((x) => x.items.length), [0, 0, 0, 0]);
t("bad input: four empty groups", L.gmLvTodayGroups(null, NOWO).map((x) => x.items.length), [0, 0, 0, 0]);
t("a lead with no dates at all is not listed as quiet", L.gmLvTodayGroups([lead({ stage_changed_at: null, created_at: null })], NOWO).map((x) => x.items.length), [0, 0, 0, 0]);
{
  const many = Array.from({ length: 1000 }, (_, i) => lead({ estagio: "novo_lead", created_at: ago(1 + (i % 20)) }));
  const g = L.gmLvTodayGroups(many, NOWO);
  t("1000 leads: all land in group 1, oldest first", [g[0].items.length, g[0].items[0].days >= g[0].items[999].days], [1000, true]);
}

// ── Board column ────────────────────────────────────────────────────
{
  const a = lead({ estagio: "estimate_enviado", valor: 1000, stage_changed_at: ago(2) });
  const b = lead({ estagio: "estimate_enviado", valor: 2500.5, stage_changed_at: ago(9) });
  const c = lead({ estagio: "estimate_enviado", valor: null, stage_changed_at: ago(5) });
  const col = L.gmLvBoardColumn([a, b, c], "estimate_enviado", NOW, false);
  t("a live column shows everything, longest in stage first", col.leads.map((x) => x.id), [b.id, c.id, a.id]);
  t("a live column counts and totals", [col.count, col.hidden, col.total], [3, 0, 3500.5]);
}
{
  const r1 = lead({ estagio: "fechado", valor: 100, stage_changed_at: ago(2) });
  const r2 = lead({ estagio: "fechado", valor: 200, stage_changed_at: ago(30) });
  const old = lead({ estagio: "fechado", valor: 400, stage_changed_at: ago(31) });
  const nodate = lead({ estagio: "fechado", valor: 800, stage_changed_at: null });
  const col = L.gmLvBoardColumn([old, r1, nodate, r2], "fechado", NOW, false);
  t("closed: the last 30 days only, newest first", col.leads.map((x) => x.id), [r1.id, r2.id]);
  t("closed: the rest is counted for the Show all link", [col.count, col.hidden], [4, 2]);
  t("closed: the total is of what is shown", col.total, 300);
  const all = L.gmLvBoardColumn([old, r1, nodate, r2], "fechado", NOW, true);
  t("closed: Show all shows every lead, newest first, undated last", all.leads.map((x) => x.id), [r1.id, r2.id, old.id, nodate.id]);
  t("closed: Show all hides nothing", all.hidden, 0);
  const lostCol = L.gmLvBoardColumn([lead({ estagio: "perdido", stage_changed_at: ago(45) })], "perdido", NOW, false);
  t("lost uses the same 30 days", [lostCol.leads.length, lostCol.hidden], [0, 1]);
}
t("an empty column", L.gmLvBoardColumn([], "novo_lead", NOW, false), { stage: "novo_lead", leads: [], count: 0, hidden: 0, total: 0 });
t("is a done stage", [L.gmLvIsDoneStage("fechado"), L.gmLvIsDoneStage("perdido"), L.gmLvIsDoneStage("novo_lead")], [true, true, false]);

// ── Rail dashboard ──────────────────────────────────────────────────
{
  const a = lead({ estagio: "follow_up", valor: 1000, stage_changed_at: ago(2, 3) });
  const b = lead({ estagio: "follow_up", valor: 500.25, stage_changed_at: ago(10) });
  const c = lead({ estagio: "follow_up", valor: null, stage_changed_at: ago(6) });
  const other = lead({ estagio: "negociacao", valor: 9999, stage_changed_at: ago(99) });
  const s = L.gmLvStageStats([a, b, c, other], "follow_up", NOW);
  t("dashboard: count", s.count, 3);
  t("dashboard: total dollars", s.total, 1500.25);
  t("dashboard: oldest lead in days", s.oldest, 10);
  t("dashboard: average days in stage", s.avg, 6);
  t("dashboard: no reasons outside Lost", s.reasons, []);
}
{
  const s = L.gmLvStageStats([lead({ estagio: "follow_up", stage_changed_at: ago(1) }), lead({ estagio: "follow_up", stage_changed_at: ago(2) })], "follow_up", NOW);
  t("dashboard: average rounds to one decimal", s.avg, 1.5);
}
{
  const s = L.gmLvStageStats([lead({ estagio: "follow_up", stage_changed_at: null, valor: 50 })], "follow_up", NOW);
  t("dashboard: leads with no stage date count but give no days", [s.count, s.total, s.oldest, s.avg], [1, 50, null, null]);
}
t("dashboard: an empty stage", L.gmLvStageStats([], "follow_up", NOW), { stage: "follow_up", count: 0, total: 0, oldest: null, avg: null, reasons: [] });
{
  const mk = (r, d) => lead({ estagio: "perdido", lost_reason: r, stage_changed_at: ago(d), valor: 100 });
  const ls = [mk("too_expensive", 3), mk("too_expensive", 5), mk("no_response", 1), mk(null, 8), mk("", 2), mk("went_with_competitor", 4)];
  const s = L.gmLvStageStats(ls, "perdido", NOW);
  t("lost: the count per reason, most first, ties by key", s.reasons, [
    { key: "", count: 2 }, { key: "too_expensive", count: 2 }, { key: "no_response", count: 1 }, { key: "went_with_competitor", count: 1 }
  ].sort((x, y) => y.count - x.count || (x.key < y.key ? -1 : 1)));
  t("lost: total", [s.count, s.total], [6, 600]);
  t("lost: the filter by one reason", L.gmLvFilterByReason(ls, "too_expensive").length, 2);
  t("lost: the filter for no reason recorded", L.gmLvFilterByReason(ls, "").length, 2);
  t("lost: no filter returns the same list", L.gmLvFilterByReason(ls, null).length, 6);
}

// ── days in stage for a row ─────────────────────────────────────────
t("days in stage for a row", L.gmLvDaysInStage(lead({ stage_changed_at: ago(4, 5) }), NOW), 4);
t("days in stage: unknown", L.gmLvDaysInStage(lead({ stage_changed_at: null }), NOW), null);

console.log(fails ? "\n" + fails + " FAILED" : "\nall passed");
process.exit(fails ? 1 : 0);
