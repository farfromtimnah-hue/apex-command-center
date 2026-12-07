// Apex connector for Claude: the ONLY connector code that runs a statement.
//
// No other connector code sees the database binding, a prepared statement, a
// table name or SQL text. This file takes the VERIFIED credential (or, for
// the owner's routes, the business id of the verified session) and exposes
// named functions. Each one holds fixed SQL text in MCP_STATEMENTS, binds the
// business id itself and uses bound parameters only. Every SELECT ends with
// LIMIT 50 or less; a subselect ends with LIMIT 1.
//
// It READS the owner's side (the business, its access switch, the login or
// Google account that approved, the people rows) and it WRITES only the
// connector's own tables, whose names start with ai_. There is no write tool.
//
// The wrapper counts the statements of one request (a batch counts each one)
// and sums the rows each one read and wrote, as D1 reports them. The caller
// passes how many statements the route may run.

import { mcpGenerationOk } from "./credential.mjs";

// Counted for a statement whose answer does not say how many rows it touched.
const ROWS_WHEN_UNKNOWN = 50;

// The guard every statement of the complete batch carries: the request of
// this business, with this cookie and this ticket, allowed, unused, not expired.
const REQUEST_GUARD = "EXISTS (SELECT 1 FROM ai_auth_requests WHERE id = ? AND client_id = ? AND cookie_hash = ? AND ticket_hash = ? AND decision = 'allow' AND used_at IS NULL AND expires_at > ? LIMIT 1)";

export const MCP_STATEMENTS = Object.freeze({
    connectionFor: "SELECT c.id, c.client_id, c.token_gen, c.resource, c.revoked_at, u.id AS ai_user_id, u.status, u.leads_on, u.calendar_on, u.projects_on, u.estimates_on, u.prices_on, u.finances_on FROM ai_connections c JOIN ai_users u ON u.id = c.ai_user_id AND u.client_id = c.client_id WHERE c.id = ? AND c.client_id = ? LIMIT 1",
    // ---- the owner checks (read only)
    ownerBusiness: "SELECT b.id, b.name, b.archived, (SELECT 1 FROM client_access_off WHERE client_id = ? LIMIT 1) AS access_off FROM clients b WHERE b.id = ? LIMIT 1",
    approverLogin: "SELECT l.username, l.role, l.seller_name, (SELECT 1 FROM client_login_off WHERE username = ? AND client_id = ? LIMIT 1) AS login_off FROM client_logins l WHERE l.username = ? AND l.client_id = ? LIMIT 1",
    approverGoogle: "SELECT u.email, u.role, (SELECT 1 FROM login_legacy_cutover WHERE client_id = ? LIMIT 1) AS cutover FROM users u WHERE u.email = ? AND u.client_id = ? LIMIT 1",
    peopleOfLogin: "SELECT id, status FROM login_people WHERE client_id = ? AND username = ? LIMIT 50",
    peopleOfOwner: "SELECT id, status FROM login_people WHERE client_id = ? AND role = 'client' LIMIT 50",
    // ---- a request to connect
    requestInsert: "INSERT OR IGNORE INTO ai_auth_requests (id, client_identity, redirect_uri, state, code_challenge, resource, scope, cookie_hash, client_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    requestRead: "SELECT id, client_id, created_at, expires_at, decided_at FROM ai_auth_requests WHERE id = ? AND client_id = ? LIMIT 1",
    requestAllow: "UPDATE ai_auth_requests SET decided_at = ?, decision = 'allow', approver_kind = ?, approver_key = ?, approver_person_id = ?, approver_role = ?, approved_at = ?, ticket_hash = ? WHERE id = ? AND client_id = ? AND decided_at IS NULL AND expires_at > ? RETURNING state",
    requestDeny: "UPDATE ai_auth_requests SET decided_at = ?, decision = 'deny' WHERE id = ? AND client_id = ? AND decided_at IS NULL AND expires_at > ? RETURNING state",
    // ---- complete: one batch, every statement under the same guard
    completeUser: "INSERT INTO ai_users (id, client_id, leads_on, calendar_on, projects_on, estimates_on, prices_on, finances_on, status, created_at, updated_at) SELECT ?, ?, 0, 0, 0, 0, 0, 0, 'pending', ?, ? WHERE " + REQUEST_GUARD,
    completeConnection: "INSERT INTO ai_connections (id, ai_user_id, client_id, approver_kind, approver_key, approver_person_id, approver_role, client_identity, redirect_uri, resource, code_challenge, approved_at, token_gen) SELECT r.id, r.id, r.client_id, r.approver_kind, r.approver_key, r.approver_person_id, r.approver_role, r.client_identity, r.redirect_uri, r.resource, r.code_challenge, r.approved_at, 0 FROM ai_auth_requests r WHERE r.id = ? AND r.client_id = ? AND r.cookie_hash = ? AND r.ticket_hash = ? AND r.decision = 'allow' AND r.used_at IS NULL AND r.expires_at > ? LIMIT 1",
    completeRevokeOthers: "UPDATE ai_connections SET revoked_at = ?, revoked_reason = ?, token_gen = token_gen + 1 WHERE client_id = ? AND id <> ? AND revoked_at IS NULL AND exchanged_at IS NULL AND " + REQUEST_GUARD,
    completeEndOthers: "UPDATE ai_users SET status = 'ended', updated_at = ? WHERE status = 'pending' AND status <> 'ended' AND client_id = ? AND id <> ? AND " + REQUEST_GUARD,
    completeUse: "UPDATE ai_auth_requests SET used_at = ? WHERE id = ? AND client_id = ? AND cookie_hash = ? AND ticket_hash = ? AND decision = 'allow' AND used_at IS NULL AND expires_at > ? RETURNING state"
});

