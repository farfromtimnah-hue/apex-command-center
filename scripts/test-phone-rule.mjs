// One phone rule in every copy: how a number is shown, and the digits a
// WhatsApp or call link uses. Every copy is cut out of the shipped file and
// run. No network.
//
//   node scripts/test-phone-rule.mjs
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { build, workerSrc } from "./fixtures/d1-shim.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
const root = new URL("../", import.meta.url);
const file = (f) => readFileSync(new URL(f, root), "utf8");
const BASE = "4c422a1a";
const before = (f) => execFileSync("git", ["show", BASE + ":" + f], { cwd: root.pathname, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

// "function name(" at any indent, to its matching brace.
function fn(src, name) {
  const i = src.indexOf("function " + name + "(");
  if (i < 0) { throw new Error("not found: " + name); }
  let depth = 0;
  for (let j = src.indexOf("{", i); j < src.length; j++) {
    if (src[j] === "{") { depth++; } else if (src[j] === "}") { depth--; if (!depth) { return src.slice(i, j + 1); } }
  }
  throw new Error("unclosed: " + name);
}
const load = (src, names) => { const c = vm.createContext({}); vm.runInContext(names.map((n) => fn(src, n)).join("\n"), c); return c; };
const PAGES = ["ack-view.html", "book.html", "card.html", "change-order-view.html", "contract-view.html", "estimate-view.html", "invoice-view.html", "receipt-view.html"];

function copies(read) {
  const show = {}, link = {};
  const gm = load(read("gm.js"), ["gmFmtPhone", "gmWaDigits"]);
  show["gm.js gmFmtPhone"] = gm.gmFmtPhone; link["gm.js gmWaDigits"] = gm.gmWaDigits;
  PAGES.forEach((p) => { show[p + " fmtPhone"] = load(read(p), ["fmtPhone"]).fmtPhone; });
  const w = load(read("worker/index.js"), ["contractFmtPhone", "metaFmtPhone"]);
  show["worker contractFmtPhone"] = w.contractFmtPhone;
  show["worker metaFmtPhone"] = (v) => w.metaFmtPhone(v) || "";
  const nb = load(read("native-bridge.js"), ["apexDialDigits"]);
  link["native-bridge.js apexDialDigits"] = nb.apexDialDigits;
  const cl = load(read("native-bridge.js") && read("native-bridge.js"), ["apexDialDigits"]);
  vm.runInContext(fn(read("client.html"), "leadWaDigits"), cl);
  link["client.html leadWaDigits"] = cl.leadWaDigits;
  const inv = vm.createContext({ window: {} });
  vm.runInContext(read("apex-invoice-send.js"), inv);
  link["apex-invoice-send.js waUrlFor"] = (v) => (v ? /^https:\/\/wa\.me\/(\d*)\?/.exec(inv.window.ApexInvoiceSend.waUrlFor({ client_whatsapp: v }, "x"))[1] : "");
  return { show, link };
}
const C = copies(file);

const TABLE = [
  // typed, shown, link digits
  ["11987654321", "+55 (11) 98765-4321", "5511987654321"],
  ["12987654321", "+55 (12) 98765-4321", "5512987654321"],
  ["55987654321", "+55 (55) 98765-4321", "5555987654321"],
  ["21987654321", "+55 (21) 98765-4321", "5521987654321"],
  ["+5511987654321", "+55 (11) 98765-4321", "5511987654321"],
  ["5521987654321", "+55 (21) 98765-4321", "5521987654321"],
  ["+551133334444", "+55 (11) 3333-4444", "551133334444"],
  ["+55 11 3333-4444", "+55 (11) 3333-4444", "551133334444"],
  ["18135550100", "(813) 555-0100", "18135550100"],
  ["+18135550100", "(813) 555-0100", "18135550100"],
  ["8135550100", "(813) 555-0100", "18135550100"],
  ["(813) 555-0100", "(813) 555-0100", "18135550100"],
  ["19195550100", "(919) 555-0100", "19195550100"],
  ["1133334444", "1133334444", "1133334444"],
  ["0813555010", "0813555010", "0813555010"],
  ["+442079460000", "+442079460000", "442079460000"],
  ["+8135550100", "+8135550100", "8135550100"],
  ["555-0100", "555-0100", "5550100"]
];
for (const [name, f] of Object.entries(C.show)) {
  const wrong = TABLE.filter((r) => f(r[0]) !== r[1]).map((r) => r[0] + " => " + f(r[0]));
  ok(wrong.length === 0, "shown, " + name + (wrong.length ? ": " + wrong.slice(0, 4).join("; ") : ""));
}
for (const [name, f] of Object.entries(C.link)) {
  const wrong = TABLE.filter((r) => f(r[0]) !== r[2]).map((r) => r[0] + " => " + f(r[0]));
  ok(wrong.length === 0, "link, " + name + (wrong.length ? ": " + wrong.slice(0, 4).join("; ") : ""));
}

// ── the wa.me builders in the three signed in pages ──
function waFrom(page, name, setup) {
  let opened = null;
  const c = vm.createContext(Object.assign({
    window: { open: (u) => { opened = u; return {}; } }, document: { createElement: () => ({}), getElementById: () => null },
    encodeURIComponent, APEX_APP_STORE_URL: "app", messageTemplates: null, pageNotice: () => {}, gmToast: () => {}, isEn: () => true, t: (a, b) => b, apiFetch: () => Promise.resolve({ json: () => Promise.resolve({}) }), console
  }, setup));
  vm.runInContext(fn(file("native-bridge.js"), "apexDialDigits") + "\n" + (file(page).includes("function apexPickOneNumber(") ? fn(file(page), "apexPickOneNumber") + "\n" : "") + fn(file(page), name), c);
  try { c[name](0, { disabled: false }); } catch (e) { if (opened === null) { throw e; } }
  return opened === null ? "" : /^https:\/\/wa\.me\/(\d*)/.exec(opened)[1];
}
const BUILDERS = [
  ["client.html sendLoginViaWhatsapp (salesperson)", "client.html", null],
  ["client.html ownerInviteWhatsapp", "client.html", "ownerInviteWhatsapp", (v) => ({ ownerInvite: { result: { whatsapp_digits: v, message: "m" } } })],
  ["client.html sendAppLinkViaWhatsapp", "client.html", "sendAppLinkViaWhatsapp", (v) => ({ clientData: { whatsapp: v } })],
  ["clients.html handleSendResource", "clients.html", "handleSendResource", (v) => ({ pendingResources: [{ client_whatsapp: v }], buildResourceMessage: () => "m" })],
  ["portal.html peopleSendWhatsapp", "portal.html", "peopleSendWhatsapp", (v) => ({ peopleState: { lastInvite: { whatsapp_digits: v, message: "m" } } })]
];
for (const [label, page, name, setup] of BUILDERS) {
  if (!name) { continue; }
  const got = ["11987654321", "8135550100", "+442079460000"].map((v) => waFrom(page, name, setup(v)));
  ok(got.join() === "5511987654321,18135550100,442079460000", "wa.me, " + label + " (" + got.join() + ")");
}
for (const page of ["client.html", "clients.html", "portal.html"]) {
  const s = file(page);
  ok(!/digits\.length === 10 \? "1" \+ digits/.test(s) && !/digits\.length === 10\) \{ digits = "1"/.test(s), page + " keeps no old copy of the digit rule");
}
ok((file("client.html").match(/"https:\/\/wa\.me\/" \+ digits : "https:\/\/wa\.me\/"/g) || []).length === 3 && (file("client.html").match(/var digits = apexDialDigits\(/g) || []).length === 3, "all three client.html builders use the one rule");

// ── the Worker rules that feed other services ──
const W = build(["thumbtackE164", "normalizeUsPhone"], [], {});
ok(W.thumbtackE164("8135550100") === "+18135550100" && W.thumbtackE164("+1 (813) 555-0100") === "+18135550100" && W.thumbtackE164("18135550100") === "+18135550100", "Thumbtack: United States numbers as before");
const brs = ["11987654321", "21987654321", "+5511987654321", "5511987654321", "1133334444", "+551133334444", "+442079460000"].map((v) => W.thumbtackE164(v));
ok(brs.every((v) => v === null), "Thumbtack: a Brazil or other non United States number is null (" + brs.join() + ")");
const n = (v) => W.normalizeUsPhone(v);
ok(n("11987654321") === "5511987654321" && n("21987654321") === "5521987654321" && n("(11) 98765-4321") === "5511987654321", "normalizeUsPhone: a Brazil mobile typed without 55 comes back as 55 plus the 11 digits (" + n("11987654321") + ", " + n("21987654321") + ")");
ok(n("8135550100") === "18135550100" && n("18135550100") === "18135550100" && n("+1 813 555 0100") === "18135550100" && n("5511987654321") === "5511987654321" && n("551133334444") === "551133334444", "normalizeUsPhone: what it accepted before is unchanged");
ok(n("") === null && n("12345") === null && n("442079460000") === null && n("11111111111") === "11111111111" && n("1133334444") === "11133334444", "normalizeUsPhone: nothing else about what it accepts changed");
const OLD = build(["normalizeUsPhone", "thumbtackE164"], [], {}, before("worker/index.js"));

const abc = build(["abcOrderInput", "abcText", "abcValidDate"], ["DEFAULT_ORIGIN", "ABC", "ABC_ITEM_RE", "ABC_UOM_RE"], {});
const SERVICE = /delivery_services: \[\s*"([^"]+)"/.exec(workerSrc)[1];
function order(phone) {
  const b = { order_ref: "A1", ship_to: "s", branch: "b", delivery_service: SERVICE, job_name: "J", address: { line1: "1 A", city: "Tampa", state: "FL", postal: "33602" }, contact: { name: "Ana", email: "a@b.co", phone: phone }, lines: [{ item_number: "ABC123", description: "d", quantity: 1, uom: "EA", unit_price: 1 }] };
  const o = abc.abcOrderInput(b, { ship_to_number: "s", branch_number: "b" }, {});
  return o ? o.contact.phone : null;
}
ok(order("8135550100") === "8135550100" && order("18135550100") === "8135550100" && order("+1 813 555 0100") === "8135550100", "ABC order contact: United States numbers as before");
ok(order("11987654321") === null, "ABC order contact: a Brazil mobile is never cut down to ten digits (" + order("11987654321") + ")");

// ── United States output is unchanged for the numbers already in the tests ──
const seen = new Set();
for (const f of ["scripts/test-meta-lead-ads.mjs", "scripts/test-thumbtack-connect.mjs", "scripts/test-estimate-contract-flow.mjs", "scripts/test-whatsapp-channel.mjs", "scripts/test-passkey-login.mjs", "scripts/test-apex-club.mjs", "scripts/test-abc-order-draft.mjs", "scripts/test-lead-contact-buttons.mjs", "scripts/test-gm-lead-redesign.mjs", "scripts/fixtures/flow-world.mjs", "scripts/fixtures/contract-compose-harness.mjs", "scripts/fixtures/abc-world.mjs"]) {
  (file(f).match(/\+?1?[ (.-]{0,2}\(?[2-9][0-8]\d\)?[ .-]?\d{3}[ .-]?\d{4}(?!\d)/g) || []).forEach((m) => {
    const d = m.replace(/\D/g, "");
    if (d.length === 10 ? /^[2-9][0-8]/.test(d) : (d.length === 11 && /^1[2-9][0-8]/.test(d))) { seen.add(m.trim().replace(/^[).-]+/, "")); }
  });
}
let OC = null;
{
  const show = {}, link = {};
  const gm = load(before("gm.js"), ["gmFmtPhone", "gmWaDigits"]);
  const wk = load(before("worker/index.js"), ["contractFmtPhone", "metaFmtPhone"]);
  OC = { gm: gm, wk: wk };
}
const diffs = [];
seen.forEach((v) => {
  const strict = v.replace(/^\+(?!1)/, "");
  if (C.show["gm.js gmFmtPhone"](strict) !== OC.gm.gmFmtPhone(strict)) { diffs.push("gmFmtPhone " + strict); }
  if (C.link["gm.js gmWaDigits"](strict) !== OC.gm.gmWaDigits(strict)) { diffs.push("gmWaDigits " + strict); }
  if (C.show["worker contractFmtPhone"](strict) !== OC.wk.contractFmtPhone(strict)) { diffs.push("contractFmtPhone " + strict); }
  if (W.normalizeUsPhone(strict) !== OLD.normalizeUsPhone(strict)) { diffs.push("normalizeUsPhone " + strict); }
  if (W.thumbtackE164(strict) !== OLD.thumbtackE164(strict)) { diffs.push("thumbtackE164 " + strict); }
});
ok(seen.size > 15 && diffs.length === 0, "United States output is unchanged for the " + seen.size + " United States numbers in the existing test fixtures" + (diffs.length ? ": " + diffs.slice(0, 5).join("; ") : ""));

for (const f of PAGES.concat(["gm.js", "native-bridge.js", "client.html", "clients.html", "portal.html", "apex-invoice-send.js"])) {
  ok(file(f) === file("ios/App/App/public/" + f), "the iOS copy of " + f + " carries the same code");
}
console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
