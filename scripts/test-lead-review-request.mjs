// Lead card redesign, phase 1: the review request on a lead, the Thumbtack review link, and its clearing.
//
//   node scripts/test-lead-review-request.mjs
//
// GET/POST leads/:leadId/review-request (owner, or the lead's own seller), and a thumbtack part
// { has_link, link, message } added to the project route too. The button never depends on an objection
// or any sentiment. A press is one gm_send_log row: lead_id on a lead press, project_id on a project press.
// thumbtackProcessEvent stores requestReviewLink (https, host ends with thumbtack.com) on the new lead;
// thumbtackRemoveConnection clears it with the other Thumbtack-only columns. Fake payloads only.
import { makeDb, loadWorker, makeStubs, mkReq, USERS, workerSrc } from "./fixtures/lead-reason-harness.mjs";

let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + " got " + JSON.stringify(actual)));
};
const state = { user: USERS.owner };
const database = makeDb({ live: true });
database.raw.exec("CREATE TABLE gm_thumbtack_businesses (id TEXT, client_id TEXT, business_id TEXT, last_lead_at TEXT); CREATE TABLE gm_thumbtack_connections (client_id TEXT);");
const calls = [];
const stubs = Object.assign(makeStubs(state), {
  gmDocSettingsRow: async (env, cid) => database.q("SELECT legal_name FROM gm_doc_settings WHERE client_id = ?", cid)[0] || {},
  gmInvSellerGuardJob: async () => null,
  gmDocSendEmail: () => null,
  gmClientPushTargets: async () => [],
  pushToUsers: async () => {},
  thumbtackSubscribe: async () => { calls.push("subscribe"); },
  thumbtackAccessToken: async () => "t",
  thumbtackApi: async () => ({}),
  thumbtackAfter: async (req, work) => { await work; }
});
const W = loadWorker(stubs, { fns: ["gmReviewJobFor", "handleGetGmJobReviewRequest", "handlePostGmJobReviewRequest", "thumbtackProcessEvent", "thumbtackLeadFields", "thumbtackFmtPhone", "metaFmtPhone",
  "metaNyStamp", "metaScrub", "contractFmtPhone", "thumbtackRemoveConnection"], vars: ["GM_MONTH_NAMES_PT", "THUMBTACK_ACTOR", "THUMBTACK_LEAD_ORIGEM"] });
const env = { DB: database.DB };
const q = (sql, ...a) => database.q(sql, ...a);
const GOOGLE = "https://g.page/r/abc123/review";
const TT = "https://www.thumbtack.com/review/xyz-789";

// ---- link parser ----
const P = (v) => (typeof W.gmThumbtackReviewLinkParse === "function" ? W.gmThumbtackReviewLinkParse(v) : "no function");
t("thumbtack link: an https thumbtack.com address is kept", P("https://www.thumbtack.com/review/xyz?a=1"), "https://www.thumbtack.com/review/xyz?a=1");
t("thumbtack link: the bare domain is kept", P("https://thumbtack.com/r/1"), "https://thumbtack.com/r/1");
t("thumbtack link: surrounding spaces are trimmed", P("  " + TT + " "), TT);
t("thumbtack link: http is refused", P("http://www.thumbtack.com/r"), null);
t("thumbtack link: another host is refused", [P("https://example.com/thumbtack.com"), P("https://thumbtack.com.evil.example/r"), P("https://evilthumbtack.com/r")], [null, null, null]);
t("thumbtack link: a login in the address is refused", P("https://user:pw@www.thumbtack.com/r"), null);
t("thumbtack link: a port is refused", P("https://www.thumbtack.com:8443/r"), null);
t("thumbtack link: not text, empty, javascript, spaces inside, too long", [P(5), P(""), P(null), P("javascript:alert(1)"), P("https://www.thumbtack.com/a b"), P("https://www.thumbtack.com/" + "a".repeat(600))], [null, null, null, null, null, null]);

// ---- message ----
const M = (...a) => (typeof W.gmThumbtackReviewMessage === "function" ? W.gmThumbtackReviewMessage(...a) : "no function");
t("thumbtack message: English names the business, the link and Thumbtack, and asks for the experience, not a good review",
  [M("en", "Maria", "Casa Azul", TT).includes("Casa Azul"), M("en", "Maria", "Casa Azul", TT).includes(TT), M("en", "Maria", "Casa Azul", TT).includes("Thumbtack"), /good|great|5 star|five star|positive/i.test(M("en", "Maria", "Casa Azul", TT))], [true, true, true, false]);
