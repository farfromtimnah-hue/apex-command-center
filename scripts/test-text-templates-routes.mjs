// Lead card redesign, phase 1: the business's text templates (gm_text_templates).
//
//   node scripts/test-text-templates-routes.mjs
//
// GET: the owner and a seller of that business. POST, PUT, DELETE: the owner only. Title 80, each body 600,
// the objection key one of the 8 fixed keys, DELETE archives (never a hard delete). The library ships empty.
import { makeDb, loadWorker, makeStubs, mkReq, USERS, workerSrc } from "./fixtures/lead-reason-harness.mjs";

let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + " got " + JSON.stringify(actual)));
};
const state = { user: USERS.owner };
const database = makeDb();
const W = loadWorker(makeStubs(state));
const env = { DB: database.DB };
const rows = () => database.q("SELECT * FROM gm_text_templates ORDER BY rowid");
const URL0 = "https://w.example/api/clients/c1/gm/text-templates";
const run = async (fn, user, body, tid, cid, qs) => {
  state.user = user;
  if (typeof W[fn] !== "function") { return { status: "no handler " + fn, body: {} }; }
  const args = tid === undefined ? [cid || "c1", mkReq(body, {}, URL0 + (qs || "")), env] : [cid || "c1", tid, mkReq(body, {}, URL0 + "/" + tid), env];
  const res = await W[fn](...args);
  return { status: res.status, body: await res.json() };
};
const get = (user, cid, qs) => run("handleGetGmTextTemplates", user === undefined ? USERS.owner : user, {}, undefined, cid, qs);
const post = (body, user, cid) => run("handlePostGmTextTemplate", user === undefined ? USERS.owner : user, body, undefined, cid);
const put = (tid, body, user, cid) => run("handlePutGmTextTemplate", user === undefined ? USERS.owner : user, body, tid, cid);
const del = (tid, user, cid) => run("handleDeleteGmTextTemplate", user === undefined ? USERS.owner : user, {}, tid, cid);

t("the eight objection keys are fixed, in the contact log's order", typeof W.GM_TEXT_OBJECTION_KEYS === "undefined" ? "missing" : W.GM_TEXT_OBJECTION_KEYS,
  ["too_expensive", "others_cheaper", "cant_afford", "need_to_think", "need_to_talk", "getting_quotes", "already_have_someone", "dont_need_it"]);
t("the merge fields are fixed", typeof W.GM_TEXT_MERGE_FIELDS === "undefined" ? "missing" : W.GM_TEXT_MERGE_FIELDS, ["{name}", "{seller}", "{company}", "{service}", "{link}"]);

// empty library
let r = await get();
t("GET: a business with no templates gets an empty list (200)", [r.status, r.body.templates], [200, []]);
t("GET: the answer names the objection keys and the merge fields", [r.body.objection_keys && r.body.objection_keys.length, r.body.merge_fields && r.body.merge_fields.length], [8, 5]);
r = await get(null);
t("GET: not signed in is 401", r.status, 401);
r = await get(USERS.otherOwner);
t("GET: an owner of another business is 403", r.status, 403);
r = await get(USERS.seller);
t("GET: a seller of the business can read (200)", r.status, 200);

// create
const good = { group_name: "First contact", title: "Intro", body_en: "Hi {name}, this is {seller} from {company}.", body_pt: "Oi {name}, aqui é {seller} da {company}.", body_es: "Hola {name}.", objection_key: null, favorite: 1, sort_order: 3 };
r = await post(good, null);
t("POST: not signed in is 401", r.status, 401);
r = await post(good, USERS.otherOwner);
t("POST: an owner of another business is 403", r.status, 403);
r = await post(good, USERS.seller);
t("POST: a seller is 403", r.status, 403);
t("POST: nothing was written by the refused calls", rows().length, 0);
r = await post(good);
const row = rows()[0] || {};
t("POST: the owner creates one (200 with the template)", [r.status, r.body.template && r.body.template.id === row.id, row.client_id, row.title, row.favorite, row.archived, row.updated_by], [200, true, "c1", "Intro", 1, 0, "Piscinas Sol"]);
t("POST: all three bodies and the group are stored", [row.group_name, row.body_en, row.body_pt, row.body_es, row.sort_order], ["First contact", good.body_en, good.body_pt, good.body_es, 3]);
t("POST: the client comes from the session, never the body", (await post(Object.assign({}, good, { client_id: "c2", id: "mine", archived: 1 }))).status === 200 && rows()[1].client_id === "c1" && rows()[1].id !== "mine" && rows()[1].archived === 0, true);

