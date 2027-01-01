// GUARD WINDOW (the filming commit): while Nicole films the Meta App Review videos with Apex's own Facebook Page and Instagram,
// the client side may connect Apex's own four account ids, and the same Page event is stored for both doors. Fake Meta, in memory
// SQLite, no network, no real token. The revert of the filming commit removes the code these tests check AND this file.
//   node scripts/test-social-guard-window.mjs
import { createHmac } from "node:crypto";
import { t, finish, rows } from "./social-scheduler-test-kit.mjs";
import { makeClientEnv, clientPlatform, connectClient, portal, portalDeps, CLIENT, CLIENT_B, CLIENT_PAGE, CLIENT_IG, CLIENT_TOKEN, APP_SECRET, T0 } from "./social-client-test-kit.mjs";
import { socialMetaCallback, APEX_OWN_ACCOUNT_IDS } from "../worker/social-connect.mjs";
import { inboxWebhookPost, inboxIngest, stripCopySuffix, CLIENT_COPY_SUFFIX } from "../worker/social-inbox.mjs";
import { fakeMeta, USER_LONG } from "./social-client-meta-kit.mjs";

const [APEX_PAGE_PT, APEX_PAGE_EN, APEX_IG_PT, APEX_IG_EN] = APEX_OWN_ACCOUNT_IDS;
const ENV = { SOCIAL_CLIENT_META_APP_ID: "2636167286809966", SOCIAL_CLIENT_META_APP_SECRET: "CLIENT-APP-SECRET-FAKE-11", SOCIAL_CLIENT_META_LOGIN_CONFIG_ID: "1011142448441380", SOCIAL_CLIENT_META_INSTAGRAM_LOGIN_CONFIG_ID: "2276092846621322" };
const APP = { id: ENV.SOCIAL_CLIENT_META_APP_ID, secret: ENV.SOCIAL_CLIENT_META_APP_SECRET };
const CB = { clientBusinesses: [CLIENT, CLIENT_B] };

// The test database holds Apex's four rows with the test ids; this puts the REAL four public ids on them, as the live table has.
function withApexIds(env) {
    env.raw.exec("UPDATE social_connection SET account_id = '" + APEX_PAGE_PT + "', page_id = NULL WHERE id = 'apex-facebook-pt'");
    env.raw.exec("UPDATE social_connection SET account_id = '" + APEX_PAGE_EN + "', page_id = NULL WHERE id = 'apex-facebook-en'");
    env.raw.exec("UPDATE social_connection SET account_id = '" + APEX_IG_PT + "', page_id = '" + APEX_PAGE_PT + "' WHERE id = 'apex-instagram-pt'");
    env.raw.exec("UPDATE social_connection SET account_id = '" + APEX_IG_EN + "', page_id = '" + APEX_PAGE_EN + "' WHERE id = 'apex-instagram-en'");
    return env;
}
const apexRows = (env) => JSON.stringify(rows(env, "SELECT * FROM social_connection WHERE business_id = 'apex' ORDER BY id"));
const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: () => null } });

// Facebook path: the Facebook login lists exactly `list` (Pages with an optional linked Instagram account).
function fbMeta(env, list) {
    const p = fakeMeta(env, APP); const inner = p.deps.fetch;
    p.deps.fetch = async (url, init) => {
        const u = new URL(url); const path = u.pathname.replace(/^\/v\d+\.\d+/, "");
        const auth = init && init.headers && init.headers.Authorization;
        if (u.hostname === "graph.facebook.com" && path === "/me/accounts" && auth === "Bearer " + USER_LONG) { return reply({ data: list.map((x) => ({ id: x.id, name: x.name, access_token: CLIENT_TOKEN, tasks: ["MANAGE"], instagram_business_account: x.ig ? { id: x.ig, username: "apexfake" } : undefined })) }); }
        if (u.hostname === "graph.facebook.com" && /^\/\d+$/.test(path) && /instagram_business_account/.test(u.searchParams.get("fields") || "") && auth === "Bearer " + CLIENT_TOKEN) {
            const x = list.find((y) => "/" + y.id === path);
            return x && x.ig ? reply({ id: x.id, instagram_business_account: { id: x.ig, username: "apexfake" } }) : reply({ id: path.slice(1) });
        }
        return await inner(url, init);
    };
    return p;
}
async function fbConnect(env, p, who) {
    const w = who || "client:test";
    const s = await portal(env, p, w, "POST", "/api/portal/social/connect/start", { body: {}, deps: CB });
    const state = new URL(s.json.url).searchParams.get("state");
    const res = await socialMetaCallback(new Request("https://apex-api.farfromtimnah.workers.dev/api/social/meta/callback?" + new URLSearchParams({ code: "GOODCODE", state }).toString()), env, portalDeps(env, p));
    const pending = new URL(res.headers.get("Location")).searchParams.get("social_connect");
    const pages = await portal(env, p, w, "GET", "/api/portal/social/connect/pages", { query: { pending }, deps: CB });
    const pick = await portal(env, p, w, "POST", "/api/portal/social/connect/pick", { body: { pending, page: pages.json.pages[0].id }, deps: CB });
    return { pick, pages };
}

