// invoice.paid and checkout.session.completed arrive together at sign up. The
// invoice waits for the account (Stripe sends it again) with no server error and
// no support ticket; one still waiting after 15 minutes, or any other failure, is a 500.
//
//   node scripts/test-billing-webhook-race.mjs
import { newBilling, check } from "./fixtures/billing-world.mjs";

const seen = [];
const log = console.log; console.log = function (...a) { const s = a.join(" "); seen.push(s); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};

async function world() {
  const w = await newBilling({ env: { PASSKEY_WHATSAPP_ENABLED: "1" } });
  w.openSandbox(["+14075550123"]); w.stripeFake(); await w.staff();
  const s = await w.req("POST", "/api/signup/start", { business_name: "Sparkle Cleaning", owner_name: "Ana Souza", email: "ana@example.test", country: "1", phone: "(407) 555-0123", language: "pt", plan_key: "cleaning_month", website: "", elapsed_ms: 9000 });
  await w.req("POST", "/api/signup/verify", { token: s.json.token, code: "123456" });
  await w.req("POST", "/api/signup/checkout", { token: s.json.token, terms_version: "t-1", renewal_consent: true, adult_business: true });
  w.session = Object.keys(w.sessions).pop();
  const sub = w.pay(w.session);
  w.invoice = { id: "evt_invoice_1", object: "event", type: "invoice.paid", livemode: false, data: { object: { id: "in_1", customer: w.subs[sub].customer, subscription: sub, amount_paid: 9900, currency: "usd" } } };
  w.ev = () => w.d.one("SELECT processed_at, attempts, last_error FROM billing_events WHERE event_id = 'evt_invoice_1'");
  w.tickets = () => w.d.q("SELECT id FROM support_tickets WHERE id LIKE 'auto-%'");
  return w;
}

// ---- the two arrive together ----
{
  const w = await world();
  const [inv, done] = await Promise.all([w.hook(w.invoice), w.hook(w.completedEvent(w.session))]);
  log("TRACE together: invoice " + inv.status + ", completed " + done.status + ", last_error " + JSON.stringify(w.ev().last_error));
  check("race: checkout.session.completed succeeds", done.status === 200, done.text);
  check("race: invoice.paid is either done or asked for again, never a server error", inv.status === 200 || inv.status === 409, inv.status + " " + inv.text);
  const again = await w.hook(w.invoice);
  check("race: Stripe's retry processes the invoice", again.status === 200 && !!w.ev().processed_at && !w.ev().last_error, again.text);
  check("race: no support ticket and no push", w.tickets().length === 0, JSON.stringify(w.tickets()));
}
// ---- the invoice first ----
{
  const w = await world();
  const inv = await w.hook(w.invoice);
  log("TRACE invoice first: " + inv.status + ", last_error " + JSON.stringify(w.ev().last_error));
  check("invoice first: 409, left unprocessed for Stripe to send again, the attempt recorded", inv.status === 409 && !w.ev().processed_at && w.ev().attempts === 1 && /not finished/.test(w.ev().last_error), inv.status + " " + JSON.stringify(w.ev()));
  check("invoice first: no support ticket", w.tickets().length === 0, JSON.stringify(w.tickets()));
  // ---- still unfinished after the wait: a real failure ----
  w.d.x("UPDATE billing_events SET received_at = ? WHERE event_id = 'evt_invoice_1'", new Date(Date.now() - 16 * 60000).toISOString());
  const late = await w.hook(w.invoice);
  check("still unfinished 16 minutes later: 500", late.status === 500, late.status + " " + late.text);
  check("still unfinished 16 minutes later: a support ticket is raised", w.tickets().length === 1, JSON.stringify(w.tickets()));
}
// ---- any other failure is a 500 at once ----
{
  const w = await world();
  w.stripeFail.subscription = 99;
  const inv = await w.hook(w.invoice);
  check("a different failure: 500 on the first try", inv.status === 500 && w.ev().attempts === 1, inv.status + " " + inv.text);
}
