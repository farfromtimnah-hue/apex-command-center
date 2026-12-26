// T2: the lead history shows words, US dates and money, not column names,
// ISO dates or ids. Runs the shipped render function from gm.js, in Portuguese
// and English. Stored reasons are shown as written and are not checked here.
//   node scripts/test-lead-history-labels.mjs
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { gm, gmFn, gmBlock } from "./fixtures/gm-extract.mjs";

const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const worker = read("worker/index.js");
let failed = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) { failed++; } };
const list = (name) => [...worker.match(new RegExp("var " + name + " = \\[([\\s\\S]*?)\\]"))[1].matchAll(/"(\w+)"/g)].map((m) => m[1]);
const COSTS = list("GM_LEAD_COST_FIELDS");
const FIELDS = list("GM_LEAD_LOGGED_FIELDS").concat(COSTS);
const PARTNER = "9c1b7a10-2222-4333-8444-555566667777";

const UUID = "3f2a9b40-1111-4222-8333-444455556666";
const ev = (action, field, old_value, new_value) => ({ action, field, old_value, new_value });
const n = "EST-0048";
// The shapes the Worker writes.
const EVENTS = [
  ev("promoted", "job_id", null, UUID),
  ev("pause_ended_early", "paused_until", "2026-12-30", "2026-12-16"),
  ev("pause_banner_cleared", "pause_banner", null, null),
  ev("commission_review_dismissed", "comissao", '{"from_cents":1,"to_cents":2}', null),
  ev("contact_card_sent", "contact_card", null, "card"),
  ...["estimate_created", "estimate_sent", "estimate_revised", "estimate_accepted", "estimate_declined", "estimate_changes_requested",
    "estimate_update_requested", "estimate_voided", "estimate_signature_requested", "estimate_signature_given", "estimate_full_flow_authorized"]
    .map((a) => ev(a, "estimate", "sent", n)),
  ev("estimate_rate_override", "Wall", "100.00", "150.00"),
  ev("cancellation_notice_shown", "estimate", null, n),
  ...["contract_created", "contract_company_signed", "contract_sent", "contract_signed_copy_sent", "contract_voided", "contract_signed",
    "contract_second_signer_signed", "contract_changes_requested", "contract_declined", "contract_flow_stopped"]
    .map((a) => ev(a, "contract", "sent", "CON-0036")),
  ...["invoice_flow_sent", "invoice_flow_stopped", "invoice_sent", "invoice_voided"].map((a) => ev(a, "invoice", "sent", "INV-0007")),
  ev("invoices_created", "invoices", null, "INV-0007, INV-0008"),
  ...["payment_recorded", "payment_reported", "payment_verified", "payment_rejected", "payment_reversed", "late_fee_added"]
    .map((a) => ev(a, "INV-0007", "pending_verification", "150.00")),
  ...["email", "phone", "address_line1", "city", "state", "postal_code"].map((f) => ev("payment_recorded", f, null, "x")),
  ...["refund_recorded", "credit_recorded"].map((a) => ev(a, "INV-0007", null, "CR-0001 25.00")),
  ...["change_order_created", "change_order_sent", "change_order_signed_copy_sent"].map((a) => ev(a, "change_order", null, "CO-0002")),
  ev("change_order_signed", "change_order", "$1,000.00", "$1,200.00"),
  ...["no_contract_accepted", "no_contract_seller_notified_owner"].map((a) => ev(a, "contract", null, "$1,200.00")),
  ev("no_contract_resolved_in_meeting", "contract", null, "Continue without a contract (owner's decision)"),
  ...["conditions_sent", "completion_sent"].map((a) => ev(a, "acknowledgment", null, "https://example.test/a?t=" + UUID)),
  ...["conditions_acknowledged", "completion_signed"].map((a) => ev(a, "acknowledgment", null, "before_photos")),
  ev("affidavit_notarized_uploaded", "affidavit", null, UUID),
  // Lead card redesign: merge, unmerge, same customer, not a duplicate.
  ...["lead_merged", "lead_unmerged", "merge_left_behind", "same_customer_marked", "not_duplicate_marked"].map((a) => ev(a, "merge", null, "Maria Silva")),
  ev("merge_conflict", "email", "old@example.com", "new@example.com"),
];

// Every action the Worker writes is in the list above.
const written = [...worker.matchAll(/action: (?:\w+ === "\w+" \? )?"([a-z]+(?:_[a-z]+)+|created|updated|promoted)"(?: : "(\w+)")?, field:/g)].flatMap((m) => [m[1], m[2]]).filter(Boolean);
const covered = new Set(EVENTS.map((e) => e.action).concat("created", "updated", "stage_changed", "deleted"));
const missing = [...new Set(written)].filter((a) => !covered.has(a));
ok(written.length > 40 && !missing.length, "every Worker lead event action is tested: " + missing.join(", "));

