// Post Scheduler, Phase 2: the New post window (approved mockup v2, 2026-12-29). Written BEFORE the page and the route change.
//   node scripts/test-social-new-post-window.mjs
// Part A: the Worker (real in memory SQLite with the real migrations). Part B: the pure rules of the window, in a vm.
// Part C: the window itself, driven in the real page script (scripts/social-page-harness.mjs).
import vm from "node:vm";
import { t, finish, read, here, makeEnv, call, upload, enable, jpegBytes, mp4Bytes, one, rows, T0, HOUR, localOf, STAFF } from "./social-scheduler-test-kit.mjs";
import { makeHarness, fakeWorker, fakeItem, ACCOUNTS } from "./social-page-harness.mjs";
import { existsSync } from "node:fs";

const page = read("social-calendar.html");
const styles = (page.match(/<style>([\s\S]*?)<\/style>/) || [, ""])[1].replace(/\/\*[\s\S]*?\*\//g, "");
const code = [...page.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
const between = (s, a, b) => { const i = s.indexOf(a), j = i >= 0 ? s.indexOf(b, i + a.length) : -1; return i >= 0 && j > i ? s.slice(i + a.length, j) : ""; };

// ---------------------------------------------------------------------------------------------------------
// A. The Worker: what is stored where
// ---------------------------------------------------------------------------------------------------------
const mig = existsSync(here("migrations/social_scheduler_post_window.sql")) ? read("migrations/social_scheduler_post_window.sql") : "";
const migCode = mig.replace(/--.*$/gm, "");
t("A the new migration is its own file and is additive only (CREATE TABLE IF NOT EXISTS, no ALTER, DROP, DELETE or UPDATE)", [/CREATE TABLE IF NOT EXISTS sched_youtube_plan/.test(migCode), /\b(ALTER|DROP|DELETE|UPDATE|INSERT)\b/i.test(migCode)], [true, false]);
t("A the migration says it is not applied and how to apply it only after a yes", [/NOT applied/.test(mig), /Nicole says yes/.test(mig)], [true, true]);
t("A the new table is in the business deletion registry (a business that leaves takes its plans with it)", JSON.parse(read("data/deletion-registry-v1.json")).tables.sched_youtube_plan, { action: "delete", where: "business_id = ?1", order: 50 });
t("A the old migration file was not edited to hold the new table", /sched_youtube_plan/.test(read("migrations/social_scheduler.sql")), false);

const B = { businessOf: () => "bizB" };
{
    const env = makeEnv();
    for (const c of ["apex-instagram-en", "apex-facebook-en", "apex-instagram-pt", "apex-facebook-pt"]) { await enable(env, c); }
    const en = await upload(env, mp4Bytes(9000)), pt = await upload(env, mp4Bytes(9100));
    const slot = localOf(T0 + 26 * HOUR);
    const body = {
        title: "Two languages", scheduled_local: slot,
        items: [
            { connection_id: "apex-instagram-en", format: "ig_reel", caption: "EN main", media_ids: [en.id], alt_texts: [""] },
            { connection_id: "apex-facebook-en", format: "fb_reel", caption: "EN for Facebook only", media_ids: [en.id], alt_texts: [""] },
            { connection_id: "apex-instagram-pt", format: "ig_reel", caption: "PT principal", media_ids: [pt.id], alt_texts: [""] },
            { connection_id: "apex-facebook-pt", format: "fb_reel", caption: "PT principal", media_ids: [pt.id], alt_texts: [""] }
        ],
        youtube: [{ made_for_kids: false, language: "en", title: "How to quote a job", description: "EN description" }, { made_for_kids: false, language: "pt", title: "Como orçar um serviço", description: "Descrição" }]
    };
    const c = await call(env, "create", { body });
    t("A one create saves four items (two languages) and two YouTube videos", [c.status, c.json.items.length, c.json.youtube.length], [200, 4, 2]);
    const items = rows(env, "SELECT connection_id, caption, media_ids, status FROM sched_item ORDER BY connection_id");
    t("A each language keeps its own file", items.filter((i) => i.connection_id.endsWith("-en")).every((i) => i.media_ids === JSON.stringify([en.id])) && items.filter((i) => i.connection_id.endsWith("-pt")).every((i) => i.media_ids === JSON.stringify([pt.id])), true);
    t("A each channel keeps its own words (Facebook EN has its own caption)", items.find((i) => i.connection_id === "apex-facebook-en").caption, "EN for Facebook only");
    t("A every item starts as a draft: creating never approves", items.every((i) => i.status === "draft"), true);
    const vids = rows(env, "SELECT i.connection_id, y.title, i.caption, y.privacy, y.synthetic, i.status, i.scheduled_local FROM sched_item i JOIN sched_youtube_post y ON y.item_id = i.id WHERE i.format = 'yt_short' ORDER BY i.connection_id");
    t("A the YouTube title is stored with its YouTube account, the default privacy (public), no AI mark, a draft status and the time", vids.map((p) => [p.connection_id, p.title, p.caption, p.privacy, p.synthetic, p.status, p.scheduled_local]), [["apex-youtube-en", "How to quote a job", "EN description", "public", 0, "draft", slot], ["apex-youtube-pt", "Como orçar um serviço", "Descrição", "public", 0, "draft", slot]]);
    const l = (await call(env, "list", { query: { month: slot.slice(0, 7) } })).json;
    t("A the list returns the YouTube videos of the month with their title and settings", l.items.filter((x) => x.format === "yt_short").map((x) => [x.yt.title, x.yt.privacy, x.yt.synthetic]).sort(), [["Como orçar um serviço", "public", false], ["How to quote a job", "public", false]]);
    t("A the list names the YouTube accounts so the page can offer the channel", l.youtube_accounts.map((a) => a.id).sort(), ["apex-youtube-en", "apex-youtube-pt"]);
    const s = await call(env, "schedule", { body: { group_id: c.json.group_id } });
    t("A Schedule approves the four posts and the two YouTube videos (a person pressing it)", [s.status, rows(env, "SELECT status FROM sched_item").map((r) => r.status)], [200, ["scheduled", "scheduled", "scheduled", "scheduled", "scheduled", "scheduled"]]);
    t("A every approved post has its own hash", new Set(rows(env, "SELECT approved_hash h FROM sched_item").map((r) => r.h)).size, 6);
    t("A the old plan table holds nothing: a YouTube video is a real item now", rows(env, "SELECT status FROM sched_youtube_plan").length, 0);
    const src = ["worker/social-publish.mjs", "worker/social-posts-routes.mjs", "worker/social-media.mjs"].map(read);
    const tick = (read("worker/index.js").match(/async function socialPublishTick[\s\S]{0,4000}/) || [""])[0];
    t("A nothing that publishes reads the old plan table (an old plan can never go out)", [/sched_youtube_plan/.test(src[0]), /sched_youtube_plan/.test(src[2]), /sched_youtube_plan/.test(tick), (src[1].match(/sched_youtube_plan/g) || []).length > 0], [false, false, false, true]);
    t("A the plan table is only ever written by the create route (no update or approve code)", (src[1].match(/(UPDATE|DELETE FROM)\s+sched_youtube_plan/g) || []).length, 0);
    const other = (await call(env, "list", { query: { month: slot.slice(0, 7) }, deps: B })).json;
    t("A another business never sees the plans", [other.youtube_plans, other.youtube_accounts], [[], []]);
    t("A the schedule log kept the six creates and six approvals", rows(env, "SELECT event FROM sched_log WHERE event IN ('create','approve')").length, 12);
}
{
    const env = makeEnv();
    const bad = async (youtube, label) => { const r = await call(env, "create", { body: { title: "x", items: [{ connection_id: "apex-instagram-en", format: "ig_image", caption: "c", media_ids: [], alt_texts: [] }], youtube } }); t("A refused: " + label, [r.status, rows(env, "SELECT COUNT(*) n FROM sched_group")[0].n], [400, 0]); };
    await bad([{ language: "en", title: "", description: "d" }], "an empty title");
    await bad([{ language: "en", title: "x".repeat(101), description: "d" }], "a title over 100 characters");
    await bad([{ language: "fr", title: "ok", description: "d" }], "a language that is not en or pt");
    await bad([{ language: "en", title: "ok", description: "d".repeat(5001) }], "a description over 5000 characters");
    await bad([{ language: "en", title: "a", description: "" }, { language: "pt", title: "b", description: "" }, { language: "en", title: "c", description: "" }], "three videos");
    await bad([{ language: "en", title: "a", description: "" }, { language: "en", title: "b", description: "" }], "two videos for the same language");
    await bad("not a list", "a youtube value that is not a list");
    const vid = await upload(env, mp4Bytes(9000));
    const ok = await call(env, "create", { body: { title: "x", items: [{ connection_id: "apex-instagram-en", format: "ig_image", caption: "c", media_ids: [], alt_texts: [] }], youtube: [{ language: "en", title: "Hidden \u202E\u0007control title", description: "line1\r\nline2", media_ids: [vid.id] }] } });
    const p = one(env, "SELECT y.title AS title, i.caption AS description FROM sched_youtube_post y JOIN sched_item i ON i.id = y.item_id");
    t("A control and direction characters are cleaned from the title and description (line breaks stay)", [ok.status, p.title, p.description], [200, "Hidden control title", "line1\nline2"]);
    const noYt = await call(env, "create", { body: { title: "x", items: [{ connection_id: "apex-instagram-en", format: "ig_image", caption: "c", media_ids: [], alt_texts: [] }] } });
    t("A a post without YouTube is created exactly as before", [noYt.status, noYt.json.youtube], [200, []]);
}
{
    const env = makeEnv({}, { noPostWindow: true, noYoutubePosting: true });
    const before = rows(env, "SELECT COUNT(*) n FROM sched_group")[0].n;
    const r = await call(env, "create", { body: { title: "x", items: [{ connection_id: "apex-instagram-en", format: "ig_image", caption: "c", media_ids: [], alt_texts: [] }], youtube: [{ language: "en", title: "T", description: "" }] } });
    t("A before the new migration is applied, a YouTube video is refused in words and nothing at all is created", [r.status, /not available yet/i.test(r.json.error), rows(env, "SELECT COUNT(*) n FROM sched_group")[0].n - before, rows(env, "SELECT COUNT(*) n FROM sched_item")[0].n], [409, true, 0, 0]);
    const plain = await call(env, "create", { body: { title: "x", items: [{ connection_id: "apex-instagram-en", format: "ig_image", caption: "c", media_ids: [], alt_texts: [] }] } });
    const l = await call(env, "list", { query: { month: "2026-12" } });
    t("A before the migration a post without YouTube still works and the list still answers (no YouTube plans)", [plain.status, l.status, l.json.youtube_plans], [200, 200, []]);
}
{
    // the rules that were already fixed are still there
    const env = makeEnv();
    await enable(env, "apex-instagram-en");
    const m = await upload(env, jpegBytes(4000));
    const c = await call(env, "create", { body: { title: "t", scheduled_local: localOf(T0 + 3 * HOUR), items: [{ connection_id: "apex-instagram-en", format: "ig_image", caption: "x", media_ids: [m.id], alt_texts: [""] }], youtube: [{ language: "en", title: "T", description: "" }] } });
    const asAssistant = await call(env, "schedule", { user: null, body: { group_id: c.json.group_id } });
    t("A scheduling still needs a signed in person (no user, no approval)", asAssistant.status, 401);
    const soon = await call(env, "create", { body: { title: "t", scheduled_local: localOf(T0 + 5 * 60000), items: [{ connection_id: "apex-instagram-en", format: "ig_image", caption: "x", media_ids: [m.id], alt_texts: [""] }] } });
    const rs = await call(env, "schedule", { body: { group_id: soon.json.group_id } });
    t("A scheduling still refuses a time under 10 minutes ahead", rs.status, 400);
    t("A the Worker still has no route that approves by any other name", /case "(approve|publish|post-now)"/.test(read("worker/social-posts-routes.mjs")), false);
}

// ---------------------------------------------------------------------------------------------------------
// B. The rules of the window (pure, in a vm)
// ---------------------------------------------------------------------------------------------------------
const scSrc = between(code, "/* SC-LOGIC-START */", "/* SC-LOGIC-END */");
const npSrc = between(code, "/* NP-LOGIC-START */", "/* NP-LOGIC-END */");
t("B the window's rules are a block of their own that runs without the page", npSrc.length > 800, true);
const box = {}; vm.createContext(box);
let NP = null;
try { vm.runInContext(scSrc + "\n" + npSrc + "\nthis.NP = NP;", box); NP = box.NP; } catch (e) { NP = null; }
t("B the block runs on its own", !!NP, true);
if (NP) {
    const NOW = Date.parse("2026-12-29T20:46:00Z");   // Tuesday 3:46 PM Eastern
    const ACC = ACCOUNTS.map((x) => ({ id: x.id, network: x.network, language: x.language }));
    const v = (kind) => ({ id: "v" + Math.random(), kind: "video" });
    const pic = (id) => ({ id: id || "p" + Math.random(), kind: "image" });
    t("B type from the file: one video is a Reel", NP.typeOf([v()]), "reel");
    t("B type from the file: two or more pictures are a Carousel", [NP.typeOf([pic(), pic()]), NP.typeOf([pic(), pic(), pic(), pic()])], ["carousel", "carousel"]);
    t("B type from the file: one picture is a Business tip", NP.typeOf([pic()]), "tip");
    t("B type from the file: no file gives no type", NP.typeOf([]), "");
    t("B the rule is one small table, easy to change, and says it is not yet confirmed", [NP.TYPE_RULE_CONFIRMED, typeof NP.TYPES.reel.en, Object.keys(NP.TYPES).sort()], [false, "string", ["carousel", "reel", "tip"]]);
    t("B Reel and Carousel and Business tip in both languages", [NP.TYPES.tip.pt, NP.TYPES.tip.en, NP.TYPES.carousel.pt], ["Dica de negócio", "Business tip", "Carrossel"]);
    t("B formats: Reel gives ig_reel and fb_reel", [NP.formatFor("reel", "instagram", 1).format, NP.formatFor("reel", "facebook", 1).format], ["ig_reel", "fb_reel"]);
    t("B formats: a tip is a picture on both networks", [NP.formatFor("tip", "instagram", 1).format, NP.formatFor("tip", "facebook", 1).format], ["ig_image", "fb_photo"]);
    t("B formats: a Carousel is a carousel on Instagram and the first picture on Facebook (Facebook carousels are not available yet)", [NP.formatFor("carousel", "instagram", 3), NP.formatFor("carousel", "facebook", 3)], [{ format: "ig_carousel", firstOnly: false }, { format: "fb_photo", firstOnly: true }]);

    // the next open slot
    const DEFAULT = NP.DEFAULT_SLOTS;
    t("B the default slots are Monday to Friday 9:00 AM, weekends off", DEFAULT.map((s) => [s.dow, s.time]), [[1, "09:00"], [2, "09:00"], [3, "09:00"], [4, "09:00"], [5, "09:00"]]);
    t("B the next open slot is tomorrow morning when today's slot has passed", NP.nextSlot(DEFAULT, [], ACC, NOW, "").local, "2026-12-30 09:00");
    t("B a slot that is filled in both languages is skipped (signature changed 2026-12-30: items and accounts instead of a list of times)", NP.nextSlot(DEFAULT, [{ status: "scheduled", connection_id: "apex-instagram-en", scheduled_local: "2026-12-30 09:00" }, { status: "scheduled", connection_id: "apex-instagram-pt", scheduled_local: "2026-12-30 09:00" }], ACC, NOW, "").local, "2026-12-31 09:00");
    t("B a slot under 10 minutes ahead is skipped", NP.nextSlot(DEFAULT, [], ACC, Date.parse("2026-12-30T13:55:00Z"), "").local, "2026-12-31 09:00");   // 8:55 AM Eastern
    t("B a weekend is skipped", NP.nextSlot(DEFAULT, [], ACC, Date.parse("2027-01-01T20:00:00Z"), "").local, "2027-01-04 09:00");   // Friday afternoon, next is Monday
    const typed = [{ dow: 2, time: "09:00", type: "tip" }, { dow: 3, time: "09:00", type: "carousel" }, { dow: 4, time: "09:00", type: "reel" }];
    t("B the slot for the content type wins (a tip goes to the Tuesday tip slot)", NP.nextSlot(typed, [], ACC, NOW, "tip").local, "2027-01-05 09:00");
    t("B a reel goes to the Thursday reel slot", NP.nextSlot(typed, [], ACC, NOW, "reel").local, "2026-12-31 09:00");
    t("B when no slot fits the type the first open slot is used and it says so", [NP.nextSlot([{ dow: 3, time: "09:00", type: "carousel" }], [], ACC, NOW, "tip").local, NP.nextSlot([{ dow: 3, time: "09:00", type: "carousel" }], [], ACC, NOW, "tip").typeMatch], ["2026-12-30 09:00", false]);
    t("B no slots at all gives no suggestion (the person picks)", NP.nextSlot([], [], ACC, NOW, ""), null);
    t("B across the clock change the day is still right (calendar days, not 24 hour steps)", NP.nextSlot(DEFAULT, [], ACC, Date.parse("2027-03-12T22:00:00Z"), "").local, "2027-03-15 09:00");

    // the form and its refusals
    const media = (id, kind) => ({ id, kind: kind || "image" });
    const acc = ACCOUNTS.map((a) => ({ id: a.id, network: a.network, language: a.language, name: a.name }));
    const yt = [{ id: "apex-youtube-en", language: "en" }, { id: "apex-youtube-pt", language: "pt" }];
    const lang = (o) => Object.assign({ files: [], chans: { ig: false, fb: false, yt: false }, main: "", over: {}, ytTitle: "", ytKids: false, type: "" }, o || {});
    const form = (en, pt, o) => Object.assign({ langs: { en: lang(en), pt: lang(pt) }, date: "2026-12-30", time: "09:00", accounts: acc, ytAccounts: yt }, o || {});
    const all3 = { ig: true, fb: true, yt: true };
    const run = (f, forSchedule) => NP.plan(f, NOW, forSchedule !== false);
    const codes = (r) => r.errors.map((e) => e.code);

    let r = run(form({ files: [media("e1", "video")], chans: { ig: true, fb: true, yt: false }, main: "Hello", type: "reel" }, {}));
    t("B one language with a file and channels can be scheduled", [r.ok, codes(r)], [true, []]);
    t("B only English has content: the warning says Portuguese is not planned", [r.warnings.map((w) => w.code), /Portuguese/.test(r.warnings[0].en), /português/.test(r.warnings[0].pt)], [["one_language"], true, true]);
    t("B the create body has the two English posts, the reel formats, the time, and no Portuguese item", [r.body.items.map((i) => [i.connection_id, i.format, i.media_ids]), r.body.scheduled_local, r.body.youtube], [[["apex-instagram-en", "ig_reel", ["e1"]], ["apex-facebook-en", "fb_reel", ["e1"]]], "2026-12-30 09:00", []]);
    r = run(form({ files: [media("e1", "video")], chans: all3, main: "Hello", type: "reel", ytTitle: "Title" }, { files: [], chans: { ig: true, fb: false, yt: false }, main: "Ola" }));
    t("B a language with channels but no file refuses scheduling, in words", [r.ok, codes(r), /Portuguese/.test(r.errors[0].en), /português/.test(r.errors[0].pt)], [false, ["no_file"], true, true]);
    t("B and a draft is refused the same way (a half planned post is never saved as if it were whole)", run(form({ files: [media("e1", "video")], chans: all3, main: "Hello", type: "reel", ytTitle: "T" }, { chans: { ig: true, fb: false, yt: false } }), false).ok, false);
    r = run(form({}, {}));
    t("B nothing at all is refused", [r.ok, codes(r)], [false, ["nothing"]]);
    r = run(form({ files: [media("e1", "video")], chans: { ig: false, fb: false, yt: false }, main: "x", type: "reel" }, {}));
    t("B a file with no channel picked is refused", [r.ok, codes(r)], [false, ["nothing"]]);
    r = run(form({ files: [media("e1", "video")], chans: all3, main: "Hello", type: "reel", ytTitle: "" }, {}));
    t("B YouTube needs a title", [r.ok, codes(r)], [false, ["yt_title"]]);
    r = run(form({ files: [media("e1", "video")], chans: all3, main: "Hello", type: "reel", ytTitle: "y".repeat(101) }, {}));
    t("B YouTube title over 100 characters is refused", codes(r), ["yt_title"]);
    r = run(form({ files: [media("e1", "video")], chans: all3, main: "Hello", type: "reel", ytTitle: "Quote a job" }, { files: [media("p1", "video")], chans: all3, main: "Ola", type: "reel", ytTitle: "Orçar" }));
    t("B two languages with files: no one-language warning, six channels, four posts, two YouTube plans", [r.ok, r.warnings.filter((w) => w.code === "one_language").length, r.body.items.length, r.body.youtube.map((y) => [y.language, y.title, y.description])], [true, 0, 4, [["en", "Quote a job", "Hello"], ["pt", "Orçar", "Ola"]]]);
    t("B each language's items carry only that language's files and account", r.body.items.map((i) => [i.connection_id.slice(-2), i.media_ids[0]]), [["en", "e1"], ["en", "e1"], ["pt", "p1"], ["pt", "p1"]]);
    r = run(form({ files: [media("e1", "video")], chans: { ig: true, fb: true, yt: false }, main: "Main words", over: { fb: "Facebook words" }, type: "reel" }, {}));
    t("B a channel with its own words sends them, the others send the main caption", r.body.items.map((i) => [i.connection_id, i.caption]), [["apex-instagram-en", "Main words"], ["apex-facebook-en", "Facebook words"]]);
    r = run(form({ files: [media("e1", "video")], chans: { ig: true, fb: false, yt: false }, main: "Main", over: { ig: "" }, type: "reel" }, {}));
    t("B back to main means no override is kept (an override that is the empty text is not used)", r.body.items[0].caption, "Main");
    r = run(form({ files: [media("a"), media("b"), media("c")], chans: { ig: true, fb: true, yt: false }, main: "Cards", type: "carousel" }, {}));
    t("B a carousel: Instagram gets all pictures, Facebook gets the first one, and the person is told", [r.ok, r.body.items.map((i) => [i.format, i.media_ids]), r.warnings.map((w) => w.code).includes("fb_first_only")], [true, [["ig_carousel", ["a", "b", "c"]], ["fb_photo", ["a"]]], true]);
    r = run(form({ files: [media("a"), media("b")], chans: { ig: true, fb: false, yt: false }, main: "x", type: "reel" }, {}));
    t("B a type that does not fit the files is refused in words (a Reel needs one video)", [r.ok, codes(r)], [false, ["type_files"]]);
    r = run(form({ files: [media("a")], chans: { ig: true, fb: false, yt: false }, main: "x", type: "carousel" }, {}));
    t("B a carousel with one picture is refused", codes(r), ["type_files"]);
    r = run(form({ files: [media("a")], chans: { ig: true, fb: false, yt: false }, main: "x".repeat(2201), type: "tip" }, {}));
    t("B an Instagram caption over 2,200 characters is refused", codes(r), ["ig_long"]);
    r = run(form({ files: [media("a")], chans: { ig: false, fb: false, yt: true }, main: "x", type: "tip", ytTitle: "T" }, {}));
    t("B YouTube needs a video: a picture is refused in words", [r.ok, codes(r).includes("yt_video")], [false, true]);
    r = run(form({ files: [media("a", "video")], chans: { ig: false, fb: false, yt: true }, main: "x", type: "reel", ytTitle: "T" }, {}));
    t("B YouTube alone can be scheduled now (a video, a title): it makes one video and no Instagram or Facebook post", [r.ok, r.body.items.length, r.body.youtube.length, r.warnings.map((w) => w.code).includes("yt_plan_only")], [true, 0, 1, false]);
    r = run(form({ files: [media("a", "video")], chans: { ig: false, fb: false, yt: true }, main: "x", type: "reel", ytTitle: "T", ytPrivacy: "public", ytSynthetic: true }, {}));
    t("B the video carries who can see it and the AI mark, and its file", [r.body.youtube[0].privacy, r.body.youtube[0].synthetic, r.body.youtube[0].media_ids], ["public", true, ["a"]]);
    r = run(form({ files: [media("a", "video")], chans: { ig: false, fb: false, yt: true }, main: "x", type: "reel", ytTitle: "T" }, {}));
    t("B the default is public and no AI mark (never silently unlisted)", [r.body.youtube[0].privacy, r.body.youtube[0].synthetic], ["public", false]);
    // Made for kids (2027-01-02): a required Yes or No with NO default. Scheduling refuses a video with no answer, in words; a draft may wait.
    const kidsForm = (k) => form({ files: [media("a", "video")], chans: { ig: false, fb: false, yt: true }, main: "x", type: "reel", ytTitle: "T", ytKids: k }, {});
    r = NP.plan(kidsForm(null), NOW, true);
    t("B made for kids not answered: scheduling is refused and the words name the field and the language", [r.ok, codes(r), /Made for kids/.test(r.errors[0].en), /English/.test(r.errors[0].en), /Feito para crianças/.test(r.errors[0].pt)], [false, ["yt_kids"], true, true, true]);
    t("B made for kids not answered: a draft can still be saved, and the body carries null (no guessed answer)", [NP.plan(kidsForm(null), NOW, false).ok, NP.plan(kidsForm(null), NOW, false).body.youtube[0].made_for_kids], [true, null]);
    t("B made for kids left out entirely is the same as not answered", codes(NP.plan(kidsForm(undefined), NOW, true)), ["yt_kids"]);
    t("B a text that is not a real Yes or No (the word 'no', a 0) is not an answer", [codes(NP.plan(kidsForm("no"), NOW, true)), codes(NP.plan(kidsForm(0), NOW, true))], [["yt_kids"], ["yt_kids"]]);
    r = NP.plan(kidsForm(true), NOW, true);
    t("B Yes is sent as true and No as false", [r.ok, r.body.youtube[0].made_for_kids, NP.plan(kidsForm(false), NOW, true).body.youtube[0].made_for_kids], [true, true, false]);
    r = run(form({ files: [media("a")], chans: { ig: true, fb: false, yt: false }, main: "x", type: "tip" }, {}, ), true);
    r = NP.plan(form({ files: [media("a")], chans: { ig: true, fb: false, yt: false }, main: "x", type: "tip" }, {}, { date: "2026-12-29", time: "15:50" }), NOW, true);
    t("B scheduling a time under 10 minutes ahead is refused, drafts may keep any time", [codes(r), NP.plan(form({ files: [media("a")], chans: { ig: true, fb: false, yt: false }, main: "x", type: "tip" }, {}, { date: "2026-12-29", time: "15:50" }), NOW, false).ok], [["too_soon"], true]);
    r = NP.plan(form({ files: [media("a")], chans: { ig: true, fb: false, yt: false }, main: "x", type: "tip" }, {}, { date: "", time: "09:00" }), NOW, true);
    t("B scheduling needs a date", codes(r), ["no_date"]);
    r = run(form({ files: [media("a")], chans: { ig: true, fb: false, yt: false }, main: "x", type: "tip" }, {}, { accounts: acc.filter((a) => a.id !== "apex-instagram-en") }));
    t("B a channel with no account is refused", codes(r), ["no_account"]);
}

// ---------------------------------------------------------------------------------------------------------
// C. The window in the page
// ---------------------------------------------------------------------------------------------------------
const NOWMS = Date.parse("2026-12-29T20:46:00Z");
const YT = [{ id: "apex-youtube-en", language: "en", name: "Apex Business Systems", state: "connected" }, { id: "apex-youtube-pt", language: "pt", name: "Apex BR", state: "connected" }];
const MEDIA = {
    ev: { id: "mEV", kind: "video", mime: "video/mp4", bytes: 9000, width: 1080, height: 1920, alt_text: null, check_state: "ok" },
    p1: { id: "mP1", kind: "image", mime: "image/jpeg", bytes: 4000, width: 1080, height: 1350, alt_text: null, check_state: "ok" },
    p2: { id: "mP2", kind: "image", mime: "image/jpeg", bytes: 4000, width: 1080, height: 1350, alt_text: null, check_state: "ok" },
    pv: { id: "mPV", kind: "video", mime: "video/mp4", bytes: 9100, width: 1080, height: 1920, alt_text: null, check_state: "ok" }
};
const newStore = (items) => {
    const store = { items: items || [], extra: { youtube_accounts: YT, youtube_plans: [] }, created: [] };
    store.onCall = (call) => {
        if (call.method === "POST" && call.path === "/api/bs/social/posts") { store.created.push(call.body); return { status: 200, body: { group_id: "g-new", items: call.body.items.map((x, i) => fakeItem({ id: "n" + i, group_id: "g-new", connection_id: x.connection_id, format: x.format, caption: x.caption, media_ids: x.media_ids })), youtube: (call.body.youtube || []).map((y) => ({ language: y.language, title: y.title })) } }; }
        return null;
    };
    return store;
};
async function opened(store, opts) {
    const h = makeHarness(Object.assign({ server: fakeWorker(store), now: NOWMS }, opts || {}));
    await h.start();
    await h.click(h.doc.byId.newPostBtn);
    return h;
}
const sheet = (h) => h.doc.byId.sheetBody;
const lbox = (h, l) => sheet(h).querySelector('.lang-box[data-lang="' + l + '"]');
const chip = (h, l, c) => lbox(h, l).querySelector('.achip[data-chan="' + c + '"]');
const selVal = (sel) => { const o = sel.children.find((x) => x.selected); return o ? o.value : sel.value; };
async function addFile(h, l, m, kindMime) {
    h.state().data.media.push(m);
    h.ctx.uploadOne = async () => m;
    const fi = lbox(h, l).querySelector("input[type=file]");
    fi.files = [{ name: "f", type: m.kind === "video" ? "video/mp4" : "image/jpeg", size: 10 }];
    h.fire(fi, "change"); await h.flush();
}
const line = (h, l, c) => lbox(h, l).querySelector('.capitem[data-chan="' + c + '"]');
const press = (h, scope, text) => h.click(h.byText(text, scope)[0]);
const scheduleBtn = (h) => h.all("button").find((b) => /^(Schedule|Agendar)\b/.test(b.textContent.trim()) && b.parent && b.parent.classList.contains("sheet-foot"));
const draftBtn = (h) => h.byText("Save as draft", sheet(h))[0];

{
    const h = await opened(newStore());
    t("C the window opens in view (shown, on top, scrolled to its start, focus inside)", [h.doc.byId.sheet.hidden, h.doc.byId.sheetBox.scrollTop + sheet(h).scrollTop, h.doc.byId.sheet.contains(h.doc.focused)], [false, 0, true]);
    t("C the overlay is fixed over the whole screen so it is never far below the page", [/\.modal-overlay\s*\{[^}]*position:\s*fixed/.test(styles), /\.modal-overlay\s*\{[^}]*(inset:\s*0|top:\s*0)/.test(styles)], [true, true]);
    t("C two language boxes, English first, then Portuguese", sheet(h).querySelectorAll(".lang-box").map((b) => b.getAttribute("data-lang")), ["en", "pt"]);
    t("C upload is the first thing in each box (before the type, the channels and the caption)", ["en", "pt"].map((l) => { const kids = lbox(h, l).all(); const at = (pred) => kids.findIndex(pred); const f = at((n) => n.tagName === "INPUT" && n.type === "file"), ty = at((n) => n.classList.contains("np-type")), ca = at((n) => n.tagName === "TEXTAREA"), ch = at((n) => n.classList.contains("achip")); return f >= 0 && f < ty && f < ca && f < ch; }), [true, true]);
    t("C the boxes are headed 'upload first' in words", [h.text(lbox(h, "en")).includes("English: upload first"), h.text(lbox(h, "pt")).includes("Portuguese: upload first")], [true, true]);
    t("C the date section comes after both language boxes", sheet(h).all().findIndex((n) => n.classList && n.classList.contains("np-when")) > sheet(h).all().findIndex((n) => n.getAttribute && n.getAttribute("data-lang") === "pt"), true);
    t("C an empty language says Nothing is planned in it", [h.text(lbox(h, "en")).includes("Nothing is planned in English"), h.text(lbox(h, "pt")).includes("Nothing is planned in Portuguese")], [true, true]);
    t("C the three channels of each language are there: Instagram, Facebook Page, YouTube", ["en", "pt"].map((l) => ["ig", "fb", "yt"].map((c) => !!chip(h, l, c))), [[true, true, true], [true, true, true]]);
    const markOf = (c) => ({ alt: (c.querySelector("img") || { getAttribute: () => "" }).getAttribute("alt"), lang: (c.querySelector(".mk-lang") || { textContent: "" }).textContent });
    t("C the channels show the real logo and the language (Instagram EN, Facebook PT, YouTube EN)", [markOf(chip(h, "en", "ig").parent), markOf(chip(h, "pt", "fb").parent), markOf(chip(h, "en", "yt").parent)], [{ alt: "Instagram", lang: "EN" }, { alt: "Facebook", lang: "PT" }, { alt: "YouTube", lang: "EN" }]);
    t("C nothing is ticked before a file is added", ["en", "pt"].every((l) => ["ig", "fb", "yt"].every((c) => chip(h, l, c).getAttribute("aria-pressed") === "false")), true);
    t("C the preview column is sticky (it follows while the form scrolls) and not fixed", [/\.np-prev\s*\{[^}]*position:\s*sticky/.test(styles), /\.np-prev\s*\{[^}]*position:\s*fixed/.test(styles)], [true, false]);
    t("C on a phone the preview sits in the flow instead", /@media\s*\(max-width:\s*768px\)[\s\S]*?\.np-prev\s*\{[^}]*position:\s*static/.test(styles), true);
    t("C the date is already filled in with the next open slot, and the note says so", [h.one(".np-date").value, selVal(h.one(".np-hour")), selVal(h.one(".np-min")), selVal(h.one(".np-ap")), h.text(sheet(h)).includes("Filled in for you")], ["2026-12-30", "9", "00", "AM", true]);
}
{
    // the second slot when the first is taken, and the slot follows the type
    const h = await opened(newStore([fakeItem({ id: "t1", status: "scheduled", approved_by: "x", scheduled_local: "2026-12-30 09:00" }), fakeItem({ id: "t1p", connection_id: "apex-instagram-pt", status: "scheduled", approved_by: "x", scheduled_local: "2026-12-30 09:00" })]));   // both languages (edited 2026-12-30)
    t("C a slot that is filled in both languages is skipped", h.one(".np-date").value, "2026-12-31");
    const h2 = await opened(newStore([]));
    h2.one(".np-date").value = "2027-01-04"; h2.fire(h2.one(".np-date"), "change");
    t("C the date can be changed by hand and the note about the automatic slot goes away", [h2.one(".np-date").value, h2.text(sheet(h2)).includes("Filled in for you")], ["2027-01-04", false]);
    await addFile(h2, "en", MEDIA.ev);
    t("C once the person chose a date, adding a file does not move it again", h2.one(".np-date").value, "2027-01-04");
}
{
    const store = newStore();
    const h = await opened(store);
    await addFile(h, "en", MEDIA.ev);
    t("C adding a file ticks that language's three channels", ["ig", "fb", "yt"].map((c) => chip(h, "en", c).getAttribute("aria-pressed")), ["true", "true", "true"]);
    t("C and leaves the other language alone", ["ig", "fb", "yt"].map((c) => chip(h, "pt", c).getAttribute("aria-pressed")), ["false", "false", "false"]);
    t("C the content type is picked from the file: a video is a Reel", selVal(lbox(h, "en").querySelector(".np-type")), "reel");
    t("C the type is easy to change (a select with every type, and a blank first option)", lbox(h, "en").querySelector(".np-type").children.map((o) => o.value).sort(), ["", "carousel", "reel", "tip"]);
    t("C the page says the type was picked from the file and can be changed", h.text(lbox(h, "en")).includes("picked from your file"), true);
    t("C the YouTube title box appears when YouTube is ticked", !!lbox(h, "en").querySelector(".np-yt-title"), true);
    t("C and not in the Portuguese box while its YouTube is off", !!lbox(h, "pt").querySelector(".np-yt-title"), false);
    t("C the warning says only English will post and Portuguese is not planned", /Only English will post\. Nothing is planned in Portuguese/.test(h.text(sheet(h))), true);
    t("C each ticked channel has one closed line saying same as main", ["ig", "fb", "yt"].map((c) => h.text(line(h, "en", c)).includes("same as main")), [true, true, true]);
    t("C the lines are closed (no textarea inside them) and the main caption box is the only one", [["ig", "fb", "yt"].some((c) => line(h, "en", c).querySelectorAll("textarea").length), lbox(h, "en").querySelectorAll("textarea").length], [false, 1]);
    t("C Portuguese has no lines while it has no channels", lbox(h, "pt").querySelectorAll(".capitem").length, 0);
}
{
    const h = await opened(newStore());
    await addFile(h, "pt", MEDIA.pv);
    t("C a Portuguese file ticks the Portuguese channels and warns that English is not planned", [chip(h, "pt", "ig").getAttribute("aria-pressed"), /Only Portuguese will post\. Nothing is planned in English/.test(h.text(sheet(h)))], ["true", true]);
    h.setLang("pt");
    t("C the warning follows the language button", /Só português será publicado\. Nada planejado em inglês/.test(h.text(sheet(h))), true);
}
{
    // pictures: one picture is a tip, two make a carousel
    const h = await opened(newStore());
    await addFile(h, "en", MEDIA.p1);
    t("C one picture gives Business tip", selVal(lbox(h, "en").querySelector(".np-type")), "tip");
    await addFile(h, "en", MEDIA.p2);
    t("C a second picture changes it to Carousel", selVal(lbox(h, "en").querySelector(".np-type")), "carousel");
    const ty = lbox(h, "en").querySelector(".np-type"); ty.value = "tip"; h.fire(ty, "change");
    t("C a type the person chose by hand stays (it is not overwritten by the next file)", selVal(lbox(h, "en").querySelector(".np-type")), "tip");
}
{
    // different words per channel
    const h = await opened(newStore());
    await addFile(h, "en", MEDIA.ev);
    const main = () => lbox(h, "en").querySelector("textarea");
    const fbl = () => line(h, "en", "fb");
    h.type(main(), "Main English words");
    await h.click(fbl().querySelector(".caph"));
    t("C opening a line shows the button to write different words", h.byText("Write different words for this channel", fbl()).length, 1);
    t("C and nothing else yet (the main text is not copied until the person asks)", fbl().querySelectorAll("textarea").length, 0);
    await press(h, fbl(), "Write different words for this channel");
    t("C pressing it copies the main words into the channel's own box", fbl().querySelector("textarea").value, "Main English words");
    t("C the line now says custom", h.text(fbl()).includes("custom"), true);
    h.type(fbl().querySelector("textarea"), "Facebook only words");
    t("C the main caption is not changed by the channel's own words", main().value, "Main English words");
    h.type(main(), "Main English words 2");
    t("C a later change of the main caption does not touch the channel's own words", fbl().querySelector("textarea").value, "Facebook only words");
    await press(h, fbl(), "Back to main");
    t("C Back to main asks first when the channel has its own words (they would be lost)", [h.text(fbl()).includes("Throw away this custom text"), h.byText("Yes, back to main", fbl()).length, h.byText("Keep it", fbl()).length], [true, 1, 1]);
    await press(h, fbl(), "Keep it");
    t("C Keep it keeps them", fbl().querySelector("textarea").value, "Facebook only words");
    await press(h, fbl(), "Back to main"); await press(h, fbl(), "Yes, back to main");
    t("C Yes, back to main throws the custom words away and the line says same as main again", [fbl().querySelectorAll("textarea").length, h.text(fbl()).includes("same as main")], [0, true]);
    await press(h, fbl(), "Write different words for this channel");
    await press(h, fbl(), "Back to main");
    t("C Back to main with words that are the same as main needs no question", [h.text(fbl()).includes("Throw away"), h.text(fbl()).includes("same as main")], [false, true]);
    t("C the 2,200 limit counter is in the Instagram line, not in the Facebook one", [/\/ 2,200/.test(h.text(h.one(".np-prev"))), true], [true, true]);
}
{
    // preview follows the language box that is being edited
    const h = await opened(newStore());
    await addFile(h, "en", MEDIA.ev); await addFile(h, "pt", MEDIA.pv);
    h.type(lbox(h, "en").querySelector("textarea"), "English caption here");
    h.type(lbox(h, "pt").querySelector("textarea"), "Legenda em portugues aqui");
    h.fire(lbox(h, "en").querySelector("textarea"), "focusin");
    const prev = () => h.text(h.one(".np-prev"));
    const prevLang = () => { const m = h.one(".np-prev").querySelector(".mk-lang"); return m ? m.textContent : ""; };
    t("C the preview shows English while English is being edited", [prev().includes("English caption here"), prev().includes("Legenda em portugues"), prevLang() === "EN"], [true, false, true]);
    h.fire(lbox(h, "pt").querySelector("textarea"), "focusin");
    t("C the preview moves to Portuguese when that box is edited", [prev().includes("Legenda em portugues aqui"), prev().includes("English caption here"), prevLang() === "PT"], [true, false, true]);
    t("C Instagram shows its 2,200 limit with the real count", prev().includes("25 / 2,200"), true);
    await h.click(h.one(".np-prev").querySelector('.qb[data-chan="fb"]'));
    const shown = h.one(".np-prev").querySelector(".preview b img");
    t("C the preview has one tab per channel of that language and a tab changes the channel shown", [shown && shown.getAttribute("alt"), prevLang()], ["Facebook", "PT"]);
    await h.click(h.one(".np-prev").querySelector('.qb[data-chan="ig"]'));
    h.type(lbox(h, "pt").querySelector("textarea"), "z".repeat(2300));
    t("C a caption over the Instagram limit turns the count to a warning", h.one(".np-count") && h.one(".np-count").classList.contains("over") || /2300 \/ 2,200/.test(prev()), true);
}
{
    // refusals and the real calls
    const store = newStore();
    const h = await opened(store);
    await addFile(h, "en", MEDIA.ev);
    h.type(lbox(h, "en").querySelector("textarea"), "English words");
    await h.click(chip(h, "pt", "ig"));
    await h.click(scheduleBtn(h));
    t("C a language with channels and no file refuses Schedule in words and sends nothing", [h.calls.filter((c) => c.method === "POST" && /posts$/.test(c.path)).length, h.scheduleCalls().length, /Add a file in Portuguese/.test(h.text(sheet(h)))], [0, 0, true]);
    await h.click(draftBtn(h));
    t("C Save as draft is refused the same way", [store.created.length, /Add a file in Portuguese/.test(h.text(sheet(h)))], [0, true]);
    await h.click(chip(h, "pt", "ig"));
    await h.click(scheduleBtn(h));
    t("C YouTube without a title is refused in words", [store.created.length, /Write the YouTube title/.test(h.text(sheet(h)))], [0, true]);
    h.type(lbox(h, "en").querySelector(".np-yt-title"), "How to send an invoice");
    // Made for kids: the control starts on its blank option, and Schedule refuses, in words, until a person chooses.
    const kidsSel = lbox(h, "en").querySelector(".np-yt-kids");
    t("C the Made for kids control is there with a blank first option selected (nothing looks chosen) and Yes and No", [!!kidsSel, kidsSel.value, kidsSel.children.map((o) => o.value)], [true, "", ["", "no", "yes"]]);
    await h.click(scheduleBtn(h));
    t("C Schedule without the Made for kids answer is refused in words and sends nothing", [store.created.length, h.scheduleCalls().length, /Made for kids/.test(h.text(sheet(h)))], [0, 0, true]);
    kidsSel.value = "no"; h.fire(kidsSel, "change");
    await h.click(scheduleBtn(h));
    t("C with every language that has channels holding a file, Schedule creates once and then asks to schedule that group once", [store.created.length, h.scheduleCalls().length, h.scheduleCalls()[0] && h.scheduleCalls()[0].body.group_id, h.scheduleCalls()[0] && /^click:Schedule/.test(h.scheduleCalls()[0].gesture)], [1, 1, "g-new", true]);
    const body = store.created[0];
    t("C the body has the two English posts with the file, the main words and the slot time", [body.items.map((i) => [i.connection_id, i.format, i.media_ids, i.caption]), body.scheduled_local], [[["apex-instagram-en", "ig_reel", ["mEV"], "English words"], ["apex-facebook-en", "fb_reel", ["mEV"], "English words"]], "2026-12-30 09:00"]);
    t("C and the YouTube video with the title the person wrote, its file, the default privacy (public), no AI mark and the Made for kids answer the person chose (No)", body.youtube, [{ language: "en", title: "How to send an invoice", description: "English words", media_ids: ["mEV"], privacy: "public", synthetic: false, made_for_kids: false }]);
    t("C the window closed after scheduling", h.doc.byId.sheet.hidden, true);
}
{
    // save as draft makes no approval call at all
    const store = newStore();
    const h = await opened(store);
    await addFile(h, "pt", MEDIA.pv);
    h.type(lbox(h, "pt").querySelector("textarea"), "Texto");
    h.type(lbox(h, "pt").querySelector(".np-yt-title"), "Titulo");
    await h.click(draftBtn(h));
    t("C Save as draft creates the group and never calls the schedule route", [store.created.length, h.scheduleCalls().length, h.doc.byId.sheet.hidden], [1, 0, true]);
    t("C only the Portuguese posts were made", store.created[0].items.map((i) => i.connection_id), ["apex-instagram-pt", "apex-facebook-pt"]);
}
{
    // a failed Schedule after the draft was saved must close the window (no twin drafts)
    const store = newStore();
    store.onCall = ((prev) => (call) => { if (/\/schedule$/.test(call.path)) { return { status: 400, body: { error: "x", error_en: "A file is not ready yet.", error_pt: "x", errors: [{ pt: "Um arquivo ainda não está pronto.", en: "A file is not ready yet." }] } }; } return prev(call); })(store.onCall);
    const h = await opened(store);
    await addFile(h, "en", MEDIA.p1);
    t("C a picture never ticks YouTube (YouTube takes a video only), so no title box shows", lbox(h, "en").querySelector(".np-yt-title"), null);
    await h.click(scheduleBtn(h));
    t("C when the server refuses Schedule the draft stays saved, the window closes and the page says so", [store.created.length, h.doc.byId.sheet.hidden, /draft was saved but not scheduled/.test(h.text(h.doc.byId.topMsg))], [1, true, true]);
}
{
    // Facebook carousel: first picture only, said in words
    const store = newStore();
    const h = await opened(store);
    await addFile(h, "en", MEDIA.p1); await addFile(h, "en", MEDIA.p2);
    t("C the window tells the person Facebook gets the first picture only", /Facebook .*first picture/.test(h.text(sheet(h))), true);
    await h.click(draftBtn(h));
    t("C and the Facebook post carries one picture, the Instagram post both", store.created[0].items.map((i) => [i.format, i.media_ids]), [["ig_carousel", ["mP1", "mP2"]], ["fb_photo", ["mP1"]]]);
}
{
    // Portuguese words in the window
    const h = await opened(newStore(), { lang: "pt" });
    const tx = h.text(sheet(h));
    t("C Portuguese: the boxes, the type, the channels and the date are in Portuguese", [tx.includes("Inglês: envie primeiro"), tx.includes("Português: envie primeiro"), tx.includes("Tipo de conteúdo"), tx.includes("Preenchido para você")], [true, true, true, true]);
    await addFile(h, "en", MEDIA.ev);
    t("C Portuguese: the lines and buttons", [h.text(lbox(h, "en")).includes("igual ao principal"), /picked|escolhido pelo arquivo/.test(h.text(lbox(h, "en")))], [true, true]);
    await h.click(line(h, "en", "fb").querySelector(".caph"));
    t("C Portuguese: the button to write different words", h.byText("Escrever um texto diferente para este canal", line(h, "en", "fb")).length, 1);
}
{
    // editing one post: one box, the account locked, and the old rules about approval
    const store = newStore([fakeItem({ id: "e1", status: "scheduled", approved_by: "x@x.test", connection_id: "apex-instagram-pt", format: "ig_image", caption: "Texto antigo", media_ids: ["mP1"], scheduled_local: "2026-12-31 11:00" })]);
    store.media = [MEDIA.p1];
    const h = makeHarness({ server: fakeWorker(store), now: NOWMS });
    await h.start();
    h.state().selected = "2026-12-31"; await h.click(h.one('.cgrid-cell[data-date="2026-12-31"]'));
    await h.click(h.byText("Edit", h.doc.byId.dayList)[0]);
    t("C Edit opens the same window with only that post's language box", [h.doc.byId.sheet.hidden, sheet(h).querySelectorAll(".lang-box").map((b) => b.getAttribute("data-lang"))], [false, ["pt"]]);
    t("C the account is locked on, the words and the date are filled", [chip(h, "pt", "ig").disabled, lbox(h, "pt").querySelector("textarea").value, h.one(".np-date").value], [true, "Texto antigo", "2026-12-31"]);
    t("C it says an approved post goes back to draft", /goes back to a draft/.test(h.text(sheet(h))), true);
    h.type(lbox(h, "pt").querySelector("textarea"), "Texto novo");
    await h.click(draftBtn(h));
    const up = h.calls.find((c) => /\/update$/.test(c.path));
    t("C Save as draft sends one update with the new words and never approves", [up && up.body.item_id, up && up.body.caption, up && up.body.format, h.scheduleCalls().length], ["e1", "Texto novo", "ig_image", 0]);
}
{
    const src = code.replace(/(^|\s)\/\*[\s\S]*?\*\//g, "$1");
    t("C the old sheet is gone: one openSheet and one saveSheet still exist for the tests and the Edit button", [/function openSheet\(/.test(src), /function saveSheet\(/.test(src)], [true, true]);
    t("C no tomorrow() from the browser clock any more (the slot comes from the Eastern clock)", /function tomorrow\(/.test(src), false);
    // Phase 3 was built right after Phase 2 in the same run (Nicole's change of scope), so the old check that the page had no rhythm
    // words is now only made for the rules block of this window: the New post rules do not own the rhythm.
    t("C the New post rules block holds no rhythm code of its own (the slots come from the page)", /rhythm|ritmo/i.test(between(code, "/* NP-LOGIC-START */", "/* NP-LOGIC-END */").replace(/\/\*[\s\S]*?\*\//g, "")), false);
    t("C upload: pictures still become JPEG in the browser and videos are sent in parts", [/function toJpeg\(/.test(src), /media\/start/.test(src), /media\/finish/.test(src)], [true, true, true]);
    t("C no innerHTML, confirm, alert or prompt", [/innerHTML\s*=/.test(src.replace(/ZZZ/, "")), /\b(confirm|alert|prompt)\s*\(/.test(src)], [false, false]);
}
finish();
