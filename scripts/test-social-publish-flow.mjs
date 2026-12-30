// Post Scheduler: the whole publish flow against a FAKE Meta behind the Phase 0 module
// (worker/social-meta.mjs, imported, never edited). Written BEFORE worker/social-publish-tick.mjs.
// scripts/test-social-meta.mjs belongs to Phase 0 and is not touched here.
//   node scripts/test-social-publish-flow.mjs
import { socialPublishTick } from "../worker/social-publish-tick.mjs";
import { verifyMediaLink } from "../worker/social-media.mjs";
import { t, finish, makeEnv, call, upload, scheduled, enable, platform, jpegBytes, mp4Bytes, rows, one, localOf, T0, MIN, HOUR, TOKENS, logged, secretsScan, FB_PAGE, IG_UID } from "./social-scheduler-test-kit.mjs";

const SLOT = T0 + 2 * HOUR;
const notes = [], pushes = [];
const tickDeps = (plat) => Object.assign({}, plat.deps, { notify: async (e, m) => { notes.push(m); }, push: async (e, emails, p) => { pushes.push(JSON.stringify(p)); return {}; }, linkSecret: TOKENS.link, mediaOrigin: "https://api.x.test" });
const st = (env, id) => one(env, "SELECT * FROM sched_item WHERE id = ?", id);
const calls = (plat, re) => plat.calls.filter((c) => re.test(c.method + " " + c.path));
async function go(conn, format, caption, mediaKinds, opt) {
    const env = makeEnv((opt && opt.env) || {}); const plat = platform(); notes.length = 0; pushes.length = 0;
    await enable(env, conn);
    const ids = []; for (const k of mediaKinds) { ids.push((await upload(env, k === "video" ? mp4Bytes(9000 + ids.length) : jpegBytes(4000 + ids.length * 17))).id); }
    const s = await scheduled(env, { connection: conn, format, caption, media: ids, slot: SLOT });
    if (s.error) { throw new Error("setup failed: " + JSON.stringify(s.error.json)); }
    return { env, plat, item: s.item, deps: tickDeps(plat), ids };
}

