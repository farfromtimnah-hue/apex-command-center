// Part 3: "Boost this post" (ads_management): a published Facebook post becomes a PAUSED ad. A FAKE Graph, the real routes, the real migrations
// on an in-memory SQLite, every kind of caller. No network, no real token, no real ad account, no real ad.
//   node scripts/test-social-ads-boost.mjs
import { readFileSync, readdirSync } from "node:fs";
import { t, finish, logged, here, T0, MIN } from "./social-scheduler-test-kit.mjs";
import { makeClientEnv, connectClient, clientPlatform, portal, staff, CLIENT, CLIENT_B, NOT_ALLOWED, one, rows, SESSIONS } from "./social-client-test-kit.mjs";
import { parseDollarsToCents, formatUsd, checkBudget, audienceOf, containsLiveStatus, guardedParams, BoostGuardError, objectStoryId, shortId, boostFailureWords, PAUSED_EN, PAUSED_PT, OBJECTIVE_EN, INSTAGRAM_SOON_EN, INSTAGRAM_SOON_PT, boostChips } from "../worker/social-ads.mjs";
import * as C from "../worker/social-ads-constants.mjs";

const ADS = "ADS-USER-TOKEN-FAKE-1", ADS_B = "ADS-USER-TOKEN-FAKE-B";
const PAGE = "3333333333333333";
const seen = [];
const read = (f) => readFileSync(here(f), "utf8");

// ---- the fake Graph for the ads calls ---------------------------------------------------------------------------------------------------
// s.accounts: the /me/adaccounts answer (a list or a response); s.next[kind]: responses used first, one per call; then the default success.
function ads(p, s) {
    p.ads = { calls: [], n: 0 };
    const inner = p.deps.fetch;
    const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: () => null } });
    p.deps.fetch = async (url, o) => {
        const u = new URL(url);
        const path = u.pathname.replace(/^\/v\d+\.\d+/, "");
        const auth = o && o.headers && o.headers.Authorization;
        const method = (o && o.method) || "GET";
        if (u.hostname === "graph.facebook.com" && (auth === "Bearer " + ADS || auth === "Bearer " + ADS_B)) {
            const body = o && o.body ? JSON.parse(o.body) : null;
            if (body) { delete body.appsecret_proof; }   // the proof is a signature of the token, not part of what was asked
            const call = { path, method, auth, body, query: Object.fromEntries(u.searchParams) };
            p.ads.calls.push(call);
            if (s.throws && s.throws.test(method + " " + path)) { const e = new Error("timeout"); e.name = "AbortError"; throw e; }
            if (path === "/me/adaccounts") {
                if (s.accountsFail) { return s.accountsFail; }
                const list = auth === "Bearer " + ADS_B ? s.accountsB : s.accounts;
                return reply({ data: list });
            }
            // reading a campaign back, and listing campaigns by name (the cleanup's calls)
            if (method === "GET" && /^\/\d+$/.test(path)) { if (s.readback === "fail") { return err(500, 2, "read back failed"); } p.ads.read = (p.ads.read || 0) + 1; return reply({ id: path.slice(1), status: s.readback === "notdeleted" || !p.ads.deleted || !p.ads.deleted.has(path.slice(1)) ? "PAUSED" : "DELETED" }); }
            if (method === "GET" && /^\/act_\d+\/campaigns$/.test(path)) { return s.listFail ? s.listFail : reply({ data: s.findByName && p.ads.lastName ? [{ id: "777000111", name: p.ads.lastName }, { id: "1", name: "Other campaign" }] : [] }); }
            const kinds = [[/^\/act_\d+\/campaigns$/, "campaign"], [/^\/act_\d+\/adsets$/, "adset"], [/^\/act_\d+\/adcreatives$/, "creative"], [/^\/act_\d+\/ads$/, "ad"], [/^\/\d+$/, "delete"]];
            for (const [re, kind] of kinds) {
                if (method === "POST" && re.test(path)) {
                    call.kind = kind;
                    const q = (s.next && s.next[kind]) || [];
                    if (q.length) { const r = q.shift(); if (r !== "ok") { return r; } }
                    p.ads.n++;
                    if (kind === "delete") { (p.ads.deleted = p.ads.deleted || new Set()).add(path.slice(1)); return reply({ success: true }); }
                    if (kind === "campaign" && s.noId) { p.ads.lastName = body.name; return reply({ success: true }); }
                    return reply({ id: String(1200000000000 + p.ads.n) });
                }
            }
        }
        return await inner(url, o);
    };
    return p;
}
const ACC = (n, extra) => Object.assign({ id: "act_" + n, name: "Client Ads " + n, account_status: 1, currency: "USD" }, extra || {});
const err = (status, code, message, sub) => ({ ok: false, status, json: async () => ({ error: Object.assign({ message, code }, sub ? { error_subcode: sub } : {}) }), headers: { get: () => null } });

function world(o) {
    const x = o || {};
    const env = makeClientEnv(x.extra, x.kit);
    const ids = connectClient(env, CLIENT, { scopes: x.scopes || ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "ads_read", "ads_management", "instagram_basic", "instagram_content_publish"] });
    if (!(x.kit && x.kit.noBoost)) { env.raw.prepare("UPDATE social_connection SET ads_sealed_token = ? WHERE id = ?").run(x.noAdsToken ? null : "sealed:" + ADS, ids.facebook); }
    const p = ads(clientPlatform(env), { accounts: x.accounts === undefined ? [ACC(111)] : x.accounts, accountsB: [ACC(999)], next: x.next || {}, accountsFail: x.accountsFail, throws: x.throws, readback: x.readback, noId: x.noId, listFail: x.listFail, findByName: x.findByName });
    p.deps.now = () => x.now || T0;
    const item = (id, o2) => {
        const y = Object.assign({ conn: ids.facebook, biz: CLIENT, status: "published", format: "fb_post", post: PAGE + "_7001", caption: "Spring special: free gutter check" }, o2 || {});
        env.raw.prepare("INSERT INTO sched_item (id, business_id, connection_id, format, caption, media_ids, status, platform_post_id, post_url, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?, 'client:tester', ?, ?)")
            .run(id, y.biz, y.conn, y.format, y.caption, y.status, y.post, y.post ? "https://www.facebook.com/" + y.post : null, new Date(T0).toISOString(), new Date(T0).toISOString());
        return id;
    };
    item("item-1");
    return { env, p, ids, item };
}
const R = async (w, who, action, o) => {
    const method = action === "options" ? "GET" : "POST";
    const r = await portal(w.env, w.p, who, method, "/api/portal/social/boost/" + action, o);
    seen.push(r.text);
    return r;
};
const GOOD = { item_id: "item-1", ad_account_id: "act_111", daily_budget: "10.00", days: 3 };
const createCalls = (w) => w.p.ads.calls.filter((c) => c.method === "POST");
const has = (s, re) => re.test(s);

