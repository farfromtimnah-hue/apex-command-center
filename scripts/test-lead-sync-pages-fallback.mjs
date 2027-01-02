// Lead Sync (Facebook Login for Business, the "Connect Facebook" card of the estimates settings): the Pages fallback and rule 15.
// The real Worker functions (cut out of worker/index.js) on an in-memory SQLite, the real shared Pages helper (worker/social-connect.mjs
// collectPages), a FAKE Facebook, and the real card code cut out of gm.js. No network, no production database.
//
// What it proves:
//  - /me/accounts with Pages still works the old way (and no business call is made)
//  - /me/accounts empty, then the Pages through the business (owned_pages, client_pages), a Page with no token gets a token lookup
//  - empty everywhere: an honest word, the address carries what each call answered, the card names each call with status, code and count
//  - every single Facebook call failing gives its own reason word, a log line (call, status, code, count) and matching card text
//  - paging, dedupe, the picked-Pages filter, a Page without any token
//  - the state, the setup, a declined sign-in and both database writes each have their own word
//  - nothing secret reaches an address, an answer or a log
//
//   node scripts/test-lead-sync-pages-fallback.mjs
import { readFileSync } from "node:fs";
import { makeDb, build, fnSrc, varSrc } from "./fixtures/d1-shim.mjs";
import { collectPages } from "../worker/social-connect.mjs";
import { connectedByFrom as socialConnectedByFrom, isMissingColumn as socialIsMissingColumn } from "../worker/social-connected-by.mjs";

let fail = 0, pass = 0;
const outLog = console.log.bind(console);
const ok = (c, m, d) => { outLog((c ? "PASS  " : "FAIL  ") + m + (c || d === undefined ? "" : "\n        got " + JSON.stringify(d))); if (c) { pass++; } else { fail++; } };
const root = new URL("../", import.meta.url);
const gmSrc = readFileSync(new URL("gm.js", root), "utf8");
const migration = readFileSync(new URL("migrations/meta_lead_ads.sql", root), "utf8");
const finishMigration = readFileSync(new URL("migrations/2026-12-16_connect_finish.sql", root), "utf8");
const emailMigration = readFileSync(new URL("migrations/meta_connected_email.sql", root), "utf8");
const sqlOf = (t) => t.replace(/^\s*--[^\n]*$/gm, "").split(";").filter((x) => x.trim());

const FNS = ["jsonOk", "jsonErr", "jsonErr2", "gmActorReplacer", "requireClientAccess", "sessionSellerName", "actorName",
  "tokenEncKey", "tokenIsSealed", "tokenSeal", "tokenOpen", "bytesToB64", "b64ToBytes", "gmStr", "gmEstNewToken",
  "metaSettings", "metaTablesReady", "metaNotAvailable", "metaOwnerGuard", "metaScrub", "metaFetch", "metaGraph", "metaRedirectUri", "metaDialogUrl",
  "metaBack", "metaCallOf", "metaCallFailed", "metaStepOf", "metaDiagCompact", "metaCallsLog", "metaEmptyReason",
  "metaStateUse", "connectFinishReady", "connectFinishHash", "connectFinishHold", "connectFinishTake", "connectFinishBack", "connectFinishCode",
  "metaConnectApply", "handlePostGmMetaFinish", "metaSubscribePage", "metaKeepApp", "metaOwnFields", "metaGrantedPages", "metaAfter", "metaRetryStored",
  "handlePostGmMetaConnect", "handleGetMetaCallback", "handleGetGmMetaStatus", "metaStatusPayload", "handlePostGmMetaDisconnect", "metaRemoveConnection", "metaUnsubscribeAll"].filter((n) => n !== "metaUnsubscribeAll");
const VARS = ["TZ_STATE_ZONES", "TZ_STATE_NAMES", "DEFAULT_ORIGIN", "CORS_HEADERS", "GM_ACTOR_KEY_RE", "GM_HIDDEN_ACTORS", "TOKEN_SEAL_PREFIX", "CONNECT_FINISH", "META", "META_NA_PT", "META_NA_EN", "META_TRANSIENT_CODES"];

const SECRET = "app-secret-5f1c9e7a";
const CODE = "AQCODEabcdef123456";
const USER_TOKEN = "EAAUSERTOKENxyz0001";
const T = { "111": "EAAPAGETOKEN111aaa", "222": "EAAPAGETOKEN222bbb", "333": "EAAPAGETOKEN333ccc" };
const HIDDEN = [SECRET, CODE, USER_TOKEN].concat(Object.values(T));
const ENV_OK = { META_APP_ID: "2636167286809966", META_APP_SECRET: SECRET, META_LOGIN_CONFIG_ID: "cfg-123", META_WEBHOOK_VERIFY_TOKEN: "verify-88aa", TOKEN_ENC_KEY: Buffer.alloc(32, 7).toString("base64") };
const OWNER = { role: "client", client_id: "c1", login_role: "client", display_name: "Zeta Owner", username: "zeta" };
const API = "https://apex-api.farfromtimnah.workers.dev";

const logged = [];
const realLog = console.log, realErr = console.error;
console.log = function () { logged.push(Array.prototype.slice.call(arguments).map(String).join(" ")); };
console.error = console.log;
const say = (m) => realLog(m);

