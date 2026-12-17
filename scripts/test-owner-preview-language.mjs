// The owner reads previews in the portal language; the homeowner's document
// does not change. Runs the real customer pages in a small DOM.
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import vm from "node:vm";
import { makeDocument } from "./fixtures/doc-dom.mjs";

const root = new URL("../", import.meta.url);
const read = f => readFileSync(new URL(f, root), "utf8");
let passed = 0, failed = 0;
function ok(cond, name, extra) { if (cond) { passed++; } else { failed++; console.log("FAIL " + name + (extra ? "  " + extra : "")); } }

// ── the owner's translator ──
const modPath = new URL("owner-doc-lang.js", root);
ok(existsSync(modPath), "owner-doc-lang.js exists");
function loadTranslator() {
  const window = {};
  if (existsSync(modPath)) { vm.runInNewContext(read("owner-doc-lang.js"), { window, document: makeDocument(""), MutationObserver: class { observe() {} } }); }
  return window.ApexOwnerDocLang;
}
const T = loadTranslator();

// ── run a customer page with a payload ──
async function renderPage(file, key, payload, storage) {
  const html = read(file);
  const body = html.slice(html.indexOf("<body"), html.lastIndexOf("</body>")).replace(/<script[\s\S]*?<\/script>/g, "").replace(/^<body[^>]*>/, "");
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join("\n");
  const document = makeDocument(body);
  const window = { location: { search: "?t=" + "a".repeat(48), href: "https://x/" + file, pathname: "/" + file, hash: "" }, addEventListener() {}, matchMedia: null, innerHeight: 800, scrollTo() {} };
  const ctx = { window, document, console, history: {}, Intl, Date, setTimeout, clearTimeout, setInterval() {}, clearInterval() {},
    localStorage: { getItem: k => (storage || {})[k] || null, setItem() {}, removeItem() {} },
    fetch: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ [key]: JSON.parse(JSON.stringify(payload)) }) }) };
  vm.createContext(ctx);
  vm.runInContext(script, ctx);
  window.onload ? window.onload() : vm.runInContext("load()", ctx);
  await new Promise(r => setTimeout(r, 20));
  return document;
}

const business = { name: "Total", license_numbers: ["CBC1"], payment_methods: [{ key: "check", detail: "Terms" }], late_fee_annual_pct: 18, late_fee_grace_days: 5, terms_days: 30 };
const line = { item_name: "Total", description: "Included", qty: 2, unit: "sq ft", rate_cents: 100, amount_cents: 200, line_type: "allowance" };
const estimate = { business, status: "sent", mode: "single", display_number: "EST-1", job_name: "Subtotal", customer_name: "From", issued_on: "2026-12-16", valid_until: "2027-01-16",
  terms_included: "Validity", terms_excluded: "Terms", customer_notes: "Payment schedule",
  options: [{ id: "o1", tier: "single", total_cents: 200, subtotal_cents: 200, discount_cents: 0, sections: [{ category: "Terms", lines: [line] }], schedule: [{ label: "Deposit", pct: 100, amount_cents: 200 }] }] };
const invoice = { business, number: "INV-1", status: "sent", job_name: "Due", customer_name: "Paid", issue_date: "2026-12-16", due_date: "2027-01-16", balance_cents: 200, amount_cents: 200,
  items: [{ description: "Balance", qty: 1, rate_cents: 200, amount_cents: 200 }], contract: { total_cents: 200, paid_cents: 0, remaining_cents: 0 }, payments: [], credits: [] };

const texts = (doc, sel) => doc.querySelectorAll(sel).map(e => e.textContent.trim());
const all = doc => doc.body.textContent;

