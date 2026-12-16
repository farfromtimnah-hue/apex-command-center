// T1: a deleted lead's sheet must not come back after its "what happened?" prompt.
// Runs the shipped functions from gm.js with fakes.
//   node scripts/test-pending-contact.mjs
import vm from "node:vm";
import { gmFn } from "./fixtures/gm-extract.mjs";

let failed = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) { failed++; } };

function world() {
  const seen = [];
  const store = {};
  const c = {
    seen, console,
    Date, JSON,
    window: { localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; } } },
    gmDetailLead: null, gmOutcomeDraft: null,
    gmApi: () => Promise.resolve({}),
    gmLoadCrmSilent: () => {}, gmToast: () => {},
    gmSheetClose: () => seen.push("close"),
    // Like the real one, this cannot draw without a lead.
    gmRenderLeadSheet: () => { seen.push("sheet:" + c.gmDetailLead.id); },
    gmOpenOutcomeModal: (method, p) => { c.gmOutcomeDraft = { method, lead_id: p.lead_id, isPending: true }; seen.push("prompt:" + p.lead_id); },
  };
  vm.createContext(c);
  vm.runInContext('var GM_PENDING_KEY = "apex_gm_pending_contact"; var GM_PENDING_MAX_AGE_MS = 21600000;', c);
  for (const n of ["gmPendingRead", "gmPendingWrite", "gmPendingClear", "gmCheckPendingContact", "gmCancelOutcome", "gmDeleteLeadDo"]) { vm.runInContext(gmFn(n), c); }
  c.text = (id) => c.gmPendingWrite({ lead_id: id, method: "text", at: Date.now(), contact_id: null });
  c.notNow = () => { try { c.gmCancelOutcome(); return true; } catch (e) { seen.push("error:" + e.name); return false; } };
  return c;
}
const tick = () => new Promise((r) => setTimeout(r, 0));

// Lead A texted, then deleted.
let w = world();
w.gmDetailLead = { id: "A" }; w.text("A"); w.gmDeleteLeadDo(); await tick();
ok(w.gmPendingRead() === null, "deleting a lead drops its pending contact");
ok(w.gmDetailLead === null, "deleting a lead forgets the open lead");
w.seen.length = 0; w.gmCheckPendingContact();
ok(w.seen.length === 0, "no prompt about the deleted lead");

// A prompt already on screen for the deleted lead: "Not now" draws nothing.
w = world();
w.gmDetailLead = { id: "A" }; w.text("A"); w.gmCheckPendingContact(); w.gmDeleteLeadDo(); await tick();
w.seen.length = 0;
ok(w.notNow() && w.seen.join() === "close", "Not now after the delete closes the sheet: " + w.seen.join());

// Deleting a lead keeps another lead's pending contact.
w = world();
w.gmDetailLead = { id: "B" }; w.text("A"); w.gmDeleteLeadDo(); await tick();
ok(w.gmPendingRead() && w.gmPendingRead().lead_id === "A", "another lead's pending contact stays");

// Prompt for A while B is open.
w = world();
w.gmDetailLead = { id: "B" }; w.text("A"); w.gmCheckPendingContact(); w.seen.length = 0;
ok(w.notNow() && w.seen.join() === "close", "prompt for A, B open: Not now does not draw B: " + w.seen.join());

// Page reloaded: no lead opened yet.
w = world();
w.text("A"); w.gmCheckPendingContact(); w.seen.length = 0;
ok(w.notNow() && w.seen.join() === "close", "after a reload, Not now closes without an error: " + w.seen.join());

// Same lead still open: its sheet is drawn again.
w = world();
w.gmDetailLead = { id: "A" }; w.text("A"); w.gmCheckPendingContact(); w.seen.length = 0;
ok(w.notNow() && w.seen.join() === "sheet:A", "same lead open: Not now redraws it");

// Cancelling an outcome picked from the open sheet (not the pending prompt).
w = world();
w.gmDetailLead = { id: "A" }; w.gmOutcomeDraft = { isPending: false }; w.seen.length = 0;
ok(w.notNow() && w.seen.join() === "sheet:A", "cancel from the lead sheet goes back to the sheet");

process.exit(failed ? 1 : 0);
