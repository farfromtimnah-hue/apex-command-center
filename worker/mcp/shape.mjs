// Apex connector for Claude: the shape of a tool answer.
//
// A record leaves the connector in one shape only: plain fields that CODE has
// validated (an id, a date or a time, a number, a value of a fixed list), and
// everything else inside untrusted_text, each item made by wrapUntrusted. A
// plain value that fails its check is null, and its raw text goes inside
// untrusted_text. When unsure, it goes inside.
// This file holds no statement, no table name and no database code, and it
// never imports worker/index.js.
import { wrapUntrusted } from "./untrusted.mjs";

// ---- The fixed lists. Each is the list of values the app's own code writes
// (the name of the app's list is given; a test compares them).
export const MCP_VALUE_LISTS = Object.freeze({
    // GM_STAGE_DEFS (the keys)
    stage: Object.freeze(["novo_lead", "contato_feito", "visita_agendada", "estimate_enviado", "follow_up", "negociacao", "fechado", "perdido"]),
    // GM_JOB_STATUSES
    job_status: Object.freeze(["Em andamento", "Concluída", "Atrasada", "Pausada"]),
    // GM_EST_STATUSES
    estimate_status: Object.freeze(["draft", "sent", "viewed", "changes_requested", "accepted", "declined", "expired", "superseded", "void"]),
    // The keys seeded by migrations/gm_config_event_types.sql and migrations/gm_event_types_keys.sql.
    // A key a business made itself is not here: it stays inside untrusted_text.
    event_type: Object.freeze(["apresentacao_de_projeto", "atendimento_online", "atendimento_personalizado", "chegada_de_importacao", "chegada_de_novidades", "consulta_de_projeto",
        "degustacao", "dia_de_decoracao", "dia_de_producao", "entrega", "entrega_de_material", "entrega_de_obra", "entrega_retirada", "evento_pop_up", "inicio_de_obra", "instalacao",
        "live", "medicao", "outro", "pedido_de_material", "prova_ajuste", "reuniao", "servico", "sinal_confirmacao", "viagem_de_compras", "visita", "visita_tecnica"]),
    // GM_PRICING_KINDS
    price_kind: Object.freeze(["product", "addon"]),
    // The unit of a price list item is free text in the app (no list in its
    // code). The list is empty on purpose: a unit always stays inside untrusted_text.
    price_unit: Object.freeze([]),
    // LEAD_CONTACT_METHODS
    contact_method: Object.freeze(["WhatsApp", "Phone call", "Email", "In person", "Text message", "Unknown"]),
    // LEAD_CONTACT_RESULTS
    contact_result: Object.freeze(["Awaiting reply", "No response", "Answered", "Left voicemail", "Rescheduled", "Not interested"]),
    // GM_FINANCE_STATUSES
    finance_status: Object.freeze(["not_needed", "not_applied", "applied_waiting", "approved", "not_approved", "other"])
});

