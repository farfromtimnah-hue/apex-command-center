// Post Scheduler, Phase 3: the rhythm (slots), empty slots on the calendar, Suggest, the Drafts tray, the weekly progress bar,
// performance stars from the stats tables that already exist, and the focus setting (Instagram, both accounts, by default).
// Written BEFORE the Worker and page change.   node scripts/test-social-rhythm-and-insight.mjs
// Part A: the Worker (real in memory SQLite, real migrations). Part B: the pure rules (vm). Part C: the page, run for real.
import vm from "node:vm";
import { existsSync } from "node:fs";
import { t, finish, read, here, makeEnv, call, enable, upload, jpegBytes, one, rows, T0, HOUR, localOf } from "./social-scheduler-test-kit.mjs";
import { makeHarness, fakeWorker, fakeItem, ACCOUNTS } from "./social-page-harness.mjs";

const page = read("social-calendar.html");
const styles = (page.match(/<style>([\s\S]*?)<\/style>/) || [, ""])[1].replace(/\/\*[\s\S]*?\*\//g, "");
const code = [...page.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
const between = (s, a, b) => { const i = s.indexOf(a), j = i >= 0 ? s.indexOf(b, i + a.length) : -1; return i >= 0 && j > i ? s.slice(i + a.length, j) : ""; };

// ---------------------------------------------------------------------------------------------------------
// A. The Worker
// ---------------------------------------------------------------------------------------------------------
const mig = existsSync(here("migrations/social_scheduler_rhythm.sql")) ? read("migrations/social_scheduler_rhythm.sql") : "";
const migCode = mig.replace(/--.*$/gm, "");
t("A the rhythm migration is its own new file, additive only", [/CREATE TABLE IF NOT EXISTS sched_rhythm_slot/.test(migCode), /CREATE TABLE IF NOT EXISTS sched_setting/.test(migCode), /\b(ALTER|DROP|DELETE|UPDATE|INSERT)\b/i.test(migCode)], [true, true, false]);
t("A it says it is not applied", [/NOT applied/.test(mig), /Nicole says yes/.test(mig)], [true, true]);
const reg = JSON.parse(read("data/deletion-registry-v1.json")).tables;
t("A both new tables are in the business deletion registry", [reg.sched_rhythm_slot, reg.sched_setting], [{ action: "delete", where: "business_id = ?1", order: 50 }, { action: "delete", where: "business_id = ?1", order: 50 }]);
t("A the old migration files were not edited to hold the new tables", [/sched_rhythm_slot|sched_setting/.test(read("migrations/social_scheduler.sql")), /sched_rhythm_slot|sched_setting/.test(read("migrations/social_scheduler_post_window.sql"))], [false, false]);
t("A the Worker entry routes the two new actions", /\(update\|schedule\|cancel\|duplicate\|mark-posted\|retry-now\|account\|rhythm\|focus\)/.test(read("worker/index.js")), true);

const B = { businessOf: () => "bizB" };
{
    const env = makeEnv();
    const l0 = (await call(env, "list", { query: { month: "2026-12" } })).json;
    t("A nothing saved yet: no slots (the page uses Monday to Friday 9:00 AM) and the focus is Instagram", [l0.rhythm, l0.focus], [{ saved: false, slots: [] }, "instagram"]);
    const slots = [{ dow: 1, time: "09:00", type: "clip", scope: "all" }, { dow: 2, time: "09:00", type: "tip", scope: "en" }, { dow: 3, time: "14:30", type: "carousel", scope: "apex-instagram-pt" }, { dow: 4, time: "09:00", type: "reel", scope: "pt" }, { dow: 5, time: "09:00", type: "any", scope: "all" }];
    const items0 = rows(env, "SELECT * FROM sched_item");
    const s1 = await call(env, "rhythm", { body: { slots } });
    t("A saving a rhythm answers with the slots and the person who saved it is logged", [s1.status, s1.json.slots.length, rows(env, "SELECT actor FROM sched_log WHERE event = 'rhythm'").length], [200, 5, 1]);
    const l1 = (await call(env, "list", { query: { month: "2026-12" } })).json;
    t("A the list returns them in day and time order", [l1.rhythm.saved, l1.rhythm.slots.map((s) => [s.dow, s.time, s.type, s.scope])], [true, [[1, "09:00", "clip", "all"], [2, "09:00", "tip", "en"], [3, "14:30", "carousel", "apex-instagram-pt"], [4, "09:00", "reel", "pt"], [5, "09:00", "any", "all"]]]);
    t("A saving a rhythm touches no post at all (it only makes empty slots)", JSON.stringify(rows(env, "SELECT * FROM sched_item")), JSON.stringify(items0));
    const s2 = await call(env, "rhythm", { body: { slots: [{ dow: 6, time: "10:00", type: "any", scope: "all" }] } });
    t("A a second save replaces the first", [s2.status, rows(env, "SELECT dow FROM sched_rhythm_slot").map((r) => r.dow)], [200, [6]]);
    const keep = rows(env, "SELECT * FROM sched_rhythm_slot");
    const refuse = async (body, label) => { const r = await call(env, "rhythm", { body }); t("A refused: " + label + " (and the saved rhythm is untouched)", [r.status, JSON.stringify(rows(env, "SELECT * FROM sched_rhythm_slot")) === JSON.stringify(keep)], [400, true]); };
    await refuse({ slots: [{ dow: 7, time: "09:00", type: "any", scope: "all" }] }, "day 7");
    await refuse({ slots: [{ dow: -1, time: "09:00", type: "any", scope: "all" }] }, "day -1");
    await refuse({ slots: [{ dow: 1, time: "25:00", type: "any", scope: "all" }] }, "time 25:00");
    await refuse({ slots: [{ dow: 1, time: "9:00", type: "any", scope: "all" }] }, "time without a leading zero");
    await refuse({ slots: [{ dow: 1, time: "09:00", type: "story", scope: "all" }] }, "an unknown type");
    await refuse({ slots: [{ dow: 1, time: "09:00", type: "any", scope: "nobody" }] }, "an account that does not exist");
    await refuse({ slots: [{ dow: 1, time: "09:00", type: "any", scope: "apex-youtube-en" }] }, "a YouTube account (slots are for the posting accounts)");
    await refuse({ slots: Array.from({ length: 36 }, () => ({ dow: 1, time: "09:00", type: "any", scope: "all" })) }, "36 slots");
    await refuse({ slots: "no" }, "slots that are not a list");
    await refuse({}, "no slots");
    await refuse({ slots: [null] }, "a slot that is null");
    const empty = await call(env, "rhythm", { body: { slots: [] } });
    t("A an empty list is allowed and means no slots at all (the person turned them all off)", [empty.status, rows(env, "SELECT * FROM sched_rhythm_slot").length, (await call(env, "list", { query: { month: "2026-12" } })).json.rhythm], [200, 0, { saved: true, slots: [] }]);
    const f1 = await call(env, "focus", { body: { focus: "apex-instagram-en" } });
    t("A the focus can be one account", [f1.status, (await call(env, "list", { query: { month: "2026-12" } })).json.focus], [200, "apex-instagram-en"]);
    const f2 = await call(env, "focus", { body: { focus: "instagram" } });
    t("A or Instagram, both accounts", [f2.status, (await call(env, "list", { query: { month: "2026-12" } })).json.focus], [200, "instagram"]);
    t("A an unknown focus, a YouTube account and a missing focus are refused", [(await call(env, "focus", { body: { focus: "x" } })).status, (await call(env, "focus", { body: { focus: "apex-youtube-en" } })).status, (await call(env, "focus", { body: {} })).status], [400, 400, 400]);
    t("A the other business sees no slots and the default focus", (await call(env, "list", { query: { month: "2026-12" }, deps: B })).json.focus, "instagram");
    await call(env, "rhythm", { body: { slots: slots } });
    const lb = (await call(env, "list", { query: { month: "2026-12" }, deps: B })).json;
    t("A another business never sees the rhythm of this one", lb.rhythm, { saved: false, slots: [] });
    const rb = await call(env, "rhythm", { body: { slots: [{ dow: 1, time: "09:00", type: "any", scope: "apex-instagram-en" }] }, deps: B });
    t("A another business cannot use this business's accounts in its slots", rb.status, 400);
    t("A a client (not staff) and a visitor cannot change the rhythm or the focus", [(await call(env, "rhythm", { user: "owner@x.test", body: { slots: [] } })).status, (await call(env, "focus", { user: null, body: { focus: "instagram" } })).status], [403, 401]);
}
{
    // stars: the numbers that the Social page already collects
    const env = makeEnv();
    const mk = async (conn, local) => { const c = await call(env, "create", { body: { title: "t", scheduled_local: local, items: [{ connection_id: conn, format: "fb_post", caption: "c " + local, media_ids: [], alt_texts: [] }] } }); return c.json.items[0].id; };
    const iA = await mk("apex-instagram-en", "2026-12-22 09:00"), iB = await mk("apex-instagram-en", "2026-12-23 09:00"), iC = await mk("apex-facebook-en", "2026-12-24 09:00"), iD = await mk("apex-instagram-pt", "2026-12-25 09:00"), iE = await mk("apex-instagram-en", "2026-12-26 09:00");
    for (const [id, conn, pid] of [[iA, "apex-instagram-en", "ig-1"], [iB, "apex-instagram-en", "ig-2"], [iC, "apex-facebook-en", "fb-1"], [iD, "apex-instagram-pt", "ig-3"]]) { env.raw.prepare("UPDATE sched_item SET status = 'published', platform_post_id = ? WHERE id = ?").run(pid, id); env.raw.prepare("INSERT INTO social_post (id, business_id, connection_id, platform_post_id, type, published_at, first_words) VALUES (?, 'apex', ?, ?, 'post', '2026-12-22T14:00:00Z', 'x')").run("sp-" + pid, conn, pid); }
    env.raw.prepare("UPDATE sched_item SET status = 'published', platform_post_id = 'ig-9' WHERE id = ?").run(iE);   // published, no numbers yet
    const metric = (pid, metric, day, value, source) => env.raw.prepare("INSERT INTO social_post_metric (business_id, post_id, metric, part, day, value, source, fetched_at) VALUES ('apex', ?, ?, '', ?, ?, ?, '2026-12-28T10:00:00Z')").run("sp-" + pid, metric, day, value, source || "api");
    metric("ig-1", "reach", "2026-12-26", 100); metric("ig-1", "reach", "2026-12-28", 900);   // the later day wins
    metric("ig-2", "reach", "2026-12-28", 300); metric("ig-2", "reach", "2026-12-28", 7000, "hand");   // the platform's own number wins over one added by hand
    metric("fb-1", "post_total_media_view_unique", "2026-12-28", 5000);
    metric("ig-3", "likes", "2026-12-28", 12);   // another number, no reach
    const l = (await call(env, "list", { query: { month: "2026-12" } })).json;
    t("A the list carries the reach of published posts: Instagram reach, Facebook unique views, the later day, the platform's own number", [l.stats[iA].reach, l.stats[iB].reach, l.stats[iC].reach], [900, 300, 5000]);
    t("A a post with no reach number is not in the list of numbers (the page then says no data)", [iD in l.stats, iE in l.stats], [false, false]);
    t("A the numbers say where they come from", [l.stats[iA].source, l.stats[iA].day], ["api", "2026-12-28"]);
    t("A another business sees no numbers", (await call(env, "list", { query: { month: "2026-12" }, deps: B })).json.stats, {});
    const src = read("worker/social-posts-routes.mjs");
    t("A the Worker only reads the stats tables here (no write to social_post or social_post_metric)", /(INSERT INTO|UPDATE|DELETE FROM)\s+social_post(_metric)?\b/.test(src), false);
}
{
    const env = makeEnv({}, { noRhythm: true });
    const l = await call(env, "list", { query: { month: "2026-12" } });
    t("A before the rhythm migration is applied the list still works with defaults", [l.status, l.json.rhythm, l.json.focus], [200, { saved: false, slots: [] }, "instagram"]);
    const r = await call(env, "rhythm", { body: { slots: [] } }), f = await call(env, "focus", { body: { focus: "instagram" } });
    t("A before the migration the two routes say not available yet, in words", [r.status, f.status, /not available yet/i.test(r.json.error)], [409, 409, true]);
}
{
    // what was fixed before stays fixed
    const env = makeEnv();
    const src = read("worker/social-posts-routes.mjs");
    t("A nothing in the rhythm or focus code schedules, approves or publishes", [between(src, "async function rhythmAction", "\nasync function focusAction"), between(src, "async function focusAction", "\n// ----")].every((f) => f.length > 100 && !/status = 'scheduled'|approved_by|approvalHash|isHumanApprover/.test(f)), true);
    const tick = (read("worker/index.js").match(/async function socialPublishTick[\s\S]{0,4000}/) || [""])[0];
    t("A the publish tick never reads slots or the focus", /sched_rhythm_slot|sched_setting/.test(tick + read("worker/social-publish.mjs")), false);
}

// ---------------------------------------------------------------------------------------------------------
// B. The pure rules (vm)
// ---------------------------------------------------------------------------------------------------------
const scSrc = between(code, "/* SC-LOGIC-START */", "/* SC-LOGIC-END */");
const npSrc = between(code, "/* NP-LOGIC-START */", "/* NP-LOGIC-END */");
const rhSrc = between(code, "/* RH-LOGIC-START */", "/* RH-LOGIC-END */");
t("B the rhythm rules are a block of their own", rhSrc.length > 800, true);
const box = {}; vm.createContext(box);
let RH = null;
try { vm.runInContext(scSrc + "\n" + npSrc + "\n" + rhSrc + "\nthis.RH = RH;", box); RH = box.RH; } catch (e) { RH = null; }
t("B the block runs on its own", !!RH, true);
if (RH) {
    const NOW = Date.parse("2026-12-29T20:46:00Z");   // Tuesday 3:46 PM Eastern
    const accounts = ACCOUNTS.map((a) => ({ id: a.id, network: a.network, language: a.language }));
    const it = (o) => Object.assign({ id: "x", connection_id: "apex-instagram-en", status: "scheduled", scheduled_local: "2026-12-30 09:00", format: "ig_image", media_ids: [], caption: "c" }, o);
    const S = (dow, time, type, scope) => ({ dow, time: time || "09:00", type: type || "any", scope: scope || "all" });
    const DEF = RH.DEFAULT_SLOTS;
    t("B the default is Monday to Friday 9:00 AM for every account, weekends off", DEF.map((s) => [s.dow, s.time, s.scope]), [[1, "09:00", "all"], [2, "09:00", "all"], [3, "09:00", "all"], [4, "09:00", "all"], [5, "09:00", "all"]]);
    t("B a slot for all accounts fits every account; en and pt by language; an account id only that account", [RH.fits(S(1), accounts[0]), RH.fits(S(1, 0, 0, "en"), accounts[0]), RH.fits(S(1, 0, 0, "en"), accounts[2]), RH.fits(S(1, 0, 0, "apex-facebook-pt"), accounts[3]), RH.fits(S(1, 0, 0, "apex-facebook-pt"), accounts[2])], [true, true, false, true, false]);
    t("B a slot (for all accounts: both languages have a post) is filled by posts at that day and time on fitting accounts [edited 2026-12-30: the all slot needs English and Portuguese]", [RH.isFilled(S(3), "2026-12-30", [it({}), it({ connection_id: "apex-instagram-pt" })], accounts), RH.isFilled(S(3, 0, 0, "pt"), "2026-12-30", [it({})], accounts), RH.isFilled(S(3), "2026-12-30", [it({ scheduled_local: "2026-12-30 09:05" })], accounts)], [true, false, false]);
    t("B a canceled post does not fill a slot, a draft does", [RH.isFilled(S(3), "2026-12-30", [it({ status: "canceled" })], accounts), RH.isFilled(S(3), "2026-12-30", [it({ status: "draft" }), it({ status: "draft", connection_id: "apex-instagram-pt" })], accounts)], [false, true]);
    const empties = RH.emptySlots(DEF, [it({}), it({ connection_id: "apex-instagram-pt" })], accounts, "2026-12-29", 6, NOW, "all");
    t("B empty slots start after the clock: today's 9 AM has passed, the filled Wednesday is left out", empties.map((e) => e.local), ["2026-12-31 09:00", "2027-01-01 09:00"]);
    t("B an account filter keeps only the slots that fit that account", RH.emptySlots([S(3, "09:00", "any", "pt"), S(4, "09:00", "any", "en")], [], accounts, "2026-12-29", 7, NOW, "apex-instagram-en").map((e) => e.local), ["2026-12-31 09:00"]);
    t("B a slot under 10 minutes ahead is not offered", RH.emptySlots([S(2, "15:50")], [], accounts, "2026-12-29", 1, NOW, "all").length, 0);
    // weekly progress: a week runs Sunday to Saturday
    const week = [it({ id: "a", scheduled_local: "2026-12-28 09:00", status: "published" }), it({ id: "b" }), it({ id: "c", scheduled_local: "2026-12-31 09:00", status: "draft" }), it({ id: "d", scheduled_local: "2027-01-04 09:00" }), it({ id: "e", scheduled_local: "2026-12-29 09:00", status: "canceled" })].flatMap((x) => [x, Object.assign({}, x, { id: x.id + "pt", connection_id: "apex-instagram-pt" })]);   // both languages (edited 2026-12-30)
    const wp = RH.weekProgress(DEF, week, accounts, "2026-12-27");
    t("B this week: 3 of 5 slots filled is 60 percent (a canceled post does not count)", [wp.total, wp.filled, wp.pct], [5, 3, 60]);
    t("B and it lists the empty ones", wp.empty.map((e) => e.local), ["2026-12-29 09:00", "2027-01-01 09:00"]);
    t("B next week: 1 of 5 is 20 percent", [RH.weekProgress(DEF, week, accounts, "2027-01-03").filled, RH.weekProgress(DEF, week, accounts, "2027-01-03").pct], [1, 20]);
    t("B with no slots there is nothing to measure (no percent, no fake 100)", RH.weekProgress([], week, accounts, "2026-12-27"), { total: 0, filled: 0, pct: null, empty: [] });
    t("B a week of weekend only slots is empty on a weekday-only rhythm: days with no slot do not count", RH.weekProgress([S(6)], [], accounts, "2026-12-27").total, 1);
    // drafts and Suggest
    t("B a draft's type comes from its format", ["ig_reel", "fb_reel", "ig_carousel", "ig_image", "fb_photo", "fb_post", "ig_story"].map((f) => RH.draftType({ format: f })), ["reel", "reel", "carousel", "tip", "tip", "", ""]);
    const d = (id, conn, fmt, media) => ({ id, connection_id: conn, format: fmt, media_ids: media ? ["m"] : [], caption: id });
    const drafts = [d("noviz", "apex-instagram-en", "ig_image", false), d("tipEN", "apex-instagram-en", "ig_image", true), d("reelEN", "apex-instagram-en", "ig_reel", true), d("tipPT", "apex-instagram-pt", "ig_image", true)];
    t("B ready drafts come first, and the count says how many have visuals", [RH.rankDrafts(drafts).map((x) => x.id), RH.readyCount(drafts)], [["tipEN", "reelEN", "tipPT", "noviz"], 3]);
    const E = (local, type, scope) => { const day = local.slice(0, 10); return { date: day, time: local.slice(11), local, slot: S(SCDOW(day), local.slice(11), type, scope) }; };
    const SCDOW = (day) => new Date(day + "T12:00:00Z").getUTCDay();
    const sug = RH.suggest([E("2026-12-30 09:00", "reel", "all"), E("2026-12-31 09:00", "tip", "en"), E("2027-01-01 09:00", "tip", "pt")], drafts, accounts, 5);
    t("B Suggest matches type and language, ready drafts first, each draft once", sug.map((x) => [x.slot.local, x.draft.id]), [["2026-12-30 09:00", "reelEN"], ["2026-12-31 09:00", "tipEN"], ["2027-01-01 09:00", "tipPT"]]);
    t("B Suggest leaves a slot empty when nothing fits it", RH.suggest([E("2026-12-30 09:00", "carousel", "all")], drafts, accounts, 5), []);
    t("B Suggest never suggests more than asked", RH.suggest([E("2026-12-30 09:00", "any", "all"), E("2026-12-31 09:00", "any", "all")], drafts, accounts, 1).length, 1);
    t("B an any slot takes the best ready draft whatever its type", RH.suggest([E("2026-12-30 09:00", "any", "all")], drafts, accounts, 1)[0].draft.id, "tipEN");
    t("B a slot with a specific type does not take a draft whose type is unknown", RH.suggest([E("2026-12-30 09:00", "tip", "all")], [d("text", "apex-facebook-en", "fb_post", true)], accounts, 1), []);
    // stars and focus
    t("B focus 'instagram' means both Instagram accounts and no Facebook account", accounts.map((a) => RH.isFocus(a, "instagram")), [true, false, true, false]);
    t("B focus on one account means only that account", accounts.map((a) => RH.isFocus(a, "apex-facebook-pt")), [false, false, false, true]);
    const pubs = [it({ id: "p1", status: "published" }), it({ id: "p2", status: "published" }), it({ id: "p3", status: "published", connection_id: "apex-instagram-pt" }), it({ id: "p4", status: "published" }), it({ id: "p5", status: "published", connection_id: "apex-facebook-en" }), it({ id: "p6", status: "published" }), it({ id: "p7", status: "scheduled" })];
    const stats = { p1: { reach: 500 }, p2: { reach: 900 }, p3: { reach: 700 }, p4: { reach: 300 }, p5: { reach: 99999 }, p7: { reach: 5000 } };
    t("B stars: the three best published posts on the focus accounts by reach (a Facebook post, a post with no number and an unposted post never get one)", RH.stars(pubs, stats, accounts, "instagram", 3), ["p2", "p3", "p1"]);
    t("B stars follow the focus: on the Facebook account the one Facebook post leads", RH.stars(pubs, stats, accounts, "apex-facebook-en", 3), ["p5"]);
    t("B a post with reach zero can still be starred only if it is among the best (zero is a number, missing is not)", RH.stars([it({ id: "z", status: "published" })], { z: { reach: 0 } }, accounts, "instagram", 3), ["z"]);
    t("B a day with a starred post is a starred day", RH.starDays(["p2"], pubs), ["2026-12-30"]);
    // the editor rows
    t("B the editor's rows become the slots to save (12 hour to 24 hour, noon and midnight right)", RH.rowsToSlots([{ dow: 1, hour: "9", minute: "00", ampm: "AM", scope: "all", type: "any" }, { dow: 2, hour: "12", minute: "00", ampm: "AM", scope: "en", type: "tip" }, { dow: 3, hour: "12", minute: "30", ampm: "PM", scope: "pt", type: "reel" }, { dow: 4, hour: "6", minute: "05", ampm: "PM", scope: "all", type: "any" }]).map((s) => s.time), ["09:00", "00:00", "12:30", "18:05"]);
    t("B and back", RH.slotsToRows([S(4, "18:05", "reel", "pt")])[0], { dow: 4, hour: "6", minute: "05", ampm: "PM", scope: "pt", type: "reel" });
}

// ---------------------------------------------------------------------------------------------------------
// C. The page
// ---------------------------------------------------------------------------------------------------------
const NOWMS = Date.parse("2026-12-29T20:46:00Z");
const YT = [{ id: "apex-youtube-en", language: "en", name: "Apex Business Systems", state: "connected" }, { id: "apex-youtube-pt", language: "pt", name: "Apex BR", state: "connected" }];
const MEDIA = [{ id: "mA", kind: "image", mime: "image/jpeg", bytes: 4000, width: 1080, height: 1350, alt_text: null, check_state: "ok" }];
function store0(items, extra) {
    const s = { items: items || [], media: MEDIA, saved: [], extra: Object.assign({ youtube_accounts: YT, youtube_plans: [], rhythm: { saved: false, slots: [] }, focus: "instagram", stats: {} }, extra || {}) };
    s.onCall = (call) => {
        if (call.method === "POST" && /\/rhythm$/.test(call.path)) { s.saved.push(["rhythm", call.body]); s.extra.rhythm = { saved: true, slots: call.body.slots.map((x, i) => Object.assign({ id: "s" + i }, x)) }; return { status: 200, body: { slots: s.extra.rhythm.slots } }; }
        if (call.method === "POST" && /\/focus$/.test(call.path)) { s.saved.push(["focus", call.body]); s.extra.focus = call.body.focus; return { status: 200, body: { focus: call.body.focus } }; }
        return null;
    };
    return s;
}
async function started(store, opts) {
    const h = makeHarness(Object.assign({ server: fakeWorker(store), now: NOWMS }, opts || {}));
    await h.start();
    return h;
}
const selVal = (sel) => { const o = sel.children.find((x) => x.selected); return o ? o.value : sel.value; };
const cellOf = (h, d) => h.one('.cgrid-cell[data-date="' + d + '"]');
const slotsIn = (h, scope) => (scope || h.doc.body).querySelectorAll(".slot-chip, .slot-card, .slot-row");
{
    const h = await started(store0([]));
    t("C month view: every future weekday slot shows as an empty slot, weekends and passed slots do not", [cellOf(h, "2026-12-30").querySelectorAll(".slot-chip").length, cellOf(h, "2026-12-31").querySelectorAll(".slot-chip").length, cellOf(h, "2026-12-29").querySelectorAll(".slot-chip").length, cellOf(h, "2026-12-26").querySelectorAll(".slot-chip").length, cellOf(h, "2027-01-02").querySelectorAll(".slot-chip").length], [1, 1, 0, 0, 0]);
    t("C the empty slot is named in words and has the time", h.text(cellOf(h, "2026-12-30").querySelector(".slot-chip")), "Empty slot 9:00 AM");
    t("C the empty slot can take keyboard focus (it is a button)", cellOf(h, "2026-12-30").querySelector(".slot-chip").tagName, "BUTTON");
    t("C the default is said on the page (Monday to Friday, 9:00 AM ET)", /Monday to Friday, 9:00 AM ET/.test(h.text(h.doc.byId.progressBox)), true);
    // week and day list
    await h.click(h.doc.byId.viewSeg.children[1]);
    t("C week view: a card for each empty slot of the week", h.all(".wk-col .slot-card").length, 3);   // Wed, Thu, Fri
    await h.click(h.doc.byId.viewSeg.children[0]);
    await h.click(cellOf(h, "2026-12-30"));
    t("C the day list shows the empty slot with a button to post in it", [h.doc.byId.dayList.querySelectorAll(".slot-row").length, h.byText("New post in this slot", h.doc.byId.dayList).length], [1, 1]);
    await h.click(h.byText("New post in this slot", h.doc.byId.dayList)[0]);
    t("C that opens the New post window with the slot's day and time already set, and says so", [h.doc.byId.sheet.hidden, h.one(".np-date").value, h.text(h.doc.byId.sheetBody).includes("Filling a slot")], [false, "2026-12-30", true]);
    t("C and never approves anything", h.scheduleCalls().length, 0);
}
{
    const h = await started(store0([fakeItem({ id: "f1", status: "scheduled", approved_by: "x", scheduled_local: "2026-12-30 09:00" }), fakeItem({ id: "f1p", connection_id: "apex-instagram-pt", status: "scheduled", approved_by: "x", scheduled_local: "2026-12-30 09:00" })]));
    t("C a slot that has a post is not shown as empty", cellOf(h, "2026-12-30").querySelectorAll(".slot-chip").length, 0);
}
{
    // the weekly progress bar
    const items = [fakeItem({ id: "a", status: "published", scheduled_local: "2026-12-28 09:00" }), fakeItem({ id: "b", status: "scheduled", approved_by: "x", scheduled_local: "2026-12-30 09:00" }), fakeItem({ id: "c", status: "draft", scheduled_local: "2026-12-31 09:00" }), fakeItem({ id: "n", status: "draft", scheduled_local: "2027-01-04 09:00" })].flatMap((x) => [x, fakeItem(Object.assign({}, x, { id: x.id + "pt", connection_id: "apex-instagram-pt" }))]);   // both languages (edited 2026-12-30)
    const h = await started(store0(items));
    const box = h.doc.byId.progressBox;
    t("C the progress bar: this week 3 of 5 slots filled, 60 percent", [h.text(box).includes("This week: 3 of 5 slots filled (60%)"), box.querySelector('[role=progressbar]').getAttribute("aria-valuenow")], [true, "60"]);
    t("C and next week 1 of 5, 20 percent (the next week's month is loaded for it)", h.text(box).includes("Next week: 1 of 5 slots filled (20%)"), true);
    t("C the bar has words, not only a color", box.querySelectorAll('[role=progressbar]').length, 2);
    h.setLang("pt");
    t("C the progress words follow the language button", h.text(h.doc.byId.progressBox).includes("Esta semana: 3 de 5 espaços preenchidos (60%)"), true);
    const none = await started(store0(items, { rhythm: { saved: true, slots: [] } }));
    t("C with no slots at all the bar says so instead of showing 100 percent", [none.text(none.doc.byId.progressBox).includes("No slots yet"), none.doc.byId.progressBox.querySelectorAll('[role=progressbar]').length], [true, 0]);
}
{
    // the Drafts tray, Suggest, Put in next free slot
    const drafts = [
        fakeItem({ id: "dNo", status: "draft", scheduled_local: null, scheduled_for_ms: null, caption: "Needs pictures first", media_ids: [], format: "ig_image" }),
        fakeItem({ id: "dTip", status: "draft", scheduled_local: null, scheduled_for_ms: null, caption: "Reply the same day", media_ids: ["mA"], format: "ig_image" }),
        fakeItem({ id: "dReel", status: "draft", scheduled_local: null, scheduled_for_ms: null, caption: "Reel draft", media_ids: ["mA"], format: "ig_reel" })];
    const store = store0(drafts, { rhythm: { saved: true, slots: [{ id: "s1", dow: 3, time: "09:00", type: "reel", scope: "all" }, { id: "s2", dow: 4, time: "09:00", type: "tip", scope: "all" }, { id: "s3", dow: 5, time: "09:00", type: "carousel", scope: "all" }] } });
    const h = await started(store);
    const tray = h.doc.byId.trayBox;
    t("C the Drafts tray lists the drafts that have no day yet, ready ones first", tray.querySelectorAll(".tcard").length, 3);
    const cards = tray.querySelectorAll(".tcard");
    t("C ready drafts come first and every card says whether the visuals are ready", [cards[2].querySelector(".vis").classList.contains("ready"), /Needs visuals/.test(h.text(cards[2])), /Visuals ready/.test(h.text(cards[0]))], [false, true, true]);
    t("C the tray header counts them", h.text(tray).includes("Visuals ready: 2 of 3"), true);
    t("C each card carries its content type and language tag", [/Reel/.test(h.text(cards[1])) || /Reel/.test(h.text(cards[0])), /EN/.test(h.text(cards[0]))], [true, true]);
    await h.click(h.byText("Suggest", tray)[0] || h.byText("\u2728 Suggest", tray)[0]);
    const rows2 = tray.querySelectorAll(".sug-row");
    t("C Suggest only suggests: it lists a draft for each empty slot it fits, and sends nothing", [rows2.map((r) => /Reel draft/.test(h.text(r)) ? "reel" : /Reply the same day/.test(h.text(r)) ? "tip" : "other"), h.calls.filter((c) => c.method === "POST").length], [["reel", "tip"], 0]);
    t("C and says that the person confirms each one and approves later", /You confirm each one/.test(h.text(tray)) && /still need your approval/.test(h.text(tray)), true);
    await h.click(h.byText("Use this", rows2[0])[0]);
    const up = h.calls.filter((c) => c.method === "POST");
    t("C Use this sets the day and time of that draft with one update and nothing else", [up.map((c) => c.path.split("/").pop()), up[0] && up[0].body.item_id, up[0] && up[0].body.scheduled_local], [["update"], "dReel", "2026-12-30 09:00"]);
    t("C it never calls the schedule route (the post stays a draft that needs your approval)", h.scheduleCalls().length, 0);
    const h2 = await started(store0(drafts, { rhythm: { saved: true, slots: [{ id: "s2", dow: 4, time: "09:00", type: "tip", scope: "all" }] } }));
    const card = h2.doc.byId.trayBox.querySelectorAll(".tcard").find((c) => /Reply the same day/.test(h2.text(c)));
    await h2.click(h2.byText("Put in next free slot", card)[0]);
    const p2 = h2.calls.filter((c) => c.method === "POST");
    t("C Put in next free slot uses the next open slot of that draft's type, by update only", [p2.map((c) => c.path.split("/").pop()), p2[0] && p2[0].body.scheduled_local, h2.scheduleCalls().length], [["update"], "2026-12-31 09:00", 0]);
    const h3 = await started(store0(drafts, { rhythm: { saved: true, slots: [{ id: "s2", dow: 5, time: "09:00", type: "carousel", scope: "all" }] } }));
    const card3 = h3.doc.byId.trayBox.querySelectorAll(".tcard").find((c) => /Reply the same day/.test(h3.text(c)));
    await h3.click(h3.byText("Put in next free slot", card3)[0]);
    t("C when no slot fits the draft's type the person is told and nothing is sent", [h3.calls.filter((c) => c.method === "POST").length, /No open slot/.test(h3.text(h3.doc.byId.topMsg))], [0, true]);
}
{
    // focus and stars
    const pub = (id, conn, local, caption) => fakeItem({ id, status: "published", connection_id: conn, scheduled_local: local, caption });
    const items = [pub("s1", "apex-instagram-en", "2026-12-21 09:00", "Best EN post"), pub("s2", "apex-instagram-en", "2026-12-22 09:00", "Second"), pub("s3", "apex-instagram-pt", "2026-12-23 09:00", "Terceiro"), pub("s4", "apex-instagram-en", "2026-12-24 09:00", "Fourth place"), pub("s5", "apex-facebook-en", "2026-12-25 09:00", "Facebook big"), pub("s6", "apex-instagram-en", "2026-12-26 09:00", "No numbers yet")];
    const stats = { s1: { reach: 900, source: "api", day: "2026-12-28" }, s2: { reach: 500, source: "api", day: "2026-12-28" }, s3: { reach: 700, source: "api", day: "2026-12-28" }, s4: { reach: 100, source: "api", day: "2026-12-28" }, s5: { reach: 99999, source: "api", day: "2026-12-28" } };
    const h = await started(store0(items, { stats }));
    const starsOn = (id) => cellOf(h, items.find((i) => i.id === id).scheduled_local.slice(0, 10)).querySelectorAll(".pc .star").length;
    t("C focus defaults to Instagram, BOTH accounts: stars on the three best Instagram posts, none on Facebook, none on the fourth, none without numbers", ["s1", "s2", "s3", "s4", "s5", "s6"].map(starsOn), [1, 1, 1, 0, 0, 0]);
    t("C a day with a starred post has a star on its number", [cellOf(h, "2026-12-21").querySelectorAll(".cgrid-day-num .star").length, cellOf(h, "2026-12-24").querySelectorAll(".cgrid-day-num .star").length], [1, 0]);
    const star = cellOf(h, "2026-12-21").querySelector(".pc .star");
    t("C the star has words for a screen reader, in both languages", [star.getAttribute("aria-label"), (h.setLang("pt"), cellOf(h, "2026-12-21").querySelector(".pc .star").getAttribute("aria-label"))], ["Did well on the focus channel", "Foi bem no canal de foco"]);
    h.setLang("en");
    t("C the star is not drawn in gold text (gold on white is too faint to read)", [/\.star\s*\{[^}]*color:\s*var\(--brown\)/.test(styles), /\.star\s*\{[^}]*color:\s*var\(--gold\)/.test(styles)], [true, false]);
    h.state().selected = "2026-12-21"; await h.click(cellOf(h, "2026-12-21"));
    const day = h.text(h.doc.byId.dayList);
    t("C the day list shows the reach of a posted post and the words Did well", [day.includes("Reach: 900"), day.includes("Did well on the focus channel")], [true, true]);
    await h.click(cellOf(h, "2026-12-26"));
    t("C a posted post with no number says no data, never zero", [h.text(h.doc.byId.dayList).includes("Reach: no data"), /Reach: 0/.test(h.text(h.doc.byId.dayList))], [true, false]);
    t("C the account list marks both Instagram accounts as the focus and not the Facebook ones or the two YouTube accounts (listed last, for their posting switch)", h.doc.byId.acctGrid.querySelectorAll(".acct").map((a) => /Focus/.test(h.text(a))), [true, false, true, false, false, false]);
    t("C the account filter names the focus accounts", h.doc.byId.acctFilter.children.filter((o) => /focus/.test(o.textContent)).length, 2);
    // changing the focus in the rhythm window
    await h.click(h.doc.byId.rhythmBtn);
    t("C the rhythm window opens", h.doc.byId.rhythmSheet.hidden, false);
    const fsel = h.doc.byId.rhythmBody.querySelector(".rh-focus");
    t("C the focus choice is there, Instagram both accounts first and chosen", [selVal(fsel), fsel.children[0].textContent.includes("Instagram, both accounts")], ["instagram", true]);
    fsel.value = "apex-facebook-en"; h.fire(fsel, "change");
    await h.click(h.byText("Save rhythm", h.doc.byId.rhythmSheet)[0]);
    t("C saving sends the focus to its own route and the slots to theirs, nothing else", [h.calls.filter((c) => c.method === "POST").map((c) => c.path.split("/").pop()).sort(), h.scheduleCalls().length], [["focus", "rhythm"], 0]);
    t("C after the focus moved to the Facebook account only its post is starred", ["s1", "s5"].map(starsOn), [0, 1]);
    t("C and the window is closed", h.doc.byId.rhythmSheet.hidden, true);
}
{
    // the rhythm window
    const store = store0([]);
    const h = await started(store);
    await h.click(h.doc.byId.rhythmBtn);
    const body = h.doc.byId.rhythmBody;
    const rowsOf = () => body.querySelectorAll(".rhr");
    t("C with no saved rhythm the window shows the default: Monday to Friday 9:00 AM", [rowsOf().length, rowsOf().map((r) => selVal(r.querySelector(".rh-dow"))), selVal(rowsOf()[0].querySelector(".rh-hour")), selVal(rowsOf()[0].querySelector(".rh-ap"))], [5, ["1", "2", "3", "4", "5"], "9", "AM"]);
    t("C it says that nothing is posted by this, it only makes empty slots", /Nothing is posted by this/.test(h.text(h.doc.byId.rhythmSheet)), true);
    await h.click(h.byText("Remove", rowsOf()[4])[0]);
    await h.click(h.byText("Add a slot", body)[0]);
    const last = rowsOf()[rowsOf().length - 1];
    const set = (r, cls, v) => { const s = r.querySelector(cls); s.value = v; h.fire(s, "change"); };
    set(last, ".rh-dow", "6"); set(last, ".rh-hour", "10"); set(last, ".rh-ap", "AM");
    const r0 = () => rowsOf()[0];
    set(r0(), ".rh-scope", "pt"); set(r0(), ".rh-type", "tip");
    await h.click(h.byText("Save rhythm", h.doc.byId.rhythmSheet)[0]);
    const saved = store.saved.find((x) => x[0] === "rhythm");
    t("C Save rhythm sends every row as a slot (24 hour time, scope, type)", saved && saved[1].slots.map((s) => [s.dow, s.time, s.type, s.scope]), [[1, "09:00", "tip", "pt"], [2, "09:00", "any", "all"], [3, "09:00", "any", "all"], [4, "09:00", "any", "all"], [6, "10:00", "any", "all"]]);
    t("C the calendar then shows the new empty slots (a Saturday one, none on Friday)", [cellOf(h, "2027-01-02").querySelectorAll(".slot-chip").length, cellOf(h, "2027-01-01").querySelectorAll(".slot-chip").length], [1, 0]);
    t("C the focus was not sent when it did not change", store.saved.filter((x) => x[0] === "focus").length, 0);
    await h.click(h.doc.byId.rhythmBtn);
    await h.click(h.byText("Cancel", h.doc.byId.rhythmSheet)[0]);
    t("C Cancel closes without saving", [h.doc.byId.rhythmSheet.hidden, store.saved.filter((x) => x[0] === "rhythm").length], [true, 1]);
    await h.click(h.doc.byId.rhythmBtn);
    await h.click(h.byText("Monday to Friday, 9:00 AM ET", h.doc.byId.rhythmSheet)[0]);
    t("C one button gives back Monday to Friday 9:00 AM", rowsOf().length, 5);
    await h.click(h.byText("Every day, 9:00 AM ET", h.doc.byId.rhythmSheet)[0]);
    t("C and one button makes every day", rowsOf().length, 7);
    h.setLang("pt");
    t("C the window is in Portuguese too", [/Ritmo/.test(h.text(h.doc.byId.rhythmSheet)), /Isto não publica nada/.test(h.text(h.doc.byId.rhythmSheet)), h.byText("Salvar ritmo", h.doc.byId.rhythmSheet).length], [true, true, 1]);
}
{
    // safety: pressing everything in the new parts never reaches the schedule route
    const drafts = [fakeItem({ id: "dTip", status: "draft", scheduled_local: null, scheduled_for_ms: null, caption: "Reply", media_ids: ["mA"], format: "ig_image" })];
    const mk = () => store0(drafts.concat([fakeItem({ id: "pp", status: "published", scheduled_local: "2026-12-21 09:00" })]), { stats: { pp: { reach: 10, source: "api", day: "2026-12-28" } } });
    const first = await started(mk());
    const n = first.all("button").length;
    let pressed = 0, hit = 0;
    for (let i = 0; i < n; i++) {
        const hh = await started(mk());
        const b = hh.all("button")[i];
        if (!b || b.disabled || /Approve|Schedule|Aprovar|Agendar/.test(b.textContent)) { continue; }
        pressed++;
        await hh.click(b);
        for (let j = 0; j < 40; j++) { const x = hh.all("button")[j]; if (!x) { break; } if (x.disabled || /Approve|Schedule|Aprovar|Agendar/.test(x.textContent)) { continue; } await hh.click(x); }
        if (hh.scheduleCalls().length) { hit++; }
    }
    t("C pressed " + pressed + " buttons and what each opened (slots, Suggest, Use this, rhythm, tray): none reached the schedule route", [hit, pressed > 10], [0, true]);
}
{
    const src = code.replace(/(^|\s)\/\*[\s\S]*?\*\//g, "$1");
    t("C no gold text colour was added (stars and slots use the dark brown)", [...styles.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => /(^|[;\s])color:\s*(var\(--gold\)|#C9A43A)/i.test(m[2])).map((m) => m[1].trim()).filter((s) => !/#appHeader|\.header-|\.role-badge|\.lang-btn|\.hdr-initial|\.user-pill|\.btn-header/.test(s)), []);
    t("C the page still has no innerHTML, confirm, alert or prompt", [/innerHTML\s*=/.test(src), /\b(confirm|alert|prompt)\s*\(/.test(src)], [false, false]);
    t("C the page uses only the staff routes", [...src.matchAll(/["'`](\/api\/[^"'`?]*)/g)].every((m) => /^\/api\/bs\/social\/(posts|media|boost\/(options|preview|create)$|youtube\/start$)/.test(m[1]) || /^\/api\/(role|users\/)/.test(m[1])), true);
}
finish();
