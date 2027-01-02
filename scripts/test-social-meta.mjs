// Phase 0 of the Apex social builds: the shared Meta layer (worker/social-meta.mjs),
// its additive migration and the columns check script. Fake fetch only. No network,
// no real token, no live database.
//
//   node scripts/test-social-meta.mjs
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import * as M from "../worker/social-meta.mjs";
import { missingAlterLines } from "./social-meta-columns-check.mjs";

const here = (p) => new URL("../" + p, import.meta.url);
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label +
    (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};

// Capture every console line so a token anywhere in output fails a test.
const logged = [];
for (const k of ["log", "info", "warn", "error"]) { const o = console[k].bind(console); console[k] = (...a) => { logged.push(a.map(String).join(" ")); o(...a); }; }

const TOKEN = "EAAtestTOKEN1234567890abcdefghijklmnopqrstuvwxyz";
const SECRET_READ = "EAAreadSECRET1234567890abcdefghijklmnopqrstuvwxyz";
const SECRET_PUB = "EAApublishSECRET1234567890abcdefghijklmnopqrstuv";
const SECRET_INBOX = "EAAinboxSECRET1234567890abcdefghijklmnopqrstuvw";
const APP_SECRET = "appsecretvalue0123456789";
const env = { SOCIAL_META_TOKEN: SECRET_READ, SOCIAL_META_PUBLISH_TOKEN: SECRET_PUB, SOCIAL_META_INBOX_TOKEN: SECRET_INBOX };
const ALL_TOKENS = [TOKEN, SECRET_READ, SECRET_PUB, SECRET_INBOX, APP_SECRET];

// A fake Graph. handler(url, init) returns {status, body} or throws.
function fake(handler) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    const r = await handler(String(url), init || {}, calls.length);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, headers: { get: () => null }, json: async () => r.body, text: async () => JSON.stringify(r.body) };
  };
  f.calls = calls;
  return f;
}
const deps = (f, extra) => Object.assign({
  fetch: f, open: async (e, s) => String(s).replace(/^sealed:/, ""), seal: async (e, p) => "sealed:" + p, now: () => 1000
}, extra || {});
const pubScopes = JSON.stringify(["pages_manage_posts", "pages_read_engagement", "pages_show_list"]);
const fbConn = (o) => Object.assign({ id: "c1", business_id: "client1", network: "facebook", account_id: "555", sealed_token: "sealed:" + TOKEN, scopes: pubScopes, state: "connected" }, o || {});
const bearer = (call) => (call.init.headers || {}).Authorization;

// ---- constants ----
t("GRAPH_VERSION", M.GRAPH_VERSION, "v27.0");
t("META_PURPOSES", M.META_PURPOSES, ["read", "publish", "inbox", "ads_read", "ads_manage"]);
t("page tasks", M.SOCIAL_META_PAGE_TASKS, { publish: ["CREATE_CONTENT"], inbox: ["MODERATE"] });
t("read scopes", M.SOCIAL_META_SCOPES.read, ["instagram_basic", "pages_read_engagement", "pages_show_list"]);
t("publish facebook scopes", M.SOCIAL_META_SCOPES.publish.facebook, ["pages_manage_posts", "pages_read_engagement", "pages_show_list"]);
t("publish instagram scopes", M.SOCIAL_META_SCOPES.publish.instagram, ["instagram_basic", "instagram_content_publish", "pages_read_engagement"]);
t("inbox facebook scopes", M.SOCIAL_META_SCOPES.inbox.facebook, ["pages_show_list", "pages_manage_metadata", "pages_messaging", "pages_read_engagement"]);
t("inbox instagram scopes", M.SOCIAL_META_SCOPES.inbox.instagram, ["instagram_basic", "instagram_manage_messages", "pages_show_list", "pages_manage_metadata", "pages_read_engagement"]);
t("askWith inbox", M.SOCIAL_META_SCOPES.askWith.inbox, ["business_management"]);
{
  const req = JSON.stringify([M.SOCIAL_META_SCOPES.read, M.SOCIAL_META_SCOPES.publish, M.SOCIAL_META_SCOPES.inbox]);
  t("no forbidden scope in any required list", /business_management|ads_management|ads_read|publish_video/.test(req), false);
}

