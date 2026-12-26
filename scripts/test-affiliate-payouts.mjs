// Affiliate payouts (2026-12-08): default and own schedule and delay, what is ready,
// what is in the delay, the paid record, and who may see it. REAL Worker, in memory.
//
//   node scripts/test-affiliate-payouts.mjs
import { readFileSync } from "node:fs";
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const MIG = ["migrations/affiliates_core.sql", "migrations/affiliate_login.sql", "migrations/affiliate_followups.sql", "migrations/2026-12-08_affiliate_payouts.sql"];
const ago = (days) => new Date(Date.now() - days * 86400000).toISOString();
const P = "/api/affiliates/partners/ap1/", D = "/api/affiliates/payout-defaults";

async function world(mig) {
  const w = await newBilling({ migrations: mig || MIG });
  await w.staff();
  w.d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap1', 'Carla', 'abcdefghijklmn', 'business_system')");
  w.d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap2', 'Bruno', 'bbbbbbbbbbbbbb', 'business_system')");
  let n = 0;
  w.row = (kind, inv, cents, days, partner, live) => w.d.x(
    "INSERT INTO affiliate_events (id, client_id, partner_id, kind, stripe_invoice_id, stripe_charge_id, amount_cents, commission_cents, livemode, occurred_at, stripe_event_id) VALUES (?, 'c1', ?, ?, ?, ?, 10000, ?, ?, ?, ?)",
    "e" + (++n), partner || "ap1", kind, inv, "ch_" + inv, cents, live === undefined ? 1 : live, ago(days), "evt" + n);
  w.as = (who) => ({ who });
  w.get = async () => (await w.req("GET", P + "payouts", undefined, { who: "rafa" })).json;
  w.put = (path, b) => w.req("PUT", path, b, { who: "rafa" });
  w.mark = (cents) => w.req("POST", P + "payouts", { amount_cents: cents, note: "Zelle" }, { who: "rafa" });
  return w;
}
const WEEK = (delay) => ({ schedule: "weekly", day: 5, delay_days: delay });