// Instagram only path: a system user token that is assigned `ig`.
const SYS_TOKEN = "SYSTEM-USER-TOKEN-FAKE-77";
function igMeta(env, ig) {
    const p = fakeMeta(env, APP); const inner = p.deps.fetch;
    p.deps.fetch = async (url, init) => {
        const u = new URL(url); const path = u.pathname.replace(/^\/v\d+\.\d+/, "");
        if (path === "/oauth/access_token") { const params = Object.fromEntries(new URLSearchParams(init.body)); if (params.code === "IGCODE") { return reply({ access_token: SYS_TOKEN }); } }
        const auth = init && init.headers && init.headers.Authorization;
        if (auth === "Bearer " + SYS_TOKEN) {
            if (path === "/me") { return reply({ id: "20000000000000002" }); }
            if (path === "/me/permissions") { return reply({ data: ["instagram_basic", "instagram_content_publish", "instagram_manage_comments", "instagram_manage_insights", "instagram_manage_messages"].map((x) => ({ permission: x, status: "granted" })) }); }
            if (path === "/me/assigned_instagram_accounts") { return reply({ data: ig }); }
            return reply({ error: { code: 100 } }, 400);
        }
        return await inner(url, init);
    };
    return p;
}
async function igConnect(env, p) {
    const s = await portal(env, p, "client:test", "POST", "/api/portal/social/connect/start", { body: { kind: "instagram" }, deps: CB });
    const state = new URL(s.json.url).searchParams.get("state");
    const cb = await socialMetaCallback(new Request("https://apex-api.farfromtimnah.workers.dev/api/social/meta/callback?" + new URLSearchParams({ code: "IGCODE", state }).toString()), env, portalDeps(env, p));
    const pending = new URL(cb.headers.get("Location")).searchParams.get("social_connect");
    const pages = await portal(env, p, "client:test", "GET", "/api/portal/social/connect/pages", { query: { pending }, deps: CB });
    return await portal(env, p, "client:test", "POST", "/api/portal/social/connect/pick", { body: { pending, page: pages.json.pages[0].id }, deps: CB });
}
const mine = (env, biz) => rows(env, "SELECT id, network, account_id, page_id, state FROM social_connection WHERE business_id = ? ORDER BY id", biz);

// ============ 1. Facebook path: the guard is lifted for the four Apex ids ======================================================
for (const [name, page, ig] of [["Page PT with its Instagram", APEX_PAGE_PT, APEX_IG_PT], ["Page EN with its Instagram", APEX_PAGE_EN, APEX_IG_EN], ["Page PT alone", APEX_PAGE_PT, null], ["Page EN alone", APEX_PAGE_EN, null]]) {
    const env = withApexIds(makeClientEnv(ENV)); const p = fbMeta(env, [{ id: page, name: "Apex " + name, ig }]);
    const before = apexRows(env);
    const r = await fbConnect(env, p);
    t("Facebook path, " + name + ": the client connects Apex's own account (200), Apex's own rows are not touched",
        [r.pick.status, mine(env, CLIENT).map((x) => x.network + ":" + x.account_id + ":" + x.state).filter((x) => !/not_connected/.test(x)), apexRows(env) === before],
        [200, ig ? ["facebook:" + page + ":connected", "instagram:" + ig + ":connected"] : ["facebook:" + page + ":connected"], true]);
}
{
    const env = withApexIds(makeClientEnv(ENV)); const p = fbMeta(env, [{ id: APEX_PAGE_PT, name: "Apex Page", ig: APEX_IG_PT }]);
    const r = await fbConnect(env, p);
    t("both Apex ids are held by the client AND by the business apex now (two holders, one each)", rows(env, "SELECT business_id b, COUNT(*) n FROM social_connection WHERE account_id IN ('" + APEX_PAGE_PT + "','" + APEX_IG_PT + "') GROUP BY business_id ORDER BY business_id"), [{ b: "apex", n: 2 }, { b: CLIENT, n: 2 }]);
    t("the pick subscribed the client's copy of the Page (the client app's own entry)", p.graph.some((g) => g.method === "POST" && g.path === "/" + APEX_PAGE_PT + "/subscribed_apps"), true);
}

