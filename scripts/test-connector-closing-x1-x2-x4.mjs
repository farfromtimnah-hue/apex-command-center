// Apex connector, Build A: closing the three items of the independent attack run (2026-12-30), the OTHER SIDES.
// The open item checks themselves are in scripts/test-connector-attack-fable-holes.mjs. Here:
//   X1  one person key per person per business (owner is "owner" however they signed in; a partner is their sign in name),
//       and two businesses never share a count.
//   X2  with the flag NOT set, the eight functions that use Workers AI, the PDF browser or the image service still work
//       (the app's normal signed in routes). With the flag set they refuse (also in scripts/test-connector-outbound.mjs).
//   X4  the disconnect log line says who and how many, and tells the owner's from a partner's, and a Google owner is named.
//
//   node scripts/test-connector-closing-x1-x2-x4.mjs
import { readFileSync } from "node:fs";
import { API, makeWorld, makeDb, startFlow, connectApp, plantBusiness, plantLogin, makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const PERMS = ["migrations/2026-12-16_client_files.sql", "migrations/2026-12-26_claude_connector_assistants.sql"];
function world() {
  const d = makeDb();
  PERMS.forEach((f) => d.raw.exec(readFileSync(new URL("../" + f, import.meta.url), "utf8")));
  const w = makeWorld({ d: d });
  w.A = plantBusiness(d);
  w.B = plantBusiness(d, { biz: "biz_2", name: "Second Co", username: "owner2", email: "owner2@example.test" });
  w.pat = { token: plantLogin(d, "biz_1", "partner-pat", "partner", "Pat Partner") };
  d.raw.prepare("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status, accepted_at) VALUES ('person-pat', 'biz_1', 'partner', 'Pat Partner', '+18135554001', 'partner-pat', 'active', '2026-12-01')").run();
  return w;
}
const api = (w, who, method, path, body) => w.send(Object.assign({ origin: API, method: method, path: path }, typeof who === "string" ? { token: who } : { session: who }, body === undefined ? {} : { body: body }));

// ---- X1 ----
{
  const w = world();
  const ask = async (who) => { const f = await startFlow(w); return api(w, who, "POST", "/api/claude/requests", { p: f.p, g: f.g }); };
  await ask(w.A.token); await ask(w.A.google()); await ask(w.pat.token); await ask(w.B.token); await ask(w.B.google());
  const calls = w.ns.calls.filter((x) => x.method === "mcpCountRequest");
  const keyOf = (name, i) => calls.filter((c) => c.name === name)[i].args[5];
  ok(calls.length === 5, "(five requests reached the counter)", calls.length);
  ok(keyOf("mcpb:biz_1", 0) === "owner" && keyOf("mcpb:biz_1", 1) === "owner", "X1. the owner of A is the key \"owner\" with the sign in name and with Google");
  ok(keyOf("mcpb:biz_1", 2) === "login:partner-pat", "X1. a partner is their own key (login:partner-pat), not the owner's", keyOf("mcpb:biz_1", 2));
  ok(keyOf("mcpb:biz_2", 0) === "owner" && keyOf("mcpb:biz_2", 1) === "owner", "X1. the owner of B is \"owner\" too, but in B's own counter object (mcpb:biz_2)");
  const rowsA = w.ns.rows("mcpb:biz_1").filter((x) => /^mcp_req/.test(x.kind)), rowsB = w.ns.rows("mcpb:biz_2").filter((x) => /^mcp_req/.test(x.kind));
  ok(rowsA.find((x) => /^mcp_reqp:owner:/.test(x.kind)).n === 2 && rowsB.find((x) => /^mcp_reqp:owner:/.test(x.kind)).n === 2 && rowsA.find((x) => /^mcp_requests:/.test(x.kind)).n === 3 && rowsB.find((x) => /^mcp_requests:/.test(x.kind)).n === 2,
    "X1. the wall between two businesses holds: each owner has their own count of 2, A's business count is 3 (owner twice, partner once), B's is 2", { A: rowsA, B: rowsB });
  // The limits did not move.
  ok(w.W.MCP_LIMITS.requestsPerPersonPerDay === 5 && w.W.MCP_LIMITS.requestsPerBusinessPerDay === 20, "X1. no limit was raised (5 a person, 20 a business)");
}

// ---- X2, the flag NOT set: the normal routes keep working ----
{
  const W = makeWorld().W;
  const quiet = async (fn) => { const e = console.error, l = console.log; console.error = () => {}; console.log = () => {}; try { return await fn(); } finally { console.error = e; console.log = l; } };
  // Workers AI
  let asked = null;
  const env1 = { AI: { run: async (model, args) => { asked = model; return { results: { channels: [{ alternatives: [{ transcript: " ola mundo ", languages: ["pt"] }] }] } }; } } };
  const heard = await W.taskVoiceTranscribe(env1, new ArrayBuffer(4), "audio/webm", "pt");
  ok(asked === "@cf/deepgram/nova-3" && heard.transcript === "ola mundo", "X2. (no flag) taskVoiceTranscribe still calls Workers AI and returns the words", heard);
  const env1f = Object.assign({ MCP_NO_OUTBOUND: "1" }, env1); asked = null;
  let refused = ""; try { await W.taskVoiceTranscribe(env1f, new ArrayBuffer(4), "audio/webm", "pt"); } catch (e) { refused = e.message; }
  ok(asked === null && /outbound is off/.test(refused), "X2. (flag set) the same call refuses and Workers AI is not asked", refused);
  // The image service: the vCard photo and the wallet pass
  const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]).buffer, jpg = new Uint8Array([255, 216, 255, 1, 2]).buffer;
  const assets = (map) => ({ get: async (k) => (map[k] ? { httpMetadata: { contentType: "image/jpeg" }, arrayBuffer: async () => map[k] } : null) });
  const photo = await W.gmVcardPhotoBytes({ ASSETS: assets({ "p.jpg": jpg }) }, "p.jpg", null, null);
  ok(photo && photo.type === "JPEG" && photo.buf.byteLength === 5, "X2. (no flag) gmVcardPhotoBytes still returns the seller's photo", photo && photo.type);
  let transformed = 0;
  const IMAGES = { input: () => ({ transform: () => ({ output: async () => { transformed++; return { response: () => new Response("x") }; } }) }) };
  const wallet = await quiet(() => W.sellerWalletImages({ ASSETS: assets({ "l.jpg": jpg }), IMAGES: IMAGES }, "l.jpg", "logo", 160, 50, "scale-down"));
  ok(transformed === 3 && wallet.length === 3, "X2. (no flag) sellerWalletImages still uses the image service for the three sizes", { transformed: transformed, made: wallet.length });
  for (const [name, call] of [["gmVcardPhotoBytes", () => W.gmVcardPhotoBytes({ MCP_NO_OUTBOUND: "1", ASSETS: assets({ "p.jpg": jpg }) }, "p.jpg", null, null)], ["sellerWalletImages", () => W.sellerWalletImages({ MCP_NO_OUTBOUND: "1", ASSETS: assets({ "l.jpg": jpg }), IMAGES: IMAGES }, "l.jpg", "logo", 160, 50, "scale-down")]]) {
    transformed = 0; let why = ""; try { await call(); } catch (e) { why = e.message; }
    ok(/outbound is off/.test(why) && transformed === 0, "X2. (flag set) " + name + " refuses", why);
  }
  void png;
  // The PDF browser
  let launched = 0;
  const puppeteer = { launch: async (b) => { launched++; return { id: b }; } };
  const browser = await W.docPdfLaunch(puppeteer, { BROWSER: "binding" });
  ok(launched === 1 && browser.id === "binding", "X2. (no flag) docPdfLaunch still starts the PDF browser with its binding");
  launched = 0; let why = ""; try { await W.docPdfLaunch(puppeteer, { MCP_NO_OUTBOUND: "1", BROWSER: "binding" }); } catch (e) { why = e.message; }
  ok(launched === 0 && /outbound is off/.test(why), "X2. (flag set) docPdfLaunch refuses and starts nothing", why);
  why = ""; try { await W.docPdfRender({ MCP_NO_OUTBOUND: "1", BROWSER: "binding" }, "https://x.test/"); } catch (e) { why = e.message; }
  ok(/outbound is off/.test(why), "X2. (flag set) docPdfRender refuses before it loads the browser library", why);
  // The three signed in routes: with no flag they get past the guard and answer by their own sign in check (not the refusal).
  const wiz = await quiet(() => W.handlePostGmWizardLawyerPdf("biz_1", new Request("https://x.test/", { method: "POST" }), { DB: makeDb().DB }).then((r) => r.status, (e) => "threw " + e.message));
  const con = await quiet(() => W.handlePostContractTranscribe(new Request("https://x.test/", { method: "POST" }), { DB: makeDb().DB }).then((r) => r.status, (e) => "threw " + e.message));
  const voi = await quiet(() => W.handlePostTasksVoice(new Request("https://x.test/", { method: "POST" }), { DB: makeDb().DB }, Date.now()).then((r) => r.status, (e) => "threw " + e.message));
  ok([wiz, con, voi].every((s) => typeof s === "number" && s >= 400 && s < 500), "X2. (no flag) the lawyer PDF, contract voice and task voice routes answer a signed out request with their own 4xx, not the refusal", [wiz, con, voi]);
  for (const [name, call] of [["handlePostGmWizardLawyerPdf", () => W.handlePostGmWizardLawyerPdf("biz_1", new Request("https://x.test/", { method: "POST" }), { MCP_NO_OUTBOUND: "1" })], ["handlePostContractTranscribe", () => W.handlePostContractTranscribe(new Request("https://x.test/", { method: "POST" }), { MCP_NO_OUTBOUND: "1" })], ["handlePostTasksVoice", () => W.handlePostTasksVoice(new Request("https://x.test/", { method: "POST" }), { MCP_NO_OUTBOUND: "1" }, Date.now())]]) {
    let w2 = ""; try { await call(); } catch (e) { w2 = e.message; }
    ok(/outbound is off/.test(w2), "X2. (flag set) " + name + " refuses before it checks anything", w2);
  }
}

