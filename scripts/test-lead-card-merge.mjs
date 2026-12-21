// Lead card redesign, phase 4: duplicates, past work, merge and unmerge on the new card. Runs the real text-templates.js, lead-card.js
// and lead-card-merge.js in a sandbox: the banner, the past work strip, who can be picked, what the confirm page promises, that success
// shows only after the server answers, the result with left behind notes and conflicts, Undo (right after and from the survivor),
// same customer, not a duplicate, and the seller view.
//
//   node scripts/test-lead-card-merge.mjs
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

// A promise the test settles by hand, so "nothing shows before the server answers" can be checked.
function deferred() { let res, rej; const p = new Promise((a, b) => { res = a; rej = b; }); return { p, res, rej }; }
const tick = () => new Promise((r) => setTimeout(r, 0));

function load(opts) {
  opts = opts || {};
  const log = { api: [], toasts: [], sheets: [], renders: 0, crm: 0 };
  const els = {};
  const ctx = {
    console: { log: console.log, error: () => {} }, Date, Math, JSON, Object, Array, String, Number, RegExp, parseInt, parseFloat, isNaN, encodeURIComponent, Promise,
    setTimeout, clearTimeout, navigator: { userAgent: "Mozilla/5.0 (Linux; Android 14)" },
    document: { documentElement: { classList: { contains: (c) => c === "portal-ui" } }, querySelector: (q) => els[q] || null, getElementById: (id) => els[id] || null, createElement: () => ({ classList: { add() {} }, setAttribute() {} }) },
    location: { search: "" }, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    isEn: () => opts.en !== false,
    escHtml: (s) => String(s === null || s === undefined ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    formatDate: (s) => { const m = String(s).match(/^(\d{4})-(\d\d)-(\d\d)/); return m ? m[2] + "/" + m[3] + "/" + m[1] : s; },
    formatDateUTC: (s) => { const m = String(s).match(/^(\d{4})-(\d\d)-(\d\d)/); return m ? m[2] + "/" + m[3] + "/" + m[1] : s; },
    fmtNum: (n, k) => (k === "currency" ? "$" + Number(n).toFixed(2) : String(n)),
    gmStageLabel: (k) => ({ novo_lead: "New Lead", contato_feito: "Contacted", fechado: "Closed", perdido: "Lost", follow_up: "Follow-up" }[k] || k),
    gmStatusLabel: (s) => s, gmIcon: (n) => "<svg data-i=\"" + n + "\"></svg>", gmWaDigits: (x) => String(x || "").replace(/\D/g, ""),
    gmIsSeller: () => !!opts.seller, gmSellerDisplayName: () => (opts.seller ? "Maria" : ""),
    gmApi: (path, o) => { log.api.push([path, (o && o.method) || "GET", o && o.body]); return opts.apiReply ? opts.apiReply(path, o) : Promise.resolve({}); },
    gmToast: (m) => log.toasts.push(m),
    gmSheetOpen: (title, html, key) => { log.sheets.push({ title, html, key }); }, gmSheetClose: () => {},
    gmRenderLeadSheet: () => { log.renders++; }, gmRenderCrm: () => { log.crm++; },
    gmOpenLeadById: (id) => { log.openedLead = id; }, gmOpenJobById: (id) => { log.openedJob = id; },
    gmLeadsData: opts.leads ? { leads: opts.leads } : { leads: [] },
    gmDetailLead: null, gmLeadFieldDefs: () => [{ key: "origem" }, { key: "valor" }], gmBkLeadState: {}, gmLogOutreach: () => {}, gmSheetRowHtml: (i, l, v) => "<row>" + l + v + "</row>",
    clientId: "c1"
  };
  ctx.window = ctx;
  els.gmCrmBody = {};
  ctx.__els = els; ctx.__log = log;
  vm.createContext(ctx);
  vm.runInContext("function gmT(pt, en) { return isEn() ? en : pt; }", ctx);
  vm.runInContext(read("text-templates.js"), ctx);
  vm.runInContext(read("lead-card.js"), ctx);
  vm.runInContext(read("lead-card-merge.js"), ctx);
  ctx.gmLcPreviewOn = true;
  return ctx;
}

const mk = (o) => Object.assign({ id: "L1", cliente: "Camila Lima", telefone: "(813) 555-0142", email: "camila@example.test", estagio: "contato_feito", origem: "Thumbtack", vendedor: "Maria" }, o);
const me = mk({});
const dupMeta = { id: "L2", name: "Camila Lima", stage: "novo_lead", value: null, date: "2026-12-17", source: "Meta", sources: ["Meta"], match: "phone" };

// ── 1. the banner ─────────────────────────────────────────────────────────────────────
{
  const c = load();
  c.gmLcRel.L1 = { state: "ready", duplicates: [dupMeta], past_work: [] };
  const html = c.gmLcBannerHtml(me);
  has("banner: title", html, "May be the same lead");
  has("banner: says who, the source, the date and what matched", html, "Camila Lima, a Meta lead from 12/17/2026, has the same phone number.");
  has("banner: Same job, merge button", html, "Same job, merge");
  has("banner: New job, same customer button", html, "New job, same customer");
  has("banner: a way to say it is not a duplicate", html, "Not the same lead");
  has("banner: Same job opens the page confirm, not a browser pop-up", html, "gmLcMergePick('L2')");
  hasNot("banner: no browser pop-ups", html, "confirm(");
  c.gmLcRel.L1 = { state: "ready", duplicates: [Object.assign({}, dupMeta, { match: "email" })], past_work: [] };
  has("banner: an email match says the same email", c.gmLcBannerHtml(me), "has the same email.");
  const pt = load({ en: false });
  pt.gmLcRel.L1 = { state: "ready", duplicates: [dupMeta], past_work: [] };
  has("banner: Portuguese title with accents", pt.gmLcBannerHtml(me), "Pode ser o mesmo lead");
  has("banner: Portuguese buttons", pt.gmLcBannerHtml(me), "Mesmo trabalho, unir");
  c.gmLcRel.L1 = { state: "ready", duplicates: [], past_work: [] };
  t("empty: no duplicates means no banner at all", c.gmLcBannerHtml(me), "");
  c.gmLcRel.L1 = { state: "loading", duplicates: [], past_work: [] };
  has("loading: a quiet checking line", c.gmLcBannerHtml(me), "Checking for the same customer");
  c.gmLcRel.L1 = { state: "error", duplicates: [], past_work: [] };
  has("error: says it could not check and offers Try again", c.gmLcBannerHtml(me), "Try again");
  c.gmLcRel.L1 = { state: "ready", duplicates: [1, 2, 3, 4, 5].map((n) => Object.assign({}, dupMeta, { id: "D" + n })), past_work: [] };
  t("five duplicates: at most three banners and a count of the rest", [(c.gmLcBannerHtml(me).match(/Same job, merge/g) || []).length, c.gmLcBannerHtml(me).includes("2 more")], [3, true]);
}

// ── 2. past work ──────────────────────────────────────────────────────────────────────
{
  const c = load();
  const old = { id: "P1", name: "Camila Lima", stage: "fechado", value: 9800, date: "2024-03-02", source: "Meta", sources: ["Meta"], closed_at: "2024-03-20 15:00:00", project_id: "J1", project_name: "Pool plaster repair" };
  const old2 = { id: "P2", name: "Camila Lima", stage: "fechado", value: 1450, date: "2022-08-05", source: "Meta", sources: ["Meta"], closed_at: "2022-08-30 15:00:00", project_id: null, project_name: null };
  c.gmLcRel.L1 = { state: "ready", duplicates: [], past_work: [old, old2] };
  const html = c.gmLcPastWorkHtml(me);
  has("past work: the strip title", html, "Past work with this customer");
  has("past work: the project name, value and closing date", html, "Pool plaster repair");
  has("past work: money in US format", html, "$9800.00");
  has("past work: a date in MM/DD/YYYY", html, "03/20/2024");
  has("past work: a closed lead with a project opens the project", html, "gmLcPastOpen('P1')");
  c.gmDetailLead = me;
  c.gmLcPastOpen("P1"); t("tapping it opens the project", c.__log.openedJob, "J1");
  c.gmLcPastOpen("P2"); t("tapping one with no project opens the lead", c.__log.openedLead, "P2");
  c.gmLcRel.L1 = { state: "ready", duplicates: [], past_work: [] };
  t("no past work: nothing is drawn", c.gmLcPastWorkHtml(me), "");
  c.gmLcRel.L1 = { state: "loading", duplicates: [], past_work: [] };
  t("past work while loading: nothing (the banner line says it is checking)", c.gmLcPastWorkHtml(me), "");
}

// ── 3. who can be picked ──────────────────────────────────────────────────────────────
{
  const leads = [me,
    mk({ id: "L2", cliente: "Camila L.", telefone: "813 555 0142", email: "other@example.test", origem: "Meta", estagio: "novo_lead" }),
    mk({ id: "L3", cliente: "Zed Zoe", telefone: "(305) 555-0100", email: "zed@example.test", estagio: "novo_lead", vendedor: "Other" }),
    mk({ id: "L4", cliente: "Done Deal", estagio: "fechado" }),
    mk({ id: "L5", cliente: "Gone Away", estagio: "perdido" }),
    mk({ id: "L6", cliente: "Hidden Copy", merged_into_lead_id: "L2" }),
    mk({ id: "L7", cliente: "Aaron Able", telefone: "(305) 555-0111", email: "aaron@example.test", estagio: "follow_up", vendedor: "Maria" })];
  const c = load({ leads });
  t("owner: every other live lead, matches first, then by name", c.gmLcMergeCandidates(me, leads, {}).map((x) => x.id), ["L2", "L7", "L3"]);
  t("never the lead itself, a closed or lost one, or a merged copy", c.gmLcMergeCandidates(me, leads, {}).some((x) => ["L1", "L4", "L5", "L6"].includes(x.id)), false);
  t("search by name", c.gmLcMergeCandidates(me, leads, { query: "aaron" }).map((x) => x.id), ["L7"]);
  t("search by phone digits", c.gmLcMergeCandidates(me, leads, { query: "305555" }).map((x) => x.id), ["L7", "L3"]);
  t("a seller is offered only leads they own", c.gmLcMergeCandidates(me, leads, { seller: "Maria" }).map((x) => x.id), ["L2", "L7"]);
  const s = load({ leads, seller: true });
  c.gmLcRel.L1 = { state: "ready", duplicates: [], past_work: [] };
  s.gmDetailLead = me; s.gmLcMergeOpen();
  const sheet = s.__log.sheets.at(-1).html;
  has("seller: the picker lists their own lead", sheet, "Camila L.");
  hasNot("seller: the picker never lists someone else's lead", sheet, "Zed Zoe");
  const none = load({ leads: [me] }); none.gmDetailLead = me; none.gmLcMergeOpen();
  has("empty: no other lead to pick says so", none.__log.sheets.at(-1).html, "No other live lead to merge with");
}

// ── 4. the confirm page says what will be kept ───────────────────────────────────────────
const other = mk({ id: "L2", cliente: "Camila Lima", telefone: "(813) 555-0199", origem: "Meta", estagio: "novo_lead", email: "c2@example.test" });
{
  const c = load({ leads: [me, other] });
  c.gmDetailLead = me;
  c.gmLcMergePick("L2");
  const html = c.__log.sheets.at(-1).html;
  has("confirm: this lead stays and the other is hidden, not deleted", html, "stays");
  has("confirm: both sources are kept", html, "Thumbtack and Meta");
  has("confirm: both phone numbers are kept", html, "Both phone numbers are kept");
  has("confirm: newest value wins, old one goes to History", html, "newest");
  has("confirm: History", html, "History");
  has("confirm: you can undo", html, "undo");
  has("confirm: a Merge button that runs the merge", html, "gmLcMergeRun()");
  has("confirm: a Back button", html, "Back");
  const same = load({ leads: [me, mk({ id: "L2", origem: "Thumbtack" })] }); same.gmDetailLead = me; same.gmLcMergePick("L2");
  has("confirm: the same phone says so", same.__log.sheets.at(-1).html, "Same phone number");
  hasNot("confirm: one source stays one source, no 'and'", same.__log.sheets.at(-1).html, "Thumbtack and Thumbtack");
  const nosrc = load({ leads: [mk({ id: "L1", origem: "", sources_json: null }), mk({ id: "L3", origem: "", sources_json: null })] });
  nosrc.gmDetailLead = nosrc.gmLeadsData.leads[0]; nosrc.gmLcMergePick("L3");
  hasNot("confirm: two leads with no source show no empty Sources line", nosrc.__log.sheets.at(-1).html, "Sources:");
  has("confirm: ...but the other lines are still there", nosrc.__log.sheets.at(-1).html, "stays");
  has("confirm: a lead with a source still shows the Sources line", html, "Sources: ");
}

// ── 5. the merge: success only after the server answers ──────────────────────────────────
{
  const d = deferred();
  const after = [Object.assign({}, me, { sources_json: JSON.stringify(["Thumbtack", "Meta"]) })];
  let reload = 0;
  const c = load({ leads: [me, other], apiReply: (path) => {
    if (path === "leads/L1/merge") { return d.p; }
    if (path === "leads") { reload++; return Promise.resolve({ leads: after }); }
    if (/events/.test(path)) { return Promise.resolve({ events: [] }); }
    return Promise.resolve({});
  } });
  c.gmDetailLead = me;
  c.gmLcMergePick("L2");
  const before = c.__log.sheets.length;
  c.gmLcMergeRun();
  const post = c.__log.api.find((x) => x[0] === "leads/L1/merge");
  t("merge: POSTs to the lead in the URL with the other lead's id", [post[1], post[2]], ["POST", { other_lead_id: "L2" }]);
  t("merge: nothing says merged while the server has not answered", [c.__log.toasts.length, c.__log.sheets.slice(before).some((x) => /Merged with/.test(x.html))], [0, false]);
  has("merge: while it waits the button says Merging", c.__log.sheets.at(-1).html, "Merging");
  c.gmLcMergeRun();
  t("merge: a second press while waiting does not send a second request", c.__log.api.filter((x) => x[0] === "leads/L1/merge").length, 1);
  d.res({ merged: true, survivor_id: "L1", merged_id: "L2", moved: { gm_estimates: 2, gm_lead_contacts: 5, gm_lead_files: 1 }, left_behind: [{ table: "gm_jobs", reason: "survivor_has_one" }], conflicts: ["email", "servico"], lead: after[0] });
  await tick(); await tick(); await tick();
  const res = c.__log.sheets.at(-1).html;
  has("result: says merged", res, "Merged with Camila Lima");
  has("result: what moved", res, "Estimates: 2");
  has("result: contacts moved", res, "Contacts: 5");
  has("result: what was left on the hidden copy, with the reason", res, "Project");
  has("result: the left behind reason", res, "already has one");
  has("result: older values kept in History, by field name", res, "Email");
  has("result: Undo right after merging", res, "gmLcUndoRun('L1', 'L2')");
  has("result: a Done button", res, "Done");
  t("the lead list was read again so the hidden copy leaves every view", [reload, c.__log.crm >= 1], [1, true]);
  t("the open lead is the refreshed survivor", c.gmDetailLead.sources_json, JSON.stringify(["Thumbtack", "Meta"]));
  has("the sources row reads Thumbtack and Meta", c.gmLcSourcesRowHtml(c.gmDetailLead), "Thumbtack and Meta");
}
{
  const c = load({ leads: [me, other], apiReply: (path) => (path === "leads/L1/merge" ? Promise.reject(Object.assign(new Error("Could not merge the leads"), { status: 500 })) : Promise.resolve({ leads: [me, other] })) });
  c.gmDetailLead = me; c.gmLcMergePick("L2"); c.gmLcMergeRun();
  await tick(); await tick();
  const html = c.__log.sheets.at(-1).html;
  has("failure: the error is shown on the page", html, "Could not merge the leads");
  has("failure: the merge button is still there to try again", html, "gmLcMergeRun()");
  hasNot("failure: never says merged", html, "Merged with");
  t("failure: no success toast", c.__log.toasts.length, 0);
}
{
  const c = load({ leads: [me, other], apiReply: (path) => (path === "leads/L1/merge" ? Promise.reject(Object.assign(new Error("One of these leads is already merged"), { status: 409 })) : Promise.resolve({})) });
  c.gmDetailLead = me; c.gmLcMergePick("L2"); c.gmLcMergeRun(); await tick(); await tick();
  has("409: a second merge of the same copy shows the server's reason", c.__log.sheets.at(-1).html, "already merged");
}

// ── 6. Undo ────────────────────────────────────────────────────────────────────────────
{
  const evs = (a) => a.map((x, i) => ({ id: "e" + i, action: x[0], new_value: x[1], created_at: "2026-12-20 10:00:0" + i }));
  const c = load();
  t("undo info: newest merge not yet undone", c.gmLcMergeUndoInfo(evs([["lead_merged", "Old Copy"], ["updated", ""]]).reverse()), { name: "Old Copy" });
  t("undo info: a merge that was undone is not offered again", c.gmLcMergeUndoInfo(evs([["lead_merged", "Old Copy"], ["lead_unmerged", "Old Copy"]]).reverse()), null);
  t("undo info: two merges, one undone, the older one is still offered", c.gmLcMergeUndoInfo(evs([["lead_merged", "A"], ["lead_merged", "B"], ["lead_unmerged", "B"]]).reverse()), { name: "A" });
  t("undo info: no merge at all", c.gmLcMergeUndoInfo(evs([["updated", ""]])), null);
  const lead = mk({ id: "L1" });
  c.gmLcSignalsFor("L1").events = evs([["lead_merged", "Camila Lima"]]).reverse();
  c.gmLcSignalsFor("L1").loaded.events = true;
  c.gmLcRel.L1 = { state: "ready", duplicates: [], past_work: [] };
  const b = c.gmLcBannerHtml(lead);
  has("the survivor says it was merged and offers Undo", b, "Merged with Camila Lima");
  has("the survivor's Undo button", b, "gmLcUndoRun('L1')");
}
{
  const d = deferred();
  const c = load({ leads: [me], apiReply: (path) => {
    if (path === "leads/L1/unmerge") { return d.p; }
    if (path === "leads") { return Promise.resolve({ leads: [me, other] }); }
    return Promise.resolve({ events: [] });
  } });
  c.gmDetailLead = me;
  c.gmLcUndoRun("L1", "L2");
  const post = c.__log.api.find((x) => x[0] === "leads/L1/unmerge");
  t("undo: POSTs unmerge with the copy's id", [post[1], post[2]], ["POST", { other_lead_id: "L2" }]);
  t("undo: no success before the server answers", c.__log.toasts.length, 0);
  d.res({ unmerged: true, survivor_id: "L1", restored_id: "L2", moved: {}, lead: me, restored_lead: other });
  await tick(); await tick(); await tick();
  t("undo: after the answer the user is told both leads are back", c.__log.toasts.some((x) => /back/i.test(x)), true);
  t("undo: the list was read again and the card redrawn", [c.__log.crm >= 1, c.__log.renders >= 1], [true, true]);
}
{
  const c = load({ leads: [me], apiReply: (path) => (path === "leads/L1/unmerge" ? Promise.reject(Object.assign(new Error("There is no merge to undo"), { status: 409 })) : Promise.resolve({})) });
  c.gmDetailLead = me; c.gmLcUndoRun("L1"); await tick(); await tick();
  t("undo that fails: says why and never claims success", [c.__log.toasts.some((x) => /no merge to undo/.test(x)), c.__log.toasts.some((x) => /back/i.test(x))], [true, false]);
}

// ── 7. New job, same customer, and Not the same lead ──────────────────────────────────────
{
  const d = deferred();
  const c = load({ leads: [me], apiReply: (path) => {
    if (path === "leads/L1/same-customer") { return d.p; }
    if (path === "leads/L1/related") { return Promise.resolve({ duplicates: [], past_work: [] }); }
    if (path === "leads") { return Promise.resolve({ leads: [me] }); }
    return Promise.resolve({});
  } });
  c.gmDetailLead = me;
  c.gmLcRel.L1 = { state: "ready", duplicates: [dupMeta], past_work: [] };
  c.gmLcSameCustomer("L2");
  const post = c.__log.api.find((x) => x[0] === "leads/L1/same-customer");
  t("same customer: POSTs to this lead with the other lead's id", [post[1], post[2]], ["POST", { other_lead_id: "L2" }]);
  t("same customer: no success before the answer", c.__log.toasts.length, 0);
  d.res({ linked: true, copied: ["spouse_name", "kids_names"], lead: Object.assign({}, me, { spouse_name: "Marcos" }) });
  await tick(); await tick(); await tick();
  t("same customer: success after the answer, telling what was copied", c.__log.toasts.some((x) => /copied/i.test(x)), true);
  t("same customer: the banner for that lead is gone", c.gmLcRel.L1.duplicates.length, 0);
}
{
  const c = load({ leads: [me], apiReply: (path) => (path === "leads/L1/same-customer" ? Promise.reject(new Error("Could not save")) : Promise.resolve({})) });
  c.gmDetailLead = me; c.gmLcRel.L1 = { state: "ready", duplicates: [dupMeta], past_work: [] };
  c.gmLcSameCustomer("L2"); await tick(); await tick();
  t("same customer that fails: the banner stays and the error shows", [c.gmLcRel.L1.duplicates.length, c.__log.toasts.some((x) => /Could not save/.test(x))], [1, true]);
}
{
  const c = load({ leads: [me], apiReply: () => Promise.resolve({ marked: true }) });
  c.gmDetailLead = me; c.gmLcRel.L1 = { state: "ready", duplicates: [dupMeta], past_work: [] };
  c.gmLcNotDuplicate("L2");
  t("not a duplicate: nothing changes before the answer", c.gmLcRel.L1.duplicates.length, 1);
  await tick(); await tick();
  const post = c.__log.api.find((x) => x[0] === "leads/L1/not-duplicate");
  t("not a duplicate: POSTs the other lead's id", post[2], { other_lead_id: "L2" });
  t("not a duplicate: the banner goes after the answer", c.gmLcRel.L1.duplicates.length, 0);
}

// ── 8. loading the related leads ──────────────────────────────────────────────────────────
{
  const d = deferred();
  const c = load({ apiReply: (path) => (path === "leads/L1/related" ? d.p : Promise.resolve({})) });
  c.gmDetailLead = me;
  c.gmLcRelLoad("L1");
  t("related: loading state while it waits", c.gmLcRel.L1.state, "loading");
  d.res({ duplicates: [dupMeta], past_work: [] });
  await tick(); await tick();
  t("related: ready with the duplicates", [c.gmLcRel.L1.state, c.gmLcRel.L1.duplicates.length], ["ready", 1]);
  const e = load({ apiReply: () => Promise.reject(new Error("boom")) });
  e.gmDetailLead = me; e.gmLcRelLoad("L1"); await tick(); await tick();
  t("related: an error is an error state, never an empty list", e.gmLcRel.L1.state, "error");
}

// ── 9. the card has the slots filled and the menu entry ──────────────────────────────────────
{
  const lc = read("lead-card.js");
  has("the card draws the banner into its slot", lc, "gmLcBannerHtml(lead)");
  has("the card draws the past work strip into its slot", lc, "gmLcPastWorkHtml(lead)");
  has("the card loads the related leads when it opens", lc, "gmLcRelLoad(lead.id)");
  has("the three dots menu still has Merge with another lead", lc, "gmLcMergeOpen()");
}

console.log(fails ? "\n" + fails + " check(s) failed" : "\nall checks passed");
process.exit(fails ? 1 : 0);
