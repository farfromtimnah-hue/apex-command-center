// Phase S7: the Apple subscription, server side only. The REAL Worker in memory, a fake Stripe, a fake
// Apple server interface, and a TEST certificate chain (scripts/fixtures/apple-pki.mjs). The test root is
// passed to the handlers as a function argument. Nothing real is called, nothing real is sent.
// Every Apple message shape here is written from Apple's documentation and is UNPROVEN against Apple.
//
//   node scripts/test-billing-apple.mjs
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { newBilling, check } from "./fixtures/billing-world.mjs";
import { buildChain, signJws } from "./fixtures/apple-pki.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};

const DAY = 86400000;
const BUNDLE = "com.test.apex";
const PROD_PRODUCT = "com.test.clean.month";
const chain = buildChain();
const PIN = chain.fingerprint;
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function world(o) {
  o = o || {};
  const w = await newBilling({ migrations: o.noApple ? [] : ["migrations/billing_apple.sql"] });
  await w.staff();
  Object.keys(w.W.PUBLIC_READ_HITS).forEach((k) => { delete w.W.PUBLIC_READ_HITS[k]; });
  w.openSandbox();
  w.plan("cleaning_month", "cleaning", 10, "month", 8, "price_clean_m_live", true);
  w.d.x("UPDATE billing_plans SET apple_product_id = ? WHERE plan_key = 'cleaning_month'", PROD_PRODUCT);
  w.d.x("UPDATE billing_plans SET included_seats = 12 WHERE plan_key = 'cleaning_month' AND livemode = 0");
  if (o.bundle !== false) { w.setting("apple_bundle_id", BUNDLE); }
  if (o.sandboxClients) { w.setting("apple_sandbox_clients", JSON.stringify(o.sandboxClients)); }
  w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", w.CID);
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES ('p-owner', ?, 'client', 'Pat Owner', '+14075550101', 'owner1', 'active')", w.CID);
  w.d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES ('money1', ?, 'x', 0, 'staff_finance', 'money1')", w.CID);
  w.tokens.money1 = "capt_money1_" + "a".repeat(30);
  const { createHash } = await import("node:crypto");
  w.d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, ?, 'money1', ?)", createHash("sha256").update(w.tokens.money1).digest("hex"), w.CID, new Date(Date.now() + 3600000).toISOString());
  w.alerts = () => w.d.q("SELECT kind, ref, subject_id FROM billing_alerts ORDER BY created_at, rowid");
  w.apple = () => w.d.one("SELECT * FROM billing_apple WHERE client_id = ?", w.CID);
  w.acct = () => w.d.one("SELECT * FROM billing_accounts WHERE client_id = ?", w.CID);
  w.state = async () => w.W.clientAccessState(w.env, w.CID);
  let ipn = 100;
  w.ownerCall = (handler, body, who, pinned) => {
    const req = new Request("https://apex-api.test/x", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + w.tokens[who || "owner1"], "CF-Connecting-IP": "203.0.113." + (++ipn % 200 + 1) }, body: JSON.stringify(body === undefined ? {} : body) });
    return w.W[handler](req, w.env, pinned === undefined ? PIN : pinned).then(async (r) => { const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) { j = null; } return { status: r.status, json: j, text: t }; });
  };
  w.token = async () => (await w.ownerCall("handlePostAppleToken", {})).json.app_account_token;
  w.post = (signedPayload, o2) => {
    o2 = o2 || {};
    const body = o2.raw !== undefined ? o2.raw : JSON.stringify({ signedPayload });
    const req = new Request("https://apex-api.test/api/billing/apple-notifications", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": o2.ip || "17.0.0.1" }, body });
    return w.W.handlePostAppleNotifications(req, w.env, o2.pinned === undefined ? PIN : o2.pinned).then(async (r) => { const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) { j = null; } return { status: r.status, json: j, text: t }; });
  };
  // A signed notice. o: type, subtype, env, product, token, expires, signed, uuid, chain, grace, autoRenew, bundle, otx, noTxn
  w.notice = (token, o2) => {
    o2 = o2 || {};
    const c = o2.chain || chain, signed = o2.signed || Date.now();
    const txn = { transactionId: "tx" + Math.floor(Math.random() * 1e9), originalTransactionId: o2.otx || "otx1", bundleId: o2.txnBundle || BUNDLE, productId: o2.product || PROD_PRODUCT,
      appAccountToken: token, purchaseDate: signed - DAY, expiresDate: o2.expires === undefined ? signed + 30 * DAY : o2.expires, environment: o2.env || "Production", signedDate: signed, type: "Auto-Renewable Subscription" };
    if (o2.revoked) { txn.revocationDate = signed - 1000; }
    const renewal = { originalTransactionId: o2.otx || "otx1", autoRenewProductId: o2.product || PROD_PRODUCT, autoRenewStatus: o2.autoRenew === undefined ? 1 : o2.autoRenew, environment: o2.env || "Production", signedDate: signed };
    if (o2.grace) { renewal.gracePeriodExpiresDate = o2.grace; }
    const data = { environment: o2.env || "Production", bundleId: o2.bundle || BUNDLE, bundleVersion: "1" };
    if (!o2.noTxn) { data.signedTransactionInfo = signJws(txn, o2.innerChain || c); data.signedRenewalInfo = signJws(renewal, o2.innerChain || c); }
    return signJws({ notificationType: o2.type || "SUBSCRIBED", subtype: o2.subtype, notificationUUID: o2.uuid || randomUUID(), version: "2.0", signedDate: signed, data }, c);
  };
  w.send = (token, o2, o3) => w.post(w.notice(token, o2), o3);
  return w;
}

