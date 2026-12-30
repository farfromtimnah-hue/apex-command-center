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
// passes how many statements the route may run and how many rows the request
// may have read before its next statement (the read cap).

import { mcpGenerationOk } from "./credential.mjs";

// Counted for a statement whose answer does not say how many rows it touched.
const ROWS_WHEN_UNKNOWN = 50;
// Counted for a statement that was refused by a key conflict (the log writer
// tries the next seq): the database looked at the one key and wrote nothing.
// A conflict is a known outcome, so it does not count as an unknown read and
// the retry still fits under the read cap of its route.
const ROWS_ON_CONFLICT = 2;
const CONFLICT = /UNIQUE|PRIMARY KEY|constraint/i;
// The fixed word a draft holds in placed_estimate_id while ONE call is placing it (bound, never in a statement).
const DRAFT_CLAIM = "placing";

// The guard every statement of the complete batch carries: the request of
// this business, with this cookie and this ticket, allowed, unused, not expired.
const REQUEST_GUARD = "EXISTS (SELECT 1 FROM ai_auth_requests WHERE id = ? AND client_id = ? AND cookie_hash = ? AND ticket_hash = ? AND decision = 'allow' AND used_at IS NULL AND expires_at > ? LIMIT 1)";

// The guard of the code exchange: the connection of this business, not
// revoked and never exchanged.
const EXCHANGE_GUARD = "EXISTS (SELECT 1 FROM ai_connections WHERE id = ? AND client_id = ? AND revoked_at IS NULL AND exchanged_at IS NULL LIMIT 1)";

// The roles that may connect besides the owner ("client"). A salesperson is
// not one yet: the tools read the whole business.
const PERSON_ROLES = Object.freeze(["partner", "staff_finance", "staff"]);

// THE SAME PERSON. The owner is one person however they sign in. Anybody else is their sign in name. Binds: owner (1 or 0), owner
// (1 or 0), the sign in name.
const SAME_PERSON = "((? = 1 AND COALESCE(approver_role, 'client') = 'client') OR (? = 0 AND COALESCE(approver_role, 'client') <> 'client' AND approver_key = ?))";

// BUILD A (2026-12-29): THE SAME APP. There are two apps: Claude (the claude.ai return address, with Claude's
// own id or the pasted one) and Claude Code (its own published id with a return address on the person's
// computer). The app of a connection is worked out HERE, inside the SQL, from the two columns stored when the
// connection was made (client_identity and redirect_uri): never from anything a token request carries.
// A row is Claude Code only when its stored id is Claude Code's AND its stored address is not claude.ai's;
// every other row, one with nothing stored included, is Claude. The two values are bound, and they are the
// Worker's own two constants (a test compares them).
export const MCP_APP_MARKS = Object.freeze({ codeIdentity: "https://claude.ai/oauth/claude-code-client-metadata", claudeBack: "https://claude.ai/api/mcp/auth_callback" });
// 1 when the row of that alias is Claude Code, else 0. Binds: the Claude Code id, the claude.ai address.
function appIsCode(alias) { return "IFNULL(" + alias + ".client_identity = ? AND " + alias + ".redirect_uri <> ?, 0)"; }
const APP_BINDS = Object.freeze([MCP_APP_MARKS.codeIdentity, MCP_APP_MARKS.claudeBack]);

// The same rule between a connection row and the NEW one (by its id and its
// business): the same person AND the same app. A new connection ends only an
// older one of both. Binds: the new connection id, the business, then the app
// binds twice (the new row, the older row).
const SAME_AS_NEW = "EXISTS (SELECT 1 FROM ai_connections n WHERE n.id = ? AND n.client_id = ? AND (COALESCE(n.approver_role, 'client') = 'client') = (COALESCE(ai_connections.approver_role, 'client') = 'client') AND (COALESCE(n.approver_role, 'client') = 'client' OR n.approver_key = ai_connections.approver_key) AND " + appIsCode("n") + " = " + appIsCode("ai_connections") + " LIMIT 1)";

// The assistant row of a connection of the same person as the new one. An
// assistant row and its connection have the same id (completeConnection), so
// each is one look by the key: the connection history is never walked.
// Binds: the new connection id, the business, the business, then the app binds twice (the new row, the older row).
const USER_OF_SAME_AS_NEW = "EXISTS (SELECT 1 FROM ai_connections n CROSS JOIN ai_connections c WHERE n.id = ? AND n.client_id = ? AND c.id = ai_users.id AND c.client_id = ? AND (COALESCE(n.approver_role, 'client') = 'client') = (COALESCE(c.approver_role, 'client') = 'client') AND (COALESCE(n.approver_role, 'client') = 'client' OR n.approver_key = c.approver_key) AND " + appIsCode("n") + " = " + appIsCode("c") + " LIMIT 1)";

// The six switches, by area name. In code the price list area is prices.
// Actions build: two more LOOK switches (invoices, documents) and one DRAFT
// switch per area that has draft or change actions (the key is the area name
// and _draft). A draft switch counts only with the look switch of its area.
const SWITCH_COLUMNS = Object.freeze({ leads: "leads_on", calendar: "calendar_on", projects: "projects_on", estimates: "estimates_on", prices: "prices_on", finances: "finances_on",
    invoices: "invoices_on", documents: "documents_on",
    leads_draft: "leads_draft", calendar_draft: "calendar_draft", projects_draft: "projects_draft", estimates_draft: "estimates_draft", invoices_draft: "invoices_draft", documents_draft: "documents_draft" });
const AREAS = Object.freeze(Object.keys(SWITCH_COLUMNS));

// The one statement of a save of the switches, for all the offs (to = 0) or
// all the ons (to = 1). Six flags pick the columns to set; the row is the
// assistant row of the LIVE connection, never picked by status alone; the last
// condition makes a repeat match no row.
// BUILD A: one person may now hold two live connections (Claude and Claude
// Code), so "the caller's own" is never an unpredictable one of the two. The
// first subselect finds the connection named by its id, or, with no id, the
// caller's own CLAUDE connection; only when that finds nothing does the second
// find the caller's own other one (which is then Claude Code). Each can match
// at most one live row, so no ORDER BY is needed.
function controlsText(to) {
    const from = to === 1 ? 0 : 1;
    const live = "SELECT ai_user_id FROM ai_connections WHERE client_id = ? AND revoked_at IS NULL AND exchanged_at IS NOT NULL AND ";
    return "UPDATE ai_users SET " + AREAS.map(function (a) { return SWITCH_COLUMNS[a] + " = CASE WHEN ? = 1 THEN " + to + " ELSE " + SWITCH_COLUMNS[a] + " END"; }).join(", ") +
        " WHERE client_id = ? AND id = COALESCE((" + live + "(id = ? OR (? = 1 AND " + SAME_PERSON + " AND " + appIsCode("ai_connections") + " = 0)) LIMIT 1), (" + live + "? = 1 AND " + SAME_PERSON + " LIMIT 1)) AND (" +
        AREAS.map(function (a) { return "(? = 1 AND " + SWITCH_COLUMNS[a] + " = " + from + ")"; }).join(" OR ") + ")";
}

// The revoke of J3, with the condition its caller adds.
const REVOKE = "UPDATE ai_connections SET revoked_at = ?, revoked_reason = ?, token_gen = token_gen + 1 WHERE client_id = ? AND revoked_at IS NULL";

