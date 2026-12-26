// Lead card redesign, phase 6: the Today view, the Board and the Rail dashboard on the page. Runs the real lead-views-logic.js and
// lead-views.js in a sandbox with a stand-in for gm.js. Proves: where the two buttons show, that the choice is kept on the device
// only (no server call), what Today lists and which buttons a row has, that every Board move goes through gmSetStage (the stage
// picker's own path), that a refused move puts the card back with a message, the Lost reason step, Show paused, the Closed and
// Lost 30 days, the Rail dashboard, and the static rules (no fixed inline styles, scoping, banned patterns).
//
//   node scripts/test-lead-views.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const read = (f) => readFileSync(new URL(f, root), "utf8");
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + " got " + JSON.stringify(actual)));
};
const has = (label, hay, needle) => t(label, String(hay).includes(needle), true);
const hasNot = (label, hay, needle) => t(label, String(hay).includes(needle), false);
const tick = () => new Promise((r) => setTimeout(r, 0));

const NOW = Date.UTC(2026, 11, 20, 15, 0, 0);
const STAGES = ["novo_lead", "contato_feito", "visita_agendada", "estimate_enviado", "follow_up", "negociacao", "fechado", "perdido"];
const ago = (days) => {
  const d = new Date(NOW - days * 86400000), p = (n) => String(n).padStart(2, "0");
  return d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate()) + " " + p(d.getUTCHours()) + ":" + p(d.getUTCMinutes()) + ":00";
};
let n = 0;
const lead = (o) => Object.assign({ id: "L" + (++n), cliente: "Lead " + n, telefone: "(813) 555-01" + String(n).padStart(2, "0"), estagio: "contato_feito", valor: null, stage_changed_at: ago(1), created_at: ago(30),
  ultimo_contato: null, primeiro_contato: null, contatos_count: 0, est_sent_at: null, data_estimate: null, paused_until: null, proxima_acao: null, lost_reason: null }, o);

