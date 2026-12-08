// The staff client screen: a Business System business shows no username and password items; consulting keeps them all.
// Runs the page's own render functions on a tiny fake page.
//   node scripts/test-client-bs-no-old-login.mjs
import { readFileSync } from "node:fs";
import { check } from "./fixtures/billing-world.mjs";

const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const html = read("client.html");
const fn = (name) => { const a = html.indexOf("    function " + name + "("); const b = html.indexOf("\n    }\n", a); return html.slice(a, b + 7); };
function run(plan, source) {
  const body = { innerHTML: "" }, val = { textContent: "", classList: { add() {}, remove() {} } };
  const doc = { getElementById: (id) => id === "loginSecurityBody" ? body : null, body: { classList: { contains: () => true } } };
  const f = new Function("document", "clientData", "loginSecurity", "t", "escHtml", "parseOwnersJson", "ClientPlaces", "val",
    fn("renderLoginSecurity") + fn("fillOwnersValue") + "renderLoginSecurity(); fillOwnersValue(clientData, val);");
  f(doc, { plan: plan, owners: "Ana Souza" }, { reviews: [], seats: null, source: source, logins: { exists: true, username: "ana.souza" }, ownerPersonId: "p1", ownerHasPasskey: true },
    (pt, en) => en, (s) => String(s), () => null, {}, val);
  return { page: body.innerHTML, owners: val.textContent };
}
const bs = run("business_system", "apex_direct");
const gone = ["Old login (username and password)", "Turn off the old login", "Resend access", "Apex direct (consulting)", "ana.souza"];
check("business system: none of the old username and password items, and no Apex direct choice", gone.every((s) => bs.page.indexOf(s) === -1), gone.filter((s) => bs.page.indexOf(s) !== -1).join());
check("business system: an unset source says Not set, never a wrong choice; the owner device button stays", bs.page.indexOf("Not set") !== -1 && bs.page.indexOf("Owner's device") !== -1);
check("business system: no (old) owner line", bs.owners.indexOf("(old)") === -1, bs.owners);
const cons = run("consulting", "apex_direct");
check("consulting keeps all of it", gone.every((s) => cons.page.indexOf(s) !== -1) && cons.owners === "(old) Ana Souza", gone.filter((s) => cons.page.indexOf(s) === -1).join() + " " + cons.owners);
check("the Business System access card no longer mentions the old login", html.indexOf("The old login still works until") === -1);
check("the iPhone copies are the same file", html === read("www/client.html") && html === read("ios/App/App/public/client.html"));
