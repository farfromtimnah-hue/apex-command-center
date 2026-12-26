// Bug 06: the "Why did the rate change?" card must not end the estimate wizard.
// Runs the REAL gmSheetOpen and friends cut from gm.js, with a tiny fake DOM.
import fs from "fs";
import vm from "vm";

const src = fs.readFileSync(new URL("../gm.js", import.meta.url), "utf8");
const fn = (n) => {
  const m = src.match(new RegExp("^function " + n + "\\([\\s\\S]*?^}", "m"));
  if (!m) { throw new Error("missing " + n); }
  return m[0];
};
const code = ["gmSheetOpen", "gmSheetCloseNow", "gmSheetClose", "gmSheetBackSettle", "gmOpenFieldEditor", "gmEditorCommit",
  "gmEstWizEnded", "gmEstWizRender", "gmEstWizRateChange", "gmEstDraftWrite", "gmEstDraftCancelTimer", "gmEstDraftTouch",
  "gmEstDraftFlush"].map(fn).join("\n");

let passed = 0, failed = 0;
const ok = (cond, name) => { if (cond) { passed++; console.log("PASS  " + name); } else { failed++; console.log("FAIL  " + name); } };

function make() {
  const body = [], store = {}, marks = [], toasts = [];
  const input = { value: "", tagName: "INPUT", focus() {} };
  const mk = () => {
    const o = { innerHTML: "", parentNode: null, addEventListener() {}, querySelector(s) {
      if (s === ".gm-sheet") { return { setAttribute() {} }; }
      const m = s.match(/data-tour="([^"]+)"/);
      return m && o.innerHTML.includes('data-tour="' + m[1] + '"') ? {} : null;
    } };
    return o;
  };
  const c = { console, setTimeout: () => 1, clearTimeout() {}, toasts,
    document: { createElement: mk, getElementById: (id) => (id === "gmEditorInput" ? input : null),
      body: { appendChild(e) { body.push(e); e.parentNode = { removeChild(x) { body.splice(body.indexOf(x), 1); x.parentNode = null; } }; } } },
    history: { pushState() {}, back() {} },
    window: { localStorage: { setItem: (k, v) => { store[k] = v; } }, pwaMarkBusy: (f) => marks.push(f) } };
  vm.createContext(c);
  vm.runInContext(`var gmSheetEl=null,gmSheetHistoryArmed=false,gmSheetOnUserClose=null,gmSheetBackPending=0,gmSheetBackTimer=null,
    gmEditorSave=null,gmEditorRequired=null,gmEstDraftTimer=null,gmEstDraftDirty=false,gmEstDraftDone=null,gmEstDraftSeen=null,
    GM_EST_DRAFT_DEBOUNCE_MS=800,clientId="test",GM_TOUR_HELP={},GM_EST_WIZ_TITLES=[0,1,2,3,4,5,6,7].map(()=>["a","b"]);
    var gmT=(p,e)=>e, escHtml=(s)=>String(s), gmToast=(m)=>toasts.push(m), gmMoney=(v)=>"$"+v, gmParseMoney=(v)=>Number(v),
    gmSheetHelpFor=()=>"", gmEstDraftKey=()=>"k", gmEstWizStepPick=()=>"<p>step</p>";
    var gmEstWiz=null;\n` + code, c);
  const run = (s) => vm.runInContext(s, c);
  const open = () => body.map((e) => (e.innerHTML.match(/data-tour="([^"]+)"/) || [])[1]).join(",");
  return { run, open, input, marks, toasts, store };
}
function withCard() {
  const g = make();
  g.run(`gmEstWiz={step:3,options:[{items:[{rate_cents:0,preset_rate_cents:0,rate_override_reason:""}]}],activeOpt:0}; gmEstWizRender(); gmEstDraftTouch(); gmEstWizRateChange(0,"125")`);
  return g;
}
const rate = (g) => g.run("gmEstWiz && gmEstWiz.options[0].items[0].rate_cents");
const wizardBack = (g) => g.run("!!gmEstWiz && gmEstWiz.step === 3") && g.open() === "gm-estimate-wizard";

let g = withCard();
ok(g.run("!!gmEstWiz"), "the wizard is still there while the reason card is open");
g.input.value = "supplier went up"; g.run(`gmEditorCommit("text")`);
ok(wizardBack(g) && rate(g) > 0 && g.run("gmEstWiz.options[0].items[0].rate_override_reason") === "supplier went up", "Save: same step, new rate and reason kept");
g.run("gmEstDraftDirty=true; gmEstDraftFlush()");
ok(g.store.k && JSON.parse(g.store.k).state.options[0].items[0].rate_cents > 0, "Save: the draft holds the new rate");

g = withCard(); g.run("gmSheetClose()");
ok(wizardBack(g) && rate(g) === 0, "Cancel or X: the wizard returns with the price list rate");

g = withCard(); g.input.value = ""; g.run(`gmEditorCommit("text")`);
ok(wizardBack(g) && rate(g) === 0 && g.toasts.length === 1, "Save with no reason: wizard returns, list rate, message shown");

g = make(); g.run(`gmEstWiz={step:3,options:[{items:[]}],activeOpt:0}; gmEstWizRender(); gmSheetClose()`);
ok(g.run("gmEstWiz===null") && g.marks[g.marks.length - 1] === false, "X on the wizard still ends it and frees the app");
g = make(); g.run(`gmEstWiz={step:3,options:[{items:[]}],activeOpt:0}; gmEstWizRender(); gmSheetOpen("Other","x","other")`);
ok(g.run("gmEstWiz===null"), "another sheet replacing the wizard still ends it");
g = make(); g.run(`gmOpenFieldEditor("Name","text","a",null,function(){}); gmSheetClose()`);
ok(g.run("gmEstWiz===null") && g.open() === "", "a field editor with no wizard behaves as before");

console.log("\n" + passed + " passed, " + failed + " failed");
process.exit(failed ? 1 : 0);
