// Social inbox ids are unique PER BUSINESS (2027-01-01). Fake Meta, in memory SQLite, no network, no real token.
// Part A (permanent): the migration, two businesses holding the same comment id and message id, admin results identical.
//   node scripts/test-social-inbox-per-business-ids.mjs
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { t, finish, rows, read } from "./social-scheduler-test-kit.mjs";
import { makeClientEnv, clientPlatform, connectClient, portal, staff, CLIENT, T0, APP_SECRET, CLIENT_TOKEN } from "./social-client-test-kit.mjs";
import { APEX_OWN_ACCOUNT_IDS } from "../worker/social-connect.mjs";
import { inboxWebhookPost, inboxIngest, processEvent } from "../worker/social-inbox.mjs";

const [P1, P2, I1, I2] = APEX_OWN_ACCOUNT_IDS;
const MIG = "migrations/2027-01-01_social_inbox_ids_per_business.sql";
const ENV = {};
const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: () => null } });

function withApexIds(env) {
    env.raw.exec("UPDATE social_connection SET account_id = '" + P1 + "', page_id = NULL WHERE id = 'apex-facebook-pt'");
    env.raw.exec("UPDATE social_connection SET account_id = '" + P2 + "', page_id = NULL WHERE id = 'apex-facebook-en'");
    env.raw.exec("UPDATE social_connection SET account_id = '" + I1 + "', page_id = '" + P1 + "' WHERE id = 'apex-instagram-pt'");
    env.raw.exec("UPDATE social_connection SET account_id = '" + I2 + "', page_id = '" + P2 + "' WHERE id = 'apex-instagram-en'");
    return env;
}
// Every Page token asked "who are you" answers Apex's Page; every reply to a comment is recorded and answered.
function fake(env) {
    const p = clientPlatform(env); const inner = p.deps.fetch; p.posts = [];
    p.deps.fetch = async (url, init) => {
        const u = new URL(url); const path = u.pathname.replace(/^\/v\d+\.\d+/, "");
        if (u.hostname === "graph.facebook.com") {
            const auth = init && init.headers && init.headers.Authorization;
            if (path === "/me" && auth === "Bearer " + CLIENT_TOKEN) { return reply({ id: P1 }); }
            if (path === "/me/accounts" && auth !== "Bearer " + CLIENT_TOKEN) { return reply({ data: [P1, P2].map((id) => ({ id, name: "Apex", access_token: "APEX-PAGE-TOKEN-FAKE", tasks: ["MANAGE"] })) }); }
            if (path === "/" + I1 && (!init || !init.method || init.method === "GET") && /mentioned_media/.test(u.searchParams.get("fields") || "")) { return reply({ id: I1, mentioned_media: { caption: "Look at @apex", media_type: "IMAGE", permalink: "https://www.instagram.com/p/fan1/", timestamp: "2026-12-30T10:00:00+0000", username: "fan1", id: "y" } }); }
            if (/^\/[\d_]+$/.test(path) && ["POST", "DELETE"].includes(init && init.method)) { p.posts.push({ path, method: init.method, auth }); return reply({ success: true }); }
            if ((init && init.method) === "POST" && /\/(comments|replies)$/.test(path)) { p.posts.push({ path, auth }); return reply({ id: "reply_" + p.posts.length }); }
        }
        return await inner(url, init);
    };
    return p;
}
const sign = (body) => "sha256=" + createHmac("sha256", APP_SECRET).update(body).digest("hex");
const bodyOf = (object, entryId, messaging, changes) => JSON.stringify({ object, entry: [Object.assign({ id: entryId, time: 1 }, messaging ? { messaging } : {}, changes ? { changes } : {})] });
const adminDoor = async (env, p, body) => { const w = []; const r = await inboxWebhookPost(new Request("https://x/api/social/meta/webhook", { method: "POST", headers: { "X-Hub-Signature-256": sign(body) }, body }), env, { waitUntil: (x) => w.push(x) }, p.deps); await Promise.all(w); return r.status; };
const dm = (from, to, mid, text) => ({ sender: { id: from }, recipient: { id: to }, timestamp: T0, message: { mid, text } });
const fbComment = (cid, text) => ({ field: "feed", value: { item: "comment", verb: "add", comment_id: cid, post_id: P1 + "_888", from: { id: "5002", name: "Somebody" }, message: text, created_time: 1 } });
const igComment = (cid, text) => ({ field: "comments", value: { id: cid, media: { id: "17900000000000088" }, from: { id: "5003", username: "fan" }, text } });
// Store an event row for one business directly and process it: the same event reaching two businesses.
async function feed(env, p, business, connId, mid, object, entryId, item) {
    env.raw.prepare("INSERT INTO social_inbox_event (id, business_id, connection_id, mid, object, raw, status, received_at) VALUES (?, ?, ?, ?, ?, ?, 'received', ?) ON CONFLICT DO UPDATE SET duplicates = duplicates + 1")
        .run(crypto.randomUUID(), business, connId, mid, object, JSON.stringify({ object, entry_id: entryId, item }), new Date(T0).toISOString());
    const ev = rows(env, "SELECT * FROM social_inbox_event WHERE mid = ? AND business_id = ?", mid, business)[0];
    return await processEvent(env, p.deps, ev, T0);
}

