// Ad spend and cost per lead for the lead source screen: READ ONLY (the ads_read permission).
// One business's own ad account, read with that business's own Lead Sync login token. Never Apex's token, never another business.
//
//   deps = { fetch, open, now?, timeoutMs? }   (open = tokenOpen of worker/index.js; fetch = the network)
//
// Calls (Graph version v27.0 through metaGraph of worker/social-meta.mjs, the social code's version; the Lead Sync block of
// worker/index.js is v25.0 and is not used here):
//   1 GET /me/adaccounts?fields=id,name,account_status,currency     (UNPROVEN field list and status values, see the constants file)
//   2 GET /act_<id>/insights?level=campaign&fields=...&date_preset=...  (UNPROVEN: level, actions, cost_per_action_type, preset names)
// Every call is written to a ledger {call, http, code, subcode, items, ok} that is returned to the screen and logged (counts and
// codes only, never a token). An empty answer is never silent: it is its own state with the call and the count in the words.
// Cost per lead is computed HERE as spend divided by the leads Apex itself holds for that campaign. Meta's own cost_per_action_type
// lead value is only a secondary label: the lead action type name is UNPROVEN ("lead" or "onsite_conversion.lead_grouped").
// The lead rows carry the campaign NAME only (the campaign id is not stored on gm_leads), so leads are matched by name and the
// screen says so.

import { metaGraph, connectionScopes } from "./social-meta.mjs";
import { isSocialClientBusiness } from "./social-business.mjs";
import { ADACCOUNT_FIELDS, ADACCOUNT_ACTIVE, INSIGHTS_FIELDS, INSIGHTS_LEVEL, RANGES, CACHE_MS } from "./social-ads-constants.mjs";

const MAX_ACCOUNTS = 3;
const MAX_CACHE = 200;
const CACHE = new Map();
export function clearAdsReadCache() { CACHE.clear(); }

// ---- money: cents from a decimal string, US dollars out ---------------------------------------------------------------------
// "12.345" is 1235 cents (half up), computed on the digits, never as a float. Returns null for anything that is not a plain amount.
export function centsOf(text) {
    const m = /^(\d{1,12})(?:\.(\d{1,8}))?$/.exec(String(text === null || text === undefined ? "" : text).trim());
    if (!m) { return null; }
    const frac = (m[2] || "").padEnd(3, "0");
    let cents = Number(m[1]) * 100 + Number(frac.slice(0, 2));
    if (Number(frac[2]) >= 5) { cents += 1; }
    return cents;
}
// $1,234.50 for USD; any other currency is shown as "1,234.50 CAD" and never converted.
export function formatMoney(cents, currency) {
    if (!Number.isFinite(cents)) { return "-"; }
    const neg = cents < 0, a = Math.abs(Math.round(cents));
    const whole = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    const text = whole + "." + String(a % 100).padStart(2, "0");
    const cur = String(currency || "USD").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3) || "USD";
    return (neg ? "-" : "") + (cur === "USD" ? "$" + text : text + " " + cur);
}
const intOf = (v) => { const n = Number(String(v === null || v === undefined ? "" : v).trim()); return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0; };
// Cost per lead in cents, rounded half up on integers. Zero leads: null (the screen shows a dash and "No leads yet").
export function costPerLead(spendCents, leads) {
    if (!Number.isFinite(spendCents) || !Number.isInteger(leads) || leads <= 0) { return null; }
    return Math.floor((2 * spendCents + leads) / (2 * leads));
}