// ---- scopesForPurposes, connectionScopes, missingScopes, missingPageTasks ----
{
  const u = M.scopesForPurposes(["publish", "inbox"], ["facebook", "instagram"]);
  t("union has no duplicates", u.length, new Set(u).size);
  t("union has pages_messaging and instagram_content_publish", [u.includes("pages_messaging"), u.includes("instagram_content_publish")], [true, true]);
  t("union leaves business_management out", u.includes("business_management"), false);
  t("business_management only when asked by name", M.scopesForPurposes(["inbox"], ["facebook"], ["inbox"]).includes("business_management"), true);
  t("asked for publish does not add it", M.scopesForPurposes(["publish"], ["facebook"], ["publish"]).includes("business_management"), false);
  t("one network only", M.scopesForPurposes(["publish"], ["facebook"]).includes("instagram_content_publish"), false);
}
t("connectionScopes JSON", M.connectionScopes({ scopes: '["a","b"]' }), ["a", "b"]);
t("connectionScopes comma text", M.connectionScopes({ scopes: "a, b ,c" }), ["a", "b", "c"]);
t("connectionScopes null", M.connectionScopes({ scopes: null }), []);
t("connectionScopes no conn", M.connectionScopes(null), []);
t("connectionScopes garbage", M.connectionScopes({ scopes: "{not json[" }).every((x) => typeof x === "string"), true);
t("connectionScopes object json", M.connectionScopes({ scopes: '{"a":1}' }), []);
t("connectionScopes already array", M.connectionScopes({ scopes: ["x"] }), ["x"]);
t("missingScopes none", M.missingScopes(fbConn(), "publish"), []);
t("missingScopes some", M.missingScopes(fbConn({ scopes: '["pages_show_list"]' }), "publish"), ["pages_manage_posts", "pages_read_engagement"]);
t("missingScopes instagram", M.missingScopes({ network: "instagram", scopes: '["instagram_basic"]' }, "publish"), ["instagram_content_publish", "pages_read_engagement"]);
t("missingPageTasks none", M.missingPageTasks(["CREATE_CONTENT", "MANAGE", "MODERATE", "ADVERTISE"], "publish"), []);
t("missingPageTasks some", M.missingPageTasks(["MODERATE"], "publish"), ["CREATE_CONTENT"]);
t("missingPageTasks partial access is enough to publish", M.missingPageTasks(["CREATE_CONTENT", "MODERATE"], "publish"), []);
t("missingPageTasks inbox", M.missingPageTasks(["MODERATE"], "inbox"), []);
t("missingPageTasks null", M.missingPageTasks(null, "inbox"), ["MODERATE"]);

// ---- resolveToken ----
{
  const f = fake(() => ({ status: 200, body: {} }));
  const d = deps(f);
  let r = await M.resolveToken(env, fbConn(), "publish", d);
  t("sealed token opened", [r.ok, r.token === TOKEN, r.source], [true, true, "sealed"]);
  r = await M.resolveToken(env, fbConn({ business_id: "apex" }), "publish", d);
  t("sealed preferred over secret (apex)", [r.source, r.token === TOKEN], ["sealed", true]);
  r = await M.resolveToken(env, fbConn({ sealed_token: null, business_id: "apex" }), "publish", d);
  t("apex publish uses only the publish secret", [r.ok, r.token === SECRET_PUB, r.source], [true, true, "secret"]);
  r = await M.resolveToken(env, fbConn({ sealed_token: null, business_id: "apex" }), "read", d);
  t("apex read uses only the read secret", r.token === SECRET_READ, true);
  r = await M.resolveToken(env, fbConn({ sealed_token: null, business_id: "apex" }), "inbox", d);
  t("apex inbox uses only the inbox secret", r.token === SECRET_INBOX, true);
  r = await M.resolveToken({ SOCIAL_META_TOKEN: SECRET_READ }, fbConn({ sealed_token: null, business_id: "apex" }), "publish", d);
  t("publish never falls back to the read token", [r.ok, r.kind], [false, "not_connected"]);
  r = await M.resolveToken({ SOCIAL_META_PUBLISH_TOKEN: SECRET_PUB }, fbConn({ sealed_token: null, business_id: "apex" }), "read", d);
  t("read never uses the publish token", [r.ok, r.kind], [false, "not_connected"]);
  r = await M.resolveToken({ SOCIAL_META_PUBLISH_TOKEN: SECRET_PUB, SOCIAL_META_TOKEN: SECRET_READ }, fbConn({ sealed_token: null, business_id: "apex" }), "inbox", d);
  t("inbox never falls back to another secret", [r.ok, r.kind], [false, "not_connected"]);
  for (const p of ["read", "publish", "inbox"]) {
    r = await M.resolveToken(env, fbConn({ sealed_token: null, business_id: "client1" }), p, d);
    t("other business, no sealed token, " + p + ": not_connected", [r.ok, r.kind, JSON.stringify(r).includes("SECRET")], [false, "not_connected", false]);
  }
  r = await M.resolveToken(env, fbConn({ scopes: '["pages_show_list"]' }), "publish", d);
  t("sealed token missing scope", [r.ok, r.kind], [false, "missing_scope"]);
  let opened = 0;
  const d2 = deps(f, { open: async () => { opened++; return TOKEN; } });
  r = await M.resolveToken(env, fbConn({ state: "needs_reconnect" }), "publish", d2);
  t("needs_reconnect row: kind and nothing opened", [r.ok, r.kind, opened], [false, "needs_reconnect", 0]);
  r = await M.resolveToken(env, fbConn(), "publish", deps(f, { open: async () => { throw new Error("bad seal"); } }));
  t("unseal failure is needs_reconnect", [r.ok, r.kind], [false, "needs_reconnect"]);
  r = await M.resolveToken(env, null, "publish", d);
  t("no row is not_connected", r.kind, "not_connected");
  t("resolveToken made no fetch", f.calls.length, 0);
}