// Customer output is the same on a blank phone and in the owner's Portuguese browser.
const owner = { lang: "pt", apexLang: "pt", apex_client_lang: "pt", apex_client_token: "t", apex_client_id: "c" };
for (const [file, key, payload] of [["estimate-view.html", "estimate", estimate], ["invoice-view.html", "invoice", invoice]]) {
  const blank = await renderPage(file, key, payload, {});
  const signedIn = await renderPage(file, key, payload, owner);
  ok(all(blank).includes(payload.display_number || payload.number), file + " rendered");
  ok(blank.body.innerHTML === signedIn.body.innerHTML, file + " customer output identical for an owner's browser");
}
// The customer pages and the Worker know nothing of the switch.
for (const f of ["estimate-view.html", "invoice-view.html", "contract-view.html", "change-order-view.html", "worker/index.js"]) {
  ok(!/owner-doc-lang|ApexOwnerDocLang/.test(read(f)), f + " does not load the owner translator");
}
// Byte proof against the commit this fix started from, where that history exists.
for (const f of ["estimate-view.html", "invoice-view.html", "contract-view.html", "change-order-view.html"]) {
  let was = null;
  try { was = execFileSync("git", ["show", "89fa2961:" + f], { cwd: root.pathname, stdio: ["ignore", "pipe", "ignore"] }).toString(); } catch (e) { /* shallow clone */ }
  if (was !== null && process.env.APEX_BYTE_PROOF) { ok(was === read(f), f + " byte identical to 89fa2961"); }
}

if (T) {
  let doc = await renderPage("estimate-view.html", "estimate", estimate, owner);
  T.prepare(doc);
  for (const [sel, pt] of [[".meta-left > .k", "Preparado para"], [".from > .k", "De"], [".meta-right > .title", "Orçamento"], [".adt-label", "Total do orçamento"], ["#viewTotal", "Ver detalhes"]]) {
    ok(texts(doc, sel)[0] === pt, "estimate " + sel, texts(doc, sel)[0]);
  }
  ok(JSON.stringify(texts(doc, "td.fl")) === JSON.stringify(["Data", "Válido até", "Trabalho"]), "estimate meta labels", texts(doc, "td.fl").join());
  const h2 = texts(doc, "h2");
  for (const h of ["Escopo do trabalho", "Parcelas", "Formas de pagamento aceitas", "Condições", "Aceitar este orçamento"]) { ok(h2.includes(h), "estimate heading " + h, h2.join()); }
  ok(texts(doc, "#schedule .name")[0] === "Sinal", "step name");
  // typed words stay
  ok(texts(doc, "td.fv")[2] === "Subtotal", "typed job name kept");
  ok(texts(doc, ".who")[0] === "From", "typed customer name kept");
  ok(texts(doc, ".line .name")[0] === "Total" && texts(doc, ".desc")[0] === "Included", "typed line kept");
  ok(texts(doc, ".section-title").length === 0 || texts(doc, ".section-title")[0] === "Terms", "typed category kept");
  ok(texts(doc, ".terms > p").slice(0, 3).join("|") === "Validity|Terms|Payment schedule", "typed terms kept", texts(doc, ".terms > p").join("|"));
  ok(texts(doc, ".pt-detail")[0] === "Terms", "typed payment detail kept");
  // legal wording stays
  ok(all(doc).includes("days late accrue interest at 18% per year"), "late payment wording kept");
  ok(all(doc).includes("I agree to receive, review and sign this document"), "consent wording kept");
  // read only
  const controls = doc.querySelectorAll("button, input, select, textarea");
  ok(controls.length > 3 && controls.every(c => c.id === "btnPdf" ? !c.disabled : c.disabled), "only the PDF button works");
  const before = doc.body.innerHTML; T.translate(doc);
  ok(doc.body.innerHTML === before, "translating twice changes nothing");

  doc = await renderPage("invoice-view.html", "invoice", invoice, owner);
  T.prepare(doc);
  ok(texts(doc, ".meta-right > .title")[0] === "Fatura", "invoice title");
  ok(JSON.stringify(texts(doc, "td.fl")) === JSON.stringify(["Emissão", "Vencimento", "Prazo", "Trabalho"]), "invoice meta labels", texts(doc, "td.fl").join());
  ok(texts(doc, "#balance .row > span:first-child").includes("Saldo a pagar agora"), "invoice balance label");
  ok(texts(doc, ".line .name")[0] === "Balance" && texts(doc, "td.fv")[3] === "Due" && texts(doc, ".who")[0] === "Paid", "invoice typed words kept");

  const base = "https://apex.resonateai.online/";
  ok(T.localSrc(base + "estimate-view?t=abc123") === "estimate-view.html?t=abc123", "estimate preview address");
  ok(T.localSrc(base + "contract-view?preview=ab-1") === "contract-view.html?preview=ab-1", "contract preview address");
  ok(T.localSrc(base + "portal?t=abc") === null, "other pages not taken");
}

