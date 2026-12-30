// Post calendar New post window fixes (2026-12-30): file names and pictures, upload errors and closing, drops, one step buttons,
// draft groups, the cover frame. Part A is the Worker (real in memory SQLite with the real migrations), part B the window in the
// real page script (scripts/social-page-harness.mjs). No real video is decoded here: the still maker is replaced by a fake.
//   node scripts/test-social-calendar-fixes.mjs
import { t, finish, read, makeEnv, call, upload, enable, mp4Bytes, jpegBytes, rows, one, T0, HOUR, localOf } from "./social-scheduler-test-kit.mjs";
import { makeHarness, fakeWorker, fakeItem } from "./social-page-harness.mjs";
import * as P from "../worker/social-publish.mjs";
import { socialPublishTick } from "../worker/social-publish-tick.mjs";
import { missingAlterLines, rowsFrom } from "./social-post-columns-check.mjs";

// ---------------------------------------------------------------------------------------------------------
// A. The Worker
// ---------------------------------------------------------------------------------------------------------
const mig = read("migrations/social_post_file_names_and_cover.sql");
const migCode = mig.replace(/--.*$/gm, "");
t("A the migration is additive only (two nullable ADD COLUMN lines, nothing else)", [migCode.match(/\bALTER TABLE\b/g).length, /\b(DROP|DELETE|UPDATE|INSERT)\b/i.test(migCode), /NOT NULL/i.test(migCode)], [2, false, false]);
t("A the migration says it is not applied until a yes", [/NOT applied/.test(mig), /Nicole says yes/.test(mig)], [true, true]);
t("A the check script prints both lines when neither column exists, one when one exists, none when both", [
    missingAlterLines({ social_media: [{ name: "id" }], sched_item: [{ name: "id" }] }, mig).length,
    missingAlterLines({ social_media: [{ name: "filename" }], sched_item: [{ name: "id" }] }, mig).length,
    missingAlterLines({ social_media: [{ name: "filename" }], sched_item: [{ name: "cover_ms" }] }, mig).length], [2, 1, 0]);
t("A the check script reads wrangler JSON", rowsFrom([{ results: [{ name: "a" }] }]).length, 1);