function load(opts) {
  opts = opts || {};
  const log = { api: [], toasts: [], sheets: [], calls: [], stage: [], opened: [], renders: 0, listRenders: 0, bk: [], sheetCloses: 0 };
  const store = {};
  const RealDate = Date;
  class FixedDate extends RealDate { static now() { return NOW; } }
  const ctx = {
    console: { log: console.log, error: () => {} }, Date: FixedDate, Math, JSON, Object, Array, String, Number, RegExp, parseInt, parseFloat, isNaN, encodeURIComponent, Promise, setTimeout, clearTimeout,
    document: { documentElement: { classList: { contains: (c) => (opts.plain ? false : c === "portal-ui") } }, getElementById: (id) => (id === "gmCrmList" ? {} : null), querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} },
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    isEn: () => opts.en !== false, clientId: "c1",
    escHtml: (s) => String(s === null || s === undefined ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    fmtNum: (v) => "$" + Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    gmStageLabel: (k) => ({ novo_lead: "New Lead", contato_feito: "Contacted", visita_agendada: "Visit Scheduled", estimate_enviado: "Estimate Sent", follow_up: "Follow-up", negociacao: "Negotiation", fechado: "Closed", perdido: "Lost" }[k] || k),
    gmLostReasonLabel: (k) => ({ too_expensive: "Too expensive", no_response: "No response" }[k] || k),
    gmPillHtml: (w) => '<span class="gm-pill">' + w + "</span>", GM_STAGE_PILL: {},
    gmTodayLocal: () => "2026-12-20", gmCallHref: (tel) => "tel:" + String(tel).replace(/\D/g, ""),
    gmToast: (m) => log.toasts.push(m), gmApi: (path, o) => { log.api.push([path, (o && o.method) || "GET"]); return opts.apiReply ? opts.apiReply(path) : Promise.resolve({ enabled: false }); },
    gmSheetOpen: (title, html) => log.sheets.push({ title, html }), gmSheetClose: () => { log.sheetCloses++; },
    gmOpenLead: (i) => log.opened.push(i), gmBkSendOpen: (id) => log.bk.push(id), gmStartCall: (ev, tel, who) => { log.calls.push([tel, who, ctx.gmDetailLead && ctx.gmDetailLead.id]); return true; },
    gmRenderCrm: () => { log.renders++; }, gmRenderCrmList: () => { log.listRenders++; },
    gmRenderLeadSheet: () => { log.leadSheet = (log.leadSheet || 0) + 1; }, gmToggleViewMode: () => { log.toggled = true; }, gmGridOpen: () => { log.grid = true; }, gmPickStage: () => {},
    gmDetailLead: null, gmActiveStage: "follow_up", gmBkLeadState: {}, GM_STAGE_PILL_X: 1,
    gmConfig: { method: { stages: STAGES } }, gmLeadsData: { leads: opts.leads || [] },
    gmLeadsInStage: (s) => ctx.gmLeadsData.leads.filter((l) => l.estagio === s && (opts.showPaused !== false || !(l.paused_until && "2026-12-20" < l.paused_until))),
    gmLeadRowHtml: (l) => '<button type="button" class="gm-lead-row"><span class="gm-lead-main">' + l.cliente + '</span><span class="gm-lead-side"><span class="gm-pill">x</span></span></button>',
    gmSetStage: (stage, hooks) => { log.stage.push({ stage, hooks, lead: ctx.gmDetailLead && ctx.gmDetailLead.id }); }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext("function gmT(pt, en) { return isEn() ? en : pt; }", ctx);
  vm.runInContext(read("datetime.js"), ctx);
  vm.runInContext(read("lead-views-logic.js"), ctx);
  vm.runInContext(read("lead-views.js"), ctx);
  ctx.__log = log; ctx.__store = store;
  return ctx;
}
const text = (h) => String(h).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

// ── 1. the two buttons and the remembered choice ───────────────────────────
{
  const c = load();
  const b = c.gmLvButtonsHtml();
  has("portal look: a Today button", b, 'data-lv-view="today"');
  has("portal look: a Board button", b, 'data-lv-view="board"');
  hasNot("neither is pressed at first", b, 'aria-pressed="true"');
  const p = load({ plain: true });
  t("plain gm.css pages get no buttons", p.gmLvButtonsHtml(), "");
  t("plain pages never use Today or Board, even with a saved choice", (p.__store.apex_gm_view_choice_c1 = "board", p.gmLvActive()), false);
  c.gmLvChoose("today");
  t("pressing Today remembers it on this device", c.__store.apex_gm_view_choice_c1, "today");
  t("the pipeline is drawn again", c.__log.renders, 1);
  t("it is active", c.gmLvActive(), true);
  has("its button is marked pressed", c.gmLvButtonsHtml(), 'aria-pressed="true"');
  c.gmLvChoose("board");
  t("pressing Board changes the choice", c.__store.apex_gm_view_choice_c1, "board");
  c.gmLvChoose("board");
  t("pressing it again goes back to the automatic view", ["apex_gm_view_choice_c1" in c.__store, c.gmLvActive()], [false, false]);
  t("the choice is never sent to the server", c.__log.api.length, 0);
  const again = load(); again.__store.apex_gm_view_choice_c1 = "board";
  t("a saved choice is read on the next visit", again.gmLvActive(), true);
  const junk = load(); junk.__store.apex_gm_view_choice_c1 = "stacked";
  t("a value that is not today or board is ignored", junk.gmLvActive(), false);
  const hint = load(); hint.gmLvChoose("today");
  t("the hint line follows the view", hint.gmLvHint(), "What to do next");
  const old = load(); old.gmLvChoose("board");
  old.gmToggleViewMode();
  t("the old View by stage button leaves Board and runs as before", [old.gmLvActive(), old.__log.toggled], [false, true]);
  const g = load(); g.gmLvChoose("today"); g.gmGridOpen();
  t("the Spreadsheet button leaves Today and runs as before", [g.gmLvActive(), g.__log.grid], [false, true]);
}

// ── 2. Today ───────────────────────────────────────────────────────────────
{
  const a = lead({ cliente: "Ana New", estagio: "novo_lead", created_at: ago(3), stage_changed_at: ago(3) });
  const v = lead({ cliente: "Vic Visit", estagio: "visita_agendada", data_estimate: "2026-12-20T16:30" });
  const e = lead({ cliente: "Eli Estimate", estagio: "estimate_enviado", stage_changed_at: ago(4), est_sent_at: ago(4) });
  const q = lead({ cliente: "Quin Quiet", estagio: "follow_up", stage_changed_at: ago(8), ultimo_contato: ago(7), contatos_count: 1 });
  const done = lead({ cliente: "Cloe Closed", estagio: "fechado", stage_changed_at: ago(9) });
  const noPhone = lead({ cliente: "Nora NoPhone", estagio: "novo_lead", telefone: "", created_at: ago(2) });
  const c = load({ leads: [a, v, e, q, done, noPhone] });
  c.gmLvChoose("today");
  c.gmBkLeadState.L1 = { enabled: true };
  const h = c.gmLvListHtml();
  const tx = text(h);
  has("group 1 title", tx, "New leads waiting");
  has("group 2 title", tx, "Visits today and tomorrow");
  has("group 3 title", tx, "Estimates to follow up");
  has("group 4 title", tx, "Quiet leads");
  has("why for a waiting lead", tx, "No contact yet. Waiting 3 days.");
  has("why for a visit, with the 12-hour time", tx, "Visit today at 4:30 PM");
  has("why for an estimate", tx, "Estimate sent 4 days ago, no contact since.");
  has("why for a quiet lead", tx, "No contact or stage change for 7 days.");
  hasNot("a closed lead is not listed", tx, "Cloe Closed");
  has("the days show on the row", h, ">4 days<");
  has("Call is the existing handler on a tel link", h, 'href="tel:8135550101" onclick="return gmLvCall(event, \'' + a.id + '\')"');
  has("a lead with no phone gets a disabled Call", h, 'aria-disabled="true"');
  has("the booking button shows when booking is on", h, "Send booking link");
  const off = load({ leads: [a], apiReply: () => Promise.resolve({ enabled: false }) });
  off.gmLvChoose("today"); off.gmBkLeadState.X = { enabled: false };
  hasNot("no booking button when booking is off", off.gmLvListHtml(), "Send booking link");
  const unknown = load({ leads: [a], apiReply: () => Promise.resolve({ enabled: true }) });
  unknown.gmLvChoose("today");
  hasNot("no booking button until the state is known", unknown.gmLvListHtml(), "Send booking link");
  await tick(); await tick();
  t("the booking state is read once, for one lead", unknown.__log.api.filter((x) => /booking$/.test(x[0])).length, 1);
  has("after it is known the button shows", unknown.gmLvListHtml(), "Send booking link");
  const failed = load({ leads: [a], apiReply: () => Promise.reject(new Error("offline")) });
  failed.gmLvChoose("today"); failed.gmLvListHtml(); await tick(); await tick();
  hasNot("a failed booking read leaves the button out and Today still draws", failed.gmLvListHtml(), "Send booking link");
  has("Today still draws after that failure", failed.gmLvListHtml(), "Ana New");

  c.gmLvCall({ preventDefault() {} }, a.id);
  t("Call sets the lead and runs gmStartCall with the number", c.__log.calls[0], ["(813) 555-0101", "", a.id]);
  t("a lead with no phone does not call", (c.gmLvCall({ preventDefault() {} }, noPhone.id), c.__log.calls.length), 1);
  c.gmLvBook(v.id);
  t("Send booking link opens the existing sheet for that lead", [c.__log.bk, c.gmDetailLead.id], [[v.id], v.id]);
  c.gmLvOpenLead(e.id);
  t("a row opens the lead card", c.__log.opened, [2]);

  const pt = load({ leads: [a], en: false }); pt.gmLvChoose("today");
  const ptx = text(pt.gmLvListHtml());
  has("Portuguese title with accents", ptx, "Novos leads esperando");
  has("Portuguese why", ptx, "Sem contato ainda. Esperando há 3 dias.");
  has("Portuguese Call", ptx, "Ligar");
}
{
  const c = load({ leads: [] }); c.gmLvChoose("today");
  has("no leads at all: a plain empty state", text(c.gmLvListHtml()), "No leads yet.");
  const q = load({ leads: [lead({ ultimo_contato: ago(1), contatos_count: 1 })] }); q.gmLvChoose("today");
  has("nothing to do: says so", text(q.gmLvListHtml()), "Nothing to do right now");
  const one = load({ leads: [lead({ estagio: "novo_lead", created_at: ago(1) })] }); one.gmLvChoose("today");
  has("one lead: one row", (one.gmLvListHtml().match(/class="lv-row"/g) || []).length, 1);
  const many = load({ leads: Array.from({ length: 1000 }, () => lead({ estagio: "novo_lead", created_at: ago(2) })) }); many.gmLvChoose("today");
  const mh = many.gmLvListHtml();
  t("1000 leads: 50 rows drawn, the rest behind Show more", [(mh.match(/class="lv-row"/g) || []).length, mh.includes("Show 50 more")], [50, true]);
  many.gmLvShowMore("new", 50);
  t("Show more adds 50", (many.gmLvListHtml().match(/class="lv-row"/g) || []).length, 100);
}

// ── 3. Board ───────────────────────────────────────────────────────────────
{
  const leads = [
    lead({ cliente: "Bea Board", estagio: "estimate_enviado", valor: 1200, stage_changed_at: ago(3), proxima_acao: "Call Friday" }),
    lead({ cliente: "Cy Closed", estagio: "fechado", valor: 500, stage_changed_at: ago(5) }),
    lead({ cliente: "Old Closed", estagio: "fechado", valor: 900, stage_changed_at: ago(90) }),
    lead({ cliente: "Lou Lost", estagio: "perdido", stage_changed_at: ago(40), lost_reason: "too_expensive" }),
    lead({ cliente: "Pat Paused", estagio: "novo_lead", paused_until: "2026-12-30", stage_changed_at: ago(2) })
  ];
  const c = load({ leads });
  c.gmLvChoose("board");
  const h = c.gmLvListHtml();
  t("a column for every stage of the business", (h.match(/class="lv-col[ "]/g) || []).length, 8);
  t("a tab for every stage (the phone shows one column at a time)", (h.match(/class="lv-tab[ "]/g) || []).length, 8);
  t("only one column is on at first (the phone)", (h.match(/lv-col lv-col-on/g) || []).length, 1);
  t("a Move to button on every card", (h.match(/class="lv-move"/g) || []).length, (h.match(/<article class="lv-card/g) || []).length);
  has("a card shows the name", h, "Bea Board");
  has("a card shows the value in US money", h, "$1,200.00");
  has("a card shows the days in stage", h, "3 days in stage");
  has("a card shows the next action", h, "Call Friday");
  has("a card with no next action says so", h, "No next action");
  hasNot("Lost older than 30 days is not on the board", h, "Lou Lost");
  hasNot("Closed older than 30 days is not on the board", h, "Old Closed");
  has("Closed shows the 30 day note", h, "Showing the last 30 days.");
  has("and the Show all link with the count", h, "Show all (1 more)");
  has("Show all for Lost counts the hidden one", h, "Show all (1 more)");
  has("a paused lead shows while Show paused is on", h, "Pat Paused");
  c.gmLvToggleAll("fechado");
  const all = c.gmLvListHtml();
  has("Show all brings the older closed lead", all, "Old Closed");
  has("and offers the way back", all, "Show only the last 30 days");
  const np = load({ leads, showPaused: false }); np.gmLvChoose("board");
  hasNot("Show paused off hides the paused lead", np.gmLvListHtml(), "Pat Paused");
  const empty = load({ leads: [] }); empty.gmLvChoose("board");
  t("no leads: eight empty columns with a plain message", (empty.gmLvListHtml().match(/No leads here/g) || []).length, 8);
  const one = load({ leads: [lead({ estagio: "novo_lead" })] }); one.gmLvChoose("board");
  t("one lead: one card", (one.gmLvListHtml().match(/<article class="lv-card/g) || []).length, 1);
  const big = load({ leads: Array.from({ length: 1000 }, () => lead({ estagio: "contato_feito" })) }); big.gmLvChoose("board");
  const bh = big.gmLvListHtml();
  t("1000 leads in one column: 100 cards, the rest behind Show more", [(bh.match(/<article class="lv-card/g) || []).length, bh.includes("Show 100 more")], [100, true]);
  c.gmLvPickColumn("estimate_enviado");
  has("a tab press shows that column", c.gmLvListHtml(), 'class="lv-col lv-col-on" data-stage="estimate_enviado"');
  const long = load({ leads: [lead({ cliente: "A".repeat(200) + " <b>", estagio: "novo_lead" })] }); long.gmLvChoose("board");
  hasNot("a name is escaped", long.gmLvListHtml(), "<b>");
}

// ── 4. Moving a card: always the stage picker's path ─────────────────────────
{
  const bea = lead({ cliente: "Bea Board", estagio: "estimate_enviado", valor: 1200 });
  const c = load({ leads: [bea] });
  c.gmLvChoose("board");
  c.gmLvMoveOpen(bea.id);
  const sheet = c.__log.sheets.at(-1);
  t("the Move to list has every stage", (sheet.html.match(/class="gm-choice-chip lv-move-opt/g) || []).length, 8);
  has("the stage it is in is marked", sheet.html, 'aria-current="true"');
  has("the sheet is named for the lead", sheet.title, "Move Bea Board");
  c.gmLvMoveTo(STAGES.indexOf("negociacao"));
  const call = c.__log.stage.at(-1);
  t("the move calls gmSetStage with the stage", call.stage, "negociacao");
  t("with the lead set as the open lead (gmSetStage reads it)", call.lead, bea.id);
  t("the Move to sheet closed first", c.__log.sheetCloses, 1);
  has("while it saves, the card sits in the new column and says Moving", c.gmLvListHtml(), "Moving…");
  has("and its Move to is off", c.gmLvListHtml(), "disabled");
  call.hooks.onFail({ message: "Server said no" });
  const msg = c.__log.toasts.at(-1);
  has("a refused move names the lead and where it is back", msg, "Could not move Bea Board. It is back in Estimate Sent.");
  has("and carries the server's words", msg, "Server said no");
  hasNot("the card is back, no longer moving", c.gmLvListHtml(), "Moving…");
  c.gmLvMove(bea.id, "follow_up");
  c.__log.stage.at(-1).hooks.after();
  t("a saved move clears the pending state and says so", [c.__log.toasts.at(-1), c.gmLvListHtml().includes("Moving…")], ["Moved to Follow-up", false]);
  c.gmLvMove(bea.id, "follow_up");
  t("a second press while one is saving is ignored", c.__log.stage.length, 3);
}
{
  const bea = lead({ cliente: "Bea Board", estagio: "estimate_enviado" });
  const c = load({ leads: [bea] }); c.gmLvChoose("board");
  c.gmLvMoveOpen(bea.id);
  c.gmLvMoveTo(STAGES.indexOf("perdido"));
  const call = c.__log.stage.at(-1);
  t("Lost goes through gmSetStage (which asks for the reason first), with no hooks", [call.stage, call.hooks === undefined], ["perdido", true]);
  t("the Move to sheet is left open for the reason sheet to replace", c.__log.sheetCloses, 0);
  t("the card is not moved before the reason is given", c.gmLvListHtml().includes("Moving…"), false);
  c.gmRenderLeadSheet();
  t("when the reason step ends the board is drawn again, not the lead card", [c.__log.listRenders > 0, c.__log.leadSheet || 0], [true, 0]);
  c.gmRenderLeadSheet();
  t("and the lead card works as before afterwards", c.__log.leadSheet, 1);
  const k = load({ leads: [bea] }); k.gmLvChoose("board");
  k.gmLvMove(bea.id, "fechado");
  t("Closed goes through gmSetStage too (it creates the project there)", [k.__log.stage.at(-1).stage, typeof k.__log.stage.at(-1).hooks.after], ["fechado", "function"]);
  const o = load({ leads: [bea] }); o.gmLvChoose("board"); o.gmLvMove(bea.id, "perdido"); o.gmOpenLead(0);
  t("opening a lead clears a Lost step that never finished", (o.gmRenderLeadSheet(), o.__log.leadSheet), 1);
}
{
  const bea = lead({ cliente: "Bea", estagio: "novo_lead" });
  const c = load({ leads: [bea] });
  c.document.elementFromPoint = (x) => (x === 5 ? { closest: () => ({ getAttribute: () => "follow_up" }) } : x === 6 ? { closest: () => null } : null);
  t("the drop target is the column or tab under the pointer", [c.gmLvDropStageAt(5, 0), c.gmLvDropStageAt(6, 0), c.gmLvDropStageAt(7, 0)], ["follow_up", null, null]);
}

// ── 5. Rail dashboard ─────────────────────────────────────────────────────────
{
  const leads = [
    lead({ estagio: "follow_up", valor: 1000, stage_changed_at: ago(2) }),
    lead({ estagio: "follow_up", valor: 500.25, stage_changed_at: ago(10) }),
    lead({ estagio: "follow_up", valor: null, stage_changed_at: ago(6) })
  ];
  const c = load({ leads });
  const h = c.gmLvRailDashHtml("follow_up", leads);
  has("tile: count", text(h), "Leads 3");
  has("tile: total dollars", text(h), "Total value $1,500.25");
  has("tile: oldest lead", text(h), "Oldest 10 days");
  has("tile: average days in stage", text(h), "Average in stage 6 days");
  hasNot("no reason chips outside Lost", h, "lv-chip");
  t("an empty stage draws no dashboard", c.gmLvRailDashHtml("follow_up", []), "");
  t("plain pages draw none", load({ plain: true, leads }).gmLvRailDashHtml("follow_up", leads), "");
  const ptc = load({ leads, en: false });
  has("Portuguese tiles", text(ptc.gmLvRailDashHtml("follow_up", leads)), "Valor total $1,500.25");
  const row = c.gmLvRailRowHtml(leads[1]);
  has("a Rail row gets its days in stage", row, '<div class="lv-rail-days">10 days</div>');
  t("and is still a whole button", row.endsWith("</span></button>"), true);
  t("plain pages get the row unchanged", load({ plain: true, leads }).gmLvRailRowHtml(leads[1]).includes("lv-rail-days"), false);
}
{
  const mk = (r, d) => lead({ estagio: "perdido", lost_reason: r, stage_changed_at: ago(d), valor: 100 });
  const leads = [mk("too_expensive", 3), mk("too_expensive", 5), mk("no_response", 1), mk(null, 8)];
  const c = load({ leads }); c.gmActiveStage = "perdido";
  const h = c.gmLvRailDashHtml("perdido", leads);
  has("Lost: a chip for every reason with its count", text(h), "All 4 Too expensive 2 No reason recorded 1 No response 1");
  has("Lost: All is pressed at first", h, 'class="lv-chip lv-chip-on" aria-pressed="true" onclick="gmLvPickReason(-1)"');
  t("Lost: no filter keeps the list", c.gmLvRailFilter(leads).length, 4);
  c.gmLvPickReason(0);
  t("Lost: a chip filters the list", c.gmLvRailFilter(leads).map((l) => l.lost_reason), ["too_expensive", "too_expensive"]);
  t("Lost: the list is redrawn", c.__log.listRenders, 1);
  has("Lost: the chip in use is pressed", c.gmLvRailDashHtml("perdido", leads), 'aria-pressed="true" onclick="gmLvPickReason(0)"');
  c.gmLvPickReason(1);
  t("Lost: the no reason chip filters to those", c.gmLvRailFilter(leads).map((l) => l.lost_reason), [null]);
  c.gmLvPickReason(-1);
  t("Lost: All clears it", c.gmLvRailFilter(leads).length, 4);
  c.gmLvPickReason(0); c.gmActiveStage = "follow_up";
  t("the filter is for Lost only", c.gmLvRailFilter(leads).length, 4);
  c.gmActiveStage = "perdido"; c.gmLvRailDashHtml("perdido", leads.slice(2));
  t("a reason that is no longer in the list is dropped", c.gmLvRailFilter(leads).length, 4);
}

// ── 6. the files: what gm.js, the Worker and the pages do ───────────────────────
{
  const gm = read("gm.js"), views = read("lead-views.js"), css = read("lead-views.css"), logic = read("lead-views-logic.js"), worker = read("worker/index.js");
  const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  has("gm.js: the toggle row calls gmLvButtonsHtml after the Spreadsheet button", gm, 'gmT("Planilha", "Spreadsheet") + \'</button>\' +\n    (typeof gmLvButtonsHtml === "function" ? gmLvButtonsHtml() : "") +');
  has("gm.js: the list hands over to gmLvListHtml only when a view is chosen", gm, 'if (typeof gmLvActive === "function" && gmLvActive()) { return gmLvListHtml(); }');
  has("gm.js: Rail draws the dashboard", gm, "gmLvRailDashHtml(gmActiveStage, filtered)");
  has("gm.js: Stacked is still drawn by the same code", gm, "html += '<div class=\"gm-stage-section\"' + (i === 0 ? ' data-tour=\"crm-stage-section\"' : '') + '>' +");
  has("gm.js: the stage picker still opens the Lost reason first", gm, 'if (stage === "perdido" && gmDetailLead && gmDetailLead.estagio !== "perdido") { gmLeadOpenLostFlow(gmDetailLead, false); return; }');
  has("gm.js: gmSetStage still creates the project on Closed", gm, 'if (stage === "fechado") { gmPromoteLead(); }');
  has("gm.js: the stage picker still calls gmSetStage", gm, 'onclick="gmSetStage(');
  has("the Worker still takes only stacked or rail for the saved view", worker, "handlePutGmViewMode");
  hasNot("lead-views.js never calls the view mode route", code(views), "view-mode");
  hasNot("lead-views.js never writes a stage itself", code(views), "gmSaveLeadField");
  hasNot("lead-views.js makes no PUT or POST call itself", code(views), 'method: "P');
  t("lead-views.js reads the booking state with GET only", (code(views).match(/gmApi\(/g) || []).length, 1);
  const wrapped = [...code(views).matchAll(/\.style\.[a-zA-Z]+ = [^\n]*/g)].map((m) => m[0].replace(/\/\/.*$/, "").trim());
  t("the only styles code sets at run time: the dragged card's width and position", wrapped.length, 2);
  has("   width of the dragged card", wrapped.join("\n"), ".style.width");
  has("   position of the dragged card", wrapped.join("\n"), ".style.transform");
  t("no style attribute is written", /style\s*=\s*\\?["']|setAttribute\(\s*["']style["']|cssText/.test(code(views)), false);
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => /^[^\s}@]/.test(l) && !/^html:is\(\.bs-ui, \.portal-ui\)/.test(l));
  t("every rule in lead-views.css starts with html:is(.bs-ui, .portal-ui)", bare, []);
  const hex = css.replace(/\/\*[\s\S]*?\*\//g, "").match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  t("lead-views.css defines no color of its own (white only)", hex.filter((h) => h.toLowerCase() !== "#fff"), []);
  t("no transition: all, pure black, outline none, gradient text, vw, vh, scale(0)", /transition:\s*all|#000\b|outline:\s*none|background-clip:\s*text|100vw|[^d]\d+vh\b|scale\(0\)/.test(css), false);
  has("[hidden] is forced to hide in the views", css, "[hidden] { display: none !important; }");
  has("motion respects the reduced motion setting", css, "prefers-reduced-motion: no-preference");
  has("hover only where a pointer can hover", css, "@media (hover: hover)");
  t("no alert, confirm or prompt", /\b(alert|confirm|prompt)\s*\(/.test(code(views) + code(logic)), false);
  t("no long dash or en dash in the three files", /[–—]/.test(views + css + logic), false);
  t("no toISOString for a local date", /toISOString/.test(code(views) + code(logic)), false);
  t("no innerHTML of raw lead text", /innerHTML\s*=\s*[a-z]+\.(cliente|proxima_acao)/.test(views), false);
  for (const page of ["portal.html", "client.html"]) {
    const html = read(page);
    const i = (f) => html.indexOf(f);
    t(page + " loads the logic before the view, both after lead-card-reviews.js", i("lead-card-reviews.js") < i("lead-views-logic.js") && i("lead-views-logic.js") < i("lead-views.js"), true);
    has(page + " loads lead-views.css", html, 'href="lead-views.css?v=');
  }
  const sw = read("sw.js"), hook = read("scripts/pre-commit");
  for (const f of ["lead-views-logic.js", "lead-views.js", "lead-views.css"]) {
    has("sw.js precaches " + f, sw, '"' + f + '"');
    has("pre-commit stamps " + f, hook, " " + f + " ");
  }
  const ver = JSON.parse(read("version.json")).version;
  has("sw.js cache name agrees with version.json", sw, "apex-static-" + ver);
  for (const f of ["gm.js", "lead-views-logic.js", "lead-views.js", "lead-views.css"]) {
    for (const page of ["portal.html", "client.html"]) {
      const m = read(page).match(new RegExp(f.replace(".", "\\.") + "\\?v=(\\d+)"));
      t(page + " stamps " + f, !!m, true);
    }
  }
}

console.log(fails ? "\n" + fails + " FAILED" : "\nall passed");
process.exit(fails ? 1 : 0);
