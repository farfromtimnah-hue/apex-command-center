// The wall between Apex's own social data and a client business's: every client route by every caller, every id of
// Apex asked for by a client login, the tokens, the ticks, the alerts, the caps, the files, and a static read of the SQL.
//   node scripts/test-social-client-wall.mjs
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createHmac } from "node:crypto";
import { t, finish, call, upload, scheduled, enable, jpegBytes, localOf, HOUR, MIN, logged, here } from "./social-scheduler-test-kit.mjs";
import { makeClientEnv, connectClient, clientPlatform, portal, staff, portalDeps, SESSIONS, NOT_ALLOWED, STAFF_USERS, CLIENT, CLIENT_B, CLIENT_PAGE, CLIENT_IG, CLIENT_TOKEN, B_PAGE, B_IG, B_TOKEN, APP_SECRET, one, rows, T0, TOKENS, FB_PAGE, read } from "./social-client-test-kit.mjs";
import { SOCIAL_CLIENT_BUSINESSES, socialBusinessOfRequest, socialGate, isSocialClientBusiness, CLIENT_INBOX_WRITE_CAP, CLIENT_STATS_WRITE_CAP } from "../worker/social-business.mjs";
import { PORTAL_SOCIAL_ROUTES, portalSocialKnown } from "../worker/social-portal.mjs";
import { handlePortalSocialInbox, CLIENT_INBOX_ACTIONS } from "../worker/social-inbox-routes.mjs";
import { handlePortalSocialComments, CLIENT_COMMENT_ACTIONS } from "../worker/social-inbox-comment-routes.mjs";
import { handlePortalSocialPosts, CLIENT_POST_ACTIONS } from "../worker/social-posts-routes.mjs";
import { resolveToken } from "../worker/social-meta.mjs";
import { signMediaLink } from "../worker/social-media.mjs";
import { socialPublishTick } from "../worker/social-publish-tick.mjs";
import { socialTick } from "../worker/social-stats.mjs";
import { inboxWebhookPost, inboxTick, sendSenderAction, SOCIAL_INBOX_WRITE_CAP } from "../worker/social-inbox.mjs";

const iso = (ms) => new Date(ms).toISOString();
const isStaff = (u) => !!u && ["alice", "rafa", "developer"].includes(u.role);
const seen = [];                                   // every body a client login was ever answered with, scanned at the end
const asClient = async (env, p, method, path, o) => { const r = await portal(env, p, "client:test", method, path, o); seen.push(r.text); return r; };

