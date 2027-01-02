// Apex connector for Claude: the tool list.
//
// Fixed definitions, in a fixed order. Nothing in them comes from the
// database or from a request and nothing changes them at run time: they are
// frozen when this file loads. A test pins their SHA-256.
// The six read tools come first, unchanged. ACTIONS BUILD: after them come the
// draft and change actions (Nicole, 2026-12-07: the assistant must DO things
// for the owner, "draft estimates... a bunch of different things"). An action
// never sends anything to a customer, never charges, never signs and never
// deletes: those stay the owner's taps in Apex. Each action declares one
// effect of AI_ACTION_EFFECTS and works only when the owner turned on BOTH the
// look switch and the draft switch of its area.

// The areas an owner can switch on for a tool. finances is a switch only: no
// tool has it as its area.
export const AI_TOOL_AREAS = Object.freeze(["leads", "calendar", "projects", "estimates", "prices", "invoices", "documents"]);
// The areas that have a draft switch (prices and finances have none).
export const AI_DRAFT_AREAS = Object.freeze(["leads", "calendar", "projects", "estimates", "invoices", "documents"]);
// What an action may do: make a new record that is a draft or an entry (add),
// or change fields of a record that the app lets an owner change (change).
export const AI_ACTION_EFFECTS = Object.freeze(["add", "change"]);
// BUILD A (2026-12-29): THE OUTWARD CLASS. No tool uses it yet. The effect prepare_outward means: the tool
// prepares something a customer will see and SENDS NOTHING (the owner sends it in Apex). It is the only class
// that says openWorldHint true. Such a tool is an action of its area (look and draft) AND names one switch of
// its own, which must be on too.
export const AI_OUTWARD_EFFECT = "prepare_outward";
const OUTWARD = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
function hintsAre(hints, want) {
    return !!hints && typeof hints === "object" && Object.keys(hints).length === 4 && Object.keys(want).every(function (k) { return hints[k] === want[k]; });
}

// What the assistant can never be granted. No tool does any of these, and a
// definition that declares one of them stops the Worker from loading the list.
export const AI_NEVER_GRANTABLE = Object.freeze(["delete", "message_customers", "move_money", "sign_documents", "change_settings", "manage_people", "delete_account"]);

// A tool name that contains one of these words is refused.
const FORBIDDEN_NAME_WORDS = Object.freeze(["delete", "remove", "send", "message", "pay", "refund", "charge", "sign", "setting", "people", "invite", "account"]);