// ---- the doors ----
{
  const w = await world({ bundle: false });
  const t = await w.ownerCall("handlePostAppleToken", {});
  check("setting apple_bundle_id missing: the token route says not ready (409)", t.status === 409 && t.json.code === "not_ready", t.text);
  const n = await w.post("a.b.c");
  check("setting apple_bundle_id missing: the notification route says not ready (409) and nothing changes", n.status === 409, n.text);
  const x = await w.ownerCall("handlePostAppleTransaction", { signed_transaction: "a.b.c" });
  check("setting apple_bundle_id missing: the transaction route says not ready (409)", x.status === 409, x.text);
  check("setting missing: no row and no alert were written", w.d.q("SELECT * FROM billing_apple").length === 0 && w.alerts().length === 0);
}
{
  const w = await world({ noApple: true });
  const t = await w.ownerCall("handlePostAppleToken", {});
  check("migration not applied: the token route says not ready (409), never 5xx", t.status === 409, t.status + " " + t.text);
  const n = await w.send(randomUUID());
  check("migration not applied: a notice is 409 and nothing is changed", n.status === 409, String(n.status));
  check("migration not applied: no billing row was written", w.acct() === null);
}
for (const [m, p, b] of [["POST", "/api/billing/apple/token", {}], ["POST", "/api/billing/apple/transaction", { signed_transaction: "x" }]]) {
  const w = await world();
  const none = await w.req(m, p, b);
  check(p + ": not signed in is 401", none.status === 401, String(none.status));
  for (const who of ["money1", "dev", "rafa", "alice", "support"]) {
    const r = await w.req(m, p, b, { who });
    check(p + ": " + who + " is 403", r.status === 403, String(r.status));
  }
  const get = await w.req("GET", p, undefined, { who: "owner1" });
  check(p + ": a GET is not a route (never 200)", get.status !== 200 && get.status < 500, String(get.status));
  const owner = await w.req(m, p, b, { who: "owner1" });
  check(p + ": the owner is let in (not 401 or 403) through the real route", owner.status !== 401 && owner.status !== 403, String(owner.status) + " " + owner.text.slice(0, 80));
}
{
  const w = await world();
  const get = await w.req("GET", "/api/billing/apple-notifications");
  check("notifications: a GET is not a route", get.status === 404 || get.status === 405, String(get.status));
  const open = await w.req("POST", "/api/billing/apple-notifications", { signedPayload: "a.b.c" });
  check("notifications: the public route needs no sign in and refuses a bad message with 400", open.status === 400, String(open.status) + " " + open.text.slice(0, 80));
}

// ---- the token ----
{
  const w = await world();
  const t1 = await w.ownerCall("handlePostAppleToken", {});
  const t2 = await w.ownerCall("handlePostAppleToken", {});
  check("token: a new UUID is made for the owner's business and the same one comes back", t1.status === 200 && UUID_RX.test(t1.json.app_account_token) && t2.json.app_account_token === t1.json.app_account_token, t1.text);
  check("token: it is stored once", w.d.q("SELECT * FROM billing_apple").length === 1 && w.apple().app_account_token === t1.json.app_account_token);
  const bad = await w.ownerCall("handlePostAppleToken", { x: 1 });
  check("token: a body with fields is 400", bad.status === 400, String(bad.status));
  w.d.x("UPDATE clients SET plan = 'consulting' WHERE id = ?", w.CID);
  const cons = await w.ownerCall("handlePostAppleToken", {});
  check("token: a consulting business is refused (409)", cons.status === 409, cons.text);
}

