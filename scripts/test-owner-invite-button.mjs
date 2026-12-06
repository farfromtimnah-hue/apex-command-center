// The staff "New login (link)" window: Create login link is off for a Brazil
// number while WhatsApp is off (run A fix). The REAL page functions and the
// REAL route. Nothing is sent.
//
//   node scripts/test-owner-invite-button.mjs
import { readFileSync } from "node:fs";
import { newWorld } from "./fixtures/flow-world.mjs";
import { fakeGoogle } from "./fixtures/fake-google.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
const root = new URL("../", import.meta.url);
const google = await fakeGoogle("test");

console.log("--- the route");
for (const off of [true, false]) {
  const w = newWorld({ env: { PASSKEY_LOGIN_ENABLED: "1", PASSKEY_WHATSAPP_ENABLED: off ? "" : "1" } });
  w.d.x("INSERT INTO users (email, role) VALUES ('dev@apex.test', 'developer')"); w.tokens.dev = await google.token("dev@apex.test");
  const r = await w.call("GET", "/api/gm/clients/" + w.CID + "/owner-invite", undefined, "dev");
  ok(r.status === 200 && r.json.channel === "sms" && !r.json.whatsapp_soon, "a United States number is stored (" + r.status + ")");
  ok(off ? (r.json.whatsapp_off === true && /Brazilian numbers/.test(r.json.soon_en) && /Números do Brasil/.test(r.json.soon_pt)) : (!r.json.whatsapp_off && !r.json.soon_en),
    off ? "WhatsApp off: the page is told, with the sentence" : "WhatsApp on: nothing is added");
}

for (const file of ["client.html", "ios/App/App/public/client.html"]) {
  console.log("--- " + file);
  const src = readFileSync(new URL(file, root), "utf8");
  const cut = (n) => { const i = src.indexOf("    function " + n + "("); return src.slice(i, src.indexOf("\n    }", i) + 6); };
  const code = ["renderOwnerInvite", "ownerInvitePhoneFormat", "ownerInviteCountryChanged"].map(cut).join("\n");
  const run = (state) => {
    const box = { innerHTML: "" };
    const select = { value: state.cc || "1" }, input = { value: "", placeholder: "" };
    const doc = { getElementById: (id) => id === "ownerInviteBody" ? box : (id === "ownerInviteCountry" ? select : (id === "ownerInvitePhone" ? input : null)) };
    const F = new Function("document", "ownerInvite", "escHtml", "t", "window", code + "\nreturn { render: renderOwnerInvite, changed: ownerInviteCountryChanged };")(doc, state, (s) => String(s), (pt, en) => en, { apexFormatPhoneByCountry: () => "" });
    F.render();
    const button = () => (/<button class="btn-primary" style="width:100%;"[^>]*onclick="ownerInviteCreate\(\)"/.exec(box.innerHTML) || [""])[0];
    return { box, select, F, disabled: () => / disabled/.test(button()), present: () => !!button(), soon: () => box.innerHTML.indexOf("Brazilian numbers will be available soon") !== -1 };
  };
  const off = { whatsapp_off: true, soon_pt: "Números do Brasil estarão disponíveis em breve (WhatsApp).", soon_en: "Brazilian numbers will be available soon (WhatsApp)." };
  const stored = run({ preview: Object.assign({ has_phone: true, channel: "whatsapp", masked_phone: "x", whatsapp_soon: true }, off), editing: false, err: "" });
  ok(stored.present() && stored.disabled() && stored.soon(), "stored Brazil number, WhatsApp off: the sentence shows and the button is off");
  const us = run({ preview: Object.assign({ has_phone: true, channel: "whatsapp", masked_phone: "x", whatsapp_soon: true }, off), editing: true, err: "", cc: "1" });
  ok(us.present() && !us.disabled() && !us.soon(), "typing a United States number instead: the button works again");
  const state = { preview: Object.assign({ has_phone: true, channel: "sms", masked_phone: "x" }, off), editing: true, err: "", cc: "1" };
  const pick = run(state);
  pick.select.value = "55"; pick.F.changed();
  ok(pick.disabled() && pick.soon(), "picking Brazil: the button goes off and the sentence shows");
  pick.select.value = "1"; pick.F.changed();
  ok(!pick.disabled() && !pick.soon(), "picking United States again: it comes back");
  const on = run({ preview: { has_phone: true, channel: "whatsapp", masked_phone: "x" }, editing: false, err: "" });
  ok(on.present() && !on.disabled(), "WhatsApp on: a Brazil number can be sent to");
  const onTyped = run({ preview: { has_phone: false }, editing: false, err: "", cc: "55" });
  ok(onTyped.present() && !onTyped.disabled(), "WhatsApp on, typing a Brazil number: the button works");
}
console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
