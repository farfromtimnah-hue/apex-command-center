// Task 5.2: "Meu próprio contrato" -- the PDF-to-clause-area mapping call,
// its retry-once-on-malformed-output rule, the 5-per-day cap, and the
// developer-only review gate. Real Worker functions, in-memory D1, stubbed
// Claude (no live network -- this session has none anyway).
//
//   node scripts/test-contract-own-template.mjs
import { makeDb, build, baseStubs } from "./fixtures/d1-shim.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };

const FNS = [
  "handlePostGmContractOwnTemplate", "handleGetGmContractOwnTemplates", "handlePostGmContractOwnTemplateReviewed",
  "gmContractOwnTemplateAreas", "gmContractOwnTemplateMaterialize", "gmContractOwnTemplateAskClaude", "gmContractOwnTemplateModel",
  "apxAuthStaff", "apxAuthOwnOrStaff", "gmDocSettingsOwnerOnly", "requireClientAccess", "sessionSellerName",
  "isAdminRole", "actorName", "easternDateStr", "gmBytesToB64", "r2PutWithRetry"
];
const VARS = ["GM_CONTRACT_OWN_TEMPLATE_DAILY_CAP", "R2_PUT_RETRY_WAITS_MS"];

function fakePdfBytes() {
  // Not a real PDF -- the test never calls a real Claude API (fetch is
  // stubbed), so the byte content itself is never inspected.
  return new TextEncoder().encode("%PDF-1.4 fake test content, generated for this test only, never a real client's contract");
}

function world() {
  const d = makeDb(["migrations/2026-10-19_gm_contract_own_template.sql", "migrations/2026-10-20_gm_contract_own_template_lawyer.sql"]);
  try {
    d.raw.exec("CREATE TABLE contract_clause_options (id TEXT NOT NULL, version INTEGER NOT NULL, scope TEXT NOT NULL DEFAULT 'apex', area_id TEXT NOT NULL, title TEXT, trades TEXT, owner_description TEXT, clause_text TEXT, text_note TEXT, placeholders TEXT, pt_summary TEXT, status TEXT NOT NULL DEFAULT 'draft', reviewed_by_name TEXT, reviewed_bar_number TEXT, reviewed_at TEXT, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), sort_order INTEGER, origin TEXT, PRIMARY KEY (id, version, scope))");
    d.raw.exec("CREATE TABLE contract_clause_areas (id TEXT NOT NULL, version INTEGER NOT NULL, title TEXT, intro_md TEXT, notes_md TEXT, sort_order INTEGER, PRIMARY KEY (id, version))");
  } catch (e) { /* already exists from a migration file */ }
  ["owners_json", "location_state", "location_city"].forEach((col) => {
    try { d.raw.exec("ALTER TABLE clients ADD COLUMN " + col + " TEXT"); } catch (e) {}
  });
  d.raw.prepare("INSERT INTO clients (id, name) VALUES ('c1', 'Acme Pools')").run();
  d.raw.prepare("INSERT OR IGNORE INTO contract_clause_areas (id, version, title, sort_order) VALUES ('C01', 1, 'Scope of Work', 1)").run();
  d.raw.prepare("INSERT OR IGNORE INTO contract_clause_areas (id, version, title, sort_order) VALUES ('C04', 1, 'Payments', 2)").run();
  const state = { user: { role: "rafa" }, claudeReplies: [], claudeCallCount: 0, puts: [], deleted: [], sent: null, fetchThrows: false };
  const taskFiles = { put: async (k) => { state.puts.push(k); }, delete: async (k) => { state.deleted.push(k); } };
  const stubs = Object.assign({}, baseStubs, {
    // A stub can be any value, not just a function -- CLAUDE_API_URL is
    // declared with aligned extra spaces in the real file, which the
    // fixture's varSrc() (single-space match) cannot extract, and the
    // stubbed fetch below never reads the url argument anyway.
    CLAUDE_API_URL: "https://api.anthropic.com/v1/messages",
    authenticate: async () => state.user,
    claudeBudgetGate: async () => null, // daily caps: see test-claude-budget.mjs
    jsonErr2: (pt, en, status, extra) => Object.assign({ status: status || 400, error: en, error_pt: pt, error_en: en }, extra || {}),
    fetch: async (url, init) => {
      state.claudeCallCount++;
      state.sent = init && init.body ? JSON.parse(init.body) : null;
      if (state.fetchThrows) { throw new Error("reader down"); }
      const reply = state.claudeReplies[state.claudeCallCount - 1] || state.claudeReplies[state.claudeReplies.length - 1];
      return { ok: true, json: async () => ({ content: [{ type: "text", text: JSON.stringify(reply) }] }) };
    }
  });
  const F = build(FNS, VARS, stubs);
  return { d, F, env: { DB: d.DB, CLAUDE_API_KEY: "test-key", TASK_FILES: taskFiles }, state };
}

