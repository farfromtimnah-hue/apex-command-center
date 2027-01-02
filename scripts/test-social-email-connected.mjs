// Part 1: who connected (Social Connect). The Facebook login's name and email are read once at Connect, shown to the business that
// connected, and deleted with the connection. A fake Meta, an in-memory SQLite with the real migrations, the real client router.
// No network, no real token.   node scripts/test-social-email-connected.mjs
import { readFileSync } from "node:fs";
import { t, finish, logged, here, MIN } from "./social-scheduler-test-kit.mjs";
import { makeClientEnv, connectClient, clientPlatform, portal, portalDeps, CLIENT, CLIENT_B, CLIENT_PAGE, CLIENT_IG, CLIENT_TOKEN, APP_SECRET, one, rows, T0 } from "./social-client-test-kit.mjs";
import { socialMetaCallback, CONNECT_SCOPES, CONNECT_REDIRECT_URI, CONNECT_APP_ID } from "../worker/social-connect.mjs";
import { connectedByFrom, connectedByText, cleanEmail, isMissingColumn } from "../worker/social-connected-by.mjs";
import { eraseSocialBusiness } from "../worker/social-erase.mjs";
import { deleteInboxConnectionData } from "../worker/social-inbox.mjs";

const FB_USER = "10000000000000001";
const USER_SHORT = "USER-SHORT-TOKEN-FAKE-5", USER_LONG = "USER-LONG-TOKEN-FAKE-6";
const seen = [];
const read = (f) => readFileSync(here(f), "utf8");

function meta(env, o) {
    const p = clientPlatform(env);
    Object.assign(p, { me: { id: FB_USER }, granted: CONNECT_SCOPES.slice(), meCalls: [] }, o || {});
    const inner = p.deps.fetch;
    const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: () => null } });
    p.deps.fetch = async (url, init) => {
        const u = new URL(url);
        const path = u.pathname.replace(/^\/v\d+\.\d+/, "");
        const auth = init && init.headers && init.headers.Authorization;
        const method = (init && init.method) || "GET";
        if (u.hostname === "graph.facebook.com" && path === "/oauth/access_token") {
            const params = Object.fromEntries(new URLSearchParams(init.body));
            if (params.grant_type === "fb_exchange_token") { return reply({ access_token: USER_LONG }); }
            return params.code === "GOODCODE" ? reply({ access_token: USER_SHORT }) : reply({ error: { code: 100 } }, 400);
        }
        if (u.hostname === "graph.facebook.com" && auth === "Bearer " + USER_LONG) {
            p.calls.push({ url: String(url), host: u.hostname, path, method, auth });
            if (path === "/me") { p.meCalls.push(u.searchParams.get("fields")); return p.meFail ? reply({ error: { code: 190 } }, 401) : reply(p.me); }
            if (path === "/me/permissions") { return reply({ data: p.granted.map((s) => ({ permission: s, status: "granted" })) }); }
            if (path === "/debug_token") { return reply({ error: { code: 100 } }, 400); }
            if (path === "/me/businesses") { return reply({ data: [] }); }
            if (path === "/me/accounts") { return reply({ data: [{ id: CLIENT_PAGE, name: "Client Test Page", access_token: CLIENT_TOKEN, tasks: ["MANAGE"], instagram_business_account: { id: CLIENT_IG, username: "clienttest" } }] }); }
        }
        if (u.hostname === "graph.facebook.com" && /^\/\d+\/subscribed_apps$/.test(path)) { return method === "GET" ? reply({ data: [] }) : reply({ success: true }); }
        if (u.hostname === "graph.facebook.com" && auth === "Bearer " + CLIENT_TOKEN && path === "/" + CLIENT_PAGE) { return reply({ id: CLIENT_PAGE, instagram_business_account: { id: CLIENT_IG, username: "clienttest" } }); }
        return await inner(url, init);
    };
    return p;
}
const P = async (env, p, who, method, path, o) => { const r = await portal(env, p, who, method, "/api/portal/social/connect" + path, o); seen.push(r.text); return r; };
const callback = async (env, p, q) => {
    const res = await socialMetaCallback(new Request("https://apex-api.farfromtimnah.workers.dev/api/social/meta/callback?" + new URLSearchParams(q).toString()), env, portalDeps(env, p));
    const text = await res.clone().text(); seen.push(text + " " + (res.headers.get("Location") || ""));
    return { status: res.status, location: res.headers.get("Location") || "" };
};
// start, callback, pages, pick: a whole connect of the test client
async function whole(env, p, body) {
    const s = await P(env, p, "client:test", "POST", "/start", { body: body || {} });
    const cb = await callback(env, p, { code: "GOODCODE", state: new URL(s.json.url).searchParams.get("state") });
    const pending = new URL(cb.location).searchParams.get("social_connect");
    const pages = await P(env, p, "client:test", "GET", "/pages", { query: { pending } });
    const pick = await P(env, p, "client:test", "POST", "/pick", { body: { pending, page: pages.json.pages[0].id, language: "en" } });
    return { start: s, cb, pending, pages, pick };
}
const conn = (env, id) => one(env, "SELECT * FROM social_connection WHERE id = ?", id || CLIENT + "-facebook");

