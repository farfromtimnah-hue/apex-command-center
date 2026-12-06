// Phase S4: the portal configuration the script would send (pure, nothing is called).
//   node scripts/test-billing-portal-config.mjs
import { portalConfigParams, keyMatchesMode } from "./billing-portal-configs.mjs";
let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) { fail++; process.exitCode = 1; } };
const p = portalConfigParams("prod_1", ["price_m", "price_y"], "https://apex.resonateai.online/portal.html");
ok(p["features[subscription_cancel][mode]"] === "at_period_end" && p["features[subscription_cancel][proration_behavior]"] === "none", "cancel at the end of the period, no proration");
ok(p["features[subscription_update][proration_behavior]"] === "none" && p["features[subscription_update][products][0][prices][0]"] === "price_m" && p["features[subscription_update][products][0][prices][1]"] === "price_y" && !p["features[subscription_update][products][1][product]"], "a switch is only month and year of the one trade, no proration");
ok(p["features[payment_method_update][enabled]"] === "true" && p["features[invoice_history][enabled]"] === "true", "card update and invoice history are on");
ok(!Object.keys(p).some((k) => /coupon|retention/i.test(k)), "no retention coupon");
ok(p["features[subscription_cancel][cancellation_reason][enabled]"] === "true", "the reason is asked (optional in Stripe's page)");
ok(p.default_return_url === "https://apex.resonateai.online/portal.html", "the return address is the app's own portal");
ok(keyMatchesMode("sk_test_x", "sandbox") && !keyMatchesMode("sk_live_x", "sandbox") && keyMatchesMode("rk_live_x", "live") && !keyMatchesMode("sk_test_x", "live") && !keyMatchesMode("", "live"), "a key must match the mode");
