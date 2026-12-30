// Post Scheduler calendar page, Phase 1 (the page shell): Month, Week and Queue views, drag and drop with Undo,
// the "Approve moved posts" bar, status words and colors, English and Portuguese, phone layout, the real header
// and logo, and Nicole's polish rules (brief 2026-12-29). Written BEFORE the page change.
//   node scripts/test-social-calendar-views.mjs
// The pure rules live in the page between /* SC-LOGIC-START */ and /* SC-LOGIC-END */ so they run here in a vm.
import vm from "node:vm";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { t, finish, read, here } from "./social-scheduler-test-kit.mjs";

const page = read("social-calendar.html");
const styles = (page.match(/<style>([\s\S]*?)<\/style>/) || [, ""])[1].replace(/\/\*[\s\S]*?\*\//g, "");
const scripts = [...page.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const code = scripts.join("\n");
const markup = page.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style>[\s\S]*?<\/style>/, "");
const between = (s, a, b) => { const i = s.indexOf(a), j = i >= 0 ? s.indexOf(b, i + a.length) : -1; return i >= 0 && j > i ? s.slice(i + a.length, j) : ""; };

// ---------------------------------------------------------------------------------------------------------
// 1. The three views and the controls around them
// ---------------------------------------------------------------------------------------------------------
for (const v of ["month", "week", "queue"]) { t("a view button exists for " + v, new RegExp('data-view="' + v + '"').test(page) || new RegExp("['\"]" + v + "['\"]").test(code), true); }
t("view words in both languages: Month/Mês, Week/Semana, Queue/Fila", ["Month", "Mês", "Week", "Semana", "Queue", "Fila"].every((w) => page.includes(w)), true);
t("a render function exists for each view", [/function renderMonth\b/, /function renderWeek\b/, /function renderQueue\b/].map((r) => r.test(code)), [true, true, true]);
t("the month view still uses the shared month grid", /CalendarGrid\.renderCalendar/.test(code), true);
t("the page keeps a Today button", /id="todayBtn"|todayBtn/.test(page), true);
t("filter by account select", /id="acctFilter"/.test(page) || /acctFilter/.test(code), true);
t("New post button stays", /id="newPostBtn"/.test(page), true);
t("week and month and queue move with Previous and Next (a week step too)", [/shiftWeek|shiftBy/.test(code), /prevMonth/.test(page)], [true, true]);

// ---------------------------------------------------------------------------------------------------------
// 2. Real Apex header and logo (the real file, never redrawn or inlined)
// ---------------------------------------------------------------------------------------------------------
t("the header carries the Apex logo from the app's own assets", /<header id="appHeader">[\s\S]*?<img[^>]+src="assets\/apex-logo-plain\.png[^"]*"[^>]*>/.test(page), true);
t("the logo image has alt text Apex", /<img[^>]+class="hdr-logo"[^>]*alt="Apex"|<img[^>]+alt="Apex"[^>]*class="hdr-logo"/.test(page), true);
t("no inlined base64 picture in the page", /data:image\/[a-z]+;base64/.test(page), false);
const logoMd5 = (f) => (existsSync(here(f)) ? createHash("md5").update(readFileSync(here(f))).digest("hex") : "missing");
t("the logo file is the approved mockup logo (same bytes)", logoMd5("assets/apex-logo-plain.png"), "78b8192a81bb70486abb7a352b91a60b");
t("the header keeps the language button and Sign out", [/apexNavToggleLang\(\)/.test(page), /handleSignOut\(\)/.test(page)], [true, true]);
t("the header is the dark app header", /#appHeader\s*\{[^}]*background:\s*var\(--header\)/.test(styles), true);

// ---------------------------------------------------------------------------------------------------------
// 3. The pure rules (run in a vm)
// ---------------------------------------------------------------------------------------------------------
const logicSrc = between(code, "/* SC-LOGIC-START */", "/* SC-LOGIC-END */");
t("the logic block exists", logicSrc.length > 500, true);
const box = {}; vm.createContext(box);
let SC = null;
try { vm.runInContext(logicSrc + "\nthis.SC = SC;", box); SC = box.SC; } catch (e) { SC = null; }
t("the logic block runs on its own (no page, no network)", !!SC, true);
if (SC) {
    const NOW = Date.parse("2026-12-29T20:46:00Z");   // 3:46 PM Eastern, Tuesday Dec 29
    const item = (o) => Object.assign({ id: "a", connection_id: "c1", status: "scheduled", scheduled_local: "2026-12-30 10:15", scheduled_for_ms: Date.parse("2026-12-30T15:15:00Z"), approved_by: "alice@x.test", media_ids: [], caption: "Hello" }, o);

    // status words and keys
    const keys = ["draft", "needs", "scheduled", "posting", "posted", "held", "failed", "notsent", "unknown"];
    t("nine status keys, as in the mockup", Object.keys(SC.STATUS_WORDS).filter((k) => keys.includes(k)).sort(), keys.slice().sort());
    t("every status has an English and a Portuguese word and a plain meaning", keys.every((k) => SC.STATUS_WORDS[k].length >= 4 && SC.STATUS_WORDS[k].every((w) => typeof w === "string" && w.length > 2)), true);
    t("the brief's status words are used", [SC.STATUS_WORDS.draft[1], SC.STATUS_WORDS.scheduled[1], SC.STATUS_WORDS.posting[1], SC.STATUS_WORDS.posted[1], SC.STATUS_WORDS.held[1], SC.STATUS_WORDS.unknown[1], SC.STATUS_WORDS.notsent[1]], ["Draft", "Scheduled", "Posting", "Posted", "Held", "Unknown outcome", "Did not send"]);
    t("Portuguese words are real Portuguese", [SC.STATUS_WORDS.draft[0], SC.STATUS_WORDS.scheduled[0], SC.STATUS_WORDS.posted[0], SC.STATUS_WORDS.unknown[0]], ["Rascunho", "Agendado", "Publicado", "Resultado desconhecido"]);
    t("scheduled stays scheduled", SC.statusKey(item({}), []), "scheduled");
    t("a draft is a draft", SC.statusKey(item({ status: "draft", approved_by: null }), []), "draft");
    t("a moved draft needs your approval", SC.statusKey(item({ id: "m1", status: "draft", approved_by: null }), ["m1"]), "needs");
    t("preparing, publishing and retry show as posting", ["preparing", "publishing", "retry"].map((s) => SC.statusKey(item({ status: s }), [])), ["posting", "posting", "posting"]);
    t("published is posted", SC.statusKey(item({ status: "published" }), []), "posted");
    t("failed with too_late and canceled show as did not send", [SC.statusKey(item({ status: "failed", error_code: "too_late" }), []), SC.statusKey(item({ status: "canceled" }), [])], ["notsent", "notsent"]);
    t("failed for another reason stays failed, held stays held, unknown stays unknown", [SC.statusKey(item({ status: "failed", error_code: "meta_rejected" }), []), SC.statusKey(item({ status: "held" }), []), SC.statusKey(item({ status: "unknown" }), [])], ["failed", "held", "unknown"]);

    // who can be moved
    t("draft, scheduled, held and failed can be moved", ["draft", "scheduled", "held", "failed"].map((s) => SC.isMovable(item({ status: s }))), [true, true, true, true]);
    t("posted, posting, unknown, retry and canceled can NOT be moved", ["published", "preparing", "publishing", "retry", "unknown", "canceled"].map((s) => SC.isMovable(item({ status: s }))), [false, false, false, false, false, false]);
    t("a post with no date cannot be dragged", SC.isMovable(item({ status: "draft", scheduled_local: null })), false);

    // Eastern time helper
    t("Eastern clock text from a time stamp", SC.easternLocal(NOW), "2026-12-29 15:46");
    t("Eastern clock text across the date line", SC.easternLocal(Date.parse("2026-12-30T03:30:00Z")), "2026-12-29 22:30");
    t("12 hour words with AM or PM", [SC.time12("2026-12-30 10:15"), SC.time12("2026-12-30 00:05"), SC.time12("2026-12-30 12:00"), SC.time12("2026-12-30 17:45")], ["10:15 AM", "12:05 AM", "12:00 PM", "5:45 PM"]);

    // planMove: only an update, never an approval
    const ok = SC.planMove(item({}), "2026-12-31", NOW);
    t("a drop keeps the time and changes the day", [ok.ok, ok.body.scheduled_local, ok.body.item_id], [true, "2026-12-31 10:15", "a"]);
    t("the move sends only item_id and scheduled_local", Object.keys(ok.body).sort(), ["item_id", "scheduled_local"]);
    t("moving an approved post tells the owner it needs approval again", [ok.needsApproval, ok.undo.scheduled_local], [true, "2026-12-30 10:15"]);
    const dr = SC.planMove(item({ status: "draft", approved_by: null }), "2026-12-31", NOW);
    t("moving a plain draft does not ask for approval", [dr.ok, dr.needsApproval], [true, false]);
    const past = SC.planMove(item({}), "2026-12-28", NOW);
    t("a day in the past is refused with words in both languages", [past.ok, past.code, typeof past.pt, typeof past.en], [false, "too_soon", "string", "string"]);
    const soon = SC.planMove(item({ scheduled_local: "2026-12-28 15:50" }), "2026-12-29", NOW);   // 3:50 PM today is 4 minutes ahead
    t("a time less than 10 minutes ahead is refused", [soon.ok, soon.code], [false, "too_soon"]);
    const later = SC.planMove(item({ scheduled_local: "2026-12-28 16:30" }), "2026-12-29", NOW);
    t("later today is fine when it is more than 10 minutes ahead", later.ok, true);
    t("moving to the same day does nothing", SC.planMove(item({}), "2026-12-30", NOW).code, "same");
    t("a posted post is refused", SC.planMove(item({ status: "published" }), "2026-12-31", NOW).code, "not_movable");
    t("a post that is posting right now is refused", SC.planMove(item({ status: "publishing" }), "2026-12-31", NOW).code, "not_movable");
    t("a new time can be chosen too (the Move box)", SC.planMove(item({}), "2026-12-31", NOW, "14:30").body.scheduled_local, "2026-12-31 14:30");
    t("a bad date text is refused", SC.planMove(item({}), "tomorrow", NOW).ok, false);
    t("a bad time text is refused", SC.planMove(item({}), "2026-12-31", NOW, "25:99").ok, false);

    // the approve bar
    const list = [item({ id: "x1", status: "draft", approved_by: null }), item({ id: "x2", status: "draft", approved_by: null }), item({ id: "x3", status: "scheduled" }), item({ id: "x4", status: "draft", approved_by: null })];
    t("approve moved posts lists only moved drafts", SC.planApprove(list, ["x1", "x3", "x9"]), ["x1"]);
    t("approve moved posts is empty when nothing was moved", SC.planApprove(list, []), []);
    t("a moved post that is already scheduled is not approved twice", SC.planApprove([item({ id: "z", status: "scheduled" })], ["z"]), []);
    t("moved ids are kept clean (only known ids)", SC.cleanMoved(["x1", "", null, "a b", "x1", "ok-2"]), ["x1", "ok-2"]);

    // week and queue helpers
    t("a week runs Sunday to Saturday", SC.weekDates("2026-12-29"), ["2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    t("a week that crosses a month needs both months loaded", SC.monthsOf(SC.weekDates("2026-12-29")), ["2026-12", "2027-01"]);
    t("a week inside one month needs one month", SC.monthsOf(SC.weekDates("2026-12-15")), ["2026-12"]);
    t("shifting a date by days is calendar based (no clock change slip)", [SC.addDays("2026-11-01", 1), SC.addDays("2027-03-14", 1), SC.addDays("2026-12-31", 1)], ["2026-11-02", "2027-03-15", "2027-01-01"]);
    const q = SC.queueGroups([item({ id: "q1", scheduled_local: "2026-12-31 09:00" }), item({ id: "q2", scheduled_local: "2026-12-30 16:30" }), item({ id: "q3", scheduled_local: "2026-12-30 09:00" }), item({ id: "old", scheduled_local: "2026-12-20 09:00" })], "2026-12-29");
    t("the queue groups upcoming posts by day, earliest first", q.map((g) => [g.date, g.items.map((i) => i.id)]), [["2026-12-30", ["q3", "q2"]], ["2026-12-31", ["q1"]]]);
    t("the queue leaves out days before today", q.every((g) => g.date >= "2026-12-29"), true);
    t("the account filter keeps only that account", SC.filterItems([item({ id: "f1", connection_id: "c1" }), item({ id: "f2", connection_id: "c2" })], "c2").map((i) => i.id), ["f2"]);
    t("the filter 'all' keeps everything", SC.filterItems([item({ id: "f1" }), item({ id: "f2", connection_id: "c2" })], "all").length, 2);
}

// ---------------------------------------------------------------------------------------------------------
// 4. Drag and drop, Undo, and the approve bar (wiring)
// ---------------------------------------------------------------------------------------------------------
t("drag handlers: dragstart, dragover, drop", [/addEventListener\("dragstart"/, /addEventListener\("dragover"/, /addEventListener\("drop"/].map((r) => r.test(code)), [true, true, true]);
t("movable posts are marked draggable", /draggable/.test(code), true);
t("a drop target highlights while a post is over it", /\bdov\b/.test(code) && /\.dov\b/.test(styles), true);
t("a move calls the existing update route", /\/api\/bs\/social\/posts\/update/.test(code), true);
const moveFn = between(code, "function moveItem(", "\n    function ");
t("the move function exists and never calls the schedule (approval) route", [moveFn.length > 100, /posts\/schedule/.test(moveFn)], [true, false]);
const undoFn = between(code, "function undoMove(", "\n    function ");
t("Undo exists, moves the post back with the update route and never approves", [undoFn.length > 50, /posts\/update|moveRaw|sendMove/.test(undoFn), /posts\/schedule/.test(undoFn)], [true, true, false]);
t("an Undo button is shown after a move, in both languages", [/Desfazer/.test(code), /Undo/.test(code)], [true, true]);
t("the toast is a live region", /id="toast"[^>]*aria-live|aria-live[^>]*id="toast"/.test(page), true);
t("Approve moved posts, in both languages", [/Approve moved posts/.test(code), /Aprovar posts movidos/.test(code)], [true, true]);
// Review fix F1-F7 (2026-12-29): approveMoved became openReview (shows the words) + confirmReview (the approval, one call per post).
const approveFn = between(code, "function confirmReview(", "\n    function ") + between(code, "function scheduleOne(", "\n    function ");
t("the approve bar is the only mover of many posts to scheduled, one press per post through the schedule route", [approveFn.length > 80, /posts\/schedule/.test(approveFn), /item_id/.test(approveFn)], [true, true, true]);
t("the approve bar only shows when there is something to approve", /movedDrafts|planApprove/.test(code) && /\.length\s*(>|>=)\s*0|if\s*\(\s*!?\s*\w*[mM]oved\w*\.length|mc\s*>|n\s*>\s*0|count\s*>\s*0/.test(code), true);
t("moved ids survive a reload in this tab only (sessionStorage, ids only)", [/sessionStorage\.setItem\("apex_sc_moved"/.test(code)], [true]);
t("a post that is posting, posted or unknown is never draggable", /isMovable/.test(code), true);
t("moves refuse a time under 10 minutes ahead in words", [/menos de 10 minutos|10 minutos/.test(code), /10 minutes/.test(code)], [true, true]);
t("on a phone every post has a Move button instead of a drag", [/Mover/.test(code), /\bMove\b/.test(code)], [true, true]);
t("the queue has a drop target per day header", /qh/.test(code), true);

// ---------------------------------------------------------------------------------------------------------
// 5. Status colors and the legend
// ---------------------------------------------------------------------------------------------------------
for (const c of ["st-draft", "st-needs", "st-scheduled", "st-posting", "st-posted", "st-held", "st-failed", "st-notsent", "st-unknown"]) { t("status dot style " + c, new RegExp("\\." + c + "\\b").test(styles), true); }
t("a legend explains the dots", /What the dots mean/.test(code) && /O que os pontos significam/.test(code), true);
t("unknown outcome keeps its plain warning words", /Check the (network|account)|Confira na (rede|conta)/.test(code) || /could not confirm/i.test(code), true);
t("the dot is never the only sign: the status word is always written next to it", /status-chip|chipst/.test(code), true);

// ---------------------------------------------------------------------------------------------------------
// 6. Polish rules (Nicole 2026-12-29)
// ---------------------------------------------------------------------------------------------------------
const rule = (sel) => { const m = styles.match(new RegExp(sel.replace(/[.#]/g, "\\$&") + "\\s*\\{([^}]*)\\}")); return m ? m[1] : ""; };
t("gold buttons are gold outlined pills, not black blocks", [/border:\s*1\.5px solid var\(--gold\)|border-color:\s*var\(--gold\)/.test(rule(".btn-gold")), /background:\s*var\(--text\)|background:\s*#1/.test(rule(".btn-gold"))], [true, false]);
t("the selected view button is gold outlined, not black", [/var\(--gold\)/.test(rule(".seg button.on")), /background:\s*var\(--text\)|background:\s*#1/.test(rule(".seg button.on"))], [true, false]);
t("pills are round (999px)", /border-radius:\s*999px/.test(rule(".btn-gold")) && /border-radius:\s*999px/.test(rule(".btn-line")), true);
t("labels are sentence case: the only uppercase text style is the role badge", [...styles.matchAll(/([^{}]+)\{[^}]*text-transform:\s*uppercase/g)].map((m) => m[1].trim()).filter((s) => !/\.role-badge|cgrid-day-header|cgrid-mini-dow/.test(s)), []);
t("no demo controls, no sample data words, no mockup words on the page", /Demo switches|Reset sample|sample data|mockup|Chaves da demonstra/i.test(page), false);
t("nothing floats over a window except the dialog overlay and the Undo toast", [...styles.matchAll(/([^{}]+)\{[^}]*position:\s*fixed/g)].map((m) => m[1].trim()).sort(), [".modal-overlay", ".toast"].sort());
t("generous spacing: the page gap is at least 18px and the card padding at least 18px", [Number((rule(".page-wrap").match(/gap:\s*(\d+)px/) || [])[1]) >= 18, Number((rule(".sc-card").match(/padding:\s*(\d+)px/) || [])[1]) >= 18], [true, true]);
t("the page keeps the app's own font (Inter) and tokens", [/font-family:\s*'Inter'/.test(styles), /--gold:\s*#C9A43A/i.test(styles)], [true, true]);
t("a red banner when automatic publishing is off", [/id="offBar"/.test(page), /\.off-bar\s*\{[^}]*var\(--red/.test(styles)], [true, true]);
t("the banner says it in both languages", [/Automatic publishing is switched off/.test(page), /publicação automática está desligada/i.test(page)], [true, true]);
t("tap targets are at least 44px on buttons", /min-height:\s*44px/.test(rule(".btn-gold")) && /min-height:\s*44px/.test(rule(".btn-line")), true);

// ---------------------------------------------------------------------------------------------------------
// 7. Phone layout
// ---------------------------------------------------------------------------------------------------------
t("a phone layout rule exists (768px)", /@media\s*\(max-width:\s*768px\)/.test(styles), true);
t("on a phone the Week view is not offered and Queue is first", [/\.seg button\[data-view="week"\]/.test(styles) || /isMobile\(\)/.test(code), /queue/.test(code)], [true, true]);
t("a window resize across 768px redraws the page", /onBreakpointCross/.test(code), true);
t("the sheet on a phone slides up from the bottom (existing rule kept)", /align-items:\s*flex-end/.test(styles), true);
t("no horizontal scroll on a phone: the page never sets a width wider than the screen", /overflow-x:\s*hidden|min-width:\s*0/.test(styles), true);

// ---------------------------------------------------------------------------------------------------------
// 8. Needs you (kept), and the rules that must not move
// ---------------------------------------------------------------------------------------------------------
t("the Needs you bar shows a count and opens a list", [/needsOpen|Open list|Abrir lista/.test(code), /Needs you/.test(code), /Precisa de você/.test(code)], [true, true, true]);
t("every time is Eastern and 12 hour (AM or PM, ET)", [/ ET/.test(code), /AM|PM/.test(code)], [true, true]);
t("accounts show network and language (IG EN style tag)", /acctTag/.test(code), true);
t("the English and Portuguese button still redraws every word", /apex:langchange/.test(code), true);
t("the posting switch per account and the New post sheet are kept (Phase 2 rebuilds the sheet)", [/posts\/account/.test(code), /function openSheet\(/.test(code), /function saveSheet\(/.test(code)], [true, true, true]);
// 2026-12-29: Nicole moved the scope, Phase 3 was built in the same run. The line that said "Phase 2 and 3 are NOT started" now says what Phase 3 added.
t("Phase 3 is built: a rhythm editor, a focus setting and performance stars (tested in test-social-rhythm-and-insight)", [/rhythm|ritmo/i.test(code.replace(/\/\*[\s\S]*?\*\//g, "")), /focus channel|canal de foco/i.test(code), /\\u2605|\u2605/.test(code)], [true, true, true]);
finish();