const sample = (f) => {
  if (COSTS.includes(f) || f === "valor") { return 150; }
  return { data_contato: "2026-12-20", data_estimate: "2026-12-20T14:00", paused_until: "2026-12-30", mes_lead: "2026-12", mes_fechamento: "2026-11",
    lost_reason: "too_expensive", finance_status: "applied_waiting", parceiro_id: PARTNER, origem: "Google", followups: 2 }[f] ?? "Texto";
};
const updates = FIELDS.map((f) => ev("updated", f, null, sample(f)));

function render(event, english, extra) {
  const box = { innerHTML: "" };
  const c = Object.assign({ console, Date, Intl, Number, String, document: { getElementById: () => box } }, extra);
  c.window = c;
  vm.createContext(c);
  vm.runInContext(read("gm-labels.js") + "\n" + read("datetime.js"), c);
  vm.runInContext("function isEn() { return " + english + "; } var gmPartnersData = null, gmDetailLead = null, gmLeadHistory = {};" +
    'function escHtml(s) { return String(s); } function fmtNum(v) { return "$" + Number(v).toFixed(2); } function gmSheetSection(t, i) { return i; }', c);
  vm.runInContext(["gmT", "gmStageLabel", "gmStatusLabel"].map((f) => gm.match(new RegExp("\\nfunction " + f + "\\(.*\\}"))[0]).join("\n"), c);
  for (const [a, b] of [["var GM_LOST_REASONS = [", "\n];"], ["var GM_FINANCE_STATUSES = [", "\n];"], ["// ==== LEAD HISTORY LABELS BEGIN ====", "// ==== LEAD HISTORY LABELS END ===="]]) {
    vm.runInContext(gmBlock(a, b) || "", c);
  }
  for (const f of ["gmLostReasonLabel", "gmFinanceLabel", "gmLeadFieldLabel", "gmLeadHistValue", "gmLeadEstEventLabel", "gmRenderLeadHistory"]) { vm.runInContext(gmFn(f), c); }
  if (extra && extra.partners) { c.gmPartnersData = { partners: extra.partners }; }
  if (extra && extra.lead) { c.gmDetailLead = extra.lead; }
  c.gmLeadHistory.L = [event];
  c.gmRenderLeadHistory("L");
  return (box.innerHTML.match(/<div class="gm-hist-line">([\s\S]*?)<\/div>/) || ["", ""])[1].replace(/<[^>]+>/g, "");
}

const bad = (t) => /_|\d{4}-\d{2}|[0-9a-f]{8}-[0-9a-f]{4}|\bjob_id\b|: card$|→ card$/.test(t) || !t;
for (const english of [false, true]) {
  const shown = EVENTS.concat(updates).map((e) => [e, render(e, english)]);
  const wrong = shown.filter(([, t]) => bad(t));
  ok(!wrong.length, (english ? "EN" : "PT") + ": no column name, ISO date or id in " + shown.length + " entries" +
    wrong.map(([e, t]) => "\n      " + e.action + " " + e.field + " -> " + t).join(""));
  // A column name that is one plain word must still be replaced by its label.
  const raw = updates.filter((e) => render(e, english).startsWith(e.field + ":"));
  ok(!raw.length, (english ? "EN" : "PT") + ": every logged field has a label: " + raw.map((e) => e.field).join(", "));
}

const pt = (e, extra) => render(e, false, extra);
ok(pt(ev("updated", "data_estimate", null, "2026-12-20T14:00")).includes("12/20/2026 2:00 PM"), "date and time in US form");
ok(pt(ev("updated", "mes_lead", null, "2026-12")).includes("12/2026"), "month as MM/YYYY");
ok(pt(ev("updated", "mao_de_obra", 0, 150)).includes("$0.00 → $150.00"), "costs as money");
ok(!pt(ev("updated", "lost_reason", null, "too_expensive")).includes("too_"), "lost reason translated");
ok(pt(ev("updated", "parceiro_id", null, PARTNER), { partners: [{ id: PARTNER, name: "Casa Azul" }] }).includes("Casa Azul"), "partner name from the partner list");
ok(pt(ev("updated", "parceiro_id", null, PARTNER), { lead: { parceiro_id: PARTNER, parceiro_name: "Casa Azul" } }).includes("Casa Azul"), "partner name from the open lead");
ok(pt(ev("updated", "parceiro_id", null, PARTNER)).endsWith("→ -"), "unknown partner shows a dash");
ok(pt(ev("contract_created", "contract", null, "CON-0036")) === "Contrato criado: CON-0036", "contract action and number");
ok(pt(ev("payment_recorded", "INV-0007", null, "150.00")) === "Pagamento registrado: INV-0007 · $150.00", "payment action, invoice and amount");
ok(pt(ev("promoted", "job_id", null, UUID)) === "Projeto criado", "promotion has no id");

process.exit(failed ? 1 : 0);