// ---- notices that must be refused ----
{
  const w = await world(); const tok = await w.token();
  const forged = buildChain();
  let r = await w.send(tok, { chain: forged });
  check("forged: a notice signed by a chain that is not the pinned root is 400 and changes nothing", r.status === 400 && w.acct() === null && w.apple().status === null, r.text);
  const old = buildChain({ leafDates: { notBefore: new Date(Date.now() - 400 * DAY), notAfter: new Date(Date.now() - 10 * DAY) } });
  r = await w.post(signJws({ notificationType: "SUBSCRIBED", notificationUUID: randomUUID(), signedDate: Date.now(), data: { bundleId: BUNDLE } }, old), { pinned: old.fingerprint });
  check("expired: a notice whose certificate has expired is 400", r.status === 400, r.text);
  r = await w.send(tok, { bundle: "com.other.app" });
  check("wrong app: a notice for another bundle id is 400 and changes nothing", r.status === 400 && w.acct() === null, r.text);
  r = await w.send(tok, { txnBundle: "com.other.app" });
  check("wrong app: a transaction inside for another bundle id is 400 and changes nothing", r.status === 400 && w.acct() === null, r.text);
  r = await w.send(tok, { innerChain: forged });
  check("forged inner: a good outer notice whose inner transaction is signed by another chain is 400", r.status === 400 && w.acct() === null, r.text);
  r = await w.send(randomUUID());
  check("wrong token: a notice for a token no business holds is 200 and changes nothing", r.status === 200 && w.acct() === null && w.apple().status === null && r.json.result.indexOf("ignored") === 0, r.text);
  r = await w.post("", { raw: "{not json" });
  check("bad input: a body that is not JSON is 400", r.status === 400);
  r = await w.post("", { raw: JSON.stringify({ other: 1 }) });
  check("bad input: no signedPayload is 400", r.status === 400);
  r = await w.post("", { raw: JSON.stringify({ signedPayload: 5 }) });
  check("bad input: a signedPayload that is not text is 400", r.status === 400);
  r = await w.post("", { raw: JSON.stringify({ signedPayload: "a".repeat(120000) }) });
  check("bad input: a huge body is 400", r.status === 400);
  const kept = w.d.q("SELECT * FROM billing_events WHERE source = 'apple'");
  check("refused notices wrote no alert and no event row; only the valid notice for an unknown token was kept (processed)", w.alerts().length === 0 && kept.length === 1 && kept[0].processed_at, JSON.stringify([w.alerts(), kept.length]));
}

// ---- the limit: only after a signature check fails ----
{
  const w = await world(); const tok = await w.token();
  let last = null;
  for (let i = 0; i < 40; i++) { last = await w.send(tok, { type: "TEST", noTxn: true, uuid: randomUUID() }, { ip: "17.0.0.9" }); }
  check("limit: 40 valid notices from one address are never refused", last.status === 200, last.text);
  const codes = [];
  for (let i = 0; i < 20; i++) { codes.push((await w.post("e30.e30.AAAA", { ip: "198.51.100.77" })).status); }
  check("limit: bad signatures from one address are 400 and then 429", codes[0] === 400 && codes.indexOf(429) > 10 && codes.indexOf(429) !== -1, codes.join(","));
  const fresh = await w.send(tok, { type: "TEST", noTxn: true, uuid: randomUUID() }, { ip: "198.51.100.77" });
  check("limit: that address can still have a valid notice accepted (only failures count)", fresh.status === 200, fresh.text);
}

// ---- subscribe, renew, fail, recover ----
{
  const w = await world(); const tok = await w.token();
  const t0 = Date.now();
  let r = await w.send(tok, { type: "SUBSCRIBED", subtype: "INITIAL_BUY", signed: t0 });
  check("subscribed: 200 and billing_apple is active", r.status === 200 && w.apple().status === "active" && w.apple().original_transaction_id === "otx1" && w.apple().environment === "Production" && w.apple().product_id === PROD_PRODUCT, r.text + JSON.stringify(w.apple()));
  const a = w.acct();
  check("subscribed: billing_accounts has source apple, live, active, the plan and the period end", a && a.source === "apple" && a.livemode === 1 && a.status === "active" && a.plan_key === "cleaning_month" && a.current_period_end === w.apple().expires_at && a.past_due_since === null, JSON.stringify(a));
  check("subscribed: auto renew is on and the grace is empty", w.apple().auto_renew === 1 && w.apple().grace_until === null);
  const seat = w.d.one("SELECT * FROM login_seat_policy WHERE client_id = ?", w.CID);
  check("subscribed: the team size comes from the plan found by the Apple product id (8, the live plan)", seat && seat.included_seats === 8 && seat.set_by === "billing", JSON.stringify(seat));
  check("subscribed: the access stays on", (await w.state()).off !== true);

  r = await w.send(tok, { type: "DID_RENEW", signed: t0 + 1000, expires: t0 + 60 * DAY });
  check("renewed: still active and the period end moved", w.apple().status === "active" && w.acct().current_period_end === new Date(t0 + 60 * DAY).toISOString(), JSON.stringify(w.acct()));

  const grace = t0 + 70 * DAY;
  r = await w.send(tok, { type: "DID_FAIL_TO_RENEW", subtype: "GRACE_PERIOD", signed: t0 + 2000, grace });
  check("failed with grace: past_due, locked at grace_until, still on", w.apple().status === "past_due" && w.apple().grace_until === new Date(grace).toISOString() && w.acct().status === "past_due" && w.acct().past_due_since && (await w.state()).off !== true, JSON.stringify([w.apple(), w.acct()]));
  check("failed with grace: a payment_failed alert", w.alerts().some((x) => x.kind === "payment_failed"));
  // grace_days must NOT decide this one
  w.setting("grace_days", "0");
  await w.W.billingApplyAccess(w.env, w.CID);
  check("failed with grace: grace_days does not lock an Apple business (grace_until does)", (await w.state()).off !== true);
  w.d.x("UPDATE billing_apple SET grace_until = ? WHERE client_id = ?", new Date(Date.now() - 1000).toISOString(), w.CID);
  await w.W.billingApplyAccess(w.env, w.CID);
  check("failed with grace: once grace_until has passed the business is locked", (await w.state()).off === true);
  w.d.x("DELETE FROM billing_settings WHERE key = 'grace_days'");

  r = await w.send(tok, { type: "DID_RENEW", subtype: "BILLING_RECOVERY", signed: t0 + 3000 });
  check("recovered: active again, the lock is lifted, a recovered alert", w.apple().status === "active" && w.apple().grace_until === null && w.acct().past_due_since === null && (await w.state()).off !== true && w.alerts().some((x) => x.kind === "recovered"), JSON.stringify([w.apple(), w.acct()]));

  r = await w.send(tok, { type: "DID_FAIL_TO_RENEW", signed: t0 + 4000 });
  check("failed without grace: unpaid and locked", w.apple().status === "unpaid" && w.acct().status === "unpaid" && (await w.state()).off === true, JSON.stringify(w.acct()));
  await w.send(tok, { type: "DID_RENEW", subtype: "BILLING_RECOVERY", signed: t0 + 5000 });
  await w.send(tok, { type: "DID_FAIL_TO_RENEW", subtype: "GRACE_PERIOD", signed: t0 + 6000, grace: t0 + 90 * DAY });
  await w.send(tok, { type: "GRACE_PERIOD_EXPIRED", signed: t0 + 7000 });
  check("grace expired: unpaid and locked", w.apple().status === "unpaid" && (await w.state()).off === true);
  await w.send(tok, { type: "DID_RENEW", subtype: "BILLING_RECOVERY", signed: t0 + 8000 });
  check("recovered again after unpaid: active and on", w.apple().status === "active" && (await w.state()).off !== true);
}