// ── gm.js: who gets the Portuguese copy ──
const gm = read("gm.js");
const fnSrc = (gm.match(/function gmOwnerPreview\(url\) \{[\s\S]*?\n\}/) || [""])[0];
ok(!!fnSrc, "gmOwnerPreview exists");
function run(en, withModule) {
  let opened = null;
  const window = withModule ? { ApexOwnerDocLang: { localSrc: () => "estimate-view.html?t=1", attach() {} } } : {};
  const r = vm.runInNewContext(fnSrc + "; gmOwnerPreview('u')", { window, isEn: () => en, gmAppViewer: s => { opened = s; }, document: { getElementById: () => ({}) } });
  return { r, opened };
}
if (fnSrc) {
  ok(run(false, true).r === false && run(false, true).opened, "Portuguese owner gets the viewer");
  ok(run(true, true).r === true && !run(true, true).opened, "English owner unchanged");
  ok(run(false, false).r === true, "staff pages unchanged");
}
ok((gm.match(/onclick="return gmOwnerPreview\(this\.href\)/g) || []).length === 4, "all four Preview as customer buttons");
ok(/<script src="owner-doc-lang\.js\?v=\d+">/.test(read("portal.html")), "portal loads it");
ok(!read("client.html").includes("owner-doc-lang"), "staff page does not");

// ── wizard step 8 ──
const step8 = gm.slice(gm.indexOf("function gmEstWizStep8"), gm.indexOf("function gmEstWizValidate"));
function step8Html(en) {
  const ctx = {
    gmEstWiz: { mode: "single", job_name: "Job:", customer_name: "Terms", valid_until: "2027-01-16", schedule: [{ label: "Deposit", pct: "50" }, { label: "My step", pct: "50" }], terms_included: "x", terms_excluded: "y", customer_notes: "z",
      options: [{ tier: "single", discount_type: "amount", items: [{ item_name: "Subtotal", qty: "1", rate_cents: 100, line_type: "included" }] }] },
    gmDocSettings: { license_numbers: ["1"], payment_methods: { check: "" }, late_fee_annual_pct: 18 }, gmDocMessages: null, window: {}, isEn: () => en, gmT: (pt, e) => en ? e : pt,
    escHtml: s => String(s ?? ""), gmFmtPhone: s => s, clientName: "c", formatDate: s => s, localDateStr: () => "2026-12-16", gmMoney: c => "$" + c, gmIsSeller: () => false,
    gmEstWizTotals: () => ({ categories: [{ category: "", subtotal: 100 }], subtotal: 100, discount: 10, total: 90 }),
    gmStepLabel: n => en ? n : ({ Deposit: "Sinal" }[n] || n), GmLabels: { paymentMethodLabel: (k, e) => e ? "Check" : "Cheque" }, GM_EST_DEPOSIT_LAW_EN: "FLORIDA LAW"
  };
  return vm.runInNewContext(step8 + "; gmEstWizStep8()", ctx);
}
const pt = step8Html(false), en = step8Html(true);
for (const w of ["License ", "Job: Job", "Prepared for", "Valid until", "Discount", "Payment schedule", "Accepted payment methods", "<strong>Included", "Not included", "<strong>Notes", "Validity", "Accept this estimate", "Your full name", ">Check<", "Deposit <"]) {
  ok(!pt.includes(w), "step 8 PT has no '" + w + "'");
  ok(en.includes(w), "step 8 EN keeps '" + w + "'");
}
for (const w of ["Terms", "Subtotal", "FLORIDA LAW", "days late accrue interest", "I agree to sign electronically"]) { ok(pt.includes(w), "step 8 PT keeps typed or legal '" + w + "'"); }

console.log(passed + " passed, " + failed + " failed");
process.exit(failed ? 1 : 0);