const BAD = [
  ["no title", { body_en: "x" }], ["title of 81 characters", { title: "t".repeat(81), body_en: "x" }], ["title a number", { title: 5, body_en: "x" }],
  ["a body of 601 characters", { title: "T", body_en: "b".repeat(601) }], ["a Portuguese body of 601 characters", { title: "T", body_pt: "b".repeat(601) }],
  ["a Spanish body of 601 characters", { title: "T", body_es: "b".repeat(601) }], ["no body at all", { title: "T" }],
  ["an unknown objection key", { title: "T", body_en: "x", objection_key: "too_cheap" }], ["an objection phrase instead of its key", { title: "T", body_en: "x", objection_key: "Too expensive" }],
  ["favorite 2", { title: "T", body_en: "x", favorite: 2 }], ["group of 61 characters", { title: "T", body_en: "x", group_name: "g".repeat(61) }],
  ["sort_order text", { title: "T", body_en: "x", sort_order: "first" }], ["a body that is not text", { title: "T", body_en: { a: 1 } }]
];
const nBefore = rows().length;
for (const [label, body] of BAD) { r = await post(body); t("POST: 400 for " + label, r.status, 400); }
t("POST: nothing was written by the refused bodies", rows().length, nBefore);
r = await post({ title: "t".repeat(80), body_en: "b".repeat(600), objection_key: "too_expensive", group_name: "g".repeat(60) });
t("POST: the longest allowed values save, with an objection key", [r.status, rows().pop().objection_key], [200, "too_expensive"]);

// list
r = await get(USERS.seller);
t("GET: the list has the three, with every field the card needs", [r.body.templates.length, Object.keys(r.body.templates[0]).sort()],
  [3, ["archived", "body_en", "body_es", "body_pt", "favorite", "group_name", "id", "objection_key", "sort_order", "title"]]);
t("GET: it carries no other business's templates", (await (async () => { database.raw.prepare("INSERT INTO gm_text_templates (id, client_id, title, body_en) VALUES ('X','c2','Theirs','secret')").run(); const g = await get(USERS.owner); return JSON.stringify(g.body).includes("Theirs"); })()), false);

// update
const id1 = rows()[0].id;
r = await put(id1, { favorite: 0 }, null);
t("PUT: not signed in is 401", r.status, 401);
r = await put(id1, { favorite: 0 }, USERS.seller);
t("PUT: a seller cannot star or edit (403)", [r.status, rows()[0].favorite], [403, 1]);
r = await put(id1, { favorite: 0 }, USERS.otherOwner);
t("PUT: an owner of another business is 403", r.status, 403);
r = await put("X", { favorite: 1 });
t("PUT: another business's template is 404 and untouched", [r.status, database.q("SELECT favorite FROM gm_text_templates WHERE id='X'")[0].favorite], [404, 0]);
r = await put("nope", { favorite: 1 });
t("PUT: an unknown template is 404", r.status, 404);
r = await put(id1, { favorite: 0 });
t("PUT: the owner un-stars it, nothing else changes", [r.status, rows()[0].favorite, rows()[0].title, rows()[0].body_pt], [200, 0, "Intro", good.body_pt]);
r = await put(id1, { title: "Intro v2", body_en: "New", objection_key: "need_to_think" });
t("PUT: title, body and objection key change", [r.status, rows()[0].title, rows()[0].body_en, rows()[0].objection_key], [200, "Intro v2", "New", "need_to_think"]);
for (const [label, body] of [["a title of 81", { title: "t".repeat(81) }], ["a body of 601", { body_es: "b".repeat(601) }], ["a bad objection key", { objection_key: "x" }], ["an empty title", { title: "" }], ["favorite 3", { favorite: 3 }], ["nothing to change", {}]]) {
  r = await put(id1, body);
  t("PUT: 400 for " + label, r.status, 400);
}
r = await put(id1, { body_en: null, body_pt: null, body_es: null });
t("PUT: a template cannot lose all three bodies (400)", [r.status, rows()[0].body_en], [400, "New"]);
r = await put(id1, { id: "other", client_id: "c2" });
t("PUT: id and client_id in the body change nothing", [rows()[0].id, rows()[0].client_id], [id1, "c1"]);
r = await put(id1, { body_pt: null });
t("PUT: one language can be cleared while another has text", [r.status, rows()[0].body_pt], [200, null]);

