// Security pass 2026-12-07, battle test: guessing the 6 digit code of an affiliate invite,
// many guesses at the same moment.
//   node scripts/test-security-attacks-affiliate-code.mjs
import { newBilling, check } from "./fixtures/billing-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newBilling({ migrations: ["migrations/affiliates_core.sql", "migrations/affiliate_login.sql", "migrations/bs_promo_multi.sql", "migrations/affiliate_followups.sql"] });
await w.staff();
w.d.x("INSERT INTO apex_partners (id, name, referral_slug, plan, status) VALUES ('ap1', 'Carla Contadora', 'abcdefghijklmn', 'business_system', 'Ativo')");
const inv = await w.req("POST", "/api/affiliates/partners/ap1/access", { phone: "+14075550201" }, { who: "dev" });
const t = /t=(.*)$/.exec((inv.json && inv.json.invite_url) || "")[1];
await w.req("POST", "/api/affiliate-portal/send-code", { t: t });
const before = w.calls.stytch.filter((c) => /otps\/authenticate/.test(c.path)).length;
const guesses = [];
for (let i = 0; i < 30; i++) { guesses.push(w.req("POST", "/api/affiliate-portal/verify-code", { t: t, code: String(100000 + i) })); }
const res = await Promise.all(guesses);
const asked = w.calls.stytch.filter((c) => /otps\/authenticate/.test(c.path)).length - before;
log("TRACE 30 wrong codes at the same moment: answers " + [...new Set(res.map((r) => r.status))].join(",") + ", code checks that reached Stytch: " + asked);
check("ATTACK 30 guesses at once on one invite: at most 5 are ever checked" + (asked <= 5 ? " (held)" : " (BROKE IN)"), asked <= 5, "checked: " + asked);
const late = await w.req("POST", "/api/affiliate-portal/verify-code", { t: t, code: "123456" });
check("ATTACK the right code after the invite is used up is refused" + (late.status !== 200 ? " (held)" : " (BROKE IN)"), late.status !== 200, late.status + " " + late.text.slice(0, 100));
// A person who mistypes once still gets in.
{
  const inv2 = await w.req("POST", "/api/affiliates/partners/ap1/access", { phone: "+14075550201" }, { who: "dev" });
  const t2 = /t=(.*)$/.exec(inv2.json.invite_url)[1];
  await w.req("POST", "/api/affiliate-portal/send-code", { t: t2 });
  await w.req("POST", "/api/affiliate-portal/verify-code", { t: t2, code: "000000" });
  const ok = await w.req("POST", "/api/affiliate-portal/verify-code", { t: t2, code: "123456" });
  const row = w.d.one("SELECT register_until, code_verify_failures AS f FROM affiliate_invites ORDER BY rowid DESC LIMIT 1");
  check("one wrong code, then the right one: accepted (the passkey step is opened)", !!row.register_until && row.f === 1, ok.status + " " + JSON.stringify(row));
}
process.exit(process.exitCode || 0);