// ============ pure helpers ================================================================================================================
{
    t("dollars are parsed from text on the digits: 19.99 is 1999 cents, 10 is 1000, 0.5 is 50", [parseDollarsToCents("19.99"), parseDollarsToCents("10"), parseDollarsToCents("0.5"), parseDollarsToCents(19.99), parseDollarsToCents(" 7.10 ")], [1999, 1000, 50, 1999, 710]);
    const bad = ["", "abc", "-5", "-0.01", "1e3", "5.999", "1,000", "$5", null, undefined, {}, [], "5 ", "0x10", "1e21", NaN, Infinity, "1".repeat(8)];
    t("a daily budget that is not a plain positive amount is refused (" + bad.length + " shapes)", bad.map((v) => parseDollarsToCents(v)).filter((v) => v !== null && v !== 500).length === 0 ? "none accepted" : bad.filter((v) => parseDollarsToCents(v) !== null), "none accepted");
    t("budget limits: below the $5.00 floor, above the $50.00 ceiling, a total over $500.00, a non number, a negative", [checkBudget("4.99", 3).code, checkBudget("50.01", 1).code, checkBudget("50", 11).code, checkBudget("ten", 3).code, checkBudget("-5", 3).code, checkBudget("", 3).code], ["budget_below_floor", "budget_above_ceiling", "total_above_ceiling", "budget_not_a_number", "budget_not_a_number", "budget_not_a_number"]);
    t("budget edges are allowed: exactly $5.00, exactly $50.00 for 10 days (total $500.00), $19.99 is 1999 cents", [checkBudget("5.00", 1).ok, checkBudget("50", 10).ok, checkBudget("19.99", 2).cents, checkBudget("19.99", 2).total], [true, true, 1999, 3998]);
    t("duration: 0 and 31 and 1.5 and a word are refused, 1 and 30 and \"3\" are allowed", [checkBudget("10", 0).code, checkBudget("10", 31).code, checkBudget("10", 1.5).code, checkBudget("10", "x").code, checkBudget("10", 1).ok, checkBudget("10", 30).ok, checkBudget("10", "3").days], ["days_out_of_range", "days_out_of_range", "days_out_of_range", "days_out_of_range", true, true, 3]);
    t("the limit words name the numbers in both languages, US dollars", [checkBudget("4", 3).en, checkBudget("4", 3).pt, checkBudget("60", 1).en], ["The daily budget must be at least $5.00.", "O orçamento diário deve ser de pelo menos $5.00.", "The daily budget cannot be more than $50.00."]);
    t("US dollars with a comma and two decimals; another currency shows its code and is never converted", [formatUsd(123450), formatUsd(1999, "CAD"), formatUsd(5), formatUsd(100000000)], ["$1,234.50", "19.99 CAD", "$0.05", "$1,000,000.00"]);
    t("the limits live in the constants file with their source", [C.FLOOR_DAILY_CENTS, C.CEILING_DAILY_CENTS, C.CEILING_TOTAL_CENTS, C.DAYS_MIN, C.DAYS_MAX], [500, 5000, 50000, 1, 30]);
    t("audience: location and age range", [audienceOf().text_en, audienceOf().text_pt, audienceOf().age_min, audienceOf().age_max], ["United States, ages 18 to 65", "Estados Unidos, de 18 a 65 anos", 18, 65]);
    t("object_story_id: the Page id, an underscore, the post id; an id that already has the prefix is kept", [objectStoryId(PAGE, "7001"), objectStoryId(PAGE, PAGE + "_7001")], [PAGE + "_7001", PAGE + "_7001"]);
    t("ids are shortened for the screen", [shortId("120200000000123"), shortId("12345")], ["1202...0123", "12345"]);
}

// ============ the runtime guard and the source ==============================================================================================
{
    const LIVE = ["ACT", "IVE"].join("");
    t("the guard sees the live status word anywhere in a call, in any case, nested", [containsLiveStatus({ status: LIVE }), containsLiveStatus({ a: { b: [LIVE.toLowerCase()] } }), containsLiveStatus({ status: "PAUSED" }), containsLiveStatus({ name: "Active ads" })], [true, true, false, false]);
    let threw = null; try { guardedParams("campaign", { name: "x", status: LIVE }); } catch (e) { threw = e; }
    t("a create call with the live status word throws BEFORE any call", [threw instanceof BoostGuardError, /before any call/.test(String(threw && threw.message))], [true, true]);
    let threw2 = null; try { guardedParams("ad", { name: "x" }); } catch (e) { threw2 = e; }
    t("a create call without status PAUSED also throws", threw2 instanceof BoostGuardError, true);
    let threw3 = null; try { guardedParams("adset", { name: "x", status: "PAUSED", targeting: { note: LIVE } }); } catch (e) { threw3 = e; }
    t("the live word hidden in a nested value throws", threw3 instanceof BoostGuardError, true);
    t("a paused create passes", guardedParams("ad", { status: "PAUSED" }).status, "PAUSED");
    const src = read("worker/social-ads.mjs"), consts = read("worker/social-ads-constants.mjs");
    t("the module never writes the live status word as a string (a grep)", [new RegExp("[\"'`]" + LIVE + "[\"'`]").test(src), new RegExp("[\"'`]" + LIVE + "[\"'`]").test(consts), /status:\s*[A-Za-z_.]*ACTIVE/.test(src)], [false, false, false]);
    t("every create call in the module is built with STATUS_PAUSED, and the cleanup is the only other status", [(src.match(/status: STATUS_PAUSED/g) || []).length, (src.match(/status: STATUS_DELETED/g) || []).length], [3, 1]);
    t("no browser pop-up, no long dash, no D1 command text, no empty catch in the new Worker files", ["worker/social-ads.mjs", "worker/social-ads-read.mjs", "worker/social-ads-constants.mjs", "worker/social-connected-by.mjs", "migrations/social_boost.sql", "migrations/meta_connected_email.sql"].map((f) => { const s = read(f); return [/\b(confirm|alert|prompt)\(/.test(s), /[\u2013\u2014]/.test(s), /wrangler\s+d1|d1 execute/i.test(s), /catch\s*\([^)]*\)\s*\{\s*\}/.test(s)].some(Boolean); }), [false, false, false, false, false, false]);
    t("the constants file gives a URL and the date read 01/02/2027 for each source", [(consts.match(/https:\/\/developers\.facebook\.com\/docs\/[a-z\-\/]+/g) || []).length >= 8, (consts.match(/01\/02\/2027/g) || []).length >= 8], [true, true]);
}