function rqUpload(lawyer) {
  const file = { name: "my-contract.pdf", type: "application/pdf", size: 1000, arrayBuffer: async () => fakePdfBytes().buffer };
  const answer = lawyer === undefined ? "yes" : lawyer;
  return {
    url: "https://x.test/", headers: { get: () => null },
    formData: async () => ({ get: (k) => (k === "file" ? file : (k === "lawyer_reviewed" ? answer : null)) })
  };
}
function rq() { return { url: "https://x.test/", headers: { get: () => null }, json: async () => ({}) }; }

// ── 1. A well-formed reply on the first try ─────────────────────────────────
{
  const w = world();
  w.state.claudeReplies = [{
    page_count: 5,
    areas: [{ key: "C01", excerpt: "The contractor shall perform the following work..." }, { key: "C04", excerpt: null }],
    unmatched: ["A clause about pets on the job site"]
  }];
  const r = await w.F.handlePostGmContractOwnTemplate("c1", rqUpload(), w.env);
  ok(r.status === 200, "upload + mapping succeeds");
  ok(r.data.mapping.areas.length === 2, "both areas from contract_clause_areas are present in the mapping");
  ok(r.data.mapping.areas[0].name === "Scope of Work" && r.data.mapping.areas[0].excerpt, "C01 got its real name and excerpt");
  ok(r.data.mapping.areas[1].excerpt === null, "C04 correctly reports 'not found' (null excerpt)");
  ok(r.data.mapping.unmatched.length === 1, "the unmatched clause is carried through");
  ok(w.state.claudeCallCount === 1, "only ONE Claude call for a well-formed first reply");
  ok(r.data.status === "pending_review", "a fresh upload is pending_review");

  const list = await w.F.handleGetGmContractOwnTemplates("c1", rq(), w.env);
  ok(list.status === 200 && list.data.templates.length === 1, "the upload shows up in the client's own list");
}

// ── 2. Malformed first reply (missing an area key) retries ONCE, then succeeds ──
{
  const w = world();
  w.state.claudeReplies = [
    { page_count: 5, areas: [{ key: "C01", excerpt: "text" }], unmatched: [] }, // missing C04 -- malformed
    { page_count: 5, areas: [{ key: "C01", excerpt: "text" }, { key: "C04", excerpt: null }], unmatched: [] }
  ];
  const r = await w.F.handlePostGmContractOwnTemplate("c1", rqUpload(), w.env);
  ok(r.status === 200, "a malformed first reply recovers on the retry");
  ok(w.state.claudeCallCount === 2, "exactly ONE retry happened (two total calls)");
}

// ── 3. Two malformed replies in a row: fails cleanly, saves nothing ─────────
{
  const w = world();
  w.state.claudeReplies = [{ page_count: 5, areas: [{ key: "C01", excerpt: "text" }], unmatched: [] }]; // always missing C04
  const r = await w.F.handlePostGmContractOwnTemplate("c1", rqUpload(), w.env);
  ok(r.status === 502, "two malformed replies in a row fail with a clear error, never a half-parsed save");
  ok(w.state.claudeCallCount === 2, "exactly two attempts were made, never more");
  const list = await w.F.handleGetGmContractOwnTemplates("c1", rq(), w.env);
  ok(list.data.templates.length === 0, "nothing was saved for the failed upload");
}

