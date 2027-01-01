// A subscribed page with no messages for 2 days is normal, not a fault: no "check the webhook" warning (2026-12-31).
import fs from "node:fs";
const src = fs.readFileSync(new URL("../worker/social-inbox-routes.mjs", import.meta.url), "utf8");
let fails = 0;
const ok = (c, m) => { console.log((c ? "ok: " : "FAIL: ") + m); if (!c) fails++; };
ok(!/return "stale_webhook"/.test(src), "health never returns stale_webhook");
ok(/return "no_webhook"/.test(src), "a missing subscription is still reported as no_webhook");
process.exit(fails ? 1 : 0);
