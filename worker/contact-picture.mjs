// The saved contact's picture: company colour, the salesperson's photo in a
// circle, the whole company logo (or name) under it, all inside the round crop
// a phone draws around a contact picture (Nicole, 2026-12-26).
//
// Composed once, then kept in R2 as contact-cards/<business>/<salesperson>.jpg
// with a fingerprint of the photo, logo, colour, name and template version. A
// change to any of them recomposes on the next download. Only a complete picture
// is kept, never a fallback. The stored copy holds a face: it is in the business
// deletion registry and is removed when a salesperson deletes their sign in.
//
// The Images binding does the pixel work (resize, draw, JPEG). JavaScript only
// makes the small overlays (colour, circle cut out, plate, letters) and reads a
// small copy of the logo, because a Worker request has very little CPU time.
//
//   photo + logo    photo in the circle, logo below
//   photo, no logo  photo in the circle, company name below
//   logo, no photo  the logo, large, in the middle
//   neither         null (no picture, as before)
//
// Returns { buf, type: "JPEG" } or null. null or a throw means the caller uses
// the older single picture (gmVcardPhotoBytes in index.js).
import FONT from "./contact-font.mjs";

export const CARD = {
    version: 1,                          // raise on any change to the look
    size: 512,
    circle: { x: 103, y: 42, d: 306 },
    under: { cy: 404, w: 290, h: 96 },   // logo or name below the photo
    alone: { cy: 256, w: 360, h: 260 },  // logo with no photo
    fallbackBg: "#2b2b2b",
    maxBytes: 200 * 1024
};
const DARK = "#1a1a1d", LIGHT = "#ffffff";

