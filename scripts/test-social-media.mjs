// Post Scheduler: upload checks by file bytes, signed links. Written BEFORE worker/social-media.mjs.
//   node scripts/test-social-media.mjs
import { sniffMedia, signMediaLink, verifyMediaLink, MEDIA_LIMITS, LINK_PURPOSE, LINK_TTL_SEC } from "../worker/social-media.mjs";
import { t, finish, makeEnv, call, upload, jpegBytes, pngBytes, mp4Bytes, exeBytes, rows, one, T0, TOKENS, STAFF, logged, secretsScan } from "./social-scheduler-test-kit.mjs";

// ---- magic numbers, never file names ---------------------------------------------------------------
const j = sniffMedia(jpegBytes(4096, 1080, 1350));
t("a JPEG is an image", [j.ok, j.kind, j.mime, j.ext], [true, "image", "image/jpeg", "jpg"]);
t("the JPEG size is read from the file", [j.width, j.height], [1080, 1350]);
const png = sniffMedia(pngBytes());
t("a PNG is refused for Instagram (JPEG only)", [png.ok, typeof png.pt, typeof png.en], [false, "string", "string"]);
t("the refusal says why in both languages", /JPEG/.test(png.en) && /JPEG/.test(png.pt), true);
const mp4 = sniffMedia(mp4Bytes(8192, "isom"));
t("an mp4 is a video", [mp4.ok, mp4.kind, mp4.mime], [true, "video", "video/mp4"]);
t("a mov is a video", [sniffMedia(mp4Bytes(8192, "qt  ")).ok, sniffMedia(mp4Bytes(8192, "qt  ")).mime], [true, "video/quicktime"]);
t("an mp4 with another common brand is a video", sniffMedia(mp4Bytes(8192, "mp42")).ok, true);
t("a program file is refused", sniffMedia(exeBytes()).ok, false);
t("an empty file is refused", sniffMedia(new Uint8Array(0)).ok, false);
t("HEIC is refused", sniffMedia(mp4Bytes(8192, "heic")).ok, false);
t("text renamed jpg is refused", sniffMedia(new TextEncoder().encode("hello world, not a picture at all")).ok, false);
t("one constants block holds the caps", [typeof MEDIA_LIMITS.imageMaxBytes, typeof MEDIA_LIMITS.videoMaxBytes, typeof MEDIA_LIMITS.partBytes, typeof MEDIA_LIMITS.perPostMax], ["number", "number", "number", "number"]);
t("parts are 8 MB", MEDIA_LIMITS.partBytes, 8 * 1024 * 1024);

// ---- the upload routes ---------------------------------------------------------------------------------
const env = makeEnv();
const up = await upload(env, jpegBytes(5000, 1080, 1350));
t("a JPEG uploads through start, part, finish", [!!up.id, up.media && up.media.kind, up.media && up.media.check_state], [true, "image", "ok"]);
const row = one(env, "SELECT * FROM social_media WHERE id = ?", up.id);
t("stored under social-media/apex/<id>.jpg", row.r2_key, "social-media/apex/" + up.id + ".jpg");
t("the file is in R2", env.files.has(row.r2_key), true);
t("a fingerprint is saved", /^[0-9a-f]{64}$/.test(row.sha256), true);
t("business is apex", row.business_id, "apex");
t("no upload id is left after finishing", row.upload_id, null);

const png2 = await upload(env, pngBytes());
t("a PNG upload is refused with a plain reason", [png2.error.status, typeof png2.error.json.error_pt], [400, "string"]);
t("a refused file leaves nothing in R2 and no row", [env.files.size, rows(env, "SELECT id FROM social_media").length, env.uploads.size], [1, 1, 0]);
const exe = await upload(env, exeBytes());
t("a program file is refused", exe.error.status, 400);

const vid = await upload(env, mp4Bytes(9000, "isom"));
t("an mp4 uploads", [vid.media && vid.media.kind, one(env, "SELECT r2_key FROM social_media WHERE id = ?", vid.id).r2_key.endsWith(".mp4")], ["video", true]);

const tooBig = await call(env, "media-start", { body: { bytes: MEDIA_LIMITS.videoMaxBytes + 1, parts: 100 } });
t("a file over the cap is refused at the start", tooBig.status, 400);
const wrongParts = await call(env, "media-start", { body: { bytes: 20 * 1024 * 1024, parts: 1 } });
t("the number of parts must match the size", wrongParts.status, 400);
const bad = await call(env, "media-start", { body: { bytes: "x", parts: 1 } });
t("a size that is not a number is refused", bad.status, 400);

