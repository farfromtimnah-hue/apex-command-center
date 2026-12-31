// Apex Social Inbox: who a person is (name and handle) and the cleaning every outside name goes through.
// One shared helper for the DM intake, the backfill route and the comment and mention intake.
// Names and handles come from Meta. They are untrusted text: they are stripped of control, bidi and
// zero width characters, capped in length and stored and shown as plain text only.
// The picture of a person is deliberately never read or stored.

import { metaGraph, scrub } from "./social-meta.mjs";

export const NAME_MAX = 80;
export const HANDLE_MAX = 40;
export const LOOKUP_TIMEOUT_MS = 5000;
export const MAX_INBOUND_FOR_LOOKUP = 3;

// control characters (turned into a space), then the invisible and direction changing ones (removed)
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu;

export function cleanName(value) {
    if (typeof value !== "string") { return ""; }
    let s = value.replace(CONTROL, " ").replace(INVISIBLE, "");
    s = s.replace(/\s+/g, " ").trim();
    return Array.from(s).slice(0, NAME_MAX).join("").trim();
}

// A handle keeps only letters, digits, dot and underscore and never the leading @.
export function cleanHandle(value) {
    if (typeof value !== "string") { return ""; }
    const s = value.replace(/^\s*@+/, "").replace(/[^A-Za-z0-9._]/g, "");
    return s.slice(0, HANDLE_MAX);
}

// How a person is shown: "Maria Silva (@maria)", the name, "@maria", or the id label the caller supplies.
export function personLabel(name, handle, fallback) {
    const n = cleanName(name), h = cleanHandle(handle);
    if (n && h) { return n + " (@" + h + ")"; }
    if (n) { return n; }
    if (h) { return "@" + h; }
    return fallback || "";
}

// "Maria Silva (@maria)" becomes "M... S... (@m...)" so a dry run can show a shape and never a person.
export function maskPerson(name, handle) {
    const n = cleanName(name).split(" ").filter(Boolean).map((w) => Array.from(w)[0] + "...").join(" ");
    const h = cleanHandle(handle);
    return (n + (h ? (n ? " " : "") + "(@" + h.slice(0, 1) + "...)" : "")).trim();
}

// Looks one person up with a Page token the caller already resolved. Returns
// { ok: true, name, handle } (either may be empty) or { ok: false, code } with a short scrubbed code only.
// Permission: instagram_manage_messages (Instagram), the Messenger profile of a person who messaged the Page (Facebook).
export async function lookupProfile(deps, pageToken, network, customerId) {
    if (!pageToken || !/^\d{1,40}$/.test(String(customerId))) { return { ok: false, code: "bad_input" }; }
    const d = Object.assign({}, deps, { timeoutMs: LOOKUP_TIMEOUT_MS });
    const fields = network === "instagram" ? "name,username" : "name,first_name,last_name";
    let r;
    try { r = await metaGraph(d, pageToken, "GET", "/" + customerId, { fields }); }
    catch (e) { return { ok: false, code: "error" }; }
    if (!r.ok) { return { ok: false, code: scrub(String(r.code === null || r.code === undefined ? r.kind : r.code)).slice(0, 20) }; }
    const data = r.data || {};
    let name = cleanName(data.name);
    if (!name && network !== "instagram") { name = cleanName([data.first_name, data.last_name].filter((x) => typeof x === "string").join(" ")); }
    const handle = network === "instagram" ? cleanHandle(data.username) : "";
    if (!name && !handle) { return { ok: false, code: "empty" }; }
    return { ok: true, name, handle };
}

// Writes the name and handle once, only into a row that has no name yet. A later lookup never overwrites.
// Returns the number of rows written.
export async function writeProfile(env, businessId, conversationId, profile) {
    const res = await env.DB.prepare("UPDATE social_inbox_conversation SET customer_name = ?, customer_handle = COALESCE(customer_handle, ?) WHERE id = ? AND business_id = ? AND customer_name IS NULL")
        .bind(profile.name || null, profile.handle || null, conversationId, businessId).run();
    return Number(res && res.meta && (res.meta.rows_written != null ? res.meta.rows_written : res.meta.changes)) || 0;
}

// The label of a person nobody has a name for: "Instagram ...1234" (the last four digits of the sender id).
export function idLabel(network, customerKey) {
    return (network === "instagram" ? "Instagram" : "Facebook") + " ..." + String(customerKey || "").slice(-4);
}

// A conversation row shown as a person: name and handle, or the id label.
export function conversationLabel(c) {
    return personLabel(c.customer_name, c.customer_handle, idLabel(c.network, c.customer_key));
}
