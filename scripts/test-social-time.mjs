// Post Scheduler: Eastern time rules. Written BEFORE worker/social-publish.mjs.
//   node scripts/test-social-time.mjs
import { easternToUtc, formatEastern12, checkLeadTime, MIN_LEAD_MS } from "../worker/social-publish.mjs";
import { t, finish } from "./social-scheduler-test-kit.mjs";

const Z = (iso) => Date.parse(iso);
const ms = (text) => { const r = easternToUtc(text); return r.ok ? r.ms : r; };

// winter (EST, UTC-5) and summer (EDT, UTC-4)
t("3:00 PM Eastern in December is 20:00 UTC", ms("2026-12-29 15:00"), Z("2026-12-29T20:00:00Z"));
t("9:00 AM Eastern in July is 13:00 UTC", ms("2027-07-01 09:00"), Z("2027-07-01T13:00:00Z"));
t("the T form works too", ms("2027-07-01T09:00"), Z("2027-07-01T13:00:00Z"));
t("midnight Eastern", ms("2026-12-30 00:00"), Z("2026-12-30T05:00:00Z"));

// spring forward 2027-03-14: 2:00 AM jumps to 3:00 AM, so 2:30 AM does not exist
const gap = easternToUtc("2027-03-14 02:30");
t("2:30 AM on 2027-03-14 does not exist", [gap.ok, gap.reason], [false, "nonexistent"]);
t("1:59 AM on 2027-03-14 is fine (EST)", ms("2027-03-14 01:59"), Z("2027-03-14T06:59:00Z"));
t("3:00 AM on 2027-03-14 is fine (EDT)", ms("2027-03-14 03:00"), Z("2027-03-14T07:00:00Z"));

// fall back 2027-11-07: 1:30 AM happens twice, the first one (EDT) is used
t("1:30 AM on 2027-11-07 uses the first one (EDT)", ms("2027-11-07 01:30"), Z("2027-11-07T05:30:00Z"));
t("2:30 AM on 2027-11-07 is EST", ms("2027-11-07 02:30"), Z("2027-11-07T07:30:00Z"));

// bad text
for (const bad of ["", "abc", "2027-02-30 10:00", "2027-13-01 10:00", "2027-01-01 25:00", "2027-01-01 10:75", "2027-1-1 10:00", null, undefined, 5]) {
    const r = easternToUtc(bad);
    t("refused: " + JSON.stringify(bad), [r.ok, r.reason], [false, "invalid"]);
}
t("only the Eastern zone is allowed", easternToUtc("2027-07-01 09:00", "Europe/London").reason, "invalid");

// 12 hour display, never 24 hour
t("display 9:00 AM", formatEastern12(Z("2027-07-01T13:00:00Z")), "9:00 AM");
t("display 12:30 AM", formatEastern12(Z("2027-07-01T04:30:00Z")), "12:30 AM");
t("display 12:00 PM", formatEastern12(Z("2027-07-01T16:00:00Z")), "12:00 PM");
t("display 2:05 PM", formatEastern12(Z("2026-12-29T19:05:00Z")), "2:05 PM");
t("display 11:59 PM", formatEastern12(Z("2026-12-30T04:59:00Z")), "11:59 PM");

// lead time: at least 10 minutes ahead
const NOW = Z("2026-12-29T15:00:00Z");
t("lead time is 10 minutes", MIN_LEAD_MS, 600000);
t("in the past is refused", checkLeadTime(NOW - 1000, NOW), { ok: false, reason: "past" });
t("now is refused", checkLeadTime(NOW, NOW).reason, "past");
t("9 minutes ahead is refused", checkLeadTime(NOW + 9 * 60000, NOW), { ok: false, reason: "too_soon" });
t("exactly 10 minutes ahead is fine", checkLeadTime(NOW + 10 * 60000, NOW), { ok: true });
t("a day ahead is fine", checkLeadTime(NOW + 86400000, NOW), { ok: true });
t("not a number is refused", checkLeadTime(NaN, NOW).ok, false);
finish();
