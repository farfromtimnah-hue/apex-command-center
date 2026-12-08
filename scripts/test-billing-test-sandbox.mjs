// Billing mode PER BUSINESS: a listed sandbox business (default only the Apex test client) stays on the Stripe
// sandbox when billing_mode is live; nobody else ever does. Real router and webhooks, fake Stripe.
//   node scripts/test-billing-test-sandbox.mjs
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const TC = "test-client-temp-001", REAL = "c-real";
const CONSENT = { renewal_consent: true, adult_business: true };

async function world(env) {
  const w = await newBilling({ env: Object.assign({ BILLING_TOKEN_KEY: "k".repeat(40) }, env || {}), migrations: ["migrations/billing_apple.sql", "migrations/billing_app.sql"] });
  await w.staff();
  w.openLive();
  w.plan("cleaning_month", "cleaning", 10, "month", 10, "price_test_clean", false);
  w.stripeFake();
  for (const [id, n] of [[TC, 1], [REAL, 2]]) {
    w.d.x("INSERT OR IGNORE INTO clients (id, name, status, plan, language) VALUES (?, ?, 'active', 'business_system', 'en')", id, id);
    w.d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", id);
    w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) VALUES (?, ?, 'client', 'Owner', ?, ?, 'active')", "p-" + n, id, "+1407555010" + n, "own" + n);
  }
  w.link = (id) => w.req("POST", "/api/billing/admin/payment-link", { client_id: id, plan_key: "cleaning_month" }, { who: "dev" });
  w.created = () => w.calls.stripe.filter((c) => c.method === "POST" && c.path === "/v1/checkout/sessions");
  w.auth = (c) => String(c.headers.Authorization);
  return w;
}

{
  const w = await world();
  check("default list is only the test client", w.W.billingModeFor(w.env, { billing_mode: "live" }, TC) === "sandbox" && w.W.billingModeFor(w.env, { billing_mode: "live" }, REAL) === "live" && w.W.billingModeFor(w.env, { billing_mode: "live" }, null) === "live");
  check("billing off stays off for the test client", w.W.billingModeFor(w.env, {}, TC) === null);
  const t = await w.link(TC);
  const c = w.created()[0];
  check("test client, live mode: sandbox key and sandbox price", t.status === 200 && !!c && w.auth(c) === "Bearer sk_test_billing" && c.params.get("line_items[0][price]") === "price_test_clean", t.text);
  check("its sign up row is a test row", w.d.one("SELECT livemode FROM billing_signups WHERE client_id = ?", TC)?.livemode === 0);
  const r = await w.link(REAL);
  const c2 = w.created()[1];
  check("another business: live key and live price", r.status === 200 && !!c2 && w.auth(c2) === "Bearer sk_live_billing" && c2.params.get("line_items[0][price]") === "price_clean_m", r.text);

  // the sandbox webhook fulfils the test client's payment
  const sid = String(t.json && t.json.url).split("/c/")[1];
  if (w.sessions[sid]) {
    w.pay(sid);
    const h = await w.hook(w.completedEvent(sid));
    const a = w.d.one("SELECT livemode, status FROM billing_accounts WHERE client_id = ?", TC);
    check("sandbox webhook: the test client's account is active, test mode", h.status === 200 && a?.livemode === 0 && a?.status === "active", h.text + JSON.stringify(a));
  } else { check("sandbox webhook: the test client's account is active, test mode", false, "no sandbox session"); }
  // and the live one still works for the other business
  const sid2 = String(r.json && r.json.url).split("/c/")[1];
  w.sessions[sid2].livemode = true; const sub = w.pay(sid2); w.subs[sub].livemode = true;
  const h2 = await w.hook(Object.assign(w.completedEvent(sid2), { livemode: true }));
  check("live webhook: the other business is active, live", h2.status === 200 && w.d.one("SELECT livemode FROM billing_accounts WHERE client_id = ?", REAL)?.livemode === 1, h2.text);

  // a sandbox event naming a real business changes nothing
  w.d.x("DELETE FROM billing_accounts WHERE client_id = ?", REAL);
  w.d.x("DELETE FROM billing_stripe WHERE client_id = ?", REAL);
  w.subs.sub_fake = { id: "sub_fake", livemode: false, customer: "cus_f", status: "active", metadata: { client_id: REAL }, items: { data: [{ price: { id: "price_test_clean" } }] } };
  const s = await w.W.billingSync(w.env, "sub_fake", 0);
  check("a sandbox subscription never lands on a real business", !s.ok && !w.d.one("SELECT 1 AS x FROM billing_accounts WHERE client_id = ?", REAL), JSON.stringify(s));
  const before = w.created().length;
  const g = await w.W.billingStartCheckout(w.env, REAL, 0, { billing_mode: "live" }, { plan_key: "cleaning_month", stripe_price_id: "price_test_clean", trade: "cleaning" }, { version: "t-1", ip: "x", device: "x", text: "x" });
  check("no sandbox checkout can be made for a real business", !g.url && w.created().length === before, JSON.stringify(g));
  const pub = await w.W.signupGate(w.env, "+14075559999");
  check("a stranger's sign up follows the global mode", pub.ok && pub.readiness.livemode === 1);
}
{
  // the app offer
  const w = await world();
  w.d.x("INSERT INTO billing_accounts (client_id, plan_key, source, livemode, status, created_at) VALUES (?, 'cleaning_month', 'stripe', 0, 'canceled', datetime('now'))", TC);
  w.d.x("INSERT INTO billing_stripe (client_id, stripe_customer_id, stripe_subscription_id, price_id, status, cancel_reason) VALUES (?, 'cus_a', 'sub_a', 'price_test_clean', 'canceled', 'cancellation_requested')", TC);
  await w.W.billingApplyAccess(w.env, TC);
  const again = await w.req("POST", "/api/billing/restart", CONSENT, { who: "own1" });
  const st = await w.W.billingAppState(w.env, TC);
  const plan = await w.W.billingAppPlan(w.env, st, TC);
  check("the test client's app offer is made in sandbox", plan.lm === 0 && plan.plan?.stripe_price_id === "price_test_clean", JSON.stringify(plan.plan) + again.status);
}
{
  const w = await world({ BILLING_SANDBOX_CLIENT_IDS: "" });
  await w.link(TC);
  check("an empty list: even the test client is live", w.auth(w.created()[0] || { headers: {} }) === "Bearer sk_live_billing");
}
{
  const w = await world();
  delete w.env.STRIPE_BILLING_SANDBOX_KEY;
  const t = await w.link(TC);
  check("no sandbox key: the test client is refused, never billed live", t.status !== 200 && w.created().length === 0, t.text);
}
