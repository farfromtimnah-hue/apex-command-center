// The composed contact card picture (worker/contact-picture.mjs): brand colour,
// photo in a circle, logo or name below, and every fallback. The real module and
// the real gmBuildVcard run against a fake R2 and a small fake Images binding
// that really trims and resizes PNG pixels and records what is drawn where.
// No network, no production data, sample names only.
//
//   node scripts/test-contact-picture.mjs
import { deflateSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { build } from "./fixtures/d1-shim.mjs";
import { CARD, composeContactPicture, readPng, coveragePng, nameOverlay, plateFor, rgbOf } from "../worker/contact-picture.mjs";

let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) fail++; };

// ── tiny RGBA PNG writer for the sample logos ─────────────────────────────
function png(w, h, paint) {
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(paint(x, y), y * (w * 4 + 1) + 1 + x * 4);
  const chunk = (t, d) => {
    const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4); d.copy(b, 8);
    return b; // checksums are not read back
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 6;
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))])).buffer;
}
const CLEAR = [0, 0, 0, 0];
// A logo: a solid bar inside a margin, on a see through (or given) background.
const logo = (w, h, ink, back = CLEAR, margin = Math.round(Math.min(w, h) / 20)) =>
  png(w, h, (x, y) => (x >= margin && x < w - margin && y >= margin && y < h - margin ? ink : back));
const GOLD = [201, 164, 58, 255], WHITE = [255, 255, 255, 255], NAVY = [10, 20, 30, 255], TEAL = "#123a44";

const bytesOf = async (s) => new Uint8Array(await new Response(s).arrayBuffer());
function fakeImages(log, opts = {}) {
  async function apply(bytes, transforms) {
    let img = await readPng(bytes);
    for (const t of transforms) {
      if (t.trim) {
        const { left, top, right, bottom } = t.trim;
        img = resample(img, left, top, img.w - left - right, img.h - top - bottom, img.w - left - right, img.h - top - bottom);
        continue;
      }
      let k = Math.min(t.width / img.w, t.height / img.h);
      if (t.fit === "scale-down") k = Math.min(1, k);
      img = resample(img, 0, 0, img.w, img.h, Math.max(1, Math.round(img.w * k)), Math.max(1, Math.round(img.h * k)));
    }
    return img;
  }
  function chainOf(src) {
    const transforms = [], draws = [];
    const chain = {
      src, transforms,
      transform(t) { transforms.push(t); return chain; },
      draw(image, at) { draws.push({ image, at }); return chain; },
      async output(o) {
        if (!o || !o.format) throw new Error("output() needs a format");
        const bytes = await bytesOf(src);
        let out;
        if (draws.length) {
          const layers = [];
          for (const d of draws) {
            if (d.image.transforms) { layers.push({ at: d.at, photo: true, transforms: d.image.transforms, w: d.image.transforms[0].width, h: d.image.transforms[0].height }); continue; }
            const im = await readPng(await bytesOf(d.image));
            layers.push({ at: d.at, w: im.w, h: im.h, img: im });
          }
          log.push({ base: await readPng(bytes), layers, format: o.format });
          out = new Uint8Array(opts.size || 40000);
          out.set(new TextEncoder().encode("COMPOSED " + JSON.stringify(layers.map((l) => [l.at, l.w, l.h, l.img ? Array.from(l.img.rgba.slice(0, 4)) : "photo"]))).slice(0, out.length));
        } else {
          const img = await apply(bytes, transforms);
          out = new Uint8Array(png(img.w, img.h, (x, y) => img.rgba.subarray((y * img.w + x) * 4, (y * img.w + x) * 4 + 4)));
        }
        return { response: () => new Response(out) };
      }
    };
    return chain;
  }
  return { input: chainOf, async info(s) { const im = await readPng(await bytesOf(s)); return { width: im.w, height: im.h, format: "image/png" }; } };
}
function resample(img, x0, y0, sw, sh, w, h) {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = ((y0 + Math.floor(y * sh / h)) * img.w + x0 + Math.floor(x * sw / w)) * 4;
    rgba.set(img.rgba.subarray(p, p + 4), (y * w + x) * 4);
  }
  return { w, h, rgba };
}
const PHOTO = "seller-photos/c/lucas.jpg";
function world(files, opts) {
  const log = [];
  return { log, env: { IMAGES: fakeImages(log, opts), ASSETS: { get: async (k) => files[k] ? { httpMetadata: { contentType: "image/jpeg" }, arrayBuffer: async () => files[k].slice(0) } : null } } };
}
async function run(files, o) {
  const w = world(files, o.fake);
  const out = await composeContactPicture(w.env, { photoKey: o.photo === undefined ? PHOTO : o.photo, logoKey: o.logo === undefined ? "logo" : o.logo, brandHex: o.brand === undefined ? TEAL : o.brand, name: o.name || "Marlow Pool & Patio" });
  return { out, comp: w.log[w.log.length - 1] };
}
const face = () => png(64, 64, () => GOLD);
const hex = (c) => Array.from(c.slice(0, 3));
const circleLayers = (comp) => comp.layers.slice(0, 2);
const logoLayer = (comp) => comp.layers[comp.layers.length - 1];
// Every corner of a layer is inside the round crop a phone applies.
const insideRound = (l) => [[0, 0], [l.w, 0], [0, l.h], [l.w, l.h]].every(([x, y]) => Math.hypot(l.at.left + x - 256, l.at.top + y - 256) <= 256);