// ---- X4 ----
{
  const w = world();
  for (const [who, over] of [[w.A.token, undefined], [w.pat.token, undefined]]) { const c = await connectApp(w, who, over); if (c.failed) { throw new Error("connect failed: " + c.failed); } }
  const rows = () => w.d.all("SELECT arg_names, result, connection_id, ai_user_id, record_ids FROM ai_action_log WHERE client_id = 'biz_1' AND tool = 'disconnect' ORDER BY seq");
  await api(w, w.pat.token, "DELETE", "/api/clients/biz_1/claude/connection?mine=1");
  await api(w, w.A.token, "DELETE", "/api/clients/biz_1/claude/connection?everyone=1");
  const got = rows();
  ok(got.length === 2 && got[0].arg_names === JSON.stringify(["by:partner:partner-pat", "ended:1"]) && got[1].arg_names === JSON.stringify(["by:owner:owner1", "ended:1"]), "X4. a partner ending their own and the owner ending everyone write two different lines, each with who and how many", got);
  const again = await api(w, w.A.token, "DELETE", "/api/clients/biz_1/claude/connection?everyone=1");
  ok(again.status === 200 && rows().length === 2, "X4. nothing ended: no new line (as before)");
  ok(!/apxai_|capt_|token/i.test(JSON.stringify(got)) && got.every((r) => r.connection_id === null && r.ai_user_id === null && r.record_ids === null), "X4. no token and no connection id in the line");
  // A Google owner is named by the Google address.
  const w2 = world();
  const c = await connectApp(w2, w2.A.google()); if (c.failed) { throw new Error("connect failed: " + c.failed); }
  await api(w2, w2.A.google(), "DELETE", "/api/clients/biz_1/claude/connection?everyone=1");
  const g = w2.d.all("SELECT arg_names FROM ai_action_log WHERE client_id = 'biz_1' AND tool = 'disconnect'");
  ok(g.length === 1 && g[0].arg_names === JSON.stringify(["by:owner:ref-d7d5d03f8106", "ended:1"]) && g[0].arg_names.indexOf("@") === -1 && g[0].arg_names.indexOf("example.test") === -1, "X4/F5. an owner who signed in with Google is named by an opaque reference: no email address is written to the log", g);
}

T.done();