const SLOT = localOf(T0 + 26 * HOUR);
const reelBody = (media, extra) => ({ title: "r", scheduled_local: SLOT, items: [Object.assign({ connection_id: "apex-instagram-en", format: "ig_reel", caption: "EN reel", media_ids: [media], alt_texts: [""] }, extra || {}), { connection_id: "apex-facebook-en", format: "fb_reel", caption: "EN reel", media_ids: [media], alt_texts: [""] }] });
{
    const env = makeEnv();
    await enable(env, "apex-instagram-en"); await enable(env, "apex-facebook-en");
    const s = await call(env, "media-start", { body: { bytes: 9000, parts: 1, filename: "C:\\fakepath\\folder/english-reel.mp4" } });
    const p = await call(env, "media-part", { query: { id: s.json.media_id, n: "1" }, raw: mp4Bytes(9000) });
    const f = await call(env, "media-finish", { body: { media_id: s.json.media_id, parts: [p.json.part] } });
    t("A the file name is saved at upload time (path pieces cut) and comes back from finish", [f.status, f.json.media.filename], [200, "english-reel.mp4"]);
    const old = await upload(env, mp4Bytes(9100));
    const l = (await call(env, "list", { query: { month: SLOT.slice(0, 7) } })).json;
    t("A the list names each file; a file saved with no name has null (older rows)", l.media.map((m) => [m.bytes, m.filename]).sort(), [[9000, "english-reel.mp4"], [9100, null]]);
    const weird = await call(env, "media-start", { body: { bytes: 9000, parts: 1, filename: "a\u0007b\u202Ec" + "x".repeat(300) + ".mp4" } });
    t("A control and direction characters are cleaned and the name is cut to 200", one(env, "SELECT filename FROM social_media WHERE id = ?", weird.json.media_id).filename.length <= 200 && !/[\u0007\u202E]/.test(one(env, "SELECT filename FROM social_media WHERE id = ?", weird.json.media_id).filename), true);
    const noName = await call(env, "media-start", { body: { bytes: 9000, parts: 1 } });
    t("A a start with no name still works", [noName.status, one(env, "SELECT filename FROM social_media WHERE id = ?", noName.json.media_id).filename], [200, null]);
    t("A a failed upload (not a video) leaves no row behind", await (async () => { const b = await call(env, "media-start", { body: { bytes: 600, parts: 1, filename: "x.exe" } }); await call(env, "media-part", { query: { id: b.json.media_id, n: "1" }, raw: new Uint8Array(600).fill(1) }); return rows(env, "SELECT id FROM social_media WHERE id = ?", b.json.media_id).length; })(), 0);

    // the cover frame
    const bad = async (body, label) => { const r = await call(env, "create", { body }); t("A refused: " + label, [r.status, rows(env, "SELECT COUNT(*) n FROM sched_item")[0].n], [400, 0]); };
    await bad(reelBody(old.id, { cover_ms: -1 }), "a negative cover frame");
    await bad(reelBody(old.id, { cover_ms: 1.5 }), "a cover frame that is not a whole number");
    await bad(reelBody(old.id, { cover_ms: 3600001 }), "a cover frame over an hour");
    await bad(reelBody(old.id, { cover_ms: "3000" }), "a cover frame written as text");
    const fbBad = reelBody(old.id); fbBad.items[1].cover_ms = 500;
    await bad(fbBad, "a cover frame on a Facebook reel (only Instagram has one)");
    const c = await call(env, "create", { body: reelBody(old.id, { cover_ms: 3200 }) });
    t("A a reel saves its cover frame; the Facebook reel of the same window has none", [c.status, c.json.items.map((x) => [x.format, x.cover_ms])], [200, [["ig_reel", 3200], ["fb_reel", 0]]]);
    const ig = c.json.items[0];
    const sch = await call(env, "schedule", { body: { item_id: ig.id } });
    const hashA = one(env, "SELECT approved_hash h FROM sched_item WHERE id = ?", ig.id).h;
    t("A scheduling approves it", [sch.status, one(env, "SELECT status FROM sched_item WHERE id = ?", ig.id).status], [200, "scheduled"]);
    const same = await call(env, "update", { body: { item_id: ig.id, cover_ms: 3200 } });
    t("A saving the same cover frame keeps the approval", [same.json.approval_reset, one(env, "SELECT status FROM sched_item WHERE id = ?", ig.id).status], [false, "scheduled"]);
    const ch = await call(env, "update", { body: { item_id: ig.id, cover_ms: 4000 } });
    t("A changing the cover frame after approval needs a new approval (back to a draft, hash cleared)", [ch.json.approval_reset, one(env, "SELECT status, approved_hash h, cover_ms FROM sched_item WHERE id = ?", ig.id)], [true, { status: "draft", h: null, cover_ms: 4000 }]);
    await call(env, "schedule", { body: { item_id: ig.id } });
    t("A and the new approval has a different hash", one(env, "SELECT approved_hash h FROM sched_item WHERE id = ?", ig.id).h !== hashA, true);
    const media = [{ sha256: "abc" }];
    const base = { connection_id: "c", format: "ig_reel", caption: "x", scheduled_for_ms: 5 };
    t("A the hash of a post with no cover frame is the same as before this change (old approvals stay valid)", await P.approvalHash(base, media), await P.approvalHash(Object.assign({}, base, { cover_ms: 0 }), media));
    t("A and any cover frame changes it", [await P.approvalHash(Object.assign({}, base, { cover_ms: 1000 }), media) !== await P.approvalHash(base, media), await P.approvalHash(Object.assign({}, base, { cover_ms: 1000 }), media) !== await P.approvalHash(Object.assign({}, base, { cover_ms: 1001 }), media)], [true, true]);
}
{
    // the publish step passes the cover frame to Instagram, in milliseconds, and nothing when there is none
    const { platform, TOKENS } = await import("./social-scheduler-test-kit.mjs");
    for (const cover of [2500, 0]) {
        const env = makeEnv(); const plat = platform();
        await enable(env, "apex-instagram-en");
        const v = await upload(env, mp4Bytes(9000));
        const when = T0 + 2 * HOUR;
        const c = await call(env, "create", { body: { title: "r", scheduled_local: localOf(when), items: [Object.assign({ connection_id: "apex-instagram-en", format: "ig_reel", caption: "R", media_ids: [v.id], alt_texts: [""] }, cover ? { cover_ms: cover } : {})] } });
        await call(env, "schedule", { body: { item_id: c.json.items[0].id } });
        const deps = Object.assign({}, plat.deps, { notify: async () => {}, push: async () => ({}), linkSecret: TOKENS.link, mediaOrigin: "https://api.x.test" });
        await socialPublishTick(env, when - 5 * 60000, deps);
        const mk = plat.calls.filter((x) => /POST .*\/media$/.test(x.method + " " + x.path))[0];
        t("A the reel container " + (cover ? "carries thumb_offset " + cover : "has no thumb_offset when no frame was picked"), mk ? [mk.body.media_type, mk.body.thumb_offset === undefined ? null : mk.body.thumb_offset] : null, ["REELS", cover || null]);
    }
}
{
    // before the migration is applied: everything old still works, a cover frame says "not available yet"
    const env = makeEnv({}, { noColumns: true });
    await enable(env, "apex-instagram-en");
    const s = await call(env, "media-start", { body: { bytes: 9000, parts: 1, filename: "a.mp4" } });
    const p = await call(env, "media-part", { query: { id: s.json.media_id, n: "1" }, raw: mp4Bytes(9000) });
    const f = await call(env, "media-finish", { body: { media_id: s.json.media_id, parts: [p.json.part] } });
    t("A before the migration an upload works and has no name", [f.status, f.json.media.filename], [200, null]);
    const l = await call(env, "list", { query: { month: SLOT.slice(0, 7) } });
    t("A before the migration the list works", [l.status, l.json.media.length], [200, 1]);
    const c0 = await call(env, "create", { body: { title: "r", scheduled_local: SLOT, items: [{ connection_id: "apex-instagram-en", format: "ig_reel", caption: "R", media_ids: [s.json.media_id], alt_texts: [""] }] } });
    t("A before the migration a post with no cover frame is created as always", [c0.status, c0.json.items[0].cover_ms], [200, 0]);
    const c1 = await call(env, "create", { body: { title: "r", scheduled_local: SLOT, items: [{ connection_id: "apex-instagram-en", format: "ig_reel", caption: "R", media_ids: [s.json.media_id], alt_texts: [""], cover_ms: 900 }] } });
    t("A before the migration a cover frame is refused with 'not available yet' (never silently dropped)", [c1.status, c1.json.available], [409, false]);
}
{
    // a reopened draft group keeps its id; only its drafts are replaced
    const env = makeEnv();
    await enable(env, "apex-instagram-en"); await enable(env, "apex-facebook-en");
    const v = await upload(env, mp4Bytes(9000));
    const a = await call(env, "create", { body: reelBody(v.id) });
    const gid = a.json.group_id;
    await call(env, "schedule", { body: { item_id: a.json.items[1].id } });   // one sibling is already scheduled: never touched
    const b = await call(env, "create", { body: Object.assign(reelBody(v.id, { cover_ms: 700 }), { group_id: gid }) });
    const all = rows(env, "SELECT id, status, group_id FROM sched_item ORDER BY created_at, rowid");
    t("A the reopened group keeps its group id; its old draft is canceled, the scheduled sibling is untouched", [b.status, b.json.group_id === gid, all.filter((x) => x.group_id === gid).map((x) => x.status)], [200, true, ["canceled", "scheduled", "draft", "draft"]]);
    t("A the log says the draft was replaced", rows(env, "SELECT detail FROM sched_log WHERE event = 'cancel'").map((x) => x.detail), ["draft replaced by the reopened window"]);
    t("A only one group row exists", rows(env, "SELECT COUNT(*) n FROM sched_group")[0].n, 1);
    const s2 = await call(env, "schedule", { body: { group_id: gid } });
    t("A Schedule on the group approves every draft in it, each with its own hash", [s2.status, new Set(rows(env, "SELECT approved_hash h FROM sched_item WHERE group_id = ? AND status = 'scheduled'", gid).map((x) => x.h)).size], [200, 2]);
    t("A the new drafts of the group got different hashes (Instagram and Facebook are different posts)", new Set(rows(env, "SELECT approved_hash h FROM sched_item WHERE group_id = ? AND status = 'scheduled' AND connection_id = 'apex-instagram-en'", gid).map((x) => x.h)).size, 1);
    const nope = await call(env, "create", { body: Object.assign(reelBody(v.id), { group_id: "no-such-group" }) });
    t("A a group id that does not exist is refused", nope.status, 404);
    const other = await call(env, "create", { body: Object.assign(reelBody(v.id), { group_id: gid }), deps: { businessOf: () => "bizB" } });
    t("A another business can never reopen this group (refused, and its drafts are untouched)", [other.status !== 200, rows(env, "SELECT COUNT(*) n FROM sched_item WHERE group_id = ? AND status = 'draft'", gid)[0].n], [true, 0]);
    t("A a bad group id is refused", (await call(env, "create", { body: Object.assign(reelBody(v.id), { group_id: 5 }) })).status, 400);
}

