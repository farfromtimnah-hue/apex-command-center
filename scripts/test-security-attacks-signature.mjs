// Security pass 2026-12-07, battle test: someone holding a customer link tries to
// replace the stored signature of a document that is already signed.
//   node scripts/test-security-attacks-signature.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};

const PNG1 = "data:image/png;base64," + Buffer.from("first-signature").toString("base64");
const PNG2 = "data:image/png;base64," + Buffer.from("FORGED-signature").toString("base64");
const w = await newAttackWorld();
const e = w.estimate(w.leadA);
w.d.x("UPDATE gm_estimates SET status = 'sent' WHERE id = ?", e.id);
const first = await w.req("POST", "/api/public/estimates/" + e.token + "/accept", { consent: true, signer_name: "Jordan Rivers", signature_kind: "drawn", signature_png: PNG1 });
check("set up: the customer signs the estimate with a drawn signature", first.status === 200, first.status + " " + first.text.slice(0, 200));
const key = w.d.one("SELECT accepted_signature_r2_key AS k FROM gm_estimates WHERE id = ?", e.id).k;
const before = Buffer.from(w.env.ASSETS.m.get(key)).toString();
const again = await w.req("POST", "/api/public/estimates/" + e.token + "/accept", { consent: true, signer_name: "Mallory", signature_kind: "drawn", signature_png: PNG2 });
const after = Buffer.from(w.env.ASSETS.m.get(key)).toString();
attack("a second accept with a forged drawing on a signed estimate", again, again.status === 409 && after === before, "stored signature is now: " + after);
check("the signer on file is unchanged", w.d.one("SELECT accepted_signer_name AS n FROM gm_estimates WHERE id = ?", e.id).n === "Jordan Rivers");
// A draft (never sent) estimate takes no signature file at all.
const dr = w.estimate(w.leadA2);
const n0 = w.env.ASSETS.m.size;
const draftTry = await w.req("POST", "/api/public/estimates/" + dr.token + "/accept", { consent: true, signer_name: "Mallory", signature_kind: "drawn", signature_png: PNG2 });
attack("a drawn signature posted to an estimate that was never sent", draftTry, draftTry.status >= 400 && w.env.ASSETS.m.size === n0, "files stored: " + (w.env.ASSETS.m.size - n0));
