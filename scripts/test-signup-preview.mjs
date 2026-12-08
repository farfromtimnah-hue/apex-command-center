// The sandbox preview switch for the real sign up page: a Worker secret word, sandbox only, rate limited.
//   node scripts/test-signup-preview.mjs
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const WORD = "river-lantern-seven-42";
let ipn = 0;
async function world(env, mode) {
  const w = await newBilling({ env: env || {} });
  if (mode === "live") { w.openLive(); delete w.env.BILLING_OPEN; } else { w.openSandbox(); }
  w.status = (word, ip) => w.req("GET", "/api/signup/status" + (word === undefined ? "" : "?preview=" + encodeURIComponent(word)), undefined, { ip: ip || ("203.0.113." + (++ipn)) });
  return w;
}
{
  const w = await world({ SIGNUP_PREVIEW_WORD: WORD });
  const plain = await w.status();
  check("sandbox, no word: closed", plain.json.open === false, plain.text);
  const wrong = await w.status("river-lantern-seven-43");
  check("sandbox, wrong word: closed, and nothing else is told", wrong.json.open === false && Object.keys(wrong.json).join() === "open", wrong.text);
  const ok = await w.status(WORD);
  check("sandbox, the right word: open, marked as a preview, with the terms and plans", ok.json.open === true && ok.json.preview === true && ok.json.terms_version === "t-1" && ok.json.plans.length === 3, ok.text);
  const other = await w.req("POST", "/api/signup/start", { business_name: "X", owner_name: "Y", country: "1", phone: "(407) 555-0999", language: "en", plan_key: "cleaning_month", website: "", elapsed_ms: 9000 });
  check("the preview opens only the page: a phone that is not a sandbox phone still gets no code", w.calls.stytch.length === 0, other.text);
  const out = [];
  for (let i = 0; i < 12; i++) { out.push((await w.status("guess-number-" + i, "198.51.100.7")).status); }
  const after = await w.status(WORD, "198.51.100.7");
  check("rate limit: 10 tries per address in 10 minutes, then 429, even with the right word", out.slice(0, 10).every((s) => s === 200) && out[10] === 429 && out[11] === 429 && after.status === 429, out.join() + " " + after.status);
}
{
  const w = await world({});
  const r = await w.status(WORD);
  check("no secret set: the word does nothing", r.json.open === false, r.text);
  w.env.SIGNUP_PREVIEW_WORD = "short";
  const s = await w.status("short");
  check("a secret under 12 characters does nothing", s.json.open === false, s.text);
}
{
  const w = await world({ SIGNUP_PREVIEW_WORD: WORD }, "live");
  const r = await w.status(WORD);
  check("live mode that is not open: the right word NEVER opens it", r.json.open === false, r.text);
}
{
  const w = await world({ SIGNUP_PREVIEW_WORD: WORD });
  w.d.x("DELETE FROM billing_settings WHERE key = 'terms_version'");
  const r = await w.status(WORD);
  check("sandbox that is not fully set up: closed even with the word", r.json.open === false, r.text);
}
console.log = log;
console.log(process.exitCode ? "\nFAILED" : "\nAll sign up preview checks passed");