// ---- refund, revoke, expired, auto renew ----
{
  const w = await world(); const tok = await w.token(); const t0 = Date.now();
  await w.send(tok, { signed: t0 });
  await w.send(tok, { type: "REFUND", signed: t0 + 1000 });
  check("refund: unpaid and locked, a refund alert", w.apple().status === "unpaid" && (await w.state()).off === true && w.alerts().some((x) => x.kind === "refund"));
  await w.send(tok, { type: "REFUND_REVERSED", signed: t0 + 2000 });
  check("refund reversed: active and on", w.apple().status === "active" && (await w.state()).off !== true);
  await w.send(tok, { type: "REFUND_DECLINED", signed: t0 + 2500 });
  check("refund declined: nothing changes", w.apple().status === "active");
  await w.send(tok, { type: "REVOKE", signed: t0 + 3000 });
  check("revoke: unpaid and locked", w.apple().status === "unpaid" && (await w.state()).off === true);
}
{
  const w = await world(); const tok = await w.token(); const t0 = Date.now();
  await w.send(tok, { signed: t0 });
  await w.send(tok, { type: "DID_CHANGE_RENEWAL_STATUS", subtype: "AUTO_RENEW_DISABLED", signed: t0 + 1000, autoRenew: 0 });
  check("auto renew off: cancel_scheduled alert, auto_renew 0, cancel_at is the end of the paid period, still active", w.apple().auto_renew === 0 && w.apple().status === "active" && w.alerts().some((x) => x.kind === "cancel_scheduled") && w.acct().cancel_at === w.apple().expires_at && w.acct().status === "active", JSON.stringify([w.apple(), w.acct()]));
  await w.send(tok, { type: "DID_CHANGE_RENEWAL_STATUS", subtype: "AUTO_RENEW_ENABLED", signed: t0 + 2000, autoRenew: 1 });
  check("auto renew on again: cancel_reversed alert and cancel_at cleared", w.apple().auto_renew === 1 && w.alerts().some((x) => x.kind === "cancel_reversed") && w.acct().cancel_at === null);
  await w.send(tok, { type: "DID_CHANGE_RENEWAL_STATUS", subtype: "AUTO_RENEW_DISABLED", signed: t0 + 3000, autoRenew: 0 });
  await w.send(tok, { type: "EXPIRED", subtype: "VOLUNTARY", signed: t0 + 4000, autoRenew: 0, expires: t0 + 3500 });
  const st = await w.state();
  check("expired after the owner turned auto renew off: canceled and ENDED, with the ended dates", w.apple().status === "canceled" && st.off === true && st.source === "ended" && w.acct().ended_at && w.acct().records_erase_after && w.acct().pictures_erase_after, JSON.stringify([st, w.acct()]));
  check("expired: a canceled alert", w.alerts().some((x) => x.kind === "canceled"));
}
{
  const w = await world(); const tok = await w.token(); const t0 = Date.now();
  await w.send(tok, { signed: t0 });
  await w.send(tok, { type: "EXPIRED", subtype: "BILLING_RETRY", signed: t0 + 1000, autoRenew: 1, expires: t0 + 500 });
  const st = await w.state();
  check("expired by a payment failure (auto renew still on): canceled and locked as a payment lock, NOT ended", w.apple().status === "canceled" && st.off === true && st.source === "billing" && !w.acct().ended_at, JSON.stringify([st, w.acct()]));
}
{
  const w = await world(); const tok = await w.token(); const t0 = Date.now();
  await w.send(tok, { signed: t0 });
  const before = JSON.stringify([w.apple(), w.acct()]);
  const r = await w.send(tok, { type: "CONSUMPTION_REQUEST", signed: t0 + 1000 });
  check("consumption request: only logged and alerted, nothing else changes", r.status === 200 && JSON.stringify([w.apple(), w.acct()]) === before && w.alerts().some((x) => x.kind === "apple_consumption"), r.text);
  const u = await w.send(tok, { type: "PRICE_INCREASE", signed: t0 + 2000 });
  check("a type we do not act on: 200 and nothing changes", u.status === 200 && JSON.stringify([w.apple(), w.acct()]) === before, u.text);
}

