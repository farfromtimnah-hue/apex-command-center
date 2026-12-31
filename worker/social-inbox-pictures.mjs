// A customer's profile picture ADDRESS on Meta (never the picture itself). Read with the same Page token and the same
// profile lookup the name backfill uses. Meta documents the field "profile_pic" for an Instagram scoped user and for a
// Messenger user. UNPROVEN on live data: it needs the real permission and a real customer who allows it. A refusal or
// a missing field is not an error: the page shows initials. The address expires, so only the address and its read time
// are kept (table social_inbox_person_pic) and it is read again when older than a few hours.

import { metaGraph, scrub } from "./social-meta.mjs";
import { LOOKUP_TIMEOUT_MS } from "./social-inbox-people.mjs";

export async function lookupProfilePicture(deps, pageToken, network, customerId) {
    if (!pageToken || !/^\d{1,40}$/.test(String(customerId))) { return { ok: false, code: "bad_input" }; }
    const d = Object.assign({}, deps, { timeoutMs: LOOKUP_TIMEOUT_MS });
    let r;
    try { r = await metaGraph(d, pageToken, "GET", "/" + customerId, { fields: "profile_pic" }); }
    catch (e) { return { ok: false, code: "error" }; }
    if (!r.ok) { return { ok: false, code: scrub(String(r.code === null || r.code === undefined ? r.kind : r.code)).slice(0, 20) }; }
    const url = r.data && typeof r.data.profile_pic === "string" ? r.data.profile_pic : "";
    return url ? { ok: true, url } : { ok: false, code: "empty" };
}