t("thumbtack message: Portuguese", [M("pt", "Maria", "Casa Azul", TT).startsWith("Olá Maria"), M("pt", "Maria", "Casa Azul", TT).includes("Thumbtack"), M("pt", "Maria", "Casa Azul", TT).includes("avaliação")], [true, true, true]);
t("thumbtack message: no first name drops the name and its space", M("en", "", "Casa Azul", TT).startsWith("Hi, "), true);

// ---- data ----
database.raw.prepare("INSERT INTO clients (id, name, language, industry) VALUES ('c1','Casa Azul Pools','en','Pools'), ('c2','Other','en','Roofing')").run();
database.raw.prepare("INSERT INTO gm_doc_settings (client_id, google_review_link, legal_name) VALUES ('c1', ?, 'Casa Azul LLC')").run(GOOGLE);
const seed = (id, over) => {
  const row = Object.assign({ id, client_id: "c1", cliente: "Maria Silva", estagio: "fechado", vendedor: "Ana Lima", telefone: "(407) 555-0142" }, over || {});
  const k = Object.keys(row);
  database.raw.prepare("INSERT INTO gm_leads (" + k.join(",") + ") VALUES (" + k.map(() => "?").join(",") + ")").run(...k.map((x) => row[x]));
};
seed("L1", { thumbtack_review_link: TT, thumbtack_negotiation_id: "111" });
seed("L2", { vendedor: "Bruno" });
seed("L3");
database.raw.prepare("INSERT INTO gm_jobs (id, client_id, obra, lead_id) VALUES ('J1','c1','Maria Silva','L1'), ('J3','c1','Carla','L3')").run();
const URLB = "https://w.example/api/clients/c1/gm/";
const lget = async (leadId, user, cid) => { state.user = user; const res = await W.handleGetGmLeadReviewRequest(cid || "c1", leadId, mkReq({}, {}, URLB + "leads/" + leadId + "/review-request"), env); return { status: res.status, body: await res.json() }; };
const lpost = async (leadId, body, user, cid) => { state.user = user; const res = await W.handlePostGmLeadReviewRequest(cid || "c1", leadId, mkReq(body, {}, URLB + "leads/" + leadId + "/review-request"), env); return { status: res.status, body: await res.json() }; };
const jget = async (jobId, user) => { state.user = user; const res = await W.handleGetGmJobReviewRequest("c1", jobId, mkReq({}, {}, URLB + "jobs/" + jobId + "/review-request"), env); return { status: res.status, body: await res.json() }; };
const jpost = async (jobId, body, user) => { state.user = user; const res = await W.handlePostGmJobReviewRequest("c1", jobId, mkReq(body, {}, URLB + "jobs/" + jobId + "/review-request"), env); return { status: res.status, body: await res.json() }; };

// ---- lead route: access ----
let r = await lget("L1", null);
t("lead review GET: not signed in is 401", r.status, 401);
r = await lget("L1", USERS.otherOwner);
t("lead review GET: an owner of another business is 403", r.status, 403);
r = await lget("nope", USERS.owner);
t("lead review GET: an unknown lead is 404", r.status, 404);
r = await lget("L2", USERS.seller);
t("lead review GET: a seller on a lead that is not theirs is 403", r.status, 403);
r = await lpost("L2", { channel: "sms" }, USERS.seller);
t("lead review POST: a seller on a lead that is not theirs is 403, nothing logged", [r.status, q("SELECT COUNT(*) AS n FROM gm_send_log")[0].n], [403, 0]);
r = await lpost("L1", { channel: "sms" }, null);
t("lead review POST: not signed in is 401", r.status, 401);
r = await lpost("L1", { channel: "carrier pigeon" }, USERS.owner);
t("lead review POST: a bad channel is 400", r.status, 400);
r = await lpost("L1", { channel: "sms", target: "yelp" }, USERS.owner);
t("lead review POST: a bad target is 400", r.status, 400);

