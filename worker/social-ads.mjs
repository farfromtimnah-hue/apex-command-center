// "Boost this post": a published Facebook post becomes a PAUSED ad (campaign, ad set, creative, ad). It never spends by itself.
//
//   deps = { fetch, open, now?, jsonOk, jsonErr, jsonErr2, timeoutMs? }
//
// Routes (reached through worker/social-posts-routes.mjs, staff under /api/bs/social/boost/*, a client owner under
// /api/portal/social/boost/*): boost-options (GET, ?item_id=), boost-preview (POST, creates nothing), boost-create (POST).
// The business comes from the signed-in person only (socialGate / socialBusinessOf in the caller); it is never read from the body,
// the address or a header. Only an item of that business with status published and a platform_post_id can be boosted.
// The ad account must be in the login's own /me/adaccounts list. The token is the person's own sealed login (ads_manage purpose of
// worker/social-meta.mjs), never Apex's token and never a Worker secret.
//
// SAFETY, each with a test:
//  - every create call carries status PAUSED (campaign, ad set, ad); a runtime guard throws BEFORE any call if any value anywhere in
//    a call is the live status word, and the module source never contains that word as a string (a test greps for it).
//  - budget limits and duration come from worker/social-ads-constants.mjs; dollars are parsed from text, never as a float.
//  - one boost per item and ad account inside 10 minutes: a single guarded INSERT ... WHERE NOT EXISTS is the claim.
//  - when a later step fails, the created campaign is set to DELETED once; the result is recorded and shown.
//  - every Meta call is written to a ledger (call, HTTP status, Meta code and subcode, items) returned to the screen, stored on the
//    row and logged. Never a token.
//
// UNPROVEN until the live test plan runs (each is marked where it is used): the promoted_object, the advantage_audience flag, the
// objective and goal pairing, a paused ad on an account with no payment method, the JSON body form for nested values on the Marketing
// API, object_story_id for a photo post, Instagram (not built), the Marketing API access tier, and the deletion of a campaign by status.

import { callGraph, scrub, clientMetaApp } from "./social-meta.mjs";
import { easternText, formatEastern12 } from "./social-publish.mjs";
import {
    CAMPAIGN_OBJECTIVE, CAMPAIGN_OBJECTIVE_FALLBACKS, SPECIAL_AD_CATEGORIES, ADSET_BILLING_EVENT, ADSET_BID_STRATEGY, GOAL_FOR_OBJECTIVE,
    ADSET_DESTINATION_TYPE, ADSET_NAME_MAX, ADSET_PROMOTED_OBJECT_KEY, ADVANTAGE_AUDIENCE_RETRY, TARGET_COUNTRIES, TARGET_AGE_MIN, TARGET_AGE_MAX,
    FLOOR_DAILY_CENTS, CEILING_DAILY_CENTS, CEILING_TOTAL_CENTS, DAYS_MIN, DAYS_MAX, NAME_PREFIX, INSTAGRAM_BOOST_BUILT, STATUS_PAUSED, STATUS_DELETED,
    ADACCOUNT_FIELDS, ADACCOUNT_ACTIVE, ADS_MANAGER_URL, IDEMPOTENCY_MS, TWO_DECIMAL_CURRENCIES
} from "./social-ads-constants.mjs";

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ACT_RE = /^act_\d{1,40}$/;
const POST_ID_RE = /^\d{1,40}(_\d{1,40})?$/;
// The live status word is never written as a string in this file: it is built here, so the guard can refuse it and a test can prove it.
const FORBIDDEN_STATUS = ["ACT", "IVE"].join("");

export const PAUSED_EN = "Created paused. Nothing is spent until you turn it on in Facebook Ads Manager.";
export const PAUSED_PT = "Criado em pausa. Nada é gasto até você ativar no Gerenciador de Anúncios do Facebook.";
export const OBJECTIVE_EN = "More people see and react to this post";
export const OBJECTIVE_PT = "Mais pessoas veem e reagem a este post";
export const INSTAGRAM_SOON_EN = "Boost on Instagram is coming soon";
export const INSTAGRAM_SOON_PT = "Impulsionar no Instagram: em breve";