// ---- The fixed shapes.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ESTIMATE_NUMBER = /^EST-[0-9]{1,9}$/;
const DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const TIME = /^[0-9]{2}:[0-9]{2}$/;
// The two stored timestamp shapes: the database's own and the ISO one.
const STAMP = /^[0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z?$/;

function isEmpty(v) {
    return v === null || v === undefined || v === "";
}

// true when the value may leave as a plain field of this kind.
export function mcpPlainOk(kind, v) {
    if (kind === "uuid") { return typeof v === "string" && UUID.test(v); }
    if (kind === "estimate_number") { return typeof v === "string" && ESTIMATE_NUMBER.test(v); }
    if (kind === "day") { return typeof v === "string" && DAY.test(v); }
    if (kind === "time") { return typeof v === "string" && TIME.test(v); }
    if (kind === "stamp") { return typeof v === "string" && (STAMP.test(v) || DAY.test(v)); }
    if (kind === "number") { return typeof v === "number" && Number.isFinite(v); }
    if (kind.indexOf("list:") === 0) {
        const list = MCP_VALUE_LISTS[kind.slice(5)];
        return typeof v === "string" && !!list && list.indexOf(v) !== -1;
    }
    return false;
}

// ---- What each record returns. plain: field -> kind. text: the fields that
// always go inside untrusted_text. finance: the same two, added only when the
// owner switched finances on. A field that is in none of them is never returned.
export const MCP_RECORDS = Object.freeze({
    lead_item: {
        plain: { id: "uuid", estagio: "list:stage", data_lead: "day", data_contato: "day", followups: "number", stage_changed_at: "stamp" },
        text: ["cliente", "servico", "origem", "proxima_acao", "vendedor", "city"],
        finance: { plain: { valor: "number" }, text: [] }
    },
    lead: {
        plain: { id: "uuid", estagio: "list:stage", data_lead: "day", data_contato: "day", followups: "number", stage_changed_at: "stamp", data_estimate: "day", paused_until: "day" },
        text: ["cliente", "servico", "origem", "proxima_acao", "vendedor", "city", "telefone", "email", "address", "addr_city", "addr_state", "addr_zip", "servico_desc", "observacao", "lost_reason"],
        finance: {
            plain: { valor: "number", contract_price_cents: "number", final_total_cents: "number", material: "number", mao_de_obra: "number", outros: "number", custo_administrativo: "number", finance_status: "list:finance_status" },
            text: ["status_financiamento"]
        }
    },
    note: { plain: { created_at: "stamp" }, text: ["body", "created_by"], finance: { plain: {}, text: [] } },
    contact: { plain: { method: "list:contact_method", result: "list:contact_result", logged_at: "stamp" }, text: ["notes", "objection", "logged_by"], finance: { plain: {}, text: [] } },
    event: {
        plain: { id: "uuid", event_type: "list:event_type", event_date: "day", start_time: "time", end_time: "time", all_day: "number", job_id: "uuid", lead_id: "uuid" },
        text: ["title", "location", "assigned_to"],
        finance: { plain: {}, text: [] }
    },
    project: {
        plain: { id: "uuid", status: "list:job_status", inicio: "day", prazo_previsto: "day", entrega_real: "day", mes_entrega: "day", lead_id: "uuid" },
        text: ["obra", "job_name", "addr_city"],
        finance: { plain: { valor: "number", contract_price_cents: "number", final_total_cents: "number", material: "number", mao_de_obra: "number", outros: "number", custo_administrativo: "number" }, text: [] }
    },
    estimate: {
        plain: { id: "uuid", number: "estimate_number", revision: "number", status: "list:estimate_status", lead_id: "uuid", valid_until: "day", sent_at: "stamp", first_viewed_at: "stamp", last_viewed_at: "stamp", responded_at: "stamp", accepted_at: "stamp" },
        text: ["job_name", "customer_name", "change_request_text", "decline_reason"],
        finance: { plain: {}, text: [] }
    },
    price: {
        plain: { id: "uuid", unit: "list:price_unit", kind: "list:price_kind" },
        text: ["item", "category", "description"],
        finance: { plain: { price: "number", cost_total: "number" }, text: [] }
    }
});
Object.keys(MCP_RECORDS).forEach(function (k) {
    const r = MCP_RECORDS[k];
    Object.freeze(r.plain); Object.freeze(r.text); Object.freeze(r.finance.plain); Object.freeze(r.finance.text); Object.freeze(r.finance); Object.freeze(r);
});

// One record. row: the row as read (or as the tool built it). finances: true
// only when the owner switched finances on. extra: plain fields the tool's own
// code computed (numbers, true or false, null), added as they are.
export function mcpRecord(kind, row, finances, extra) {
    const spec = MCP_RECORDS[kind];
    if (!spec || !row || typeof row !== "object") { throw new Error("mcpRecord: no such record"); }
    const out = {};
    const inside = [];
    function plain(fields) {
        Object.keys(fields).forEach(function (f) {
            const v = row[f];
            if (isEmpty(v)) { out[f] = null; return; }
            if (mcpPlainOk(fields[f], v)) { out[f] = v; return; }
            out[f] = null;
            inside.push(wrapUntrusted(f, v));
        });
    }
    function text(fields) {
        fields.forEach(function (f) {
            if (!isEmpty(row[f])) { inside.push(wrapUntrusted(f, row[f])); }
        });
    }
    plain(spec.plain);
    if (finances === true) { plain(spec.finance.plain); }
    if (extra && typeof extra === "object") {
        Object.keys(extra).forEach(function (f) {
            const v = extra[f];
            if (!(v === null || v === true || v === false || (typeof v === "number" && Number.isFinite(v)))) { throw new Error("mcpRecord: a computed field must be a number, true, false or null"); }
            out[f] = v;
        });
    }
    text(spec.text);
    if (finances === true) { text(spec.finance.text); }
    out.untrusted_text = inside;
    return out;
}

// The size of a value as JSON, in bytes.
export function mcpBytes(value) {
    return new TextEncoder().encode(JSON.stringify(value)).length;
}

// Takes records from the front of a list while they fit in the bytes left.
// budget: { left }. Answers { items, cut }: cut is true when a record was
// left out. A first record that does not fit alone loses untrusted_text items
// from its end until it does, and says so with text_dropped true.
export function mcpTake(records, budget, alwaysOne) {
    const items = [];
    let cut = false;
    for (let i = 0; i < records.length; i++) {
        let record = records[i];
        let size = mcpBytes(record) + 1;
        if (size > budget.left) {
            if (!(alwaysOne === true && i === 0)) { cut = true; break; }
            record = Object.assign({}, record, { untrusted_text: record.untrusted_text.slice(), text_dropped: true });
            while (record.untrusted_text.length && mcpBytes(record) + 1 > budget.left) { record.untrusted_text.pop(); }
            size = mcpBytes(record) + 1;
        }
        budget.left -= size;
        items.push(record);
    }
    return { items: items, cut: cut };
}

// A UTC timestamp as stored ("YYYY-MM-DD HH:MM:SS" or ISO) as its Eastern
// calendar date, or null.
export function mcpEasternDay(stamp) {
    if (typeof stamp !== "string" || !stamp) { return null; }
    if (DAY.test(stamp)) { return stamp; }
    if (!STAMP.test(stamp)) { return null; }
    const d = new Date(stamp.replace(" ", "T").replace(/Z?$/, "Z"));
    if (isNaN(d.getTime())) { return null; }
    try {
        return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
    } catch (e) {
        return null;
    }
}

// A real calendar day (2026-02-30 is not one): its day number, or null.
export function mcpDayNumber(day) {
    if (typeof day !== "string" || !DAY.test(day)) { return null; }
    const t = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
    if (isNaN(t) || new Date(t).toISOString().slice(0, 10) !== day) { return null; }
    return Math.round(t / 86400000);
}

// Whole days from one day to another (0 or more), or null when either is not a day.
export function mcpDaysBetween(fromDay, toDay) {
    const a = mcpDayNumber(fromDay), b = mcpDayNumber(toDay);
    if (a === null || b === null) { return null; }
    return b > a ? b - a : 0;
}
