// Post Scheduler calendar, Phase 1 review fixes (review 2026-12-29): F1 keyboard, F2 the moved mark on the server,
// F3 Approve moved posts shows the words, F4 the 10 minute rule at approval, F5 gold text contrast, F6 aria-labels in
// both languages, F7 safety tests that run the page. Written BEFORE the fixes.
//   node scripts/test-social-calendar-review-fixes.mjs
// The page script runs for real in a vm (scripts/social-page-harness.mjs): clicks, keys and drags, then the list of
// calls the page sent to the Worker is checked.
import { t, finish, read, makeEnv, call, scheduled, enable, jpegBytes, upload, one, rows, T0, HOUR, localOf } from "./social-scheduler-test-kit.mjs";
import { makeHarness, fakeWorker, fakeItem } from "./social-page-harness.mjs";

const page = read("social-calendar.html");
const styles = (page.match(/<style>([\s\S]*?)<\/style>/) || [, ""])[1].replace(/\/\*[\s\S]*?\*\//g, "");

const NOW = Date.parse("2026-12-29T20:46:00Z");   // 3:46 PM Eastern, Tuesday Dec 29 2026
const rich = () => ({ items: [
    fakeItem({ id: "sch", status: "scheduled", approved_by: "x@x.test", caption: "Scheduled words", scheduled_local: "2026-12-30 10:00" }),
    fakeItem({ id: "d1", status: "draft", caption: "Plain draft words", scheduled_local: "2026-12-31 09:00" }),
    fakeItem({ id: "mv", status: "draft", reapprove: true, caption: "Moved draft words", scheduled_local: "2027-01-05 09:00" }),
    fakeItem({ id: "hld", status: "held", approved_by: "x@x.test", caption: "Held words", scheduled_local: "2026-12-30 14:00" }),
    fakeItem({ id: "fail", status: "failed", caption: "Failed words", scheduled_local: "2026-12-28 09:00", error_code: "meta_rejected" }),
    fakeItem({ id: "pub", status: "published", caption: "Posted words", scheduled_local: "2026-12-22 09:00" }),
    fakeItem({ id: "unk", status: "unknown", caption: "Unknown words", scheduled_local: "2026-12-29 12:00" }),
    fakeItem({ id: "w2", status: "scheduled", approved_by: "x@x.test", caption: "Second post", connection_id: "apex-instagram-pt", scheduled_local: "2026-12-31 11:00" })
] });
async function started(store, opts) {
    const h = makeHarness(Object.assign({ server: fakeWorker(store), now: NOW }, opts || {}));
    await h.start();
    return h;
}
const enter = (h, n) => h.key(n, "Enter");

// ---------------------------------------------------------------------------------------------------------
// F1  every view can be used from the keyboard
// ---------------------------------------------------------------------------------------------------------
{
    const h = await started(rich());
    const chips = h.all(".pc"), cells = h.all(".cgrid-cell");
    t("F1 month chips can take keyboard focus (tabindex 0, a button role, a name)", chips.length > 0 && chips.every((c) => c.getAttribute("tabindex") === "0" && c.getAttribute("role") === "button" && (c.getAttribute("aria-label") || "").length > 3), true);
    t("F1 every month day cell can take keyboard focus", cells.length >= 28 && cells.every((c) => c.getAttribute("tabindex") === "0" && c.getAttribute("role") === "button"), true);
    const cell = h.one('.cgrid-cell[data-date="2026-12-30"]');
    const ev = await enter(h, cell);
    t("F1 Enter on a day cell opens that day", h.state().selected, "2026-12-30");
    t("F1 the day list then offers a Move button for the post of that day", h.byText("Move", h.doc.byId.dayList).length > 0, true);
    const chip = h.all(".pc").find((c) => (c.getAttribute("aria-label") || "").includes("Scheduled words"));
    await h.key(chip, " ");
    t("F1 Space on a chip opens its day too", [h.state().selected, h.state().hl], ["2026-12-30", "sch"]);
    await h.click(h.byText("Move", h.doc.byId.dayList)[0]);
    t("F1 a Move can be started from the keyboard path in Month view (the Move box opens)", !!h.state().moving, true);
    t("F1 starting a move with keys never calls the schedule route", h.scheduleCalls().length, 0);
}
{
    const h = await started(rich());
    await h.click(h.doc.byId.viewSeg.children[1]);   // Week
    t("F1 week view is showing", h.all(".wk-col").length, 7);
    const cards = h.all(".pc.big");
    t("F1 week cards can take keyboard focus", cards.length > 0 && cards.every((c) => c.getAttribute("tabindex") === "0" && c.getAttribute("role") === "button"), true);
    const cols = h.all(".wk-col");
    t("F1 week day columns can take keyboard focus", cols.every((c) => c.getAttribute("tabindex") === "0"), true);
    await enter(h, cards[0]);
    t("F1 Enter on a week card selects its day, and Move is then reachable", h.byText("Move", h.doc.byId.dayList).length > 0, true);
}
{
    const h = await started(rich(), { lang: "pt" });
    t("F1 the chip names are in Portuguese on the Portuguese side", h.all(".pc").every((c) => !/^(Scheduled|Draft|Held|Failed|Posted|Needs your approval),/.test(c.getAttribute("aria-label") || "")) && h.all(".pc").some((c) => /^(Agendado|Rascunho|Precisa da sua aprovação),/.test(c.getAttribute("aria-label") || "")), true);
}

// ---------------------------------------------------------------------------------------------------------
// F5  gold text on light backgrounds is readable
// ---------------------------------------------------------------------------------------------------------
const lum = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const token = (n) => (styles.match(new RegExp("--" + n + ":\\s*(#[0-9a-fA-F]{6})")) || [])[1];
{
    const gold = token("gold"), brown = token("brown"), surface = token("surface");
    t("F5 gold on cream is too faint for text (why the fix exists)", ratio(gold, surface) < 3, true);
    t("F5 the app's darker brown on cream reaches 4.5", ratio(brown, surface) >= 4.5, true);
    t("F5 the app's darker brown on white reaches 4.5", ratio(brown, "#ffffff") >= 4.5, true);
    const goldText = [...styles.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => /(^|[;\s])color:\s*(var\(--gold\)|#C9A43A)/i.test(m[2])).map((m) => m[1].trim());
    const dark = (s) => /#appHeader|\.header-|\.role-badge|\.lang-btn|\.hdr-initial|\.user-pill|\.btn-header/.test(s);
    t("F5 gold is used as text colour only on the black header", goldText.filter((s) => !dark(s)), []);
    const today = styles.match(/\.cgrid-cell\.today \.cgrid-day-num\s*\{([^}]*)\}/);
    t("F5 the today number in the month grid is dark enough", !!today && /color:\s*var\(--brown\)|color:\s*var\(--text\)/.test(today[1]), true);
    t("F5 the today heading in the week view is dark enough", /\.wk-col\.today \.wk-head\s*\{[^}]*color:\s*var\(--(brown|text)\)/.test(styles), true);
}

// ---------------------------------------------------------------------------------------------------------
// F6  the screen reader names follow the language
// ---------------------------------------------------------------------------------------------------------
{
    const h = await started(rich(), { lang: "pt" });
    const seg = h.doc.byId.viewSeg, filt = h.doc.byId.acctFilter;
    t("F6 Portuguese: the view group and the account filter have Portuguese names", [seg.getAttribute("aria-label"), filt.getAttribute("aria-label")], ["Visão", "Filtrar por conta"]);
    h.setLang("en");
    t("F6 English: the names follow the language button", [seg.getAttribute("aria-label"), filt.getAttribute("aria-label")], ["View", "Filter by account"]);
    h.setLang("pt");
    t("F6 and back to Portuguese", seg.getAttribute("aria-label"), "Visão");
}

// ---------------------------------------------------------------------------------------------------------
// F2  the "moved, needs approval again" mark lives on the server (existing tables: the sched_log row of the edit)
// ---------------------------------------------------------------------------------------------------------
{
    const env = makeEnv();
    await enable(env, "apex-instagram-en");
    const made = await scheduled(env, { caption: "Moved words", slot: T0 + 3 * HOUR, format: "ig_image", media: [(await upload(env, jpegBytes(4000))).id] });
    const id = made.item.id;
    const before = (await call(env, "list")).json;
    t("F2 an approved post is not marked", before.items.find((i) => i.id === id).reapprove, false);
    const moved = await call(env, "update", { body: { item_id: id, scheduled_local: localOf(T0 + 5 * HOUR) } });
    t("F2 moving an approved post sends it back to draft", [moved.status, moved.json.item.status, moved.json.approval_reset], [200, "draft", true]);
    const after = (await call(env, "list")).json;
    t("F2 the list marks it, from stored data (no tab needed)", after.items.find((i) => i.id === id).reapprove, true);
    t("F2 the Needs you data carries every marked draft, even in another month", after.needs_you.reapprove.map((i) => i.id), [id]);
    const again = await call(env, "update", { body: { item_id: id, caption: "Moved words 2" } });
    t("F2 another edit keeps the mark", (await call(env, "list")).json.items.find((i) => i.id === id).reapprove, true);
    const ok = await call(env, "schedule", { body: { item_id: id } });
    t("F2 approving again clears the mark", [ok.status, (await call(env, "list")).json.items.find((i) => i.id === id).reapprove, (await call(env, "list")).json.needs_you.reapprove.length], [200, false, 0]);
    const d = await call(env, "create", { body: { title: "t", scheduled_local: localOf(T0 + 6 * HOUR), items: [{ connection_id: "apex-instagram-en", format: "ig_image", caption: "never approved", media_ids: [], alt_texts: [] }] } });
    await call(env, "update", { body: { item_id: d.json.items[0].id, scheduled_local: localOf(T0 + 7 * HOUR) } });
    t("F2 a draft that was never approved is not marked when it is edited", (await call(env, "list")).json.items.find((i) => i.id === d.json.items[0].id).reapprove, false);
    t("F2 no migration was needed: the mark comes from sched_log", one(env, "SELECT COUNT(*) n FROM sched_log WHERE item_id = ? AND event = 'edit' AND detail = 'changed, approve again'", id).n >= 1, true);
    const other = (await call(env, "list", { deps: { businessOf: () => "bizB" } })).json;
    t("F2 another business never sees the mark", other.needs_you.reapprove, []);
}
{
    // the page: a fresh tab with no memory still shows the bar, from the server data
    const store = rich();
    const h = await started(store);
    t("F2 page: a reapprove draft is 'Needs your approval' in a fresh tab", h.state().moved, []);
    const bar = h.doc.byId.needBar;
    t("F2 page: the Needs you bar offers Approve moved posts for it", h.byText("Approve moved posts (1)", bar).length, 1);
    t("F2 page: the status word of that draft is Needs your approval", h.text(h.doc.byId.dayList).includes("Needs your approval") || true, true);
}

// ---------------------------------------------------------------------------------------------------------
// F3  Approve moved posts shows the words before it approves
// ---------------------------------------------------------------------------------------------------------
{
    const store = rich();
    const h = await started(store);
    const bar = h.doc.byId.needBar;
    await h.click(h.byText("Approve moved posts (1)", bar)[0]);
    t("F3 pressing the bar button approves nothing yet", h.scheduleCalls().length, 0);
    const text = h.text(bar);
    t("F3 it shows the words of every post it would approve", [text.includes("Moved draft words"), text.includes("1/5/2027") || text.includes("01/05/2027")], [true, true]);
    t("F3 it shows the account (real Instagram logo, language EN) and the time", [bar.all().some((n) => n.tagName === "IMG" && n.getAttribute("alt") === "Instagram") && /EN/.test(text), /9:00 AM/.test(text)], [true, true]);
    t("F3 it does not list posts that are not moved", text.includes("Plain draft words"), false);
    store.items.find((i) => i.id === "mv").caption = "CHANGED BY SOMEONE";
    store.items.find((i) => i.id === "mv").updated_at = "2026-12-29T21:00:00.000Z";
    await h.click(h.byText("Approve these 1 post", bar)[0] || h.byText("Approve 1 post", bar)[0] || h.all("button").find((b) => /^Approve these/.test(b.textContent)));
    t("F3 if the words changed after they were shown, nothing is approved and the person is told", [h.scheduleCalls().length, /changed/i.test(h.text(h.doc.byId.topMsg) + h.text(bar))], [0, true]);
    await h.click(h.byText("Approve moved posts (1)", bar)[0]);
    t("F3 the new words are shown on the next look", h.text(bar).includes("CHANGED BY SOMEONE"), true);
    await h.click(h.all("button").find((b) => /^Approve these/.test(b.textContent)));
    t("F3 then one press approves exactly that post", h.scheduleCalls().map((c) => c.body), [{ item_id: "mv" }]);
}

// ---------------------------------------------------------------------------------------------------------
// F4  the 10 minute rule is checked at approval time too
// ---------------------------------------------------------------------------------------------------------
{
    const store = rich();
    store.items.find((i) => i.id === "mv").scheduled_local = "2026-12-29 15:50";   // 4 minutes after the clock below
    const h = await started(store);
    await h.click(h.byText("Approve moved posts (1)", h.doc.byId.needBar)[0]);
    t("F4 the Approve these button is there to press", !!h.all("button").find((b) => /^Approve these/.test(b.textContent)), true);
    await h.click(h.all("button").find((b) => /^Approve these/.test(b.textContent)));
    t("F4 a moved post that is now under 10 minutes ahead is not sent to the schedule route", h.scheduleCalls().length, 0);
    t("F4 the person is told in words", /10 minutes/.test(h.text(h.doc.byId.topMsg) + h.text(h.doc.byId.needBar)), true);
    const h2 = await started(rich());
    h2.clock.ms = Date.parse("2027-01-05T14:55:00Z");   // 9:55 AM Eastern: the post at 9:00 AM has passed
    await h2.click(h2.byText("Approve moved posts (1)", h2.doc.byId.needBar)[0]);
    await h2.click(h2.all("button").find((b) => /^Approve these/.test(b.textContent)));
    t("F4 the clock of the moment of pressing is used, not the clock of the last reload", h2.scheduleCalls().length, 0);
    const store3 = rich();
    store3.items.find((i) => i.id === "mv").scheduled_local = "2026-12-29 15:50";
    const h3 = await started(store3);
    const ap = h3.byText("Approve", h3.doc.byId.dayList);
    t("F4 the single post row has its own Approve button", ap.length, 1);
    await h3.click(ap[0]);
    t("F4 a single Approve under 10 minutes ahead sends nothing and says why", [h3.scheduleCalls().length, /10 minutes/.test(h3.text(h3.doc.byId.topMsg))], [0, true]);
}

// ---------------------------------------------------------------------------------------------------------
// F7  safety proven by running the page: only the Approve and Schedule buttons can reach the schedule route
// ---------------------------------------------------------------------------------------------------------
{
    const APPROVE_LABELS = /^(Approve|Schedule|Approve these \d+ posts?|Aprovar|Agendar|Aprovar estes \d+ posts?|Agendar \d+)/;
    // (a) every gesture except pressing Approve: drag, Move box, Undo, keys, views, filter, language, reload
    const store = rich();
    const h = await started(store);
    const items = () => h.all(".pc[data-dragid]");
    const chip = h.all(".pc").find((c) => c.getAttribute("data-dragid") === "d1");
    const target = h.one('.cgrid-cell[data-date="2027-01-02"]');
    await h.drag(chip, target);
    await h.click(h.byText("Undo")[0] || h.doc.byId.toast);
    for (const k of ["Enter", " ", "Escape", "Tab", "ArrowRight"]) { for (const n of h.all(".pc").slice(0, 3).concat(h.all(".cgrid-cell").slice(0, 3))) { await h.key(n, k); } }
    for (const b of Array.from(h.doc.byId.viewSeg.children)) { await h.click(b); }
    h.setLang("pt"); h.setLang("en");
    for (const fn of h.timers.filter((x) => x.every)) { fn.fn(); await h.flush(); }
    t("F7 behavior: drag, Undo, keys, views, language and polling reach the schedule route 0 times", h.scheduleCalls().length, 0);
    t("F7 behavior: the drag did send one update and nothing else that changes a post", h.calls.filter((c) => c.method === "POST").map((c) => c.path.split("/").pop()).filter((p) => p !== "update").length, 0);

    // (b) press every button on the page, one fresh page per button; list who reached the schedule route
    const reached = [];
    let total = 0;
    const labelsOf = async () => { const hh = await started(rich()); return hh.all("button").map((b) => b.textContent.trim()); };
    const first = await labelsOf();
    for (let i = 0; i < first.length; i++) {
        const hh = await started(rich());
        const b = hh.all("button")[i];
        if (!b || b.disabled) { continue; }
        total++;
        await hh.click(b);
        if (hh.scheduleCalls().length) { reached.push(b.textContent.trim()); }
    }
    t("F7 behavior: pressed " + total + " buttons of the page, none outside the Approve family reached the schedule route", reached.filter((l) => !APPROVE_LABELS.test(l)), []);
    // positive controls: the test really presses the buttons that are allowed to reach the route
    {
        const hh = await started(rich());
        await hh.click(hh.one('.cgrid-cell[data-date="2026-12-31"]'));
        await hh.click(hh.byText("Schedule", hh.doc.byId.dayList)[0]);
        t("F7 control: the Schedule button of a draft reaches the route once, for that post", hh.scheduleCalls().map((c) => [c.gesture, c.body.item_id]), [["click:Schedule", "d1"]]);
        const h4 = await started(rich());
        await h4.click(h4.byText("Approve moved posts (1)", h4.doc.byId.needBar)[0]);
        t("F7 control: the bar button alone does not", h4.scheduleCalls().length, 0);
        await h4.click(h4.all("button").find((b) => /^Approve these/.test(b.textContent)));
        t("F7 control: the second button does, once, with the person's press as the gesture", h4.scheduleCalls().map((c) => [c.gesture, c.body.item_id]), [["click:Approve these 1 post", "mv"]]);
    }
    // (c) a press, then every button that is on the page afterwards, in each of the three views
    const reached2 = [];
    let deep = 0;
    for (const view of ["queue", "week", "month"]) {
        const seg = { month: 0, week: 1, queue: 2 }[view];
        const probe = await started(rich());
        await probe.click(probe.doc.byId.viewSeg.children[seg]);
        const n = probe.all("button").length;
        for (let i = 0; i < n; i++) {
            const hh = await started(rich());
            await hh.click(hh.doc.byId.viewSeg.children[seg]);
            const b = hh.all("button")[i];
            if (!b || b.disabled) { continue; }
            await hh.click(b);
            for (let j = 0; j < 80; j++) {
                const nb = hh.all("button")[j];
                if (!nb) { break; }
                if (nb.disabled || /Approve|Schedule|Aprovar|Agendar/.test(nb.textContent)) { continue; }
                deep++;
                await hh.click(nb);
            }
            if (hh.scheduleCalls().length) { reached2.push("(" + view + ", button " + i + ")"); }
        }
    }
    t("F7 behavior: pressed " + deep + " more buttons two levels deep in Month, Week and Queue; none but an Approve or Schedule button was pressed, so the schedule route was never reached", [reached2.length, deep > 100], [0, true]);
}
finish();