// ============ 2. Another business's account is still refused ===================================================================
for (const [name, held, page, ig] of [["Apex Page held by client B", APEX_PAGE_PT, APEX_PAGE_PT, null], ["Apex Instagram held by client B", APEX_IG_PT, APEX_PAGE_PT, APEX_IG_PT]]) {
    const env = withApexIds(makeClientEnv(ENV)); const p = fbMeta(env, [{ id: page, name: "Apex", ig }]);
    connectClient(env, CLIENT_B, { page: held === APEX_IG_PT ? "4444444444444444" : held, ig: held === APEX_IG_PT ? held : "17841400000000044" });
    const r = await fbConnect(env, p);
    t("Facebook path, " + name + ": still refused with 409, nothing stored for the test client", [r.pick.status, mine(env, CLIENT).length], [409, 0]);
}
{
    const env = withApexIds(makeClientEnv(ENV)); const p = igMeta(env, [{ id: APEX_IG_PT, username: "apexfake" }]);
    connectClient(env, CLIENT_B, { page: "4444444444444444", ig: APEX_IG_PT });
    const r = await igConnect(env, p);
    t("Instagram only path, Apex Instagram held by client B: still refused with 409", [r.status, mine(env, CLIENT).length], [409, 0]);
}

// ============ 3. A non Apex account behaves exactly as before ====================================================================
{
    // held by the business apex (not one of the four ids): refused
    const env = withApexIds(makeClientEnv(ENV));
    env.raw.exec("UPDATE social_connection SET account_id = '5555555555555555' WHERE id = 'apex-facebook-en'");
    const p = fbMeta(env, [{ id: "5555555555555555", name: "Other Page held by apex", ig: null }]);
    const r = await fbConnect(env, p);
    t("a non Apex account that the business apex holds is still refused (409), nothing stored", [r.pick.status, mine(env, CLIENT).length], [409, 0]);
}
{
    // held by client B: refused
    const env = withApexIds(makeClientEnv(ENV)); connectClient(env, CLIENT_B, {});
    const p = fbMeta(env, [{ id: CLIENT_PAGE, name: "Taken", ig: CLIENT_IG }]);
    const r = await fbConnect(env, p);
    t("a non Apex account that another client holds is still refused (409)", [r.pick.status, mine(env, CLIENT).length], [409, 0]);
}
{
    // free: accepted
    const env = withApexIds(makeClientEnv(ENV)); const p = fbMeta(env, [{ id: CLIENT_PAGE, name: "Free Page", ig: CLIENT_IG }]);
    const r = await fbConnect(env, p);
    t("a free non Apex Page and Instagram account connect as always (200)", [r.pick.status, mine(env, CLIENT).filter((x) => x.state === "connected").map((x) => x.account_id).sort()], [200, [CLIENT_PAGE, CLIENT_IG].sort()]);
    const env2 = withApexIds(makeClientEnv(ENV)); const p2 = fbMeta(env2, [{ id: CLIENT_PAGE, name: "Mixed", ig: APEX_IG_PT }]);
    connectClient(env2, CLIENT_B, { page: CLIENT_PAGE, ig: "17841400000000044" });
    const r2 = await fbConnect(env2, p2);
    t("a Page held by another client is refused even when its Instagram id is one of Apex's four (ids are checked one by one)", [r2.pick.status, mine(env2, CLIENT).length], [409, 0]);
}
{
    const env = withApexIds(makeClientEnv(ENV)); const p = igMeta(env, [{ id: "17841499999999901", username: "lonelyigshop" }]);
    const r = await igConnect(env, p);
    t("Instagram only path, a free non Apex account connects as always (200)", [r.status, mine(env, CLIENT).map((x) => x.account_id)].join("|"), "200|17841499999999901");
    const envA = withApexIds(makeClientEnv(ENV)); const pA = igMeta(envA, [{ id: APEX_IG_PT, username: "apexfake" }]);
    const before = apexRows(envA);
    const a = await igConnect(envA, pA);
    t("Instagram only path: Apex's own Instagram account is taken (200), Apex's rows not touched", [a.status, mine(envA, CLIENT).map((x) => x.account_id + ":" + x.page_id), apexRows(envA) === before], [200, [APEX_IG_PT + ":null"], true]);
}