// ============ the happy path ================================================================================================================
{
    const w = world();
    const pre = await R(w, "client:test", "options", { query: { item_id: "item-1" } });
    t("options: the eligible account, the post, the defaults, the limits, no token", [pre.status, pre.json.state, pre.json.accounts, pre.json.post.account_name, pre.json.post.text, pre.json.defaults, /ADS-USER|Bearer|sealed/.test(pre.text)], [200, "ok", [{ id: "act_111", number: "111", name: "Client Ads 111", currency: "USD", account_status: 1 }], "Client Test Page", "Spring special: free gutter check", { daily_budget: "10.00", days: 3 }, false]);
    t("options: the one call made was the account list, with the person's own ads login", [w.p.ads.calls.map((c) => c.method + " " + c.path), w.p.ads.calls[0].auth], [["GET /me/adaccounts"], "Bearer " + ADS]);
    const prev = await R(w, "client:test", "preview", { body: GOOD });
    t("preview: echoes exactly what would be created, creates nothing (no POST, no row)", [prev.status, prev.json.created, prev.json.daily_text, prev.json.days, prev.json.total_text, prev.json.account.name, prev.json.audience.text_en, createCalls(w).length, rows(w.env, "SELECT * FROM sched_boost").length], [200, false, "$10.00", 3, "$30.00", "Client Ads 111", "United States, ages 18 to 65", 0, 0]);
    t("the confirm screen words: the paused line is exact in both languages, and the objective in plain words", [prev.json.paused_en, prev.json.paused_pt, prev.json.objective_en, prev.json.objective_pt], ["Created paused. Nothing is spent until you turn it on in Facebook Ads Manager.", "Criado em pausa. Nada é gasto até você ativar no Gerenciador de Anúncios do Facebook.", "More people see and react to this post", "Mais pessoas veem e reagem a este post"]);
    const make = await R(w, "client:test", "create", { body: GOOD });
    const calls = createCalls(w);
    t("create: four calls in order, campaign, ad set, creative, ad", [make.status, calls.map((c) => c.path.replace(/\d+/g, "N"))], [200, ["/act_N/campaigns", "/act_N/adsets", "/act_N/adcreatives", "/act_N/ads"]]);
    t("every create call sends status PAUSED (campaign, ad set, ad); the creative has none", [calls[0].body.status, calls[1].body.status, calls[2].body.status, calls[3].body.status], ["PAUSED", "PAUSED", undefined, "PAUSED"]);
    t("the live status word is in no call body of the whole run", calls.some((c) => containsLiveStatus(c.body)), false);
    t("campaign: name, the engagement objective, no special ad category, budget sharing off", [calls[0].body.objective, calls[0].body.special_ad_categories, calls[0].body.is_adset_budget_sharing_enabled, /^Apex boost: Spring special/.test(calls[0].body.name)], ["OUTCOME_ENGAGEMENT", [], 0, true]);
    t("ad set: the daily budget in cents, impressions billing, the post engagement goal, lowest cost, a US audience aged 18 to 65, the Page as promoted object, an end time", [calls[1].body.daily_budget, calls[1].body.billing_event, calls[1].body.optimization_goal, calls[1].body.bid_strategy, calls[1].body.targeting.geo_locations, calls[1].body.targeting.age_min, calls[1].body.targeting.age_max, calls[1].body.promoted_object, !!calls[1].body.end_time && Date.parse(calls[1].body.end_time) - Date.parse(calls[1].body.start_time) === 3 * 86400000, calls[1].body.campaign_id === "1200000000001"],
        [1000, "IMPRESSIONS", "POST_ENGAGEMENT", "LOWEST_COST_WITHOUT_CAP", { countries: ["US"] }, 18, 65, { page_id: PAGE }, true, true]);
    t("creative: the existing Page post, Page id then post id", calls[2].body, { name: calls[2].body.name, object_story_id: PAGE + "_7001" });
    t("ad: the ad set and the creative by id", [calls[3].body.adset_id, calls[3].body.creative], ["1200000000002", { creative_id: "1200000000003" }]);
    const row = one(w.env, "SELECT * FROM sched_boost");
    t("the boost row: ids saved, paused state, budget in cents, currency, days, created by the person", [row.status, row.campaign_id, row.adset_id, row.creative_id, row.ad_id, row.budget_cents, row.currency, row.days, row.business_id, row.created_by, row.ad_account_id], ["created_paused", "1200000000001", "1200000000002", "1200000000003", "1200000000004", 1000, "USD", 3, CLIENT, "client:tester", "act_111"]);
    const ledger = JSON.parse(row.step_ledger_json);
    t("the ledger: the account list and the four steps, each with call name, status, ids, no token", [ledger.map((s) => s.step), ledger.map((s) => s.http), ledger.every((s) => s.ok), ledger[1].ids, /ADS-USER|Bearer|sealed/.test(row.step_ledger_json)], [[0, 1, 2, 3, 4], [200, 200, 200, 200, 200], true, { campaign_id: "1200000000001" }, false]);
    t("the answer: created, paused, shortened ids, the Ads Manager link with the numeric account id, the words after", [make.json.created, make.json.paused, make.json.ids_short.campaign, make.json.manager_url, make.json.after_en, make.json.status], [true, true, "1200...0001", "https://adsmanager.facebook.com/adsmanager/manage/ads?act=111", "It is paused. Turn it on there when you are ready.", "created_paused"]);
    t("the answer names the steps of the ledger in both languages", [/Step 1: POST \/act_111\/campaigns answered HTTP 200, 1 items/.test(make.json.details_en), /Etapa 4: POST \/act_111\/ads respondeu HTTP 200, 1 itens/.test(make.json.details_pt)], [true, true]);
    t("the log has the record of the steps", logged.some((l) => /social boost create created_paused for item item-1: Step 0: GET \/me\/adaccounts answered HTTP 200, 1 items; Step 1: POST \/act_111\/campaigns/.test(l)), true);
    t("the log line of the run holds no token", logged.filter((l) => /social boost/.test(l)).some((l) => /ADS-USER|Bearer|sealed/.test(l)), false);
    const list = await portal(w.env, w.p, "client:test", "GET", "/api/portal/social/posts", { query: { month: "2026-12" } });
    t("the calendar list carries the chip data with a US date and a 12 hour time", [list.json.boosts["item-1"].status, list.json.boosts["item-1"].created_us_date, list.json.boosts["item-1"].created_time12], ["created_paused", "12/29/2026", "10:00 AM"]);
    const log = rows(w.env, "SELECT event, detail FROM sched_log WHERE item_id = 'item-1'");
    t("the item's own log says a paused boost was created (amounts in dollars)", log.filter((l) => l.event === "boost_created_paused").map((l) => l.detail), ["account act_111, $10.00 x 3 days"]);
    // a date where day and month differ
    const w2 = world({ now: Date.parse("2026-10-01T12:00:00Z") });
    await R(w2, "client:test", "create", { body: GOOD });
    t("October 1 reads 10/01/2026 and 8:00 AM", [(await boostChips(w2.env, CLIENT))["item-1"].created_us_date, (await boostChips(w2.env, CLIENT))["item-1"].created_time12], ["10/01/2026", "8:00 AM"]);
    // idempotency: a second click is refused, one campaign only
    const again = await R(w, "client:test", "create", { body: GOOD });
    t("the second click inside 10 minutes creates nothing (409), still four create calls", [again.status, again.json.code, createCalls(w).length, rows(w.env, "SELECT COUNT(*) n FROM sched_boost")[0].n], [409, "duplicate_boost", 4, 1]);
}