// ── colour ────────────────────────────────────────────────────────────────
export function rgbOf(hex) {
    const n = parseInt(String(hex).slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function channel(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
export function luminance(c) { return 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2]); }
export function contrast(a, b) {
    const x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
function far(a, b, limit) { return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) > limit; }

// ── PNG ───────────────────────────────────────────────────────────────────
const CRC = new Uint32Array(256).map(function (_, n) {
    let c = n;
    for (let k = 0; k < 8; k++) { c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
    return c >>> 0;
});
function chunk(type, data) {
    const out = new Uint8Array(12 + data.length), view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) { out[4 + i] = type.charCodeAt(i); }
    out.set(data, 8);
    let c = 0xffffffff;
    for (let i = 4; i < 8 + data.length; i++) { c = CRC[(c ^ out[i]) & 255] ^ (c >>> 8); }
    view.setUint32(8 + data.length, (c ^ 0xffffffff) >>> 0);
    return out;
}
function join(parts) {
    const out = new Uint8Array(parts.reduce(function (n, p) { return n + p.length; }, 0));
    let at = 0;
    parts.forEach(function (p) { out.set(p, at); at += p.length; });
    return out;
}
async function pipe(bytes, transform) {
    return new Uint8Array(await new Response(new Response(bytes).body.pipeThrough(transform)).arrayBuffer());
}
// One colour, an 8 bit coverage per pixel (null = solid). Small and cheap.
async function packRows(w, h, cover) {
    const stride = cover ? w : Math.ceil(w / 8), rows = new Uint8Array(h * (stride + 1));
    if (cover) { for (let y = 0; y < h; y++) { rows.set(cover.subarray(y * w, (y + 1) * w), y * (w + 1) + 1); } }
    return pipe(rows, new CompressionStream("deflate"));
}
export async function coveragePng(w, h, rgb, cover, packed) {
    const head = new Uint8Array(13), view = new DataView(head.buffer);
    // A solid colour needs one bit a pixel and one palette entry.
    view.setUint32(0, w); view.setUint32(4, h); head[8] = cover ? 8 : 1; head[9] = 3;
    const colours = cover || packed ? 256 : 1;
    if (packed) { head[8] = 8; }
    const palette = new Uint8Array(colours * 3), alpha = new Uint8Array(256);
    for (let i = 0; i < 256; i++) { if (i < colours) { palette.set(rgb, i * 3); } alpha[i] = i; }
    const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("PLTE", palette)];
    if (cover || packed) { parts.push(chunk("tRNS", alpha)); }
    parts.push(chunk("IDAT", packed || await packRows(w, h, cover)), chunk("IEND", new Uint8Array(0)));
    return join(parts);
}
// Any non interlaced PNG to { w, h, rgba }. Only ever fed the small logo copies.
export async function readPng(buf) {
    const b = new Uint8Array(buf), view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (b.length < 33 || b[0] !== 137 || b[1] !== 80) { throw new Error("not a PNG"); }
    let at = 8, w = 0, h = 0, depth = 0, kind = 0, palette = null, trns = null;
    const data = [];
    while (at + 8 <= b.length) {
        const len = view.getUint32(at);
        const type = String.fromCharCode(b[at + 4], b[at + 5], b[at + 6], b[at + 7]);
        const body = b.subarray(at + 8, at + 8 + len);
        if (type === "IHDR") {
            w = view.getUint32(at + 8); h = view.getUint32(at + 12); depth = body[8]; kind = body[9];
            if (body[12]) { throw new Error("interlaced PNG"); }
        } else if (type === "PLTE") { palette = body; }
        else if (type === "tRNS") { trns = body; }
        else if (type === "IDAT") { data.push(body); }
        else if (type === "IEND") { break; }
        at += 12 + len;
    }
    const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[kind];
    if (!w || !h || w > 2048 || h > 2048 || !channels) { throw new Error("unsupported PNG"); }
    const raw = await pipe(join(data), new DecompressionStream("deflate"));
    const bpp = Math.max(1, (channels * depth) >> 3), stride = Math.ceil((w * channels * depth) / 8);
    if (raw.length < h * (stride + 1)) { throw new Error("short PNG"); }
    const lines = new Uint8Array(h * stride);
    for (let y = 0; y < h; y++) {
        const filter = raw[y * (stride + 1)];
        for (let x = 0; x < stride; x++) {
            const i = y * stride + x;
            const left = x >= bpp ? lines[i - bpp] : 0, up = y ? lines[i - stride] : 0, corner = y && x >= bpp ? lines[i - stride - bpp] : 0;
            let p = 0;
            if (filter === 1) { p = left; }
            else if (filter === 2) { p = up; }
            else if (filter === 3) { p = (left + up) >> 1; }
            else if (filter === 4) {
                const est = left + up - corner, a = Math.abs(est - left), c = Math.abs(est - up), d = Math.abs(est - corner);
                p = a <= c && a <= d ? left : (c <= d ? up : corner);
            }
            lines[i] = (raw[y * (stride + 1) + 1 + x] + p) & 255;
        }
    }
    const rgba = new Uint8Array(w * h * 4), top = (1 << Math.min(depth, 8)) - 1;
    for (let y = 0; y < h; y++) {
        const row = y * stride;
        for (let x = 0; x < w; x++) {
            const s = [0, 0, 0, 0];
            for (let c = 0; c < channels; c++) {
                const n = x * channels + c;
                if (depth === 8) { s[c] = lines[row + n]; }
                else if (depth === 16) { s[c] = lines[row + n * 2]; }
                else { s[c] = (lines[row + ((n * depth) >> 3)] >> (8 - depth - ((n * depth) % 8))) & top; }
            }
            const o = (y * w + x) * 4, scale = depth < 8 && kind === 0 ? 255 / top : 1;
            if (kind === 3) {
                rgba.set(palette.subarray(s[0] * 3, s[0] * 3 + 3), o);
                rgba[o + 3] = trns && s[0] < trns.length ? trns[s[0]] : 255;
            } else if (kind === 0 || kind === 4) {
                rgba[o] = rgba[o + 1] = rgba[o + 2] = s[0] * scale;
                rgba[o + 3] = kind === 4 ? s[1] : 255;
            } else {
                rgba[o] = s[0]; rgba[o + 1] = s[1]; rgba[o + 2] = s[2];
                rgba[o + 3] = kind === 6 ? s[3] : 255;
            }
        }
    }
    return { w: w, h: h, rgba: rgba };
}

