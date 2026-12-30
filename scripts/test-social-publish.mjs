// Post Scheduler: status machine, approval hash, claim, holds, retries, unknown outcome, caps, switches.
// Written BEFORE worker/social-publish.mjs and worker/social-publish-tick.mjs. Fake Meta only.
//   node scripts/test-social-publish.mjs
import * as P from "../worker/social-publish.mjs";
import { socialPublishTick } from "../worker/social-publish-tick.mjs";
import { t, finish, makeEnv, call, upload, scheduled, enable, platform, jpegBytes, rows, one, T0, MIN, HOUR, DAY, TOKENS, logged, secretsScan, FB_PAGE } from "./social-scheduler-test-kit.mjs";

const SLOT = T0 + 2 * HOUR;
const mk = (extra) => Object.assign({ id: "i1", connection_id: "apex-instagram-en", format: "ig_image", caption: "Hi", media_ids: "[]", scheduled_for_ms: SLOT, status: "scheduled", attempts: 0, container_id: null, next_attempt_at: null, lock_until: null }, extra || {});

// ---- constants and pure helpers ----------------------------------------------------------------------------------------
t("statuses", P.STATUSES, ["draft", "scheduled", "preparing", "publishing", "published", "retry", "failed", "unknown", "held", "canceled"]);
t("formats", P.FORMATS, ["fb_post", "fb_photo", "fb_reel", "ig_image", "ig_carousel", "ig_reel", "ig_story", "yt_short"]);
t("retry waits are 5, 15 and 60 minutes", P.RETRY_WAITS_MIN, [5, 15, 60]);
t("retries stop after 3", P.MAX_RETRIES, 3);
t("never later than 2 hours after the slot", P.RETRY_CAP_MS, 2 * HOUR);
t("default daily cap is 10", P.DAILY_CAP_DEFAULT, 10);

t("cleanCaption removes bidi overrides and control characters, keeps line breaks and emoji", P.cleanCaption("a\u202Eb\u0000c\u0007d\u2066e\r\nf\u{1F600}"), "abcde\nf\u{1F600}");
t("cleanCaption trims", P.cleanCaption("  hi  \n"), "hi");
t("cleanCaption on a non string is empty", P.cleanCaption(null), "");

// hash
const m1 = [{ sha256: "a".repeat(64) }, { sha256: "b".repeat(64) }];
const base = mk({ media_ids: '["x","y"]' });
const h0 = await P.approvalHash(base, m1);
t("hash is SHA-256 hex", /^[0-9a-f]{64}$/.test(h0), true);
t("same input same hash", await P.approvalHash(Object.assign({}, base), m1), h0);
t("hash changes with the account", (await P.approvalHash(mk({ media_ids: '["x","y"]', connection_id: "apex-instagram-pt" }), m1)) !== h0, true);
t("hash changes with the format", (await P.approvalHash(mk({ media_ids: '["x","y"]', format: "ig_carousel" }), m1)) !== h0, true);
t("hash changes with the caption", (await P.approvalHash(mk({ media_ids: '["x","y"]', caption: "Hi!" }), m1)) !== h0, true);
t("hash changes with the time", (await P.approvalHash(mk({ media_ids: '["x","y"]', scheduled_for_ms: SLOT + 1 }), m1)) !== h0, true);
t("hash changes when a file changes", (await P.approvalHash(base, [m1[0], { sha256: "c".repeat(64) }])) !== h0, true);
t("hash changes with media order", (await P.approvalHash(base, [m1[1], m1[0]])) !== h0, true);
t("hash changes when a file is added", (await P.approvalHash(base, m1.concat([{ sha256: "d".repeat(64) }]))) !== h0, true);
t("status and attempts do not change the hash", await P.approvalHash(mk({ media_ids: '["x","y"]', status: "retry", attempts: 2 }), m1), h0);
t("a hidden bidi character in the caption does not change the hash (it is stripped first)", await P.approvalHash(mk({ media_ids: '["x","y"]', caption: "H\u202Ei" }), m1), h0);

