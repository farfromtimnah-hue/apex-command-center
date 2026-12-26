// Lead sources from Angi and Roofle can be saved again, and a choice editor
// never erases a stored value that is not on its list. Real Worker (real
// router) on the copy of the live schema, real gm.js editor in a node vm.
//
//   node scripts/test-lead-sources-angi-roofle.mjs
import vm from "node:vm";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { newWorld } from "./fixtures/flow-world.mjs";
import { gm, gmFn } from "./fixtures/gm-extract.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
console.error = () => {};

// ── intake, then saving the same source ──
const w = newWorld({ migrations: ["migrations/2026-11-13_lead_reason_pause_finance.sql"] });
const slug = "abcdefghij234567";
w.d.x("UPDATE clients SET link_slug = ? WHERE id = ?", slug, w.CID);
const cfg = await w.gm("GET", "config");
const origens = cfg.json.method.origens;
for (const [path, origem] of [["angi", "Angi"], ["roofle", "Roofle"]]) {
  const inn = await w.call("POST", "/api/lead-in/" + path + "/" + slug, { name: "Lead " + origem, phone: "8135550199", leadOid: "L-" + path });
  const row = w.d.one("SELECT id, origem FROM gm_leads WHERE client_id = ? AND origem = ?", w.CID, origem);
  ok(inn.status === 200 && !!row, origem + " intake answers 200 and stores origem " + origem + " (" + inn.status + ")");
  const put = row ? await w.gm("PUT", "leads/" + row.id, { origem: origem }) : { status: 0, json: null };
  ok(put.status === 200 && w.d.one("SELECT origem FROM gm_leads WHERE id = ?", row && row.id).origem === origem, "saving the same source " + origem + " answers 200 and keeps it (" + put.status + " " + ((put.json && put.json.error) || "") + ")");
  ok(origens.indexOf(origem) !== -1 && origens.indexOf(origem) < origens.indexOf("Outro"), origem + " is on the source list, before Outro");
}
// Security pass 2026-12-08: a lead id of "%" matched ANY earlier lead and answered with that lead's id.
{
  const first = w.d.one("SELECT id FROM gm_leads WHERE client_id = ? AND origem = 'Angi'", w.CID);
  const n0 = w.d.q("SELECT 1 FROM gm_leads WHERE client_id = ?", w.CID).length;
  const probe = await w.call("POST", "/api/lead-in/angi/" + slug, { name: "Probe", phone: "8135550198", leadOid: "%" });
  ok(probe.status === 200 && !(probe.text || "").includes(first.id), "ATTACK a lead id of % no longer answers with an earlier lead's id (" + probe.status + ")");
  ok(w.d.q("SELECT 1 FROM gm_leads WHERE client_id = ?", w.CID).length === n0 + 1, "the probe is simply stored as a new lead");
  const again = await w.call("POST", "/api/lead-in/angi/" + slug, { name: "Lead Angi", phone: "8135550199", leadOid: "L-angi" });
  ok(again.status === 200 && (again.text || "").includes(first.id), "a real repeat of the same provider lead id is still recognised");
}
const req = createRequire(import.meta.url);
const labels = {};
new Function("window", "module", readFileSync(new URL("../gm-labels.js", import.meta.url), "utf8"))(labels, undefined);
const L = labels.GmLabels;
const src = readFileSync(new URL("../gm-labels.js", import.meta.url), "utf8");
ok(/"Angi": "Angi"/.test(src) && /"Roofle": "Roofle"/.test(src) && L.statusLabel("Angi", true) === "Angi", "both have a label entry like every other source");

// ── the choice editor ──
function editor() {
  const state = { html: "", saved: "unset" };
  const ctx = vm.createContext({
    escHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"),
    gmT: (pt, en) => en, gmStatusLabel: (v) => v, gmSmsConsentNote: () => "", gmSheetClose: () => {},
    gmSheetOpen: (title, body) => { state.html = body; },
    document: {
      getElementById: (id) => {
        if (id !== "gmEditorInput" || state.html.indexOf('<select id="gmEditorInput">') === -1) { return null; }
        const m = /<option value="([^"]*)" selected>/.exec(state.html);
        return { tagName: "SELECT", value: m ? m[1].replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&amp;/g, "&") : "", focus: () => {} };
      },
      querySelectorAll: () => []
    }
  });
  vm.runInContext("var gmEditorSave, gmEditorRequired, gmEditorChoiceValue, gmEditorChoiceOptions, gmEditorMultiValue, gmSheetOnUserClose;\n" + gmFn("gmOpenFieldEditor") + gmFn("gmEditorCommit"), ctx);
  function openAndSave(value, options) {
    ctx.__v = value; ctx.__o = options; ctx.__save = (v) => { state.saved = v; };
    state.saved = "unset";
    vm.runInContext("gmOpenFieldEditor('Source', 'choice', __v, __o, __save); gmEditorCommit('choice');", ctx);
    return state;
  }
  return { openAndSave };
}
const ed = editor();
const long = ["a", "b", "c", "d", "e", "f", "g"];
let s = ed.openAndSave("Angi", long);
ok(s.saved === "Angi" && /<option value="Angi" selected>Angi<\/option>/.test(s.html), "a select opened on a value outside its list shows it selected and Save keeps it (" + s.saved + ")");
s = ed.openAndSave('Old "x" <y>', long);
ok(s.html.indexOf("<y>") === -1 && s.saved === 'Old "x" <y>', "the outside value is escaped on screen");
s = ed.openAndSave("c", long);
ok(s.saved === "c" && (s.html.match(/<option value="c"/g) || []).length === 1, "a value on the list is listed once and kept");
s = ed.openAndSave(null, long);
ok(s.saved === null && (s.html.match(/<option/g) || []).length === long.length + 1, "an empty field adds no option and stays empty");
s = ed.openAndSave("zzz", ["a", "b"]);
ok(s.saved === "zzz", "the short chip editor keeps an outside value on Save too");

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