export const MCP_STATEMENTS = Object.freeze({
    // ---- the owner checks (read only)
    ownerBusiness: "SELECT b.id, b.name, b.archived, (SELECT 1 FROM client_access_off WHERE client_id = ? LIMIT 1) AS access_off FROM clients b WHERE b.id = ? LIMIT 1",
    approverLogin: "SELECT l.username, l.role, l.seller_name, (SELECT 1 FROM client_login_off WHERE username = ? AND client_id = ? LIMIT 1) AS login_off FROM client_logins l WHERE l.username = ? AND l.client_id = ? LIMIT 1",
    approverGoogle: "SELECT u.email, u.role, (SELECT 1 FROM login_legacy_cutover WHERE client_id = ? LIMIT 1) AS cutover FROM users u WHERE u.email = ? AND u.client_id = ? LIMIT 1",
    peopleOfLogin: "SELECT id, status FROM login_people WHERE client_id = ? AND username = ? LIMIT 50",
    peopleOfOwner: "SELECT id, status FROM login_people WHERE client_id = ? AND role = 'client' LIMIT 50",
    // The one person a connection row names, by primary key: one row, whatever the size of the business.
    personById: "SELECT id, username, role, status FROM login_people WHERE id = ? AND client_id = ? LIMIT 1",
    // The ACTIVE people of a business, read once when its owner approves a
    // connection. At most 16 index entries (MCP_LIMITS.activePeopleMost).
    activePeople: "SELECT COUNT(*) AS n FROM (SELECT 1 FROM login_people WHERE client_id = ? AND status = 'active' LIMIT 16) LIMIT 1",
    // A person's own switches: the row of their old style login and the row of
    // their person record. Only the owner needs none.
    personPerms: "SELECT person_key, files_own, files_all, files_private, money, see_costs, prices, as_before, connect_ai, ai_others FROM cf_person_perms WHERE client_id = ? AND person_key IN (?, (SELECT id FROM login_people WHERE client_id = ? AND username = ? LIMIT 1)) LIMIT 2",
    // ---- a request to connect
    requestInsert: "INSERT OR IGNORE INTO ai_auth_requests (id, client_identity, redirect_uri, state, code_challenge, resource, scope, cookie_hash, client_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    requestRead: "SELECT id, client_id, created_at, expires_at, decided_at FROM ai_auth_requests WHERE id = ? AND client_id = ? LIMIT 1",
    requestAllow: "UPDATE ai_auth_requests SET decided_at = ?, decision = 'allow', approver_kind = ?, approver_key = ?, approver_person_id = ?, approver_role = ?, approved_at = ?, ticket_hash = ? WHERE id = ? AND client_id = ? AND decided_at IS NULL AND expires_at > ? RETURNING state, client_identity, redirect_uri",
    requestDeny: "UPDATE ai_auth_requests SET decided_at = ?, decision = 'deny' WHERE id = ? AND client_id = ? AND decided_at IS NULL AND expires_at > ? RETURNING state, client_identity, redirect_uri",
    // Build A: the app id and the return address saved for one request, read before /oauth/complete writes anything.
    requestBack: "SELECT client_identity, redirect_uri FROM ai_auth_requests WHERE id = ? AND client_id = ? LIMIT 1",
    // ---- complete: one batch, every statement under the same guard
    completeUser: "INSERT INTO ai_users (id, client_id, leads_on, calendar_on, projects_on, estimates_on, prices_on, finances_on, status, created_at, updated_at) SELECT ?, ?, 0, 0, 0, 0, 0, 0, 'pending', ?, ? WHERE " + REQUEST_GUARD,
    completeConnection: "INSERT INTO ai_connections (id, ai_user_id, client_id, approver_kind, approver_key, approver_person_id, approver_role, client_identity, redirect_uri, resource, code_challenge, approved_at, token_gen) SELECT r.id, r.id, r.client_id, r.approver_kind, r.approver_key, r.approver_person_id, r.approver_role, r.client_identity, r.redirect_uri, r.resource, r.code_challenge, r.approved_at, 0 FROM ai_auth_requests r WHERE r.id = ? AND r.client_id = ? AND r.cookie_hash = ? AND r.ticket_hash = ? AND r.decision = 'allow' AND r.used_at IS NULL AND r.expires_at > ? LIMIT 1",
    completeRevokeOthers: "UPDATE ai_connections SET revoked_at = ?, revoked_reason = ?, token_gen = token_gen + 1 WHERE client_id = ? AND id <> ? AND revoked_at IS NULL AND exchanged_at IS NULL AND " + SAME_AS_NEW + " AND " + REQUEST_GUARD,
    completeEndOthers: "UPDATE ai_users SET status = 'ended', updated_at = ? WHERE status = 'pending' AND status <> 'ended' AND client_id = ? AND id <> ? AND " + USER_OF_SAME_AS_NEW + " AND " + REQUEST_GUARD,
    completeUse: "UPDATE ai_auth_requests SET used_at = ? WHERE id = ? AND client_id = ? AND cookie_hash = ? AND ticket_hash = ? AND decision = 'allow' AND used_at IS NULL AND expires_at > ? RETURNING state",
    // ---- one connection with its assistant row, its business and the access switch
    connectionFull: "SELECT c.id, c.client_id, c.token_gen, c.resource, c.redirect_uri, c.client_identity, c.code_challenge, c.revoked_at, c.exchanged_at, c.approver_kind, c.approver_key, c.approver_person_id, c.approver_role, u.status, u.leads_on, u.calendar_on, u.projects_on, u.estimates_on, u.prices_on, u.finances_on, u.invoices_on, u.documents_on, u.leads_draft, u.calendar_draft, u.projects_draft, u.estimates_draft, u.invoices_draft, u.documents_draft, b.archived, (SELECT 1 FROM client_access_off WHERE client_id = ? LIMIT 1) AS access_off, (SELECT 1 FROM client_access_history h WHERE h.client_id = ? AND h.action = 'off' AND h.at > c.approved_at LIMIT 1) AS off_since FROM ai_connections c JOIN ai_users u ON u.id = c.ai_user_id AND u.client_id = c.client_id LEFT JOIN clients b ON b.id = c.client_id WHERE c.id = ? AND c.client_id = ? LIMIT 1",
    // ---- the code exchange: one batch, the connection update LAST
    exchangeActivate: "UPDATE ai_users SET status = 'active', updated_at = ? WHERE id = ? AND client_id = ? AND " + EXCHANGE_GUARD,
    exchangeRevokeOthers: "UPDATE ai_connections SET revoked_at = ?, revoked_reason = ?, token_gen = token_gen + 1 WHERE client_id = ? AND id <> ? AND revoked_at IS NULL AND " + SAME_AS_NEW + " AND " + EXCHANGE_GUARD + " RETURNING id, exchanged_at",
    exchangeEndOthers: "UPDATE ai_users SET status = 'ended', updated_at = ? WHERE status <> 'ended' AND client_id = ? AND id <> ? AND " + USER_OF_SAME_AS_NEW + " AND " + EXCHANGE_GUARD,
    exchangeFinish: "UPDATE ai_connections SET exchanged_at = ?, token_gen = (SELECT COALESCE(MAX(token_gen), 0) + 1 FROM ai_connections WHERE client_id = ? LIMIT 1) WHERE id = ? AND client_id = ? AND revoked_at IS NULL AND exchanged_at IS NULL RETURNING token_gen",
    // ---- the revoke: writes only when something changes
    revokeOne: REVOKE + " AND id = ? RETURNING id, exchanged_at",
    revokeAll: REVOKE + " RETURNING id, exchanged_at",
    revokeByKey: REVOKE + " AND approver_key = ? AND approver_kind = ? RETURNING id, exchanged_at",
    revokeByPerson: REVOKE + " AND approver_person_id = ? RETURNING id, exchanged_at",
    revokeByKind: REVOKE + " AND approver_kind = ? RETURNING id, exchanged_at",
    revokeMine: REVOKE + " AND " + SAME_PERSON + " RETURNING id, exchanged_at",
    // ---- a connection's switches: all the offs are one statement, all the ons are one
    controlsOff: controlsText(0),
    controlsOn: controlsText(1),
    // ---- the card (read only): every live connection of the business, with the person's name
    cardConnection: "SELECT c.id, c.exchanged_at, c.last_used_at, c.approver_key, c.approver_role, " + appIsCode("c") + " AS is_code, p.display_name, u.leads_on, u.calendar_on, u.projects_on, u.estimates_on, u.prices_on, u.finances_on, u.invoices_on, u.documents_on, u.leads_draft, u.calendar_draft, u.projects_draft, u.estimates_draft, u.invoices_draft, u.documents_draft FROM ai_connections c JOIN ai_users u ON u.id = c.ai_user_id AND u.client_id = c.client_id LEFT JOIN login_people p ON p.id = c.approver_person_id AND p.client_id = c.client_id WHERE c.client_id = ? AND c.revoked_at IS NULL AND c.exchanged_at IS NOT NULL LIMIT 20",
    cardLog: "SELECT at, tool, result, connection_id FROM ai_action_log WHERE client_id = ? ORDER BY seq DESC LIMIT 20",
    // Build A: a person may hold two live connections; the second place is bound as the empty text when there is one.
    cardLogMine: "SELECT at, tool, result, connection_id FROM ai_action_log WHERE client_id = ? AND connection_id IN (?, ?) ORDER BY seq DESC LIMIT 20",
    // ---- the log: add only
    logLast: "SELECT seq FROM ai_action_log WHERE client_id = ? ORDER BY seq DESC LIMIT 1",
    logInsert: "INSERT INTO ai_action_log (client_id, seq, at, tool, arg_names, result) VALUES (?, ?, ?, ?, ?, ?)",
    // The row of a tool call: the same writer, with the connection and the sizes.
    logInsertCall: "INSERT INTO ai_action_log (client_id, seq, at, connection_id, ai_user_id, oauth_client, tool, arg_names, result, error_code, result_bytes, rows_read, rows_written) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    // ---- THE READS OF THE SIX TOOLS. Each binds the business. Each names its
    // columns: never every column, never a token, a link, a commission or a
    // location. A statement whose name ends in Finance is the same read with
    // the money columns: it runs only when the owner switched finances on.
    leadsPage: "SELECT rowid AS pos, id, estagio, data_lead, data_contato, followups, stage_changed_at, created_at, paused_until, cliente, servico, origem, created_by, proxima_acao, vendedor, city FROM gm_leads WHERE client_id = ? AND rowid < ? AND merged_into_lead_id IS NULL ORDER BY rowid DESC LIMIT 50",
    leadsPageFinance: "SELECT rowid AS pos, id, estagio, data_lead, data_contato, followups, stage_changed_at, created_at, paused_until, cliente, servico, origem, created_by, proxima_acao, vendedor, city, valor FROM gm_leads WHERE client_id = ? AND rowid < ? AND merged_into_lead_id IS NULL ORDER BY rowid DESC LIMIT 50",
    leadOne: "SELECT id, estagio, data_lead, data_contato, followups, stage_changed_at, created_at, data_estimate, paused_until, cliente, servico, origem, created_by, proxima_acao, vendedor, city, telefone, email, address, addr_city, addr_state, addr_zip, servico_desc, observacao, lost_reason FROM gm_leads WHERE id = ? AND client_id = ? AND merged_into_lead_id IS NULL LIMIT 1",
    leadOneFinance: "SELECT id, estagio, data_lead, data_contato, followups, stage_changed_at, created_at, data_estimate, paused_until, cliente, servico, origem, created_by, proxima_acao, vendedor, city, telefone, email, address, addr_city, addr_state, addr_zip, servico_desc, observacao, lost_reason, valor, contract_price_cents, final_total_cents, material, mao_de_obra, outros, custo_administrativo, status_financiamento, finance_status FROM gm_leads WHERE id = ? AND client_id = ? AND merged_into_lead_id IS NULL LIMIT 1",
    leadNotes: "SELECT rowid AS pos, created_at, body, created_by FROM gm_notes WHERE parent_type = ? AND parent_id = ? AND client_id = ? AND (created_at, rowid) < (?, ?) ORDER BY created_at DESC, rowid DESC LIMIT 50",
    leadContacts: "SELECT rowid AS pos, method, result, logged_at, notes, objection, logged_by FROM gm_lead_contacts WHERE lead_id = ? AND client_id = ? AND (logged_at, rowid) < (?, ?) ORDER BY logged_at DESC, rowid DESC LIMIT 50",
    eventsPage: "SELECT rowid AS pos, id, event_type, event_date, start_time, end_time, all_day, job_id, lead_id, title, location, assigned_to FROM gm_events WHERE client_id = ? AND event_date >= ? AND event_date <= ? AND (event_date > ? OR rowid > ?) ORDER BY event_date, rowid LIMIT 26",
    jobOne: "SELECT id, status, inicio, prazo_previsto, entrega_real, mes_entrega, lead_id, obra, job_name, addr_city FROM gm_jobs WHERE id = ? AND client_id = ? LIMIT 1",
    jobOneFinance: "SELECT id, status, inicio, prazo_previsto, entrega_real, mes_entrega, lead_id, obra, job_name, addr_city, valor, contract_price_cents, final_total_cents, material, mao_de_obra, outros, custo_administrativo FROM gm_jobs WHERE id = ? AND client_id = ? LIMIT 1",
    jobsPage: "SELECT rowid AS pos, id, status, inicio, prazo_previsto, entrega_real, mes_entrega, lead_id, obra, job_name, addr_city FROM gm_jobs WHERE client_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT 50",
    jobsPageFinance: "SELECT rowid AS pos, id, status, inicio, prazo_previsto, entrega_real, mes_entrega, lead_id, obra, job_name, addr_city, valor, contract_price_cents, final_total_cents, material, mao_de_obra, outros, custo_administrativo FROM gm_jobs WHERE client_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT 50",
    estimatesPage: "SELECT rowid AS pos, id, number, revision, status, mode, accepted_option_id, lead_id, valid_until, sent_at, first_viewed_at, last_viewed_at, responded_at, accepted_at, created_at, job_name, customer_name, change_request_text, decline_reason FROM gm_estimates WHERE client_id = ? AND (created_at, rowid) < (?, ?) ORDER BY created_at DESC, rowid DESC LIMIT 16",
    // Only with finances on: the options of the estimates of one page (15 ids at most).
    estimateOptions: "SELECT o.id, o.estimate_id, o.tier, o.total_cents FROM gm_estimate_options o CROSS JOIN gm_estimates e ON e.id = o.estimate_id AND e.client_id = ? WHERE o.estimate_id IN (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ORDER BY o.estimate_id, o.sort_order LIMIT 50",
    pricesFirst: "SELECT rowid AS pos, id, unit, kind, item, category, description FROM gm_pricing WHERE client_id = ? ORDER BY sort_order, item, rowid LIMIT 26",
    pricesFirstFinance: "SELECT rowid AS pos, id, unit, kind, item, category, description, price, cost_breakdown FROM gm_pricing WHERE client_id = ? ORDER BY sort_order, item, rowid LIMIT 26",
    pricesAfter: "SELECT rowid AS pos, id, unit, kind, item, category, description FROM gm_pricing WHERE client_id = ? AND (sort_order, item, rowid) > (SELECT sort_order, item, rowid FROM gm_pricing WHERE rowid = ? AND client_id = ? LIMIT 1) ORDER BY sort_order, item, rowid LIMIT 26",
    pricesAfterFinance: "SELECT rowid AS pos, id, unit, kind, item, category, description, price, cost_breakdown FROM gm_pricing WHERE client_id = ? AND (sort_order, item, rowid) > (SELECT sort_order, item, rowid FROM gm_pricing WHERE rowid = ? AND client_id = ? LIMIT 1) ORDER BY sort_order, item, rowid LIMIT 26",
    // ---- the purge of the action log (the scheduled job). These know no
    // business of a request: they walk the log by its primary key, one
    // business at a time, and each carries its own fixed bound.
    // ---- actions build: the log row of a draft or change action names the record it made or changed
    logInsertWrite: "INSERT INTO ai_action_log (client_id, seq, at, connection_id, ai_user_id, oauth_client, tool, arg_names, record_ids, result, error_code, result_bytes, rows_read, rows_written) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    // ---- an estimate built with the owner (ai_estimate_drafts), always bound to the business
    // A new draft is written only while the business holds fewer than 20 open ones (security review: the table never grows without limit).
    estDraftInsert: "INSERT INTO ai_estimate_drafts (id, client_id, lead_id, body, sources, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM ai_estimate_drafts WHERE client_id = ? AND placed_estimate_id IS NULL LIMIT 1 OFFSET 19)",
    estDraftUpdate: "UPDATE ai_estimate_drafts SET lead_id = ?, body = ?, sources = ?, updated_at = ? WHERE id = ? AND client_id = ? AND placed_estimate_id IS NULL",
    estDraftOne: "SELECT id, lead_id, body, sources, created_at, updated_at, placed_estimate_id, placed_at FROM ai_estimate_drafts WHERE id = ? AND client_id = ? LIMIT 1",
    estDraftsOpen: "SELECT id, lead_id, body, updated_at FROM ai_estimate_drafts WHERE client_id = ? AND placed_estimate_id IS NULL ORDER BY updated_at DESC LIMIT 20",
    estDraftPlaced: "UPDATE ai_estimate_drafts SET placed_estimate_id = ?, placed_at = ?, updated_at = ? WHERE id = ? AND client_id = ? AND placed_estimate_id IS NULL",
    // Placing a draft (security review): estDraftPlaced first CLAIMS it with the fixed word placing, so two calls at once
    // cannot both place it (the word is bound). Then the claim becomes the estimate's id, or, when the app refused, the draft is given back.
    estDraftFinish: "UPDATE ai_estimate_drafts SET placed_estimate_id = ?, placed_at = ?, updated_at = ? WHERE id = ? AND client_id = ? AND placed_estimate_id = ?",
    estDraftRelease: "UPDATE ai_estimate_drafts SET placed_estimate_id = NULL, placed_at = NULL, updated_at = ? WHERE id = ? AND client_id = ? AND placed_estimate_id = ?",
    // ---- small reads a draft action needs before it calls the app
    estimateState: "SELECT id, status, lead_id FROM gm_estimates WHERE id = ? AND client_id = ? LIMIT 1",
    leadExists: "SELECT id FROM gm_leads WHERE id = ? AND client_id = ? AND merged_into_lead_id IS NULL LIMIT 1",
    // A lead that was merged into another: a hidden copy nothing is written on.
    leadMerged: "SELECT id FROM gm_leads WHERE id = ? AND client_id = ? AND merged_into_lead_id IS NOT NULL LIMIT 1",
    // The phone and the email a lead holds now (security review: an action never replaces one that is set).
    leadContact: "SELECT telefone, email FROM gm_leads WHERE id = ? AND client_id = ? AND merged_into_lead_id IS NULL LIMIT 1",
    priceRates: "SELECT id, price FROM gm_pricing WHERE client_id = ? AND id IN (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) LIMIT 30",
    purgeNextBusiness: "SELECT client_id FROM ai_action_log WHERE client_id > ? ORDER BY client_id LIMIT 1",
    businessExists: "SELECT 1 AS here FROM clients WHERE id = ? LIMIT 1",
    // purgeOld removes the old rows among the 50 lowest sequence numbers that are
    // left for that business (the log is written in order, so the lowest are the
    // oldest). Measured in local D1 through a Worker: this range form reads 2
    // rows for each row it deletes; the form "seq IN (SELECT ... LIMIT 50)" read 4.
    purgeOld: "DELETE FROM ai_action_log WHERE client_id = ? AND at < ? AND seq < (SELECT seq + 50 FROM ai_action_log WHERE client_id = ? ORDER BY seq LIMIT 1)",
    // ---- the mark of an urgent alert: one row per kind. It changes a row only
    // when the last alert of that kind is older than the time bound last.
    // It binds no business: its bound is the primary key (one row).
    alertMark: "INSERT INTO ai_alert_marks (kind, sent_at) VALUES (?, ?) ON CONFLICT(kind) DO UPDATE SET sent_at = excluded.sent_at WHERE ai_alert_marks.sent_at < ? RETURNING kind"
});