// ── 4. The 5-per-day cap ─────────────────────────────────────────────────────
{
  const w = world();
  w.state.claudeReplies = [{ page_count: 1, areas: [{ key: "C01", excerpt: "x" }, { key: "C04", excerpt: "y" }], unmatched: [] }];
  for (let i = 0; i < 5; i++) {
    const r = await w.F.handlePostGmContractOwnTemplate("c1", rqUpload(), w.env);
    if (r.status !== 200) { ok(false, "upload " + (i + 1) + " of 5 should succeed (it did not)"); }
  }
  const r6 = await w.F.handlePostGmContractOwnTemplate("c1", rqUpload(), w.env);
  ok(r6.status === 429, "the 6th upload in the same day is refused by the 5-per-day cap");
}

// ── 5. Review gate: developer only, both directions ─────────────────────────
{
  const w = world();
  w.state.claudeReplies = [{ page_count: 1, areas: [{ key: "C01", excerpt: "x" }, { key: "C04", excerpt: "y" }], unmatched: [] }];
  const up = await w.F.handlePostGmContractOwnTemplate("c1", rqUpload(), w.env);
  const tid = up.data.id;

  w.state.user = { role: "rafa" };
  const r1 = await w.F.handlePostGmContractOwnTemplateReviewed("c1", tid, rq(), w.env);
  ok(r1.status === 403, "rafa (Apex staff but not developer) cannot confirm it: the contract is the owner's");

  w.state.user = { role: "developer" };
  const r2 = await w.F.handlePostGmContractOwnTemplateReviewed("c1", tid, rq(), w.env);
  ok(r2.status === 200, "developer CAN mark it reviewed");
  // The last step: confirming turns the reading into the owner's own clause options (one per area found).
  const own = w.d.raw.prepare("SELECT area_id, status, origin, clause_text FROM contract_clause_options WHERE scope = 'c1' ORDER BY area_id").all();
  ok(own.length === 2 && own.every((o) => o.status === "approved" && o.origin === "own_upload") && own[0].clause_text === "x" && own[1].clause_text === "y", "confirming makes one approved own_upload clause per area the reading found");

  const r3 = await w.F.handlePostGmContractOwnTemplateReviewed("c1", tid, rq(), w.env);
  ok(r3.status === 404, "marking an already-reviewed template again is refused, not a silent no-op success");
}

// ── 6. The OWNER uploads their own contract (client session), never another client or a seller ──
{
  const w = world();
  w.state.claudeReplies = [{ page_count: 2, areas: [{ key: "C01", excerpt: "x" }, { key: "C04", excerpt: "y" }], unmatched: [] }];

  w.state.user = { role: "client", client_id: "c1" };
  const own = await w.F.handlePostGmContractOwnTemplate("c1", rqUpload(), w.env);
  ok(own.status === 200, "the owner of c1 can upload their own contract");
  const ownList = await w.F.handleGetGmContractOwnTemplates("c1", rq(), w.env);
  ok(ownList.status === 200 && ownList.data.templates.length === 1, "the owner of c1 sees their own upload list");

  w.state.user = { role: "client", client_id: "c2" };
  const other = await w.F.handlePostGmContractOwnTemplate("c1", rqUpload(), w.env);
  ok(other.status === 403, "the owner of ANOTHER client cannot upload to c1");
  const otherList = await w.F.handleGetGmContractOwnTemplates("c1", rq(), w.env);
  ok(otherList.status === 403, "the owner of ANOTHER client cannot read c1's list");

  w.state.user = { role: "client", client_id: "c1", login_role: "seller", seller_name: "Pat" };
  const seller = await w.F.handlePostGmContractOwnTemplate("c1", rqUpload(), w.env);
  ok(seller.status === 403, "a salesperson login of c1 cannot upload");

  w.state.user = { role: "client", client_id: "c1" };
  const rev = await w.F.handlePostGmContractOwnTemplateReviewed("c1", ownList.data.templates[0].id, rq(), w.env);
  ok(rev.status === 200, "the owner CAN confirm their own upload matches their contract");

  w.state.user = { role: "client", client_id: "c2" };
  const revOther = await w.F.handlePostGmContractOwnTemplateReviewed("c1", ownList.data.templates[0].id, rq(), w.env);
  ok(revOther.status === 403, "the owner of another client cannot confirm c1's upload");
}

