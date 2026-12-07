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
// Run 2 issues credentials in the sign in flow of worker/index.js (the
// ticket, the code, the access token and the refresh token).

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

// The signed request blob of /oauth/authorize: text is the base64url blob,
// the tag is HMAC-SHA-256 over "req:" + text (so a blob tag is never the tag
// of a credential body), 43 base64url characters. Throws on a bad input.
export async function mcpSignBlob(text, keyText) {
    if (typeof text !== "string" || !text || !usableKey(keyText)) { throw new Error("mcpSignBlob: bad input"); }
    const mac = await crypto.subtle.sign("HMAC", await hmacKey(keyText, "sign"), new TextEncoder().encode("req:" + text));
    return toBase64Url(new Uint8Array(mac));
}

// keys: a list, the current key first. true only when the 43 character tag
// is right under one of the keys. The bytes are checked by Web Crypto.
export async function mcpVerifyBlob(text, tag, keys) {
    try {
        if ([text, tag].some(function (x) { return typeof x !== "string" || !x; }) || !RANDOM.test(tag) || !TAG_ENDING.test(tag)) { return false; }
        const given = fromBase64Url(tag);
        if (!given || given.length !== 32) { return false; }
        const signedBytes = new TextEncoder().encode("req:" + text);
        let signed = false;
        const list = Array.isArray(keys) ? keys : [];
        for (let i = 0; i < list.length; i++) {
            if (!usableKey(list[i])) { continue; }
            const right = await crypto.subtle.verify("HMAC", await hmacKey(list[i], "verify"), given, signedBytes);
            if (right === true) { signed = true; }
        }
        return signed;
    } catch (e) {
        return false;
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

// ---- CURSORS of the tools. A cursor is opaque: base64url of the position
// plus a 16 byte tag, the first half of HMAC-SHA-256 over
// "cur:" + businessId + ":" + tool + ":" + position, made with ONE key (the
// current one: a cursor made with the previous key is refused). The position
// is text: the row number in base 36, a dot, then a short text (a date or a
// time, or nothing). The row number is first XORed with 48 bits of
// HMAC-SHA-256 over "row:" + businessId, so a raw row number never shows how
// many records the platform holds.
const CURSOR_TAG_BYTES = 16;
const CURSOR_POSITION = /^[0-9a-z]{0,13}\.[ -~]{0,60}$/;
const CURSOR_POSITION_MAX = 80;
const CURSOR_ROW_MAX = 281474976710655; // 48 bits

async function cursorMask(keyText, businessId) {
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(keyText, "sign"), new TextEncoder().encode("row:" + businessId)));
    let mask = 0n;
    for (let i = 0; i < 6; i++) { mask = (mask << 8n) | BigInt(mac[i]); }
    return mask;
}

async function cursorTag(keyText, businessId, tool, position) {
    const mac = await crypto.subtle.sign("HMAC", await hmacKey(keyText, "sign"), new TextEncoder().encode("cur:" + businessId + ":" + tool + ":" + position));
    return new Uint8Array(mac).slice(0, CURSOR_TAG_BYTES);
}

function cursorInputOk(keyText, businessId, tool) {
    return usableKey(keyText) && typeof businessId === "string" && !!businessId && typeof tool === "string" && !!tool;
}

// row: a whole number from 0 to 48 bits, or null. text: short printable text.
// Throws on a bad input: a cursor is never made half right.
export async function mcpCursorMake(keyText, businessId, tool, row, text) {
    const hasRow = row !== null && row !== undefined;
    if (!cursorInputOk(keyText, businessId, tool) || typeof text !== "string" || (hasRow && !(Number.isInteger(row) && row >= 0 && row <= CURSOR_ROW_MAX))) { throw new Error("mcpCursorMake: bad input"); }
    const position = (hasRow ? (BigInt(row) ^ await cursorMask(keyText, businessId)).toString(36) : "") + "." + text;
    if (position.length > CURSOR_POSITION_MAX || !CURSOR_POSITION.test(position)) { throw new Error("mcpCursorMake: bad position"); }
    const body = new TextEncoder().encode(position);
    const tag = await cursorTag(keyText, businessId, tool, position);
    const all = new Uint8Array(body.length + tag.length);
    all.set(body, 0);
    all.set(tag, body.length);
    return toBase64Url(all);
}

// Answers { row, text } (row null when the cursor holds none), or null for
// anything that is not a cursor of this key, this business and this tool.
// The tag is compared by Web Crypto: both halves are signed again with the
// key and crypto.subtle.verify compares the two results.
export async function mcpCursorRead(cursor, keyText, businessId, tool) {
    try {
        if (!cursorInputOk(keyText, businessId, tool) || typeof cursor !== "string" || !cursor || cursor.length > 200) { return null; }
        const all = fromBase64Url(cursor);
        if (!all || all.length <= CURSOR_TAG_BYTES || all.length > CURSOR_POSITION_MAX + CURSOR_TAG_BYTES) { return null; }
        if (toBase64Url(all) !== cursor) { return null; }
        const body = all.slice(0, all.length - CURSOR_TAG_BYTES);
        const given = all.slice(all.length - CURSOR_TAG_BYTES);
        let position = "";
        for (let i = 0; i < body.length; i++) { position += String.fromCharCode(body[i]); }
        if (!CURSOR_POSITION.test(position)) { return null; }
        const wanted = await cursorTag(keyText, businessId, tool, position);
        const key = await hmacKey(keyText, "sign");
        const proof = await crypto.subtle.sign("HMAC", key, wanted);
        const right = await crypto.subtle.verify("HMAC", await hmacKey(keyText, "verify"), proof, given);
        if (right !== true) { return null; }
        const dot = position.indexOf(".");
        const rowText = position.slice(0, dot);
        let row = null;
        if (rowText) {
            let masked = 0n;
            for (let i = 0; i < rowText.length; i++) { masked = masked * 36n + BigInt(parseInt(rowText[i], 36)); }
            const plain = masked ^ await cursorMask(keyText, businessId);
            if (plain > BigInt(CURSOR_ROW_MAX)) { return null; }
            row = Number(plain);
        }
        return { row: row, text: position.slice(dot + 1) };
    } catch (e) {
        return null;
    }
}
