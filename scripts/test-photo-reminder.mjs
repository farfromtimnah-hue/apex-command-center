// A salesperson's card with no photo asks for one and says why, in Portuguese
// and English, and never blocks the send (Nicole 2026-12-26). Also: who may
// upload. Real functions from gm.js and worker/index.js, sample names only.
//
//   node scripts/test-photo-reminder.mjs
import { readFileSync } from "node:fs";
import { build, fnSrc, varSrc, workerSrc } from "./fixtures/d1-shim.mjs";

let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) fail++; };
const gm = readFileSync(new URL("../gm.js", import.meta.url), "utf8");

function sheet({ lang, seller, d }) {
  let html = "", sent = 0;
  const body = { appendChild: (el) => { html = el.innerHTML; } };
  const input = {};
  const uploads = [];
  const src = [fnSrc("gmPhotoReminderHtml", gm), fnSrc("gmCardSendRender", gm)].join("\n") + "\ngmCardSendRender();";
  const stubs = {
    gmCardSend: { leadId: "l1", d: { message: "m", card_link: "https://x.test/card", ...d } },
    gmT: (pt, en) => (lang === "pt" ? pt : en), escHtml: (s) => String(s),
    gmIsSeller: () => !!seller, gmSellerDisplayName: () => seller || "", gmLeadById: () => null,
    gmDocSendSheetRender: () => { sent++; }, gmSheetClose: () => {}, gmRenderLeadSheet: () => {},
    gmSellerPhotoUpload: (i, name) => uploads.push(name),
    document: { querySelector: () => body, createElement: () => ({}), getElementById: () => input }
  };
  new Function(...Object.keys(stubs), src)(...Object.values(stubs));
  if (input.onchange) { input.onchange(); }
  return { html, sent, uploads };
}

const need = { seller_name: "Lucas", needs_photo: true };
let r = sheet({ lang: "en", seller: "Lucas", d: need });
ok(r.html.includes("Your card has no photo yet. Add one: a face helps the client connect.") && r.html.includes("Add my photo"), "a salesperson is asked for their own photo, with the reason (English)");
ok(r.sent === 1 && r.html.includes("View the card") && !r.html.includes("disabled"), "it is a reminder: the send sheet and the card are still there");
ok(r.uploads[0] === "Lucas", "the salesperson's upload goes to their own name");
r = sheet({ lang: "pt", seller: "Lucas", d: need });
ok(r.html.includes("um rosto ajuda o cliente"), "the reminder is in Portuguese too");
r = sheet({ lang: "en", d: need });
ok(r.html.includes("no photo of Lucas yet") && r.html.includes("Add photo") && r.uploads[0] === "Lucas", "the owner or assistant can add the salesperson's photo from the same sheet");
r = sheet({ lang: "en", seller: "Ana", d: need });
ok(r.html.includes("no photo of Lucas yet") && r.uploads[0] === "Ana" && r.html.includes("Change my photo"), "a salesperson is never offered an upload for someone else");
r = sheet({ lang: "en", d: { seller_name: "Lucas", needs_photo: false } });
ok(!r.html.includes("no photo") && !r.html.includes("Add photo"), "no reminder once there is a photo");

// ── the Worker's check ────────────────────────────────────────────────────
const F = build(["gmSellerNeedsPhoto"], [], {
  gmSellerNameAllowed: async (e, c, n) => n !== "Gone",
  gmSellerProfile: async (e, c, n) => (n === "Ana" ? { photo_r2_key: "k" } : null)
});
ok(await F.gmSellerNeedsPhoto({}, "c", "Lucas") === true, "a listed salesperson with no photo needs one");
ok(await F.gmSellerNeedsPhoto({}, "c", "Ana") === false, "one with a photo does not");
ok(await F.gmSellerNeedsPhoto({}, "c", "Gone") === false && await F.gmSellerNeedsPhoto({}, "c", null) === false, "no reminder for someone who cannot be given a photo");

// ── who may upload today, by login role ───────────────────────────────────
const G = build(["loginRoleDenied", "loginRoleRuleHit"], ["LOGIN_ROLE_DENY_OWNER_ONLY", "LOGIN_ROLE_DENY_SETTINGS", "LOGIN_ROLE_DENY_MONEY"], {});
for (const role of ["partner", "staff_finance", "staff"]) {
  ok(!G.loginRoleDenied(role, "/api/clients/c/gm/seller-profiles/Lucas/photo", "POST", "c"), role + " is not blocked from the photo upload route");
}
ok(/if \(seller && seller !== name\) \{ return jsonErr\("Forbidden", 403\); \}/.test(fnSrc("handlePostGmSellerPhoto", workerSrc)), "a salesperson can upload only their own photo");

console.log(fail ? ("\n" + fail + " FAILED") : "\nALL PASS");
process.exit(fail ? 1 : 0);