// ---- repeats and old notices ----
{
  const w = await world(); const tok = await w.token(); const t0 = Date.now();
  await w.send(tok, { signed: t0 });
  const uuid = randomUUID();
  const n1 = w.notice(tok, { type: "DID_CHANGE_RENEWAL_STATUS", subtype: "AUTO_RENEW_DISABLED", signed: t0 + 1000, autoRenew: 0, uuid });
  await w.post(n1); const again = await w.post(n1);
  check("repeat: the same notice id twice is applied once (one alert, answer says already processed)", w.alerts().filter((x) => x.kind === "cancel_scheduled").length === 1 && again.status === 200 && /already/.test(again.json.result), again.text);
  const ev = w.d.q("SELECT * FROM billing_events WHERE source = 'apple'");
  check("repeat: the notice id is kept in billing_events with source apple, processed", ev.some((e) => e.event_id === uuid && e.processed_at && e.livemode === 1), JSON.stringify(ev.map((e) => e.event_id)));
  const mark = w.apple().last_signed_date;
  const stale = await w.send(tok, { type: "EXPIRED", subtype: "VOLUNTARY", signed: t0 - 5000 });
  check("old: a notice older than last_signed_date is ignored (still active)", stale.status === 200 && w.apple().status === "active" && w.apple().last_signed_date === mark, stale.text);
  const newer = await w.send(tok, { type: "DID_RENEW", signed: t0 + 5000 });
  check("old: a newer one moves last_signed_date forward", newer.status === 200 && w.apple().last_signed_date === new Date(t0 + 5000).toISOString(), w.apple().last_signed_date);
}

// ---- the product and the plan ----
{
  const w = await world(); const tok = await w.token();
  const r = await w.send(tok, { product: "com.unknown.product" });
  check("product: a product id no plan lists changes nothing and raises sync_mismatch", r.status === 200 && w.acct() === null && w.alerts().some((x) => x.kind === "sync_mismatch"), r.text);
}

// ---- Sandbox ----
{
  const w = await world(); const tok = await w.token();
  await w.send(tok, {});
  const before = JSON.stringify(w.acct());
  await w.send(tok, { env: "Sandbox" });
  check("sandbox: never changes a Production Apple account", w.apple().environment === "Production" && JSON.stringify(w.acct()) === before, JSON.stringify(w.acct()));
}
{
  const w = await world(); const tok = await w.token();
  const r = await w.send(tok, { env: "Sandbox" });
  check("sandbox: an ordinary business is granted a test account (livemode 0) and staff are told", w.acct() && w.acct().livemode === 0 && w.acct().status === "active" && w.alerts().some((x) => x.kind === "apple_sandbox"), r.text);
  check("sandbox: nothing reached Stripe", w.calls.stripe.length === 0);
}
{
  const w = await world({ sandboxClients: ["someone-else"] }); const tok = await w.token();
  const r = await w.send(tok, { env: "Sandbox" });
  check("sandbox: a business not on the list is granted a test account and staff are told", w.acct() && w.acct().livemode === 0 && w.acct().status === "active" && w.alerts().some((x) => x.kind === "apple_sandbox"), r.text);
}
{
  const w = await world(); const tok = await w.token(); w.setting("apple_sandbox_clients", JSON.stringify([w.CID]));
  const r = await w.send(tok, { env: "Sandbox" });
  check("sandbox: a listed test business is granted access, as a sandbox row (livemode 0)", r.status === 200 && w.acct() && w.acct().source === "apple" && w.acct().livemode === 0 && w.acct().status === "active" && w.apple().environment === "Sandbox", JSON.stringify(w.acct()));
  check("sandbox: the plan is the sandbox one (12 seats)", w.d.one("SELECT included_seats AS n FROM login_seat_policy WHERE client_id = ?", w.CID).n === 12);
}
{
  const w = await world(); const tok = await w.token(); w.setting("apple_sandbox_clients", JSON.stringify([w.CID]));
  w.d.x("INSERT INTO billing_stripe (client_id, stripe_customer_id, stripe_subscription_id, price_id, status) VALUES (?, 'cus_l', 'sub_l', 'price_clean_m_live', 'past_due')", w.CID);
  w.d.x("INSERT INTO billing_accounts (client_id, plan_key, source, livemode, status, past_due_since, created_at) VALUES (?, 'cleaning_month', 'stripe', 1, 'past_due', datetime('now'), datetime('now'))", w.CID);
  const before = JSON.stringify(w.acct());
  const r = await w.send(tok, { env: "Sandbox" });
  check("sandbox: never changes a live (livemode 1) row, even for a listed business", JSON.stringify(w.acct()) === before && w.alerts().some((x) => x.kind === "apple_sandbox") && w.calls.stripe.length === 0, JSON.stringify(w.acct()));
}

