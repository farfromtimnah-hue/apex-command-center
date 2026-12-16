// Guards for the move of inline styles into shared classes.
import fs from "fs";
import vm from "vm";

const read = (f) => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");
let passed = 0, failed = 0;
const ok = (cond, name) => { if (cond) { passed++; console.log("PASS  " + name); } else { failed++; console.log("FAIL  " + name); } };
const gmCss = read("gm.css"), wizCss = read("setup-wizard.css"), av = read("analytics-view.js");
const gmJs = read("gm.js"), portal = read("portal.html"), wizJs = read("setup-wizard.js");

// 1. A colour class must outrank bs.css's button rules (specificity 0,3,1), as the inline style did.
const rules = [...gmCss.matchAll(/^((?:\.u-[\w-]+)+) \{([^}]*)\}/gm)];
ok(rules.length > 50 && rules.every((m) => m[1].split(".").length - 1 >= 4), "every shared class in gm.css beats the button colour rules");
ok([...av.matchAll(/((?:\.av-[\w-]+)+)\{/g)].every((m) => m[1].split(".").length - 1 >= 4), "the analytics classes too");

// 2. No minus sign lost: a negative value has its own name, and every negative margin from before is still used.
const named = [...gmCss.matchAll(/^\.(u-[\w-]+?)\.[^{]*\{([^}]*)\}/gm)].concat([...wizCss.matchAll(/#swRoot \.(u-[\w-]+?)\.[^{]*\{([^}]*)\}/g)]);
const negName = (n) => /^u-[a-z-]*?-n\d/.test(n);
ok(named.every((m) => /:\s*-\d/.test(m[2]) === negName(m[1])), "a class is negative in its name exactly when its value is negative");
const uses = (src, cls) => (src.match(new RegExp("(?<![\\w.-])" + cls + "(?![\\w-])", "g")) || []).length;
ok(uses(gmJs, "u-m-n4px-0-10px") >= 8 && uses(gmJs, "u-m-n4px-0-6px") >= 1 && uses(gmJs, "u-mt-n4px") >= 2, "gm.js keeps its 11 negative margins");
ok(uses(wizJs, "u-mt-n6px") >= 1 && uses(wizJs, "u-m-n4px-0-10px") >= 2, "the wizard keeps its 3 negative margins");
ok(!/^\.u-/m.test(wizCss) && !/, \.u-/.test(wizCss), "the wizard's classes never apply outside the wizard");
const defined = new Set(named.map((m) => m[1]));
const used = [...new Set((gmJs + portal + wizJs).match(/(?<![\w.-])u-[a-z0-9-]+/g))].filter((n) => /^u-(m|mt|mb|ml|mr|p|fs|c|bc|w)-/.test(n));
ok(used.filter((n) => !defined.has(n)).length === 0, "every shared class in the markup has a rule");

// 3. The confirm box's button is marked for red when it removes something, including "Yes, ..." and "Sim, ...".
const fn = (n) => gmJs.match(new RegExp("^function " + n + "\\([\\s\\S]*?^}", "m"))[0];
function ask(label) {
  let html = "";
  const el = () => ({ style: {}, setAttribute() {}, addEventListener() {}, set innerHTML(v) { html = v; }, get innerHTML() { return html; } });
  const c = { document: { createElement: el, activeElement: null, getElementById: () => ({ addEventListener() {}, focus() {}, select() {} }),
    body: { appendChild() {} }, addEventListener() {}, removeEventListener() {} }, setTimeout: () => 0 };
  vm.createContext(c);
  vm.runInContext("var gmAskEl=null,gmAskPrevFocus=null,escHtml=(s)=>String(s);function gmAskClose(){}\n" + fn("gmAsk"), c);
  c.o = { message: "m", yes: label, keep: "k" };
  vm.runInContext("gmAsk(o)", c);
  return html.indexOf("gm-ask-danger") !== -1;
}
for (const l of ["Delete", "Yes, delete", "Sim, excluir", "Yes, remove it", "Sim, apagar", "Excluir"]) { ok(ask(l), "red: " + l); }
for (const l of ["Yes, send", "Sim, enviar", "Save"]) { ok(!ask(l), "not red: " + l); }

console.log("\n" + passed + " passed, " + failed + " failed");
process.exit(failed ? 1 : 0);