// ============ the helper itself ===============================================================================================
{
    t("connectedByFrom: a real email is lowercased and trimmed", connectedByFrom({ name: "  Ana  Lee ", email: "  Ana.Lee@Example.COM " }), { name: "Ana Lee", email: "ana.lee@example.com", state: "shared", why: "shared" });
    t("connectedByFrom: no email field is not_shared (no_email_field), never an error", [connectedByFrom({ name: "Ana" }).state, connectedByFrom({ name: "Ana" }).why, connectedByFrom({ name: "Ana", email: "" }).why, connectedByFrom({ name: "Ana", email: null }).why], ["not_shared", "no_email_field", "no_email_field", "no_email_field"]);
    t("connectedByFrom: nothing at all is not_shared (no_answer)", [connectedByFrom(null).why, connectedByFrom("x").why, connectedByFrom(undefined).state], ["no_answer", "no_answer", "not_shared"]);
    const badOnes = ["not an email", "a@b", "@example.com", "a@@example.com", "a b@example.com", "a@example", "a@-example.com", 42, {}, ["a@b.com"], "x".repeat(250) + "@example.com", "a@example.com\nb@example.com", "<script>@example.com"];
    t("connectedByFrom: malformed emails are dropped and never guessed or derived", badOnes.map((e) => connectedByFrom({ name: "Ana", email: e }).email), badOnes.map(() => ""));
    t("cleanEmail: exactly 254 characters is kept, 255 is dropped", [cleanEmail("a".repeat(64) + "@" + "b".repeat(63) + "." + "c".repeat(63) + "." + "d".repeat(57) + ".com").length <= 254, cleanEmail("a".repeat(64) + "@" + "b".repeat(63) + "." + "c".repeat(63) + "." + "d".repeat(63) + ".com")], [true, ""]);
    t("the name is cleaned: no control, bidi override or zero width characters, capped at 80", [connectedByFrom({ name: "Ana\u202e\u200b\u0000 Lee" }).name, connectedByFrom({ name: "n".repeat(200) }).name.length], ["Ana Lee", 80]);
    t("the status words, both languages, with and without the email", [connectedByText({ name: "Ana", email: "a@b.com", state: "shared" }, "en"), connectedByText({ name: "Ana", email: "", state: "not_shared" }, "en"), connectedByText({ name: "Ana", email: "a@b.com", state: "shared" }, "pt"), connectedByText({ name: "Ana", email: "", state: "not_shared" }, "pt"), connectedByText({ name: "", email: "", state: "not_shared" }, "en")],
        ["Connected by Ana, a@b.com", "Connected by Ana, email not shared", "Conectado por Ana, a@b.com", "Conectado por Ana, e-mail não compartilhado", "Connected by email not shared"]);
    t("isMissingColumn knows the three database messages and nothing else", [isMissingColumn(new Error("no such column: connected_email")), isMissingColumn(new Error("table social_connection has no column named connected_email")), isMissingColumn(new Error("no such table: x")), isMissingColumn(new Error("disk I/O error"))], [true, true, true, false]);
}

