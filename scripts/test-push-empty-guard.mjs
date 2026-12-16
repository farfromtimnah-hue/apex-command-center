// A push with no recipients goes to nobody (it used to go to every device of
// every business). The real Worker on the in-memory schema; nothing is sent.
//   node scripts/test-push-empty-guard.mjs
import { newAttackWorld, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};

const w = await newAttackWorld();
const d = w.d;
for (const u of ["login:owner1", "login:owner2"]) {
  d.x("INSERT INTO push_subscriptions (id, user_email, endpoint, p256dh, auth) VALUES (?, ?, ?, 'k', 'a')", "ps-" + u, u, "https://push.test/" + u);
}
d.x("INSERT INTO apns_device_tokens (token, user_email) VALUES ('tok-b', 'login:owner2')");

const untouched = () => d.one("SELECT COUNT(*) n FROM apns_device_tokens WHERE last_sent_at IS NOT NULL OR last_error IS NOT NULL").n === 0;
function quiet() { w.quietPush(); d.x("UPDATE apns_device_tokens SET last_sent_at = NULL, last_error = NULL, superseded_at = NULL"); }

for (const list of [[], undefined, null]) {
  quiet();
  const r = await w.W.pushToUsers(w.env, list, { title: "t", body: "b" });
  check("a list of " + JSON.stringify(list) + " sends nothing, web and iPhone", r.sent === 0 && r.total === 0 && w.pushedTo().length === 0 && untouched(), JSON.stringify(r) + " " + w.pushedTo().join());
}

quiet();
const named = await w.W.pushToUsers(w.env, ["login:owner1"], { title: "t", body: "b" });
check("a named list reaches exactly that list", w.pushedTo().join() === "login:owner1" && named.total === 1 && untouched(), JSON.stringify(named) + " " + w.pushedTo().join());
quiet();
const both = await w.W.pushToUsers(w.env, ["login:owner2"], { title: "t", body: "b" });
check("a named list still includes its iPhone registration", both.total === 2 && !untouched(), JSON.stringify(both));

// The real path: the bill mailbox fails to open and no developer row exists.
quiet();
d.x("DELETE FROM users WHERE role = 'developer'");
d.x("INSERT OR REPLACE INTO oauth_tokens (id, refresh_token, access_token_expires_at) VALUES ('zoho_mail', 'bad', 0)");
const waits = [];
await w.W.default.scheduled({ scheduledTime: Date.UTC(2026, 11, 16, 16, 0), cron: "*/5 * * * *" }, w.env, { waitUntil: (p) => waits.push(p) });
await Promise.allSettled(waits);
check("mailbox error with no developer row pushes nobody", w.pushedTo().length === 0 && untouched(), w.pushedTo().join());
process.exit(process.exitCode || 0);