// ---- metaGraph ----
{
  const f = fake(() => ({ status: 200, body: { id: "9" } }));
  let r = await M.metaGraph(deps(f), TOKEN, "GET", "/555", { fields: "id,name" });
  t("GET ok", [r.ok, r.data], [true, { id: "9" }]);
  let c = f.calls[0];
  t("GET url", c.url, "https://graph.facebook.com/v27.0/555?fields=id%2Cname");
  t("token only in Bearer header", [bearer(c), c.url.includes(TOKEN), String(c.init.body || "").includes(TOKEN)], ["Bearer " + TOKEN, false, false]);
  t("no appsecret_proof without app secret", c.url.includes("appsecret_proof"), false);
  r = await M.metaGraph(deps(f, { appSecret: APP_SECRET }), TOKEN, "GET", "/555", {});
  const proof = createHmac("sha256", APP_SECRET).update(TOKEN).digest("hex");
  t("appsecret_proof set and correct", f.calls[1].url.includes("appsecret_proof=" + proof), true);
  t("app secret never in url", f.calls[1].url.includes(APP_SECRET), false);
  r = await M.metaGraph(deps(f, { appSecret: APP_SECRET }), TOKEN, "POST", "/555/feed", { message: "hi" });
  c = f.calls[2];
  const body = JSON.parse(c.init.body);
  t("POST sends JSON body with proof, token not in url or body", [c.init.method, body.message, body.appsecret_proof === proof, c.url.includes(TOKEN), c.init.body.includes(TOKEN)], ["POST", "hi", true, false, false]);
  t("POST content type json", c.init.headers["Content-Type"], "application/json");
  t("POST url has no query params", c.url, "https://graph.facebook.com/v27.0/555/feed");
  // errors
  const bad = fake(() => ({ status: 400, body: { error: { code: 190, error_subcode: 463, message: "Bad token " + TOKEN } } }));
  r = await M.metaGraph(deps(bad), TOKEN, "GET", "/me", {});
  t("auth error shape", [r.ok, r.kind, r.code, r.subcode, r.status, r.retryable, r.needsReconnect], [false, "auth", 190, 463, 400, false, true]);
  t("error text has no token", JSON.stringify(r).includes(TOKEN), false);
  const net = fake(() => { throw new TypeError("fetch failed " + TOKEN); });
  r = await M.metaGraph(deps(net), TOKEN, "GET", "/me", {});
  t("network failure is transient", [r.ok, r.kind, r.retryable], [false, "transient", true]);
  t("network error text has no token", JSON.stringify(r).includes(TOKEN), false);
  const slow = async (url, init) => new Promise((_, rej) => { init.signal.addEventListener("abort", () => { const e = new Error("aborted"); e.name = "AbortError"; rej(e); }); });
  const t0 = Date.now();
  r = await M.metaGraph(deps(slow, { timeoutMs: 30 }), TOKEN, "GET", "/me", {});
  t("timeout is transient and fires", [r.ok, r.kind, r.retryable, Date.now() - t0 < 2000], [false, "transient", true, true]);
  const nojson = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new Error("not json"); } });
  r = await M.metaGraph(deps(nojson), TOKEN, "GET", "/me", {});
  t("unreadable answer is a failure, not a success", r.ok, false);
}