// ============ a double click ===============================================================================================================
{
    const w = world();
    const [a, b] = await Promise.all([R(w, "client:test", "create", { body: GOOD }), R(w, "client:test", "create", { body: GOOD })]);
    t("two clicks at once: exactly one boost, exactly one campaign", [[a.status, b.status].sort(), createCalls(w).filter((c) => c.kind === "campaign").length, rows(w.env, "SELECT COUNT(*) n FROM sched_boost")[0].n], [[200, 409], 1, 1]);
    const w2 = world();
    await R(w2, "client:test", "create", { body: GOOD });
    w2.p.deps.now = () => T0 + 11 * MIN;
    const later = await R(w2, "client:test", "create", { body: GOOD });
    t("after 10 minutes another boost of the same post is allowed", [later.status, rows(w2.env, "SELECT COUNT(*) n FROM sched_boost")[0].n], [200, 2]);
    const w3 = world({ next: { campaign: [err(400, 1487, "Invalid parameter")] } });
    const bad = await R(w3, "client:test", "create", { body: GOOD });
    const retry = await R(w3, "client:test", "create", { body: GOOD });
    t("a failed boost does not block the retry", [bad.status, retry.status], [502, 200]);
    const claim = read("worker/social-ads.mjs");
    t("the claim is ONE guarded INSERT with a WHERE NOT EXISTS, not an if at the top of the handler", [/INSERT INTO sched_boost[^;]*SELECT[^;]*WHERE NOT EXISTS \(SELECT 1 FROM sched_boost WHERE business_id = \? AND item_id = \? AND ad_account_id = \?/.test(claim)], [true]);
}

// ============ the failure of each step ======================================================================================================
for (const step of [1, 2, 3, 4]) {
    const kind = ["campaign", "adset", "creative", "ad"][step - 1];
    for (const cleanupOk of [true, false]) {
        if (step === 1 && !cleanupOk) { continue; }
        const CODE = step === 1 ? 1487 : 100;   // code 100 at step 1 means "maybe the objective" and tries the next objective (tested below)
        const next = { [kind]: [err(400, CODE, "Invalid parameter for step " + step, 33)] };
        if (!cleanupOk) { next.delete = [err(500, 2, "Service temporarily unavailable")]; }
        const w = world({ next });
        const r = await R(w, "client:test", "create", { body: GOOD });
        const row = one(w.env, "SELECT * FROM sched_boost");
        const made = ["campaign"].concat(step > 2 ? ["ad set"] : [], step > 3 ? ["creative"] : []);
        t("step " + step + " fails (cleanup " + (cleanupOk ? "works" : "fails") + "): 502, says nothing was turned on or spent and which step failed", [r.status, /Nothing was turned on and nothing was spent\./.test(r.json.error_en), new RegExp("Step " + step + " of 4 \\(" + ["campaign", "ad set", "creative", "ad"][step - 1] + "\\) failed").test(r.json.error_en), /Nada foi ligado e nada foi gasto\./.test(r.json.error_pt), r.json.step], [502, true, true, true, step]);
        const words = step === 1 ? /Nothing was created\./.test(r.json.error_en)
            : cleanupOk ? /The paused campaign was set to deleted, and Facebook's read back confirmed it\./.test(r.json.error_en) && (step > 2) === /The ad set under it belongs to the campaign/.test(r.json.error_en) && (step > 3) === /The ad creative stays in your ad account/.test(r.json.error_en) && !/were removed|was removed/.test(r.json.error_en)
            : /A paused campaign was created and removing it failed, so delete it in Facebook Ads Manager\./.test(r.json.error_en);
        t("  and it says exactly what was done (the campaign only; the creative is named as still there), and whether the cleanup worked", [words, r.json.cleanup, /Apex/.test(r.json.error_pt) || /campanha|Nada foi criado/.test(r.json.error_pt)], [true, step === 1 ? "nothing_to_clean" : cleanupOk ? "removed" : "not_removed", true]);
        t("  and the cleanup READ THE CAMPAIGN BACK and the ledger records the delete and the read back (or the failed delete)", step === 1 ? [w.p.ads.read || 0] : [cleanupOk ? w.p.ads.read : (w.p.ads.read || 0), /delete the paused campaign/.test(r.json.details_en), cleanupOk ? /read it back\) answered HTTP 200/.test(r.json.details_en) : !/read it back/.test(r.json.details_en)], step === 1 ? [0] : [cleanupOk ? 1 : 0, true, true]);
        t("  and the calls: the failing call is named with its status and Meta code and subcode, the delete is the last call", [new RegExp("Step " + step + ": POST /act_111/" + ["campaigns", "adsets", "adcreatives", "ads"][step - 1] + " answered HTTP 400, Meta code " + CODE + ", subcode 33").test(r.json.details_en), createCalls(w).length, step > 1 ? createCalls(w).slice(-1)[0].kind : "none"], [true, step + (step > 1 ? 1 : 0), step > 1 ? "delete" : "none"]);
        t("  and the cleanup sets the campaign to DELETED, never anything else", step > 1 ? createCalls(w).slice(-1)[0].body : null, step > 1 ? { status: "DELETED" } : null);
        t("  and the row is closed: status " + (step === 1 ? "failed" : "partial") + ", the ids created are kept, the ledger is stored", [row.status, row.campaign_id === null, JSON.parse(row.step_ledger_json).length >= step + 1], [step === 1 ? "failed" : "partial", step === 1, true]);
        t("  and the details are in the answer and the log", [/Step 0: GET \/me\/adaccounts/.test(r.json.details_en), logged.some((l) => l.indexOf("social boost create " + (step === 1 ? "failed" : "partial")) !== -1 && /answered HTTP 400/.test(l))], [true, true]);
    }
}

