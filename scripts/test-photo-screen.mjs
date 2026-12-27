// The salesperson's photo screen (gm.js, gmPhoto*): the same frame as the
// composed card, crop maths, camera refused or missing, a camera that answers
// after the screen is gone, and saving through the existing upload route. The
// real gm.js code runs against a small fake page. No camera, no network.
//
//   node scripts/test-photo-screen.mjs
import { readFileSync } from "node:fs";
import { CARD, contentBox, plateFor, logoBackdrop } from "../worker/contact-picture.mjs";
import { build } from "./fixtures/d1-shim.mjs";

let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) fail++; };
const gm = readFileSync(new URL("../gm.js", import.meta.url), "utf8");
const src = gm.slice(gm.indexOf("var GM_PHOTO_CARD ="), gm.indexOf("// The salesperson's own digital business card:"));

function page({ lang = "en", media } = {}) {
  const sent = [], drawn = [], toasts = [];
  const ctx = new Proxy({}, { get: (t, k) => k === "measureText" ? (s) => ({ width: s.length * 20 }) : k === "getImageData" ? () => ({ data: [] }) : (...a) => { if (k === "drawImage") drawn.push(a); }, set: () => true });
  const el = () => {
    const kids = {};
    const e = { style: {}, children: [], hidden: false, value: "", width: 0, height: 0, textContent: "", innerHTML: "",
      querySelector: (q) => (kids[q] = kids[q] || el()), addEventListener() {}, getContext: () => ctx, setAttribute() {},
      toBlob: (cb) => cb(new Blob(["x"])), getBoundingClientRect: () => ({ width: 360 }), play: async () => {} };
    return e;
  };
  const body = { list: [], appendChild: (e) => { e.parentNode = body; body.list.push(e); }, removeChild: (e) => { body.list.splice(body.list.indexOf(e), 1); } };
  const env = {
    gmT: (pt, en) => (lang === "pt" ? pt : en), escHtml: (s) => String(s), gmToast: (m) => toasts.push(m),
    gmApi: async (path, opts) => { sent.push({ path, opts }); return { card_look: null }; },
    document: { createElement: el, body, getElementById: () => el(), addEventListener() {}, hidden: false },
    window: { addEventListener() {} }, navigator: { mediaDevices: media }, requestAnimationFrame() {},
    Image: class {}, URL, File, Blob, FormData, fetch: async () => ({ ok: false }), console: { error() {}, log: console.log }
  };
  const api = new Function(...Object.keys(env), src + "\nreturn { gmPhotoScreenOpen, gmPhotoScreenClose, gmPhotoCapture, gmPhotoSave, gmPhotoUse, gmPhotoMode, gmPhotoCrop, gmPhotoLogoLook, card: GM_PHOTO_CARD, state: function() { return gmPhoto; } };")(...Object.values(env));
  const text = () => api.state().el.querySelector("#gmPhotoHint").textContent;
  const buttons = () => api.state().el.querySelector("#gmPhotoButtons").innerHTML;
  return { api, sent, drawn, toasts, body, text, buttons };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const track = () => { const t = { stopped: false, stop() { this.stopped = true; } }; return { t, stream: { getTracks: () => [t] } }; };
const rejects = (name) => ({ getUserMedia: async () => { const e = new Error(name); e.name = name; throw e; } });

// ── the same frame as the composed card ───────────────────────────────────
{
  const C = page().api.card;
  ok(C.size === CARD.size && C.x === CARD.circle.x && C.y === CARD.circle.y && C.d === CARD.circle.d &&
    C.cy === CARD.under.cy && C.w === CARD.under.w && C.h === CARD.under.h && C.fallbackBg === CARD.fallbackBg, "the screen's circle, logo box and fallback colour are the Worker's");
}
{
  const look = page().api.gmPhotoLogoLook, teal = [18, 58, 68];
  const make = (paint) => { const rgba = new Uint8Array(20 * 10 * 4); for (let y = 0; y < 10; y++) for (let x = 0; x < 20; x++) rgba.set(paint(x, y), (y * 20 + x) * 4); return { w: 20, h: 10, rgba }; };
  const inside = (x, y) => x > 3 && x < 16 && y > 2 && y < 7, clear = [0, 0, 0, 0];
  const cases = { dark: [10, 20, 30, 255], gold: [201, 164, 58, 255], white: [255, 255, 255, 255] };
  let same = true;
  for (const ink of Object.values(cases)) for (const back of [clear, [255, 255, 255, 255], [...teal, 255]]) {
    const img = make((x, y) => (inside(x, y) ? ink : back));
    for (const bg of [teal, [255, 255, 255]]) {
      const a = look(img, bg);
      same = same && a.plate === plateFor(img, bg) && JSON.stringify(a.box) === JSON.stringify(contentBox(img)) && logoBackdrop(img) !== "mixed";
    }
  }
  ok(same, "margins and the readability plate are decided exactly as the Worker decides them");
}
// ── drag and zoom stay inside the picture ─────────────────────────────────
{
  const crop = page().api.gmPhotoCrop;
  const p = { sw: 1000, sh: 600, cx: 500, cy: 300, zoom: 1 };
  ok(JSON.stringify(crop(p)) === JSON.stringify({ sx: 200, sy: 0, s: 600 }), "a wide photo starts as its centre square");
  p.cx = -50; p.cy = 9999;
  ok(JSON.stringify(crop(p)) === JSON.stringify({ sx: 0, sy: 0, s: 600 }), "dragging cannot leave the picture");
  p.zoom = 99; ok(crop(p).s === 150, "zoom stops at 4");
  p.zoom = 0.1; ok(crop(p).s === 600, "zoom cannot go below the full square");
}
// ── camera refused, missing, late ─────────────────────────────────────────
for (const [label, media, words, lang] of [
  ["permission refused (English)", rejects("NotAllowedError"), "Camera access was not allowed", "en"],
  ["permission refused (Portuguese)", rejects("NotAllowedError"), "A câmera não foi permitida", "pt"],
  ["no camera on the device", rejects("NotFoundError"), "No camera was found", "en"],
  ["no camera support at all", undefined, "No camera was found", "en"]
]) {
  const p = page({ media, lang }); p.api.gmPhotoScreenOpen("Lucas"); await tick(); await tick();
  ok(p.api.state().mode === "none" && p.text().includes(words) && p.buttons().includes(lang === "pt" ? "Escolher foto" : "Choose a photo"), label + ": says so and offers choosing a photo");
}
{
  const { t, stream } = track(); let answer;
  const p = page({ media: { getUserMedia: () => new Promise((r) => { answer = r; }) } });
  p.api.gmPhotoScreenOpen("Lucas"); p.api.gmPhotoScreenClose(); answer(stream); await tick();
  ok(t.stopped && p.body.list.length === 0, "a camera that answers after the screen closed is switched off");
}
{
  const { t, stream } = track();
  const p = page({ media: { getUserMedia: async () => stream } });
  p.api.gmPhotoScreenOpen("Lucas"); await tick(); await tick();
  ok(p.api.state().mode === "live" && p.buttons().includes("Take photo") && p.buttons().includes("Choose a photo") && p.text().includes("inside the circle"), "live view: take, switch or choose");
  p.api.state().video.videoWidth = 1280; p.api.state().video.videoHeight = 720;
  p.api.gmPhotoCapture();
  ok(p.api.state().mode === "preview" && t.stopped && p.buttons().includes("Save photo") && p.buttons().includes("Retake"), "taking the photo stops the camera and shows the result with save and retake");
  ok(!p.sent.some((s) => s.opts), "nothing is uploaded before Save");
  p.api.gmPhotoScreenClose();
}
// ── save ──────────────────────────────────────────────────────────────────
{
  let after = 0;
  const p = page({ media: undefined });
  p.api.gmPhotoScreenOpen("Ana Souza", () => after++);
  p.api.gmPhotoUse({}, 4000, 3000, "adjust");
  ok(p.api.state().sw === 2048 && p.api.state().mode === "adjust" && p.buttons().includes("Preview"), "a chosen photo is opened for dragging and zooming");
  p.drawn.length = 0;
  p.api.gmPhotoSave(); await tick(); await tick();
  const up = p.sent.find((s) => s.opts);
  ok(up && up.path === "seller-profiles/Ana%20Souza/photo" && up.opts.method === "POST" && up.opts.formData.get("photo").type === "image/jpeg", "saved through the existing upload route as a JPEG");
  ok(p.drawn.some((a) => a.slice(5).join() === "0,0,512,512"), "only the framed square is cut, at 512, in the page");
  ok(after === 1 && p.body.list.length === 0 && p.toasts.includes("Photo saved"), "the screen closes and the card sheet is refreshed");
}
// ── the company look the screen draws ─────────────────────────────────────
{
  const F = build(["gmSellerCardLook", "referralHexOrNull", "logoVersionParam"], [], {
    gmDocSettingsRow: async () => ({ legal_name: "Marlow Pool & Patio", brand_primary: null })
  });
  const look = await F.gmSellerCardLook({ DB: { prepare: () => ({ bind: () => ({ first: async () => ({ name: "x", logo_url: "logos/c-1.png", referral_bg_color: "#123b45" }) }) }) } }, "c", "https://w.test");
  ok(look.company === "Marlow Pool & Patio" && look.brand === "#123b45" && look.logo_url === "https://w.test/api/clients/c/logo-image?v=c-1", "name, colour and logo are the ones the card uses");
}

console.log(fail ? ("\n" + fail + " FAILED") : "\nALL PASS");
process.exit(fail ? 1 : 0);