// ---- callGraph ----
{
  const f = fake(() => ({ status: 200, body: { ok: 1 } }));
  let r = await M.callGraph(deps(f), env, fbConn({ scopes: '["pages_show_list"]' }), "publish", "POST", "/555/feed", { message: "x" });
  t("missing scope: no Meta call", [r.ok, r.kind, f.calls.length], [false, "missing_scope", 0]);
  r = await M.callGraph(deps(f), env, fbConn({ sealed_token: null }), "publish", "POST", "/555/feed", {});
  t("not connected: no Meta call", [r.ok, r.kind, f.calls.length], [false, "not_connected", 0]);
  r = await M.callGraph(deps(f), env, fbConn({ state: "needs_reconnect" }), "publish", "GET", "/555", {});
  t("needs_reconnect: no Meta call", [r.kind, f.calls.length], ["needs_reconnect", 0]);
  r = await M.callGraph(deps(f), env, fbConn(), "publish", "POST", "/555/feed", { message: "x" });
  t("good call goes out with the row token", [r.ok, f.calls.length, bearer(f.calls[0])], [true, 1, "Bearer " + TOKEN]);
  r = await M.callGraph(deps(f), env, fbConn({ sealed_token: null, business_id: "apex" }), "inbox", "GET", "/me", {});
  t("secret path calls with the inbox secret (no pre-check)", [r.ok, bearer(f.calls[1])], [true, "Bearer " + SECRET_INBOX]);
  const noScope = fake(() => ({ status: 403, body: { error: { code: 200, message: "permission" } } }));
  r = await M.callGraph(deps(noScope), env, fbConn({ sealed_token: null, business_id: "apex" }), "publish", "POST", "/555/feed", {});
  t("secret path classifies the answer afterwards", [r.ok, r.kind], [false, "missing_scope"]);
}

// ---- metaPageToken ----
{
  const accounts = { data: [
    { id: "111", name: "Other", access_token: "PAGETOKEN-OTHER", tasks: ["MODERATE"] },
    { id: "555", name: "Mine", access_token: "PAGETOKEN-MINE", tasks: ["CREATE_CONTENT", "MANAGE", "MODERATE"] },
    { id: "777", name: "IgPage", access_token: "PAGETOKEN-IG", tasks: ["MODERATE"] }
  ] };
  const f = fake(() => ({ status: 200, body: accounts }));
  const readScopes = JSON.stringify(["instagram_basic", "pages_read_engagement", "pages_show_list"]);
  let r = await M.metaPageToken(deps(f), env, fbConn({ scopes: readScopes }));
  t("facebook row picks its Page", [r.ok, r.pageId, r.pageToken, r.tasks], [true, "555", "PAGETOKEN-MINE", ["CREATE_CONTENT", "MANAGE", "MODERATE"]]);
  t("lookup request", [f.calls[0].url, bearer(f.calls[0])], ["https://graph.facebook.com/v27.0/me/accounts?fields=id%2Cname%2Caccess_token%2Ctasks&limit=100", "Bearer " + TOKEN]);
  r = await M.metaPageToken(deps(f), env, { id: "c2", business_id: "client1", network: "instagram", account_id: "17841", page_id: "777", sealed_token: "sealed:" + TOKEN, scopes: readScopes, state: "connected" });
  t("instagram row picks its Page by page_id", [r.ok, r.pageId, r.pageToken, r.tasks], [true, "777", "PAGETOKEN-IG", ["MODERATE"]]);
  r = await M.metaPageToken(deps(f), env, fbConn({ account_id: "999", scopes: readScopes }));
  t("Page not in the list", [r.ok, r.kind], [false, "not_found"]);
  r = await M.metaPageToken(deps(f), env, { id: "c3", business_id: "client1", network: "instagram", account_id: "17841", sealed_token: "sealed:" + TOKEN, scopes: readScopes });
  t("instagram row without page_id", [r.ok, r.kind], [false, "not_found"]);
  const empty = fake((url) => url.includes("/me/accounts") ? { status: 200, body: { data: [] } } : { status: 200, body: { id: "555" } });
  r = await M.metaPageToken(deps(empty), env, fbConn({ scopes: readScopes }));
  t("empty list with a sealed Page token: use that token, tasks unknown", [r.ok, r.pageId, r.pageToken === TOKEN, r.tasks], [true, "555", true, null]);
  const nope = fake(() => ({ status: 400, body: { error: { code: 190, message: "x" } } }));
  r = await M.metaPageToken(deps(nope), env, fbConn({ scopes: readScopes }));
  t("lookup auth failure is passed on", [r.ok, r.kind], [false, "auth"]);
  r = await M.metaPageToken(deps(f), env, fbConn({ sealed_token: null }));
  t("no token: not_connected", [r.ok, r.kind], [false, "not_connected"]);
}

