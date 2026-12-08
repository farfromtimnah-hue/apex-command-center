// Battle test world (security pass 2026-12-07): the real Worker on the in-memory
// schema with TWO businesses, every login role, staff, and fake Stripe, Stytch
// and push behind globalThis.fetch. Nothing here reaches the network or the
// live database. Used by scripts/test-security-attacks-*.mjs.
import { createHash } from "node:crypto";
import { newBilling, check } from "./billing-world.mjs";

export { check };
export const sha = function (s) { return createHash("sha256").update(s).digest("hex"); };

export async function newAttackWorld(opts) {
  opts = Object.assign({}, opts || {});
  opts.migrations = ["migrations/2026-11-13_lead_reason_pause_finance.sql"].concat(opts.migrations || []);
  const w = await newBilling(opts);
  const d = w.d;
  await w.staff();
  w.A = w.CID; w.B = "client-2";
  d.x("INSERT INTO clients (id, name, owners, status, language, phone, email) VALUES (?, 'Rival Roofing', 'Riley Rival', 'active', 'en', '8135550200', 'office@rival.test')", w.B);
  const expires = new Date(Date.now() + 3600000).toISOString();
  w.login = function (username, clientId, role, name) {
    d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (?, ?, 'x', 0, ?, ?)", username, clientId, role, name || null);
    const t = "capt_" + sha("tok-" + username).slice(0, 40);
    w.tokens[username] = t;
    d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, ?, ?, ?)", sha(t), clientId, username, expires);
    return t;
  };
  w.login("owner2", w.B, "client", null);
  w.login("seller-b", w.B, "seller", "Bo Seller");
  w.login("partner1", w.A, "partner", "Pia Partner");
  w.login("fin1", w.A, "staff_finance", "Fay Finance");
  w.login("staff1", w.A, "staff", "Stu Staff");
  // A lead in each business.
  w.leadA = w.lead({ cliente: "Jordan Rivers", vendedor: "Sam Seller" });
  w.leadA2 = w.lead({ cliente: "Nina Lead", vendedor: "Nina NoSign" });
  d.x("INSERT INTO gm_leads (id, client_id, cliente, telefone, vendedor, estagio) VALUES ('lead-b1', ?, 'Rival Customer', '8135550999', 'Bo Seller', 'Estimate')", w.B);
  w.as = function (method, path, body, who, o) { return w.req(method, path, body, Object.assign({ who: who }, o || {})); };
  return w;
}

// Prints every attempt and its result, so the report can quote it.
export function attack(label, res, held, detail) {
  if (typeof held === "function") { held = held(res); }
  check("ATTACK " + label + " -> " + (res && res.status !== undefined ? res.status : res) + (held ? " (held)" : " (BROKE IN)"), !!held, detail || (res && res.text ? String(res.text).slice(0, 200) : ""));
}