// approver
t("a person email is a human approver", P.isHumanApprover("nicole@x.test"), true);
for (const bad of ["assistant", "claude@anthropic.com", "mcp@x.test", "connector@x.test", "system@x.test", "bot@x.test", "api@x.test", "", null, undefined, "unknown", "assistant@x.test"]) { t("never a human approver: " + JSON.stringify(bad), P.isHumanApprover(bad), false); }

// next step
t("draft does nothing", P.nextStep(mk({ status: "draft" }), SLOT), "none");
t("scheduled instagram waits until 10 minutes before", P.nextStep(mk(), SLOT - 11 * MIN), "wait");
t("scheduled instagram prepares 10 minutes before", P.nextStep(mk(), SLOT - 10 * MIN), "prepare");
t("scheduled facebook text waits until the time", P.nextStep(mk({ format: "fb_post", connection_id: "apex-facebook-en" }), SLOT - 1), "wait");
t("scheduled facebook text publishes at the time", P.nextStep(mk({ format: "fb_post", connection_id: "apex-facebook-en" }), SLOT), "publish");
t("scheduled facebook reel prepares early", P.nextStep(mk({ format: "fb_reel", connection_id: "apex-facebook-en" }), SLOT - 10 * MIN), "prepare");
t("preparing with a container polls", P.nextStep(mk({ status: "preparing", container_id: "c1" }), SLOT), "poll");
t("preparing a carousel keeps making pieces", P.nextStep(mk({ status: "preparing", container_id: "kids:c1,c2" }), SLOT), "prepare");
t("retry waits until its time", P.nextStep(mk({ status: "retry", next_attempt_at: SLOT + 5 * MIN }), SLOT), "wait");
t("retry after its time prepares again", P.nextStep(mk({ status: "retry", next_attempt_at: SLOT }), SLOT), "prepare");
t("retry with a container polls", P.nextStep(mk({ status: "retry", next_attempt_at: SLOT, container_id: "c1" }), SLOT), "poll");
t("a facebook text retry publishes", P.nextStep(mk({ status: "retry", format: "fb_post", connection_id: "apex-facebook-en", next_attempt_at: SLOT }), SLOT), "publish");
t("a retry later than 2 hours after the slot gives up", P.nextStep(mk({ status: "retry", next_attempt_at: SLOT }), SLOT + 2 * HOUR + 1), "give_up");
t("publishing with a live lock is left alone", P.nextStep(mk({ status: "publishing", lock_until: SLOT + MIN }), SLOT), "none");
t("publishing with an old lock becomes unknown, never retried", P.nextStep(mk({ status: "publishing", lock_until: SLOT - 1 }), SLOT), "unknown_lock");
for (const s of ["published", "failed", "unknown", "held", "canceled"]) { t(s + " is never moved by the tick", P.nextStep(mk({ status: s }), SLOT + DAY), "none"); }

// failure plan
const plan = (attempts, now) => P.failurePlan({ attempts, scheduled_for_ms: SLOT }, now === undefined ? SLOT : now);
t("1st failure waits 5 minutes", plan(1), { status: "retry", next_attempt_at: SLOT + 5 * MIN });
t("2nd failure waits 15 minutes", plan(2), { status: "retry", next_attempt_at: SLOT + 15 * MIN });
t("3rd failure waits 60 minutes", plan(3), { status: "retry", next_attempt_at: SLOT + 60 * MIN });
t("4th failure is final", plan(4).status, "failed");
t("a wait that would pass 2 hours after the slot is final", plan(3, SLOT + 90 * MIN).status, "failed");