// ---- metaPageToken: purpose argument (review B3 of the scheduler) ----
{
  const accounts = { data: [{ id: "555", name: "Mine", access_token: "PAGETOKEN-MINE", tasks: ["CREATE_CONTENT"] }] };
  const apexFb = (o) => fbConn(Object.assign({ business_id: "apex", sealed_token: null }, o || {}));
  const bearerOf = (f) => bearer(f.calls[0]);
  let f = fake(() => ({ status: 200, body: accounts }));
  let r = await M.metaPageToken(deps(f), env, apexFb(), "publish");
  t("purpose publish: lookup uses the publish secret, never the read secret", [r.ok, bearerOf(f)], [true, "Bearer " + SECRET_PUB]);
  f = fake(() => ({ status: 200, body: accounts }));
  r = await M.metaPageToken(deps(f), env, apexFb(), "inbox");
  t("purpose inbox: lookup uses the inbox secret, never the publish secret", [r.ok, bearerOf(f)], [true, "Bearer " + SECRET_INBOX]);
  f = fake(() => ({ status: 200, body: accounts }));
  r = await M.metaPageToken(deps(f), env, apexFb());
  t("no purpose: still the read secret", [r.ok, bearerOf(f)], [true, "Bearer " + SECRET_READ]);
  f = fake(() => ({ status: 200, body: accounts }));
  r = await M.metaPageToken(deps(f), { SOCIAL_META_TOKEN: SECRET_READ }, apexFb(), "publish");
  t("publish lookup with only the read secret set: not connected, zero calls", [r.ok, r.kind, f.calls.length], [false, "not_connected", 0]);
  f = fake(() => ({ status: 200, body: accounts }));
  r = await M.metaPageToken(deps(f), { SOCIAL_META_PUBLISH_TOKEN: SECRET_PUB }, apexFb(), "inbox");
  t("inbox lookup with only the publish secret set: not connected, zero calls", [r.ok, r.kind, f.calls.length], [false, "not_connected", 0]);
  r = await M.metaPageToken(deps(f), env, apexFb(), "bogus");
  t("unknown purpose: bad_purpose", [r.ok, r.kind], [false, "bad_purpose"]);
}

// ---- metaPageToken: review fixes B1, B2, B3 ----
{
  const inboxOnly = JSON.stringify(["pages_show_list", "pages_manage_metadata", "pages_messaging", "pages_read_engagement"]);
  const publishOnly = JSON.stringify(["pages_manage_posts", "pages_read_engagement", "pages_show_list"]);
  const readScopes = JSON.stringify(["instagram_basic", "pages_read_engagement", "pages_show_list"]);
  const accounts = { data: [{ id: "555", name: "Mine", access_token: "PAGETOKEN-MINE", tasks: ["MODERATE"] }] };
  const f = fake(() => ({ status: 200, body: accounts }));
  // B1
  let r = await M.metaPageToken(deps(f), env, fbConn({ scopes: inboxOnly }));
  t("B1 facebook row with inbox scopes only gets its Page token", [r.ok, r.pageToken], [true, "PAGETOKEN-MINE"]);
  r = await M.metaPageToken(deps(f), env, fbConn({ scopes: publishOnly }));
  t("B1 facebook row with publish scopes only gets its Page token", [r.ok, r.pageToken], [true, "PAGETOKEN-MINE"]);
  // B2: a person's token with an empty list is not a Page token
  const person = fake((url) => url.includes("/me/accounts") ? { status: 200, body: { data: [] } } : { status: 200, body: { id: "999" } });
  r = await M.metaPageToken(deps(person), env, fbConn({ scopes: readScopes }));
  t("B2 empty list and /me is another id: not_found, token not returned", [r.ok, r.kind, JSON.stringify(r).includes(TOKEN)], [false, "not_found", false]);
  const own = fake((url) => url.includes("/me/accounts") ? { status: 200, body: { data: [] } } : { status: 200, body: { id: "555" } });
  r = await M.metaPageToken(deps(own), env, fbConn({ scopes: readScopes }));
  t("B2 empty list and /me equals the Page id: sealed token is the Page token", [r.ok, r.pageId, r.pageToken === TOKEN, r.tasks], [true, "555", true, null]);
  // B2: a list error of kind other (line 253 fallback)
  const pageTok = (meId) => fake((url) => url.includes("/me/accounts") ? { status: 400, body: { error: { code: 100, message: "not a user" } } } : { status: 200, body: { id: meId } });
  r = await M.metaPageToken(deps(pageTok("555")), env, fbConn({ scopes: readScopes }));
  t("B2 list error other and /me equals the Page id: sealed token used", [r.ok, r.pageToken === TOKEN], [true, true]);
  r = await M.metaPageToken(deps(pageTok("999")), env, fbConn({ scopes: readScopes }));
  t("B2 list error other and /me is another id: not_found", [r.ok, r.kind], [false, "not_found"]);
  // B3: Page on the second page of the list
  const paged = fake((url) => url.includes("after=CUR1")
    ? { status: 200, body: { data: [{ id: "555", access_token: "PAGETOKEN-MINE", tasks: ["MODERATE"] }] } }
    : { status: 200, body: { data: [{ id: "111", access_token: "PAGETOKEN-OTHER" }], paging: { cursors: { after: "CUR1" }, next: "https://graph.facebook.com/next" } } });
  r = await M.metaPageToken(deps(paged), env, fbConn({ scopes: readScopes }));
  t("B3 Page on the second page is found", [r.ok, r.pageToken, paged.calls.length], [true, "PAGETOKEN-MINE", 2]);
  t("B3 second address carries after and both ask limit 100", [!!(paged.calls[1] && paged.calls[1].url.includes("after=CUR1")), paged.calls[0].url.includes("limit=100")], [true, true]);
  // sealed row guards
  const g = fake(() => ({ status: 200, body: accounts }));
  r = await M.metaPageToken(deps(g), env, fbConn({ state: "needs_reconnect" }));
  t("needs_reconnect row: zero calls", [r.ok, r.kind, g.calls.length], [false, "needs_reconnect", 0]);
  r = await M.metaPageToken(deps(g), env, fbConn({ account_id: "55/../5" }));
  t("Page id not digits: not_found, zero calls", [r.ok, r.kind, g.calls.length], [false, "not_found", 0]);
}

