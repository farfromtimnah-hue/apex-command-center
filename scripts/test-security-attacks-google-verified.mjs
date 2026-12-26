// Security bug S4 (2026-12-16): a Google sign in counts only when Firebase says
// the provider is google.com AND the email is verified. Before the fix any
// correctly signed token of the project was trusted, so turning on another
// sign in method in Firebase would have let anyone claim a staff email.
// The real Worker on the in-memory world; a second signing key stands in for
// Firebase. No network, no live database.
//   node scripts/test-security-attacks-google-verified.mjs
import { newAttackWorld, attack, check } from "./fixtures/attack-world.mjs";
const log = console.log; const logged = [];
console.log = function (...a) { const s = a.join(" "); logged.push(s); if (/^(PASS|FAIL|TRACE)/.test(s)) { log(s); } };
console.error = function () {};
const w = await newAttackWorld();
const d = w.d, A = w.A;
const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey); jwk.kid = "s4-kid";
const inner = globalThis.fetch;
globalThis.fetch = async function (url, init) {
  const u = String(url && url.url ? url.url : url);
  if (u.indexOf("googleapis.com/") !== -1 && u.indexOf("securetoken") !== -1) {
    const j = await (await inner(url, init)).json(); j.keys.push(jwk);
    return new Response(JSON.stringify(j), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  return inner(url, init);
};
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
async function tok(claims) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "RS256", kid: "s4-kid", typ: "JWT" });
  const body = b64(Object.assign({ iss: "https://securetoken.google.com/test", aud: "test", sub: "attacker-uid", exp: now + 3600, iat: now, auth_time: now }, claims));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(head + "." + body));
  return head + "." + body + "." + Buffer.from(sig).toString("base64url");
}
const get = async (claims, path) => w.req("GET", path, undefined, { headers: { Authorization: "Bearer " + await tok(claims) } });
const out = (r) => r.status === 401 || r.status === 403;
const PW = { identities: { email: ["x"] }, sign_in_provider: "password" };
const GOOGLE = { identities: { "google.com": ["1"] }, sign_in_provider: "google.com" };
const leads = "/api/clients/" + A + "/gm/leads";
d.x("INSERT INTO users (email, role, client_id) VALUES ('owner.linked@gmail.test', 'client', ?)", A);

// ---- must be refused ----
attack("developer email, password provider, email not verified", await get({ email: "dev@apex.test", email_verified: false, firebase: PW }, "/api/clients"), out);
attack("alice email, password provider, email not verified", await get({ email: "alice@apex.test", email_verified: false, firebase: PW }, "/api/clients"), out);
attack("developer email, password provider, email VERIFIED (still not Google)", await get({ email: "dev@apex.test", email_verified: true, firebase: PW }, "/api/clients"), out);
attack("developer email, Google provider, email not verified", await get({ email: "dev@apex.test", email_verified: false, firebase: GOOGLE }, "/api/clients"), out);
attack("developer email, Google provider, email_verified the text \"true\"", await get({ email: "dev@apex.test", email_verified: "true", firebase: GOOGLE }, "/api/clients"), out);
attack("developer email, no verified claim and no provider at all", await get({ email: "dev@apex.test" }, "/api/clients"), out);
attack("an owner's linked email, password provider, email not verified", await get({ email: "owner.linked@gmail.test", email_verified: false, firebase: PW }, leads), out);
const noEmail = await get({ firebase: { sign_in_provider: "anonymous" } }, "/api/clients");
attack("a token with no email (was a 500)", noEmail, (r) => r.status === 401);
const link = await w.req("POST", "/api/auth/client-link-google", { google_id_token: await tok({ email: "someone.else@gmail.test", email_verified: false, firebase: PW }) }, { who: "owner1" });
attack("an owner links an unverified email that is not theirs", link, out);
check("the refused link wrote no row", d.q("SELECT 1 FROM users WHERE email = 'someone.else@gmail.test'").length === 0);

// ---- must keep working ----
check("a real Google sign in (google.com, verified) still works for staff", (await get({ email: "dev@apex.test", email_verified: true, firebase: GOOGLE }, "/api/clients")).status === 200);
check("a real Google sign in still works for a linked owner", (await get({ email: "owner.linked@gmail.test", email_verified: true, firebase: GOOGLE }, leads)).status === 200);
check("the suite's own staff token still works", (await w.as("GET", "/api/clients", undefined, "dev")).status === 200);
const okLink = await w.req("POST", "/api/auth/client-link-google", { google_id_token: await tok({ email: "mine@gmail.test", email_verified: true, firebase: GOOGLE }) }, { who: "owner1" });
check("an owner still links their own verified Google account", okLink.status === 200 && d.q("SELECT 1 FROM users WHERE email = 'mine@gmail.test'").length === 1, okLink.text);

// ---- a refusal is visible in the log, without the address ----
const lines = logged.filter((s) => /Google sign in refused/.test(s));
check("a refused Google sign in is written to the log", lines.length >= 8, String(lines.length));
check("the log line names the provider and the verified answer", lines.some((s) => /provider=password/.test(s) && /verified=false/.test(s)), lines[0]);
check("no log line carries an email address", !lines.some((s) => /@|apex\.test|gmail/.test(s)), lines.join(" | ").slice(0, 200));
process.exit(process.exitCode || 0);
