// Security pass 2026-12-07 (Saturday items): staff alerts are tracked per person with a
// backup, "did not finish signing up" is raised, and the daily check lists Stripe's own
// subscriptions. The real Worker in memory, fake Stripe, fake push, fake Telegram.
//   node scripts/test-billing-alert-people-and-reconcile.mjs
import { newBilling, check } from "./fixtures/billing-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
import { generateKeyPairSync, randomBytes, createECDH } from "node:crypto";
// Real keys made for this run only, so the push really goes to the fake push address and counts as sent.
const vapid = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url");
const ecdh = createECDH("prime256v1"); ecdh.generateKeys();
const P256 = ecdh.getPublicKey().toString("base64url"), AUTH = randomBytes(16).toString("base64url");
const realPush = (w) => w.d.x("UPDATE push_subscriptions SET p256dh = ?, auth = ?", P256, AUTH);
const MIG = ["migrations/2026-12-07_billing_alert_deliveries.sql"];
const TG = { TELEGRAM_BOT_TOKEN: "tg-test", TELEGRAM_ALERT_CHAT_ID: "1", VAPID_PRIVATE_KEY: vapid };
const telegrams = (w) => w.calls.other.filter((c) => /api\.telegram\.org/.test(c.url)).length;
const pushes = (w, who) => w.calls.push.filter((u) => u.indexOf("/" + who) !== -1).length;