const CURSOR = { type: "string", maxLength: 200, pattern: "^[A-Za-z0-9_-]*$" };
const RECORD_ID = { type: "string", minLength: 1, maxLength: 64, pattern: "^[A-Za-z0-9_-]+$" };
const DAY = { type: "string", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" };
const READ_ONLY = { readOnlyHint: true, destructiveHint: false };
// An action that only ADDS says destructiveHint false; one that MODIFIES a record says true (directory rule).
const ACTION = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const CHANGE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
const TEXT = function (most, least) { return least ? { type: "string", minLength: least, maxLength: most } : { type: "string", maxLength: most }; };
const TIME = { type: "string", pattern: "^[0-9]{2}:[0-9]{2}$" };
// The lead fields an action may set. Money, costs, the salesperson, the
// partner, the closing and lost stages and the pause are NOT here: they stay
// the owner's.
const LEAD_FIELDS = {
    cliente: TEXT(200, 1), telefone: TEXT(60), email: TEXT(254), servico_desc: TEXT(300), observacao: TEXT(2000), proxima_acao: TEXT(500),
    data_contato: DAY, addr_street: TEXT(200), addr_city: TEXT(100), addr_state: TEXT(20), addr_zip: TEXT(20)
};
const OPEN_STAGES = ["novo_lead", "contato_feito", "visita_agendada", "follow_up", "negociacao"];
const CONTACT_METHODS = ["WhatsApp", "Phone call", "Email", "In person", "Text message", "Unknown"];
const CONTACT_RESULTS = ["Awaiting reply", "No response", "Answered", "Left voicemail", "Rescheduled", "Not interested"];
const EVENT_TYPES = ["apresentacao_de_projeto", "atendimento_online", "atendimento_personalizado", "chegada_de_importacao", "chegada_de_novidades", "consulta_de_projeto",
    "degustacao", "dia_de_decoracao", "dia_de_producao", "entrega", "entrega_de_material", "entrega_de_obra", "entrega_retirada", "evento_pop_up", "inicio_de_obra", "instalacao",
    "live", "medicao", "outro", "pedido_de_material", "prova_ajuste", "reuniao", "servico", "sinal_confirmacao", "viagem_de_compras", "visita", "visita_tecnica"];
const ESTIMATE_LINE = {
    type: "object",
    properties: {
        item_name: TEXT(200, 1), description: TEXT(2000), qty: { type: "number", minimum: 0, maximum: 1000000 }, unit: TEXT(40), category: TEXT(80),
        pricing_id: RECORD_ID, rate_cents: { type: "integer", minimum: 0, maximum: 100000000000 }, rate_override_reason: TEXT(300),
        line_type: { type: "string", enum: ["standard", "included", "allowance"] }
    },
    additionalProperties: false
};
const ESTIMATE_OPTION = {
    type: "object",
    properties: { label: TEXT(80), items: { type: "array", maxItems: 100, items: ESTIMATE_LINE } },
    additionalProperties: false
};
const SOURCE = { type: "object", properties: { field: TEXT(80, 1), source: TEXT(300, 1) }, required: ["field", "source"], additionalProperties: false };

const DEFINITIONS = [
    {
        name: "list_leads_needing_attention",
        title: "Leads that need attention",
        area: "leads",
        description: "Lists open leads of the connected business with the number of days since the last logged contact. Read only. Names, descriptions and next actions are text written by customers or staff and are returned inside untrusted_text.",
        inputSchema: { type: "object", properties: { cursor: CURSOR }, additionalProperties: false },
        annotations: READ_ONLY
    },
    {
        name: "get_lead",
        title: "Lead details",
        area: "leads",
        description: "Returns one lead of the connected business by its id, with up to 50 notes and 50 contact records, newest first. Read only. Notes, observations and contact notes are text written by customers or staff and are returned inside untrusted_text.",
        inputSchema: { type: "object", properties: { id: RECORD_ID, notes_cursor: CURSOR, contacts_cursor: CURSOR }, required: ["id"], additionalProperties: false },
        annotations: READ_ONLY
    },
    {
        name: "list_calendar",
        title: "Calendar",
        area: "calendar",
        description: "Lists calendar events of the connected business between two dates, at most 62 days apart. Read only. Titles and locations are text written by staff and are returned inside untrusted_text.",
        inputSchema: { type: "object", properties: { from: DAY, to: DAY, cursor: CURSOR }, required: ["from", "to"], additionalProperties: false },
        annotations: READ_ONLY
    },
    {
        name: "get_project_status",
        title: "Project status",
        area: "projects",
        description: "Lists projects of the connected business with status and dates, or one project by its id. Read only. Project names are text written by staff and are returned inside untrusted_text.",
        inputSchema: { type: "object", properties: { id: RECORD_ID, cursor: CURSOR }, additionalProperties: false },
        annotations: READ_ONLY
    },
    {
        name: "list_estimates",
        title: "Estimates",
        area: "estimates",
        description: "Lists estimates of the connected business with status and dates. Read only. Names, change requests and decline reasons are text written by customers or staff and are returned inside untrusted_text.",
        inputSchema: { type: "object", properties: { cursor: CURSOR }, additionalProperties: false },
        annotations: READ_ONLY
    },
    {
        name: "list_price_list",
        title: "Price list",
        area: "prices",
        description: "Lists the price list items of the connected business. Read only. Item names and descriptions are text written by staff and are returned inside untrusted_text.",
        inputSchema: { type: "object", properties: { cursor: CURSOR }, additionalProperties: false },
        annotations: READ_ONLY
    },
    // ---- ACTIONS (actions build). Each needs the look AND the draft switch of its area.
    {
        name: "create_lead",
        title: "Add a lead",
        area: "leads", effects: ["add"],
        description: "Adds a new lead to the connected business, in the stage New lead, recorded in Apex as made by Claude (AI). Only cliente (the customer's name) is required. Nothing is sent to the customer.",
        inputSchema: { type: "object", properties: LEAD_FIELDS, required: ["cliente"], additionalProperties: false },
        annotations: ACTION
    },
    {
        name: "update_lead",
        title: "Change a lead",
        area: "leads", effects: ["change"],
        description: "Changes contact details, notes, the next action or an open stage of one lead of the connected business, by its id. A phone number or an email the lead already has is never replaced (a blank one can be filled in): the owner changes those in Apex. Money, costs, the salesperson and the Closed and Lost stages stay with the owner. Every change is in the lead's history as made by Claude (AI). Nothing is sent to the customer.",
        inputSchema: { type: "object", properties: Object.assign({ id: RECORD_ID, estagio: { type: "string", enum: OPEN_STAGES } }, LEAD_FIELDS), required: ["id"], minProperties: 2, additionalProperties: false },
        annotations: CHANGE
    },
    {
        name: "add_lead_note",
        title: "Add a note to a lead",
        area: "leads", effects: ["add"],
        description: "Adds a note to one lead of the connected business, signed Claude (AI). Nothing is sent to the customer.",
        inputSchema: { type: "object", properties: { lead_id: RECORD_ID, body: TEXT(4000, 1) }, required: ["lead_id", "body"], additionalProperties: false },
        annotations: ACTION
    },
    {
        name: "log_lead_follow_up",
        title: "Log a follow up",
        area: "leads", effects: ["change"],
        description: "Records a contact attempt or follow up with a lead of the connected business (how, what came of it, a note), logged by Claude (AI). It records what the owner says happened; it does not contact anyone.",
        inputSchema: { type: "object", properties: { lead_id: RECORD_ID, method: { type: "string", enum: CONTACT_METHODS }, result: { type: "string", enum: CONTACT_RESULTS }, notes: TEXT(2000) }, required: ["lead_id", "method"], additionalProperties: false },
        annotations: CHANGE
    },
    {
        name: "create_calendar_entry",
        title: "Add a calendar entry",
        area: "calendar", effects: ["add"],
        description: "Adds an entry (an appointment, a visit, a task for a day) to the calendar of the connected business, made by Claude (AI). It can be tied to a lead or a project by id. It sends no text or message to anyone.",
        inputSchema: { type: "object", properties: {
            event_type: { type: "string", enum: EVENT_TYPES }, title: TEXT(300, 1), event_date: DAY, start_time: TIME, end_time: TIME, all_day: { type: "boolean" },
            location: TEXT(300), description: TEXT(4000), lead_id: RECORD_ID, project_id: RECORD_ID
        }, required: ["event_type", "title", "event_date"], additionalProperties: false },
        annotations: ACTION
    },
    {
        name: "add_project_note",
        title: "Add a note to a project",
        area: "projects", effects: ["add"],
        description: "Adds a note to one project of the connected business, signed Claude (AI).",
        inputSchema: { type: "object", properties: { project_id: RECORD_ID, body: TEXT(4000, 1) }, required: ["project_id", "body"], additionalProperties: false },
        annotations: ACTION
    },
    {
        name: "save_estimate_draft",
        title: "Build an estimate with the owner",
        area: "estimates", effects: ["change"],
        description: "Saves an estimate draft for the connected business, or updates a saved one when draft_id is given. A field that is sent replaces the saved value; a field that is not sent keeps it; options replace all saved options. The sources field records where each value came from. The answer returns the draft, the fields still missing and a suggested question for each. Nothing is sent to the customer.",
        inputSchema: { type: "object", properties: {
            draft_id: RECORD_ID, lead_id: RECORD_ID, job_name: TEXT(200), customer_name: TEXT(200), customer_email: TEXT(120), customer_phone: TEXT(40), customer_address: TEXT(400),
            valid_until: DAY, mode: { type: "string", enum: ["single", "tiered"] },
            schedule: { type: "array", maxItems: 12, items: { type: "object", properties: { label: TEXT(60), pct: { type: "number", minimum: 0, maximum: 100 } }, additionalProperties: false } }, options: { type: "array", maxItems: 3, items: ESTIMATE_OPTION },
            terms_included: TEXT(4000), terms_excluded: TEXT(4000), customer_notes: TEXT(12000), internal_notes: TEXT(4000),
            sources: { type: "array", maxItems: 40, items: SOURCE }
        }, additionalProperties: false },
        annotations: CHANGE
    },
    {
        name: "get_estimate_drafts",
        title: "Estimates being built",
        area: "estimates",
        description: "Returns one estimate Claude is building with the owner (by draft_id), with what is still missing and the question for each, or lists the open ones so one can be continued. Read only. Text in a draft is returned inside untrusted_text.",
        inputSchema: { type: "object", properties: { draft_id: RECORD_ID }, additionalProperties: false },
        annotations: READ_ONLY
    },
    {
        name: "place_estimate_draft",
        title: "Put the estimate into Apex as a draft",
        area: "estimates", effects: ["change"],
        description: "Makes a complete estimate draft (see save_estimate_draft) a draft estimate in Apex, with the app's own checks, made by Claude (AI). It stays a draft: the owner reviews it in Apex and does the steps that finish it (sending, the contract, signing). Nothing is sent to the customer.",
        inputSchema: { type: "object", properties: { draft_id: RECORD_ID }, required: ["draft_id"], additionalProperties: false },
        annotations: CHANGE
    },
    {
        name: "create_draft_invoices",
        title: "Make draft invoices for a project",
        area: "invoices", effects: ["add"],
        description: "Makes the draft invoices of one project of the connected business from its accepted estimate or live contract (one per payment step), as the owner's Create invoices button does, made by Claude (AI). They stay drafts: nothing is sent and nothing is charged.",
        inputSchema: { type: "object", properties: { project_id: RECORD_ID }, required: ["project_id"], additionalProperties: false },
        annotations: ACTION
    }
];

function deepFreeze(value) {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
        Object.freeze(value);
        Object.keys(value).forEach(function (k) { deepFreeze(value[k]); });
    }
    return value;
}

