// Part 2: ad spend and cost per lead on the lead source screen (ads_read, read only).
// The real read (worker/social-ads-read.mjs) on an in-memory SQLite with the real Lead Sync tables, a FAKE Graph, the real route cut
// out of worker/index.js, and the real client allowlist. No network, no real token, no real ad account.
//   node scripts/test-social-ads-read.mjs
import { readFileSync } from "node:fs";
import { makeDb, build, hasFn } from "./fixtures/d1-shim.mjs";
import { adsReadForClient, clearAdsReadCache, centsOf, formatMoney, costPerLead, joinLeads, leadWindow, stateOfFailure, ledgerText } from "../worker/social-ads-read.mjs";
import { RANGES, CACHE_MS } from "../worker/social-ads-constants.mjs";

let pass = 0, fail = 0;
const realLog = console.log.bind(console);
const logged = [];
console.log = (...a) => { logged.push(a.map(String).join(" ")); };
console.error = console.log;
const ok = (c, m, d) => { realLog((c ? "PASS  " : "FAIL  ") + m + (c || d === undefined ? "" : "\n        got " + JSON.stringify(d))); if (c) { pass++; } else { fail++; } };
const root = new URL("../", import.meta.url);
const read = (f) => readFileSync(new URL(f, root), "utf8");
const sqlOf = (t) => t.replace(/^\s*--[^\n]*$/gm, "").split(";").filter((x) => x.trim());

const TOKEN_A = "EAAADSTOKENAAAA1111", TOKEN_B = "EAAADSTOKENBBBB2222";
const NOW = Date.parse("2027-01-02T15:00:00Z");
const open = async (env, sealed) => (String(sealed).startsWith("sealed:") ? String(sealed).slice(7) : null);

// ---- the world: the Lead Sync tables, two businesses, a fake Graph ----------------------------------------------------------------------
function world(opts) {
    const o = opts || {};
    const d = makeDb();
    d.raw.exec("CREATE TABLE gm_leads (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')))");
    sqlOf(read("migrations/meta_lead_ads.sql")).forEach((s) => d.raw.exec(s));
    if (!o.noLeadColumns) { try { d.raw.exec("ALTER TABLE gm_leads ADD COLUMN meta_campaign_name TEXT"); } catch (e) { /* already there from the lead ads migration */ } }
    sqlOf(read("migrations/meta_connected_email.sql")).filter((x) => /gm_meta_connections/.test(x)).forEach((x) => d.raw.exec(x));
    d.raw.prepare("INSERT INTO gm_meta_connections (client_id, token_sealed, granted_scopes) VALUES ('c1', ?, ?)").run("sealed:" + TOKEN_A, JSON.stringify(o.scopesA || ["pages_show_list", "ads_read"]));
    d.raw.prepare("INSERT INTO gm_meta_connections (client_id, token_sealed, granted_scopes) VALUES ('c2', ?, ?)").run("sealed:" + TOKEN_B, JSON.stringify(["pages_show_list", "ads_read"]));
    return d;
}
const lead = (d, client, campaign, daysAgo) => d.raw.prepare("INSERT INTO gm_leads (id, client_id, meta_campaign_name, created_at) VALUES (?, ?, ?, ?)").run(Math.random().toString(36).slice(2), client, campaign, new Date(NOW - daysAgo * 86400000).toISOString().replace("T", " ").slice(0, 19));
const json = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body });
// script: { accounts, insights: { "act_1": [...] }, fail: { path: response } }
function graph(script) {
    const g = { calls: [], fetch: null };
    g.fetch = async (url, init) => {
        const u = new URL(url);
        const path = u.pathname.replace(/^\/v\d+\.\d+/, "");
        const auth = init && init.headers && init.headers.Authorization;
        g.calls.push({ path, auth, method: init.method, query: Object.fromEntries(u.searchParams) });
        const s = script[auth] || script.any || {};
        if (s.throws) { const e = new Error(s.throws); e.name = s.throws === "timeout" ? "AbortError" : "TypeError"; throw e; }
        if (s.raw && s.raw[path]) { return s.raw[path]; }
        if (path === "/me/adaccounts") { return s.accountsFail ? s.accountsFail : json({ data: s.accounts || [] }); }
        const m = /^\/(act_\d+)\/insights$/.exec(path);
        if (m) { if (s.insightsFail) { return s.insightsFail; } return json({ data: (s.insights && s.insights[m[1]]) || [], paging: s.paging }); }
        return json({ error: { message: "unknown path in the fake", code: 1 } }, 500);
    };
    return g;
}
const ACC = (id, extra) => Object.assign({ id: "act_" + id, name: "Zeta Pools Ads", account_status: 1, currency: "USD" }, extra || {});
const ROW = (id, name, spend, extra) => Object.assign({ campaign_id: String(id), campaign_name: name, spend, impressions: "1200", clicks: "34" }, extra || {});
const go = (d, g, range, client, extra) => adsReadForClient({ DB: d.DB }, { fetch: g.fetch, open, now: () => NOW }, client || "c1", range || "30d", extra);

