// Records of the business tables for the connector's tool tests (T17, T18).
// Every test plants its own, in its own database in memory.
import { randomUUID } from "node:crypto";

export const uuid = () => randomUUID();
function insert(d, table, row) {
  const cols = Object.keys(row);
  d.raw.prepare("INSERT INTO " + table + " (" + cols.join(", ") + ") VALUES (" + cols.map(() => "?").join(", ") + ")").run(...cols.map((c) => row[c]));
  return row;
}
export function lead(d, biz, over) {
  return insert(d, "gm_leads", Object.assign({ id: uuid(), client_id: biz, cliente: "Customer", estagio: "novo_lead", data_lead: "2026-12-01", created_at: "2026-12-01 14:00:00" }, over || {}));
}
export function note(d, biz, leadId, over) {
  return insert(d, "gm_notes", Object.assign({ id: uuid(), client_id: biz, parent_type: "lead", parent_id: leadId, body: "A note", created_by: "Pat", created_at: "2026-12-02 10:00:00" }, over || {}));
}
export function contact(d, biz, leadId, over) {
  return insert(d, "gm_lead_contacts", Object.assign({ id: uuid(), client_id: biz, lead_id: leadId, method: "Phone call", result: "Answered", notes: "Spoke", logged_at: "2026-12-03 10:00:00", logged_by: "Pat" }, over || {}));
}
export function event(d, biz, over) {
  return insert(d, "gm_events", Object.assign({ id: uuid(), client_id: biz, event_type: "visita_tecnica", title: "Visit", event_date: "2026-12-10", start_time: "09:00", end_time: "10:00", all_day: 0 }, over || {}));
}
export function job(d, biz, over) {
  return insert(d, "gm_jobs", Object.assign({ id: uuid(), client_id: biz, obra: "Roof", status: "Em andamento", inicio: "2026-11-01", prazo_previsto: "2026-12-20" }, over || {}));
}
export function estimate(d, biz, leadId, over) {
  return insert(d, "gm_estimates", Object.assign({ id: uuid(), client_id: biz, lead_id: leadId, number: "EST-0001", revision: 1, status: "sent", mode: "single", job_name: "Roof", customer_name: "Customer",
    valid_until: "2027-01-31", created_at: "2026-12-04 09:00:00", public_token: "tok_" + uuid() }, over || {}));
}
export function option(d, estimateId, over) {
  return insert(d, "gm_estimate_options", Object.assign({ id: uuid(), estimate_id: estimateId, tier: "good", label: "Option", sort_order: 0, subtotal_cents: 100000, discount_cents: 0, total_cents: 100000 }, over || {}));
}
export function price(d, biz, over) {
  return insert(d, "gm_pricing", Object.assign({ id: uuid(), client_id: biz, item: "Item " + uuid().slice(0, 8), unit: "un", kind: "product", category: "Roofing", description: "A thing", price: 100, cost_breakdown: "[]", sort_order: 0 }, over || {}));
}
