// Promo page buttons on iPhone: caption with link, save and share in the app
// (native plugin), and the browser share menu that needs a second tap when the
// video arrives too late. Runs the REAL page code with stubbed browser parts.
//
//   node scripts/test-bs-promo-video.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";

const here = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const page = here("bs-promo.html");
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label +
    (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};
const tick = () => new Promise((r) => setTimeout(r, 10));
const code = page.slice(page.indexOf("var promo = { promos"), page.indexOf("    function loadPromo()"));

function run(opts) {
  const els = {}, calls = { share: [], native: [], copied: [], external: [] };
  const el = (id) => els[id] || (els[id] = { textContent: "", className: "", value: id.indexOf("post-") === 0 ? opts.text || "" : "" });
  const activation = { isActive: true };
  const ctx = {
    document: { getElementById: el }, window: {}, encodeURIComponent,
    navigator: {
      userAgent: "iPhone", userActivation: activation,
      clipboard: { writeText: (s) => { calls.copied.push(s); return Promise.resolve(); } },
      canShare: () => true, share: (d) => { calls.share.push(Object.keys(d)); return Promise.resolve(); }
    },
    // The video arrives after the tap has expired, as a 20 MB file does on a phone.
    fetch: () => { activation.isActive = false; return Promise.resolve({ ok: true, blob: () => Promise.resolve("x") }); },
    File: function (parts, name) { this.name = name; },
    t: (pt, en) => en, isEn: () => true, escHtml: (s) => s || ""
  };
  if (opts.native) {
    const media = {};
    for (const m of ["saveVideo", "shareVideo"]) {
      media[m] = (a) => { calls.native.push([m, a.filename]); return opts.deny ? Promise.reject({ code: "denied" }) : Promise.resolve(); };
    }
    ctx.window = {
      apexIsNative: () => true, apexOpenExternal: (u) => calls.external.push(u),
      Capacitor: { Plugins: opts.noPlugin ? {} : { ApexMedia: media } }
    };
  }
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  vm.runInContext("promo.lang = 'en'; promo.promos = [{ slug: 'w', entries: { en: { video_src: 'https://v/x.mp4' } } }];", ctx);
  const btn = { disabled: false, getAttribute: () => "w" };
  return { ctx, calls, activation, el, btn, call: (fn) => ctx[fn](btn) };
}

const link = "https://apex.resonateai.online/join/";
let r = run({ text: "Hello" });
r.call("copyPromoText"); await tick();
t("copy puts the caption and the link", r.calls.copied, ["Hello\n\n" + link]);
r = run({ text: "" });
r.call("copyPromoText"); await tick();
t("with no caption the link alone is copied, and the page says so", [r.calls.copied, r.el("msg-w").textContent], [[link], "No post text written yet. Link copied."]);

r = run({ native: true });
r.call("saveVideo"); await tick();
t("app: download saves to Photos with the native plugin", [r.calls.native, r.el("vmsg-w").textContent], [[["saveVideo", "apex-promo-w-en.mp4"]], "Saved to Photos."]);
r.call("shareVideo"); await tick();
t("app: share uses the native plugin, not the web share", [r.calls.native[1], r.calls.share.length], [["shareVideo", "apex-promo-w-en.mp4"], 0]);
r = run({ native: true, deny: true });
r.call("saveVideo"); await tick();
t("app: Photos refused is explained", r.el("vmsg-w").textContent, "Allow Apex to add to Photos in iPhone Settings.");
r = run({ native: true, noPlugin: true });
r.call("saveVideo"); await tick();
t("app: a build without the plugin says to update", r.el("vmsg-w").textContent, "Update the app to use this button.");
r = run({ native: true, text: "Hi" });
const stayed = r.ctx.openShare("x", r.btn); await tick();
t("app: a social button opens inside the app with text and link", [stayed, r.calls.external], [false, ["https://x.com/intent/post?text=" + encodeURIComponent("Hi\n\n" + link)]]);

r = run({});
r.call("saveVideo"); await tick();
t("browser: a late video asks for a second tap instead of failing", [r.calls.share.length, r.el("vmsg-w").textContent], [0, "Video ready. Tap the button again."]);
r.activation.isActive = true;
r.call("saveVideo"); await tick();
t("browser: the second tap shares the file alone", r.calls.share, [["files"]]);

// Share on WhatsApp: the typed message is copied, the file alone is shared.
r = run({ text: "Hello" });
r.el("wa-w").value = "  Oi! Olha isso.  ";
r.call("shareWhatsApp"); await tick();
r.activation.isActive = true;
r.call("shareWhatsApp"); await tick();
t("whatsapp: the message is copied without a link, and the file goes alone", [r.calls.copied, r.calls.share], [["Oi! Olha isso.", "Oi! Olha isso."], [["files"]]]);
r = run({});
r.el("wa-w").value = "";
r.call("shareWhatsApp"); await tick();
t("whatsapp: an empty message leaves the clipboard alone", r.calls.copied, []);
r = run({ native: true });
r.el("wa-w").value = "Hi";
r.call("shareWhatsApp"); await tick();
t("whatsapp in the app: copies, then the native share menu", [r.calls.copied, r.calls.native], [["Hi"], [["shareVideo", "apex-promo-w-en.mp4"]]]);
r = run({});
r.ctx.fetch = (u) => Promise.resolve(u === "https://v/x.mp4" ? { ok: false, status: 404 } : { ok: true, blob: () => Promise.resolve("x") });
r.ctx.apiFetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ promos: [{ slug: "w", entries: { en: { video_src: "https://v/new.mp4" } } }] }) });
r.call("shareWhatsApp"); await tick();
t("whatsapp: an expired video address is renewed and the video still shared", r.calls.share, [["files"]]);

const plist = here("ios/App/App/Info.plist"), project = here("ios/App/App.xcodeproj/project.pbxproj");
t("the app asks for Photos with a reason", plist.includes("NSPhotoLibraryAddUsageDescription"), true);
t("the plugin is in the Xcode build and registered", [project.includes("ApexMediaPlugin.swift in Sources"), here("ios/App/App/ApexUptimePlugin.swift").includes("registerPluginInstance(ApexMediaPlugin())")], [true, true]);
t("the bundled copies match the page", [here("www/bs-promo.html") === page, here("ios/App/App/public/bs-promo.html") === page], [true, true]);

console.log(fails ? "\n" + fails + " FAILED" : "\nAll passed");
process.exit(fails ? 1 : 0);