// ---- failure words -----------------------------------------------------------------------------------------------------------
const TIER_WORDS = /access tier|development (mode|access|only)|standard access|limited access|marketing api access|not (yet )?approved|advanced access/i;
// Turns a failed metaGraph answer into one state word. Meta's own words are scrubbed and capped by classifyMetaError.
export function stateOfFailure(r) {
    if (!r) { return "unavailable"; }
    if (r.kind === "missing_scope") { return r.code === 10 || (r.code >= 200 && r.code <= 299) ? (TIER_WORDS.test(r.message || "") ? "tier_limited" : "missing_scope") : "missing_scope"; }
    if (r.kind === "auth") { return "needs_reconnect"; }
    if (r.kind === "rate" || r.code === 80004) { return "rate_limited"; }   // 80004: too many calls to this ad account (listed on the ad pages)
    if (r.status === 403 && TIER_WORDS.test(r.message || "")) { return "tier_limited"; }
    if (r.kind === "transient") { return "unavailable"; }
    return "refused";
}
const stepOf = (call, r, items) => ({ call, http: r && r.ok ? (r.status || 200) : ((r && r.status) || 0), code: r && !r.ok && r.code !== undefined ? r.code : null, subcode: r && !r.ok && r.subcode !== undefined ? r.subcode : null, items, ok: !!(r && r.ok), reason: r && !r.ok ? (r.kind || "other") : "ok", message: r && !r.ok ? String(r.message || "").slice(0, 160) : "" });
export function ledgerText(ledger, lang) {
    const pt = lang === "pt";
    return (ledger || []).map((s) => s.call + (pt ? " respondeu HTTP " : " answered HTTP ") + s.http + (s.code !== null && s.code !== undefined ? (pt ? ", código do Meta " : ", Meta code ") + s.code : "") + (s.subcode ? (pt ? ", subcódigo " : ", subcode ") + s.subcode : "") + ", " + s.items + (pt ? " itens" : " items") + (s.ok ? "" : " (" + s.reason + ")")).join("; ");
}
const logLedger = (what, ledger) => console.log("social ads read " + what + ": " + (ledger.length ? ledgerText(ledger, "en") : "no call to Meta was made"));

// ---- joining leads to campaigns ----------------------------------------------------------------------------------------------
const nameKey = (v) => String(v === null || v === undefined ? "" : v).trim().toLowerCase().replace(/\s+/g, " ");
export function joinLeads(campaigns, leadRows) {
    const byName = new Map();
    for (const l of leadRows || []) { const k = nameKey(l.name); if (k) { byName.set(k, (byName.get(k) || 0) + (Number(l.n) || 0)); } }
    const used = new Set();
    const rows = campaigns.map((c) => {
        const k = nameKey(c.name);
        const leads = byName.has(k) ? byName.get(k) : 0;
        if (byName.has(k)) { used.add(k); }
        const cpl = costPerLead(c.spend_cents, leads);
        return Object.assign({}, c, { leads, cpl_cents: cpl, cpl_text: cpl === null ? "" : formatMoney(cpl, c.currency), no_leads: leads === 0 });
    });
    let unmatched = 0;
    for (const [k, n] of byName) { if (!used.has(k)) { unmatched += n; } }
    return { rows, unmatched_leads: unmatched };
}

// ---- the window of leads for a range ---------------------------------------------------------------------------------------------
// Meta's last_7d and last_30d presets END YESTERDAY (they leave today out; UNPROVEN on a live account, it is Meta's documented behavior for the
// presets but the insights page read on 01/02/2027 does not list it), and this_month runs to today. The leads are counted for the SAME days,
// so cost per lead never divides yesterday's spend by today's leads. The days are UTC days of the stored created_at; Meta cuts its days in the
// ad account's own time zone, so the edge can differ by hours (UNPROVEN how much). The screen shows the first and last day counted.
const utcDay = (ms) => { const d = new Date(ms); return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0") + "-" + String(d.getUTCDate()).padStart(2, "0"); };
const utcStamp = (ms) => new Date(ms).toISOString().replace("T", " ").slice(0, 19);
export function leadWindow(range, ms) {
    const d = new Date(ms);
    const today = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    if (range === "month") { const first = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); return { since: utcStamp(first), until: null, from_day: utcDay(first), to_day: utcDay(today) }; }
    const n = range === "7d" ? 7 : 30;
    return { since: utcStamp(today - n * 86400000), until: utcStamp(today), from_day: utcDay(today - n * 86400000), to_day: utcDay(today - 86400000) };
}

