// Post Scheduler calendar: ONE rule for "is this rhythm slot taken or filled" (owner ruling, Nicole 2026-12-30:
// "both languages should be there for it to be filled"). Written BEFORE the fix.   node scripts/test-social-slot-filled.mjs
// A slot made for ALL accounts is filled only when BOTH language accounts have a post in it. A slot for one language or one
// account is filled by a post on that language or account. The same function decides it for the next open slot
// (NP.nextSlot), the empty slot pills (RH.emptySlots, Month, Week and Queue), the weekly bar (RH.weekProgress) and Suggest.
import vm from "node:vm";
import { t, finish, read } from "./social-scheduler-test-kit.mjs";
import { makeHarness, fakeWorker, fakeItem, ACCOUNTS } from "./social-page-harness.mjs";

const page = read("social-calendar.html");
const code = [...page.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
const between = (s, a, b) => { const i = s.indexOf(a), j = i >= 0 ? s.indexOf(b, i + a.length) : -1; return i >= 0 && j > i ? s.slice(i + a.length, j) : ""; };
const box = {}; vm.createContext(box);
const src = ["SC", "NP", "RH"].map((k) => between(code, "/* " + k + "-LOGIC-START */", "/* " + k + "-LOGIC-END */")).join("\n");
vm.runInContext(src + "\nthis.SC = SC; this.NP = NP; this.RH = RH;", box);
const { SC, NP, RH } = box;

const accounts = ACCOUNTS.map((a) => ({ id: a.id, network: a.network, language: a.language }));
const NOW = Date.parse("2026-12-29T20:46:00Z");   // Tuesday 3:46 PM Eastern
const it = (o) => Object.assign({ id: "x", connection_id: "apex-instagram-en", status: "scheduled", scheduled_local: "2026-12-30 09:00", format: "ig_image", media_ids: [], caption: "c" }, o);
const S = (dow, time, scope, type) => ({ dow, time: time || "09:00", type: type || "any", scope: scope || "all" });
const EN = it({ id: "en1" }), EN_FB = it({ id: "en2", connection_id: "apex-facebook-en" });
const PT = it({ id: "pt1", connection_id: "apex-instagram-pt" });

t("S the one shared function exists", typeof SC.slotStatus, "function");
const st = (slot, items) => SC.slotStatus(slot, "2026-12-30", items, accounts);
t("S all accounts, nothing there: open, nothing filled", [st(S(3), []).filled, st(S(3), []).missing, st(S(3), []).partial], [false, ["en", "pt"], false]);
t("S all accounts, only an English post: OPEN, Portuguese missing", [st(S(3), [EN]).filled, st(S(3), [EN]).missing, st(S(3), [EN]).partial], [false, ["pt"], true]);
t("S all accounts, only a Portuguese post: OPEN, English missing", [st(S(3), [PT]).filled, st(S(3), [PT]).missing], [false, ["en"]]);
t("S all accounts, English on two networks and no Portuguese: still open (two English posts are not both languages)", [st(S(3), [EN, EN_FB]).filled, st(S(3), [EN, EN_FB]).missing], [false, ["pt"]]);
t("S all accounts, both languages: FILLED", [st(S(3), [EN, PT]).filled, st(S(3), [EN, PT]).missing], [true, []]);
t("S a canceled post never counts, a draft does", [st(S(3), [EN, it({ id: "p", connection_id: "apex-instagram-pt", status: "canceled" })]).filled, st(S(3), [EN, it({ id: "p", connection_id: "apex-instagram-pt", status: "draft" })]).filled], [false, true]);
t("S a post at another time does not fill it", st(S(3), [EN, it({ connection_id: "apex-instagram-pt", scheduled_local: "2026-12-30 09:05" })]).filled, false);
t("S a Portuguese slot is filled by a Portuguese post only", [st(S(3, "09:00", "pt"), [EN]).filled, st(S(3, "09:00", "pt"), [EN]).missing, st(S(3, "09:00", "pt"), [PT]).filled], [false, ["pt"], true]);
t("S an English slot is filled by an English post (any network)", [st(S(3, "09:00", "en"), [EN_FB]).filled, st(S(3, "09:00", "en"), [PT]).filled], [true, false]);
t("S a single account slot is filled by a post on that account only", [st(S(3, "09:00", "apex-instagram-pt"), [PT]).filled, st(S(3, "09:00", "apex-instagram-pt"), [it({ connection_id: "apex-facebook-pt" })]).filled, st(S(3, "09:00", "apex-instagram-pt"), [EN]).missing], [true, false, ["apex-instagram-pt"]]);
t("S a post on an account the list does not know fills nothing", st(S(3), [it({ connection_id: "nobody" }), PT]).filled, false);
t("S the old name still answers, with the same rule", [RH.isFilled(S(3), "2026-12-30", [EN], accounts), RH.isFilled(S(3), "2026-12-30", [EN, PT], accounts)], [false, true]);

// next open slot: uses the same rule
const DEF = NP.DEFAULT_SLOTS;
const next = (slots, items, ty) => NP.nextSlot(slots, items, accounts, NOW, ty || "");
t("N with nothing there the next open slot is tomorrow's 9:00 AM", next(DEF, []).local, "2026-12-30 09:00");
t("N tomorrow with only English in it is STILL the next open slot (Portuguese is missing)", next(DEF, [EN]).local, "2026-12-30 09:00");
t("N ... and it says what is missing", next(DEF, [EN]).missing, ["pt"]);
t("N tomorrow with both languages is skipped", next(DEF, [EN, PT]).local, "2026-12-31 09:00");
t("N a Portuguese only slot filled in Portuguese is skipped, an English post does not fill it", [next([S(3, "09:00", "pt")], [PT]).local, next([S(3, "09:00", "pt")], [EN]).local], ["2027-01-06 09:00", "2026-12-30 09:00"]);
t("N a single account slot is skipped once that account has a post", [next([S(3, "09:00", "apex-facebook-en")], [EN_FB]).local, next([S(3, "09:00", "apex-facebook-en")], [EN]).local], ["2027-01-06 09:00", "2026-12-30 09:00"]);
t("N a weekend is skipped (Friday afternoon, next is Monday)", NP.nextSlot(DEF, [], accounts, Date.parse("2027-01-01T20:00:00Z"), "").local, "2027-01-04 09:00");
t("N a slot under 10 minutes ahead is skipped", NP.nextSlot(DEF, [], accounts, Date.parse("2026-12-30T13:55:00Z"), "").local, "2026-12-31 09:00");
t("N exactly 10 minutes ahead is allowed", NP.nextSlot(DEF, [], accounts, Date.parse("2026-12-30T13:50:00Z"), "").local, "2026-12-30 09:00");
t("N no slots gives no suggestion", NP.nextSlot([], [], accounts, NOW, ""), null);
t("N the slot for the content type still wins", NP.nextSlot([S(2, "09:00", "all", "tip"), S(4, "09:00", "all", "reel")], [], accounts, NOW, "reel").local, "2026-12-31 09:00");

// empty slots, same rule
const emp = (slots, items, filter) => RH.emptySlots(slots, items, accounts, "2026-12-29", 3, NOW, filter || "all");
t("E an all slot with only English shows as empty with Portuguese missing", emp([S(3)], [EN]).map((e) => [e.local, e.missing, e.partial]), [["2026-12-30 09:00", ["pt"], true]]);
t("E an all slot with both languages is not shown", emp([S(3)], [EN, PT]).length, 0);
t("E an all slot with nothing is shown, nothing filled (not partial)", emp([S(3)], []).map((e) => [e.missing, e.partial]), [[["en", "pt"], false]]);
t("E filtered to the English account the Portuguese-missing slot is not empty for that view; filtered to Portuguese it is", [emp([S(3)], [EN], "apex-instagram-en").length, emp([S(3)], [EN], "apex-instagram-pt").length], [0, 1]);

// weekly bar, same rule
const wk = (items) => RH.weekProgress(DEF, items, accounts, "2026-12-27");
const wEN = [0, 1, 2, 3, 4].map((i) => it({ id: "e" + i, scheduled_local: "2026-12-" + (28 + i > 31 ? "0" + (28 + i - 31) : 28 + i).toString().replace(/^(\d\d)$/, "$1") + " 09:00" }));
wEN[3].scheduled_local = "2026-12-31 09:00"; wEN[4].scheduled_local = "2027-01-01 09:00"; wEN[0].scheduled_local = "2026-12-28 09:00"; wEN[1].scheduled_local = "2026-12-29 09:00"; wEN[2].scheduled_local = "2026-12-30 09:00";
const onlyEn = wk(wEN);
t("W five days with only English posts: 0 of 5 filled, 0 percent (the bar no longer reads 100)", [onlyEn.total, onlyEn.filled, onlyEn.pct], [5, 0, 0]);
t("W ... and all five are listed as empty, each says Portuguese missing", onlyEn.empty.map((e) => e.missing.join("+")), ["pt", "pt", "pt", "pt", "pt"]);
const both = wEN.concat(wEN.map((e, i) => it({ id: "p" + i, connection_id: "apex-instagram-pt", scheduled_local: e.scheduled_local })));
t("W both languages on all five days: 5 of 5, 100 percent", [wk(both).filled, wk(both).pct], [5, 100]);
const mixed = wEN.concat([it({ id: "p0", connection_id: "apex-instagram-pt", scheduled_local: "2026-12-28 09:00" }), it({ id: "p1", connection_id: "apex-instagram-pt", scheduled_local: "2026-12-29 09:00" })]);
t("W two days with both languages and three with only English: 2 of 5, 40 percent", [wk(mixed).filled, wk(mixed).pct], [2, 40]);
t("W single language slots count by their own rule (an English slot and a Portuguese slot, one English post)", [RH.weekProgress([S(1, "09:00", "en"), S(2, "09:00", "pt")], [it({ scheduled_local: "2026-12-28 09:00" })], accounts, "2026-12-27").filled], [1]);
t("W no slots: nothing to measure (null, never 100)", RH.weekProgress([], [], accounts, "2026-12-27").pct, null);

// Suggest and "Put in next free slot": a slot missing Portuguese is offered to a Portuguese draft only
const draft = (id, conn) => ({ id, connection_id: conn, status: "draft", format: "ig_image", media_ids: ["m"] });
const holes = emp([S(3)], [EN]);
t("G Suggest offers a slot missing Portuguese to the Portuguese draft, not the English one", RH.suggest(holes, [draft("d_en", "apex-facebook-en"), draft("d_pt", "apex-facebook-pt")], accounts, 5).map((s) => s.draft.id), ["d_pt"]);
t("G ... and to no one if only an English draft exists", RH.suggest(holes, [draft("d_en", "apex-facebook-en")], accounts, 5).length, 0);
t("G a slot with nothing in it takes either language", RH.suggest(emp([S(3)], []), [draft("d_en", "apex-facebook-en")], accounts, 5).map((s) => s.draft.id), ["d_en"]);
t("G Put in next free slot (the picked draft, allowAll) follows the same rule", RH.suggest(holes, [draft("d_pt", "apex-facebook-pt")], accounts, 1, true).map((s) => s.draft.id), ["d_pt"]);

// the page uses the shared function in every place (no second copy of the rule)
const rhSrc = between(code, "/* RH-LOGIC-START */", "/* RH-LOGIC-END */"), npSrc = between(code, "/* NP-LOGIC-START */", "/* NP-LOGIC-END */");
t("P nextSlot and the rhythm rules both call SC.slotStatus and keep no list of taken times of their own", [/SC\.slotStatus\(/.test(npSrc), /SC\.slotStatus\(/.test(rhSrc), /taken/.test(npSrc), /function takenSlots/.test(code)], [true, true, false, false]);
t("P the pills say which language is missing, in both languages", [/Portuguese missing/.test(code) || /\bmissing\b/.test(code), /faltando|faltam|falta/.test(code)], [true, true]);

// the page, run for real: the pills and the bar use the rule
const MEDIA = [{ id: "mA", kind: "image", mime: "image/jpeg", bytes: 4000, width: 1080, height: 1350, alt_text: null, check_state: "ok" }];
const store = (items) => ({ items, media: MEDIA, saved: [], extra: { youtube_accounts: [], youtube_plans: [], rhythm: { saved: false, slots: [] }, focus: "instagram", stats: {} } });
const startPage = async (items) => { const h = makeHarness({ server: fakeWorker(store(items)), now: NOW }); await h.start(); return h; };
const cellOf = (h, d) => h.one('.cgrid-cell[data-date="' + d + '"]');
{
    const h = await startPage([fakeItem({ id: "e1", status: "draft", scheduled_local: "2026-12-30 09:00" })]);
    t("M Month: a day with only an English post still shows an empty pill that says Portuguese missing", cellOf(h, "2026-12-30").querySelectorAll(".slot-chip").map((n) => h.text(n)), ["Empty slot 9:00 AM (Portuguese missing)"]);
    t("M the bar counts it as not filled (0 of 5, not 100 percent)", [h.text(h.doc.byId.progressBox).includes("This week: 0 of 5 slots filled (0%)"), h.text(h.doc.byId.progressBox).includes("Portuguese missing")], [true, true]);
    h.setLang("pt");
    t("M in Portuguese the pill says it in Portuguese", h.text(cellOf(h, "2026-12-30").querySelector(".slot-chip")).includes("português faltando"), true);
    h.setLang("en");
    await h.click(h.doc.byId.viewSeg.children[1]);
    t("M Week: the card says Portuguese missing", h.all(".wk-col .slot-card").some((n) => h.text(n).includes("Portuguese missing")), true);
}
{
    const h = await startPage([fakeItem({ id: "e1", status: "draft", scheduled_local: "2026-12-30 09:00" }), fakeItem({ id: "p1", connection_id: "apex-instagram-pt", status: "draft", scheduled_local: "2026-12-30 09:00" })]);
    t("M with both languages in it the pill is gone and the bar counts it", [cellOf(h, "2026-12-30").querySelectorAll(".slot-chip").length, h.text(h.doc.byId.progressBox).includes("This week: 1 of 5 slots filled (20%)")], [0, true]);
}
// Q2: Month cells under 1100 px show only marks (no times, no titles); 1100 px and wider is unchanged
const css = (page.match(/<style>([\s\S]*?)<\/style>/) || [, ""])[1].replace(/\/\*[\s\S]*?\*\//g, "");
const narrow = (css.match(/@media \(max-width: 1099px\) \{([\s\S]*?)\n    \}/) || [, ""])[1];
t("Q2 under 1100 px the Month cell hides the time and the title and keeps the logo and the dot", [/\.pc \.pc-time, #calHost \.cgrid-cell \.pc \.px \{ display: none/.test(narrow), /\.mk-logo \{ height: 12px/.test(narrow), /slot-chip \{[^}]*border-radius: 50%/.test(narrow)], [true, true, true]);
t("Q2 the rules sit only inside the under 1100 px query (nothing outside it hides the time)", /\.pc-time/.test(css.replace(narrow, "")), false);
finish();
