// Apex connector for Claude: the signed credential.
//
// Text form: "apxai_" + body + "." + tag
//   body  base64url of "v1:" + kind + ":" + expiry + ":" + businessId + ":" +
//         connectionId + ":" + generation + ":" + random
//   kind  one letter: a (access token), r (refresh token), c (code), t (ticket)
//   tag   base64url of HMAC-SHA-256 over body. It covers every field.
//
// This file touches nothing: no binding, no database, no log, no clock of its
// own. The caller passes the keys and the time.
// Run 1 issues no credential anywhere in the Worker: only tests and the proof
// script call mcpSign.

const FORM = /^apxai_([A-Za-z0-9_-]{1,440})\.([A-Za-z0-9_-]{43})$/;
// 32 bytes are 43 base64url characters and the last one carries 4 bits: only
// these 16 characters can end a tag. Any other ending is a second spelling.
const TAG_ENDING = /[AEIMQUYcgkosw048]$/;
const KINDS = ["a", "r", "c", "t"];
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const EXPIRY = /^[1-9][0-9]{0,11}$/;
const GENERATION = /^(0|[1-9][0-9]{0,8})$/;
const RANDOM = /^[A-Za-z0-9_-]{43}$/;
const ACCESS_SECONDS_MAX = 900;
const KEY_MIN = 32;

function toBase64Url(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i++) { s += String.fromCharCode(bytes[i]); }
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// null when the text is not base64url.
function fromBase64Url(text) {
    if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) { return null; }
    let raw = "";
    try {
        raw = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4));
    } catch (e) {
        return null;
    }
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) { out[i] = raw.charCodeAt(i); }
    return out;
}

function hmacKey(keyText, usage) {
    return crypto.subtle.importKey("raw", new TextEncoder().encode(keyText), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

function usableKey(keyText) {
    return typeof keyText === "string" && keyText.length >= KEY_MIN;
}

// fields: { kind, expiry, businessId, connectionId, generation }. Throws when a
// field or the key is not acceptable: nothing is ever signed half right.
export async function mcpSign(fields, keyText) {
    if (!fields || !usableKey(keyText)) { throw new Error("mcpSign: bad input"); }
    const expiry = typeof fields.expiry === "number" && Number.isInteger(fields.expiry) ? String(fields.expiry) : "";
    const generation = typeof fields.generation === "number" && Number.isInteger(fields.generation) ? String(fields.generation) : "";
    if (KINDS.indexOf(fields.kind) === -1 || !EXPIRY.test(expiry) || !GENERATION.test(generation) ||
        typeof fields.businessId !== "string" || !ID.test(fields.businessId) ||
        typeof fields.connectionId !== "string" || !ID.test(fields.connectionId)) {
        throw new Error("mcpSign: bad input");
    }
    const random = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const plain = "v1:" + fields.kind + ":" + expiry + ":" + fields.businessId + ":" + fields.connectionId + ":" + generation + ":" + random;
    const body = toBase64Url(new TextEncoder().encode(plain));
    const mac = await crypto.subtle.sign("HMAC", await hmacKey(keyText, "sign"), new TextEncoder().encode(body));
    const text = "apxai_" + body + "." + toBase64Url(new Uint8Array(mac));
    if (!FORM.test(text)) { throw new Error("mcpSign: bad input"); }
    return text;
}

// keys: a list, the current key first, the previous one second. Checks, in
// this order, and answers { ok: false } at the first failure: the pinned form;
// the tag under one of the keys; exactly seven fields; the wanted kind; not
// expired; for an access credential, not more than 900 seconds ahead.
export async function mcpVerify(text, keys, wantedKind, nowSeconds) {
    const no = { ok: false };
    try {
        if (typeof text !== "string") { return no; }
        const m = FORM.exec(text);
        if (!m || !TAG_ENDING.test(m[2])) { return no; }
        const bodyBytes = new TextEncoder().encode(m[1]);
        const tagBytes = fromBase64Url(m[2]);
        if (!tagBytes || tagBytes.length !== 32) { return no; }
        let signed = false;
        const list = Array.isArray(keys) ? keys : [];
        for (let i = 0; i < list.length; i++) {
            if (!usableKey(list[i])) { continue; }
            const right = await crypto.subtle.verify("HMAC", await hmacKey(list[i], "verify"), tagBytes, bodyBytes);
            if (right === true) { signed = true; }
        }
        if (!signed) { return no; }
        const plainBytes = fromBase64Url(m[1]);
        if (!plainBytes) { return no; }
        const f = new TextDecoder("utf-8", { fatal: true }).decode(plainBytes).split(":");
        if (f.length !== 7 || f[0] !== "v1" || KINDS.indexOf(f[1]) === -1 || !EXPIRY.test(f[2]) ||
            !ID.test(f[3]) || !ID.test(f[4]) || !GENERATION.test(f[5]) || !RANDOM.test(f[6])) {
            return no;
        }
        if (f[1] !== wantedKind) { return no; }
        if (typeof nowSeconds !== "number" || !Number.isFinite(nowSeconds)) { return no; }
        const expiry = Number(f[2]);
        if (!(expiry > nowSeconds)) { return no; }
        if (f[1] === "a" && expiry - nowSeconds > ACCESS_SECONDS_MAX) { return no; }
        return { ok: true, kind: f[1], expiry: expiry, businessId: f[3], connectionId: f[4], generation: Number(f[5]) };
    } catch (e) {
        return no;
    }
}

// The second generation check, against the connection row read from the
// database. (The first one is in the counter object, before any statement.)
export function mcpGenerationOk(credential, connectionRow) {
    if (!credential || credential.ok !== true || !connectionRow) { return false; }
    return typeof connectionRow.token_gen === "number" &&
        credential.generation === connectionRow.token_gen &&
        credential.connectionId === connectionRow.id &&
        credential.businessId === connectionRow.client_id;
}