// ---- both staff reached ----
{
  const w = await newBilling({ migrations: MIG, env: TG }); await w.staff(); realPush(w); w.openSandbox();
  await w.W.billingAlert(w.env, "refund", { subject_id: "s1", ref: "r1", client_id: w.CID });
  const a = w.d.one("SELECT * FROM billing_alerts");
  const del = w.d.q("SELECT user_email FROM billing_alert_deliveries ORDER BY user_email").map((r) => r.user_email).join();
  check("both reached: each person has a delivery row and the alert is marked sent", del === "dev@apex.test,rafa@apex.test" && !!a.pushed_at, del + " " + a.pushed_at);
  check("both reached: no backup message", telegrams(w) === 0 && !a.backup_at);
}
// ---- one person not reached ----
{
  const w = await newBilling({ migrations: MIG, env: TG }); await w.staff(); realPush(w); w.openSandbox();
  w.d.x("DELETE FROM push_subscriptions WHERE user_email = 'rafa@apex.test'");
  await w.W.billingAlert(w.env, "refund", { subject_id: "s1", ref: "r1", client_id: w.CID });
  let a = w.d.one("SELECT * FROM billing_alerts");
  check("one not reached: the alert is NOT marked sent because one device took it", !a.pushed_at, String(a.pushed_at));
  check("one not reached: the person reached is recorded", w.d.q("SELECT user_email FROM billing_alert_deliveries").map((r) => r.user_email).join() === "dev@apex.test");
  const devBefore = pushes(w, "dev");
  await w.W.billingAlertRetry(w.env);
  check("retry: the person already reached is not pushed again", pushes(w, "dev") === devBefore, pushes(w, "dev") + " vs " + devBefore);
  check("retry: no backup in the first minutes", telegrams(w) === 0);
  w.d.x("UPDATE billing_alerts SET created_at = ?", new Date(Date.now() - 16 * 60000).toISOString());
  await w.W.billingAlertRetry(w.env);
  a = w.d.one("SELECT * FROM billing_alerts");
  check("after 15 minutes: one backup message goes out and is recorded", telegrams(w) === 1 && !!a.backup_at, telegrams(w) + " " + a.backup_at);
  await w.W.billingAlertRetry(w.env);
  check("the backup is sent once only", telegrams(w) === 1, String(telegrams(w)));
  w.d.x("INSERT INTO push_subscriptions (id, user_email, endpoint, p256dh, auth) VALUES ('ps-rafa2', 'rafa@apex.test', 'https://push.test/rafa', ?, ?)", P256, AUTH);
  await w.W.billingAlertRetry(w.env);
  a = w.d.one("SELECT * FROM billing_alerts");
  check("the person gets a device later: the retry reaches them and the alert is marked sent", !!a.pushed_at && w.d.q("SELECT 1 FROM billing_alert_deliveries").length === 2);
}
// ---- without the migration the old behaviour stays (no crash) ----
{
  const w = await newBilling({ env: TG }); await w.staff(); realPush(w); w.openSandbox();
  const ok = await w.W.billingAlert(w.env, "refund", { subject_id: "s1", ref: "r1", client_id: w.CID });
  await w.W.billingAlertRetry(w.env);
  check("migration not applied: the alert is still written and pushed", ok === true && !!w.d.one("SELECT pushed_at FROM billing_alerts").pushed_at && telegrams(w) === 0);
}
// ---- did not finish signing up ----
{
  const w = await newBilling({ migrations: MIG, env: Object.assign({ PASSKEY_WHATSAPP_ENABLED: "1" }, TG) }); w.openSandbox(["+14075550123"]); w.stripeFake(); await w.staff();
  const s = await w.req("POST", "/api/signup/start", { business_name: "Sparkle Cleaning", owner_name: "Ana Souza", email: "ana@example.test", country: "1", phone: "(407) 555-0123", language: "pt", plan_key: "cleaning_month", elapsed_ms: 9000 });
  await w.req("POST", "/api/signup/verify", { token: s.json && s.json.token, code: "123456" });
  await w.req("POST", "/api/signup/checkout", { token: s.json && s.json.token, terms_version: "t-1", renewal_consent: true, adult_business: true });
  const sid = Object.keys(w.sessions).pop();
  check("set up: the person reached the payment page", !!sid && w.d.one("SELECT state FROM billing_signups").state === "checkout", JSON.stringify(s.json));
  w.sessions[sid].status = "expired";
  await w.hook(w.completedEvent(sid, "checkout.session.expired"));
  const sg = w.d.one("SELECT id, state FROM billing_signups");
  let al = w.d.q("SELECT * FROM billing_alerts WHERE kind = 'signup_unfinished'");
  check("the payment page expired unpaid: 'did not finish signing up' is raised once, for that sign up", sg.state === "expired" && al.length === 1 && al[0].signup_id === sg.id, sg.state + " " + al.length);
  check("it is a list item, not a push", w.calls.push.length === 0 && telegrams(w) === 0);
  await w.hook(w.completedEvent(sid, "checkout.session.expired"));
  check("the same expiry again raises nothing more", w.d.q("SELECT 1 FROM billing_alerts WHERE kind = 'signup_unfinished'").length === 1);
}
// ---- the daily check lists Stripe's subscriptions ----
{
  const w = await newBilling({ migrations: MIG, env: TG }); await w.staff(); w.openSandbox(); w.stripeFake();
  const NOW = Math.floor(Date.now() / 1000);
  const mk = (id, status, price, meta) => ({ id: id, object: "subscription", livemode: false, customer: "cus_" + id, status: status, metadata: meta || {}, cancel_at: null, cancel_at_period_end: false, cancellation_details: null,
    items: { data: [{ price: { id: price }, current_period_end: NOW + 86400 * 30 }] } });
  const list = [mk("sub_unknown", "active", "price_clean_m"), mk("sub_other_product", "active", "price_not_apex"), mk("sub_dead", "canceled", "price_clean_m"), mk("sub_known", "active", "price_clean_m")];
  w.d.x("INSERT INTO billing_stripe (client_id, stripe_customer_id, stripe_subscription_id) VALUES (?, 'cus_sub_known', 'sub_known')", w.CID);
  const base = w.fake.stripe; let listCalls = 0;
  w.fake.stripe = async (rec) => {
    if (rec.method === "GET" && rec.path === "/v1/subscriptions") { listCalls++; return { json: { object: "list", data: rec.params.get("starting_after") ? [] : list, has_more: false } }; }
    const m = rec.path.match(/^\/v1\/subscriptions\/([^/]+)$/);
    if (m && rec.method === "GET") { const f = list.find((x) => x.id === m[1]); return f ? { json: f } : { status: 404, json: { error: { message: "No such subscription" } } }; }
    return base(rec);
  };
  const out = await w.W.billingStripeListCheck(w.env);
  const al = w.d.q("SELECT subject_id, ref FROM billing_alerts WHERE kind = 'sync_mismatch'");
  check("Stripe is asked for its own list (status all)", listCalls >= 1 && w.calls.stripe.some((c) => c.path === "/v1/subscriptions" && c.params.get("status") === "all"));
  check("a paying subscription Apex has no record of raises one alert", al.length === 1 && al[0].subject_id === "sub_unknown" && al[0].ref === "stripe_only:sub_unknown", JSON.stringify(al) + " " + JSON.stringify(out));
  await w.W.billingStripeListCheck(w.env);
  check("the next day's check does not raise it again", w.d.q("SELECT 1 FROM billing_alerts WHERE kind = 'sync_mismatch'").length === 1);
}
process.exit(process.exitCode || 0);