// ---- pure helpers ------------------------------------------------------------------------------------------------------------
// "19.99" is 1999 cents, computed on the digits. Anything that is not a plain positive amount with at most two decimals is null.
export function parseDollarsToCents(v) {
    if (typeof v !== "string" && typeof v !== "number") { return null; }
    const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(String(v).trim());
    if (!m) { return null; }
    return Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0") || "0");
}
export function formatUsd(cents, currency) {
    const cur = String(currency || "USD").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3) || "USD";
    const a = Math.abs(Math.round(cents));
    const text = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + String(a % 100).padStart(2, "0");
    return (cents < 0 ? "-" : "") + (cur === "USD" ? "$" + text : text + " " + cur);
}
// One place for the limits. Returns { ok, cents, days, total } or { ok:false, code, en, pt } (code is a fixed word).
export function checkBudget(budget, days) {
    const cents = parseDollarsToCents(budget);
    if (cents === null) { return { ok: false, code: "budget_not_a_number", en: "Enter the daily budget as a dollar amount, for example 10.00.", pt: "Digite o orçamento diário em dólares, por exemplo 10.00." }; }
    if (cents < FLOOR_DAILY_CENTS) { return { ok: false, code: "budget_below_floor", en: "The daily budget must be at least " + formatUsd(FLOOR_DAILY_CENTS) + ".", pt: "O orçamento diário deve ser de pelo menos " + formatUsd(FLOOR_DAILY_CENTS) + "." }; }
    if (cents > CEILING_DAILY_CENTS) { return { ok: false, code: "budget_above_ceiling", en: "The daily budget cannot be more than " + formatUsd(CEILING_DAILY_CENTS) + ".", pt: "O orçamento diário não pode passar de " + formatUsd(CEILING_DAILY_CENTS) + "." }; }
    const d = typeof days === "string" && /^\d{1,3}$/.test(days.trim()) ? Number(days) : days;
    if (!Number.isInteger(d) || d < DAYS_MIN || d > DAYS_MAX) { return { ok: false, code: "days_out_of_range", en: "Choose from " + DAYS_MIN + " to " + DAYS_MAX + " days.", pt: "Escolha de " + DAYS_MIN + " a " + DAYS_MAX + " dias." }; }
    if (cents * d > CEILING_TOTAL_CENTS) { return { ok: false, code: "total_above_ceiling", en: "The total for the whole boost cannot be more than " + formatUsd(CEILING_TOTAL_CENTS) + ". Lower the budget or the days.", pt: "O total de todo o impulsionamento não pode passar de " + formatUsd(CEILING_TOTAL_CENTS) + ". Diminua o orçamento ou os dias." }; }
    return { ok: true, cents, days: d, total: cents * d };
}
export const currencyOf = (v) => String(v || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3);
export function audienceOf() {
    return { countries: TARGET_COUNTRIES.slice(), age_min: TARGET_AGE_MIN, age_max: TARGET_AGE_MAX,
        text_en: "United States, ages " + TARGET_AGE_MIN + " to " + TARGET_AGE_MAX, text_pt: "Estados Unidos, de " + TARGET_AGE_MIN + " a " + TARGET_AGE_MAX + " anos" };
}
// True when any string value anywhere inside x is the live status word (any case).
export function containsLiveStatus(x) {
    if (typeof x === "string") { return x.trim().toUpperCase() === FORBIDDEN_STATUS; }
    if (Array.isArray(x)) { return x.some(containsLiveStatus); }
    if (x && typeof x === "object") { return Object.keys(x).some((k) => containsLiveStatus(x[k])); }
    return false;
}
export const shortId = (id) => { const t = String(id || ""); return t.length > 10 ? t.slice(0, 4) + "..." + t.slice(-4) : t; };
const cleanSnippet = (v, n) => Array.from(String(v || "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff<>]/g, " ").replace(/\s+/g, " ").trim()).slice(0, n).join("");
export const numericAccount = (act) => String(act || "").replace(/^act_/, "");
const nowOf = (deps) => (deps && typeof deps.now === "function" ? deps.now() : Date.now());
const usWhen = (ms) => { const t = easternText(ms); return { local: t, time12: formatEastern12(ms), us_date: t.slice(5, 7) + "/" + t.slice(8, 10) + "/" + t.slice(0, 4) }; };

// ---- the one place a create call leaves this file ---------------------------------------------------------------------------------
// Throws BEFORE any call when the live status word is in the call, or when a create call does not say PAUSED.
export class BoostGuardError extends Error {}
export function guardedParams(kind, params) {
    if (containsLiveStatus(params)) { throw new BoostGuardError("refused before any call: the live status word is never sent by the boost feature"); }
    if ((kind === "campaign" || kind === "adset" || kind === "ad") && params.status !== STATUS_PAUSED) { throw new BoostGuardError("refused before any call: a " + kind + " is created with status " + STATUS_PAUSED + " only"); }
    return params;
}
function stepRecord(n, call, r, ids, note) {
    return { step: n, call, http: r && r.ok ? (r.status || 200) : ((r && r.status) || 0), code: r && !r.ok && r.code !== undefined ? r.code : null, subcode: r && !r.ok && r.subcode !== undefined ? r.subcode : null,
        items: ids ? Object.keys(ids).length : 0, ok: !!(r && r.ok), reason: r && !r.ok ? (r.kind || "other") : "ok", message: r && !r.ok ? String(r.message || "").slice(0, 160) : "", ids: ids || {}, note: note || "" };
}
export function ledgerLine(s, lang) {
    const pt = lang === "pt";
    return (pt ? "Etapa " : "Step ") + s.step + ": " + s.call + (pt ? " respondeu HTTP " : " answered HTTP ") + s.http + (s.code !== null && s.code !== undefined ? (pt ? ", código do Meta " : ", Meta code ") + s.code : "") +
        (s.subcode ? (pt ? ", subcódigo " : ", subcode ") + s.subcode : "") + ", " + s.items + (pt ? " itens" : " items") + (s.ok ? "" : " (" + s.reason + (s.message ? ": " + s.message : "") + ")") + (s.note ? " [" + s.note + "]" : "");
}
const ledgerTextOf = (ledger, lang) => ledger.map((s) => ledgerLine(s, lang)).join("; ");

// ---- failure words ---------------------------------------------------------------------------------------------------------------
const STEP_NAME = { 0: ["ad accounts", "contas de anúncios"], 1: ["campaign", "campanha"], 2: ["ad set", "conjunto de anúncios"], 3: ["creative", "criativo"], 4: ["ad", "anúncio"] };
const BILLING = /payment|billing|funding source|credit card|add a card|no valid payment/i;
const MINIMUM = /minimum|at least|too low|budget.*(low|small)|daily budget/i;
const TARGETING = /target|location|audience|age|geo|custom audience/i;
const NOT_BOOSTABLE = /object_story|story id|post|reel|promot|boost|not (allowed|available)|permission to use/i;
const POLICY = /polic|review|violat|restrict|abusive|disallow|special ad categor/i;
const TIER = /access tier|development (mode|access|only)|standard access|limited access|marketing api access|advanced access/i;
// Turns one failed Meta answer into { family, en, pt } plain words. The Details line and the ledger are added by the caller.
export function boostFailureWords(step, r, ctx) {
    const c = ctx || {};
    const msg = String((r && r.message) || "");
    const theirs = msg ? " Facebook said: " + msg : "";
    const theirsPt = msg ? " O Facebook disse: " + msg : "";
    if (!r) { return { family: "unexpected", en: "Facebook did not answer in a way Apex understands.", pt: "O Facebook respondeu de um jeito que o Apex não entende." }; }
    if (r.kind === "missing_scope" && !r.code && !r.status) { return { family: "missing_scope", en: "Reconnect to allow boosting. Connect again and tick Ads.", pt: "Reconecte para permitir impulsionar. Conecte de novo e marque Anúncios." }; }
    if (r.kind === "auth") { return { family: "token_expired", en: "Facebook asks you to connect again. Your login expired.", pt: "O Facebook pede que você conecte de novo. O seu login expirou." }; }
    if (r.kind === "other" && /unreadable answer/.test(msg)) { return { family: "unexpected", en: "Facebook sent an answer Apex could not read." + theirs, pt: "O Facebook enviou uma resposta que o Apex não conseguiu ler." + theirsPt }; }
    if (r.kind === "transient" && r.status === 502 && /unreadable answer/.test(msg)) { return { family: "unexpected", en: "Facebook sent an answer Apex could not read." + theirs, pt: "O Facebook enviou uma resposta que o Apex não conseguiu ler." + theirsPt }; }
    if (r.kind === "rate" || r.code === 80004) { return { family: "rate_limit", en: "Facebook says there were too many requests. Wait a few minutes and try again." + theirs, pt: "O Facebook diz que houve pedidos demais. Espere alguns minutos e tente de novo." + theirsPt }; }
    if (r.status === 403 && TIER.test(msg)) { return { family: "tier_limited", en: "Facebook has not opened ad creation for Apex at full level yet, so it refused this. Nothing was spent." + theirs, pt: "O Facebook ainda não liberou a criação de anúncios do Apex em nível completo, então recusou. Nada foi gasto." + theirsPt }; }
    if (r.kind === "transient" && !r.status && step === 0) { return { family: "network", en: "Apex could not reach Facebook (" + (msg || "network failure") + "). Nothing was created. Try again.", pt: "O Apex não conseguiu falar com o Facebook (" + (msg || "falha de rede") + "). Nada foi criado. Tente de novo." }; }
    if (r.kind === "transient" && !r.status) { return { family: "network", en: "Apex could not reach Facebook (" + (msg || "network failure") + "). Check the paused ads in Facebook Ads Manager before trying again.", pt: "O Apex não conseguiu falar com o Facebook (" + (msg || "falha de rede") + "). Confira os anúncios pausados no Gerenciador de Anúncios do Facebook antes de tentar de novo." }; }
    if (r.kind === "transient") { return { family: "facebook_error", en: "Facebook had a problem on its side." + theirs, pt: "O Facebook teve um problema do lado dele." + theirsPt }; }
    if (r.kind === "other" && /unreadable answer/.test(msg)) { return { family: "unexpected", en: "Facebook sent an answer Apex could not read." + theirs, pt: "O Facebook enviou uma resposta que o Apex não conseguiu ler." + theirsPt }; }
    if (BILLING.test(msg)) { return { family: "billing", en: "Facebook needs a payment method on this ad account first. Add one in Facebook Ads Manager, then try again. Nothing was created or spent." + theirs, pt: "O Facebook precisa de uma forma de pagamento nesta conta de anúncios primeiro. Adicione uma no Gerenciador de Anúncios do Facebook e tente de novo. Nada foi criado nem gasto." + theirsPt }; }
    if (step === 2 && MINIMUM.test(msg)) { return { family: "minimum_budget", en: "Facebook says the budget is too low for this goal." + theirs, pt: "O Facebook diz que o orçamento é baixo demais para este objetivo." + theirsPt }; }
    if (step === 2 && TARGETING.test(msg)) { return { family: "targeting", en: "Facebook refused the audience." + theirs, pt: "O Facebook recusou o público." + theirsPt }; }
    if (step === 3 && NOT_BOOSTABLE.test(msg)) { return { family: "not_boostable", en: "Facebook says this post cannot be boosted." + theirs, pt: "O Facebook diz que este post não pode ser impulsionado." + theirsPt }; }
    if (r.code === 368 || POLICY.test(msg)) { return { family: "policy", en: "Facebook refused this because of an ad policy or review problem." + theirs, pt: "O Facebook recusou por causa de uma política de anúncios ou de revisão." + theirsPt }; }
    if (r.kind === "missing_scope") { return { family: "missing_scope", en: "Reconnect to allow boosting. Facebook says this login lacks a permission." + theirs, pt: "Reconecte para permitir impulsionar. O Facebook diz que falta uma permissão." + theirsPt }; }
    if (step === 0 && (c.count === 0)) { return { family: "no_ad_account", en: "No ad account found for this Facebook login. Create one in Facebook Ads Manager, then reconnect.", pt: "Nenhuma conta de anúncios encontrada neste login do Facebook. Crie uma no Gerenciador de Anúncios do Facebook e reconecte." }; }
    return { family: "refused", en: "Facebook refused this step." + theirs, pt: "O Facebook recusou esta etapa." + theirsPt };
}
function detailsOf(ledger) { return { details_en: ledgerTextOf(ledger, "en"), details_pt: ledgerTextOf(ledger, "pt") }; }
const logLedger = (what, ledger) => console.log("social boost " + what + ": " + (ledger.length ? ledgerTextOf(ledger, "en") : "no call to Meta was made"));

// ---- reading the login's ad accounts ---------------------------------------------------------------------------------------------------
// Returns { ok:true, accounts, step } or { ok:false, words, step, status }. An empty list is never silent.
async function listAccounts(ctx) {
    const r = await callGraph(ctx.g, ctx.env, ctx.conn, "ads_manage", "GET", "/me/adaccounts", { fields: ADACCOUNT_FIELDS, limit: 50 });
    // callGraph returns only {ok:false, kind} (no Meta call at all) when the token or the scope is missing.
    if (!r.ok && r.status === undefined) {
        const step = stepRecord(0, "GET /me/adaccounts", { ok: false, kind: r.kind, status: 0 }, null, "no call to Meta was made: " + r.kind);
        return { ok: false, kind: r.kind, step, words: r.kind === "needs_reconnect" ? boostFailureWords(0, { kind: "auth" }) : boostFailureWords(0, { kind: "missing_scope" }), status: r.kind === "needs_reconnect" ? 401 : 409 };
    }
    const list = r.ok && Array.isArray(r.data.data) ? r.data.data : null;
    const step = stepRecord(0, "GET /me/adaccounts", r, list ? { n: list.length } : null, list ? "" : "");
    step.items = list ? list.length : 0;
    if (!r.ok) { return { ok: false, step, words: boostFailureWords(0, r), status: 502 }; }
    if (!list) { return { ok: false, step, words: { family: "unexpected", en: "Facebook's list of ad accounts had an unexpected shape (no data list).", pt: "A lista de contas de anúncios do Facebook veio num formato inesperado (sem lista de dados)." }, status: 502 }; }
    const accounts = list.filter((a) => a && ACT_RE.test(String(a.id))).map((a) => ({ id: String(a.id), number: numericAccount(a.id), name: cleanSnippet(a.name, 80) || numericAccount(a.id), currency: currencyOf(a.currency) || "USD", account_status: Number(a.account_status), active: Number(a.account_status) === ADACCOUNT_ACTIVE }));
    return { ok: true, accounts, step };
}

// ---- loading what the screen and the create need -----------------------------------------------------------------------------------------
const bad = (deps) => deps.jsonErr2("Dados inválidos.", "Invalid data.", 400);
const notFound = (deps) => deps.jsonErr2("Não encontrado.", "Not found.", 404);
async function ready(env, biz) { try { await env.DB.prepare("SELECT 1 AS ok FROM sched_boost WHERE business_id = ? LIMIT 1").bind(biz).first(); return { ok: true }; } catch (e) { return { ok: false, why: String((e && e.message) || e).replace(/[A-Za-z0-9_-]{30,}/g, "[removed]").slice(0, 100) }; } }
const notYet = (deps, why) => { console.log("social boost not available: " + why); return deps.jsonErr2("Ainda não disponível.", "Not available yet.", 503, { available: false, reason: "boost_table_missing" }); };

async function loadItemAndConn(env, biz, itemId) {
    const item = await env.DB.prepare("SELECT id, business_id, connection_id, format, caption, media_ids, status, platform_post_id, post_url FROM sched_item WHERE id = ? AND business_id = ?").bind(itemId, biz).first();
    if (!item) { return { ok: false, status: 404, code: "item_not_found" }; }
    let conn;
    try { conn = await env.DB.prepare("SELECT id, business_id, network, name, account_id, page_id, state, scopes, sealed_token, ads_sealed_token FROM social_connection WHERE id = ? AND business_id = ?").bind(item.connection_id, biz).first(); }
    catch (e) {
        if (!/no such column/i.test(String((e && e.message) || e))) { throw e; }
        console.log("social boost: the ads login column is not there yet (migration social_boost.sql not applied); ads stay off");
        conn = await env.DB.prepare("SELECT id, business_id, network, name, account_id, page_id, state, scopes, sealed_token FROM social_connection WHERE id = ? AND business_id = ?").bind(item.connection_id, biz).first();
    }
    if (!conn) { return { ok: false, status: 404, code: "connection_not_found" }; }
    return { ok: true, item, conn };
}
function boostability(item, conn) {
    if (conn.network === "instagram") { return { ok: false, status: 409, code: "instagram_soon", en: INSTAGRAM_SOON_EN, pt: INSTAGRAM_SOON_PT }; }
    if (conn.network !== "facebook") { return { ok: false, status: 409, code: "not_facebook", en: "Only a Facebook post can be boosted.", pt: "Só um post do Facebook pode ser impulsionado." }; }
    if (item.status !== "published") { return { ok: false, status: 409, code: "not_published", en: "Only a published post can be boosted.", pt: "Só um post publicado pode ser impulsionado." }; }
    if (!item.platform_post_id || !POST_ID_RE.test(String(item.platform_post_id))) { return { ok: false, status: 409, code: "no_post_id", en: "Apex does not have this post's Facebook id, so it cannot be boosted.", pt: "O Apex não tem o id deste post no Facebook, então não dá para impulsionar." }; }
    return { ok: true };
}
export function objectStoryId(pageId, postId) {
    const p = String(postId);
    return p.indexOf("_") !== -1 ? p : String(pageId) + "_" + p;   // UNPROVEN for a photo post: its stored id may be the photo id
}

// ---- the three actions -----------------------------------------------------------------------------------------------------------------
export async function handleBoost(request, env, action, deps, biz, actor) {
    if (env && env.MCP_NO_OUTBOUND === "1") { return deps.jsonErr2("Isto não pode ser feito por um assistente.", "An assistant cannot do this.", 403); }
    const rd = await ready(env, biz);
    if (!rd.ok) { return notYet(deps, "the sched_boost table is not there (" + rd.why + ")"); }
    const ms = nowOf(deps);
    let input;
    if (action === "boost-options") {
        input = { item_id: new URL(request.url).searchParams.get("item_id") };
    } else {
        input = await request.json().catch(() => null);
        if (!input || typeof input !== "object" || Array.isArray(input)) { return bad(deps); }
    }
    if (typeof input.item_id !== "string" || !ID_RE.test(input.item_id)) { return bad(deps); }
    const got = await loadItemAndConn(env, biz, input.item_id);
    if (!got.ok) { return got.status === 404 ? notFound(deps) : bad(deps); }
    const can = boostability(got.item, got.conn);
    if (!can.ok) { return deps.jsonErr2(can.pt, can.en, can.status, { code: can.code, instagram_soon: can.code === "instagram_soon" }); }
    // The app secret of the app this business's login was made with (the same rule as the publish tick): Apex's own business uses
    // the Apex Social secret, a client business the client app's secret when that app is set, else the same old secret.
    const client = clientMetaApp(env);
    const appSecret = biz !== "apex" && client.mode === "client" ? client.appSecret : (env.SOCIAL_META_APP_SECRET || deps.appSecret || "");
    const ctx = { env, deps, conn: got.conn, item: got.item, biz, g: { fetch: deps.fetch, open: deps.open, timeoutMs: deps.timeoutMs, appSecret } };
    const accts = await listAccounts(ctx);
    logLedger(action + " for item " + String(got.item.id).slice(0, 40), [accts.step]);
    if (!accts.ok) {
        return deps.jsonErr2(accts.words.pt + " [" + ledgerLine(accts.step, "pt") + "]", accts.words.en + " [" + ledgerLine(accts.step, "en") + "]", accts.status || 502, { code: accts.words.family, ledger: [accts.step], ...detailsOf([accts.step]), needs_reconnect: accts.kind === "needs_reconnect" || accts.kind === "missing_scope" || accts.words.family === "token_expired" || accts.words.family === "missing_scope" });
    }
    const snippet = cleanSnippet(got.item.caption, 140);
    const summary = { item_id: got.item.id, account_name: cleanSnippet(got.conn.name, 80), text: snippet, media_id: (() => { try { const l = JSON.parse(got.item.media_ids || "[]"); return Array.isArray(l) && typeof l[0] === "string" && ID_RE.test(l[0]) ? l[0] : null; } catch (e) { return null; } })() };
    const eligible = accts.accounts.filter((a) => a.active);
    if (action === "boost-options") {
        const out = { ledger: [accts.step], ...detailsOf([accts.step]), accounts_found: accts.accounts.length, accounts: eligible.map((a) => ({ id: a.id, number: a.number, name: a.name, currency: a.currency, account_status: a.account_status })),
            post: summary, audience: audienceOf(), objective_en: OBJECTIVE_EN, objective_pt: OBJECTIVE_PT, paused_en: PAUSED_EN, paused_pt: PAUSED_PT,
            defaults: { daily_budget: formatUsd(FLOOR_DAILY_CENTS * 2).replace(/^\$/, "").replace(/,/g, ""), days: 3 }, limits: { floor_daily_cents: FLOOR_DAILY_CENTS, ceiling_daily_cents: CEILING_DAILY_CENTS, ceiling_total_cents: CEILING_TOTAL_CENTS, days_min: DAYS_MIN, days_max: DAYS_MAX } };
        if (!eligible.length) {
            const words = boostFailureWords(0, { ok: false, kind: "other", message: "" }, { count: 0 });
            Object.assign(out, { state: "no_account", message_en: words.en, message_pt: words.pt, inactive_found: accts.accounts.length });
            console.log("social boost options: the login lists " + accts.accounts.length + " ad accounts and " + eligible.length + " are active; no boost button is offered");
        } else { out.state = "ok"; }
        return deps.jsonOk(out);
    }
    // preview and create: validate the same way, then the chosen account must be in the login's own active list
    const wanted = typeof input.ad_account_id === "string" ? (/^\d{1,40}$/.test(input.ad_account_id) ? "act_" + input.ad_account_id : input.ad_account_id) : "";
    const account = ACT_RE.test(wanted) ? eligible.find((a) => a.id === wanted) : null;
    if (!account) { return deps.jsonErr2("Essa conta de anúncios não está na lista do seu login do Facebook.", "That ad account is not in your Facebook login's list (" + eligible.length + " active accounts listed).", 400, { code: "account_not_in_list", ledger: [accts.step] }); }
    if (!TWO_DECIMAL_CURRENCIES.includes(account.currency)) { return deps.jsonErr2("Esta conta de anúncios usa a moeda " + account.currency + ", que o Apex ainda não suporta para impulsionar.", "This ad account uses the currency " + account.currency + ", which Apex does not support for boosting yet. Nothing is converted.", 400, { code: "currency_not_supported", currency: account.currency }); }
    const b = checkBudget(input.daily_budget, input.days);
    if (!b.ok) { return deps.jsonErr2(b.pt, b.en, 400, { code: b.code }); }
    const shown = { account: { id: account.id, number: account.number, name: account.name, currency: account.currency }, post: summary, daily_cents: b.cents, daily_text: formatUsd(b.cents, account.currency), days: b.days, total_cents: b.total, total_text: formatUsd(b.total, account.currency),
        audience: audienceOf(), objective_en: OBJECTIVE_EN, objective_pt: OBJECTIVE_PT, paused_en: PAUSED_EN, paused_pt: PAUSED_PT, currency_note: account.currency === "USD" ? "" : account.currency, ledger: [accts.step] };
    if (action === "boost-preview") { return deps.jsonOk(Object.assign({ created: false, nothing_created: true }, shown)); }
    return await createBoost(ctx, { account, b, shown, actor, ms });
}

// ---- the create: a state machine with a ledger -------------------------------------------------------------------------------------------------
async function metaStep(ctx, ledger, n, kind, path, params, ids) {
    const safe = guardedParams(kind, params);
    const r = await callGraph(ctx.g, ctx.env, ctx.conn, "ads_manage", "POST", path, safe);
    if (r.ok === false && r.status === undefined) { const rec = stepRecord(n, "POST " + path, { ok: false, kind: r.kind, status: 0 }, null, "no call to Meta was made: " + r.kind); ledger.push(rec); return { ok: false, kind: r.kind, status: 0, message: "" }; }
    const made = r.ok && r.data && r.data.id && /^\d{1,40}$/.test(String(r.data.id)) ? String(r.data.id) : null;
    const rec = stepRecord(n, "POST " + path, r.ok && !made ? { ok: false, kind: "other", status: r.status, message: "unreadable answer: no id" } : r, made ? ids(made) : null);
    ledger.push(rec);
    // unreadable: Facebook said yes but gave no id, so the object may exist and Apex does not know its id (the cleanup looks it up by name)
    return r.ok && !made ? { ok: false, kind: "other", status: r.status, message: "unreadable answer: no id", unreadable: true } : Object.assign({}, r, { id: made });
}

async function createBoost(ctx, p) {
    const { env, deps, biz, item, conn } = ctx;
    const { account, b, shown, actor, ms } = p;
    const boostId = crypto.randomUUID();
    const snippet = cleanSnippet(item.caption, 40);
    const label = (NAME_PREFIX + ": " + (snippet || "post") + " " + boostId.slice(0, 6)).slice(0, ADSET_NAME_MAX);
    const audience = audienceOf();
    // The claim: one guarded INSERT. Two clicks together cannot both pass the WHERE.
    const claim = await env.DB.prepare(
        "INSERT INTO sched_boost (id, business_id, item_id, ad_account_id, status, budget_cents, currency, days, audience_json, step_ledger_json, created_by, created_at, created_ms) " +
        "SELECT ?, ?, ?, ?, 'creating', ?, ?, ?, ?, '[]', ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM sched_boost WHERE business_id = ? AND item_id = ? AND ad_account_id = ? AND created_ms > ? AND status IN ('creating', 'created_paused', 'partial'))"
    ).bind(boostId, biz, item.id, account.id, b.cents, account.currency, b.days, JSON.stringify(audience), actor, new Date(ms).toISOString(), ms, biz, item.id, account.id, ms - IDEMPOTENCY_MS).run();
    if (Number(claim.meta && claim.meta.changes) !== 1) {
        console.log("social boost create: refused, a boost for this post and ad account already exists inside " + Math.round(IDEMPOTENCY_MS / 60000) + " minutes (0 new rows)");
        return deps.jsonErr2("Já existe um impulsionamento deste post nesta conta nos últimos 10 minutos. Nada novo foi criado.", "A boost for this post on this ad account was already started in the last 10 minutes. Nothing new was created.", 409, { code: "duplicate_boost" });
    }
    const ledger = [shown.ledger[0]];
    const made = { campaign_id: null, adset_id: null, creative_id: null, ad_id: null };
    const finish = async (status, extra) => {
        const text = JSON.stringify(ledger);
        await env.DB.prepare("UPDATE sched_boost SET status = ?, campaign_id = ?, adset_id = ?, creative_id = ?, ad_id = ?, step_ledger_json = ? WHERE id = ? AND business_id = ?")
            .bind(status, made.campaign_id, made.adset_id, made.creative_id, made.ad_id, text, boostId, biz).run();
        logLedger("create " + status + " for item " + String(item.id).slice(0, 40), ledger);
        return Object.assign({ boost_id: boostId, status, ledger }, detailsOf(ledger), extra || {});
    };
    const norm = (r) => (r && r.ok === false && r.status === undefined ? { ok: false, kind: r.kind, status: 0 } : r);
    // Every path after a campaign may exist ends here: find it if its id was not read, set it to DELETED once, READ IT BACK, and record each call.
    // Returns one word: nothing_to_clean, removed (read back shows DELETED), unconfirmed (the delete was accepted, the read back did not show DELETED),
    // not_removed (the delete failed), unknown (an unreadable answer and no single campaign of this name could be found).
    const cleanupCampaign = async (step, unreadableStep) => {
        try {
            if (!made.campaign_id && unreadableStep === 1) {
                // Step 1 got a yes with no id: look for the campaign by its own name (read only).
                const look = await callGraph(ctx.g, env, conn, "ads_manage", "GET", "/" + account.id + "/campaigns", { fields: "id,name", limit: 50 });
                const list = look.ok && look.data && Array.isArray(look.data.data) ? look.data.data : null;
                const hit = list ? list.filter((c) => c && c.name === label && /^\d{1,40}$/.test(String(c.id))) : [];
                ledger.push(stepRecord(step, "GET /" + account.id + "/campaigns (look for the campaign by its name)", norm(look), null, list ? list.length + " campaigns listed, " + hit.length + " with this name" : "no list"));
                ledger[ledger.length - 1].items = list ? list.length : 0;
                if (hit.length === 1) { made.campaign_id = String(hit[0].id); }
                else { return "unknown"; }
            }
            if (!made.campaign_id) { return "nothing_to_clean"; }
            const del = await callGraph(ctx.g, env, conn, "ads_manage", "POST", "/" + made.campaign_id, guardedParams("cleanup", { status: STATUS_DELETED }));
            ledger.push(stepRecord(step, "POST /" + made.campaign_id + " (delete the paused campaign)", norm(del), null, "cleanup"));
            if (!del.ok) { return "not_removed"; }
            const back = await callGraph(ctx.g, env, conn, "ads_manage", "GET", "/" + made.campaign_id, { fields: "status" });
            const seenStatus = back.ok && back.data ? String(back.data.status || "") : "";
            ledger.push(stepRecord(step, "GET /" + made.campaign_id + " (read it back)", norm(back), null, back.ok ? "status " + seenStatus.replace(/[^A-Z_]/g, "").slice(0, 20) : "read back failed"));
            ledger[ledger.length - 1].items = back.ok ? 1 : 0;
            return seenStatus === STATUS_DELETED ? "removed" : "unconfirmed";
        } catch (e) {
            ledger.push(stepRecord(step, "cleanup", { ok: false, kind: "other", status: 0, message: "cleanup stopped" }, null, scrub(e && e.message).slice(0, 100)));
            return "not_removed";
        }
    };
    // Says exactly what was done to what. UNPROVEN: that the ad set and ad of a deleted campaign are deleted with it (Meta's campaign page does not say);
    // the creative belongs to the ad account, not to the campaign, so Apex never deletes it and names it as still there.
    const cleanupWords = (cleanup, unreadable) => {
        const kept = made.creative_id ? { en: " The ad creative stays in your ad account (it is not part of the campaign and cannot run by itself).", pt: " O criativo do anúncio fica na sua conta de anúncios (ele não faz parte da campanha e não roda sozinho)." } : { en: "", pt: "" };
        const inside = made.adset_id ? { en: " The ad set under it belongs to the campaign and goes with it (Facebook's page does not say, so check Ads Manager).", pt: " O conjunto de anúncios dentro dela pertence à campanha e vai junto (a página do Facebook não diz, então confira no Gerenciador)." } : { en: "", pt: "" };
        if (cleanup === "removed") { return { en: "The paused campaign was set to deleted, and Facebook's read back confirmed it." + inside.en + kept.en, pt: "A campanha pausada foi marcada como apagada, e a leitura de volta do Facebook confirmou." + inside.pt + kept.pt }; }
        if (cleanup === "unconfirmed") { return { en: "Apex set the paused campaign to deleted, but Facebook's read back did not show it as deleted. Check Facebook Ads Manager." + inside.en + kept.en, pt: "O Apex marcou a campanha pausada como apagada, mas a leitura de volta do Facebook não mostrou que ela foi apagada. Confira no Gerenciador de Anúncios do Facebook." + inside.pt + kept.pt }; }
        if (cleanup === "not_removed") { return { en: "A paused campaign was created and removing it failed, so delete it in Facebook Ads Manager." + inside.en + kept.en, pt: "Uma campanha pausada foi criada e a remoção falhou, então apague no Gerenciador de Anúncios do Facebook." + inside.pt + kept.pt }; }
        if (cleanup === "unknown") { return { en: "Facebook's answer could not be read, so Apex cannot tell whether a paused campaign named \"" + label + "\" was created. Look for it in Facebook Ads Manager and delete it if it is there.", pt: "A resposta do Facebook não pôde ser lida, então o Apex não sabe se uma campanha pausada chamada \"" + label + "\" foi criada. Procure no Gerenciador de Anúncios do Facebook e apague se ela estiver lá." }; }
        return unreadable ? { en: "Facebook's answer could not be read, so Apex cannot tell whether something was created. Look in Facebook Ads Manager.", pt: "A resposta do Facebook não pôde ser lida, então o Apex não sabe se algo foi criado. Confira no Gerenciador de Anúncios do Facebook." } : { en: "Nothing was created.", pt: "Nada foi criado." };
    };
    const failed = async (step, r, extra) => {
        const words = boostFailureWords(step, r, {});
        const cleanup = await cleanupCampaign(step, r && r.unreadable && step === 1 ? 1 : 0);
        const names = [made.campaign_id ? STEP_NAME[1][0] : null, made.adset_id ? STEP_NAME[2][0] : null, made.creative_id ? STEP_NAME[3][0] : null].filter(Boolean);
        const status = made.campaign_id || cleanup === "unknown" ? "partial" : "failed";
        const fin = await finish(status, { cleanup });
        const w = cleanupWords(cleanup, !!(r && r.unreadable));
        const en = "Nothing was turned on and nothing was spent. Step " + step + " of 4 (" + STEP_NAME[step][0] + ") failed: " + words.en + " " + w.en;
        const pt = "Nada foi ligado e nada foi gasto. A etapa " + step + " de 4 (" + STEP_NAME[step][1] + ") falhou: " + words.pt + " " + w.pt;
        return deps.jsonErr2(pt + " [" + fin.details_pt + "]", en + " [" + fin.details_en + "]", 502, { code: words.family, step, cleanup, created: names, ledger: fin.ledger, details_en: fin.details_en, details_pt: fin.details_pt, boost_id: boostId, needs_reconnect: words.family === "token_expired" || words.family === "missing_scope" });
    };
    let completed = false;   // true once all four steps worked and the row says created_paused: a later fault must never delete a finished boost
    try {
        // step 1, the campaign. Objective first, then the fallbacks only if Meta refuses the objective itself (code 100).
        let objective = CAMPAIGN_OBJECTIVE, c1 = null;
        for (const obj of [CAMPAIGN_OBJECTIVE].concat(CAMPAIGN_OBJECTIVE_FALLBACKS)) {
            objective = obj;
            c1 = await metaStep(ctx, ledger, 1, "campaign", "/" + account.id + "/campaigns", { name: label, objective: obj, status: STATUS_PAUSED, special_ad_categories: SPECIAL_AD_CATEGORIES, is_adset_budget_sharing_enabled: 0 }, (id) => ({ campaign_id: id }));
            // Only a plain "invalid parameter" (code 100) can be about the objective. A billing, permission or token refusal is final: trying the
            // next objective would only repeat it.
            if (c1.ok || c1.code !== 100 || BILLING.test(String(c1.message || "")) || /permission|token|polic/i.test(String(c1.message || ""))) { break; }
            ledger[ledger.length - 1].note = "objective " + obj + " refused, trying the next";
        }
        if (!c1.ok) { return await failed(1, c1); }
        made.campaign_id = c1.id;
        ledger[ledger.length - 1].note = (ledger[ledger.length - 1].note ? ledger[ledger.length - 1].note + "; " : "") + "objective " + objective + " worked";
        await env.DB.prepare("UPDATE sched_boost SET campaign_id = ? WHERE id = ? AND business_id = ?").bind(made.campaign_id, boostId, biz).run();
        // step 2, the ad set. The lifetime budget needs an end time; a daily budget is used with an end time as well (days).
        const pageId = String(conn.account_id || conn.page_id || "");
        if (!/^\d{1,40}$/.test(pageId)) { return await failed(2, { ok: false, kind: "other", status: 0, message: "this connection has no Facebook Page id" }); }
        const start = ms + 5 * 60000, end = start + b.days * 86400000;
        const adsetParams = (withAuto) => ({ name: label, campaign_id: made.campaign_id, daily_budget: b.cents, billing_event: ADSET_BILLING_EVENT, optimization_goal: GOAL_FOR_OBJECTIVE[objective], bid_strategy: ADSET_BID_STRATEGY, destination_type: ADSET_DESTINATION_TYPE,
            promoted_object: { [ADSET_PROMOTED_OBJECT_KEY]: pageId }, targeting: Object.assign({ geo_locations: { countries: audience.countries }, age_min: audience.age_min, age_max: audience.age_max }, withAuto ? { targeting_automation: ADVANTAGE_AUDIENCE_RETRY } : {}),
            start_time: new Date(start).toISOString(), end_time: new Date(end).toISOString(), status: STATUS_PAUSED });
        let c2 = await metaStep(ctx, ledger, 2, "adset", "/" + account.id + "/adsets", adsetParams(false), (id) => ({ adset_id: id }));
        if (!c2.ok && /targeting_automation|advantage_audience/i.test(String(c2.message || ""))) {
            ledger[ledger.length - 1].note = "Meta asked for targeting_automation; sending advantage_audience 0 once";
            c2 = await metaStep(ctx, ledger, 2, "adset", "/" + account.id + "/adsets", adsetParams(true), (id) => ({ adset_id: id }));
            if (c2.ok) { ledger[ledger.length - 1].note = "advantage_audience 0 worked"; }
        }
        if (!c2.ok) { return await failed(2, c2); }
        made.adset_id = c2.id;
        // step 3, the creative from the existing Page post
        const storyId = objectStoryId(pageId, item.platform_post_id);
        const c3 = await metaStep(ctx, ledger, 3, "creative", "/" + account.id + "/adcreatives", { name: label, object_story_id: storyId }, (id) => ({ creative_id: id }));
        if (!c3.ok) { return await failed(3, c3); }
        made.creative_id = c3.id;
        // step 4, the ad
        const c4 = await metaStep(ctx, ledger, 4, "ad", "/" + account.id + "/ads", { name: label, adset_id: made.adset_id, creative: { creative_id: made.creative_id }, status: STATUS_PAUSED }, (id) => ({ ad_id: id }));
        if (!c4.ok) { return await failed(4, c4); }
        made.ad_id = c4.id;
        const fin = await finish("created_paused", {});
        completed = true;
        try {
            await env.DB.prepare("INSERT INTO sched_log (id, business_id, item_id, at, actor, event, detail, caption_hash) VALUES (?, ?, ?, ?, ?, 'boost_created_paused', ?, NULL)")
                .bind(crypto.randomUUID(), biz, item.id, new Date(ms).toISOString(), actor, ("account " + account.id + ", " + formatUsd(b.cents, account.currency) + " x " + b.days + " days").slice(0, 200)).run();
        } catch (e) { console.log("social boost: the log row was not written (" + String((e && e.message) || e).replace(/[A-Za-z0-9_-]{30,}/g, "[removed]").slice(0, 80) + "); the boost itself is saved"); }
        const w = usWhen(ms);
        return deps.jsonOk(Object.assign({ created: true, paused: true }, shown, fin, {
            campaign: { id_short: shortId(made.campaign_id), name: label }, ids_short: { campaign: shortId(made.campaign_id), adset: shortId(made.adset_id), creative: shortId(made.creative_id), ad: shortId(made.ad_id) },
            objective_used: objective, manager_url: ADS_MANAGER_URL + account.number, created_local: w.local, created_time12: w.time12, created_us_date: w.us_date,
            after_en: "It is paused. Turn it on there when you are ready.", after_pt: "Está em pausa. Ative lá quando estiver pronto."
        }));
    } catch (e) {
        // A guard refusal or an unexpected fault. If a campaign exists it is cleaned up here as well (delete, read back, record), and the words say what was done.
        const kind = e instanceof BoostGuardError ? "guard" : "fault";
        console.log("social boost create stopped (" + kind + "): " + scrub(e && e.message).slice(0, 120));
        ledger.push(stepRecord(0, "internal", { ok: false, kind: "other", status: 0, message: kind }, null, scrub(e && e.message).slice(0, 100)));
        if (completed) {
            return deps.jsonErr2("O anúncio em pausa foi criado, mas o Apex não conseguiu montar a resposta. Confira no Gerenciador de Anúncios do Facebook. Nada foi ligado e nada foi gasto.", "The paused ad was created, but Apex could not build the answer. Check Facebook Ads Manager. Nothing was turned on and nothing was spent.", 500, { code: "unexpected_after_created", created: true, cleanup: "not_needed", ledger });
        }
        const cleanup = await cleanupCampaign(0, 0);
        const fin = await finish(made.campaign_id ? "partial" : "failed", { cleanup }).catch(() => ({ ledger, details_en: "", details_pt: "" }));
        const w = cleanupWords(cleanup, false);
        return deps.jsonErr2("Nada foi ligado e nada foi gasto. Algo inesperado parou o processo. " + w.pt + " [" + fin.details_pt + "]", "Nothing was turned on and nothing was spent. Something unexpected stopped the process. " + w.en + " [" + fin.details_en + "]", 500, { code: kind === "guard" ? "guard_refused" : "unexpected", cleanup, ledger: fin.ledger, details_en: fin.details_en, details_pt: fin.details_pt });
    }
}

// ---- the chip on the calendar ------------------------------------------------------------------------------------------------------------
// { itemId: { status, created_local, created_time12, created_us_date } } for the items of this business that have a boost. Never throws;
// before the migration it answers {} and says why in the log.
export async function boostChips(env, biz) {
    try {
        const rows = (await env.DB.prepare("SELECT item_id, status, created_ms FROM sched_boost WHERE business_id = ? AND status IN ('created_paused', 'partial') ORDER BY created_ms LIMIT 500").bind(biz).all()).results || [];
        const out = {};
        for (const r of rows) { const w = usWhen(Number(r.created_ms)); out[r.item_id] = { status: r.status, created_local: w.local, created_time12: w.time12, created_us_date: w.us_date }; }
        return out;
    } catch (e) {
        if (!/no such table/i.test(String((e && e.message) || e))) { console.log("social boost: the boost chips could not be read (" + String((e && e.message) || e).replace(/[A-Za-z0-9_-]{30,}/g, "[removed]").slice(0, 80) + ")"); }
        return {};
    }
}