// ── logo reading ──────────────────────────────────────────────────────────
// The colour of a logo's own solid background, or null when it has see through
// edges (or four corners that do not agree: then "mixed").
export function logoBackdrop(img) {
    const corners = [0, img.w - 1, (img.h - 1) * img.w, img.h * img.w - 1].map(function (i) { return img.rgba.subarray(i * 4, i * 4 + 4); });
    if (corners.some(function (c) { return c[3] < 250; })) { return null; }
    if (corners.some(function (c) { return far(c, corners[0], 24); })) { return "mixed"; }
    return [corners[0][0], corners[0][1], corners[0][2]];
}
// The box around what is actually drawn, so wide empty margins do not shrink
// the logo to nothing.
export function contentBox(img) {
    const bg = logoBackdrop(img);
    let x0 = img.w, y0 = img.h, x1 = -1, y1 = -1;
    for (let y = 0; y < img.h; y++) {
        for (let x = 0; x < img.w; x++) {
            const p = (y * img.w + x) * 4;
            if (img.rgba[p + 3] <= 16) { continue; }
            if (bg && bg !== "mixed" && !far(img.rgba.subarray(p, p + 3), bg, 24)) { continue; }
            if (x < x0) { x0 = x; }
            if (x > x1) { x1 = x; }
            if (y < y0) { y0 = y; }
            if (y > y1) { y1 = y; }
        }
    }
    return x1 < 0 ? null : { x0: x0, y0: y0, x1: x1 + 1, y1: y1 + 1 };
}
// Does the logo need a plate behind it to be read on this colour? null = no.
export function plateFor(img, bg) {
    const backdrop = logoBackdrop(img);
    if (backdrop === "mixed") { return LIGHT; }
    if (backdrop) {
        if (!far(backdrop, bg, 12)) { return null; }
        return "#" + backdrop.map(function (v) { return v.toString(16).padStart(2, "0"); }).join("");
    }
    let seen = 0, lost = 0, light = 0;
    for (let p = 0; p < img.rgba.length; p += 4) {
        if (img.rgba[p + 3] < 128) { continue; }
        const c = img.rgba.subarray(p, p + 3);
        seen++;
        light += luminance(c);
        if (contrast(c, bg) < 1.7) { lost++; }
    }
    if (!seen || lost / seen <= 0.35) { return null; }
    return light / seen < 0.4 ? LIGHT : DARK;
}

// ── shapes and letters ────────────────────────────────────────────────────
function circleCut(d) {
    const cover = new Uint8Array(d * d), r = d / 2;
    const clear = (r - 0.5) * (r - 0.5), solid = (r + 0.5) * (r + 0.5);
    for (let y = 0; y < d; y++) {
        for (let x = 0; x < d; x++) {
            const d2 = (x + 0.5 - r) * (x + 0.5 - r) + (y + 0.5 - r) * (y + 0.5 - r);
            if (d2 > clear) { cover[y * d + x] = d2 >= solid ? 255 : Math.round((Math.sqrt(d2) - r + 0.5) * 255); }
        }
    }
    return cover;
}
// The cut out has the same shape for every business, only its colour differs:
// its pixels are compressed once per running Worker. (Bytes are kept, never a
// promise: a Worker may not share pending work between requests.)
let circlePacked = null;
async function circlePng(d, rgb) {
    if (!circlePacked) { circlePacked = await packRows(d, d, circleCut(d)); }
    return coveragePng(d, d, rgb, null, circlePacked);
}
function roundedRect(w, h, r) {
    const cover = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const dx = Math.max(r - x - 0.5, x + 0.5 - (w - r), 0), dy = Math.max(r - y - 0.5, y + 0.5 - (h - r), 0);
            const inside = r - Math.hypot(dx, dy) + 0.5;
            cover[y * w + x] = inside >= 1 ? 255 : inside <= 0 ? 0 : Math.round(inside * 255);
        }
    }
    return cover;
}
let glyphs = null;
async function glyphTable() {
    if (glyphs) { return glyphs; }
    const bytes = Uint8Array.from(atob(FONT.data), function (c) { return c.charCodeAt(0); });
    const packed = await pipe(bytes, new DecompressionStream("deflate"));
    const map = new Map();
    let at = 0;
    Array.from(FONT.chars).forEach(function (ch, i) {
        const w = FONT.advances[i] + 2 * FONT.pad;
        map.set(ch, { at: at, w: w, advance: FONT.advances[i] });
        at += w * FONT.height;
    });
    glyphs = { map: map, packed: packed };
    return glyphs;
}
// Lines of at most maxW pixels at the largest size that fits in two lines.
export function wrapName(name, maxW, advanceOf) {
    const words = String(name).split(/\s+/).filter(Boolean);
    const width = function (s, size) { return Array.from(s).reduce(function (n, c) { return n + advanceOf(c); }, 0) * size / FONT.size; };
    for (let size = 40; size >= 26; size -= 2) {
        const lines = [""];
        words.forEach(function (word) {
            const last = lines[lines.length - 1], next = last ? last + " " + word : word;
            if (!last || width(next, size) <= maxW) { lines[lines.length - 1] = next; } else { lines.push(word); }
        });
        if (lines.length <= 2 && lines.every(function (l) { return width(l, size) <= maxW; })) { return { size: size, lines: lines }; }
    }
    let line = words.join(" ");
    while (line.length > 1 && width(line + "...", 26) > maxW) { line = line.slice(0, -1).trimEnd(); }
    return { size: 26, lines: [line + "..."] };
}
// The name as one overlay, or null when a letter is not in the font (better no
// name than a name with holes in it).
export async function nameOverlay(name, maxW) {
    const clean = String(name || "").normalize("NFC").trim();
    if (!clean) { return null; }
    const t = await glyphTable();
    if (Array.from(clean).some(function (c) { return !/\s/.test(c) && !t.map.has(c); })) { return null; }
    const space = t.map.get(" ");
    const glyph = function (c) { return t.map.get(c) || space; };
    const fit = wrapName(clean, maxW, function (c) { return glyph(c).advance; });
    const k = fit.size / FONT.size, lineH = Math.ceil(FONT.height * k), w = maxW + 8, h = lineH * fit.lines.length;
    const cover = new Uint8Array(w * h);
    const pixel = function (g, x, y) {
        if (x < 0 || y < 0 || x >= g.w || y >= FONT.height) { return 0; }
        const n = g.at + y * g.w + x, byte = t.packed[n >> 1];
        return (n & 1 ? byte & 15 : byte >> 4) * 17;
    };
    fit.lines.forEach(function (line, row) {
        const chars = Array.from(line);
        let pen = (w - chars.reduce(function (n, c) { return n + glyph(c).advance; }, 0) * k) / 2;
        chars.forEach(function (c) {
            const g = glyph(c), left = pen - FONT.pad * k;
            for (let y = 0; y < lineH; y++) {
                for (let x = Math.max(0, Math.floor(left)); x < Math.min(w, Math.ceil(left + g.w * k)); x++) {
                    const sx = (x + 0.5 - left) / k - 0.5, sy = (y + 0.5) / k - 0.5;
                    const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
                    const v = pixel(g, x0, y0) * (1 - fx) * (1 - fy) + pixel(g, x0 + 1, y0) * fx * (1 - fy) +
                        pixel(g, x0, y0 + 1) * (1 - fx) * fy + pixel(g, x0 + 1, y0 + 1) * fx * fy;
                    const i = (row * lineH + y) * w + x;
                    if (v > cover[i]) { cover[i] = Math.round(v); }
                }
            }
            pen += g.advance * k;
        });
    });
    return { w: w, h: h, cover: cover };
}

