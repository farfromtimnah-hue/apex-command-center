// Small fixes 2026-12-17: license tick keeps numbers, presets save on leaving a box, link-in-bio survives a save,
// the Worker's own change-request sentence reads in Portuguese, automatic lead notes follow the business language.
//   node scripts/test-small-fixes-1217.mjs
import { readFileSync } from "node:fs";
let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) fail++; };
const read = (r) => readFileSync(new URL("../" + r, import.meta.url), "utf8");
const fnSrc = (src, name) => { const i = src.indexOf("function " + name + "("); let d = 0, j = src.indexOf("{", i); for (let k = j; k < src.length; k++) { if (src[k] === "{") d++; if (src[k] === "}" && --d === 0) return src.slice(i, k + 1); } };
for (const f of ["gm.js", "ios/App/App/public/gm.js"]) {
  const src = read(f);
  // License tick: behaviour on a fake draft
  let saved = null, focused = false;
  const ctx = { gmDocDraft: { license_not_required: false, licenses: ["CBC123", ""] }, gmDocLicHeld: null, gmDocSettings: {},
    document: { getElementById: () => null, querySelector: () => ({ focus: () => { focused = true; } }) },
    gmDocRepaintLicenses() {}, gmDocLicenseNotRequiredStatedText: () => "", gmDocLicenseNotRequiredSave() { saved = JSON.parse(JSON.stringify(ctx.gmDocDraft)); ctx.savedHeld = ctx.gmDocLicHeld; } };
  const body = fnSrc(src, "gmDocLicenseNotRequiredSet");
  const run = new Function("c", "with(c){ " + body + "; var gmDocLicHeldSet = function(v){ gmDocLicHeld = v; }; return { set: gmDocLicenseNotRequiredSet, setHeld: function(v){ gmDocLicHeld = v; }, held: function(){ return gmDocLicHeld; } }; }")(ctx);
  run.set(true);
  ok(run.held() && run.held()[0] === "CBC123" && ctx.gmDocDraft.licenses.length === 1 && ctx.gmDocDraft.licenses[0] === "", f + ": ticking keeps the number held and clears the boxes");
  run.set(false);
  ok(ctx.gmDocDraft.licenses[0] === "CBC123" && saved && saved.license_not_required === false, f + ": unticking puts the number back and saves");
  saved = null; focused = false; run.setHeld(null); ctx.gmDocDraft = { license_not_required: true, licenses: [""] };
  run.set(false);
  ok(saved === null && focused && ctx.gmDocDraft.license_not_required === false, f + ": unticking with nothing to restore does not save a refusal and unlocks the boxes");
  ok(src.includes("payload.license_numbers = gmDocLicHeld.slice();"), f + ": the untick save sends the held numbers");
  ok(/gmDocLastSavedScalar = \{\};\n\s*gmDocLicHeld = null;/.test(src), f + ": numbers held by a tick are dropped when the settings draft is rebuilt");
  // Presets
  ok((src.match(/onblur="gmDocPresetInputBlur\(event\)"/g) || []).length === 3, f + ": the three preset boxes save on leaving");
  // link in bio
  ok((src.match(/\["has_logo", "has_hero", "prefill", "link_slug"\]/g) || []).length === 2 && src.includes("link_slug: keep.link_slug"), f + ": the link-in-bio slug survives every save answer");
  // change request sentence
  const ask = new Function("gmT", fnSrc(src, "gmChangeAsk") + "; return gmChangeAsk;")((pt, en) => "PT");
  ok(ask("Customer requested an updated estimate after expiry") === "PT" && ask("Please change the date") === "Please change the date", f + ": only the Worker's own sentence is translated");
}
const w = read("worker/index.js");
ok(w.includes('"Received through a customer\'s referral link."') && w.includes('client.language === "en") ? "Received through the public page') && w.includes('"Received through the website form."') && w.includes('leadEn ? (angi ? "Received from Angi."'), "worker: automatic lead notes have an English version by business language");
ok(w.includes('(leadEn ? "Roofle data: " : "Dados do Roofle: ")') && w.includes('leadEn ? (angi ? "Angi lead" : "Roofle lead")'), "worker: the Roofle data line and the nameless lead name follow the business language");
ok(w.includes('var notePt = partner.language !== "en";') , "worker: the referral note reads the language gmPartnerBySlug already carries");
ok(read("partner.html").includes("--tint:#1c1c1e") && !read("partner.html").includes("#80600B"), "partner.html: no brown text colour");
ok(read("portal.html").includes("the Finances monthly") , "portal.html: English help names Finances");
ok(read("gm.css").includes("#gmEstFlowBar") && read("portal-ui.css").includes("#gmEstFlowBar"), "send bar reaches into the sheet padding");
process.exit(fail ? 1 : 0);