// archive
r = await del(id1, USERS.seller);
t("DELETE: a seller is 403", [r.status, rows()[0].archived], [403, 0]);
r = await del(id1, null);
t("DELETE: not signed in is 401", r.status, 401);
r = await del(id1, USERS.otherOwner);
t("DELETE: another business is 403", r.status, 403);
r = await del("X");
t("DELETE: another business's template is 404", r.status, 404);
const total = rows().length;
r = await del(id1);
t("DELETE: archives the row, never removes it", [r.status, r.body.archived, rows().length, rows()[0].archived], [200, true, total, 1]);
r = await get(USERS.seller);
t("GET: an archived template is not offered", r.body.templates.map((x) => x.id).includes(id1), false);
r = await get(USERS.owner, undefined, "?include_archived=1");
t("GET: the owner can ask for archived ones too", r.body.templates.map((x) => x.id).includes(id1), true);
r = await get(USERS.seller, undefined, "?include_archived=1");
t("GET: a seller cannot", r.body.templates.map((x) => x.id).includes(id1), false);
r = await del(id1);
t("DELETE: a second time is still 200 and still archived", [r.status, rows()[0].archived], [200, 1]);
r = await put(id1, { archived: 0 });
t("PUT: the owner can bring an archived one back", [r.status, rows()[0].archived], [200, 0]);

// the library ships empty: no template text in the Worker or the migration
const mig = (await import("node:fs")).readFileSync(new URL("../migrations/lead_card_redesign.sql", import.meta.url), "utf8");
t("the migration inserts no template", /INSERT\s+INTO\s+gm_text_templates/i.test(mig), false);
t("the Worker inserts no template except from the create route", (workerSrc.match(/INSERT INTO gm_text_templates/g) || []).length, 1);

// at most 200 live templates per business
for (let i = 0; i < 200; i++) { database.raw.prepare("INSERT INTO gm_text_templates (id, client_id, title, body_en, archived) VALUES (?, 'c1', 'x', 'y', 0)").run("fill-" + i); }
r = await post(good);
t("POST: a business cannot pass 200 live templates (400)", r.status, 400);

// wiring
const A = (fn, path, method) => (typeof W[fn] === "function" ? W[fn](path, method, "c1") : "no function");
const P = "/api/clients/c1/gm/text-templates";
t("owner list: GET, POST on the list, PUT and DELETE on one", [A("clientRequestAllowed", P, "GET"), A("clientRequestAllowed", P, "POST"), A("clientRequestAllowed", P + "/T1", "PUT"), A("clientRequestAllowed", P + "/T1", "DELETE")], [true, true, true, true]);
t("seller list: GET only", [A("sellerRequestAllowed", P, "GET"), A("sellerRequestAllowed", P, "POST"), A("sellerRequestAllowed", P + "/T1", "PUT"), A("sellerRequestAllowed", P + "/T1", "DELETE")], [true, false, false, false]);
t("the settings deny list names the three write routes", ["POST gm/text-templates", "PUT gm/text-templates/", "DELETE gm/text-templates/"].map((x) => {
  const [m, p] = x.split(" ");
  return new RegExp('\\{ m: "' + m + '", base: /\\^gm\\\\/text-templates' + (p.endsWith("/") ? "\\\\/" : "") ).test(workerSrc.slice(workerSrc.indexOf("var LOGIN_ROLE_DENY_SETTINGS")));
}), [true, true, true]);
for (const [m, rx] of [["GET", 'gmCol === "text-templates" && method === "GET"[\\s\\S]{0,120}handleGetGmTextTemplates\\(cid'], ["POST", 'gmCol === "text-templates" && method === "POST"[\\s\\S]{0,120}handlePostGmTextTemplate\\(cid'],
  ["PUT", 'gmCol === "text-templates" && method === "PUT"[\\s\\S]{0,120}handlePutGmTextTemplate\\(cid, segs\\[5\\]'], ["DELETE", 'gmCol === "text-templates" && method === "DELETE"[\\s\\S]{0,120}handleDeleteGmTextTemplate\\(cid, segs\\[5\\]']]) {
  t("the router sends " + m + " to its handler", new RegExp(rx).test(workerSrc), true);
}

console.log(fails ? "\n" + fails + " FAILED" : "\nALL PASSED");
process.exit(fails ? 1 : 0);