// ---------------------------------------------------------------------------------------------------------
// B. The window
// ---------------------------------------------------------------------------------------------------------
const NOWMS = Date.parse("2026-12-29T20:46:00Z");
const YT = [{ id: "apex-youtube-en", network: "youtube", language: "en", name: "Apex EN", state: "connected", health: "ok", can_post: true, posting_enabled: true }, { id: "apex-youtube-pt", network: "youtube", language: "pt", name: "Apex PT", state: "connected", health: "ok", can_post: true, posting_enabled: true }];
const VID = (id, name, bytes) => ({ id, kind: "video", mime: "video/mp4", bytes, width: 1080, height: 1920, alt_text: null, check_state: "ok", filename: name });
const STILL = "data:image/jpeg;base64,AAAA";
const store = (items, media) => {
    const s = { items: items || [], media: media || [], extra: { youtube_accounts: YT, youtube_plans: [] }, created: [], sent: [] };
    s.onCall = (call) => {
        s.sent.push(call);
        if (call.method === "POST" && call.path === "/api/bs/social/posts") { s.created.push(call.body); return { status: 200, body: { group_id: call.body.group_id || "g-new", items: [], youtube: [] } }; }
        if (call.method === "POST" && call.path === "/api/bs/social/media/start") { return { status: 200, body: { media_id: "m-up", part_bytes: 8388608, parts: 1 } }; }
        if (call.method === "POST" && call.path === "/api/bs/social/media/finish") { return s.finish ? s.finish(call) : { status: 200, body: { media: VID("m-up", call.body.name || "up.mp4", 9000) } }; }
        return null;
    };
    return s;
};
async function opened(st) {
    const h = makeHarness({ server: fakeWorker(st), now: NOWMS });
    h.ctx.Still.make = async (blob, ms) => ({ still: STILL + (ms || 0), dur: 21000, black: false });
    await h.start();
    await h.click(h.doc.byId.newPostBtn);
    return h;
}
const sheet = (h) => h.doc.byId.sheetBody;
const lbox = (h, l) => sheet(h).querySelector('.lang-box[data-lang="' + l + '"]');
const file = (name, type, size) => ({ name, type: type || "video/mp4", size: size || 9000, slice() { return { size: 9000 }; } });
async function pick(h, l, files) { const fi = lbox(h, l).querySelector("input[type=file]"); fi.files = files; h.fire(fi, "change"); await h.flush(40); }

