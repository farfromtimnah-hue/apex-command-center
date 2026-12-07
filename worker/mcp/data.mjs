// Apex connector for Claude: the ONLY connector code that runs a statement.
//
// No other connector code sees the database binding, a prepared statement, a
// table name or SQL text. This file takes the VERIFIED credential and exposes
// named read functions. Each one holds fixed SQL text, binds the business id
// itself, uses bound parameters only and ends with LIMIT 50 or less.
// It only reads: there is no INSERT, UPDATE or DELETE here and no write tool.
//
// The wrapper counts the statements of one call and sums the rows each one
// read and wrote, as D1 reports them. It refuses a 4th statement.
//
// RUN 2 WILL ADD the full owner checks here: the business is not turned off,
// and the person who approved the connection is still the owner. Until then
// the branch must not be merged or deployed.

import { mcpGenerationOk } from "./credential.mjs";

const STATEMENTS_PER_CALL = 3;
// Counted for a statement whose answer does not say how many rows it touched.
const ROWS_WHEN_UNKNOWN = 50;

export const MCP_STATEMENTS = Object.freeze({
    connectionFor: "SELECT c.id, c.client_id, c.token_gen, c.resource, c.revoked_at, u.id AS ai_user_id, u.status, u.leads_on, u.calendar_on, u.projects_on, u.estimates_on, u.prices_on, u.finances_on FROM ai_connections c JOIN ai_users u ON u.id = c.ai_user_id AND u.client_id = c.client_id WHERE c.id = ? AND c.client_id = ? LIMIT 1"
});

const SWITCH_COLUMNS = Object.freeze({ leads: "leads_on", calendar: "calendar_on", projects: "projects_on", estimates: "estimates_on", prices: "prices_on", finances: "finances_on" });

function rowsOf(meta, key) {
    const n = meta ? meta[key] : undefined;
    return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : ROWS_WHEN_UNKNOWN;
}

// env: the Worker's bindings. credential: the answer of mcpVerify (ok true).
// origin: the connector's public origin.
export function mcpData(env, credential, origin) {
    if (!credential || credential.ok !== true || typeof credential.businessId !== "string" || !credential.businessId ||
        typeof credential.connectionId !== "string" || !credential.connectionId || typeof origin !== "string" || !origin) {
        throw new Error("mcpData: no verified credential");
    }
    const tally = { statements: 0, rowsRead: 0, rowsWritten: 0 };
    let logged = false;

    // One statement. A throw leaves the tally with the statement counted and
    // the unknown number of rows added.
    async function read(sql, binds) {
        if (tally.statements >= STATEMENTS_PER_CALL) { throw new Error("mcpData: statement limit"); }
        tally.statements++;
        let answer = null;
        try {
            answer = await env.DB.prepare(sql).bind(...binds).all();
        } catch (e) {
            tally.rowsRead += ROWS_WHEN_UNKNOWN;
            throw e;
        }
        const meta = answer && typeof answer === "object" ? answer.meta : undefined;
        tally.rowsRead += rowsOf(meta, "rows_read");
        tally.rowsWritten += rowsOf(meta, "rows_written");
        if (!answer || !Array.isArray(answer.results)) { throw new Error("mcpData: no result list"); }
        return answer.results;
    }

    // The connection check: the first statement of every call. Throws when
    // the read fails (a missing table or column included): the caller answers
    // UNAVAILABLE. Otherwise { ok: false } or { ok: true, switches }.
    async function connectionFor() {
        const rows = await read(MCP_STATEMENTS.connectionFor, [credential.connectionId, credential.businessId]);
        if (rows.length !== 1) { return { ok: false }; }
        const row = rows[0];
        if (row.revoked_at !== null && row.revoked_at !== undefined && row.revoked_at !== "") { return { ok: false }; }
        if (row.resource !== origin + "/mcp") { return { ok: false }; }
        if (row.status !== "active") { return { ok: false }; }
        // The second generation check. (The first one is in the counter object.)
        if (mcpGenerationOk(credential, row) !== true) { return { ok: false }; }
        const switches = {};
        Object.keys(SWITCH_COLUMNS).forEach(function (area) {
            // On only when the value is exactly 1. A missing column is a failed read.
            if (!(SWITCH_COLUMNS[area] in row)) { throw new Error("mcpData: switch column missing"); }
            switches[area] = row[SWITCH_COLUMNS[area]] === 1;
        });
        return { ok: true, switches: Object.freeze(switches) };
    }

    // The end of the call: writes the one allowed log line (the fixed word
    // mcp_rows, then statements, rows read, rows written) and answers the tally.
    function finish() {
        if (!logged) {
            logged = true;
            console.log("mcp_rows " + tally.statements + " " + tally.rowsRead + " " + tally.rowsWritten);
        }
        return { statements: tally.statements, rowsRead: tally.rowsRead, rowsWritten: tally.rowsWritten };
    }

    return { connectionFor: connectionFor, finish: finish };
}