// ============ the small pieces ===================================================================================================================
ok(centsOf("12.345") === 1235 && centsOf("1234.5") === 123450 && centsOf("0") === 0 && centsOf("7") === 700 && centsOf("0.004") === 0 && centsOf("0.005") === 1, "centsOf: half up on the digits, no float error");
ok(["", "abc", "-5", "1e3", "1,234.50", "$5", null, undefined, "12.34.56", "1".repeat(20)].every((v) => centsOf(v) === null), "centsOf: anything that is not a plain amount is null");
ok(formatMoney(123450, "USD") === "$1,234.50" && formatMoney(0, "USD") === "$0.00" && formatMoney(5, "USD") === "$0.05" && formatMoney(100000000, "USD") === "$1,000,000.00", "formatMoney: US dollars $1,234.50");
ok(formatMoney(123450, "CAD") === "1,234.50 CAD" && formatMoney(5, "eur") === "0.05 EUR", "formatMoney: another currency shows its code and is never converted");
ok(costPerLead(10000, 4) === 2500 && costPerLead(10000, 3) === 3333 && costPerLead(10001, 2) === 5001 && costPerLead(10000, 0) === null && costPerLead(0, 5) === 0 && costPerLead(100, null) === null, "costPerLead: integer half up, zero leads is null (never a division by zero)");
{
    const j = joinLeads([{ name: "Roof Repair", spend_cents: 5000, currency: "USD" }, { name: "Nobody", spend_cents: 100, currency: "USD" }], [{ name: "  roof   REPAIR ", n: 2 }, { name: "Other", n: 3 }]);
    ok(j.rows[0].leads === 2 && j.rows[0].cpl_cents === 2500 && j.rows[0].cpl_text === "$25.00" && j.rows[1].leads === 0 && j.rows[1].cpl_cents === null && j.rows[1].no_leads === true && j.unmatched_leads === 3, "joinLeads: matched by campaign name (case and spaces ignored), zero leads, unmatched leads counted", j);
}
ok(RANGES["7d"] === "last_7d" && RANGES["30d"] === "last_30d" && RANGES.month === "this_month", "the three ranges map to Meta's presets");
ok(JSON.stringify(leadWindow("7d", NOW)) === JSON.stringify({ since: "2026-12-26 00:00:00", until: "2027-01-02 00:00:00", from_day: "2026-12-26", to_day: "2027-01-01" }) && JSON.stringify(leadWindow("30d", NOW)) === JSON.stringify({ since: "2026-12-03 00:00:00", until: "2027-01-02 00:00:00", from_day: "2026-12-03", to_day: "2027-01-01" }) && JSON.stringify(leadWindow("month", NOW)) === JSON.stringify({ since: "2027-01-01 00:00:00", until: null, from_day: "2027-01-01", to_day: "2027-01-02" }), "the lead window of each range is the SAME days as the spend: last 7 and 30 days end yesterday (today is left out), this month runs to today");

