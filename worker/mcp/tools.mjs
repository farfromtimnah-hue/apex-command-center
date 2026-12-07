// Apex connector for Claude: the tool list.
//
// Six fixed definitions, in a fixed order. Nothing in them comes from the
// database or from a request and nothing changes them at run time: they are
// frozen when this file loads. A test pins their SHA-256.
// Every tool is read only. The connector never has a write tool.

// The areas an owner can switch on for a tool. finances is a switch only: no
// tool has it as its area.
export const AI_TOOL_AREAS = Object.freeze(["leads", "calendar", "projects", "estimates", "prices"]);

// What the assistant can never be granted. No tool does any of these, and a
// definition that declares one of them stops the Worker from loading the list.
export const AI_NEVER_GRANTABLE = Object.freeze(["delete", "message_customers", "move_money", "sign_documents", "change_settings", "manage_people", "delete_account"]);

// A tool name that contains one of these words is refused.
const FORBIDDEN_NAME_WORDS = Object.freeze(["delete", "remove", "send", "message", "pay", "refund", "charge", "sign", "setting", "people", "invite", "account"]);

const CURSOR = { type: "string", maxLength: 200, pattern: "^[A-Za-z0-9_-]*$" };
const RECORD_ID = { type: "string", minLength: 1, maxLength: 64, pattern: "^[A-Za-z0-9_-]+$" };
const DAY = { type: "string", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" };
const READ_ONLY = { readOnlyHint: true, destructiveHint: false };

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
// area of the five, is not read only, declares any effect, or has a name that
// contains a forbidden word. The Worker's own list is built once, below.
export function mcpBuildRegistry(definitions) {
    const list = [];
    const areas = new Map();
    const schemas = new Map();
    definitions.forEach(function (def) {
        const name = def && def.name;
        if (typeof name !== "string" || !/^[a-z][a-z_]{2,63}$/.test(name) || areas.has(name)) { throw new Error("tool registry: bad or repeated name"); }
        FORBIDDEN_NAME_WORDS.forEach(function (word) {
            if (name.indexOf(word) !== -1) { throw new Error("tool registry: the name " + name + " contains " + word); }
        });
        if (typeof def.area !== "string" || AI_TOOL_AREAS.indexOf(def.area) === -1) { throw new Error("tool registry: " + name + " has no area of the five"); }
        const declared = def.effects === undefined ? [] : (Array.isArray(def.effects) ? def.effects : [def.effects]);
        AI_NEVER_GRANTABLE.forEach(function (effect) {
            if (declared.indexOf(effect) !== -1) { throw new Error("tool registry: " + name + " declares " + effect + ", which is never grantable"); }
        });
        if (declared.length !== 0) { throw new Error("tool registry: " + name + " declares an effect"); }
        const hints = def.annotations;
        if (!hints || hints.readOnlyHint !== true || hints.destructiveHint !== false || Object.keys(hints).length !== 2) { throw new Error("tool registry: " + name + " is not read only"); }
        const schema = def.inputSchema;
        if (!schema || schema.type !== "object" || schema.additionalProperties !== false || !schema.properties || typeof schema.properties !== "object") {
            throw new Error("tool registry: " + name + " has an open input schema");
        }
        if (typeof def.title !== "string" || !def.title || typeof def.description !== "string" || !def.description) { throw new Error("tool registry: " + name + " has no title or description"); }
        // What tools/list returns: a copy, so no two tools share an object.
        const wire = JSON.parse(JSON.stringify({ name: name, title: def.title, description: def.description, inputSchema: schema, annotations: { readOnlyHint: true, destructiveHint: false } }));
        list.push(wire);
        areas.set(name, def.area);
        schemas.set(name, wire.inputSchema);
    });
    deepFreeze(list);
    return Object.freeze({
        list: list,
        has: function (name) { return typeof name === "string" && areas.has(name); },
        areaOf: function (name) { return areas.get(name); },
        schemaOf: function (name) { return schemas.get(name); }
    });
}

export const MCP_TOOLS = mcpBuildRegistry(DEFINITIONS);
