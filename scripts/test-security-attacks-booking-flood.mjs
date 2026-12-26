// Security pass 2026-12-08, battle test: the general online booking link of a business.
// A script books again and again, each try with a phone number it chose (a confirmation
// text can go to that number) and each from a new address. Before: only 20 per 10 minutes
// per link (about 120 an hour, 2,880 a day). Now also a hard cap per day per business link
// and per phone, counted the same way the app already counts public writes.
//   node scripts/test-security-attacks-booking-flood.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld({ migrations: ["migrations/gm_booking.sql", "migrations/2026-11-05_booking_sms_consent.sql"] });
const d = w.d;
const SLUG_A = "abcdefghijklmnop", SLUG_B = "bcdefghijklmnopq";
d.x("INSERT INTO gm_booking_settings (client_id, enabled, public_slug) VALUES (?, 1, ?)", w.A, SLUG_A);
d.x("INSERT INTO gm_booking_settings (client_id, enabled, public_slug) VALUES (?, 1, ?)", w.B, SLUG_B);
let ipn = 0;
const book = (slug, phone) => w.req("POST", "/api/public/booking/site/" + slug + "/book",
  { customer: { name: "Bot " + phone, phone: phone }, date: "2026-12-20", time: "10:00", elapsed_ms: 9000, sms_consent_status: "agreed" }, { ip: "198.18." + (Math.floor(++ipn / 250) % 250) + "." + (ipn % 250 + 1) });
// Old rows of the 10 minute window are aged between tries, so only the DAY caps are being measured.
const age = () => d.x("UPDATE gm_referral_hits SET created_at = datetime(created_at, '-11 minutes') WHERE slug LIKE 'pw:booking:%'");
// ---- one phone, again and again ----
let codes = [];
for (let i = 0; i < 8; i++) { codes.push((await book(SLUG_A, "(813) 555-0142")).status); age(); }
const firstStop = codes.indexOf(429);
attack("the same phone number booked 8 times in a day on one business", codes.join(","), firstStop !== -1 && firstStop <= 5, "answers: " + codes.join(","));
check("the same phone written another way is the same phone", (await book(SLUG_A, "+1 813.555.0142")).status === 429); age();
// ---- many phones, new address each time ----
let n429 = 0, tries = 60, firstDay = -1;
for (let i = 0; i < tries; i++) { const r = await book(SLUG_A, "813555" + String(1000 + i)); if (r.status === 429) { n429++; if (firstDay === -1) { firstDay = i; } } age(); }
attack("60 bookings in a day on one business, each with a new phone and a new address", (tries - n429) + " went through to the booking step", n429 > 0 && firstDay <= 40, "stopped at try " + firstDay);
const other = await book(SLUG_B, "8135559001");
check("another business's link is not affected by the first one's flood", other.status !== 429, String(other.status));
// ---- a day later the caps are free again ----
d.x("UPDATE gm_referral_hits SET created_at = datetime(created_at, '-25 hours')");
check("a day later the same business takes bookings again", (await book(SLUG_A, "8135557777")).status !== 429);
process.exit(process.exitCode || 0);