// ---- one live source ----
function stripeWorld(w, status, o) {
  o = o || {};
  w.d.x("INSERT INTO billing_stripe (client_id, stripe_customer_id, stripe_subscription_id, price_id, status) VALUES (?, 'cus_l', 'sub_l', 'price_clean_m_live', ?)", w.CID, status);
  w.d.x("INSERT INTO billing_accounts (client_id, plan_key, source, livemode, status, past_due_since, created_at) VALUES (?, 'cleaning_month', 'stripe', 1, ?, ?, datetime('now'))", w.CID, status, status === "past_due" || status === "unpaid" ? new Date().toISOString() : null);
  w.fake.stripe = async (rec) => {
    if (rec.method === "DELETE" && rec.path === "/v1/subscriptions/sub_l") { if (o.failCancel) { return { status: 500, json: { error: { message: "down" } } }; } return { json: { id: "sub_l", status: "canceled" } }; }
    if (rec.method === "GET" && rec.path === "/v1/invoices") { return { json: { data: o.noInvoice ? [] : [{ id: "in_open1", status: "open" }, { id: "in_open2", status: "open" }] } }; }
    if (rec.method === "POST" && /^\/v1\/invoices\/in_open\d\/void$/.test(rec.path)) { return { json: { status: "void" } }; }
    return { json: {} };
  };
  w.stripeCalls = () => w.calls.stripe.map((c) => c.method + " " + c.path);
}
for (const status of ["past_due", "unpaid", "canceled"]) {
  const w = await world(); const tok = await w.token(); stripeWorld(w, status);
  const r = await w.send(tok, {});
  const calls = w.stripeCalls();
  const wantCancel = status !== "canceled";
  check("one source (" + status + "): a Production purchase takes over, the Stripe subscription is " + (wantCancel ? "canceled" : "left (already ended)") + " and its open invoices are voided",
    r.status === 200 && w.acct().source === "apple" && w.acct().status === "active" && w.acct().livemode === 1 &&
    calls.indexOf("DELETE /v1/subscriptions/sub_l") !== -1 === wantCancel && calls.indexOf("POST /v1/invoices/in_open1/void") !== -1 && calls.indexOf("POST /v1/invoices/in_open2/void") !== -1, calls.join(" | ") + JSON.stringify(w.acct()));
}
for (const status of ["active", "trialing"]) {
  const w = await world(); const tok = await w.token(); stripeWorld(w, status);
  const r = await w.send(tok, {});
  check("both active (" + status + "): nothing is canceled or voided, the source stays stripe, staff are alerted", r.status === 200 && w.stripeCalls().length === 0 && w.acct().source === "stripe" && w.alerts().some((x) => x.kind === "double_billing") && w.apple().status === "active", w.stripeCalls().join("|") + JSON.stringify(w.acct()));
}
{
  const w = await world(); const tok = await w.token(); stripeWorld(w, "past_due", { failCancel: true });
  const r = await w.send(tok, {});
  check("one source: when Stripe cannot be stopped the business does not switch, and staff are alerted", w.acct().source === "stripe" && w.alerts().some((x) => x.kind === "sync_mismatch"), JSON.stringify(w.acct()) + JSON.stringify(w.alerts()));
}
{
  const w = await world(); const tok = await w.token(); stripeWorld(w, "past_due");
  w.setting("apple_sandbox_clients", JSON.stringify([w.CID]));
  await w.send(tok, { env: "Sandbox" });
  check("one source: a Sandbox purchase never cancels or voids anything in Stripe", w.stripeCalls().length === 0);
}
{
  const w = await world(); const tok = await w.token(); stripeWorld(w, "past_due");
  await w.send(tok, { type: "DID_FAIL_TO_RENEW", signed: Date.now() });
  check("one source: an Apple FAILURE does not touch Stripe or the account", w.stripeCalls().length === 0 && w.acct().source === "stripe");
}
{
  const w = await world(); const tok = await w.token();
  await w.send(tok, { signed: Date.now() });
  w.d.x("INSERT INTO billing_stripe (client_id, stripe_customer_id, stripe_subscription_id, price_id, status) VALUES (?, 'cus_l', 'sub_l', 'price_clean_m_live', 'canceled')", w.CID);
  const req = (o) => w.W.billingCheckoutCreate(w.env, { id: "sg", client_id: w.CID, kind: "restart", livemode: 1 }, 1, { signup_page_url: "https://x.test/" }, { plan_key: "cleaning_month", price: "price_clean_m_live" }, null, "en", null);
  const out = await req();
  check("web checkout: refuses a business with an active Apple subscription (409 apple_active)", out && out.code === "apple_active" && out.status === 409, JSON.stringify(out));
}
{
  const w = await world();
  let out = null;
  try { out = await w.W.billingCheckoutCreate(w.env, { id: "sg", client_id: w.CID, kind: "restart", livemode: 1 }, 1, { signup_page_url: "https://x.test/" }, { plan_key: "cleaning_month", price: "price_clean_m_live" }, null, "en", null); } catch (e) { out = { threw: String(e && e.message) }; }
  check("web checkout: a business with no Apple row is not refused for Apple", !out || out.code !== "apple_active", JSON.stringify(out));
}

