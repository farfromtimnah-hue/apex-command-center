// Post Scheduler calendar: the Apple QC polish round (review 2026-12-30, apex-calendar-phase-2-3-review).
//   node scripts/test-social-calendar-polish.mjs
// P6 US format rule (both languages), narrow Week, blank content type, focus ring colour, real channel logos.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { t, finish, read, here, makeEnv, call, upload, enable, mp4Bytes, rows, T0, HOUR, localOf } from "./social-scheduler-test-kit.mjs";
import { makeHarness, fakeWorker, fakeItem } from "./social-page-harness.mjs";

const page = read("social-calendar.html");
const styles = (page.match(/<style>([\s\S]*?)<\/style>/) || [, ""])[1].replace(/\/\*[\s\S]*?\*\//g, "");
const code = [...page.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
const NOWMS = Date.parse("2026-12-29T20:46:00Z");
const md5 = (f) => (existsSync(here(f)) ? createHash("md5").update(readFileSync(here(f))).digest("hex") : "missing");

// ---------------------------------------------------------------------------------------------------------
// 1. P6: US order of dates, 12 hour times, comma thousands, in both languages
// ---------------------------------------------------------------------------------------------------------
const MONTHS = "jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez|jan|feb|apr|may|aug|sep|oct|dec";
const dayFirst = new RegExp("\\b\\d{1,2}\\s+(?:de\\s+)?(?:" + MONTHS + ")[a-zç]*\\b", "i");
const BAD = {
    "day then month word (31 dez)": dayFirst,
    "dd/mm/yyyy (day over 12 first)": /\b(1[3-9]|2\d|3[01])\/(0?[1-9]|1[0-2])\/\d{4}\b/,
    "24 hour time": /\b(1[3-9]|2[0-3]):[0-5]\d\b(?!\s?[AP]M)/,
    "Brazilian dot thousands (2.200)": /\b\d{1,3}\.\d{3}\b(?!\.\d)/,
    "comma-less thousands (2200 as a limit)": /\/ \d{4,}\b/
};
t("the page source builds no day first date (a number, a space, then a month word)", /Number\([^)]*slice\(8, 10\)\)\s*\+\s*" "\s*\+\s*monthShort/.test(code), false);
t("the page source has no Brazilian dot thousands in its words", /\d\.\d{3}\s+caracteres/.test(code), false);
t("one shared helper formats the short date (month then day) and one formats numbers", [/function monthDay\(/.test(code), /function fmtNum\(/.test(code), /function dayLabel\([\s\S]{0,400}monthDay\(/.test(code), /function shortDay\([^)]*\)\s*\{\s*return monthDay\(/.test(code)], [true, true, true, true]);

const ITEMS = [
    fakeItem({ id: "p1", scheduled_local: "2026-12-30 10:00", caption: "One" }),
    fakeItem({ id: "p2", scheduled_local: "2027-01-04 14:30", time12: "2:30 PM", caption: "Two", connection_id: "apex-instagram-pt" })
];
const storeOf = () => ({ items: ITEMS.map((x) => Object.assign({}, x)), extra: { youtube_accounts: [], youtube_plans: [] } });
async function scan(lang, view, narrow) {
    const h = makeHarness({ server: fakeWorker(storeOf()), now: NOWMS, lang });
    h.narrow = !!narrow;
    await h.start();
    if (view !== "month") { await h.click(h.all("button").find((b) => b.getAttribute("data-view") === view)); }
    return h;
}
for (const lang of ["pt", "en"]) {
    for (const view of ["month", "week", "queue"]) {
        const h = await scan(lang, view);
        const text = h.text(h.doc.body);
        const hits = Object.entries(BAD).filter(([, re]) => re.test(text)).map(([k]) => k);
        t("P6 " + lang + " " + view + ": the whole screen has no dd/mm, day first, 24 hour or dot thousands", hits, []);
        if (view === "week") { t("P6 " + lang + " week: the title is month then day (" + h.text(h.doc.byId.calTitle) + ")", /^[A-Za-zç]{3} \d{1,2} – [A-Za-zç]{3} \d{1,2}, \d{4}$/.test(h.text(h.doc.byId.calTitle)), true); }
    }
    // the New post window and the rhythm window
    const h = await scan(lang, "month");
    await h.click(h.doc.byId.newPostBtn);
    const sh = h.text(h.doc.byId.sheetBody);
    t("P6 " + lang + " New post window: no dd/mm, day first, 24 hour or dot thousands", Object.entries(BAD).filter(([, re]) => re.test(sh)).map(([k]) => k), []);
    await h.click(h.doc.byId.sheetClose);
    await h.click(h.doc.byId.rhythmBtn);
    const rh = h.text(h.doc.byId.rhythmBody);
    t("P6 " + lang + " rhythm window: no dd/mm, day first, 24 hour or dot thousands", Object.entries(BAD).filter(([, re]) => re.test(rh)).map(([k]) => k), []);
}
{
    // the Portuguese day label and "Empty:" line use the same order as English
    const h = await scan("pt", "month");
    const text = h.text(h.doc.body);
    t("P6 Portuguese empty slots read like 'quinta, dez 31 9:00 AM' (month word, then day, then time)", /[a-zç]+, dez 31 9:00 AM/i.test(text), true);
}
{
    // P6-2: the Instagram counter in Portuguese
    const h = await scan("pt", "month");
    t("P6-2 Portuguese window: the Instagram tip says 2,200 (not 2.200)", [/2,200 caracteres/.test(code), /2\.200/.test(code)], [true, false]);
}

// ---------------------------------------------------------------------------------------------------------
// 2. Q1: Week under 1100 px shows the Queue style list
// ---------------------------------------------------------------------------------------------------------
t("Q1 a 1099 px rule hides the Week button and the page asks the same question in script", [/@media\s*\(max-width:\s*1099px\)\s*\{[^}]*\[data-view="week"\][^}]*display:\s*none/.test(styles), /max-width:\s*1099px/.test(code)], [true, true]);
{
    const wide = await scan("en", "week", false);
    t("Q1 wide window: Week is the seven day grid", [!!wide.one(".wk"), !!wide.one(".queue")], [true, false]);
    const narrow = await scan("en", "week", true);
    t("Q1 narrow window (under 1100 px): Week shows the Queue list, no seven column grid", [!!narrow.one(".wk"), !!narrow.one(".queue")], [false, true]);
    t("Q1 and the Queue button is the one marked on", narrow.all("button").filter((b) => b.getAttribute("data-view") && b.classList.contains("on")).map((b) => b.getAttribute("data-view")), ["queue"]);
}

// ---------------------------------------------------------------------------------------------------------
// 3. C1: the Content type box is blank until a file decides it
// ---------------------------------------------------------------------------------------------------------
{
    const h = await scan("en", "month");
    await h.click(h.doc.byId.newPostBtn);
    const sel = (l) => h.doc.byId.sheetBody.querySelector('.lang-box[data-lang="' + l + '"]').querySelector(".np-type");
    const val = (s) => { const o = s.children.find((x) => x.selected); return o ? o.value : "(none selected)"; };
    t("C1 before any file both content type boxes are blank, not Reel", [val(sel("en")), val(sel("pt"))], ["", ""]);
    t("C1 the blank option says what happens next", sel("en").children[0].textContent, "Pick after you add a file");
    const m = { id: "mEV", kind: "video", mime: "video/mp4", bytes: 9000, width: 1080, height: 1920, alt_text: null, check_state: "ok" };
    h.state().data.media.push(m); h.ctx.uploadOne = async () => m;
    const fi = h.doc.byId.sheetBody.querySelector('.lang-box[data-lang="en"]').querySelector("input[type=file]");
    fi.files = [{ name: "f", type: "video/mp4", size: 10 }]; h.fire(fi, "change"); await h.flush();
    t("C1 a video decides it: Reel in English, still blank in Portuguese", [val(sel("en")), val(sel("pt"))], ["reel", ""]);
    // choosing the blank again hands the choice back to the file
    const s = sel("en"); s.children.forEach((o) => { o.selected = o.value === ""; }); s.value = ""; h.fire(s, "change"); await h.flush();
    t("C1 choosing the blank option hands the choice back to the file (Reel again)", val(sel("en")), "reel");
}

// ---------------------------------------------------------------------------------------------------------
// 4. Colour: focus ring and gold text on cream
// ---------------------------------------------------------------------------------------------------------
const rules = [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
const focusRules = rules.filter((r) => /:focus-visible|:focus-within/.test(r.sel) && /outline/.test(r.body));
t("a focus ring rule exists", focusRules.length > 0, true);
t("every focus ring is the dark gold-brown #7a5c2e (var(--brown)), never the light gold", focusRules.filter((r) => !/outline:[^;]*var\(--brown\)/.test(r.body) || /var\(--gold\)|#c9a43a/i.test(r.body)).map((r) => r.sel.slice(0, 40)), []);
t("--brown is #7a5c2e", /--brown:\s*#7a5c2e/i.test(styles), true);
const HEADER_ONLY = /role-badge|lang-btn|hdr-initial|toast/;
t("no text is the light gold on cream (only the dark header and the dark toast use it)", rules.filter((r) => /(^|;)\s*color:\s*(var\(--gold\)|var\(--gold-hi\)|#c9a43a|#e3c778)/i.test(r.body) && !HEADER_ONLY.test(r.sel)).map((r) => r.sel.slice(0, 40)), []);

// ---------------------------------------------------------------------------------------------------------
// 5. Real channel logos, drawn by one function
// ---------------------------------------------------------------------------------------------------------
const INBOX = (process.env.HOME || "") + "/apex-social-inbox-admin/assets/logos/";
const OFFICIAL = { "instagram.png": md5Of(INBOX + "instagram.png"), "facebook.png": md5Of(INBOX + "facebook.png"), "youtube.svg": "ff668c21f0e9673b4426913b26511b99" };
function md5Of(p) { return existsSync(p) ? createHash("md5").update(readFileSync(p)).digest("hex") : "missing"; }
for (const dir of ["assets/logos/", "www/assets/logos/", "ios/App/App/public/assets/logos/"]) {
    for (const f of Object.keys(OFFICIAL)) { t("logo file " + dir + f + " is the unchanged official file", md5(dir + f), OFFICIAL[f]); }
}
t("the official files exist (not 'missing')", Object.values(OFFICIAL).includes("missing"), false);
t("the logo files are drawn by ONE function: the three paths appear once each in the script", ["instagram.png", "facebook.png", "youtube.svg"].map((f) => (code.match(new RegExp("assets/logos/" + f.replace(".", "\\."), "g")) || []).length), [1, 1, 1]);
const logoRule = rules.filter((r) => /\.mk-logo|\.mk-box/.test(r.sel)).map((r) => r.body).join(";");
t("the logos are never recoloured, shadowed, stroked, rotated or faded in CSS", /filter|drop-shadow|box-shadow|border|transform|rotate|opacity|outline/.test(logoRule.replace(/\.mk-link:focus-visible[^}]*/, "")), false);
t("the logo is shown at least 20 px high with at least 10 px (half its height) of clear space", [/\.mk-logo\s*\{[^}]*height:\s*20px/.test(styles), /\.mk-box\s*\{[^}]*margin:\s*10px/.test(styles)], [true, true]);
{
    const h = await scan("en", "month");
    await h.click(h.doc.byId.newPostBtn);
    const box = h.doc.byId.sheetBody;
    const lb = box.querySelector('.lang-box[data-lang="en"]');
    const chip = (c) => lb.querySelector('.achip[data-chan="' + c + '"]');
    const imgOf = (c) => chip(c).parent.querySelector("img");
    t("each channel pill carries the official logo with its words as the alt text", ["ig", "fb", "yt"].map((c) => [imgOf(c).getAttribute("src"), imgOf(c).getAttribute("alt")]), [["assets/logos/instagram.png", "Instagram"], ["assets/logos/facebook.png", "Facebook"], ["assets/logos/youtube.svg", "YouTube"]]);
    t("each mark also shows the language letters", ["ig", "fb", "yt"].map((c) => chip(c).parent.querySelector(".mk-lang").textContent), ["EN", "EN", "EN"]);
    const yt = imgOf("yt").parent;
    t("the YouTube mark is a link to YouTube that opens in a new tab with rel noopener", [yt.tagName, yt.getAttribute("href"), yt.getAttribute("target"), yt.getAttribute("rel")], ["A", "https://www.youtube.com/", "_blank", "noopener"]);
    t("the Instagram and Facebook marks are not links", ["ig", "fb"].map((c) => imgOf(c).parent.tagName), ["SPAN", "SPAN"]);
    const insideButton = (n) => { for (let x = n; x; x = x.parent) { if (x.tagName === "BUTTON") { return true; } } return false; };
    t("no link sits inside a button (every mark is outside the pill it belongs to)", box.all().filter((n) => n.tagName === "A").some(insideButton), false);
    const before = chip("yt").getAttribute("aria-pressed");
    await h.click(yt);
    t("pressing the YouTube link does not toggle the YouTube channel", chip("yt").getAttribute("aria-pressed"), before);
    await h.click(chip("yt"));
    const fresh = h.doc.byId.sheetBody.querySelector('.lang-box[data-lang="en"]').querySelector('.achip[data-chan="yt"]');
    t("pressing the pill itself still toggles the channel", fresh.getAttribute("aria-pressed"), before === "true" ? "false" : "true");
    t("every YouTube image in the window sits inside a YouTube link", box.all().filter((n) => n.tagName === "IMG" && n.getAttribute("alt") === "YouTube").every((n) => n.parent && n.parent.tagName === "A" && n.parent.getAttribute("href") === "https://www.youtube.com/"), true);
    // a missing file falls back to the words (YouTube stays a link)
    const bad = imgOf("ig"); h.fire(bad, "error");
    t("a missing logo file falls back to the network name in words", chip("ig").parent.querySelector(".mk-word") && chip("ig").parent.querySelector(".mk-word").textContent, "Instagram");
    const ytImg = imgOf("yt"); const ytA = ytImg.parent; h.fire(ytImg, "error");
    t("a missing YouTube file falls back to the word and the link stays", [ytA.querySelector(".mk-word") && ytA.querySelector(".mk-word").textContent, ytA.tagName], ["YouTube", "A"]);
}
{
    // the calendar list shows the real logo and language beside each post
    const h = await scan("en", "queue");
    const imgs = h.doc.byId.calHost.all().filter((n) => n.tagName === "IMG" && /Instagram|Facebook/.test(n.getAttribute("alt") || ""));
    t("Queue rows show the real logo instead of letters", [imgs.length > 0, /\bIG\b/.test(h.text(h.doc.byId.calHost))], [true, false]);
}
// ---------------------------------------------------------------------------------------------------------
// 6. Q3, Q4, Q5
// ---------------------------------------------------------------------------------------------------------
t("Q3 the date field has room (a wide group, not clipped)", /\.np-date-group\s*\{[^}]*min-width:\s*1[4-9]\d px|\.np-date-group\s*\{[^}]*min-width:\s*[2-9]\d\dpx|\.np-date-group\s*\{[^}]*min-width:\s*1[4-9]\dpx/.test(styles), true);
t("Q4 the browser's grey Choose files button is hidden behind an outlined pill label", [/np-file-input\s*\{[^}]*opacity:\s*0/.test(styles), /el\("label", "btn-line np-file"\)/.test(code)], [true, true]);
{
    const h = await scan("en", "month");
    await h.click(h.doc.byId.newPostBtn);
    const lb = h.doc.byId.sheetBody.querySelector('.lang-box[data-lang="en"]');
    t("Q4 the pill reads Choose files and still holds the real file input", [h.text(lb.querySelector(".np-file")).includes("Choose files"), !!lb.querySelector(".np-file input[type=file]")], [true, true]);
    t("Q5 a channel pill that is off has no empty reserved gap (no tick node)", lb.querySelector('.achip[data-chan="ig"]').querySelector(".tick"), null);
}
// ---------------------------------------------------------------------------------------------------------
// 7. Worker: S1 and S2 saves are atomic (env.DB.batch), S3 rate limit, C7 YouTube ready flag
// ---------------------------------------------------------------------------------------------------------
// A batch that behaves like D1's: all statements or none (BEGIN, COMMIT, ROLLBACK on the real in memory SQLite).
function atomic(env, failWhen) {
    const real = env.DB;
    let seen = 0;
    const DB = {
        prepare(sql) {
            const st = real.prepare(sql);
            if (failWhen && failWhen.test(sql)) {
                const run = st.run;
                st.run = async () => { seen++; if (seen === failWhen.at) { throw new Error("D1 stopped here (test)"); } return run(); };
            }
            return st;
        },
        batch: async (list) => { env.raw.exec("BEGIN"); try { const res = []; for (const s of list) { res.push(await s.run()); } env.raw.exec("COMMIT"); return res; } catch (e) { env.raw.exec("ROLLBACK"); throw e; } }
    };
    env.DB = DB;
    return env;
}
const slotsBody = (n, time) => ({ slots: Array.from({ length: n }, (_, i) => ({ dow: 1 + (i % 5), time: time || "09:00", type: "any", scope: "all" })) });
{
    const env = makeEnv();
    const first = await call(env, "rhythm", { body: slotsBody(2) });
    t("S1 a first rhythm saves (2 slots)", [first.status, rows(env, "SELECT * FROM sched_rhythm_slot").length], [200, 2]);
    atomic(env, Object.assign(/INSERT INTO sched_rhythm_slot/, { at: 3 }));
    let threw = false, res = null;
    try { res = await call(env, "rhythm", { body: slotsBody(5, "10:00") }); } catch (e) { threw = true; }
    t("S1 D1 stops in the middle of a rhythm save: the call fails", threw || (res && res.status >= 400), true);
    t("S1 and the old rhythm is still whole (nothing half written, nothing deleted)", rows(env, "SELECT dow, time_local FROM sched_rhythm_slot ORDER BY position").map((r) => r.dow + " " + r.time_local), ["1 09:00", "2 09:00"]);
    const env2 = atomic(makeEnv());
    const ok = await call(env2, "rhythm", { body: slotsBody(3) });
    t("S1 with no failure the new rhythm replaces the old and is logged", [ok.status, rows(env2, "SELECT * FROM sched_rhythm_slot").length, rows(env2, "SELECT * FROM sched_log WHERE event = 'rhythm'").length], [200, 3, 1]);
    t("S1 the rhythm route writes only through env.DB.batch (no loose DELETE or INSERT run)", /async function rhythmAction[\s\S]*?await env\.DB\.batch\(stmts\)/.test(read("worker/social-posts-routes.mjs")), true);
}
{
    const env = makeEnv();
    for (const c of ["apex-instagram-en", "apex-facebook-en"]) { await enable(env, c); }
    const en = await upload(env, mp4Bytes(9000));
    const body = {
        title: "T", scheduled_local: localOf(T0 + 26 * HOUR),
        items: [{ connection_id: "apex-instagram-en", format: "ig_reel", caption: "EN", media_ids: [en.id], alt_texts: [""] }, { connection_id: "apex-facebook-en", format: "fb_reel", caption: "EN", media_ids: [en.id], alt_texts: [""] }],
        youtube: [{ language: "en", title: "A title", description: "d" }]
    };
    atomic(env, Object.assign(/INSERT INTO sched_youtube_post/, { at: 1 }));
    let res = null; try { res = await call(env, "create", { body }); } catch (e) { res = { status: 500 }; }
    t("S2 the YouTube video insert fails: the call fails", res.status >= 400, true);
    t("S2 and no group, no draft, no YouTube video and no log row is left behind", [rows(env, "SELECT * FROM sched_group").length, rows(env, "SELECT * FROM sched_item").length, rows(env, "SELECT * FROM sched_youtube_post").length, rows(env, "SELECT * FROM sched_log WHERE event = 'create'").length], [0, 0, 0, 0]);
    const env2 = atomic(makeEnv());
    for (const c of ["apex-instagram-en", "apex-facebook-en"]) { await enable(env2, c); }
    const en2 = await upload(env2, mp4Bytes(9000));
    body.items.forEach((i) => { i.media_ids = [en2.id]; });
    const good = await call(env2, "create", { body });
    t("S2 with no failure the create works (2 drafts and 1 YouTube video, 3 logs)", [good.status, good.json.items.length, good.json.youtube.length, rows(env2, "SELECT * FROM sched_log WHERE event = 'create'").length, rows(env2, "SELECT * FROM sched_item WHERE status = 'draft'").length], [200, 2, 1, 3, 3]);
}
{
    const lim = { SOCIAL_LIMITER: { limit: async () => ({ success: false }) } };
    const env = makeEnv(lim);
    const r = await call(env, "rhythm", { body: slotsBody(1) }), f = await call(env, "focus", { body: { focus: "instagram" } });
    t("S3 rhythm and focus are on the rate limit list", [r.status, f.status], [429, 429]);
}
{
    const withTable = await call(makeEnv(), "list", { query: { month: "2026-12" } });
    const without = await call(makeEnv({}, { noPostWindow: true, noYoutubePosting: true }), "list", { query: { month: "2026-12" } });
    t("C7 the list says whether YouTube videos can be saved yet", [withTable.json.youtube_ready, without.json.youtube_ready], [true, false]);
    const store = storeOf(); store.extra.youtube_accounts = [{ id: "apex-youtube-en", language: "en", name: "Apex YT", state: "connected" }]; store.extra.youtube_ready = false;
    const h = makeHarness({ server: fakeWorker(store), now: NOWMS }); await h.start(); await h.click(h.doc.byId.newPostBtn);
    const yt = h.doc.byId.sheetBody.querySelector('.lang-box[data-lang="en"]').querySelector('.achip[data-chan="yt"]');
    t("C7 before the migration the YouTube pill is greyed and says not available yet", [yt.disabled, /not available yet/.test(h.text(yt))], [true, true]);
    const store2 = storeOf(); store2.extra.youtube_accounts = [{ id: "apex-youtube-en", language: "en", name: "Apex YT", state: "connected" }]; store2.extra.youtube_ready = true;
    const h2 = makeHarness({ server: fakeWorker(store2), now: NOWMS }); await h2.start(); await h2.click(h2.doc.byId.newPostBtn);
    const yt2 = h2.doc.byId.sheetBody.querySelector('.lang-box[data-lang="en"]').querySelector('.achip[data-chan="yt"]');
    t("C7 once the table is there the pill works", [yt2.disabled, /not available yet/.test(h2.text(yt2))], [false, false]);
}
// C4: "Put in next free slot" loads every month of its 60 day look-ahead first
{
    const thu = (d) => fakeItem({ id: "f" + d, status: "scheduled", approved_by: "x", scheduled_local: d + " 09:00", caption: "Filled " + d });
    const filled = ["2026-12-31", "2027-01-07", "2027-01-14", "2027-01-21", "2027-01-28", "2027-02-04", "2027-02-11", "2027-02-18"].map(thu);
    const draft = fakeItem({ id: "dTip", status: "draft", scheduled_local: null, scheduled_for_ms: null, caption: "Reply the same day", media_ids: ["mA"], format: "ig_image" });
    const media = [{ id: "mA", kind: "image", mime: "image/jpeg", bytes: 4000, width: 1080, height: 1350, alt_text: null, check_state: "ok" }];
    const store = { items: filled.concat([draft]), media, extra: { youtube_accounts: [], youtube_plans: [], rhythm: { saved: true, slots: [{ id: "s1", dow: 4, time: "09:00", type: "any", scope: "all" }] }, focus: "instagram", stats: {} } };
    const h = makeHarness({ server: fakeWorker(store), now: NOWMS }); await h.start();
    const card = h.doc.byId.trayBox.querySelectorAll(".tcard").find((c) => /Reply the same day/.test(h.text(c)));
    await h.click(h.byText("Put in next free slot", card)[0]);
    const up = h.calls.filter((c) => c.method === "POST");
    t("C4 every Thursday up to Feb 18 is filled (February is not on screen yet): the draft goes to Feb 25, not into a filled February slot", [up.length, up[0] && up[0].body.scheduled_local], [1, "2027-02-25 09:00"]);
}
finish();