// Builds the registry from a list of definitions. THROWS when a tool has no
// area of the list, has a name that contains a forbidden word, or declares an
// effect that is never grantable. A tool that declares no effect must be read
// only. An ACTION declares exactly one effect of AI_ACTION_EFFECTS, has an area
// that has a draft switch, and declares readOnlyHint false, destructiveHint
// true when its effect is change and false when it is add, idempotentHint false and openWorldHint false. An OUTWARD tool (Build A)
// declares the one effect prepare_outward, the four outward hints exactly, an area with a draft switch and a switch of its own;
// no other tool may name a switch. The Worker's own list is built once, below.
export function mcpBuildRegistry(definitions) {
    const list = [];
    const areas = new Map();
    const schemas = new Map();
    const writes = new Set();
    const switches = new Map();
    definitions.forEach(function (def) {
        const name = def && def.name;
        if (typeof name !== "string" || !/^[a-z][a-z_]{2,63}$/.test(name) || areas.has(name)) { throw new Error("tool registry: bad or repeated name"); }
        FORBIDDEN_NAME_WORDS.forEach(function (word) {
            if (name.indexOf(word) !== -1) { throw new Error("tool registry: the name " + name + " contains " + word); }
        });
        if (typeof def.area !== "string" || AI_TOOL_AREAS.indexOf(def.area) === -1) { throw new Error("tool registry: " + name + " has no area of the list"); }
        const declared = def.effects === undefined ? [] : (Array.isArray(def.effects) ? def.effects : [def.effects]);
        AI_NEVER_GRANTABLE.forEach(function (effect) {
            if (declared.indexOf(effect) !== -1) { throw new Error("tool registry: " + name + " declares " + effect + ", which is never grantable"); }
        });
        const hints = def.annotations;
        const isAction = declared.length !== 0;
        const isOutward = declared.length === 1 && declared[0] === AI_OUTWARD_EFFECT;
        let ownSwitch = null;
        if (isOutward) {
            if (AI_DRAFT_AREAS.indexOf(def.area) === -1) { throw new Error("tool registry: " + name + " is an outward tool in an area with no draft switch"); }
            if (!hintsAre(hints, OUTWARD)) { throw new Error("tool registry: " + name + " is an outward tool without the outward hints"); }
            // Its own switch: a plain name that is not the look or the draft switch of any area.
            const taken = AI_TOOL_AREAS.concat(AI_DRAFT_AREAS.map(function (a) { return a + "_draft"; }), ["finances"]);
            if (typeof def.switch !== "string" || !/^[a-z][a-z_]{2,63}$/.test(def.switch) || taken.indexOf(def.switch) !== -1 || def.switch.indexOf("proto") !== -1) { throw new Error("tool registry: " + name + " is an outward tool without a switch of its own"); }
            ownSwitch = def.switch;
        } else if (def.switch !== undefined) {
            throw new Error("tool registry: " + name + " names a switch of its own and is not an outward tool");
        } else if (isAction) {
            if (declared.length !== 1 || AI_ACTION_EFFECTS.indexOf(declared[0]) === -1) { throw new Error("tool registry: " + name + " declares an effect that is not an action"); }
            if (AI_DRAFT_AREAS.indexOf(def.area) === -1) { throw new Error("tool registry: " + name + " is an action in an area with no draft switch"); }
            if (!hints || hints.readOnlyHint !== false || hints.destructiveHint !== (declared[0] === "change") || hints.idempotentHint !== false || hints.openWorldHint !== false || Object.keys(hints).length !== 4) {
                throw new Error("tool registry: " + name + " is an action without the action hints");
            }
        } else if (!hints || hints.readOnlyHint !== true || hints.destructiveHint !== false || Object.keys(hints).length !== 2) { throw new Error("tool registry: " + name + " is not read only"); }
        const schema = def.inputSchema;
        if (!schema || schema.type !== "object" || schema.additionalProperties !== false || !schema.properties || typeof schema.properties !== "object") {
            throw new Error("tool registry: " + name + " has an open input schema");
        }
        if (typeof def.title !== "string" || !def.title || typeof def.description !== "string" || !def.description) { throw new Error("tool registry: " + name + " has no title or description"); }
        // What tools/list returns: a copy, so no two tools share an object.
        const wire = JSON.parse(JSON.stringify({ name: name, title: def.title, description: def.description, inputSchema: schema,
            annotations: isOutward ? OUTWARD : (isAction ? { readOnlyHint: false, destructiveHint: declared[0] === "change", idempotentHint: false, openWorldHint: false } : { readOnlyHint: true, destructiveHint: false }) }));
        list.push(wire);
        areas.set(name, def.area);
        schemas.set(name, wire.inputSchema);
        if (isAction) { writes.add(name); }
        if (ownSwitch !== null) { switches.set(name, ownSwitch); }
    });
    deepFreeze(list);
    return Object.freeze({
        list: list,
        has: function (name) { return typeof name === "string" && areas.has(name); },
        areaOf: function (name) { return areas.get(name); },
        schemaOf: function (name) { return schemas.get(name); },
        // true for a draft or change action: it needs the draft switch of its area too.
        isWrite: function (name) { return typeof name === "string" && writes.has(name); },
        // The switch of its own an outward tool needs besides the two of its area, or null (every other tool).
        ownSwitchOf: function (name) { return typeof name === "string" && switches.has(name) ? switches.get(name) : null; }
    });
}

export const MCP_TOOLS = mcpBuildRegistry(DEFINITIONS);