const SWITCH_COLUMNS = Object.freeze({ leads: "leads_on", calendar: "calendar_on", projects: "projects_on", estimates: "estimates_on", prices: "prices_on", finances: "finances_on" });

function rowsOf(meta, key) {
    const n = meta ? meta[key] : undefined;
    return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : ROWS_WHEN_UNKNOWN;
}

function empty(value) {
    return value === null || value === undefined || value === "";
}

// env: the Worker's bindings.
// who: the answer of mcpVerify (ok true), or, for the owner's routes and the
//      revoke hooks, the business id of the verified session as text.
// origin: the connector's public origin (not needed in the owner form).
// limits: { statements, extra }: how many statements this request may run,
//      and how many more a revoke may add. The caller takes them from MCP_LIMITS.
export function mcpData(env, who, origin, limits) {
    const ownerForm = typeof who === "string";
    const credential = ownerForm ? null : who;
    if (ownerForm) {
        if (!who) { throw new Error("mcpData: no business"); }
    } else if (!credential || credential.ok !== true || typeof credential.businessId !== "string" || !credential.businessId ||
        typeof credential.connectionId !== "string" || !credential.connectionId || typeof origin !== "string" || !origin) {
        throw new Error("mcpData: no verified credential");
    }
    if (!limits || typeof limits.statements !== "number" || !(limits.statements > 0)) { throw new Error("mcpData: no statement limit"); }
    const businessId = ownerForm ? who : credential.businessId;
    const statementLimit = limits.statements;
    const extraLimit = typeof limits.extra === "number" && limits.extra > 0 ? limits.extra : 0;
    const tally = { statements: 0, rowsRead: 0, rowsWritten: 0 };
    let logged = false;

    function count(answer) {
        const meta = answer && typeof answer === "object" ? answer.meta : undefined;
        tally.rowsRead += rowsOf(meta, "rows_read");
        tally.rowsWritten += rowsOf(meta, "rows_written");
        if (!answer || !Array.isArray(answer.results)) { throw new Error("mcpData: no result list"); }
        const changes = meta && typeof meta.changes === "number" ? meta.changes : 0;
        return { rows: answer.results, changes: changes };
    }

    // One statement. A throw leaves the tally with the statement counted and
    // the unknown number of rows added. extra: this statement is a revoke.
    async function run(sql, binds, extra) {
        if (tally.statements >= statementLimit + (extra === true ? extraLimit : 0)) { throw new Error("mcpData: statement limit"); }
        tally.statements++;
        let answer = null;
        try {
            answer = await env.DB.prepare(sql).bind(...binds).all();
        } catch (e) {
            tally.rowsRead += ROWS_WHEN_UNKNOWN;
            throw e;
        }
        return count(answer);
    }
    async function read(sql, binds) {
        return (await run(sql, binds)).rows;
    }

    // Several statements as one transaction. Each one counts as a statement.
    async function batch(items) {
        if (tally.statements + items.length > statementLimit) { throw new Error("mcpData: statement limit"); }
        tally.statements += items.length;
        let answers = null;
        try {
            answers = await env.DB.batch(items.map(function (item) { return env.DB.prepare(item[0]).bind(...item[1]); }));
        } catch (e) {
            tally.rowsRead += ROWS_WHEN_UNKNOWN * items.length;
            throw e;
        }
        if (!Array.isArray(answers) || answers.length !== items.length) { throw new Error("mcpData: no batch result"); }
        return answers.map(count);
    }

    // The owner checks c, d and e, and the first half of b. approver:
    // { kind: "login" | "google", key: the username or the email }.
    // Three statements. A failed read throws: the caller answers UNAVAILABLE.
    // Answers { ok: false } for a CONFIRMED refusal, else
    // { ok: true, businessName, personId }.
    async function ownerCheck(approver) {
        if (!approver || (approver.kind !== "login" && approver.kind !== "google") || typeof approver.key !== "string" || !approver.key) { return { ok: false }; }
        const business = await read(MCP_STATEMENTS.ownerBusiness, [businessId, businessId]);
        const who2 = approver.kind === "login"
            ? await read(MCP_STATEMENTS.approverLogin, [approver.key, businessId, approver.key, businessId])
            : await read(MCP_STATEMENTS.approverGoogle, [businessId, approver.key, businessId]);
        const people = approver.kind === "login"
            ? await read(MCP_STATEMENTS.peopleOfLogin, [businessId, approver.key])
            : await read(MCP_STATEMENTS.peopleOfOwner, [businessId]);
        const verdict = ownerVerdict(approver.kind, business, who2, people);
        if (!verdict.ok) { return { ok: false }; }
        return { ok: true, businessName: typeof business[0].name === "string" ? business[0].name : "", personId: verdict.personId };
    }

    // A request to connect: written once by its id, then read back with the
    // business bound. null when there is no row for this business, when the
    // row is already decided, or when it is past its expiry.
    async function requestCreate(blob, nowIso) {
        await run(MCP_STATEMENTS.requestInsert, [blob.id, blob.client_id, blob.redirect_uri, blob.state, blob.code_challenge, blob.resource, blob.scope, blob.cookie_hash, businessId, nowIso, blob.exp]);
        const rows = await read(MCP_STATEMENTS.requestRead, [blob.id, businessId]);
        if (rows.length !== 1) { return null; }
        const row = rows[0];
        if (!empty(row.decided_at) || typeof row.expires_at !== "string" || !(row.expires_at > nowIso)) { return null; }
        return { id: row.id, createdAt: row.created_at };
    }

    // The owner's answer: one statement. { changed: true, state } only when
    // exactly one row changed.
    async function requestDecide(requestId, allow, fields, nowIso) {
        const done = allow === true
            ? await run(MCP_STATEMENTS.requestAllow, [nowIso, fields.approverKind, fields.approverKey, fields.approverPersonId, "client", nowIso, fields.ticketHash, requestId, businessId, nowIso])
            : await run(MCP_STATEMENTS.requestDeny, [nowIso, requestId, businessId, nowIso]);
        if (done.rows.length !== 1) { return { changed: false }; }
        return { changed: true, state: typeof done.rows[0].state === "string" ? done.rows[0].state : "" };
    }

    // /oauth/complete: one batch. The assistant's row and the connection are
    // created, every other connection of the business that was never
    // exchanged is revoked and its assistant row ended, and LAST the request
    // is marked used. { ok: true, state } only when that last statement
    // changed exactly one row.
    async function completeRequest(requestId, cookieHash, ticketHash, nowIso) {
        const guard = [requestId, businessId, cookieHash, ticketHash, nowIso];
        const done = await batch([
            [MCP_STATEMENTS.completeUser, [requestId, businessId, nowIso, nowIso].concat(guard)],
            [MCP_STATEMENTS.completeConnection, guard],
            [MCP_STATEMENTS.completeRevokeOthers, [nowIso, "replaced", businessId, requestId].concat(guard)],
            [MCP_STATEMENTS.completeEndOthers, [nowIso, businessId, requestId].concat(guard)],
            [MCP_STATEMENTS.completeUse, [nowIso].concat(guard)]
        ]);
        const last = done[done.length - 1];
        if (last.rows.length !== 1) { return { ok: false }; }
        return { ok: true, state: typeof last.rows[0].state === "string" ? last.rows[0].state : "" };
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
        if (!logged && tally.statements > 0) {
            logged = true;
            console.log("mcp_rows " + tally.statements + " " + tally.rowsRead + " " + tally.rowsWritten);
        }
        return { statements: tally.statements, rowsRead: tally.rowsRead, rowsWritten: tally.rowsWritten };
    }

    return { connectionFor: connectionFor, ownerCheck: ownerCheck, requestCreate: requestCreate, requestDecide: requestDecide, completeRequest: completeRequest, finish: finish };
}