// ============ 1. The migration: old rows survive, uniqueness moves =========================================================
{
    const sql = read(MIG);
    const body = sql.replace(/--.*$/gm, "");
    const raw = new DatabaseSync(":memory:");
    raw.exec(read("migrations/social_inbox.sql")); raw.exec(read("migrations/social_inbox_comments_mentions.sql"));
    const ins = (s, ...b) => raw.prepare(s).run(...b);
    ins("INSERT INTO social_inbox_event (id, business_id, connection_id, mid, object, raw, status, attempts, duplicates, received_at, processed_at) VALUES ('e1','apex','c1','m_1','page','{\"a\":1}','processed',1,2,'2026-12-30T10:00:00.000Z','2026-12-30T10:00:01.000Z')");
    ins("INSERT INTO social_inbox_event (id, business_id, connection_id, mid, object, raw, status) VALUES ('e2',NULL,NULL,'m_ign','page',NULL,'ignored')");
    ins("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, attachments, sent_by, status, attempts, created_at) VALUES ('g1','apex','cv1','m_1','inbound','hello','[]','x@x.test','received',3,'2026-12-30T10:00:00.000Z')");
    ins("INSERT INTO social_inbox_comment (id, business_id, connection_id, network, language, comment_id, media_id, author_key, author_name, text, created_at, status, our_reply_id, post_title) VALUES ('k1','apex','c1','instagram','en','777','888','5003','Fan','nice','2026-12-30T10:00:00.000Z','replied','r1','A post')");
    const dump = () => ["social_inbox_event", "social_inbox_message", "social_inbox_comment"].map((tb) => JSON.stringify(raw.prepare("SELECT * FROM " + tb + " ORDER BY id").all()));
    const cols = () => ["social_inbox_event", "social_inbox_message", "social_inbox_comment"].map((tb) => JSON.stringify(raw.prepare("PRAGMA table_info(" + tb + ")").all().map((c) => [c.name, c.type, c.notnull, c.dflt_value, c.pk])));
    const before = dump(), colsBefore = cols();
    t("before: a second business cannot store the same comment id (the old cross business UNIQUE)", (() => { try { ins("INSERT INTO social_inbox_comment (id, business_id, connection_id, network, comment_id, created_at) VALUES ('k2','cl','c2','instagram','777','x')"); return "stored"; } catch (e) { return "refused"; } })(), "refused");
    t("the migration drops and renames only the three tables (no other table is dropped)", [(body.match(/DROP TABLE(?! IF EXISTS)\s+(\w+)/g) || []), /DELETE|UPDATE |REPLACE/i.test(body.replace(/ON CONFLICT[^;]*/g, ""))], [["DROP TABLE social_inbox_event", "DROP TABLE social_inbox_message", "DROP TABLE social_inbox_comment"], false]);
    raw.exec(sql);
    t("every row survives, identical, in all three tables", dump(), before);
    t("every column, type, default and primary key is the same", cols(), colsBefore);
    const uniq = (tb) => raw.prepare("PRAGMA index_list(" + tb + ")").all().filter((i) => i.unique && i.name.indexOf("ux_") === 0).map((i) => i.name).sort();
    t("the unique index list shows exactly the new per business index on each table", [uniq("social_inbox_event"), uniq("social_inbox_message"), uniq("social_inbox_comment")],
        [["ux_social_inbox_event_biz_mid"], ["ux_social_inbox_message_biz_mid"], ["ux_social_inbox_comment_biz_comment"]]);
    t("every other index was recreated", ["social_inbox_event", "social_inbox_message", "social_inbox_comment"].map((tb) => raw.prepare("PRAGMA index_list(" + tb + ")").all().filter((i) => !i.unique).map((i) => i.name).sort()),
        [["idx_social_inbox_event_received", "idx_social_inbox_event_status"], ["idx_social_inbox_msg_conv", "idx_social_inbox_msg_retry"], ["idx_social_inbox_comment_author", "idx_social_inbox_comment_list", "idx_social_inbox_comment_media"]]);
    const tryIns = (s) => { try { raw.prepare(s).run(); return "stored"; } catch (e) { return "refused"; } };
    t("after: another business can store the same comment id and message id, the same business cannot", [
        tryIns("INSERT INTO social_inbox_comment (id, business_id, connection_id, network, comment_id, created_at) VALUES ('k2','cl','c2','instagram','777','x')"),
        tryIns("INSERT INTO social_inbox_comment (id, business_id, connection_id, network, comment_id, created_at) VALUES ('k3','apex','c1','instagram','777','x')"),
        tryIns("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, created_at) VALUES ('g2','cl','cv2','m_1','inbound','x')"),
        tryIns("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, created_at) VALUES ('g3','apex','cv1','m_1','inbound','x')"),
        tryIns("INSERT INTO social_inbox_event (id, business_id, mid) VALUES ('e3','cl','m_1')"),
        tryIns("INSERT INTO social_inbox_event (id, business_id, mid) VALUES ('e4','apex','m_1')"),
        tryIns("INSERT INTO social_inbox_event (id, business_id, mid) VALUES ('e5',NULL,'m_ign')")], ["stored", "refused", "stored", "refused", "stored", "refused", "refused"]);
    raw.exec("DELETE FROM social_inbox_comment WHERE id <> 'k1'; DELETE FROM social_inbox_message WHERE id <> 'g1'; DELETE FROM social_inbox_event WHERE id NOT IN ('e1','e2')");
    raw.exec(sql);
    t("running it a second time changes nothing (same rows, same indexes)", [dump(), uniq("social_inbox_comment")], [before, ["ux_social_inbox_comment_biz_comment"]]);
}