// ============ 4. The same Page event reaches both doors ==============================================================================
const sign = (secret, body) => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
const bodyOf = (object, entryId, messaging, changes) => JSON.stringify({ object, entry: [Object.assign({ id: entryId, time: 1 }, messaging ? { messaging } : {}, changes ? { changes } : {})] });
const adminDoor = async (env, p, body) => { const w = []; const r = await inboxWebhookPost(new Request("https://x/api/social/meta/webhook", { method: "POST", headers: { "X-Hub-Signature-256": sign(APP_SECRET, body) }, body }), env, { waitUntil: (x) => w.push(x) }, p.deps); await Promise.all(w); return r.status; };
const clientDoor = async (env, p, body) => { const w = []; const r = await inboxIngest(env, { waitUntil: (x) => w.push(x) }, p.deps, new TextEncoder().encode(body), { clientOnly: true }); await Promise.all(w); return r.status; };
const dm = (from, to, mid, text, extra) => ({ sender: { id: from }, recipient: { id: to }, timestamp: T0, message: Object.assign({ mid, text }, extra || {}) });
// the fake Meta answers "who is this Page token" with Apex's Page (the client's copy of Apex's Page holds a Page token of that Page)
const asApexPage = (p) => { const inner = p.deps.fetch; p.deps.fetch = async (url, init) => { const u = new URL(url); if (u.hostname === "graph.facebook.com" && u.pathname.replace(/^\/v\d+\.\d+/, "") === "/me" && init && init.headers && init.headers.Authorization === "Bearer " + CLIENT_TOKEN) { return reply({ id: APEX_PAGE_PT }); } return await inner(url, init); }; return p; };
const msgs = (env) => rows(env, "SELECT business_id b, mid, direction, text FROM social_inbox_message ORDER BY business_id, mid");
const events = (env) => rows(env, "SELECT business_id b, mid FROM social_inbox_event ORDER BY business_id, mid");

