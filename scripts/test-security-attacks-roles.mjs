// Security pass 2026-12-07, battle test 1: the people a business adds (staff,
// staff with finance, partner, salesperson) trying to reach what only the owner
// may do, on the real Worker and router.
//
//   node scripts/test-security-attacks-roles.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};

const w = await newAttackWorld();
const base = "/api/clients/" + w.A;
const denied = function (r) { return r.status === 403 || r.status === 404; };

// ---- staff (no money, no settings) against the owner's supplier account ----
for (const who of ["staff1", "fin1"]) {
  attack(who + " places an ABC order on the owner's account", await w.as("POST", base + "/gm/abc/order", { items: [] }, who), denied);
  attack(who + " sends an ABC order draft", await w.as("POST", base + "/gm/abc/drafts/d1/send", {}, who), denied);
  attack(who + " starts an ABC connection", await w.as("POST", base + "/gm/abc/connect", {}, who), denied);
  attack(who + " disconnects ABC", await w.as("POST", base + "/gm/abc/disconnect", {}, who), denied);
  attack(who + " links a price row to ABC", await w.as("POST", base + "/gm/pricing/p1/abc-link", { item_number: "1" }, who), denied);
  attack(who + " starts a Thumbtack connection", await w.as("POST", base + "/gm/thumbtack/connect", {}, who), denied);
  attack(who + " disconnects Thumbtack", await w.as("POST", base + "/gm/thumbtack/disconnect", {}, who), denied);
  attack(who + " changes the material settings", await w.as("PUT", base + "/gm/material-settings", { standard_extra_percent: 50 }, who), denied);
  attack(who + " edits a salesperson's profile", await w.as("PUT", base + "/gm/seller-profiles/Sam%20Seller", { phone: "8135550000" }, who), denied);
}
attack("staff1 reads ABC account prices (drafts)", await w.as("GET", base + "/gm/abc/drafts", undefined, "staff1"), denied);
attack("staff1 reads the day's revenue (entry-suggestions)", await w.as("GET", base + "/entry-suggestions?date=2026-12-07", undefined, "staff1"), denied);
attack("staff1 reads the daily log state (entry-state)", await w.as("GET", base + "/entry-state?date=2026-12-07", undefined, "staff1"), denied);

// The owner still gets through the gate (whatever the handler then says, it is not the role refusal).
const own = await w.as("GET", base + "/entry-suggestions?date=2026-12-07", undefined, "owner1");
check("the owner is not refused entry-suggestions", own.status !== 403, own.status + " " + own.text.slice(0, 120));
const ownAbc = await w.as("GET", base + "/gm/abc/drafts", undefined, "owner1");
check("the owner is not refused the ABC drafts by role", ownAbc.status !== 403, ownAbc.status + " " + ownAbc.text.slice(0, 120));

process.exit(process.exitCode || 0);