// ---- the owner reports a purchase ----
function txnJws(token, o, c) {
  o = o || {}; const signed = o.signed || Date.now();
  const t = { transactionId: "tx9", originalTransactionId: o.otx || "otxo", bundleId: o.bundle || BUNDLE, productId: o.product || PROD_PRODUCT, appAccountToken: token, expiresDate: o.expires === undefined ? signed + 30 * DAY : o.expires, environment: o.env || "Production", signedDate: signed };
  if (o.revoked) { t.revocationDate = signed - 1000; }
  return signJws(t, c || chain);
}
{
  const w = await world(); const tok = await w.token();
  let r = await w.ownerCall("handlePostAppleTransaction", { signed_transaction: txnJws(tok) });
  check("transaction: the owner reports a purchase, it is verified and the business becomes active (apple)", r.status === 200 && w.acct() && w.acct().source === "apple" && w.acct().status === "active" && w.apple().status === "active", r.text + JSON.stringify(w.acct()));
  r = await w.ownerCall("handlePostAppleTransaction", { signed_transaction: txnJws(randomUUID()) });
  check("transaction: a purchase made with another business's token is 400", r.status === 400, r.text);
  r = await w.ownerCall("handlePostAppleTransaction", { signed_transaction: txnJws(tok, {}, buildChain()) });
  check("transaction: a forged one is 400", r.status === 400, r.text);
  r = await w.ownerCall("handlePostAppleTransaction", { signed_transaction: txnJws(tok, { bundle: "com.other" }) });
  check("transaction: another app's purchase is 400", r.status === 400, r.text);
  r = await w.ownerCall("handlePostAppleTransaction", { signed_transaction: txnJws(tok, { product: "com.unknown" }) });
  check("transaction: a product no plan lists is 409 and changes nothing", r.status === 409 && w.apple().status === "active", r.text);
  r = await w.ownerCall("handlePostAppleTransaction", { signed_transaction: 5 });
  check("transaction: input that is not text is 400", r.status === 400);
  r = await w.ownerCall("handlePostAppleTransaction", { signed_transaction: txnJws(tok, { revoked: true, signed: Date.now() + 5000 }) });
  check("transaction: a revoked purchase locks (unpaid)", r.status === 200 && w.apple().status === "unpaid" && (await w.state()).off === true, r.text);
  r = await w.ownerCall("handlePostAppleTransaction", { signed_transaction: txnJws(tok, { signed: Date.now() - 9 * DAY }) });
  check("transaction: an older message than the newest one used is ignored", w.apple().status === "unpaid", r.text);
}
{
  const w = await world();
  const r = await w.ownerCall("handlePostAppleTransaction", { signed_transaction: txnJws(randomUUID()) });
  check("transaction: with no token made yet it is 409", r.status === 409, r.text);
}
{
  const w = await world(); const tok = await w.token();
  const r = await w.ownerCall("handlePostAppleTransaction", { signed_transaction: txnJws(tok, { env: "Sandbox" }) });
  check("transaction: a Sandbox purchase of an ordinary business is a test account and staff are told", w.acct() && w.acct().livemode === 0 && w.acct().status === "active" && w.alerts().some((x) => x.kind === "apple_sandbox"), r.text);
}