async function loadConnection(env, clientId) {
    try {
        let row;
        try { row = await env.DB.prepare("SELECT token_sealed, needs_reconnect, granted_scopes FROM gm_meta_connections WHERE client_id = ?").bind(clientId).first(); }
        catch (e) {
            if (!/no such column/i.test(String((e && e.message) || e))) { throw e; }
            row = await env.DB.prepare("SELECT token_sealed, needs_reconnect FROM gm_meta_connections WHERE client_id = ?").bind(clientId).first();
            if (row) { row.granted_scopes = null; row.columns_missing = true; }
        }
        return { ok: true, row: row || null };
    } catch (e) { return { ok: false, why: String((e && e.message) || e).replace(/[A-Za-z0-9_-]{30,}/g, "[removed]").slice(0, 120) }; }
}
// The Social Connect's own ads login of this business (the Ads tick box): used when the Lead Sync login does not hold ads_read.
// Only a business on the Social client list has one. Never throws; a missing table or column is "none".
async function loadSocialAds(env, clientId) {
    if (!isSocialClientBusiness(clientId)) { return { listed: false, sealed: null, connected: false }; }
    try {
        const row = await env.DB.prepare("SELECT id, scopes, ads_sealed_token FROM social_connection WHERE business_id = ? AND network = 'facebook' AND sealed_token IS NOT NULL AND state <> 'not_connected' LIMIT 1").bind(clientId).first();
        if (!row) { return { listed: true, sealed: null, connected: false }; }
        const has = connectionScopes(row).includes("ads_read");
        return { listed: true, sealed: row.ads_sealed_token && has ? row.ads_sealed_token : null, connected: true };
    } catch (e) {
        console.log("social ads read: the Social connection could not be read for the ads login (" + String((e && e.message) || e).replace(/[A-Za-z0-9_-]{30,}/g, "[removed]").slice(0, 100) + "); only the Lead Sync login is used");
        return { listed: true, sealed: null, connected: false };
    }
}
async function loadLeadCounts(env, clientId, win) {
    try {
        const res = await env.DB.prepare("SELECT meta_campaign_name AS name, COUNT(*) AS n FROM gm_leads WHERE client_id = ? AND meta_campaign_name IS NOT NULL AND meta_campaign_name <> '' AND created_at >= ? AND (? IS NULL OR created_at < ?) GROUP BY meta_campaign_name").bind(clientId, win.since, win.until, win.until).all();
        return { ok: true, rows: (res && res.results) || [] };
    } catch (e) { return { ok: false, why: String((e && e.message) || e).replace(/[A-Za-z0-9_-]{30,}/g, "[removed]").slice(0, 120) }; }
}