// The statements that run whatever the request has read so far: ending a
// connection and marking an alert are never stopped by the read cap.
const NO_READ_CAP = Object.freeze([MCP_STATEMENTS.revokeOne, MCP_STATEMENTS.revokeAll, MCP_STATEMENTS.revokeByKey, MCP_STATEMENTS.revokeByPerson, MCP_STATEMENTS.revokeByKind, MCP_STATEMENTS.revokeMine, MCP_STATEMENTS.alertMark]);

function rowsOf(meta, key) {
    const n = meta ? meta[key] : undefined;
    return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : ROWS_WHEN_UNKNOWN;
}

function empty(value) {
    return value === null || value === undefined || value === "";
}

// env: the Worker's bindings.
// who: the answer of mcpVerify (ok true), or, for the owner's routes and the
//      revoke hooks, the business id of the verified session as text, or
//      { alerts: true }: the form of the alert mark, which knows no business
//      and whose only function is alertMark, or
//      { purge: true }: the form of the scheduled purge, whose only functions
//      are purgeNextBusiness, businessExists and purgeOld.
// origin: the connector's public origin (not needed in the other forms).
// limits: { statements, extra, readCap }: how many statements this request
//      may run, how many more a revoke may add, and the read cap: once the
//      request has read MORE rows than readCap, its next statement does not
//      run. readCap null means no cap, said on purpose (Disconnect, a save
//      that only turns areas off, the revoke hooks). The caller takes all
//      three from MCP_LIMITS.
export function mcpData(env, who, origin, limits) {
    const alertForm = !!who && typeof who === "object" && who.alerts === true && Object.keys(who).length === 1;
    const purgeForm = !!who && typeof who === "object" && who.purge === true && Object.keys(who).length === 1;
    const ownerForm = typeof who === "string";
    const credential = ownerForm || alertForm || purgeForm ? null : who;
    if (ownerForm) {
        if (!who) { throw new Error("mcpData: no business"); }
    } else if (!alertForm && !purgeForm && (!credential || credential.ok !== true || typeof credential.businessId !== "string" || !credential.businessId ||
        typeof credential.connectionId !== "string" || !credential.connectionId || typeof origin !== "string" || !origin)) {
        throw new Error("mcpData: no verified credential");
    }
    if (!limits || typeof limits.statements !== "number" || !(limits.statements > 0)) { throw new Error("mcpData: no statement limit"); }
    if (!("readCap" in limits) || (limits.readCap !== null && !(typeof limits.readCap === "number" && limits.readCap >= 0))) { throw new Error("mcpData: no read cap"); }
    const businessId = alertForm || purgeForm ? "" : (ownerForm ? who : credential.businessId);
    // One more for the one read of a person's own switches (never for the owner).
    let statementLimit = limits.statements;
    const extraLimit = typeof limits.extra === "number" && limits.extra > 0 ? limits.extra : 0;
    const readCap = limits.readCap;
    const tally = { statements: 0, rowsRead: 0, rowsWritten: 0 };
    let logged = false;

    // THE READ CAP at run time. The error carries the business, for the alert.
    function underCap(sql, noCap) {
        if (noCap === true || readCap === null || !(tally.rowsRead > readCap) || NO_READ_CAP.indexOf(sql) !== -1) { return; }
        const e = new Error("mcpData: row cap");
        e.mcpRowCap = businessId;
        throw e;
    }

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
    async function run(sql, binds, extra, noCap) {
        if (tally.statements >= statementLimit + (extra === true ? extraLimit : 0)) { throw new Error("mcpData: statement limit"); }
        underCap(sql, noCap);
        tally.statements++;
        let answer = null;
        try {
            answer = await env.DB.prepare(sql).bind(...binds).all();
        } catch (e) {
            tally.rowsRead += CONFLICT.test(String((e && e.message) || "")) ? ROWS_ON_CONFLICT : ROWS_WHEN_UNKNOWN;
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
        items.forEach(function (item) { underCap(item[0]); });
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

    // A person's own switches, as permsOf(role, row) makes them. null when
    // the table or its connector columns are not there: then only the owner
    // may connect. Any other failed read throws: UNAVAILABLE.
    async function personPerms(role, username, permsOf) {
        if (typeof permsOf !== "function") { return null; }
        const login = "login:" + username;
        let rows = null;
        statementLimit++;
        try {
            rows = await read(MCP_STATEMENTS.personPerms, [businessId, login, businessId, username]);
        } catch (e) {
            if (/no such (table|column)/i.test(String((e && e.message) || ""))) { return null; }
            throw e;
        }
        // The old login's row first, the person's own values on top.
        const merged = {};
        rows.slice().sort(function (x) { return x.person_key === login ? -1 : 1; }).forEach(function (row) {
            Object.keys(row).forEach(function (k) { if (row[k] !== null) { merged[k] = row[k]; } });
        });
        return permsOf(role, rows.length ? merged : null);
    }

    // The person checks c, d and e, and the first half of b. approver:
    // { kind: "login" | "google", key: the username or the email }.
    // role: "client" (the owner) or a role of PERSON_ROLES, from the VERIFIED
    // session. Three statements, and the switches of a person who is not the
    // owner. A failed read throws: the caller answers UNAVAILABLE.
    // Answers { ok: false } for a CONFIRMED refusal, else
    // { ok: true, businessName, personId, perms } (perms null for the owner).
    async function ownerCheck(approver, role, permsOf) {
        const as = role || "client";
        if (!approver || (approver.kind !== "login" && approver.kind !== "google") || typeof approver.key !== "string" || !approver.key) { return { ok: false }; }
        const business = await read(MCP_STATEMENTS.ownerBusiness, [businessId, businessId]);
        const who2 = approver.kind === "login"
            ? await read(MCP_STATEMENTS.approverLogin, [approver.key, businessId, approver.key, businessId])
            : await read(MCP_STATEMENTS.approverGoogle, [businessId, approver.key, businessId]);
        const people = approver.kind === "login"
            ? await read(MCP_STATEMENTS.peopleOfLogin, [businessId, approver.key])
            : await read(MCP_STATEMENTS.peopleOfOwner, [businessId]);
        const verdict = ownerVerdict(approver.kind, business, who2, people, as);
        if (!verdict.ok) { return { ok: false }; }
        let perms = null;
        if (as !== "client") {
            perms = await personPerms(as, approver.key, permsOf);
            if (!perms || perms.connect_ai !== true) { return { ok: false }; }
        }
        return { ok: true, businessName: typeof business[0].name === "string" ? business[0].name : "", personId: verdict.personId, perms: perms };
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
            ? await run(MCP_STATEMENTS.requestAllow, [nowIso, fields.approverKind, fields.approverKey, fields.approverPersonId, fields.approverRole || "client", nowIso, fields.ticketHash, requestId, businessId, nowIso])
            : await run(MCP_STATEMENTS.requestDeny, [nowIso, requestId, businessId, nowIso]);
        if (done.rows.length !== 1) { return { changed: false }; }
        // Build A: with the app id and the return address SAVED for this request (the caller checks the pair).
        return { changed: true, state: typeof done.rows[0].state === "string" ? done.rows[0].state : "", clientIdentity: done.rows[0].client_identity, redirectUri: done.rows[0].redirect_uri };
    }

    // Build A: the app id and the return address saved for one request of this business. One statement.
    // null when there is no such request.
    async function requestBack(requestId) {
        const rows = await read(MCP_STATEMENTS.requestBack, [requestId, businessId]);
        return rows.length === 1 ? { clientIdentity: rows[0].client_identity, redirectUri: rows[0].redirect_uri } : null;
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
            [MCP_STATEMENTS.completeRevokeOthers, [nowIso, "replaced", businessId, requestId, requestId, businessId].concat(APP_BINDS, APP_BINDS, guard)],
            [MCP_STATEMENTS.completeEndOthers, [nowIso, businessId, requestId, requestId, businessId, businessId].concat(APP_BINDS, APP_BINDS, guard)],
            [MCP_STATEMENTS.completeUse, [nowIso].concat(guard)]
        ]);
        const last = done[done.length - 1];
        if (last.rows.length !== 1) { return { ok: false }; }
        return { ok: true, state: typeof last.rows[0].state === "string" ? last.rows[0].state : "" };
    }

    // The connection of the credential, with its business bound. One
    // statement. null when there is no such row for this business.
    async function connectionRow() {
        const rows = await read(MCP_STATEMENTS.connectionFull, [businessId, businessId, credential.connectionId, businessId]);
        return rows.length === 1 ? rows[0] : null;
    }

    // The person checks b to e for a connection row. Two statements, and the
    // switches of a person who is not the owner. A failed read throws.
    // { ok: false } is a CONFIRMED refusal.
    // When the row names the person who approved (approver_person_id), that
    // ONE person is read by its id, never the people of the business: the row
    // must exist for this business, must not be disabled, and must still be
    // the approver's (the same username for a login, the owner role for a
    // Google account). When it names nobody, the people rows are read.
    // A person who is not the owner must still have the role they approved
    // with and still have the permission to connect.
    async function ownerOf(row, permsOf) {
        if (!("off_since" in row) || !("approver_kind" in row) || !("approver_key" in row) || !("approver_person_id" in row) || !("approver_role" in row)) { throw new Error("mcpData: owner column missing"); }
        if (!empty(row.off_since)) { return { ok: false }; }
        const kind = row.approver_kind;
        const key = row.approver_key;
        const role = empty(row.approver_role) ? "client" : row.approver_role;
        if ((kind !== "login" && kind !== "google") || typeof key !== "string" || !key) { return { ok: false }; }
        const who2 = kind === "login"
            ? await read(MCP_STATEMENTS.approverLogin, [key, businessId, key, businessId])
            : await read(MCP_STATEMENTS.approverGoogle, [businessId, key, businessId]);
        if (!empty(row.approver_person_id)) {
            if (typeof row.approver_person_id !== "string") { return { ok: false }; }
            const named = await read(MCP_STATEMENTS.personById, [row.approver_person_id, businessId]);
            if (named.length !== 1) { return { ok: false }; }
            const p = named[0];
            if (!("status" in p) || !("username" in p) || !("role" in p)) { throw new Error("mcpData: owner column missing"); }
            if (p.status === "disabled" || (kind === "login" ? p.username !== key : p.role !== "client")) { return { ok: false }; }
            if (role !== "client" && p.role !== role) { return { ok: false }; }
            if (!ownerVerdict(kind, [row], who2, [], role).ok) { return { ok: false }; }
        } else {
            const people = kind === "login"
                ? await read(MCP_STATEMENTS.peopleOfLogin, [businessId, key])
                : await read(MCP_STATEMENTS.peopleOfOwner, [businessId]);
            const verdict = ownerVerdict(kind, [row], who2, people, role);
            if (!verdict.ok) { return { ok: false }; }
        }
        if (role === "client") { return { ok: true, person: { role: role, key: key, perms: null } }; }
        const perms = await personPerms(role, key, permsOf);
        if (!perms || perms.connect_ai !== true) { return { ok: false }; }
        return { ok: true, person: { role: role, key: key, perms: perms } };
    }

    function switchesOf(row) {
        const switches = {};
        Object.keys(SWITCH_COLUMNS).forEach(function (area) {
            // On only when the value is exactly 1. A missing column is a failed read.
            if (!(SWITCH_COLUMNS[area] in row)) { throw new Error("mcpData: switch column missing"); }
            switches[area] = row[SWITCH_COLUMNS[area]] === 1;
        });
        return Object.freeze(switches);
    }

    // THE FULL CHECK of a call that carries an access or a refresh token. At
    // most three statements. A failed read throws: UNAVAILABLE, nothing is
    // revoked. { ok: false } refuses. { ok: false, revoke: true } is a
    // CONFIRMED refusal of the owner checks: the caller revokes.
    async function fullCheck(permsOf) {
        const row = await connectionRow();
        if (!row) { return { ok: false }; }
        if (!("revoked_at" in row) || !("exchanged_at" in row)) { throw new Error("mcpData: connection column missing"); }
        if (!empty(row.revoked_at) || empty(row.exchanged_at)) { return { ok: false }; }
        if (row.resource !== origin + "/mcp") { return { ok: false }; }
        if (row.status !== "active") { return { ok: false }; }
        // The second generation check. (The first one is in the counter object.)
        if (mcpGenerationOk(credential, row) !== true) { return { ok: false }; }
        const owner = await ownerOf(row, permsOf);
        if (!owner.ok) { return { ok: false, revoke: true }; }
        // identity and back (Build A): the app id and the return address STORED for this connection.
        return { ok: true, switches: switchesOf(row), person: owner.person, identity: row.client_identity, back: row.redirect_uri };
    }

    // The code exchange: one batch of four. { ok: true, generation } only
    // when the LAST statement, the connection update, changed exactly one row.
    async function exchange(nowIso) {
        const id = credential.connectionId;
        const guard = [id, businessId];
        const done = await batch([
            [MCP_STATEMENTS.exchangeActivate, [nowIso, id, businessId].concat(guard)],
            [MCP_STATEMENTS.exchangeRevokeOthers, [nowIso, "replaced", businessId, id, id, businessId].concat(APP_BINDS, APP_BINDS, guard)],
            [MCP_STATEMENTS.exchangeEndOthers, [nowIso, businessId, id, id, businessId, businessId].concat(APP_BINDS, APP_BINDS, guard)],
            [MCP_STATEMENTS.exchangeFinish, [nowIso, businessId, id, businessId]]
        ]);
        const last = done[done.length - 1];
        if (last.rows.length !== 1 || typeof last.rows[0].token_gen !== "number") { return { ok: false }; }
        // The connections this one replaced that had tokens: their generations are raised by the caller.
        return { ok: true, generation: last.rows[0].token_gen, replaced: exchangedIds(done[1].rows) };
    }

    function exchangedIds(rows) {
        return rows.filter(function (r) { return !empty(r.exchanged_at); }).map(function (r) { return r.id; });
    }

    // THE REVOKE of one connection, in D1. It writes only when the connection
    // is not yet revoked. exchanged: a row was revoked that had been
    // exchanged (only then does the caller raise the generation in the object).
    async function revokeConnection(connectionId, reason, nowIso) {
        const done = await run(MCP_STATEMENTS.revokeOne, [nowIso, reason, businessId, connectionId], true);
        return { changed: done.rows.length, exchanged: exchangedIds(done.rows).length > 0, ids: exchangedIds(done.rows) };
    }

    // THE REVOKE for a hook or for Disconnect. who:
    //   { all: true }                    every unrevoked connection of the business
    //   { mine: { owner, key } }         those of ONE person (their own Disconnect)
    //   { login, personId, owner }       only those that this login or this
    //                                    person approved; for the owner person
    //                                    also the Google approved ones
    //   { google: true }                 only the Google approved ones
    // Each statement writes only when something changes: a repeat changes no row.
    async function revokeFor(who, reason, nowIso) {
        const sets = [];
        if (who && who.all === true) {
            sets.push([MCP_STATEMENTS.revokeAll, [nowIso, reason, businessId]]);
        } else if (who && who.mine) {
            const owner = who.mine.owner === true ? 1 : 0;
            sets.push([MCP_STATEMENTS.revokeMine, [nowIso, reason, businessId, owner, owner, String(who.mine.key || "")]]);
        } else if (who) {
            if (typeof who.login === "string" && who.login) { sets.push([MCP_STATEMENTS.revokeByKey, [nowIso, reason, businessId, who.login, "login"]]); }
            if (typeof who.personId === "string" && who.personId) { sets.push([MCP_STATEMENTS.revokeByPerson, [nowIso, reason, businessId, who.personId]]); }
            if (who.google === true || who.owner === true) { sets.push([MCP_STATEMENTS.revokeByKind, [nowIso, reason, businessId, "google"]]); }
        }
        let changed = 0;
        const ids = [];
        for (let i = 0; i < sets.length; i++) {
            const done = await run(sets[i][0], sets[i][1]);
            changed += done.rows.length;
            exchangedIds(done.rows).forEach(function (id) { if (ids.indexOf(id) === -1) { ids.push(id); } });
        }
        return { changed: changed, exchanged: ids.length > 0, ids: ids };
    }

    // A save of the switches of ONE connection. flags: { area: true | false }
    // for the areas sent. to: 0 applies every false of the save, 1 every true.
    // target: { id } a named connection, or { owner, key } the caller's own.
    // One statement. Answers how many rows changed (0 or 1).
    async function controlsSave(flags, to, target) {
        const picked = AREAS.map(function (a) { return flags[a] === (to === 1) ? 1 : 0; });
        if (picked.indexOf(1) === -1) { return 0; }
        const id = target && typeof target.id === "string" ? target.id : "";
        const owner = target && target.owner === true ? 1 : 0;
        const key = String((target && target.key) || "");
        // The named connection or the caller's own Claude one; then the caller's own other one (never with an id).
        const who = [businessId, id, id ? 0 : 1, owner, owner, key].concat(APP_BINDS, [businessId, id ? 0 : 1, owner, owner, key]);
        const done = await run(to === 1 ? MCP_STATEMENTS.controlsOn : MCP_STATEMENTS.controlsOff, picked.concat([businessId], who, picked));
        return done.changes;
    }

    // Every live connection of the business. One statement.
    async function connections() {
        const rows = await read(MCP_STATEMENTS.cardConnection, APP_BINDS.concat([businessId]));
        return rows.map(function (r) {
            return {
                // app (Build A): "code" for Claude Code, else "claude", from the stored columns.
                id: r.id, app: r.is_code === 1 ? "code" : "claude", role: empty(r.approver_role) ? "client" : r.approver_role, key: String(r.approver_key || ""),
                name: typeof r.display_name === "string" ? r.display_name : "",
                connectedAt: r.exchanged_at, lastUsedAt: empty(r.last_used_at) ? "" : r.last_used_at, switches: switchesOf(r)
            };
        });
    }

    // The log of the card, newest first: the whole business, or the caller's own connections (one or two ids). One statement.
    async function cardLog(connectionIds) {
        if (connectionIds === null) { return read(MCP_STATEMENTS.cardLog, [businessId]); }
        const ids = Array.isArray(connectionIds) ? connectionIds : [connectionIds];
        if (ids.length < 1 || ids.length > 2 || !ids.every(function (x) { return typeof x === "string" && !!x; })) { throw new Error("mcpData: bad log ids"); }
        return read(MCP_STATEMENTS.cardLogMine, [businessId, ids[0], ids.length === 2 ? ids[1] : ""]);
    }

    // THE LOG WRITER: the only code that writes ai_action_log, and it can only
    // append. It reads the highest seq of the business and inserts seq + 1. A
    // primary key conflict (another writer took that seq) is tried again, up
    // to 3 times in all. tool and result are fixed words of the caller;
    // argNames is a list of the connector's own key names or null. Never an
    // argument value, a credential or record text. call: only for a tool call,
    // { oauthClient, errorCode, resultBytes }: the row then also holds the
    // connection, those three and the rows this request has read and written
    // up to this moment.
    // call.write (actions build): the call was a draft or change action. Its
    // row also names the records it made or changed (call.recordIds, ids only),
    // and it is written even when the action read past the read cap: a write
    // that happened is never left without its log row.
    async function logAppend(tool, result, argNames, call) {
        if (call !== undefined && (!credential || !call || typeof call.oauthClient !== "string" || !call.oauthClient || !(call.errorCode === null || typeof call.errorCode === "string") ||
            !Number.isInteger(call.resultBytes) || call.resultBytes < 0)) { throw new Error("mcpData: bad log row"); }
        const write = call !== undefined && call.write === true;
        let recordIds = null;
        if (write) {
            const list = Array.isArray(call.recordIds) ? call.recordIds : [];
            if (list.length > 5 || !list.every(function (x) { return typeof x === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(x); })) { throw new Error("mcpData: bad log row"); }
            recordIds = list.length ? JSON.stringify(list) : null;
        }
        for (let attempt = 1; attempt <= 3; attempt++) {
            const last = write ? (await run(MCP_STATEMENTS.logLast, [businessId], true, true)).rows : await read(MCP_STATEMENTS.logLast, [businessId]);
            const seq = last.length === 1 && typeof last[0].seq === "number" ? last[0].seq + 1 : 1;
            try {
                const names = Array.isArray(argNames) ? JSON.stringify(argNames) : null;
                if (call === undefined) {
                    await run(MCP_STATEMENTS.logInsert, [businessId, seq, new Date().toISOString(), tool, names, result]);
                } else if (write) {
                    await run(MCP_STATEMENTS.logInsertWrite, [businessId, seq, new Date().toISOString(), credential.connectionId, credential.connectionId, call.oauthClient, tool, names,
                        recordIds, result, call.errorCode, call.resultBytes, tally.rowsRead, tally.rowsWritten], true, true);
                } else {
                    await run(MCP_STATEMENTS.logInsertCall, [businessId, seq, new Date().toISOString(), credential.connectionId, credential.connectionId, call.oauthClient, tool, names,
                        result, call.errorCode, call.resultBytes, tally.rowsRead, tally.rowsWritten]);
                }
                return true;
            } catch (e) {
                if (attempt === 3 || !CONFLICT.test(String((e && e.message) || ""))) { throw e; }
            }
        }
        return false;
    }

    // The active people of the business, 0 to 16. One statement. Throws when
    // the answer is not that number.
    async function activePeople() {
        const rows = await read(MCP_STATEMENTS.activePeople, [businessId]);
        const n = rows.length === 1 ? rows[0].n : null;
        if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 16) { throw new Error("mcpData: no people count"); }
        return n;
    }

    // THE MARK OF AN URGENT ALERT. One statement. true only when this call
    // took the mark: the kind had no row, or its last alert is older than
    // beforeIso. The table holds one row per kind and never grows.
    async function alertMark(kind, nowIso, beforeIso) {
        const done = await run(MCP_STATEMENTS.alertMark, [kind, nowIso, beforeIso]);
        return done.rows.length === 1;
    }

    // THE PURGE (the scheduled job only). The first business of the log after
    // the one given, by the primary key: its id, or null when there is none.
    async function purgeNextBusiness(after) {
        if (typeof after !== "string") { throw new Error("mcpData: bad purge cursor"); }
        const rows = await read(MCP_STATEMENTS.purgeNextBusiness, [after]);
        return rows.length && typeof rows[0].client_id === "string" && rows[0].client_id ? rows[0].client_id : null;
    }
    // true when the business still has its clients row.
    async function businessExists(id) {
        if (typeof id !== "string" || !id) { throw new Error("mcpData: bad purge business"); }
        return (await read(MCP_STATEMENTS.businessExists, [id])).length === 1;
    }
    // Deletes the oldest log rows of ONE business that were written before
    // cutoffIso, at most the fixed number of the statement. Answers how many.
    // The delete trigger of the table refuses it unless the business is gone
    // and the rows are older than the hold: that refusal throws.
    async function purgeOld(id, cutoffIso) {
        if (typeof id !== "string" || !id || typeof cutoffIso !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(cutoffIso)) { throw new Error("mcpData: bad purge"); }
        return (await run(MCP_STATEMENTS.purgeOld, [id, cutoffIso, id])).changes;
    }

    // ---- THE READS OF THE SIX TOOLS. A tool handler gets these functions and
    // nothing else of this file: no statement text, no table name, no database
    // object. Each one binds the business itself. A bad argument throws.
    const ROW_MOST = 9007199254740991;
    function rowOk(n) { return Number.isInteger(n) && n >= -1 && n <= ROW_MOST; }
    function textOk(t, most) { return typeof t === "string" && t.length <= most; }
    function idOk(t) { return typeof t === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(t); }
    const tools = {
        leadsPage: async function (beforeRow, finances) {
            if (!rowOk(beforeRow)) { throw new Error("mcpData: bad position"); }
            return read(finances === true ? MCP_STATEMENTS.leadsPageFinance : MCP_STATEMENTS.leadsPage, [businessId, beforeRow]);
        },
        leadOne: async function (id, finances) {
            if (!idOk(id)) { throw new Error("mcpData: bad id"); }
            const rows = await read(finances === true ? MCP_STATEMENTS.leadOneFinance : MCP_STATEMENTS.leadOne, [id, businessId]);
            return rows.length === 1 ? rows[0] : null;
        },
        leadNotes: async function (leadId, beforeText, beforeRow) {
            if (!idOk(leadId) || !textOk(beforeText, 60) || !rowOk(beforeRow)) { throw new Error("mcpData: bad position"); }
            return read(MCP_STATEMENTS.leadNotes, ["lead", leadId, businessId, beforeText, beforeRow]);
        },
        leadContacts: async function (leadId, beforeText, beforeRow) {
            if (!idOk(leadId) || !textOk(beforeText, 60) || !rowOk(beforeRow)) { throw new Error("mcpData: bad position"); }
            return read(MCP_STATEMENTS.leadContacts, [leadId, businessId, beforeText, beforeRow]);
        },
        eventsPage: async function (fromDay, toDay, afterRow) {
            if (!textOk(fromDay, 10) || !textOk(toDay, 10) || !fromDay || !toDay || !rowOk(afterRow)) { throw new Error("mcpData: bad position"); }
            return read(MCP_STATEMENTS.eventsPage, [businessId, fromDay, toDay, fromDay, afterRow]);
        },
        jobOne: async function (id, finances) {
            if (!idOk(id)) { throw new Error("mcpData: bad id"); }
            const rows = await read(finances === true ? MCP_STATEMENTS.jobOneFinance : MCP_STATEMENTS.jobOne, [id, businessId]);
            return rows.length === 1 ? rows[0] : null;
        },
        jobsPage: async function (beforeRow, finances) {
            if (!rowOk(beforeRow)) { throw new Error("mcpData: bad position"); }
            return read(finances === true ? MCP_STATEMENTS.jobsPageFinance : MCP_STATEMENTS.jobsPage, [businessId, beforeRow]);
        },
        estimatesPage: async function (beforeText, beforeRow) {
            if (!textOk(beforeText, 60) || !rowOk(beforeRow)) { throw new Error("mcpData: bad position"); }
            return read(MCP_STATEMENTS.estimatesPage, [businessId, beforeText, beforeRow]);
        },
        // ids: the estimates of one page, 15 at most. The empty places are bound
        // as the empty text, which is no estimate.
        estimateOptions: async function (ids) {
            if (!Array.isArray(ids) || ids.length < 1 || ids.length > 15 || !ids.every(function (x) { return typeof x === "string" && !!x && x.length <= 64; })) { throw new Error("mcpData: bad ids"); }
            const binds = [businessId];
            for (let i = 0; i < 15; i++) { binds.push(i < ids.length ? ids[i] : ""); }
            return read(MCP_STATEMENTS.estimateOptions, binds);
        },
        // afterRow: null for the first page, else the row of the last item of the page before.
        pricesPage: async function (afterRow, finances) {
            if (afterRow === null) { return read(finances === true ? MCP_STATEMENTS.pricesFirstFinance : MCP_STATEMENTS.pricesFirst, [businessId]); }
            if (!rowOk(afterRow)) { throw new Error("mcpData: bad position"); }
            return read(finances === true ? MCP_STATEMENTS.pricesAfterFinance : MCP_STATEMENTS.pricesAfter, [businessId, afterRow, businessId]);
        }
    };

    // The end of the call: writes the one allowed log line (the fixed word
    // mcp_rows, then statements, rows read, rows written) and answers the tally.
    // ---- actions build: the drafts the assistant builds with the owner (their times are made here, as the log's are)
    function jsonText(v, most) {
        const t = JSON.stringify(v);
        if (typeof t !== "string" || t.length > most) { throw new Error("mcpData: draft too large"); }
        return t;
    }
    const drafts = {
        create: async function (id, leadId, body, sources) {
            const nowIso = new Date().toISOString();
            if (!idOk(id) || !(leadId === null || idOk(leadId))) { throw new Error("mcpData: bad id"); }
            // false: the business already holds its 20 open drafts.
            return (await run(MCP_STATEMENTS.estDraftInsert, [id, businessId, leadId, jsonText(body, 61440), jsonText(sources, 8192), nowIso, nowIso, businessId])).changes === 1;
        },
        update: async function (id, leadId, body, sources) {
            const nowIso = new Date().toISOString();
            if (!idOk(id) || !(leadId === null || idOk(leadId))) { throw new Error("mcpData: bad id"); }
            return (await run(MCP_STATEMENTS.estDraftUpdate, [leadId, jsonText(body, 61440), jsonText(sources, 8192), nowIso, id, businessId])).changes === 1;
        },
        one: async function (id) {
            if (!idOk(id)) { throw new Error("mcpData: bad id"); }
            const rows = await read(MCP_STATEMENTS.estDraftOne, [id, businessId]);
            return rows.length === 1 ? rows[0] : null;
        },
        open: async function () { return read(MCP_STATEMENTS.estDraftsOpen, [businessId]); },
        // true only for the ONE call that took the open draft.
        claim: async function (id) {
            const nowIso = new Date().toISOString();
            if (!idOk(id)) { throw new Error("mcpData: bad id"); }
            return (await run(MCP_STATEMENTS.estDraftPlaced, [DRAFT_CLAIM, nowIso, nowIso, id, businessId])).changes === 1;
        },
        // The claimed draft now names its estimate. Written whatever the request has read: the estimate exists.
        finish: async function (id, estimateId) {
            const nowIso = new Date().toISOString();
            if (!idOk(id) || !idOk(estimateId) || estimateId === DRAFT_CLAIM) { throw new Error("mcpData: bad id"); }
            return (await run(MCP_STATEMENTS.estDraftFinish, [estimateId, nowIso, nowIso, id, businessId, DRAFT_CLAIM], true, true)).changes === 1;
        },
        // The app refused: the claimed draft is open again.
        release: async function (id) {
            const nowIso = new Date().toISOString();
            if (!idOk(id)) { throw new Error("mcpData: bad id"); }
            return (await run(MCP_STATEMENTS.estDraftRelease, [nowIso, id, businessId, DRAFT_CLAIM], true, true)).changes === 1;
        }
    };
    const checks = {
        estimateState: async function (id) {
            if (!idOk(id)) { throw new Error("mcpData: bad id"); }
            const rows = await read(MCP_STATEMENTS.estimateState, [id, businessId]);
            return rows.length === 1 ? rows[0] : null;
        },
        leadMerged: async function (id) {
            return (await read(MCP_STATEMENTS.leadMerged, [id, businessId])).length === 1;
        },
        leadExists: async function (id) {
            if (!idOk(id)) { throw new Error("mcpData: bad id"); }
            return (await read(MCP_STATEMENTS.leadExists, [id, businessId])).length === 1;
        },
        leadContact: async function (id) {
            if (!idOk(id)) { throw new Error("mcpData: bad id"); }
            const rows = await read(MCP_STATEMENTS.leadContact, [id, businessId]);
            return rows.length === 1 ? rows[0] : null;
        },
        priceRates: async function (ids) {
            if (!Array.isArray(ids) || ids.length < 1 || ids.length > 30 || !ids.every(idOk)) { throw new Error("mcpData: bad ids"); }
            const binds = [businessId];
            for (let i = 0; i < 30; i++) { binds.push(i < ids.length ? ids[i] : ""); }
            return read(MCP_STATEMENTS.priceRates, binds);
        }
    };

    // THE APP'S OWN DATABASE, for one draft or change action (actions build).
    // The action calls the app's own handler, which runs the app's own
    // statements; this is the binding it gets. It is the real binding behind a
    // counter: every statement, every row read and every row written is added
    // to this request's tally (so the daily limits and the net count them), and
    // the action refuses its next statement past its own caps (caps:
    // { statements, rowsRead, rowsWritten }). It holds no SQL text of its own.
    function appDatabase(caps) {
        if (!credential) { throw new Error("mcpData: no verified credential"); }
        if (!caps || !(caps.statements > 0) || !(caps.rowsRead > 0) || !(caps.rowsWritten > 0)) { throw new Error("mcpData: no app caps"); }
        const own = { statements: 0, rowsRead: 0, rowsWritten: 0 };
        function guard(n) {
            if (own.statements + n > caps.statements || tally.statements + n > statementLimit) { throw new Error("mcpData: app statement limit"); }
            if (own.rowsRead > caps.rowsRead || own.rowsWritten > caps.rowsWritten) {
                const e = new Error("mcpData: app row cap");
                e.mcpRowCap = businessId;
                throw e;
            }
            own.statements += n;
            tally.statements += n;
        }
        function add(meta) {
            const r = rowsOf(meta, "rows_read");
            const w = rowsOf(meta, "rows_written");
            own.rowsRead += r; own.rowsWritten += w;
            tally.rowsRead += r; tally.rowsWritten += w;
        }
        function statement(sql, binds) {
            const real = function () { return env.DB.prepare(sql).bind(...binds); };
            async function counted(kind) {
                guard(1);
                let answer = null;
                try {
                    answer = await (kind === "run" ? real().run() : real().all());
                } catch (e) {
                    add(undefined);
                    throw e;
                }
                add(answer && answer.meta);
                return answer;
            }
            const st = {
                mcpSql: sql, mcpBinds: binds,
                bind: function (...a) { return statement(sql, a); },
                all: function () { return counted("all"); },
                run: function () { return counted("run"); },
                first: async function (column) {
                    const answer = await counted("all");
                    const row = answer && Array.isArray(answer.results) && answer.results.length ? answer.results[0] : null;
                    if (row === null) { return null; }
                    return column === undefined ? row : (Object.prototype.hasOwnProperty.call(row, column) ? row[column] : null);
                },
                raw: async function () {
                    const answer = await counted("all");
                    return (answer && Array.isArray(answer.results) ? answer.results : []).map(function (r) { return Object.values(r); });
                }
            };
            return st;
        }
        return Object.freeze({
            prepare: function (sql) {
                if (typeof sql !== "string") { throw new Error("mcpData: bad statement"); }
                return statement(sql, []);
            },
            batch: async function (list) {
                if (!Array.isArray(list) || !list.every(function (x) { return x && typeof x.mcpSql === "string" && Array.isArray(x.mcpBinds); })) { throw new Error("mcpData: bad batch"); }
                guard(list.length);
                let answers = null;
                try {
                    answers = await env.DB.batch(list.map(function (x) { return env.DB.prepare(x.mcpSql).bind(...x.mcpBinds); }));
                } catch (e) {
                    for (let i = 0; i < list.length; i++) { add(undefined); }
                    throw e;
                }
                (Array.isArray(answers) ? answers : []).forEach(function (a) { add(a && a.meta); });
                return answers;
            },
            used: function () { return { statements: own.statements, rowsRead: own.rowsRead, rowsWritten: own.rowsWritten }; }
        });
    }

    function finish() {
        // The alert mark writes no line of its own: the request that sent the
        // alert already wrote its one line.
        if (!logged && tally.statements > 0 && !alertForm) {
            logged = true;
            console.log("mcp_rows " + tally.statements + " " + tally.rowsRead + " " + tally.rowsWritten);
        }
        return { statements: tally.statements, rowsRead: tally.rowsRead, rowsWritten: tally.rowsWritten };
    }

    if (alertForm) { return { alertMark: alertMark, finish: finish }; }
    if (purgeForm) { return { purgeNextBusiness: purgeNextBusiness, businessExists: businessExists, purgeOld: purgeOld, finish: finish }; }
    return {
        ownerCheck: ownerCheck, requestCreate: requestCreate, requestDecide: requestDecide, requestBack: requestBack, completeRequest: completeRequest,
        connectionRow: connectionRow, ownerOf: ownerOf, fullCheck: fullCheck, exchange: exchange, revokeConnection: revokeConnection,
        revokeFor: revokeFor, controlsSave: controlsSave, connections: connections, cardLog: cardLog, personPerms: personPerms, activePeople: activePeople, logAppend: logAppend, finish: finish,
        // The reads of the tools exist only for a verified credential.
        tools: credential ? Object.freeze(tools) : null,
        drafts: credential ? Object.freeze(drafts) : null,
        checks: credential ? Object.freeze(checks) : null,
        appDatabase: credential ? appDatabase : null
    };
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
// role (default "client", the owner): a person of PERSON_ROLES signs in with
// their own login only, which must still hold that role. A salesperson and an
// unknown role are refused.
export function ownerVerdict(kind, business, approver, people, role) {
    const as = role || "client";
    const no = { ok: false };
    if (!Array.isArray(business) || business.length !== 1 || !Array.isArray(approver) || approver.length !== 1 || !Array.isArray(people)) { return no; }
    const b = business[0];
    if (!("archived" in b) || !("access_off" in b)) { throw new Error("mcpData: owner column missing"); }
    if (b.archived !== 0 || !empty(b.access_off)) { return no; }
    const a = approver[0];
    if (kind === "login") {
        if (!("role" in a) || !("seller_name" in a) || !("login_off" in a)) { throw new Error("mcpData: owner column missing"); }
        if (!empty(a.login_off)) { return no; }
        if (as === "client") {
            if (!(empty(a.role) || a.role === "client") || !empty(a.seller_name)) { return no; }
        } else if (PERSON_ROLES.indexOf(as) === -1 || a.role !== as) {
            return no;
        }
    } else if (kind === "google" && as === "client") {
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
