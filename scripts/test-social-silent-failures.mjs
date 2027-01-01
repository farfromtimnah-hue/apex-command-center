// Rule 15 for the social paths: every refusal or empty answer says which call, the status that came back and how many items, in the answer
// and in the log. A fake environment, no network.   node scripts/test-social-silent-failures.mjs
import { inboxWebhookGet, inboxWebhookPost, inboxDeletionPost } from "../worker/social-inbox.mjs";
import { clientLimited, faultReply } from "../worker/social-business.mjs";
import { handlePortalSocialConnect } from "../worker/social-connect.mjs";
import { youtubeClientCallback } from "../worker/social-youtube-connect.mjs";

const logged = [];
const realLog = console.log.bind(console);
console.log = (...a) => { logged.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")); };
console.error = console.log;
let passes = 0, fails = 0;
const t = (label, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passes++; } else { fails++; }
    realLog((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};
const said = (re) => logged.some((l) => re.test(l));
const mark = () => logged.length;
const since = (n) => logged.slice(n);

// ---- the two webhook handshakes and the signed delivery ----
{
    const env = { SOCIAL_META_WEBHOOK_VERIFY_TOKEN: "RIGHT-PHRASE" };
    let n = mark();
    const wrong = await inboxWebhookGet(new Request("https://x.test/api/social/meta/webhook?hub.mode=subscribe&hub.verify_token=WRONG&hub.challenge=1"), env);
    t("handshake with a wrong phrase: 403 and the log says why, without either phrase", [wrong.status, since(n).some((l) => /refused 403, hub.mode subscribe, verify phrase did not match/.test(l) && !/WRONG|RIGHT/.test(l))], [403, true]);
    n = mark();
    const missing = await inboxWebhookGet(new Request("https://x.test/api/social/meta/webhook?hub.mode=subscribe&hub.challenge=1"), env);
    t("handshake with no phrase: 403, logged as missing", [missing.status, since(n).some((l) => /verify phrase missing/.test(l))], [403, true]);
    n = mark();
    const off = await inboxWebhookGet(new Request("https://x.test/api/social/meta/webhook"), {});
    t("handshake with no verify token set: 503 and the log names the setting", [off.status, since(n).some((l) => /SOCIAL_META_WEBHOOK_VERIFY_TOKEN is not set/.test(l))], [503, true]);
    n = mark();
    const bad = await inboxWebhookPost(new Request("https://x.test/w", { method: "POST", headers: { "X-Hub-Signature-256": "sha256=" + "0".repeat(64) }, body: "{}" }), { SOCIAL_META_APP_SECRET: "S3CRET" }, null, {});
    t("a delivery with a wrong signature: 401 and the log says so with the body size", [bad.status, since(n).some((l) => /refused 401, the signature did not match \(header present, body 2 bytes\)/.test(l) && !/S3CRET/.test(l))], [401, true]);
    n = mark();
    const nosecret = await inboxWebhookPost(new Request("https://x.test/w", { method: "POST", body: "{}" }), {}, null, {});
    t("a delivery with no app secret set: 503 and the log names the setting", [nosecret.status, since(n).some((l) => /SOCIAL_META_APP_SECRET is not set/.test(l))], [503, true]);
    n = mark();
    const del = await inboxDeletionPost(new Request("https://x.test/d", { method: "POST", body: "signed_request=a.b" }), { SOCIAL_META_APP_SECRET: "S3CRET" }, {});
    t("a deletion request with a wrong signed request: 401 and the log says so", [del.status, since(n).some((l) => /deletion callback: refused 401/.test(l))], [401, true]);
}
// ---- a fault inside a route: the answer and the log both name the route, the action and the kind ----
{
    const deps = { jsonErr2: (pt, en, status) => ({ pt, en, status }) };
    const n = mark();
    const r = faultReply(deps, "social inbox", "reply-send", Object.assign(new TypeError("bad thing EAAabcdefghijklmnop123456 happened"), {}));
    t("a route fault answers 500 with the route, the action and the fault kind in both languages", [r.status, /\[social inbox reply-send: server fault TypeError\]/.test(r.en), /\[social inbox reply-send: server fault TypeError\]/.test(r.pt)], [500, true, true]);
    t("and the log line has the same, with no token", [since(n).some((l) => /social inbox reply-send failed with HTTP 500: TypeError/.test(l) && !/EAAabcdef/.test(l))], [true]);
}
// ---- the rate limiter that cannot be reached ----
{
    const n = mark();
    const limited = await clientLimited({ SOCIAL_LIMITER: { limit: async () => { throw new Error("counter down"); } } }, "b1", { username: "u" });
    t("an unreachable limiter lets the person through and says so in the log", [limited, since(n).some((l) => /limiter unreachable, the person is let through: counter down/.test(l))], [false, true]);
}
// ---- the Connect entry: a sign in with no login name, and tables not ready, each say why ----
{
    const deps = {
        authenticate: async () => ({ client_id: "test-client-temp-001", role: "client", username: "" }),
        bsIsStaff: () => false, jsonOk: (b) => ({ status: 200, body: b }), jsonErr: (m, s) => ({ status: s, body: { error: m } }),
        jsonErr2: (pt, en, status) => ({ status, body: { pt, en } })
    };
    const env = { DB: { prepare: () => ({ all: async () => ({ results: [] }), bind() { return this; }, first: async () => null }) } };
    const n = mark();
    const res = await handlePortalSocialConnect(new Request("https://x.test/api/portal/social/connect/start", { method: "POST" }), env, "start", deps);
    t("Connect with the tables not ready: not available, and the log says how many of the 3 tables exist", [res.status, since(n).some((l) => /not ready: 0 of the 3 connect tables exist/.test(l))], [503, true]);
}
// ---- the YouTube callback: a visit with no usable state and a refusal page ----
{
    const n = mark();
    const res = await youtubeClientCallback(new Request("https://x.test/cb"), {}, {});
    t("YouTube callback with no state: the plain page 400 and the log says the state is missing", [res.status, since(n).some((l) => /callback refused: status 400 reason state missing forged or too old/.test(l))], [400, true]);
}
console.log = realLog;
realLog("\n" + passes + " passed, " + fails + " failed");
process.exit(fails ? 1 : 0);