// ============ states =============================================================================================================================
{   // (a) real data with matching leads
    clearAdsReadCache();
    const d = world(); lead(d, "c1", "Roof Repair", 2); lead(d, "c1", "Roof Repair", 3); lead(d, "c1", "roof repair", 4); lead(d, "c1", "Roof Repair", 5); lead(d, "c1", "Old", 90); lead(d, "c1", "Unmatched Ad", 2);
    const g = graph({ any: { accounts: [ACC(1)], insights: { act_1: [ROW(11, "Roof Repair", "100.00", { cost_per_action_type: [{ action_type: "lead", value: "24.99" }] }), ROW(12, "Gutters", "1234.5")] } } });
    const r = await go(d, g);
    ok(r.state === "ok" && r.rows.length === 2 && r.account.name === "Zeta Pools Ads", "real data: state ok with one row per campaign", [r.state, r.rows.length]);
    const roof = r.rows.find((x) => x.name === "Roof Repair"), gut = r.rows.find((x) => x.name === "Gutters");
    ok(roof.spend_text === "$100.00" && roof.leads === 4 && roof.cpl_text === "$25.00" && roof.meta_cpl_text === "$24.99" && roof.clicks === 34 && roof.impressions === 1200, "real data: spend, leads Apex holds (4, the older one is outside the range), cost per lead $25.00, Meta's own number only as a secondary label", roof);
    ok(gut.spend_text === "$1,234.50" && gut.leads === 0 && gut.cpl_cents === null && gut.cpl_text === "" && gut.no_leads === true, "spend with zero leads: a dash (no cost per lead) and no_leads, no division by zero", gut);
    ok(r.totals.spend_text === "$1,334.50" && r.totals.leads === 4 && r.totals.cpl_text === "$333.63" && r.unmatched_leads === 1 && r.matched_by === "name", "totals row, the unmatched lead counted, matched by name", r.totals);
    ok(g.calls.length === 2 && g.calls[0].path === "/me/adaccounts" && g.calls[1].path === "/act_1/insights" && g.calls[1].query.level === "campaign" && g.calls[1].query.date_preset === "last_30d" && /spend/.test(g.calls[1].query.fields) && g.calls.every((c) => c.auth === "Bearer " + TOKEN_A && c.method === "GET"), "two GET calls with the business's own token: the account list, then the campaign insights", g.calls);
    ok(r.ledger.length === 2 && r.ledger[0].items === 1 && r.ledger[1].items === 2 && r.ledger.every((s) => s.ok && s.http === 200) && /GET \/me\/adaccounts answered HTTP 200, 1 items; GET \/act_1\/insights answered HTTP 200, 2 items/.test(r.details_en), "the ledger names each call, status and item count", r.details_en);
    ok(logged.some((l) => /social ads read for c1 \(ok\): GET \/me\/adaccounts answered HTTP 200, 1 items/.test(l)), "the log has the same record");
    // the cache: a second open does not call Meta
    const again = await go(d, g);
    ok(again.cached === true && g.calls.length === 2 && again.rows.length === 2, "the second open inside 15 minutes is served from the cache: no call to Meta");
    const later = await adsReadForClient({ DB: d.DB }, { fetch: g.fetch, open, now: () => NOW + CACHE_MS + 1 }, "c1", "30d");
    ok(later.cached === false && g.calls.length === 4, "after 15 minutes it asks Meta again");
    await go(d, g, "7d");
    ok(g.calls.length === 6 && g.calls[5].query.date_preset === "last_7d", "another range is its own cache entry");
    const fresh = await go(d, g, "30d", "c1", { fresh: true });
    ok(fresh.cached === false, "a fresh read can be forced");
    await go(d, g, "30d");
    d.raw.exec("DELETE FROM gm_meta_connections WHERE client_id = 'c1'");
    const gone = await go(d, g, "30d");
    ok(gone.state === "not_connected" && gone.cached === false && gone.rows.length === 0, "a disconnect ends the cache at once: the numbers of a disconnected business are never served", gone.state);
    d.raw.prepare("INSERT INTO gm_meta_connections (client_id, token_sealed, granted_scopes) VALUES ('c1', ?, ?)").run("sealed:" + TOKEN_A + "NEW", JSON.stringify(["ads_read"]));
    const n2 = g.calls.length;
    const re = await go(d, g, "30d");
    ok(re.cached === false && g.calls.length === n2 + 2, "a reconnect (a new stored login) also asks Meta again");
}
{   // (b) account found, no spend
    clearAdsReadCache();
    const d = world();
    const g = graph({ any: { accounts: [ACC(1)], insights: { act_1: [] } } });
    const r = await go(d, g);
    ok(r.state === "no_spend" && r.account.name === "Zeta Pools Ads" && r.rows.length === 0 && r.ledger[1].items === 0 && /GET \/act_1\/insights answered HTTP 200, 0 items/.test(r.details_en), "account found, no spend: its own state, the empty insights call says 0 items", [r.state, r.details_en]);
    const g2 = graph({ any: { accounts: [ACC(1)], insights: { act_1: [ROW(1, "Paused", "0.00")] } } });
    ok((await go(d, g2, "7d")).state === "no_spend", "rows with zero spend are also no spend (zeros never look like real data)");
}
{   // (c) no ad account
    clearAdsReadCache();
    const d = world();
    const r = await go(d, graph({ any: { accounts: [] } }));
    ok(r.state === "no_account" && r.accounts_found === 0 && r.ledger.length === 1 && r.ledger[0].items === 0 && /GET \/me\/adaccounts answered HTTP 200, 0 items/.test(r.details_en) && /GET \/me\/adaccounts respondeu HTTP 200, 0 itens/.test(r.details_pt), "no ad account: the empty list is never silent, the call and the 0 count are named in both languages", r);
    const r2 = await go(d, graph({ any: { accounts: [ACC(1, { account_status: 2 }), ACC(2, { account_status: 101 })] } }), "7d");
    ok(r2.state === "no_account" && r2.accounts_found === 2, "only inactive accounts: no_account, and it says 2 were found", [r2.state, r2.accounts_found]);
}
{   // (d) not connected, (e) missing scope, reconnect
    clearAdsReadCache();
    const d = world();
    const g = graph({ any: {} });
    const n = await go(d, g, "30d", "c-nobody");
    ok(n.state === "not_connected" && g.calls.length === 0 && n.ledger.length === 0 && /no call to Meta was made/.test(logged[logged.length - 1]), "not connected: no call to Meta, and the log says so");
    const d2 = world({ scopesA: ["pages_show_list"] });
    const m = await go(d2, g);
    ok(m.state === "missing_scope" && m.scope_known === true && g.calls.length === 0, "missing ads_read (known from the stored permission names): missing_scope without calling Meta");
    d.raw.prepare("UPDATE gm_meta_connections SET needs_reconnect = 1 WHERE client_id = 'c1'").run();
    const nr = await go(d, g);
    ok(nr.state === "needs_reconnect" && g.calls.length === 0, "a flagged connection: needs_reconnect, no call");
    const d3 = world(); d3.raw.prepare("UPDATE gm_meta_connections SET token_sealed = 'garbage' WHERE client_id = 'c1'").run();
    const bad = await go(d3, g);
    ok(bad.state === "needs_reconnect" && bad.notes.includes("token_could_not_be_opened") && g.calls.length === 0, "a token that cannot be opened: needs_reconnect, named, no call");
    const d4 = world(); d4.raw.exec("UPDATE gm_meta_connections SET granted_scopes = NULL");
    const gu = graph({ any: { accounts: [ACC(1)], insights: { act_1: [ROW(1, "Roof", "10")] } } });
    ok((await go(d4, gu)).state === "ok" && gu.calls.length === 2, "permission names unknown (older connection): Meta is asked and decides");
    const d5 = world(); d5.raw.exec("DROP TABLE gm_meta_connections"); d5.raw.exec("CREATE TABLE gm_meta_connections (client_id TEXT PRIMARY KEY, token_sealed TEXT NOT NULL, needs_reconnect INTEGER NOT NULL DEFAULT 0)"); d5.raw.prepare("INSERT INTO gm_meta_connections (client_id, token_sealed) VALUES ('c1', ?)").run("sealed:" + TOKEN_A);
    clearAdsReadCache();
    ok((await go(d5, gu)).state === "ok", "granted_scopes column missing (migration not applied): the read still works and Meta decides");
    const d6 = world(); d6.raw.exec("DROP TABLE gm_meta_connections");
    clearAdsReadCache();
    const un = await go(d6, gu);
    ok(un.state === "not_available" && un.notes.includes("connection_read_failed") && /no such table/.test(un.why), "the connection table missing: not_available with the reason, never a 500", un);
}
// (f) Meta refused, in every way
for (const c of [
    { name: "token expired (401, code 190)", a: { accountsFail: json({ error: { message: "Error validating access token", code: 190, error_subcode: 463 } }, 401) }, state: "needs_reconnect", http: 401, code: 190 },
    { name: "403 access tier", a: { accountsFail: json({ error: { message: "(#200) Application does not have access tier for this call: development only", code: 200 } }, 403) }, state: "tier_limited", http: 403, code: 200 },
    { name: "403 permission", a: { accountsFail: json({ error: { message: "(#200) Requires ads_read permission", code: 200 } }, 403) }, state: "missing_scope", http: 403, code: 200 },
    { name: "429 rate", a: { accountsFail: json({ error: { message: "Too many calls", code: 4 } }, 429) }, state: "rate_limited", http: 429, code: 4 },
    { name: "500", a: { accountsFail: json({ error: { message: "Unexpected", code: 2 } }, 500) }, state: "unavailable", http: 500, code: 2 },
    { name: "400 refused", a: { accountsFail: json({ error: { message: "Invalid parameter", code: 100, error_subcode: 33 } }, 400) }, state: "refused", http: 400, code: 100 },
    { name: "malformed JSON", a: { accountsFail: { ok: true, status: 200, json: async () => { throw new Error("bad json"); } } }, state: "unavailable", http: 502, code: null },
    { name: "network timeout", a: { throws: "timeout" }, state: "unavailable", http: 0, code: null },
    { name: "network down", a: { throws: "network down" }, state: "unavailable", http: 0, code: null },
    { name: "insights 403 refused", a: { accounts: [ACC(1)], insightsFail: json({ error: { message: "(#10) Application does not have permission for this action", code: 10 } }, 403) }, state: "missing_scope", http: 403, code: 10, call: "GET /act_1/insights" }
]) {
    clearAdsReadCache();
    const d = world();
    const r = await go(d, graph({ any: c.a }));
    const last = r.ledger[r.ledger.length - 1];
    ok(r.state === c.state && last.http === c.http && last.code === c.code && last.ok === false && r.rows.length === 0 && r.totals === null, "Meta refused: " + c.name + " gives state " + c.state + " with no numbers (never zeros that look real)", [r.state, last]);
    ok(new RegExp((c.call || "GET /me/adaccounts").replace(/[/]/g, "\\/") + " answered HTTP " + c.http).test(r.details_en) && /items/.test(r.details_en) && /respondeu HTTP/.test(r.details_pt), "  and the details name the call, the status and the item count in both languages", r.details_en);
    ok(logged.some((l) => l.indexOf("social ads read for c1 (" + c.state + ")") !== -1 && l.indexOf("answered HTTP " + c.http) !== -1), "  and the log line says the same", logged.slice(-2));
    const show = JSON.stringify(r) + logged.slice(-3).join(" ");
    ok(!show.includes(TOKEN_A) && !/EAAADSTOKEN|Bearer/.test(show), "  and no token is in the answer or the log");
}
{   // the Graph answering with something that is not a list
    clearAdsReadCache();
    const d = world();
    const r = await go(d, graph({ any: { raw: { "/me/adaccounts": json({ nothing: true }) } } }));
    ok(r.state === "unavailable" && r.notes.includes("adaccounts_answer_had_no_data_list"), "an answer with no data list is named, not shown as an empty account list", r);
    const r2 = await go(d, graph({ any: { raw: { "/me/adaccounts": json({ data: [ACC(1)] }), "/act_1/insights": json({ nothing: true }) } } }), "7d");
    ok(r2.state === "unavailable" && r2.notes.includes("insights_answer_had_no_data_list"), "insights with no data list: named, unavailable");
}
{   // leads that cannot be counted, many campaigns, several currencies, a paging note
    clearAdsReadCache();
    const d = world({ noLeadColumns: true }); d.raw.exec("DROP TABLE gm_leads"); d.raw.exec("CREATE TABLE gm_leads (id TEXT PRIMARY KEY, client_id TEXT, created_at TEXT)");
    const r = await go(d, graph({ any: { accounts: [ACC(1)], insights: { act_1: [ROW(1, "Roof", "10.00")] } } }));
    ok(r.state === "ok" && r.rows[0].leads === null && r.rows[0].cpl_cents === null && r.notes.includes("leads_not_counted") && /no such column/.test(r.leads_why) && r.totals.cpl_cents === null, "the lead column missing (migration meta_lead_ad_fields.sql or meta_leads_live.sql not applied): spend still loads, leads are reported as not counted with the reason, never hidden", r);
    clearAdsReadCache();
    const d2 = world();
    const multi = await go(d2, graph({ any: { accounts: [ACC(1), ACC(2, { currency: "CAD", name: "Two" })], insights: { act_1: [ROW(1, "A", "5")], act_2: [ROW(2, "B", "7")] }, paging: { next: "https://x" } } }));
    ok(multi.totals === null && multi.notes.includes("several_currencies_no_total") && multi.notes.includes("more_campaigns_not_read") && multi.rows.find((x) => x.name === "B").spend_text === "7.00 CAD", "several currencies: no total row, each row in its own currency code, paging noted", multi);
}

