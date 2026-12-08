// Portal Apex > Terms: the PDF a business can keep. Through the REAL router, with the real terms.html and privacy.html.
//   node scripts/test-terms-download.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};
const root = new URL("../", import.meta.url);
const read = (f) => readFileSync(new URL(f, root), "utf8");

const w = await newBilling({ env: { DOC_PDF_SECRET: "s".repeat(40) } });
await w.staff();
w.openLive();
let down = false;
const next = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const u = new URL(typeof input === "string" ? input : input.url);
  const m = u.pathname.match(/^\/(terms|privacy)\.html$/);
  if (m) { return down ? new Response("", { status: 500 }) : new Response(read(m[1] + ".html"), { status: 200 }); }
  return next(input, init);
};
w.setting("refund_rule_en", "No partial refunds (test rule).");

// The text of a PDF this Worker wrote (uncompressed, WinAnsi).
function pdfText(bytes) {
  const s = Buffer.from(bytes).toString("latin1"), out = [];
  for (const m of s.matchAll(/Td \(((?:\\.|[^\\)])*)\) Tj/g)) { out.push(m[1].replace(/\\(.)/g, "$1")); }
  return out.join(" ").replace(/\x92/g, "’").replace(/[\x93\x94]/g, '"').replace(/\x97/g, "—").replace(/\x96/g, "–");
}
async function download(who, query, lang) {
  const l = await w.req("GET", "/api/terms/link?lang=" + (lang || "en") + (query || ""), undefined, { who: who });
  if (l.status !== 200) { return { status: l.status }; }
  const res = await w.W.default.fetch(new Request(l.json.url), w.env, { waitUntil() {} });
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, type: res.headers.get("Content-Type"), name: res.headers.get("Content-Disposition"), bytes, text: pdfText(bytes), url: l.json.url };
}

const owner0 = await download("owner1");
check("no subscription (consulting, test client): a PDF with the Terms and the Privacy Policy", owner0.status === 200 && owner0.type === "application/pdf" && /Terms of Service/.test(owner0.text) && /Privacy Policy/.test(owner0.text), String(owner0.status));
check("no subscription: no agreement, no price", !/Agreed on:|Price:|Refunds/.test(owner0.text));
check("no page markup in the PDF", !/DOCTYPE|<[a-z\/]/i.test(owner0.text));
check("file name", /Apex - Terms of Use and Privacy Policy\.pdf/.test(owner0.name || ""), owner0.name);

// Every word of both published pages is in the PDF: nothing is dropped.
const words = (f) => read(f).replace(/<!--[\s\S]*?-->/g, "").replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, "")
  .replace(/<\/?(a|code|em|strong)\b[^>]*>/g, "").replace(/<[^>]+>/g, " ").replace(/&middot;/g, "·")
  .replace(/&(\w)(acute|grave|circ|tilde|cedil);/g, (a, c, k) => (c + ({ acute: "́", grave: "̀", circ: "̂", tilde: "̃", cedil: "̧" })[k]).normalize("NFC")).split(/\s+/).filter(Boolean);
const flat = owner0.text.replace(/\s+/g, "");
for (const f of ["terms.html", "privacy.html"]) {
  const missing = words(f).filter((x) => flat.indexOf(x.replace(/[“”]/g, '"')) === -1);
  check("every word of " + f + " is in the PDF", missing.length === 0, missing.slice(0, 10).join(" "));
}