// ============ 2. Two businesses hold one Page: each stores and reads its own copy ============================================
{
    const env = withApexIds(makeClientEnv(ENV)); const p = fake(env);
    connectClient(env, CLIENT, { page: P1, ig: I1 });
    const CID = "17999900000000777", FBC = P1 + "_1777";
    // a Facebook comment and an Instagram comment, the same ids for apex and for the test client
    for (const [biz, fb, ig] of [["apex", "apex-facebook-pt", "apex-instagram-pt"], [CLIENT, CLIENT + "-facebook", CLIENT + "-instagram"]]) {
        await feed(env, p, biz, fb, "c:" + FBC, "page", P1, fbComment(FBC, "text for " + biz));
        await feed(env, p, biz, ig, "c:" + CID, "instagram", I1, igComment(CID, "ig text for " + biz));
    }
    t("the same comment ids are stored once for apex and once for the client", rows(env, "SELECT business_id b, comment_id c, text FROM social_inbox_comment ORDER BY comment_id, business_id"),
        [{ b: "apex", c: FBC, text: "text for apex" }, { b: CLIENT, c: FBC, text: "text for " + CLIENT }, { b: "apex", c: CID, text: "ig text for apex" }, { b: CLIENT, c: CID, text: "ig text for " + CLIENT }]);
    t("the same event ids are stored once per business", rows(env, "SELECT business_id b, COUNT(*) n FROM social_inbox_event GROUP BY business_id ORDER BY business_id"), [{ b: "apex", n: 2 }, { b: CLIENT, n: 2 }]);
    // a repeat delivery adds nothing
    await feed(env, p, "apex", "apex-instagram-pt", "c:" + CID, "instagram", I1, igComment(CID, "ig text for apex")).catch(() => {});
    await feed(env, p, CLIENT, CLIENT + "-instagram", "c:" + CID, "instagram", I1, igComment(CID, "ig text for " + CLIENT)).catch(() => {});
    t("a repeat delivery adds no comment and counts one duplicate per business", [rows(env, "SELECT COUNT(*) n FROM social_inbox_comment")[0].n, rows(env, "SELECT business_id b, duplicates d FROM social_inbox_event WHERE mid = ? ORDER BY business_id", "c:" + CID)], [4, [{ b: "apex", d: 1 }, { b: CLIENT, d: 1 }]]);
    // each reads only its own
    const aList = await staff(env, p, "rafa@x.test", "comments", "comments-list");
    const cList = await portal(env, p, "client:test", "GET", "/api/portal/social/inbox/comments");
    t("apex lists only its own two comments, the client only its own two", [aList.json.comments.map((c) => c.text).sort(), cList.json.comments.map((c) => c.text).sort()],
        [["ig text for apex", "text for apex"], ["ig text for " + CLIENT, "text for " + CLIENT]]);
    // each replies only to its own row, with the real comment id
    const aRow = rows(env, "SELECT id FROM social_inbox_comment WHERE business_id = 'apex' AND comment_id = ?", CID)[0].id;
    const cRow = rows(env, "SELECT id FROM social_inbox_comment WHERE business_id = ? AND comment_id = ?", CLIENT, CID)[0].id;
    const crossed = await portal(env, p, "client:test", "POST", "/api/portal/social/inbox/comments/reply", { body: { id: aRow, text: "hijack" } });
    t("the client cannot reply to apex's row (404), nothing is sent", [crossed.status, p.posts.length], [404, 0]);
    const r = await portal(env, p, "client:test", "POST", "/api/portal/social/inbox/comments/reply", { body: { id: cRow, text: "thanks" } });
    t("the client's reply goes to Meta under the REAL comment id and marks only the client's row", [r.status, p.posts.map((x) => x.path), rows(env, "SELECT business_id b, status s FROM social_inbox_comment WHERE comment_id = ? ORDER BY business_id", CID)],
        [200, ["/" + CID + "/replies"], [{ b: "apex", s: "new" }, { b: CLIENT, s: "replied" }]]);
    const h = await staff(env, p, "rafa@x.test", "comments", "comment-hide", { body: { id: aRow, hidden: true } });
    t("apex hides its own row: the client's row does not change", [h.status, rows(env, "SELECT business_id b, status s FROM social_inbox_comment WHERE comment_id = ? ORDER BY business_id", CID)], [200, [{ b: "apex", s: "hidden" }, { b: CLIENT, s: "replied" }]]);
    const d = await portal(env, p, "client:test", "POST", "/api/portal/social/inbox/comments/delete", { body: { id: cRow, confirm_delete: true } });
    t("the client deletes its row: apex's row and event stay", [d.status, rows(env, "SELECT business_id b, status s FROM social_inbox_comment WHERE comment_id = ? ORDER BY business_id", CID), rows(env, "SELECT business_id b FROM social_inbox_event WHERE mid = ? ORDER BY business_id", "c:" + CID)],
        [200, [{ b: "apex", s: "hidden" }, { b: CLIENT, s: "deleted" }], [{ b: "apex" }]]);
}
{
    // direct messages: the same message id for two businesses
    const env = withApexIds(makeClientEnv(ENV)); const p = fake(env);
    connectClient(env, CLIENT, { page: P1, ig: I1 });
    const item = { sender: { id: "5001" }, recipient: { id: P1 }, timestamp: T0, message: { mid: "m_SAME_1", text: "hello" } };
    await feed(env, p, "apex", "apex-facebook-pt", "m_SAME_1", "page", P1, item);
    await feed(env, p, CLIENT, CLIENT + "-facebook", "m_SAME_1", "page", P1, item);
    t("the same message id is stored once per business, each in its own conversation", [rows(env, "SELECT business_id b, mid, text FROM social_inbox_message ORDER BY business_id"), rows(env, "SELECT business_id b, unread_count u FROM social_inbox_conversation ORDER BY business_id")],
        [[{ b: "apex", mid: "m_SAME_1", text: "hello" }, { b: CLIENT, mid: "m_SAME_1", text: "hello" }], [{ b: "apex", u: 1 }, { b: CLIENT, u: 1 }]]);
    await feed(env, p, "apex", "apex-facebook-pt", "m_SAME_1", "page", P1, item); await feed(env, p, CLIENT, CLIENT + "-facebook", "m_SAME_1", "page", P1, item);
    t("a repeat delivery adds no message", rows(env, "SELECT COUNT(*) n FROM social_inbox_message")[0].n, 2);
    const cv = rows(env, "SELECT id FROM social_inbox_conversation WHERE business_id = ?", CLIENT)[0].id;
    const rp = await portal(env, p, "client:test", "POST", "/api/portal/social/inbox/reply", { body: { conversation_id: cv, text: "hi", reply_to_mid: "m_SAME_1" } });
    t("the client replies quoting the shared id: it finds its own message", [rp.status, p.sent[p.sent.length - 1].message.reply_to.mid], [200, "m_SAME_1"]);
    const av = rows(env, "SELECT id FROM social_inbox_conversation WHERE business_id = 'apex'")[0].id;
    const a = await staff(env, p, "rafa@x.test", "inbox", "open", { body: { conversation_id: av } });
    t("apex opens its thread and sees only its own messages", [a.status, rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE business_id = 'apex'")[0].n, (a.json.messages || []).filter((m) => m.direction === "inbound").length], [200, 1, 1]);
}

// ============ 3. Admin results are identical on the old and the new shape ====================================================
{
    const OLD = ["event", "message", "comment"].map((n) => (n === "comment" ? read("migrations/social_inbox_comments_mentions.sql") : read("migrations/social_inbox.sql")).match(new RegExp("CREATE TABLE IF NOT EXISTS social_inbox_" + n + " \\([\\s\\S]*?\\n\\);"))[0]);
    const run = async (shape) => {
        const env = withApexIds(makeClientEnv(ENV)); const p = fake(env);
        if (shape === "old") { for (const n of ["event", "message", "comment"]) { env.raw.exec("DROP TABLE social_inbox_" + n); } for (const s of OLD) { env.raw.exec(s); } env.raw.exec("CREATE INDEX idx_social_inbox_msg_conv ON social_inbox_message (conversation_id, created_at); CREATE INDEX idx_social_inbox_comment_list ON social_inbox_comment (business_id, status, created_at); CREATE INDEX idx_social_inbox_comment_author ON social_inbox_comment (business_id, author_key)"); }
        const bodies = [bodyOf("page", P1, [dm("5001", P1, "m_A1", "one")]), bodyOf("page", P1, [dm("5001", P1, "m_A1", "one")]), bodyOf("page", P1, [dm("5001", P1, "m_A2", "two")]),
            bodyOf("page", P1, null, [fbComment(P1 + "_55", "a comment")]), bodyOf("page", P1, null, [fbComment(P1 + "_55", "a comment")]), bodyOf("instagram", I1, null, [igComment("17999900000000555", "ig comment")]),
            bodyOf("page", "999000111", [dm("5001", "999000111", "m_UNKNOWN", "nobody")]), bodyOf("page", "999000111", [dm("5001", "999000111", "m_UNKNOWN", "nobody")])];
        const codes = []; for (const b of bodies) { codes.push(await adminDoor(env, p, b)); }
        const cm = rows(env, "SELECT id FROM social_inbox_comment ORDER BY comment_id")[0];
        const rep = await staff(env, p, "rafa@x.test", "comments", "comment-reply", { body: { id: cm.id, text: "ok" } });
        const list = await staff(env, p, "rafa@x.test", "comments", "comments-list"), inbox = await staff(env, p, "rafa@x.test", "inbox", "list");
        const strip = (o) => JSON.parse(JSON.stringify(o, (k, v) => (["id", "created_at", "stored_at", "received_at", "processed_at", "handled_at", "last_message_at", "window_expires_at", "at", "age"].includes(k) ? undefined : v)));
        return strip({ codes, rep: rep.status, list: list.json, inbox: inbox.json, posts: p.posts.map((x) => x.path),
            ev: rows(env, "SELECT business_id, mid, object, status, attempts, duplicates FROM social_inbox_event ORDER BY mid"),
            msg: rows(env, "SELECT business_id, mid, direction, text, status FROM social_inbox_message ORDER BY mid"),
            com: rows(env, "SELECT business_id, comment_id, text, status, our_reply_id FROM social_inbox_comment ORDER BY comment_id"),
            conv: rows(env, "SELECT business_id, customer_key, unread_count, last_preview FROM social_inbox_conversation ORDER BY customer_key") });
    };
    const a = await run("old"), b = await run("new");
    t("the same admin-only traffic gives identical webhook answers, tables, lists and replies on the old and the new shape", JSON.stringify(b), JSON.stringify(a));
    t("(sanity) that traffic stored something: comments, messages, and one ignored unknown event", [b.com.length, b.msg.length, b.ev.filter((e) => e.status === "ignored").length, b.ev.find((e) => e.mid === "m_UNKNOWN").duplicates], [2, 2, 1, 1]);
}

// ============ Part B (guard window only): the client door copies a comment and a mention of Apex's own account ===============
const clientDoor = async (env, p, body) => { const w = []; const r = await inboxIngest(env, { waitUntil: (x) => w.push(x) }, p.deps, new TextEncoder().encode(body), { clientOnly: true }); await Promise.all(w); return r.status; };
const adminRows = (env) => JSON.stringify([rows(env, "SELECT business_id, mid, status FROM social_inbox_event WHERE business_id = 'apex' ORDER BY mid"), rows(env, "SELECT comment_id, text, status FROM social_inbox_comment WHERE business_id = 'apex' ORDER BY comment_id"), rows(env, "SELECT kind, media_id, comment_id, status FROM social_inbox_mention WHERE business_id = 'apex'")]);
for (const order of ["admin first", "client first"]) {
    const env = withApexIds(makeClientEnv(ENV)); const p = fake(env);
    connectClient(env, CLIENT, { page: P1, ig: I1 });
    const FBC = P1 + "_2777", IGC = "17999900000000888";
    const bodies = [bodyOf("page", P1, null, [fbComment(FBC, "fb hello")]), bodyOf("instagram", I1, null, [igComment(IGC, "ig hello")]), bodyOf("instagram", I1, null, [{ field: "mentions", value: { media_id: "17900000000000099" } }]),
        bodyOf("page", P1, null, [{ field: "feed", value: { item: "reaction", verb: "add", post_id: P1 + "_888", from: { id: "5004", name: "Fan" }, reaction_type: "like" } }])];
    const doors = order === "admin first" ? [adminDoor, clientDoor] : [clientDoor, adminDoor];
    for (const b of bodies) { await doors[0](env, p, b); await doors[1](env, p, b); }
    t("(" + order + ") the comment is stored for apex and for the client, each under the real comment id (no suffix)", rows(env, "SELECT business_id b, comment_id c FROM social_inbox_comment WHERE comment_id NOT LIKE 'r:%' ORDER BY comment_id, business_id"),
        [{ b: "apex", c: FBC }, { b: CLIENT, c: FBC }, { b: "apex", c: IGC }, { b: CLIENT, c: IGC }]);
    t("(" + order + ") the mention is stored for apex and for the client", rows(env, "SELECT business_id b, kind, media_id m FROM social_inbox_mention ORDER BY business_id"), [{ b: "apex", kind: "caption", m: "17900000000000099" }, { b: CLIENT, kind: "caption", m: "17900000000000099" }]);
    t("(" + order + ") a Page reaction is still not copied to the client", rows(env, "SELECT business_id b FROM social_inbox_comment WHERE comment_id LIKE 'r:%'"), [{ b: "apex" }]);
    t("(" + order + ") a repeat of every delivery, both doors, adds nothing", await (async () => { for (const b of bodies) { await adminDoor(env, p, b); await clientDoor(env, p, b); } return [rows(env, "SELECT COUNT(*) n FROM social_inbox_comment")[0].n, rows(env, "SELECT COUNT(*) n FROM social_inbox_mention")[0].n]; })(), [5, 2]);
    const cList = await portal(env, p, "client:test", "GET", "/api/portal/social/inbox/comments");
    t("(" + order + ") the client's comment list shows its two comments, not the reaction", [cList.status, cList.json.comments.map((c) => c.text).sort()], [200, ["fb hello", "ig hello"]]);
    const cm = rows(env, "SELECT id FROM social_inbox_comment WHERE business_id = ? AND comment_id = ?", CLIENT, IGC)[0].id;
    const rp = await portal(env, p, "client:test", "POST", "/api/portal/social/inbox/comments/reply", { body: { id: cm, text: "thanks" } });
    t("(" + order + ") the client's reply uses the REAL comment id, and apex's row is untouched", [rp.status, p.posts.map((x) => x.path), rows(env, "SELECT status s FROM social_inbox_comment WHERE business_id = 'apex' AND comment_id = ?", IGC)], [200, ["/" + IGC + "/replies"], [{ s: "new" }]]);
    const ctl = withApexIds(makeClientEnv(ENV)), pc = fake(ctl); for (const b of bodies) { await adminDoor(ctl, pc, b); }
    t("(" + order + ") the client's copy rings nobody extra: the pushes are exactly those of the admin-only control", p.pushes.length === pc.pushes.length, true);
    // admin storage and reads: the same whichever door came first
    t("(" + order + ") admin storage is what the admin door alone stores", adminRows(env), await (async () => {
        const e2 = withApexIds(makeClientEnv(ENV)); const p2 = fake(e2);
        for (const b of bodies) { await adminDoor(e2, p2, b); }
        return adminRows(e2);
    })());
}
{
    // a client account that is NOT one of Apex's four: unchanged (plain ids, stored once, for that client)
    const env = withApexIds(makeClientEnv(ENV)); const p = fake(env); connectClient(env, CLIENT, {});
    await clientDoor(env, p, bodyOf("instagram", "17841400000000033", null, [igComment("17999900000000999", "client only")]));
    t("a client's own account still stores its comment once, under the real id", rows(env, "SELECT business_id b, comment_id c FROM social_inbox_comment"), [{ b: CLIENT, c: "17999900000000999" }]);
}

finish();
