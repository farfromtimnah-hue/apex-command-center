// The developer's preview of the TEST CLIENT saves; every other preview stays read only. The REAL gate and
// the REAL owner allowlist are cut out of the Worker, on an in-memory SQLite. No network.
//
//   node scripts/test-preview-test-client-write.mjs
import { readFileSync } from "node:fs";
import { makeDb, build, baseStubs, workerSrc } from "./fixtures/d1-shim.mjs";

let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (!c) { fail++; } };

const TC = "test-client-temp-001", OTHER = "c-real";
const d = makeDb([]);
d.raw.exec(readFileSync(new URL("../migrations/2026-10-07_clients_staff_manage.sql", import.meta.url), "utf8"));
d.raw.exec("CREATE TABLE IF NOT EXISTS message_templates (template_key TEXT PRIMARY KEY, template_text TEXT)");
const ins = d.raw.prepare("INSERT INTO clients (id, name, status, archived, staff_manage) VALUES (?,?,?,0,0)");
ins.run(TC, "TESTING CLIENT PORTAL - DO NOT CLOSE", "active");
// The same name on another business must not matter.
ins.run(OTHER, "TESTING CLIENT PORTAL - DO NOT CLOSE", "active");
d.raw.exec("CREATE TABLE IF NOT EXISTS gm_events (id TEXT PRIMARY KEY, client_id TEXT, lead_id TEXT)");
d.raw.exec("INSERT INTO gm_events (id, client_id, lead_id) VALUES ('ev-lead', '" + TC + "', 'l-1'), ('ev-plain', '" + TC + "', NULL)");

const logged = [];
const F = build(["previewTestClientWriter", "previewTestClientGate", "previewTestClientBodyBlocked", "previewWriteGate", "staffManageBlockedRest", "clientRequestAllowed",
  "stripeEnvFor", "loginActivityPathGroup", "previewClientId", "isAdminRole", "handleGetPortalMe", "sellerCostsSetting"],
  ["PREVIEW_READONLY_MSG", "STAFF_MANAGE_BLOCKED_MSG", "PREVIEW_TEST_BLOCKED_MSG", "DELETION_TEST_CLIENT", "STRIPE_SANDBOX_CLIENT_ID", "PREVIEW_TEST_BLOCKED_REST"],
  Object.assign({}, baseStubs, {
    URL: globalThis.URL,
    DEFAULT_WHATSAPP_TEMPLATES: { portal_help_request: "x" },
    authenticate: async (r) => r.user,
    loginActivityRecord: async (env, r, f) => { logged.push(f); }
  }));

const env = { DB: d.DB, STRIPE_SECRET_KEY: "sk_live_x", STRIPE_SANDBOX_SECRET_KEY: "sk_test_x" };
const dev = { role: "developer", email: "dev@x" };
// The same choice fetch() makes for a write with ?previewAs= from a staff role.
const call = (user, method, path, q, e, body) => {
  const r = { url: "https://x.test" + path + "?" + q, method, user, clone: () => ({ json: async () => { if (body === undefined) { throw new Error("no body"); } return body; } }) };
  return F.previewTestClientWriter(user, new URL(r.url).searchParams.get("previewAs"))
    ? F.previewTestClientGate(r, e || env, path) : F.previewWriteGate(r, e || env, path);
};
const refused = (r) => !!r && r.status === 403;
const P = (cid, rest) => "/api/clients/" + cid + "/" + rest;

