// Lead card redesign, phase 5: review requests (Google and Thumbtack) on the Closed card and on the project. Runs the real
// lead-card.js and lead-card-reviews.js in a sandbox. Proves: the buttons and where they show, the exact links and recipient, the
// request that is written (and when), the "Review requested 10/05/2026 by Maria" line, success only after the server answers, and that
// nothing about the buttons or the message reads an objection, a sentiment or a rating (FTC 16 CFR Part 465, Google policy).
//
//   node scripts/test-lead-card-reviews.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const read = (f) => readFileSync(new URL(f, root), "utf8");
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + " got " + JSON.stringify(actual)));
};
const has = (label, hay, needle) => t(label, String(hay).includes(needle), true);
const hasNot = (label, hay, needle) => t(label, String(hay).includes(needle), false);
function deferred() { let res, rej; const p = new Promise((a, b) => { res = a; rej = b; }); return { p, res, rej }; }
const tick = () => new Promise((r) => setTimeout(r, 0));

function load(opts) {
  opts = opts || {};
  const log = { api: [], toasts: [], sheets: [], outreach: [], renders: 0 };
  const els = {};
  const ctx = {
    console: { log: console.log, error: () => {} }, Date, Math, JSON, Object, Array, String, Number, RegExp, parseInt, parseFloat, isNaN, encodeURIComponent, Promise,
    setTimeout, clearTimeout, navigator: { userAgent: "Mozilla/5.0 (Linux; Android 14)" },
    document: { documentElement: { classList: { contains: (c) => c === "portal-ui" } }, querySelector: (q) => els[q] || null, getElementById: (id) => els[id] || null, createElement: () => ({ classList: { add() {} }, setAttribute() {} }) },
    location: { search: "" }, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    isEn: () => opts.en !== false,
    escHtml: (s) => String(s === null || s === undefined ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    formatDate: (s) => s, formatDateUTC: (s) => { const m = String(s).match(/^(\d{4})-(\d\d)-(\d\d)/); return m ? m[2] + "/" + m[3] + "/" + m[1] : s; },
    fmtNum: (n) => String(n), gmStageLabel: (k) => k, gmStatusLabel: (s) => s, gmObjectionLabel: (k) => k,
    gmIcon: (n) => "<svg data-i=\"" + n + "\"></svg>", gmWaDigits: (tel) => { const d = String(tel || "").replace(/\D/g, ""); return d.length === 10 ? "1" + d : d; },
    gmIsSeller: () => !!opts.seller, gmApi: (path, o) => { log.api.push([path, (o && o.method) || "GET", o && o.body]); return opts.apiReply ? opts.apiReply(path, o) : Promise.resolve({}); },
    gmToast: (m) => log.toasts.push(m), gmSheetOpen: (title, html) => { log.sheets.push({ title, html }); }, gmSheetClose: () => {},
    gmRenderLeadSheet: () => { log.renders++; }, gmOpenJob: (i) => { log.openedJob = i; },
    gmLogOutreach: (m, who) => log.outreach.push([m, who]), gmDetailLead: null, gmLeadsData: { leads: [] }, gmJobsData: { jobs: [] },
    gmLeadById: (id) => opts.leadById && opts.leadById[id] || null, gmReviewData: {}, gmLeadFieldDefs: () => [],
    gmReviewOpenSettings: () => { log.openedSettings = true; }, gmBkLeadState: {}, gmSheetKind: "", gmSheetRow: null, clientId: "c1"
  };
  ctx.window = ctx; ctx.__els = els; ctx.__log = log;
  vm.createContext(ctx);
  vm.runInContext("function gmT(pt, en) { return isEn() ? en : pt; }", ctx);
  vm.runInContext(read("text-templates.js"), ctx);
  vm.runInContext(read("lead-card.js"), ctx);
  vm.runInContext(read("lead-card-reviews.js"), ctx);
  ctx.gmLcPreviewOn = true;
  return ctx;
}

const lead = (o) => Object.assign({ id: "L1", cliente: "Camila Lima", telefone: "(813) 555-0142", estagio: "fechado", servico: "Roof", origem: "Thumbtack" }, o);
const payload = (o) => Object.assign({
  has_link: true, link: "https://g.page/r/abc/review", message: "Hi Camila, thank you for choosing Test Co. Would you share your experience in a Google review? It takes about a minute: https://g.page/r/abc/review",
  phone: "(813) 555-0142", language: "en", business_name: "Test Co", last: null,
  thumbtack: { has_link: true, link: "https://www.thumbtack.com/test-review-link", message: "Hi Camila, thank you for choosing Test Co. Would you share your experience in a review on Thumbtack? It takes about a minute: https://www.thumbtack.com/test-review-link" }
}, o);

// ── 1. the buttons ────────────────────────────────────────────────────────────────────
{
  const c = load();
  const need = c.gmLcNeedsBuild({ version: 1, tokens: {}, conditions: {}, stages: {} }, "fechado", lead(), c.gmLcSignalsFor("L1"), { who: "primary" });
  t("an unknown stage file shows no review button (nothing to press)", need.hero.button, "");
  const src = read("lead-card.js");
  has("the Closed hero's main button runs the Google review press", src, "gmLcReviewPress('google')");
  has("the Thumbtack button is shown only when the lead has a thumbtack_review_link", src, "gmLcHas(lead.thumbtack_review_link)");
}

// ── 2. the Closed card line ───────────────────────────────────────────────────────────────
{
  const c = load();
  c.gmDetailLead = lead({});
  c.gmLcRv.L1 = { state: "ready", d: payload({ last: { requested_at: "2026-10-05 14:00:00", requested_by: "Maria", channel: "sms" } }) };
  t("the line reads Review requested 10/05/2026 by Maria", c.gmLcReviewSlotHtml(lead({})).replace(/<[^>]+>/g, ""), "Review requested 10/05/2026 by Maria");
  c.gmLcRv.L1 = { state: "ready", d: payload({ last: null }) };
  has("nothing asked yet says so", c.gmLcReviewSlotHtml(lead({})), "No review request yet");
  c.gmLcRv.L1 = { state: "loading", d: null };
  has("loading", c.gmLcReviewSlotHtml(lead({})), "Checking");
  c.gmLcRv.L1 = { state: "error", d: null };
  has("error offers Try again", c.gmLcReviewSlotHtml(lead({})), "Try again");
  t("not on a lead that is not Closed (never on an estimate)", c.gmLcReviewSlotHtml(lead({ estagio: "estimate_enviado" })), "");
  const pt = load({ en: false }); pt.gmLcRv.L1 = { state: "ready", d: payload({ last: { requested_at: "2026-10-05 14:00:00", requested_by: "Maria" } }) };
  t("Portuguese line with the same US date", pt.gmLcReviewSlotHtml(lead({})).replace(/<[^>]+>/g, ""), "Avaliação pedida em 10/05/2026 por Maria");
}

// ── 3. the sheet: links, recipient, nothing before the server answers ──────────────────────
{
  const d = deferred();
  const c = load({ apiReply: (path) => (path === "leads/L1/review-request" ? d.p : Promise.resolve({})) });
  c.gmDetailLead = lead({});
  c.gmLcReviewPress("thumbtack");
  has("while it loads the sheet says loading", c.__log.sheets.at(-1).html, "Loading");
  t("the press reads the lead's review request", c.__log.api[0].slice(0, 2), ["leads/L1/review-request", "GET"]);
  d.res(payload());
  await tick(); await tick();
  const html = c.__log.sheets.at(-1).html;
  const msg = payload().thumbtack.message;
  has("Thumbtack sheet: title", c.__log.sheets.at(-1).title, "Ask for a Thumbtack review");
  has("Thumbtack sheet: the message is the Thumbtack one", html, "review on Thumbtack");
  has("Thumbtack sheet: Text link goes to her number with the text", html, 'href="sms:8135550142?body=' + encodeURIComponent(msg) + '"');
  has("Thumbtack sheet: WhatsApp link goes to her number with the text", html, 'href="https://wa.me/18135550142?text=' + encodeURIComponent(msg) + '"');
  hasNot("Thumbtack sheet: never offers the Google message", html, "Google review");
  t("nothing is written until a button is pressed", c.__log.api.length, 1);
  const post = deferred();
  c.gmApi = (path, o) => { c.__log.api.push([path, (o && o.method) || "GET", o && o.body]); return post.p; };
  vm.runInContext("gmApi = this.gmApi", c);
  c.gmLcReviewSent("text");
  const p = c.__log.api.at(-1);
  t("a press POSTs the channel and the target to the lead route", [p[0], p[1], p[2]], ["leads/L1/review-request", "POST", { channel: "sms", target: "thumbtack" }]);
  t("a press writes a Text message contact row for the person", c.__log.outreach[0], ["Text message", ""]);
  t("the line does not change before the server answers", c.__log.toasts.length, 0);
  post.res(Object.assign(payload(), { logged: true, last: { requested_at: "2026-12-20 18:00:00", requested_by: "Maria" } }));
  await tick(); await tick();
  t("after the answer the Closed card line has the new date", c.gmLcRv.L1.d.last.requested_by, "Maria");
}
{
  const c = load({ apiReply: () => Promise.resolve(payload({ has_link: true })) });
  c.gmDetailLead = lead({});
  c.gmLcReviewPress("google");
  await tick(); await tick();
  const html = c.__log.sheets.at(-1).html;
  has("Google sheet: title", c.__log.sheets.at(-1).title, "Ask for a Google review");
  has("Google sheet: the Google message", html, "Google review");
  has("Google sheet: WhatsApp link", html, "https://wa.me/18135550142?text=");
  c.gmLcReviewSent("whatsapp");
  t("WhatsApp press: POST body", c.__log.api.at(-1)[2], { channel: "whatsapp", target: "google" });
  t("WhatsApp press: contact row", c.__log.outreach[0], ["WhatsApp", ""]);
}
{
  // a couple: the second person is selected
  const c = load({ apiReply: () => Promise.resolve(payload()) });
  const cp = lead({ is_couple: 1, spouse_name: "Marcos", spouse_phone: "(813) 555-0199", default_contact: "primary" });
  c.gmDetailLead = cp; c.gmLcSelLead = "L1"; c.gmLcSel = "spouse";
  c.gmLcReviewPress("google"); await tick(); await tick();
  const html = c.__log.sheets.at(-1).html;
  has("couple, Marcos selected: goes to his number", html, 'href="sms:8135550199?body=');
  has("couple, Marcos selected: the greeting names him", html, encodeURIComponent("Hi Marcos, thank you"));
  c.gmLcReviewSent("text");
  t("couple: the contact row names him", c.__log.outreach[0], ["Text message", "Marcos"]);
}

// ── 4. no link, errors ───────────────────────────────────────────────────────────────────
{
  const c = load({ apiReply: () => Promise.resolve(payload({ has_link: false, link: null, message: null, phone: null })) });
  c.gmDetailLead = lead({});
  c.gmLcReviewPress("google"); await tick(); await tick();
  has("owner, no Google link: asks to add it first", c.__log.sheets.at(-1).html, "Add your Google review link first");
  hasNot("no link: no send buttons", c.__log.sheets.at(-1).html, "wa.me");
  t("no link: nothing is written", c.__log.api.filter((x) => x[1] === "POST").length, 0);
  const s = load({ seller: true, apiReply: () => Promise.resolve(payload({ has_link: false, link: null, message: null })) });
  s.gmDetailLead = lead({}); s.gmLcReviewPress("google"); await tick(); await tick();
  has("seller, no Google link: says the owner has not added it", s.__log.sheets.at(-1).html, "owner has not added");
  hasNot("seller: no way to the settings", s.__log.sheets.at(-1).html, "gmReviewOpenSettings");
  const n = load({ apiReply: () => Promise.resolve(payload({ thumbtack: { has_link: false, link: null, message: null } })) });
  n.gmDetailLead = lead({}); n.gmLcReviewPress("thumbtack"); await tick(); await tick();
  has("no Thumbtack link: says so and offers nothing to send", n.__log.sheets.at(-1).html, "no Thumbtack review link");
  const e = load({ apiReply: () => Promise.reject(new Error("boom")) });
  e.gmDetailLead = lead({}); e.gmLcReviewPress("google"); await tick(); await tick();
  has("server error: the sheet says so and offers Try again", e.__log.sheets.at(-1).html, "Try again");
  const x = load({ apiReply: (p, o) => (o && o.method === "POST" ? Promise.reject(new Error("down")) : Promise.resolve(payload())) });
  x.gmDetailLead = lead({}); x.gmLcReviewPress("google"); await tick(); await tick();
  x.gmLcReviewSent("text"); await tick(); await tick();
  has("a failed record says it was not recorded and never claims it was", x.__log.sheets.at(-1).html, "could not be recorded");
}

// ── 5. the project ───────────────────────────────────────────────────────────────────────
{
  const c = load({ leadById: { L1: lead({}) } });
  c.gmReviewData.J1 = payload({ last: { requested_at: "2026-10-05 14:00:00", requested_by: "Maria" } });
  const html = c.gmLcTtProjectHtml("J1");
  has("project: the Thumbtack button shows when the project's lead has a link", html, "Ask for a Thumbtack review");
  has("project: it opens the project sheet", html, "gmLcTtProjectOpen('J1')");
  c.gmReviewData.J2 = payload({ thumbtack: { has_link: false, link: null, message: null } });
  t("project: no Thumbtack link means no button", c.gmLcTtProjectHtml("J2"), "");
  t("project: data not loaded yet means no button", c.gmLcTtProjectHtml("J3"), "");
  c.gmJobsData = { jobs: [{ id: "J1", lead_id: "L1" }] };
  c.gmLcTtProjectOpen("J1");
  const sh = c.__log.sheets.at(-1).html;
  has("project sheet: Thumbtack message", sh, "review on Thumbtack");
  has("project sheet: link to the customer's number", sh, 'href="sms:8135550142?body=');
  c.gmLcReviewSent("whatsapp");
  t("project press writes by project: POST to the project route", c.__log.api.at(-1), ["jobs/J1/review-request", "POST", { channel: "whatsapp", target: "thumbtack" }]);
  t("project press does not write a lead contact row", c.__log.outreach.length, 0);
}

// ── 6. neutral for every customer ─────────────────────────────────────────────────────────
{
  const objections = [{ id: "c1", objection: "too_expensive", logged_at: "2026-12-01 10:00:00" }];
  const a = load(), b = load();
  b.gmLcSignalsFor("L1").contacts = objections; b.gmLcSignalsFor("L1").loaded.contacts = true;
  [a, b].forEach((c) => { c.gmDetailLead = lead({}); c.gmLcRv.L1 = { state: "ready", d: payload() }; });
  t("the Closed card review line is the same with an objection logged", a.gmLcReviewSlotHtml(lead({})), b.gmLcReviewSlotHtml(lead({})));
  const heroA = a.gmLcHeroButtonHtml(lead({}), { title: "t", sentence: "s", button: "Ask for a Google review", action: "review" });
  const heroB = b.gmLcHeroButtonHtml(lead({}), { title: "t", sentence: "s", button: "Ask for a Google review", action: "review" });
  t("the hero review button is the same with an objection logged", heroA, heroB);
  const lost = lead({ lost_reason: "price", estagio: "fechado", valor: 100, observacao: "unhappy and angry", rating: 1, sentiment: "negative" });
  t("the sheet is the same for a lead with a negative note, a rating and a sentiment field", a.gmLcReviewSheetHtml({ kind: "lead", id: "L1", target: "google", d: payload(), lead, who: "primary" }), b.gmLcReviewSheetHtml({ kind: "lead", id: "L1", target: "google", d: payload(), lead: lost, who: "primary" }));
  const mod = read("lead-card-reviews.js").replace(/\/\/.*$/gm, "");
  hasNot("the review code never reads an objection", mod, "objection");
  hasNot("the review code never reads a sentiment", mod, "sentiment");
  hasNot("the review code never reads a rating", mod, "rating");
  hasNot("the review code never reads a lost reason or a note", mod, "lost_reason");
  hasNot("the review code never reads job notes", mod, "observacao");
  hasNot("no incentive word in the review code", mod, "discount");
  // the Worker side: the payload and both message builders
  const w = read("worker/index.js");
  const slice = (start, end) => { const i = w.indexOf(start); const j = w.indexOf(end, i); return w.slice(i, j); };
  const server = slice("function gmReviewMessage(", "// Does gm_doc_settings have the column yet?") + slice("async function gmReviewPayload(", "// GET /api/clients/:id/gm/jobs/:jobId/review-request") +
    slice("async function handleGetGmLeadReviewRequest(", "async function gmPartnerByCardToken(");
  ["objection", "sentiment", "rating", "lost_reason", "discount", "free ", "gift", "reward", "% off"].forEach((word) => hasNot("the Worker review code never uses '" + word.trim() + "'", server.toLowerCase(), word));
}

console.log(fails ? "\n" + fails + " check(s) failed" : "\nall checks passed");
process.exit(fails ? 1 : 0);