// The owner checks on rows already read. business: the rows of ownerBusiness
// (or any row list that carries archived and access_off). approver: the rows
// of approverLogin or approverGoogle. people: the person rows.
//  b (first half): the business has no access off row.
//  c: the business exists and is not archived.
//  d: the login exists for this business with the owner role and no
//     salesperson name, it is not switched off, and its person rows are not
//     all disabled (no person row at all passes).
//  e: the Google account is the owner's for this business, the business has
//     no legacy cutover row, and the owner person rows are not all disabled.
export function ownerVerdict(kind, business, approver, people) {
    const no = { ok: false };
    if (!Array.isArray(business) || business.length !== 1 || !Array.isArray(approver) || approver.length !== 1 || !Array.isArray(people)) { return no; }
    const b = business[0];
    if (!("archived" in b) || !("access_off" in b)) { throw new Error("mcpData: owner column missing"); }
    if (b.archived !== 0 || !empty(b.access_off)) { return no; }
    const a = approver[0];
    if (kind === "login") {
        if (!("role" in a) || !("seller_name" in a) || !("login_off" in a)) { throw new Error("mcpData: owner column missing"); }
        if (!(empty(a.role) || a.role === "client") || !empty(a.seller_name) || !empty(a.login_off)) { return no; }
    } else if (kind === "google") {
        if (!("role" in a) || !("cutover" in a)) { throw new Error("mcpData: owner column missing"); }
        if (a.role !== "client" || !empty(a.cutover)) { return no; }
    } else {
        return no;
    }
    let personId = "";
    let live = 0;
    for (let i = 0; i < people.length; i++) {
        if (!("status" in people[i])) { throw new Error("mcpData: owner column missing"); }
        if (people[i].status !== "disabled") {
            live++;
            if (!personId && typeof people[i].id === "string") { personId = people[i].id; }
        }
    }
    if (people.length > 0 && live === 0) { return no; }
    if (!personId && people.length > 0 && typeof people[0].id === "string") { personId = people[0].id; }
    return { ok: true, personId: personId };
}