// ---- a fake Facebook -------------------------------------------------------------------------------------------------------------
// meta.accounts: array of Pages, or { status, code } to fail, or { pages: [[..],[..]] } for result pages (paging).
// meta.businesses / meta.owned[biz] / meta.client[biz]: the same. meta.debug: array of granular scopes, or an error.
// meta.tokenOf[pageId]: a token string, null (answers ok with no token), or an error. meta.exchange / meta.meId / meta.meBiz: an error to fail.
function newMeta() { return { accounts: [], businesses: [], owned: {}, client: {}, debug: [], tokenOf: {}, exchange: null, meId: null, meBiz: null, down: {}, calls: [] }; }
const isErr = (x) => x && !Array.isArray(x) && x.status !== undefined;
function world(meta, opts) {
  opts = opts || {};
  const d = makeDb();
  d.raw.exec("CREATE TABLE gm_leads (id TEXT PRIMARY KEY, client_id TEXT NOT NULL)");   // the lead tables are not under test; the migration points at it
  sqlOf(migration).forEach((s) => d.raw.exec(s));
  if (opts.finish !== false) { sqlOf(finishMigration).forEach((s) => d.raw.exec(s)); }
  // who connected (migrations/meta_connected_email.sql): only the Lead Sync table's lines exist in this world; opts.emailCols: false leaves them out
  if (opts.emailCols !== false) { sqlOf(emailMigration).filter((x) => /gm_meta_connections/.test(x)).forEach((x) => d.raw.exec(x)); }
  d.raw.prepare("INSERT INTO clients (id, name, language) VALUES ('c1', 'Zeta Pools', 'en')").run();
  async function fakeFetch(url, init) {
    const u = new URL(url);
    const method = (init && init.method) || "GET";
    const params = method === "POST" ? new URLSearchParams((init && init.body) || "") : u.searchParams;
    const path = u.pathname.replace(/^\/v[0-9.]+/, "");
    const auth = init && init.headers && init.headers.Authorization;
    meta.calls.push({ method, path, auth: auth || null, q: Object.fromEntries(params.entries()) });
    const J = (body, status) => new Response(JSON.stringify(body), { status: status || 200, headers: { "Content-Type": "application/json" } });
    const E = (e) => J({ error: { message: "(#" + e.code + ") Meta says no. access_token=" + USER_TOKEN + " secret " + SECRET, type: "OAuthException", code: e.code } }, e.status);
    const key = path.replace(/^\/\d+\//, "/BIZ/").replace(/^\/\d+$/, "/PAGE");
    if (meta.down[key] || meta.down[path]) { throw new Error("connect ECONNREFUSED " + url); }
    const list = (v, edgeKey) => {
      if (isErr(v)) { return E(v); }
      if (v && v.pages) { const i = params.get("after") ? Number(params.get("after").slice(1)) : 0; const body = { data: v.pages[i] || [] }; if (i + 1 < v.pages.length) { body.paging = { cursors: { after: "A" + (i + 1) }, next: "https://graph.facebook.com/x?after=A" + (i + 1) }; } return J(body); }
      return J({ data: v || [] });
    };
    if (path === "/oauth/access_token") { if (meta.exchange) { return E(meta.exchange); } return params.get("code") === CODE ? J({ access_token: USER_TOKEN, token_type: "bearer" }) : E({ status: 400, code: 100 }); }
    if (path === "/me") {
      if (params.get("fields") === "id,name,email") { return meta.meId ? E(meta.meId) : J(meta.meData || { id: "777001" }); }   // who signed in (name and email are simply missing: "not shared")
      return meta.meBiz ? E(meta.meBiz) : J({ client_business_id: "888001", id: "777001" });
    }
    if (path === "/me/permissions") { return meta.permErr ? E(meta.permErr) : J({ data: (meta.permissions || ["pages_show_list"]).map((x) => ({ permission: x, status: "granted" })).concat([{ permission: "public_profile", status: "declined" }]) }); }
    if (path === "/me/accounts") { return list(meta.accounts); }
    if (path === "/me/businesses") { return list(meta.businesses); }
    if (path === "/debug_token") { return isErr(meta.debug) ? E(meta.debug) : J({ data: { granular_scopes: meta.debug } }); }
    let m = /^\/(\d+)\/owned_pages$/.exec(path);
    if (m) { return list(meta.owned[m[1]]); }
    m = /^\/(\d+)\/client_pages$/.exec(path);
    if (m) { return list(meta.client[m[1]]); }
    m = /^\/(\d+)$/.exec(path);
    if (m && params.get("fields") === "access_token") {
      const v = meta.tokenOf[m[1]];
      if (isErr(v)) { return E(v); }
      return J(v ? { access_token: v, id: m[1] } : { id: m[1] });
    }
    return J({ error: { message: "unknown path in the fake", code: 1 } }, 500);
  }
  // a database that fails on a chosen write, like D1 does when it is down or full
  const DB = {
    prepare: (sql) => (opts.failWrite && opts.failWrite.test(sql) ? { bind: () => ({ _sync() { throw new Error("D1_ERROR: disk I/O error"); }, run: async () => { throw new Error("D1_ERROR: disk I/O error"); }, first: async () => null, all: async () => ({ results: [] }) }) } : d.DB.prepare(sql)),
    batch: (s) => d.DB.batch(s)
  };
  const F = build(FNS, VARS, { authenticate: async () => OWNER, fetch: fakeFetch, collectPages, socialConnectedByFrom, socialIsMissingColumn, REQUEST_CTX: new WeakMap(), pushToUsers: async () => {} });
  const env = Object.assign({ DB }, opts.env || ENV_OK);
  return { d, env, F, meta };
}
const get = (path) => new Request(API + path, { method: "GET" });
const post = (path, body) => new Request(API + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

// One whole sign-in return: starts Connect, then Facebook sends the browser back. Answers what the browser is sent to.
async function run(meta, opts) {
  opts = opts || {};
  const w = world(meta, opts);
  // Connect is always started with the full settings; a test that breaks the settings breaks them only for the return
  const started = await w.F.handlePostGmMetaConnect("c1", post("/x"), Object.assign({}, w.env, ENV_OK));
  const state = new URL((await started.json()).url).searchParams.get("state");
  const before = logged.length;
  const res = await w.F.handleGetMetaCallback(get("/api/meta/callback?" + (opts.query || "code=" + CODE) + "&state=" + (opts.state || state)), w.env);
  const loc = res.headers.get("Location") || "";
  const u = new URL(loc);
  return { w, res, loc, word: u.searchParams.get("meta"), diag: u.searchParams.get("mdiag"), hash: u.hash, logs: logged.slice(before), calls: meta.calls.map((c) => c.path) };
}
// The owner's browser posts the one-time code of a held sign-in.
async function finish(r, opts) {
  const code = (/metafc=([a-f0-9]{48})/.exec(r.hash) || [])[1];
  const w = opts && opts.world || r.w;
  const res = await w.F.handlePostGmMetaFinish("c1", post("/x", { code }), w.env);
  return { status: res.status, body: await res.json() };
}
const pageRows = (w) => w.d.q("SELECT page_id, page_name, token_sealed FROM gm_meta_pages ORDER BY page_id");
const P = (id, extra) => Object.assign({ id: String(id), name: "Page " + id, access_token: T[id], tasks: ["ADVERTISE"] }, extra || {});
const hasLog = (r, re) => r.logs.some((l) => re.test(l));

// ---- the card, cut out of gm.js --------------------------------------------------------------------------------------------------
function card(word, diag, en) {
  const names = ["gmMetaCardHtml", "gmMetaAdsHtml", "gmMetaEmailText", "gmMetaPagesHtml", "gmMetaQuestion", "gmMetaWhen", "gmMetaNoticeHtml", "gmMetaDiagLine", "gmMetaDiagParse", "gmMetaHas"];
  const src = "var gmMetaStatus = { available: true, connected: false, pages: [] }; var gmMetaNotice = " + JSON.stringify(word) + "; var gmMetaAwaiting = false; var gmMetaLoading = false; var gmMetaFinishing = false; var gmMetaDiag = [];\n" +
    varSrc("GM_META_REASONS", gmSrc) + "\n" + varSrc("GM_META_STEPS", gmSrc) + "\nvar GM_META_Q_PT = {};\n" +
    "function isEn() { return " + (en !== false) + "; }\nfunction gmT(pt, en) { return isEn() ? en : pt; }\nfunction gmIsSeller() { return false; }\n" +
    "function escHtml(s) { return String(s === null || s === undefined ? \"\" : s).replace(/&/g, \"&amp;\").replace(/</g, \"&lt;\").replace(/>/g, \"&gt;\").replace(/\"/g, \"&quot;\"); }\nfunction gmMetaLoad() {}\n" +
    names.map((n) => fnSrc(n, gmSrc)).join("\n") + "\ngmMetaDiag = gmMetaDiagParse(" + JSON.stringify(diag || "") + ");\nreturn gmMetaCardHtml();";
  return new Function(src)();
}
const plain = (html) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");

// ============================================================================================================================
// 1. the old path: /me/accounts lists Pages, the tokens come from it, no business call is made
{
  const meta = newMeta();
  meta.accounts = [P("111")];
  const r = await run(meta);
  const f = await finish(r);
  const rows = pageRows(r.w);
  ok(r.word === "finish" && f.status === 200 && f.body.result === "pages" && rows.length === 1 && rows[0].page_id === "111", "old path: /me/accounts with a Page still connects it (held, then finished)", [r.word, f.status, rows.length]);
  ok(!r.calls.some((p) => /businesses|owned_pages|client_pages/.test(p)), "old path: no business call is made when /me/accounts had the Page", r.calls);
  const open = await r.w.F.tokenOpen(r.w.env, rows[0].token_sealed);
  ok(open === T["111"], "old path: the stored Page token is the one /me/accounts gave");
  ok(hasLog(r, /1 Pages usable\. exch: HTTP 200, Meta code none, items 1; me: .*; acc: HTTP 200, Meta code none, items 1/), "old path: the log line names each call with status, code and count", r.logs);
}

// 2. /me/accounts empty, the Pages are found through the business, a Page with no token gets its token read
{
  const meta = newMeta();
  meta.accounts = [];
  meta.businesses = [{ id: "900", name: "Resonate Business Systems LLC" }];
  meta.owned = { "900": [P("111")] };
  meta.client = { "900": [{ id: "222", name: "Page 222", tasks: [] }] };   // no token in the list
  meta.tokenOf = { "222": T["222"] };
  const r = await run(meta);
  const f = await finish(r);
  const rows = pageRows(r.w);
  ok(r.word === "finish" && f.status === 200 && rows.map((x) => x.page_id).join() === "111,222", "fallback: empty /me/accounts, then the Pages of the business (owned and client) are connected", [r.word, rows.map((x) => x.page_id)]);
  ok(r.calls.includes("/900/owned_pages") && r.calls.includes("/900/client_pages") && r.calls.includes("/222"), "fallback: businesses, owned_pages, client_pages and the Page token lookup were called", r.calls);
  const tokens = [];
  for (const row of rows) { tokens.push(await r.w.F.tokenOpen(r.w.env, row.token_sealed)); }
  ok(tokens.join() === T["111"] + "," + T["222"], "fallback: each Page has its own Page token (from the list, or read for it)");
  ok(r.w.meta.calls.filter((c) => c.path !== "/oauth/access_token" && c.path !== "/me" && c.path !== "/me/permissions").every((c) => c.auth === "Bearer " + USER_TOKEN), "fallback: the person's token goes in the Authorization header on every Pages call, never in an address");
}

// 3. empty everywhere: the honest word, the numbers in the address, the card says what each call answered
{
  const meta = newMeta();
  const r = await run(meta);
  ok(r.word === "emptylist" && r.diag === "exch-200-x-1.me-200-x-1.meb-200-x-1.acc-200-x-0.dbg-200-x-0.biz-200-x-0" && pageRows(r.w).length === 0 && r.w.d.q("SELECT COUNT(*) AS c FROM gm_meta_connections")[0].c === 0,
    "empty everywhere: reason word emptylist, the address carries status, code and count of every call, nothing stored", [r.word, r.diag]);
  ok(hasLog(r, /no Page could be listed \(reason emptylist\)\. exch: HTTP 200, Meta code none, items 1; .*acc: HTTP 200, Meta code none, items 0; dbg: HTTP 200, Meta code none, items 0; biz: HTTP 200, Meta code none, items 0/), "empty everywhere: the log line says the same in words", r.logs);
  const en = plain(card(r.word, r.diag, true)), pt = plain(card(r.word, r.diag, false));
  ok(en.includes("Facebook did not share any Page. Nothing changed.") && en.includes("Pages list (/me/accounts): HTTP 200, 0 items") && en.includes("businesses list (/me/businesses): HTTP 200, 0 items") && en.includes("Pages you picked (debug_token): HTTP 200, 0 items") && en.includes("Try again"), "empty everywhere: the English card names each call, its HTTP status and its item count", en);
  ok(pt.includes("O Facebook n\u00e3o liberou nenhuma P\u00e1gina. Nada mudou.") && pt.includes("lista de P\u00e1ginas (/me/accounts): HTTP 200, 0 itens") && pt.includes("Tentar de novo"), "empty everywhere: the Portuguese card says the same", pt);
}

// 4. each single call failing: its own word, the address, the log line (call, status, code, count) and the card text
const failCases = [
  ["exchange refused", (m) => { m.exchange = { status: 400, code: 100 }; }, "failedtoken", "exch-400-100-0", /code exchange failed \(reason failedtoken\)\. exch: HTTP 400, Meta code 100, items 0/, "Facebook did not give Apex access", "exch"],
  ["/me (who signed in) refused, nothing listed (the word stays about the Pages)", (m) => { m.meId = { status: 401, code: 190 }; }, "emptylist", "me-401-190-0", /me: HTTP 401, Meta code 190, items 0/, "did not share any Page", "me"],
  ["/me (business) refused, nothing listed (the word stays about the Pages)", (m) => { m.meBiz = { status: 403, code: 200 }; }, "emptylist", "meb-403-200-0", /meb: HTTP 403, Meta code 200, items 0/, "did not share any Page", "meb"],
  ["/me/accounts refused", (m) => { m.accounts = { status: 500, code: 2 }; }, "failedaccounts", "acc-500-2-0", /acc: HTTP 500, Meta code 2, items 0/, "could not list your Pages", "acc"],
  ["/me/businesses refused", (m) => { m.businesses = { status: 400, code: 10 }; }, "failedbusinesses", "biz-400-10-0", /biz: HTTP 400, Meta code 10, items 0/, "could not list your businesses", "biz"],
  ["owned_pages refused", (m) => { m.businesses = [{ id: "900" }]; m.owned = { "900": { status: 403, code: 200 } }; }, "failedowned", "own-403-200-0", /own: HTTP 403, Meta code 200, items 0/, "the Pages your business owns", "own"],
  ["client_pages refused", (m) => { m.businesses = [{ id: "900" }]; m.client = { "900": { status: 403, code: 200 } }; }, "failedclient", "cli-403-200-0", /cli: HTTP 403, Meta code 200, items 0/, "shared with your business", "cli"],
  ["debug_token refused", (m) => { m.debug = { status: 400, code: 190 }; }, "faileddebug", "dbg-400-190-0", /dbg: HTTP 400, Meta code 190, items 0/, "which Pages you picked", "dbg"],
  ["the Page token lookup refused", (m) => { m.accounts = [{ id: "111", name: "Page 111" }]; m.tokenOf = { "111": { status: 403, code: 10 } }; }, "failedpagetoken", "ptok-403-10-0", /ptok: HTTP 403, Meta code 10, items 0/, "access key of the Page", "ptok"]
];
for (const [label, setup, word, piece, logRe, cardText, step] of failCases) {
  const meta = newMeta(); setup(meta);
  const r = await run(meta);
  ok(r.word === word && (r.diag || "").split(".").includes(piece) && pageRows(r.w).length === 0, label + ": its own word (" + word + "), the address carries " + piece + ", nothing stored", [r.word, r.diag]);
  ok(hasLog(r, logRe) && hasLog(r, new RegExp("reason " + word + "|" + word)), label + ": the log line names the call, status, Meta code and count", r.logs);
  const en = plain(card(r.word, r.diag, true));
  ok(en.includes(cardText) && en.includes("Nothing changed") && /HTTP \d+/.test(en), label + ": the card says what failed and the numbers of the calls", en);
  const pt = plain(card(r.word, r.diag, false));
  ok(pt.includes("Nada mudou") && /HTTP \d+/.test(pt) && !/Nothing changed/.test(pt), label + ": the Portuguese card is in Portuguese", pt);
}
// Facebook not reached at all (HTTP 0): still its own word and the numbers say "not reached"
{
  const meta = newMeta(); meta.down["/me/accounts"] = true;
  const r = await run(meta);
  ok(r.word === "failedaccounts" && r.diag.split(".").includes("acc-0-x-0") && hasLog(r, /acc: HTTP 0, Meta code none, items 0/), "Facebook not reached on /me/accounts: failedaccounts, HTTP 0 in the address and the log", [r.word, r.diag]);
  ok(plain(card(r.word, r.diag, true)).includes("Pages list (/me/accounts): Facebook did not answer, 0 items"), "Facebook not reached: the card says Facebook did not answer");
}
// A Page listed but no token for it anywhere: its own word, the unusable count in the numbers
{
  const meta = newMeta(); meta.accounts = [{ id: "111", name: "Page 111" }]; meta.tokenOf = { "111": null };
  const r = await run(meta);
  ok(r.word === "nopagetoken" && r.diag.split(".").includes("unus-200-x-1") && pageRows(r.w).length === 0, "a Page with no token anywhere: nopagetoken, and the unusable count (1) is in the address", [r.word, r.diag]);
  ok(hasLog(r, /unus: HTTP 200, Meta code none, items 1/) && plain(card(r.word, r.diag, true)).includes("Pages listed without an access key: 1"), "a Page with no token: the log and the card say 1 Page was listed without a key");
}

// 4b. review fixes: a refused /me beside answered lists stays emptylist; failed calls survive the 16 place cap; no code has its own word
{
  const meta = newMeta(); meta.meBiz = { status: 400, code: 100 };
  const r = await run(meta);
  ok(r.word === "emptylist" && r.diag.split(".").includes("meb-400-100-0"), "a refused /me business call beside answered, empty lists: emptylist, and the refusal is still in the numbers", [r.word, r.diag]);
  const m2 = newMeta(); m2.businesses = Array.from({ length: 9 }, (_, i) => ({ id: String(900 + i) })); m2.accounts = [{ id: "111", name: "P" }]; m2.tokenOf = { "111": { status: 403, code: 10 } };
  const r2 = await run(m2);
  ok(r2.word === "failedpagetoken" && r2.diag.split(".").length <= 17 && r2.diag.split(".").includes("ptok-403-10-0"), "more than 16 calls: the failed call is kept in the address", r2.diag);
  const nc = await run(newMeta(), { query: "x=1" });
  ok(nc.word === "nocode" && hasLog(nc, /code missing/), "Facebook came back with no code and no error: nocode, its own word", nc.word);
}

// 5. a failed call that does not stop the connection: it is still counted in the log
{
  const meta = newMeta(); meta.accounts = [P("111")]; meta.debug = { status: 400, code: 190 }; meta.meBiz = { status: 403, code: 200 };
  const r = await run(meta);
  const f = await finish(r);
  ok(r.word === "finish" && f.status === 200 && pageRows(r.w).length === 1 && hasLog(r, /1 Pages usable\..*meb: HTTP 403, Meta code 200, items 0.*dbg: HTTP 400, Meta code 190, items 0/), "debug_token and /me business refused but a Page was listed: connected, and the log still names both failed calls", r.logs);
  const m2 = newMeta(); m2.businesses = [{ id: "900" }]; m2.owned = { "900": [P("111")] }; m2.client = { "900": { status: 500, code: 2 } };
  const r2 = await run(m2); const f2 = await finish(r2);
  ok(r2.word === "finish" && f2.status === 200 && pageRows(r2.w).length === 1 && hasLog(r2, /1 Pages usable\..*cli: HTTP 500, Meta code 2, items 0/), "client_pages refused but owned_pages gave a Page: connected, the refused call is in the log", r2.logs);
}

// 6. paging, dedupe, the picked-Pages filter
{
  const meta = newMeta(); meta.accounts = { pages: [[P("111")], [P("222")]] };
  const r = await run(meta); await finish(r);
  ok(pageRows(r.w).map((x) => x.page_id).join() === "111,222" && r.calls.filter((p) => p === "/me/accounts").length === 2, "paging: both result pages of /me/accounts are read", [pageRows(r.w).length, r.calls]);
  const m2 = newMeta(); m2.businesses = [{ id: "900" }]; m2.owned = { "900": { pages: [[P("111")], [P("222")]] } }; m2.client = { "900": [P("222"), P("333")] };
  const r2 = await run(m2); await finish(r2);
  ok(pageRows(r2.w).map((x) => x.page_id).join() === "111,222,333", "paging and dedupe: owned_pages over two result pages plus client_pages, Page 222 once", pageRows(r2.w).map((x) => x.page_id));
  const m3 = newMeta(); m3.accounts = [P("111"), P("111")];
  const r3 = await run(m3); await finish(r3);
  ok(pageRows(r3.w).length === 1, "dedupe: the same Page twice in /me/accounts is stored once");
  const m4 = newMeta(); m4.businesses = [{ id: "900" }]; m4.owned = { "900": [P("111"), P("333")] }; m4.debug = [{ scope: "pages_show_list", target_ids: ["111"] }];
  const r4 = await run(m4); await finish(r4);
  ok(pageRows(r4.w).map((x) => x.page_id).join() === "111", "the filter: only the Page picked on Facebook's screen is kept (debug_token target ids)", pageRows(r4.w).map((x) => x.page_id));
}

// 7. the way back that is not a Facebook call, each with its own word and a log line
{
  const meta = newMeta();
  const bad = await run(meta, { state: "0".repeat(48) });
  ok(bad.word === "failedstate" && bad.diag === null && hasLog(bad, /sign-in state is unknown, already used or older than 15 minutes/) && meta.calls.length === 0, "an unknown state: failedstate, a log line, and Facebook was never called", [bad.word, bad.logs]);
  const dec = await run(newMeta(), { query: "error=access_denied&error_reason=user_denied" });
  ok(dec.word === "declined" && hasLog(dec, /declined at Facebook: error access_denied, code missing/), "a declined sign-in: its own word (declined) and a log line", [dec.word, dec.logs]);
  const off = await run(newMeta(), { env: Object.assign({}, ENV_OK, { META_APP_SECRET: "" }) });
  ok(off.word === "failedsetup" && hasLog(off, /setup is not ready on the server/), "no app secret on the server: failedsetup and a log line", [off.word, off.logs]);
}
// the store cases use a world with a Page
{
  const meta = newMeta(); meta.accounts = [P("111")];
  const r = await run(meta, { failWrite: /INSERT INTO gm_connect_finish/ });
  ok(r.word === "failedstore" && r.diag.split(".").includes("hold-0-x-1") && hasLog(r, /failed at step store \(reason failedstore\): .*hold: HTTP 0, Meta code none, items 1/), "the database refuses to hold the sign-in: failedstore, the number of Pages to save is in the address and the log", [r.word, r.diag, r.logs]);
  const en = plain(card(r.word, r.diag, true));
  ok(en.includes("could not save the connection") && en.includes("Pages to save: 1"), "the card says it could not save, and how many Pages were to be saved", en);
  // the old way (no finish table): the write itself fails
  const r2 = await run(meta, { finish: false, failWrite: /INSERT INTO gm_meta_connections/ });
  ok(r2.word === "failedstore", "no finish table and the connection write fails: failedstore", r2.word);
  // the finish step: the write fails after the browser came back
  const ok1 = await run(meta, { failWrite: /INSERT INTO gm_meta_connections/ });
  const f = await finish(ok1);
  ok(ok1.word === "finish" && f.status === 500 && f.body.reason === "failedstore" && f.body.diag === "hold-0-x-1" && /Nothing changed/.test(f.body.error_en) && /Nada mudou/.test(f.body.error_pt), "the finish step cannot write: 500, reason failedstore, the count of Pages in diag, a plain message in both languages", f);
  ok(logged.some((l) => /meta finish: saving the connection failed \(database write, 1 Pages to save\)/.test(l)), "the finish step's log line says the write failed and how many Pages were to be saved");
  const wrong = await ok1.w.F.handlePostGmMetaFinish("c1", post("/x", { code: "0".repeat(48) }), ok1.w.env);
  const wb = await wrong.json();
  ok(wrong.status === 409 && wb.reason === "failedstate" && logged.some((l) => /meta finish refused: the one-time code is missing, unknown, expired or not for this business/.test(l)), "the finish step with a code that is not held: 409, reason failedstate, a log line");
}

// 8. nothing secret in an address, an answer or a log, in any of the runs above
{
  const everything = logged.join("\n");
  ok(!HIDDEN.some((s) => everything.includes(s)), "no token, code or app secret is in any log line of this whole test", HIDDEN.filter((s) => everything.includes(s)));
  const meta = newMeta(); meta.accounts = { status: 500, code: 2 };
  const r = await run(meta);
  ok(!HIDDEN.some((s) => r.loc.includes(s) || r.logs.join("\n").includes(s)), "a refused call whose Meta text carries a token and the secret: neither reaches the address or the log");
}

// 9. the page side: every reason word has its own text, a made up word shows nothing, the address is read and cleaned, the finish refusal is passed on
{
  const reasons = Object.keys(new Function(varSrc("GM_META_REASONS", gmSrc) + "\nreturn GM_META_REASONS;")());
  const wanted = ["declined", "emptylist", "failed", "failedaccounts", "failedbusinesses", "failedclient", "failedowned", "failedpages", "failedpagetoken", "faileddebug", "failedsetup", "failedstate", "failedstore", "failedtoken", "nopagetoken", "nocode"];
  ok(wanted.every((w) => reasons.includes(w)) && reasons.length === wanted.length, "the card has a sentence for each reason word the Worker can send (" + wanted.length + ")", reasons);
  const texts = new Set(reasons.map((w) => plain(card(w, "", true)).trim()));
  ok(texts.size === reasons.length, "every reason word has a different English sentence");
  ok(reasons.every((w) => /Nada mudou/.test(plain(card(w, "", false))) && !/Nothing changed/.test(plain(card(w, "", false)))), "every reason word reads in Portuguese on a Portuguese screen");
  ok(!/<p[^>]*style=/.test(card("emptylist", "acc-200-x-0", true)) && /class="u-m-0-0-10px gm-warn"/.test(card("emptylist", "acc-200-x-0", true)) && /class="u-m-0-0-10px muted"/.test(card("emptylist", "acc-200-x-0", true)), "the notice uses the card's existing classes and no inline style");
  ok(plain(card("constructor", "acc-200-x-0", true)).includes("Connect Facebook") && !plain(card("constructor", "acc-200-x-0", true)).includes("What Facebook answered"), "a made up word in the address (constructor) shows no notice");
  const garbage = plain(card("emptylist", "acc-200-x-0.<script>.zzz-1-x-1.acc-99999-x-0.own-4000-100-0", true));
  ok(garbage.includes("Pages list (/me/accounts): HTTP 200, 0 items") && !garbage.includes("script") && !garbage.includes("zzz") && !garbage.includes("HTTP 99999"), "a garbled mdiag keeps only well formed known steps", garbage);
  const one = plain(card("failedowned", "own-403-200-1", true));
  ok(one.includes("HTTP 403, Facebook code 200, 1 item") && !one.includes("1 items"), "one item reads \"1 item\"");

  // gmMetaReturnRead with a fake window: the words are read and taken out of the address
  const returnRead = (search, finishCall) => {
    const src = varSrc("GM_META_REASONS", gmSrc) + "\n" + varSrc("GM_META_STEPS", gmSrc) + "\nvar gmMetaNotice = ''; var gmMetaDiag = []; var gmMetaReturnDone = false; var gmEstimatesSection = ''; var gmMetaFocus = false; var gmMetaStatus = 1; var gmMetaFinishing = false;\n" +
      "function gmConnectFinish(kind, done) { " + (finishCall || "return false;") + " }\nfunction gmRenderEstimatesTab() {}\n" + ["gmMetaHas", "gmMetaDiagParse", "gmMetaReturnRead"].map((n) => fnSrc(n, gmSrc)).join("\n") +
      "\ngmMetaReturnRead(); return { notice: gmMetaNotice, diag: gmMetaDiag, finishing: gmMetaFinishing, url: window.location.search };";
    const win = { location: { search, pathname: "/portal.html", hash: "" }, history: { replaceState(a, b, to) { win.location.search = to.slice(to.indexOf("?") === -1 ? to.length : to.indexOf("?")); } } };
    return new Function("window", src)(win);
  };
  const a = returnRead("?tab=gmestimates&meta=failedowned&mdiag=acc-200-x-0.own-403-200-0");
  ok(a.notice === "failedowned" && a.diag.length === 2 && a.diag[1].m === 200 && a.url === "?tab=gmestimates", "the address is read (word and numbers) and both are taken out of it", a);
  const b = returnRead("?tab=gmestimates&meta=constructor");
  ok(b.notice === "" && b.url === "?tab=gmestimates", "a made up word is ignored and still taken out of the address", b);
  const c = returnRead("?tab=gmestimates&meta=finish", "var f = function() { done('failedstore', 'hold-0-x-2'); }; f(); return true;");
  ok(c.notice === "failedstore" && c.diag.length === 1 && c.diag[0].n === 2, "the finish step's refusal (word and numbers) is shown", c);
  // the finish call passes the Worker's reason on
  const takeSrc = "var GM_CONNECT_FINISH_KEY = 'x';\nfunction gmConnectFinishTake() { return 'c'.repeat(48); }\n" + fnSrc("gmConnectFinish", gmSrc);
  const seen = [];
  await new Promise((resolve) => {
    const gmApi = () => Promise.reject(Object.assign(new Error("x"), { data: { reason: "failedstore", diag: "hold-0-x-3" } }));
    new Function("gmApi", "done", "console", takeSrc + "\ngmConnectFinish('meta', done);")(gmApi, (w, d) => { seen.push([w, d]); resolve(); }, { error() {} });
  });
  ok(JSON.stringify(seen) === JSON.stringify([["failedstore", "hold-0-x-3"]]), "gmConnectFinish hands on the reason word and the numbers of a refused finish", seen);
}

// 3. who connected: the login's email (Lead Sync), and the granted permission names
{
  const mk = (me, extra) => { const m = newMeta(); m.accounts = [P("111")]; m.meData = me; Object.assign(m, extra || {}); return m; };
  const sel = (w) => w.d.q("SELECT connected_email e, connected_email_state s, granted_scopes g, connected_by b FROM gm_meta_connections WHERE client_id = 'c1'");
  {
    const r = await run(mk({ id: "777001", name: "Zeta Person", email: "  Person@Example.COM " }, { permissions: ["pages_show_list", "ads_read"] }));
    const f = await finish(r);
    const row = sel(r.w)[0];
    ok(f.status === 200 && row && row.e === "person@example.com" && row.s === "shared", "who connected: a shared email is stored lowercase and trimmed, state shared", [f.status, row]);
    ok(JSON.parse(row.g).join() === "pages_show_list,ads_read", "who connected: the granted permission names are stored (declined ones are not)", row.g);
    const st = await (await r.w.F.handleGetGmMetaStatus("c1", get("/x"), r.w.env)).json();
    ok(st.connected_email === "person@example.com" && st.connected_email_state === "shared" && st.ads_read === true && !/EAA|token/i.test(JSON.stringify(st)), "who connected: the status shows the email to this business, ads_read is true, no token", st);
    ok(hasLog(r, /who connected: GET \/me returned HTTP 200, name present, email shared \(shared\)/) && hasLog(r, /GET \/me\/permissions returned HTTP 200, 2 granted permission names/), "who connected: the log names each call, the status and the count, and never the email", r.logs.filter((l) => /who connected|permissions/.test(l)));
    ok(!r.logs.some((l) => /person@example\.com/i.test(l)), "the email is in no log line");
    ok(r.loc.indexOf("example.com") === -1, "the email is in no address");
    // a second business reads nothing of it
    const other = await (await r.w.F.handleGetGmMetaStatus("c1", get("/x"), Object.assign({}, r.w.env))).json();
    const nobody = await r.w.F.metaStatusPayload(r.w.env, "c2");
    ok(other.connected_email === "person@example.com" && nobody.connected === false && nobody.connected_email === undefined, "a second business's status holds no email of this one", nobody);
    // disconnect removes it with the connection
    const dis = await r.w.F.handlePostGmMetaDisconnect("c1", post("/x"), r.w.env);
    ok(dis.status === 200 && sel(r.w).length === 0, "disconnect deletes the connection row, and the email with it", [dis.status, sel(r.w).length]);
  }
  {
    const r = await run(mk({ id: "777001", name: "Zeta Person" }));
    await finish(r);
    const row = sel(r.w)[0];
    ok(row && row.e === null && row.s === "not_shared" && r.word === "finish", "who connected: no email in the answer is not_shared, never an error, the connect goes on", [r.word, row]);
  }
  for (const bad of ["not an email", "a@b", "x".repeat(250) + "@example.com", "two@@example.com", "a b@example.com", 42, { x: 1 }]) {
    const r = await run(mk({ id: "777001", name: "Zeta Person", email: bad }));
    await finish(r);
    const row = sel(r.w)[0];
    ok(row && row.e === null && row.s === "not_shared", "who connected: a malformed email is dropped (" + JSON.stringify(bad).slice(0, 30) + ")", row);
  }
  {
    const r = await run(mk({ id: "777001", name: "Zeta Person", email: "p@example.com" }, { permErr: { status: 500, code: 1 } }));
    const f = await finish(r);
    const row = sel(r.w)[0];
    ok(f.status === 200 && row.g === null && row.e === "p@example.com" && hasLog(r, /GET \/me\/permissions failed, HTTP 500, Meta code 1, 0 granted permission names/), "the permission list failing never blocks the connect, and the log names the call, status, code and count", [f.status, row, r.logs.filter((l) => /permissions/.test(l))]);
    const st = await (await r.w.F.handleGetGmMetaStatus("c1", get("/x"), r.w.env)).json();
    ok(st.ads_read === null, "unknown permissions: ads_read is null (the screen asks Meta instead)", st.ads_read);
  }
  {
    const r = await run(mk({ id: "777001", name: "Zeta Person", email: "p@example.com" }), { emailCols: false });
    const f = await finish(r);
    ok(r.word === "finish" && f.status === 200 && r.w.d.q("SELECT client_id FROM gm_meta_connections").length === 1 && logged.slice(-15).some((l) => /who connected was not saved \(columns_missing, 0 of 1 connection rows updated\)/.test(l)), "columns missing: the connect still works, one line says columns_missing with the count", [r.word, f.status]);
    const st = await (await r.w.F.handleGetGmMetaStatus("c1", get("/x"), r.w.env)).json();
    ok(st.connected === true && st.connected_email_state === "unknown" && st.connected_email === "" && st.ads_read === null, "columns missing: the status is shown without the email, state unknown", st);
  }
  const gm = readFileSync(new URL("gm.js", root), "utf8");
  ok(/e-mail não compartilhado/.test(gm) && /email not shared/.test(gm), "the Lead Sync card says \"email not shared\" in both languages");
}

console.log = realLog; console.error = realErr;
realLog("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