{
  const w = await world();
  w.row("paid", "old", 2000, 40); w.row("paid", "new", 3000, 5); w.row("paid", "test", 9999, 40, "ap1", 0); w.row("paid", "other", 7777, 40, "ap2");
  let r = await w.get(), m = r.money;
  check("nothing set: earned shows, ready, delay and date are not set", r.applies === null && m.earned_cents === 5000 && m.paid_cents === 0 && m.ready_cents === null && m.in_delay_cents === null && m.next_payout_date === null, JSON.stringify(r));
  check("nothing set: nothing can be marked paid", (await w.mark(5000)).status === 409);
  check("bad settings are refused", (await w.put(D, { schedule: "monthly", day: 29, delay_days: 1 })).status === 400 && (await w.put(P + "payout-terms", { schedule: "weekly", day: 1 })).status === 400);
  await w.put(D, WEEK(30)); r = await w.get(); m = r.money;
  check("default delay: old is ready, new waits; test and other affiliates are not counted", r.applies === "default" && m.ready_cents === 2000 && m.in_delay_cents === 3000 && m.earned_cents === 5000, JSON.stringify(m));
  check("next payout date is a Friday, today or later", new Date(m.next_payout_date + "T00:00:00Z").getUTCDay() === 5 && m.next_payout_date >= ago(1).slice(0, 10), m.next_payout_date);
  await w.put(P + "payout-terms", WEEK(1)); r = await w.get();
  check("own setting wins over the default", r.applies === "own" && r.money.ready_cents === 5000, JSON.stringify(r.money));
  await w.put(P + "payout-terms", { schedule: null }); r = await w.get();
  check("clearing the own setting goes back to the default", r.applies === "default" && r.money.ready_cents === 2000);
  check("a different amount than what is ready is refused", (await w.mark(5000)).status === 409);
  const ok = await w.mark(2000); r = await w.get();
  check("marked paid", ok.status === 200 && r.money.paid_cents === 2000 && r.money.ready_cents === 0 && r.history.length === 1 && r.history[0].note === "Zelle", ok.text + JSON.stringify(r.money));
  check("the same mark sent again is refused", (await w.mark(2000)).status === 409 && (await w.get()).money.paid_cents === 2000);
  await w.put(D, WEEK(365)); r = await w.get(); m = r.money;
  check("a longer delay never changes what was paid", m.paid_cents === 2000 && m.ready_cents === 0 && m.to_deduct_cents === 0 && m.in_delay_cents === 3000 && r.history[0].amount_cents === 2000, JSON.stringify(m));
  w.row("refunded", "old", -2000, 0); m = (await w.get()).money;
  check("a refund of money already paid is to be taken back", m.earned_cents === 3000 && m.ready_cents === 0 && m.to_deduct_cents === 2000 && m.in_delay_cents === 3000, JSON.stringify(m));
  await w.put(D, WEEK(0)); m = (await w.get()).money;
  check("and it comes out of the next payout", m.ready_cents === 1000 && m.to_deduct_cents === 0, JSON.stringify(m));
  await w.mark(1000); m = (await w.get()).money;
  check("after paying the difference everything balances", m.paid_cents === 3000 && m.ready_cents === 0 && m.to_deduct_cents === 0, JSON.stringify(m));
  w.row("paid", "disp", 500, 40); w.row("disputed", "disp", null, 1); m = (await w.get()).money;
  check("an open chargeback holds the payment", m.held_cents === 500 && m.in_delay_cents === 500 && m.ready_cents === 0, JSON.stringify(m));
  w.row("dispute_closed", "disp", -500, 0); m = (await w.get()).money;
  check("a lost chargeback removes it", m.held_cents === 0 && m.in_delay_cents === 0 && m.ready_cents === 0 && m.earned_cents === 3000, JSON.stringify(m));
  check("the changes are in the audit", w.d.q("SELECT 1 FROM affiliate_audit WHERE scope LIKE 'payout:%'").length >= 5);
  for (const [method, path, body] of [["GET", D], ["PUT", D, WEEK(1)], ["GET", P + "payouts"], ["POST", P + "payouts", { amount_cents: 1 }], ["PUT", P + "payout-terms", WEEK(1)]]) {
    const anon = await w.req(method, path, body), support = await w.req(method, path, body, { who: "support" }), owner = await w.req(method, path, body, { who: "owner1" });
    check("only access staff: " + method + " " + path, anon.status === 401 && support.status === 403 && (owner.status === 401 || owner.status === 403), [anon.status, support.status, owner.status].join());
  }
  check("an unknown affiliate is 404", (await w.req("GET", "/api/affiliates/partners/nope/payouts", undefined, { who: "rafa" })).status === 404);
}
{
  // The partner area counts against the next payout date; staff can only mark what is past its delay today.
  const w = await world();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  const dow = ((new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7) + 1;
  const inThree = ((dow - 1 + 3) % 7) + 1;
  await w.put(D, { schedule: "weekly", day: inThree, delay_days: 10 });
  w.row("paid", "soon", 700, 8); w.row("paid", "later", 900, 2);
  const m = (await w.get()).money;
  check("staff: nothing is past its delay today", m.ready_cents === 0 && m.in_delay_cents === 1600 && (await w.mark(700)).status === 409, JSON.stringify(m));
  w.d.x("INSERT INTO affiliate_payouts (id, partner_id, seq, amount_cents, paid_by, role, paid_at) VALUES ('po', 'ap1', 1, 1, 'x', 'rafa', '2026-03-02T02:00:00.000Z')");
  check("a paid date is the Eastern day", (await w.get()).history[0].paid_day === "2026-03-01");
  const src = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("async function payoutMoney("), src.indexOf("async function payoutPartnerRow("));
  check("history is read before the paid items", body.indexOf("FROM affiliate_payouts WHERE") > 0 && body.indexOf("FROM affiliate_payouts WHERE") < body.indexOf("FROM affiliate_payout_items"));
  check("the paid list shows the Eastern day", readFileSync(new URL("../affiliates.html", import.meta.url), "utf8").indexOf("fmtDate(h.paid_day)") !== -1);
}
{
  const w = await world(["migrations/affiliates_core.sql"]);
  const r = await w.req("GET", P + "payouts", undefined, { who: "rafa" });
  check("before the migration: not available, nothing saved", r.status === 200 && r.json.ready === false && (await w.put(D, WEEK(1))).status === 409 && !w.d.one("SELECT 1 AS x FROM billing_settings WHERE key LIKE 'affiliate_default_payout%'"), r.text);
}
{
  const src = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  check("partner area money uses the session's partner id only", src.indexOf("money: await affiliateOwnMoney(env, s.partner_id)") !== -1);
  for (const f of ["partner.html", "affiliates.html"]) {
    const a = readFileSync(new URL("../" + f, import.meta.url), "utf8");
    check("copies in step: " + f, ["www/", "ios/App/App/public/"].every((d) => readFileSync(new URL("../" + d + f, import.meta.url), "utf8") === a));
  }
}