// ---- metaGraph path guard, POST outcome, thrown text, purpose guard (review notes) ----
{
  const f = fake(() => ({ status: 200, body: { id: "9" } }));
  for (const bad of ["/555/../me/accounts", "/me#x", "/me?access_token=x", "/555/../../x", "/me?x=1#y", "/a b", "//evil.com"]) {
    const r = await M.metaGraph(deps(f), TOKEN, "GET", bad, {});
    t("metaGraph refuses path " + bad, [r.ok, f.calls.length], [false, 0]);
  }
  let r = await M.metaGraph(deps(f), TOKEN, "GET", "/555/subscribed_apps", {});
  t("metaGraph accepts a normal path", r.ok, true);
  const slowPost = async (url, init) => new Promise((_, rej) => { init.signal.addEventListener("abort", () => { const e = new Error("aborted"); e.name = "AbortError"; rej(e); }); });
  r = await M.metaGraph(deps(slowPost, { timeoutMs: 30 }), TOKEN, "POST", "/555/feed", { message: "x" });
  t("timed out POST is not retryable (double post risk)", [r.ok, r.retryable], [false, false]);
  r = await M.metaGraph(deps(fake(() => { throw new TypeError("fetch failed"); })), TOKEN, "POST", "/555/feed", {});
  t("network failure on POST is not retryable", r.retryable, false);
  r = await M.metaGraph(deps(fake(() => ({ status: 503, body: {} }))), TOKEN, "POST", "/555/feed", {});
  t("5xx on POST is not retryable", r.retryable, false);
  r = await M.metaGraph(deps(fake(() => ({ status: 503, body: {} }))), TOKEN, "GET", "/555", {});
  t("5xx on GET stays retryable", r.retryable, true);
  r = await M.metaGraph(deps(fake(() => ({ status: 429, body: {} }))), TOKEN, "POST", "/555/feed", {});
  t("rate refusal on POST stays retryable", r.retryable, true);
  // thrown error text is never returned, even without a token in it
  r = await M.metaGraph(deps(fake(() => { throw new TypeError("internal host details here"); })), TOKEN, "GET", "/me", {});
  t("thrown text is replaced by a fixed label", r.message, "network failure");
  // purpose guard
  const d = deps(f);
  const before = f.calls.length;
  for (const p of ["Read", "constructor", "__proto__", "toString", undefined]) {
    const rr = await M.callGraph(d, env, fbConn({ sealed_token: null, business_id: "apex" }), p, "GET", "/me", {});
    t("callGraph wrong purpose " + String(p) + ": bad_purpose, no call", [rr.ok, rr.kind, f.calls.length - before], [false, "bad_purpose", 0]);
  }
}

// ---- subscribePage ----
{
  const f = fake(() => ({ status: 200, body: { success: true } }));
  const r = await M.subscribePage(deps(f), "555", "PAGETOKEN-MINE", ["messages", "messaging_postbacks"]);
  const c = f.calls[0];
  t("subscribePage request", [r.ok, c.init.method, c.url, bearer(c), JSON.parse(c.init.body)], [true, "POST", "https://graph.facebook.com/v27.0/555/subscribed_apps", "Bearer PAGETOKEN-MINE", { subscribed_fields: "messages,messaging_postbacks" }]);
  const bad = await M.subscribePage(deps(f), "555/../me", "x", ["messages"]);
  t("subscribePage refuses a Page id that is not digits", [bad.ok, f.calls.length], [false, 1]);
}