// ── 7. The lawyer question is required and recorded ──
{
  const w = world();
  w.state.claudeReplies = [{ page_count: 1, areas: [{ key: "C01", excerpt: "x" }, { key: "C04", excerpt: "y" }], unmatched: [] }];
  w.state.user = { role: "client", client_id: "c1" };
  const none = await w.F.handlePostGmContractOwnTemplate("c1", rqUpload(""), w.env);
  ok(none.status === 400, "an upload with no lawyer answer is refused");
  ok(w.state.claudeCallCount === 0, "and Claude is not called (no cost) when the answer is missing");
  const no = await w.F.handlePostGmContractOwnTemplate("c1", rqUpload("no"), w.env);
  const yes = await w.F.handlePostGmContractOwnTemplate("c1", rqUpload("yes"), w.env);
  ok(no.status === 200 && yes.status === 200, "both answers upload");
  const list = await w.F.handleGetGmContractOwnTemplates("c1", rq(), w.env);
  const vals = list.data.templates.map((t) => t.lawyer_reviewed).sort();
  ok(vals.length === 2 && vals[0] === 0 && vals[1] === 1, "the answers are stored as 0 (no) and 1 (yes)");
}

// ── 8. Real size files (10 MB is what the screen allows) ──
function rqSized(bytes) {
  const file = { name: "big.pdf", type: "application/pdf", size: bytes.length, arrayBuffer: async () => bytes.buffer };
  return { url: "https://x.test/", headers: { get: () => null }, formData: async () => ({ get: (k) => (k === "file" ? file : (k === "lawyer_reviewed" ? "yes" : null)) }) };
}
function sized(n) { const b = new Uint8Array(n); for (let i = 0; i < n; i++) { b[i] = i % 251; } return b; }
const good = { page_count: 1, areas: [{ key: "C01", excerpt: "x" }, { key: "C04", excerpt: "y" }], unmatched: [] };
for (const [label, n] of [["150 KB", 150 * 1024], ["2 MB", 2 * 1024 * 1024], ["10 MB", 10 * 1024 * 1024]]) {
  const w = world();
  w.state.claudeReplies = [good];
  const bytes = sized(n);
  const r = await w.F.handlePostGmContractOwnTemplate("c1", rqSized(bytes), w.env);
  ok(r.status === 200, label + " upload succeeds (" + r.status + " " + (r.error || "") + ")");
  const doc = w.state.sent && w.state.sent.messages[0].content.find((c) => c.type === "document");
  const back = doc ? Buffer.from(doc.source.data, "base64") : Buffer.alloc(0);
  ok(back.length === n && back.equals(Buffer.from(bytes)), label + ": the reader receives every byte unchanged");
}

// ── 9. A failed reading leaves no stored file behind ──
for (const [label, breakIt] of [
  ["the reader throws", (w) => { w.state.fetchThrows = true; }],
  ["the clause area list cannot be read", (w) => { w.d.raw.exec("DROP TABLE contract_clause_areas"); }],
  ["the reading cannot be saved", (w) => { w.d.raw.exec("DROP TABLE gm_contract_own_templates"); }]
]) {
  const w = world();
  w.state.claudeReplies = [good];
  breakIt(w);
  const r = await w.F.handlePostGmContractOwnTemplate("c1", rqSized(sized(2048)), w.env);
  ok(r.status >= 500 && w.state.puts.length === 1 && w.state.deleted.join() === w.state.puts.join(), label + ": the answer is an error and the stored file is removed (" + r.status + ")");
}
{
  const w = world();
  w.state.claudeReplies = [good];
  await w.F.handlePostGmContractOwnTemplate("c1", rqSized(sized(2048)), w.env);
  ok(w.state.puts.length === 1 && w.state.deleted.length === 0, "a successful reading keeps its file");
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