// ── photo and logo ────────────────────────────────────────────────────────
{
  const { out, comp } = await run({ [PHOTO]: face(), logo: logo(600, 140, GOLD) }, {});
  ok(out && out.type === "JPEG", "photo + logo gives one JPEG");
  ok(comp.base.w === 512 && comp.base.h === 512 && String(hex(comp.base.rgba)) === String(rgbOf(TEAL)), "the canvas is 512 square in the company colour");
  const [ph, mask] = circleLayers(comp);
  ok(ph.photo && ph.transforms[0].fit === "cover" && ph.w === CARD.circle.d && ph.h === CARD.circle.d, "the photo is cut to a square the size of the circle");
  const d = CARD.circle.d, alpha = (x, y) => mask.img.rgba[(y * d + x) * 4 + 3];
  ok(alpha(0, 0) === 255 && alpha(d >> 1, d >> 1) === 0 && alpha(d >> 1, 1) === 0 && mask.at.top === ph.at.top, "the cut out is solid outside the circle and clear inside");
  const l = logoLayer(comp);
  ok(comp.layers.length === 3, "a gold logo on teal needs no plate");
  ok(l.at.top >= CARD.circle.y + CARD.circle.d && insideRound(l), "the logo sits below the circle, whole inside the round crop");
}

// ── very wide and very tall logos stay whole ──────────────────────────────
for (const [label, w, h] of [["very wide", 1200, 80], ["very tall", 100, 700]]) {
  const { comp } = await run({ [PHOTO]: face(), logo: logo(w, h, GOLD, CLEAR, 0 + 4) }, {});
  const l = logoLayer(comp);
  ok(l.w <= CARD.under.w && l.h <= CARD.under.h && Math.abs((l.w / l.h) / (w / h) - 1) < 0.12, label + " logo keeps its shape inside its box (" + l.w + "x" + l.h + ")");
  ok(insideRound(l) && l.at.top >= CARD.circle.y + CARD.circle.d, label + " logo is inside the round crop and clear of the photo");
}

// ── wide empty margins are trimmed so the logo is not tiny ────────────────
{
  const { comp } = await run({ [PHOTO]: face(), logo: logo(600, 300, GOLD, CLEAR, 100) }, {});
  ok(logoLayer(comp).w > 260, "empty margins are trimmed before sizing (" + logoLayer(comp).w + " wide)");
}

// ── readability ───────────────────────────────────────────────────────────
{
  const plateOf = (comp) => comp.layers.length === 4 ? hex(comp.layers[2].img.rgba.slice((comp.layers[2].w * 30 + 30) * 4)) : null;
  let r = await run({ [PHOTO]: face(), logo: logo(600, 140, NAVY) }, {});
  ok(String(plateOf(r.comp)) === "255,255,255" && insideRound(r.comp.layers[2]), "a dark logo on a dark colour gets a white plate, inside the round crop");
  r = await run({ [PHOTO]: face(), logo: logo(600, 140, WHITE) }, { brand: "#ffffff" });
  ok(String(plateOf(r.comp)) === "26,26,29", "a white logo on a white colour gets a dark plate");
  r = await run({ [PHOTO]: face(), logo: logo(600, 300, NAVY, WHITE, 60) }, {});
  ok(String(plateOf(r.comp)) === "255,255,255", "a logo with its own white background sits on a plate of that white");
  r = await run({ [PHOTO]: face(), logo: logo(600, 300, WHITE, [...rgbOf(TEAL), 255], 60) }, {});
  ok(r.comp.layers.length === 3, "a logo whose background is already the company colour gets no plate");
  ok(plateFor({ w: 2, h: 2, rgba: new Uint8Array([0,0,0,0, 255,255,255,255, 255,255,255,255, 0,0,0,0]) }, rgbOf(TEAL)) === null, "a light logo on a dark colour needs no plate");
}