// ---- the other parts keep working ----
{
  const w = await world(); const tok = await w.token();
  w.d.x("INSERT INTO billing_events (event_id, source, type, object_id, livemode, received_at, attempts) VALUES ('apple-pending', 'apple', 'SUBSCRIBED', 'otx1', 1, ?, 0)", new Date(Date.now() - 3600000).toISOString());
  await w.W.billingEventRetry(w.env);
  check("event retry: an unprocessed Apple notice id is never sent to Stripe to be read again", w.calls.stripe.length === 0 && w.d.one("SELECT attempts, processed_at FROM billing_events WHERE event_id = 'apple-pending'").attempts === 0);
}
{
  const w = await world(); const tok = await w.token();
  await w.send(tok, { signed: Date.now() });
  const seats = await w.W.billingSeatApply(w.env, w.CID);
  check("seats: an Apple business with an active subscription already has its team size from the grant, and asking again changes nothing wrong", seats.why === "ok" && seats.written === true && w.d.one("SELECT included_seats AS n FROM login_seat_policy WHERE client_id = ?", w.CID).n === 8, JSON.stringify(seats));
  w.d.x("UPDATE billing_apple SET status = 'past_due' WHERE client_id = ?", w.CID);
  const s2 = await w.W.billingSeatApply(w.env, w.CID);
  check("seats: not written for an Apple subscription that is not active", s2.written === false && s2.why === "no_active_subscription", JSON.stringify(s2));
}
{
  const w = await world();
  const stripeOnly = await w.W.billingSeatApply(w.env, w.CID);
  check("seats: a business with no subscription at all still gets nothing", stripeOnly.written === false);
}
{
  // the tick: an Apple business whose grace_until passed is found without grace_days
  const w = await world(); const tok = await w.token();
  await w.send(tok, { type: "DID_FAIL_TO_RENEW", subtype: "GRACE_PERIOD", signed: Date.now(), grace: Date.now() + 5 * DAY });
  check("tick: before grace_until nothing is locked", (await w.state()).off !== true);
  w.d.x("UPDATE billing_apple SET grace_until = ? WHERE client_id = ?", new Date(Date.now() - 60000).toISOString(), w.CID);
  await w.W.billingAccessTick(w.env);
  check("tick: after grace_until the tick locks the Apple business (grace_days is not set)", (await w.state()).off === true);
}
{
  const w = await world({ noApple: true });
  w.d.x("INSERT INTO billing_accounts (client_id, plan_key, source, livemode, status, past_due_since, created_at) VALUES (?, 'cleaning_month', 'stripe', 0, 'past_due', ?, datetime('now'))", w.CID, new Date(Date.now() - 20 * DAY).toISOString());
  w.setting("grace_days", "3");
  await w.W.billingAccessTick(w.env);
  check("tick: with the Apple migration missing a Stripe past due business is still locked by grace_days", (await w.state()).off === true);
}

// ---- the daily comparison ----
{
  const w = await world(); const tok = await w.token();
  await w.send(tok, { signed: Date.now() });
  w.fake.apple = async () => ({ status: 500, json: {} });
  await w.W.appleDailyCompare(w.env, new Date(), PIN);
  check("daily: without the three APPLE_IAP_ values nothing is called", w.calls.apple.length === 0);
  const kp = generateKeyPairSync("ec", { namedCurve: "P-256" });
  Object.assign(w.env, { APPLE_IAP_KEY: kp.privateKey.export({ type: "pkcs8", format: "pem" }), APPLE_IAP_KEY_ID: "KEY123", APPLE_IAP_ISSUER_ID: "issuer-uuid" });
  w.fake.apple = async (rec) => ({ json: { data: [{ subscriptionGroupIdentifier: "g1", lastTransactions: [{ originalTransactionId: "otx1", status: w.appleStatus || 1 }] }] } });
  w.appleStatus = 1;
  await w.W.appleDailyCompare(w.env, new Date("2026-12-06T09:30:00Z"), PIN);
  check("daily: with the values it asks Apple's server interface for the Production row, with a signed token", w.calls.apple.length === 1 && /api\.storekit\.itunes\.apple\.com$/.test(w.calls.apple[0].host) && /\/inApps\/v1\/subscriptions\/otx1$/.test(w.calls.apple[0].path) && /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(w.calls.apple[0].headers.Authorization || w.calls.apple[0].headers.authorization || ""), JSON.stringify(w.calls.apple));
  const jwt = (w.calls.apple[0].headers.Authorization || "").replace("Bearer ", "").split(".");
  const hdr = JSON.parse(Buffer.from(jwt[0], "base64url").toString()), pl = JSON.parse(Buffer.from(jwt[1], "base64url").toString());
  check("daily: the token header and claims are the ones Apple documents (ES256, kid, iss, aud, bid, a short expiry)", hdr.alg === "ES256" && hdr.kid === "KEY123" && pl.iss === "issuer-uuid" && pl.aud === "appstoreconnect-v1" && pl.bid === BUNDLE && pl.exp - pl.iat <= 3600, JSON.stringify([hdr, pl]));
  check("daily: the same answer as ours raises nothing", !w.alerts().some((x) => x.kind === "sync_mismatch"));
  w.appleStatus = 5; w.d.x("DELETE FROM login_maintenance WHERE key = 'apple_daily'");
  await w.W.appleDailyCompare(w.env, new Date("2026-12-07T09:30:00Z"), PIN);
  check("daily: Apple says revoked while we say active: a sync_mismatch alert, and nothing is changed", w.alerts().some((x) => x.kind === "sync_mismatch") && w.apple().status === "active");
  const n = w.calls.apple.length;
  await w.W.appleDailyCompare(w.env, new Date("2026-12-07T09:35:00Z"), PIN);
  check("daily: it runs once a day", w.calls.apple.length === n);
}
console.log(process.exitCode ? "\nsome checks failed" : "\nall checks passed");