for (const order of ["admin first", "client first"]) {
    const env = withApexIds(makeClientEnv(ENV)); const p = clientPlatform(env);
    // the test client holds Apex's Page and Instagram (the guard window): the same rows a real connect leaves
    connectClient(env, CLIENT, { page: APEX_PAGE_PT, ig: APEX_IG_PT });
    const M = "m_GUARD_WINDOW_1";
    const body = bodyOf("page", APEX_PAGE_PT, [dm("5001", APEX_PAGE_PT, M, "hello apex page")]);
    const doors = order === "admin first" ? [adminDoor, clientDoor] : [clientDoor, adminDoor];
    const s1 = await doors[0](env, p, body), s2 = await doors[1](env, p, body);
    t("(" + order + ") both doors answer 200", [s1, s2], [200, 200]);
    t("(" + order + ") the same message id is stored for BOTH businesses: the plain id for apex, the copy id for the client",
        msgs(env).map((m) => m.b + "|" + m.mid + "|" + m.direction + "|" + m.text), ["apex|" + M + "|inbound|hello apex page", CLIENT + "|" + M + CLIENT_COPY_SUFFIX + "|inbound|hello apex page"]);
    t("(" + order + ") the events are stored for both businesses, the apex one under the plain id", events(env), [{ b: "apex", mid: M }, { b: CLIENT, mid: M + CLIENT_COPY_SUFFIX }]);
    t("(" + order + ") admin reads are unchanged: one apex conversation, unread 1, one apex thread row, the client has its own thread",
        [rows(env, "SELECT business_id b, unread_count u FROM social_inbox_conversation ORDER BY business_id")], [[{ b: "apex", u: 1 }, { b: CLIENT, u: 1 }]]);
    // a Meta retry of the same delivery changes nothing
    await clientDoor(env, p, body); await adminDoor(env, p, body);
    t("(" + order + ") a repeat of the same delivery adds no message and no event", [msgs(env).length, events(env).length], [2, 2]);
    // the client sees it in its own inbox
    const list = await portal(env, p, "client:test", "GET", "/api/portal/social/inbox", { deps: CB });
    t("(" + order + ") the client's inbox shows the message", [list.status, (list.json.conversations || []).length, /hello apex page/.test(list.text)], [200, 1, true]);
    const cc = rows(env, "SELECT id FROM social_inbox_conversation WHERE business_id = ?", CLIENT)[0].id;
    t("(" + order + ") the client's copy rings nobody: every push is for Apex's own conversation, none for the client's", [p.pushes.length > 0, p.pushes.every((x) => String(x.payload.tag).indexOf("apex-inbox-") === 0 && x.payload.tag !== "apex-inbox-" + cc)], [true, true]);
}
{
    // only what a client door may copy: an echo, a reaction, a read, an edit and a comment of Apex's own Page are NOT copied; nothing is stored for a client that holds no Apex id
    const env = withApexIds(makeClientEnv(ENV)); const p = clientPlatform(env);
    connectClient(env, CLIENT, { page: APEX_PAGE_PT, ig: APEX_IG_PT });
    await clientDoor(env, p, bodyOf("page", APEX_PAGE_PT, [dm(APEX_PAGE_PT, "5001", "m_ECHO_1", "staff reply", { is_echo: true })]));
    await clientDoor(env, p, bodyOf("page", APEX_PAGE_PT, null, [{ field: "feed", value: { item: "comment", verb: "add", comment_id: "1562930483567031_777", post_id: "1562930483567031_888", from: { id: "5002", name: "Somebody" }, message: "nice", created_time: 1 } }]));
    await clientDoor(env, p, JSON.stringify({ object: "page", entry: [{ id: APEX_PAGE_PT, time: 1, messaging: [{ sender: { id: "5001" }, recipient: { id: APEX_PAGE_PT }, timestamp: T0, read: { mid: "m_X_1" } }] }] }));
    t("an echo and a read receipt of Apex's own Page through the client door store nothing; the comment is stored for the client under its real id (per business ids)", [rows(env, "SELECT COUNT(*) n FROM social_inbox_event")[0].n, rows(env, "SELECT COUNT(*) n FROM social_inbox_message")[0].n, rows(env, "SELECT business_id b, comment_id c FROM social_inbox_comment")], [1, 0, [{ b: CLIENT, c: "1562930483567031_777" }]]);
    // the admin door still stores the comment for apex with the plain comment id (unchanged)
    await adminDoor(env, p, bodyOf("page", APEX_PAGE_PT, null, [{ field: "feed", value: { item: "comment", verb: "add", comment_id: "1562930483567031_777", post_id: "1562930483567031_888", from: { id: "5002", name: "Somebody" }, message: "nice", created_time: 1 } }]));
    t("the admin door stores the same comment for apex under the plain id, as before, next to the client's copy", rows(env, "SELECT business_id b, comment_id c FROM social_inbox_comment ORDER BY business_id"), [{ b: "apex", c: "1562930483567031_777" }, { b: CLIENT, c: "1562930483567031_777" }]);
}
{
    // a non Apex client account: the event goes to that client through the client door with the plain id, exactly as before
    const env = withApexIds(makeClientEnv(ENV)); const p = clientPlatform(env);
    connectClient(env, CLIENT, {});
    await clientDoor(env, p, bodyOf("instagram", CLIENT_IG, [dm("5001", CLIENT_IG, "m_PLAIN_1", "hello client")]));
    t("a non Apex client account keeps the plain message id through the client door (no copy suffix)", msgs(env).map((m) => m.b + "|" + m.mid), [CLIENT + "|m_PLAIN_1"]);
    // Apex's own events stay with apex at the admin door even when the client holds the account too
    await adminDoor(env, p, bodyOf("instagram", APEX_IG_EN, [dm("9001", APEX_IG_EN, "m_APX_1", "apex hello")]));
    t("an Apex event at the admin door goes to apex as before", msgs(env).filter((m) => m.mid === "m_APX_1").map((m) => m.b), ["apex"]);
}

