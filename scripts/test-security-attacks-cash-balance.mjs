// Security pass 2026-12-08, battle test: the business's opening cash balance (Finance) came
// back inside gm/config to a salesperson and to a "staff" login (no money).
//   node scripts/test-security-attacks-cash-balance.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld({ migrations: ["migrations/2026-11-05_gm_opening_balance.sql"] });
const d = w.d;
const cols = d.q("PRAGMA table_info(gm_config)").map((r) => r.name);
check("set up: the config table holds the opening balance", cols.indexOf("opening_balance_cents") !== -1, cols.join());
d.x("INSERT INTO gm_config (client_id, opening_balance_cents, opening_balance_month) VALUES (?, 7654321, '2026-01') ON CONFLICT (client_id) DO UPDATE SET opening_balance_cents = 7654321, opening_balance_month = '2026-01'", w.A);
const cfg = (who) => w.as("GET", "/api/clients/" + w.A + "/gm/config", undefined, who);
const own = await cfg("owner1");
check("set up: the owner sees the opening balance", own.status === 200 && /7654321/.test(own.text), own.status + " " + own.text.slice(0, 120));
for (const who of ["seller-sam", "staff1"]) {
  const r = await cfg(who);
  attack(who + " reads the business's opening cash balance through gm/config", r, r.status === 200 ? !/7654321|"opening_balance_(cents|month)"/.test(r.text) : true, (r.text.match(/"opening_balance[^,]*,?[^,]*/) || [""])[0]);
}
for (const who of ["partner1", "fin1"]) { check(who + " (may see money) still gets it", /7654321/.test((await cfg(who)).text)); }
process.exit(process.exitCode || 0);