// a part larger than allowed, a part for a media that is not ours
const s2 = await call(env, "media-start", { body: { bytes: 5000, parts: 1 } });
const big = await call(env, "media-part", { query: { id: s2.json.media_id, n: "1" }, raw: new Uint8Array(MEDIA_LIMITS.partBytes + 1) });
t("a part over 8 MB is refused", big.status, 413);
const nopart = await call(env, "media-part", { query: { id: "nope", n: "1" }, raw: jpegBytes() });
t("a part for an unknown media is 404", nopart.status, 404);

// remove
const rm = await call(env, "media-remove", { body: { media_id: up.id } });
t("an unused file can be removed", [rm.status, env.files.has(row.r2_key), one(env, "SELECT id FROM social_media WHERE id = ?", up.id)], [200, false, undefined]);

// ---- signed links -------------------------------------------------------------------------------------------
const secret = TOKENS.link;
const exp = Math.floor(T0 / 1000) + LINK_TTL_SEC;
t("a link lasts 30 minutes", LINK_TTL_SEC, 1800);
const sig = await signMediaLink(secret, "apex", "m1", exp);
t("a signature is 64 hex characters", /^[0-9a-f]{64}$/.test(sig), true);
t("it verifies", await verifyMediaLink(secret, "apex", "m1", exp, sig, T0), true);
t("a promo style signature (other purpose) never opens a post file", await verifyMediaLink(secret, "apex", "m1", exp, await (async () => {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const buf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("help-file\nbs-promo/m1\n" + exp + "\nstaff"));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
})(), T0), false);
t("the purpose string is its own", LINK_PURPOSE.startsWith("social-media"), true);
t("expired is refused", await verifyMediaLink(secret, "apex", "m1", exp, sig, (exp + 1) * 1000), false);
t("an expiry too far ahead is refused", await verifyMediaLink(secret, "apex", "m1", exp + 7200, await signMediaLink(secret, "apex", "m1", exp + 7200), T0), false);
t("another media id is refused", await verifyMediaLink(secret, "apex", "m2", exp, sig, T0), false);
t("another business is refused", await verifyMediaLink(secret, "other", "m1", exp, sig, T0), false);
t("a changed expiry is refused", await verifyMediaLink(secret, "apex", "m1", exp + 1, sig, T0), false);
t("a wrong signature is refused", await verifyMediaLink(secret, "apex", "m1", exp, "0".repeat(64), T0), false);
t("a wrong secret is refused", await verifyMediaLink("OTHER", "apex", "m1", exp, sig, T0), false);
t("no secret refuses", await verifyMediaLink("", "apex", "m1", exp, sig, T0), false);
t("junk signature text is refused", await verifyMediaLink(secret, "apex", "m1", exp, "zz", T0), false);

// the public route
const vrow = one(env, "SELECT * FROM social_media WHERE id = ?", vid.id);
const goodSig = await signMediaLink(secret, "apex", vid.id, exp);
const pub = (id, e, s, user) => call(env, "public-media", { user: null, method: "GET", query: { e: String(e), s }, extra: { id }, deps: { now: () => T0 } });
const okRes = await pub(vid.id, exp, goodSig);
t("the signed link opens the file with no sign in", okRes.status, 200);
t("it is served as the real type, no sniffing", [okRes.res.headers.get("Content-Type"), okRes.res.headers.get("X-Content-Type-Options")], ["video/mp4", "nosniff"]);
t("it is not stored by anyone", /no-store/.test(okRes.res.headers.get("Cache-Control")), true);
t("a wrong signature is a plain 404", (await pub(vid.id, exp, "0".repeat(64))).status, 404);
t("an expired link is a plain 404", (await pub(vid.id, Math.floor(T0 / 1000) - 5, await signMediaLink(secret, "apex", vid.id, Math.floor(T0 / 1000) - 5))).status, 404);
t("a link signed for another business never opens it", (await pub(vid.id, exp, await signMediaLink(secret, "bizB", vid.id, exp))).status, 404);
t("an unknown id is a plain 404", (await pub("nope", exp, goodSig)).status, 404);
t("a path style id is a plain 404", (await pub("../x", exp, goodSig)).status, 404);
t("no secret in the Worker means 404", (await call(env, "public-media", { user: null, query: { e: String(exp), s: goodSig }, extra: { id: vid.id }, deps: { now: () => T0, linkSecret: "" } })).status, 404);
t("the staff preview needs sign in", (await call(env, "media-file", { user: null, extra: { id: vid.id } })).status, 401);
t("non staff cannot use the staff preview", (await call(env, "media-file", { user: "owner@x.test", extra: { id: vid.id } })).status, 403);
t("staff can preview", (await call(env, "media-file", { extra: { id: vid.id } })).status, 200);
t("no token or link secret reached any log line", secretsScan(logged), []);
finish();