// ---- verifySignature ----
{
  const raw = '{"object":"page","entry":[]}';
  const good = "sha256=" + createHmac("sha256", APP_SECRET).update(raw).digest("hex");
  t("signature right (string)", await M.verifySignature(raw, good, APP_SECRET), true);
  t("signature right (bytes)", await M.verifySignature(new TextEncoder().encode(raw), good, APP_SECRET), true);
  t("signature right for non-ascii bytes", await M.verifySignature(new TextEncoder().encode("ol\u00e1 \u{1F600}"), "sha256=" + createHmac("sha256", APP_SECRET).update("ol\u00e1 \u{1F600}").digest("hex"), APP_SECRET), true);
  t("signature wrong", await M.verifySignature(raw, "sha256=" + "0".repeat(64), APP_SECRET), false);
  t("body changed", await M.verifySignature(raw + " ", good, APP_SECRET), false);
  t("missing header", await M.verifySignature(raw, undefined, APP_SECRET), false);
  t("missing secret", await M.verifySignature(raw, good, ""), false);
  t("wrong length", await M.verifySignature(raw, "sha256=abcd", APP_SECRET), false);
  t("no sha256= prefix", await M.verifySignature(raw, good.slice(7), APP_SECRET), false);
  t("non hex header", await M.verifySignature(raw, "sha256=" + "z".repeat(64), APP_SECRET), false);
  t("never throws on junk", await M.verifySignature(null, 42, null), false);
  t("upper case hex still equal", await M.verifySignature(raw, "sha256=" + good.slice(7).toUpperCase(), APP_SECRET), true);
}

// ---- classifyMetaError ----
{
  const c = (status, code, sub) => M.classifyMetaError({ status, body: { error: Object.assign({ message: "m" }, code === undefined ? {} : { code }, sub ? { error_subcode: sub } : {}) } });
  const row = (label, r, kind, retry, reconnect) => t(label, [r.kind, r.retryable, r.needsReconnect], [kind, retry, reconnect]);
  row("code 190", c(400, 190), "auth", false, true);
  row("code 190 sub 463", c(400, 190, 463), "auth", false, true);
  row("HTTP 401", c(401), "auth", false, true);
  for (const code of [4, 17, 32, 613, 80001, 80002]) { row("rate code " + code, c(400, code), "rate", true, false); }
  row("HTTP 429", c(429), "rate", true, false);
  for (const code of [1, 2, 341]) { row("transient code " + code, c(500, code), "transient", true, false); }
  row("HTTP 500", c(500), "transient", true, false);
  row("HTTP 503", c(503), "transient", true, false);
  row("code 10", c(403, 10), "missing_scope", false, false);
  for (const code of [200, 230, 299]) { row("missing_scope code " + code, c(403, code), "missing_scope", false, false); }
  row("code 300 is other", c(400, 300), "other", false, false);
  row("code 368", c(400, 368), "blocked", false, false);
  row("unknown 400", c(400, 100), "other", false, false);
  const abort = new Error("The operation was aborted"); abort.name = "AbortError";
  row("thrown timeout", M.classifyMetaError(abort), "transient", true, false);
  const to2 = new Error("x"); to2.name = "TimeoutError";
  row("thrown TimeoutError", M.classifyMetaError(to2), "transient", true, false);
  row("thrown network error", M.classifyMetaError(new TypeError("fetch failed")), "transient", true, false);
  const r = M.classifyMetaError({ status: 400, body: { error: { code: 190, message: "Bearer " + TOKEN + " access_token=" + TOKEN } } });
  t("message scrubbed and short", [r.message.includes(TOKEN), r.message.length <= 200], [false, true]);
  t("code and subcode carried", [c(400, 190, 460).code, c(400, 190, 460).subcode], [190, 460]);
  t("junk input does not throw", M.classifyMetaError(undefined).kind, "other");
  t("body as text", M.classifyMetaError({ status: 502, body: "<html>bad gateway</html>" }).kind, "transient");
}

// ---- stateForKind, scrub ----
t("stateForKind auth", M.stateForKind("auth"), "needs_reconnect");
t("stateForKind missing_scope", M.stateForKind("missing_scope"), "missing_scope");
t("stateForKind blocked", M.stateForKind("blocked"), "blocked_by_meta");
for (const k of ["rate", "transient", "other", "not_connected", "needs_reconnect", undefined]) { t("stateForKind " + k + " is null", M.stateForKind(k), null); }
{
  const s = M.scrub("fail EAAabc123 Bearer abc.def-123 https://x?access_token=SECRETVALUE&a=1 {\"access_token\":\"QQQ111\"} " + "A".repeat(40) + " ok words");
  t("scrub removes tokens", [/EAAabc123|abc\.def-123|SECRETVALUE|QQQ111|A{40}/.test(s), s.includes("ok words")], [false, true]);
  t("scrub keeps normal text", M.scrub("Invalid parameter on field message"), "Invalid parameter on field message");
  t("scrub handles non text", M.scrub(null), "");
}