// ---- the whole read ----------------------------------------------------------------------------------------------------------
// Returns the object the screen draws. state is one of: ok, no_spend, no_account, not_connected, missing_scope, needs_reconnect,
// refused, tier_limited, rate_limited, unavailable, not_available.
export async function adsReadForClient(env, deps, clientId, range, opts) {
    const o = opts || {};
    const ms = typeof deps.now === "function" ? deps.now() : Date.now();
    const preset = RANGES[range];
    const base = { range, as_of_ms: ms, ledger: [], rows: [], totals: null, account: null, accounts_found: 0, cached: false, notes: [] };
    const done = (state, extra) => { const out = Object.assign({}, base, extra || {}, { state }); out.details_en = ledgerText(out.ledger, "en"); out.details_pt = ledgerText(out.ledger, "pt"); logLedger("for " + String(clientId).slice(0, 40) + " (" + state + ")", out.ledger); return out; };
    if (!preset) { return done("refused", { notes: ["range_not_allowed"] }); }
    const key = clientId + "|" + range;

    const conn = await loadConnection(env, clientId);
    if (!conn.ok) { console.log("social ads read: the connection could not be read (" + conn.why + ")"); return done("not_available", { notes: ["connection_read_failed"], why: conn.why }); }
    // Two possible logins, in this order: the Lead Sync login (when it holds ads_read, or when that is not known yet), then the Social Connect
    // ads login (the Ads tick box). Whichever is used is named on the answer. A customer is never sent to reconnect a login that cannot carry ads_read:
    // the answer says WHICH connection is needed (fix) and it is always the one the Ads tick box lives on.
    const row = conn.row;
    let granted = null;
    if (row && row.granted_scopes) { try { const a = JSON.parse(row.granted_scopes); if (Array.isArray(a)) { granted = a; } } catch (e) { granted = null; } }
    const lsHas = !!(row && row.token_sealed);
    const lsUsable = lsHas && !row.needs_reconnect && !(granted && !granted.includes("ads_read"));
    const social = lsUsable ? { listed: isSocialClientBusiness(clientId), sealed: null, connected: false } : await loadSocialAds(env, clientId);
    const fix = social.listed ? "social_connect" : "none";
    let source = "lead_sync", sealed = row && row.token_sealed;
    if (!lsUsable) {
        if (social.sealed) { source = "social_connect"; sealed = social.sealed; }
        else if (!lsHas && !social.connected) { return done("not_connected"); }
        else if (lsHas && row.needs_reconnect) { return done("needs_reconnect", { fix: "lead_sync" }); }
        else { return done("missing_scope", { scope_known: true, fix }); }
    }
    // The cache holds only an answer read with THIS stored login: a disconnect, a reconnect or a flag ends it at once.
    const hit = CACHE.get(key);
    if (hit && hit.sealed === source + ":" + sealed && ms - hit.at < CACHE_MS && ms >= hit.at && !o.fresh) { return Object.assign({}, hit.value, { cached: true }); }
    let token = null;
    try { token = await deps.open(env, sealed); } catch (e) { token = null; }
    if (!token) { return done("needs_reconnect", { notes: ["token_could_not_be_opened"], fix: source === "social_connect" ? "social_connect" : "lead_sync", source }); }

    const g = { fetch: deps.fetch, timeoutMs: deps.timeoutMs, appSecret: source === "social_connect" && typeof deps.socialAppSecret === "function" ? deps.socialAppSecret(env) : undefined };
    const ledger = base.ledger;
    const fail = (r, extra) => done(stateOfFailure(r), Object.assign({ source, fix, meta_message: r && r.message ? String(r.message).slice(0, 160) : "", meta_code: r && r.code !== undefined ? r.code : null }, extra || {}));

    const acc = await metaGraph(g, token, "GET", "/me/adaccounts", { fields: ADACCOUNT_FIELDS, limit: 25 });
    const list = acc.ok && Array.isArray(acc.data.data) ? acc.data.data : null;
    ledger.push(stepOf("GET /me/adaccounts", acc, list ? list.length : 0));
    if (!acc.ok) { return fail(acc); }
    if (!list) { return done("unavailable", { notes: ["adaccounts_answer_had_no_data_list"] }); }
    base.accounts_found = list.length;
    const usable = list.filter((a) => a && /^act_\d{1,40}$/.test(String(a.id)) && Number(a.account_status) === ADACCOUNT_ACTIVE).slice(0, MAX_ACCOUNTS);
    if (!usable.length) { return done("no_account", { accounts_found: list.length, accounts_inactive: list.length }); }

    const campaigns = [];
    let sawAny = false;
    const currencies = new Set();
    for (const a of usable) {
        const cur = String(a.currency || "USD").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3) || "USD";
        currencies.add(cur);
        const r = await metaGraph(g, token, "GET", "/" + a.id + "/insights", { level: INSIGHTS_LEVEL, fields: INSIGHTS_FIELDS, date_preset: preset, limit: 100 });
        const data = r.ok && Array.isArray(r.data.data) ? r.data.data : null;
        ledger.push(stepOf("GET /" + a.id + "/insights", r, data ? data.length : 0));
        if (!r.ok) { return fail(r, { account: { id: a.id, name: String(a.name || "").slice(0, 80), currency: cur } }); }
        if (!data) { return done("unavailable", { notes: ["insights_answer_had_no_data_list"], account: { id: a.id, name: String(a.name || "").slice(0, 80), currency: cur } }); }
        if (r.data.paging && r.data.paging.next) { base.notes.push("more_campaigns_not_read"); }
        for (const d of data) {
            if (!d) { continue; }
            const cents = centsOf(d.spend);
            if (cents === null) { base.notes.push("a_spend_value_was_not_a_number"); continue; }
            sawAny = true;
            let metaCpl = "";
            for (const c of (Array.isArray(d.cost_per_action_type) ? d.cost_per_action_type : [])) {
                if (c && (c.action_type === "lead" || c.action_type === "onsite_conversion.lead_grouped")) { const cc = centsOf(c.value); if (cc !== null) { metaCpl = formatMoney(cc, cur); } }
            }
            campaigns.push({ campaign_id: /^\d{1,40}$/.test(String(d.campaign_id)) ? String(d.campaign_id) : "", name: String(d.campaign_name || "").slice(0, 200), account_id: a.id, currency: cur, spend_cents: cents, spend_text: formatMoney(cents, cur), impressions: intOf(d.impressions), clicks: intOf(d.clicks), meta_cpl_text: metaCpl });
        }
    }
    const account = { id: usable[0].id, name: String(usable[0].name || "").slice(0, 80), currency: String(usable[0].currency || "USD").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3) || "USD", count: usable.length };
    const totalSpend = campaigns.reduce((s, c) => s + c.spend_cents, 0);
    if (!sawAny || totalSpend === 0) { return done("no_spend", { account, accounts_found: list.length }); }

    // Leads Apex holds, matched by campaign name.
    const win = leadWindow(range, ms);
    const lead = await loadLeadCounts(env, clientId, win);
    let joined;
    if (lead.ok) { joined = joinLeads(campaigns, lead.rows); }
    else {
        console.log("social ads read: the leads Apex holds could not be counted (" + lead.why + "); spend is shown without leads");
        joined = { rows: campaigns.map((c) => Object.assign({}, c, { leads: null, cpl_cents: null, cpl_text: "", no_leads: false })), unmatched_leads: 0 };
        base.notes.push("leads_not_counted");
        base.leads_why = lead.why;
    }
    const single = currencies.size === 1;
    const leadsTotal = lead.ok ? joined.rows.reduce((s, r) => s + r.leads, 0) : null;
    const totals = single ? { currency: account.currency, spend_cents: totalSpend, spend_text: formatMoney(totalSpend, account.currency), impressions: joined.rows.reduce((s, r) => s + r.impressions, 0), clicks: joined.rows.reduce((s, r) => s + r.clicks, 0), leads: leadsTotal, cpl_cents: leadsTotal === null ? null : costPerLead(totalSpend, leadsTotal), cpl_text: "" } : null;
    if (totals && totals.cpl_cents !== null) { totals.cpl_text = formatMoney(totals.cpl_cents, account.currency); }
    if (!single) { base.notes.push("several_currencies_no_total"); }
    const out = done("ok", { account, accounts_found: list.length, rows: joined.rows, totals, unmatched_leads: joined.unmatched_leads, matched_by: "name", source, leads_from: win.from_day, leads_to: win.to_day });
    if (CACHE.size >= MAX_CACHE) { CACHE.delete(CACHE.keys().next().value); }
    CACHE.set(key, { at: ms, sealed: source + ":" + sealed, value: out });
    return out;
}