// ---- lead route: payload ----
r = await lget("L1", USERS.owner);
t("lead review GET: 200 with the Google part as the project route gives it", [r.status, r.body.has_link, r.body.link, r.body.message.includes("Casa Azul LLC"), r.body.message.includes(GOOGLE), r.body.phone, r.body.language, r.body.last], [200, true, GOOGLE, true, true, "(407) 555-0142", "en", null]);
t("lead review GET: and a thumbtack part", [r.body.thumbtack.has_link, r.body.thumbtack.link, r.body.thumbtack.message.includes(TT), r.body.thumbtack.message.includes("Casa Azul LLC"), Object.keys(r.body.thumbtack).sort()], [true, TT, true, true, ["has_link", "link", "message"]]);
t("lead review GET: the message uses the first name only", r.body.message.startsWith("Hi Maria,"), true);
r = await lget("L3", USERS.owner);
t("lead review GET: a lead without a thumbtack link has none (has_link false, null link and message)", r.body.thumbtack, { has_link: false, link: null, message: null });
database.raw.prepare("UPDATE gm_leads SET thumbtack_review_link = 'http://evil.example/x' WHERE id = 'L3'").run();
r = await lget("L3", USERS.owner);
t("lead review GET: a stored link that is not a thumbtack address is not offered", r.body.thumbtack, { has_link: false, link: null, message: null });
r = await lget("L1", USERS.seller);
t("lead review GET: a seller reads it for their own lead", [r.status, r.body.thumbtack.has_link], [200, true]);
// no Google link saved: the thumbtack part is still there
database.raw.prepare("UPDATE gm_doc_settings SET google_review_link = NULL WHERE client_id = 'c1'").run();
r = await lget("L1", USERS.owner);
t("lead review GET: no Google link, the thumbtack part still works", [r.body.has_link, r.body.link, r.body.message, r.body.thumbtack.has_link], [false, null, null, true]);
database.raw.prepare("UPDATE gm_doc_settings SET google_review_link = ? WHERE client_id = 'c1'").run(GOOGLE);

// ---- lead route: one press ----
r = await lpost("L1", { channel: "whatsapp" }, USERS.owner);
let log = q("SELECT kind, project_id, lead_id, channel, actor_name FROM gm_send_log");
t("lead review POST: one row, lead_id set, project_id empty", [r.status, r.body.logged, log], [200, true, [{ kind: "review_request", project_id: null, lead_id: "L1", channel: "whatsapp", actor_name: "Piscinas Sol" }]]);
t("lead review POST: the last press reads by lead_id", [r.body.last && r.body.last.requested_by, r.body.last && r.body.last.channel], ["Piscinas Sol", "whatsapp"]);
r = await lget("L1", USERS.seller);
t("lead review GET: a later read shows who asked", r.body.last && r.body.last.requested_by, "Piscinas Sol");
r = await lget("L3", USERS.owner);
t("lead review GET: another lead's line is not shown on this one", r.body.last, null);
r = await lpost("L1", { channel: "copy", target: "thumbtack" }, USERS.seller);
t("lead review POST: a thumbtack press by the lead's seller is logged under the seller's name", [r.status, r.body.logged, q("SELECT actor_name FROM gm_send_log ORDER BY rowid DESC LIMIT 1")[0].actor_name], [200, true, "Ana Lima"]);
const before = q("SELECT COUNT(*) AS n FROM gm_send_log")[0].n;
r = await lpost("L2", { channel: "copy", target: "thumbtack" }, USERS.owner);
t("lead review POST: a thumbtack press on a lead with no thumbtack link logs nothing", [r.status, r.body.logged, q("SELECT COUNT(*) AS n FROM gm_send_log")[0].n], [200, false, before]);
database.raw.prepare("UPDATE gm_doc_settings SET google_review_link = NULL WHERE client_id = 'c1'").run();
r = await lpost("L1", { channel: "sms" }, USERS.owner);
t("lead review POST: no Google link, nothing sent, nothing logged", [r.body.logged, q("SELECT COUNT(*) AS n FROM gm_send_log")[0].n], [false, before]);
database.raw.prepare("UPDATE gm_doc_settings SET google_review_link = ? WHERE client_id = 'c1'").run(GOOGLE);

// ---- project route keeps its behavior and gains the thumbtack part ----
r = await jget("J1", USERS.owner);
t("project review GET: the Google part is unchanged", [r.status, r.body.has_link, r.body.link, r.body.message.includes(GOOGLE), r.body.business_name], [200, true, GOOGLE, true, "Casa Azul LLC"]);
t("project review GET: the thumbtack part comes from the project's lead", [r.body.thumbtack.has_link, r.body.thumbtack.link], [true, TT]);
r = await jget("J3", USERS.owner);
t("project review GET: a project whose lead has none has none", r.body.thumbtack, { has_link: false, link: null, message: null });
t("project review GET: a project's last press reads by project_id only (the lead's presses are not its)", r.body.last, null);
r = await jpost("J1", { channel: "sms" }, USERS.owner);
log = q("SELECT project_id, lead_id FROM gm_send_log ORDER BY rowid DESC LIMIT 1");
t("project review POST: the press carries project_id (and the lead id as before)", [r.status, r.body.logged, log[0].project_id, log[0].lead_id], [200, true, "J1", "L1"]);
r = await jget("J1", USERS.owner);
t("project review GET: the project's line reads by project_id", r.body.last && r.body.last.channel, "sms");

