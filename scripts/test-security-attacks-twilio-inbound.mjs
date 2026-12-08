// Security pass 2026-12-07, battle test: forged text replies to the inbound Twilio address.
// The address token alone used to be the only lock. With TWILIO_AUTH_TOKEN set as a Worker
// secret, Twilio's own signature (X-Twilio-Signature) is required as well.
//   node scripts/test-security-attacks-twilio-inbound.mjs
import { createHmac } from "node:crypto";
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const URLP = "/api/twilio/inbound?token=url-token-1";
const full = "https://apex-api.test" + URLP;
function sign(params, key, url) {
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url || full);
  return createHmac("sha1", key).update(data).digest("base64");
}
const body = (p) => new URLSearchParams(p).toString();
const post = (w, p, sig, path) => w.req("POST", path || URLP, body(p), { headers: Object.assign({ "Content-Type": "application/x-www-form-urlencoded" }, sig ? { "X-Twilio-Signature": sig } : {}) });
const STOP = { From: "+18135550111", Body: "STOP", MessageSid: "SM1", OptOutType: "STOP" };

const w = await newAttackWorld({ env: { TWILIO_INBOUND_TOKEN: "url-token-1", TWILIO_AUTH_TOKEN: "auth-token-test" } });
attack("no address token", await post(w, STOP, sign(STOP, "auth-token-test"), "/api/twilio/inbound"), (r) => r.status === 403);
attack("the address token is known, no Twilio signature (a forged STOP for a customer's phone)", await post(w, STOP, null), (r) => r.status === 403);
attack("the address token is known, signature made with a guessed key", await post(w, STOP, sign(STOP, "guess")), (r) => r.status === 403);
const START = { From: "+18135550111", Body: "START", MessageSid: "SM2", OptOutType: "START" };
attack("a real signature of one message reused on a different message (opt a phone back in)", await post(w, START, sign(STOP, "auth-token-test")), (r) => r.status === 403);
const good = await post(w, STOP, sign(STOP, "auth-token-test"));
check("a message really signed by Twilio is accepted", good.status === 200, good.status + " " + good.text.slice(0, 100));
// Without the new secret nothing changes (the texts keep working until it is added).
const w2 = await newAttackWorld({ env: { TWILIO_INBOUND_TOKEN: "url-token-1" } });
const old = await post(w2, STOP, null);
check("without TWILIO_AUTH_TOKEN set, the address token alone still works (as today)", old.status === 200, old.status + "");
process.exit(process.exitCode || 0);