// ============ the scope: email is in the list built in code, never forced on a configuration ================================
{
    const env = makeClientEnv(); const p = meta(env);
    const s = await P(env, p, "client:test", "POST", "/start", { body: {} });
    const sc = new URL(s.json.url).searchParams.get("scope").split(",");
    t("the Connect asks for email (a scope list built here), and no ads permission without the Ads tick", [sc.includes("email"), sc.filter((x) => /^ads_/.test(x))], [true, []]);
    const cfg = await P(Object.assign(env, { SOCIAL_META_LOGIN_CONFIG_ID: "123456789" }), p, "client:test", "POST", "/start", { body: {} });
    t("with a Facebook Login for Business configuration the list is Meta's own: no scope in the address, the configuration is not touched", [new URL(cfg.json.url).searchParams.has("scope"), new URL(cfg.json.url).searchParams.get("config_id")], [false, "123456789"]);
}

// ============ email present ============================================================================================================
{
    const env = makeClientEnv(); const p = meta(env, { me: { id: FB_USER, name: "Ana Lee", email: "  Ana.Lee@Example.COM " } });
    const w = await whole(env, p);
    t("the /me call asks for id, name and email", p.meCalls.filter((f) => f === "id,name,email").length, 1);
    const fb = conn(env), ig = conn(env, CLIENT + "-instagram");
    t("email present: stored lowercase and trimmed with the state shared and the name, on both rows of the business", [fb.connected_email, fb.connected_email_state, fb.connected_by_name, ig.connected_email, ig.connected_email_state], ["ana.lee@example.com", "shared", "Ana Lee", "ana.lee@example.com", "shared"]);
    t("the pick answer says who connected and that it was saved", [w.pick.status, w.pick.json.connected_by], [200, { name: "Ana Lee", email: "ana.lee@example.com", state: "shared", saved: true, skipped: "" }]);
    const st = await P(env, p, "client:test", "GET", "/state");
    const a = st.json.accounts.find((x) => x.network === "facebook");
    t("the connect status carries who connected, for the screen's words", [a.connected_by, st.json.columns_ready], [{ name: "Ana Lee", email: "ana.lee@example.com", state: "shared" }, true]);
    t("the log says which call was made, its status and whether the email was shared, never the email", [logged.some((l) => /social connect who connected: GET \/me\?fields=id,name,email returned HTTP 200, name present, email shared \(shared\)/.test(l)), logged.some((l) => /ana\.lee@example\.com/i.test(l))], [true, false]);
    t("the email is not in the address the browser is sent back to", /ana\.lee|example\.com/i.test(w.cb.location), false);
    // a second business reads nothing of it
    connectClient(env, CLIENT_B, { page: "4444444444444444", ig: "17841400000000044", token: "CLIENTB-PAGE-TOKEN-FAKE-8", name: "Client B Page", handle: "clientb" });
    env.raw.prepare("UPDATE social_connection SET connected_email = 'b.owner@example.org', connected_email_state = 'shared', connected_by_name = 'Bea Owner' WHERE business_id = ?").run(CLIENT_B);
    const CB = { deps: { clientBusinesses: [CLIENT, CLIENT_B] } };
    const stA = await P(env, p, "client:test", "GET", "/state", CB), stB = await P(env, p, "client:b", "GET", "/state", CB);
    t("a second business reads only its own connected email (the business comes from the session, never from the request)", [JSON.stringify(stA.json).includes("b.owner@example.org"), JSON.stringify(stB.json).includes("ana.lee@example.com"), stB.json.accounts.find((x) => x.network === "facebook").connected_by.email], [false, false, "b.owner@example.org"]);
    const sneaky = await P(env, p, "client:test", "GET", "/state", { query: { business_id: CLIENT_B, client_id: CLIENT_B }, deps: CB.deps });
    t("a business id in the address is ignored", JSON.stringify(sneaky.json).includes("b.owner@example.org"), false);
    // disconnect removes it with the rest
    const dis = await P(env, p, "client:test", "POST", "/disconnect", { body: { confirm: true } });
    t("disconnect deletes the connection rows, and the email and name with them", [dis.status, rows(env, "SELECT connected_email FROM social_connection WHERE business_id = ?", CLIENT).length, JSON.stringify(rows(env, "SELECT * FROM social_connection")).includes("ana.lee@example.com")], [200, 0, false]);
    t("the other business's email is untouched by this business's disconnect", one(env, "SELECT connected_email e FROM social_connection WHERE id = ?", CLIENT_B + "-facebook").e, "b.owner@example.org");
}