// ── compose ───────────────────────────────────────────────────────────────
const stream = function (bytes) { return new Response(bytes).body; };

async function readAsset(env, key) {
    if (!key) { return null; }
    try {
        const obj = await env.ASSETS.get(key);
        return obj ? await obj.arrayBuffer() : null;
    } catch (e) {
        console.error("[contact picture] could not read " + key + ": " + (e && e.message));
        return null;
    }
}
async function pngOf(env, bytes, transforms) {
    let chain = env.IMAGES.input(stream(bytes));
    transforms.forEach(function (t) { chain = chain.transform(t); });
    const out = await chain.output({ format: "image/png" });
    return out.response().arrayBuffer();
}
// The logo trimmed of its empty margins and sized to fit the box, plus the
// colour of the plate it needs, if any. null when it cannot be prepared.
async function prepareLogo(env, bytes, box, bg) {
    try {
        const info = await env.IMAGES.info(stream(bytes));
        const probe = await readPng(await pngOf(env, bytes, [{ width: 128, height: 128, fit: "scale-down" }]));
        const found = contentBox(probe);
        const transforms = [];
        // A rotated photo style file reports its sides swapped: never trim then.
        if (found && info.width && info.height && Math.abs(info.width / info.height / (probe.w / probe.h) - 1) < 0.08) {
            const sx = info.width / probe.w, sy = info.height / probe.h;
            const trim = {
                left: Math.max(0, Math.floor((found.x0 - 1) * sx)), top: Math.max(0, Math.floor((found.y0 - 1) * sy)),
                right: Math.max(0, Math.floor((probe.w - found.x1 - 1) * sx)), bottom: Math.max(0, Math.floor((probe.h - found.y1 - 1) * sy))
            };
            if (trim.left || trim.top || trim.right || trim.bottom) { transforms.push({ trim: trim }); }
        }
        // The plate is decided on the untrimmed copy: trimming removes the very
        // margin that shows whether the logo has a background of its own.
        const plate = plateFor(probe, bg);
        const pad = plate ? 10 : 0;
        transforms.push({ width: box.w - 2 * pad, height: box.h - 2 * pad, fit: "contain" });
        const png = await pngOf(env, bytes, transforms);
        // Only its size is needed, and that is in the header: no decode.
        const head = new DataView(png);
        return { png: png, w: head.getUint32(16), h: head.getUint32(20), plate: plate, pad: pad };
    } catch (e) {
        console.error("[contact picture] logo left out: " + (e && e.message));
        return null;
    }
}

