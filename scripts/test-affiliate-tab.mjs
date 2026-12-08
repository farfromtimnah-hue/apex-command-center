// Business System Affiliates tab (2026-12-07): the staff dashboard route and the page.
// The REAL Worker through its default export fetch, on the in-memory live schema.
// Nothing real is called and nothing is sent.
//
//   node scripts/test-affiliate-tab.mjs
import { readFileSync, existsSync } from "node:fs";
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const root = new URL("../", import.meta.url);

async function world(opts) {
  opts = opts || {};
  const w = await newBilling({ migrations: opts.noMig ? [] : ["migrations/affiliates_core.sql"] });
  await w.staff();
  const d = w.d;
  d.x("INSERT INTO apex_partners (id, name, referral_slug, plan, contato, status) VALUES ('ap1', 'Carla Contadora', 'abcdefghijklmn', 'business_system', '4075550188', 'Ativo')");
  d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap2', 'Bruno Indica', 'bbbbbbbbbbbbbb', 'business_system')");
  d.x("INSERT INTO apex_partners (id, name, referral_slug, plan) VALUES ('ap3', 'Consulting Partner', 'cccccccccccccc', 'consulting')");
  const c = (id, name, status, partner, plan, archived) => d.x(
    "INSERT INTO clients (id, name, status, plan, referred_by_partner_id, archived) VALUES (?, ?, ?, ?, ?, ?)", id, name, status, plan || "business_system", partner, archived ? 1 : 0);
  c("b1", "Limpeza Um", "active", "ap1");
  c("b2", "Limpeza Dois", "active", "ap1");
  c("b3", "Limpeza Tres", "inactive", "ap1");
  c("b4", "Limpeza Quatro", "active", "ap1", "business_system", true);   // archived: enrolled, not active
  c("b5", "Limpeza Cinco", "active", "ap1");                             // access off below: enrolled, not active
  c("l1", "Lead Espera", "lead", "ap1");
  c("l2", "Lead Arquivado", "lead", "ap1", "business_system", true);    // archived lead: not on the waitlist
  c("b6", "Negocio Bruno", "active", "ap2");
  c("x1", "Consulting Client", "active", "ap1", "consulting");            // other side: never counted
  c("x2", "Consulting Ref", "active", "ap3", "consulting");
  d.x("INSERT INTO client_access_off (client_id, off_at, off_by, source) VALUES ('b5', datetime('now'), 'test', 'staff')");
  return w;
}

// ---- who may read it ----
{
  const w = await world();
  const none = await w.req("GET", "/api/affiliates/dashboard");
  check("dashboard: not signed in is 401", none.status === 401, String(none.status));
  const sup = await w.req("GET", "/api/affiliates/dashboard", undefined, { who: "support" });
  check("dashboard: a staff role outside the access roles is 403", sup.status === 403, String(sup.status));
  const owner = await w.req("GET", "/api/affiliates/dashboard", undefined, { who: "owner1" });
  check("dashboard: a business owner session is refused", owner.status === 401 || owner.status === 403, String(owner.status));
  for (const who of ["dev", "rafa", "alice"]) {
    const r = await w.req("GET", "/api/affiliates/dashboard", undefined, { who: who });
    check("dashboard: " + who + " may read it", r.status === 200, r.text.slice(0, 200));
  }
}

// ---- the numbers ----
{
  const w = await world();
  const r = await w.req("GET", "/api/affiliates/dashboard", undefined, { who: "dev" });
  const j = r.json || {};
  const by = {}; (j.affiliates || []).forEach((a) => { by[a.id] = a; });
  check("dashboard: only Business System affiliates are listed", !!by.ap1 && !!by.ap2 && !by.ap3 && j.affiliates.length === 2, JSON.stringify(Object.keys(by)));
  const a = by.ap1 || {};
  check("dashboard: brought counts every business that became a client, to date (5)", a.enrolled === 5, JSON.stringify(a));
  check("dashboard: active leaves out inactive, archived and access off (2)", a.active === 2, JSON.stringify(a));
  check("dashboard: waitlist counts leads that are not archived (1)", a.waitlist === 1, JSON.stringify(a));
  check("dashboard: a consulting client referred by the same partner is never counted", a.enrolled === 5 && a.active === 2);
  check("dashboard: the second affiliate has its own numbers", by.ap2 && by.ap2.enrolled === 1 && by.ap2.active === 1 && by.ap2.waitlist === 0, JSON.stringify(by.ap2));
  check("dashboard: totals add up", j.totals && j.totals.affiliates === 2 && j.totals.enrolled === 6 && j.totals.active === 3 && j.totals.waitlist === 1, JSON.stringify(j.totals));
  check("dashboard: the link code and status are there for the screen", a.referral_slug === "abcdefghijklmn" && a.status === "Ativo");
  check("dashboard: no business names or client data are in the staff summary", !/Limpeza|Lead Espera|Consulting Client/.test(r.text));
  check("dashboard: before the partner login migration, access is reported as not ready", j.access_ready === false && a.access === null, JSON.stringify({ r: j.access_ready, a: a.access }));
}

// ---- a database without the access switch table still answers ----
{
  const w = await world();
  w.d.x("DROP TABLE client_access_off");
  const r = await w.req("GET", "/api/affiliates/dashboard", undefined, { who: "dev" });
  const a = ((r.json || {}).affiliates || []).filter((x) => x.id === "ap1")[0] || {};
  check("dashboard: without the access switch table it still answers (access off is not counted then)", r.status === 200 && a.active === 3, r.text.slice(0, 200));
}

// ---- the page, the menu, the CRM tab ----
{
  const copies = ["affiliates.html", "www/affiliates.html", "ios/App/App/public/affiliates.html"];
  copies.forEach((f) => check("page: " + f + " exists", existsSync(new URL(f, root))));
  const page = readFileSync(new URL("affiliates.html", root), "utf8");
  check("page: reads the staff dashboard route", page.indexOf("/api/affiliates/dashboard") !== -1);
  check("page: adds through the existing partner route on the Business System side", /\/api\/apex-partners", "POST"/.test(page) && page.indexOf('plan: "business_system"') !== -1);
  check("page: no browser pop ups", !/(^|[^A-Za-z0-9_.$])(window\.)?(confirm|alert|prompt)\(/m.test(page.replace(/^\s*\/\/.*$/gm, "")));
  check("page: names are drawn as text, never as markup", page.indexOf(".innerHTML = a.") === -1 && page.indexOf("textContent") !== -1);
  check("page: no long dashes in page text", !/[—–]/.test(page.slice(page.indexOf("<main"), page.indexOf("</main>"))));
  ["nav.js", "www/nav.js", "ios/App/App/public/nav.js"].forEach((f) => {
    const s = readFileSync(new URL(f, root), "utf8");
    check("menu: " + f + " has the Affiliates item on the Business System side", /key: "affiliates", href: "affiliates\.html"/.test(s) && /mobileTabDef\("affiliates", "affiliates\.html"/.test(s));
  });
  ["clients.html", "www/clients.html", "ios/App/App/public/clients.html"].forEach((f) => {
    const s = readFileSync(new URL(f, root), "utf8");
    check("CRM: " + f + " hides the partner tab on the Business System side and sends it to the Affiliates tab",
      s.indexOf("body.apex-side-bs #subtabClientsParceiros { display: none !important; }") !== -1 &&
      s.indexOf('if (tab === "parceiros" && onBusinessSide()) { window.location.href = "affiliates.html"; return; }') !== -1);
  });
}