// ---- Thumbtack webhook: store the review link ----
const fakeEvent = (neg, extra) => JSON.stringify(Object.assign({ negotiationID: neg, createdAt: "2026-12-20T15:00:00Z", customer: { firstName: "Joana", lastName: "Dias", phone: "4075550111" },
  request: { category: { name: "Pool cleaning" }, location: { address1: "1 Palm Ave", city: "Tampa", state: "FL", zipCode: "33601" }, description: "Green water" } }, extra || {}));
const processEv = async (neg, extra) => {
  database.raw.prepare("INSERT INTO gm_thumbtack_events (id, negotiation_id, business_id, client_id, raw_event) VALUES (?, ?, 'b1', 'c1', ?)").run("ev-" + neg, neg, fakeEvent(neg, extra));
  await W.thumbtackProcessEvent(env, neg);
  return q("SELECT thumbtack_review_link, thumbtack_negotiation_id, cliente, phone_key FROM gm_leads WHERE thumbtack_negotiation_id = ?", neg)[0];
};
let lead = await processEv("201", { requestReviewLink: "https://www.thumbtack.com/review/abc" });
t("webhook: a thumbtack.com https review link is stored on the new lead", [lead && lead.thumbtack_review_link, lead && lead.cliente, lead && lead.phone_key], ["https://www.thumbtack.com/review/abc", "Joana Dias", "4075550111"]);
lead = await processEv("202", { requestReviewLink: "http://www.thumbtack.com/review/abc" });
t("webhook: an http link is not stored", lead && lead.thumbtack_review_link, null);
lead = await processEv("203", { requestReviewLink: "https://thumbtack.evil.example/review/abc" });
t("webhook: another host is not stored", lead && lead.thumbtack_review_link, null);
lead = await processEv("204", { requestReviewLink: "https://evilthumbtack.com/x" });
t("webhook: a look-alike domain is not stored", lead && lead.thumbtack_review_link, null);
lead = await processEv("205", {});
t("webhook: no link in the event stores nothing, the lead is still made", [lead && lead.thumbtack_review_link, !!lead], [null, true]);
lead = await processEv("206", { requestReviewLink: { url: "https://www.thumbtack.com/x" } });
t("webhook: a link that is not text is not stored", lead && lead.thumbtack_review_link, null);

// ---- disconnect clears it ----
seed("D1", { client_id: "c1", thumbtack_negotiation_id: "301", thumbtack_details_json: "[1]", thumbtack_lead_price: "$20", thumbtack_review_link: TT });
seed("D2", { client_id: "c1", thumbtack_review_link: TT });   // not a Thumbtack lead: untouched by the existing rule
seed("D3", { client_id: "c2", thumbtack_negotiation_id: "302", thumbtack_review_link: TT });
await W.thumbtackRemoveConnection(env, { client_secret: "x" }, "c1");
const after = Object.fromEntries(q("SELECT id, thumbtack_details_json AS d, thumbtack_lead_price AS p, thumbtack_review_link AS l FROM gm_leads WHERE id IN ('D1','D2','D3')").map((x) => [x.id, [x.d, x.p, x.l]]));
t("disconnect: the review link is emptied with the other Thumbtack-only columns", after.D1, [null, null, null]);
t("disconnect: every Thumbtack lead of the business loses it (the ones made from the webhook above too)", q("SELECT COUNT(*) AS n FROM gm_leads WHERE client_id = 'c1' AND thumbtack_negotiation_id IS NOT NULL AND thumbtack_review_link IS NOT NULL")[0].n, 0);
t("disconnect: another business keeps its own", after.D3[2], TT);
t("the clearing statement names the column", /UPDATE gm_leads SET thumbtack_details_json = NULL, thumbtack_lead_price = NULL, thumbtack_review_link = NULL WHERE client_id = \? AND thumbtack_negotiation_id IS NOT NULL/.test(workerSrc), true);

console.log(fails ? "\n" + fails + " FAILED" : "\nALL PASSED");
process.exit(fails ? 1 : 0);