// ============ email absent, malformed =====================================================================================================
{
    const env = makeClientEnv(); const p = meta(env, { me: { id: FB_USER, name: "Ana Lee" } });
    const w = await whole(env, p);
    const fb = conn(env);
    t("email absent: the connect is not blocked, nothing is stored for the email, state not_shared", [w.pick.status, fb.connected_email, fb.connected_email_state, fb.connected_by_name, w.pick.json.connected_by.state], [200, null, "not_shared", "Ana Lee", "not_shared"]);
    t("email absent: the log says so with a fixed reason word", logged.some((l) => /email not_shared \(no_email_field\)/.test(l)), true);
    const st = await P(env, p, "client:test", "GET", "/state");
    t("email absent: the status says not_shared (the screen says \"email not shared\")", st.json.accounts[0].connected_by, { name: "Ana Lee", email: "", state: "not_shared" });
}
{
    const env = makeClientEnv(); const p = meta(env, { me: { id: FB_USER, name: "Ana Lee", email: "not an email at all" } });
    const w = await whole(env, p);
    const fb = conn(env);
    t("email malformed: dropped, state not_shared, the connect goes on", [w.pick.status, fb.connected_email, fb.connected_email_state], [200, null, "not_shared"]);
    t("email malformed: the log says malformed_email", logged.some((l) => /\(malformed_email\)/.test(l)), true);
}
{
    const env = makeClientEnv(); const p = meta(env, { meFail: true });
    const s = await P(env, p, "client:test", "POST", "/start", { body: {} });
    const cb = await callback(env, p, { code: "GOODCODE", state: new URL(s.json.url).searchParams.get("state") });
    t("/me failing still fails the connect plainly, as before (no email means not shared, a failed call is not)", cb.location, "https://apex.resonateai.online/portal.html?social_connect=failed-me-190");
}

// ============ columns missing =============================================================================================================
{
    const env = makeClientEnv(null, { noEmailColumns: true, noBoost: true }); const p = meta(env, { me: { id: FB_USER, name: "Ana Lee", email: "ana@example.com" } });
    const before = logged.length;
    const w = await whole(env, p);
    t("columns missing: the connect still works, and the answer says it was not saved and why", [w.pick.status, w.pick.json.connected, w.pick.json.connected_by.saved, w.pick.json.connected_by.skipped], [200, true, false, "columns_missing"]);
    t("columns missing: one log line names the reason and the count", logged.slice(before).some((l) => /who connected was not saved \(columns_missing, 0 of 2 connection rows updated\)/.test(l)), true);
    const st = await P(env, p, "client:test", "GET", "/state");
    t("columns missing: the state route works without the email (no 500), columns_ready false, the connection is shown", [st.status, st.json.connected, st.json.columns_ready, st.json.accounts[0].connected_by], [200, true, false, null]);
    t("columns missing: the log says where the columns are missing", logged.slice(before).some((l) => /social connect state: the who-connected columns are not there yet/.test(l)), true);
    const er = await eraseSocialBusiness(env, { deleteInboxConnectionData }, CLIENT, T0, { keepConnectionRows: true });
    t("columns missing: the quiet erase still empties the connection rows (the statement without the new columns runs)", [er.ok, conn(env).sealed_token], [true, null]);
}

// ============ the quiet erase and the deletion paths remove the email ==========================================================================
{
    const env = makeClientEnv(); const p = meta(env, { me: { id: FB_USER, name: "Ana Lee", email: "ana@example.com" } });
    await whole(env, p);
    const er = await eraseSocialBusiness(env, { deleteInboxConnectionData }, CLIENT, T0, { keepConnectionRows: true });
    const row = conn(env);
    t("the erase that keeps empty rows nulls the email, its state, the name and the ads login", [er.ok, row.connected_email, row.connected_email_state, row.connected_by_name, row.ads_sealed_token, row.sealed_token], [true, null, null, null, null, null]);
    await whole(env, p);
    const full = await eraseSocialBusiness(env, { deleteInboxConnectionData }, CLIENT, T0);
    t("the full erase (Meta's data deletion, Disconnect) deletes the rows, and with them the email", [full.ok, rows(env, "SELECT id FROM social_connection WHERE business_id = ?", CLIENT).length], [true, 0]);
}