// A subscriber.
const SENT = "I agree (test text).\n\nI agree that the subscription renews automatically every month at the price shown until I cancel. I can cancel at any time in Apex: Settings, Billing, Cancel subscription.\nI confirm that I am 18 or older and that I am signing up for a business.\nPrice: $99.00";
const add = (id, state, at, text, kind) => w.d.x("INSERT INTO billing_signups (id, kind, client_id, person_id, livemode, state, plan_key, phone_e164, language, terms_version, agreed_at, agreed_ip, agreed_device, agreed_text) VALUES (?, ?, 'client-1', ?, 1, ?, 'cleaning_month', '+14075550123', 'en', 't-1', ?, '203.0.113.9', 'SecretDevice', ?)", id, kind || "signup", "p-" + id, state, at, text);
add("s1", "done", "2026-12-01T15:00:00.000Z", SENT);
add("s2", "checkout", "2026-12-05T15:00:00.000Z", "Never paid text. Price: $1.00", "restart");
const sub = await download("owner1");
check("owner: the agreement, plan, price, renewal, cancel and refund rule", /Plan: Apex, Cleaning, monthly/.test(sub.text) && /Price: \$99\.00/.test(sub.text) && /renews automatically every month/.test(sub.text) && /Cancel subscription\./.test(sub.text) && /December 1, 2026/.test(sub.text) && /No partial refunds \(test rule\)\./.test(sub.text), sub.text.slice(0, 600));
check("owner: only an agreement that was paid, never the IP or device", !/Never paid text|203\.0\.113\.9|SecretDevice/.test(sub.text));
if (process.env.TERMS_SAMPLE) { writeFileSync(process.env.TERMS_SAMPLE, sub.bytes); }

const pt = await download("owner1", "", "pt");
check("Portuguese labels with accents", /Assinatura/.test(pt.text) && /Plano: Apex, Limpeza, mensal/.test(pt.text) && /Vers\xE3o dos termos/.test(pt.text), pt.text.slice(0, 300));

for (const who of ["seller-sam", "seller-nina"]) {
  const s = await download(who);
  check(who + ": the published documents only, never the agreement or price", s.status === 200 && /Privacy Policy/.test(s.text) && !/Price: \$|Agreed on:|Cleaning, monthly/.test(s.text), String(s.status));
}
const asked = await download("seller-sam", "&previewAs=client-1&client_id=client-1");
check("a seller cannot ask for the agreement with a parameter", asked.status === 200 && !/Price: \$/.test(asked.text));

for (const role of ["partner", "staff", "staff_finance"]) {
  let ok = true;
  try { w.d.x("UPDATE client_logins SET role = ?, seller_name = NULL WHERE username = 'seller-nina'", role); } catch (e) { ok = false; }
  if (!ok) { continue; }
  const s = await download("seller-nina");
  check(role + " login: the published documents only", s.status === 200 && !/Price: \$|Agreed on:/.test(s.text), String(s.status));
}

const preview = await download("dev", "&previewAs=client-1");
check("staff preview (read only) shows what the owner has", preview.status === 200 && /Price: \$99\.00/.test(preview.text), String(preview.status));
const asSeller = await download("dev", "&previewAs=client-1&previewSeller=Sam%20Seller");
check("staff preview of a seller: no agreement", asSeller.status === 200 && !/Price: \$/.test(asSeller.text));

check("signed out: refused", (await w.req("GET", "/api/terms/link?lang=en")).status === 401);
const forged = await w.W.default.fetch(new Request(sub.url.slice(0, -2) + (sub.url.endsWith("aa") ? "bb" : "aa")), w.env, { waitUntil() {} });
check("a changed link is refused", forged.status === 403, String(forged.status));
down = true;
const broken = await w.W.default.fetch(new Request(sub.url), w.env, { waitUntil() {} });
check("a document that cannot be read: no partial PDF", broken.status === 503, String(broken.status));

const portal = read("portal.html");
check("portal: Terms sits next to Learn in the Apex group (a waiting assessment goes between)", portal.includes('tabs: ["learn", "assigned", "terms", '));
check("portal: the section has its Download PDF button", /id="tabTerms"[\s\S]{0,900}portalTermsPdf\(\)[\s\S]{0,200}Download PDF/.test(portal));
check("portal copies match", read("www/portal.html") === portal && read("ios/App/App/public/portal.html") === portal);
