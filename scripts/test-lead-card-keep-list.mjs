// Lead card redesign, phase 2: the KEEP LIST.
//
//   node scripts/test-lead-card-keep-list.mjs
//
// Nothing that today's lead card (gmRenderLeadSheet in gm.js) shows or does may be lost in the new card
// (gmRenderLeadSheetV2 in lead-card.js). This test reads both files and fails when the new card does not call or
// render one of the items below, by function name or marker. It follows every function the new card calls inside
// lead-card.js (so a row in a helper counts), and it checks that every gm.js function the new card relies on still
// exists. The field list is read from gmLeadFieldDefs() in gm.js, so a field added there later cannot be forgotten.
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (f) => { try { return readFileSync(new URL(f, root), "utf8"); } catch (e) { return ""; } };
const gm = read("gm.js");
const lc = read("lead-card.js");

let fails = 0;
const t = (label, ok, detail) => {
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : (detail ? "\n        " + detail : "")));
};

t("lead-card.js exists and defines gmRenderLeadSheetV2", /\nfunction gmRenderLeadSheetV2\(/.test("\n" + lc));
t("gmRenderLeadSheet (the old card) is still defined in gm.js", /\nfunction gmRenderLeadSheet\(\)/.test(gm));

// ── every function the new card reaches inside lead-card.js ──────────────
const bodies = {};
{
  const re = /^function ([A-Za-z0-9_]+)\(/gm;
  const marks = [];
  let m;
  while ((m = re.exec(lc))) { marks.push({ name: m[1], at: m.index }); }
  marks.forEach((mk, i) => { bodies[mk.name] = lc.slice(mk.at, i + 1 < marks.length ? marks[i + 1].at : lc.length); });
}
const reach = new Set();
{
  const queue = ["gmRenderLeadSheetV2"];
  while (queue.length) {
    const n = queue.shift();
    if (reach.has(n) || !bodies[n]) { continue; }
    reach.add(n);
    (bodies[n].match(/\b(gm|lc)[A-Za-z0-9_]+\b/g) || []).forEach((id) => { if (bodies[id] && !reach.has(id)) { queue.push(id); } });
  }
}
const card = [...reach].map((n) => bodies[n]).join("\n");
t("the new card reaches more than one function (the helpers are followed)", reach.size > 10, "reached " + reach.size);

const has = (re) => re.test(card);
const gmFn = (name) => new RegExp("\\nfunction " + name + "\\(").test("\n" + gm);

// [what must stay, marker in the new card, gm.js functions it relies on]
const KEEP = [
  ["Sheet title and close button", /gmSheetOpen\(/, ["gmSheetOpen"]],
  ["Pause banner, both states, with Clear and End the pause now", /gmPauseBannerHtml\(/, ["gmPauseBannerHtml", "gmPauseBannerClear", "gmPauseEndNow"]],
  ["Call button keeps the existing handler and href", /gmStartCall\(/, ["gmStartCall", "gmCallHref"]],
  ["Text and WhatsApp keep their logging", /gmLogOutreach\(/, ["gmLogOutreach", "gmWaDigits"]],
  ["Email link logs the contact", /gmLogOutreach\([^)]*Email/, []],
  ["Disabled state: no phone number on file", /No phone number on file/, []],
  ["Disabled state: no email on file", /No email on file/, []],
  ["Send contact card and its send sheet", /gmCardSendOpen\(/, ["gmCardSendOpen", "gmCardSendRender"]],
  ["Booking send sheet", /gmBkSendOpen\(/, ["gmBkSendOpen", "gmBkRenderSendSheet"]],
  ["Booking status, answers and customer updates", /gmBkStatusText\(/, ["gmBkStatusText"]],
  ["Booking answers and customer updates read the request", /customer_updates/, []],
  ["Customer files button, only when PORTAL_CLIENT_FILES", /PORTAL_CLIENT_FILES[\s\S]*cfOpenFor\(/, []],
  ["Referral rows: referred by, referral of a referral, referrals sent", /gmLeadReferralHtml\(/, ["gmLeadReferralHtml", "gmEditActualReferrer"]],
  ["Stage pill opens the existing stage picker", /gmOpenStagePicker\(/, ["gmOpenStagePicker", "gmSetStage", "gmPromoteLead"]],
  ["Days in stage", /stage_changed_at/, []],
  ["Estimate value pill opens the existing value editor", /gmEditLeadField\(/, ["gmEditLeadField", "gmOpenFieldEditor", "gmSaveLeadField"]],
  ["The three prices block and its no contract variant", /gmThreePricesHtml\(/, ["gmThreePricesHtml"]],
  ["Estimates list, reminders, requested changes, signed documents, create estimate", /gmLeadEstimatesSectionHtml\(/, ["gmLeadEstimatesSectionHtml", "gmRenderLeadEstimates", "gmEstWizardOpenForLead", "gmLeadCommissionReviewDismiss"]],
  ["The estimates load into their list", /gmLoadLeadEstimates\(/, ["gmLoadLeadEstimates"]],
  ["Next action", /proxima_acao/, []],
  ["Lost reason row and editor", /gmLeadOpenLostEdit\(/, ["gmLeadOpenLostEdit", "gmLostReasonLabel"]],
  ["Pause row and form", /gmLeadOpenPause\(/, ["gmLeadOpenPause"]],
  ["Finance status row and picker", /gmLeadOpenFinance\(/, ["gmLeadOpenFinance", "gmFinanceLabel"]],
  ["Costs hidden from sellers exactly as today", /gmCostsHidden\(/, ["gmCostsHidden"]],
  ["Seller check", /gmIsSeller\(/, ["gmIsSeller"]],
  ["Split 50/50 only with a second salesperson", /comissao_dividida/, []],
  ["Commission percent editor", /gmEditLeadComissaoPct\(/, ["gmEditLeadComissaoPct"]],
  ["Result rows: total cost, profit, margin and its notes", /custo_total[\s\S]*lucro[\s\S]*margem_pct|margem_pct[\s\S]*alvo_ok/, []],
  ["Contact log sheet from the follow ups row", /gmOpenContactLog\(/, ["gmOpenContactLog", "gmResumeContact"]],
  ["First contacted", /primeiro_contato/, []],
  ["Address rows and the older address line", /gmLeadHasStructuredAddr\(/, ["gmLeadHasStructuredAddr", "gmLeadAddressLine"]],
  ["Use my location with its results", /gmLocationRowHtml\(/, ["gmLocationRowHtml", "gmUseMyLocation", "gmLeadLocatedLabel"]],
  ["Facebook and Instagram lead blocks", /gmMetaLeadHtml\(/, ["gmMetaLeadHtml"]],
  ["Thumbtack lead block", /gmThumbtackLeadHtml\(/, ["gmThumbtackLeadHtml"]],
  ["Files: thumbnails, remove, add", /gmRenderLeadFiles\(|gmLoadLeadFiles\(/, ["gmRenderLeadFiles", "gmLoadLeadFiles", "gmDeleteLeadFile"]],
  ["Files section placeholder", /gmLeadFilesSection/, []],
  ["Notes thread: add box, edit and delete on your own notes", /gmLoadNotes\(/, ["gmLoadNotes"]],
  ["Notes section placeholder", /gmNotesSection/, []],
  ["History with who and when", /gmLoadLeadHistory\(/, ["gmLoadLeadHistory"]],
  ["History section placeholder", /gmLeadHistorySection/, []],
  ["Delete lead, with the refusal when a project exists", /gmDeleteLead\(/, ["gmDeleteLead", "gmDeleteLeadDo", "gmLeadHasProjectCard"]],
  ["Lead and closing month only when the business uses cycle months", /cycle_months/, []],
  ["Partner row", /parceiro_id/, []],
  ["Salesperson and second salesperson", /vendedor_secundario/, []],
  ["Seller does not see the salesperson row", /vendedores/, []],
  ["Source row", /origem/, []],
  ["Phone and email rows", /telefone[\s\S]*email|email[\s\S]*telefone/, []],
  ["Open a lead by id (referrer rows)", /gmOpenLeadById|gmLeadReferralHtml/, ["gmOpenLeadById"]],
  ["Contact activity: last contact and count", /contatos_count/, []],
];

KEEP.forEach(([what, marker, fns]) => {
  const present = has(marker);
  t("kept: " + what, present, "the new card has no " + marker);
  fns.forEach((f) => { if (!gmFn(f)) { t("gm.js still defines " + f + " (kept: " + what + ")", false, "function missing"); } });
});

// ── every editable field on today's card is on the new card ─────────────
const defsSrc = (gm.match(/function gmLeadFieldDefs\(\) \{([\s\S]*?)\n\}\n/) || [])[1] || "";
const keys = [...defsSrc.matchAll(/\bkey:\s*"([a-z_]+)"/g)].map((x) => x[1]);
t("gmLeadFieldDefs lists the editable fields (read from gm.js)", keys.length >= 30, "found " + keys.length);
// cliente is edited in the People sheet, valor from the value pill; everything else must be named in the card code
keys.forEach((k) => {
  const named = new RegExp("[\"'`]" + k + "[\"'`]").test(card) || (k === "address" || k === "city") && /gmLeadAddressLine\(/.test(card) ||
    (k === "cliente" && /\bcliente:\s*String\(d\.p\[0\]\.name\)/.test(card));   // the name is saved by the People sheet
  t("field on the new card: " + k, named, "no row or editor for " + k);
});

// ── things only the new card adds, named so later phases can hook in ───
[
  ["Header and the three dots menu", /gmLcMenuOpen\(/],
  ["People sheet", /gmLcPeopleOpen\(/],
  ["Person toggle for couples", /gmLcSelectPerson\(/],
  ["Send booking link button", /gmLcBookingButtonHtml\(/],
  ["Set up booking in Settings link for the owner", /Set up booking in Settings/],
  ["All templates button and sheet", /gmLcTemplatesOpen\(/],
  ["Next step card with the checklist", /gmLcNeedsBuild\(/],
  ["Quick texts slot", /lcQuickTextsSlot/],
  ["Duplicate banner slot", /lcBannerSlot/],
  ["Past work strip slot", /lcPastWorkSlot/],
  ["Review button slot", /gmLcReviewPress\(/],
  ["Sources row hook", /gmLcSourcesRowHtml\(/],
].forEach(([what, re]) => t("new in the card: " + what, has(re), "missing " + re));

// ── the What happened? sheet carries the booking card ───────────────────
t("the What happened? sheet calls the booking card hook", /gmLcOutcomeBookingCardHtml/.test(gm));
t("lead-card.js defines the booking card hook", /\nfunction gmLcOutcomeBookingCardHtml\(/.test("\n" + lc));
t("gmLogOutreach takes the person's name", /function gmLogOutreach\(method, who\)/.test(gm));
t("the contact note reads To: name", /"To: " \+/.test(gm));

console.log(fails ? "\n" + fails + " check(s) failed" : "\nall checks passed");
process.exit(fails ? 1 : 0);
