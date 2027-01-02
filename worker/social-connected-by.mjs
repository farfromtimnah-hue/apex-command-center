// Who connected: the Facebook login's name and email, read once at Connect (Social Connect and Lead Sync) and shown to the owner.
// PROVEN (https://developers.facebook.com/docs/permissions/, read 01/02/2027): the email permission reads a person's primary email.
// UNPROVEN on a live answer: that a login without a confirmed email simply has no "email" in the answer (standard Graph behavior).
// A missing email is the state "not_shared": never an error, never a blocked connect, never a guessed or derived value.
// The email is never used to send anything. It is shown to the business that connected and deleted with the connection.
// The new columns come from migrations/meta_connected_email.sql. Until it is applied every write here is skipped after ONE
// logged refusal and the connect goes on (columns missing is a calm state, counted in the log).

export const EMAIL_MAX = 254;
const EMAIL_RE = /^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export function cleanEmail(v) {
    if (typeof v !== "string") { return ""; }
    const t = v.trim().toLowerCase();
    return t.length <= EMAIL_MAX && EMAIL_RE.test(t) ? t : "";
}
const cleanName = (v) => Array.from(String(v === null || v === undefined ? "" : v).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim()).slice(0, 80).join("");

// me: the answer of GET /me?fields=id,name,email (already parsed), or null. Returns { name, email, state, why }.
// why is one fixed word for the log and the screen: "shared", "no_email_field", "malformed_email", "no_answer".
export function connectedByFrom(me) {
    if (!me || typeof me !== "object") { return { name: "", email: "", state: "not_shared", why: "no_answer" }; }
    const name = cleanName(me.name);
    if (me.email === undefined || me.email === null || me.email === "") { return { name, email: "", state: "not_shared", why: "no_email_field" }; }
    const email = cleanEmail(me.email);
    return email ? { name, email, state: "shared", why: "shared" } : { name, email: "", state: "not_shared", why: "malformed_email" };
}

// True when the database said a column does not exist (the migration is not applied yet).
export function isMissingColumn(e) { return /no such column|has no column named|no such table/i.test(String((e && e.message) || e || "")); }

// The words shown on the screen, in both languages, from what the state route returned. Date and time are not part of it.
export function connectedByText(by, lang) {
    const name = by && by.name ? by.name : "";
    const email = by && by.email ? by.email : "";
    const pt = lang === "pt";
    if (!name && !email && !(by && by.state)) { return ""; }
    if (email) { return (pt ? "Conectado por " : "Connected by ") + (name ? name + ", " : "") + email; }
    return (pt ? "Conectado por " : "Connected by ") + (name ? name + ", " : "") + (pt ? "e-mail não compartilhado" : "email not shared");
}

// Writes the who-connected columns on the social connection rows of ONE business. ids: the connection ids of that business.
// Each statement carries the business id in its WHERE. Never throws. Returns { saved, skipped } with a reason word.
export async function saveSocialConnectedBy(env, business, ids, info, adsSealed) {
    const out = { saved: false, skipped: "" };
    if (!env || !env.DB || !Array.isArray(ids) || !ids.length) { out.skipped = "no_rows"; return out; }
    const by = info || { name: "", email: "", state: "not_shared" };
    try {
        for (const id of ids) {
            await env.DB.prepare("UPDATE social_connection SET connected_email = ?, connected_email_state = ?, connected_by_name = ? WHERE id = ? AND business_id = ?")
                .bind(by.email || null, by.state === "shared" ? "shared" : "not_shared", by.name || null, id, business).run();
        }
        out.saved = true;
    } catch (e) {
        out.skipped = isMissingColumn(e) ? "columns_missing" : "write_failed";
        console.log("social connect: who connected was not saved (" + out.skipped + ", 0 of " + ids.length + " connection rows updated); the connection itself is kept");
    }
    // A reconnect WITHOUT ads must not keep the older ads login: it could no longer be used (the scopes are overwritten) but it would sit stored.
    if (!adsSealed) {
        try {
            for (const id of ids) { await env.DB.prepare("UPDATE social_connection SET ads_sealed_token = NULL WHERE id = ? AND business_id = ?").bind(id, business).run(); }
        } catch (e) {
            if (!isMissingColumn(e)) { console.log("social connect: an older ads login could not be cleared (write_failed, 0 of " + ids.length + " connection rows updated)"); }
        }
    }
    // The person's own login token, sealed, only when ads were asked for and granted (for the ads purposes). Same tolerance.
    if (adsSealed) {
        try {
            for (const id of ids) {
                await env.DB.prepare("UPDATE social_connection SET ads_sealed_token = ? WHERE id = ? AND business_id = ?").bind(adsSealed, id, business).run();
            }
        } catch (e) {
            console.log("social connect: the ads login was not saved (" + (isMissingColumn(e) ? "columns_missing" : "write_failed") + ", 0 of " + ids.length + " connection rows updated); ads stay off until the migration is applied and the owner reconnects");
        }
    }
    return out;
}