// ============ the resolver ==========================================================================================
{
    const d = { bsIsStaff: isStaff };
    t("the list never holds apex and is exactly the one test client", [SOCIAL_CLIENT_BUSINESSES.includes("apex"), SOCIAL_CLIENT_BUSINESSES], [false, ["test-client-temp-001"]]);
    t("staff get apex", ["alice", "rafa", "developer"].map((role) => socialBusinessOfRequest({ email: "a@x.test", role }, d)), ["apex", "apex", "apex"]);
    t("the owner login of the listed client gets its own business", socialBusinessOfRequest(SESSIONS["client:test"], d), CLIENT);
    t("everyone else gets nothing", NOT_ALLOWED.map((k) => socialBusinessOfRequest(SESSIONS[k], d)).concat([socialBusinessOfRequest(null, d), socialBusinessOfRequest(SESSIONS["client:test"], {}), socialBusinessOfRequest({ role: "client", client_id: 7 }, d), socialBusinessOfRequest({ role: "lead", client_id: CLIENT }, d)]), NOT_ALLOWED.map(() => null).concat([null, null, null, null]));
    t("apex, an empty id and a reserved id are never a client business, even if someone lists them", ["apex", "APEX", "", "null", "a b", "x".repeat(60)].map((id) => isSocialClientBusiness(id, ["apex", "APEX", "", "null", "a b", "x".repeat(60)])), [false, false, false, false, false, false]);
    t("a staff login on the client side is refused, a client on the staff side is refused", [socialGate({ email: "n@x.test", role: "developer" }, d, "client").status, socialGate(SESSIONS["client:test"], d, "staff").status, socialGate(null, d, "client").status, socialGate(SESSIONS["client:test"], d, "client")], [403, 403, 401, { status: 200, business: CLIENT }]);
    const idx = read("worker/index.js");
    t("index.js never passes a client list of its own (the one list is in social-business.mjs)", /clientBusinesses/.test(idx), false);
    t("no social module reads a business from the body, the query or a header", readdirSync(here("worker/")).filter((f) => /^social-.*\.mjs$/.test(f)).filter((f) => /(body|query|q|params|searchParams|headers)\s*(\.get\(\s*["']|[.\[]\s*["']?)(business|client_id)/i.test(read("worker/" + f))), []);
}

// ============ the matrix: every client route by every caller =========================================================
const ROUTES = PORTAL_SOCIAL_ROUTES.map((r) => ({ method: r[0], path: "/api/portal/social" + r[1] })).concat([{ method: "GET", path: "/api/portal/social/posts/media/some-id" }]);
{
    const env = makeClientEnv(); const p = clientPlatform(env);
    connectClient(env, CLIENT);
    t("the route table and the three allowlists agree", [PORTAL_SOCIAL_ROUTES.filter((r) => r[2] === "inbox").map((r) => r[3]).sort(), PORTAL_SOCIAL_ROUTES.filter((r) => r[2] === "comments").map((r) => r[3]).sort(), PORTAL_SOCIAL_ROUTES.filter((r) => r[2] === "posts").map((r) => r[3]).concat(["media-file"]).sort()], [CLIENT_INBOX_ACTIONS.slice().sort(), CLIENT_COMMENT_ACTIONS.slice().sort(), CLIENT_POST_ACTIONS.slice().sort()]);
    const bad = [];
    for (const r of ROUTES) {
        const body = r.method === "POST" ? {} : undefined;
        const none = await portal(env, p, null, r.method, r.path, { body });
        if (none.status !== 401) { bad.push("signed out " + r.method + " " + r.path + " " + none.status); }
        for (const who of STAFF_USERS.concat(NOT_ALLOWED)) {
            const x = await portal(env, p, who, r.method, r.path, { body });
            if (x.status !== 403) { bad.push(who + " " + r.method + " " + r.path + " " + x.status); }
        }
        const mine = await asClient(env, p, r.method, r.path, { body });
        if ([401, 403, 500].includes(mine.status)) { bad.push("the test client " + r.method + " " + r.path + " " + mine.status); }
    }
    t("every client route: signed out 401; staff, a client not on the list, a client called apex, an empty id, a salesperson, a staff seat, an ended account and a print token 403; the test client gets in (" + ROUTES.length + " routes)", bad, []);
    // routes that do not exist for a client
    const gone = [];
    for (const [method, path] of [["POST", "/api/portal/social/inbox/assign"], ["POST", "/api/portal/social/inbox/block"], ["POST", "/api/portal/social/inbox/setup"], ["POST", "/api/portal/social/inbox/delete-person"], ["POST", "/api/portal/social/inbox/typing"], ["GET", "/api/portal/social/inbox/templates"], ["POST", "/api/portal/social/inbox/send-file"], ["POST", "/api/portal/social/inbox/profile"], ["POST", "/api/portal/social/inbox/handoff"], ["GET", "/api/portal/social/inbox/collab"], ["POST", "/api/portal/social/inbox/comments/toggle"], ["POST", "/api/portal/social/inbox/people/delete"], ["POST", "/api/portal/social/inbox/mentions/reply"], ["POST", "/api/portal/social/hand"], ["POST", "/api/portal/social/note"], ["POST", "/api/portal/social/youtube/erase"], ["POST", "/api/portal/social/youtube/refresh"], ["POST", "/api/portal/social/posts/duplicate"], ["POST", "/api/portal/social/posts/mark-posted"], ["GET", "/api/portal/social/inbox/file/abc/0"], ["GET", "/api/portal/socialx"], ["DELETE", "/api/portal/social/posts"]]) {
        const x = await asClient(env, p, method, path, { body: method === "POST" ? {} : undefined });
        const out = await portal(env, p, null, method, path, {});
        if (x.status !== 404 || out.status !== 401 || portalSocialKnown(path, method)) { gone.push(method + " " + path + " " + x.status + " " + out.status); }
    }
    t("a route that is not on the client list is 404 for a client (and 401 signed out): assign, block, setup, delete by person, typing, saved replies, send file, profile, hand off, collab, comments switch, mention reply, hand numbers, notes, YouTube, duplicate, mark posted, attachments", gone, []);
    // the same actions asked of the handlers directly (as if a route were added by mistake)
    const direct = [];
    const rq = () => new Request("https://api.x.test/x", { method: "POST", headers: { "X-Test-User": "client:test", "Content-Type": "application/json" }, body: "{}" });
    for (const a of ["assign", "status", "block", "delete-person", "setup", "handoff", "handoff-clear", "typing", "templates", "template-save", "template-delete", "send-file", "profile-set", "backfill-names", "meta-check", "subscribe-feed", "file"]) { const r = await handlePortalSocialInbox(rq(), env, a, portalDeps(env, p)); if (r.status !== 404) { direct.push("inbox " + a + " " + r.status); } }
    for (const a of ["comment-toggle", "mention-reply", "people-delete"]) { const r = await handlePortalSocialComments(rq(), env, a, portalDeps(env, p)); if (r.status !== 404) { direct.push("comments " + a + " " + r.status); } }
    for (const a of ["duplicate", "mark-posted", "public-media"]) { const r = await handlePortalSocialPosts(rq(), env, a, portalDeps(env, p)); if (r.status !== 404) { direct.push("posts " + a + " " + r.status); } }
    t("the staff only actions are refused inside the handlers too, whatever route calls them", direct, []);
    // the staff routes, by a client login and by staff
    const st = [];
    for (const [kind, action] of [["inbox", "list"], ["inbox", "open"], ["inbox", "reply"], ["inbox", "assign"], ["inbox", "setup"], ["inbox", "delete-person"], ["comments", "comments-list"], ["comments", "comment-reply"], ["comments", "mentions-list"], ["posts", "list"], ["posts", "create"], ["posts", "schedule"], ["posts", "media-start"]]) {
        for (const who of ["client:test", "client:other", "client:seller"]) { const r = await staff(env, p, who, kind, action, { body: {} }); if (r.status !== 403) { st.push(who + " " + kind + " " + action + " " + r.status); } }
        const out = await staff(env, p, null, kind, action, { body: {} }); if (out.status !== 401) { st.push("signed out " + kind + " " + action + " " + out.status); }
        const ok = await staff(env, p, "rafa@x.test", kind, action, { body: {} }); if ([401, 403].includes(ok.status)) { st.push("staff " + kind + " " + action + " " + ok.status); }
    }
    t("every staff route: a client login 403, signed out 401, staff still get in", st, []);
}

// ============ before the migration: "Not available yet", never a 500 ==================================================
{
    const env = makeClientEnv({}, { noConnect: true }); const p = clientPlatform(env);
    const out = [];
    for (const r of ROUTES) { const x = await portal(env, p, "client:test", r.method, r.path, { body: r.method === "POST" ? {} : undefined }); out.push(x.status); }
    t("before migrations/social_client_connect.sql every client route says Not available yet (503) or, for the state, available false", [Array.from(new Set(out)).sort(), (await portal(env, p, "client:test", "GET", "/api/portal/social/connect/state")).json.available], [[200, 503], false]);
    t("and a stranger still learns nothing before the migration", [(await portal(env, p, null, "GET", "/api/portal/social/inbox")).status, (await portal(env, p, "client:other", "GET", "/api/portal/social/inbox")).status], [401, 403]);
}

// ============ the data wall ============================================================================================
const APEX_MARK = "APEXSECRET";
async function world() {
    const env = makeClientEnv(); const p = clientPlatform(env);
    const x = (sql, ...b) => env.raw.prepare(sql).run(...b);
    // Apex's own rows, each carrying the mark
    x("INSERT INTO social_inbox_conversation (id, business_id, connection_id, network, language, customer_key, customer_name, customer_handle, status, unread_count, last_message_at, last_preview, window_expires_at, created_at) VALUES ('apx-conv', 'apex', 'apex-instagram-en', 'instagram', 'en', '9001', ?, 'apexsecrethandle', 'open', 1, ?, ?, ?, ?)", APEX_MARK + " Person", iso(T0), APEX_MARK + " preview", iso(T0 + 20 * HOUR), iso(T0));
    x("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, status, attempts, created_at, stored_at) VALUES ('apx-msg', 'apex', 'apx-conv', 'mid-apx-1', 'inbound', ?, 'received', 0, ?, ?)", APEX_MARK + " message text", iso(T0), iso(T0));
    x("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, sent_by, status, attempts, created_at, stored_at) VALUES ('apx-failed', 'apex', 'apx-conv', 'q:apx-failed', 'out', ?, 'rafa@x.test', 'failed', 1, ?, ?)", APEX_MARK + " failed reply", iso(T0), iso(T0));
    x("INSERT INTO social_inbox_comment (id, business_id, connection_id, network, language, comment_id, media_id, author_key, author_name, author_handle, text, created_at, stored_at, status) VALUES ('apx-com', 'apex', 'apex-instagram-en', 'instagram', 'en', '777001', '888001', '9001', ?, 'apexsecrethandle', ?, ?, ?, 'new')", APEX_MARK + " Author", APEX_MARK + " comment", iso(T0), iso(T0));
    x("INSERT INTO social_inbox_mention (id, business_id, connection_id, kind, media_id, comment_id, author_handle, text, created_at, stored_at, status) VALUES ('apx-men', 'apex', 'apex-instagram-en', 'caption', '888002', '', 'apexsecrethandle', ?, ?, ?, 'new')", APEX_MARK + " mention", iso(T0), iso(T0));
    x("INSERT INTO social_inbox_template (id, business_id, title, text, created_by, created_at, updated_at) VALUES ('apx-tpl', 'apex', ?, ?, 'rafa@x.test', ?, ?)", APEX_MARK + " title", APEX_MARK + " saved reply", iso(T0), iso(T0));
    x("INSERT INTO social_metric_daily (business_id, connection_id, metric, breakdown, part, day, value, kind, source, fetched_at) VALUES ('apex', 'apex-instagram-en', 'followers_count', '', '', '2026-12-28', 424242, 'total', 'api', ?)", iso(T0));
    x("INSERT INTO social_note (id, business_id, connection_id, body, author, created_at, updated_at) VALUES ('apx-note', 'apex', 'apex-instagram-en', ?, 'Alice', ?, ?)", APEX_MARK + " note", iso(T0), iso(T0));
    x("INSERT INTO social_collab_invite (id, business_id, connection_id, media_id, owner_username, caption, state, conversation_id, message_id, first_seen_at, last_seen_at) VALUES ('apx-collab', 'apex', 'apex-instagram-en', '888003', 'apexsecrethandle', ?, 'waiting', 'apx-conv', 'apx-msg', ?, ?)", APEX_MARK + " collab", iso(T0), iso(T0));
    x("INSERT INTO sched_rhythm_slot (id, business_id, dow, time_local, content_type, scope, position, updated_by, updated_at) VALUES ('apx-slot', 'apex', 1, '09:00', 'reel', 'both', 0, 'rafa@x.test', ?)", iso(T0));
    await enable(env, "apex-instagram-en");
    const media = await upload(env, jpegBytes(4000));
    const post = await scheduled(env, { media: [media.id], caption: APEX_MARK + " caption" });
    // the client's own rows
    const own = connectClient(env, CLIENT);
    x("INSERT INTO social_inbox_conversation (id, business_id, connection_id, network, language, customer_key, customer_name, status, unread_count, last_message_at, last_preview, window_expires_at, created_at) VALUES ('cli-conv', ?, ?, 'instagram', 'en', '5001', 'CLIENTSECRET Person', 'open', 1, ?, 'CLIENTSECRET preview', ?, ?)", CLIENT, own.instagram, iso(T0), iso(T0 + 20 * HOUR), iso(T0));
    x("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, status, attempts, created_at, stored_at) VALUES ('cli-msg', ?, 'cli-conv', 'mid-cli-1', 'inbound', 'CLIENTSECRET message', 'received', 0, ?, ?)", CLIENT, iso(T0), iso(T0));
    x("INSERT INTO social_inbox_comment (id, business_id, connection_id, network, language, comment_id, media_id, author_key, author_name, text, created_at, stored_at, status) VALUES ('cli-com', ?, ?, 'instagram', 'en', '777900', '888900', '5001', 'CLIENTSECRET Author', 'CLIENTSECRET comment', ?, ?, 'new')", CLIENT, own.instagram, iso(T0), iso(T0));
    x("INSERT INTO social_inbox_mention (id, business_id, connection_id, kind, media_id, comment_id, author_handle, text, created_at, stored_at, status) VALUES ('cli-men', ?, ?, 'caption', '888901', '', 'clientsecrethandle', 'CLIENTSECRET mention', ?, ?, 'new')", CLIENT, own.instagram, iso(T0), iso(T0));
    x("INSERT INTO social_metric_daily (business_id, connection_id, metric, breakdown, part, day, value, kind, source, fetched_at) VALUES (?, ?, 'followers_count', '', '', '2026-12-28', 717171, 'total', 'api', ?)", CLIENT, own.instagram, iso(T0));
    return { env, p, media, post, own };
}
{
    const w = await world(); const { env, p } = w;
    const C = (method, path, o) => asClient(env, p, method, "/api/portal/social" + path, o);
    const list = await C("GET", "/inbox");
    t("the client's inbox lists only its own conversation and none of the Apex staff", [list.status, list.json.conversations.map((c) => c.id), list.json.people, list.json.accounts.map((a) => a.id).sort()], [200, ["cli-conv"], [], [w.own.facebook, w.own.instagram].sort()]);
    t("a forged business in the body, the query and a header changes nothing", [(await C("GET", "/inbox", { query: { business_id: "apex", business: "apex", client_id: "apex" }, headers: { "X-Business": "apex", "X-Client-Id": "apex" } })).json.conversations.map((c) => c.id), (await C("POST", "/inbox/open", { body: { conversation_id: "cli-conv", business_id: "apex", business: "apex" } })).json.conversation.id, (await C("GET", "/posts", { query: { business_id: "apex", month: "2026-12" } })).json.items.length], [["cli-conv"], "cli-conv", 0]);
    const tries = {
        "open Apex's conversation": await C("POST", "/inbox/open", { body: { conversation_id: "apx-conv" } }),
        "reply in Apex's conversation": await C("POST", "/inbox/reply", { body: { conversation_id: "apx-conv", text: "hijack" } }),
        "retry Apex's failed reply": await C("POST", "/inbox/retry", { body: { message_id: "apx-failed" } }),
        "open Apex's comment": await C("POST", "/inbox/comments/open", { body: { id: "apx-com" } }),
        "reply to Apex's comment": await C("POST", "/inbox/comments/reply", { body: { id: "apx-com", text: "hijack" } }),
        "hide Apex's comment": await C("POST", "/inbox/comments/hide", { body: { id: "apx-com", hidden: true } }),
        "delete Apex's comment": await C("POST", "/inbox/comments/delete", { body: { id: "apx-com", confirm_delete: true } }),
        "privately reply to Apex's comment": await C("POST", "/inbox/comments/private", { body: { id: "apx-com", text: "hijack" } }),
        "mark Apex's mention": await C("POST", "/inbox/mentions/status", { body: { id: "apx-men", status: "seen" } }),
        "edit Apex's post": await C("POST", "/posts/update", { body: { item_id: w.post.item.id, caption: "hijack" } }),
        "schedule Apex's post": await C("POST", "/posts/schedule", { body: { item_id: w.post.item.id } }),
        "cancel Apex's post": await C("POST", "/posts/cancel", { body: { item_id: w.post.item.id } }),
        "publish Apex's post now": await C("POST", "/posts/retry-now", { body: { item_id: w.post.item.id } }),
        "switch Apex's account": await C("POST", "/posts/account", { body: { connection_id: "apex-instagram-en", posting_enabled: false } }),
        "read Apex's file": await C("GET", "/posts/media/" + w.media.id),
        "write into Apex's file": await C("POST", "/media/part", { query: { id: w.media.id, n: "1" }, raw: jpegBytes(100) }),
        "finish Apex's file": await C("POST", "/media/finish", { body: { media_id: w.media.id, parts: [] } }),
        "remove Apex's file": await C("POST", "/media/remove", { body: { media_id: w.media.id } }),
        "refresh Apex's channel": await C("POST", "/refresh", { body: { connection_id: "apex-instagram-en" } })
    };
    t("every Apex id asked for by the client login answers 404", Object.keys(tries).filter((k) => tries[k].status !== 404).map((k) => k + " " + tries[k].status), []);
    const mk = await C("POST", "/posts", { body: { title: "x", items: [{ connection_id: "apex-instagram-en", format: "ig_image", caption: "x", media_ids: [], alt_texts: [] }] } });
    const mk2 = await C("POST", "/posts", { body: { title: "x", items: [{ connection_id: w.own.instagram, format: "ig_image", caption: "x", media_ids: [w.media.id], alt_texts: [""] }] } });
    t("a post cannot be made on Apex's connection or with Apex's file (refused, nothing written)", [mk.status, mk2.status, rows(env, "SELECT COUNT(*) n FROM sched_item WHERE business_id = ?", CLIENT)[0].n], [400, 400, 0]);
    t("the lists hold nothing of Apex", [(await C("GET", "/inbox/comments")).json.comments.map((c) => c.id), (await C("GET", "/inbox/mentions")).json.mentions.map((m) => m.id), (await C("GET", "/posts", { query: { month: "2026-12" } })).json.items.length, (await C("GET", "/inbox", { query: { q: "APEXSECRET" } })).json.conversations.length], [["cli-com"], ["cli-men"], 0, 0]);
    const cards = await C("GET", "");
    t("the numbers hold only the client's own channels, no notes, no hand numbers, no website visits, no YouTube", [cards.status, cards.json.channels.map((c) => c.id).sort(), cards.json.visits, cards.json.channels.every((c) => c.notes.length === 0 && c.hand_metrics.length === 0 && c.youtube === undefined), JSON.stringify(cards.json).includes("424242"), JSON.stringify(cards.json).includes("717171")], [200, [w.own.facebook, w.own.instagram].sort(), null, true, false, true]);
    const opened = await C("POST", "/inbox/open", { body: { conversation_id: "cli-conv" } });
    t("the client's own thread opens, with no collab, no typing and nothing sent to the customer", [opened.status, opened.json.messages.map((m) => m.id), opened.json.typing_enabled, opened.json.messages.every((m) => m.collab === null), p.sent.length], [200, ["cli-msg"], false, true, 0]);
    const untouched = [one(env, "SELECT caption, status FROM sched_item WHERE id = ?", w.post.item.id), one(env, "SELECT status, text FROM social_inbox_comment WHERE id = 'apx-com'"), one(env, "SELECT status FROM social_inbox_mention WHERE id = 'apx-men'"), one(env, "SELECT unread_count n FROM social_inbox_conversation WHERE id = 'apx-conv'"), one(env, "SELECT posting_enabled e FROM sched_account WHERE connection_id = 'apex-instagram-en'").e, env.files.has(one(env, "SELECT r2_key FROM social_media WHERE id = ?", w.media.id).r2_key), rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE business_id = 'apex'")[0].n];
    t("and Apex's rows and file are exactly as they were", untouched, [{ caption: APEX_MARK + " caption", status: "scheduled" }, { status: "new", text: APEX_MARK + " comment" }, { status: "new" }, { n: 1 }, 1, true, 2]);
    // the reverse: staff screens never show a client row
    const sInbox = await staff(env, p, "rafa@x.test", "inbox", "list"), sCom = await staff(env, p, "rafa@x.test", "comments", "comments-list"), sMen = await staff(env, p, "rafa@x.test", "comments", "mentions-list"), sPosts = await staff(env, p, "rafa@x.test", "posts", "list", { query: { month: "2026-12" } });
    const sSearch = await staff(env, p, "rafa@x.test", "inbox", "list", { query: { q: "CLIENTSECRET" } });
    const sOpen = await staff(env, p, "rafa@x.test", "inbox", "open", { body: { conversation_id: "cli-conv" } });
    const sCom2 = await staff(env, p, "rafa@x.test", "comments", "comment-open", { body: { id: "cli-com" } });
    const sCards = JSON.stringify(await (await import("../worker/social-stats.mjs")).socialCards(env, "apex", T0));
    t("the reverse: staff lists, counts, search, open and cards hold no client row", [/CLIENTSECRET|cli-conv|cli-com|cli-men/.test(sInbox.text + sCom.text + sMen.text + sPosts.text + sSearch.text + sCards), sInbox.json.conversations.map((c) => c.id), sInbox.json.unread_total, sInbox.json.accounts.some((a) => a.id.indexOf(CLIENT) === 0), sOpen.status, sCom2.status, sCards.includes("717171")], [false, ["apx-conv"], 1, false, 404, 404, false]);
}

// ============ a second client business: neither sees the other ===========================================================
{
    const w = await world(); const { env, p } = w;
    connectClient(env, CLIENT_B, { page: B_PAGE, ig: B_IG, token: B_TOKEN, name: "Client B Page", handle: "clientb" });
    env.raw.prepare("INSERT INTO social_inbox_conversation (id, business_id, connection_id, network, customer_key, customer_name, status, unread_count, last_message_at, last_preview, created_at) VALUES ('b-conv', ?, ?, 'instagram', '6001', 'BSECRET Person', 'open', 1, ?, 'BSECRET preview', ?)").run(CLIENT_B, CLIENT_B + "-instagram", iso(T0), iso(T0));
    const both = { clientBusinesses: [CLIENT, CLIENT_B] };
    const a = await portal(env, p, "client:test", "GET", "/api/portal/social/inbox", { deps: both }); seen.push(a.text);
    const b = await portal(env, p, "client:b", "GET", "/api/portal/social/inbox", { deps: both });
    t("two client businesses: each lists only its own, and opening the other's is 404", [a.json.conversations.map((c) => c.id), b.json.conversations.map((c) => c.id), (await portal(env, p, "client:b", "POST", "/api/portal/social/inbox/open", { deps: both, body: { conversation_id: "cli-conv" } })).status, (await portal(env, p, "client:test", "POST", "/api/portal/social/inbox/open", { deps: both, body: { conversation_id: "b-conv" } })).status, /BSECRET/.test(a.text), /CLIENTSECRET|APEXSECRET/.test(b.text)], [["cli-conv"], ["b-conv"], 404, 404, false, false]);
    t("client B is refused everywhere while it is not on the real list", (await portal(env, p, "client:b", "GET", "/api/portal/social/inbox")).status, 403);
}

// ============ tokens: a client business never reaches a Worker secret ===================================================
{
    const env = makeClientEnv(); const p = clientPlatform(env);
    connectClient(env, CLIENT, { sealed: false });
    const conn = one(env, "SELECT * FROM social_connection WHERE id = ?", CLIENT + "-instagram");
    t("with no sealed token of its own a client connection is not_connected for read, publish and inbox (the secrets are there and are never handed out)", [(await resolveToken(env, conn, "read", p.deps)).kind, (await resolveToken(env, conn, "publish", p.deps)).kind, (await resolveToken(env, conn, "inbox", p.deps)).kind, !!env.SOCIAL_META_TOKEN && !!env.SOCIAL_META_PUBLISH_TOKEN && !!env.SOCIAL_META_INBOX_TOKEN], ["not_connected", "not_connected", "not_connected", true]);
    env.raw.prepare("INSERT INTO social_inbox_conversation (id, business_id, connection_id, network, customer_key, status, last_inbound_at, window_expires_at, created_at) VALUES ('c1', ?, ?, 'instagram', '5001', 'open', ?, ?, ?)").run(CLIENT, CLIENT + "-instagram", iso(T0), iso(T0 + 20 * HOUR), iso(T0));
    const r = await asClient(env, p, "POST", "/api/portal/social/inbox/reply", { body: { conversation_id: "c1", text: "hello" } });
    const st = await asClient(env, p, "GET", "/api/portal/social/inbox");
    t("a reply without the client's own token fails as not connected and calls nobody", [r.status, r.json.message && r.json.message.error_code, p.calls.length, st.json.accounts.map((a) => a.health)], [502, "not_connected", 0, ["not_connected", "not_connected"]]);
    const cards = await asClient(env, p, "GET", "/api/portal/social");
    const ref = await asClient(env, p, "POST", "/api/portal/social/refresh", { body: {} });
    t("numbers: nothing can be refreshed and nobody is called", [cards.json.channels.map((c) => c.can_refresh), ref.json.results.map((x) => x.result), p.calls.length], [[false, false], ["not_available", "not_available"], 0]);
    await socialTick(env, T0, p.deps); await inboxTick(env, T0, p.deps);
    t("the ticks call nobody for it either", p.calls.filter((c) => /3333333333333333|17841400000000033/.test(c.url)).length, 0);
    const secrets = [TOKENS.read, TOKENS.publish, "INBOX-TOKEN-FAKE-3"];
    t("no Worker secret token ever went out for the client business", p.calls.filter((c) => secrets.some((s) => String(c.auth || "").includes(s)) && /3333333333333333|17841400000000033/.test(c.url)).length, 0);
    t("the typing indicator and mark seen are refused for a client connection in code", await sendSenderAction(env, p.deps, Object.assign({}, conn, { sealed_token: "sealed:" + CLIENT_TOKEN }), { customer_key: "5001" }, "typing_on"), false);
}

// ============ publishing: a client post goes only to the client's own account, Apex's only to Apex's =====================
{
    const w = await world(); const { env, p } = w;
    const C = (method, path, o) => asClient(env, p, method, "/api/portal/social" + path, o);
    const slot = T0 + 2 * HOUR;
    const on = await C("POST", "/posts/account", { body: { connection_id: w.own.instagram, posting_enabled: true } });
    const s = await C("POST", "/media/start", { body: { bytes: 4000, parts: 1 } });
    const part = await C("POST", "/media/part", { query: { id: s.json.media_id, n: "1" }, raw: jpegBytes(4000) });
    const fin = await C("POST", "/media/finish", { body: { media_id: s.json.media_id, parts: [part.json.part] } });
    const key = one(env, "SELECT r2_key, business_id FROM social_media WHERE id = ?", s.json.media_id);
    t("the client turns posting on for its own account and uploads its own file, kept under its own folder", [on.status, s.status, part.status, fin.status, key.business_id, key.r2_key.indexOf("social-media/" + CLIENT + "/") === 0], [200, 200, 200, 200, CLIENT, true]);
    const made = await C("POST", "/posts", { body: { title: "client post", scheduled_local: localOf(slot), items: [{ connection_id: w.own.instagram, format: "ig_image", caption: "CLIENTSECRET caption", media_ids: [s.json.media_id], alt_texts: [""] }] } });
    const itemId = made.json.items[0].id;
    const sch = await C("POST", "/posts/schedule", { body: { item_id: itemId } });
    const row = one(env, "SELECT business_id, status, approved_by FROM sched_item WHERE id = ?", itemId);
    t("the client schedules its own post: it is approved by the client's own login", [made.status, sch.status, row], [200, 200, { business_id: CLIENT, status: "scheduled", approved_by: "client:tester" }]);
    t("a client session with no login name of its own cannot approve", (await portal(env, p, "client:google", "POST", "/api/portal/social/posts/schedule", { body: { item_id: itemId } })).status === 200, false);
    // Apex's item and the client's item are both due
    env.raw.prepare("UPDATE sched_item SET scheduled_for_ms = ? WHERE id IN (?, ?)").run(slot, itemId, w.post.item.id);
    p.calls.length = 0;
    for (let i = 0; i < 6; i++) { p.clock = slot - MIN + i * 5 * MIN; await socialPublishTick(env, p.clock, p.deps); }
    const cli = one(env, "SELECT status, error_code FROM sched_item WHERE id = ?", itemId), apx = one(env, "SELECT status FROM sched_item WHERE id = ?", w.post.item.id);
    const toClient = p.calls.filter((c) => new RegExp(CLIENT_IG + "|" + CLIENT_PAGE).test(c.url)), toApex = p.calls.filter((c) => /17841400000000002|2222222222222222/.test(c.url));
    t("the tick publishes both, each on its own account", [cli.status, apx.status], ["published", "published"]);
    t("the client's post used only the client's own sealed token; Apex's post only Apex's", [Array.from(new Set(toClient.map((c) => c.auth))), toApex.some((c) => String(c.auth).includes(CLIENT_TOKEN)), toClient.length > 0, toApex.length > 0], [["Bearer " + CLIENT_TOKEN], false, true, true]);
    t("the client's media link is signed for the client's business only", [(await call(env, "public-media", { user: null, query: { e: String(Math.floor(T0 / 1000) + 1800), s: await signMediaLink(TOKENS.link, "apex", s.json.media_id, Math.floor(T0 / 1000) + 1800) }, extra: { id: s.json.media_id }, deps: { now: () => T0 } })).status, (await call(env, "public-media", { user: null, query: { e: String(Math.floor(T0 / 1000) + 1800), s: await signMediaLink(TOKENS.link, CLIENT, w.media.id, Math.floor(T0 / 1000) + 1800) }, extra: { id: w.media.id }, deps: { now: () => T0 } })).status, (await call(env, "public-media", { user: null, query: { e: String(Math.floor(T0 / 1000) + 1800), s: await signMediaLink(TOKENS.link, CLIENT, s.json.media_id, Math.floor(T0 / 1000) + 1800) }, extra: { id: s.json.media_id }, deps: { now: () => T0 } })).status], [404, 404, 200]);
    t("staff cannot read the client's file and the client's rhythm and slots are its own", [(await staff(env, p, "rafa@x.test", "posts", "media-file", { extra: { id: s.json.media_id } })).status, rows(env, "SELECT COUNT(*) n FROM sched_rhythm_slot WHERE business_id = 'apex'")[0].n], [404, 1]);
    t("no alert of any kind went to Apex staff for the client's post", [p.alerts.filter((a) => a.includes(itemId)), p.pushes.filter((x) => String(x.payload.tag).includes(itemId))], [[], []]);
}
{   // failures and holds of a client post alert nobody; an approver from another business holds the post
    const w = await world(); const { env, p } = w;
    const slot = T0 + 2 * HOUR;
    env.raw.prepare("INSERT INTO sched_account (connection_id, business_id, posting_enabled, daily_cap, updated_by, updated_at) VALUES (?, ?, 1, 10, 'client:tester', ?)").run(w.own.instagram, CLIENT, iso(T0));
    const mk = (id, approver, caption) => env.raw.prepare("INSERT INTO sched_item (id, business_id, connection_id, format, caption, media_ids, scheduled_for_ms, status, approved_by, approved_at, approved_hash, created_by, created_at, updated_at) VALUES (?, ?, ?, 'ig_image', ?, '[]', ?, 'scheduled', ?, 'x', 'h', 'x', 'x', 'x')").run(id, CLIENT, w.own.instagram, caption, slot - MIN, approver);
    mk("c-staff", "rafa@x.test", "a"); mk("c-bowner", "client:bowner", "b"); mk("c-seller", "client:sam", "c"); mk("c-nobody", "client:ghost", "d");
    p.alerts.length = 0; p.pushes.length = 0; p.calls.length = 0;
    for (let i = 0; i < 5; i++) { await socialPublishTick(env, slot - MIN + i * 5 * MIN, p.deps); }
    t("a client post approved by Apex staff, by another business's login, by a salesperson or by nobody is held, never published", rows(env, "SELECT id, status, error_code FROM sched_item WHERE business_id = ? ORDER BY id", CLIENT).map((r) => r.id + ":" + r.status + ":" + r.error_code), ["c-bowner:held:approver", "c-nobody:held:approver", "c-seller:held:approver", "c-staff:held:approver"]);
    t("held client posts send nothing to Meta's publish edges and alert no one at Apex", [p.calls.filter((c) => new RegExp(CLIENT_IG + "|" + CLIENT_PAGE).test(c.url) && /media$|media_publish|\/feed$|\/photos$/.test(c.path || "")).length, p.alerts.filter((a) => /c-staff|c-bowner|c-seller|c-nobody/.test(a)), p.pushes.filter((x) => /c-staff|c-bowner|c-seller|c-nobody/.test(String(x.payload.tag)))], [0, [], []]);
    // a business that is not on the list is never published at all
    env.raw.exec("INSERT INTO social_connection (id, business_id, network, account_key, language, name, account_id, sealed_token, scopes, state, page_id, token_kind) VALUES ('z-ig', 'not-listed', 'instagram', 'main', 'en', 'Z', '999', 'sealed:" + B_TOKEN + "', '[\"instagram_basic\",\"instagram_content_publish\",\"pages_read_engagement\"]', 'connected', '998', 'page')");
    env.raw.exec("INSERT INTO sched_item (id, business_id, connection_id, format, caption, media_ids, scheduled_for_ms, status, approved_by, approved_at, approved_hash, created_by, created_at, updated_at) VALUES ('z-item', 'not-listed', 'z-ig', 'ig_image', 'z', '[]', " + (slot - MIN) + ", 'scheduled', 'client:zed', 'x', 'h', 'x', 'x', 'x')");
    await socialPublishTick(env, slot, p.deps);
    t("a business that is not on the list is never published", one(env, "SELECT status, error_code FROM sched_item WHERE id = 'z-item'"), { status: "held", error_code: "approver" });
}

// ============ alerts and caps of the inbox ============================================================================
const sign = (body) => "sha256=" + createHmac("sha256", APP_SECRET).update(body).digest("hex");
const hook = async (env, p, object, entryId, messaging, changes) => {
    const body = JSON.stringify({ object, entry: [Object.assign({ id: entryId, time: 1 }, messaging ? { messaging } : {}, changes ? { changes } : {})] });
    const waits = [];
    const res = await inboxWebhookPost(new Request("https://x/api/social/meta/webhook", { method: "POST", headers: { "X-Hub-Signature-256": sign(body) }, body }), env, { waitUntil: (x) => waits.push(x) }, p.deps);
    await Promise.all(waits);
    return res;
};
const dm = (from, to, mid, text) => ({ sender: { id: from }, recipient: { id: to }, timestamp: T0, message: { mid, text } });
{
    const env = makeClientEnv(); const p = clientPlatform(env);
    connectClient(env, CLIENT);
    await hook(env, p, "instagram", CLIENT_IG, [dm("5001", CLIENT_IG, "m-cli-1", "CLIENTSECRET hello")]);
    await hook(env, p, "instagram", "17841400000000002", [dm("9001", "17841400000000002", "m-apx-1", "apex hello")]);
    await hook(env, p, "instagram", CLIENT_IG, null, [{ field: "comments", value: { id: "777901", text: "CLIENTSECRET nice", from: { id: "5002", username: "someone" }, media: { id: "888901" } } }]);
    const byBiz = rows(env, "SELECT business_id b, COUNT(*) n FROM social_inbox_message GROUP BY business_id ORDER BY business_id");
    t("a real webhook event lands in the business that owns the account, found by the account id alone", [byBiz, rows(env, "SELECT business_id b FROM social_inbox_comment").map((r) => r.b)], [[{ b: "apex", n: 1 }, { b: CLIENT, n: 1 }], [CLIENT]]);
    t("Apex's message rings Apex staff; the client's message and the client's comment ring no one", [p.pushes.length, p.pushes.every((x) => !/CLIENTSECRET/.test(JSON.stringify(x)) && String(x.payload.tag).indexOf("apex-inbox-") === 0), JSON.stringify(p.pushes).includes("someone"), rows(env, "SELECT COUNT(*) n FROM social_inbox_conversation WHERE business_id = 'apex'")[0].n], [2, true, false, 1]);   // one alert per language group (Portuguese and English staff), for Apex's ONE message
    // caps: each business has its own count
    env.raw.prepare("INSERT INTO social_inbox_usage (business_id, day, rows_written) VALUES (?, ?, ?) ON CONFLICT (business_id, day) DO UPDATE SET rows_written = excluded.rows_written").run(CLIENT, iso(T0).slice(0, 10), CLIENT_INBOX_WRITE_CAP);
    p.alerts.length = 0;
    await hook(env, p, "instagram", CLIENT_IG, [dm("5001", CLIENT_IG, "m-cli-2", "over the cap")]);
    await hook(env, p, "instagram", "17841400000000002", [dm("9001", "17841400000000002", "m-apx-2", "apex still fine")]);
    t("a client at its own daily cap stores nothing more, alerts no one, and leaves Apex's budget alone", [rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE business_id = ?", CLIENT)[0].n, rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE business_id = 'apex'")[0].n, p.alerts, CLIENT_INBOX_WRITE_CAP < SOCIAL_INBOX_WRITE_CAP], [1, 2, [], true]);
    env.raw.prepare("INSERT INTO social_inbox_usage (business_id, day, rows_written) VALUES ('apex', ?, ?) ON CONFLICT (business_id, day) DO UPDATE SET rows_written = excluded.rows_written").run(iso(T0).slice(0, 10), SOCIAL_INBOX_WRITE_CAP);
    env.raw.prepare("UPDATE social_inbox_usage SET rows_written = 0 WHERE business_id = ?").run(CLIENT);
    await hook(env, p, "instagram", "17841400000000002", [dm("9001", "17841400000000002", "m-apx-3", "apex over")]);
    await hook(env, p, "instagram", CLIENT_IG, [dm("5001", CLIENT_IG, "m-cli-3", "client fine")]);
    t("and the reverse: Apex at its cap alerts Apex once and the client still receives", [rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE business_id = 'apex'")[0].n, rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE business_id = ?", CLIENT)[0].n, p.alerts.length], [2, 2, 1]);
    // a client event that can never be saved goes dead without a word to Apex
    env.raw.prepare("INSERT INTO social_inbox_event (id, business_id, connection_id, mid, object, raw, status, attempts, received_at) VALUES ('ev-dead', ?, ?, 'm-dead', 'instagram', 'not json', 'failed', 4, ?)").run(CLIENT, CLIENT + "-instagram", iso(T0 - HOUR));
    p.alerts.length = 0;
    await inboxTick(env, T0, p.deps);
    t("a client event that dies alerts no one at Apex", [one(env, "SELECT status FROM social_inbox_event WHERE id = 'ev-dead'").status, p.alerts], ["dead", []]);
    // the stale alert is for Apex's own channels only
    env.raw.prepare("UPDATE social_connection SET last_success_at = ?, alerted_at = NULL WHERE business_id = ?").run(iso(T0 - 5 * 24 * HOUR), CLIENT);
    env.raw.prepare("UPDATE social_connection SET last_success_at = ?, alerted_at = NULL WHERE id = 'apex-facebook-pt'").run(iso(T0 - 5 * 24 * HOUR));
    p.alerts.length = 0;
    await socialTick(env, T0, p.deps);
    t("a client channel with no update for days sends no Telegram message; Apex's own still does", [p.alerts.length, p.alerts.every((a) => !a.includes(CLIENT) && !a.includes("Client Test Page")), one(env, "SELECT alerted_at a FROM social_connection WHERE id = ?", CLIENT + "-facebook").a], [1, true, null]);
}
{   // the numbers budget: a client has its own count and cap
    const env = makeClientEnv(); const p = clientPlatform(env);
    connectClient(env, CLIENT);
    const day = iso(T0).slice(0, 10);
    env.raw.prepare("INSERT INTO social_usage_business (business_id, day, rows_written) VALUES (?, ?, ?)").run(CLIENT, day, CLIENT_STATS_WRITE_CAP);
    const paused = await asClient(env, p, "POST", "/api/portal/social/refresh", { body: {} });
    const { socialRefresh } = await import("../worker/social-stats.mjs");
    const apex = await socialRefresh(env, "apex", "apex-instagram-en", T0, p.deps);
    t("a client at its numbers cap is paused; Apex's own refresh is not, and Apex's count is untouched by the client", [paused.json.results.map((r) => r.result), apex.results[0].result === "paused", rows(env, "SELECT COUNT(*) n FROM social_usage WHERE rows_written >= 1000")[0].n], [["paused", "paused"], false, 0]);
    env.raw.prepare("UPDATE social_usage_business SET rows_written = 0 WHERE business_id = ?").run(CLIENT);
    env.raw.exec("DELETE FROM social_usage");
    const ok = await asClient(env, p, "POST", "/api/portal/social/refresh", { body: { connection_id: CLIENT + "-instagram" } });
    t("the client's refresh reads with its own token, writes its own rows and counts them on its own budget only", [ok.json.results[0].result, Array.from(new Set(p.calls.filter((c) => c.url.includes(CLIENT_IG)).map((c) => c.auth))), rows(env, "SELECT value FROM social_metric_daily WHERE business_id = ? AND metric = 'followers_count'", CLIENT).map((r) => r.value), rows(env, "SELECT COUNT(*) n FROM social_usage")[0].n, rows(env, "SELECT rows_written n FROM social_usage_business WHERE business_id = ?", CLIENT)[0].n > 0], ["updated", ["Bearer " + CLIENT_TOKEN], [12], 0, true]);
    // while Apex has a post going out the client's numbers wait
    await enable(env, "apex-instagram-en");
    const soon = await scheduled(env, { slot: T0 + 11 * MIN, media: [(await upload(env, jpegBytes(4000))).id] });
    t("(an Apex post is scheduled 11 minutes from now)", soon.item && soon.item.status, "scheduled");
    env.raw.prepare("DELETE FROM social_job WHERE business_id = ?").run(CLIENT);
    p.calls.length = 0;
    const tick = await socialTick(env, T0, p.deps);
    t("while an Apex post is about to go out, no client business work runs in the numbers tick", [tick.clients, p.calls.filter((c) => c.url.includes(CLIENT_IG) || c.url.includes(CLIENT_PAGE)).length], [[], 0]);
}

// ============ static: every statement on a social table names business_id ==============================================
{
    const db = new DatabaseSync(":memory:");
    const made = new Set();
    // the files that make a table come before the files that add columns to it
    const BASE = ["social_stats.sql", "social_meta_layer.sql", "social_inbox.sql", "social_scheduler.sql", "social_youtube.sql"];
    const FIRST = (f) => (BASE.indexOf(f) === -1 ? BASE.length : BASE.indexOf(f));
    for (const f of readdirSync(here("migrations/")).filter((x) => /^social_.*\.sql$/.test(x)).sort((a, b) => FIRST(a) - FIRST(b) || a.localeCompare(b))) {
        const sql = readFileSync(here("migrations/" + f), "utf8");
        for (const m of sql.replace(/--.*$/gm, "").matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/gi)) { made.add(m[1]); }
        db.exec(sql);
    }
    const withBusiness = Array.from(made).filter((name) => db.prepare("PRAGMA table_info(" + name + ")").all().some((c) => c.name === "business_id"));
    t("the migrations make " + made.size + " social tables; all but the known few carry business_id", Array.from(made).filter((n) => !withBusiness.includes(n)).sort(), ["social_inbox_deletion", "social_usage"]);
    // The only statements that may touch a business table without business_id, each with its reason and its own test:
    const ALLOWED = [
        // the webhook finds the business by the account id Meta names (tested above: "found by the account id alone")
        "SELECT id, business_id, network, language, account_id, page_id FROM social_connection WHERE network IN ('facebook','instagram') AND (account_id IN (",
        // a signed media link has no signed in user: the row is found by id and the signature is bound to that row's business (tested above)
        "SELECT * FROM social_media WHERE id = ?",
        // the YouTube callback has no session: the signed state names the connection, the row gives its business (scripts/test-social-youtube.mjs)
        "SELECT business_id FROM social_connection WHERE id = ?",
        // column probes: they read no row of any business
        "SELECT filename FROM social_media LIMIT 1", "SELECT cover_ms FROM sched_item LIMIT 1",
        // the tags poll only asks WHETHER the publish tick wrote anything in the last two minutes (so it never takes a request
        // from publishing); it reads no row's content
        "SELECT 1 x FROM sched_log WHERE at >= ? LIMIT 1",
        // the 30 day rule: raw copies of events older than 30 days are emptied for every business alike; it reads nothing
        // and writes only NULL (scripts/test-social-inbox.mjs covers the cleanup)
        "UPDATE social_inbox_event SET raw = NULL WHERE raw IS NOT NULL AND received_at < ?"
    ];
    const bare = [];
    const files = readdirSync(here("worker/")).filter((f) => /^social-.*\.mjs$/.test(f));
    const tableRe = new RegExp("\\b(?:FROM|UPDATE|INTO|JOIN)\\s+(" + withBusiness.concat(["sched_item", "sched_group", "sched_log", "sched_account", "sched_rhythm_slot", "sched_setting", "sched_youtube_plan", "sched_youtube_post"]).join("|") + ")\\b", "i");
    let checked = 0;
    for (const f of files) {
        const text = read("worker/" + f);
        // every SQL text: a prepare( call with its string pieces, and the string pieces of statements built over several lines
        // every prepare( call: its whole argument (up to the closing parenthesis, strings skipped), then the SQL pieces inside it
        let at = 0;
        for (;;) {
            const start = text.indexOf("prepare(", at);
            if (start === -1) { break; }
            let i = start + 8, depth = 1, quote = "";
            while (i < text.length && depth > 0) {
                const ch = text[i];
                if (quote) { if (ch === "\\") { i++; } else if (ch === quote) { quote = ""; } }
                else if (ch === '"' || ch === "'" || ch === "`") { quote = ch; }
                else if (ch === "(") { depth++; } else if (ch === ")") { depth--; }
                i++;
            }
            const arg = text.slice(start + 8, i - 1);
            at = i;
            const sql = Array.from(arg.matchAll(/"((?:[^"\\]|\\.)*)"|`([^`]*)`|'((?:[^'\\]|\\.)*)'/g)).map((x) => x[1] || x[2] || x[3] || "").join(" ");
            if (!tableRe.test(sql)) { continue; }
            checked++;
            if (/business_id/.test(sql)) { continue; }
            if (ALLOWED.some((a) => sql.indexOf(a) !== -1)) { continue; }
            // a statement put together from a list of conditions built just above it (where.push ...): the list must name business_id
            const dynamic = /\+\s*[A-Za-z_(]/.test(arg.replace(/"(?:[^"\\]|\\.)*"|`[^`]*`|'(?:[^'\\]|\\.)*'/g, '""'));
            if (dynamic && /(?:where|stmts?|cond|sub)\s*=\s*[^;]*business_id/i.test(text.slice(Math.max(0, start - 2500), start))) { continue; }
            bare.push(f + ": " + sql.slice(0, 110));
        }
    }
    t("every statement on a social table in worker/social-*.mjs names business_id (" + checked + " statements read; the short allowlist is in this test)", bare, []);
    t("the erase list covers every social table that has a business_id, and follows the deletion registry", await (async () => {
        const { SOCIAL_ERASE_TABLES, socialTablesOf } = await import("../worker/social-erase.mjs");
        const reg = JSON.parse(read("data/deletion-registry-v1.json")).tables;
        return [withBusiness.filter((n) => !SOCIAL_ERASE_TABLES.includes(n)), SOCIAL_ERASE_TABLES.filter((n) => !socialTablesOf(reg).includes(n)), socialTablesOf(reg).filter((n) => !SOCIAL_ERASE_TABLES.includes(n)), Array.from(made).filter((n) => !reg[n])];
    })(), [[], [], [], []]);
}

// ============ nothing of Apex, and no token, ever reached a client or a log ============================================
{
    const all = seen.join("\n");
    t("no client response holds an Apex id, name, text, number or file name (" + seen.length + " answers scanned)", ["APEXSECRET", "apexsecrethandle", "apx-conv", "apx-msg", "apx-com", "apx-men", "apx-tpl", "apx-note", "apx-collab", "apx-slot", "424242", "apex-instagram", "apex-facebook", "apex-youtube", "rafa@x.test", "alice@x.test", "nicole@x.test", "social-media/apex"].filter((s) => all.includes(s)), []);
    const shapes = [/EAA[A-Za-z0-9]{6,}/, /sealed:/, /access_token["']?\s*[:=]\s*["']?[A-Za-z0-9]/, new RegExp(CLIENT_TOKEN), new RegExp(B_TOKEN), new RegExp(APP_SECRET), /PUBLISH-TOKEN-FAKE|READ-TOKEN-FAKE|INBOX-TOKEN-FAKE|PAGE-TOKEN-FAKE|LINK-SECRET-FAKE/];
    t("no client response holds a token shape", shapes.filter((re) => re.test(all)).map(String), []);
    t("no log line holds a token shape or a customer's words", [shapes.filter((re) => logged.some((l) => re.test(l))).map(String), logged.filter((l) => /CLIENTSECRET|APEXSECRET/.test(l))], [[], []]);
}
finish();
