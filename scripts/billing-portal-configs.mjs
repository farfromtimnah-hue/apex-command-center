// Creates the Stripe customer portal configurations for Apex billing, one per
// trade per mode. RUNS ONLY AGAINST A KEY GIVEN AT RUN TIME, by hand:
//
//   STRIPE_KEY=sk_test_... node scripts/billing-portal-configs.mjs plans.json
//
// plans.json: { "mode": "sandbox" | "live", "trades": { "cleaning": ["price_month", "price_year"], "construction": [...] } }
// (the month and the year price ids of the SAME trade; nothing else may be listed).
// The key must match the mode (sk_test_ or rk_test_ for sandbox, sk_live_ or rk_live_ for live).
// It prints the new configuration ids and the SQL to put them in billing_settings.
// It writes nothing to any database and never runs by itself.
import { readFileSync } from "node:fs";

export function portalConfigParams(product, priceIds, returnUrl) {
  return {
    "default_return_url": returnUrl,
    // Cancel at the end of the paid period, optional reason, no retention coupon.
    "features[subscription_cancel][enabled]": "true",
    "features[subscription_cancel][mode]": "at_period_end",
    "features[subscription_cancel][proration_behavior]": "none",
    "features[subscription_cancel][cancellation_reason][enabled]": "true",
    "features[subscription_cancel][cancellation_reason][options][0]": "too_expensive",
    "features[subscription_cancel][cancellation_reason][options][1]": "missing_features",
    "features[subscription_cancel][cancellation_reason][options][2]": "switched_service",
    "features[subscription_cancel][cancellation_reason][options][3]": "unused",
    "features[subscription_cancel][cancellation_reason][options][4]": "too_complex",
    "features[subscription_cancel][cancellation_reason][options][5]": "other",
    // Switch only between the month and the year of the same trade, no proration.
    "features[subscription_update][enabled]": "true",
    "features[subscription_update][default_allowed_updates][0]": "price",
    "features[subscription_update][proration_behavior]": "none",
    "features[subscription_update][products][0][product]": product,
    "features[subscription_update][products][0][prices][0]": priceIds[0],
    "features[subscription_update][products][0][prices][1]": priceIds[1],
    "features[payment_method_update][enabled]": "true",
    "features[invoice_history][enabled]": "true",
    "features[customer_update][enabled]": "false"
  };
}
export function keyMatchesMode(key, mode) {
  return (mode === "live" ? /^(sk|rk)_live_\S+$/ : /^(sk|rk)_test_\S+$/).test(String(key || ""));
}
function form(o) { return Object.keys(o).map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(o[k]); }).join("&"); }
async function stripe(key, method, path, body) {
  const res = await fetch("https://api.stripe.com" + path, { method: method, headers: Object.assign({ Authorization: "Bearer " + key }, body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}), body: body ? form(body) : undefined });
  const j = await res.json();
  if (!res.ok) { throw new Error((j && j.error && j.error.message) || ("Stripe HTTP " + res.status)); }
  return j;
}

if (process.argv[1] && process.argv[1].endsWith("billing-portal-configs.mjs")) {
  const key = String(process.env.STRIPE_KEY || "").trim();
  const file = process.argv[2];
  if (!key || !file) { console.error("Usage: STRIPE_KEY=... node scripts/billing-portal-configs.mjs plans.json"); process.exit(2); }
  const plans = JSON.parse(readFileSync(file, "utf8"));
  if (plans.mode !== "live" && plans.mode !== "sandbox") { console.error("mode must be live or sandbox"); process.exit(2); }
  if (!keyMatchesMode(key, plans.mode)) { console.error("The key does not match the mode. Nothing was sent."); process.exit(2); }
  const returnUrl = "https://apex.resonateai.online/portal.html";
  for (const trade of Object.keys(plans.trades)) {
    const ids = plans.trades[trade];
    if (!Array.isArray(ids) || ids.length !== 2) { console.error(trade + ": give the month and the year price id, two ids."); process.exit(2); }
    const products = [];
    for (const id of ids) { const p = await stripe(key, "GET", "/v1/prices/" + encodeURIComponent(id)); products.push(typeof p.product === "string" ? p.product : p.product.id); }
    if (products[0] !== products[1]) { console.error(trade + ": the two prices belong to different products. Nothing was created."); process.exit(2); }
    const cfg = await stripe(key, "POST", "/v1/billing_portal/configurations", portalConfigParams(products[0], ids, returnUrl));
    const settingKey = "portal_config_" + trade + "_" + (plans.mode === "live" ? "live" : "sandbox");
    console.log("-- " + trade + ": " + cfg.id);
    console.log("INSERT INTO billing_settings (key, value, updated_by, updated_at) VALUES ('" + settingKey + "', '" + cfg.id + "', 'portal-script', datetime('now')) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;");
  }
}