{
    // 1. names, sizes, lengths and pictures
    const st = store([], [VID("mEN", "english-reel.mp4", 49375835), VID("mPT", "portuguese-reel.mp4", 63147105), { id: "mOLD", kind: "video", mime: "video/mp4", bytes: 5242880, check_state: "ok" }]);
    const h = await opened(st);
    const lib = lbox(h, "en").querySelector(".lib");
    t("B the Already uploaded list shows each file name, size in MB and length", ["english-reel.mp4", "portuguese-reel.mp4"].map((n) => { const txt = h.text(lib); return txt.includes(n); }), [true, true]);
    t("B sizes in MB and lengths (read from the video in the browser) are on the cards", [h.text(lib).includes("47.1 MB"), h.text(lib).includes("60.2 MB"), h.text(lib).includes("0:21")], [true, true, true]);
    t("B a file saved before names existed still shows size and length, and says the name was not saved", [h.text(lib).includes("Video (name not saved)"), h.text(lib).includes("5.0 MB")], [true, true]);
    t("B each library card shows a picture of a frame", lib.querySelectorAll("img.vstill").length, 3);
    const btn1 = lib.querySelectorAll("button").find((b) => b.getAttribute("aria-label") === "english-reel.mp4");
    await h.click(btn1);
    const tray = lbox(h, "en").querySelector(".tray");
    t("B the attached video shows its name, size, length and still instead of 'Video 1'", [h.text(tray).includes("english-reel.mp4"), h.text(tray).includes("47.1 MB"), h.text(tray).includes("0:21"), tray.querySelectorAll("img.vstill").length, /Video 1/.test(h.text(tray))], [true, true, true, 1, false]);
    t("B the library no longer offers the attached file", h.text(lbox(h, "en").querySelector(".lib")).includes("english-reel.mp4"), false);
}
{
    // names are text, never markup
    const st = store([], [VID("mX", "<img src=x onerror=alert(1)>.mp4", 9000)]);
    const h = await opened(st);
    t("B a hostile file name is shown as plain text (the fake page throws on any innerHTML use)", [h.text(lbox(h, "en")).includes("<img src=x onerror=alert(1)>.mp4"), lbox(h, "en").querySelectorAll("img").filter((i) => i.src === "x").length], [true, 0]);
}
{
    // 3 + 4. the upload sends the file name; errors name the file; a dropped connection is retried
    const st = store([], []);
    const h = await opened(st);
    h.ctx.wait = async () => {};
    let n = 0;
    h.onRaw = (c) => { n++; if (n <= 1) { throw new TypeError("Failed to fetch"); } return null; };
    st.finish = (call) => ({ status: 200, body: { media: VID("m-up", "english-reel.mp4", 9000) } });
    await pick(h, "en", [file("english-reel.mp4")]);
    const start = st.sent.find((c) => c.path === "/api/bs/social/media/start");
    t("B the upload sends the original file name to the Worker", start.body.filename, "english-reel.mp4");
    t("B a dropped connection on a part is tried again and the upload still succeeds (2 part calls, no error)", [h.calls.filter((c) => /media\/part$/.test(c.path)).length, h.text(lbox(h, "en").querySelector(".np-upmsg")), lbox(h, "en").querySelector(".tray").children.length], [2, "Done.", 1]);
}
{
    const st = store([], []);
    const h = await opened(st);
    h.ctx.wait = async () => {};
    h.onRaw = () => { throw new TypeError("Failed to fetch"); };
    await pick(h, "en", [file("portuguese-reel.mp4"), file("english-reel.mp4")]);
    const enMsg = h.text(lbox(h, "en").querySelector(".np-upmsg"));
    const msg = h.text(lbox(h, "en").querySelector(".np-upmsg"));
    t("B when the connection stays down the error names each file and says what happened, never a bare 'Failed to fetch'", [msg.includes('Could not upload "portuguese-reel.mp4"'), msg.includes('Could not upload "english-reel.mp4"'), msg.includes("the connection dropped"), msg === "Failed to fetch"], [true, true, true, false]);
    t("B each part is tried 3 times and the failed upload is removed from the Worker (no stuck 'uploading' row)", [h.calls.filter((c) => /media\/part$/.test(c.path)).length, st.sent.filter((c) => c.path === "/api/bs/social/media/remove").length], [6, 2]);
    t("B nothing was attached", lbox(h, "en").querySelector(".tray").children.length, 0);
    h.setLang("pt");
    await pick(h, "en", [file("x.mp4")]);
    t("B the same error in Portuguese", h.text(lbox(h, "en").querySelector(".np-upmsg")).includes('Não foi possível enviar "x.mp4": a conexão caiu'), true);
}
{
    // the answer to Finish is lost but the Worker finished: the file is found in the list, no error
    const st = store([], [VID("m-up", "english-reel.mp4", 9000)]);
    const h = await opened(st);
    h.ctx.wait = async () => {};
    st.finish = () => { throw new TypeError("Failed to fetch"); };
    await pick(h, "en", [file("english-reel.mp4")]);
    t("B a lost answer to Finish is checked against the list: the file is attached and there is no error", [lbox(h, "en").querySelector(".tray").children.length, h.text(lbox(h, "en").querySelector(".np-upmsg"))], [1, "Done."]);
}
{
    // closing the window while a file is uploading
    const st = store([], []);
    const h = await opened(st);
    let release; const gate = new Promise((r) => { release = r; });
    h.onRaw = async () => { await gate; return null; };
    const up = pick(h, "en", [file("english-reel.mp4")]);
    await h.flush(30);
    t("B an upload in progress is listed with its name and a Cancel button", [h.text(lbox(h, "en")).includes("english-reel.mp4"), h.byText("Cancel upload", lbox(h, "en")).length], [true, 1]);
    await h.click(h.doc.byId.sheetClose);
    t("B closing the window stops the upload (aborted) and removes the half sent file from the Worker", [h.state().sheet, st.sent.filter((c) => c.path === "/api/bs/social/media/remove").map((c) => c.body.media_id), h.doc.byId.topMsg.textContent.includes("Upload canceled because the window was closed: english-reel.mp4")], [null, ["m-up"], true]);
    await h.click(h.doc.byId.newPostBtn);
    release(); await h.flush(40); await up;
    t("B the old upload never writes into the window opened next (no file, no message, no finish call)", [lbox(h, "en").querySelector(".tray").children.length, h.text(lbox(h, "en").querySelector(".np-upmsg")), st.sent.filter((c) => c.path === "/api/bs/social/media/finish").length], [0, "", 0]);
}
{
    // the Cancel button of one upload
    const st = store([], []);
    const h = await opened(st);
    let release; const gate = new Promise((r) => { release = r; });
    h.onRaw = async () => { await gate; return null; };
    pick(h, "en", [file("english-reel.mp4")]);
    await h.flush(30);
    await h.click(h.byText("Cancel upload", lbox(h, "en"))[0]);
    release(); await h.flush(40);
    t("B Cancel upload removes it from the list, from the Worker, and says so", [h.byText("Cancel upload", lbox(h, "en")).length, st.sent.filter((c) => c.path === "/api/bs/social/media/remove").length, h.text(lbox(h, "en").querySelector(".np-upmsg"))], [0, 1, 'Upload of "english-reel.mp4" canceled.']);
}
{
    // Schedule while a file is still uploading is refused
    const st = store([], []);
    const h = await opened(st);
    let release; const gate = new Promise((r) => { release = r; });
    h.onRaw = async () => { await gate; return null; };
    pick(h, "pt", [file("p.mp4")]);
    await h.flush(30);
    await h.click(h.all("button").find((b) => /^Schedule/.test(b.textContent.trim()) && b.parent.classList.contains("sheet-foot")));
    t("B pressing Schedule while a file is still uploading says to wait or cancel and saves nothing", [h.text(sheet(h)).includes("A file is still uploading"), st.created.length], [true, 0]);
    release(); await h.flush(40);
}
{
    // 5. drops never navigate
    const st = store([], []);
    const h = await opened(st);
    const over = await h.dropFiles(h.doc.byId.sheetTitle, [file("x.mp4")], "dragover");
    t("B a file dragged over the window (not over a box) is stopped from opening in Chrome", over.defaultPrevented, true);
    const miss = await h.dropFiles(h.doc.byId.sheetTitle, [file("x.mp4")], "drop");
    t("B a file dropped outside the boxes is stopped from opening, attaches nothing and says where to drop", [miss.defaultPrevented, st.sent.filter((c) => c.path === "/api/bs/social/media/start").length, h.text(lbox(h, "en").querySelector(".np-upmsg")).includes("Drop the file inside the English or Portuguese box")], [true, 0, true]);
    const outside = await h.dropFiles(h.doc.body, [file("x.mp4")], "drop");
    t("B the same on the page behind the window", outside.defaultPrevented, true);
    const text = await h.dropFiles(h.doc.byId.sheetTitle, [], "dragover"); text.dataTransfer; 
    const plain = { type: "drop", target: h.doc.body, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, dataTransfer: { types: ["text/plain"], files: [] } };
    (h.winListeners.drop || []).forEach((f) => f(plain));
    t("B dragging plain text is left alone (so text can still be dropped into a caption)", plain.defaultPrevented, false);
    const on = await h.dropFiles(lbox(h, "pt").querySelector(".tray"), [file("portuguese-reel.mp4")], "drop");
    t("B a file dropped on the Portuguese box uploads into the Portuguese box", [on.defaultPrevented, st.sent.filter((c) => c.path === "/api/bs/social/media/start").length, lbox(h, "pt").querySelector(".tray").children.length, lbox(h, "en").querySelector(".tray").children.length], [true, 1, 1, 0]);
}
{
    // 6. one step: Schedule is the main button, Save as draft the smaller second choice
    const h = await opened(store([], []));
    const foot = sheet(h).querySelector(".sheet-foot");
    const labels = foot.children.map((b) => [b.textContent.trim().replace(/ .*/, ""), b.classList.contains("btn-gold"), b.classList.contains("sm")]);
    t("B the window has Schedule (gold, main), then Save as draft (smaller), then Cancel (smaller)", labels, [["Schedule", true, false], ["Save", false, true], ["Cancel", false, true]]);
    t("B the note stays: pressing Schedule is the approval", h.text(sheet(h)).includes("Pressing Schedule is your approval"), true);
}