// ── no photo ──────────────────────────────────────────────────────────────
{
  const { out, comp } = await run({ logo: logo(1200, 200, GOLD) }, { photo: null });
  ok(out && comp.layers.length === 1, "no photo: the logo alone, no empty circle");
  const l = logoLayer(comp);
  ok(l.w > CARD.under.w && insideRound(l) && Math.abs(l.at.top + l.h / 2 - 256) <= 1, "no photo: the logo is large and centred");
  const gone = await run({ logo: logo(600, 140, GOLD) }, {});
  ok(gone.out && gone.comp.layers.length === 1, "a photo key with no file behind it is treated as no photo");
}

// ── no logo ───────────────────────────────────────────────────────────────
{
  const inked = (l) => l.img.rgba.filter((v, i) => i % 4 === 3 && v > 128).length;
  const { comp } = await run({ [PHOTO]: face() }, { logo: null });
  const t = logoLayer(comp);
  ok(comp.layers.length === 3 && inked(t) > 500 && String(hex(t.img.rgba)) === "255,255,255", "no logo: the company name is written below the photo, white on a dark colour");
  ok(insideRound(t), "no logo: the name is inside the round crop");
  const light = await run({ [PHOTO]: face() }, { logo: null, brand: "#f4efe6" });
  ok(String(hex(logoLayer(light.comp).img.rgba)) === "26,26,29", "the name is dark on a light colour");
  const broken = await run({ [PHOTO]: face(), logo: new Uint8Array([1, 2, 3]).buffer }, {});
  ok(broken.out && broken.comp.layers.length === 3, "a logo file that cannot be read gives the name instead");
}

// ── names: Portuguese, long, and letters the font does not have ───────────
{
  const pt = await nameOverlay("Piscinas São João & Construções", CARD.under.w);
  ok(pt && pt.h <= CARD.under.h, "Portuguese accents are drawn, in at most two lines");
  const long = await nameOverlay("The Extraordinarily Comprehensive Pool Patio Screen Enclosure and Outdoor Living Company of Central Florida", CARD.under.w);
  ok(long && long.h <= CARD.under.h, "a very long name is shortened to fit");
  ok(await nameOverlay("池 Pools", CARD.under.w) === null, "a name with letters the font lacks is left out, not drawn with holes");
}

// ── no colour, neither picture, limits ────────────────────────────────────
{
  for (const brand of [null, "javascript:alert(1)"]) {
    const { comp } = await run({ [PHOTO]: face() }, { logo: null, brand });
    ok(String(hex(comp.base.rgba)) === String(rgbOf(CARD.fallbackBg)), "brand " + brand + " uses the fixed fallback colour");
  }
  ok((await run({}, { photo: null, logo: null })).out === null, "neither photo nor logo: no composed picture");
  ok((await run({ [PHOTO]: face() }, { logo: null, fake: { size: CARD.maxBytes + 1 } })).out === null, "a result over the size limit is refused");
  const real = await coveragePng(512, 512, rgbOf(TEAL), null);
  ok((await readPng(real)).w === 512 && real.length < 4000, "the colour canvas sent to Images is tiny");
}

