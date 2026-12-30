// Apex Post Scheduler: upload checks by file bytes (never by file name) and signed media links.
// Files live in R2 (binding ASSETS) at social-media/<business_id>/<media_id>.<ext>.
// Nothing here fetches anything: no import from a link, ever.

// ---- caps (one block) ---------------------------------------------------------------------------------
// UNVERIFIED: Instagram's own size and length limits for pictures, reels and stories were not read on a
// current official page (none read on 2026-12-29). These caps are Apex's own safe limits.
// https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/content-publishing
export const MEDIA_LIMITS = {
    imageMaxBytes: 8 * 1024 * 1024,
    videoMaxBytes: 300 * 1024 * 1024,
    partBytes: 8 * 1024 * 1024,            // the browser sends 8 MB parts (R2 needs equal parts of 5 MiB or more, except the last)
    maxParts: 40,
    perPostMax: 20,
    perBusinessMax: 400                    // files kept per business
};
export const LINK_PURPOSE = "social-media-post";   // its own purpose: a promo link can never open a post file
export const LINK_TTL_SEC = 1800;                   // 30 minutes

const MP4_BRANDS = ["isom", "iso2", "iso3", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "dash", "M4V ", "mmp4"];
const text4 = (b, at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

const NO = (pt, en) => ({ ok: false, pt, en });
const ONLY = NO("Aceitamos só fotos JPEG e vídeos mp4 ou mov. Converta a foto para JPEG e tente de novo.", "Only JPEG pictures and mp4 or mov videos are accepted. Convert the picture to JPEG and try again.");

// Reads the first bytes of a file. The file name is never looked at.
export function sniffMedia(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 12) { return NO("Arquivo vazio ou pequeno demais.", "The file is empty or too small."); }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        const out = { ok: true, kind: "image", mime: "image/jpeg", ext: "jpg", width: null, height: null };
        let i = 2;
        while (i + 9 < bytes.length) {
            if (bytes[i] !== 0xff) { i++; continue; }
            const m = bytes[i + 1];
            if (m === 0xff) { i++; continue; }
            if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
                out.height = (bytes[i + 5] << 8) | bytes[i + 6]; out.width = (bytes[i + 7] << 8) | bytes[i + 8]; break;
            }
            if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue; }
            i += 2 + ((bytes[i + 2] << 8) | bytes[i + 3]);
        }
        return out;
    }
    if (text4(bytes, 4) === "ftyp") {
        const brand = text4(bytes, 8);
        if (brand === "qt  ") { return { ok: true, kind: "video", mime: "video/quicktime", ext: "mov", width: null, height: null }; }
        if (MP4_BRANDS.includes(brand)) { return { ok: true, kind: "video", mime: "video/mp4", ext: "mp4", width: null, height: null }; }
    }
    return ONLY;
}

// ---- hashing ------------------------------------------------------------------------------------------------------
export async function sha256Bytes(bytes) {
    const buf = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
// The file fingerprint: SHA-256 over the list of per part SHA-256 values. Any changed byte changes it.
export async function fingerprint(partHashes) {
    return await sha256Bytes(new TextEncoder().encode(partHashes.join(",")));
}

// ---- signed links --------------------------------------------------------------------------------------------------
async function hmacHex(secret, message) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
    return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
const sameText = (a, b) => { if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) { return false; } let d = 0; for (let i = 0; i < a.length; i++) { d |= a.charCodeAt(i) ^ b.charCodeAt(i); } return d === 0; };

export async function signMediaLink(secret, business, mediaId, exp) {
    if (!secret) { return null; }
    return await hmacHex(secret, LINK_PURPOSE + "\n" + business + "\n" + mediaId + "\n" + exp);
}
export async function verifyMediaLink(secret, business, mediaId, exp, sig, nowMs) {
    try {
        if (!secret || typeof sig !== "string" || !/^[0-9a-f]{64}$/.test(sig) || !Number.isInteger(exp)) { return false; }
        const nowSec = Math.floor(nowMs / 1000);
        if (exp < nowSec || exp > nowSec + LINK_TTL_SEC + 120) { return false; }
        return sameText(await signMediaLink(secret, business, mediaId, exp), sig);
    } catch (e) { return false; }
}
// Made only inside the publish step, for an approved item. origin has no trailing slash.
export async function mediaLink(secret, origin, business, mediaId, nowMs) {
    const exp = Math.floor(nowMs / 1000) + LINK_TTL_SEC;
    const sig = await signMediaLink(secret, business, mediaId, exp);
    if (!sig) { return null; }
    return origin + "/api/social/media/" + mediaId + "?e=" + exp + "&s=" + sig;
}
export const mediaKey = (business, id, ext) => "social-media/" + business + "/" + id + "." + ext;