// 7 + 8. draft groups and the cover frame
const GM = VID("mEV", "english-reel.mp4", 9000), GP = VID("mPV", "portuguese-reel.mp4", 9100);
const groupItems = (cover) => [
    fakeItem({ id: "g1", group_id: "g9", connection_id: "apex-instagram-en", format: "ig_reel", caption: "EN main", media_ids: ["mEV"], alt_texts: [""], cover_ms: cover || 0 }),
    fakeItem({ id: "g2", group_id: "g9", connection_id: "apex-facebook-en", format: "fb_reel", caption: "EN for Facebook", media_ids: ["mEV"], alt_texts: [""] }),
    fakeItem({ id: "g3", group_id: "g9", connection_id: "apex-instagram-pt", format: "ig_reel", caption: "PT principal", media_ids: ["mPV"], alt_texts: [""] }),
    fakeItem({ id: "g4", group_id: "g9", connection_id: "apex-facebook-pt", format: "fb_reel", caption: "PT principal", media_ids: ["mPV"], alt_texts: [""] }),
    fakeItem({ id: "solo", group_id: "gs", connection_id: "apex-instagram-en", format: "ig_image", caption: "Single", media_ids: [], scheduled_local: "2026-12-31 11:00", scheduled_for_ms: Date.parse("2026-12-31T16:00:00Z") })
].map((x) => Object.assign(x, x.id === "solo" ? {} : { scheduled_local: "2026-12-31 09:00", scheduled_for_ms: Date.parse("2026-12-31T14:00:00Z") }));
async function dayWithGroup(cover) {
    const st = store(groupItems(cover), [GM, GP]);
    const h = makeHarness({ server: fakeWorker(st), now: NOWMS });
    h.ctx.Still.make = async (blob, ms) => ({ still: STILL + (ms || 0), dur: 21000, black: false });
    await h.start();
    await h.click(h.one('.cgrid-cell[data-date="2026-12-31"]'));
    return { h, st };
}
{
    const { h, st } = await dayWithGroup(3200);
    const list = h.doc.byId.dayList;
    t("B each draft of a group says it belongs to a group of 4 and the card list has one Schedule all (4) button", [h.text(list).includes("Part of a group of 4 drafts"), h.byText("Schedule all (4)", list).length], [true, 4]);
    t("B a draft that is alone has no Schedule all", h.byText("Schedule all (4)", list).length === 4 && h.all(".post-row").filter((r) => h.text(r).includes("Single")).every((r) => !h.text(r).includes("Schedule all")), true);
    await h.click(h.byText("Schedule all (4)", list)[0]);
    t("B Schedule all makes one call with the group (each item keeps its own approval hash on the Worker)", h.scheduleCalls().map((c) => c.body), [{ group_id: "g9" }]);
}
{
    const { h, st } = await dayWithGroup(3200);
    const post = h.all(".post-row").find((r) => h.text(r).includes("PT principal") && h.byText("Edit", r).length);
    await h.click(h.byText("Edit", post)[0]);
    const sh = h.doc.byId.sheetBody;
    t("B opening any card of a group reopens the whole window: title, six chips of four channels, the same text and files", [h.doc.byId.sheetTitle.textContent, h.all('.achip[aria-pressed="true"]').length, sh.querySelector('.lang-box[data-lang="en"] textarea').value, sh.querySelector('.lang-box[data-lang="pt"] textarea').value, sh.querySelectorAll(".tray-item").length], ["Edit post", 4, "EN main", "PT principal", 2]);
    t("B a channel with its own words keeps them (Facebook EN has its own text)", [h.text(sh.querySelector('.capitem[data-chan="fb"]')).includes("custom"), h.text(sh.querySelector('.capitem[data-chan="ig"]')).includes("same as main")], [true, true]);
    t("B the attached files show their names", [h.text(sh.querySelector('.lang-box[data-lang="en"] .tray')).includes("english-reel.mp4"), h.text(sh.querySelector('.lang-box[data-lang="pt"] .tray')).includes("portuguese-reel.mp4")], [true, true]);
    const main = [...sh.querySelectorAll(".sheet-foot button")].map((b) => b.textContent.trim());
    t("B the button says Schedule 4 channels for the saved date (US format, 12 hour)", main[0], "Schedule 4 channels for 12/31/2026, 9:00 AM");
    t("B the saved cover frame is shown (0:03.2 of 0:21.0) with a button to load the video and change it", [h.text(sh.querySelector('.lang-box[data-lang="en"] .cover')).includes("Chosen frame: 0:03.2 / 0:21.0"), h.byText("Load the video to choose a frame (downloads 0.0 MB)", sh).length], [true, 2]);
    await h.click(h.byText(main[0], sh)[0]);
    const body = st.created[0];
    t("B Schedule sends one create for the same group with all four channels, then one schedule call for the group", [st.created.length, body.group_id, body.items.map((x) => x.connection_id).sort(), h.scheduleCalls().map((c) => c.body)], [1, "g9", ["apex-facebook-en", "apex-facebook-pt", "apex-instagram-en", "apex-instagram-pt"], [{ group_id: "g9" }]]);
    t("B the Instagram reel carries the cover frame; the Facebook reels do not", body.items.map((x) => JSON.stringify([x.format, x.cover_ms === undefined ? null : x.cover_ms])).sort(), ['["fb_reel",null]', '["fb_reel",null]', '["ig_reel",3200]', '["ig_reel",null]']);
    t("B the window closed after one press (one step)", h.state().sheet, null);
}
{
    const { h, st } = await dayWithGroup(0);
    const post = h.all(".post-row").find((r) => h.text(r).includes("EN main") && h.byText("Edit", r).length);
    await h.click(h.byText("Edit", post)[0]);
    await h.click(h.byText("Save as draft", h.doc.byId.sheetBody)[0]);
    t("B Save as draft from the reopened window replaces the group's drafts and schedules nothing", [st.created.length, st.created[0].group_id, h.scheduleCalls().length], [1, "g9", 0]);
    const solo = h.all(".post-row").find((r) => h.text(r).includes("Single"));
    await h.click(h.byText("Edit", solo)[0]);
    t("B a draft that is alone still opens the one post editor as before", [h.doc.byId.sheetTitle.textContent, h.all('.achip[aria-pressed="true"]').length], ["Edit post", 1]);
}
{
    // the cover frame control
    const st = store([], [GM]);
    const h = await opened(st);
    const seen = [];
    h.ctx.Still.make = async (blob, ms) => { seen.push(ms); return { still: STILL + ms, dur: 21000, black: ms === 0 }; };
    await h.click(h.byText("english-reel.mp4", lbox(h, "en").querySelector(".lib").children[0] ? lbox(h, "en").querySelector(".lib") : sheet(h)).concat(lbox(h, "en").querySelector(".lib").querySelectorAll("button"))[0]);
    h.ctx.VFILES.mEV = file("english-reel.mp4");   // the file is held in this tab (as after an upload)
    h.ctx.VI.mEV = { still: STILL + "0", dur: 21000, black: true };
    h.ctx.paintVideo("mEV"); await h.flush();
    const box = lbox(h, "en").querySelector(".cover");
    t("B each video has a Cover frame control that says Facebook and YouTube keep their own cover", [!!box, h.text(box).includes("Cover frame (optional)"), h.text(box).includes("Facebook and YouTube choose their own cover")], [true, true, true]);
    const rg = box.querySelector(".np-cover");
    t("B the slider runs over the length of the video and starts on the first frame", [rg.getAttribute("min"), rg.getAttribute("max"), rg.value], ["0", "21000", "0"]);
    t("B a nearly black first frame shows the plain warning", h.text(lbox(h, "en").querySelector(".np-black")), "The first frame is nearly black. Pick another cover frame.");
    t("B and the warning is shown (not hidden)", lbox(h, "en").querySelector(".np-black").hidden, false);
    rg.value = "4500"; h.fire(rg, "change"); await h.flush();
    t("B choosing a frame draws that frame, shows it and hides the black warning", [seen.includes(4500), lbox(h, "en").querySelector(".cover-img").src, lbox(h, "en").querySelector(".np-black").hidden], [true, STILL + "4500", true]);
    h.setLang("pt");
    t("B the control is in Portuguese too", [h.text(lbox(h, "en").querySelector(".cover")).includes("Quadro de capa"), h.text(lbox(h, "en").querySelector(".cover")).includes("O Instagram usa este quadro como capa do reel")], [true, true]);
    h.setLang("en");
    await h.click(lbox(h, "en").querySelector('.achip[data-chan="yt"]'));
    const date = h.one(".np-date"); date.value = "2027-01-04"; h.fire(date, "change");
    await h.click(h.all("button").find((b) => /^Schedule/.test(b.textContent.trim()) && b.parent.classList.contains("sheet-foot")));
    const b = st.created[0];
    t("B the cover frame is sent to the Worker on the Instagram reel only", b ? b.items.map((x) => [x.format, x.cover_ms === undefined ? null : x.cover_ms]).sort() : null, [["fb_reel", null], ["ig_reel", 4500]]);
}
{
    // a first frame left alone sends no cover_ms at all (the Worker default is the first frame)
    const st = store([], [GM]);
    const h = await opened(st);
    await h.click(lbox(h, "en").querySelector(".lib").querySelectorAll("button")[0]);
    await h.click(lbox(h, "en").querySelector('.achip[data-chan="yt"]'));
    const date = h.one(".np-date"); date.value = "2027-01-04"; h.fire(date, "change");
    await h.click(h.all("button").find((b) => /^Schedule/.test(b.textContent.trim()) && b.parent.classList.contains("sheet-foot")));
    t("B with no cover frame picked no cover_ms is sent", st.created[0].items.every((x) => x.cover_ms === undefined), true);
}

// 9. words, dates, formats
const page = read("social-calendar.html");
t("B the page has no long dash or en dash added (count unchanged from before this change: 4)", (page.match(/[\u2014\u2013]/g) || []).length, 4);
t("B the page never sets innerHTML to text from the new code", /innerHTML\s*=\s*[^"']/.test(page.slice(page.indexOf("/* CALENDAR-START */"), page.indexOf("/* CALENDAR-END */"))), false);

finish();