// ============ 5. A reply from the client ==================================================================================================
{
    t("the copy suffix is removed only when it is really the last part", [stripCopySuffix("m_A" + CLIENT_COPY_SUFFIX), stripCopySuffix("m_A"), stripCopySuffix(CLIENT_COPY_SUFFIX + "x")], ["m_A", "m_A", CLIENT_COPY_SUFFIX + "x"]);
    const env = withApexIds(makeClientEnv(ENV)); const p = asApexPage(clientPlatform(env));
    connectClient(env, CLIENT, { page: APEX_PAGE_PT, ig: APEX_IG_PT });
    const M = "m_GUARD_WINDOW_2";
    const body = bodyOf("page", APEX_PAGE_PT, [dm("5001", APEX_PAGE_PT, M, "please answer")]);
    await adminDoor(env, p, body); await clientDoor(env, p, body);
    const conv = rows(env, "SELECT id FROM social_inbox_conversation WHERE business_id = ?", CLIENT)[0];
    const r = await portal(env, p, "client:test", "POST", "/api/portal/social/inbox/reply", { body: { conversation_id: conv.id, text: "on it", reply_to_mid: M + CLIENT_COPY_SUFFIX }, deps: CB });
    const sent = p.sent[p.sent.length - 1];
    t("the client replies to the copy: Meta is sent the PLAIN message id to quote, the recipient is the customer", [r.status, sent && sent.recipient.id, sent && sent.message.reply_to && sent.message.reply_to.mid], [200, "5001", M]);
    t("the client's reply is stored as sent for the client only", rows(env, "SELECT business_id b, direction d, status s FROM social_inbox_message WHERE direction = 'out' ORDER BY business_id"), [{ b: CLIENT, d: "out", s: "sent" }]);
    // the echo of that reply arrives at the admin door (Apex's own Page): apex gets its own echo row or none, the client never gets a duplicate
    const sentMid = rows(env, "SELECT mid FROM social_inbox_message WHERE direction = 'out'")[0].mid;
    const echo = bodyOf("page", APEX_PAGE_PT, [dm(APEX_PAGE_PT, "5001", sentMid, "on it", { is_echo: true })]);
    const plain = sentMid.replace(/:cl$/, "");
    const echo2 = bodyOf("page", APEX_PAGE_PT, [dm(APEX_PAGE_PT, "5001", plain, "on it", { is_echo: true })]);
    const s1 = await adminDoor(env, p, echo2), s2 = await clientDoor(env, p, echo2);
    t("after the echo, apex has its own row under the plain id", rows(env, "SELECT business_id b FROM social_inbox_message WHERE mid = ?", plain).map((x) => x.b), ["apex"]);
    t("the client's sent row holds the copy id", sentMid.endsWith(CLIENT_COPY_SUFFIX), true);
    t("the echo of the client's reply, through both doors: both answer 200 and the client thread has no duplicate of its own reply", [s1, s2, rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE business_id = ? AND direction IN ('out','echo')", CLIENT)[0].n], [200, 200, 1]);
}
{
    // a reply whose Meta message id is already held by another business (Apex's echo came first): the row is marked sent and keeps its own id, nothing throws
    const env = withApexIds(makeClientEnv(ENV)); const p = asApexPage(clientPlatform(env));
    connectClient(env, CLIENT, { page: APEX_PAGE_PT, ig: APEX_IG_PT });
    const M = "m_GUARD_WINDOW_3";
    await adminDoor(env, p, bodyOf("page", APEX_PAGE_PT, [dm("5001", APEX_PAGE_PT, M, "question")]));
    await clientDoor(env, p, bodyOf("page", APEX_PAGE_PT, [dm("5001", APEX_PAGE_PT, M, "question")]));
    const nextMid = "m_client_" + (p.sent.length + 1);
    env.raw.prepare("INSERT INTO social_inbox_conversation (id, business_id, connection_id, network, customer_key, status, created_at) VALUES ('apx-c', 'apex', 'apex-facebook-pt', 'facebook', '5009', 'open', ?)").run(new Date(T0).toISOString());
    env.raw.prepare("INSERT INTO social_inbox_message (id, business_id, conversation_id, mid, direction, text, status, created_at, stored_at) VALUES ('apx-m', 'apex', 'apx-c', ?, 'echo', 'x', 'sent', ?, ?)").run(nextMid, new Date(T0).toISOString(), new Date(T0).toISOString());
    const conv = rows(env, "SELECT id FROM social_inbox_conversation WHERE business_id = ?", CLIENT)[0];
    const r = await portal(env, p, "client:test", "POST", "/api/portal/social/inbox/reply", { body: { conversation_id: conv.id, text: "thanks" }, deps: CB });
    t("a reply whose Meta message id another business already holds is sent and marked sent (no UNIQUE error)", [r.status, rows(env, "SELECT status s FROM social_inbox_message WHERE business_id = ? AND direction = 'out'", CLIENT).map((x) => x.s)], [200, ["sent"]]);
}

finish();