async function main() {
  // Developer plus the test client writes, and it is recorded.
  for (const [m, rest] of [["POST", "gm/leads"], ["PUT", "gm/leads/l-1"], ["DELETE", "gm/jobs/j-1"], ["PUT", "work-settings"], ["PUT", "goals"], ["POST", "gm/estimates"], ["POST", "gm/events"]]) {
    ok(await call(dev, m, P(TC, rest), "previewAs=" + TC) === null, "developer, test client: " + m + " " + rest);
  }
  const l = logged[0];
  ok(logged.length === 7 && l.client_id === TC && l.role === "developer" && l.username === "developer-preview" && l.detail.via === "developer_preview", "each write is recorded as the developer in preview");

  // Developer plus any other client: read only, even one with the same name.
  ok(refused(await call(dev, "POST", P(OTHER, "gm/leads"), "previewAs=" + OTHER)), "developer, other client (same name): refused");

  // Everyone else on the test client: read only.
  for (const role of ["rafa", "alice", "affiliate", "client", "vault-service", ""]) {
    ok(refused(await call({ role }, "POST", P(TC, "gm/leads"), "previewAs=" + TC)), (role || "no role") + ", test client: refused");
  }
  ok(refused(await call(null, "POST", P(TC, "gm/leads"), "previewAs=" + TC)), "unknown session: refused");
  ok(refused(await call({ role: "alice", login_role: "developer" }, "POST", P(TC, "gm/leads"), "previewAs=" + TC + "&role=developer")), "a forged role in the query or login_role changes nothing");

  // Forged ids and parameters never reach another client.
  const forged = [
    ["previewAs=test client, path other client", P(OTHER, "gm/leads"), "previewAs=" + TC],
    ["previewAs=other, path test client", P(TC, "gm/leads"), "previewAs=" + OTHER],
    ["two previewAs, test client first", P(OTHER, "gm/leads"), "previewAs=" + TC + "&previewAs=" + OTHER],
    ["two previewAs, test path", P(TC, "gm/leads"), "previewAs=" + TC + "&previewAs=" + OTHER],
    ["previewSeller added", P(TC, "gm/leads"), "previewAs=" + TC + "&previewSeller=Ana"],
    ["id as a prefix of the path id", P(TC + "x", "gm/leads"), "previewAs=" + TC],
    ["encoded other id", P("c%2Dreal", "gm/leads"), "previewAs=" + TC],
    ["the client record itself", "/api/clients/" + TC, "previewAs=" + TC],
    ["not a client route", "/api/tasks", "previewAs=" + TC],
    ["developer's own passkeys", "/api/me/passkeys/start-add", "previewAs=" + TC],
    ["developer's own language", "/api/me/language", "previewAs=" + TC],
    ["push registration", "/api/push/subscribe", "previewAs=" + TC],
    ["account deletion", "/api/me/delete-business", "previewAs=" + TC],
    ["Apex subscription", "/api/billing/cancel", "previewAs=" + TC],
    ["people and access", "/api/gm/people", "previewAs=" + TC],
    ["staff only route under the client", P(TC, "access-switch"), "previewAs=" + TC],
    ["new salesperson login", P(TC, "seller-logins"), "previewAs=" + TC]
  ];
  for (const [what, path, q] of forged) { ok(refused(await call(dev, "POST", path, q)), "refused: " + what); }

  // Messages, suppliers, legal acts and logins stay closed on the test client.
  for (const rest of ["help-request", "gm/wizard/contract-request", "gm/contracts/c-1/custom-clause", "gm/abc/order", "gm/abc/drafts/d-1/send", "gm/contracts/c-1/company-sign", "gm/change-orders/c-1/company-sign", "login"]) {
    ok(refused(await call(dev, "POST", P(TC, rest), "previewAs=" + TC)), "blocked on the test client: " + rest);
  }

  const as = (method, rest, body, e) => call(dev, method, P(TC, rest), "previewAs=" + TC, e, body);
  // Signing for the company, by any door.
  ok(refused(await as("POST", "gm/estimates/e-1/sign-approve", { consent: true })), "blocked: sign for the company (sign-approve)");
  ok(refused(await as("POST", "gm/estimates/e-1/send", { full_flow: true, consent: true })), "blocked: one-link send that signs");
  ok(refused(await as("POST", "gm/estimates/e-1/send", { full_flow: true, check_only: "true" })), "blocked: check_only that is not the boolean true");
  ok(await as("POST", "gm/estimates/e-1/send", { full_flow: true, check_only: true }) === null, "allowed: one-link check only");
  ok(await as("POST", "gm/estimates/e-1/send", {}) === null && await as("POST", "gm/estimates/e-1/send") === null, "allowed: plain estimate send (a link, nothing is sent)");
  for (const rest of ["gm/estimates/e-1/sign-request", "gm/contracts/c-1/route", "gm/contract-own-templates/t-1/reviewed"]) {
    ok(refused(await as("POST", rest, {})), "blocked: " + rest);
  }
  ok(refused(await as("PUT", "gm/custom-clauses/c-1/attorney-review", {})), "blocked: attorney review");
  for (const rest of ["gm/stripe/connect", "gm/stripe/reaccept", "gm/stripe/disconnect"]) {
    ok(refused(await as("POST", rest, {})), "blocked even with a sandbox key: " + rest);
  }
  for (const rest of ["gm/meta/connect", "gm/meta/pages", "gm/meta/disconnect", "gm/thumbtack/connect", "gm/thumbtack/disconnect", "gm/thumbtack/phones", "gm/thumbtack/test-lead"]) {
    ok(refused(await as("POST", rest, {})), "blocked: " + rest);
  }
  // Meetings that could text someone.
  ok(refused(await as("POST", "gm/events", { lead_id: "l-1" })), "blocked: new meeting with a lead");
  ok(await as("POST", "gm/events", { title: "x" }) === null, "allowed: new meeting without a lead");
  ok(refused(await as("PUT", "gm/events/ev-lead", { start_time: "10:00" })), "blocked: change a lead's meeting");
  ok(refused(await as("DELETE", "gm/events/ev-lead")), "blocked: delete a lead's meeting");
  ok(refused(await as("PUT", "gm/events/ev-plain", { lead_id: "l-1" })), "blocked: attach a lead to a meeting");
  ok(await as("PUT", "gm/events/ev-plain", { title: "y" }) === null && await as("DELETE", "gm/events/ev-plain") === null, "allowed: change or delete a meeting with no lead");
  ok(refused(await as("DELETE", "gm/events/ev-plain", undefined, { DB: { prepare: () => { throw new Error("down"); } } })), "meeting lookup fails: refused");
  // Deleting the test client's own rows stays.
  ok(await as("DELETE", "gm/leads/l-1") === null && await as("DELETE", "gm/jobs/j-1") === null, "allowed: delete the test client's own lead and job");

  // Card payments only on a proven Stripe test key.
  const stripe = P(TC, "gm/stripe/tap/payment-intent");
  ok(await call(dev, "POST", stripe, "previewAs=" + TC) === null, "stripe with a sandbox key: allowed");
  ok(refused(await call(dev, "POST", stripe, "previewAs=" + TC, { DB: d.DB, STRIPE_SECRET_KEY: "sk_live_x" })), "stripe with only a live key: refused");
  ok(refused(await call(dev, "POST", stripe, "previewAs=" + TC, { DB: d.DB })), "stripe with no key: refused");

  // The page is told only for the developer on the test client.
  const me = async (user, id) => (await F.handleGetPortalMe({ url: "https://x.test/api/portal/me?previewAs=" + id, user }, env)).data.preview_write;
  ok(await me(dev, TC) === true, "portal/me preview_write: developer, test client");
  ok(await me(dev, OTHER) === false && await me({ role: "alice" }, TC) === false && await me({ role: "rafa" }, TC) === false, "portal/me preview_write false for everyone else");

  ok(/previewTestClientWriter\(previewUser, url\.searchParams\.get\("previewAs"\)\)\s*\? await previewTestClientGate\(request, env, path\)\s*: await previewWriteGate\(request, env, path\);/.test(workerSrc), "fetch() picks the gate from the signed in user");
  const page = readFileSync(new URL("../portal.html", import.meta.url), "utf8");
  ok(page.includes("as alterações são salvas") && page.includes("changes are saved") && page.includes("me.preview_write === true"), "banner says changes are saved, PT and EN");

  console.log(fail ? "\n" + fail + " FAILED" : "\nALL PASSED");
  process.exit(fail ? 1 : 0);
}
main();