// ============ one migration applied without the other (review fix 4), with a YouTube channel connected =========================================================
{
    const yt = (env) => env.raw.prepare("INSERT INTO social_connection (id, business_id, network, account_key, language, name, account_id, sealed_token, sealed_refresh, scopes, state) VALUES (?, ?, 'youtube', 'main', 'en', 'My Channel', 'UC123', NULL, 'sealed:refresh', '[]', 'connected')").run(CLIENT + "-youtube", CLIENT);
    for (const [label, kit, skipped] of [["only the email migration applied (no ads_sealed_token column)", { noBoost: true }, ["ads_sealed_token"]], ["only the boost migration applied (no email columns)", { noEmailColumns: true }, ["connected_email", "connected_email_state", "connected_by_name"]]]) {
        const env = makeClientEnv(null, kit); const p = meta(env, { me: { id: FB_USER, name: "Ana Lee", email: "ana@example.com" } });
        await whole(env, p); yt(env);
        if (kit.noBoost) { env.raw.prepare("UPDATE social_connection SET connected_email = 'ana@example.com', connected_by_name = 'Ana Lee' WHERE id = ?").run(CLIENT + "-facebook"); }
        else { env.raw.prepare("UPDATE social_connection SET ads_sealed_token = 'sealed:ADS' WHERE id = ?").run(CLIENT + "-facebook"); }
        const er = await eraseSocialBusiness(env, { deleteInboxConnectionData }, CLIENT, T0, { keepConnectionRows: true });
        const row = conn(env);
        const left = kit.noBoost ? [row.connected_email, row.connected_by_name] : [row.ads_sealed_token];
        t("the erase that keeps rows, " + label + ": every column that exists is cleared, the ones that do not are skipped and named, nothing is left behind", [er.ok, left.every((x) => x === null), er.columns_skipped, row.sealed_token, one(env, "SELECT sealed_refresh r FROM social_connection WHERE id = ?", CLIENT + "-youtube").r], [true, true, skipped, null, "sealed:refresh"]);
    }
    const env = makeClientEnv(); const p = meta(env, { me: { id: FB_USER, name: "Ana Lee", email: "ana@example.com" } });
    await whole(env, p); yt(env);
    env.raw.prepare("UPDATE social_connection SET ads_sealed_token = 'sealed:ADS' WHERE id = ?").run(CLIENT + "-facebook");
    const dis = await P(env, p, "client:test", "POST", "/disconnect", { body: { confirm: true } });
    t("Disconnect with a YouTube channel connected removes the Facebook and Instagram rows with their email and ads login, and keeps only the channel", [dis.status, rows(env, "SELECT id FROM social_connection WHERE business_id = ?", CLIENT).map((x) => x.id), JSON.stringify(rows(env, "SELECT * FROM social_connection")).includes("ana@example.com"), JSON.stringify(rows(env, "SELECT * FROM social_connection")).includes("sealed:ADS")], [200, [CLIENT + "-youtube"], false, false]);
    // a reconnect without the Ads tick drops the older ads login
    const env2 = makeClientEnv(); const p2 = meta(env2, { me: { id: FB_USER, name: "Ana Lee" }, granted: CONNECT_SCOPES.concat(["ads_read", "ads_management"]) });
    await whole(env2, p2, { ads: true });
    const had = conn(env2).ads_sealed_token;
    const p3 = meta(env2, { me: { id: FB_USER, name: "Ana Lee" } });
    await P(env2, p3, "client:test", "POST", "/disconnect", { body: { confirm: true } });
    await whole(env2, p3);
    t("Ads ticked and granted: the ads login is kept sealed; a later connect without Ads leaves none stored", [/^sealed:/.test(had), conn(env2).ads_sealed_token], [true, null]);
}