// validation
const mediaRow = (kind, extra) => Object.assign({ id: "m" + Math.random(), kind, mime: kind === "image" ? "image/jpeg" : "video/mp4", check_state: "ok", sha256: "e".repeat(64), business_id: "apex" }, extra || {});
const igEn = { id: "apex-instagram-en", network: "instagram", business_id: "apex" }, fbEn = { id: "apex-facebook-en", network: "facebook", business_id: "apex" };
const v = (item, media, conn) => P.validateItem(Object.assign(mk(), { media_ids: JSON.stringify(media.map((r) => r.id)) }, item), media, conn || igEn);
t("an image post with one JPEG is valid", v({}, [mediaRow("image")]).ok, true);
t("an instagram post with no media is refused", v({}, []).ok, false);
t("an instagram image with a video is refused", v({}, [mediaRow("video")]).ok, false);
t("a carousel needs 2 to 20", [v({ format: "ig_carousel" }, [mediaRow("image")]).ok, v({ format: "ig_carousel" }, [mediaRow("image"), mediaRow("image")]).ok, v({ format: "ig_carousel" }, Array.from({ length: 20 }, () => mediaRow("image"))).ok, v({ format: "ig_carousel" }, Array.from({ length: 21 }, () => mediaRow("image"))).ok], [false, true, true, false]);
t("a reel needs one video", [v({ format: "ig_reel" }, [mediaRow("video")]).ok, v({ format: "ig_reel" }, [mediaRow("image")]).ok], [true, false]);
t("a story takes one picture or one video", [v({ format: "ig_story" }, [mediaRow("image")]).ok, v({ format: "ig_story" }, [mediaRow("video")]).ok, v({ format: "ig_story" }, []).ok], [true, true, false]);
t("a facebook text post needs words", [v({ format: "fb_post", caption: "Hello" }, [], fbEn).ok, v({ format: "fb_post", caption: "" }, [], fbEn).ok], [true, false]);
t("a facebook photo needs one image", [v({ format: "fb_photo" }, [mediaRow("image")], fbEn).ok, v({ format: "fb_photo" }, [], fbEn).ok], [true, false]);
t("a facebook reel needs one video", v({ format: "fb_reel" }, [mediaRow("video")], fbEn).ok, true);
t("a format of another network is refused", v({ format: "fb_post", caption: "x" }, [], igEn).ok, false);
const fbCar = v({ format: "ig_carousel" }, [mediaRow("image"), mediaRow("image")], fbEn);
t("a carousel to a Facebook account says it is not available yet", [fbCar.ok, fbCar.errors.map((e) => e.code)], [false, ["fb_carousel_unavailable"]]);
t("every error has Portuguese and English", fbCar.errors.every((e) => e.pt && e.en), true);
t("a file that is still uploading is refused", v({}, [mediaRow("image", { check_state: "uploading" })]).ok, false);
t("a file of another business is refused", v({}, [mediaRow("image", { business_id: "other" })]).ok, false);
t("an unknown format is refused", v({ format: "tiktok" }, []).ok, false);
t("a caption over the Instagram limit is refused", v({ caption: "x".repeat(2201) }, [mediaRow("image")]).ok, false);
t("a caption at the limit is fine", v({ caption: "x".repeat(2200) }, [mediaRow("image")]).ok, true);
t("an Instagram caption with more than 30 hashtags is refused", v({ caption: Array.from({ length: 31 }, (_, i) => "#t" + i).join(" ") }, [mediaRow("image")]).ok, false);

// ---- the tick ---------------------------------------------------------------------------------------------------------------
const notes = [], pushes = [];
function tickDeps(plat) { return Object.assign({}, plat.deps, { notify: async (e, m) => { notes.push(m); }, push: async (e, emails, payload) => { pushes.push({ emails, payload }); return { sent: emails.length }; }, linkSecret: TOKENS.link, mediaOrigin: "https://api.x.test" }); }
async function setup(opts) {
    const o = opts || {};
    const env = makeEnv(); const plat = platform(); notes.length = 0; pushes.length = 0;
    if (o.enable !== false) { await enable(env, o.connection || "apex-instagram-en"); }
    let media = [];
    if (o.media !== false) { const u = await upload(env, jpegBytes(5000)); media = [u.id]; }
    const s = await scheduled(env, Object.assign({ media }, o.item || {}));
    return { env, plat, item: s.item, deps: tickDeps(plat) };
}
const status = (env, id) => one(env, "SELECT * FROM sched_item WHERE id = ?", id);
const posts = (plat) => plat.calls.filter((c) => c.method === "POST" && /media_publish$|\/feed$|\/photos$/.test(c.path));

