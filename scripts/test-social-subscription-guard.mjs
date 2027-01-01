// One Page holds ONE subscribed_apps entry per app. When the client social tools and the lead ads tools run on the SAME app, the
// two features must not undo each other: each reads its app's entry, sends the union, and on turning off removes only its own
// fields. Meta does not say whether POST subscribed_fields REPLACES the list or MERGES into it (UNPROVEN), so every case runs
// under both. With no client app set both features behave exactly as before (no extra call). A fake Meta, no network.
//   node scripts/test-social-subscription-guard.mjs
import { makeClientEnv, clientPlatform, portal, CLIENT_PAGE, CLIENT_TOKEN, APP_SECRET } from "./social-client-test-kit.mjs";
import { makeDb, build } from "./fixtures/d1-shim.mjs";
import { fakeMeta, connectWhole } from "./social-client-meta-kit.mjs";
import { ownSubscribedFields, unionFields, clientMetaApp } from "../worker/social-meta.mjs";
import { readFileSync } from "node:fs";

let fail = 0, pass = 0;
const say = (t) => process.stdout.write(t + "\n");
const ok = (c, m) => { say((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
const same = (a, b, m) => { const x = JSON.stringify(a), y = JSON.stringify(b); ok(x === y, m + (x === y ? "" : "\n        expected " + y + "\n        got      " + x)); };
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

const LEAD_APP = "2636167286809966", TEST_APP = "2636167286809999", CLIENT_SECRET = "CLIENT-APP-SECRET-FAKE-11", LEAD_SECRET = "lead-sync-secret-AAAA-1111";
const LEAD_PAGE_TOKEN = "LEAD-PAGE-TOKEN-FAKE-7", OTHER_APP = "5555555555555555";
const SOCIAL_FIELDS = ["messages", "message_echoes", "message_reactions", "message_reads", "feed"];

// The fake subscription edge: subs[page][app] = list of fields. The app is the one the token was issued to.
function makeSim(semantics, tokenApps) {
    const sim = { semantics, subs: {}, log: [], failRead: false };
    sim.entry = (page, app) => (sim.subs[page] && sim.subs[page][app]) || null;
    sim.answer = (method, page, token, body) => {
        const app = tokenApps[token];
        sim.log.push({ method, page, app, fields: body && body.subscribed_fields ? String(body.subscribed_fields).split(",") : null });
        if (!app) { return { status: 400, body: { error: { code: 190, message: "bad token" } } }; }
        sim.subs[page] = sim.subs[page] || {};
        if (method === "GET") {
            if (sim.failRead) { return { status: 500, body: { error: { code: 1, message: "try again" } } }; }
            return { status: 200, body: { data: Object.keys(sim.subs[page]).map((id) => ({ id, name: "App " + id, subscribed_fields: sim.subs[page][id] })) } };
        }
        if (method === "DELETE") { delete sim.subs[page][app]; return { status: 200, body: { success: true } }; }
        const want = String(body.subscribed_fields || "").split(",").filter(Boolean);
        sim.subs[page][app] = semantics === "merge" ? Array.from(new Set((sim.subs[page][app] || []).concat(want))) : want;
        return { status: 200, body: { success: true } };
    };
    sim.calls = (method) => sim.log.filter((c) => c.method === method).length;
    return sim;
}

// ---- the lead side: the real Worker functions cut out of worker/index.js --------------------------------------------------------
const FNS = ["jsonOk", "jsonErr", "jsonErr2", "gmActorReplacer", "tokenEncKey", "tokenIsSealed", "tokenSeal", "tokenOpen", "bytesToB64", "b64ToBytes", "metaSettings", "metaScrub", "metaFetch", "metaGraph", "metaSubscribePage", "metaKeepApp", "metaOwnFields"];
const VARS = ["DEFAULT_ORIGIN", "GM_ACTOR_KEY_RE", "GM_HIDDEN_ACTORS", "TOKEN_SEAL_PREFIX", "META"];
function leadWorld(sim, envExtra) {
    const d = makeDb();
    d.raw.exec("CREATE TABLE gm_leads (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, cliente TEXT NOT NULL)");
    read("migrations/meta_lead_ads.sql").replace(/^\s*--[^\n]*$/gm, "").split(";").forEach((s) => { if (s.trim()) { d.raw.exec(s); } });
    d.raw.prepare("INSERT INTO gm_meta_pages (id, client_id, page_id, page_name, token_sealed, subscribed) VALUES ('p1', 'c1', ?, 'Lead Page', ?, 0)").run(CLIENT_PAGE, LEAD_PAGE_TOKEN);
    const fetchFake = async (url, init) => {
        const u = new URL(url), method = (init && init.method) || "GET";
        const params = method === "POST" ? new URLSearchParams((init && init.body) || "") : u.searchParams;
        const m = /^\/v[0-9.]+\/(\d+)\/subscribed_apps$/.exec(u.pathname);
        if (!m) { return new Response(JSON.stringify({ error: { code: 100 } }), { status: 400 }); }
        const body = method === "POST" ? { subscribed_fields: params.get("subscribed_fields") } : null;
        const a = sim.answer(method, m[1], params.get("access_token"), body);
        return new Response(JSON.stringify(a.body), { status: a.status, headers: { "Content-Type": "application/json" } });
    };
    const F = build(FNS, VARS, { fetch: fetchFake });
    const env = Object.assign({ DB: d.DB, META_APP_ID: LEAD_APP, META_APP_SECRET: LEAD_SECRET, META_LOGIN_CONFIG_ID: "c", META_WEBHOOK_VERIFY_TOKEN: "v", TOKEN_ENC_KEY: Buffer.alloc(32, 7).toString("base64") }, envExtra || {});
    return { d, F, env, on: (on) => F.metaSubscribePage(env, "c1", CLIENT_PAGE, on), row: () => d.q("SELECT subscribed, last_error FROM gm_meta_pages WHERE id = 'p1'")[0] };
}

// ---- the social side: the real connect and Disconnect through the client router --------------------------------------------------
async function socialWorld(sim, appId, secret, envExtra) {
    const env = makeClientEnv(Object.assign({ SOCIAL_CLIENT_META_APP_ID: appId, SOCIAL_CLIENT_META_APP_SECRET: secret }, envExtra || {}));
    const p = fakeMeta(env, { id: appId, secret }, sim);
    const r = await connectWhole(env, p);
    return { env, p, r, disconnect: () => portal(env, p, "client:test", "POST", "/api/portal/social/connect/disconnect", { body: { confirm: true } }) };
}

for (const semantics of ["replace", "merge"]) {
    const tag = "[POST " + semantics + "s] ";
    const SAME = { [LEAD_PAGE_TOKEN]: LEAD_APP, [CLIENT_TOKEN]: LEAD_APP };          // the client app IS Lead Sync
    const lead = "leadgen";

    { // lead ads first, then the client connects: both sets on the Page
        const sim = makeSim(semantics, SAME), lw = leadWorld(sim, { SOCIAL_CLIENT_META_APP_ID: LEAD_APP, SOCIAL_CLIENT_META_APP_SECRET: LEAD_SECRET });
        ok(await lw.on(true), tag + "lead ads turn the Page on");
        const sw = await socialWorld(sim, LEAD_APP, LEAD_SECRET);
        same(sw.r.pick && sw.r.pick.json.connected, true, tag + "the client connects through the same app");
        same(sim.entry(CLIENT_PAGE, LEAD_APP).slice().sort(), [lead].concat(SOCIAL_FIELDS).sort(), tag + "lead first then social: leadgen AND the five social fields are on the Page");
        // the client disconnects: leadgen stays
        const d = await sw.disconnect();
        same(d.json && d.json.unsubscribed, true, tag + "the client Disconnects and the answer says it unsubscribed");
        const left = sim.entry(CLIENT_PAGE, LEAD_APP);
        ok(left && left.includes(lead), tag + "Disconnect did not undo the lead subscription: leadgen is still there");
        if (semantics === "replace") { same(left, [lead], tag + "and only leadgen is left (the social fields were removed)"); }
        else { ok(SOCIAL_FIELDS.every((f) => left.includes(f)), tag + "(UNPROVEN Meta behavior) if POST only merges the social fields stay until the entry is deleted: nothing of the lead side is lost"); }
    }
    { // the client first, then lead ads: turning lead ads off keeps the social fields
        const sim = makeSim(semantics, SAME);
        const sw = await socialWorld(sim, LEAD_APP, LEAD_SECRET);
        const lw = leadWorld(sim, { SOCIAL_CLIENT_META_APP_ID: LEAD_APP, SOCIAL_CLIENT_META_APP_SECRET: LEAD_SECRET });
        ok(await lw.on(true), tag + "social first, then lead ads turn the Page on");
        same(sim.entry(CLIENT_PAGE, LEAD_APP).slice().sort(), [lead].concat(SOCIAL_FIELDS).sort(), tag + "social first then lead: the five social fields AND leadgen are on the Page");
        lw.d.raw.exec("UPDATE gm_meta_pages SET subscribed = 1");
        ok(await lw.on(false), tag + "lead ads turn the Page off");
        const left = sim.entry(CLIENT_PAGE, LEAD_APP);
        ok(left && SOCIAL_FIELDS.every((f) => left.includes(f)), tag + "turning lead ads off did NOT delete the social fields or the entry");
        if (semantics === "replace") { same(left.slice().sort(), SOCIAL_FIELDS.slice().sort(), tag + "only the social fields are left (leadgen was removed)"); }
        same(lw.row().subscribed, 0, tag + "the lead row says off");
    }
    { // a feature alone turns off: the entry is deleted
        const sim = makeSim(semantics, SAME), lw = leadWorld(sim, { SOCIAL_CLIENT_META_APP_ID: LEAD_APP, SOCIAL_CLIENT_META_APP_SECRET: LEAD_SECRET });
        await lw.on(true); lw.d.raw.exec("UPDATE gm_meta_pages SET subscribed = 1");
        await lw.on(false);
        same(sim.entry(CLIENT_PAGE, LEAD_APP), null, tag + "lead ads alone, turned off: the entry is deleted (nothing else was on it)");
        const sim2 = makeSim(semantics, SAME), sw = await socialWorld(sim2, LEAD_APP, LEAD_SECRET);
        await sw.disconnect();
        same(sim2.entry(CLIENT_PAGE, LEAD_APP), null, tag + "social alone, Disconnected: the entry is deleted");
    }
    { // two different apps (the test app while filming): each keeps its own entry
        const DIFF = { [LEAD_PAGE_TOKEN]: LEAD_APP, [CLIENT_TOKEN]: TEST_APP };
        const sim = makeSim(semantics, DIFF), lw = leadWorld(sim, { SOCIAL_CLIENT_META_APP_ID: TEST_APP, SOCIAL_CLIENT_META_APP_SECRET: CLIENT_SECRET });
        await lw.on(true);
        const sw = await socialWorld(sim, TEST_APP, CLIENT_SECRET);
        same([sim.entry(CLIENT_PAGE, LEAD_APP), sim.entry(CLIENT_PAGE, TEST_APP).slice().sort()], [[lead], SOCIAL_FIELDS.slice().sort()], tag + "two apps: each keeps only its own fields");
        await sw.disconnect();
        same([sim.entry(CLIENT_PAGE, LEAD_APP), sim.entry(CLIENT_PAGE, TEST_APP)], [[lead], undefined], tag + "two apps: the client Disconnect leaves the lead app's entry alone");
    }
    { // the entry cannot be read
        const sim = makeSim(semantics, SAME), lw = leadWorld(sim, { SOCIAL_CLIENT_META_APP_SECRET: LEAD_SECRET, SOCIAL_CLIENT_META_APP_ID: LEAD_APP });
        sim.failRead = true;
        ok(await lw.on(true) && sim.entry(CLIENT_PAGE, LEAD_APP) && sim.entry(CLIENT_PAGE, LEAD_APP).join() === lead, tag + "lead ads turning ON with an unreadable entry still subscribe (today's plain subscribe)");
        lw.d.raw.exec("UPDATE gm_meta_pages SET subscribed = 1");
        const before = sim.log.length;
        await lw.on(false);
        ok(sim.log.slice(before).every((c) => c.method === "GET") && sim.entry(CLIENT_PAGE, LEAD_APP), tag + "lead ads turning OFF with an unreadable entry change nothing at Meta");
        const sim2 = makeSim(semantics, SAME); sim2.failRead = true;
        const sw = await socialWorld(sim2, LEAD_APP, LEAD_SECRET);
        same([sw.r.pick.json.connected, sw.r.pick.json.webhook_subscribed, sim2.entry(CLIENT_PAGE, LEAD_APP).slice().sort()], [true, true, SOCIAL_FIELDS.slice().sort()], tag + "a client connect with an unreadable entry still connects and subscribes the five fields");
        const before2 = sim2.log.length;
        const d = await sw.disconnect();
        ok(sim2.log.slice(before2).every((c) => c.method === "GET") && d.json.disconnected === true && d.json.unsubscribed === false, tag + "Disconnect with an unreadable entry changes nothing at Meta, still erases Apex's own data and says unsubscribed is false");
    }
}

// ---- no client app set: exactly today's calls (no read, a plain POST, a whole DELETE) ----------------------------------------------
{
    const SAME = { [LEAD_PAGE_TOKEN]: LEAD_APP, [CLIENT_TOKEN]: "1239120982113975" };
    const sim = makeSim("replace", SAME), lw = leadWorld(sim, {});
    await lw.on(true); lw.d.raw.exec("UPDATE gm_meta_pages SET subscribed = 1"); await lw.on(false);
    same(sim.log.map((c) => c.method + " " + (c.fields ? c.fields.join() : "")), ["POST leadgen", "DELETE "], "no client app set: lead ads do exactly POST leadgen then DELETE (no read)");
    const sim2 = makeSim("replace", SAME), env = makeClientEnv();
    const p = fakeMeta(env, { id: "1239120982113975", secret: APP_SECRET }, sim2);
    const r = await connectWhole(env, p);
    await portal(env, p, "client:test", "POST", "/api/portal/social/connect/disconnect", { body: { confirm: true } });
    same([r.pick.json.connected].concat(sim2.log.map((c) => c.method + " " + (c.fields ? c.fields.join() : ""))), [true, "POST " + SOCIAL_FIELDS.join(), "DELETE "], "no client app set: the client connect does exactly POST of its five fields then DELETE (no read)");
    // metaKeepApp agrees with clientMetaApp for every combination
    const combos = [{}, { SOCIAL_CLIENT_META_APP_ID: "123" }, { SOCIAL_CLIENT_META_APP_SECRET: "s" }, { SOCIAL_CLIENT_META_APP_ID: "123", SOCIAL_CLIENT_META_APP_SECRET: "s" }, { SOCIAL_CLIENT_META_APP_ID: "12x", SOCIAL_CLIENT_META_APP_SECRET: "s" }, { SOCIAL_CLIENT_META_APP_ID: " 123 ", SOCIAL_CLIENT_META_APP_SECRET: " s " }, { SOCIAL_CLIENT_META_APP_ID: "123", SOCIAL_CLIENT_META_APP_SECRET: "  " }, { SOCIAL_CLIENT_META_LOGIN_CONFIG_ID: "9" }];
    const F = build(["metaKeepApp"], [], {});
    ok(combos.every((c) => (F.metaKeepApp(Object.assign({ META_APP_ID: LEAD_APP }, c)) === LEAD_APP) === (clientMetaApp(c).mode === "client")), "the lead side's own check (metaKeepApp) agrees with clientMetaApp for every combination of the three names");
}
{   // the helpers
    same(unionFields(["a", "b"], ["b", "c"]), ["a", "b", "c"], "unionFields keeps order and drops repeats");
    const fake = { fetch: async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: "111", subscribed_fields: ["x", "bad field!", "y"] }, { id: "222", subscribed_fields: ["other"] }] }), headers: { get: () => null } }) };
    same(await ownSubscribedFields(fake, "333", "T", "111"), { ok: true, fields: ["x", "y"] }, "ownSubscribedFields reads only this app's entry and keeps only plain field names");
    same(await ownSubscribedFields(fake, "333", "T", "999"), { ok: true, fields: [] }, "an app with no entry has no fields");
    same((await ownSubscribedFields(fake, "not digits", "T", "111")).ok, false, "a Page id that is not digits is refused before any call");
}

say("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