// ============ review fixes: the same days, and which connection is needed (never a loop) ====================================================
{
    clearAdsReadCache();
    const d = world(); lead(d, "c1", "Roof", 0); lead(d, "c1", "Roof", 0); lead(d, "c1", "Roof", 3);   // two leads today, one three days ago
    const g = graph({ any: { accounts: [ACC(1)], insights: { act_1: [ROW(1, "Roof", "30.00")] } } });
    const r7 = await go(d, g, "7d");
    ok(r7.rows[0].leads === 1 && r7.rows[0].cpl_text === "$30.00" && r7.leads_from === "2026-12-26" && r7.leads_to === "2027-01-01", "the last 7 days: today's leads are NOT counted against spend that leaves today out (1 lead, $30.00), and the first and last day counted are returned", [r7.rows[0], r7.leads_from, r7.leads_to]);
    clearAdsReadCache();
    const rm = await go(d, g, "month");
    ok(rm.rows[0].leads === 2 && rm.rows[0].cpl_text === "$15.00" && rm.leads_to === "2027-01-02", "this month runs to today, so today's leads count (the 2 of today, not the one from December 30: $15.00)", [rm.rows[0], rm.leads_to]);
    ok(/same days as the spend/.test(read("gm.js")) && /mesmos dias do gasto/.test(read("gm.js")), "the screen says the leads are counted for the same days as the spend, in both languages");
}
{   // the Lead Sync login lacks ads_read: the Social Connect ads login is used; with none, ONE named connection is asked for
    const mk = (scopes, listed) => {
        const d = world({ scopesA: scopes });
        d.raw.exec("CREATE TABLE social_connection (id TEXT PRIMARY KEY, business_id TEXT NOT NULL, network TEXT, state TEXT, scopes TEXT, sealed_token TEXT, ads_sealed_token TEXT)");
        return d;
    };
    const LISTED = "test-client-temp-001";
    const addLs = (d, id, scopes) => d.raw.prepare("INSERT INTO gm_meta_connections (client_id, token_sealed, granted_scopes) VALUES (?, ?, ?)").run(id, "sealed:" + TOKEN_A, JSON.stringify(scopes));
    const addSocial = (d, ads, scopes) => d.raw.prepare("INSERT INTO social_connection (id, business_id, network, state, scopes, sealed_token, ads_sealed_token) VALUES ('sc-1', ?, 'facebook', 'connected', ?, 'sealed:PAGE', ?)").run(LISTED, JSON.stringify(scopes), ads ? "sealed:SOCIALADS" : null);
    clearAdsReadCache();
    const d1 = mk(["pages_show_list"]); addLs(d1, LISTED, ["pages_show_list"]);
    const gnone = graph({ any: {} });
    const a = await go(d1, gnone, "30d", LISTED);
    ok(a.state === "missing_scope" && a.fix === "social_connect" && gnone.calls.length === 0, "Lead Sync without ads_read and no Social ads login, a business on the Social list: missing_scope and the fix is named: the Social connection with Ads ticked, no call to Meta", [a.state, a.fix]);
    clearAdsReadCache();
    const d2 = mk(["pages_show_list"]); addLs(d2, "c9", ["pages_show_list"]);
    const b = await go(d2, gnone, "30d", "c9");
    ok(b.state === "missing_scope" && b.fix === "none", "a business with no Social tools and a Lead Sync login without ads_read: fix none (no Reconnect button is offered, so there is no loop)", [b.state, b.fix]);
    clearAdsReadCache();
    const d3 = mk(["pages_show_list"]); addLs(d3, LISTED, ["pages_show_list"]); addSocial(d3, true, ["ads_read", "ads_management"]);
    const gs = graph({ ["Bearer SOCIALADS"]: { accounts: [ACC(7, { name: "Social Ads" })], insights: { act_7: [ROW(1, "Roof", "10.00")] } } });
    const c = await adsReadForClient({ DB: d3.DB }, { fetch: gs.fetch, open, now: () => NOW, socialAppSecret: () => "APP-SECRET-SOCIAL" }, LISTED, "30d");
    ok(c.state === "ok" && c.source === "social_connect" && c.account.name === "Social Ads" && gs.calls.length === 2 && gs.calls.every((x) => x.auth === "Bearer SOCIALADS"), "the Lead Sync login lacks ads_read but the Social Connect ads login has it: the numbers are read with that login and the answer names the source", [c.state, c.source]);
    ok(gs.calls.every((x) => typeof x.query.appsecret_proof === "string" && x.query.appsecret_proof.length === 64), "the Social login's calls carry the app secret proof of the client app");
    clearAdsReadCache();
    const d4 = mk(["pages_show_list"]); addLs(d4, LISTED, ["pages_show_list"]); addSocial(d4, false, ["pages_show_list"]);
    const e = await go(d4, gnone, "30d", LISTED);
    ok(e.state === "missing_scope" && e.fix === "social_connect", "connected on Social without Ads ticked: the same one named fix", [e.state, e.fix]);
    clearAdsReadCache();
    const d5 = mk(["pages_show_list", "ads_read"]); addLs(d5, LISTED, ["pages_show_list", "ads_read"]); addSocial(d5, true, ["ads_read"]);
    const gls = graph({ ["Bearer " + TOKEN_A]: { accounts: [ACC(1)], insights: { act_1: [ROW(1, "Roof", "5")] } } });
    const f = await go(d5, gls, "30d", LISTED);
    ok(f.state === "ok" && f.source === "lead_sync", "when the Lead Sync login holds ads_read it is used first", f.source);
    clearAdsReadCache();
    const d6 = mk(["pages_show_list"]); addSocial(d6, true, ["ads_read"]);
    const g6 = graph({ ["Bearer SOCIALADS"]: { accounts: [ACC(7)], insights: { act_7: [ROW(1, "Roof", "10")] } } });
    const h = await go(d6, g6, "30d", LISTED);
    ok(h.state === "ok" && h.source === "social_connect", "no Lead Sync connection at all but a Social ads login: used", h.state);
    clearAdsReadCache();
    const d7 = mk(["pages_show_list"]); d7.raw.exec("DROP TABLE social_connection"); addLs(d7, LISTED, ["pages_show_list"]);
    const i = await go(d7, gnone, "30d", LISTED);
    ok(i.state === "missing_scope" && i.fix === "social_connect" && logged.some((l) => /the Social connection could not be read for the ads login \(no such table/.test(l)), "the Social table missing: named in the log, the same calm answer");
    const gm = read("gm.js");
    ok(/case "missing_scope"/.test(gm) && /openSocial/.test(gm) && /Abrir Social/.test(gm) && /Open Social/.test(gm) && /switchTab\("socialstats"\)/.test(gm), "the screen gives ONE button for the named connection (Open Social), and none when fix is none");
}

// ============ the wall: one business can never read another's numbers =========================================================================
{
    clearAdsReadCache();
    const d = world(); lead(d, "c1", "Roof", 1); lead(d, "c2", "Roof", 1); lead(d, "c2", "Roof", 1);
    const g = graph({ ["Bearer " + TOKEN_A]: { accounts: [ACC(1, { name: "A Ads" })], insights: { act_1: [ROW(1, "Roof", "10.00")] } }, ["Bearer " + TOKEN_B]: { accounts: [ACC(2, { name: "B Ads" })], insights: { act_2: [ROW(2, "Roof", "99.00")] } } });
    const a = await go(d, g, "30d", "c1"), b = await go(d, g, "30d", "c2");
    ok(a.account.name === "A Ads" && a.rows[0].spend_text === "$10.00" && a.rows[0].leads === 1 && b.account.name === "B Ads" && b.rows[0].spend_text === "$99.00" && b.rows[0].leads === 2, "two businesses, two tokens, two account lists, two lead counts: each sees only its own", [a.rows, b.rows]);
    ok(g.calls.filter((c) => c.path === "/act_1/insights").every((c) => c.auth === "Bearer " + TOKEN_A) && g.calls.filter((c) => c.path === "/act_2/insights").every((c) => c.auth === "Bearer " + TOKEN_B), "every call used its own business's token, never the other's");
    ok(!/B Ads|99\.00/.test(JSON.stringify(a)) && !/A Ads/.test(JSON.stringify(b)), "nothing of one business is in the other's answer");
    ok(!/SOCIAL_META|META_APP|META_LOGIN|process\.env|env\.[A-Z_]{4,}/.test(read("worker/social-ads-read.mjs").replace(/\/\/[^\n]*/g, "")), "the read never names Apex's own tokens or settings");
}

// ============ the real route and the real allowlist ============================================================================================
{
    const FNS = ["jsonOk", "jsonErr", "jsonErr2", "gmActorReplacer", "requireClientAccess", "sessionSellerName", "metaScrub", "metaOwnerGuard", "handleGetGmMetaAds", "clientRequestAllowed", "sellerRequestAllowed"].filter(hasFn);
    const OWNER = { role: "client", client_id: "c1", login_role: "client", display_name: "Zeta Owner", username: "zeta" };
    const SELLER = { role: "client", client_id: "c1", login_role: "seller", seller_name: "Maria", display_name: "Maria", username: "maria" };
    const RIVAL = { role: "client", client_id: "c2", login_role: "client", display_name: "Omega", username: "omega" };
    const ALICE = { role: "alice", display_name: "Alice", username: "alice" };
    let user = OWNER;
    const d = world();
    const g = graph({ any: { accounts: [ACC(1)], insights: { act_1: [ROW(1, "Roof", "10.00")] } } });
    clearAdsReadCache();
    const F = build(FNS, ["DEFAULT_ORIGIN", "CORS_HEADERS", "GM_ACTOR_KEY_RE", "GM_HIDDEN_ACTORS"], { authenticate: async () => user, fetch: g.fetch, tokenOpen: open, adsReadForClient: (env, deps, id, range, o) => adsReadForClient(env, Object.assign({ now: () => NOW }, deps), id, range, o) });
    const env = { DB: d.DB };
    const call = async (id, q) => { const res = await F.handleGetGmMetaAds(id, { url: "https://x.test/api/clients/" + id + "/gm/meta/ads" + (q || ""), headers: { get: () => null } }, env); return { status: res.status, body: await res.json() }; };
    let r = await call("c1");
    ok(r.status === 200 && r.body.state === "ok" && r.body.rows[0].spend_text === "$10.00", "the owner of the business gets the numbers (200)", r);
    user = OWNER; r = await call("c2");
    ok(r.status === 403 && JSON.stringify(r.body).indexOf("Roof") === -1, "the owner asking for ANOTHER business's id: 403, nothing");
    user = RIVAL; r = await call("c1");
    ok(r.status === 403, "another business's owner asking for this one: 403");
    user = SELLER; r = await call("c1");
    ok(r.status === 403 || r.status === 200 && false, "a salesperson of the business: refused (" + r.status + ")", r);
    user = null; r = await call("c1");
    ok(r.status === 401, "signed out: 401");
    user = ALICE; clearAdsReadCache(); r = await call("c1");
    ok(r.status === 200 && r.body.state === "ok", "an Apex admin reads the business in the signed in preview (read only, 200)");
    user = OWNER; clearAdsReadCache();
    for (const bad of ["?range=90d", "?range=30d%27", "?range=../", "?range=MONTH"]) { r = await call("c1", bad); ok(r.status === 400 && /date range/i.test(r.body.error_en), "a range that is not 7d, 30d or month is refused with 400 (" + bad + ")", r); }
    r = await call("c1", "?range=month"); ok(r.status === 200 && r.body.range === "month", "month is allowed");
    r = await call("c1", "?range="); ok(r.status === 200 && r.body.range === "30d", "no range (or an empty one) means the default, 30 days");
    // a database failure is a plain 500 that names the route, never a blank
    const broken = await F.handleGetGmMetaAds("c1", { url: "https://x.test/a?range=7d", headers: { get: () => null } }, { DB: { prepare: () => { throw new Error("D1 down"); } } });
    const bb = await broken.json();
    ok(broken.status === 500 || bb.state === "not_available", "a broken database never leaves the screen blank", [broken.status, bb.state || bb.error_en]);
    // the allowlist: the owner of the business, GET only, own id only
    const A = F.clientRequestAllowed;
    ok(A("/api/clients/c1/gm/meta/ads", "GET", "c1") === true, "the client allowlist lets the owner's GET gm/meta/ads through");
    ok(A("/api/clients/c1/gm/meta/ads", "POST", "c1") !== true && A("/api/clients/c1/gm/meta/ads", "DELETE", "c1") !== true && A("/api/clients/c2/gm/meta/ads", "GET", "c1") !== true && A("/api/clients/c1/gm/meta/adz", "GET", "c1") !== true && A("/api/clients/c1/gm/meta/ads/x", "GET", "c1") !== true, "other methods, another business's path and a longer path are not let through");
    ok(F.sellerRequestAllowed("/api/clients/c1/gm/meta/ads", "GET", "c1") !== true, "the salesperson allowlist never names it");
    const idx = read("worker/index.js");
    ok(/segs\[5\] === "ads" && method === "GET"\) \{ return handleGetGmMetaAds/.test(idx), "the route is wired to GET only, under the existing gm/meta group");
    ok(!/handleGetGmMetaAds[^\n]*(request\.json|body\.)/.test(idx.slice(idx.indexOf("async function handleGetGmMetaAds"), idx.indexOf("async function handleGetGmMetaAds") + 1200)), "the route reads no body: the business is the signed-in owner's, from the address proved against the session");
}

// ============ the page ==========================================================================================================================
{
    const gm = read("gm.js");
    const html = gm.slice(gm.indexOf("function gmMetaAdsWords"), gm.indexOf("function gmMetaCardHtml"));
    ok(["no_spend", "no_account", "not_connected", "missing_scope", "needs_reconnect", "tier_limited", "rate_limited", "unavailable", "refused"].every((s) => html.indexOf('case "' + s + '"') !== -1), "the screen has words for every state (real data, no spend, no account, not connected, missing scope, reconnect, tier, rate limit, unavailable, refused)");
    ok(/To see your ad numbers, open Social and connect Facebook with Ads ticked\./.test(html) && /No ad spend in this date range for " \+ name \+ "\. Numbers appear here once your ads run\./.test(html) && /No ad account found for this Facebook login\. Create one in Facebook Ads Manager, then reconnect\./.test(html) && /There is nothing to reconnect here\./.test(html), "the words are there in English: the named connection to open (changed 2027-01-02 from a plain Reconnect that could loop), no spend, no ad account")
    ok(/Para ver os números de anúncios, abra Social e conecte o Facebook com Anúncios marcado\./.test(html) && /Nenhum gasto com anúncios neste período para/.test(html) && /Não há nada para reconectar aqui\./.test(html), "and in Portuguese, with accents")
    ok(/From your Facebook ad account/.test(html) && /last updated/.test(html) && /Da sua conta de anúncios do Facebook/.test(html), "the line 'From your Facebook ad account NAME, last updated TIME' in both languages");
    ok(!/innerHTML|insertAdjacentHTML/.test(html), "names, numbers and Meta's words are set with textContent only (no innerHTML in the new block)");
    ok(!/confirm\(|alert\(|prompt\(/.test(html) && !/[\u2013\u2014]/.test(html), "no browser pop-up and no long dash in the new block");
    ok(/formatDateTimeUTC\(new Date\(d\.as_of_ms\)/.test(html) && !/toLocale|toISOString\(\)\.slice/.test(html), "the update time goes through the shared US date helper");
    ok(/Custo por lead = gasto dividido/.test(html) && /Cost per lead = spend divided by the leads Apex received/.test(html), "the cost per lead formula is on the screen, both languages");
    ok(!/style="|\.style\./.test(html), "no new inline style");
}

// ============ the privacy words say how each read works, and the Aprenda guides keep their accents ==================================================
{
    const pv = read("privacy.html");
    ok(/the login of the lead ads connection \(Estimates, Settings, Lead sources\), if Facebook granted that login the ad numbers permission \(ads_read\); otherwise the login of the Social connection, which holds the ads permissions only if the owner ticked Ads when connecting it/.test(pv) && /If neither holds the permission, the screen says which connection to open and shows no numbers/.test(pv), "privacy (English): the ad numbers read follows the Lead Sync login first, then the Social connection's Ads login, and says what the screen does when neither has it");
    ok(/o login da conex&atilde;o dos an&uacute;ncios de cadastro/.test(pv) && /caso contr&aacute;rio, o login da conex&atilde;o Social, que s&oacute; tem as permiss&otilde;es de an&uacute;ncios se o dono marcou An&uacute;ncios/.test(pv) && /a tela diz qual conex&atilde;o abrir/.test(pv), "privacy (Portuguese): the same, with accents");
    ok(!/only if the owner ticks Ads when connecting, Apex also asks/.test(pv), "the older sentence that tied the ad numbers to the Ads tick alone is gone");
    ok(/Apex stores nothing for the email \(the name is still kept/.test(pv) && /o nome continua guardado/.test(pv), "privacy: the email not shared sentence says the name is still kept, in both languages");
    const guides = JSON.parse(read("help/guides.json")).guides.filter((g) => ["social-who-connected", "social-boost-post", "lead-ad-spend"].includes(g.id));
    const all = JSON.stringify(guides);
    ok(guides.length === 3 && !/[\u2013\u2014]/.test(all), "the three Aprenda guides exist and have no long dash");
    ok(!/\b(nao|voce|voces|anuncio|anuncios|conexao|permissao|numero|numeros|orcamento|configuracao|acao|usuario|proximo)\b/i.test(JSON.stringify(guides.map((g) => [g.title.pt, g.summary.pt, g.keywords.pt, g.sections.map((x) => [x.title.pt, x.steps.map((y) => y.text.pt)])]))), "no Portuguese word of the three guides is missing its accent (a list of the usual ones)");
    ok(guides.every((g) => g.sections[0].steps.every((st) => st.text.pt.length > 20 && st.text.en.length > 20)) && /Orçamentos, Ajustes, Fontes de leads/.test(JSON.stringify(guides)), "every step has both languages, and the menu names match the screen");
}
// ============ no token anywhere ==================================================================================================================
ok(!logged.some((l) => /EAAADSTOKEN|Bearer/.test(l)), "no log line of the whole run holds a token");
console.log = realLog;
realLog("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