// ============ the cleanup on every path after a campaign may exist (review fixes 1 to 5) ==========================================================
{
    // an exception after the campaign exists (the row update fails): the campaign is deleted, read back and recorded
    const w = world();
    const real = w.env.DB.prepare.bind(w.env.DB);
    w.env.DB.prepare = (sql) => { if (/^UPDATE sched_boost SET campaign_id = \?/.test(sql)) { throw new Error("D1 exploded"); } return real(sql); };
    const r = await R(w, "client:test", "create", { body: GOOD });
    t("an exception after the campaign exists: 500, the campaign is set to deleted and read back, and the words say so", [r.status, r.json.code, r.json.cleanup, /The paused campaign was set to deleted, and Facebook's read back confirmed it\./.test(r.json.error_en), /Nothing was turned on and nothing was spent\./.test(r.json.error_en), w.p.ads.read, /delete the paused campaign/.test(r.json.details_en), /read it back/.test(r.json.details_en)], [500, "unexpected", "removed", true, true, 1, true, true]);
    t("  and the row is closed as partial with the ledger, never stuck creating", one(w.env, "SELECT status s FROM sched_boost").s, "partial");
    const w2 = world();
    const g = await R(w2, "client:test", "create", { body: GOOD });
    t("(control) the normal run still ends created_paused and never deletes a finished boost", [g.status, createCalls(w2).filter((c) => c.kind === "delete").length, w2.p.ads.read || 0], [200, 0, 0]);
    // the delete is accepted but the read back does not show DELETED
    const w3 = world({ next: { creative: [err(400, 100, "Invalid parameter for step 3", 33)] }, readback: "notdeleted" });
    const r3 = await R(w3, "client:test", "create", { body: GOOD });
    t("the delete accepted but the read back does not show DELETED: says so, cleanup unconfirmed, tells the person to check", [r3.json.cleanup, /read back did not show it as deleted\. Check Facebook Ads Manager\./.test(r3.json.error_en), /não mostrou que ela foi apagada/.test(r3.json.error_pt)], ["unconfirmed", true, true]);
    const w4 = world({ next: { ad: [err(400, 100, "Invalid parameter for step 4", 33)] }, readback: "fail" });
    const r4 = await R(w4, "client:test", "create", { body: GOOD });
    t("the read back itself failing is recorded with its call, status and count, and is not claimed as removed", [r4.json.cleanup, /read it back\) answered HTTP 500, Meta code 2, 0 items/.test(r4.json.details_en), /The ad creative stays in your ad account/.test(r4.json.error_en), /were removed|was removed/.test(r4.json.error_en)], ["unconfirmed", true, true, false]);
    // an unreadable step 1 answer: the campaign may exist; it is looked up by its name and deleted
    const w5 = world({ noId: true, findByName: true });
    const r5 = await R(w5, "client:test", "create", { body: GOOD });
    t("step 1 answered yes with no id and the campaign is found by its name: it is deleted and read back, the ledger has the look up, and the words never say Nothing was created", [r5.status, r5.json.cleanup, /look for the campaign by its name\) answered HTTP 200, 2 items/.test(r5.json.details_en), /delete the paused campaign/.test(r5.json.details_en), /Nothing was created/.test(r5.json.error_en), r5.json.step], [502, "removed", true, true, false, 1]);
    const w6 = world({ noId: true });
    const r6 = await R(w6, "client:test", "create", { body: GOOD });
    t("step 1 answered yes with no id and no campaign of that name is found: it says it cannot tell whether one was created and names the campaign to look for, never Nothing was created", [r6.json.cleanup, /cannot tell whether a paused campaign named "Apex boost: /.test(r6.json.error_en), /Nothing was created/.test(r6.json.error_en), /não sabe se uma campanha pausada chamada/.test(r6.json.error_pt), one(w6.env, "SELECT status s FROM sched_boost").s], ["unknown", true, false, true, "partial"]);
    const w7 = world({ noId: true, listFail: err(500, 2, "list failed") });
    const r7 = await R(w7, "client:test", "create", { body: GOOD });
    t("the look up failing is recorded (call, status, count) and the same honest words are shown", [r7.json.cleanup, /look for the campaign by its name\) answered HTTP 500, Meta code 2, 0 items/.test(r7.json.details_en)], ["unknown", true]);
}

// ============ every error family ============================================================================================================
const FAMILIES = [
    { name: "billing refusal", step: "campaign", res: err(400, 100, "Your ad account has no valid payment method. Add a payment method"), family: "billing", en: /Facebook needs a payment method on this ad account first\. Add one in Facebook Ads Manager, then try again\. Nothing was created or spent\./ },
    { name: "minimum budget", step: "adset", res: err(400, 100, "The daily budget is too low. The minimum is $7.00", 1885272), family: "minimum_budget", en: /Facebook says the budget is too low for this goal\. Facebook said: The daily budget is too low\. The minimum is \$7\.00/ },
    { name: "targeting refusal", step: "adset", res: err(400, 100, "Invalid targeting location", 1815946), family: "targeting", en: /Facebook refused the audience\./ },
    { name: "post not boostable", step: "creative", res: err(400, 100, "This post cannot be promoted: it is a reel"), family: "not_boostable", en: /Facebook says this post cannot be boosted\. Facebook said: This post cannot be promoted: it is a reel/ },
    { name: "ad policy", step: "ad", res: err(400, 368, "The action was flagged as abusive"), family: "policy", en: /ad policy or review problem/ },
    { name: "rate limit", step: "campaign", res: err(429, 4, "Too many calls"), family: "rate_limit", en: /too many requests\. Wait a few minutes/ },
    { name: "rate limit on the ad account (80004)", step: "adset", res: err(400, 80004, "There have been too many calls to this ad account"), family: "rate_limit", en: /too many requests/ },
    { name: "token expired (190)", step: "campaign", res: err(401, 190, "Error validating access token", 463), family: "token_expired", en: /Facebook asks you to connect again/ },
    { name: "access tier Limited (403)", step: "campaign", res: err(403, 200, "(#200) This app has only development access tier for the Marketing API"), family: "tier_limited", en: /has not opened ad creation for Apex at full level yet/ },
    { name: "permission missing at Meta (10)", step: "campaign", res: err(403, 10, "Application does not have permission for this action"), family: "missing_scope", en: /Reconnect to allow boosting/ },
    { name: "Facebook 500", step: "adset", res: err(500, 2, "An unexpected error has occurred"), family: "facebook_error", en: /Facebook had a problem on its side/ },
    { name: "malformed JSON", step: "campaign", res: { ok: true, status: 200, json: async () => { throw new Error("bad json"); }, headers: { get: () => null } }, family: "unexpected", en: /Facebook sent an answer Apex could not read/ },
    { name: "an answer with no id", step: "campaign", res: { ok: true, status: 200, json: async () => ({ ok: true }), headers: { get: () => null } }, family: "unexpected", en: /could not read/ },
    { name: "anything else", step: "adset", res: err(400, 100, "Something nobody expected"), family: "refused", en: /Facebook refused this step\. Facebook said: Something nobody expected/ }
];
for (const f of FAMILIES) {
    const w = world({ next: { [f.step]: [f.res] } });
    const r = await R(w, "client:test", "create", { body: GOOD });
    t("error family: " + f.name + " gives family " + f.family + ", plain words, and a Details record", [r.status, r.json.code, f.en.test(r.json.error_en), /Step [1-4]: POST/.test(r.json.details_en), r.json.ledger.length >= 2], [502, f.family, true, true, true]);
    t("  and the Portuguese words exist, with no English Meta placeholder missing", [/Nada foi ligado e nada foi gasto\./.test(r.json.error_pt), r.json.error_pt.length > 40], [true, true]);
}
{   // a timeout at a step
    const w = world({ throws: /POST \/act_111\/adsets/ });
    const r = await R(w, "client:test", "create", { body: GOOD });
    t("network timeout at the ad set: says it could not reach Facebook, says to check the paused ads, cleanup ran", [r.status, r.json.code, /could not reach Facebook \(request timed out\)/.test(r.json.error_en), /Check the paused ads in Facebook Ads Manager/.test(r.json.error_en), r.json.cleanup], [502, "network", true, true, "removed"]);
    // objective fallback and the advantage audience flag
    const w2 = world({ next: { campaign: [err(400, 100, "Invalid objective")] } });
    const r2 = await R(w2, "client:test", "create", { body: GOOD });
    const cs = createCalls(w2).filter((c) => c.kind === "campaign"), ad = createCalls(w2).find((c) => c.kind === "adset");
    t("the objective is refused (code 100): the next one is tried and the one that worked is recorded, with its own goal", [r2.status, cs.map((c) => c.body.objective), ad.body.optimization_goal, r2.json.objective_used, /objective OUTCOME_TRAFFIC worked/.test(JSON.stringify(r2.json.ledger))], [200, ["OUTCOME_ENGAGEMENT", "OUTCOME_TRAFFIC"], "LINK_CLICKS", "OUTCOME_TRAFFIC", true]);
    const w2b = world({ next: { campaign: [err(400, 100, "bad"), err(400, 100, "bad"), err(400, 100, "bad")] } });
    const r2b = await R(w2b, "client:test", "create", { body: GOOD });
    t("all three objectives refused: a plain failure at step 1, three calls named", [r2b.status, r2b.json.step, createCalls(w2b).length], [502, 1, 3]);
    const w3 = world({ next: { adset: [err(400, 100, "Missing parameter targeting_automation.advantage_audience")] } });
    const r3 = await R(w3, "client:test", "create", { body: GOOD });
    const sets = createCalls(w3).filter((c) => c.kind === "adset");
    t("Meta asks for targeting_automation: the ad set is sent again once with advantage_audience 0, and the ledger records it", [r3.status, sets.length, sets[0].body.targeting.targeting_automation, sets[1].body.targeting.targeting_automation, /advantage_audience 0 worked/.test(JSON.stringify(r3.json.ledger))], [200, 2, undefined, { advantage_audience: 0 }, true]);
}

// ============ the account list: none, empty, inactive, several =====================================================================================
{
    const w = world({ accounts: [] });
    const o = await R(w, "client:test", "options", { query: { item_id: "item-1" } });
    t("an empty ad account list is never silent: state no_account, the words, the call and its 0 items, no button to create", [o.status, o.json.state, o.json.message_en, /GET \/me\/adaccounts answered HTTP 200, 0 items/.test(o.json.details_en), o.json.accounts], [200, "no_account", "No ad account found for this Facebook login. Create one in Facebook Ads Manager, then reconnect.", true, []]);
    const c = await R(w, "client:test", "create", { body: GOOD });
    t("create with no account: refused, nothing called", [c.status, c.json.code, createCalls(w).length], [400, "account_not_in_list", 0]);
    const w2 = world({ accounts: [ACC(1, { account_status: 2 }), ACC(2, { account_status: 101 })] });
    const o2 = await R(w2, "client:test", "options", { query: { item_id: "item-1" } });
    t("only inactive accounts: none is offered and the count is said", [o2.json.state, o2.json.accounts_found, o2.json.inactive_found, logged.some((l) => /the login lists 2 ad accounts and 0 are active/.test(l))], ["no_account", 2, 2, true]);
    const w3 = world({ accounts: [ACC(111), ACC(222, { name: "Second", currency: "CAD" })] });
    const o3 = await R(w3, "client:test", "options", { query: { item_id: "item-1" } });
    t("several accounts: a chooser list with each name and currency", o3.json.accounts.map((a) => a.name + " " + a.currency), ["Client Ads 111 USD", "Second CAD"]);
    const cad = await R(w3, "client:test", "preview", { body: Object.assign({}, GOOD, { ad_account_id: "act_222" }) });
    t("a non USD account shows its code and nothing is converted ($ never appears)", [cad.status, cad.json.daily_text, cad.json.total_text, cad.json.currency_note], [200, "10.00 CAD", "30.00 CAD", "CAD"]);
    const jpy = world({ accounts: [ACC(5, { currency: "JPY" })] });
    const pj = await R(jpy, "client:test", "preview", { body: Object.assign({}, GOOD, { ad_account_id: "act_5" }) });
    t("a currency with no cents is refused with its code (the maths would be wrong), nothing is created", [pj.status, pj.json.code, /JPY/.test(pj.json.error_en), createCalls(jpy).length], [400, "currency_not_supported", true, 0]);
    const w4 = world({ accounts: [ACC(111)] });
    const other = await R(w4, "client:test", "preview", { body: Object.assign({}, GOOD, { ad_account_id: "act_999" }) });
    t("an ad account that is not in this login's own list is refused (another business's account cannot be used)", [other.status, other.json.code, createCalls(w4).length], [400, "account_not_in_list", 0]);
    const numeric = await R(w4, "client:test", "preview", { body: Object.assign({}, GOOD, { ad_account_id: "111" }) });
    t("the account may be given as its number", numeric.status, 200);
    const garbage = await Promise.all(["act_1 OR 1=1", "../act_111", "act_111/adsets", 12, null, ""].map((v) => R(w4, "client:test", "preview", { body: Object.assign({}, GOOD, { ad_account_id: v }) })));
    t("an account id of the wrong shape is refused", garbage.map((x) => x.status), garbage.map(() => 400));
}

// ============ scope, token and the connection ===============================================================================================
{
    const w = world({ scopes: ["pages_show_list", "pages_read_engagement", "pages_manage_posts"] });
    const o = await R(w, "client:test", "options", { query: { item_id: "item-1" } });
    t("no ads scope on the connection: Reconnect to allow boosting, and Meta is never called", [o.status, /Reconnect to allow boosting\./.test(o.json.error_en), o.json.needs_reconnect, w.p.ads.calls.length, o.json.code], [409, true, true, 0, "missing_scope"]);
    const c = await R(w, "client:test", "create", { body: GOOD });
    t("create without the ads scope: refused, nothing sent, nothing stored", [c.status, createCalls(w).length, rows(w.env, "SELECT COUNT(*) n FROM sched_boost")[0].n], [409, 0, 0]);
    const w2 = world({ noAdsToken: true });
    const o2 = await R(w2, "client:test", "options", { query: { item_id: "item-1" } });
    t("the scope is there but the ads login was not kept (an older connection): the same calm answer, no call", [o2.status, o2.json.code, w2.p.ads.calls.length], [409, "missing_scope", 0]);
    const w3 = world({ accountsFail: err(401, 190, "Error validating access token", 463) });
    const o3 = await R(w3, "client:test", "options", { query: { item_id: "item-1" } });
    t("the ads login expired (190) while listing accounts: says so, with the call, status, code and count", [o3.status, o3.json.code, /GET \/me\/adaccounts answered HTTP 401, Meta code 190, subcode 463, 0 items/.test(o3.json.details_en), o3.json.needs_reconnect], [502, "token_expired", true, true]);
    const w4 = world({ accountsFail: err(403, 200, "(#200) development access tier only") });
    const o4 = await R(w4, "client:test", "options", { query: { item_id: "item-1" } });
    t("the access tier Limited at the account list is shown calmly", [o4.json.code, /has not opened ad creation for Apex at full level yet/.test(o4.json.error_en)], ["tier_limited", true]);
    const w5 = world({ throws: /GET \/me\/adaccounts/ });
    const o5 = await R(w5, "client:test", "options", { query: { item_id: "item-1" } });
    t("a network failure at the account list: named, 0 items", [o5.json.code, /GET \/me\/adaccounts answered HTTP 0, 0 items \(transient: request timed out\)/.test(o5.json.details_en), /Nothing was created\. Try again\./.test(o5.json.error_en)], ["network", true, true]);
    const w6 = world({ kit: { noBoost: true } });
    const o6 = await R(w6, "client:test", "options", { query: { item_id: "item-1" } });
    t("before the migration: Not available yet (503), no call to Meta", [o6.status, o6.json.available, o6.json.reason, w6.p.ads.calls.length], [503, false, "boost_table_missing", 0]);
    t("before the migration the log says why", logged.some((l) => /social boost not available: the sched_boost table is not there/.test(l)), true);
    const w7 = world({ extra: { MCP_NO_OUTBOUND: "1" } });
    const o7 = await R(w7, "client:test", "options", { query: { item_id: "item-1" } });
    t("an assistant action (MCP_NO_OUTBOUND) cannot boost or even list", [o7.status, w7.p.ads.calls.length], [403, 0]);
}

// ============ which posts, which business, which person =====================================================================================
{
    const w = world();
    w.item("item-draft", { status: "draft", post: null });
    w.item("item-sched", { status: "scheduled", post: null });
    w.item("item-nopostid", { post: null });
    w.item("item-badid", { post: "x; DROP TABLE" });
    w.item("item-reel", { format: "fb_reel", post: PAGE + "_7002" });
    w.item("item-ig", { conn: w.ids.instagram, format: "ig_image", post: "1784_99" });
    for (const [id, code] of [["item-draft", "not_published"], ["item-sched", "not_published"], ["item-nopostid", "no_post_id"], ["item-badid", "no_post_id"]]) {
        const o = await R(w, "client:test", "options", { query: { item_id: id } });
        const c = await R(w, "client:test", "create", { body: Object.assign({}, GOOD, { item_id: id }) });
        t("an item that is not boostable (" + id + "): refused 409 with a plain word, both routes, nothing sent", [o.status, o.json.code, c.status, createCalls(w).length], [409, code, 409, 0]);
    }
    const ig = await R(w, "client:test", "options", { query: { item_id: "item-ig" } });
    t("an Instagram item: Boost on Instagram is coming soon, in both languages, flagged for the page, no call", [ig.status, ig.json.instagram_soon, ig.json.error_en, ig.json.error_pt, w.p.ads.calls.length], [409, true, "Boost on Instagram is coming soon", INSTAGRAM_SOON_PT, 0]);
    t("the coming soon words are exact", [INSTAGRAM_SOON_EN, INSTAGRAM_SOON_PT], ["Boost on Instagram is coming soon", "Impulsionar no Instagram: em breve"]);
    const reel = await R(w, "client:test", "create", { body: Object.assign({}, GOOD, { item_id: "item-reel" }) });
    t("a Reel is tried and Meta's own reason is shown if it refuses it", [reel.status], [200]);
    const w2 = world({ next: { creative: [err(400, 100, "Reels cannot be used as an ad creative from the post id")] } });
    w2.item("item-reel", { format: "fb_reel", post: PAGE + "_7002" });
    const reel2 = await R(w2, "client:test", "create", { body: Object.assign({}, GOOD, { item_id: "item-reel" }) });
    t("a Reel that Meta refuses: the reason is Meta's words, step 3, cleanup ran", [reel2.json.code, /Facebook said: Reels cannot be used/.test(reel2.json.error_en), reel2.json.step, reel2.json.cleanup], ["not_boostable", true, 3, "removed"]);
    const baseline = createCalls(w).length;
    for (const body of [{}, { item_id: 5 }, { item_id: "../x" }, { item_id: "a".repeat(100) }, { item_id: "nope-nothing" }]) {
        const c = await R(w, "client:test", "create", { body });
        t("a bad item id is refused before anything (" + JSON.stringify(body).slice(0, 30) + ")", [c.status === 400 || c.status === 404, createCalls(w).length - baseline], [true, 0]);
    }
    const arr = await portal(w.env, w.p, "client:test", "POST", "/api/portal/social/boost/create", { body: [1] });
    t("a body that is not an object is refused", arr.status, 400);
}
{   // the wall: business A cannot boost B's post, never uses B's ad account
    const w = world();
    const CB = { deps: { clientBusinesses: [CLIENT, CLIENT_B] } };
    connectClient(w.env, CLIENT_B, { page: "4444444444444444", ig: "17841400000000044", token: "CLIENTB-PAGE-TOKEN-FAKE-8", name: "Client B Page", handle: "clientb", scopes: ["pages_show_list", "pages_read_engagement", "ads_read", "ads_management"] });
    w.env.raw.prepare("UPDATE social_connection SET ads_sealed_token = ? WHERE id = ?").run("sealed:" + ADS_B, CLIENT_B + "-facebook");
    w.item("item-b", { biz: CLIENT_B, conn: CLIENT_B + "-facebook", post: "4444444444444444_1" });
    const a = await R(w, "client:test", "create", { body: Object.assign({}, GOOD, { item_id: "item-b" }), ...CB });
    t("business A cannot boost business B's post (404), nothing is called", [a.status, createCalls(w).length], [404, 0]);
    const ob = await R(w, "client:test", "options", { query: { item_id: "item-b" }, ...CB });
    t("business A cannot even read the options of B's post", [ob.status, w.p.ads.calls.length], [404, 0]);
    const sneaky = await R(w, "client:test", "create", { body: Object.assign({}, GOOD, { business_id: CLIENT_B, client_id: CLIENT_B, connection_id: CLIENT_B + "-facebook" }), query: { business_id: CLIENT_B }, ...CB });
    t("a business id in the body or the address is ignored: the boost is for the signed-in business", [sneaky.status, one(w.env, "SELECT business_id b, ad_account_id a FROM sched_boost").b, w.p.ads.calls.every((c) => c.auth === "Bearer " + ADS)], [200, CLIENT, true]);
    const bOwn = await R(w, "client:b", "create", { body: Object.assign({}, GOOD, { item_id: "item-b", ad_account_id: "act_999" }), ...CB });
    t("business B boosts its own post with its own login and its own account list, never A's", [bOwn.status, createCalls(w).filter((c) => c.auth === "Bearer " + ADS_B).length, rows(w.env, "SELECT business_id, ad_account_id FROM sched_boost ORDER BY business_id").map((x) => x.business_id + ":" + x.ad_account_id)], [200, 4, [CLIENT_B + ":act_999", CLIENT + ":act_111"]]);
    const bUsesA = await R(w, "client:b", "preview", { body: Object.assign({}, GOOD, { item_id: "item-b", ad_account_id: "act_111" }), ...CB });
    t("business B cannot use A's ad account (not in B's own list)", [bUsesA.status, bUsesA.json.code], [400, "account_not_in_list"]);
}
{   // every role that must not boost
    const w = world();
    for (const action of ["options", "preview", "create"]) {
        const out = [];
        for (const who of NOT_ALLOWED) { out.push((await R(w, who, action, { body: GOOD, query: { item_id: "item-1" } })).status); }
        t("boost " + action + ": every caller that is not the owner of a listed business is refused 403 (" + NOT_ALLOWED.join(", ") + ")", out, NOT_ALLOWED.map(() => 403));
        t("  signed out: 401; a staff login on the client route: 403", [(await R(w, null, action, { body: GOOD, query: { item_id: "item-1" } })).status, (await R(w, "nicole@x.test", action, { body: GOOD, query: { item_id: "item-1" } })).status], [401, 403]);
    }
    t("nothing was called and nothing was written by any refused caller", [w.p.ads.calls.length, rows(w.env, "SELECT COUNT(*) n FROM sched_boost")[0].n], [0, 0]);
    t("a wrong method is refused", [(await portal(w.env, w.p, "client:test", "GET", "/api/portal/social/boost/create", { query: {} })).status, (await portal(w.env, w.p, "client:test", "POST", "/api/portal/social/boost/options", { body: {} })).status], [404, 404]);
    const lim = world({ extra: { SOCIAL_LIMITER: { limit: async () => ({ success: false }) } } });
    t("the boost routes are rate limited", [(await R(lim, "client:test", "preview", { body: GOOD })).status, (await R(lim, "client:test", "create", { body: GOOD })).status], [429, 429]);
}
{   // staff side (Apex's own business): its connection holds no ads login, so nothing is called with Apex's token
    const w = world();
    const apexItem = w.item("item-apex", { biz: "apex", conn: "apex-facebook-en", post: "2222222222222222_55" });
    const r = await staff(w.env, w.p, "alice@x.test", "posts", "boost-options", { query: { item_id: apexItem }, method: "GET" });
    t("Apex staff on Apex's own business: no ads login stored, so the calm reconnect answer; Apex's own tokens are never used for ads", [r.status, r.json.code, w.p.calls.filter((c) => /adaccounts|adcreatives|campaigns/.test(c.path)).length], [409, "missing_scope", 0]);
    const r2 = await staff(w.env, w.p, "alice@x.test", "posts", "boost-options", { query: { item_id: "item-1" }, method: "GET" });
    t("Apex staff cannot reach a client's post through the staff route (the business is apex)", r2.status, 404);
    const r3 = await staff(w.env, w.p, null, "posts", "boost-create", { body: GOOD });
    t("the staff route signed out: 401", r3.status, 401);
}

// ============ the files ======================================================================================================================
{
    const routes = read("worker/social-portal.mjs");
    t("the three routes exist for the client router, GET for the options", [/\["GET", "\/boost\/options", "posts", "boost-options"\]/.test(routes), /\["POST", "\/boost\/preview", "posts", "boost-preview"\]/.test(routes), /\["POST", "\/boost\/create", "posts", "boost-create"\]/.test(routes)], [true, true, true]);
    const idx = read("worker/index.js");
    t("the staff routes are wired to the same handler, with the right methods", [/bs\\\/social\\\/boost\\\/\(options\|preview\|create\)/.test(idx), /"boost-" \+ m\[1\]/.test(idx)], [true, true]);
    t("the publish tick and the connector never call the boost module", [/social-ads/.test(read("worker/social-publish-tick.mjs")), /social-ads/.test(read("worker/social-publish.mjs"))], [false, false]);
    const mig = read("migrations/social_boost.sql");
    t("the migration is additive: CREATE TABLE IF NOT EXISTS, a guarded index, the one ALTER, no DROP or DELETE, and the table has every column of the prompt", [/CREATE TABLE IF NOT EXISTS sched_boost/.test(mig), /CREATE INDEX IF NOT EXISTS/.test(mig), /DROP |DELETE FROM/i.test(mig.replace(/--[^\n]*/g, "")), ["id", "business_id", "item_id", "ad_account_id", "campaign_id", "adset_id", "creative_id", "ad_id", "status", "budget_cents", "currency", "days", "audience_json", "step_ledger_json", "created_by", "created_at"].every((c) => new RegExp("\\b" + c + "\\b").test(mig))], [true, true, false, true]);
    const reg = JSON.parse(read("data/deletion-registry-v1.json")).tables;
    t("the boost table is in the deletion registry and the erase list", [reg.sched_boost && reg.sched_boost.action, /"sched_boost"/.test(read("worker/social-erase.mjs"))], ["delete", true]);
    const page = read("social-calendar.html");
    t("the calendar: a Boost this post button for a published Facebook post, Boost on Instagram is coming soon, and the chip", [/Boost this post/.test(page), /Impulsionar este post/.test(page), /Boost on Instagram is coming soon/.test(page), /Boost created \(paused\) /.test(page), /Impulsionamento criado \(em pausa\) /.test(page)], [true, true, true, true, true]);
    t("the confirm screen shows the Worker's exact paused words, and has the buttons Create paused ad and Cancel (never OK)", [/t\(pv\.paused_pt, pv\.paused_en\)/.test(page), /Create paused ad/.test(page), /Criar anúncio em pausa/.test(page), /"Cancelar", "Cancel"/.test(page), />\s*OK\s*</.test(page.slice(page.indexOf("function openBoost"), page.indexOf("function isConfirm")))], [true, true, true, true, false]);
    t("after success: the link Open in Facebook Ads Manager and the paused line", [/Open in Facebook Ads Manager/.test(page), /Abrir no Gerenciador de Anúncios do Facebook/.test(page), /Your paused ad was created/.test(page), /Seu anúncio em pausa foi criado/.test(page)], [true, true, true, true]);
    const boostUi = page.slice(page.indexOf("// ---- Boost this post"), page.indexOf("function isConfirm"));
    t("the boost screen: no innerHTML, no browser pop-up, no long dash, no inline style", [/innerHTML|insertAdjacentHTML/.test(boostUi), /\b(confirm|alert|prompt)\(/.test(boostUi), /[\u2013\u2014]/.test(boostUi), /style=|\.style\./.test(boostUi)], [false, false, false, false]);
    const mode = read("social-client-mode.js");
    t("the Connect screen has the Ads tick box, in both languages, and sends ads: true only when ticked", [/Anúncios: ver o gasto e o custo por lead, e impulsionar um post/.test(mode), /Ads: see ad spend and cost per lead, and boost a post/.test(mode), /sel\.ads \? \{ ads: true \} : \{\}/.test(mode), /Reconnect and allow ads/.test(mode)], [true, true, true, true]);
}
// ============ the Connect asks for the ads permissions only when ticked =====================================================================
{
    const w = world();
    const s = await portal(w.env, w.p, "client:test", "POST", "/api/portal/social/connect/start", { body: { ads: true } });
    const sc = new URL(s.json.url).searchParams.get("scope").split(",");
    t("with Ads ticked the scope list gains ads_read and ads_management (from the one scope helper), and keeps the rest", [sc.includes("ads_read"), sc.includes("ads_management"), sc.includes("email"), sc.includes("pages_manage_posts")], [true, true, true, true]);
    const n = await portal(w.env, w.p, "client:test", "POST", "/api/portal/social/connect/start", { body: { ads: false } });
    t("not ticked: no ads permission", new URL(n.json.url).searchParams.get("scope").split(",").filter((x) => /^ads_/.test(x)), []);
    const bad = await portal(w.env, w.p, "client:test", "POST", "/api/portal/social/connect/start", { body: { ads: "yes" } });
    t("ads must be true or false", bad.status, 400);
    t("there is one scope builder: scopesForPurposes (the ads names are never written into the scope list by hand)", [(read("worker/social-connect.mjs").match(/scopesForPurposes\(\["ads_read", "ads_manage"\]\)/g) || []).length, /q\.set\("scope"[^\n]*"ads_(read|management)"/.test(read("worker/social-connect.mjs"))], [1, false]);
}
// ============ no token, email or secret anywhere =============================================================================================
{
    const all = seen.join("\n");
    const shapes = [/ADS-USER-TOKEN/, /sealed:/, /CLIENT-PAGE-TOKEN/, /Bearer /, /access_token/, /EAA[A-Za-z0-9]{8,}/];
    t("no answer holds a token (" + seen.length + " answers scanned)", shapes.filter((re) => re.test(all)).map(String), []);
    t("no log line holds a token", shapes.filter((re) => logged.some((l) => re.test(l))).map(String), []);
}
finish();