// ---- columnsReady and the migration ----
const baseSql = readFileSync(here("migrations/social_stats.sql"), "utf8");
const migSql = readFileSync(here("migrations/social_meta_layer.sql"), "utf8");
const d1 = (raw) => ({ prepare: (sql) => ({ all: async () => ({ results: raw.prepare(sql).all() }) }) });
const NEW = ["page_id", "token_kind", "last_error_code", "webhook_subscribed", "webhook_last_event_at", "checked_at", "connected_by", "connected_at"];
{
  const raw = new DatabaseSync(":memory:");
  raw.exec(baseSql);
  t("columnsReady false on the old table", await M.columnsReady(d1(raw)), false);
  const old = raw.prepare("PRAGMA table_info(social_connection)").all();
  t("old table has none of the 8", NEW.filter((c) => old.some((r) => r.name === c)), []);
  t("check script: all 8 lines for an old table", missingAlterLines(old, migSql).map((l) => l.match(/ADD COLUMN (\w+)/)[1]), NEW);
  const stmts = migSql.split("\n").filter((l) => /^ALTER TABLE/.test(l));
  t("migration has exactly 8 ALTER lines", stmts.length, 8);
  t("migration is additive only (no DROP, CREATE, UPDATE, DELETE, RENAME)", /\b(DROP|CREATE|UPDATE|DELETE|RENAME|INSERT)\b/i.test(migSql.replace(/--.*$/gm, "")), false);
  t("migration does not touch state or scopes", /ADD COLUMN (state|scopes)\b/.test(migSql), false);
  // part updated: apply 3 of them
  for (const l of stmts.slice(0, 3)) { raw.exec(l); }
  const part = raw.prepare("PRAGMA table_info(social_connection)").all();
  t("check script: only the missing ones", missingAlterLines(part, migSql).map((l) => l.match(/ADD COLUMN (\w+)/)[1]), NEW.slice(3));
  t("columnsReady false while partly done", await M.columnsReady(d1(raw)), false);
  for (const l of missingAlterLines(part, migSql)) { raw.exec(l); }
  const full = raw.prepare("PRAGMA table_info(social_connection)").all();
  t("check script prints nothing for a full table (second run)", missingAlterLines(full, migSql), []);
  t("columnsReady true on the full table", await M.columnsReady(d1(raw)), true);
  const row = raw.prepare("INSERT INTO social_connection (id, business_id, network, account_key, name) VALUES ('a','b','facebook','k','n') RETURNING webhook_subscribed, state").get();
  t("new column default and old default", [row.webhook_subscribed, row.state], [0, "not_connected"]);
  t("columnsReady false when the query fails", await M.columnsReady({ prepare: () => { throw new Error("no table"); } }), false);
  t("columnsReady false for no db", await M.columnsReady(null), false);
}

// ---- the module stays what the contract says ----
{
  const src = readFileSync(here("worker/social-meta.mjs"), "utf8");
  t("module has no import from index.js", /from\s+["'][^"']*index\.js["']/.test(src), false);
  // Code only: a comment may say "DELETE" (the Graph API call) and the client Connect's own secret setting is named
  // SOCIAL_CLIENT_META_APP_SECRET (added 2027-01-01, commit 16bde4bb). Neither is a D1 write or a read of the admin secrets.
  const code = src.replace(/(^|\s)\/\/.*$/gm, "$1");
  t("module writes nothing to D1", /\.run\(|\.batch\(|INSERT |UPDATE |DELETE /.test(code), false);
  t("module never reads TOKEN_ENC_KEY or META_APP_SECRET", /TOKEN_ENC_KEY|META_APP_SECRET/.test(code.replace(/SOCIAL_META_APP_SECRET|SOCIAL_CLIENT_META_APP_SECRET/g, "")), false);
  t("module holds nothing about scheduling or inbox logic", /schedul|conversation|thread/i.test(src.replace(/\/\/.*$/gm, "")), false);
}

// ---- no token anywhere in any console output ----
t("no token in any console output", logged.some((l) => ALL_TOKENS.some((k) => l.includes(k))), false);

console.log(fails ? "\n" + fails + " FAILED" : "\nall passed");
process.exit(fails ? 1 : 0);
