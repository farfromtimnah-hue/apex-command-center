// Proof Vault: the REAL Worker through its default export fetch, in memory.
// The names below are test fixtures only.
//   node scripts/test-affiliate-proof.mjs
import { readFileSync } from "node:fs";
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const root = new URL("../", import.meta.url);
const MIG = ["migrations/affiliates_core.sql", "migrations/affiliate_login.sql", "migrations/affiliate_proof.sql"];
const entry = (extra) => Object.assign({ owner_name: "Test Person", business_name: "Test Business", quote: "Test words" }, extra);
const staff = { who: "dev" };

async function world(mig) {
  const w = await newBilling({ migrations: mig });
  await w.staff();
  return w;
}
// A signed in affiliate session, written straight into the test database.
async function affiliate(w) {
  const token = "afp_" + "a".repeat(43);
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))).map((b) => b.toString(16).padStart(2, "0")).join("");
  w.d.x("INSERT INTO apex_partners (id, name, referral_slug, plan, status) VALUES ('ap1', 'Test Partner', 'abcdefghijklmn', 'business_system', 'Ativo')");
  w.d.x("INSERT INTO affiliate_people (id, partner_id, display_name, phone_e164, status, created_at) VALUES ('p1', 'ap1', 'Test Partner', '+14075550201', 'active', '2026-12-07')");
  w.d.x("INSERT INTO affiliate_sessions (token_hash, person_id, partner_id, expires_at, created_at) VALUES (?, 'p1', 'ap1', '2999-01-01T00:00:00.000Z', '2026-12-07')", hash);
  return { headers: { Authorization: "Bearer " + token } };
}

{
  const w = await world(MIG);
  const as = await affiliate(w);
  w.env.PASSKEY_LOGIN_ENABLED = "1";
  const empty = await w.req("GET", "/api/affiliate-portal/proof", undefined, as);
  check("vault starts empty", empty.status === 200 && empty.json.ready === true && empty.json.entries.length === 0, empty.text);
  check("no session is 401", (await w.req("GET", "/api/affiliate-portal/proof")).status === 401);
  check("staff route: not signed in is 401", (await w.req("POST", "/api/affiliates/proof", entry())).status === 401);
  check("staff route: another role is 403", (await w.req("GET", "/api/affiliates/proof", undefined, { who: "support" })).status === 403);
  const asStaff = await w.req("POST", "/api/affiliates/proof", entry(), as);
  check("staff route: an affiliate cannot write", asStaff.status === 401, asStaff.text);
  for (const k of ["owner_name", "business_name", "quote"]) {
    check(k + " is required", (await w.req("POST", "/api/affiliates/proof", entry({ [k]: "  " }), staff)).status === 400);
  }
  const hidden = await w.req("POST", "/api/affiliates/proof", entry({ owner_name: "No Permission" }), staff);
  await w.req("POST", "/api/affiliates/proof", entry({ owner_name: "Truthy Only", permission: "true" }), staff);
  const shown = await w.req("POST", "/api/affiliates/proof", entry({ owner_name: "Said Yes", permission: true, before_text: "b", after_text: "a" }), staff);
  check("staff add entries", hidden.status === 200 && shown.status === 200, hidden.text);
  let r = await w.req("GET", "/api/affiliate-portal/proof", undefined, as);
  check("affiliate sees only the ticked entry", r.json.entries.length === 1 && r.json.entries[0].owner_name === "Said Yes" && !/No Permission|Truthy/.test(r.text), r.text);
  check("no id or staff email reaches the affiliate", JSON.stringify(Object.keys(r.json.entries[0]).sort()) === '["after_text","before_text","business_name","owner_name","quote"]', r.text);
  check("staff see all three", (await w.req("GET", "/api/affiliates/proof", undefined, staff)).json.entries.length === 3);
  const off = await w.req("PUT", "/api/affiliates/proof/" + shown.json.id, entry({ owner_name: "Said Yes", permission: false }), staff);
  r = await w.req("GET", "/api/affiliate-portal/proof", undefined, as);
  check("unticking hides it", off.status === 200 && r.json.entries.length === 0, r.text);
  check("editing a missing entry is 404", (await w.req("PUT", "/api/affiliates/proof/nope", entry(), staff)).status === 404);
}
{
  const w = await world(["migrations/affiliates_core.sql", "migrations/affiliate_login.sql"]);
  const g = await w.req("GET", "/api/affiliates/proof", undefined, staff);
  check("before the migration: staff list says not ready", g.status === 200 && g.json.ready === false, g.text);
  check("before the migration: saving is refused", (await w.req("POST", "/api/affiliates/proof", entry(), staff)).status === 409);
}
for (const f of ["partner.html", "affiliates.html"]) {
  const page = readFileSync(new URL(f, root), "utf8");
  check(f + ": has the Proof Vault in both languages", /Proof Vault/.test(page) && /Cofre de provas/.test(page));
  check(f + ": no browser pop ups", !/(^|[^A-Za-z0-9_.$])(window\.)?(confirm|alert|prompt)\(/m.test(page.replace(/^\s*\/\/.*$/gm, "")));
  let ok = true;
  (page.match(/<script>([\s\S]*?)<\/script>/g) || []).forEach((b) => { try { new Function(b.replace(/^<script>|<\/script>$/g, "")); } catch (e) { ok = false; } });
  check(f + ": its scripts parse", ok);
}
