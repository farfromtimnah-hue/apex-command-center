// Post Scheduler: the business wall and the sign in rules. Written BEFORE worker/social-posts-routes.mjs.
//   node scripts/test-social-wall.mjs
import { readFileSync } from "node:fs";
import { socialBusinessOf } from "../worker/social-business.mjs";
import { t, finish, makeEnv, call, upload, scheduled, enable, jpegBytes, rows, one, localOf, T0, HOUR, TOKENS, STAFF, here, read, logged, secretsScan } from "./social-scheduler-test-kit.mjs";

const staff = (u) => ["alice", "rafa", "developer"].includes(u && u.role);
t("staff get apex", socialBusinessOf({ email: "a", role: "developer" }, staff), "apex");
t("a client gets nothing", socialBusinessOf({ email: "a", role: "client" }, staff), null);
t("no user gets nothing", socialBusinessOf(null, staff), null);
t("no staff check gets nothing", socialBusinessOf({ role: "developer" }), null);

const env = makeEnv();
await enable(env, "apex-instagram-en");
const m = await upload(env, jpegBytes(4000));
const made = await scheduled(env, { media: [m.id], caption: "Business A secret caption" });
const itemId = made.item.id;
const B = { businessOf: () => "bizB" };
const asB = (action, o) => call(env, action, Object.assign({ deps: B }, o || {}));

// everything B tries on A's data answers 404 or an empty list
t("B list is empty", [(await asB("list")).status, (await asB("list")).json.items.length], [200, 0]);
t("B update", (await asB("update", { body: { item_id: itemId, caption: "hijack" } })).status, 404);
t("B schedule", (await asB("schedule", { body: { item_id: itemId } })).status, 404);
t("B cancel", (await asB("cancel", { body: { item_id: itemId } })).status, 404);
t("B duplicate", (await asB("duplicate", { body: { item_id: itemId } })).status, 404);
t("B mark-posted", (await asB("mark-posted", { body: { item_id: itemId, post_url: "https://www.facebook.com/x" } })).status, 404);
t("B retry-now", (await asB("retry-now", { body: { item_id: itemId } })).status, 404);
t("B media-remove", (await asB("media-remove", { body: { media_id: m.id } })).status, 404);
t("B media-part", (await asB("media-part", { query: { id: m.id, n: "1" }, raw: jpegBytes(100) })).status, 404);
t("B media-finish", (await asB("media-finish", { body: { media_id: m.id, parts: [] } })).status, 404);
t("B media-file preview", (await asB("media-file", { extra: { id: m.id } })).status, 404);
t("B account switch for A's connection", (await asB("account", { body: { connection_id: "apex-instagram-en", posting_enabled: false } })).status, 404);
t("B cannot create an item on A's account", (await asB("create", { body: { title: "x", items: [{ connection_id: "apex-instagram-en", format: "ig_image", caption: "x", media_ids: [], alt_texts: [] }] } })).status, 400);
t("B cannot attach A's media to its own post", (await asB("create", { body: { title: "x", items: [{ connection_id: "apex-instagram-en", format: "ig_image", caption: "x", media_ids: [m.id], alt_texts: [""] }] } })).status, 400);
const afterB = one(env, "SELECT caption, status FROM sched_item WHERE id = ?", itemId);
t("A's post is untouched", [afterB.caption, afterB.status], ["Business A secret caption", "scheduled"]);
t("A's file is still there", env.files.has(one(env, "SELECT r2_key FROM social_media WHERE id = ?", m.id).r2_key), true);
t("B's list never shows A's text", JSON.stringify((await asB("list")).json).includes("secret caption"), false);

// a signed link is tied to the business that owns the file
import { signMediaLink } from "../worker/social-media.mjs";
const exp = Math.floor(T0 / 1000) + 1800;
const badLink = await call(env, "public-media", { user: null, query: { e: String(exp), s: await signMediaLink(TOKENS.link, "bizB", m.id, exp) }, extra: { id: m.id }, deps: { now: () => T0 } });
t("a link signed for business B never opens A's file", badLink.status, 404);