// Where this picture is kept and what it must match. null = do not keep it:
// no business id, or a file that cannot be identified.
async function cacheSlot(env, opts, bgHex) {
    if (!opts.clientId || !env.ASSETS.head || !env.ASSETS.put) { return null; }
    try {
        const parts = [CARD.version, bgHex, String(opts.name || "")];
        for (const key of [opts.photoKey, opts.logoKey]) {
            if (!key) { parts.push(""); continue; }
            const head = await env.ASSETS.head(key);
            if (!head || !head.etag) { return null; }
            parts.push(key + "@" + head.etag);
        }
        const sum = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)));
        const who = opts.photoKey ? String(opts.photoKey).split("/").pop().replace(/\.[a-z]+$/i, "") : "logo";
        return { key: "contact-cards/" + opts.clientId + "/" + who + ".jpg",
            fp: Array.from(new Uint8Array(sum), function (b) { return b.toString(16).padStart(2, "0"); }).join("") };
    } catch (e) {
        console.error("[contact picture] cache not used: " + (e && e.message));
        return null;
    }
}
async function cached(env, slot) {
    try {
        const obj = await env.ASSETS.get(slot.key);
        if (obj && obj.customMetadata && obj.customMetadata.fp === slot.fp) { return { buf: await obj.arrayBuffer(), type: "JPEG" }; }
    } catch (e) { console.error("[contact picture] cache read failed: " + (e && e.message)); }
    return null;
}

export async function composeContactPicture(env, opts) {
    if (!env.IMAGES) { return null; }
    const bgHex = /^#[0-9a-fA-F]{6}$/.test(String(opts.brandHex || "")) ? opts.brandHex : CARD.fallbackBg;
    const slot = opts.photoKey || opts.logoKey ? await cacheSlot(env, opts, bgHex) : null;
    const kept = slot ? await cached(env, slot) : null;
    if (kept) { return kept; }
    const photo = await readAsset(env, opts.photoKey);
    const logoBytes = await readAsset(env, opts.logoKey);
    if (!photo && !logoBytes) { return null; }
    const bg = rgbOf(bgHex), size = CARD.size, c = CARD.circle;
    const box = photo ? CARD.under : CARD.alone;

    const logo = logoBytes ? await prepareLogo(env, logoBytes, box, bg) : null;
    // Logo only and it could not be prepared: the older padded logo still works.
    if (!photo && !logo) { return null; }

    const layers = [];
    if (photo) {
        layers.push({ image: env.IMAGES.input(stream(photo)).transform({ width: c.d, height: c.d, fit: "cover" }), at: { left: c.x, top: c.y } });
        layers.push({ image: stream(await circlePng(c.d, bg)), at: { left: c.x, top: c.y } });
    }
    if (logo) {
        const left = Math.round((size - logo.w) / 2), top = Math.round(box.cy - logo.h / 2);
        if (logo.plate) {
            const w = logo.w + 2 * logo.pad, h = logo.h + 2 * logo.pad;
            layers.push({ image: stream(await coveragePng(w, h, rgbOf(logo.plate), roundedRect(w, h, 12))), at: { left: left - logo.pad, top: top - logo.pad } });
        }
        layers.push({ image: stream(logo.png), at: { left: left, top: top } });
    } else {
        const text = await nameOverlay(opts.name, box.w);
        if (text) {
            const ink = rgbOf(contrast(bg, rgbOf(LIGHT)) >= contrast(bg, rgbOf(DARK)) ? LIGHT : DARK);
            layers.push({ image: stream(await coveragePng(text.w, text.h, ink, text.cover)), at: { left: Math.round((size - text.w) / 2), top: Math.round(box.cy - text.h / 2) } });
        }
    }

    let chain = env.IMAGES.input(stream(await coveragePng(size, size, bg, null)));
    for (const layer of layers) { chain = chain.draw(layer.image, layer.at); }
    const out = await chain.output({ format: "image/jpeg", quality: 85 });
    const buf = await out.response().arrayBuffer();
    if (!buf.byteLength || buf.byteLength > CARD.maxBytes) {
        console.error("[contact picture] empty or over the size limit, left out");
        return null;
    }
    // Kept only when everything on file made it into the picture.
    if (slot && (!opts.photoKey || photo) && (!opts.logoKey || logo)) {
        try { await env.ASSETS.put(slot.key, buf, { httpMetadata: { contentType: "image/jpeg" }, customMetadata: { fp: slot.fp } }); }
        catch (e) { console.error("[contact picture] not cached: " + (e && e.message)); }
    }
    return { buf: buf, type: "JPEG" };
}