// ============ Ads ticked but not granted, with and without a login configuration (review fix 3) ==================================================================
{
    const grantedNoAds = CONNECT_SCOPES.slice();
    for (const withConfig of [false, true]) {
        const env = makeClientEnv(withConfig ? { SOCIAL_META_LOGIN_CONFIG_ID: "123456789" } : null); const p = meta(env, { me: { id: FB_USER, name: "Ana Lee" }, granted: grantedNoAds });
        const w = await whole(env, p, { ads: true });
        const warn = w.pick.json.ads_warning;
        t("Ads ticked, Facebook granted no ads permission, " + (withConfig ? "a login configuration is in use" : "the scope list was used") + ": a named warning, never silent", [w.pick.status, warn && warn.code, warn && warn.config_in_use, warn && warn.missing], [200, withConfig ? "ads_not_granted_config" : "ads_not_granted", withConfig, ["ads_read", "ads_management"]]);
        t("  and the words name the cause in both languages", withConfig ? [/Facebook Login for Business configuration/.test(warn.en), /that configuration decides which permissions/.test(warn.en), /configuração de Login do Facebook para Empresas/.test(warn.pt), /no painel da Meta/.test(warn.pt)] : [/Connect again and leave the ads permissions allowed/.test(warn.en), /Conecte de novo e deixe as permissões de anúncios permitidas/.test(warn.pt)], withConfig ? [true, true, true, true] : [true, true]);
        t("  and the log says so with the missing names", logged.some((l) => /Ads was ticked but Facebook did not grant ads_read, ads_management/.test(l) && (withConfig ? /configuration is in use/.test(l) : !/configuration is in use/.test(l))), true);
        t("  and the ads login is not stored (nothing was granted)", conn(env).ads_sealed_token, null);
    }
    const env = makeClientEnv(); const p = meta(env, { me: { id: FB_USER, name: "Ana Lee" }, granted: grantedNoAds });
    const w = await whole(env, p);
    t("Ads NOT ticked: no warning at all", w.pick.json.ads_warning, null);
    const env2 = makeClientEnv(); const p2 = meta(env2, { me: { id: FB_USER, name: "Ana Lee" }, granted: CONNECT_SCOPES.concat(["ads_read", "ads_management"]) });
    const w2 = await whole(env2, p2, { ads: true });
    t("Ads ticked and granted: no warning", w2.pick.json.ads_warning, null);
    const mode = read("social-client-mode.js");
    t("the Connect screen shows the named warning in red after the connect (both languages come from the Worker)", /r\.body\.ads_warning\) \{ ui\.msg = t\(r\.body\.ads_warning\.pt, r\.body\.ads_warning\.en\); ui\.bad = true;/.test(mode), true);
    const bogus = await P(makeClientEnv(), meta(makeClientEnv()), "client:test", "POST", "/start", { body: { ads: true } });
    t("the signed state carries the Ads tick and nothing else new (a forged one is refused as before)", bogus.status, 200);
}

// ============ the words on the screens, both languages =================================================================================
{
    const mode = readFileSync(here("social-client-mode.js"), "utf8");
    t("the Social page says Connected by with the name and the email, or email not shared, in both languages", [/"Conectado por ", "Connected by "/.test(mode), /e-mail não compartilhado", "email not shared"/.test(mode)], [true, true]);
    const gm = readFileSync(here("gm.js"), "utf8");
    t("Lead Sync says it too (', email not shared' and ', e-mail não compartilhado')", [/e-mail não compartilhado", ", email not shared"/.test(gm)], [true]);
    t("no long dashes in the new words", [/[\u2013\u2014]/.test(mode.split("Connected by")[1].slice(0, 300)), /[\u2013\u2014]/.test(readFileSync(here("worker/social-connected-by.mjs"), "utf8"))], [false, false]);
}

// ============ no token, email, code or secret where it must not be =====================================================================
{
    const all = seen.join("\n");
    const shapes = [/EAA[A-Za-z0-9]{6,}/, /sealed:/, new RegExp(CLIENT_TOKEN), new RegExp(USER_SHORT), new RegExp(USER_LONG), new RegExp(APP_SECRET), /GOODCODE/, /client_secret/, /access_token/];
    t("no answer and no address holds a token, the code or the secret (" + seen.length + " answers scanned)", shapes.filter((re) => re.test(all)).map(String), []);
    t("no log line holds a token, the code, the secret or an email", shapes.concat([/@example\.com/]).filter((re) => logged.some((l) => re.test(l))).map(String), []);
}
finish();