// business id in the body or the address is ignored
const c1 = await call(env, "create", { body: { business_id: "bizB", title: "t", items: [{ business_id: "bizB", connection_id: "apex-facebook-en", format: "fb_post", caption: "mine", media_ids: [], alt_texts: [] }] } });
t("a business id in the body is ignored", [c1.status, one(env, "SELECT business_id FROM sched_item WHERE caption = 'mine'").business_id], [200, "apex"]);
const l1 = await call(env, "list", { query: { month: "2026-12", business_id: "bizB", business: "bizB" } });
t("a business id in the address is ignored", [l1.status, l1.json.items.length > 0], [200, true]);
const src = read("worker/social-posts-routes.mjs");
t("no route reads a business id from the body or the address", /(body|query|q|params|searchParams)[.\[(]\s*["']?business/.test(src), false);
t("the routes take the business from socialBusinessOf", /socialBusinessOf/.test(src), true);

// every statement that touches business data names business_id
const bare = [];
for (const f of ["worker/social-posts-routes.mjs", "worker/social-media.mjs", "worker/social-publish.mjs"]) {
    const text = read(f);
    for (const mm of text.matchAll(/prepare\(\s*("(?:[^"\\]|\\.)*"|`[^`]*`)/g)) {
        const sql = mm[1];
        // The one public lookup: a signed media link has no signed in user, so the file row is found by id
        // and the business comes FROM that row; the signature is bound to that business (see test-social-media.mjs).
        if (sql === '"SELECT * FROM social_media WHERE id = ?"') { continue; }
        // The two "is this column there yet" probes (worker/social-posts-routes.mjs): they select one column with LIMIT 1 and
        // read no business data, so there is no business to name. Exactly these two strings, nothing looser.
        if (sql === '"SELECT filename FROM social_media LIMIT 1"' || sql === '"SELECT cover_ms FROM sched_item LIMIT 1"') { continue; }
        if (/(FROM|UPDATE|INTO|JOIN)\s+(sched_item|sched_group|sched_log|social_media|sched_account)/i.test(sql) && !/business_id/.test(sql)) { bare.push(f + ": " + sql.slice(0, 90)); }
    }
}
t("every statement in the routes names business_id", bare, []);
const all = read("worker/social-posts-routes.mjs") + read("worker/social-publish-tick.mjs") + read("worker/social-media.mjs");
t("sched_log has no update or delete anywhere", /(UPDATE\s+sched_log|DELETE\s+FROM\s+sched_log)/i.test(all), false);

// sign in and role rules, for every route
const ACTIONS = [["list", "GET"], ["create", "POST"], ["update", "POST"], ["schedule", "POST"], ["cancel", "POST"], ["duplicate", "POST"], ["mark-posted", "POST"], ["retry-now", "POST"], ["account", "POST"], ["media-start", "POST"], ["media-part", "POST"], ["media-finish", "POST"], ["media-remove", "POST"], ["media-file", "GET"]];
for (const [a, method] of ACTIONS) {
    const none = await call(env, a, { user: null, method, body: {}, extra: { id: m.id } });
    t(a + ": no sign in is 401", none.status, 401);
    const client = await call(env, a, { user: "owner@x.test", method, body: {}, extra: { id: m.id } });
    t(a + ": a client login is 403", client.status, 403);
    const seller = await call(env, a, { user: "seller@x.test", method, body: {}, extra: { id: m.id } });
    t(a + ": a non staff login is 403", seller.status, 403);
}
t("the wrong method is not accepted for create", (await call(env, "create", { method: "GET" })).status === 200, false);

// rate limit on upload, create and schedule
const lim = { SOCIAL_LIMITER: { limit: async () => ({ success: false }) } };
const env2 = Object.assign(makeEnv(), lim);
for (const a of ["media-start", "media-part", "media-finish", "create", "schedule"]) { t(a + " is rate limited", (await call(env2, a, { body: { items: [] }, query: { id: "x", n: "1" } })).status, 429); }
t("list is not rate limited", (await call(env2, "list")).status, 200);

// the tables must exist, else a plain "not available yet"
const bare2 = makeEnv({}, { noScheduler: true });
t("before the migration the answer is 'not available yet'", [(await call(bare2, "list")).status, (await call(bare2, "list")).json.error_en], [503, "Not available yet."]);

// hooks in worker/index.js stay small
const idx = read("worker/index.js");
t("index.js imports the new modules", /from "\.\/social-posts-routes\.mjs"/.test(idx) && /from "\.\/social-publish-tick\.mjs"/.test(idx), true);
t("index.js has the tick call behind its own catch", /socialPublishTick\(env, tickAt\.getTime\(\), socialPublishDeps\(\)\)\.catch/.test(idx), true);
t("index.js has the public media route", /\/api\/social\/media\//.test(idx), true);
// The publish switch was "0" when this wall was built; Nicole turned posting on on 2026-12-30 (wrangler.toml now says "1", see
// bugs/apex-test-social-wall-fails-on-clean-main-and-slow-tests-time-out-when-the-mac-is-busy-2026-12-30.md). The test states the real setting.
t("wrangler.toml has the publish switch on (since 2026-12-30) and the limiter", [/SOCIAL_PUBLISH_ENABLED\s*=\s*"1"/.test(read("wrangler.toml")), /name\s*=\s*"SOCIAL_LIMITER"/.test(read("wrangler.toml"))], [true, true]);
t("no secret value is written in wrangler.toml for the scheduler", /SOCIAL_META_PUBLISH_TOKEN\s*=/.test(read("wrangler.toml")), false);
t("no token or link secret reached any log line", secretsScan(logged), []);
finish();