{ // happy path across ticks
    const { env, plat, item, deps } = await setup();
    t("the item starts scheduled and approved by a person", [item.status, item.approved_by, /^[0-9a-f]{64}$/.test(item.approved_hash)], ["scheduled", "nicole@x.test", true]);
    await socialPublishTick(env, SLOT - 30 * MIN, deps);
    t("too early: nothing is called and nothing changes", [plat.calls.length, status(env, item.id).status], [0, "scheduled"]);
    await socialPublishTick(env, SLOT - 9 * MIN, deps);
    const a = status(env, item.id);
    t("10 minutes before: a container is made", [a.status, a.container_id, plat.calls.length], ["preparing", "cont-1", 1]);
    t("the container call used the publish token and the media link", [plat.calls[0].auth, plat.calls[0].path, /^https:\/\/api\.x\.test\/api\/social\/media\//.test(plat.calls[0].body.image_url)], ["Bearer " + TOKENS.publish, "/17841400000000002/media", true]);
    t("the container call has the caption", plat.calls[0].body.caption, "Hello Apex");
    await socialPublishTick(env, SLOT - 5 * MIN, deps);
    t("before the time the container is only looked at", [status(env, item.id).status, posts(plat).length], ["preparing", 0]);
    await socialPublishTick(env, SLOT + MIN, deps);
    const b = status(env, item.id);
    t("at the time it is published with a link", [b.status, b.platform_post_id, b.post_url, posts(plat).length], ["published", "media-2", "https://www.instagram.com/p/FAKE2/", 1]);
    t("published_at is saved and attempts reset", [typeof b.published_at, b.attempts], ["string", 0]);
    t("the publish call used creation_id", plat.calls.find((c) => /media_publish$/.test(c.path)).body.creation_id, "cont-1");
    await socialPublishTick(env, SLOT + 10 * MIN, deps);
    t("a published item is never touched again", posts(plat).length, 1);
    const ev = rows(env, "SELECT event FROM sched_log WHERE item_id = ? ORDER BY at, rowid", item.id).map((r) => r.event);
    t("the log tells the story", ["create", "approve", "container", "claim", "publish"].every((e) => ev.includes(e)), true);
    t("no caption is in any log row", rows(env, "SELECT detail, caption_hash FROM sched_log").some((r) => /Hello Apex/.test(String(r.detail))), false);
}

{ // two ticks at once: only one wins the claim
    const { env, plat, item, deps } = await setup({ connection: "apex-facebook-en", media: false, item: { connection: "apex-facebook-en", format: "fb_post", caption: "Both ticks" } });
    await Promise.all([socialPublishTick(env, SLOT + MIN, deps), socialPublishTick(env, SLOT + MIN, deps)]);
    t("two ticks at once make exactly one post", posts(plat).length, 1);
    t("and the item is published once", status(env, item.id).status, "published");
}

{ // hash mismatch holds
    const { env, plat, item, deps } = await setup({ connection: "apex-facebook-en", media: false, item: { connection: "apex-facebook-en", format: "fb_post", caption: "Approved words" } });
    env.raw.exec("UPDATE sched_item SET caption = 'Changed behind the screen' WHERE id = '" + item.id + "'");
    await socialPublishTick(env, SLOT + MIN, deps);
    const a = status(env, item.id);
    t("a changed caption holds the item and posts nothing", [a.status, a.error_code, plat.calls.length], ["held", "approval_mismatch", 0]);
    t("an alert went out with the item id and no caption", [notes.length, notes[0].includes(item.id), /Changed behind|Approved words/.test(notes.join(" "))], [1, true, false]);
    t("the owner push went out without the caption", [pushes.length > 0, /Changed behind|Approved words/.test(JSON.stringify(pushes))], [true, false]);
    await socialPublishTick(env, SLOT + 10 * MIN, deps);
    t("a held item is not tried again", plat.calls.length, 0);
}
for (const who of [null, "assistant", "mcp@x.test", "owner@x.test", "ghost@x.test", "seller@x.test"]) {
    const { env, plat, item, deps } = await setup({ connection: "apex-facebook-en", media: false, item: { connection: "apex-facebook-en", format: "fb_post" } });
    env.raw.prepare("UPDATE sched_item SET approved_by = ? WHERE id = ?").run(who, item.id);
    await socialPublishTick(env, SLOT + MIN, deps);
    t("approver " + JSON.stringify(who) + " never publishes", [status(env, item.id).status, plat.calls.length], ["held", 0]);
}
{ // account problems and switches
    for (const [label, sql, code] of [["needs reconnect", "UPDATE social_connection SET state = 'needs_reconnect' WHERE id = 'apex-facebook-en'", "needs_reconnect"], ["disconnected (sealed token only, no secret use for the other kind)", "UPDATE social_connection SET state = 'needs_reconnect' WHERE id = 'apex-facebook-en'", "needs_reconnect"]]) {
        const { env, plat, item, deps } = await setup({ connection: "apex-facebook-en", media: false, item: { connection: "apex-facebook-en", format: "fb_post" } });
        env.raw.exec(sql); await socialPublishTick(env, SLOT + MIN, deps);
        t(label + " holds with no call", [status(env, item.id).status, status(env, item.id).error_code, plat.calls.length], ["held", code, 0]);
    }
    const off = await setup({ enable: false, connection: "apex-facebook-en", media: false, item: { connection: "apex-facebook-en", format: "fb_post" } });
    await socialPublishTick(off.env, SLOT + MIN, off.deps);
    t("the account's own posting switch off holds and posts nothing", [status(off.env, off.item.id).status, status(off.env, off.item.id).error_code, off.plat.calls.length], ["held", "posting_off", 0]);

    const cap = await setup({ connection: "apex-facebook-en", media: false, item: { connection: "apex-facebook-en", format: "fb_post" } });
    await call(cap.env, "account", { body: { connection_id: "apex-facebook-en", posting_enabled: true, daily_cap: 2 } });
    for (let i = 0; i < 2; i++) { cap.env.raw.prepare("INSERT INTO sched_item (id, business_id, connection_id, format, status, published_at, created_by, created_at, updated_at) VALUES (?, 'apex', 'apex-facebook-en', 'fb_post', 'published', ?, 'x', 'x', 'x')").run("old" + i, new Date(SLOT - 3 * HOUR).toISOString()); }
    await socialPublishTick(cap.env, SLOT + MIN, cap.deps);
    t("the daily cap holds the item", [status(cap.env, cap.item.id).status, status(cap.env, cap.item.id).error_code, cap.plat.calls.length], ["held", "daily_cap", 0]);

    const sw = await setup({ connection: "apex-facebook-en", media: false, item: { connection: "apex-facebook-en", format: "fb_post" } });
    let reads = 0; const orig = sw.env.DB.prepare; sw.env.DB.prepare = (s) => { reads++; return orig(s); };
    for (const val of [undefined, "0", "", "true", "yes", "2"]) {
        sw.env.SOCIAL_PUBLISH_ENABLED = val; reads = 0;
        await socialPublishTick(sw.env, SLOT + MIN, sw.deps);
        t("the switch " + JSON.stringify(val) + " reads nothing and posts nothing", [reads, sw.plat.calls.length, status(sw.env, sw.item.id).status], [0, 0, "scheduled"]);
    }
    sw.env.SOCIAL_PUBLISH_ENABLED = "1";
    await socialPublishTick(sw.env, SLOT + MIN, sw.deps);
    t("only exactly 1 turns it on", status(sw.env, sw.item.id).status, "published");
}
{ // idle cost
    const env = makeEnv(); const plat = platform();
    let n = 0; const orig = env.DB.prepare; env.DB.prepare = (s) => { n++; return orig(s); };
    await socialPublishTick(env, T0, tickDeps(plat));
    t("idle: one read, no outside call, no write", [n, plat.calls.length], [1, 0]);
}
{ // retries
    const { env, plat, item, deps } = await setup({ media: false, connection: "apex-facebook-en", item: { connection: "apex-facebook-en", format: "fb_post" } });
    plat.failOn(/POST \/\d+\/feed/, { status: 400, body: { error: { code: 4, message: "too many calls" } } }, 99);
    await socialPublishTick(env, SLOT + MIN, deps);
    let a = status(env, item.id);
    t("a rate limit answer is retried in 5 minutes", [a.status, a.next_attempt_at, a.attempts], ["retry", SLOT + MIN + 5 * MIN, 1]);
    const before = plat.calls.length;
    await socialPublishTick(env, SLOT + 3 * MIN, deps);
    t("before the wait is over nothing is called", plat.calls.length, before);
    await socialPublishTick(env, SLOT + 6 * MIN, deps);
    a = status(env, item.id); t("second failure waits 15 minutes", [a.status, a.next_attempt_at, a.attempts], ["retry", SLOT + 6 * MIN + 15 * MIN, 2]);
    await socialPublishTick(env, SLOT + 22 * MIN, deps);
    a = status(env, item.id); t("third failure waits 60 minutes", [a.status, a.next_attempt_at - (SLOT + 22 * MIN), a.attempts], ["retry", 60 * MIN, 3]);
    await socialPublishTick(env, SLOT + 83 * MIN, deps);
    a = status(env, item.id); t("the fourth failure is final", [a.status, a.error_code], ["failed", "rate_limited"]);
    t("a failure raises an alert with the item id only", [notes.some((m) => m.includes(item.id)), /Hello|Apex words/.test(notes.join(" "))], [true, false]);
    await socialPublishTick(env, SLOT + 200 * MIN, deps);
    t("failed items are not tried again", status(env, item.id).status, "failed");
}
{ // never later than 2 hours after the slot
    const { env, plat, item, deps } = await setup({ media: false, connection: "apex-facebook-en", item: { connection: "apex-facebook-en", format: "fb_post" } });
    plat.failOn(/POST \/\d+\/feed/, { status: 400, body: { error: { code: 4 } } }, 99);
    await socialPublishTick(env, SLOT + 118 * MIN, deps);
    t("a retry that would pass 2 hours after the slot is final", status(env, item.id).status, "failed");
}
{ // unknown outcome
    const { env, plat, item, deps } = await setup({ media: false, connection: "apex-facebook-en", item: { connection: "apex-facebook-en", format: "fb_post", caption: "Lost answer" } });
    plat.failOn(/POST \/\d+\/feed/, "throw", 99);
    await socialPublishTick(env, SLOT + MIN, deps);
    let a = status(env, item.id);
    t("a lost answer is unknown, not a retry", [a.status, a.unknown_outcome], ["unknown", 1]);
    t("Apex looked once at the recent posts", plat.calls.filter((c) => /published_posts$/.test(c.path)).length, 1);
    t("an unknown outcome raises an alert", notes.some((m) => m.includes(item.id)), true);
    const n = plat.calls.length;
    await socialPublishTick(env, SLOT + 2 * HOUR, deps); await socialPublishTick(env, SLOT + 5 * HOUR, deps);
    t("an unknown item is never retried on its own", [plat.calls.length, status(env, item.id).status], [n, "unknown"]);
    const done = await call(env, "mark-posted", { body: { item_id: item.id, post_url: "https://www.facebook.com/apex/posts/1" } });
    t("'it went out' marks it published with the link", [done.status, status(env, item.id).status, status(env, item.id).post_url, status(env, item.id).unknown_outcome], [200, "published", "https://www.facebook.com/apex/posts/1", 0]);
    const evil = await setup({ media: false, connection: "apex-facebook-en", item: { connection: "apex-facebook-en", format: "fb_post" } });
    evil.plat.failOn(/POST \/\d+\/feed/, "throw", 99); await socialPublishTick(evil.env, SLOT + MIN, evil.deps);
    t("a link to another site is refused", (await call(evil.env, "mark-posted", { body: { item_id: evil.item.id, post_url: "https://evil.example/x" } })).status, 400);
    const again = await call(evil.env, "retry-now", { body: { item_id: evil.item.id, confirm_repost: true } });
    t("'post it again' is a person's press and goes to retry", [again.status, status(evil.env, evil.item.id).status, status(evil.env, evil.item.id).unknown_outcome], [200, "retry", 0]);
    const noconfirm = await setup({ media: false, connection: "apex-facebook-en", item: { connection: "apex-facebook-en", format: "fb_post" } });
    noconfirm.plat.failOn(/POST \/\d+\/feed/, "throw", 99); await socialPublishTick(noconfirm.env, SLOT + MIN, noconfirm.deps);
    t("an unknown item cannot be re-posted without the confirmation", (await call(noconfirm.env, "retry-now", { body: { item_id: noconfirm.item.id } })).status, 409);
}
{ // a crash mid publish leaves a stale lock: unknown, never retried
    const { env, plat, item, deps } = await setup({ media: false, connection: "apex-facebook-en", item: { connection: "apex-facebook-en", format: "fb_post" } });
    env.raw.prepare("UPDATE sched_item SET status = 'publishing', lock_until = ?, attempts = 1 WHERE id = ?").run(SLOT + MIN, item.id);
    await socialPublishTick(env, SLOT + 20 * MIN, deps);
    t("a stale publishing lock becomes unknown and nothing is sent", [status(env, item.id).status, status(env, item.id).unknown_outcome, plat.calls.length], ["unknown", 1, 0]);
}
{ // three items per tick, and the outside call cap
    const env = makeEnv(); const plat = platform(); await enable(env, "apex-facebook-en");
    for (let i = 0; i < 5; i++) { await scheduled(env, { connection: "apex-facebook-en", format: "fb_post", caption: "Post " + i, slot: SLOT + i * MIN }); }
    await socialPublishTick(env, SLOT + 30 * MIN, tickDeps(plat));
    t("at most 3 items per tick", rows(env, "SELECT id FROM sched_item WHERE status = 'published'").length, 3);
    await socialPublishTick(env, SLOT + 31 * MIN, tickDeps(plat));
    t("the rest go out on the next tick", rows(env, "SELECT id FROM sched_item WHERE status = 'published'").length, 5);
    const env2 = makeEnv(); const plat2 = platform(); await enable(env2, "apex-instagram-en");
    for (let k = 0; k < 3; k++) {
        const ids = []; for (let i = 0; i < 12; i++) { ids.push((await upload(env2, jpegBytes(3000 + i))).id); }
        const created = await call(env2, "create", { body: { title: "c", scheduled_local: (await import("./social-scheduler-test-kit.mjs")).localOf(SLOT), items: [{ connection_id: "apex-instagram-en", format: "ig_carousel", caption: "car " + k, media_ids: ids, alt_texts: ids.map(() => "") }] } });
        await call(env2, "schedule", { body: { item_id: created.json.items[0].id } });
    }
    await socialPublishTick(env2, SLOT - 5 * MIN, tickDeps(plat2));
    t("outside calls in one tick never pass 40", plat2.calls.length <= 40 && plat2.calls.length > 0, true);
}
t("no token or link secret reached any log line", secretsScan(logged), []);
// ---- review fixes B1, B2 and the unknown item (written before the fix) ----------------------------------------------------
t("B1 a scheduled facebook text more than 2 hours late gives up", P.nextStep(mk({ format: "fb_post", connection_id: "apex-facebook-en" }), SLOT + 2 * HOUR + 1), "give_up");
t("B1 a scheduled facebook text exactly 2 hours late still publishes", P.nextStep(mk({ format: "fb_post", connection_id: "apex-facebook-en" }), SLOT + 2 * HOUR), "publish");
t("B1 a scheduled instagram picture more than 2 hours late gives up", P.nextStep(mk(), SLOT + 2 * HOUR + 1), "give_up");
t("B1 a preparing item with a container more than 2 hours late gives up", P.nextStep(mk({ status: "preparing", container_id: "c1" }), SLOT + 2 * HOUR + 1), "give_up");
t("B1 a preparing carousel more than 2 hours late gives up", P.nextStep(mk({ status: "preparing", container_id: "kids:c1" }), SLOT + 2 * HOUR + 1), "give_up");
t("B1 a preparing item 2 hours late exactly still polls", P.nextStep(mk({ status: "preparing", container_id: "c1" }), SLOT + 2 * HOUR), "poll");
{ // B1: the switch was off for days, then turned on
    const { env, plat, item, deps } = await setup({ media: false, connection: "apex-facebook-en", item: { connection: "apex-facebook-en", format: "fb_post", caption: "Old news" } });
    await socialPublishTick(env, SLOT + 3 * DAY, deps);
    const a = status(env, item.id);
    t("B1 a post found 3 days late is failed as too_late and nothing is sent", [a.status, a.error_code, plat.calls.length, posts(plat).length], ["failed", "too_late", 0, 0]);
    t("B1 the person gets one alert and the log says why", [notes.filter((m) => m.includes(item.id)).length, rows(env, "SELECT id FROM sched_log WHERE item_id = ? AND event = 'failed'", item.id).length], [1, 1]);
    await socialPublishTick(env, SLOT + 3 * DAY + 5 * MIN, deps);
    t("B1 a second tick does nothing more", [notes.filter((m) => m.includes(item.id)).length, plat.calls.length], [1, 0]);
    const edit = await call(env, "update", { body: { item_id: item.id, connection_id: "apex-facebook-en", format: "fb_post", caption: "Fresh", media_ids: [], alt_texts: [], scheduled_local: "2026-12-30 09:00" } });
    t("B1 a failed item can be edited to a new time and goes back to a draft", [edit.status, edit.json && edit.json.item && edit.json.item.status], [200, "draft"]);
}
{ // B1: a container that never finishes
    const { env, plat, item, deps } = await setup();
    await socialPublishTick(env, SLOT - 5 * MIN, deps);
    plat.containerStatus["cont-1"] = "IN_PROGRESS";
    await socialPublishTick(env, SLOT + MIN, deps);
    t("B1 in progress at the time: still preparing", status(env, item.id).status, "preparing");
    await socialPublishTick(env, SLOT + 2 * HOUR - MIN, deps);
    t("B1 in progress just before 2 hours: still preparing", status(env, item.id).status, "preparing");
    notes.length = 0;
    await socialPublishTick(env, SLOT + 2 * HOUR + MIN, deps);
    t("B1 in progress after 2 hours: failed as too_late with one alert and no publish", [status(env, item.id).status, status(env, item.id).error_code, notes.filter((m) => m.includes(item.id)).length, plat.calls.filter((c) => /media_publish$/.test(c.path)).length], ["failed", "too_late", 1, 0]);
}
{ // B2: edited and approved again while the tick is busy with another item
    const env = makeEnv(); const plat = platform(); notes.length = 0; pushes.length = 0;
    await enable(env, "apex-facebook-en");
    const a = await scheduled(env, { connection: "apex-facebook-en", format: "fb_post", caption: "First", slot: SLOT });
    const b = await scheduled(env, { connection: "apex-facebook-en", format: "fb_post", caption: "OLD words", slot: SLOT + MIN });
    const deps = tickDeps(plat); const inner = deps.fetch; let raced = false;
    deps.fetch = async (u, o) => {
        if (!raced && /\/feed$/.test(new URL(u).pathname)) {
            raced = true;
            const e = await call(env, "update", { body: { item_id: b.item.id, connection_id: "apex-facebook-en", format: "fb_post", caption: "NEW words", media_ids: [], alt_texts: [], scheduled_local: "2026-12-29 19:00" } });
            const sc = await call(env, "schedule", { body: { item_id: b.item.id } });
            t("B2 setup: the edit and the new approval went through", [e.status, sc.status], [200, 200]);
        }
        return await inner(u, o);
    };
    await socialPublishTick(env, SLOT + 5 * MIN, deps);
    const sent = plat.calls.filter((c) => c.method === "POST" && /\/feed$/.test(c.path)).map((c) => c.body.message);
    t("B2 the old words never go out after a new approval", sent, ["First"]);
    const row = status(env, b.item.id);
    t("B2 the edited item stays scheduled with the new words for its new time", [row.status, row.caption, row.attempts], ["scheduled", "NEW words", 0]);
}
{ // an unknown post can be cleared by a person (cancel = checked, it did not go out)
    const { env, plat, item, deps } = await setup({ media: false, connection: "apex-facebook-en", item: { connection: "apex-facebook-en", format: "fb_post", caption: "Unsure" } });
    plat.failOn(/POST \/\d+\/feed/, "throw", 99);
    await socialPublishTick(env, SLOT + MIN, deps);
    t("unknown setup", status(env, item.id).status, "unknown");
    const c = await call(env, "cancel", { body: { item_id: item.id } });
    t("an unknown post can be marked checked (canceled) by a person", [c.status, status(env, item.id).status], [200, "canceled"]);
    t("the log says it was canceled from unknown", rows(env, "SELECT detail FROM sched_log WHERE item_id = ? AND event = 'cancel'", item.id).map((r) => r.detail), ["unknown"]);
    const n = plat.calls.length; await socialPublishTick(env, SLOT + 5 * MIN, deps);
    t("a canceled unknown post is never sent", plat.calls.length, n);
}

finish();