// ---- Instagram ------------------------------------------------------------------------------------------------------
{ // image: signed link works, alt text sent
    const r = await go("apex-instagram-en", "ig_image", "Image post", ["image"]);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    const c = calls(r.plat, /POST .*\/media$/)[0];
    const u = new URL(c.body.image_url);
    t("the media link has path, expiry and signature", [u.pathname === "/api/social/media/" + r.ids[0], /^\d+$/.test(u.searchParams.get("e")), /^[0-9a-f]{64}$/.test(u.searchParams.get("s"))], [true, true, true]);
    t("the signed link verifies and lasts 30 minutes", [await verifyMediaLink(TOKENS.link, "apex", r.ids[0], Number(u.searchParams.get("e")), u.searchParams.get("s"), SLOT - 5 * MIN), Number(u.searchParams.get("e")) - Math.floor((SLOT - 5 * MIN) / 1000)], [true, 1800]);
    t("the Instagram account id is in the path", c.path, "/" + IG_UID.en + "/media");
    t("the app secret proof is sent (not the token) as a body field", [typeof c.body.appsecret_proof, JSON.stringify([c.url, c.body]).includes(TOKENS.publish)], ["string", false]);
}
{ // carousel
    const r = await go("apex-instagram-pt", "ig_carousel", "Carrossel", ["image", "image", "image"]);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    const kids = calls(r.plat, /POST .*\/media$/).filter((c) => c.body.is_carousel_item === true);
    t("one child container for each picture", kids.length, 3);
    const parent = calls(r.plat, /POST .*\/media$/).find((c) => c.body.media_type === "CAROUSEL");
    t("then one carousel container with the children", [parent && parent.body.children.length, parent && parent.body.caption], [3, "Carrossel"]);
    t("the item is preparing with the parent container", [st(r.env, r.item.id).status, /^cont-4$/.test(st(r.env, r.item.id).container_id)], ["preparing", true]);
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("then it is published", st(r.env, r.item.id).status, "published");
    t("the publish used the parent container", calls(r.plat, /media_publish$/)[0].body.creation_id, "cont-4");
}
{ // reel
    const r = await go("apex-instagram-en", "ig_reel", "Reel", ["video"]);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    const c = calls(r.plat, /POST .*\/media$/)[0];
    t("a reel container uses media_type REELS and video_url", [c.body.media_type, /\/api\/social\/media\//.test(c.body.video_url), c.body.caption], ["REELS", true, "Reel"]);
    r.plat.containerStatus["cont-1"] = "IN_PROGRESS";
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("a container still in progress at the time waits (no publish)", [st(r.env, r.item.id).status, calls(r.plat, /media_publish$/).length], ["preparing", 0]);
    r.plat.containerStatus["cont-1"] = "FINISHED";
    await socialPublishTick(r.env, SLOT + 2 * MIN, r.deps);
    t("when finished it publishes", st(r.env, r.item.id).status, "published");
    t("the publishing limit was read first", r.plat.calls.findIndex((c) => /content_publishing_limit/.test(c.path)) < r.plat.calls.findIndex((c) => /media_publish$/.test(c.path)), true);
}
{ // story
    const r = await go("apex-instagram-en", "ig_story", "not sent", ["image"]);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    const c = calls(r.plat, /POST .*\/media$/)[0];
    t("a story container uses media_type STORIES and sends no caption", [c.body.media_type, "caption" in c.body], ["STORIES", false]);
}
{ // container error and expiry: a new container is made, with the retry rules
    const r = await go("apex-instagram-en", "ig_image", "Err", ["image"]);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    r.plat.containerStatus["cont-1"] = "ERROR";
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    let a = st(r.env, r.item.id);
    t("a container ERROR goes to retry and drops the container", [a.status, a.container_id, a.error_code], ["retry", null, "container_error"]);
    await socialPublishTick(r.env, SLOT + 7 * MIN, r.deps);
    t("the retry makes a new container", [st(r.env, r.item.id).status, st(r.env, r.item.id).container_id], ["preparing", "cont-2"]);
    r.plat.containerStatus["cont-2"] = "EXPIRED";
    await socialPublishTick(r.env, SLOT + 8 * MIN, r.deps);
    t("an EXPIRED container also goes to retry", [st(r.env, r.item.id).status, st(r.env, r.item.id).error_code], ["retry", "container_expired"]);
}
{ // unknown outcome on Instagram: found in the recent posts
    const r = await go("apex-instagram-en", "ig_image", "Found it", ["image"]);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    r.plat.failOn(/POST .*media_publish$/, "throw", 9);
    r.plat.recent = [{ id: "media-77", caption: "Found it", permalink: "https://www.instagram.com/p/FOUND/", timestamp: new Date(SLOT + 30000).toISOString() }];
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    const a = st(r.env, r.item.id);
    t("a lost answer that Apex then finds on the account is published with its link", [a.status, a.post_url, a.platform_post_id, a.unknown_outcome], ["published", "https://www.instagram.com/p/FOUND/", "media-77", 0]);
    t("only one publish was ever sent", calls(r.plat, /media_publish$/).length, 1);
}
{ // unknown outcome on Instagram: not found
    const r = await go("apex-instagram-en", "ig_image", "Not found", ["image"]);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    r.plat.failOn(/POST .*media_publish$/, "throw", 9); r.plat.recent = [{ id: "x", caption: "something else", permalink: "https://www.instagram.com/p/OTHER/" }];
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("not found: unknown, with an alert and a plain reason", [st(r.env, r.item.id).status, st(r.env, r.item.id).error_code, notes.length > 0], ["unknown", "unknown_outcome", true]);
}

// ---- Facebook ---------------------------------------------------------------------------------------------------------
{ // text
    const r = await go("apex-facebook-pt", "fb_post", "Texto <b>com html</b> & mais", []);
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    const acc = calls(r.plat, /GET \/me\/accounts/)[0], feed = calls(r.plat, /POST .*\/feed$/)[0];
    t("the Page list uses the publish account's token and the feed uses the Page token", [acc && acc.path, acc && acc.auth, feed.auth, feed.path], ["/me/accounts", "Bearer " + TOKENS.publish, "Bearer " + TOKENS.page, "/" + FB_PAGE.pt + "/feed"]);
    t("the message is sent as plain text", feed.body.message, "Texto <b>com html</b> & mais");
    const a = st(r.env, r.item.id);
    t("published with a link", [a.status, a.platform_post_id, a.post_url], ["published", FB_PAGE.pt + "_1", "https://www.facebook.com/" + FB_PAGE.pt + "_1"]);
}
{ // photo
    const r = await go("apex-facebook-en", "fb_photo", "Photo", ["image"]);
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    const c = calls(r.plat, /POST .*\/photos$/)[0];
    t("a photo uses url and caption", [c.path, /\/api\/social\/media\//.test(c.body.url), c.body.caption], ["/" + FB_PAGE.en + "/photos", true, "Photo"]);
    t("published", st(r.env, r.item.id).status, "published");
}
{ // reel
    const r = await go("apex-facebook-en", "fb_reel", "Reel text", ["video"]);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    const start = calls(r.plat, /POST .*video_reels$/)[0], up = r.plat.calls.find((c) => c.host === "rupload.facebook.com");
    t("a reel starts, then the file is handed over by link", [start.body.upload_phase, up && /OAuth/.test(up.auth), up && /\/api\/social\/media\//.test(up.headers.file_url)], ["start", true, true]);
    t("the item is preparing with the video id", [st(r.env, r.item.id).status, st(r.env, r.item.id).container_id], ["preparing", "vid-1"]);
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    const fin = calls(r.plat, /POST .*video_reels$/).find((c) => c.body.upload_phase === "finish");
    t("at the time it finishes with PUBLISHED and the text, then waits for Facebook to say published", [fin.body.video_state, fin.body.video_id, fin.body.description, st(r.env, r.item.id).status], ["PUBLISHED", "vid-1", "Reel text", "preparing"]);
    await socialPublishTick(r.env, SLOT + 2 * MIN, r.deps);
    t("the next poll sees publish_status published and marks it published", [st(r.env, r.item.id).status, st(r.env, r.item.id).post_url], ["published", "https://www.facebook.com/reel/vid-1"]);
}
{ // reel stuck at upload_complete (the real 2026-12-30 case): finish is sent once, never twice, never a second upload
    const r = await go("apex-facebook-en", "fb_reel", "Stuck reel", ["video"]);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    r.plat.videoStatus = "upload_complete";
    const fins = () => calls(r.plat, /POST .*video_reels$/).filter((c) => c.body.upload_phase === "finish");
    const logs = (ev) => rows(r.env, "SELECT detail FROM sched_log WHERE item_id = ? AND event = ?", r.item.id, ev).map((x) => x.detail);
    await socialPublishTick(r.env, SLOT - 3 * MIN, r.deps);
    t("before the time nothing is finished", [fins().length, st(r.env, r.item.id).status], [0, "preparing"]);
    r.plat.neverPublishes = true;
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("at the time finish is sent once with PUBLISHED and the caption", [fins().length, fins()[0].body.video_state, fins()[0].body.description, st(r.env, r.item.id).status], [1, "PUBLISHED", "Stuck reel", "preparing"]);
    await socialPublishTick(r.env, SLOT + 2 * MIN, r.deps);
    await socialPublishTick(r.env, SLOT + 3 * MIN, r.deps);
    t("more polls never send finish again and never start a second upload", [fins().length, calls(r.plat, /POST .*video_reels$/).filter((c) => c.body.upload_phase === "start").length, st(r.env, r.item.id).container_id], [1, 1, "vid-1"]);
    t("the finish outcome is in the log", [logs("fb_reel_finish").length >= 2, /^sending/.test(logs("fb_reel_finish")[0]), /^ok/.test(logs("fb_reel_finish")[1])], [true, true, true]);
    r.plat.neverPublishes = false;
    await socialPublishTick(r.env, SLOT + 4 * MIN, r.deps);
    t("when Facebook says published it is published", st(r.env, r.item.id).status, "published");
}
{ // finish refused with a rate limit: not counted as sent, sent again on the retry; a refusal by Facebook fails with no second upload
    const r = await go("apex-facebook-pt", "fb_reel", "Rate reel", ["video"]);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    r.plat.videoStatus = "upload_complete";
    r.plat.failOn(/POST \/\d+\/video_reels$/, { status: 400, body: { error: { code: 4, message: "rate" } } }, 1);
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("a rate limited finish goes to retry", st(r.env, r.item.id).status, "retry");
    await socialPublishTick(r.env, SLOT + 30 * MIN, r.deps);
    const fins = calls(r.plat, /POST .*video_reels$/).filter((c) => c.body.upload_phase === "finish");
    t("the retry sends finish again (the first never reached Facebook)", [fins.length, st(r.env, r.item.id).status], [2, "preparing"]);
    const e = await go("apex-facebook-en", "fb_reel", "Bad reel", ["video"]);
    await socialPublishTick(e.env, SLOT - 5 * MIN, e.deps);
    e.plat.videoStatus = "error";
    await socialPublishTick(e.env, SLOT + MIN, e.deps);
    t("a video Facebook refused fails with no second upload and logs why", [st(e.env, e.item.id).status, calls(e.plat, /POST .*video_reels$/).length, rows(e.env, "SELECT detail FROM sched_log WHERE item_id = ? AND event = 'fb_reel_finish'", e.item.id).some((x) => /No second upload/.test(x.detail))], ["failed", 1, true]);
}
{ // reel diagnostics: one scrubbed log row per poll and one after the file hand over
    const r = await go("apex-facebook-pt", "fb_reel", "Reel diag", ["video"]);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    const logs = (ev) => rows(r.env, "SELECT detail FROM sched_log WHERE item_id = ? AND event = ?", r.item.id, ev).map((x) => x.detail);
    t("the file hand over is logged once with its status and body", [logs("fb_reel_upload").length, /http=200/.test(logs("fb_reel_upload")[0]), /success:true/.test(logs("fb_reel_upload")[0])], [1, true, true]);
    r.plat.failOn(/GET \/vid-\d+$/, { status: 400, body: { error: { code: 100, message: "Bad call with Bearer " + TOKENS.page + " token EAABLOOKSREALTOKEN12345 at https://x.test/media/abc?sig=SECRETSIGNEDVALUE123456789012345678901234" } } }, 1);
    await socialPublishTick(r.env, SLOT - 4 * MIN, r.deps);
    t("a failed status read logs one row with the http status and the Meta error", [logs("fb_reel_poll").length, /http=400/.test(logs("fb_reel_poll")[0]), /err=100/.test(logs("fb_reel_poll")[0])], [1, true, true]);
    r.plat.videoStatus = "processing";
    await socialPublishTick(r.env, SLOT - 3 * MIN, r.deps);
    t("a not ready status logs one more row with the video status", [logs("fb_reel_poll").length, /http=200 video_status=processing/.test(logs("fb_reel_poll")[1])], [2, true]);
    r.plat.videoStatus = "ready";
    await socialPublishTick(r.env, SLOT - 2 * MIN, r.deps);
    t("a ready status logs one more row", [logs("fb_reel_poll").length, /video_status=ready/.test(logs("fb_reel_poll")[2])], [3, true]);
    const all = rows(r.env, "SELECT detail FROM sched_log WHERE item_id = ?", r.item.id).map((x) => x.detail || "").join("\n");
    t("no token and no signed value appears in any log row", [all.includes(TOKENS.page), all.includes(TOKENS.publish), all.includes("SECRETSIGNEDVALUE"), all.includes("EAABLOOKSREAL"), all.includes("x.test/media/abc")], [false, false, false, false, false]);
}
{ // not available: facebook carousel
    const env = makeEnv(); await enable(env, "apex-facebook-en");
    const ids = [(await upload(env, jpegBytes(3000))).id, (await upload(env, jpegBytes(3100))).id];
    const made = await scheduled(env, { connection: "apex-facebook-en", format: "ig_carousel", media: ids });
    t("a carousel for a Facebook account cannot be scheduled and says why", [made.error && made.error.status, made.error && made.error.json.error_en, made.error && made.error.json.error_pt && true], [400, "Carousels are not available yet for Facebook.", true]);
}

// ---- error kinds ------------------------------------------------------------------------------------------------------------
{ // 190: needs reconnect
    const r = await go("apex-instagram-en", "ig_image", "x", ["image"]);
    r.plat.failOn(/POST .*\/media$/, { status: 400, body: { error: { code: 190, message: "Error validating access token EAAB-SECRET-LOOKING-TOKEN-1234567890" } } }, 9);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    t("code 190 holds the item and marks the account needs_reconnect", [st(r.env, r.item.id).status, st(r.env, r.item.id).error_code, one(r.env, "SELECT state FROM social_connection WHERE id = 'apex-instagram-en'").state], ["held", "needs_reconnect", "needs_reconnect"]);
    t("error text never holds a token", /EAAB|SECRET-LOOKING/.test(String(st(r.env, r.item.id).error_text)), false);
}
{ // 200: missing scope
    const r = await go("apex-instagram-en", "ig_image", "x", ["image"]);
    r.plat.failOn(/POST .*\/media$/, { status: 403, body: { error: { code: 200, message: "permission" } } }, 9);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    t("code 200 holds as missing_scope and sets the account state", [st(r.env, r.item.id).status, st(r.env, r.item.id).error_code, one(r.env, "SELECT state FROM social_connection WHERE id = 'apex-instagram-en'").state], ["held", "missing_scope", "missing_scope"]);
}
{ // 368 blocked
    const r = await go("apex-instagram-en", "ig_image", "x", ["image"]);
    r.plat.failOn(/POST .*\/media$/, { status: 400, body: { error: { code: 368, message: "blocked" } } }, 9);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    t("code 368 fails the item for good and marks blocked_by_meta", [st(r.env, r.item.id).status, one(r.env, "SELECT state FROM social_connection WHERE id = 'apex-instagram-en'").state], ["failed", "blocked_by_meta"]);
}
{ // transient on container create (safe) retries; a plain 400 other fails
    const r = await go("apex-instagram-en", "ig_image", "x", ["image"]);
    r.plat.failOn(/POST .*\/media$/, "throw", 1);
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    t("a network error before any publish is a safe retry", [st(r.env, r.item.id).status, st(r.env, r.item.id).unknown_outcome], ["retry", 0]);
    const q = await go("apex-instagram-en", "ig_image", "x", ["image"]);
    q.plat.failOn(/POST .*\/media$/, { status: 400, body: { error: { code: 100, message: "bad param" } } }, 9);
    await socialPublishTick(q.env, SLOT - 5 * MIN, q.deps);
    t("a plain refusal from Meta fails the item with the code (no retry)", [st(q.env, q.item.id).status, st(q.env, q.item.id).error_code], ["failed", "meta_100"]);
}
{ // scope check: no call at all
    const r = await go("apex-instagram-en", "ig_image", "x", ["image"]);
    r.env.raw.exec("UPDATE social_connection SET sealed_token = 'sealed:SEALED-FAKE-TOKEN', scopes = '[\"instagram_basic\",\"pages_read_engagement\"]' WHERE id = 'apex-instagram-en'");
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    t("a missing scope stops the item without any call to Meta", [st(r.env, r.item.id).status, st(r.env, r.item.id).error_code, r.plat.calls.length], ["held", "missing_scope", 0]);
    const ok = await go("apex-instagram-en", "ig_image", "x", ["image"]);
    ok.env.raw.exec("UPDATE social_connection SET sealed_token = 'sealed:SEALED-FAKE-TOKEN', scopes = '[\"instagram_basic\",\"instagram_content_publish\",\"pages_read_engagement\"]' WHERE id = 'apex-instagram-en'");
    await socialPublishTick(ok.env, SLOT - 5 * MIN, ok.deps);
    t("with the scopes the sealed token is used, not the Worker secret", [ok.plat.calls[0].auth, st(ok.env, ok.item.id).status], ["Bearer SEALED-FAKE-TOKEN", "preparing"]);
}
{ // Facebook Page task missing
    const r = await go("apex-facebook-en", "fb_post", "x", []);
    r.plat.pageTasks = ["MODERATE"];
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("a Page without CREATE_CONTENT holds as missing_scope and posts nothing", [st(r.env, r.item.id).status, st(r.env, r.item.id).error_code, calls(r.plat, /\/feed$/).length], ["held", "missing_scope", 0]);
}
{ // the Apex secret is for Apex only
    const r = await go("apex-instagram-en", "ig_image", "x", ["image"]);
    r.env.raw.exec("INSERT INTO social_connection (id, business_id, network, account_key, language, name, account_id, state, page_id) VALUES ('bizb-ig', 'bizB', 'instagram', 'en', 'en', 'B', '555', 'connected', '666')");
    r.env.raw.exec("INSERT INTO sched_item (id, business_id, connection_id, format, caption, media_ids, scheduled_for_ms, status, approved_by, approved_at, approved_hash, created_by, created_at, updated_at) VALUES ('b-item', 'bizB', 'bizb-ig', 'ig_image', 'b', '[]', " + (SLOT - MIN) + ", 'scheduled', 'nicole@x.test', 'x', 'h', 'x', 'x', 'x')");
    await socialPublishTick(r.env, SLOT - MIN, r.deps);
    const b = st(r.env, "b-item");
    t("another business without its own sealed token gets not_connected and no call", [b.status, b.error_code, r.plat.calls.filter((c) => /555|666/.test(c.path)).length], ["held", "not_connected", 0]);
    t("the Apex publish secret never went out for it", r.plat.calls.some((c) => /555|666/.test(c.path) && /PUBLISH-TOKEN/.test(String(c.auth))), false);
}
{ // the read secret never publishes
    const r = await go("apex-instagram-en", "ig_image", "x", ["image"], { env: { SOCIAL_META_PUBLISH_TOKEN: undefined } });
    delete r.env.SOCIAL_META_PUBLISH_TOKEN;
    await socialPublishTick(r.env, SLOT - 5 * MIN, r.deps);
    t("with no publish secret Apex posts nothing and never falls back to the read token", [st(r.env, r.item.id).status, st(r.env, r.item.id).error_code, r.plat.calls.length], ["held", "not_connected", 0]);
}
{ // secrets everywhere
    const r = await go("apex-facebook-en", "fb_post", "Secret scan", []);
    r.plat.failOn(/POST .*\/feed$/, { status: 400, body: { error: { code: 100, message: "Bearer " + TOKENS.page + " access_token=" + TOKENS.publish } } }, 1);
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    const dump = JSON.stringify(rows(r.env, "SELECT * FROM sched_item")) + JSON.stringify(rows(r.env, "SELECT * FROM sched_log")) + notes.join("|") + pushes.join("|");
    t("no token in any row, log, alert or push", Object.values(TOKENS).some((s) => dump.includes(s)), false);
    t("no token in any address or body sent to Meta", r.plat.calls.some((c) => Object.values(TOKENS).some((s) => c.url.includes(s) || JSON.stringify(c.body || {}).includes(s))), false);
    t("the token only travels in the Authorization header", r.plat.calls.every((c) => !c.auth || /^(Bearer|OAuth) /.test(c.auth)), true);
}
t("no token or link secret reached any console line", secretsScan(logged), []);
finish();