// ── through the real vCard builder ────────────────────────────────────────
{
  const F = build(["gmVcardPhotoBytes", "gmContactPictureBytes", "gmBuildVcard", "gmVcardEsc", "gmVcardFold", "gmBytesToB64", "referralHexOrNull"], ["GM_VCARD_PHOTO_SIZE", "GM_VCARD_PHOTO_PAD_BG"], {});
  const files = { [PHOTO]: face(), logo: logo(600, 140, GOLD) };
  const card = async (lang, brand, env) => F.gmBuildVcard(env, { company: "Marlow Pool & Patio", first: "Lucas", phone: "4075550100", urls: [],
    note: lang === "pt" ? "Conhece alguém que precisa disso?" : "Know someone who needs this?", logoKey: "logo", sellerPhotoKey: PHOTO, brandHex: brand });
  const photoOf = (v) => Buffer.from(v.replace(/\r\n /g, "").match(/PHOTO;ENCODING=b;TYPE=JPEG:([A-Za-z0-9+/=]+)/)[1], "base64");
  const en = await card("en", TEAL, world(files).env), pt = await card("pt", TEAL, world(files).env);
  ok(photoOf(en).toString().startsWith("COMPOSED"), "the vCard carries the composed picture");
  ok(photoOf(en).equals(photoOf(pt)), "Portuguese and English cards carry the same picture");
  ok(pt.indexOf("Conhece") !== -1 && en.indexOf("Know someone") !== -1 && en.indexOf("FN:Lucas (Marlow Pool & Patio)") !== -1, "the text of both cards is as before");
  ok(en.split("\r\n").every((l) => l.length <= 75), "vCard lines are folded");
  ok(en.length < 300 * 1024, "the whole vCard stays well inside contact size limits");
  const recolored = world(files); await card("en", "#aa2200", recolored.env);
  ok(String(hex(recolored.log[0].base.rgba)) === "170,34,0", "a new company colour is on the very next card (nothing is cached)");
  const swapped = world({ [PHOTO]: face(), logo: logo(100, 100, GOLD) }); await card("en", TEAL, swapped.env);
  ok(logoLayer(swapped.log[0]).w === logoLayer(swapped.log[0]).h, "a new logo is on the very next card");
  const noDraw = world(files); noDraw.env.IMAGES = { info: noDraw.env.IMAGES.info, input: () => { throw new Error("Images is down"); } };
  ok(photoOf(await card("en", TEAL, noDraw.env)).equals(Buffer.from(files[PHOTO])), "if Images fails, the card still carries the salesperson's photo as before");
}

// ── composed once, kept, recomposed on any change, never a fallback ───────
{
  const files = { [PHOTO]: face(), logo: logo(600, 140, GOLD) };
  const store = new Map(), tags = new Map();
  const w = world(files);
  const plain = w.env.ASSETS.get;
  w.env.ASSETS = {
    get: async (k) => store.get(k) || plain(k),
    head: async (k) => (files[k] ? { etag: tags.get(k) || "1" } : null),
    put: async (k, buf, o) => store.set(k, { customMetadata: o.customMetadata, arrayBuffer: async () => buf })
  };
  const o = { clientId: "c", photoKey: PHOTO, logoKey: "logo", brandHex: TEAL, name: "Marlow Pool & Patio" };
  const composed = () => w.log.length;
  const first = await composeContactPicture(w.env, o), again = await composeContactPicture(w.env, o);
  ok(composed() === 1 && Buffer.from(first.buf).equals(Buffer.from(again.buf)), "a second download is served from the kept copy, not composed again");
  ok([...store.keys()].join() === "contact-cards/c/lucas.jpg", "one kept picture per salesperson, under the business's own folder");
  let n = 1;
  const changes = [
    ["a new photo in the same file name", () => tags.set(PHOTO, "2"), o],
    ["a new logo file", () => tags.set("logo", "2"), o],
    ["a new colour", () => {}, { ...o, brandHex: "#aa2200" }],
    ["a new company name", () => {}, { ...o, name: "Marlow Pools" }],
    ["a new template version", () => { CARD.version++; }, o]
  ];
  for (const [label, change, opts] of changes) {
    change(); await composeContactPicture(w.env, opts);
    ok(composed() === ++n && store.size === 1, label + " recomposes, over the same kept file");
  }
  CARD.version--;
  store.clear();
  await composeContactPicture(world(files).env, o);
  w.env.ASSETS.get = async (k) => store.get(k) || (k === "logo" ? { arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer } : plain(k));
  ok((await composeContactPicture(w.env, o)) !== null && store.size === 0, "a picture that had to use the name instead of the logo is not kept");
  w.env.ASSETS.get = async (k) => store.get(k) || (k === PHOTO ? null : plain(k));
  await composeContactPicture(w.env, o);
  ok(store.size === 0, "a picture made without a photo that is on file is not kept");
  w.env.ASSETS.get = async (k) => store.get(k) || plain(k);
  w.env.IMAGES = { info: w.env.IMAGES.info, input: () => { throw new Error("Images is down"); } };
  await composeContactPicture(w.env, o).catch(() => null);
  ok(store.size === 0, "nothing is kept when Images fails");
  const registry = JSON.parse(readFileSync(new URL("../data/deletion-registry-v1.json", import.meta.url), "utf8"));
  ok(registry.prefixes.some((p) => p.re === "^contact-cards/{client}/" && p.picture === true), "the kept pictures are in the business deletion list");
}

console.log(fail ? ("\n" + fail + " FAILED") : "\nALL PASS");
process.exit(fail ? 1 : 0);
